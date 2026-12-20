import type { Candle } from './types';

export interface LogicalRangeSnapshot {
  from: number;
  to: number;
}

/**
 * Stable identity for a chart's logical dataset (symbol + timeframe cadence).
 * Deliberately excludes `candles[0].time` and sliding-window length buckets so
 * background kline refreshes or rolling new bars NEVER reset the user's pan or zoom.
 */
export function buildChartDatasetIdentity(symbol: string | undefined, candles: Candle[]): string {
  if (candles.length === 0) return '';
  let barStep = 0;
  if (candles.length > 1) {
    // Use the median/minimum positive step among the last few bars to avoid weekend gaps
    // distorting the timeframe cadence on equities/futures.
    const sampleStart = Math.max(1, candles.length - 12);
    let minStep = Number.POSITIVE_INFINITY;
    for (let i = sampleStart; i < candles.length; i++) {
      const diff = candles[i].time - candles[i - 1].time;
      if (diff > 0 && diff < minStep) {
        minStep = diff;
      }
    }
    if (Number.isFinite(minStep)) {
      barStep = minStep;
    } else {
      barStep = Math.max(0, candles[1].time - candles[0].time);
    }
  }
  return `${symbol ?? ''}:${barStep}`;
}

/**
 * Decide whether the chart should programmatically scroll to `inspectedCandleTime`.
 * Prevents the notorious "click once -> pan away -> next live tick teleports chart back" bug.
 */
export function shouldScrollToInspectedCandle(params: {
  inspectedCandleTime: number | null;
  lastScrolledTime: number | null;
  lastChartClickedTime: number | null;
}): boolean {
  const { inspectedCandleTime, lastScrolledTime, lastChartClickedTime } = params;
  if (inspectedCandleTime === null) return false;
  if (inspectedCandleTime === lastScrolledTime) return false;
  if (inspectedCandleTime === lastChartClickedTime) return false;
  return true;
}

/**
 * Compute a compensated visible logical range when `setData()` refreshes the SAME
 * `(symbol, timeframe)` series (for example, a background poll where a sliding window
 * dropped `k` oldest bars and appended `k` newest bars).
 *
 * - If the user was scrolled back viewing history (`prevRange.to < prevLength - 2.5`),
 *   shifts `{ from, to }` by the exact number of dropped leading bars so the exact same
 *   historical timestamps stay glued in place without jumping.
 * - If the user was following the live right edge, keeps the right-edge anchor intact.
 */
export function computePreservedLogicalRange(params: {
  prevRange: LogicalRangeSnapshot | null;
  prevFirstTime: number | null;
  prevLength: number;
  nextCandles: Candle[];
}): LogicalRangeSnapshot | null {
  const { prevRange, prevFirstTime, prevLength, nextCandles } = params;
  if (!prevRange || nextCandles.length === 0 || prevLength <= 0) return null;
  if (!Number.isFinite(prevRange.from) || !Number.isFinite(prevRange.to)) return null;

  const span = prevRange.to - prevRange.from;
  if (!(span > 0)) return null;

  const nextFirstTime = nextCandles[0].time;
  const userFollowingLiveEdge = prevRange.to >= prevLength - 2.5;

  if (prevFirstTime === null || nextFirstTime === prevFirstTime) {
    // Leading anchor unchanged — keep exact logical range (or follow newly appended live bars)
    const addedBars = nextCandles.length - prevLength;
    if (userFollowingLiveEdge && addedBars > 0) {
      return {
        from: prevRange.from + addedBars,
        to: prevRange.to + addedBars,
      };
    }
    return { from: prevRange.from, to: prevRange.to };
  }

  // Sliding window shifted `firstTime`: find how many bars shifted
  if (userFollowingLiveEdge) {
    const rightOffset = prevRange.to - (prevLength - 1);
    const nextTo = nextCandles.length - 1 + rightOffset;
    return {
      from: nextTo - span,
      to: nextTo,
    };
  }

  // User is viewing history: locate where `prevFirstTime` or `nextFirstTime` aligns
  // Estimate shifted index count via exact timestamp search or barStep fallback
  let shiftBars = 0;
  if (nextFirstTime > prevFirstTime) {
    // Old bars were dropped from the front; estimate how many using barStep
    let minStep = Number.POSITIVE_INFINITY;
    for (let i = 1; i < Math.min(nextCandles.length, 20); i++) {
      const d = nextCandles[i].time - nextCandles[i - 1].time;
      if (d > 0 && d < minStep) minStep = d;
    }
    if (Number.isFinite(minStep) && minStep > 0) {
      shiftBars = Math.round((nextFirstTime - prevFirstTime) / minStep);
    }
    const nextFrom = Math.max(-4, prevRange.from - shiftBars);
    return {
      from: nextFrom,
      to: nextFrom + span,
    };
  }

  // Extra older bars were prepended before `prevFirstTime`
  const oldFirstIdx = nextCandles.findIndex((c) => c.time >= prevFirstTime);
  if (oldFirstIdx > 0) {
    return {
      from: prevRange.from + oldFirstIdx,
      to: prevRange.to + oldFirstIdx,
    };
  }
  return { from: prevRange.from, to: prevRange.to };
}
