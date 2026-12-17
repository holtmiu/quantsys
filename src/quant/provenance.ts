import { calculateEMA, calculateSMA } from './indicators.ts';
import { analyzeIctPriceAction } from './ict.ts';
import {
  DEFAULT_MA_STRATEGY,
  INTRADAY_ICT_SNIPER_PRESET,
  STRATEGY_MODE_LABELS,
  SWING_VOL_TREND_PRESET,
} from './backtest.ts';
import { BINANCE_TOKENIZED_STOCK_TO_FUTURES } from './equityAnchor.ts';
import type {
  Candle,
  ChartRadarPlanProjection,
  MaStrategyConfig,
  MarketType,
  OrderRecord,
  PositionRecord,
  PositionTradeFill,
  ProvenanceHealthReport,
  StrategyMode,
  SymbolId,
  Timeframe,
  TradeStrategyProvenance,
  VenueOpenOrderItem,
  VenuePositionItem,
} from './types.ts';

export const SHORT_STRATEGY_LABELS: Record<StrategyMode, string> = {
  MA_ONLY: '双均线',
  ICT_PRICE_ACTION: 'ICT 价格行为',
  MA_ICT_CONFLUENCE: '均线+ICT共振',
  SWING_VOL_TREND: '波动率趋势',
  INTRADAY_ICT_SNIPER: 'ICT 日内狙击',
  ORB_VWAP: 'ORB+VWAP 突破',
  CONNORS_RSI2: 'RSI(2) 极端均值回归',
  EWMAC_VOL_TARGET: 'EWMAC 波动率动量',
};

const STRATEGY_CLIENT_CODES: Record<StrategyMode, string> = {
  MA_ONLY: 'ma',
  ICT_PRICE_ACTION: 'ict',
  MA_ICT_CONFLUENCE: 'mic',
  SWING_VOL_TREND: 'swg',
  INTRADAY_ICT_SNIPER: 'snp',
  ORB_VWAP: 'orb',
  CONNORS_RSI2: 'rsi',
  EWMAC_VOL_TARGET: 'ewm',
};

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
  '1w': 604800,
  '1M': 2592000,
};

/**
 * Normalizes any spot, perpetual, native exchange ticker, or plain asset string
 * (e.g. `MU/USDT:PERP`, `MU/USDT`, `MUUSDT`, `MUB/USDT`, `MU.US`, `MU`)
 * to its canonical uppercase base asset (`MU`) so futures & spot positions always match.
 */
export function normalizeBaseAsset(symbolOrAsset: string): string {
  if (typeof symbolOrAsset !== 'string') return '';
  let upper = symbolOrAsset.trim().toUpperCase();
  if (!upper) return '';

  // Strip canonical market suffixes
  if (upper.endsWith('/USDT:PERP')) {
    upper = upper.slice(0, -10);
  } else if (upper.endsWith('/USDT')) {
    upper = upper.slice(0, -5);
  } else if (upper.endsWith('/USD')) {
    upper = upper.slice(0, -4);
  } else if (upper.endsWith('.US') || upper.endsWith('.HK') || upper.endsWith('.SH') || upper.endsWith('.SZ')) {
    upper = upper.slice(0, -3);
  } else if (upper.endsWith('.CFFEX')) {
    upper = upper.slice(0, -6);
  } else if (/^[A-Z0-9]{2,12}USDT$/.test(upper) && upper.length > 5) {
    upper = upper.slice(0, -4);
  } else if (/^[A-Z0-9]{2,12}FDUSD$/.test(upper) && upper.length > 6) {
    upper = upper.slice(0, -5);
  }

  // Strip Binance Simple Earn LD prefix if present (only when >3 chars)
  if (upper.startsWith('LD') && upper.length > 3 && !['LDO'].includes(upper)) {
    upper = upper.slice(2);
  }

  // Normalize Binance tokenized stock *B spot base to underlying futures base (e.g. MUB -> MU, SPCXB -> SPCX)
  if (BINANCE_TOKENIZED_STOCK_TO_FUTURES[upper]) {
    return BINANCE_TOKENIZED_STOCK_TO_FUTURES[upper];
  }
  return upper;
}

/**
 * Returns true if two symbols/assets refer to the same tradable underlying
 * across spot, USDT-M perpetual, tokenized stock, or raw exchange ticker forms
 * (e.g. `MU/USDT:PERP`, `MU/USDT`, `MUUSDT`, `MU`, `MUB/USDT` all match).
 */
export function doesPositionMatchSymbol(
  positionSymbolOrAsset: string,
  targetSymbol: string
): boolean {
  const a = positionSymbolOrAsset.trim().toUpperCase();
  const b = targetSymbol.trim().toUpperCase();
  if (!a || !b) return false;
  if (a === b) return true;
  const baseA = normalizeBaseAsset(a);
  const baseB = normalizeBaseAsset(b);
  return Boolean(baseA && baseB && baseA === baseB);
}

/**
 * Finds all live futures positions matching `activeSymbol` across normalized formats
 * (`MU/USDT:PERP`, `MUUSDT`, `MU`, `MU/USDT`, `MUB/USDT`).
 */
export function findMatchingLiveFuturesPositions(
  positions: VenuePositionItem[],
  activeSymbol: SymbolId
): VenuePositionItem[] {
  return positions.filter(
    (p) =>
      p.marketType === 'FUTURES' &&
      Number.isFinite(p.quantity) &&
      Math.abs(p.quantity) > 1e-8 &&
      doesPositionMatchSymbol(p.symbol, activeSymbol)
  );
}

/**
 * Generates a deterministic, exchange-safe `newClientOrderId` (<= 32 alphanumeric + underscore chars)
 * encoding strategy mode + bound timeframe + base asset so every live order is permanently traceable.
 */
export function buildProvenanceClientOrderId(params: {
  strategyMode: StrategyMode;
  boundTimeframe: Timeframe;
  symbol: SymbolId;
  timestampMs?: number;
  nonce?: string;
}): string {
  const code = STRATEGY_CLIENT_CODES[params.strategyMode] ?? 'qd';
  const tf = params.boundTimeframe.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const base = normalizeBaseAsset(params.symbol)
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  const ts = Math.floor((params.timestampMs ?? Date.now()) / 1000).toString(36);
  const rand = (params.nonce ?? Math.random().toString(36).slice(2, 6))
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 4);
  return `qdp_${code}_${tf}_${base}_${ts}${rand}`.slice(0, 32);
}

/**
 * Creates a fresh `TradeStrategyProvenance` record right when an order is placed or manually bound.
 */
