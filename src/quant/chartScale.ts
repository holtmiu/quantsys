import { calculateSMA } from './indicators';
import type { Candle } from './types';

export interface PriceAxisHitInput {
  offsetX: number;
  containerWidth: number;
  priceScaleWidth: number;
}

export function isPointOnRightPriceAxis(input: PriceAxisHitInput): boolean {
  const { offsetX, containerWidth, priceScaleWidth } = input;
  if (!Number.isFinite(offsetX) || !Number.isFinite(containerWidth) || containerWidth <= 0) {
    return false;
  }
  const effectiveAxisWidth = Math.max(58, Math.min(120, Number.isFinite(priceScaleWidth) ? priceScaleWidth : 68));
  const axisLeft = Math.max(0, containerWidth - effectiveAxisWidth);
  return offsetX >= axisLeft && offsetX <= containerWidth;
}

export interface VerticalZoomRangeInput {
  from: number;
  to: number;
  /** Positive deltaY zooms out (expands Y range); negative deltaY zooms in (tightens Y range). */
  deltaY: number;
  /** Cursor vertical position inside the pane: 0 = top (to), 1 = bottom (from). Default 0.5. */
  anchorRatio?: number;
  /** Keep `from` anchored at 0 (ideal for Volume sub-pane). */
  anchorBottomAtZero?: boolean;
  /** Prevent `from` from dropping below 0 for positive-only assets. */
  clampMinZero?: boolean;
  /** Minimum allowed price span. */
  minSpan?: number;
}

export interface VerticalZoomRangeResult {
  from: number;
  to: number;
}

export function computeVerticalZoomRange(
  input: VerticalZoomRangeInput
): VerticalZoomRangeResult | null {
  const {
    from,
    to,
    deltaY,
    anchorRatio = 0.5,
    anchorBottomAtZero = false,
    clampMinZero = false,
  } = input;

  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    return null;
  }
  if (!Number.isFinite(deltaY) || deltaY === 0) {
    return { from, to };
  }

  const span = to - from;
  const clampedDelta = Math.max(-220, Math.min(220, deltaY));
  // Scroll up (deltaY < 0) => factor < 1 (zoom in vertically, stretch candles)
  // Scroll down (deltaY > 0) => factor > 1 (zoom out vertically, compress candles)
  const factor = Math.exp(clampedDelta * 0.0018);

  const absMid = Math.max(Math.abs((from + to) * 0.5), 1e-6);
  const minSpan = input.minSpan ?? Math.max(absMid * 0.0002, 1e-8);
  const maxSpan = Math.max(absMid * 50, span * 4, 1);

  const newSpan = Math.max(minSpan, Math.min(maxSpan, span * factor));

  if (anchorBottomAtZero) {
    return {
      from: 0,
      to: Math.max(minSpan, newSpan),
    };
  }

  const clampedAnchor = Math.max(0.05, Math.min(0.95, Number.isFinite(anchorRatio) ? anchorRatio : 0.5));
  // Anchor price under cursor stays fixed on screen
  const anchorPrice = to - clampedAnchor * span;
  let newTo = anchorPrice + clampedAnchor * newSpan;
  let newFrom = newTo - newSpan;

  if (clampMinZero && from >= 0 && newFrom < 0) {
    newFrom = 0;
    newTo = Math.max(minSpan, newSpan);
  }

  if (!Number.isFinite(newFrom) || !Number.isFinite(newTo) || newTo <= newFrom) {
    return { from, to };
  }
  return { from: newFrom, to: newTo };
}

/**
 * Computes a robust upper bound for the Volume sub-pane so a single 10x outlier spike
 * does not crush 95% of normal volume bars into unreadable 2px slivers.
 */
export function computeSmartVolumeAxisMax(volumes: number[]): number | null {
  const positive = volumes.filter((v) => Number.isFinite(v) && v > 0);
  if (positive.length === 0) return null;

  let maxVol = 0;
  for (const v of positive) {
    if (v > maxVol) maxVol = v;
  }
  if (positive.length < 12) {
    return maxVol * 1.12;
  }

  const sorted = [...positive].sort((a, b) => a - b);
  const p92 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.92))];
  if (p92 > 0 && maxVol > p92 * 4.2) {
    return Math.min(maxVol * 1.05, p92 * 3.6);
  }
  return maxVol * 1.12;
}

export interface VolumeBarStyleOptions {
  isLightTheme: boolean;
}

export interface StyledVolumeData {
  bars: Array<{
    time: number;
    value: number;
    color: string;
  }>;
  ma20: Array<{
    time: number;
    value: number;
  }>;
}

/**
 * Builds high-contrast volume histogram bars (highlighting >=1.8x MA20 surge bars)
 * plus a Volume MA(20) overlay curve for the dedicated Volume sub-pane.
 */
