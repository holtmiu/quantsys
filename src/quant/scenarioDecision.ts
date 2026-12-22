import { describeInstrument } from './instrument.ts';
import { isPerpetualSymbol } from './marketGenerator.ts';
import { calculateEMA } from './indicators.ts';
import type {
  Candle,
  MarketType,
  RadarSignalItem,
  SymbolId,
  Timeframe,
} from './types.ts';

export type HoldingIntent = 'INTRADAY' | 'SWING';
export type ExecutionStyle = 'LEFT_PROBE' | 'RECLAIM_CONFIRM' | 'BREAKOUT_CONFIRM';
export type ScenarioId = 'STRONG_PULLBACK_LONG' | 'RECLAIM_AFTER_BREAKDOWN' | 'OBSERVE_WAIT';

export type ScenarioDecisionStatus =
  | 'IN_PLAN_ZONE'
  | 'AWAY_WAIT_PULLBACK'
  | 'WAIT_RECLAIM'
  | 'OBSERVE_ONLY'
  | 'INVALIDATED';

export type ObserveReasonCode =
  | 'EMPTY_SIGNALS'
  | 'ANOMALY_ONLY'
  | 'WATCH_ONLY'
  | 'NO_TRADE'
  | 'INVALIDATED'
  | 'EXPIRED'
  | 'POSITION_MANAGEMENT_ONLY'
  | 'STALE_DATA'
  | 'MISSING_PRICE_OR_DIRECTION'
  | 'MARKET_MISMATCH'
  | 'VENUE_MISMATCH'
  | 'TIMEFRAME_MISMATCH'
  | 'INVALID_GEOMETRY'
  | 'STOP_HUNT_RISK'
  | 'RISK_BLOCKED';

export interface PlanGeometry {
  direction: 'LONG' | 'SHORT';
  zoneLow: number;
  zoneHigh: number;
  referenceEntryPrice: number;
  referenceSource: string;
  stopLossPrice: number;
  tp1Price: number;
  tp2Price?: number;
}

export interface EntryDeviationEvaluation {
  applicable: boolean;
  inapplicableReason: string | null;
  direction: 'LONG' | 'SHORT';
  originalZoneLow: number;
  originalZoneHigh: number;
  referenceEntryPrice: number;
  referenceSource: string;
  proposedEntryPrice: number;
  stopLossPrice: number;
  tp1Price: number;
  originalRiskPerUnit: number | null;
  proposedRiskPerUnit: number | null;
  originalRewardPerUnit: number | null;
  proposedRewardPerUnit: number | null;
  originalRr: number | null;
  proposedRr: number | null;
  perUnitRiskChangePct: number | null;
  isOutsidePlanZone: boolean;
  isSignificantDeviation: boolean;
  summaryLine: string;
  preCostSimulation: {
    label: string;
    totalRiskUsd: number | null;
    totalRewardUsd: number | null;
  };
  postCostEstimate: {
    available: boolean;
    normalizedQty: number;
    feeUsd: number | null;
    slippageUsd: number | null;
    totalRiskUsd: number | null;
    totalRewardUsd: number | null;
    netRr: number | null;
    missingParams: string[];
  };
}

export interface ScenarioIndicatorEvidence {
  label: string;
  value: string;
  chartLevelPrice?: number;
  chartZone?: { low: number; high: number; label: string };
}

export interface StyleComparisonPreview {
  style: ExecutionStyle;
  styleLabel: string;
  allowedInCurrentState: boolean;
  actionSummary: string;
  triggerCondition: string;
}

export interface ScenarioDecisionSnapshot {
  decisionId: string;
  planId: string;
  version: number;
  isSyntheticDemo: boolean;
  hasExecutablePlan: boolean;
  canProjectOnChart: boolean;
  observeReasonCode?: ObserveReasonCode | null;
  sourceSignalId?: string | null;
  sourceMarketType?: MarketType;
  instrumentKey: string;
  symbol: SymbolId;
  exchange: string;
  productLabel: string;
  quoteCurrency: string;
  holdingIntent: HoldingIntent;
  holdingIntentLabel: string;
  scenarioId: ScenarioId;
  scenarioLabel: string;
  direction: 'LONG' | 'SHORT' | null;
  style: ExecutionStyle;
  styleLabel: string;
  status: ScenarioDecisionStatus;
  bullishBias: 'BULLISH' | 'NEUTRAL' | 'BEARISH';
  actionHeadline: string;
  oneLineConclusion: string;
  strongestSupport: string;
  strongestCounterEvidence: string;
  nextCondition: string;
  invalidationCondition: string;
  invalidationReason?: string;
  canPrefillNewEntry: boolean;
  canCreateEntryAlert: boolean;
  allowExitAndProtection: boolean;
  decisionTimeframe: Timeframe;
  triggerTimeframe: Timeframe;
  chartTimeframe: Timeframe;
  marketTimeUtcSec: number;
  marketTimeBeijing: string;
  tradingSessionLabel: string;
  currentPrice: number;
  plan: PlanGeometry | null;
  deviationSummary: EntryDeviationEvaluation | null;
  indicatorEvidence: ScenarioIndicatorEvidence[];
  styleComparisons: StyleComparisonPreview[];
  costDisclaimer: string;
}

export interface SyntheticDecisionDemoCase {
  id: string;
  label: string;
  shortTag: string;
  description: string;
  decision: ScenarioDecisionSnapshot;
}

export const EXECUTION_STYLE_LABELS: Record<ExecutionStyle, string> = {
  LEFT_PROBE: '左侧试仓',
  RECLAIM_CONFIRM: '回踩/收复确认',
  BREAKOUT_CONFIRM: '突破确认',
};

export const HOLDING_INTENT_LABELS: Record<HoldingIntent, string> = {
  INTRADAY: '日内',
  SWING: '中短线',
};

export function formatBeijingDateTime(epochSec: number): string {
  if (!Number.isFinite(epochSec) || epochSec <= 0) return '北京时间 —';
  try {
    const dt = new Date(epochSec * 1000);
    const fmt = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `北京时间 ${fmt.format(dt).replace(/\//g, '-')}`;
  } catch {
    const d = new Date((epochSec + 8 * 3600) * 1000);
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mi = String(d.getUTCMinutes()).padStart(2, '0');
    return `北京时间 ${mm}-${dd} ${hh}:${mi}`;
  }
}

