import { calculateATR, calculateEMA } from './indicators.ts';
import type {
  Candle,
  IctAcceptanceState,
  IctAnalysisResult,
  IctDealingRange,
  IctDirection,
  IctFvgZone,
  IctLiquiditySweep,
  IctOrderBlock,
  IctStructureEvent,
  IctSwingPoint,
} from './types.ts';

export interface IctDetectorOptions {
  /** Number of bars on each side to confirm a Swing High / Swing Low fractal (default 3) */
  swingLookback?: number;
  /** Minimum FVG gap as percentage of close price to filter micro noise (default 0.08%) */
  minFvgPct?: number;
}

/**
 * Pure ICT / Smart Money Concepts Price Action Detector.
 * Computes Swing Points, BOS/CHoCH structure shifts, Fair Value Gaps (FVG),
 * institutional Order Blocks (OB), SSL/BSL Liquidity Sweeps, and
 * Premium / Discount / OTE (61.8%–78.6%) dealing range with zero lookahead leak
 * when queried progressively by bar index.
 */
/**
 * Unified freshness predicate for Order Blocks (shared by ict.ts, backtest.ts, and radarEngine.ts).
 * Rejects any OB that is:
 *  - not yet formed before `currentIndex`,
 *  - invalidated / mitigated (`mitigated === true` or `mitigatedIndex <= currentIndex`),
 *  - never departed by price (`hasDeparted !== true`),
 *  - already consumed on a prior bar (`consumedIndex !== null && consumedIndex < currentIndex`).
 */
export function isFreshIctOrderBlock(ob: IctOrderBlock, currentIndex: number): boolean {
  if (!ob || ob.index >= currentIndex) return false;
  if (ob.mitigated) return false;
  if (ob.mitigatedIndex !== null && ob.mitigatedIndex !== undefined && ob.mitigatedIndex <= currentIndex) {
    return false;
  }
  if (ob.hasDeparted !== true) return false;
  if (ob.consumedIndex !== null && ob.consumedIndex !== undefined && ob.consumedIndex < currentIndex) {
    return false;
  }
  return true;
}

/**
 * Unified freshness predicate for Fair Value Gaps (shared by ict.ts, backtest.ts, and radarEngine.ts).
 * Rejects any FVG that is unformed, mitigated, not departed, or already consumed prior to `currentIndex`.
 */
export function isFreshIctFvg(fvg: IctFvgZone, currentIndex: number): boolean {
  if (!fvg || fvg.startIndex >= currentIndex) return false;
  if (fvg.mitigated) return false;
  if (
    fvg.mitigatedIndex !== null &&
    fvg.mitigatedIndex !== undefined &&
    fvg.mitigatedIndex <= currentIndex
  ) {
    return false;
  }
  if (fvg.hasDeparted !== true) return false;
  if (
    fvg.consumedIndex !== null &&
    fvg.consumedIndex !== undefined &&
    fvg.consumedIndex < currentIndex
  ) {
    return false;
  }
  return true;
}

export function filterFreshIctOrderBlocks(
  obs: IctOrderBlock[],
  currentIndex: number,
  direction?: IctDirection
): IctOrderBlock[] {
  return obs.filter(
    (ob) => (!direction || ob.direction === direction) && isFreshIctOrderBlock(ob, currentIndex)
  );
}

export function filterFreshIctFvgs(
  fvgs: IctFvgZone[],
  currentIndex: number,
  direction?: IctDirection
): IctFvgZone[] {
  return fvgs.filter(
    (fvg) => (!direction || fvg.direction === direction) && isFreshIctFvg(fvg, currentIndex)
  );
}

