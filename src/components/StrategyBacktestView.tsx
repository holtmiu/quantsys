import { useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Brush,
  Check,
  FlaskConical,
  Gamepad2,
  Play,
  Sparkles,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { TradingViewChart } from './TradingViewChart';
import { EquityCurveChart } from './EquityCurveChart';
import { ChartAiCopilotPlugin } from './ChartAiCopilotPlugin';
import { runMaTrendBacktest } from '../quant/backtest';
import { evaluateAlphaFactors } from '../quant/factors';
import {
  ALL_TIMEFRAMES,
  SYMBOLS,
  TIMEFRAME_BARS_PER_YEAR,
  getSymbolMeta,
  type SymbolMeta,
} from '../quant/marketGenerator';
import {
  STRATEGY_PARAM_GROUP_LABELS,
  STRATEGY_PLUGINS,
  STRATEGY_PLUGIN_ORDER,
  getDefaultConfigForMode,
  getStrategyPlugin,
  sanitizeConfigForPlugin,
  type StrategyParamField,
  type StrategyParamGroup,
} from '../quant/strategies/registry';
import {
  createDefaultDeploymentStore,
  deleteStrategyPreset,
  upsertPresetAndBindSlot,
  type StrategyDeploymentStore,
  type StrategyPresetProfile,
} from '../quant/strategies/deploymentStore';
import type {
  Candle,
  ChartAiModelPreset,
  ChartAiPriceLevel,
  ChartSelectedRegion,
  FactorId,
  MaStrategyConfig,
  StrategyMode,
  SymbolId,
  Timeframe,
} from '../quant/types';
import { cn } from '../lib/utils';

export type StrategyLabSubTab = 'ma-backtest' | 'paper-sandbox' | 'factor-lab';

interface StrategyBacktestViewProps {
  activeSymbol: SymbolId;
  activeTimeframe: Timeframe;
  catalogSymbols?: SymbolMeta[];
  candles: Candle[];
  strategyConfig: MaStrategyConfig;
  deploymentStore?: StrategyDeploymentStore;
  onChangeDeploymentStore?: (next: StrategyDeploymentStore) => void;
  focusPresetId?: string | null;
  onConsumeFocusPreset?: () => void;
  backtestKlineLimit?: number | null;
  onChangeBacktestKlineLimit?: (limit: number | null) => void;
  activeSubTab?: StrategyLabSubTab;
  onChangeSubTab?: (tab: StrategyLabSubTab) => void;
  paperSandboxNode?: React.ReactNode;
  onSelectSymbol: (s: SymbolId) => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onApplyStrategyConfig: (cfg: MaStrategyConfig) => void;
  onOpenGlobalAgent?: (prompt?: string, autoSend?: boolean) => void;
}

const TIMEFRAMES: Timeframe[] = ALL_TIMEFRAMES;
const PARAM_GROUP_ORDER: StrategyParamGroup[] = ['CORE', 'RISK', 'STRUCTURE', 'EXECUTION'];

export function StrategyBacktestView({
  activeSymbol,
  activeTimeframe,
  catalogSymbols = SYMBOLS,
  candles,
  strategyConfig,
  deploymentStore: externalStore,
  onChangeDeploymentStore,
  focusPresetId = null,
  onConsumeFocusPreset,
  backtestKlineLimit = null,
  onChangeBacktestKlineLimit,
  activeSubTab: controlledSubTab,
  onChangeSubTab,
  paperSandboxNode,
  onSelectSymbol,
  onSelectTimeframe,
  onApplyStrategyConfig,
  onOpenGlobalAgent,
}: StrategyBacktestViewProps) {
  const [localStore, setLocalStore] = useState<StrategyDeploymentStore>(() =>
    createDefaultDeploymentStore()
  );
  const deploymentStore = externalStore ?? localStore;
  const updateStore = (next: StrategyDeploymentStore) => {
    if (onChangeDeploymentStore) {
      onChangeDeploymentStore(next);
    } else {
      setLocalStore(next);
    }
  };

  const [internalSubTab, setInternalSubTab] = useState<StrategyLabSubTab>('ma-backtest');
  const subTab = controlledSubTab ?? internalSubTab;
  const setSubTab = (next: StrategyLabSubTab) => {
    if (onChangeSubTab) {
      onChangeSubTab(next);
    } else {
      setInternalSubTab(next);
    }
  };
  const [draft, setDraft] = useState<MaStrategyConfig>(() =>
    sanitizeConfigForPlugin(strategyConfig.strategyMode ?? 'MA_ICT_CONFLUENCE', strategyConfig)
  );
  const [appliedConfig, setAppliedConfig] = useState<MaStrategyConfig>(() =>
    sanitizeConfigForPlugin(strategyConfig.strategyMode ?? 'MA_ICT_CONFLUENCE', strategyConfig)
  );
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [deployPanelOpen, setDeployPanelOpen] = useState<boolean>(false);
  const [presetNameInput, setPresetNameInput] = useState<string>('');
  const [deployTarget, setDeployTarget] = useState<
    'SHORT_TERM' | 'LONG_TERM' | 'SYMBOL_OVERRIDE' | 'LIBRARY_ONLY'
  >('SHORT_TERM');

  const [validationError, setValidationError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [selectedFactorId, setSelectedFactorId] = useState<FactorId>('VOL_ADJ_TREND');
  const [forwardHorizon, setForwardHorizon] = useState<number>(5);
  const [showBacktestIct, setShowBacktestIct] = useState<boolean>(true);
  const [backtestAiOpen, setBacktestAiOpen] = useState<boolean>(false);
  const [backtestBrushMode, setBacktestBrushMode] = useState<boolean>(false);
  const [backtestRegion, setBacktestRegion] = useState<ChartSelectedRegion | null>(null);
  const [backtestModelPreset, setBacktestModelPreset] = useState<ChartAiModelPreset>(
    'gemini-4-hydrogen-fast'
  );
  const [inspectedCandleTime, setInspectedCandleTime] = useState<number | null>(null);
  const [pinnedPriceLevel, setPinnedPriceLevel] = useState<ChartAiPriceLevel | null>(null);

  // When jumped from a Radar card preset link, load that preset directly into the editor
  useEffect(() => {
    if (!focusPresetId) return;
    const found = deploymentStore.presets.find((p) => p.id === focusPresetId);
    if (found) {
      const sanitized = sanitizeConfigForPlugin(found.strategyMode, found.config);
      setDraft(sanitized);
      setAppliedConfig(sanitized);
      setActivePresetId(found.id);
      setPresetNameInput(found.name);
      setSavedNotice(`已载入实盘预设「${found.name}」，调优后可直接保存覆盖或部署至槽位。`);
    }
    onConsumeFocusPreset?.();
  }, [focusPresetId, deploymentStore.presets, onConsumeFocusPreset]);

  const meta = getSymbolMeta(activeSymbol);
  const draftMode: StrategyMode = draft.strategyMode ?? 'MA_ICT_CONFLUENCE';
  const appliedMode: StrategyMode = appliedConfig.strategyMode ?? 'MA_ICT_CONFLUENCE';
  const activePlugin = getStrategyPlugin(draftMode);
  const appliedPlugin = getStrategyPlugin(appliedMode);

  const groupedSchema = useMemo(() => {
    const groups: Record<StrategyParamGroup, StrategyParamField[]> = {
      CORE: [],
      RISK: [],
      STRUCTURE: [],
      EXECUTION: [],
    };
    for (const field of activePlugin.paramSchema) {
      groups[field.group].push(field);
    }
    return groups;
  }, [activePlugin]);

  const backtest = useMemo(() => {
    return runMaTrendBacktest(
      candles,
      appliedConfig,
      TIMEFRAME_BARS_PER_YEAR[activeTimeframe]
    );
  }, [candles, appliedConfig, activeTimeframe]);

  const factors = useMemo(() => {
    return evaluateAlphaFactors(candles, forwardHorizon);
  }, [candles, forwardHorizon]);

  const selectedFactor =
    factors.find((f) => f.id === selectedFactorId) ?? factors[0];

  const handleSelectStrategyMode = (mode: StrategyMode) => {
    const plugin = getStrategyPlugin(mode);
    const nextCfg = getDefaultConfigForMode(mode);
    setDraft(nextCfg);
    setAppliedConfig(nextCfg);
    setActivePresetId(null);
    setValidationError(null);
    setSavedNotice(null);
    setDeployTarget(plugin.category === 'LONG_TERM' ? 'LONG_TERM' : 'SHORT_TERM');
  };

  const handleLoadPreset = (preset: StrategyPresetProfile) => {
    const nextCfg = sanitizeConfigForPlugin(preset.strategyMode, preset.config);
    setDraft(nextCfg);
    setAppliedConfig(nextCfg);
    setActivePresetId(preset.id);
    setPresetNameInput(preset.name);
    setValidationError(null);
    setSavedNotice(`已加载预设「${preset.name}」。`);
  };

  const handleRunBacktest = (e: React.FormEvent) => {
    e.preventDefault();
    const hasMaFields = activePlugin.paramSchema.some((f) => f.key === 'fastPeriod');
    if (hasMaFields && (draft.fastPeriod < 2 || draft.slowPeriod <= draft.fastPeriod)) {
      setValidationError('慢线周期必须严格大于快线周期，且快线周期至少为 2。');
      return;
    }
    if (draft.positionSizePct <= 0 || draft.positionSizePct > 100) {
      setValidationError('仓位比例必须在 1% 到 100% 之间。');
      return;
    }
    if (draft.initialCapital < 100) {
      setValidationError('初始回测资金不能低于 100 USDT。');
      return;
    }
    const sanitized = sanitizeConfigForPlugin(draftMode, draft);
    setValidationError(null);
    setDraft(sanitized);
    setAppliedConfig(sanitized);
    setSavedNotice(null);
  };

  const openSaveDeployDialog = () => {
    const plugin = getStrategyPlugin(draftMode);
    const existing = activePresetId
      ? deploymentStore.presets.find((p) => p.id === activePresetId)
      : null;
    setPresetNameInput(
      existing && !existing.builtIn
        ? existing.name
        : `${activeSymbol.split(/[/.]/)[0]} ${plugin.shortName} · ${activeTimeframe}`
    );
    setDeployTarget(plugin.category === 'LONG_TERM' ? 'LONG_TERM' : 'SHORT_TERM');
    setDeployPanelOpen(true);
  };

  const handleSaveAndDeployPreset = () => {
    const sanitized = sanitizeConfigForPlugin(draftMode, draft);
    const existing = activePresetId
      ? deploymentStore.presets.find((p) => p.id === activePresetId)
      : null;
    const reuseId = existing && !existing.builtIn && existing.name === presetNameInput.trim() ? existing.id : undefined;

    const { store: nextStore, preset } = upsertPresetAndBindSlot(deploymentStore, {
      id: reuseId,
      name: presetNameInput.trim() || `${activePlugin.shortName} 自定义`,
      strategyMode: draftMode,
      config: sanitized,
      bindSlot:
        deployTarget === 'SHORT_TERM' || deployTarget === 'LONG_TERM' ? deployTarget : 'NONE',
      bindSymbolOverride: deployTarget === 'SYMBOL_OVERRIDE' ? activeSymbol : null,
      lastBacktestSummary: {
        symbol: activeSymbol,
        timeframe: activeTimeframe,
        totalReturnPct: backtest.metrics.totalReturnPct,
        winRatePct: backtest.metrics.winRatePct,
        profitFactor: backtest.metrics.profitFactor,
        maxDrawdownPct: backtest.metrics.maxDrawdownPct,
        totalTrades: backtest.metrics.totalTrades,
      },
    });

    updateStore(nextStore);
    setAppliedConfig(sanitized);
    setActivePresetId(preset.id);
    onApplyStrategyConfig(sanitized);
    setDeployPanelOpen(false);

    const targetDesc =
      deployTarget === 'SHORT_TERM'
        ? '已部署至短线盯盘槽位 (1m–1h)'
        : deployTarget === 'LONG_TERM'
          ? '已部署至长线波段槽位 (4h–1w)'
          : deployTarget === 'SYMBOL_OVERRIDE'
            ? `已设为 ${activeSymbol} 专属盯盘策略`
            : '已保存至策略预设库';
    setSavedNotice(`预设「${preset.name}」${targetDesc}，实时雷达将自动采用该配置。`);
  };

  const fmtPrice = (p: number) =>
    p.toLocaleString('en-US', {
      minimumFractionDigits: meta.precision,
      maximumFractionDigits: meta.precision,
    });

  const renderField = (field: StrategyParamField) => {
    const val = draft[field.key];
    if (field.type === 'boolean') {
      const checked = Boolean(val);
      return (
        <div
          key={field.key}
          data-testid={`param-field-${field.key}`}
          className="flex items-start justify-between gap-3 py-2 border-b border-[var(--qd-border)]/70 last:border-b-0"
        >
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-[var(--qd-text)]">{field.label}</div>
            {field.helperText && (
              <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5 leading-snug">
                {field.helperText}
              </div>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            onClick={() =>
              setDraft((prev) => ({
                ...prev,
                [field.key]: !checked,
              }))
            }
            className={cn(
              'relative inline-flex h-5.5 w-10 shrink-0 rounded-full transition-colors cursor-pointer mt-0.5',
              checked ? 'bg-[var(--qd-accent)]' : 'bg-[var(--qd-border-strong)]'
            )}
          >
            <span
              className={cn(
                'pointer-events-none inline-block h-4.5 w-4.5 rounded-full bg-white shadow-xs transform transition-transform mt-0.5',
                checked ? 'translate-x-5' : 'translate-x-0.5'
              )}
            />
          </button>
        </div>
      );
    }

    if (field.type === 'select' && field.options) {
      return (
        <div key={field.key} data-testid={`param-field-${field.key}`} className="space-y-1">
          <label className="block text-[12px] font-medium text-[var(--qd-text-secondary)]">
            {field.label}
          </label>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-[10px] bg-[var(--qd-surface-alt)] border border-[var(--qd-border)]">
            {field.options.map((opt) => {
              const active = String(val ?? field.defaultValue) === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      [field.key]: opt.value,
                    }))
                  }
                  className={cn(
                    'h-7 rounded-[7px] text-[12px] font-medium transition-all cursor-pointer',
                    active
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    return (
      <div key={field.key} data-testid={`param-field-${field.key}`} className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`param-input-${field.key}`}
            className="text-[12px] font-medium text-[var(--qd-text-secondary)]"
          >
            {field.label}
          </label>
          {field.unit && (
            <span className="text-[11px] text-[var(--qd-text-muted)]">{field.unit}</span>
          )}
        </div>
        <input
          id={`param-input-${field.key}`}
          type="number"
          min={field.min}
          max={field.max}
          step={field.step ?? 1}
          value={Number(val ?? field.defaultValue)}
          onChange={(e) => {
            const parsed = parseFloat(e.target.value);
            setDraft((prev) => ({
              ...prev,
              [field.key]: Number.isFinite(parsed) ? parsed : Number(field.defaultValue),
            }));
          }}
          className="w-full h-9 px-3 rounded-xl bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-[13px] font-medium text-[var(--qd-text)] tabular-nums focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
        />
        {field.helperText && (
          <div className="text-[11px] text-[var(--qd-text-muted)] leading-snug">
            {field.helperText}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={
        subTab === 'paper-sandbox'
          ? 'w-full flex-1 flex flex-col min-h-0'
          : 'max-w-[1600px] mx-auto px-4 lg:px-6 py-5 space-y-5'
      }
    >
      {/* Top Bar: Segmented Sub-Nav + Symbol & Timeframe Controls */}
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-3 border-b border-[var(--qd-border)]',
          subTab === 'paper-sandbox' ? 'px-4 lg:px-6 py-2.5 bg-[var(--qd-surface)]' : 'pb-3'
        )}
      >
        {/* Apple Segmented Control */}
        <div className="inline-flex items-center p-1 rounded-[10px] bg-[var(--qd-surface-alt)] border border-[var(--qd-border)]">
          <button
            type="button"
            data-testid="strategy-subtab-backtest"
            onClick={() => setSubTab('ma-backtest')}
            className={cn(
              'px-3.5 h-8 rounded-[7px] text-[13px] font-medium flex items-center gap-1.5 transition-all cursor-pointer',
              subTab === 'ma-backtest'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            策略回测与槽位部署
          </button>
          {paperSandboxNode && (
            <button
              type="button"
              data-testid="strategy-subtab-paper"
              onClick={() => setSubTab('paper-sandbox')}
              className={cn(
                'px-3.5 h-8 rounded-[7px] text-[13px] font-medium flex items-center gap-1.5 transition-all cursor-pointer',
                subTab === 'paper-sandbox'
                  ? 'bg-[var(--qd-surface)] text-[var(--qd-accent-text)] shadow-xs'
                  : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
              )}
            >
              <Gamepad2 className="w-3.5 h-3.5" />
              模拟盘演练 (Paper)
            </button>
          )}
          <button
            type="button"
            data-testid="strategy-subtab-factor"
            onClick={() => setSubTab('factor-lab')}
            className={cn(
              'px-3.5 h-8 rounded-[7px] text-[13px] font-medium flex items-center gap-1.5 transition-all cursor-pointer',
              subTab === 'factor-lab'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            <FlaskConical className="w-3.5 h-3.5" />
            多因子研究 (IC / IR)
          </button>
        </div>

        {/* Symbol, Timeframe & History Depth (hidden in Paper Sandbox since Terminal has its own controls) */}
        {subTab !== 'paper-sandbox' && (
        <div className="flex flex-wrap items-center gap-2">
          {onOpenGlobalAgent && (
            <button
              type="button"
              data-testid="backtest-ai-diagnose-btn"
              onClick={() =>
                onOpenGlobalAgent(
                  `请针对 ${activeSymbol} ${activeTimeframe} 调用 benchmark_strategies 诊断我当前策略（${draft.strategyMode}）的胜率、盈亏比 PF 与最大回撤，给出针对性的参数优化或策略切换建议。`,
                  true
                )
              }
              className="h-9 px-3 rounded-xl bg-[var(--qd-accent-soft)] hover:opacity-90 border border-[var(--qd-accent)]/30 text-[12.5px] font-medium text-[var(--qd-accent-text)] inline-flex items-center gap-1.5 cursor-pointer transition-opacity whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI 诊断</span>
            </button>
          )}
          <select
            value={activeSymbol}
            onChange={(e) => onSelectSymbol(e.target.value as SymbolId)}
            className="h-9 px-3 rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border-strong)] text-[13px] font-medium text-[var(--qd-text)] focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
          >
            {catalogSymbols.map((s) => (
              <option key={s.symbol} value={s.symbol}>
                {s.symbol} · {s.name}
              </option>
            ))}
          </select>

          <div className="inline-flex items-center p-1 rounded-[10px] bg-[var(--qd-surface-alt)] border border-[var(--qd-border)]">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onSelectTimeframe(tf)}
                className={cn(
                  'px-2.5 h-7 rounded-[7px] text-[12px] font-medium tabular-nums transition-all cursor-pointer',
                  activeTimeframe === tf
                    ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                    : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                )}
              >
                {tf}
              </button>
            ))}
          </div>

          {onChangeBacktestKlineLimit && (
            <div className="inline-flex items-center p-1 rounded-[10px] bg-[var(--qd-surface-alt)] border border-[var(--qd-border)]">
              {[
                { label: '标准', limit: null },
                { label: '500根', limit: 500 },
                { label: '1000根', limit: 1000 },
                { label: '1500根', limit: 1500 },
              ].map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => onChangeBacktestKlineLimit(opt.limit)}
                  className={cn(
                    'px-2.5 h-7 rounded-[7px] text-[12px] font-medium tabular-nums transition-all cursor-pointer',
                    backtestKlineLimit === opt.limit
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <span className="text-[12px] text-[var(--qd-text-muted)] tabular-nums px-1">
            {candles.length} 根 K 线
          </span>
        </div>
        )}
      </div>

      {subTab === 'paper-sandbox' && paperSandboxNode && (
        <div className="flex-1 flex flex-col min-h-0">{paperSandboxNode}</div>
      )}

      {subTab === 'ma-backtest' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left Column: Strategy Plugin Picker + Dynamic Schema Form + Preset Library */}
          <div className="xl:col-span-4 space-y-4">
            {/* Saved Presets Strip */}
            <div className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-4 shadow-[var(--qd-shadow-card)] space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold text-[var(--qd-text)]">
                  已保存策略预设库
                </h3>
                <span className="text-[11px] text-[var(--qd-text-muted)] tabular-nums">
                  {deploymentStore.presets.length} 套
                </span>
              </div>
              <div className="space-y-1.5 max-h-[180px] overflow-y-auto pr-0.5">
                {deploymentStore.presets.map((preset) => {
                  const isShort = deploymentStore.shortTermSlotPresetId === preset.id;
                  const isLong = deploymentStore.longTermSlotPresetId === preset.id;
                  const overrideSyms = Object.entries(deploymentStore.symbolOverrides)
                    .filter(([, pid]) => pid === preset.id)
                    .map(([sym]) => sym);
                  const selected = activePresetId === preset.id;

                  return (
                    <div
                      key={preset.id}
                      onClick={() => handleLoadPreset(preset)}
                      className={cn(
                        'px-3 py-2 rounded-xl border transition-colors cursor-pointer flex items-center justify-between gap-2',
                        selected
                          ? 'bg-[var(--qd-accent-soft)] border-[var(--qd-accent)]/40'
                          : 'bg-[var(--qd-surface-alt)]/60 border-transparent hover:border-[var(--qd-border-strong)]'
                      )}
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[var(--qd-text)] truncate">
                          {preset.name}
                        </div>
                        <div className="text-[11px] text-[var(--qd-text-muted)] flex items-center gap-1.5 flex-wrap mt-0.5">
                          <span>{getStrategyPlugin(preset.strategyMode).shortName}</span>
                          {isShort && (
                            <span className="text-[var(--qd-accent-text)] font-medium">
                              · 短线槽位
                            </span>
                          )}
                          {isLong && (
                            <span className="text-[var(--qd-up)] font-medium">· 长线槽位</span>
                          )}
                          {overrideSyms.length > 0 && (
                            <span className="text-[var(--qd-warn)] font-medium">
                              · {overrideSyms.join(', ')}
                            </span>
                          )}
                        </div>
                      </div>
                      {!preset.builtIn && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateStore(deleteStrategyPreset(deploymentStore, preset.id));
                            if (activePresetId === preset.id) setActivePresetId(null);
                          }}
                          aria-label={`删除预设 ${preset.name}`}
                          className="h-7 w-7 rounded-lg flex items-center justify-center text-[var(--qd-text-muted)] hover:text-[var(--qd-down)] hover:bg-[var(--qd-down-soft)] transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Strategy Plugin & Dynamic Param Schema Form */}
            <form
              onSubmit={handleRunBacktest}
              className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-5 shadow-[var(--qd-shadow-card)] space-y-5"
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-[15px] font-semibold text-[var(--qd-text)] tracking-tight">
                    策略引擎与动态参数
                  </h2>
                  <span className="text-[11px] text-[var(--qd-text-muted)]">
                    仅展示生效项
                  </span>
                </div>

                {/* Plugin Selector */}
                <div className="grid grid-cols-1 gap-1.5">
                  {STRATEGY_PLUGIN_ORDER.map((mode) => {
                    const plugin = STRATEGY_PLUGINS[mode];
                    const active = draftMode === mode;
                    const categoryLabel =
                      plugin.category === 'SHORT_TERM'
                        ? '短线'
                        : plugin.category === 'LONG_TERM'
                          ? '长线'
                          : '混合';
                    return (
                      <button
                        key={mode}
                        type="button"
                        data-testid={`strategy-mode-btn-${mode}`}
                        onClick={() => handleSelectStrategyMode(mode)}
                        className={cn(
                          'w-full text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer',
                          active
                            ? 'bg-[var(--qd-accent-soft)] border-[var(--qd-accent)]/45 shadow-xs'
                            : 'bg-[var(--qd-surface-alt)]/50 border-transparent hover:border-[var(--qd-border-strong)]'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-semibold text-[var(--qd-text)]">
                            {plugin.name}
                          </span>
                          <span className="text-[11px] text-[var(--qd-text-muted)] tabular-nums shrink-0">
                            {categoryLabel} · {plugin.recommendedTimeframes.join('/')}
                          </span>
                        </div>
                        {active && (
                          <p className="text-[11px] text-[var(--qd-text-secondary)] mt-1 leading-relaxed">
                            {plugin.description}
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="rounded-xl bg-[var(--qd-surface-alt)] px-3 py-2 text-[11px] text-[var(--qd-text-secondary)] leading-relaxed">
                  退出机制：{activePlugin.exitModelNote}
                </div>
              </div>

              {/* Dynamically Rendered Schema Groups */}
              <div className="space-y-4">
                {PARAM_GROUP_ORDER.map((groupKey) => {
                  const fields = groupedSchema[groupKey];
                  if (fields.length === 0) return null;
                  const numericOrSelect = fields.filter((f) => f.type !== 'boolean');
                  const toggles = fields.filter((f) => f.type === 'boolean');
                  return (
                    <div key={groupKey} className="space-y-2.5 pt-2 border-t border-[var(--qd-border)]">
                      <div className="text-[12px] font-semibold text-[var(--qd-text-secondary)]">
                        {STRATEGY_PARAM_GROUP_LABELS[groupKey]}
                      </div>
                      {numericOrSelect.length > 0 && (
                        <div className="grid grid-cols-2 gap-3">
                          {numericOrSelect.map((f) => renderField(f))}
                        </div>
                      )}
                      {toggles.length > 0 && (
                        <div className="space-y-0.5 pt-1">{toggles.map((f) => renderField(f))}</div>
                      )}
                    </div>
                  );
                })}
              </div>

              {validationError && (
                <div className="rounded-xl bg-[var(--qd-down-soft)] px-3 py-2 text-[12px] text-[var(--qd-down)]">
                  {validationError}
                </div>
              )}

              {savedNotice && (
                <div
                  data-testid="backtest-deploy-notice"
                  className="rounded-xl bg-[var(--qd-up-soft)] px-3 py-2 text-[12px] text-[var(--qd-up)] flex items-center gap-1.5"
                >
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>{savedNotice}</span>
                </div>
              )}

              {/* Primary & Secondary Actions */}
              <div className="space-y-2 pt-1">
                <button
                  type="submit"
                  data-testid="run-backtest-btn"
                  className="w-full h-10 rounded-xl bg-[var(--qd-accent)] hover:opacity-95 text-white text-[13px] font-semibold inline-flex items-center justify-center gap-2 transition-opacity cursor-pointer shadow-xs"
                >
                  <Play className="w-3.5 h-3.5" />
                  执行因果回测
                </button>
                <button
                  type="button"
                  data-testid="save-deploy-preset-btn"
                  onClick={openSaveDeployDialog}
                  className="w-full h-10 rounded-xl border border-[var(--qd-border-strong)] bg-[var(--qd-surface)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text)] text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <BookmarkPlus className="w-4 h-4 text-[var(--qd-accent-text)]" />
                  保存预设并部署至盯盘
                </button>
              </div>

              {/* Inline Save & Deploy Popover Card */}
              {deployPanelOpen && (
                <div
                  data-testid="deploy-preset-panel"
                  className="rounded-2xl bg-[var(--qd-surface-alt)] border border-[var(--qd-accent)]/35 p-4 space-y-3"
                >
                  <div className="text-[13px] font-semibold text-[var(--qd-text)]">
                    保存预设并绑定盯盘槽位
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="preset-name-input"
                      className="text-[12px] text-[var(--qd-text-secondary)]"
                    >
                      预设名称
                    </label>
                    <input
                      id="preset-name-input"
                      data-testid="preset-name-input"
                      type="text"
                      value={presetNameInput}
                      onChange={(e) => setPresetNameInput(e.target.value)}
                      placeholder="例如：BTC 15m 稳健狙击"
                      className="w-full h-9 px-3 rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border-strong)] text-[13px] text-[var(--qd-text)] focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[12px] text-[var(--qd-text-secondary)]">部署目标槽位</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {[
                        { id: 'SHORT_TERM' as const, label: '短线槽位 (1m–1h)' },
                        { id: 'LONG_TERM' as const, label: '长线槽位 (4h–1w)' },
                        { id: 'SYMBOL_OVERRIDE' as const, label: `${activeSymbol} 专属` },
                        { id: 'LIBRARY_ONLY' as const, label: '仅存预设库' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`deploy-target-${opt.id}`}
                          onClick={() => setDeployTarget(opt.id)}
                          className={cn(
                            'h-8 px-2.5 rounded-lg text-[12px] font-medium border transition-colors cursor-pointer truncate',
                            deployTarget === opt.id
                              ? 'bg-[var(--qd-accent)] text-white border-transparent'
                              : 'bg-[var(--qd-surface)] text-[var(--qd-text-secondary)] border-[var(--qd-border)] hover:bg-[var(--qd-surface-hover)]'
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setDeployPanelOpen(false)}
                      className="h-8 px-3 rounded-lg text-[12px] text-[var(--qd-text-secondary)] hover:bg-[var(--qd-surface-hover)] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      data-testid="confirm-deploy-preset-btn"
                      onClick={handleSaveAndDeployPreset}
                      className="h-8 px-3.5 rounded-lg bg-[var(--qd-accent)] text-white text-[12px] font-semibold hover:opacity-95 cursor-pointer"
                    >
                      确认部署
                    </button>
                  </div>
                </div>
              )}
            </form>
          </div>

          {/* Right Column: KPI Strip + Charts + Trade Log */}
          <div className="xl:col-span-8 space-y-4">
            {/* Clean 4-Card KPI Strip */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {[
                {
                  label: '策略累计收益',
                  value: `${backtest.metrics.totalReturnPct >= 0 ? '+' : ''}${backtest.metrics.totalReturnPct.toFixed(2)}%`,
                  sub: `买入持有 ${backtest.metrics.buyAndHoldReturnPct >= 0 ? '+' : ''}${backtest.metrics.buyAndHoldReturnPct.toFixed(2)}%`,
                  tone: backtest.metrics.totalReturnPct >= 0 ? 'up' : 'down',
                },
                {
                  label: '最大回撤',
                  value: `-${backtest.metrics.maxDrawdownPct.toFixed(2)}%`,
                  sub: `夏普比率 ${backtest.metrics.sharpeRatio.toFixed(2)}`,
                  tone: 'down',
                },
                {
                  label: '真实仓位胜率',
                  value: `${backtest.metrics.winRatePct.toFixed(1)}%`,
                  sub: `${backtest.metrics.winningTrades} 胜 / ${backtest.metrics.losingTrades} 负 · 共 ${backtest.metrics.totalTrades} 笔`,
                  tone: backtest.metrics.winRatePct >= 50 ? 'up' : 'neutral',
                },
                {
                  label: '盈亏比 (PF)',
                  value:
                    backtest.metrics.profitFactor >= 99
                      ? '∞'
                      : backtest.metrics.profitFactor.toFixed(2),
                  sub: `期末权益 $${backtest.metrics.finalEquity.toLocaleString('en-US', { maximumFractionDigits: 0 })}`,
                  tone: backtest.metrics.profitFactor >= 1.2 ? 'up' : 'neutral',
                },
              ].map((kpi) => (
                <div
                  key={kpi.label}
                  className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-4 shadow-[var(--qd-shadow-card)]"
                >
                  <div className="text-[12px] text-[var(--qd-text-muted)]">{kpi.label}</div>
                  <div
                    className={cn(
                      'text-[22px] font-bold tracking-tight tabular-nums mt-1',
                      kpi.tone === 'up'
                        ? 'text-[var(--qd-up)]'
                        : kpi.tone === 'down'
                          ? 'text-[var(--qd-down)]'
                          : 'text-[var(--qd-text)]'
                    )}
                  >
                    {kpi.value}
                  </div>
                  <div className="text-[11px] text-[var(--qd-text-muted)] tabular-nums mt-1 truncate">
                    {kpi.sub}
                  </div>
                </div>
              ))}
            </div>

            {/* Long / Short Attribution Strip (when trades exist) */}
            {(backtest.metrics.longStats || backtest.metrics.shortStats) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {backtest.metrics.longStats && (
                  <div className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] px-4 py-3 flex items-center justify-between text-[12px]">
                    <div>
                      <span className="font-semibold text-[var(--qd-up)]">多头表现</span>
                      <span className="text-[var(--qd-text-muted)] ml-2 tabular-nums">
                        {backtest.metrics.longStats.trades} 笔 · 胜率{' '}
                        {backtest.metrics.longStats.winRatePct.toFixed(1)}%
                      </span>
                    </div>
                    <span
                      className={cn(
                        'font-semibold tabular-nums',
                        backtest.metrics.longStats.netPnlUsdt >= 0
                          ? 'text-[var(--qd-up)]'
                          : 'text-[var(--qd-down)]'
                      )}
                    >
                      {backtest.metrics.longStats.netPnlUsdt >= 0 ? '+' : ''}$
                      {backtest.metrics.longStats.netPnlUsdt.toFixed(0)}
                    </span>
                  </div>
                )}
                {backtest.metrics.shortStats && (
                  <div className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] px-4 py-3 flex items-center justify-between text-[12px]">
                    <div>
                      <span className="font-semibold text-[var(--qd-down)]">空头表现</span>
                      <span className="text-[var(--qd-text-muted)] ml-2 tabular-nums">
                        {backtest.metrics.shortStats.trades} 笔 · 胜率{' '}
                        {backtest.metrics.shortStats.winRatePct.toFixed(1)}%
                      </span>
                    </div>
                    <span
                      className={cn(
                        'font-semibold tabular-nums',
                        backtest.metrics.shortStats.netPnlUsdt >= 0
                          ? 'text-[var(--qd-up)]'
                          : 'text-[var(--qd-down)]'
                      )}
                    >
                      {backtest.metrics.shortStats.netPnlUsdt >= 0 ? '+' : ''}$
                      {backtest.metrics.shortStats.netPnlUsdt.toFixed(0)}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Backtest Signal K-Line Chart */}
            <div className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] overflow-hidden shadow-[var(--qd-shadow-card)]">
              <div className="px-4 py-3 border-b border-[var(--qd-border)] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--qd-text)]">
                  <span>{activeSymbol}</span>
                  <span className="text-[var(--qd-text-muted)] font-normal">
                    · {appliedPlugin.name} ({activeTimeframe})
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowBacktestIct((v) => !v)}
                    className={cn(
                      'h-7 px-2.5 rounded-lg text-[12px] font-medium transition-colors cursor-pointer',
                      showBacktestIct
                        ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                        : 'text-[var(--qd-text-muted)] hover:bg-[var(--qd-surface-hover)]'
                    )}
                  >
                    ICT 结构
                  </button>
                  <button
                    type="button"
                    onClick={() => setBacktestBrushMode((v) => !v)}
                    className={cn(
                      'h-7 px-2.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer',
                      backtestBrushMode
                        ? 'bg-[var(--qd-accent)] text-white'
                        : 'text-[var(--qd-text-muted)] hover:bg-[var(--qd-surface-hover)]'
                    )}
                  >
                    <Brush className="w-3 h-3" />
                    框选复盘
                  </button>
                  <button
                    type="button"
                    onClick={() => setBacktestAiOpen((v) => !v)}
                    className={cn(
                      'h-7 px-2.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer',
                      backtestAiOpen
                        ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                        : 'text-[var(--qd-text-muted)] hover:bg-[var(--qd-surface-hover)]'
                    )}
                  >
                    <Sparkles className="w-3 h-3" />
                    AI 拆解
                  </button>
                </div>
              </div>
              <div className="relative">
                <TradingViewChart
                  candles={candles}
                  fastMa={backtest.fastMa}
                  slowMa={backtest.slowMa}
                  fastPeriod={appliedConfig.fastPeriod}
                  slowPeriod={appliedConfig.slowPeriod}
                  maType={appliedConfig.maType}
                  markers={backtest.markers}
                  ictAnalysis={backtest.ictAnalysis}
                  showMaLines={appliedMode !== 'ICT_PRICE_ACTION'}
                  showMarkers={true}
                  showIctLayer={showBacktestIct}
                  aiPinnedLevel={pinnedPriceLevel}
                  brushMode={backtestBrushMode}
                  selectedRegion={backtestRegion}
                  inspectedCandleTime={inspectedCandleTime}
                  onInspectCandle={(t) => setInspectedCandleTime(t)}
                  onClearInspectedCandle={() => setInspectedCandleTime(null)}
                  onSelectRegion={(r) => setBacktestRegion(r)}
                  onExitBrushMode={() => setBacktestBrushMode(false)}
                  precision={meta.precision}
                  height={380}
                />
                {backtestAiOpen && (
                  <ChartAiCopilotPlugin
                    open={backtestAiOpen}
                    onClose={() => setBacktestAiOpen(false)}
                    symbol={activeSymbol}
                    symbolName={meta.name}
                    timeframe={activeTimeframe}
                    precision={meta.precision}
                    currency={meta.currency}
                    candles={candles}
                    strategyConfig={appliedConfig}
                    ictAnalysis={backtest.ictAnalysis}
                    selectedRegion={backtestRegion}
                    inspectedCandleTime={inspectedCandleTime}
                    brushMode={backtestBrushMode}
                    pinnedPriceLevel={pinnedPriceLevel}
                    modelPreset={backtestModelPreset}
                    onChangeModelPreset={setBacktestModelPreset}
                    onToggleBrushMode={() => setBacktestBrushMode((v) => !v)}
                    onClearSelectedRegion={() => setBacktestRegion(null)}
                    onClearInspectedCandle={() => setInspectedCandleTime(null)}
                    onPinPriceLevel={(lvl) => setPinnedPriceLevel(lvl)}
                  />
                )}
              </div>
            </div>

            {/* Equity Curve */}
            <div className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-4 shadow-[var(--qd-shadow-card)] space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold text-[var(--qd-text)]">
                  净值曲线与买入持有基准
                </h3>
                <span className="text-[11px] text-[var(--qd-text-muted)] tabular-nums">
                  累计手续费 ${backtest.metrics.totalCommissionUsdt.toFixed(2)}
                </span>
              </div>
              <EquityCurveChart points={backtest.equityCurve} height={210} />
            </div>

            {/* Trade Ledger */}
            <div className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] overflow-hidden shadow-[var(--qd-shadow-card)]">
              <div className="px-4 py-3 border-b border-[var(--qd-border)] flex items-center justify-between">
                <h3 className="text-[13px] font-semibold text-[var(--qd-text)]">
                  历史成交明细（最近 25 腿）
                </h3>
                <span className="text-[11px] text-[var(--qd-text-muted)] tabular-nums">
                  共 {backtest.trades.length} 条成交腿 · 平均持仓 {backtest.metrics.avgHoldBars.toFixed(1)} 根 K 线
                </span>
              </div>
              {backtest.trades.length === 0 ? (
                <div className="px-4 py-8 text-center text-[13px] text-[var(--qd-text-muted)]">
                  当前参数区间内未触发符合风控条件的交易，可切换更大历史样本或放宽过滤条件。
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[12px]">
                    <thead>
                      <tr className="text-left text-[var(--qd-text-muted)] border-b border-[var(--qd-border)] bg-[var(--qd-surface-alt)]/60">
                        <th className="py-2.5 px-3 font-medium">方向</th>
                        <th className="py-2.5 px-3 font-medium">开仓价</th>
                        <th className="py-2.5 px-3 font-medium">平仓价</th>
                        <th className="py-2.5 px-3 font-medium">平仓原因</th>
                        <th className="py-2.5 px-3 font-medium text-right">盈亏 (USDT)</th>
                        <th className="py-2.5 px-3 font-medium text-right">收益率</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--qd-border)]/70">
                      {backtest.trades
                        .slice(-25)
                        .reverse()
                        .map((t) => (
                          <tr key={t.id} className="hover:bg-[var(--qd-surface-hover)]/50">
                            <td className="py-2 px-3">
                              <span
                                className={cn(
                                  'font-semibold',
                                  t.side === 'LONG' ? 'text-[var(--qd-up)]' : 'text-[var(--qd-down)]'
                                )}
                              >
                                {t.side === 'LONG' ? '做多' : '做空'}
                              </span>
                            </td>
                            <td className="py-2 px-3 tabular-nums text-[var(--qd-text)]">
                              {fmtPrice(t.entryPrice)}
                            </td>
                            <td className="py-2 px-3 tabular-nums text-[var(--qd-text)]">
                              {fmtPrice(t.exitPrice)}
                            </td>
                            <td className="py-2 px-3 text-[var(--qd-text-secondary)]">
                              {t.exitReason}
                            </td>
                            <td
                              className={cn(
                                'py-2 px-3 text-right font-semibold tabular-nums',
                                t.pnlUsdt >= 0 ? 'text-[var(--qd-up)]' : 'text-[var(--qd-down)]'
                              )}
                            >
                              {t.pnlUsdt >= 0 ? '+' : ''}${t.pnlUsdt.toFixed(2)}
                            </td>
                            <td
                              className={cn(
                                'py-2 px-3 text-right tabular-nums',
                                t.pnlPct >= 0 ? 'text-[var(--qd-up)]' : 'text-[var(--qd-down)]'
                              )}
                            >
                              {t.pnlPct >= 0 ? '+' : ''}
                              {t.pnlPct.toFixed(2)}%
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'factor-lab' && (
        /* Factor Lab Sub-Tab */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-4 shadow-[var(--qd-shadow-card)]">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--qd-text)]">
                单标的截面与时序 Alpha 因子检验
              </h2>
              <p className="text-[12px] text-[var(--qd-text-muted)] mt-0.5">
                基于 {activeSymbol} ({activeTimeframe}) 计算信息系数 IC、RankIC 与 ICIR
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-[var(--qd-text-secondary)]">前瞻窗口</span>
              <div className="inline-flex items-center p-1 rounded-[10px] bg-[var(--qd-surface-alt)] border border-[var(--qd-border)]">
                {[3, 5, 10, 20].map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => setForwardHorizon(h)}
                    className={cn(
                      'px-2.5 h-7 rounded-[7px] text-[12px] font-medium tabular-nums cursor-pointer',
                      forwardHorizon === h
                        ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                        : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                    )}
                  >
                    {h} 根
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {factors.map((f) => {
              const active = selectedFactor?.id === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSelectedFactorId(f.id)}
                  className={cn(
                    'text-left rounded-2xl p-4 border transition-all cursor-pointer shadow-[var(--qd-shadow-card)]',
                    active
                      ? 'bg-[var(--qd-accent-soft)] border-[var(--qd-accent)]/45'
                      : 'bg-[var(--qd-surface)] border-[var(--qd-border)] hover:border-[var(--qd-border-strong)]'
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-semibold text-[var(--qd-text)]">{f.name}</span>
                    <span className="text-[11px] text-[var(--qd-text-muted)]">{f.category}</span>
                  </div>
                  <div className="mt-2.5 grid grid-cols-3 gap-2 tabular-nums">
                    <div>
                      <div className="text-[11px] text-[var(--qd-text-muted)]">IC</div>
                      <div className="text-[14px] font-semibold text-[var(--qd-text)]">
                        {f.ic.toFixed(3)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--qd-text-muted)]">ICIR</div>
                      <div className="text-[14px] font-semibold text-[var(--qd-text)]">
                        {f.icir.toFixed(2)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--qd-text-muted)]">Z-Score</div>
                      <div className="text-[14px] font-semibold text-[var(--qd-accent-text)]">
                        {f.currentZScore.toFixed(2)}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {selectedFactor && (
            <div className="rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-5 shadow-[var(--qd-shadow-card)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[14px] font-semibold text-[var(--qd-text)]">
                  {selectedFactor.name} · 当前偏向：{selectedFactor.signalBias}
                </div>
                <span className="text-[12px] text-[var(--qd-text-muted)] tabular-nums">
                  多空收益差 {selectedFactor.longShortSpreadPct >= 0 ? '+' : ''}
                  {selectedFactor.longShortSpreadPct.toFixed(2)}%
                </span>
              </div>
              <p className="text-[13px] text-[var(--qd-text-secondary)]">
                {selectedFactor.description}
              </p>
              <div className="text-[12px] font-mono text-[var(--qd-text-muted)] bg-[var(--qd-surface-alt)] rounded-xl px-3 py-2">
                {selectedFactor.formula}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
