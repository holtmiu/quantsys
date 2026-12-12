import { useMemo, useState } from 'react';
import { Brush, Play, Check, FlaskConical, Sparkles, TrendingUp } from 'lucide-react';
import { TradingViewChart } from './TradingViewChart';
import { EquityCurveChart } from './EquityCurveChart';
import { ChartAiCopilotPlugin } from './ChartAiCopilotPlugin';
import {
  INTRADAY_ICT_SNIPER_PRESET,
  STRATEGY_MODE_LABELS,
  SWING_VOL_TREND_PRESET,
  runMaTrendBacktest,
} from '../quant/backtest';
import { evaluateAlphaFactors } from '../quant/factors';
import {
  ALL_TIMEFRAMES,
  SYMBOLS,
  TIMEFRAME_BARS_PER_YEAR,
  getSymbolMeta,
  type SymbolMeta,
} from '../quant/marketGenerator';
import type {
  Candle,
  ChartAiModelPreset,
  ChartAiPriceLevel,
  ChartSelectedRegion,
  FactorId,
  MaStrategyConfig,
  MaType,
  StrategyMode,
  SymbolId,
  Timeframe,
} from '../quant/types';

interface StrategyBacktestViewProps {
  activeSymbol: SymbolId;
  activeTimeframe: Timeframe;
  catalogSymbols?: SymbolMeta[];
  candles: Candle[];
  strategyConfig: MaStrategyConfig;
  backtestKlineLimit?: number | null;
  onChangeBacktestKlineLimit?: (limit: number | null) => void;
  onSelectSymbol: (s: SymbolId) => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onApplyStrategyConfig: (cfg: MaStrategyConfig) => void;
}

const TIMEFRAMES: Timeframe[] = ALL_TIMEFRAMES;

