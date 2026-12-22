import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Crosshair,
  Eye,
  EyeOff,
  Flame,
  ListFilter,
  Loader2,
  Pause,
  Play,
  Radar,
  RefreshCw,
  RotateCcw,
  Send,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  EASE_OUT_EXPO,
  SPRING_TACTILE,
} from './ui/motion-primitives';
import {
  buildProjectionFromRadarSignal,
  buildWatchAlertsFromAnomalySignal,
  computeAlertDistancePct,
  isSignalActionableForOrder,
  resolveSignalActionability,
} from '../quant/priceAlerts';
import {
  computeNextUsMarketCloseEpochSec,
  formatBeijingTime,
} from '../quant/alertTimeAndRules';
import { countActiveRadarBadgeSignals } from '../quant/radarEngine';
import { getSymbolMeta } from '../quant/marketGenerator';
import {
  resolveDeployedStrategyForScan,
  resolveEffectiveRiskBudgetPct,
  type StrategyDeploymentStore,
} from '../quant/strategies/deploymentStore';
import { benchmarkAllStrategies } from '../quant/strategies/benchmark';
import { buildSymbolQuantTelemetry } from '../quant/quantTelemetry';
import {
  RADAR_BUCKET_META,
  RADAR_BUCKET_ORDER,
  evaluateOpportunityQuality,
} from '../quant/opportunityLifecycle';
import type {
  AlertTriggerEvent,
  AlertWorkerHealthSnapshot,
  Candle,
  ChartPriceAlert,
  ChartRadarPlanProjection,
  MarketTicker,
  NotificationChannelRuntimeStatus,
  OrderGuardianAlert,
  PriceAlertConfirmMode,
  PriceAlertSessionFilter,
  RadarBucketCategory,
  RadarScanResult,
  RadarSignalItem,
  RadarTicketPrefill,
  SymbolId,
  SymbolQuantTelemetry,
  TargetDerivationKind,
  Timeframe,
} from '../quant/types';
import { cn } from '../lib/utils';
import { MarketEnvironmentFilterPanel } from './MarketEnvironmentFilterPanel';
import { ScenarioDecisionCard } from './ScenarioDecisionCard';
import {
  inferSignalMarketType,
  validateExecutableRadarSignal,
  type ExecutionStyle,
  type HoldingIntent,
  type ScenarioDecisionSnapshot,
} from '../quant/scenarioDecision';

interface RightRadarAlertsDockProps {
  activeSymbol: SymbolId;
  activeTimeframe: Timeframe;
  activeChartCandles?: Candle[];
  currentPrice: number;
  precision: number;
  currency: string;
  effectiveEquityUsd?: number;
  tickers: Record<SymbolId, MarketTicker>;
  scanResult: RadarScanResult | null;
  scanning: boolean;
  autoScanEnabled: boolean;
  scanTimeframe: Timeframe;
  syncChartTimeframe: boolean;
  soundEnabled: boolean;
  monitoredSymbols: SymbolId[];
  availableSymbols: Array<{ symbol: SymbolId; name: string; isHeld: boolean }>;
  projectedPlan: ChartRadarPlanProjection | null;
  radarPlanLayerEnabled: boolean;
  priceAlerts: ChartPriceAlert[];
  serverAlertEvents?: AlertTriggerEvent[];
  workerHealth?: AlertWorkerHealthSnapshot | null;
  notificationRuntimeStatus?: NotificationChannelRuntimeStatus | null;
  orderGuardianAlerts?: OrderGuardianAlert[];
  studyAlertCount: number;
  deploymentStore?: StrategyDeploymentStore;
  onOpenStrategyDrawer?: () => void;
  onJumpToBacktestPreset?: (presetId?: string) => void;
  onToggleAutoScan: () => void;
  onToggleSyncChartTimeframe: () => void;
  onChangeScanTimeframe: (tf: Timeframe) => void;
  onToggleSound: () => void;
  onToggleSymbol: (sym: SymbolId) => void;
  onScanNow: () => void;
  onProjectPlan: (plan: ChartRadarPlanProjection | null) => void;
  onSelectFeedSignal: (signal: RadarSignalItem) => void;
  onApplyPrefill: (prefill: RadarTicketPrefill) => void;
  onAskAiAboutSignal: (symbol: SymbolId, prompt: string) => void;
  onAddPriceAlert: (input: {
    symbol: SymbolId;
    targetPrice: number;
    condition?: 'ABOVE' | 'BELOW';
    label?: string;
    requireReversalConfirm?: boolean;
    confirmMode?: PriceAlertConfirmMode;
    expiresAt?: number | null;
    sessionFilter?: PriceAlertSessionFilter;
  }) => void;
  onCreatePlanAlerts: (plan: ChartRadarPlanProjection) => number;
  onDeletePriceAlert: (alertId: string) => void;
  onTogglePriceAlertEnabled?: (alertId: string, enabled: boolean) => void;
  onRearmPriceAlert: (alertId: string) => void;
  onAlertToOrder: (alert: ChartPriceAlert) => void;
  onOpenAlertPushSettings?: () => void;
  onCancelOrderById?: (orderId: string) => void;
  cancelingOrderId?: string | null;
  onJumpToSymbol: (symbol: SymbolId) => void;
  onTriggerStudyReminder: () => void;
  /** Unified Batch 1 Scenario Decision Card props (shared across Radar, K-Line sidebar & Order Preview) */
  scenarioDecision?: ScenarioDecisionSnapshot;
  selectedScenarioStyle?: ExecutionStyle;
  onSelectScenarioStyle?: (style: ExecutionStyle) => void;
  scenarioHoldingIntent?: HoldingIntent;
  onSelectScenarioHoldingIntent?: (intent: HoldingIntent) => void;
  onHighlightScenarioZone?: (decision: ScenarioDecisionSnapshot) => void;
  onCreateScenarioReturnAlert?: (decision: ScenarioDecisionSnapshot) => void;
  onPrefillFromScenarioDecision?: (decision: ScenarioDecisionSnapshot, asIndependentIdea?: boolean) => void;
  onOpenScenarioExitProtection?: (decision: ScenarioDecisionSnapshot) => void;
}

const RADAR_TFS: Timeframe[] = ['15m', '1h', '4h', '1d'];

