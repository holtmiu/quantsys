import {
  DEFAULT_ENV_WATCHLIST_SYMBOLS,
  evaluateMarketEnvironment,
  resolveUsdmEnvironmentContract,
  sanitizeEnvThresholds,
  type EnvEventSourceStatus,
  type EnvFilterThresholds,
  type EnvScheduledEvent,
  type EnvSplitBatchEntry,
  type EnvSymbolInputFeed,
  type MarketEnvironmentFilterResult,
} from '../quant/marketEnvironmentFilter.ts';
import type { Candle } from '../quant/types.ts';

/**
 * Strictly read-only Market Environment Filter server service.
 * - ZERO live trading imports, ZERO order writes, ZERO modifications to alerts or account configs.
 * - Fetches ONLY public Binance USDⓈ-M Perpetual (/fapi/v1/klines) data.
 * - NEVER falls back to synthetic/mock market data when upstream is unavailable.
 */

const MAX_WATCHLIST_SYMBOLS = 30;
const KLINE_CACHE_TTL_MS = 20_000;
const FETCH_CONCURRENCY = 5;
const FETCH_TIMEOUT_MS = 4_500;

interface CachedKlineEntry {
  fetchedAtMs: number;
  candles: Candle[] | null;
  error?: string;
}

const klineCache = new Map<string, CachedKlineEntry>();

export interface SplitBatchSymbolOverride {
  long?: EnvSplitBatchEntry[];
  short?: EnvSplitBatchEntry[];
  customStopLong?: number | null;
  customStopShort?: number | null;
  customTargetLong?: number | null;
  customTargetShort?: number | null;
}

export interface MarketEnvironmentFilterRequest {
  watchlist?: string[];
  thresholds?: Partial<EnvFilterThresholds> | null;
  splitBatchesBySymbol?: Record<string, SplitBatchSymbolOverride>;
  /** Optional externally verified events for review/replay */
  events?: EnvScheduledEvent[];
  eventSourceStatus?: EnvEventSourceStatus;
  eventSourceNote?: string;
  forceRefresh?: boolean;
}

export type UsdmRawKlineFetcher = (
  contractSymbol: string,
  interval: '5m' | '1h',
  limit: number
) => Promise<{ candles: Candle[] | null; error?: string }>;

