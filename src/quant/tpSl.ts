import type { FuturesOrderAction, MarketType, OrderSide, PositionRecord } from './types';

export interface TpSlValidationInput {
  positionSide: 'LONG' | 'SHORT';
  entryPrice: number;
  takeProfitPrice?: number | null;
  stopLossPrice?: number | null;
  quantity?: number;
  contractMultiplier?: number;
}

export interface TpSlValidationResult {
  valid: boolean;
  error?: string;
  rewardPct: number | null;
  riskPct: number | null;
  riskRewardRatio: number | null;
  estimatedProfitUsd: number | null;
  estimatedLossUsd: number | null;
}

export function resolveOpeningDirection(params: {
  side: OrderSide;
  marketType?: MarketType;
  futuresAction?: FuturesOrderAction;
}): 'LONG' | 'SHORT' | null {
  if (params.marketType === 'FUTURES') {
    if (params.futuresAction === 'OPEN_LONG') return 'LONG';
    if (params.futuresAction === 'OPEN_SHORT') return 'SHORT';
    if (params.futuresAction === 'CLOSE_LONG' || params.futuresAction === 'CLOSE_SHORT') return null;
    return params.side === 'SELL' ? 'SHORT' : 'LONG';
  }
  return params.side === 'BUY' ? 'LONG' : null;
}

export function validateTpSlLevels(input: TpSlValidationInput): TpSlValidationResult {
  const { positionSide, entryPrice, takeProfitPrice, stopLossPrice } = input;
  const qty = Number.isFinite(input.quantity) && (input.quantity ?? 0) > 0 ? (input.quantity as number) : 0;
  const mult =
    Number.isFinite(input.contractMultiplier) && (input.contractMultiplier ?? 0) > 0
      ? (input.contractMultiplier as number)
      : 1;

  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    return {
      valid: false,
      error: '入场价格必须大于 0',
      rewardPct: null,
      riskPct: null,
      riskRewardRatio: null,
      estimatedProfitUsd: null,
      estimatedLossUsd: null,
    };
  }

  const hasTp = takeProfitPrice !== undefined && takeProfitPrice !== null;
  const hasSl = stopLossPrice !== undefined && stopLossPrice !== null;

  if (hasTp && (!Number.isFinite(takeProfitPrice) || takeProfitPrice <= 0)) {
    return {
      valid: false,
      error: '止盈价必须为大于 0 的有效数字',
      rewardPct: null,
      riskPct: null,
      riskRewardRatio: null,
      estimatedProfitUsd: null,
      estimatedLossUsd: null,
    };
  }

  if (hasSl && (!Number.isFinite(stopLossPrice) || stopLossPrice <= 0)) {
    return {
      valid: false,
      error: '止损价必须为大于 0 的有效数字',
      rewardPct: null,
      riskPct: null,
      riskRewardRatio: null,
      estimatedProfitUsd: null,
      estimatedLossUsd: null,
    };
  }

  if (positionSide === 'LONG') {
    if (hasTp && (takeProfitPrice as number) <= entryPrice) {
      return {
        valid: false,
        error: '做多止盈价必须高于入场/委托价',
        rewardPct: null,
        riskPct: null,
        riskRewardRatio: null,
        estimatedProfitUsd: null,
        estimatedLossUsd: null,
      };
    }
    if (hasSl && (stopLossPrice as number) >= entryPrice) {
      return {
        valid: false,
        error: '做多止损价必须低于入场/委托价',
        rewardPct: null,
        riskPct: null,
        riskRewardRatio: null,
        estimatedProfitUsd: null,
        estimatedLossUsd: null,
      };
    }
  } else {
    if (hasTp && (takeProfitPrice as number) >= entryPrice) {
      return {
        valid: false,
        error: '做空止盈价必须低于入场/委托价',
        rewardPct: null,
        riskPct: null,
        riskRewardRatio: null,
        estimatedProfitUsd: null,
        estimatedLossUsd: null,
      };
    }
    if (hasSl && (stopLossPrice as number) <= entryPrice) {
      return {
        valid: false,
        error: '做空止损价必须高于入场/委托价',
        rewardPct: null,
        riskPct: null,
        riskRewardRatio: null,
        estimatedProfitUsd: null,
        estimatedLossUsd: null,
      };
    }
  }

  const rewardDiff = hasTp
    ? positionSide === 'LONG'
      ? (takeProfitPrice as number) - entryPrice
      : entryPrice - (takeProfitPrice as number)
    : null;
  const riskDiff = hasSl
    ? positionSide === 'LONG'
      ? entryPrice - (stopLossPrice as number)
      : (stopLossPrice as number) - entryPrice
    : null;

  const rewardPct = rewardDiff !== null ? (rewardDiff / entryPrice) * 100 : null;
  const riskPct = riskDiff !== null ? (riskDiff / entryPrice) * 100 : null;
  const riskRewardRatio =
    rewardPct !== null && riskPct !== null && riskPct > 0
      ? Number((rewardPct / riskPct).toFixed(2))
      : null;

  const estimatedProfitUsd =
    rewardDiff !== null && qty > 0 ? Number((rewardDiff * qty * mult).toFixed(2)) : null;
  const estimatedLossUsd =
    riskDiff !== null && qty > 0 ? Number((riskDiff * qty * mult).toFixed(2)) : null;

  return {
    valid: true,
    rewardPct,
    riskPct,
    riskRewardRatio,
    estimatedProfitUsd,
    estimatedLossUsd,
  };
}

