import type { OrderRecord, OrderRequest, PositionRecord, RiskCheckResult, RiskConfig } from './types.ts';

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  maxPositionPct: 30,
  maxOrderNotionalUsdt: 35000,
  maxDailyDrawdownPct: 5.0,
  /** 0 means unlimited concurrent open positions unless explicitly configured in account settings */
  maxOpenPositions: 0,
  defaultStopLossPct: 3.5,
  defaultTakeProfitPct: 8.0,
};

/**
 * Pre-trade Risk Gate — validates every manual and automated strategy order
 * before routing to an exchange adapter.
 */
export function validateOrderRisk(params: {
  order: OrderRequest;
  accountEquityUsdt: number;
  positions: PositionRecord[];
  /** Pending OPEN limit orders on the account (counted toward same-symbol exposure to prevent double-fill cap bypass) */
  openOrders?: OrderRecord[];
  dailyPnlPct: number;
  riskConfig: RiskConfig;
  circuitBreakerTripped: boolean;
}): RiskCheckResult {
  const {
    order,
    accountEquityUsdt,
    positions,
    openOrders = [],
    dailyPnlPct,
    riskConfig,
    circuitBreakerTripped,
  } = params;

  if (order.source === 'KILL_SWITCH') {
    return {
      approved: true,
      code: 'APPROVED',
      reason: '紧急熔断平仓指令已放行',
      projectedExposurePct: 0,
    };
  }

  if (circuitBreakerTripped) {
    return {
      approved: false,
      code: 'CIRCUIT_BREAKER_ACTIVE',
      reason: '风控熔断已触发，已拦截所有新开仓及自动委托，请先评估风险后手动解除熔断。',
      projectedExposurePct: 0,
    };
  }

  if (!Number.isFinite(order.quantity) || order.quantity <= 0 || !Number.isFinite(order.price) || order.price <= 0) {
    return {
      approved: false,
      code: 'INVALID_ORDER_PARAMS',
      reason: '委托数量或委托价格无效，必须为大于 0 的有效数值。',
      projectedExposurePct: 0,
    };
  }

  const orderNotional = order.quantity * order.price;
  const isFutures = order.marketType === 'FUTURES';
  const futuresAction = isFutures
    ? order.futuresAction ?? (order.side === 'BUY' ? 'OPEN_LONG' : 'OPEN_SHORT')
    : undefined;

  const isReducingOrder = isFutures
    ? futuresAction === 'CLOSE_LONG' || futuresAction === 'CLOSE_SHORT' || Boolean(order.reduceOnly)
    : order.side === 'SELL';

  const targetPositionSide: 'LONG' | 'SHORT' = isFutures
    ? futuresAction === 'OPEN_SHORT' || futuresAction === 'CLOSE_SHORT'
      ? 'SHORT'
      : 'LONG'
    : 'LONG';

  const existingPos = positions.find(
    (p) => p.symbol === order.symbol && (!isFutures || p.side === targetPositionSide)
  );

  // Risk-reducing close/sell orders
  if (isReducingOrder) {
    // In LIVE mode, exchange holds authoritative positions/balances so don't block on stale paper ledger
    if (order.executionMode !== 'LIVE') {
      if (!existingPos || existingPos.quantity < order.quantity - 1e-8) {
        const sideLabel = targetPositionSide === 'SHORT' ? '空头' : '多头';
        return {
          approved: false,
          code: 'INSUFFICIENT_POSITION_TO_SELL',
          reason: `当前 ${order.symbol} 可平${sideLabel}持仓不足（现有 ${existingPos ? existingPos.quantity.toFixed(4) : '0'}）。`,
          projectedExposurePct: 0,
        };
      }
    }
    const remainingNotional = existingPos
      ? Math.max(0, existingPos.quantity - order.quantity) * order.price
      : 0;
    const projectedPct =
      accountEquityUsdt > 0 ? (remainingNotional / accountEquityUsdt) * 100 : 0;
    return {
      approved: true,
      code: 'APPROVED',
      reason:
        futuresAction === 'CLOSE_SHORT'
          ? '平空风控校验通过'
          : futuresAction === 'CLOSE_LONG'
            ? '平多风控校验通过'
            : '减仓/平仓风控校验通过',
      projectedExposurePct: projectedPct,
    };
  }

  // Opening order checks (Spot BUY, Futures OPEN_LONG, Futures OPEN_SHORT)
  if (dailyPnlPct <= -Math.abs(riskConfig.maxDailyDrawdownPct)) {
    return {
      approved: false,
      code: 'MAX_DAILY_DRAWDOWN_BREACHED',
      reason: `当日回撤 ${dailyPnlPct.toFixed(2)}% 已触发单日最大回撤上限 (-${riskConfig.maxDailyDrawdownPct.toFixed(1)}%)，禁止新增敞口。`,
      projectedExposurePct: 0,
    };
  }

  if (orderNotional > riskConfig.maxOrderNotionalUsdt) {
    return {
      approved: false,
      code: 'MAX_ORDER_NOTIONAL_EXCEEDED',
      reason: `单笔委托名义金额 $${orderNotional.toFixed(0)} 超出风控上限 $${riskConfig.maxOrderNotionalUsdt.toFixed(0)}。`,
      projectedExposurePct:
        accountEquityUsdt > 0 ? (orderNotional / accountEquityUsdt) * 100 : 100,
    };
  }

  if (
    riskConfig.maxOpenPositions > 0 &&
    !existingPos &&
    positions.length >= riskConfig.maxOpenPositions
  ) {
    return {
      approved: false,
      code: 'MAX_OPEN_POSITIONS_EXCEEDED',
      reason: `当前持仓标的数量 (${positions.length}) 已达最大并发持仓上限 (${riskConfig.maxOpenPositions})，可在「账户与盈亏 → 账号与下单设置」中调整或关闭限制。`,
      projectedExposurePct: 0,
    };
  }

  const existingNotional = existingPos ? existingPos.quantity * order.price : 0;
  const pendingOpenOrdersNotional = openOrders.reduce((sum, o) => {
    if (o.status !== 'OPEN' || o.symbol !== order.symbol) return sum;
    const oIsFutures = o.marketType === 'FUTURES';
    const oAction = oIsFutures
      ? o.futuresAction ?? (o.side === 'BUY' ? 'OPEN_LONG' : 'OPEN_SHORT')
      : undefined;
    const oIsReducing = oIsFutures
      ? oAction === 'CLOSE_LONG' || oAction === 'CLOSE_SHORT' || Boolean(o.reduceOnly)
      : o.side === 'SELL';
    if (oIsReducing) return sum;
    const oTargetSide: 'LONG' | 'SHORT' = oIsFutures
      ? oAction === 'OPEN_SHORT'
        ? 'SHORT'
        : 'LONG'
      : 'LONG';
    if (isFutures && oTargetSide !== targetPositionSide) return sum;
    const oNotional =
      Number.isFinite(o.notionalUsdt) && o.notionalUsdt > 0
        ? o.notionalUsdt
        : Math.max(0, o.quantity * o.price);
    return sum + oNotional;
  }, 0);
  const projectedSymbolNotional = existingNotional + pendingOpenOrdersNotional + orderNotional;
  const projectedExposurePct =
    accountEquityUsdt > 0 ? (projectedSymbolNotional / accountEquityUsdt) * 100 : 100;

  if (projectedExposurePct > riskConfig.maxPositionPct) {
    const pendingSuffix =
      pendingOpenOrdersNotional > 0
        ? `（含未成交挂单 $${pendingOpenOrdersNotional.toFixed(0)}）`
        : '';
    return {
      approved: false,
      code: 'MAX_POSITION_PCT_EXCEEDED',
      reason: `${order.symbol} 下单后仓位占比将达 ${projectedExposurePct.toFixed(1)}%${pendingSuffix}，超出单标的仓位上限 ${riskConfig.maxPositionPct.toFixed(1)}%。`,
      projectedExposurePct,
    };
  }

  return {
    approved: true,
    code: 'APPROVED',
    reason:
      futuresAction === 'OPEN_SHORT'
        ? '合约开空事前风控通过，允许路由至交易所执行层'
        : futuresAction === 'OPEN_LONG'
          ? '合约开多事前风控通过，允许路由至交易所执行层'
          : '事前风控校验通过，允许路由至交易所执行层',
    projectedExposurePct,
  };
}