function roundTo(val: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function alignQuantityFloor(rawQty: number, lotSize?: number): number {
  if (!Number.isFinite(rawQty) || rawQty <= 0) return 0;
  if (!lotSize || !Number.isFinite(lotSize) || lotSize <= 0) return rawQty;
  const steps = Math.floor(rawQty / lotSize + 1e-12);
  return Number((steps * lotSize).toFixed(8));
}

/**
 * Pure, immutable entry-deviation & R-multiple evaluator (1B).
 * - Long: risk = entry - stopLoss, reward = tp1 - entry
 * - Short: risk = stopLoss - entry, reward = entry - tp1
 * - NEVER mutates `plan.stopLossPrice` or `plan.tp1Price` when user alters entry!
 * - Returns `applicable: false` ("计划不适用") and `proposedRr: null` when entry crosses TP1 or SL is wrong-side.
 */
export function evaluateEntryDeviation(params: {
  plan: PlanGeometry;
  proposedEntryPrice: number;
  quantity?: number;
  contractMultiplier?: number;
  lotSize?: number;
  feeRate?: number;
  slippageBps?: number;
}): EntryDeviationEvaluation {
  const { plan, proposedEntryPrice } = params;
  const isLong = plan.direction === 'LONG';
  const refEntry = plan.referenceEntryPrice;
  const sl = plan.stopLossPrice;
  const tp1 = plan.tp1Price;

  const zoneLow = Math.min(plan.zoneLow, plan.zoneHigh);
  const zoneHigh = Math.max(plan.zoneLow, plan.zoneHigh);

  const origRisk = isLong ? refEntry - sl : sl - refEntry;
  const origReward = isLong ? tp1 - refEntry : refEntry - tp1;
  const propRisk = isLong ? proposedEntryPrice - sl : sl - proposedEntryPrice;
  const propReward = isLong ? tp1 - proposedEntryPrice : proposedEntryPrice - tp1;

  const isOutsidePlanZone =
    Number.isFinite(proposedEntryPrice) &&
    (proposedEntryPrice < zoneLow - 1e-9 || proposedEntryPrice > zoneHigh + 1e-9);

  // Direction & geometry sanity checks — forbid misleading R ratios
  let inapplicableReason: string | null = null;
  if (!Number.isFinite(proposedEntryPrice) || proposedEntryPrice <= 0) {
    inapplicableReason = '计划不适用：入场价格无效或缺失。';
  } else if (!Number.isFinite(sl) || sl <= 0 || !Number.isFinite(tp1) || tp1 <= 0) {
    inapplicableReason = '计划不适用：原计划缺少有效止损或第一目标参数。';
  } else if (propRisk <= 0) {
    inapplicableReason = isLong
      ? `计划不适用：多单止损 (${sl}) 不低于入场价 (${proposedEntryPrice})，止损方向错误。`
      : `计划不适用：空单止损 (${sl}) 不高于入场价 (${proposedEntryPrice})，止损方向错误。`;
  } else if (propReward <= 0) {
    inapplicableReason = isLong
      ? `计划不适用：入场价 (${proposedEntryPrice}) 已达到或超出原第一目标 (${tp1})，不再适用原计划。`
      : `计划不适用：入场价 (${proposedEntryPrice}) 已跌至或低于原第一目标 (${tp1})，不再适用原计划。`;
  }

  const originalRr =
    origRisk > 1e-9 && origReward > 1e-9 ? roundTo(origReward / origRisk, 2) : null;

  if (inapplicableReason) {
    return {
      applicable: false,
      inapplicableReason,
      direction: plan.direction,
      originalZoneLow: zoneLow,
      originalZoneHigh: zoneHigh,
      referenceEntryPrice: refEntry,
      referenceSource: plan.referenceSource,
      proposedEntryPrice,
      stopLossPrice: sl,
      tp1Price: tp1,
      originalRiskPerUnit: origRisk > 0 ? roundTo(origRisk, 4) : null,
      proposedRiskPerUnit: null,
      originalRewardPerUnit: origReward > 0 ? roundTo(origReward, 4) : null,
      proposedRewardPerUnit: null,
      originalRr,
      proposedRr: null,
      perUnitRiskChangePct: null,
      isOutsidePlanZone,
      isSignificantDeviation: true,
      summaryLine: inapplicableReason,
      preCostSimulation: {
        label: '仅用于模拟，未计成本',
        totalRiskUsd: null,
        totalRewardUsd: null,
      },
      postCostEstimate: {
        available: false,
        normalizedQty: 0,
        feeUsd: null,
        slippageUsd: null,
        totalRiskUsd: null,
        totalRewardUsd: null,
        netRr: null,
        missingParams: ['计划几何不适用'],
      },
    };
  }

  const proposedRr = roundTo(propReward / propRisk, 2);
  const perUnitRiskChangePct =
    origRisk > 1e-9 ? roundTo(((propRisk - origRisk) / origRisk) * 100, 1) : null;

  // Deviation is significant if outside zone AND adverse risk rose >= 10% or RR dropped >= 0.3R
  const adverseDeviation = isLong
    ? proposedEntryPrice > zoneHigh + 1e-9
    : proposedEntryPrice < zoneLow - 1e-9;
  const isSignificantDeviation =
    isOutsidePlanZone &&
    (adverseDeviation ||
      (perUnitRiskChangePct !== null && Math.abs(perUnitRiskChangePct) >= 10) ||
      (originalRr !== null && Math.abs(proposedRr - originalRr) >= 0.3));

  const missingParams: string[] = [];
  const rawQty = params.quantity;
  const mult = params.contractMultiplier ?? 1;
  const feeRate = params.feeRate;
  const slippageBps = params.slippageBps;

  if (rawQty === undefined || !Number.isFinite(rawQty) || rawQty <= 0) {
    missingParams.push('委托数量');
  }
  if (!Number.isFinite(mult) || mult <= 0) {
    missingParams.push('合约乘数');
  }
  if (feeRate === undefined || !Number.isFinite(feeRate) || feeRate < 0) {
    missingParams.push('手续费率');
  }

  const normalizedQty =
    rawQty !== undefined && Number.isFinite(rawQty) && rawQty > 0
      ? alignQuantityFloor(rawQty, params.lotSize)
      : 0;
  if (rawQty !== undefined && rawQty > 0 && normalizedQty <= 0) {
    missingParams.push('最小数量步长不足');
  }

  const preTotalRiskUsd =
    normalizedQty > 0 && mult > 0 ? roundTo(propRisk * normalizedQty * mult, 2) : null;
  const preTotalRewardUsd =
    normalizedQty > 0 && mult > 0 ? roundTo(propReward * normalizedQty * mult, 2) : null;

  let postCostAvailable = false;
  let feeUsd: number | null = null;
  let slippageUsd: number | null = null;
  let postRiskUsd: number | null = null;
  let postRewardUsd: number | null = null;
  let netRr: number | null = null;

  if (missingParams.length === 0 && normalizedQty > 0 && mult > 0 && feeRate !== undefined) {
    const notionalEntry = proposedEntryPrice * normalizedQty * mult;
    const notionalSl = sl * normalizedQty * mult;
    const notionalTp = tp1 * normalizedQty * mult;
    feeUsd = roundTo((notionalEntry + notionalSl) * feeRate, 2);
    const slipFrac = Math.max(0, slippageBps ?? 5) / 10000;
    slippageUsd = roundTo((notionalEntry + notionalSl) * slipFrac, 2);
    const tpFeeAndSlip = roundTo((notionalEntry + notionalTp) * (feeRate + slipFrac), 2);
    postRiskUsd = roundTo(propRisk * normalizedQty * mult + feeUsd + slippageUsd, 2);
    postRewardUsd = roundTo(Math.max(0, propReward * normalizedQty * mult - tpFeeAndSlip), 2);
    netRr = postRiskUsd > 1e-6 ? roundTo(postRewardUsd / postRiskUsd, 2) : null;
    postCostAvailable = true;
  }

  const riskDeltaText =
    perUnitRiskChangePct !== null && perUnitRiskChangePct > 0
      ? `同数量价差风险增加 ${perUnitRiskChangePct}%`
      : perUnitRiskChangePct !== null && perUnitRiskChangePct < 0
        ? `同数量价差风险降低 ${Math.abs(perUnitRiskChangePct)}%`
        : '同数量价差风险不变';

  const summaryLine =
    originalRr !== null
      ? `以 ${refEntry} 入场时目标距离是止损距离的 ${originalRr} 倍，改为 ${proposedEntryPrice} 后变为 ${proposedRr} 倍，${riskDeltaText}。`
      : `当前入场价 ${proposedEntryPrice}，目标/止损距离比 ${proposedRr} 倍。`;

  return {
    applicable: true,
    inapplicableReason: null,
    direction: plan.direction,
    originalZoneLow: zoneLow,
    originalZoneHigh: zoneHigh,
    referenceEntryPrice: refEntry,
    referenceSource: plan.referenceSource,
    proposedEntryPrice,
    stopLossPrice: sl,
    tp1Price: tp1,
    originalRiskPerUnit: origRisk > 0 ? roundTo(origRisk, 4) : null,
    proposedRiskPerUnit: roundTo(propRisk, 4),
    originalRewardPerUnit: origReward > 0 ? roundTo(origReward, 4) : null,
    proposedRewardPerUnit: roundTo(propReward, 4),
    originalRr,
    proposedRr,
    perUnitRiskChangePct,
    isOutsidePlanZone,
    isSignificantDeviation,
    summaryLine,
    preCostSimulation: {
      label: '仅用于模拟，未计成本',
      totalRiskUsd: preTotalRiskUsd,
      totalRewardUsd: preTotalRewardUsd,
    },
    postCostEstimate: {
      available: postCostAvailable,
      normalizedQty,
      feeUsd,
      slippageUsd,
      totalRiskUsd: postRiskUsd,
      totalRewardUsd: postRewardUsd,
      netRr,
      missingParams,
    },
  };
}

/**
 * Product isolation guard (Section 1):
 * - Insufficient Spot funds ONLY reports shortfall; NEVER auto-switches to Futures/leverage.
 * - Manual product change ALWAYS flags `mustInvalidateStaleDraft: true` so stale prefill cannot leak across markets.
 */
export function validateProductSelectionChange(params: {
  requestedMarketType: MarketType;
  currentMarketType: MarketType;
  spotAvailableUsd: number;
  futuresAvailableUsd: number;
  requiredNotionalUsd: number;
  hasActiveDraft: boolean;
}): {
  resolvedMarketType: MarketType;
  autoSwitched: boolean;
  sufficient: boolean;
  shortfallUsd: number;
  mustInvalidateStaleDraft: boolean;
  notice: string | null;
} {
  const isManualSwitch = params.requestedMarketType !== params.currentMarketType;
  const resolvedMarketType = params.requestedMarketType;
  const availableUsd =
    resolvedMarketType === 'SPOT'
      ? Math.max(0, params.spotAvailableUsd)
      : Math.max(0, params.futuresAvailableUsd);
  const required = Math.max(0, params.requiredNotionalUsd);
  const sufficient = availableUsd + 1e-6 >= required;
  const shortfallUsd = sufficient ? 0 : roundTo(required - availableUsd, 2);

  let notice: string | null = null;
  if (isManualSwitch && params.hasActiveDraft) {
    notice = `已切换至${resolvedMarketType === 'FUTURES' ? '永续合约' : '现货'}，旧预填草稿已作废，请按新市场重新估算精度、费用、保证金与保护单。`;
  } else if (!sufficient && resolvedMarketType === 'SPOT') {
    notice = `现货可用资金不足（缺口 $${shortfallUsd.toFixed(2)}），系统不会自动切至永续合约或加杠杆。`;
  }

  return {
    resolvedMarketType,
    autoSwitched: false,
    sufficient,
    shortfallUsd,
    mustInvalidateStaleDraft: isManualSwitch && params.hasActiveDraft,
    notice,
  };
}

function getProductLabel(category: ReturnType<typeof describeInstrument>['category']): string {
  switch (category) {
    case 'BINANCE_EQUITY_PERP':
      return '美股永续 (:PERP)';
    case 'CRYPTO_PERP':
      return '加密永续 (:PERP)';
    case 'COMMODITY_PERP':
      return '大宗永续 (:PERP)';
    case 'BINANCE_TOKENIZED_SPOT':
      return '代币化现货';
    case 'US_EQUITY':
      return '美股正股';
    case 'HK_EQUITY':
      return '港股现货';
    case 'CN_EQUITY':
      return 'A股现货';
    default:
      return '加密现货';
  }
}

function getSessionLabel(session: ReturnType<typeof describeInstrument>['tradingSession']): string {
  switch (session) {
    case 'CONTINUOUS_24X7':
      return '24x7 连续交易';
    case 'OPEN':
      return '常规盘中';
    case 'PRE_MARKET':
      return '盘前时段';
    case 'AFTER_HOURS':
      return '盘后时段';
    case 'CLOSED':
      return '休市时段';
  }
}

/**
 * Deterministic single-source-of-truth Scenario Decision Evaluator (1B + Section 1).
 * Evaluates current chart/radar data into one canonical `ScenarioDecisionSnapshot`.
 * - Strictly separates `bullishBias` vs `status` / `canPrefillNewEntry`.
 * - Once structure is invalidated (e.g., 5m close < support), NO style switch can reactivate it.
 * - Preserves exit & protection capabilities whenever `hasOpenPosition` is true.
 */
export function evaluateScenarioDecision(params: {
  instrumentKey?: string;
  symbol: SymbolId;
  holdingIntent: HoldingIntent;
  direction: 'LONG' | 'SHORT';
  style: ExecutionStyle;
  decisionTimeframe: Timeframe;
  triggerTimeframe: Timeframe;
  chartTimeframe: Timeframe;
  candles: Candle[];
  currentPrice: number;
  supportLevel?: number;
  planZoneLow?: number;
  planZoneHigh?: number;
  stopLossPrice?: number;
  tp1Price?: number;
  tp2Price?: number;
  triggerBarClose?: number;
  hasOpenPosition?: boolean;
  isRiskBlocked?: boolean;
  riskBlockReason?: string;
  planId?: string;
  planVersion?: number;
  nowSec?: number;
  quoteUpdatedAtSec?: number;
  isSyntheticDemo?: boolean;
}): ScenarioDecisionSnapshot {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const inst = describeInstrument(params.symbol, {
    lastPrice: params.currentPrice,
    quoteUpdatedAtSec: params.quoteUpdatedAtSec ?? nowSec,
    nowSec,
  });

  const instrumentKey = params.instrumentKey ?? `${inst.exchange}:${params.symbol}`;
  const closes = params.candles.map((c) => c.close).filter((v) => Number.isFinite(v) && v > 0);
  const emaFast = closes.length >= 9 ? calculateEMA(closes, 9) : [];
  const emaSlow = closes.length >= 21 ? calculateEMA(closes, 21) : [];
  const lastEmaFast = emaFast.length > 0 ? emaFast[emaFast.length - 1] : null;
  const lastEmaSlow = emaSlow.length > 0 ? emaSlow[emaSlow.length - 1] : null;

  const recentLow =
    params.candles.length >= 8
      ? Math.min(...params.candles.slice(-12).map((c) => c.low))
      : params.currentPrice * 0.98;
  const recentHigh =
    params.candles.length >= 8
      ? Math.max(...params.candles.slice(-12).map((c) => c.high))
      : params.currentPrice * 1.03;

  const isLong = params.direction === 'LONG';
  const support = params.supportLevel ?? roundTo(lastEmaSlow ?? recentLow * 1.005, 2);
  const zoneLow = params.planZoneLow ?? roundTo(isLong ? support * 0.998 : recentHigh * 0.995, 2);
  const zoneHigh = params.planZoneHigh ?? roundTo(isLong ? support * 1.005 : recentHigh * 1.002, 2);
  const refEntry = isLong ? zoneHigh : zoneLow;
  const sl = params.stopLossPrice ?? roundTo(isLong ? zoneLow * 0.985 : zoneHigh * 1.015, 2);
  const tp1 =
    params.tp1Price ??
    roundTo(isLong ? refEntry + (refEntry - sl) * 3 : refEntry - (sl - refEntry) * 3, 2);

  const plan: PlanGeometry = {
    direction: params.direction,
    zoneLow: Math.min(zoneLow, zoneHigh),
    zoneHigh: Math.max(zoneLow, zoneHigh),
    referenceEntryPrice: refEntry,
    referenceSource: isLong ? `原计划区上沿 (${refEntry})` : `原计划区下沿 (${refEntry})`,
    stopLossPrice: sl,
    tp1Price: tp1,
    tp2Price: params.tp2Price,
  };

  const triggerClose =
    params.triggerBarClose ??
    (params.candles.length > 0 ? params.candles[params.candles.length - 1].close : params.currentPrice);

  const bullishBias: 'BULLISH' | 'NEUTRAL' | 'BEARISH' =
    lastEmaFast !== null && lastEmaSlow !== null
      ? lastEmaFast > lastEmaSlow
        ? 'BULLISH'
        : lastEmaFast < lastEmaSlow
          ? 'BEARISH'
          : 'NEUTRAL'
      : isLong
        ? 'BULLISH'
        : 'BEARISH';

  // Hard invalidation checks (style switch NEVER overrides invalidation!)
  const supportBrokenOnClose = isLong
    ? triggerClose < support && params.supportLevel !== undefined
    : triggerClose > support && params.supportLevel !== undefined;
  const stopBreached = isLong ? params.currentPrice <= sl : params.currentPrice >= sl;
  const dataInsufficient = params.candles.length < 5 || !Number.isFinite(params.currentPrice) || params.currentPrice <= 0;

  let status: ScenarioDecisionStatus = 'OBSERVE_ONLY';
  let scenarioId: ScenarioId = 'STRONG_PULLBACK_LONG';
  let scenarioLabel = `${HOLDING_INTENT_LABELS[params.holdingIntent]} · ${isLong ? '强势回调做多' : '反弹承压做空'}`;
  let actionHeadline = '仅观察';
  let oneLineConclusion = '';
  let invalidationReason: string | undefined;

  const trendAligned =
    lastEmaFast !== null && lastEmaSlow !== null
      ? isLong
        ? lastEmaFast >= lastEmaSlow
        : lastEmaFast <= lastEmaSlow
      : true;
  const trendLead = trendAligned
    ? isLong
      ? '高周期结构仍上行'
      : '高周期结构仍偏空'
    : '均线暂未顺排，以结构位为准';
  const boundaryLabel = isLong ? '原支撑带' : '原阻力带';

  if (params.isRiskBlocked) {
    status = 'INVALIDATED';
    actionHeadline = '风控拦截 · 禁止新开仓';
    invalidationReason = params.riskBlockReason ?? '当前触发风控限制或保护单缺口，禁止新增风险。';
    oneLineConclusion = invalidationReason;
  } else if (inst.isDataStale || dataInsufficient) {
    status = 'OBSERVE_ONLY';
    actionHeadline = '行情陈旧/不足 · 仅观察';
    invalidationReason = inst.staleReason ?? 'K 线数据不足或延迟，暂不给出入场动作。';
    oneLineConclusion = invalidationReason;
  } else if (stopBreached || supportBrokenOnClose) {
    status = 'INVALIDATED';
    scenarioId = 'RECLAIM_AFTER_BREAKDOWN';
    actionHeadline = '计划已失效 · 禁止追单';
    invalidationReason = supportBrokenOnClose
      ? `${params.triggerTimeframe} 收盘 ${triggerClose} 已${isLong ? '跌破关键支撑' : '突破关键阻力'} ${support}，原回调计划作废；切换风格不可重新激活，需等待重新收复。`
      : `现价 ${params.currentPrice} 已触及或击穿原止损/失效线 ${sl}，原计划作废。`;
    oneLineConclusion = invalidationReason;
  } else {
    const insideZone = params.currentPrice >= plan.zoneLow && params.currentPrice <= plan.zoneHigh;
    const movedAwayFavorably = isLong
      ? params.currentPrice > plan.zoneHigh
      : params.currentPrice < plan.zoneLow;

    if (insideZone) {
      status = 'IN_PLAN_ZONE';
      actionHeadline =
        params.style === 'LEFT_PROBE'
          ? '位于计划区 · 可左侧试仓'
          : params.style === 'RECLAIM_CONFIRM'
            ? '位于计划区 · 等收线确认'
            : '位于计划区 · 等突破确认';
      oneLineConclusion = `${trendLead}，现价 ${params.currentPrice} 处于原计划区 ${plan.zoneLow}–${plan.zoneHigh} 内，可按原计划止损 ${sl} / 目标 ${tp1} 核对执行。`;
    } else if (movedAwayFavorably) {
      status = 'AWAY_WAIT_PULLBACK';
      actionHeadline = isLong ? '已离开计划区，等回踩' : '已离开计划区，等反抽';
      oneLineConclusion = `${trendLead}。原区间 ${plan.zoneLow}–${plan.zoneHigh}，现价 ${params.currentPrice}，原止损 ${sl}，第一目标 ${tp1}。`;
    } else {
      status = 'WAIT_RECLAIM';
      scenarioId = 'RECLAIM_AFTER_BREAKDOWN';
      scenarioLabel = `${HOLDING_INTENT_LABELS[params.holdingIntent]} · 失守后等收复`;
      actionHeadline = isLong ? '支撑下方 · 等收复再看' : '阻力上方 · 等承压再看';
      oneLineConclusion = `现价 ${params.currentPrice} 位于原区间${isLong ? `下沿 ${plan.zoneLow} 下方` : `上沿 ${plan.zoneHigh} 上方`}但未破硬止损 ${sl}，先观望等待收回区间。`;
    }
  }

  const deviationSummary = evaluateEntryDeviation({
    plan,
    proposedEntryPrice: params.currentPrice,
    quantity: 10,
    contractMultiplier: 1,
    lotSize: 1,
    feeRate: 0.0005,
    slippageBps: 5,
  });

  const canPrefillNewEntry = status === 'IN_PLAN_ZONE';
  const canCreateEntryAlert = status === 'AWAY_WAIT_PULLBACK' || status === 'WAIT_RECLAIM' || status === 'IN_PLAN_ZONE';
  const allowExitAndProtection = Boolean(params.hasOpenPosition);

  const strongestSupport =
    lastEmaFast !== null && lastEmaSlow !== null
      ? trendAligned
        ? `高周期 ${params.decisionTimeframe} 趋势结构完好（EMA9 ${roundTo(lastEmaFast, 2)} ${isLong ? '≥' : '≤'} EMA21 ${roundTo(lastEmaSlow, 2)}），${boundaryLabel} ${plan.zoneLow}–${plan.zoneHigh} 清晰。`
        : `均线暂未顺排（EMA9 ${roundTo(lastEmaFast, 2)} ${lastEmaFast >= lastEmaSlow ? '≥' : '<'} EMA21 ${roundTo(lastEmaSlow, 2)}），当前以${boundaryLabel} ${plan.zoneLow}–${plan.zoneHigh} 作结构参考。`
      : `${boundaryLabel} ${plan.zoneLow}–${plan.zoneHigh} 与第一目标 ${tp1} 构成明确结构边界。`;

  const strongestCounterEvidence =
    status === 'INVALIDATED'
      ? invalidationReason ?? `结构已失守 ${support}，原${isLong ? '多头' : '空头'}计划逻辑不成立。`
      : status === 'AWAY_WAIT_PULLBACK'
        ? deviationSummary.applicable && deviationSummary.originalRr !== null && deviationSummary.proposedRr !== null
          ? `现价 ${params.currentPrice} 已偏离计划区，此时追入盈亏比从 ${deviationSummary.originalRr}R 降至 ${deviationSummary.proposedRr}R，同数量价差风险${deviationSummary.perUnitRiskChangePct && deviationSummary.perUnitRiskChangePct > 0 ? `增加 ${deviationSummary.perUnitRiskChangePct}%` : '扩大'}。`
          : deviationSummary.inapplicableReason ?? '现价已显著偏离计划区，追入盈亏比恶化。'
        : isLong
          ? `若 ${params.triggerTimeframe} 收盘跌破 ${support} 或击穿止损 ${sl}，则回调接力假设失效。`
          : `若 ${params.triggerTimeframe} 收盘站上 ${support} 或突破止损 ${sl}，则反弹承压假设失效。`;

  const nextCondition =
    status === 'INVALIDATED'
      ? `需重新${isLong ? '站回' : '跌回'} ${support} ${isLong ? '上方' : '下方'}并出现 ${params.triggerTimeframe} 收盘确认，重新生成新版本计划。`
      : status === 'AWAY_WAIT_PULLBACK'
        ? `等待价格${isLong ? '回踩' : '反抽'}至 ${plan.zoneLow}–${plan.zoneHigh} 区间（可设提醒）。`
        : status === 'WAIT_RECLAIM'
          ? `等待 ${params.triggerTimeframe} 收盘重新${isLong ? `站回 ${plan.zoneLow} 上方` : `跌回 ${plan.zoneHigh} 下方`}。`
          : `价格已在 ${plan.zoneLow}–${plan.zoneHigh} 内，核对止损 ${sl} 与成本后决定是否手动确认。`;

  const invalidationCondition = isLong
    ? `${params.triggerTimeframe} 收盘跌破 ${support} 或现价跌穿止损 ${sl} 即作废。`
    : `${params.triggerTimeframe} 收盘站上 ${support} 或现价突破止损 ${sl} 即作废。`;

  const styleComparisons: StyleComparisonPreview[] = (
    ['LEFT_PROBE', 'RECLAIM_CONFIRM', 'BREAKOUT_CONFIRM'] as ExecutionStyle[]
  ).map((st) => {
    if (status === 'INVALIDATED') {
      return {
        style: st,
        styleLabel: EXECUTION_STYLE_LABELS[st],
        allowedInCurrentState: false,
        actionSummary: '计划已作废（切换风格不可重新激活）',
        triggerCondition: `需等重新收复 ${support} 后生成新计划`,
      };
    }
    if (st === 'LEFT_PROBE') {
      return {
        style: st,
        styleLabel: '左侧试仓',
        allowedInCurrentState: status === 'IN_PLAN_ZONE',
        actionSummary:
          status === 'IN_PLAN_ZONE'
            ? `可在 ${plan.zoneLow}–${plan.zoneHigh} 分批试仓`
            : `等回踩 ${plan.zoneLow}–${plan.zoneHigh} 左侧挂单`,
        triggerCondition: `触及 ${plan.zoneLow}–${plan.zoneHigh} 且不破 ${sl}`,
      };
    }
    if (st === 'RECLAIM_CONFIRM') {
      return {
        style: st,
        styleLabel: '回踩/收复确认',
        allowedInCurrentState: status === 'IN_PLAN_ZONE',
        actionSummary: `等待 ${params.triggerTimeframe} 缩量回踩并收阳确认`,
        triggerCondition: `${params.triggerTimeframe} 收盘企稳于 ${plan.zoneHigh} 附近`,
      };
    }
    return {
      style: st,
      styleLabel: '突破确认',
      allowedInCurrentState: false,
      actionSummary: '不追中继，等前高放量突破且回踩不破',
      triggerCondition: `放量突破前高并维持 ${params.decisionTimeframe} 强势结构`,
    };
  });

  const indicatorEvidence: ScenarioIndicatorEvidence[] = [
    {
      label: `原计划区 (${plan.referenceSource})`,
      value: `${plan.zoneLow} – ${plan.zoneHigh}`,
      chartZone: { low: plan.zoneLow, high: plan.zoneHigh, label: '原计划入场区' },
      chartLevelPrice: plan.referenceEntryPrice,
    },
    {
      label: '原止损 / 失效支撑位',
      value: `SL ${plan.stopLossPrice} · 关键支撑 ${support}`,
      chartLevelPrice: plan.stopLossPrice,
    },
    {
      label: '第一目标位 (TP1)',
      value: `${plan.tp1Price}${deviationSummary.originalRr ? ` (按 ${plan.referenceEntryPrice} 计 ${deviationSummary.originalRr}R)` : ''}`,
      chartLevelPrice: plan.tp1Price,
    },
    {
      label: `${params.decisionTimeframe} 趋势均线 (EMA9 / EMA21)`,
      value:
        lastEmaFast !== null && lastEmaSlow !== null
          ? `${roundTo(lastEmaFast, 2)} / ${roundTo(lastEmaSlow, 2)} (${bullishBias === 'BULLISH' ? '多头' : bullishBias === 'BEARISH' ? '空头' : '震荡'})`
          : '样本初始化中',
    },
  ];

  const planId = params.planId ?? `PLAN-${params.symbol.replace(/[^A-Z0-9]/gi, '')}-V${params.planVersion ?? 1}`;
  const version = params.planVersion ?? 1;
  const hasExecutablePlan = status !== 'OBSERVE_ONLY' && status !== 'INVALIDATED';
  const canProjectOnChart = hasExecutablePlan && status !== 'OBSERVE_ONLY';

  return {
    decisionId: `DEC-${planId}-${status}-${params.style}`,
    planId,
    version,
    isSyntheticDemo: Boolean(params.isSyntheticDemo),
    hasExecutablePlan,
    canProjectOnChart,
    observeReasonCode:
      status === 'OBSERVE_ONLY'
        ? 'STALE_DATA'
        : status === 'INVALIDATED'
          ? params.isRiskBlocked
            ? 'RISK_BLOCKED'
            : 'INVALIDATED'
          : null,
    sourceSignalId: null,
    sourceMarketType: isPerpetualSymbol(params.symbol) ? 'FUTURES' : 'SPOT',
    instrumentKey,
    symbol: params.symbol,
    exchange: inst.exchange,
    productLabel: getProductLabel(inst.category),
    quoteCurrency: inst.quoteCurrency,
    holdingIntent: params.holdingIntent,
    holdingIntentLabel: HOLDING_INTENT_LABELS[params.holdingIntent],
    scenarioId,
    scenarioLabel,
    direction: status === 'OBSERVE_ONLY' ? null : params.direction,
    style: params.style,
    styleLabel: EXECUTION_STYLE_LABELS[params.style],
    status,
    bullishBias,
    actionHeadline,
    oneLineConclusion,
    strongestSupport,
    strongestCounterEvidence,
    nextCondition,
    invalidationCondition,
    invalidationReason,
    canPrefillNewEntry: hasExecutablePlan && canPrefillNewEntry,
    canCreateEntryAlert: hasExecutablePlan && canCreateEntryAlert,
    allowExitAndProtection,
    decisionTimeframe: params.decisionTimeframe,
    triggerTimeframe: params.triggerTimeframe,
    chartTimeframe: params.chartTimeframe,
    marketTimeUtcSec: params.quoteUpdatedAtSec ?? nowSec,
    marketTimeBeijing: formatBeijingDateTime(params.quoteUpdatedAtSec ?? nowSec),
    tradingSessionLabel: getSessionLabel(inst.tradingSession),
    currentPrice: params.currentPrice,
    plan: status === 'OBSERVE_ONLY' ? null : plan,
    deviationSummary: status === 'OBSERVE_ONLY' ? null : deviationSummary,
    indicatorEvidence: status === 'OBSERVE_ONLY' ? [] : indicatorEvidence,
    styleComparisons,
    costDisclaimer: '以上盈亏比仅用于模拟，未计成本；真实预览将同时列示手续费与滑点后的估算。',
  };
}

// ============================================================================
// Strict Live Signal Validation, Selection & Market Isolation (Pure Functions)
// ============================================================================

const SCENARIO_TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
  '1w': 604800,
  '1M': 2592000,
};

