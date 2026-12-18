import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Layers,
  Plug,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import {
  TRANSFER_DIRECTION_META,
  computeWalletAllocationSummary,
  validateWalletTransfer,
} from '../quant/walletTransfer';
import { getSymbolMeta } from '../quant/marketGenerator';
import { RISK_CONFIG_PRESETS } from '../quant/risk';
import { UnifiedPnlLedgerPanel } from './UnifiedPnlLedgerPanel';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import type {
  ExchangeId,
  ExecutionMode,
  ExecutionStatusPayload,
  LiveAccountSnapshot,
  OrderRecord,
  PositionRecord,
  RiskConfig,
  SymbolId,
  UnifiedPnlLedgerPayload,
  VenueBalanceItem,
  WalletTransferDirection,
  WalletTransferRecord,
  WalletTransferResponse,
} from '../quant/types';

interface AccountAssetsViewProps {
  executionMode: ExecutionMode;
  executionStatus: ExecutionStatusPayload | null;
  liveAccountSnapshot: LiveAccountSnapshot | null;
  syncingLiveAccount: boolean;
  paperSpotCashUsdt: number;
  paperFuturesCashUsdt: number;
  paperTotalEquityUsdt: number;
  paperPositions: PositionRecord[];
  paperOrders?: OrderRecord[];
  prices: Record<SymbolId, number>;
  transferHistory: WalletTransferRecord[];
  liveTransferHistory: WalletTransferRecord[];
  loadingTransferHistory: boolean;
  livePnlLedger: UnifiedPnlLedgerPayload | null;
  loadingPnlLedger: boolean;
  pnlLookbackDays: 30 | 90 | 180;
  onChangePnlLookbackDays: (days: 30 | 90 | 180) => void;
  onRefreshPnlLedger: (venueId?: ExchangeId, days?: 30 | 90 | 180, forceRefresh?: boolean) => void;
  presetDirection?: WalletTransferDirection | null;
  initialSection?: 'pnl' | 'wallet' | 'settings';
  onSyncLiveAccount: (venueId?: ExchangeId) => void;
  onRefreshTransferHistory: (venueId?: ExchangeId) => void;
  onExecuteTransfer: (params: {
    mode: ExecutionMode;
    venueId: ExchangeId;
    direction: WalletTransferDirection;
    asset: string;
    amount: number;
  }) => Promise<WalletTransferResponse>;
  onJumpToSymbol: (symbol: SymbolId, marketType?: 'SPOT' | 'FUTURES') => void;
  onOpenGateway: () => void;
  onOpenPaperSandbox?: () => void;
  riskConfig?: RiskConfig;
  onSaveRiskConfig?: (cfg: RiskConfig) => void;
}

type DetailTab = 'spot' | 'futures' | 'history';
type AccountSectionTab = 'pnl' | 'wallet' | 'settings';

