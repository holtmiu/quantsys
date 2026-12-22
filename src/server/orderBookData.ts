import { getSymbolMeta, isPerpetualSymbol, isValidCanonicalSymbol } from '../quant/marketGenerator.ts';
import type { LiveOrderBookResponse, OrderBookRawLevel } from '../quant/orderBook.ts';
import type { MarketType, SymbolId } from '../quant/types.ts';
import { parseBinanceProxyBaseUrl } from './liveExecution.ts';

const DEPTH_TIMEOUT_MS = 3200;
const DEPTH_CACHE_TTL_MS = 1500;
const USER_AGENT = 'Mozilla/5.0';

interface DepthCacheEntry {
  expiresAt: number;
  value: LiveOrderBookResponse;
}

const depthCache = new Map<string, DepthCacheEntry>();

function resolveBinanceDepthEndpoint(isFutures: boolean): {
  baseUrl: string;
  fallbackBaseUrl: string;
  apiPath: string;
  headers: Record<string, string>;
} {
  const proxyToken = String(process.env.BINANCE_PROXY_TOKEN ?? '').trim();
  const headers: Record<string, string> = proxyToken ? { 'X-Proxy-Token': proxyToken } : {};
  if (isFutures) {
    const proxyBase = parseBinanceProxyBaseUrl(process.env.BINANCE_FUTURES_BASE_URL);
    return {
      baseUrl: proxyBase ?? 'https://fapi.binance.com',
      fallbackBaseUrl: 'https://fapi.binance.com',
      apiPath: '/fapi/v1/depth',
      headers: proxyBase ? headers : {},
    };
  }
  const proxyBase = parseBinanceProxyBaseUrl(process.env.BINANCE_API_BASE_URL);
  return {
    baseUrl: proxyBase ?? 'https://api.binance.com',
    fallbackBaseUrl: 'https://api.binance.com',
    apiPath: '/api/v3/depth',
    headers: proxyBase ? headers : {},
  };
}