function resolveBinanceFuturesBase(env: NodeJS.ProcessEnv): {
  baseUrl: string;
  proxyToken: string;
} {
  const rawBase = String(env.BINANCE_FUTURES_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const baseUrl =
    rawBase && (rawBase.startsWith('https://') || rawBase.startsWith('http://127.0.0.1'))
      ? rawBase
      : 'https://fapi.binance.com';
  const proxyToken = String(env.BINANCE_PROXY_TOKEN ?? '').trim();
  return { baseUrl, proxyToken };
}

/**
 * Fetches public Binance USDⓈ-M Perpetual klines from /fapi/v1/klines.
 * On HTTP/network error, returns { candles: null, error } — NEVER generates fake candles.
 */
export async function fetchStrictUsdmKlines(
  contractSymbol: string,
  interval: '5m' | '1h',
  limit: number,
  options?: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    forceRefresh?: boolean;
    nowMs?: number;
  }
): Promise<{ candles: Candle[] | null; error?: string }> {
  const symbol = contractSymbol.trim().toUpperCase();
  const nowMs = options?.nowMs ?? Date.now();
  const cacheKey = `${symbol}:${interval}:${limit}`;

  if (!options?.forceRefresh) {
    const cached = klineCache.get(cacheKey);
    if (cached && nowMs - cached.fetchedAtMs < KLINE_CACHE_TTL_MS) {
      return { candles: cached.candles, error: cached.error };
    }
  }

  const env = options?.env ?? process.env;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const { baseUrl, proxyToken } = resolveBinanceFuturesBase(env);

  const qs = new URLSearchParams({
    symbol,
    interval,
    limit: String(Math.max(1, Math.min(200, limit))),
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetchImpl(`${baseUrl}/fapi/v1/klines?${qs.toString()}`, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(proxyToken && baseUrl !== 'https://fapi.binance.com'
          ? { 'X-Proxy-Token': proxyToken }
          : {}),
      },
    });

    if (!res.ok) {
      const error = `Binance fapi HTTP ${res.status} (${symbol} ${interval})`;
      const entry: CachedKlineEntry = { fetchedAtMs: nowMs, candles: null, error };
      klineCache.set(cacheKey, entry);
      return { candles: null, error };
    }

    const rows = (await res.json()) as unknown;
    if (!Array.isArray(rows)) {
      const error = `Binance fapi 返回格式异常 (${symbol} ${interval})`;
      klineCache.set(cacheKey, { fetchedAtMs: nowMs, candles: null, error });
      return { candles: null, error };
    }

    const candles: Candle[] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const openTimeMs = Number(row[0]);
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const volume = Number(row[5]);
      if (
        !Number.isFinite(openTimeMs) ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close) ||
        close <= 0
      ) {
        continue;
      }
      candles.push({
        time: Math.floor(openTimeMs / 1000),
        open,
        high,
        low,
        close,
        volume: Number.isFinite(volume) ? volume : 0,
      });
    }

    if (candles.length === 0) {
      const error = `Binance fapi 未返回有效K线 (${symbol} ${interval})`;
      klineCache.set(cacheKey, { fetchedAtMs: nowMs, candles: null, error });
      return { candles: null, error };
    }

    klineCache.set(cacheKey, { fetchedAtMs: nowMs, candles });
    return { candles };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? `Binance fapi 请求超时 (${symbol} ${interval})`
        : `Binance fapi 请求失败 (${symbol} ${interval}): ${err instanceof Error ? err.message : '网络异常'}`;
    klineCache.set(cacheKey, { fetchedAtMs: nowMs, candles: null, error: msg });
    return { candles: null, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

function loadConfiguredEnvEvents(env: NodeJS.ProcessEnv): {
  events: EnvScheduledEvent[];
  status: EnvEventSourceStatus;
  note: string;
} {
  const raw = String(env.MARKET_ENV_EVENTS_JSON ?? '').trim();
  if (!raw) {
    return {
      events: [],
      status: 'MISSING',
      note: '未接入已校验的结构化财报/宏观日历源，事件窗口标为未知（不默认无事件）',
    };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return {
        events: [],
        status: 'CONFLICT',
        note: 'MARKET_ENV_EVENTS_JSON 格式非数组，事件源标为冲突/未知',
      };
    }
    const valid: EnvScheduledEvent[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const kind = rec.kind === 'EARNINGS' || rec.kind === 'MACRO' ? rec.kind : null;
      const title = typeof rec.title === 'string' ? rec.title.trim() : '';
      const eventTimeMs = Number(rec.eventTimeMs);
      if (!kind || !title || !Number.isFinite(eventTimeMs) || eventTimeMs <= 0) continue;
      valid.push({
        id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `evt_${valid.length + 1}`,
        kind,
        title,
        baseAsset: typeof rec.baseAsset === 'string' ? rec.baseAsset.trim().toUpperCase() : undefined,
        eventTimeMs,
        source: typeof rec.source === 'string' && rec.source.trim() ? rec.source.trim() : 'ENV_CALENDAR',
      });
    }
    return {
      events: valid,
      status: 'VERIFIED',
      note: `已加载结构化财报/宏观日历事件 ${valid.length} 条`,
    };
  } catch {
    return {
      events: [],
      status: 'CONFLICT',
      note: 'MARKET_ENV_EVENTS_JSON 解析失败，事件窗口标为未知',
    };
  }
}

function sanitizeBatches(raw: unknown): EnvSplitBatchEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned: EnvSplitBatchEntry[] = [];
  for (const row of raw.slice(0, 10)) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const price = Number(rec.price);
    const quantity = Number(rec.quantity);
    if (Number.isFinite(price) && price > 0 && Number.isFinite(quantity) && quantity > 0) {
      cleaned.push({ price, quantity });
    }
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeOptionalNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function runWithBoundedConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }
  const runners = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => next());
  await Promise.all(runners);
  return results;
}

/**
 * Executes a full read-only Market Environment Filter snapshot using live public Binance USDⓈ-M klines.
 */
