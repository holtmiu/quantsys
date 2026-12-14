import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  FlaskConical,
  Sparkles,
  Trophy,
  Zap,
} from 'lucide-react';
import { benchmarkAllStrategies } from '../quant/strategies/benchmark';
import {
  bindPresetToSlot,
  resolveDeployedStrategyForScan,
  upsertPresetAndBindSlot,
  type StrategyDeploymentStore,
} from '../quant/strategies/deploymentStore';
import { getDefaultConfigForMode, getStrategyPlugin } from '../quant/strategies/registry';
import type {
  Candle,
  MaStrategyConfig,
  StrategyBenchmarkRow,
  StrategyMode,
  SymbolId,
  Timeframe,
} from '../quant/types';
import { cn } from '../lib/utils';

interface StrategyHorseRacePopoverProps {
  symbol: SymbolId;
  timeframe: Timeframe;
  candles: Candle[];
  strategyConfig: MaStrategyConfig;
  deploymentStore?: StrategyDeploymentStore;
  onChangeDeploymentStore?: (next: StrategyDeploymentStore) => void;
  onQuickSwitchStrategyMode?: (mode: StrategyMode) => void;
  onOpenBacktest?: (presetId?: string) => void;
  onAskAgentDiagnose?: (prompt: string) => void;
}

