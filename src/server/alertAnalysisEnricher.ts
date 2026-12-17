import { computeNetRAfterCosts } from '../quant/alertTimeAndRules.ts';
import { buildSymbolQuantTelemetry } from '../quant/quantTelemetry.ts';
import { computeVisibleVolumeProfile } from '../quant/volumeProfile.ts';
import type {
  AlertAsyncTechnicalAnalysis,
  AlertTriggerEvent,
  Candle,
} from '../quant/types.ts';

const DEFAULT_FEE_BPS_ROUND_TRIP = 10; // 5bps taker * 2 sides
const DEFAULT_SLIPPAGE_BPS_ROUND_TRIP = 6; // 3bps slippage * 2 sides

export type UsdmKlinesFetcher = (
  contractSymbol: string,
  interval: '1h' | '5m' | '1m',
  limit: number
) => Promise<Candle[]>;

/**
 * Fetches public Binance USDⓈ-M klines directly from fapi (or configured BINANCE_FUTURES_BASE_URL proxy).
 * Strictly uses USDⓈ-M futures klines — NEVER falls back to spot or US equity feeds!
 */
export async function fetchBinanceUsdmPublicKlines(
  contractSymbol: string,
  interval: '1h' | '5m' | '1m',
  limit = 120,
  options?: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    startTimeMs?: number;
    endTimeMs?: number;
  }
): Promise<Candle[]> {
  const env = options?.env ?? process.env;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const rawBase = String(env.BINANCE_FUTURES_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const baseUrl =
    rawBase && (rawBase.startsWith('https://') || rawBase.startsWith('http://127.0.0.1'))
      ? rawBase
      : 'https://fapi.binance.com';
  const proxyToken = String(env.BINANCE_PROXY_TOKEN ?? '').trim();

  const qs = new URLSearchParams({
    symbol: contractSymbol.toUpperCase(),
    interval,
    limit: String(Math.max(1, Math.min(500, limit))),
  });
  if (typeof options?.startTimeMs === 'number' && options.startTimeMs > 0) {
    qs.set('startTime', String(Math.floor(options.startTimeMs)));
  }
  if (typeof options?.endTimeMs === 'number' && options.endTimeMs > 0) {
    qs.set('endTime', String(Math.floor(options.endTimeMs)));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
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
    if (!res.ok) return [];
    const rows = (await res.json()) as unknown[];
    if (!Array.isArray(rows)) return [];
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
    return candles;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pure async-safe technical structure analyzer for a triggered USDⓈ-M alert.
 * Computes 1h volume-profile POC/VAL/VAH, nearest resistance/support, structural invalidation level,
 * 5m closed-candle confirmation, and fee+slippage-adjusted Net R.
 * - Insufficient data -> explicitly marked `UNVERIFIED`
 * - NEVER shrinks stop-loss to chase an artificial 3R ratio!
 * - Errors are caught and returned as `FAILED` so fact notifications are NEVER blocked.
 */
export async function computeAsyncAlertAnalysis(params: {
  event: AlertTriggerEvent;
  fetchKlines?: UsdmKlinesFetcher;
  nowMs?: number;
}): Promise<AlertAsyncTechnicalAnalysis> {
  const nowMs = params.nowMs ?? Date.now();
  const fetchKlines =
    params.fetchKlines ??
    ((sym, iv, lim) => fetchBinanceUsdmPublicKlines(sym, iv, lim));

  try {
    const [candles1h, candles5m] = await Promise.all([
      fetchKlines(params.event.contractSymbol, '1h', 120),
      fetchKlines(params.event.contractSymbol, '5m', 24),
    ]);

    if (candles1h.length < 24 || candles5m.length < 3) {
      return {
        status: 'UNVERIFIED',
        computedAtMs: nowMs,
        feeBpsRoundTrip: DEFAULT_FEE_BPS_ROUND_TRIP,
        slippageBpsRoundTrip: DEFAULT_SLIPPAGE_BPS_ROUND_TRIP,
        netR: null,
        note: `1h(${candles1h.length}根) 或 5m(${candles5m.length}根) 样本不足，筹码与净R标为未验证`,
      };
    }

    const vpvr1h = computeVisibleVolumeProfile(candles1h, { binCount: 36 });
    const telemetry1h = buildSymbolQuantTelemetry({
      symbol: params.event.symbol,
      timeframe: '1h',
      candles: candles1h,
      livePrice: params.event.latestPrice,
    });

    const nearestSupport =
      telemetry1h.structureAndVpvr.nearestSupports[0]?.price ?? vpvr1h?.valPrice ?? null;
    const nearestResistance =
      telemetry1h.structureAndVpvr.nearestResistances[0]?.price ?? vpvr1h?.vahPrice ?? null;

    // Last closed 5m candle (exclude currently forming bar if candle time + 300s > nowSec)
    const nowSec = Math.floor(nowMs / 1000);
    const closed5mBars = candles5m.filter((c) => c.time + 300 <= nowSec + 5);
    const lastClosed5m =
      closed5mBars.length > 0 ? closed5mBars[closed5mBars.length - 1] : candles5m[candles5m.length - 2];

    let reclaimed5m: boolean | null = null;
    let confirm5mSummary = '暂无已收盘 5m 确认 K 线';
    if (lastClosed5m) {
      reclaimed5m =
        params.event.direction === 'BELOW'
          ? lastClosed5m.close > params.event.threshold
          : lastClosed5m.close < params.event.threshold;
      confirm5mSummary = reclaimed5m
        ? `最近已收盘 5m 收于 ${lastClosed5m.close}，已收回阈值 ${params.event.threshold}`
        : `最近已收盘 5m 收于 ${lastClosed5m.close}，位于阈值 ${params.event.threshold}${
            params.event.direction === 'BELOW' ? '下方' : '上方'
          }`;
    }

    // Structural invalidation strictly from real 1h/5m swing extremes — NEVER artificially tightened for 3R!
    const recent5mWindow = candles5m.slice(-6);
    const recent5mLow = Math.min(...recent5mWindow.map((c) => c.low));
    const recent5mHigh = Math.max(...recent5mWindow.map((c) => c.high));

    const entry = params.event.latestPrice;
    let invalidationPrice: number | null = null;
    let targetPrice: number | null = null;

    if (params.event.direction === 'BELOW') {
      // Support watch: invalidation below real structural swing low; target at nearest overhead resistance/POC
      invalidationPrice =
        nearestSupport !== null && nearestSupport < entry
          ? Math.min(nearestSupport, recent5mLow)
          : recent5mLow < entry
            ? recent5mLow
            : null;
      targetPrice =
        nearestResistance !== null && nearestResistance > entry
          ? nearestResistance
          : vpvr1h && vpvr1h.pocPrice > entry
            ? vpvr1h.pocPrice
            : null;
    } else {
      // Resistance/breakout watch: invalidation above real swing high (for rejection) or below swing low (for breakout)
      if (reclaimed5m === true) {
        invalidationPrice = recent5mHigh > entry ? recent5mHigh : null;
        targetPrice = nearestSupport !== null && nearestSupport < entry ? nearestSupport : null;
      } else {
        invalidationPrice = recent5mLow < entry ? recent5mLow : null;
        targetPrice =
          nearestResistance !== null && nearestResistance > entry ? nearestResistance : null;
      }
    }

    const netRResult =
      invalidationPrice !== null && targetPrice !== null
        ? computeNetRAfterCosts({
            entryPrice: entry,
            stopLossPrice: invalidationPrice,
            targetPrice,
            feeBpsRoundTrip: DEFAULT_FEE_BPS_ROUND_TRIP,
            slippageBpsRoundTrip: DEFAULT_SLIPPAGE_BPS_ROUND_TRIP,
          })
        : { netR: null, reason: '缺少有效对侧结构目标或真实失效位，净R标为未验证' };

    return {
      status: netRResult.netR !== null ? 'VERIFIED' : 'UNVERIFIED',
      computedAtMs: nowMs,
      timeframe1hPoc: vpvr1h?.pocPrice ?? null,
      timeframe1hVal: vpvr1h?.valPrice ?? null,
      timeframe1hVah: vpvr1h?.vahPrice ?? null,
      nearestSupport,
      nearestResistance,
      invalidationPrice,
      confirm5mSummary,
      reclaimed5m,
      feeBpsRoundTrip: DEFAULT_FEE_BPS_ROUND_TRIP,
      slippageBpsRoundTrip: DEFAULT_SLIPPAGE_BPS_ROUND_TRIP,
      netR: netRResult.netR,
      note:
        netRResult.netR !== null
          ? `1h筹码+5m收盘已核验（净R已扣双边手续费${DEFAULT_FEE_BPS_ROUND_TRIP}bps+滑点${DEFAULT_SLIPPAGE_BPS_ROUND_TRIP}bps，未人为压缩止损）`
          : netRResult.reason ?? '结构未完整验证',
    };
  } catch (err) {
    return {
      status: 'FAILED',
      computedAtMs: nowMs,
      feeBpsRoundTrip: DEFAULT_FEE_BPS_ROUND_TRIP,
      slippageBpsRoundTrip: DEFAULT_SLIPPAGE_BPS_ROUND_TRIP,
      netR: null,
      note: `异步结构分析失败（未阻塞触价事实推送）：${err instanceof Error ? err.message : 'unknown error'}`,
    };
  }
}
