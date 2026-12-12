import { useCallback, useEffect, useRef, useState } from 'react';
import type { SymbolMeta } from '../quant/marketGenerator';
import type {
  ExchangeId,
  ExecutionStatusPayload,
  LiveAccountSnapshot,
  SymbolId,
  SymbolTradeHistoryPayload,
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

export function useLiveVenueAccount({
  executionStatus,
  activeExchange,
  activeSymbol,
  activeTab,
  customSymbols,
}: UseLiveVenueAccountParams) {
  const [liveAccountSnapshot, setLiveAccountSnapshot] = useState<LiveAccountSnapshot | null>(null);
  const [syncingLiveAccount, setSyncingLiveAccount] = useState(false);
  const [liveTransferHistory, setLiveTransferHistory] = useState<WalletTransferRecord[]>([]);
  const [loadingTransferHistory, setLoadingTransferHistory] = useState(false);
  const [livePnlLedger, setLivePnlLedger] = useState<UnifiedPnlLedgerPayload | null>(null);
  const [loadingPnlLedger, setLoadingPnlLedger] = useState(false);
  const [pnlLookbackDays, setPnlLookbackDays] = useState<30 | 90 | 180>(90);
  const [liveTradeHistory, setLiveTradeHistory] = useState<SymbolTradeHistoryPayload | null>(null);
  const [loadingLiveTrades, setLoadingLiveTrades] = useState(false);
  const autoSyncedVenueRef = useRef<string | null>(null);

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
      try {
        const res = await fetch(`/api/venues/${encodeURIComponent(targetVenue)}/account`);
        if (!res.ok) return;
        const data = (await res.json()) as LiveAccountSnapshot;
        setLiveAccountSnapshot(data);
      } catch {
        // Keep previous snapshot on transient network errors
      } finally {
        setSyncingLiveAccount(false);
      }
    },
    [executionStatus, activeExchange]
  );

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
    if (!executionStatus?.venues) return;
    const preferred: ExchangeId | undefined =
      activeExchange !== 'paper' && executionStatus.venues[activeExchange]?.configured
        ? activeExchange
        : VENUE_PRIORITY.find((id) => executionStatus.venues[id]?.configured);
    if (!preferred) return;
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