async function fetchJsonSafe(
  url: string,
  timeoutMs = DEPTH_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
  extraHeaders?: Record<string, string>
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...(extraHeaders ?? {}),
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseRawLevels(raw: unknown): OrderBookRawLevel[] {
  if (!Array.isArray(raw)) return [];
  const levels: OrderBookRawLevel[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const price = Number(row[0]);
    const qty = Number(row[1]);
    if (Number.isFinite(price) && Number.isFinite(qty) && price > 0 && qty > 0) {
      levels.push([price, qty]);
    }
  }
  return levels;
}

function normalizeDepthLimit(limit: number): 20 | 50 | 100 | 500 {
  if (!Number.isFinite(limit) || limit <= 20) return 20;
  if (limit <= 50) return 50;
  if (limit <= 100) return 100;
  return 500;
}

function resolveExchangePair(symbol: SymbolId): {
  supported: boolean;
  binancePair: string | null;
  okxBase: string | null;
  okxQuote: string | null;
  forceFutures: boolean;
} {
  const upper = symbol.trim().toUpperCase();
  if (!isValidCanonicalSymbol(upper)) {
    return { supported: false, binancePair: null, okxBase: null, okxQuote: null, forceFutures: false };
  }

  const forceFutures = isPerpetualSymbol(upper);
  const meta = getSymbolMeta(upper);
  if (meta.assetClass === 'CRYPTO' || upper.includes('/USDT') || upper.includes('/USDC') || forceFutures) {
    const clean = upper.replace(':PERP', '');
    const parts = clean.split('/');
    const base = (parts[0] ?? '').replace(/[^A-Z0-9]/g, '');
    const quote = (parts[1] ?? 'USDT').replace(/[^A-Z0-9]/g, '');
    const pair = (meta.binancePair ?? `${base}${quote}`).replace(/[^A-Z0-9]/g, '');
    if (/^[A-Z0-9]{2,24}$/.test(pair)) {
      return {
        supported: true,
        binancePair: pair,
        okxBase: base || null,
        okxQuote: quote || 'USDT',
        forceFutures,
      };
    }
  }

  return { supported: false, binancePair: null, okxBase: null, okxQuote: null, forceFutures: false };
}

/**
 * Fetches 100% live Level-2 Order Book depth from allowlisted public exchange APIs
 * (Binance Spot/Futures with OKX & Bybit public fallback). Never synthesizes fake depth.
 */
export async function fetchLiveOrderBook(
  rawSymbol: SymbolId,
  requestedMarketType: MarketType = 'SPOT',
  requestedLimit = 50,
  fetchImpl: typeof fetch = fetch,
  options?: { bypassCache?: boolean }
): Promise<LiveOrderBookResponse> {
  const symbol = rawSymbol.trim().toUpperCase();
  const limit = normalizeDepthLimit(requestedLimit);
  const resolved = resolveExchangePair(symbol);
  const marketType: MarketType = resolved.forceFutures
    ? 'FUTURES'
    : requestedMarketType === 'FUTURES'
      ? 'FUTURES'
      : 'SPOT';

  if (!resolved.supported || !resolved.binancePair) {
    return {
      supported: false,
      symbol,
      marketType,
      venue: 'NONE',
      source: 'unsupported',
      lastUpdateId: null,
      updatedAtMs: Date.now(),
      bids: [],
      asks: [],
      reason:
        '当前标的为传统股指/现货，免费行情源不提供逐档 Level-2 委托盘口；切换加密标的或币安美股永续 (:PERP) 即可查看真实动态订单本。',
    };
  }

  const cacheKey = `${symbol}|${marketType}|${limit}`;
  const now = Date.now();
  const cached = depthCache.get(cacheKey);
  if (!options?.bypassCache && cached && cached.expiresAt > now) {
    return cached.value;
  }

  const isFutures = marketType === 'FUTURES';
  const ep = resolveBinanceDepthEndpoint(isFutures);
  const qs = new URLSearchParams({
    symbol: resolved.binancePair,
    limit: String(limit),
  });

  // 1. Primary: Binance Spot or USD-M Futures depth (via user's configured proxy if present)
  let bnRaw = (await fetchJsonSafe(
    `${ep.baseUrl}${ep.apiPath}?${qs.toString()}`,
    DEPTH_TIMEOUT_MS,
    fetchImpl,
    ep.headers
  )) as Record<string, unknown> | null;

  if ((!bnRaw || !Array.isArray(bnRaw.bids)) && ep.baseUrl !== ep.fallbackBaseUrl) {
    bnRaw = (await fetchJsonSafe(
      `${ep.fallbackBaseUrl}${ep.apiPath}?${qs.toString()}`,
      DEPTH_TIMEOUT_MS,
      fetchImpl
    )) as Record<string, unknown> | null;
  }

  if (bnRaw && Array.isArray(bnRaw.bids) && Array.isArray(bnRaw.asks)) {
    const bids = parseRawLevels(bnRaw.bids);
    const asks = parseRawLevels(bnRaw.asks);
    if (bids.length > 0 && asks.length > 0) {
      const value: LiveOrderBookResponse = {
        supported: true,
        symbol,
        marketType,
        venue: 'BINANCE',
        source: isFutures ? 'live-binance-futures' : 'live-binance-spot',
        lastUpdateId: Number.isFinite(Number(bnRaw.lastUpdateId)) ? Number(bnRaw.lastUpdateId) : null,
        updatedAtMs: Date.now(),
        bids,
        asks,
      };
      depthCache.set(cacheKey, { expiresAt: Date.now() + DEPTH_CACHE_TTL_MS, value });
      return value;
    }
  }

  // 2. Secondary public fallback: OKX books (for standard crypto pairs)
  if (resolved.okxBase && resolved.okxQuote && !resolved.forceFutures) {
    const instId = isFutures
      ? `${resolved.okxBase}-${resolved.okxQuote}-SWAP`
      : `${resolved.okxBase}-${resolved.okxQuote}`;
    const okxQs = new URLSearchParams({
      instId,
      sz: String(Math.min(limit, 400)),
    });
    const okxRaw = (await fetchJsonSafe(
      `https://www.okx.com/api/v5/market/books?${okxQs.toString()}`,
      DEPTH_TIMEOUT_MS,
      fetchImpl
    )) as { data?: Array<{ bids?: unknown; asks?: unknown; ts?: string }> } | null;
    const book = okxRaw?.data?.[0];
    if (book && Array.isArray(book.bids) && Array.isArray(book.asks)) {
      const bids = parseRawLevels(book.bids);
      const asks = parseRawLevels(book.asks);
      if (bids.length > 0 && asks.length > 0) {
        const value: LiveOrderBookResponse = {
          supported: true,
          symbol,
          marketType,
          venue: 'OKX',
          source: 'live-okx',
          lastUpdateId: book.ts ? Number(book.ts) : null,
          updatedAtMs: Date.now(),
          bids,
          asks,
        };
        depthCache.set(cacheKey, { expiresAt: Date.now() + DEPTH_CACHE_TTL_MS, value });
        return value;
      }
    }
  }

  // 3. Tertiary public fallback: Bybit orderbook
  {
    const bybitQs = new URLSearchParams({
      category: isFutures ? 'linear' : 'spot',
      symbol: resolved.binancePair,
      limit: String(Math.min(limit, isFutures ? 500 : 200)),
    });
    const bybitRaw = (await fetchJsonSafe(
      `https://api.bybit.com/v5/market/orderbook?${bybitQs.toString()}`,
      DEPTH_TIMEOUT_MS,
      fetchImpl
    )) as { result?: { b?: unknown; a?: unknown; u?: number } } | null;
    const book = bybitRaw?.result;
    if (book && Array.isArray(book.b) && Array.isArray(book.a)) {
      const bids = parseRawLevels(book.b);
      const asks = parseRawLevels(book.a);
      if (bids.length > 0 && asks.length > 0) {
        const value: LiveOrderBookResponse = {
          supported: true,
          symbol,
          marketType,
          venue: 'BYBIT',
          source: 'live-bybit',
          lastUpdateId: Number.isFinite(Number(book.u)) ? Number(book.u) : null,
          updatedAtMs: Date.now(),
          bids,
          asks,
        };
        depthCache.set(cacheKey, { expiresAt: Date.now() + DEPTH_CACHE_TTL_MS, value });
        return value;
      }
    }
  }

  return {
    supported: false,
    symbol,
    marketType,
    venue: 'BINANCE',
    source: 'unsupported',
    lastUpdateId: null,
    updatedAtMs: Date.now(),
    bids: [],
    asks: [],
    reason: '暂时无法从上游交易所拉取该标的盘口深度（可能未上线该市场类型或网络超时），稍后会自动重试。',
  };
}
