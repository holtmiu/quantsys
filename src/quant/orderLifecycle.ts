import { isPerpetualSymbol } from './marketGenerator.ts';
import { doesPositionMatchSymbol } from './provenance.ts';
import {
  createFourFactLedgerRecord,
  type RawPositionFillInput,
} from './roundTripReview.ts';
import type {
  ExchangeId,
  ExecutionMode,
  MarketDataSource,
  MarketType,
  OrderLifecycleState,
  OrderPlanEntryLeg,
  OrderPlanRecord,
  OrderRecord,
  OrderSide,
  PositionTradeFill,
  ProtectiveOrderLeg,
  ProvenanceHealthReport,
  ReconciliationDiffItem,
  TradeStrategyProvenance,
  VenueOpenOrderItem,
  VenuePositionItem,
} from './types.ts';

/**
 * Classifies whether an exchange HTTP/API error is deterministic (must NEVER be blindly retried
 * in an infinite loop — e.g., HTTP 404 deprecated route, -4120 algo migration required, -2021
 * would immediately trigger, -1111 precision error, -4164 min notional, -2015 permission error).
 */
export function isDeterministicExchangeError(params: {
  httpStatus?: number;
  errorCode?: number | string | null;
  message?: string;
}): boolean {
  const status = params.httpStatus ?? 0;
  const code = params.errorCode !== undefined && params.errorCode !== null ? Number(params.errorCode) : NaN;
  const msg = String(params.message ?? '').toLowerCase();

  // Deterministic HTTP 4xx errors (except 429 rate-limit / 408 timeout)
  if (status >= 400 && status < 500 && status !== 429 && status !== 408) {
    return true;
  }

  // Known Binance deterministic rejection codes
  const deterministicCodes = new Set<number>([
    -1100, -1102, -1104, -1111, -1116, -1117, -1121,
    -2010, -2011, -2013, -2014, -2015, -2019, -2021, -2022,
    -4003, -4014, -4028, -4059, -4061, -4120, -4131, -4164,
  ]);
  if (Number.isFinite(code) && deterministicCodes.has(code)) {
    return true;
  }

  if (
    msg.includes('404') ||
    msg.includes('not found') ||
    msg.includes('stop_order_switch_algo') ||
    msg.includes('not supported for this endpoint') ||
    msg.includes('would immediately trigger') ||
    msg.includes('invalid symbol')
  ) {
    return true;
  }
  return false;
}

/**
 * Classifies whether a protective-order failure indicates a systemic protection-endpoint outage
 * (e.g., HTTP 404 or Binance -4120) that should trip the protection circuit breaker and block
 * new auto-protected leveraged openings while still allowing reduceOnly / close orders.
 */
export function isProtectionEndpointOutageError(params: {
  httpStatus?: number;
  errorCode?: number | string | null;
  message?: string;
}): boolean {
  const status = params.httpStatus ?? 0;
  const code = params.errorCode !== undefined && params.errorCode !== null ? Number(params.errorCode) : NaN;
  const msg = String(params.message ?? '').toLowerCase();
  if (status === 404 || status === 410 || status === 502 || status === 503) return true;
  if (code === -4120) return true;
  if (msg.includes('stop_order_switch_algo') || msg.includes('endpoint')) return true;
  return false;
}

/**
 * Computes exact lifecycle state for a trade plan from its entry legs, actual filled quantity,
 * and verified exchange protective orders (NEVER trusting local planned SL/TP prices alone!).
 */
