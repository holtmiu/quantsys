import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  BookOpen,
  Check,
  Crosshair,
  Eye,
  EyeOff,
  ListFilter,
  Loader2,
  Radar,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  EASE_OUT_EXPO,
  SPRING_SNAPPY,
  SPRING_TACTILE,
  SlidingTabPill,
} from './ui/motion-primitives';
import {
  buildProjectionFromRadarSignal,
  computeAlertDistancePct,
} from '../quant/priceAlerts';
import { getSymbolMeta } from '../quant/marketGenerator';
import type {
  ChartPriceAlert,
  ChartRadarPlanProjection,
  MarketTicker,
  RadarScanResult,
  RadarSignalItem,
  RadarTicketPrefill,
  SymbolId,
  Timeframe,
} from '../quant/types';

interface RightRadarAlertsDockProps {
  activeSymbol: SymbolId;
  activeTimeframe: Timeframe;
  currentPrice: number;
  precision: number;
  currency: string;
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
  studyAlertCount: number;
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
  }) => void;
  onCreatePlanAlerts: (plan: ChartRadarPlanProjection) => number;
  onDeletePriceAlert: (alertId: string) => void;
  onRearmPriceAlert: (alertId: string) => void;
  onAlertToOrder: (alert: ChartPriceAlert) => void;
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
      return { label: '持仓减仓', cls: 'text-[var(--qd-down)]' };
    case 'SHORT_OPPORTUNITY':
      return { label: '做空机会', cls: 'text-[var(--qd-down)]' };
    case 'LONG_OPPORTUNITY':
      return { label: '做多机会', cls: 'text-[var(--qd-up)]' };
    case 'ADD_ZONE_READY':
      return { label: '回调低吸', cls: 'text-[var(--qd-accent-text)]' };
    default:
      return { label: '异动关注', cls: 'text-[var(--qd-warn)]' };
  }
}