export interface ExecutableSignalContext {
  venueId?: string;
  symbol: SymbolId;
  marketType: MarketType;
  chartTimeframe: Timeframe;
  currentPrice: number;
  nowSec: number;
  isRiskBlocked?: boolean;
  riskBlockReason?: string;
}

export interface SignalValidationResult {
  executable: boolean;
  reasonCode: ObserveReasonCode | null;
  reasonText: string | null;
}

export function inferSignalMarketType(
  symbol: string,
  explicitMarketType?: MarketType
): MarketType {
  if (explicitMarketType === 'FUTURES' || explicitMarketType === 'SPOT') {
    return explicitMarketType;
  }
  return isPerpetualSymbol(symbol) ? 'FUTURES' : 'SPOT';
}

/**
 * Exact same-venue, exact same-instrument, exact same-marketType match.
 * Strictly forbids Spot <-> Perpetual/Futures cross-contamination (e.g. BTC/USDT !== BTC/USDT:PERP,
 * and BTC/USDT SPOT signal NEVER passes into a BTC/USDT FUTURES ticket).
 */
export function isExactInstrumentAndMarketMatch(params: {
  sourceSymbol: string;
  sourceMarketType?: MarketType;
  sourceVenueId?: string;
  targetSymbol: string;
  targetMarketType: MarketType;
  targetVenueId?: string;
}): { ok: boolean; reasonCode: ObserveReasonCode | null; reasonText: string | null } {
  const srcSym = params.sourceSymbol.trim().toUpperCase();
  const tgtSym = params.targetSymbol.trim().toUpperCase();
  const srcMarket = inferSignalMarketType(srcSym, params.sourceMarketType);
  const tgtMarket = params.targetMarketType;

  if (
    params.sourceVenueId &&
    params.targetVenueId &&
    params.sourceVenueId.trim().toUpperCase() !== params.targetVenueId.trim().toUpperCase()
  ) {
    return {
      ok: false,
      reasonCode: 'VENUE_MISMATCH',
      reasonText: `信号通道 (${params.sourceVenueId.toUpperCase()}) 与当前执行通道 (${params.targetVenueId.toUpperCase()}) 不一致，禁止跨通道透传。`,
    };
  }

  if (srcSym !== tgtSym || srcMarket !== tgtMarket) {
    return {
      ok: false,
      reasonCode: 'MARKET_MISMATCH',
      reasonText: `行情品种/市场 (${srcSym} · ${srcMarket === 'FUTURES' ? '永续合约' : '现货'}) 与执行目标 (${tgtSym} · ${tgtMarket === 'FUTURES' ? '永续合约' : '现货'}) 不一致，禁止现货策略价透传给永续或跨品种复用。`,
    };
  }

  return { ok: true, reasonCode: null, reasonText: null };
}

