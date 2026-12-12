import { analyzeIctPriceAction } from './ict.ts';
import {
  calculateATR,
  calculateEMA,
  calculateRSI,
  calculateSMA,
} from './indicators.ts';
import { getSymbolMeta } from './marketGenerator.ts';
import type {
  AddPositionPlan,
  AddPositionTier,
  Candle,
  IctAnalysisResult,
  MaStrategyConfig,
  RadarHoldingInput,
  RadarRotationCandidate,
  RadarScanResult,
  RadarSeverity,
  RadarSignalItem,
  RadarThresholds,
  SymbolId,
  Timeframe,
} from './types.ts';

export const DEFAULT_RADAR_THRESHOLDS: RadarThresholds = {
  dropAlertPct: 3.5,
  costDrawdownAlertPct: 4.5,
  volumeSpikeMin: 2.0,
};

export const DEFAULT_RADAR_SYMBOLS: SymbolId[] = [
  'BTC/USDT',
  'ETH/USDT',
  'SOL/USDT',
  'NVDA.US',
  'AAPL.US',
  'GOOGLB/USDT',
];

const STABLE_CASH_ASSETS = new Set([
  'USDT',
  'USD',
  'USDC',
  'FDUSD',
  'BUSD',
  'TUSD',
  'USDP',
  'DAI',
  'PYUSD',
  'EUR',
  'GBP',
  'JPY',
  'CNY',
  'HKD',
  'TRY',
]);

/**
 * Normalizes a raw exchange balance asset or symbol (including Binance Simple Earn `LD*` receipts
 * like `LDUSDT` or `LDBTC`) into a canonical tradable radar symbol, or returns `null` for
 * cash/stablecoin balances that should not be treated as directional trading targets.
 */
export function normalizeBalanceAssetToRadarSymbol(
  rawAssetOrSymbol: string,
  isEarn = false
): SymbolId | null {
  const cleaned = String(rawAssetOrSymbol ?? '').trim().toUpperCase();
  if (!cleaned) return null;

  const hasDelimiter = cleaned.includes('/') || cleaned.includes('.');
  const sepIdx = cleaned.search(/[/.]/);
  const rawBase = hasDelimiter ? cleaned.slice(0, sepIdx) : cleaned;
  const suffix = hasDelimiter ? cleaned.slice(sepIdx) : '';

  // Strip Binance Simple Earn "LD" wrapper (e.g. LDUSDT -> USDT, LDBTC -> BTC)
  // while preserving real 3-letter tokens like LDO (Lido DAO).
  let base = rawBase;
  if (
    base.startsWith('LD') &&
    ((isEarn && base.length > 2) ||
      base.length >= 5 ||
      STABLE_CASH_ASSETS.has(base.slice(2)))
  ) {
    base = base.slice(2);
  }

  if (!base || STABLE_CASH_ASSETS.has(base)) {
    return null;
  }

  return hasDelimiter ? (`${base}${suffix}` as SymbolId) : (`${base}/USDT` as SymbolId);
}

/**
 * Returns false for stablecoin pairs (e.g. USDT/USDT, USDC/USDT) or Earn cash wrappers (LDUSDT/USDT).
 */
export function isTradableRadarSymbol(symbol: string): boolean {
  const cleaned = String(symbol ?? '').trim().toUpperCase();
  if (!cleaned) return false;
  const sepIdx = cleaned.search(/[/.]/);
  const rawBase = sepIdx >= 0 ? cleaned.slice(0, sepIdx) : cleaned;
  // Reject raw LD* earn receipt tickers even if paired with /USDT
  if (rawBase.startsWith('LD') && (rawBase.length >= 5 || STABLE_CASH_ASSETS.has(rawBase.slice(2)))) {
    return false;
  }
  return normalizeBalanceAssetToRadarSymbol(cleaned, false) !== null;
}

function roundPrice(val: number, precision: number): number {
  const factor = Math.pow(10, precision);
  return Math.round(val * factor) / factor;
}

function roundQty(val: number, lotSize: number, qtyPrecision: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (lotSize >= 1) {
    return Math.max(lotSize, Math.floor(val / lotSize) * lotSize);
  }
  const factor = Math.pow(10, Math.max(2, qtyPrecision));
  const rounded = Math.floor(val * factor) / factor;
  return Math.max(lotSize, rounded);
}

export function computeBlendedAvgCost(
  holdingQty: number,
  currentAvgCost: number | null,
  addRatioPct: number,
  addPrice: number,
  precision: number
): number | null {
  if (
    !Number.isFinite(holdingQty) ||
    holdingQty <= 0 ||
    currentAvgCost === null ||
    !Number.isFinite(currentAvgCost) ||
    currentAvgCost <= 0 ||
    !Number.isFinite(addPrice) ||
    addPrice <= 0
  ) {
    return null;
  }
  const addQty = holdingQty * (addRatioPct / 100);
  if (addQty <= 0) return roundPrice(currentAvgCost, precision);
  const blended = (holdingQty * currentAvgCost + addQty * addPrice) / (holdingQty + addQty);
  return roundPrice(blended, precision);
}

interface SupportCandidate {
  price: number;
  basis: string;
  weight: number;
}