export function analyzeIctPriceAction(
  candles: Candle[],
  options: IctDetectorOptions = {}
): IctAnalysisResult {
  const swingLookback = Math.max(2, Math.min(8, Math.floor(options.swingLookback ?? 3)));
  const minFvgPct = options.minFvgPct ?? 0.08;

  if (candles.length < swingLookback * 2 + 3) {
    return {
      bias: 'RANGING',
      swings: [],
      structureEvents: [],
      fvgs: [],
      orderBlocks: [],
      liquiditySweeps: [],
      dealingRange: null,
      activeBullishFvgs: [],
      activeBearishFvgs: [],
      activeBullishObs: [],
      activeBearishObs: [],
      freshBullishFvgs: [],
      freshBearishFvgs: [],
      freshBullishObs: [],
      freshBearishObs: [],
      highConsolidationBars: 0,
      acceptanceState: 'NEUTRAL',
      acceptanceNote: null,
    };
  }

  // 1. Detect fractal swing highs & swing lows (confirmed at pivotIndex + swingLookback)
  const swings: IctSwingPoint[] = [];
  for (let i = swingLookback; i < candles.length - swingLookback; i++) {
    const cur = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - swingLookback; j <= i + swingLookback; j++) {
      if (j === i) continue;
      if (candles[j].high >= cur.high) isHigh = false;
      if (candles[j].low <= cur.low) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) {
      swings.push({ index: i, time: cur.time, price: cur.high, kind: 'HIGH' });
    }
    if (isLow) {
      swings.push({ index: i, time: cur.time, price: cur.low, kind: 'LOW' });
    }
  }

  // Index confirmed swings by the bar at which they become known (index + swingLookback)
  const swingsConfirmedAt = new Map<number, IctSwingPoint[]>();
  for (const sw of swings) {
    const knownAt = sw.index + swingLookback;
    const list = swingsConfirmedAt.get(knownAt) ?? [];
    list.push(sw);
    swingsConfirmedAt.set(knownAt, list);
  }

  // 2. Walk bar-by-bar to detect BOS, CHoCH, Liquidity Sweeps, FVGs, and Order Blocks
  let bias: 'BULLISH' | 'BEARISH' | 'RANGING' = 'RANGING';
  let lastSwingHigh: IctSwingPoint | null = null;
  let lastSwingLow: IctSwingPoint | null = null;
  const brokenHighIndices = new Set<number>();
  const brokenLowIndices = new Set<number>();
  const sweptHighIndices = new Set<number>();
  const sweptLowIndices = new Set<number>();

  const structureEvents: IctStructureEvent[] = [];
  const fvgs: IctFvgZone[] = [];
  const orderBlocks: IctOrderBlock[] = [];
  const liquiditySweeps: IctLiquiditySweep[] = [];
  const obBarSet = new Set<string>();
  const atrSeries = calculateATR(candles, 14);

  const getSafeAtrAt = (idx: number): number => {
    const val = atrSeries[idx];
    if (val !== null && val !== undefined && Number.isFinite(val) && val > 0) return val;
    return Math.max(candles[idx].close * 0.008, 1e-8);
  };

  const recordOrderBlock = (
    breakIdx: number,
    direction: IctDirection,
    triggerType: 'BOS' | 'CHOCH' | 'FVG',
    createdAtIdx: number
  ) => {
    // Walk back up to 8 bars to find the last opposite-colored candle before displacement
    const searchStart = Math.max(0, breakIdx - 1);
    const searchEnd = Math.max(0, breakIdx - 8);
    for (let k = searchStart; k >= searchEnd; k--) {
      const c = candles[k];
      const isOpposite = direction === 'BULLISH' ? c.close < c.open : c.close > c.open;
      if (!isOpposite) continue;
      const key = `${direction}:${k}`;
      if (obBarSet.has(key)) return;
      obBarSet.add(key);

      // Check whether displacement bars between (k+1..createdAtIdx) have already departed the OB edge
      let departedAlready = false;
      for (let m = k + 1; m <= createdAtIdx; m++) {
        const mc = candles[m];
        const mAtr = getSafeAtrAt(m);
        if (
          direction === 'BULLISH'
            ? mc.low > c.high || mc.close > c.high + 0.35 * mAtr
            : mc.high < c.low || mc.close < c.low - 0.35 * mAtr
        ) {
          departedAlready = true;
          break;
        }
      }

      orderBlocks.push({
        id: `OB-${direction[0]}-${k}`,
        direction,
        index: k,
        time: c.time,
        high: c.high,
        low: c.low,
        midpoint: (c.high + c.low) / 2,
        mitigated: false,
        mitigatedIndex: null,
        firstTouchedIndex: null,
        hasDeparted: departedAlready,
        consumedIndex: null,
        triggerType,
      });
      return;
    }
  };

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];
    const safeAtr = getSafeAtrAt(i);

    // Activate any swing points confirmed on this bar
    const confirmed = swingsConfirmedAt.get(i);
    if (confirmed) {
      for (const sw of confirmed) {
        if (sw.kind === 'HIGH') lastSwingHigh = sw;
        else lastSwingLow = sw;
      }
    }

    // Update departure, first-touch, bounce-consumption, and mitigation status of previously formed FVGs & Order Blocks
    for (const fvg of fvgs) {
      if (fvg.mitigated || i <= fvg.startIndex) continue;

      if (!fvg.hasDeparted) {
        // Price must depart the newly created FVG before a pullback counts as a valid retest
        // (prevents an i+1 micro-wick below fvg.top from prematurely burning a fresh FVG)
        if (
          fvg.direction === 'BULLISH'
            ? bar.low > fvg.top || bar.close > fvg.top + 0.35 * safeAtr
            : bar.high < fvg.bottom || bar.close < fvg.bottom - 0.35 * safeAtr
        ) {
          fvg.hasDeparted = true;
        }
      } else if (fvg.consumedIndex === null || fvg.consumedIndex === undefined) {
        const touching =
          fvg.direction === 'BULLISH'
            ? bar.low <= fvg.top && bar.high >= fvg.bottom
            : bar.high >= fvg.bottom && bar.low <= fvg.top;

        if (touching) {
          if (fvg.firstTouchedIndex === null || fvg.firstTouchedIndex === undefined) {
            fvg.firstTouchedIndex = i;
          }
          // Only mark consumed once the pullback prints a confirming reversal bar inside/off the zone
          // (so multi-bar 2-3 candle pullbacks aren't blocked before the reversal bar closes)
          const confirmedReversal =
            fvg.direction === 'BULLISH'
              ? bar.close > bar.open && bar.close >= fvg.bottom
              : bar.close < bar.open && bar.close <= fvg.top;
          if (confirmedReversal) {
            fvg.consumedIndex = i;
          }
        } else if (fvg.firstTouchedIndex !== null && fvg.firstTouchedIndex !== undefined) {
          // Or mark consumed once price bounces away from the touched zone edge by >= 0.4 * ATR
          const bouncedAway =
            fvg.direction === 'BULLISH'
              ? bar.close >= fvg.top + 0.4 * safeAtr || bar.low >= fvg.top + 0.4 * safeAtr
              : bar.close <= fvg.bottom - 0.4 * safeAtr || bar.high <= fvg.bottom - 0.4 * safeAtr;
          if (bouncedAway) {
            fvg.consumedIndex = i;
          }
        }
      }

      if (fvg.direction === 'BULLISH' && bar.low <= fvg.bottom) {
        fvg.mitigated = true;
        fvg.mitigatedIndex = i;
      } else if (fvg.direction === 'BEARISH' && bar.high >= fvg.top) {
        fvg.mitigated = true;
        fvg.mitigatedIndex = i;
      }
    }

    for (const ob of orderBlocks) {
      if (ob.mitigated || i <= ob.index + 1) continue;

      if (!ob.hasDeparted) {
        if (
          ob.direction === 'BULLISH'
            ? bar.low > ob.high || bar.close > ob.high + 0.35 * safeAtr
            : bar.high < ob.low || bar.close < ob.low - 0.35 * safeAtr
        ) {
          ob.hasDeparted = true;
        }
      } else if (ob.consumedIndex === null || ob.consumedIndex === undefined) {
        const touching =
          ob.direction === 'BULLISH'
            ? bar.low <= ob.high && bar.high >= ob.low
            : bar.high >= ob.low && bar.low <= ob.high;

        if (touching) {
          if (ob.firstTouchedIndex === null || ob.firstTouchedIndex === undefined) {
            ob.firstTouchedIndex = i;
          }
          const confirmedReversal =
            ob.direction === 'BULLISH'
              ? bar.close > bar.open && bar.close >= ob.low
              : bar.close < bar.open && bar.close <= ob.high;
          if (confirmedReversal) {
            ob.consumedIndex = i;
          }
        } else if (ob.firstTouchedIndex !== null && ob.firstTouchedIndex !== undefined) {
          const bouncedAway =
            ob.direction === 'BULLISH'
              ? bar.close >= ob.high + 0.4 * safeAtr || bar.low >= ob.high + 0.4 * safeAtr
              : bar.close <= ob.low - 0.4 * safeAtr || bar.high <= ob.low - 0.4 * safeAtr;
          if (bouncedAway) {
            ob.consumedIndex = i;
          }
        }
      }

      // Consider an OB invalidated/mitigated once a candle closes cleanly through it
      if (ob.direction === 'BULLISH' && bar.close < ob.low) {
        ob.mitigated = true;
        ob.mitigatedIndex = i;
      } else if (ob.direction === 'BEARISH' && bar.close > ob.high) {
        ob.mitigated = true;
        ob.mitigatedIndex = i;
      }
    }

    // 2a. Fair Value Gap (3-candle imbalance: bar[i-2], bar[i-1], bar[i])
    if (i >= 2) {
      const cPrev2 = candles[i - 2];
      const cPrev1 = candles[i - 1];
      const refPrice = Math.max(bar.close, 1e-8);

      // Bullish FVG: bar.low > cPrev2.high & middle bar is bullish displacement
      if (bar.low > cPrev2.high && cPrev1.close > cPrev1.open) {
        const sizePct = ((bar.low - cPrev2.high) / refPrice) * 100;
        if (sizePct >= minFvgPct) {
          fvgs.push({
            id: `FVG-B-${i}`,
            direction: 'BULLISH',
            startIndex: i,
            time: cPrev1.time,
            top: bar.low,
            bottom: cPrev2.high,
            midpoint: (bar.low + cPrev2.high) / 2,
            sizePct,
            mitigated: false,
            mitigatedIndex: null,
            firstTouchedIndex: null,
            hasDeparted: false,
            consumedIndex: null,
          });
          if (sizePct >= minFvgPct * 2.2) {
            recordOrderBlock(i - 1, 'BULLISH', 'FVG', i);
          }
        }
      }

      // Bearish FVG: bar.high < cPrev2.low & middle bar is bearish displacement
      if (bar.high < cPrev2.low && cPrev1.close < cPrev1.open) {
        const sizePct = ((cPrev2.low - bar.high) / refPrice) * 100;
        if (sizePct >= minFvgPct) {
          fvgs.push({
            id: `FVG-S-${i}`,
            direction: 'BEARISH',
            startIndex: i,
            time: cPrev1.time,
            top: cPrev2.low,
            bottom: bar.high,
            midpoint: (cPrev2.low + bar.high) / 2,
            sizePct,
            mitigated: false,
            mitigatedIndex: null,
            firstTouchedIndex: null,
            hasDeparted: false,
            consumedIndex: null,
          });
          if (sizePct >= minFvgPct * 2.2) {
            recordOrderBlock(i - 1, 'BEARISH', 'FVG', i);
          }
        }
      }
    }

    // 2b. Structure Break (BOS / CHoCH) vs Liquidity Sweep
    if (lastSwingHigh && !brokenHighIndices.has(lastSwingHigh.index)) {
      if (bar.close > lastSwingHigh.price) {
        brokenHighIndices.add(lastSwingHigh.index);
        const type: 'BOS' | 'CHOCH' = bias === 'BEARISH' ? 'CHOCH' : 'BOS';
        bias = 'BULLISH';
        structureEvents.push({
          id: `${type}-B-${i}`,
          index: i,
          time: bar.time,
          type,
          direction: 'BULLISH',
          brokenLevel: lastSwingHigh.price,
          price: bar.close,
        });
        recordOrderBlock(i, 'BULLISH', type, i);
      } else if (
        bar.high > lastSwingHigh.price &&
        bar.close <= lastSwingHigh.price &&
        !sweptHighIndices.has(lastSwingHigh.index)
      ) {
        sweptHighIndices.add(lastSwingHigh.index);
        liquiditySweeps.push({
          id: `BSL-${i}`,
          index: i,
          time: bar.time,
          kind: 'BSL_SWEEP',
          sweptLevel: lastSwingHigh.price,
          wickPrice: bar.high,
          closePrice: bar.close,
        });
      }
    }

    if (lastSwingLow && !brokenLowIndices.has(lastSwingLow.index)) {
      if (bar.close < lastSwingLow.price) {
        brokenLowIndices.add(lastSwingLow.index);
        const type: 'BOS' | 'CHOCH' = bias === 'BULLISH' ? 'CHOCH' : 'BOS';
        bias = 'BEARISH';
        structureEvents.push({
          id: `${type}-S-${i}`,
          index: i,
          time: bar.time,
          type,
          direction: 'BEARISH',
          brokenLevel: lastSwingLow.price,
          price: bar.close,
        });
        recordOrderBlock(i, 'BEARISH', type, i);
      } else if (
        bar.low < lastSwingLow.price &&
        bar.close >= lastSwingLow.price &&
        !sweptLowIndices.has(lastSwingLow.index)
      ) {
        sweptLowIndices.add(lastSwingLow.index);
        liquiditySweeps.push({
          id: `SSL-${i}`,
          index: i,
          time: bar.time,
          kind: 'SSL_SWEEP',
          sweptLevel: lastSwingLow.price,
          wickPrice: bar.low,
          closePrice: bar.close,
        });
      }
    }
  }

  // 3. Compute Dealing Range (Premium / Discount / EQ 50% / OTE 61.8%–78.6%)
  const dealingRange = computeDealingRange(candles, swings, bias);

  const lastIdx = candles.length - 1;
  const activeBullishFvgs = fvgs.filter((z) => z.direction === 'BULLISH' && !z.mitigated);
  const activeBearishFvgs = fvgs.filter((z) => z.direction === 'BEARISH' && !z.mitigated);
  const activeBullishObs = orderBlocks.filter((o) => o.direction === 'BULLISH' && !o.mitigated);
  const activeBearishObs = orderBlocks.filter((o) => o.direction === 'BEARISH' && !o.mitigated);

  const freshBullishFvgs = filterFreshIctFvgs(fvgs, lastIdx, 'BULLISH');
  const freshBearishFvgs = filterFreshIctFvgs(fvgs, lastIdx, 'BEARISH');
  const freshBullishObs = filterFreshIctOrderBlocks(orderBlocks, lastIdx, 'BULLISH');
  const freshBearishObs = filterFreshIctOrderBlocks(orderBlocks, lastIdx, 'BEARISH');

  // 4. Compute High-Level Acceptance (以横代跌) vs True Top Rejection (真见顶)
  const acceptance = computeHighAcceptanceState(
    candles,
    dealingRange,
    liquiditySweeps,
    structureEvents
  );

  return {
    bias,
    swings,
    structureEvents,
    fvgs,
    orderBlocks,
    liquiditySweeps,
    dealingRange,
    activeBullishFvgs,
    activeBearishFvgs,
    activeBullishObs,
    activeBearishObs,
    freshBullishFvgs,
    freshBearishFvgs,
    freshBullishObs,
    freshBearishObs,
    highConsolidationBars: acceptance.highConsolidationBars,
    acceptanceState: acceptance.acceptanceState,
    acceptanceNote: acceptance.acceptanceNote,
  };
}

