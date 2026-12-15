import React, { useEffect, useMemo, useState } from 'react';
import { ShieldCheck, Sparkles, Target, X } from 'lucide-react';
import { STRATEGY_MODE_LABELS } from '../quant/backtest.ts';
import {
  SHORT_STRATEGY_LABELS,
  createTradeProvenanceRecord,
} from '../quant/provenance.ts';
import type {
  ExchangeId,
  ExecutionMode,
  MarketType,
  StrategyMode,
  SymbolId,
  Timeframe,
  TradeStrategyProvenance,
} from '../quant/types.ts';

export interface BindStrategyTarget {
  symbol: SymbolId;
  venueId: ExchangeId;
  executionMode: ExecutionMode;
  marketType: MarketType;
  positionSide: 'LONG' | 'SHORT';
  entryPrice: number;
  quantity: number;
  leverage?: number;
  exchangeOrderId?: string;
  clientOrderId?: string;
  isOpenOrder?: boolean;
  existingProvenance?: TradeStrategyProvenance | null;
}

interface BindStrategyModalProps {
  target: BindStrategyTarget | null;
  defaultTimeframe: Timeframe;
  defaultStrategyMode: StrategyMode;
  onClose: () => void;
  onSave: (record: TradeStrategyProvenance) => Promise<void> | void;
}

const TIMEFRAME_OPTIONS: Timeframe[] = ['5m', '15m', '1h', '4h', '1d'];
const STRATEGY_OPTIONS: StrategyMode[] = [
  'MA_ONLY',
  'ICT_PRICE_ACTION',
  'MA_ICT_CONFLUENCE',
  'SWING_VOL_TREND',
  'INTRADAY_ICT_SNIPER',
  'ORB_VWAP',
  'CONNORS_RSI2',
  'EWMAC_VOL_TARGET',
];

const QUICK_REASONS: Record<'LONG' | 'SHORT', string[]> = {
  LONG: [
    '大周期偏多回踩支撑/FVG 企稳低吸',
    '均线多头排列 + 放量突破前高结构',
    '扫流动性插针回收后顺势做多',
  ],
  SHORT: [
    '大周期偏空反弹至阻力/空头 OB 承压',
    '均线空头死叉 + 跌破关键结构位做空',
    '冲高扫流动性假突破后回落做空',
  ],
};

function fmtInput(value: number | undefined | null): string {
  if (!value || !Number.isFinite(value) || value <= 0) return '';
  if (value >= 1000) return value.toFixed(2);
  if (value >= 10) return value.toFixed(3);
  return value.toFixed(4);
}

