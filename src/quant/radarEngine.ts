import { evaluateDerivativesAndNewsOverlay } from './derivativesOverlay.ts';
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
  AnchoredSentimentEvent,
  Candle,
  DerivativesSentimentSnapshot,
  GlobalOverlayConfig,
  IctAnalysisResult,
  MaStrategyConfig,
  RadarHoldingInput,
  RadarMtfConstraint,
  RadarRotationCandidate,
  RadarScanResult,
  RadarSeverity,
  RadarSignalItem,
  RadarThresholds,
  RadarVpvrContext,
  SymbolId,
  Timeframe,
} from './types.ts';
import { computeVisibleVolumeProfile, type VisibleVolumeProfile } from './volumeProfile.ts';

/**
 * Identifies whether a non-crypto equity/futures market is currently in a closed session
 * (weekend or outside regular trading hours in UTC), so closed tickers can be folded into
 * "休市复盘" and excluded from active badge counts.
 */
export function isEquitySessionClosed(
  symbol: SymbolId,
  nowSec: number = Math.floor(Date.now() / 1000)
): { closed: boolean; note?: string } {
  const meta = getSymbolMeta(symbol);
  if (meta.assetClass === 'CRYPTO') {
    return { closed: false };
  }
  const dt = new Date(nowSec * 1000);
  const utcDay = dt.getUTCDay(); // 0=Sun, 6=Sat
  const utcMins = dt.getUTCHours() * 60 + dt.getUTCMinutes();

  if (utcDay === 0 || utcDay === 6) {
    return {
      closed: true,
      note: '周末休市复盘',
    };
  }

  const upper = symbol.toUpperCase();
  if (upper.endsWith('.HK')) {
    // HKEX regular hours: 09:30–16:00 HKT => 01:30–08:00 UTC
    const open = utcMins >= 1 * 60 + 30 && utcMins <= 8 * 60 + 10;
    return open ? { closed: false } : { closed: true, note: '港股盘后休市' };
  }
  if (meta.assetClass === 'CN_ASHARE_FUTURES' || upper.endsWith('.SH') || upper.endsWith('.SZ') || upper.endsWith('.CFFEX')) {
    // CN A-share & CFFEX: 09:30–15:00 CST => 01:30–07:00 UTC
    const open = utcMins >= 1 * 60 + 25 && utcMins <= 7 * 60 + 10;
    return open ? { closed: false } : { closed: true, note: 'A股/期指盘后休市' };
  }
  // US Equities (.US): regular + near pre/post window 13:00–21:30 UTC
  const usOpen = utcMins >= 13 * 60 && utcMins <= 21 * 60 + 30;
  return usOpen ? { closed: false } : { closed: true, note: '美股常规盘休市' };
}

/**
 * Counts only live tradable (non-closed) radar signals for the top notification badge.
 */
export function countActiveRadarBadgeSignals(signals: RadarSignalItem[]): number {
  return signals.filter((s) => !s.marketClosed).length;
}

export const DEFAULT_RADAR_THRESHOLDS: RadarThresholds = {
  dropAlertPct: 3.5,
  costDrawdownAlertPct: 4.5,
  volumeSpikeMin: 2.0,
};

/**
 * Maps an intraday/swing radar timeframe to its next higher structural timeframe
 * for Multi-Timeframe (MTF) premium/discount confluence checks.
 */