export async function runMarketEnvironmentFilter(
  request: MarketEnvironmentFilterRequest = {},
  options?: {
    env?: NodeJS.ProcessEnv;
    fetchKlines?: UsdmRawKlineFetcher;
    nowMs?: number;
  }
): Promise<MarketEnvironmentFilterResult> {
  const env = options?.env ?? process.env;
  const nowMs = options?.nowMs ?? Date.now();
  const thresholds = sanitizeEnvThresholds(request.thresholds);

  const rawWatchlist =
    Array.isArray(request.watchlist) && request.watchlist.length > 0
      ? request.watchlist
          .map((s) => String(s ?? '').trim())
          .filter(Boolean)
          .slice(0, MAX_WATCHLIST_SYMBOLS)
      : [...DEFAULT_ENV_WATCHLIST_SYMBOLS];

  const fetcher: UsdmRawKlineFetcher =
    options?.fetchKlines ??
    ((contractSymbol, interval, limit) =>
      fetchStrictUsdmKlines(contractSymbol, interval, limit, {
        env,
        forceRefresh: request.forceRefresh,
        nowMs,
      }));

  // 1. Fetch QQQUSDT benchmark 5m closed bars
  const qqqRes = await fetcher('QQQUSDT', '5m', 24);

  // 2. Resolve each watchlist entry; only fetch klines for valid Binance USDⓈ-M Perp contracts
  const symbolFeeds: EnvSymbolInputFeed[] = await runWithBoundedConcurrency(
    rawWatchlist,
    FETCH_CONCURRENCY,
    async (rawSymbol): Promise<EnvSymbolInputFeed> => {
      const identity = resolveUsdmEnvironmentContract(rawSymbol);
      if (!identity.valid) {
        return {
          symbol: rawSymbol,
          candles5m: null,
          candles1h: null,
          source: 'MISSING',
          fetchError: identity.rejectionReason,
        };
      }

      const [res5m, res1h] = await Promise.all([
        fetcher(identity.contractSymbol, '5m', 24),
        fetcher(identity.contractSymbol, '1h', 72),
      ]);

      const override =
        request.splitBatchesBySymbol?.[identity.contractSymbol] ??
        request.splitBatchesBySymbol?.[identity.canonicalSymbol] ??
        request.splitBatchesBySymbol?.[rawSymbol];

      return {
        symbol: rawSymbol,
        candles5m: res5m.candles,
        candles1h: res1h.candles,
        source: res5m.candles ? 'BINANCE_USDM_FAPI' : 'MISSING',
        fetchError: res5m.error ?? res1h.error,
        splitBatchesLong: sanitizeBatches(override?.long),
        splitBatchesShort: sanitizeBatches(override?.short),
        customStopLong: sanitizeOptionalNumber(override?.customStopLong),
        customStopShort: sanitizeOptionalNumber(override?.customStopShort),
        customTargetLong: sanitizeOptionalNumber(override?.customTargetLong),
        customTargetShort: sanitizeOptionalNumber(override?.customTargetShort),
      };
    }
  );

  // 3. Resolve event source (explicitly MISSING/UNKNOWN if no verified source provided)
  let events: EnvScheduledEvent[] = [];
  let eventSourceStatus: EnvEventSourceStatus = 'MISSING';
  let eventSourceNote = '未接入已校验的结构化财报/宏观日历源，事件窗口标为未知（不默认无事件）';

  if (request.eventSourceStatus) {
    eventSourceStatus = request.eventSourceStatus;
    events = Array.isArray(request.events) ? request.events : [];
    eventSourceNote =
      request.eventSourceNote ??
      (eventSourceStatus === 'VERIFIED'
        ? `已接收外部校验事件源 (${events.length} 条)`
        : '外部事件源状态非已校验，事件窗口标为未知');
  } else {
    const envCalendar = loadConfiguredEnvEvents(env);
    events = envCalendar.events;
    eventSourceStatus = envCalendar.status;
    eventSourceNote = envCalendar.note;
  }

  return evaluateMarketEnvironment({
    benchmarkQqqCandles5m: qqqRes.candles,
    benchmarkSource: qqqRes.candles ? 'BINANCE_USDM_FAPI' : 'MISSING',
    benchmarkError: qqqRes.error,
    symbolFeeds,
    events,
    eventSourceStatus,
    eventSourceNote,
    thresholds,
    nowMs,
  });
}

export function clearMarketEnvironmentKlineCache(): void {
  klineCache.clear();
}
