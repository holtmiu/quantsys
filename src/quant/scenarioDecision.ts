import { describeInstrument } from './instrument.ts';
import { calculateEMA } from './indicators.ts';
import type { Candle, MarketType, SymbolId, Timeframe } from './types.ts';

export type HoldingIntent = 'INTRADAY' | 'SWING';
export type ExecutionStyle = 'LEFT_PROBE' | 'RECLAIM_CONFIRM' | 'BREAKOUT_CONFIRM';
export type ScenarioId = 'STRONG_PULLBACK_LONG' | 'RECLAIM_AFTER_BREAKDOWN';

export type ScenarioDecisionStatus =
  | 'IN_PLAN_ZONE'
  | 'AWAY_WAIT_PULLBACK'
  | 'WAIT_RECLAIM'
  | 'OBSERVE_ONLY'
  | 'INVALIDATED';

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
  instrumentKey: string;
  symbol: SymbolId;
  exchange: string;
  productLabel: string;
  quoteCurrency: string;
  holdingIntent: HoldingIntent;
  holdingIntentLabel: string;
  scenarioId: ScenarioId;
  scenarioLabel: string;
  direction: 'LONG' | 'SHORT';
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
  plan: PlanGeometry;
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

  return {
    decisionId: `DEC-${planId}-${status}-${params.style}`,
    planId,
    version,
    isSyntheticDemo: Boolean(params.isSyntheticDemo),
    instrumentKey,
    symbol: params.symbol,
    exchange: inst.exchange,
    productLabel: getProductLabel(inst.category),
    quoteCurrency: inst.quoteCurrency,
    holdingIntent: params.holdingIntent,
    holdingIntentLabel: HOLDING_INTENT_LABELS[params.holdingIntent],
    scenarioId,
    scenarioLabel,
    direction: params.direction,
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
    canPrefillNewEntry,
    canCreateEntryAlert,
    allowExitAndProtection,
    decisionTimeframe: params.decisionTimeframe,
    triggerTimeframe: params.triggerTimeframe,
    chartTimeframe: params.chartTimeframe,
    marketTimeUtcSec: nowSec,
    marketTimeBeijing: formatBeijingDateTime(nowSec),
    tradingSessionLabel: getSessionLabel(inst.tradingSession),
    currentPrice: params.currentPrice,
    plan,
    deviationSummary,
    indicatorEvidence,
    styleComparisons,
    costDisclaimer: '以上盈亏比仅用于模拟，未计成本；真实预览将同时列示手续费与滑点后的估算。',
  };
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
