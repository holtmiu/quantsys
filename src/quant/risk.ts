import { normalizeBaseAsset } from './provenance.ts';
import type {
  FreqtradeProtectionAlert,
  FreqtradeProtectionResult,
  OrderRecord,
  OrderRequest,
  PositionRecord,
  RiskCheckResult,
  RiskConfig,
} from './types.ts';

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  maxPositionPct: 30,
  maxOrderNotionalUsdt: 35000,
  maxDailyDrawdownPct: 5.0,
  /** 0 means unlimited concurrent open positions unless explicitly configured in account settings */
  maxOpenPositions: 0,
  maxEffectiveLeverage: 3.0,
  maxSingleTradeRiskPct: 1.5,
  defaultStopLossPct: 3.5,
  defaultTakeProfitPct: 8.0,
};

/** One-click risk presets for Account Settings & Risk Control panels */
export const RISK_CONFIG_PRESETS = {
  STANDARD: {
    ...DEFAULT_RISK_CONFIG,
  },
  LEVERAGED: {
    maxPositionPct: 100,
    maxOrderNotionalUsdt: 0,
    maxDailyDrawdownPct: 15,
    maxOpenPositions: 0,
    maxEffectiveLeverage: 10,
    maxSingleTradeRiskPct: 5,
    defaultStopLossPct: 3.5,
    defaultTakeProfitPct: 8.0,
  },
  UNRESTRICTED: {
    maxPositionPct: 0,
    maxOrderNotionalUsdt: 0,
    maxDailyDrawdownPct: 0,
    maxOpenPositions: 0,
    maxEffectiveLeverage: 0,
    maxSingleTradeRiskPct: 0,
    defaultStopLossPct: 3.5,
    defaultTakeProfitPct: 8.0,
  },
} as const satisfies Record<'STANDARD' | 'LEVERAGED' | 'UNRESTRICTED', RiskConfig>;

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
  if (
    riskConfig.maxDailyDrawdownPct > 0 &&
    dailyPnlPct <= -Math.abs(riskConfig.maxDailyDrawdownPct)
  ) {
    return {
      approved: false,
      code: 'MAX_DAILY_DRAWDOWN_BREACHED',
      reason: `当日回撤 ${dailyPnlPct.toFixed(2)}% 已触发单日最大回撤上限 (-${riskConfig.maxDailyDrawdownPct.toFixed(1)}%)，禁止新增敞口。`,
      projectedExposurePct: 0,
    };
  }

  if (
    riskConfig.maxOrderNotionalUsdt > 0 &&
    orderNotional > riskConfig.maxOrderNotionalUsdt
  ) {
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

  // Single-trade max stop-loss risk check (default <= 1.5% of total account equity; 0 = unlimited).
  // Applies to opening orders with stopLossPrice and uses shared planTotalRiskUsd (recomputed server-side)
  // so split orders cannot bypass single-trade risk caps.
  const contractMultiplier =
    typeof order.contractMultiplier === 'number' &&
    Number.isFinite(order.contractMultiplier) &&
    order.contractMultiplier > 0
      ? order.contractMultiplier
      : 1;
  const maxSingleTradeRiskPct =
    riskConfig.maxSingleTradeRiskPct === undefined ? 1.5 : riskConfig.maxSingleTradeRiskPct;
  if (
    maxSingleTradeRiskPct > 0 &&
    typeof order.stopLossPrice === 'number' &&
    Number.isFinite(order.stopLossPrice) &&
    order.stopLossPrice > 0 &&
    accountEquityUsdt > 0
  ) {
    const legStopLossUsd =
      Math.abs(order.price - order.stopLossPrice) * order.quantity * contractMultiplier;
    const effectiveStopLossUsd =
      typeof order.planTotalRiskUsd === 'number' &&
      Number.isFinite(order.planTotalRiskUsd) &&
      order.planTotalRiskUsd > legStopLossUsd
        ? order.planTotalRiskUsd
        : legStopLossUsd;
    const stopLossRiskPct = (effectiveStopLossUsd / accountEquityUsdt) * 100;
    if (stopLossRiskPct > maxSingleTradeRiskPct + 1e-6) {
      const splitHint =
        order.planTotalRiskUsd && order.planTotalRiskUsd > legStopLossUsd
          ? '（按分批计划总风险合并计算）'
          : '';
      return {
        approved: false,
        code: 'MAX_SINGLE_TRADE_RISK_EXCEEDED',
        reason: `${order.symbol} ${isFutures ? '合约' : ''}单笔止损风险达 ${stopLossRiskPct.toFixed(2)}%${splitHint}（预计亏 -$${effectiveStopLossUsd.toFixed(2)}），超出单笔最大风险上限 ${maxSingleTradeRiskPct.toFixed(1)}% 权益，可在账号设置放宽或用「以损定仓」缩减数量。`,
        projectedExposurePct,
      };
    }
  }

  if (isFutures) {
    // Total effective futures leverage across the entire account (default <= 3.0x; 0 = unlimited)
    const maxEffectiveLeverage =
      riskConfig.maxEffectiveLeverage === undefined ? 3.0 : riskConfig.maxEffectiveLeverage;
    if (maxEffectiveLeverage > 0) {
      const existingAllFuturesNotional = positions.reduce((sum, p) => {
        if (p.marketType !== 'FUTURES') return sum;
        const markPx = p.symbol === order.symbol ? order.price : p.avgEntryPrice;
        return sum + Math.max(0, Math.abs(p.quantity) * markPx);
      }, 0);
      const pendingAllFuturesNotional = openOrders.reduce((sum, o) => {
        if (o.status !== 'OPEN' || o.marketType !== 'FUTURES') return sum;
        const oAction = o.futuresAction ?? (o.side === 'BUY' ? 'OPEN_LONG' : 'OPEN_SHORT');
        const oIsReducing =
          oAction === 'CLOSE_LONG' || oAction === 'CLOSE_SHORT' || Boolean(o.reduceOnly);
        if (oIsReducing) return sum;
        const oNotional =
          Number.isFinite(o.notionalUsdt) && o.notionalUsdt > 0
            ? o.notionalUsdt
            : Math.max(0, o.quantity * o.price);
        return sum + oNotional;
      }, 0);
      const projectedAllFuturesNotional =
        existingAllFuturesNotional + pendingAllFuturesNotional + orderNotional;
      const effectiveLeverage =
        accountEquityUsdt > 0 ? projectedAllFuturesNotional / accountEquityUsdt : 99;
      if (effectiveLeverage > maxEffectiveLeverage + 1e-6) {
        const breakdownParts: string[] = [];
        if (existingAllFuturesNotional > 1) {
          breakdownParts.push(`持仓 $${existingAllFuturesNotional.toFixed(0)}`);
        }
        if (pendingAllFuturesNotional > 1) {
          breakdownParts.push(`未成交挂单 $${pendingAllFuturesNotional.toFixed(0)}`);
        }
        breakdownParts.push(`本单 $${orderNotional.toFixed(0)}`);
        const breakdownText =
          breakdownParts.length > 1 ? `（${breakdownParts.join(' + ')}）` : '';
        return {
          approved: false,
          code: 'MAX_FUTURES_LEVERAGE_EXCEEDED',
          reason: `下单后账户合约总有效杠杆将达 ${effectiveLeverage.toFixed(2)}x（名义 $${projectedAllFuturesNotional.toFixed(0)}${breakdownText} / 总权益 $${accountEquityUsdt.toFixed(0)}），超出当前上限 ${maxEffectiveLeverage.toFixed(1)}x（可在账号设置放宽或设为不限制）。`,
          projectedExposurePct,
        };
      }
    }

    // 3. Per-symbol margin utilization check (margin = notional / leverage <= max(maxPositionPct, 50%); 0 = unlimited)
    if (riskConfig.maxPositionPct > 0) {
      const orderLev = Math.max(1, Number.isFinite(order.leverage) ? Number(order.leverage) : 1);
      const projectedMarginPct = projectedExposurePct / orderLev;
      const maxMarginPct = Math.max(riskConfig.maxPositionPct, 50);
      if (projectedMarginPct > maxMarginPct + 1e-6) {
        return {
          approved: false,
          code: 'MAX_POSITION_PCT_EXCEEDED',
          reason: `${order.symbol} 合约占用保证金将达账户权益 ${projectedMarginPct.toFixed(1)}%（${orderLev}x 杠杆），超出单标的保证金上限 ${maxMarginPct.toFixed(1)}%。`,
          projectedExposurePct,
        };
      }
    }
  } else if (riskConfig.maxPositionPct > 0 && projectedExposurePct > riskConfig.maxPositionPct) {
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

/**
 * High-correlation US Tech / AI / Semiconductor assets where stacking >2 same-direction
 * leveraged contracts behaves like a single concentrated Nasdaq beta bet.
 */
export const US_TECH_SEMIS_SECTOR_BASES = new Set<string>([
  'NVDA',
  'AVGO',
  'MU',
  'AMD',
  'TSM',
  'AAPL',
  'MSFT',
  'GOOGL',
  'GOOGLB',
  'META',
  'AMZN',
  'PLTR',
  'ORCL',
  'INTC',
  'ANT',
  'QQQ',
  'SPCX',
  'SPCXB',
  'ARM',
  'MRVL',
  'SMCI',
  'QCOM',
  'ASML',
  'TSLA',
]);

/**
 * Freqtrade-style Account Protections Layer:
 * 1) StoplossGuard: locks new entries if >=2 losing closes happened in the past 24h.
 * 2) MaxDrawdown: locks new entries if daily drawdown reaches safety threshold.
 * 3) CorrelatedSectorExposure: warns/locks when stacking >2 same-direction leveraged US Tech/Semis positions.
 */
export function evaluateFreqtradeProtections(params: {
  positions: Array<{
    symbol: string;
    side: 'LONG' | 'SHORT';
    marketType?: 'SPOT' | 'FUTURES';
    quantity: number;
  }>;
  recentClosedPnlRecords?: Array<{
    realizedPnlUsd?: number | null;
    closedAtSec?: number | null;
  }>;
  dailyPnlPct: number;
  riskConfig: RiskConfig;
  prospectiveOrder?: {
    symbol: string;
    side: 'LONG' | 'SHORT';
    marketType?: 'SPOT' | 'FUTURES';
    isOpening: boolean;
  };
  nowSec?: number;
}): FreqtradeProtectionResult {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const alerts: FreqtradeProtectionAlert[] = [];

  // 1. StoplossGuard: >= 2 losing closed trades within 24 hours -> 24h cooldown lock
  const cutoff24h = nowSec - 86400;
  const recentLosses = (params.recentClosedPnlRecords ?? []).filter(
    (r) =>
      typeof r.realizedPnlUsd === 'number' &&
      Number.isFinite(r.realizedPnlUsd) &&
      r.realizedPnlUsd < 0 &&
      typeof r.closedAtSec === 'number' &&
      r.closedAtSec >= cutoff24h
  );
  if (recentLosses.length >= 2) {
    const totalLossUsd = recentLosses.reduce((s, r) => s + Math.abs(r.realizedPnlUsd ?? 0), 0);
    alerts.push({
      guard: 'STOPLOSS_GUARD',
      level: 'LOCK',
      title: `StoplossGuard 冷却保护 (近24h连亏 ${recentLosses.length} 笔)`,
      detail: `过去 24 小时已累计亏损平仓 ${recentLosses.length} 次（共 -$${totalLossUsd.toFixed(2)}），建议停止逆势追单并进入冷却期。`,
    });
  }

  // 2. MaxDrawdown Guard
  const ddLimit =
    params.riskConfig.maxDailyDrawdownPct > 0
      ? Math.min(params.riskConfig.maxDailyDrawdownPct, 5.0)
      : 3.0;
  if (Number.isFinite(params.dailyPnlPct) && params.dailyPnlPct <= -ddLimit) {
    alerts.push({
      guard: 'MAX_DRAWDOWN',
      level: 'LOCK',
      title: `MaxDrawdown 回撤熔断 (${params.dailyPnlPct.toFixed(2)}%)`,
      detail: `当日回撤已触及 -${ddLimit.toFixed(1)}% 保护线，禁止继续加仓扩大风险敞口。`,
    });
  }

  // 3. CorrelatedSectorExposure: stacking > 2 same-direction leveraged US Tech/Semis positions
  const techLongs = new Set<string>();
  const techShorts = new Set<string>();
  for (const pos of params.positions) {
    if (pos.marketType !== 'FUTURES') continue;
    if (!Number.isFinite(pos.quantity) || Math.abs(pos.quantity) <= 1e-8) continue;
    const base = normalizeBaseAsset(pos.symbol);
    if (!US_TECH_SEMIS_SECTOR_BASES.has(base)) continue;
    if (pos.side === 'SHORT') techShorts.add(base);
    else techLongs.add(base);
  }
  if (
    params.prospectiveOrder?.isOpening &&
    params.prospectiveOrder.marketType === 'FUTURES'
  ) {
    const base = normalizeBaseAsset(params.prospectiveOrder.symbol);
    if (US_TECH_SEMIS_SECTOR_BASES.has(base)) {
      if (params.prospectiveOrder.side === 'SHORT') techShorts.add(base);
      else techLongs.add(base);
    }
  }

  const maxStackedSet = techLongs.size >= techShorts.size ? techLongs : techShorts;
  const stackedDir = techLongs.size >= techShorts.size ? '做多' : '做空';
  if (maxStackedSet.size > 2) {
    const names = Array.from(maxStackedSet).join(' / ');
    alerts.push({
      guard: 'CORRELATED_SECTOR',
      level: maxStackedSet.size >= 4 ? 'LOCK' : 'WARN',
      title: `同板块高相关杠杆堆叠 (${maxStackedSet.size} 个美股科技/半导体${stackedDir})`,
      detail: `当前/拟持仓同时${stackedDir} ${names} 等 ${maxStackedSet.size} 个高相关标的，大盘单日回撤将产生同向叠加亏损，建议严控同时持仓 ≤ 2 个。`,
    });
  }

  return {
    locked: alerts.some((a) => a.level === 'LOCK'),
    alerts,
    recentStopLossCount24h: recentLosses.length,
    sameDirectionTechCount: maxStackedSet.size,
  };
}