export function computeOrderPlanLifecycle(params: {
  entryLegs: OrderPlanEntryLeg[];
  protectiveLegs: ProtectiveOrderLeg[];
  plannedStopLoss?: number;
  plannedTakeProfit?: number;
  actualPositionQty?: number;
  isReconciling?: boolean;
}): {
  lifecycleState: OrderLifecycleState;
  filledQuantity: number;
  protectedSlQuantity: number;
  protectedTpQuantity: number;
  protectionCoveragePct: number;
} {
  const {
    entryLegs,
    protectiveLegs,
    plannedStopLoss,
    plannedTakeProfit,
    actualPositionQty,
    isReconciling = false,
  } = params;

  if (isReconciling) {
    return {
      lifecycleState: 'RECONCILING',
      filledQuantity: entryLegs.reduce((s, l) => s + Math.max(0, l.executedQty || 0), 0),
      protectedSlQuantity: 0,
      protectedTpQuantity: 0,
      protectionCoveragePct: 0,
    };
  }

  if (entryLegs.length === 0) {
    return {
      lifecycleState: 'UNKNOWN',
      filledQuantity: 0,
      protectedSlQuantity: 0,
      protectedTpQuantity: 0,
      protectionCoveragePct: 0,
    };
  }

  const totalTargetQty = entryLegs.reduce((s, l) => s + Math.max(0, l.quantity), 0);
  const legFilledQty = entryLegs.reduce((s, l) => s + Math.max(0, l.executedQty || 0), 0);
  const effectiveFilledQty =
    actualPositionQty !== undefined && Number.isFinite(actualPositionQty) && actualPositionQty >= 0
      ? actualPositionQty
      : legFilledQty;

  const allCanceled = entryLegs.every((l) => l.status === 'CANCELED' || l.status === 'REJECTED');
  if (allCanceled && effectiveFilledQty <= 1e-8) {
    return {
      lifecycleState: 'CANCELLED',
      filledQuantity: 0,
      protectedSlQuantity: 0,
      protectedTpQuantity: 0,
      protectionCoveragePct: 0,
    };
  }

  // If entry had fills previously and actualPositionQty is now explicitly 0 -> CLOSED
  if (
    actualPositionQty !== undefined &&
    actualPositionQty <= 1e-8 &&
    legFilledQty > 1e-8 &&
    entryLegs.every((l) => l.status === 'FILLED' || l.status === 'CANCELED')
  ) {
    return {
      lifecycleState: 'CLOSED',
      filledQuantity: 0,
      protectedSlQuantity: 0,
      protectedTpQuantity: 0,
      protectionCoveragePct: 0,
    };
  }

  const verifiedSlLegs = protectiveLegs.filter(
    (p) => p.kind === 'STOP_LOSS' && p.verifiedOnExchange && p.status === 'VERIFIED_ACTIVE'
  );
  const verifiedTpLegs = protectiveLegs.filter(
    (p) => p.kind === 'TAKE_PROFIT' && p.verifiedOnExchange && p.status === 'VERIFIED_ACTIVE'
  );
  const failedSlLegs = protectiveLegs.filter(
    (p) => p.kind === 'STOP_LOSS' && p.status === 'FAILED'
  );
  const failedAnyLegs = protectiveLegs.filter((p) => p.status === 'FAILED');
  const pendingProtectionLegs = protectiveLegs.filter(
    (p) => p.status === 'SUBMITTING' || p.status === 'PENDING_ENTRY_FILL'
  );

  const denominatorQty = effectiveFilledQty > 1e-8 ? effectiveFilledQty : totalTargetQty;
  const calcProtectedQty = (legs: ProtectiveOrderLeg[]): number => {
    if (legs.some((l) => l.closePosition)) {
      return denominatorQty;
    }
    return legs.reduce((s, l) => s + Math.max(0, l.quantity ?? 0), 0);
  };

  const protectedSlQuantity = Number(calcProtectedQty(verifiedSlLegs).toFixed(6));
  const protectedTpQuantity = Number(calcProtectedQty(verifiedTpLegs).toFixed(6));
  const protectionCoveragePct =
    denominatorQty > 1e-8
      ? Number(Math.min(100, (protectedSlQuantity / denominatorQty) * 100).toFixed(1))
      : 0;

  const hasTimeoutReconciling = entryLegs.some((l) => l.status === 'TIMEOUT_RECONCILING');
  if (hasTimeoutReconciling) {
    return {
      lifecycleState: 'RECONCILING',
      filledQuantity: effectiveFilledQty,
      protectedSlQuantity,
      protectedTpQuantity,
      protectionCoveragePct,
    };
  }

  const anyOpenOrPending = entryLegs.some((l) => l.status === 'OPEN' || l.status === 'PENDING');
  const anyPartiallyFilled =
    effectiveFilledQty > 1e-8 && effectiveFilledQty < totalTargetQty * 0.995;

  // Priority 1: If stop-loss (or any requested protection) explicitly failed -> PROTECTION_FAILED
  if (failedSlLegs.length > 0 || (failedAnyLegs.length > 0 && verifiedSlLegs.length === 0)) {
    return {
      lifecycleState: 'PROTECTION_FAILED',
      filledQuantity: effectiveFilledQty,
      protectedSlQuantity,
      protectedTpQuantity,
      protectionCoveragePct,
    };
  }

  // Priority 2: Entry still pending with zero fills
  if (effectiveFilledQty <= 1e-8 && anyOpenOrPending) {
    if (verifiedSlLegs.length > 0) {
      return {
        lifecycleState: protectionCoveragePct >= 99 ? 'PROTECTED' : 'PARTIALLY_PROTECTED',
        filledQuantity: 0,
        protectedSlQuantity,
        protectedTpQuantity,
        protectionCoveragePct,
      };
    }
    if (pendingProtectionLegs.length > 0) {
      return {
        lifecycleState: 'ENTRY_PENDING',
        filledQuantity: 0,
        protectedSlQuantity,
        protectedTpQuantity,
        protectionCoveragePct,
      };
    }
    return {
      lifecycleState: 'ENTRY_PENDING',
      filledQuantity: 0,
      protectedSlQuantity,
      protectedTpQuantity,
      protectionCoveragePct,
    };
  }

  // Priority 3: Partially filled entry
  if (anyPartiallyFilled) {
    if (verifiedSlLegs.length > 0) {
      return {
        lifecycleState: protectionCoveragePct >= 99 ? 'PROTECTED' : 'PARTIALLY_PROTECTED',
        filledQuantity: effectiveFilledQty,
        protectedSlQuantity,
        protectedTpQuantity,
        protectionCoveragePct,
      };
    }
    if (pendingProtectionLegs.length > 0) {
      return {
        lifecycleState: 'PROTECTION_PENDING',
        filledQuantity: effectiveFilledQty,
        protectedSlQuantity,
        protectedTpQuantity,
        protectionCoveragePct,
      };
    }
    return {
      lifecycleState: 'ENTRY_PARTIALLY_FILLED',
      filledQuantity: effectiveFilledQty,
      protectedSlQuantity,
      protectedTpQuantity,
      protectionCoveragePct,
    };
  }

  // Priority 4: Filled position — strictly check verified exchange protection!
  if (effectiveFilledQty > 1e-8) {
    if (verifiedSlLegs.length > 0) {
      if (protectionCoveragePct >= 99) {
        // If TP failed while SL succeeded, still flag PARTIALLY_PROTECTED so user sees TP issue
        return {
          lifecycleState: failedAnyLegs.length > 0 ? 'PARTIALLY_PROTECTED' : 'PROTECTED',
          filledQuantity: effectiveFilledQty,
          protectedSlQuantity,
          protectedTpQuantity,
          protectionCoveragePct,
        };
      }
      return {
        lifecycleState: 'PARTIALLY_PROTECTED',
        filledQuantity: effectiveFilledQty,
        protectedSlQuantity,
        protectedTpQuantity,
        protectionCoveragePct,
      };
    }
    if (pendingProtectionLegs.length > 0) {
      return {
        lifecycleState: 'PROTECTION_PENDING',
        filledQuantity: effectiveFilledQty,
        protectedSlQuantity,
        protectedTpQuantity,
        protectionCoveragePct,
      };
    }
    const expectedProtection =
      (plannedStopLoss !== undefined && plannedStopLoss > 0) ||
      (plannedTakeProfit !== undefined && plannedTakeProfit > 0);
    return {
      lifecycleState: expectedProtection ? 'UNPROTECTED' : 'ENTRY_FILLED',
      filledQuantity: effectiveFilledQty,
      protectedSlQuantity,
      protectedTpQuantity,
      protectionCoveragePct,
    };
  }

  return {
    lifecycleState: 'UNKNOWN',
    filledQuantity: effectiveFilledQty,
    protectedSlQuantity,
    protectedTpQuantity,
    protectionCoveragePct,
  };
}

