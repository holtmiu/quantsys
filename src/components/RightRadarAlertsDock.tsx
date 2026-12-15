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
  Radar,
  RefreshCw,
  RotateCcw,
  Send,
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
  computeAlertDistancePct,
} from '../quant/priceAlerts';
import { countActiveRadarBadgeSignals } from '../quant/radarEngine';
import { getSymbolMeta } from '../quant/marketGenerator';
import {
  resolveDeployedStrategyForScan,
  resolveEffectiveRiskBudgetPct,
  type StrategyDeploymentStore,
} from '../quant/strategies/deploymentStore';
import { benchmarkAllStrategies } from '../quant/strategies/benchmark';
import type {
  Candle,
  ChartPriceAlert,
  ChartRadarPlanProjection,
  MarketTicker,
  OrderGuardianAlert,
  RadarScanResult,
  RadarSignalItem,
  RadarTicketPrefill,
  SymbolId,
  Timeframe,
} from '../quant/types';
import { cn } from '../lib/utils';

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
  }) => void;
  onCreatePlanAlerts: (plan: ChartRadarPlanProjection) => number;
  onDeletePriceAlert: (alertId: string) => void;
  onRearmPriceAlert: (alertId: string) => void;
  onAlertToOrder: (alert: ChartPriceAlert) => void;
  onCancelOrderById?: (orderId: string) => void;
  cancelingOrderId?: string | null;
  onJumpToSymbol: (symbol: SymbolId) => void;
  onTriggerStudyReminder: () => void;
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
      return { label: '异动关注', cls: 'text-[var(--qd-warn)]', bg: 'bg-[var(--qd-warn-soft)]' };
  }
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
  onRearmPriceAlert,
  onAlertToOrder,
  onCancelOrderById,
  cancelingOrderId = null,
  onJumpToSymbol,
  onTriggerStudyReminder,
}: RightRadarAlertsDockProps) {
  const [subTab, setSubTab] = useState<'symbol' | 'feed'>('symbol');
  const [feedFilter, setFeedFilter] = useState<'ALL' | 'RISK' | 'LONG' | 'SHORT'>('ALL');
  const [alertScope, setAlertScope] = useState<'SYMBOL' | 'ALL'>('SYMBOL');
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [closedMarketExpanded, setClosedMarketExpanded] = useState(false);
  const [alertPriceInput, setAlertPriceInput] = useState('');
  const [alertLabelInput, setAlertLabelInput] = useState('');
  const [alertRequireConfirm, setAlertRequireConfirm] = useState(false);
  const [quickNotice, setQuickNotice] = useState<string | null>(null);
  const [focusedFeedIdx, setFocusedFeedIdx] = useState<number>(0);
  const [entryTierChoice, setEntryTierChoice] = useState<'CONSERVATIVE' | 'AGGRESSIVE'>('CONSERVATIVE');
  const [unlockedNegativeSignalId, setUnlockedNegativeSignalId] = useState<string | null>(null);

  const watchlistPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDetailsExpanded(false);
    setEntryTierChoice('CONSERVATIVE');
    setUnlockedNegativeSignalId(null);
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

  const isCurrentPlanProjected = Boolean(
    radarPlanLayerEnabled &&
      projectedPlan &&
      activeSymbolPlan &&
      projectedPlan.symbol === activeSymbol &&
      projectedPlan.timeframe === activeSymbolPlan.timeframe
  );

  const filteredSignals = useMemo(() => {
    return signals.filter((s) => {
      if (feedFilter === 'RISK') return s.kind === 'REDUCE_RISK' || s.kind === 'PROFIT_PROTECT';
      if (feedFilter === 'LONG')
        return s.kind === 'LONG_OPPORTUNITY' || s.kind === 'ADD_ZONE_READY';
      if (feedFilter === 'SHORT') return s.kind === 'SHORT_OPPORTUNITY';
      return true;
    });
  }, [signals, feedFilter]);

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
    onAddPriceAlert({
      symbol: activeSymbol,
      targetPrice: parsed,
      condition,
      label: alertLabelInput.trim() || undefined,
      requireReversalConfirm: alertRequireConfirm,
    });
    setAlertPriceInput('');
    setAlertLabelInput('');
    setQuickNotice(
      `已设 ${condition === 'ABOVE' ? '上穿' : '下穿'} ${fmtPx(parsed, precision)} ${
        alertRequireConfirm ? '复合收针' : ''
      }提醒`
    );
  };

  const buildPrefillFromSignal = (sig: RadarSignalItem): RadarTicketPrefill | null => {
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
        badge: `减仓 ${sig.holdingContext?.suggestedTrimPct ?? 30}%`,
        reason: sig.headline,
      };
    }
    if (sig.tradeSetup) {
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
        badge:
          useAgg && agg
            ? agg.label
            : sig.tradeSetup.entryMode === 'MOMENTUM_BREAKOUT'
              ? '🚀 放量突破跟进'
              : sig.actionLabel,
        reason: useAgg && agg ? `${sig.symbol} ${agg.basis}` : sig.headline,
      };
    }
    if (sig.addPlan && sig.addPlan.tiers[0]) {
      return {
        id: `dock-add-${sig.id}-${Date.now()}`,
        symbol: sig.symbol,
        timeframe: sig.timeframe,
        side: 'BUY',
        orderType: 'LIMIT',
        limitPrice: sig.addPlan.tiers[0].price,
        stopLossPrice: sig.addPlan.invalidationPrice,
        riskBudgetPct: resolveEffectiveRiskBudgetPct(
          deploymentStore?.globalOverlays,
          sig.timeframe
        ),
        badge: '1档回调低吸',
        reason: sig.headline,
      };
    }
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
          className="grid grid-cols-2 gap-0.5 p-0.5 rounded-[10px] bg-[var(--qd-surface-elevated)]"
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
              'h-7 text-[12px] font-medium rounded-[8px] transition-all whitespace-nowrap cursor-pointer',
              subTab === 'symbol'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            当前标的 · 🔔 {activeAlertCountForSymbol}
          </button>
          <button
            type="button"
            role="tab"
            data-testid="dock-subtab-feed"
            aria-selected={subTab === 'feed'}
            onClick={() => setSubTab('feed')}
            className={cn(
              'h-7 text-[12px] font-medium rounded-[8px] transition-all whitespace-nowrap cursor-pointer',
              subTab === 'feed'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            全市场机会 ({activeLiveSignalCount})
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
                  {activeSymbolSignal?.inStrikeZone && !activeSymbolSignal?.negativeExpectancy && (
                    <span
                      data-testid="dock-strike-zone-badge"
                      className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[var(--qd-warn)]"
                    >
                      <Flame className="h-3 w-3" />
                      击球区
                    </span>
                  )}
                  {activeSymbolSignal?.negativeExpectancy && (
                    <span
                      data-testid="dock-negative-expectancy-badge"
                      className="text-[11px] font-medium text-[var(--qd-text-muted)]"
                    >
                      回测负期望
                    </span>
                  )}
                  {activeSymbolSignal?.marketClosed && (
                    <span className="text-[11px] text-[var(--qd-text-muted)]">休市复盘</span>
                  )}
                </div>

                {/* Clickable Deployed Strategy Preset Attribution + Live WinRate/PF */}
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
                          · 胜率 {effectiveActiveBenchmark.winRatePct.toFixed(0)}% · PF{' '}
                          {effectiveActiveBenchmark.profitFactor.toFixed(2)} (
                          {effectiveActiveBenchmark.totalTrades}笔)
                        </span>
                      )}
                  </div>
                )}
              </div>

              {activeSymbolPlan ? (
                <div className="text-right shrink-0">
                  <span
                    title={
                      activeSymbolSignal?.scoreBreakdown
                        ? `综合评分 = 技术形态 ${activeSymbolSignal.scoreBreakdown.techScore} (60%) + 历史回测 ${activeSymbolSignal.scoreBreakdown.backtestScore} (25%) + 入场紧迫度 ${activeSymbolSignal.scoreBreakdown.proximityScore} (15%)${
                            activeSymbolSignal.scoreBreakdown.negativeExpectancyCapped
                              ? ' · PF<1.0 回测负期望 0.6× 折算且封顶 50 分'
                              : activeSymbolSignal.scoreBreakdown.highPfBonus > 0
                                ? ` + 高 PF 奖励 +${activeSymbolSignal.scoreBreakdown.highPfBonus}`
                                : ''
                          }`
                        : undefined
                    }
                    className={cn(
                      'inline-flex items-center px-2 py-0.5 rounded-lg text-[12px] font-bold tabular-nums',
                      activeSymbolSignal?.negativeExpectancy
                        ? 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)]'
                        : activeSymbolPlan.direction === 'LONG'
                          ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                          : 'bg-[var(--qd-down-soft)] text-[var(--qd-down)]'
                    )}
                  >
                    {activeSymbolPlan.convictionScore} 分
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={onTriggerStudyReminder}
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer shrink-0"
                >
                  <BookOpen className="h-3 w-3" />
                  <span>拆解{studyAlertCount > 0 ? ` (${studyAlertCount})` : ''}</span>
                </button>
              )}
            </div>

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

                      <div>
                        <div className="text-[11px] text-[var(--qd-text-muted)]">止盈目标 (TP1 / TP2)</div>
                        <div className="text-[14px] font-bold text-[var(--qd-up)] mt-0.5 leading-tight">
                          {fmtPx(activeSymbolPlan.tp1Price ?? activeSymbolPlan.targetPrice, precision)}
                        </div>
                        {activeSymbolPlan.tp2Price &&
                          activeSymbolPlan.tp2Price !== activeSymbolPlan.tp1Price && (
                            <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                              TP2 {fmtPx(activeSymbolPlan.tp2Price, precision)}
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

                {/* Clear Action Hierarchy: Negative-Expectancy Hard Veto OR 1 Primary Solid Apple Blue CTA */}
                {(() => {
                  const isRiskExitSignal =
                    activeSymbolSignal.kind === 'REDUCE_RISK' ||
                    activeSymbolSignal.kind === 'PROFIT_PROTECT';
                  const isNegativeVetoed =
                    Boolean(activeSymbolSignal.negativeExpectancy) &&
                    !isRiskExitSignal &&
                    unlockedNegativeSignalId !== activeSymbolSignal.id;

                  return (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center gap-2">
                        {isNegativeVetoed ? (
                          <button
                            type="button"
                            disabled
                            data-testid="dock-prefill-negative-veto"
                            className="flex-1 h-9 px-3 rounded-xl bg-rose-500/12 border border-rose-500/35 text-rose-400 text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-not-allowed"
                            title="当前策略在该标的/周期上历史回测 PF < 1.0（负期望），已禁止一键跟单"
                          >
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                            <span>⛔ 负期望策略·禁止一键跟单</span>
                          </button>
                        ) : (
                          <motion.button
                            type="button"
                            data-solid-cta="true"
                            whileTap={{ scale: 0.97 }}
                            transition={SPRING_TACTILE}
                            data-testid="dock-prefill-order-btn"
                            onClick={() => {
                              const prefill = buildPrefillFromSignal(activeSymbolSignal);
                              if (prefill) onApplyPrefill(prefill);
                            }}
                            className="flex-1 h-9 px-3 rounded-xl bg-[var(--qd-accent)] hover:opacity-95 text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition-opacity whitespace-nowrap cursor-pointer shadow-xs"
                          >
                            <Send className="h-3.5 w-3.5" />
                            <span>
                              {isRiskExitSignal
                                ? activeSymbolSignal.actionLabel
                                : activeSymbolPlan.entryMode === 'MOMENTUM_BREAKOUT'
                                  ? '🚀 放量突破市价跟进'
                                  : usingAggressiveTier
                                    ? '预填 EMA9 浅接限价单'
                                    : activeSymbolPlan.entryMode === 'DIRECT'
                                      ? '预填市价单'
                                      : '预填限价单'}
                            </span>
                          </motion.button>
                        )}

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
                            'h-9 px-2.5 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer',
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
                          className="h-9 w-9 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-warn)] inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
                        >
                          <Bell className="h-3.5 w-3.5" />
                        </motion.button>

                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.96 }}
                          transition={SPRING_TACTILE}
                          data-testid="dock-ask-ai-btn"
                          onClick={() =>
                            onAskAiAboutSignal(
                              activeSymbolSignal.symbol,
                              isRiskExitSignal
                                ? `请结合我当前 ${activeSymbolSignal.symbol} 持仓（数量 ${activeSymbolSignal.holdingContext?.quantity ?? '—'}、均价 ${activeSymbolSignal.holdingContext?.avgCostPrice ?? '—'}、仓位占比 ${activeSymbolSignal.holdingContext?.positionWeightPct ?? '—'}%）与历史加减仓记录，评估现在是否真的需要减仓、推荐减仓多少最合理、剩余仓位应在哪里止损？`
                                : `请基于当前 ${activeSymbolSignal.symbol} ${activeSymbolSignal.timeframe} 策略信号，帮我核验入场/止损/TP1/TP2 与以损定仓风控，并解释核心风险。`
                            )
                          }
                          title="打开全局 AI Agent 深度拆解该交易计划"
                          className="h-9 px-2.5 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-accent-text)] text-[12px] font-medium inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer shrink-0"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>问 AI</span>
                        </motion.button>
                      </div>

                      {isNegativeVetoed && (
                        <div className="flex items-center justify-between text-[10.5px] text-[var(--qd-text-muted)] px-0.5">
                          <span>回测 PF &lt; 1.0，建议切换 ORB / RSI(2) / EWMAC 重测</span>
                          <button
                            type="button"
                            data-testid="dock-prefill-negative-unlock"
                            onClick={() => setUnlockedNegativeSignalId(activeSymbolSignal.id)}
                            className="text-amber-400 hover:underline shrink-0 ml-2 cursor-pointer"
                          >
                            仍要手动预填
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </>
            ) : (
              <div className="py-2 space-y-2.5 text-[12.5px] text-[var(--qd-text-secondary)]">
                <p className="leading-relaxed">
                  当前 {activeSymbol} ({scanTimeframe}) 暂无高胜率入场信号，系统保持风控静默。
                </p>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onScanNow}
                    disabled={scanning}
                    className="h-8 px-3 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text)] text-[12px] font-medium cursor-pointer"
                  >
                    {scanning ? '扫描中...' : '立即扫描'}
                  </button>
                  {signals.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSubTab('feed')}
                      className="text-[var(--qd-accent-text)] hover:underline text-[12px] font-medium cursor-pointer"
                    >
                      查看全市场 {activeLiveSignalCount} 个实时机会 →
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
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Bell className="h-3.5 w-3.5 text-[var(--qd-warn)]" />
                <span className="text-[13px] font-semibold text-[var(--qd-text)]">触价提醒</span>
                <span className="text-[11px] text-[var(--qd-text-muted)] tabular-nums">
                  ({activeAlertCountForSymbol})
                </span>
              </div>
              <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--qd-surface-elevated)] text-[11px]">
                <button
                  type="button"
                  onClick={() => setAlertScope('SYMBOL')}
                  className={cn(
                    'px-2 py-0.5 rounded-md transition-colors cursor-pointer',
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
                    'px-2 py-0.5 rounded-md transition-colors cursor-pointer',
                    alertScope === 'ALL'
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] font-medium shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  全部 ({priceAlerts.length})
                </button>
              </div>
            </div>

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

            {visibleAlerts.length === 0 ? (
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
                  const isArmedPending = Boolean(
                    !isTriggered && alert.requireReversalConfirm && alert.armedAt
                  );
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
                          {distPct !== null && !isTriggered && (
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
                                : isArmedPending
                                  ? 'text-[var(--qd-warn)] font-medium'
                                  : 'text-[var(--qd-text-secondary)]'
                            }
                          >
                            {isTriggered
                              ? '已触达'
                              : isArmedPending
                                ? '已触价 · 待收针企稳'
                                : alert.condition === 'ABOVE'
                                  ? '上穿监听'
                                  : '下穿监听'}
                          </span>
                          {alert.requireReversalConfirm && !isTriggered && !isArmedPending && (
                            <span className="inline-flex items-center gap-0.5 text-[var(--qd-accent-text)]">
                              <ShieldCheck className="h-2.5 w-2.5" />
                              收针复合
                            </span>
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
                        {isTriggered && (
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

          <div className="flex-1 overflow-y-auto p-3 space-y-2">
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
                  const entryPx = sig.tradeSetup?.entryPrice ?? sig.addPlan?.tiers[0]?.price ?? null;
                  const distPct =
                    entryPx !== null && sig.currentPrice > 0
                      ? ((entryPx - sig.currentPrice) / sig.currentPrice) * 100
                      : null;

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
                        sig.negativeExpectancy
                          ? 'bg-[var(--qd-surface)] border-[var(--qd-border)] opacity-75 hover:opacity-95'
                          : sig.inStrikeZone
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
                          <span
                            className={cn(
                              'text-[11.5px] font-semibold',
                              sig.negativeExpectancy ? 'text-[var(--qd-text-muted)]' : kindMeta.cls
                            )}
                          >
                            {kindMeta.label}
                          </span>
                          {sig.inStrikeZone && !sig.negativeExpectancy && (
                            <span
                              data-testid="dock-feed-strike-zone-badge"
                              className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold text-[var(--qd-warn)] shrink-0"
                            >
                              <Flame className="h-3 w-3" />
                              击球区
                            </span>
                          )}
                          {sig.negativeExpectancy && (
                            <span
                              data-testid="dock-feed-negative-expectancy-badge"
                              className="text-[10.5px] font-medium text-[var(--qd-text-muted)] shrink-0"
                            >
                              回测负期望
                            </span>
                          )}
                        </div>
                        <span
                          title={
                            sig.scoreBreakdown
                              ? `综合评分 = 技术形态 ${sig.scoreBreakdown.techScore} (60%) + 历史回测 ${sig.scoreBreakdown.backtestScore} (25%) + 入场紧迫度 ${sig.scoreBreakdown.proximityScore} (15%)${
                                  sig.scoreBreakdown.negativeExpectancyCapped
                                    ? ' · PF<1.0 回测负期望 0.6× 折算且封顶 50 分'
                                    : sig.scoreBreakdown.highPfBonus > 0
                                      ? ` + 高 PF 奖励 +${sig.scoreBreakdown.highPfBonus}`
                                      : ''
                                }`
                              : undefined
                          }
                          className={cn(
                            'px-1.5 py-0.5 rounded-md text-[11px] font-bold shrink-0',
                            sig.negativeExpectancy
                              ? 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)]'
                              : cn(kindMeta.bg, kindMeta.cls)
                          )}
                        >
                          {sig.score}
                        </span>
                      </div>

                      {(sig.strategyProfileName || sig.strategyBenchmark) && (
                        <div className="text-[11px] text-[var(--qd-text-muted)] truncate tabular-nums">
                          {sig.strategyProfileName ?? sig.strategyMode}
                          {sig.strategyBenchmark && sig.strategyBenchmark.totalTrades > 0
                            ? ` · 胜率 ${sig.strategyBenchmark.winRatePct.toFixed(0)}% · PF ${sig.strategyBenchmark.profitFactor.toFixed(2)}`
                            : ''}
                          {sig.negativeExpectancy ? ' · 回测负期望(已折算)' : ''}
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
                            ? `入场 ${fmtPx(entryPx, sig.precision)}${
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
                            title="切换主图并投影交易计划"
                            className="p-1.5 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-up)] hover:bg-[var(--qd-up-soft)] transition-colors cursor-pointer"
                          >
                            <Crosshair className="h-3.5 w-3.5" />
                          </button>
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
                          <button
                            type="button"
                            onClick={() =>
                              onAskAiAboutSignal(
                                sig.symbol,
                                `请结合 ${sig.symbol} ${sig.timeframe} 当前结构拆解信号「${sig.headline}」的关键支撑阻力与风控要点。`
                              )
                            }
                            title="问 AI 拆解"
                            className="p-1.5 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-warn)] hover:bg-[var(--qd-warn-soft)] transition-colors cursor-pointer"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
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
                          const entryPx =
                            sig.tradeSetup?.entryPrice ?? sig.addPlan?.tiers[0]?.price ?? null;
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
    </div>
  );
}
