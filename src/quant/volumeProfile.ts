import type { Candle } from './types.ts';

export interface VolumeProfileBin {
  index: number;
  priceLow: number;
  priceHigh: number;
  midPrice: number;
  buyVolume: number;
  sellVolume: number;
  totalVolume: number;
  inValueArea: boolean;
  isPoc: boolean;
}

export interface VisibleVolumeProfile {
  bins: VolumeProfileBin[];
  minPrice: number;
  maxPrice: number;
  stepSize: number;
  totalVolume: number;
  maxBinVolume: number;
  pocPrice: number;
  pocIndex: number;
  vahPrice: number;
  valPrice: number;
  vaLowIndex: number;
  vaHighIndex: number;
  valueAreaPct: number;
  barCount: number;
  currentPriceZone: 'ABOVE_VAH' | 'INSIDE_VA' | 'BELOW_VAL';
  /** Mean volume density (0..1 relative to maxBinVolume) of bins strictly between lastClose and VAH */
  overheadDensityRatio: number;
  /** True when price holds above POC while overhead bins up to VAH form a thin LVN vacuum */
  overheadLvnVacuum: boolean;
  /** Mean volume density relative to average bin volume strictly below current price down to VAL/support */
  downsideDensityRatio: number;
  /** True when downside bins below current price form a thin (< 0.4x mean) air-pocket cliff */
  downsideLvnVacuum: boolean;
}

/**
 * Computes a TradingView-style Visible Range Volume Profile (VPVR / 筹码分布图)
 * across the provided visible candles.
 *
 * - Distributes each bar's volume across all price bins overlapped by [low, high].
 * - Splits buy vs. sell volume smoothly using close location within the candle range.
 * - Derives POC (Point of Control) and 70% Value Area (VAH / VAL) via standard
 *   Market Profile two-sided expansion around POC.
 */