const fmtUsd = (v: number) =>
  v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtQty = (v: number) => {
  if (!Number.isFinite(v)) return '0';
  if (Math.abs(v) >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (Math.abs(v) >= 1) return v.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return v.toLocaleString('en-US', { maximumFractionDigits: 6 });
};

export function AccountAssetsView({
  executionMode,
  executionStatus,
  liveAccountSnapshot,
  syncingLiveAccount,
  paperSpotCashUsdt,
  paperFuturesCashUsdt,
  paperTotalEquityUsdt,
  paperPositions,
  paperOrders = [],
  prices,
  transferHistory,
  liveTransferHistory,
  loadingTransferHistory,
  livePnlLedger,
  loadingPnlLedger,
  pnlLookbackDays,
  onChangePnlLookbackDays,
  onRefreshPnlLedger,
  presetDirection,
  initialSection,
  onSyncLiveAccount,
  onRefreshTransferHistory,
  onExecuteTransfer,
  onJumpToSymbol,
  onOpenGateway,
  onOpenPaperSandbox,
  riskConfig,
  onSaveRiskConfig,
}: AccountAssetsViewProps) {
  const hasLiveAccount = Boolean(liveAccountSnapshot?.ok);
  const firstConfiguredVenue = useMemo<ExchangeId | null>(() => {
    if (!executionStatus?.venues) return null;
    const priority: ExchangeId[] = ['binance', 'okx', 'bybit', 'alpaca', 'ibkr', 'futu', 'qmt', 'ctp'];
    return priority.find((id) => executionStatus.venues[id]?.configured) ?? null;
  }, [executionStatus]);

  // Suppress unused legacy props while keeping prop interface backwards-compatible
  void executionMode;
  void paperSpotCashUsdt;
  void paperFuturesCashUsdt;
  void paperTotalEquityUsdt;
  void paperPositions;
  void paperOrders;
  void prices;
  const [sectionTab, setSectionTab] = useState<AccountSectionTab>(() =>
    initialSection ?? (presetDirection ? 'wallet' : 'pnl')
  );
  const [detailTab, setDetailTab] = useState<DetailTab>('spot');
  const [direction, setDirection] = useState<WalletTransferDirection>(
    presetDirection ?? 'MAIN_UMFUTURE'
  );
  const [asset, setAsset] = useState<string>('USDT');
  const [amountInput, setAmountInput] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [riskDraft, setRiskDraft] = useState<RiskConfig | null>(() =>
    riskConfig ? { ...riskConfig } : null
  );
  const [riskSavedMsg, setRiskSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (riskConfig) {
      setRiskDraft({ ...riskConfig });
    }
  }, [riskConfig]);

  useEffect(() => {
    if (initialSection) {
      setSectionTab(initialSection);
    }
  }, [initialSection]);

  useEffect(() => {
    if (presetDirection) {
      setSectionTab('wallet');
      setDirection(presetDirection);
      setFeedback(null);
    }
  }, [presetDirection]);

  const isLiveView = hasLiveAccount && liveAccountSnapshot !== null;
  const isPortfolioMargin =
    isLiveView && liveAccountSnapshot?.futuresAccountMode === 'PORTFOLIO_MARGIN';
  const activeVenueId: ExchangeId = isLiveView
    ? liveAccountSnapshot.venueId
    : firstConfiguredVenue ?? 'binance';

  // Auto-align transfer direction with Portfolio Margin mode
  useEffect(() => {
    if (isPortfolioMargin && !presetDirection) {
      if (direction === 'MAIN_UMFUTURE') {
        setDirection('MAIN_PORTFOLIO_MARGIN');
      } else if (direction === 'UMFUTURE_MAIN') {
        setDirection('PORTFOLIO_MARGIN_MAIN');
      }
    }
  }, [isPortfolioMargin, presetDirection, direction]);

  const liveSpotUsdt = useMemo(() => {
    if (!liveAccountSnapshot) return 0;
    const exact = liveAccountSnapshot.balances.find(
      (b) => !b.isEarn && b.asset.toUpperCase() === 'USDT'
    );
    return exact ? exact.free : (liveAccountSnapshot.availableCashUsd ?? 0);
  }, [liveAccountSnapshot]);

  const spotAvailableUsd = isLiveView ? (liveAccountSnapshot.availableCashUsd ?? 0) : 0;
  const futuresAvailableUsd = isLiveView ? (liveAccountSnapshot.futuresAvailableUsd ?? 0) : 0;
  const futuresWalletBalanceUsd = isLiveView
    ? (liveAccountSnapshot.futuresWalletBalanceUsd ?? futuresAvailableUsd)
    : 0;
  const futuresUnrealizedPnlUsd = isLiveView
    ? (liveAccountSnapshot.futuresUnrealizedPnlUsd ?? 0)
    : 0;
  const earnUsd = isLiveView ? (liveAccountSnapshot.earnUsd ?? 0) : 0;
  const totalEquityUsd = isLiveView ? (liveAccountSnapshot.totalEquityUsd ?? 0) : 0;

  const allocation = useMemo(
    () =>
      computeWalletAllocationSummary({
        totalEquityUsd,
        spotAvailableUsd,
        futuresAvailableUsd,
        earnUsd,
      }),
    [totalEquityUsd, spotAvailableUsd, futuresAvailableUsd, earnUsd]
  );

  // Transferable asset options based on direction & active live wallet
  const assetOptions = useMemo(() => {
    if (!isLiveView) {
      return [{ asset: 'USDT', available: 0 }];
    }
    const isFromFuturesOrPm =
      direction === 'UMFUTURE_MAIN' || direction === 'PORTFOLIO_MARGIN_MAIN';
    const baseList = isFromFuturesOrPm
      ? liveAccountSnapshot.futuresBalances ?? []
      : liveAccountSnapshot.balances.filter((b) => !b.isEarn);

    const map = new Map<string, number>();
    map.set(
      'USDT',
      isFromFuturesOrPm
        ? (liveAccountSnapshot.futuresBalances?.find((b) => b.asset.toUpperCase() === 'USDT')?.free ??
            liveAccountSnapshot.futuresAvailableUsd ??
            0)
        : liveSpotUsdt
    );

    for (const row of baseList) {
      const code = row.asset.toUpperCase();
      if (
        code === 'UM_USDT' ||
        code === 'PM_MARGIN' ||
        code === 'CM_FUTURES'
      ) {
        continue;
      }
      if (row.free > 0 || code === 'USDT' || code === 'USDC' || code === 'BNB' || code === 'BTC' || code === 'ETH') {
        map.set(code, row.free);
      }
    }

    return Array.from(map.entries())
      .map(([code, free]) => ({ asset: code, available: free }))
      .sort((a, b) => (a.asset === 'USDT' ? -1 : b.asset === 'USDT' ? 1 : b.available - a.available));
  }, [isLiveView, direction, liveAccountSnapshot, liveSpotUsdt]);

  const sourceAvailable = useMemo(() => {
    if (direction === 'FUNDING_MAIN' && isLiveView) {
      // Binance Spot /api/v3/account doesn't expose Funding balance; allow entering explicit transfer amount
      return Number.POSITIVE_INFINITY;
    }
    const found = assetOptions.find((a) => a.asset === asset);
    return found ? found.available : 0;
  }, [assetOptions, asset, direction, isLiveView]);

  const directionMeta = TRANSFER_DIRECTION_META[direction];

  const handleQuickPct = (pct: number) => {
    if (!Number.isFinite(sourceAvailable) || sourceAvailable <= 0) {
      setAmountInput('');
      return;
    }
    const raw = sourceAvailable * pct;
    const precision = asset === 'USDT' || asset === 'USDC' ? 2 : 6;
    const floored = Math.floor(raw * Math.pow(10, precision)) / Math.pow(10, precision);
    setAmountInput(floored > 0 ? String(floored) : '');
    setFeedback(null);
  };

  const handleSwapDirection = () => {
    setDirection(directionMeta.reverse);
    setAmountInput('');
    setFeedback(null);
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const parsedAmount = Number(amountInput);
    const check = validateWalletTransfer({
      direction,
      asset,
      amount: parsedAmount,
      sourceAvailable: Number.isFinite(sourceAvailable) ? sourceAvailable : 1_000_000_000,
    });

    if (!check.valid) {
      setFeedback({ ok: false, message: check.error ?? '划转参数校验未通过。' });
      return;
    }

    if (!isLiveView) {
      setFeedback({ ok: false, message: '尚未连接实盘交易所 API，无法执行实盘内部划转。' });
      return;
    }

    setSubmitting(true);
    try {
      const res = await onExecuteTransfer({
        mode: 'LIVE',
        venueId: liveAccountSnapshot.venueId,
        direction,
        asset: check.normalizedAsset,
        amount: check.normalizedAmount,
      });
      setFeedback({ ok: res.ok, message: res.message });
      if (res.ok) {
        setAmountInput('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Spot & Futures asset rows for the right-hand tables (Live-only)
  const spotRows: VenueBalanceItem[] = useMemo(() => {
    if (!isLiveView) return [];
    return liveAccountSnapshot.balances;
  }, [isLiveView, liveAccountSnapshot]);

  const futuresBalanceRows: VenueBalanceItem[] = useMemo(() => {
    if (!isLiveView) return [];
    if (liveAccountSnapshot.futuresBalances && liveAccountSnapshot.futuresBalances.length > 0) {
      return liveAccountSnapshot.futuresBalances;
    }
    if (liveAccountSnapshot.futuresWalletBalanceUsd !== undefined) {
      const wb = liveAccountSnapshot.futuresWalletBalanceUsd;
      const av = liveAccountSnapshot.futuresAvailableUsd ?? 0;
      return [
        {
          asset: 'USDT',
          free: av,
          locked: Math.max(0, Number((wb - av).toFixed(2))),
          unitPriceUsd: 1,
          usdValue: Number((wb + (liveAccountSnapshot.futuresUnrealizedPnlUsd ?? 0)).toFixed(2)),
          unrealizedPnlUsd: liveAccountSnapshot.futuresUnrealizedPnlUsd ?? 0,
        },
      ];
    }
    return [];
  }, [isLiveView, liveAccountSnapshot]);

  const futuresPositions = useMemo(() => {
    if (!isLiveView) return [];
    return liveAccountSnapshot.positions.filter((p) => p.marketType === 'FUTURES');
  }, [isLiveView, liveAccountSnapshot]);

  const mergedTransferHistory = useMemo(() => {
    const combined = [
      ...liveTransferHistory,
      ...transferHistory.filter((t) => t.executionChannel !== 'PAPER_SIM'),
    ];
    const seen = new Set<string>();
    const deduped: WalletTransferRecord[] = [];
    for (const item of combined) {
      const key = item.tranId ? `tran_${item.tranId}` : item.id;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
    }
    deduped.sort((a, b) => b.timestamp - a.timestamp);
    return deduped;
  }, [liveTransferHistory, transferHistory]);

  const activePnlLedger = isLiveView ? livePnlLedger : null;

  return (
    <div className="max-w-[1440px] w-full mx-auto px-4 lg:px-6 py-5 space-y-5">
      {/* Top Account Mode & Live Sync Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E222D] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <Wallet className="h-5 w-5 text-[#5B8DEF]" />
            <h1 className="text-lg font-semibold text-white tracking-tight">实盘账户资产与统一盈亏总账</h1>
            <span
              data-testid="account-mode-badge"
              className={`text-[11px] font-mono ${
                isLiveView ? 'text-[#26A69A]' : 'text-amber-300'
              }`}
            >
              ·{' '}
              {isLiveView
                ? `${liveAccountSnapshot.venueId.toUpperCase()} ${liveAccountSnapshot.environment === 'MAINNET' ? '实盘主网' : '测试网'}`
                : '实盘未连接'}
            </span>
          </div>
          <p className="text-xs text-[#787B86]">
            仅展示真实交易所实盘资产、盈亏总账与现货/合约万向划转（模拟盘资金已完全独立至「策略与回测 → 模拟盘演练」）。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onOpenPaperSandbox && (
            <button
              type="button"
              data-testid="account-goto-paper-sandbox"
              onClick={onOpenPaperSandbox}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 text-xs font-medium text-sky-300 transition-colors cursor-pointer"
            >
              <span>管理模拟盘资金</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}

          {(hasLiveAccount || firstConfiguredVenue) && (
            <button
              type="button"
              data-testid="account-refresh-btn"
              onClick={() => {
                const v = liveAccountSnapshot?.venueId ?? firstConfiguredVenue ?? 'binance';
                onSyncLiveAccount(v);
                onRefreshTransferHistory(v);
              }}
              disabled={syncingLiveAccount}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#141720] hover:bg-[#1B1F2B] border border-[#252A38] text-xs font-medium text-neutral-200 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingLiveAccount ? 'animate-spin text-sky-400' : ''}`} />
              <span>{syncingLiveAccount ? '正在同步余额...' : '立即刷新余额'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenGateway}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#232735] text-xs text-neutral-300 hover:text-white hover:border-neutral-500 transition-colors"
          >
            <Plug className="h-3.5 w-3.5" />
            <span>API 网关配置</span>
          </button>
        </div>
      </div>

      {/* Disconnected Live Account Guidance Banner (never silently falls back to fake Paper balances) */}
      {!isLiveView && (
        <div
          data-testid="account-live-disconnected-banner"
          className="rounded-xl border border-amber-500/35 bg-amber-950/20 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div className="space-y-0.5">
            <div className="font-semibold text-amber-200">
              尚未连接实盘交易所账户（当前页面严格与模拟盘隔离）
            </div>
            <p className="text-neutral-400">
              请在「交易通道」配置 Binance / OKX / Bybit / Alpaca 等实盘 API 凭据并同步余额；若仅需无风险演练，请前往「策略与回测 → 模拟盘演练」。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenGateway}
              className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-medium cursor-pointer"
            >
              配置实盘 API →
            </button>
            {onOpenPaperSandbox && (
              <button
                type="button"
                onClick={onOpenPaperSandbox}
                className="px-3 py-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 font-medium cursor-pointer"
              >
                前往模拟盘演练 →
              </button>
            )}
          </div>
        </div>
      )}

      {/* Live Futures Sync Warning (if API key lacks Futures permission or Futures proxy) */}
      {isLiveView && liveAccountSnapshot.futuresSyncNote && (
        <div
          role="status"
          className="px-4 py-2.5 rounded-xl border border-[var(--qd-warn)]/40 bg-[var(--qd-warn-soft)] flex items-start gap-2.5 text-xs text-[var(--qd-text)]"
        >
          <AlertTriangle className="h-4 w-4 text-[var(--qd-warn)] shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-semibold text-[var(--qd-text)]">U本位合约钱包同步提示</div>
            <p className="text-[var(--qd-text-secondary)] leading-relaxed">
              {liveAccountSnapshot.futuresSyncNote}
            </p>
          </div>
        </div>
      )}

      {/* 4-Card Wallet KPI Overview */}
      <section
        data-testid="account-kpi-grid"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5"
      >
        <div className="rounded-lg border border-[#1E222C] bg-[#0F1117] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span>账户总权益 (USD 折算)</span>
            {isLiveView && (
              <span className="inline-flex items-center gap-1 text-[10px] font-mono text-emerald-400">
                <Clock className="h-3 w-3" />
                {new Date(liveAccountSnapshot.timestamp * 1000).toLocaleTimeString('zh-CN', {
                  hour12: false,
                })}
              </span>
            )}
          </div>
          <div
            data-testid="account-total-equity"
            className="text-2xl font-bold font-mono tabular-nums text-white"
          >
            ${fmtUsd(allocation.totalUsd)}
          </div>
          {/* Allocation stacked progress bar */}
          <div className="space-y-1">
            <div className="h-1.5 w-full rounded-full bg-[#191D26] overflow-hidden flex">
              <div
                style={{ width: `${allocation.spotSharePct}%` }}
                className="bg-emerald-500 h-full"
                title={`现货可用 ${allocation.spotSharePct}%`}
              />
              <div
                style={{ width: `${allocation.futuresSharePct}%` }}
                className="bg-sky-500 h-full"
                title={`合约保证金 ${allocation.futuresSharePct}%`}
              />
              <div
                style={{ width: `${allocation.earnSharePct}%` }}
                className="bg-amber-400 h-full"
                title={`活期理财 ${allocation.earnSharePct}%`}
              />
              <div
                style={{ width: `${allocation.investedSharePct}%` }}
                className="bg-indigo-400/80 h-full"
                title={`持仓占用 ${allocation.investedSharePct}%`}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono text-neutral-500">
              <span>现货 {allocation.spotSharePct}%</span>
              <span>合约 {allocation.futuresSharePct}%</span>
              <span>持仓 {allocation.investedSharePct}%</span>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-[#1E222C] bg-[#0F1117] p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span>现货钱包可用 (Spot)</span>
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
          </div>
          <div
            data-testid="account-spot-available"
            className="text-2xl font-bold font-mono tabular-nums text-emerald-300"
          >
            ${fmtUsd(spotAvailableUsd)}
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-[#181C25] text-[11px]">
            <span className="text-neutral-500">
              {isLiveView ? `现货资产 ${spotRows.length} 项` : '等待同步实盘现货'}
            </span>
            <button
              type="button"
              onClick={() => {
                setDirection(isPortfolioMargin ? 'MAIN_PORTFOLIO_MARGIN' : 'MAIN_UMFUTURE');
                setAsset('USDT');
                setFeedback(null);
              }}
              className="text-sky-400 hover:text-sky-300 font-medium inline-flex items-center gap-0.5"
            >
              <span>{isPortfolioMargin ? '划转至统一账户' : '划转至合约'}</span>
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-[#1E222C] bg-[#0F1117] p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span className="inline-flex items-center gap-1.5">
              <span>{isPortfolioMargin ? '统一账户可用保证金 (PM)' : 'U本位合约可用保证金'}</span>
              {isPortfolioMargin && liveAccountSnapshot?.portfolioMarginUniMMR !== undefined && (
                <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-[10px] font-mono text-sky-300">
                  {liveAccountSnapshot.portfolioMarginUniMMR >= 1000
                    ? 'MMR ∞'
                    : `MMR ${liveAccountSnapshot.portfolioMarginUniMMR}`}
                </span>
              )}
            </span>
            <span className="h-2 w-2 rounded-full bg-sky-400" />
          </div>
          <div
            data-testid="account-futures-available"
            className="text-2xl font-bold font-mono tabular-nums text-sky-300"
          >
            ${fmtUsd(futuresAvailableUsd)}
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-[#181C25] text-[11px]">
            <span className="font-mono text-neutral-400">
              {isPortfolioMargin ? '总权益' : '钱包'} ${fmtUsd(futuresWalletBalanceUsd)} · 浮盈{' '}
              <span
                className={
                  futuresUnrealizedPnlUsd >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                }
              >
                {futuresUnrealizedPnlUsd >= 0 ? '+' : ''}${fmtUsd(futuresUnrealizedPnlUsd)}
              </span>
            </span>
            <button
              type="button"
              onClick={() => {
                setDirection(isPortfolioMargin ? 'PORTFOLIO_MARGIN_MAIN' : 'UMFUTURE_MAIN');
                setAsset('USDT');
                setFeedback(null);
              }}
              className="text-emerald-400 hover:text-emerald-300 font-medium inline-flex items-center gap-0.5 shrink-0"
            >
              <span>转回现货</span>
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-[#1E222C] bg-[#0F1117] p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span>{earnUsd > 0 ? '活期理财 + 持仓占用' : '持仓市值与保证金占用'}</span>
            <Layers className="h-3.5 w-3.5 text-amber-400" />
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-white">
            ${fmtUsd(allocation.investedPositionsUsd + earnUsd)}
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-[#181C25] text-[11px] font-mono text-neutral-500">
            <span>
              {earnUsd > 0 ? `活期理财 $${fmtUsd(earnUsd)}` : `合约持仓 ${futuresPositions.length} 笔`}
            </span>
            <span>{isLiveView ? '20s 自动同步' : '等待接入实盘'}</span>
          </div>
        </div>
      </section>

      {/* Primary Section Switcher: 统一盈亏总账 vs 资金划转与资产明细 vs 账号与下单设置 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--qd-border)]">
        <div role="tablist" aria-label="账户页面视图切换" className="flex items-center gap-6">
          <button
            type="button"
            role="tab"
            data-testid="account-section-pnl"
            aria-selected={sectionTab === 'pnl'}
            onClick={() => setSectionTab('pnl')}
            className={`py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer ${
              sectionTab === 'pnl'
                ? 'border-[var(--qd-accent)] text-[var(--qd-text)]'
                : 'border-transparent text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            }`}
          >
            盈亏总账（合约 + 股票 + 现货）
          </button>
          <button
            type="button"
            role="tab"
            data-testid="account-section-wallet"
            aria-selected={sectionTab === 'wallet'}
            onClick={() => setSectionTab('wallet')}
            className={`py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer ${
              sectionTab === 'wallet'
                ? 'border-[var(--qd-accent)] text-[var(--qd-text)]'
                : 'border-transparent text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            }`}
          >
            资金划转与钱包明细
          </button>
          {riskConfig && onSaveRiskConfig && (
            <button
              type="button"
              role="tab"
              data-testid="account-section-settings"
              aria-selected={sectionTab === 'settings'}
              onClick={() => {
                setSectionTab('settings');
                setRiskSavedMsg(null);
              }}
              className={`py-2.5 text-sm font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                sectionTab === 'settings'
                  ? 'border-[var(--qd-accent)] text-[var(--qd-text)]'
                  : 'border-transparent text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>账号与下单设置</span>
            </button>
          )}
        </div>

        {activePnlLedger && (() => {
          const recon = activePnlLedger.allWalletReconciliation;
          const hasTrueAllWallet =
            recon?.trueAllWalletPnlUsd !== null && recon?.trueAllWalletPnlUsd !== undefined;
          const headlinePnl = hasTrueAllWallet
            ? recon!.trueAllWalletPnlUsd!
            : activePnlLedger.grandTotal.totalNetPnlUsd;
          return (
            <div className="pb-2 flex items-center gap-3 text-xs font-mono tabular-nums">
              <span className="text-[var(--qd-text-muted)] font-sans">
                {hasTrueAllWallet ? '全账户净盈亏（净入金口径）' : '全账户总净盈亏'}
              </span>
              <span
                className="font-semibold"
                style={{
                  color: headlinePnl >= 0 ? 'var(--qd-up)' : 'var(--qd-down)',
                }}
              >
                {headlinePnl >= 0 ? '+' : '-'}${fmtUsd(Math.abs(headlinePnl))}
              </span>
            </div>
          );
        })()}
      </div>

      {sectionTab === 'pnl' && (
        <UnifiedPnlLedgerPanel
          ledger={activePnlLedger}
          loading={isLiveView ? loadingPnlLedger : false}
          isLiveView={isLiveView}
          lookbackDays={pnlLookbackDays}
          onChangeLookbackDays={(d) => {
            onChangePnlLookbackDays(d);
            if (isLiveView) {
              onRefreshPnlLedger(activeVenueId, d, false);
            }
          }}
          onRefresh={(force) => onRefreshPnlLedger(activeVenueId, pnlLookbackDays, force)}
          onJumpToSymbol={onJumpToSymbol}
        />
      )}

      {sectionTab === 'settings' && riskDraft && onSaveRiskConfig && (() => {
        const effLev = riskDraft.maxEffectiveLeverage === undefined ? 3 : riskDraft.maxEffectiveLeverage;
        const singleRisk = riskDraft.maxSingleTradeRiskPct === undefined ? 1.5 : riskDraft.maxSingleTradeRiskPct;
        const isUnrestrictedPreset =
          riskDraft.maxPositionPct === 0 &&
          riskDraft.maxOrderNotionalUsdt === 0 &&
          riskDraft.maxDailyDrawdownPct === 0 &&
          riskDraft.maxOpenPositions === 0 &&
          effLev === 0 &&
          singleRisk === 0;
        const isLeveragedPreset =
          !isUnrestrictedPreset &&
          riskDraft.maxOrderNotionalUsdt === 0 &&
          riskDraft.maxPositionPct === 100 &&
          effLev === 10 &&
          singleRisk === 5;
        const isStandardPreset =
          riskDraft.maxPositionPct === 30 &&
          riskDraft.maxOrderNotionalUsdt === 35000 &&
          effLev === 3 &&
          singleRisk === 1.5;

        const applyPreset = (key: keyof typeof RISK_CONFIG_PRESETS, label: string) => {
          const next: RiskConfig = {
            ...RISK_CONFIG_PRESETS[key],
            defaultStopLossPct: riskDraft.defaultStopLossPct,
            defaultTakeProfitPct: riskDraft.defaultTakeProfitPct,
          };
          setRiskDraft(next);
          onSaveRiskConfig(next);
          setRiskSavedMsg(`已切换为「${label}」并即时生效至所有下单面板。`);
        };

        return (
          <Card data-testid="account-risk-settings-panel" className="max-w-3xl">
            <CardHeader>
              <div>
                <CardTitle className="text-sm">账号下单与仓位风控偏好</CardTitle>
                <CardDescription className="mt-0.5">
                  所有风控上限均支持设为 <span className="font-mono">0</span>（不限制）；想适当加杠杆或放开限制，直接点上方快捷模式即可一键生效。
                </CardDescription>
              </div>
              <span className="text-[11px] font-mono text-[var(--qd-text-muted)] shrink-0">
                总杠杆上限：{effLev > 0 ? `${effLev}x` : '不限制'}
              </span>
            </CardHeader>
            <CardContent className="space-y-5">
              {/* One-Click Risk Presets */}
              <div
                data-testid="risk-preset-selector"
                className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
              >
                <button
                  type="button"
                  data-testid="risk-preset-standard"
                  onClick={() => applyPreset('STANDARD', '保守稳健 (3x)')}
                  className={`text-left rounded-lg border px-3.5 py-2.5 transition-colors cursor-pointer ${
                    isStandardPreset
                      ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)]'
                      : 'border-[var(--qd-border)] bg-[var(--qd-surface-alt)] hover:border-[var(--qd-border-strong)]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--qd-text)]">保守稳健 (3x)</div>
                  <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                    单标的 30% · 杠杆 3x · 单笔止损 1.5%
                  </div>
                </button>
                <button
                  type="button"
                  data-testid="risk-preset-leveraged"
                  onClick={() => applyPreset('LEVERAGED', '进取杠杆 (10x)')}
                  className={`text-left rounded-lg border px-3.5 py-2.5 transition-colors cursor-pointer ${
                    isLeveragedPreset
                      ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)]'
                      : 'border-[var(--qd-border)] bg-[var(--qd-surface-alt)] hover:border-[var(--qd-border-strong)]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--qd-text)]">进取杠杆 (10x)</div>
                  <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                    单笔不限 · 保证金 100% · 总杠杆 10x · 止损 5%
                  </div>
                </button>
                <button
                  type="button"
                  data-testid="risk-preset-unrestricted"
                  onClick={() => applyPreset('UNRESTRICTED', '自由不限 (全放开)')}
                  className={`text-left rounded-lg border px-3.5 py-2.5 transition-colors cursor-pointer ${
                    isUnrestrictedPreset
                      ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)]'
                      : 'border-[var(--qd-border)] bg-[var(--qd-surface-alt)] hover:border-[var(--qd-border-strong)]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--qd-text)]">自由不限 (全放开)</div>
                  <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                    关闭全部本地限额，完全按交易所保证金执行
                  </div>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <label htmlFor="acct-max-eff-lev" className="text-xs text-[var(--qd-text-secondary)]">
                      合约总有效杠杆上限 (x)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setRiskDraft((d) => (d ? { ...d, maxEffectiveLeverage: effLev === 0 ? 10 : 0 } : d));
                        setRiskSavedMsg(null);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                        effLev === 0
                          ? 'bg-[var(--qd-accent)] text-white'
                          : 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      {effLev === 0 ? '已不限' : '不限制'}
                    </button>
                  </div>
                  <input
                    id="acct-max-eff-lev"
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    value={effLev}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      setRiskDraft((d) => (d ? { ...d, maxEffectiveLeverage: val } : d));
                      setRiskSavedMsg(null);
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs font-mono tabular-nums text-[var(--qd-text)] focus:outline-none focus:border-[var(--qd-accent)]"
                  />
                  <div className="text-[10px] text-[var(--qd-text-muted)]">
                    {effLev === 0 ? '0 = 不限制合约总杠杆倍数' : `名义持仓总和 ≤ 总权益 ${effLev}x`}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <label htmlFor="acct-max-single-risk" className="text-xs text-[var(--qd-text-secondary)]">
                      合约单笔止损风险上限 (%)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setRiskDraft((d) => (d ? { ...d, maxSingleTradeRiskPct: singleRisk === 0 ? 5 : 0 } : d));
                        setRiskSavedMsg(null);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                        singleRisk === 0
                          ? 'bg-[var(--qd-accent)] text-white'
                          : 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      {singleRisk === 0 ? '已不限' : '不限制'}
                    </button>
                  </div>
                  <input
                    id="acct-max-single-risk"
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    value={singleRisk}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      setRiskDraft((d) => (d ? { ...d, maxSingleTradeRiskPct: val } : d));
                      setRiskSavedMsg(null);
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs font-mono tabular-nums text-[var(--qd-text)] focus:outline-none focus:border-[var(--qd-accent)]"
                  />
                  <div className="text-[10px] text-[var(--qd-text-muted)]">
                    {singleRisk === 0 ? '0 = 不拦截宽止损或重仓合约单' : `单笔触发止损最多亏总权益 ${singleRisk}%`}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <label htmlFor="acct-max-pos-pct" className="text-xs text-[var(--qd-text-secondary)]">
                      单标的仓位/保证金上限 (%)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setRiskDraft((d) =>
                          d ? { ...d, maxPositionPct: d.maxPositionPct === 0 ? 100 : 0 } : d
                        );
                        setRiskSavedMsg(null);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                        riskDraft.maxPositionPct === 0
                          ? 'bg-[var(--qd-accent)] text-white'
                          : 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      {riskDraft.maxPositionPct === 0 ? '已不限' : '不限制'}
                    </button>
                  </div>
                  <input
                    id="acct-max-pos-pct"
                    type="number"
                    min={0}
                    max={500}
                    value={riskDraft.maxPositionPct}
                    onChange={(e) => {
                      setRiskDraft((d) =>
                        d ? { ...d, maxPositionPct: Math.min(500, Math.max(0, Number(e.target.value) || 0)) } : d
                      );
                      setRiskSavedMsg(null);
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs font-mono tabular-nums text-[var(--qd-text)] focus:outline-none focus:border-[var(--qd-accent)]"
                  />
                  <div className="text-[10px] text-[var(--qd-text-muted)]">
                    {riskDraft.maxPositionPct === 0 ? '0 = 不限制单标的仓位占比' : '现货按仓位占比，合约按占用保证金'}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <label htmlFor="acct-max-notional" className="text-xs text-[var(--qd-text-secondary)]">
                      单笔下单上限 (USDT)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setRiskDraft((d) =>
                          d ? { ...d, maxOrderNotionalUsdt: d.maxOrderNotionalUsdt === 0 ? 35000 : 0 } : d
                        );
                        setRiskSavedMsg(null);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                        riskDraft.maxOrderNotionalUsdt === 0
                          ? 'bg-[var(--qd-accent)] text-white'
                          : 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      {riskDraft.maxOrderNotionalUsdt === 0 ? '已不限' : '不限制'}
                    </button>
                  </div>
                  <input
                    id="acct-max-notional"
                    type="number"
                    min={0}
                    step={500}
                    value={riskDraft.maxOrderNotionalUsdt}
                    onChange={(e) => {
                      setRiskDraft((d) =>
                        d ? { ...d, maxOrderNotionalUsdt: Math.max(0, Number(e.target.value) || 0) } : d
                      );
                      setRiskSavedMsg(null);
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs font-mono tabular-nums text-[var(--qd-text)] focus:outline-none focus:border-[var(--qd-accent)]"
                  />
                  <div className="text-[10px] text-[var(--qd-text-muted)]">
                    {riskDraft.maxOrderNotionalUsdt === 0 ? '0 = 不限制单笔名义金额' : '超过此名义金额将拦单'}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <label htmlFor="acct-max-dd" className="text-xs text-[var(--qd-text-secondary)]">
                      单日回撤熔断阈值 (%)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setRiskDraft((d) =>
                          d ? { ...d, maxDailyDrawdownPct: d.maxDailyDrawdownPct === 0 ? 10 : 0 } : d
                        );
                        setRiskSavedMsg(null);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                        riskDraft.maxDailyDrawdownPct === 0
                          ? 'bg-[var(--qd-accent)] text-white'
                          : 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      {riskDraft.maxDailyDrawdownPct === 0 ? '已关闭' : '不限制'}
                    </button>
                  </div>
                  <input
                    id="acct-max-dd"
                    type="number"
                    step="0.5"
                    min={0}
                    max={100}
                    value={riskDraft.maxDailyDrawdownPct}
                    onChange={(e) => {
                      setRiskDraft((d) =>
                        d ? { ...d, maxDailyDrawdownPct: Math.max(0, Number(e.target.value) || 0) } : d
                      );
                      setRiskSavedMsg(null);
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs font-mono tabular-nums text-[var(--qd-text)] focus:outline-none focus:border-[var(--qd-accent)]"
                  />
                  <div className="text-[10px] text-[var(--qd-text-muted)]">
                    {riskDraft.maxDailyDrawdownPct === 0 ? '0 = 关闭自动日回撤锁仓' : `当日亏损达 -${riskDraft.maxDailyDrawdownPct}% 停开新仓`}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <label htmlFor="acct-max-open-pos" className="text-xs text-[var(--qd-text-secondary)]">
                      最大并发持仓标的数
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setRiskDraft((d) =>
                          d ? { ...d, maxOpenPositions: d.maxOpenPositions === 0 ? 5 : 0 } : d
                        );
                        setRiskSavedMsg(null);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                        riskDraft.maxOpenPositions === 0
                          ? 'bg-[var(--qd-accent)] text-white'
                          : 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      {riskDraft.maxOpenPositions === 0 ? '已不限' : '不限制'}
                    </button>
                  </div>
                  <input
                    id="acct-max-open-pos"
                    type="number"
                    min={0}
                    max={100}
                    aria-label="最大并发持仓上限"
                    value={riskDraft.maxOpenPositions}
                    onChange={(e) => {
                      const val = Math.max(0, Math.floor(Number(e.target.value) || 0));
                      setRiskDraft((d) => (d ? { ...d, maxOpenPositions: val } : d));
                      setRiskSavedMsg(null);
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs font-mono tabular-nums text-[var(--qd-text)] focus:outline-none focus:border-[var(--qd-accent)]"
                  />
                  <div className="text-[10px] text-[var(--qd-text-muted)]">
                    {riskDraft.maxOpenPositions === 0 ? '0 = 不限制同时持仓个数' : `最多同时持有 ${riskDraft.maxOpenPositions} 个标的`}
                  </div>
                </div>

                <label className="space-y-1.5">
                  <span className="block text-xs text-[var(--qd-text-secondary)]">默认止损比例 (%)</span>
                  <input
                    type="number"
                    step="0.5"
                    min={0.5}
                    max={50}
                    value={riskDraft.defaultStopLossPct}
                    onChange={(e) => {
                      setRiskDraft((d) =>
                        d ? { ...d, defaultStopLossPct: Math.max(0.5, Number(e.target.value) || 0.5) } : d
                      );
                      setRiskSavedMsg(null);
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs font-mono tabular-nums text-[var(--qd-text)] focus:outline-none focus:border-[var(--qd-accent)]"
                  />
                </label>

                <label className="space-y-1.5">
                  <span className="block text-xs text-[var(--qd-text-secondary)]">默认止盈比例 (%)</span>
                  <input
                    type="number"
                    step="0.5"
                    min={1}
                    max={200}
                    value={riskDraft.defaultTakeProfitPct}
                    onChange={(e) => {
                      setRiskDraft((d) =>
                        d ? { ...d, defaultTakeProfitPct: Math.max(1, Number(e.target.value) || 1) } : d
                      );
                      setRiskSavedMsg(null);
                    }}
                    className="w-full px-3 py-2 rounded-md bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs font-mono tabular-nums text-[var(--qd-text)] focus:outline-none focus:border-[var(--qd-accent)]"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-[var(--qd-border)]">
                <span className="text-xs text-[var(--qd-up)]">
                  {riskSavedMsg ?? ''}
                </span>
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => {
                    onSaveRiskConfig({ ...riskDraft });
                    setRiskSavedMsg('已保存并即时生效至所有下单面板。');
                  }}
                >
                  保存账号下单设置
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })()}

      {/* Main Two-Column Workbench: Transfer Form + Wallet Assets / History */}
      <div className={sectionTab === 'wallet' ? 'grid grid-cols-1 lg:grid-cols-12 gap-5 items-start' : 'hidden'}>
        {/* Left: Internal Fund Transfer Workbench */}
        <section
          data-testid="transfer-workbench"
          className="lg:col-span-5 rounded-lg border border-[#1E222C] bg-[#0F1117] p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-white">内部资金划转</h2>
              <p className="text-[11px] text-neutral-400 mt-0.5">
                {isLiveView
                  ? '0 手续费秒级到账 · 服务端签名直连交易所万向划转'
                  : '请先连接实盘交易所 API 后再发起真实资金划转'}
              </p>
            </div>
            <span className="text-[11px] font-mono text-neutral-500">0 手续费</span>
          </div>

          {/* Direction Preset Selector */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded bg-[#090A0D] border border-[#1F2430]">
            {isPortfolioMargin ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setDirection('MAIN_PORTFOLIO_MARGIN');
                    setFeedback(null);
                  }}
                  className={`py-1.5 text-xs font-medium rounded transition-colors ${
                    direction === 'MAIN_PORTFOLIO_MARGIN'
                      ? 'bg-sky-500/20 text-sky-200 border border-sky-500/45'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  现货 → 统一账户
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDirection('PORTFOLIO_MARGIN_MAIN');
                    setFeedback(null);
                  }}
                  className={`py-1.5 text-xs font-medium rounded transition-colors ${
                    direction === 'PORTFOLIO_MARGIN_MAIN'
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/45'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  统一账户 → 现货
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setDirection('MAIN_UMFUTURE');
                    setFeedback(null);
                  }}
                  className={`py-1.5 text-xs font-medium rounded transition-colors ${
                    direction === 'MAIN_UMFUTURE'
                      ? 'bg-sky-500/20 text-sky-200 border border-sky-500/45'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  现货 → U本位合约
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDirection('UMFUTURE_MAIN');
                    setFeedback(null);
                  }}
                  className={`py-1.5 text-xs font-medium rounded transition-colors ${
                    direction === 'UMFUTURE_MAIN'
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/45'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  U本位合约 → 现货
                </button>
              </>
            )}
            {isLiveView && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setDirection('MAIN_FUNDING');
                    setFeedback(null);
                  }}
                  className={`py-1.5 text-xs font-medium rounded transition-colors ${
                    direction === 'MAIN_FUNDING'
                      ? 'bg-amber-500/20 text-amber-200 border border-amber-500/45'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  现货 → 资金账户
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDirection('FUNDING_MAIN');
                    setFeedback(null);
                  }}
                  className={`py-1.5 text-xs font-medium rounded transition-colors ${
                    direction === 'FUNDING_MAIN'
                      ? 'bg-amber-500/20 text-amber-200 border border-amber-500/45'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  资金账户 → 现货
                </button>
              </>
            )}
          </div>

          {/* From -> To Visual Card + Swap Button */}
          <div className="relative rounded-lg border border-[#222736] bg-[#0B0D12] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-neutral-500">从 (转出账户)</span>
              <span data-testid="transfer-from-label" className="text-xs font-semibold text-white">
                {directionMeta.fromLabel}
              </span>
            </div>
            <div className="border-t border-[#1A1E28] relative flex justify-center">
              <button
                type="button"
                data-testid="swap-transfer-direction"
                onClick={handleSwapDirection}
                aria-label="互换划转方向"
                title="互换转出与转入账户"
                className="-my-3.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#151924] hover:bg-[#1E2434] border border-[#2A3142] text-[11px] text-sky-300 transition-colors"
              >
                <ArrowDownUp className="h-3 w-3" />
                <span>方向互换</span>
              </button>
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-neutral-500">到 (转入账户)</span>
              <span data-testid="transfer-to-label" className="text-xs font-semibold text-sky-300">
                {directionMeta.toLabel}
              </span>
            </div>
          </div>

          <form onSubmit={handleSubmitTransfer} className="space-y-3.5">
            {/* Asset selector */}
            <div className="space-y-1.5">
              <label htmlFor="transfer-asset-select" className="block text-xs text-neutral-400">
                划转币种
              </label>
              <select
                id="transfer-asset-select"
                value={asset}
                onChange={(e) => {
                  setAsset(e.target.value);
                  setAmountInput('');
                  setFeedback(null);
                }}
                className="w-full h-9 px-3 rounded bg-[#090A0D] border border-[#242938] text-xs font-mono text-white focus:outline-none focus:border-sky-500"
              >
                {assetOptions.map((opt) => (
                  <option key={opt.asset} value={opt.asset}>
                    {opt.asset}（可用 {fmtQty(opt.available)}）
                  </option>
                ))}
              </select>
            </div>

            {/* Amount input + Quick Percentage Buttons */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="transfer-amount-input" className="text-neutral-400">
                  划转数量 ({asset})
                </label>
                <span className="font-mono tabular-nums text-[11px] text-neutral-400">
                  {Number.isFinite(sourceAvailable)
                    ? `可转 ${fmtQty(sourceAvailable)} ${asset}`
                    : '由币安资金账户实时校验'}
                </span>
              </div>
              <div className="relative">
                <input
                  id="transfer-amount-input"
                  data-testid="transfer-amount-input"
                  type="number"
                  step="any"
                  min="0"
                  placeholder={`输入划转 ${asset} 数量`}
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    setFeedback(null);
                  }}
                  className="w-full h-10 pl-3 pr-16 rounded bg-[#090A0D] border border-[#242938] text-sm font-mono tabular-nums text-white placeholder:text-neutral-600 focus:outline-none focus:border-sky-500"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-mono text-neutral-500">
                  {asset}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                {[
                  { label: '25%', val: 0.25 },
                  { label: '50%', val: 0.5 },
                  { label: '75%', val: 0.75 },
                  { label: '全部', val: 1 },
                ].map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => handleQuickPct(chip.val)}
                    disabled={!Number.isFinite(sourceAvailable) || sourceAvailable <= 0}
                    className="py-1 rounded bg-[#141721] hover:bg-[#1C2130] border border-[#232837] text-[11px] font-mono text-neutral-300 hover:text-white transition-colors disabled:opacity-40"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Security & Permission Guidance */}
            <div className="rounded border border-[#1E2330] bg-[#0B0D12] px-3 py-2 text-[11px] text-neutral-400 flex items-start gap-2">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>
                实盘划转需服务端开启 LIVE_TRADING_ENABLED=true 且币安 API 勾选「允许万向划转」；划转提交后系统会自动重新同步现货与合约余额。
              </span>
            </div>

            {feedback && (
              <div
                data-testid="transfer-feedback"
                role="alert"
                className={`rounded border px-3 py-2 text-xs flex items-start gap-2 ${
                  feedback.ok
                    ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                    : 'border-rose-500/45 bg-rose-950/35 text-rose-200'
                }`}
              >
                {feedback.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                )}
                <span>{feedback.message}</span>
              </div>
            )}

            <button
              type="submit"
              data-testid="submit-transfer-btn"
              disabled={submitting}
              className={`w-full py-2.5 rounded text-xs font-semibold transition-colors disabled:opacity-50 ${
                direction === 'MAIN_UMFUTURE'
                  ? 'bg-sky-500 hover:bg-sky-400 text-[#04131E]'
                  : 'bg-[#0ECB81] hover:bg-[#12dc8e] text-[#051810]'
              }`}
            >
              {submitting
                ? '正在提交划转...'
                : `确认划转至 ${directionMeta.toLabel.split(' ')[0]}`}
            </button>
          </form>
        </section>

        {/* Right: Tabbed Asset Breakdown & Transfer History */}
        <section
          data-testid="account-details-panel"
          className="lg:col-span-7 rounded-lg border border-[#1E222C] bg-[#0F1117] overflow-hidden"
        >
          <div className="px-4 border-b border-[#1D2029] flex flex-wrap items-center justify-between gap-2">
            <div role="tablist" aria-label="账户明细切换" className="flex items-center gap-5">
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === 'spot'}
                onClick={() => setDetailTab('spot')}
                className={`py-3 text-xs font-medium border-b-2 transition-colors ${
                  detailTab === 'spot'
                    ? 'border-emerald-400 text-white'
                    : 'border-transparent text-neutral-400 hover:text-neutral-200'
                }`}
              >
                现货钱包资产 ({spotRows.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === 'futures'}
                onClick={() => setDetailTab('futures')}
                className={`py-3 text-xs font-medium border-b-2 transition-colors ${
                  detailTab === 'futures'
                    ? 'border-sky-400 text-white'
                    : 'border-transparent text-neutral-400 hover:text-neutral-200'
                }`}
              >
                U本位合约资产与持仓 ({futuresBalanceRows.length + futuresPositions.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === 'history'}
                data-testid="account-history-tab"
                onClick={() => setDetailTab('history')}
                className={`py-3 text-xs font-medium border-b-2 transition-colors ${
                  detailTab === 'history'
                    ? 'border-blue-400 text-white'
                    : 'border-transparent text-neutral-400 hover:text-neutral-200'
                }`}
              >
                划转流水 ({mergedTransferHistory.length})
              </button>
            </div>

            {detailTab === 'history' && isLiveView && (
              <button
                type="button"
                onClick={() => onRefreshTransferHistory(activeVenueId)}
                disabled={loadingTransferHistory}
                className="inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-white transition-colors"
              >
                <RefreshCw className={`h-3 w-3 ${loadingTransferHistory ? 'animate-spin text-sky-400' : ''}`} />
                <span>刷新流水</span>
              </button>
            )}
          </div>

          {/* Spot Wallet Assets Table */}
          {detailTab === 'spot' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B0D12] text-[11px] text-neutral-500 border-b border-[#1A1E28]">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">币种</th>
                    <th className="py-2.5 px-3 font-medium text-right">可用数量</th>
                    <th className="py-2.5 px-3 font-medium text-right">冻结/挂单</th>
                    <th className="py-2.5 px-3 font-medium text-right">USD 估值</th>
                    <th className="py-2.5 px-3 font-medium text-right">成本 / 浮盈亏</th>
                    <th className="py-2.5 px-4 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#171A23] font-mono tabular-nums">
                  {spotRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-neutral-500 font-sans">
                        暂无现货资产余额。
                      </td>
                    </tr>
                  ) : (
                    spotRows.map((row) => {
                      const cleanBase = row.isEarn ? row.asset.slice(2) : row.asset;
                      const isStable = cleanBase === 'USDT' || cleanBase === 'USDC' || cleanBase === 'FDUSD';
                      const pairSym = `${cleanBase}/USDT`;
                      return (
                        <tr key={`${row.asset}-${row.isEarn ? 'earn' : 'spot'}`} className="hover:bg-[#131722]/60">
                          <td className="py-2.5 px-4 font-sans">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-white">{row.asset}</span>
                              {row.isEarn && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                  活期理财
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right text-neutral-200">{fmtQty(row.free)}</td>
                          <td className="py-2.5 px-3 text-right text-neutral-500">{fmtQty(row.locked)}</td>
                          <td className="py-2.5 px-3 text-right text-white font-medium">
                            ${fmtUsd(row.usdValue ?? 0)}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {isStable ? (
                              <span className="text-neutral-500">—</span>
                            ) : row.avgCostUsd ? (
                              <div>
                                <div className="text-neutral-300">${row.avgCostUsd.toFixed(2)}</div>
                                {row.unrealizedPnlUsd !== null && row.unrealizedPnlUsd !== undefined && (
                                  <div
                                    className={`text-[10px] ${
                                      row.unrealizedPnlUsd >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                    }`}
                                  >
                                    {row.unrealizedPnlUsd >= 0 ? '+' : ''}${row.unrealizedPnlUsd.toFixed(2)}
                                    {row.unrealizedPnlPct !== null && row.unrealizedPnlPct !== undefined
                                      ? ` (${row.unrealizedPnlPct >= 0 ? '+' : ''}${row.unrealizedPnlPct.toFixed(2)}%)`
                                      : ''}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-neutral-500 text-[11px]">无成交成本</span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-right font-sans">
                            {isStable ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setDirection('MAIN_UMFUTURE');
                                  setAsset(cleanBase);
                                }}
                                className="text-[11px] text-sky-400 hover:text-sky-300"
                              >
                                转入合约
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onJumpToSymbol(pairSym, 'SPOT')}
                                className="inline-flex items-center gap-0.5 text-[11px] text-emerald-400 hover:text-emerald-300"
                              >
                                <span>去交易</span>
                                <ArrowUpRight className="h-3 w-3" />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Futures Margin Balances & Open Perpetual Positions */}
          {detailTab === 'futures' && (
            <div className="divide-y divide-[#1D2029]">
              <div className="p-4 space-y-2.5">
                <div className="text-xs font-medium text-neutral-300">U本位合约保证金资产</div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0B0D12] text-[11px] text-neutral-500 border-b border-[#1A1E28]">
                      <tr>
                        <th className="py-2 px-3 font-medium">保证金币种</th>
                        <th className="py-2 px-3 font-medium text-right">可用保证金</th>
                        <th className="py-2 px-3 font-medium text-right">持仓/挂单占用</th>
                        <th className="py-2 px-3 font-medium text-right">未实现盈亏</th>
                        <th className="py-2 px-3 font-medium text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#171A23] font-mono tabular-nums">
                      {futuresBalanceRows.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-5 text-center text-neutral-500 font-sans">
                            暂无 U本位合约保证金资产，可在左侧从现货划转 USDT 至合约钱包。
                          </td>
                        </tr>
                      ) : (
                        futuresBalanceRows.map((row) => (
                          <tr key={`fut-${row.asset}`} className="hover:bg-[#131722]/60">
                            <td className="py-2.5 px-3 font-semibold text-white font-sans">{row.asset}</td>
                            <td className="py-2.5 px-3 text-right text-sky-300">{fmtQty(row.free)}</td>
                            <td className="py-2.5 px-3 text-right text-neutral-400">{fmtQty(row.locked)}</td>
                            <td
                              className={`py-2.5 px-3 text-right ${
                                (row.unrealizedPnlUsd ?? 0) >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                              }`}
                            >
                              {(row.unrealizedPnlUsd ?? 0) >= 0 ? '+' : ''}$
                              {fmtUsd(row.unrealizedPnlUsd ?? 0)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-sans">
                              <button
                                type="button"
                                onClick={() => {
                                  setDirection('UMFUTURE_MAIN');
                                  setAsset(row.asset);
                                }}
                                className="text-[11px] text-emerald-400 hover:text-emerald-300"
                              >
                                转回现货
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="p-4 space-y-2.5">
                <div className="text-xs font-medium text-neutral-300">
                  当前永续合约持仓 ({futuresPositions.length})
                </div>
                {futuresPositions.length === 0 ? (
                  <p className="text-xs text-neutral-500 py-3">
                    当前无活跃 U本位合约持仓，划转保证金后可在「实时盯盘」切换永续合约开多/开空。
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#0B0D12] text-[11px] text-neutral-500 border-b border-[#1A1E28]">
                        <tr>
                          <th className="py-2 px-3 font-medium">合约标的</th>
                          <th className="py-2 px-3 font-medium">方向 / 杠杆</th>
                          <th className="py-2 px-3 font-medium text-right">持仓量</th>
                          <th className="py-2 px-3 font-medium text-right">开仓均价</th>
                          <th className="py-2 px-3 font-medium text-right">未实现盈亏</th>
                          <th className="py-2 px-3 font-medium text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#171A23] font-mono tabular-nums">
                        {futuresPositions.map((p) => {
                          const prec = getSymbolMeta(p.symbol).precision;
                          return (
                            <tr key={`fp-${p.symbol}-${p.side}`} className="hover:bg-[#131722]/60">
                              <td className="py-2.5 px-3 font-semibold text-white">{p.symbol}</td>
                              <td className="py-2.5 px-3 font-sans">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                    p.side === 'SHORT'
                                      ? 'bg-rose-500/20 text-rose-300'
                                      : 'bg-emerald-500/20 text-emerald-300'
                                  }`}
                                >
                                  {p.side === 'SHORT' ? '做空' : '做多'} {p.leverage ?? 1}x
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right text-neutral-200">{fmtQty(p.quantity)}</td>
                              <td className="py-2.5 px-3 text-right text-neutral-300">
                                {p.avgEntryPrice.toFixed(prec)}
                              </td>
                              <td
                                className={`py-2.5 px-3 text-right ${
                                  (p.unrealizedPnl ?? 0) >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                }`}
                              >
                                {(p.unrealizedPnl ?? 0) >= 0 ? '+' : ''}${fmtUsd(p.unrealizedPnl ?? 0)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-sans">
                                <button
                                  type="button"
                                  onClick={() => onJumpToSymbol(p.symbol.replace(':PERP', ''), 'FUTURES')}
                                  className="inline-flex items-center gap-0.5 text-[11px] text-sky-400 hover:text-sky-300"
                                >
                                  <span>去盯盘</span>
                                  <ArrowUpRight className="h-3 w-3" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Transfer History Table */}
          {detailTab === 'history' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B0D12] text-[11px] text-neutral-500 border-b border-[#1A1E28]">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">时间</th>
                    <th className="py-2.5 px-3 font-medium">划转方向</th>
                    <th className="py-2.5 px-3 font-medium">币种</th>
                    <th className="py-2.5 px-3 font-medium text-right">划转数量</th>
                    <th className="py-2.5 px-3 font-medium">通道</th>
                    <th className="py-2.5 px-4 font-medium text-right">状态</th>
                  </tr>
                </thead>
                <tbody
                  data-testid="transfer-history-rows"
                  className="divide-y divide-[#171A23] font-mono tabular-nums"
                >
                  {mergedTransferHistory.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-neutral-500 font-sans">
                        暂无资金划转记录，在左侧提交划转后将实时记录流水。
                      </td>
                    </tr>
                  ) : (
                    mergedTransferHistory.map((rec) => {
                      const dMeta = TRANSFER_DIRECTION_META[rec.direction];
                      return (
                        <tr key={rec.id} className="hover:bg-[#131722]/60">
                          <td className="py-2.5 px-4 text-neutral-400">
                            {new Date(rec.timestamp * 1000).toLocaleString('zh-CN', {
                              month: '2-digit',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                              hour12: false,
                            })}
                          </td>
                          <td className="py-2.5 px-3 font-sans text-neutral-200">
                            {dMeta?.shortLabel ?? rec.direction}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-white">{rec.asset}</td>
                          <td className="py-2.5 px-3 text-right text-white font-medium">
                            {fmtQty(rec.amount)}
                          </td>
                          <td className="py-2.5 px-3 font-sans text-[11px] text-neutral-400">
                            {rec.executionChannel === 'LIVE_API' ? '币安实盘' : '模拟账户'}
                          </td>
                          <td className="py-2.5 px-4 text-right font-sans">
                            <span
                              className={`text-[11px] px-1.5 py-0.5 rounded ${
                                rec.status === 'CONFIRMED'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : rec.status === 'FAILED'
                                    ? 'bg-rose-500/15 text-rose-300'
                                    : 'bg-amber-500/15 text-amber-300'
                              }`}
                            >
                              {rec.status === 'CONFIRMED'
                                ? '已到账'
                                : rec.status === 'FAILED'
                                  ? '失败'
                                  : '处理中'}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