/**
 * Generates a deterministic, exchange-safe parent plan ID (<= 24 chars).
 */
export function generateOrderPlanId(symbol: string, nowMs = Date.now()): string {
  const base = symbol
    .toUpperCase()
    .replace(/\/USDT(:PERP)?$/, '')
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6) || 'SYM';
  const ts = Math.floor(nowMs).toString(36).slice(-7);
  const rand = Math.random().toString(36).slice(2, 6);
  return `PLN_${base}_${ts}${rand}`;
}

/**
 * Generates a unique Binance-compliant clientAlgoId (<= 36 chars, [A-Za-z0-9_-]).
 */
export function generateClientAlgoId(params: {
  planId?: string;
  kind: 'SL' | 'TP';
  symbol: string;
  legIndex?: number;
  nowMs?: number;
}): string {
  const base = params.symbol
    .toUpperCase()
    .replace(/\/USDT(:PERP)?$/, '')
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 5) || 'SYM';
  const planToken = (params.planId ?? '')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(-8) || Math.floor(params.nowMs ?? Date.now()).toString(36).slice(-6);
  const leg = params.legIndex !== undefined ? `L${params.legIndex}` : 'L0';
  const nonce = Math.random().toString(36).slice(2, 6);
  return `qda_${params.kind}_${base}_${planToken}_${leg}_${nonce}`.slice(0, 36);
}

/**
 * Single canonical open-order deduplication & counting function shared by the Blotter header
 * and OrderBlotterCenter table so header counts ("N挂") ALWAYS match the rendered list 100%!
 */