function fmtPx(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '—';
  return price.toLocaleString('en-US', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}

function getKindMeta(kind: RadarSignalItem['kind']) {
  switch (kind) {
    case 'REDUCE_RISK':
      return { label: '持仓减仓', cls: 'text-[var(--qd-down)]', bg: 'bg-[var(--qd-down-soft)]' };
    case 'PROFIT_PROTECT':
      return { label: '浮盈锁利', cls: 'text-[var(--qd-warn)]', bg: 'bg-[var(--qd-warn-soft)]' };
    case 'SHORT_OPPORTUNITY':
      return { label: '做空机会', cls: 'text-[var(--qd-down)]', bg: 'bg-[var(--qd-down-soft)]' };
    case 'LONG_OPPORTUNITY':
      return { label: '做多机会', cls: 'text-[var(--qd-up)]', bg: 'bg-[var(--qd-up-soft)]' };
    case 'ADD_ZONE_READY':
      return { label: '回调低吸', cls: 'text-[var(--qd-accent-text)]', bg: 'bg-[var(--qd-accent-soft)]' };
    default:
      return { label: '异动观察', cls: 'text-[var(--qd-warn)]', bg: 'bg-[var(--qd-warn-soft)]' };
  }
}

function getTargetSourceLabel(source?: TargetDerivationKind): string | null {
  if (source === 'MARKET_STRUCTURE') return '市场结构';
  if (source === 'ATR_VOLATILITY') return 'ATR波动推演';
  if (source === 'MATHEMATICAL_RR') return '数学参考';
  return null;
}

export function RightRadarAlertsDock({
  activeSymbol,
  activeTimeframe,
  activeChartCandles,
  currentPrice,
  precision,
  currency,
  effectiveEquityUsd = 10000,
  tickers,
  scanResult,
  scanning,
  autoScanEnabled,
  scanTimeframe,
  syncChartTimeframe,
  soundEnabled,
  monitoredSymbols,
  availableSymbols,
  projectedPlan,
  radarPlanLayerEnabled,
  priceAlerts,
  serverAlertEvents = [],
  workerHealth = null,
  notificationRuntimeStatus = null,
  orderGuardianAlerts = [],
  studyAlertCount,
  deploymentStore,
  onOpenStrategyDrawer,
  onJumpToBacktestPreset,
  onToggleAutoScan,
  onToggleSyncChartTimeframe,
  onChangeScanTimeframe,
  onToggleSound,
  onToggleSymbol,
  onScanNow,
  onProjectPlan,
  onSelectFeedSignal,
  onApplyPrefill,
  onAskAiAboutSignal,
  onAddPriceAlert,
  onCreatePlanAlerts,
  onDeletePriceAlert,
  onTogglePriceAlertEnabled,
  onRearmPriceAlert,
  onAlertToOrder,
  onOpenAlertPushSettings,
  onCancelOrderById,
  cancelingOrderId = null,
  onJumpToSymbol,
  onTriggerStudyReminder,
  scenarioDecision,
  selectedScenarioStyle = 'LEFT_PROBE',
  onSelectScenarioStyle,
  scenarioHoldingIntent = 'INTRADAY',
  onSelectScenarioHoldingIntent,
  onHighlightScenarioZone,
  onCreateScenarioReturnAlert,
  onPrefillFromScenarioDecision,
  onOpenScenarioExitProtection,
}: RightRadarAlertsDockProps) {
  const [subTab, setSubTab] = useState<'symbol' | 'feed' | 'env'>('symbol');
  const [feedFilter, setFeedFilter] = useState<'ALL' | 'RISK' | 'LONG' | 'SHORT'>('ALL');
  const [bucketFilter, setBucketFilter] = useState<'ALL' | RadarBucketCategory>('ALL');
  const [alertScope, setAlertScope] = useState<'SYMBOL' | 'ALL' | 'EVENTS'>('SYMBOL');
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [closedMarketExpanded, setClosedMarketExpanded] = useState(false);
  const [alertPriceInput, setAlertPriceInput] = useState('');
  const [alertLabelInput, setAlertLabelInput] = useState('');
  const [alertRequireConfirm, setAlertRequireConfirm] = useState(false);
  const [alertConfirmMode, setAlertConfirmMode] = useState<PriceAlertConfirmMode>('TOUCH_ONLY');
  const [alertExpiryPreset, setAlertExpiryPreset] = useState<'NONE' | '24H' | '7D' | 'US_CLOSE'>('NONE');
  const [alertSessionFilter, setAlertSessionFilter] = useState<PriceAlertSessionFilter>('ALL_24X7');
  const [quickNotice, setQuickNotice] = useState<string | null>(null);
  const [focusedFeedIdx, setFocusedFeedIdx] = useState<number>(0);
  const [entryTierChoice, setEntryTierChoice] = useState<'CONSERVATIVE' | 'AGGRESSIVE'>('CONSERVATIVE');

  const watchlistPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDetailsExpanded(false);
    setEntryTierChoice('CONSERVATIVE');
  }, [activeSymbol, scanTimeframe]);

  useEffect(() => {
    if (!watchlistOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (watchlistPopoverRef.current && watchlistPopoverRef.current.contains(ev.target as Node)) {
        return;
      }
      setWatchlistOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [watchlistOpen]);

  useEffect(() => {
    if (!quickNotice) return;
    const timer = window.setTimeout(() => setQuickNotice(null), 2600);
    return () => window.clearTimeout(timer);
  }, [quickNotice]);

  const signals = scanResult?.signals ?? [];
  const activeLiveSignalCount = useMemo(
    () => countActiveRadarBadgeSignals(signals),
    [signals]
  );

  const activeSymbolSignal = useMemo(() => {
    const matches = signals.filter((s) => s.symbol === activeSymbol);
    if (matches.length === 0) return null;
    if (matches.length === 1) return matches[0];
    if (projectedPlan && projectedPlan.symbol === activeSymbol) {
      const exactId = matches.find((s) => s.id === projectedPlan.id);
      if (exactId) return exactId;
    }
    const kindRank = (k: RadarSignalItem['kind']): number => {
      if (k === 'REDUCE_RISK') return 5;
      if (k === 'PROFIT_PROTECT') return 4;
      if (k === 'LONG_OPPORTUNITY' || k === 'SHORT_OPPORTUNITY') return 3;
      if (k === 'ADD_ZONE_READY') return 2;
      return 1;
    };
    return [...matches].sort((a, b) => {
      const kd = kindRank(b.kind) - kindRank(a.kind);
      if (kd !== 0) return kd;
      return b.score - a.score;
    })[0];
  }, [signals, activeSymbol, projectedPlan]);

  const riskBudgetPct = resolveEffectiveRiskBudgetPct(
    deploymentStore?.globalOverlays,
    activeSymbolSignal?.timeframe ?? scanTimeframe
  );
  const maxRiskLossUsd =
    effectiveEquityUsd > 0 ? Math.max(0.5, (effectiveEquityUsd * riskBudgetPct) / 100) : 0;

  const activeAggressiveTier = activeSymbolSignal?.tradeSetup?.aggressiveEntryTier;
  const usingAggressiveTier = Boolean(
    activeAggressiveTier && entryTierChoice === 'AGGRESSIVE'
  );

  const activeSymbolPlan = useMemo(() => {
    const base = buildProjectionFromRadarSignal(activeSymbolSignal);
    if (!base) return null;
    if (usingAggressiveTier && activeAggressiveTier) {
      return {
        ...base,
        entryPrice: activeAggressiveTier.entryPrice,
        stopLossPrice: activeAggressiveTier.stopLossPrice,
        tp1Price: activeAggressiveTier.tp1Price,
        tp2Price: activeAggressiveTier.tp2Price,
        tp1Source: activeAggressiveTier.tp1Source ?? base.tp1Source,
        tp2Source: activeAggressiveTier.tp2Source ?? base.tp2Source,
        targetPrice: activeAggressiveTier.tp2Price,
        riskRewardRatio: activeAggressiveTier.riskRewardRatio,
        tag: '激进贴 EMA9',
      };
    }
    return base;
  }, [activeSymbolSignal, usingAggressiveTier, activeAggressiveTier]);

  const resolvedActiveStrategy = useMemo(() => {
    if (!deploymentStore) return null;
    return resolveDeployedStrategyForScan(
      deploymentStore,
      activeSymbol,
      activeSymbolSignal?.timeframe ?? scanTimeframe
    );
  }, [deploymentStore, activeSymbol, activeSymbolSignal?.timeframe, scanTimeframe]);

  // Synchronize win rate / PF / trade count with the main chart Strategy Capsule when symbol & timeframe match
  const effectiveActiveBenchmark = useMemo(() => {
    if (
      activeChartCandles &&
      activeChartCandles.length >= 40 &&
      resolvedActiveStrategy &&
      (!activeSymbolSignal || activeSymbolSignal.timeframe === activeTimeframe)
    ) {
      const synced = benchmarkAllStrategies({
        symbol: activeSymbol,
        timeframe: activeTimeframe,
        candles: activeChartCandles,
        activeStrategyMode: resolvedActiveStrategy.preset.config.strategyMode ?? 'MA_ICT_CONFLUENCE',
        activeConfigOverride: resolvedActiveStrategy.preset.config,
      }).activeRow;
      if (synced) return synced;
    }
    return activeSymbolSignal?.strategyBenchmark ?? null;
  }, [activeChartCandles, resolvedActiveStrategy, activeSymbolSignal, activeSymbol, activeTimeframe]);

  const activePresetName =
    activeSymbolSignal?.strategyProfileName ?? resolvedActiveStrategy?.preset.name ?? null;
  const activePresetId =
    activeSymbolSignal?.strategyProfileId ?? resolvedActiveStrategy?.preset.id;

  const activeTelemetry = useMemo<SymbolQuantTelemetry | null>(() => {
    const targetTf = activeSymbolSignal?.timeframe ?? (syncChartTimeframe ? activeTimeframe : scanTimeframe);
    const scanned = scanResult?.telemetryBySymbol?.[activeSymbol] ?? activeSymbolSignal?.telemetry ?? null;
    if (scanned && scanned.timeframe === targetTf) {
      return scanned;
    }
    if (activeChartCandles && activeChartCandles.length >= 15) {
      return buildSymbolQuantTelemetry({
        symbol: activeSymbol,
        timeframe: activeTimeframe,
        candles: activeChartCandles,
        livePrice: currentPrice,
        change24hPct: tickers[activeSymbol]?.change24hPct,
        strategyConfig: resolvedActiveStrategy?.preset.config,
      });
    }
    return scanned;
  }, [
    scanResult?.telemetryBySymbol,
    activeSymbol,
    activeSymbolSignal,
    syncChartTimeframe,
    activeTimeframe,
    scanTimeframe,
    activeChartCandles,
    currentPrice,
    tickers,
    resolvedActiveStrategy?.preset.config,
  ]);

  const buildHolisticAiCioPrompt = (sym: SymbolId, tf: Timeframe, extraContext?: string): string => {
    return `请作为 AI 决策官（AI CIO）对 ${sym} (${tf}) 做一次无偏见全息综合研判：1）调用 get_quant_telemetry 读取多周期结构支撑阻力、Z-Score 偏离与多策略多空双向历史胜率/PF；2）调用 search_live_macro_and_catalysts 联网检索该标的今日最新财报、限售股解禁、投行评级变动或宏观催化剂，并对照 get_local_sentiment_and_derivatives 本地 SA 舆论与资金费率/OI；3）调用 get_portfolio_context 检查我当前实盘持仓相关性、裸奔无止损风险与全账户真实总杠杆；${extraContext ? `4）重点核查：${extraContext}；` : ''}最后请明确给出做多、做空、对冲、减仓或观望的客观结论，并调用 propose_action_card 输出一张可直接投影 K 线或预填委托台的交互决策卡。`;
  };

  const isCurrentPlanProjected = Boolean(
    radarPlanLayerEnabled &&
      projectedPlan &&
      activeSymbolPlan &&
      projectedPlan.symbol === activeSymbol &&
      projectedPlan.timeframe === activeSymbolPlan.timeframe
  );

  const signalProfileMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof evaluateOpportunityQuality>>();
    const qqqChg = tickers['QQQ.US']?.change24hPct ?? null;
    const spyChg = tickers['SPY.US']?.change24hPct ?? null;
    for (const s of signals) {
      map.set(
        s.id,
        s.opportunityProfile ??
          evaluateOpportunityQuality({
            signal: s,
            benchmarkChange24hPct: { qqq: qqqChg, spy: spyChg },
            allSignalsForSymbol: signals.filter((x) => x.symbol === s.symbol),
          })
      );
    }
    return map;
  }, [signals, tickers]);

  const bucketCounts = useMemo(() => {
    const counts: Record<RadarBucketCategory, number> = {
      HOLDING_RISK: 0,
      TRIGGERED: 0,
      NEAR_TRIGGER: 0,
      TREND_ANOMALY: 0,
      WAITING_PULLBACK: 0,
      INVALIDATED: 0,
    };
    for (const s of signals) {
      const p = signalProfileMap.get(s.id);
      if (p) counts[p.bucket] = (counts[p.bucket] ?? 0) + 1;
    }
    return counts;
  }, [signals, signalProfileMap]);

  const filteredSignals = useMemo(() => {
    return signals.filter((s) => {
      if (feedFilter === 'RISK' && !(s.kind === 'REDUCE_RISK' || s.kind === 'PROFIT_PROTECT')) {
        return false;
      }
      if (feedFilter === 'LONG' && !(s.kind === 'LONG_OPPORTUNITY' || s.kind === 'ADD_ZONE_READY')) {
        return false;
      }
      if (feedFilter === 'SHORT' && s.kind !== 'SHORT_OPPORTUNITY') {
        return false;
      }
      if (bucketFilter !== 'ALL') {
        const p = signalProfileMap.get(s.id);
        if (!p || p.bucket !== bucketFilter) return false;
      }
      return true;
    });
  }, [signals, feedFilter, bucketFilter, signalProfileMap]);

  const liveFilteredSignals = useMemo(
    () => filteredSignals.filter((s) => !s.marketClosed),
    [filteredSignals]
  );
  const closedFilteredSignals = useMemo(
    () => filteredSignals.filter((s) => Boolean(s.marketClosed)),
    [filteredSignals]
  );

  const symbolAlerts = useMemo(
    () => priceAlerts.filter((a) => a.symbol === activeSymbol),
    [priceAlerts, activeSymbol]
  );

  const visibleAlerts = alertScope === 'SYMBOL' ? symbolAlerts : priceAlerts;
  const activeAlertCountForSymbol = symbolAlerts.filter((a) => a.status === 'ACTIVE').length;

  const handleManualAddAlert = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(alertPriceInput);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setQuickNotice('请输入有效目标价格');
      return;
    }
    const condition: 'ABOVE' | 'BELOW' = parsed >= currentPrice ? 'ABOVE' : 'BELOW';
    const nowSec = Math.floor(Date.now() / 1000);
    let expiresAt: number | null = null;
    if (alertExpiryPreset === '24H') expiresAt = nowSec + 86_400;
    else if (alertExpiryPreset === '7D') expiresAt = nowSec + 7 * 86_400;
    else if (alertExpiryPreset === 'US_CLOSE') {
      expiresAt = computeNextUsMarketCloseEpochSec(Date.now());
    }
    onAddPriceAlert({
      symbol: activeSymbol,
      targetPrice: parsed,
      condition,
      label: alertLabelInput.trim() || undefined,
      requireReversalConfirm: alertRequireConfirm,
      confirmMode: alertConfirmMode,
      expiresAt,
      sessionFilter: alertSessionFilter,
    });
    setAlertPriceInput('');
    setAlertLabelInput('');
    setQuickNotice(
      `已设 ${condition === 'ABOVE' ? '上穿' : '下穿'} ${fmtPx(parsed, precision)} ${
        alertConfirmMode === 'CLOSE_5M_CONFIRM'
          ? '5m收盘确认'
          : alertRequireConfirm
            ? '复合收针'
            : ''
      }提醒`
    );
  };

  const buildPrefillFromSignal = (sig: RadarSignalItem): RadarTicketPrefill | null => {
    if (!isSignalActionableForOrder(sig)) return null;
    const actionability = resolveSignalActionability(sig);

    if (sig.kind === 'PROFIT_PROTECT') {
      const isShortHolding = sig.holdingContext?.side === 'SHORT';
      return {
        id: `dock-profit-${sig.id}-${Date.now()}`,
        symbol: sig.symbol,
        timeframe: sig.timeframe,
        side: isShortHolding ? 'BUY' : 'SELL',
        orderType: 'LIMIT',
        limitPrice: sig.holdingContext?.recommendedTrimPrice ?? sig.currentPrice,
        quantity: sig.holdingContext?.suggestedTrimQty,
        stopLossPrice: sig.holdingContext?.breakevenStopPrice,
        actionability,
        badge: `浮盈锁利 ${sig.holdingContext?.suggestedTrimPct ?? 50}%`,
        reason: sig.headline,
      };
    }
    if (sig.kind === 'REDUCE_RISK') {
      const isShortHolding = sig.holdingContext?.side === 'SHORT';
      return {
        id: `dock-trim-${sig.id}-${Date.now()}`,
        symbol: sig.symbol,
        timeframe: sig.timeframe,
        side: isShortHolding ? 'BUY' : 'SELL',
        orderType: 'LIMIT',
        limitPrice: sig.holdingContext?.recommendedTrimPrice ?? sig.currentPrice,
        quantity: sig.holdingContext?.suggestedTrimQty,
        stopLossPrice: sig.holdingContext?.hardExitPrice,
        actionability,
        badge: `减仓 ${sig.holdingContext?.suggestedTrimPct ?? 30}%`,
        reason: sig.headline,
      };
    }
    if (sig.tradeSetup) {
      const sigMarketType = inferSignalMarketType(sig.symbol);
      const verdict = validateExecutableRadarSignal(sig, {
        symbol: sig.symbol,
        marketType: sigMarketType,
        chartTimeframe: sig.timeframe,
        currentPrice: sig.symbol === activeSymbol && currentPrice > 0 ? currentPrice : sig.currentPrice,
        nowSec: Math.floor(Date.now() / 1000),
      });
      if (!verdict.executable) {
        return null;
      }
      const useAgg = Boolean(
        sig.id === activeSymbolSignal?.id &&
          entryTierChoice === 'AGGRESSIVE' &&
          sig.tradeSetup.aggressiveEntryTier
      );
      const agg = sig.tradeSetup.aggressiveEntryTier;
      const isImmediateMarket =
        !useAgg &&
        (sig.tradeSetup.entryMode === 'DIRECT' ||
          sig.tradeSetup.entryMode === 'MOMENTUM_BREAKOUT');
      return {
        id: `dock-${sig.id}-${Date.now()}`,
        symbol: sig.symbol,
        timeframe: sig.timeframe,
        marketType: sigMarketType,
        side: sig.tradeSetup.direction,
        orderType: isImmediateMarket ? 'MARKET' : 'LIMIT',
        limitPrice: useAgg && agg ? agg.entryPrice : sig.tradeSetup.entryPrice,
        stopLossPrice: useAgg && agg ? agg.stopLossPrice : sig.tradeSetup.stopLossPrice,
        takeProfitPrice:
          useAgg && agg
            ? agg.tp1Price
            : (sig.tradeSetup.tp1Price ?? sig.tradeSetup.targetPrice),
        takeProfit2Price:
          useAgg && agg
            ? agg.tp2Price
            : (sig.tradeSetup.tp2Price ?? sig.tradeSetup.targetPrice),
        riskBudgetPct: resolveEffectiveRiskBudgetPct(
          deploymentStore?.globalOverlays,
          sig.timeframe
        ),
        actionability,
        badge:
          useAgg && agg
            ? agg.label
            : sig.tradeSetup.entryMode === 'MOMENTUM_BREAKOUT'
              ? '🚀 放量突破跟进'
              : sig.actionLabel,
        reason: useAgg && agg ? `${sig.symbol} ${agg.basis}` : sig.headline,
        allowFuturesAutoRoute: false,
      };
    }
    // Never fabricate a directional LONG prefill from spot addPlan when tradeSetup is absent
    return null;
  };

  const handleFeedKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (filteredSignals.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.min(filteredSignals.length - 1, focusedFeedIdx + 1);
      setFocusedFeedIdx(next);
      onSelectFeedSignal(filteredSignals[next]);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = Math.max(0, focusedFeedIdx - 1);
      setFocusedFeedIdx(prev);
      onSelectFeedSignal(filteredSignals[prev]);
    }
  };

  const parsedInputPrice = Number(alertPriceInput);
  const previewCond =
    Number.isFinite(parsedInputPrice) && parsedInputPrice > 0
      ? parsedInputPrice >= currentPrice
        ? '上穿'
        : '下穿'
      : null;

  // Compute at most 2 quiet micro-labels for active signal (zero pill-stacking)
  const quietMicroLabels = useMemo(() => {
    if (!activeSymbolSignal?.tradeSetup) return [];
    const tags: string[] = [];
    const ts = activeSymbolSignal.tradeSetup;
    if (ts.entryMode === 'MOMENTUM_BREAKOUT' && ts.breakoutContext) {
      tags.push(`放量 ${ts.breakoutContext.breakoutVolumeRatio.toFixed(1)}x 真突破`);
    } else if (ts.vpvrContext?.downsideLvnVacuum) {
      tags.push('⚠ 下方筹码真空（跌破 POC 易加速下杀）');
    } else if (ts.vpvrContext?.steppingAnchorActive) {
      tags.push('POC 动态支撑');
    } else if (ts.vpvrContext?.overheadLvnVacuum) {
      tags.push('上方筹码真空');
    }
    if (ts.acceptanceState === 'HIGH_ACCEPTANCE') {
      tags.push('高位以横代跌');
    } else if (ts.orderbookTag) {
      tags.push(ts.orderbookTag.split('·')[0].trim());
    } else if (ts.sessionTag) {
      tags.push(ts.sessionTag.split('·')[0].trim());
    }
    return tags.slice(0, 2);
  }, [activeSymbolSignal]);

  return (
    <div
      data-testid="right-radar-alerts-dock"
      className="flex flex-col flex-1 min-h-0 text-xs bg-[var(--qd-surface-alt)]"
    >
      {/* Top Scanner Controls & Strategy Assembly Trigger */}
      <div className="px-3.5 py-2.5 border-b border-[var(--qd-border)] flex items-center justify-between gap-1.5 bg-[var(--qd-surface)]">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onToggleAutoScan}
            title={autoScanEnabled ? '暂停自动扫描' : '开启定时自动扫描'}
            className={cn(
              'h-7 px-2 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer',
              autoScanEnabled
                ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                : 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            {autoScanEnabled ? '自动扫' : '手动'}
          </button>

          <button
            type="button"
            onClick={onToggleSyncChartTimeframe}
            title="是否跟随当前主图 K 线周期扫描"
            className={cn(
              'h-7 px-2 rounded-lg text-[11px] font-medium tabular-nums transition-colors whitespace-nowrap cursor-pointer',
              syncChartTimeframe
                ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                : 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
            )}
          >
            {syncChartTimeframe ? `随图 ${activeTimeframe}` : scanTimeframe}
          </button>

          {!syncChartTimeframe && (
            <select
              aria-label="雷达扫描周期"
              value={scanTimeframe}
              onChange={(e) => onChangeScanTimeframe(e.target.value as Timeframe)}
              className="h-7 px-1.5 rounded-lg bg-[var(--qd-surface-elevated)] text-[11px] font-medium text-[var(--qd-text)] tabular-nums focus:outline-none"
            >
              {RADAR_TFS.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onOpenStrategyDrawer && (
            <button
              type="button"
              data-testid="open-radar-strategy-drawer-btn"
              onClick={onOpenStrategyDrawer}
              title="装配短/长周期盯盘策略槽位与风控开关"
              className="h-7 px-2 rounded-lg bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[11px] font-medium text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] inline-flex items-center gap-1 transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="h-3 w-3 text-[var(--qd-accent-text)]" />
              <span>策略装配</span>
            </button>
          )}

          <div ref={watchlistPopoverRef} className="relative">
            <button
              type="button"
              onClick={() => setWatchlistOpen((v) => !v)}
              aria-label="配置监控标的池"
              title={`监控 ${monitoredSymbols.length} 个标的`}
              className={cn(
                'inline-flex items-center gap-1 h-7 px-1.5 rounded-lg text-[11px] tabular-nums transition-colors cursor-pointer',
                watchlistOpen
                  ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                  : 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
              )}
            >
              <ListFilter className="h-3 w-3" />
              <span>{monitoredSymbols.length}</span>
            </button>

            <AnimatePresence>
              {watchlistOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -4, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.97 }}
                  transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                  className="qd-glass-popover absolute right-0 mt-1.5 w-56 max-h-64 overflow-y-auto rounded-2xl p-2.5 z-40 space-y-2"
                >
                  <div className="flex items-center justify-between text-[11px] text-[var(--qd-text-muted)] pb-1.5 border-b border-[var(--qd-border)]">
                    <span>监控标的池 ({monitoredSymbols.length}/24)</span>
                    <button
                      type="button"
                      onClick={() => setWatchlistOpen(false)}
                      className="text-[var(--qd-accent-text)] font-medium cursor-pointer"
                    >
                      完成
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    {availableSymbols.slice(0, 24).map((item) => {
                      const checked = monitoredSymbols.includes(item.symbol);
                      return (
                        <button
                          key={item.symbol}
                          type="button"
                          onClick={() => onToggleSymbol(item.symbol)}
                          title={`${item.symbol} · ${item.name}${item.isHeld ? ' (持仓)' : ''}`}
                          className={cn(
                            'px-2 py-1.5 rounded-lg text-[11px] text-left flex items-center justify-between gap-1 transition-colors cursor-pointer',
                            checked
                              ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-text)] font-medium'
                              : 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                          )}
                        >
                          <span className="truncate">
                            {item.symbol.replace('/USDT', '')}
                            {item.isHeld ? '★' : ''}
                          </span>
                          {checked && (
                            <Check className="h-3 w-3 text-[var(--qd-accent-text)] shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <button
            type="button"
            onClick={onToggleSound}
            aria-label={soundEnabled ? '静音提醒提示音' : '开启提醒提示音'}
            title={soundEnabled ? '提示音已开' : '提示音已关'}
            className="qd-rail-btn h-7 w-7 cursor-pointer"
          >
            {soundEnabled ? (
              <Volume2 className="h-3.5 w-3.5 text-[var(--qd-warn)]" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onScanNow}
            disabled={scanning}
            aria-label="立即扫描全市场机会"
            title="立即刷新雷达扫描"
            className="qd-rail-btn h-7 w-7 disabled:opacity-50 cursor-pointer"
          >
            {scanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--qd-accent-text)]" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Apple Segmented Sub-view Switcher */}
      <div className="px-3.5 py-2.5 bg-[var(--qd-surface)] border-b border-[var(--qd-border)]">
        <div
          className="grid grid-cols-3 gap-0.5 p-0.5 rounded-[10px] bg-[var(--qd-surface-elevated)]"
          role="tablist"
          aria-label="盯盘子视图切换"
        >
          <button
            type="button"
            role="tab"
            data-testid="dock-subtab-symbol"
            aria-selected={subTab === 'symbol'}
            onClick={() => setSubTab('symbol')}
            className={cn(
              'h-7 px-1 text-[11.5px] font-medium rounded-[8px] transition-all whitespace-nowrap truncate cursor-pointer',
              subTab === 'symbol'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            当前 · 🔔{activeAlertCountForSymbol}
          </button>
          <button
            type="button"
            role="tab"
            data-testid="dock-subtab-feed"
            aria-selected={subTab === 'feed'}
            onClick={() => setSubTab('feed')}
            className={cn(
              'h-7 px-1 text-[11.5px] font-medium rounded-[8px] transition-all whitespace-nowrap truncate cursor-pointer',
              subTab === 'feed'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            全市场 ({activeLiveSignalCount})
          </button>
          <button
            type="button"
            role="tab"
            data-testid="dock-subtab-env"
            aria-selected={subTab === 'env'}
            onClick={() => setSubTab('env')}
            className={cn(
              'h-7 px-1 text-[11.5px] font-medium rounded-[8px] transition-all whitespace-nowrap truncate cursor-pointer',
              subTab === 'env'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            环境过滤
          </button>
        </div>
      </div>

      {/* Open Order Guardian Alerts (High-priority risk protection) */}
      {orderGuardianAlerts.length > 0 && (
        <div
          data-testid="dock-guardian-section"
          className="px-3.5 py-2.5 border-b border-[var(--qd-border)] bg-[var(--qd-down-soft)] space-y-2"
        >
          <div className="flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[var(--qd-down)]">
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>挂单守护预警 ({orderGuardianAlerts.length})</span>
            </span>
            <span className="text-[10.5px] font-normal opacity-80">防失效挂单接飞刀</span>
          </div>
          {orderGuardianAlerts.slice(0, 3).map((ga) => (
            <div
              key={ga.id}
              data-testid="dock-guardian-alert"
              className="rounded-xl bg-[var(--qd-surface)] p-2.5 shadow-xs space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--qd-text)] truncate">
                  {ga.title}
                </span>
                {onCancelOrderById && (
                  <button
                    type="button"
                    data-solid-cta="true"
                    data-testid={`dock-guardian-cancel-${ga.orderId}`}
                    disabled={cancelingOrderId === ga.orderId}
                    onClick={() => onCancelOrderById(ga.orderId)}
                    className="h-6 px-2.5 rounded-lg bg-[var(--qd-down)] text-white text-[11px] font-medium whitespace-nowrap hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    {cancelingOrderId === ga.orderId ? '撤单中...' : '一键撤单'}
                  </button>
                )}
              </div>
              <p className="text-[11px] text-[var(--qd-text-secondary)] leading-snug">
                {ga.detail}
              </p>
            </div>
          ))}
        </div>
      )}

      <AnimatePresence>
        {quickNotice && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            className="mx-3.5 mt-2.5 px-3 py-2 rounded-xl bg-[var(--qd-warn-soft)] text-[11.5px] text-[var(--qd-warn)] font-medium"
          >
            {quickNotice}
          </motion.div>
        )}
      </AnimatePresence>

      {/* SUB-VIEW 1: 3-SECOND SCANNABLE SIGNAL CARD + PRICE ALERTS */}
      {subTab === 'symbol' && (
        <motion.div
          key="dock-subtab-symbol-body"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
          className="flex-1 overflow-y-auto p-3.5 space-y-3.5"
        >
          {/* Unified Batch 1 Scenario Decision Card (10-Second Readable, Single Source of Truth) */}
          {scenarioDecision && onSelectScenarioStyle && (
            <ScenarioDecisionCard
              decision={scenarioDecision}
              selectedStyle={selectedScenarioStyle}
              onSelectStyle={onSelectScenarioStyle}
              holdingIntent={scenarioHoldingIntent}
              onSelectHoldingIntent={onSelectScenarioHoldingIntent}
              onHighlightChartZone={onHighlightScenarioZone}
              onCreateReturnAlert={onCreateScenarioReturnAlert}
              onPrefillFromDecision={onPrefillFromScenarioDecision}
              onOpenExitProtection={onOpenScenarioExitProtection}
            />
          )}

          {/* 3-Second Scannable Active Symbol Signal Card */}
          <div
            data-testid="dock-current-symbol-plan"
            className={cn(
              'rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-4.5 shadow-[var(--qd-shadow-card)] space-y-3.5',
              activeSymbolSignal?.inStrikeZone && 'bg-[var(--qd-warn-soft)]/35'
            )}
          >
            {/* Row 1: Symbol + Timeframe + Active Strategy Preset + Score */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[15px] font-bold tracking-tight text-[var(--qd-text)] truncate">
                    {activeSymbol}
                  </span>
                  <span
                    data-testid="dock-current-symbol-tf"
                    className="text-[12px] font-medium text-[var(--qd-text-muted)] tabular-nums"
                  >
                    {activeSymbolSignal?.timeframe ?? scanTimeframe}
                  </span>
                  {activeSymbolSignal?.inStrikeZone && (
                    <span
                      data-testid="dock-strike-zone-badge"
                      className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[var(--qd-warn)]"
                    >
                      <Flame className="h-3 w-3" />
                      击球区
                    </span>
                  )}
                  {activeSymbolSignal?.marketClosed && (
                    <span className="text-[11px] text-[var(--qd-text-muted)]">休市复盘</span>
                  )}
                </div>

                {/* Clickable Deployed Strategy Preset Attribution + Bidirectional WinRate/PF Reference */}
                {(activePresetName || effectiveActiveBenchmark) && (
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] tabular-nums">
                    {activePresetName && (
                      <button
                        type="button"
                        data-testid="dock-active-preset-link"
                        onClick={() => onJumpToBacktestPreset?.(activePresetId)}
                        title="点击前往策略回测实验室调优该预设参数"
                        className="text-[var(--qd-accent-text)] hover:underline truncate max-w-full text-left cursor-pointer"
                      >
                        {activePresetName}
                      </button>
                    )}
                    {effectiveActiveBenchmark &&
                      effectiveActiveBenchmark.totalTrades > 0 && (
                        <span
                          data-testid="dock-strategy-benchmark-meta"
                          className="text-[11px] text-[var(--qd-text-muted)]"
                        >
                          · 多 {(effectiveActiveBenchmark.longWinRatePct ?? effectiveActiveBenchmark.winRatePct).toFixed(0)}%(PF{' '}
                          {(effectiveActiveBenchmark.longProfitFactor ?? effectiveActiveBenchmark.profitFactor).toFixed(2)}) / 空{' '}
                          {(effectiveActiveBenchmark.shortWinRatePct ?? 0).toFixed(0)}%(PF{' '}
                          {(effectiveActiveBenchmark.shortProfitFactor ?? 0).toFixed(2)})
                        </span>
                      )}
                  </div>
                )}
              </div>

              <div className="text-right shrink-0 flex items-center gap-2">
                {activeTelemetry?.trendAndExtremes.zScore20 !== null &&
                  activeTelemetry?.trendAndExtremes.zScore20 !== undefined && (
                    <span
                      data-testid="dock-telemetry-zscore"
                      title={activeTelemetry.trendAndExtremes.zScoreLabel}
                      className={cn(
                        'text-[11.5px] font-mono font-semibold tabular-nums',
                        Math.abs(activeTelemetry.trendAndExtremes.zScore20) >= 2
                          ? 'text-[var(--qd-warn)]'
                          : 'text-[var(--qd-text-secondary)]'
                      )}
                    >
                      Z {activeTelemetry.trendAndExtremes.zScore20 >= 0 ? '+' : ''}
                      {activeTelemetry.trendAndExtremes.zScore20.toFixed(2)}σ
                    </span>
                  )}
                <button
                  type="button"
                  onClick={onTriggerStudyReminder}
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer shrink-0"
                >
                  <BookOpen className="h-3 w-3" />
                  <span>拆解{studyAlertCount > 0 ? ` (${studyAlertCount})` : ''}</span>
                </button>
              </div>
            </div>

            {/* Unbiased Bidirectional Quant Sensor Matrix (Always Visible for Active Symbol) */}
            {activeTelemetry && (
              <div
                data-testid="dock-quant-telemetry-matrix"
                className="space-y-2.5 pt-2 border-t border-[var(--qd-border)]"
              >
                {/* Sensor Header Strip: Dealing Range + MA Alignment + Keltner + POC */}
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--qd-text-secondary)] tabular-nums">
                  <span>
                    区间 {activeTelemetry.structureAndVpvr.dealingRangePct}% (
                    {activeTelemetry.structureAndVpvr.zone === 'PREMIUM'
                      ? '溢价区'
                      : activeTelemetry.structureAndVpvr.zone === 'DISCOUNT'
                        ? '折价区'
                        : '均衡区'}
                    )
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    均线
                    {activeTelemetry.trendAndExtremes.maAlignment === 'BULLISH'
                      ? '多头排列'
                      : activeTelemetry.trendAndExtremes.maAlignment === 'BEARISH'
                        ? '空头排列'
                        : '交织震荡'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    肯特纳
                    {activeTelemetry.trendAndExtremes.keltnerState === 'ABOVE_UPPER'
                      ? '突破上轨'
                      : activeTelemetry.trendAndExtremes.keltnerState === 'BELOW_LOWER'
                        ? '跌破下轨'
                        : '通道内'}
                  </span>
                  {activeTelemetry.structureAndVpvr.pocPrice !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        POC {fmtPx(activeTelemetry.structureAndVpvr.pocPrice, precision)}
                      </span>
                    </>
                  )}
                </div>

                {/* Anomaly Triggers (Objective Factual Sensors) */}
                {activeTelemetry.anomalyTriggers.length > 0 && (
                  <div
                    data-testid="dock-telemetry-anomalies"
                    className="text-[11px] text-[var(--qd-warn)] leading-snug"
                  >
                    异动传感器：{activeTelemetry.anomalyTriggers.slice(0, 3).join(' · ')}
                  </div>
                )}

                {/* Symmetric 2-Column Overhead Resistances vs Downside Supports */}
                <div className="grid grid-cols-2 gap-3 py-2 px-2.5 rounded-xl bg-[var(--qd-surface-alt)] tabular-nums">
                  <div className="space-y-1 min-w-0">
                    <div className="text-[10.5px] font-medium text-[var(--qd-text-muted)] whitespace-nowrap truncate">
                      上方最近阻力 · 空头参考
                    </div>
                    {activeTelemetry.structureAndVpvr.nearestResistances.length > 0 ? (
                      activeTelemetry.structureAndVpvr.nearestResistances.slice(0, 2).map((lv) => (
                        <div
                          key={`${lv.kind}-${lv.price}`}
                          className="flex items-baseline justify-between gap-1 text-[11px]"
                        >
                          <span className="text-[var(--qd-text-secondary)] truncate">
                            {lv.label.replace(/VPVR|\([A-Z]+\)/g, '')}
                          </span>
                          <span className="font-mono font-semibold text-[var(--qd-down)] shrink-0">
                            {fmtPx(lv.price, precision)}{' '}
                            <span className="text-[10px] font-normal">
                              +{Math.abs(lv.distancePct).toFixed(1)}%
                            </span>
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className="text-[11px] text-[var(--qd-text-muted)]">上方暂无近端结构阻力</div>
                    )}
                  </div>

                  <div className="space-y-1 min-w-0 border-l border-[var(--qd-border)] pl-2.5">
                    <div className="text-[10.5px] font-medium text-[var(--qd-text-muted)] whitespace-nowrap truncate">
                      下方最近支撑 · 多头参考
                    </div>
                    {activeTelemetry.structureAndVpvr.nearestSupports.length > 0 ? (
                      activeTelemetry.structureAndVpvr.nearestSupports.slice(0, 2).map((lv) => (
                        <div
                          key={`${lv.kind}-${lv.price}`}
                          className="flex items-baseline justify-between gap-1 text-[11px]"
                        >
                          <span className="text-[var(--qd-text-secondary)] truncate">
                            {lv.label.replace(/VPVR|\([A-Z]+\)/g, '')}
                          </span>
                          <span className="font-mono font-semibold text-[var(--qd-up)] shrink-0">
                            {fmtPx(lv.price, precision)}{' '}
                            <span className="text-[10px] font-normal">
                              -{Math.abs(lv.distancePct).toFixed(1)}%
                            </span>
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className="text-[11px] text-[var(--qd-text-muted)]">下方暂无近端结构支撑</div>
                    )}
                  </div>
                </div>

                {/* Bidirectional Multi-Strategy Win-Rate / PF Quick Matrix */}
                {activeTelemetry.strategyReferences.length > 0 && (
                  <div
                    data-testid="dock-bidirectional-strategy-matrix"
                    className="space-y-1 pt-0.5 tabular-nums"
                  >
                    <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--qd-text-muted)]">
                      <span className="whitespace-nowrap truncate">多策略双向历史参考</span>
                      <span className="whitespace-nowrap shrink-0">多头 · 空头 (胜率/PF)</span>
                    </div>
                    <div className="divide-y divide-[var(--qd-border)]/60">
                      {activeTelemetry.strategyReferences.slice(0, 3).map((sr) => (
                        <div
                          key={sr.strategyMode}
                          className="py-1 flex items-center justify-between gap-2 text-[11px]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-medium text-[var(--qd-text)] truncate">
                              {sr.shortName}
                            </span>
                            <span
                              className={cn(
                                'text-[10px] shrink-0',
                                sr.instantState === 'LONG'
                                  ? 'text-[var(--qd-up)]'
                                  : sr.instantState === 'SHORT'
                                    ? 'text-[var(--qd-down)]'
                                    : 'text-[var(--qd-text-muted)]'
                              )}
                            >
                              {sr.instantState === 'LONG'
                                ? '即时偏多'
                                : sr.instantState === 'SHORT'
                                  ? '即时偏空'
                                  : '中性'}
                            </span>
                          </div>
                          <div className="font-mono text-[10.5px] text-[var(--qd-text-secondary)] shrink-0">
                            <span className="text-[var(--qd-up)]">
                              多{sr.longWinRatePct.toFixed(0)}%/{sr.longProfitFactor.toFixed(1)}
                            </span>
                            <span className="mx-1 text-[var(--qd-text-muted)]">·</span>
                            <span className="text-[var(--qd-down)]">
                              空{sr.shortWinRatePct.toFixed(0)}%/{sr.shortProfitFactor.toFixed(1)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Primary Above-the-Fold AI CIO Action Button */}
                <motion.button
                  type="button"
                  data-solid-cta="true"
                  whileTap={{ scale: 0.97 }}
                  transition={SPRING_TACTILE}
                  data-testid="dock-ask-ai-cio-btn"
                  onClick={() =>
                    onAskAiAboutSignal(
                      activeSymbolSignal?.symbol ?? activeSymbol,
                      buildHolisticAiCioPrompt(
                        activeSymbolSignal?.symbol ?? activeSymbol,
                        activeSymbolSignal?.timeframe ?? (syncChartTimeframe ? activeTimeframe : scanTimeframe),
                        activeSymbolSignal
                          ? activeSymbolSignal.kind === 'REDUCE_RISK' || activeSymbolSignal.kind === 'PROFIT_PROTECT'
                            ? `当前持仓风控提醒「${activeSymbolSignal.headline}」（持仓数量 ${activeSymbolSignal.holdingContext?.quantity ?? '—'}，均价 ${activeSymbolSignal.holdingContext?.avgCostPrice ?? '—'}）`
                            : activeSymbolPlan
                              ? `当前传感器参考计划「${activeSymbolSignal.headline}」（参考入场 ${activeSymbolPlan.entryPrice}，止损 ${activeSymbolPlan.stopLossPrice}）`
                              : `当前异动传感器「${activeSymbolSignal.headline}」`
                          : undefined
                      )
                    )
                  }
                  className="w-full h-9 px-3 rounded-xl bg-[var(--qd-accent)] hover:opacity-95 text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition-opacity whitespace-nowrap cursor-pointer shadow-xs"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>✨ AI 综合研判（技术+宏观+舆论）</span>
                </motion.button>
              </div>
            )}

            {activeSymbolSignal && activeSymbolPlan ? (
              <>
                {/* Row 2: Borderless 4-Column Core Metric Strip — Dedicated Holding Trim View vs New Entry View */}
                {(activeSymbolSignal.kind === 'REDUCE_RISK' ||
                  activeSymbolSignal.kind === 'PROFIT_PROTECT') &&
                activeSymbolSignal.holdingContext ? (
                  (() => {
                    const hc = activeSymbolSignal.holdingContext!;
                    const isShortHold = hc.side === 'SHORT';
                    const isProfit = activeSymbolSignal.kind === 'PROFIT_PROTECT';
                    const mktVal = hc.marketValueUsd ?? hc.quantity * activeSymbolSignal.currentPrice;
                    const pnlPct = hc.unrealizedPnlPct;
                    const pnlUsd = hc.unrealizedPnlUsd;
                    const trimQty = hc.suggestedTrimQty ?? 0;
                    const trimPct = hc.suggestedTrimPct ?? (isProfit ? 50 : 30);
                    const remQty =
                      hc.remainingQty ?? Math.max(0, Number((hc.quantity - trimQty).toFixed(4)));
                    const exitFloor =
                      hc.hardExitPrice ?? hc.breakevenStopPrice ?? hc.recoveryLevel;
                    return (
                      <div
                        data-testid="dock-holding-trim-strip"
                        className="grid grid-cols-2 gap-x-4 gap-y-3 py-2.5 px-3 rounded-xl bg-[var(--qd-surface-alt)] tabular-nums"
                      >
                        <div>
                          <div className="text-[11px] text-[var(--qd-text-muted)]">
                            当前{isShortHold ? '空仓' : '持仓'} · 仓位占比
                          </div>
                          <div className="text-[14px] font-bold text-[var(--qd-text)] mt-0.5">
                            {hc.quantity}
                          </div>
                          <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                            ${mktVal.toFixed(0)}
                            {hc.positionWeightPct !== null && hc.positionWeightPct !== undefined
                              ? ` · 占权益 ${hc.positionWeightPct.toFixed(1)}%`
                              : ''}
                          </div>
                        </div>

                        <div>
                          <div className="text-[11px] text-[var(--qd-text-muted)]">
                            持仓均价 · 浮盈亏
                          </div>
                          <div className="text-[14px] font-bold text-[var(--qd-text)] mt-0.5">
                            {hc.avgCostPrice !== null ? fmtPx(hc.avgCostPrice, precision) : '—'}
                          </div>
                          <div
                            className={cn(
                              'text-[11px] font-medium mt-0.5',
                              pnlPct !== null && pnlPct < 0
                                ? 'text-[var(--qd-down)]'
                                : 'text-[var(--qd-up)]'
                            )}
                          >
                            {pnlPct !== null
                              ? `${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%`
                              : '—'}
                            {pnlUsd !== null && pnlUsd !== undefined
                              ? ` (${pnlUsd >= 0 ? '+' : '-'}$${Math.abs(pnlUsd).toFixed(1)})`
                              : ''}
                          </div>
                        </div>

                        <div>
                          <div className="text-[11px] text-[var(--qd-text-muted)]">
                            {isProfit ? '建议止盈数量' : '建议减仓数量'}
                          </div>
                          <div
                            className={cn(
                              'text-[14px] font-bold mt-0.5 leading-tight',
                              isProfit ? 'text-[var(--qd-up)]' : 'text-[var(--qd-down)]'
                            )}
                          >
                            {isShortHold ? '平空' : '卖出'} {trimQty} ({trimPct}%)
                          </div>
                          <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                            释放约 ${(hc.releasedCapitalUsd ?? 0).toFixed(0)}
                          </div>
                        </div>

                        <div>
                          <div className="text-[11px] text-[var(--qd-text-muted)]">
                            {isProfit ? '留仓 · 保本止损位' : '留仓目标 · 硬离场线'}
                          </div>
                          <div className="text-[14px] font-bold text-[var(--qd-accent-text)] mt-0.5">
                            留 {remQty}
                            {hc.targetWeightPct !== null && hc.targetWeightPct !== undefined
                              ? ` (${hc.targetWeightPct.toFixed(1)}%)`
                              : ''}
                          </div>
                          <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                            {exitFloor
                              ? `${isProfit ? '保本' : isShortHold ? '破' : '破'} ${fmtPx(exitFloor, precision)}`
                              : '严控回撤'}
                          </div>
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  <div className="space-y-2">
                    {activeAggressiveTier && activeSymbolSignal.tradeSetup?.entryMode === 'PULLBACK_LIMIT' && (
                      <div
                        data-testid="dock-entry-tier-switcher"
                        className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-[var(--qd-surface-elevated)] text-[11px] tabular-nums"
                      >
                        <button
                          type="button"
                          data-testid="dock-tier-conservative-btn"
                          onClick={() => setEntryTierChoice('CONSERVATIVE')}
                          className={cn(
                            'px-2 py-1.5 rounded-lg font-medium transition-all cursor-pointer truncate',
                            !usingAggressiveTier
                              ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                              : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                          )}
                        >
                          稳健结构 {fmtPx(activeSymbolSignal.tradeSetup.entryPrice, precision)}
                        </button>
                        <button
                          type="button"
                          data-testid="dock-tier-aggressive-btn"
                          onClick={() => setEntryTierChoice('AGGRESSIVE')}
                          className={cn(
                            'px-2 py-1.5 rounded-lg font-medium transition-all cursor-pointer truncate',
                            usingAggressiveTier
                              ? 'bg-[var(--qd-surface)] text-[var(--qd-warn)] shadow-xs'
                              : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                          )}
                        >
                          激进 EMA9 {fmtPx(activeAggressiveTier.entryPrice, precision)}
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-x-4 gap-y-3 py-2.5 px-3 rounded-xl bg-[var(--qd-surface-alt)] tabular-nums">
                      <div>
                        <div className="text-[11px] text-[var(--qd-text-muted)]">
                          {activeSymbolPlan.entryMode === 'MOMENTUM_BREAKOUT'
                            ? '🚀 突破现价跟进'
                            : usingAggressiveTier
                              ? '激进浅接 (EMA9)'
                              : activeSymbolPlan.entryMode === 'DIRECT'
                                ? '现价入场'
                                : '建议入场'}
                        </div>
                        <div
                          className={cn(
                            'text-[14px] font-bold mt-0.5',
                            activeSymbolPlan.entryMode === 'MOMENTUM_BREAKOUT'
                              ? 'text-[var(--qd-up)]'
                              : 'text-[var(--qd-text)]'
                          )}
                        >
                          {fmtPx(activeSymbolPlan.entryPrice, precision)}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-[var(--qd-text-muted)]">
                          {maxRiskLossUsd > 0
                            ? `止损 · 预计亏 -$${maxRiskLossUsd < 100 ? maxRiskLossUsd.toFixed(1) : maxRiskLossUsd.toFixed(0)}`
                            : `止损 · 按 ${riskBudgetPct}% 权益定仓`}
                        </div>
                        <div className="text-[14px] font-bold text-[var(--qd-down)] mt-0.5">
                          {fmtPx(activeSymbolPlan.stopLossPrice, precision)}
                        </div>
                      </div>

                      <div className="min-w-0">
                        <div className="text-[11px] text-[var(--qd-text-muted)] flex items-center gap-1 whitespace-nowrap truncate">
                          <span>止盈 TP1</span>
                          {getTargetSourceLabel(activeSymbolPlan.tp1Source) && (
                            <span
                              data-testid="dock-tp1-source-tag"
                              className="text-[10.5px] font-medium text-[var(--qd-accent-text)] shrink-0"
                            >
                              · {getTargetSourceLabel(activeSymbolPlan.tp1Source)}
                            </span>
                          )}
                        </div>
                        <div className="text-[14px] font-bold text-[var(--qd-up)] mt-0.5 leading-tight">
                          {fmtPx(activeSymbolPlan.tp1Price ?? activeSymbolPlan.targetPrice, precision)}
                        </div>
                        {activeSymbolPlan.tp2Price &&
                          activeSymbolPlan.tp2Price !== activeSymbolPlan.tp1Price && (
                            <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5 whitespace-nowrap truncate">
                              TP2 {fmtPx(activeSymbolPlan.tp2Price, precision)}
                              {getTargetSourceLabel(activeSymbolPlan.tp2Source)
                                ? ` · ${getTargetSourceLabel(activeSymbolPlan.tp2Source)}`
                                : ''}
                            </div>
                          )}
                      </div>

                      <div>
                        <div className="text-[11px] text-[var(--qd-text-muted)]">风险回报比</div>
                        <div className="text-[14px] font-bold text-[var(--qd-accent-text)] mt-0.5">
                          {activeSymbolPlan.riskRewardRatio.toFixed(1)}R
                        </div>
                        <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                          预算 {riskBudgetPct}% 权益
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Row 3: Plain-Chinese 1-Sentence Takeaway + Pilot Checklist */}
                <div className="space-y-2">
                  <p
                    data-testid="dock-signal-plain-summary"
                    className="text-[12.5px] text-[var(--qd-text)] leading-relaxed"
                  >
                    {activeSymbolSignal.plainSummary ?? activeSymbolSignal.headline}
                  </p>

                  {activeSymbolSignal.checklist && activeSymbolSignal.checklist.length > 0 && (
                    <div
                      data-testid="dock-signal-checklist"
                      className="space-y-1.5 pt-1 border-t border-[var(--qd-border)]"
                    >
                      {activeSymbolSignal.checklist.slice(0, 5).map((item, idx) => (
                        <div
                          key={`${item.label}-${idx}`}
                          className="flex items-start gap-2 text-[11.5px] leading-snug"
                        >
                          {item.status === 'PASS' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--qd-up)] shrink-0 mt-0.5" />
                          ) : item.status === 'WARN' ? (
                            <AlertTriangle className="h-3.5 w-3.5 text-[var(--qd-down)] shrink-0 mt-0.5" />
                          ) : (
                            <Clock className="h-3.5 w-3.5 text-[var(--qd-warn)] shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0">
                            <span className="font-semibold text-[var(--qd-text)]">
                              {item.label}：
                            </span>
                            <span className="text-[var(--qd-text-secondary)]">{item.detail}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {quietMicroLabels.length > 0 && (
                    <div className="flex items-center gap-2 text-[11px] text-[var(--qd-text-muted)]">
                      {quietMicroLabels.map((lbl, idx) => (
                        <span key={lbl} className="inline-flex items-center gap-1.5 truncate">
                          {idx > 0 && <span>·</span>}
                          <span className="text-[var(--qd-warn)] font-medium truncate">{lbl}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Progressive Disclosure Collapsible Details Drawer */}
                <div className="pt-0.5">
                  <button
                    type="button"
                    data-testid="dock-signal-details-toggle"
                    onClick={() => setDetailsExpanded((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] transition-colors cursor-pointer"
                  >
                    {detailsExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    <span>查看推理与分批明细</span>
                  </button>

                  {detailsExpanded && (
                    <div
                      data-testid="dock-signal-details-body"
                      className="mt-2.5 pt-2.5 border-t border-[var(--qd-border)] space-y-2.5 text-[11.5px] text-[var(--qd-text-secondary)]"
                    >
                      {activeSymbolPlan.splitEntries && activeSymbolPlan.splitEntries.length >= 2 && (
                        <div className="space-y-1 tabular-nums">
                          <div className="text-[11px] font-medium text-[var(--qd-text-muted)]">
                            建议分批挂单
                          </div>
                          {activeSymbolPlan.splitEntries.map((tr) => (
                            <div
                              key={tr.tranche}
                              className="flex items-center justify-between gap-2"
                            >
                              <span className="truncate">
                                {tr.tranche}档 ({tr.ratioPct}%) · {tr.basis}
                              </span>
                              <span className="font-semibold text-[var(--qd-text)] shrink-0">
                                {fmtPx(tr.price, precision)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {activeSymbolPlan.cancelIfPriceExceeds && (
                        <div className="text-[11px] text-[var(--qd-warn)] tabular-nums">
                          失效取消线：{fmtPx(activeSymbolPlan.cancelIfPriceExceeds, precision)}{' '}
                          {currency}
                        </div>
                      )}

                      {activeSymbolSignal.reasons.length > 0 && (
                        <ul className="space-y-1 list-disc pl-4 text-[11px] leading-relaxed">
                          {activeSymbolSignal.reasons.slice(0, 4).map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      )}

                      <div className="flex items-center justify-between pt-1 text-[11px]">
                        <span className="text-[var(--qd-text-muted)]">
                          以损定仓预算 {riskBudgetPct}% 权益
                        </span>
                        <button
                          type="button"
                          onClick={onTriggerStudyReminder}
                          className="text-[var(--qd-accent-text)] hover:underline cursor-pointer"
                        >
                          记录学习笔记 →
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Clear Action Hierarchy: Primary AI CIO Synthesis CTA + Unblocked Order Prefill / Projection */}
                {(() => {
                  const isRiskExitSignal =
                    activeSymbolSignal.kind === 'REDUCE_RISK' ||
                    activeSymbolSignal.kind === 'PROFIT_PROTECT';

                  return (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center gap-1.5">
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.97 }}
                          transition={SPRING_TACTILE}
                          data-testid="dock-prefill-order-btn"
                          onClick={() => {
                            const prefill = buildPrefillFromSignal(activeSymbolSignal);
                            if (prefill) onApplyPrefill(prefill);
                          }}
                          className="flex-1 h-8.5 px-2.5 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text)] text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <Send className="h-3.5 w-3.5 text-[var(--qd-accent-text)]" />
                          <span>
                            {isRiskExitSignal
                              ? activeSymbolSignal.actionLabel
                              : activeSymbolPlan.entryMode === 'MOMENTUM_BREAKOUT'
                                ? '预填突破跟进单'
                                : usingAggressiveTier
                                  ? '预填 EMA9 限价单'
                                  : activeSymbolPlan.entryMode === 'DIRECT'
                                    ? '预填市价单'
                                    : '预填参考限价单'}
                          </span>
                        </motion.button>

                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.96 }}
                          transition={SPRING_TACTILE}
                          data-testid="dock-toggle-project-btn"
                          onClick={() =>
                            onProjectPlan(isCurrentPlanProjected ? null : activeSymbolPlan)
                          }
                          title={isCurrentPlanProjected ? '隐藏图表投影' : '投影关键位到图表'}
                          className={cn(
                            'h-8.5 px-2.5 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer',
                            isCurrentPlanProjected
                              ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                              : 'bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text-secondary)]'
                          )}
                        >
                          {isCurrentPlanProjected ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                          <span>{isCurrentPlanProjected ? '已投影' : '投影'}</span>
                        </motion.button>

                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.96 }}
                          transition={SPRING_TACTILE}
                          data-testid="dock-plan-alerts-btn"
                          onClick={() => {
                            const added = onCreatePlanAlerts(activeSymbolPlan);
                            setQuickNotice(
                              added > 0
                                ? `已为关键位创建 ${added} 条触价提醒`
                                : '该方案关键位提醒均已存在'
                            );
                          }}
                          title="为入场/止损/目标位一键设触价提醒"
                          className="h-8.5 w-8.5 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-warn)] inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
                        >
                          <Bell className="h-3.5 w-3.5" />
                        </motion.button>
                      </div>
                    </div>
                  );
                })()}
              </>
            ) : activeSymbolSignal ? (
              <div
                data-testid="dock-watch-only-card"
                className="py-1.5 space-y-2.5 text-[12px] text-[var(--qd-text-secondary)]"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-[var(--qd-warn)]">
                    {resolveSignalActionability(activeSymbolSignal) === 'NO_TRADE'
                      ? '禁止交易 · 仅观察'
                      : '仅观察提醒 · 不预填订单'}
                  </span>
                  <span className="text-[var(--qd-text-muted)]">
                    方向：
                    {activeSymbolSignal.signalDirection === 'LONG'
                      ? '偏多观察'
                      : activeSymbolSignal.signalDirection === 'SHORT'
                        ? '偏空观察'
                        : '中性未明'}
                  </span>
                </div>
                <p
                  data-testid="dock-signal-plain-summary"
                  className="text-[12.5px] text-[var(--qd-text)] leading-relaxed"
                >
                  {activeSymbolSignal.plainSummary ?? activeSymbolSignal.headline}
                </p>
                {activeSymbolSignal.checklist && activeSymbolSignal.checklist.length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-[var(--qd-border)]">
                    {activeSymbolSignal.checklist.slice(0, 4).map((item, idx) => (
                      <div
                        key={`${item.label}-${idx}`}
                        className="flex items-start gap-2 text-[11.5px] leading-snug"
                      >
                        {item.status === 'PASS' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--qd-up)] shrink-0 mt-0.5" />
                        ) : item.status === 'WARN' ? (
                          <AlertTriangle className="h-3.5 w-3.5 text-[var(--qd-down)] shrink-0 mt-0.5" />
                        ) : (
                          <Clock className="h-3.5 w-3.5 text-[var(--qd-warn)] shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0">
                          <span className="font-semibold text-[var(--qd-text)]">
                            {item.label}：
                          </span>
                          <span className="text-[var(--qd-text-secondary)]">{item.detail}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1.5 pt-1">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    transition={SPRING_TACTILE}
                    data-testid="dock-watch-alerts-btn"
                    onClick={() => {
                      const created = buildWatchAlertsFromAnomalySignal(
                        activeSymbolSignal,
                        currentPrice,
                        priceAlerts
                      );
                      if (created.length === 0) {
                        setQuickNotice('该标的上下关键观察位提醒已存在或暂无有效结构位');
                        return;
                      }
                      created.forEach((a) =>
                        onAddPriceAlert({
                          symbol: a.symbol,
                          targetPrice: a.targetPrice,
                          condition: a.condition,
                          label: a.label,
                          requireReversalConfirm: false,
                        })
                      );
                      setQuickNotice(`已创建 ${created.length} 条中性阻力/支撑观察提醒`);
                    }}
                    className="flex-1 h-8.5 px-2.5 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text)] text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Bell className="h-3.5 w-3.5 text-[var(--qd-warn)]" />
                    <span>创建阻力/支撑观察提醒</span>
                  </motion.button>
                </div>
              </div>
            ) : (
              <div className="py-1.5 space-y-2.5 text-[12px] text-[var(--qd-text-secondary)]">
                <p className="leading-relaxed">
                  当前量化传感器未触发可执行方向计划（零方向偏置），可一键唤醒 AI 决策官结合实时宏观新闻、财报/解禁事件与账户总敞口做双向推演。
                </p>
                {!activeTelemetry && (
                  <motion.button
                    type="button"
                    data-solid-cta="true"
                    whileTap={{ scale: 0.97 }}
                    transition={SPRING_TACTILE}
                    data-testid="dock-ask-ai-cio-btn"
                    onClick={() =>
                      onAskAiAboutSignal(
                        activeSymbol,
                        buildHolisticAiCioPrompt(activeSymbol, syncChartTimeframe ? activeTimeframe : scanTimeframe)
                      )
                    }
                    className="w-full h-9 px-3 rounded-xl bg-[var(--qd-accent)] hover:opacity-95 text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition-opacity whitespace-nowrap cursor-pointer shadow-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>✨ AI 综合研判（技术+宏观+舆论）</span>
                  </motion.button>
                )}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={onScanNow}
                    disabled={scanning}
                    className="h-7.5 px-2.5 rounded-lg bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text)] text-[11.5px] font-medium cursor-pointer"
                  >
                    {scanning ? '扫描中...' : '刷新全市场传感器'}
                  </button>
                  {signals.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSubTab('feed')}
                      className="text-[var(--qd-accent-text)] hover:underline text-[11.5px] font-medium cursor-pointer"
                    >
                      全市场异动 ({activeLiveSignalCount}) →
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Clean Interactive Price Alerts Card */}
          <div
            data-testid="dock-price-alerts-section"
            className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-4 shadow-[var(--qd-shadow-card)] space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 whitespace-nowrap shrink-0">
                <Bell className="h-3.5 w-3.5 text-[var(--qd-warn)] shrink-0" />
                <span className="text-[13px] font-semibold text-[var(--qd-text)]">触价提醒</span>
                <span className="text-[11px] text-[var(--qd-text-muted)] tabular-nums">
                  ({activeAlertCountForSymbol})
                </span>
              </div>
              <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--qd-surface-elevated)] text-[11px] shrink-0">
                <button
                  type="button"
                  onClick={() => setAlertScope('SYMBOL')}
                  className={cn(
                    'px-1.5 py-0.5 rounded-md transition-colors whitespace-nowrap cursor-pointer',
                    alertScope === 'SYMBOL'
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] font-medium shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  当前 ({symbolAlerts.length})
                </button>
                <button
                  type="button"
                  onClick={() => setAlertScope('ALL')}
                  className={cn(
                    'px-1.5 py-0.5 rounded-md transition-colors whitespace-nowrap cursor-pointer',
                    alertScope === 'ALL'
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] font-medium shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  全部 ({priceAlerts.length})
                </button>
                <button
                  type="button"
                  data-testid="dock-alerts-events-tab"
                  onClick={() => setAlertScope('EVENTS')}
                  className={cn(
                    'px-1.5 py-0.5 rounded-md transition-colors whitespace-nowrap cursor-pointer',
                    alertScope === 'EVENTS'
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] font-medium shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  事件 ({serverAlertEvents.length})
                </button>
              </div>
            </div>

            {/* Server Worker & External Push Status Bar */}
            <div
              data-testid="dock-server-alert-status-bar"
              className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[var(--qd-surface-elevated)]/70 border border-[var(--qd-border)] text-[10.5px]"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                <span
                  className={cn(
                    'font-medium',
                    workerHealth?.running && workerHealth.overallDataQuality === 'LIVE'
                      ? 'text-[var(--qd-up)]'
                      : workerHealth?.running
                        ? 'text-[var(--qd-warn)]'
                        : 'text-[var(--qd-text-muted)]'
                  )}
                >
                  {workerHealth?.running
                    ? workerHealth.overallDataQuality === 'LIVE'
                      ? `服务端监听中 (${workerHealth.watchedContracts.length} 合约)`
                      : `服务端降级 (${workerHealth.overallDataQuality})`
                    : '服务端未连'}
                </span>
                <span className="text-[var(--qd-text-muted)]">·</span>
                <span
                  className={
                    notificationRuntimeStatus?.externalPushConfigured
                      ? 'text-[var(--qd-up)]'
                      : 'text-[var(--qd-warn)]'
                  }
                >
                  {notificationRuntimeStatus?.externalPushConfigured
                    ? '外部推送已接通'
                    : '未接通外部推送'}
                </span>
              </div>
              {onOpenAlertPushSettings && (
                <button
                  type="button"
                  data-testid="dock-open-alert-push-settings"
                  onClick={onOpenAlertPushSettings}
                  className="inline-flex items-center gap-1 text-[var(--qd-accent-text)] hover:underline whitespace-nowrap cursor-pointer"
                >
                  <Settings2 className="h-3 w-3" />
                  推送设置
                </button>
              )}
            </div>

            {alertScope !== 'EVENTS' && (
              <form onSubmit={handleManualAddAlert} className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1 min-w-0">
                    <input
                      type="number"
                      step="any"
                      value={alertPriceInput}
                      onChange={(e) => setAlertPriceInput(e.target.value)}
                      placeholder={`目标价 (现 ${fmtPx(currentPrice, precision)})`}
                      aria-label="触价提醒目标价"
                      data-testid="dock-alert-price-input"
                      className="qd-input-surface w-full h-8.5 px-2.5 rounded-xl text-[12.5px] tabular-nums"
                    />
                    {previewCond && (
                      <span
                        className={cn(
                          'pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10.5px] font-medium',
                          previewCond === '上穿'
                            ? 'text-[var(--qd-warn)]'
                            : 'text-[var(--qd-accent-text)]'
                        )}
                      >
                        {previewCond}
                      </span>
                    )}
                  </div>
                  <button
                    type="submit"
                    data-testid="dock-alert-add-btn"
                    className="h-8.5 px-3 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text)] text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer"
                  >
                    + 添加
                  </button>
                </div>
                <input
                  type="text"
                  value={alertLabelInput}
                  onChange={(e) => setAlertLabelInput(e.target.value)}
                  placeholder="备注（可选，如 回踩支撑 / 突破前高）"
                  aria-label="触价提醒备注"
                  className="qd-input-surface w-full h-8 px-2.5 rounded-xl text-[11.5px]"
                />
                <div className="grid grid-cols-3 gap-1.5">
                  <select
                    aria-label="触价确认方式"
                    value={alertConfirmMode}
                    onChange={(e) => setAlertConfirmMode(e.target.value as PriceAlertConfirmMode)}
                    className="qd-input-surface h-7.5 px-2 rounded-lg text-[10.5px]"
                  >
                    <option value="TOUCH_ONLY">仅触价</option>
                    <option value="CLOSE_5M_CONFIRM">等5m收盘确认</option>
                  </select>
                  <select
                    aria-label="有效期"
                    value={alertExpiryPreset}
                    onChange={(e) =>
                      setAlertExpiryPreset(e.target.value as 'NONE' | '24H' | '7D' | 'US_CLOSE')
                    }
                    className="qd-input-surface h-7.5 px-2 rounded-lg text-[10.5px]"
                  >
                    <option value="NONE">永久有效</option>
                    <option value="US_CLOSE">美股当日收盘</option>
                    <option value="24H">24 小时</option>
                    <option value="7D">7 天</option>
                  </select>
                  <select
                    aria-label="生效时段"
                    value={alertSessionFilter}
                    onChange={(e) =>
                      setAlertSessionFilter(e.target.value as PriceAlertSessionFilter)
                    }
                    className="qd-input-surface h-7.5 px-2 rounded-lg text-[10.5px]"
                  >
                    <option value="ALL_24X7">全天候 24×7</option>
                    <option value="US_REGULAR">美股常规盘</option>
                    <option value="US_EXTENDED">美股含盘前盘后</option>
                  </select>
                </div>
                <label className="flex items-start gap-1.5 text-[11px] text-[var(--qd-text-muted)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={alertRequireConfirm}
                    onChange={(e) => setAlertRequireConfirm(e.target.checked)}
                    data-testid="dock-alert-confirm-checkbox"
                    className="mt-0.5 rounded border-[var(--qd-border-strong)] accent-[var(--qd-accent)] cursor-pointer"
                  />
                  <span className="leading-snug">
                    仅在触价且收出止跌下影线 / 盘口托单恢复时提醒
                  </span>
                </label>
              </form>
            )}

            {alertScope === 'EVENTS' ? (
              serverAlertEvents.length === 0 ? (
                <div className="py-4 text-center text-[11.5px] text-[var(--qd-text-muted)]">
                  暂无服务端触发事件记录。关掉浏览器后，服务端触发的币安永续触价事件会自动沉淀在此。
                </div>
              ) : (
                <div
                  data-testid="dock-server-events-list"
                  className="divide-y divide-[var(--qd-border)] border-t border-[var(--qd-border)] max-h-80 overflow-y-auto"
                >
                  {serverAlertEvents.slice(0, 20).map((ev) => (
                    <div key={ev.eventId} className="py-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11.5px]">
                        <span className="font-semibold text-[var(--qd-text)] tabular-nums">
                          {ev.contractSymbol} {ev.direction === 'ABOVE' ? '上穿' : '下穿'} {ev.threshold}
                        </span>
                        <span className="text-[10px] font-mono text-[var(--qd-text-muted)]">
                          {ev.dataQuality}
                        </span>
                      </div>
                      <div className="text-[10.5px] text-[var(--qd-text-secondary)] tabular-nums">
                        触发价 {ev.triggerPrice} · 北京 {ev.beijingTime}
                        {ev.reclaimed === true ? ' · 5m收回' : ev.reclaimed === false ? ' · 5m未收回' : ''}
                      </div>
                      {ev.analysis && (
                        <div className="text-[10.5px] text-[var(--qd-text-muted)] bg-[var(--qd-surface-elevated)]/60 rounded-lg px-2 py-1 space-y-0.5">
                          <div>
                            {ev.analysis.status === 'VERIFIED'
                              ? `1h POC ${ev.analysis.timeframe1hPoc ?? '—'} · 净R(扣费后) ${ev.analysis.netR ?? '未验证'}`
                              : `补充分析：${ev.analysis.note}`}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )
            ) : visibleAlerts.length === 0 ? (
              <div className="py-3 text-center text-[11.5px] text-[var(--qd-text-muted)]">
                暂无触价提醒，可在上方输入目标价或在 K 线图右键快速创建。
              </div>
            ) : (
              <div className="divide-y divide-[var(--qd-border)] border-t border-[var(--qd-border)]">
                {visibleAlerts.map((alert) => {
                  const symMeta = getSymbolMeta(alert.symbol);
                  const livePx =
                    alert.symbol === activeSymbol
                      ? currentPrice
                      : (tickers[alert.symbol]?.price ?? alert.createdPrice);
                  const distPct = computeAlertDistancePct(alert.targetPrice, livePx);
                  const isTriggered = alert.status === 'TRIGGERED';
                  const isDisabled = alert.status === 'DISABLED';
                  const isExpired = alert.status === 'EXPIRED';
                  const isError = alert.status === 'ERROR' || alert.syncState === 'ERROR';
                  const isArmedPending = Boolean(
                    alert.status === 'ACTIVE' &&
                      (alert.requireReversalConfirm || alert.confirmMode === 'CLOSE_5M_CONFIRM') &&
                      alert.armedAt
                  );
                  const syncBadge =
                    alert.syncState === 'MONITORING'
                      ? { text: '监听中', cls: 'text-[var(--qd-up)]' }
                      : alert.syncState === 'SYNCED'
                        ? { text: '已同步', cls: 'text-[var(--qd-accent-text)]' }
                        : alert.syncState === 'ERROR'
                          ? { text: '异常', cls: 'text-[var(--qd-down)]' }
                          : { text: '本地', cls: 'text-[var(--qd-text-muted)]' };

                  return (
                    <div
                      key={alert.id}
                      data-testid="dock-price-alert-row"
                      className="py-2.5 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (alert.symbol !== activeSymbol) onJumpToSymbol(alert.symbol);
                        }}
                        className="flex-1 min-w-0 text-left space-y-0.5 cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5 tabular-nums">
                          {alert.condition === 'ABOVE' ? (
                            <ArrowUpRight className="h-3.5 w-3.5 text-[var(--qd-warn)] shrink-0" />
                          ) : (
                            <ArrowDownRight className="h-3.5 w-3.5 text-[var(--qd-accent-text)] shrink-0" />
                          )}
                          <span className="text-[13px] font-semibold text-[var(--qd-text)]">
                            {fmtPx(alert.targetPrice, symMeta.precision)}
                          </span>
                          {alertScope === 'ALL' && (
                            <span className="text-[11px] text-[var(--qd-text-muted)]">
                              {alert.symbol.replace('/USDT', '')}
                            </span>
                          )}
                          {distPct !== null && alert.status === 'ACTIVE' && (
                            <span
                              className={cn(
                                'text-[11px]',
                                distPct >= 0
                                  ? 'text-[var(--qd-warn)]'
                                  : 'text-[var(--qd-accent-text)]'
                              )}
                            >
                              {distPct >= 0 ? '+' : ''}
                              {distPct.toFixed(2)}%
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-[var(--qd-text-muted)]">
                          <span
                            className={
                              isTriggered
                                ? 'text-[var(--qd-up)] font-medium'
                                : isError
                                  ? 'text-[var(--qd-down)] font-medium'
                                  : isExpired || isDisabled
                                    ? 'text-[var(--qd-text-muted)] font-medium'
                                    : isArmedPending
                                      ? 'text-[var(--qd-warn)] font-medium'
                                      : 'text-[var(--qd-text-secondary)]'
                            }
                          >
                            {isTriggered
                              ? '已触达'
                              : isDisabled
                                ? '已暂停'
                                : isExpired
                                  ? '已过期'
                                  : isError
                                    ? '异常'
                                    : isArmedPending
                                      ? alert.confirmMode === 'CLOSE_5M_CONFIRM'
                                        ? '已触价 · 等5m收盘'
                                        : '已触价 · 待收针企稳'
                                      : alert.condition === 'ABOVE'
                                        ? '上穿'
                                        : '下穿'}
                          </span>
                          <span>·</span>
                          <span className={syncBadge.cls}>{syncBadge.text}</span>
                          {alert.initialCrossedState === 'ALREADY_CROSSED_AT_LOAD' &&
                            alert.status === 'ACTIVE' && (
                              <span className="text-[var(--qd-warn)]">· 首载已越线</span>
                            )}
                          {alert.confirmMode === 'CLOSE_5M_CONFIRM' && (
                            <span className="text-[var(--qd-accent-text)]">· 5m收盘</span>
                          )}
                          {alert.requireReversalConfirm && !isTriggered && !isArmedPending && (
                            <span className="inline-flex items-center gap-0.5 text-[var(--qd-accent-text)]">
                              <ShieldCheck className="h-2.5 w-2.5" />
                              收针复合
                            </span>
                          )}
                          {alert.triggeredAt && isTriggered && (
                            <span>· 北京 {formatBeijingTime(alert.triggeredAt * 1000).slice(5)}</span>
                          )}
                          {alert.expiresAt && !isTriggered && (
                            <span>· 止 {formatBeijingTime(alert.expiresAt * 1000).slice(5, 16)}</span>
                          )}
                          {alert.label && (
                            <>
                              <span>·</span>
                              <span className="truncate">{alert.label}</span>
                            </>
                          )}
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onAlertToOrder(alert)}
                          title="按此价位预填限价单"
                          className="px-2 py-1 rounded-lg bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[11px] font-medium text-[var(--qd-accent-text)] cursor-pointer"
                        >
                          转挂单
                        </button>
                        {onTogglePriceAlertEnabled && (alert.status === 'ACTIVE' || isDisabled) && (
                          <button
                            type="button"
                            onClick={() => onTogglePriceAlertEnabled(alert.id, isDisabled)}
                            aria-label={isDisabled ? '恢复监听此提醒' : '暂停此提醒'}
                            title={isDisabled ? '恢复监听' : '暂停监听'}
                            className="p-1 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer"
                          >
                            {isDisabled ? (
                              <Play className="h-3.5 w-3.5" />
                            ) : (
                              <Pause className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}
                        {(isTriggered || isExpired) && (
                          <button
                            type="button"
                            onClick={() => onRearmPriceAlert(alert.id)}
                            aria-label="重新启用此提醒"
                            className="p-1 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-warn)] cursor-pointer"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDeletePriceAlert(alert.id)}
                          aria-label="删除此触价提醒"
                          className="p-1 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-down)] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </motion.div>
      )}

      {/* SUB-VIEW 2: ALL-MARKET CLEAN OPPORTUNITY FEED */}
      {subTab === 'feed' && (
        <motion.div
          key="dock-subtab-feed-body"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
          className="flex-1 flex flex-col min-h-0 outline-none"
          tabIndex={0}
          onKeyDown={handleFeedKeyDown}
          data-testid="dock-market-feed"
        >
          {/* Apple Segmented Filter Bar */}
          <div className="px-3.5 py-2.5 bg-[var(--qd-surface)] border-b border-[var(--qd-border)] flex items-center justify-between gap-2">
            <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--qd-surface-elevated)]">
              {(
                [
                  ['ALL', '全部'],
                  ['RISK', '风控'],
                  ['LONG', '做多'],
                  ['SHORT', '做空'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setFeedFilter(key);
                    setFocusedFeedIdx(0);
                  }}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-[11px] font-medium transition-all whitespace-nowrap cursor-pointer',
                    feedFilter === key
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-[10.5px] text-[var(--qd-text-muted)]">↑↓ 切图</span>
          </div>

          {/* 6-Bucket Opportunity Priority Filter Strip */}
          <div
            data-testid="dock-bucket-filter-strip"
            className="px-3.5 py-2 bg-[var(--qd-surface)] border-b border-[var(--qd-border)] flex flex-wrap items-center gap-1"
          >
            <button
              type="button"
              onClick={() => {
                setBucketFilter('ALL');
                setFocusedFeedIdx(0);
              }}
              className={cn(
                'px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer',
                bucketFilter === 'ALL'
                  ? 'bg-[var(--qd-accent)] text-white'
                  : 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
              )}
            >
              全部分桶 ({signals.length})
            </button>
            {RADAR_BUCKET_ORDER.map((b) => {
              const cnt = bucketCounts[b] ?? 0;
              const meta = RADAR_BUCKET_META[b];
              const isActive = bucketFilter === b;
              return (
                <button
                  key={b}
                  type="button"
                  title={meta.description}
                  onClick={() => {
                    setBucketFilter(b);
                    setFocusedFeedIdx(0);
                  }}
                  className={cn(
                    'px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer tabular-nums',
                    isActive
                      ? 'bg-[var(--qd-accent)] text-white'
                      : b === 'HOLDING_RISK' && cnt > 0
                        ? 'bg-[var(--qd-down-soft)] text-[var(--qd-down)]'
                        : b === 'TRIGGERED' && cnt > 0
                          ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                          : 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
                  )}
                >
                  {meta.shortLabel} {cnt}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto max-h-[calc(100vh-250px)] p-3 space-y-2">
            {filteredSignals.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-2.5 text-[var(--qd-text-muted)]">
                <p>当前筛选条件下暂无符合风控门槛的信号。</p>
                <button
                  type="button"
                  onClick={onScanNow}
                  className="h-8 px-3 rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border)] text-[var(--qd-text)] font-medium cursor-pointer"
                >
                  立即扫描 {monitoredSymbols.length} 个标的
                </button>
              </div>
            ) : (
              <>
                {liveFilteredSignals.length === 0 && closedFilteredSignals.length > 0 && (
                  <div className="py-5 px-4 text-center text-[11.5px] text-[var(--qd-text-muted)]">
                    当前开盘标的暂无新增高胜率信号，休市复盘已折叠至下方。
                  </div>
                )}

                {liveFilteredSignals.map((sig, idx) => {
                  const kindMeta = getKindMeta(sig.kind);
                  const isSelected =
                    sig.symbol === activeSymbol &&
                    projectedPlan?.symbol === sig.symbol &&
                    radarPlanLayerEnabled;
                  const isActionableSig = isSignalActionableForOrder(sig);
                  const entryPx = isActionableSig ? (sig.tradeSetup?.entryPrice ?? null) : null;
                  const distPct =
                    entryPx !== null && sig.currentPrice > 0
                      ? ((entryPx - sig.currentPrice) / sig.currentPrice) * 100
                      : null;

                  const sigTel = sig.telemetry ?? scanResult?.telemetryBySymbol?.[sig.symbol];
                  const topRes = sigTel?.structureAndVpvr.nearestResistances[0];
                  const topSup = sigTel?.structureAndVpvr.nearestSupports[0];

                  return (
                    <div
                      key={sig.id}
                      data-testid={`dock-feed-item-${sig.symbol}`}
                      onClick={() => {
                        setFocusedFeedIdx(idx);
                        onSelectFeedSignal(sig);
                      }}
                      className={cn(
                        'rounded-2xl p-3.5 border cursor-pointer transition-all space-y-2 shadow-[var(--qd-shadow-card)]',
                        sig.inStrikeZone
                          ? 'bg-[var(--qd-warn-soft)]/55 border-[var(--qd-warn)]/30'
                          : isSelected
                            ? 'bg-[var(--qd-accent-soft)]/60 border-[var(--qd-accent)]/35'
                            : 'bg-[var(--qd-surface)] border-[var(--qd-border)] hover:border-[var(--qd-border-strong)]'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 tabular-nums">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[13.5px] font-bold text-[var(--qd-text)] truncate">
                            {sig.symbol}
                          </span>
                          <span className="text-[11px] text-[var(--qd-text-muted)]">
                            {sig.timeframe}
                          </span>
                          <span className="text-[var(--qd-text-muted)]">·</span>
                          <span className={cn('text-[11.5px] font-semibold', kindMeta.cls)}>
                            {kindMeta.label}
                          </span>
                          {sig.inStrikeZone && (
                            <span
                              data-testid="dock-feed-strike-zone-badge"
                              className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold text-[var(--qd-warn)] shrink-0"
                            >
                              <Flame className="h-3 w-3" />
                              击球区
                            </span>
                          )}
                        </div>
                        {sigTel?.trendAndExtremes.zScore20 !== null &&
                        sigTel?.trendAndExtremes.zScore20 !== undefined ? (
                          <span className="font-mono text-[11px] font-semibold text-[var(--qd-text-secondary)] shrink-0">
                            Z {sigTel.trendAndExtremes.zScore20 >= 0 ? '+' : ''}
                            {sigTel.trendAndExtremes.zScore20.toFixed(2)}σ
                          </span>
                        ) : null}
                      </div>

                      {(() => {
                        const prof = signalProfileMap.get(sig.id);
                        if (!prof) return null;
                        return (
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums">
                            <span
                              className={cn(
                                'px-1.5 py-0.5 rounded font-medium',
                                prof.bucket === 'HOLDING_RISK'
                                  ? 'bg-[var(--qd-down-soft)] text-[var(--qd-down)]'
                                  : prof.bucket === 'TRIGGERED'
                                    ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                                    : prof.bucket === 'INVALIDATED'
                                      ? 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-muted)] line-through'
                                      : 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)]'
                              )}
                            >
                              {RADAR_BUCKET_META[prof.bucket].shortLabel} · {prof.lifecycleState}
                            </span>
                            {!prof.sampleSufficient && (
                              <span
                                title={prof.pfReliabilityLabel}
                                className="px-1.5 py-0.5 rounded bg-[var(--qd-warn-soft)] text-[var(--qd-warn)] font-medium"
                              >
                                {prof.pfReliabilityLabel.slice(0, 18)}
                              </span>
                            )}
                            {prof.relativeStrengthVsQqq !== null && (
                              <span className="text-[var(--qd-text-muted)] font-mono">
                                RS/QQQ {prof.relativeStrengthVsQqq >= 0 ? '+' : ''}
                                {prof.relativeStrengthVsQqq.toFixed(1)}%
                              </span>
                            )}
                          </div>
                        );
                      })()}

                      {(topRes || topSup) && (
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--qd-text-muted)]">
                          <span className="truncate">
                            阻 {topRes ? `${fmtPx(topRes.price, sig.precision)} (+${Math.abs(topRes.distancePct).toFixed(1)}%)` : '—'}
                          </span>
                          <span className="truncate">
                            撑 {topSup ? `${fmtPx(topSup.price, sig.precision)} (-${Math.abs(topSup.distancePct).toFixed(1)}%)` : '—'}
                          </span>
                        </div>
                      )}

                      {(sig.strategyProfileName || sig.strategyBenchmark) && (
                        <div className="text-[11px] text-[var(--qd-text-muted)] truncate tabular-nums">
                          {sig.strategyProfileName ?? sig.strategyMode}
                          {sig.strategyBenchmark && sig.strategyBenchmark.totalTrades > 0
                            ? ` · 多 ${(sig.strategyBenchmark.longWinRatePct ?? sig.strategyBenchmark.winRatePct).toFixed(0)}%(PF ${(sig.strategyBenchmark.longProfitFactor ?? sig.strategyBenchmark.profitFactor).toFixed(2)}) / 空 ${(sig.strategyBenchmark.shortWinRatePct ?? 0).toFixed(0)}%(PF ${(sig.strategyBenchmark.shortProfitFactor ?? 0).toFixed(2)})`
                            : ''}
                        </div>
                      )}
                      {sig.plainSummary && (
                        <p className="text-[11.5px] text-[var(--qd-text-secondary)] leading-snug line-clamp-2">
                          {sig.plainSummary}
                        </p>
                      )}

                      <div className="flex items-center justify-between gap-2 text-[11.5px] tabular-nums text-[var(--qd-text-secondary)]">
                        <span className="truncate">
                          {entryPx !== null
                            ? `参考位 ${fmtPx(entryPx, sig.precision)}${
                                distPct !== null
                                  ? ` (${distPct >= 0 ? '+' : ''}${distPct.toFixed(1)}%)`
                                  : ''
                              }`
                            : `现价 ${fmtPx(sig.currentPrice, sig.precision)}`}
                        </span>

                        <div
                          className="flex items-center gap-1 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectFeedSignal(sig)}
                            title="切换主图并查看双向传感器"
                            className="p-1.5 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-up)] hover:bg-[var(--qd-up-soft)] transition-colors cursor-pointer"
                          >
                            <Crosshair className="h-3.5 w-3.5" />
                          </button>
                          {buildPrefillFromSignal(sig) && (
                            <button
                              type="button"
                              onClick={() => {
                                const prefill = buildPrefillFromSignal(sig);
                                if (prefill) onApplyPrefill(prefill);
                              }}
                              title="预填至委托下单"
                              className="p-1.5 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-accent-text)] hover:bg-[var(--qd-accent-soft)] transition-colors cursor-pointer"
                            >
                              <Send className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              onAskAiAboutSignal(
                                sig.symbol,
                                buildHolisticAiCioPrompt(sig.symbol, sig.timeframe, sig.headline)
                              )
                            }
                            title="✨ AI 综合研判（技术+宏观+舆论）"
                            className="px-2 py-1 rounded-lg bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] hover:opacity-90 transition-opacity inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer"
                          >
                            <Sparkles className="h-3 w-3" />
                            <span>AI 研判</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {/* Closed-Market Review Collapsible Section */}
                {closedFilteredSignals.length > 0 && (
                  <div
                    data-testid="dock-closed-market-section"
                    className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] overflow-hidden"
                  >
                    <button
                      type="button"
                      data-testid="dock-closed-market-toggle"
                      onClick={() => setClosedMarketExpanded((v) => !v)}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-[11.5px] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        {closedMarketExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <span>休市复盘 ({closedFilteredSignals.length})</span>
                      </span>
                      <span className="text-[10.5px]">不计入提醒角标</span>
                    </button>

                    {closedMarketExpanded && (
                      <div className="divide-y divide-[var(--qd-border)] border-t border-[var(--qd-border)]">
                        {closedFilteredSignals.map((sig) => {
                          const kindMeta = getKindMeta(sig.kind);
                          const entryPx = isSignalActionableForOrder(sig)
                            ? (sig.tradeSetup?.entryPrice ?? null)
                            : null;
                          return (
                            <div
                              key={sig.id}
                              data-testid={`dock-feed-item-${sig.symbol}`}
                              onClick={() => onSelectFeedSignal(sig)}
                              className="px-3.5 py-2.5 cursor-pointer opacity-75 hover:opacity-100 hover:bg-[var(--qd-surface-hover)] transition-all space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2 tabular-nums">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-semibold text-[var(--qd-text)] truncate">
                                    {sig.symbol}
                                  </span>
                                  <span className="text-[10.5px] text-[var(--qd-text-muted)]">
                                    {sig.timeframe}
                                  </span>
                                  <span className="text-[var(--qd-text-muted)]">·</span>
                                  <span className={cn('text-[11px]', kindMeta.cls)}>
                                    {kindMeta.label}
                                  </span>
                                </div>
                                <span className="text-[10.5px] text-[var(--qd-text-muted)] shrink-0">
                                  {sig.marketSessionNote ?? '休市'}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-[var(--qd-text-secondary)]">
                                <span className="truncate">
                                  {entryPx !== null
                                    ? `复盘参考 ${fmtPx(entryPx, sig.precision)}`
                                    : `收盘 ${fmtPx(sig.currentPrice, sig.precision)}`}
                                </span>
                                <span className="font-semibold">{sig.score} 分</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </motion.div>
      )}

      {subTab === 'env' && (
        <MarketEnvironmentFilterPanel onJumpToSymbol={onJumpToSymbol} />
      )}
    </div>
  );
}