/**
 * Validates whether a single RadarSignalItem is strictly eligible as an executable NEW ENTRY plan
 * for the given venue, exact instrument/market, timeframe, validity window, risk, and geometry.
 */
export function validateExecutableRadarSignal(
  signal: RadarSignalItem & { venueId?: string; marketType?: MarketType },
  ctx: ExecutableSignalContext
): SignalValidationResult {
  if (ctx.isRiskBlocked) {
    return {
      executable: false,
      reasonCode: 'RISK_BLOCKED',
      reasonText: ctx.riskBlockReason ?? '当前触发风控拦截，禁止新开仓。',
    };
  }

  const instCheck = isExactInstrumentAndMarketMatch({
    sourceSymbol: signal.symbol,
    sourceMarketType: signal.marketType,
    sourceVenueId: signal.venueId,
    targetSymbol: ctx.symbol,
    targetMarketType: ctx.marketType,
    targetVenueId: ctx.venueId,
  });
  if (!instCheck.ok) {
    return {
      executable: false,
      reasonCode: instCheck.reasonCode,
      reasonText: instCheck.reasonText,
    };
  }

  if (signal.timeframe !== ctx.chartTimeframe) {
    return {
      executable: false,
      reasonCode: 'TIMEFRAME_MISMATCH',
      reasonText: `信号周期 (${signal.timeframe}) 与当前图表周期 (${ctx.chartTimeframe}) 不一致，禁止跨周期伪造确认。`,
    };
  }

  if (signal.kind === 'ANOMALY_MOVE') {
    return {
      executable: false,
      reasonCode: 'ANOMALY_ONLY',
      reasonText: '当前仅为盘面异动提醒（ANOMALY_MOVE），无可执行开仓计划，只观察不生成开仓价或投影。',
    };
  }

  if (signal.kind === 'REDUCE_RISK' || signal.kind === 'PROFIT_PROTECT') {
    return {
      executable: false,
      reasonCode: 'POSITION_MANAGEMENT_ONLY',
      reasonText: '当前为已有持仓的风险管理/锁利信号，仅保留平仓与保护操作，不生成新开仓计划。',
    };
  }

  if (signal.kind !== 'LONG_OPPORTUNITY' && signal.kind !== 'SHORT_OPPORTUNITY') {
    return {
      executable: false,
      reasonCode: 'WATCH_ONLY',
      reasonText: '非标准开仓方向信号，仅观察。',
    };
  }

  if (signal.actionability === 'NO_TRADE') {
    return {
      executable: false,
      reasonCode: 'NO_TRADE',
      reasonText: '信号标记为禁止交易 (NO_TRADE)，严禁预填或开仓。',
    };
  }

  if (signal.actionability !== 'ACTIONABLE') {
    return {
      executable: false,
      reasonCode: 'WATCH_ONLY',
      reasonText: '信号当前为仅观察状态 (WATCH_ONLY)，不可转为可执行开仓计划。',
    };
  }

  if (signal.marketClosed) {
    return {
      executable: false,
      reasonCode: 'WATCH_ONLY',
      reasonText: '当前处于休市复盘时段，仅观察不生成新开仓单。',
    };
  }

  if (
    signal.opportunityProfile?.lifecycleState === 'INVALIDATED' ||
    signal.opportunityProfile?.lifecycleState === 'EXPIRED'
  ) {
    return {
      executable: false,
      reasonCode:
        signal.opportunityProfile.lifecycleState === 'EXPIRED' ? 'EXPIRED' : 'INVALIDATED',
      reasonText: '该机会生命周期已失效或过期，禁止继续执行。',
    };
  }

  if (signal.negativeExpectancy) {
    return {
      executable: false,
      reasonCode: 'RISK_BLOCKED',
      reasonText: '策略回测为负期望 (PF < 1.0)，已拦截为仅观察。',
    };
  }

  const setup = signal.tradeSetup;
  if (!setup || (setup.direction !== 'BUY' && setup.direction !== 'SELL')) {
    return {
      executable: false,
      reasonCode: 'MISSING_PRICE_OR_DIRECTION',
      reasonText: '信号缺少明确方向或交易计划参数，严禁默认补齐做多或自造区间。',
    };
  }

  if (
    (signal.kind === 'LONG_OPPORTUNITY' && setup.direction !== 'BUY') ||
    (signal.kind === 'SHORT_OPPORTUNITY' && setup.direction !== 'SELL')
  ) {
    return {
      executable: false,
      reasonCode: 'INVALID_GEOMETRY',
      reasonText: '信号类型与委托方向矛盾，已拦截。',
    };
  }

  if (setup.mtfConstraint?.stopHuntRisk) {
    return {
      executable: false,
      reasonCode: 'STOP_HUNT_RISK',
      reasonText: '存在跨周期扫止损风险 (stopHuntRisk)，当前仅观察，需重新收复确认后再评估。',
    };
  }

  const entry = setup.entryPrice;
  const sl = setup.stopLossPrice;
  const tp1 = setup.tp1Price ?? setup.targetPrice;
  if (
    !Number.isFinite(ctx.currentPrice) ||
    ctx.currentPrice <= 0 ||
    !Number.isFinite(entry) ||
    entry <= 0 ||
    !Number.isFinite(sl) ||
    sl <= 0 ||
    !Number.isFinite(tp1) ||
    tp1 <= 0
  ) {
    return {
      executable: false,
      reasonCode: 'MISSING_PRICE_OR_DIRECTION',
      reasonText: '缺少有效的现价、入场价、止损价或目标价，仅观察。',
    };
  }

  const isLong = setup.direction === 'BUY';
  if (isLong ? !(sl < entry && tp1 > entry) : !(sl > entry && tp1 < entry)) {
    return {
      executable: false,
      reasonCode: 'INVALID_GEOMETRY',
      reasonText: '计划止损/入场/目标几何关系无效，已拦截。',
    };
  }

  // Already stopped out at current price
  if (isLong ? ctx.currentPrice <= sl : ctx.currentPrice >= sl) {
    return {
      executable: false,
      reasonCode: 'INVALIDATED',
      reasonText: `现价 ${ctx.currentPrice} 已触及或击穿止损位 ${sl}，计划失效。`,
    };
  }

  // Check explicit invalidation breakout line (cancelIfPriceExceeds)
  if (
    typeof setup.cancelIfPriceExceeds === 'number' &&
    Number.isFinite(setup.cancelIfPriceExceeds) &&
    setup.cancelIfPriceExceeds > 0 &&
    setup.entryMode === 'PULLBACK_LIMIT'
  ) {
    if (isLong && ctx.currentPrice >= setup.cancelIfPriceExceeds) {
      return {
        executable: false,
        reasonCode: 'INVALIDATED',
        reasonText: `现价 ${ctx.currentPrice} 已突破挂单作废线 ${setup.cancelIfPriceExceeds}，原回踩计划失效。`,
      };
    }
    if (!isLong && setup.cancelIfPriceExceeds < entry && ctx.currentPrice <= setup.cancelIfPriceExceeds) {
      return {
        executable: false,
        reasonCode: 'INVALIDATED',
        reasonText: `现价 ${ctx.currentPrice} 已跌破空单挂单作废线 ${setup.cancelIfPriceExceeds}，原反抽计划失效。`,
      };
    }
  }

  // Check TTL expiry via validForBars * timeframe seconds
  if (
    typeof setup.validForBars === 'number' &&
    Number.isFinite(setup.validForBars) &&
    setup.validForBars > 0 &&
    Number.isFinite(signal.timestamp) &&
    signal.timestamp > 0
  ) {
    const tfSec = SCENARIO_TIMEFRAME_SECONDS[signal.timeframe] ?? 3600;
    const expirySec = signal.timestamp + setup.validForBars * tfSec;
    if (ctx.nowSec > expirySec) {
      return {
        executable: false,
        reasonCode: 'EXPIRED',
        reasonText: `信号已超过有效期 (${setup.validForBars} 根 ${signal.timeframe} K线)，已过期作废。`,
      };
    }
  }

  return { executable: true, reasonCode: null, reasonText: null };
}

