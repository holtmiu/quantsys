import { evaluateDerivativesAndNewsOverlay } from './derivativesOverlay.ts';
import { analyzeIctPriceAction } from './ict.ts';
import {
  calculateATR,
  calculateEMA,
  calculateKeltnerChannels,
  calculateRSI,
  calculateZScore,
} from './indicators.ts';
import { getSymbolMeta } from './marketGenerator.ts';
import { benchmarkAllStrategies } from './strategies/benchmark.ts';
import type {
  AnchoredSentimentEvent,
  Candle,
  DerivativesSentimentSnapshot,
  MaStrategyConfig,
  SymbolId,
  SymbolQuantTelemetry,
  TelemetryPriceLevel,
  TelemetryStrategyRef,
  Timeframe,
} from './types.ts';
import { computeVisibleVolumeProfile } from './volumeProfile.ts';

export interface BuildSymbolQuantTelemetryInput {
  symbol: SymbolId;
  timeframe: Timeframe;
  candles: Candle[];
  higherTimeframeCandles?: Candle[];
  livePrice?: number;
  change24hPct?: number;
  derivatives?: DerivativesSentimentSnapshot | null;
  saCompositeScore?: number | null;
  latestAnchoredEvent?: AnchoredSentimentEvent | null;
  macroBlackoutActive?: boolean;
  macroEventLabel?: string | null;
  strategyConfig?: Partial<MaStrategyConfig>;
  nowSec?: number | null;
}

function roundPx(v: number, precision: number): number {
  const factor = 10 ** Math.max(0, Math.min(8, precision));
  return Math.round(v * factor) / factor;
}

/**
 * Unbiased Multi-Strategy Quant Telemetry Sensor Matrix ("Quant-as-Sensors").
 * Outputs strictly symmetric, objective bull & bear technical, statistical, volume-profile,
 * bidirectional historical backtest, and derivatives/microstructure facts without any
 * hardcoded directional veto or arbitrary single-score verdict.
 */
