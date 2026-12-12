import { useState } from 'react';
import { ArrowLeftRight, Check, FlaskConical, RotateCcw, X } from 'lucide-react';
import type { WalletTransferDirection, WalletTransferResponse } from '../quant/types';

interface PaperSandboxHeaderProps {
  totalEquityUsdt: number;
  spotCashUsdt: number;
  futuresCashUsdt: number;
  positionCount: number;
  onExecutePaperTransfer: (params: {
    direction: WalletTransferDirection;
    amount: number;
  }) => Promise<WalletTransferResponse>;
  onResetPaperAccount: () => void;
}

const fmtUsd = (v: number) =>
  v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function PaperSandboxHeader({
  totalEquityUsdt,
  spotCashUsdt,
  futuresCashUsdt,
  positionCount,
  onExecutePaperTransfer,
  onResetPaperAccount,
}: PaperSandboxHeaderProps) {
  const [transferOpen, setTransferOpen] = useState(false);
  const [direction, setDirection] = useState<'MAIN_UMFUTURE' | 'UMFUTURE_MAIN'>('MAIN_UMFUTURE');
  const [amountInput, setAmountInput] = useState('5000');
  const [transferFeedback, setTransferFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetDoneMsg, setResetDoneMsg] = useState<string | null>(null);

  const sourceAvail = direction === 'MAIN_UMFUTURE' ? spotCashUsdt : futuresCashUsdt;

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferFeedback(null);
    const amount = Number(amountInput);
    if (!Number.isFinite(amount) || amount <= 0) {
      setTransferFeedback({ ok: false, text: '请输入大于 0 的模拟划转金额。' });
      return;
    }
    if (amount > sourceAvail + 1e-6) {
      setTransferFeedback({
        ok: false,
        text: `转出钱包可用不足（当前可用 $${fmtUsd(sourceAvail)}）。`,
      });
      return;
    }
    const res = await onExecutePaperTransfer({ direction, amount });
    setTransferFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setAmountInput('');
    }
  };

  return (
    <div
      data-testid="paper-sandbox-banner"
      className="border-b border-[var(--qd-border)] bg-[var(--qd-surface)] px-4 lg:px-6 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Left: Isolation context */}
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="h-7 w-7 rounded-lg bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] flex items-center justify-center shrink-0">
            <FlaskConical className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-[var(--qd-text)]">
                模拟演练沙盒 (Paper)
              </span>
              <span className="text-[11px] font-medium text-[var(--qd-accent-text)]">
                · 与实盘 100% 物理隔离
              </span>
            </div>
            <p className="text-[11px] text-[var(--qd-text-muted)] truncate">
              所有挂单、持仓与爆仓演练仅消耗虚拟资金，绝不影响真实交易所资产或实盘雷达风控。
            </p>
          </div>
        </div>

        {/* Center: Virtual Balances */}
        <div className="flex flex-wrap items-center gap-4 text-[12px] font-mono tabular-nums">
          <div>
            <span className="text-[var(--qd-text-muted)] font-sans mr-1.5">虚拟总权益</span>
            <span
              data-testid="paper-sandbox-total-equity"
              className="font-semibold text-[var(--qd-text)]"
            >
              ${fmtUsd(totalEquityUsdt)}
            </span>
          </div>
          <div>
            <span className="text-[var(--qd-text-muted)] font-sans mr-1.5">模拟现货</span>
            <span
              data-testid="paper-sandbox-spot-cash"
              className="font-medium text-[var(--qd-up)]"
            >
              ${fmtUsd(spotCashUsdt)}
            </span>
          </div>
          <div>
            <span className="text-[var(--qd-text-muted)] font-sans mr-1.5">模拟合约</span>
            <span
              data-testid="paper-sandbox-futures-cash"
              className="font-medium text-[var(--qd-accent-text)]"
            >
              ${fmtUsd(futuresCashUsdt)}
            </span>
          </div>
          <div>
            <span className="text-[var(--qd-text-muted)] font-sans mr-1.5">模拟持仓</span>
            <span
              data-testid="paper-sandbox-position-count"
              className="font-medium text-[var(--qd-text-secondary)]"
            >
              {positionCount} 笔
            </span>
          </div>
        </div>

        {/* Right: Quick Virtual Transfer & Two-Step Reset */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="paper-quick-transfer-btn"
            onClick={() => {
              setTransferOpen((v) => !v);
              setTransferFeedback(null);
            }}
            className="h-8 px-2.5 rounded-lg border border-[var(--qd-border-strong)] bg-[var(--qd-surface-alt)] hover:bg-[var(--qd-surface-hover)] text-[12px] font-medium text-[var(--qd-text)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <ArrowLeftRight className="h-3.5 w-3.5 text-[var(--qd-accent-text)]" />
            <span>模拟划转</span>
          </button>

          {confirmReset ? (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                data-testid="confirm-reset-paper-sandbox-btn"
                onClick={() => {
                  onResetPaperAccount();
                  setConfirmReset(false);
                  setResetDoneMsg('已重置为 $100,000（现货 $80,000 + 合约 $20,000）');
                  window.setTimeout(() => setResetDoneMsg(null), 3500);
                }}
                className="h-8 px-2.5 rounded-lg bg-[var(--qd-down)] text-white text-[12px] font-medium hover:opacity-90 transition-opacity inline-flex items-center gap-1 cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>确认重置 $100k</span>
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                aria-label="取消重置模拟盘"
                className="h-8 w-8 rounded-lg border border-[var(--qd-border)] flex items-center justify-center text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              data-testid="reset-paper-sandbox-btn"
              onClick={() => {
                setConfirmReset(true);
                setResetDoneMsg(null);
              }}
              className="h-8 px-2.5 rounded-lg border border-[var(--qd-border-strong)] bg-[var(--qd-surface)] hover:bg-[var(--qd-surface-hover)] text-[12px] font-medium text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>重置 $100k</span>
            </button>
          )}
        </div>
      </div>

      {resetDoneMsg && (
        <div
          data-testid="paper-reset-notice"
          className="mt-2 text-[11.5px] text-[var(--qd-up)] font-medium"
        >
          ✓ {resetDoneMsg}
        </div>
      )}

      {/* Inline Paper Spot <-> Futures Transfer Strip */}
      {transferOpen && (
        <form
          onSubmit={handleTransferSubmit}
          data-testid="paper-quick-transfer-form"
          className="mt-2.5 pt-2.5 border-t border-[var(--qd-border)] flex flex-wrap items-center gap-2.5 text-xs"
        >
          <div className="inline-flex p-0.5 rounded-lg bg-[var(--qd-surface-alt)] border border-[var(--qd-border)]">
            <button
              type="button"
              onClick={() => {
                setDirection('MAIN_UMFUTURE');
                setTransferFeedback(null);
              }}
              className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium cursor-pointer transition-colors ${
                direction === 'MAIN_UMFUTURE'
                  ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                  : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
              }`}
            >
              模拟现货 → 模拟合约
            </button>
            <button
              type="button"
              onClick={() => {
                setDirection('UMFUTURE_MAIN');
                setTransferFeedback(null);
              }}
              className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium cursor-pointer transition-colors ${
                direction === 'UMFUTURE_MAIN'
                  ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                  : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
              }`}
            >
              模拟合约 → 模拟现货
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min={1}
              step="any"
              aria-label="模拟划转金额 USDT"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              placeholder="输入 USDT 金额"
              className="w-32 h-8 px-2.5 rounded-lg bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs font-mono tabular-nums text-[var(--qd-text)] focus:outline-none focus:ring-2 focus:ring-[var(--qd-accent)]/30"
            />
            <span className="text-[11px] text-[var(--qd-text-muted)] font-mono">
              可用 ${fmtUsd(sourceAvail)}
            </span>
          </div>

          <button
            type="submit"
            className="h-8 px-3 rounded-lg bg-[var(--qd-accent)] text-white text-[12px] font-medium hover:opacity-95 cursor-pointer"
          >
            确认划转
          </button>

          {transferFeedback && (
            <span
              className={`text-[11.5px] ${
                transferFeedback.ok ? 'text-[var(--qd-up)]' : 'text-[var(--qd-down)]'
              }`}
            >
              {transferFeedback.text}
            </span>
          )}
        </form>
      )}
    </div>
  );
}
