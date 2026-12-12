import type {
  ExchangeAdapterInfo,
  ExchangeId,
  ExecutionMode,
  ExecutionStatusPayload,
  LiveAccountSnapshot,
  OrderRecord,
  PositionRecord,
  SymbolId,
} from './types';

export type TerminalWorkspaceMode = 'LIVE' | 'PAPER';

/**
 * Filter venue adapters strictly by workspace mode so Live Terminal NEVER shows
 * the simulated Paper engine, and Paper Sandbox NEVER exposes live exchange APIs.
 */
export function filterAdaptersForWorkspace(
  compatibleAdapters: ExchangeAdapterInfo[],
  workspaceMode: TerminalWorkspaceMode
): ExchangeAdapterInfo[] {
  if (workspaceMode === 'PAPER') {
    const paperOnly = compatibleAdapters.filter((a) => a.id === 'paper');
    return paperOnly.length > 0 ? paperOnly : compatibleAdapters.slice(0, 1);
  }
  const liveOnly = compatibleAdapters.filter((a) => a.id !== 'paper');
  return liveOnly;
}

/**
 * Resolve the effective execution venue strictly within the active workspace boundary.
 * - PAPER workspace ALWAYS resolves to 'paper'.
 * - LIVE workspace NEVER resolves to 'paper'; it prioritizes configured live venues.
 */
export function resolveWorkspaceEffectiveVenue(params: {
  compatibleAdapters: ExchangeAdapterInfo[];
  activeExchange: ExchangeId;
  defaultVenue: ExchangeId;
  executionStatus: ExecutionStatusPayload | null;
  workspaceMode: TerminalWorkspaceMode;
}): ExchangeId {
  const { compatibleAdapters, activeExchange, defaultVenue, executionStatus, workspaceMode } =
    params;

  if (workspaceMode === 'PAPER') {
    return 'paper';
  }

  const liveAdapters = compatibleAdapters.filter((a) => a.id !== 'paper');
  if (liveAdapters.length === 0) {
    return defaultVenue !== 'paper' ? defaultVenue : 'binance';
  }

  const isConfigured = (id: ExchangeId) => Boolean(executionStatus?.venues?.[id]?.configured);

  if (
    activeExchange !== 'paper' &&
    liveAdapters.some((a) => a.id === activeExchange) &&
    isConfigured(activeExchange)
  ) {
    return activeExchange;
  }

  const firstConfigured = liveAdapters.find((a) => isConfigured(a.id));
  if (firstConfigured) {
    return firstConfigured.id;
  }

  if (activeExchange !== 'paper' && liveAdapters.some((a) => a.id === activeExchange)) {
    return activeExchange;
  }

  if (defaultVenue !== 'paper' && liveAdapters.some((a) => a.id === defaultVenue)) {
    return defaultVenue;
  }

  return liveAdapters[0].id;
}

/**
 * Resolve account equity strictly by workspace mode so Live Radar/Order risk budgets
 * NEVER accidentally compute against fake $100,000 Paper money.
 */
export function resolveWorkspaceAccountEquityUsd(params: {
  workspaceMode: TerminalWorkspaceMode;
  liveAccountSnapshot: LiveAccountSnapshot | null;
  paperTotalEquityUsdt: number;
}): number {
  const { workspaceMode, liveAccountSnapshot, paperTotalEquityUsdt } = params;
  if (workspaceMode === 'PAPER') {
    return Math.max(0, paperTotalEquityUsdt);
  }
  if (!liveAccountSnapshot?.ok) {
    return 0;
  }
  const reportedTotal =
    typeof liveAccountSnapshot.totalEquityUsd === 'number' &&
    Number.isFinite(liveAccountSnapshot.totalEquityUsd) &&
    liveAccountSnapshot.totalEquityUsd > 0
      ? liveAccountSnapshot.totalEquityUsd
      : 0;
  const spotCash =
    typeof liveAccountSnapshot.availableCashUsd === 'number' &&
    Number.isFinite(liveAccountSnapshot.availableCashUsd)
      ? Math.max(0, liveAccountSnapshot.availableCashUsd)
      : 0;
  const futuresWallet =
    typeof liveAccountSnapshot.futuresWalletBalanceUsd === 'number' &&
    Number.isFinite(liveAccountSnapshot.futuresWalletBalanceUsd) &&
    liveAccountSnapshot.futuresWalletBalanceUsd > 0
      ? liveAccountSnapshot.futuresWalletBalanceUsd
      : typeof liveAccountSnapshot.futuresAvailableUsd === 'number' &&
          Number.isFinite(liveAccountSnapshot.futuresAvailableUsd)
        ? Math.max(0, liveAccountSnapshot.futuresAvailableUsd)
        : 0;
  const earn =
    typeof liveAccountSnapshot.earnUsd === 'number' &&
    Number.isFinite(liveAccountSnapshot.earnUsd)
      ? Math.max(0, liveAccountSnapshot.earnUsd)
      : 0;
  const spotHoldingsUsd = (liveAccountSnapshot.balances ?? []).reduce((sum, b) => {
    if (b.isEarn) return sum;
    return (
      sum +
      (typeof b.usdValue === 'number' && Number.isFinite(b.usdValue) ? Math.max(0, b.usdValue) : 0)
    );
  }, 0);
  // Guarantee Portfolio Margin (PAPI) / Futures wallet equity is NEVER dropped from the risk denominator
  const walletFloor = Math.max(spotCash, spotHoldingsUsd) + futuresWallet + earn;
  return Math.max(reportedTotal, walletFloor);
}