export function buildVolumeSeriesPayload(
  candles: Candle[],
  opts: VolumeBarStyleOptions
): StyledVolumeData {
  if (candles.length === 0) {
    return { bars: [], ma20: [] };
  }

  const volumes = candles.map((c) => (Number.isFinite(c.volume) && c.volume >= 0 ? c.volume : 0));
  const maArr = calculateSMA(volumes, 20);

  const upNormal = opts.isLightTheme ? 'rgba(14, 159, 110, 0.72)' : 'rgba(14, 203, 129, 0.72)';
  const upSurge = opts.isLightTheme ? 'rgba(10, 145, 98, 0.96)' : 'rgba(14, 203, 129, 0.96)';
  const downNormal = opts.isLightTheme ? 'rgba(224, 36, 36, 0.72)' : 'rgba(246, 70, 93, 0.72)';
  const downSurge = opts.isLightTheme ? 'rgba(205, 24, 24, 0.96)' : 'rgba(246, 70, 93, 0.96)';

  const bars: StyledVolumeData['bars'] = [];
  const ma20: StyledVolumeData['ma20'] = [];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const vol = volumes[i];
    const maVal = maArr[i];
    const isUp = c.close >= c.open;
    const isSurge = maVal !== null && maVal > 0 && vol >= maVal * 1.8;

    bars.push({
      time: c.time,
      value: vol,
      color: isUp ? (isSurge ? upSurge : upNormal) : isSurge ? downSurge : downNormal,
    });

    if (maVal !== null && Number.isFinite(maVal)) {
      ma20.push({
        time: c.time,
        value: maVal,
      });
    }
  }

  return { bars, ma20 };
}

export interface ChartAnchorPoint {
  time: number;
  price: number;
}

export type ChartDrawing =
  | { id: string; type: 'hline'; price: number; color: string }
  | { id: string; type: 'trendline'; p1: ChartAnchorPoint; p2: ChartAnchorPoint; color: string }
  | { id: string; type: 'fib'; p1: ChartAnchorPoint; p2: ChartAnchorPoint }
  | { id: string; type: 'measure'; p1: ChartAnchorPoint; p2: ChartAnchorPoint };

const CHART_DRAWINGS_STORAGE_KEY = 'quantdesk_chart_drawings_v1';

export function loadPersistedChartDrawings(): Record<string, ChartDrawing[]> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CHART_DRAWINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, ChartDrawing[]>;
  } catch {
    return {};
  }
}

export function savePersistedChartDrawings(map: Record<string, ChartDrawing[]>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CHART_DRAWINGS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Maps any timestamp `ts` to an exact/interpolated logical bar index in `candles`
 * using binary search, so overnight & weekend gaps on US/HK/CN stocks never cause
 * drawings (trendlines, Fib retracements, rulers) to jump off-screen when zoomed in.
 */
export function findLogicalIndexForTime(
  candles: ReadonlyArray<{ time: number }>,
  ts: number
): number | null {
  const n = candles.length;
  if (n === 0 || !Number.isFinite(ts)) return null;
  if (n === 1) return ts === candles[0].time ? 0 : null;

  const firstTime = candles[0].time;
  const lastTime = candles[n - 1].time;

  if (ts <= firstTime) {
    const firstStep = Math.max(1, candles[1].time - firstTime);
    return (ts - firstTime) / firstStep;
  }
  if (ts >= lastTime) {
    const lastStep = Math.max(1, lastTime - candles[n - 2].time);
    return n - 1 + (ts - lastTime) / lastStep;
  }

  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const mt = candles[mid].time;
    if (mt === ts) return mid;
    if (mt < ts) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // Now hi < lo and candles[hi].time < ts < candles[lo].time
  const leftTime = candles[hi].time;
  const rightTime = candles[lo].time;
  const span = Math.max(1, rightTime - leftTime);
  return hi + (ts - leftTime) / span;
}

export interface TrackedPriceMarker {
  price: number;
  label: string;
}

export interface OffscreenLevelsSummary {
  aboveCount: number;
  belowCount: number;
  maxAbovePrice: number | null;
  minBelowPrice: number | null;
  nearestAboveLabel: string | null;
  nearestBelowLabel: string | null;
}

/**
 * Detects user-pinned/drawn resistance, support, or alert price levels that fall outside
 * the currently zoomed visible Y-axis price window so the chart can surface a compact
 * edge cue instead of letting them silently disappear when zoomed in.
 */
export function summarizeOffscreenLevels(
  levels: ReadonlyArray<TrackedPriceMarker>,
  visibleMinPrice: number,
  visibleMaxPrice: number
): OffscreenLevelsSummary {
  const empty: OffscreenLevelsSummary = {
    aboveCount: 0,
    belowCount: 0,
    maxAbovePrice: null,
    minBelowPrice: null,
    nearestAboveLabel: null,
    nearestBelowLabel: null,
  };
  if (
    levels.length === 0 ||
    !Number.isFinite(visibleMinPrice) ||
    !Number.isFinite(visibleMaxPrice) ||
    visibleMaxPrice <= visibleMinPrice
  ) {
    return empty;
  }

  let aboveCount = 0;
  let belowCount = 0;
  let maxAbovePrice: number | null = null;
  let nearestAbovePrice = Number.POSITIVE_INFINITY;
  let nearestAboveLabel: string | null = null;
  let minBelowPrice: number | null = null;
  let nearestBelowPrice = Number.NEGATIVE_INFINITY;
  let nearestBelowLabel: string | null = null;

  for (const item of levels) {
    if (!Number.isFinite(item.price) || item.price <= 0) continue;
    if (item.price > visibleMaxPrice) {
      aboveCount += 1;
      if (maxAbovePrice === null || item.price > maxAbovePrice) maxAbovePrice = item.price;
      if (item.price < nearestAbovePrice) {
        nearestAbovePrice = item.price;
        nearestAboveLabel = item.label;
      }
    } else if (item.price < visibleMinPrice) {
      belowCount += 1;
      if (minBelowPrice === null || item.price < minBelowPrice) minBelowPrice = item.price;
      if (item.price > nearestBelowPrice) {
        nearestBelowPrice = item.price;
        nearestBelowLabel = item.label;
      }
    }
  }

  return {
    aboveCount,
    belowCount,
    maxAbovePrice,
    minBelowPrice,
    nearestAboveLabel,
    nearestBelowLabel,
  };
}

