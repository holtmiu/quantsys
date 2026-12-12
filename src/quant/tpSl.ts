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