export interface BlendedTpSlInput {
  positionSide: 'LONG' | 'SHORT';
  entryPrice: number;
  takeProfit1Price?: number | null;
  takeProfit2Price?: number | null;
  stopLossPrice?: number | null;
  quantity?: number;
  contractMultiplier?: number;
}

export interface BlendedTpSlResult {
  valid: boolean;
  error?: string;
  blendedProfitUsd: number | null;
  blendedRr: number | null;
  tp1ProfitUsd: number | null;
  tp2ProfitUsd: number | null;
}

export function computeBlendedTpSlSummary(input: BlendedTpSlInput): BlendedTpSlResult {
  const { positionSide, entryPrice, takeProfit1Price, takeProfit2Price, stopLossPrice } = input;
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    return {
      valid: false,
      error: '入场价格必须大于 0',
      blendedProfitUsd: null,
      blendedRr: null,
      tp1ProfitUsd: null,
      tp2ProfitUsd: null,
    };
  }
  if (takeProfit2Price === undefined || takeProfit2Price === null || !Number.isFinite(takeProfit2Price) || takeProfit2Price <= 0) {
    return {
      valid: false,
      error: 'TP2 远端止盈价无效，请输入大于 0 的有效价格。',
      blendedProfitUsd: null,
      blendedRr: null,
      tp1ProfitUsd: null,
      tp2ProfitUsd: null,
    };
  }
  if (positionSide === 'LONG' && takeProfit2Price <= entryPrice) {
    return {
      valid: false,
      error: '做多 TP2 远端止盈价必须高于入场价。',
      blendedProfitUsd: null,
      blendedRr: null,
      tp1ProfitUsd: null,
      tp2ProfitUsd: null,
    };
  }
  if (positionSide === 'SHORT' && takeProfit2Price >= entryPrice) {
    return {
      valid: false,
      error: '做空 TP2 远端止盈价必须低于入场价。',
      blendedProfitUsd: null,
      blendedRr: null,
      tp1ProfitUsd: null,
      tp2ProfitUsd: null,
    };
  }

  const qty = Number.isFinite(input.quantity) && (input.quantity ?? 0) > 0 ? (input.quantity as number) : 0;
  const mult =
    Number.isFinite(input.contractMultiplier) && (input.contractMultiplier ?? 0) > 0
      ? (input.contractMultiplier as number)
      : 1;

  const tp1Validation = validateTpSlLevels({
    positionSide,
    entryPrice,
    takeProfitPrice: takeProfit1Price,
    stopLossPrice,
    quantity: qty,
    contractMultiplier: mult,
  });

  const tp2Diff =
    positionSide === 'LONG' ? takeProfit2Price - entryPrice : entryPrice - takeProfit2Price;
  const tp2ProfitUsd = qty > 0 ? Number((tp2Diff * qty * mult).toFixed(2)) : null;
  const hasValidTp1 =
    takeProfit1Price !== undefined &&
    takeProfit1Price !== null &&
    tp1Validation.valid &&
    tp1Validation.rewardPct !== null;

  const tp1Diff = hasValidTp1
    ? positionSide === 'LONG'
      ? (takeProfit1Price as number) - entryPrice
      : entryPrice - (takeProfit1Price as number)
    : tp2Diff;
  const tp1ProfitUsd = qty > 0 ? Number((tp1Diff * qty * mult).toFixed(2)) : null;

  const blendedDiff = 0.5 * tp1Diff + 0.5 * tp2Diff;
  const blendedProfitUsd = qty > 0 ? Number((blendedDiff * qty * mult).toFixed(2)) : null;

  const hasValidSl =
    stopLossPrice !== undefined &&
    stopLossPrice !== null &&
    Number.isFinite(stopLossPrice) &&
    stopLossPrice > 0 &&
    ((positionSide === 'LONG' && stopLossPrice < entryPrice) ||
      (positionSide === 'SHORT' && stopLossPrice > entryPrice));
  const riskDiff = hasValidSl
    ? positionSide === 'LONG'
      ? entryPrice - (stopLossPrice as number)
      : (stopLossPrice as number) - entryPrice
    : null;
  const blendedRr =
    riskDiff !== null && riskDiff > 1e-8 ? Number((blendedDiff / riskDiff).toFixed(2)) : null;

  return {
    valid: true,
    blendedProfitUsd,
    blendedRr,
    tp1ProfitUsd,
    tp2ProfitUsd,
  };
}