export function RightRadarAlertsDock({
  activeSymbol,
  activeTimeframe,
  currentPrice,
  precision,
  currency,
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
  studyAlertCount,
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
  onJumpToSymbol,
  onTriggerStudyReminder,
}: RightRadarAlertsDockProps) {
  const [subTab, setSubTab] = useState<'symbol' | 'feed'>('symbol');
  const [feedFilter, setFeedFilter] = useState<'ALL' | 'RISK' | 'LONG' | 'SHORT'>('ALL');
  const [alertScope, setAlertScope] = useState<'SYMBOL' | 'ALL'>('SYMBOL');
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [alertPriceInput, setAlertPriceInput] = useState('');
  const [alertLabelInput, setAlertLabelInput] = useState('');
  const [quickNotice, setQuickNotice] = useState<string | null>(null);
  const [focusedFeedIdx, setFocusedFeedIdx] = useState<number>(0);

  const watchlistPopoverRef = useRef<HTMLDivElement | null>(null);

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

  const activeSymbolSignal = useMemo(() => {
    return signals.find((s) => s.symbol === activeSymbol) ?? null;
  }, [signals, activeSymbol]);

  const activeSymbolPlan = useMemo(
    () => buildProjectionFromRadarSignal(activeSymbolSignal),
    [activeSymbolSignal]
  );

  const isCurrentPlanProjected = Boolean(
    radarPlanLayerEnabled &&
      projectedPlan &&
      activeSymbolPlan &&
      projectedPlan.symbol === activeSymbol &&
      projectedPlan.id === activeSymbolPlan.id
  );

  const filteredSignals = useMemo(() => {
    return signals.filter((s) => {
      if (feedFilter === 'RISK') return s.kind === 'REDUCE_RISK';
      if (feedFilter === 'LONG')
        return s.kind === 'LONG_OPPORTUNITY' || s.kind === 'ADD_ZONE_READY';
      if (feedFilter === 'SHORT') return s.kind === 'SHORT_OPPORTUNITY';
      return true;
    });
  }, [signals, feedFilter]);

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
    });
    setAlertPriceInput('');
    setAlertLabelInput('');
    setQuickNotice(
      `已设 ${condition === 'ABOVE' ? '上穿' : '下穿'} ${fmtPx(parsed, precision)} 提醒`
    );
  };

  const buildPrefillFromSignal = (sig: RadarSignalItem): RadarTicketPrefill | null => {
    if (sig.tradeSetup) {
      return {
        id: `dock-${sig.id}-${Date.now()}`,
        symbol: sig.symbol,
        timeframe: sig.timeframe,
        side: sig.tradeSetup.direction,
        orderType: sig.tradeSetup.entryMode === 'DIRECT' ? 'MARKET' : 'LIMIT',
        limitPrice: sig.tradeSetup.entryPrice,
        stopLossPrice: sig.tradeSetup.stopLossPrice,
        takeProfitPrice: sig.tradeSetup.tp1Price ?? sig.tradeSetup.targetPrice,
        badge: sig.actionLabel,
        reason: sig.headline,
      };
    }
    if (sig.kind === 'REDUCE_RISK') {
      return {
        id: `dock-trim-${sig.id}-${Date.now()}`,
        symbol: sig.symbol,
        timeframe: sig.timeframe,
        side: 'SELL',
        orderType: 'LIMIT',
        limitPrice: sig.currentPrice,
        quantity: sig.holdingContext?.suggestedTrimQty,
        badge: `减仓 ${sig.holdingContext?.suggestedTrimPct ?? 30}%`,
        reason: sig.headline,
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

  return (
    <div
      data-testid="right-radar-alerts-dock"
      className="flex flex-col flex-1 min-h-0 text-xs bg-[var(--qd-surface-alt)]"
    >
      {/* Compact Scanner Controls Strip */}
      <div className="px-3.5 py-2.5 border-b border-[var(--qd-border)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onToggleAutoScan}
            title={autoScanEnabled ? '暂停自动扫描' : '开启定时自动扫描'}
            className={`px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              autoScanEnabled
                ? 'border-[var(--qd-up)]/45 bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                : 'border-[var(--qd-border)] bg-[var(--qd-input-bg)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            }`}
          >
            {autoScanEnabled ? '自动扫' : '手动'}
          </button>

          <button
            type="button"
            onClick={onToggleSyncChartTimeframe}
            title="是否跟随当前主图 K 线周期扫描"
            className={`px-1.5 py-1 rounded-lg border text-[10px] font-mono transition-colors whitespace-nowrap cursor-pointer ${
              syncChartTimeframe
                ? 'border-[var(--qd-accent)]/40 bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                : 'border-[var(--qd-border)] bg-[var(--qd-input-bg)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            }`}
          >
            {syncChartTimeframe ? `随图 ${activeTimeframe}` : scanTimeframe}
          </button>

          {!syncChartTimeframe && (
            <select
              aria-label="雷达扫描周期"
              value={scanTimeframe}
              onChange={(e) => onChangeScanTimeframe(e.target.value as Timeframe)}
              className="qd-input-surface rounded-lg px-1.5 py-0.5 text-[10px] font-mono"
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
          <div ref={watchlistPopoverRef} className="relative">
            <button
              type="button"
              onClick={() => setWatchlistOpen((v) => !v)}
              aria-label="配置监控标的池"
              title={`监控 ${monitoredSymbols.length} 个标的`}
              className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-lg border text-[10px] font-mono transition-colors cursor-pointer ${
                watchlistOpen
                  ? 'border-[var(--qd-accent)]/50 bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                  : 'border-[var(--qd-border)] bg-[var(--qd-input-bg)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
              }`}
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
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="qd-glass-popover absolute right-0 mt-1.5 w-56 max-h-64 overflow-y-auto rounded-xl p-2 z-40 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-[10px] text-[var(--qd-text-muted)] pb-1 border-b border-[var(--qd-border)]">
                    <span>监控标的池 ({monitoredSymbols.length}/24)</span>
                    <button
                      type="button"
                      onClick={() => setWatchlistOpen(false)}
                      className="text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer"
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
                          className={`px-2 py-1 rounded-lg text-[10px] font-mono text-left flex items-center justify-between gap-1 border transition-colors cursor-pointer ${
                            checked
                              ? 'border-[var(--qd-accent)]/45 bg-[var(--qd-accent-soft)] text-[var(--qd-text)]'
                              : 'border-[var(--qd-border)] bg-[var(--qd-input-bg)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                          }`}
                        >
                          <span className="truncate">
                            {item.symbol.replace('/USDT', '')}
                            {item.isHeld ? '★' : ''}
                          </span>
                          {checked && (
                            <Check className="h-2.5 w-2.5 text-[var(--qd-accent-text)] shrink-0" />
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
            className="qd-rail-btn h-6 w-6 cursor-pointer"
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
            className="qd-rail-btn h-6 w-6 disabled:opacity-50 cursor-pointer"
          >
            {scanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--qd-accent-text)]" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Sub-view Switcher: 当前标的 (Plan + 🔔) vs 全市场机会 (Compact Master-Detail Feed) */}
      <div className="px-3.5 pt-2.5 pb-2 border-b border-[var(--qd-border)]">
        <div
          className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-[var(--qd-input-bg)] border border-[var(--qd-border)]"
          role="tablist"
          aria-label="盯盘子视图切换"
        >
          <button
            type="button"
            role="tab"
            data-testid="dock-subtab-symbol"
            aria-selected={subTab === 'symbol'}
            onClick={() => setSubTab('symbol')}
            className={`relative py-1.5 text-[11px] font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              subTab === 'symbol'
                ? 'text-[var(--qd-text)]'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            }`}
          >
            {subTab === 'symbol' && <SlidingTabPill layoutId="dock-subtab-pill" />}
            <span className="relative z-10">当前标的 · 🔔 {activeAlertCountForSymbol}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="dock-subtab-feed"
            aria-selected={subTab === 'feed'}
            onClick={() => setSubTab('feed')}
            className={`relative py-1.5 text-[11px] font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              subTab === 'feed'
                ? 'text-[var(--qd-text)]'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            }`}
          >
            {subTab === 'feed' && <SlidingTabPill layoutId="dock-subtab-pill" />}
            <span className="relative z-10">全市场机会 ({signals.length})</span>
          </button>
        </div>
      </div>

      <AnimatePresence>
        {quickNotice && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
            className="mx-3.5 mt-2 px-2.5 py-1.5 rounded-xl border border-[var(--qd-warn)]/40 bg-[var(--qd-warn-soft)] text-[11px] text-[var(--qd-warn)] font-mono"
          >
            {quickNotice}
          </motion.div>
        )}
      </AnimatePresence>

      {/* SUB-VIEW 1: CURRENT SYMBOL PLAN + PRICE ALERTS */}
      {subTab === 'symbol' && (
        <motion.div
          key="dock-subtab-symbol-body"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
          className="flex-1 overflow-y-auto divide-y divide-[var(--qd-border)]"
        >
          {/* Active Symbol Plan Block */}
          <div className="p-3.5 space-y-2.5" data-testid="dock-current-symbol-plan">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Radar className="h-3.5 w-3.5 text-[var(--qd-up)] shrink-0" />
                <span className="font-mono font-semibold text-[var(--qd-text)] truncate">
                  {activeSymbol}
                </span>
                <span className="text-[11px] text-[var(--qd-text-muted)] font-mono">
                  {activeTimeframe}
                </span>
              </div>
              <button
                type="button"
                onClick={onTriggerStudyReminder}
                title="生成当前盘面均线+ICT学习拆解（仅提醒不实盘）"
                className="inline-flex items-center gap-1 text-[10px] text-[var(--qd-warn)] hover:underline whitespace-nowrap cursor-pointer"
              >
                <BookOpen className="h-3 w-3" />
                <span>学习拆解{studyAlertCount > 0 ? ` (${studyAlertCount})` : ''}</span>
              </button>
            </div>

            {activeSymbolSignal && activeSymbolPlan ? (
              <div className="space-y-2.5">
                {/* Clean unboxed typographic metadata row */}
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-mono tabular-nums">
                  <span
                    className={`font-sans font-semibold ${
                      activeSymbolPlan.direction === 'LONG'
                        ? 'text-[var(--qd-up)]'
                        : 'text-[var(--qd-down)]'
                    }`}
                  >
                    {activeSymbolPlan.title}
                  </span>
                  <span className="text-[var(--qd-text-muted)]">·</span>
                  <span className="text-[var(--qd-text)]">{activeSymbolPlan.convictionScore}分</span>
                  <span className="text-[var(--qd-text-muted)]">·</span>
                  <span className="text-[var(--qd-accent-text)]">
                    1:{activeSymbolPlan.riskRewardRatio.toFixed(1)}
                  </span>
                  {activeSymbolPlan.tag && (
                    <>
                      <span className="text-[var(--qd-text-muted)]">·</span>
                      <span className="font-sans text-[var(--qd-warn)]">{activeSymbolPlan.tag}</span>
                    </>
                  )}
                </div>

                {/* Tabular Key Price Grid */}
                <div className="qd-panel-subtle rounded-xl grid grid-cols-2 gap-x-3 gap-y-2 p-2.5 font-mono tabular-nums text-[11px]">
                  <div>
                    <div className="text-[10px] font-sans text-[var(--qd-text-muted)]">
                      {activeSymbolPlan.entryMode === 'DIRECT' ? '现价入场' : '挂单入场'}
                    </div>
                    <div className="text-[var(--qd-accent-text)] font-semibold mt-0.5">
                      {fmtPx(activeSymbolPlan.entryPrice, precision)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-sans text-[var(--qd-text-muted)]">失效止损 SL</div>
                    <div className="text-[var(--qd-down)] font-semibold mt-0.5">
                      {fmtPx(activeSymbolPlan.stopLossPrice, precision)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-sans text-[var(--qd-text-muted)]">目标 TP1</div>
                    <div className="text-[var(--qd-up)] font-medium mt-0.5">
                      {fmtPx(activeSymbolPlan.tp1Price ?? activeSymbolPlan.targetPrice, precision)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-sans text-[var(--qd-text-muted)]">目标 TP2</div>
                    <div className="text-[var(--qd-up)] font-medium mt-0.5">
                      {fmtPx(activeSymbolPlan.tp2Price ?? activeSymbolPlan.targetPrice, precision)}
                    </div>
                  </div>
                </div>

                {activeSymbolPlan.splitEntries && activeSymbolPlan.splitEntries.length >= 2 && (
                  <div className="text-[10.5px] font-mono tabular-nums text-[var(--qd-text-secondary)] space-y-0.5">
                    {activeSymbolPlan.splitEntries.map((tr) => (
                      <div key={tr.tranche} className="flex items-center justify-between gap-2">
                        <span className="font-sans text-[var(--qd-text-secondary)] truncate">
                          {tr.tranche}档 ({tr.ratioPct}%) · {tr.basis}
                        </span>
                        <span className="text-[var(--qd-accent-text)] shrink-0">
                          {fmtPx(tr.price, precision)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <p className="text-[11px] text-[var(--qd-text-secondary)] leading-relaxed line-clamp-2">
                  {activeSymbolSignal.headline}
                  {activeSymbolSignal.reasons[0] ? ` — ${activeSymbolSignal.reasons[0]}` : ''}
                </p>

                {activeSymbolPlan.cancelIfPriceExceeds && (
                  <div className="text-[10.5px] font-mono tabular-nums text-[var(--qd-warn)]">
                    失效取消线：{fmtPx(activeSymbolPlan.cancelIfPriceExceeds, precision)} {currency}
                  </div>
                )}

                {/* 3 Crisp Actions */}
                <div className="grid grid-cols-3 gap-1.5 pt-0.5">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    transition={SPRING_TACTILE}
                    data-testid="dock-toggle-project-btn"
                    onClick={() =>
                      onProjectPlan(isCurrentPlanProjected ? null : activeSymbolPlan)
                    }
                    className={`py-1.5 px-2 rounded-lg border text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                      isCurrentPlanProjected
                        ? 'border-[var(--qd-up)]/50 bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                        : 'qd-card-surface text-[var(--qd-text)]'
                    }`}
                  >
                    {isCurrentPlanProjected ? (
                      <>
                        <EyeOff className="h-3 w-3" />
                        <span>已投影</span>
                      </>
                    ) : (
                      <>
                        <Eye className="h-3 w-3" />
                        <span>投影到图</span>
                      </>
                    )}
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
                    className="py-1.5 px-2 rounded-lg border border-[var(--qd-warn)]/40 bg-[var(--qd-warn-soft)] hover:opacity-90 text-[11px] font-medium text-[var(--qd-warn)] inline-flex items-center justify-center gap-1 transition-opacity whitespace-nowrap cursor-pointer"
                  >
                    <Bell className="h-3 w-3" />
                    <span>设提醒</span>
                  </motion.button>

                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    transition={SPRING_TACTILE}
                    data-testid="dock-prefill-order-btn"
                    onClick={() => {
                      const prefill = buildPrefillFromSignal(activeSymbolSignal);
                      if (prefill) onApplyPrefill(prefill);
                    }}
                    className="py-1.5 px-2 rounded-lg border border-[var(--qd-accent)]/45 bg-[var(--qd-accent-soft)] hover:opacity-90 text-[11px] font-medium text-[var(--qd-accent-text)] inline-flex items-center justify-center gap-1 transition-opacity whitespace-nowrap cursor-pointer"
                  >
                    <Send className="h-3 w-3" />
                    <span>预填下单</span>
                  </motion.button>
                </div>
              </div>
            ) : (
              <div className="py-3 space-y-2 text-[11px] text-[var(--qd-text-secondary)]">
                <p className="leading-relaxed">
                  当前 {activeSymbol} ({activeTimeframe}) 暂无高胜率入场信号，系统正在保持风控静默。
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onScanNow}
                    disabled={scanning}
                    className="qd-card-surface px-2.5 py-1 rounded-lg text-[var(--qd-text)] text-[11px] cursor-pointer"
                  >
                    {scanning ? '扫描中...' : '立即扫描'}
                  </button>
                  {signals.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSubTab('feed')}
                      className="text-[var(--qd-accent-text)] hover:underline text-[11px] cursor-pointer"
                    >
                      查看全市场 {signals.length} 个机会 →
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Interactive Price Alerts Block (🔔) */}
          <div className="p-3.5 space-y-3" data-testid="dock-price-alerts-section">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Bell className="h-3.5 w-3.5 text-[var(--qd-warn)]" />
                <span className="font-semibold text-[var(--qd-text)]">触价提醒</span>
                <span className="font-mono text-[10px] text-[var(--qd-text-muted)]">
                  ({activeAlertCountForSymbol} 监听)
                </span>
              </div>
              <div className="flex items-center gap-1 text-[10px]">
                <button
                  type="button"
                  onClick={() => setAlertScope('SYMBOL')}
                  className={`px-1.5 py-0.5 rounded-md transition-colors cursor-pointer ${
                    alertScope === 'SYMBOL'
                      ? 'bg-[var(--qd-surface-active)] text-[var(--qd-text)] font-medium'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  当前 ({symbolAlerts.length})
                </button>
                <button
                  type="button"
                  onClick={() => setAlertScope('ALL')}
                  className={`px-1.5 py-0.5 rounded-md transition-colors cursor-pointer ${
                    alertScope === 'ALL'
                      ? 'bg-[var(--qd-surface-active)] text-[var(--qd-text)] font-medium'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  全部 ({priceAlerts.length})
                </button>
              </div>
            </div>

            {/* Quick Manual Price Alert Input */}
            <form onSubmit={handleManualAddAlert} className="space-y-1.5">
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
                    className="qd-input-surface w-full px-2.5 py-1.5 rounded-xl text-xs font-mono tabular-nums"
                  />
                  {previewCond && (
                    <span
                      className={`pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-sans ${
                        previewCond === '上穿'
                          ? 'text-[var(--qd-warn)]'
                          : 'text-[var(--qd-accent-text)]'
                      }`}
                    >
                      {previewCond}
                    </span>
                  )}
                </div>
                <motion.button
                  type="submit"
                  whileTap={{ scale: 0.96 }}
                  transition={SPRING_TACTILE}
                  data-testid="dock-alert-add-btn"
                  className="px-2.5 py-1.5 rounded-xl bg-[var(--qd-warn-soft)] border border-[var(--qd-warn)]/40 text-[var(--qd-warn)] text-[11px] font-medium whitespace-nowrap hover:opacity-90 transition-opacity cursor-pointer"
                >
                  + 提醒
                </motion.button>
              </div>
              <input
                type="text"
                value={alertLabelInput}
                onChange={(e) => setAlertLabelInput(e.target.value)}
                placeholder="备注标签（可选，如 回踩多OB / 突破前高）"
                aria-label="触价提醒备注"
                className="qd-input-surface w-full px-2.5 py-1.5 rounded-xl text-[11px]"
              />
              <div className="text-[10px] text-[var(--qd-text-muted)]">
                提示：也可直接在左侧 K 线图任意价位右键 →「在此价位设触价提醒」
              </div>
            </form>

            {/* Alerts List */}
            {visibleAlerts.length === 0 ? (
              <div className="py-4 text-center text-[11px] text-[var(--qd-text-muted)]">
                暂无触价提醒。输入目标价或在 K 线图右键快速创建。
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
                  return (
                    <div
                      key={alert.id}
                      data-testid="dock-price-alert-row"
                      className="py-2 flex items-center justify-between gap-2 group"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (alert.symbol !== activeSymbol) onJumpToSymbol(alert.symbol);
                        }}
                        className="flex-1 min-w-0 text-left space-y-0.5 cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5 font-mono tabular-nums">
                          {alert.condition === 'ABOVE' ? (
                            <ArrowUpRight className="h-3.5 w-3.5 text-[var(--qd-warn)] shrink-0" />
                          ) : (
                            <ArrowDownRight className="h-3.5 w-3.5 text-[var(--qd-accent-text)] shrink-0" />
                          )}
                          <span className="text-[var(--qd-text)] font-semibold">
                            {fmtPx(alert.targetPrice, symMeta.precision)}
                          </span>
                          {alertScope === 'ALL' && (
                            <span className="text-[10px] text-[var(--qd-text-secondary)]">
                              {alert.symbol.replace('/USDT', '')}
                            </span>
                          )}
                          {distPct !== null && !isTriggered && (
                            <span
                              className={`text-[10px] ${
                                distPct >= 0
                                  ? 'text-[var(--qd-warn)]'
                                  : 'text-[var(--qd-accent-text)]'
                              }`}
                            >
                              {distPct >= 0 ? '+' : ''}
                              {distPct.toFixed(2)}%
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-[10px] text-[var(--qd-text-muted)] truncate">
                          <span
                            className={
                              isTriggered
                                ? 'text-[var(--qd-up)] font-medium'
                                : 'text-[var(--qd-text-secondary)]'
                            }
                          >
                            {isTriggered ? '已触达' : alert.condition === 'ABOVE' ? '上穿监听' : '下穿监听'}
                          </span>
                          {alert.label && (
                            <>
                              <span>·</span>
                              <span className="truncate text-[var(--qd-text-secondary)]">
                                {alert.label}
                              </span>
                            </>
                          )}
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onAlertToOrder(alert)}
                          title="按此价位预填限价单"
                          className="qd-card-surface px-1.5 py-0.5 rounded-md text-[10px] text-[var(--qd-accent-text)] cursor-pointer"
                        >
                          转挂单
                        </button>
                        {isTriggered && (
                          <button
                            type="button"
                            onClick={() => onRearmPriceAlert(alert.id)}
                            aria-label="重新启用此提醒"
                            title="重新启用提醒"
                            className="p-1 rounded-md text-[var(--qd-text-muted)] hover:text-[var(--qd-warn)] transition-colors cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDeletePriceAlert(alert.id)}
                          aria-label="删除此触价提醒"
                          title="删除提醒"
                          className="p-1 rounded-md text-[var(--qd-text-muted)] hover:text-[var(--qd-down)] transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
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

      {/* SUB-VIEW 2: ALL-MARKET COMPACT MASTER-DETAIL OPPORTUNITY FEED */}
      {subTab === 'feed' && (
        <motion.div
          key="dock-subtab-feed-body"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
          className="flex-1 flex flex-col min-h-0 outline-none"
          tabIndex={0}
          onKeyDown={handleFeedKeyDown}
          data-testid="dock-market-feed"
        >
          {/* Filter Row */}
          <div className="px-3.5 py-2 border-b border-[var(--qd-border)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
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
                  className={`relative px-2 py-0.5 rounded-md text-[10.5px] transition-colors whitespace-nowrap cursor-pointer ${
                    feedFilter === key
                      ? 'text-[var(--qd-text)] font-medium'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  }`}
                >
                  {feedFilter === key && (
                    <motion.span
                      layoutId="dock-feed-filter-pill"
                      transition={SPRING_SNAPPY}
                      className="absolute inset-0 rounded-md bg-[var(--qd-surface-active)]"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">{label}</span>
                </button>
              ))}
            </div>
            <span className="text-[10px] font-mono text-[var(--qd-text-muted)]">↑↓ 切图投影</span>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[var(--qd-border)]">
            {filteredSignals.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-2 text-[var(--qd-text-muted)]">
                <p>当前筛选条件下暂无符合风控门槛的信号。</p>
                <button
                  type="button"
                  onClick={onScanNow}
                  className="qd-card-surface px-2.5 py-1 rounded-lg text-[var(--qd-text)] cursor-pointer"
                >
                  立即扫描 {monitoredSymbols.length} 个标的
                </button>
              </div>
            ) : (
              filteredSignals.map((sig, idx) => {
                const kindMeta = getKindMeta(sig.kind);
                const isSelected =
                  sig.symbol === activeSymbol &&
                  projectedPlan?.id === sig.id &&
                  radarPlanLayerEnabled;
                const entryPx = sig.tradeSetup?.entryPrice ?? sig.addPlan?.tiers[0]?.price ?? null;
                const distPct =
                  entryPx !== null && sig.currentPrice > 0
                    ? ((entryPx - sig.currentPrice) / sig.currentPrice) * 100
                    : null;
                const regimeTag =
                  sig.tradeSetup?.acceptanceState === 'HIGH_ACCEPTANCE'
                    ? '以横代跌'
                    : sig.tradeSetup?.vpvrContext?.overheadLvnVacuum
                      ? '筹码真空'
                      : sig.tradeSetup?.orderbookTag || sig.tradeSetup?.sessionTag || null;

                return (
                  <div
                    key={sig.id}
                    data-testid={`dock-feed-item-${sig.symbol}`}
                    onClick={() => {
                      setFocusedFeedIdx(idx);
                      onSelectFeedSignal(sig);
                    }}
                    className={`px-3.5 py-2.5 cursor-pointer transition-colors space-y-1.5 ${
                      isSelected
                        ? 'bg-[var(--qd-surface-active)]'
                        : sig.symbol === activeSymbol
                          ? 'bg-[var(--qd-surface-hover)]'
                          : 'hover:bg-[var(--qd-surface-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono tabular-nums">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-semibold text-[var(--qd-text)] truncate">
                          {sig.symbol}
                        </span>
                        <span className="text-[10px] text-[var(--qd-text-muted)]">
                          {sig.timeframe}
                        </span>
                        <span className="text-[var(--qd-text-muted)]">·</span>
                        <span className={`font-sans text-[11px] font-medium ${kindMeta.cls}`}>
                          {kindMeta.label}
                        </span>
                      </div>
                      <span className="text-[11px] font-semibold text-[var(--qd-text)] shrink-0">
                        {sig.score}分
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums text-[var(--qd-text-secondary)]">
                      <span className="truncate">
                        {entryPx !== null
                          ? `入 ${fmtPx(entryPx, sig.precision)}${
                              distPct !== null
                                ? ` (${distPct >= 0 ? '+' : ''}${distPct.toFixed(1)}%)`
                                : ''
                            }`
                          : `现 ${fmtPx(sig.currentPrice, sig.precision)}`}
                        {regimeTag ? ` · ${regimeTag}` : ''}
                      </span>

                      <div
                        className="flex items-center gap-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectFeedSignal(sig)}
                          title="切换主图并投影交易计划"
                          className="p-1 rounded-md text-[var(--qd-text-muted)] hover:text-[var(--qd-up)] hover:bg-[var(--qd-up-soft)] transition-colors cursor-pointer"
                        >
                          <Crosshair className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const prefill = buildPrefillFromSignal(sig);
                            if (prefill) onApplyPrefill(prefill);
                          }}
                          title="预填至右侧委托下单"
                          className="p-1 rounded-md text-[var(--qd-text-muted)] hover:text-[var(--qd-accent-text)] hover:bg-[var(--qd-accent-soft)] transition-colors cursor-pointer"
                        >
                          <Send className="h-3 w-3" />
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
                          className="p-1 rounded-md text-[var(--qd-text-muted)] hover:text-[var(--qd-warn)] hover:bg-[var(--qd-warn-soft)] transition-colors cursor-pointer"
                        >
                          <Sparkles className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </motion.div>
      )}
    </div>
  );
}
