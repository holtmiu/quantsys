import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  FlaskConical,
  Layers,
  Plug,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { MarketTerminalView } from './components/MarketTerminalView';
import { AccountAssetsView } from './components/AccountAssetsView';
import { StrategyBacktestView, type StrategyLabSubTab } from './components/StrategyBacktestView';
import { PaperSandboxHeader } from './components/PaperSandboxHeader';
import { ExchangeGatewayView } from './components/ExchangeGatewayView';
import { RiskControlView } from './components/RiskControlView';
import { ArchitectureView } from './components/ArchitectureView';
import {
  GlobalAgentCopilotDrawer,
  type AgentSeedPromptRequest,
} from './components/GlobalAgentCopilotDrawer';
import { motion } from 'motion/react';
import { ThemeSwitcher } from './components/ui/theme-switcher';
import {
  SPRING_TACTILE,
  SlidingTabUnderline,
  WorkbenchViewTransition,
} from './components/ui/motion-primitives';
import { useLiveVenueAccount } from './hooks/useLiveVenueAccount';
import { runMaTrendBacktest } from './quant/backtest';
import { applyPaperWalletTransfer } from './quant/walletTransfer';
import {
  DEFAULT_CHART_INDICATORS,
  evaluateStrategyStudyAlert,
} from './quant/chartRegion';
import {
  applyLivePriceToOwnedSeries,
  buildSeriesCacheKey,
  isLiveMarketDataSource,
  prioritizeActiveSymbol,
  resolveSeriesTransition,
  sanitizeCandlesForChart,
  selectActiveOwnedCandles,
  shouldAcceptTickerUpdate,
  shouldCommitAsyncResponse,
  type CachedSeriesEntry,
  type OwnedCandleSeries,
} from './quant/chartSeriesGuard';
import {
  computePositionCostBasis,
} from './quant/positionCost';
import {
  DEFAULT_KLINE_LIMIT_BY_TIMEFRAME,
  SYMBOLS,
  TIMEFRAME_BARS_PER_YEAR,
  generateDeterministicCandles,
  getSymbolMeta,
  isPerpetualSymbol,
  registerSymbolMeta,
  registerSymbolMetas,
  type SymbolMeta,
} from './quant/marketGenerator';
import { validateOrderRisk } from './quant/risk';
import { shouldPaperLimitOrderFill } from './quant/tpSl';
import { buildVenueCatalog, mapToNativeSymbol, normalizeVenueOrder } from './quant/venues';
import {
  anchorEventsToCandles,
  mapSymbolToSeekingAlphaTicker,
  scoreBaselineSentiment,
  summarizeChartSentiment,
} from './quant/sentiment';
import {
  loadTradingState,
  saveTradingState,
  type PersistedTradingState,
} from './state/tradingStore';
import {
  bindPresetToSlot,
  loadStrategyDeploymentStore,
  resolveDeployedStrategyForScan,
  saveStrategyDeploymentStore,
  upsertPresetAndBindSlot,
  type StrategyDeploymentStore,
} from './quant/strategies/deploymentStore';
import { getActiveStrategyBenchmark } from './quant/strategies/benchmark';
import { getDefaultConfigForMode, getStrategyPlugin } from './quant/strategies/registry';
import { buildSymbolQuantTelemetry } from './quant/quantTelemetry';
import {
  computeAccountTotalLeveragePreview,
  detectExchangeProtectionForPosition,
} from './quant/provenance';
import type {
  AgentUiDirective,
  AmbientTicketDraft,
  AmbientWorkspaceContext,
} from './quant/agentKit/types';
import { buildPaperSandboxResetPatch } from './quant/workspaceIsolation';
import type {
  AnchoredSentimentEvent,
  Candle,
  ChartAiModelPreset,
  ChartIndicatorId,
  ExchangeAdapterInfo,
  ExchangeId,
  ExecutionMode,
  ExecutionStatusPayload,
  MarketDataSource,
  MarketSearchHit,
  MarketTicker,
  MaStrategyConfig,
  OrderExecuteResponse,
  OrderRecord,
  OrderRequest,
  PositionRecord,
  RadarSignalItem,
  RiskAuditEvent,
  RiskConfig,
  SentimentAiAnalysis,
  SentimentEvent,
  SentimentProviderId,
  SentimentProviderInfo,
  StrategyMode,
  StrategyStudyAlert,
  SymbolId,
  TradeStrategyProvenance,
  UnifiedSentimentFeedPayload,
  WalletTransferDirection,
  WalletTransferRecord,
  WalletTransferResponse,
} from './quant/types';

const SA_CUSTOM_NOTES_STORAGE_KEY = 'quantdesk_sa_custom_events_v1';
const SENTIMENT_PROVIDERS_STORAGE_KEY = 'quantdesk_enabled_sentiment_providers_v1';
const CUSTOM_SYMBOLS_STORAGE_KEY = 'quantdesk_custom_symbols_v1';
const CHART_INDICATORS_STORAGE_KEY = 'quantdesk_chart_indicators_v4';
const AI_MODEL_PRESET_STORAGE_KEY = 'quantdesk_ai_model_preset_v1';
const STUDY_ALERTS_STORAGE_KEY = 'quantdesk_study_alerts_v1';
const MANUAL_COST_STORAGE_KEY = 'quantdesk_manual_cost_basis_v1';

export function normalizeCostBasisKey(symbolOrAsset: string): string {
  const upper = symbolOrAsset.trim().toUpperCase();
  if (upper.includes('/')) {
    const base = upper.split('/')[0] ?? upper;
    return base.startsWith('LD') && base.length > 2 ? base.slice(2) : base;
  }
  if (!upper.includes('.') && upper.startsWith('LD') && upper.length > 2) {
    return upper.slice(2);
  }
  return upper;
}

function loadManualCostOverrides(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(MANUAL_COST_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) {
        clean[normalizeCostBasisKey(k)] = n;
      }
    }
    return clean;
  } catch {
    return {};
  }
}
const DEFAULT_ENABLED_SENTIMENT_PROVIDERS: SentimentProviderId[] = [
  'seeking_alpha_rss',
  'finnhub',
  'alpha_vantage',
  'cryptopanic',
  'newsapi',
  'benzinga',
  'custom_rss',
];

function loadCustomSaEvents(): SentimentEvent[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SA_CUSTOM_NOTES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SentimentEvent[]) : [];
  } catch {
    return [];
  }
}

function loadEnabledSentimentProviders(): SentimentProviderId[] {
  if (typeof window === 'undefined') return DEFAULT_ENABLED_SENTIMENT_PROVIDERS;
  try {
    const raw = window.localStorage.getItem(SENTIMENT_PROVIDERS_STORAGE_KEY);
    if (!raw) return DEFAULT_ENABLED_SENTIMENT_PROVIDERS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? (parsed as SentimentProviderId[])
      : DEFAULT_ENABLED_SENTIMENT_PROVIDERS;
  } catch {
    return DEFAULT_ENABLED_SENTIMENT_PROVIDERS;
  }
}

function loadCustomSymbols(): SymbolMeta[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_SYMBOLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (item): item is SymbolMeta =>
        Boolean(item) && typeof item.symbol === 'string' && typeof item.name === 'string'
    );
    registerSymbolMetas(valid);
    return valid;
  } catch {
    return [];
  }
}

function loadActiveIndicators(): ChartIndicatorId[] {
  if (typeof window === 'undefined') return DEFAULT_CHART_INDICATORS;
  try {
    const raw = window.localStorage.getItem(CHART_INDICATORS_STORAGE_KEY);
    if (!raw) return DEFAULT_CHART_INDICATORS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ChartIndicatorId[]) : DEFAULT_CHART_INDICATORS;
  } catch {
    return DEFAULT_CHART_INDICATORS;
  }
}

function loadAiModelPreset(): ChartAiModelPreset {
  if (typeof window === 'undefined') return 'gemini-4-hydrogen-fast';
  try {
    const raw = window.localStorage.getItem(AI_MODEL_PRESET_STORAGE_KEY);
    if (
      raw === 'gemini-3.5-flash-lite' ||
      raw === 'gemini-4-hydrogen-fast' ||
      raw === 'gemini-4-hydrogen-deep'
    ) {
      return raw;
    }
    return 'gemini-4-hydrogen-fast';
  } catch {
    return 'gemini-4-hydrogen-fast';
  }
}

function loadStudyAlerts(): StrategyStudyAlert[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STUDY_ALERTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StrategyStudyAlert[]).slice(0, 30) : [];
  } catch {
    return [];
  }
}

type WorkspaceTab = 'terminal' | 'account' | 'strategy' | 'exchanges' | 'risk' | 'architecture';

const FALLBACK_ADAPTERS: ExchangeAdapterInfo[] = buildVenueCatalog();

function buildInitialTickers(catalog: SymbolMeta[]): Record<SymbolId, MarketTicker> {
  const result = {} as Record<SymbolId, MarketTicker>;
  for (const s of catalog) {
    const sample = generateDeterministicCandles(s.symbol, '1h', 48);
    const last = sample[sample.length - 1];
    const prev24 = sample[Math.max(0, sample.length - 24)];
    const high24 = Math.max(...sample.slice(-24).map((c) => c.high));
    const low24 = Math.min(...sample.slice(-24).map((c) => c.low));
    const changePct = prev24.close > 0 ? ((last.close - prev24.close) / prev24.close) * 100 : 0;
    result[s.symbol] = {
      symbol: s.symbol,
      name: s.name,
      assetClass: s.assetClass,
      currency: s.currency,
      price: last.close,
      change24hPct: changePct,
      high24h: high24,
      low24h: low24,
      volume24hQuote: last.volume * last.close * 24,
      exchangeSource: 'simulated-feed',
    };
  }
  return result;
}