export function computeCanonicalActiveOpenOrders(params: {
  executionMode: ExecutionMode;
  liveOpenOrders: VenueOpenOrderItem[];
  workspaceOrders: OrderRecord[];
  openOrdersSynced?: boolean;
}): {
  totalActiveCount: number;
  standardOrderCount: number;
  conditionalOrderCount: number;
  dedupedLiveOrders: VenueOpenOrderItem[];
  dedupedLocalOnlyOrders: OrderRecord[];
} {
  const { executionMode, liveOpenOrders, workspaceOrders, openOrdersSynced = false } = params;
  const seenExchangeIds = new Set<string>();
  const seenClientIds = new Set<string>();
  const dedupedLiveOrders: VenueOpenOrderItem[] = [];

  if (executionMode === 'LIVE') {
    for (const ord of liveOpenOrders) {
      const exKey = ord.exchangeOrderId || ord.algoId || '';
      const clKey = ord.clientOrderId || ord.clientAlgoId || '';
      if (exKey && seenExchangeIds.has(exKey)) continue;
      if (clKey && seenClientIds.has(clKey)) continue;
      if (exKey) seenExchangeIds.add(exKey);
      if (clKey) seenClientIds.add(clKey);
      dedupedLiveOrders.push(ord);
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const dedupedLocalOnlyOrders: OrderRecord[] = [];
  for (const ord of workspaceOrders) {
    if (ord.status !== 'OPEN') continue;
    if (ord.exchangeOrderId && seenExchangeIds.has(ord.exchangeOrderId)) continue;
    if (ord.clientOrderId && seenClientIds.has(ord.clientOrderId)) continue;
    // In LIVE mode, once exchange openOrders are authoritatively synced, ignore stale local OPEN rows older than 15s
    if (executionMode === 'LIVE' && openOrdersSynced && nowSec - ord.timestamp >= 15) {
      continue;
    }
    if (ord.exchangeOrderId) seenExchangeIds.add(ord.exchangeOrderId);
    if (ord.clientOrderId) seenClientIds.add(ord.clientOrderId);
    dedupedLocalOnlyOrders.push(ord);
  }

  const conditionalOrderCount = dedupedLiveOrders.filter((o) => Boolean(o.isConditional)).length;
  const standardOrderCount =
    dedupedLiveOrders.length - conditionalOrderCount + dedupedLocalOnlyOrders.length;

  return {
    totalActiveCount: dedupedLiveOrders.length + dedupedLocalOnlyOrders.length,
    standardOrderCount,
    conditionalOrderCount,
    dedupedLiveOrders,
    dedupedLocalOnlyOrders,
  };
}

/**
 * Reconciles persisted trade plans against authoritative exchange positions & open orders
 * (both standard orders and Algo/conditional orders), returning updated plan states and
 * concrete reconciliation diffs whenever mismatches or unprotected exposures exist.
 */
export interface ConfirmedStopLossEvent {
  planId: string;
  stoppedOutAt: number;
  matchedOrderId: string;
  matchedTradeId?: string;
}

export function reconcilePlansAgainstExchange(params: {
  plans: OrderPlanRecord[];
  positions: VenuePositionItem[];
  openOrders: VenueOpenOrderItem[];
  confirmedFills?: Array<{
    exchangeOrderId?: string;
    clientOrderId?: string;
    tradeId?: string;
    side?: OrderSide;
    price?: number;
    timestamp?: number;
  }>;
  nowSec?: number;
}): {
  updatedPlans: OrderPlanRecord[];
  diffs: ReconciliationDiffItem[];
  stoppedOutEvents: ConfirmedStopLossEvent[];
} {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const diffs: ReconciliationDiffItem[] = [];
  const stoppedOutEvents: ConfirmedStopLossEvent[] = [];

  const openByExId = new Map<string, VenueOpenOrderItem>();
  const openByClientId = new Map<string, VenueOpenOrderItem>();
  for (const o of params.openOrders) {
    if (o.exchangeOrderId) openByExId.set(o.exchangeOrderId, o);
    if (o.algoId) openByExId.set(o.algoId, o);
    if (o.clientOrderId) openByClientId.set(o.clientOrderId, o);
    if (o.clientAlgoId) openByClientId.set(o.clientAlgoId, o);
  }

  const confirmedFillByOrderId = new Map<
    string,
    { exchangeOrderId?: string; clientOrderId?: string; tradeId?: string; side?: OrderSide; price?: number; timestamp?: number }
  >();
  for (const f of params.confirmedFills ?? []) {
    if (f.exchangeOrderId) confirmedFillByOrderId.set(f.exchangeOrderId, f);
    if (f.clientOrderId) confirmedFillByOrderId.set(f.clientOrderId, f);
  }

  const updatedPlans = params.plans.map((plan) => {
    if (plan.lifecycleState === 'CLOSED' || plan.lifecycleState === 'CANCELLED') {
      return plan;
    }

    const matchedPos = params.positions.find(
      (p) =>
        p.marketType === plan.marketType &&
        Math.abs(p.quantity) > 1e-8 &&
        doesPositionMatchSymbol(p.symbol, plan.symbol) &&
        (plan.marketType !== 'FUTURES' || (p.side ?? 'LONG') === plan.direction)
    );
    const actualPosQty = matchedPos ? Math.abs(matchedPos.quantity) : 0;

    // Reconcile entry legs
    const nextEntryLegs: OrderPlanEntryLeg[] = plan.entryLegs.map((leg) => {
      const liveOrd =
        (leg.exchangeOrderId ? openByExId.get(leg.exchangeOrderId) : undefined) ??
        openByClientId.get(leg.clientOrderId);
      if (liveOrd) {
        const execQty = liveOrd.executedQty ?? leg.executedQty;
        const status =
          execQty > 1e-8 && execQty < leg.quantity * 0.995
            ? ('PARTIALLY_FILLED' as const)
            : ('OPEN' as const);
        return {
          ...leg,
          exchangeOrderId: liveOrd.exchangeOrderId || leg.exchangeOrderId,
          executedQty: execQty,
          status,
          updatedAt: nowSec,
        };
      }
      // Not in open orders:
      // - If position exists, reconcile filled qty against actual position (preserving partial fill + cancel remainder).
      // - If NO position exists and order vanished without explicit cancel confirmation, mark TIMEOUT_RECONCILING (never silently assume CANCELLED!).
      if (
        leg.status === 'OPEN' ||
        leg.status === 'PENDING' ||
        leg.status === 'PARTIALLY_FILLED' ||
        leg.status === 'TIMEOUT_RECONCILING'
      ) {
        if (actualPosQty > 1e-8) {
          const reconciledQty = Math.min(leg.quantity, Math.max(leg.executedQty, actualPosQty));
          return {
            ...leg,
            executedQty: reconciledQty,
            status: reconciledQty >= leg.quantity * 0.995 ? 'FILLED' : 'PARTIALLY_FILLED',
            updatedAt: nowSec,
          };
        }
        if (leg.status !== 'TIMEOUT_RECONCILING') {
          diffs.push({
            category: 'ORDER',
            severity: 'WARN',
            symbol: plan.symbol,
            detail: `主委托 ${leg.clientOrderId} 已不在交易所活跃挂单中且未见持仓，标记为待核验/对账中（不默认记作已撤单）。`,
            detectedAt: nowSec,
          });
          return {
            ...leg,
            status: 'TIMEOUT_RECONCILING',
            updatedAt: nowSec,
          };
        }
      }
      return leg;
    });

    // Reconcile protective legs strictly against exchange open conditional/algo orders
    const nextProtectiveLegs: ProtectiveOrderLeg[] = plan.protectiveLegs.map((pLeg) => {
      const liveCond =
        (pLeg.algoId ? openByExId.get(pLeg.algoId) : undefined) ??
        openByClientId.get(pLeg.clientAlgoId);
      if (liveCond) {
        return {
          ...pLeg,
          algoId: liveCond.algoId ?? liveCond.exchangeOrderId ?? pLeg.algoId,
          quantity: liveCond.closePosition ? undefined : liveCond.quantity,
          closePosition: liveCond.closePosition ?? pLeg.closePosition,
          triggerPrice: liveCond.triggerPrice ?? liveCond.stopPrice ?? pLeg.triggerPrice,
          status: 'VERIFIED_ACTIVE',
          exchangeStatus: liveCond.algoStatus ?? 'NEW',
          verifiedOnExchange: true,
          verifiedAt: nowSec,
          updatedAt: nowSec,
        };
      }
      if (pLeg.verifiedOnExchange && pLeg.status === 'VERIFIED_ACTIVE') {
        // Previously active protective order disappeared from exchange while position is STILL open!
        if (actualPosQty > 1e-8) {
          diffs.push({
            category: 'PROTECTION',
            severity: 'CRITICAL',
            symbol: plan.symbol,
            detail: `${plan.symbol} ${pLeg.kind === 'STOP_LOSS' ? '止损' : '止盈'}保护单 #${pLeg.algoId ?? pLeg.clientAlgoId} 在交易所已不存在，但仓位 (${actualPosQty}) 仍处于敞口状态！`,
            detectedAt: nowSec,
          });
          return {
            ...pLeg,
            verifiedOnExchange: false,
            status: 'CANCELLED',
            updatedAt: nowSec,
          };
        }
      }
      return pLeg;
    });

    // Also attach any external exchange conditional SL/TP orders matching this symbol + close side
    const expectedCloseSide = plan.direction === 'SHORT' ? 'BUY' : 'SELL';
    for (const ord of params.openOrders) {
      if (!ord.isConditional) continue;
      if (!doesPositionMatchSymbol(ord.symbol, plan.symbol)) continue;
      if (ord.side !== expectedCloseSide) continue;
      const alreadyTracked = nextProtectiveLegs.some(
        (p) =>
          (p.algoId && (p.algoId === ord.exchangeOrderId || p.algoId === ord.algoId)) ||
          (p.clientAlgoId && p.clientAlgoId === (ord.clientAlgoId ?? ord.clientOrderId))
      );
      if (alreadyTracked) continue;
      const sub = (ord.orderSubType ?? '').toUpperCase();
      const kind: 'STOP_LOSS' | 'TAKE_PROFIT' = sub.includes('TAKE_PROFIT')
        ? 'TAKE_PROFIT'
        : 'STOP_LOSS';
      nextProtectiveLegs.push({
        kind,
        orderType: sub.includes('TAKE_PROFIT')
          ? 'TAKE_PROFIT_MARKET'
          : sub.includes('TRAILING')
            ? 'TRAILING_STOP_MARKET'
            : 'STOP_MARKET',
        algoId: ord.algoId ?? ord.exchangeOrderId,
        clientAlgoId: ord.clientAlgoId ?? ord.clientOrderId ?? `ext_${ord.exchangeOrderId}`,
        triggerPrice: ord.triggerPrice ?? ord.stopPrice ?? ord.price,
        quantity: ord.closePosition ? undefined : ord.quantity,
        closePosition: ord.closePosition,
        workingType: ord.workingType ?? 'MARK_PRICE',
        positionSide: ord.positionSide,
        reduceOnly: ord.reduceOnly,
        status: 'VERIFIED_ACTIVE',
        exchangeStatus: ord.algoStatus ?? 'NEW',
        verifiedOnExchange: true,
        verifiedAt: nowSec,
        updatedAt: nowSec,
      });
    }

    // Strict ID-only check: did any confirmed fill match a tracked STOP_LOSS protective leg?
    const expectedSlCloseSide: OrderSide = plan.direction === 'SHORT' ? 'BUY' : 'SELL';
    let confirmedSlEvent: ConfirmedStopLossEvent | null = null;
    for (let i = 0; i < nextProtectiveLegs.length; i++) {
      const pLeg = nextProtectiveLegs[i];
      if (pLeg.kind !== 'STOP_LOSS') continue;
      const matchedFill =
        (pLeg.algoId ? confirmedFillByOrderId.get(pLeg.algoId) : undefined) ??
        (pLeg.clientAlgoId ? confirmedFillByOrderId.get(pLeg.clientAlgoId) : undefined);
      if (!matchedFill) continue;
      if (matchedFill.side && matchedFill.side !== expectedSlCloseSide) continue;
      const fillTsRaw = matchedFill.timestamp ?? nowSec;
      const stoppedAtSec = fillTsRaw > 1e12 ? Math.floor(fillTsRaw / 1000) : Math.floor(fillTsRaw);
      nextProtectiveLegs[i] = {
        ...pLeg,
        verifiedOnExchange: false,
        status: 'TRIGGERED',
        exchangeStatus: 'FILLED',
        updatedAt: stoppedAtSec,
      };
      confirmedSlEvent = {
        planId: plan.planId,
        stoppedOutAt: stoppedAtSec,
        matchedOrderId: matchedFill.exchangeOrderId ?? matchedFill.clientOrderId ?? pLeg.algoId ?? pLeg.clientAlgoId,
        matchedTradeId: matchedFill.tradeId,
      };
      stoppedOutEvents.push(confirmedSlEvent);
      break;
    }

    if (confirmedSlEvent) {
      return {
        ...plan,
        entryLegs: nextEntryLegs,
        protectiveLegs: nextProtectiveLegs,
        lifecycleState: 'CLOSED' as const,
        exitReason: 'STOP_LOSS' as const,
        stoppedOutAt: confirmedSlEvent.stoppedOutAt,
        reconcileNotes: [
          ...(plan.reconcileNotes ?? []),
          `实盘对账确认止损单 #${confirmedSlEvent.matchedOrderId} 成交离场，同一思路须新信号并复核风险预算方可重开`,
        ].slice(-8),
        updatedAt: Math.max(nowSec, confirmedSlEvent.stoppedOutAt),
      };
    }

    const computed = computeOrderPlanLifecycle({
      entryLegs: nextEntryLegs,
      protectiveLegs: nextProtectiveLegs,
      plannedStopLoss: plan.plannedStopLoss,
      plannedTakeProfit: plan.plannedTakeProfit,
      actualPositionQty: actualPosQty,
    });

    if (
      actualPosQty > 1e-8 &&
      (computed.lifecycleState === 'UNPROTECTED' ||
        computed.lifecycleState === 'PROTECTION_FAILED' ||
        computed.lifecycleState === 'PARTIALLY_PROTECTED')
    ) {
      diffs.push({
        category: 'PROTECTION',
        severity: computed.lifecycleState === 'PARTIALLY_PROTECTED' ? 'WARN' : 'CRITICAL',
        symbol: plan.symbol,
        detail:
          computed.lifecycleState === 'PARTIALLY_PROTECTED'
            ? `${plan.symbol} 持仓 ${actualPosQty} 仅覆盖 ${computed.protectionCoveragePct}% 止损保护 (${computed.protectedSlQuantity}/${actualPosQty})。`
            : `${plan.symbol} 实盘持仓 ${actualPosQty} 当前无交易所已验证止损保护 (${computed.lifecycleState})，请立即人工补挂或减仓。`,
        detectedAt: nowSec,
      });
    }

    return {
      ...plan,
      entryLegs: nextEntryLegs,
      protectiveLegs: nextProtectiveLegs,
      filledQuantity: computed.filledQuantity,
      protectedSlQuantity: computed.protectedSlQuantity,
      protectedTpQuantity: computed.protectedTpQuantity,
      protectionCoveragePct: computed.protectionCoveragePct,
      lifecycleState: computed.lifecycleState,
      updatedAt: nowSec,
    };
  });

  // Detect live futures positions that have NO verified exchange SL order at all (including external manual entries)
  for (const pos of params.positions) {
    if (pos.marketType !== 'FUTURES' || Math.abs(pos.quantity) <= 1e-8) continue;
    const posSide = pos.side === 'SHORT' ? 'SHORT' : 'LONG';
    const closeSide = posSide === 'SHORT' ? 'BUY' : 'SELL';
    const matchingSlOrders = params.openOrders.filter(
      (o) =>
        Boolean(o.isConditional) &&
        doesPositionMatchSymbol(o.symbol, pos.symbol) &&
        o.side === closeSide &&
        !(o.orderSubType ?? '').toUpperCase().includes('TAKE_PROFIT')
    );
    const hasFullClose = matchingSlOrders.some((o) => o.closePosition);
    const coveredQty = hasFullClose
      ? Math.abs(pos.quantity)
      : matchingSlOrders.reduce((s, o) => s + Math.max(0, o.quantity), 0);
    const alreadyReported = diffs.some(
      (d) => d.category === 'PROTECTION' && doesPositionMatchSymbol(d.symbol, pos.symbol)
    );
    if (!alreadyReported && coveredQty < Math.abs(pos.quantity) * 0.98) {
      diffs.push({
        category: 'PROTECTION',
        severity: coveredQty <= 1e-8 ? 'CRITICAL' : 'WARN',
        symbol: pos.symbol,
        detail:
          coveredQty <= 1e-8
            ? `实盘合约持仓 ${pos.symbol} (${posSide} ${Math.abs(pos.quantity)}) 缺少交易所已验证止损单（含外部手动开仓）。`
            : `实盘合约持仓 ${pos.symbol} 止损数量 (${coveredQty}) 小于实际持仓 (${Math.abs(pos.quantity)})，存在未覆盖敞口。`,
        detectedAt: nowSec,
      });
    }
  }

  return { updatedPlans, diffs, stoppedOutEvents };
}

/**
 * Classifies whether an order is a conditional/protective or reducing exit order.
 * Conditional protective orders MUST NEVER be included in stale-entry batch cancellations.
 */
export function isConditionalProtectiveOrder(order: {
  isConditional?: boolean;
  reduceOnly?: boolean;
  closePosition?: boolean;
  futuresAction?: string;
  type?: string;
  orderSubType?: string;
  algoId?: string;
  clientAlgoId?: string;
}): boolean {
  if (order.isConditional) return true;
  if (order.reduceOnly) return true;
  if (order.closePosition) return true;
  if (order.futuresAction === 'CLOSE_LONG' || order.futuresAction === 'CLOSE_SHORT') return true;
  if (order.algoId || order.clientAlgoId) return true;
  const subUpper = String(order.orderSubType ?? '').toUpperCase();
  const typeUpper = String(order.type ?? '').toUpperCase();
  const combined = `${typeUpper} ${subUpper}`;
  if (
    combined.includes('STOP') ||
    combined.includes('TAKE_PROFIT') ||
    combined.includes('TRAILING') ||
    combined.includes('CONDITIONAL')
  ) {
    return true;
  }
  return false;
}

/**
 * Selects ONLY non-protective open entry orders whose bound thesis is THESIS_BROKEN.
 * Strictly excludes all conditional/protective/reduce-only orders so "一键撤失效单"
 * can never accidentally strip live stop-loss or take-profit protection.
 */
export function selectCancelableStaleEntryOrders<
  T extends {
    key: string;
    isConditional?: boolean;
    reduceOnly?: boolean;
    closePosition?: boolean;
    futuresAction?: string;
    type?: string;
    orderSubType?: string;
    algoId?: string;
    clientAlgoId?: string;
  },
>(rows: T[], healthReports: Record<string, ProvenanceHealthReport | undefined>): T[] {
  return rows.filter(
    (row) =>
      !isConditionalProtectiveOrder(row) &&
      healthReports[row.key]?.status === 'THESIS_BROKEN'
  );
}

export interface OrderTriggerDistanceResolution {
  referencePrice: number | null;
  referenceSource: 'FUTURES_MARK' | 'EXACT_PERP_TICKER' | 'EXACT_SPOT_TICKER' | 'UNAVAILABLE';
  distPct: number | null;
  displayText: string;
}

/**
 * Builds a verified real-market price map excluding initial `simulated-feed` placeholder quotes
 * (e.g. deterministic 8.506 fallback prices) so trigger distance calculations NEVER treat
 * simulated placeholders as real perpetual or spot prices.
 */
export function buildVerifiedRealPriceMap(
  tickers: Record<string, { price?: number; exchangeSource?: MarketDataSource | string } | undefined>,
  activeOverride?: { symbol: string; price?: number; source?: MarketDataSource | string }
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const [sym, t] of Object.entries(tickers)) {
    if (!t || typeof t.price !== 'number' || !Number.isFinite(t.price) || t.price <= 0) continue;
    if (t.exchangeSource === 'simulated-feed') continue;
    map[sym] = t.price;
  }
  if (
    activeOverride &&
    activeOverride.source !== 'simulated-feed' &&
    typeof activeOverride.price === 'number' &&
    Number.isFinite(activeOverride.price) &&
    activeOverride.price > 0
  ) {
    map[activeOverride.symbol] = activeOverride.price;
  }
  return map;
}

/**
 * Computes trigger-distance percentage using ONLY exact same-instrument REAL market quotes:
 * - Perpetual / FUTURES orders: uses exact perpetual mark price (`futuresMarkPriceMap`)
 *   or exact `:PERP` live ticker (`exactPriceMap['SYM:PERP']`). NEVER falls back to Spot price
 *   and NEVER accepts `simulated-feed` placeholder quotes (such as initial 8.506 defaults).
 * - SPOT orders: uses exact spot live ticker (`exactPriceMap['SYM']`). NEVER reads `:PERP`,
 *   futures mark price, or `simulated-feed` placeholders.
 * - If no exact same-instrument real quote is available, returns `distPct: null` and `displayText: '未知'`.
 */
export function resolveOrderTriggerDistance(params: {
  order: {
    symbol: string;
    marketType?: MarketType;
    stopPrice?: number;
    triggerPrice?: number;
    price: number;
  };
  exactPriceMap: Record<string, number | undefined>;
  exactPriceSourceMap?: Record<string, MarketDataSource | string | undefined>;
  futuresMarkPriceMap?: Record<string, number | undefined>;
}): OrderTriggerDistanceResolution {
  const { order, exactPriceMap, exactPriceSourceMap, futuresMarkPriceMap } = params;
  const triggerPx =
    typeof order.stopPrice === 'number' && Number.isFinite(order.stopPrice) && order.stopPrice > 0
      ? order.stopPrice
      : typeof order.triggerPrice === 'number' &&
          Number.isFinite(order.triggerPrice) &&
          order.triggerPrice > 0
        ? order.triggerPrice
        : order.price;

  if (!Number.isFinite(triggerPx) || triggerPx <= 0) {
    return {
      referencePrice: null,
      referenceSource: 'UNAVAILABLE',
      distPct: null,
      displayText: '未知',
    };
  }

  const isPerpOrder = order.marketType === 'FUTURES' || isPerpetualSymbol(order.symbol);
  let referencePrice: number | null = null;
  let referenceSource: OrderTriggerDistanceResolution['referenceSource'] = 'UNAVAILABLE';

  if (isPerpOrder) {
    const exactPerpKey = isPerpetualSymbol(order.symbol) ? order.symbol : `${order.symbol}:PERP`;
    const markPx = futuresMarkPriceMap?.[exactPerpKey] ?? futuresMarkPriceMap?.[order.symbol];
    if (typeof markPx === 'number' && Number.isFinite(markPx) && markPx > 0) {
      referencePrice = markPx;
      referenceSource = 'FUTURES_MARK';
    } else {
      const perpSource = exactPriceSourceMap?.[exactPerpKey];
      const perpTickerPx =
        perpSource === 'simulated-feed' ? undefined : exactPriceMap[exactPerpKey];
      if (typeof perpTickerPx === 'number' && Number.isFinite(perpTickerPx) && perpTickerPx > 0) {
        referencePrice = perpTickerPx;
        referenceSource = 'EXACT_PERP_TICKER';
      }
    }
  } else if (!isPerpetualSymbol(order.symbol)) {
    const spotSource = exactPriceSourceMap?.[order.symbol];
    const spotTickerPx =
      spotSource === 'simulated-feed' ? undefined : exactPriceMap[order.symbol];
    if (typeof spotTickerPx === 'number' && Number.isFinite(spotTickerPx) && spotTickerPx > 0) {
      referencePrice = spotTickerPx;
      referenceSource = 'EXACT_SPOT_TICKER';
    }
  }

  if (referencePrice === null || !Number.isFinite(referencePrice) || referencePrice <= 0) {
    return {
      referencePrice: null,
      referenceSource: 'UNAVAILABLE',
      distPct: null,
      displayText: '未知',
    };
  }

  const distPct = ((triggerPx - referencePrice) / referencePrice) * 100;
  return {
    referencePrice,
    referenceSource,
    distPct,
    displayText: `${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}%`,
  };
}

/**
 * Builds Round-Trip Review fill inputs strictly from real order / trade / plan / provenance IDs.
 * FORBIDS inferring linkage or "FOLLOW_PLAN" solely from matching symbol + direction + timestamp.
 * Any fill without verified ID linkage is explicitly marked `planId: null`, `ideaOrigin: 'UNKNOWN'`,
 * `executionMethod: 'EXCHANGE_EXTERNAL_FILL'`, `userIntent: 'UNSPECIFIED'`.
 */
export function buildStrictReviewFillsFromSyncedTrades(params: {
  fills: PositionTradeFill[];
  provenanceRecords: TradeStrategyProvenance[];
  orderPlans?: OrderPlanRecord[];
  defaultVenueId: ExchangeId;
}): RawPositionFillInput[] {
  const { fills, provenanceRecords, orderPlans = [], defaultVenueId } = params;

  return fills.map((f) => {
    const tsSec = f.timestamp > 1e12 ? Math.floor(f.timestamp / 1000) : Math.floor(f.timestamp);
    const venueUpper = (f.venueId || defaultVenueId).toUpperCase();
    const instrumentKey = `${venueUpper}:${f.symbol}`;
    const feeKnown = Number.isFinite(f.fee) && f.fee >= 0;
    const realTradeId = f.tradeId || f.id;

    // 1. Strict ID-only provenance lookup (provenanceId / exchangeOrderId / clientOrderId)
    const matchedProv =
      provenanceRecords.find(
        (p) =>
          (Boolean(f.provenanceId) && p.id === f.provenanceId) ||
          (Boolean(f.exchangeOrderId) &&
            Boolean(p.exchangeOrderId) &&
            p.exchangeOrderId === f.exchangeOrderId) ||
          (Boolean(f.clientOrderId) &&
            Boolean(p.clientOrderId) &&
            p.clientOrderId === f.clientOrderId)
      ) ?? null;

    // 2. Strict ID-only orderPlan lookup (planId / leg.exchangeOrderId / leg.clientOrderId)
    const matchedPlan =
      orderPlans.find(
        (plan) =>
          (Boolean(f.planId) && plan.planId === f.planId) ||
          plan.entryLegs.some(
            (leg) =>
              (Boolean(f.exchangeOrderId) &&
                Boolean(leg.exchangeOrderId) &&
                leg.exchangeOrderId === f.exchangeOrderId) ||
              (Boolean(f.clientOrderId) &&
                Boolean(leg.clientOrderId) &&
                leg.clientOrderId === f.clientOrderId)
          )
      ) ?? null;

    // Never fabricate pre-trade plan attribution for post-hoc manual bindings or unlinked fills
    const hasVerifiedSystemLink = Boolean(
      (matchedProv && matchedProv.origin !== 'MANUAL_BIND') || matchedPlan
    );

    const linkedOrderId =
      f.exchangeOrderId ??
      f.clientOrderId ??
      matchedProv?.exchangeOrderId ??
      matchedProv?.clientOrderId ??
      realTradeId;

    if (hasVerifiedSystemLink) {
      const linkedPlanId = matchedPlan?.planId ?? matchedProv?.id ?? null;
      const planCreatedSec = (() => {
        const raw = matchedPlan?.createdAt ?? matchedProv?.createdAt ?? tsSec;
        return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
      })();
      const plannedEntry =
        matchedPlan?.plannedEntryPrice ?? matchedProv?.plannedEntryPrice ?? 0;
      const plannedSl =
        matchedPlan?.plannedStopLoss ?? matchedProv?.plannedStopLoss ?? 0;
      const plannedTp1 =
        matchedPlan?.plannedTp1 ??
        matchedPlan?.plannedTakeProfit ??
        matchedProv?.plannedTp1 ??
        0;
      const direction: 'LONG' | 'SHORT' =
        matchedPlan?.direction ?? matchedProv?.positionSide ?? (f.side === 'SELL' ? 'SHORT' : 'LONG');
      const hasProtection = Boolean(
        matchedPlan
          ? matchedPlan.protectiveLegs.some((l) => l.kind === 'STOP_LOSS' && l.verifiedOnExchange)
          : matchedProv?.hasExchangeStopLoss
      );

      const attr = createFourFactLedgerRecord({
        planId: linkedPlanId,
        planVersion: linkedPlanId ? 1 : null,
        orderId: linkedOrderId,
        tradeIds: [realTradeId],
        instrumentKey,
        direction,
        ideaOrigin: 'SYSTEM_SCENARIO',
        executionMethod: 'SYSTEM_MANUAL_CONFIRM',
        userIntent: 'FOLLOW_PLAN',
        snapshotA:
          plannedEntry > 0
            ? {
                frozenAtSec: planCreatedSec,
                scenarioLabel:
                  matchedProv?.strategyName ||
                  matchedProv?.strategyMode ||
                  matchedPlan?.strategySummary ||
                  '已关联系统计划',
                zoneLow: plannedEntry,
                zoneHigh: plannedEntry,
                referenceEntryPrice: plannedEntry,
                stopLossPrice: plannedSl,
                tp1Price: plannedTp1,
                plannedRr: matchedProv?.plannedRr ?? null,
                version: 1,
              }
            : null,
        snapshotB: {
          confirmedAtSec: planCreatedSec,
          orderType: 'LIMIT',
          submittedPrice: plannedEntry > 0 ? plannedEntry : f.price,
          priceAtDecision: plannedEntry > 0 ? plannedEntry : f.price,
          quantity: f.quantity,
          stopLossPrice: plannedSl > 0 ? plannedSl : null,
          tp1Price: plannedTp1 > 0 ? plannedTp1 : null,
          explicitIntent: 'FOLLOW_PLAN',
        },
        snapshotC: {
          reportedAtSec: tsSec,
          avgFillPrice: f.price,
          filledQuantity: f.quantity,
          feeUsd: feeKnown ? f.fee : null,
          protectionStatus: hasProtection ? 'VERIFIED' : 'UNVERIFIED',
        },
      });

      return {
        tradeId: realTradeId,
        orderId: linkedOrderId,
        instrumentKey,
        symbol: f.symbol,
        side: f.side,
        price: f.price,
        quantity: f.quantity,
        feeUsd: feeKnown ? f.fee : null,
        timestampSec: tsSec,
        attribution: attr,
      };
    }

    // No verified ID linkage: strictly mark as UNKNOWN / EXCHANGE_EXTERNAL_FILL / UNSPECIFIED
    const unlinkedAttr = createFourFactLedgerRecord({
      planId: null,
      planVersion: null,
      orderId: linkedOrderId,
      tradeIds: [realTradeId],
      instrumentKey,
      direction: f.side === 'SELL' ? 'SHORT' : 'LONG',
      ideaOrigin: 'UNKNOWN',
      executionMethod: 'EXCHANGE_EXTERNAL_FILL',
      userIntent: 'UNSPECIFIED',
      snapshotA: null,
      snapshotB: null,
      snapshotC: {
        reportedAtSec: tsSec,
        avgFillPrice: f.price,
        filledQuantity: f.quantity,
        feeUsd: feeKnown ? f.fee : null,
        protectionStatus: 'UNVERIFIED',
      },
    });

    return {
      tradeId: realTradeId,
      orderId: linkedOrderId,
      instrumentKey,
      symbol: f.symbol,
      side: f.side,
      price: f.price,
      quantity: f.quantity,
      feeUsd: feeKnown ? f.fee : null,
      timestampSec: tsSec,
      attribution: unlinkedAttr,
    };
  });
}