/**
 * Filter-first selector: filters all radar signals through `validateExecutableRadarSignal`
 * BEFORE picking the top executable entry signal for the active venue/instrument/market/timeframe.
 */
export function selectExecutableRadarSignal(
  signals: Array<RadarSignalItem & { venueId?: string; marketType?: MarketType }>,
  ctx: ExecutableSignalContext
): {
  signal: (RadarSignalItem & { venueId?: string; marketType?: MarketType }) | null;
  reasonCode: ObserveReasonCode | null;
  reasonText: string | null;
} {
  if (ctx.isRiskBlocked) {
    return {
      signal: null,
      reasonCode: 'RISK_BLOCKED',
      reasonText: ctx.riskBlockReason ?? '当前触发风控限制，禁止新开仓。',
    };
  }
  if (!Number.isFinite(ctx.currentPrice) || ctx.currentPrice <= 0) {
    return {
      signal: null,
      reasonCode: 'MISSING_PRICE_OR_DIRECTION',
      reasonText: '当前缺少有效实时报价，仅观察。',
    };
  }
  if (!signals || signals.length === 0) {
    return {
      signal: null,
      reasonCode: 'EMPTY_SIGNALS',
      reasonText: '当前标的与周期暂无可执行开仓信号，保持观察。',
    };
  }

  const executableCandidates: Array<RadarSignalItem & { venueId?: string; marketType?: MarketType }> = [];
  let bestSameSymbolRejection: SignalValidationResult | null = null;
  let crossMarketRejection: SignalValidationResult | null = null;

  const targetUpper = ctx.symbol.trim().toUpperCase();
  const targetBase = targetUpper.replace(':PERP', '');

  for (const sig of signals) {
    const verdict = validateExecutableRadarSignal(sig, ctx);
    if (verdict.executable) {
      executableCandidates.push(sig);
      continue;
    }
    const sigUpper = sig.symbol.trim().toUpperCase();
    const sigBase = sigUpper.replace(':PERP', '');
    if (sigUpper === targetUpper) {
      if (!bestSameSymbolRejection) {
        bestSameSymbolRejection = verdict;
      }
    } else if (sigBase === targetBase && verdict.reasonCode === 'MARKET_MISMATCH') {
      if (!crossMarketRejection) {
        crossMarketRejection = verdict;
      }
    }
  }

  if (executableCandidates.length > 0) {
    executableCandidates.sort(
      (a, b) => (b.score ?? 0) - (a.score ?? 0) || (b.timestamp ?? 0) - (a.timestamp ?? 0)
    );
    return {
      signal: executableCandidates[0],
      reasonCode: null,
      reasonText: null,
    };
  }

  const chosenRejection = bestSameSymbolRejection ?? crossMarketRejection;
  if (chosenRejection) {
    return {
      signal: null,
      reasonCode: chosenRejection.reasonCode ?? 'WATCH_ONLY',
      reasonText: chosenRejection.reasonText ?? '当前无可执行开仓信号，仅观察。',
    };
  }

  return {
    signal: null,
    reasonCode: 'EMPTY_SIGNALS',
    reasonText: '当前标的与周期暂无可执行开仓信号，保持观察。',
  };
}