/**
 * Causal High-Level Acceptance vs. Rejection detector:
 * - HIGH_REJECTION: After a recent BSL sweep (within 3 bars), prints a high-volume bearish
 *   breakdown below EMA(9) or triggers a bearish CHoCH↓.
 * - HIGH_ACCEPTANCE (以横代跌 / 高位强势蓄力): Price sits in upper premium (>= 80% dealing range)
 *   and holds >= 6 consecutive closes hugging/above EMA(9) or EMA(26) while keeping pullback
 *   depth tight (< 0.6 × ATR on closes).
 */
function computeHighAcceptanceState(
  candles: Candle[],
  dealingRange: IctDealingRange | null,
  liquiditySweeps: IctLiquiditySweep[],
  structureEvents: IctStructureEvent[]
): {
  highConsolidationBars: number;
  acceptanceState: IctAcceptanceState;
  acceptanceNote: string | null;
} {
  const len = candles.length;
  if (len < 15 || !dealingRange) {
    return { highConsolidationBars: 0, acceptanceState: 'NEUTRAL', acceptanceNote: null };
  }

  const lastIdx = len - 1;
  const closes = candles.map((c) => c.close);
  const ema9Arr = calculateEMA(closes, 9);
  const ema26Arr = calculateEMA(closes, 26);
  const atrArr = calculateATR(candles, 14);
  const lastClose = candles[lastIdx].close;
  const safeAtr =
    atrArr[lastIdx] !== null && atrArr[lastIdx]! > 0
      ? atrArr[lastIdx]!
      : Math.max(lastClose * 0.006, 1e-8);

  // 20-bar mean volume (excluding latest bar if len > 20)
  const volSlice = candles.slice(Math.max(0, lastIdx - 20), lastIdx);
  const avgVol20 =
    volSlice.length > 0
      ? volSlice.reduce((s, c) => s + Math.max(0, c.volume), 0) / volSlice.length
      : 0;

  // A) Check True Top Rejection (真见顶): recent BSL_SWEEP within 3 bars + breakdown
  const latestBsl = [...liquiditySweeps]
    .reverse()
    .find((s) => s.kind === 'BSL_SWEEP' && lastIdx - s.index <= 3);

  if (latestBsl) {
    const hasBearishChochAfter = structureEvents.some(
      (ev) =>
        ev.index >= latestBsl.index &&
        ev.index <= lastIdx &&
        ev.direction === 'BEARISH' &&
        ev.type === 'CHOCH'
    );
    let hasBearishBreakdownBelowEma9 = false;
    for (let k = latestBsl.index; k <= lastIdx; k++) {
      const bar = candles[k];
      const e9 = ema9Arr[k];
      if (e9 === null) continue;
      const isBearishBody = bar.close < bar.open;
      const volConfirm = avgVol20 <= 0 || bar.volume >= avgVol20 * 1.18;
      if (isBearishBody && bar.close < e9 && volConfirm) {
        hasBearishBreakdownBelowEma9 = true;
        break;
      }
    }
    if (hasBearishChochAfter || hasBearishBreakdownBelowEma9) {
      return {
        highConsolidationBars: 0,
        acceptanceState: 'HIGH_REJECTION',
        acceptanceNote: hasBearishChochAfter
          ? '上方 BSL 扫荡后 3 根 K 线内触发看跌 CHoCH↓，确认高位见顶拒绝信号。'
          : '上方 BSL 扫荡后 3 根 K 线内放量阴线砸穿 EMA(9)，确认高位见顶拒绝。',
      };
    }
  }

  // B) Count consecutive bars hugging EMA9 / EMA26 in upper premium (>= 80% dealing range)
  const dealingPct = dealingRange.currentPricePct;
  const maxCheckWindow = Math.min(24, len - 1);
  let highConsolidationBars = 0;

  if (dealingPct >= 80) {
    const rangeLow = dealingRange.rangeLow;
    const span = Math.max(dealingRange.rangeHigh - dealingRange.rangeLow, 1e-8);

    // Find the longest trailing suffix [start..lastIdx] where every bar holds above EMA9/EMA26,
    // stays in upper range (>= 74% while building up to >= 80%), and never suffers a pullback >= 0.6 × ATR
    for (let length = maxCheckWindow; length >= 1; length--) {
      const start = len - length;
      let valid = true;
      let runningPeakClose = -Infinity;
      let runningPeakHigh = -Infinity;

      for (let k = start; k <= lastIdx; k++) {
        const bar = candles[k];
        const e9 = ema9Arr[k];
        const e26 = ema26Arr[k];
        const barPct = ((bar.close - rangeLow) / span) * 100;

        // Close must hold tightly on/above EMA9 or EMA26 (0.15% micro tolerance)
        const holdsEma =
          (e9 !== null && bar.close >= e9 * 0.9985) ||
          (e26 !== null && bar.close >= e26 * 0.9985);
        if (!holdsEma || barPct < 72) {
          valid = false;
          break;
        }

        if (bar.close > runningPeakClose) runningPeakClose = bar.close;
        if (bar.high > runningPeakHigh) runningPeakHigh = bar.high;

        // Tight pullback check: close drawdown from running peak < 0.6 × ATR
        // and intrabar wick drawdown < 0.9 × ATR
        if (
          runningPeakClose - bar.close > safeAtr * 0.6 ||
          runningPeakHigh - bar.low > safeAtr * 0.95
        ) {
          valid = false;
          break;
        }
      }

      if (valid) {
        highConsolidationBars = length;
        break;
      }
    }
  }

  if (dealingPct >= 80 && highConsolidationBars >= 6) {
    return {
      highConsolidationBars,
      acceptanceState: 'HIGH_ACCEPTANCE',
      acceptanceNote: `高位贴 EMA9 缩量蓄力不跌（连续 ${highConsolidationBars} 根承接，回调 < 0.6×ATR），深回调挂单易踏空；未触及上方大级别空OB前严禁摸顶做空！`,
    };
  }

  return {
    highConsolidationBars,
    acceptanceState: 'NEUTRAL',
    acceptanceNote: null,
  };
}

