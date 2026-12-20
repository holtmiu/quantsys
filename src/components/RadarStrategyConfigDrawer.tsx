import { useEffect, useState } from 'react';
import {
  Check,
  Download,
  FlaskConical,
  Layers,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  bindPresetToSlot,
  createDefaultDeploymentStore,
  exportDeploymentStoreJson,
  importDeploymentStoreJson,
  resolveDeployedStrategyForScan,
  setSymbolOverridePreset,
  updateGlobalOverlays,
  type StrategyDeploymentStore,
} from '../quant/strategies/deploymentStore';
import { getStrategyPlugin } from '../quant/strategies/registry';
import type { GlobalOverlayConfig, SymbolId, Timeframe } from '../quant/types';
import { cn } from '../lib/utils';

interface RadarStrategyConfigDrawerProps {
  open: boolean;
  onClose: () => void;
  activeSymbol: SymbolId;
  scanTimeframe: Timeframe;
  deploymentStore: StrategyDeploymentStore;
  onChangeDeploymentStore: (next: StrategyDeploymentStore) => void;
  onOpenBacktestLab: (presetId?: string) => void;
}

interface OverlayToggleItem {
  key: Exclude<keyof GlobalOverlayConfig, 'riskBudgetPct' | 'longTermRiskBudgetPct'>;
  title: string;
  description: string;
}

const OVERLAY_TOGGLES: OverlayToggleItem[] = [
  {
    key: 'enableVpvrSteppingAnchor',
    title: 'VPVR 4K 锚点动态上移',
    description: '连续 4 根 K 线站稳 POC 与 EMA200 时，将买点上移至筹码峰支撑避免踏空。',
  },
  {
    key: 'enableOrderbookImbalance',
    title: '±1% 订单簿深度失衡检测',
    description: '经 3 次 EMA 平滑过滤瞬时撤单噪声，识别上方卖压极薄或下方托单薄弱。',
  },
  {
    key: 'enableSessionAndCmeOverlay',
    title: '周末真空期 & CME 缺口磁吸',
    description: '区分美股 ETF 活跃时段与周末低流动性，追踪周五 21:00 UTC 基准价磁吸。',
  },
  {
    key: 'enableSentimentAndMacroLock',
    title: '新闻 Priced-in & 宏观静默锁',
    description: '整合多源财经情绪与 CPI/FOMC 静默窗口，阻止追高已充分定价的利好。',
  },
];

const RISK_BUDGET_PRESETS = [0.25, 0.5, 1.0, 1.5];

