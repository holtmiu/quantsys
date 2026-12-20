import type { Candle, MarketDataSource, SymbolId, Timeframe } from './types';

export interface OwnedCandleSeries {
  symbol: SymbolId;
  timeframe: Timeframe;
  candles: Candle[];
  source: MarketDataSource;
  loading: boolean;
}

export interface CachedSeriesEntry {
  candles: Candle[];
  source: MarketDataSource;
  updatedAt: number;
}

export function buildSeriesCacheKey(symbol: SymbolId, timeframe: Timeframe): string {
  return `${symbol.trim().toUpperCase()}::${timeframe}`;
}

/**
 * Ensures candles are strictly finite, positive, ascending in time, and deduplicated by timestamp.
 * Prevents Lightweight Charts runtime exceptions or visual spikes from malformed/out-of-order feeds.
 */
export function sanitizeCandlesForChart(raw: readonly Candle[]): Candle[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const byTime = new Map<number, Candle>();
  for (const c of raw) {
    if (
      !c ||
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0
    ) {
      continue;
    }
    const high = Math.max(c.high, c.open, c.close);
    const low = Math.min(c.low, c.open, c.close);
    const volume = Number.isFinite(c.volume) && c.volume >= 0 ? c.volume : 0;
    byTime.set(c.time, {
      time: c.time,
      open: c.open,
      high,
      low,
      close: c.close,
      volume,
    });
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

const EMPTY_CANDLES: Candle[] = [];

/**
 * Computes the immediate next owned candle series state when the user switches symbol or timeframe.
 * - If a cached series for `(nextSymbol, nextTimeframe)` exists, restores it immediately (zero flash).
 * - Otherwise clears `candles` to `EMPTY_CANDLES` with `loading: true` so the PREVIOUS symbol's candles
 *   can NEVER be displayed or patched under the new symbol's header.
 */
export function resolveSeriesTransition(
  current: OwnedCandleSeries,
  nextSymbol: SymbolId,
  nextTimeframe: Timeframe,
  cachedEntry?: CachedSeriesEntry | null
): OwnedCandleSeries {
  if (
    current.symbol === nextSymbol &&
    current.timeframe === nextTimeframe &&
    current.candles.length > 0
  ) {
    return current;
  }
  if (cachedEntry && cachedEntry.candles.length > 0) {
    return {
      symbol: nextSymbol,
      timeframe: nextTimeframe,
      candles: cachedEntry.candles,
      source: cachedEntry.source,
      loading: false,
    };
  }
  return {
    symbol: nextSymbol,
    timeframe: nextTimeframe,
    candles: EMPTY_CANDLES,
    source: 'simulated-feed',
    loading: true,
  };
}

/**
 * Safely merges a live ticker price into the last candle of `series`.
 * Guards against BOTH:
 *  1. Cross-symbol / cross-timeframe contamination (`series.symbol !== activeSymbol` or `timeframe` mismatch).
 *  2. Extreme scale mismatch outliers (e.g. >2.5x or <0.4x single-tick jump caused by stale/mismatched quotes).
 */
export function applyLivePriceToOwnedSeries(
  series: OwnedCandleSeries,
  activeSymbol: SymbolId,
  activeTimeframe: Timeframe,
  livePrice: number | undefined | null
): OwnedCandleSeries {
  if (!Number.isFinite(livePrice) || !livePrice || livePrice <= 0) {
    return series;
  }
  if (series.symbol !== activeSymbol || series.timeframe !== activeTimeframe) {
    return series;
  }
  if (series.candles.length === 0) {
    return series;
  }
  const last = series.candles[series.candles.length - 1];
  if (last.close === livePrice) {
    return series;
  }
  const referencePrice = last.close > 0 ? last.close : last.open;
  if (referencePrice > 0) {
    const ratio = livePrice / referencePrice;
    // Reject impossible single-tick scale jumps (e.g., 1320 -> 282 = 0.21x)
    if (ratio > 2.5 || ratio < 0.4) {
      return series;
    }
  }
  const updatedLast: Candle = {
    ...last,
    close: livePrice,
    high: Math.max(last.high, livePrice),
    low: Math.min(last.low, livePrice),
  };
  return {
    ...series,
    candles: [...series.candles.slice(0, -1), updatedLast],
  };
}

/**
 * Guards async responses (klines, sentiment, derivatives) against out-of-order completion
 * when switching symbols/timeframes rapidly.
 */
export function shouldCommitAsyncResponse(params: {
  requestId: number;
  latestRequestId: number;
  cancelled: boolean;
  responseSymbol?: string | null;
  expectedSymbol: SymbolId;
  responseTimeframe?: string | null;
  expectedTimeframe?: Timeframe;
}): boolean {
  if (params.cancelled) return false;
  if (params.requestId !== params.latestRequestId) return false;
  if (
    params.responseSymbol &&
    params.responseSymbol.trim().toUpperCase() !== params.expectedSymbol.trim().toUpperCase()
  ) {
    return false;
  }
  if (
    params.expectedTimeframe &&
    params.responseTimeframe &&
    params.responseTimeframe !== params.expectedTimeframe
  ) {
    return false;
  }
  return true;
}

/**
 * Returns candles strictly owned by `(activeSymbol, activeTimeframe)`.
 * Prevents stale render frames during symbol/timeframe transitions from exposing old candles.
 */
export function selectActiveOwnedCandles(
  series: OwnedCandleSeries,
  activeSymbol: SymbolId,
  activeTimeframe: Timeframe,
  cachedEntry?: CachedSeriesEntry | null
): Candle[] {
  if (series.symbol === activeSymbol && series.timeframe === activeTimeframe) {
    return series.candles;
  }
  if (cachedEntry && cachedEntry.candles.length > 0) {
    return cachedEntry.candles;
  }
  return EMPTY_CANDLES;
}