/**
 * Pure, single-source-of-truth live scenario decision builder used by MarketTerminalView,
 * ScenarioDecisionCard, Radar, Quick Prefill, and Order Submission.
 * - NEVER defaults missing tradeSetup to LONG.
 * - NEVER fabricates entry zone or -2%/+6% SL/TP from currentPrice.
 * - NEVER fabricates fresh timestamps (`Math.max(lastCandleTime, now - 5)`).
 * - NEVER fabricates cross-timeframe confirmation.
 */
export function buildLiveScenarioDecision(params: {
  venueId: string;
  symbol: SymbolId;
  marketType: MarketType;
  holdingIntent: HoldingIntent;
  style: ExecutionStyle;
  chartTimeframe: Timeframe;
  signals: Array<RadarSignalItem & { venueId?: string; marketType?: MarketType }>;
  candles: Candle[];
  currentPrice: number;
  precision?: number;
  hasOpenPosition?: boolean;
  isRiskBlocked?: boolean;
  riskBlockReason?: string;
  nowSec?: number;
  /** Real quote timestamp in unix seconds. If omitted, uses last candle time (NEVER fabricated). */
  quoteUpdatedAtSec?: number | null;
}): ScenarioDecisionSnapshot {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const lastCandleTime =
    params.candles.length > 0 && Number.isFinite(params.candles[params.candles.length - 1].time)
      ? params.candles[params.candles.length - 1].time
      : 0;
  const actualQuoteSec =
    typeof params.quoteUpdatedAtSec === 'number' &&
    Number.isFinite(params.quoteUpdatedAtSec) &&
    params.quoteUpdatedAtSec > 0
      ? params.quoteUpdatedAtSec
      : lastCandleTime;

  const inst = describeInstrument(params.symbol, {
    lastPrice: params.currentPrice,
    quoteUpdatedAtSec: actualQuoteSec > 0 ? actualQuoteSec : undefined,
    nowSec,
  });
  const tfSec = SCENARIO_TIMEFRAME_SECONDS[params.chartTimeframe] ?? 3600;
  const maxStaleAgeSec = Math.max(180, Math.round(tfSec * 2.5));
  const ageSec = actualQuoteSec > 0 ? nowSec - actualQuoteSec : Number.POSITIVE_INFINITY;
  const isDataStale =
    actualQuoteSec <= 0 ||
    ageSec > maxStaleAgeSec ||
    (inst.isDataStale && ageSec > 90);
  const priceMissing = !Number.isFinite(params.currentPrice) || params.currentPrice <= 0;

  const canonicalInstrumentKey = `${params.venueId.toUpperCase()}:${params.symbol}:${params.marketType}`;
  const productLabel =
    params.marketType === 'FUTURES' && !isPerpetualSymbol(params.symbol)
      ? `${getProductLabel(inst.category)} · 合约账户`
      : getProductLabel(inst.category);

  const buildObserveSnapshot = (
    reasonCode: ObserveReasonCode,
    headline: string,
    conclusion: string
  ): ScenarioDecisionSnapshot => {
    const isBlocked = reasonCode === 'RISK_BLOCKED';
    const status: ScenarioDecisionStatus = isBlocked ? 'INVALIDATED' : 'OBSERVE_ONLY';
    return {
      decisionId: `DEC-OBS-${params.symbol.replace(/[^A-Z0-9]/gi, '')}-${params.marketType}-${reasonCode}`,
      planId: 'NONE',
      version: 1,
      isSyntheticDemo: false,
      hasExecutablePlan: false,
      canProjectOnChart: false,
      observeReasonCode: reasonCode,
      sourceSignalId: null,
      sourceMarketType: params.marketType,
      instrumentKey: canonicalInstrumentKey,
      symbol: params.symbol,
      exchange: params.venueId.toUpperCase(),
      productLabel,
      quoteCurrency: inst.quoteCurrency,
      holdingIntent: params.holdingIntent,
      holdingIntentLabel: HOLDING_INTENT_LABELS[params.holdingIntent],
      scenarioId: 'OBSERVE_WAIT',
      scenarioLabel: `${HOLDING_INTENT_LABELS[params.holdingIntent]} · 仅观察（无可执行开仓计划）`,
      direction: null,
      style: params.style,
      styleLabel: EXECUTION_STYLE_LABELS[params.style],
      status,
      bullishBias: 'NEUTRAL',
      actionHeadline: headline,
      oneLineConclusion: conclusion,
      strongestSupport: '当前无通过严格同品种/同市场/有效期与几何校验的新开仓信号。',
      strongestCounterEvidence: conclusion,
      nextCondition:
        reasonCode === 'STALE_DATA'
          ? '等待最新同品种行情与 K 线更新后再评估。'
          : reasonCode === 'MARKET_MISMATCH'
            ? '切换至与策略信号完全一致的市场品种后再核对，禁止现货策略价透传至永续。'
            : '等待当前品种与周期形成有效可执行信号；如需独立操作，请手动输入独立想法参数。',
      invalidationCondition: '当前处于观察状态，不生成新开仓价、不自动预填、不投影假计划区。',
      invalidationReason: conclusion,
      canPrefillNewEntry: false,
      canCreateEntryAlert: false,
      allowExitAndProtection: Boolean(params.hasOpenPosition),
      decisionTimeframe: params.chartTimeframe,
      triggerTimeframe: params.chartTimeframe,
      chartTimeframe: params.chartTimeframe,
      marketTimeUtcSec: actualQuoteSec,
      marketTimeBeijing: formatBeijingDateTime(actualQuoteSec),
      tradingSessionLabel: getSessionLabel(inst.tradingSession),
      currentPrice: Number.isFinite(params.currentPrice) ? params.currentPrice : 0,
      plan: null,
      deviationSummary: null,
      indicatorEvidence: [],
      styleComparisons: (['LEFT_PROBE', 'RECLAIM_CONFIRM', 'BREAKOUT_CONFIRM'] as ExecutionStyle[]).map(
        (st) => ({
          style: st,
          styleLabel: EXECUTION_STYLE_LABELS[st],
          allowedInCurrentState: false,
          actionSummary: '当前为仅观察状态（不可通过切换风格强转为可执行）',
          triggerCondition: '需等待有效同品种开仓信号生成',
        })
      ),
      costDisclaimer: '当前为观察态，未生成任何默认方向或固定百分比止盈止损参数。',
    };
  };

  if (params.isRiskBlocked) {
    return buildObserveSnapshot(
      'RISK_BLOCKED',
      '风控拦截 · 禁止新开仓',
      params.riskBlockReason ?? '当前触发风控限制，禁止新开仓；已有持仓的平仓与保护不受影响。'
    );
  }

  if (priceMissing) {
    return buildObserveSnapshot(
      'MISSING_PRICE_OR_DIRECTION',
      '缺少有效报价 · 仅观察',
      '当前品种缺少有效实时报价，系统不生成默认开仓价或图表投影。'
    );
  }

  if (isDataStale) {
    const staleDetail =
      actualQuoteSec <= 0
        ? '当前 K 线或行情时间戳缺失，数据不可信，仅观察。'
        : `行情最后更新距今 ${Math.max(0, Math.round(ageSec))} 秒，已超出 ${params.chartTimeframe} 新鲜度阈值，仅观察且不伪造时间。`;
    return buildObserveSnapshot('STALE_DATA', '行情陈旧 · 仅观察', staleDetail);
  }

  const selection = selectExecutableRadarSignal(params.signals, {
    venueId: params.venueId,
    symbol: params.symbol,
    marketType: params.marketType,
    chartTimeframe: params.chartTimeframe,
    currentPrice: params.currentPrice,
    nowSec,
    isRiskBlocked: params.isRiskBlocked,
    riskBlockReason: params.riskBlockReason,
  });

  if (!selection.signal || !selection.signal.tradeSetup) {
    const code = selection.reasonCode ?? 'EMPTY_SIGNALS';
    const headlineMap: Record<ObserveReasonCode, string> = {
      EMPTY_SIGNALS: '暂无可执行信号 · 仅观察',
      ANOMALY_ONLY: '仅异动提醒 · 只观察不开仓',
      WATCH_ONLY: '仅观察 (WATCH_ONLY)',
      NO_TRADE: '禁止交易 (NO_TRADE)',
      INVALIDATED: '计划已失效 · 仅观察',
      EXPIRED: '信号已过期 · 仅观察',
      POSITION_MANAGEMENT_ONLY: '持仓管理信号 · 不开新仓',
      STALE_DATA: '行情陈旧 · 仅观察',
      MISSING_PRICE_OR_DIRECTION: '缺价或方向 · 仅观察',
      MARKET_MISMATCH: '市场隔离 · 禁止跨品种透传',
      VENUE_MISMATCH: '通道不一致 · 仅观察',
      TIMEFRAME_MISMATCH: '周期不一致 · 仅观察',
      INVALID_GEOMETRY: '计划几何无效 · 仅观察',
      STOP_HUNT_RISK: '扫损风险 · 仅观察等收复',
      RISK_BLOCKED: '风控拦截 · 禁止新开仓',
    };
    return buildObserveSnapshot(
      code,
      headlineMap[code],
      selection.reasonText ?? '当前无可执行开仓信号，仅观察。'
    );
  }

  const sig = selection.signal;
  const setup = sig.tradeSetup!;
  const dir: 'LONG' | 'SHORT' = setup.direction === 'SELL' ? 'SHORT' : 'LONG';
  const prec = params.precision ?? sig.precision ?? 2;
  const baseEntry = roundTo(setup.entryPrice, prec);
  const sl = roundTo(setup.stopLossPrice, prec);
  const tp1 = roundTo(setup.tp1Price ?? setup.targetPrice, prec);
  const tp2 = setup.tp2Price ? roundTo(setup.tp2Price, prec) : undefined;

  // Build real entry zone tightly anchored to the signal's real entryPrice (and tier-2 split entry if present)
  // WITHOUT ever fabricating SL/TP or changing direction!
  const halfBand = Math.min(Math.abs(baseEntry - sl) * 0.15, baseEntry * 0.0015);
  const rawZoneLow = dir === 'LONG' ? Math.max(sl + 1e-6, baseEntry - halfBand) : baseEntry;
  const rawZoneHigh = dir === 'LONG' ? baseEntry : Math.min(sl - 1e-6, baseEntry + halfBand);
  const zoneLow = roundTo(Math.min(rawZoneLow, rawZoneHigh), prec);
  const zoneHigh = roundTo(Math.max(rawZoneLow, rawZoneHigh), prec);

  const evaluated = evaluateScenarioDecision({
    instrumentKey: canonicalInstrumentKey,
    symbol: params.symbol,
    holdingIntent: params.holdingIntent,
    direction: dir,
    style: params.style,
    // Strictly keep decision/trigger/chart timeframe honest — NEVER fabricate cross-timeframe confirmation
    decisionTimeframe: sig.timeframe,
    triggerTimeframe: sig.timeframe,
    chartTimeframe: params.chartTimeframe,
    candles: params.candles,
    currentPrice: params.currentPrice,
    planZoneLow: zoneLow,
    planZoneHigh: zoneHigh,
    stopLossPrice: sl,
    tp1Price: tp1,
    tp2Price: tp2,
    hasOpenPosition: params.hasOpenPosition,
    isRiskBlocked: params.isRiskBlocked,
    riskBlockReason: params.riskBlockReason,
    planId: sig.id,
    planVersion: 1,
    nowSec,
    quoteUpdatedAtSec: actualQuoteSec,
    isSyntheticDemo: false,
  });

  // Allow prefill for validated DIRECT / MOMENTUM_BREAKOUT or IN_PLAN_ZONE setups ONLY
  const canPrefillValidated =
    evaluated.hasExecutablePlan &&
    (evaluated.status === 'IN_PLAN_ZONE' ||
      ((setup.entryMode === 'DIRECT' || setup.entryMode === 'MOMENTUM_BREAKOUT') &&
        evaluated.status !== 'INVALIDATED' &&
        evaluated.status !== 'OBSERVE_ONLY'));

  return {
    ...evaluated,
    exchange: params.venueId.toUpperCase(),
    productLabel,
    sourceSignalId: sig.id,
    sourceMarketType: inferSignalMarketType(sig.symbol, sig.marketType),
    canPrefillNewEntry: canPrefillValidated,
  };
}

