import { doesPositionMatchSymbol, normalizeBaseAsset } from './provenance.ts';
import type {
  ExchangeId,
  MarketType,
  OrderPlanRecord,
  OrderRecord,
  PortfolioRiskSnapshot,
  SectorExposureBreakdown,
  SymbolId,
  VenueOpenOrderItem,
  VenuePositionItem,
} from './types.ts';

export interface OrderRiskPreviewInput {
  symbol: SymbolId;
  marketType: MarketType;
  direction: 'LONG' | 'SHORT';
  orderType: 'MARKET' | 'LIMIT';
  quantity: number;
  entryPrice: number;
  leverage?: number;
  stopLossPrice?: number;
  takeProfitPrice?: number;
  contractMultiplier?: number;
  accountEquityUsd?: number;
  /** Override fee rate per side (default: 0.0004 futures taker / 0.0002 limit maker; 0.001 spot) */
  feeRatePerSide?: number;
  /** Override slippage bps for market / stop-market exits (default: 5 bps) */
  stopSlippageBps?: number;
  /** Whether an exchange SL order has already been confirmed (always false pre-trade!) */
  slVerifiedOnExchange?: boolean;
}

export interface OrderRiskPreviewResult {
  notionalUsd: number;
  initialMarginUsd: number;
  leverage: number;
  plannedPriceRiskUsd: number;
  estimatedEntryFeeUsd: number;
  estimatedExitFeeUsd: number;
  estimatedTotalFeeUsd: number;
  estimatedStopSlippageUsd: number;
  plannedTotalRiskWithCostsUsd: number;
  plannedRiskPctOfEquity: number | null;
  expectedGrossProfitUsd: number | null;
  expectedNetProfitUsd: number | null;
  expectedRiskRewardRatio: number | null;
  slVerifiedOnExchange: boolean;
  riskDisclaimer: string;
}