export function getHigherTimeframe(timeframe: Timeframe): Timeframe | null {
  switch (timeframe) {
    case '1m':
      return '5m';
    case '5m':
      return '15m';
    case '15m':
      return '1h';
    case '1h':
      return '4h';
    case '4h':
      return '1d';
    default:
      return null;
  }
}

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
  timeframe?: Timeframe;
  candles: Candle[];
  currentPrice: number;
  holding?: RadarHoldingInput;
  ict?: IctAnalysisResult;
  vpvr?: VisibleVolumeProfile | null;
  steppingAnchorActive?: boolean;
  ema50?: number | null;
  ema200?: number | null;
  atr?: number | null;
  rsi14?: number | null;
}): AddPositionPlan {
  const {
    symbol,
    timeframe,
    candles,
    currentPrice,
    holding,
    ict,
    vpvr = null,
    steppingAnchorActive = false,
    ema50,
    ema200,
    atr,
    rsi14,
  } = params;
  const meta = getSymbolMeta(symbol);
  const precision = meta.precision;
  const safePrice = currentPrice > 0 ? currentPrice : meta.basePrice;
  const isFastIntraday = timeframe === '1m' || timeframe === '5m';
  const isMedIntraday = timeframe === '15m';
  const defaultAtrPct = isFastIntraday
    ? Math.max(0.0035, meta.volatility * 0.35)
    : isMedIntraday
      ? Math.max(0.006, meta.volatility * 0.65)
      : Math.max(0.015, meta.volatility * 1.4);
  const safeAtr =
    atr && Number.isFinite(atr) && atr > 0 ? atr : safePrice * defaultAtrPct;

  const avgCostPrice =
    holding && holding.avgCostPrice && holding.avgCostPrice > 0 ? holding.avgCostPrice : null;
  const holdingQty = holding && holding.quantity > 0 ? holding.quantity : 0;
  const unrealizedPnlPct =
    avgCostPrice !== null ? Number((((safePrice - avgCostPrice) / avgCostPrice) * 100).toFixed(2)) : null;

  // Calibrate support ladder depth by timeframe so 5m/15m charts never output -10.8% swing invalidation levels
  const band = isFastIntraday
    ? {
        candMaxRatio: 0.996,
        candMinRatio: 0.92,
        t1MaxRatio: 0.995,
        t1MinRatio: 0.974,
        t1FallbackPct: 0.0085,
        t1FloorRatio: 0.974,
        t2StepRatio: 0.992,
        t2MinRatio: 0.952,
        t2FallbackPct: 0.012,
        t2FloorRatio: 0.952,
        invFallbackPct: 0.008,
        invFloorRatio: 0.935,
      }
    : isMedIntraday
      ? {
          candMaxRatio: 0.994,
          candMinRatio: 0.88,
          t1MaxRatio: 0.992,
          t1MinRatio: 0.958,
          t1FallbackPct: 0.014,
          t1FloorRatio: 0.958,
          t2StepRatio: 0.986,
          t2MinRatio: 0.92,
          t2FallbackPct: 0.02,
          t2FloorRatio: 0.92,
          invFallbackPct: 0.012,
          invFloorRatio: 0.895,
        }
      : {
          candMaxRatio: 0.992,
          candMinRatio: 0.55,
          t1MaxRatio: 0.985,
          t1MinRatio: 0.905,
          t1FallbackPct: 0.032,
          t1FloorRatio: 0.94,
          t2StepRatio: 0.965,
          t2MinRatio: 0.74,
          t2FallbackPct: 0.055,
          t2FloorRatio: 0.84,
          invFallbackPct: 0.038,
          invFloorRatio: 0.65,
        };

  const candidates: SupportCandidate[] = [];
  const pushCandidate = (price: number | null | undefined, basis: string, weight: number) => {
    if (price === null || price === undefined || !Number.isFinite(price)) return;
    if (price >= safePrice * band.candMaxRatio || price <= safePrice * band.candMinRatio) return;
    candidates.push({ price, basis, weight });
  };

  const steppingFloor =
    steppingAnchorActive && vpvr
      ? Math.min(vpvr.pocPrice, ema200 ?? vpvr.pocPrice) * 0.992
      : null;

  if (ict) {
    for (const ob of ict.activeBullishObs) {
      const isProximalSteppedOb = steppingFloor !== null && ob.high >= steppingFloor;
      pushCandidate(
        ob.high,
        isProximalSteppedOb
          ? '近端新多OB上沿（站稳 POC/EMA200 动态上移买点）'
          : 'ICT 看涨订单块(OB)上沿',
        isProximalSteppedOb ? 104 : 95
      );
      pushCandidate(ob.midpoint, 'ICT 看涨订单块(OB)中轴', isProximalSteppedOb ? 98 : 90);
    }
    for (const fvg of ict.activeBullishFvgs) {
      const isStaleDeepFvg = steppingFloor !== null && fvg.midpoint < steppingFloor;
      pushCandidate(
        fvg.midpoint,
        isStaleDeepFvg ? '远端旧 FVG 缺口（深度备选支撑）' : 'ICT 看涨 FVG 失衡缺口回补位',
        isStaleDeepFvg ? 78 : 86
      );
    }
    if (ict.dealingRange) {
      pushCandidate(ict.dealingRange.equilibrium, 'ICT 区间 50% 均衡折价位', 80);
      pushCandidate(ict.dealingRange.oteLower, 'ICT OTE 黄金折价区 (61.8%–70.5%)', 92);
      pushCandidate(ict.dealingRange.rangeLow, 'ICT 近期结构区间低点', 84);
    }
  }

  if (vpvr) {
    pushCandidate(
      vpvr.pocPrice,
      steppingAnchorActive ? 'VPVR 最大筹码峰 POC（动态上移支撑）' : 'VPVR 最大筹码峰 POC 支撑',
      steppingAnchorActive ? 101 : 85
    );
    pushCandidate(vpvr.valPrice, 'VPVR 价值区下沿 VAL 支撑', 81);
  }

  pushCandidate(ema50, 'EMA(50) 中期动态支撑', 78);
  pushCandidate(
    ema200,
    steppingAnchorActive ? 'EMA(200) 趋势底座（动态上移买点）' : 'EMA(200) 长期牛熊支撑线',
    steppingAnchorActive ? 99 : 88
  );

  if (candles.length >= 20) {
    const recent25Low = Math.min(...candles.slice(-25).map((c) => c.low));
    const recent80Low = Math.min(...candles.slice(-80).map((c) => c.low));
    pushCandidate(recent25Low, '近 25 根 K 线波段低点支撑', 74);
    pushCandidate(recent80Low, '近 80 根 K 线阶段强支撑位', 82);
  }

  // Pick Tier 1 support calibrated to timeframe
  const tier1Matches = candidates
    .filter((c) => c.price <= safePrice * band.t1MaxRatio && c.price >= safePrice * band.t1MinRatio)
    .sort((a, b) => b.weight - a.weight || b.price - a.price);

  const rawTier1 = tier1Matches[0] ?? {
    price: Math.max(safePrice * band.t1FloorRatio, safePrice - Math.max(safeAtr * 1.5, safePrice * band.t1FallbackPct)),
    basis: 'ATR 波动率第一折价支撑区',
    weight: 60,
  };
  const tier1Price = roundPrice(Math.min(rawTier1.price, safePrice * band.t1MaxRatio), precision);

  // Pick Tier 2 deeper demand zone strictly below tier1Price
  const tier2Matches = candidates
    .filter((c) => c.price <= tier1Price * band.t2StepRatio && c.price >= safePrice * band.t2MinRatio)
    .sort((a, b) => b.weight - a.weight || b.price - a.price);

  const rawTier2 = tier2Matches[0] ?? {
    price: Math.max(
      safePrice * band.t2FloorRatio,
      tier1Price - Math.max(safeAtr * 2.2, safePrice * band.t2FallbackPct)
    ),
    basis: '深度需求区 / 二次恐慌折价支撑',
    weight: 60,
  };
  const tier2Price = roundPrice(Math.min(rawTier2.price, tier1Price * band.t2StepRatio), precision);

  const invalidationPrice = roundPrice(
    Math.max(safePrice * band.invFloorRatio, tier2Price - Math.max(safeAtr * 1.4, safePrice * band.invFallbackPct)),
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
      triggerCondition: isFastIntraday
        ? `回踩该 ${timeframe} 支撑位出现缩量止跌或长下影阳线确认再分批接回`
        : '回踩该价位出现缩量止跌或 15m/1h 长下影阳线确认再分批接回',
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
    timeframe,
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
  higherTimeframe?: Timeframe;
  higherTimeframeCandles?: Candle[];
  livePrice?: number;
  change24hPct?: number;
  holding?: RadarHoldingInput;
  strategyConfig: MaStrategyConfig;
  thresholds?: RadarThresholds;
  /** Optional derivatives snapshot (used for ±1% orderbook depth imbalance tags & anti-short checks) */
  derivatives?: DerivativesSentimentSnapshot | null;
  /** Macro event blackout flag (e.g. CPI/FOMC ±20m silence window) */
  macroBlackoutActive?: boolean;
  macroEventLabel?: string | null;
  /** Optional Seeking Alpha / multi-source composite sentiment score (-100 to +100) */
  saCompositeScore?: number | null;
  /** Optional latest chart-anchored breaking news event for priced-in / news-fade filter */
  latestAnchoredEvent?: AnchoredSentimentEvent | null;
  /** Optional explicit UTC unix timestamp in seconds (primarily for deterministic session testing) */
  nowSec?: number | null;
  /** Optional global overlay feature flags from StrategyDeploymentStore */
  overlayFlags?: Partial<GlobalOverlayConfig>;
  /** Optional deployed strategy profile metadata stamped onto emitted signals */
  strategyProfile?: {
    id: string;
    name: string;
    slot?: 'SHORT_TERM' | 'LONG_TERM' | 'SYMBOL_OVERRIDE';
  };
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
    higherTimeframe,
    higherTimeframeCandles,
    livePrice,
    change24hPct: externalChange24h,
    holding,
    strategyConfig,
    thresholds = DEFAULT_RADAR_THRESHOLDS,
    derivatives = null,
    macroBlackoutActive = false,
    macroEventLabel = null,
    saCompositeScore = null,
    latestAnchoredEvent = null,
    nowSec: explicitNowSec = null,
    overlayFlags,
    strategyProfile,
  } = input;

  const enableVpvrSteppingAnchor = overlayFlags?.enableVpvrSteppingAnchor ?? true;
  const enableOrderbookImbalance = overlayFlags?.enableOrderbookImbalance ?? true;
  const enableSessionAndCmeOverlay = overlayFlags?.enableSessionAndCmeOverlay ?? true;
  const enableSentimentAndMacroLock = overlayFlags?.enableSentimentAndMacroLock ?? true;

  const meta = getSymbolMeta(symbol);
  const precision = meta.precision;
  const nowSec =
    explicitNowSec !== null && Number.isFinite(explicitNowSec)
      ? explicitNowSec
      : Math.floor(Date.now() / 1000);
  const equitySession = isEquitySessionClosed(symbol, nowSec);

  if (candles.length < 20) {
    const fallbackPrice = livePrice && livePrice > 0 ? livePrice : meta.basePrice;
    const addPlan = buildAddPositionPlan({
      symbol,
      timeframe,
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

  // Compute VPVR (POC / VAH / VAL + overhead LVN vacuum) directly for strategy brain
  const vpvr = computeVisibleVolumeProfile(candles.slice(-140), {
    binCount: 36,
    valueAreaPct: 0.7,
  });

  // Stepping Anchor rule: price has held >= 4 consecutive closes strictly above BOTH POC and EMA200
  // (falls back to slowMa when series < 200 bars so EMA200 isn't available yet).
  let steppingAnchorActive = false;
  if (enableVpvrSteppingAnchor && vpvr && candles.length >= 6) {
    let heldCount = 0;
    for (let k = candles.length - 4; k < candles.length; k++) {
      const c = candles[k];
      const trendBase = ema200Arr[k] ?? slowArr[k];
      const abovePoc = c.close > vpvr.pocPrice;
      const aboveTrendBase = trendBase === null ? true : c.close > trendBase;
      if (abovePoc && aboveTrendBase) {
        heldCount += 1;
      }
    }
    steppingAnchorActive = heldCount >= 4;
  }

  const vpvrContext: RadarVpvrContext | undefined = vpvr
    ? {
        pocPrice: roundPrice(vpvr.pocPrice, precision),
        vahPrice: roundPrice(vpvr.vahPrice, precision),
        valPrice: roundPrice(vpvr.valPrice, precision),
        steppingAnchorActive,
        overheadLvnVacuum: vpvr.overheadLvnVacuum,
        overheadDensityRatio: vpvr.overheadDensityRatio,
        vacuumNote: vpvr.overheadLvnVacuum
          ? `已站稳最大筹码峰 POC (${roundPrice(vpvr.pocPrice, precision).toFixed(precision)})，上方筹码真空易慢涨吸向 VAH (${roundPrice(vpvr.vahPrice, precision).toFixed(precision)})`
          : undefined,
      }
    : undefined;

  const effectiveDerivatives: DerivativesSentimentSnapshot | null =
    derivatives && !enableOrderbookImbalance
      ? {
          ...derivatives,
          bidDepth1PctUsd: null,
          askDepth1PctUsd: null,
          totalDepth1PctUsd: null,
          orderbookImbalanceRatio: null,
        }
      : derivatives;

  // Unified Derivatives + Macro Blackout + SA News Priced-in + Session + CME + Slow Short-Covering Grind + ±1% Orderbook Overlay
  const overlayVerdict = evaluateDerivativesAndNewsOverlay({
    timeframe,
    currentPrice,
    atr: atrNow,
    dealingPct: ict.dealingRange?.currentPricePct ?? null,
    volumeSpikeRatio,
    derivatives: effectiveDerivatives,
    macroBlackoutActive: enableSentimentAndMacroLock ? macroBlackoutActive : false,
    macroEventLabel: enableSentimentAndMacroLock ? macroEventLabel : null,
    saCompositeScore: enableSentimentAndMacroLock ? saCompositeScore : null,
    latestAnchoredEvent: enableSentimentAndMacroLock ? latestAnchoredEvent : null,
    latestBarIndex: lastIdx,
    candles,
    higherTimeframeCandles,
    nowSec: explicitNowSec,
    isCrypto: meta.assetClass === 'CRYPTO',
  });
  const fridayDumpWarn =
    enableSessionAndCmeOverlay && overlayVerdict.signals.some((s) => s.includes('周末低流动性预警'));
  const sessionTag: string | null = !enableSessionAndCmeOverlay
    ? null
    : overlayVerdict.sessionRegime === 'US_ETF_ACTIVE'
      ? '美股/ETF 活跃时段 (趋势权重×1.15)'
      : overlayVerdict.sessionRegime === 'WEEKEND_VACUUM'
        ? fridayDumpWarn || overlayVerdict.shortCoveringGrind
          ? '周末真空期 · 慢逼空预警'
          : '周末低流动性时段'
        : overlayVerdict.shortCoveringGrind
          ? '空头回补慢逼空中 · 禁摸顶做空'
          : null;
  const orderbookTag: string | null = enableOrderbookImbalance
    ? (overlayVerdict.orderbookTag ?? null)
    : null;

  const isHighAcceptance = ict.acceptanceState === 'HIGH_ACCEPTANCE';
  const isHighRejection = ict.acceptanceState === 'HIGH_REJECTION';

  const addPlan = buildAddPositionPlan({
    symbol,
    timeframe,
    candles,
    currentPrice,
    holding,
    ict,
    vpvr,
    steppingAnchorActive,
    ema50: ema50Now,
    ema200: ema200Now,
    atr: atrNow,
    rsi14: rsiNow,
  });

  // Multi-Timeframe (MTF) higher-timeframe structural context for confluence guardrails
  const htfTf = higherTimeframe ?? getHigherTimeframe(timeframe);
  interface HtfContextSummary {
    timeframe: Timeframe;
    bias: 'BULLISH' | 'BEARISH' | 'RANGING';
    dealingPct: number;
    longAnchor: { price: number; shortLabel: string; basis: string } | null;
    shortAnchor: { price: number; shortLabel: string; basis: string } | null;
  }
  let htfSummary: HtfContextSummary | null = null;
  if (htfTf && higherTimeframeCandles && higherTimeframeCandles.length >= 25) {
    const htfIct = analyzeIctPriceAction(higherTimeframeCandles, {
      swingLookback: strategyConfig.ictSwingLookback ?? 3,
    });
    const htfCloses = higherTimeframeCandles.map((c) => c.close);
    const htfSlowArr =
      strategyConfig.maType === 'SMA'
        ? calculateSMA(htfCloses, strategyConfig.slowPeriod)
        : calculateEMA(htfCloses, strategyConfig.slowPeriod);
    const htfSlowNow = htfSlowArr[htfSlowArr.length - 1];
    const htfDealingPct = Math.round(htfIct.dealingRange?.currentPricePct ?? 50);

    const htfLongAnchors: Array<{ price: number; shortLabel: string; basis: string; weight: number }> = [];
    const pushHtfLong = (
      price: number | null | undefined,
      shortLabel: string,
      basis: string,
      weight: number
    ) => {
      if (price === null || price === undefined || !Number.isFinite(price)) return;
      if (price >= currentPrice * 0.998 || price <= currentPrice * 0.935) return;
      htfLongAnchors.push({ price: roundPrice(price, precision), shortLabel, basis, weight });
    };
    for (const fvg of htfIct.activeBullishFvgs) {
      pushHtfLong(fvg.midpoint, 'FVG', `${htfTf} 看涨 FVG 缺口回踩位`, 96);
      pushHtfLong(fvg.top, 'FVG上沿', `${htfTf} 看涨 FVG 上沿`, 92);
    }
    for (const ob of htfIct.activeBullishObs) {
      pushHtfLong(ob.high, '多OB', `${htfTf} 看涨订单块(OB)上沿`, 94);
    }
    if (htfIct.dealingRange) {
      pushHtfLong(htfIct.dealingRange.equilibrium, 'EQ 50%', `${htfTf} 50% 均衡中轴`, 88);
    }
    pushHtfLong(htfSlowNow, `${strategyConfig.maType}(${strategyConfig.slowPeriod})`, `${htfTf} 趋势均线支撑`, 84);
    htfLongAnchors.sort((a, b) => b.weight - a.weight || b.price - a.price);

    const htfShortAnchors: Array<{ price: number; shortLabel: string; basis: string; weight: number }> = [];
    const pushHtfShort = (
      price: number | null | undefined,
      shortLabel: string,
      basis: string,
      weight: number
    ) => {
      if (price === null || price === undefined || !Number.isFinite(price)) return;
      if (price <= currentPrice * 1.002 || price >= currentPrice * 1.065) return;
      htfShortAnchors.push({ price: roundPrice(price, precision), shortLabel, basis, weight });
    };
    for (const fvg of htfIct.activeBearishFvgs) {
      pushHtfShort(fvg.midpoint, '空FVG', `${htfTf} 看跌 FVG 阻力位`, 96);
    }
    for (const ob of htfIct.activeBearishObs) {
      pushHtfShort(ob.low, '空OB', `${htfTf} 看跌订单块(OB)下沿`, 94);
    }
    if (htfIct.dealingRange) {
      pushHtfShort(htfIct.dealingRange.equilibrium, 'EQ 50%', `${htfTf} 50% 均衡中轴`, 88);
    }
    htfShortAnchors.sort((a, b) => b.weight - a.weight || a.price - b.price);

    htfSummary = {
      timeframe: htfTf,
      bias: htfIct.bias,
      dealingPct: htfDealingPct,
      longAnchor: htfLongAnchors[0]
        ? {
            price: htfLongAnchors[0].price,
            shortLabel: htfLongAnchors[0].shortLabel,
            basis: htfLongAnchors[0].basis,
          }
        : null,
      shortAnchor: htfShortAnchors[0]
        ? {
            price: htfShortAnchors[0].price,
            shortLabel: htfShortAnchors[0].shortLabel,
            basis: htfShortAnchors[0].basis,
          }
        : null,
    };
  }

  const tier1 = addPlan.tiers[0];
  const distToTier1Pct = Math.abs(tier1.distancePct);
  const signals: RadarSignalItem[] = [];
  const isHeld = Boolean(holding && holding.quantity > 0);
  const holdingSide: 'LONG' | 'SHORT' = holding?.side === 'SHORT' ? 'SHORT' : 'LONG';
  const avgCost = holding?.avgCostPrice && holding.avgCostPrice > 0 ? holding.avgCostPrice : null;
  // Direction-aware unrealized PnL: for SHORT futures positions, rising price is a LOSS!
  const unrealizedPnlPct =
    isHeld && avgCost !== null
      ? Number(
          (
            ((holdingSide === 'SHORT' ? avgCost - currentPrice : currentPrice - avgCost) /
              avgCost) *
            100
          ).toFixed(2)
        )
      : null;

  // 1) Holding Drawdown / Sharp-Adverse-Move Trim Signal (REDUCE_RISK) — supports BOTH LONG & SHORT holdings
  if (isHeld && holding) {
    const costDrawdownBreached =
      unrealizedPnlPct !== null && unrealizedPnlPct <= -thresholds.costDrawdownAlertPct;
    const adverse24hPct = holdingSide === 'SHORT' ? -change24hPct : change24hPct;
    const adverseRecentPct = holdingSide === 'SHORT' ? -recentMovePct : recentMovePct;
    const sharpAdverseBreached =
      adverse24hPct <= -thresholds.dropAlertPct || adverseRecentPct <= -thresholds.dropAlertPct;
    const structureAgainstHolding =
      unrealizedPnlPct !== null &&
      unrealizedPnlPct <= -2.5 &&
      (holdingSide === 'SHORT'
        ? maBullish && (ict.bias === 'BULLISH' || aboveSlowMa)
        : maBearish && (ict.bias === 'BEARISH' || belowSlowMa));

    if (costDrawdownBreached || sharpAdverseBreached || structureAgainstHolding) {
      const reasons: string[] = [];
      let score = 55;
      if (unrealizedPnlPct !== null && unrealizedPnlPct < 0) {
        reasons.push(
          holdingSide === 'SHORT'
            ? `现价 ${currentPrice.toFixed(precision)} 已高于空单开仓均价 ${avgCost!.toFixed(precision)}（空单浮亏 ${unrealizedPnlPct.toFixed(2)}%）`
            : `现价 ${currentPrice.toFixed(precision)} 低于持仓成本 ${avgCost!.toFixed(precision)}（浮亏 ${unrealizedPnlPct.toFixed(2)}%）`
        );
        score += Math.min(25, Math.abs(unrealizedPnlPct) * 2.5);
      }
      if (adverse24hPct <= -thresholds.dropAlertPct) {
        reasons.push(
          holdingSide === 'SHORT'
            ? `24H 逆势上涨 +${change24hPct.toFixed(2)}%，触发空单风控阈值 (${thresholds.dropAlertPct}%)`
            : `24H 跌幅扩大至 ${change24hPct.toFixed(2)}%，触发急跌风控阈值 (-${thresholds.dropAlertPct}%)`
        );
        score += 14;
      } else if (adverseRecentPct <= -thresholds.dropAlertPct) {
        reasons.push(
          holdingSide === 'SHORT'
            ? `近 4 根 ${timeframe} K 线连续上攻 +${recentMovePct.toFixed(2)}%，空单挤压风险升温`
            : `近 4 根 ${timeframe} K 线连续回落 ${recentMovePct.toFixed(2)}%，短线抛压增强`
        );
        score += 12;
      }
      if (holdingSide === 'SHORT' ? maBullish : maBearish) {
        reasons.push(
          holdingSide === 'SHORT'
            ? `${strategyConfig.maType}(${strategyConfig.fastPeriod}/${strategyConfig.slowPeriod}) 呈多头排列，逆势扛空风险扩大`
            : `${strategyConfig.maType}(${strategyConfig.fastPeriod}/${strategyConfig.slowPeriod}) 呈空头压制，短期趋势偏弱`
        );
        score += 8;
      }
      if (
        holdingSide === 'SHORT'
          ? ict.bias === 'BULLISH' || recentBullStruct
          : ict.bias === 'BEARISH' || recentBearStruct
      ) {
        reasons.push(
          holdingSide === 'SHORT'
            ? 'ICT 市场结构偏多（看涨 BOS/CHoCH），上方存在惯性逼空风险'
            : 'ICT 市场结构偏空（出现看跌 BOS/CHoCH），下方仍有惯性寻底风险'
        );
        score += 9;
      }
      if (
        volumeSpikeRatio >= thresholds.volumeSpikeMin &&
        (holdingSide === 'SHORT' ? lastBarMovePct > 0 : lastBarMovePct < 0)
      ) {
        reasons.push(
          holdingSide === 'SHORT'
            ? `上涨伴随 ${volumeSpikeRatio.toFixed(1)}x 放量，主动买盘推动空头止损`
            : `下跌伴随 ${volumeSpikeRatio.toFixed(1)}x 放量，说明主动卖盘释放`
        );
        score += 8;
      }

      const severity: RadarSeverity =
        (unrealizedPnlPct !== null && unrealizedPnlPct <= -7.5) ||
        adverse24hPct <= -5.5 ||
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
        holdingSide === 'SHORT'
          ? Math.min(
              currentPrice * 0.982,
              slowNow ?? currentPrice * 0.975,
              avgCost ?? currentPrice * 0.975
            )
          : Math.max(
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
        headline:
          holdingSide === 'SHORT'
            ? `${symbol} 空单逆势浮亏 · 建议分批平空减仓 ${suggestedTrimPct}%`
            : `${symbol} 走弱回撤 · 建议分批减仓 ${suggestedTrimPct}% 控制回撤`,
        summary:
          holdingSide === 'SHORT'
            ? `平掉 ${suggestedTrimPct}% 空单可释放约 $${releasedCapitalUsd.toLocaleString('en-US')} 保证金，严防慢逼空扩大亏损；待跌回 ${recoveryLevel.toFixed(precision)} 以下再评估。`
            : `减仓后预计可释放约 $${releasedCapitalUsd.toLocaleString('en-US')} 资金，可先观望等回踩 ${addPlan.tiers[0].price.toFixed(precision)} 支撑再接回，或将部分资金切换至主流标的做短线对冲。`,
        reasons,
        actionLabel:
          holdingSide === 'SHORT'
            ? `预填减仓 ${suggestedTrimPct}% 平空单`
            : `预填减仓 ${suggestedTrimPct}% 卖单`,
        holdingContext: {
          side: holdingSide,
          quantity: holding.quantity,
          avgCostPrice: avgCost !== null ? roundPrice(avgCost, precision) : null,
          unrealizedPnlPct,
          suggestedTrimPct,
          suggestedTrimQty,
          releasedCapitalUsd,
          recoveryLevel,
        },
        tradeSetup: {
          direction: holdingSide === 'SHORT' ? 'BUY' : 'SELL',
          entryPrice: roundPrice(currentPrice, precision),
          stopLossPrice: recoveryLevel,
          targetPrice: holdingSide === 'SHORT' ? recoveryLevel : addPlan.tiers[0].price,
          riskRewardRatio: Number(
            (
              Math.abs(currentPrice - (holdingSide === 'SHORT' ? recoveryLevel : addPlan.tiers[0].price)) /
              Math.max(1e-8, Math.abs(recoveryLevel - currentPrice))
            ).toFixed(2)
          ),
        },
        addPlan,
      });
    }

    // 1B) Holding Floating-Profit Protection Alert (PROFIT_PROTECT / 浮盈锁利推保本提醒)
    if (unrealizedPnlPct !== null && unrealizedPnlPct >= 1.5 && avgCost !== null) {
      const obRatio = overlayVerdict.orderbookImbalanceRatio ?? null;
      const profitReasons: string[] = [];
      let exhaustionHit = false;

      if (holdingSide === 'LONG') {
        const nearBearOb = ict.activeBearishObs.find(
          (ob) => ob.low <= currentPrice * 1.012 && ob.high >= currentPrice * 0.985
        );
        const nearVah = Boolean(vpvr && currentPrice >= vpvr.vahPrice * 0.992);
        const thinBidBook = obRatio !== null && Number.isFinite(obRatio) && obRatio < 0.6;
        if (nearBearOb) {
          exhaustionHit = true;
          profitReasons.push(
            `现价已触及上方看跌订单块 空OB (${nearBearOb.low.toFixed(precision)}–${nearBearOb.high.toFixed(precision)}) 强阻力带`
          );
        }
        if (nearVah && vpvr) {
          exhaustionHit = true;
          profitReasons.push(
            `现价已抵达 VPVR 价值区上沿 VAH (${vpvr.vahPrice.toFixed(precision)}) 筹码压力区`
          );
        }
        if (isHighRejection) {
          exhaustionHit = true;
          profitReasons.push(
            ict.acceptanceNote || '上方扫荡 BSL 后放量跌破 EMA(9)，出现高位拒绝信号'
          );
        }
        if (thinBidBook && obRatio !== null) {
          exhaustionHit = true;
          profitReasons.push(
            `±1% 盘口买盘偏薄 (Bid/Ask ${obRatio.toFixed(2)}x < 0.6x)，动能衰减谨防利润回吐`
          );
        }
      } else {
        const nearBullOb = ict.activeBullishObs.find(
          (ob) => ob.high >= currentPrice * 0.988 && ob.low <= currentPrice * 1.015
        );
        const nearVal = Boolean(vpvr && currentPrice <= vpvr.valPrice * 1.008);
        const thickBidBook = obRatio !== null && Number.isFinite(obRatio) && obRatio > 1.65;
        const bottomReclaim = Boolean(recentSslSweep);
        if (nearBullOb) {
          exhaustionHit = true;
          profitReasons.push(
            `现价已触及下方看涨订单块 多OB (${nearBullOb.low.toFixed(precision)}–${nearBullOb.high.toFixed(precision)}) 强支撑带`
          );
        }
        if (nearVal && vpvr) {
          exhaustionHit = true;
          profitReasons.push(
            `现价已抵达 VPVR 价值区下沿 VAL (${vpvr.valPrice.toFixed(precision)}) 筹码支撑区`
          );
        }
        if (bottomReclaim) {
          exhaustionHit = true;
          profitReasons.push('下方 SSL 流动性扫荡后收回，短线空头动能衰减');
        }
        if (thickBidBook && obRatio !== null) {
          exhaustionHit = true;
          profitReasons.push(
            `±1% 盘口下方托单密集 (Bid/Ask ${obRatio.toFixed(2)}x)，谨防反抽回吐空单利润`
          );
        }
      }

      if (exhaustionHit) {
        const breakevenStopPrice = roundPrice(
          holdingSide === 'SHORT' ? avgCost * 0.9988 : avgCost * 1.0012,
          precision
        );
        const suggestedTrimPct = 50;
        const suggestedTrimQty = roundQty(
          holding.quantity * 0.5,
          meta.lotSize,
          meta.qtyPrecision
        );
        const releasedCapitalUsd = Number((suggestedTrimQty * currentPrice).toFixed(2));
        signals.push({
          id: `radar-profit-${symbol}-${timeframe}`,
          symbol,
          symbolName: meta.name,
          timeframe,
          kind: 'PROFIT_PROTECT',
          severity: unrealizedPnlPct >= 3.0 || isHighRejection ? 'HIGH' : 'MEDIUM',
          score: Math.min(95, Math.round(74 + Math.min(18, unrealizedPnlPct * 3) + profitReasons.length * 3)),
          timestamp: nowSec,
          currentPrice: roundPrice(currentPrice, precision),
          precision,
          currency: meta.currency,
          change24hPct,
          recentMovePct,
          volumeSpikeRatio,
          rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
          headline: `💰 [锁利提醒] ${symbol} 浮盈 +${unrealizedPnlPct.toFixed(2)}% 进入强阻力区，建议先止盈 50% 并推保本！`,
          summary: `当前${holdingSide === 'SHORT' ? '空单' : '多单'}已获利 +${unrealizedPnlPct.toFixed(2)}%（成本 ${avgCost.toFixed(precision)}），盘面进入关键筹码/订单块博弈带。建议先落袋 50% 锁定利润（约 $${releasedCapitalUsd.toLocaleString('en-US')}），并将剩余仓位止损推至保本位 ${breakevenStopPrice.toFixed(precision)}。`,
          reasons: [
            `持仓浮盈 +${unrealizedPnlPct.toFixed(2)}%（开仓成本 ${avgCost.toFixed(precision)} → 现价 ${currentPrice.toFixed(precision)}）`,
            ...profitReasons,
            `建议剩余 50% 仓位推保本止损至 ${breakevenStopPrice.toFixed(precision)}（含手续费缓冲），实现无风险博弈`,
          ],
          actionLabel:
            holdingSide === 'SHORT' ? '预填 50% 平空锁利' : '预填 50% 止盈锁利',
          holdingContext: {
            side: holdingSide,
            quantity: holding.quantity,
            avgCostPrice: roundPrice(avgCost, precision),
            unrealizedPnlPct,
            suggestedTrimPct,
            suggestedTrimQty,
            releasedCapitalUsd,
            breakevenStopPrice,
          },
          tradeSetup: {
            direction: holdingSide === 'SHORT' ? 'BUY' : 'SELL',
            entryPrice: roundPrice(currentPrice, precision),
            stopLossPrice: breakevenStopPrice,
            targetPrice: roundPrice(
              holdingSide === 'SHORT' ? currentPrice * 0.97 : currentPrice * 1.03,
              precision
            ),
            riskRewardRatio: Number(
              (
                Math.abs(currentPrice - avgCost) /
                Math.max(1e-8, Math.abs(currentPrice - breakevenStopPrice) || currentPrice * 0.01)
              ).toFixed(2)
            ),
            entryMode: 'DIRECT',
            entryBasis: '强阻力区浮盈落袋 50% + 推保本',
            stopBasis: '保本止损保护位（含费率缓冲）',
            vpvrContext,
            acceptanceState: ict.acceptanceState,
            acceptanceNote: ict.acceptanceNote,
            sessionTag,
            orderbookTag,
          },
          addPlan,
        });
      }
    }
  }

  // Note: ADD_ZONE_READY is evaluated after directional LONG/SHORT setups below so intraday
  // scalp signals and spot/swing add-on cards do not emit conflicting levels for the same symbol.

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

  const ema200Prev = ema200Arr[Math.max(0, lastIdx - 8)];
  const htfEma200Bearish =
    ema200Now !== null &&
    currentPrice < ema200Now &&
    (ema200Prev === null || ema200Now <= ema200Prev * 1.0005);
  const htfEma200Bullish =
    ema200Now !== null &&
    currentPrice > ema200Now &&
    (ema200Prev === null || ema200Now >= ema200Prev * 0.9995);

  let shortScore = 20;
  const shortReasons: string[] = [];
  if (htfEma200Bearish) {
    shortScore += 8;
    shortReasons.push(`价格位于下行 EMA(200) (${ema200Now!.toFixed(precision)}) 下方，符合大级别空头顺势锁`);
  } else if (htfEma200Bullish) {
    shortScore -= 18;
    shortReasons.push(`⚠ 逆大势约束：价格仍在上升 EMA(200) (${ema200Now!.toFixed(precision)}) 上方，做空需严控仓位`);
  }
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
  if (isHighAcceptance) {
    shortScore -= 18;
    shortReasons.push('⚠ 高位贴 EMA9 缩量蓄力（以横代跌），未触及大级别空OB前严禁摸顶做空');
  } else if (isHighRejection && ict.acceptanceNote) {
    shortScore += 8;
    shortReasons.push(ict.acceptanceNote);
  }
  if (overlayVerdict.shortScoreDelta !== 0) {
    shortScore += overlayVerdict.shortScoreDelta;
  }
  for (const sig of overlayVerdict.signals) {
    if (
      sig.includes('轧空') ||
      sig.includes('慢逼空') ||
      sig.includes('周末低流动性预警') ||
      sig.includes('卖压极薄')
    ) {
      shortReasons.push(`⚠ ${sig}`);
    }
  }

  let longScore = 20;
  const longReasons: string[] = [];
  if (htfEma200Bullish) {
    longScore += 8;
    longReasons.push(`价格站稳上升 EMA(200) (${ema200Now!.toFixed(precision)}) 上方，大级别多头顺势`);
  } else if (htfEma200Bearish) {
    longScore -= 18;
    longReasons.push(`⚠ 逆大势警告：仍处于下行 EMA(200) (${ema200Now!.toFixed(precision)}) 下方，谨防熊市死猫跳`);
  }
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
  if (vpvrContext?.overheadLvnVacuum && vpvrContext.vacuumNote) {
    longScore += 4;
    longReasons.push(vpvrContext.vacuumNote);
  }
  if (overlayVerdict.longScoreDelta !== 0) {
    longScore += overlayVerdict.longScoreDelta;
  }
  for (const sig of overlayVerdict.signals) {
    if (
      sig.includes('轧空') ||
      sig.includes('慢逼空') ||
      sig.includes('多头过热') ||
      sig.includes('卖压极薄') ||
      sig.includes('买盘偏薄')
    ) {
      longReasons.push(sig);
    }
  }

  // US Stock / ETF Active Session (Mon-Fri 13:30-21:00 UTC): institutional flow strengthens dominant trend weight ×1.15
  if (overlayVerdict.sessionRegime === 'US_ETF_ACTIVE') {
    if (longScore > shortScore && longScore > 40) {
      longScore = Math.round(20 + (longScore - 20) * 1.15);
      longReasons.push('美股/ETF 活跃时段 (13:30–21:00 UTC)：机构真实资金放量，趋势信号权重 ×1.15');
    } else if (shortScore > longScore && shortScore > 40) {
      shortScore = Math.round(20 + (shortScore - 20) * 1.15);
      shortReasons.push('美股/ETF 活跃时段 (13:30–21:00 UTC)：机构抛压真实有效，空头趋势权重 ×1.15');
    }
  }

  let shortCandidate: RadarRotationCandidate | null = null;
  if (
    bearishTrendConfirmed &&
    !strongBullTrend &&
    !chaseShortFloorTrap &&
    !isHighAcceptance &&
    !overlayVerdict.vetoShort &&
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
      const isIntradayFastShort = timeframe === '1m' || timeframe === '5m' || timeframe === '15m';
      // Symmetric TP1 for SHORT: take 50% profit in front of nearest UNBROKEN bullish OB / FVG / swing low support
      // Filter out already-broken historical lows above currentPrice so TP1 never sits above current price!
      const shortTp1Buffer = isIntradayFastShort ? 1.0003 : 1.001;
      const shortTp1Candidates: Array<{ price: number; basis: string }> = [];
      const unbrokenSupportCeiling = Math.min(currentPrice * 0.9995, lastCandle.low * 1.001);
      const maxShortTp1 = Math.min(
        currentPrice * (isIntradayFastShort ? 0.9992 : 0.998),
        entryPrice * (isIntradayFastShort ? 0.9982 : 0.996),
        entryPrice - riskDist * 0.3
      );
      const pushShortTp1 = (raw: number | null | undefined, basis: string) => {
        if (raw === null || raw === undefined || !Number.isFinite(raw)) return;
        if (raw > unbrokenSupportCeiling) return;
        const buffered = raw * shortTp1Buffer;
        if (buffered > maxShortTp1 || buffered <= targetPrice * 1.002) return;
        shortTp1Candidates.push({ price: buffered, basis });
      };
      for (const ob of ict.activeBullishObs) {
        pushShortTp1(ob.high, '下方看涨订单块(多OB)上沿前落袋（止盈 50% 推保本）');
      }
      for (const fvg of ict.activeBullishFvgs) {
        pushShortTp1(fvg.top, '下方看涨 FVG 缺口前落袋（止盈 50% 推保本）');
      }
      if (ict.dealingRange) {
        pushShortTp1(ict.dealingRange.rangeLow, '前低 / SSL 强支撑位前落袋（止盈 50% 推保本）');
      }
      shortTp1Candidates.sort((a, b) => b.price - a.price);
      const fixedShortTp1 = Math.min(
        currentPrice * (isIntradayFastShort ? 0.9985 : 0.996),
        Math.max(targetPrice + riskDist * 0.35, entryPrice - riskDist * 1.35)
      );
      const pickedShortTp1 = shortTp1Candidates[0];
      const useStructuralShortTp1 = Boolean(pickedShortTp1 && pickedShortTp1.price >= fixedShortTp1);
      const shortTp1Price = roundPrice(
        useStructuralShortTp1 ? pickedShortTp1!.price : fixedShortTp1,
        precision
      );
      const shortTp1Basis = useStructuralShortTp1
        ? pickedShortTp1!.basis
        : '第一支撑位（止盈 50% 并推保本止损）';
      const shortTp1Rr = Number((Math.abs(entryPrice - shortTp1Price) / Math.max(1e-8, riskDist)).toFixed(2));
      const shortTp2Price = targetPrice;
      const shortTp2Basis = '波段下行目标位（剩余 50% 博取完整盈亏比）';
      const shortBlendedRr = Number((0.5 * shortTp1Rr + 0.5 * rr).toFixed(2));

      // Symmetric MTF constraint for SHORT when higher timeframe is in deep discount (<= 30%) or bullish
      let shortMtfConstraint: RadarMtfConstraint | undefined;
      let shortMtfPenalty = 0;
      if (htfSummary && (htfSummary.dealingPct <= 30 || htfSummary.bias === 'BULLISH')) {
        shortMtfPenalty = (htfSummary.dealingPct <= 22 ? 16 : htfSummary.dealingPct <= 30 ? 12 : 0)
          + (htfSummary.bias === 'BULLISH' ? 12 : 0);
        const htfAnchor = htfSummary.shortAnchor;
        const htfAnchorAboveStop = Boolean(htfAnchor && htfAnchor.price > stopLossPrice);
        const stopHuntRisk = Boolean(
          htfAnchorAboveStop &&
          htfAnchor!.price <= stopLossPrice * 1.018
        );
        const warning =
          htfSummary.dealingPct <= 30 && htfAnchorAboveStop
            ? `上级周期 ${htfSummary.timeframe} 处于折价低位 (${htfSummary.dealingPct}%)，警惕反弹扫掉 ${stopLossPrice.toFixed(precision)} 后再测 ${htfSummary.timeframe} ${htfAnchor!.shortLabel} (${htfAnchor!.price.toFixed(precision)})${stopHuntRisk ? '（经典扫止损位置）' : ''}`
            : htfSummary.dealingPct <= 30
              ? `上级周期 ${htfSummary.timeframe} 处于折价低位 (${htfSummary.dealingPct}%)，当前 ${timeframe} 做空易遭反抽洗盘，建议轻仓快进快出`
              : `上级周期 ${htfSummary.timeframe} 市场结构仍偏多，当前 ${timeframe} 短空属逆大势回调单，务必严守止损并在 TP1 推保本`;
        shortMtfConstraint = {
          higherTimeframe: htfSummary.timeframe,
          higherBias: htfSummary.bias,
          higherPremiumPct: htfSummary.dealingPct,
          anchorPrice: htfAnchor?.price,
          anchorBasis: htfAnchor?.basis,
          scorePenalty: shortMtfPenalty,
          stopHuntRisk,
          warning,
        };
      }

      const shortHeadroomPenalty = shortTp1Rr < 0.85 ? 14 : 0;
      const rawClampedShort = Math.max(48, Math.round(shortScore - shortMtfPenalty - shortHeadroomPenalty));
      const clampedScore = shortMtfConstraint || shortHeadroomPenalty > 0
        ? Math.min(htfSummary?.bias === 'BULLISH' || shortHeadroomPenalty > 0 ? 68 : 72, rawClampedShort)
        : Math.min(86, rawClampedShort);
      const finalShortReasons = [
        ...(shortMtfConstraint ? [`⚠ ${shortMtfConstraint.warning}`] : []),
        ...(shortHeadroomPenalty > 0
          ? [`⚠ 下方近支撑约束：第一支撑 TP1 仅 ${shortTp1Rr}R (< 0.85R)，建议轻仓或等反弹更高空位再介入`]
          : []),
        ...shortReasons,
      ];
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
        tp1Price: shortTp1Price,
        tp1Basis: shortTp1Basis,
        tp1Rr: shortTp1Rr,
        tp2Price: shortTp2Price,
        tp2Basis: shortTp2Basis,
        riskRewardRatio: shortBlendedRr,
        changePct: change24hPct,
        suggestedCapitalUsd: defaultCapitalUsd,
        suggestedQty: roundQty(defaultCapitalUsd / Math.max(entryPrice, 1e-8), meta.lotSize, meta.qtyPrecision),
        headline: `${symbol} 反抽遇阻短空观察（评分 ${clampedScore}）`,
        reasons: finalShortReasons.slice(0, 3),
        venueNote:
          meta.assetClass === 'CRYPTO'
            ? '仅作学习观察参考，非实盘喊单；已过滤折价区/超卖地板追空，默认 1x 并务必带上方止损'
            : '美港股/股票代币做空需确认券商融券或合约权限，请严格带止损并先用模拟盘演练',
        entryMode: shortEntryMode,
        entryBasis: shortEntryBasis,
        stopBasis,
        premiumPct: Math.round(dealingPct),
        mtfConstraint: shortMtfConstraint,
        vpvrContext,
        acceptanceState: ict.acceptanceState,
        acceptanceNote: ict.acceptanceNote,
        sessionTag,
        orderbookTag,
      };

      signals.push({
        id: `radar-short-${symbol}-${timeframe}`,
        symbol,
        symbolName: meta.name,
        timeframe,
        kind: 'SHORT_OPPORTUNITY',
        severity: clampedScore >= 78 && !shortMtfConstraint ? 'HIGH' : 'MEDIUM',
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
        summary: `非超卖/非折价区空头共振（50/50 综合盈亏比 ${shortBlendedRr}:1），${stopBasis} ${stopLossPrice.toFixed(precision)}，TP1 ${shortTp1Price.toFixed(precision)} (${shortTp1Rr}R 止盈50%推保本) / TP2 ${shortTp2Price.toFixed(precision)} (${rr}R)。仅作策略观察参考，严禁无止损重仓扛空。`,
        reasons: finalShortReasons.slice(0, 4),
        actionLabel: '预填 1x 带止损观察单',
        tradeSetup: {
          direction: 'SELL',
          entryPrice,
          stopLossPrice,
          targetPrice,
          tp1Price: shortTp1Price,
          tp1Basis: shortTp1Basis,
          tp1Rr: shortTp1Rr,
          tp2Price: shortTp2Price,
          tp2Basis: shortTp2Basis,
          riskRewardRatio: shortBlendedRr,
          entryMode: shortEntryMode,
          entryBasis: shortEntryBasis,
          stopBasis,
          premiumPct: Math.round(dealingPct),
          mtfConstraint: shortMtfConstraint,
          vpvrContext,
          acceptanceState: ict.acceptanceState,
          acceptanceNote: ict.acceptanceNote,
          sessionTag,
          orderbookTag,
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
      overboughtRsi ||
      overlayVerdict.vetoChaseLong;

    // Helper: Build ranked structural pullback limit candidates strictly below current price
    // Stepping Anchor: When price holds >= 4 bars above VPVR POC & EMA200, elevate proximal
    // fresh Bullish OB / POC / EMA200 above stale deep FVGs so strong trends don't endlessly miss fills.
    const buildLongPullbackCandidates = (): Array<{ price: number; basis: string; weight: number }> => {
      const list: Array<{ price: number; basis: string; weight: number }> = [];
      const maxPullbackEntry = currentPrice * (isIntradayFast ? 0.9985 : 0.994);
      const minPullbackEntry = currentPrice * (isIntradayFast ? 0.97 : 0.925);
      const pushPullback = (price: number | null | undefined, basis: string, weight: number) => {
        if (price === null || price === undefined || !Number.isFinite(price)) return;
        if (price >= maxPullbackEntry || price <= minPullbackEntry) return;
        list.push({ price, basis, weight });
      };

      const steppingFloor =
        steppingAnchorActive && vpvr
          ? Math.min(vpvr.pocPrice, ema200Now ?? vpvr.pocPrice) * 0.992
          : null;
      const proximalMinPrice = Math.max(
        currentPrice * (isIntradayFast ? 0.988 : 0.972),
        slowNow !== null ? slowNow * 0.996 : 0
      );

      for (const ob of ict.activeBullishObs) {
        const isProximalSteppedOb =
          steppingFloor !== null && ob.high >= steppingFloor && ob.high >= proximalMinPrice;
        pushPullback(
          ob.high,
          isProximalSteppedOb
            ? '近端新多OB上沿（站稳POC/EMA200动态上移买点）'
            : 'ICT 看涨订单块(OB)上沿回踩位',
          isProximalSteppedOb ? 106 : 95
        );
        pushPullback(ob.midpoint, 'ICT 看涨订单块(OB)中轴支撑', isProximalSteppedOb ? 98 : 91);
      }

      if (steppingAnchorActive && vpvr) {
        const pocIsProximal = vpvr.pocPrice >= proximalMinPrice;
        pushPullback(
          vpvr.pocPrice,
          pocIsProximal
            ? 'VPVR 最大筹码峰 POC 支撑（动态上移锚点）'
            : 'VPVR 最大筹码峰 POC 支撑',
          pocIsProximal ? 103 : 91
        );
        if (ema200Now !== null) {
          const ema200IsProximal = ema200Now >= proximalMinPrice;
          pushPullback(
            ema200Now,
            ema200IsProximal ? 'EMA(200) 动态上移趋势支撑' : 'EMA(200) 长期趋势支撑线',
            ema200IsProximal ? 100 : 88
          );
        }
      } else if (vpvr) {
        pushPullback(vpvr.pocPrice, 'VPVR 最大筹码峰 POC 回踩位', 91);
      }

      for (const fvg of ict.activeBullishFvgs) {
        const isStaleDeepFvg =
          steppingFloor !== null &&
          fvg.midpoint < Math.max(vpvr!.pocPrice, ema200Now ?? vpvr!.pocPrice) * 0.996;
        pushPullback(
          fvg.midpoint,
          isStaleDeepFvg ? '远端旧 FVG 缺口（深度备选支撑）' : 'ICT 看涨 FVG 失衡缺口回踩位',
          isStaleDeepFvg ? 80 : 96
        );
        pushPullback(
          fvg.top,
          isStaleDeepFvg ? '远端旧 FVG 上沿（深度备选）' : 'ICT 看涨 FVG 上沿回踩位',
          isStaleDeepFvg ? 78 : 92
        );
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
      return list.sort((a, b) => b.weight - a.weight || b.price - a.price);
    };

    // Helper: Structural Stop-Loss anchored below recent CHoCH / swing low or bullish OB low
    const lastBullStruct = [...ict.structureEvents]
      .reverse()
      .find((e) => e.direction === 'BULLISH');
    const recentSwingLows = ict.swings.filter((s) => s.kind === 'LOW').slice(-5);
    const recent18Low =
      candles.length >= 18 ? Math.min(...candles.slice(-18).map((c) => c.low)) : null;

    const computeStructuralStopForEntry = (
      refEntry: number
    ): { stopLossPrice: number; stopBasis: string; riskDist: number } => {
      const structLows: Array<{ price: number; basis: string; weight: number }> = [];
      const maxStopPrice = refEntry * (isIntradayFast ? 0.997 : 0.99);
      const minStopPrice = refEntry * (isIntradayFast ? 0.96 : 0.925);
      const stopBufferFactor = isIntradayFast ? 0.999 : 0.997;
      const pushStopLow = (rawLow: number | null | undefined, basis: string, weight: number) => {
        if (rawLow === null || rawLow === undefined || !Number.isFinite(rawLow)) return;
        const buffered = rawLow * stopBufferFactor;
        if (buffered >= maxStopPrice || buffered < minStopPrice) return;
        structLows.push({ price: buffered, basis, weight });
      };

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
      if (recent18Low !== null) {
        pushStopLow(recent18Low, '近 18 根 K 线波段低点下方防守', 80);
      }

      const pickedStop = structLows.sort((a, b) => b.weight - a.weight || b.price - a.price)[0];
      let stopLossPrice: number;
      let stopBasis: string;
      if (pickedStop) {
        stopLossPrice = roundPrice(pickedStop.price, precision);
        stopBasis = pickedStop.basis;
      } else {
        const fallbackMinDist = refEntry * (isIntradayFast ? 0.006 : 0.022);
        stopLossPrice = roundPrice(
          Math.max(minStopPrice, refEntry - Math.max(atrNow * 1.7, fallbackMinDist)),
          precision
        );
        stopBasis = 'ATR 波动率动态防守位';
      }
      const riskDist = Math.max(
        refEntry * (isIntradayFast ? 0.003 : 0.01),
        refEntry - stopLossPrice
      );
      return { stopLossPrice, stopBasis, riskDist };
    };

    const pullbackPool = buildLongPullbackCandidates();
    let entryPrice = roundPrice(currentPrice, precision);
    let entryMode: 'DIRECT' | 'PULLBACK_LIMIT' = 'DIRECT';
    let entryBasis = '折价/均衡顺势支撑位';

    if (isChasingHighLocation) {
      entryMode = 'PULLBACK_LIMIT';
      const bestPullback = pullbackPool[0];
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

    let { stopLossPrice, stopBasis, riskDist } = computeStructuralStopForEntry(entryPrice);

    // Build UNBROKEN overhead resistance pool strictly above currentPrice:
    // Any historical swing high / OB / FVG that price has ALREADY broken past is invalidated and excluded!
    const tp1FrontRun = isIntradayFast ? 0.9997 : 0.999;
    const recent24High =
      candles.length >= 12 ? Math.max(...candles.slice(-24).map((c) => c.high)) : null;

    // Only keep swing highs that have NOT been breached by subsequent bars and remain above currentPrice
    const unbrokenSwingHighs = ict.swings
      .filter((s) => s.kind === 'HIGH')
      .slice(-6)
      .filter((s) => {
        if (s.price <= currentPrice * 1.0005) return false;
        const maxAfter = candles
          .slice(s.index + 1)
          .reduce((mx, c) => Math.max(mx, c.high), 0);
        return maxAfter <= s.price * 1.0015;
      })
      .map((s) => s.price);

    interface OverheadObstacle {
      rawPrice: number;
      bufferedPrice: number;
      shortLabel: string;
      basis: string;
    }
    const unbrokenOverheadObstacles: OverheadObstacle[] = [];
    const pushUnbrokenObstacle = (
      raw: number | null | undefined,
      shortLabel: string,
      basis: string
    ) => {
      if (raw === null || raw === undefined || !Number.isFinite(raw)) return;
      // Strict unbroken filter: must sit strictly above live price (never below current price!)
      if (raw <= currentPrice * (isIntradayFast ? 1.0004 : 1.001)) return;
      const buffered = raw * tp1FrontRun;
      if (buffered <= currentPrice * 1.0001) return;
      unbrokenOverheadObstacles.push({
        rawPrice: raw,
        bufferedPrice: buffered,
        shortLabel,
        basis,
      });
    };

    for (const ob of ict.activeBearishObs) {
      pushUnbrokenObstacle(ob.low, '空OB', '上方空头订单块(空OB)下沿前落袋（止盈 50% 推保本）');
    }
    for (const fvg of ict.activeBearishFvgs) {
      pushUnbrokenObstacle(fvg.bottom, '空FVG', '上方看跌 FVG 缺口前落袋（止盈 50% 推保本）');
    }
    if (ict.dealingRange && ict.dealingRange.rangeHigh >= (recent24High ?? 0) * 0.9985) {
      pushUnbrokenObstacle(
        ict.dealingRange.rangeHigh,
        '前高/BSL阻力',
        '前高 / BSL 强压位前落袋（止盈 50% 推保本）'
      );
    }
    if (recent24High !== null) {
      pushUnbrokenObstacle(recent24High, '波段前高', '近期波段前高阻力前落袋（止盈 50% 推保本）');
    }
    for (const sh of unbrokenSwingHighs) {
      pushUnbrokenObstacle(sh, '结构高点', '近期结构高点阻力前落袋（止盈 50% 推保本）');
    }
    unbrokenOverheadObstacles.sort((a, b) => a.bufferedPrice - b.bufferedPrice);

    // HEADROOM FILTER (头顶近压拦截):
    // Even if higher-timeframe location isn't in extreme premium, NEVER emit a DIRECT market-buy
    // when an unbroken overhead 空OB / 空FVG / resistance caps first-target space to < 0.85R!
    // Automatically convert to PULLBACK_LIMIT (pulling entry back to open >= 0.85R room) and penalize score.
    let headroomBlocked = false;
    let headroomWarning: string | undefined;
    let headroomPenalty = 0;
    const nearestObstacle = unbrokenOverheadObstacles[0];

    if (entryMode === 'DIRECT' && nearestObstacle) {
      const directHeadroomR =
        (nearestObstacle.bufferedPrice - currentPrice) / Math.max(1e-8, riskDist);
      if (directHeadroomR < 0.85) {
        headroomBlocked = true;
        headroomPenalty = directHeadroomR < 0.55 ? 18 : 14;
        entryMode = 'PULLBACK_LIMIT';
        // Choose the highest-conviction pullback candidate that maximizes headroom toward >= 0.85R
        let chosenPb = pullbackPool.find((cand) => {
          const st = computeStructuralStopForEntry(cand.price);
          const pbRr = (nearestObstacle.bufferedPrice - cand.price) / Math.max(1e-8, st.riskDist);
          return pbRr >= 0.85;
        });
        if (!chosenPb) {
          chosenPb = pullbackPool[0];
        }
        if (chosenPb) {
          entryPrice = roundPrice(chosenPb.price, precision);
          entryBasis = chosenPb.basis;
        } else {
          entryPrice = roundPrice(
            Math.min(currentPrice * (isIntradayFast ? 0.992 : 0.982), fastNow ?? currentPrice * 0.985),
            precision
          );
          entryBasis = `${strategyConfig.maType}(${strategyConfig.fastPeriod}) 回踩腾挪位`;
        }
        const recomputedStop = computeStructuralStopForEntry(entryPrice);
        stopLossPrice = recomputedStop.stopLossPrice;
        stopBasis = recomputedStop.stopBasis;
        riskDist = recomputedStop.riskDist;
        headroomWarning = `头顶近压拦截：现价距上方 ${nearestObstacle.shortLabel} (${nearestObstacle.rawPrice.toFixed(precision)}) 仅 ${directHeadroomR.toFixed(2)}R (< 0.85R)，禁止现价追多；已自动切换回踩挂单 (${entryPrice.toFixed(precision)}) 腾出第一目标空间`;
      }
    }

    // SHALLOW ANCHOR DEGRADE (浅锚点 TP1 < 1.0R 降级保护):
    // Even for PULLBACK_LIMIT (e.g. stepping anchor lifted near a freshly confirmed 24H high),
    // NEVER emit a shallow entry whose first structural target (TP1) yields < 1.0R!
    // Automatically degrade to the highest deeper 2nd-tier support where TP1 >= 1.0R.
    let shallowDegradeWarning: string | undefined;
    if (nearestObstacle) {
      const currentTp1R =
        (nearestObstacle.bufferedPrice - entryPrice) / Math.max(1e-8, riskDist);
      if (currentTp1R < 1.0) {
        const deeperCandidates: Array<{ price: number; basis: string }> = [
          ...pullbackPool.filter((c) => c.price < entryPrice * 0.999),
          ...(slowNow !== null && slowNow < entryPrice * 0.999
            ? [{ price: slowNow, basis: `${strategyConfig.maType}(${strategyConfig.slowPeriod}) 次级趋势支撑` }]
            : []),
          ...(vpvr && vpvr.pocPrice < entryPrice * 0.999
            ? [{ price: vpvr.pocPrice, basis: 'VPVR 筹码峰 POC 次级支撑' }]
            : []),
          ...(ema200Now !== null && ema200Now < entryPrice * 0.999
            ? [{ price: ema200Now, basis: 'EMA(200) 长期趋势支撑' }]
            : []),
          ...(ict.dealingRange && ict.dealingRange.equilibrium < entryPrice * 0.999
            ? [{ price: ict.dealingRange.equilibrium, basis: 'ICT 50% 均衡中轴支撑' }]
            : []),
          ...addPlan.tiers
            .filter((t) => t.price < entryPrice * 0.999)
            .map((t) => ({ price: t.price, basis: t.basis })),
        ]
          .filter((c) => Number.isFinite(c.price) && c.price > 0)
          .sort((a, b) => b.price - a.price);

        const deeperQualifying = deeperCandidates.find((cand) => {
          const st = computeStructuralStopForEntry(cand.price);
          const candTp1R =
            (nearestObstacle.bufferedPrice - cand.price) / Math.max(1e-8, st.riskDist);
          return candTp1R >= 1.0;
        });

        if (deeperQualifying) {
          const prevEntry = entryPrice;
          entryMode = 'PULLBACK_LIMIT';
          entryPrice = roundPrice(deeperQualifying.price, precision);
          entryBasis = `${deeperQualifying.basis}（浅位空间不足降级）`;
          const recomputedStop = computeStructuralStopForEntry(entryPrice);
          stopLossPrice = recomputedStop.stopLossPrice;
          stopBasis = recomputedStop.stopBasis;
          riskDist = recomputedStop.riskDist;
          const newTp1R =
            (nearestObstacle.bufferedPrice - entryPrice) / Math.max(1e-8, riskDist);
          shallowDegradeWarning = `浅锚点降级：原买点 ${prevEntry.toFixed(precision)} 距上方 ${nearestObstacle.shortLabel} (${nearestObstacle.rawPrice.toFixed(precision)}) 仅 ${currentTp1R.toFixed(2)}R (< 1.0R)，已自动下移至次级支撑 ${entryPrice.toFixed(precision)}（TP1 扩至 ${newTp1R.toFixed(2)}R）`;
          headroomPenalty = Math.max(headroomPenalty, 6);
        } else {
          headroomBlocked = true;
          headroomPenalty = Math.max(headroomPenalty, 14);
          shallowDegradeWarning = `头顶空间压缩：上方 ${nearestObstacle.shortLabel} (${nearestObstacle.rawPrice.toFixed(precision)}) 限制第一目标仅 ${currentTp1R.toFixed(2)}R (< 1.0R)，建议等更深回踩或放量突破回踩确认`;
        }
      }
    }

    // Structure-Anchored TP2 (extended swing target strictly above currentPrice & entryPrice + 1.55R)
    const upperTargets: number[] = [];
    const minTp2Floor = Math.max(currentPrice * (isIntradayFast ? 1.003 : 1.008), entryPrice + riskDist * 1.55);
    const vahPrice = vpvr?.vahPrice ?? null;
    if (
      vahPrice !== null &&
      vahPrice >= minTp2Floor &&
      vahPrice <= entryPrice + riskDist * 3.4
    ) {
      upperTargets.push(vahPrice);
    }
    for (const ob of ict.activeBearishObs) {
      if (ob.low >= minTp2Floor && ob.low <= entryPrice + riskDist * 3.4) {
        upperTargets.push(ob.low);
      }
    }
    for (const fvg of ict.activeBearishFvgs) {
      if (fvg.bottom >= minTp2Floor && fvg.bottom <= entryPrice + riskDist * 3.4) {
        upperTargets.push(fvg.bottom);
      }
    }
    if (ict.dealingRange) {
      const span = Math.max(ict.dealingRange.rangeHigh - ict.dealingRange.rangeLow, riskDist);
      const rangeHighTarget = ict.dealingRange.rangeHigh;
      const fibExtTarget = ict.dealingRange.rangeHigh + span * 0.382;
      if (rangeHighTarget >= minTp2Floor) {
        upperTargets.push(rangeHighTarget);
      }
      if (fibExtTarget >= Math.max(minTp2Floor, entryPrice + riskDist * 1.8) && fibExtTarget <= entryPrice + riskDist * 3.5) {
        upperTargets.push(fibExtTarget);
      }
    }
    upperTargets.sort((a, b) => a - b);
    const chosenTarget =
      vpvrContext?.overheadLvnVacuum &&
      vahPrice !== null &&
      vahPrice >= minTp2Floor &&
      vahPrice <= entryPrice + riskDist * 3.4
        ? vahPrice
        : upperTargets[0] ?? Math.max(minTp2Floor, entryPrice + riskDist * 2.25);
    const targetPrice = roundPrice(
      Math.max(minTp2Floor, Math.min(entryPrice + riskDist * 3.3, chosenTarget)),
      precision
    );
    const rr = Number((Math.abs(targetPrice - entryPrice) / Math.max(1e-8, riskDist)).toFixed(2));

    // Compute TP1 from UNBROKEN overhead obstacles ONLY:
    // Strictly requires bufferedPrice >= currentPrice AND < targetPrice so broken historical highs
    // below currentPrice can NEVER hijack TP1 into a sub-spot 0.54R target!
    const minStructuralTp1 = Math.max(
      currentPrice * (isIntradayFast ? 1.0002 : 1.001),
      entryPrice * (isIntradayFast ? 1.0018 : 1.004),
      entryPrice + riskDist * 0.3
    );
    const tp1Candidates = unbrokenOverheadObstacles
      .filter((o) => o.bufferedPrice >= minStructuralTp1 && o.bufferedPrice < targetPrice * 0.998)
      .map((o) => ({ price: o.bufferedPrice, basis: o.basis }));

    const fixedRTarget = Math.max(
      currentPrice * (isIntradayFast ? 1.0015 : 1.004),
      Math.min(targetPrice - riskDist * 0.35, entryPrice + riskDist * 1.35)
    );
    const pickedTp1 = tp1Candidates[0];
    const useStructuralTp1 = Boolean(pickedTp1 && pickedTp1.price <= fixedRTarget);
    const tp1Price = roundPrice(
      Math.max(
        currentPrice * (isIntradayFast ? 1.0002 : 1.001),
        Math.min(targetPrice * 0.997, useStructuralTp1 ? pickedTp1!.price : fixedRTarget)
      ),
      precision
    );
    const tp1Basis = useStructuralTp1
      ? pickedTp1!.basis
      : '第一阻力位（止盈 50% 并推保本止损）';
    const tp1Rr = Number((Math.abs(tp1Price - entryPrice) / Math.max(1e-8, riskDist)).toFixed(2));
    const tp2Price = targetPrice;
    const blendedRr = Number((0.5 * tp1Rr + 0.5 * rr).toFixed(2));
    const vahMatchesTp2 =
      vahPrice !== null && Math.abs(tp2Price - vahPrice) / Math.max(tp2Price, 1e-8) <= 0.008;
    const hasConfluentBearObNearVah =
      vahPrice !== null &&
      ict.activeBearishObs.some(
        (ob) => Math.abs(ob.low - vahPrice) / Math.max(vahPrice, 1e-8) <= 0.01
      );
    const tp2Basis =
      vahMatchesTp2 && hasConfluentBearObNearVah
        ? `VAH (${roundPrice(vahPrice!, precision).toFixed(precision)}) + 空OB 重叠强压目标位`
        : vahMatchesTp2
          ? `VPVR 价值区上沿 VAH (${roundPrice(vahPrice!, precision).toFixed(precision)}) 筹码目标位`
          : '波段扩展目标位（剩余 50% 博取完整盈亏比）';

    // Limit-order TTL & breakout invalidation using bar HIGH (never emits an already-pierced invalidation level)
    const validForBars = isIntradayFast ? 12 : timeframe === '1h' ? 8 : 6;
    const highestObservedBar = Math.max(
      currentPrice,
      lastCandle.high,
      prevCandle.high,
      recent24High ?? 0,
      ict.dealingRange?.rangeHigh ?? 0
    );
    const breakoutRef = highestObservedBar * (isIntradayFast ? 1.0025 : 1.008);
    const cancelIfPriceExceeds =
      entryMode === 'PULLBACK_LIMIT' ? roundPrice(breakoutRef, precision) : undefined;
    const expiryNote =
      entryMode === 'PULLBACK_LIMIT' && cancelIfPriceExceeds !== undefined
        ? `若未成交前 K 线最高价先突破 ${cancelIfPriceExceeds.toFixed(precision)} 或超过 ${validForBars} 根 ${timeframe} K线未成交，原挂单作废（防陈旧单逆势接飞刀）`
        : undefined;

    // Consume low volumeSpikeRatio (< 0.65x) explicitly
    const isLowVolume = volumeSpikeRatio > 0 && volumeSpikeRatio < 0.65;
    const lowVolumeWarning = isLowVolume
      ? `当前量比仅 ${volumeSpikeRatio.toFixed(1)}x（缩量整理），易出现浅插针洗盘或前高遇阻回落，建议分批接单并在 TP1 (${tp1Price.toFixed(precision)}) 先落袋 50%`
      : undefined;

    // Two-tranche split limit entry when chasing high premium (>= 70%), headroom-blocked, or low-volume pullback
    let splitEntries: Array<{ tranche: 1 | 2; ratioPct: number; price: number; basis: string }> | undefined;
    if (entryMode === 'PULLBACK_LIMIT' && (dealingPct >= 70 || isLowVolume || headroomBlocked)) {
      const tier2Candidates: Array<{ price: number; basis: string; weight: number }> = [];
      const maxTier2 = entryPrice * (isIntradayFast ? 0.9985 : 0.994);
      const minTier2 = stopLossPrice * (isIntradayFast ? 1.0015 : 1.004);
      const pushTier2 = (price: number | null | undefined, basis: string, weight: number) => {
        if (price === null || price === undefined || !Number.isFinite(price)) return;
        if (price >= maxTier2 || price <= minTier2) return;
        tier2Candidates.push({ price, basis, weight });
      };
      if (vpvr) {
        pushTier2(vpvr.pocPrice, 'VPVR 最大筹码峰 POC 支撑', 95);
      }
      if (ema200Now !== null) {
        pushTier2(ema200Now, 'EMA(200) 长期趋势支撑线', 93);
      }
      if (ict.dealingRange) {
        pushTier2(ict.dealingRange.equilibrium, 'ICT 50% 均衡中轴 (EQ)', 96);
        pushTier2(ict.dealingRange.oteUpper, 'ICT OTE (0.618) 黄金回撤位', 92);
      }
      if (slowNow !== null) {
        pushTier2(slowNow, `${strategyConfig.maType}(${strategyConfig.slowPeriod}) 趋势支撑线`, 90);
      }
      for (const ob of ict.activeBullishObs) {
        pushTier2(ob.midpoint, '看涨订单块(OB)中轴深接位', 88);
      }
      for (const fvg of ict.activeBullishFvgs) {
        pushTier2(fvg.bottom, '看涨 FVG 下沿深接位', 84);
      }
      tier2Candidates.sort((a, b) => b.weight - a.weight || b.price - a.price);
      const pickedTier2 = tier2Candidates[0];
      if (pickedTier2) {
        const tier2Price = roundPrice(pickedTier2.price, precision);
        if (tier2Price < entryPrice && tier2Price > stopLossPrice) {
          // Dynamic inverse-pyramid allocation: when Tranche 1 TP1_R < 0.9R AND bid book is thin (< 0.75x),
          // shift weight from 50/50 to 25/75 so core capital concentrates at Tier 2 POC/CME/EQ confluence!
          const obRatio = overlayVerdict.orderbookImbalanceRatio ?? null;
          const useDefensiveSplit =
            tp1Rr < 0.9 && obRatio !== null && Number.isFinite(obRatio) && obRatio < 0.75;
          splitEntries = [
            { tranche: 1, ratioPct: useDefensiveSplit ? 25 : 50, price: entryPrice, basis: entryBasis },
            {
              tranche: 2,
              ratioPct: useDefensiveSplit ? 75 : 50,
              price: tier2Price,
              basis: useDefensiveSplit
                ? `${pickedTier2.basis}（买盘偏薄自动重仓下移）`
                : pickedTier2.basis,
            },
          ];
        }
      }
    }

    // Multi-Timeframe (MTF) Confluence Guardrail:
    // Prevent lower-timeframe direct longs (e.g. 5m at 48% EQ) from inflating to 80+ score
    // when the higher timeframe (e.g. 15m) is still in premium (> 70%) or structurally bearish.
    let mtfConstraint: RadarMtfConstraint | undefined;
    let mtfPenalty = 0;
    if (htfSummary && (htfSummary.dealingPct >= 70 || htfSummary.bias === 'BEARISH')) {
      mtfPenalty =
        (htfSummary.dealingPct >= 78 ? 16 : htfSummary.dealingPct >= 70 ? 12 : 0) +
        (htfSummary.bias === 'BEARISH' ? 12 : 0) +
        (isLowVolume && entryMode === 'DIRECT' ? 4 : 0);
      const htfAnchor = htfSummary.longAnchor;
      // Only warn "跌破止损向下回踩 htfAnchor" when htfAnchor strictly sits BELOW stopLossPrice (no contradictory copy!)
      const htfAnchorBelowStop = Boolean(htfAnchor && htfAnchor.price < stopLossPrice);
      const stopHuntRisk = Boolean(
        htfAnchorBelowStop &&
        htfAnchor!.price >= stopLossPrice * 0.982
      );
      const warning =
        htfSummary.dealingPct >= 70 && htfAnchorBelowStop
          ? `上级周期 ${htfSummary.timeframe} 仍处溢价高位 (${htfSummary.dealingPct}%)，警惕跌破 ${stopLossPrice.toFixed(precision)} 向下回踩 ${htfSummary.timeframe} ${htfAnchor!.shortLabel} (${htfAnchor!.price.toFixed(precision)})${stopHuntRisk ? '（经典扫止损位置）' : ''}`
          : htfSummary.dealingPct >= 70
            ? `上级周期 ${htfSummary.timeframe} 仍处溢价高位 (${htfSummary.dealingPct}%)，当前 ${timeframe} 现价追多易遭洗盘回踩，建议轻仓或等 ${htfSummary.timeframe} 回调位接单`
            : `上级周期 ${htfSummary.timeframe} 市场结构偏空，当前 ${timeframe} 仅属逆大势反弹，务必轻仓并在 TP1 (${tp1Price.toFixed(precision)}) 优先减仓推保本`;
      mtfConstraint = {
        higherTimeframe: htfSummary.timeframe,
        higherBias: htfSummary.bias,
        higherPremiumPct: htfSummary.dealingPct,
        anchorPrice: htfAnchor?.price,
        anchorBasis: htfAnchor?.basis,
        scorePenalty: mtfPenalty,
        stopHuntRisk,
        warning,
      };
    }

    // Penalize displayed conviction score when chasing high location, headroom-blocked, or constrained by HTF
    const baseLocationScore =
      entryMode === 'PULLBACK_LIMIT'
        ? Math.min(dealingPct >= 85 ? 76 : 80, Math.round(longScore - (dealingPct >= 85 ? 10 : 5)))
        : Math.min(88, Math.round(longScore));
    const mtfScoreCap =
      headroomBlocked
        ? 68
        : mtfConstraint && htfSummary?.bias === 'BEARISH'
          ? 68
          : mtfConstraint && entryMode === 'DIRECT'
            ? 72
            : mtfConstraint
              ? 74
              : 88;
    const locationAdjustedScore = Math.max(
      48,
      Math.min(mtfScoreCap, baseLocationScore - mtfPenalty - headroomPenalty)
    );

    const finalLongReasons =
      entryMode === 'PULLBACK_LIMIT'
        ? [
            ...(isHighAcceptance && ict.acceptanceNote ? [`🔥 ${ict.acceptanceNote}`] : []),
            ...(shallowDegradeWarning ? [`⚠ ${shallowDegradeWarning}`] : []),
            ...(headroomWarning ? [`⚠ ${headroomWarning}`] : []),
            ...(mtfConstraint ? [`⚠ ${mtfConstraint.warning}`] : []),
            ...(vpvrContext?.overheadLvnVacuum && vpvrContext.vacuumNote
              ? [`📈 ${vpvrContext.vacuumNote}`]
              : []),
            ...(!headroomWarning && !shallowDegradeWarning && !isHighAcceptance
              ? [`⚠ 趋势多头但位置偏高（ICT 溢价 ${Math.round(dealingPct)}%），切忌现价追高；已自动切换为回踩挂单（${entryBasis}）`]
              : []),
            `结构防守：${stopBasis}（${stopLossPrice.toFixed(precision)}） · TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R · 综合 ${blendedRr}R)`,
            ...(lowVolumeWarning ? [lowVolumeWarning] : []),
            ...longReasons,
          ]
        : [
            ...(shallowDegradeWarning ? [`⚠ ${shallowDegradeWarning}`] : []),
            ...(mtfConstraint ? [`⚠ ${mtfConstraint.warning}`] : []),
            ...(vpvrContext?.overheadLvnVacuum && vpvrContext.vacuumNote
              ? [`📈 ${vpvrContext.vacuumNote}`]
              : []),
            `结构防守：${stopBasis}（${stopLossPrice.toFixed(precision)}） · TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R · 综合 ${blendedRr}R)`,
            ...(lowVolumeWarning ? [lowVolumeWarning] : []),
            ...longReasons,
          ];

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
      tp1Price,
      tp1Basis,
      tp1Rr,
      tp2Price,
      tp2Basis,
      riskRewardRatio: blendedRr,
      changePct: change24hPct,
      suggestedCapitalUsd: defaultCapitalUsd,
      suggestedQty: roundQty(defaultCapitalUsd / Math.max(entryPrice, 1e-8), meta.lotSize, meta.qtyPrecision),
      headline:
        headroomBlocked
          ? `${symbol} 上方近压拦截 · 改挂回踩单 (${entryPrice.toFixed(precision)})`
          : entryMode === 'PULLBACK_LIMIT' && isHighAcceptance
            ? `${symbol} 高位强势蓄力（以横代跌 · 溢价 ${Math.round(dealingPct)}%）`
            : entryMode === 'PULLBACK_LIMIT'
              ? `${symbol} 强势回调挂单（溢价 ${Math.round(dealingPct)}% · 等回踩）`
              : mtfConstraint
                ? `${symbol} 短周期顺势观察（受 ${mtfConstraint.higherTimeframe} 溢价约束 · 评分 ${locationAdjustedScore}）`
                : `${symbol} 强势轮动做多观察（评分 ${locationAdjustedScore}）`,
      reasons: finalLongReasons.slice(0, 4),
      venueNote:
        headroomBlocked && headroomWarning
          ? headroomWarning
          : entryMode === 'PULLBACK_LIMIT' && isHighAcceptance
            ? `高位贴 EMA9 缩量蓄力不跌，已动态上移回踩买点至 ${entryPrice.toFixed(precision)}（${entryBasis}）；仍禁追高且未触及上方大级别空OB前严禁摸顶做空`
            : entryMode === 'PULLBACK_LIMIT'
              ? `方向偏多但现价偏高，请用限价挂单在 ${entryPrice.toFixed(precision)}（${entryBasis}）耐心等回踩，切勿市价追高`
              : mtfConstraint
                ? mtfConstraint.warning
                : `适合作为弱势标的减仓后的强势轮动切换备选，止损参考${stopBasis}`,
      entryMode,
      entryBasis,
      stopBasis,
      premiumPct: Math.round(dealingPct),
      cancelIfPriceExceeds,
      validForBars,
      expiryNote,
      splitEntries,
      lowVolumeWarning,
      mtfConstraint,
      vpvrContext,
      acceptanceState: ict.acceptanceState,
      acceptanceNote: ict.acceptanceNote,
      sessionTag,
      orderbookTag,
    };

    const pullbackDistFromSpotPct =
      currentPrice > 0 ? ((currentPrice - entryPrice) / currentPrice) * 100 : 0;
    const isFarHighAcceptance =
      entryMode === 'PULLBACK_LIMIT' && isHighAcceptance && pullbackDistFromSpotPct > 3.5;

    signals.push({
      id: `radar-long-${symbol}-${timeframe}`,
      symbol,
      symbolName: meta.name,
      timeframe,
      kind: 'LONG_OPPORTUNITY',
      severity:
        entryMode === 'PULLBACK_LIMIT' || mtfConstraint || headroomBlocked
          ? 'MEDIUM'
          : locationAdjustedScore >= 76
            ? 'HIGH'
            : 'MEDIUM',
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
        headroomBlocked
          ? `${symbol} 头顶近压拦截 · 禁止现价追多，建议等回踩挂单 ${entryPrice.toFixed(precision)}`
          : isFarHighAcceptance
            ? `${symbol} 高位强势蓄力（溢价 ${Math.round(dealingPct)}%）· 回踩位偏远 (-${pullbackDistFromSpotPct.toFixed(1)}%)，建议空仓观望`
            : entryMode === 'PULLBACK_LIMIT' && isHighAcceptance
              ? `${symbol} 高位强势蓄力（以横代跌 · 溢价 ${Math.round(dealingPct)}%）· 近端挂单 ${entryPrice.toFixed(precision)}`
              : entryMode === 'PULLBACK_LIMIT'
                ? `${symbol} 多头趋势但处溢价高位 (${Math.round(dealingPct)}%) · 建议等回踩挂单 ${entryPrice.toFixed(precision)}`
                : mtfConstraint
                  ? `${symbol} 短周期顺势观察（受 ${mtfConstraint.higherTimeframe} 约束）· 参考买点 ${entryPrice.toFixed(precision)}`
                  : `${symbol} 出现顺势做多机会 · 参考买点 ${entryPrice.toFixed(precision)}`,
      summary:
        headroomBlocked && headroomWarning
          ? `${headroomWarning}。${stopBasis} ${stopLossPrice.toFixed(precision)}，分批止盈 TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R)。`
          : isFarHighAcceptance
            ? `${ict.acceptanceNote ?? '高位强势蓄力（以横代跌）'} 当前下方结构支撑 (${entryPrice.toFixed(precision)}) 距现价超 ${pullbackDistFromSpotPct.toFixed(1)}%，不构成近端买点；建议空仓观望或仅设触价提醒，严禁高位追多或摸顶做空。`
            : entryMode === 'PULLBACK_LIMIT' && isHighAcceptance
              ? `${ict.acceptanceNote ?? '高位强势蓄力（以横代跌）'} 近端限价买点 ${entryBasis}（${entryPrice.toFixed(precision)}），${stopBasis} ${stopLossPrice.toFixed(precision)}，分批止盈 TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R) / TP2 ${tp2Price.toFixed(precision)} (${rr}R)。`
              : entryMode === 'PULLBACK_LIMIT'
                ? `趋势转多但当前处于溢价高位（不宜追高），已自动将限价买点下移至 ${entryBasis}（${entryPrice.toFixed(precision)}），${stopBasis} ${stopLossPrice.toFixed(precision)}，分批止盈 TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R · 综合 ${blendedRr}R)。`
                : `多头结构共振（50/50 综合盈亏比 ${blendedRr}:1），${stopBasis} ${stopLossPrice.toFixed(precision)}，TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R)。`,
      reasons: finalLongReasons.slice(0, 4),
      actionLabel:
        isFarHighAcceptance
          ? '空仓观望（或设回踩提醒）'
          : entryMode === 'PULLBACK_LIMIT'
            ? `预填回调限价单 (${entryPrice.toFixed(precision)})`
            : '切换并预填限价买单',
      tradeSetup: {
        direction: 'BUY',
        entryPrice,
        stopLossPrice,
        targetPrice,
        tp1Price,
        tp1Basis,
        tp1Rr,
        tp2Price,
        tp2Basis,
        riskRewardRatio: blendedRr,
        entryMode,
        entryBasis,
        stopBasis,
        premiumPct: Math.round(dealingPct),
        cancelIfPriceExceeds,
        validForBars,
        expiryNote,
        splitEntries,
        lowVolumeWarning,
        mtfConstraint,
        vpvrContext,
        acceptanceState: ict.acceptanceState,
        acceptanceNote: ict.acceptanceNote,
        sessionTag,
        orderbookTag,
      },
      addPlan,
    });
  }

  // 4) Spot / Swing Add-On Support Zone Ready (ADD_ZONE_READY)
  // Isolated from conflicting intraday directional scalps on the same symbol unless the user holds a losing position.
  const isIntradayAddTf = timeframe === '1m' || timeframe === '5m' || timeframe === '15m';
  const hasDirectionalConflict = Boolean(longCandidate || shortCandidate);
  const isHeldInLoss = Boolean(isHeld && unrealizedPnlPct !== null && unrealizedPnlPct <= -1.5);
  const inDiscountOrOversold =
    addPlan.ictZone === 'DISCOUNT' || (rsiNow !== null && rsiNow <= 40);
  const maxAddTriggerDistPct = timeframe === '1m' || timeframe === '5m' ? 1.8 : 3.2;

  if (
    distToTier1Pct <= maxAddTriggerDistPct &&
    inDiscountOrOversold &&
    lastBarMovePct > -3.5 &&
    !(isIntradayAddTf && hasDirectionalConflict && !isHeldInLoss)
  ) {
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
      headline: `${symbol} 现货/波段逼近第一补仓区 (${tier1.price.toFixed(precision)})`,
      summary: `【现货/波段左侧补仓 · 与短线合约止损独立】当前距第一支撑仅 ${distToTier1Pct.toFixed(1)}%（${tier1.basis}），若出现缩量企稳阳线可分批接回 30%，跌破 ${addPlan.invalidationPrice.toFixed(precision)} 则放弃补仓。`,
      reasons: [
        `适用场景：${isHeld ? '已有现货/波段持仓分批摊低成本' : '现货/中线左侧分批低吸（与短线合约单独立）'}`,
        `支撑依据：${tier1.basis}（${tier1.price.toFixed(precision)}） · 放弃补仓线 ${addPlan.invalidationPrice.toFixed(precision)}`,
        rsiNow !== null ? `RSI(14) 回落至 ${rsiNow.toFixed(1)}，短线抛压逐步趋缓` : '价格进入结构折价观察区',
        tier1.projectedAvgCost !== null
          ? `若在此位置补仓 30%，持仓均价预计可由 ${avgCost!.toFixed(precision)} 摊低至 ${tier1.projectedAvgCost.toFixed(precision)}`
          : '适合采用限价分批低吸策略，避免一次性满仓',
      ],
      actionLabel: '标出补仓位并预填买单',
      tradeSetup: {
        direction: 'BUY',
        entryPrice: tier1.price,
        stopLossPrice: addPlan.invalidationPrice,
        targetPrice: roundPrice(
          Math.max(currentPrice * (isIntradayAddTf ? 1.02 : 1.055), slowNow ?? currentPrice * 1.03),
          precision
        ),
        riskRewardRatio: Number(
          (
            Math.abs(
              Math.max(currentPrice * (isIntradayAddTf ? 1.02 : 1.055), slowNow ?? currentPrice * 1.03) -
                tier1.price
            ) / Math.max(1e-8, Math.abs(tier1.price - addPlan.invalidationPrice))
          ).toFixed(2)
        ),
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

  // Finalize signal annotations:
  // 1) Equity closed-session tagging (休市复盘 -> excluded from active badge count)
  // 2) Proximity Strike-Zone Heating (<= 0.35% from PULLBACK_LIMIT entry -> 🔥 临近击球区)
  // 3) Macro blackout pause warning on intraday setups
  const finalizedSignals: RadarSignalItem[] = signals
    .filter((sig) => {
      if (
        overlayVerdict.pauseShortTermLimits &&
        (sig.kind === 'LONG_OPPORTUNITY' || sig.kind === 'SHORT_OPPORTUNITY') &&
        sig.tradeSetup?.entryMode === 'PULLBACK_LIMIT'
      ) {
        // Keep visible only with explicit macro pause warning instead of silent execution
        sig.reasons = [
          `⛔ ${macroEventLabel || '宏观静默窗口'}激活：暂停短线限价挂单，规避双向插针`,
          ...sig.reasons,
        ].slice(0, 4);
        sig.actionLabel = '宏观静默暂停挂单';
        sig.severity = 'MEDIUM';
      }
      return true;
    })
    .map((sig) => {
      const targetEntry = sig.tradeSetup?.entryPrice;
      const isPullbackEntry =
        sig.tradeSetup?.entryMode === 'PULLBACK_LIMIT' || sig.kind === 'ADD_ZONE_READY';
      const strikeDistPct =
        targetEntry && currentPrice > 0
          ? Number(((Math.abs(currentPrice - targetEntry) / currentPrice) * 100).toFixed(2))
          : undefined;
      const inStrikeZone = Boolean(
        isPullbackEntry && strikeDistPct !== undefined && strikeDistPct <= 0.35 && !equitySession.closed
      );
      return {
        ...sig,
        strategyProfileId: strategyProfile?.id,
        strategyProfileName: strategyProfile?.name,
        strategySlot: strategyProfile?.slot,
        strategyMode: strategyConfig.strategyMode ?? 'MA_ICT_CONFLUENCE',
        marketClosed: equitySession.closed,
        marketSessionNote: equitySession.note,
        inStrikeZone,
        strikeDistancePct: strikeDistPct,
        severity: inStrikeZone && sig.severity === 'MEDIUM' ? 'HIGH' : sig.severity,
      };
    });

  return {
    symbol,
    signals: finalizedSignals,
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
    higherTimeframe?: Timeframe;
    higherTimeframeCandles?: Candle[];
    livePrice?: number;
    change24hPct?: number;
    derivatives?: DerivativesSentimentSnapshot | null;
    saCompositeScore?: number | null;
    latestAnchoredEvent?: AnchoredSentimentEvent | null;
    /** Optional per-symbol strategy config override (from StrategyDeploymentStore slot/override) */
    strategyConfig?: MaStrategyConfig;
    strategyProfile?: {
      id: string;
      name: string;
      slot?: 'SHORT_TERM' | 'LONG_TERM' | 'SYMBOL_OVERRIDE';
    };
  }>;
  holdings: RadarHoldingInput[];
  strategyConfig: MaStrategyConfig;
  thresholds?: RadarThresholds;
  macroBlackoutActive?: boolean;
  macroEventLabel?: string | null;
  nowSec?: number | null;
  overlayFlags?: Partial<GlobalOverlayConfig>;
}

const SEVERITY_RANK: Record<RadarSeverity, number> = {
  CRITICAL: 3,
  HIGH: 2,
  MEDIUM: 1,
};

const KIND_RANK: Record<RadarSignalItem['kind'], number> = {
  REDUCE_RISK: 6,
  PROFIT_PROTECT: 5,
  ADD_ZONE_READY: 4,
  SHORT_OPPORTUNITY: 3,
  LONG_OPPORTUNITY: 2,
  ANOMALY_MOVE: 1,
};

export function buildPortfolioRadarScan(input: PortfolioRadarScanInput): RadarScanResult {
  const {
    timeframe,
    items,
    holdings,
    strategyConfig,
    thresholds = DEFAULT_RADAR_THRESHOLDS,
    macroBlackoutActive = false,
    macroEventLabel = null,
    nowSec = null,
  } = input;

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
      higherTimeframe: item.higherTimeframe,
      higherTimeframeCandles: item.higherTimeframeCandles,
      livePrice: item.livePrice,
      change24hPct: item.change24hPct,
      holding,
      strategyConfig: item.strategyConfig ?? strategyConfig,
      strategyProfile: item.strategyProfile,
      thresholds,
      derivatives: item.derivatives ?? null,
      macroBlackoutActive,
      macroEventLabel,
      saCompositeScore: item.saCompositeScore ?? null,
      latestAnchoredEvent: item.latestAnchoredEvent ?? null,
      nowSec,
      overlayFlags: input.overlayFlags,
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
      Number(Boolean(a.marketClosed)) - Number(Boolean(b.marketClosed)) ||
      Number(Boolean(b.inStrikeZone)) - Number(Boolean(a.inStrikeZone)) ||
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
