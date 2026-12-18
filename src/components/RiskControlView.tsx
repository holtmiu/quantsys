import { useEffect, useState } from 'react';
import { AlertOctagon, RotateCcw, Save, ShieldCheck } from 'lucide-react';
import { RISK_CONFIG_PRESETS } from '../quant/risk';
import { partitionLiveAccountHoldings } from '../quant/livePositionFilter';
import type {
  LiveAccountSnapshot,
  PositionRecord,
  RiskAuditEvent,
  RiskConfig,
  SymbolId,
} from '../quant/types';

interface RiskControlViewProps {
  riskConfig: RiskConfig;
  riskEvents: RiskAuditEvent[];
  positions: PositionRecord[];
  totalEquityUsdt: number;
  dailyPnlPct: number;
  circuitBreakerTripped: boolean;
  prices: Record<SymbolId, number>;
  liveAccountSnapshot?: LiveAccountSnapshot | null;
  onSaveRiskConfig: (cfg: RiskConfig) => void;
  onTriggerKillSwitch: () => void;
  onResetCircuitBreaker: () => void;
}

export function RiskControlView({
  riskConfig,
  riskEvents,
  positions,
  totalEquityUsdt,
  dailyPnlPct,
  circuitBreakerTripped,
  prices,
  liveAccountSnapshot,
  onSaveRiskConfig,
  onTriggerKillSwitch,
  onResetCircuitBreaker,
}: RiskControlViewProps) {
  const [draft, setDraft] = useState<RiskConfig>({ ...riskConfig });
  const [filter, setFilter] = useState<'ALL' | 'BLOCK' | 'INFO'>('ALL');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft({ ...riskConfig });
  }, [riskConfig]);

  const useLiveMetrics = Boolean(liveAccountSnapshot?.ok);
  const livePartition = useLiveMetrics
    ? partitionLiveAccountHoldings(liveAccountSnapshot ?? null, 1)
    : null;

  const liveTotalNotional = livePartition
    ? livePartition.spotAndStockPositions.reduce(
        (sum, b) => sum + (Number.isFinite(b.usdValue) ? Math.max(0, b.usdValue ?? 0) : 0),
        0
      ) +
      livePartition.futuresPositions.reduce(
        (sum, p) => sum + Math.abs(p.quantity) * (p.markPrice ?? p.avgEntryPrice ?? 0),
        0
      ) +
      livePartition.brokerEquityPositions.reduce(
        (sum, p) => sum + Math.abs(p.quantity) * (p.markPrice ?? p.avgEntryPrice ?? 0),
        0
      )
    : 0;

  const liveUnrealizedPnlUsd = livePartition
    ? livePartition.spotAndStockPositions.reduce(
        (sum, b) => sum + (Number.isFinite(b.unrealizedPnlUsd) ? (b.unrealizedPnlUsd ?? 0) : 0),
        0
      ) +
      livePartition.futuresPositions.reduce(
        (sum, p) => sum + (Number.isFinite(p.unrealizedPnl) ? (p.unrealizedPnl ?? 0) : 0),
        0
      ) +
      livePartition.brokerEquityPositions.reduce(
        (sum, p) => sum + (Number.isFinite(p.unrealizedPnl) ? (p.unrealizedPnl ?? 0) : 0),
        0
      )
    : 0;

  const effectiveEquityUsd = useLiveMetrics
    ? (liveAccountSnapshot?.totalEquityUsd ?? 0)
    : totalEquityUsdt;

  const totalNotional = useLiveMetrics
    ? liveTotalNotional
    : positions.reduce(
        (sum, p) => sum + p.quantity * (prices[p.symbol] ?? p.avgEntryPrice),
        0
      );

  const grossExposurePct =
    effectiveEquityUsd > 0 ? (totalNotional / effectiveEquityUsd) * 100 : 0;

  const effectivePnlPct = useLiveMetrics
    ? effectiveEquityUsd > 0
      ? (liveUnrealizedPnlUsd / effectiveEquityUsd) * 100
      : 0
    : dailyPnlPct;

  const activePositionCount = useLiveMetrics
    ? (livePartition?.totalTradingPositionCount ?? 0)
    : positions.length;

  const filteredEvents = riskEvents.filter((e) => {
    if (filter === 'ALL') return true;
    if (filter === 'BLOCK') return e.severity === 'BLOCK' || e.severity === 'WARN';
    return e.severity === 'INFO';
  });

  const handleApplyPreset = (key: keyof typeof RISK_CONFIG_PRESETS, label: string) => {
    const next: RiskConfig = {
      ...RISK_CONFIG_PRESETS[key],
      defaultStopLossPct: draft.defaultStopLossPct,
      defaultTakeProfitPct: draft.defaultTakeProfitPct,
    };
    setDraft(next);
    setError(null);
    onSaveRiskConfig(next);
    setNotice(`已切换为「${label}」并立即生效。`);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (draft.maxOrderNotionalUsdt < 0) {
      setError('单笔下单金额上限不能为负数（设为 0 表示不限制）。');
      return;
    }
    if (draft.maxPositionPct < 0 || draft.maxPositionPct > 500) {
      setError('单标的仓位上限必须在 0% - 500% 之间（设为 0 表示不限制）。');
      return;
    }
    if (draft.maxDailyDrawdownPct < 0 || draft.maxDailyDrawdownPct > 100) {
      setError('单日最大回撤熔断阈值必须在 0% - 100% 之间（设为 0 表示关闭）。');
      return;
    }
    setError(null);
    onSaveRiskConfig({ ...draft });
    setNotice('风控阈值已更新并立即生效于事前下单网关与自动策略引擎。');
  };

  return (
    <div className="flex-1 bg-[#090A0D] px-5 lg:px-8 py-6">
      <div className="max-w-[1360px] mx-auto space-y-6">
        {/* Header & Kill Switch */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E222C] pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-semibold text-white tracking-tight">
                实时风险控制与熔断中心
              </h1>
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded border ${
                  useLiveMetrics
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400'
                    : 'border-amber-500/35 bg-amber-500/10 text-amber-400'
                }`}
              >
                {useLiveMetrics
                  ? `实盘口径 · ${(liveAccountSnapshot?.venueId ?? 'BINANCE').toUpperCase()} ${
                      liveAccountSnapshot?.environment === 'MAINNET' ? '实盘主网' : '测试网'
                    }`
                  : '模拟盘演练口径（未同步实盘）'}
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-1">
              所有手动委托与自动量化策略信号均须通过事前风控网关校验，超限订单强制拦截并写入审计日志。
            </p>
          </div>
          <div className="flex items-center gap-3">
            {circuitBreakerTripped ? (
              <button
                type="button"
                onClick={onResetCircuitBreaker}
                className="inline-flex items-center gap-2 px-4 py-2 rounded bg-[#0ECB81] hover:bg-[#10dc8c] text-xs font-semibold text-[#051810] transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>解除熔断并恢复交易</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onTriggerKillSwitch}
                className="inline-flex items-center gap-2 px-4 py-2 rounded bg-[#F6465D] hover:bg-[#ff546b] text-xs font-semibold text-white transition-colors"
              >
                <AlertOctagon className="h-3.5 w-3.5" />
                <span>一键紧急熔断平仓 (Kill Switch)</span>
              </button>
            )}
          </div>
        </div>

        {/* Live Exposure Summary */}
        <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#20242E] rounded-md bg-[#0F1117] divide-x divide-y lg:divide-y-0 divide-[#1E222C]">
          <div className="p-4">
            <div className="text-xs text-slate-400">总仓位敞口占比</div>
            <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
              {grossExposurePct.toFixed(1)}%
            </div>
            <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-1">
              持仓市值 ${totalNotional.toLocaleString('en-US', { maximumFractionDigits: 0 })} / 总权益 $
              {effectiveEquityUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-400">
              {useLiveMetrics ? '当前持仓浮盈亏 vs 熔断红线' : '当日盈亏 vs 熔断红线'}
            </div>
            <div
              className={`text-xl font-bold font-mono tabular-nums mt-1 ${
                effectivePnlPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {effectivePnlPct >= 0 ? '+' : ''}
              {effectivePnlPct.toFixed(2)}%
            </div>
            <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-1">
              {useLiveMetrics
                ? `未实现 ${liveUnrealizedPnlUsd >= 0 ? '+' : '-'}$${Math.abs(liveUnrealizedPnlUsd).toFixed(2)} · `
                : ''}
              {riskConfig.maxDailyDrawdownPct > 0
                ? `日内熔断线 -${riskConfig.maxDailyDrawdownPct.toFixed(1)}%`
                : '日内熔断：已关闭'}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-400">并发持仓标的</div>
            <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
              {activePositionCount} / {riskConfig.maxOpenPositions > 0 ? riskConfig.maxOpenPositions : '不限'}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              单标的上限 {riskConfig.maxPositionPct > 0 ? `${riskConfig.maxPositionPct}%` : '不限'} · 总杠杆{' '}
              {(riskConfig.maxEffectiveLeverage ?? 3) > 0 ? `${riskConfig.maxEffectiveLeverage ?? 3}x` : '不限'}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-400">风控网关状态</div>
            <div
              className={`text-xl font-bold mt-1 flex items-center gap-2 ${
                circuitBreakerTripped ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {circuitBreakerTripped ? (
                <>
                  <AlertOctagon className="h-5 w-5" />
                  <span>熔断锁定</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="h-5 w-5" />
                  <span>正常守卫</span>
                </>
              )}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              单笔上限 {riskConfig.maxOrderNotionalUsdt > 0 ? `$${riskConfig.maxOrderNotionalUsdt.toLocaleString('en-US')}` : '不限制'}
            </div>
          </div>
        </div>

        {/* Rules Form + Audit Log */}
        <div className="grid grid-cols-1 lg:grid-cols-[400px_minmax(0,1fr)] gap-6">
          <form
            onSubmit={handleSubmit}
            className="border border-[#1E2636] rounded bg-[#0F1522] p-5 space-y-4 h-fit"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">事前风控规则参数</h2>
              <span className="text-[10px] text-slate-500">0 = 不限制</span>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => handleApplyPreset('STANDARD', '保守稳健 (3x)')}
                className="px-2 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] hover:border-blue-500/60 text-[11px] text-neutral-200 cursor-pointer transition-colors"
              >
                稳健 3x
              </button>
              <button
                type="button"
                onClick={() => handleApplyPreset('LEVERAGED', '进取杠杆 (10x)')}
                className="px-2 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] hover:border-blue-500/60 text-[11px] text-amber-300 cursor-pointer transition-colors"
              >
                进取 10x
              </button>
              <button
                type="button"
                onClick={() => handleApplyPreset('UNRESTRICTED', '自由不限')}
                className="px-2 py-1.5 rounded bg-[#0B0F17] border border-[#232E42] hover:border-blue-500/60 text-[11px] text-emerald-300 cursor-pointer transition-colors"
              >
                自由不限
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label htmlFor="risk-max-eff-lev" className="block text-xs text-slate-400">
                    合约总杠杆 (x · 0=不限)
                  </label>
                  <input
                    id="risk-max-eff-lev"
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    value={draft.maxEffectiveLeverage ?? 3}
                    onChange={(e) => {
                      setDraft((d) => ({ ...d, maxEffectiveLeverage: Math.max(0, Number(e.target.value) || 0) }));
                      setNotice(null);
                    }}
                    className="w-full px-3 py-2 rounded bg-[#0B0F17] border border-[#232E42] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="risk-max-single-sl" className="block text-xs text-slate-400">
                    单笔止损风险 % (0=不限)
                  </label>
                  <input
                    id="risk-max-single-sl"
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    value={draft.maxSingleTradeRiskPct ?? 1.5}
                    onChange={(e) => {
                      setDraft((d) => ({ ...d, maxSingleTradeRiskPct: Math.max(0, Number(e.target.value) || 0) }));
                      setNotice(null);
                    }}
                    className="w-full px-3 py-2 rounded bg-[#0B0F17] border border-[#232E42] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="risk-max-notional" className="block text-xs text-slate-400">
                  单笔下单金额上限 (USDT · 0=不限)
                </label>
                <input
                  id="risk-max-notional"
                  type="number"
                  min={0}
                  step={500}
                  value={draft.maxOrderNotionalUsdt}
                  onChange={(e) => {
                    setDraft((d) => ({ ...d, maxOrderNotionalUsdt: Math.max(0, Number(e.target.value) || 0) }));
                    setNotice(null);
                  }}
                  className="w-full px-3 py-2 rounded bg-[#0B0F17] border border-[#232E42] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="risk-max-pos-pct" className="block text-xs text-slate-400">
                  单标的最高仓位占比 (% · 0=不限)
                </label>
                <input
                  id="risk-max-pos-pct"
                  type="number"
                  min={0}
                  max={500}
                  value={draft.maxPositionPct}
                  onChange={(e) => {
                    setDraft((d) => ({ ...d, maxPositionPct: Math.max(0, Number(e.target.value) || 0) }));
                    setNotice(null);
                  }}
                  className="w-full px-3 py-2 rounded bg-[#0B0F17] border border-[#232E42] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="risk-max-dd" className="block text-xs text-slate-400">
                  单日最大回撤熔断阈值 (% · 0=关闭)
                </label>
                <input
                  id="risk-max-dd"
                  type="number"
                  step="0.5"
                  min={0}
                  max={100}
                  value={draft.maxDailyDrawdownPct}
                  onChange={(e) => {
                    setDraft((d) => ({ ...d, maxDailyDrawdownPct: Math.max(0, Number(e.target.value) || 0) }));
                    setNotice(null);
                  }}
                  className="w-full px-3 py-2 rounded bg-[#0B0F17] border border-[#232E42] text-sm font-mono tabular-nums text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="space-y-1">
                  <label htmlFor="risk-max-open" className="block text-xs text-slate-400">
                    最大持仓数 (0=不限)
                  </label>
                  <input
                    id="risk-max-open"
                    type="number"
                    min={0}
                    max={100}
                    value={draft.maxOpenPositions}
                    onChange={(e) => {
                      setDraft((d) => ({ ...d, maxOpenPositions: Math.max(0, Number(e.target.value) || 0) }));
                      setNotice(null);
                    }}
                    className="w-full px-2.5 py-2 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="risk-default-sl" className="block text-xs text-slate-400">
                    默认止损 %
                  </label>
                  <input
                    id="risk-default-sl"
                    type="number"
                    step="0.5"
                    min={0.5}
                    max={30}
                    value={draft.defaultStopLossPct}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, defaultStopLossPct: Number(e.target.value) }))
                    }
                    className="w-full px-2.5 py-2 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="risk-default-tp" className="block text-xs text-slate-400">
                    默认止盈 %
                  </label>
                  <input
                    id="risk-default-tp"
                    type="number"
                    step="0.5"
                    min={1}
                    max={100}
                    value={draft.defaultTakeProfitPct}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, defaultTakeProfitPct: Number(e.target.value) }))
                    }
                    className="w-full px-2.5 py-2 rounded bg-[#0B0F17] border border-[#232E42] text-xs font-mono tabular-nums text-white"
                  />
                </div>
              </div>
            </div>

            {error && (
              <div role="alert" className="p-2.5 rounded bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                {error}
              </div>
            )}

            {notice && (
              <div role="status" className="p-2.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300">
                {notice}
              </div>
            )}

            <button
              type="submit"
              className="w-full py-2 px-4 rounded bg-[#2563EB] hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Save className="h-3.5 w-3.5" />
              <span>保存风控规则</span>
            </button>
          </form>

          {/* Risk Audit Log */}
          <div className="border border-[#1E2636] rounded bg-[#0F1522] flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#1E2636] flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-white">风控拦截与审计日志</h2>
              <div className="flex items-center gap-1 bg-[#0B0F17] p-0.5 rounded border border-[#1E2636]">
                {(
                  [
                    ['ALL', '全部'],
                    ['BLOCK', '拦截与预警'],
                    ['INFO', '放行记录'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    className={`px-2.5 py-1 rounded text-xs transition-colors ${
                      filter === key
                        ? 'bg-[#2563EB] text-white font-medium'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="divide-y divide-[#182133] max-h-[440px] overflow-y-auto">
              {filteredEvents.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  当前筛选条件下暂无风控日志记录。
                </div>
              ) : (
                filteredEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="px-5 py-3 flex items-start justify-between gap-4 text-xs hover:bg-[#131B2B]"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={
                            ev.severity === 'BLOCK'
                              ? 'text-rose-400 font-semibold'
                              : ev.severity === 'WARN'
                                ? 'text-amber-400 font-semibold'
                                : 'text-emerald-400 font-medium'
                          }
                        >
                          {ev.severity === 'BLOCK'
                            ? '拦截拒绝'
                            : ev.severity === 'WARN'
                              ? '风险预警'
                              : '校验放行'}
                        </span>
                        <span className="text-neutral-500">·</span>
                        <span className="font-mono text-neutral-200">{ev.symbol}</span>
                        <span className="text-neutral-500">·</span>
                        <span className="font-mono text-neutral-400">{ev.rule}</span>
                      </div>
                      <p className="text-neutral-300 leading-relaxed">{ev.detail}</p>
                    </div>
                    <span className="font-mono text-slate-500 shrink-0 tabular-nums">
                      {new Date(ev.timestamp * 1000).toLocaleTimeString('zh-CN', {
                        hour12: false,
                      })}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