export const StrategyHorseRacePopover: React.FC<StrategyHorseRacePopoverProps> = ({
  symbol,
  timeframe,
  candles,
  strategyConfig,
  deploymentStore,
  onChangeDeploymentStore,
  onQuickSwitchStrategyMode,
  onOpenBacktest,
  onAskAgentDiagnose,
}) => {
  const [open, setOpen] = useState(false);
  const [switchNotice, setSwitchNotice] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [popoverCoords, setPopoverCoords] = useState<{ top: number; left: number; width: number }>({
    top: 120,
    left: 24,
    width: 640,
  });

  const resolved = useMemo(() => {
    if (!deploymentStore) return null;
    return resolveDeployedStrategyForScan(deploymentStore, symbol, timeframe);
  }, [deploymentStore, symbol, timeframe]);

  const activeMode: StrategyMode =
    resolved?.preset.config.strategyMode ?? strategyConfig.strategyMode ?? 'MA_ICT_CONFLUENCE';
  const activeConfig: MaStrategyConfig = resolved?.preset.config ?? strategyConfig;
  const activePlugin = getStrategyPlugin(activeMode);

  const benchmark = useMemo(() => {
    return benchmarkAllStrategies({
      symbol,
      timeframe,
      candles,
      activeStrategyMode: activeMode,
      activeConfigOverride: activeConfig,
    });
  }, [symbol, timeframe, candles, activeMode, activeConfig]);

  const activeRow = benchmark.activeRow;
  const bestMode = benchmark.bestRow?.totalTrades ? benchmark.bestRow.strategyMode : null;

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const btn = buttonRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(640, Math.max(280, vw - 24));
      const left = Math.max(12, Math.min(rect.left, vw - width - 12));
      const estimatedHeight = 360;
      const spaceBelow = vh - rect.bottom - 16;
      const top =
        spaceBelow >= 260 || rect.top < estimatedHeight
          ? Math.min(vh - 120, rect.bottom + 8)
          : Math.max(16, rect.top - estimatedHeight - 8);
      setPopoverCoords({ top, left, width });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const handleEsc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const handleSelectMode = (row: StrategyBenchmarkRow) => {
    if (deploymentStore && onChangeDeploymentStore) {
      const slot =
        timeframe === '4h' || timeframe === '1d' || timeframe === '1w'
          ? 'LONG_TERM'
          : 'SHORT_TERM';
      const existingPreset = deploymentStore.presets.find(
        (p) => p.config.strategyMode === row.strategyMode
      );
      let nextStore: StrategyDeploymentStore;
      if (existingPreset) {
        nextStore = bindPresetToSlot(deploymentStore, slot, existingPreset.id);
      } else {
        const res = upsertPresetAndBindSlot(deploymentStore, {
          name: `${row.shortName} · ${timeframe}`,
          strategyMode: row.strategyMode,
          config: getDefaultConfigForMode(row.strategyMode),
          bindSlot: slot,
        });
        nextStore = res.store;
      }
      // Clear symbol override if active on this symbol so slot switch takes immediate effect
      if (nextStore.symbolOverrides[symbol]) {
        const nextOverrides = { ...nextStore.symbolOverrides };
        delete nextOverrides[symbol];
        nextStore = { ...nextStore, symbolOverrides: nextOverrides };
      }
      onChangeDeploymentStore(nextStore);
    }
    onQuickSwitchStrategyMode?.(row.strategyMode);
    setSwitchNotice(`已将 ${timeframe} 槽位切换为「${row.shortName}」`);
    window.setTimeout(() => setSwitchNotice(null), 2600);
    setOpen(false);
  };

  const slotLabel =
    timeframe === '4h' || timeframe === '1d' || timeframe === '1w' ? '长周期槽位' : '短周期槽位';

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <button
        ref={buttonRef}
        type="button"
        data-testid="strategy-capsule-btn"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="点击查看当前标的 × 当前周期全部 5 套策略实测赛马并一键切换"
        className={cn(
          'inline-flex items-center gap-1.5 h-8 px-2.5 rounded-xl border text-[12px] transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums',
          open
            ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)] text-[var(--qd-text)] font-medium'
            : 'qd-card-surface text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] hover:border-[var(--qd-border-strong)]'
        )}
      >
        <Zap className="h-3.5 w-3.5 text-[var(--qd-accent-text)] shrink-0" />
        <span className="font-semibold text-[var(--qd-text)] max-w-[130px] sm:max-w-none truncate">
          <span className="hidden sm:inline">{timeframe} 策略：</span>
          {activePlugin.shortName}
        </span>
        {activeRow && activeRow.totalTrades > 0 ? (
          <span className="text-[11.5px] text-[var(--qd-text-muted)] hidden sm:inline">
            · 胜率{' '}
            <strong
              className={
                activeRow.winRatePct >= 50
                  ? 'text-[var(--qd-up)] font-semibold'
                  : 'text-[var(--qd-text)] font-semibold'
              }
            >
              {activeRow.winRatePct.toFixed(0)}%
            </strong>{' '}
            · PF{' '}
            <strong
              className={
                activeRow.profitFactor >= 1.3
                  ? 'text-[var(--qd-up)] font-semibold'
                  : activeRow.profitFactor < 1
                    ? 'text-[var(--qd-down)] font-semibold'
                    : 'text-[var(--qd-text)] font-semibold'
              }
            >
              {activeRow.profitFactor.toFixed(2)}
            </strong>{' '}
            ({activeRow.totalTrades}笔)
          </span>
        ) : (
          <span className="text-[11px] text-[var(--qd-text-muted)] hidden sm:inline">
            · {benchmark.barsEvaluated > 0 ? '样本待触发' : '加载中'}
          </span>
        )}
        <ChevronDown
          className={cn(
            'h-3.5 w-3.5 text-[var(--qd-text-muted)] transition-transform shrink-0',
            open && 'rotate-180'
          )}
        />
      </button>

      {switchNotice && !open && (
        <span
          data-testid="strategy-switch-toast"
          className="ml-2 text-[11px] font-medium text-[var(--qd-up)] whitespace-nowrap"
        >
          ✓ {switchNotice}
        </span>
      )}

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            data-testid="strategy-horserace-popover"
            style={{
              position: 'fixed',
              top: popoverCoords.top,
              left: popoverCoords.left,
              width: popoverCoords.width,
            }}
            className="z-[90] rounded-2xl bg-[var(--qd-surface)] border border-[var(--qd-border-strong)] shadow-[var(--qd-shadow-popover)] overflow-hidden"
          >
          {/* Header */}
          <div className="px-4 py-3 border-b border-[var(--qd-border)] flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[13.5px] font-semibold text-[var(--qd-text)]">
                  {symbol} · {timeframe} 实时策略赛马
                </span>
                <span className="text-[11px] text-[var(--qd-text-muted)] tabular-nums">
                  近 {benchmark.barsEvaluated} 根 K 线 · 绑定至{slotLabel}
                </span>
              </div>
              <p className="text-[11.5px] text-[var(--qd-text-muted)] mt-0.5">
                基于当前已加载 K 线按真实持仓口径聚合计算，点击即可一键热切换当前盯盘与图表策略。
              </p>
            </div>
            {onAskAgentDiagnose && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onAskAgentDiagnose(
                    `请针对 ${symbol} ${timeframe} 对比当前 5 套策略的胜率、盈亏比与回撤，告诉我哪套策略最适合当前盘面结构以及为什么？`
                  );
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[11.5px] font-medium text-[var(--qd-accent-text)] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>让 Agent 挑策略</span>
              </button>
            )}
          </div>

          {/* 5-Strategy Comparison Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse tabular-nums">
              <thead>
                <tr className="border-b border-[var(--qd-border)] text-[11px] font-medium text-[var(--qd-text-muted)] bg-[var(--qd-surface-alt)]">
                  <th className="py-2 pl-4 pr-2">策略插件</th>
                  <th className="py-2 px-2 text-right">实测胜率</th>
                  <th className="py-2 px-2 text-right">盈亏比 PF</th>
                  <th className="py-2 px-2 text-right">净收益</th>
                  <th className="py-2 px-2 text-right">最大回撤</th>
                  <th className="py-2 px-2 text-right">持仓笔数</th>
                  <th className="py-2 pl-2 pr-4 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--qd-border)] text-[12px]">
                {benchmark.rows.map((row) => {
                  const isActive = row.strategyMode === activeMode;
                  const isBest = bestMode === row.strategyMode;
                  return (
                    <tr
                      key={row.strategyMode}
                      data-testid={`horserace-row-${row.strategyMode}`}
                      className={cn(
                        'transition-colors',
                        isActive
                          ? 'bg-[var(--qd-accent-soft)]/55'
                          : 'hover:bg-[var(--qd-surface-hover)]'
                      )}
                    >
                      <td className="py-2.5 pl-4 pr-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-[var(--qd-text)]">
                            {row.shortName}
                          </span>
                          {isBest && (
                            <span
                              title="当前周期综合风险收益最优"
                              className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-[var(--qd-warn)]"
                            >
                              <Trophy className="h-3 w-3" />
                              最优
                            </span>
                          )}
                          {row.isRecommendedForTf && !isBest && (
                            <span className="text-[10.5px] text-[var(--qd-text-muted)]">
                              · 推荐周期
                            </span>
                          )}
                        </div>
                        <div className="text-[10.5px] text-[var(--qd-text-muted)] mt-0.5">
                          多 {row.longTrades}笔 ({row.longWinRatePct.toFixed(0)}%) · 空{' '}
                          {row.shortTrades}笔 ({row.shortWinRatePct.toFixed(0)}%)
                        </div>
                      </td>

                      <td
                        className={cn(
                          'py-2.5 px-2 text-right font-semibold',
                          row.totalTrades === 0
                            ? 'text-[var(--qd-text-muted)]'
                            : row.winRatePct >= 50
                              ? 'text-[var(--qd-up)]'
                              : 'text-[var(--qd-text)]'
                        )}
                      >
                        {row.totalTrades > 0 ? `${row.winRatePct.toFixed(1)}%` : '—'}
                      </td>

                      <td
                        className={cn(
                          'py-2.5 px-2 text-right font-semibold',
                          row.totalTrades === 0
                            ? 'text-[var(--qd-text-muted)]'
                            : row.profitFactor >= 1.3
                              ? 'text-[var(--qd-up)]'
                              : row.profitFactor < 1
                                ? 'text-[var(--qd-down)]'
                                : 'text-[var(--qd-text)]'
                        )}
                      >
                        {row.totalTrades > 0 ? row.profitFactor.toFixed(2) : '—'}
                      </td>

                      <td
                        className={cn(
                          'py-2.5 px-2 text-right font-medium',
                          row.totalTrades === 0
                            ? 'text-[var(--qd-text-muted)]'
                            : row.totalReturnPct >= 0
                              ? 'text-[var(--qd-up)]'
                              : 'text-[var(--qd-down)]'
                        )}
                      >
                        {row.totalTrades > 0
                          ? `${row.totalReturnPct >= 0 ? '+' : ''}${row.totalReturnPct.toFixed(1)}%`
                          : '—'}
                      </td>

                      <td className="py-2.5 px-2 text-right text-[var(--qd-text-secondary)]">
                        {row.totalTrades > 0 ? `-${row.maxDrawdownPct.toFixed(1)}%` : '—'}
                      </td>

                      <td className="py-2.5 px-2 text-right text-[var(--qd-text-secondary)]">
                        {row.totalTrades}
                      </td>

                      <td className="py-2.5 pl-2 pr-4 text-right">
                        {isActive ? (
                          <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--qd-accent-text)]">
                            <Check className="h-3.5 w-3.5" />
                            生效中
                          </span>
                        ) : (
                          <button
                            type="button"
                            data-testid={`horserace-switch-${row.strategyMode}`}
                            onClick={() => handleSelectMode(row)}
                            className="px-2.5 py-1 rounded-lg bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-accent)] hover:text-white text-[11.5px] font-medium text-[var(--qd-text)] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            切换生效
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Footer */}
          <div className="px-4 py-2.5 border-t border-[var(--qd-border)] bg-[var(--qd-surface-alt)] flex items-center justify-between gap-2 text-[11px] text-[var(--qd-text-muted)]">
            <span>胜率与 PF 已按 positionId 合并分批止盈腿，无虚高刷单误差。</span>
            {onOpenBacktest && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenBacktest(resolved?.preset.id);
                }}
                className="inline-flex items-center gap-1 text-[var(--qd-accent-text)] hover:underline font-medium whitespace-nowrap cursor-pointer"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                <span>进入回测精调参数 →</span>
              </button>
            )}
          </div>
        </div>,
          document.body
        )}
    </div>
  );
};
