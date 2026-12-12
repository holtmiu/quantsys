import type {
  Candle,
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

  const recordOrderBlock = (
    breakIdx: number,
    direction: IctDirection,
    triggerType: 'BOS' | 'CHOCH' | 'FVG'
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
        triggerType,
      });
      return;
    }
  };

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];

    // Activate any swing points confirmed on this bar
    const confirmed = swingsConfirmedAt.get(i);
    if (confirmed) {
      for (const sw of confirmed) {
        if (sw.kind === 'HIGH') lastSwingHigh = sw;
        else lastSwingLow = sw;
      }
    }

    // Update mitigation & first-touch consumption status of previously formed FVGs & Order Blocks
    for (const fvg of fvgs) {
      if (fvg.mitigated || i <= fvg.startIndex) continue;
      if (fvg.firstTouchedIndex === null || fvg.firstTouchedIndex === undefined) {
        if (
          (fvg.direction === 'BULLISH' && bar.low <= fvg.top && bar.high >= fvg.bottom) ||
          (fvg.direction === 'BEARISH' && bar.high >= fvg.bottom && bar.low <= fvg.top)
        ) {
          fvg.firstTouchedIndex = i;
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
      if (ob.firstTouchedIndex === null || ob.firstTouchedIndex === undefined) {
        if (
          (ob.direction === 'BULLISH' && bar.low <= ob.high && bar.high >= ob.low) ||
          (ob.direction === 'BEARISH' && bar.high >= ob.low && bar.low <= ob.high)
        ) {
          ob.firstTouchedIndex = i;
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
          });
          if (sizePct >= minFvgPct * 2.2) {
            recordOrderBlock(i - 1, 'BULLISH', 'FVG');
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
          });
          if (sizePct >= minFvgPct * 2.2) {
            recordOrderBlock(i - 1, 'BEARISH', 'FVG');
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
        recordOrderBlock(i, 'BULLISH', type);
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
        recordOrderBlock(i, 'BEARISH', type);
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

  const activeBullishFvgs = fvgs.filter((z) => z.direction === 'BULLISH' && !z.mitigated);
  const activeBearishFvgs = fvgs.filter((z) => z.direction === 'BEARISH' && !z.mitigated);
  const activeBullishObs = orderBlocks.filter((o) => o.direction === 'BULLISH' && !o.mitigated);
  const activeBearishObs = orderBlocks.filter((o) => o.direction === 'BEARISH' && !o.mitigated);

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

  const rangeHigh =
    swingHighs.length > 0
      ? Math.max(...swingHighs.slice(-3).map((s) => s.price))
      : Math.max(...recentWindow.map((c) => c.high));
  const rangeLow =
    swingLows.length > 0
      ? Math.min(...swingLows.slice(-3).map((s) => s.price))
      : Math.min(...recentWindow.map((c) => c.low));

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
      if (
        options.freshZoneOnly &&
        fvg.firstTouchedIndex !== null &&
        fvg.firstTouchedIndex !== undefined &&
        fvg.firstTouchedIndex < index - 1
      ) {
        continue;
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
      if (
        options.freshZoneOnly &&
        ob.firstTouchedIndex !== null &&
        ob.firstTouchedIndex !== undefined &&
        ob.firstTouchedIndex < index - 1
      ) {
        continue;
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
