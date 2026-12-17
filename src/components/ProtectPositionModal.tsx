import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { ExchangeId, SymbolId } from '../quant/types.ts';

export interface ProtectPositionTarget {
  venueId: ExchangeId;
  symbol: SymbolId;
  positionSide: 'LONG' | 'SHORT';
  quantity: number;
  leverage?: number;
  entryPrice: number;
  markPrice: number;
  accountEquityUsd?: number;
  suggestedStopLoss?: number | null;
  suggestedTakeProfit?: number | null;
  provenanceId?: string;
  planId?: string;
}

export interface ProtectPositionResult {
  ok: boolean;
  venueId: ExchangeId;
  symbol: SymbolId;
  stopLossOrderId?: string;
  takeProfitOrderId?: string;
  warnings?: string[];
  message: string;
}

interface ProtectPositionModalProps {
  target: ProtectPositionTarget | null;
  onClose: () => void;
  onProtected: (result: ProtectPositionResult) => void;
}

function fmtInput(value: number | undefined | null): string {
  if (!value || !Number.isFinite(value) || value <= 0) return '';
  if (value >= 1000) return value.toFixed(2);
  if (value >= 10) return value.toFixed(3);
  return value.toFixed(4);
}

export const ProtectPositionModal: React.FC<ProtectPositionModalProps> = ({
  target,
  onClose,
  onProtected,
}) => {
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');
  const [closePositionMode, setClosePositionMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    const isLong = target.positionSide === 'LONG';
    const mark = target.markPrice > 0 ? target.markPrice : target.entryPrice;
    const suggestedSl =
      target.suggestedStopLoss &&
      target.suggestedStopLoss > 0 &&
      (isLong ? target.suggestedStopLoss < mark * 0.9995 : target.suggestedStopLoss > mark * 1.0005)
        ? target.suggestedStopLoss
        : null;
    const suggestedTp =
      target.suggestedTakeProfit &&
      target.suggestedTakeProfit > 0 &&
      (isLong ? target.suggestedTakeProfit > mark * 1.0005 : target.suggestedTakeProfit < mark * 0.9995)
        ? target.suggestedTakeProfit
        : null;
    setSlInput(suggestedSl ? fmtInput(suggestedSl) : '');
    setTpInput(suggestedTp ? fmtInput(suggestedTp) : '');
    setClosePositionMode(false);
    setServerError(null);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, submitting, onClose]);

  const validation = useMemo(() => {
    if (!target) {
      return {
        valid: false,
        error: null as string | null,
        slNum: undefined as number | undefined,
        tpNum: undefined as number | undefined,
        slPnlUsd: null as number | null,
        slEquityPct: null as number | null,
        tpPnlUsd: null as number | null,
        tpEquityPct: null as number | null,
      };
    }
    const isLong = target.positionSide === 'LONG';
    const mark = target.markPrice > 0 ? target.markPrice : target.entryPrice;
    const slRaw = slInput.trim();
    const tpRaw = tpInput.trim();
    const slNum = slRaw !== '' ? Number(slRaw) : undefined;
    const tpNum = tpRaw !== '' ? Number(tpRaw) : undefined;

    if (slNum === undefined && tpNum === undefined) {
      return {
        valid: false,
        error: null,
        slNum,
        tpNum,
        slPnlUsd: null,
        slEquityPct: null,
        tpPnlUsd: null,
        tpEquityPct: null,
      };
    }
    if (slNum !== undefined && (!Number.isFinite(slNum) || slNum <= 0)) {
      return {
        valid: false,
        error: '止损触发价必须为大于 0 的有效数字。',
        slNum,
        tpNum,
        slPnlUsd: null,
        slEquityPct: null,
        tpPnlUsd: null,
        tpEquityPct: null,
      };
    }
    if (tpNum !== undefined && (!Number.isFinite(tpNum) || tpNum <= 0)) {
      return {
        valid: false,
        error: '止盈触发价必须为大于 0 的有效数字。',
        slNum,
        tpNum,
        slPnlUsd: null,
        slEquityPct: null,
        tpPnlUsd: null,
        tpEquityPct: null,
      };
    }

    if (isLong) {
      if (slNum !== undefined && slNum >= mark * 0.9995) {
        return {
          valid: false,
          error: `做多止损触发价 ($${fmtInput(slNum)}) 必须严格低于当前市价 ($${fmtInput(mark)})，否则会立刻市价平仓！`,
          slNum,
          tpNum,
          slPnlUsd: null,
          slEquityPct: null,
          tpPnlUsd: null,
          tpEquityPct: null,
        };
      }
      if (tpNum !== undefined && tpNum <= mark * 1.0005) {
        return {
          valid: false,
          error: `做多止盈触发价 ($${fmtInput(tpNum)}) 必须严格高于当前市价 ($${fmtInput(mark)})。`,
          slNum,
          tpNum,
          slPnlUsd: null,
          slEquityPct: null,
          tpPnlUsd: null,
          tpEquityPct: null,
        };
      }
    } else {
      if (slNum !== undefined && slNum <= mark * 1.0005) {
        return {
          valid: false,
          error: `做空止损触发价 ($${fmtInput(slNum)}) 必须严格高于当前市价 ($${fmtInput(mark)})，否则会立刻市价平仓！`,
          slNum,
          tpNum,
          slPnlUsd: null,
          slEquityPct: null,
          tpPnlUsd: null,
          tpEquityPct: null,
        };
      }
      if (tpNum !== undefined && tpNum >= mark * 0.9995) {
        return {
          valid: false,
          error: `做空止盈触发价 ($${fmtInput(tpNum)}) 必须严格低于当前市价 ($${fmtInput(mark)})。`,
          slNum,
          tpNum,
          slPnlUsd: null,
          slEquityPct: null,
          tpPnlUsd: null,
          tpEquityPct: null,
        };
      }
    }

    const eq = target.accountEquityUsd && target.accountEquityUsd > 0 ? target.accountEquityUsd : null;
    const slPnlUsd =
      slNum !== undefined
        ? Number(((isLong ? slNum - target.entryPrice : target.entryPrice - slNum) * target.quantity).toFixed(2))
        : null;
    const tpPnlUsd =
      tpNum !== undefined
        ? Number(((isLong ? tpNum - target.entryPrice : target.entryPrice - tpNum) * target.quantity).toFixed(2))
        : null;

    return {
      valid: true,
      error: null,
      slNum,
      tpNum,
      slPnlUsd,
      slEquityPct: slPnlUsd !== null && eq ? Number(((slPnlUsd / eq) * 100).toFixed(2)) : null,
      tpPnlUsd,
      tpEquityPct: tpPnlUsd !== null && eq ? Number(((tpPnlUsd / eq) * 100).toFixed(2)) : null,
    };
  }, [target, slInput, tpInput]);

  if (!target) return null;

  const isLong = target.positionSide === 'LONG';
  const mark = target.markPrice > 0 ? target.markPrice : target.entryPrice;
  const inProfitForBreakeven = isLong
    ? mark > target.entryPrice * 1.002
    : mark < target.entryPrice * 0.998;
  const inDrawdownForCostExit = isLong
    ? target.entryPrice > mark * 1.002
    : target.entryPrice < mark * 0.998;

  const applySlPct = (pct: number) => {
    const px = isLong ? mark * (1 - pct) : mark * (1 + pct);
    setSlInput(fmtInput(px));
    setServerError(null);
  };

  const applyBreakevenSl = () => {
    const px = isLong ? target.entryPrice * 1.0015 : target.entryPrice * 0.9985;
    setSlInput(fmtInput(px));
    setServerError(null);
  };

  const applyTpPct = (pct: number) => {
    const px = isLong ? mark * (1 + pct) : mark * (1 - pct);
    setTpInput(fmtInput(px));
    setServerError(null);
  };

  const applyCostTp = () => {
    setTpInput(fmtInput(target.entryPrice));
    setServerError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validation.valid || submitting) return;
    setServerError(null);
    setSubmitting(true);
    try {
      const resp = await fetch('/api/orders/protect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId: target.venueId,
          symbol: target.symbol,
          positionSide: target.positionSide,
          quantity: target.quantity,
          markPrice: mark,
          stopLossPrice: validation.slNum ?? null,
          takeProfitPrice: validation.tpNum ?? null,
          provenanceId: target.provenanceId,
          planId: target.planId,
          closePosition: closePositionMode,
        }),
      });
      const json = (await resp.json()) as ProtectPositionResult;
      if (!resp.ok || !json.ok) {
        setServerError(json.message || '提交保护条件单失败，请检查交易所连接状态。');
        return;
      }
      onProtected(json);
      onClose();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : '网络异常，提交条件保护单失败。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="protect-position-modal-title"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--qd-border)] bg-[var(--qd-surface)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--qd-border)]">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h3
                id="protect-position-modal-title"
                className="text-sm font-semibold text-[var(--qd-text)]"
              >
                持仓条件止盈 / 止损保护 (Algo Order API)
              </h3>
              <p className="text-[11px] text-[var(--qd-text-muted)]">
                通过 Binance Algo 条件单接口直发 STOP_MARKET / TAKE_PROFIT_MARKET（触发前不成交）
              </p>
              <label className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-[var(--qd-text-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={closePositionMode}
                  onChange={(e) => setClosePositionMode(e.target.checked)}
                  className="rounded border-[var(--qd-border)]"
                />
                <span>使用整仓保护 (closePosition=true，默认按当前持仓数量 reduceOnly=true)</span>
              </label>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="关闭保护单弹窗"
            className="p-1.5 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-elevated)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Position context card */}
          <div className="rounded-xl bg-[var(--qd-surface-elevated)]/75 border border-[var(--qd-border)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-semibold text-[var(--qd-text)]">
                {target.symbol}
              </span>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                  isLong
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-rose-500/15 text-rose-400'
                }`}
              >
                {isLong ? '做多' : '做空'}
                {target.leverage ? ` ${target.leverage}x` : ''}
              </span>
              <span className="font-mono text-xs text-[var(--qd-text-secondary)]">
                数量 {target.quantity}
              </span>
            </div>
            <div className="font-mono tabular-nums text-xs text-[var(--qd-text-secondary)] flex items-center gap-3">
              <span>
                均价 <strong className="text-[var(--qd-text)]">${fmtInput(target.entryPrice)}</strong>
              </span>
              <span>
                现价 <strong className="text-sky-400">${fmtInput(mark)}</strong>
              </span>
            </div>
          </div>

          {/* Stop-Loss input */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="protect-sl-input"
                className="text-xs font-medium text-rose-400 flex items-center gap-1"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                止损触发价 (STOP_MARKET · 只减仓)
              </label>
              <div className="flex items-center gap-1">
                {inProfitForBreakeven && (
                  <button
                    type="button"
                    onClick={applyBreakevenSl}
                    className="text-[10px] px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/35 hover:bg-emerald-500/25 font-medium"
                  >
                    保本 +0.15%
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => applySlPct(0.015)}
                  className="text-[10px] px-2 py-0.5 rounded-md border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                >
                  {isLong ? '-1.5%' : '+1.5%'}
                </button>
                <button
                  type="button"
                  onClick={() => applySlPct(0.025)}
                  className="text-[10px] px-2 py-0.5 rounded-md border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                >
                  {isLong ? '-2.5%' : '+2.5%'}
                </button>
                <button
                  type="button"
                  onClick={() => applySlPct(0.04)}
                  className="text-[10px] px-2 py-0.5 rounded-md border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                >
                  {isLong ? '-4%' : '+4%'}
                </button>
              </div>
            </div>
            <input
              id="protect-sl-input"
              type="number"
              step="any"
              value={slInput}
              onChange={(e) => {
                setSlInput(e.target.value);
                setServerError(null);
              }}
              placeholder={
                isLong
                  ? `必须严格低于当前市价 ${fmtInput(mark)}`
                  : `必须严格高于当前市价 ${fmtInput(mark)}`
              }
              className="w-full rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] px-3 py-2 font-mono tabular-nums text-sm text-[var(--qd-text)] focus:outline-none focus:border-rose-400"
            />
          </div>

          {/* Take-Profit input */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="protect-tp-input"
                className="text-xs font-medium text-emerald-400 flex items-center gap-1"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                止盈触发价 (TAKE_PROFIT_MARKET · 可选)
              </label>
              <div className="flex items-center gap-1">
                {inDrawdownForCostExit && (
                  <button
                    type="button"
                    onClick={applyCostTp}
                    className="text-[10px] px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-400 border border-sky-500/35 hover:bg-sky-500/25 font-medium"
                  >
                    回本出局
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => applyTpPct(0.02)}
                  className="text-[10px] px-2 py-0.5 rounded-md border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                >
                  {isLong ? '+2%' : '-2%'}
                </button>
                <button
                  type="button"
                  onClick={() => applyTpPct(0.04)}
                  className="text-[10px] px-2 py-0.5 rounded-md border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                >
                  {isLong ? '+4%' : '-4%'}
                </button>
                <button
                  type="button"
                  onClick={() => applyTpPct(0.06)}
                  className="text-[10px] px-2 py-0.5 rounded-md border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                >
                  {isLong ? '+6%' : '-6%'}
                </button>
              </div>
            </div>
            <input
              id="protect-tp-input"
              type="number"
              step="any"
              value={tpInput}
              onChange={(e) => {
                setTpInput(e.target.value);
                setServerError(null);
              }}
              placeholder={
                isLong
                  ? `必须严格高于当前市价 ${fmtInput(mark)}（可留空只挂止损）`
                  : `必须严格低于当前市价 ${fmtInput(mark)}（可留空只挂止损）`
              }
              className="w-full rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] px-3 py-2 font-mono tabular-nums text-sm text-[var(--qd-text)] focus:outline-none focus:border-emerald-400"
            />
          </div>

          {/* Live PnL simulation preview */}
          {(validation.slPnlUsd !== null || validation.tpPnlUsd !== null) && (
            <div className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)]/60 px-3.5 py-2.5 space-y-1.5 text-xs">
              {validation.slPnlUsd !== null && (
                <div className="flex items-center justify-between">
                  <span className="text-[var(--qd-text-secondary)]">触发止损预计盈亏</span>
                  <span
                    className={`font-mono tabular-nums font-semibold ${
                      validation.slPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {validation.slPnlUsd >= 0 ? '+' : '-'}${Math.abs(validation.slPnlUsd).toFixed(2)}
                    {validation.slEquityPct !== null
                      ? ` (${validation.slEquityPct >= 0 ? '+' : ''}${validation.slEquityPct.toFixed(2)}% 账户权益)`
                      : ''}
                  </span>
                </div>
              )}
              {validation.tpPnlUsd !== null && (
                <div className="flex items-center justify-between">
                  <span className="text-[var(--qd-text-secondary)]">触发止盈预计盈亏</span>
                  <span
                    className={`font-mono tabular-nums font-semibold ${
                      validation.tpPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {validation.tpPnlUsd >= 0 ? '+' : '-'}${Math.abs(validation.tpPnlUsd).toFixed(2)}
                    {validation.tpEquityPct !== null
                      ? ` (${validation.tpEquityPct >= 0 ? '+' : ''}${validation.tpEquityPct.toFixed(2)}% 账户权益)`
                      : ''}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Directional safety error / Server error */}
          {(validation.error || serverError) && (
            <div className="flex items-start gap-2 text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{validation.error ?? serverError}</span>
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-[var(--qd-border)]">
            <span className="text-[11px] text-[var(--qd-text-muted)]">
              通道：{target.venueId.toUpperCase()} 条件保护单 (reduceOnly)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg text-xs font-medium text-[var(--qd-text-secondary)] hover:bg-[var(--qd-surface-elevated)] transition-colors"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!validation.valid || submitting}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 text-neutral-950 hover:bg-amber-400 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
              >
                {submitting ? '正在发送条件单…' : '确认挂载条件保护单'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