export function buildAddPositionPlan(params: {
  symbol: SymbolId;
  candles: Candle[];
  currentPrice: number;
  holding?: RadarHoldingInput;
  ict?: IctAnalysisResult;
  ema50?: number | null;
  ema200?: number | null;
  atr?: number | null;
  rsi14?: number | null;
}): AddPositionPlan {
  const { symbol, candles, currentPrice, holding, ict, ema50, ema200, atr, rsi14 } = params;
  const meta = getSymbolMeta(symbol);
  const precision = meta.precision;
  const safePrice = currentPrice > 0 ? currentPrice : meta.basePrice;
  const safeAtr =
    atr && Number.isFinite(atr) && atr > 0 ? atr : safePrice * Math.max(0.015, meta.volatility * 1.4);

  const avgCostPrice =
    holding && holding.avgCostPrice && holding.avgCostPrice > 0 ? holding.avgCostPrice : null;
  const holdingQty = holding && holding.quantity > 0 ? holding.quantity : 0;
  const unrealizedPnlPct =
    avgCostPrice !== null ? Number((((safePrice - avgCostPrice) / avgCostPrice) * 100).toFixed(2)) : null;

  const candidates: SupportCandidate[] = [];
  const pushCandidate = (price: number | null | undefined, basis: string, weight: number) => {
    if (price === null || price === undefined || !Number.isFinite(price)) return;
    if (price >= safePrice * 0.992 || price <= safePrice * 0.55) return;
    candidates.push({ price, basis, weight });
  };

  if (ict) {
    for (const ob of ict.activeBullishObs) {
      pushCandidate(ob.high, 'ICT 看涨订单块(OB)上沿', 95);
      pushCandidate(ob.midpoint, 'ICT 看涨订单块(OB)中轴', 90);
    }
    for (const fvg of ict.activeBullishFvgs) {
      pushCandidate(fvg.midpoint, 'ICT 看涨 FVG 失衡缺口回补位', 86);
    }
    if (ict.dealingRange) {
      pushCandidate(ict.dealingRange.equilibrium, 'ICT 区间 50% 均衡折价位', 80);
      pushCandidate(ict.dealingRange.oteLower, 'ICT OTE 黄金折价区 (61.8%–70.5%)', 92);
      pushCandidate(ict.dealingRange.rangeLow, 'ICT 近期结构区间低点', 84);
    }
  }

  pushCandidate(ema50, 'EMA(50) 中期动态支撑', 78);
  pushCandidate(ema200, 'EMA(200) 长期牛熊支撑线', 88);

  if (candles.length >= 20) {
    const recent25Low = Math.min(...candles.slice(-25).map((c) => c.low));
    const recent80Low = Math.min(...candles.slice(-80).map((c) => c.low));
    pushCandidate(recent25Low, '近 25 根 K 线波段低点支撑', 74);
    pushCandidate(recent80Low, '近 80 根 K 线阶段强支撑位', 82);
  }

  // Pick Tier 1: nearest solid support 1.8% to 8.5% below current price
  const tier1Matches = candidates
    .filter((c) => c.price <= safePrice * 0.985 && c.price >= safePrice * 0.905)
    .sort((a, b) => b.weight - a.weight || b.price - a.price);

  const rawTier1 = tier1Matches[0] ?? {
    price: Math.max(safePrice * 0.94, safePrice - Math.max(safeAtr * 1.5, safePrice * 0.032)),
    basis: 'ATR 波动率第一折价支撑区',
    weight: 60,
  };
  const tier1Price = roundPrice(Math.min(rawTier1.price, safePrice * 0.985), precision);

  // Pick Tier 2: deeper demand zone strictly below tier1Price (at least 3.5% below tier1)
  const tier2Matches = candidates
    .filter((c) => c.price <= tier1Price * 0.965 && c.price >= safePrice * 0.74)
    .sort((a, b) => b.weight - a.weight || b.price - a.price);

  const rawTier2 = tier2Matches[0] ?? {
    price: Math.max(
      safePrice * 0.84,
      tier1Price - Math.max(safeAtr * 2.2, safePrice * 0.055)
    ),
    basis: '深度需求区 / 二次恐慌折价支撑',
    weight: 60,
  };
  const tier2Price = roundPrice(Math.min(rawTier2.price, tier1Price * 0.965), precision);

  const invalidationPrice = roundPrice(
    Math.max(safePrice * 0.65, tier2Price - Math.max(safeAtr * 1.4, safePrice * 0.038)),
    precision
  );

  const dist1 = Number((((tier1Price - safePrice) / safePrice) * 100).toFixed(2));
  const dist2 = Number((((tier2Price - safePrice) / safePrice) * 100).toFixed(2));

  const tiers: AddPositionTier[] = [
    {
      tier: 1,
      label: '第一批企稳加仓位',
      price: tier1Price,
      distancePct: dist1,
      suggestedAddRatioPct: 30,
      projectedAvgCost: computeBlendedAvgCost(holdingQty, avgCostPrice, 30, tier1Price, precision),
      basis: rawTier1.basis,
      triggerCondition: '回踩该价位出现缩量止跌或 15m/1h 长下影阳线确认再分批接回',
    },
    {
      tier: 2,
      label: '第二批强支撑核心加仓位',
      price: tier2Price,
      distancePct: dist2,
      suggestedAddRatioPct: 50,
      projectedAvgCost: computeBlendedAvgCost(holdingQty, avgCostPrice, 50, tier2Price, precision),
      basis: rawTier2.basis,
      triggerCondition: '若恐慌下杀触及该强需求区且 RSI 跌破 35 后出现 CHoCH↑ 反转信号再重手补仓',
    },
  ];

  const ictZone = ict?.dealingRange?.zone ?? 'UNKNOWN';
  let statusSummary = '当前处于区间中段，建议耐心等待回踩下方支撑位再分批加仓。';
  if (ictZone === 'PREMIUM' || (rsi14 !== null && rsi14 !== undefined && rsi14 >= 66)) {
    statusSummary = '当前处于溢价/偏热区，切勿追高加仓，等待回调至第一支撑位再考虑。';
  } else if (ictZone === 'DISCOUNT' || (rsi14 !== null && rsi14 !== undefined && rsi14 <= 38)) {
    statusSummary = '价格已进入折价/超卖观察区，重点盯紧下方第一批支撑位的止跌确认信号。';
  }

  return {
    symbol,
    symbolName: meta.name,
    currentPrice: roundPrice(safePrice, precision),
    precision,
    currency: meta.currency,
    avgCostPrice: avgCostPrice !== null ? roundPrice(avgCostPrice, precision) : null,
    holdingQty,
    unrealizedPnlPct,
    rsi14: rsi14 !== null && rsi14 !== undefined ? Number(rsi14.toFixed(1)) : null,
    ictZone,
    statusSummary,
    tiers,
    invalidationPrice,
    invalidationReason: `若放量有效跌破 ${invalidationPrice.toFixed(precision)} 则说明下方支撑结构失效，暂停抄底补仓并优先防守风控。`,
  };
}

export interface EvaluateSymbolRadarInput {
  symbol: SymbolId;
  timeframe: Timeframe;
  candles: Candle[];
  livePrice?: number;
  change24hPct?: number;
  holding?: RadarHoldingInput;
  strategyConfig: MaStrategyConfig;
  thresholds?: RadarThresholds;
}

export interface SingleSymbolRadarEval {
  symbol: SymbolId;
  signals: RadarSignalItem[];
  addPlan: AddPositionPlan;
  shortCandidate: RadarRotationCandidate | null;
  longCandidate: RadarRotationCandidate | null;
}

