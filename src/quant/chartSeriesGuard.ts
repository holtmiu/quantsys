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

export function isLiveMarketDataSource(source?: MarketDataSource | null): boolean {
  return source === 'live-binance' || source === 'live-yahoo' || source === 'live-multi';
}

/**
 * Prevents transient `simulated-feed` fallback quotes (e.g. deterministic 252.91 placeholders)
 * from downgrading or overwriting a symbol that already has a verified real exchange quote.
 */
export function shouldAcceptTickerUpdate(
  existing: { exchangeSource?: MarketDataSource; price?: number } | undefined,
  incomingSource: MarketDataSource
): boolean {
  if (
    existing &&
    isLiveMarketDataSource(existing.exchangeSource) &&
    Number.isFinite(existing.price) &&
    (existing.price ?? 0) > 0 &&
    !isLiveMarketDataSource(incomingSource)
  ) {
    return false;
  }
  return true;
}

/**
 * Ensures `activeSymbol` is always placed first in symbol batches (for REST ticker polls
 * and Binance WebSocket stream lists) so active custom perps are never truncated by slice caps.
 */
export function prioritizeActiveSymbol<T extends { symbol: SymbolId }>(
  items: readonly T[],
  activeSymbol: SymbolId
): T[] {
  const target = activeSymbol.trim().toUpperCase();
  const idx = items.findIndex((item) => item.symbol.trim().toUpperCase() === target);
  if (idx <= 0) return [...items];
  return [items[idx], ...items.slice(0, idx), ...items.slice(idx + 1)];
}

/**
 * Safely merges a live ticker price into the last candle of `series`.
 * Guards against:
 *  1. Source contamination: NEVER patch a real exchange series (`live-binance`/`live-yahoo`)
 *     with a `simulated-feed` fallback price (prevents fake +77% vertical spikes like 142.38 -> 252.91).
 *  2. Cross-symbol / cross-timeframe contamination (`series.symbol !== activeSymbol` or `timeframe` mismatch).
 *  3. Extreme scale mismatch outliers (e.g. >1.35x/<0.65x on fast intraday bars, >2.5x/<0.4x on HTF).
 */
export function applyLivePriceToOwnedSeries(
  series: OwnedCandleSeries,
  activeSymbol: SymbolId,
  activeTimeframe: Timeframe,
  livePrice: number | undefined | null,
  liveSource?: MarketDataSource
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
  // HARD INVARIANT: A simulated fallback quote must NEVER patch real exchange klines.
  if (isLiveMarketDataSource(series.source) && liveSource === 'simulated-feed') {
    return series;
  }
  const last = series.candles[series.candles.length - 1];
  if (last.close === livePrice) {
    return series;
  }
  const referencePrice = last.close > 0 ? last.close : last.open;
  if (referencePrice > 0) {
    const ratio = livePrice / referencePrice;
    const isIntraday =
      activeTimeframe === '1m' ||
      activeTimeframe === '5m' ||
      activeTimeframe === '15m' ||
      activeTimeframe === '1h';
    const maxRatio = isIntraday ? 1.35 : 2.5;
    const minRatio = isIntraday ? 0.65 : 0.4;
    if (ratio > maxRatio || ratio < minRatio) {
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