export function RadarStrategyConfigDrawer({
  open,
  onClose,
  activeSymbol,
  scanTimeframe,
  deploymentStore,
  onChangeDeploymentStore,
  onOpenBacktestLab,
}: RadarStrategyConfigDrawerProps) {
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const symKey = activeSymbol.trim().toUpperCase();
  const activeResolved = resolveDeployedStrategyForScan(deploymentStore, activeSymbol, scanTimeframe);
  const currentOverrideId = deploymentStore.symbolOverrides[symKey] ?? '';
  const overrideEntries = Object.entries(deploymentStore.symbolOverrides);

  const handleExport = () => {
    const json = exportDeploymentStoreJson(deploymentStore);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(json)
        .then(() => {
          setStatusMsg({ kind: 'ok', text: '策略配置 JSON 已复制到剪贴板。' });
        })
        .catch(() => {
          setImportText(json);
          setImportOpen(true);
          setStatusMsg({ kind: 'ok', text: '已在下方展示策略配置 JSON，可手动复制保存。' });
        });
    } else {
      setImportText(json);
      setImportOpen(true);
    }
  };

  const handleImport = () => {
    const res = importDeploymentStoreJson(importText);
    if (!res.ok) {
      setStatusMsg({ kind: 'err', text: res.error });
      return;
    }
    onChangeDeploymentStore(res.store);
    setImportOpen(false);
    setImportText('');
    setStatusMsg({ kind: 'ok', text: `已导入 ${res.store.presets.length} 套策略预设与槽位配置。` });
  };

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-[65] flex justify-end"
          data-testid="radar-strategy-config-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="盯盘策略装配与全局风控开关"
        >
          {/* Scrim Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/25 dark:bg-black/50"
          />

          {/* Slide-over Drawer Panel */}
          <motion.aside
            initial={{ x: 420, opacity: 0.9 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 420, opacity: 0.9 }}
            transition={{ type: 'spring', stiffness: 380, damping: 36 }}
            className="relative z-10 w-full max-w-[420px] h-full bg-[var(--qd-surface)] border-l border-[var(--qd-border)] shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-[var(--qd-border)] flex items-center justify-between bg-[var(--qd-surface)]">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="h-8 w-8 rounded-xl bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] flex items-center justify-center shrink-0">
                  <SlidersHorizontal className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold text-[var(--qd-text)] tracking-tight">
                    策略装配与风控叠加层
                  </h2>
                  <p className="text-[12px] text-[var(--qd-text-muted)] truncate">
                    回测参数自动同步至实时盯盘雷达与预填下单
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭策略装配抽屉"
                className="h-8 w-8 rounded-lg flex items-center justify-center text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {/* Active Resolution Banner */}
              <div className="rounded-2xl bg-[var(--qd-surface-alt)] border border-[var(--qd-border)] p-4">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--qd-text-muted)]">
                  <span>当前图表生效配置</span>
                  <span className="font-medium text-[var(--qd-accent-text)]">
                    {activeResolved.slotLabel}
                  </span>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <div className="text-[14px] font-semibold text-[var(--qd-text)] truncate">
                    {activeResolved.preset.name}
                  </div>
                  <span className="text-[12px] text-[var(--qd-text-secondary)] tabular-nums shrink-0">
                    {activeSymbol} · {scanTimeframe}
                  </span>
                </div>
                <div className="mt-1.5 text-[12px] text-[var(--qd-text-muted)] flex items-center justify-between gap-2">
                  <span>{getStrategyPlugin(activeResolved.preset.strategyMode).name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenBacktestLab(activeResolved.preset.id);
                    }}
                    className="text-[12px] font-medium text-[var(--qd-accent-text)] hover:underline cursor-pointer shrink-0"
                  >
                    回测精调 →
                  </button>
                </div>
              </div>

              {/* Slot Bindings */}
              <section className="space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--qd-text-secondary)]">
                    <Layers className="w-3.5 h-3.5 text-[var(--qd-accent-text)]" />
                    周期盯盘槽位绑定
                  </div>
                  <button
                    type="button"
                    data-testid="reset-recommended-deployment-btn"
                    onClick={() => {
                      const def = createDefaultDeploymentStore();
                      const nextShort = deploymentStore.presets.some(
                        (p) => p.id === def.shortTermSlotPresetId
                      )
                        ? def.shortTermSlotPresetId
                        : deploymentStore.presets[0]?.id ?? def.shortTermSlotPresetId;
                      const nextLong = deploymentStore.presets.some(
                        (p) => p.id === def.longTermSlotPresetId
                      )
                        ? def.longTermSlotPresetId
                        : deploymentStore.presets[0]?.id ?? def.longTermSlotPresetId;
                      onChangeDeploymentStore({
                        ...deploymentStore,
                        shortTermSlotPresetId: nextShort,
                        longTermSlotPresetId: nextLong,
                        globalOverlays: {
                          ...deploymentStore.globalOverlays,
                          riskBudgetPct: 0.5,
                          longTermRiskBudgetPct: 1.0,
                        },
                      });
                      setStatusMsg({
                        kind: 'ok',
                        text: '已恢复推荐装配：短线 ICT 狙击 (0.5%) · 长线吊灯趋势 (1.0%)。',
                      });
                    }}
                    className="text-[11px] font-medium text-[var(--qd-accent-text)] hover:underline cursor-pointer"
                  >
                    恢复推荐装配
                  </button>
                </div>

                {/* Short-Term Slot */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="short-term-slot-select"
                      className="text-[13px] font-medium text-[var(--qd-text)]"
                    >
                      短线盯盘槽位
                    </label>
                    <span className="text-[11px] text-[var(--qd-text-muted)] tabular-nums">
                      适用 1m / 5m / 15m / 1h
                    </span>
                  </div>
                  <select
                    id="short-term-slot-select"
                    data-testid="short-term-slot-select"
                    value={deploymentStore.shortTermSlotPresetId}
                    onChange={(e) =>
                      onChangeDeploymentStore(
                        bindPresetToSlot(deploymentStore, 'SHORT_TERM', e.target.value)
                      )
                    }
                    className="w-full h-10 px-3 rounded-xl bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-[13px] text-[var(--qd-text)] focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
                  >
                    {deploymentStore.presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({getStrategyPlugin(p.strategyMode).shortName})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Long-Term Slot */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="long-term-slot-select"
                      className="text-[13px] font-medium text-[var(--qd-text)]"
                    >
                      长线波段槽位
                    </label>
                    <span className="text-[11px] text-[var(--qd-text-muted)] tabular-nums">
                      适用 4h / 1d / 1w
                    </span>
                  </div>
                  <select
                    id="long-term-slot-select"
                    data-testid="long-term-slot-select"
                    value={deploymentStore.longTermSlotPresetId}
                    onChange={(e) =>
                      onChangeDeploymentStore(
                        bindPresetToSlot(deploymentStore, 'LONG_TERM', e.target.value)
                      )
                    }
                    className="w-full h-10 px-3 rounded-xl bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-[13px] text-[var(--qd-text)] focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
                  >
                    {deploymentStore.presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({getStrategyPlugin(p.strategyMode).shortName})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Active Symbol Override */}
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="symbol-override-select"
                      className="text-[13px] font-medium text-[var(--qd-text)]"
                    >
                      {activeSymbol} 专属覆盖
                    </label>
                    <span className="text-[11px] text-[var(--qd-text-muted)]">可选 · 优先级最高</span>
                  </div>
                  <select
                    id="symbol-override-select"
                    data-testid="symbol-override-select"
                    value={currentOverrideId}
                    onChange={(e) =>
                      onChangeDeploymentStore(
                        setSymbolOverridePreset(
                          deploymentStore,
                          activeSymbol,
                          e.target.value || null
                        )
                      )
                    }
                    className="w-full h-10 px-3 rounded-xl bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-[13px] text-[var(--qd-text)] focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
                  >
                    <option value="">自动继承周期槽位（默认）</option>
                    {deploymentStore.presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        专属：{p.name}
                      </option>
                    ))}
                  </select>
                </div>

                {overrideEntries.length > 0 && (
                  <div className="pt-1 flex flex-wrap gap-1.5">
                    {overrideEntries.map(([sym, pid]) => {
                      const preset = deploymentStore.presets.find((p) => p.id === pid);
                      return (
                        <span
                          key={sym}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--qd-surface-alt)] text-[11px] text-[var(--qd-text-secondary)]"
                        >
                          <span className="font-medium text-[var(--qd-text)]">{sym}</span>
                          <span className="truncate max-w-[120px]">{preset?.name ?? pid}</span>
                          <button
                            type="button"
                            onClick={() =>
                              onChangeDeploymentStore(
                                setSymbolOverridePreset(deploymentStore, sym, null)
                              )
                            }
                            aria-label={`移除 ${sym} 专属覆盖`}
                            className="text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
              </section>

              <div className="border-t border-[var(--qd-border)]" />

              {/* Global Risk Budget & Overlays */}
              <section className="space-y-4">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--qd-text-secondary)]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--qd-up)]" />
                  实盘以损定仓与微观结构叠加层
                </div>

                {/* Per-Slot Risk Budget % (Short-Term 0.5% vs Long-Term 1.0%) */}
                <div className="rounded-2xl bg-[var(--qd-surface-alt)] border border-[var(--qd-border)] p-3.5 space-y-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-[13px] font-medium text-[var(--qd-text)]">
                          短线单笔风险预算 (1m–1h)
                        </div>
                        <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                          日内狙击推荐 0.5% 权益，按止损距离自动反算下单数量
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <input
                          type="number"
                          data-testid="global-risk-budget-input"
                          min={0.1}
                          max={5}
                          step={0.05}
                          value={deploymentStore.globalOverlays.riskBudgetPct}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            if (Number.isFinite(v)) {
                              onChangeDeploymentStore(
                                updateGlobalOverlays(deploymentStore, { riskBudgetPct: v })
                              );
                            }
                          }}
                          className="w-16 h-8 px-2 rounded-lg bg-[var(--qd-surface)] border border-[var(--qd-border-strong)] text-right text-[13px] font-semibold text-[var(--qd-text)] tabular-nums focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
                        />
                        <span className="text-[12px] text-[var(--qd-text-muted)]">%</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {RISK_BUDGET_PRESETS.map((pct) => {
                        const active = Math.abs(deploymentStore.globalOverlays.riskBudgetPct - pct) < 0.01;
                        return (
                          <button
                            key={pct}
                            type="button"
                            onClick={() =>
                              onChangeDeploymentStore(
                                updateGlobalOverlays(deploymentStore, { riskBudgetPct: pct })
                              )
                            }
                            className={cn(
                              'flex-1 h-7 rounded-lg text-[12px] font-medium tabular-nums transition-colors cursor-pointer',
                              active
                                ? 'bg-[var(--qd-accent)] text-white shadow-xs'
                                : 'bg-[var(--qd-surface)] text-[var(--qd-text-secondary)] hover:bg-[var(--qd-surface-hover)] border border-[var(--qd-border)]'
                            )}
                          >
                            {pct}%
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="pt-2.5 border-t border-[var(--qd-border)]/70 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[12.5px] font-medium text-[var(--qd-text)]">
                        长线波段风险预算 (4h–1w)
                      </div>
                      <div className="text-[11px] text-[var(--qd-text-muted)]">
                        趋势吊灯槽位推荐 1.0% 权益
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <input
                        type="number"
                        data-testid="long-term-risk-budget-input"
                        min={0.1}
                        max={5}
                        step={0.1}
                        value={deploymentStore.globalOverlays.longTermRiskBudgetPct ?? 1.0}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          if (Number.isFinite(v)) {
                            onChangeDeploymentStore(
                              updateGlobalOverlays(deploymentStore, { longTermRiskBudgetPct: v })
                            );
                          }
                        }}
                        className="w-16 h-8 px-2 rounded-lg bg-[var(--qd-surface)] border border-[var(--qd-border-strong)] text-right text-[13px] font-semibold text-[var(--qd-text)] tabular-nums focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
                      />
                      <span className="text-[12px] text-[var(--qd-text-muted)]">%</span>
                    </div>
                  </div>
                </div>

                {/* 4 Overlay Switches */}
                <div className="space-y-2.5">
                  {OVERLAY_TOGGLES.map((item) => {
                    const checked = deploymentStore.globalOverlays[item.key];
                    return (
                      <div
                        key={item.key}
                        className="flex items-start justify-between gap-3 py-2 border-b border-[var(--qd-border)]/70 last:border-b-0"
                      >
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--qd-text)]">
                            {item.title}
                          </div>
                          <p className="text-[11px] text-[var(--qd-text-muted)] leading-relaxed mt-0.5">
                            {item.description}
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={checked}
                          data-testid={`overlay-toggle-${item.key}`}
                          onClick={() =>
                            onChangeDeploymentStore(
                              updateGlobalOverlays(deploymentStore, { [item.key]: !checked })
                            )
                          }
                          className={cn(
                            'relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer mt-0.5',
                            checked ? 'bg-[var(--qd-accent)]' : 'bg-[var(--qd-border-strong)]'
                          )}
                        >
                          <span
                            className={cn(
                              'pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-sm transform transition-transform mt-0.5',
                              checked ? 'translate-x-5.5' : 'translate-x-0.5'
                            )}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* JSON Export / Import */}
              <section className="space-y-2.5 pt-1">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExport}
                    className="flex-1 h-9 px-3 rounded-xl border border-[var(--qd-border-strong)] bg-[var(--qd-surface)] hover:bg-[var(--qd-surface-hover)] text-[12px] font-medium text-[var(--qd-text)] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    导出 JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImportOpen((v) => !v);
                      setStatusMsg(null);
                    }}
                    className="flex-1 h-9 px-3 rounded-xl border border-[var(--qd-border-strong)] bg-[var(--qd-surface)] hover:bg-[var(--qd-surface-hover)] text-[12px] font-medium text-[var(--qd-text)] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    导入 JSON
                  </button>
                </div>

                {importOpen && (
                  <div className="space-y-2 rounded-xl bg-[var(--qd-surface-alt)] border border-[var(--qd-border)] p-3">
                    <textarea
                      value={importText}
                      onChange={(e) => setImportText(e.target.value)}
                      rows={5}
                      placeholder="粘贴导出的策略配置 JSON..."
                      className="w-full rounded-lg bg-[var(--qd-surface)] border border-[var(--qd-border-strong)] p-2 text-[11px] font-mono text-[var(--qd-text)] focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setImportOpen(false)}
                        className="h-8 px-3 rounded-lg text-[12px] text-[var(--qd-text-secondary)] hover:bg-[var(--qd-surface-hover)] cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={handleImport}
                        className="h-8 px-3 rounded-lg bg-[var(--qd-accent)] text-white text-[12px] font-medium hover:opacity-95 cursor-pointer"
                      >
                        应用导入
                      </button>
                    </div>
                  </div>
                )}

                {statusMsg && (
                  <div
                    className={cn(
                      'rounded-xl px-3 py-2 text-[12px] flex items-center gap-1.5',
                      statusMsg.kind === 'ok'
                        ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                        : 'bg-[var(--qd-down-soft)] text-[var(--qd-down)]'
                    )}
                  >
                    {statusMsg.kind === 'ok' && <Check className="w-3.5 h-3.5 shrink-0" />}
                    <span>{statusMsg.text}</span>
                  </div>
                )}
              </section>
            </div>

            {/* Footer */}
            <div className="px-5 py-3.5 border-t border-[var(--qd-border)] bg-[var(--qd-surface)] flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenBacktestLab(activeResolved.preset.id);
                }}
                className="flex-1 h-10 px-4 rounded-xl bg-[var(--qd-accent)] hover:opacity-95 text-white text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-opacity cursor-pointer shadow-xs"
              >
                <FlaskConical className="w-4 h-4" />
                打开策略回测实验室
              </button>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