export function evaluateSymbolRadar(input: EvaluateSymbolRadarInput): SingleSymbolRadarEval {
  const {
    symbol,
    timeframe,
    candles,
    livePrice,
    change24hPct: externalChange24h,
    holding,
    strategyConfig,
    thresholds = DEFAULT_RADAR_THRESHOLDS,
  } = input;

  const meta = getSymbolMeta(symbol);
  const precision = meta.precision;
  const nowSec = Math.floor(Date.now() / 1000);

  if (candles.length < 20) {
    const fallbackPrice = livePrice && livePrice > 0 ? livePrice : meta.basePrice;
    const addPlan = buildAddPositionPlan({
      symbol,
      candles,
      currentPrice: fallbackPrice,
      holding,
    });
    return {
      symbol,
      signals: [],
      addPlan,
      shortCandidate: null,
      longCandidate: null,
    };
  }

  const closes = candles.map((c) => c.close);
  const lastCandle = candles[candles.length - 1];
  const prevCandle = candles[candles.length - 2];
  const lookback4Candle = candles[Math.max(0, candles.length - 5)];
  const currentPrice = livePrice && livePrice > 0 ? livePrice : lastCandle.close;

  const fastArr =
    strategyConfig.maType === 'SMA'
      ? calculateSMA(closes, strategyConfig.fastPeriod)
      : calculateEMA(closes, strategyConfig.fastPeriod);
  const slowArr =
    strategyConfig.maType === 'SMA'
      ? calculateSMA(closes, strategyConfig.slowPeriod)
      : calculateEMA(closes, strategyConfig.slowPeriod);
  const ema50Arr = calculateEMA(closes, 50);
  const ema200Arr = calculateEMA(closes, 200);
  const rsiArr = calculateRSI(closes, 14);
  const atrArr = calculateATR(candles, Math.max(10, strategyConfig.atrPeriod || 14));

  const lastIdx = candles.length - 1;
  const fastNow = fastArr[lastIdx];
  const slowNow = slowArr[lastIdx];
  const fastPrev = fastArr[lastIdx - 1];
  const slowPrev = slowArr[lastIdx - 1];
  const ema50Now = ema50Arr[lastIdx];
  const ema200Now = ema200Arr[lastIdx];
  const rsiNow = rsiArr[lastIdx];
  const atrNow = atrArr[lastIdx] ?? currentPrice * Math.max(0.015, meta.volatility);

  const ict = analyzeIctPriceAction(candles, {
    swingLookback: strategyConfig.ictSwingLookback ?? 3,
  });

  const avgVol20 =
    candles
      .slice(-21, -1)
      .reduce((acc, c) => acc + c.volume, 0) / Math.max(1, Math.min(20, candles.length - 1));
  // When the latest live bar just opened (volume < 35% of prior completed bar), use the last completed bar's volume
  // so volumeSpikeRatio does not misleadingly display 0.0x / 0.1x at the start of each candle period.
  const effectiveBarVolume =
    prevCandle.volume > 0 && lastCandle.volume < prevCandle.volume * 0.35
      ? prevCandle.volume
      : lastCandle.volume;
  const volumeSpikeRatio =
    avgVol20 > 0 ? Number((effectiveBarVolume / avgVol20).toFixed(2)) : 1;

  const lastBarMovePct =
    prevCandle.close > 0 ? ((currentPrice - prevCandle.close) / prevCandle.close) * 100 : 0;
  const recentMovePct =
    lookback4Candle.close > 0
      ? Number((((currentPrice - lookback4Candle.close) / lookback4Candle.close) * 100).toFixed(2))
      : 0;
  const fallback24hBase = candles[Math.max(0, candles.length - (timeframe === '1d' ? 2 : 24))];
  const change24hPct =
    externalChange24h !== undefined && Number.isFinite(externalChange24h)
      ? Number(externalChange24h.toFixed(2))
      : fallback24hBase.close > 0
        ? Number((((currentPrice - fallback24hBase.close) / fallback24hBase.close) * 100).toFixed(2))
        : 0;

  const maBearish = fastNow !== null && slowNow !== null && fastNow < slowNow;
  const maBullish = fastNow !== null && slowNow !== null && fastNow > slowNow;
  const freshDeathCross =
    maBearish && fastPrev !== null && slowPrev !== null && fastPrev >= slowPrev;
  const freshGoldenCross =
    maBullish && fastPrev !== null && slowPrev !== null && fastPrev <= slowPrev;
  const belowSlowMa = slowNow !== null && currentPrice < slowNow;
  const aboveSlowMa = slowNow !== null && currentPrice > slowNow;

  const latestStruct = ict.structureEvents[ict.structureEvents.length - 1] ?? null;
  const recentBearStruct =
    latestStruct && latestStruct.direction === 'BEARISH' && lastIdx - latestStruct.index <= 14;
  const recentBullStruct =
    latestStruct && latestStruct.direction === 'BULLISH' && lastIdx - latestStruct.index <= 14;
  const latestSweep = ict.liquiditySweeps[ict.liquiditySweeps.length - 1] ?? null;
  const recentBslSweep =
    latestSweep && latestSweep.kind === 'BSL_SWEEP' && lastIdx - latestSweep.index <= 12;
  const recentSslSweep =
    latestSweep && latestSweep.kind === 'SSL_SWEEP' && lastIdx - latestSweep.index <= 12;

  const addPlan = buildAddPositionPlan({
    symbol,
    candles,
    currentPrice,
    holding,
    ict,
    ema50: ema50Now,
    ema200: ema200Now,
    atr: atrNow,
    rsi14: rsiNow,
  });

  const signals: RadarSignalItem[] = [];
  const isHeld = Boolean(holding && holding.quantity > 0);
  const avgCost = holding?.avgCostPrice && holding.avgCostPrice > 0 ? holding.avgCostPrice : null;
  const unrealizedPnlPct =
    isHeld && avgCost !== null
      ? Number((((currentPrice - avgCost) / avgCost) * 100).toFixed(2))
      : null;

  // 1) Holding Drawdown / Sharp-Drop Trim Signal (REDUCE_RISK)
  if (isHeld && holding) {
    const costDrawdownBreached =
      unrealizedPnlPct !== null && unrealizedPnlPct <= -thresholds.costDrawdownAlertPct;
    const sharpDropBreached =
      change24hPct <= -thresholds.dropAlertPct || recentMovePct <= -thresholds.dropAlertPct;
    const structureWeakUnderCost =
      unrealizedPnlPct !== null &&
      unrealizedPnlPct <= -2.5 &&
      maBearish &&
      (ict.bias === 'BEARISH' || belowSlowMa);

    if (costDrawdownBreached || sharpDropBreached || structureWeakUnderCost) {
      const reasons: string[] = [];
      let score = 55;
      if (unrealizedPnlPct !== null && unrealizedPnlPct < 0) {
        reasons.push(
          `现价 ${currentPrice.toFixed(precision)} 低于持仓成本 ${avgCost!.toFixed(precision)}（浮亏 ${unrealizedPnlPct.toFixed(2)}%）`
        );
        score += Math.min(25, Math.abs(unrealizedPnlPct) * 2.5);
      }
      if (change24hPct <= -thresholds.dropAlertPct) {
        reasons.push(`24H 跌幅扩大至 ${change24hPct.toFixed(2)}%，触发急跌风控阈值 (-${thresholds.dropAlertPct}%)`);
        score += 14;
      } else if (recentMovePct <= -thresholds.dropAlertPct) {
        reasons.push(`近 4 根 ${timeframe} K 线连续回落 ${recentMovePct.toFixed(2)}%，短线抛压增强`);
        score += 12;
      }
      if (maBearish) {
        reasons.push(
          `${strategyConfig.maType}(${strategyConfig.fastPeriod}/${strategyConfig.slowPeriod}) 呈空头压制，短期趋势偏弱`
        );
        score += 8;
      }
      if (ict.bias === 'BEARISH' || recentBearStruct) {
        reasons.push('ICT 市场结构偏空（出现看跌 BOS/CHoCH），下方仍有惯性寻底风险');
        score += 9;
      }
      if (volumeSpikeRatio >= thresholds.volumeSpikeMin && lastBarMovePct < 0) {
        reasons.push(`下跌伴随 ${volumeSpikeRatio.toFixed(1)}x 放量，说明主动卖盘释放`);
        score += 8;
      }

      const severity: RadarSeverity =
        (unrealizedPnlPct !== null && unrealizedPnlPct <= -7.5) ||
        change24hPct <= -5.5 ||
        score >= 82
          ? 'CRITICAL'
          : 'HIGH';

      const suggestedTrimPct = severity === 'CRITICAL' ? 40 : 30;
      const suggestedTrimQty = roundQty(
        holding.quantity * (suggestedTrimPct / 100),
        meta.lotSize,
        meta.qtyPrecision
      );
      const releasedCapitalUsd = Number((suggestedTrimQty * currentPrice).toFixed(2));
      const recoveryLevel = roundPrice(
        Math.max(
          currentPrice * 1.018,
          slowNow ?? currentPrice * 1.025,
          avgCost ?? currentPrice * 1.025
        ),
        precision
      );

      signals.push({
        id: `radar-reduce-${symbol}-${timeframe}`,
        symbol,
        symbolName: meta.name,
        timeframe,
        kind: 'REDUCE_RISK',
        severity,
        score: Math.min(98, Math.round(score)),
        timestamp: nowSec,
        currentPrice: roundPrice(currentPrice, precision),
        precision,
        currency: meta.currency,
        change24hPct,
        recentMovePct,
        volumeSpikeRatio,
        rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
        headline: `${symbol} 走弱回撤 · 建议分批减仓 ${suggestedTrimPct}% 控制回撤`,
        summary: `减仓后预计可释放约 $${releasedCapitalUsd.toLocaleString('en-US')} 资金，可先观望等回踩 ${addPlan.tiers[0].price.toFixed(precision)} 支撑再接回，或将部分资金切换至主流标的做短线对冲。`,
        reasons,
        actionLabel: `预填减仓 ${suggestedTrimPct}% 卖单`,
        holdingContext: {
          quantity: holding.quantity,
          avgCostPrice: avgCost !== null ? roundPrice(avgCost, precision) : null,
          unrealizedPnlPct,
          suggestedTrimPct,
          suggestedTrimQty,
          releasedCapitalUsd,
          recoveryLevel,
        },
        tradeSetup: {
          direction: 'SELL',
          entryPrice: roundPrice(currentPrice, precision),
          stopLossPrice: recoveryLevel,
          targetPrice: addPlan.tiers[0].price,
          riskRewardRatio: Number(
            (
              Math.abs(currentPrice - addPlan.tiers[0].price) /
              Math.max(1e-8, Math.abs(recoveryLevel - currentPrice))
            ).toFixed(2)
          ),
        },
        addPlan,
      });
    }
  }

  // 2) Add-On Support Zone Ready (ADD_ZONE_READY)
  const tier1 = addPlan.tiers[0];
  const distToTier1Pct = Math.abs(tier1.distancePct);
  const inDiscountOrOversold =
    addPlan.ictZone === 'DISCOUNT' || (rsiNow !== null && rsiNow <= 40);
  if (distToTier1Pct <= 3.2 && inDiscountOrOversold && lastBarMovePct > -3.5) {
    signals.push({
      id: `radar-add-${symbol}-${timeframe}`,
      symbol,
      symbolName: meta.name,
      timeframe,
      kind: 'ADD_ZONE_READY',
      severity: isHeld ? 'HIGH' : 'MEDIUM',
      score: Math.min(92, Math.round(68 + (40 - (rsiNow ?? 36)) * 0.8 + (isHeld ? 8 : 0))),
      timestamp: nowSec,
      currentPrice: roundPrice(currentPrice, precision),
      precision,
      currency: meta.currency,
      change24hPct,
      recentMovePct,
      volumeSpikeRatio,
      rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
      headline: `${symbol} 逼近第一加仓支撑区 (${tier1.price.toFixed(precision)})`,
      summary: `当前距第一支撑仅 ${distToTier1Pct.toFixed(1)}%（${tier1.basis}），若出现缩量企稳阳线可分批接回 30%，跌破 ${addPlan.invalidationPrice.toFixed(precision)} 则放弃补仓。`,
      reasons: [
        `支撑依据：${tier1.basis}（${tier1.price.toFixed(precision)}）`,
        rsiNow !== null ? `RSI(14) 回落至 ${rsiNow.toFixed(1)}，短线抛压逐步趋缓` : '价格进入结构折价观察区',
        tier1.projectedAvgCost !== null
          ? `若在此位置补仓 30%，持仓均价预计可由 ${avgCost!.toFixed(precision)} 摊低至 ${tier1.projectedAvgCost.toFixed(precision)}`
          : '适合采用限价分批低吸策略，避免一次性满仓',
      ],
      actionLabel: '标出加仓位并预填买单',
      tradeSetup: {
        direction: 'BUY',
        entryPrice: tier1.price,
        stopLossPrice: addPlan.invalidationPrice,
        targetPrice: roundPrice(
          Math.max(currentPrice * 1.055, slowNow ?? currentPrice * 1.06),
          precision
        ),
        riskRewardRatio: Number(
          (
            Math.abs(Math.max(currentPrice * 1.055, slowNow ?? currentPrice * 1.06) - tier1.price) /
            Math.max(1e-8, Math.abs(tier1.price - addPlan.invalidationPrice))
          ).toFixed(2)
        ),
      },
      addPlan,
    });
  }

  // 3) Score Short-Term SHORT & LONG directional setups symmetrically BEFORE emitting signals
  const aboveFastMa = fastNow !== null && currentPrice > fastNow;
  const belowFastMa = fastNow !== null && currentPrice < fastNow;

  const dealingPct = ict.dealingRange?.currentPricePct ?? 50;
  // ICT core rule: never chase a fresh short inside the Discount zone (< 45% of dealing range)
  const inDiscountZone = ict.dealingRange?.zone === 'DISCOUNT' || dealingPct < 45;
  const inPremiumZone = ict.dealingRange?.zone === 'PREMIUM' || dealingPct > 55;
  const oversoldRsi = rsiNow !== null && rsiNow < 44;
  const overboughtRsi = rsiNow !== null && rsiNow > 74;
  const overextendedBelowMa = slowNow !== null && currentPrice < slowNow * 0.972;
  const overextendedAboveMa = slowNow !== null && currentPrice > slowNow * 1.035;
  const alreadyCrashedHard = change24hPct <= -4.5 || recentMovePct <= -3.0;

  // Detect recent bottom rejection / V-reversal bounce in last 3 candles (hammer wick or strong bounce off low)
  const recent3 = candles.slice(-3);
  const hasBottomRejection =
    Boolean(recentSslSweep) ||
    recent3.some((c) => {
      const range = Math.max(c.high - c.low, 1e-8);
      const body = Math.abs(c.close - c.open);
      const lowerWick = Math.min(c.open, c.close) - c.low;
      const bounceFromLowPct = c.low > 0 ? ((c.close - c.low) / c.low) * 100 : 0;
      return (
        (lowerWick >= range * 0.45 && lowerWick >= body * 1.3 && c.close >= c.open * 0.998) ||
        (c.close > c.open && bounceFromLowPct >= 1.35)
      );
    });

  // Anti-chase traps: forbid shorting into panic floors/discount, forbid longing into vertical overbought tops
  const chaseShortFloorTrap =
    inDiscountZone ||
    oversoldRsi ||
    overextendedBelowMa ||
    alreadyCrashedHard ||
    hasBottomRejection;
  const chaseLongTopTrap = overboughtRsi && (inPremiumZone || overextendedAboveMa);

  // Hard trend guards: never recommend counter-trend shorting in a live bull uptrend,
  // and never recommend counter-trend longing in a live bear breakdown.
  const strongBullTrend = maBullish && aboveSlowMa && ict.bias !== 'BEARISH' && !recentBearStruct;
  const strongBearTrend = maBearish && belowSlowMa && ict.bias !== 'BULLISH' && !recentBullStruct;
  const bearishTrendConfirmed =
    (maBearish && belowSlowMa) ||
    freshDeathCross ||
    (ict.bias === 'BEARISH' && !maBullish) ||
    (Boolean(recentBearStruct) && belowFastMa && !aboveSlowMa);
  const bullishTrendConfirmed =
    (maBullish && aboveSlowMa) ||
    freshGoldenCross ||
    (ict.bias === 'BULLISH' && !maBearish) ||
    (Boolean(recentBullStruct) && aboveFastMa && !belowSlowMa);

  // Check if price has rebounded back near EMA / resistance band (high-R:R pullback short zone)
  const nearMaResistance =
    maBearish &&
    fastNow !== null &&
    slowNow !== null &&
    currentPrice >= fastNow * 0.988 &&
    currentPrice <= slowNow * 1.015;

  let shortScore = 20;
  const shortReasons: string[] = [];
  if (maBearish) {
    shortScore += 18;
    shortReasons.push(`${strategyConfig.maType}(${strategyConfig.fastPeriod}/${strategyConfig.slowPeriod}) 空头排列压制`);
  } else if (maBullish && aboveSlowMa) {
    shortScore -= 24;
  }
  if (freshDeathCross) {
    shortScore += 14;
    shortReasons.push('均线刚刚触发死叉，短线动能转弱');
  }
  if (belowSlowMa) {
    shortScore += 8;
  }
  if (nearMaResistance) {
    shortScore += 10;
    shortReasons.push('价格反抽贴近均线阻力带，止损距离窄、避免低位地板追空');
  }
  if (ict.bias === 'BEARISH') {
    shortScore += 14;
    shortReasons.push('ICT 结构偏向空头，反弹承压明显');
  }
  if (recentBearStruct) {
    shortScore += 10;
    shortReasons.push(`近期触发看跌 ${latestStruct!.type} 结构跌破`);
  }
  if (recentBslSweep && !strongBullTrend) {
    shortScore += 10;
    shortReasons.push('上方买方流动性(BSL)被扫荡后走弱，出现假突破回落信号');
  }
  if (ict.dealingRange && dealingPct >= 48 && !strongBullTrend) {
    shortScore += 10;
    shortReasons.push(`价格位于区间均衡/溢价区 (${dealingPct.toFixed(0)}%)，拒绝折价区盲目追空`);
  }
  if (rsiNow !== null && rsiNow >= 46 && rsiNow <= 68 && maBearish) {
    shortScore += 8;
    shortReasons.push(`RSI(14)=${rsiNow.toFixed(1)} 处于反弹承压带（非超卖区），短空盈亏比更佳`);
  } else if (rsiNow !== null && rsiNow > 68 && !strongBullTrend) {
    shortScore += 8;
    shortReasons.push(`RSI(14)=${rsiNow.toFixed(1)} 偏高位且结构走弱，存在回踩修正需求`);
  }
  if (volumeSpikeRatio >= 1.4 && lastBarMovePct < 0 && !strongBullTrend && !chaseShortFloorTrap) {
    shortScore += 6;
    shortReasons.push(`阻力位放量受阻回落 (${volumeSpikeRatio.toFixed(1)}x 均量)`);
  }

  let longScore = 20;
  const longReasons: string[] = [];
  if (maBullish) {
    longScore += 20;
    longReasons.push(`${strategyConfig.maType}(${strategyConfig.fastPeriod}/${strategyConfig.slowPeriod}) 多头排列顺势`);
  } else if (maBearish && belowSlowMa) {
    longScore -= 20;
  }
  if (freshGoldenCross) {
    longScore += 14;
    longReasons.push('均线刚刚触发金叉，多头动能启动');
  }
  if (aboveSlowMa) {
    longScore += 10;
  }
  if (maBullish && aboveFastMa) {
    longScore += 6;
  }
  if (maBullish && change24hPct >= 2.5 && !chaseLongTopTrap) {
    longScore += 8;
    longReasons.push(`24H 持续走强 (+${change24hPct.toFixed(2)}%) 且价格稳居均线上方`);
  }
  if (ict.bias === 'BULLISH') {
    longScore += 14;
    longReasons.push('ICT 市场结构看涨，回踩承接力强');
  }
  if (recentBullStruct) {
    longScore += 12;
    longReasons.push(`近期触发看涨 ${latestStruct!.type} 结构突破`);
  }
  if (recentSslSweep && !strongBearTrend) {
    longScore += 10;
    longReasons.push('下方卖方流动性(SSL)扫荡收回，疑似主力洗盘企稳');
  }
  if (ict.dealingRange?.zone === 'DISCOUNT' && !strongBearTrend) {
    longScore += 8;
    longReasons.push(`价格位于 ICT 折价区 (${ict.dealingRange.currentPricePct.toFixed(0)}%)，低吸盈亏比佳`);
  }
  if (rsiNow !== null && rsiNow <= 38 && !strongBearTrend) {
    longScore += 8;
    longReasons.push(`RSI(14)=${rsiNow.toFixed(1)} 进入超卖修复区`);
  } else if (rsiNow !== null && rsiNow >= 55 && rsiNow <= 72 && maBullish && lastBarMovePct > 0.3) {
    longScore += 8;
    longReasons.push(`多头动能延续（RSI=${rsiNow.toFixed(1)}），顺势上攻结构清晰`);
  }
  if (volumeSpikeRatio >= 1.4 && lastBarMovePct > 0 && !strongBearTrend && !chaseLongTopTrap) {
    longScore += 8;
    longReasons.push(`放量拉升 (${volumeSpikeRatio.toFixed(1)}x 均量) 验证资金流入`);
  }

  let shortCandidate: RadarRotationCandidate | null = null;
  if (
    bearishTrendConfirmed &&
    !strongBullTrend &&
    !chaseShortFloorTrap &&
    shortScore >= 64 &&
    shortScore >= longScore + 10
  ) {
    const nearestBearOb = ict.activeBearishObs
      .filter((ob) => ob.low >= currentPrice * 0.995 && ob.low <= currentPrice * 1.03)
      .sort((a, b) => a.low - b.low)[0];
    // Never place short entry below current price (no chasing lower); anchor at current or rebound OB
    const entryPrice = roundPrice(
      nearestBearOb ? Math.max(currentPrice, Math.min(currentPrice * 1.01, nearestBearOb.low)) : currentPrice,
      precision
    );
    // Prefer structural swing high or bearish OB high for stop-loss instead of a blind fixed percentage
    const recentSwingHighs = ict.swings
      .filter((s) => s.kind === 'HIGH' && s.price > entryPrice * 1.008 && s.price <= entryPrice * 1.045)
      .slice(-4)
      .sort((a, b) => a.price - b.price);
    let rawStop: number;
    let stopBasis: string;
    if (nearestBearOb && nearestBearOb.high > entryPrice * 1.006 && nearestBearOb.high <= entryPrice * 1.04) {
      rawStop = nearestBearOb.high * 1.004;
      stopBasis = '看跌订单块(OB)上沿结构防守';
    } else if (recentSwingHighs.length > 0) {
      rawStop = recentSwingHighs[0].price * 1.003;
      stopBasis = '近期结构摆动高点上方防守';
    } else {
      rawStop = Math.max(entryPrice * 1.016, slowNow ? slowNow * 1.008 : entryPrice + atrNow * 1.3);
      stopBasis = '均线阻力 / ATR 动态防守位';
    }
    const stopLossPrice = roundPrice(
      Math.min(entryPrice * 1.042, Math.max(entryPrice * 1.012, rawStop)),
      precision
    );
    const riskDist = Math.max(entryPrice * 0.012, stopLossPrice - entryPrice);
    // Anchor target realistically to nearest support / dealing range low (never hallucinate extreme crash targets)
    const rangeFloor = ict.dealingRange?.rangeLow ?? addPlan.tiers[0].price;
    const realisticFloor = Math.max(entryPrice * 0.94, rangeFloor * 1.002);
    const rawTarget = Math.max(
      realisticFloor,
      Math.min(addPlan.tiers[0].price, entryPrice - riskDist * 1.6)
    );
    const targetPrice = roundPrice(Math.min(entryPrice * 0.982, rawTarget), precision);
    const rr = Number((Math.abs(entryPrice - targetPrice) / Math.max(1e-8, riskDist)).toFixed(2));

    // Only emit short setup if nearest realistic support actually delivers >= 1.25:1 R:R
    if (rr >= 1.25) {
      const clampedScore = Math.min(86, Math.round(shortScore));
      const defaultCapitalUsd = 1000;
      const shortEntryMode: 'DIRECT' | 'PULLBACK_LIMIT' =
        entryPrice > currentPrice * 1.002 ? 'PULLBACK_LIMIT' : 'DIRECT';
      const shortEntryBasis = nearestBearOb ? '看跌订单块(OB)反抽阻力位' : '均线阻力承压观察位';
      shortCandidate = {
        id: `rot-short-${symbol}-${timeframe}`,
        targetSymbol: symbol,
        targetName: meta.name,
        direction: 'SHORT',
        convictionScore: clampedScore,
        currentPrice: roundPrice(currentPrice, precision),
        precision,
        currency: meta.currency,
        entryPrice,
        stopLossPrice,
        targetPrice,
        riskRewardRatio: rr,
        changePct: change24hPct,
        suggestedCapitalUsd: defaultCapitalUsd,
        suggestedQty: roundQty(defaultCapitalUsd / Math.max(entryPrice, 1e-8), meta.lotSize, meta.qtyPrecision),
        headline: `${symbol} 反抽遇阻短空观察（评分 ${clampedScore}）`,
        reasons: shortReasons.slice(0, 3),
        venueNote:
          meta.assetClass === 'CRYPTO'
            ? '仅作学习观察参考，非实盘喊单；已过滤折价区/超卖地板追空，默认 1x 并务必带上方止损'
            : '美港股/股票代币做空需确认券商融券或合约权限，请严格带止损并先用模拟盘演练',
        entryMode: shortEntryMode,
        entryBasis: shortEntryBasis,
        stopBasis,
        premiumPct: Math.round(dealingPct),
      };

      signals.push({
        id: `radar-short-${symbol}-${timeframe}`,
        symbol,
        symbolName: meta.name,
        timeframe,
        kind: 'SHORT_OPPORTUNITY',
        severity: clampedScore >= 78 ? 'HIGH' : 'MEDIUM',
        score: clampedScore,
        timestamp: nowSec,
        currentPrice: roundPrice(currentPrice, precision),
        precision,
        currency: meta.currency,
        change24hPct,
        recentMovePct,
        volumeSpikeRatio,
        rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
        headline: `${symbol} 反抽阻力区短空观察 · 参考位 ${entryPrice.toFixed(precision)}`,
        summary: `非超卖/非折价区空头共振（盈亏比 ${rr}:1），${stopBasis} ${stopLossPrice.toFixed(precision)}，第一目标看近期支撑 ${targetPrice.toFixed(precision)}。仅作策略观察参考，严禁无止损重仓扛空。`,
        reasons: shortReasons.slice(0, 4),
        actionLabel: '预填 1x 带止损观察单',
        tradeSetup: {
          direction: 'SELL',
          entryPrice,
          stopLossPrice,
          targetPrice,
          riskRewardRatio: rr,
          entryMode: shortEntryMode,
          entryBasis: shortEntryBasis,
          stopBasis,
          premiumPct: Math.round(dealingPct),
        },
        addPlan,
      });
    }
  }

  const hasReduceRisk = signals.some((s) => s.kind === 'REDUCE_RISK');
  let longCandidate: RadarRotationCandidate | null = null;
  if (
    bullishTrendConfirmed &&
    !strongBearTrend &&
    !hasReduceRisk &&
    (!maBearish || freshGoldenCross) &&
    longScore >= 58 &&
    longScore >= shortScore + 8
  ) {
    // Location Filter: separate "trend is bullish" from "location is chasing high"
    const isIntradayFast = timeframe === '1m' || timeframe === '5m' || timeframe === '15m';
    const maDeviationPct =
      slowNow !== null && slowNow > 0 ? ((currentPrice - slowNow) / slowNow) * 100 : 0;
    const stretchedAboveFastMa =
      fastNow !== null && currentPrice > fastNow * (isIntradayFast ? 1.004 : 1.012);
    const isChasingHighLocation =
      dealingPct >= 65 ||
      stretchedAboveFastMa ||
      maDeviationPct >= (isIntradayFast ? 0.8 : 2.2) ||
      chaseLongTopTrap ||
      overboughtRsi;

    let entryPrice = roundPrice(currentPrice, precision);
    let entryMode: 'DIRECT' | 'PULLBACK_LIMIT' = 'DIRECT';
    let entryBasis = '折价/均衡顺势支撑位';

    if (isChasingHighLocation) {
      entryMode = 'PULLBACK_LIMIT';
      // Build ranked structural pullback limit candidates strictly below current price
      const pullbackCandidates: Array<{ price: number; basis: string; weight: number }> = [];
      const maxPullbackEntry = currentPrice * (isIntradayFast ? 0.9985 : 0.994);
      const minPullbackEntry = currentPrice * (isIntradayFast ? 0.97 : 0.925);
      const pushPullback = (price: number | null | undefined, basis: string, weight: number) => {
        if (price === null || price === undefined || !Number.isFinite(price)) return;
        if (price >= maxPullbackEntry || price <= minPullbackEntry) return;
        pullbackCandidates.push({ price, basis, weight });
      };

      for (const fvg of ict.activeBullishFvgs) {
        pushPullback(fvg.midpoint, 'ICT 看涨 FVG 失衡缺口回踩位', 96);
        pushPullback(fvg.top, 'ICT 看涨 FVG 上沿回踩位', 92);
      }
      for (const ob of ict.activeBullishObs) {
        pushPullback(ob.high, 'ICT 看涨订单块(OB)上沿回踩位', 95);
        pushPullback(ob.midpoint, 'ICT 看涨订单块(OB)中轴支撑', 91);
      }
      if (fastNow !== null && slowNow !== null) {
        const maMid = (fastNow + slowNow) / 2;
        pushPullback(maMid, `${strategyConfig.maType}(${strategyConfig.fastPeriod}/${strategyConfig.slowPeriod}) 均线带中轴`, 93);
        pushPullback(fastNow, `${strategyConfig.maType}(${strategyConfig.fastPeriod}) 动态回踩支撑`, 89);
        pushPullback(slowNow, `${strategyConfig.maType}(${strategyConfig.slowPeriod}) 趋势支撑线`, 87);
      } else if (fastNow !== null) {
        pushPullback(fastNow, `${strategyConfig.maType}(${strategyConfig.fastPeriod}) 动态回踩支撑`, 89);
      }
      if (ict.dealingRange) {
        pushPullback(ict.dealingRange.equilibrium, 'ICT 50% 均衡中轴回踩位', 90);
        pushPullback(ict.dealingRange.oteUpper, 'ICT OTE (0.618) 黄金回踩位', 86);
      }
      if (addPlan.tiers[0]) {
        pushPullback(addPlan.tiers[0].price, addPlan.tiers[0].basis, 82);
      }

      // Prefer highest-conviction structural pullback within reasonable fill distance (0.6%–4.8% below spot)
      const bestPullback = pullbackCandidates.sort(
        (a, b) => b.weight - a.weight || b.price - a.price
      )[0];

      if (bestPullback) {
        entryPrice = roundPrice(bestPullback.price, precision);
        entryBasis = bestPullback.basis;
      } else {
        entryPrice = roundPrice(
          Math.min(currentPrice * 0.986, fastNow ?? currentPrice * 0.985),
          precision
        );
        entryBasis = `${strategyConfig.maType}(${strategyConfig.fastPeriod}) 回调挂单带`;
      }
    }

    // Structural Stop-Loss: anchor below recent CHoCH / swing low or bullish OB low instead of mechanical -2.2%
    const lastBullStruct = [...ict.structureEvents]
      .reverse()
      .find((e) => e.direction === 'BULLISH');
    const structLows: Array<{ price: number; basis: string; weight: number }> = [];
    const maxStopPrice = entryPrice * (isIntradayFast ? 0.997 : 0.99);
    const minStopPrice = entryPrice * (isIntradayFast ? 0.96 : 0.925);
    const stopBufferFactor = isIntradayFast ? 0.999 : 0.997;
    const pushStopLow = (rawLow: number | null | undefined, basis: string, weight: number) => {
      if (rawLow === null || rawLow === undefined || !Number.isFinite(rawLow)) return;
      const buffered = rawLow * stopBufferFactor;
      if (buffered >= maxStopPrice || buffered < minStopPrice) return;
      structLows.push({ price: buffered, basis, weight });
    };

    const recentSwingLows = ict.swings.filter((s) => s.kind === 'LOW').slice(-5);
    for (const sw of recentSwingLows) {
      const nearBullStruct =
        lastBullStruct && Math.abs(sw.index - lastBullStruct.index) <= 14;
      pushStopLow(
        sw.price,
        nearBullStruct ? '近期看涨 CHoCH/BOS 结构低点下方防守' : '近期摆动低点下方结构止损',
        nearBullStruct ? 96 : 88
      );
    }
    for (const ob of ict.activeBullishObs) {
      pushStopLow(ob.low, '看涨订单块(OB)下沿结构止损', 92);
    }
    if (candles.length >= 18) {
      const recent18Low = Math.min(...candles.slice(-18).map((c) => c.low));
      pushStopLow(recent18Low, '近 18 根 K 线波段低点下方防守', 80);
    }

    const pickedStop = structLows.sort((a, b) => b.weight - a.weight || b.price - a.price)[0];
    let stopLossPrice: number;
    let stopBasis: string;
    if (pickedStop) {
      stopLossPrice = roundPrice(pickedStop.price, precision);
      stopBasis = pickedStop.basis;
    } else {
      const fallbackMinDist = entryPrice * (isIntradayFast ? 0.006 : 0.022);
      stopLossPrice = roundPrice(
        Math.max(minStopPrice, entryPrice - Math.max(atrNow * 1.7, fallbackMinDist)),
        precision
      );
      stopBasis = 'ATR 波动率动态防守位';
    }

    const riskDist = Math.max(entryPrice * (isIntradayFast ? 0.003 : 0.01), entryPrice - stopLossPrice);

    // Structure-Anchored Upper Target (not robotic entry + risk * 2.0)
    const upperTargets: number[] = [];
    for (const ob of ict.activeBearishObs) {
      if (ob.low >= entryPrice + riskDist * 1.6 && ob.low <= entryPrice + riskDist * 3.4) {
        upperTargets.push(ob.low);
      }
    }
    for (const fvg of ict.activeBearishFvgs) {
      if (fvg.bottom >= entryPrice + riskDist * 1.6 && fvg.bottom <= entryPrice + riskDist * 3.4) {
        upperTargets.push(fvg.bottom);
      }
    }
    if (ict.dealingRange) {
      const span = Math.max(ict.dealingRange.rangeHigh - ict.dealingRange.rangeLow, riskDist);
      const rangeHighTarget = ict.dealingRange.rangeHigh;
      const fibExtTarget = ict.dealingRange.rangeHigh + span * 0.382;
      if (rangeHighTarget >= entryPrice + riskDist * 1.55) {
        upperTargets.push(rangeHighTarget);
      }
      if (fibExtTarget >= entryPrice + riskDist * 1.8 && fibExtTarget <= entryPrice + riskDist * 3.5) {
        upperTargets.push(fibExtTarget);
      }
    }
    upperTargets.sort((a, b) => a - b);
    const chosenTarget = upperTargets[0] ?? entryPrice + riskDist * 2.25;
    const targetPrice = roundPrice(
      Math.max(entryPrice + riskDist * 1.55, Math.min(entryPrice + riskDist * 3.3, chosenTarget)),
      precision
    );
    const rr = Number((Math.abs(targetPrice - entryPrice) / Math.max(1e-8, riskDist)).toFixed(2));

    // Penalize displayed conviction score modestly when chasing high location so users aren't lured into top-buying
    const locationAdjustedScore =
      entryMode === 'PULLBACK_LIMIT'
        ? Math.min(dealingPct >= 85 ? 76 : 80, Math.round(longScore - (dealingPct >= 85 ? 10 : 5)))
        : Math.min(88, Math.round(longScore));

    const finalLongReasons =
      entryMode === 'PULLBACK_LIMIT'
        ? [
            `⚠ 趋势多头但位置偏高（ICT 溢价 ${Math.round(dealingPct)}%），切忌现价追高；已自动切换为回踩挂单（${entryBasis}）`,
            `结构防守：${stopBasis}（${stopLossPrice.toFixed(precision)}）`,
            ...longReasons,
          ]
        : [`结构防守：${stopBasis}（${stopLossPrice.toFixed(precision)}）`, ...longReasons];

    const defaultCapitalUsd = 1000;
    longCandidate = {
      id: `rot-long-${symbol}-${timeframe}`,
      targetSymbol: symbol,
      targetName: meta.name,
      direction: 'LONG',
      convictionScore: locationAdjustedScore,
      currentPrice: roundPrice(currentPrice, precision),
      precision,
      currency: meta.currency,
      entryPrice,
      stopLossPrice,
      targetPrice,
      riskRewardRatio: rr,
      changePct: change24hPct,
      suggestedCapitalUsd: defaultCapitalUsd,
      suggestedQty: roundQty(defaultCapitalUsd / Math.max(entryPrice, 1e-8), meta.lotSize, meta.qtyPrecision),
      headline:
        entryMode === 'PULLBACK_LIMIT'
          ? `${symbol} 强势回调挂单（溢价 ${Math.round(dealingPct)}% · 等回踩）`
          : `${symbol} 强势轮动做多观察（评分 ${locationAdjustedScore}）`,
      reasons: finalLongReasons.slice(0, 3),
      venueNote:
        entryMode === 'PULLBACK_LIMIT'
          ? `方向偏多但现价偏高，请用限价挂单在 ${entryPrice.toFixed(precision)}（${entryBasis}）耐心等回踩，切勿市价追高`
          : `适合作为弱势标的减仓后的强势轮动切换备选，止损参考${stopBasis}`,
      entryMode,
      entryBasis,
      stopBasis,
      premiumPct: Math.round(dealingPct),
    };

    signals.push({
      id: `radar-long-${symbol}-${timeframe}`,
      symbol,
      symbolName: meta.name,
      timeframe,
      kind: 'LONG_OPPORTUNITY',
      severity: entryMode === 'PULLBACK_LIMIT' ? 'MEDIUM' : locationAdjustedScore >= 76 ? 'HIGH' : 'MEDIUM',
      score: locationAdjustedScore,
      timestamp: nowSec,
      currentPrice: roundPrice(currentPrice, precision),
      precision,
      currency: meta.currency,
      change24hPct,
      recentMovePct,
      volumeSpikeRatio,
      rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
      headline:
        entryMode === 'PULLBACK_LIMIT'
          ? `${symbol} 多头趋势但处溢价高位 (${Math.round(dealingPct)}%) · 建议等回踩挂单 ${entryPrice.toFixed(precision)}`
          : `${symbol} 出现顺势做多机会 · 参考买点 ${entryPrice.toFixed(precision)}`,
      summary:
        entryMode === 'PULLBACK_LIMIT'
          ? `趋势转多但当前处于溢价高位（不宜追高），已自动将限价买点下移至 ${entryBasis}（${entryPrice.toFixed(precision)}），${stopBasis} ${stopLossPrice.toFixed(precision)}，上行目标 ${targetPrice.toFixed(precision)}（盈亏比 ${rr}:1）。`
          : `多头结构共振（盈亏比 ${rr}:1），${stopBasis} ${stopLossPrice.toFixed(precision)}，上行目标参考 ${targetPrice.toFixed(precision)}。`,
      reasons: finalLongReasons.slice(0, 4),
      actionLabel:
        entryMode === 'PULLBACK_LIMIT'
          ? `预填回调限价单 (${entryPrice.toFixed(precision)})`
          : '切换并预填限价买单',
      tradeSetup: {
        direction: 'BUY',
        entryPrice,
        stopLossPrice,
        targetPrice,
        riskRewardRatio: rr,
        entryMode,
        entryBasis,
        stopBasis,
        premiumPct: Math.round(dealingPct),
      },
      addPlan,
    });
  }

  // 5) Price/Volume Anomaly Move (only if no CRITICAL/HIGH signal already emitted for this symbol)
  const hasHighSignal = signals.some((s) => s.severity === 'CRITICAL' || s.severity === 'HIGH');
  const bigMove =
    Math.abs(change24hPct) >= thresholds.dropAlertPct * 1.15 ||
    Math.abs(recentMovePct) >= thresholds.dropAlertPct;
  const volBurst = volumeSpikeRatio >= thresholds.volumeSpikeMin;

  if (!hasHighSignal && (bigMove || volBurst)) {
    const isUp = (Math.abs(recentMovePct) >= Math.abs(change24hPct) ? recentMovePct : change24hPct) >= 0;
    signals.push({
      id: `radar-anomaly-${symbol}-${timeframe}`,
      symbol,
      symbolName: meta.name,
      timeframe,
      kind: 'ANOMALY_MOVE',
      severity: Math.abs(change24hPct) >= thresholds.dropAlertPct * 1.6 || volumeSpikeRatio >= 2.8 ? 'HIGH' : 'MEDIUM',
      score: Math.min(90, Math.round(58 + Math.abs(change24hPct) * 3 + volumeSpikeRatio * 5)),
      timestamp: nowSec,
      currentPrice: roundPrice(currentPrice, precision),
      precision,
      currency: meta.currency,
      change24hPct,
      recentMovePct,
      volumeSpikeRatio,
      rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
      headline: `${symbol} 盘面异动 · ${isUp ? '放量急拉' : '放量急跌'} (${change24hPct >= 0 ? '+' : ''}${change24hPct.toFixed(2)}%)`,
      summary: `当前量能放大至 20 周期均量的 ${volumeSpikeRatio.toFixed(1)} 倍，近 4 根 K 线波动 ${recentMovePct >= 0 ? '+' : ''}${recentMovePct.toFixed(2)}%，建议切入图表观察关键支撑/阻力反应。`,
      reasons: [
        `24H 涨跌幅 ${change24hPct >= 0 ? '+' : ''}${change24hPct.toFixed(2)}%，近 4 根 ${timeframe} 波动 ${recentMovePct >= 0 ? '+' : ''}${recentMovePct.toFixed(2)}%`,
        `成交量倍数 ${volumeSpikeRatio.toFixed(2)}x（异动阈值 ${thresholds.volumeSpikeMin.toFixed(1)}x）`,
        `下方第一加仓支撑参考 ${tier1.price.toFixed(precision)}`,
      ],
      actionLabel: '切入图表查看异动',
      addPlan,
    });
  }

  return {
    symbol,
    signals,
    addPlan,
    shortCandidate,
    longCandidate,
  };
}