export function buildSymbolQuantTelemetry(
  input: BuildSymbolQuantTelemetryInput
): SymbolQuantTelemetry {
  const {
    symbol,
    timeframe,
    candles,
    higherTimeframeCandles,
    livePrice,
    change24hPct: externalChange24h,
    derivatives = null,
    saCompositeScore = null,
    latestAnchoredEvent = null,
    macroBlackoutActive = false,
    macroEventLabel = null,
    strategyConfig,
    nowSec: explicitNowSec = null,
  } = input;

  const meta = getSymbolMeta(symbol);
  const precision = meta.precision;
  const nowSec =
    explicitNowSec !== null && Number.isFinite(explicitNowSec)
      ? explicitNowSec
      : Math.floor(Date.now() / 1000);

  const lastCandle = candles[candles.length - 1];
  const currentPrice =
    livePrice && Number.isFinite(livePrice) && livePrice > 0
      ? livePrice
      : lastCandle?.close ?? meta.basePrice;

  if (candles.length < 15) {
    return {
      symbol,
      symbolName: meta.name,
      assetClass: meta.assetClass,
      timeframe,
      timestamp: nowSec,
      currentPrice: roundPx(currentPrice, precision),
      precision,
      currency: meta.currency,
      change24hPct: externalChange24h ?? 0,
      recentMovePct: 0,
      anomalyTriggers: [],
      structureAndVpvr: {
        ictBias: 'RANGING',
        dealingRangePct: 50,
        zone: 'EQUILIBRIUM',
        rangeHigh: null,
        rangeLow: null,
        equilibrium: null,
        pocPrice: null,
        vahPrice: null,
        valPrice: null,
        overheadLvnVacuum: false,
        downsideLvnVacuum: false,
        acceptanceState: 'NEUTRAL',
        acceptanceNote: null,
        nearestResistances: [],
        nearestSupports: [],
        recentStructureEvents: [],
        recentLiquiditySweeps: [],
      },
      trendAndExtremes: {
        maAlignment: 'MIXED',
        ema9: null,
        ema26: null,
        ema50: null,
        ema200: null,
        aboveEma200: null,
        zScore20: null,
        zScoreState: 'NEUTRAL',
        zScoreLabel: '样本不足',
        keltnerState: 'INSIDE',
        keltnerUpper: null,
        keltnerMiddle: null,
        keltnerLower: null,
        rsi14: null,
        atr14: null,
        atrPct: null,
        volumeSpikeRatio: 1,
      },
      strategyReferences: [],
      derivativesAndMicrostructure: {
        supported: Boolean(derivatives?.supported),
        fundingRatePct: null,
        oiChangePct24h: null,
        globalLongShortRatio: null,
        topTraderLongShortRatio: null,
        orderbookBidAskRatio1Pct: null,
        bidDepth1PctUsd: null,
        askDepth1PctUsd: null,
        orderbookTag: null,
        cmeReferencePrice: null,
        cmeGapPct: null,
        cmeGapNote: null,
        sessionRegime: 'ASIA_EU_STANDARD',
        sessionLabel: '常规流动性时段',
        saCompositeScore,
        pricedInStatus: 'NONE',
        pricedInNote: null,
        featureTags: [],
      },
    };
  }

  const closes = candles.map((c) => c.close);
  const lastIdx = candles.length - 1;
  const prevCandle = candles[Math.max(0, lastIdx - 1)];
  const lookback4 = candles[Math.max(0, lastIdx - 4)];

  const recentMovePct =
    lookback4.close > 0
      ? Number((((currentPrice - lookback4.close) / lookback4.close) * 100).toFixed(2))
      : 0;
  const fallback24hBase = candles[Math.max(0, lastIdx - (timeframe === '1d' ? 1 : 24))];
  const change24hPct =
    externalChange24h !== undefined && Number.isFinite(externalChange24h)
      ? Number(externalChange24h.toFixed(2))
      : fallback24hBase.close > 0
        ? Number((((currentPrice - fallback24hBase.close) / fallback24hBase.close) * 100).toFixed(2))
        : 0;

  // 1) Trend & Statistical Extremes Sensors (EMA + Keltner + Z-Score + RSI + ATR + Volume)
  const ema9Arr = calculateEMA(closes, 9);
  const ema26Arr = calculateEMA(closes, 26);
  const ema50Arr = calculateEMA(closes, 50);
  const ema200Arr = calculateEMA(closes, 200);
  const rsiArr = calculateRSI(closes, 14);
  const atrArr = calculateATR(candles, 14);
  const zScoreArr = calculateZScore(closes, 20);
  const keltner = calculateKeltnerChannels(candles, 20, 14, 1.5);

  const ema9 = ema9Arr[lastIdx] !== null ? roundPx(ema9Arr[lastIdx]!, precision) : null;
  const ema26 = ema26Arr[lastIdx] !== null ? roundPx(ema26Arr[lastIdx]!, precision) : null;
  const ema50 = ema50Arr[lastIdx] !== null ? roundPx(ema50Arr[lastIdx]!, precision) : null;
  const ema200 = ema200Arr[lastIdx] !== null ? roundPx(ema200Arr[lastIdx]!, precision) : null;
  const rsi14 = rsiArr[lastIdx] !== null ? Number(rsiArr[lastIdx]!.toFixed(1)) : null;
  const rawAtr = atrArr[lastIdx];
  const atr14 = rawAtr !== null ? roundPx(rawAtr, precision) : null;
  const atrPct =
    rawAtr !== null && currentPrice > 0 ? Number(((rawAtr / currentPrice) * 100).toFixed(2)) : null;

  const rawZ = zScoreArr[lastIdx];
  const zScore20 = rawZ !== null && Number.isFinite(rawZ) ? Number(rawZ.toFixed(2)) : null;
  const zScoreState: SymbolQuantTelemetry['trendAndExtremes']['zScoreState'] =
    zScore20 === null
      ? 'NEUTRAL'
      : zScore20 >= 2.0
        ? 'EXTREME_HIGH_2SD'
        : zScore20 >= 1.2
          ? 'HIGH_1SD'
          : zScore20 <= -2.0
            ? 'EXTREME_LOW_2SD'
            : zScore20 <= -1.2
              ? 'LOW_1SD'
              : 'NEUTRAL';
  const zScoreLabel =
    zScore20 === null
      ? '常态区间'
      : zScore20 >= 2.0
        ? `+${zScore20.toFixed(2)}σ 极度超买偏离 (>+2σ)`
        : zScore20 >= 1.2
          ? `+${zScore20.toFixed(2)}σ 偏高区间`
          : zScore20 <= -2.0
            ? `${zScore20.toFixed(2)}σ 极度超卖偏离 (<-2σ)`
            : zScore20 <= -1.2
              ? `${zScore20.toFixed(2)}σ 偏低区间`
              : `${zScore20 >= 0 ? '+' : ''}${zScore20.toFixed(2)}σ 均值常态`;

  const kUpper = keltner.upper[lastIdx] !== null ? roundPx(keltner.upper[lastIdx]!, precision) : null;
  const kMid = keltner.middle[lastIdx] !== null ? roundPx(keltner.middle[lastIdx]!, precision) : null;
  const kLower = keltner.lower[lastIdx] !== null ? roundPx(keltner.lower[lastIdx]!, precision) : null;
  const keltnerState: SymbolQuantTelemetry['trendAndExtremes']['keltnerState'] =
    kUpper !== null && currentPrice > kUpper
      ? 'ABOVE_UPPER'
      : kLower !== null && currentPrice < kLower
        ? 'BELOW_LOWER'
        : 'INSIDE';

  const maAlignment: SymbolQuantTelemetry['trendAndExtremes']['maAlignment'] =
    ema9 !== null && ema26 !== null && (ema50 === null || ema26 >= ema50) && ema9 > ema26
      ? 'BULLISH'
      : ema9 !== null && ema26 !== null && (ema50 === null || ema26 <= ema50) && ema9 < ema26
        ? 'BEARISH'
        : 'MIXED';

  const avgVol20 =
    candles.slice(-21, -1).reduce((acc, c) => acc + c.volume, 0) /
    Math.max(1, Math.min(20, candles.length - 1));
  const effectiveBarVolume =
    prevCandle.volume > 0 && lastCandle.volume < prevCandle.volume * 0.35
      ? prevCandle.volume
      : lastCandle.volume;
  const volumeSpikeRatio =
    avgVol20 > 0 ? Number((effectiveBarVolume / avgVol20).toFixed(2)) : 1;

  // 2) Symmetric ICT Structure + VPVR Sensors (Bidirectional Resistances & Supports)
  const ict = analyzeIctPriceAction(candles, {
    swingLookback: strategyConfig?.ictSwingLookback ?? 3,
  });
  const vpvr = computeVisibleVolumeProfile(candles.slice(-160), {
    binCount: 36,
    valueAreaPct: 0.7,
  });

  const dealingRangePct = Math.round(ict.dealingRange?.currentPricePct ?? 50);
  const zone = ict.dealingRange?.zone ?? 'EQUILIBRIUM';

  const resistances: TelemetryPriceLevel[] = [];
  const supports: TelemetryPriceLevel[] = [];

  const pushLevel = (
    kind: TelemetryPriceLevel['kind'],
    label: string,
    rawPrice: number | null | undefined,
    zoneLow?: number,
    zoneHigh?: number
  ) => {
    if (rawPrice === null || rawPrice === undefined || !Number.isFinite(rawPrice) || rawPrice <= 0) {
      return;
    }
    const price = roundPx(rawPrice, precision);
    const distPct = Number((((price - currentPrice) / Math.max(currentPrice, 1e-8)) * 100).toFixed(2));
    const item: TelemetryPriceLevel = {
      kind,
      label,
      price,
      distancePct: distPct,
      ...(zoneLow !== undefined ? { zoneLow: roundPx(zoneLow, precision) } : {}),
      ...(zoneHigh !== undefined ? { zoneHigh: roundPx(zoneHigh, precision) } : {}),
    };
    if (price > currentPrice * 1.0003) {
      resistances.push(item);
    } else if (price < currentPrice * 0.9997) {
      supports.push(item);
    }
  };

  for (const ob of ict.activeBearishObs.slice(-4)) {
    const anchor = ob.low > currentPrice ? ob.low : ob.high;
    if (anchor > currentPrice * 1.0002) {
      pushLevel('BEAR_OB', '空OB供给区', anchor, ob.low, ob.high);
    }
  }
  for (const fvg of ict.activeBearishFvgs.slice(-4)) {
    const anchor = fvg.bottom > currentPrice ? fvg.bottom : fvg.top;
    if (anchor > currentPrice * 1.0002) {
      pushLevel('BEAR_FVG', '空FVG缺口', anchor, fvg.bottom, fvg.top);
    }
  }
  for (const ob of ict.activeBullishObs.slice(-4)) {
    const anchor = ob.high < currentPrice ? ob.high : ob.low;
    if (anchor < currentPrice * 0.9998) {
      pushLevel('BULL_OB', '多OB需求区', anchor, ob.low, ob.high);
    }
  }
  for (const fvg of ict.activeBullishFvgs.slice(-4)) {
    const anchor = fvg.top < currentPrice ? fvg.top : fvg.bottom;
    if (anchor < currentPrice * 0.9998) {
      pushLevel('BULL_FVG', '多FVG缺口', anchor, fvg.bottom, fvg.top);
    }
  }

  if (vpvr) {
    pushLevel('VAH', 'VPVR价值上沿(VAH)', vpvr.vahPrice);
    pushLevel('POC', 'VPVR筹码峰(POC)', vpvr.pocPrice);
    pushLevel('VAL', 'VPVR价值下沿(VAL)', vpvr.valPrice);
  }
  if (ict.dealingRange) {
    if (ict.dealingRange.rangeHigh > currentPrice * 1.0005) {
      pushLevel('BSL_HIGH', '前高流动性(BSL)', ict.dealingRange.rangeHigh);
    }
    if (ict.dealingRange.rangeLow < currentPrice * 0.9995) {
      pushLevel('SSL_LOW', '前低流动性(SSL)', ict.dealingRange.rangeLow);
    }
  } else {
    const recent24Slice = candles.slice(-25, -1);
    if (recent24Slice.length >= 6) {
      const hi24 = Math.max(...recent24Slice.map((c) => c.high));
      const lo24 = Math.min(...recent24Slice.map((c) => c.low));
      if (hi24 > currentPrice * 1.0005) pushLevel('BSL_HIGH', '24根前高(BSL)', hi24);
      if (lo24 < currentPrice * 0.9995) pushLevel('SSL_LOW', '24根前低(SSL)', lo24);
    }
  }
  if (ema200 !== null) {
    pushLevel('EMA200', 'EMA(200)牛熊线', ema200);
  }

  // Deduplicate nearby levels (within 0.08%) keeping distinct structural priority
  const dedupeLevels = (arr: TelemetryPriceLevel[], asc: boolean): TelemetryPriceLevel[] => {
    const sorted = [...arr].sort((a, b) => (asc ? a.price - b.price : b.price - a.price));
    const out: TelemetryPriceLevel[] = [];
    for (const lv of sorted) {
      if (
        out.some((prev) => Math.abs(prev.price - lv.price) / Math.max(currentPrice, 1e-8) < 0.0008)
      ) {
        continue;
      }
      out.push(lv);
      if (out.length >= 5) break;
    }
    return out;
  };

  const nearestResistances = dedupeLevels(resistances, true);
  const nearestSupports = dedupeLevels(supports, false);

  const recentStructureEvents = ict.structureEvents
    .filter((ev) => lastIdx - ev.index <= 16)
    .slice(-4)
    .map((ev) => ({
      type: ev.type,
      direction: ev.direction,
      price: roundPx(ev.price, precision),
      barsAgo: Math.max(0, lastIdx - ev.index),
    }));

  const recentLiquiditySweeps = ict.liquiditySweeps
    .filter((sw) => lastIdx - sw.index <= 14)
    .slice(-3)
    .map((sw) => ({
      kind: sw.kind,
      sweptLevel: roundPx(sw.sweptLevel, precision),
      barsAgo: Math.max(0, lastIdx - sw.index),
    }));

  // 3) Bidirectional Multi-Strategy Reference Matrix (allowShort: true across all plugins)
  const bench =
    candles.length >= 40
      ? benchmarkAllStrategies({
          symbol,
          timeframe,
          candles,
          activeStrategyMode: strategyConfig?.strategyMode,
          activeConfigOverride: strategyConfig,
          lookbackBars: 600,
          bidirectional: true,
        })
      : null;

  const strategyReferences: TelemetryStrategyRef[] = (bench?.rows ?? []).map((row) => ({
    strategyMode: row.strategyMode,
    shortName: row.shortName,
    category: row.category,
    instantState: row.instantState ?? 'NEUTRAL',
    totalTrades: row.totalTrades,
    winRatePct: row.winRatePct,
    profitFactor: row.profitFactor,
    longTrades: row.longTrades,
    longWinRatePct: row.longWinRatePct,
    longProfitFactor: row.longProfitFactor ?? 0,
    shortTrades: row.shortTrades,
    shortWinRatePct: row.shortWinRatePct,
    shortProfitFactor: row.shortProfitFactor ?? 0,
    isRecommendedForTf: row.isRecommendedForTf,
  }));

  // 4) Unbiased Derivatives & Microstructure Sensor (sensorOnly: true -> zero directional locks)
  const overlaySensor = evaluateDerivativesAndNewsOverlay({
    timeframe,
    currentPrice,
    atr: rawAtr ?? currentPrice * 0.01,
    dealingPct: dealingRangePct,
    volumeSpikeRatio,
    derivatives,
    saCompositeScore,
    latestAnchoredEvent,
    latestBarIndex: lastIdx,
    macroBlackoutActive,
    macroEventLabel,
    candles,
    higherTimeframeCandles,
    nowSec,
    isCrypto: meta.assetClass === 'CRYPTO',
    sensorOnly: true,
  });

  const fundingRatePct =
    derivatives?.fundingRate !== null &&
    derivatives?.fundingRate !== undefined &&
    Number.isFinite(derivatives.fundingRate)
      ? Number((derivatives.fundingRate * 100).toFixed(4))
      : null;

  // 5) Objective Anomaly Triggers (Pure factual sensors — never opinionated directional orders)
  const anomalyTriggers: string[] = [];
  if (zScore20 !== null && Math.abs(zScore20) >= 2.0) {
    anomalyTriggers.push(
      zScore20 > 0
        ? `Z-Score +${zScore20.toFixed(2)}σ 触及 +2σ 上轨极值偏离`
        : `Z-Score ${zScore20.toFixed(2)}σ 触及 -2σ 下轨极值偏离`
    );
  }
  if (keltnerState === 'ABOVE_UPPER' && kUpper !== null) {
    anomalyTriggers.push(`突破肯特纳波动率上轨 (${kUpper.toFixed(precision)})`);
  } else if (keltnerState === 'BELOW_LOWER' && kLower !== null) {
    anomalyTriggers.push(`跌破肯特纳波动率下轨 (${kLower.toFixed(precision)})`);
  }
  if (volumeSpikeRatio >= 1.6) {
    anomalyTriggers.push(`成交量放大至 20 均量的 ${volumeSpikeRatio.toFixed(1)}x`);
  }
  const topRes = nearestResistances[0];
  if (topRes && Math.abs(topRes.distancePct) <= 0.65) {
    anomalyTriggers.push(
      `逼近上方 ${topRes.label} ${topRes.price.toFixed(precision)} (+${topRes.distancePct.toFixed(2)}%)`
    );
  }
  const topSup = nearestSupports[0];
  if (topSup && Math.abs(topSup.distancePct) <= 0.65) {
    anomalyTriggers.push(
      `测试下方 ${topSup.label} ${topSup.price.toFixed(precision)} (${topSup.distancePct.toFixed(2)}%)`
    );
  }
  const freshSweep = recentLiquiditySweeps.find((s) => s.barsAgo <= 3);
  if (freshSweep) {
    anomalyTriggers.push(
      freshSweep.kind === 'BSL_SWEEP'
        ? `近 ${freshSweep.barsAgo} 根K线发生上方 BSL 扫损 (${freshSweep.sweptLevel.toFixed(precision)})`
        : `近 ${freshSweep.barsAgo} 根K线发生下方 SSL 扫损 (${freshSweep.sweptLevel.toFixed(precision)})`
    );
  }
  const freshStruct = recentStructureEvents.find((e) => e.barsAgo <= 3);
  if (freshStruct) {
    anomalyTriggers.push(
      `刚触发${freshStruct.direction === 'BULLISH' ? '看涨' : '看跌'} ${freshStruct.type} (${freshStruct.price.toFixed(precision)})`
    );
  }
  for (const tag of overlaySensor.featureTags ?? []) {
    if (anomalyTriggers.length < 5) {
      anomalyTriggers.push(tag.label);
    }
  }

  return {
    symbol,
    symbolName: meta.name,
    assetClass: meta.assetClass,
    timeframe,
    timestamp: nowSec,
    currentPrice: roundPx(currentPrice, precision),
    precision,
    currency: meta.currency,
    change24hPct,
    recentMovePct,
    anomalyTriggers,
    structureAndVpvr: {
      ictBias: ict.bias,
      dealingRangePct,
      zone,
      rangeHigh: ict.dealingRange ? roundPx(ict.dealingRange.rangeHigh, precision) : null,
      rangeLow: ict.dealingRange ? roundPx(ict.dealingRange.rangeLow, precision) : null,
      equilibrium: ict.dealingRange ? roundPx(ict.dealingRange.equilibrium, precision) : null,
      pocPrice: vpvr ? roundPx(vpvr.pocPrice, precision) : null,
      vahPrice: vpvr ? roundPx(vpvr.vahPrice, precision) : null,
      valPrice: vpvr ? roundPx(vpvr.valPrice, precision) : null,
      overheadLvnVacuum: Boolean(vpvr?.overheadLvnVacuum),
      downsideLvnVacuum: Boolean(vpvr?.downsideLvnVacuum),
      acceptanceState: ict.acceptanceState ?? 'NEUTRAL',
      acceptanceNote: ict.acceptanceNote ?? null,
      nearestResistances,
      nearestSupports,
      recentStructureEvents,
      recentLiquiditySweeps,
    },
    trendAndExtremes: {
      maAlignment,
      ema9,
      ema26,
      ema50,
      ema200,
      aboveEma200: ema200 !== null ? currentPrice >= ema200 : null,
      zScore20,
      zScoreState,
      zScoreLabel,
      keltnerState,
      keltnerUpper: kUpper,
      keltnerMiddle: kMid,
      keltnerLower: kLower,
      rsi14,
      atr14,
      atrPct,
      volumeSpikeRatio,
    },
    strategyReferences,
    derivativesAndMicrostructure: {
      supported: Boolean(derivatives?.supported),
      fundingRatePct,
      oiChangePct24h: derivatives?.oiChangePct24h ?? null,
      globalLongShortRatio: derivatives?.globalLongShortRatio ?? null,
      topTraderLongShortRatio: derivatives?.topTraderLongShortRatio ?? null,
      orderbookBidAskRatio1Pct: overlaySensor.orderbookImbalanceRatio ?? null,
      bidDepth1PctUsd: overlaySensor.bidDepth1PctUsd ?? null,
      askDepth1PctUsd: overlaySensor.askDepth1PctUsd ?? null,
      orderbookTag: overlaySensor.orderbookTag ?? null,
      cmeReferencePrice: overlaySensor.cmeReferencePrice ?? null,
      cmeGapPct: overlaySensor.cmeGapPct ?? null,
      cmeGapNote: overlaySensor.cmeGapNote ?? null,
      sessionRegime: overlaySensor.sessionRegime ?? 'ASIA_EU_STANDARD',
      sessionLabel: overlaySensor.sessionLabel ?? '常规流动性时段',
      saCompositeScore,
      pricedInStatus: overlaySensor.pricedInStatus,
      pricedInNote: overlaySensor.pricedInNote,
      featureTags: overlaySensor.featureTags ?? [],
    },
  };
}
