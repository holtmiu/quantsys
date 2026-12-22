import { evaluateDerivativesAndNewsOverlay } from './derivativesOverlay.ts';
import {
  analyzeIctPriceAction,
  filterFreshIctFvgs,
  filterFreshIctOrderBlocks,
} from './ict.ts';
import {
  calculateATR,
  calculateBollingerBands,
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
  RadarAggressiveEntryTier,
  RadarBreakoutContext,
  RadarChecklistItem,
  RadarEntryMode,
  RadarHoldingInput,
  RadarMtfConstraint,
  RadarRotationCandidate,
  RadarScanResult,
  RadarSeverity,
  RadarSignalActionability,
  RadarSignalItem,
  RadarThresholds,
  RadarVpvrContext,
  StrategyMode,
  SymbolId,
  SymbolQuantTelemetry,
  TargetDerivationKind,
  Timeframe,
} from './types.ts';
import {
  buildProjectionFromRadarSignal,
  isSignalActionableForOrder,
  resolveSignalActionability,
} from './priceAlerts.ts';
import {
  RADAR_BUCKET_META,
  evaluateOpportunityQuality,
} from './opportunityLifecycle.ts';
import { buildSymbolQuantTelemetry } from './quantTelemetry.ts';
import { getActiveStrategyBenchmark } from './strategies/benchmark.ts';
import { computeVisibleVolumeProfile, type VisibleVolumeProfile } from './volumeProfile.ts';

export { buildSymbolQuantTelemetry } from './quantTelemetry.ts';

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

export const MAINSTREAM_US_RADAR_SYMBOLS: SymbolId[] = [
  'NVDA.US',
  'AAPL.US',
  'AVGO.US',
  'MSFT.US',
  'GOOGL.US',
  'AMZN.US',
  'META.US',
  'TSLA.US',
  'AMD.US',
  'TSM.US',
  'PLTR.US',
  'MU.US',
  'NFLX.US',
  'ORCL.US',
  'INTC.US',
  'QQQ.US',
  'SPY.US',
];