const NAV_ITEMS: { id: WorkspaceTab; label: string; icon: typeof Activity }[] = [
  { id: 'terminal', label: '实时盯盘', icon: Activity },
  { id: 'account', label: '账户资产', icon: Wallet },
  { id: 'strategy', label: '策略与回测', icon: FlaskConical },
  { id: 'exchanges', label: '接入网关', icon: Plug },
  { id: 'risk', label: '风控中心', icon: ShieldAlert },
  { id: 'architecture', label: '分层架构', icon: Layers },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('terminal');
  const [customSymbols, setCustomSymbols] = useState<SymbolMeta[]>(() => loadCustomSymbols());
  const catalogSymbols = useMemo(() => {
    const seen = new Set<SymbolId>();
    const merged: SymbolMeta[] = [];
    for (const s of [...SYMBOLS, ...customSymbols]) {
      if (!seen.has(s.symbol)) {
        seen.add(s.symbol);
        merged.push(s);
      }
    }
    return merged;
  }, [customSymbols]);

  const [state, setState] = useState<PersistedTradingState>(() => loadTradingState());
  const [provenanceRecords, setProvenanceRecords] = useState<TradeStrategyProvenance[]>(() => {
    try {
      const raw = localStorage.getItem('quantdesk_trade_provenance_v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as TradeStrategyProvenance[]) : [];
    } catch {
      return [];
    }
  });
  const [adapters, setAdapters] = useState<ExchangeAdapterInfo[]>(FALLBACK_ADAPTERS);
  const [executionStatus, setExecutionStatus] = useState<ExecutionStatusPayload | null>(null);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('LIVE');
  const [strategySubTab, setStrategySubTab] = useState<StrategyLabSubTab>('ma-backtest');

  // Hydrate Trade Provenance Ledger from /api/ledger on startup
  useEffect(() => {
    let active = true;
    void fetch('/api/ledger')
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: { ok?: boolean; records?: TradeStrategyProvenance[] } | null) => {
        if (!active || !payload?.ok || !Array.isArray(payload.records)) return;
        setProvenanceRecords(payload.records);
        try {
          localStorage.setItem('quantdesk_trade_provenance_v1', JSON.stringify(payload.records));
        } catch {
          // Ignore storage quota errors
        }
      })
      .catch(() => {
        // Keep local cache
      });
    return () => {
      active = false;
    };
  }, []);

  const handleUpsertProvenance = useCallback(async (record: TradeStrategyProvenance) => {
    setProvenanceRecords((prev) => {
      const next = [record, ...prev.filter((r) => r.id !== record.id)].slice(0, 500);
      try {
        localStorage.setItem('quantdesk_trade_provenance_v1', JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
    try {
      const res = await fetch('/api/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; record?: TradeStrategyProvenance };
        if (data.ok && data.record) {
          setProvenanceRecords((prev) => {
            const next = [data.record!, ...prev.filter((r) => r.id !== data.record!.id)].slice(0, 500);
            try {
              localStorage.setItem('quantdesk_trade_provenance_v1', JSON.stringify(next));
            } catch {
              // Ignore
            }
            return next;
          });
        }
      }
    } catch {
      // Retain optimistic record in state/localStorage
    }
  }, []);

  const handleUpdateProvenance = useCallback(
    async (id: string, patch: Partial<TradeStrategyProvenance>) => {
      setProvenanceRecords((prev) => {
        const next = prev.map((r) =>
          r.id === id ? { ...r, ...patch, updatedAt: Math.floor(Date.now() / 1000) } : r
        );
        try {
          localStorage.setItem('quantdesk_trade_provenance_v1', JSON.stringify(next));
        } catch {
          // Ignore
        }
        return next;
      });
      try {
        await fetch(`/api/ledger/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
      } catch {
        // Non-blocking
      }
    },
    []
  );
  const {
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
    syncState,
    lastSyncedAt,
    lastSyncLatencyMs,
    syncError,
    orderPlans,
    refreshOrderPlans,
    syncLiveAccount,
    fetchLiveTradesForSymbol,
    fetchLiveTransferHistory,
    fetchLivePnlLedger,
  } = useLiveVenueAccount({
    executionStatus,
    activeExchange: state.activeExchange,
    activeSymbol: state.activeSymbol,
    activeTab,
    customSymbols,
  });

  // Authoritatively reconcile local LIVE OPEN orders whenever the exchange account snapshot syncs openOrders.
  // Eliminates stale/ghost OPEN orders that were already filled or canceled directly on the exchange
  // (which previously inflated projected futures leverage e.g. 7.18x and blocked new orders),
  // and surfaces any live orders placed outside QuantDesk (e.g. Binance mobile app).
  useEffect(() => {
    if (!liveAccountSnapshot?.ok || !liveAccountSnapshot.openOrdersSynced) return;
    const venueId = liveAccountSnapshot.venueId;
    const remoteOrders = liveAccountSnapshot.openOrders ?? [];
    const remoteByExId = new Set(
      remoteOrders.map((o) => o.exchangeOrderId).filter((id) => Boolean(id))
    );
    const remoteByClientId = new Set(
      remoteOrders.map((o) => o.clientOrderId).filter((id): id is string => Boolean(id))
    );
    const nowSec = Math.floor(Date.now() / 1000);

    setState((prev) => {
      let changed = false;
      const existingExIds = new Set<string>();
      const existingClientIds = new Set<string>();

      const reconciled = prev.orders.map((ord) => {
        if (ord.exchangeOrderId) existingExIds.add(ord.exchangeOrderId);
        if (ord.clientOrderId) existingClientIds.add(ord.clientOrderId);

        const isLiveOnVenue =
          ord.status === 'OPEN' &&
          ord.executionMode === 'LIVE' &&
          ord.exchange === venueId &&
          ord.executionChannel !== 'PAPER_SIM';
        if (!isLiveOnVenue) return ord;

        const matchesRemote =
          (ord.exchangeOrderId ? remoteByExId.has(ord.exchangeOrderId) : false) ||
          (ord.clientOrderId ? remoteByClientId.has(ord.clientOrderId) : false);
        if (matchesRemote) return ord;

        // 12s grace window for brand-new orders just placed before the snapshot settled
        if (nowSec - ord.timestamp < 12) return ord;

        changed = true;
        return {
          ...ord,
          status: 'CANCELED' as const,
          venueMessage: '交易所已无此挂单（已成交或已撤单，已自动同步清理）',
        };
      });

      const imported: OrderRecord[] = [];
      for (const ro of remoteOrders) {
        if (
          (ro.exchangeOrderId && existingExIds.has(ro.exchangeOrderId)) ||
          (ro.clientOrderId && existingClientIds.has(ro.clientOrderId))
        ) {
          continue;
        }
        changed = true;
        imported.push({
          id: `EXT-${ro.exchangeOrderId || `${ro.nativeSymbol}-${ro.timestamp}`}`,
          symbol: ro.symbol,
          exchange: venueId,
          side: ro.side,
          type: ro.type,
          quantity: ro.quantity,
          price: ro.price,
          marketType: ro.marketType,
          futuresAction: ro.futuresAction,
          reduceOnly: ro.reduceOnly,
          source: 'MANUAL',
          executionMode: 'LIVE',
          executionChannel: liveAccountSnapshot.environment === 'MAINNET' ? 'LIVE_API' : 'TESTNET_API',
          exchangeOrderId: ro.exchangeOrderId,
          clientOrderId: ro.clientOrderId,
          nativeSymbol: ro.nativeSymbol,
          timestamp: ro.timestamp,
          notionalUsdt: ro.notionalUsdt,
          feeUsdt: 0,
          status: 'OPEN',
          venueMessage: '已从交易所实盘同步的在途挂单',
        });
      }

      if (!changed) return prev;
      return {
        ...prev,
        orders: [...imported, ...reconciled].slice(0, 60),
      };
    });
  }, [liveAccountSnapshot]);

  const [accountPresetDirection, setAccountPresetDirection] = useState<WalletTransferDirection | null>(
    null
  );
  const [accountInitialSection, setAccountInitialSection] = useState<'pnl' | 'wallet' | 'settings'>(
    'pnl'
  );
  const [backtestKlineLimit, setBacktestKlineLimit] = useState<number | null>(null);
  const [manualCostOverrides, setManualCostOverrides] = useState<Record<string, number>>(() =>
    loadManualCostOverrides()
  );
  const [liveTpSlOverrides, setLiveTpSlOverrides] = useState<
    Record<string, { takeProfitPrice?: number; stopLossPrice?: number }>
  >(() => {
    try {
      const raw = localStorage.getItem('quantdesk_live_tpsl_v1');
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<
        string,
        { takeProfitPrice?: number; stopLossPrice?: number }
      >;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });
  const [tickers, setTickers] = useState<Record<SymbolId, MarketTicker>>(() =>
    buildInitialTickers([...SYMBOLS, ...loadCustomSymbols()])
  );
  const candlesCacheRef = useRef<Map<string, CachedSeriesEntry>>(new Map());
  const klineReqSeqRef = useRef<number>(0);
  const sentimentReqSeqRef = useRef<number>(0);
  const sentimentAbortRef = useRef<AbortController | null>(null);
  const [ownedSeries, setOwnedSeries] = useState<OwnedCandleSeries>(() => ({
    symbol: state.activeSymbol,
    timeframe: state.activeTimeframe,
    candles: generateDeterministicCandles(state.activeSymbol, state.activeTimeframe, 240),
    source: 'simulated-feed',
    loading: false,
  }));
  const activeSeriesCacheKey = buildSeriesCacheKey(state.activeSymbol, state.activeTimeframe);
  const candles = selectActiveOwnedCandles(
    ownedSeries,
    state.activeSymbol,
    state.activeTimeframe,
    candlesCacheRef.current.get(activeSeriesCacheKey)
  );
  const [dataSource, setDataSource] = useState<MarketDataSource>('simulated-feed');
  const [activeIndicators, setActiveIndicators] = useState<ChartIndicatorId[]>(() =>
    loadActiveIndicators()
  );
  const [aiModelPreset, setAiModelPreset] = useState<ChartAiModelPreset>(() =>
    loadAiModelPreset()
  );
  const [studyAlerts, setStudyAlerts] = useState<StrategyStudyAlert[]>(() => loadStudyAlerts());
  const [deploymentStore, setDeploymentStore] = useState<StrategyDeploymentStore>(() =>
    loadStrategyDeploymentStore()
  );
  const [focusBacktestPresetId, setFocusBacktestPresetId] = useState<string | null>(null);

  useEffect(() => {
    saveStrategyDeploymentStore(deploymentStore);
  }, [deploymentStore]);

  // Keep active chart/study strategyConfig synced with the deployed slot/override for (activeSymbol, activeTimeframe)
  const effectiveActiveStrategyConfig = useMemo(() => {
    return resolveDeployedStrategyForScan(
      deploymentStore,
      state.activeSymbol,
      state.activeTimeframe
    ).config;
  }, [deploymentStore, state.activeSymbol, state.activeTimeframe]);

  useEffect(() => {
    setState((prev) => {
      if (JSON.stringify(prev.strategyConfig) === JSON.stringify(effectiveActiveStrategyConfig)) {
        return prev;
      }
      return { ...prev, strategyConfig: effectiveActiveStrategyConfig };
    });
  }, [effectiveActiveStrategyConfig]);

  // Unified Multi-Source Sentiment & News Gateway state
  const [gatewaySubTab, setGatewaySubTab] = useState<'venues' | 'sentiment' | 'ai_models' | 'alerts_push'>('venues');
  const [sentimentProviders, setSentimentProviders] = useState<SentimentProviderInfo[]>([]);
  const [enabledSentimentProviders, setEnabledSentimentProviders] = useState<SentimentProviderId[]>(
    () => loadEnabledSentimentProviders()
  );
  const [rawSaEvents, setRawSaEvents] = useState<SentimentEvent[]>([]);
  const [customSaEvents, setCustomSaEvents] = useState<SentimentEvent[]>(() => loadCustomSaEvents());
  const [saMeta, setSaMeta] = useState<{
    saTicker: string;
    saLabel: string;
    isProxy: boolean;
    sourceMode: 'live-multi-source' | 'live-seeking-alpha' | 'unavailable';
    activeProviders: {
      id: string;
      name: string;
      shortLabel: string;
      count: number;
      ok: boolean;
    }[];
    message: string | null;
  }>(() => {
    const m = mapSymbolToSeekingAlphaTicker(state.activeSymbol);
    return {
      saTicker: m.saTicker,
      saLabel: m.label,
      isProxy: m.isProxy,
      sourceMode: 'unavailable',
      activeProviders: [],
      message: null,
    };
  });
  const [loadingSentiment, setLoadingSentiment] = useState(false);
  const [analysisCache, setAnalysisCache] = useState<Record<string, SentimentAiAnalysis>>({});
  const [analyzingEventId, setAnalyzingEventId] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  useEffect(() => {
    saveTradingState(state);
  }, [state]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SA_CUSTOM_NOTES_STORAGE_KEY, JSON.stringify(customSaEvents));
    } catch {
      // Ignore quota errors
    }
  }, [customSaEvents]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        SENTIMENT_PROVIDERS_STORAGE_KEY,
        JSON.stringify(enabledSentimentProviders)
      );
    } catch {
      // Ignore quota errors
    }
  }, [enabledSentimentProviders]);

  useEffect(() => {
    registerSymbolMetas(customSymbols);
    try {
      window.localStorage.setItem(CUSTOM_SYMBOLS_STORAGE_KEY, JSON.stringify(customSymbols));
    } catch {
      // Ignore quota errors
    }
  }, [customSymbols]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CHART_INDICATORS_STORAGE_KEY, JSON.stringify(activeIndicators));
    } catch {
      // Ignore quota errors
    }
  }, [activeIndicators]);

  useEffect(() => {
    try {
      window.localStorage.setItem(AI_MODEL_PRESET_STORAGE_KEY, aiModelPreset);
    } catch {
      // Ignore quota errors
    }
  }, [aiModelPreset]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STUDY_ALERTS_STORAGE_KEY, JSON.stringify(studyAlerts));
    } catch {
      // Ignore quota errors
    }
  }, [studyAlerts]);

  useEffect(() => {
    try {
      window.localStorage.setItem(MANUAL_COST_STORAGE_KEY, JSON.stringify(manualCostOverrides));
    } catch {
      // Ignore quota errors
    }
  }, [manualCostOverrides]);

  const handleSetManualCost = useCallback((symbolOrAsset: string, price: number | null) => {
    const key = normalizeCostBasisKey(symbolOrAsset);
    setManualCostOverrides((prev) => {
      const next = { ...prev };
      if (price === null || !Number.isFinite(price) || price <= 0) {
        delete next[key];
      } else {
        next[key] = price;
      }
      return next;
    });
  }, []);

  const handleToggleIndicator = useCallback((id: ChartIndicatorId) => {
    setActiveIndicators((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }, []);

  const handleResetIndicators = useCallback(() => {
    setActiveIndicators(DEFAULT_CHART_INDICATORS);
  }, []);

  const handleSelectRemoteHit = useCallback((hit: MarketSearchHit) => {
    const registered = registerSymbolMeta({
      symbol: hit.symbol,
      name: hit.name,
      assetClass: hit.assetClass,
      currency: hit.currency,
      defaultVenue: hit.defaultVenue,
      binancePair: hit.binancePair,
      basePrice: hit.livePrice ?? 25,
      precision: hit.precision,
      qtyPrecision: hit.qtyPrecision,
      lotSize: hit.lotSize,
      contractMultiplier: hit.contractMultiplier,
      settlementRule: hit.settlementRule,
      tradingHours: hit.tradingHours,
    });

    setCustomSymbols((prev) => {
      if (SYMBOLS.some((s) => s.symbol === registered.symbol)) return prev;
      if (prev.some((s) => s.symbol === registered.symbol)) return prev;
      return [registered, ...prev].slice(0, 24);
    });

    setTickers((prev) => {
      if (prev[registered.symbol]) return prev;
      const initPrice = hit.livePrice ?? registered.basePrice;
      return {
        ...prev,
        [registered.symbol]: {
          symbol: registered.symbol,
          name: registered.name,
          assetClass: registered.assetClass,
          currency: registered.currency,
          price: initPrice,
          change24hPct: hit.changePct ?? 0,
          high24h: initPrice * 1.02,
          low24h: initPrice * 0.98,
          volume24hQuote: 0,
          exchangeSource: hit.provider === 'binance' ? 'live-binance' : 'live-yahoo',
        },
      };
    });

    setState((prev) => ({ ...prev, activeSymbol: registered.symbol }));
  }, []);

  const handleExecuteWalletTransfer = useCallback(
    async (params: {
      mode: ExecutionMode;
      venueId: ExchangeId;
      direction: WalletTransferDirection;
      asset: string;
      amount: number;
    }): Promise<WalletTransferResponse> => {
      if (params.mode === 'PAPER') {
        const cur = stateRef.current;
        const normalizedAsset = String(params.asset ?? 'USDT').trim().toUpperCase();
        const result = applyPaperWalletTransfer({
          spotCashUsdt: cur.cashUsdt,
          futuresCashUsdt: cur.futuresCashUsdt,
          direction: params.direction,
          amount: params.amount,
          asset: normalizedAsset,
        });
        if (!result.ok) {
          return {
            ok: false,
            venueId: params.venueId,
            direction: params.direction,
            asset: normalizedAsset,
            amount: params.amount,
            executionChannel: 'PAPER_SIM',
            status: 'FAILED',
            message: result.message || '模拟划转校验未通过',
          };
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const transferRecord: WalletTransferRecord = {
          id: `TRF-${Date.now()}-${Math.floor(100 + Math.random() * 899)}`,
          venueId: params.venueId,
          direction: params.direction,
          asset: normalizedAsset,
          amount: result.transferredAmount,
          status: 'CONFIRMED',
          executionChannel: 'PAPER_SIM',
          timestamp: nowSec,
          message: result.message,
        };
        const auditEvent: RiskAuditEvent = {
          id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
          timestamp: nowSec,
          severity: 'INFO',
          rule: 'PAPER_WALLET_TRANSFER',
          symbol: 'SYSTEM',
          detail: result.message,
        };
        setState((prev) => ({
          ...prev,
          cashUsdt: result.nextSpotCashUsdt,
          futuresCashUsdt: result.nextFuturesCashUsdt,
          transferHistory: [transferRecord, ...(prev.transferHistory ?? [])].slice(0, 80),
          riskEvents: [auditEvent, ...prev.riskEvents].slice(0, 80),
        }));
        return {
          ok: true,
          venueId: params.venueId,
          direction: params.direction,
          asset: normalizedAsset,
          amount: result.transferredAmount,
          executionChannel: 'PAPER_SIM',
          status: 'CONFIRMED',
          record: transferRecord,
          message: result.message,
        };
      }

      const normalizedAsset = String(params.asset ?? 'USDT').trim().toUpperCase();
      try {
        const res = await fetch(`/api/venues/${encodeURIComponent(params.venueId)}/transfer`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            direction: params.direction,
            asset: normalizedAsset,
            amount: params.amount,
          }),
        });
        const payload = (await res.json()) as WalletTransferResponse;
        if (payload.ok) {
          const liveRecord: WalletTransferRecord = payload.record ?? {
            id: payload.tranId ? `LIVE-${payload.tranId}` : `LIVE-${Date.now()}`,
            venueId: params.venueId,
            direction: payload.direction ?? params.direction,
            asset: payload.asset ?? normalizedAsset,
            amount: payload.amount ?? params.amount,
            status: payload.status ?? 'CONFIRMED',
            executionChannel: payload.executionChannel ?? 'LIVE_API',
            timestamp: Math.floor(Date.now() / 1000),
            tranId: payload.tranId,
            message: payload.message,
          };
          setLiveTransferHistory((prev) => [liveRecord, ...prev].slice(0, 50));
          const auditEvent: RiskAuditEvent = {
            id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
            timestamp: Math.floor(Date.now() / 1000),
            severity: 'INFO',
            rule: 'LIVE_WALLET_TRANSFER',
            symbol: 'SYSTEM',
            detail: payload.message,
          };
          setState((prev) => ({
            ...prev,
            riskEvents: [auditEvent, ...prev.riskEvents].slice(0, 80),
          }));
          void syncLiveAccount(params.venueId);
          window.setTimeout(() => {
            void syncLiveAccount(params.venueId);
            void fetchLiveTransferHistory(params.venueId);
          }, 1500);
        }
        return payload;
      } catch {
        return {
          ok: false,
          venueId: params.venueId,
          direction: params.direction,
          asset: normalizedAsset,
          amount: params.amount,
          executionChannel: 'LIVE_API',
          status: 'FAILED',
          message: '无法连接服务端资金划转接口，请检查服务端连接。',
        };
      }
    },
    [syncLiveAccount, fetchLiveTransferHistory]
  );

  const refreshExecutionStatus = useCallback(() => {
    fetch('/api/venues/execution-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ExecutionStatusPayload | null) => {
        if (data && data.venues) {
          setExecutionStatus(data);
        }
      })
      .catch(() => {});

    fetch('/api/sentiment/providers')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { providers?: SentimentProviderInfo[] } | null) => {
        if (data && Array.isArray(data.providers)) {
          setSentimentProviders(data.providers);
        }
      })
      .catch(() => {});
  }, []);

  // Fetch unified exchange/broker adapters, live readiness & multi-asset tickers
  useEffect(() => {
    let mounted = true;
    fetch('/api/exchanges/adapters')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (mounted && data && Array.isArray(data.adapters)) {
          setAdapters(data.adapters);
        }
      })
      .catch(() => {});

    refreshExecutionStatus();

    const symbolParam = catalogSymbols.map((s) => s.symbol).join(',');
    fetch(`/api/market/tickers?symbols=${encodeURIComponent(symbolParam)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!mounted || !data || !data.tickers) return;
        const src: MarketDataSource =
          data.source === 'live-multi' ||
          data.source === 'live-binance' ||
          data.source === 'live-yahoo'
            ? data.source
            : 'simulated-feed';
        setDataSource(src);
        setTickers((prev) => {
          const next = { ...prev };
          for (const s of catalogSymbols) {
            const live = data.tickers[s.symbol];
            if (live && Number.isFinite(live.price) && live.price > 0) {
              const prevEntry = prev[s.symbol];
              const incomingSource: MarketDataSource =
                live.source === 'live-binance' || live.source === 'live-yahoo'
                  ? live.source
                  : 'simulated-feed';
              if (!shouldAcceptTickerUpdate(prevEntry, incomingSource)) {
                continue;
              }
              next[s.symbol] = {
                symbol: s.symbol,
                name: s.name,
                assetClass: s.assetClass,
                currency: s.currency,
                price: live.price,
                change24hPct: live.change24hPct,
                high24h: live.high24h,
                low24h: live.low24h,
                volume24hQuote: live.volume24hQuote ?? prevEntry?.volume24hQuote ?? 0,
                exchangeSource: incomingSource,
              };
            }
          }
          return next;
        });

        setState((prev) => {
          if (prev.seedAnchored) return prev;
          let allocatedNotional = 0;
          const nowSec = Math.floor(Date.now() / 1000);
          const anchoredOrders = [...prev.orders];
          const anchoredPositions = prev.positions.map((pos) => {
            const live = data.tickers[pos.symbol];
            if (!live || !Number.isFinite(live.price) || live.price <= 0) {
              allocatedNotional += pos.quantity * pos.avgEntryPrice;
              return pos;
            }
            const meta = getSymbolMeta(pos.symbol);
            const targetNotional = pos.symbol === 'BTC/USDT' ? 14000 : 10500;
            const pOpen = Number((live.price * 0.985).toFixed(meta.precision));
            const pAdd = Number((live.price * 0.996).toFixed(meta.precision));
            const pReduce = Number((live.price * 1.008).toFixed(meta.precision));
            const rawQty = targetNotional / pOpen;
            const qty =
              meta.lotSize >= 1
                ? Math.max(meta.lotSize, Math.floor(rawQty / meta.lotSize) * meta.lotSize)
                : Number(rawQty.toFixed(Math.max(meta.qtyPrecision, 3)));

            if (pos.symbol === 'BTC/USDT') {
              const q1 = Number((qty * 0.75).toFixed(Math.max(meta.qtyPrecision, 3)));
              const q2 = Number((qty * 0.5).toFixed(Math.max(meta.qtyPrecision, 3)));
              const q3 = Number(Math.max(meta.lotSize, qty * 0.25).toFixed(Math.max(meta.qtyPrecision, 3)));
              const netQty = Number(Math.max(meta.lotSize, q1 + q2 - q3).toFixed(Math.max(meta.qtyPrecision, 3)));
              const costRes = computePositionCostBasis([
                {
                  id: 'ORD-24091',
                  symbol: pos.symbol,
                  venueId: pos.exchange,
                  side: 'BUY',
                  price: pOpen,
                  quantity: q1,
                  quoteQty: q1 * pOpen,
                  fee: Number((q1 * pOpen * 0.0005).toFixed(2)),
                  feeAsset: 'USDT',
                  timestamp: nowSec - 32400,
                  source: 'PAPER_SIM',
                },
                {
                  id: 'ORD-24093',
                  symbol: pos.symbol,
                  venueId: pos.exchange,
                  side: 'BUY',
                  price: pAdd,
                  quantity: q2,
                  quoteQty: q2 * pAdd,
                  fee: Number((q2 * pAdd * 0.0005).toFixed(2)),
                  feeAsset: 'USDT',
                  timestamp: nowSec - 18000,
                  source: 'PAPER_SIM',
                },
                {
                  id: 'ORD-24095',
                  symbol: pos.symbol,
                  venueId: pos.exchange,
                  side: 'SELL',
                  price: pReduce,
                  quantity: q3,
                  quoteQty: q3 * pReduce,
                  fee: Number((q3 * pReduce * 0.0005).toFixed(2)),
                  feeAsset: 'USDT',
                  timestamp: nowSec - 7200,
                  source: 'PAPER_SIM',
                },
              ]);
              for (let i = 0; i < anchoredOrders.length; i++) {
                const o = anchoredOrders[i];
                if (o.id === 'ORD-24091') {
                  anchoredOrders[i] = { ...o, price: pOpen, quantity: q1, notionalUsdt: Number((q1 * pOpen).toFixed(2)), timestamp: nowSec - 32400 };
                } else if (o.id === 'ORD-24093') {
                  anchoredOrders[i] = { ...o, price: pAdd, quantity: q2, notionalUsdt: Number((q2 * pAdd).toFixed(2)), timestamp: nowSec - 18000 };
                } else if (o.id === 'ORD-24095') {
                  anchoredOrders[i] = { ...o, price: pReduce, quantity: q3, notionalUsdt: Number((q3 * pReduce).toFixed(2)), timestamp: nowSec - 7200 };
                }
              }
              const avgEntry = Number((costRes.avgCostPrice ?? pOpen).toFixed(meta.precision));
              allocatedNotional += netQty * live.price;
              return {
                ...pos,
                quantity: netQty,
                avgEntryPrice: avgEntry,
                stopLossPrice: Number((avgEntry * 0.965).toFixed(meta.precision)),
                takeProfitPrice: Number((avgEntry * 1.08).toFixed(meta.precision)),
              };
            }

            if (pos.symbol === 'NVDA.US') {
              const q1 = Math.max(meta.lotSize, Math.floor((qty * 0.75) / meta.lotSize) * meta.lotSize);
              const q2 = Math.max(meta.lotSize, Math.floor((qty * 0.25) / meta.lotSize) * meta.lotSize);
              const netQty = q1 + q2;
              const avgEntry = Number(((q1 * pOpen + q2 * pAdd) / netQty).toFixed(meta.precision));
              for (let i = 0; i < anchoredOrders.length; i++) {
                const o = anchoredOrders[i];
                if (o.id === 'ORD-24092') {
                  anchoredOrders[i] = { ...o, price: pOpen, quantity: q1, notionalUsdt: Number((q1 * pOpen).toFixed(2)), timestamp: nowSec - 21600 };
                } else if (o.id === 'ORD-24094') {
                  anchoredOrders[i] = { ...o, price: pAdd, quantity: q2, notionalUsdt: Number((q2 * pAdd).toFixed(2)), timestamp: nowSec - 10800 };
                }
              }
              allocatedNotional += netQty * live.price;
              return {
                ...pos,
                quantity: netQty,
                avgEntryPrice: avgEntry,
                stopLossPrice: Number((avgEntry * 0.965).toFixed(meta.precision)),
                takeProfitPrice: Number((avgEntry * 1.08).toFixed(meta.precision)),
              };
            }

            const entryPrice = Number((live.price * 0.992).toFixed(meta.precision));
            allocatedNotional += qty * live.price;
            return {
              ...pos,
              quantity: qty,
              avgEntryPrice: entryPrice,
              stopLossPrice: Number((entryPrice * 0.965).toFixed(meta.precision)),
              takeProfitPrice: Number((entryPrice * 1.08).toFixed(meta.precision)),
            };
          });
          const anchoredFutures = Number.isFinite(prev.futuresCashUsdt) ? prev.futuresCashUsdt : 20000;
          const anchoredCash = Math.max(
            10000,
            Number((100180 - anchoredFutures - allocatedNotional).toFixed(2))
          );
          return {
            ...prev,
            cashUsdt: anchoredCash,
            futuresCashUsdt: anchoredFutures,
            dailyStartEquityUsdt: 100000,
            positions: anchoredPositions,
            orders: anchoredOrders,
            seedAnchored: true,
          };
        });
      })
      .catch(() => {});

    return () => {
      mounted = false;
    };
  }, []);

  // Fetch klines on symbol, timeframe, or depth override change + silently refresh live bars periodically
  useEffect(() => {
    let cancelled = false;
    const sym = state.activeSymbol;
    const tf = state.activeTimeframe;
    const targetLimit = backtestKlineLimit ?? (DEFAULT_KLINE_LIMIT_BY_TIMEFRAME[tf] ?? 1000);
    const cacheKey = buildSeriesCacheKey(sym, tf);
    const cached = candlesCacheRef.current.get(cacheKey);
    const requestId = ++klineReqSeqRef.current;
    let activeController: AbortController | null = null;

    // Immediately switch owned series to cached data for (sym, tf) or clear to loading state —
    // NEVER leave the previous symbol's candles displayed or patchable under the new symbol.
    setOwnedSeries((prev) => resolveSeriesTransition(prev, sym, tf, cached));

    const saveSeriesToCache = (list: Candle[], source: MarketDataSource) => {
      if (list.length === 0) return;
      const map = candlesCacheRef.current;
      map.delete(cacheKey);
      map.set(cacheKey, { candles: list, source, updatedAt: Date.now() });
      if (map.size > 40) {
        const oldestKey = map.keys().next().value;
        if (oldestKey) map.delete(oldestKey);
      }
    };

    const loadKlines = (forceRefresh: boolean) => {
      if (activeController) {
        activeController.abort();
      }
      const controller = new AbortController();
      activeController = controller;

      fetch(
        `/api/market/klines?symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(tf)}&limit=${targetLimit}${forceRefresh ? '&refresh=1' : ''}`,
        { signal: controller.signal }
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((payload) => {
          if (
            !shouldCommitAsyncResponse({
              requestId,
              latestRequestId: klineReqSeqRef.current,
              cancelled,
              responseSymbol: typeof payload?.symbol === 'string' ? payload.symbol : sym,
              expectedSymbol: sym,
              responseTimeframe: typeof payload?.timeframe === 'string' ? payload.timeframe : tf,
              expectedTimeframe: tf,
            })
          ) {
            return;
          }
          const loaded = Array.isArray(payload?.candles)
            ? sanitizeCandlesForChart(payload.candles as Candle[])
            : [];
          if (loaded.length > 0) {
            const meta = getSymbolMeta(sym);
            const klineSource: MarketDataSource =
              payload.source === 'live-binance' || payload.source === 'live-yahoo'
                ? payload.source
                : 'simulated-feed';
            const existingCached = candlesCacheRef.current.get(buildSeriesCacheKey(sym, tf));
            const rejectSimulatedDowngrade =
              klineSource === 'simulated-feed' &&
              Boolean(existingCached && isLiveMarketDataSource(existingCached.source) && existingCached.candles.length > 0);
            if (!rejectSimulatedDowngrade) {
              saveSeriesToCache(loaded, klineSource);
            }
            setOwnedSeries((prevOwned) => {
              if (
                klineSource === 'simulated-feed' &&
                prevOwned.symbol === sym &&
                prevOwned.timeframe === tf &&
                isLiveMarketDataSource(prevOwned.source) &&
                prevOwned.candles.length > 0
              ) {
                return prevOwned;
              }
              return {
                symbol: sym,
                timeframe: tf,
                candles: loaded,
                source: klineSource,
                loading: false,
              };
            });
            const last = loaded[loaded.length - 1];
            const isMacroTf = tf === '1d' || tf === '1w' || tf === '1M';
            const prev = loaded[Math.max(0, loaded.length - (isMacroTf ? 2 : 24))];
            const recentSlice = loaded.slice(isMacroTf ? -2 : -24);
            const high24 = payload.quote?.high24h ?? Math.max(...recentSlice.map((c) => c.high));
            const low24 = payload.quote?.low24h ?? Math.min(...recentSlice.map((c) => c.low));
            const livePrice = payload.quote?.price ?? last.close;
            const changePct =
              payload.quote?.change24hPct ??
              (prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0);
            if (klineSource !== 'simulated-feed') {
              setDataSource((cur) => (cur === 'simulated-feed' ? klineSource : cur));
            }
            setTickers((prevTickers) => {
              const existing = prevTickers[sym];
              if (!shouldAcceptTickerUpdate(existing, klineSource)) {
                return prevTickers;
              }
              const preserveOfficial24h =
                Boolean(existing) &&
                existing.exchangeSource !== 'simulated-feed' &&
                klineSource !== 'simulated-feed';
              return {
                ...prevTickers,
                [sym]: {
                  symbol: sym,
                  name: meta.name,
                  assetClass: meta.assetClass,
                  currency: meta.currency,
                  price: livePrice,
                  high24h: preserveOfficial24h ? Math.max(existing.high24h, high24) : high24,
                  low24h: preserveOfficial24h ? Math.min(existing.low24h, low24) : low24,
                  change24hPct: preserveOfficial24h ? existing.change24hPct : changePct,
                  volume24hQuote: preserveOfficial24h
                    ? existing.volume24hQuote
                    : (payload.quote?.volume24hQuote ?? existing?.volume24hQuote ?? 0),
                  exchangeSource: klineSource,
                },
              };
            });
          } else if (!forceRefresh) {
            // Never leave an empty/stale chart on non-OK or empty initial fetch: synthesize clean fallback FOR sym
            const fallback = generateDeterministicCandles(sym, tf, Math.min(targetLimit, 500));
            setOwnedSeries({
              symbol: sym,
              timeframe: tf,
              candles: fallback,
              source: 'simulated-feed',
              loading: false,
            });
          }
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          if (
            !shouldCommitAsyncResponse({
              requestId,
              latestRequestId: klineReqSeqRef.current,
              cancelled,
              expectedSymbol: sym,
              expectedTimeframe: tf,
            })
          ) {
            return;
          }
          if (!forceRefresh) {
            const fallback = generateDeterministicCandles(sym, tf, Math.min(targetLimit, 500));
            setOwnedSeries({
              symbol: sym,
              timeframe: tf,
              candles: fallback,
              source: 'simulated-feed',
              loading: false,
            });
          }
        });
    };

    loadKlines(false);
    const refreshMs =
      tf === '1m' || tf === '5m' || tf === '15m'
        ? 8_000
        : tf === '1h' || tf === '4h'
          ? 20_000
          : 45_000;
    const refreshTimer = window.setInterval(() => {
      loadKlines(true);
    }, refreshMs);

    return () => {
      cancelled = true;
      if (activeController) {
        activeController.abort();
      }
      window.clearInterval(refreshTimer);
    };
  }, [state.activeSymbol, state.activeTimeframe, backtestKlineLimit]);

  // Fetch unified multi-source sentiment feed when activeSymbol or enabled providers change
  const fetchSentimentForSymbol = useCallback(
    async (sym: SymbolId, providers: SentimentProviderId[], forceRefresh = false) => {
      if (sentimentAbortRef.current) {
        sentimentAbortRef.current.abort();
      }
      const controller = new AbortController();
      sentimentAbortRef.current = controller;
      const reqId = ++sentimentReqSeqRef.current;

      const fallbackMap = mapSymbolToSeekingAlphaTicker(sym);
      setLoadingSentiment(true);
      setAnalysisError(null);
      if (!forceRefresh) {
        setRawSaEvents([]);
      }
      try {
        const providerParam = encodeURIComponent(providers.join(','));
        const res = await fetch(
          `/api/sentiment/feed?symbol=${encodeURIComponent(sym)}&providers=${providerParam}${forceRefresh ? '&refresh=1' : ''}`,
          { signal: controller.signal }
        );
        if (!res.ok) throw new Error('feed request failed');
        const payload = (await res.json()) as UnifiedSentimentFeedPayload;
        if (
          !shouldCommitAsyncResponse({
            requestId: reqId,
            latestRequestId: sentimentReqSeqRef.current,
            cancelled: controller.signal.aborted,
            expectedSymbol: sym,
          })
        ) {
          return;
        }
        setRawSaEvents(Array.isArray(payload.events) ? payload.events : []);
        setSaMeta({
          saTicker: payload.saTicker || fallbackMap.saTicker,
          saLabel: payload.saLabel || fallbackMap.label,
          isProxy: Boolean(payload.isProxy),
          sourceMode: payload.sourceMode ?? 'unavailable',
          activeProviders: Array.isArray(payload.activeProviders) ? payload.activeProviders : [],
          message: payload.message ?? null,
        });
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (reqId !== sentimentReqSeqRef.current) return;
        setRawSaEvents([]);
        setSaMeta({
          saTicker: fallbackMap.saTicker,
          saLabel: fallbackMap.label,
          isProxy: fallbackMap.isProxy,
          sourceMode: 'unavailable',
          activeProviders: [],
          message: '舆情与新闻 API 拉取暂时不可用，可点击「同步舆情」重试或前往接入网关检查源状态。',
        });
      } finally {
        if (reqId === sentimentReqSeqRef.current) {
          setLoadingSentiment(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    void fetchSentimentForSymbol(state.activeSymbol, enabledSentimentProviders, false);
    return () => {
      if (sentimentAbortRef.current) {
        sentimentAbortRef.current.abort();
      }
    };
  }, [state.activeSymbol, enabledSentimentProviders, fetchSentimentForSymbol]);

  const handleToggleSentimentProvider = useCallback((id: SentimentProviderId) => {
    setEnabledSentimentProviders((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((p) => p !== id) : prev;
      }
      return [...prev, id];
    });
  }, []);

  // Live micro-tick market stream across all catalog symbols
  // Poll REAL live exchange tickers every 4s (never apply fake Math.random() drift to real feeds)
  useEffect(() => {
    let mounted = true;
    let inFlight = false;
    const prioritizedCatalog = prioritizeActiveSymbol(catalogSymbols, state.activeSymbol);
    const symbolParam = prioritizedCatalog.map((s) => s.symbol).join(',');
    if (!symbolParam) return;

    const pollLiveTickers = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const res = await fetch(`/api/market/tickers?symbols=${encodeURIComponent(symbolParam)}`);
        if (!mounted || !res.ok) return;
        const data = await res.json();
        if (!mounted || !data || !data.tickers) return;

        setTickers((prev) => {
          const next = { ...prev };
          for (const meta of prioritizedCatalog) {
            const live = data.tickers[meta.symbol];
            const prevEntry = prev[meta.symbol];
            if (live && Number.isFinite(live.price) && live.price > 0) {
              const incomingSource: MarketDataSource =
                live.source === 'live-binance' || live.source === 'live-yahoo'
                  ? live.source
                  : 'simulated-feed';
              if (!shouldAcceptTickerUpdate(prevEntry, incomingSource)) {
                continue;
              }
              next[meta.symbol] = {
                symbol: meta.symbol,
                name: meta.name,
                assetClass: meta.assetClass,
                currency: meta.currency,
                price: live.price,
                change24hPct: Number(Number(live.change24hPct).toFixed(2)),
                high24h: live.high24h,
                low24h: live.low24h,
                volume24hQuote: live.volume24hQuote ?? prevEntry?.volume24hQuote ?? 0,
                exchangeSource: incomingSource,
              };
            } else if (prevEntry && prevEntry.exchangeSource === 'simulated-feed') {
              // Offline-only fallback symbols still receive gentle synthetic movement
              const jitter = (Math.random() - 0.5) * meta.volatility * 0.08;
              const nextPrice = Number(
                Math.max(prevEntry.price * (1 + jitter), meta.basePrice * 0.25).toFixed(meta.precision)
              );
              next[meta.symbol] = {
                ...prevEntry,
                price: nextPrice,
                high24h: Math.max(prevEntry.high24h, nextPrice),
                low24h: Math.min(prevEntry.low24h, nextPrice),
                change24hPct: Number((prevEntry.change24hPct + jitter * 100).toFixed(2)),
              };
            }
          }
          return next;
        });
      } catch {
        // Ignore transient polling errors; keep last accurate exchange quote
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      void pollLiveTickers();
    }, 2000);

    // Real-time sub-second WebSocket stream for Binance Spot & USDT-M Futures symbols
    // (silently falls back to the 2s server-side proxy poll if direct WS is geo-restricted)
    const sockets: WebSocket[] = [];
    const spotCrypto = prioritizedCatalog.filter((s) => s.symbol.endsWith('/USDT'));
    const perpCrypto = prioritizedCatalog.filter((s) => isPerpetualSymbol(s.symbol));

    const connectBinanceStream = (
      wsBase: string,
      entries: Array<{ symbol: SymbolId; pairLower: string; meta: SymbolMeta }>
    ) => {
      if (entries.length === 0 || typeof WebSocket === 'undefined') return;
      const byPair = new Map(entries.map((e) => [e.pairLower.toUpperCase(), e]));
      const streams = entries.map((e) => `${e.pairLower}@miniTicker`).join('/');
      try {
        const ws = new WebSocket(`${wsBase}?streams=${streams}`);
        sockets.push(ws);
        ws.onmessage = (evt) => {
          if (!mounted) return;
          try {
            const parsed = JSON.parse(String(evt.data)) as {
              data?: { s?: string; c?: string; o?: string; h?: string; l?: string; q?: string };
            };
            const d = parsed?.data;
            if (!d?.s) return;
            const entry = byPair.get(d.s.toUpperCase());
            if (!entry) return;
            const lastPrice = Number(d.c);
            const openPrice = Number(d.o);
            const highPrice = Number(d.h);
            const lowPrice = Number(d.l);
            const quoteVol = Number(d.q);
            if (!Number.isFinite(lastPrice) || lastPrice <= 0) return;
            const change24hPct =
              Number.isFinite(openPrice) && openPrice > 0
                ? Number((((lastPrice - openPrice) / openPrice) * 100).toFixed(2))
                : undefined;

            setTickers((prev) => {
              const existing = prev[entry.symbol];
              if (existing && existing.price === lastPrice && existing.exchangeSource === 'live-binance') {
                return prev;
              }
              return {
                ...prev,
                [entry.symbol]: {
                  symbol: entry.symbol,
                  name: entry.meta.name,
                  assetClass: entry.meta.assetClass,
                  currency: entry.meta.currency,
                  price: lastPrice,
                  change24hPct: change24hPct ?? existing?.change24hPct ?? 0,
                  high24h: Number.isFinite(highPrice) && highPrice > 0 ? highPrice : Math.max(existing?.high24h ?? lastPrice, lastPrice),
                  low24h: Number.isFinite(lowPrice) && lowPrice > 0 ? lowPrice : Math.min(existing?.low24h ?? lastPrice, lastPrice),
                  volume24hQuote: Number.isFinite(quoteVol) && quoteVol > 0 ? quoteVol : (existing?.volume24hQuote ?? 0),
                  exchangeSource: 'live-binance',
                },
              };
            });
          } catch {
            // Ignore malformed stream tick
          }
        };
        ws.onerror = () => {
          // Browser will fire onclose automatically; avoid calling close() mid-handshake
        };
      } catch {
        // Fallback to 2s server polling
      }
    };

    connectBinanceStream(
      'wss://stream.binance.com:9443/stream',
      spotCrypto.slice(0, 20).map((m) => ({
        symbol: m.symbol,
        pairLower: m.symbol.replace('/', '').toLowerCase(),
        meta: m,
      }))
    );
    connectBinanceStream(
      'wss://fstream.binance.com/stream',
      perpCrypto.slice(0, 12).map((m) => ({
        symbol: m.symbol,
        pairLower: m.symbol.replace('/USDT:PERP', 'USDT').toLowerCase(),
        meta: m,
      }))
    );

    return () => {
      mounted = false;
      window.clearInterval(timer);
      for (const ws of sockets) {
        try {
          ws.onmessage = null;
          ws.onerror = null;
          if (ws.readyState === WebSocket.OPEN) {
            ws.close();
          } else if (ws.readyState === WebSocket.CONNECTING) {
            ws.onopen = () => {
              try {
                ws.close();
              } catch {
                // Ignore
              }
            };
          }
        } catch {
          // Ignore
        }
      }
    };
  }, [catalogSymbols, state.activeSymbol]);

  const activeLiveTicker = tickers[state.activeSymbol];
  const activeLivePrice = activeLiveTicker?.price;
  const activeLiveSource = activeLiveTicker?.exchangeSource;
  useEffect(() => {
    if (!activeLivePrice) return;
    setOwnedSeries((prev) => {
      const next = applyLivePriceToOwnedSeries(
        prev,
        state.activeSymbol,
        state.activeTimeframe,
        activeLivePrice,
        activeLiveSource
      );
      if (next !== prev && next.candles.length > 0) {
        const key = buildSeriesCacheKey(next.symbol, next.timeframe);
        candlesCacheRef.current.set(key, {
          candles: next.candles,
          source: next.source,
          updatedAt: Date.now(),
        });
      }
      return next;
    });
  }, [state.activeSymbol, state.activeTimeframe, activeLivePrice, activeLiveSource]);

  const priceMap = useMemo(() => {
    const map = {} as Record<SymbolId, number>;
    for (const s of catalogSymbols) {
      map[s.symbol] = tickers[s.symbol]?.price ?? s.basePrice;
    }
    return map;
  }, [tickers, catalogSymbols]);

  const priceMapRef = useRef(priceMap);
  priceMapRef.current = priceMap;

  const positionsMarketValue = useMemo(() => {
    return state.positions.reduce((acc, pos) => {
      const mark = priceMap[pos.symbol] ?? pos.avgEntryPrice;
      if (pos.marketType === 'FUTURES' || pos.side === 'SHORT') {
        const lev = Math.max(1, pos.leverage ?? 1);
        const margin = (pos.quantity * pos.avgEntryPrice) / lev;
        const uPnl =
          pos.side === 'SHORT'
            ? (pos.avgEntryPrice - mark) * pos.quantity
            : (mark - pos.avgEntryPrice) * pos.quantity;
        return acc + margin + uPnl;
      }
      return acc + pos.quantity * mark;
    }, 0);
  }, [state.positions, priceMap]);

  const totalEquityUsdt = state.cashUsdt + state.futuresCashUsdt + positionsMarketValue;
  const dailyPnlPct =
    state.dailyStartEquityUsdt > 0
      ? ((totalEquityUsdt - state.dailyStartEquityUsdt) / state.dailyStartEquityUsdt) * 100
      : 0;

  const structuralCandlesRef = useRef<{ key: string; list: Candle[] }>({ key: '', list: candles });
  const structuralCandlesKey =
    candles.length > 0
      ? `${state.activeSymbol}:${state.activeTimeframe}:${candles.length}:${candles[0].time}:${candles[candles.length - 1].time}:${candles[0].close}`
      : `${state.activeSymbol}:${state.activeTimeframe}:empty`;
  if (structuralCandlesRef.current.key !== structuralCandlesKey) {
    structuralCandlesRef.current = { key: structuralCandlesKey, list: candles };
  }
  const structuralCandles = structuralCandlesRef.current.list;

  const backtestPreview = useMemo(() => {
    return runMaTrendBacktest(
      structuralCandles,
      state.strategyConfig,
      TIMEFRAME_BARS_PER_YEAR[state.activeTimeframe]
    );
  }, [structuralCandles, state.strategyConfig, state.activeTimeframe]);

  const anchoredSentimentEvents = useMemo(() => {
    const symbolCustom = customSaEvents.filter((e) => e.symbol === state.activeSymbol);
    const symbolRaw = rawSaEvents.filter(
      (e) => !e.symbol || e.symbol === state.activeSymbol
    );
    const merged: SentimentEvent[] = [...symbolCustom, ...symbolRaw]
      .map((ev) => (analysisCache[ev.id] ? { ...ev, aiAnalysis: analysisCache[ev.id] } : ev))
      .sort((a, b) => b.publishedAt - a.publishedAt);
    return anchorEventsToCandles(merged, candles);
  }, [customSaEvents, rawSaEvents, state.activeSymbol, analysisCache, candles]);

  const handleAnalyzeSentimentEvent = useCallback(
    async (ev: AnchoredSentimentEvent) => {
      setAnalyzingEventId(ev.id);
      setAnalysisError(null);
      const lastFast = backtestPreview.fastMa[backtestPreview.fastMa.length - 1];
      const lastSlow = backtestPreview.slowMa[backtestPreview.slowMa.length - 1];
      const maTrendLabel =
        lastFast !== null && lastSlow !== null
          ? `${state.strategyConfig.maType}(${state.strategyConfig.fastPeriod}/${state.strategyConfig.slowPeriod}) ${lastFast > lastSlow ? '多头排列' : '空头排列'}`
          : '趋势计算中';

      try {
        const res = await fetch('/api/sentiment/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: ev.symbol,
            saTicker: ev.saTicker,
            eventTitle: ev.title,
            eventSummary: ev.summary,
            eventType: ev.eventType,
            author: ev.author,
            quantRating: ev.quantRating,
            publishedAtIso: new Date(ev.publishedAt * 1000).toISOString(),
            marketContext: {
              currentPrice: priceMap[ev.symbol] ?? getSymbolMeta(ev.symbol).basePrice,
              eventBarPrice: ev.eventBarPrice,
              post1BarReturnPct: ev.post1BarReturnPct,
              post4BarReturnPct: ev.post4BarReturnPct,
              postToNowReturnPct: ev.postToNowReturnPct,
              volumeSpikeRatio: ev.volumeSpikeRatio,
              maTrendLabel,
            },
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          analysis?: SentimentAiAnalysis;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.analysis) {
          setAnalysisError(data.error || 'AI 事件研判失败，请稍后重试。');
          return;
        }
        setAnalysisCache((prev) => ({ ...prev, [ev.id]: data.analysis! }));
      } catch {
        setAnalysisError('AI 事件研判请求失败，请检查网络连接。');
      } finally {
        setAnalyzingEventId(null);
      }
    },
    [backtestPreview.fastMa, backtestPreview.slowMa, priceMap, state.strategyConfig]
  );

  const handleAddSubscriberNote = useCallback(
    (note: {
      title: string;
      summary: string;
      publishedAt: number;
      author: string;
      quantRating: string;
    }) => {
      const mapping = mapSymbolToSeekingAlphaTicker(state.activeSymbol);
      const baseline = scoreBaselineSentiment(`${note.title} ${note.summary} ${note.quantRating}`);
      const newEvent: SentimentEvent = {
        id: `sa_sub_${Date.now().toString(36)}`,
        symbol: state.activeSymbol,
        saTicker: mapping.saTicker,
        source: 'SEEKING_ALPHA_SUBSCRIBER',
        eventType: 'SUBSCRIBER_NOTE',
        title: note.title,
        summary: note.summary || undefined,
        author: note.author,
        publishedAt: note.publishedAt,
        relatedTickers: [mapping.saTicker],
        baselinePolarity: baseline.polarity,
        baselineScore: baseline.score,
        baselineImpact: baseline.impact,
        quantRating: note.quantRating,
      };
      setCustomSaEvents((prev) => [newEvent, ...prev].slice(0, 40));
    },
    [state.activeSymbol]
  );

  const stateRef = useRef(state);
  stateRef.current = state;
  const equityRef = useRef(totalEquityUsdt);
  const liveAccountSnapshotRef = useRef(liveAccountSnapshot);
  liveAccountSnapshotRef.current = liveAccountSnapshot;
  equityRef.current = totalEquityUsdt;
  const dailyPnlRef = useRef(dailyPnlPct);
  dailyPnlRef.current = dailyPnlPct;

  const executeOrder = useCallback(
    async (
      req: OrderRequest
    ): Promise<{
      approved: boolean;
      message: string;
      missingEnvVars?: string[];
      planId?: string;
      lifecycleState?: import('./quant/types.ts').OrderLifecycleState;
      protectionFailed?: boolean;
      protectionVerified?: boolean;
      protectiveLegs?: import('./quant/types.ts').ProtectiveOrderLeg[];
      orderPlan?: import('./quant/types.ts').OrderPlanRecord;
      stopLossOrderId?: string;
      takeProfitOrderId?: string;
      exchangeOrderId?: string;
    }> => {
      const cur = stateRef.current;
      const mode: ExecutionMode = req.executionMode ?? executionMode;
      const effectiveMarketType =
        req.marketType ?? (isPerpetualSymbol(req.symbol) ? 'FUTURES' : 'SPOT');
      const effectiveFuturesAction =
        effectiveMarketType === 'FUTURES'
          ? req.futuresAction ?? (req.side === 'BUY' ? 'OPEN_LONG' : 'OPEN_SHORT')
          : undefined;
      const effectiveSide =
        effectiveMarketType === 'FUTURES' && effectiveFuturesAction
          ? effectiveFuturesAction === 'OPEN_LONG' || effectiveFuturesAction === 'CLOSE_SHORT'
            ? 'BUY'
            : 'SELL'
          : req.side;
      const effectiveLeverage =
        effectiveMarketType === 'FUTURES'
          ? Math.max(1, Math.min(20, Math.round(req.leverage ?? 3)))
          : 1;
      const effectiveReduceOnly =
        effectiveMarketType === 'FUTURES'
          ? Boolean(
              req.reduceOnly ||
                effectiveFuturesAction === 'CLOSE_LONG' ||
                effectiveFuturesAction === 'CLOSE_SHORT'
            )
          : false;
      const effectiveMarginMode = req.marginMode === 'ISOLATED' ? 'ISOLATED' : 'CROSS';

      const normalized = normalizeVenueOrder({
        symbol: req.symbol,
        venueId: req.exchange,
        side: effectiveSide,
        type: req.type,
        quantity: req.quantity,
        price: req.price,
        marketType: effectiveMarketType,
        futuresAction: effectiveFuturesAction,
        leverage: effectiveLeverage,
        reduceOnly: effectiveReduceOnly,
        marginMode: effectiveMarginMode,
        adapters,
      });

      const referenceMarketPrice =
        req.referenceMarketPrice ?? priceMapRef.current[req.symbol] ?? req.price;

      const finalReq: OrderRequest = {
        ...req,
        side: effectiveSide,
        marketType: effectiveMarketType,
        futuresAction: effectiveFuturesAction,
        leverage: effectiveLeverage,
        reduceOnly: effectiveReduceOnly,
        marginMode: effectiveMarginMode,
        takeProfitPrice:
          req.takeProfitPrice !== undefined && Number.isFinite(req.takeProfitPrice) && req.takeProfitPrice > 0
            ? req.takeProfitPrice
            : undefined,
        stopLossPrice:
          req.stopLossPrice !== undefined && Number.isFinite(req.stopLossPrice) && req.stopLossPrice > 0
            ? req.stopLossPrice
            : undefined,
        referenceMarketPrice,
        executionMode: mode,
        quantity: req.quantity > 0 ? normalized.normalizedQty : 0,
      };

      const now = Math.floor(Date.now() / 1000);
      const notional = Number.isFinite(finalReq.quantity * finalReq.price)
        ? finalReq.quantity * finalReq.price
        : 0;
      const orderId = `ORD-${Math.floor(10000 + Math.random() * 89999)}`;

      if (mode === 'PAPER') {
        const isOpeningFutures =
          effectiveMarketType === 'FUTURES' &&
          (effectiveFuturesAction === 'OPEN_LONG' || effectiveFuturesAction === 'OPEN_SHORT');
        const requiredCash = isOpeningFutures
          ? normalized.estimatedMargin + normalized.totalEstimatedCost
          : effectiveMarketType === 'SPOT' && finalReq.side === 'BUY'
            ? notional + normalized.totalEstimatedCost
            : 0;
        const availableWalletUsd = isOpeningFutures ? cur.futuresCashUsdt : cur.cashUsdt;
        if (requiredCash > 0 && requiredCash > availableWalletUsd) {
          const walletLabel = isOpeningFutures ? '模拟U本位合约保证金' : '模拟现货可用余额';
          const msg = `${walletLabel}不足：所需 $${requiredCash.toFixed(2)}，当前可用 $${availableWalletUsd.toFixed(2)}（可前往「账户资产」免费划转）。`;
          return { approved: false, message: msg };
        }
      }

      const liveSnap = liveAccountSnapshotRef.current;
      const useLiveRiskCtx =
        mode === 'LIVE' &&
        Boolean(liveSnap?.ok) &&
        typeof liveSnap?.totalEquityUsd === 'number' &&
        liveSnap.totalEquityUsd > 0;
      const effectiveRiskEquityUsd = useLiveRiskCtx
        ? liveSnap!.totalEquityUsd!
        : equityRef.current;
      const effectiveRiskPositions: PositionRecord[] = useLiveRiskCtx
        ? (liveSnap!.positions ?? [])
            .filter((p) => Number.isFinite(p.quantity) && Math.abs(p.quantity) > 0)
            .map((p) => {
              const absQty = Math.abs(p.quantity);
              const inferredPrice =
                p.avgEntryPrice > 0
                  ? p.avgEntryPrice
                  : p.marketValue && p.marketValue > 0 && absQty > 0
                    ? p.marketValue / absQty
                    : (priceMapRef.current[p.symbol as SymbolId] ?? 0);
              return {
                symbol: p.symbol as SymbolId,
                exchange: liveSnap!.venueId,
                side: p.side === 'SHORT' ? 'SHORT' : 'LONG',
                marketType: p.marketType,
                leverage: p.leverage,
                quantity: absQty,
                avgEntryPrice: inferredPrice,
                stopLossPrice: 0,
                takeProfitPrice: 0,
                openedAt: now,
              };
            })
        : cur.positions;

      const modeFilteredLocalOpenOrders = cur.orders.filter(
        (o) => o.status === 'OPEN' && (o.executionMode ?? 'PAPER') === mode
      );
      const effectiveRiskOpenOrders: OrderRecord[] =
        mode === 'LIVE' && liveSnap?.ok && liveSnap.openOrdersSynced
          ? [
              ...(liveSnap.openOrders ?? []).map(
                (ro): OrderRecord => ({
                  id: `EXT-${ro.exchangeOrderId}`,
                  symbol: ro.symbol,
                  exchange: liveSnap.venueId,
                  side: ro.side,
                  type: ro.type,
                  quantity: ro.quantity,
                  price: ro.price,
                  marketType: ro.marketType,
                  futuresAction: ro.futuresAction,
                  reduceOnly: ro.reduceOnly,
                  source: 'MANUAL',
                  executionMode: 'LIVE',
                  exchangeOrderId: ro.exchangeOrderId,
                  clientOrderId: ro.clientOrderId,
                  nativeSymbol: ro.nativeSymbol,
                  timestamp: ro.timestamp,
                  notionalUsdt: ro.notionalUsdt,
                  feeUsdt: 0,
                  status: 'OPEN',
                })
              ),
              ...modeFilteredLocalOpenOrders.filter(
                (o) =>
                  now - o.timestamp < 12 &&
                  !(liveSnap.openOrders ?? []).some(
                    (ro) =>
                      (o.exchangeOrderId && ro.exchangeOrderId === o.exchangeOrderId) ||
                      (o.clientOrderId && ro.clientOrderId === o.clientOrderId)
                  )
              ),
            ]
          : modeFilteredLocalOpenOrders;

      let serverResult: OrderExecuteResponse | null = null;
      try {
        const res = await fetch('/api/orders/execute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: finalReq.symbol,
            venueId: finalReq.exchange,
            side: finalReq.side,
            type: finalReq.type,
            quantity: finalReq.quantity,
            price: finalReq.price,
            marketType: finalReq.marketType,
            futuresAction: finalReq.futuresAction,
            leverage: finalReq.leverage,
            reduceOnly: finalReq.reduceOnly,
            marginMode: finalReq.marginMode,
            takeProfitPrice: finalReq.takeProfitPrice,
            stopLossPrice: finalReq.stopLossPrice,
            referenceMarketPrice: finalReq.referenceMarketPrice,
            clientOrderId: finalReq.clientOrderId,
            planId: finalReq.planId,
            idempotencyKey: finalReq.idempotencyKey,
            splitIndex: finalReq.splitIndex,
            splitTotal: finalReq.splitTotal,
            splitReason: finalReq.splitReason,
            planTotalRiskUsd: finalReq.planTotalRiskUsd,
            planTotalQuantity: finalReq.planTotalQuantity,
            allowUnprotectedOpen: finalReq.allowUnprotectedOpen,
            provenance: finalReq.provenance,
            executionMode: mode,
            source: finalReq.source,
            riskContext: {
              accountEquityUsdt: effectiveRiskEquityUsd,
              dailyPnlPct: dailyPnlRef.current,
              positions: effectiveRiskPositions,
              openOrders: effectiveRiskOpenOrders,
              riskConfig: cur.riskConfig,
              circuitBreakerTripped: cur.circuitBreakerTripped,
            },
          }),
        });
        serverResult = (await res.json()) as OrderExecuteResponse & {
          provenance?: TradeStrategyProvenance;
        };
      } catch {
        if (mode === 'LIVE') {
          return {
            approved: false,
            message: '无法连接服务端实盘路由接口，委托已中止（不会回退到模拟成交）。',
          };
        }
      }

      // Offline fallback for PAPER mode only
      if (!serverResult) {
        const riskCheck = validateOrderRisk({
          order: finalReq,
          accountEquityUsdt: equityRef.current,
          positions: cur.positions,
          openOrders: cur.orders.filter(
            (o) => o.status === 'OPEN' && (o.executionMode ?? 'PAPER') === 'PAPER'
          ),
          dailyPnlPct: dailyPnlRef.current,
          riskConfig: cur.riskConfig,
          circuitBreakerTripped: cur.circuitBreakerTripped,
        });
        const label =
          effectiveMarketType === 'FUTURES'
            ? effectiveFuturesAction === 'OPEN_LONG'
              ? `开多 ${effectiveLeverage}x`
              : effectiveFuturesAction === 'OPEN_SHORT'
                ? `开空 ${effectiveLeverage}x`
                : effectiveFuturesAction === 'CLOSE_LONG'
                  ? '平多'
                  : '平空'
            : finalReq.side === 'BUY'
              ? '买入'
              : '卖出';
        const isPendingLimit =
          finalReq.type === 'LIMIT' &&
          !shouldPaperLimitOrderFill({
            side: finalReq.side,
            limitPrice: finalReq.price,
            marketPrice: finalReq.referenceMarketPrice,
          });
        serverResult = {
          approved: riskCheck.approved,
          executed: riskCheck.approved,
          executionChannel: 'PAPER_SIM',
          clientOrderId: orderId,
          nativeSymbol: normalized.nativeSymbol,
          normalizedQty: finalReq.quantity,
          filledPrice: finalReq.price,
          fee: isPendingLimit ? 0 : normalized.totalEstimatedCost,
          status: !riskCheck.approved ? 'REJECTED' : isPendingLimit ? 'OPEN' : 'FILLED',
          rejectCode: riskCheck.approved ? undefined : riskCheck.code,
          marketType: effectiveMarketType,
          futuresAction: effectiveFuturesAction,
          leverage: effectiveLeverage,
          takeProfitPrice: finalReq.takeProfitPrice,
          stopLossPrice: finalReq.stopLossPrice,
          message: riskCheck.approved
            ? `[${isPendingLimit ? '模拟限价挂单' : '模拟撮合'}] ${label} ${finalReq.quantity} ${finalReq.symbol} @ ${finalReq.price.toFixed(getSymbolMeta(finalReq.symbol).precision)}`
            : riskCheck.reason,
        };
      }

      if (!serverResult.approved || !serverResult.executed) {
        const rejectedOrder: OrderRecord = {
          ...finalReq,
          id: orderId,
          clientOrderId: serverResult.clientOrderId,
          nativeSymbol: serverResult.nativeSymbol || normalized.nativeSymbol,
          executionChannel: serverResult.executionChannel,
          timestamp: now,
          notionalUsdt: notional,
          feeUsdt: 0,
          status: 'REJECTED',
          rejectReason: serverResult.message,
          venueMessage: serverResult.message,
        };
        const auditEvent: RiskAuditEvent = {
          id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
          timestamp: now,
          severity: 'BLOCK',
          rule: serverResult.rejectCode ?? 'EXECUTION_REJECTED',
          symbol: finalReq.symbol,
          detail: serverResult.message,
        };
        setState((prev) => ({
          ...prev,
          orders: [rejectedOrder, ...prev.orders].slice(0, 60),
          riskEvents: [auditEvent, ...prev.riskEvents].slice(0, 80),
        }));
        return {
          approved: false,
          message: serverResult.message,
          missingEnvVars: serverResult.missingEnvVars,
        };
      }

      const execPrice = serverResult.filledPrice > 0 ? serverResult.filledPrice : finalReq.price;
      const execQty = serverResult.normalizedQty > 0 ? serverResult.normalizedQty : finalReq.quantity;
      const execNotional = execQty * execPrice;
      const feeUsdt = serverResult.fee;

      const returnedProvenance = (
        serverResult as OrderExecuteResponse & { provenance?: TradeStrategyProvenance }
      ).provenance;
      const effectiveProvenance: TradeStrategyProvenance | undefined =
        returnedProvenance ??
        (finalReq.provenance
          ? {
              ...finalReq.provenance,
              clientOrderId: serverResult.clientOrderId || finalReq.provenance.clientOrderId,
              exchangeOrderId: serverResult.exchangeOrderId ?? finalReq.provenance.exchangeOrderId,
              filledEntryPrice: serverResult.status === 'FILLED' ? execPrice : undefined,
              status: serverResult.status === 'OPEN' ? 'OPEN' : 'ACTIVE',
            }
          : undefined);
      if (effectiveProvenance) {
        if (returnedProvenance) {
          setProvenanceRecords((prev) => {
            const next = [
              returnedProvenance,
              ...prev.filter((r) => r.id !== returnedProvenance.id),
            ].slice(0, 500);
            try {
              localStorage.setItem('quantdesk_trade_provenance_v1', JSON.stringify(next));
            } catch {
              // Ignore
            }
            return next;
          });
        } else {
          void handleUpsertProvenance(effectiveProvenance);
        }
      }

      const recordedOrder: OrderRecord = {
        ...finalReq,
        id: orderId,
        quantity: execQty,
        price: execPrice,
        nativeSymbol: serverResult.nativeSymbol || normalized.nativeSymbol,
        exchangeOrderId: serverResult.exchangeOrderId,
        clientOrderId: serverResult.clientOrderId,
        provenanceId: effectiveProvenance?.id,
        executionChannel: serverResult.executionChannel,
        venueMessage: serverResult.message,
        takeProfitPrice: serverResult.takeProfitPrice ?? finalReq.takeProfitPrice,
        stopLossPrice: serverResult.stopLossPrice ?? finalReq.stopLossPrice,
        takeProfitOrderId: serverResult.takeProfitOrderId,
        stopLossOrderId: serverResult.stopLossOrderId,
        protectiveLegs: serverResult.protectiveLegs,
        lifecycleState: serverResult.lifecycleState,
        planId: serverResult.planId ?? finalReq.planId,
        timestamp: now,
        notionalUsdt: execNotional,
        feeUsdt,
        status: serverResult.status,
      };

      const auditEvent: RiskAuditEvent = {
        id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
        timestamp: now,
        severity: 'INFO',
        rule:
          serverResult.executionChannel === 'PAPER_SIM'
            ? serverResult.status === 'OPEN'
              ? 'PAPER_LIMIT_OPEN'
              : 'PAPER_OMS_FILL'
            : `${serverResult.executionChannel}_ROUTED`,
        symbol: finalReq.symbol,
        detail: serverResult.message,
      };

      setState((prev) => {
        let nextCash = prev.cashUsdt;
        let nextFuturesCash = prev.futuresCashUsdt;
        const nextPositions = [...prev.positions];

        // Update local position ledger when filled
        if (serverResult.status === 'FILLED') {
          if (effectiveMarketType === 'FUTURES' && effectiveFuturesAction) {
            const targetSide: 'LONG' | 'SHORT' =
              effectiveFuturesAction === 'OPEN_SHORT' || effectiveFuturesAction === 'CLOSE_SHORT'
                ? 'SHORT'
                : 'LONG';
            const isOpening =
              effectiveFuturesAction === 'OPEN_LONG' || effectiveFuturesAction === 'OPEN_SHORT';
            const idx = nextPositions.findIndex(
              (p) => p.symbol === finalReq.symbol && p.side === targetSide
            );

            if (isOpening) {
              const marginUsed = execNotional / effectiveLeverage;
              if (serverResult.executionChannel === 'PAPER_SIM') {
                nextFuturesCash = Math.max(0, nextFuturesCash - (marginUsed + feeUsdt));
              }
              if (idx >= 0) {
                const existing = nextPositions[idx];
                const totalQty = existing.quantity + execQty;
                const avgEntry =
                  (existing.avgEntryPrice * existing.quantity + execPrice * execQty) / totalQty;
                const resolvedSl =
                  finalReq.stopLossPrice ??
                  (existing.stopLossPrice > 0
                    ? existing.stopLossPrice
                    : targetSide === 'SHORT'
                      ? avgEntry * (1 + prev.riskConfig.defaultStopLossPct / 100)
                      : avgEntry * (1 - prev.riskConfig.defaultStopLossPct / 100));
                const resolvedTp =
                  finalReq.takeProfitPrice ??
                  (existing.takeProfitPrice > 0
                    ? existing.takeProfitPrice
                    : targetSide === 'SHORT'
                      ? avgEntry * (1 - prev.riskConfig.defaultTakeProfitPct / 100)
                      : avgEntry * (1 + prev.riskConfig.defaultTakeProfitPct / 100));
                nextPositions[idx] = {
                  ...existing,
                  marketType: 'FUTURES',
                  leverage: effectiveLeverage,
                  quantity: totalQty,
                  avgEntryPrice: avgEntry,
                  stopLossPrice: resolvedSl,
                  takeProfitPrice: resolvedTp,
                };
              } else {
                nextPositions.push({
                  symbol: finalReq.symbol,
                  exchange: finalReq.exchange,
                  side: targetSide,
                  marketType: 'FUTURES',
                  leverage: effectiveLeverage,
                  quantity: execQty,
                  avgEntryPrice: execPrice,
                  stopLossPrice:
                    finalReq.stopLossPrice ??
                    (targetSide === 'SHORT'
                      ? execPrice * (1 + prev.riskConfig.defaultStopLossPct / 100)
                      : execPrice * (1 - prev.riskConfig.defaultStopLossPct / 100)),
                  takeProfitPrice:
                    finalReq.takeProfitPrice ??
                    (targetSide === 'SHORT'
                      ? execPrice * (1 - prev.riskConfig.defaultTakeProfitPct / 100)
                      : execPrice * (1 + prev.riskConfig.defaultTakeProfitPct / 100)),
                  openedAt: now,
                });
              }
            } else if (idx >= 0) {
              const existing = nextPositions[idx];
              const closedQty = Math.min(existing.quantity, execQty);
              const posLev = Math.max(1, existing.leverage ?? effectiveLeverage);
              const releasedMargin = (closedQty * existing.avgEntryPrice) / posLev;
              const realizedPnl =
                targetSide === 'SHORT'
                  ? (existing.avgEntryPrice - execPrice) * closedQty
                  : (execPrice - existing.avgEntryPrice) * closedQty;
              if (serverResult.executionChannel === 'PAPER_SIM') {
                nextFuturesCash = Math.max(0, nextFuturesCash + releasedMargin + realizedPnl - feeUsdt);
              }
              const remaining = existing.quantity - closedQty;
              if (remaining <= 1e-6) {
                nextPositions.splice(idx, 1);
              } else {
                nextPositions[idx] = { ...existing, quantity: remaining };
              }
            }
          } else {
            const idx = nextPositions.findIndex(
              (p) => p.symbol === finalReq.symbol && p.side === 'LONG'
            );
            if (finalReq.side === 'BUY') {
              if (serverResult.executionChannel === 'PAPER_SIM') {
                nextCash -= execNotional + feeUsdt;
              }
              const slPrice =
                finalReq.stopLossPrice ?? execPrice * (1 - prev.riskConfig.defaultStopLossPct / 100);
              const tpPrice =
                finalReq.takeProfitPrice ??
                execPrice * (1 + prev.riskConfig.defaultTakeProfitPct / 100);
              if (idx >= 0) {
                const existing = nextPositions[idx];
                const totalQty = existing.quantity + execQty;
                const avgEntry =
                  (existing.avgEntryPrice * existing.quantity + execPrice * execQty) / totalQty;
                nextPositions[idx] = {
                  ...existing,
                  quantity: totalQty,
                  avgEntryPrice: avgEntry,
                  stopLossPrice:
                    finalReq.stopLossPrice ??
                    (existing.stopLossPrice > 0
                      ? existing.stopLossPrice
                      : avgEntry * (1 - prev.riskConfig.defaultStopLossPct / 100)),
                  takeProfitPrice:
                    finalReq.takeProfitPrice ??
                    (existing.takeProfitPrice > 0
                      ? existing.takeProfitPrice
                      : avgEntry * (1 + prev.riskConfig.defaultTakeProfitPct / 100)),
                };
              } else {
                nextPositions.push({
                  symbol: finalReq.symbol,
                  exchange: finalReq.exchange,
                  side: 'LONG',
                  marketType: 'SPOT',
                  quantity: execQty,
                  avgEntryPrice: execPrice,
                  stopLossPrice: slPrice,
                  takeProfitPrice: tpPrice,
                  openedAt: now,
                });
              }
            } else {
              if (serverResult.executionChannel === 'PAPER_SIM') {
                nextCash += execNotional - feeUsdt;
              }
              if (idx >= 0) {
                const existing = nextPositions[idx];
                const remaining = existing.quantity - execQty;
                if (remaining <= 1e-6) {
                  nextPositions.splice(idx, 1);
                } else {
                  nextPositions[idx] = { ...existing, quantity: remaining };
                }
              }
            }
          }
        }

        return {
          ...prev,
          cashUsdt: nextCash,
          futuresCashUsdt: nextFuturesCash,
          positions: nextPositions,
          orders: [recordedOrder, ...prev.orders].slice(0, 60),
          riskEvents: [auditEvent, ...prev.riskEvents].slice(0, 80),
        };
      });

      if (serverResult.executionChannel !== 'PAPER_SIM') {
        void syncLiveAccount(finalReq.exchange);
        void refreshOrderPlans();
        window.setTimeout(() => {
          void syncLiveAccount(finalReq.exchange);
          void refreshOrderPlans();
        }, 1500);
      }

      return {
        approved: true,
        message: serverResult.message,
        planId: serverResult.planId ?? finalReq.planId,
        lifecycleState: serverResult.lifecycleState,
        protectionFailed: serverResult.protectionFailed,
        protectionVerified: serverResult.protectionVerified,
        protectiveLegs: serverResult.protectiveLegs,
        orderPlan: serverResult.orderPlan,
        stopLossOrderId: serverResult.stopLossOrderId,
        takeProfitOrderId: serverResult.takeProfitOrderId,
        exchangeOrderId: serverResult.exchangeOrderId,
      };
    },
    [adapters, executionMode, refreshOrderPlans, syncLiveAccount]
  );

  const handleCancelOrder = useCallback(
    async (order: OrderRecord): Promise<{ ok: boolean; message: string }> => {
      if (order.executionChannel === 'PAPER_SIM' || !order.exchangeOrderId) {
        const now = Math.floor(Date.now() / 1000);
        const msg = `[模拟撤单] 已撤销 ${order.symbol} @ ${order.price.toFixed(getSymbolMeta(order.symbol).precision)} 挂单`;
        const cancelEvent: RiskAuditEvent = {
          id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
          timestamp: now,
          severity: 'INFO',
          rule: 'ORDER_CANCELED',
          symbol: order.symbol,
          detail: msg,
        };
        setState((prev) => ({
          ...prev,
          orders: prev.orders.map((o) => (o.id === order.id ? { ...o, status: 'CANCELED' } : o)),
          riskEvents: [cancelEvent, ...prev.riskEvents].slice(0, 80),
        }));
        return { ok: true, message: msg };
      }

      const targetOrderId = order.exchangeOrderId ?? order.clientOrderId ?? order.id;
      try {
        const res = await fetch('/api/orders/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venueId: order.exchange,
            symbol: order.symbol,
            exchangeOrderId: targetOrderId,
            marketType: order.marketType,
            isConditional: order.isConditional,
            clientAlgoId: order.clientAlgoId ?? (order.isConditional ? order.clientOrderId : undefined),
          }),
        });
        const data = (await res.json()) as {
          ok: boolean;
          message: string;
          resolvedStatus?: 'CANCELED' | 'FILLED' | 'REJECTED';
          alreadyClosed?: boolean;
        };
        if (data.ok) {
          const nextStatus = data.resolvedStatus ?? 'CANCELED';
          const now = Math.floor(Date.now() / 1000);
          const cancelEvent: RiskAuditEvent = {
            id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
            timestamp: now,
            severity: 'INFO',
            rule: nextStatus === 'FILLED' ? 'ORDER_RECONCILED_FILLED' : 'ORDER_CANCELED',
            symbol: order.symbol,
            detail: data.message,
          };
          setState((prev) => ({
            ...prev,
            orders: prev.orders.map((o) =>
              o.id === order.id ? { ...o, status: nextStatus, venueMessage: data.message } : o
            ),
            riskEvents: [cancelEvent, ...prev.riskEvents].slice(0, 80),
          }));
          if (order.executionChannel) {
            void syncLiveAccount(order.exchange);
            window.setTimeout(() => {
              void syncLiveAccount(order.exchange);
            }, 1500);
          }
        }
        return data;
      } catch {
        return { ok: false, message: '撤单请求失败，请检查服务端连接。' };
      }
    },
    [syncLiveAccount]
  );

  const handleUpdatePositionTpSl = useCallback(
    (
      symbol: SymbolId,
      side: 'LONG' | 'SHORT',
      updates: { takeProfitPrice?: number | null; stopLossPrice?: number | null }
    ) => {
      const now = Math.floor(Date.now() / 1000);
      const precision = getSymbolMeta(symbol).precision;
      const key = `${symbol}::${side}`;

      setLiveTpSlOverrides((prev) => {
        const current = prev[key] ?? {};
        const nextEntry = {
          takeProfitPrice:
            updates.takeProfitPrice === null
              ? undefined
              : updates.takeProfitPrice !== undefined &&
                  Number.isFinite(updates.takeProfitPrice) &&
                  updates.takeProfitPrice > 0
                ? updates.takeProfitPrice
                : current.takeProfitPrice,
          stopLossPrice:
            updates.stopLossPrice === null
              ? undefined
              : updates.stopLossPrice !== undefined &&
                  Number.isFinite(updates.stopLossPrice) &&
                  updates.stopLossPrice > 0
                ? updates.stopLossPrice
                : current.stopLossPrice,
        };
        const next = { ...prev, [key]: nextEntry };
        try {
          localStorage.setItem('quantdesk_live_tpsl_v1', JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });

      setState((prev) => {
        const idx = prev.positions.findIndex((p) => p.symbol === symbol && p.side === side);
        const parts: string[] = [];
        if (updates.takeProfitPrice !== undefined) {
          parts.push(
            updates.takeProfitPrice === null
              ? '清除止盈'
              : `止盈 ${updates.takeProfitPrice.toFixed(precision)}`
          );
        }
        if (updates.stopLossPrice !== undefined) {
          parts.push(
            updates.stopLossPrice === null
              ? '清除止损'
              : `止损 ${updates.stopLossPrice.toFixed(precision)}`
          );
        }
        const auditEvent: RiskAuditEvent = {
          id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
          timestamp: now,
          severity: 'INFO',
          rule: 'TP_SL_UPDATED',
          symbol,
          detail: `已更新 ${symbol} (${side === 'SHORT' ? '空头' : '多头'}) 保护价位：${parts.join(' / ') || '无变更'}`,
        };
        if (idx < 0) {
          return {
            ...prev,
            riskEvents: [auditEvent, ...prev.riskEvents].slice(0, 80),
          };
        }
        const nextPositions = [...prev.positions];
        const existing = nextPositions[idx];
        nextPositions[idx] = {
          ...existing,
          takeProfitPrice:
            updates.takeProfitPrice === null
              ? 0
              : updates.takeProfitPrice !== undefined &&
                  Number.isFinite(updates.takeProfitPrice) &&
                  updates.takeProfitPrice > 0
                ? updates.takeProfitPrice
                : existing.takeProfitPrice,
          stopLossPrice:
            updates.stopLossPrice === null
              ? 0
              : updates.stopLossPrice !== undefined &&
                  Number.isFinite(updates.stopLossPrice) &&
                  updates.stopLossPrice > 0
                ? updates.stopLossPrice
                : existing.stopLossPrice,
        };
        return {
          ...prev,
          positions: nextPositions,
          riskEvents: [auditEvent, ...prev.riskEvents].slice(0, 80),
        };
      });
    },
    []
  );

  const handleClosePosition = (symbol: SymbolId, side?: 'LONG' | 'SHORT') => {
    const pos = state.positions.find((p) => p.symbol === symbol && (!side || p.side === side));
    if (!pos) return;
    const price = priceMap[symbol] ?? pos.avgEntryPrice;
    const isFutures = pos.marketType === 'FUTURES' || pos.side === 'SHORT' || isPerpetualSymbol(symbol);
    void executeOrder({
      symbol,
      exchange: pos.exchange,
      side: pos.side === 'SHORT' ? 'BUY' : 'SELL',
      type: 'MARKET',
      quantity: pos.quantity,
      price,
      marketType: isFutures ? 'FUTURES' : 'SPOT',
      futuresAction: isFutures ? (pos.side === 'SHORT' ? 'CLOSE_SHORT' : 'CLOSE_LONG') : undefined,
      leverage: pos.leverage,
      reduceOnly: isFutures,
      source: 'MANUAL',
    });
  };

  // Advisory study-only strategy alert: NEVER executes live or automated orders
  const handleGenerateStudyAlert = useCallback(
    (radarSignal?: RadarSignalItem | null): StrategyStudyAlert => {
      const alert = evaluateStrategyStudyAlert({
        symbol: state.activeSymbol,
        timeframe: radarSignal?.timeframe ?? state.activeTimeframe,
        candles,
        config: state.strategyConfig,
        stopLossPct: state.riskConfig.defaultStopLossPct,
        takeProfitPct: state.riskConfig.defaultTakeProfitPct,
        activeIndicators,
        radarSignal,
      });
    setStudyAlerts((prev) => [alert, ...prev].slice(0, 30));

    const auditEvent: RiskAuditEvent = {
      id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
      timestamp: alert.timestamp,
      severity: 'INFO',
      rule: 'STRATEGY_STUDY_ALERT',
      symbol: alert.symbol,
      detail: `[仅提醒·不实盘] ${alert.title}（共振度 ${alert.confluenceScore}% · ${
        alert.studySetup.riskRewardRatio > 0
          ? `参考 R:R 1:${alert.studySetup.riskRewardRatio}`
          : '观望不给目标'
      }）`,
    };
    setState((prev) => ({
      ...prev,
      riskEvents: [auditEvent, ...prev.riskEvents].slice(0, 80),
    }));
    return alert;
  }, [
    state.activeSymbol,
    state.activeTimeframe,
    candles,
    state.strategyConfig,
    state.riskConfig.defaultStopLossPct,
    state.riskConfig.defaultTakeProfitPct,
    activeIndicators,
  ]);

  // Strictly paper-only practice execution if the user manually opts to rehearse a study alert
  const handlePracticePaperSignal = useCallback(
    (alert: StrategyStudyAlert) => {
      const meta = getSymbolMeta(alert.symbol);
      const price = priceMap[alert.symbol] ?? alert.currentPrice ?? meta.basePrice;
      const existing = state.positions.find((p) => p.symbol === alert.symbol);
      if (alert.direction === 'SHORT_BIAS' && existing) {
        void executeOrder({
          symbol: alert.symbol,
          exchange: 'paper',
          side: 'SELL',
          type: 'MARKET',
          quantity: existing.quantity,
          price,
          source: 'AUTO_MA_STRATEGY',
          executionMode: 'PAPER',
        });
        return;
      }
      const notionalCap =
        state.riskConfig.maxOrderNotionalUsdt > 0
          ? state.riskConfig.maxOrderNotionalUsdt * 0.6
          : Number.POSITIVE_INFINITY;
      const targetNotional = Math.min(totalEquityUsdt * 0.06, notionalCap);
      const rawQty = price > 0 ? targetNotional / price : meta.lotSize;
      const qty =
        meta.lotSize >= 1
          ? Math.max(meta.lotSize, Math.floor(rawQty / meta.lotSize) * meta.lotSize)
          : Number(rawQty.toFixed(Math.max(meta.qtyPrecision, 3)));
      void executeOrder({
        symbol: alert.symbol,
        exchange: 'paper',
        side: 'BUY',
        type: 'MARKET',
        quantity: qty,
        price,
        source: 'AUTO_MA_STRATEGY',
        executionMode: 'PAPER',
      });
    },
    [priceMap, state.positions, state.riskConfig.maxOrderNotionalUsdt, totalEquityUsdt, executeOrder]
  );

  const handleTriggerKillSwitch = () => {
    const cur = stateRef.current;
    const now = Math.floor(Date.now() / 1000);
    let recoveredCash = cur.cashUsdt;
    let recoveredFuturesCash = cur.futuresCashUsdt;
    const flattenOrders: OrderRecord[] = [];

    for (const pos of cur.positions) {
      const mktPrice = priceMap[pos.symbol] ?? pos.avgEntryPrice;
      const notional = pos.quantity * mktPrice;
      const fee = notional * 0.0005;
      const isFutures = pos.marketType === 'FUTURES' || pos.side === 'SHORT';
      if (isFutures) {
        const lev = Math.max(1, pos.leverage ?? 1);
        const margin = (pos.quantity * pos.avgEntryPrice) / lev;
        const pnl =
          pos.side === 'SHORT'
            ? (pos.avgEntryPrice - mktPrice) * pos.quantity
            : (mktPrice - pos.avgEntryPrice) * pos.quantity;
        recoveredFuturesCash = Math.max(0, recoveredFuturesCash + margin + pnl - fee);
      } else {
        recoveredCash += notional - fee;
      }
      flattenOrders.push({
        id: `KS-${Math.floor(10000 + Math.random() * 89999)}`,
        symbol: pos.symbol,
        nativeSymbol: mapToNativeSymbol(pos.symbol, pos.exchange, isFutures ? 'FUTURES' : 'SPOT'),
        exchange: pos.exchange,
        side: pos.side === 'SHORT' ? 'BUY' : 'SELL',
        type: 'MARKET',
        marketType: isFutures ? 'FUTURES' : 'SPOT',
        futuresAction: isFutures ? (pos.side === 'SHORT' ? 'CLOSE_SHORT' : 'CLOSE_LONG') : undefined,
        leverage: pos.leverage,
        quantity: pos.quantity,
        price: mktPrice,
        notionalUsdt: notional,
        feeUsdt: fee,
        status: 'FILLED',
        source: 'KILL_SWITCH',
        timestamp: now,
      });
    }

    const cbEvent: RiskAuditEvent = {
      id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
      timestamp: now,
      severity: 'BLOCK',
      rule: 'KILL_SWITCH_TRIGGERED',
      symbol: 'SYSTEM',
      detail: `紧急熔断已激活：自动策略已停机，已跨通道强平 ${cur.positions.length} 个持仓头寸。`,
    };

    setState((prev) => ({
      ...prev,
      cashUsdt: recoveredCash,
      futuresCashUsdt: recoveredFuturesCash,
      positions: [],
      orders: [...flattenOrders, ...prev.orders].slice(0, 60),
      riskEvents: [cbEvent, ...prev.riskEvents].slice(0, 80),
      autoTradingEnabled: false,
      circuitBreakerTripped: true,
    }));
  };

  const handleResetCircuitBreaker = () => {
    const now = Math.floor(Date.now() / 1000);
    const resetEvent: RiskAuditEvent = {
      id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
      timestamp: now,
      severity: 'INFO',
      rule: 'CIRCUIT_BREAKER_CLEARED',
      symbol: 'SYSTEM',
      detail: '交易员已人工核验风险并解除全局熔断状态，允许重新委托。',
    };
    setState((prev) => ({
      ...prev,
      circuitBreakerTripped: false,
      riskEvents: [resetEvent, ...prev.riskEvents].slice(0, 80),
    }));
  };

  const openPaperSandbox = useCallback(() => {
    setStrategySubTab('paper-sandbox');
    setActiveTab('strategy');
  }, []);

  const handleResetPaperAccount = useCallback(() => {
    const now = Math.floor(Date.now() / 1000);
    const resetEvent: RiskAuditEvent = {
      id: `RSK-${Math.floor(1000 + Math.random() * 8999)}`,
      timestamp: now,
      severity: 'INFO',
      rule: 'PAPER_SANDBOX_RESET',
      symbol: 'PAPER',
      detail: '模拟盘沙盒已重置：$80,000 模拟现货 + $20,000 模拟合约（仅清空模拟持仓与模拟委托，实盘零影响）。',
    };
    setState((prev) => {
      const patch = buildPaperSandboxResetPatch(prev.orders, 80000, 20000);
      return {
        ...prev,
        ...patch,
        riskEvents: [resetEvent, ...prev.riskEvents].slice(0, 80),
      };
    });
  }, []);

  // ── Global AI Agent Copilot State & Tier-2 UI Collaboration ──────────────
  const [agentDrawerOpen, setAgentDrawerOpen] = useState(false);
  const [agentSeedRequest, setAgentSeedRequest] = useState<AgentSeedPromptRequest | null>(null);
  const [agentDirectiveEnvelope, setAgentDirectiveEnvelope] = useState<{
    id: string;
    directive: AgentUiDirective;
  } | null>(null);
  const [terminalAmbientPatch, setTerminalAmbientPatch] = useState<{
    selectedRegion?: AmbientWorkspaceContext['selectedRegion'];
    ticketDraft?: AmbientTicketDraft | null;
    activeRadarSignal?: AmbientWorkspaceContext['activeRadarSignal'];
  }>({});

  const openGlobalAgent = useCallback((prompt?: string, autoSend = true) => {
    setAgentDrawerOpen(true);
    if (prompt && prompt.trim()) {
      setAgentSeedRequest({
        id: `seed-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        prompt: prompt.trim(),
        autoSend,
      });
    }
  }, []);

  // Global Cmd/Ctrl + J shortcut to toggle QuantDesk Agent Copilot Drawer
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'j') {
        ev.preventDefault();
        setAgentDrawerOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleQuickSwitchStrategyMode = useCallback(
    (mode: StrategyMode, optionalFast?: number, optionalSlow?: number) => {
      const nextCfg = {
        ...getDefaultConfigForMode(mode),
        ...(optionalFast ? { fastPeriod: optionalFast } : {}),
        ...(optionalSlow ? { slowPeriod: optionalSlow } : {}),
      };
      setState((prev) => ({
        ...prev,
        strategyConfig: nextCfg,
      }));
    },
    []
  );

  const handleApplyAgentUiDirective = useCallback(
    (directive: AgentUiDirective) => {
      if (directive.type === 'PROPOSE_ACTION_CARD') {
        // Rendered interactively inside GlobalAgentCopilotDrawer; user clicks Project / Prefill / Alert buttons intentionally
        return;
      }
      if (directive.type === 'SWITCH_ACTIVE_STRATEGY') {
        const { strategyMode, timeframe, fastPeriod, slowPeriod } = directive.payload;
        const targetTf = timeframe ?? state.activeTimeframe;
        const slot =
          targetTf === '4h' || targetTf === '1d' || targetTf === '1w'
            ? 'LONG_TERM'
            : 'SHORT_TERM';
        setDeploymentStore((prev) => {
          const plugin = getStrategyPlugin(strategyMode);
          const existing = prev.presets.find((p) => p.config.strategyMode === strategyMode);
          if (existing) {
            return bindPresetToSlot(prev, slot, existing.id);
          }
          const created = upsertPresetAndBindSlot(prev, {
            name: `${plugin.shortName} · ${targetTf}`,
            strategyMode,
            config: getDefaultConfigForMode(strategyMode),
            bindSlot: slot,
          });
          return created.store;
        });
        handleQuickSwitchStrategyMode(strategyMode, fastPeriod, slowPeriod);
        return;
      }

      if (activeTab !== 'terminal' && !(activeTab === 'strategy' && strategySubTab === 'paper-sandbox')) {
        setActiveTab('terminal');
      }
      setAgentDirectiveEnvelope({
        id: `dir-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        directive,
      });
    },
    [activeTab, strategySubTab, state.activeTimeframe, handleQuickSwitchStrategyMode]
  );

  const ambientWorkspaceContext = useMemo<AmbientWorkspaceContext>(() => {
    const isPaperSandbox = activeTab === 'strategy' && strategySubTab === 'paper-sandbox';
    const wsMode: 'LIVE' | 'PAPER' = isPaperSandbox ? 'PAPER' : 'LIVE';
    const activeTicker = tickers[state.activeSymbol];
    const currentPrice =
      activeTicker?.price ?? structuralCandles[structuralCandles.length - 1]?.close ?? 0;
    const change24hPct = activeTicker?.change24hPct ?? 0;

    const resolvedScan = resolveDeployedStrategyForScan(
      deploymentStore,
      state.activeSymbol,
      state.activeTimeframe
    );
    const activeStrategyCfg = resolvedScan?.preset?.config ?? state.strategyConfig;
    const activeMode: StrategyMode = activeStrategyCfg.strategyMode ?? 'MA_ICT_CONFLUENCE';
    const activePlugin = getStrategyPlugin(activeMode);
    const liveBench =
      structuralCandles.length >= 40
        ? getActiveStrategyBenchmark(
            state.activeSymbol,
            state.activeTimeframe,
            structuralCandles,
            activeMode,
            activeStrategyCfg
          )
        : null;

    const saChartSummary = summarizeChartSentiment(anchoredSentimentEvents);
    const activeTelemetry =
      structuralCandles.length >= 15
        ? buildSymbolQuantTelemetry({
            symbol: state.activeSymbol,
            timeframe: state.activeTimeframe,
            candles: structuralCandles,
            livePrice: currentPrice,
            change24hPct,
            saCompositeScore:
              saChartSummary.totalCount > 0 ? saChartSummary.compositeScore : null,
            strategyConfig: activeStrategyCfg,
          })
        : null;

    const liveEq =
      wsMode === 'LIVE' && liveAccountSnapshot?.ok
        ? liveAccountSnapshot.totalEquityUsd ?? 0
        : totalEquityUsdt;
    const liveSpotCash =
      wsMode === 'LIVE' && liveAccountSnapshot?.ok
        ? liveAccountSnapshot.balances
            .filter((b) => b.category === 'CASH' || b.asset === 'USDT' || b.asset === 'USD')
            .reduce((s, b) => s + (b.usdValue ?? b.free), 0)
        : state.cashUsdt;
    const liveFutCash =
      wsMode === 'LIVE' && liveAccountSnapshot?.ok
        ? liveAccountSnapshot.futuresAvailableUsd ?? 0
        : state.futuresCashUsdt;

    const liveRemoteOpenOrders =
      wsMode === 'LIVE' && liveAccountSnapshot?.ok ? (liveAccountSnapshot.openOrders ?? []) : [];

    const positionsSummary =
      wsMode === 'LIVE' && liveAccountSnapshot?.ok
        ? (liveAccountSnapshot.positions ?? []).slice(0, 8).map((p) => {
            const pSide = (p.side === 'SHORT' ? 'SHORT' : 'LONG') as 'LONG' | 'SHORT';
            const prot = detectExchangeProtectionForPosition(liveRemoteOpenOrders, {
              symbol: p.symbol,
              side: pSide,
              avgEntryPrice: p.avgEntryPrice,
            });
            const overrideKey = `${p.symbol}::${pSide}`;
            const localSl = liveTpSlOverrides[overrideKey]?.stopLossPrice;
            const resolvedSl = localSl && localSl > 0 ? localSl : null;
            return {
              symbol: p.symbol,
              side: pSide,
              quantity: p.quantity,
              avgEntryPrice: p.avgEntryPrice,
              marketValueUsd: p.marketValue,
              leverage: p.leverage,
              hasStopLoss: Boolean(prot.hasStopLoss || (localSl && localSl > 0)),
              stopLossPrice: resolvedSl,
              unrealizedPnlUsd: p.unrealizedPnl,
              unrealizedPnlPct: p.unrealizedPnlPct,
            };
          })
        : state.positions.slice(0, 8).map((p) => {
            const mark = tickers[p.symbol]?.price ?? p.avgEntryPrice;
            const sign = p.side === 'SHORT' ? -1 : 1;
            const pnlUsd = Number(((mark - p.avgEntryPrice) * p.quantity * sign).toFixed(2));
            const pnlPct =
              p.avgEntryPrice > 0
                ? Number((((mark - p.avgEntryPrice) / p.avgEntryPrice) * 100 * sign).toFixed(2))
                : 0;
            return {
              symbol: p.symbol,
              side: p.side,
              quantity: p.quantity,
              avgEntryPrice: p.avgEntryPrice,
              marketValueUsd: Number((Math.abs(p.quantity) * mark).toFixed(2)),
              leverage: p.leverage,
              hasStopLoss: Boolean(p.stopLossPrice && p.stopLossPrice > 0),
              stopLossPrice: p.stopLossPrice && p.stopLossPrice > 0 ? p.stopLossPrice : null,
              unrealizedPnlUsd: pnlUsd,
              unrealizedPnlPct: pnlPct,
            };
          });

    const openOrdersSummary = state.orders
      .filter((o) => {
        if (o.status !== 'OPEN') return false;
        const isLiveOrd =
          o.executionChannel === 'LIVE_API' || o.executionChannel === 'TESTNET_API' || o.executionMode === 'LIVE';
        return wsMode === 'LIVE' ? isLiveOrd : !isLiveOrd;
      })
      .slice(0, 8)
      .map((o) => ({
        id: o.id,
        exchangeOrderId: o.exchangeOrderId,
        symbol: o.symbol,
        side: o.side,
        price: o.price,
        quantity: o.quantity,
        marketType: o.marketType,
        executionChannel: o.executionChannel,
      }));

    const levPreview = computeAccountTotalLeveragePreview({
      positions:
        wsMode === 'LIVE' && liveAccountSnapshot?.ok
          ? (liveAccountSnapshot.positions ?? []).map((p) => ({
              symbol: p.symbol,
              marketType: p.marketType,
              quantity: p.quantity,
              avgEntryPrice: p.avgEntryPrice,
              marketValue: p.marketValue,
            }))
          : state.positions.map((p) => ({
              symbol: p.symbol,
              marketType: p.marketType,
              quantity: p.quantity,
              avgEntryPrice: p.avgEntryPrice,
            })),
      openOrders: openOrdersSummary.map((o) => ({
        status: 'OPEN',
        marketType: o.marketType,
        side: o.side,
        quantity: o.quantity,
        price: o.price,
      })),
      newOrderNotionalUsd: 0,
      newOrderMarginUsd: 0,
      isNewOrderOpeningFutures: false,
      accountEquityUsd: liveEq,
      availableFuturesMarginUsd: liveFutCash,
      priceMap,
    });

    const nakedPositionCount = positionsSummary.filter((p) => !p.hasStopLoss).length;

    return {
      workspaceMode: wsMode,
      executionMode: wsMode,
      activeSymbol: state.activeSymbol,
      activeTimeframe: state.activeTimeframe,
      currentPrice,
      change24hPct,
      activeStrategy: {
        mode: activeMode,
        name: activePlugin.shortName,
        presetName: resolvedScan?.preset?.name,
        fastPeriod: activeStrategyCfg.fastPeriod,
        slowPeriod: activeStrategyCfg.slowPeriod,
        maType: activeStrategyCfg.maType,
        winRatePct: liveBench?.winRatePct,
        profitFactor: liveBench?.profitFactor,
        totalTrades: liveBench?.totalTrades,
        longWinRatePct: liveBench?.longWinRatePct,
        longProfitFactor: liveBench?.longProfitFactor,
        shortWinRatePct: liveBench?.shortWinRatePct,
        shortProfitFactor: liveBench?.shortProfitFactor,
      },
      telemetrySummary: activeTelemetry
        ? {
            dealingRangePct: activeTelemetry.structureAndVpvr.dealingRangePct,
            zone: activeTelemetry.structureAndVpvr.zone,
            ictBias: activeTelemetry.structureAndVpvr.ictBias,
            maAlignment: activeTelemetry.trendAndExtremes.maAlignment,
            zScore20: activeTelemetry.trendAndExtremes.zScore20,
            zScoreLabel: activeTelemetry.trendAndExtremes.zScoreLabel,
            keltnerState: activeTelemetry.trendAndExtremes.keltnerState,
            pocPrice: activeTelemetry.structureAndVpvr.pocPrice,
            nearestResistance: activeTelemetry.structureAndVpvr.nearestResistances[0]
              ? {
                  label: activeTelemetry.structureAndVpvr.nearestResistances[0].label,
                  price: activeTelemetry.structureAndVpvr.nearestResistances[0].price,
                  distancePct: activeTelemetry.structureAndVpvr.nearestResistances[0].distancePct,
                }
              : null,
            nearestSupport: activeTelemetry.structureAndVpvr.nearestSupports[0]
              ? {
                  label: activeTelemetry.structureAndVpvr.nearestSupports[0].label,
                  price: activeTelemetry.structureAndVpvr.nearestSupports[0].price,
                  distancePct: activeTelemetry.structureAndVpvr.nearestSupports[0].distancePct,
                }
              : null,
            anomalyTriggers: activeTelemetry.anomalyTriggers.slice(0, 4),
          }
        : null,
      strategyMatrixSummary: activeTelemetry
        ? activeTelemetry.strategyReferences.slice(0, 5).map((sr) => ({
            strategyMode: sr.strategyMode,
            shortName: sr.shortName,
            instantState: sr.instantState,
            longWinRatePct: sr.longWinRatePct,
            longProfitFactor: sr.longProfitFactor,
            shortWinRatePct: sr.shortWinRatePct,
            shortProfitFactor: sr.shortProfitFactor,
          }))
        : undefined,
      sentimentSummary: {
        eventCount: anchoredSentimentEvents.length,
        saCompositeScore: saChartSummary.totalCount > 0 ? saChartSummary.compositeScore : null,
        topHeadlines: anchoredSentimentEvents.slice(0, 3).map((ev) => ({
          title: ev.title,
          polarity: ev.baselinePolarity,
          isOpinion: ev.eventType === 'SUBSCRIBER_NOTE' || ev.eventType === 'ANALYSIS',
        })),
      },
      selectedRegion: terminalAmbientPatch.selectedRegion ?? null,
      ticketDraft: terminalAmbientPatch.ticketDraft ?? null,
      activeRadarSignal: terminalAmbientPatch.activeRadarSignal ?? null,
      portfolio: {
        totalEquityUsd: liveEq,
        availableCashUsd: liveSpotCash,
        futuresCashUsd: liveFutCash,
        totalEffectiveLeverage: levPreview.currentTotalLeverage,
        futuresNotionalUsd: levPreview.currentFuturesNotionalUsd,
        nakedPositionCount,
        positions: positionsSummary,
        openOrders: openOrdersSummary,
      },
    };
  }, [
    activeTab,
    strategySubTab,
    tickers,
    state.activeSymbol,
    state.activeTimeframe,
    state.strategyConfig,
    state.cashUsdt,
    state.futuresCashUsdt,
    state.positions,
    state.orders,
    structuralCandles,
    anchoredSentimentEvents,
    liveTpSlOverrides,
    priceMap,
    deploymentStore,
    liveAccountSnapshot,
    totalEquityUsdt,
    terminalAmbientPatch,
  ]);

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? '实时盯盘';

  return (
    <div className="min-h-screen qd-workbench-canvas text-[var(--qd-text)] flex flex-col">
      {/* Luxury Translucent Three-Zone Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--qd-border)] bg-[var(--qd-header-bg)] backdrop-blur-xl shrink-0">
        <div className="h-12 md:h-13 px-3 md:px-4 lg:px-6 flex items-center justify-between gap-2 md:gap-6">
          <a
            href="#terminal"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('terminal');
            }}
            className="text-[15px] md:text-base font-bold tracking-tight text-[var(--qd-text)] whitespace-nowrap shrink-0 flex items-center gap-2 group"
          >
            <span
              className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-[var(--qd-accent-soft)] border border-[var(--qd-accent)]/35 transition-transform duration-200 group-hover:scale-105"
              aria-hidden="true"
            >
              <span className="h-2 w-2 rounded-[2px] bg-[var(--qd-accent)]" />
            </span>
            <span className="tracking-[-0.02em]">QuantDesk</span>
          </a>

          <nav
            aria-label="主功能导航"
            className="hidden md:flex items-center gap-6"
          >
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative py-3.5 text-[13.5px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'text-[var(--qd-text)]'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  <span>{item.label}</span>
                  {active && <SlidingTabUnderline layoutId="app-desktop-nav-underline" />}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
            <motion.button
              type="button"
              data-testid="global-agent-trigger"
              whileHover={{ y: -0.5 }}
              whileTap={{ scale: 0.96 }}
              transition={SPRING_TACTILE}
              onClick={() => setAgentDrawerOpen((v) => !v)}
              title="打开 ✨ AI 决策官 (Cmd/Ctrl + J)"
              className={`inline-flex items-center gap-1.5 h-9 md:h-8 px-2.5 md:px-3 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                agentDrawerOpen
                  ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                  : 'qd-card-surface text-[var(--qd-text)] hover:border-[var(--qd-accent)]/50'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--qd-accent-text)]" />
              <span>AI 决策官</span>
              <span className="hidden lg:inline text-[10px] font-mono text-[var(--qd-text-muted)]">
                ⌘J
              </span>
            </motion.button>
            <ThemeSwitcher />
            {state.circuitBreakerTripped ? (
              <motion.button
                type="button"
                data-solid-cta="true"
                whileHover={{ y: -0.5 }}
                whileTap={{ scale: 0.96 }}
                transition={SPRING_TACTILE}
                onClick={handleResetCircuitBreaker}
                className="inline-flex items-center gap-1.5 h-9 md:h-8 px-2.5 md:px-3 rounded-xl bg-[var(--qd-up)] hover:opacity-90 text-xs font-semibold text-white transition-opacity whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="sm:hidden">解除</span>
                <span className="hidden sm:inline">解除熔断</span>
              </motion.button>
            ) : (
              <motion.button
                type="button"
                data-solid-cta="true"
                whileHover={{ y: -0.5 }}
                whileTap={{ scale: 0.96 }}
                transition={SPRING_TACTILE}
                onClick={handleTriggerKillSwitch}
                className="inline-flex items-center gap-1.5 h-9 md:h-8 px-2.5 md:px-3 rounded-xl bg-[var(--qd-down)] hover:opacity-90 text-xs font-semibold text-white transition-opacity whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
              >
                <AlertOctagon className="h-3.5 w-3.5" />
                <span className="sm:hidden">熔断</span>
                <span className="hidden sm:inline">紧急熔断平仓</span>
              </motion.button>
            )}
          </div>
        </div>
      </header>

      {state.circuitBreakerTripped && (
        <div
          role="alert"
          className="px-4 md:px-6 py-2.5 bg-rose-950/75 border-b border-rose-500/40 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200"
        >
          <span>
            全局风控熔断已激活：自动下单引擎已停机，新开仓委托将被风控网关自动拦截。
          </span>
          <button
            type="button"
            onClick={handleResetCircuitBreaker}
            className="underline font-semibold text-white hover:text-emerald-300"
          >
            确认解除熔断
          </button>
        </div>
      )}

      <main className="flex-1 flex flex-col min-h-0 pb-16 md:pb-0" aria-label={activeNavLabel}>
        <WorkbenchViewTransition viewKey={activeTab}>
        {activeTab === 'terminal' && (
          <MarketTerminalView
            workspaceMode="LIVE"
            activeSymbol={state.activeSymbol}
            activeTimeframe={state.activeTimeframe}
            activeExchange={state.activeExchange}
            catalogSymbols={catalogSymbols}
            executionMode="LIVE"
            executionStatus={executionStatus}
            adapters={adapters}
            tickers={tickers}
            candles={candles}
            backtestPreview={backtestPreview}
            strategyConfig={state.strategyConfig}
            riskConfig={state.riskConfig}
            positions={state.positions}
            orders={state.orders}
            riskEvents={state.riskEvents}
            cashUsdt={state.cashUsdt}
            futuresCashUsdt={state.futuresCashUsdt}
            totalEquityUsdt={totalEquityUsdt}
            dailyPnlPct={dailyPnlPct}
            liveAccountSnapshot={liveAccountSnapshot}
            syncingLiveAccount={syncingLiveAccount}
            syncState={syncState}
            lastSyncedAt={lastSyncedAt}
            lastSyncLatencyMs={lastSyncLatencyMs}
            syncError={syncError}
            orderPlans={orderPlans}
            onRefreshOrderPlans={refreshOrderPlans}
            liveTradeHistory={liveTradeHistory}
            loadingLiveTrades={loadingLiveTrades}
            manualCostOverrides={manualCostOverrides}
            onSyncLiveAccount={syncLiveAccount}
            onRefreshLiveTrades={() => {
              if (liveAccountSnapshot?.ok) {
                void fetchLiveTradesForSymbol(liveAccountSnapshot.venueId, state.activeSymbol);
              }
            }}
            onSetManualCost={handleSetManualCost}
            autoTradingEnabled={state.autoTradingEnabled}
            circuitBreakerTripped={state.circuitBreakerTripped}
            dataSource={dataSource}
            sentimentEvents={anchoredSentimentEvents}
            sentimentMeta={saMeta}
            loadingSentiment={loadingSentiment}
            analyzingEventId={analyzingEventId}
            analysisError={analysisError}
            onRefreshSentiment={() =>
              void fetchSentimentForSymbol(state.activeSymbol, enabledSentimentProviders, true)
            }
            onAnalyzeSentimentEvent={handleAnalyzeSentimentEvent}
            onAddSubscriberNote={handleAddSubscriberNote}
            onSelectSymbol={(s) => setState((prev) => ({ ...prev, activeSymbol: s }))}
            onSelectRemoteHit={handleSelectRemoteHit}
            onSelectTimeframe={(tf) => setState((prev) => ({ ...prev, activeTimeframe: tf }))}
            onSelectExchange={(id) => setState((prev) => ({ ...prev, activeExchange: id }))}
            onChangeExecutionMode={setExecutionMode}
            onToggleAutoTrading={() =>
              setState((prev) => ({ ...prev, autoTradingEnabled: !prev.autoTradingEnabled }))
            }
            activeIndicators={activeIndicators}
            aiModelPreset={aiModelPreset}
            studyAlerts={studyAlerts}
            onToggleIndicator={handleToggleIndicator}
            onResetIndicators={handleResetIndicators}
            onChangeAiModelPreset={setAiModelPreset}
            onGenerateStudyAlert={handleGenerateStudyAlert}
            onClearStudyAlerts={() => setStudyAlerts([])}
            onPracticePaperSignal={handlePracticePaperSignal}
            onSubmitOrder={executeOrder}
            onCancelOrder={handleCancelOrder}
            onClosePosition={handleClosePosition}
            provenanceRecords={provenanceRecords}
            onUpsertProvenance={handleUpsertProvenance}
            onUpdateProvenance={handleUpdateProvenance}
            liveTpSlOverrides={liveTpSlOverrides}
            onUpdatePositionTpSl={handleUpdatePositionTpSl}
            onOpenAccount={(presetDir?: WalletTransferDirection) => {
              setAccountPresetDirection(presetDir ?? null);
              setAccountInitialSection(presetDir ? 'wallet' : 'pnl');
              setActiveTab('account');
            }}
            onOpenAccountSettings={() => {
              setAccountPresetDirection(null);
              setAccountInitialSection('settings');
              setActiveTab('account');
            }}
            onOpenGateway={() => {
              setGatewaySubTab('venues');
              setActiveTab('exchanges');
            }}
            onOpenSentimentGateway={() => {
              setGatewaySubTab('sentiment');
              setActiveTab('exchanges');
            }}
            onOpenAlertPushSettings={() => {
              setGatewaySubTab('alerts_push');
              setActiveTab('exchanges');
            }}
            onOpenPaperSandbox={openPaperSandbox}
            deploymentStore={deploymentStore}
            onChangeDeploymentStore={setDeploymentStore}
            onOpenGlobalAgent={openGlobalAgent}
            onQuickSwitchStrategyMode={handleQuickSwitchStrategyMode}
            agentDirectiveEnvelope={agentDirectiveEnvelope}
            onConsumeAgentDirective={() => setAgentDirectiveEnvelope(null)}
            onSyncAgentTerminalPatch={setTerminalAmbientPatch}
            onOpenBacktestWithPreset={(presetId?: string) => {
              setFocusBacktestPresetId(presetId ?? null);
              setStrategySubTab('ma-backtest');
              setActiveTab('strategy');
            }}
          />
        )}

        {activeTab === 'account' && (
          <AccountAssetsView
            executionMode={executionMode}
            executionStatus={executionStatus}
            liveAccountSnapshot={liveAccountSnapshot}
            syncingLiveAccount={syncingLiveAccount}
            paperSpotCashUsdt={state.cashUsdt}
            paperFuturesCashUsdt={state.futuresCashUsdt}
            paperTotalEquityUsdt={totalEquityUsdt}
            paperPositions={state.positions}
            paperOrders={state.orders}
            prices={priceMap}
            transferHistory={state.transferHistory ?? []}
            liveTransferHistory={liveTransferHistory}
            loadingTransferHistory={loadingTransferHistory}
            livePnlLedger={livePnlLedger}
            loadingPnlLedger={loadingPnlLedger}
            pnlLookbackDays={pnlLookbackDays}
            onChangePnlLookbackDays={setPnlLookbackDays}
            onRefreshPnlLedger={fetchLivePnlLedger}
            presetDirection={accountPresetDirection}
            initialSection={accountInitialSection}
            onSyncLiveAccount={syncLiveAccount}
            onRefreshTransferHistory={fetchLiveTransferHistory}
            onExecuteTransfer={handleExecuteWalletTransfer}
            onJumpToSymbol={(sym) => {
              setState((prev) => ({ ...prev, activeSymbol: sym }));
              setActiveTab('terminal');
            }}
            onOpenGateway={() => {
              setGatewaySubTab('venues');
              setActiveTab('exchanges');
            }}
            onOpenPaperSandbox={openPaperSandbox}
            riskConfig={state.riskConfig}
            onSaveRiskConfig={(cfg: RiskConfig) =>
              setState((prev) => ({ ...prev, riskConfig: cfg }))
            }
          />
        )}

        {activeTab === 'strategy' && (
          <StrategyBacktestView
            activeSymbol={state.activeSymbol}
            activeTimeframe={state.activeTimeframe}
            catalogSymbols={catalogSymbols}
            candles={candles}
            strategyConfig={state.strategyConfig}
            deploymentStore={deploymentStore}
            onChangeDeploymentStore={setDeploymentStore}
            focusPresetId={focusBacktestPresetId}
            onConsumeFocusPreset={() => setFocusBacktestPresetId(null)}
            backtestKlineLimit={backtestKlineLimit}
            onChangeBacktestKlineLimit={setBacktestKlineLimit}
            activeSubTab={strategySubTab}
            onChangeSubTab={setStrategySubTab}
            onSelectSymbol={(s) => setState((prev) => ({ ...prev, activeSymbol: s }))}
            onSelectTimeframe={(tf) => setState((prev) => ({ ...prev, activeTimeframe: tf }))}
            onApplyStrategyConfig={(cfg: MaStrategyConfig) =>
              setState((prev) => ({ ...prev, strategyConfig: cfg }))
            }
            onOpenGlobalAgent={openGlobalAgent}
            paperSandboxNode={
              <div className="flex-1 flex flex-col min-h-0">
                <PaperSandboxHeader
                  totalEquityUsdt={totalEquityUsdt}
                  spotCashUsdt={state.cashUsdt}
                  futuresCashUsdt={state.futuresCashUsdt}
                  positionCount={state.positions.length}
                  onExecutePaperTransfer={({ direction, amount }) =>
                    handleExecuteWalletTransfer({
                      mode: 'PAPER',
                      venueId: 'paper',
                      direction,
                      asset: 'USDT',
                      amount,
                    })
                  }
                  onResetPaperAccount={handleResetPaperAccount}
                />
                <MarketTerminalView
                  workspaceMode="PAPER"
                  activeSymbol={state.activeSymbol}
                  activeTimeframe={state.activeTimeframe}
                  activeExchange="paper"
                  catalogSymbols={catalogSymbols}
                  executionMode="PAPER"
                  executionStatus={executionStatus}
                  adapters={adapters}
                  tickers={tickers}
                  candles={candles}
                  backtestPreview={backtestPreview}
                  strategyConfig={state.strategyConfig}
                  riskConfig={state.riskConfig}
                  positions={state.positions}
                  orders={state.orders}
                  riskEvents={state.riskEvents}
                  cashUsdt={state.cashUsdt}
                  futuresCashUsdt={state.futuresCashUsdt}
                  totalEquityUsdt={totalEquityUsdt}
                  dailyPnlPct={dailyPnlPct}
                  liveAccountSnapshot={null}
                  syncingLiveAccount={false}
                  liveTradeHistory={null}
                  loadingLiveTrades={false}
                  manualCostOverrides={manualCostOverrides}
                  onSyncLiveAccount={syncLiveAccount}
                  onRefreshLiveTrades={() => {}}
                  onSetManualCost={handleSetManualCost}
                  autoTradingEnabled={state.autoTradingEnabled}
                  circuitBreakerTripped={state.circuitBreakerTripped}
                  dataSource={dataSource}
                  sentimentEvents={anchoredSentimentEvents}
                  sentimentMeta={saMeta}
                  loadingSentiment={loadingSentiment}
                  analyzingEventId={analyzingEventId}
                  analysisError={analysisError}
                  onRefreshSentiment={() =>
                    void fetchSentimentForSymbol(state.activeSymbol, enabledSentimentProviders, true)
                  }
                  onAnalyzeSentimentEvent={handleAnalyzeSentimentEvent}
                  onAddSubscriberNote={handleAddSubscriberNote}
                  onSelectSymbol={(s) => setState((prev) => ({ ...prev, activeSymbol: s }))}
                  onSelectRemoteHit={handleSelectRemoteHit}
                  onSelectTimeframe={(tf) => setState((prev) => ({ ...prev, activeTimeframe: tf }))}
                  onSelectExchange={() => {}}
                  onToggleAutoTrading={() =>
                    setState((prev) => ({ ...prev, autoTradingEnabled: !prev.autoTradingEnabled }))
                  }
                  activeIndicators={activeIndicators}
                  aiModelPreset={aiModelPreset}
                  studyAlerts={studyAlerts}
                  onToggleIndicator={handleToggleIndicator}
                  onResetIndicators={handleResetIndicators}
                  onChangeAiModelPreset={setAiModelPreset}
                  onGenerateStudyAlert={handleGenerateStudyAlert}
                  onClearStudyAlerts={() => setStudyAlerts([])}
                  onPracticePaperSignal={handlePracticePaperSignal}
                  onSubmitOrder={executeOrder}
                  onCancelOrder={handleCancelOrder}
                  onClosePosition={handleClosePosition}
                  provenanceRecords={provenanceRecords}
                  onUpsertProvenance={handleUpsertProvenance}
                  onUpdateProvenance={handleUpdateProvenance}
                  liveTpSlOverrides={liveTpSlOverrides}
                  onUpdatePositionTpSl={handleUpdatePositionTpSl}
                  onOpenAccountSettings={() => {
                    setAccountPresetDirection(null);
                    setAccountInitialSection('settings');
                    setActiveTab('account');
                  }}
                  onOpenGateway={() => {
                    setGatewaySubTab('venues');
                    setActiveTab('exchanges');
                  }}
                  onOpenSentimentGateway={() => {
                    setGatewaySubTab('sentiment');
                    setActiveTab('exchanges');
                  }}
                  onOpenAlertPushSettings={() => {
                    setGatewaySubTab('alerts_push');
                    setActiveTab('exchanges');
                  }}
                  deploymentStore={deploymentStore}
                  onChangeDeploymentStore={setDeploymentStore}
                  onOpenGlobalAgent={openGlobalAgent}
                  onQuickSwitchStrategyMode={handleQuickSwitchStrategyMode}
                  agentDirectiveEnvelope={agentDirectiveEnvelope}
                  onConsumeAgentDirective={() => setAgentDirectiveEnvelope(null)}
                  onSyncAgentTerminalPatch={setTerminalAmbientPatch}
                  onOpenBacktestWithPreset={(presetId?: string) => {
                    setFocusBacktestPresetId(presetId ?? null);
                    setStrategySubTab('ma-backtest');
                  }}
                />
              </div>
            }
          />
        )}

        {activeTab === 'exchanges' && (
          <ExchangeGatewayView
            key={gatewaySubTab}
            adapters={adapters}
            activeExchange={state.activeExchange}
            executionStatus={executionStatus}
            sentimentProviders={sentimentProviders}
            enabledSentimentProviders={enabledSentimentProviders}
            initialSubTab={gatewaySubTab}
            onSelectExchange={(id: ExchangeId) =>
              setState((prev) => ({ ...prev, activeExchange: id }))
            }
            onToggleSentimentProvider={handleToggleSentimentProvider}
            onRefreshStatus={refreshExecutionStatus}
            onAccountSynced={setLiveAccountSnapshot}
            onJumpToTerminal={() => setActiveTab('terminal')}
            onOpenAgentDrawer={() => setAgentDrawerOpen(true)}
          />
        )}

        {activeTab === 'risk' && (
          <RiskControlView
            riskConfig={state.riskConfig}
            riskEvents={state.riskEvents}
            positions={state.positions}
            totalEquityUsdt={totalEquityUsdt}
            dailyPnlPct={dailyPnlPct}
            circuitBreakerTripped={state.circuitBreakerTripped}
            prices={priceMap}
            liveAccountSnapshot={liveAccountSnapshot}
            onSaveRiskConfig={(cfg: RiskConfig) =>
              setState((prev) => ({ ...prev, riskConfig: cfg }))
            }
            onTriggerKillSwitch={handleTriggerKillSwitch}
            onResetCircuitBreaker={handleResetCircuitBreaker}
          />
        )}

        {activeTab === 'architecture' && <ArchitectureView />}
        </WorkbenchViewTransition>
      </main>

      {/* Native Mobile Fixed Bottom Tab Bar (< md only, thumb-zone ergonomic navigation) */}
      <nav
        aria-label="移动端底部主导航"
        data-testid="mobile-bottom-nav"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-[var(--qd-border)] bg-[var(--qd-header-bg)] backdrop-blur-xl pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-5 h-14 items-center">
          {(
            [
              { id: 'terminal' as WorkspaceTab, label: '盯盘', icon: Activity },
              { id: 'account' as WorkspaceTab, label: '资产', icon: Wallet },
              { id: 'strategy' as WorkspaceTab, label: '回测', icon: FlaskConical },
              { id: 'exchanges' as WorkspaceTab, label: '网关', icon: Plug },
              { id: 'risk' as WorkspaceTab, label: '风控', icon: ShieldAlert },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`relative flex flex-col items-center justify-center min-h-[44px] h-full gap-0.5 transition-colors cursor-pointer ${
                  active
                    ? 'text-[var(--qd-accent-text)]'
                    : 'text-[var(--qd-text-muted)] active:text-[var(--qd-text)]'
                }`}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute top-0 inset-x-4 h-[2px] rounded-full bg-[var(--qd-accent)]"
                  />
                )}
                <Icon className="h-[19px] w-[19px]" strokeWidth={active ? 2.25 : 1.8} />
                <span className={`text-[10.5px] leading-none tracking-tight ${active ? 'font-semibold' : 'font-medium'}`}>
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      <GlobalAgentCopilotDrawer
        open={agentDrawerOpen}
        onClose={() => setAgentDrawerOpen(false)}
        ambientContext={ambientWorkspaceContext}
        seedRequest={agentSeedRequest}
        onConsumeSeedRequest={() => setAgentSeedRequest(null)}
        onApplyUiDirective={handleApplyAgentUiDirective}
        onCancelOrderApproved={({ orderId }) => {
          const target = state.orders.find((o) => o.id === orderId || o.exchangeOrderId === orderId);
          if (target) {
            void handleCancelOrder(target);
          }
        }}
        onOpenModelGateway={() => {
          setGatewaySubTab('ai_models');
          setActiveTab('exchanges');
        }}
      />
    </div>
  );
}