export function createTradeProvenanceRecord(params: {
  id?: string;
  clientOrderId?: string;
  exchangeOrderId?: string;
  symbol: SymbolId;
  marketType: MarketType;
  positionSide: 'LONG' | 'SHORT';
  executionMode: 'PAPER' | 'LIVE';
  status?: TradeStrategyProvenance['status'];
  strategyMode: StrategyMode;
  strategyName?: string;
  boundTimeframe: Timeframe;
  strategyParamsSnapshot: Partial<MaStrategyConfig>;
  entryReasonSummary: string;
  convictionScore?: number | null;
  backtestWinRateAtEntry?: number | null;
  backtestPfAtEntry?: number | null;
  checklistSnapshot?: string[];
  plannedEntryPrice: number;
  filledEntryPrice?: number | null;
  quantity: number;
  leverage?: number;
  plannedStopLoss?: number | null;
  plannedTp1?: number | null;
  plannedTp2?: number | null;
  invalidationPrice?: number | null;
  hasExchangeStopLoss?: boolean;
  hasExchangeTakeProfit?: boolean;
  maxValidBars?: number;
  origin?: 'AUTO_IMPRINT' | 'MANUAL_BIND';
  nowSec?: number;
}): TradeStrategyProvenance {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const entryPx =
    params.filledEntryPrice && params.filledEntryPrice > 0
      ? params.filledEntryPrice
      : params.plannedEntryPrice;
  const sl =
    params.plannedStopLoss && Number.isFinite(params.plannedStopLoss) && params.plannedStopLoss > 0
      ? params.plannedStopLoss
      : null;
  const tp1 =
    params.plannedTp1 && Number.isFinite(params.plannedTp1) && params.plannedTp1 > 0
      ? params.plannedTp1
      : null;
  const tp2 =
    params.plannedTp2 && Number.isFinite(params.plannedTp2) && params.plannedTp2 > 0
      ? params.plannedTp2
      : null;
  const plannedRiskUsd =
    sl !== null && entryPx > 0 && params.quantity > 0
      ? Number((Math.abs(entryPx - sl) * params.quantity).toFixed(2))
      : null;
  const rewardDist =
    tp1 !== null && entryPx > 0 ? Math.abs(tp1 - entryPx) : null;
  const riskDist = sl !== null && entryPx > 0 ? Math.abs(entryPx - sl) : null;
  const plannedRr =
    rewardDist !== null && riskDist !== null && riskDist > 1e-8
      ? Number((rewardDist / riskDist).toFixed(2))
      : null;

  const clientOrderId =
    params.clientOrderId ??
    buildProvenanceClientOrderId({
      strategyMode: params.strategyMode,
      boundTimeframe: params.boundTimeframe,
      symbol: params.symbol,
      timestampMs: nowSec * 1000,
    });

  return {
    id: params.id ?? `PRV-${nowSec.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    clientOrderId,
    exchangeOrderId: params.exchangeOrderId,
    symbol: params.symbol,
    normalizedBaseAsset: normalizeBaseAsset(params.symbol),
    marketType: params.marketType,
    positionSide: params.positionSide,
    executionMode: params.executionMode,
    status: params.status ?? 'ACTIVE',
    strategyMode: params.strategyMode,
    strategyName:
      params.strategyName ?? STRATEGY_MODE_LABELS[params.strategyMode] ?? params.strategyMode,
    boundTimeframe: params.boundTimeframe,
    strategyParamsSnapshot: params.strategyParamsSnapshot,
    entryReasonSummary:
      params.entryReasonSummary.trim() ||
      `${params.boundTimeframe} · ${SHORT_STRATEGY_LABELS[params.strategyMode]} 信号触发`,
    convictionScore: params.convictionScore ?? null,
    backtestWinRateAtEntry: params.backtestWinRateAtEntry ?? null,
    backtestPfAtEntry: params.backtestPfAtEntry ?? null,
    checklistSnapshot: params.checklistSnapshot,
    plannedEntryPrice: params.plannedEntryPrice,
    filledEntryPrice: params.filledEntryPrice ?? null,
    quantity: params.quantity,
    leverage: params.leverage,
    plannedStopLoss: sl,
    plannedTp1: tp1,
    plannedTp2: tp2,
    invalidationPrice:
      params.invalidationPrice && Number.isFinite(params.invalidationPrice) && params.invalidationPrice > 0
        ? params.invalidationPrice
        : sl,
    plannedRiskUsd,
    plannedRr,
    hasExchangeStopLoss: Boolean(params.hasExchangeStopLoss ?? sl !== null),
    hasExchangeTakeProfit: Boolean(params.hasExchangeTakeProfit ?? tp1 !== null),
    maxValidBars: params.maxValidBars ?? 24,
    origin: params.origin ?? 'AUTO_IMPRINT',
    createdAt: nowSec,
    updatedAt: nowSec,
  };
}

/**
 * Triple-association resolver for open or historical orders:
 * 1) `clientOrderId`, 2) `exchangeOrderId`, 3) normalized `symbol + positionSide` (most recent active/open).
 */
export function matchProvenanceForOrder(
  records: TradeStrategyProvenance[],
  order: {
    clientOrderId?: string;
    exchangeOrderId?: string;
    provenanceId?: string;
    symbol: SymbolId;
    side: 'BUY' | 'SELL';
    futuresAction?: string;
    marketType?: MarketType;
    timestamp?: number;
  }
): TradeStrategyProvenance | null {
  if (records.length === 0) return null;
  if (order.provenanceId) {
    const byId = records.find((r) => r.id === order.provenanceId);
    if (byId) return byId;
  }
  if (order.clientOrderId) {
    const byClient = records.find((r) => r.clientOrderId && r.clientOrderId === order.clientOrderId);
    if (byClient) return byClient;
  }
  if (order.exchangeOrderId) {
    const byEx = records.find(
      (r) => r.exchangeOrderId && r.exchangeOrderId === order.exchangeOrderId
    );
    if (byEx) return byEx;
  }

  const targetSide: 'LONG' | 'SHORT' =
    order.futuresAction === 'OPEN_SHORT' || order.futuresAction === 'CLOSE_SHORT'
      ? 'SHORT'
      : 'LONG';
  const candidates = records
    .filter(
      (r) =>
        doesPositionMatchSymbol(r.symbol, order.symbol) &&
        r.positionSide === targetSide &&
        (!order.marketType || r.marketType === order.marketType)
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (candidates.length === 0) return null;
  if (order.timestamp) {
    const near = candidates.find((c) => Math.abs(c.createdAt - order.timestamp!) <= 1800);
    if (near) return near;
  }
  return candidates[0];
}

/**
 * Triple-association resolver for an active position (live Futures, live Spot, or Paper).
 */
export function matchProvenanceForPosition(
  records: TradeStrategyProvenance[],
  pos: {
    symbol: SymbolId;
    side: 'LONG' | 'SHORT';
    marketType: MarketType;
    executionMode: 'PAPER' | 'LIVE';
  }
): TradeStrategyProvenance | null {
  if (records.length === 0) return null;
  const activeMatches = records
    .filter(
      (r) =>
        r.status !== 'CANCELED' &&
        r.status !== 'CLOSED' &&
        r.executionMode === pos.executionMode &&
        r.positionSide === pos.side &&
        doesPositionMatchSymbol(r.symbol, pos.symbol)
    )
    .sort((a, b) => {
      // Exact marketType match first, then newest updatedAt
      const aExact = a.marketType === pos.marketType ? 1 : 0;
      const bExact = b.marketType === pos.marketType ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      return b.updatedAt - a.updatedAt;
    });

  if (activeMatches.length > 0) return activeMatches[0];

  // Fallback: match even if executionMode differs only for MANUAL_BIND records
  const manualFallback = records
    .filter(
      (r) =>
        r.origin === 'MANUAL_BIND' &&
        r.status !== 'CANCELED' &&
        r.status !== 'CLOSED' &&
        r.positionSide === pos.side &&
        doesPositionMatchSymbol(r.symbol, pos.symbol)
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return manualFallback[0] ?? null;
}

function resolveStrategyParamsForHealth(provenance: TradeStrategyProvenance): {
  fastPeriod: number;
  slowPeriod: number;
  maType: 'EMA' | 'SMA';
  ictSwingLookback: number;
} {
  const basePreset =
    provenance.strategyMode === 'SWING_VOL_TREND'
      ? SWING_VOL_TREND_PRESET
      : provenance.strategyMode === 'INTRADAY_ICT_SNIPER'
        ? INTRADAY_ICT_SNIPER_PRESET
        : DEFAULT_MA_STRATEGY;
  const snap = provenance.strategyParamsSnapshot ?? {};
  const defaultFast =
    provenance.strategyMode === 'EWMAC_VOL_TARGET'
      ? 16
      : provenance.strategyMode === 'CONNORS_RSI2'
        ? 5
        : basePreset.fastPeriod;
  const defaultSlow =
    provenance.strategyMode === 'EWMAC_VOL_TARGET'
      ? 64
      : provenance.strategyMode === 'CONNORS_RSI2'
        ? 200
        : basePreset.slowPeriod;
  return {
    fastPeriod: Math.max(2, Math.round(snap.fastPeriod ?? defaultFast)),
    slowPeriod: Math.max(5, Math.round(snap.slowPeriod ?? defaultSlow)),
    maType:
      provenance.strategyMode === 'CONNORS_RSI2'
        ? 'SMA'
        : snap.maType === 'SMA'
          ? 'SMA'
          : basePreset.maType,
    ictSwingLookback: Math.max(2, Math.round(snap.ictSwingLookback ?? basePreset.ictSwingLookback ?? 3)),
  };
}

/**
 * Pure, independent Thesis Health Evaluator (Task 2).
 * Evaluates whether the position or pending limit order's ORIGINAL bound strategy & timeframe
 * thesis is still VALID, ready for TAKE_PROFIT_ALERT, or THESIS_BROKEN — completely independent
 * of whichever symbol/timeframe/strategy the user is currently viewing on the main chart.
 */
export function evaluateProvenanceHealth(params: {
  provenance: TradeStrategyProvenance | null;
  candles: Candle[];
  currentPrice: number;
  isOpenOrder?: boolean;
  hasExchangeStopLoss?: boolean;
  nowSec?: number;
}): ProvenanceHealthReport {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const { provenance, candles, currentPrice, isOpenOrder = false } = params;

  if (!provenance) {
    return {
      status: 'UNTRACKED',
      headline: '手动外部单 · 未绑定策略',
      detail: '未检测到开仓策略烙印，点击绑定监护周期与参考止损止盈位以启用实时体检。',
      reasonCodes: ['UNTRACKED'],
      distanceToStopPct: null,
      distanceToTp1Pct: null,
      distanceToEntryPct: null,
      invalidationProgressPct: null,
      nakedRiskWarning: false,
      evaluatedAt: nowSec,
      boundTimeframe: null,
      strategyMode: null,
      strategyShortName: null,
    };
  }

  const tf = provenance.boundTimeframe;
  const shortName = SHORT_STRATEGY_LABELS[provenance.strategyMode] ?? provenance.strategyName;
  const tag = `[${tf}·${shortName}]`;
  const isLong = provenance.positionSide === 'LONG';
  const livePx =
    Number.isFinite(currentPrice) && currentPrice > 0
      ? currentPrice
      : candles.length > 0
        ? candles[candles.length - 1].close
        : provenance.filledEntryPrice ?? provenance.plannedEntryPrice;

  const entryPx =
    provenance.filledEntryPrice && provenance.filledEntryPrice > 0
      ? provenance.filledEntryPrice
      : provenance.plannedEntryPrice;
  const sl =
    provenance.plannedStopLoss && provenance.plannedStopLoss > 0
      ? provenance.plannedStopLoss
      : null;
  const tp1 =
    provenance.plannedTp1 && provenance.plannedTp1 > 0 ? provenance.plannedTp1 : null;
  const invPx =
    provenance.invalidationPrice && provenance.invalidationPrice > 0
      ? provenance.invalidationPrice
      : sl;
  const hasSlProtection =
    params.hasExchangeStopLoss !== undefined
      ? params.hasExchangeStopLoss
      : Boolean(provenance.hasExchangeStopLoss);

  // Distances relative to live price
  const distanceToStopPct =
    sl !== null && livePx > 0
      ? Number((((isLong ? livePx - sl : sl - livePx) / livePx) * 100).toFixed(2))
      : null;
  const distanceToTp1Pct =
    tp1 !== null && livePx > 0
      ? Number((((isLong ? tp1 - livePx : livePx - tp1) / livePx) * 100).toFixed(2))
      : null;
  const distanceToEntryPct =
    entryPx > 0 && livePx > 0
      ? Number((((livePx - entryPx) / entryPx) * 100).toFixed(2))
      : null;

  // Invalidation progress bar (0% at entry, 100% when breached invalidation line)
  let invalidationProgressPct: number | null = null;
  if (invPx !== null && entryPx > 0 && Math.abs(entryPx - invPx) > 1e-8) {
    const adverseMove = isLong ? entryPx - livePx : livePx - entryPx;
    const totalRoom = Math.abs(entryPx - invPx);
    invalidationProgressPct = Math.max(
      0,
      Math.min(100, Math.round((adverseMove / totalRoom) * 100))
    );
  }

  // Evaluate technical indicators strictly on boundTimeframe candles
  const stratParams = resolveStrategyParamsForHealth(provenance);
  const closes = candles.map((c) => c.close);
  const fastSeries =
    closes.length >= stratParams.fastPeriod
      ? stratParams.maType === 'SMA'
        ? calculateSMA(closes, stratParams.fastPeriod)
        : calculateEMA(closes, stratParams.fastPeriod)
      : [];
  const slowSeries =
    closes.length >= stratParams.slowPeriod
      ? stratParams.maType === 'SMA'
        ? calculateSMA(closes, stratParams.slowPeriod)
        : calculateEMA(closes, stratParams.slowPeriod)
      : [];

  const lastIdx = candles.length - 1;
  const prevIdx = candles.length - 2;
  const fastNow = lastIdx >= 0 ? fastSeries[lastIdx] ?? null : null;
  const slowNow = lastIdx >= 0 ? slowSeries[lastIdx] ?? null : null;
  const fastPrev = prevIdx >= 0 ? fastSeries[prevIdx] ?? null : null;
  const slowPrev = prevIdx >= 0 ? slowSeries[prevIdx] ?? null : null;

  const maBearish = fastNow !== null && slowNow !== null && fastNow < slowNow;
  const maBullish = fastNow !== null && slowNow !== null && fastNow > slowNow;
  const maDeathCross =
    fastNow !== null &&
    slowNow !== null &&
    fastPrev !== null &&
    slowPrev !== null &&
    fastPrev >= slowPrev &&
    fastNow < slowNow;
  const maGoldenCross =
    fastNow !== null &&
    slowNow !== null &&
    fastPrev !== null &&
    slowPrev !== null &&
    fastPrev <= slowPrev &&
    fastNow > slowNow;

  const usesIct = provenance.strategyMode !== 'MA_ONLY';
  const ict =
    usesIct && candles.length >= 20
      ? analyzeIctPriceAction(candles, { swingLookback: stratParams.ictSwingLookback })
      : null;
  const recentChoch = ict
    ? ict.structureEvents
        .filter((e) => e.type === 'CHOCH' && lastIdx - e.index <= 8)
        .sort((a, b) => b.index - a.index)[0] ?? null
    : null;
  const recentSweep = ict
    ? ict.liquiditySweeps
        .filter((s) => lastIdx - s.index <= 4)
        .sort((a, b) => b.index - a.index)[0] ?? null
    : null;

  const reasonCodes: string[] = [];

  // --------------------------------------------------------------------------
  // BRANCH A: PENDING LIMIT ORDER (isOpenOrder === true)
  // --------------------------------------------------------------------------
  if (isOpenOrder) {
    const brokenReasons: string[] = [];

    if (invPx !== null) {
      const breachedInv = isLong ? livePx <= invPx : livePx >= invPx;
      if (breachedInv) {
        reasonCodes.push('INVALIDATION_BREACHED');
        brokenReasons.push(`现价已跌破/突破作废线 ${invPx.toFixed(2)}`);
      }
    }

    const tfSec = TIMEFRAME_SECONDS[tf] ?? 900;
    const maxBars = provenance.maxValidBars ?? 24;
    const elapsedBars = Math.floor(Math.max(0, nowSec - provenance.createdAt) / tfSec);
    if (elapsedBars > maxBars) {
      reasonCodes.push('ORDER_EXPIRED');
      brokenReasons.push(`挂单已挂出 ${elapsedBars} 根 ${tf} K线（超有效上限 ${maxBars} 根）`);
    }

    const biasFlippedAgainst =
      (isLong && maBearish && (!ict || ict.bias === 'BEARISH')) ||
      (!isLong && maBullish && (!ict || ict.bias === 'BULLISH'));
    if (biasFlippedAgainst && candles.length >= stratParams.slowPeriod) {
      reasonCodes.push('HTF_BIAS_REVERSED');
      brokenReasons.push(`原周期 ${tf} 多空偏见已反向翻转`);
    }

    if (brokenReasons.length > 0) {
      return {
        status: 'THESIS_BROKEN',
        headline: '挂单已失效',
        detail: `${tag} ${brokenReasons.join('；')}，建议一键撤销该失效挂单。`,
        reasonCodes,
        distanceToStopPct,
        distanceToTp1Pct,
        distanceToEntryPct,
        invalidationProgressPct: Math.max(invalidationProgressPct ?? 100, 100),
        nakedRiskWarning: false,
        evaluatedAt: nowSec,
        boundTimeframe: tf,
        strategyMode: provenance.strategyMode,
        strategyShortName: shortName,
      };
    }

    const distText =
      distanceToEntryPct !== null
        ? `距挂单触发还差 ${Math.abs(distanceToEntryPct).toFixed(2)}%`
        : '等待触发';
    return {
      status: 'VALID',
      headline: '挂单逻辑有效',
      detail: `${tag} 原策略结构未破 · ${distText}`,
      reasonCodes: ['VALID_PENDING'],
      distanceToStopPct,
      distanceToTp1Pct,
      distanceToEntryPct,
      invalidationProgressPct,
      nakedRiskWarning: false,
      evaluatedAt: nowSec,
      boundTimeframe: tf,
      strategyMode: provenance.strategyMode,
      strategyShortName: shortName,
    };
  }

  // --------------------------------------------------------------------------
  // BRANCH B: ACTIVE FILLED POSITION (isOpenOrder === false)
  // --------------------------------------------------------------------------
  const brokenReasons: string[] = [];

  // 1. Stop loss breach check
  if (sl !== null) {
    const slBreached = isLong ? livePx <= sl : livePx >= sl;
    if (slBreached) {
      reasonCodes.push('STOP_LOSS_BREACHED');
      brokenReasons.push(
        isLong
          ? `现价已跌穿原定止损 ${sl.toFixed(2)}`
          : `现价已涨穿原定止损 ${sl.toFixed(2)}`
      );
    }
  }

  // 2. Strategy-specific thesis invalidation check on boundTimeframe
  if (candles.length >= Math.min(20, stratParams.slowPeriod)) {
    if (provenance.strategyMode === 'MA_ONLY') {
      if (isLong && (maDeathCross || (maBearish && slowNow !== null && livePx < slowNow * 0.997))) {
        reasonCodes.push('MA_REVERSAL');
        brokenReasons.push(
          maDeathCross
            ? `原 ${tf} 周期双均线触发死叉反转`
            : `现价与快线均跌破慢均线(${stratParams.slowPeriod})`
        );
      } else if (!isLong && (maGoldenCross || (maBullish && slowNow !== null && livePx > slowNow * 1.003))) {
        reasonCodes.push('MA_REVERSAL');
        brokenReasons.push(
          maGoldenCross
            ? `原 ${tf} 周期双均线触发金叉反转`
            : `现价与快线均站上慢均线(${stratParams.slowPeriod})`
        );
      }
    } else if (
      provenance.strategyMode === 'SWING_VOL_TREND' ||
      provenance.strategyMode === 'EWMAC_VOL_TARGET' ||
      provenance.strategyMode === 'ORB_VWAP'
    ) {
      if (isLong && slowNow !== null && livePx < slowNow && maBearish) {
        reasonCodes.push('TREND_BROKEN');
        brokenReasons.push(`原 ${tf} 周期已跌破趋势中枢 EMA${stratParams.slowPeriod}`);
      } else if (!isLong && slowNow !== null && livePx > slowNow && maBullish) {
        reasonCodes.push('TREND_BROKEN');
        brokenReasons.push(`原 ${tf} 周期已突破趋势中枢 EMA${stratParams.slowPeriod}`);
      }
    } else if (provenance.strategyMode === 'CONNORS_RSI2') {
      if (isLong && slowNow !== null && livePx < slowNow * 0.995) {
        reasonCodes.push('SMA200_TREND_BROKEN');
        brokenReasons.push(`现价已跌破长期牛熊线 SMA${stratParams.slowPeriod}`);
      }
    } else {
      // ICT_PRICE_ACTION / MA_ICT_CONFLUENCE / INTRADAY_ICT_SNIPER
      if (isLong) {
        if (recentChoch && recentChoch.direction === 'BEARISH') {
          reasonCodes.push('ICT_CHOCH_REVERSAL');
          brokenReasons.push(`原 ${tf} 周期触发看跌 CHoCH↓ 结构破位`);
        } else if (ict?.bias === 'BEARISH' && maBearish) {
          reasonCodes.push('STRUCTURE_AND_MA_FLIPPED');
          brokenReasons.push(`原 ${tf} 周期 ICT 结构与均线双双转空`);
        }
      } else {
        if (recentChoch && recentChoch.direction === 'BULLISH') {
          reasonCodes.push('ICT_CHOCH_REVERSAL');
          brokenReasons.push(`原 ${tf} 周期触发看涨 CHoCH↑ 结构反转`);
        } else if (ict?.bias === 'BULLISH' && maBullish) {
          reasonCodes.push('STRUCTURE_AND_MA_FLIPPED');
          brokenReasons.push(`原 ${tf} 周期 ICT 结构与均线双双转多`);
        }
      }
    }
  }

  if (brokenReasons.length > 0) {
    const nakedRiskWarning = !hasSlProtection;
    const prefix = nakedRiskWarning
      ? '⚠️ 无止损裸奔且原策略已破位，建议立即平仓/补设止损！'
      : '';
    return {
      status: 'THESIS_BROKEN',
      headline: nakedRiskWarning ? '无止损裸奔 · 原策略已破位' : '原策略已失效',
      detail: `${prefix}${prefix ? ' ' : ''}${tag} ${brokenReasons.join('；')}`,
      reasonCodes: nakedRiskWarning ? ['NAKED_NO_STOP_LOSS', ...reasonCodes] : reasonCodes,
      distanceToStopPct,
      distanceToTp1Pct,
      distanceToEntryPct,
      invalidationProgressPct: 100,
      nakedRiskWarning,
      evaluatedAt: nowSec,
      boundTimeframe: tf,
      strategyMode: provenance.strategyMode,
      strategyShortName: shortName,
    };
  }

  // 3. Take-profit / breakeven lock alert
  const inProfitPct =
    entryPx > 0 ? ((isLong ? livePx - entryPx : entryPx - livePx) / entryPx) * 100 : 0;
  const hitTp1 = tp1 !== null && (isLong ? livePx >= tp1 : livePx <= tp1);
  const sweepTakeProfit =
    inProfitPct >= 0.8 &&
    recentSweep !== null &&
    ((isLong && recentSweep.kind === 'BSL_SWEEP') || (!isLong && recentSweep.kind === 'SSL_SWEEP'));

  if (hitTp1 || sweepTakeProfit) {
    const tpDetail = hitTp1
      ? `${tag} 现价已到达原定 TP1 (${tp1!.toFixed(2)})，建议分批止盈并上移止损至保本价`
      : `${tag} 浮盈 +${inProfitPct.toFixed(2)}% 且出现扫流动性受阻 (${recentSweep!.kind === 'BSL_SWEEP' ? 'BSL' : 'SSL'})，建议锁利推保本`;
    return {
      status: 'TAKE_PROFIT_ALERT',
      headline: '建议锁利 / 推保本',
      detail: tpDetail,
      reasonCodes: [hitTp1 ? 'TP1_REACHED' : 'LIQUIDITY_SWEEP_PROFIT_LOCK'],
      distanceToStopPct,
      distanceToTp1Pct,
      distanceToEntryPct,
      invalidationProgressPct,
      nakedRiskWarning: false,
      evaluatedAt: nowSec,
      boundTimeframe: tf,
      strategyMode: provenance.strategyMode,
      strategyShortName: shortName,
    };
  }

  // 4. Valid & intact
  const slBufferText =
    distanceToStopPct !== null
      ? `距原定止损尚有 ${Math.max(0, distanceToStopPct).toFixed(2)}%`
      : hasSlProtection
        ? '已挂保护单'
        : '建议补充止损保护';
  return {
    status: 'VALID',
    headline: '原策略仍适用',
    detail: `${tag} 逻辑完好 · ${slBufferText}`,
    reasonCodes: ['THESIS_INTACT'],
    distanceToStopPct,
    distanceToTp1Pct,
    distanceToEntryPct,
    invalidationProgressPct,
    nakedRiskWarning: false,
    evaluatedAt: nowSec,
    boundTimeframe: tf,
    strategyMode: provenance.strategyMode,
    strategyShortName: shortName,
  };
}

/**
 * Converts a `TradeStrategyProvenance` record into a `ChartRadarPlanProjection` so clicking
 * `[🎯 还原视图]` immediately draws Entry + SL + TP1 + TP2 + Invalidation lines on the K-line chart.
 */
export function buildProjectionFromProvenance(
  provenance: TradeStrategyProvenance,
  overrideEntryPrice?: number
): ChartRadarPlanProjection {
  const entryPrice =
    overrideEntryPrice && overrideEntryPrice > 0
      ? overrideEntryPrice
      : provenance.filledEntryPrice && provenance.filledEntryPrice > 0
        ? provenance.filledEntryPrice
        : provenance.plannedEntryPrice;
  const isLong = provenance.positionSide === 'LONG';
  const stopLossPrice =
    provenance.plannedStopLoss && provenance.plannedStopLoss > 0
      ? provenance.plannedStopLoss
      : Number((entryPrice * (isLong ? 0.97 : 1.03)).toFixed(4));
  const tp1Price =
    provenance.plannedTp1 && provenance.plannedTp1 > 0 ? provenance.plannedTp1 : undefined;
  const tp2Price =
    provenance.plannedTp2 && provenance.plannedTp2 > 0 ? provenance.plannedTp2 : undefined;
  const targetPrice =
    tp2Price ?? tp1Price ?? Number((entryPrice * (isLong ? 1.06 : 0.94)).toFixed(4));
  const riskDist = Math.abs(entryPrice - stopLossPrice);
  const rewardDist = Math.abs((tp1Price ?? targetPrice) - entryPrice);
  const rr = riskDist > 1e-8 ? Number((rewardDist / riskDist).toFixed(2)) : 1.5;

  return {
    id: `restore-${provenance.id}`,
    symbol: provenance.symbol,
    timeframe: provenance.boundTimeframe,
    direction: provenance.positionSide,
    title: `原开仓计划 · ${provenance.boundTimeframe} ${SHORT_STRATEGY_LABELS[provenance.strategyMode]}`,
    convictionScore: provenance.convictionScore ?? 72,
    entryPrice,
    stopLossPrice,
    tp1Price,
    tp2Price,
    targetPrice,
    cancelIfPriceExceeds:
      provenance.invalidationPrice && provenance.invalidationPrice > 0
        ? provenance.invalidationPrice
        : undefined,
    riskRewardRatio: provenance.plannedRr ?? rr,
    tag: `还原开仓视图 · ${provenance.entryReasonSummary.slice(0, 32)}`,
  };
}

export interface AccountTotalLeveragePreview {
  existingFuturesNotionalUsd: number;
  pendingFuturesNotionalUsd: number;
  currentFuturesNotionalUsd: number;
  newOrderNotionalUsd: number;
  projectedTotalFuturesNotionalUsd: number;
  accountEquityUsd: number;
  currentTotalLeverage: number;
  projectedTotalLeverage: number;
  remainingAvailableMarginUsd: number;
  isHeavyLeverage: boolean;
}

/**
 * Computes cross-symbol total real account futures leverage (Task 4 Bug #2):
 * `(All existing futures positions notional + open futures orders + current new order) / Total Equity`.
 */
export function computeAccountTotalLeveragePreview(params: {
  positions: Array<{
    symbol: string;
    marketType?: MarketType;
    quantity: number;
    avgEntryPrice: number;
    marketValue?: number;
  }>;
  openOrders?: Array<{
    status?: string;
    marketType?: MarketType;
    side: 'BUY' | 'SELL';
    futuresAction?: string;
    reduceOnly?: boolean;
    quantity: number;
    price: number;
    notionalUsdt?: number;
  }>;
  newOrderNotionalUsd: number;
  newOrderMarginUsd: number;
  isNewOrderOpeningFutures: boolean;
  accountEquityUsd: number;
  availableFuturesMarginUsd: number;
  priceMap?: Record<string, number>;
}): AccountTotalLeveragePreview {
  const existingFuturesNotionalUsd = params.positions.reduce((sum, p) => {
    if (p.marketType !== 'FUTURES') return sum;
    const qty = Math.abs(p.quantity);
    if (!Number.isFinite(qty) || qty <= 0) return sum;
    const livePx = params.priceMap?.[p.symbol];
    const notional =
      livePx && livePx > 0
        ? qty * livePx
        : p.marketValue && p.marketValue > 0
          ? p.marketValue
          : qty * Math.max(0, p.avgEntryPrice);
    return sum + notional;
  }, 0);

  const pendingFuturesNotionalUsd = (params.openOrders ?? []).reduce((sum, o) => {
    if (o.status && o.status !== 'OPEN') return sum;
    if (o.marketType !== 'FUTURES') return sum;
    const isReducing =
      o.reduceOnly ||
      o.futuresAction === 'CLOSE_LONG' ||
      o.futuresAction === 'CLOSE_SHORT';
    if (isReducing) return sum;
    const notional =
      o.notionalUsdt && o.notionalUsdt > 0 ? o.notionalUsdt : Math.max(0, o.quantity * o.price);
    return sum + notional;
  }, 0);

  const newNotional = params.isNewOrderOpeningFutures
    ? Math.max(0, params.newOrderNotionalUsd)
    : 0;
  const currentFuturesNotionalUsd = existingFuturesNotionalUsd + pendingFuturesNotionalUsd;
  const projectedTotalFuturesNotionalUsd =
    currentFuturesNotionalUsd + newNotional;
  const eq = Math.max(0, params.accountEquityUsd);
  const currentTotalLeverage = eq > 0 ? currentFuturesNotionalUsd / eq : 0;
  const projectedTotalLeverage = eq > 0 ? projectedTotalFuturesNotionalUsd / eq : 0;
  const remainingAvailableMarginUsd = Math.max(
    0,
    params.availableFuturesMarginUsd - (params.isNewOrderOpeningFutures ? Math.max(0, params.newOrderMarginUsd) : 0)
  );

  return {
    existingFuturesNotionalUsd: Number(existingFuturesNotionalUsd.toFixed(2)),
    pendingFuturesNotionalUsd: Number(pendingFuturesNotionalUsd.toFixed(2)),
    currentFuturesNotionalUsd: Number(currentFuturesNotionalUsd.toFixed(2)),
    newOrderNotionalUsd: Number(newNotional.toFixed(2)),
    projectedTotalFuturesNotionalUsd: Number(projectedTotalFuturesNotionalUsd.toFixed(2)),
    accountEquityUsd: Number(eq.toFixed(2)),
    currentTotalLeverage: Number(currentTotalLeverage.toFixed(2)),
    projectedTotalLeverage: Number(projectedTotalLeverage.toFixed(2)),
    remainingAvailableMarginUsd: Number(remainingAvailableMarginUsd.toFixed(2)),
    isHeavyLeverage: projectedTotalLeverage > 2.0,
  };
}

export interface UnifiedJournalEntry {
  id: string;
  timestamp: number;
  symbol: SymbolId;
  marketType: MarketType;
  sideLabel: string;
  direction: 'LONG' | 'SHORT';
  isClosing: boolean;
  quantity: number;
  fillPrice: number;
  notionalUsd: number;
  status: 'FILLED' | 'CANCELED' | 'REJECTED';
  channelLabel: string;
  strategyMode: StrategyMode | null;
  strategyLabel: string;
  boundTimeframe: Timeframe | null;
  entryReasonSummary: string;
  plannedStopLoss: number | null;
  plannedTp1: number | null;
  plannedTp2: number | null;
  realizedPnlUsd: number | null;
  realizedRMultiple: number | null;
  provenance: TradeStrategyProvenance | null;
  orderRecord: OrderRecord | null;
}

export interface StrategyJournalStat {
  key: StrategyMode | 'UNTRACKED';
  label: string;
  totalTrades: number;
  closedTrades: number;
  wins: number;
  winRatePct: number | null;
  totalPnlUsd: number;
  avgRMultiple: number | null;
}

/**
 * Merges persisted TradeStrategyProvenance records, workspace OrderRecords, and active symbol fills
 * into a clean, deduplicated Executed & Journal list for View B of the Order Blotter Center.
 */
export function buildUnifiedExecutionJournal(params: {
  orders: OrderRecord[];
  provenanceRecords: TradeStrategyProvenance[];
  currentPrices?: Record<string, number>;
}): UnifiedJournalEntry[] {
  const entries: UnifiedJournalEntry[] = [];
  const coveredProvenanceIds = new Set<string>();

  for (const ord of params.orders) {
    if (ord.status === 'OPEN') continue;
    const matched = matchProvenanceForOrder(params.provenanceRecords, ord);
    if (matched) coveredProvenanceIds.add(matched.id);

    const isFutures = ord.marketType === 'FUTURES';
    const isClosing = isFutures
      ? ord.futuresAction === 'CLOSE_LONG' || ord.futuresAction === 'CLOSE_SHORT' || Boolean(ord.reduceOnly)
      : ord.side === 'SELL';
    const direction: 'LONG' | 'SHORT' =
      ord.futuresAction === 'OPEN_SHORT' || ord.futuresAction === 'CLOSE_SHORT'
        ? 'SHORT'
        : matched?.positionSide ?? 'LONG';
    const sideLabel = isFutures && ord.futuresAction
      ? `${
          ord.futuresAction === 'OPEN_LONG'
            ? '开多'
            : ord.futuresAction === 'OPEN_SHORT'
              ? '开空'
              : ord.futuresAction === 'CLOSE_LONG'
                ? '平多'
                : '平空'
        }${ord.leverage ? ` ${ord.leverage}x` : ''}`
      : ord.side === 'BUY'
        ? '买入'
        : '卖出';

    let realizedPnlUsd = matched?.realizedPnlUsd ?? null;
    let realizedRMultiple = matched?.realizedRMultiple ?? null;
    // Estimate realized PnL when closing an order matched to a provenance entry price
    if (realizedPnlUsd === null && isClosing && matched && ord.status === 'FILLED') {
      const openPx = matched.filledEntryPrice ?? matched.plannedEntryPrice;
      if (openPx > 0 && ord.price > 0) {
        realizedPnlUsd = Number(
          ((direction === 'SHORT' ? openPx - ord.price : ord.price - openPx) * ord.quantity).toFixed(2)
        );
        if (matched.plannedRiskUsd && matched.plannedRiskUsd > 0) {
          realizedRMultiple = Number((realizedPnlUsd / matched.plannedRiskUsd).toFixed(2));
        }
      }
    }

    entries.push({
      id: ord.id,
      timestamp: ord.timestamp,
      symbol: ord.symbol,
      marketType: ord.marketType ?? 'SPOT',
      sideLabel,
      direction,
      isClosing,
      quantity: ord.quantity,
      fillPrice: ord.price,
      notionalUsd: ord.notionalUsdt,
      status: ord.status === 'FILLED' ? 'FILLED' : ord.status === 'CANCELED' ? 'CANCELED' : 'REJECTED',
      channelLabel:
        ord.executionChannel === 'LIVE_API'
          ? `${ord.exchange.toUpperCase()} 实盘`
          : ord.executionChannel === 'TESTNET_API'
            ? `${ord.exchange.toUpperCase()} 测试网`
            : '模拟撮合',
      strategyMode: matched?.strategyMode ?? null,
      strategyLabel: matched
        ? `${matched.boundTimeframe} · ${SHORT_STRATEGY_LABELS[matched.strategyMode]}`
        : '手动外部单',
      boundTimeframe: matched?.boundTimeframe ?? null,
      entryReasonSummary:
        matched?.entryReasonSummary ??
        ord.rejectReason ??
        ord.venueMessage ??
        '手动委托执行',
      plannedStopLoss: matched?.plannedStopLoss ?? ord.stopLossPrice ?? null,
      plannedTp1: matched?.plannedTp1 ?? ord.takeProfitPrice ?? null,
      plannedTp2: matched?.plannedTp2 ?? null,
      realizedPnlUsd,
      realizedRMultiple,
      provenance: matched,
      orderRecord: ord,
    });
  }

  // Also include persisted provenance records that weren't in the current volatile order list
  for (const prv of params.provenanceRecords) {
    if (coveredProvenanceIds.has(prv.id) || prv.status === 'OPEN') continue;
    const fillPx = prv.filledEntryPrice ?? prv.plannedEntryPrice;
    const livePx = params.currentPrices?.[prv.symbol];
    let pnlUsd = prv.realizedPnlUsd ?? null;
    let rMult = prv.realizedRMultiple ?? null;
    if (pnlUsd === null && prv.status === 'ACTIVE' && livePx && livePx > 0 && fillPx > 0) {
      pnlUsd = Number(
        ((prv.positionSide === 'SHORT' ? fillPx - livePx : livePx - fillPx) * prv.quantity).toFixed(2)
      );
      if (prv.plannedRiskUsd && prv.plannedRiskUsd > 0) {
        rMult = Number((pnlUsd / prv.plannedRiskUsd).toFixed(2));
      }
    }

    entries.push({
      id: prv.id,
      timestamp: prv.createdAt,
      symbol: prv.symbol,
      marketType: prv.marketType,
      sideLabel:
        prv.marketType === 'FUTURES'
          ? `${prv.positionSide === 'SHORT' ? '开空' : '开多'}${prv.leverage ? ` ${prv.leverage}x` : ''}`
          : prv.positionSide === 'SHORT'
            ? '卖出'
            : '买入',
      direction: prv.positionSide,
      isClosing: prv.status === 'CLOSED',
      quantity: prv.quantity,
      fillPrice: fillPx,
      notionalUsd: Number((fillPx * prv.quantity).toFixed(2)),
      status: prv.status === 'CANCELED' ? 'CANCELED' : 'FILLED',
      channelLabel: prv.executionMode === 'LIVE' ? '实盘账本' : '模拟账本',
      strategyMode: prv.strategyMode,
      strategyLabel: `${prv.boundTimeframe} · ${SHORT_STRATEGY_LABELS[prv.strategyMode]}`,
      boundTimeframe: prv.boundTimeframe,
      entryReasonSummary: prv.entryReasonSummary,
      plannedStopLoss: prv.plannedStopLoss ?? null,
      plannedTp1: prv.plannedTp1 ?? null,
      plannedTp2: prv.plannedTp2 ?? null,
      realizedPnlUsd: pnlUsd,
      realizedRMultiple: rMult,
      provenance: prv,
      orderRecord: null,
    });
  }

  return entries.sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * Computes per-strategy live/paper execution performance metrics so users can filter the journal
 * by strategy and instantly see which strategy actually makes money in real trading.
 */
export function computeStrategyJournalStats(
  entries: UnifiedJournalEntry[]
): StrategyJournalStat[] {
  const buckets = new Map<
    StrategyMode | 'UNTRACKED',
    {
      label: string;
      totalTrades: number;
      closedTrades: number;
      wins: number;
      totalPnlUsd: number;
      rSum: number;
      rCount: number;
    }
  >();

  for (const e of entries) {
    if (e.status !== 'FILLED') continue;
    const key: StrategyMode | 'UNTRACKED' = e.strategyMode ?? 'UNTRACKED';
    const label =
      key === 'UNTRACKED' ? '未绑定/手动' : SHORT_STRATEGY_LABELS[key] ?? key;
    const cur = buckets.get(key) ?? {
      label,
      totalTrades: 0,
      closedTrades: 0,
      wins: 0,
      totalPnlUsd: 0,
      rSum: 0,
      rCount: 0,
    };
    cur.totalTrades += 1;
    if (e.realizedPnlUsd !== null && Number.isFinite(e.realizedPnlUsd)) {
      cur.closedTrades += 1;
      cur.totalPnlUsd += e.realizedPnlUsd;
      if (e.realizedPnlUsd > 0) cur.wins += 1;
    }
    if (e.realizedRMultiple !== null && Number.isFinite(e.realizedRMultiple)) {
      cur.rSum += e.realizedRMultiple;
      cur.rCount += 1;
    }
    buckets.set(key, cur);
  }

  return Array.from(buckets.entries())
    .map(([key, b]) => ({
      key,
      label: b.label,
      totalTrades: b.totalTrades,
      closedTrades: b.closedTrades,
      wins: b.wins,
      winRatePct: b.closedTrades > 0 ? Math.round((b.wins / b.closedTrades) * 100) : null,
      totalPnlUsd: Number(b.totalPnlUsd.toFixed(2)),
      avgRMultiple: b.rCount > 0 ? Number((b.rSum / b.rCount).toFixed(2)) : null,
    }))
    .sort((a, b) => b.totalTrades - a.totalTrades);
}

/**
 * Checks if any live open order on the exchange acts as a protective stop-loss or take-profit
 * order for a given position (used to detect "naked" positions with no stop-loss protection).
 */
export function detectExchangeProtectionForPosition(
  openOrders: VenueOpenOrderItem[] | undefined,
  pos: { symbol: SymbolId; side: 'LONG' | 'SHORT'; avgEntryPrice: number }
): { hasStopLoss: boolean; hasTakeProfit: boolean } {
  if (!openOrders || openOrders.length === 0) {
    return { hasStopLoss: false, hasTakeProfit: false };
  }
  const exitSide = pos.side === 'LONG' ? 'SELL' : 'BUY';
  let hasStopLoss = false;
  let hasTakeProfit = false;

  for (const ord of openOrders) {
    if (!doesPositionMatchSymbol(ord.symbol, pos.symbol)) continue;
    const isExit =
      ord.side === exitSide ||
      Boolean(ord.reduceOnly) ||
      Boolean(ord.isConditional) ||
      ord.futuresAction === (pos.side === 'LONG' ? 'CLOSE_LONG' : 'CLOSE_SHORT');
    if (!isExit) continue;

    // 1. Explicit exchange conditional subType takes highest precedence (handles breakeven trailing SL above entry!)
    const subType = (ord.orderSubType ?? '').toUpperCase();
    if (subType === 'STOP_MARKET' || subType === 'STOP' || subType === 'TRAILING_STOP_MARKET') {
      hasStopLoss = true;
      continue;
    }
    if (subType === 'TAKE_PROFIT_MARKET' || subType === 'TAKE_PROFIT') {
      hasTakeProfit = true;
      continue;
    }

    // 2. Fallback to trigger/limit price comparison vs avgEntryPrice
    const triggerPx =
      typeof ord.stopPrice === 'number' && Number.isFinite(ord.stopPrice) && ord.stopPrice > 0
        ? ord.stopPrice
        : ord.price;
    if (pos.avgEntryPrice > 0 && triggerPx > 0) {
      if (pos.side === 'LONG') {
        if (triggerPx < pos.avgEntryPrice) hasStopLoss = true;
        else hasTakeProfit = true;
      } else {
        if (triggerPx > pos.avgEntryPrice) hasStopLoss = true;
        else hasTakeProfit = true;
      }
    } else if (ord.reduceOnly) {
      hasStopLoss = true;
    }
  }
  return { hasStopLoss, hasTakeProfit };
}

/**
 * Merges filled live API orders into raw exchange fills so `历史加减仓` always reflects real API
 * executions immediately even before the exchange's myTrades archive catches up.
 */
export function mergeExecutedOrdersIntoPositionFills(params: {
  symbol: SymbolId;
  existingFills: PositionTradeFill[];
  orders: OrderRecord[];
}): PositionTradeFill[] {
  const merged = [...params.existingFills];
  const seenIds = new Set(merged.map((f) => f.id));

  const matchingOrders = params.orders
    .filter(
      (o) =>
        o.status === 'FILLED' &&
        o.quantity > 0 &&
        o.price > 0 &&
        doesPositionMatchSymbol(o.symbol, params.symbol)
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  let runningQty = merged.length > 0 ? (merged[merged.length - 1].runningQtyAfter ?? 0) : 0;
  let runningAvg = merged.length > 0 ? (merged[merged.length - 1].avgCostAfter ?? 0) : 0;

  for (const ord of matchingOrders) {
    const candidateId = ord.exchangeOrderId ? `EX-${ord.exchangeOrderId}` : `ORD-${ord.id}`;
    const alreadyCovered =
      seenIds.has(candidateId) ||
      seenIds.has(ord.id) ||
      merged.some(
        (f) =>
          Math.abs(f.timestamp - ord.timestamp) <= 15 &&
          f.side === ord.side &&
          Math.abs(f.quantity - ord.quantity) / Math.max(ord.quantity, 1e-8) < 0.02
      );
    if (alreadyCovered) continue;

    const isBuyLike =
      ord.marketType === 'FUTURES' && ord.futuresAction
        ? ord.futuresAction === 'OPEN_LONG' || ord.futuresAction === 'OPEN_SHORT'
        : ord.side === 'BUY';

    let action: PositionTradeFill['action'] = 'OPEN';
    let realizedPnlUsd: number | undefined;
    if (isBuyLike) {
      action = runningQty <= 1e-8 ? 'OPEN' : 'ADD';
      const nextQty = runningQty + ord.quantity;
      runningAvg = nextQty > 0 ? (runningQty * runningAvg + ord.quantity * ord.price) / nextQty : ord.price;
      runningQty = nextQty;
    } else {
      const closedQty = Math.min(runningQty > 0 ? runningQty : ord.quantity, ord.quantity);
      const isShortClose = ord.futuresAction === 'CLOSE_SHORT';
      if (runningAvg > 0) {
        realizedPnlUsd = Number(
          ((isShortClose ? runningAvg - ord.price : ord.price - runningAvg) * closedQty).toFixed(2)
        );
      }
      runningQty = Math.max(0, runningQty - ord.quantity);
      action = runningQty <= 1e-6 ? 'CLOSE' : 'REDUCE';
      if (runningQty <= 1e-6) runningAvg = 0;
    }

    seenIds.add(candidateId);
    merged.push({
      id: candidateId,
      symbol: params.symbol,
      venueId: ord.exchange,
      timestamp: ord.timestamp,
      side: ord.side,
      action,
      price: ord.price,
      quantity: ord.quantity,
      quoteQty: Number((ord.price * ord.quantity).toFixed(2)),
      fee: ord.feeUsdt ?? 0,
      runningQtyAfter: Number(runningQty.toFixed(6)),
      avgCostAfter: Number(runningAvg.toFixed(4)),
      realizedPnlUsd,
      source: ord.executionChannel === 'PAPER_SIM' ? 'PAPER_SIM' : 'LIVE_EXCHANGE',
    });
  }

  return merged.sort((a, b) => a.timestamp - b.timestamp);
}