/**
 * Hard safety invariant preventing cross-contamination between LIVE and PAPER execution.
 */
export function validateWorkspaceOrderBoundary(params: {
  workspaceMode: TerminalWorkspaceMode;
  executionMode: ExecutionMode;
  venueId: ExchangeId;
}): { ok: boolean; reason?: string } {
  const { workspaceMode, executionMode, venueId } = params;
  if (workspaceMode === 'PAPER') {
    if (executionMode !== 'PAPER' || venueId !== 'paper') {
      return {
        ok: false,
        reason: '模拟演练沙盒与实盘严格隔离，仅允许本地模拟撮合，不会触碰任何真实交易所 API。',
      };
    }
    return { ok: true };
  }

  if (executionMode !== 'LIVE' || venueId === 'paper') {
    return {
      ok: false,
      reason: '实盘盯盘终端禁止路由至模拟通道；如需模拟演练，请前往「策略与回测 → 模拟盘演练」。',
    };
  }
  return { ok: true };
}

/**
 * Partition unified orders strictly by workspace mode so seeded/local paper orders
 * do not clutter the Live Blotter, and Live API orders do not appear inside Paper Sandbox.
 */
export function filterOrdersForWorkspace(
  orders: OrderRecord[],
  workspaceMode: TerminalWorkspaceMode
): OrderRecord[] {
  if (workspaceMode === 'LIVE') {
    return orders.filter(
      (o) => o.executionChannel === 'LIVE_API' || o.executionChannel === 'TESTNET_API'
    );
  }
  return orders.filter(
    (o) => o.executionChannel !== 'LIVE_API' && o.executionChannel !== 'TESTNET_API'
  );
}

/**
 * Determine whether a symbol has an active holding strictly within the current workspace.
 */
export function buildWorkspaceHeldSymbolSet(params: {
  workspaceMode: TerminalWorkspaceMode;
  liveHoldingSymbols: SymbolId[];
  paperPositions: PositionRecord[];
}): Set<string> {
  const set = new Set<string>();
  if (params.workspaceMode === 'LIVE') {
    for (const sym of params.liveHoldingSymbols) {
      set.add(sym.toUpperCase());
    }
    return set;
  }
  for (const p of params.paperPositions) {
    if (p.quantity > 0) {
      set.add(p.symbol.toUpperCase());
    }
  }
  return set;
}

/**
 * Clean reset payload for the Paper Sandbox wallet ($80,000 spot + $20,000 futures = $100,000),
 * preserving Live API orders, strategy configs, risk rules, and active chart symbol.
 */
export function buildPaperSandboxResetPatch(
  existingOrders: OrderRecord[],
  spotCashUsdt = 80000,
  futuresCashUsdt = 20000
): {
  cashUsdt: number;
  futuresCashUsdt: number;
  dailyStartEquityUsdt: number;
  positions: PositionRecord[];
  orders: OrderRecord[];
  transferHistory: [];
  circuitBreakerTripped: boolean;
} {
  const safeSpot = Math.max(0, spotCashUsdt);
  const safeFutures = Math.max(0, futuresCashUsdt);
  const preservedLiveOrders = existingOrders.filter(
    (o) => o.executionChannel === 'LIVE_API' || o.executionChannel === 'TESTNET_API'
  );
  return {
    cashUsdt: safeSpot,
    futuresCashUsdt: safeFutures,
    dailyStartEquityUsdt: safeSpot + safeFutures,
    positions: [],
    orders: preservedLiveOrders,
    transferHistory: [],
    circuitBreakerTripped: false,
  };
}
