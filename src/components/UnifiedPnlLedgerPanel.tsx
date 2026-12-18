import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Info,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type {
  ExternalCapitalFlowChannel,
  SymbolId,
  UnifiedPnlAssetSummary,
  UnifiedPnlDailyPoint,
  UnifiedPnlLedgerPayload,
  UnifiedPnlMarketBucket,
  UnifiedPnlTradeRow,
} from '../quant/types';

interface UnifiedPnlLedgerPanelProps {
  ledger: UnifiedPnlLedgerPayload | null;
  loading: boolean;
  isLiveView: boolean;
  lookbackDays: 30 | 90 | 180;
  onChangeLookbackDays: (days: 30 | 90 | 180) => void;
  onRefresh: (forceRefresh: boolean) => void;
  onJumpToSymbol: (symbol: SymbolId, marketType?: 'SPOT' | 'FUTURES') => void;
}

const fmtUsd = (v: number) =>
  Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtSignedUsd = (v: number) => `${v >= 0 ? '+' : '-'}$${fmtUsd(v)}`;

const fmtQty = (v: number) => {
  if (!Number.isFinite(v)) return '0';
  const abs = Math.abs(v);
  if (abs >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (abs >= 1) return v.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return v.toLocaleString('en-US', { maximumFractionDigits: 6 });
};

const BUCKET_META: Record<
  UnifiedPnlMarketBucket,
  { label: string; short: string; accent: string }
> = {
  STOCK_SPOT: { label: '股票现货 / 代币化美股', short: '股票现货', accent: 'text-sky-400' },
  CRYPTO_SPOT: { label: '加密现货', short: '加密现货', accent: 'text-emerald-400' },
  FUTURES: { label: '历史合约 / 统一账户', short: '合约', accent: 'text-amber-400' },
};

const ACTION_LABELS: Record<UnifiedPnlTradeRow['action'], string> = {
  OPEN: '建仓买入',
  ADD: '加仓买入',
  REDUCE: '减仓卖出',
  CLOSE: '清仓卖出',
  FUNDING: '资金费率',
  INCOME: '合约结算',
};

const EXTERNAL_CHANNEL_LABELS: Record<ExternalCapitalFlowChannel, string> = {
  C2C_BUY: 'C2C 买币',
  C2C_SELL: 'C2C 卖币',
  DEPOSIT: '链上充币',
  WITHDRAW: '链上提币',
  FIAT_DEPOSIT: '法币入金',
  FIAT_WITHDRAW: '法币提现',
  PAY_IN: 'Pay 收款',
  PAY_OUT: 'Pay 付款',
};

const fmtCny = (v: number) =>
  Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtShortDateTime = (tsSec: number) => {
  if (!Number.isFinite(tsSec) || tsSec <= 0) return '—';
  const d = new Date(tsSec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function CumulativePnlCurve({ points }: { points: UnifiedPnlDailyPoint[] }) {
  if (points.length < 2) {
    return (
      <div className="h-[150px] flex items-center justify-center text-xs text-[#787B86] border border-[#1E222D] rounded bg-[#0E121B]">
        历史已实现成交天数不足 2 天，暂无法绘制累计收益曲线。
      </div>
    );
  }

  const width = 760;
  const height = 152;
  const padL = 60;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const vals = points.map((p) => p.cumulativePnlUsd);
  const minVal = Math.min(0, ...vals);
  const maxVal = Math.max(0, ...vals);
  const span = Math.max(1, maxVal - minVal);

  const toX = (idx: number) => padL + (idx / Math.max(1, points.length - 1)) * plotW;
  const toY = (val: number) => padT + ((maxVal - val) / span) * plotH;
  const zeroY = toY(0);

  const linePath = points
    .map(
      (p, idx) =>
        `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(p.cumulativePnlUsd).toFixed(1)}`
    )
    .join(' ');
  const areaPath = `${linePath} L ${toX(points.length - 1).toFixed(1)} ${zeroY.toFixed(1)} L ${toX(0).toFixed(1)} ${zeroY.toFixed(1)} Z`;

  const lastVal = vals[vals.length - 1];
  const isPositive = lastVal >= 0;
  const strokeColor = isPositive ? '#26A69A' : '#EF5350';
  const fillId = isPositive ? 'pnlGradPos' : 'pnlGradNeg';

  const firstDate = points[0].date;
  const midDate = points[Math.floor(points.length / 2)].date;
  const lastDate = points[points.length - 1].date;

  return (
    <div className="rounded border border-[#1E222D] bg-[#0E121B] p-3">
      <div className="flex items-center justify-between text-[11px] mb-2">
        <span className="font-medium text-[#D1D4DC]">
          累计已实现净盈亏曲线（含手续费与资金费率）
        </span>
        <span
          className={`font-mono tabular-nums font-semibold ${
            isPositive ? 'text-[#26A69A]' : 'text-[#EF5350]'
          }`}
        >
          期末 {fmtSignedUsd(lastVal)}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[148px] block"
        role="img"
        aria-label="累计已实现净盈亏曲线图"
      >
        <defs>
          <linearGradient id="pnlGradPos" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#26A69A" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#26A69A" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id="pnlGradNeg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#EF5350" stopOpacity="0.03" />
            <stop offset="100%" stopColor="#EF5350" stopOpacity="0.28" />
          </linearGradient>
        </defs>

        <line
          x1={padL}
          y1={zeroY}
          x2={width - padR}
          y2={zeroY}
          stroke="#2A2E39"
          strokeDasharray="4 4"
          strokeWidth="1"
        />

        <text
          x={padL - 8}
          y={padT + 4}
          textAnchor="end"
          fill="#787B86"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          {fmtSignedUsd(maxVal)}
        </text>
        {Math.abs(zeroY - padT) > 13 && Math.abs(padT + plotH - zeroY) > 13 && (
          <text
            x={padL - 8}
            y={zeroY + 3}
            textAnchor="end"
            fill="#787B86"
            fontSize="10"
            fontFamily="JetBrains Mono, monospace"
          >
            $0
          </text>
        )}
        <text
          x={padL - 8}
          y={padT + plotH + 3}
          textAnchor="end"
          fill="#787B86"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          {fmtSignedUsd(minVal)}
        </text>

        <path d={areaPath} fill={`url(#${fillId})`} />
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2"
          strokeLinejoin="round"
        />

        <circle
          cx={toX(points.length - 1)}
          cy={toY(lastVal)}
          r="3.5"
          fill={strokeColor}
          stroke="#131722"
          strokeWidth="1.5"
        />

        <text
          x={padL}
          y={height - 6}
          textAnchor="start"
          fill="#787B86"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          {firstDate}
        </text>
        <text
          x={padL + plotW / 2}
          y={height - 6}
          textAnchor="middle"
          fill="#787B86"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          {midDate}
        </text>
        <text
          x={width - padR}
          y={height - 6}
          textAnchor="end"
          fill="#787B86"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          {lastDate}
        </text>
      </svg>
    </div>
  );
}

export function UnifiedPnlLedgerPanel({
  ledger,
  loading,
  isLiveView,
  lookbackDays,
  onChangeLookbackDays,
  onRefresh,
  onJumpToSymbol,
}: UnifiedPnlLedgerPanelProps) {
  const [bucketFilter, setBucketFilter] = useState<'ALL' | UnifiedPnlMarketBucket>('ALL');
  const [tradeLimit, setTradeLimit] = useState(30);
  const [showFlowAudit, setShowFlowAudit] = useState(false);

  const filteredAssets = useMemo<UnifiedPnlAssetSummary[]>(() => {
    if (!ledger) return [];
    if (bucketFilter === 'ALL') return ledger.byAsset;
    return ledger.byAsset.filter((a) => a.marketBucket === bucketFilter);
  }, [ledger, bucketFilter]);

  const filteredTrades = useMemo<UnifiedPnlTradeRow[]>(() => {
    if (!ledger) return [];
    if (bucketFilter === 'ALL') return ledger.recentTrades;
    return ledger.recentTrades.filter((t) => t.marketBucket === bucketFilter);
  }, [ledger, bucketFilter]);

  const gt = ledger?.grandTotal ?? null;
  const stockBucket = ledger?.buckets.stockSpot ?? null;
  const cryptoBucket = ledger?.buckets.cryptoSpot ?? null;
  const futuresBucket = ledger?.buckets.futures ?? null;
  const capitalFlow = ledger?.futuresCapitalFlow ?? null;
  const allWalletRecon = ledger?.allWalletReconciliation ?? null;
  const hasTrueAllWalletPnl =
    allWalletRecon?.trueAllWalletPnlUsd !== null &&
    allWalletRecon?.trueAllWalletPnlUsd !== undefined;
  const primaryNetPnlUsd = hasTrueAllWalletPnl
    ? allWalletRecon!.trueAllWalletPnlUsd!
    : (gt?.totalNetPnlUsd ?? 0);

  return (
    <div data-testid="unified-pnl-ledger" className="space-y-5">
      {/* Control Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#D1D4DC]">
            全市场统一盈亏总账（历史合约 + 股票现货 + 加密现货 + 当前持仓）
          </h2>
          <p className="text-[11px] text-[#787B86] mt-0.5">
            {ledger
              ? `统计区间近 ${ledger.lookbackDays} 天 · 汇总 ${ledger.byAsset.length} 个标的 · ${ledger.grandTotal.totalTrades} 笔成交与结算记录`
              : '拉取币安历史撮合、闪兑、合约与统一账户数据，合并计算已实现与未实现盈亏'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isLiveView && (
            <div
              role="group"
              aria-label="历史盈亏回溯天数"
              className="inline-flex p-0.5 rounded bg-[#0E121B] border border-[#2A2E39]"
            >
              {([30, 90, 180] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => onChangeLookbackDays(d)}
                  className={`px-2.5 py-1 text-[11px] font-mono rounded transition-colors ${
                    lookbackDays === d
                      ? 'bg-[#2962FF] text-white font-medium'
                      : 'text-[#787B86] hover:text-[#D1D4DC]'
                  }`}
                >
                  近{d}天
                </button>
              ))}
            </div>
          )}

          {isLiveView && (
            <button
              type="button"
              data-testid="pnl-refresh-btn"
              onClick={() => onRefresh(true)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#2A2E39] bg-[#1E222D] hover:bg-[#2A2E39] text-xs font-medium text-[#D1D4DC] transition-colors disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#5B8DEF]' : ''}`}
              />
              <span>{loading ? '拉取历史成交中...' : '重新拉取历史'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Loading State */}
      {loading && !ledger && (
        <div className="rounded border border-[#1E222D] bg-[#131722] p-8 text-center text-xs text-[#787B86] space-y-2">
          <RefreshCw className="h-5 w-5 animate-spin text-[#5B8DEF] mx-auto" />
          <div>正在聚合币安历史股票现货、加密现货、闪兑与统一账户合约流水，请稍候...</div>
        </div>
      )}

      {ledger && gt && (
        <>
          {/* Grand Total KPI Strip */}
          <div data-testid="pnl-grand-kpis" className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="rounded border border-[#1E222D] bg-[#131722] p-3.5 space-y-1">
              <div className="text-[11px] text-[#787B86] flex items-center justify-between">
                <span>{hasTrueAllWalletPnl ? '全账户真实净盈亏' : '全账户总净盈亏'}</span>
                {primaryNetPnlUsd >= 0 ? (
                  <TrendingUp className="h-3.5 w-3.5 text-[#26A69A]" />
                ) : (
                  <TrendingDown className="h-3.5 w-3.5 text-[#EF5350]" />
                )}
              </div>
              <div
                data-testid="pnl-grand-total"
                className={`text-xl font-bold font-mono tabular-nums ${
                  primaryNetPnlUsd >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'
                }`}
              >
                {fmtSignedUsd(primaryNetPnlUsd)}
              </div>
              <div className="text-[10.5px] font-mono tabular-nums text-[#787B86]">
                {hasTrueAllWalletPnl
                  ? `净入金口径${
                      allWalletRecon?.trueAllWalletRoiPct !== null &&
                      allWalletRecon?.trueAllWalletRoiPct !== undefined
                        ? ` · ${allWalletRecon.trueAllWalletRoiPct >= 0 ? '+' : ''}${allWalletRecon.trueAllWalletRoiPct.toFixed(2)}%`
                        : ''
                    } · 含跨钱包`
                  : '仅计逐笔可核验成交 · 不含充提/划转'}
              </div>
            </div>

            <div className="rounded border border-[#1E222D] bg-[#131722] p-3.5 space-y-1">
              <div className="text-[11px] text-[#787B86]">
                {hasTrueAllWalletPnl ? '逐笔可核验成交盈亏' : '历史已实现盈亏'}
              </div>
              <div
                className={`text-xl font-bold font-mono tabular-nums ${
                  (hasTrueAllWalletPnl ? gt.totalNetPnlUsd : gt.realizedPnlUsd) >= 0
                    ? 'text-[#26A69A]'
                    : 'text-[#EF5350]'
                }`}
              >
                {fmtSignedUsd(hasTrueAllWalletPnl ? gt.totalNetPnlUsd : gt.realizedPnlUsd)}
              </div>
              <div className="text-[10.5px] font-mono tabular-nums text-[#787B86]">
                {hasTrueAllWalletPnl
                  ? `近${ledger.lookbackDays}天现货+合约闭环成交`
                  : '已匹配买入成本的已卖出/平仓成交'}
              </div>
            </div>

            <div className="rounded border border-[#1E222D] bg-[#131722] p-3.5 space-y-1">
              <div className="text-[11px] text-[#787B86]">当前持仓浮盈亏</div>
              <div
                className={`text-xl font-bold font-mono tabular-nums ${
                  gt.unrealizedPnlUsd >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'
                }`}
              >
                {fmtSignedUsd(gt.unrealizedPnlUsd)}
              </div>
              <div className="text-[10.5px] font-mono tabular-nums text-[#787B86]">
                按实时市价重估
              </div>
            </div>

            <div className="rounded border border-[#1E222D] bg-[#131722] p-3.5 space-y-1">
              <div className="text-[11px] text-[#787B86]">手续费与资金费率</div>
              <div className="text-xl font-bold font-mono tabular-nums text-[#D1D4DC]">
                {fmtSignedUsd(gt.fundingFeeUsd - gt.commissionUsd)}
              </div>
              <div className="text-[10.5px] font-mono tabular-nums text-[#787B86]">
                佣金 -${fmtUsd(gt.commissionUsd)}（现货已计入成本）
              </div>
            </div>

            <div className="rounded border border-[#1E222D] bg-[#131722] p-3.5 space-y-1">
              <div className="text-[11px] text-[#787B86]">综合胜率 / 盈亏比</div>
              <div className="text-xl font-bold font-mono tabular-nums text-white">
                {gt.winRatePct !== null ? `${gt.winRatePct.toFixed(1)}%` : '—'}
                <span className="text-xs font-normal text-[#787B86] ml-1.5">
                  PF {gt.profitFactor !== null ? gt.profitFactor.toFixed(2) : '—'}
                </span>
              </div>
              <div className="text-[10.5px] font-mono tabular-nums text-[#787B86]">
                盈 {gt.closedProfitCount} 笔 / 亏 {gt.closedLossCount} 笔
              </div>
            </div>
          </div>

          {/* All-Wallet Net-Deposit Reconciliation Panel */}
          {allWalletRecon && allWalletRecon.available && (
            <div
              data-testid="all-wallet-reconciliation"
              className="rounded border border-[#1E222D] bg-[#0E121B] p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#2962FF] shrink-0" />
                  <span className="text-xs font-semibold text-[#D1D4DC]">
                    全钱包净入金总对账（近 {allWalletRecon.coverageDays} 天 C2C + 链上充提 + 法币/Pay · 自动排除内部划转）
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="toggle-external-flow-audit"
                  aria-expanded={showFlowAudit}
                  onClick={() => setShowFlowAudit((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2962FF] hover:opacity-80 cursor-pointer"
                >
                  <span>
                    {showFlowAudit
                      ? '收起充提与 C2C 流水'
                      : `核对充提与 C2C 明细（${allWalletRecon.records.length} 笔）`}
                  </span>
                  {showFlowAudit ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono tabular-nums">
                <div className="rounded border border-[#1E222D] bg-[#131722] p-3 space-y-0.5">
                  <div className="text-[11px] font-sans text-[#787B86]">当前全钱包总资产</div>
                  <div className="text-base font-bold text-white">
                    ${fmtUsd(allWalletRecon.allWalletsEquityUsd)}
                  </div>
                  <div className="text-[10.5px] font-sans text-[#787B86]">
                    {allWalletRecon.avgC2cCnyRate
                      ? `约 ¥${fmtCny(allWalletRecon.allWalletsEquityUsd * allWalletRecon.avgC2cCnyRate)} · `
                      : ''}
                    资金钱包 ${fmtUsd(allWalletRecon.fundingWalletUsd)}
                  </div>
                </div>

                <div className="rounded border border-[#1E222D] bg-[#131722] p-3 space-y-0.5">
                  <div className="text-[11px] font-sans text-[#787B86]">
                    累计净入金（实际投入本金）
                  </div>
                  <div className="text-base font-bold text-[#D1D4DC]">
                    ${fmtUsd(allWalletRecon.netDepositUsd)}
                  </div>
                  <div className="text-[10.5px] font-sans text-[#787B86]">
                    {allWalletRecon.avgC2cCnyRate
                      ? `约 ¥${fmtCny(allWalletRecon.netDepositUsd * allWalletRecon.avgC2cCnyRate)}（C2C 净买 ¥${fmtCny(allWalletRecon.netC2cCny)}）`
                      : `流入 $${fmtUsd(allWalletRecon.totalInflowUsd)} − 流出 $${fmtUsd(allWalletRecon.totalOutflowUsd)}`}
                  </div>
                </div>

                <div className="rounded border border-[#1E222D] bg-[#131722] p-3 space-y-0.5">
                  <div className="text-[11px] font-sans text-[#787B86]">
                    全账户真实净盈亏（净入金口径）
                  </div>
                  <div
                    data-testid="all-wallet-true-pnl"
                    className={`text-base font-bold ${
                      allWalletRecon.trueAllWalletPnlUsd === null
                        ? 'text-[#787B86]'
                        : allWalletRecon.trueAllWalletPnlUsd >= 0
                          ? 'text-[#26A69A]'
                          : 'text-[#EF5350]'
                    }`}
                  >
                    {allWalletRecon.trueAllWalletPnlUsd !== null
                      ? fmtSignedUsd(allWalletRecon.trueAllWalletPnlUsd)
                      : '—'}
                  </div>
                  <div className="text-[10.5px] font-sans text-[#787B86]">
                    {allWalletRecon.trueAllWalletPnlUsd !== null && allWalletRecon.avgC2cCnyRate
                      ? `约 ${allWalletRecon.trueAllWalletPnlUsd >= 0 ? '+' : '-'}¥${fmtCny(
                          Math.abs(allWalletRecon.trueAllWalletPnlUsd) * allWalletRecon.avgC2cCnyRate
                        )}`
                      : '总资产 − 历史净入金'}
                  </div>
                </div>

                <div className="rounded border border-[#1E222D] bg-[#131722] p-3 space-y-0.5">
                  <div className="text-[11px] font-sans text-[#787B86]">
                    跨钱包 / 未闭环盈亏差额
                  </div>
                  <div
                    className={`text-base font-bold ${
                      allWalletRecon.crossWalletGapUsd === null
                        ? 'text-[#787B86]'
                        : allWalletRecon.crossWalletGapUsd >= 0
                          ? 'text-[#26A69A]'
                          : 'text-[#EF5350]'
                    }`}
                  >
                    {allWalletRecon.crossWalletGapUsd !== null
                      ? fmtSignedUsd(allWalletRecon.crossWalletGapUsd)
                      : '—'}
                  </div>
                  <div className="text-[10.5px] font-sans text-[#787B86]">
                    资金钱包/链上/未匹配卖出贡献
                  </div>
                </div>
              </div>

              {allWalletRecon.notes.length > 0 && (
                <div className="text-[11px] text-[#9CA3AF] leading-relaxed">
                  {allWalletRecon.notes.join(' ')}
                </div>
              )}

              {showFlowAudit && (
                <div className="pt-2 border-t border-[#1E222D] space-y-2.5">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-[#9CA3AF]">
                    <span>总流入 +${fmtUsd(allWalletRecon.totalInflowUsd)}</span>
                    <span>总流出 -${fmtUsd(allWalletRecon.totalOutflowUsd)}</span>
                    {allWalletRecon.c2cBuyCny > 0 && (
                      <span>
                        C2C 买入 ¥{fmtCny(allWalletRecon.c2cBuyCny)} / 卖出 ¥
                        {fmtCny(allWalletRecon.c2cSellCny)}
                        {allWalletRecon.avgC2cCnyRate
                          ? `（均价 ${allWalletRecon.avgC2cCnyRate.toFixed(2)}）`
                          : ''}
                      </span>
                    )}
                  </div>

                  {allWalletRecon.records.length === 0 ? (
                    <div className="text-xs text-[#787B86] py-3">
                      近 {allWalletRecon.coverageDays} 天内未读取到外部充提或 C2C 记录。
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto rounded border border-[#1E222D] bg-[#131722]">
                      <table className="w-full text-left border-collapse text-[11px]">
                        <thead className="sticky top-0 bg-[#181D2A] text-[#787B86] border-b border-[#1E222D]">
                          <tr>
                            <th className="py-2 px-3 font-medium">时间</th>
                            <th className="py-2 px-3 font-medium">通道</th>
                            <th className="py-2 px-3 font-medium text-right">币种与数量</th>
                            <th className="py-2 px-3 font-medium text-right">折合 USD</th>
                            <th className="py-2 px-3 font-medium text-right">法币金额</th>
                            <th className="py-2 px-3 font-medium">说明</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1E222D] font-mono tabular-nums">
                          {allWalletRecon.records.map((rec) => {
                            const isIn = rec.direction === 'INFLOW';
                            return (
                              <tr key={rec.id} className="hover:bg-[#192030]">
                                <td className="py-1.5 px-3 text-[#9CA3AF] whitespace-nowrap">
                                  {fmtShortDateTime(rec.timestamp)}
                                </td>
                                <td className="py-1.5 px-3 font-sans whitespace-nowrap">
                                  <span
                                    className={isIn ? 'text-[#26A69A]' : 'text-[#EF5350]'}
                                  >
                                    {EXTERNAL_CHANNEL_LABELS[rec.channel]}
                                  </span>
                                </td>
                                <td className="py-1.5 px-3 text-right text-[#D1D4DC] whitespace-nowrap">
                                  {isIn ? '+' : '-'}
                                  {fmtQty(rec.amount)} {rec.asset}
                                </td>
                                <td
                                  className={`py-1.5 px-3 text-right whitespace-nowrap ${
                                    isIn ? 'text-[#26A69A]' : 'text-[#EF5350]'
                                  }`}
                                >
                                  {isIn ? '+' : '-'}${fmtUsd(rec.usdValue)}
                                </td>
                                <td className="py-1.5 px-3 text-right text-[#B2B5BE] whitespace-nowrap">
                                  {rec.fiatAmount
                                    ? `${rec.fiatCurrency === 'CNY' ? '¥' : ''}${fmtCny(rec.fiatAmount)}${
                                        rec.fiatCurrency && rec.fiatCurrency !== 'CNY'
                                          ? ` ${rec.fiatCurrency}`
                                          : ''
                                      }`
                                    : '—'}
                                </td>
                                <td className="py-1.5 px-3 font-sans text-[#787B86] whitespace-nowrap">
                                  {rec.note ?? '—'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 3-Bucket Breakdown Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {[
              { key: 'STOCK_SPOT' as const, data: stockBucket },
              { key: 'CRYPTO_SPOT' as const, data: cryptoBucket },
              { key: 'FUTURES' as const, data: futuresBucket },
            ].map(({ key, data }) => {
              const meta = BUCKET_META[key];
              const net = data?.netPnlUsd ?? 0;
              const isCapitalFlowMode =
                key === 'FUTURES' && ledger.futuresSyncMode === 'SAPI_CAPITAL_FLOW';

              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setBucketFilter((cur) => (cur === key ? 'ALL' : key))}
                  className={`text-left rounded border p-4 transition-colors ${
                    bucketFilter === key
                      ? 'border-[#2962FF] bg-[#171E2E]'
                      : 'border-[#1E222D] bg-[#131722] hover:border-[#2A2E39]'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className={`font-semibold ${meta.accent}`}>{meta.label}</span>
                    <span className="font-mono text-[11px] text-[#787B86]">
                      {isCapitalFlowMode ? '未计入总盈亏' : `${data?.tradeCount ?? 0} 笔`}
                    </span>
                  </div>

                  {isCapitalFlowMode ? (
                    <div className="mt-2 flex items-baseline gap-2">
                      <span className="text-xl font-bold font-mono tabular-nums text-[#D1D4DC]">
                        待接入逐笔合约
                      </span>
                    </div>
                  ) : (
                    <div
                      className={`mt-2 text-2xl font-bold font-mono tabular-nums ${
                        net >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'
                      }`}
                    >
                      {fmtSignedUsd(net)}
                    </div>
                  )}

                  {isCapitalFlowMode && capitalFlow ? (
                    <div className="mt-2.5 pt-2.5 border-t border-[#1E222D] space-y-1 text-[11px] font-mono tabular-nums text-[#B2B5BE]">
                      <div className="flex justify-between">
                        <span className="text-[#787B86] font-sans">当前统一账户实时权益</span>
                        <span className="text-white">${fmtUsd(capitalFlow.currentEquityUsd)}</span>
                      </div>
                      {capitalFlow.walletBalanceUsd !== undefined &&
                        Math.abs(capitalFlow.walletBalanceUsd - capitalFlow.currentEquityUsd) > 1 && (
                          <div className="flex justify-between">
                            <span className="text-[#787B86] font-sans">全仓钱包余额</span>
                            <span>${fmtUsd(capitalFlow.walletBalanceUsd)}</span>
                          </div>
                        )}
                      <div className="flex justify-between">
                        <span className="text-[#787B86] font-sans">近180天可查划转净额</span>
                        <span>${fmtUsd(capitalFlow.netTransferredUsd)}</span>
                      </div>
                      <div className="text-[10px] font-sans text-[#787B86] pt-0.5 leading-snug">
                        已排除划转差额，防止转账/充提误算成盈亏
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2.5 pt-2.5 border-t border-[#1E222D] grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums">
                      <div>
                        <div className="text-[10px] text-[#787B86] font-sans">已实现</div>
                        <div
                          className={
                            (data?.realizedPnlUsd ?? 0) >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'
                          }
                        >
                          {fmtSignedUsd(data?.realizedPnlUsd ?? 0)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#787B86] font-sans">持仓浮盈</div>
                        <div
                          className={
                            (data?.unrealizedPnlUsd ?? 0) >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'
                          }
                        >
                          {fmtSignedUsd(data?.unrealizedPnlUsd ?? 0)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#787B86] font-sans">胜率</div>
                        <div className="text-[#D1D4DC]">
                          {data?.winRatePct !== null && data?.winRatePct !== undefined
                            ? `${data.winRatePct.toFixed(0)}%`
                            : '—'}
                        </div>
                      </div>
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {/* Transparent Data-Source Diagnostics */}
          {ledger.diagnostics.length > 0 && (
            <div className="rounded border border-[#2A2E39] bg-[#171B26] px-3.5 py-2.5 flex items-start gap-2.5 text-[11.5px] text-[#B2B5BE]">
              <Info className="h-4 w-4 text-[#5B8DEF] shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {ledger.diagnostics.map((n, i) => (
                  <p key={i}>{n}</p>
                ))}
              </div>
            </div>
          )}

          {/* Cumulative Realized PnL Curve */}
          <CumulativePnlCurve points={ledger.dailyPnlCurve} />

          {/* Per-Asset Attribution Table */}
          <div className="rounded border border-[#1E222D] bg-[#131722] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1E222D] flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#D1D4DC]">
                分标的盈亏归因 ({filteredAssets.length})
              </div>
              <div className="flex items-center gap-1" role="group" aria-label="按市场类别筛选">
                {(
                  [
                    { id: 'ALL', label: '全部' },
                    { id: 'STOCK_SPOT', label: '股票现货' },
                    { id: 'CRYPTO_SPOT', label: '加密现货' },
                    { id: 'FUTURES', label: '合约' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setBucketFilter(f.id)}
                    className={`px-2.5 py-1 rounded text-[11px] transition-colors ${
                      bucketFilter === f.id
                        ? 'bg-[#2962FF] text-white font-medium'
                        : 'text-[#787B86] hover:text-[#D1D4DC] hover:bg-[#1E222D]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0E121B] text-[11px] text-[#787B86] border-b border-[#1E222D]">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">标的 / 市场</th>
                    <th className="py-2.5 px-3 font-medium text-right">成交笔数</th>
                    <th className="py-2.5 px-3 font-medium text-right">当前持仓 / 成本</th>
                    <th className="py-2.5 px-3 font-medium text-right">已实现盈亏</th>
                    <th className="py-2.5 px-3 font-medium text-right">当前浮盈亏</th>
                    <th className="py-2.5 px-3 font-medium text-right">费率 / 佣金</th>
                    <th className="py-2.5 px-3 font-medium text-right">净盈亏</th>
                    <th className="py-2.5 px-4 font-medium text-right">看图</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E222D] font-mono tabular-nums">
                  {filteredAssets.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-[#787B86] font-sans">
                        当前筛选分类下暂无历史成交或持仓盈亏记录。
                      </td>
                    </tr>
                  ) : (
                    filteredAssets.map((row) => {
                      const bMeta = BUCKET_META[row.marketBucket];
                      const jumpSym = row.symbol.replace(':PERP', '');
                      return (
                        <tr
                          key={`${row.marketBucket}-${row.symbol}`}
                          className="hover:bg-[#1E222D]/60 transition-colors"
                        >
                          <td className="py-2.5 px-4 font-sans">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-white">{row.symbol}</span>
                              <span className={`text-[10.5px] ${bMeta.accent}`}>{bMeta.short}</span>
                              {row.hasReconciliationGap && (
                                <span
                                  title={row.reconciliationNote}
                                  className={`text-[10px] font-medium ${
                                    (row.transferredOutQty ?? 0) > 1e-4 &&
                                    (row.unmatchedSellQty ?? 0) <= 1e-4 &&
                                    (row.untrackedOutflowQty ?? 0) <= 1e-4
                                      ? 'text-sky-400'
                                      : 'text-amber-400'
                                  }`}
                                >
                                  {(row.transferredOutQty ?? 0) > 1e-4 &&
                                  (row.unmatchedSellQty ?? 0) <= 1e-4 &&
                                  (row.untrackedOutflowQty ?? 0) <= 1e-4
                                    ? '· 已校准划转'
                                    : '· 含划转/缺口'}
                                </span>
                              )}
                            </div>
                            {row.hasReconciliationGap && row.reconciliationNote && (
                              <div className="text-[10px] text-[#787B86] mt-0.5 max-w-[340px] truncate" title={row.reconciliationNote}>
                                {row.reconciliationNote}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right text-[#B2B5BE]">
                            {row.tradeCount}
                            {row.winCount + row.lossCount > 0 && (
                              <span className="text-[10px] text-[#787B86] ml-1">
                                ({row.winCount}胜/{row.lossCount}负)
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right text-[#D1D4DC]">
                            {Math.abs(row.currentQty) > 1e-8 ? (
                              <div>
                                <span>{fmtQty(row.currentQty)}</span>
                                {row.avgCostUsd ? (
                                  <span className="text-[10px] text-[#787B86] ml-1.5">
                                    @${row.avgCostUsd.toFixed(2)}
                                  </span>
                                ) : null}
                              </div>
                            ) : (
                              <span className="text-[#787B86]">已清仓</span>
                            )}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right ${
                              row.realizedPnlUsd >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'
                            }`}
                          >
                            {fmtSignedUsd(row.realizedPnlUsd)}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right ${
                              row.unrealizedPnlUsd === 0
                                ? 'text-[#787B86]'
                                : row.unrealizedPnlUsd > 0
                                  ? 'text-[#26A69A]'
                                  : 'text-[#EF5350]'
                            }`}
                          >
                            {row.unrealizedPnlUsd === 0 ? '—' : fmtSignedUsd(row.unrealizedPnlUsd)}
                          </td>
                          <td className="py-2.5 px-3 text-right text-[#787B86]">
                            {fmtSignedUsd(row.fundingFeeUsd - row.commissionUsd)}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-semibold ${
                              row.totalPnlUsd >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'
                            }`}
                          >
                            {fmtSignedUsd(row.totalPnlUsd)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-sans">
                            <button
                              type="button"
                              onClick={() =>
                                onJumpToSymbol(
                                  jumpSym,
                                  row.marketBucket === 'FUTURES' ? 'FUTURES' : 'SPOT'
                                )
                              }
                              className="inline-flex items-center gap-0.5 text-[11px] text-[#5B8DEF] hover:text-white transition-colors"
                            >
                              <span>看图</span>
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Unified Historical Trade Feed */}
          <div className="rounded border border-[#1E222D] bg-[#131722] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1E222D] flex items-center justify-between">
              <span className="text-xs font-semibold text-[#D1D4DC]">
                历史成交流水明细 ({filteredTrades.length})
              </span>
              <span className="text-[11px] text-[#787B86]">
                按时间倒序展示（含已平仓逐笔已实现盈亏）
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0E121B] text-[11px] text-[#787B86] border-b border-[#1E222D]">
                  <tr>
                    <th className="py-2 px-4 font-medium">成交时间</th>
                    <th className="py-2 px-3 font-medium">标的</th>
                    <th className="py-2 px-3 font-medium">方向 / 动作</th>
                    <th className="py-2 px-3 font-medium text-right">成交价</th>
                    <th className="py-2 px-3 font-medium text-right">数量</th>
                    <th className="py-2 px-3 font-medium text-right">成交额 (USD)</th>
                    <th className="py-2 px-3 font-medium text-right">本笔盈亏</th>
                    <th className="py-2 px-4 font-medium text-right">通道</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E222D] font-mono tabular-nums">
                  {filteredTrades.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-[#787B86] font-sans">
                        暂无历史成交流水。
                      </td>
                    </tr>
                  ) : (
                    filteredTrades.slice(0, tradeLimit).map((t) => {
                      const hasRealized =
                        t.action === 'REDUCE' ||
                        t.action === 'CLOSE' ||
                        t.action === 'FUNDING' ||
                        t.action === 'INCOME' ||
                        Math.abs(t.realizedPnlUsd) > 1e-6;
                      return (
                        <tr key={t.id} className="hover:bg-[#1E222D]/50 transition-colors">
                          <td className="py-2 px-4 text-[#787B86]">
                            {new Date(t.timestamp * 1000).toLocaleString('zh-CN', {
                              month: '2-digit',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: false,
                            })}
                          </td>
                          <td className="py-2 px-3 font-semibold text-white">{t.symbol}</td>
                          <td className="py-2 px-3 font-sans">
                            <span
                              className={`font-medium ${
                                t.action === 'FUNDING' || t.action === 'INCOME'
                                  ? 'text-amber-300'
                                  : t.side === 'BUY'
                                    ? 'text-[#26A69A]'
                                    : 'text-[#EF5350]'
                              }`}
                            >
                              {ACTION_LABELS[t.action] ?? t.action}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right text-[#D1D4DC]">
                            {t.price > 0 ? `$${t.price.toFixed(t.price >= 100 ? 2 : 4)}` : '—'}
                          </td>
                          <td className="py-2 px-3 text-right text-[#B2B5BE]">
                            {t.quantity > 0 ? fmtQty(t.quantity) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right text-[#D1D4DC]">
                            {t.quoteQty > 0 ? `$${fmtUsd(t.quoteQty)}` : '—'}
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-medium ${
                              !hasRealized
                                ? 'text-[#787B86]'
                                : t.realizedPnlUsd >= 0
                                  ? 'text-[#26A69A]'
                                  : 'text-[#EF5350]'
                            }`}
                          >
                            {!hasRealized ? '—' : fmtSignedUsd(t.realizedPnlUsd)}
                          </td>
                          <td className="py-2 px-4 text-right font-sans text-[11px] text-[#787B86]">
                            {t.channelNote ?? (t.source === 'LIVE_EXCHANGE' ? '币安实盘' : '模拟')}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {filteredTrades.length > tradeLimit && (
              <div className="px-4 py-2.5 border-t border-[#1E222D] text-center">
                <button
                  type="button"
                  onClick={() => setTradeLimit((n) => n + 40)}
                  className="text-xs text-[#5B8DEF] hover:text-white transition-colors"
                >
                  展开更多流水（还有 {filteredTrades.length - tradeLimit} 笔）
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
