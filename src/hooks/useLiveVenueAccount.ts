import { useCallback, useEffect, useRef, useState } from 'react';
import type { SymbolMeta } from '../quant/marketGenerator';
import type {
  ExchangeId,
  ExecutionStatusPayload,
  LiveAccountSnapshot,
  OrderPlanRecord,
  SymbolId,
  SymbolTradeHistoryPayload,
  SyncHealthState,
  UnifiedPnlLedgerPayload,
  WalletTransferRecord,
} from '../quant/types';

interface UseLiveVenueAccountParams {
  executionStatus: ExecutionStatusPayload | null;
  activeExchange: ExchangeId;
  activeSymbol: SymbolId;
  activeTab: string;
  customSymbols: SymbolMeta[];
}

const VENUE_PRIORITY: ExchangeId[] = [
  'binance',
  'okx',
  'bybit',
  'alpaca',
  'ibkr',
  'futu',
  'qmt',
  'ctp',
];

const STALE_THRESHOLD_SEC = 60;

export function useLiveVenueAccount({
  executionStatus,
  activeExchange,
  activeSymbol,
  activeTab,
  customSymbols,
}: UseLiveVenueAccountParams) {
  const [liveAccountSnapshot, setLiveAccountSnapshot] = useState<LiveAccountSnapshot | null>(null);
  const [syncingLiveAccount, setSyncingLiveAccount] = useState(false);
  const [syncState, setSyncState] = useState<SyncHealthState>('LOADING');
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [lastSyncLatencyMs, setLastSyncLatencyMs] = useState<number | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [orderPlans, setOrderPlans] = useState<OrderPlanRecord[]>([]);
  const [liveTransferHistory, setLiveTransferHistory] = useState<WalletTransferRecord[]>([]);
  const [loadingTransferHistory, setLoadingTransferHistory] = useState(false);
  const [livePnlLedger, setLivePnlLedger] = useState<UnifiedPnlLedgerPayload | null>(null);
  const [loadingPnlLedger, setLoadingPnlLedger] = useState(false);
  const [pnlLookbackDays, setPnlLookbackDays] = useState<30 | 90 | 180>(90);
  const [liveTradeHistory, setLiveTradeHistory] = useState<SymbolTradeHistoryPayload | null>(null);
  const [loadingLiveTrades, setLoadingLiveTrades] = useState(false);
  const autoSyncedVenueRef = useRef<string | null>(null);
  const hasGoodSnapshotRef = useRef(false);

  const refreshOrderPlans = useCallback(async () => {
    try {
      const res = await fetch('/api/orders/plans');
      if (!res.ok) return;
      const payload = (await res.json()) as { ok?: boolean; plans?: OrderPlanRecord[] };
      if (payload.ok && Array.isArray(payload.plans)) {
        setOrderPlans(payload.plans);
      }
    } catch {
      // Preserve last loaded order plans on transient error
    }
  }, []);

  const syncLiveAccount = useCallback(
    async (explicitVenueId?: ExchangeId) => {
      const configuredVenues = executionStatus?.venues;
      let targetVenue: ExchangeId | null = explicitVenueId ?? null;
      if (!targetVenue && configuredVenues) {
        if (activeExchange !== 'paper' && configuredVenues[activeExchange]?.configured) {
          targetVenue = activeExchange;
        } else {
          targetVenue = VENUE_PRIORITY.find((id) => configuredVenues[id]?.configured) ?? null;
        }
      }
      if (!targetVenue || targetVenue === 'paper') return;

      setSyncingLiveAccount(true);
      if (!hasGoodSnapshotRef.current) {
        setSyncState('LOADING');
      }
      const started = Date.now();
      try {
        const res = await fetch(`/api/venues/${encodeURIComponent(targetVenue)}/account`);
        const latency = Date.now() - started;
        if (!res.ok) {
          setSyncError(`同步接口返回 HTTP ${res.status}，已保留上次确认的持仓与挂单快照。`);
          setSyncState(hasGoodSnapshotRef.current ? 'STALE' : 'SYNC_ERROR');
          return;
        }
        const data = (await res.json()) as LiveAccountSnapshot;
        if (!data.ok) {
          // CRITICAL: NEVER overwrite a good live positions/orders snapshot with empty arrays on API failure!
          setSyncError(data.message || '交易所同步异常，已保留上次确认的持仓快照。');
          setSyncState(hasGoodSnapshotRef.current ? 'STALE' : 'SYNC_ERROR');
          setLiveAccountSnapshot((prev) => {
            if (prev && prev.ok) {
              return {
                ...prev,
                syncState: 'STALE',
                message: `同步降级（保留上次数据）：${data.message}`,
              };
            }
            return { ...data, syncState: 'SYNC_ERROR' };
          });
          return;
        }

        hasGoodSnapshotRef.current = true;
        const resolvedState: SyncHealthState =
          data.syncState ??
          ((data.positions?.length ?? 0) === 0 && (data.openOrders?.length ?? 0) === 0
            ? 'EMPTY_CONFIRMED'
            : 'SYNCED');
        setLiveAccountSnapshot({
          ...data,
          syncState: resolvedState,
          latencyMs: data.latencyMs ?? latency,
        });
        setSyncState(resolvedState);
        setLastSyncedAt(data.timestamp || Math.floor(Date.now() / 1000));
        setLastSyncLatencyMs(data.latencyMs ?? latency);
        setSyncError(null);
        void refreshOrderPlans();
      } catch {
        // Keep previous snapshot intact on transient network errors
        setSyncError('网络请求异常，已保留上次确认的持仓与挂单快照。');
        setSyncState(hasGoodSnapshotRef.current ? 'STALE' : 'SYNC_ERROR');
      } finally {
        setSyncingLiveAccount(false);
      }
    },
    [executionStatus, activeExchange, refreshOrderPlans]
  );

  // Mark snapshot STALE if no fresh sync arrives within STALE_THRESHOLD_SEC
  useEffect(() => {
    if (!lastSyncedAt) return;
    const timer = window.setInterval(() => {
      const age = Math.floor(Date.now() / 1000) - lastSyncedAt;
      if (age > STALE_THRESHOLD_SEC && (syncState === 'SYNCED' || syncState === 'EMPTY_CONFIRMED')) {
        setSyncState('STALE');
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [lastSyncedAt, syncState]);

  const fetchLiveTradesForSymbol = useCallback(async (venueId: ExchangeId, symbol: SymbolId) => {
    if (!venueId || venueId === 'paper') {
      setLiveTradeHistory(null);
      return;
    }
    setLoadingLiveTrades(true);
    try {
      const res = await fetch(
        `/api/venues/${encodeURIComponent(venueId)}/trades?symbol=${encodeURIComponent(symbol)}&limit=250`
      );
      if (!res.ok) return;
      const payload = (await res.json()) as SymbolTradeHistoryPayload;
      setLiveTradeHistory(payload);
    } catch {
      // Preserve previous state on transient network failure
    } finally {
      setLoadingLiveTrades(false);
    }
  }, []);

  const fetchLiveTransferHistory = useCallback(
    async (explicitVenueId?: ExchangeId) => {
      const targetVenue =
        explicitVenueId ??
        liveAccountSnapshot?.venueId ??
        (activeExchange !== 'paper' ? activeExchange : 'binance');
      if (!targetVenue || targetVenue === 'paper') return;
      setLoadingTransferHistory(true);
      try {
        const res = await fetch(`/api/venues/${encodeURIComponent(targetVenue)}/transfers?limit=30`);
        if (!res.ok) return;
        const payload = (await res.json()) as { ok?: boolean; records?: WalletTransferRecord[] };
        if (payload?.ok && Array.isArray(payload.records)) {
          setLiveTransferHistory(payload.records);
        }
      } catch {
        // Keep previous history on transient errors
      } finally {
        setLoadingTransferHistory(false);
      }
    },
    [liveAccountSnapshot?.venueId, activeExchange]
  );

  const fetchLivePnlLedger = useCallback(
    async (venueId?: ExchangeId, days?: 30 | 90 | 180, forceRefresh = false) => {
      const targetVenue = venueId ?? liveAccountSnapshot?.venueId ?? activeExchange;
      if (targetVenue === 'paper') return;
      const targetDays = days ?? pnlLookbackDays;
      setLoadingPnlLedger(true);
      try {
        const extraSymbols = customSymbols
          .filter((s) => s.assetClass === 'CRYPTO' || Boolean(s.binancePair))
          .map((s) => s.symbol)
          .slice(0, 12);
        const params = new URLSearchParams({ days: String(targetDays) });
        if (extraSymbols.length > 0) params.set('symbols', extraSymbols.join(','));
        if (forceRefresh) params.set('refresh', '1');
        const res = await fetch(
          `/api/venues/${encodeURIComponent(targetVenue)}/pnl-ledger?${params.toString()}`
        );
        if (!res.ok) return;
        const payload = (await res.json()) as UnifiedPnlLedgerPayload;
        if (payload && typeof payload.ok === 'boolean') {
          setLivePnlLedger(payload);
        }
      } catch {
        // Keep previous ledger on transient network errors
      } finally {
        setLoadingPnlLedger(false);
      }
    },
    [liveAccountSnapshot?.venueId, activeExchange, pnlLookbackDays, customSymbols]
  );

  // Auto-sync first configured venue once executionStatus loads
  useEffect(() => {
    void refreshOrderPlans();
  }, [refreshOrderPlans]);

  useEffect(() => {
    if (!executionStatus?.venues) return;
    const preferred: ExchangeId | undefined =
      activeExchange !== 'paper' && executionStatus.venues[activeExchange]?.configured
        ? activeExchange
        : VENUE_PRIORITY.find((id) => executionStatus.venues[id]?.configured);
    if (!preferred) {
      setSyncState('EMPTY_CONFIRMED');
      return;
    }
    if (autoSyncedVenueRef.current === preferred) return;
    autoSyncedVenueRef.current = preferred;
    void syncLiveAccount(preferred);
  }, [executionStatus, activeExchange, syncLiveAccount]);

  // Sync per-symbol trade fills whenever live account or active symbol changes
  useEffect(() => {
    if (!liveAccountSnapshot?.ok) {
      setLiveTradeHistory(null);
      return;
    }
    void fetchLiveTradesForSymbol(liveAccountSnapshot.venueId, activeSymbol);
  }, [
    liveAccountSnapshot?.ok,
    liveAccountSnapshot?.venueId,
    liveAccountSnapshot?.timestamp,
    activeSymbol,
    fetchLiveTradesForSymbol,
  ]);

  // Sync transfer history and unified PnL ledger when visiting account tab
  useEffect(() => {
    if (activeTab !== 'account' || !liveAccountSnapshot?.ok) return;
    void fetchLiveTransferHistory(liveAccountSnapshot.venueId);
    void fetchLivePnlLedger(liveAccountSnapshot.venueId, pnlLookbackDays, false);
  }, [
    activeTab,
    liveAccountSnapshot?.ok,
    liveAccountSnapshot?.venueId,
    pnlLookbackDays,
    fetchLiveTransferHistory,
    fetchLivePnlLedger,
  ]);

  // Silent periodic 20s live account balance & positions sync when tab is visible
  useEffect(() => {
    if (!liveAccountSnapshot?.ok) return;
    const venueId = liveAccountSnapshot.venueId;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void syncLiveAccount(venueId);
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [liveAccountSnapshot?.ok, liveAccountSnapshot?.venueId, syncLiveAccount]);

  return {
    liveAccountSnapshot,
    setLiveAccountSnapshot,
    syncingLiveAccount,
    syncState,
    lastSyncedAt,
    lastSyncLatencyMs,
    syncError,
    orderPlans,
    refreshOrderPlans,
    liveTransferHistory,
    setLiveTransferHistory,
    loadingTransferHistory,
    livePnlLedger,
    loadingPnlLedger,
    pnlLookbackDays,
    setPnlLookbackDays,
    liveTradeHistory,
    loadingLiveTrades,
    syncLiveAccount,
    fetchLiveTradesForSymbol,
    fetchLiveTransferHistory,
    fetchLivePnlLedger,
  };
}