/**
 * Shared guard for Scenario Card prefill, Quick Prefill, and Order Submission paths:
 * ensures observe-only signals cannot be coerced into executable entries and spot strategy prices
 * cannot leak into perpetual/futures tickets (while keeping explicit independent manual ideas and
 * exit/protection actions unblocked).
 */
export function validateTicketPrefillAndSubmit(params: {
  intent: 'SCENARIO_PLAN' | 'RADAR_PREFILL' | 'INDEPENDENT_MANUAL_IDEA' | 'EXIT_OR_PROTECTION';
  decision?: ScenarioDecisionSnapshot | null;
  sourceSymbol?: string;
  sourceMarketType?: MarketType;
  sourceVenueId?: string;
  targetSymbol: SymbolId;
  targetMarketType: MarketType;
  targetVenueId: string;
}): { ok: boolean; code: string | null; reason: string | null } {
  if (params.intent === 'EXIT_OR_PROTECTION') {
    return { ok: true, code: null, reason: null };
  }

  if (params.intent === 'INDEPENDENT_MANUAL_IDEA') {
    // Independent manual ideas are allowed without an executable system signal,
    // but still must NOT cross-contaminate symbol/market if a source symbol was supplied.
    if (params.sourceSymbol) {
      const m = isExactInstrumentAndMarketMatch({
        sourceSymbol: params.sourceSymbol,
        sourceMarketType: params.sourceMarketType,
        sourceVenueId: params.sourceVenueId,
        targetSymbol: params.targetSymbol,
        targetMarketType: params.targetMarketType,
        targetVenueId: params.targetVenueId,
      });
      if (!m.ok) {
        return { ok: false, code: m.reasonCode, reason: m.reasonText };
      }
    }
    return { ok: true, code: null, reason: null };
  }

  // SCENARIO_PLAN or RADAR_PREFILL
  if (params.sourceSymbol) {
    const m = isExactInstrumentAndMarketMatch({
      sourceSymbol: params.sourceSymbol,
      sourceMarketType: params.sourceMarketType,
      sourceVenueId: params.sourceVenueId,
      targetSymbol: params.targetSymbol,
      targetMarketType: params.targetMarketType,
      targetVenueId: params.targetVenueId,
    });
    if (!m.ok) {
      return { ok: false, code: m.reasonCode, reason: m.reasonText };
    }
  }

  if (params.decision) {
    const decCheck = isExactInstrumentAndMarketMatch({
      sourceSymbol: params.decision.symbol,
      sourceMarketType: params.decision.sourceMarketType,
      sourceVenueId: params.decision.exchange,
      targetSymbol: params.targetSymbol,
      targetMarketType: params.targetMarketType,
      targetVenueId: params.targetVenueId,
    });
    if (!decCheck.ok) {
      return { ok: false, code: decCheck.reasonCode, reason: decCheck.reasonText };
    }
    if (
      !params.decision.hasExecutablePlan ||
      !params.decision.plan ||
      !params.decision.canPrefillNewEntry ||
      params.decision.status === 'OBSERVE_ONLY' ||
      params.decision.status === 'INVALIDATED'
    ) {
      return {
        ok: false,
        code: params.decision.observeReasonCode ?? 'OBSERVE_ONLY',
        reason:
          params.decision.invalidationReason ??
          '当前场景为仅观察或已失效状态，禁止强转为可执行开仓预填。',
      };
    }
  }

  return { ok: true, code: null, reason: null };
}