function computeDealingRange(
  candles: Candle[],
  swings: IctSwingPoint[],
  bias: 'BULLISH' | 'BEARISH' | 'RANGING'
): IctDealingRange | null {
  if (candles.length < 10) return null;
  const recentWindow = candles.slice(-60);
  const recentSwings = swings.filter((s) => s.index >= Math.max(0, candles.length - 80));

  const swingHighs = recentSwings.filter((s) => s.kind === 'HIGH');
  const swingLows = recentSwings.filter((s) => s.kind === 'LOW');

  const maxRecent60High = Math.max(...recentWindow.map((c) => c.high));
  const minRecent60Low = Math.min(...recentWindow.map((c) => c.low));

  const rangeHigh =
    swingHighs.length > 0
      ? Math.max(maxRecent60High, ...swingHighs.slice(-4).map((s) => s.price))
      : maxRecent60High;
  const rangeLow =
    swingLows.length > 0
      ? Math.min(minRecent60Low, ...swingLows.slice(-4).map((s) => s.price))
      : minRecent60Low;

  const span = rangeHigh - rangeLow;
  if (span <= 1e-8) return null;

  const lastClose = candles[candles.length - 1].close;
  const equilibrium = rangeLow + span * 0.5;
  const currentPricePct = Math.max(0, Math.min(100, ((lastClose - rangeLow) / span) * 100));

  // OTE (Optimal Trade Entry): 61.8% - 78.6% retracement of the active dealing leg
  const oteUpper = bias === 'BEARISH' ? rangeLow + span * 0.786 : rangeHigh - span * 0.618;
  const oteLower = bias === 'BEARISH' ? rangeLow + span * 0.618 : rangeHigh - span * 0.786;

  const zone: IctDealingRange['zone'] =
    currentPricePct >= 53 ? 'PREMIUM' : currentPricePct <= 47 ? 'DISCOUNT' : 'EQUILIBRIUM';
  const inOteZone = lastClose >= Math.min(oteLower, oteUpper) && lastClose <= Math.max(oteLower, oteUpper);

  return {
    rangeHigh,
    rangeLow,
    equilibrium,
    oteUpper: Math.max(oteLower, oteUpper),
    oteLower: Math.min(oteLower, oteUpper),
    currentPricePct,
    zone,
    inOteZone,
  };
}