export const BindStrategyModal: React.FC<BindStrategyModalProps> = ({
  target,
  defaultTimeframe,
  defaultStrategyMode,
  onClose,
  onSave,
}) => {
  const existing = target?.existingProvenance ?? null;
  const [boundTimeframe, setBoundTimeframe] = useState<Timeframe>(
    existing?.boundTimeframe ?? defaultTimeframe
  );
  const [strategyMode, setStrategyMode] = useState<StrategyMode>(
    existing?.strategyMode ?? defaultStrategyMode
  );
  const [entryReason, setEntryReason] = useState<string>(
    existing?.entryReasonSummary ?? ''
  );
  const [slInput, setSlInput] = useState<string>(fmtInput(existing?.plannedStopLoss));
  const [tp1Input, setTp1Input] = useState<string>(fmtInput(existing?.plannedTp1));
  const [tp2Input, setTp2Input] = useState<string>(fmtInput(existing?.plannedTp2));
  const [invInput, setInvInput] = useState<string>(fmtInput(existing?.invalidationPrice));
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    const prev = target.existingProvenance ?? null;
    setBoundTimeframe(prev?.boundTimeframe ?? defaultTimeframe);
    setStrategyMode(prev?.strategyMode ?? defaultStrategyMode);
    setEntryReason(
      prev?.entryReasonSummary ??
        (target.positionSide === 'LONG'
          ? `手动补绑监护 · ${defaultTimeframe} 顺势看多结构`
          : `手动补绑监护 · ${defaultTimeframe} 顺势看空结构`)
    );
    setSlInput(fmtInput(prev?.plannedStopLoss));
    setTp1Input(fmtInput(prev?.plannedTp1));
    setTp2Input(fmtInput(prev?.plannedTp2));
    setInvInput(fmtInput(prev?.invalidationPrice));
    setErrorMsg(null);
  }, [target, defaultTimeframe, defaultStrategyMode]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  const parsedStats = useMemo(() => {
    if (!target) return { riskUsd: null as number | null, rr: null as number | null };
    const entry = target.entryPrice;
    const sl = Number(slInput);
    const tp1 = Number(tp1Input);
    const riskDist =
      Number.isFinite(sl) && sl > 0 && entry > 0 ? Math.abs(entry - sl) : 0;
    const rewardDist =
      Number.isFinite(tp1) && tp1 > 0 && entry > 0 ? Math.abs(tp1 - entry) : 0;
    return {
      riskUsd: riskDist > 0 ? Number((riskDist * target.quantity).toFixed(2)) : null,
      rr: riskDist > 1e-8 && rewardDist > 0 ? Number((rewardDist / riskDist).toFixed(2)) : null,
    };
  }, [target, slInput, tp1Input]);

  if (!target) return null;

  const isLong = target.positionSide === 'LONG';

  const applyQuickLevels = (slPct: number, tp1Pct: number, tp2Pct: number) => {
    const px = target.entryPrice;
    if (!Number.isFinite(px) || px <= 0) return;
    const sl = isLong ? px * (1 - slPct) : px * (1 + slPct);
    const tp1 = isLong ? px * (1 + tp1Pct) : px * (1 - tp1Pct);
    const tp2 = isLong ? px * (1 + tp2Pct) : px * (1 - tp2Pct);
    setSlInput(fmtInput(sl));
    setTp1Input(fmtInput(tp1));
    setTp2Input(fmtInput(tp2));
    if (target.isOpenOrder) {
      setInvInput(fmtInput(sl));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const sl = Number(slInput);
    const tp1 = Number(tp1Input);
    const tp2 = Number(tp2Input);
    const inv = Number(invInput);

    if (slInput.trim() && (!Number.isFinite(sl) || sl <= 0)) {
      setErrorMsg('止损价必须为大于 0 的有效数字。');
      return;
    }
    if (slInput.trim() && target.entryPrice > 0) {
      if (isLong && sl >= target.entryPrice) {
        setErrorMsg('做多头寸的止损价应低于开仓/委托均价。');
        return;
      }
      if (!isLong && sl <= target.entryPrice) {
        setErrorMsg('做空头寸的止损价应高于开仓/委托均价。');
        return;
      }
    }

    const record = createTradeProvenanceRecord({
      symbol: target.symbol,
      executionMode: target.executionMode,
      marketType: target.marketType,
      positionSide: target.positionSide,
      quantity: target.quantity,
      leverage: target.leverage,
      strategyMode,
      boundTimeframe,
      strategyParamsSnapshot: existing?.strategyParamsSnapshot ?? {},
      entryReasonSummary:
        entryReason.trim() ||
        `手动补绑 ${boundTimeframe} · ${SHORT_STRATEGY_LABELS[strategyMode]} 监护`,
      plannedEntryPrice: target.entryPrice,
      filledEntryPrice: target.isOpenOrder ? undefined : target.entryPrice,
      plannedStopLoss: Number.isFinite(sl) && sl > 0 ? sl : undefined,
      plannedTp1: Number.isFinite(tp1) && tp1 > 0 ? tp1 : undefined,
      plannedTp2: Number.isFinite(tp2) && tp2 > 0 ? tp2 : undefined,
      invalidationPrice: Number.isFinite(inv) && inv > 0 ? inv : undefined,
      exchangeOrderId: target.exchangeOrderId ?? existing?.exchangeOrderId,
      clientOrderId: target.clientOrderId ?? existing?.clientOrderId,
      status: target.isOpenOrder ? 'OPEN' : 'ACTIVE',
      origin: existing?.origin ?? 'MANUAL_BIND',
    });

    const finalRecord: TradeStrategyProvenance = existing
      ? {
          ...record,
          id: existing.id,
          createdAt: existing.createdAt,
        }
      : record;

    try {
      setSaving(true);
      await onSave(finalRecord);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存监护策略失败，请稍后重试。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bind-strategy-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--qd-border)] bg-[var(--qd-surface)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--qd-border)]">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-xl bg-[var(--qd-accent-soft)] text-[var(--qd-accent)] flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h3
                id="bind-strategy-modal-title"
                className="text-sm font-semibold text-[var(--qd-text)]"
              >
                {existing ? '更新监护策略烙印' : '绑定原策略实时监护'}
              </h3>
              <p className="text-[11px] text-[var(--qd-text-muted)]">
                锁定开仓周期与策略规则，系统将独立拉取该周期 K 线持续评估是否失效
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭绑定策略弹窗"
            className="p-1.5 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-elevated)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Target position/order context strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--qd-surface-elevated)]/70 border border-[var(--qd-border)] px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-semibold text-[var(--qd-text)]">
                {target.symbol}
              </span>
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                  isLong
                    ? 'bg-emerald-500/15 text-emerald-500'
                    : 'bg-rose-500/15 text-rose-500'
                }`}
              >
                {target.marketType === 'FUTURES'
                  ? `${isLong ? '做多' : '做空'}${target.leverage ? ` ${target.leverage}x` : ''}`
                  : isLong
                    ? '现货持仓'
                    : '卖出挂单'}
              </span>
              <span className="text-[11px] text-[var(--qd-text-muted)]">
                {target.isOpenOrder ? '活跃挂单' : '持仓头寸'}
              </span>
            </div>
            <div className="font-mono tabular-nums text-xs text-[var(--qd-text-secondary)]">
              均价 <span className="text-[var(--qd-text)] font-semibold">{fmtInput(target.entryPrice)}</span>
              {' · '}
              数量 <span className="text-[var(--qd-text)]">{target.quantity}</span>
            </div>
          </div>

          {/* Timeframe + Strategy */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-[11px] font-medium text-[var(--qd-text-secondary)] mb-1.5">
                锁死监护周期 (Bound Timeframe)
              </label>
              <div className="grid grid-cols-5 gap-1">
                {TIMEFRAME_OPTIONS.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setBoundTimeframe(tf)}
                    className={`py-1.5 rounded-lg font-mono text-xs font-medium border transition-colors ${
                      boundTimeframe === tf
                        ? 'bg-[var(--qd-accent)] text-white border-[var(--qd-accent)]'
                        : 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] border-[var(--qd-border)] hover:text-[var(--qd-text)]'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label
                htmlFor="bind-strategy-mode-select"
                className="block text-[11px] font-medium text-[var(--qd-text-secondary)] mb-1.5"
              >
                原开仓策略 (Strategy)
              </label>
              <select
                id="bind-strategy-mode-select"
                value={strategyMode}
                onChange={(e) => setStrategyMode(e.target.value as StrategyMode)}
                className="w-full h-[34px] rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] px-2.5 text-xs text-[var(--qd-text)] focus:outline-none focus:border-[var(--qd-accent)]"
              >
                {STRATEGY_OPTIONS.map((mode) => (
                  <option key={mode} value={mode}>
                    {SHORT_STRATEGY_LABELS[mode]} · {STRATEGY_MODE_LABELS[mode]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Entry reason */}
          <div>
            <label
              htmlFor="bind-entry-reason"
              className="block text-[11px] font-medium text-[var(--qd-text-secondary)] mb-1.5"
            >
              开仓逻辑摘要（复盘与失效对比依据）
            </label>
            <input
              id="bind-entry-reason"
              type="text"
              value={entryReason}
              onChange={(e) => setEntryReason(e.target.value)}
              maxLength={160}
              placeholder="例如：15m 双均线多头回踩 FVG 企稳低吸"
              className="w-full rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] px-3 py-2 text-xs text-[var(--qd-text)] placeholder:text-[var(--qd-text-muted)] focus:outline-none focus:border-[var(--qd-accent)]"
            />
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {QUICK_REASONS[target.positionSide].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setEntryReason(preset)}
                  className="text-[10px] px-2 py-0.5 rounded-md bg-[var(--qd-surface-elevated)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] border border-[var(--qd-border)] transition-colors"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {/* Risk levels */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--qd-text-secondary)] flex items-center gap-1">
                <Target className="w-3.5 h-3.5 text-[var(--qd-accent)]" />
                原定止损 / 止盈计划（用于图上还原与破位报警）
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => applyQuickLevels(0.02, 0.03, 0.06)}
                  className="text-[10px] px-2 py-0.5 rounded-md border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                >
                  快填 2%/3%/6%
                </button>
                <button
                  type="button"
                  onClick={() => applyQuickLevels(0.03, 0.05, 0.1)}
                  className="text-[10px] px-2 py-0.5 rounded-md border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                >
                  波段 3%/5%/10%
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label className="block text-[10px] text-rose-400 mb-1">参考止损 (SL)</label>
                <input
                  type="number"
                  step="any"
                  value={slInput}
                  onChange={(e) => setSlInput(e.target.value)}
                  placeholder="必填推荐"
                  className="w-full rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] px-2.5 py-1.5 font-mono tabular-nums text-xs text-[var(--qd-text)] focus:outline-none focus:border-rose-400"
                />
              </div>
              <div>
                <label className="block text-[10px] text-emerald-400 mb-1">第一止盈 (TP1)</label>
                <input
                  type="number"
                  step="any"
                  value={tp1Input}
                  onChange={(e) => setTp1Input(e.target.value)}
                  placeholder="可选"
                  className="w-full rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] px-2.5 py-1.5 font-mono tabular-nums text-xs text-[var(--qd-text)] focus:outline-none focus:border-emerald-400"
                />
              </div>
              <div>
                <label className="block text-[10px] text-emerald-400 mb-1">第二止盈 (TP2)</label>
                <input
                  type="number"
                  step="any"
                  value={tp2Input}
                  onChange={(e) => setTp2Input(e.target.value)}
                  placeholder="可选"
                  className="w-full rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] px-2.5 py-1.5 font-mono tabular-nums text-xs text-[var(--qd-text)] focus:outline-none focus:border-emerald-400"
                />
              </div>
              <div>
                <label className="block text-[10px] text-amber-400 mb-1">作废线 (Inv)</label>
                <input
                  type="number"
                  step="any"
                  value={invInput}
                  onChange={(e) => setInvInput(e.target.value)}
                  placeholder="默认同 SL"
                  className="w-full rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] px-2.5 py-1.5 font-mono tabular-nums text-xs text-[var(--qd-text)] focus:outline-none focus:border-amber-400"
                />
              </div>
            </div>

            {(parsedStats.riskUsd !== null || parsedStats.rr !== null) && (
              <div className="flex items-center justify-between text-[11px] px-3 py-1.5 rounded-lg bg-[var(--qd-surface-elevated)]/60 text-[var(--qd-text-secondary)]">
                <span className="flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-[var(--qd-accent)]" />
                  计划风险估算
                </span>
                <span className="font-mono tabular-nums">
                  {parsedStats.riskUsd !== null ? `预计最大亏损 -$${parsedStats.riskUsd.toFixed(2)}` : ''}
                  {parsedStats.riskUsd !== null && parsedStats.rr !== null ? ' · ' : ''}
                  {parsedStats.rr !== null ? `计划盈亏比 1 : ${parsedStats.rr.toFixed(2)}` : ''}
                </span>
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-2">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--qd-border)]">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-xs font-medium text-[var(--qd-text-secondary)] hover:bg-[var(--qd-surface-elevated)] transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--qd-accent)] text-white hover:opacity-95 disabled:opacity-50 transition-opacity"
            >
              {saving ? '保存中…' : existing ? '保存更新' : '确认绑定监护'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