export function makeDemoCandles(lastClose: number): Candle[] {
  const baseTime = 1766000000;
  const out: Candle[] = [];
  for (let i = 0; i < 36; i++) {
    const close = i === 35 ? lastClose : roundTo(94 + (i / 35) * 6.5, 2);
    const open = i === 0 ? 93.8 : out[i - 1].close;
    out.push({
      time: baseTime + i * 300,
      open,
      high: roundTo(Math.max(open, close) + 0.5, 2),
      low: roundTo(Math.min(open, close) - 0.4, 2),
      close,
      volume: 1200 + i * 30,
    });
  }
  return out;
}

/**
 * Deterministic Batch 1 Synthetic Demo Cases (1B + 1C #1, #2, #6).
 * Uses zero live credentials and triggers zero real orders.
 */
export const BATCH1_SYNTHETIC_DECISION_CASES: SyntheticDecisionDemoCase[] = [
  {
    id: 'CASE_AWAY_102_3R_TO_1R',
    label: '案例 A · 原区间 99–100，现价 102（3R→1R）',
    shortTag: '离开计划区 102',
    description: '演示 1B / 1C#2：高周期仍上行但现价已离开 99–100 计划区，追高至 102 使 3R 降至 1R、同数量风险 +100%，且绝不默默移动原止损 98 / 目标 106。',
    decision: evaluateScenarioDecision({
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      symbol: 'NVDA/USDT:PERP',
      holdingIntent: 'INTRADAY',
      direction: 'LONG',
      style: 'LEFT_PROBE',
      decisionTimeframe: '1h',
      triggerTimeframe: '5m',
      chartTimeframe: '15m',
      candles: makeDemoCandles(102),
      currentPrice: 102,
      supportLevel: 99,
      planZoneLow: 99,
      planZoneHigh: 100,
      stopLossPrice: 98,
      tp1Price: 106,
      planId: 'SIM-PLAN-PULLBACK-100',
      planVersion: 1,
      nowSec: 1766014400,
      quoteUpdatedAtSec: 1766014395,
      isSyntheticDemo: true,
    }),
  },
  {
    id: 'CASE_IN_ZONE_9980',
    label: '案例 B · 价格回踩至 99.80（计划区内可执行）',
    shortTag: '计划区内 99.8',
    description: '演示 1C#1：现价 99.80 落在原计划 99–100 内，用户手动点击确认仍归为「遵循计划」。',
    decision: evaluateScenarioDecision({
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      symbol: 'NVDA/USDT:PERP',
      holdingIntent: 'INTRADAY',
      direction: 'LONG',
      style: 'LEFT_PROBE',
      decisionTimeframe: '1h',
      triggerTimeframe: '5m',
      chartTimeframe: '15m',
      candles: makeDemoCandles(99.8),
      currentPrice: 99.8,
      supportLevel: 99,
      planZoneLow: 99,
      planZoneHigh: 100,
      stopLossPrice: 98,
      tp1Price: 106,
      planId: 'SIM-PLAN-PULLBACK-100',
      planVersion: 1,
      nowSec: 1766014400,
      quoteUpdatedAtSec: 1766014395,
      isSyntheticDemo: true,
    }),
  },
  {
    id: 'CASE_INVALIDATED_9970',
    label: '案例 C · 100 支撑 5m 收 99.70（计划失效）',
    shortTag: '失守作废 99.7',
    description: '演示回归用例 #2：100 支撑 5m 收盘 99.70 后计划立即失效，移出可执行列表并禁用新开仓预填，切换风格也无法重新激活。',
    decision: evaluateScenarioDecision({
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      symbol: 'NVDA/USDT:PERP',
      holdingIntent: 'INTRADAY',
      direction: 'LONG',
      style: 'LEFT_PROBE',
      decisionTimeframe: '1h',
      triggerTimeframe: '5m',
      chartTimeframe: '15m',
      candles: makeDemoCandles(99.7),
      currentPrice: 99.7,
      supportLevel: 100,
      planZoneLow: 99.8,
      planZoneHigh: 100.4,
      stopLossPrice: 98.5,
      tp1Price: 104.5,
      triggerBarClose: 99.7,
      hasOpenPosition: true,
      planId: 'SIM-PLAN-SUPPORT-100',
      planVersion: 2,
      nowSec: 1766014400,
      quoteUpdatedAtSec: 1766014395,
      isSyntheticDemo: true,
    }),
  },
  {
    id: 'CASE_RECLAIM_WAIT',
    label: '案例 D · 失守后等收复（未破止损仅观察）',
    shortTag: '失守等收复',
    description: '演示「失守后等收复」分支：现价位于计划区下沿 99 下方（98.6），尚未触及硬止损 98，等待 5m 重新站回 99 上方确认。',
    decision: evaluateScenarioDecision({
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      symbol: 'NVDA/USDT:PERP',
      holdingIntent: 'INTRADAY',
      direction: 'LONG',
      style: 'RECLAIM_CONFIRM',
      decisionTimeframe: '1h',
      triggerTimeframe: '5m',
      chartTimeframe: '15m',
      candles: makeDemoCandles(98.6),
      currentPrice: 98.6,
      supportLevel: 98.2,
      planZoneLow: 99,
      planZoneHigh: 100,
      stopLossPrice: 98,
      tp1Price: 106,
      planId: 'SIM-PLAN-RECLAIM-99',
      planVersion: 1,
      nowSec: 1766014400,
      quoteUpdatedAtSec: 1766014395,
      isSyntheticDemo: true,
    }),
  },
];