const SECTOR_RULES: Array<{ sector: string; bases: Set<string> }> = [
  {
    sector: '半导体 / AI 芯片',
    bases: new Set(['NVDA', 'AVGO', 'MU', 'AMD', 'TSM', 'INTC', 'ARM', 'MRVL', 'SMCI', 'QCOM', 'ASML']),
  },
  {
    sector: '美股大型科技 / AI 软件',
    bases: new Set(['AAPL', 'MSFT', 'GOOGL', 'GOOGLB', 'META', 'AMZN', 'PLTR', 'ORCL', 'TSLA', 'ANT', 'QQQ', 'SPCX', 'SPCXB']),
  },
  {
    sector: '主流加密资产',
    bases: new Set(['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'SUI', 'LTC']),
  },
  {
    sector: '贵金属 / 大宗商品',
    bases: new Set(['XAU', 'PAXG', 'XAG', 'CL', 'WTI', 'GLD', 'SLV']),
  },
];

export function classifyAssetSector(symbol: string): string {
  const base = normalizeBaseAsset(symbol);
  for (const rule of SECTOR_RULES) {
    if (rule.bases.has(base)) return rule.sector;
  }
  return '其他资产';
}

/**
 * Exact pre-trade risk & cost calculator.
 * Example (NVDA short 37 @ 123.84, 3x, SL 125.44):
 * - notionalUsd = 37 * 123.84 = 4582.08
 * - initialMarginUsd = 4582.08 / 3 = 1527.36
 * - plannedPriceRiskUsd = (125.44 - 123.84) * 37 = 59.20
 * - total risk also adds round-trip fees + stop-market slippage buffer, and NEVER presents
 *   unconfirmed planned SL as guaranteed max loss.
 */
export function estimateOrderRiskMetrics(input: OrderRiskPreviewInput): OrderRiskPreviewResult {
  const qty = Number.isFinite(input.quantity) && input.quantity > 0 ? input.quantity : 0;
  const entry = Number.isFinite(input.entryPrice) && input.entryPrice > 0 ? input.entryPrice : 0;
  const mult =
    Number.isFinite(input.contractMultiplier) && (input.contractMultiplier ?? 1) > 0
      ? Number(input.contractMultiplier)
      : 1;
  const lev =
    input.marketType === 'FUTURES'
      ? Math.max(1, Number.isFinite(input.leverage) ? Number(input.leverage) : 1)
      : 1;

  const notionalUsd = Number((qty * entry * mult).toFixed(2));
  const initialMarginUsd = Number((notionalUsd / lev).toFixed(2));

  const defaultEntryFeeRate =
    input.marketType === 'FUTURES'
      ? input.orderType === 'LIMIT'
        ? 0.0002
        : 0.0005
      : 0.001;
  const defaultExitFeeRate = input.marketType === 'FUTURES' ? 0.0005 : 0.001;
  const entryFeeRate = input.feeRatePerSide ?? defaultEntryFeeRate;
  const exitFeeRate = input.feeRatePerSide ?? defaultExitFeeRate;

  const sl =
    typeof input.stopLossPrice === 'number' && Number.isFinite(input.stopLossPrice) && input.stopLossPrice > 0
      ? input.stopLossPrice
      : undefined;
  const tp =
    typeof input.takeProfitPrice === 'number' && Number.isFinite(input.takeProfitPrice) && input.takeProfitPrice > 0
      ? input.takeProfitPrice
      : undefined;

  const plannedPriceRiskUsd =
    sl !== undefined ? Number((Math.abs(entry - sl) * qty * mult).toFixed(2)) : 0;

  const stopNotional = sl !== undefined ? qty * sl * mult : notionalUsd;
  const estimatedEntryFeeUsd = Number((notionalUsd * entryFeeRate).toFixed(2));
  const estimatedExitFeeUsd = Number((stopNotional * exitFeeRate).toFixed(2));
  const estimatedTotalFeeUsd = Number((estimatedEntryFeeUsd + estimatedExitFeeUsd).toFixed(2));

  const slippageBps = input.stopSlippageBps ?? (input.marketType === 'FUTURES' ? 5 : 8);
  const estimatedStopSlippageUsd =
    sl !== undefined ? Number((stopNotional * (slippageBps / 10_000)).toFixed(2)) : 0;

  const plannedTotalRiskWithCostsUsd =
    sl !== undefined
      ? Number((plannedPriceRiskUsd + estimatedTotalFeeUsd + estimatedStopSlippageUsd).toFixed(2))
      : 0;

  const plannedRiskPctOfEquity =
    sl !== undefined &&
    typeof input.accountEquityUsd === 'number' &&
    Number.isFinite(input.accountEquityUsd) &&
    input.accountEquityUsd > 0
      ? Number(((plannedTotalRiskWithCostsUsd / input.accountEquityUsd) * 100).toFixed(2))
      : null;

  let expectedGrossProfitUsd: number | null = null;
  let expectedNetProfitUsd: number | null = null;
  let expectedRiskRewardRatio: number | null = null;
  if (tp !== undefined && qty > 0 && entry > 0) {
    const gross = Math.abs(tp - entry) * qty * mult;
    const tpExitFee = qty * tp * mult * exitFeeRate;
    expectedGrossProfitUsd = Number(gross.toFixed(2));
    expectedNetProfitUsd = Number((gross - estimatedEntryFeeUsd - tpExitFee).toFixed(2));
    if (plannedTotalRiskWithCostsUsd > 0) {
      expectedRiskRewardRatio = Number(
        (expectedNetProfitUsd / plannedTotalRiskWithCostsUsd).toFixed(2)
      );
    }
  }

  const slVerifiedOnExchange = Boolean(input.slVerifiedOnExchange);
  const riskDisclaimer = sl === undefined
    ? '未设置止损价：最大潜在亏损无硬上限，极易触发强平或大幅回撤！'
    : slVerifiedOnExchange
      ? '止损单已在交易所确认生效，但市价止损在极端跳空行情下仍可能存在滑点。'
      : '以上为「计划止损风险（含手续费与滑点缓冲）」；在交易所正式确认 STOP_MARKET Algo 保护单前，不构成已保证的最大亏损上限！';

  return {
    notionalUsd,
    initialMarginUsd,
    leverage: lev,
    plannedPriceRiskUsd,
    estimatedEntryFeeUsd,
    estimatedExitFeeUsd,
    estimatedTotalFeeUsd,
    estimatedStopSlippageUsd,
    plannedTotalRiskWithCostsUsd,
    plannedRiskPctOfEquity,
    expectedGrossProfitUsd,
    expectedNetProfitUsd,
    expectedRiskRewardRatio,
    slVerifiedOnExchange,
    riskDisclaimer,
  };
}

/**
 * Shared risk budget allocator for split-TP orders (e.g., 37 -> 18 + 19).
 * Ensures both legs share one parent planId, one total risk budget, and sum strictly to totalQty.
 */
export function computeSharedPlanSplitAllocation(params: {
  totalQuantity: number;
  entryPrice: number;
  stopLossPrice?: number;
  tp1Price: number;
  tp2Price: number;
  leg1Ratio?: number;
  qtyPrecision?: number;
  leverage?: number;
  marketType?: MarketType;
}): {
  leg1Qty: number;
  leg2Qty: number;
  totalQuantity: number;
  sharedPlanRiskUsd: number;
  sharedPlanRiskWithCostsUsd: number;
  splitReason: string;
} {
  const ratio = Math.max(0.1, Math.min(0.9, params.leg1Ratio ?? 0.5));
  const prec = Math.max(0, Math.min(6, params.qtyPrecision ?? 2));
  const factor = Math.pow(10, prec);
  const totalQ = Math.max(0, Math.floor(params.totalQuantity * factor + 1e-8) / factor);
  const leg1Qty = Math.floor(totalQ * ratio * factor + 1e-8) / factor;
  const leg2Qty = Number(Math.max(0, totalQ - leg1Qty).toFixed(prec));

  const fullMetrics = estimateOrderRiskMetrics({
    symbol: 'PLAN' as SymbolId,
    marketType: params.marketType ?? 'FUTURES',
    direction: params.tp1Price >= params.entryPrice ? 'LONG' : 'SHORT',
    orderType: 'LIMIT',
    quantity: totalQ,
    entryPrice: params.entryPrice,
    leverage: params.leverage,
    stopLossPrice: params.stopLossPrice,
    takeProfitPrice: params.tp1Price,
  });

  return {
    leg1Qty,
    leg2Qty,
    totalQuantity: Number((leg1Qty + leg2Qty).toFixed(prec)),
    sharedPlanRiskUsd: fullMetrics.plannedPriceRiskUsd,
    sharedPlanRiskWithCostsUsd: fullMetrics.plannedTotalRiskWithCostsUsd,
    splitReason: `分批止盈计划：Leg1 (${leg1Qty} @ TP1 ${params.tp1Price}) + Leg2 (${leg2Qty} @ TP2 ${params.tp2Price})，共用同一计划总风控预算`,
  };
}

/**
 * Computes portfolio-level real-time risk metrics from authoritative exchange positions,
 * open standard/conditional orders, and persisted order plans.
 * Strictly separates VERIFIED exchange stop-loss coverage from unprotected exposure!
 */
export function computePortfolioRiskSnapshot(params: {
  totalEquityUsd: number;
  positions: VenuePositionItem[];
  openOrders: VenueOpenOrderItem[];
  orderPlans?: OrderPlanRecord[];
  localOpenOrders?: OrderRecord[];
  dailyRealizedPnlUsd?: number;
  venueId?: ExchangeId;
}): PortfolioRiskSnapshot {
  const equity = Number.isFinite(params.totalEquityUsd) && params.totalEquityUsd > 0 ? params.totalEquityUsd : 0;
  const openOrders = params.openOrders ?? [];
  const positions = (params.positions ?? []).filter((p) => Math.abs(p.quantity) > 1e-8);

  let currentPositionRiskUsd = 0;
  let totalNotionalUsd = 0;
  let totalMarginUsedUsd = 0;
  let netLongExposureUsd = 0;
  let netShortExposureUsd = 0;
  let unprotectedNotionalUsd = 0;
  let unprotectedPositionCount = 0;
  let coveredNotionalUsd = 0;
  let totalFuturesNotionalUsd = 0;
  let dailyUnrealizedPnlUsd = 0;

  const sectorMap = new Map<
    string,
    {
      grossNotionalUsd: number;
      netNotionalUsd: number;
      symbols: Set<string>;
      leveragedDirections: { LONG: number; SHORT: number };
    }
  >();

  for (const pos of positions) {
    const qty = Math.abs(pos.quantity);
    const markPx =
      typeof pos.markPrice === 'number' && Number.isFinite(pos.markPrice) && pos.markPrice > 0
        ? pos.markPrice
        : pos.marketValue && qty > 0
          ? Math.abs(pos.marketValue) / qty
          : pos.avgEntryPrice ?? 0;
    const notional = qty * markPx;
    const isFutures = pos.marketType === 'FUTURES';
    const side = pos.side === 'SHORT' ? 'SHORT' : 'LONG';
    const lev = isFutures ? Math.max(1, pos.leverage ?? 3) : 1;

    totalNotionalUsd += notional;
    totalMarginUsedUsd += isFutures ? notional / lev : notional;
    if (side === 'SHORT') {
      netShortExposureUsd += notional;
    } else {
      netLongExposureUsd += notional;
    }
    dailyUnrealizedPnlUsd += Number.isFinite(pos.unrealizedPnl) ? Number(pos.unrealizedPnl) : 0;

    // Sector concentration bucket
    const sector = classifyAssetSector(pos.symbol);
    const entry = sectorMap.get(sector) ?? {
      grossNotionalUsd: 0,
      netNotionalUsd: 0,
      symbols: new Set<string>(),
      leveragedDirections: { LONG: 0, SHORT: 0 },
    };
    entry.grossNotionalUsd += notional;
    entry.netNotionalUsd += side === 'SHORT' ? -notional : notional;
    entry.symbols.add(normalizeBaseAsset(pos.symbol));
    if (isFutures) {
      entry.leveragedDirections[side] += 1;
    }
    sectorMap.set(sector, entry);

    if (isFutures) {
      totalFuturesNotionalUsd += notional;
      const closeSide = side === 'SHORT' ? 'BUY' : 'SELL';
      const verifiedSlOrders = openOrders.filter(
        (o) =>
          Boolean(o.isConditional) &&
          doesPositionMatchSymbol(o.symbol, pos.symbol) &&
          o.side === closeSide &&
          !(o.orderSubType ?? '').toUpperCase().includes('TAKE_PROFIT')
      );

      let coveredQty = 0;
      let posStopRisk = 0;
      for (const slOrd of verifiedSlOrders) {
        const triggerPx = slOrd.triggerPrice ?? slOrd.stopPrice ?? slOrd.price;
        const slQty = slOrd.closePosition ? qty : Math.min(qty - coveredQty, Math.max(0, slOrd.quantity));
        if (slQty <= 0) continue;
        coveredQty = Math.min(qty, coveredQty + slQty);
        if (triggerPx > 0 && markPx > 0) {
          // Adverse distance from current mark price to verified SL trigger + 5bps slippage + 5bps fee
          const adverseDiff =
            side === 'LONG' ? Math.max(0, markPx - triggerPx) : Math.max(0, triggerPx - markPx);
          posStopRisk += adverseDiff * slQty + triggerPx * slQty * 0.001;
        }
      }

      const uncoveredQty = Math.max(0, qty - coveredQty);
      const uncoveredNotional = uncoveredQty * markPx;
      coveredNotionalUsd += coveredQty * markPx;
      if (uncoveredQty > qty * 0.02) {
        unprotectedNotionalUsd += uncoveredNotional;
        unprotectedPositionCount += 1;
        // Conservative risk proxy for unprotected futures exposure: full margin-at-risk (100% / leverage)
        currentPositionRiskUsd += posStopRisk + uncoveredNotional / lev;
      } else {
        currentPositionRiskUsd += posStopRisk;
      }
    }
  }

  // Pending opening limit orders risk (using linked orderPlan planned SL if known, else 3.5% default risk proxy)
  let pendingOrdersRiskUsd = 0;
  const planByClientId = new Map<string, OrderPlanRecord>();
  const planByExId = new Map<string, OrderPlanRecord>();
  for (const plan of params.orderPlans ?? []) {
    for (const leg of plan.entryLegs) {
      if (leg.clientOrderId) planByClientId.set(leg.clientOrderId, plan);
      if (leg.exchangeOrderId) planByExId.set(leg.exchangeOrderId, plan);
    }
  }

  for (const ord of openOrders) {
    if (ord.isConditional || ord.reduceOnly) continue;
    const remainingQty = Math.max(0, ord.quantity - (ord.executedQty ?? 0));
    if (remainingQty <= 0 || ord.price <= 0) continue;
    const plan =
      (ord.exchangeOrderId ? planByExId.get(ord.exchangeOrderId) : undefined) ??
      (ord.clientOrderId ? planByClientId.get(ord.clientOrderId) : undefined);
    if (plan?.plannedStopLoss && plan.plannedStopLoss > 0) {
      pendingOrdersRiskUsd +=
        Math.abs(ord.price - plan.plannedStopLoss) * remainingQty + ord.price * remainingQty * 0.001;
    } else {
      pendingOrdersRiskUsd += ord.price * remainingQty * 0.035;
    }
  }

  const verifiedStopCoveragePct =
    totalFuturesNotionalUsd > 1e-6
      ? Number(Math.min(100, (coveredNotionalUsd / totalFuturesNotionalUsd) * 100).toFixed(1))
      : 100;

  const marginUtilizationPct =
    equity > 0 ? Number(((totalMarginUsedUsd / equity) * 100).toFixed(1)) : 0;

  const sectorConcentration: SectorExposureBreakdown[] = Array.from(sectorMap.entries())
    .map(([sector, data]) => {
      const shareOfEquityPct =
        equity > 0 ? Number(((data.grossNotionalUsd / equity) * 100).toFixed(1)) : 0;
      const sameDirLevCount = Math.max(
        data.leveragedDirections.LONG,
        data.leveragedDirections.SHORT
      );
      return {
        sector,
        grossNotionalUsd: Number(data.grossNotionalUsd.toFixed(2)),
        netNotionalUsd: Number(data.netNotionalUsd.toFixed(2)),
        shareOfEquityPct,
        symbols: Array.from(data.symbols),
        warning: shareOfEquityPct >= 80 || sameDirLevCount >= 3,
      };
    })
    .sort((a, b) => b.grossNotionalUsd - a.grossNotionalUsd);

  const dailyRealizedPnlUsd = Number((params.dailyRealizedPnlUsd ?? 0).toFixed(2));
  const roundedUnrealized = Number(dailyUnrealizedPnlUsd.toFixed(2));

  return {
    totalEquityUsd: Number(equity.toFixed(2)),
    currentPositionRiskUsd: Number(currentPositionRiskUsd.toFixed(2)),
    pendingOrdersRiskUsd: Number(pendingOrdersRiskUsd.toFixed(2)),
    verifiedStopCoveragePct,
    unprotectedNotionalUsd: Number(unprotectedNotionalUsd.toFixed(2)),
    unprotectedPositionCount,
    marginUtilizationPct,
    totalNotionalUsd: Number(totalNotionalUsd.toFixed(2)),
    netLongExposureUsd: Number(netLongExposureUsd.toFixed(2)),
    netShortExposureUsd: Number(netShortExposureUsd.toFixed(2)),
    netExposureUsd: Number((netLongExposureUsd - netShortExposureUsd).toFixed(2)),
    dailyRealizedPnlUsd,
    dailyUnrealizedPnlUsd: roundedUnrealized,
    dailyTotalPnlUsd: Number((dailyRealizedPnlUsd + roundedUnrealized).toFixed(2)),
    sectorConcentration,
  };
}
