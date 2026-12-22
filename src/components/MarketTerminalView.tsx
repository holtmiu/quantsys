import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  BellOff,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Expand,
  History,
  LayoutPanelLeft,
  Link2,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  Radar,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Group, Panel, type PanelImperativeHandle } from 'react-resizable-panels';
import { TradingViewChart } from './TradingViewChart';
import { SentimentLayerPanel } from './SentimentLayerPanel';
import { SymbolQuickSwitcher } from './SymbolQuickSwitcher';
import { ImmersiveChartOverlay } from './ImmersiveChartOverlay';
import { ChartAiCopilotPlugin } from './ChartAiCopilotPlugin';
import { IndicatorSelectorModal } from './IndicatorSelectorModal';
import { RightRadarAlertsDock } from './RightRadarAlertsDock';
import { RadarStrategyConfigDrawer } from './RadarStrategyConfigDrawer';
import { BindStrategyModal, type BindStrategyTarget } from './BindStrategyModal';
import { ProtectPositionModal, type ProtectPositionTarget } from './ProtectPositionModal';
import { OrderBlotterCenter } from './OrderBlotterCenter';
import { PortfolioRiskBar } from './PortfolioRiskBar';
import { TradePlanDetailModal } from './TradePlanDetailModal';
import { OrderDeviationStrip } from './OrderDeviationStrip';
import { OrderBookPanel } from './OrderBookPanel';
import type { OrderBookKeyLevel } from '../quant/orderBook';
import { ResizableSplitter } from './ui/resizable-splitter';
import {
  buildLiveScenarioDecision,
  evaluateEntryDeviation,
  inferSignalMarketType,
  isExactInstrumentAndMarketMatch,
  validateProductSelectionChange,
  validateTicketPrefillAndSubmit,
  type EntryDeviationEvaluation,
  type ExecutionStyle,
  type HoldingIntent,
  type ScenarioDecisionSnapshot,
} from '../quant/scenarioDecision';
import {
  createFourFactLedgerRecord,
  loadBatch1ReviewState,
  saveBatch1ReviewState,
  type Batch1ReviewDataset,
  type PostHocAnnotation,
  type RawPositionFillInput,
  type StoredBatch1ReviewState,
  type UserDecisionIntent,
} from '../quant/roundTripReview';
import {
  buildStrictReviewFillsFromSyncedTrades,
  buildVerifiedRealPriceMap,
  computeCanonicalActiveOpenOrders,
  generateOrderPlanId,
  isConditionalProtectiveOrder,
  reconcilePlansAgainstExchange,
} from '../quant/orderLifecycle';
import {
  computePortfolioRiskSnapshot,
  computeSharedPlanSplitAllocation,
  estimateOrderRiskMetrics,
} from '../quant/portfolioRisk';
import {
  EASE_OUT_EXPO,
  LiveTickValue,
  SPRING_SNAPPY,
  SPRING_TACTILE,
  SlidingTabPill,
  SlidingTabUnderline,
} from './ui/motion-primitives';
import {
  CHART_SPLIT_MAX_PCT,
  CHART_SPLIT_MIN_PCT,
  DEFAULT_CHART_SPLIT_PCT,
  LEFT_SIDEBAR_COLLAPSED_PX,
  LEFT_SIDEBAR_EXPANDED_PX,
  LEFT_SIDEBAR_MAX_PX,
  LEFT_SIDEBAR_MIN_PX,
  RIGHT_SIDEBAR_COLLAPSED_PX,
  RIGHT_SIDEBAR_EXPANDED_PX,
  RIGHT_SIDEBAR_MAX_PX,
  RIGHT_SIDEBAR_MIN_PX,
  applyTerminalLayoutPreset,
  clampNumber,
  getEffectiveChartSplitPct,
  getEffectiveImmersiveRightWidthPx,
  getEffectiveLeftWidthPx,
  getEffectiveRightWidthPx,
  isDefaultTerminalLayout,
  loadSidebarLayout,
  saveSidebarLayout,
  toggleSidebarSide,
  type SidebarLayoutState,
  type TerminalLayoutPresetId,
} from '../lib/sidebarLayout';
import { StrategyHorseRacePopover } from './StrategyHorseRacePopover';
import type {
  AgentUiDirective,
  AmbientTicketDraft,
  AmbientWorkspaceContext,
} from '../quant/agentKit/types';
import { STRATEGY_MODE_LABELS } from '../quant/backtest';
import {
  DEFAULT_RADAR_SYMBOLS,
  DEFAULT_RADAR_THRESHOLDS,
  MAINSTREAM_US_RADAR_SYMBOLS,
  countActiveRadarBadgeSignals,
  isEquitySessionClosed,
  isTradableRadarSymbol,
  normalizeBalanceAssetToRadarSymbol,
} from '../quant/radarEngine';
import {
  createDefaultDeploymentStore,
  resolveEffectiveRiskBudgetPct,
  type StrategyDeploymentStore,
} from '../quant/strategies/deploymentStore';
import {
  buildWorkspaceHeldSymbolSet,
  filterAdaptersForWorkspace,
  filterOrdersForWorkspace,
  resolveWorkspaceAccountEquityUsd,
  resolveWorkspaceEffectiveVenue,
  validateWorkspaceOrderBoundary,
  type TerminalWorkspaceMode,
} from '../quant/workspaceIsolation';
import { evaluateOrderGuardianAlerts } from '../quant/orderGuardian';
import {
  buildPlanAlertsFromProjection,
  buildProjectionFromRadarSignal,
  createPriceAlert,
  evaluatePriceAlerts,
  isSignalActionableForOrder,
  loadPersistedPriceAlerts,
  rearmPriceAlert,
  resolveSignalActionability,
  savePersistedPriceAlerts,
} from '../quant/priceAlerts';
import {
  createServerPriceAlert,
  deleteServerPriceAlert,
  fetchNotificationSettings,
  fetchServerAlertEvents,
  fetchServerPriceAlerts,
  fetchWorkerHealth,
  migrateLocalPriceAlertsToServer,
  patchServerPriceAlert,
} from '../lib/priceAlertClient';
import {
  ALL_TIMEFRAMES,
  ASSET_CLASS_LABELS,
  SYMBOLS,
  getSymbolMeta,
  inferSymbolMeta,
  isPerpetualSymbol,
  type SymbolMeta,
} from '../quant/marketGenerator';
import {
  POSITION_ACTION_META,
  anchorTradeFillsToCandles,
  convertPaperOrdersToFills,
} from '../quant/positionCost';
import { getAdjacentSymbol, searchSymbols } from '../quant/symbolSearch';
import { evaluateFreqtradeProtections, validateOrderRisk } from '../quant/risk';
import {
  classifyRiskRewardSeverity,
  computeBlendedTpSlSummary,
  computePresetTpSlPrice,
  resolveOpeningDirection,
  resolveSingleOrderTpFallback,
  validateTpSlLevels,
} from '../quant/tpSl';
import {
  computeExecutableOrderPlan,
  evaluateTicketBalance,
  getActiveWalletAvailableUsd,
  getExchangeMinNotionalUsd,
  roundQtyDown,
  type WalletBalancesContext,
} from '../quant/orderSizing';
import { evaluateDerivativesAndNewsOverlay } from '../quant/derivativesOverlay';
import {
  isCashOrStableBalance,
  isEarnAssetBalance,
  partitionLiveAccountHoldings,
} from '../quant/livePositionFilter';
import { summarizeChartSentiment } from '../quant/sentiment';
import { calculateATR } from '../quant/indicators';
import { resolveTokenizedEquityAnchor } from '../quant/equityAnchor';
import {
  getCompatibleVenuesForSymbol,
  isBinanceTradFiUsSymbol,
  mapToBinanceFuturesSymbol,
  normalizeVenueOrder,
  resolveBinanceTokenizedSpotAlternative,
} from '../quant/venues';
import {
  loadPersistedChartDrawings,
  savePersistedChartDrawings,
  type ChartDrawing,
} from '../quant/chartScale';
import {
  SHORT_STRATEGY_LABELS,
  buildProjectionFromProvenance,
  buildProvenanceClientOrderId,
  computeAccountTotalLeveragePreview,
  createTradeProvenanceRecord,
  detectExchangeProtectionForPosition,
  doesPositionMatchSymbol,
  findMatchingLiveFuturesPositions,
  matchProvenanceForOrder,
  matchProvenanceForPosition,
  mergeExecutedOrdersIntoPositionFills,
  normalizeBaseAsset,
} from '../quant/provenance';
import type {
  AnchoredSentimentEvent,
  AnchoredTradeFill,
  AssetClass,
  BacktestResult,
  Candle,
  ChartAiModelPreset,
  ChartAiPriceLevel,
  ChartIndicatorId,
  ChartPriceAlert,
  ChartQuickOrderIntent,
  ChartRadarPlanProjection,
  ChartSelectedRegion,
  DerivativesSentimentSnapshot,
  ExchangeAdapterInfo,
  ExchangeId,
  ExecutionMode,
  ExecutionStatusPayload,
  FuturesMarginMode,
  FuturesOrderAction,
  LiveAccountSnapshot,
  MarketDataSource,
  MarketSearchHit,
  MarketTicker,
  MarketType,
  MaStrategyConfig,
  OrderLifecycleState,
  OrderPlanRecord,
  OrderRecord,
  OrderRequest,
  OrderSide,
  OrderType,
  PositionRecord,
  ProtectiveOrderLeg,
  ProvenanceHealthReport,
  RadarHoldingInput,
  RadarScanResult,
  RadarSignalItem,
  RadarThresholds,
  RadarTicketPrefill,
  RiskAuditEvent,
  RiskConfig,
  StrategyMode,
  StrategyStudyAlert,
  SymbolId,
  SymbolTradeHistoryPayload,
  SyncHealthState,
  Timeframe,
  TradeStrategyProvenance,
  AlertTriggerEvent,
  AlertWorkerHealthSnapshot,
  NotificationChannelRuntimeStatus,
  PriceAlertConfirmMode,
  PriceAlertSessionFilter,
  VenueBalanceItem,
  VenueOpenOrderItem,
  WalletTransferDirection,
} from '../quant/types';

interface MarketTerminalViewProps {
  activeSymbol: SymbolId;
  activeTimeframe: Timeframe;
  activeExchange: ExchangeId;
  catalogSymbols: SymbolMeta[];
  executionMode: ExecutionMode;
  executionStatus: ExecutionStatusPayload | null;
  adapters: ExchangeAdapterInfo[];
  tickers: Record<SymbolId, MarketTicker>;
  candles: Candle[];
  backtestPreview: BacktestResult;
  strategyConfig: MaStrategyConfig;
  riskConfig: RiskConfig;
  positions: PositionRecord[];
  orders: OrderRecord[];
  riskEvents: RiskAuditEvent[];
  cashUsdt: number;
  futuresCashUsdt: number;
  totalEquityUsdt: number;
  dailyPnlPct: number;
  liveAccountSnapshot: LiveAccountSnapshot | null;
  syncingLiveAccount: boolean;
  syncState?: SyncHealthState;
  lastSyncedAt?: number | null;
  lastSyncLatencyMs?: number | null;
  syncError?: string | null;
  orderPlans?: OrderPlanRecord[];
  onRefreshOrderPlans?: () => Promise<void> | void;
  liveTradeHistory: SymbolTradeHistoryPayload | null;
  loadingLiveTrades: boolean;
  manualCostOverrides: Record<string, number>;
  liveTpSlOverrides?: Record<string, { takeProfitPrice?: number; stopLossPrice?: number }>;
  onSyncLiveAccount: (venueId?: ExchangeId) => void;
  onRefreshLiveTrades: () => void;
  onSetManualCost: (symbolOrAsset: string, price: number | null) => void;
  onUpdatePositionTpSl?: (
    symbol: SymbolId,
    side: 'LONG' | 'SHORT',
    updates: { takeProfitPrice?: number | null; stopLossPrice?: number | null }
  ) => void;
  autoTradingEnabled: boolean;
  circuitBreakerTripped: boolean;
  dataSource: MarketDataSource;
  sentimentEvents: AnchoredSentimentEvent[];
  sentimentMeta: {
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
  };
  loadingSentiment: boolean;
  analyzingEventId: string | null;
  analysisError: string | null;
  onRefreshSentiment: () => void;
  onAnalyzeSentimentEvent: (ev: AnchoredSentimentEvent) => void;
  onAddSubscriberNote: (note: {
    title: string;
    summary: string;
    publishedAt: number;
    author: string;
    quantRating: string;
  }) => void;
  onSelectSymbol: (s: SymbolId) => void;
  onSelectRemoteHit: (hit: MarketSearchHit) => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onSelectExchange: (id: ExchangeId) => void;
  onChangeExecutionMode?: (mode: ExecutionMode) => void;
  onToggleAutoTrading: () => void;
  activeIndicators: ChartIndicatorId[];
  aiModelPreset: ChartAiModelPreset;
  studyAlerts: StrategyStudyAlert[];
  onToggleIndicator: (id: ChartIndicatorId) => void;
  onResetIndicators: () => void;
  onChangeAiModelPreset: (preset: ChartAiModelPreset) => void;
  onGenerateStudyAlert: (radarSignal?: RadarSignalItem | null) => StrategyStudyAlert;
  onClearStudyAlerts: () => void;
  onPracticePaperSignal: (alert: StrategyStudyAlert) => void;
  onSubmitOrder: (
    req: OrderRequest
  ) => Promise<{
    approved: boolean;
    message: string;
    missingEnvVars?: string[];
    planId?: string;
    lifecycleState?: OrderLifecycleState;
    protectionFailed?: boolean;
    protectionVerified?: boolean;
    protectiveLegs?: ProtectiveOrderLeg[];
    orderPlan?: OrderPlanRecord;
    stopLossOrderId?: string;
    takeProfitOrderId?: string;
    exchangeOrderId?: string;
  }>;
  onCancelOrder: (order: OrderRecord) => Promise<{ ok: boolean; message: string }>;
  onClosePosition: (symbol: SymbolId, side?: 'LONG' | 'SHORT') => void;
  provenanceRecords?: TradeStrategyProvenance[];
  onUpsertProvenance?: (record: TradeStrategyProvenance) => Promise<void> | void;
  onUpdateProvenance?: (id: string, patch: Partial<TradeStrategyProvenance>) => Promise<void> | void;
  onOpenAccount?: (presetDir?: WalletTransferDirection) => void;
  onOpenAccountSettings?: () => void;
  onOpenGateway: () => void;
  onOpenSentimentGateway: () => void;
  onOpenAlertPushSettings?: () => void;
  deploymentStore?: StrategyDeploymentStore;
  onChangeDeploymentStore?: (next: StrategyDeploymentStore) => void;
  onOpenBacktestWithPreset?: (presetId?: string) => void;
  /** Strict workspace isolation boundary: LIVE (main terminal) vs PAPER (isolated sandbox in Backtest Lab) */
  workspaceMode?: TerminalWorkspaceMode;
  onOpenPaperSandbox?: () => void;
  onOpenGlobalAgent?: (prompt?: string, autoSend?: boolean) => void;
  onQuickSwitchStrategyMode?: (mode: StrategyMode) => void;
  agentDirectiveEnvelope?: { id: string; directive: AgentUiDirective } | null;
  onConsumeAgentDirective?: () => void;
  onSyncAgentTerminalPatch?: (patch: {
    selectedRegion?: AmbientWorkspaceContext['selectedRegion'];
    ticketDraft?: AmbientTicketDraft | null;
    activeRadarSignal?: AmbientWorkspaceContext['activeRadarSignal'];
  }) => void;
}

const TIMEFRAMES: Timeframe[] = ALL_TIMEFRAMES;
const FAVORITES_STORAGE_KEY = 'quantdesk_favorite_symbols_v1';
const RADAR_SYMBOLS_STORAGE_KEY = 'quantdesk_radar_symbols_v1';
const RADAR_US_CORE_SEED_KEY = 'quantdesk_radar_us_core_v2_seeded';
const DEFAULT_FAVORITES: SymbolId[] = [
  'BTC/USDT',
  'NVDA.US',
  'AVGO.US',
  'AAPL.US',
  'MSFT.US',
  'TSLA.US',
  '600519.SH',
];

function loadFavoriteSymbols(): SymbolId[] {
  if (typeof window === 'undefined') return DEFAULT_FAVORITES;
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return DEFAULT_FAVORITES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SymbolId[]) : DEFAULT_FAVORITES;
  } catch {
    return DEFAULT_FAVORITES;
  }
}

function loadRadarSymbols(): SymbolId[] {
  if (typeof window === 'undefined') return DEFAULT_RADAR_SYMBOLS;
  try {
    const raw = window.localStorage.getItem(RADAR_SYMBOLS_STORAGE_KEY);
    const seededUsCore = window.localStorage.getItem(RADAR_US_CORE_SEED_KEY) === '1';
    if (!raw) {
      window.localStorage.setItem(RADAR_US_CORE_SEED_KEY, '1');
      return DEFAULT_RADAR_SYMBOLS;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_RADAR_SYMBOLS;
    const filtered = (parsed as string[]).filter((s) => isTradableRadarSymbol(s)) as SymbolId[];
    if (filtered.length === 0) return DEFAULT_RADAR_SYMBOLS;
    if (!seededUsCore) {
      const merged = Array.from(new Set<SymbolId>([...filtered, ...MAINSTREAM_US_RADAR_SYMBOLS]));
      window.localStorage.setItem(RADAR_SYMBOLS_STORAGE_KEY, JSON.stringify(merged));
      window.localStorage.setItem(RADAR_US_CORE_SEED_KEY, '1');
      return merged;
    }
    return filtered;
  } catch {
    return DEFAULT_RADAR_SYMBOLS;
  }
}

function playRadarChime() {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.11);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.28);
  } catch {
    // Ignore autoplay restriction errors
  }
}

export function MarketTerminalView({
  activeSymbol,
  activeTimeframe,
  activeExchange,
  catalogSymbols,
  executionMode,
  executionStatus,
  adapters,
  tickers,
  candles,
  backtestPreview,
  strategyConfig,
  riskConfig,
  positions,
  orders,
  riskEvents,
  cashUsdt,
  futuresCashUsdt,
  totalEquityUsdt,
  dailyPnlPct,
  liveAccountSnapshot,
  syncingLiveAccount,
  syncState = 'IDLE',
  lastSyncedAt = null,
  lastSyncLatencyMs = null,
  syncError = null,
  orderPlans = [],
  onRefreshOrderPlans,
  liveTradeHistory,
  loadingLiveTrades,
  manualCostOverrides,
  liveTpSlOverrides = {},
  onSyncLiveAccount,
  onRefreshLiveTrades,
  onSetManualCost,
  onUpdatePositionTpSl,
  autoTradingEnabled,
  circuitBreakerTripped,
  dataSource,
  sentimentEvents,
  sentimentMeta,
  loadingSentiment,
  analyzingEventId,
  analysisError,
  onRefreshSentiment,
  onAnalyzeSentimentEvent,
  onAddSubscriberNote,
  onSelectSymbol,
  onSelectRemoteHit,
  onSelectTimeframe,
  onSelectExchange,
  onToggleAutoTrading,
  activeIndicators,
  aiModelPreset,
  studyAlerts,
  onToggleIndicator,
  onResetIndicators,
  onChangeAiModelPreset,
  onGenerateStudyAlert,
  onClearStudyAlerts,
  onPracticePaperSignal,
  onSubmitOrder,
  onCancelOrder,
  onClosePosition,
  provenanceRecords = [],
  onUpsertProvenance,
  onOpenAccount,
  onOpenAccountSettings,
  onOpenGateway,
  onOpenSentimentGateway,
  onOpenAlertPushSettings,
  deploymentStore: externalDeploymentStore,
  onChangeDeploymentStore,
  onOpenBacktestWithPreset,
  workspaceMode = 'LIVE',
  onOpenPaperSandbox,
  onOpenGlobalAgent,
  onQuickSwitchStrategyMode,
  agentDirectiveEnvelope,
  onConsumeAgentDirective,
  onSyncAgentTerminalPatch,
}: MarketTerminalViewProps) {
  const effectiveExecutionMode: ExecutionMode = workspaceMode;
  const isLiveWorkspace = workspaceMode === 'LIVE';
  const isPaperWorkspace = workspaceMode === 'PAPER';
  const [fallbackDeploymentStore, setFallbackDeploymentStore] = useState<StrategyDeploymentStore>(
    () => createDefaultDeploymentStore()
  );
  const deploymentStore = externalDeploymentStore ?? fallbackDeploymentStore;
  const handleChangeDeploymentStore = onChangeDeploymentStore ?? setFallbackDeploymentStore;
  const globalRiskBudgetPct = resolveEffectiveRiskBudgetPct(
    deploymentStore.globalOverlays,
    activeTimeframe
  );
  const [strategyDrawerOpen, setStrategyDrawerOpen] = useState(false);

  const [assetFilter, setAssetFilter] = useState<'ALL' | 'FAVORITES' | AssetClass>('ALL');
  const [watchlistQuery, setWatchlistQuery] = useState('');
  const [watchlistRemoteHits, setWatchlistRemoteHits] = useState<MarketSearchHit[]>([]);
  const [searchingWatchlistRemote, setSearchingWatchlistRemote] = useState(false);
  const [favorites, setFavorites] = useState<SymbolId[]>(() => loadFavoriteSymbols());
  const [recentSymbols, setRecentSymbols] = useState<SymbolId[]>([activeSymbol]);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [immersiveMode, setImmersiveMode] = useState(false);
  const [immersiveRightPanel, setImmersiveRightPanel] = useState<'order' | 'orderbook' | 'radar' | null>(null);
  const [immersiveDockHost, setImmersiveDockHost] = useState<HTMLDivElement | null>(null);
  const [indicatorModalOpen, setIndicatorModalOpen] = useState(false);
  const [brushMode, setBrushMode] = useState(false);
  const [selectedRegion, setSelectedRegion] = useState<ChartSelectedRegion | null>(null);
  const [aiPluginOpen, setAiPluginOpen] = useState(false);
  const [externalAiPrompt, setExternalAiPrompt] = useState<{ id: string; text: string } | null>(
    null
  );
  const [inspectedCandleTime, setInspectedCandleTime] = useState<number | null>(null);
  const [pinnedPriceLevel, setPinnedPriceLevel] = useState<ChartAiPriceLevel | null>(null);
  const [chartDrawingsBySymbol, setChartDrawingsBySymbol] = useState<
    Record<string, ChartDrawing[]>
  >(() => loadPersistedChartDrawings());
  const handleChangeChartDrawings = useCallback(
    (updater: (prev: Record<string, ChartDrawing[]>) => Record<string, ChartDrawing[]>) => {
      setChartDrawingsBySymbol((prev) => {
        const next = updater(prev);
        savePersistedChartDrawings(next);
        return next;
      });
    },
    []
  );
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [blotterTab, setBlotterTab] = useState<
    'positions' | 'fills' | 'orders' | 'sentiment' | 'signals' | 'alerts'
  >('positions');

  // Batch 1: Unified Scenario Decision state (single source of truth across Radar, K-Line dock & Order Preview)
  const [scenarioStyle, setScenarioStyle] = useState<ExecutionStyle>('LEFT_PROBE');
  const [scenarioHoldingIntent, setScenarioHoldingIntent] = useState<HoldingIntent>('INTRADAY');
  const [orderDeviationIntent, setOrderDeviationIntent] = useState<UserDecisionIntent>('UNSPECIFIED');
  const [independentIdeaMode, setIndependentIdeaMode] = useState<boolean>(false);
  const [batch1ReviewState, setBatch1ReviewState] = useState<StoredBatch1ReviewState>(() =>
    loadBatch1ReviewState()
  );

  // Unified Right-Side Workspace Dock ('order' = Order Ticket | 'orderbook' = Live Order Book | 'radar' = Radar & Price Alerts)
  const [rightDockTab, setRightDockTab] = useState<'order' | 'orderbook' | 'radar'>('order');
  const [sidebarLayout, setSidebarLayout] = useState<SidebarLayoutState>(() => loadSidebarLayout());
  // Freeze initial layout values for react-resizable-panels defaultSize so live drags never re-register panels
  const initialSidebarLayoutRef = useRef<SidebarLayoutState>(sidebarLayout);
  const sidebarLayoutRef = useRef<SidebarLayoutState>(sidebarLayout);
  sidebarLayoutRef.current = sidebarLayout;
  const leftPanelRef = useRef<PanelImperativeHandle | null>(null);
  const rightPanelRef = useRef<PanelImperativeHandle | null>(null);
  const chartPanelRef = useRef<PanelImperativeHandle | null>(null);
  const blotterPanelRef = useRef<PanelImperativeHandle | null>(null);

  // Focused mobile/tablet (< xl) workspace tab state (keeps desktop 1440px 3-column grid untouched)
  const [mobileSection, setMobileSection] = useState<
    'chart' | 'orderbook' | 'radar' | 'order' | 'blotter' | 'watchlist'
  >('chart');
  const [isXlViewport, setIsXlViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1280px)').matches : true
  );
  const [isMobileSm, setIsMobileSm] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 639px)').matches : false
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const xlMq = window.matchMedia('(min-width: 1280px)');
    const smMq = window.matchMedia('(max-width: 639px)');
    const syncVp = () => {
      setIsXlViewport(xlMq.matches);
      setIsMobileSm(smMq.matches);
    };
    syncVp();
    xlMq.addEventListener('change', syncVp);
    smMq.addEventListener('change', syncVp);
    return () => {
      xlMq.removeEventListener('change', syncVp);
      smMq.removeEventListener('change', syncVp);
    };
  }, []);

  const handleSelectMobileSection = useCallback(
    (section: 'chart' | 'orderbook' | 'radar' | 'order' | 'blotter' | 'watchlist') => {
      setMobileSection(section);
      if (section === 'order') setRightDockTab('order');
      if (section === 'orderbook') setRightDockTab('orderbook');
      if (section === 'radar') setRightDockTab('radar');
      if (section === 'chart') {
        window.setTimeout(() => window.dispatchEvent(new Event('resize')), 60);
      }
    },
    []
  );

  useEffect(() => {
    saveSidebarLayout(sidebarLayout);
  }, [sidebarLayout]);

  const handleToggleSidebar = useCallback(
    (side: 'left' | 'right') => {
      const next = toggleSidebarSide(sidebarLayoutRef.current, side);
      sidebarLayoutRef.current = next;
      setSidebarLayout(next);
      if (isXlViewport) {
        if (side === 'left') {
          if (next.leftCollapsed) {
            leftPanelRef.current?.collapse();
          } else {
            leftPanelRef.current?.expand();
            leftPanelRef.current?.resize(getEffectiveLeftWidthPx(next));
          }
        } else {
          if (next.rightCollapsed) {
            rightPanelRef.current?.collapse();
          } else {
            rightPanelRef.current?.expand();
            rightPanelRef.current?.resize(getEffectiveRightWidthPx(next));
          }
        }
      }
    },
    [isXlViewport]
  );

  const handleApplyLayoutPreset = useCallback(
    (preset: TerminalLayoutPresetId) => {
      const next = applyTerminalLayoutPreset(preset);
      setSidebarLayout(next);
      if (isXlViewport) {
        if (next.leftCollapsed) {
          leftPanelRef.current?.collapse();
        } else {
          leftPanelRef.current?.expand();
          leftPanelRef.current?.resize(getEffectiveLeftWidthPx(next));
        }
        if (next.rightCollapsed) {
          rightPanelRef.current?.collapse();
        } else {
          rightPanelRef.current?.expand();
          rightPanelRef.current?.resize(getEffectiveRightWidthPx(next));
        }
        chartPanelRef.current?.resize(`${getEffectiveChartSplitPct(next)}%`);
      }
    },
    [isXlViewport]
  );

  const handleResetLeftWidth = useCallback(() => {
    leftPanelRef.current?.expand();
    leftPanelRef.current?.resize(LEFT_SIDEBAR_EXPANDED_PX);
    setSidebarLayout((prev) => ({
      ...prev,
      leftCollapsed: false,
      leftWidthPx: LEFT_SIDEBAR_EXPANDED_PX,
    }));
  }, []);

  const handleResetRightWidth = useCallback(() => {
    rightPanelRef.current?.expand();
    rightPanelRef.current?.resize(RIGHT_SIDEBAR_EXPANDED_PX);
    setSidebarLayout((prev) => ({
      ...prev,
      rightCollapsed: false,
      rightWidthPx: RIGHT_SIDEBAR_EXPANDED_PX,
    }));
  }, []);

  const handleResetChartSplit = useCallback(() => {
    chartPanelRef.current?.resize(`${DEFAULT_CHART_SPLIT_PCT}%`);
    setSidebarLayout((prev) => ({
      ...prev,
      chartSplitPct: DEFAULT_CHART_SPLIT_PCT,
    }));
  }, []);

  const handleChangeImmersiveRightWidthPx = useCallback((px: number) => {
    setSidebarLayout((prev) =>
      prev.immersiveRightWidthPx === px ? prev : { ...prev, immersiveRightWidthPx: px }
    );
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === '[') {
        e.preventDefault();
        handleToggleSidebar('left');
      } else if (e.key === ']') {
        e.preventDefault();
        if (immersiveMode) {
          setImmersiveRightPanel((prev) => (prev ? null : rightDockTab));
        } else {
          handleToggleSidebar('right');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [immersiveMode, rightDockTab, handleToggleSidebar]);

  const openRightDockTab = useCallback(
    (tab: 'order' | 'orderbook' | 'radar') => {
      setRightDockTab(tab);
      setMobileSection(tab === 'radar' ? 'radar' : tab === 'orderbook' ? 'orderbook' : 'order');
      const prev = sidebarLayoutRef.current;
      if (prev.rightCollapsed) {
        const next = { ...prev, rightCollapsed: false };
        sidebarLayoutRef.current = next;
        setSidebarLayout(next);
        if (isXlViewport && !immersiveMode) {
          rightPanelRef.current?.expand();
          rightPanelRef.current?.resize(getEffectiveRightWidthPx(prev));
        }
      }
      if (immersiveMode) {
        setImmersiveRightPanel(tab);
      }
    },
    [immersiveMode, isXlViewport]
  );

  const handleToggleImmersivePanel = useCallback(
    (panel: 'order' | 'orderbook' | 'radar') => {
      if (immersiveRightPanel === panel) {
        setImmersiveRightPanel(null);
      } else {
        setRightDockTab(panel);
        setImmersiveRightPanel(panel);
      }
    },
    [immersiveRightPanel]
  );

  const handleSelectImmersivePanel = useCallback((panel: 'order' | 'orderbook' | 'radar') => {
    setRightDockTab(panel);
    setImmersiveRightPanel(panel);
  }, []);

  // Automated Multi-Symbol Strategy Radar + Interactive Price Alerts state
  const [radarAutoEnabled, setRadarAutoEnabled] = useState<boolean>(true);
  const [radarSyncChartTf, setRadarSyncChartTf] = useState<boolean>(true);
  const [radarTimeframe, setRadarTimeframe] = useState<Timeframe>('1h');
  const [radarIntervalSec] = useState<number>(30);
  const [radarThresholds] = useState<RadarThresholds>(DEFAULT_RADAR_THRESHOLDS);
  const [radarSoundEnabled, setRadarSoundEnabled] = useState<boolean>(false);
  const [radarMonitoredSymbols, setRadarMonitoredSymbols] = useState<SymbolId[]>(() =>
    loadRadarSymbols()
  );
  const [radarResult, setRadarResult] = useState<RadarScanResult | null>(null);
  const [radarScanning, setRadarScanning] = useState<boolean>(false);
  const [projectedPlan, setProjectedPlan] = useState<ChartRadarPlanProjection | null>(null);
  const [priceAlerts, setPriceAlerts] = useState<ChartPriceAlert[]>(() =>
    loadPersistedPriceAlerts()
  );
  const [serverAlertEvents, setServerAlertEvents] = useState<AlertTriggerEvent[]>([]);
  const [workerHealth, setWorkerHealth] = useState<AlertWorkerHealthSnapshot | null>(null);
  const [notificationRuntimeStatus, setNotificationRuntimeStatus] =
    useState<NotificationChannelRuntimeStatus | null>(null);
  const seenServerEventIdsRef = useRef<Set<string>>(new Set());
  const prevPricesRef = useRef<Record<string, number>>({});
  const [liveAlertToast, setLiveAlertToast] = useState<{
    id: string;
    kind: 'PRICE_ALERT' | 'RADAR_RISK' | 'PROFIT_PROTECT' | 'STRIKE_ZONE' | 'ORDER_GUARDIAN';
    symbol: SymbolId;
    title: string;
    detail: string;
    targetPrice?: number;
    side?: OrderSide;
    cancelOrderId?: string;
  } | null>(null);
  const [radarPrefill, setRadarPrefill] = useState<RadarTicketPrefill | null>(null);
  const lastTopAlertIdRef = useRef<string | null>(null);
  const lastGuardianAlertIdRef = useRef<string | null>(null);

  // Live-derived chart projection: always syncs from the latest radarResult scan
  // so the chart banner NEVER freezes on a stale Bid/Ask or score snapshot!
  const effectiveProjectedPlan = useMemo<ChartRadarPlanProjection | null>(() => {
    if (!projectedPlan) return null;
    const signals = radarResult?.signals ?? [];
    const sameSym = signals.filter((s) => s.symbol === projectedPlan.symbol);
    if (sameSym.length === 0) return projectedPlan;
    const isAddZoneProj = projectedPlan.title.includes('补仓') || projectedPlan.id.includes('ADD');
    const exactMatch =
      sameSym.find((s) => s.id === projectedPlan.id) ??
      sameSym.find(
        (s) =>
          s.timeframe === projectedPlan.timeframe &&
          (s.kind === 'ADD_ZONE_READY') === isAddZoneProj
      ) ??
      sameSym.find((s) => s.timeframe === projectedPlan.timeframe) ??
      sameSym[0];
    if (exactMatch) {
      return buildProjectionFromRadarSignal(exactMatch) ?? projectedPlan;
    }
    return projectedPlan;
  }, [projectedPlan, radarResult]);

  useEffect(() => {
    savePersistedPriceAlerts(priceAlerts);
  }, [priceAlerts]);

  // Idempotent migration of legacy browser-local alerts + periodic sync of server alerts, events, and worker heartbeat
  useEffect(() => {
    let active = true;

    const syncFromServer = async (isInitial: boolean) => {
      try {
        if (isInitial) {
          const localSeed = loadPersistedPriceAlerts();
          if (localSeed.length > 0) {
            await migrateLocalPriceAlertsToServer(localSeed).catch(() => null);
          }
        }
        const [alertsRes, eventsList, healthRes, notifRes] = await Promise.all([
          fetchServerPriceAlerts().catch(() => null),
          fetchServerAlertEvents(50).catch(() => null),
          fetchWorkerHealth().catch(() => null),
          fetchNotificationSettings().catch(() => null),
        ]);
        if (!active) return;

        if (alertsRes?.ok && Array.isArray(alertsRes.alerts)) {
          setPriceAlerts((prev) => {
            const serverIds = new Set(alertsRes.alerts.map((a) => a.id));
            const unsyncedLocals = prev.filter(
              (a) => a.syncState === 'LOCAL' && !serverIds.has(a.id)
            );
            return [...alertsRes.alerts, ...unsyncedLocals].slice(0, 80);
          });
        }

        if (Array.isArray(eventsList)) {
          setServerAlertEvents(eventsList);
          if (isInitial) {
            for (const ev of eventsList) {
              seenServerEventIdsRef.current.add(ev.eventId);
            }
          } else {
            const fresh = eventsList.filter(
              (ev) => !seenServerEventIdsRef.current.has(ev.eventId)
            );
            for (const ev of fresh) {
              seenServerEventIdsRef.current.add(ev.eventId);
            }
            if (fresh.length > 0) {
              const latest = fresh[0];
              setLiveAlertToast({
                id: `srv-ev-${latest.eventId}`,
                kind: 'PRICE_ALERT',
                symbol: latest.symbol,
                title: `服务端触价命中 · ${latest.contractSymbol}`,
                detail: `${latest.direction === 'ABOVE' ? '上穿' : '下穿'} ${latest.threshold} · 触发价 ${latest.triggerPrice} · 北京 ${latest.beijingTime}`,
                targetPrice: latest.threshold,
                side: latest.direction === 'BELOW' ? 'BUY' : 'SELL',
              });
            }
          }
        }

        if (healthRes?.ok && healthRes.worker) {
          setWorkerHealth(healthRes.worker);
        }
        if (notifRes?.runtimeStatus) {
          setNotificationRuntimeStatus(notifRes.runtimeStatus);
        } else if (healthRes?.ok && healthRes.runtimeStatus) {
          setNotificationRuntimeStatus(healthRes.runtimeStatus);
        }
      } catch {
        // Keep local alerts available if server temporarily unreachable
      }
    };

    void syncFromServer(true);
    const timer = window.setInterval(() => {
      void syncFromServer(false);
    }, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!liveAlertToast) return;
    const timer = window.setTimeout(() => setLiveAlertToast(null), 7000);
    return () => window.clearTimeout(timer);
  }, [liveAlertToast]);

  useEffect(() => {
    if (!radarSyncChartTf) return;
    if (
      activeTimeframe === '5m' ||
      activeTimeframe === '15m' ||
      activeTimeframe === '1h' ||
      activeTimeframe === '4h' ||
      activeTimeframe === '1d'
    ) {
      setRadarTimeframe((cur) => (cur === activeTimeframe ? cur : activeTimeframe));
    }
  }, [activeTimeframe, radarSyncChartTf]);

  const [editingCostKey, setEditingCostKey] = useState<string | null>(null);
  const [editingCostInput, setEditingCostInput] = useState('');
  const [editingTpSlKey, setEditingTpSlKey] = useState<string | null>(null);
  const [editingTpInput, setEditingTpInput] = useState('');
  const [editingSlInput, setEditingSlInput] = useState('');

  const showMaLines = activeIndicators.includes('strategy_ma');
  const showMarkers = activeIndicators.includes('strategy_alerts');
  const showIctLayer = activeIndicators.includes('ict_structure');
  const showSentimentLayer = activeIndicators.includes('sentiment_layer');

  const [side, setSide] = useState<OrderSide>('BUY');
  const [orderMarketType, setOrderMarketType] = useState<MarketType>(() =>
    isPerpetualSymbol(activeSymbol) ? 'FUTURES' : 'SPOT'
  );
  const [futuresAction, setFuturesAction] = useState<FuturesOrderAction>('OPEN_LONG');
  const [futuresLeverage, setFuturesLeverage] = useState<number>(3);
  const [futuresMarginMode, setFuturesMarginMode] = useState<FuturesMarginMode>('CROSS');
  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [quantityInput, setQuantityInput] = useState('0.1');
  const [limitPriceInput, setLimitPriceInput] = useState('');
  const [tpSlEnabled, setTpSlEnabled] = useState(() => isPerpetualSymbol(activeSymbol));
  const [takeProfitInput, setTakeProfitInput] = useState('');
  const [takeProfit2Input, setTakeProfit2Input] = useState('');
  const [splitTpEnabled, setSplitTpEnabled] = useState(false);
  const savedSplitTp1Ref = useRef<string>('');
  const [stopLossInput, setStopLossInput] = useState('');
  const [nakedSlConfirmed, setNakedSlConfirmed] = useState(false);
  const lastFuturesSlContextRef = useRef<string>('');
  const userClearedSlRef = useRef<boolean>(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef<boolean>(false);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [inspectedPlan, setInspectedPlan] = useState<OrderPlanRecord | null>(null);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    severity?: 'SUCCESS' | 'WARNING' | 'ERROR';
    text: string;
    protectionFailed?: boolean;
    planId?: string;
    orderPlan?: OrderPlanRecord;
    entryOrderId?: string;
    stopLossOrderId?: string;
    takeProfitOrderId?: string;
    protectiveLegs?: ProtectiveOrderLeg[];
    symbol?: SymbolId;
    direction?: 'LONG' | 'SHORT';
    quantity?: number;
    entryPrice?: number;
    stopLossPrice?: number;
    takeProfitPrice?: number;
  } | null>(null);

  const hasLiveAccount = Boolean(liveAccountSnapshot?.ok);
  // Strictly isolated: Live terminal ONLY shows Live account; Paper sandbox ONLY shows Paper account.
  const showLiveAccount = isLiveWorkspace && hasLiveAccount && liveAccountSnapshot !== null;

  const workspaceOrders = useMemo(
    () => filterOrdersForWorkspace(orders, workspaceMode),
    [orders, workspaceMode]
  );

  const normalizeKey = (symbolOrAsset: string): string => {
    const upper = symbolOrAsset.trim().toUpperCase();
    if (upper.includes('/')) {
      const base = upper.split('/')[0] ?? upper;
      return base.startsWith('LD') && base.length > 2 ? base.slice(2) : base;
    }
    if (!upper.includes('.') && upper.startsWith('LD') && upper.length > 2) {
      return upper.slice(2);
    }
    return upper;
  };

  const startEditCost = (symbolOrAsset: string, currentVal?: number | null) => {
    const key = normalizeKey(symbolOrAsset);
    setEditingCostKey(key);
    setEditingCostInput(
      currentVal && Number.isFinite(currentVal) && currentVal > 0 ? String(currentVal) : ''
    );
  };

  const commitEditCost = (symbolOrAsset: string) => {
    const parsed = Number(editingCostInput);
    if (Number.isFinite(parsed) && parsed > 0) {
      onSetManualCost(symbolOrAsset, parsed);
    }
    setEditingCostKey(null);
    setEditingCostInput('');
  };

  const firstConfiguredVenue = useMemo<ExchangeId | null>(() => {
    if (!executionStatus?.venues) return null;
    const priority: ExchangeId[] = ['binance', 'okx', 'bybit', 'alpaca', 'ibkr', 'futu', 'qmt', 'ctp'];
    if (activeExchange !== 'paper' && executionStatus.venues[activeExchange]?.configured) {
      return activeExchange;
    }
    return priority.find((id) => executionStatus.venues[id]?.configured) ?? null;
  }, [executionStatus, activeExchange]);

  const meta = getSymbolMeta(activeSymbol);
  const activeTicker = tickers[activeSymbol];
  const currentPrice =
    activeTicker?.price ?? (candles.length > 0 ? candles[candles.length - 1].close : meta.basePrice);

  const effectivePrice =
    orderType === 'LIMIT' && Number(limitPriceInput) > 0 ? Number(limitPriceInput) : currentPrice;
  const parsedQty = Number(quantityInput);

  // Pick venue strictly inside the active workspace boundary (LIVE excludes paper; PAPER is paper-only)
  const compatibleAdapters = useMemo(() => {
    const raw = getCompatibleVenuesForSymbol(adapters, activeSymbol, meta.assetClass);
    return filterAdaptersForWorkspace(raw, workspaceMode);
  }, [adapters, activeSymbol, meta.assetClass, workspaceMode]);

  const firstConfiguredCompatibleVenue = useMemo<ExchangeId | null>(() => {
    if (!executionStatus || isPaperWorkspace) return null;
    if (
      activeExchange !== 'paper' &&
      compatibleAdapters.some((a) => a.id === activeExchange) &&
      executionStatus.venues[activeExchange]?.configured
    ) {
      return activeExchange;
    }
    const found = compatibleAdapters.find(
      (a) => a.id !== 'paper' && executionStatus.venues[a.id]?.configured
    );
    return found ? found.id : null;
  }, [compatibleAdapters, executionStatus, activeExchange, isPaperWorkspace]);

  const effectiveVenueId: ExchangeId = useMemo(
    () =>
      resolveWorkspaceEffectiveVenue({
        compatibleAdapters,
        activeExchange,
        defaultVenue: meta.defaultVenue,
        executionStatus,
        workspaceMode,
      }),
    [compatibleAdapters, activeExchange, meta.defaultVenue, executionStatus, workspaceMode]
  );

  // When entering a .US ticker via Binance in LIVE mode, default once to FUTURES (TradFi USDT-M perp)
  // without silently snapping back if the user explicitly clicks 现货 (Spot) to inspect Spot options.
  const lastBinanceTradFiAutoKeyRef = useRef<string>('');
  useEffect(() => {
    const isBinanceTradFiContext =
      effectiveExecutionMode === 'LIVE' &&
      effectiveVenueId === 'binance' &&
      isBinanceTradFiUsSymbol(activeSymbol);
    const ctxKey = `${effectiveExecutionMode}|${effectiveVenueId}|${activeSymbol}`;
    if (isBinanceTradFiContext) {
      if (lastBinanceTradFiAutoKeyRef.current !== ctxKey) {
        lastBinanceTradFiAutoKeyRef.current = ctxKey;
        setOrderMarketType('FUTURES');
      }
    } else {
      lastBinanceTradFiAutoKeyRef.current = '';
    }
  }, [effectiveExecutionMode, effectiveVenueId, activeSymbol]);

  const isBinanceLiveUsEquity =
    effectiveExecutionMode === 'LIVE' &&
    effectiveVenueId === 'binance' &&
    isBinanceTradFiUsSymbol(activeSymbol);
  const binanceTokenizedSpotAlternative = useMemo(
    () => resolveBinanceTokenizedSpotAlternative(activeSymbol),
    [activeSymbol]
  );
  const usEquitySpotBroker = useMemo(
    () => compatibleAdapters.find((a) => a.id !== 'binance' && a.id !== 'paper') ?? null,
    [compatibleAdapters]
  );

  const supportsFuturesTicket =
    isPerpetualSymbol(activeSymbol) ||
    meta.assetClass === 'CRYPTO' ||
    effectiveVenueId === 'paper' ||
    effectiveVenueId === 'binance' ||
    effectiveVenueId === 'okx' ||
    effectiveVenueId === 'bybit';

  const effectiveMarketType: MarketType = supportsFuturesTicket ? orderMarketType : 'SPOT';
  const effectiveTicketSide: OrderSide =
    effectiveMarketType === 'FUTURES'
      ? futuresAction === 'OPEN_LONG' || futuresAction === 'CLOSE_SHORT'
        ? 'BUY'
        : 'SELL'
      : side;
  const effectiveReduceOnly =
    effectiveMarketType === 'FUTURES' &&
    (futuresAction === 'CLOSE_LONG' || futuresAction === 'CLOSE_SHORT');

  const normalizedPreview = useMemo(() => {
    return normalizeVenueOrder({
      symbol: activeSymbol,
      venueId: effectiveVenueId,
      side: effectiveTicketSide,
      type: orderType,
      quantity: Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : meta.lotSize,
      price: effectivePrice,
      marketType: effectiveMarketType,
      futuresAction: effectiveMarketType === 'FUTURES' ? futuresAction : undefined,
      leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
      reduceOnly: effectiveReduceOnly,
      marginMode: futuresMarginMode,
      adapters,
    });
  }, [
    activeSymbol,
    effectiveVenueId,
    effectiveTicketSide,
    orderType,
    parsedQty,
    meta.lotSize,
    effectivePrice,
    effectiveMarketType,
    futuresAction,
    futuresLeverage,
    effectiveReduceOnly,
    futuresMarginMode,
    adapters,
  ]);

  const orderNotional =
    Number.isFinite(parsedQty) && parsedQty > 0
      ? normalizedPreview.normalizedQty * effectivePrice
      : 0;

  const openingDirection = resolveOpeningDirection({
    side: effectiveTicketSide,
    marketType: effectiveMarketType,
    futuresAction: effectiveMarketType === 'FUTURES' ? futuresAction : undefined,
  });

  // Module 4 Physical Safety Fuse: Futures opening orders default to Stop-Loss protection checked + protective SL seeded
  useEffect(() => {
    const isFuturesOpening =
      effectiveMarketType === 'FUTURES' &&
      (futuresAction === 'OPEN_LONG' || futuresAction === 'OPEN_SHORT');
    if (!isFuturesOpening) {
      lastFuturesSlContextRef.current = '';
      userClearedSlRef.current = false;
      return;
    }

    const contextKey = `${activeSymbol}:${futuresAction}`;
    const isNewFuturesContext = lastFuturesSlContextRef.current !== contextKey;
    if (isNewFuturesContext) {
      lastFuturesSlContextRef.current = contextKey;
      userClearedSlRef.current = false;
      setTpSlEnabled(true);
    }

    if (effectivePrice > 0 && openingDirection !== null && !userClearedSlRef.current) {
      const existingSl = stopLossInput.trim() !== '' ? Number(stopLossInput) : NaN;
      const wrongSideForDirection =
        Number.isFinite(existingSl) &&
        existingSl > 0 &&
        ((openingDirection === 'LONG' && existingSl >= effectivePrice) ||
          (openingDirection === 'SHORT' && existingSl <= effectivePrice));
      if (
        (isNewFuturesContext && (!Number.isFinite(existingSl) || existingSl <= 0 || wrongSideForDirection)) ||
        (tpSlEnabled && (!Number.isFinite(existingSl) || existingSl <= 0)) ||
        (tpSlEnabled && wrongSideForDirection)
      ) {
        const defaultSl = computePresetTpSlPrice({
          positionSide: openingDirection,
          entryPrice: effectivePrice,
          kind: 'SL',
          pct: 2.5,
          precision: meta.precision,
        });
        if (Number.isFinite(defaultSl) && defaultSl > 0) {
          setStopLossInput(defaultSl.toFixed(meta.precision));
        }
      }
    }
  }, [
    activeSymbol,
    effectiveMarketType,
    futuresAction,
    effectivePrice,
    openingDirection,
    tpSlEnabled,
    stopLossInput,
    meta.precision,
  ]);

  // Reset two-step naked-SL confirmation whenever any ticket parameter changes
  useEffect(() => {
    setNakedSlConfirmed(false);
  }, [
    activeSymbol,
    effectiveMarketType,
    futuresAction,
    side,
    orderType,
    quantityInput,
    limitPriceInput,
    tpSlEnabled,
    stopLossInput,
  ]);

  const parsedTakeProfit =
    tpSlEnabled && openingDirection !== null && takeProfitInput.trim() !== ''
      ? Number(takeProfitInput)
      : undefined;
  const parsedTakeProfit2 =
    tpSlEnabled && splitTpEnabled && openingDirection !== null && takeProfit2Input.trim() !== ''
      ? Number(takeProfit2Input)
      : undefined;
  const parsedStopLoss =
    tpSlEnabled && openingDirection !== null && stopLossInput.trim() !== ''
      ? Number(stopLossInput)
      : undefined;

  const tpSlValidation = useMemo(() => {
    if (
      !tpSlEnabled ||
      openingDirection === null ||
      (parsedTakeProfit === undefined && parsedStopLoss === undefined)
    ) {
      return null;
    }
    return validateTpSlLevels({
      positionSide: openingDirection,
      entryPrice: effectivePrice,
      takeProfitPrice: parsedTakeProfit,
      stopLossPrice: parsedStopLoss,
      quantity:
        Number.isFinite(parsedQty) && parsedQty > 0
          ? normalizedPreview.normalizedQty
          : meta.lotSize,
      contractMultiplier: meta.contractMultiplier,
    });
  }, [
    tpSlEnabled,
    openingDirection,
    parsedTakeProfit,
    parsedStopLoss,
    effectivePrice,
    parsedQty,
    normalizedPreview.normalizedQty,
    meta.lotSize,
    meta.contractMultiplier,
  ]);

  const blendedTpSlSummary = useMemo(() => {
    if (
      !tpSlEnabled ||
      !splitTpEnabled ||
      openingDirection === null ||
      parsedTakeProfit2 === undefined
    ) {
      return null;
    }
    const qty =
      Number.isFinite(parsedQty) && parsedQty > 0
        ? normalizedPreview.normalizedQty
        : meta.lotSize;
    return computeBlendedTpSlSummary({
      positionSide: openingDirection,
      entryPrice: effectivePrice,
      takeProfit1Price: parsedTakeProfit,
      takeProfit2Price: parsedTakeProfit2,
      stopLossPrice: parsedStopLoss,
      quantity: qty,
      contractMultiplier: meta.contractMultiplier,
    });
  }, [
    tpSlEnabled,
    splitTpEnabled,
    openingDirection,
    parsedTakeProfit,
    parsedTakeProfit2,
    parsedStopLoss,
    effectivePrice,
    parsedQty,
    normalizedPreview.normalizedQty,
    meta.lotSize,
    meta.contractMultiplier,
  ]);

  const [derivativesSnapshot, setDerivativesSnapshot] =
    useState<DerivativesSentimentSnapshot | null>(null);
  const [loadingDerivatives, setLoadingDerivatives] = useState(false);
  const [macroBlackoutActive, setMacroBlackoutActive] = useState(false);
  const derivativesReqSeqRef = useRef<number>(0);
  const derivativesAbortRef = useRef<AbortController | null>(null);

  const fetchDerivativesNow = useCallback(
    async (refresh = false) => {
      if (derivativesAbortRef.current) {
        derivativesAbortRef.current.abort();
      }
      const controller = new AbortController();
      derivativesAbortRef.current = controller;
      const reqId = ++derivativesReqSeqRef.current;
      const targetSym = activeSymbol;
      setLoadingDerivatives(true);
      try {
        const res = await fetch(
          `/api/market/derivatives?symbol=${encodeURIComponent(targetSym)}${refresh ? '&refresh=1' : ''}`,
          { signal: controller.signal }
        );
        if (res.ok && !controller.signal.aborted && reqId === derivativesReqSeqRef.current) {
          const data = (await res.json()) as DerivativesSentimentSnapshot;
          if (!controller.signal.aborted && reqId === derivativesReqSeqRef.current) {
            setDerivativesSnapshot(data);
          }
        }
      } catch {
        // Non-blocking public futures telemetry fetch
      } finally {
        if (reqId === derivativesReqSeqRef.current) {
          setLoadingDerivatives(false);
        }
      }
    },
    [activeSymbol]
  );

  useEffect(() => {
    setDerivativesSnapshot(null);
    void fetchDerivativesNow(false);
    const timer = window.setInterval(() => {
      void fetchDerivativesNow(false);
    }, 30_000);
    return () => {
      window.clearInterval(timer);
      if (derivativesAbortRef.current) {
        derivativesAbortRef.current.abort();
      }
    };
  }, [fetchDerivativesNow]);

  // Unified underlying US/HK stock anchor + live underlying equity quote for Binance tokenized stocks & stock perps
  const activeEquityAnchor = useMemo(
    () => resolveTokenizedEquityAnchor(activeSymbol),
    [activeSymbol]
  );
  const [anchoredEquityQuote, setAnchoredEquityQuote] = useState<{
    symbol: SymbolId;
    price: number;
    change24hPct: number;
  } | null>(null);

  useEffect(() => {
    const quoteSym = activeEquityAnchor?.quoteSymbol ?? null;
    if (!quoteSym) {
      setAnchoredEquityQuote(null);
      return;
    }
    let cancelled = false;
    setAnchoredEquityQuote((prev) => (prev?.symbol === quoteSym ? prev : null));

    const loadUnderlyingQuote = async () => {
      try {
        const res = await fetch(`/api/market/tickers?symbols=${encodeURIComponent(quoteSym)}`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          tickers?: Record<string, { price?: number; change24hPct?: number }>;
        };
        const live = data?.tickers?.[quoteSym];
        if (!cancelled && live && Number.isFinite(live.price) && (live.price ?? 0) > 0) {
          setAnchoredEquityQuote({
            symbol: quoteSym,
            price: live.price as number,
            change24hPct: Number.isFinite(live.change24hPct) ? (live.change24hPct as number) : 0,
          });
        }
      } catch {
        // Non-blocking underlying equity quote lookup
      }
    };

    void loadUnderlyingQuote();
    const timer = window.setInterval(() => {
      void loadUnderlyingQuote();
    }, 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeEquityAnchor?.quoteSymbol]);

  const effectiveAnchorQuote = useMemo(() => {
    const quoteSym = activeEquityAnchor?.quoteSymbol;
    if (!quoteSym) return null;
    if (anchoredEquityQuote && anchoredEquityQuote.symbol === quoteSym) {
      return anchoredEquityQuote;
    }
    const existing = tickers[quoteSym];
    if (existing && Number.isFinite(existing.price) && existing.price > 0) {
      return {
        symbol: quoteSym,
        price: existing.price,
        change24hPct: existing.change24hPct,
      };
    }
    return null;
  }, [activeEquityAnchor?.quoteSymbol, anchoredEquityQuote, tickers]);

  const handleOpenAnchoredEquity = useCallback(() => {
    if (!activeEquityAnchor?.quoteSymbol) return;
    const targetSym = activeEquityAnchor.quoteSymbol;
    if (catalogSymbols.some((s) => s.symbol === targetSym)) {
      onSelectSymbol(targetSym);
      return;
    }
    const inferred = inferSymbolMeta(targetSym, { name: activeEquityAnchor.displayName });
    onSelectRemoteHit({
      symbol: inferred.symbol,
      name: inferred.name,
      assetClass: inferred.assetClass,
      currency: inferred.currency,
      defaultVenue: inferred.defaultVenue,
      exchangeLabel: targetSym.endsWith('.HK') ? '港股 HKEX' : '美股 US',
      lotSize: inferred.lotSize,
      precision: inferred.precision,
      qtyPrecision: inferred.qtyPrecision,
      contractMultiplier: inferred.contractMultiplier,
      settlementRule: inferred.settlementRule,
      tradingHours: inferred.tradingHours,
      provider: 'yahoo',
    });
  }, [activeEquityAnchor, catalogSymbols, onSelectRemoteHit, onSelectSymbol]);

  const overlayVerdict = useMemo(() => {
    const atrSeries = candles.length >= 15 ? calculateATR(candles, 14) : [];
    const latestAtr = atrSeries.length > 0 ? atrSeries[atrSeries.length - 1] : null;
    const saSummary = summarizeChartSentiment(sentimentEvents);
    const sortedEvents = [...sentimentEvents].sort((a, b) => b.publishedAt - a.publishedAt);
    const latestAnchored =
      sortedEvents.find((e) => e.inChartWindow && e.eventBarPrice !== null) ??
      sortedEvents.find((e) => e.eventBarPrice !== null) ??
      null;
    let volumeSpikeRatio: number | null = null;
    if (candles.length >= 6) {
      const avgVol20 =
        candles
          .slice(-21, -1)
          .reduce((acc, c) => acc + c.volume, 0) / Math.max(1, Math.min(20, candles.length - 1));
      const lastBar = candles[candles.length - 1];
      const prevBar = candles[candles.length - 2];
      const effVol =
        prevBar.volume > 0 && lastBar.volume < prevBar.volume * 0.35
          ? prevBar.volume
          : lastBar.volume;
      if (avgVol20 > 0) {
        volumeSpikeRatio = Number((effVol / avgVol20).toFixed(2));
      }
    }
    return evaluateDerivativesAndNewsOverlay({
      timeframe: activeTimeframe,
      currentPrice,
      atr: latestAtr,
      dealingPct: backtestPreview.ictAnalysis?.dealingRange?.currentPricePct ?? null,
      volumeSpikeRatio,
      derivatives: derivativesSnapshot,
      saCompositeScore: saSummary.totalCount > 0 ? saSummary.compositeScore : null,
      latestAnchoredEvent: latestAnchored,
      latestBarIndex: Math.max(0, candles.length - 1),
      macroBlackoutActive,
      macroEventLabel: macroBlackoutActive ? 'CPI/FOMC 高波事件窗口' : null,
      candles,
      isCrypto: meta.assetClass === 'CRYPTO',
    });
  }, [
    activeTimeframe,
    candles,
    currentPrice,
    backtestPreview.ictAnalysis?.dealingRange?.currentPricePct,
    derivativesSnapshot,
    sentimentEvents,
    macroBlackoutActive,
    meta.assetClass,
  ]);

  const walletBalancesContext = useMemo<WalletBalancesContext>(() => {
    const synced = Boolean(isLiveWorkspace && liveAccountSnapshot && liveAccountSnapshot.ok);
    return {
      executionMode: effectiveExecutionMode,
      paperCashUsd: isPaperWorkspace ? cashUsdt : 0,
      paperFuturesCashUsd: isPaperWorkspace ? futuresCashUsdt : 0,
      liveSpotAvailableUsd: liveAccountSnapshot?.availableCashUsd ?? 0,
      liveFuturesAvailableUsd: liveAccountSnapshot?.futuresAvailableUsd ?? 0,
      liveEarnUsd: liveAccountSnapshot?.earnUsd ?? 0,
      liveAccountSynced: synced,
    };
  }, [isLiveWorkspace, isPaperWorkspace, effectiveExecutionMode, cashUsdt, futuresCashUsdt, liveAccountSnapshot]);

  const liveHoldingsPartition = useMemo(
    () => partitionLiveAccountHoldings(liveAccountSnapshot, 1),
    [liveAccountSnapshot]
  );

  const effectiveAccountEquityUsd = useMemo(
    () =>
      resolveWorkspaceAccountEquityUsd({
        workspaceMode,
        liveAccountSnapshot,
        paperTotalEquityUsdt: totalEquityUsdt,
      }),
    [workspaceMode, liveAccountSnapshot, totalEquityUsdt]
  );

  const activeWalletHoldingQty = useMemo(() => {
    if (isLiveWorkspace) {
      if (!liveAccountSnapshot?.ok) return 0;
      if (effectiveMarketType === 'FUTURES') {
        const targetSide: 'LONG' | 'SHORT' =
          futuresAction === 'CLOSE_SHORT' ? 'SHORT' : 'LONG';
        const matchedFuts = findMatchingLiveFuturesPositions(
          liveAccountSnapshot.positions,
          activeSymbol
        );
        const futPos =
          matchedFuts.find((p) => !p.side || p.side === targetSide) ?? matchedFuts[0];
        return futPos ? Math.abs(futPos.quantity) : 0;
      }
      const spotBal = liveAccountSnapshot.balances.find(
        (b) => doesPositionMatchSymbol(b.asset, activeSymbol) && !b.isEarn
      );
      return spotBal ? spotBal.free : 0;
    }
    const targetSide: 'LONG' | 'SHORT' =
      effectiveMarketType === 'FUTURES' && futuresAction === 'CLOSE_SHORT' ? 'SHORT' : 'LONG';
    const paperPos = positions.find(
      (p) => doesPositionMatchSymbol(p.symbol, activeSymbol) && p.side === targetSide
    );
    return paperPos ? paperPos.quantity : 0;
  }, [
    activeSymbol,
    isLiveWorkspace,
    liveAccountSnapshot,
    effectiveMarketType,
    futuresAction,
    positions,
  ]);

  const ticketBalanceCheck = useMemo(() => {
    return evaluateTicketBalance({
      wallet: walletBalancesContext,
      marketType: effectiveMarketType,
      side: effectiveTicketSide,
      futuresAction: effectiveMarketType === 'FUTURES' ? futuresAction : undefined,
      supportsFutures: supportsFuturesTicket,
      quantity: Number.isFinite(parsedQty) && parsedQty > 0 ? normalizedPreview.normalizedQty : 0,
      entryPrice: effectivePrice,
      leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
      contractMultiplier: meta.contractMultiplier,
      holdingQty: activeWalletHoldingQty,
      minNotionalUsd: getExchangeMinNotionalUsd(activeSymbol, effectiveMarketType),
    });
  }, [
    walletBalancesContext,
    effectiveMarketType,
    effectiveTicketSide,
    futuresAction,
    supportsFuturesTicket,
    parsedQty,
    normalizedPreview.normalizedQty,
    effectivePrice,
    futuresLeverage,
    meta.contractMultiplier,
    activeWalletHoldingQty,
    activeSymbol,
  ]);

  const preTradePreview = useMemo(() => {
    const livePositionsForRisk: PositionRecord[] =
      !isPaperWorkspace && showLiveAccount && liveAccountSnapshot
        ? (liveAccountSnapshot.positions ?? [])
            .filter((p) => Number.isFinite(p.quantity) && Math.abs(p.quantity) > 0)
            .map((p) => {
              const absQty = Math.abs(p.quantity);
              const inferredPx =
                p.avgEntryPrice > 0
                  ? p.avgEntryPrice
                  : p.marketValue && p.marketValue > 0 && absQty > 0
                    ? p.marketValue / absQty
                    : 0;
              return {
                symbol: p.symbol as SymbolId,
                exchange: liveAccountSnapshot.venueId,
                side: p.side === 'SHORT' ? 'SHORT' : 'LONG',
                marketType: p.marketType,
                leverage: p.leverage,
                quantity: absQty,
                avgEntryPrice: inferredPx,
                stopLossPrice: 0,
                takeProfitPrice: 0,
                openedAt: liveAccountSnapshot.timestamp,
              };
            })
        : positions;

    const liveOpenOrdersForRisk: OrderRecord[] =
      !isPaperWorkspace && showLiveAccount && liveAccountSnapshot?.openOrdersSynced
        ? (liveAccountSnapshot.openOrders ?? []).map(
            (ro): OrderRecord => ({
              id: `EXT-${ro.exchangeOrderId}`,
              symbol: ro.symbol,
              exchange: liveAccountSnapshot.venueId,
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
          )
        : workspaceOrders.filter((o) => o.status === 'OPEN');

    return validateOrderRisk({
      order: {
        symbol: activeSymbol,
        exchange: effectiveVenueId,
        side: effectiveTicketSide,
        type: orderType,
        quantity: Number.isFinite(parsedQty) && parsedQty > 0 ? normalizedPreview.normalizedQty : 0,
        price: effectivePrice,
        takeProfitPrice: parsedTakeProfit,
        stopLossPrice: parsedStopLoss,
        marketType: effectiveMarketType,
        futuresAction: effectiveMarketType === 'FUTURES' ? futuresAction : undefined,
        leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
        reduceOnly: effectiveReduceOnly,
        marginMode: futuresMarginMode,
        executionMode: effectiveExecutionMode,
        source: 'MANUAL',
      },
      accountEquityUsdt: effectiveAccountEquityUsd,
      positions: livePositionsForRisk,
      openOrders: liveOpenOrdersForRisk,
      dailyPnlPct,
      riskConfig,
      circuitBreakerTripped,
    });
  }, [
    activeSymbol,
    effectiveVenueId,
    effectiveTicketSide,
    orderType,
    parsedQty,
    normalizedPreview.normalizedQty,
    effectivePrice,
    parsedTakeProfit,
    parsedStopLoss,
    effectiveMarketType,
    futuresAction,
    futuresLeverage,
    effectiveReduceOnly,
    futuresMarginMode,
    effectiveExecutionMode,
    effectiveAccountEquityUsd,
    isPaperWorkspace,
    showLiveAccount,
    liveAccountSnapshot,
    positions,
    workspaceOrders,
    dailyPnlPct,
    riskConfig,
    circuitBreakerTripped,
  ]);

  const tickerPriceMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const [sym, t] of Object.entries(tickers)) {
      if (t && Number.isFinite(t.price) && t.price > 0) {
        map[sym] = t.price;
      }
    }
    if (currentPrice > 0) {
      map[activeSymbol] = currentPrice;
    }
    return map;
  }, [tickers, activeSymbol, currentPrice]);

  // Cross-symbol total real account futures leverage preview (Task 4 Bug #2)
  const accountTotalLeveragePreview = useMemo(() => {
    const isOpeningFutures =
      effectiveMarketType === 'FUTURES' &&
      (futuresAction === 'OPEN_LONG' || futuresAction === 'OPEN_SHORT');
    const newQty = Number.isFinite(parsedQty) && parsedQty > 0 ? normalizedPreview.normalizedQty : 0;
    const newOrderNotionalUsd = newQty * effectivePrice * meta.contractMultiplier;
    const newOrderMarginUsd = normalizedPreview.estimatedMargin;
    const activePositions =
      !isPaperWorkspace && showLiveAccount && liveAccountSnapshot
        ? (liveAccountSnapshot.positions ?? []).map((p) => ({
            symbol: p.symbol,
            marketType: p.marketType,
            quantity: p.quantity,
            avgEntryPrice: p.avgEntryPrice,
            marketValue: p.marketValue,
          }))
        : positions.map((p) => ({
            symbol: p.symbol,
            marketType: p.marketType,
            quantity: p.quantity,
            avgEntryPrice: p.avgEntryPrice,
          }));
    const activeOpenOrders =
      !isPaperWorkspace && showLiveAccount && liveAccountSnapshot?.openOrdersSynced
        ? (liveAccountSnapshot.openOrders ?? []).map((o) => ({
            status: 'OPEN',
            marketType: o.marketType,
            side: o.side,
            futuresAction: o.futuresAction,
            reduceOnly: o.reduceOnly,
            quantity: o.quantity,
            price: o.price,
            notionalUsdt: o.notionalUsdt,
          }))
        : workspaceOrders
            .filter((o) => o.status === 'OPEN')
            .map((o) => ({
              status: o.status,
              marketType: o.marketType,
              side: o.side,
              futuresAction: o.futuresAction,
              reduceOnly: o.reduceOnly,
              quantity: o.quantity,
              price: o.price,
              notionalUsdt: o.notionalUsdt,
            }));
    return computeAccountTotalLeveragePreview({
      positions: activePositions,
      openOrders: activeOpenOrders,
      newOrderNotionalUsd,
      newOrderMarginUsd,
      isNewOrderOpeningFutures: isOpeningFutures,
      accountEquityUsd: effectiveAccountEquityUsd,
      availableFuturesMarginUsd: isLiveWorkspace
        ? walletBalancesContext.liveFuturesAvailableUsd
        : (walletBalancesContext.paperFuturesCashUsd ?? walletBalancesContext.paperCashUsd),
      priceMap: tickerPriceMap,
    });
  }, [
    effectiveMarketType,
    futuresAction,
    parsedQty,
    normalizedPreview.normalizedQty,
    normalizedPreview.estimatedMargin,
    effectivePrice,
    meta.contractMultiplier,
    isPaperWorkspace,
    isLiveWorkspace,
    showLiveAccount,
    liveAccountSnapshot,
    positions,
    workspaceOrders,
    effectiveAccountEquityUsd,
    walletBalancesContext.liveFuturesAvailableUsd,
    walletBalancesContext.paperFuturesCashUsd,
    walletBalancesContext.paperCashUsd,
    tickerPriceMap,
  ]);

  const freqtradeProtections = useMemo(() => {
    const activePositions =
      !isPaperWorkspace && showLiveAccount && liveAccountSnapshot
        ? (liveAccountSnapshot.positions ?? []).map((p) => ({
            symbol: p.symbol,
            side: (p.side === 'SHORT' ? 'SHORT' : 'LONG') as 'LONG' | 'SHORT',
            marketType: p.marketType,
            quantity: p.quantity,
          }))
        : positions.map((p) => ({
            symbol: p.symbol,
            side: p.side,
            marketType: p.marketType,
            quantity: p.quantity,
          }));

    const closedRecords = provenanceRecords
      .filter((r) => r.status === 'CLOSED' && typeof r.realizedPnlUsd === 'number')
      .map((r) => ({
        realizedPnlUsd: r.realizedPnlUsd,
        closedAtSec: r.updatedAt,
      }));

    const isOpeningFutures =
      effectiveMarketType === 'FUTURES' &&
      (futuresAction === 'OPEN_LONG' || futuresAction === 'OPEN_SHORT');

    return evaluateFreqtradeProtections({
      positions: activePositions,
      recentClosedPnlRecords: closedRecords,
      dailyPnlPct,
      riskConfig,
      prospectiveOrder: {
        symbol: activeSymbol,
        side:
          effectiveMarketType === 'FUTURES'
            ? futuresAction === 'OPEN_SHORT'
              ? 'SHORT'
              : 'LONG'
            : 'LONG',
        marketType: effectiveMarketType,
        isOpening: isOpeningFutures || (effectiveMarketType === 'SPOT' && side === 'BUY'),
      },
    });
  }, [
    isPaperWorkspace,
    showLiveAccount,
    liveAccountSnapshot,
    positions,
    provenanceRecords,
    dailyPnlPct,
    riskConfig,
    effectiveMarketType,
    futuresAction,
    activeSymbol,
    side,
  ]);

  useEffect(() => {
    try {
      window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favorites));
    } catch {
      // Ignore storage quota errors
    }
  }, [favorites]);

  const filteredSymbols = useMemo(() => {
    return searchSymbols({
      query: watchlistQuery,
      assetFilter,
      favorites,
      recent: recentSymbols,
      catalog: catalogSymbols,
    });
  }, [watchlistQuery, assetFilter, favorites, recentSymbols, catalogSymbols]);

  // Live remote search in the left watchlist bar too (so typing "小米" or "比亚迪" finds global symbols directly)
  useEffect(() => {
    const trimmed = watchlistQuery.trim();
    if (!trimmed || assetFilter === 'FAVORITES') {
      setWatchlistRemoteHits([]);
      setSearchingWatchlistRemote(false);
      return;
    }

    const controller = new AbortController();
    setSearchingWatchlistRemote(true);
    const timer = window.setTimeout(() => {
      const assetParam = assetFilter === 'ALL' ? 'ALL' : assetFilter;
      fetch(
        `/api/market/search?q=${encodeURIComponent(trimmed)}&assetClass=${encodeURIComponent(assetParam)}`,
        { signal: controller.signal }
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { hits?: MarketSearchHit[] } | null) => {
          if (controller.signal.aborted) return;
          const localSet = new Set(catalogSymbols.map((s) => s.symbol));
          const hits = Array.isArray(data?.hits)
            ? data.hits.filter((h) => !localSet.has(h.symbol)).slice(0, 6)
            : [];
          setWatchlistRemoteHits(hits);
          setSearchingWatchlistRemote(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setWatchlistRemoteHits([]);
            setSearchingWatchlistRemote(false);
          }
        });
    }, 240);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [watchlistQuery, assetFilter, catalogSymbols]);

  const handleToggleFavorite = useCallback((sym: SymbolId) => {
    setFavorites((prev) =>
      prev.includes(sym) ? prev.filter((item) => item !== sym) : [sym, ...prev]
    );
  }, []);

  const handleSelectSymbolWithDefaultQty = useCallback(
    (sym: SymbolId) => {
      const m = getSymbolMeta(sym);
      onSelectSymbol(sym);
      setOrderMarketType(isPerpetualSymbol(sym) ? 'FUTURES' : 'SPOT');
      setRadarPrefill(null);
      setInspectedCandleTime(null);
      setSelectedEventId(null);
      setSelectedRegion(null);
      setBrushMode(false);
      setPinnedPriceLevel(null);
      setRecentSymbols((prev) => [sym, ...prev.filter((s) => s !== sym)].slice(0, 6));
      setLimitPriceInput('');
      userClearedSlRef.current = false;
      setNakedSlConfirmed(false);
      setTpSlEnabled(isPerpetualSymbol(sym));
      setTakeProfitInput('');
      setTakeProfit2Input('');
      setSplitTpEnabled(false);
      savedSplitTp1Ref.current = '';
      setStopLossInput('');
      setFeedback(null);
      if (m.lotSize >= 100) {
        setQuantityInput('100');
      } else if (m.lotSize >= 1) {
        setQuantityInput(m.assetClass === 'CN_ASHARE_FUTURES' ? '1' : '10');
      } else if (isPerpetualSymbol(sym)) {
        setQuantityInput(sym.startsWith('BTC/') ? '0.1' : sym.startsWith('ETH/') ? '0.5' : '1');
      } else {
        setQuantityInput(sym === 'BTC/USDT' ? '0.1' : sym === 'ETH/USDT' ? '0.5' : '10');
      }
    },
    [onSelectSymbol]
  );

  const handlePickRemoteHit = useCallback(
    (hit: MarketSearchHit) => {
      onSelectRemoteHit(hit);
      const isPerp = hit.marketType === 'FUTURES' || isPerpetualSymbol(hit.symbol);
      setOrderMarketType(isPerp ? 'FUTURES' : 'SPOT');
      setRadarPrefill(null);
      if (isPerp) {
        setFuturesAction('OPEN_LONG');
      }
      setInspectedCandleTime(null);
      setSelectedEventId(null);
      setSelectedRegion(null);
      setBrushMode(false);
      setPinnedPriceLevel(null);
      setRecentSymbols((prev) => [hit.symbol, ...prev.filter((s) => s !== hit.symbol)].slice(0, 6));
      if (isTradableRadarSymbol(hit.symbol)) {
        setRadarMonitoredSymbols((prev) =>
          prev.includes(hit.symbol) ? prev : [hit.symbol, ...prev].slice(0, 24)
        );
      }
      setWatchlistQuery('');
      setWatchlistRemoteHits([]);
      setLimitPriceInput('');
      userClearedSlRef.current = false;
      setNakedSlConfirmed(false);
      setTpSlEnabled(isPerp);
      setTakeProfitInput('');
      setTakeProfit2Input('');
      setSplitTpEnabled(false);
      savedSplitTp1Ref.current = '';
      setStopLossInput('');
      setFeedback(null);
      if (hit.lotSize >= 100) {
        setQuantityInput('100');
      } else if (hit.lotSize >= 1) {
        setQuantityInput(hit.assetClass === 'CN_ASHARE_FUTURES' ? '1' : '10');
      } else if (isPerp) {
        setQuantityInput(hit.livePrice && hit.livePrice > 100 ? '1' : '10');
      } else {
        setQuantityInput(hit.livePrice && hit.livePrice > 100 ? '1' : '10');
      }
    },
    [onSelectRemoteHit]
  );

  const handleSelectRegionFromChart = useCallback((region: ChartSelectedRegion | null) => {
    setSelectedRegion(region);
    if (region) {
      setInspectedCandleTime(null);
      setAiPluginOpen(true);
    }
  }, []);

  const handleAskAboutCandle = useCallback((candleTime: number) => {
    setInspectedCandleTime(candleTime);
    setSelectedRegion(null);
    setAiPluginOpen(true);
    setExternalAiPrompt({
      id: `candle-${candleTime}-${Date.now()}`,
      text: '结合当前均线、已开启指标与 ICT 价格行为结构，用适合学习的语言详细解释我点选的这根 K 线发生了什么、多空博弈含义以及后续该观察什么确认信号？',
    });
  }, []);

  const handleAskAiAboutStudyAlert = useCallback((alert: StrategyStudyAlert) => {
    setAiPluginOpen(true);
    setExternalAiPrompt({
      id: `alert-${alert.id}-${Date.now()}`,
      text: `请用教学风格详细拆解刚生成的策略学习提醒「${alert.title}」（共振度 ${alert.confluenceScore}%）：1）为什么当前均线和 ICT 结构给出这个方向判断；2）参考观察位与失效止损位的逻辑是什么；3）如果我想等待更高胜率确认，应该盯哪几个盘面细节？`,
    });
  }, []);

  const handleTriggerStudyReminder = useCallback(() => {
    const matches = (radarResult?.signals ?? []).filter((s) => s.symbol === activeSymbol);
    const kindRank = (k: RadarSignalItem['kind']): number => {
      if (k === 'REDUCE_RISK') return 5;
      if (k === 'PROFIT_PROTECT') return 4;
      if (k === 'LONG_OPPORTUNITY' || k === 'SHORT_OPPORTUNITY') return 3;
      if (k === 'ADD_ZONE_READY') return 2;
      return 1;
    };
    const activeRadarSig =
      (effectiveProjectedPlan && effectiveProjectedPlan.symbol === activeSymbol
        ? matches.find((s) => s.id === effectiveProjectedPlan.id)
        : undefined) ??
      [...matches].sort((a, b) => kindRank(b.kind) - kindRank(a.kind) || b.score - a.score)[0] ??
      null;
    onGenerateStudyAlert(activeRadarSig);
    setBlotterTab('alerts');
  }, [onGenerateStudyAlert, radarResult, activeSymbol, effectiveProjectedPlan]);

  // Persist user's custom radar monitored symbol list
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(RADAR_SYMBOLS_STORAGE_KEY, JSON.stringify(radarMonitoredSymbols));
    } catch {
      // ignore quota errors
    }
  }, [radarMonitoredSymbols]);

  // Derive strictly workspace-isolated holdings (LIVE never falls back to fake Paper positions)
  const radarHoldings = useMemo<RadarHoldingInput[]>(() => {
    const map = new Map<SymbolId, RadarHoldingInput>();
    if (isLiveWorkspace) {
      if (liveAccountSnapshot?.ok) {
        for (const bal of liveHoldingsPartition.spotAndStockPositions) {
          const sym = normalizeBalanceAssetToRadarSymbol(bal.asset, false);
          if (!sym) continue;
          const totalQty = bal.free + bal.locked;
          if (totalQty <= 0) continue;
          if (bal.usdValue !== undefined && bal.usdValue < 15) continue;
          const canonicalBase = sym.split(/[/.]/)[0];
          const overrideCost =
            manualCostOverrides[normalizeKey(sym)] ??
            manualCostOverrides[canonicalBase] ??
            manualCostOverrides[bal.asset.toUpperCase()];
          const avgCost =
            overrideCost && overrideCost > 0
              ? overrideCost
              : bal.avgCostUsd && bal.avgCostUsd > 0
                ? bal.avgCostUsd
                : null;
          const existing = map.get(sym);
          if (existing) {
            const mergedQty = existing.quantity + totalQty;
            const mergedMarketValue =
              existing.marketValueUsd !== undefined || bal.usdValue !== undefined
                ? (existing.marketValueUsd ?? 0) + (bal.usdValue ?? 0)
                : undefined;
            map.set(sym, {
              ...existing,
              quantity: mergedQty,
              avgCostPrice: existing.avgCostPrice ?? avgCost,
              marketValueUsd: mergedMarketValue,
            });
          } else {
            map.set(sym, {
              symbol: sym,
              quantity: totalQty,
              avgCostPrice: avgCost,
              marketValueUsd: bal.usdValue,
              source: 'LIVE',
            });
          }
        }
        for (const lp of [
          ...liveHoldingsPartition.futuresPositions,
          ...liveHoldingsPartition.brokerEquityPositions,
        ]) {
          if (lp.quantity <= 0) continue;
          const sym = lp.symbol.toUpperCase();
          if (!map.has(sym)) {
            const overrideCost = manualCostOverrides[normalizeKey(sym)];
            map.set(sym, {
              symbol: sym,
              side: lp.side === 'SHORT' ? 'SHORT' : 'LONG',
              quantity: lp.quantity,
              avgCostPrice:
                overrideCost && overrideCost > 0
                  ? overrideCost
                  : lp.avgEntryPrice > 0
                    ? lp.avgEntryPrice
                    : null,
              marketValueUsd: lp.marketValue,
              source: 'LIVE',
            });
          }
        }
      }
    } else {
      for (const pos of positions) {
        if (pos.quantity <= 0) continue;
        const overrideCost = manualCostOverrides[normalizeKey(pos.symbol)];
        map.set(pos.symbol.toUpperCase(), {
          symbol: pos.symbol.toUpperCase(),
          side: pos.side === 'SHORT' ? 'SHORT' : 'LONG',
          quantity: pos.quantity,
          avgCostPrice: overrideCost && overrideCost > 0 ? overrideCost : pos.avgEntryPrice,
          source: 'PAPER',
        });
      }
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const window72hSec = 72 * 3600;
    const toUnixSec = (ts: number): number => (ts > 1e11 ? Math.floor(ts / 1000) : Math.floor(ts));

    return Array.from(map.values()).map((h) => {
      const symUpper = h.symbol.toUpperCase();
      const isShort = h.side === 'SHORT';
      const exitSide: OrderSide = isShort ? 'BUY' : 'SELL';
      const addSide: OrderSide = isShort ? 'SELL' : 'BUY';

      // Resting open exit orders covering this holding
      let openExitOrderQty = 0;
      for (const ord of orders) {
        if (
          ord.symbol.toUpperCase() === symUpper &&
          ord.status === 'OPEN' &&
          ord.side === exitSide &&
          Number.isFinite(ord.quantity) &&
          ord.quantity > 0
        ) {
          openExitOrderQty += ord.quantity;
        }
      }

      // Collect recent fills from liveTradeHistory (if active symbol matches) and local filled orders
      type FillLike = { side: OrderSide; price: number; qty: number; timeSec: number };
      const fillCandidates: FillLike[] = [];
      if (
        isLiveWorkspace &&
        liveTradeHistory?.ok &&
        liveTradeHistory.symbol.toUpperCase() === symUpper &&
        Array.isArray(liveTradeHistory.fills)
      ) {
        for (const f of liveTradeHistory.fills) {
          if (f.quantity > 0 && f.price > 0 && Number.isFinite(f.timestamp)) {
            fillCandidates.push({
              side: f.side,
              price: f.price,
              qty: f.quantity,
              timeSec: toUnixSec(f.timestamp),
            });
          }
        }
      }
      for (const ord of orders) {
        if (
          ord.symbol.toUpperCase() === symUpper &&
          ord.status === 'FILLED' &&
          ord.quantity > 0 &&
          ord.price > 0
        ) {
          fillCandidates.push({
            side: ord.side,
            price: ord.price,
            qty: ord.quantity,
            timeSec: toUnixSec(ord.timestamp),
          });
        }
      }

      const recentTrims = fillCandidates
        .filter((f) => f.side === exitSide && nowSec - f.timeSec <= window72hSec)
        .sort((a, b) => b.timeSec - a.timeSec);
      const recentAdds = fillCandidates
        .filter((f) => f.side === addSide && nowSec - f.timeSec <= window72hSec)
        .sort((a, b) => b.timeSec - a.timeSec);

      const latestTrim = recentTrims[0] ?? null;
      const latestAdd = recentAdds[0] ?? null;

      return {
        ...h,
        accountEquityUsd:
          effectiveAccountEquityUsd > 0 ? Number(effectiveAccountEquityUsd.toFixed(2)) : undefined,
        openExitOrderQty: openExitOrderQty > 0 ? Number(openExitOrderQty.toFixed(6)) : undefined,
        recentTrimCount72h: recentTrims.length > 0 ? recentTrims.length : undefined,
        lastTrimTimeSec: latestTrim ? latestTrim.timeSec : null,
        lastTrimPrice: latestTrim ? latestTrim.price : null,
        lastTrimQty: latestTrim ? latestTrim.qty : null,
        recentAddCount72h: recentAdds.length > 0 ? recentAdds.length : undefined,
        lastAddTimeSec: latestAdd ? latestAdd.timeSec : null,
      };
    });
  }, [
    isLiveWorkspace,
    liveAccountSnapshot,
    liveHoldingsPartition,
    positions,
    manualCostOverrides,
    orders,
    liveTradeHistory,
    effectiveAccountEquityUsd,
  ]);

  const workspaceHeldSymbols = useMemo(
    () =>
      buildWorkspaceHeldSymbolSet({
        workspaceMode,
        liveHoldingSymbols: radarHoldings.filter((h) => h.source === 'LIVE').map((h) => h.symbol),
        paperPositions: positions,
      }),
    [workspaceMode, radarHoldings, positions]
  );

  const effectiveRadarSymbols = useMemo<SymbolId[]>(() => {
    const set = new Set<SymbolId>(radarMonitoredSymbols);
    for (const h of radarHoldings) {
      set.add(h.symbol);
    }
    return Array.from(set).slice(0, 30);
  }, [radarMonitoredSymbols, radarHoldings]);

  const radarAvailableSymbols = useMemo(() => {
    const heldSet = new Set(radarHoldings.map((h) => h.symbol));
    const bySym = new Map<SymbolId, { symbol: SymbolId; name: string; isHeld: boolean }>();
    for (const h of radarHoldings) {
      const m = getSymbolMeta(h.symbol);
      bySym.set(h.symbol, { symbol: h.symbol, name: m.name, isHeld: true });
    }
    for (const m of catalogSymbols) {
      if (!bySym.has(m.symbol)) {
        bySym.set(m.symbol, { symbol: m.symbol, name: m.name, isHeld: heldSet.has(m.symbol) });
      }
    }
    for (const sym of DEFAULT_RADAR_SYMBOLS) {
      if (!bySym.has(sym)) {
        const m = getSymbolMeta(sym);
        bySym.set(sym, { symbol: sym, name: m.name, isHeld: heldSet.has(sym) });
      }
    }
    return Array.from(bySym.values());
  }, [radarHoldings, catalogSymbols]);

  const runRadarScan = useCallback(async () => {
    setRadarScanning(true);
    try {
      const saSummary = summarizeChartSentiment(sentimentEvents);
      const sortedEvents = [...sentimentEvents].sort((a, b) => b.publishedAt - a.publishedAt);
      const latestAnchored =
        sortedEvents.find((e) => e.inChartWindow && e.eventBarPrice !== null) ??
        sortedEvents.find((e) => e.eventBarPrice !== null) ??
        null;
      const sentimentBySymbol =
        saSummary.totalCount > 0 || latestAnchored
          ? {
              [activeSymbol]: {
                saCompositeScore: saSummary.totalCount > 0 ? saSummary.compositeScore : null,
                latestAnchoredEvent: latestAnchored,
              },
            }
          : undefined;
      const res = await fetch('/api/radar/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbols: effectiveRadarSymbols,
          timeframe: radarTimeframe,
          holdings: radarHoldings,
          strategyConfig,
          deploymentStore,
          thresholds: radarThresholds,
          macroBlackoutActive,
          macroEventLabel: macroBlackoutActive ? 'CPI/FOMC 高波事件窗口' : null,
          sentimentBySymbol,
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; scanResult?: RadarScanResult };
      if (data.ok && data.scanResult) {
        setRadarResult(data.scanResult);
        const liveSignals = data.scanResult.signals.filter((s) => !s.marketClosed);
        const topUrgent =
          liveSignals.find((s) => s.severity === 'CRITICAL' && s.kind === 'REDUCE_RISK') ??
          liveSignals.find((s) => s.kind === 'PROFIT_PROTECT') ??
          liveSignals.find((s) => s.inStrikeZone);
        if (topUrgent && topUrgent.id !== lastTopAlertIdRef.current) {
          lastTopAlertIdRef.current = topUrgent.id;
          if (topUrgent.kind === 'REDUCE_RISK') {
            setLiveAlertToast({
              id: `radar-${topUrgent.id}-${Date.now()}`,
              kind: 'RADAR_RISK',
              symbol: topUrgent.symbol,
              title: `持仓风控预警 · ${topUrgent.symbol}`,
              detail: topUrgent.headline,
              targetPrice: topUrgent.currentPrice,
              side: topUrgent.holdingContext?.side === 'SHORT' ? 'BUY' : 'SELL',
            });
          } else if (topUrgent.kind === 'PROFIT_PROTECT') {
            setLiveAlertToast({
              id: `radar-profit-${topUrgent.id}-${Date.now()}`,
              kind: 'PROFIT_PROTECT',
              symbol: topUrgent.symbol,
              title: `浮盈锁利提醒 · ${topUrgent.symbol}`,
              detail: topUrgent.headline,
              targetPrice: topUrgent.currentPrice,
              side: topUrgent.holdingContext?.side === 'SHORT' ? 'BUY' : 'SELL',
            });
          } else if (
            topUrgent.inStrikeZone &&
            isSignalActionableForOrder(topUrgent) &&
            topUrgent.tradeSetup
          ) {
            setLiveAlertToast({
              id: `radar-strike-${topUrgent.id}-${Date.now()}`,
              kind: 'STRIKE_ZONE',
              symbol: topUrgent.symbol,
              title: `🔥 临近击球区 · ${topUrgent.symbol}`,
              detail: `${topUrgent.headline}${
                topUrgent.strikeDistancePct !== undefined
                  ? `（距目标入场仅 ${topUrgent.strikeDistancePct.toFixed(2)}%）`
                  : ''
              }`,
              targetPrice: topUrgent.tradeSetup.entryPrice,
              side: topUrgent.tradeSetup.direction,
            });
          }
          if (radarSoundEnabled) {
            playRadarChime();
          }
        }
      }
    } catch {
      // Ignore transient network errors on background scan
    } finally {
      setRadarScanning(false);
    }
  }, [
    activeSymbol,
    deploymentStore,
    effectiveRadarSymbols,
    macroBlackoutActive,
    radarTimeframe,
    radarHoldings,
    sentimentEvents,
    strategyConfig,
    radarThresholds,
    radarSoundEnabled,
  ]);

  // Initial + periodic automated multi-symbol radar scan
  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      void runRadarScan();
    }, 900);
    if (!radarAutoEnabled) {
      return () => window.clearTimeout(initialTimer);
    }
    const interval = window.setInterval(() => {
      void runRadarScan();
    }, Math.max(20, radarIntervalSec) * 1000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [radarAutoEnabled, radarIntervalSec, runRadarScan]);

  const handleToggleRadarSymbol = useCallback((sym: SymbolId) => {
    setRadarMonitoredSymbols((prev) => {
      if (prev.includes(sym)) {
        return prev.length > 1 ? prev.filter((s) => s !== sym) : prev;
      }
      return [sym, ...prev].slice(0, 24);
    });
  }, []);

  const handleApplyRadarPrefill = useCallback(
    (prefill: RadarTicketPrefill) => {
      if (prefill.actionability === 'WATCH_ONLY' || prefill.actionability === 'NO_TRADE') {
        setFeedback({
          ok: false,
          text: '当前信号为仅观察 / 禁止交易状态，系统已拦截订单预填。',
        });
        return;
      }
      const sourceMarketType = inferSignalMarketType(prefill.symbol, prefill.marketType);
      const isRiskExitPrefill =
        prefill.badge.includes('减仓') ||
        prefill.badge.includes('浮盈锁利') ||
        prefill.futuresAction === 'CLOSE_LONG' ||
        prefill.futuresAction === 'CLOSE_SHORT';
      if (!isRiskExitPrefill && prefill.symbol === activeSymbol) {
        const marketCheck = isExactInstrumentAndMarketMatch({
          sourceSymbol: prefill.symbol,
          sourceMarketType,
          targetSymbol: activeSymbol,
          targetMarketType: effectiveMarketType,
        });
        if (!marketCheck.ok) {
          setFeedback({
            ok: false,
            text:
              marketCheck.reasonText ??
              '行情与执行市场类型不一致（现货/永续隔离），禁止跨市场透传策略价。',
          });
          return;
        }
      }
      if (prefill.symbol !== activeSymbol) {
        handleSelectSymbolWithDefaultQty(prefill.symbol);
        setOrderMarketType(sourceMarketType);
      }
      if (prefill.timeframe && prefill.timeframe !== activeTimeframe) {
        onSelectTimeframe(prefill.timeframe);
      }
      const targetMeta = getSymbolMeta(prefill.symbol);
      const targetSupportsFutures =
        isPerpetualSymbol(prefill.symbol) ||
        targetMeta.assetClass === 'CRYPTO' ||
        effectiveVenueId === 'paper' ||
        effectiveVenueId === 'binance' ||
        effectiveVenueId === 'okx' ||
        effectiveVenueId === 'bybit';

      const targetBase = prefill.symbol.includes('/')
        ? prefill.symbol.split('/')[0].toUpperCase()
        : prefill.symbol.split('.')[0].toUpperCase();
      const targetHoldingQty = isLiveWorkspace
        ? liveAccountSnapshot?.ok
          ? liveAccountSnapshot.balances.find(
              (b) => b.asset.toUpperCase() === targetBase && !b.isEarn
            )?.free ?? 0
          : 0
        : positions.find((p) => p.symbol === prefill.symbol)?.quantity ?? 0;

      const requestedLev =
        prefill.leverage && prefill.leverage >= 1
          ? Math.max(1, Math.min(20, Math.round(prefill.leverage)))
          : prefill.marketType === 'FUTURES'
            ? prefill.side === 'SELL'
              ? 1
              : 2
            : futuresLeverage;

      const targetLotSize =
        (prefill.marketType === 'FUTURES' || prefill.allowFuturesAutoRoute) &&
        targetMeta.assetClass === 'CRYPTO' &&
        (targetBase === 'BTC' || targetBase === 'ETH')
          ? Math.max(targetMeta.lotSize, 0.001)
          : targetMeta.lotSize;

      const plan = computeExecutableOrderPlan({
        wallet: walletBalancesContext,
        requestedMarketType: prefill.marketType,
        currentMarketType: effectiveMarketType,
        allowFuturesAutoRoute: prefill.allowFuturesAutoRoute ?? false,
        supportsFutures: targetSupportsFutures,
        side: prefill.side,
        requestedFuturesAction: prefill.futuresAction,
        entryPrice: prefill.limitPrice,
        stopLossPrice: prefill.stopLossPrice,
        riskBudgetPct:
          prefill.riskBudgetPct ??
          resolveEffectiveRiskBudgetPct(
            deploymentStore.globalOverlays,
            prefill.timeframe ?? activeTimeframe
          ),
        accountEquityUsd: effectiveAccountEquityUsd,
        leverage: requestedLev,
        lotSize: targetLotSize,
        qtyPrecision: targetMeta.qtyPrecision,
        contractMultiplier: targetMeta.contractMultiplier,
        requestedQty: prefill.quantity,
        allocationPct: prefill.allocationPct ?? 0.25,
        maxOrderNotionalUsd: riskConfig.maxOrderNotionalUsdt,
        holdingQty: targetHoldingQty,
        minNotionalUsd: getExchangeMinNotionalUsd(
          prefill.symbol,
          prefill.marketType ?? effectiveMarketType
        ),
      });

      setOrderMarketType(plan.resolvedMarketType);
      if (plan.resolvedMarketType === 'FUTURES' && plan.resolvedFuturesAction) {
        setFuturesAction(plan.resolvedFuturesAction);
        setFuturesLeverage(plan.resolvedLeverage);
      }
      setSide(plan.resolvedSide);
      setOrderType(prefill.orderType);
      setLimitPriceInput(String(prefill.limitPrice));
      if (plan.quantity > 0) {
        setQuantityInput(String(plan.quantity));
      }

      if (
        (prefill.stopLossPrice && Number.isFinite(prefill.stopLossPrice) && prefill.stopLossPrice > 0) ||
        (prefill.takeProfitPrice && Number.isFinite(prefill.takeProfitPrice) && prefill.takeProfitPrice > 0)
      ) {
        setTpSlEnabled(true);
        if (prefill.stopLossPrice && Number.isFinite(prefill.stopLossPrice) && prefill.stopLossPrice > 0) {
          setStopLossInput(String(prefill.stopLossPrice));
        }
        if (prefill.takeProfitPrice && Number.isFinite(prefill.takeProfitPrice) && prefill.takeProfitPrice > 0) {
          const tp1Str = String(prefill.takeProfitPrice);
          setTakeProfitInput(tp1Str);
          savedSplitTp1Ref.current = tp1Str;
        }
        if (
          prefill.takeProfit2Price &&
          Number.isFinite(prefill.takeProfit2Price) &&
          prefill.takeProfit2Price > 0 &&
          (!prefill.takeProfitPrice || Math.abs(prefill.takeProfit2Price - prefill.takeProfitPrice) > 1e-8)
        ) {
          setTakeProfit2Input(String(prefill.takeProfit2Price));
          setSplitTpEnabled(true);
        } else {
          setTakeProfit2Input('');
          setSplitTpEnabled(false);
        }
      }
      if (prefill.pinLevel) {
        setPinnedPriceLevel(prefill.pinLevel);
      }
      const riskSizingNote = plan.riskBasedSizing?.enabled
        ? `以损定仓 ${plan.riskBasedSizing.riskBudgetPct}% 权益（最大亏 -$${plan.riskBasedSizing.estimatedMaxLossUsd.toFixed(2)}）`
        : undefined;
      const prefillNotes = [
        riskSizingNote,
        plan.autoRoutedNote,
        prefill.reason,
      ].filter(Boolean);
      setRadarPrefill({
        ...prefill,
        reason: prefillNotes.join(' · '),
      });
      setRightDockTab('order');
      setMobileSection('order');
      if (immersiveMode) {
        setImmersiveRightPanel('order');
      }
      setFeedback(null);
    },
    [
      activeSymbol,
      activeTimeframe,
      effectiveAccountEquityUsd,
      effectiveVenueId,
      effectiveMarketType,
      isLiveWorkspace,
      futuresLeverage,
      handleSelectSymbolWithDefaultQty,
      immersiveMode,
      liveAccountSnapshot,
      onSelectTimeframe,
      positions,
      riskConfig.maxOrderNotionalUsdt,
      walletBalancesContext,
    ]
  );

  // Order Guardian: monitor OPEN limit orders for macro blackout / invalidation / TTL expiry
  const orderGuardianAlerts = useMemo(() => {
    const priceBySymbol: Record<string, number> = {};
    for (const [sym, t] of Object.entries(tickers)) {
      if (t && Number.isFinite(t.price) && t.price > 0) {
        priceBySymbol[sym] = t.price;
      }
    }
    if (Number.isFinite(currentPrice) && currentPrice > 0) {
      priceBySymbol[activeSymbol] = currentPrice;
    }
    return evaluateOrderGuardianAlerts({
      openOrders: workspaceOrders,
      priceBySymbol,
      radarSignals: radarResult?.signals ?? [],
      macroBlackoutActive,
      macroEventLabel: macroBlackoutActive ? 'CPI/FOMC 高波事件窗口' : null,
    });
  }, [workspaceOrders, tickers, activeSymbol, currentPrice, radarResult, macroBlackoutActive]);

  const handleCancelOrderById = useCallback(
    (orderId: string) => {
      const target = workspaceOrders.find((o) => o.id === orderId);
      if (!target) return;
      setCancelingId(target.id);
      void onCancelOrder(target)
        .then((res) => {
          setFeedback({ ok: res.ok, text: res.message });
          setLiveAlertToast({
            id: `cancel-${target.id}-${Date.now()}`,
            kind: res.ok ? 'PRICE_ALERT' : 'RADAR_RISK',
            symbol: target.symbol,
            title: res.ok ? `撤单已同步 · ${target.symbol}` : `撤单失败 · ${target.symbol}`,
            detail: res.message,
          });
        })
        .finally(() => {
          setCancelingId((cur) => (cur === target.id ? null : cur));
        });
    },
    [workspaceOrders, onCancelOrder]
  );

  // Trade Provenance Modal + Independent Background Thesis Health Evaluation (Task 1 & 2)
  const [bindModalTarget, setBindModalTarget] = useState<BindStrategyTarget | null>(null);
  const [protectModalTarget, setProtectModalTarget] = useState<ProtectPositionTarget | null>(null);
  const [healthReports, setHealthReports] = useState<Record<string, ProvenanceHealthReport>>({});

  const handleRestoreProvenanceView = useCallback(
    (prov: TradeStrategyProvenance, overrideEntryPrice?: number) => {
      onSelectSymbol(prov.symbol);
      onSelectTimeframe(prov.boundTimeframe);
      onQuickSwitchStrategyMode?.(prov.strategyMode);
      setProjectedPlan(buildProjectionFromProvenance(prov, overrideEntryPrice));
      setLiveAlertToast({
        id: `restore-${prov.id}-${Date.now()}`,
        kind: 'PRICE_ALERT',
        symbol: prov.symbol,
        title: `🎯 已还原原开仓视图 · ${prov.boundTimeframe} ${SHORT_STRATEGY_LABELS[prov.strategyMode]}`,
        detail: `已切换至开仓周期与策略，并在主图投影原计划入场/SL/TP 线：${prov.entryReasonSummary}`,
      });
    },
    [onSelectSymbol, onSelectTimeframe, onQuickSwitchStrategyMode]
  );

  const handleOpenProtectPositionModal = useCallback(
    (params: {
      venueId: ExchangeId;
      symbol: SymbolId;
      side: 'LONG' | 'SHORT';
      quantity: number;
      leverage?: number;
      entryPrice: number;
      markPrice: number;
      suggestedStopLoss?: number | null;
      suggestedTakeProfit?: number | null;
      provenanceId?: string;
    }) => {
      setProtectModalTarget({
        venueId: params.venueId,
        symbol: params.symbol,
        positionSide: params.side,
        quantity: params.quantity,
        leverage: params.leverage,
        entryPrice: params.entryPrice,
        markPrice: params.markPrice > 0 ? params.markPrice : params.entryPrice,
        accountEquityUsd: liveAccountSnapshot?.totalEquityUsd,
        suggestedStopLoss: params.suggestedStopLoss,
        suggestedTakeProfit: params.suggestedTakeProfit,
        provenanceId: params.provenanceId,
      });
    },
    [liveAccountSnapshot?.totalEquityUsd]
  );

  const handleCancelLiveOpenOrder = useCallback(
    (ord: VenueOpenOrderItem) => {
      const syntheticRecord: OrderRecord = {
        id: `EXT-${ord.exchangeOrderId}`,
        symbol: ord.symbol,
        exchange: liveAccountSnapshot?.venueId ?? effectiveVenueId,
        side: ord.side,
        type: ord.type,
        quantity: ord.quantity,
        price: ord.price,
        marketType: ord.marketType,
        futuresAction: ord.futuresAction,
        reduceOnly: ord.reduceOnly,
        source: 'MANUAL',
        executionMode: 'LIVE',
        exchangeOrderId: ord.exchangeOrderId,
        clientOrderId: ord.clientOrderId,
        isConditional: ord.isConditional,
        clientAlgoId: ord.clientAlgoId,
        nativeSymbol: ord.nativeSymbol,
        timestamp: ord.timestamp,
        notionalUsdt: ord.notionalUsdt,
        feeUsdt: 0,
        status: 'OPEN',
      };
      setCancelingId(ord.exchangeOrderId);
      void onCancelOrder(syntheticRecord)
        .then((res) => {
          setFeedback({ ok: res.ok, text: res.message });
          setLiveAlertToast({
            id: `cancel-live-${ord.exchangeOrderId}-${Date.now()}`,
            kind: res.ok ? 'PRICE_ALERT' : 'RADAR_RISK',
            symbol: ord.symbol,
            title: res.ok ? `失效挂单已撤销 · ${ord.symbol}` : `撤单失败 · ${ord.symbol}`,
            detail: res.message,
          });
        })
        .finally(() => {
          setCancelingId((cur) => (cur === ord.exchangeOrderId ? null : cur));
        });
    },
    [liveAccountSnapshot?.venueId, effectiveVenueId, onCancelOrder]
  );

  // Periodically evaluate independent thesis health for all active positions & open orders on their birth-locked timeframes
  const thesisEvalItems = useMemo(() => {
    const items: Array<{
      key: string;
      symbol: SymbolId;
      positionSide: 'LONG' | 'SHORT';
      isOpenOrder: boolean;
      currentPrice: number;
      entryPrice: number;
      hasExchangeStopLoss: boolean;
      provenanceId?: string;
      provenance?: TradeStrategyProvenance;
    }> = [];

    const liveOpen = liveAccountSnapshot?.openOrders ?? [];

    if (isLiveWorkspace && showLiveAccount && liveAccountSnapshot) {
      for (const fp of liveAccountSnapshot.positions.filter((p) => p.marketType === 'FUTURES')) {
        const posSide: 'LONG' | 'SHORT' = fp.side === 'SHORT' ? 'SHORT' : 'LONG';
        const matched = matchProvenanceForPosition(provenanceRecords, {
          symbol: fp.symbol,
          side: posSide,
          marketType: 'FUTURES',
          executionMode: 'LIVE',
        });
        const protection = detectExchangeProtectionForPosition(liveOpen, {
          symbol: fp.symbol,
          side: posSide,
          avgEntryPrice: fp.avgEntryPrice,
        });
        items.push({
          key: `pos-live-fut-${fp.symbol}-${posSide}`,
          symbol: fp.symbol,
          positionSide: posSide,
          isOpenOrder: false,
          currentPrice: tickerPriceMap[fp.symbol] ?? fp.avgEntryPrice,
          entryPrice: fp.avgEntryPrice,
          hasExchangeStopLoss: protection.hasStopLoss,
          provenanceId: matched?.id,
          provenance: matched ?? undefined,
        });
      }
      for (const bal of liveHoldingsPartition.spotAndStockPositions) {
        const sym = `${bal.asset.toUpperCase()}/USDT` as SymbolId;
        const matched = matchProvenanceForPosition(provenanceRecords, {
          symbol: sym,
          side: 'LONG',
          marketType: 'SPOT',
          executionMode: 'LIVE',
        });
        items.push({
          key: `pos-live-spot-${bal.asset.toUpperCase()}`,
          symbol: sym,
          positionSide: 'LONG',
          isOpenOrder: false,
          currentPrice: bal.unitPriceUsd ?? tickerPriceMap[sym] ?? 0,
          entryPrice: bal.avgCostUsd ?? bal.unitPriceUsd ?? 0,
          hasExchangeStopLoss: false,
          provenanceId: matched?.id,
          provenance: matched ?? undefined,
        });
      }
      for (const ord of liveOpen) {
        const posSide: 'LONG' | 'SHORT' =
          ord.futuresAction === 'OPEN_SHORT' || ord.futuresAction === 'CLOSE_SHORT'
            ? 'SHORT'
            : ord.futuresAction === 'OPEN_LONG' || ord.futuresAction === 'CLOSE_LONG'
              ? 'LONG'
              : ord.side === 'SELL'
                ? 'SHORT'
                : 'LONG';
        if (isConditionalProtectiveOrder(ord)) {
          continue;
        }
        const matched = matchProvenanceForOrder(provenanceRecords, {
          symbol: ord.symbol,
          exchangeOrderId: ord.exchangeOrderId,
          clientOrderId: ord.clientOrderId,
          side: ord.side,
          futuresAction: ord.futuresAction,
          marketType: ord.marketType,
        });
        items.push({
          key: `open-live-${ord.exchangeOrderId}`,
          symbol: ord.symbol,
          positionSide: posSide,
          isOpenOrder: true,
          currentPrice: tickerPriceMap[ord.symbol] ?? ord.price,
          entryPrice: ord.price,
          hasExchangeStopLoss: false,
          provenanceId: matched?.id,
          provenance: matched ?? undefined,
        });
      }
    } else if (isPaperWorkspace) {
      for (const pos of positions) {
        const matched = matchProvenanceForPosition(provenanceRecords, {
          symbol: pos.symbol,
          side: pos.side,
          marketType: pos.marketType ?? 'SPOT',
          executionMode: 'PAPER',
        });
        items.push({
          key: `pos-paper-${pos.symbol}-${pos.side}`,
          symbol: pos.symbol,
          positionSide: pos.side,
          isOpenOrder: false,
          currentPrice: tickerPriceMap[pos.symbol] ?? pos.avgEntryPrice,
          entryPrice: pos.avgEntryPrice,
          hasExchangeStopLoss: pos.stopLossPrice > 0,
          provenanceId: matched?.id,
          provenance: matched ?? undefined,
        });
      }
    }

    for (const ord of workspaceOrders) {
      if (ord.status !== 'OPEN') continue;
      if (isConditionalProtectiveOrder(ord)) continue;
      const posSide: 'LONG' | 'SHORT' =
        ord.futuresAction === 'OPEN_SHORT' || ord.futuresAction === 'CLOSE_SHORT'
          ? 'SHORT'
          : ord.futuresAction === 'OPEN_LONG' || ord.futuresAction === 'CLOSE_LONG'
            ? 'LONG'
            : ord.side === 'SELL'
              ? 'SHORT'
              : 'LONG';
      const matched = matchProvenanceForOrder(provenanceRecords, ord);
      items.push({
        key: `open-ws-${ord.id}`,
        symbol: ord.symbol,
        positionSide: posSide,
        isOpenOrder: true,
        currentPrice: tickerPriceMap[ord.symbol] ?? ord.price,
        entryPrice: ord.price,
        hasExchangeStopLoss: Boolean(ord.stopLossPrice && ord.stopLossPrice > 0),
        provenanceId: matched?.id,
        provenance: matched ?? undefined,
      });
    }

    return items;
  }, [
    isLiveWorkspace,
    isPaperWorkspace,
    showLiveAccount,
    liveAccountSnapshot,
    liveHoldingsPartition.spotAndStockPositions,
    positions,
    workspaceOrders,
    provenanceRecords,
    tickerPriceMap,
  ]);

  const thesisEvalFingerprint = useMemo(
    () =>
      thesisEvalItems
        .map((i) => `${i.key}:${i.provenanceId ?? 'none'}:${i.hasExchangeStopLoss ? 1 : 0}`)
        .join('|'),
    [thesisEvalItems]
  );

  useEffect(() => {
    if (thesisEvalItems.length === 0) return;
    let cancelled = false;
    const runEval = async () => {
      try {
        const res = await fetch('/api/ledger/evaluate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: thesisEvalItems }),
        });
        if (!res.ok || cancelled) return;
        const payload = (await res.json()) as {
          ok?: boolean;
          reports?: Record<string, ProvenanceHealthReport>;
        };
        if (!cancelled && payload.ok && payload.reports) {
          setHealthReports(payload.reports);
        }
      } catch {
        // Non-blocking background thesis health check
      }
    };
    void runEval();
    const timer = window.setInterval(() => {
      void runEval();
    }, 25_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [thesisEvalFingerprint, thesisEvalItems.length]);

  // Notify immediately when a new high-priority Order Guardian cancel alert fires
  useEffect(() => {
    const topGuardian = orderGuardianAlerts[0];
    if (!topGuardian) return;
    if (topGuardian.id === lastGuardianAlertIdRef.current) return;
    lastGuardianAlertIdRef.current = topGuardian.id;
    setLiveAlertToast({
      id: `guardian-${topGuardian.id}-${Date.now()}`,
      kind: 'ORDER_GUARDIAN',
      symbol: topGuardian.symbol,
      title: topGuardian.title,
      detail: topGuardian.detail,
      cancelOrderId: topGuardian.orderId,
    });
    if (radarSoundEnabled) {
      playRadarChime();
    }
  }, [orderGuardianAlerts, radarSoundEnabled]);

  // Denoised top badge count: excludes closed-market review cards, includes active price alerts + live radar + guardian alerts
  const denoisedRadarBadgeCount = useMemo(
    () =>
      priceAlerts.filter((a) => a.status === 'ACTIVE').length +
      countActiveRadarBadgeSignals(radarResult?.signals ?? []) +
      orderGuardianAlerts.length,
    [priceAlerts, radarResult, orderGuardianAlerts]
  );

  // Real-time crossing evaluation for user Price Alerts (🔔) + reversal confirmation context
  useEffect(() => {
    const liveMap: Record<string, number> = {};
    for (const [sym, t] of Object.entries(tickers)) {
      if (t && Number.isFinite(t.price) && t.price > 0) {
        liveMap[sym] = t.price;
      }
    }
    if (Number.isFinite(currentPrice) && currentPrice > 0) {
      liveMap[activeSymbol] = currentPrice;
    }

    const latestBar = candles.length > 0 ? candles[candles.length - 1] : null;
    const confirmContextBySymbol = {
      [activeSymbol]: {
        latestCandle: latestBar,
        orderbookImbalanceRatio: derivativesSnapshot?.orderbookImbalanceRatio ?? null,
      },
    };

    setPriceAlerts((prev) => {
      const { nextAlerts, newlyTriggered } = evaluatePriceAlerts(
        prev,
        liveMap,
        prevPricesRef.current,
        Math.floor(Date.now() / 1000),
        confirmContextBySymbol
      );
      if (newlyTriggered.length > 0) {
        const hit = newlyTriggered[0];
        const hitMeta = getSymbolMeta(hit.symbol);
        setLiveAlertToast({
          id: `pa-hit-${hit.id}-${Date.now()}`,
          kind: 'PRICE_ALERT',
          symbol: hit.symbol,
          title: `触价提醒命中 · ${hit.symbol}`,
          detail: `${hit.condition === 'ABOVE' ? '已上穿' : '已下穿'} ${hit.targetPrice.toLocaleString(
            'en-US',
            {
              minimumFractionDigits: hitMeta.precision,
              maximumFractionDigits: hitMeta.precision,
            }
          )}${hit.confirmReason ? ` · ${hit.confirmReason}` : ''}${hit.label ? ` (${hit.label})` : ''}`,
          targetPrice: hit.targetPrice,
          side: hit.condition === 'BELOW' ? 'BUY' : 'SELL',
        });
        if (radarSoundEnabled) {
          playRadarChime();
        }
      }
      return nextAlerts;
    });

    prevPricesRef.current = liveMap;
  }, [tickers, activeSymbol, currentPrice, candles, derivativesSnapshot, radarSoundEnabled]);

  const handleAddPriceAlert = useCallback(
    (input: {
      symbol: SymbolId;
      targetPrice: number;
      condition?: 'ABOVE' | 'BELOW';
      label?: string;
      source?: 'MANUAL' | 'CHART_CTX' | 'RADAR_PLAN';
      requireReversalConfirm?: boolean;
      confirmMode?: PriceAlertConfirmMode;
      expiresAt?: number | null;
      sessionFilter?: PriceAlertSessionFilter;
    }) => {
      const symLivePx =
        input.symbol === activeSymbol
          ? currentPrice
          : (tickers[input.symbol]?.price ?? currentPrice);
      const next: ChartPriceAlert = {
        ...createPriceAlert({
          symbol: input.symbol,
          targetPrice: input.targetPrice,
          currentPrice: symLivePx,
          condition: input.condition,
          label: input.label,
          source: input.source,
          requireReversalConfirm: input.requireReversalConfirm,
        }),
        confirmMode: input.confirmMode ?? 'TOUCH_ONLY',
        expiresAt: input.expiresAt ?? null,
        sessionFilter: input.sessionFilter ?? 'ALL_24X7',
        syncState: 'LOCAL',
      };
      setPriceAlerts((prev) => [next, ...prev].slice(0, 60));
      if (input.source === 'CHART_CTX') {
        setRightDockTab('radar');
      }
      void createServerPriceAlert({
        symbol: next.symbol,
        targetPrice: next.targetPrice,
        condition: next.condition,
        currentPrice: symLivePx,
        label: next.label,
        source: next.source,
        requireReversalConfirm: next.requireReversalConfirm,
        confirmMode: next.confirmMode,
        expiresAt: next.expiresAt,
        sessionFilter: next.sessionFilter,
      })
        .then((res) => {
          if (!res.ok || !res.alert) return;
          setPriceAlerts((prev) =>
            prev.map((a) => (a.id === next.id ? res.alert! : a))
          );
        })
        .catch(() => {
          // Remains LOCAL until next sync
        });
    },
    [activeSymbol, currentPrice, tickers]
  );

  const handleCreatePlanAlerts = useCallback(
    (plan: ChartRadarPlanProjection): number => {
      const symLivePx =
        plan.symbol === activeSymbol
          ? currentPrice
          : (tickers[plan.symbol]?.price ?? plan.entryPrice);
      let addedCount = 0;
      let createdBatch: ChartPriceAlert[] = [];
      setPriceAlerts((prev) => {
        const batch = buildPlanAlertsFromProjection(plan, symLivePx, prev).map((item) => ({
          ...item,
          syncState: 'LOCAL' as const,
        }));
        addedCount = batch.length;
        createdBatch = batch;
        if (batch.length === 0) return prev;
        return [...batch, ...prev].slice(0, 60);
      });
      for (const item of createdBatch) {
        void createServerPriceAlert({
          symbol: item.symbol,
          targetPrice: item.targetPrice,
          condition: item.condition,
          currentPrice: item.createdPrice,
          label: item.label,
          source: item.source,
          requireReversalConfirm: item.requireReversalConfirm,
        })
          .then((res) => {
            if (!res.ok || !res.alert) return;
            setPriceAlerts((prev) =>
              prev.map((a) => (a.id === item.id ? res.alert! : a))
            );
          })
          .catch(() => {});
      }
      return addedCount;
    },
    [activeSymbol, currentPrice, tickers]
  );

  const handleDeletePriceAlert = useCallback((alertId: string) => {
    setPriceAlerts((prev) => prev.filter((a) => a.id !== alertId));
    void deleteServerPriceAlert(alertId).catch(() => {});
  }, []);

  const handleTogglePriceAlertEnabled = useCallback((alertId: string, enabled: boolean) => {
    setPriceAlerts((prev) =>
      prev.map((a) =>
        a.id === alertId
          ? { ...a, status: enabled ? 'ACTIVE' : 'DISABLED', enabled }
          : a
      )
    );
    void patchServerPriceAlert(alertId, { enabled })
      .then((res) => {
        if (!res.ok || !res.alert) return;
        setPriceAlerts((prev) => prev.map((a) => (a.id === alertId ? res.alert! : a)));
      })
      .catch(() => {});
  }, []);

  const handleRearmPriceAlert = useCallback(
    (alertId: string) => {
      let livePxForServer = currentPrice;
      setPriceAlerts((prev) =>
        prev.map((a) => {
          if (a.id !== alertId) return a;
          const livePx =
            a.symbol === activeSymbol ? currentPrice : (tickers[a.symbol]?.price ?? a.createdPrice);
          livePxForServer = livePx;
          return rearmPriceAlert(a, livePx);
        })
      );
      void patchServerPriceAlert(alertId, { rearm: true, currentPrice: livePxForServer })
        .then((res) => {
          if (!res.ok || !res.alert) return;
          setPriceAlerts((prev) => prev.map((a) => (a.id === alertId ? res.alert! : a)));
        })
        .catch(() => {});
    },
    [activeSymbol, currentPrice, tickers]
  );

  const handleAlertToOrder = useCallback(
    (alert: ChartPriceAlert) => {
      handleApplyRadarPrefill({
        id: `alert-ord-${alert.id}-${Date.now()}`,
        symbol: alert.symbol,
        side: alert.condition === 'BELOW' ? 'BUY' : 'SELL',
        orderType: 'LIMIT',
        limitPrice: alert.targetPrice,
        badge: alert.label ? `提醒转挂单 · ${alert.label}` : '触价提醒转挂单',
        reason: `${alert.condition === 'ABOVE' ? '上穿' : '下穿'} ${alert.targetPrice} 提醒位带入限价委托`,
      });
    },
    [handleApplyRadarPrefill]
  );

  const handleProjectPlan = useCallback(
    (plan: ChartRadarPlanProjection | null) => {
      setProjectedPlan(plan);
      if (plan && !activeIndicators.includes('radar_plan')) {
        onToggleIndicator('radar_plan');
      }
    },
    [activeIndicators, onToggleIndicator]
  );

  const handleSelectFeedSignal = useCallback(
    (signal: RadarSignalItem) => {
      if (signal.symbol !== activeSymbol) {
        handleSelectSymbolWithDefaultQty(signal.symbol);
      }
      if (signal.timeframe !== activeTimeframe) {
        onSelectTimeframe(signal.timeframe);
      }
      const nextProj = buildProjectionFromRadarSignal(signal);
      if (nextProj) {
        setProjectedPlan(nextProj);
        if (!activeIndicators.includes('radar_plan')) {
          onToggleIndicator('radar_plan');
        }
      } else {
        setProjectedPlan(null);
      }
      setMobileSection('chart');
    },
    [
      activeIndicators,
      activeSymbol,
      activeTimeframe,
      handleSelectSymbolWithDefaultQty,
      onSelectTimeframe,
      onToggleIndicator,
    ]
  );

  const handleAskAiAboutRadarSignal = useCallback(
    (symbol: SymbolId, prompt: string) => {
      if (symbol !== activeSymbol) {
        handleSelectSymbolWithDefaultQty(symbol);
      }
      if (onOpenGlobalAgent) {
        onOpenGlobalAgent(prompt, true);
        return;
      }
      setAiPluginOpen(true);
      setExternalAiPrompt({
        id: `radar-ai-${symbol}-${Date.now()}`,
        text: prompt,
      });
    },
    [activeSymbol, handleSelectSymbolWithDefaultQty, onOpenGlobalAgent]
  );

  // Consume Tier-2 Agent UI Directives (project plan on chart, prefill order ticket, create smart alert)
  const lastDirectiveIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!agentDirectiveEnvelope || agentDirectiveEnvelope.id === lastDirectiveIdRef.current) return;
    lastDirectiveIdRef.current = agentDirectiveEnvelope.id;
    const { directive } = agentDirectiveEnvelope;
    onConsumeAgentDirective?.();

    if (directive.type === 'PROJECT_PLAN_ON_CHART') {
      const p = directive.payload;
      const validGeo =
        (p.direction === 'LONG' && p.stopLossPrice < p.entryPrice && p.targetPrice > p.entryPrice) ||
        (p.direction === 'SHORT' && p.stopLossPrice > p.entryPrice && p.targetPrice < p.entryPrice);
      if (!validGeo) return;
      if (p.symbol !== activeSymbol) {
        handleSelectSymbolWithDefaultQty(p.symbol);
      }
      if (!activeIndicators.includes('radar_plan')) {
        onToggleIndicator('radar_plan');
      }
      setProjectedPlan({
        id: `agent-proj-${Date.now()}`,
        symbol: p.symbol,
        timeframe: p.timeframe,
        direction: p.direction,
        title: p.title,
        convictionScore: 80,
        entryPrice: p.entryPrice,
        stopLossPrice: p.stopLossPrice,
        tp1Price: p.tp1Price,
        tp2Price: p.tp2Price,
        tp1Source: p.tp1Source,
        tp2Source: p.tp2Source,
        targetPrice: p.targetPrice,
        riskRewardRatio: p.riskRewardRatio,
        entryMode: p.entryMode,
        tag: p.tag,
      });
    } else if (directive.type === 'PREFILL_ORDER_TICKET') {
      const p = directive.payload;
      if (p.actionability === 'WATCH_ONLY' || p.actionability === 'NO_TRADE') {
        setFeedback({
          ok: false,
          text: 'Agent 观察/禁交易状态指令已被风控拦截，不会预填订单。',
        });
        return;
      }
      handleApplyRadarPrefill({
        id: `agent-prefill-${Date.now()}`,
        symbol: p.symbol,
        timeframe: p.timeframe ?? activeTimeframe,
        side: p.side,
        orderType: p.orderType,
        limitPrice: p.limitPrice,
        stopLossPrice: p.stopLossPrice,
        takeProfitPrice: p.takeProfitPrice,
        takeProfit2Price: p.takeProfit2Price,
        leverage: p.leverage,
        riskBudgetPct: p.riskBudgetPct,
        actionability: p.actionability ?? 'ACTIONABLE',
        badge: 'Agent 预填（待复核）',
        reason: p.reason,
        allowFuturesAutoRoute: false,
      });
      openRightDockTab('order');
    } else if (directive.type === 'CREATE_SMART_ALERT') {
      const p = directive.payload;
      handleAddPriceAlert({
        symbol: p.symbol,
        targetPrice: p.targetPrice,
        condition: p.condition,
        label: p.label,
        source: 'RADAR_PLAN',
        requireReversalConfirm: p.requireReversalConfirm,
      });
    }
  }, [
    agentDirectiveEnvelope,
    activeSymbol,
    activeTimeframe,
    activeIndicators,
    handleSelectSymbolWithDefaultQty,
    handleApplyRadarPrefill,
    handleAddPriceAlert,
    onToggleIndicator,
    onConsumeAgentDirective,
    openRightDockTab,
  ]);

  // Sync compact terminal ambient slice up to App.tsx for Global Agent Copilot & MCP Resource
  useEffect(() => {
    if (!onSyncAgentTerminalPatch) return;
    const activeSig =
      (radarResult?.signals ?? []).find(
        (s) => s.symbol === activeSymbol && (s.kind === 'LONG_OPPORTUNITY' || s.kind === 'SHORT_OPPORTUNITY')
      ) ??
      (radarResult?.signals ?? []).find((s) => s.symbol === activeSymbol) ??
      null;

    const numPrice = Number(limitPriceInput) || activeTicker?.price || effectivePrice;
    const numQty = Number(quantityInput) || 0;
    const slNum = tpSlEnabled && stopLossInput ? Number(stopLossInput) : null;
    const tp1Num = tpSlEnabled && takeProfitInput ? Number(takeProfitInput) : null;
    const tp2Num = tpSlEnabled && takeProfit2Input ? Number(takeProfit2Input) : null;
    const ticketDraft: AmbientTicketDraft = {
      symbol: activeSymbol,
      side: effectiveTicketSide,
      orderType,
      limitPrice: numPrice,
      quantity: numQty,
      leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
      marketType: effectiveMarketType,
      stopLossPrice: slNum && Number.isFinite(slNum) ? slNum : null,
      takeProfitPrice: tp1Num && Number.isFinite(tp1Num) ? tp1Num : null,
      takeProfit2Price: tp2Num && Number.isFinite(tp2Num) ? tp2Num : null,
      riskBudgetPct: globalRiskBudgetPct,
      estimatedRr: blendedTpSlSummary?.blendedRr ?? tpSlValidation?.riskRewardRatio ?? null,
      riskGateStatus: preTradePreview.approved ? 'PASS' : 'BLOCKED',
      riskGateReason: preTradePreview.approved ? undefined : preTradePreview.reason,
    };

    onSyncAgentTerminalPatch({
      selectedRegion: selectedRegion
        ? {
            barCount: selectedRegion.barCount,
            openPrice: selectedRegion.openPrice,
            closePrice: selectedRegion.closePrice,
            highPrice: selectedRegion.highPrice,
            lowPrice: selectedRegion.lowPrice,
            priceChangePct: selectedRegion.priceChangePct,
            rangePct: selectedRegion.rangePct,
          }
        : null,
      ticketDraft,
      activeRadarSignal: activeSig
        ? (() => {
            const actionability = resolveSignalActionability(activeSig);
            const projected = buildProjectionFromRadarSignal(activeSig);
            const direction =
              activeSig.signalDirection ??
              (projected ? projected.direction : 'NEUTRAL');
            return {
              id: activeSig.id,
              kind: activeSig.kind,
              score: activeSig.score,
              plainSummary: activeSig.plainSummary ?? activeSig.headline,
              actionability,
              direction,
              entryPrice: projected?.entryPrice,
              stopLossPrice: projected?.stopLossPrice,
              tp1Price: projected?.tp1Price,
              tp2Price: projected?.tp2Price,
              tp1Source: projected?.tp1Source,
              tp2Source: projected?.tp2Source,
              riskRewardRatio: projected?.riskRewardRatio,
            };
          })()
        : null,
    });
  }, [
    onSyncAgentTerminalPatch,
    activeSymbol,
    radarResult,
    selectedRegion,
    effectiveTicketSide,
    orderType,
    limitPriceInput,
    activeTicker?.price,
    effectivePrice,
    quantityInput,
    effectiveMarketType,
    futuresLeverage,
    tpSlEnabled,
    stopLossInput,
    takeProfitInput,
    takeProfit2Input,
    globalRiskBudgetPct,
    blendedTpSlSummary,
    tpSlValidation,
    preTradePreview,
  ]);

  const activeAlertsCount = useMemo(
    () => priceAlerts.filter((a) => a.status === 'ACTIVE').length,
    [priceAlerts]
  );

  const handleCycleSymbol = useCallback(
    (dir: 'prev' | 'next') => {
      const pool = filteredSymbols.length > 1 ? filteredSymbols : catalogSymbols.length > 0 ? catalogSymbols : SYMBOLS;
      const next = getAdjacentSymbol(activeSymbol, dir, pool);
      handleSelectSymbolWithDefaultQty(next);
    },
    [activeSymbol, filteredSymbols, catalogSymbols, handleSelectSymbolWithDefaultQty]
  );

  // Global terminal keyboard shortcuts: Cmd/Ctrl+K or / (Quick Search), F (Immersive), Esc, [/] (Cycle), 1-6 (Timeframe)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSwitcherOpen((v) => !v);
        return;
      }

      if (e.key === 'Escape') {
        if (strategyDrawerOpen) {
          setStrategyDrawerOpen(false);
          return;
        }
        if (indicatorModalOpen) {
          setIndicatorModalOpen(false);
          return;
        }
        if (brushMode) {
          setBrushMode(false);
          return;
        }
        if (quickSwitcherOpen) {
          setQuickSwitcherOpen(false);
          return;
        }
        if (immersiveMode && immersiveRightPanel !== null) {
          setImmersiveRightPanel(null);
          return;
        }
        if (immersiveMode) {
          setImmersiveMode(false);
          return;
        }
      }

      if (isEditing || quickSwitcherOpen || indicatorModalOpen) return;

      if (e.key === '/') {
        e.preventDefault();
        setQuickSwitcherOpen(true);
        return;
      }
      if (e.key.toLowerCase() === 'b' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setBrushMode((v) => !v);
        return;
      }
      if (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setImmersiveMode((v) => !v);
        return;
      }
      if (e.key === '[') {
        e.preventDefault();
        handleCycleSymbol('prev');
        return;
      }
      if (e.key === ']') {
        e.preventDefault();
        handleCycleSymbol('next');
        return;
      }
      if (e.key >= '1' && e.key <= '8' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tf = TIMEFRAMES[Number(e.key) - 1];
        if (tf) {
          e.preventDefault();
          onSelectTimeframe(tf);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    quickSwitcherOpen,
    indicatorModalOpen,
    strategyDrawerOpen,
    brushMode,
    immersiveMode,
    immersiveRightPanel,
    handleCycleSymbol,
    onSelectTimeframe,
  ]);

  const handleSizeShortcut = (pct: number) => {
    const isOpeningOrder =
      effectiveMarketType === 'FUTURES'
        ? futuresAction === 'OPEN_LONG' || futuresAction === 'OPEN_SHORT'
        : side === 'BUY';

    const isBinanceTradFiFutures =
      effectiveVenueId === 'binance' &&
      effectiveMarketType === 'FUTURES' &&
      isBinanceTradFiUsSymbol(activeSymbol);
    const effectiveLot = isBinanceTradFiFutures
      ? 0.01
      : effectiveMarketType === 'FUTURES' && meta.assetClass === 'CRYPTO'
        ? Math.max(meta.lotSize, activeSymbol.startsWith('BTC') || activeSymbol.startsWith('ETH') ? 0.001 : meta.lotSize)
        : meta.lotSize;
    const effectiveQtyPrecision = isBinanceTradFiFutures ? 2 : meta.qtyPrecision;

    if (isOpeningOrder) {
      const lev = effectiveMarketType === 'FUTURES' ? futuresLeverage : 1;
      const availableUsd = getActiveWalletAvailableUsd(walletBalancesContext, effectiveMarketType);
      const feeBuffer = pct >= 0.99 ? 0.97 : 0.99;
      const maxOrderCap =
        riskConfig.maxOrderNotionalUsdt > 0
          ? riskConfig.maxOrderNotionalUsdt * 0.95
          : Number.POSITIVE_INFINITY;
      const targetNotional = Math.min(
        availableUsd * pct * lev * feeBuffer,
        maxOrderCap
      );
      const rawQty =
        effectivePrice > 0 ? targetNotional / (effectivePrice * meta.contractMultiplier) : 0;
      const qty = roundQtyDown(rawQty, effectiveLot, effectiveQtyPrecision);
      setQuantityInput(String(qty > 0 ? qty : 0));
    } else {
      const qty = roundQtyDown(activeWalletHoldingQty * pct, effectiveLot, effectiveQtyPrecision);
      setQuantityInput(String(qty > 0 ? qty : 0));
    }
    setFeedback(null);
  };

  // Single canonical ScenarioDecisionSnapshot computed via strict pure filter-first selector
  // (NEVER defaults missing setup to LONG, NEVER fabricates -2%/+6% or fresh timestamps)
  const activeScenarioDecision = useMemo<ScenarioDecisionSnapshot>(() => {
    const realQuoteSec =
      candles.length > 0 && Number.isFinite(candles[candles.length - 1].time)
        ? candles[candles.length - 1].time
        : null;

    return buildLiveScenarioDecision({
      venueId: effectiveVenueId,
      symbol: activeSymbol,
      marketType: effectiveMarketType,
      holdingIntent: scenarioHoldingIntent,
      style: scenarioStyle,
      chartTimeframe: activeTimeframe,
      signals: radarResult?.signals ?? [],
      candles,
      currentPrice,
      precision: meta.precision,
      hasOpenPosition: activeWalletHoldingQty > 1e-8,
      isRiskBlocked: circuitBreakerTripped,
      riskBlockReason: circuitBreakerTripped
        ? '风控熔断已触发，已禁止所有新开仓（保留已有持仓平仓与保护）。'
        : undefined,
      nowSec: Math.floor(Date.now() / 1000),
      quoteUpdatedAtSec: realQuoteSec,
    });
  }, [
    tickers,
    effectiveVenueId,
    effectiveMarketType,
    scenarioHoldingIntent,
    scenarioStyle,
    activeTimeframe,
    candles,
    radarResult?.signals,
    activeSymbol,
    currentPrice,
    meta.precision,
    activeWalletHoldingQty,
    circuitBreakerTripped,
  ]);

  // Read-only key chart/plan levels for OrderBook wall confluence (strictly validated plan + active alerts)
  const orderBookKeyLevels = useMemo<OrderBookKeyLevel[]>(() => {
    const levels: OrderBookKeyLevel[] = [];
    if (activeScenarioDecision.hasExecutablePlan && activeScenarioDecision.plan) {
      const p = activeScenarioDecision.plan;
      if (Number.isFinite(p.referenceEntryPrice) && p.referenceEntryPrice > 0) {
        levels.push({ price: p.referenceEntryPrice, label: '计划区', kind: 'ENTRY' });
      }
      if (Number.isFinite(p.stopLossPrice) && p.stopLossPrice > 0) {
        levels.push({ price: p.stopLossPrice, label: '止损位', kind: 'SL' });
      }
      if (Number.isFinite(p.tp1Price) && p.tp1Price > 0) {
        levels.push({ price: p.tp1Price, label: '目标位', kind: 'TP' });
      }
    }
    const activeSymAlerts = priceAlerts
      .filter((a) => a.status === 'ACTIVE' && a.symbol === activeSymbol && Number.isFinite(a.targetPrice) && a.targetPrice > 0)
      .slice(0, 4);
    for (const alert of activeSymAlerts) {
      levels.push({ price: alert.targetPrice, label: '提醒位', kind: 'LEVEL' });
    }
    return levels;
  }, [activeScenarioDecision.hasExecutablePlan, activeScenarioDecision.plan, priceAlerts, activeSymbol]);

  // Live Order Preview deviation evaluation (returns null in OBSERVE_ONLY; NEVER moves SL/TP when entry changes!)
  const orderDeviationEvaluation = useMemo<EntryDeviationEvaluation | null>(() => {
    if (!activeScenarioDecision.hasExecutablePlan || !activeScenarioDecision.plan) {
      return null;
    }
    const proposedPx =
      orderType === 'LIMIT' && Number.isFinite(Number(limitPriceInput)) && Number(limitPriceInput) > 0
        ? Number(limitPriceInput)
        : effectivePrice;
    const planGeometry = {
      ...activeScenarioDecision.plan,
      stopLossPrice:
        tpSlEnabled && parsedStopLoss && parsedStopLoss > 0
          ? parsedStopLoss
          : activeScenarioDecision.plan.stopLossPrice,
      tp1Price:
        tpSlEnabled && parsedTakeProfit && parsedTakeProfit > 0
          ? parsedTakeProfit
          : activeScenarioDecision.plan.tp1Price,
    };
    return evaluateEntryDeviation({
      plan: planGeometry,
      proposedEntryPrice: proposedPx,
      quantity: Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : undefined,
      contractMultiplier: meta.contractMultiplier,
      lotSize: meta.lotSize,
      feeRate: effectiveMarketType === 'FUTURES' ? 0.0005 : 0.001,
      slippageBps: 5,
    });
  }, [
    orderType,
    limitPriceInput,
    effectivePrice,
    activeScenarioDecision.hasExecutablePlan,
    activeScenarioDecision.plan,
    tpSlEnabled,
    parsedStopLoss,
    parsedTakeProfit,
    parsedQty,
    meta.contractMultiplier,
    meta.lotSize,
    effectiveMarketType,
  ]);

  const handleSwitchOrderMarketType = useCallback(
    (nextType: MarketType) => {
      const check = validateProductSelectionChange({
        requestedMarketType: nextType,
        currentMarketType: effectiveMarketType,
        spotAvailableUsd: getActiveWalletAvailableUsd(walletBalancesContext, 'SPOT'),
        futuresAvailableUsd: getActiveWalletAvailableUsd(walletBalancesContext, 'FUTURES'),
        requiredNotionalUsd: Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty * effectivePrice : 0,
        hasActiveDraft: Boolean(radarPrefill || limitPriceInput || stopLossInput || takeProfitInput),
      });
      setOrderMarketType(check.resolvedMarketType);
      if (check.mustInvalidateStaleDraft) {
        setRadarPrefill(null);
        setLimitPriceInput('');
        setStopLossInput('');
        setTakeProfitInput('');
        setTpSlEnabled(false);
        setOrderDeviationIntent('UNSPECIFIED');
        setIndependentIdeaMode(false);
        setFeedback(check.notice ? { ok: true, text: check.notice } : null);
      } else {
        setFeedback(null);
      }
    },
    [
      effectiveMarketType,
      walletBalancesContext,
      parsedQty,
      effectivePrice,
      radarPrefill,
      limitPriceInput,
      stopLossInput,
      takeProfitInput,
    ]
  );

  const handleHighlightScenarioZone = useCallback(
    (dec: ScenarioDecisionSnapshot) => {
      if (!dec.canProjectOnChart || !dec.hasExecutablePlan || !dec.plan || !dec.direction) {
        return;
      }
      handleProjectPlan({
        id: dec.decisionId,
        symbol: dec.symbol,
        timeframe: dec.chartTimeframe,
        direction: dec.direction,
        title: `${dec.scenarioLabel} · ${dec.actionHeadline}`,
        convictionScore: dec.status === 'IN_PLAN_ZONE' ? 82 : 64,
        entryPrice: dec.plan.referenceEntryPrice,
        stopLossPrice: dec.plan.stopLossPrice,
        tp1Price: dec.plan.tp1Price,
        targetPrice: dec.plan.tp1Price,
        cancelIfPriceExceeds: dec.plan.stopLossPrice,
        riskRewardRatio: dec.deviationSummary?.originalRr ?? 2,
        tag: `原计划区 ${dec.plan.zoneLow}–${dec.plan.zoneHigh}`,
      });
    },
    [handleProjectPlan]
  );

  const handleCreateScenarioReturnAlert = useCallback(
    (dec: ScenarioDecisionSnapshot) => {
      if (!dec.canCreateEntryAlert || !dec.hasExecutablePlan || !dec.plan || !dec.direction) return;
      const targetPrice = dec.direction === 'LONG' ? dec.plan.zoneHigh : dec.plan.zoneLow;
      handleAddPriceAlert({
        symbol: dec.symbol,
        targetPrice,
        condition: dec.direction === 'LONG' ? 'BELOW' : 'ABOVE',
        label: `回到计划区 (${dec.plan.zoneLow}–${dec.plan.zoneHigh})`,
        source: 'RADAR_PLAN',
      });
    },
    [handleAddPriceAlert]
  );

  const handlePrefillFromScenarioDecision = useCallback(
    (dec: ScenarioDecisionSnapshot, asIndependentIdea = false) => {
      if (asIndependentIdea) {
        const indepCheck = validateTicketPrefillAndSubmit({
          intent: 'INDEPENDENT_MANUAL_IDEA',
          sourceSymbol: dec.symbol,
          sourceMarketType: dec.sourceMarketType,
          sourceVenueId: dec.exchange,
          targetSymbol: activeSymbol,
          targetMarketType: effectiveMarketType,
          targetVenueId: effectiveVenueId,
        });
        if (!indepCheck.ok) {
          setFeedback({
            ok: false,
            text: indepCheck.reason ?? '市场或品种不一致，无法载入独立想法。',
          });
          return;
        }
        // Explicit independent manual idea: clear system prefill, do NOT fabricate SL/TP when no plan exists
        setRadarPrefill(null);
        setIndependentIdeaMode(true);
        setOrderDeviationIntent('INDEPENDENT_IDEA');
        setOrderType('LIMIT');
        if (dec.currentPrice > 0) {
          setLimitPriceInput(String(dec.currentPrice));
        }
        if (dec.hasExecutablePlan && dec.plan) {
          setTpSlEnabled(true);
          setStopLossInput(String(dec.plan.stopLossPrice));
          setTakeProfitInput(String(dec.plan.tp1Price));
        } else {
          setTpSlEnabled(false);
          setStopLossInput('');
          setTakeProfitInput('');
        }
        openRightDockTab('order');
        return;
      }

      const prefillGuard = validateTicketPrefillAndSubmit({
        intent: 'SCENARIO_PLAN',
        decision: dec,
        targetSymbol: activeSymbol,
        targetMarketType: effectiveMarketType,
        targetVenueId: effectiveVenueId,
      });
      if (!prefillGuard.ok || !dec.plan || !dec.direction) {
        setFeedback({
          ok: false,
          text:
            prefillGuard.reason ??
            '当前场景为仅观察或已作废状态，禁止预填新开仓委托。',
        });
        return;
      }
      setOrderType('LIMIT');
      setLimitPriceInput(String(dec.plan.referenceEntryPrice));
      setTpSlEnabled(true);
      setStopLossInput(String(dec.plan.stopLossPrice));
      setTakeProfitInput(String(dec.plan.tp1Price));
      setIndependentIdeaMode(false);
      setOrderDeviationIntent('FOLLOW_PLAN');
      setRadarPrefill({
        id: dec.decisionId,
        symbol: dec.symbol,
        timeframe: dec.decisionTimeframe,
        marketType: dec.sourceMarketType ?? effectiveMarketType,
        side: dec.direction === 'SHORT' ? 'SELL' : 'BUY',
        orderType: 'LIMIT',
        limitPrice: dec.plan.referenceEntryPrice,
        stopLossPrice: dec.plan.stopLossPrice,
        takeProfitPrice: dec.plan.tp1Price,
        actionability: 'ACTIONABLE',
        badge: `${dec.scenarioLabel} · 按原计划`,
        reason: dec.oneLineConclusion,
        allowFuturesAutoRoute: false,
      });
      openRightDockTab('order');
    },
    [activeSymbol, effectiveMarketType, effectiveVenueId, openRightDockTab]
  );

  const handleSavePostHocAnnotation = useCallback(
    (roundId: string, ann: { userIntent: UserDecisionIntent; note: string }) => {
      setBatch1ReviewState((prev) => {
        const list = prev.postHocByRoundId[roundId] ?? [];
        const nextAnn: PostHocAnnotation = {
          annotationId: `PHA-${roundId}-${list.length + 1}-${Date.now()}`,
          annotatedAtSec: Math.floor(Date.now() / 1000),
          isPostHocAnnotation: true,
          userIntent: ann.userIntent,
          note: ann.note,
        };
        const next: StoredBatch1ReviewState = {
          ...prev,
          postHocByRoundId: {
            ...prev.postHocByRoundId,
            [roundId]: [...list, nextAnn],
          },
        };
        saveBatch1ReviewState(next);
        return next;
      });
    },
    []
  );


  const recordLocalPaperFillForReview = useCallback(
    (params: {
      orderId: string;
      symbol: SymbolId;
      side: 'BUY' | 'SELL';
      direction: 'LONG' | 'SHORT';
      orderType: 'MARKET' | 'LIMIT';
      submittedPrice: number;
      fillPrice: number;
      quantity: number;
      stopLossPrice?: number;
      takeProfitPrice?: number;
    }) => {
      const nowSec = Math.floor(Date.now() / 1000);
      const hasValidPlan = Boolean(activeScenarioDecision.hasExecutablePlan && activeScenarioDecision.plan);
      const isIndep = independentIdeaMode || orderDeviationIntent === 'INDEPENDENT_IDEA' || !hasValidPlan;
      const planGeom = activeScenarioDecision.plan;
      const attr = createFourFactLedgerRecord({
        planId: isIndep || !hasValidPlan ? null : activeScenarioDecision.planId,
        planVersion: isIndep || !hasValidPlan ? null : activeScenarioDecision.version,
        orderId: params.orderId,
        tradeIds: [`PAPER-TRD-${params.orderId}`],
        instrumentKey: `${effectiveVenueId.toUpperCase()}:${params.symbol}`,
        direction: params.direction,
        ideaOrigin: isIndep ? 'PERSONAL_PLAN' : 'SYSTEM_SCENARIO',
        executionMethod: 'PAPER_SIM',
        userIntent: isIndep ? (independentIdeaMode ? 'INDEPENDENT_IDEA' : orderDeviationIntent) : orderDeviationIntent,
        snapshotA:
          isIndep || !planGeom
            ? null
            : {
                frozenAtSec: activeScenarioDecision.marketTimeUtcSec,
                scenarioLabel: activeScenarioDecision.scenarioLabel,
                zoneLow: planGeom.zoneLow,
                zoneHigh: planGeom.zoneHigh,
                referenceEntryPrice: planGeom.referenceEntryPrice,
                stopLossPrice: planGeom.stopLossPrice,
                tp1Price: planGeom.tp1Price,
                plannedRr: activeScenarioDecision.deviationSummary?.originalRr ?? null,
                version: activeScenarioDecision.version,
              },
        snapshotB: {
          confirmedAtSec: nowSec,
          submittedPrice: params.submittedPrice,
          orderType: params.orderType,
          quantity: params.quantity,
          stopLossPrice: params.stopLossPrice ?? null,
          tp1Price: params.takeProfitPrice ?? null,
          priceAtDecision: currentPrice,
          explicitIntent: isIndep
            ? (independentIdeaMode ? 'INDEPENDENT_IDEA' : orderDeviationIntent)
            : orderDeviationIntent,
          independentIdeaOfPlanId:
            isIndep && hasValidPlan ? activeScenarioDecision.planId : undefined,
        },
        snapshotC: {
          reportedAtSec: nowSec,
          avgFillPrice: params.fillPrice,
          filledQuantity: params.quantity,
          feeUsd: Number((params.fillPrice * params.quantity * 0.0005).toFixed(4)),
          protectionStatus: params.stopLossPrice ? 'VERIFIED' : 'UNVERIFIED',
          protectedQty: params.stopLossPrice ? params.quantity : 0,
        },
      });
      const fill: RawPositionFillInput = {
        tradeId: `PAPER-TRD-${params.orderId}`,
        orderId: params.orderId,
        instrumentKey: `${effectiveVenueId.toUpperCase()}:${params.symbol}`,
        side: params.side,
        price: params.fillPrice,
        quantity: params.quantity,
        feeUsd: Number((params.fillPrice * params.quantity * 0.0005).toFixed(4)),
        timestampSec: nowSec,
        planId: attr.planId,
        planVersion: attr.planVersion,
        attribution: attr,
      };
      setBatch1ReviewState((prev) => {
        const next: StoredBatch1ReviewState = {
          ...prev,
          paperFills: [...prev.paperFills, fill],
        };
        saveBatch1ReviewState(next);
        return next;
      });
    },
    [
      independentIdeaMode,
      orderDeviationIntent,
      activeScenarioDecision,
      effectiveVenueId,
      currentPrice,
    ]
  );

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const boundary = validateWorkspaceOrderBoundary({
      workspaceMode,
      executionMode: effectiveExecutionMode,
      venueId: effectiveVenueId,
    });
    if (!boundary.ok) {
      setFeedback({ ok: false, text: boundary.reason ?? '执行模式与当前工作区隔离规则冲突' });
      return;
    }
    if (isBinanceLiveUsEquity && effectiveMarketType === 'SPOT') {
      const tradFiSym = mapToBinanceFuturesSymbol(activeSymbol);
      const tokenHint = binanceTokenizedSpotAlternative
        ? `、切换币安代币化现货 (${binanceTokenizedSpotAlternative})`
        : '';
      const brokerHint = usEquitySpotBroker ? `或改用 ${usEquitySpotBroker.name} 买正股` : '或改用美股券商买正股';
      setFeedback({
        ok: false,
        text: `币安通道对 ${activeSymbol} 仅支持 U本位美股永续 (${tradFiSym})，不支持直接下美股正股现货。请点上方「切回永续合约」${tokenHint}${brokerHint}。`,
      });
      return;
    }
    // Enforce exact same-instrument & same-market isolation if order originates from a radar/scenario prefill
    if (radarPrefill && !independentIdeaMode && !effectiveReduceOnly) {
      const isOpeningTicket =
        effectiveMarketType === 'FUTURES'
          ? futuresAction === 'OPEN_LONG' || futuresAction === 'OPEN_SHORT'
          : effectiveTicketSide === 'BUY';
      if (isOpeningTicket) {
        const submitGuard = validateTicketPrefillAndSubmit({
          intent: 'RADAR_PREFILL',
          sourceSymbol: radarPrefill.symbol,
          sourceMarketType: inferSignalMarketType(radarPrefill.symbol, radarPrefill.marketType),
          targetSymbol: activeSymbol,
          targetMarketType: effectiveMarketType,
          targetVenueId: effectiveVenueId,
        });
        if (!submitGuard.ok) {
          setFeedback({
            ok: false,
            text:
              submitGuard.reason ??
              '预填来源品种/市场与当前下单目标不一致，已拦截提交以防跨市场透传策略价。',
          });
          return;
        }
      }
    }
    if (tpSlValidation && !tpSlValidation.valid) {
      setFeedback({ ok: false, text: tpSlValidation.error ?? '止盈/止损价格方向无效，请检查' });
      return;
    }
    if (blendedTpSlSummary && !blendedTpSlSummary.valid) {
      setFeedback({ ok: false, text: blendedTpSlSummary.error ?? 'TP2 远端止盈价方向无效，请检查' });
      return;
    }
    const requiresNakedSlConfirm =
      effectiveMarketType === 'FUTURES' &&
      (futuresAction === 'OPEN_LONG' || futuresAction === 'OPEN_SHORT') &&
      (!tpSlEnabled || parsedStopLoss === undefined || !Number.isFinite(parsedStopLoss) || parsedStopLoss <= 0);
    if (requiresNakedSlConfirm && !nakedSlConfirmed) {
      setNakedSlConfirmed(true);
      setFeedback({
        ok: false,
        text: '⚠️ 裸仓开单二次确认：当前合约开仓未附带止损保护！请点击「开启默认止损」，或再次点击下方提交按钮确认裸仓发送。',
      });
      return;
    }
    setNakedSlConfirmed(false);
    const totalQty =
      Number.isFinite(parsedQty) && parsedQty > 0 ? normalizedPreview.normalizedQty : 0;
    const shouldSplitTp =
      tpSlEnabled &&
      splitTpEnabled &&
      openingDirection !== null &&
      parsedTakeProfit !== undefined &&
      parsedTakeProfit2 !== undefined &&
      Number.isFinite(parsedTakeProfit2) &&
      parsedTakeProfit2 > 0;

    // Auto-imprint Trade Strategy Provenance metadata (Task 1)
    const effectiveStrategyMode: StrategyMode = strategyConfig.strategyMode ?? 'MA_ONLY';
    const positionSideForProvenance: 'LONG' | 'SHORT' =
      effectiveMarketType === 'FUTURES'
        ? futuresAction === 'OPEN_SHORT' || futuresAction === 'CLOSE_SHORT'
          ? 'SHORT'
          : 'LONG'
        : effectiveTicketSide === 'SELL'
          ? 'SHORT'
          : 'LONG';
    const matchingRadarSig = radarResult?.signals.find(
      (s) => doesPositionMatchSymbol(s.symbol, activeSymbol)
    );
    const derivedEntryReason =
      radarPrefill?.reason?.trim() ||
      effectiveProjectedPlan?.tag?.trim() ||
      matchingRadarSig?.summary?.trim() ||
      `${activeTimeframe} ${SHORT_STRATEGY_LABELS[effectiveStrategyMode]} · ${trendLabel}（回测胜率 ${backtestPreview.metrics.winRatePct.toFixed(0)}%）`;
    const buildOrderProvenance = (
      legQty: number,
      tp1Val: number | undefined,
      tp2Val: number | undefined
    ) => {
      const clientOrderId = buildProvenanceClientOrderId({
        strategyMode: effectiveStrategyMode,
        boundTimeframe: activeTimeframe,
        symbol: activeSymbol,
      });
      const provenance = createTradeProvenanceRecord({
        symbol: activeSymbol,
        executionMode: effectiveExecutionMode,
        marketType: effectiveMarketType,
        positionSide: positionSideForProvenance,
        quantity: legQty,
        leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
        strategyMode: effectiveStrategyMode,
        boundTimeframe: activeTimeframe,
        strategyParamsSnapshot: strategyConfig,
        entryReasonSummary: derivedEntryReason,
        convictionScore: matchingRadarSig?.score ?? effectiveProjectedPlan?.convictionScore,
        backtestWinRateAtEntry: Number(backtestPreview.metrics.winRatePct.toFixed(1)),
        backtestPfAtEntry: Number(backtestPreview.metrics.profitFactor.toFixed(2)),
        plannedEntryPrice: effectivePrice,
        plannedStopLoss: parsedStopLoss,
        plannedTp1: tp1Val,
        plannedTp2: tp2Val,
        invalidationPrice: effectiveProjectedPlan?.cancelIfPriceExceeds ?? parsedStopLoss,
        // NEVER mark exchange stop-loss as verified before exchange confirms Algo order ID!
        hasExchangeStopLoss: false,
        clientOrderId,
        status: orderType === 'LIMIT' ? 'OPEN' : 'ACTIVE',
        origin: 'AUTO_IMPRINT',
      });
      return { clientOrderId, provenance };
    };

    // Synchronous lock prevents rapid double-click / double-submit duplicate orders
    if (submittingRef.current) return;
    submittingRef.current = true;
    const planId = generateOrderPlanId(activeSymbol);
    const fullRiskMetrics = estimateOrderRiskMetrics({
      symbol: activeSymbol,
      marketType: effectiveMarketType,
      direction: positionSideForProvenance,
      orderType,
      quantity: totalQty,
      entryPrice: effectivePrice,
      leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
      stopLossPrice: parsedStopLoss,
      takeProfitPrice: parsedTakeProfit,
      contractMultiplier: meta.contractMultiplier,
      accountEquityUsd: effectiveAccountEquityUsd,
    });

    setSubmitting(true);
    setFeedback(null);
    try {
      if (shouldSplitTp) {
        const splitAlloc = computeSharedPlanSplitAllocation({
          totalQuantity: totalQty,
          entryPrice: effectivePrice,
          stopLossPrice: parsedStopLoss,
          tp1Price: parsedTakeProfit!,
          tp2Price: parsedTakeProfit2!,
          qtyPrecision: meta.qtyPrecision,
          leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
          marketType: effectiveMarketType,
        });
        const leg1Qty = splitAlloc.leg1Qty;
        const leg2Qty = splitAlloc.leg2Qty;
        const minNotional = getExchangeMinNotionalUsd(activeSymbol, effectiveMarketType);
        if (
          leg1Qty <= 0 ||
          leg2Qty <= 0 ||
          leg1Qty * effectivePrice < minNotional ||
          leg2Qty * effectivePrice < minNotional
        ) {
          setFeedback({
            ok: false,
            severity: 'ERROR',
            text: `当前数量 ${totalQty} 按 50%/50% 拆单后单腿低于最小下单门槛 ($${minNotional})，请取消勾选「拆分两笔委托」或适当增加数量。`,
          });
          return;
        }
        const fullSplitRiskCheck = validateOrderRisk({
          order: {
            symbol: activeSymbol,
            exchange: effectiveVenueId,
            side: effectiveTicketSide,
            type: orderType,
            quantity: splitAlloc.totalQuantity,
            price: effectivePrice,
            takeProfitPrice: parsedTakeProfit,
            stopLossPrice: parsedStopLoss,
            marketType: effectiveMarketType,
            futuresAction: effectiveMarketType === 'FUTURES' ? futuresAction : undefined,
            leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
            reduceOnly: effectiveReduceOnly,
            marginMode: effectiveMarketType === 'FUTURES' ? futuresMarginMode : undefined,
            planId,
            splitTotal: 2,
            planTotalRiskUsd: splitAlloc.sharedPlanRiskUsd,
            planTotalQuantity: splitAlloc.totalQuantity,
            contractMultiplier: meta.contractMultiplier,
            executionMode: effectiveExecutionMode,
            source: 'MANUAL',
          },
          accountEquityUsdt: effectiveAccountEquityUsd,
          positions: isLiveWorkspace && liveAccountSnapshot?.ok
            ? liveAccountSnapshot.positions.map((p) => ({
                symbol: p.symbol,
                exchange: effectiveVenueId,
                marketType: p.marketType,
                side: p.side ?? 'LONG',
                leverage: p.leverage ?? 1,
                quantity: Math.abs(p.quantity),
                avgEntryPrice: p.avgEntryPrice,
                stopLossPrice: 0,
                takeProfitPrice: 0,
                openedAt: liveAccountSnapshot.timestamp || Math.floor(Date.now() / 1000),
              }))
            : positions,
          openOrders: workspaceOrders.filter((o) => o.status === 'OPEN'),
          dailyPnlPct,
          riskConfig,
          circuitBreakerTripped,
        });
        if (!fullSplitRiskCheck.approved) {
          setFeedback({
            ok: false,
            severity: 'ERROR',
            text: `拆单前完整计划风控拦截：${fullSplitRiskCheck.reason}`,
          });
          return;
        }
        const baseOrder = {
          symbol: activeSymbol,
          exchange: effectiveVenueId,
          side: effectiveTicketSide,
          type: orderType,
          price: effectivePrice,
          referenceMarketPrice: currentPrice,
          stopLossPrice: parsedStopLoss,
          marketType: effectiveMarketType,
          futuresAction: effectiveMarketType === 'FUTURES' ? futuresAction : undefined,
          leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
          reduceOnly: effectiveReduceOnly,
          marginMode: effectiveMarketType === 'FUTURES' ? futuresMarginMode : undefined,
          source: 'MANUAL' as const,
          executionMode: effectiveExecutionMode,
          planId,
          splitTotal: 2,
          splitReason: splitAlloc.splitReason,
          planTotalRiskUsd: splitAlloc.sharedPlanRiskUsd,
          planTotalQuantity: splitAlloc.totalQuantity,
          contractMultiplier: meta.contractMultiplier,
          signalId: activeScenarioDecision.sourceSignalId ?? undefined,
          signalTimestamp: activeScenarioDecision.marketTimeUtcSec || undefined,
          allowUnprotectedOpen: nakedSlConfirmed,
        };
        const leg1Prov = buildOrderProvenance(leg1Qty, parsedTakeProfit, parsedTakeProfit2);
        const leg1Res = await onSubmitOrder({
          ...baseOrder,
          quantity: leg1Qty,
          takeProfitPrice: parsedTakeProfit,
          splitIndex: 1,
          idempotencyKey: `${planId}_L1`,
          clientOrderId: leg1Prov.clientOrderId,
          provenance: leg1Prov.provenance,
        });
        if (!leg1Res.approved) {
          setFeedback({ ok: false, severity: 'ERROR', text: `第 1 笔 (TP1 50%) 拦截：${leg1Res.message}` });
          return;
        }
        const leg2Prov = buildOrderProvenance(leg2Qty, parsedTakeProfit2, undefined);
        const leg2Res = await onSubmitOrder({
          ...baseOrder,
          quantity: leg2Qty,
          takeProfitPrice: parsedTakeProfit2,
          splitIndex: 2,
          idempotencyKey: `${planId}_L2`,
          clientOrderId: leg2Prov.clientOrderId,
          provenance: leg2Prov.provenance,
        });
        const anyProtectionFailed = Boolean(leg1Res.protectionFailed || leg2Res.protectionFailed);
        if (!leg2Res.approved) {
          setFeedback({
            ok: false,
            severity: 'ERROR',
            protectionFailed: anyProtectionFailed,
            planId,
            orderPlan: leg1Res.orderPlan,
            entryOrderId: leg1Res.exchangeOrderId,
            stopLossOrderId: leg1Res.stopLossOrderId,
            takeProfitOrderId: leg1Res.takeProfitOrderId,
            protectiveLegs: leg1Res.protectiveLegs,
            symbol: activeSymbol,
            direction: positionSideForProvenance,
            quantity: leg1Qty,
            entryPrice: effectivePrice,
            stopLossPrice: parsedStopLoss,
            takeProfitPrice: parsedTakeProfit,
            text: `第 1 笔 (TP1 ${leg1Qty}) 已发送，但第 2 笔 (TP2 ${leg2Qty}) 被拦截：${leg2Res.message}`,
          });
          return;
        }
        if (anyProtectionFailed) {
          setFeedback({
            ok: false,
            severity: 'ERROR',
            protectionFailed: true,
            planId,
            orderPlan: leg2Res.orderPlan ?? leg1Res.orderPlan,
            entryOrderId: leg2Res.exchangeOrderId ?? leg1Res.exchangeOrderId,
            stopLossOrderId: leg2Res.stopLossOrderId ?? leg1Res.stopLossOrderId,
            takeProfitOrderId: leg2Res.takeProfitOrderId ?? leg1Res.takeProfitOrderId,
            protectiveLegs: [...(leg1Res.protectiveLegs ?? []), ...(leg2Res.protectiveLegs ?? [])],
            symbol: activeSymbol,
            direction: positionSideForProvenance,
            quantity: splitAlloc.totalQuantity,
            entryPrice: effectivePrice,
            stopLossPrice: parsedStopLoss,
            takeProfitPrice: parsedTakeProfit,
            text: `🚨 拆单主单已受理（计划 ${planId}：${leg1Qty} + ${leg2Qty}），但止盈/止损保护单失败！当前仓位可能处于未受保护状态，请立即核查并手动补挂止损！`,
          });
          return;
        }
        setFeedback({
          ok: true,
          severity: 'SUCCESS',
          planId,
          orderPlan: leg2Res.orderPlan ?? leg1Res.orderPlan,
          entryOrderId: leg2Res.exchangeOrderId ?? leg1Res.exchangeOrderId,
          stopLossOrderId: leg2Res.stopLossOrderId ?? leg1Res.stopLossOrderId,
          takeProfitOrderId: leg2Res.takeProfitOrderId ?? leg1Res.takeProfitOrderId,
          protectiveLegs: [...(leg1Res.protectiveLegs ?? []), ...(leg2Res.protectiveLegs ?? [])],
          symbol: activeSymbol,
          direction: positionSideForProvenance,
          quantity: splitAlloc.totalQuantity,
          entryPrice: effectivePrice,
          stopLossPrice: parsedStopLoss,
          takeProfitPrice: parsedTakeProfit,
          text: `计划 ${planId} 已拆分 2 笔共享风控预算委托（总计 ${splitAlloc.totalQuantity} = ${leg1Qty} @ TP1 ${parsedTakeProfit} + ${leg2Qty} @ TP2 ${parsedTakeProfit2}），并已验证保护单状态。`,
        });
        return;
      }

      const singleProv = buildOrderProvenance(totalQty, parsedTakeProfit, parsedTakeProfit2);
      const res = await onSubmitOrder({
        symbol: activeSymbol,
        exchange: effectiveVenueId,
        side: effectiveTicketSide,
        type: orderType,
        quantity: totalQty,
        price: effectivePrice,
        referenceMarketPrice: currentPrice,
        takeProfitPrice: parsedTakeProfit,
        stopLossPrice: parsedStopLoss,
        marketType: effectiveMarketType,
        futuresAction: effectiveMarketType === 'FUTURES' ? futuresAction : undefined,
        leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
        reduceOnly: effectiveReduceOnly,
        marginMode: effectiveMarketType === 'FUTURES' ? futuresMarginMode : undefined,
        source: 'MANUAL',
        executionMode: effectiveExecutionMode,
        clientOrderId: singleProv.clientOrderId,
        planId,
        idempotencyKey: `${planId}_L0`,
        planTotalRiskUsd: fullRiskMetrics.plannedPriceRiskUsd,
        planTotalQuantity: totalQty,
        allowUnprotectedOpen: nakedSlConfirmed,
        provenance: singleProv.provenance,
      });
      const isProtectionFailed = Boolean(res.protectionFailed);
      if (effectiveExecutionMode === 'PAPER' && res.approved) {
        recordLocalPaperFillForReview({
          orderId: res.exchangeOrderId ?? singleProv.clientOrderId,
          symbol: activeSymbol,
          side: effectiveTicketSide,
          direction: positionSideForProvenance,
          orderType,
          submittedPrice: effectivePrice,
          fillPrice: res.orderPlan?.entryLegs?.[0]?.avgFillPrice ?? effectivePrice,
          quantity: totalQty,
          stopLossPrice: parsedStopLoss,
          takeProfitPrice: parsedTakeProfit,
        });
      }
      setFeedback({
        ok: res.approved && !isProtectionFailed,
        severity: !res.approved || isProtectionFailed ? 'ERROR' : 'SUCCESS',
        protectionFailed: isProtectionFailed,
        planId: res.planId ?? planId,
        orderPlan: res.orderPlan,
        entryOrderId: res.exchangeOrderId,
        stopLossOrderId: res.stopLossOrderId,
        takeProfitOrderId: res.takeProfitOrderId,
        protectiveLegs: res.protectiveLegs,
        symbol: activeSymbol,
        direction: positionSideForProvenance,
        quantity: totalQty,
        entryPrice: effectivePrice,
        stopLossPrice: parsedStopLoss,
        takeProfitPrice: parsedTakeProfit,
        text: isProtectionFailed
          ? `🚨 主单已受理，但止盈/止损保护单失败（仓位未受保护）！${res.message}`
          : res.message,
      });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const selectedVenueReadiness = executionStatus?.venues[effectiveVenueId];
  const liveArmed = executionStatus?.liveTradingArmed ?? false;

  const lastFast = backtestPreview.fastMa[backtestPreview.fastMa.length - 1];
  const lastSlow = backtestPreview.slowMa[backtestPreview.slowMa.length - 1];
  const trendLabel =
    lastFast !== null && lastSlow !== null
      ? lastFast > lastSlow
        ? '多头趋势'
        : '空头趋势'
      : '计算中';

  const fmtPrice = (p: number, prec = meta.precision) =>
    p.toLocaleString('en-US', { minimumFractionDigits: prec, maximumFractionDigits: prec });

  // Unified active symbol cost basis + anchored historical OPEN/ADD/REDUCE/CLOSE fills
  const activeCostKey = normalizeKey(activeSymbol);
  const activeManualCost = manualCostOverrides[activeCostKey] ?? null;

  const paperCostSummary = useMemo(
    () => convertPaperOrdersToFills(orders, activeSymbol),
    [orders, activeSymbol]
  );

  const activePositionSummary = useMemo(() => {
    const normalizedBase = normalizeBaseAsset(activeSymbol);

    if (showLiveAccount && liveAccountSnapshot) {
      // Task 4 Bug #1: Match BOTH Live Futures positions (MU/USDT:PERP / MUUSDT / MUB/USDT) AND Spot balances!
      const matchedFutures = findMatchingLiveFuturesPositions(
        liveAccountSnapshot.positions,
        activeSymbol
      );
      const primaryFutures = matchedFutures[0] ?? null;

      const matchedBalances = liveAccountSnapshot.balances.filter((b) => {
        if (isEarnAssetBalance(b) || isCashOrStableBalance(b)) return false;
        return doesPositionMatchSymbol(b.asset, activeSymbol);
      });
      const spotQty = matchedBalances.reduce((sum, b) => sum + b.free + b.locked, 0);
      const spotUsd = matchedBalances.reduce((sum, b) => sum + (b.usdValue ?? 0), 0);

      const historyMatches =
        liveTradeHistory !== null && doesPositionMatchSymbol(liveTradeHistory.symbol, activeSymbol);
      const exchangeRawFills = historyMatches && liveTradeHistory ? liveTradeHistory.fills : [];
      // Merge executed API orders immediately so `历史加减仓` never shows 0 after API executions
      const mergedFills = mergeExecutedOrdersIntoPositionFills({
        symbol: activeSymbol,
        existingFills: exchangeRawFills,
        orders: workspaceOrders,
      });

      const useFuturesPrimary =
        primaryFutures !== null && (effectiveMarketType === 'FUTURES' || spotQty <= 1e-8);

      if (useFuturesPrimary && primaryFutures) {
        const futQty = Math.abs(primaryFutures.quantity);
        const futSide: 'LONG' | 'SHORT' = primaryFutures.side === 'SHORT' ? 'SHORT' : 'LONG';
        const futLev = Math.max(1, primaryFutures.leverage ?? 1);
        const futEntry = activeManualCost ?? primaryFutures.avgEntryPrice;
        const futNotional =
          primaryFutures.marketValue && primaryFutures.marketValue > 0
            ? primaryFutures.marketValue
            : futQty * (currentPrice > 0 ? currentPrice : primaryFutures.avgEntryPrice);
        const futPnlUsd =
          typeof primaryFutures.unrealizedPnl === 'number' && Number.isFinite(primaryFutures.unrealizedPnl)
            ? primaryFutures.unrealizedPnl
            : futEntry > 0 && currentPrice > 0
              ? (futSide === 'SHORT' ? futEntry - currentPrice : currentPrice - futEntry) * futQty
              : null;
        const futPnlPct =
          futEntry > 0 && currentPrice > 0
            ? ((futSide === 'SHORT' ? futEntry - currentPrice : currentPrice - futEntry) / futEntry) *
              100 *
              futLev
            : null;
        return {
          mode: 'LIVE' as const,
          baseAsset: normalizedBase,
          isFuturesPosition: true,
          futuresSymbol: primaryFutures.symbol,
          futuresSide: futSide,
          futuresLeverage: futLev,
          liquidationPrice: primaryFutures.liquidationPrice ?? null,
          spotCompanionQty: spotQty,
          quantity: futQty,
          marketValueUsd: futNotional,
          hasEarn: false,
          costPrice: futEntry > 0 ? futEntry : null,
          breakevenCostPrice: futEntry > 0 ? futEntry : null,
          tradeCoveredQty: futQty,
          hasUntrackedQtyGap: false,
          costSource: activeManualCost ? ('MANUAL' as const) : ('EXCHANGE_TRADES' as const),
          unrealizedPnlUsd: futPnlUsd,
          unrealizedPnlPct: futPnlPct,
          realizedPnlUsd: historyMatches && liveTradeHistory ? liveTradeHistory.realizedPnlUsd : null,
          rawFills: mergedFills,
          historyMessage: historyMatches ? liveTradeHistory?.message : undefined,
        };
      }

      const liveQty = spotQty;
      const liveUsd = spotUsd;
      const hasEarn = false;
      const exchangeAvgCost =
        historyMatches && liveTradeHistory?.avgCostPrice
          ? liveTradeHistory.avgCostPrice
          : (matchedBalances.find((b) => b.avgCostUsd && b.avgCostUsd > 0)?.avgCostUsd ?? null);
      const costPrice = activeManualCost ?? exchangeAvgCost;
      const costSource: 'EXCHANGE_TRADES' | 'MANUAL' | 'PAPER' | 'UNAVAILABLE' = activeManualCost
        ? 'MANUAL'
        : exchangeAvgCost
          ? 'EXCHANGE_TRADES'
          : 'UNAVAILABLE';
      const uPnlUsd =
        costPrice && costPrice > 0 && liveQty > 0 && currentPrice > 0
          ? (currentPrice - costPrice) * liveQty
          : null;
      const uPnlPct =
        costPrice && costPrice > 0 && currentPrice > 0
          ? ((currentPrice - costPrice) / costPrice) * 100
          : null;

      const exchangeBreakevenCost =
        historyMatches && liveTradeHistory?.breakevenCostPrice
          ? liveTradeHistory.breakevenCostPrice
          : (matchedBalances.find((b) => b.breakevenCostUsd && b.breakevenCostUsd > 0)
              ?.breakevenCostUsd ?? null);
      const tradeCoveredQty =
        historyMatches && liveTradeHistory
          ? liveTradeHistory.netPositionQty
          : (matchedBalances.find((b) => b.tradeCoveredQty !== undefined)?.tradeCoveredQty ?? null);
      const hasUntrackedQtyGap =
        !activeManualCost &&
        liveQty > 1e-6 &&
        tradeCoveredQty !== null &&
        Math.abs(liveQty - tradeCoveredQty) / liveQty > 0.03;

      return {
        mode: 'LIVE' as const,
        baseAsset: normalizedBase,
        isFuturesPosition: false,
        futuresSymbol: primaryFutures?.symbol ?? null,
        futuresSide: primaryFutures?.side ?? null,
        futuresLeverage: primaryFutures?.leverage ?? null,
        liquidationPrice: primaryFutures?.liquidationPrice ?? null,
        spotCompanionQty: spotQty,
        quantity: liveQty,
        marketValueUsd: liveUsd,
        hasEarn,
        costPrice,
        breakevenCostPrice: exchangeBreakevenCost,
        tradeCoveredQty,
        hasUntrackedQtyGap,
        costSource,
        unrealizedPnlUsd: uPnlUsd,
        unrealizedPnlPct: uPnlPct,
        realizedPnlUsd: historyMatches && liveTradeHistory ? liveTradeHistory.realizedPnlUsd : null,
        rawFills: mergedFills,
        historyMessage: historyMatches ? liveTradeHistory?.message : undefined,
      };
    }

    if (isLiveWorkspace) {
      return {
        mode: 'LIVE' as const,
        baseAsset: normalizedBase,
        isFuturesPosition: false,
        futuresSymbol: null,
        futuresSide: null,
        futuresLeverage: null,
        liquidationPrice: null,
        spotCompanionQty: 0,
        quantity: 0,
        marketValueUsd: 0,
        hasEarn: false,
        costPrice: null,
        breakevenCostPrice: null,
        tradeCoveredQty: null,
        hasUntrackedQtyGap: false,
        costSource: 'UNAVAILABLE' as const,
        unrealizedPnlUsd: null,
        unrealizedPnlPct: null,
        realizedPnlUsd: null,
        rawFills: mergeExecutedOrdersIntoPositionFills({
          symbol: activeSymbol,
          existingFills: [],
          orders: workspaceOrders,
        }),
        historyMessage: undefined,
      };
    }

    const symPos = positions.find((p) => doesPositionMatchSymbol(p.symbol, activeSymbol));
    const qty = symPos?.quantity ?? 0;
    const costPrice = activeManualCost ?? symPos?.avgEntryPrice ?? paperCostSummary.avgCostPrice;
    const costSource: 'EXCHANGE_TRADES' | 'MANUAL' | 'PAPER' | 'UNAVAILABLE' = activeManualCost
      ? 'MANUAL'
      : symPos || paperCostSummary.avgCostPrice
        ? 'PAPER'
        : 'UNAVAILABLE';
    const isShortPaper = symPos?.side === 'SHORT';
    const uPnlUsd =
      costPrice && costPrice > 0 && qty > 0
        ? (isShortPaper ? costPrice - currentPrice : currentPrice - costPrice) * qty
        : null;
    const uPnlPct =
      costPrice && costPrice > 0 && qty > 0
        ? ((isShortPaper ? costPrice - currentPrice : currentPrice - costPrice) / costPrice) *
          100 *
          (symPos?.marketType === 'FUTURES' ? Math.max(1, symPos.leverage ?? 1) : 1)
        : null;

    return {
      mode: 'PAPER' as const,
      baseAsset: normalizedBase,
      isFuturesPosition: symPos?.marketType === 'FUTURES',
      futuresSymbol: symPos?.symbol ?? null,
      futuresSide: symPos?.side ?? null,
      futuresLeverage: symPos?.leverage ?? null,
      liquidationPrice: null,
      spotCompanionQty: 0,
      quantity: qty,
      marketValueUsd: qty * currentPrice,
      hasEarn: false,
      costPrice: qty > 0 ? costPrice : null,
      breakevenCostPrice: paperCostSummary.breakevenCostPrice,
      tradeCoveredQty: qty,
      hasUntrackedQtyGap: false,
      costSource,
      unrealizedPnlUsd: uPnlUsd,
      unrealizedPnlPct: uPnlPct,
      realizedPnlUsd: paperCostSummary.realizedPnlUsd,
      rawFills: mergeExecutedOrdersIntoPositionFills({
        symbol: activeSymbol,
        existingFills: paperCostSummary.fills,
        orders: workspaceOrders,
      }),
      historyMessage: undefined,
    };
  }, [
    showLiveAccount,
    liveAccountSnapshot,
    activeSymbol,
    liveTradeHistory,
    activeManualCost,
    currentPrice,
    positions,
    paperCostSummary,
    effectiveMarketType,
    isLiveWorkspace,
    workspaceOrders,
  ]);

  const anchoredPositionFills: AnchoredTradeFill[] = useMemo(
    () => anchorTradeFillsToCandles(activePositionSummary.rawFills, candles),
    [activePositionSummary.rawFills, candles]
  );

  // Build real Round-Trip Review dataset purely from actual synced exchange fills (LIVE) or actual paper fills (PAPER) — strict ID-only linkage
  const localReviewDataset = useMemo<Batch1ReviewDataset>(() => {
    if (showLiveAccount) {
      const liveFills: RawPositionFillInput[] = buildStrictReviewFillsFromSyncedTrades({
        fills: activePositionSummary.rawFills,
        provenanceRecords,
        orderPlans,
        defaultVenueId: effectiveVenueId,
      });

      return {
        positionMode: 'ONE_WAY',
        fills: liveFills,
        planSimulations: [],
        feeBasisNote: `仅统计 ${effectiveVenueId.toUpperCase()} 实盘已同步成交（${activeSymbol} 共 ${liveFills.length} 笔），严格按真实订单/成交/计划 ID 关联，无 ID 证据不归入旧计划。`,
        windowLabel: `${effectiveVenueId.toUpperCase()} 实盘成交账本 (${activeSymbol})`,
      };
    }

    return {
      positionMode: 'ONE_WAY',
      fills: batch1ReviewState.paperFills,
      planSimulations: [],
      feeBasisNote: '仅统计本系统模拟盘真实成交记录（不掺杂合成样本，与实盘账户完全隔离）。',
      windowLabel: '模拟盘成交账本',
    };
  }, [
    showLiveAccount,
    activePositionSummary.rawFills,
    effectiveVenueId,
    provenanceRecords,
    orderPlans,
    activeSymbol,
    batch1ReviewState.paperFills,
  ]);

  // Exact same-instrument perpetual mark prices (keyed by exact perpetual symbol, never mixed with spot quotes)
  const futuresMarkPriceMap = useMemo<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    for (const pos of liveAccountSnapshot?.positions ?? []) {
      if (pos.marketType === 'FUTURES' && typeof pos.markPrice === 'number' && Number.isFinite(pos.markPrice) && pos.markPrice > 0) {
        map[pos.symbol] = pos.markPrice;
        if (!isPerpetualSymbol(pos.symbol)) {
          map[`${pos.symbol}:PERP`] = pos.markPrice;
        }
      }
    }
    return map;
  }, [liveAccountSnapshot?.positions]);

  // Verified live-market trigger prices (strictly excludes initial `simulated-feed` placeholder prices such as 8.506)
  const verifiedTriggerPriceMap = useMemo<Record<string, number>>(
    () =>
      buildVerifiedRealPriceMap(tickers, {
        symbol: activeSymbol,
        price: currentPrice,
        source: dataSource,
      }),
    [tickers, activeSymbol, currentPrice, dataSource]
  );

  const tickerSourceMap = useMemo<Record<string, MarketDataSource>>(() => {
    const map: Record<string, MarketDataSource> = {};
    for (const [sym, t] of Object.entries(tickers)) {
      if (t?.exchangeSource) {
        map[sym] = t.exchangeSource;
      }
    }
    if (currentPrice > 0) {
      map[activeSymbol] = dataSource;
    }
    return map;
  }, [tickers, activeSymbol, currentPrice, dataSource]);

  const activePaperPosition = useMemo(
    () => positions.find((p) => p.symbol === activeSymbol) ?? null,
    [positions, activeSymbol]
  );

  const hasActiveChartPosition = showLiveAccount
    ? activePositionSummary.quantity > 0
    : Boolean(activePaperPosition);
  const activeChartPositionSide: 'LONG' | 'SHORT' | null = showLiveAccount
    ? activePositionSummary.quantity > 0
      ? 'LONG'
      : null
    : (activePaperPosition?.side ?? null);

  const activeLiveTpSl = useMemo(() => {
    const primaryKey = `${activeSymbol}::${activeChartPositionSide ?? 'LONG'}`;
    return (
      liveTpSlOverrides[primaryKey] ??
      liveTpSlOverrides[`${activeSymbol}::LONG`] ??
      liveTpSlOverrides[`${activeSymbol}::SHORT`] ??
      null
    );
  }, [liveTpSlOverrides, activeSymbol, activeChartPositionSide]);

  const activeChartTpPrice = useMemo(() => {
    if (showLiveAccount) {
      const ov = activeLiveTpSl?.takeProfitPrice;
      if (ov && Number.isFinite(ov) && ov > 0) return ov;
    } else {
      const tp = activePaperPosition?.takeProfitPrice;
      if (tp && Number.isFinite(tp) && tp > 0) return tp;
    }
    if (
      tpSlEnabled &&
      parsedTakeProfit !== undefined &&
      Number.isFinite(parsedTakeProfit) &&
      parsedTakeProfit > 0 &&
      tpSlValidation?.valid !== false
    ) {
      return parsedTakeProfit;
    }
    return null;
  }, [
    showLiveAccount,
    activeLiveTpSl,
    activePaperPosition,
    tpSlEnabled,
    parsedTakeProfit,
    tpSlValidation?.valid,
  ]);

  const activeChartSlPrice = useMemo(() => {
    if (showLiveAccount) {
      const ov = activeLiveTpSl?.stopLossPrice;
      if (ov && Number.isFinite(ov) && ov > 0) return ov;
    } else {
      const sl = activePaperPosition?.stopLossPrice;
      if (sl && Number.isFinite(sl) && sl > 0) return sl;
    }
    if (
      tpSlEnabled &&
      parsedStopLoss !== undefined &&
      Number.isFinite(parsedStopLoss) &&
      parsedStopLoss > 0 &&
      tpSlValidation?.valid !== false
    ) {
      return parsedStopLoss;
    }
    return null;
  }, [
    showLiveAccount,
    activeLiveTpSl,
    activePaperPosition,
    tpSlEnabled,
    parsedStopLoss,
    tpSlValidation?.valid,
  ]);

  const activeOpenOrders = useMemo(
    () => workspaceOrders.filter((o) => o.symbol === activeSymbol && o.status === 'OPEN'),
    [workspaceOrders, activeSymbol]
  );

  const startEditPositionTpSl = (pos: PositionRecord) => {
    setEditingTpSlKey(`${pos.symbol}:${pos.side}`);
    setEditingSlInput(pos.stopLossPrice > 0 ? String(pos.stopLossPrice) : '');
    setEditingTpInput(pos.takeProfitPrice > 0 ? String(pos.takeProfitPrice) : '');
  };

  const commitEditPositionTpSl = (pos: PositionRecord) => {
    const slVal = editingSlInput.trim() === '' ? null : Number(editingSlInput);
    const tpVal = editingTpInput.trim() === '' ? null : Number(editingTpInput);
    const refEntry = manualCostOverrides[normalizeKey(pos.symbol)] ?? pos.avgEntryPrice;
    const check = validateTpSlLevels({
      positionSide: pos.side,
      entryPrice: refEntry,
      takeProfitPrice: tpVal ?? undefined,
      stopLossPrice: slVal ?? undefined,
    });
    if (!check.valid) {
      setFeedback({ ok: false, text: check.error ?? '止盈/止损价格无效' });
      return;
    }
    onUpdatePositionTpSl?.(pos.symbol, pos.side, {
      takeProfitPrice: tpVal,
      stopLossPrice: slVal,
    });
    setEditingTpSlKey(null);
    setFeedback({
      ok: true,
      text: `已更新 ${pos.symbol} ${pos.side === 'SHORT' ? '空头' : '多头'} 止盈/止损并同步至 K 线图`,
    });
  };

  const handleChartQuickOrder = useCallback(
    async (intent: ChartQuickOrderIntent) => {
      const formattedPx = intent.price.toFixed(meta.precision);
      const displayPx = fmtPrice(intent.price, meta.precision);

      if (intent.action === 'PREFILL_LIMIT') {
        setOrderType('LIMIT');
        setLimitPriceInput(formattedPx);
        setFeedback({
          ok: true,
          text: `已将限价 ${displayPx} ${meta.currency} 带入右侧下单面板，可微调数量/止盈止损后下单。`,
        });
        return;
      }

      if (intent.action === 'SET_TAKE_PROFIT' || intent.action === 'SET_STOP_LOSS') {
        const isTp = intent.action === 'SET_TAKE_PROFIT';
        if (hasActiveChartPosition && onUpdatePositionTpSl) {
          const targetSide: 'LONG' | 'SHORT' = activeChartPositionSide ?? 'LONG';
          const refEntry =
            activePositionSummary.costPrice ?? activePaperPosition?.avgEntryPrice ?? currentPrice;
          const check = validateTpSlLevels({
            positionSide: targetSide,
            entryPrice: refEntry,
            takeProfitPrice: isTp ? intent.price : undefined,
            stopLossPrice: isTp ? undefined : intent.price,
          });
          if (!check.valid) {
            setFeedback({
              ok: false,
              text: `${check.error}（当前持仓参考价 ${fmtPrice(refEntry, meta.precision)}）`,
            });
            return;
          }
          onUpdatePositionTpSl(
            activeSymbol,
            targetSide,
            isTp ? { takeProfitPrice: intent.price } : { stopLossPrice: intent.price }
          );
          setFeedback({
            ok: true,
            text: `已将 ${activeSymbol} 持仓${isTp ? '止盈价 (TP)' : '止损价 (SL)'}设为 ${displayPx} 并绘于 K 线图。`,
          });
        } else {
          setTpSlEnabled(true);
          if (isTp) {
            setTakeProfitInput(formattedPx);
          } else {
            setStopLossInput(formattedPx);
          }
          setFeedback({
            ok: true,
            text: `已将 ${displayPx} 填入右侧下单面板的${isTp ? '止盈 (TP)' : '止损 (SL)'}栏位。`,
          });
        }
        return;
      }

      const isBuyLong = intent.action === 'LIMIT_BUY_LONG';
      const hasLongHolding = isPaperWorkspace
        ? positions.some((p) => p.symbol === activeSymbol && p.side === 'LONG')
        : showLiveAccount && activePositionSummary.quantity > 0;
      const useFutures =
        effectiveMarketType === 'FUTURES' ||
        (!isBuyLong && !hasLongHolding && supportsFuturesTicket);
      const chosenFuturesAction: FuturesOrderAction | undefined = useFutures
        ? isBuyLong
          ? 'OPEN_LONG'
          : 'OPEN_SHORT'
        : undefined;
      const chosenSide: OrderSide = isBuyLong ? 'BUY' : 'SELL';
      const isLiveProtected = isLiveWorkspace;

      if (isLiveProtected) {
        if (useFutures) {
          setOrderMarketType('FUTURES');
          setFuturesAction(chosenFuturesAction ?? 'OPEN_LONG');
        } else {
          setOrderMarketType('SPOT');
          setSide(chosenSide);
        }
        setOrderType('LIMIT');
        setLimitPriceInput(formattedPx);
        setFeedback({
          ok: true,
          text: `实盘防误触保护：已将${
            useFutures
              ? isBuyLong
                ? '合约限价开多'
                : '合约限价开空'
              : isBuyLong
                ? '现货限价买入'
                : '现货限价卖出'
          } @ ${displayPx} 带入右侧面板，请核对数量后手动点击下单。`,
        });
        return;
      }

      // Paper mode: immediately place resting LIMIT order on chart & blotter
      const orderQty =
        Number.isFinite(parsedQty) && parsedQty > 0
          ? normalizedPreview.normalizedQty
          : meta.lotSize;
      setSubmitting(true);
      setFeedback(null);
      try {
        const res = await onSubmitOrder({
          symbol: activeSymbol,
          exchange: effectiveVenueId,
          side: chosenSide,
          type: 'LIMIT',
          quantity: orderQty,
          price: intent.price,
          referenceMarketPrice: currentPrice,
          takeProfitPrice:
            tpSlEnabled && parsedTakeProfit !== undefined && isBuyLong === (openingDirection === 'LONG')
              ? parsedTakeProfit
              : undefined,
          stopLossPrice:
            tpSlEnabled && parsedStopLoss !== undefined && isBuyLong === (openingDirection === 'LONG')
              ? parsedStopLoss
              : undefined,
          marketType: useFutures ? 'FUTURES' : 'SPOT',
          futuresAction: chosenFuturesAction,
          leverage: useFutures ? futuresLeverage : 1,
          reduceOnly: false,
          marginMode: useFutures ? futuresMarginMode : undefined,
          source: 'MANUAL',
          executionMode: 'PAPER',
        });
        setFeedback({ ok: res.approved, text: res.message });
      } finally {
        setSubmitting(false);
      }
    },
    [
      meta.precision,
      meta.currency,
      meta.lotSize,
      hasActiveChartPosition,
      onUpdatePositionTpSl,
      activeChartPositionSide,
      activePositionSummary.costPrice,
      activePositionSummary.quantity,
      activePaperPosition?.avgEntryPrice,
      currentPrice,
      activeSymbol,
      positions,
      showLiveAccount,
      effectiveMarketType,
      supportsFuturesTicket,
      effectiveExecutionMode,
      effectiveVenueId,
      parsedQty,
      normalizedPreview.normalizedQty,
      onSubmitOrder,
      tpSlEnabled,
      parsedTakeProfit,
      parsedStopLoss,
      openingDirection,
      futuresLeverage,
      futuresMarginMode,
    ]
  );

  // Aggregate live account unrealized PnL strictly across Spot/Stock/Futures trading positions (excludes Earn & cash)
  const livePortfolioCostStats = useMemo(() => {
    if (!liveAccountSnapshot?.ok) return { totalUnrealizedUsd: 0, totalCostUsd: 0, trackedCount: 0 };
    let totalUnrealizedUsd = 0;
    let totalCostUsd = 0;
    let trackedCount = 0;
    for (const bal of liveHoldingsPartition.spotAndStockPositions) {
      const underlying = bal.asset.toUpperCase();
      const qty = bal.free + bal.locked;
      const unitPx = bal.unitPriceUsd ?? 0;
      const effectiveCost = manualCostOverrides[underlying] ?? bal.avgCostUsd ?? null;
      if (effectiveCost && effectiveCost > 0 && unitPx > 0 && qty > 0) {
        totalUnrealizedUsd += (unitPx - effectiveCost) * qty;
        totalCostUsd += effectiveCost * qty;
        trackedCount += 1;
      }
    }
    for (const fp of liveHoldingsPartition.futuresPositions) {
      if (fp.unrealizedPnl !== undefined && Number.isFinite(fp.unrealizedPnl)) {
        totalUnrealizedUsd += fp.unrealizedPnl;
        totalCostUsd += Math.abs(fp.quantity * fp.avgEntryPrice);
        trackedCount += 1;
      }
    }
    return { totalUnrealizedUsd, totalCostUsd, trackedCount };
  }, [liveAccountSnapshot, liveHoldingsPartition, manualCostOverrides]);

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Focused Mobile/Tablet (< xl) Terminal Workspace Switcher — prevents 4000px vertical stacking */}
      <div
        data-testid="mobile-terminal-tabs"
        className="xl:hidden px-2.5 py-2 border-b border-[var(--qd-border)] bg-[var(--qd-surface)] shrink-0"
      >
        <div
          className="grid grid-cols-6 gap-1 p-1 rounded-xl bg-[var(--qd-input-bg)] border border-[var(--qd-border)]"
          role="tablist"
          aria-label="移动端盯盘工作区切换"
        >
          {(
            [
              { id: 'chart', label: '行情' },
              { id: 'orderbook', label: '盘口' },
              {
                id: 'radar',
                label: denoisedRadarBadgeCount > 0 ? `盯盘 ${denoisedRadarBadgeCount}` : '盯盘',
              },
              { id: 'order', label: '下单' },
              {
                id: 'blotter',
                label:
                  (isLiveWorkspace
                    ? hasLiveAccount
                      ? liveHoldingsPartition.totalTradingPositionCount
                      : 0
                    : positions.length) > 0
                    ? `持仓 ${
                        isLiveWorkspace
                          ? liveHoldingsPartition.totalTradingPositionCount
                          : positions.length
                      }`
                    : '持仓',
              },
              { id: 'watchlist', label: '自选' },
            ] as const
          ).map((item) => {
            const active = mobileSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                data-testid={`mobile-section-${item.id}`}
                aria-selected={active}
                onClick={() => handleSelectMobileSection(item.id)}
                className={`relative min-h-[36px] px-1 rounded-lg text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer tabular-nums ${
                  active
                    ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs font-semibold'
                    : 'text-[var(--qd-text-muted)] active:text-[var(--qd-text)]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {(() => {
      /* Left Multi-Asset Watchlist Rail (Collapsible & Resizable) */
      const leftWatchlistAside = (
      <aside
        data-testid="left-watchlist-pane"
        className={`qd-panel xl:rounded-2xl overflow-hidden flex-col min-w-0 min-h-0 xl:h-full xl:w-full border-x-0 border-t-0 xl:border ${
          mobileSection === 'watchlist' ? 'flex' : 'hidden xl:flex'
        }`}
      >
        {sidebarLayout.leftCollapsed && isXlViewport ? (
          <motion.div
            key="left-rail-collapsed"
            data-testid="left-sidebar-rail"
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
            className="flex xl:flex-col items-center justify-between gap-2 px-2 py-2 xl:py-3 h-full bg-[var(--qd-surface-alt)]"
          >
            <div className="flex xl:flex-col items-center gap-1.5">
              <motion.button
                type="button"
                data-testid="expand-left-sidebar-btn"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.94 }}
                transition={SPRING_TACTILE}
                onClick={() => handleToggleSidebar('left')}
                aria-label="展开左侧自选栏"
                title="展开左侧自选栏 (Alt+[)"
                className="qd-rail-btn h-8 w-8 cursor-pointer"
              >
                <PanelLeftOpen className="h-4 w-4 text-[var(--qd-accent-text)]" />
              </motion.button>
              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.94 }}
                transition={SPRING_TACTILE}
                onClick={() => setQuickSwitcherOpen(true)}
                aria-label="快速搜索标的"
                title="搜索切换标的 (⌘K)"
                className="qd-rail-btn h-8 w-8 cursor-pointer"
              >
                <Search className="h-3.5 w-3.5" />
              </motion.button>
            </div>

            <button
              type="button"
              onClick={() => handleToggleSidebar('left')}
              title={`当前标的：${activeSymbol} · 点击展开自选列表`}
              className="hidden xl:flex flex-col items-center gap-2 py-2 px-1 rounded-lg hover:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer"
            >
              <span className="text-[10px] font-mono font-semibold text-[var(--qd-text)] [writing-mode:vertical-rl] tracking-wider">
                {activeSymbol.replace('/USDT', '')}
              </span>
              <span
                className={`text-[10px] font-mono tabular-nums ${
                  (activeTicker?.change24hPct ?? 0) >= 0 ? 'text-[var(--qd-up)]' : 'text-[var(--qd-down)]'
                }`}
              >
                {(activeTicker?.change24hPct ?? 0) >= 0 ? '+' : ''}
                {(activeTicker?.change24hPct ?? 0).toFixed(1)}%
              </span>
            </button>

            <div className="flex xl:flex-col items-center gap-1.5">
              {onOpenAccount && (
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.94 }}
                  transition={SPRING_TACTILE}
                  onClick={() => onOpenAccount('MAIN_UMFUTURE')}
                  aria-label="打开账户资产与划转"
                  title="账户资产与划转"
                  className="qd-rail-btn h-8 w-8 cursor-pointer"
                >
                  <Wallet className="h-3.5 w-3.5 text-[var(--qd-accent-text)]" />
                </motion.button>
              )}
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="left-rail-expanded"
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
            className="flex flex-col flex-1 min-h-0"
          >
            <div className="px-3.5 pt-3 pb-2.5 border-b border-[var(--qd-border)] bg-[var(--qd-surface)] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-xs font-semibold text-[var(--qd-text)] tracking-tight truncate">
                    全市场自选盯盘
                  </h2>
                  <span className="text-[10.5px] text-[var(--qd-text-muted)] font-mono block mt-0.5 truncate">
                    {dataSource === 'live-multi'
                      ? '全市场实盘行情'
                      : dataSource === 'live-binance'
                        ? 'Binance 实盘'
                        : dataSource === 'live-yahoo'
                          ? '股票实盘 · Yahoo'
                          : '统一仿真行情'}
                  </span>
                </div>
                <motion.button
                  type="button"
                  data-testid="collapse-left-sidebar-btn"
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.93 }}
                  transition={SPRING_TACTILE}
                  onClick={() => handleToggleSidebar('left')}
                  aria-label="收起左侧自选栏"
                  title="收起左侧自选栏 (Alt+[)"
                  className="hidden xl:inline-flex qd-rail-btn h-7 w-7 shrink-0 cursor-pointer"
                >
                  <PanelLeftClose className="h-3.5 w-3.5" />
                </motion.button>
              </div>

              {/* Inline Watchlist + Global API Search Bar */}
              <div className="relative">
                {searchingWatchlistRemote ? (
                  <Loader2 className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--qd-accent-text)] animate-spin" />
                ) : (
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--qd-text-muted)]" />
                )}
                <input
                  type="text"
                  value={watchlistQuery}
                  onChange={(e) => setWatchlistQuery(e.target.value)}
                  placeholder="搜苹果 / 谷歌 / TSLA / BTC..."
                  aria-label="筛选或全网搜索标的"
                  className="qd-input-surface w-full pl-8 pr-7 py-1.5 rounded-xl text-xs"
                />
                {watchlistQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setWatchlistQuery('');
                      setWatchlistRemoteHits([]);
                    }}
                    aria-label="清空自选搜索"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              {/* Asset Class Filter Tabs with Nonlinear Gliding Thumb */}
              <div
                className="grid grid-cols-5 gap-0.5 p-0.5 rounded-xl bg-[var(--qd-input-bg)] border border-[var(--qd-border)]"
                role="group"
                aria-label="资产类别筛选"
              >
                {(
                  [
                    ['ALL', '全部'],
                    ['FAVORITES', '自选'],
                    ['CRYPTO', '加密'],
                    ['US_HK_EQUITY', '美港'],
                    ['CN_ASHARE_FUTURES', 'A/期'],
                  ] as const
                ).map(([key, label]) => {
                  const active = assetFilter === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setAssetFilter(key)}
                      className={`relative py-1 text-[11px] rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'text-[var(--qd-text)] font-medium'
                          : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      {active && <SlidingTabPill layoutId="watchlist-asset-filter" />}
                      <span className="relative z-10">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-1 gap-0.5 p-1.5 overflow-y-auto flex-1 bg-[var(--qd-surface)]">
              {filteredSymbols.length === 0 && watchlistRemoteHits.length === 0 ? (
                <div className="col-span-full py-8 px-4 text-center text-xs text-[var(--qd-text-muted)]">
                  {searchingWatchlistRemote ? `正在全网检索「${watchlistQuery}」...` : '未匹配到标的'}
                </div>
              ) : (
                <>
                  {filteredSymbols.map((sym) => {
                    const t = tickers[sym.symbol];
                    const isSelected = sym.symbol === activeSymbol;
                    const isFav = favorites.includes(sym.symbol);
                    const hasHeldPos = workspaceHeldSymbols.has(sym.symbol.toUpperCase());
                    const change = t?.change24hPct ?? 0;
                    const sessionClosed = isEquitySessionClosed(sym.symbol).closed;

                    return (
                      <div
                        key={sym.symbol}
                        className={`flex items-center justify-between gap-1 pr-1.5 rounded-xl transition-colors duration-150 ${
                          isSelected
                            ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-text)]'
                            : 'hover:bg-[var(--qd-surface-hover)]/75 text-[var(--qd-text-secondary)]'
                        } ${sessionClosed && !isSelected ? 'opacity-65' : ''}`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            handleSelectSymbolWithDefaultQty(sym.symbol);
                            if (!isXlViewport) handleSelectMobileSection('chart');
                          }}
                          className="flex-1 text-left pl-2.5 pr-1 py-2.5 flex items-center justify-between gap-2 min-w-0 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[13px] font-semibold text-[var(--qd-text)] truncate">
                                {sym.symbol}
                              </span>
                              {hasHeldPos && (
                                <span className="text-[10px] text-[var(--qd-accent-text)] font-medium shrink-0">
                                  持仓
                                </span>
                              )}
                              {sessionClosed && (
                                <span className="text-[10px] text-[var(--qd-text-muted)] shrink-0">
                                  休市
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--qd-text-muted)] truncate mt-0.5">
                              {sym.name}
                            </div>
                          </div>
                          <div className="text-right tabular-nums shrink-0 flex flex-col items-end gap-0.5">
                            <div className="text-[13px] font-semibold text-[var(--qd-text)]">
                              {fmtPrice(t?.price ?? sym.basePrice, sym.precision)}
                            </div>
                            <span
                              className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold leading-none ${
                                change >= 0
                                  ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                                  : 'bg-[var(--qd-down-soft)] text-[var(--qd-down)]'
                              }`}
                            >
                              {change >= 0 ? '+' : ''}
                              {change.toFixed(2)}%
                            </span>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleFavorite(sym.symbol)}
                          aria-label={isFav ? `取消自选 ${sym.symbol}` : `加入自选 ${sym.symbol}`}
                          className={`p-1 rounded-md transition-colors shrink-0 cursor-pointer ${
                            isFav
                              ? 'text-[var(--qd-warn)] hover:bg-[var(--qd-warn-soft)]'
                              : 'text-[var(--qd-text-muted)]/40 hover:text-[var(--qd-text)]'
                          }`}
                        >
                          <Star className={`h-3 w-3 ${isFav ? 'fill-current' : ''}`} />
                        </button>
                      </div>
                    );
                  })}

                  {watchlistRemoteHits.length > 0 && (
                    <div className="col-span-full bg-[var(--qd-surface)]">
                      <div className="px-3.5 py-1.5 text-[10px] font-medium text-[var(--qd-accent-text)] border-b border-[var(--qd-border)]">
                        全网实时检索 · 点击加入盯盘
                      </div>
                      <div className="divide-y divide-[var(--qd-border)]">
                        {watchlistRemoteHits.map((hit) => {
                          const isPerpHit = hit.marketType === 'FUTURES' || isPerpetualSymbol(hit.symbol);
                          return (
                            <button
                              key={`wl-remote-${hit.symbol}`}
                              type="button"
                              onClick={() => {
                                handlePickRemoteHit(hit);
                                if (!isXlViewport) handleSelectMobileSection('chart');
                              }}
                              data-testid={`wl-remote-hit-${hit.symbol}`}
                              className="w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[11.5px] font-mono font-semibold text-[var(--qd-text)] truncate">
                                    {hit.symbol}
                                  </span>
                                  {isPerpHit && (
                                    <span className="text-[10px] text-[var(--qd-warn)] font-medium shrink-0">
                                      可做空
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[var(--qd-text-muted)] truncate mt-0.5">
                                  {hit.name} · {hit.exchangeLabel}
                                </div>
                              </div>
                              <div className="text-right shrink-0 flex flex-col items-end gap-0.5">
                                {hit.livePrice !== undefined && hit.livePrice > 0 && (
                                  <span className="text-[11px] font-mono tabular-nums text-[var(--qd-text)]">
                                    {hit.livePrice.toLocaleString('en-US', {
                                      minimumFractionDigits: hit.precision,
                                      maximumFractionDigits: hit.precision,
                                    })}
                                  </span>
                                )}
                                <span className="inline-flex items-center gap-0.5 text-[10.5px] text-[var(--qd-accent-text)] font-medium">
                                  <Plus className="h-2.5 w-2.5" />
                                  <span>{isPerpHit ? '合约盯盘' : '盯盘'}</span>
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Account Summary Footer (Strictly Isolated by Workspace Mode) */}
            <div
              className="mt-auto border-t border-[var(--qd-border)] px-3.5 py-3 bg-[var(--qd-surface)] space-y-2"
              data-testid="sidebar-account-footer"
            >
              {isLiveWorkspace ? (
                showLiveAccount && liveAccountSnapshot ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[11px] font-semibold text-[var(--qd-up)] truncate">
                          {liveAccountSnapshot.venueId.toUpperCase()} 实盘账户
                        </span>
                        <span className="text-[10px] font-mono text-[var(--qd-text-muted)] shrink-0">
                          · {liveAccountSnapshot.environment === 'MAINNET' ? '主网' : '测试网'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onSyncLiveAccount(liveAccountSnapshot.venueId)}
                        disabled={syncingLiveAccount}
                        aria-label="刷新实盘账户余额"
                        title="刷新实盘账户余额"
                        className="qd-rail-btn h-6 w-6 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${syncingLiveAccount ? 'animate-spin text-[var(--qd-accent-text)]' : ''}`}
                        />
                      </button>
                    </div>
                    <div className="flex items-baseline justify-between font-mono tabular-nums">
                      <span className="text-xs text-[var(--qd-text-muted)]">实盘总权益</span>
                      <span className="text-sm font-semibold text-[var(--qd-text)]">
                        $
                        {(liveAccountSnapshot.totalEquityUsd ?? 0).toLocaleString('en-US', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between font-mono tabular-nums">
                      <span className="text-xs text-[var(--qd-text-muted)]">现货可用</span>
                      <span className="text-xs text-[var(--qd-text-secondary)]">
                        $
                        {(liveAccountSnapshot.availableCashUsd ?? 0).toLocaleString('en-US', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                    </div>
                    {liveAccountSnapshot.futuresAvailableUsd !== undefined && (
                      <div className="flex items-baseline justify-between font-mono tabular-nums">
                        <span className="text-xs text-[var(--qd-text-muted)]">
                          {liveAccountSnapshot.futuresAccountMode === 'PORTFOLIO_MARGIN'
                            ? '统一账户'
                            : '合约可用'}
                        </span>
                        <span className="text-xs text-[var(--qd-accent-text)]">
                          $
                          {liveAccountSnapshot.futuresAvailableUsd.toLocaleString('en-US', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>
                    )}
                    {(liveAccountSnapshot.earnUsd ?? 0) > 0 && (
                      <div className="flex items-baseline justify-between font-mono tabular-nums">
                        <span className="text-xs text-[var(--qd-text-muted)]">活期理财</span>
                        <span className="text-xs text-[var(--qd-warn)]">
                          $
                          {(liveAccountSnapshot.earnUsd ?? 0).toLocaleString('en-US', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>
                    )}
                    {livePortfolioCostStats.trackedCount > 0 && (
                      <div className="flex items-baseline justify-between font-mono tabular-nums">
                        <span className="text-xs text-[var(--qd-text-muted)]">持仓浮盈亏</span>
                        <span
                          className={`text-xs font-medium ${
                            livePortfolioCostStats.totalUnrealizedUsd >= 0
                              ? 'text-[var(--qd-up)]'
                              : 'text-[var(--qd-down)]'
                          }`}
                        >
                          {livePortfolioCostStats.totalUnrealizedUsd >= 0 ? '+' : ''}$
                          {livePortfolioCostStats.totalUnrealizedUsd.toFixed(2)}
                          {livePortfolioCostStats.totalCostUsd > 0
                            ? ` (${((livePortfolioCostStats.totalUnrealizedUsd / livePortfolioCostStats.totalCostUsd) * 100) >= 0 ? '+' : ''}${((livePortfolioCostStats.totalUnrealizedUsd / livePortfolioCostStats.totalCostUsd) * 100).toFixed(2)}%)`
                            : ''}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between pt-0.5 text-[10px] text-[var(--qd-text-muted)] font-mono">
                      <span>交易持仓 {liveHoldingsPartition.totalTradingPositionCount} 项</span>
                      <span>
                        同步于{' '}
                        {new Date(liveAccountSnapshot.timestamp * 1000).toLocaleTimeString('zh-CN', {
                          hour12: false,
                        })}
                      </span>
                    </div>
                    {onOpenAccount && (
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.98 }}
                        transition={SPRING_TACTILE}
                        onClick={() => onOpenAccount('MAIN_UMFUTURE')}
                        data-testid="sidebar-open-account-btn"
                        className="qd-card-surface w-full mt-1 py-1.5 px-2.5 rounded-xl text-[11px] text-[var(--qd-text)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <ArrowLeftRight className="h-3 w-3 text-[var(--qd-accent-text)]" />
                        <span>实盘资产与现货/合约划转</span>
                      </motion.button>
                    )}
                  </>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--qd-text-secondary)]">
                        实盘账户未连接
                      </span>
                      {firstConfiguredVenue && (
                        <button
                          type="button"
                          onClick={() => onSyncLiveAccount(firstConfiguredVenue)}
                          disabled={syncingLiveAccount}
                          className="inline-flex items-center gap-1 text-[10.5px] px-2 py-0.5 rounded-md border border-[var(--qd-accent)]/40 bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw
                            className={`h-2.5 w-2.5 ${syncingLiveAccount ? 'animate-spin' : ''}`}
                          />
                          <span>{syncingLiveAccount ? '同步中' : '同步实盘'}</span>
                        </button>
                      )}
                    </div>
                    <p className="text-[11px] text-[var(--qd-text-muted)] leading-relaxed">
                      实时盯盘仅对接真实交易通道，不会混入模拟盘资金。
                    </p>
                    <button
                      type="button"
                      onClick={onOpenGateway}
                      className="qd-card-surface w-full py-1.5 px-2.5 rounded-xl text-[11px] font-medium text-[var(--qd-text)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Wallet className="h-3 w-3 text-[var(--qd-accent-text)]" />
                      <span>配置交易所 API 通道</span>
                    </button>
                    {onOpenPaperSandbox && (
                      <button
                        type="button"
                        onClick={onOpenPaperSandbox}
                        className="w-full py-1 text-[11px] text-[var(--qd-accent-text)] hover:underline text-center cursor-pointer"
                      >
                        去「策略与回测 → 模拟盘演练」→
                      </button>
                    )}
                  </div>
                )
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[var(--qd-accent-text)]">
                      模拟演练虚拟账户
                    </span>
                    <span className="text-[10.5px] font-mono text-[var(--qd-text-muted)]">
                      与实盘隔离
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between font-mono tabular-nums">
                    <span className="text-xs text-[var(--qd-text-muted)]">模拟总权益</span>
                    <span className="text-sm font-semibold text-[var(--qd-text)]">
                      ${totalEquityUsdt.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between font-mono tabular-nums">
                    <span className="text-xs text-[var(--qd-text-muted)]">模拟现货</span>
                    <span className="text-xs text-[var(--qd-text-secondary)]">
                      ${cashUsdt.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between font-mono tabular-nums">
                    <span className="text-xs text-[var(--qd-text-muted)]">模拟合约</span>
                    <span className="text-xs text-[var(--qd-accent-text)]">
                      ${futuresCashUsdt.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between font-mono tabular-nums">
                    <span className="text-xs text-[var(--qd-text-muted)]">当日盈亏</span>
                    <span
                      className={`text-xs font-medium ${
                        dailyPnlPct >= 0 ? 'text-[var(--qd-up)]' : 'text-[var(--qd-down)]'
                      }`}
                    >
                      {dailyPnlPct >= 0 ? '+' : ''}
                      {dailyPnlPct.toFixed(2)}%
                    </span>
                  </div>
                </>
              )}
            </div>
          </motion.div>
        )}
      </aside>
      );

      /* Instrument Header Bar with Quick Switcher & Immersive Mode Trigger */
      const centerHeaderBar = (
        <div
          className={`px-3 py-2 sm:px-4 sm:py-3 border-b border-[var(--qd-border)] bg-[var(--qd-surface)] flex-wrap items-center justify-between gap-2 sm:gap-3 shrink-0 ${
            mobileSection === 'chart' ? 'flex' : 'hidden xl:flex'
          }`}
        >
          <div className="w-full sm:w-auto flex items-center justify-between sm:justify-start sm:flex-wrap gap-x-3 sm:gap-x-4 gap-y-1.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <div className="inline-flex items-center rounded-xl border border-[var(--qd-border-strong)] bg-[var(--qd-surface-alt)] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => handleCycleSymbol('prev')}
                    aria-label="切换上一个标的"
                    title="上一个标的 ([)"
                    className="px-1.5 py-1.5 text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickSwitcherOpen(true)}
                    aria-label="打开标的快速搜索与切换"
                    title="快速搜索切换标的 (⌘K / /)"
                    className="inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 hover:bg-[var(--qd-surface-hover)] transition-colors border-x border-[var(--qd-border)] cursor-pointer"
                  >
                    <Search className="h-3.5 w-3.5 text-[var(--qd-accent-text)] shrink-0" />
                    <h1 className="text-[14px] sm:text-[15px] font-bold font-mono text-[var(--qd-text)] tracking-tight">
                      {activeSymbol}
                    </h1>
                    <span className="text-xs text-[var(--qd-text-secondary)] hidden sm:inline">
                      {meta.name}
                    </span>
                    <span className="hidden sm:inline text-[10px] font-mono text-[var(--qd-text-muted)] pl-0.5">
                      ⌘K
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCycleSymbol('next')}
                    aria-label="切换下一个标的"
                    title="下一个标的 (])"
                    className="px-1.5 py-1.5 text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="hidden sm:flex items-center flex-wrap gap-x-2 gap-y-1 text-[11px] text-[var(--qd-text-muted)] mt-1">
                <span>
                  {ASSET_CLASS_LABELS[meta.assetClass]} · {meta.settlementRule} · 最小手数{' '}
                  {meta.lotSize} · {meta.tradingHours}
                </span>
              </div>
            </div>

            <div className="font-mono tabular-nums text-right sm:text-left pl-1 shrink-0">
              <div
                className={`text-[15px] sm:text-lg font-semibold leading-tight ${
                  (activeTicker?.change24hPct ?? 0) >= 0
                    ? 'text-[var(--qd-up)]'
                    : 'text-[var(--qd-down)]'
                }`}
              >
                <LiveTickValue numericValue={currentPrice}>{fmtPrice(currentPrice)}</LiveTickValue>{' '}
                <span className="hidden sm:inline text-xs font-normal text-[var(--qd-text-muted)]">
                  {meta.currency}
                </span>
              </div>
              <div className="text-[10.5px] sm:text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                <span className="sm:hidden">
                  {(activeTicker?.change24hPct ?? 0) >= 0 ? '+' : ''}
                  {(activeTicker?.change24hPct ?? 0).toFixed(2)}%
                </span>
                <span className="hidden sm:inline">
                  24H高 {fmtPrice(activeTicker?.high24h ?? currentPrice * 1.02)} · 低{' '}
                  {fmtPrice(activeTicker?.low24h ?? currentPrice * 0.98)}
                </span>
              </div>
            </div>

            {activeEquityAnchor && (() => {
              const isUsdEquity = Boolean(activeEquityAnchor.quoteSymbol?.endsWith('.US'));
              const currencyPrefix = activeEquityAnchor.quoteSymbol?.endsWith('.HK') ? 'HK$' : '$';
              const anchorPrice = effectiveAnchorQuote?.price ?? null;
              const basisPct =
                isUsdEquity && anchorPrice && anchorPrice > 0 && currentPrice > 0
                  ? ((currentPrice - anchorPrice) / anchorPrice) * 100
                  : null;
              return (
                <button
                  type="button"
                  data-testid="anchored-equity-badge"
                  onClick={handleOpenAnchoredEquity}
                  title={`点击切换查看底层正股 ${activeEquityAnchor.displayName} (${activeEquityAnchor.saTicker})`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-sky-500/30 bg-sky-500/8 hover:bg-sky-500/15 transition-colors text-[11px] font-mono tabular-nums text-left cursor-pointer max-w-full"
                >
                  <span className="font-sans text-[10.5px] text-sky-400 font-medium shrink-0">
                    {isUsdEquity ? '锚定美股' : '锚定正股'}
                  </span>
                  <span className="font-semibold text-[var(--qd-text)]">
                    {activeEquityAnchor.saTicker}
                  </span>
                  {anchorPrice !== null ? (
                    <>
                      <span className="text-[var(--qd-text-secondary)]">
                        {currencyPrefix}
                        {anchorPrice.toFixed(2)}
                      </span>
                      {basisPct !== null && (
                        <span
                          className={`text-[10.5px] ${
                            Math.abs(basisPct) >= 1.2
                              ? 'text-amber-400 font-medium'
                              : basisPct >= 0
                                ? 'text-[var(--qd-up)]'
                                : 'text-[var(--qd-down)]'
                          }`}
                        >
                          {basisPct >= 0 ? '溢价 +' : '折价 '}
                          {basisPct.toFixed(2)}%
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="font-sans text-[10.5px] text-[var(--qd-text-muted)] truncate">
                      {activeEquityAnchor.displayName}
                    </span>
                  )}
                  <ArrowUpRight className="h-3 w-3 text-sky-400 shrink-0" />
                </button>
              );
            })()}
          </div>

          <div className="w-full sm:w-auto flex flex-nowrap sm:flex-wrap items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0">
            <div
              className="flex items-center bg-[var(--qd-input-bg)] border border-[var(--qd-border)] rounded-xl p-0.5 shrink-0"
              role="group"
              aria-label="K线周期切换"
            >
              {TIMEFRAMES.map((tf) => {
                const active = activeTimeframe === tf;
                return (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => onSelectTimeframe(tf)}
                    className={`relative px-2 py-1 text-xs font-mono rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'text-white font-semibold'
                        : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="chart-timeframe-pill"
                        transition={SPRING_SNAPPY}
                        data-solid-cta="true"
                        className="pointer-events-none absolute inset-0 rounded-lg bg-[var(--qd-accent)] shadow-xs"
                      />
                    )}
                    <span className="relative z-10">{tf}</span>
                  </button>
                );
              })}
            </div>

            {/* Active Strategy Transparency Capsule + Instant 5-Strategy Horse-Race Switcher */}
            <StrategyHorseRacePopover
              symbol={activeSymbol}
              timeframe={activeTimeframe}
              candles={candles}
              strategyConfig={strategyConfig}
              deploymentStore={deploymentStore}
              onChangeDeploymentStore={handleChangeDeploymentStore}
              onQuickSwitchStrategyMode={onQuickSwitchStrategyMode}
              onOpenBacktest={onOpenBacktestWithPreset}
              onAskAgentDiagnose={
                onOpenGlobalAgent ? (prompt) => onOpenGlobalAgent(prompt, true) : undefined
              }
            />

            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              transition={SPRING_TACTILE}
              onClick={() => setIndicatorModalOpen(true)}
              aria-label="打开技术指标选择器"
              title="TradingView 技术指标与筹码分布 (VPVR / EMA / BOLL / VWAP / ICT / RSI / MACD)"
              className="qd-card-surface inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-xl text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--qd-accent-text)]" />
              <span>指标 ({activeIndicators.length})</span>
            </motion.button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              transition={SPRING_TACTILE}
              onClick={() => {
                if (onOpenGlobalAgent) {
                  const regionPrompt = selectedRegion
                    ? `请结合我框选的 ${activeSymbol} ${activeTimeframe} K线区间（${selectedRegion.barCount}根，涨跌 ${selectedRegion.priceChangePct.toFixed(2)}%，振幅 ${selectedRegion.rangePct.toFixed(2)}%），拆解结构、流动性与后续关键位置。`
                    : `请调用盘面结构与衍生品工具，帮我拆解当前 ${activeSymbol} ${activeTimeframe} 的多空格局、关键支撑阻力与核心风险。`;
                  onOpenGlobalAgent(regionPrompt, Boolean(selectedRegion));
                  return;
                }
                setAiPluginOpen((v) => !v);
              }}
              aria-label="打开全局 AI 量化 Agent 解盘"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                aiPluginOpen
                  ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)] text-[var(--qd-text)] font-medium'
                  : 'qd-card-surface text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--qd-accent-text)]" />
              <span>{selectedRegion ? 'AI 拆解区间' : 'AI 解盘'}</span>
            </motion.button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              transition={SPRING_TACTILE}
              data-testid="toolbar-radar-drawer-btn"
              onClick={() => {
                if (sidebarLayout.rightCollapsed) {
                  openRightDockTab('radar');
                } else {
                  setRightDockTab((cur) => (cur === 'radar' ? 'order' : 'radar'));
                }
              }}
              aria-label="切换右侧盯盘雷达与触价提醒工作栏"
              title="在右侧停靠栏打开盯盘雷达与触价提醒，完全不遮挡 K 线主图"
              className={`hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                rightDockTab === 'radar' && !sidebarLayout.rightCollapsed
                  ? 'border-[var(--qd-up)]/50 bg-[var(--qd-up-soft)] text-[var(--qd-up)] font-medium'
                  : (radarResult?.signals.some((s) => s.kind === 'REDUCE_RISK') ?? false)
                    ? 'border-[var(--qd-down)]/50 bg-[var(--qd-down-soft)] text-[var(--qd-down)]'
                    : 'qd-card-surface text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
              }`}
            >
              <Radar className="h-3.5 w-3.5" />
              <span>
                盯盘 · 🔔 {denoisedRadarBadgeCount}
              </span>
            </motion.button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              transition={SPRING_TACTILE}
              onClick={() => setImmersiveMode(true)}
              aria-label="进入沉浸式 K 线全屏模式"
              title="沉浸式全屏 K 线 (快捷键 F)"
              className="qd-card-surface inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-xl text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Expand className="h-3.5 w-3.5 text-[var(--qd-text-muted)]" />
              <span className="hidden sm:inline">全屏</span>
            </motion.button>
          </div>
        </div>
      );

      /* TradingView Lightweight Charts Canvas + Dockable AI Chart Interpreter */
      const centerChartBlock = (
        <div
          data-testid="center-chart-pane"
          className={
            isXlViewport
              ? 'flex-1 min-h-0 h-full flex flex-col overflow-hidden'
              : `border-b border-[var(--qd-border)] ${
                  mobileSection === 'chart' ? 'block' : 'hidden xl:block'
                }`
          }
        >
          <TradingViewChart
            candles={candles}
            fastMa={backtestPreview.fastMa}
            slowMa={backtestPreview.slowMa}
            fastPeriod={strategyConfig.fastPeriod}
            slowPeriod={strategyConfig.slowPeriod}
            maType={strategyConfig.maType}
            markers={backtestPreview.markers}
            sentimentEvents={sentimentEvents}
            positionCostPrice={activePositionSummary.costPrice}
            positionQty={activePositionSummary.quantity}
            positionFills={anchoredPositionFills}
            positionCostSource={activePositionSummary.costSource}
            ictAnalysis={backtestPreview.ictAnalysis}
            activeIndicators={activeIndicators}
            onToggleIndicator={onToggleIndicator}
            onToggleBrushMode={() => setBrushMode((v) => !v)}
            showMaLines={showMaLines}
            showMarkers={showMarkers}
            showIctLayer={showIctLayer}
            showSentimentLayer={showSentimentLayer}
            selectedEventId={selectedEventId}
            aiPinnedLevel={pinnedPriceLevel}
            radarPlanProjection={
              effectiveProjectedPlan && effectiveProjectedPlan.symbol === activeSymbol
                ? effectiveProjectedPlan
                : null
            }
            onClearRadarPlanProjection={() => setProjectedPlan(null)}
            priceAlerts={priceAlerts}
            onAddPriceAlert={(price, condition) =>
              handleAddPriceAlert({
                symbol: activeSymbol,
                targetPrice: price,
                condition,
                source: 'CHART_CTX',
              })
            }
            onDeletePriceAlert={handleDeletePriceAlert}
            cmeReferencePrice={overlayVerdict.cmeReferencePrice ?? null}
            brushMode={brushMode}
            selectedRegion={selectedRegion}
            inspectedCandleTime={inspectedCandleTime}
            onSelectSentimentEvent={(eventId) => {
              setSelectedEventId(eventId);
              setBlotterTab('sentiment');
            }}
            onInspectCandle={(candleTime) => {
              setInspectedCandleTime(candleTime);
              if (candleTime !== null) setSelectedRegion(null);
            }}
            onAskAboutCandle={handleAskAboutCandle}
            onClearInspectedCandle={() => setInspectedCandleTime(null)}
            onSelectRegion={handleSelectRegionFromChart}
            onExitBrushMode={() => setBrushMode(false)}
            takeProfitPrice={activeChartTpPrice}
            stopLossPrice={activeChartSlPrice}
            openOrders={activeOpenOrders}
            symbol={activeSymbol}
            currency={meta.currency}
            marketType={effectiveMarketType}
            executionMode={effectiveExecutionMode}
            defaultOrderQty={
              Number.isFinite(parsedQty) && parsedQty > 0
                ? normalizedPreview.normalizedQty
                : meta.lotSize
            }
            hasActivePosition={hasActiveChartPosition}
            activePositionSide={activeChartPositionSide}
            onChartQuickOrder={(intent) => {
              if (intent.action === 'PREFILL_LIMIT') {
                setRightDockTab('order');
                setMobileSection('order');
              }
              handleChartQuickOrder(intent);
            }}
            precision={meta.precision}
            height={isMobileSm ? 320 : 440}
            fillContainer={isXlViewport}
            isImmersive={immersiveMode}
            onToggleImmersive={() => setImmersiveMode((v) => !v)}
            drawingsBySymbol={chartDrawingsBySymbol}
            onChangeDrawingsBySymbol={handleChangeChartDrawings}
          />

          {/* Ergonomic Mobile Quick Buy/Sell Action Strip right below the chart */}
          <div
            data-testid="mobile-chart-quick-actions"
            className="xl:hidden grid grid-cols-2 gap-2.5 p-3 border-t border-[var(--qd-border)] bg-[var(--qd-surface)]"
          >
            <button
              type="button"
              data-solid-cta="true"
              onClick={() => {
                setSide('BUY');
                setFuturesAction('OPEN_LONG');
                handleSelectMobileSection('order');
              }}
              className="h-11 rounded-xl bg-[var(--qd-up)] active:opacity-90 text-white text-sm font-semibold tracking-tight transition-opacity cursor-pointer"
            >
              {effectiveMarketType === 'FUTURES' ? '开多 / 买入' : '买入'} {activeSymbol.split('/')[0]}
            </button>
            <button
              type="button"
              data-solid-cta="true"
              onClick={() => {
                setSide('SELL');
                setFuturesAction('OPEN_SHORT');
                handleSelectMobileSection('order');
              }}
              className="h-11 rounded-xl bg-[var(--qd-down)] active:opacity-90 text-white text-sm font-semibold tracking-tight transition-opacity cursor-pointer"
            >
              {effectiveMarketType === 'FUTURES' ? '开空 / 卖出' : '卖出'} {activeSymbol.split('/')[0]}
            </button>
          </div>
        </div>
      );

      /* Bottom Unified Positions, Orders & Seeking Alpha Sentiment Blotter */
      const centerBlotterBlock = (
        <div
          data-testid="center-blotter-pane"
          className={
            isXlViewport
              ? 'flex flex-1 min-h-0 h-full flex-col bg-[var(--qd-surface-alt)] overflow-hidden border-t border-[var(--qd-border)]'
              : `flex-1 flex-col bg-[var(--qd-surface-alt)] min-h-[280px] ${
                  mobileSection === 'blotter' ? 'flex' : 'hidden xl:flex'
                }`
          }
        >
          <div className="px-3 border-b border-[var(--qd-border)] bg-[var(--qd-surface)] flex items-center justify-between gap-2 shrink-0 min-w-0">
            <div className="flex items-center gap-3.5 overflow-x-auto no-scrollbar min-w-0 flex-1" role="tablist">
              {(
                [
                  [
                    'positions',
                    isLiveWorkspace
                      ? !hasLiveAccount && (syncState === 'LOADING' || syncingLiveAccount)
                        ? '实盘持仓 (同步中…)'
                        : `实盘持仓 (${hasLiveAccount ? liveHoldingsPartition.totalTradingPositionCount : 0})`
                      : `模拟持仓 (${positions.length})`,
                  ],
                  ['fills', `历史加减仓 (${anchoredPositionFills.length})`],
                  [
                    'orders',
                    (() => {
                      const canonicalOpen = computeCanonicalActiveOpenOrders({
                        executionMode: effectiveExecutionMode,
                        liveOpenOrders:
                          isLiveWorkspace && showLiveAccount ? liveAccountSnapshot?.openOrders ?? [] : [],
                        workspaceOrders,
                        openOrdersSynced: Boolean(liveAccountSnapshot?.openOrdersSynced),
                      });
                      const openCnt = canonicalOpen.totalActiveCount;
                      const totalCnt = Math.max(
                        workspaceOrders.length,
                        provenanceRecords.filter((p) => p.executionMode === effectiveExecutionMode).length
                      );
                      return isLiveWorkspace
                        ? `委托与复盘中心 (${openCnt}挂 · ${totalCnt}账)`
                        : `模拟委托与复盘 (${openCnt}挂 · ${totalCnt}账)`;
                    })(),
                  ],
                  ['sentiment', `SA 舆情与事件分析 (${sentimentEvents.length})`],
                  ['signals', `风控与路由审计 (${riskEvents.length})`],
                  ...(studyAlerts.length > 0
                    ? ([['alerts', `策略学习笔记 (${studyAlerts.length})`]] as const)
                    : []),
                ] as const
              ).map(([tabKey, tabLabel]) => {
                const active = blotterTab === tabKey;
                return (
                  <button
                    key={tabKey}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setBlotterTab(tabKey)}
                    className={`relative py-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'text-[var(--qd-text)]'
                        : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                    }`}
                  >
                    <span>{tabLabel}</span>
                    {active && <SlidingTabUnderline layoutId="blotter-active-tab" />}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {isLiveWorkspace && (
                <span
                  data-testid="live-sync-health-badge"
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono border ${
                    syncState === 'SYNC_ERROR'
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                      : syncState === 'STALE'
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                        : syncState === 'LOADING'
                          ? 'border-sky-500/35 bg-sky-500/10 text-sky-300'
                          : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  }`}
                  title={syncError ?? undefined}
                >
                  {syncState === 'LOADING'
                    ? '同步中…'
                    : syncState === 'SYNC_ERROR'
                      ? '同步异常（保留上次快照）'
                      : syncState === 'STALE'
                        ? '数据陈旧'
                        : lastSyncedAt
                          ? `已同步 ${new Date(lastSyncedAt).toLocaleTimeString('zh-CN', { hour12: false })}${
                              lastSyncLatencyMs !== null ? ` · ${lastSyncLatencyMs}ms` : ''
                            }`
                          : '待同步'}
                </span>
              )}
              {isXlViewport && (
                <div
                  className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--qd-input-bg)] border border-[var(--qd-border)] shrink-0"
                  role="group"
                  aria-label="工作区布局比例预设"
                  title="一键切换分区比例（也可直接拖拽分隔条微调，双击分隔条复原）"
                >
                  <LayoutPanelLeft className="h-3 w-3 text-[var(--qd-text-muted)] mx-1 shrink-0" />
                  <button
                    type="button"
                    data-testid="layout-preset-balanced"
                    onClick={() => handleApplyLayoutPreset('balanced')}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      isDefaultTerminalLayout(sidebarLayout)
                        ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-2xs'
                        : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                    }`}
                  >
                    均衡
                  </button>
                  <button
                    type="button"
                    data-testid="layout-preset-chart-focus"
                    onClick={() => handleApplyLayoutPreset('chart_focus')}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      sidebarLayout.leftCollapsed && getEffectiveChartSplitPct(sidebarLayout) >= 70
                        ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-2xs'
                        : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                    }`}
                  >
                    看图
                  </button>
                  <button
                    type="button"
                    data-testid="layout-preset-order-wide"
                    onClick={() => handleApplyLayoutPreset('order_wide')}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      !sidebarLayout.rightCollapsed && getEffectiveRightWidthPx(sidebarLayout) >= 420
                        ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-2xs'
                        : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                    }`}
                  >
                    宽右栏
                  </button>
                  {!isDefaultTerminalLayout(sidebarLayout) && (
                    <button
                      type="button"
                      data-testid="layout-reset-btn"
                      onClick={() => handleApplyLayoutPreset('balanced')}
                      aria-label="重置所有分区比例为默认"
                      title="重置所有分区比例为默认"
                      className="p-0.5 rounded text-[var(--qd-accent-text)] hover:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
              <span className="text-[11px] text-[var(--qd-text-muted)] hidden 2xl:inline whitespace-nowrap">
                拖拽分隔条调比例 · Alt+[ / ] 收起侧栏
              </span>
            </div>
          </div>

          <div className="overflow-auto flex-1 min-h-0">

            {blotterTab === 'alerts' && (
              <div className="p-4 space-y-3" data-testid="study-alerts-panel">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#181B23]">
                  <div className="flex items-center gap-2 text-xs">
                    <BookOpen className="h-3.5 w-3.5 text-amber-400" />
                    <span className="font-semibold text-neutral-200">
                      均线 + ICT 策略提醒日志
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-medium text-emerald-300">
                      仅学习辅助 · 绝不自动下实盘单
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleTriggerStudyReminder}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] text-amber-200 transition-colors"
                    >
                      <Bell className="h-3 w-3" />
                      <span>立即扫描当前盘面</span>
                    </button>
                    {studyAlerts.length > 0 && (
                      <button
                        type="button"
                        onClick={onClearStudyAlerts}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#252A36] text-[11px] text-neutral-400 hover:text-white transition-colors"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>清空</span>
                      </button>
                    )}
                  </div>
                </div>

                {studyAlerts.length === 0 ? (
                  <div className="py-10 text-center space-y-2">
                    <p className="text-xs text-neutral-400">
                      暂无策略学习提醒记录。点击右上角或右侧「生成当前盘面策略学习提醒」，系统将基于均线与 ICT 结构生成教学拆解，不会对实盘账户发单。
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {studyAlerts.map((alert) => {
                      const alertMeta = getSymbolMeta(alert.symbol);
                      const dirBadge =
                        alert.direction === 'LONG_BIAS'
                          ? {
                              label: '多头学习观察',
                              cls: 'bg-emerald-500/15 text-[#0ECB81] border-emerald-500/35',
                            }
                          : alert.direction === 'SHORT_BIAS'
                            ? {
                                label: '空头风控警惕',
                                cls: 'bg-rose-500/15 text-[#F6465D] border-rose-500/35',
                              }
                            : {
                                label: '结构分歧观望',
                                cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
                              };
                      return (
                        <div
                          key={alert.id}
                          data-testid="study-alert-card"
                          className="rounded border border-[#222736] bg-[#10131B] p-3.5 space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${dirBadge.cls}`}
                                >
                                  {dirBadge.label}
                                </span>
                                <span className="font-mono text-xs font-semibold text-white">
                                  {alert.symbol}
                                </span>
                                <span className="font-mono text-[10px] text-neutral-400">
                                  {alert.timeframe} · 共振 {alert.confluenceScore}%
                                </span>
                              </div>
                              <div className="text-xs font-medium text-neutral-100">
                                {alert.title}
                              </div>
                            </div>
                            <span className="font-mono text-[10px] text-neutral-500 shrink-0 tabular-nums">
                              {new Date(alert.timestamp * 1000).toLocaleTimeString('zh-CN', {
                                hour12: false,
                              })}
                            </span>
                          </div>

                          <ul className="space-y-1 text-[11px] text-neutral-300 leading-relaxed">
                            {alert.reasons.map((r, idx) => (
                              <li key={idx}>{r}</li>
                            ))}
                          </ul>

                          <div className="grid grid-cols-4 gap-1.5 rounded bg-[#0A0C12] border border-[#1C212E] p-2 font-mono tabular-nums text-[10px]">
                            <div>
                              <div className="text-neutral-500 font-sans">参考观察位</div>
                              <div className="text-white mt-0.5">
                                {fmtPrice(alert.studySetup.referenceEntry, alertMeta.precision)}
                              </div>
                            </div>
                            <div>
                              <div className="text-neutral-500 font-sans">失效止损位</div>
                              <div className="text-[#F6465D] mt-0.5">
                                {alert.studySetup.invalidationStop > 0
                                  ? fmtPrice(alert.studySetup.invalidationStop, alertMeta.precision)
                                  : '—'}
                              </div>
                            </div>
                            <div>
                              <div className="text-neutral-500 font-sans">参考目标位</div>
                              <div className="text-[#0ECB81] mt-0.5">
                                {alert.studySetup.targetLevel > 0
                                  ? fmtPrice(alert.studySetup.targetLevel, alertMeta.precision)
                                  : '—'}
                              </div>
                            </div>
                            <div>
                              <div className="text-neutral-500 font-sans">理论盈亏比</div>
                              <div className="text-sky-300 mt-0.5">
                                {alert.studySetup.riskRewardRatio > 0
                                  ? `1 : ${alert.studySetup.riskRewardRatio}`
                                  : '观望'}
                              </div>
                            </div>
                          </div>

                          <p className="text-[11px] text-amber-200/90 bg-amber-500/8 border border-amber-500/20 rounded px-2.5 py-1.5 leading-relaxed">
                            {alert.lessonTip}
                          </p>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <span className="text-[10px] text-neutral-500">
                              以上点位仅供复盘学习，未发送任何实盘指令
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleAskAiAboutStudyAlert(alert)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-[11px] font-medium text-sky-200 transition-colors"
                              >
                                <Sparkles className="h-3 w-3" />
                                <span>问 AI 详细讲解</span>
                              </button>
                              {alert.direction !== 'WAIT' && (
                                <button
                                  type="button"
                                  onClick={() => onPracticePaperSignal(alert)}
                                  className="px-2 py-1 rounded border border-[#282E3D] bg-[#151924] hover:bg-[#1E2434] text-[11px] text-neutral-300 transition-colors"
                                >
                                  仅模拟盘演练
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {blotterTab === 'sentiment' && (
              <SentimentLayerPanel
                symbol={activeSymbol}
                saTicker={sentimentMeta.saTicker}
                saLabel={sentimentMeta.saLabel}
                isProxy={sentimentMeta.isProxy}
                sourceMode={sentimentMeta.sourceMode}
                activeProviders={sentimentMeta.activeProviders}
                loadingFeed={loadingSentiment}
                feedNotice={sentimentMeta.message}
                events={sentimentEvents}
                selectedEventId={selectedEventId}
                analyzingEventId={analyzingEventId}
                analysisError={analysisError}
                precision={meta.precision}
                onSelectEvent={(id) => {
                  setSelectedEventId(id);
                  if (!activeIndicators.includes('sentiment_layer')) {
                    onToggleIndicator('sentiment_layer');
                  }
                }}
                onRefreshFeed={onRefreshSentiment}
                onAnalyzeEvent={onAnalyzeSentimentEvent}
                onAddSubscriberNote={(note) => {
                  onAddSubscriberNote(note);
                  if (!activeIndicators.includes('sentiment_layer')) {
                    onToggleIndicator('sentiment_layer');
                  }
                }}
                onOpenSentimentGateway={onOpenSentimentGateway}
                derivatives={derivativesSnapshot}
                loadingDerivatives={loadingDerivatives}
                onRefreshDerivatives={() => void fetchDerivativesNow(true)}
                overlayVerdict={overlayVerdict}
                macroBlackoutActive={macroBlackoutActive}
                onToggleMacroBlackout={() => setMacroBlackoutActive((v) => !v)}
              />
            )}
            {blotterTab === 'positions' && (
              <>
                {showLiveAccount ? (
                  <>
                    <div className="px-5 py-2.5 bg-[#0C0E14] border-b border-[#181B23] flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
                        <span className="font-sans font-semibold text-emerald-400">
                          {liveAccountSnapshot.venueId.toUpperCase()}{' '}
                          {liveAccountSnapshot.environment === 'MAINNET' ? '实盘主网' : '官方测试网'}
                        </span>
                        <span className="text-neutral-300">
                          总权益 $
                          {(liveAccountSnapshot.totalEquityUsd ?? 0).toLocaleString('en-US', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                        <span className="text-neutral-400">
                          现货可用 $
                          {(liveAccountSnapshot.availableCashUsd ?? 0).toLocaleString('en-US', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                        {liveAccountSnapshot.futuresAvailableUsd !== undefined && (
                          <span className="text-sky-300">
                            {liveAccountSnapshot.futuresAccountMode === 'PORTFOLIO_MARGIN'
                              ? '统一账户'
                              : '合约可用'}{' '}
                            $
                            {liveAccountSnapshot.futuresAvailableUsd.toLocaleString('en-US', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </span>
                        )}
                        {(liveAccountSnapshot.earnUsd ?? 0) > 0 && (
                          <span className="text-amber-300/90">
                            活期理财 $
                            {(liveAccountSnapshot.earnUsd ?? 0).toLocaleString('en-US', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}{' '}
                            <span className="font-sans text-[10px] text-neutral-500">
                              (不计入交易持仓)
                            </span>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {onOpenAccount && (
                          <button
                            type="button"
                            onClick={() => onOpenAccount('MAIN_UMFUTURE')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-sky-500/35 bg-sky-500/10 text-[11px] text-sky-300 hover:bg-sky-500/20 transition-colors"
                          >
                            <ArrowLeftRight className="h-3 w-3" />
                            <span>账户资产 / 划转</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onSyncLiveAccount(liveAccountSnapshot.venueId)}
                          disabled={syncingLiveAccount}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#252A36] bg-[#12151E] text-[11px] text-neutral-200 hover:border-sky-500/50 transition-colors disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${syncingLiveAccount ? 'animate-spin text-sky-400' : ''}`}
                          />
                          <span>{syncingLiveAccount ? '同步中...' : '刷新实盘'}</span>
                        </button>
                      </div>
                    </div>
                    {(() => {
                      const portfolioRisk = computePortfolioRiskSnapshot({
                        totalEquityUsd: liveAccountSnapshot.totalEquityUsd ?? 0,
                        positions: liveAccountSnapshot.positions,
                        openOrders: liveAccountSnapshot.openOrders ?? [],
                        orderPlans,
                        localOpenOrders: workspaceOrders,
                        venueId: liveAccountSnapshot.venueId,
                      });
                      const reconciled = reconcilePlansAgainstExchange({
                        plans: orderPlans,
                        positions: liveAccountSnapshot.positions,
                        openOrders: liveAccountSnapshot.openOrders ?? [],
                      });
                      const firstUnprotectedFutures = liveAccountSnapshot.positions.find((p) => {
                        if (p.marketType !== 'FUTURES' || Math.abs(p.quantity) <= 1e-8) return false;
                        const pSide: 'LONG' | 'SHORT' = p.side === 'SHORT' ? 'SHORT' : 'LONG';
                        const det = detectExchangeProtectionForPosition(liveAccountSnapshot.openOrders, {
                          symbol: p.symbol,
                          side: pSide,
                          avgEntryPrice: p.avgEntryPrice,
                        });
                        return !det.hasStopLoss;
                      });
                      return (
                        <div className="px-4 py-2.5 border-b border-[#181B23] bg-[#0A0C12] space-y-2">
                          <PortfolioRiskBar
                            snapshot={portfolioRisk}
                            protectionModuleHealthy={executionStatus?.protectionModuleHealthy ?? true}
                            protectionModuleReason={executionStatus?.protectionModuleReason}
                            onClickProtectUnprotected={
                              firstUnprotectedFutures
                                ? () => {
                                    const pSide: 'LONG' | 'SHORT' =
                                      firstUnprotectedFutures.side === 'SHORT' ? 'SHORT' : 'LONG';
                                    setProtectModalTarget({
                                      venueId: liveAccountSnapshot.venueId,
                                      symbol: firstUnprotectedFutures.symbol,
                                      positionSide: pSide,
                                      quantity: Math.abs(firstUnprotectedFutures.quantity),
                                      leverage: firstUnprotectedFutures.leverage,
                                      entryPrice: firstUnprotectedFutures.avgEntryPrice,
                                      markPrice:
                                        firstUnprotectedFutures.markPrice ??
                                        tickerPriceMap[firstUnprotectedFutures.symbol] ??
                                        firstUnprotectedFutures.avgEntryPrice,
                                      accountEquityUsd: liveAccountSnapshot.totalEquityUsd,
                                    });
                                  }
                                : undefined
                            }
                          />
                          {reconciled.diffs.length > 0 && (
                            <div
                              data-testid="reconciliation-diffs-banner"
                              className="rounded border border-rose-500/45 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-200 space-y-1"
                            >
                              <div className="font-semibold flex items-center gap-1.5">
                                <ShieldAlert className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                                <span>交易所对账差异告警 ({reconciled.diffs.length} 项)</span>
                              </div>
                              {reconciled.diffs.slice(0, 3).map((d, idx) => (
                                <div key={`${d.symbol}-${idx}`} className="text-[10.5px] opacity-90">
                                  · {d.detail}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    {liveAccountSnapshot.positions.some((p) => p.marketType === 'FUTURES') && (
                      <div className="border-b border-[#1D2029] bg-[#0B0E16]">
                        <div className="px-5 py-2 text-[11px] font-semibold text-amber-300 flex items-center justify-between">
                          <span>Binance U本位合约实盘持仓（支持做多/做空）</span>
                          <span className="text-neutral-500 font-normal">
                            {liveAccountSnapshot.futuresAccountMode === 'PORTFOLIO_MARGIN'
                              ? '来自 /papi/v1/um/positionRisk (统一账户)'
                              : '来自 /fapi/v2/positionRisk'}
                          </span>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[780px] text-xs text-left">
                            <thead className="text-neutral-500 border-b border-[#181B23] bg-[#090B10]">
                              <tr>
                                <th className="py-2 px-3 font-medium whitespace-nowrap">合约标的 / 方向</th>
                                <th className="py-2 px-2.5 font-medium whitespace-nowrap">开仓策略与周期</th>
                                <th className="py-2 px-2.5 font-medium whitespace-nowrap">策略健康度</th>
                                <th className="py-2 px-2.5 font-medium text-right whitespace-nowrap">持仓 / 均价</th>
                                <th className="py-2 px-2.5 font-medium text-right whitespace-nowrap">原定 SL / TP</th>
                                <th className="py-2 px-2.5 font-medium text-right whitespace-nowrap">未实现盈亏</th>
                                <th className="py-2 px-3 font-medium text-right whitespace-nowrap">操作</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#161922] font-mono tabular-nums">
                              {liveAccountSnapshot.positions
                                .filter((p) => p.marketType === 'FUTURES')
                                .map((fp) => {
                                  const fpSide: 'LONG' | 'SHORT' = fp.side === 'SHORT' ? 'SHORT' : 'LONG';
                                  const fpKey = `pos-live-fut-${fp.symbol}-${fpSide}`;
                                  const fpProv = matchProvenanceForPosition(provenanceRecords, {
                                    symbol: fp.symbol,
                                    side: fpSide,
                                    marketType: 'FUTURES',
                                    executionMode: 'LIVE',
                                  });
                                  const fpReport = healthReports[fpKey];
                                  const fpProtect = detectExchangeProtectionForPosition(
                                    liveAccountSnapshot.openOrders,
                                    {
                                      symbol: fp.symbol,
                                      side: fpSide,
                                      avgEntryPrice: fp.avgEntryPrice,
                                    }
                                  );
                                  const isBroken = fpReport?.status === 'THESIS_BROKEN';
                                  const isTpAlert = fpReport?.status === 'TAKE_PROFIT_ALERT';
                                  return (
                                    <tr
                                      key={`live-fut-${fp.symbol}-${fpSide}`}
                                      className={
                                        isBroken
                                          ? 'bg-rose-500/[0.06] hover:bg-rose-500/[0.1]'
                                          : 'hover:bg-[#13161E]'
                                      }
                                    >
                                      <td className="py-2.5 px-3 font-sans align-top whitespace-nowrap">
                                        <button
                                          type="button"
                                          onClick={() => handleSelectSymbolWithDefaultQty(fp.symbol)}
                                          className="font-mono font-semibold text-white hover:text-sky-300"
                                        >
                                          {fp.symbol}
                                        </button>
                                        <div className="mt-1 flex items-center gap-1.5">
                                          <span
                                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap ${
                                              fpSide === 'SHORT'
                                                ? 'bg-rose-500/20 text-rose-300'
                                                : 'bg-emerald-500/20 text-[#0ECB81]'
                                            }`}
                                          >
                                            {fpSide === 'SHORT' ? '空' : '多'} {fp.leverage ?? 1}x
                                          </span>
                                          {!fpProtect.hasStopLoss && (
                                            <span className="text-[10px] text-amber-400 font-medium whitespace-nowrap">
                                              无止损
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                      <td className="py-2.5 px-2.5 font-sans align-top">
                                        {fpProv ? (
                                          <div className="space-y-0.5">
                                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-100 whitespace-nowrap">
                                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">
                                                {fpProv.boundTimeframe}
                                              </span>
                                              <span>{SHORT_STRATEGY_LABELS[fpProv.strategyMode]}</span>
                                            </span>
                                            <p
                                              className="text-[10px] text-neutral-400 line-clamp-1 max-w-[165px]"
                                              title={fpProv.entryReasonSummary}
                                            >
                                              {fpProv.entryReasonSummary}
                                            </p>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setBindModalTarget({
                                                symbol: fp.symbol,
                                                venueId: liveAccountSnapshot.venueId,
                                                executionMode: 'LIVE',
                                                marketType: 'FUTURES',
                                                positionSide: fpSide,
                                                entryPrice: fp.avgEntryPrice,
                                                quantity: Math.abs(fp.quantity),
                                                leverage: fp.leverage,
                                              })
                                            }
                                            className="inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-sky-300 whitespace-nowrap cursor-pointer"
                                          >
                                            <Link2 className="h-3 w-3 shrink-0" />
                                            <span>⚪ 外部单·绑定策略</span>
                                          </button>
                                        )}
                                      </td>
                                      <td className="py-2.5 px-2.5 font-sans align-top max-w-[210px]">
                                        {!fpProv ? (
                                          <span className="text-[11px] text-neutral-500 whitespace-nowrap">
                                            未绑定监护
                                          </span>
                                        ) : isBroken ? (
                                          <div className="space-y-0.5">
                                            <div className="text-[11px] font-semibold text-rose-400 whitespace-nowrap">
                                              🔴 {fpReport.headline}
                                            </div>
                                            <p className="text-[10px] text-rose-300/90 leading-snug">
                                              {fpReport.detail}
                                            </p>
                                            {fpReport.nakedRiskWarning && (
                                              <div className="text-[10px] font-semibold text-amber-300 animate-pulse">
                                                ⚠️ 无止损裸奔且原策略已破位，建议立即平仓/补设止损
                                              </div>
                                            )}
                                          </div>
                                        ) : isTpAlert ? (
                                          <div className="space-y-0.5">
                                            <div className="text-[11px] font-semibold text-amber-300 whitespace-nowrap">
                                              🟡 {fpReport.headline}
                                            </div>
                                            <p className="text-[10px] text-amber-200/80 leading-snug">
                                              {fpReport.detail}
                                            </p>
                                          </div>
                                        ) : (
                                          <div className="space-y-0.5">
                                            <div className="text-[11px] font-medium text-[#0ECB81] whitespace-nowrap">
                                              🟢 {fpReport?.headline ?? '原策略仍适用'}
                                            </div>
                                            <p className="text-[10px] text-neutral-400 leading-snug">
                                              {fpReport?.detail ?? `独立监护 ${fpProv.boundTimeframe} K线中…`}
                                            </p>
                                          </div>
                                        )}
                                      </td>
                                      <td className="py-2.5 px-2.5 text-right text-neutral-200 align-top whitespace-nowrap">
                                        {(() => {
                                          const fpPrec = getSymbolMeta(fp.symbol).precision;
                                          return (
                                            <>
                                              <div>
                                                {fp.quantity} @ ${fmtPrice(fp.avgEntryPrice, fpPrec)}
                                              </div>
                                              <div className="text-[10px] text-amber-300/90">
                                                强平{' '}
                                                {fp.liquidationPrice
                                                  ? `$${fmtPrice(fp.liquidationPrice, fpPrec)}`
                                                  : '—'}
                                              </div>
                                            </>
                                          );
                                        })()}
                                      </td>
                                      <td className="py-2.5 px-2.5 text-right align-top whitespace-nowrap">
                                        <div className="text-[11px]">
                                          <span className="text-rose-300">
                                            SL {fpProv?.plannedStopLoss ? fpProv.plannedStopLoss.toFixed(2) : '—'}
                                          </span>
                                          <span className="text-neutral-600 mx-1">/</span>
                                          <span className="text-[#0ECB81]">
                                            TP {fpProv?.plannedTp1 ? fpProv.plannedTp1.toFixed(2) : '—'}
                                          </span>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const absQty = Math.abs(fp.quantity);
                                            const derivedMark =
                                              tickerPriceMap[fp.symbol] ||
                                              (fp.marketValue && absQty > 0 ? fp.marketValue / absQty : 0) ||
                                              (absQty > 0
                                                ? fp.avgEntryPrice +
                                                  ((fp.unrealizedPnl ?? 0) / absQty) *
                                                    (fpSide === 'SHORT' ? -1 : 1)
                                                : fp.avgEntryPrice);
                                            handleOpenProtectPositionModal({
                                              venueId: liveAccountSnapshot.venueId,
                                              symbol: fp.symbol,
                                              side: fpSide,
                                              quantity: absQty,
                                              leverage: fp.leverage,
                                              entryPrice: fp.avgEntryPrice,
                                              markPrice: derivedMark,
                                              suggestedStopLoss: fpProv?.plannedStopLoss,
                                              suggestedTakeProfit: fpProv?.plannedTp1,
                                              provenanceId: fpProv?.id,
                                            });
                                          }}
                                          className={`mt-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold whitespace-nowrap cursor-pointer ${
                                            !fpProtect.hasStopLoss
                                              ? 'bg-amber-500/20 border border-amber-500/45 text-amber-300 hover:bg-amber-500/30'
                                              : 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/25'
                                          }`}
                                        >
                                          {!fpProtect.hasStopLoss ? '补挂止损' : '挂止盈/调止损'}
                                        </button>
                                      </td>
                                      <td
                                        className={`py-2.5 px-2.5 text-right font-medium align-top whitespace-nowrap ${
                                          (fp.unrealizedPnl ?? 0) >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                        }`}
                                      >
                                        {(fp.unrealizedPnl ?? 0) >= 0 ? '+' : ''}$
                                        {(fp.unrealizedPnl ?? 0).toFixed(2)}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-sans align-top whitespace-nowrap">
                                        <div className="inline-flex items-center gap-1.5">
                                          {fpProv ? (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                handleRestoreProvenanceView(fpProv, fp.avgEntryPrice)
                                              }
                                              className="px-2 py-1 text-[11px] rounded bg-sky-500/15 border border-sky-500/35 text-sky-300 hover:bg-sky-500/25 cursor-pointer"
                                              title="切回开仓周期与策略并在主图投影 SL/TP"
                                            >
                                              🎯 还原视图
                                            </button>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setBindModalTarget({
                                                  symbol: fp.symbol,
                                                  venueId: liveAccountSnapshot.venueId,
                                                  executionMode: 'LIVE',
                                                  marketType: 'FUTURES',
                                                  positionSide: fpSide,
                                                  entryPrice: fp.avgEntryPrice,
                                                  quantity: Math.abs(fp.quantity),
                                                  leverage: fp.leverage,
                                                })
                                              }
                                              className="px-2 py-1 text-[11px] rounded border border-neutral-600 text-neutral-300 hover:text-white hover:border-neutral-400 cursor-pointer"
                                            >
                                              绑定监护
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => handleSelectSymbolWithDefaultQty(fp.symbol)}
                                            className="px-2 py-1 text-[11px] rounded border border-amber-500/40 text-amber-300 hover:bg-amber-500/15 cursor-pointer"
                                          >
                                            看图 / 平仓
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                    {liveHoldingsPartition.spotAndStockPositions.length === 0 ? (
                      liveHoldingsPartition.futuresPositions.length === 0 && (
                        <div className="py-10 px-5 text-center space-y-2">
                          <div className="text-sm text-neutral-400">
                            当前实盘暂无现货、股票或合约持仓。
                          </div>
                          {(liveHoldingsPartition.earnBalances.length > 0 ||
                            liveHoldingsPartition.cashBalances.length > 0) && (
                            <p className="text-xs text-neutral-500">
                              活期理财（{liveHoldingsPartition.earnBalances.length} 项）与稳定币现金已归类至「账户资产」，不计入交易持仓。
                            </p>
                          )}
                        </div>
                      )
                    ) : (
                      <div className="overflow-x-auto">
                      <table className="w-full min-w-[780px] text-xs text-left">
                        <thead className="text-neutral-500 border-b border-[#181B23] bg-[#0B0D11]">
                          <tr>
                            <th className="py-2.5 px-3 font-medium whitespace-nowrap">现货 / 股票持仓</th>
                            <th className="py-2.5 px-2.5 font-medium whitespace-nowrap">开仓策略与监护</th>
                            <th className="py-2.5 px-2.5 font-medium text-right whitespace-nowrap">持有数量</th>
                            <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">持仓成本价 (USD)</th>
                            <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">最新市价 (USD)</th>
                            <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">实时估值 (USD)</th>
                            <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">浮动盈亏</th>
                            <th className="py-2.5 px-4 font-medium text-right whitespace-nowrap">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#161922] font-mono tabular-nums">
                          {liveHoldingsPartition.spotAndStockPositions.map((bal: VenueBalanceItem) => {
                            const upper = bal.asset.toUpperCase();
                            const isEarn = false;
                            const underlying = upper;
                            const isStable = false;
                            const spotSym = `${underlying}/USDT` as SymbolId;
                            const spotKey = `pos-live-spot-${underlying}`;
                            const spotProv = matchProvenanceForPosition(provenanceRecords, {
                              symbol: spotSym,
                              side: 'LONG',
                              marketType: 'SPOT',
                              executionMode: 'LIVE',
                            });
                            const spotReport = healthReports[spotKey];
                            const totalQty = bal.free + bal.locked;
                            const unitPx = bal.unitPriceUsd ?? 0;
                            const usdVal = bal.usdValue ?? 0;
                            const manualPx = manualCostOverrides[underlying] ?? null;
                            const effectiveCost = isStable ? 1 : (manualPx ?? bal.avgCostUsd ?? null);
                            const costPnlUsd =
                              !isStable && effectiveCost && effectiveCost > 0 && unitPx > 0 && totalQty > 0
                                ? (unitPx - effectiveCost) * totalQty
                                : null;
                            const costPnlPct =
                              !isStable && effectiveCost && effectiveCost > 0 && unitPx > 0
                                ? ((unitPx - effectiveCost) / effectiveCost) * 100
                                : null;
                            const isEditingThis = editingCostKey === underlying;

                            const openLiveChart = (openFillsTab = false) => {
                              const sym = spotSym;
                              if (catalogSymbols.some((s) => s.symbol === sym)) {
                                handleSelectSymbolWithDefaultQty(sym);
                              } else {
                                const inferred = inferSymbolMeta(sym);
                                handlePickRemoteHit({
                                  symbol: sym,
                                  name: `${underlying} / USDT`,
                                  assetClass: inferred.assetClass,
                                  currency: 'USDT',
                                  defaultVenue: liveAccountSnapshot.venueId,
                                  exchangeLabel: `${liveAccountSnapshot.venueId.toUpperCase()} 实盘`,
                                  lotSize: inferred.lotSize,
                                  precision: unitPx > 0 && unitPx < 0.01 ? 6 : inferred.precision,
                                  qtyPrecision: inferred.qtyPrecision,
                                  contractMultiplier: inferred.contractMultiplier,
                                  settlementRule: inferred.settlementRule,
                                  tradingHours: inferred.tradingHours,
                                  binancePair: `${underlying}USDT`,
                                  livePrice: unitPx > 0 ? unitPx : undefined,
                                  provider: 'binance',
                                });
                              }
                              if (openFillsTab) {
                                setBlotterTab('fills');
                              }
                            };
                            return (
                              <tr
                                key={bal.asset}
                                className={
                                  spotReport?.status === 'THESIS_BROKEN'
                                    ? 'bg-rose-500/[0.05] hover:bg-rose-500/[0.09]'
                                    : 'hover:bg-[#13161E]'
                                }
                              >
                                <td className="py-3 px-4 font-sans align-top">
                                  <span className="font-mono font-semibold text-white">
                                    {bal.asset}
                                  </span>
                                  <span
                                    className={`ml-2 text-[11px] ${
                                      isEarn ? 'text-amber-300' : 'text-neutral-500'
                                    }`}
                                  >
                                    {isEarn ? `${underlying} · 活期理财` : isStable ? '现货稳定币' : '现货持仓'}
                                  </span>
                                  {bal.locked > 0 && (
                                    <span className="ml-2 text-[10px] font-mono text-neutral-500">
                                      (冻结 {bal.locked < 0.0001 ? bal.locked.toFixed(6) : bal.locked.toFixed(4)})
                                    </span>
                                  )}
                                </td>
                                <td className="py-3 px-3 font-sans align-top max-w-[210px]">
                                  {spotProv ? (
                                    <div className="space-y-0.5">
                                      <div className="inline-flex items-center gap-1 text-[11px]">
                                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">
                                          {spotProv.boundTimeframe}
                                        </span>
                                        <span className="text-neutral-200 font-medium">
                                          {SHORT_STRATEGY_LABELS[spotProv.strategyMode]}
                                        </span>
                                        <span
                                          className={
                                            spotReport?.status === 'THESIS_BROKEN'
                                              ? 'text-rose-400 font-semibold'
                                              : spotReport?.status === 'TAKE_PROFIT_ALERT'
                                                ? 'text-amber-300 font-semibold'
                                                : 'text-[#0ECB81]'
                                          }
                                        >
                                          {spotReport?.status === 'THESIS_BROKEN'
                                            ? '🔴 失效'
                                            : spotReport?.status === 'TAKE_PROFIT_ALERT'
                                              ? '🟡 锁利'
                                              : '🟢 有效'}
                                        </span>
                                      </div>
                                      <p className="text-[10px] text-neutral-400 line-clamp-1">
                                        {spotReport?.detail ?? spotProv.entryReasonSummary}
                                      </p>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setBindModalTarget({
                                          symbol: spotSym,
                                          venueId: liveAccountSnapshot.venueId,
                                          executionMode: 'LIVE',
                                          marketType: 'SPOT',
                                          positionSide: 'LONG',
                                          entryPrice: effectiveCost ?? unitPx,
                                          quantity: totalQty,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-sky-300"
                                    >
                                      <Link2 className="h-3 w-3" />
                                      <span>⚪ 手动单 · 绑定监护</span>
                                    </button>
                                  )}
                                </td>
                                <td className="py-3 px-3 text-right text-neutral-200">
                                  {totalQty >= 100
                                    ? totalQty.toLocaleString('en-US', { maximumFractionDigits: 4 })
                                    : totalQty > 0 && totalQty < 0.0001
                                      ? totalQty.toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
                                      : totalQty.toFixed(totalQty < 0.01 ? 6 : 4)}
                                </td>
                                <td className="py-3 px-3 text-right">
                                  {isStable ? (
                                    <span className="text-neutral-500">$1.00</span>
                                  ) : isEditingThis ? (
                                    <div className="inline-flex items-center justify-end gap-1">
                                      <input
                                        type="number"
                                        step="any"
                                        min="0"
                                        value={editingCostInput}
                                        onChange={(e) => setEditingCostInput(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            commitEditCost(underlying);
                                          } else if (e.key === 'Escape') {
                                            setEditingCostKey(null);
                                          }
                                        }}
                                        placeholder="成本价"
                                        aria-label={`输入 ${underlying} 成本价`}
                                        autoFocus
                                        className="w-24 px-1.5 py-0.5 rounded bg-[#090A0D] border border-amber-500/60 text-xs text-white text-right focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => commitEditCost(underlying)}
                                        aria-label={`保存 ${underlying} 成本价`}
                                        className="p-1 rounded bg-emerald-500/20 text-[#0ECB81] hover:bg-emerald-500/30"
                                      >
                                        <Check className="h-3 w-3" />
                                      </button>
                                      {manualPx !== null && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            onSetManualCost(underlying, null);
                                            setEditingCostKey(null);
                                          }}
                                          aria-label={`清除 ${underlying} 手动成本价`}
                                          title="清除手动校准，恢复交易所成交均价"
                                          className="p-1 rounded bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => setEditingCostKey(null)}
                                        aria-label="取消编辑成本价"
                                        className="p-1 rounded text-neutral-400 hover:text-white"
                                      >
                                        <X className="h-3 w-3" />
                                      </button>
                                    </div>
                                  ) : effectiveCost && effectiveCost > 0 ? (
                                    <div className="inline-flex flex-col items-end">
                                      <div className="inline-flex items-center justify-end gap-1.5">
                                        <span className={manualPx ? 'text-amber-300' : 'text-neutral-200'}>
                                          $
                                          {effectiveCost < 0.01
                                            ? effectiveCost.toFixed(6)
                                            : effectiveCost.toLocaleString('en-US', {
                                                minimumFractionDigits: 2,
                                                maximumFractionDigits: 4,
                                              })}
                                        </span>
                                        {manualPx && (
                                          <span className="font-sans text-[10px] text-amber-400/90">
                                            已校准
                                          </span>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => startEditCost(underlying, effectiveCost)}
                                          aria-label={`校准 ${underlying} 成本价`}
                                          title="修改或校准成本均价（与币安 App 保持一致）"
                                          className="p-0.5 text-neutral-500 hover:text-amber-300 transition-colors"
                                        >
                                          <Pencil className="h-3 w-3" />
                                        </button>
                                      </div>
                                      {!manualPx && bal.hasUntrackedQtyGap && bal.tradeCoveredQty !== undefined && bal.tradeCoveredQty !== null && (
                                        <button
                                          type="button"
                                          onClick={() => startEditCost(underlying, effectiveCost)}
                                          title={`币安现货撮合成交仅覆盖 ${Number(bal.tradeCoveredQty.toFixed(4))} / ${Number(totalQty.toFixed(4))}，差额可能来自闪兑/划转/理财，点击手动校准实际持仓成本价`}
                                          className="font-sans text-[10px] text-amber-400/90 hover:text-amber-300 underline decoration-dotted mt-0.5"
                                        >
                                          仅含撮合 {Number(bal.tradeCoveredQty.toFixed(2))}/{Number(totalQty.toFixed(2))} · 点校准
                                        </button>
                                      )}
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => startEditCost(underlying, unitPx > 0 ? unitPx : null)}
                                      aria-label={`校准 ${underlying} 成本价`}
                                      className="font-sans inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-300 hover:bg-amber-500/20 transition-colors"
                                    >
                                      <Pencil className="h-2.5 w-2.5" />
                                      <span>校准成本价</span>
                                    </button>
                                  )}
                                </td>
                                <td className="py-3 px-3 text-right text-neutral-300">
                                  {unitPx > 0
                                    ? `$${unitPx < 0.01 ? unitPx.toFixed(6) : unitPx.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
                                    : '—'}
                                </td>
                                <td className="py-3 px-3 text-right font-semibold text-white">
                                  {usdVal > 0 || isStable
                                    ? usdVal > 0 && usdVal < 0.01
                                      ? '< $0.01'
                                      : `$${usdVal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                    : '—'}
                                </td>
                                <td className="py-3 px-3 text-right font-medium">
                                  {costPnlUsd !== null && costPnlPct !== null ? (
                                    <span
                                      className={
                                        costPnlUsd >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                      }
                                    >
                                      {costPnlUsd >= 0 ? '+' : ''}${costPnlUsd.toFixed(2)} (
                                      {costPnlPct >= 0 ? '+' : ''}
                                      {costPnlPct.toFixed(2)}%)
                                    </span>
                                  ) : (
                                    <span className="text-neutral-500">—</span>
                                  )}
                                </td>
                                <td className="py-3 px-4 text-right font-sans whitespace-nowrap">
                                  {!isStable ? (
                                    <div className="inline-flex items-center gap-1.5">
                                      {spotProv && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleRestoreProvenanceView(spotProv, effectiveCost ?? unitPx)
                                          }
                                          className="px-2 py-1 text-[11px] font-medium rounded bg-sky-500/15 border border-sky-500/35 text-sky-300 hover:bg-sky-500/25 transition-colors"
                                          title="切回开仓周期与策略并在图上投影 SL/TP"
                                        >
                                          🎯 还原视图
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => openLiveChart(false)}
                                        aria-label={`查看 ${underlying} 行情图表`}
                                        className="px-2 py-1 text-[11px] font-medium rounded border border-sky-500/40 text-sky-300 hover:bg-sky-500/15 transition-colors"
                                      >
                                        看图
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => openLiveChart(true)}
                                        aria-label={`查看 ${underlying} 历史加减仓记录`}
                                        className="px-2 py-1 text-[11px] font-medium rounded border border-amber-500/40 text-amber-300 hover:bg-amber-500/15 transition-colors"
                                      >
                                        加减仓{bal.tradeCount ? `(${bal.tradeCount})` : ''}
                                      </button>
                                    </div>
                                  ) : (
                                    <span className="text-[11px] text-neutral-500">计价资产</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      {(liveHoldingsPartition.earnBalances.length > 0 ||
                        liveHoldingsPartition.cashBalances.length > 0 ||
                        liveHoldingsPartition.dustSpotBalances.length > 0) && (
                        <div
                          data-testid="live-positions-excluded-note"
                          className="px-5 py-2.5 bg-[#0A0C12] border-t border-[#181B23] flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-400"
                        >
                          <span>
                            已自动过滤非交易持仓：
                            {liveHoldingsPartition.earnBalances.length > 0 && (
                              <span className="text-amber-300/90 ml-1">
                                活期理财 {liveHoldingsPartition.earnBalances.length} 项（$
                                {liveHoldingsPartition.earnTotalUsd.toLocaleString('en-US', {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                                ）
                              </span>
                            )}
                            {liveHoldingsPartition.cashBalances.length > 0 && (
                              <span className="text-neutral-300 ml-1.5">
                                · 稳定币现金 {liveHoldingsPartition.cashBalances.length} 项
                              </span>
                            )}
                            {liveHoldingsPartition.dustSpotBalances.length > 0 && (
                              <span className="text-neutral-500 ml-1.5">
                                · 小额灰尘(&lt;$1) {liveHoldingsPartition.dustSpotBalances.length} 项
                              </span>
                            )}
                            <span className="text-neutral-500 ml-1.5">
                              （均不计入交易持仓，统一归入「账户资产」）
                            </span>
                          </span>
                          {onOpenAccount && (
                            <button
                              type="button"
                              onClick={() => onOpenAccount('MAIN_UMFUTURE')}
                              className="text-sky-400 hover:text-sky-300 font-medium transition-colors"
                            >
                              前往账户资产查看 →
                            </button>
                          )}
                        </div>
                      )}
                      </div>
                    )}
                  </>
                ) : isLiveWorkspace && syncingLiveAccount ? (
                  <div className="py-12 px-6 text-center space-y-2.5">
                    <div className="inline-flex items-center gap-2 text-sm font-medium text-[var(--qd-text)]">
                      <RefreshCw className="h-4 w-4 animate-spin text-sky-400" />
                      <span>正在同步实盘账户与持仓…</span>
                    </div>
                    <p className="text-xs text-[var(--qd-text-muted)] max-w-md mx-auto leading-relaxed">
                      正在拉取交易所实时现货余额、统一账户/合约持仓与活跃保护单，请稍候。
                    </p>
                  </div>
                ) : isLiveWorkspace ? (
                  <div className="py-12 px-6 text-center space-y-3">
                    <div className="text-sm font-medium text-[var(--qd-text)]">
                      尚未连接实盘交易账户
                    </div>
                    <p className="text-xs text-[var(--qd-text-muted)] max-w-md mx-auto leading-relaxed">
                      实时盯盘仅展示真实交易所持仓，避免与模拟盘混淆。请先在「接入网关」配置 API 密钥，或前往「策略与回测 → 模拟盘演练」零风险测试策略。
                    </p>
                    <div className="flex items-center justify-center gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={onOpenGateway}
                        className="px-3.5 py-1.5 rounded-xl bg-[var(--qd-accent)] text-white text-xs font-medium hover:opacity-92 transition-opacity cursor-pointer"
                      >
                        前往接入网关配置 API
                      </button>
                      {onOpenPaperSandbox && (
                        <button
                          type="button"
                          onClick={onOpenPaperSandbox}
                          className="px-3.5 py-1.5 rounded-xl border border-[var(--qd-border-strong)] bg-[var(--qd-surface)] text-xs font-medium text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer"
                        >
                          进入模拟盘演练 →
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    {positions.length === 0 ? (
                      <div className="py-12 text-center text-sm text-[var(--qd-text-muted)]">
                        当前无模拟持仓头寸，可在右侧模拟委托面板下单演练，与实盘完全隔离。
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                      <table className="w-full min-w-[820px] text-xs text-left">
                        <thead className="text-neutral-500 border-b border-[#181B23] bg-[#0B0D11]">
                          <tr>
                            <th className="py-2.5 px-3 font-medium whitespace-nowrap">标的 / 方向</th>
                            <th className="py-2.5 px-2.5 font-medium whitespace-nowrap">开仓策略与周期</th>
                            <th className="py-2.5 px-2.5 font-medium whitespace-nowrap">策略健康度</th>
                            <th className="py-2.5 px-2.5 font-medium text-right whitespace-nowrap">持仓量</th>
                            <th className="py-2.5 px-2.5 font-medium text-right whitespace-nowrap">成本均价</th>
                            <th className="py-2.5 px-2.5 font-medium text-right whitespace-nowrap">最新市价</th>
                            <th className="py-2.5 px-2.5 font-medium text-right whitespace-nowrap">原定 SL / TP</th>
                            <th className="py-2.5 px-2.5 font-medium text-right whitespace-nowrap">未实现盈亏</th>
                            <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#161922] font-mono tabular-nums">
                          {positions.map((pos) => {
                            const posMeta = getSymbolMeta(pos.symbol);
                            const costKey = normalizeKey(pos.symbol);
                            const manualPx = manualCostOverrides[costKey] ?? null;
                            const effectiveEntry = manualPx ?? pos.avgEntryPrice;
                            const markPrice = tickers[pos.symbol]?.price ?? effectiveEntry;
                            const isShortPos = pos.side === 'SHORT';
                            const isFuturesPos = pos.marketType === 'FUTURES' || isShortPos;
                            const lev = Math.max(1, pos.leverage ?? 1);
                            const pnl = isShortPos
                              ? (effectiveEntry - markPrice) * pos.quantity
                              : (markPrice - effectiveEntry) * pos.quantity;
                            const pnlPct =
                              effectiveEntry > 0
                                ? ((isShortPos
                                    ? effectiveEntry - markPrice
                                    : markPrice - effectiveEntry) /
                                    effectiveEntry) *
                                  100 *
                                  (isFuturesPos ? lev : 1)
                                : 0;
                            const isEditingThis = editingCostKey === costKey;
                            const posFillCount = workspaceOrders.filter(
                              (o) => doesPositionMatchSymbol(o.symbol, pos.symbol) && o.status === 'FILLED'
                            ).length;
                            const paperKey = `pos-paper-${pos.symbol}-${pos.side}`;
                            const posProv = matchProvenanceForPosition(provenanceRecords, {
                              symbol: pos.symbol,
                              side: pos.side,
                              marketType: pos.marketType ?? 'SPOT',
                              executionMode: 'PAPER',
                            });
                            const posReport = healthReports[paperKey];
                            const isBroken = posReport?.status === 'THESIS_BROKEN';
                            const isTpAlert = posReport?.status === 'TAKE_PROFIT_ALERT';
                            return (
                              <tr
                                key={`${pos.symbol}-${pos.side}`}
                                data-testid={`paper-position-row-${pos.symbol}-${pos.side}`}
                                className={isBroken ? 'bg-rose-500/[0.06]' : 'hover:bg-[#13161E]'}
                              >
                                <td className="py-3 px-4 font-sans align-top">
                                  <div className="inline-flex items-center gap-1.5 flex-wrap">
                                    <button
                                      type="button"
                                      onClick={() => handleSelectSymbolWithDefaultQty(pos.symbol)}
                                      className="font-mono font-semibold text-white hover:text-sky-300 transition-colors"
                                    >
                                      {pos.symbol}
                                    </button>
                                    {isFuturesPos ? (
                                      <span
                                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                          isShortPos
                                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/35'
                                            : 'bg-emerald-500/20 text-[#0ECB81] border border-emerald-500/35'
                                        }`}
                                      >
                                        {isShortPos ? '做空' : '做多'} {lev}x
                                      </span>
                                    ) : (
                                      <span className="text-neutral-500 text-[11px]">
                                        {pos.exchange.toUpperCase()} · {posMeta.settlementRule}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-3 px-3 font-sans align-top">
                                  {posProv ? (
                                    <div className="space-y-0.5">
                                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-100">
                                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">
                                          {posProv.boundTimeframe}
                                        </span>
                                        <span>{SHORT_STRATEGY_LABELS[posProv.strategyMode]}</span>
                                      </span>
                                      <p
                                        className="text-[10px] text-neutral-400 line-clamp-1 max-w-[170px]"
                                        title={posProv.entryReasonSummary}
                                      >
                                        {posProv.entryReasonSummary}
                                      </p>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setBindModalTarget({
                                          symbol: pos.symbol,
                                          venueId: pos.exchange,
                                          executionMode: 'PAPER',
                                          marketType: pos.marketType ?? 'SPOT',
                                          positionSide: pos.side,
                                          entryPrice: effectiveEntry,
                                          quantity: pos.quantity,
                                          leverage: pos.leverage,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-sky-300"
                                    >
                                      <Link2 className="h-3 w-3" />
                                      <span>⚪ 绑定策略</span>
                                    </button>
                                  )}
                                </td>
                                <td className="py-3 px-3 font-sans align-top max-w-[220px]">
                                  {!posProv ? (
                                    <span className="text-[11px] text-neutral-500">未绑定监护</span>
                                  ) : isBroken ? (
                                    <div className="space-y-0.5">
                                      <div className="text-[11px] font-semibold text-rose-400">
                                        🔴 {posReport.headline}
                                      </div>
                                      <p className="text-[10px] text-rose-300/90 leading-snug">
                                        {posReport.detail}
                                      </p>
                                      {posReport.nakedRiskWarning && (
                                        <div className="text-[10px] font-semibold text-amber-300">
                                          ⚠️ 无止损裸奔且原策略已破位
                                        </div>
                                      )}
                                    </div>
                                  ) : isTpAlert ? (
                                    <div className="space-y-0.5">
                                      <div className="text-[11px] font-semibold text-amber-300">
                                        🟡 {posReport.headline}
                                      </div>
                                      <p className="text-[10px] text-amber-200/80 leading-snug">
                                        {posReport.detail}
                                      </p>
                                    </div>
                                  ) : (
                                    <div className="space-y-0.5">
                                      <div className="text-[11px] font-medium text-[#0ECB81]">
                                        🟢 {posReport?.headline ?? '原策略仍适用'}
                                      </div>
                                      <p className="text-[10px] text-neutral-400 leading-snug">
                                        {posReport?.detail ?? `独立监护 ${posProv.boundTimeframe} K线`}
                                      </p>
                                    </div>
                                  )}
                                </td>
                                <td className="py-3 px-3 text-right text-neutral-200">
                                  {posMeta.lotSize >= 1
                                    ? pos.quantity.toFixed(0)
                                    : pos.quantity.toFixed(Math.max(posMeta.qtyPrecision, 2))}
                                </td>
                                <td className="py-3 px-3 text-right">
                                  {isEditingThis ? (
                                    <div className="inline-flex items-center justify-end gap-1">
                                      <input
                                        type="number"
                                        step="any"
                                        min="0"
                                        value={editingCostInput}
                                        onChange={(e) => setEditingCostInput(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            commitEditCost(pos.symbol);
                                          } else if (e.key === 'Escape') {
                                            setEditingCostKey(null);
                                          }
                                        }}
                                        placeholder="成本价"
                                        aria-label={`输入 ${pos.symbol} 成本价`}
                                        autoFocus
                                        className="w-24 px-1.5 py-0.5 rounded bg-[#090A0D] border border-amber-500/60 text-xs text-white text-right focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => commitEditCost(pos.symbol)}
                                        aria-label={`保存 ${pos.symbol} 成本价`}
                                        className="p-1 rounded bg-emerald-500/20 text-[#0ECB81] hover:bg-emerald-500/30"
                                      >
                                        <Check className="h-3 w-3" />
                                      </button>
                                      {manualPx !== null && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            onSetManualCost(pos.symbol, null);
                                            setEditingCostKey(null);
                                          }}
                                          aria-label={`恢复 ${pos.symbol} 默认成本价`}
                                          title="恢复系统计算均价"
                                          className="p-1 rounded bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => setEditingCostKey(null)}
                                        aria-label="取消编辑成本价"
                                        className="p-1 rounded text-neutral-400 hover:text-white"
                                      >
                                        <X className="h-3 w-3" />
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="inline-flex items-center justify-end gap-1.5">
                                      <span className={manualPx ? 'text-amber-300' : 'text-neutral-200'}>
                                        {fmtPrice(effectiveEntry, posMeta.precision)}
                                      </span>
                                      {manualPx && (
                                        <span className="font-sans text-[10px] text-amber-400/90">
                                          已校准
                                        </span>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => startEditCost(pos.symbol, effectiveEntry)}
                                        aria-label={`校准 ${pos.symbol} 成本价`}
                                        title="校准持仓成本价并联动 K 线成本均线"
                                        className="p-0.5 text-neutral-500 hover:text-amber-300 transition-colors"
                                      >
                                        <Pencil className="h-3 w-3" />
                                      </button>
                                    </div>
                                  )}
                                </td>
                                <td className="py-3 px-3 text-right text-white">
                                  {fmtPrice(markPrice, posMeta.precision)}
                                </td>
                                <td className="py-3 px-3 text-right">
                                  {editingTpSlKey === `${pos.symbol}:${pos.side}` ? (
                                    <div className="inline-flex items-center justify-end gap-1">
                                      <input
                                        type="number"
                                        step="any"
                                        min="0"
                                        value={editingSlInput}
                                        onChange={(e) => setEditingSlInput(e.target.value)}
                                        placeholder="止损 SL"
                                        aria-label={`编辑 ${pos.symbol} 止损价`}
                                        className="w-20 px-1.5 py-0.5 rounded bg-[#090A0D] border border-rose-500/60 text-[11px] text-rose-200 text-right focus:outline-none"
                                      />
                                      <span className="text-neutral-600">/</span>
                                      <input
                                        type="number"
                                        step="any"
                                        min="0"
                                        value={editingTpInput}
                                        onChange={(e) => setEditingTpInput(e.target.value)}
                                        placeholder="止盈 TP"
                                        aria-label={`编辑 ${pos.symbol} 止盈价`}
                                        className="w-20 px-1.5 py-0.5 rounded bg-[#090A0D] border border-emerald-500/60 text-[11px] text-emerald-200 text-right focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => commitEditPositionTpSl(pos)}
                                        aria-label={`保存 ${pos.symbol} 止盈止损`}
                                        className="p-1 rounded bg-emerald-500/20 text-[#0ECB81] hover:bg-emerald-500/30"
                                      >
                                        <Check className="h-3 w-3" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingTpSlKey(null)}
                                        aria-label="取消编辑止盈止损"
                                        className="p-1 rounded text-neutral-400 hover:text-white"
                                      >
                                        <X className="h-3 w-3" />
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="inline-flex items-center justify-end gap-1.5">
                                      <span className="text-rose-300/90">
                                        {pos.stopLossPrice > 0
                                          ? fmtPrice(pos.stopLossPrice, posMeta.precision)
                                          : '—'}
                                      </span>
                                      <span className="text-neutral-600">/</span>
                                      <span className="text-[#0ECB81]">
                                        {pos.takeProfitPrice > 0
                                          ? fmtPrice(pos.takeProfitPrice, posMeta.precision)
                                          : '—'}
                                      </span>
                                      <button
                                        type="button"
                                        data-testid={`edit-tpsl-${pos.symbol}-${pos.side}`}
                                        onClick={() => startEditPositionTpSl(pos)}
                                        aria-label={`修改 ${pos.symbol} 止盈止损`}
                                        title="修改止盈止损并同步至 K 线图"
                                        className="p-0.5 text-neutral-500 hover:text-sky-300 transition-colors"
                                      >
                                        <Pencil className="h-3 w-3" />
                                      </button>
                                    </div>
                                  )}
                                </td>
                                <td
                                  className={`py-3 px-3 text-right font-medium ${
                                    pnl >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                  }`}
                                >
                                  {pnl >= 0 ? '+' : ''}
                                  {pnl.toFixed(2)} ({pnlPct >= 0 ? '+' : ''}
                                  {pnlPct.toFixed(2)}%)
                                </td>
                                <td className="py-3 px-4 text-right font-sans whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    {posProv ? (
                                      <button
                                        type="button"
                                        data-testid={`restore-view-${pos.symbol}-${pos.side}`}
                                        onClick={() =>
                                          handleRestoreProvenanceView(posProv, effectiveEntry)
                                        }
                                        className="px-2 py-1 text-[11px] font-medium rounded bg-sky-500/15 border border-sky-500/35 text-sky-300 hover:bg-sky-500/25 transition-colors"
                                        title="切回开仓周期与策略并在主图投影 SL/TP"
                                      >
                                        🎯 还原视图
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setBindModalTarget({
                                            symbol: pos.symbol,
                                            venueId: pos.exchange,
                                            executionMode: 'PAPER',
                                            marketType: pos.marketType ?? 'SPOT',
                                            positionSide: pos.side,
                                            entryPrice: effectiveEntry,
                                            quantity: pos.quantity,
                                            leverage: pos.leverage,
                                          })
                                        }
                                        className="px-2 py-1 text-[11px] font-medium rounded border border-neutral-600 text-neutral-300 hover:text-white"
                                      >
                                        绑定策略
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        handleSelectSymbolWithDefaultQty(pos.symbol);
                                        setBlotterTab('fills');
                                      }}
                                      aria-label={`查看 ${pos.symbol} 历史加减仓`}
                                      className="px-2 py-1 text-[11px] font-medium rounded border border-amber-500/40 text-amber-300 hover:bg-amber-500/15 transition-colors"
                                    >
                                      加减仓 ({posFillCount})
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onClosePosition(pos.symbol, pos.side)}
                                      className="px-2.5 py-1 text-[11px] font-medium rounded border border-rose-500/40 text-rose-300 hover:bg-rose-500/15 transition-colors"
                                    >
                                      {pos.side === 'SHORT'
                                        ? '市价平空'
                                        : pos.marketType === 'FUTURES'
                                          ? '市价平多'
                                          : '市价平仓'}
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {blotterTab === 'fills' && (
              <div className="flex flex-col" data-testid="position-fills-panel">
                <div className="px-5 py-2.5 bg-[#0C0E14] border-b border-[#181B23] flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                      <History className="h-3.5 w-3.5" />
                      <span>{activeSymbol} 历史加减仓与成本联动</span>
                    </span>
                    <span className="font-mono text-neutral-300">
                      {activeManualCost ? '校准成本价' : '移动成本均价'}{' '}
                      <strong className={activeManualCost ? 'text-amber-300' : 'text-white'}>
                        {activePositionSummary.costPrice
                          ? fmtPrice(activePositionSummary.costPrice)
                          : '未同步'}
                      </strong>
                    </span>
                    {activePositionSummary.breakevenCostPrice &&
                      activePositionSummary.breakevenCostPrice > 0 &&
                      !activeManualCost && (
                        <span
                          className="font-mono text-neutral-400"
                          title="将历史已实现波段盈亏摊入当前持仓后的保本价"
                        >
                          摊薄保本价{' '}
                          <strong className="text-neutral-200">
                            {fmtPrice(activePositionSummary.breakevenCostPrice)}
                          </strong>
                        </span>
                      )}
                    {activePositionSummary.unrealizedPnlUsd !== null &&
                      activePositionSummary.unrealizedPnlPct !== null && (
                        <span
                          className={`font-mono font-medium ${
                            activePositionSummary.unrealizedPnlUsd >= 0
                              ? 'text-[#0ECB81]'
                              : 'text-[#F6465D]'
                          }`}
                        >
                          浮盈亏 {activePositionSummary.unrealizedPnlUsd >= 0 ? '+' : ''}$
                          {activePositionSummary.unrealizedPnlUsd.toFixed(2)} (
                          {activePositionSummary.unrealizedPnlPct >= 0 ? '+' : ''}
                          {activePositionSummary.unrealizedPnlPct.toFixed(2)}%)
                        </span>
                      )}
                    <span className="text-[11px] text-neutral-400">
                      K线窗口已标注{' '}
                      <strong className="font-mono text-amber-300">
                        {anchoredPositionFills.filter((f) => f.inChartWindow).length}
                      </strong>{' '}
                      / {anchoredPositionFills.length} 笔
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        startEditCost(activeSymbol, activePositionSummary.costPrice ?? currentPrice)
                      }
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-200 hover:bg-amber-500/20 transition-colors"
                    >
                      <Pencil className="h-3 w-3" />
                      <span>校准成本价</span>
                    </button>
                    {showLiveAccount && (
                      <button
                        type="button"
                        onClick={onRefreshLiveTrades}
                        disabled={loadingLiveTrades}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#252A36] bg-[#12151E] text-[11px] text-neutral-200 hover:border-sky-500/50 transition-colors disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${loadingLiveTrades ? 'animate-spin text-sky-400' : ''}`}
                        />
                        <span>{loadingLiveTrades ? '拉取成交中...' : '同步实盘成交'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {activePositionSummary.hasUntrackedQtyGap &&
                  !activeManualCost &&
                  activePositionSummary.tradeCoveredQty !== null && (
                    <div
                      data-testid="cost-coverage-gap-banner"
                      className="px-5 py-2 bg-amber-500/10 border-b border-amber-500/25 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-200"
                    >
                      <span>
                        币安现货撮合记录仅覆盖{' '}
                        <strong className="font-mono text-white">
                          {Number(activePositionSummary.tradeCoveredQty.toFixed(4))}
                        </strong>{' '}
                        / 实际持仓{' '}
                        <strong className="font-mono text-white">
                          {Number(activePositionSummary.quantity.toFixed(4))}
                        </strong>{' '}
                        {activePositionSummary.baseAsset}（缺口可能来自闪兑/划转/历史转入），若与币安 App 持仓价不同，可一键校准并同步 K 线均线。
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          startEditCost(activeSymbol, activePositionSummary.costPrice ?? currentPrice)
                        }
                        className="px-2 py-0.5 rounded border border-amber-400/50 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30 font-medium shrink-0"
                      >
                        立即校准成本价
                      </button>
                    </div>
                  )}

                {editingCostKey === activeCostKey && (
                  <div className="px-5 py-2.5 bg-[#121621] border-b border-amber-500/30 flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-amber-200">
                      校准 {activeSymbol} 成本均价 ({meta.currency})：
                    </span>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={editingCostInput}
                      onChange={(e) => setEditingCostInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitEditCost(activeSymbol);
                        } else if (e.key === 'Escape') {
                          setEditingCostKey(null);
                        }
                      }}
                      aria-label={`校准 ${activeSymbol} 成本均价输入框`}
                      className="w-32 px-2 py-1 rounded bg-[#090A0D] border border-amber-500/60 font-mono text-xs text-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => commitEditCost(activeSymbol)}
                      className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-[#0ECB81] text-[11px] font-medium hover:bg-emerald-500/30"
                    >
                      保存并联动K线
                    </button>
                    {activeManualCost !== null && (
                      <button
                        type="button"
                        onClick={() => {
                          onSetManualCost(activeSymbol, null);
                          setEditingCostKey(null);
                        }}
                        className="px-2 py-1 rounded border border-rose-500/35 text-rose-300 text-[11px] hover:bg-rose-500/15"
                      >
                        恢复自动均价
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setEditingCostKey(null)}
                      className="px-2 py-1 text-neutral-400 hover:text-white text-[11px]"
                    >
                      取消
                    </button>
                  </div>
                )}

                {anchoredPositionFills.length === 0 ? (
                  <div className="py-10 px-6 text-center space-y-2">
                    <p className="text-xs text-neutral-400">
                      {loadingLiveTrades
                        ? `正在从实盘通道同步 ${activeSymbol} 历史成交记录...`
                        : activePositionSummary.historyMessage ||
                          `当前 ${activeSymbol} 暂无历史加仓/减仓成交记录。在右侧下单成交（或点击上方「同步实盘成交」/「校准成本价」）后，K线图将自动绘制成本均价线与加减仓箭头。`}
                    </p>
                  </div>
                ) : (
                  <table className="w-full text-xs text-left">
                    <thead className="text-neutral-500 border-b border-[#181B23] bg-[#0B0D11]">
                      <tr>
                        <th className="py-2.5 px-5 font-medium">成交时间</th>
                        <th className="py-2.5 px-3 font-medium">操作类型</th>
                        <th className="py-2.5 px-3 font-medium text-right">成交价</th>
                        <th className="py-2.5 px-3 font-medium text-right">成交数量</th>
                        <th className="py-2.5 px-3 font-medium text-right">成交后均价</th>
                        <th className="py-2.5 px-3 font-medium text-right">已实现盈亏</th>
                        <th className="py-2.5 px-3 font-medium">来源</th>
                        <th className="py-2.5 px-5 font-medium text-right">K线联动</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#161922] font-mono tabular-nums">
                      {[...anchoredPositionFills].reverse().map((fill) => {
                        const actMeta = POSITION_ACTION_META[fill.action];
                        return (
                          <tr
                            key={fill.id}
                            data-testid="position-fill-row"
                            className="hover:bg-[#13161E]"
                          >
                            <td className="py-2.5 px-5 text-neutral-400">
                              {new Date(fill.timestamp * 1000).toLocaleString('zh-CN', {
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                                hour12: false,
                              })}
                            </td>
                            <td className="py-2.5 px-3 font-sans">
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[11px] font-medium ${
                                  fill.side === 'BUY'
                                    ? 'border-emerald-500/35 bg-emerald-500/12 text-[#0ECB81]'
                                    : fill.action === 'CLOSE'
                                      ? 'border-rose-500/35 bg-rose-500/12 text-[#F6465D]'
                                      : 'border-amber-500/35 bg-amber-500/12 text-amber-300'
                                }`}
                              >
                                {actMeta.label}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right text-white">
                              {fmtPrice(fill.price)}
                            </td>
                            <td className="py-2.5 px-3 text-right text-neutral-200">
                              {Number(fill.quantity.toFixed(Math.max(meta.qtyPrecision, 4)))}
                            </td>
                            <td className="py-2.5 px-3 text-right text-amber-200">
                              {fill.avgCostAfter ? fmtPrice(fill.avgCostAfter) : '已清仓'}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {fill.side === 'SELL' && fill.realizedPnlUsd !== undefined ? (
                                <span
                                  className={
                                    fill.realizedPnlUsd >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                  }
                                >
                                  {fill.realizedPnlUsd >= 0 ? '+' : ''}
                                  {fill.realizedPnlUsd.toFixed(2)}
                                </span>
                              ) : (
                                <span className="text-neutral-600">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-sans text-[11px] text-neutral-400">
                              {fill.source === 'LIVE_EXCHANGE'
                                ? `${fill.venueId.toUpperCase()} 实盘`
                                : '模拟撮合'}
                            </td>
                            <td className="py-2.5 px-5 text-right font-sans">
                              {fill.inChartWindow && fill.anchoredCandleTime ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!activeIndicators.includes('position_trades')) {
                                      onToggleIndicator('position_trades');
                                    }
                                    setInspectedCandleTime(fill.anchoredCandleTime);
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-sky-500/40 bg-sky-500/10 text-[11px] text-sky-300 hover:bg-sky-500/20 transition-colors"
                                >
                                  <Crosshair className="h-3 w-3" />
                                  <span>定位K线</span>
                                </button>
                              ) : (
                                <span className="text-[11px] text-neutral-500">
                                  切大周期可见(4h/1d)
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {blotterTab === 'orders' && (
              <div className="p-4" data-testid="order-blotter-center">
                <OrderBlotterCenter
                  executionMode={effectiveExecutionMode}
                  activeVenueId={effectiveVenueId}
                  workspaceOrders={workspaceOrders}
                  liveOpenOrders={
                    isLiveWorkspace && showLiveAccount ? liveAccountSnapshot?.openOrders ?? [] : []
                  }
                  provenanceRecords={provenanceRecords}
                  healthReports={healthReports}
                  priceMap={verifiedTriggerPriceMap}
                  priceSourceMap={tickerSourceMap}
                  futuresMarkPriceMap={futuresMarkPriceMap}
                  cancelingOrderId={cancelingId}
                  onCancelLiveOrder={handleCancelLiveOpenOrder}
                  onCancelPaperOrder={handleCancelOrderById}
                  onRestoreView={handleRestoreProvenanceView}
                  onOpenBindModal={(target) => setBindModalTarget(target)}
                  onSelectSymbol={handleSelectSymbolWithDefaultQty}
                  orderPlans={orderPlans}
                  onInspectPlan={(plan) => setInspectedPlan(plan)}
                  localReviewDataset={localReviewDataset}
                  postHocByRoundId={batch1ReviewState.postHocByRoundId}
                  onSavePostHocAnnotation={handleSavePostHocAnnotation}
                />
              </div>
            )}

            {blotterTab === 'signals' && (
              <div className="divide-y divide-[#161922]">
                {riskEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="px-5 py-2.5 flex items-start justify-between gap-4 text-xs hover:bg-[#13161E]"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span
                          className={
                            ev.severity === 'BLOCK'
                              ? 'text-[#F6465D] font-semibold'
                              : ev.severity === 'WARN'
                                ? 'text-amber-400 font-semibold'
                                : 'text-[#0ECB81] font-medium'
                          }
                        >
                          {ev.severity === 'BLOCK'
                            ? '风控拦截'
                            : ev.severity === 'WARN'
                              ? '预警事件'
                              : '校验放行'}
                        </span>
                        <span className="text-neutral-600">·</span>
                        <span className="font-mono text-neutral-300">{ev.symbol}</span>
                        <span className="text-neutral-600">·</span>
                        <span className="font-mono text-neutral-500">{ev.rule}</span>
                      </div>
                      <p className="text-neutral-300">{ev.detail}</p>
                    </div>
                    <span className="font-mono text-neutral-500 shrink-0 tabular-nums">
                      {new Date(ev.timestamp * 1000).toLocaleTimeString('zh-CN', {
                        hour12: false,
                      })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      );

      /* Unified Right-Side Workspace Dock: 委托下单 | 订单本 | 盯盘 & 🔔 (Collapsible & Resizable) */
      const rightDockAside = (
      <aside
        data-testid="right-dock-pane"
        className={`qd-panel xl:rounded-2xl overflow-hidden flex-col min-h-0 min-w-0 xl:h-full xl:w-full border-x-0 border-b-0 xl:border ${
          mobileSection === 'order' || mobileSection === 'orderbook' || mobileSection === 'radar'
            ? 'flex'
            : 'hidden xl:flex'
        }`}
      >
        {sidebarLayout.rightCollapsed && isXlViewport && !(immersiveMode && immersiveRightPanel !== null) ? (
          <motion.div
            key="right-rail-collapsed"
            data-testid="right-sidebar-rail"
            initial={{ opacity: 0, x: 6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
            className="flex xl:flex-col items-center justify-between gap-2 px-2 py-2 xl:py-3 h-full bg-[var(--qd-surface-alt)]"
          >
            <div className="flex xl:flex-col items-center gap-2">
              <motion.button
                type="button"
                data-testid="expand-right-sidebar-btn"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.94 }}
                transition={SPRING_TACTILE}
                onClick={() => handleToggleSidebar('right')}
                aria-label="展开右侧工作栏"
                title="展开右侧工作栏 (Alt+])"
                className="qd-rail-btn h-8 w-8 cursor-pointer"
              >
                <PanelRightOpen className="h-4 w-4 text-[var(--qd-accent-text)]" />
              </motion.button>

              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.94 }}
                transition={SPRING_TACTILE}
                onClick={() => openRightDockTab('order')}
                aria-label="展开委托下单面板"
                title="委托下单"
                className={`qd-rail-btn h-8 w-8 cursor-pointer ${
                  rightDockTab === 'order' ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]' : ''
                }`}
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
              </motion.button>

              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.94 }}
                transition={SPRING_TACTILE}
                onClick={() => openRightDockTab('orderbook')}
                aria-label="展开动态订单本与盘口深度"
                title="动态订单本 · 盘口深度"
                className={`qd-rail-btn h-8 w-8 cursor-pointer ${
                  rightDockTab === 'orderbook' ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]' : ''
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
              </motion.button>

              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.94 }}
                transition={SPRING_TACTILE}
                onClick={() => openRightDockTab('radar')}
                aria-label="展开盯盘雷达与触价提醒"
                title="盯盘雷达 · 触价提醒"
                className={`qd-rail-btn flex-col h-11 w-8 gap-0.5 cursor-pointer ${
                  rightDockTab === 'radar' ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]' : ''
                }`}
              >
                <Radar className="h-3.5 w-3.5 text-[var(--qd-up)]" />
                <span className="text-[9.5px] font-mono tabular-nums">
                  {denoisedRadarBadgeCount}
                </span>
              </motion.button>
            </div>

            <button
              type="button"
              onClick={() => handleToggleSidebar('right')}
              title="点击展开右侧委托与盯盘栏"
              className="hidden xl:block text-[10px] font-medium text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] [writing-mode:vertical-rl] tracking-widest py-2 cursor-pointer"
            >
              {rightDockTab === 'radar' ? '盯盘提醒' : rightDockTab === 'orderbook' ? '订单本' : '委托下单'}
            </button>
          </motion.div>
        ) : (
          <motion.div
            key="right-rail-expanded"
            initial={{ opacity: 0, x: 8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
            className="flex flex-col flex-1 min-h-0"
          >
            {/* TradingView-Style Dock Mode Switcher + Collapse Toggle (desktop xl+; mobile uses top workspace tabs) */}
            <div className="hidden xl:flex px-3 py-2 border-b border-[var(--qd-border)] bg-[var(--qd-surface)] items-center gap-1.5">
              <div
                className="flex-1 grid grid-cols-3 gap-0.5 p-0.5 rounded-xl bg-[var(--qd-input-bg)] border border-[var(--qd-border)]"
                role="tablist"
                aria-label="右侧工作栏切换"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="right-dock-tab-order"
                  aria-selected={rightDockTab === 'order'}
                  onClick={() => setRightDockTab('order')}
                  className={`relative py-1.5 px-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    rightDockTab === 'order'
                      ? 'text-[var(--qd-text)]'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  {rightDockTab === 'order' && <SlidingTabPill layoutId="right-dock-mode-pill" />}
                  <span className="relative z-10">委托下单</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="right-dock-tab-orderbook"
                  aria-selected={rightDockTab === 'orderbook'}
                  onClick={() => setRightDockTab('orderbook')}
                  className={`relative py-1.5 px-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    rightDockTab === 'orderbook'
                      ? 'text-[var(--qd-text)]'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  {rightDockTab === 'orderbook' && <SlidingTabPill layoutId="right-dock-mode-pill" />}
                  <span className="relative z-10">订单本</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="right-dock-tab-radar"
                  aria-selected={rightDockTab === 'radar'}
                  onClick={() => setRightDockTab('radar')}
                  className={`relative py-1.5 px-1.5 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                    rightDockTab === 'radar'
                      ? 'text-[var(--qd-text)]'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  {rightDockTab === 'radar' && <SlidingTabPill layoutId="right-dock-mode-pill" />}
                  <Radar className="relative z-10 h-3 w-3 text-[var(--qd-up)] shrink-0" />
                  <span className="relative z-10">
                    盯盘 {denoisedRadarBadgeCount}
                  </span>
                </button>
              </div>
              <motion.button
                type="button"
                data-testid="collapse-right-sidebar-btn"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.93 }}
                transition={SPRING_TACTILE}
                onClick={() => handleToggleSidebar('right')}
                aria-label="收起右侧工作栏"
                title="收起右侧工作栏 (Alt+])"
                className="qd-rail-btn h-7 w-7 shrink-0 cursor-pointer"
              >
                <PanelRightClose className="h-3.5 w-3.5" />
              </motion.button>
            </div>

            {(() => {
              const rightDockBody = (
                <AnimatePresence mode="wait" initial={false}>
              {rightDockTab === 'radar' ? (
                <motion.div
                  key="dock-pane-radar"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="flex-1 flex flex-col min-h-0"
                >
                  <RightRadarAlertsDock
                    activeSymbol={activeSymbol}
                    activeTimeframe={activeTimeframe}
                    activeChartCandles={candles}
                    currentPrice={currentPrice}
                    precision={meta.precision}
                    currency={meta.currency}
                    effectiveEquityUsd={effectiveAccountEquityUsd}
                    tickers={tickers}
                    scanResult={radarResult}
                    scanning={radarScanning}
                    autoScanEnabled={radarAutoEnabled}
                    scanTimeframe={radarTimeframe}
                    syncChartTimeframe={radarSyncChartTf}
                    soundEnabled={radarSoundEnabled}
                    monitoredSymbols={effectiveRadarSymbols}
                    availableSymbols={radarAvailableSymbols}
                    projectedPlan={effectiveProjectedPlan}
                    radarPlanLayerEnabled={activeIndicators.includes('radar_plan')}
                    priceAlerts={priceAlerts}
                    serverAlertEvents={serverAlertEvents}
                    workerHealth={workerHealth}
                    notificationRuntimeStatus={notificationRuntimeStatus}
                    orderGuardianAlerts={orderGuardianAlerts}
                    studyAlertCount={studyAlerts.length}
                    deploymentStore={deploymentStore}
                    onOpenStrategyDrawer={() => setStrategyDrawerOpen(true)}
                    onJumpToBacktestPreset={onOpenBacktestWithPreset}
                    onToggleAutoScan={() => setRadarAutoEnabled((v) => !v)}
                    onToggleSyncChartTimeframe={() => setRadarSyncChartTf((v) => !v)}
                    onChangeScanTimeframe={(tf) => {
                      setRadarSyncChartTf(false);
                      setRadarTimeframe(tf);
                    }}
                    onToggleSound={() => setRadarSoundEnabled((v) => !v)}
                    onToggleSymbol={handleToggleRadarSymbol}
                    onScanNow={() => void runRadarScan()}
                    onProjectPlan={handleProjectPlan}
                    onSelectFeedSignal={handleSelectFeedSignal}
                    onApplyPrefill={handleApplyRadarPrefill}
                    onAskAiAboutSignal={handleAskAiAboutRadarSignal}
                    onAddPriceAlert={handleAddPriceAlert}
                    onCreatePlanAlerts={handleCreatePlanAlerts}
                    onDeletePriceAlert={handleDeletePriceAlert}
                    onTogglePriceAlertEnabled={handleTogglePriceAlertEnabled}
                    onRearmPriceAlert={handleRearmPriceAlert}
                    onAlertToOrder={handleAlertToOrder}
                    onOpenAlertPushSettings={onOpenAlertPushSettings}
                    onCancelOrderById={handleCancelOrderById}
                    cancelingOrderId={cancelingId}
                    onJumpToSymbol={handleSelectSymbolWithDefaultQty}
                    onTriggerStudyReminder={handleTriggerStudyReminder}
                    scenarioDecision={activeScenarioDecision}
                    selectedScenarioStyle={scenarioStyle}
                    onSelectScenarioStyle={setScenarioStyle}
                    scenarioHoldingIntent={scenarioHoldingIntent}
                    onSelectScenarioHoldingIntent={setScenarioHoldingIntent}
                    onHighlightScenarioZone={handleHighlightScenarioZone}
                    onCreateScenarioReturnAlert={handleCreateScenarioReturnAlert}
                    onPrefillFromScenarioDecision={handlePrefillFromScenarioDecision}
                    onOpenScenarioExitProtection={() => {
                      setBlotterTab('positions');
                      openRightDockTab('order');
                    }}
                  />
                </motion.div>
              ) : rightDockTab === 'orderbook' ? (
                <motion.div
                  key="dock-pane-orderbook"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="flex-1 flex flex-col min-h-0"
                >
                  <OrderBookPanel
                    symbol={activeSymbol}
                    currency={meta.currency}
                    precision={meta.precision}
                    qtyPrecision={meta.qtyPrecision}
                    currentPrice={currentPrice}
                    marketType={effectiveMarketType}
                    supportsFutures={supportsFuturesTicket}
                    isPerpetualOnly={isPerpetualSymbol(activeSymbol)}
                    keyLevels={orderBookKeyLevels}
                    onSelectPrice={(price, pickedSide) => {
                      setOrderType('LIMIT');
                      setLimitPriceInput(price.toFixed(meta.precision));
                      if (effectiveMarketType === 'FUTURES') {
                        setFuturesAction(pickedSide === 'BUY' ? 'OPEN_LONG' : 'OPEN_SHORT');
                      } else {
                        setSide(pickedSide);
                      }
                      openRightDockTab('order');
                      setFeedback({
                        ok: true,
                        text: `已从订单本带入限价 ${price.toFixed(meta.precision)} ${meta.currency}（${pickedSide === 'BUY' ? '买单' : '卖单'}），请核对数量与风控后手动确认。`,
                      });
                    }}
                    onCreateWallAlert={(price, wallSide) => {
                      handleAddPriceAlert({
                        symbol: activeSymbol,
                        targetPrice: price,
                        condition: wallSide === 'ASK' ? 'ABOVE' : 'BELOW',
                        label: wallSide === 'ASK' ? '盘口压单阻力墙' : '盘口托单支撑墙',
                        source: 'MANUAL',
                      });
                    }}
                    onSwitchSymbol={(nextSym) => handleSelectSymbolWithDefaultQty(nextSym)}
                  />
                </motion.div>
              ) : (
                <motion.div
                  key="dock-pane-order"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="flex-1 flex flex-col min-h-0 overflow-y-auto bg-[var(--qd-surface-alt)]"
                >
        {/* Compact Strategy Advisory Strip (NEVER auto-executes live orders) */}
        <div className="px-4 py-3 border-b border-[var(--qd-border)] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--qd-text)] truncate">
              {STRATEGY_MODE_LABELS[strategyConfig.strategyMode ?? 'MA_ICT_CONFLUENCE']}
            </div>
            <p className="text-[11px] text-[var(--qd-text-muted)] font-mono truncate mt-0.5">
              {strategyConfig.maType}({strategyConfig.fastPeriod}/{strategyConfig.slowPeriod}) ·{' '}
              {trendLabel} · 仅手动确认
            </p>
          </div>
          <button
            type="button"
            onClick={onToggleAutoTrading}
            aria-label={autoTradingEnabled ? '静音策略学习提醒' : '开启策略学习提醒'}
            title={autoTradingEnabled ? '策略提醒已开启' : '策略提醒已静音'}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              autoTradingEnabled
                ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)] border border-[var(--qd-up)]/35'
                : 'qd-card-surface text-[var(--qd-text-secondary)]'
            }`}
          >
            {autoTradingEnabled ? (
              <>
                <Bell className="h-3 w-3" />
                <span>提醒开</span>
              </>
            ) : (
              <>
                <BellOff className="h-3 w-3" />
                <span>静音</span>
              </>
            )}
          </button>
        </div>

        {/* Unified Order Entry Form */}
        <form onSubmit={handlePlaceOrder} className="p-4 space-y-3.5 flex-1 flex flex-col">
          {/* Advisory Radar Prefill Banner (never auto-executes) */}
          {radarPrefill && (
            <div
              data-testid="order-ticket-radar-prefill"
              className="rounded border border-sky-500/45 bg-sky-500/10 p-2.5 text-[11px] space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sky-300 inline-flex items-center gap-1">
                  <Radar className="h-3 w-3" />
                  <span>{radarPrefill.badge}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setRadarPrefill(null)}
                  aria-label="清除雷达预填提示"
                  className="text-neutral-400 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              <p className="text-neutral-300 leading-relaxed">{radarPrefill.reason}</p>
              <div className="text-[10px] text-amber-300">
                仅辅助填单 · 请核对方向/价格/模式后手动点击下方按钮确认
              </div>
            </div>
          )}

          {/* Execution Channel (Strictly isolated: LIVE shows real venues only, PAPER shows isolated simulator) */}
          {isPaperWorkspace ? (
            <div
              data-testid="paper-ticket-isolation-banner"
              className="rounded-xl px-3 py-2.5 border border-[var(--qd-accent)]/30 bg-[var(--qd-accent-soft)] space-y-1"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--qd-accent-text)]">
                  模拟撮合引擎 (Paper)
                </span>
                <span className="text-[10.5px] font-mono text-[var(--qd-text-muted)]">
                  本地仿真 · 零真实资金
                </span>
              </div>
              <p className="text-[11px] text-[var(--qd-text-secondary)] leading-relaxed">
                仅消耗沙盒虚拟资金，绝不触发任何实盘 API 委托，与实盘账户完全隔离。
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label
                  htmlFor="ticket-venue-select"
                  className="text-[var(--qd-text-secondary)] font-medium"
                >
                  实盘执行通道 (交易所 / 券商)
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-[var(--qd-text-muted)]">
                    {selectedVenueReadiness?.environment === 'MAINNET'
                      ? '实盘主网'
                      : selectedVenueReadiness?.environment === 'LOCAL_BRIDGE'
                        ? '本地桥接'
                        : '实盘通道'}
                  </span>
                  <button
                    type="button"
                    onClick={onOpenGateway}
                    className="inline-flex items-center gap-0.5 text-[11px] text-[var(--qd-accent-text)] hover:underline cursor-pointer"
                  >
                    <span>配置</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
              <select
                id="ticket-venue-select"
                data-testid="live-venue-select"
                value={effectiveVenueId}
                onChange={(e) => {
                  const nextVenue = e.target.value as ExchangeId;
                  onSelectExchange(nextVenue);
                  if (nextVenue === 'binance' && isBinanceTradFiUsSymbol(activeSymbol)) {
                    setOrderMarketType('FUTURES');
                  }
                }}
                className="qd-input-surface w-full px-3 py-2 rounded-xl text-xs"
              >
                {compatibleAdapters.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.id === 'binance' && isBinanceTradFiUsSymbol(activeSymbol)
                      ? ' (美股永续 TradFi)'
                      : ''}
                  </option>
                ))}
              </select>

              <div
                data-testid="live-venue-readiness-banner"
                className="qd-panel-subtle rounded-xl px-2.5 py-2 text-[11px] leading-relaxed space-y-1"
              >
                {!liveArmed ? (
                  <div className="space-y-1">
                    <div className="text-[var(--qd-warn)]">
                      服务端实盘总开关锁定：配置{' '}
                      <code className="font-mono text-[var(--qd-text)]">LIVE_TRADING_ENABLED=true</code>{' '}
                      解锁真实发单。
                    </div>
                    {onOpenPaperSandbox && (
                      <button
                        type="button"
                        onClick={onOpenPaperSandbox}
                        className="text-[11px] text-[var(--qd-accent-text)] hover:underline cursor-pointer"
                      >
                        想先无风险练习？前往「策略与回测 → 模拟盘演练」→
                      </button>
                    )}
                  </div>
                ) : selectedVenueReadiness && !selectedVenueReadiness.configured ? (
                  <div className="space-y-1">
                    <div className="text-[var(--qd-warn)]">
                      缺少凭据：请配置{' '}
                      <code className="font-mono text-[var(--qd-text)]">
                        {selectedVenueReadiness.missingEnvVars.join(', ')}
                      </code>
                      。
                    </div>
                    {onOpenPaperSandbox && (
                      <button
                        type="button"
                        onClick={onOpenPaperSandbox}
                        className="text-[11px] text-[var(--qd-accent-text)] hover:underline cursor-pointer"
                      >
                        暂不绑卡？前往「策略与回测 → 模拟盘演练」→
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="text-[var(--qd-up)]">
                      真实签名路由就绪 → {selectedVenueReadiness?.endpointHost}
                      {effectiveVenueId === 'binance' &&
                      liveAccountSnapshot?.futuresAccountMode === 'PORTFOLIO_MARGIN' &&
                      effectiveMarketType === 'FUTURES'
                        ? ' · 统一账户 (PAPI)'
                        : ''}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Spot vs USDT-M Perpetual Futures Switch */}
          {supportsFuturesTicket && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--qd-text-secondary)] font-medium">交易类型</span>
                <span className="text-[11px] font-mono text-[var(--qd-text-muted)]">
                  {effectiveMarketType === 'FUTURES'
                    ? 'U本位永续 · 双向持仓'
                    : isBinanceLiveUsEquity
                      ? '币安不支持 .US 正股现货'
                      : '现货全额'}
                </span>
              </div>
              <div
                className="grid grid-cols-2 gap-0.5 p-0.5 bg-[var(--qd-input-bg)] border border-[var(--qd-border)] rounded-xl"
                role="group"
                aria-label="现货与合约切换"
              >
                <button
                  type="button"
                  data-testid="market-type-spot"
                  title={
                    isBinanceLiveUsEquity
                      ? '币安对 .US 美股仅开放 U本位永续，点击查看现货下单方式'
                      : undefined
                  }
                  onClick={() => {
                    handleSwitchOrderMarketType('SPOT');
                  }}
                  className={`relative py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                    effectiveMarketType === 'SPOT'
                      ? 'text-[var(--qd-text)]'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  {effectiveMarketType === 'SPOT' && (
                    <SlidingTabPill layoutId="ticket-market-type-pill" />
                  )}
                  <span className="relative z-10">现货 (Spot)</span>
                </button>
                <button
                  type="button"
                  data-testid="market-type-futures"
                  onClick={() => {
                    handleSwitchOrderMarketType('FUTURES');
                  }}
                  className={`relative py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                    effectiveMarketType === 'FUTURES'
                      ? 'text-[var(--qd-accent-text)]'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  {effectiveMarketType === 'FUTURES' && (
                    <SlidingTabPill
                      layoutId="ticket-market-type-pill"
                      className="bg-[var(--qd-accent-soft)] border-[var(--qd-accent)]/45"
                    />
                  )}
                  <span className="relative z-10">永续合约 · 做多/做空</span>
                </button>
              </div>
              {isBinanceLiveUsEquity && effectiveMarketType === 'SPOT' && (
                <div
                  data-testid="binance-us-spot-notice"
                  className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed space-y-2"
                >
                  <div className="font-medium text-amber-600 dark:text-amber-300">
                    币安通道不支持直接买 {activeSymbol} 正股现货
                  </div>
                  <p className="text-[var(--qd-text-secondary)]">
                    币安对 <code className="font-mono text-[var(--qd-text)]">.US</code> 美股代码仅提供
                    U本位美股永续（<code className="font-mono text-[var(--qd-text)]">{mapToBinanceFuturesSymbol(activeSymbol)}</code>
                    ）。想用现货资金买入，请切换到代币化现货或美股券商通道：
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      data-testid="binance-us-spot-switch-futures"
                      onClick={() => {
                        setOrderMarketType('FUTURES');
                        setFeedback(null);
                      }}
                      className="px-2 py-1 rounded-lg border border-[var(--qd-accent)]/45 bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] font-medium text-[11px] hover:opacity-90 cursor-pointer"
                    >
                      切回永续 ({mapToBinanceFuturesSymbol(activeSymbol)})
                    </button>
                    {binanceTokenizedSpotAlternative && (
                      <button
                        type="button"
                        data-testid="binance-us-spot-switch-tokenized"
                        onClick={() => {
                          handleSelectSymbolWithDefaultQty(binanceTokenizedSpotAlternative);
                        }}
                        className="px-2 py-1 rounded-lg border border-[var(--qd-up)]/45 bg-[var(--qd-up-soft)] text-[var(--qd-up)] font-medium text-[11px] hover:opacity-90 cursor-pointer"
                      >
                        改买 {binanceTokenizedSpotAlternative} 币安现货
                      </button>
                    )}
                    {usEquitySpotBroker && (
                      <button
                        type="button"
                        data-testid="binance-us-spot-switch-broker"
                        onClick={() => {
                          onSelectExchange(usEquitySpotBroker.id);
                          setOrderMarketType('SPOT');
                          setFeedback(null);
                        }}
                        className="px-2 py-1 rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface)] text-[var(--qd-text)] font-medium text-[11px] hover:border-[var(--qd-accent)]/50 cursor-pointer"
                      >
                        切至 {usEquitySpotBroker.name} 买正股
                      </button>
                    )}
                  </div>
                </div>
              )}
              {/* Clickable Spot vs Futures Wallet Available Strip */}
              <div
                data-testid="ticket-wallet-strip"
                className="grid grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums"
              >
                <button
                  type="button"
                  onClick={() => {
                    handleSwitchOrderMarketType('SPOT');
                  }}
                  className={`px-2.5 py-1.5 rounded-xl border text-left transition-colors cursor-pointer ${
                    effectiveMarketType === 'SPOT'
                      ? 'border-[var(--qd-up)]/40 bg-[var(--qd-up-soft)] text-[var(--qd-text)]'
                      : 'border-[var(--qd-border)] bg-[var(--qd-input-bg)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  <span className="block font-sans text-[10px] text-[var(--qd-text-muted)]">
                    {isLiveWorkspace ? '实盘现货可用' : '模拟现货'}
                  </span>
                  <span>
                    $
                    {getActiveWalletAvailableUsd(walletBalancesContext, 'SPOT').toLocaleString('en-US', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleSwitchOrderMarketType('FUTURES');
                  }}
                  className={`px-2.5 py-1.5 rounded-xl border text-left transition-colors cursor-pointer ${
                    effectiveMarketType === 'FUTURES'
                      ? 'border-[var(--qd-accent)]/45 bg-[var(--qd-accent-soft)] text-[var(--qd-text)]'
                      : 'border-[var(--qd-border)] bg-[var(--qd-input-bg)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  <span className="block font-sans text-[10px] text-[var(--qd-text-muted)]">
                    {isLiveWorkspace
                      ? liveAccountSnapshot?.futuresAccountMode === 'PORTFOLIO_MARGIN'
                        ? '统一账户可用'
                        : '实盘合约可用'
                      : '模拟合约'}
                  </span>
                  <span>
                    $
                    {getActiveWalletAvailableUsd(walletBalancesContext, 'FUTURES').toLocaleString('en-US', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Direction Controls: 4-Way Futures (开多/开空/平多/平空) OR 2-Way Spot */}
          {effectiveMarketType === 'FUTURES' ? (
            <div className="space-y-2">
              <div
                className="grid grid-cols-4 gap-1 p-1 bg-[var(--qd-input-bg)] border border-[var(--qd-border)] rounded-xl"
                role="group"
                aria-label="合约做多做空方向"
              >
                {(
                  [
                    ['OPEN_LONG', '开多', 'bg-[var(--qd-up)] text-white'],
                    ['OPEN_SHORT', '开空', 'bg-[var(--qd-down)] text-white'],
                    ['CLOSE_LONG', '平多', 'bg-[var(--qd-warn-soft)] text-[var(--qd-warn)] border border-[var(--qd-warn)]/45'],
                    ['CLOSE_SHORT', '平空', 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] border border-[var(--qd-accent)]/45'],
                  ] as const
                ).map(([act, label, activeCls]) => (
                  <motion.button
                    key={act}
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    transition={SPRING_TACTILE}
                    data-testid={`futures-action-${act.toLowerCase()}`}
                    data-solid-cta={
                      futuresAction === act && (act === 'OPEN_LONG' || act === 'OPEN_SHORT')
                        ? 'true'
                        : undefined
                    }
                    onClick={() => {
                      setFuturesAction(act);
                      setFeedback(null);
                    }}
                    className={`py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                      futuresAction === act
                        ? activeCls
                        : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                    }`}
                  >
                    {label}
                  </motion.button>
                ))}
              </div>

              {/* Leverage & Margin Mode Bar */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1" role="group" aria-label="合约杠杆倍数">
                  {[1, 2, 3, 5, 10, 20].map((lev) => (
                    <button
                      key={lev}
                      type="button"
                      onClick={() => setFuturesLeverage(lev)}
                      className={`px-1.5 py-0.5 text-[11px] font-mono rounded-md border transition-colors cursor-pointer ${
                        futuresLeverage === lev
                          ? 'border-[var(--qd-accent)]/60 bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] font-semibold'
                          : 'border-[var(--qd-border)] bg-[var(--qd-input-bg)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      {lev}x
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setFuturesMarginMode((m) => (m === 'CROSS' ? 'ISOLATED' : 'CROSS'))
                  }
                  className="qd-card-surface px-2 py-0.5 rounded-md text-[11px] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] shrink-0 cursor-pointer"
                >
                  {futuresMarginMode === 'CROSS' ? '全仓' : '逐仓'}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-[var(--qd-input-bg)] border border-[var(--qd-border)] rounded-xl">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={SPRING_TACTILE}
                  data-solid-cta={side === 'BUY' ? 'true' : undefined}
                  onClick={() => {
                    setSide('BUY');
                    setFeedback(null);
                  }}
                  className={`py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                    side === 'BUY'
                      ? 'bg-[var(--qd-up)] text-white shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  买入做多
                </motion.button>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={SPRING_TACTILE}
                  data-solid-cta={side === 'SELL' ? 'true' : undefined}
                  onClick={() => {
                    setSide('SELL');
                    setFeedback(null);
                  }}
                  className={`py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                    side === 'SELL'
                      ? 'bg-[var(--qd-down)] text-white shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  卖出平仓
                </motion.button>
              </div>
              {supportsFuturesTicket && (
                <button
                  type="button"
                  onClick={() => {
                    setOrderMarketType('FUTURES');
                    setFuturesAction('OPEN_SHORT');
                    setFeedback(null);
                  }}
                  className="w-full text-right text-[11px] text-[var(--qd-accent-text)] hover:underline transition-colors cursor-pointer"
                >
                  想做空？一键切换至「永续合约 · 开空」→
                </button>
              )}
            </div>
          )}

          {/* Order Type */}
          <div className="flex items-center gap-4 text-xs border-b border-[var(--qd-border)]">
            <button
              type="button"
              onClick={() => setOrderType('MARKET')}
              className={`relative pb-2 transition-colors cursor-pointer ${
                orderType === 'MARKET'
                  ? 'text-[var(--qd-text)] font-medium'
                  : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
              }`}
            >
              <span>市价委托 (Market)</span>
              {orderType === 'MARKET' && <SlidingTabUnderline layoutId="ticket-order-type-line" />}
            </button>
            <button
              type="button"
              onClick={() => {
                setOrderType('LIMIT');
                if (!limitPriceInput) setLimitPriceInput(currentPrice.toFixed(meta.precision));
              }}
              className={`relative pb-2 transition-colors cursor-pointer ${
                orderType === 'LIMIT'
                  ? 'text-[var(--qd-text)] font-medium'
                  : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
              }`}
            >
              <span>限价委托 (Limit)</span>
              {orderType === 'LIMIT' && <SlidingTabUnderline layoutId="ticket-order-type-line" />}
            </button>
          </div>

          {/* Price */}
          <div className="space-y-1">
            <label htmlFor="order-price-input" className="block text-xs text-[var(--qd-text-secondary)]">
              委托价格 ({meta.currency})
            </label>
            <input
              id="order-price-input"
              type="number"
              step="any"
              disabled={orderType === 'MARKET'}
              value={orderType === 'MARKET' ? currentPrice.toFixed(meta.precision) : limitPriceInput}
              onChange={(e) => setLimitPriceInput(e.target.value)}
              className="qd-input-surface w-full px-3 py-2 rounded-xl text-sm font-mono tabular-nums disabled:opacity-65"
            />
          </div>

          {/* Batch 1: Low-distraction Entry Deviation Summary (reads same canonical decision object, NEVER silently moves SL/TP) */}
          <OrderDeviationStrip
            decision={activeScenarioDecision}
            evaluation={orderDeviationEvaluation}
            orderDirection={
              effectiveMarketType === 'SPOT'
                ? side === 'BUY'
                  ? 'LONG'
                  : 'CLOSE'
                : futuresAction === 'OPEN_LONG'
                  ? 'LONG'
                  : futuresAction === 'OPEN_SHORT'
                    ? 'SHORT'
                    : 'CLOSE'
            }
            selectedIntent={orderDeviationIntent}
            onSelectIntent={setOrderDeviationIntent}
            independentIdeaMode={independentIdeaMode}
            onToggleIndependentIdea={setIndependentIdeaMode}
          />

          {/* Quantity */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label htmlFor="order-qty-input" className="text-xs text-[var(--qd-text-secondary)]">
                委托数量 ({meta.lotSize >= 1 ? (meta.contractMultiplier > 1 ? '手' : '股') : activeSymbol.split('/')[0]})
              </label>
              <span className="text-[11px] text-[var(--qd-text-muted)] font-mono tabular-nums">
                名义价值 {orderNotional.toLocaleString('en-US', { maximumFractionDigits: 2 })} {meta.currency}
              </span>
            </div>
            <input
              id="order-qty-input"
              type="number"
              step="any"
              min="0"
              value={quantityInput}
              onChange={(e) => {
                setQuantityInput(e.target.value);
                setFeedback(null);
              }}
              className="qd-input-surface w-full px-3 py-2 rounded-xl text-sm font-mono tabular-nums"
            />
            <div className="grid grid-cols-4 gap-1.5 pt-1">
              {[0.1, 0.25, 0.5, 1].map((pct) => (
                <motion.button
                  key={pct}
                  type="button"
                  whileTap={{ scale: 0.95 }}
                  transition={SPRING_TACTILE}
                  onClick={() => handleSizeShortcut(pct)}
                  className="qd-card-surface py-1 text-[11px] font-mono rounded-lg text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] cursor-pointer"
                >
                  {Math.round(pct * 100)}%
                </motion.button>
              ))}
            </div>
          </div>

          {/* Take-Profit / Stop-Loss (TP/SL) Controls */}
          {openingDirection !== null && (
            <div className="qd-panel-subtle rounded-xl p-3 space-y-2.5">
              <button
                type="button"
                data-testid="toggle-tpsl-btn"
                aria-expanded={tpSlEnabled}
                onClick={() => {
                  const nextEnabled = !tpSlEnabled;
                  setTpSlEnabled(nextEnabled);
                  if (nextEnabled) {
                    userClearedSlRef.current = false;
                    if (stopLossInput.trim() === '' && effectivePrice > 0 && openingDirection !== null) {
                      const px = computePresetTpSlPrice({
                        positionSide: openingDirection,
                        entryPrice: effectivePrice,
                        kind: 'SL',
                        pct: 2.5,
                        precision: meta.precision,
                      });
                      if (Number.isFinite(px) && px > 0) {
                        setStopLossInput(px.toFixed(meta.precision));
                      }
                    }
                  }
                  setNakedSlConfirmed(false);
                  setFeedback(null);
                }}
                className="w-full flex items-center justify-between text-xs cursor-pointer"
              >
                <span className="font-medium text-[var(--qd-text)] inline-flex items-center gap-1.5">
                  <span
                    className={`h-3.5 w-3.5 rounded border inline-flex items-center justify-center transition-colors ${
                      tpSlEnabled
                        ? 'border-[var(--qd-up)] bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                        : 'border-[var(--qd-border-strong)] bg-[var(--qd-input-bg)] text-transparent'
                    }`}
                  >
                    <Check className="h-2.5 w-2.5" />
                  </span>
                  <span>止盈 / 止损 (TP/SL)</span>
                </span>
                <span
                  className={`text-[11px] font-mono ${
                    tpSlEnabled ? 'text-[var(--qd-up)]' : 'text-[var(--qd-text-muted)]'
                  }`}
                >
                  {tpSlEnabled
                    ? openingDirection === 'SHORT'
                      ? '做空保护已启'
                      : '做多保护已启'
                    : '点击设置'}
                </span>
              </button>

              {tpSlEnabled && (
                <div className="space-y-2.5 pt-1 border-t border-[var(--qd-border)]">
                  {/* Take Profit 1 */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="order-tp-input" className="text-[var(--qd-up)] font-medium">
                        {splitTpEnabled ? '第一止盈 (TP1 · 50%)' : '止盈触发价 (TP)'}
                      </label>
                      <div className="flex items-center gap-1">
                        {[3, 5, 10].map((pct) => (
                          <button
                            key={`tp-${pct}`}
                            type="button"
                            data-testid={`tp-preset-${pct}`}
                            onClick={() => {
                              const px = computePresetTpSlPrice({
                                positionSide: openingDirection,
                                entryPrice: effectivePrice,
                                kind: 'TP',
                                pct,
                                precision: meta.precision,
                              });
                              setTakeProfitInput(px.toFixed(meta.precision));
                              setFeedback(null);
                            }}
                            className="px-1.5 py-0.5 rounded-md bg-[var(--qd-up-soft)] border border-[var(--qd-up)]/35 font-mono text-[10px] text-[var(--qd-up)] hover:opacity-85 transition-opacity cursor-pointer"
                          >
                            {openingDirection === 'SHORT' ? `-${pct}%` : `+${pct}%`}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      id="order-tp-input"
                      data-testid="order-tp-input"
                      type="number"
                      step="any"
                      min="0"
                      placeholder={
                        openingDirection === 'SHORT'
                          ? `低于 ${effectivePrice.toFixed(meta.precision)}`
                          : `高于 ${effectivePrice.toFixed(meta.precision)}`
                      }
                      value={takeProfitInput}
                      onChange={(e) => {
                        setTakeProfitInput(e.target.value);
                        setFeedback(null);
                      }}
                      className="qd-input-surface w-full px-2.5 py-1.5 rounded-lg border-[var(--qd-up)]/40 text-xs font-mono tabular-nums"
                    />
                  </div>

                  {/* Split TP1 / TP2 Toggle + TP2 Input */}
                  <div className="space-y-1.5">
                    <button
                      type="button"
                      data-testid="split-tp-toggle"
                      onClick={() => {
                        const next = !splitTpEnabled;
                        if (next) {
                          if (savedSplitTp1Ref.current.trim() !== '') {
                            const restored = Number(savedSplitTp1Ref.current);
                            const validRestored =
                              Number.isFinite(restored) &&
                              restored > 0 &&
                              ((openingDirection === 'LONG' && restored > effectivePrice) ||
                                (openingDirection === 'SHORT' && restored < effectivePrice));
                            if (validRestored) {
                              setTakeProfitInput(savedSplitTp1Ref.current);
                            }
                          }
                          if (takeProfit2Input.trim() === '' && effectivePrice > 0) {
                            const px = computePresetTpSlPrice({
                              positionSide: openingDirection,
                              entryPrice: effectivePrice,
                              kind: 'TP',
                              pct: 6,
                              precision: meta.precision,
                            });
                            setTakeProfit2Input(px.toFixed(meta.precision));
                          }
                        } else {
                          savedSplitTp1Ref.current = takeProfitInput;
                          const tp1Num = takeProfitInput.trim() !== '' ? Number(takeProfitInput) : null;
                          const tp2Num = takeProfit2Input.trim() !== '' ? Number(takeProfit2Input) : null;
                          const singleFallback = resolveSingleOrderTpFallback({
                            positionSide: openingDirection,
                            tp1Price: tp1Num,
                            tp2Price: tp2Num,
                            precision: meta.precision,
                            mode: 'MIDPOINT',
                          });
                          if (singleFallback !== null) {
                            setTakeProfitInput(singleFallback.toFixed(meta.precision));
                          }
                        }
                        setSplitTpEnabled(next);
                        setFeedback(null);
                      }}
                      className="w-full flex items-center justify-between text-[11px] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className={`h-3.5 w-3.5 rounded border inline-flex items-center justify-center transition-colors ${
                            splitTpEnabled
                              ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                              : 'border-[var(--qd-border-strong)] bg-[var(--qd-input-bg)] text-transparent'
                          }`}
                        >
                          <Check className="h-2.5 w-2.5" />
                        </span>
                        <span>按 TP1 / TP2 拆为两笔 50% 委托发送</span>
                      </span>
                      <span className="font-mono text-[10px] text-[var(--qd-text-muted)]">
                        {splitTpEnabled ? '50% + 50%' : '单笔'}
                      </span>
                    </button>

                    {splitTpEnabled && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <label htmlFor="order-tp2-input" className="text-[var(--qd-up)]/90 font-medium">
                            远端止盈 (TP2 · 剩余 50%)
                          </label>
                          <span className="text-[10px] font-mono text-[var(--qd-text-muted)]">
                            共用同一止损位
                          </span>
                        </div>
                        <input
                          id="order-tp2-input"
                          data-testid="order-tp2-input"
                          type="number"
                          step="any"
                          min="0"
                          placeholder={
                            openingDirection === 'SHORT'
                              ? `低于 TP1 (${effectivePrice.toFixed(meta.precision)})`
                              : `高于 TP1 (${effectivePrice.toFixed(meta.precision)})`
                          }
                          value={takeProfit2Input}
                          onChange={(e) => {
                            setTakeProfit2Input(e.target.value);
                            setFeedback(null);
                          }}
                          className="qd-input-surface w-full px-2.5 py-1.5 rounded-lg border-[var(--qd-up)]/35 text-xs font-mono tabular-nums"
                        />
                      </div>
                    )}
                  </div>

                  {/* Stop Loss */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="order-sl-input" className="text-[var(--qd-down)] font-medium">
                        止损触发价 (SL)
                      </label>
                      <div className="flex items-center gap-1">
                        {[2, 3, 5].map((pct) => (
                          <button
                            key={`sl-${pct}`}
                            type="button"
                            data-testid={`sl-preset-${pct}`}
                            onClick={() => {
                              userClearedSlRef.current = false;
                              const px = computePresetTpSlPrice({
                                positionSide: openingDirection,
                                entryPrice: effectivePrice,
                                kind: 'SL',
                                pct,
                                precision: meta.precision,
                              });
                              setStopLossInput(px.toFixed(meta.precision));
                              setFeedback(null);
                            }}
                            className="px-1.5 py-0.5 rounded-md bg-[var(--qd-down-soft)] border border-[var(--qd-down)]/35 font-mono text-[10px] text-[var(--qd-down)] hover:opacity-85 transition-opacity cursor-pointer"
                          >
                            {openingDirection === 'SHORT' ? `+${pct}%` : `-${pct}%`}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      id="order-sl-input"
                      data-testid="order-sl-input"
                      type="number"
                      step="any"
                      min="0"
                      placeholder={
                        openingDirection === 'SHORT'
                          ? `高于 ${effectivePrice.toFixed(meta.precision)}`
                          : `低于 ${effectivePrice.toFixed(meta.precision)}`
                      }
                      value={stopLossInput}
                      onChange={(e) => {
                        userClearedSlRef.current = e.target.value.trim() === '';
                        setStopLossInput(e.target.value);
                        setFeedback(null);
                      }}
                      className="qd-input-surface w-full px-2.5 py-1.5 rounded-lg border-[var(--qd-down)]/40 text-xs font-mono tabular-nums"
                    />
                  </div>

                  {/* Live R:R & Validation Telemetry */}
                  {(tpSlValidation || (blendedTpSlSummary && !blendedTpSlSummary.valid)) && (
                    <div
                      data-testid="tpsl-rr-summary"
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] font-mono tabular-nums border ${
                        (tpSlValidation?.valid ?? true) && (blendedTpSlSummary?.valid ?? true)
                          ? 'bg-[var(--qd-input-bg)] border-[var(--qd-border)] text-[var(--qd-text-secondary)]'
                          : 'bg-[var(--qd-down-soft)] border-[var(--qd-down)]/40 text-[var(--qd-down)] font-sans'
                      }`}
                    >
                      {tpSlValidation && !tpSlValidation.valid ? (
                        <span>{tpSlValidation.error}</span>
                      ) : blendedTpSlSummary && !blendedTpSlSummary.valid ? (
                        <span>{blendedTpSlSummary.error}</span>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                            <div className="flex items-center gap-2">
                              {blendedTpSlSummary?.valid && blendedTpSlSummary.blendedProfitUsd !== null ? (
                                <span data-testid="tpsl-blended-profit" className="text-[var(--qd-up)]">
                                  50/50 综合预计盈 +${blendedTpSlSummary.blendedProfitUsd.toFixed(2)}
                                </span>
                              ) : (
                                tpSlValidation?.estimatedProfitUsd !== null &&
                                tpSlValidation?.estimatedProfitUsd !== undefined && (
                                  <span className="text-[var(--qd-up)]">
                                    预计盈 +${tpSlValidation.estimatedProfitUsd.toFixed(2)}
                                  </span>
                                )
                              )}
                              {tpSlValidation?.estimatedLossUsd !== null &&
                                tpSlValidation?.estimatedLossUsd !== undefined &&
                                (() => {
                                  const preMetrics = estimateOrderRiskMetrics({
                                    symbol: activeSymbol,
                                    marketType: effectiveMarketType,
                                    direction: openingDirection ?? (side === 'SELL' ? 'SHORT' : 'LONG'),
                                    orderType,
                                    quantity: normalizedPreview.normalizedQty,
                                    entryPrice: effectivePrice,
                                    leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
                                    stopLossPrice: parsedStopLoss,
                                    takeProfitPrice: parsedTakeProfit,
                                    contractMultiplier: meta.contractMultiplier,
                                    accountEquityUsd: effectiveAccountEquityUsd,
                                  });
                                  return (
                                    <div className="w-full space-y-0.5">
                                      <span
                                        data-testid="tpsl-max-loss-equity"
                                        className="text-[var(--qd-down)] font-medium block"
                                      >
                                        计划止损价差风险：-${preMetrics.plannedPriceRiskUsd.toFixed(2)}
                                        {' · '}含费滑约 -${preMetrics.plannedTotalRiskWithCostsUsd.toFixed(2)}
                                        {preMetrics.plannedRiskPctOfEquity !== null
                                          ? ` (${preMetrics.plannedRiskPctOfEquity.toFixed(2)}% 权益)`
                                          : ''}
                                      </span>
                                      <span
                                        data-testid="tpsl-unverified-disclaimer"
                                        className="text-[10px] font-sans text-amber-400/90 block"
                                      >
                                        {preMetrics.riskDisclaimer}（预估双边费 ${preMetrics.estimatedTotalFeeUsd.toFixed(2)} + 滑点 ${preMetrics.estimatedStopSlippageUsd.toFixed(2)}）
                                      </span>
                                    </div>
                                  );
                                })()}
                            </div>
                            {(() => {
                              const isBlendedActive = Boolean(
                                blendedTpSlSummary?.valid && blendedTpSlSummary.blendedRr !== null
                              );
                              const displayedRr = isBlendedActive
                                ? blendedTpSlSummary!.blendedRr
                                : tpSlValidation?.riskRewardRatio ?? null;
                              if (displayedRr === null || displayedRr === undefined) return null;
                              const assessment = classifyRiskRewardSeverity({
                                riskRewardRatio: displayedRr,
                                positionSide: openingDirection,
                                splitTpEnabled: isBlendedActive,
                              });
                              const rrToneClass =
                                assessment.severity === 'DANGER'
                                  ? 'text-[var(--qd-down)] font-bold'
                                  : assessment.severity === 'WARN'
                                    ? 'text-amber-500 font-bold'
                                    : assessment.severity === 'GREAT'
                                      ? 'text-[var(--qd-up)] font-semibold'
                                      : 'text-[var(--qd-accent-text)] font-semibold';
                              return (
                                <span
                                  data-testid={isBlendedActive ? 'tpsl-blended-rr' : 'tpsl-single-rr'}
                                  data-rr-severity={assessment.severity}
                                  className={rrToneClass}
                                >
                                  {isBlendedActive ? '综合盈亏比' : '盈亏比'} 1 : {displayedRr}
                                </span>
                              );
                            })()}
                          </div>
                          {(() => {
                            const isBlendedActive = Boolean(
                              blendedTpSlSummary?.valid && blendedTpSlSummary.blendedRr !== null
                            );
                            const displayedRr = isBlendedActive
                              ? blendedTpSlSummary!.blendedRr
                              : tpSlValidation?.riskRewardRatio ?? null;
                            const assessment = classifyRiskRewardSeverity({
                              riskRewardRatio: displayedRr,
                              positionSide: openingDirection,
                              splitTpEnabled: isBlendedActive,
                            });
                            if (!assessment.warningText) return null;
                            return (
                              <div
                                data-testid="tpsl-rr-warning"
                                className={`flex items-start gap-1.5 rounded-md px-2 py-1 text-[10.5px] font-sans leading-snug border ${
                                  assessment.severity === 'DANGER'
                                    ? 'bg-[var(--qd-down-soft)] border-[var(--qd-down)]/40 text-[var(--qd-down)]'
                                    : 'bg-amber-500/10 border-amber-500/35 text-amber-500'
                                }`}
                              >
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                                <span>{assessment.warningText}</span>
                              </div>
                            );
                          })()}
                          {parsedStopLoss !== undefined &&
                            Number.isFinite(parsedStopLoss) &&
                            parsedStopLoss > 0 &&
                            effectiveAccountEquityUsd > 0 && (
                              <div className="flex items-center justify-between pt-0.5">
                                <div className="flex items-center gap-2">
                                  <span className="text-[10px] font-sans text-[var(--qd-text-muted)]">
                                    与回测统一风控标准
                                  </span>
                                  {onOpenGlobalAgent && (
                                    <button
                                      type="button"
                                      data-testid="ticket-ai-optimize-rr-btn"
                                      onClick={() =>
                                        onOpenGlobalAgent(
                                          `请核验我当前下单台草稿（${activeSymbol} ${
                                            effectiveMarketType === 'FUTURES' ? futuresAction : effectiveTicketSide
                                          }，入场 ${limitPriceInput || effectivePrice}，止损 ${stopLossInput || '未设'}，TP1 ${
                                            takeProfitInput || '未设'
                                          }）：请结合 get_quant_telemetry、get_portfolio_context 与 simulate_trade_plan 评估盈亏比与全账户总真实杠杆，并通过 propose_action_card 输出优化后的挂单方案卡片。`,
                                          true
                                        )
                                      }
                                      className="text-[10px] font-sans font-medium text-[var(--qd-accent-text)] hover:underline cursor-pointer"
                                    >
                                      ✨ AI 调优盈亏比
                                    </button>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  data-testid="tpsl-risk-size-btn"
                                  onClick={() => {
                                    const sizedPlan = computeExecutableOrderPlan({
                                      wallet: walletBalancesContext,
                                      requestedMarketType: effectiveMarketType,
                                      currentMarketType: effectiveMarketType,
                                      supportsFutures: supportsFuturesTicket,
                                      side: effectiveTicketSide,
                                      requestedFuturesAction:
                                        effectiveMarketType === 'FUTURES'
                                          ? futuresAction
                                          : undefined,
                                      entryPrice: effectivePrice,
                                      stopLossPrice: parsedStopLoss,
                                      riskBudgetPct: globalRiskBudgetPct,
                                      accountEquityUsd: effectiveAccountEquityUsd,
                                      leverage:
                                        effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
                                      lotSize:
                                        effectiveMarketType === 'FUTURES' &&
                                        meta.assetClass === 'CRYPTO' &&
                                        (activeSymbol.startsWith('BTC') ||
                                          activeSymbol.startsWith('ETH'))
                                          ? Math.max(meta.lotSize, 0.001)
                                          : meta.lotSize,
                                      qtyPrecision: meta.qtyPrecision,
                                      contractMultiplier: meta.contractMultiplier,
                                      allocationPct: 0.25,
                                      maxOrderNotionalUsd: riskConfig.maxOrderNotionalUsdt,
                                      minNotionalUsd: getExchangeMinNotionalUsd(
                                        activeSymbol,
                                        effectiveMarketType
                                      ),
                                    });
                                    if (sizedPlan.quantity > 0) {
                                      setQuantityInput(String(sizedPlan.quantity));
                                    }
                                  }}
                                  className="text-[10px] font-sans text-[var(--qd-accent-text)] hover:underline cursor-pointer"
                                >
                                  按 {globalRiskBudgetPct}% 权益以损定仓 →
                                </button>
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Unified Normalization & Pre-Trade Risk Summary */}
          <div className="qd-panel-subtle rounded-xl p-3 space-y-2 text-xs">
            <div className="flex justify-between font-mono tabular-nums text-[11px]">
              <span className="text-[var(--qd-text-muted)] font-sans">协议映射 / 接口</span>
              <span className="text-[var(--qd-accent-text)]" data-testid="ticket-native-symbol">
                {normalizedPreview.nativeSymbol} ·{' '}
                {effectiveVenueId === 'paper'
                  ? 'paper-sim (模拟)'
                  : effectiveMarketType === 'FUTURES'
                    ? effectiveVenueId === 'okx'
                      ? 'SWAP'
                      : effectiveVenueId === 'bybit'
                        ? 'linear'
                        : effectiveVenueId === 'binance' &&
                            liveAccountSnapshot?.futuresAccountMode === 'PORTFOLIO_MARGIN'
                          ? 'papi (统一账户)'
                          : 'fapi'
                    : 'spot'}
              </span>
            </div>
            {effectiveMarketType === 'FUTURES' && (
              <div className="flex justify-between font-mono tabular-nums text-[11px]">
                <span className="text-[var(--qd-text-muted)] font-sans">
                  预估占用保证金 ({futuresLeverage}x · {futuresMarginMode === 'CROSS' ? '全仓' : '逐仓'})
                </span>
                <span className="text-[var(--qd-warn)]">
                  {normalizedPreview.estimatedMargin.toLocaleString('en-US', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}{' '}
                  {meta.currency}
                </span>
              </div>
            )}
            <div className="flex justify-between font-mono tabular-nums text-[11px]">
              <span className="text-[var(--qd-text-muted)] font-sans">对齐数量 / 制度</span>
              <span className="text-[var(--qd-text)]">
                {normalizedPreview.normalizedQty} · {normalizedPreview.settlementRule}
              </span>
            </div>
            <div className="flex justify-between font-mono tabular-nums text-[11px]">
              <span className="text-[var(--qd-text-muted)] font-sans">预估佣金+税费</span>
              <span className="text-[var(--qd-text)]">
                {normalizedPreview.totalEstimatedCost.toFixed(2)} {meta.currency}
              </span>
            </div>

            {(effectiveMarketType === 'FUTURES' || accountTotalLeveragePreview.currentTotalLeverage > 0) && (
              <div
                data-testid="account-total-leverage-line"
                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-mono tabular-nums border ${
                  accountTotalLeveragePreview.isHeavyLeverage
                    ? 'bg-amber-500/12 border-amber-500/40 text-amber-300'
                    : 'bg-[var(--qd-surface-elevated)]/60 border-[var(--qd-border)] text-[var(--qd-text-secondary)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-sans">
                    全账户总真实杠杆：当前{' '}
                    <span className="font-mono">
                      {accountTotalLeveragePreview.currentTotalLeverage.toFixed(2)}x
                    </span>{' '}
                    → 下单后预计{' '}
                    <strong className="font-mono">
                      {accountTotalLeveragePreview.projectedTotalLeverage.toFixed(2)}x
                    </strong>
                  </span>
                  {accountTotalLeveragePreview.isHeavyLeverage && (
                    <span className="font-sans text-[10px] font-semibold text-amber-400 shrink-0">
                      重仓提醒 (&gt;2x)
                    </span>
                  )}
                </div>
                <div className="text-[10px] opacity-85 mt-0.5 font-sans">
                  全账户合约总名义 ${accountTotalLeveragePreview.projectedTotalFuturesNotionalUsd.toLocaleString('en-US')} · 可用保证金剩余{' '}
                  <span className="font-mono">
                    ${accountTotalLeveragePreview.remainingAvailableMarginUsd.toLocaleString('en-US', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                </div>
              </div>
            )}

            {freqtradeProtections.alerts.length > 0 && (
              <div data-testid="freqtrade-protections-panel" className="space-y-1.5">
                {freqtradeProtections.alerts.map((alert) => (
                  <div
                    key={alert.guard}
                    className={`rounded-lg px-2.5 py-1.5 text-[11px] border ${
                      alert.level === 'LOCK'
                        ? 'bg-rose-500/12 border-rose-500/40 text-rose-300'
                        : 'bg-amber-500/12 border-amber-500/40 text-amber-300'
                    }`}
                  >
                    <div className="font-semibold flex items-center gap-1">
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                      <span>{alert.title}</span>
                    </div>
                    <p className="text-[10px] opacity-90 mt-0.5 leading-snug">{alert.detail}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-2 border-t border-[var(--qd-border)] flex items-start gap-2">
              {preTradePreview.approved ? (
                <ShieldCheck className="h-4 w-4 text-[var(--qd-up)] shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="h-4 w-4 text-[var(--qd-down)] shrink-0 mt-0.5" />
              )}
              <div className="space-y-1 min-w-0">
                <span
                  className={
                    preTradePreview.approved
                      ? 'text-emerald-300 leading-relaxed block'
                      : 'text-rose-300 leading-relaxed block'
                  }
                >
                  {preTradePreview.approved
                    ? effectiveMarketType === 'FUTURES'
                      ? `事前风控通过（名义敞口 ${preTradePreview.projectedExposurePct.toFixed(1)}% · 总杠杆上限 ${
                          (riskConfig.maxEffectiveLeverage ?? 3) > 0
                            ? `${(riskConfig.maxEffectiveLeverage ?? 3).toFixed(1)}x`
                            : '不限制'
                        }）`
                      : `事前风控通过（敞口 ${preTradePreview.projectedExposurePct.toFixed(1)}% / 上限 ${
                          riskConfig.maxPositionPct > 0 ? `${riskConfig.maxPositionPct}%` : '不限制'
                        }）`
                    : preTradePreview.reason}
                </span>
                {!preTradePreview.approved && onOpenAccountSettings && (
                  <button
                    type="button"
                    data-testid="ticket-goto-account-settings-btn"
                    onClick={onOpenAccountSettings}
                    className="text-[11px] text-[var(--qd-accent-text)] hover:underline font-medium cursor-pointer"
                  >
                    去账号设置调整风控上限 →
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Proactive Spot/Futures Wallet Sufficiency Warning + One-Click Switch */}
          {!ticketBalanceCheck.sufficient && ticketBalanceCheck.warning && (
            <div
              data-testid="ticket-balance-warning"
              className="rounded px-3 py-2 text-xs border bg-amber-500/10 border-amber-500/35 text-amber-200 space-y-1.5"
            >
              <div className="leading-relaxed">{ticketBalanceCheck.warning}</div>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {ticketBalanceCheck.switchSuggestion && (
                  <button
                    type="button"
                    data-testid="ticket-switch-wallet-btn"
                    onClick={() => {
                      const sug = ticketBalanceCheck.switchSuggestion!;
                      const nextPlan = computeExecutableOrderPlan({
                        wallet: walletBalancesContext,
                        requestedMarketType: sug.targetMarketType,
                        currentMarketType: effectiveMarketType,
                        supportsFutures: supportsFuturesTicket,
                        side: sug.targetSide,
                        requestedFuturesAction: sug.targetFuturesAction,
                        entryPrice: effectivePrice,
                        leverage: sug.targetMarketType === 'FUTURES' ? Math.max(2, futuresLeverage) : 1,
                        lotSize:
                          sug.targetMarketType === 'FUTURES' &&
                          meta.assetClass === 'CRYPTO' &&
                          (activeSymbol.startsWith('BTC') || activeSymbol.startsWith('ETH'))
                            ? Math.max(meta.lotSize, 0.001)
                            : meta.lotSize,
                        qtyPrecision: meta.qtyPrecision,
                        contractMultiplier: meta.contractMultiplier,
                        allocationPct: 0.25,
                        maxOrderNotionalUsd: riskConfig.maxOrderNotionalUsdt,
                        minNotionalUsd: getExchangeMinNotionalUsd(activeSymbol, sug.targetMarketType),
                      });
                      setOrderMarketType(nextPlan.resolvedMarketType);
                      if (nextPlan.resolvedFuturesAction) {
                        setFuturesAction(nextPlan.resolvedFuturesAction);
                        setFuturesLeverage(nextPlan.resolvedLeverage);
                      }
                      setSide(nextPlan.resolvedSide);
                      if (nextPlan.quantity > 0) {
                        setQuantityInput(String(nextPlan.quantity));
                      }
                      setFeedback(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-sky-400/50 bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 text-[11px] font-medium transition-colors"
                  >
                    <span>{ticketBalanceCheck.switchSuggestion.label} →</span>
                  </button>
                )}
                {onOpenAccount && (
                  <button
                    type="button"
                    data-testid="ticket-goto-transfer-btn"
                    onClick={() => {
                      const isPm =
                        effectiveExecutionMode === 'LIVE' &&
                        liveAccountSnapshot?.futuresAccountMode === 'PORTFOLIO_MARGIN';
                      onOpenAccount(
                        effectiveMarketType === 'FUTURES'
                          ? isPm
                            ? 'MAIN_PORTFOLIO_MARGIN'
                            : 'MAIN_UMFUTURE'
                          : isPm
                            ? 'PORTFOLIO_MARGIN_MAIN'
                            : 'UMFUTURE_MAIN'
                      );
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-400/45 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-[11px] font-medium transition-colors"
                  >
                    <ArrowLeftRight className="h-3 w-3" />
                    <span>去账户划转 →</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {feedback && (
            <div
              role="status"
              data-testid="order-ticket-feedback"
              data-protection-failed={feedback.protectionFailed ? 'true' : 'false'}
              className={`rounded-xl px-3 py-2.5 text-xs border space-y-2 ${
                feedback.protectionFailed
                  ? 'bg-rose-950/60 border-rose-500/70 text-rose-100'
                  : feedback.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
              }`}
            >
              <div className="leading-relaxed font-medium">{feedback.text}</div>
              {(feedback.entryOrderId ||
                feedback.stopLossOrderId ||
                feedback.takeProfitOrderId ||
                (feedback.protectiveLegs && feedback.protectiveLegs.length > 0)) && (
                <div className="grid grid-cols-1 gap-1 pt-1.5 border-t border-white/10 text-[11px] font-mono">
                  {feedback.entryOrderId && (
                    <div className="flex items-center justify-between">
                      <span className="font-sans opacity-80">主单状态</span>
                      <span className="text-emerald-300">已受理 #{feedback.entryOrderId}</span>
                    </div>
                  )}
                  {(feedback.protectiveLegs ?? []).map((leg, idx) => (
                    <div
                      key={
                        leg.id ||
                        leg.clientAlgoId ||
                        leg.algoId ||
                        leg.exchangeOrderId ||
                        `${leg.kind}-${leg.orderType}-${leg.triggerPrice}-${idx}`
                      }
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="font-sans opacity-80">
                        {leg.kind === 'STOP_LOSS' ? '止损单 (SL)' : '止盈单 (TP)'} @ {leg.triggerPrice}
                      </span>
                      <span
                        className={
                          leg.verifiedOnExchange
                            ? 'text-emerald-300'
                            : leg.status === 'FAILED'
                              ? 'text-rose-300 font-semibold'
                              : 'text-amber-300'
                        }
                      >
                        {leg.verifiedOnExchange
                          ? `Algo #${leg.algoId ?? leg.exchangeOrderId ?? 'OK'}`
                          : leg.status === 'FAILED'
                            ? `失败 (${leg.errorCode ?? leg.httpStatus ?? 'ERR'})`
                            : leg.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {(feedback.protectionFailed || feedback.orderPlan) && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {feedback.protectionFailed && feedback.symbol && feedback.quantity && feedback.entryPrice && (
                    <button
                      type="button"
                      data-testid="feedback-remediate-sl-btn"
                      onClick={() =>
                        setProtectModalTarget({
                          venueId: effectiveVenueId,
                          symbol: feedback.symbol!,
                          positionSide: feedback.direction ?? 'LONG',
                          quantity: feedback.quantity!,
                          leverage: effectiveMarketType === 'FUTURES' ? futuresLeverage : 1,
                          entryPrice: feedback.entryPrice!,
                          markPrice: currentPrice,
                          accountEquityUsd: effectiveAccountEquityUsd,
                          suggestedStopLoss: feedback.stopLossPrice,
                          suggestedTakeProfit: feedback.takeProfitPrice,
                          planId: feedback.planId,
                        })
                      }
                      className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-semibold text-[11px] transition-colors cursor-pointer"
                    >
                      立即手动补挂止损
                    </button>
                  )}
                  {feedback.orderPlan && (
                    <button
                      type="button"
                      data-testid="feedback-inspect-plan-btn"
                      onClick={() => setInspectedPlan(feedback.orderPlan!)}
                      className="px-2.5 py-1 rounded-lg border border-sky-400/50 bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 font-medium text-[11px] transition-colors cursor-pointer"
                    >
                      查看交易计划详情
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Module 4 Physical Account Safety Fuse: Two-Step Confirmation Guardrail for Naked Futures Opening Orders */}
          {effectiveMarketType === 'FUTURES' &&
            (futuresAction === 'OPEN_LONG' || futuresAction === 'OPEN_SHORT') &&
            (!tpSlEnabled || !parsedStopLoss || parsedStopLoss <= 0) && (
              <div
                data-testid="futures-no-sl-guardrail"
                className={`rounded-xl px-3 py-2 text-[11px] border flex items-center justify-between gap-2 ${
                  nakedSlConfirmed
                    ? 'bg-rose-500/14 border-rose-500/45 text-rose-200'
                    : 'bg-amber-500/10 border-amber-500/35 text-amber-300'
                }`}
              >
                <span className="leading-snug">
                  {nakedSlConfirmed
                    ? '🚨 裸仓二次确认已激活：再次点击下方提交按钮将无止损裸奔发送，或点右侧一键补齐止损'
                    : '⚠️ 合约开仓当前未设止损保护（无止损开仓需二次确认），建议开启默认止损或以损定仓'}
                </span>
                <button
                  type="button"
                  data-testid="futures-enable-default-sl-btn"
                  onClick={() => {
                    userClearedSlRef.current = false;
                    setTpSlEnabled(true);
                    setNakedSlConfirmed(false);
                    setFeedback(null);
                    if (effectivePrice > 0) {
                      const slPx = computePresetTpSlPrice({
                        positionSide: futuresAction === 'OPEN_SHORT' ? 'SHORT' : 'LONG',
                        entryPrice: effectivePrice,
                        kind: 'SL',
                        pct: 2.5,
                        precision: meta.precision,
                      });
                      setStopLossInput(slPx.toFixed(meta.precision));
                    }
                  }}
                  className="shrink-0 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-amber-100 font-semibold text-[10px] transition-colors cursor-pointer whitespace-nowrap"
                >
                  开启默认止损
                </button>
              </div>
            )}

          <motion.button
            type="submit"
            disabled={submitting}
            data-testid="submit-order-btn"
            data-solid-cta="true"
            whileHover={{ y: -0.5 }}
            whileTap={{ scale: 0.98 }}
            transition={SPRING_TACTILE}
            className={`w-full py-2.5 px-4 rounded-xl text-sm font-semibold transition-opacity inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer shadow-xs ${
              nakedSlConfirmed
                ? 'bg-amber-600 hover:opacity-92 text-white ring-2 ring-amber-400/60'
                : effectiveMarketType === 'FUTURES'
                  ? futuresAction === 'OPEN_LONG' || futuresAction === 'CLOSE_SHORT'
                    ? 'bg-[var(--qd-up)] hover:opacity-92 text-white'
                    : 'bg-[var(--qd-down)] hover:opacity-92 text-white'
                  : side === 'BUY'
                    ? 'bg-[var(--qd-up)] hover:opacity-92 text-white'
                    : 'bg-[var(--qd-down)] hover:opacity-92 text-white'
            }`}
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>
              {(() => {
                if (submitting) return '正在提交委托...';
                const isLive = isLiveWorkspace;
                if (effectiveMarketType === 'FUTURES') {
                  const actText =
                    futuresAction === 'OPEN_LONG'
                      ? `开多 ${futuresLeverage}x`
                      : futuresAction === 'OPEN_SHORT'
                        ? `开空 ${futuresLeverage}x`
                        : futuresAction === 'CLOSE_LONG'
                          ? '平多'
                          : '平空';
                  if (nakedSlConfirmed) {
                    return isLive
                      ? `⚠️ 二次确认裸仓发送真实合约${actText} ${activeSymbol}`
                      : `⚠️ 二次确认裸仓模拟合约${actText} ${activeSymbol}`;
                  }
                  return isLive
                    ? `发送真实 API 合约${actText} ${activeSymbol}`
                    : `确认模拟合约${actText} ${activeSymbol}`;
                }
                return isLive
                  ? side === 'BUY'
                    ? `发送真实 API 买入 ${activeSymbol}`
                    : `发送真实 API 卖出 ${activeSymbol}`
                  : side === 'BUY'
                    ? `确认模拟买入 ${activeSymbol}`
                    : `确认模拟卖出 ${activeSymbol}`;
              })()}
            </span>
          </motion.button>

          {/* Active Symbol Position Summary (Strictly Isolated by Workspace Mode) */}
          {(() => {
            if (isLiveWorkspace) {
              if (!showLiveAccount || !liveAccountSnapshot) {
                return (
                  <div
                    className="pt-3 border-t border-[var(--qd-border)] space-y-1.5 text-xs"
                    data-testid="active-position-card"
                  >
                    <div className="font-semibold text-[var(--qd-text-secondary)]">
                      {activeSymbol} 实盘头寸
                    </div>
                    <p className="text-[11px] text-[var(--qd-text-muted)]">
                      连接交易所 API 后将自动同步该标的实盘头寸与成本均价。
                    </p>
                  </div>
                );
              }
              const totalQty = activePositionSummary.quantity;
              const totalUsd = activePositionSummary.marketValueUsd;
              const hasEarn = activePositionSummary.hasEarn;
              const costPx = activePositionSummary.costPrice;
              const uPnlUsd = activePositionSummary.unrealizedPnlUsd;
              const uPnlPct = activePositionSummary.unrealizedPnlPct;

              return (
                <div className="pt-3 border-t border-[#1D2029] space-y-2 text-xs" data-testid="active-position-card">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-neutral-300">
                      {activeSymbol} 实盘头寸
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          startEditCost(activeSymbol, costPx ?? currentPrice);
                          setBlotterTab('fills');
                        }}
                        className="text-[10px] text-amber-300 hover:text-amber-200 underline"
                      >
                        校准成本
                      </button>
                      <span className="text-[10px] font-mono text-emerald-400">
                        {liveAccountSnapshot.venueId.toUpperCase()}
                      </span>
                    </div>
                  </div>
                  {totalQty > 0 ? (
                    <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
                      {activePositionSummary.isFuturesPosition && (
                        <div className="flex items-center justify-between pb-1 border-b border-[#1D2029]/70 font-sans">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                activePositionSummary.futuresSide === 'SHORT'
                                  ? 'bg-rose-500/20 text-rose-300'
                                  : 'bg-emerald-500/20 text-[#0ECB81]'
                              }`}
                            >
                              永续{activePositionSummary.futuresSide === 'SHORT' ? '做空' : '做多'}{' '}
                              {activePositionSummary.futuresLeverage ?? 1}x
                            </span>
                            <span className="font-mono text-[11px] text-neutral-300">
                              {activePositionSummary.futuresSymbol}
                            </span>
                          </span>
                          {activePositionSummary.liquidationPrice ? (
                            <span className="text-[10px] text-amber-300 font-mono">
                              强平 $
                              {fmtPrice(
                                activePositionSummary.liquidationPrice,
                                getSymbolMeta(activePositionSummary.futuresSymbol ?? activeSymbol).precision
                              )}
                            </span>
                          ) : null}
                        </div>
                      )}
                      <div className="flex justify-between">
                        <span className="text-neutral-500 font-sans">
                          {activePositionSummary.isFuturesPosition ? '合约持仓数量' : '实盘持有数量'}
                        </span>
                        <span className="text-neutral-200">
                          {totalQty >= 100
                            ? totalQty.toLocaleString('en-US', { maximumFractionDigits: 4 })
                            : totalQty > 0 && totalQty < 0.0001
                              ? totalQty.toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
                              : totalQty.toFixed(totalQty < 0.01 ? 6 : 4)}{' '}
                          {activePositionSummary.baseAsset}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-neutral-500 font-sans">
                          {activePositionSummary.isFuturesPosition ? '开仓均价' : '持仓成本均价'}
                        </span>
                        <span className={costPx ? 'text-amber-300 font-medium' : 'text-neutral-500'}>
                          {costPx ? fmtPrice(costPx) : '未查到成交(点校准)'}
                        </span>
                      </div>
                      {uPnlUsd !== null && uPnlPct !== null && (
                        <div className="flex justify-between">
                          <span className="text-neutral-500 font-sans">
                            {activePositionSummary.isFuturesPosition ? '未实现盈亏' : '浮动盈亏'}
                          </span>
                          <span className={uPnlUsd >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}>
                            {uPnlUsd >= 0 ? '+' : ''}${uPnlUsd.toFixed(2)} (
                            {uPnlPct >= 0 ? '+' : ''}
                            {uPnlPct.toFixed(2)}%)
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between">
                        <span className="text-neutral-500 font-sans">
                          {activePositionSummary.isFuturesPosition ? '合约名义价值' : '折合估值'}
                        </span>
                        <span className="text-white font-semibold">
                          {totalUsd > 0 && totalUsd < 0.01
                            ? '< $0.01'
                            : `$${totalUsd.toLocaleString('en-US', {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}`}
                        </span>
                      </div>
                      <div className="flex justify-between items-center pt-0.5">
                        <span className="text-neutral-500 font-sans">历史加减仓记录</span>
                        <button
                          type="button"
                          onClick={() => setBlotterTab('fills')}
                          className="font-sans text-sky-400 hover:text-sky-300 underline"
                        >
                          {anchoredPositionFills.length} 笔 · 查看明细
                        </button>
                      </div>
                      {activePositionSummary.hasUntrackedQtyGap &&
                        !activeManualCost &&
                        activePositionSummary.tradeCoveredQty !== null && (
                          <p className="text-[10px] text-amber-300/90 font-sans">
                            撮合仅覆盖 {Number(activePositionSummary.tradeCoveredQty.toFixed(2))}/
                            {Number(totalQty.toFixed(2))}，其余可能来自闪兑/划转，可点「校准成本」对齐币安 App 价格。
                          </p>
                        )}
                      {hasEarn && (
                        <p className="text-[10px] text-amber-300/90 font-sans">
                          含活期理财 ({`LD${activePositionSummary.baseAsset}`}) 余额，现货卖出前需先在币安赎回至现货钱包。
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <p className="text-[11px] text-neutral-500">
                        当前 {liveAccountSnapshot.venueId.toUpperCase()} 实盘账户未持有{' '}
                        {activePositionSummary.baseAsset}。
                      </p>
                      {anchoredPositionFills.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setBlotterTab('fills')}
                          className="text-[11px] text-amber-300 hover:text-amber-200 underline"
                        >
                          查看历史 {anchoredPositionFills.length} 笔买卖记录
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            const symPos = positions.find((p) => p.symbol === activeSymbol);
            const effectiveCost = activePositionSummary.costPrice;
            const unrealized = activePositionSummary.unrealizedPnlUsd ?? 0;
            const unrealizedPct = activePositionSummary.unrealizedPnlPct ?? 0;
            return (
              <div className="pt-3 border-t border-[#1D2029] space-y-2 text-xs" data-testid="active-position-card">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-neutral-300">
                    {activeSymbol} 当前头寸
                  </span>
                  {symPos && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          startEditCost(activeSymbol, effectiveCost ?? currentPrice);
                          setBlotterTab('fills');
                        }}
                        className="text-[11px] text-amber-300 hover:text-amber-200 underline"
                      >
                        校准成本
                      </button>
                      <button
                        type="button"
                        onClick={() => onClosePosition(activeSymbol)}
                        className="text-[11px] text-rose-400 hover:text-rose-300 underline"
                      >
                        一键全平
                      </button>
                    </div>
                  )}
                </div>
                {symPos ? (
                  <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
                    <div className="flex justify-between">
                      <span className="text-neutral-500 font-sans">持仓数量</span>
                      <span className="text-neutral-200">
                        {meta.lotSize >= 1
                          ? symPos.quantity.toFixed(0)
                          : symPos.quantity.toFixed(Math.max(meta.qtyPrecision, 3))}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-neutral-500 font-sans">持仓成本均价</span>
                      <span className="text-amber-300 font-medium">
                        {effectiveCost ? fmtPrice(effectiveCost) : fmtPrice(symPos.avgEntryPrice)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-neutral-500 font-sans">浮动盈亏</span>
                      <span
                        className={unrealized >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}
                      >
                        {unrealized >= 0 ? '+' : ''}
                        {unrealized.toFixed(2)} {meta.currency} ({unrealizedPct >= 0 ? '+' : ''}
                        {unrealizedPct.toFixed(2)}%)
                      </span>
                    </div>
                    <div className="flex justify-between items-center pt-0.5">
                      <span className="text-neutral-500 font-sans">历史加减仓记录</span>
                      <button
                        type="button"
                        onClick={() => setBlotterTab('fills')}
                        className="font-sans text-sky-400 hover:text-sky-300 underline"
                      >
                        {anchoredPositionFills.length} 笔 · 查看明细
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-neutral-500">
                    当前未持有 {activeSymbol}，通过统一适配层可直接路由至 {normalizedPreview.venueName}。
                  </p>
                )}
              </div>
            );
          })()}
        </form>
                </motion.div>
              )}
            </AnimatePresence>
              );
              if (immersiveMode && immersiveRightPanel !== null && immersiveDockHost) {
                return createPortal(rightDockBody, immersiveDockHost);
              }
              return sidebarLayout.rightCollapsed && isXlViewport ? null : rightDockBody;
            })()}
          </motion.div>
        )}
      </aside>
      );

      if (isXlViewport) {
        return (
          <div
            data-testid="terminal-workbench-grid"
            data-workspace-mode={workspaceMode}
            data-left-collapsed={sidebarLayout.leftCollapsed ? 'true' : 'false'}
            data-right-collapsed={sidebarLayout.rightCollapsed ? 'true' : 'false'}
            data-chart-split-pct={String(getEffectiveChartSplitPct(sidebarLayout))}
            className={`w-full shrink-0 p-2.5 overflow-hidden ${
              workspaceMode === 'PAPER'
                ? 'h-[calc(100vh-96px)] max-h-[calc(100vh-96px)]'
                : 'h-[calc(100vh-54px)] max-h-[calc(100vh-54px)]'
            } min-h-[600px]`}
          >
            <Group orientation="horizontal" className="h-full w-full">
              <Panel
                id="watchlist"
                panelRef={leftPanelRef}
                collapsible
                collapsedSize={LEFT_SIDEBAR_COLLAPSED_PX}
                minSize={LEFT_SIDEBAR_MIN_PX}
                maxSize={LEFT_SIDEBAR_MAX_PX}
                defaultSize={
                  initialSidebarLayoutRef.current.leftCollapsed
                    ? LEFT_SIDEBAR_COLLAPSED_PX
                    : getEffectiveLeftWidthPx(initialSidebarLayoutRef.current)
                }
                groupResizeBehavior="preserve-pixel-size"
                onResize={(panelSize) => {
                  const collapsed =
                    leftPanelRef.current?.isCollapsed() ??
                    panelSize.inPixels <= LEFT_SIDEBAR_COLLAPSED_PX + 12;
                  setSidebarLayout((prev) => {
                    if (collapsed) {
                      return prev.leftCollapsed ? prev : { ...prev, leftCollapsed: true };
                    }
                    const nextPx = clampNumber(
                      panelSize.inPixels,
                      LEFT_SIDEBAR_MIN_PX,
                      LEFT_SIDEBAR_MAX_PX,
                      LEFT_SIDEBAR_EXPANDED_PX
                    );
                    if (!prev.leftCollapsed && prev.leftWidthPx === nextPx) return prev;
                    return { ...prev, leftCollapsed: false, leftWidthPx: nextPx };
                  });
                }}
                className="min-w-0 min-h-0 flex flex-col"
              >
                {leftWatchlistAside}
              </Panel>

              <ResizableSplitter
                axis="horizontal"
                id="splitter-left"
                testId="splitter-left"
                ariaLabel="拖拽调整左侧自选栏宽度"
                title="拖拽调整左侧自选栏宽度 · 双击恢复默认"
                onDoubleClick={handleResetLeftWidth}
              />

              <Panel id="center" minSize={460} className="min-w-0 min-h-0 flex flex-col">
                <section className="qd-panel rounded-2xl overflow-hidden flex flex-col min-w-0 min-h-0 h-full border">
                  {centerHeaderBar}
                  <Group orientation="vertical" className="flex-1 min-h-0">
                    <Panel
                      id="chart"
                      panelRef={chartPanelRef}
                      defaultSize={`${getEffectiveChartSplitPct(initialSidebarLayoutRef.current)}%`}
                      minSize={`${CHART_SPLIT_MIN_PCT}%`}
                      maxSize={`${CHART_SPLIT_MAX_PCT}%`}
                      onResize={(panelSize) => {
                        const pct = clampNumber(
                          panelSize.asPercentage,
                          CHART_SPLIT_MIN_PCT,
                          CHART_SPLIT_MAX_PCT,
                          DEFAULT_CHART_SPLIT_PCT
                        );
                        setSidebarLayout((prev) =>
                          prev.chartSplitPct === pct ? prev : { ...prev, chartSplitPct: pct }
                        );
                      }}
                      className="min-h-0 flex flex-col"
                    >
                      {centerChartBlock}
                    </Panel>

                    <ResizableSplitter
                      axis="vertical"
                      id="splitter-chart-blotter"
                      testId="splitter-chart-blotter"
                      ariaLabel="拖拽调整 K 线图与底部持仓栏高度比例"
                      title="拖拽调整 K 线图与底部持仓栏高度比例 · 双击恢复默认"
                      onDoubleClick={handleResetChartSplit}
                    />

                    <Panel
                      id="blotter"
                      panelRef={blotterPanelRef}
                      defaultSize={`${100 - getEffectiveChartSplitPct(initialSidebarLayoutRef.current)}%`}
                      minSize={`${100 - CHART_SPLIT_MAX_PCT}%`}
                      className="min-h-0 flex flex-col"
                    >
                      {centerBlotterBlock}
                    </Panel>
                  </Group>
                </section>
              </Panel>

              <ResizableSplitter
                axis="horizontal"
                id="splitter-right"
                testId="splitter-right"
                ariaLabel="拖拽调整右侧下单与盯盘栏宽度"
                title="拖拽调整右侧下单与盯盘栏宽度 · 双击恢复默认"
                onDoubleClick={handleResetRightWidth}
              />

              <Panel
                id="right-dock"
                panelRef={rightPanelRef}
                collapsible
                collapsedSize={RIGHT_SIDEBAR_COLLAPSED_PX}
                minSize={RIGHT_SIDEBAR_MIN_PX}
                maxSize={RIGHT_SIDEBAR_MAX_PX}
                defaultSize={
                  initialSidebarLayoutRef.current.rightCollapsed
                    ? RIGHT_SIDEBAR_COLLAPSED_PX
                    : getEffectiveRightWidthPx(initialSidebarLayoutRef.current)
                }
                groupResizeBehavior="preserve-pixel-size"
                onResize={(panelSize) => {
                  const collapsed =
                    rightPanelRef.current?.isCollapsed() ??
                    panelSize.inPixels <= RIGHT_SIDEBAR_COLLAPSED_PX + 12;
                  setSidebarLayout((prev) => {
                    if (collapsed) {
                      return prev.rightCollapsed ? prev : { ...prev, rightCollapsed: true };
                    }
                    const nextPx = clampNumber(
                      panelSize.inPixels,
                      RIGHT_SIDEBAR_MIN_PX,
                      RIGHT_SIDEBAR_MAX_PX,
                      RIGHT_SIDEBAR_EXPANDED_PX
                    );
                    if (!prev.rightCollapsed && prev.rightWidthPx === nextPx) return prev;
                    return { ...prev, rightCollapsed: false, rightWidthPx: nextPx };
                  });
                }}
                className="min-w-0 min-h-0 flex flex-col"
              >
                {rightDockAside}
              </Panel>
            </Group>
          </div>
        );
      }

      return (
        <div
          data-testid="terminal-workbench-grid"
          data-workspace-mode={workspaceMode}
          data-left-collapsed={sidebarLayout.leftCollapsed ? 'true' : 'false'}
          data-right-collapsed={sidebarLayout.rightCollapsed ? 'true' : 'false'}
          className="qd-workbench-grid flex-1 min-h-0"
        >
          {leftWatchlistAside}
          <section
            className={`qd-panel overflow-hidden flex-col min-w-0 min-h-0 border-x-0 border-t-0 ${
              mobileSection === 'chart' || mobileSection === 'blotter' ? 'flex' : 'hidden'
            }`}
          >
            {centerHeaderBar}
            {centerChartBlock}
            {centerBlotterBlock}
          </section>
          {rightDockAside}
        </div>
      );
      })()}

      <RadarStrategyConfigDrawer
        open={strategyDrawerOpen}
        onClose={() => setStrategyDrawerOpen(false)}
        activeSymbol={activeSymbol}
        scanTimeframe={radarTimeframe}
        deploymentStore={deploymentStore}
        onChangeDeploymentStore={handleChangeDeploymentStore}
        onOpenBacktestLab={(presetId) => onOpenBacktestWithPreset?.(presetId)}
      />

      {immersiveMode && (
        <ImmersiveChartOverlay
          activeSymbol={activeSymbol}
          activeTimeframe={activeTimeframe}
          tickers={tickers}
          candles={candles}
          backtestPreview={backtestPreview}
          strategyConfig={strategyConfig}
          sentimentEvents={sentimentEvents}
          positionCostPrice={activePositionSummary.costPrice}
          positionQty={activePositionSummary.quantity}
          positionFills={anchoredPositionFills}
          positionCostSource={activePositionSummary.costSource}
          favorites={favorites}
          activeIndicators={activeIndicators}
          onToggleIndicator={onToggleIndicator}
          showMaLines={showMaLines}
          showMarkers={showMarkers}
          showIctLayer={showIctLayer}
          showSentimentLayer={showSentimentLayer}
          brushMode={brushMode}
          selectedRegion={selectedRegion}
          aiPluginOpen={aiPluginOpen}
          modelPreset={aiModelPreset}
          externalPrompt={externalAiPrompt}
          selectedEventId={selectedEventId}
          inspectedCandleTime={inspectedCandleTime}
          pinnedPriceLevel={pinnedPriceLevel}
          radarPlanProjection={
            effectiveProjectedPlan && effectiveProjectedPlan.symbol === activeSymbol
              ? effectiveProjectedPlan
              : null
          }
          onClearRadarPlanProjection={() => setProjectedPlan(null)}
          priceAlerts={priceAlerts}
          onAddPriceAlert={(price, condition) =>
            handleAddPriceAlert({
              symbol: activeSymbol,
              targetPrice: price,
              condition,
              source: 'CHART_CTX',
            })
          }
          onDeletePriceAlert={handleDeletePriceAlert}
          cmeReferencePrice={overlayVerdict.cmeReferencePrice ?? null}
          drawingsBySymbol={chartDrawingsBySymbol}
          onChangeDrawingsBySymbol={handleChangeChartDrawings}
          onSelectSymbol={handleSelectSymbolWithDefaultQty}
          onCycleSymbol={handleCycleSymbol}
          onSelectTimeframe={onSelectTimeframe}
          onOpenIndicators={() => setIndicatorModalOpen(true)}
          onToggleBrushMode={() => setBrushMode((v) => !v)}
          onSelectRegion={handleSelectRegionFromChart}
          onExitBrushMode={() => setBrushMode(false)}
          onChangeModelPreset={onChangeAiModelPreset}
          onToggleAiPlugin={() => setAiPluginOpen((v) => !v)}
          onSelectEvent={setSelectedEventId}
          onInspectCandle={setInspectedCandleTime}
          onAskAboutCandle={handleAskAboutCandle}
          onPinPriceLevel={setPinnedPriceLevel}
          onOpenQuickSwitcher={() => setQuickSwitcherOpen(true)}
          onAnalyzeEventAndExit={(ev) => {
            setSelectedEventId(ev.id);
            setBlotterTab('sentiment');
            setImmersiveMode(false);
            onAnalyzeSentimentEvent(ev);
          }}
          takeProfitPrice={activeChartTpPrice}
          stopLossPrice={activeChartSlPrice}
          openOrders={activeOpenOrders}
          marketType={effectiveMarketType}
          executionMode={effectiveExecutionMode}
          defaultOrderQty={
            Number.isFinite(parsedQty) && parsedQty > 0
              ? normalizedPreview.normalizedQty
              : meta.lotSize
          }
          hasActivePosition={hasActiveChartPosition}
          activePositionSide={activeChartPositionSide}
          onChartQuickOrder={(intent) => {
            setRightDockTab('order');
            setImmersiveRightPanel('order');
            handleChartQuickOrder(intent);
          }}
          activeRightPanel={immersiveRightPanel}
          radarBadgeCount={denoisedRadarBadgeCount}
          onToggleRightPanel={handleToggleImmersivePanel}
          onSelectRightPanel={handleSelectImmersivePanel}
          onCloseRightPanel={() => setImmersiveRightPanel(null)}
          onDockHostRef={setImmersiveDockHost}
          rightDockWidthPx={getEffectiveImmersiveRightWidthPx(sidebarLayout)}
          onChangeRightDockWidthPx={handleChangeImmersiveRightWidthPx}
          onExit={() => setImmersiveMode(false)}
        />
      )}

      <ChartAiCopilotPlugin
        open={aiPluginOpen}
        symbol={activeSymbol}
        symbolName={meta.name}
        timeframe={activeTimeframe}
        precision={meta.precision}
        currency={meta.currency}
        candles={candles}
        strategyConfig={strategyConfig}
        ictAnalysis={backtestPreview.ictAnalysis}
        sentimentEvents={sentimentEvents}
        positionCostPrice={activePositionSummary.costPrice}
        positionQty={activePositionSummary.quantity}
        positionFills={anchoredPositionFills}
        activeIndicators={activeIndicators}
        inspectedCandleTime={inspectedCandleTime}
        selectedRegion={selectedRegion}
        brushMode={brushMode}
        pinnedPriceLevel={pinnedPriceLevel}
        modelPreset={aiModelPreset}
        externalPrompt={externalAiPrompt}
        onChangeModelPreset={onChangeAiModelPreset}
        onToggleBrushMode={() => setBrushMode((v) => !v)}
        onClearInspectedCandle={() => setInspectedCandleTime(null)}
        onClearSelectedRegion={() => setSelectedRegion(null)}
        onPinPriceLevel={setPinnedPriceLevel}
        onClose={() => setAiPluginOpen(false)}
      />

      <IndicatorSelectorModal
        open={indicatorModalOpen}
        activeIndicators={activeIndicators}
        onToggleIndicator={onToggleIndicator}
        onResetDefaults={onResetIndicators}
        onClose={() => setIndicatorModalOpen(false)}
      />

      <SymbolQuickSwitcher
        open={quickSwitcherOpen}
        activeSymbol={activeSymbol}
        catalogSymbols={catalogSymbols}
        tickers={tickers}
        positions={positions}
        favorites={favorites}
        recentSymbols={recentSymbols}
        onSelectSymbol={handleSelectSymbolWithDefaultQty}
        onSelectRemoteHit={handlePickRemoteHit}
        onToggleFavorite={handleToggleFavorite}
        onClose={() => setQuickSwitcherOpen(false)}
      />

      {/* Lightweight Non-Blocking Price Alert & Critical Risk Toast (auto-dismisses after 7s) */}
      <AnimatePresence>
        {liveAlertToast && (
          <motion.div
            key={liveAlertToast.id}
            data-testid="live-alert-toast"
            role="status"
            initial={{ opacity: 0, x: 24, scale: 0.96 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 18, scale: 0.97 }}
            transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
            className={`qd-glass-popover fixed z-50 top-14 left-3 right-3 sm:left-auto sm:right-4 sm:w-80 rounded-2xl p-3.5 text-xs space-y-2 ${
              liveAlertToast.kind === 'RADAR_RISK' || liveAlertToast.kind === 'ORDER_GUARDIAN'
                ? 'border-[var(--qd-down)]/50'
                : 'border-[var(--qd-warn)]/50'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--qd-text)]">
                {liveAlertToast.kind === 'RADAR_RISK' || liveAlertToast.kind === 'ORDER_GUARDIAN' ? (
                  <Radar className="h-3.5 w-3.5 text-[var(--qd-down)] shrink-0" />
                ) : (
                  <Bell className="h-3.5 w-3.5 text-[var(--qd-warn)] shrink-0" />
                )}
                <span>{liveAlertToast.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setLiveAlertToast(null)}
                aria-label="关闭提醒通知"
                className="text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="text-[11px] text-[var(--qd-text-secondary)] leading-relaxed">
              {liveAlertToast.detail}
            </p>
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  handleSelectSymbolWithDefaultQty(liveAlertToast.symbol);
                  openRightDockTab('radar');
                  setLiveAlertToast(null);
                }}
                className="qd-card-surface px-2.5 py-1 rounded-lg text-[11px] text-[var(--qd-text)] cursor-pointer"
              >
                看图
              </button>
              {liveAlertToast.cancelOrderId && (
                <button
                  type="button"
                  onClick={() => {
                    handleCancelOrderById(liveAlertToast.cancelOrderId!);
                    setLiveAlertToast(null);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-[var(--qd-down)] hover:opacity-90 text-[11px] font-medium text-white transition-opacity cursor-pointer"
                >
                  一键撤单
                </button>
              )}
              {liveAlertToast.targetPrice && (
                <button
                  type="button"
                  data-solid-cta="true"
                  onClick={() => {
                    openRightDockTab('order');
                    handleApplyRadarPrefill({
                      id: `toast-${liveAlertToast.id}`,
                      symbol: liveAlertToast.symbol,
                      side: liveAlertToast.side ?? 'BUY',
                      orderType: 'LIMIT',
                      limitPrice: liveAlertToast.targetPrice!,
                      badge:
                        liveAlertToast.kind === 'RADAR_RISK'
                          ? '风控减仓'
                          : liveAlertToast.kind === 'PROFIT_PROTECT'
                            ? '浮盈锁利'
                            : liveAlertToast.kind === 'STRIKE_ZONE'
                              ? '击球区挂单'
                              : '触价提醒带入',
                      reason: liveAlertToast.detail,
                    });
                    setLiveAlertToast(null);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-[var(--qd-accent)] hover:bg-[var(--qd-accent-hover)] text-[11px] font-medium text-white transition-colors cursor-pointer"
                >
                  预填下单
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <BindStrategyModal
        target={bindModalTarget}
        defaultTimeframe={activeTimeframe}
        defaultStrategyMode={strategyConfig.strategyMode ?? 'MA_ONLY'}
        onClose={() => setBindModalTarget(null)}
        onSave={async (record) => {
          if (onUpsertProvenance) {
            await onUpsertProvenance(record);
          }
          setLiveAlertToast({
            id: `bind-${record.id}-${Date.now()}`,
            kind: 'PRICE_ALERT',
            symbol: record.symbol,
            title: `已绑定策略监护 · ${record.symbol}`,
            detail: `锁定 ${record.boundTimeframe} · ${SHORT_STRATEGY_LABELS[record.strategyMode]}，系统将持续独立监测是否失效。`,
          });
        }}
      />
      <ProtectPositionModal
        target={protectModalTarget}
        onClose={() => setProtectModalTarget(null)}
        onProtected={(res) => {
          setFeedback({ ok: true, text: res.message });
          setLiveAlertToast({
            id: `protect-${res.symbol}-${Date.now()}`,
            kind: 'PRICE_ALERT',
            symbol: res.symbol,
            title: `🛡️ 条件保护单已生效 · ${res.symbol}`,
            detail: res.message,
          });
          onSyncLiveAccount(res.venueId);
          void onRefreshOrderPlans?.();
        }}
      />
      <TradePlanDetailModal
        plan={inspectedPlan}
        onClose={() => setInspectedPlan(null)}
        onOpenProtectModal={(plan) => {
          setInspectedPlan(null);
          setProtectModalTarget({
            venueId: plan.venueId,
            symbol: plan.symbol,
            positionSide: plan.direction,
            quantity: plan.filledQuantity > 0 ? plan.filledQuantity : plan.totalTargetQuantity,
            leverage: plan.leverage,
            entryPrice: plan.plannedEntryPrice,
            markPrice: tickerPriceMap[plan.symbol] ?? plan.plannedEntryPrice,
            accountEquityUsd: effectiveAccountEquityUsd,
            suggestedStopLoss: plan.plannedStopLoss,
            suggestedTakeProfit: plan.plannedTp1,
            planId: plan.planId,
          });
        }}
        onRefreshReconcile={() => {
          onSyncLiveAccount(effectiveVenueId);
          void onRefreshOrderPlans?.();
        }}
      />
    </div>
  );
}
