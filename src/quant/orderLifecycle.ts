import { doesPositionMatchSymbol } from './provenance.ts';
import type {
  ExecutionMode,
  OrderLifecycleState,
  OrderPlanEntryLeg,
  OrderPlanRecord,
  OrderRecord,
  ProtectiveOrderLeg,
  ReconciliationDiffItem,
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
export function reconcilePlansAgainstExchange(params: {
  plans: OrderPlanRecord[];
  positions: VenuePositionItem[];
  openOrders: VenueOpenOrderItem[];
  nowSec?: number;
}): {
  updatedPlans: OrderPlanRecord[];
  diffs: ReconciliationDiffItem[];
} {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const diffs: ReconciliationDiffItem[] = [];

  const openByExId = new Map<string, VenueOpenOrderItem>();
  const openByClientId = new Map<string, VenueOpenOrderItem>();
  for (const o of params.openOrders) {
    if (o.exchangeOrderId) openByExId.set(o.exchangeOrderId, o);
    if (o.algoId) openByExId.set(o.algoId, o);
    if (o.clientOrderId) openByClientId.set(o.clientOrderId, o);
    if (o.clientAlgoId) openByClientId.set(o.clientAlgoId, o);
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

  return { updatedPlans, diffs };
}