/**
 * When a user unchecks the TP1/TP2 50/50 split toggle to revert to a single-order TP,
 * shift the single TP from near TP1 up to the (TP1 + TP2) / 2 midpoint (or TP2)
 * so single-order R:R does not collapse to the conservative TP1 scalp level.
 */
export function resolveSingleOrderTpFallback(params: {
  positionSide: 'LONG' | 'SHORT';
  tp1Price?: number | null;
  tp2Price?: number | null;
  precision: number;
  mode?: 'MIDPOINT' | 'TP2';
}): number | null {
  const { positionSide, tp1Price, tp2Price, precision, mode = 'MIDPOINT' } = params;
  if (tp2Price === undefined || tp2Price === null || !Number.isFinite(tp2Price) || tp2Price <= 0) {
    return null;
  }
  const decimals = Math.max(0, Math.min(8, precision));
  const hasTp1 = tp1Price !== undefined && tp1Price !== null && Number.isFinite(tp1Price) && tp1Price > 0;
  if (!hasTp1) {
    return Number(tp2Price.toFixed(decimals));
  }
  const tp2IsFurther =
    positionSide === 'LONG' ? tp2Price > (tp1Price as number) : tp2Price < (tp1Price as number);
  if (!tp2IsFurther) {
    return null;
  }
  const target = mode === 'TP2' ? tp2Price : ((tp1Price as number) + tp2Price) / 2;
  return Number(target.toFixed(decimals));
}

export type RiskRewardSeverity = 'DANGER' | 'WARN' | 'OK' | 'GREAT';

export interface RiskRewardAssessment {
  severity: RiskRewardSeverity;
  warningText: string | null;
}