export interface PortfolioRadarScanInput {
  timeframe: Timeframe;
  items: Array<{
    symbol: SymbolId;
    candles: Candle[];
    livePrice?: number;
    change24hPct?: number;
  }>;
  holdings: RadarHoldingInput[];
  strategyConfig: MaStrategyConfig;
  thresholds?: RadarThresholds;
}

const SEVERITY_RANK: Record<RadarSeverity, number> = {
  CRITICAL: 3,
  HIGH: 2,
  MEDIUM: 1,
};

const KIND_RANK: Record<RadarSignalItem['kind'], number> = {
  REDUCE_RISK: 5,
  ADD_ZONE_READY: 4,
  SHORT_OPPORTUNITY: 3,
  LONG_OPPORTUNITY: 2,
  ANOMALY_MOVE: 1,
};

export function buildPortfolioRadarScan(input: PortfolioRadarScanInput): RadarScanResult {
  const { timeframe, items, holdings, strategyConfig, thresholds = DEFAULT_RADAR_THRESHOLDS } = input;

  const holdingBySymbol = new Map<SymbolId, RadarHoldingInput>();
  for (const h of holdings) {
    if (h.quantity > 0) {
      holdingBySymbol.set(h.symbol.toUpperCase(), h);
    }
  }

  const allSignals: RadarSignalItem[] = [];
  const addPlans: AddPositionPlan[] = [];
  const shortCandidates: RadarRotationCandidate[] = [];
  const longCandidates: RadarRotationCandidate[] = [];

  for (const item of items) {
    const symKey = item.symbol.toUpperCase();
    const holding = holdingBySymbol.get(symKey);
    const evalRes = evaluateSymbolRadar({
      symbol: item.symbol,
      timeframe,
      candles: item.candles,
      livePrice: item.livePrice,
      change24hPct: item.change24hPct,
      holding,
      strategyConfig,
      thresholds,
    });
    allSignals.push(...evalRes.signals);
    addPlans.push(evalRes.addPlan);
    if (evalRes.shortCandidate) shortCandidates.push(evalRes.shortCandidate);
    if (evalRes.longCandidate) longCandidates.push(evalRes.longCandidate);
  }

  shortCandidates.sort((a, b) => b.convictionScore - a.convictionScore || b.riskRewardRatio - a.riskRewardRatio);
  longCandidates.sort((a, b) => b.convictionScore - a.convictionScore || b.riskRewardRatio - a.riskRewardRatio);

  // Attach cross-symbol capital rotation suggestions (short-hedge + strong long) to every REDUCE_RISK alert
  for (const sig of allSignals) {
    if (sig.kind !== 'REDUCE_RISK') continue;
    const releasedUsd = Math.max(200, sig.holdingContext?.releasedCapitalUsd ?? 1000);
    const otherShorts = shortCandidates.filter((c) => c.targetSymbol !== sig.symbol);
    const otherLongs = longCandidates.filter((c) => c.targetSymbol !== sig.symbol);

    const pickedRaw = [...otherShorts.slice(0, 2), ...otherLongs.slice(0, 2)].slice(0, 3);
    sig.rotationCandidates = pickedRaw.map((cand) => {
      const targetMeta = getSymbolMeta(cand.targetSymbol);
      const allocUsd = Number((releasedUsd * (cand.direction === 'SHORT' ? 0.5 : 0.6)).toFixed(2));
      const qty = roundQty(allocUsd / Math.max(cand.entryPrice, 1e-8), targetMeta.lotSize, targetMeta.qtyPrecision);
      return {
        ...cand,
        suggestedCapitalUsd: allocUsd,
        suggestedQty: qty,
      };
    });
  }

  // Sort addPlans: held symbols first, then closest to Tier 1 support
  addPlans.sort((a, b) => {
    const aHeld = a.holdingQty > 0 ? 1 : 0;
    const bHeld = b.holdingQty > 0 ? 1 : 0;
    if (aHeld !== bHeld) return bHeld - aHeld;
    const aDist = Math.abs(a.tiers[0]?.distancePct ?? 99);
    const bDist = Math.abs(b.tiers[0]?.distancePct ?? 99);
    return aDist - bDist;
  });

  allSignals.sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      KIND_RANK[b.kind] - KIND_RANK[a.kind] ||
      b.score - a.score
  );

  const reduceCount = allSignals.filter((s) => s.kind === 'REDUCE_RISK').length;
  const shortCount = shortCandidates.length;
  const addReadyCount = allSignals.filter((s) => s.kind === 'ADD_ZONE_READY').length;

  const summaryText =
    allSignals.length === 0
      ? `已扫描 ${items.length} 个主流与持仓标的，当前暂无急跌或高置信度异动，继续保持自动盯盘。`
      : `已扫描 ${items.length} 个标的：发现 ${reduceCount} 条持仓减仓预警 · ${shortCount} 个短线做空/对冲机会 · ${addReadyCount} 个临近加仓买点。`;

  return {
    scannedAt: Math.floor(Date.now() / 1000),
    timeframe,
    scannedSymbols: items.map((i) => i.symbol),
    signals: allSignals,
    addPlans,
    rotationShortCandidates: shortCandidates.slice(0, 6),
    rotationLongCandidates: longCandidates.slice(0, 6),
    summaryText,
  };
}