export function computeVisibleVolumeProfile(
  candles: Candle[],
  options?: { binCount?: number; valueAreaPct?: number }
): VisibleVolumeProfile | null {
  if (!candles || candles.length === 0) return null;

  const binCount = Math.max(12, Math.min(80, Math.round(options?.binCount ?? 36)));
  const valueAreaPct = Math.max(0.5, Math.min(0.9, options?.valueAreaPct ?? 0.7));

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const c of candles) {
    if (Number.isFinite(c.low) && c.low < minPrice) minPrice = c.low;
    if (Number.isFinite(c.high) && c.high > maxPrice) maxPrice = c.high;
  }

  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || maxPrice <= 0) {
    return null;
  }

  // Handle flat price range cleanly
  if (maxPrice <= minPrice) {
    const pad = Math.max(minPrice * 0.002, 1e-6);
    minPrice = Math.max(0, minPrice - pad);
    maxPrice = maxPrice + pad;
  }

  const stepSize = (maxPrice - minPrice) / binCount;
  const buyVols = new Float64Array(binCount);
  const sellVols = new Float64Array(binCount);

  for (const c of candles) {
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    if (vol <= 0) continue;

    const barLow = Math.max(minPrice, Math.min(c.low, c.high));
    const barHigh = Math.min(maxPrice, Math.max(c.low, c.high));
    const barRange = barHigh - barLow;

    // Estimate buying pressure ratio from close location in bar range
    let buyRatio = 0.5;
    if (barRange > 1e-12) {
      const closeLoc = Math.max(0, Math.min(1, (c.close - barLow) / barRange));
      // Blend close position with candle polarity for realistic TV-style split
      const dirBias = c.close >= c.open ? 0.65 : 0.35;
      buyRatio = Math.max(0.08, Math.min(0.92, closeLoc * 0.55 + dirBias * 0.45));
    } else {
      buyRatio = c.close >= c.open ? 0.75 : 0.25;
    }

    const startIdx = Math.max(0, Math.min(binCount - 1, Math.floor((barLow - minPrice) / stepSize)));
    const endIdx = Math.max(
      startIdx,
      Math.min(binCount - 1, Math.floor((barHigh - minPrice) / stepSize))
    );

    if (startIdx === endIdx || barRange <= 1e-12) {
      buyVols[startIdx] += vol * buyRatio;
      sellVols[startIdx] += vol * (1 - buyRatio);
    } else {
      let overlapSum = 0;
      const overlaps: number[] = [];
      for (let i = startIdx; i <= endIdx; i++) {
        const bLow = minPrice + i * stepSize;
        const bHigh = bLow + stepSize;
        const overlap = Math.max(0, Math.min(barHigh, bHigh) - Math.max(barLow, bLow));
        overlaps.push(overlap);
        overlapSum += overlap;
      }
      const denom = overlapSum > 1e-12 ? overlapSum : endIdx - startIdx + 1;
      for (let i = startIdx; i <= endIdx; i++) {
        const weight = overlapSum > 1e-12 ? overlaps[i - startIdx] / denom : 1 / denom;
        const sliceVol = vol * weight;
        buyVols[i] += sliceVol * buyRatio;
        sellVols[i] += sliceVol * (1 - buyRatio);
      }
    }
  }

  let totalVolume = 0;
  let maxBinVolume = 0;
  let pocIndex = 0;

  const totals = new Float64Array(binCount);
  for (let i = 0; i < binCount; i++) {
    const t = buyVols[i] + sellVols[i];
    totals[i] = t;
    totalVolume += t;
    if (t > maxBinVolume) {
      maxBinVolume = t;
      pocIndex = i;
    }
  }

  if (totalVolume <= 0 || maxBinVolume <= 0) {
    return null;
  }

  // Standard Market Profile two-sided expansion around POC until >= valueAreaPct of totalVolume
  const targetVaVolume = totalVolume * valueAreaPct;
  let vaLowIndex = pocIndex;
  let vaHighIndex = pocIndex;
  let vaVolume = totals[pocIndex];

  while (vaVolume < targetVaVolume && (vaLowIndex > 0 || vaHighIndex < binCount - 1)) {
    const nextUp = vaHighIndex < binCount - 1 ? totals[vaHighIndex + 1] : -1;
    const nextDown = vaLowIndex > 0 ? totals[vaLowIndex - 1] : -1;

    if (nextUp >= nextDown && vaHighIndex < binCount - 1) {
      vaHighIndex += 1;
      vaVolume += totals[vaHighIndex];
    } else if (vaLowIndex > 0) {
      vaLowIndex -= 1;
      vaVolume += totals[vaLowIndex];
    } else {
      break;
    }
  }

  const bins: VolumeProfileBin[] = [];
  for (let i = 0; i < binCount; i++) {
    const priceLow = minPrice + i * stepSize;
    const priceHigh = priceLow + stepSize;
    bins.push({
      index: i,
      priceLow,
      priceHigh,
      midPrice: (priceLow + priceHigh) / 2,
      buyVolume: buyVols[i],
      sellVolume: sellVols[i],
      totalVolume: totals[i],
      inValueArea: i >= vaLowIndex && i <= vaHighIndex,
      isPoc: i === pocIndex,
    });
  }

  const pocPrice = bins[pocIndex].midPrice;
  const vahPrice = bins[vaHighIndex].priceHigh;
  const valPrice = bins[vaLowIndex].priceLow;
  const lastClose = candles[candles.length - 1].close;
  const currentPriceZone: VisibleVolumeProfile['currentPriceZone'] =
    lastClose > vahPrice ? 'ABOVE_VAH' : lastClose < valPrice ? 'BELOW_VAL' : 'INSIDE_VA';

  // Compute overhead Low-Volume Node (LVN) density between current price and VAH
  let overheadDensityRatio = 1;
  let overheadLvnVacuum = false;
  if (lastClose >= pocPrice * 0.999 && lastClose < vahPrice) {
    const overheadBins = bins.filter(
      (b) => b.midPrice > lastClose && b.priceLow < vahPrice && !b.isPoc
    );
    if (overheadBins.length > 0) {
      const meanOverheadVol =
        overheadBins.reduce((sum, b) => sum + b.totalVolume, 0) / overheadBins.length;
      overheadDensityRatio = Number(Math.min(1, meanOverheadVol / maxBinVolume).toFixed(3));
      // Vacuum threshold: average overhead node density <= 42% of POC peak
      overheadLvnVacuum = overheadDensityRatio <= 0.42;
    }
  }

  // Compute downside Low-Volume Node (LVN / Air-Pocket) density strictly below the POC/VAL shelf
  // when spot is hugging or slipping below POC (lastClose <= pocPrice * 1.005).
  // When VAL sits tightly against POC (a narrow support shelf), inspect bins immediately beneath VAL
  // so the air-pocket directly below the shelf is detected rather than hidden inside the POC shoulder.
  const meanBinVolume = totalVolume / Math.max(1, binCount);
  let downsideDensityRatio = 1;
  let downsideLvnVacuum = false;
  const shelfEdge =
    pocPrice - valPrice <= (maxPrice - minPrice) * 0.12
      ? Math.min(lastClose, valPrice)
      : Math.min(lastClose, pocPrice);
  const downsideBins = bins.filter((b) => b.midPrice < shelfEdge && !b.isPoc);
  if (downsideBins.length >= 2 && meanBinVolume > 0) {
    // Check immediate 4 bins right beneath the support shelf edge (or all downsideBins if fewer)
    const immediateBelow = downsideBins.slice(-Math.min(downsideBins.length, 4));
    const meanImmediateDownVol =
      immediateBelow.reduce((sum, b) => sum + b.totalVolume, 0) / immediateBelow.length;
    downsideDensityRatio = Number((meanImmediateDownVol / meanBinVolume).toFixed(3));
    // Air-pocket threshold: immediate bins below POC/VAL shelf have < 0.40x mean bin volume while spot hugs/breaks POC
    downsideLvnVacuum = downsideDensityRatio < 0.4 && lastClose <= pocPrice * 1.005;
  }

  return {
    bins,
    minPrice,
    maxPrice,
    stepSize,
    totalVolume,
    maxBinVolume,
    pocPrice,
    pocIndex,
    vahPrice,
    valPrice,
    vaLowIndex,
    vaHighIndex,
    valueAreaPct,
    barCount: candles.length,
    currentPriceZone,
    overheadDensityRatio,
    overheadLvnVacuum,
    downsideDensityRatio,
    downsideLvnVacuum,
  };
}