/**
 * Helper to evaluate whether a candle at index `i` is touching an active (unmitigated as of bar `i`)
 * FVG or Order Block in the requested direction — strictly causal (no future leak).
 */
export function evaluateCausalIctBarTriggers(
  candles: Candle[],
  ict: IctAnalysisResult,
  index: number,
  options: {
    useFvg: boolean;
    useOrderBlock: boolean;
    useLiquiditySweep: boolean;
    requireDiscountPremium: boolean;
    /** When true, only allow fresh first-touch mitigation of an FVG/OB (blocks stale multi-touch entries) */
    freshZoneOnly?: boolean;
  }
): {
  bullishTrigger: string | null;
  bearishTrigger: string | null;
  structureBiasAtBar: 'BULLISH' | 'BEARISH' | 'RANGING';
  hasBullishStructureEvent: boolean;
  hasBearishStructureEvent: boolean;
} {
  const bar = candles[index];
  // Determine latest structure bias strictly at or before `index`
  let structureBiasAtBar: 'BULLISH' | 'BEARISH' | 'RANGING' = 'RANGING';
  let hasBullishStructureEvent = false;
  let hasBearishStructureEvent = false;

  for (const ev of ict.structureEvents) {
    if (ev.index > index) break;
    structureBiasAtBar = ev.direction;
    if (ev.index === index) {
      if (ev.direction === 'BULLISH') hasBullishStructureEvent = true;
      else hasBearishStructureEvent = true;
    }
  }

  // Rolling 40-bar equilibrium for causal premium/discount check
  const lookbackStart = Math.max(0, index - 40);
  let localHigh = -Infinity;
  let localLow = Infinity;
  for (let k = lookbackStart; k <= index; k++) {
    if (candles[k].high > localHigh) localHigh = candles[k].high;
    if (candles[k].low < localLow) localLow = candles[k].low;
  }
  const eq = (localHigh + localLow) / 2;
  const inDiscountOrEq = !options.requireDiscountPremium || bar.close <= eq * 1.006;
  const inPremiumOrEq = !options.requireDiscountPremium || bar.close >= eq * 0.994;

  let bullishTrigger: string | null = null;
  let bearishTrigger: string | null = null;

  // 1. Liquidity Sweep reversal on this bar (highest-conviction ICT stop hunt)
  if (options.useLiquiditySweep) {
    const sweep = ict.liquiditySweeps.find((s) => s.index === index);
    if (sweep?.kind === 'SSL_SWEEP' && bar.close >= bar.open) {
      bullishTrigger = 'ICT扫SSL流动性多';
    } else if (sweep?.kind === 'BSL_SWEEP' && bar.close <= bar.open) {
      bearishTrigger = 'ICT扫BSL流动性空';
    }
  }

  // 2. Pullback into active unmitigated FVG (strictly formed before index, not mitigated prior to index)
  if (options.useFvg && (!bullishTrigger || !bearishTrigger)) {
    for (let k = ict.fvgs.length - 1; k >= 0; k--) {
      const fvg = ict.fvgs[k];
      if (fvg.startIndex >= index) continue;
      if (index - fvg.startIndex > 45) break;
      const mitigatedBefore = fvg.mitigatedIndex !== null && fvg.mitigatedIndex < index;
      if (mitigatedBefore) continue;
      if (options.freshZoneOnly) {
        const hasCausalConsumptionState =
          fvg.hasDeparted !== undefined || fvg.consumedIndex !== undefined;
        if (hasCausalConsumptionState) {
          if (
            fvg.consumedIndex !== null &&
            fvg.consumedIndex !== undefined &&
            fvg.consumedIndex < index
          ) {
            continue;
          }
          // Require price to have departed before the retest touch on or before `index`
          if (
            fvg.firstTouchedIndex === null ||
            fvg.firstTouchedIndex === undefined ||
            fvg.firstTouchedIndex > index
          ) {
            continue;
          }
        } else if (
          fvg.firstTouchedIndex !== null &&
          fvg.firstTouchedIndex !== undefined &&
          fvg.firstTouchedIndex < index - 1
        ) {
          continue;
        }
      }

      if (
        !bullishTrigger &&
        fvg.direction === 'BULLISH' &&
        inDiscountOrEq &&
        bar.low <= fvg.top &&
        bar.close >= fvg.bottom &&
        bar.close > bar.open
      ) {
        bullishTrigger = 'ICT-FVG回踩多';
      }
      if (
        !bearishTrigger &&
        fvg.direction === 'BEARISH' &&
        inPremiumOrEq &&
        bar.high >= fvg.bottom &&
        bar.close <= fvg.top &&
        bar.close < bar.open
      ) {
        bearishTrigger = 'ICT-FVG回踩空';
      }
      if (bullishTrigger && bearishTrigger) break;
    }
  }

  // 3. Pullback into active unmitigated Order Block
  if (options.useOrderBlock && (!bullishTrigger || !bearishTrigger)) {
    for (let k = ict.orderBlocks.length - 1; k >= 0; k--) {
      const ob = ict.orderBlocks[k];
      if (ob.index >= index - 1) continue;
      if (index - ob.index > 55) break;
      const mitigatedBefore = ob.mitigatedIndex !== null && ob.mitigatedIndex < index;
      if (mitigatedBefore) continue;
      if (options.freshZoneOnly) {
        const hasCausalConsumptionState =
          ob.hasDeparted !== undefined || ob.consumedIndex !== undefined;
        if (hasCausalConsumptionState) {
          if (
            ob.consumedIndex !== null &&
            ob.consumedIndex !== undefined &&
            ob.consumedIndex < index
          ) {
            continue;
          }
          if (
            ob.firstTouchedIndex === null ||
            ob.firstTouchedIndex === undefined ||
            ob.firstTouchedIndex > index
          ) {
            continue;
          }
        } else if (
          ob.firstTouchedIndex !== null &&
          ob.firstTouchedIndex !== undefined &&
          ob.firstTouchedIndex < index - 1
        ) {
          continue;
        }
      }

      if (
        !bullishTrigger &&
        ob.direction === 'BULLISH' &&
        inDiscountOrEq &&
        bar.low <= ob.high &&
        bar.close >= ob.low &&
        bar.close > bar.open
      ) {
        bullishTrigger = 'ICT-OB订单块多';
      }
      if (
        !bearishTrigger &&
        ob.direction === 'BEARISH' &&
        inPremiumOrEq &&
        bar.high >= ob.low &&
        bar.close <= ob.high &&
        bar.close < bar.open
      ) {
        bearishTrigger = 'ICT-OB订单块空';
      }
      if (bullishTrigger && bearishTrigger) break;
    }
  }

  // 4. Fresh CHoCH reversal when no FVG/OB touched yet
  if (!bullishTrigger && hasBullishStructureEvent) {
    const ev = ict.structureEvents.find((e) => e.index === index && e.direction === 'BULLISH');
    if (ev?.type === 'CHOCH') {
      bullishTrigger = 'ICT-CHoCH反转多';
    }
  }
  if (!bearishTrigger && hasBearishStructureEvent) {
    const ev = ict.structureEvents.find((e) => e.index === index && e.direction === 'BEARISH');
    if (ev?.type === 'CHOCH') {
      bearishTrigger = 'ICT-CHoCH反转空';
    }
  }

  return {
    bullishTrigger,
    bearishTrigger,
    structureBiasAtBar,
    hasBullishStructureEvent,
    hasBearishStructureEvent,
  };
}