export function StrategyBacktestView({
  activeSymbol,
  activeTimeframe,
  catalogSymbols = SYMBOLS,
  candles,
  strategyConfig,
  backtestKlineLimit = null,
  onChangeBacktestKlineLimit,
  onSelectSymbol,
  onSelectTimeframe,
  onApplyStrategyConfig,
}: StrategyBacktestViewProps) {
  const [subTab, setSubTab] = useState<'ma-backtest' | 'factor-lab'>('ma-backtest');
  const [draft, setDraft] = useState<MaStrategyConfig>({ ...strategyConfig });
  const [appliedConfig, setAppliedConfig] = useState<MaStrategyConfig>({ ...strategyConfig });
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

  const meta = getSymbolMeta(activeSymbol);
  const draftMode: StrategyMode = draft.strategyMode ?? 'MA_ICT_CONFLUENCE';
  const appliedMode: StrategyMode = appliedConfig.strategyMode ?? 'MA_ICT_CONFLUENCE';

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

  const handleRunBacktest = (e: React.FormEvent) => {
    e.preventDefault();
    if (draft.fastPeriod < 2 || draft.slowPeriod <= draft.fastPeriod) {
      setValidationError('参数校验失败：慢线周期必须严格大于快线周期，且快线周期至少为 2。');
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
    setValidationError(null);
    setAppliedConfig({ ...draft });
    setSavedNotice(null);
  };

  const handleDeployToLive = () => {
    if (draft.fastPeriod < 2 || draft.slowPeriod <= draft.fastPeriod) {
      setValidationError('参数校验失败：慢线周期必须严格大于快线周期。');
      return;
    }
    setValidationError(null);
    setAppliedConfig({ ...draft });
    onApplyStrategyConfig({ ...draft });
    setSavedNotice('参数已同步至策略学习提醒与实时盯盘图表（仅提醒，不自动实盘）。');
  };

  const fmtPrice = (p: number) =>
    p.toLocaleString('en-US', {
      minimumFractionDigits: meta.precision,
      maximumFractionDigits: meta.precision,
    });

  return (
    <div className="flex-1 bg-[#090A0D] flex flex-col">
      {/* Sub-navigation bar */}
      <div className="px-6 py-3 border-b border-[#1E222C] bg-[#0F1117] flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2" role="tablist" aria-label="量化研究模块切换">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'ma-backtest'}
            onClick={() => setSubTab('ma-backtest')}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'ma-backtest'
                ? 'bg-[#2563EB] text-white'
                : 'text-neutral-300 hover:bg-[#191D28] border border-[#222631]'
            }`}
          >
            <TrendingUp className="h-3.5 w-3.5" />
            <span>阶段一：均线 &amp; ICT 价格行为策略回测</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'factor-lab'}
            onClick={() => setSubTab('factor-lab')}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'factor-lab'
                ? 'bg-[#2563EB] text-white'
                : 'text-neutral-300 hover:bg-[#191D28] border border-[#222631]'
            }`}
          >
            <FlaskConical className="h-3.5 w-3.5" />
            <span>阶段二：Alpha 因子分析实验室</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-2 text-neutral-400">
            <span>标的</span>
            <select
              aria-label="回测标的"
              value={activeSymbol}
              onChange={(e) => onSelectSymbol(e.target.value as SymbolId)}
              className="bg-[#090A0D] border border-[#252A36] rounded px-2.5 py-1.5 font-mono text-white focus:outline-none focus:border-blue-500"
            >
              {catalogSymbols.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.symbol} · {s.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-neutral-400">
            <span>周期</span>
            <select
              aria-label="回测周期"
              value={activeTimeframe}
              onChange={(e) => onSelectTimeframe(e.target.value as Timeframe)}
              className="bg-[#090A0D] border border-[#252A36] rounded px-2.5 py-1.5 font-mono text-white focus:outline-none focus:border-blue-500"
            >
              {TIMEFRAMES.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </label>

          {onChangeBacktestKlineLimit && (
            <div
              className="inline-flex items-center gap-1 rounded bg-[#090A0D] border border-[#252A36] p-0.5"
              role="group"
              aria-label="历史样本深度"
            >
              {(
                [
                  [null, '默认'],
                  [3000, '3000根'],
                  [5000, '5000根'],
                ] as Array<[number | null, string]>
              ).map(([lim, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => onChangeBacktestKlineLimit(lim)}
                  className={`px-2 py-1 text-[11px] font-mono rounded transition-colors ${
                    backtestKlineLimit === lim
                      ? 'bg-[#2563EB] text-white font-medium'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {subTab === 'ma-backtest' ? (
        <div className="grid grid-cols-1 lg:grid-cols-[296px_minmax(0,1fr)] flex-1">
          {/* Left Strategy Parameter Form */}
          <form
            onSubmit={handleRunBacktest}
            className="p-5 border-b lg:border-b-0 lg:border-r border-[#1E222C] bg-[#0D0F14] space-y-4"
          >
            <div>
              <h2 className="text-sm font-semibold text-white">均线 + ICT 价格行为策略配置</h2>
              <p className="text-xs text-slate-400 mt-1">
                支持经典双均线、纯 ICT 结构（BOS/CHoCH · FVG · OB · 流动性扫损）或两者共振策略回测与实盘同步。
              </p>
            </div>

            {/* Quick Dual-Engine Presets */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-slate-400">长短双引擎一键预设</div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid="preset-swing-vol-trend"
                  onClick={() => {
                    const next = { ...SWING_VOL_TREND_PRESET, initialCapital: draft.initialCapital };
                    setDraft(next);
                    setAppliedConfig(next);
                    if (activeTimeframe !== '4h' && activeTimeframe !== '1d') {
                      onSelectTimeframe('4h');
                    }
                    setValidationError(null);
                    setSavedNotice('已切换至「长线波动率趋势引擎 (4h)」：EMA(20/50) · 解除固定止盈上限 · 3.0x ATR 吊灯止盈。');
                  }}
                  className={`px-2 py-1.5 rounded border text-left transition-colors ${
                    draftMode === 'SWING_VOL_TREND'
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                      : 'border-[#232E42] bg-[#0B0F17] text-slate-300 hover:border-emerald-500/40'
                  }`}
                >
                  <div className="text-[11px] font-semibold">长线波段 (4h/1d)</div>
                  <div className="text-[10px] text-slate-400">吊灯止盈 · 不设上限</div>
                </button>
                <button
                  type="button"
                  data-testid="preset-intraday-ict-sniper"
                  onClick={() => {
                    const next = { ...INTRADAY_ICT_SNIPER_PRESET, initialCapital: draft.initialCapital };
                    setDraft(next);
                    setAppliedConfig(next);
                    if (activeTimeframe !== '15m' && activeTimeframe !== '1h') {
                      onSelectTimeframe('1h');
                    }
                    setValidationError(null);
                    setSavedNotice('已切换至「日内 ICT 狙击引擎 (15m/1h)」：EMA200 顺势锁防接飞刀 · OB/扫损结构止损以损定仓 · TP1 减半推保本。');
                  }}
                  className={`px-2 py-1.5 rounded border text-left transition-colors ${
                    draftMode === 'INTRADAY_ICT_SNIPER'
                      ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200'
                      : 'border-[#232E42] bg-[#0B0F17] text-slate-300 hover:border-cyan-500/40'
                  }`}
                >
                  <div className="text-[11px] font-semibold">日内狙击 (15m/1h)</div>
                  <div className="text-[10px] text-slate-400">EMA200锁 · 以损定仓</div>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="strategy-mode-select" className="block text-xs text-slate-400">
                策略核心模式
              </label>
              <select
                id="strategy-mode-select"
                value={draftMode}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, strategyMode: e.target.value as StrategyMode }))
                }
                className="w-full px-2.5 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-medium text-white focus:outline-none focus:border-blue-500"
              >
                <option value="SWING_VOL_TREND">[长线] 波动率趋势跟踪 (4h/1d · 吊灯止盈)</option>
                <option value="INTRADAY_ICT_SNIPER">[日内] ICT 流动性狙击 (15m/1h · EMA200顺势锁)</option>
                <option value="MA_ICT_CONFLUENCE">均线 + ICT 价格行为共振</option>
                <option value="ICT_PRICE_ACTION">纯 ICT 价格行为（FVG / OB / 扫损）</option>
                <option value="MA_ONLY">经典双均线交叉趋势</option>
              </select>
              {draftMode === 'SWING_VOL_TREND' && (
                <p className="text-[10px] text-emerald-300/90 leading-relaxed bg-emerald-500/10 border border-emerald-500/25 rounded px-2 py-1">
                  动量引擎：ATR 扩张过滤 · 解除 &lt;50% 折价锁与固定止盈上限 · +1.5R 移保本 · 3.0x ATR 吊灯止盈 · 恐慌放量禁空。
                </p>
              )}
              {draftMode === 'INTRADAY_ICT_SNIPER' && (
                <p className="text-[10px] text-cyan-300/90 leading-relaxed bg-cyan-500/10 border border-cyan-500/25 rounded px-2 py-1">
                  日内流动性狙击：EMA200 大周期顺势锁（熊市禁左侧 FVG/OB 接多）· 结构止损 (+0.35×ATR) + 1% 以损定仓 · TP1 止盈 50% 推保本。
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="ma-type" className="block text-xs text-slate-400">
                  均线算法
                </label>
                <select
                  id="ma-type"
                  value={draft.maType}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, maType: e.target.value as MaType }))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono text-white"
                >
                  <option value="EMA">EMA 指数均线</option>
                  <option value="SMA">SMA 简单均线</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="pos-size" className="block text-xs text-slate-400">
                  单次仓位 (%)
                </label>
                <input
                  id="pos-size"
                  type="number"
                  min={5}
                  max={100}
                  value={draft.positionSizePct}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, positionSizePct: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="fast-period" className="block text-xs text-slate-400">
                  快线周期 (Fast)
                </label>
                <input
                  id="fast-period"
                  type="number"
                  min={2}
                  max={120}
                  value={draft.fastPeriod}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, fastPeriod: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="slow-period" className="block text-xs text-slate-400">
                  慢线周期 (Slow)
                </label>
                <input
                  id="slow-period"
                  type="number"
                  min={5}
                  max={250}
                  value={draft.slowPeriod}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, slowPeriod: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="sl-pct" className="block text-xs text-slate-400">
                  止损比例 (%)
                </label>
                <input
                  id="sl-pct"
                  type="number"
                  step="0.5"
                  min={0}
                  max={50}
                  value={draft.stopLossPct}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, stopLossPct: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="tp-pct" className="block text-xs text-slate-400">
                  {draftMode === 'SWING_VOL_TREND'
                    ? '止盈 (吊灯追踪)'
                    : draftMode === 'INTRADAY_ICT_SNIPER'
                      ? '止盈 (TP1+TP2)'
                      : '止盈比例 (%)'}
                </label>
                <input
                  id="tp-pct"
                  type="number"
                  step="0.5"
                  min={0}
                  max={100}
                  disabled={draftMode === 'SWING_VOL_TREND' || draftMode === 'INTRADAY_ICT_SNIPER'}
                  value={draft.takeProfitPct}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, takeProfitPct: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white disabled:opacity-45"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="comm-bps" className="block text-xs text-slate-400">
                  手续费 (bps)
                </label>
                <input
                  id="comm-bps"
                  type="number"
                  min={0}
                  max={50}
                  value={draft.commissionBps}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, commissionBps: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="slip-bps" className="block text-xs text-slate-400">
                  冲击滑点 (bps)
                </label>
                <input
                  id="slip-bps"
                  type="number"
                  min={0}
                  max={50}
                  value={draft.slippageBps}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, slippageBps: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white"
                />
              </div>
            </div>

            {/* ICT Price Action Specific Parameters */}
            {draftMode !== 'MA_ONLY' && (
              <div className="rounded border border-cyan-500/25 bg-[#0A101B] p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-cyan-300">ICT 价格行为规则</span>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                    <span>分形周期</span>
                    <input
                      id="ict-swing-lookback"
                      type="number"
                      min={2}
                      max={8}
                      value={draft.ictSwingLookback ?? 3}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, ictSwingLookback: Number(e.target.value) }))
                      }
                      className="w-12 px-1.5 py-0.5 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono text-white text-center"
                    />
                  </label>
                </div>
                <div className="space-y-1.5 text-xs text-slate-300">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.ictUseFvgEntry ?? true}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, ictUseFvgEntry: e.target.checked }))
                      }
                      className="rounded border-[#2D3A52] bg-[#0B0F17] accent-cyan-500"
                    />
                    <span>FVG 公允价值缺口回踩触发</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.ictUseOrderBlockEntry ?? true}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, ictUseOrderBlockEntry: e.target.checked }))
                      }
                      className="rounded border-[#2D3A52] bg-[#0B0F17] accent-cyan-500"
                    />
                    <span>机构订单块 (Order Block) 回踩触发</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.ictUseLiquiditySweep ?? true}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, ictUseLiquiditySweep: e.target.checked }))
                      }
                      className="rounded border-[#2D3A52] bg-[#0B0F17] accent-cyan-500"
                    />
                    <span>流动性扫损 (SSL/BSL Sweep) 反转入场</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.ictRequireDiscountPremium ?? true}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, ictRequireDiscountPremium: e.target.checked }))
                      }
                      className="rounded border-[#2D3A52] bg-[#0B0F17] accent-cyan-500"
                    />
                    <span>严格溢价/折价过滤（折价做多 / 溢价做空）</span>
                  </label>
                  {draftMode === 'INTRADAY_ICT_SNIPER' && (
                    <label className="flex items-center gap-2 cursor-pointer text-emerald-300 font-medium">
                      <input
                        type="checkbox"
                        data-testid="toggle-htf-trend-filter"
                        checked={draft.htfTrendFilterEnabled ?? true}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, htfTrendFilterEnabled: e.target.checked }))
                        }
                        className="rounded border-[#2D3A52] bg-[#0B0F17] accent-emerald-500"
                      />
                      <span>大周期顺势锁 (EMA200 斜率过滤 · 禁逆势接飞刀)</span>
                    </label>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.atrFilterEnabled}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, atrFilterEnabled: e.target.checked }))
                  }
                  className="rounded border-[#2D3A52] bg-[#0B0F17] accent-blue-600"
                />
                <span>启用 ATR 波动率过滤器（减少窄幅震荡磨损）</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.allowShort}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, allowShort: e.target.checked }))
                  }
                  className="rounded border-[#2D3A52] bg-[#0B0F17] accent-blue-600"
                />
                <span>允许空头信号反向开空（双向合约模式）</span>
              </label>
            </div>

            {validationError && (
              <div role="alert" className="p-2.5 rounded bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                {validationError}
              </div>
            )}

            {savedNotice && (
              <div role="status" className="p-2.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300">
                {savedNotice}
              </div>
            )}

            <div className="space-y-2 pt-2">
              <button
                type="submit"
                className="w-full py-2 px-4 rounded bg-[#2563EB] hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Play className="h-3.5 w-3.5" />
                <span>运行回测</span>
              </button>
              <button
                type="button"
                onClick={handleDeployToLive}
                className="w-full py-2 px-4 rounded border border-[#2A3852] bg-[#141D2E] hover:bg-[#1C2840] text-xs font-medium text-slate-200 inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span>应用参数到实盘自动策略</span>
              </button>
            </div>
          </form>

          {/* Right Results Area */}
          <div className="flex flex-col min-w-0 divide-y divide-[#1E2636]">
            {/* KPI Summary Grid */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 divide-x divide-y xl:divide-y-0 divide-[#1E2636] bg-[#0F1522]">
              <MetricCell
                label="策略总收益率"
                value={`${backtest.metrics.totalReturnPct >= 0 ? '+' : ''}${backtest.metrics.totalReturnPct.toFixed(2)}%`}
                sub={`基准 ${backtest.metrics.buyAndHoldReturnPct >= 0 ? '+' : ''}${backtest.metrics.buyAndHoldReturnPct.toFixed(2)}%`}
                tone={backtest.metrics.totalReturnPct >= 0 ? 'pos' : 'neg'}
              />
              <MetricCell
                label="最大回撤"
                value={`-${backtest.metrics.maxDrawdownPct.toFixed(2)}%`}
                sub="峰值至谷底"
                tone="neg"
              />
              <MetricCell
                label="夏普比率 (Sharpe)"
                value={backtest.metrics.sharpeRatio.toFixed(2)}
                sub="年化无风险=0"
                tone={backtest.metrics.sharpeRatio >= 1 ? 'pos' : 'neutral'}
              />
              <MetricCell
                label="胜率 / 盈亏比"
                value={`${backtest.metrics.winRatePct.toFixed(1)}%`}
                sub={`PF ${backtest.metrics.profitFactor.toFixed(2)}`}
                tone="neutral"
              />
              <MetricCell
                label="总交易次数"
                value={`${backtest.metrics.totalTrades} 笔`}
                sub={`盈 ${backtest.metrics.winningTrades} · 亏 ${backtest.metrics.losingTrades}`}
                tone="neutral"
              />
              <MetricCell
                label="期末净值 (USDT)"
                value={`$${backtest.metrics.finalEquity.toLocaleString('en-US', { maximumFractionDigits: 0 })}`}
                sub={`手续费 $${backtest.metrics.totalCommissionUsdt.toFixed(0)}`}
                tone="neutral"
              />
            </div>

            {/* Separate Long vs Short Direction Scorecard */}
            {backtest.metrics.longStats && backtest.metrics.shortStats && (
              <div
                data-testid="backtest-long-short-scorecard"
                className="px-4 py-2 bg-[#0C111C] flex flex-wrap items-center justify-between gap-3 text-xs font-mono tabular-nums"
              >
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-sans font-semibold text-emerald-300">
                      做多成绩单
                    </span>
                    <span className="text-slate-300">
                      {backtest.metrics.longStats.trades} 笔 · 胜率{' '}
                      <strong className="text-white">{backtest.metrics.longStats.winRatePct.toFixed(1)}%</strong> · PF{' '}
                      <strong className={backtest.metrics.longStats.profitFactor >= 1.2 ? 'text-emerald-400' : 'text-amber-300'}>
                        {backtest.metrics.longStats.profitFactor.toFixed(2)}
                      </strong>{' '}
                      · 净盈亏{' '}
                      <strong className={backtest.metrics.longStats.netPnlUsdt >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {backtest.metrics.longStats.netPnlUsdt >= 0 ? '+' : ''}${backtest.metrics.longStats.netPnlUsdt.toFixed(0)}
                      </strong>
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-[10px] font-sans font-semibold text-rose-300">
                      做空成绩单
                    </span>
                    <span className="text-slate-300">
                      {backtest.metrics.shortStats.trades} 笔 · 胜率{' '}
                      <strong className="text-white">{backtest.metrics.shortStats.winRatePct.toFixed(1)}%</strong> · PF{' '}
                      <strong className={backtest.metrics.shortStats.profitFactor >= 1.2 ? 'text-emerald-400' : 'text-rose-400'}>
                        {backtest.metrics.shortStats.profitFactor.toFixed(2)}
                      </strong>{' '}
                      · 净盈亏{' '}
                      <strong className={backtest.metrics.shortStats.netPnlUsdt >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {backtest.metrics.shortStats.netPnlUsdt >= 0 ? '+' : ''}${backtest.metrics.shortStats.netPnlUsdt.toFixed(0)}
                      </strong>
                    </span>
                  </div>
                </div>
                <span className="text-[10px] font-sans text-slate-500">
                  加密多空天然不对称：建议分别审计做多 PF 与做空 PF
                </span>
              </div>
            )}

            {/* Signal Chart */}
            <div className="p-4 bg-[#0B0F17]">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-200">
                  {activeSymbol} ({activeTimeframe}) 回测信号复盘图 —{' '}
                  {STRATEGY_MODE_LABELS[appliedMode]} · {appliedConfig.maType}(
                  {appliedConfig.fastPeriod}/{appliedConfig.slowPeriod})
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-slate-400 font-mono">
                    {backtest.markers.length} 个信号点
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowBacktestIct((v) => !v)}
                    className={`px-2 py-1 rounded border text-[11px] transition-colors ${
                      showBacktestIct
                        ? 'border-cyan-500/45 bg-cyan-500/15 text-cyan-200'
                        : 'border-[#222631] text-slate-400 hover:text-white'
                    }`}
                  >
                    ICT 结构图层
                  </button>
                  <button
                    type="button"
                    onClick={() => setBacktestBrushMode((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors ${
                      backtestBrushMode
                        ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                        : 'border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                    }`}
                  >
                    <Brush className="h-3 w-3" />
                    <span>{backtestBrushMode ? '框选中' : '画笔框选'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setBacktestAiOpen((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors ${
                      backtestAiOpen
                        ? 'border-sky-400 bg-sky-500/20 text-white'
                        : 'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                    }`}
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>AI 复盘解盘</span>
                  </button>
                </div>
              </div>
              <div className="border border-[#1E2636] rounded overflow-hidden">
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
                  onAskAboutCandle={(t) => {
                    setInspectedCandleTime(t);
                    setBacktestRegion(null);
                    setBacktestAiOpen(true);
                  }}
                  onClearInspectedCandle={() => setInspectedCandleTime(null)}
                  onSelectRegion={(region) => {
                    setBacktestRegion(region);
                    if (region) {
                      setInspectedCandleTime(null);
                      setBacktestAiOpen(true);
                    }
                  }}
                  onExitBrushMode={() => setBacktestBrushMode(false)}
                  precision={meta.precision}
                  height={360}
                >
                  <ChartAiCopilotPlugin
                    open={backtestAiOpen}
                    symbol={activeSymbol}
                    symbolName={meta.name}
                    timeframe={activeTimeframe}
                    precision={meta.precision}
                    currency={meta.currency}
                    candles={candles}
                    strategyConfig={appliedConfig}
                    ictAnalysis={backtest.ictAnalysis}
                    inspectedCandleTime={inspectedCandleTime}
                    selectedRegion={backtestRegion}
                    brushMode={backtestBrushMode}
                    pinnedPriceLevel={pinnedPriceLevel}
                    modelPreset={backtestModelPreset}
                    onChangeModelPreset={setBacktestModelPreset}
                    onToggleBrushMode={() => setBacktestBrushMode((v) => !v)}
                    onClearInspectedCandle={() => setInspectedCandleTime(null)}
                    onClearSelectedRegion={() => setBacktestRegion(null)}
                    onPinPriceLevel={setPinnedPriceLevel}
                    onClose={() => setBacktestAiOpen(false)}
                  />
                </TradingViewChart>
              </div>
            </div>

            {/* Equity Curve */}
            <div className="p-4 bg-[#0D131F]">
              <div className="border border-[#1E2636] rounded overflow-hidden">
                <EquityCurveChart points={backtest.equityCurve} height={210} />
              </div>
            </div>

            {/* Trade Ledger */}
            <div className="p-4 bg-[#0B0F17]">
              <h3 className="text-xs font-semibold text-slate-200 mb-3">
                历史回测成交明细 ({backtest.trades.length} 笔)
              </h3>
              {backtest.trades.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500 border border-[#1E2636] rounded">
                  当前参数下未触发有效均线交叉信号，请尝试缩短均线周期或关闭 ATR 过滤。
                </div>
              ) : (
                <div className="overflow-x-auto border border-[#1E2636] rounded">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[#0F1522] text-slate-400 border-b border-[#1E2636]">
                      <tr>
                        <th className="py-2.5 px-3 font-medium">编号</th>
                        <th className="py-2.5 px-3 font-medium">方向</th>
                        <th className="py-2.5 px-3 font-medium">开仓时间</th>
                        <th className="py-2.5 px-3 font-medium text-right">开仓价</th>
                        <th className="py-2.5 px-3 font-medium text-right">平仓价</th>
                        <th className="py-2.5 px-3 font-medium text-right">持仓K线</th>
                        <th className="py-2.5 px-3 font-medium text-right">净盈亏 (USDT)</th>
                        <th className="py-2.5 px-3 font-medium text-right">退出原因</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#161F30] font-mono tabular-nums">
                      {backtest.trades.slice().reverse().map((t) => (
                        <tr key={t.id} className="hover:bg-[#131B2B]">
                          <td className="py-2 px-3 text-slate-400">{t.id}</td>
                          <td className="py-2 px-3 font-sans">
                            <span
                              className={t.side === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}
                            >
                              {t.side === 'LONG' ? '做多' : '做空'}
                            </span>
                            {t.entryTag && (
                              <span className="ml-1.5 text-[10px] text-cyan-300/90 font-mono">
                                {t.entryTag}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-slate-300">
                            {new Date(t.entryTime * 1000).toLocaleString('zh-CN', {
                              month: '2-digit',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: false,
                            })}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-200">
                            {fmtPrice(t.entryPrice)}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-200">
                            {fmtPrice(t.exitPrice)}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-400">{t.barsHeld}</td>
                          <td
                            className={`py-2 px-3 text-right font-medium ${
                              t.pnlUsdt >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {t.pnlUsdt >= 0 ? '+' : ''}
                            {t.pnlUsdt.toFixed(2)} ({t.pnlPct >= 0 ? '+' : ''}
                            {t.pnlPct.toFixed(2)}%)
                          </td>
                          <td className="py-2 px-3 text-right font-sans text-slate-400">
                            {t.exitReason === 'STOP_LOSS'
                              ? '触发止损'
                              : t.exitReason === 'TAKE_PROFIT'
                                ? '触发止盈'
                                : t.exitReason === 'ICT_REVERSAL'
                                  ? 'ICT 结构反转'
                                  : t.exitReason === 'MA_CROSS'
                                    ? '均线反向交叉'
                                    : '回测期末平仓'}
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
      ) : (
        /* Stage 2: Alpha Factor Research Lab */
        <div className="p-6 max-w-[1380px] w-full mx-auto space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1E2636] pb-4">
            <div>
              <h2 className="text-base font-semibold text-white">
                多因子 Alpha 评估实验室（从均线趋势演进至统计因子模型）
              </h2>
              <p className="text-xs text-slate-400 mt-1 max-w-3xl">
                基于当前 {activeSymbol} ({activeTimeframe}) 历史序列实时计算主流因子横截面/时序预测力，输出
                IC（信息系数）、Rank IC、ICIR 与头部/尾部 20% 分位收益差，可直接与均线趋势策略组合为多因子打分模型。
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <span>前瞻收益周期 (Forward Horizon)</span>
              <select
                aria-label="前瞻收益周期"
                value={forwardHorizon}
                onChange={(e) => setForwardHorizon(Number(e.target.value))}
                className="bg-[#0F1522] border border-[#232E42] rounded px-2.5 py-1.5 font-mono text-white"
              >
                <option value={3}>3 根 K线</option>
                <option value={5}>5 根 K线</option>
                <option value={10}>10 根 K线</option>
                <option value={20}>20 根 K线</option>
              </select>
            </label>
          </div>

          {/* Factor Scorecard Table */}
          <div className="border border-[#1E2636] rounded overflow-hidden bg-[#0F1522]">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#0B101B] text-slate-400 border-b border-[#1E2636]">
                <tr>
                  <th className="py-3 px-4 font-medium">因子名称 / 分类</th>
                  <th className="py-3 px-3 font-medium">数学表达式</th>
                  <th className="py-3 px-3 font-medium text-right">Pearson IC</th>
                  <th className="py-3 px-3 font-medium text-right">Rank IC</th>
                  <th className="py-3 px-3 font-medium text-right">ICIR 稳定性</th>
                  <th className="py-3 px-3 font-medium text-right">多空分位差</th>
                  <th className="py-3 px-3 font-medium text-right">当前 Z-Score</th>
                  <th className="py-3 px-4 font-medium text-right">当前信号倾向</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#182133] font-mono tabular-nums">
                {factors.map((f) => {
                  const active = f.id === selectedFactor?.id;
                  return (
                    <tr
                      key={f.id}
                      className={`cursor-pointer transition-colors ${
                        active ? 'bg-[#17233A]' : 'hover:bg-[#131B2B]'
                      }`}
                      onClick={() => setSelectedFactorId(f.id)}
                    >
                      <td className="py-3 px-4 font-sans">
                        <button
                          type="button"
                          onClick={() => setSelectedFactorId(f.id)}
                          className="text-left"
                        >
                          <div className="font-semibold text-white">{f.name}</div>
                          <div className="text-[11px] text-slate-400">{f.category}</div>
                        </button>
                      </td>
                      <td className="py-3 px-3 text-blue-300">{f.formula}</td>
                      <td
                        className={`py-3 px-3 text-right ${
                          f.ic >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {f.ic >= 0 ? '+' : ''}
                        {f.ic.toFixed(3)}
                      </td>
                      <td
                        className={`py-3 px-3 text-right ${
                          f.rankIc >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {f.rankIc >= 0 ? '+' : ''}
                        {f.rankIc.toFixed(3)}
                      </td>
                      <td className="py-3 px-3 text-right text-slate-200">
                        {f.icir.toFixed(2)}
                      </td>
                      <td
                        className={`py-3 px-3 text-right ${
                          f.longShortSpreadPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {f.longShortSpreadPct >= 0 ? '+' : ''}
                        {f.longShortSpreadPct.toFixed(2)}%
                      </td>
                      <td className="py-3 px-3 text-right text-white font-semibold">
                        {f.currentZScore >= 0 ? '+' : ''}
                        {f.currentZScore.toFixed(2)}σ
                      </td>
                      <td className="py-3 px-4 text-right font-sans">
                        <span
                          className={
                            f.signalBias === '看多'
                              ? 'text-emerald-400 font-semibold'
                              : f.signalBias === '看空'
                                ? 'text-rose-400 font-semibold'
                                : 'text-slate-400'
                          }
                        >
                          {f.signalBias}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Selected Factor Z-Score Visualization */}
          {selectedFactor && (
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6">
              <div className="border border-[#1E2636] rounded bg-[#0F1522] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      {selectedFactor.name} · 标准化因子时序 (Z-Score)
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {selectedFactor.description}
                    </p>
                  </div>
                  <span className="font-mono text-xs text-blue-300">
                    {selectedFactor.formula}
                  </span>
                </div>
                <FactorZScoreSvg series={selectedFactor.series} />
              </div>

              <div className="border border-[#1E2636] rounded bg-[#0F1522] p-4 space-y-3">
                <h3 className="text-sm font-semibold text-white">
                  从均线到多因子演进路径
                </h3>
                <ol className="space-y-3 text-xs text-slate-300 leading-relaxed">
                  <li className="pb-2.5 border-b border-[#182133]">
                    <span className="font-semibold text-white">01. 单因子基准验证</span>
                    <p className="text-slate-400 mt-1">
                      用双均线交叉跑通完整事件驱动回测、滑点手续费与风控链路。
                    </p>
                  </li>
                  <li className="pb-2.5 border-b border-[#182133]">
                    <span className="font-semibold text-white">02. 因子标准化与 IC 筛选</span>
                    <p className="text-slate-400 mt-1">
                      计算动量、均值回归、量价因子 Z-Score，剔除 IC 衰减或相关性过高的冗余因子。
                    </p>
                  </li>
                  <li>
                    <span className="font-semibold text-white">03. 多因子合成打分下单</span>
                    <p className="text-slate-400 mt-1">
                      按 ICIR 加权合成综合 Alpha 分数，当综合分突破 ±1.2σ 时替代单均线触发自动执行。
                    </p>
                  </li>
                </ol>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MetricCell({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone: 'pos' | 'neg' | 'neutral';
}) {
  return (
    <div className="px-4 py-3">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div
        className={`text-base font-bold font-mono tabular-nums mt-1 ${
          tone === 'pos'
            ? 'text-emerald-400'
            : tone === 'neg'
              ? 'text-rose-400'
              : 'text-white'
        }`}
      >
        {value}
      </div>
      <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">{sub}</div>
    </div>
  );
}

function FactorZScoreSvg({
  series,
}: {
  series: { time: number; zScore: number }[];
}) {
  const width = 960;
  const height = 210;
  const padX = 34;
  const padY = 18;
  const slice = series.slice(-140);
  if (slice.length < 2) {
    return (
      <div className="h-[210px] flex items-center justify-center text-xs text-slate-500">
        数据不足，无法绘制因子序列
      </div>
    );
  }

  const minZ = -3;
  const maxZ = 3;
  const toX = (i: number) => padX + (i / (slice.length - 1)) * (width - padX - 12);
  const toY = (z: number) => {
    const clamped = Math.max(minZ, Math.min(maxZ, z));
    return padY + ((maxZ - clamped) / (maxZ - minZ)) * (height - padY * 2);
  };

  const pathD = slice
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.zScore).toFixed(1)}`)
    .join(' ');

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="w-full h-[210px] bg-[#0B0F17] rounded border border-[#182133]"
      role="img"
      aria-label="因子 Z-Score 历史曲线"
    >
      {[-2, -1, 0, 1, 2].map((lvl) => (
        <g key={lvl}>
          <line
            x1={padX}
            y1={toY(lvl)}
            x2={width - 12}
            y2={toY(lvl)}
            stroke={lvl === 0 ? '#334155' : '#1E293B'}
            strokeDasharray={lvl === 0 ? undefined : '4 4'}
          />
          <text
            x={6}
            y={toY(lvl) + 3}
            fill="#64748B"
            fontSize="11"
            fontFamily="JetBrains Mono, monospace"
          >
            {lvl > 0 ? `+${lvl}` : lvl}
          </text>
        </g>
      ))}
      <path d={pathD} fill="none" stroke="#3B82F6" strokeWidth="2.2" />
    </svg>
  );
}