export const DEFAULT_RADAR_SYMBOLS: SymbolId[] = [
  'BTC/USDT',
  'ETH/USDT',
  'SOL/USDT',
  ...MAINSTREAM_US_RADAR_SYMBOLS,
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

export interface CompositeScoreBreakdown {
  techScore: number;
  backtestScore: number;
  proximityScore: number;
  highPfBonus: number;
  negativeExpectancyCapped: boolean;
}

export interface CompositeOpportunityScoreResult {
  score: number;
  negativeExpectancy: boolean;
  breakdown: CompositeScoreBreakdown;
}

/**
 * Unified fresh ICT zone selector for radarEngine (aligned with ict.ts & backtest.ts).
 * Excludes mitigated, non-departed (`hasDeparted !== true`), and already-consumed
 * (`consumedIndex < currentIndex`) OBs & FVGs in BOTH directions.
 */
export function resolveFreshIctZones(
  ict: IctAnalysisResult | undefined,
  currentIndex: number
) {
  if (!ict) {
    return {
      freshBullishObs: [] as IctAnalysisResult['activeBullishObs'],
      freshBearishObs: [] as IctAnalysisResult['activeBearishObs'],
      freshBullishFvgs: [] as IctAnalysisResult['activeBullishFvgs'],
      freshBearishFvgs: [] as IctAnalysisResult['activeBearishFvgs'],
    };
  }
  const obSource =
    ict.orderBlocks.length > 0
      ? ict.orderBlocks
      : [...ict.activeBullishObs, ...ict.activeBearishObs];
  const fvgSource =
    ict.fvgs.length > 0
      ? ict.fvgs
      : [...ict.activeBullishFvgs, ...ict.activeBearishFvgs];
  return {
    freshBullishObs: filterFreshIctOrderBlocks(obSource, currentIndex, 'BULLISH'),
    freshBearishObs: filterFreshIctOrderBlocks(obSource, currentIndex, 'BEARISH'),
    freshBullishFvgs: filterFreshIctFvgs(fvgSource, currentIndex, 'BULLISH'),
    freshBearishFvgs: filterFreshIctFvgs(fvgSource, currentIndex, 'BEARISH'),
  };
}

/**
 * Composite Opportunity Score (0-100):
 *   60% Technical Setup Confluence + 25% Historical Backtest Fitness + 15% Entry Proximity Urgency
 * Hard gates:
 *   - Negative-Expectancy Breaker (PF < 1.0, >= 3 trades): 0.6x discount & hard cap <= 50
 *   - High-PF Reward (PF > 2.0, winRate >= 35%, >= 20 trades): +10 to +15 bonus (never awarded to small samples < 20, never bypasses hardMaxCap)
 */
export function computeCompositeOpportunityScore(params: {
  techScore: number;
  benchmark?: {
    winRatePct: number;
    profitFactor: number;
    totalTrades: number;
  } | null;
  entryDistancePct?: number | null;
  baseCap?: number;
  hardMaxCap?: number;
}): CompositeOpportunityScoreResult {
  const techScore = Math.max(0, Math.min(100, Math.round(params.techScore)));
  const bench = params.benchmark;
  const hasBench = Boolean(bench && bench.totalTrades >= 3);
  const hasSufficientSample = Boolean(bench && bench.totalTrades >= 20);

  let backtestScore = 58; // Neutral fallback when sample size < 3
  let highPfBonus = 0;
  let negativeExpectancy = false;
  let mildWeakFactor = 1.0;

  if (hasBench && bench) {
    const pf = Math.max(0, Number.isFinite(bench.profitFactor) ? bench.profitFactor : 0);
    const wr = Math.max(0, Math.min(100, Number.isFinite(bench.winRatePct) ? bench.winRatePct : 0));

    const pfPts =
      pf < 1.0
        ? Math.max(0, pf * 35)
        : pf < 2.0
          ? 35 + (pf - 1.0) * 25
          : Math.min(70, 60 + (pf - 2.0) * 5);
    const wrPts = Math.min(30, Math.max(0, (wr / 70) * 30));
    backtestScore = Math.round(pfPts + wrPts);

    if (pf < 1.0) {
      negativeExpectancy = true;
    } else if (pf > 2.0 && wr >= 35 && hasSufficientSample) {
      // Only statistically meaningful samples (>= 20 trades) may receive high-PF bonus
      const rawBonus = 10 + Math.min(5, (pf - 2.0) * 2.5);
      highPfBonus = Math.round(rawBonus);
    } else if (pf < 1.2 || wr < 38) {
      mildWeakFactor = 0.9;
    }
  }

  const dist =
    params.entryDistancePct !== null &&
    params.entryDistancePct !== undefined &&
    Number.isFinite(params.entryDistancePct)
      ? Math.abs(params.entryDistancePct)
      : 1.5;

  let proximityScore: number;
  if (dist <= 0.35) {
    proximityScore = Math.round(100 - (dist / 0.35) * 5); // 95-100 (near planned zone, still requires confirmation)
  } else if (dist <= 1.0) {
    proximityScore = Math.round(92 - ((dist - 0.35) / 0.65) * 17); // 75-92
  } else if (dist <= 2.5) {
    proximityScore = Math.round(75 - ((dist - 1.0) / 1.5) * 30); // 45-75
  } else if (dist <= 5.0) {
    proximityScore = Math.round(45 - ((dist - 2.5) / 2.5) * 25); // 20-45
  } else {
    proximityScore = 15;
  }

  const weightedRaw =
    techScore * 0.6 + backtestScore * 0.25 + proximityScore * 0.15;

  let finalScore: number;
  if (negativeExpectancy) {
    // Hard Negative-Expectancy Circuit Breaker: 0.6x discount & capped strictly <= 50
    finalScore = Math.min(
      50,
      params.hardMaxCap ?? 50,
      Math.max(15, Math.round(weightedRaw * 0.6))
    );
  } else {
    const adjusted = Math.round(weightedRaw * mildWeakFactor + highPfBonus);
    // Small samples (< 20 trades) NEVER bypass baseCap or hardMaxCap
    const upperCap =
      highPfBonus > 0 && hasSufficientSample
        ? (params.hardMaxCap ?? 96)
        : Math.min(params.baseCap ?? 96, params.hardMaxCap ?? 96);
    finalScore = Math.max(30, Math.min(upperCap, adjusted));
  }

  return {
    score: finalScore,
    negativeExpectancy,
    breakdown: {
      techScore,
      backtestScore,
      proximityScore,
      highPfBonus: negativeExpectancy ? 0 : highPfBonus,
      negativeExpectancyCapped: negativeExpectancy,
    },
  };
}

export interface Tier1RrEnforcementInput {
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLossPrice: number;
  tp1Price: number;
  tp2Price: number;
  currentPrice: number;
  precision: number;
  isIntradayFast?: boolean;
  deeperCandidates?: Array<{ price: number; basis: string }>;
  minTp1Rr?: number;
  minBlendedRr?: number;
}

export interface Tier1RrEnforcementResult {
  adjusted: boolean;
  entryPrice: number;
  entryBasisOverride?: string;
  riskDist: number;
  tp1Rr: number;
  tp2Rr: number;
  blendedRr: number;
  note?: string;
}

/**
 * Tier-1 Standalone R:R Principle (第 1 档独立达标原则):
 * Ensures that even if ONLY Tier 1 fills (without Tier 2 averaging down),
 * standalone Tier-1 -> TP1 achieves >= minTp1Rr (1.15R) and 50/50 blended (TP1+TP2)
 * achieves >= minBlendedRr (1.50R). If the initial Tier-1 entry sits too shallow
 * against a wide structural stop-loss, drops the shallow level and shifts entry
 * deeper toward structural support (LONG) or resistance (SHORT).
 */
export function enforceTier1StandaloneRr(
  input: Tier1RrEnforcementInput
): Tier1RrEnforcementResult {
  const {
    direction,
    entryPrice,
    stopLossPrice,
    tp1Price,
    tp2Price,
    currentPrice,
    precision,
    isIntradayFast = false,
    deeperCandidates = [],
    minTp1Rr = 1.15,
    minBlendedRr = 1.5,
  } = input;

  const origRisk = Math.abs(entryPrice - stopLossPrice);
  const origTp1Rr = Number((Math.abs(tp1Price - entryPrice) / Math.max(1e-8, origRisk)).toFixed(2));
  const origTp2Rr = Number((Math.abs(tp2Price - entryPrice) / Math.max(1e-8, origRisk)).toFixed(2));
  const origBlendedRr = Number((0.5 * origTp1Rr + 0.5 * origTp2Rr).toFixed(2));

  if (origTp1Rr >= minTp1Rr && origBlendedRr >= minBlendedRr) {
    return {
      adjusted: false,
      entryPrice,
      riskDist: origRisk,
      tp1Rr: origTp1Rr,
      tp2Rr: origTp2Rr,
      blendedRr: origBlendedRr,
    };
  }

  const factor = Math.pow(10, Math.max(0, Math.min(8, precision)));
  const minRiskFloorRatio = isIntradayFast ? 0.0025 : 0.006;
  const midTp = 0.5 * (tp1Price + tp2Price);

  if (direction === 'LONG') {
    if (tp1Price <= stopLossPrice || entryPrice <= stopLossPrice) {
      return {
        adjusted: false,
        entryPrice,
        riskDist: origRisk,
        tp1Rr: origTp1Rr,
        tp2Rr: origTp2Rr,
        blendedRr: origBlendedRr,
      };
    }
    const maxEntryTp1 = (tp1Price + minTp1Rr * stopLossPrice) / (1 + minTp1Rr);
    const maxEntryBlended = (midTp + minBlendedRr * stopLossPrice) / (1 + minBlendedRr);
    const targetCap = Math.min(maxEntryTp1, maxEntryBlended, currentPrice);
    const minAllowedEntry = stopLossPrice * (1 + minRiskFloorRatio);

    if (targetCap >= entryPrice || minAllowedEntry >= entryPrice) {
      return {
        adjusted: false,
        entryPrice,
        riskDist: origRisk,
        tp1Rr: origTp1Rr,
        tp2Rr: origTp2Rr,
        blendedRr: origBlendedRr,
      };
    }

    const effectiveCap = Math.max(minAllowedEntry, targetCap);
    const softFloor = Math.max(
      minAllowedEntry,
      stopLossPrice + (effectiveCap - stopLossPrice) * 0.4
    );

    const qualifyingSupport = deeperCandidates
      .filter(
        (c) =>
          Number.isFinite(c.price) &&
          c.price <= effectiveCap &&
          c.price >= softFloor &&
          c.price < entryPrice * 0.999
      )
      .sort((a, b) => b.price - a.price)[0];

    const chosenRaw = qualifyingSupport ? qualifyingSupport.price : effectiveCap;
    const newEntry = Math.max(
      roundPrice(minAllowedEntry, precision),
      Math.floor(chosenRaw * factor) / factor
    );

    if (newEntry >= entryPrice || newEntry <= stopLossPrice) {
      return {
        adjusted: false,
        entryPrice,
        riskDist: origRisk,
        tp1Rr: origTp1Rr,
        tp2Rr: origTp2Rr,
        blendedRr: origBlendedRr,
      };
    }

    const newRisk = Math.max(1e-8, newEntry - stopLossPrice);
    const newTp1Rr = Number(((tp1Price - newEntry) / newRisk).toFixed(2));
    const newTp2Rr = Number(((tp2Price - newEntry) / newRisk).toFixed(2));
    const newBlendedRr = Number((0.5 * newTp1Rr + 0.5 * newTp2Rr).toFixed(2));
    const basisOverride = qualifyingSupport
      ? `${qualifyingSupport.basis}（1档独立盈亏比自动下移）`
      : '结构盈亏比校准回踩位（1档独立达标）';

    return {
      adjusted: true,
      entryPrice: newEntry,
      entryBasisOverride: basisOverride,
      riskDist: newRisk,
      tp1Rr: newTp1Rr,
      tp2Rr: newTp2Rr,
      blendedRr: newBlendedRr,
      note: `第 1 档独立盈亏比保护：原浅位 ${entryPrice.toFixed(precision)} 单独到 TP1 仅 ${origTp1Rr.toFixed(2)}R（综合 ${origBlendedRr.toFixed(2)}R），已自动丢弃并下移主买点至 ${newEntry.toFixed(precision)}（TP1 扩至 ${newTp1Rr.toFixed(2)}R · 综合 ${newBlendedRr.toFixed(2)}R）`,
    };
  }

  // SHORT mirror
  if (tp1Price >= stopLossPrice || entryPrice >= stopLossPrice) {
    return {
      adjusted: false,
      entryPrice,
      riskDist: origRisk,
      tp1Rr: origTp1Rr,
      tp2Rr: origTp2Rr,
      blendedRr: origBlendedRr,
    };
  }

  const minEntryTp1 = (tp1Price + minTp1Rr * stopLossPrice) / (1 + minTp1Rr);
  const minEntryBlended = (midTp + minBlendedRr * stopLossPrice) / (1 + minBlendedRr);
  const targetFloor = Math.max(minEntryTp1, minEntryBlended, currentPrice);
  const maxAllowedEntry = stopLossPrice * (1 - minRiskFloorRatio);

  if (targetFloor <= entryPrice || maxAllowedEntry <= entryPrice) {
    return {
      adjusted: false,
      entryPrice,
      riskDist: origRisk,
      tp1Rr: origTp1Rr,
      tp2Rr: origTp2Rr,
      blendedRr: origBlendedRr,
    };
  }

  const effectiveFloor = Math.min(maxAllowedEntry, targetFloor);
  const softCeiling = Math.min(
    maxAllowedEntry,
    stopLossPrice - (stopLossPrice - effectiveFloor) * 0.4
  );

  const qualifyingResistance = deeperCandidates
    .filter(
      (c) =>
        Number.isFinite(c.price) &&
        c.price >= effectiveFloor &&
        c.price <= softCeiling &&
        c.price > entryPrice * 1.001
    )
    .sort((a, b) => a.price - b.price)[0];

  const chosenRaw = qualifyingResistance ? qualifyingResistance.price : effectiveFloor;
  const newEntry = Math.min(
    roundPrice(maxAllowedEntry, precision),
    Math.ceil(chosenRaw * factor) / factor
  );

  if (newEntry <= entryPrice || newEntry >= stopLossPrice) {
    return {
      adjusted: false,
      entryPrice,
      riskDist: origRisk,
      tp1Rr: origTp1Rr,
      tp2Rr: origTp2Rr,
      blendedRr: origBlendedRr,
    };
  }

  const newRisk = Math.max(1e-8, stopLossPrice - newEntry);
  const newTp1Rr = Number(((newEntry - tp1Price) / newRisk).toFixed(2));
  const newTp2Rr = Number(((newEntry - tp2Price) / newRisk).toFixed(2));
  const newBlendedRr = Number((0.5 * newTp1Rr + 0.5 * newTp2Rr).toFixed(2));
  const basisOverride = qualifyingResistance
    ? `${qualifyingResistance.basis}（1档独立盈亏比自动上移）`
    : '结构盈亏比校准反抽空位（1档独立达标）';

  return {
    adjusted: true,
    entryPrice: newEntry,
    entryBasisOverride: basisOverride,
    riskDist: newRisk,
    tp1Rr: newTp1Rr,
    tp2Rr: newTp2Rr,
    blendedRr: newBlendedRr,
    note: `第 1 档独立盈亏比保护：原浅空位 ${entryPrice.toFixed(precision)} 单独到 TP1 仅 ${origTp1Rr.toFixed(2)}R（综合 ${origBlendedRr.toFixed(2)}R），已自动上移主空位至 ${newEntry.toFixed(precision)}（TP1 扩至 ${newTp1Rr.toFixed(2)}R · 综合 ${newBlendedRr.toFixed(2)}R）`,
  };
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

export interface DetectedMomentumBreakout {
  breakoutContext: RadarBreakoutContext;
  stopLossPrice: number;
  stopBasis: string;
  riskDist: number;
}

/**
 * Detects a genuine post-squeeze volume breakout (MOMENTUM_BREAKOUT) that exempts
 * the >=65% ICT premium chase lock ONLY on the first 1–2 ignition bars:
 * 1. Pre-breakout 12-bar Bollinger Band width squeeze (tight launchpad, not a 3-day climax)
 * 2. Volume ignition >= 1.6x prior 20-bar average breaking the 12-bar box high / VAH neckline
 * 3. Current price still within <= 0.8 * ATR of the broken neckline (anti-tailgate guard)
 * 4. Tight stop below ignition candle low AND >= 1.3R clean headroom to next unbroken overhead obstacle
 */
export function detectMomentumBreakoutLong(params: {
  candles: Candle[];
  currentPrice: number;
  atr: number;
  precision: number;
  isIntradayFast: boolean;
  vpvr?: VisibleVolumeProfile | null;
  nearestOverheadPrice?: number | null;
}): DetectedMomentumBreakout | null {
  const {
    candles,
    currentPrice,
    atr,
    precision,
    isIntradayFast,
    vpvr = null,
    nearestOverheadPrice = null,
  } = params;

  if (candles.length < 36 || !Number.isFinite(currentPrice) || currentPrice <= 0) {
    return null;
  }
  const safeAtr = Number.isFinite(atr) && atr > 0 ? atr : currentPrice * (isIntradayFast ? 0.005 : 0.012);
  const closes = candles.map((c) => c.close);
  const bb = calculateBollingerBands(closes, 20, 2);
  const bbwSeries: (number | null)[] = closes.map((_, idx) => {
    const u = bb.upper[idx];
    const l = bb.lower[idx];
    const m = bb.middle[idx];
    if (u === null || l === null || m === null || m <= 0) return null;
    return (u - l) / m;
  });

  const lastIdx = candles.length - 1;
  // Strictly evaluate only the first 2 bars of ignition (offset 0 = current bar, offset 1 = previous bar)
  const offsets: Array<0 | 1> = [0, 1];

  for (const offset of offsets) {
    const bIdx = lastIdx - offset;
    if (bIdx < 24) continue;

    const bar = candles[bIdx];
    const barRange = Math.max(bar.high - bar.low, 1e-8);
    const body = bar.close - bar.open;
    // Must be a clean bullish ignition candle (not a doji / upper-wick rejection)
    if (body <= 0 || body / barRange < 0.42) continue;

    // 1. Pre-breakout 12-bar consolidation box & Bollinger Squeeze check
    const preStart = bIdx - 12;
    const preBars = candles.slice(preStart, bIdx);
    const boxHigh = Math.max(...preBars.map((c) => c.high));
    const preBbws = bbwSeries
      .slice(preStart, bIdx)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const histStart = Math.max(0, bIdx - 52);
    const histBbws = bbwSeries
      .slice(histStart, bIdx)
      .filter((v): v is number => v !== null && Number.isFinite(v));

    if (preBbws.length < 6 || histBbws.length < 14) continue;

    const minPreBbw = Math.min(...preBbws);
    const avgPreBbw = preBbws.reduce((s, v) => s + v, 0) / preBbws.length;
    const sortedHist = [...histBbws].sort((a, b) => a - b);
    const medianHist = sortedHist[Math.floor(sortedHist.length * 0.5)] || avgPreBbw;
    const squeezeRatio = medianHist > 0 ? Number((minPreBbw / medianHist).toFixed(2)) : 1;
    const absTightThreshold = isIntradayFast ? 0.018 : 0.042;
    const isSqueezed =
      squeezeRatio <= 0.88 ||
      (medianHist > 0 && avgPreBbw / medianHist <= 0.92) ||
      minPreBbw <= absTightThreshold;
    if (!isSqueezed) continue;

    // Determine neckline: 12-bar box high, enriched when VAH sits right at the squeeze box top
    const vahAligned = Boolean(
      vpvr &&
        Number.isFinite(vpvr.vahPrice) &&
        vpvr.vahPrice >= boxHigh * 0.992 &&
        vpvr.vahPrice <= boxHigh * 1.002
    );
    const necklinePrice = roundPrice(
      vahAligned ? Math.max(boxHigh, vpvr!.vahPrice) : boxHigh,
      precision
    );
    const necklineBasis = vahAligned ? 'VAH + 12根蓄力箱体上沿' : '12根布林收口箱体上沿';

    // Ignition candle must close strictly above neckline, and live price must still hold above it
    if (bar.close <= necklinePrice * 1.0004 || currentPrice <= necklinePrice * 1.0002) {
      continue;
    }

    // 2. Volume ignition >= 1.6x prior 20-bar mean volume
    const volWindow = candles.slice(Math.max(0, bIdx - 20), bIdx);
    const preAvgVol =
      volWindow.reduce((sum, c) => sum + c.volume, 0) / Math.max(1, volWindow.length);
    if (preAvgVol <= 0) continue;
    const breakoutVolumeRatio = Number((bar.volume / preAvgVol).toFixed(2));
    if (breakoutVolumeRatio < 1.6) continue;

    // 3. Anti-tailgate guard: current price must remain <= 0.8 * ATR above broken neckline.
    // Note: a 12-bar tight Bollinger Squeeze also compresses Wilder ATR14; blend with the
    // ignition bar's own expansion range (0.78x) so the very first breakout candle isn't
    // rejected solely due to compressed pre-squeeze ATR, while extended moves (>0.8 ATR) still block.
    const refAtr = Math.max(safeAtr, barRange * 0.78);
    const distanceFromNecklineAtr = Number(
      ((currentPrice - necklinePrice) / Math.max(refAtr, 1e-8)).toFixed(2)
    );
    if (distanceFromNecklineAtr < 0 || distanceFromNecklineAtr > 0.8) {
      continue;
    }

    // 4. Tight stop just below the breakout ignition bar's low + >= 1.3R overhead headroom
    const stopBuffer = isIntradayFast ? 0.999 : 0.9985;
    const stopLossPrice = roundPrice(bar.low * stopBuffer, precision);
    const riskDist = currentPrice - stopLossPrice;
    if (riskDist <= currentPrice * 0.0018 || riskDist > refAtr * 2.6) {
      continue;
    }

    let headroomR = 2.5;
    if (
      nearestOverheadPrice !== null &&
      nearestOverheadPrice !== undefined &&
      Number.isFinite(nearestOverheadPrice) &&
      nearestOverheadPrice > currentPrice * 1.0004
    ) {
      headroomR = Number(((nearestOverheadPrice - currentPrice) / riskDist).toFixed(2));
      if (headroomR < 1.3) {
        continue;
      }
    }

    return {
      breakoutContext: {
        necklinePrice,
        necklineBasis,
        squeezeRatio,
        breakoutVolumeRatio,
        distanceFromNecklineAtr,
        breakoutBarIndexOffset: offset,
        headroomR,
      },
      stopLossPrice,
      stopBasis: '起爆阳线底部窄止损',
      riskDist,
    };
  }

  return null;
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
    const { freshBullishObs: addFreshBullObs, freshBullishFvgs: addFreshBullFvgs } =
      resolveFreshIctZones(ict, Math.max(0, candles.length - 1));
    for (const ob of addFreshBullObs) {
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
    for (const fvg of addFreshBullFvgs) {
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
    scope: 'SPOT_SCALING_REFERENCE',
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
  telemetry: SymbolQuantTelemetry;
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
    const telemetry = buildSymbolQuantTelemetry({
      symbol,
      timeframe,
      candles,
      higherTimeframeCandles,
      livePrice: fallbackPrice,
      change24hPct: externalChange24h,
      derivatives,
      saCompositeScore,
      latestAnchoredEvent,
      macroBlackoutActive,
      macroEventLabel,
      strategyConfig,
      nowSec,
    });
    return {
      symbol,
      signals: [],
      addPlan,
      shortCandidate: null,
      longCandidate: null,
      telemetry,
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
  const ema9Arr = calculateEMA(closes, 9);
  const ema50Arr = calculateEMA(closes, 50);
  const ema200Arr = calculateEMA(closes, 200);
  const rsiArr = calculateRSI(closes, 14);
  const atrArr = calculateATR(candles, Math.max(10, strategyConfig.atrPeriod || 14));

  const lastIdx = candles.length - 1;
  const fastNow = fastArr[lastIdx];
  const slowNow = slowArr[lastIdx];
  const fastPrev = fastArr[lastIdx - 1];
  const slowPrev = slowArr[lastIdx - 1];
  const ema9Now = ema9Arr[lastIdx];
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

  const verifiedOverheadVacuum = Boolean(
    vpvr &&
      vpvr.overheadLvnVacuum &&
      currentPrice > vpvr.pocPrice &&
      (ema9Now === null || currentPrice >= ema9Now)
  );
  const vpvrContext: RadarVpvrContext | undefined = vpvr
    ? {
        pocPrice: roundPrice(vpvr.pocPrice, precision),
        vahPrice: roundPrice(vpvr.vahPrice, precision),
        valPrice: roundPrice(vpvr.valPrice, precision),
        steppingAnchorActive,
        overheadLvnVacuum: verifiedOverheadVacuum,
        overheadDensityRatio: vpvr.overheadDensityRatio,
        vacuumNote: verifiedOverheadVacuum
          ? `已站稳最大筹码峰 POC (${roundPrice(vpvr.pocPrice, precision).toFixed(precision)})，上方筹码真空易慢涨吸向 VAH (${roundPrice(vpvr.vahPrice, precision).toFixed(precision)})`
          : undefined,
        downsideLvnVacuum: vpvr.downsideLvnVacuum,
        downsideDensityRatio: vpvr.downsideDensityRatio,
        downsideVacuumNote: vpvr.downsideLvnVacuum
          ? `⚠ 下方筹码真空（跌破 POC ${roundPrice(vpvr.pocPrice, precision).toFixed(precision)} 易加速下杀）`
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

  // Compute unbiased multi-strategy bidirectional quant sensor matrix for this symbol & timeframe
  const telemetry = buildSymbolQuantTelemetry({
    symbol,
    timeframe,
    candles,
    higherTimeframeCandles,
    livePrice: currentPrice,
    change24hPct,
    derivatives: effectiveDerivatives,
    saCompositeScore: enableSentimentAndMacroLock ? saCompositeScore : null,
    latestAnchoredEvent: enableSentimentAndMacroLock ? latestAnchoredEvent : null,
    macroBlackoutActive: enableSentimentAndMacroLock ? macroBlackoutActive : false,
    macroEventLabel: enableSentimentAndMacroLock ? macroEventLabel : null,
    strategyConfig,
    nowSec,
  });

  const {
    freshBullishObs,
    freshBearishObs,
    freshBullishFvgs,
    freshBearishFvgs,
  } = resolveFreshIctZones(ict, lastIdx);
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
    const htfFreshZones = resolveFreshIctZones(htfIct, Math.max(0, higherTimeframeCandles.length - 1));
    for (const fvg of htfFreshZones.freshBullishFvgs) {
      pushHtfLong(fvg.midpoint, 'FVG', `${htfTf} 看涨 FVG 缺口回踩位`, 96);
      pushHtfLong(fvg.top, 'FVG上沿', `${htfTf} 看涨 FVG 上沿`, 92);
    }
    for (const ob of htfFreshZones.freshBullishObs) {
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
    for (const fvg of htfFreshZones.freshBearishFvgs) {
      pushHtfShort(fvg.midpoint, '空FVG', `${htfTf} 看跌 FVG 阻力位`, 96);
    }
    for (const ob of htfFreshZones.freshBearishObs) {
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
  //    Gated by portfolio weight, historical trim cooldown, open exit orders, and dynamic target position sizing.
  if (isHeld && holding) {
    const holdingMarketValueUsd = Number(
      (
        holding.marketValueUsd && holding.marketValueUsd > 0
          ? holding.marketValueUsd
          : holding.quantity * currentPrice
      ).toFixed(2)
    );
    const accountEquityUsd =
      holding.accountEquityUsd && Number.isFinite(holding.accountEquityUsd) && holding.accountEquityUsd > 0
        ? holding.accountEquityUsd
        : null;
    const positionWeightPct =
      accountEquityUsd !== null
        ? Number(((holdingMarketValueUsd / accountEquityUsd) * 100).toFixed(1))
        : null;
    const unrealizedPnlUsd =
      avgCost !== null
        ? Number(
            (
              (holdingSide === 'SHORT' ? avgCost - currentPrice : currentPrice - avgCost) *
              holding.quantity
            ).toFixed(2)
          )
        : null;
    const equityImpactPct =
      accountEquityUsd !== null && unrealizedPnlUsd !== null
        ? Number(((unrealizedPnlUsd / accountEquityUsd) * 100).toFixed(2))
        : null;

    const openExitOrderQty = Math.max(0, Number(holding.openExitOrderQty ?? 0));
    const openExitCoverageRatio = holding.quantity > 0 ? openExitOrderQty / holding.quantity : 0;
    const alreadyCoveredByOpenExit = openExitCoverageRatio >= 0.4;

    const lastTrimTimeSec =
      holding.lastTrimTimeSec && Number.isFinite(holding.lastTrimTimeSec) && holding.lastTrimTimeSec > 0
        ? holding.lastTrimTimeSec
        : null;
    const lastTrimPrice =
      holding.lastTrimPrice && Number.isFinite(holding.lastTrimPrice) && holding.lastTrimPrice > 0
        ? holding.lastTrimPrice
        : null;
    const lastTrimQty =
      holding.lastTrimQty && Number.isFinite(holding.lastTrimQty) && holding.lastTrimQty > 0
        ? holding.lastTrimQty
        : null;
    const recentTrimCount72h = Math.max(0, Math.floor(Number(holding.recentTrimCount72h ?? 0)));
    const recentAddCount72h = Math.max(0, Math.floor(Number(holding.recentAddCount72h ?? 0)));

    const trimCooldownHours =
      timeframe === '1d' || timeframe === '1w' ? 72 : timeframe === '4h' ? 36 : 12;
    const hoursSinceLastTrim =
      lastTrimTimeSec !== null && nowSec >= lastTrimTimeSec
        ? (nowSec - lastTrimTimeSec) / 3600
        : null;
    const withinTrimCooldown =
      hoursSinceLastTrim !== null && hoursSinceLastTrim <= trimCooldownHours;

    const adverseMoveSinceLastTrimPct =
      lastTrimPrice !== null && lastTrimPrice > 0
        ? Number(
            (
              ((holdingSide === 'SHORT'
                ? currentPrice - lastTrimPrice
                : lastTrimPrice - currentPrice) /
                lastTrimPrice) *
              100
            ).toFixed(2)
          )
        : null;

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

    const isLightPosition =
      positionWeightPct !== null &&
      positionWeightPct <= 8.0 &&
      (equityImpactPct === null || Math.abs(equityImpactPct) < 0.9);

    // Gate 1: Fresh breakdown required if user ALREADY trimmed within the cooldown window
    const freshBreakdownAfterTrim =
      (adverseMoveSinceLastTrimPct !== null && adverseMoveSinceLastTrimPct >= 3.5) ||
      adverse24hPct <= -thresholds.dropAlertPct * 1.4;
    const blockedByTrimCooldown = withinTrimCooldown && !freshBreakdownAfterTrim;

    // Gate 2: Light residual positions (<8% weight & <0.9% equity loss) require stronger confirmation
    const lightPositionGatePass =
      !isLightPosition ||
      sharpAdverseBreached ||
      (withinTrimCooldown && freshBreakdownAfterTrim) ||
      (unrealizedPnlPct !== null &&
        unrealizedPnlPct <= -(thresholds.costDrawdownAlertPct + 2.5) &&
        (holdingSide === 'SHORT'
          ? maBullish || ict.bias === 'BULLISH'
          : maBearish || ict.bias === 'BEARISH'));

    const shouldEmitReduceRisk =
      (costDrawdownBreached || sharpAdverseBreached || structureAgainstHolding) &&
      !alreadyCoveredByOpenExit &&
      !blockedByTrimCooldown &&
      lightPositionGatePass;

    if (shouldEmitReduceRisk) {
      const reasons: string[] = [];
      let score = isLightPosition ? 48 : 55;
      if (unrealizedPnlPct !== null && unrealizedPnlPct < 0) {
        const pnlUsdLabel =
          unrealizedPnlUsd !== null
            ? ` / ${unrealizedPnlUsd >= 0 ? '+' : '-'}$${Math.abs(unrealizedPnlUsd).toFixed(2)}`
            : '';
        reasons.push(
          holdingSide === 'SHORT'
            ? `现价 ${currentPrice.toFixed(precision)} 已高于空单均价 ${avgCost!.toFixed(precision)}（空单浮亏 ${unrealizedPnlPct.toFixed(2)}%${pnlUsdLabel}）`
            : `现价 ${currentPrice.toFixed(precision)} 低于持仓成本 ${avgCost!.toFixed(precision)}（浮亏 ${unrealizedPnlPct.toFixed(2)}%${pnlUsdLabel}）`
        );
        score += Math.min(isLightPosition ? 15 : 25, Math.abs(unrealizedPnlPct) * (isLightPosition ? 1.8 : 2.5));
      }
      if (positionWeightPct !== null) {
        const eqImpactLabel =
          equityImpactPct !== null ? `，当前影响总权益 ${equityImpactPct.toFixed(2)}%` : '';
        reasons.push(
          `当前持仓市值 $${holdingMarketValueUsd.toLocaleString('en-US')}（占总权益 ${positionWeightPct.toFixed(1)}%${eqImpactLabel}）`
        );
        if (positionWeightPct >= 25) score += 10;
        else if (positionWeightPct >= 15) score += 5;
      }
      if (withinTrimCooldown && lastTrimPrice !== null && adverseMoveSinceLastTrimPct !== null) {
        reasons.push(
          `历史减仓复核：近 ${Math.round(hoursSinceLastTrim ?? 0)}h 曾于 ${lastTrimPrice.toFixed(precision)} 减仓${lastTrimQty ? ` ${lastTrimQty}` : ''}，但现价较上次减仓位再恶化 ${adverseMoveSinceLastTrimPct.toFixed(1)}%，触发二段减仓`
        );
      } else if (recentAddCount72h >= 2) {
        reasons.push(
          `历史加仓警示：近 72h 已逆势加仓 ${recentAddCount72h} 次且仍处浮亏，严禁继续左侧补仓摊平`
        );
        score += 6;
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

      const rawSeverity: RadarSeverity =
        (unrealizedPnlPct !== null && unrealizedPnlPct <= -7.5) ||
        adverse24hPct <= -5.5 ||
        score >= 82
          ? 'CRITICAL'
          : 'HIGH';
      // Never escalate a lightweight (<8% equity, <0.9% equity risk) position to CRITICAL panic
      const severity: RadarSeverity = isLightPosition ? 'HIGH' : rawSeverity;
      const finalScore = isLightPosition
        ? Math.min(78, Math.round(score))
        : Math.min(98, Math.round(score));

      // Portfolio-weight-aware dynamic recommended trim sizing
      let suggestedTrimPct = severity === 'CRITICAL' ? 40 : 30;
      if (positionWeightPct !== null) {
        if (positionWeightPct >= 25) {
          suggestedTrimPct = severity === 'CRITICAL' ? 45 : 35;
        } else if (positionWeightPct >= 12) {
          suggestedTrimPct = severity === 'CRITICAL' ? 35 : 30;
        } else {
          suggestedTrimPct = withinTrimCooldown ? 25 : 25;
        }
      }

      let suggestedTrimQty = roundQty(
        holding.quantity * (suggestedTrimPct / 100),
        meta.lotSize,
        meta.qtyPrecision
      );
      // Avoid tiny sub-$10 dust orders on small residual holdings
      if (suggestedTrimQty * currentPrice < 10 && holdingMarketValueUsd >= 10) {
        const minQtyFor12Usd = roundQty(12 / Math.max(currentPrice, 1e-8), meta.lotSize, meta.qtyPrecision);
        if (minQtyFor12Usd > 0 && minQtyFor12Usd < holding.quantity * 0.85) {
          suggestedTrimQty = minQtyFor12Usd;
          suggestedTrimPct = Math.round((suggestedTrimQty / holding.quantity) * 100);
        } else {
          suggestedTrimQty = holding.quantity;
          suggestedTrimPct = 100;
        }
      }
      const remainingQty = Math.max(
        0,
        Number((holding.quantity - suggestedTrimQty).toFixed(Math.max(4, meta.qtyPrecision)))
      );
      const remainingValueUsd = Number((remainingQty * currentPrice).toFixed(2));
      const targetWeightPct =
        accountEquityUsd !== null
          ? Number(((remainingValueUsd / accountEquityUsd) * 100).toFixed(1))
          : null;
      const releasedCapitalUsd = Number((suggestedTrimQty * currentPrice).toFixed(2));
      const estimatedRealizedPnlUsd =
        avgCost !== null
          ? Number(
              (
                (holdingSide === 'SHORT' ? avgCost - currentPrice : currentPrice - avgCost) *
                suggestedTrimQty
              ).toFixed(2)
            )
          : null;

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
      const hardExitPrice = roundPrice(
        holdingSide === 'SHORT'
          ? Math.max(recoveryLevel, currentPrice * 1.055)
          : Math.min(addPlan.invalidationPrice, currentPrice * 0.945),
        precision
      );

      const triggerGateSummary = withinTrimCooldown
        ? `二段风控：距上次减仓(${lastTrimPrice?.toFixed(precision)})再恶化 ${adverseMoveSinceLastTrimPct?.toFixed(1)}%`
        : positionWeightPct !== null
          ? `仓位占比 ${positionWeightPct.toFixed(1)}% · 近 ${trimCooldownHours}h 首次触发`
          : `浮亏 ${unrealizedPnlPct !== null ? `${unrealizedPnlPct.toFixed(1)}%` : '超阈值'} · 首次触发`;

      signals.push({
        id: `radar-reduce-${symbol}-${timeframe}`,
        symbol,
        symbolName: meta.name,
        timeframe,
        kind: 'REDUCE_RISK',
        actionability: 'HOLDING_MANAGEMENT',
        signalDirection: holdingSide === 'SHORT' ? 'LONG' : 'SHORT',
        severity,
        score: finalScore,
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
            ? `${symbol} 空单逆势浮亏 · 建议平空 ${suggestedTrimQty} (${suggestedTrimPct}%)`
            : `${symbol} 走弱回撤 · 建议减仓 ${suggestedTrimQty} (${suggestedTrimPct}%)，留仓 ${remainingQty}`,
        summary:
          holdingSide === 'SHORT'
            ? `平掉 ${suggestedTrimQty} (${suggestedTrimPct}%) 空单可释放约 $${releasedCapitalUsd.toLocaleString('en-US')} 保证金，保留 ${remainingQty} 份观察，待跌回 ${recoveryLevel.toFixed(precision)} 以下再评估。`
            : `建议卖出 ${suggestedTrimQty} 份 (${suggestedTrimPct}%) 释放约 $${releasedCapitalUsd.toLocaleString('en-US')} 现金，保留 ${remainingQty} 份${targetWeightPct !== null ? `（仓位占比降至 ${targetWeightPct.toFixed(1)}%）` : ''}；若有效跌破 ${hardExitPrice.toFixed(precision)} 则清仓止损。`,
        reasons,
        actionLabel:
          holdingSide === 'SHORT'
            ? `预填减仓 ${suggestedTrimPct}% 平空单`
            : `预填减仓 ${suggestedTrimPct}% 卖单`,
        holdingContext: {
          side: holdingSide,
          quantity: holding.quantity,
          avgCostPrice: avgCost !== null ? roundPrice(avgCost, precision) : null,
          marketValueUsd: holdingMarketValueUsd,
          unrealizedPnlUsd,
          unrealizedPnlPct,
          positionWeightPct,
          targetWeightPct,
          equityImpactPct,
          suggestedTrimPct,
          suggestedTrimQty,
          remainingQty,
          remainingValueUsd,
          releasedCapitalUsd,
          estimatedRealizedPnlUsd,
          recommendedTrimPrice: roundPrice(currentPrice, precision),
          hardExitPrice,
          recoveryLevel,
          lastTrimTimeSec,
          lastTrimPrice,
          lastTrimQty,
          recentTrimCount72h,
          openExitOrderQty,
          triggerGateSummary,
        },
        tradeSetup: {
          direction: holdingSide === 'SHORT' ? 'BUY' : 'SELL',
          entryPrice: roundPrice(currentPrice, precision),
          stopLossPrice: hardExitPrice,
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
        const nearBearOb = freshBearishObs.find(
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
        const nearBullOb = freshBullishObs.find(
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
          actionability: 'HOLDING_MANAGEMENT',
          signalDirection: holdingSide === 'SHORT' ? 'LONG' : 'SHORT',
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
            marketValueUsd: holdingMarketValueUsd,
            unrealizedPnlUsd,
            unrealizedPnlPct,
            positionWeightPct,
            targetWeightPct:
              accountEquityUsd !== null
                ? Number((((Math.max(0, holding.quantity - suggestedTrimQty) * currentPrice) / accountEquityUsd) * 100).toFixed(1))
                : null,
            equityImpactPct,
            suggestedTrimPct,
            suggestedTrimQty,
            remainingQty: Math.max(
              0,
              Number((holding.quantity - suggestedTrimQty).toFixed(Math.max(4, meta.qtyPrecision)))
            ),
            remainingValueUsd: Number(
              (Math.max(0, holding.quantity - suggestedTrimQty) * currentPrice).toFixed(2)
            ),
            releasedCapitalUsd,
            estimatedRealizedPnlUsd: Number(
              (
                (holdingSide === 'SHORT' ? avgCost - currentPrice : currentPrice - avgCost) *
                suggestedTrimQty
              ).toFixed(2)
            ),
            recommendedTrimPrice: roundPrice(currentPrice, precision),
            hardExitPrice: breakevenStopPrice,
            breakevenStopPrice,
            lastTrimTimeSec,
            lastTrimPrice,
            lastTrimQty,
            recentTrimCount72h,
            openExitOrderQty,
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

  const activeMode: StrategyMode = strategyConfig.strategyMode ?? 'MA_ICT_CONFLUENCE';
  const useMaScoring = activeMode !== 'ICT_PRICE_ACTION';
  const useIctScoring = activeMode !== 'MA_ONLY';
  const isSniperMode = activeMode === 'INTRADAY_ICT_SNIPER';
  const isSwingVolMode = activeMode === 'SWING_VOL_TREND';

  // Compute memoized live benchmark metrics for active strategy on current candles early
  // so composite scoring applies PF < 1.0 negative-expectancy breaker (0.6x, cap <= 50) or PF > 2.0 bonus.
  const activeBench =
    candles.length >= 40
      ? getActiveStrategyBenchmark(symbol, timeframe, candles, activeMode, strategyConfig)
      : null;
  const negativeExpectancyBench = Boolean(
    activeBench && activeBench.totalTrades >= 3 && activeBench.profitFactor < 1.0
  );
  const weakBenchmarkDiscount = Boolean(
    activeBench &&
      activeBench.totalTrades >= 3 &&
      (activeBench.winRatePct < 40 || activeBench.profitFactor < 1.2)
  );
  const benchmarkDiscountNote = negativeExpectancyBench
    ? `⛔ 回测负期望警告：该标的当前策略实测胜率 ${activeBench!.winRatePct.toFixed(0)}% / PF ${activeBench!.profitFactor.toFixed(2)} (< 1.0)，总分已按 0.6× 折算并封顶 50 分`
    : weakBenchmarkDiscount
      ? `⚠ 策略近期实测胜率 ${activeBench!.winRatePct.toFixed(0)}% / PF ${activeBench!.profitFactor.toFixed(2)} 偏低，已纳入回测适配折算`
      : activeBench &&
          activeBench.totalTrades >= 20 &&
          activeBench.profitFactor > 2.0 &&
          activeBench.winRatePct >= 35
        ? `✅ 策略历史回测高度适配（胜率 ${activeBench.winRatePct.toFixed(0)}% · PF ${activeBench.profitFactor.toFixed(2)} · ${activeBench.totalTrades}笔），已给予高 PF 奖励加分`
        : undefined;

  // Keltner Channel (EMA20 ± 1.5*ATR14) & Chandelier reference for SWING_VOL_TREND
  const keltnerMidArr = calculateEMA(closes, 20);
  const keltnerMid = keltnerMidArr[lastIdx] ?? slowNow ?? currentPrice;
  const keltnerUpper = keltnerMid + atrNow * 1.5;
  const keltnerLower = keltnerMid - atrNow * 1.5;
  const keltnerBullBreak = currentPrice > keltnerUpper && lastCandle.close > lastCandle.open;
  const keltnerBearBreak = currentPrice < keltnerLower && lastCandle.close < lastCandle.open;

  // Hard trend guards aligned to the active strategy mode
  const strongBullTrend =
    activeMode === 'ICT_PRICE_ACTION'
      ? ict.bias === 'BULLISH' && !recentBearStruct
      : activeMode === 'MA_ONLY'
        ? maBullish && aboveSlowMa
        : maBullish && aboveSlowMa && ict.bias !== 'BEARISH' && !recentBearStruct;
  const strongBearTrend =
    activeMode === 'ICT_PRICE_ACTION'
      ? ict.bias === 'BEARISH' && !recentBullStruct
      : activeMode === 'MA_ONLY'
        ? maBearish && belowSlowMa
        : maBearish && belowSlowMa && ict.bias !== 'BULLISH' && !recentBullStruct;

  const bearishTrendConfirmed =
    activeMode === 'ICT_PRICE_ACTION'
      ? ict.bias === 'BEARISH' || Boolean(recentBearStruct) || Boolean(recentBslSweep)
      : activeMode === 'MA_ONLY'
        ? (maBearish && belowSlowMa) || freshDeathCross
        : isSwingVolMode
          ? (maBearish && belowSlowMa) || keltnerBearBreak
          : (maBearish && belowSlowMa) ||
            freshDeathCross ||
            (ict.bias === 'BEARISH' && !maBullish) ||
            (Boolean(recentBearStruct) && belowFastMa && !aboveSlowMa);

  const bullishTrendConfirmed =
    activeMode === 'ICT_PRICE_ACTION'
      ? ict.bias === 'BULLISH' || Boolean(recentBullStruct) || Boolean(recentSslSweep)
      : activeMode === 'MA_ONLY'
        ? (maBullish && aboveSlowMa) || freshGoldenCross
        : isSwingVolMode
          ? (maBullish && aboveSlowMa) || keltnerBullBreak
          : (maBullish && aboveSlowMa) ||
            freshGoldenCross ||
            (ict.bias === 'BULLISH' && !maBearish) ||
            (Boolean(recentBullStruct) && aboveFastMa && !belowSlowMa);

  // Check if price has rebounded back near EMA / resistance band (high-R:R pullback short zone)
  const nearMaResistance =
    useMaScoring &&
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
  if (useMaScoring) {
    if (htfEma200Bearish) {
      shortScore += isSniperMode ? 14 : 8;
      shortReasons.push(`价格位于下行 EMA(200) (${ema200Now!.toFixed(precision)}) 下方，符合大级别空头顺势锁`);
    } else if (htfEma200Bullish) {
      shortScore -= isSniperMode ? 28 : 18;
      shortReasons.push(`⚠ 逆大势约束：价格仍在上升 EMA(200) (${ema200Now!.toFixed(precision)}) 上方，做空需严控仓位`);
    }
    if (maBearish) {
      shortScore += activeMode === 'MA_ONLY' ? 28 : 18;
      shortReasons.push(`${strategyConfig.maType}(${strategyConfig.fastPeriod}/${strategyConfig.slowPeriod}) 空头排列压制`);
    } else if (maBullish && aboveSlowMa) {
      shortScore -= 24;
    }
    if (freshDeathCross) {
      shortScore += activeMode === 'MA_ONLY' ? 22 : 14;
      shortReasons.push('均线刚刚触发死叉，短线动能转弱');
    }
    if (belowSlowMa) {
      shortScore += activeMode === 'MA_ONLY' ? 12 : 8;
    }
    if (nearMaResistance) {
      shortScore += 10;
      shortReasons.push('价格反抽贴近均线阻力带，止损距离窄、避免低位地板追空');
    }
    if (isSwingVolMode && keltnerBearBreak) {
      shortScore += 18;
      shortReasons.push(`跌破肯特纳下轨 (${keltnerLower.toFixed(precision)})，触发波动率空头趋势加速`);
    }
  }
  if (useIctScoring) {
    if (ict.bias === 'BEARISH') {
      shortScore += activeMode === 'ICT_PRICE_ACTION' ? 26 : 14;
      shortReasons.push('ICT 结构偏向空头，反弹承压明显');
    }
    if (recentBearStruct) {
      shortScore += activeMode === 'ICT_PRICE_ACTION' ? 18 : 10;
      shortReasons.push(`近期触发看跌 ${latestStruct!.type} 结构跌破`);
    }
    if (recentBslSweep && !strongBullTrend) {
      shortScore += activeMode === 'ICT_PRICE_ACTION' || isSniperMode ? 16 : 10;
      shortReasons.push('上方买方流动性(BSL)被扫荡后走弱，出现假突破回落信号');
    }
    if (ict.dealingRange && dealingPct >= 48 && !strongBullTrend) {
      shortScore += activeMode === 'ICT_PRICE_ACTION' ? 14 : 10;
      shortReasons.push(`价格位于区间均衡/溢价区 (${dealingPct.toFixed(0)}%)，拒绝折价区盲目追空`);
    }
    if (activeMode === 'ICT_PRICE_ACTION' && (freshBearishObs.length > 0 || freshBearishFvgs.length > 0)) {
      shortScore += 10;
      shortReasons.push(`上方存在 ${freshBearishObs.length} 个未消耗新鲜空OB / ${freshBearishFvgs.length} 个空FVG 供给区`);
    }
  }
  if (rsiNow !== null && rsiNow >= 46 && rsiNow <= 68 && (maBearish || activeMode === 'ICT_PRICE_ACTION')) {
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
  if (useIctScoring) {
    if (isHighAcceptance) {
      shortScore -= 18;
      shortReasons.push('⚠ 高位缩量蓄力（以横代跌），未触及大级别空OB前严禁摸顶做空');
    } else if (isHighRejection && ict.acceptanceNote) {
      shortScore += 8;
      shortReasons.push(ict.acceptanceNote);
    }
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
  if (useMaScoring) {
    if (htfEma200Bullish) {
      longScore += isSniperMode ? 14 : 8;
      longReasons.push(`价格站稳上升 EMA(200) (${ema200Now!.toFixed(precision)}) 上方，大级别多头顺势`);
    } else if (htfEma200Bearish) {
      longScore -= isSniperMode ? 28 : 18;
      longReasons.push(`⚠ 逆大势警告：仍处于下行 EMA(200) (${ema200Now!.toFixed(precision)}) 下方，谨防熊市死猫跳`);
    }
    if (maBullish) {
      longScore += activeMode === 'MA_ONLY' ? 28 : 20;
      longReasons.push(`${strategyConfig.maType}(${strategyConfig.fastPeriod}/${strategyConfig.slowPeriod}) 多头排列顺势`);
    } else if (maBearish && belowSlowMa) {
      longScore -= 20;
    }
    if (freshGoldenCross) {
      longScore += activeMode === 'MA_ONLY' ? 22 : 14;
      longReasons.push('均线刚刚触发金叉，多头动能启动');
    }
    if (aboveSlowMa) {
      longScore += activeMode === 'MA_ONLY' ? 14 : 10;
    }
    if (maBullish && aboveFastMa) {
      longScore += 6;
    }
    if (maBullish && change24hPct >= 2.5 && !chaseLongTopTrap) {
      longScore += 8;
      longReasons.push(`24H 持续走强 (+${change24hPct.toFixed(2)}%) 且价格稳居均线上方`);
    }
    if (isSwingVolMode && keltnerBullBreak) {
      longScore += 18;
      longReasons.push(`突破肯特纳上轨 (${keltnerUpper.toFixed(precision)})，触发波动率多头趋势启动（吊灯止盈跟踪）`);
    }
  }
  if (useIctScoring) {
    if (ict.bias === 'BULLISH') {
      longScore += activeMode === 'ICT_PRICE_ACTION' ? 26 : 14;
      longReasons.push('ICT 市场结构看涨，回踩承接力强');
    }
    if (recentBullStruct) {
      longScore += activeMode === 'ICT_PRICE_ACTION' ? 18 : 12;
      longReasons.push(`近期触发看涨 ${latestStruct!.type} 结构突破`);
    }
    if (recentSslSweep && !strongBearTrend) {
      longScore += activeMode === 'ICT_PRICE_ACTION' || isSniperMode ? 16 : 10;
      longReasons.push('下方卖方流动性(SSL)扫荡收回，疑似主力洗盘企稳');
    }
    if (ict.dealingRange?.zone === 'DISCOUNT' && !strongBearTrend) {
      longScore += activeMode === 'ICT_PRICE_ACTION' ? 14 : 8;
      longReasons.push(`价格位于 ICT 折价区 (${ict.dealingRange.currentPricePct.toFixed(0)}%)，低吸盈亏比佳`);
    }
    if (activeMode === 'ICT_PRICE_ACTION' && (freshBullishObs.length > 0 || freshBullishFvgs.length > 0)) {
      longScore += 10;
      longReasons.push(`下方存在 ${freshBullishObs.length} 个未消耗新鲜多OB / ${freshBullishFvgs.length} 个多FVG 需求支撑区`);
    }
  }
  if (rsiNow !== null && rsiNow <= 38 && !strongBearTrend) {
    longScore += 8;
    longReasons.push(`RSI(14)=${rsiNow.toFixed(1)} 进入超卖修复区`);
  } else if (rsiNow !== null && rsiNow >= 55 && rsiNow <= 72 && (maBullish || activeMode === 'ICT_PRICE_ACTION') && lastBarMovePct > 0.3) {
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
  if (vpvrContext?.downsideLvnVacuum && vpvrContext.downsideVacuumNote) {
    longScore -= 4;
    longReasons.push(vpvrContext.downsideVacuumNote);
  }
  // EMA200 Rejection Decay (applies to ALL strategy modes including ICT_PRICE_ACTION):
  // If any of the last 8 candles tagged a declining EMA200 and price has now slipped below BOTH EMA9 and slow MA,
  // apply a -15 long score penalty to reflect active overhead resistance rejection.
  const recent8TaggedDecliningEma200 =
    ema200Now !== null &&
    ema200Prev !== null &&
    ema200Now < ema200Prev &&
    currentPrice < ema200Now &&
    candles.slice(-8).some((c) => c.high >= ema200Now * 0.996);
  const ema200RejectionActive = Boolean(
    recent8TaggedDecliningEma200 &&
      ema9Now !== null &&
      slowNow !== null &&
      currentPrice < ema9Now &&
      currentPrice < slowNow
  );
  if (ema200RejectionActive) {
    longScore -= 15;
    longReasons.push(
      `⚠ EMA200 承压回落：近 8 根 K 线触及下行 EMA200 (${ema200Now!.toFixed(precision)}) 受阻，且现价已跌破 EMA9 (${ema9Now!.toFixed(precision)}) 与慢线 (${slowNow!.toFixed(precision)})（评分 -15）`
    );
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

  // Symmetric evaluation: never artificially veto/delete bearish observation due to assetClass, !isHeld,
  // discount-zone floor location, or negative funding. Instead, convert low-location / squeeze-risk shorts
  // into rebound PULLBACK_LIMIT observations above currentPrice with objective risk tags (matching longCandidate).
  const sniperShortAllowed = !isSniperMode || !htfEma200Bullish;
  const sniperLongAllowed = !isSniperMode || !htfEma200Bearish;

  let shortCandidate: RadarRotationCandidate | null = null;
  if (
    bearishTrendConfirmed &&
    !strongBullTrend &&
    !isHighAcceptance &&
    shortScore >= 58 &&
    shortScore >= longScore + 8
  ) {
    const isIntradayFastShortEarly = timeframe === '1m' || timeframe === '5m' || timeframe === '15m';
    const forceReboundShortPullback =
      chaseShortFloorTrap || overlayVerdict.vetoShort || !sniperShortAllowed;
    const nearestBearOb = freshBearishObs
      .filter((ob) => ob.low >= currentPrice * 0.995 && ob.low <= currentPrice * 1.04)
      .sort((a, b) => a.low - b.low)[0];
    const reboundAnchorPool = [
      nearestBearOb?.low,
      fastNow !== null && fastNow > currentPrice * 1.002 ? fastNow : null,
      slowNow !== null && slowNow > currentPrice * 1.003 ? slowNow : null,
      vpvr && vpvr.pocPrice > currentPrice * 1.003 ? vpvr.pocPrice : null,
    ].filter((px): px is number => px !== null && px !== undefined && Number.isFinite(px) && px <= currentPrice * 1.045);
    reboundAnchorPool.sort((a, b) => a - b);
    const minReboundShortPx = currentPrice * (isIntradayFastShortEarly ? 1.0035 : 1.0075);
    // Never place short entry below current price (no chasing lower); when in discount/squeeze risk, force rebound limit above spot
    let entryPrice = roundPrice(
      forceReboundShortPullback
        ? Math.max(minReboundShortPx, reboundAnchorPool[0] ?? minReboundShortPx)
        : nearestBearOb
          ? Math.max(currentPrice, Math.min(currentPrice * 1.01, nearestBearOb.low))
          : currentPrice,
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
    let riskDist = Math.max(entryPrice * 0.012, stopLossPrice - entryPrice);
    // Anchor SHORT TP2 strictly to actual downside support / liquidity structure first;
    // only fall back to ATR volatility projection when no unbroken structure sits in range.
    const realisticFloor = Math.max(entryPrice * 0.94, (ict.dealingRange?.rangeLow ?? entryPrice * 0.94) * 0.998);
    const shortStructuralTargets: Array<{ price: number; basis: string }> = [];
    const pushShortTp2Struct = (raw: number | null | undefined, basis: string) => {
      if (raw === null || raw === undefined || !Number.isFinite(raw)) return;
      if (raw >= entryPrice * 0.988 || raw < entryPrice * 0.92) return;
      shortStructuralTargets.push({ price: raw, basis });
    };
    if (ict.dealingRange) {
      pushShortTp2Struct(ict.dealingRange.rangeLow, '前低 / SSL 下方流动性结构目标');
    }
    if (vpvr) {
      pushShortTp2Struct(vpvr.valPrice, `VPVR 价值区下沿 VAL (${roundPrice(vpvr.valPrice, precision).toFixed(precision)}) 筹码目标`);
      pushShortTp2Struct(vpvr.pocPrice, `VPVR 最大筹码峰 POC (${roundPrice(vpvr.pocPrice, precision).toFixed(precision)}) 结构目标`);
    }
    for (const ob of freshBullishObs) {
      pushShortTp2Struct(ob.high, '下方看涨订单块(多OB)结构目标');
    }
    for (const fvg of freshBullishFvgs) {
      pushShortTp2Struct(fvg.bottom, '下方看涨 FVG 缺口下沿结构目标');
    }
    if (ema200Now !== null && ema200Now < entryPrice * 0.985) {
      pushShortTp2Struct(ema200Now, 'EMA(200) 长期趋势支撑目标');
    }
    for (const sw of ict.swings.filter((s) => s.kind === 'LOW' && s.price < entryPrice * 0.985).slice(-4)) {
      pushShortTp2Struct(sw.price, '近期结构摆动低点流动性目标');
    }
    // Prefer structural target delivering >= 1.25R if available, else deepest realistic structure
    const qualifyingShortStructTp2 = shortStructuralTargets
      .filter((t) => (entryPrice - t.price) / Math.max(1e-8, riskDist) >= 1.25)
      .sort((a, b) => b.price - a.price)[0];
    const deepestShortStructTp2 = shortStructuralTargets.sort((a, b) => a.price - b.price)[0];
    const pickedShortTp2Struct = qualifyingShortStructTp2 ?? deepestShortStructTp2 ?? null;
    const atrShortTp2 = Math.max(realisticFloor, entryPrice - Math.max(atrNow * 2.4, entryPrice * 0.02));
    const useStructuralShortTp2 = Boolean(pickedShortTp2Struct);
    const rawTarget = useStructuralShortTp2
      ? Math.max(realisticFloor, pickedShortTp2Struct!.price)
      : atrShortTp2;
    const targetPrice = roundPrice(Math.min(entryPrice * 0.982, rawTarget), precision);
    const shortTp2Source: TargetDerivationKind = useStructuralShortTp2
      ? 'MARKET_STRUCTURE'
      : 'ATR_VOLATILITY';
    const shortTp2Basis = useStructuralShortTp2
      ? `${pickedShortTp2Struct!.basis}（市场结构目标 · 剩余 50%）`
      : `ATR 波动率扩展下行目标（数学波动参考 · 无近端下方结构锚）`;
    let rr = Number((Math.abs(entryPrice - targetPrice) / Math.max(1e-8, riskDist)).toFixed(2));

    // Only emit short setup if nearest realistic support/volatility horizon delivers >= 1.25:1 R:R
    if (rr >= 1.25) {
      const isIntradayFastShort = timeframe === '1m' || timeframe === '5m' || timeframe === '15m';
      // Symmetric TP1 for SHORT: take 50% profit in front of nearest UNBROKEN bullish OB / FVG / VPVR / swing low support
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
      for (const ob of freshBullishObs) {
        pushShortTp1(ob.high, '下方看涨订单块(多OB)上沿前落袋（市场结构 · 止盈 50% 推保本）');
      }
      for (const fvg of freshBullishFvgs) {
        pushShortTp1(fvg.top, '下方看涨 FVG 缺口前落袋（市场结构 · 止盈 50% 推保本）');
      }
      if (vpvr) {
        pushShortTp1(vpvr.pocPrice, 'VPVR 筹码峰 POC 前落袋（市场结构 · 止盈 50% 推保本）');
        pushShortTp1(vpvr.valPrice, 'VPVR 价值区下沿 VAL 前落袋（市场结构 · 止盈 50% 推保本）');
      }
      if (ict.dealingRange) {
        pushShortTp1(ict.dealingRange.rangeLow, '前低 / SSL 强支撑位前落袋（市场结构 · 止盈 50% 推保本）');
      }
      shortTp1Candidates.sort((a, b) => b.price - a.price);
      const atrShortTp1 = Math.min(
        maxShortTp1,
        Math.max(
          targetPrice + Math.max(atrNow * 0.35, riskDist * 0.25),
          entryPrice - Math.max(atrNow * 1.5, Math.abs(entryPrice - targetPrice) * 0.58)
        )
      );
      const pickedShortTp1 = shortTp1Candidates[0];
      const useStructuralShortTp1 = Boolean(pickedShortTp1);
      const shortTp1Price = roundPrice(
        useStructuralShortTp1 ? pickedShortTp1!.price : atrShortTp1,
        precision
      );
      const shortTp1Source: TargetDerivationKind = useStructuralShortTp1
        ? 'MARKET_STRUCTURE'
        : 'ATR_VOLATILITY';
      const shortTp1Basis = useStructuralShortTp1
        ? pickedShortTp1!.basis
        : 'ATR 波动率推演第一减仓位（数学波动参考 · 非结构支撑位）';
      let shortTp1Rr = Number((Math.abs(entryPrice - shortTp1Price) / Math.max(1e-8, riskDist)).toFixed(2));
      const shortTp2Price = targetPrice;
      let shortBlendedRr = Number((0.5 * shortTp1Rr + 0.5 * rr).toFixed(2));

      // Enforce Tier-1 Standalone R:R Principle for SHORT (tp1Rr >= 1.15 & blended >= 1.50)
      let shortTier1BasisOverride: string | undefined;
      let shortTier1Note: string | undefined;
      if (shortTp1Rr < 1.15 || shortBlendedRr < 1.5) {
        const higherShortCandidates: Array<{ price: number; basis: string }> = [
          ...freshBearishObs.map((ob) => ({ price: ob.midpoint, basis: '看跌订单块(OB)中轴反抽空位' })),
          ...freshBearishFvgs.map((fvg) => ({ price: fvg.top, basis: '看跌 FVG 上沿反抽空位' })),
          ...(vpvr ? [{ price: vpvr.pocPrice, basis: 'VPVR 筹码峰 POC 阻力位' }, { price: vpvr.vahPrice, basis: 'VPVR 价值区上沿 VAH 阻力位' }] : []),
          ...(slowNow !== null ? [{ price: slowNow, basis: `${strategyConfig.maType}(${strategyConfig.slowPeriod}) 均线阻力位` }] : []),
          ...(ema200Now !== null ? [{ price: ema200Now, basis: 'EMA(200) 长期趋势阻力位' }] : []),
        ];
        const enforcedShort = enforceTier1StandaloneRr({
          direction: 'SHORT',
          entryPrice,
          stopLossPrice,
          tp1Price: shortTp1Price,
          tp2Price: shortTp2Price,
          currentPrice,
          precision,
          isIntradayFast: isIntradayFastShort,
          deeperCandidates: higherShortCandidates,
          minTp1Rr: 1.15,
          minBlendedRr: 1.5,
        });
        if (enforcedShort.adjusted) {
          entryPrice = enforcedShort.entryPrice;
          riskDist = enforcedShort.riskDist;
          shortTp1Rr = enforcedShort.tp1Rr;
          rr = enforcedShort.tp2Rr;
          shortBlendedRr = enforcedShort.blendedRr;
          shortTier1BasisOverride = enforcedShort.entryBasisOverride;
          shortTier1Note = enforcedShort.note;
        }
      }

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
      const rawClampedShort = Math.max(40, Math.round(shortScore - shortMtfPenalty - shortHeadroomPenalty));
      const shortCap = shortMtfConstraint || shortHeadroomPenalty > 0
        ? (htfSummary?.bias === 'BULLISH' || shortHeadroomPenalty > 0 ? 68 : 72)
        : 86;
      const shortEntryMode: 'DIRECT' | 'PULLBACK_LIMIT' =
        entryPrice > currentPrice * 1.002 ? 'PULLBACK_LIMIT' : 'DIRECT';
      const shortEntryDistPct =
        shortEntryMode === 'DIRECT' || currentPrice <= 0
          ? 0
          : (Math.abs(entryPrice - currentPrice) / currentPrice) * 100;
      const shortStopHuntRisk = Boolean(shortMtfConstraint?.stopHuntRisk);
      const shortComposite = computeCompositeOpportunityScore({
        techScore: Math.min(shortCap, rawClampedShort),
        benchmark: activeBench,
        entryDistancePct: shortEntryDistPct,
        baseCap: shortCap,
        hardMaxCap: shortStopHuntRisk ? 62 : shortHeadroomPenalty > 0 ? 68 : undefined,
      });
      const clampedScore = shortComposite.score;
      const finalShortReasons = [
        ...(shortStopHuntRisk
          ? ['⛔ 扫损风险拦截：上方存在经典扫止损流动性位，当前仅观察，须等扫损后重新收复确认再重新评估']
          : []),
        ...(overlayVerdict.vetoShort
          ? ['⚠ 衍生品轧空特征：当前负资金费率/空头拥挤，严禁市价追空，仅保留上方阻力反抽限价观察参考']
          : []),
        ...(!sniperShortAllowed
          ? [`⚠ 逆 EMA200 大趋势参考：现价仍在长期均线 (${ema200Now?.toFixed(precision) ?? '—'}) 上方，仅作反抽阻力位客观参考`]
          : []),
        ...(chaseShortFloorTrap
          ? ['⚠ 折价/超卖位置保护：现价偏低禁止地板追空，已切换为反抽阻力限价观察位']
          : []),
        ...(shortMtfConstraint ? [`⚠ ${shortMtfConstraint.warning}`] : []),
        ...(shortTier1Note ? [shortTier1Note] : []),
        ...(benchmarkDiscountNote ? [benchmarkDiscountNote] : []),
        ...(shortHeadroomPenalty > 0
          ? [`⚠ 下方近支撑约束：第一支撑 TP1 仅 ${shortTp1Rr}R (< 0.85R)，建议轻仓或等反弹更高空位再介入`]
          : []),
        ...shortReasons,
      ];
      const defaultCapitalUsd = 1000;
      const shortEntryBasis =
        shortTier1BasisOverride ??
        (nearestBearOb
          ? '看跌订单块(OB)反抽阻力位'
          : forceReboundShortPullback
            ? '反抽均线/筹码阻力限价观察位'
            : '均线阻力承压观察位');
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
        tp1Source: shortTp1Source,
        tp1Rr: shortTp1Rr,
        tp2Price: shortTp2Price,
        tp2Basis: shortTp2Basis,
        tp2Source: shortTp2Source,
        riskRewardRatio: shortBlendedRr,
        changePct: change24hPct,
        suggestedCapitalUsd: defaultCapitalUsd,
        suggestedQty: roundQty(defaultCapitalUsd / Math.max(entryPrice, 1e-8), meta.lotSize, meta.qtyPrecision),
        headline: `${symbol} 反抽遇阻短空传感器参考（参考强度 ${clampedScore}）`,
        reasons: finalShortReasons.slice(0, 3),
        venueNote:
          '量化空头传感器客观参考（交由 AI 决策官结合宏观/财报/持仓权衡），任何空单务必携带上方结构止损',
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
        actionability:
          overlayVerdict.pauseShortTermLimits || shortStopHuntRisk
            ? 'WATCH_ONLY'
            : 'ACTIONABLE',
        signalDirection: 'SHORT',
        severity:
          shortComposite.negativeExpectancy || shortStopHuntRisk
            ? 'MEDIUM'
            : clampedScore >= 78 && !shortMtfConstraint
              ? 'HIGH'
              : 'MEDIUM',
        score: clampedScore,
        negativeExpectancy: shortComposite.negativeExpectancy,
        scoreBreakdown: shortComposite.breakdown,
        timestamp: nowSec,
        currentPrice: roundPrice(currentPrice, precision),
        precision,
        currency: meta.currency,
        change24hPct,
        recentMovePct,
        volumeSpikeRatio,
        rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
        headline: `${symbol} 反抽阻力区短空观察 · 参考位 ${entryPrice.toFixed(precision)}`,
        summary: `非超卖/非折价区空头共振（50/50 综合盈亏比 ${shortBlendedRr}:1），${stopBasis} ${stopLossPrice.toFixed(precision)}，TP1 ${shortTp1Price.toFixed(precision)} (${shortTp1Rr}R · ${shortTp1Source === 'MARKET_STRUCTURE' ? '结构位' : 'ATR推演'}) / TP2 ${shortTp2Price.toFixed(precision)} (${rr}R · ${shortTp2Source === 'MARKET_STRUCTURE' ? '结构位' : 'ATR推演'})。仅作策略观察参考，严禁无止损重仓扛空。`,
        reasons: finalShortReasons.slice(0, 4),
        actionLabel: shortStopHuntRisk
          ? '扫损风险 · 仅观察等收复确认'
          : '预填 1x 带止损观察单',
        tradeSetup: {
          direction: 'SELL',
          entryPrice,
          stopLossPrice,
          targetPrice,
          tp1Price: shortTp1Price,
          tp1Basis: shortTp1Basis,
          tp1Source: shortTp1Source,
          tp1Rr: shortTp1Rr,
          tp2Price: shortTp2Price,
          tp2Basis: shortTp2Basis,
          tp2Source: shortTp2Source,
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
      });
    }
  }

  const hasReduceRisk = signals.some((s) => s.kind === 'REDUCE_RISK');
  const isIntradayFast = timeframe === '1m' || timeframe === '5m' || timeframe === '15m';

  // Pre-compute nearest unbroken overhead resistance strictly above currentPrice so MOMENTUM_BREAKOUT
  // can validate the >= 1.3R overhead headroom rule before exempting the >=65% premium chase lock.
  // Strictly measure prior 24-bar high from completed bars BEFORE the current live candle so a live
  // breakout candle's own upper wick never masquerades as a fake 0.1R overhead resistance ceiling!
  const tp1FrontRun = isIntradayFast ? 0.9997 : 0.999;
  const recent24High =
    candles.length >= 13 ? Math.max(...candles.slice(-25, -1).map((c) => c.high)) : null;
  const unbrokenSwingHighs = ict.swings
    .filter((s) => s.kind === 'HIGH' && s.index < lastIdx)
    .slice(-6)
    .filter((s) => {
      if (s.price <= currentPrice * 1.0005) return false;
      const maxAfter = candles.slice(s.index + 1).reduce((mx, c) => Math.max(mx, c.high), 0);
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

  for (const ob of freshBearishObs) {
    pushUnbrokenObstacle(ob.low, '空OB', '上方空头订单块(空OB)下沿前落袋（止盈 50% 推保本）');
  }
  for (const fvg of freshBearishFvgs) {
    pushUnbrokenObstacle(fvg.bottom, '空FVG', '上方看跌 FVG 缺口前落袋（止盈 50% 推保本）');
  }
  const rangeHighIsPriorResistance = Boolean(
    ict.dealingRange &&
      recent24High !== null &&
      ict.dealingRange.rangeHigh >= recent24High * 0.9985 &&
      ict.dealingRange.rangeHigh <= recent24High * 1.00005 &&
      ict.dealingRange.rangeHigh > lastCandle.high * 1.0001
  );
  if (ict.dealingRange && rangeHighIsPriorResistance) {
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

  // Detect fresh post-squeeze volume ignition breakout (exempts >=65% premium chase lock when all 4 rules pass)
  const canEvaluateBreakout =
    !overlayVerdict.pauseShortTermLimits &&
    overlayVerdict.regime !== 'LONG_OVERHEAT_RISK' &&
    overlayVerdict.pricedInStatus !== 'PRICED_IN_LOCK' &&
    !strongBearTrend &&
    !hasReduceRisk;
  const detectedBreakout = canEvaluateBreakout
    ? detectMomentumBreakoutLong({
        candles,
        currentPrice,
        atr: atrNow,
        precision,
        isIntradayFast,
        vpvr,
        nearestOverheadPrice: unbrokenOverheadObstacles[0]?.bufferedPrice ?? null,
      })
    : null;

  if (detectedBreakout) {
    longScore += 14;
    longReasons.unshift(
      `🚀 蓄力点火突破：布林收口压缩 (${Math.round(detectedBreakout.breakoutContext.squeezeRatio * 100)}%) 后放量 ${detectedBreakout.breakoutContext.breakoutVolumeRatio.toFixed(1)}x 突破${detectedBreakout.breakoutContext.necklineBasis} (${detectedBreakout.breakoutContext.necklinePrice.toFixed(precision)})，偏离仅 ${detectedBreakout.breakoutContext.distanceFromNecklineAtr.toFixed(2)}×ATR`
    );
  }

  let longCandidate: RadarRotationCandidate | null = null;
  const breakoutQualifiesLong = Boolean(
    detectedBreakout && sniperLongAllowed && !strongBearTrend && !hasReduceRisk && longScore >= 52
  );
  if (
    breakoutQualifiesLong ||
    (bullishTrendConfirmed &&
      sniperLongAllowed &&
      !strongBearTrend &&
      !hasReduceRisk &&
      (activeMode === 'ICT_PRICE_ACTION' || !maBearish || freshGoldenCross) &&
      longScore >= 58 &&
      longScore >= shortScore + 8)
  ) {
    // Location Filter: separate "trend is bullish" from "location is chasing high"
    const maDeviationPct =
      slowNow !== null && slowNow > 0 ? ((currentPrice - slowNow) / slowNow) * 100 : 0;
    const stretchedAboveFastMa =
      fastNow !== null && currentPrice > fastNow * (isIntradayFast ? 1.004 : 1.012);
    const isChasingHighLocation =
      !detectedBreakout &&
      (dealingPct >= 65 ||
        stretchedAboveFastMa ||
        maDeviationPct >= (isIntradayFast ? 0.8 : 2.2) ||
        chaseLongTopTrap ||
        overboughtRsi ||
        overlayVerdict.vetoChaseLong);

    const lastSwingLow = [...ict.swings].reverse().find((s) => s.kind === 'LOW') ?? null;

    // Helper: Build ranked structural pullback limit candidates strictly below current price
    // Stepping Anchor: When price holds >= 4 bars above VPVR POC & EMA200, elevate proximal
    // fresh Bullish OB / POC / EMA200 above stale deep FVGs so strong trends don't endlessly miss fills.
    // Structure Floor Guard: Strongly deprioritize candidates <= lastSwingLow.price so bullish pullbacks
    // don't sit below the CHoCH↓ breakdown floor when valid structure-preserving supports exist above it.
    const buildLongPullbackCandidates = (): Array<{ price: number; basis: string; weight: number }> => {
      const list: Array<{ price: number; basis: string; weight: number }> = [];
      const maxPullbackEntry = currentPrice * (isIntradayFast ? 0.9985 : 0.994);
      const minPullbackEntry = currentPrice * (isIntradayFast ? 0.97 : 0.925);
      const pushPullback = (price: number | null | undefined, basis: string, weight: number) => {
        if (price === null || price === undefined || !Number.isFinite(price)) return;
        if (price >= maxPullbackEntry || price <= minPullbackEntry) return;
        const structureFloorPenalty = lastSwingLow && price <= lastSwingLow.price ? 28 : 0;
        list.push({ price, basis, weight: weight - structureFloorPenalty });
      };

      const steppingFloor =
        steppingAnchorActive && vpvr
          ? Math.min(vpvr.pocPrice, ema200Now ?? vpvr.pocPrice) * 0.992
          : null;
      const proximalMinPrice = Math.max(
        currentPrice * (isIntradayFast ? 0.988 : 0.972),
        slowNow !== null ? slowNow * 0.996 : 0
      );

      for (const ob of freshBullishObs) {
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

      for (const fvg of freshBullishFvgs) {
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
      for (const ob of freshBullishObs) {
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
    let entryMode: RadarEntryMode = 'DIRECT';
    let entryBasis = '折价/均衡顺势支撑位';
    let breakoutContext: RadarBreakoutContext | undefined;

    if (detectedBreakout) {
      entryMode = 'MOMENTUM_BREAKOUT';
      entryPrice = roundPrice(currentPrice, precision);
      entryBasis = `放量突破${detectedBreakout.breakoutContext.necklineBasis}（豁免溢价禁追）`;
      breakoutContext = detectedBreakout.breakoutContext;
    } else if (isChasingHighLocation) {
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

    let { stopLossPrice, stopBasis, riskDist } = detectedBreakout
      ? {
          stopLossPrice: detectedBreakout.stopLossPrice,
          stopBasis: detectedBreakout.stopBasis,
          riskDist: detectedBreakout.riskDist,
        }
      : computeStructuralStopForEntry(entryPrice);

    // HEADROOM FILTER (头顶近压拦截):
    // Even if higher-timeframe location isn't in extreme premium, NEVER emit a DIRECT market-buy
    // when an unbroken overhead 空OB / 空FVG / resistance caps first-target space to < 0.85R!
    // Automatically convert to PULLBACK_LIMIT (pulling entry back to open >= 0.85R room) and penalize score.
    // (MOMENTUM_BREAKOUT already enforces >= 1.3R overhead headroom directly.)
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
    if (entryMode !== 'MOMENTUM_BREAKOUT' && nearestObstacle) {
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

    // Structure-Anchored TP2: prioritize actual unbroken overhead resistance/liquidity structures;
    // only fall back to ATR volatility projection when no structural resistance sits above price.
    const upperStructuralTargets: Array<{ price: number; basis: string }> = [];
    const minTp2Floor = Math.max(currentPrice * (isIntradayFast ? 1.003 : 1.008), entryPrice + riskDist * 1.55);
    const maxTp2Cap = entryPrice + Math.max(riskDist * 3.4, atrNow * 4.5);
    const vahPrice = vpvr?.vahPrice ?? null;
    if (
      vahPrice !== null &&
      vahPrice >= minTp2Floor &&
      vahPrice <= maxTp2Cap
    ) {
      upperStructuralTargets.push({
        price: vahPrice,
        basis: `VPVR 价值区上沿 VAH (${roundPrice(vahPrice, precision).toFixed(precision)}) 筹码结构目标`,
      });
    }
    for (const ob of freshBearishObs) {
      if (ob.low >= minTp2Floor && ob.low <= maxTp2Cap) {
        upperStructuralTargets.push({
          price: ob.low,
          basis: `上方看跌订单块(空OB)下沿 (${roundPrice(ob.low, precision).toFixed(precision)}) 结构目标`,
        });
      }
    }
    for (const fvg of freshBearishFvgs) {
      if (fvg.bottom >= minTp2Floor && fvg.bottom <= maxTp2Cap) {
        upperStructuralTargets.push({
          price: fvg.bottom,
          basis: `上方看跌 FVG 缺口下沿 (${roundPrice(fvg.bottom, precision).toFixed(precision)}) 结构目标`,
        });
      }
    }
    for (const sh of unbrokenSwingHighs) {
      if (sh >= minTp2Floor && sh <= maxTp2Cap) {
        upperStructuralTargets.push({
          price: sh,
          basis: `上方未突破波段高点 BSL (${roundPrice(sh, precision).toFixed(precision)}) 流动性目标`,
        });
      }
    }
    if (ict.dealingRange && ict.dealingRange.rangeHigh >= minTp2Floor && ict.dealingRange.rangeHigh <= maxTp2Cap) {
      upperStructuralTargets.push({
        price: ict.dealingRange.rangeHigh,
        basis: `ICT 区间前高 BSL (${roundPrice(ict.dealingRange.rangeHigh, precision).toFixed(precision)}) 流动性目标`,
      });
    }
    upperStructuralTargets.sort((a, b) => a.price - b.price);

    const preferVahVacuum = Boolean(
      vpvrContext?.overheadLvnVacuum &&
        vahPrice !== null &&
        vahPrice >= minTp2Floor &&
        vahPrice <= maxTp2Cap
    );
    const pickedStructuralTp2 = preferVahVacuum
      ? {
          price: vahPrice!,
          basis: `VPVR 价值区上沿 VAH (${roundPrice(vahPrice!, precision).toFixed(precision)}) 筹码真空吸附目标`,
        }
      : upperStructuralTargets[0] ?? null;

    const useStructuralTp2 = Boolean(pickedStructuralTp2);
    const atrLongTp2 = Math.max(minTp2Floor, entryPrice + Math.max(atrNow * 2.4, entryPrice * (isIntradayFast ? 0.008 : 0.02)));
    const chosenTarget = useStructuralTp2 ? pickedStructuralTp2!.price : atrLongTp2;
    let targetPrice = roundPrice(
      Math.max(minTp2Floor, Math.min(entryPrice + riskDist * 3.3, chosenTarget)),
      precision
    );
    let tp2Source: TargetDerivationKind = useStructuralTp2 ? 'MARKET_STRUCTURE' : 'ATR_VOLATILITY';
    let rr = Number((Math.abs(targetPrice - entryPrice) / Math.max(1e-8, riskDist)).toFixed(2));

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

    const atrLongTp1 = Math.max(
      minStructuralTp1,
      Math.min(
        targetPrice - Math.max(atrNow * 0.35, riskDist * 0.25),
        entryPrice + Math.max(atrNow * 1.5, Math.abs(targetPrice - entryPrice) * 0.58)
      )
    );
    const pickedTp1 = tp1Candidates[0];
    const useStructuralTp1 = Boolean(pickedTp1);
    let tp1Price = roundPrice(
      Math.max(
        currentPrice * (isIntradayFast ? 1.0002 : 1.001),
        Math.min(targetPrice * 0.997, useStructuralTp1 ? pickedTp1!.price : atrLongTp1)
      ),
      precision
    );
    let tp1Source: TargetDerivationKind = useStructuralTp1 ? 'MARKET_STRUCTURE' : 'ATR_VOLATILITY';
    let tp1Basis = useStructuralTp1
      ? pickedTp1!.basis
      : 'ATR 波动率推演第一减仓位（数学波动参考 · 非结构阻力位）';
    let tp1Rr = Number((Math.abs(tp1Price - entryPrice) / Math.max(1e-8, riskDist)).toFixed(2));
    let tp2Price = targetPrice;
    let blendedRr = Number((0.5 * tp1Rr + 0.5 * rr).toFixed(2));

    // Enforce Tier-1 Standalone R:R Principle (第 1 档独立达标原则):
    // Even if only Tier 1 fills without Tier 2 averaging down, standalone Tier-1 -> TP1 MUST achieve >= 1.15R
    // and 50/50 blended (TP1 + TP2) MUST achieve >= 1.50R. Drop shallow Tier 1 and shift entry deeper if needed.
    if (entryMode !== 'MOMENTUM_BREAKOUT' && (tp1Rr < 1.15 || blendedRr < 1.5)) {
      const deeperLongSupports: Array<{ price: number; basis: string }> = [
        ...pullbackPool.filter((c) => c.price < entryPrice * 0.999),
        ...(slowNow !== null && slowNow < entryPrice * 0.999
          ? [{ price: slowNow, basis: `${strategyConfig.maType}(${strategyConfig.slowPeriod}) 次级趋势支撑` }]
          : []),
        ...(vpvr && vpvr.pocPrice < entryPrice * 0.999
          ? [{ price: vpvr.pocPrice, basis: 'VPVR 筹码峰 POC 支撑' }]
          : []),
        ...(ema200Now !== null && ema200Now < entryPrice * 0.999
          ? [{ price: ema200Now, basis: 'EMA(200) 长期趋势支撑' }]
          : []),
        ...(ict.dealingRange && ict.dealingRange.equilibrium < entryPrice * 0.999
          ? [{ price: ict.dealingRange.equilibrium, basis: 'ICT 50% 均衡中轴支撑' }]
          : []),
        ...(ict.dealingRange && ict.dealingRange.oteUpper < entryPrice * 0.999
          ? [{ price: ict.dealingRange.oteUpper, basis: 'ICT OTE (0.618) 黄金回撤支撑' }]
          : []),
        ...addPlan.tiers
          .filter((t) => t.price < entryPrice * 0.999)
          .map((t) => ({ price: t.price, basis: t.basis })),
      ];
      const enforcedLong = enforceTier1StandaloneRr({
        direction: 'LONG',
        entryPrice,
        stopLossPrice,
        tp1Price,
        tp2Price,
        currentPrice,
        precision,
        isIntradayFast,
        deeperCandidates: deeperLongSupports,
        minTp1Rr: 1.15,
        minBlendedRr: 1.5,
      });
      if (enforcedLong.adjusted) {
        entryPrice = enforcedLong.entryPrice;
        if (entryPrice < currentPrice * (isIntradayFast ? 0.999 : 0.9985)) {
          entryMode = 'PULLBACK_LIMIT';
        }
        entryBasis = enforcedLong.entryBasisOverride ?? entryBasis;
        riskDist = enforcedLong.riskDist;
        tp1Rr = enforcedLong.tp1Rr;
        rr = enforcedLong.tp2Rr;
        blendedRr = enforcedLong.blendedRr;
        if (enforcedLong.note && !shallowDegradeWarning) {
          shallowDegradeWarning = enforcedLong.note;
        }
      }
    }
    const vahMatchesTp2 =
      vahPrice !== null && Math.abs(tp2Price - vahPrice) / Math.max(tp2Price, 1e-8) <= 0.008;
    const hasConfluentBearObNearVah =
      vahPrice !== null &&
      freshBearishObs.some(
        (ob) => Math.abs(ob.low - vahPrice) / Math.max(vahPrice, 1e-8) <= 0.01
      );
    let tp2Basis =
      vahMatchesTp2 && hasConfluentBearObNearVah
        ? `VAH (${roundPrice(vahPrice!, precision).toFixed(precision)}) + 空OB 重叠强压目标位（市场结构）`
        : vahMatchesTp2
          ? `VPVR 价值区上沿 VAH (${roundPrice(vahPrice!, precision).toFixed(precision)}) 筹码目标位（市场结构）`
          : pickedStructuralTp2
            ? `${pickedStructuralTp2.basis}（市场结构）`
            : 'ATR 波动率扩展目标位（数学波动参考 · 上方无近端结构阻力）';

    // Structural Floor & Max ATR Horizon Guard:
    // If the pullback entry sits at/below lastSwingLow (breaking bullish structure into CHoCH↓ on the way down)
    // OR stretches > 1.8×ATR below spot (deep oversold catch), downgrade TP2 back to broken overhead POC,
    // cap conviction <= 58, and switch action to alarm-only (do not pre-place resting limit orders).
    const breaksStructureFloor = Boolean(lastSwingLow && entryPrice <= lastSwingLow.price);
    const pullbackDistAtr = atrNow > 1e-8 ? (currentPrice - entryPrice) / atrNow : 0;
    const pullbackDistPct = currentPrice > 0 ? ((currentPrice - entryPrice) / currentPrice) * 100 : 0;
    const minDeepPullbackPct = isIntradayFast ? 1.0 : 1.8;
    const isBrokenStructureOversoldCatch =
      entryMode === 'PULLBACK_LIMIT' &&
      (breaksStructureFloor || (pullbackDistAtr > 1.8 && pullbackDistPct >= minDeepPullbackPct));
    let brokenStructureWarning: string | undefined;
    if (isBrokenStructureOversoldCatch) {
      if (vpvr && vpvr.pocPrice > entryPrice * 1.004 && vpvr.pocPrice < tp2Price) {
        const pocTarget = roundPrice(vpvr.pocPrice, precision);
        targetPrice = pocTarget;
        tp2Price = pocTarget;
        tp2Source = 'MARKET_STRUCTURE';
        tp2Basis = `上方被跌破筹码峰 POC (${pocTarget.toFixed(precision)}) 反抽目标（市场结构）`;
        if (tp1Price >= tp2Price * 0.996) {
          tp1Price = roundPrice(entryPrice + (tp2Price - entryPrice) * 0.55, precision);
          tp1Source = 'MATHEMATICAL_RR';
          tp1Basis = '破结构超跌反抽第一减仓位（数学中段 55% 参考）';
        }
        rr = Number((Math.abs(tp2Price - entryPrice) / Math.max(1e-8, riskDist)).toFixed(2));
        tp1Rr = Number((Math.abs(tp1Price - entryPrice) / Math.max(1e-8, riskDist)).toFixed(2));
        blendedRr = Number((0.5 * tp1Rr + 0.5 * rr).toFixed(2));
      }
      brokenStructureWarning = breaksStructureFloor
        ? `⚠ 破结构远端接刀警告：买点 ${entryPrice.toFixed(precision)} 低于当前多头结构底 (${lastSwingLow!.price.toFixed(precision)})，跌至此位将先触发 CHoCH↓ 转空；止盈已强制降级锚定上方 POC (${tp2Price.toFixed(precision)})，仅建议设触价闹钟观察，勿提前挂限价单`
        : `⚠ 超远回撤警告：买点 ${entryPrice.toFixed(precision)} 距现价达 ${pullbackDistAtr.toFixed(1)}×ATR (> 1.8×ATR)，属深跌反抽博弈；目标已收紧至 ${tp2Price.toFixed(precision)}，仅建议设触价闹钟，勿提前挂单`;
    }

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
      for (const ob of freshBullishObs) {
        pushTier2(ob.midpoint, '看涨订单块(OB)中轴深接位', 88);
      }
      for (const fvg of freshBullishFvgs) {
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

    // Dual-Tier Aggressive Trend Entry (激进顺势档 · 贴 EMA9 浅接):
    // During strong unilateral climbs (HIGH_ACCEPTANCE / 以横代跌, stepping anchor, or post-breakout pullbacks),
    // offer an optional EMA9 shallow-catch tier alongside the conservative structural OB/FVG pullback tier
    // so traders who fear missing strong grinds can choose between shallow EMA9 entry vs deep structural entry.
    let aggressiveEntryTier: RadarAggressiveEntryTier | undefined;
    const priceAboveBullishEma9 = Boolean(
      ema9Now !== null &&
        Number.isFinite(ema9Now) &&
        currentPrice > ema9Now &&
        (slowNow === null || ema9Now > slowNow)
    );
    const isStrongClimbContext =
      isHighAcceptance ||
      steppingAnchorActive ||
      (maBullish && recentBullStruct && dealingPct >= 65);
    if (
      entryMode === 'PULLBACK_LIMIT' &&
      isStrongClimbContext &&
      priceAboveBullishEma9 &&
      !isBrokenStructureOversoldCatch
    ) {
      const ema9Candidate = roundPrice(ema9Now!, precision);
      if (
        ema9Candidate > entryPrice * (isIntradayFast ? 1.0006 : 1.0012) &&
        ema9Candidate < currentPrice * (isIntradayFast ? 0.9996 : 0.9985)
      ) {
        const recent8ShelfLow =
          candles.length >= 8 ? Math.min(...candles.slice(-8).map((c) => c.low)) : null;
        const aggBaseStop = computeStructuralStopForEntry(ema9Candidate).stopLossPrice;
        const shelfStopBuffer = isIntradayFast ? 0.999 : 0.998;
        const shelfStop =
          recent8ShelfLow !== null &&
          recent8ShelfLow * shelfStopBuffer < ema9Candidate * (isIntradayFast ? 0.9988 : 0.995) &&
          recent8ShelfLow * shelfStopBuffer > aggBaseStop
            ? roundPrice(recent8ShelfLow * shelfStopBuffer, precision)
            : aggBaseStop;
        const aggRisk = Math.max(
          ema9Candidate * (isIntradayFast ? 0.0015 : 0.005),
          ema9Candidate - shelfStop
        );
        const hasAggStructTp1 = Boolean(
          nearestObstacle && nearestObstacle.bufferedPrice > ema9Candidate * 1.001
        );
        const aggTp1Price = roundPrice(
          hasAggStructTp1
            ? nearestObstacle!.bufferedPrice
            : Math.max(tp1Price, ema9Candidate + Math.max(atrNow * 1.25, aggRisk * 1.1)),
          precision
        );
        const aggTp1Source: TargetDerivationKind = hasAggStructTp1
          ? 'MARKET_STRUCTURE'
          : tp1Source;
        const aggTp2Price = roundPrice(
          tp2Price > aggTp1Price * 1.001
            ? tp2Price
            : Math.max(tp2Price, aggTp1Price + Math.max(atrNow * 1.1, aggRisk * 0.75)),
          precision
        );
        const aggTp2Source: TargetDerivationKind =
          tp2Price > aggTp1Price * 1.001 ? tp2Source : 'ATR_VOLATILITY';
        const aggTp1Rr = Number(((aggTp1Price - ema9Candidate) / aggRisk).toFixed(2));
        const aggTp2Rr = Number(((aggTp2Price - ema9Candidate) / aggRisk).toFixed(2));
        const aggBlendedRr = Number((0.5 * aggTp1Rr + 0.5 * aggTp2Rr).toFixed(2));
        if (aggTp1Price > ema9Candidate && aggTp1Rr >= 0.85 && aggBlendedRr >= 1.1) {
          aggressiveEntryTier = {
            label: '激进顺势档 (贴 EMA9 浅接)',
            entryPrice: ema9Candidate,
            stopLossPrice: shelfStop,
            tp1Price: aggTp1Price,
            tp2Price: aggTp2Price,
            tp1Rr: aggTp1Rr,
            tp1Source: aggTp1Source,
            tp2Source: aggTp2Source,
            riskRewardRatio: aggBlendedRr,
            basis: isHighAcceptance
              ? '高位以横代跌贴 EMA9 顺势浅接（跌破近8根横盘底即止损）'
              : '强势突破运行期贴 EMA9 顺势浅接（窄止损防踏空）',
            distanceFromSpotPct: Number(
              (((currentPrice - ema9Candidate) / Math.max(currentPrice, 1e-8)) * 100).toFixed(2)
            ),
          };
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
      entryMode === 'MOMENTUM_BREAKOUT'
        ? Math.min(90, Math.max(76, Math.round(longScore)))
        : entryMode === 'PULLBACK_LIMIT'
          ? Math.min(dealingPct >= 85 ? 76 : 80, Math.round(longScore - (dealingPct >= 85 ? 10 : 5)))
          : Math.min(88, Math.round(longScore));
    const mtfScoreCap =
      headroomBlocked
        ? 68
        : entryMode === 'MOMENTUM_BREAKOUT'
          ? 90
          : mtfConstraint && htfSummary?.bias === 'BEARISH'
            ? 68
            : mtfConstraint && entryMode === 'DIRECT'
              ? 72
              : mtfConstraint
                ? 74
                : 88;
    const effectiveLongScoreCap = isBrokenStructureOversoldCatch
      ? Math.min(mtfScoreCap, 58)
      : mtfScoreCap;
    const preDiscountLongScore = Math.max(
      40,
      Math.min(
        effectiveLongScoreCap,
        baseLocationScore -
          (entryMode === 'MOMENTUM_BREAKOUT' ? Math.round(mtfPenalty * 0.5) : mtfPenalty) -
          headroomPenalty
      )
    );
    const longEntryDistPct =
      entryMode === 'DIRECT' || entryMode === 'MOMENTUM_BREAKOUT' || currentPrice <= 0
        ? 0
        : (Math.abs(currentPrice - entryPrice) / currentPrice) * 100;
    const longStopHuntRisk = Boolean(mtfConstraint?.stopHuntRisk);
    const longComposite = computeCompositeOpportunityScore({
      techScore: preDiscountLongScore,
      benchmark: activeBench,
      entryDistancePct: longEntryDistPct,
      baseCap: effectiveLongScoreCap,
      hardMaxCap: isBrokenStructureOversoldCatch
        ? 58
        : longStopHuntRisk
          ? 62
          : headroomBlocked
            ? 68
            : undefined,
    });
    const locationAdjustedScore = longComposite.score;

    const stopHuntLongBanner = longStopHuntRisk
      ? ['⛔ 扫损风险拦截：下方存在经典扫止损流动性位，当前仅观察，须等扫损后重新收复确认再重新评估']
      : [];
    const finalLongReasons = [
      ...stopHuntLongBanner,
      ...(entryMode === 'MOMENTUM_BREAKOUT' && breakoutContext
        ? [
            `🚀 真突破豁免溢价锁：前12根布林收口蓄力 (${Math.round(breakoutContext.squeezeRatio * 100)}%)，放量 ${breakoutContext.breakoutVolumeRatio.toFixed(1)}x 突破${breakoutContext.necklineBasis} (${breakoutContext.necklinePrice.toFixed(precision)})，偏离仅 ${breakoutContext.distanceFromNecklineAtr.toFixed(2)}×ATR`,
            `窄止损高净空：止损紧贴起爆阳线底部 ${stopLossPrice.toFixed(precision)} · TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R) / TP2 ${tp2Price.toFixed(precision)} (${rr}R · 综合 ${blendedRr}R)`,
            ...(benchmarkDiscountNote ? [benchmarkDiscountNote] : []),
            ...(mtfConstraint ? [`⚠ ${mtfConstraint.warning}`] : []),
            ...longReasons.filter((r) => !r.startsWith('🚀')),
          ]
        : entryMode === 'PULLBACK_LIMIT'
          ? [
              ...(brokenStructureWarning ? [brokenStructureWarning] : []),
              ...(vpvrContext?.downsideLvnVacuum && vpvrContext.downsideVacuumNote
                ? [vpvrContext.downsideVacuumNote]
                : []),
              ...(isHighAcceptance && ict.acceptanceNote ? [`🔥 ${ict.acceptanceNote}`] : []),
              ...(aggressiveEntryTier
                ? [`⚡ 顺势双档可选：激进贴 EMA9 浅接 ${aggressiveEntryTier.entryPrice.toFixed(precision)} (${aggressiveEntryTier.riskRewardRatio}R) vs 稳健结构回踩 ${entryPrice.toFixed(precision)} (${blendedRr}R)`]
                : []),
              ...(shallowDegradeWarning ? [`⚠ ${shallowDegradeWarning}`] : []),
              ...(headroomWarning ? [`⚠ ${headroomWarning}`] : []),
              ...(mtfConstraint ? [`⚠ ${mtfConstraint.warning}`] : []),
              ...(benchmarkDiscountNote ? [benchmarkDiscountNote] : []),
              ...(vpvrContext?.overheadLvnVacuum && vpvrContext.vacuumNote
                ? [`📈 ${vpvrContext.vacuumNote}`]
                : []),
              ...(!brokenStructureWarning && !headroomWarning && !shallowDegradeWarning && !isHighAcceptance
                ? [`⚠ 趋势多头但位置偏高（ICT 溢价 ${Math.round(dealingPct)}%），切忌现价追高；已自动切换为回踩挂单（${entryBasis}）`]
                : []),
              `结构防守：${stopBasis}（${stopLossPrice.toFixed(precision)}） · TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R · 综合 ${blendedRr}R)`,
              ...(lowVolumeWarning ? [lowVolumeWarning] : []),
              ...longReasons,
            ]
          : [
              ...(vpvrContext?.downsideLvnVacuum && vpvrContext.downsideVacuumNote
                ? [vpvrContext.downsideVacuumNote]
                : []),
              ...(shallowDegradeWarning ? [`⚠ ${shallowDegradeWarning}`] : []),
              ...(mtfConstraint ? [`⚠ ${mtfConstraint.warning}`] : []),
              ...(benchmarkDiscountNote ? [benchmarkDiscountNote] : []),
              ...(vpvrContext?.overheadLvnVacuum && vpvrContext.vacuumNote
                ? [`📈 ${vpvrContext.vacuumNote}`]
                : []),
              `结构防守：${stopBasis}（${stopLossPrice.toFixed(precision)}） · TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R · 综合 ${blendedRr}R)`,
              ...(lowVolumeWarning ? [lowVolumeWarning] : []),
              ...longReasons,
            ]),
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
      tp1Source,
      tp1Rr,
      tp2Price,
      tp2Basis,
      tp2Source,
      riskRewardRatio: blendedRr,
      changePct: change24hPct,
      suggestedCapitalUsd: defaultCapitalUsd,
      suggestedQty: roundQty(defaultCapitalUsd / Math.max(entryPrice, 1e-8), meta.lotSize, meta.qtyPrecision),
      headline:
        entryMode === 'MOMENTUM_BREAKOUT' && breakoutContext
          ? `${symbol} 🚀 放量突破现价跟进（破 ${breakoutContext.necklinePrice.toFixed(precision)} · 量比 ${breakoutContext.breakoutVolumeRatio.toFixed(1)}x）`
          : headroomBlocked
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
        entryMode === 'MOMENTUM_BREAKOUT' && breakoutContext
          ? `窄幅布林收口蓄力后放量 ${breakoutContext.breakoutVolumeRatio.toFixed(1)}x 突破颈线 ${breakoutContext.necklinePrice.toFixed(precision)}，现价距颈线仅 ${breakoutContext.distanceFromNecklineAtr.toFixed(2)}×ATR，豁免溢价禁追锁；止损紧放起爆阳线底部 ${stopLossPrice.toFixed(precision)}`
          : headroomBlocked && headroomWarning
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
      breakoutContext,
      aggressiveEntryTier,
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
      actionability:
        isBrokenStructureOversoldCatch ||
        isFarHighAcceptance ||
        overlayVerdict.pauseShortTermLimits ||
        longStopHuntRisk
          ? 'WATCH_ONLY'
          : 'ACTIONABLE',
      signalDirection: 'LONG',
      severity:
        longComposite.negativeExpectancy || longStopHuntRisk
          ? 'MEDIUM'
          : entryMode === 'MOMENTUM_BREAKOUT'
            ? 'HIGH'
            : locationAdjustedScore >= 80 && !headroomBlocked && !isBrokenStructureOversoldCatch
              ? 'HIGH'
              : entryMode === 'PULLBACK_LIMIT' || mtfConstraint || headroomBlocked
                ? 'MEDIUM'
                : locationAdjustedScore >= 76
                  ? 'HIGH'
                  : 'MEDIUM',
      score: locationAdjustedScore,
      negativeExpectancy: longComposite.negativeExpectancy,
      scoreBreakdown: longComposite.breakdown,
      timestamp: nowSec,
      currentPrice: roundPrice(currentPrice, precision),
      precision,
      currency: meta.currency,
      change24hPct,
      recentMovePct,
      volumeSpikeRatio,
      rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
      headline:
        entryMode === 'MOMENTUM_BREAKOUT' && breakoutContext
          ? `${symbol} 🚀 放量突破现价跟进 · 突破颈线 ${breakoutContext.necklinePrice.toFixed(precision)}`
          : isBrokenStructureOversoldCatch
            ? `${symbol} 破结构/超远回踩观察 · 仅设闹钟 (${entryPrice.toFixed(precision)})，勿提前挂单`
            : headroomBlocked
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
        entryMode === 'MOMENTUM_BREAKOUT' && breakoutContext
          ? `【真突破豁免溢价锁】窄幅布林收口蓄力后放量 ${breakoutContext.breakoutVolumeRatio.toFixed(1)}x 突破${breakoutContext.necklineBasis} (${breakoutContext.necklinePrice.toFixed(precision)})，偏离仅 ${breakoutContext.distanceFromNecklineAtr.toFixed(2)}×ATR（起爆前两根允许现价跟进），止损紧贴阳线底部 ${stopLossPrice.toFixed(precision)}，TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R) / TP2 ${tp2Price.toFixed(precision)} (${rr}R)。`
          : isBrokenStructureOversoldCatch && brokenStructureWarning
            ? `${brokenStructureWarning.replace(/^⚠\s*/, '')}。止损参考 ${stopLossPrice.toFixed(precision)}，反抽目标 TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R) / TP2 ${tp2Price.toFixed(precision)} (${rr}R)。`
            : headroomBlocked && headroomWarning
              ? `${headroomWarning}。${stopBasis} ${stopLossPrice.toFixed(precision)}，分批止盈 TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R)。`
              : isFarHighAcceptance
                ? `${ict.acceptanceNote ?? '高位强势蓄力（以横代跌）'} 当前下方结构支撑 (${entryPrice.toFixed(precision)}) 距现价超 ${pullbackDistFromSpotPct.toFixed(1)}%，不构成近端买点；建议空仓观望或仅设触价提醒，严禁高位追多或摸顶做空。`
                : entryMode === 'PULLBACK_LIMIT' && isHighAcceptance
                  ? `${ict.acceptanceNote ?? '高位强势蓄力（以横代跌）'} 近端限价买点 ${entryBasis}（${entryPrice.toFixed(precision)}），${stopBasis} ${stopLossPrice.toFixed(precision)}，分批止盈 TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R) / TP2 ${tp2Price.toFixed(precision)} (${rr}R)。`
                  : entryMode === 'PULLBACK_LIMIT'
                    ? `趋势转多但当前处于溢价高位（不宜追高），已自动将限价买点下移至 ${entryBasis}（${entryPrice.toFixed(precision)}），${stopBasis} ${stopLossPrice.toFixed(precision)}，分批止盈 TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R · 综合 ${blendedRr}R)。`
                    : `多头结构共振（50/50 综合盈亏比 ${blendedRr}:1），${stopBasis} ${stopLossPrice.toFixed(precision)}，TP1 ${tp1Price.toFixed(precision)} (${tp1Rr}R · ${tp1Basis.split('（')[0]}) / TP2 ${tp2Price.toFixed(precision)} (${rr}R)。`,
      reasons: finalLongReasons.slice(0, 4),
      actionLabel: longStopHuntRisk
        ? '扫损风险 · 仅观察等收复确认'
        : entryMode === 'MOMENTUM_BREAKOUT'
          ? '🚀 放量突破现价跟进'
          : isBrokenStructureOversoldCatch
            ? '设触价闹钟（勿提前挂单）'
            : isFarHighAcceptance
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
        tp1Source,
        tp1Rr,
        tp2Price,
        tp2Basis,
        tp2Source,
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
        breakoutContext,
        aggressiveEntryTier,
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
    const rawAddTechScore = Math.min(
      88,
      Math.round(66 + (40 - (rsiNow ?? 36)) * 0.75 + (isHeld ? 8 : 0))
    );
    const addComposite = computeCompositeOpportunityScore({
      techScore: rawAddTechScore,
      benchmark: activeBench,
      entryDistancePct: distToTier1Pct,
      baseCap: 88,
    });
    const addStructCandidates: Array<{ price: number; basis: string }> = [];
    if (vpvr && vpvr.pocPrice > tier1.price * 1.005) {
      addStructCandidates.push({ price: vpvr.pocPrice, basis: 'VPVR 筹码峰 POC 均值回归目标（市场结构）' });
    }
    if (ict.dealingRange && ict.dealingRange.equilibrium > tier1.price * 1.005) {
      addStructCandidates.push({ price: ict.dealingRange.equilibrium, basis: 'ICT 50% 均衡中轴目标（市场结构）' });
    }
    if (slowNow !== null && slowNow > tier1.price * 1.005) {
      addStructCandidates.push({ price: slowNow, basis: `${strategyConfig.maType}(${strategyConfig.slowPeriod}) 均线回归目标（市场结构）` });
    }
    addStructCandidates.sort((a, b) => a.price - b.price);
    const pickedAddTarget = addStructCandidates[0] ?? null;
    const addTargetPrice = roundPrice(
      pickedAddTarget ? pickedAddTarget.price : tier1.price + Math.max(atrNow * 2.0, currentPrice * 0.02),
      precision
    );
    const addTargetSource: TargetDerivationKind = pickedAddTarget ? 'MARKET_STRUCTURE' : 'ATR_VOLATILITY';
    const addTargetBasis = pickedAddTarget
      ? pickedAddTarget.basis
      : 'ATR 波动率反弹目标（数学波动参考 · 现货分批低吸）';

    signals.push({
      id: `radar-add-${symbol}-${timeframe}`,
      symbol,
      symbolName: meta.name,
      timeframe,
      kind: 'ADD_ZONE_READY',
      actionability: 'ACTIONABLE',
      signalDirection: 'LONG',
      severity: addComposite.negativeExpectancy
        ? 'MEDIUM'
        : isHeld || addComposite.score >= 80
          ? 'HIGH'
          : 'MEDIUM',
      score: addComposite.score,
      negativeExpectancy: addComposite.negativeExpectancy,
      scoreBreakdown: addComposite.breakdown,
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
        ...(benchmarkDiscountNote ? [benchmarkDiscountNote] : []),
        `适用场景：${isHeld ? '已有现货/波段持仓分批摊低成本' : '现货/中线左侧分批低吸（与短线合约单独立）'}`,
        `支撑依据：${tier1.basis}（${tier1.price.toFixed(precision)}） · 放弃补仓线 ${addPlan.invalidationPrice.toFixed(precision)}`,
        rsiNow !== null ? `RSI(14) 回落至 ${rsiNow.toFixed(1)}，短线抛压逐步趋缓` : '价格进入结构折价观察区',
        tier1.projectedAvgCost !== null
          ? `若在此位置补仓 30%，持仓均价预计可由 ${avgCost!.toFixed(precision)} 摊低至 ${tier1.projectedAvgCost.toFixed(precision)}`
          : '适合采用限价分批低吸策略，避免一次性满仓',
      ].slice(0, 4),
      actionLabel: '标出现货补仓位并预填买单',
      tradeSetup: {
        direction: 'BUY',
        entryPrice: tier1.price,
        stopLossPrice: addPlan.invalidationPrice,
        targetPrice: addTargetPrice,
        tp1Price: addTargetPrice,
        tp1Basis: addTargetBasis,
        tp1Source: addTargetSource,
        tp2Price: addTargetPrice,
        tp2Basis: addTargetBasis,
        tp2Source: addTargetSource,
        riskRewardRatio: Number(
          (
            Math.abs(addTargetPrice - tier1.price) /
            Math.max(1e-8, Math.abs(tier1.price - addPlan.invalidationPrice))
          ).toFixed(2)
        ),
        entryMode: 'PULLBACK_LIMIT',
        entryBasis: tier1.basis,
        stopBasis: '现货分批补仓结构失效线',
      },
      addPlan,
    });
  }

  // 5) Price/Volume Anomaly Move — Strictly WATCH_ONLY observation alert (NEVER attaches tradeSetup or addPlan)
  const hasHighSignal = signals.some((s) => s.severity === 'CRITICAL' || s.severity === 'HIGH');
  const bigMove =
    Math.abs(change24hPct) >= thresholds.dropAlertPct * 1.15 ||
    Math.abs(recentMovePct) >= thresholds.dropAlertPct;
  const volBurst = volumeSpikeRatio >= thresholds.volumeSpikeMin;

  if (!hasHighSignal && (bigMove || volBurst)) {
    const isUp = (Math.abs(recentMovePct) >= Math.abs(change24hPct) ? recentMovePct : change24hPct) >= 0;
    const topRes = telemetry.structureAndVpvr.nearestResistances[0];
    const topSup = telemetry.structureAndVpvr.nearestSupports[0];
    const rawAnomalyScore = Math.min(90, Math.round(58 + Math.abs(change24hPct) * 3 + volumeSpikeRatio * 5));
    const anomalyComposite = computeCompositeOpportunityScore({
      techScore: rawAnomalyScore,
      benchmark: activeBench,
      entryDistancePct: null,
      baseCap: 86,
    });
    signals.push({
      id: `radar-anomaly-${symbol}-${timeframe}`,
      symbol,
      symbolName: meta.name,
      timeframe,
      kind: 'ANOMALY_MOVE',
      actionability: 'WATCH_ONLY',
      signalDirection: 'NEUTRAL',
      severity: anomalyComposite.negativeExpectancy
        ? 'MEDIUM'
        : Math.abs(change24hPct) >= thresholds.dropAlertPct * 1.6 || volumeSpikeRatio >= 2.8
          ? 'HIGH'
          : 'MEDIUM',
      score: anomalyComposite.score,
      negativeExpectancy: anomalyComposite.negativeExpectancy,
      scoreBreakdown: anomalyComposite.breakdown,
      timestamp: nowSec,
      currentPrice: roundPrice(currentPrice, precision),
      precision,
      currency: meta.currency,
      change24hPct,
      recentMovePct,
      volumeSpikeRatio,
      rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
      headline: `${symbol} 盘面异动观察 · ${isUp ? '放量急拉' : '放量急跌'} (${change24hPct >= 0 ? '+' : ''}${change24hPct.toFixed(2)}%)`,
      summary: `当前量能放大至 20 周期均量的 ${volumeSpikeRatio.toFixed(1)} 倍，近 4 根 K 线波动 ${recentMovePct >= 0 ? '+' : ''}${recentMovePct.toFixed(2)}%。此为无方向观察提醒（不预设多空交易计划），请核对上方阻力与下方支撑反应。`,
      reasons: [
        ...(benchmarkDiscountNote ? [benchmarkDiscountNote] : []),
        `24H 涨跌幅 ${change24hPct >= 0 ? '+' : ''}${change24hPct.toFixed(2)}%，近 4 根 ${timeframe} 波动 ${recentMovePct >= 0 ? '+' : ''}${recentMovePct.toFixed(2)}%`,
        `成交量倍数 ${volumeSpikeRatio.toFixed(2)}x（异动阈值 ${thresholds.volumeSpikeMin.toFixed(1)}x）`,
        `关键结构观察：上阻 ${topRes ? `${topRes.label} ${topRes.price.toFixed(precision)}` : '—'} · 下撑 ${topSup ? `${topSup.label} ${topSup.price.toFixed(precision)}` : '—'}`,
      ].slice(0, 4),
      actionLabel: '仅观察 · 切图/设提醒',
    });
  } else if (
    signals.length === 0 &&
    telemetry.anomalyTriggers.length > 0 &&
    (Math.abs(telemetry.trendAndExtremes.zScore20 ?? 0) >= 2.0 ||
      telemetry.trendAndExtremes.keltnerState !== 'INSIDE' ||
      telemetry.structureAndVpvr.recentLiquiditySweeps.some((s) => s.barsAgo <= 2) ||
      telemetry.structureAndVpvr.recentStructureEvents.some((e) => e.barsAgo <= 2))
  ) {
    const topRes = telemetry.structureAndVpvr.nearestResistances[0];
    const topSup = telemetry.structureAndVpvr.nearestSupports[0];
    signals.push({
      id: `radar-sensor-${symbol}-${timeframe}`,
      symbol,
      symbolName: meta.name,
      timeframe,
      kind: 'ANOMALY_MOVE',
      actionability: 'WATCH_ONLY',
      signalDirection: 'NEUTRAL',
      severity: Math.abs(telemetry.trendAndExtremes.zScore20 ?? 0) >= 2.3 ? 'HIGH' : 'MEDIUM',
      score: Math.min(82, 58 + Math.round(Math.abs(telemetry.trendAndExtremes.zScore20 ?? 1) * 8)),
      timestamp: nowSec,
      currentPrice: roundPrice(currentPrice, precision),
      precision,
      currency: meta.currency,
      change24hPct,
      recentMovePct,
      volumeSpikeRatio,
      rsi14: rsiNow !== null ? Number(rsiNow.toFixed(1)) : null,
      headline: `${symbol} 量化传感器异动观察 · ${telemetry.anomalyTriggers[0]}`,
      summary: `上方最近阻力 ${topRes ? `${topRes.label} ${topRes.price.toFixed(precision)} (+${topRes.distancePct.toFixed(2)}%)` : '—'} · 下方最近支撑 ${topSup ? `${topSup.label} ${topSup.price.toFixed(precision)} (${topSup.distancePct.toFixed(2)}%)` : '—'}（仅观察提醒，无预设方向计划）`,
      reasons: telemetry.anomalyTriggers.slice(0, 4),
      actionLabel: '仅观察 · 交由 AI 双向研判',
    });
  }

  // (activeBench is computed earlier right after activeMode so score discounting and UI tags share one memoized result)

  const buildChecklistAndPlainSummary = (
    sig: RadarSignalItem
  ): { plainSummary: string; checklist: RadarChecklistItem[] } => {
    const setup = sig.tradeSetup;
    const isLong = setup?.direction === 'BUY' || sig.kind === 'LONG_OPPORTUNITY' || sig.kind === 'ADD_ZONE_READY';
    const isShort = setup?.direction === 'SELL' || sig.kind === 'SHORT_OPPORTUNITY';
    const items: RadarChecklistItem[] = [];

    // Dedicated Holding Management Checklist & Plain-Language Summary for REDUCE_RISK / PROFIT_PROTECT
    // (Never show misleading new-entry R:R checks like "0.79R < 1.0R" on a holding trim card!)
    if ((sig.kind === 'REDUCE_RISK' || sig.kind === 'PROFIT_PROTECT') && sig.holdingContext) {
      const hc = sig.holdingContext;
      const isShortHold = hc.side === 'SHORT';
      const pnlPctText =
        hc.unrealizedPnlPct !== null
          ? `${hc.unrealizedPnlPct >= 0 ? '+' : ''}${hc.unrealizedPnlPct.toFixed(2)}%`
          : '未知';
      const pnlUsdText =
        hc.unrealizedPnlUsd !== null && hc.unrealizedPnlUsd !== undefined
          ? ` (${hc.unrealizedPnlUsd >= 0 ? '+' : '-'}$${Math.abs(hc.unrealizedPnlUsd).toFixed(2)})`
          : '';
      const weightText =
        hc.positionWeightPct !== null && hc.positionWeightPct !== undefined
          ? `占总权益 ${hc.positionWeightPct.toFixed(1)}%`
          : `市值约 $${(hc.marketValueUsd ?? hc.quantity * currentPrice).toFixed(0)}`;
      const eqImpactText =
        hc.equityImpactPct !== null && hc.equityImpactPct !== undefined
          ? `，影响总权益 ${hc.equityImpactPct >= 0 ? '+' : ''}${hc.equityImpactPct.toFixed(2)}%`
          : '';

      // 1. Holding & Exposure Weight Check
      items.push({
        status:
          sig.kind === 'PROFIT_PROTECT'
            ? 'PASS'
            : hc.positionWeightPct !== null && hc.positionWeightPct !== undefined && hc.positionWeightPct >= 18
              ? 'WARN'
              : 'PASS',
        label: '持仓与仓位占比',
        detail: `当前${isShortHold ? '空仓' : '多仓'} ${hc.quantity} 份（${weightText}），均价 ${
          hc.avgCostPrice !== null ? hc.avgCostPrice.toFixed(precision) : '—'
        }，浮盈亏 ${pnlPctText}${pnlUsdText}${eqImpactText}`,
      });

      // 2. Historical Order & Trim Cooldown Audit
      const hasHistoryTrim = Boolean(hc.lastTrimTimeSec && hc.lastTrimPrice);
      const hrsAgo = hc.lastTrimTimeSec ? Math.max(1, Math.round((nowSec - hc.lastTrimTimeSec) / 3600)) : null;
      items.push({
        status: hasHistoryTrim ? 'WAIT' : 'PASS',
        label: '历史加减仓核验',
        detail: hasHistoryTrim
          ? `近 ${hrsAgo}h 曾于 ${hc.lastTrimPrice!.toFixed(precision)} 减仓${hc.lastTrimQty ? ` ${hc.lastTrimQty} 份` : ''}（近72h共 ${hc.recentTrimCount72h ?? 1} 次），因价格再度破位触发二段减仓`
          : `近期无重复减仓记录且无大额在途${isShortHold ? '平空' : '卖出'}挂单，符合首次触发条件`,
      });

      // 3. Technical / Risk Trigger Condition
      items.push({
        status: sig.kind === 'PROFIT_PROTECT' ? 'PASS' : 'WARN',
        label: sig.kind === 'PROFIT_PROTECT' ? '阻力区锁利触发' : '破位 / 回撤触发条件',
        detail: sig.reasons.slice(0, 2).join('；') || sig.headline,
      });

      // 4. Recommended Position Sizing Plan (Trim Qty + Remaining Qty + Hard Exit)
      const trimQty = hc.suggestedTrimQty ?? 0;
      const remQty = hc.remainingQty ?? Math.max(0, Number((hc.quantity - trimQty).toFixed(4)));
      const targetWtText =
        hc.targetWeightPct !== null && hc.targetWeightPct !== undefined
          ? `（仓位降至 ${hc.targetWeightPct.toFixed(1)}%）`
          : '';
      const exitFloor = hc.hardExitPrice ?? hc.breakevenStopPrice ?? hc.recoveryLevel;
      items.push({
        status: 'PASS',
        label: '推荐仓位调整方案',
        detail:
          sig.kind === 'PROFIT_PROTECT'
            ? `先${isShortHold ? '平空' : '卖出'} ${trimQty} 份 (${hc.suggestedTrimPct ?? 50}%，落袋 ~$${(hc.releasedCapitalUsd ?? 0).toFixed(0)})，保留 ${remQty} 份${targetWtText}并推保本止损至 ${exitFloor ? exitFloor.toFixed(precision) : '成本位'}`
            : `建议${isShortHold ? '平空' : '卖出'} ${trimQty} 份 (${hc.suggestedTrimPct ?? 30}%，释放 ~$${(hc.releasedCapitalUsd ?? 0).toFixed(0)})，留仓 ${remQty} 份${targetWtText}；${
                exitFloor ? `${isShortHold ? '站上' : '跌破'} ${exitFloor.toFixed(precision)} 彻底离场` : '严控回撤'
              }`,
      });

      const plainSummary =
        sig.kind === 'PROFIT_PROTECT'
          ? `当前${isShortHold ? '空单' : '多单'}浮盈 ${pnlPctText}${pnlUsdText}（${weightText}）且已进入强压力区，建议先止盈 ${trimQty} 份 (${hc.suggestedTrimPct ?? 50}%)，剩余 ${remQty} 份推保本至 ${exitFloor ? exitFloor.toFixed(precision) : '成本位'}。`
          : `当前持仓 ${hc.quantity} 份（${weightText}，浮亏 ${pnlPctText}${pnlUsdText}），已核验历史订单未重复触发；建议先减仓 ${trimQty} 份 (${hc.suggestedTrimPct ?? 30}%，释放 ~$${(hc.releasedCapitalUsd ?? 0).toFixed(0)})，留仓 ${remQty} 份${targetWtText}，若${isShortHold ? '突破' : '跌破'} ${exitFloor ? exitFloor.toFixed(precision) : '风控线'} 则清仓止损。`;

      return { plainSummary, checklist: items.slice(0, 5) };
    }

    // 1. Trend & Mode Core Rule Check
    if (activeMode === 'ICT_PRICE_ACTION') {
      const biasMatch = (isLong && ict.bias === 'BULLISH') || (isShort && ict.bias === 'BEARISH');
      items.push({
        status: biasMatch ? 'PASS' : 'WAIT',
        label: '纯 ICT 结构方向',
        detail:
          ict.bias === 'BULLISH'
            ? `结构看涨${recentBullStruct ? ' · 近期出现看涨突破' : ''}`
            : ict.bias === 'BEARISH'
              ? `结构看跌${recentBearStruct ? ' · 近期出现看跌跌破' : ''}`
              : '结构震荡，等待明确 BOS/CHoCH 突破',
      });
    } else if (activeMode === 'MA_ONLY') {
      const maAligned = (isLong && maBullish && aboveSlowMa) || (isShort && maBearish && belowSlowMa);
      items.push({
        status: maAligned ? 'PASS' : 'WAIT',
        label: `双均线趋势 (${strategyConfig.maType}${strategyConfig.fastPeriod}/${strategyConfig.slowPeriod})`,
        detail: maBullish
          ? `快线在慢线上方${freshGoldenCross ? '（刚金叉）' : '，多头顺势'}`
          : maBearish
            ? `快线在慢线下方${freshDeathCross ? '（刚死叉）' : '，空头压制'}`
            : '均线缠绕，等待金叉/死叉方向确认',
      });
    } else if (activeMode === 'ORB_VWAP') {
      const orbAligned = (isLong && maBullish) || (isShort && maBearish);
      items.push({
        status: orbAligned ? 'PASS' : 'WAIT',
        label: `ORB(${strategyConfig.orbMinutes ?? 30}m) + VWAP 日内突破`,
        detail: isLong
          ? '等待开盘静默窗口结束后站稳 VWAP 并放量突破开盘区间高点'
          : '等待开盘静默窗口结束后跌破 VWAP 与开盘区间低点',
      });
    } else if (activeMode === 'CONNORS_RSI2') {
      const trendOk = ema200Now === null ? maBullish : currentPrice > ema200Now;
      items.push({
        status: trendOk ? 'PASS' : 'WARN',
        label: `Connors RSI(2)<${strategyConfig.rsiOversold ?? 10} · SMA200 顺势`,
        detail:
          ema200Now !== null
            ? currentPrice > ema200Now
              ? `价格位于长期均线 (${ema200Now.toFixed(precision)}) 之上，仅在 RSI(2) 极端超卖时低吸，反弹站上 SMA(5) 止盈`
              : `价格跌破长期均线 (${ema200Now.toFixed(precision)})，禁止左侧抄底`
            : '等待 RSI(2) 极端超卖回调触发均值回归买点',
      });
    } else if (activeMode === 'EWMAC_VOL_TARGET') {
      const momAligned = (isLong && maBullish) || (isShort && maBearish);
      items.push({
        status: momAligned ? 'PASS' : 'WAIT',
        label: `EWMAC 波动率动量 (目标波动 ${strategyConfig.targetVolPct ?? 20}%)`,
        detail: maBullish
          ? '多周期波动率标准化动量偏多，仓位严格按实现波动率反比缩放'
          : '动量预测转弱或偏空，控制仓位或等待正向动量恢复',
      });
    } else if (activeMode === 'SWING_VOL_TREND') {
      const breakoutOk = (isLong && (keltnerBullBreak || (maBullish && aboveSlowMa))) || (isShort && (keltnerBearBreak || (maBearish && belowSlowMa)));
      items.push({
        status: breakoutOk ? 'PASS' : 'WAIT',
        label: '波动率通道 & 趋势',
        detail: keltnerBullBreak
          ? `已放量突破上轨 ${keltnerUpper.toFixed(precision)}，启动吊灯跟踪`
          : keltnerBearBreak
            ? `跌破下轨 ${keltnerLower.toFixed(precision)}，趋势转弱`
            : `仍在通道 (${keltnerLower.toFixed(precision)}–${keltnerUpper.toFixed(precision)}) 内蓄势`,
      });
    } else {
      // INTRADAY_ICT_SNIPER or MA_ICT_CONFLUENCE
      const emaAligned =
        ema200Now === null
          ? isLong
            ? maBullish
            : maBearish
          : isLong
            ? htfEma200Bullish
            : htfEma200Bearish;
      items.push({
        status: emaAligned ? 'PASS' : isSniperMode ? 'WARN' : 'WAIT',
        label: isSniperMode ? 'EMA200 顺势锁' : '趋势共振方向',
        detail:
          ema200Now !== null
            ? currentPrice >= ema200Now
              ? `现价站稳大周期均线 (${ema200Now.toFixed(precision)}) 上方，主趋势偏多`
              : `现价处于大周期均线 (${ema200Now.toFixed(precision)}) 下方，主趋势偏空`
            : maBullish
              ? '短中均线多头排列，方向偏多'
              : '短中均线偏空，注意反弹压力',
      });
    }

    // 2. Entry Location & Patience Check
    if (setup) {
      const distPct = currentPrice > 0 ? (Math.abs(currentPrice - setup.entryPrice) / currentPrice) * 100 : 0;
      if (setup.entryMode === 'MOMENTUM_BREAKOUT' && setup.breakoutContext) {
        const bc = setup.breakoutContext;
        items.push({
          status: 'PASS',
          label: '蓄力点火突破（豁免溢价锁）',
          detail: `前12根布林收口蓄力 (${Math.round(bc.squeezeRatio * 100)}%)，放量 ${bc.breakoutVolumeRatio.toFixed(1)}x 突破 ${bc.necklinePrice.toFixed(precision)}，偏离仅 ${bc.distanceFromNecklineAtr.toFixed(2)}×ATR（≤0.8×ATR 允许现价跟进）`,
        });
      } else if (setup.entryMode === 'PULLBACK_LIMIT') {
        items.push({
          status: 'WAIT',
          label: distPct <= 0.35 ? '临近计划区（待确认）' : '入场位置（防追高）',
          detail:
            distPct <= 0.35
              ? `已接近 ${setup.entryPrice.toFixed(precision)}（偏离 ${distPct.toFixed(2)}%），但靠近不等于确认，须等收盘/收复确认后再执行`
              : setup.aggressiveEntryTier
                ? `稳健档等回踩 ${setup.entryPrice.toFixed(precision)}（-${distPct.toFixed(2)}%）；怕踏空可切换激进顺势档贴 EMA9 (${setup.aggressiveEntryTier.entryPrice.toFixed(precision)}) 浅接`
                : `现价偏离理想回踩位 ${distPct.toFixed(2)}%，耐心等跌到 ${setup.entryPrice.toFixed(precision)} 再接，不市价追单`,
        });
      } else {
        items.push({
          status: 'PASS',
          label: '入场位置合理',
          detail: `当前靠近参考位 ${setup.entryPrice.toFixed(precision)}（${setup.entryBasis ?? '结构支撑/阻力带'}）`,
        });
      }

      // 3. TP1 Headroom & R:R Check
      const tp1R = setup.tp1Rr ?? setup.riskRewardRatio;
      items.push({
        status: tp1R >= 1.0 ? 'PASS' : tp1R >= 0.8 ? 'WAIT' : 'WARN',
        label: '第一止盈空间',
        detail:
          tp1R >= 1.0
            ? `第一目标 ${setup.tp1Price ? setup.tp1Price.toFixed(precision) : setup.targetPrice.toFixed(precision)} 盈亏比 ${tp1R.toFixed(2)}R（综合 ${setup.riskRewardRatio.toFixed(2)}R），空间充足`
            : `前方阻力偏近，第一目标仅 ${tp1R.toFixed(2)}R（< 1.0R），建议轻仓或等更深回踩`,
      });
    }

    // 4. Strategy Backtest Expectancy & Risk / MTF / Orderbook / Macro Check
    if (sig.negativeExpectancy && activeBench) {
      items.push({
        status: 'WARN',
        label: '策略回测负期望',
        detail: `该标的当前策略历史 PF ${activeBench.profitFactor.toFixed(2)} (< 1.0) · 胜率 ${activeBench.winRatePct.toFixed(0)}% (${activeBench.totalTrades}笔)，评分已按 0.6× 折算并封顶 50 分，不建议直接跟单`,
      });
    } else if ((sig.scoreBreakdown?.highPfBonus ?? 0) > 0 && activeBench) {
      items.push({
        status: 'PASS',
        label: '策略回测高适配',
        detail: `历史回测 PF ${activeBench.profitFactor.toFixed(2)} · 胜率 ${activeBench.winRatePct.toFixed(0)}% (${activeBench.totalTrades}笔)，已额外加分 +${sig.scoreBreakdown!.highPfBonus}`,
      });
    }

    if (overlayVerdict.pauseShortTermLimits) {
      items.push({
        status: 'WARN',
        label: '宏观静默避险',
        detail: `${macroEventLabel || '重大宏观事件'}临近，暂停新挂短线单，防双向扫止损`,
      });
    } else if (setup?.mtfConstraint?.stopHuntRisk) {
      items.push({
        status: 'WARN',
        label: `${setup.mtfConstraint.higherTimeframe} 扫损风险（仅观察）`,
        detail: `存在经典扫止损流动性位，当前仅观察，须等扫损后重新收复确认再重新评估`,
      });
    } else if (setup?.mtfConstraint) {
      items.push({
        status: 'WARN',
        label: `${setup.mtfConstraint.higherTimeframe} 跨周期警戒`,
        detail: `大周期处于${setup.mtfConstraint.higherPremiumPct >= 65 ? `高位 (${setup.mtfConstraint.higherPremiumPct}%)` : `低位 (${setup.mtfConstraint.higherPremiumPct}%)`}，谨防洗盘扫损`,
      });
    } else if (orderbookTag) {
      const obThinWarning = orderbookTag.includes('偏薄') && isLong;
      items.push({
        status: obThinWarning ? 'WARN' : 'PASS',
        label: '盘口流动性状态',
        detail: orderbookTag,
      });
    } else if (sig.kind === 'REDUCE_RISK' || sig.kind === 'PROFIT_PROTECT') {
      items.push({
        status: 'WARN',
        label: '持仓风控触发',
        detail: sig.headline,
      });
    }

    // Plain-Chinese 1-sentence summary (no raw jargon walls)
    let plainSummary = sig.summary;
    if (sig.kind === 'LONG_OPPORTUNITY' && setup) {
      if (setup.entryMode === 'MOMENTUM_BREAKOUT' && setup.breakoutContext) {
        const bc = setup.breakoutContext;
        plainSummary = `窄幅布林收口蓄力后刚刚放量 ${bc.breakoutVolumeRatio.toFixed(1)}x 突破 ${bc.necklinePrice.toFixed(precision)} 颈线（偏离仅 ${bc.distanceFromNecklineAtr.toFixed(2)}×ATR），已豁免溢价禁追锁，可直接现价跟进；止损紧贴起爆阳线底部 ${setup.stopLossPrice.toFixed(precision)}，涨到 ${(setup.tp1Price ?? setup.targetPrice).toFixed(precision)} 先落袋一半。`;
      } else {
        const waitClause =
          setup.entryMode === 'PULLBACK_LIMIT'
            ? setup.aggressiveEntryTier
              ? `但现在价格偏高，稳健可等回踩 ${setup.entryPrice.toFixed(precision)} 挂单，怕踏空也可切换激进贴 EMA9 (${setup.aggressiveEntryTier.entryPrice.toFixed(precision)}) 浅接`
              : `但现在价格偏高，别追多，等回踩到 ${setup.entryPrice.toFixed(precision)} 附近再挂单低吸`
            : `价格已靠近 ${setup.entryPrice.toFixed(precision)} 支撑带，可按计划分批参与`;
        const riskClause = setup.mtfConstraint
          ? `核心风险是上方 ${setup.mtfConstraint.higherTimeframe} 周期偏高易洗盘，跌破 ${setup.stopLossPrice.toFixed(precision)} 必须止损`
          : `跌破 ${setup.stopLossPrice.toFixed(precision)} 严格止损，涨到 ${(setup.tp1Price ?? setup.targetPrice).toFixed(precision)} 先落袋一半`;
        plainSummary = `大方向偏多，${waitClause}；${riskClause}。`;
      }
    } else if (sig.kind === 'SHORT_OPPORTUNITY' && setup) {
      const waitClause =
        setup.entryMode === 'PULLBACK_LIMIT'
          ? `耐心等反抽到 ${setup.entryPrice.toFixed(precision)} 阻力位再轻仓试空`
          : `当前处于反抽承压位 ${setup.entryPrice.toFixed(precision)}，避免低位追空`;
      plainSummary = `短线转弱偏空，${waitClause}；站上 ${setup.stopLossPrice.toFixed(precision)} 立即止损，看 ${(setup.tp1Price ?? setup.targetPrice).toFixed(precision)} 分批落袋。`;
    } else if (sig.kind === 'ADD_ZONE_READY' && setup) {
      plainSummary = `已接近左侧分批低吸区 ${setup.entryPrice.toFixed(precision)}，适合现货或波段分批接货；若有效跌破 ${setup.stopLossPrice.toFixed(precision)} 则放弃补仓。`;
    } else if (sig.kind === 'REDUCE_RISK') {
      plainSummary = `当前持仓风险偏高且走势转弱，建议先按计划减仓降风险，保住本金优先。`;
    } else if (sig.kind === 'PROFIT_PROTECT') {
      plainSummary = `持仓已有可观浮盈且短线靠近压力区，建议先落袋一部分并把剩余仓位止损推到保本位。`;
    } else if (sig.kind === 'ANOMALY_MOVE') {
      plainSummary =
        volumeSpikeRatio >= 1.35
          ? `盘面突然放量异动（${volumeSpikeRatio.toFixed(1)}x 均量），先切图确认真假突破，不要情绪化追单。`
          : `结构位置出现关键异动（当前量能 ${volumeSpikeRatio.toFixed(1)}x 均量），先切图核对支撑/阻力得失，耐心等放量确认再动手。`;
    }

    return { plainSummary, checklist: items.slice(0, 5) };
  };

  // Finalize signal annotations:
  // 1) Equity closed-session tagging (休市复盘 -> excluded from active badge count)
  // 2) Proximity Strike-Zone Heating (<= 0.35% from PULLBACK_LIMIT entry -> 🔥 临近击球区)
  // 3) Macro blackout pause warning on intraday setups
  // 4) Plain-Chinese summary + Pilot Checklist + Active Strategy Live Benchmark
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
        sig.actionability = 'WATCH_ONLY';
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
      // Proximity <= 0.35% is only a proximity cue (never confirmation, never upgrades severity, never fires on WATCH_ONLY / stopHuntRisk)
      const inStrikeZone = Boolean(
        isPullbackEntry &&
          sig.actionability === 'ACTIONABLE' &&
          !sig.tradeSetup?.mtfConstraint?.stopHuntRisk &&
          strikeDistPct !== undefined &&
          strikeDistPct <= 0.35 &&
          !equitySession.closed
      );
      const { plainSummary, checklist } = buildChecklistAndPlainSummary(sig);
      return {
        ...sig,
        telemetry,
        strategyProfileId: strategyProfile?.id,
        strategyProfileName: strategyProfile?.name,
        strategySlot: strategyProfile?.slot,
        strategyMode: activeMode,
        plainSummary,
        checklist,
        strategyBenchmark: activeBench
          ? {
              winRatePct: activeBench.winRatePct,
              profitFactor: activeBench.profitFactor,
              totalTrades: activeBench.totalTrades,
              totalReturnPct: activeBench.totalReturnPct,
            }
          : undefined,
        marketClosed: equitySession.closed,
        marketSessionNote: equitySession.note,
        inStrikeZone,
        strikeDistancePct: strikeDistPct,
        severity: sig.severity,
      };
    });

  return {
    symbol,
    signals: finalizedSignals,
    addPlan,
    shortCandidate,
    longCandidate,
    telemetry,
  };
}

export interface StrategyChecklistSnapshot {
  symbol: SymbolId;
  timeframe: Timeframe;
  strategyMode: StrategyMode;
  currentPrice: number;
  signalFired: boolean;
  signalKind: RadarSignalItem['kind'] | 'WAIT_OBSERVE';
  actionability: RadarSignalActionability;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  canPrefill: boolean;
  canProject: boolean;
  score: number;
  plainSummary: string;
  checklist: RadarChecklistItem[];
  tradeSetup?: RadarSignalItem['tradeSetup'];
  strategyBenchmark?: RadarSignalItem['strategyBenchmark'];
}

/**
 * Evaluates a symbol & timeframe under a specific strategyMode and ALWAYS returns
 * a plain-Chinese summary + 3–5 item Pilot Checklist (even when no signal fires),
 * powering the `explain_strategy_checklist` Agent/MCP tool and diagnostics UI.
 */
export function buildStrategyChecklistSnapshot(
  input: EvaluateSymbolRadarInput
): StrategyChecklistSnapshot {
  const evalRes = evaluateSymbolRadar(input);
  const topSignal =
    evalRes.signals.find((s) => s.kind === 'LONG_OPPORTUNITY' || s.kind === 'SHORT_OPPORTUNITY') ??
    evalRes.signals[0];

  const strategyMode: StrategyMode = input.strategyConfig.strategyMode ?? 'MA_ICT_CONFLUENCE';
  const lastCandle = input.candles[input.candles.length - 1];
  const currentPrice = input.livePrice ?? lastCandle?.close ?? 0;

  if (topSignal) {
    const actionability = resolveSignalActionability(topSignal);
    const canPrefill = isSignalActionableForOrder(topSignal);
    const canProject = Boolean(buildProjectionFromRadarSignal(topSignal));
    const direction: 'LONG' | 'SHORT' | 'NEUTRAL' =
      topSignal.signalDirection ??
      (topSignal.tradeSetup?.direction === 'BUY'
        ? 'LONG'
        : topSignal.tradeSetup?.direction === 'SELL'
          ? 'SHORT'
          : 'NEUTRAL');
    return {
      symbol: input.symbol,
      timeframe: input.timeframe,
      strategyMode,
      currentPrice: topSignal.currentPrice,
      signalFired: actionability === 'ACTIONABLE' || actionability === 'HOLDING_MANAGEMENT',
      signalKind: topSignal.kind,
      actionability,
      direction,
      canPrefill,
      canProject,
      score: topSignal.score,
      plainSummary: topSignal.plainSummary ?? topSignal.summary,
      checklist: topSignal.checklist ?? [],
      tradeSetup: canProject ? topSignal.tradeSetup : undefined,
      strategyBenchmark: topSignal.strategyBenchmark,
    };
  }

  const closes = input.candles.map((c) => c.close);
  const fastMa = (input.strategyConfig.maType === 'SMA' ? calculateSMA : calculateEMA)(
    closes,
    input.strategyConfig.fastPeriod
  );
  const slowMa = (input.strategyConfig.maType === 'SMA' ? calculateSMA : calculateEMA)(
    closes,
    input.strategyConfig.slowPeriod
  );
  const ema200 = calculateEMA(closes, 200);
  const ict = analyzeIctPriceAction(input.candles, {
    swingLookback: input.strategyConfig.ictSwingLookback ?? 3,
  });
  const idx = closes.length - 1;
  const f = fastMa[idx];
  const s = slowMa[idx];
  const e200 = ema200[idx];
  const precision = getSymbolMeta(input.symbol).precision;
  const bench =
    input.candles.length >= 40
      ? getActiveStrategyBenchmark(input.symbol, input.timeframe, input.candles, strategyMode, input.strategyConfig)
      : null;

  const checklist: RadarChecklistItem[] = [];
  if (strategyMode === 'ICT_PRICE_ACTION') {
    checklist.push({
      status: ict.bias === 'RANGING' ? 'WAIT' : 'PASS',
      label: 'ICT 市场结构',
      detail: `当前结构偏向 ${ict.bias === 'BULLISH' ? '看涨' : ict.bias === 'BEARISH' ? '看跌' : '震荡中性'}`,
    });
    const noTradeFresh = resolveFreshIctZones(ict, idx);
    checklist.push({
      status: noTradeFresh.freshBullishObs.length + noTradeFresh.freshBullishFvgs.length > 0 ? 'PASS' : 'WAIT',
      label: '未消耗新鲜 OB / FVG 区域',
      detail: `多头新鲜区 ${noTradeFresh.freshBullishObs.length} OB / ${noTradeFresh.freshBullishFvgs.length} FVG，空头新鲜区 ${noTradeFresh.freshBearishObs.length} OB / ${noTradeFresh.freshBearishFvgs.length} FVG`,
    });
  } else if (strategyMode === 'ORB_VWAP') {
    checklist.push({
      status: 'WAIT',
      label: `ORB(${input.strategyConfig.orbMinutes ?? 30}m) + 日内 VWAP`,
      detail: '开盘观察期内禁止入场，仅在收盘突破开盘区间且站稳 VWAP 时顺势触发',
    });
  } else if (strategyMode === 'CONNORS_RSI2') {
    checklist.push({
      status: e200 !== null ? (currentPrice > e200 ? 'PASS' : 'WARN') : 'WAIT',
      label: 'SMA(200) 牛熊过滤 + RSI(2) 极值',
      detail:
        e200 !== null
          ? `现价 ${currentPrice.toFixed(precision)} vs 长期均线 ${e200.toFixed(precision)} · 等待 RSI(2)<${input.strategyConfig.rsiOversold ?? 10}`
          : '等待足够 K 线并监控 RSI(2) 极端超卖',
    });
  } else if (strategyMode === 'EWMAC_VOL_TARGET') {
    checklist.push({
      status: f !== null && s !== null && Math.abs(f - s) / Math.max(s, 1e-8) > 0.002 ? 'PASS' : 'WAIT',
      label: `EWMAC(16/64 + 32/128) · 目标波动率 ${input.strategyConfig.targetVolPct ?? 20}%`,
      detail: '等待波动率标准化动量预测达到 ±5 以上触发顺势建仓',
    });
  } else if (strategyMode === 'MA_ONLY') {
    checklist.push({
      status: f !== null && s !== null && Math.abs(f - s) / Math.max(s, 1e-8) > 0.002 ? 'PASS' : 'WAIT',
      label: `双均线 (${input.strategyConfig.maType}${input.strategyConfig.fastPeriod}/${input.strategyConfig.slowPeriod})`,
      detail: f !== null && s !== null ? `快线 ${f.toFixed(precision)} vs 慢线 ${s.toFixed(precision)}` : '均线数据不足',
    });
  } else {
    checklist.push({
      status: e200 !== null ? (currentPrice >= e200 ? 'PASS' : 'WARN') : 'WAIT',
      label: 'EMA200 大趋势过滤',
      detail: e200 !== null ? `现价 ${currentPrice.toFixed(precision)} vs EMA200 ${e200.toFixed(precision)}` : 'K线不足 200 根',
    });
    checklist.push({
      status: ict.bias === 'RANGING' ? 'WAIT' : 'PASS',
      label: 'ICT 结构与区间位置',
      detail: `结构 ${ict.bias} · 当前位于交易区间 ${Math.round(ict.dealingRange?.currentPricePct ?? 50)}%`,
    });
  }
  checklist.push({
    status: 'WAIT',
    label: '触发阈值检查',
    detail: '尚未达到高胜率开仓共振或盈亏比条件，建议空仓耐心等待回踩或突破确认',
  });

  return {
    symbol: input.symbol,
    timeframe: input.timeframe,
    strategyMode,
    currentPrice,
    signalFired: false,
    signalKind: 'WAIT_OBSERVE',
    actionability: 'NO_TRADE',
    direction: 'NEUTRAL',
    canPrefill: false,
    canProject: false,
    score: 0,
    plainSummary: `当前 ${input.symbol} (${input.timeframe}) 暂未满足「${strategyMode}」的高确定性触发条件，先空仓观察，等待更清晰的结构确认或回踩位置。`,
    checklist,
    strategyBenchmark: bench
      ? {
          winRatePct: bench.winRatePct,
          profitFactor: bench.profitFactor,
          totalTrades: bench.totalTrades,
          totalReturnPct: bench.totalReturnPct,
        }
      : undefined,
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
  const telemetryBySymbol: Record<SymbolId, SymbolQuantTelemetry> = {};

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
    telemetryBySymbol[item.symbol] = evalRes.telemetry;
    telemetryBySymbol[symKey] = evalRes.telemetry;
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

  // Enrich every signal with OpportunityQualityProfile (lifecycle, 6-bucket classification,
  // PF/sample-count honesty, RS vs QQQ/SPY, ATR distance, same-symbol conflict & resonance).
  const qqqItem = items.find((i) => i.symbol.toUpperCase() === 'QQQ.US' || i.symbol.toUpperCase().startsWith('QQQ'));
  const spyItem = items.find((i) => i.symbol.toUpperCase() === 'SPY.US' || i.symbol.toUpperCase().startsWith('SPY'));
  const benchmarkChange24hPct = {
    qqq: qqqItem?.change24hPct ?? null,
    spy: spyItem?.change24hPct ?? null,
  };
  const signalsBySymbol = new Map<string, RadarSignalItem[]>();
  for (const s of allSignals) {
    const key = s.symbol.toUpperCase();
    const arr = signalsBySymbol.get(key) ?? [];
    arr.push(s);
    signalsBySymbol.set(key, arr);
  }
  const scanNowSec = nowSec ?? Math.floor(Date.now() / 1000);
  for (const sig of allSignals) {
    const profile = evaluateOpportunityQuality({
      signal: sig,
      benchmarkChange24hPct,
      allSignalsForSymbol: signalsBySymbol.get(sig.symbol.toUpperCase()) ?? [],
      nowSec: scanNowSec,
    });
    sig.opportunityProfile = profile;
    // Enforce PF=0 / invalidated honesty: never present an invalidated or PF=0 signal as ACTIONABLE!
    if (
      profile.lifecycleState === 'INVALIDATED' &&
      sig.kind !== 'REDUCE_RISK' &&
      sig.kind !== 'PROFIT_PROTECT' &&
      sig.actionability === 'ACTIONABLE'
    ) {
      sig.actionability = 'WATCH_ONLY';
      sig.actionLabel = '已降级观察（样本/PF或结构未达标）';
    }
  }

  allSignals.sort(
    (a, b) =>
      Number(Boolean(a.marketClosed)) - Number(Boolean(b.marketClosed)) ||
      (RADAR_BUCKET_META[a.opportunityProfile?.bucket ?? 'WAITING_PULLBACK']?.priority ?? 5) -
        (RADAR_BUCKET_META[b.opportunityProfile?.bucket ?? 'WAITING_PULLBACK']?.priority ?? 5) ||
      Number(Boolean(b.inStrikeZone)) - Number(Boolean(a.inStrikeZone)) ||
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      b.score - a.score ||
      KIND_RANK[b.kind] - KIND_RANK[a.kind]
  );

  const reduceCount = allSignals.filter((s) => s.kind === 'REDUCE_RISK').length;
  const shortCount = shortCandidates.length;
  const longCount = longCandidates.length;
  const anomalyCount = allSignals.filter((s) => s.kind === 'ANOMALY_MOVE').length;

  const summaryText =
    allSignals.length === 0
      ? `已采集 ${items.length} 个主流与持仓标的量化传感器矩阵，当前暂无极值偏离或结构异动。`
      : `已采集 ${items.length} 个标的多空传感器：持仓预警 ${reduceCount} · 多头结构 ${longCount} · 空头结构 ${shortCount} · 极值异动 ${anomalyCount}。`;

  return {
    scannedAt: Math.floor(Date.now() / 1000),
    timeframe,
    scannedSymbols: items.map((i) => i.symbol),
    signals: allSignals,
    addPlans,
    rotationShortCandidates: shortCandidates.slice(0, 6),
    rotationLongCandidates: longCandidates.slice(0, 6),
    summaryText,
    telemetryBySymbol,
  };
}