export function classifyRiskRewardSeverity(params: {
  riskRewardRatio: number | null | undefined;
  positionSide: 'LONG' | 'SHORT';
  splitTpEnabled: boolean;
}): RiskRewardAssessment {
  const { riskRewardRatio, positionSide, splitTpEnabled } = params;
  if (riskRewardRatio === null || riskRewardRatio === undefined || !Number.isFinite(riskRewardRatio)) {
    return { severity: 'OK', warningText: null };
  }
  if (riskRewardRatio >= 1.5) {
    return { severity: 'GREAT', warningText: null };
  }
  if (riskRewardRatio >= 1.2) {
    return { severity: 'OK', warningText: null };
  }
  const severity: RiskRewardSeverity = riskRewardRatio < 1.0 ? 'DANGER' : 'WARN';
  const adjustEntryPhrase = positionSide === 'SHORT' ? '抬高委托卖价' : '压低委托买价';
  const warningText = splitTpEnabled
    ? `当前综合盈亏比偏低（< 1.2R），建议${adjustEntryPhrase}或扩大止盈目标`
    : `单笔止盈过近，建议勾选上方 TP1/TP2 拆单或${adjustEntryPhrase}`;
  return { severity, warningText };
}

export function computePresetTpSlPrice(params: {
  positionSide: 'LONG' | 'SHORT';
  entryPrice: number;
  kind: 'TP' | 'SL';
  pct: number;
  precision: number;
}): number {
  const ratio = Math.abs(params.pct) / 100;
  const multiplier =
    params.positionSide === 'LONG'
      ? params.kind === 'TP'
        ? 1 + ratio
        : 1 - ratio
      : params.kind === 'TP'
        ? 1 - ratio
        : 1 + ratio;
  const raw = Math.max(1e-8, params.entryPrice * multiplier);
  return Number(raw.toFixed(Math.max(0, Math.min(8, params.precision))));
}

/**
 * Determines whether a simulated (Paper) LIMIT order should fill immediately
 * or rest as an OPEN pending order on the order book & K-line chart.
 */
export function shouldPaperLimitOrderFill(params: {
  side: OrderSide;
  limitPrice: number;
  marketPrice?: number | null;
}): boolean {
  const { side, limitPrice, marketPrice } = params;
  if (!Number.isFinite(limitPrice) || limitPrice <= 0) return false;
  if (marketPrice === undefined || marketPrice === null || !Number.isFinite(marketPrice) || marketPrice <= 0) {
    return false;
  }
  if (side === 'BUY') {
    return limitPrice >= marketPrice * 0.9999;
  }
  return limitPrice <= marketPrice * 1.0001;
}

export function checkPaperPositionTpSlTrigger(params: {
  position: Pick<PositionRecord, 'side' | 'takeProfitPrice' | 'stopLossPrice'>;
  markPrice: number;
}): 'TAKE_PROFIT' | 'STOP_LOSS' | null {
  const { position, markPrice } = params;
  if (!Number.isFinite(markPrice) || markPrice <= 0) return null;
  const tp = Number(position.takeProfitPrice ?? 0);
  const sl = Number(position.stopLossPrice ?? 0);
  if (position.side === 'SHORT') {
    if (tp > 0 && markPrice <= tp) return 'TAKE_PROFIT';
    if (sl > 0 && markPrice >= sl) return 'STOP_LOSS';
    return null;
  }
  if (tp > 0 && markPrice >= tp) return 'TAKE_PROFIT';
  if (sl > 0 && markPrice <= sl) return 'STOP_LOSS';
  return null;
}

export function clampChartContextMenuPosition(params: {
  x: number;
  y: number;
  containerWidth: number;
  containerHeight: number;
  menuWidth: number;
  menuHeight: number;
  padding?: number;
}): { left: number; top: number } {
  const pad = params.padding ?? 8;
  const maxLeft = Math.max(pad, params.containerWidth - params.menuWidth - pad);
  const maxTop = Math.max(pad, params.containerHeight - params.menuHeight - pad);
  return {
    left: Math.round(Math.max(pad, Math.min(maxLeft, params.x))),
    top: Math.round(Math.max(pad, Math.min(maxTop, params.y))),
  };
}
