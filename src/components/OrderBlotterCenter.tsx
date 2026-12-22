import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Crosshair,
  Link2,
  ShieldAlert,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import {
  isConditionalProtectiveOrder,
  resolveOrderTriggerDistance,
  selectCancelableStaleEntryOrders,
} from '../quant/orderLifecycle.ts';
import {
  SHORT_STRATEGY_LABELS,
  buildUnifiedExecutionJournal,
  computeStrategyJournalStats,
  matchProvenanceForOrder,
} from '../quant/provenance.ts';
import type {
  ExchangeId,
  ExecutionMode,
  MarketDataSource,
  MarketType,
  OrderPlanRecord,
  OrderRecord,
  ProvenanceHealthReport,
  StrategyMode,
  SymbolId,
  TradeStrategyProvenance,
  VenueOpenOrderItem,
} from '../quant/types.ts';
import type { BindStrategyTarget } from './BindStrategyModal.tsx';
import { RoundTripReviewPanel } from './RoundTripReviewPanel.tsx';
import type {
  Batch1ReviewDataset,
  PostHocAnnotation,
  UserDecisionIntent,
} from '../quant/roundTripReview.ts';

export interface ActiveBlotterOrderRow {
  key: string;
  id: string;
  exchangeOrderId?: string;
  clientOrderId?: string;
  symbol: SymbolId;
  venueId: ExchangeId;
  executionMode: ExecutionMode;
  marketType: MarketType;
  side: 'BUY' | 'SELL';
  positionSide: 'LONG' | 'SHORT';
  futuresAction?: string;
  reduceOnly?: boolean;
  type: string;
  orderSubType?: string;
  stopPrice?: number;
  isConditional?: boolean;
  price: number;
  quantity: number;
  notionalUsd: number;
  createdAt: number;
  provenance: TradeStrategyProvenance | null;
  canCancelLive: boolean;
  canCancelPaper: boolean;
}

interface OrderBlotterCenterProps {
  executionMode: ExecutionMode;
  activeVenueId: ExchangeId;
  workspaceOrders: OrderRecord[];
  liveOpenOrders: VenueOpenOrderItem[];
  provenanceRecords: TradeStrategyProvenance[];
  healthReports: Record<string, ProvenanceHealthReport>;
  priceMap: Record<string, number>;
  /** Market data source per symbol so simulated-feed placeholders are rejected for trigger distance */
  priceSourceMap?: Record<string, MarketDataSource | string | undefined>;
  /** Exact perpetual mark prices keyed by perpetual symbol (e.g. BTC/USDT:PERP) */
  futuresMarkPriceMap?: Record<string, number>;
  cancelingOrderId: string | null;
  onCancelLiveOrder: (order: VenueOpenOrderItem) => void;
  onCancelPaperOrder?: (orderId: string) => void;
  onRestoreView: (provenance: TradeStrategyProvenance, overrideEntryPrice?: number) => void;
  onOpenBindModal: (target: BindStrategyTarget) => void;
  onSelectSymbol: (symbol: SymbolId) => void;
  orderPlans?: OrderPlanRecord[];
  onInspectPlan?: (plan: OrderPlanRecord) => void;
  localReviewDataset?: Batch1ReviewDataset | null;
  postHocByRoundId?: Record<string, PostHocAnnotation[]>;
  onSavePostHocAnnotation?: (
    roundId: string,
    annotation: { userIntent: UserDecisionIntent; note: string }
  ) => void;
}

function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return '—';
  if (v >= 1000) return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 10) return v.toFixed(3);
  return v.toFixed(4);
}

function fmtTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export const OrderBlotterCenter: React.FC<OrderBlotterCenterProps> = ({
  executionMode,
  activeVenueId,
  workspaceOrders,
  liveOpenOrders,
  provenanceRecords,
  healthReports,
  priceMap,
  priceSourceMap,
  futuresMarkPriceMap,
  cancelingOrderId,
  onCancelLiveOrder,
  onCancelPaperOrder,
  onRestoreView,
  onOpenBindModal,
  onSelectSymbol,
  orderPlans = [],
  onInspectPlan,
  localReviewDataset = null,
  postHocByRoundId = {},
  onSavePostHocAnnotation,
}) => {
  const [subView, setSubView] = useState<'open' | 'journal' | 'rounds'>('rounds');
  const [strategyFilter, setStrategyFilter] = useState<StrategyMode | 'ALL' | 'UNTRACKED'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'FILLED' | 'CANCELED_REJECTED'>('ALL');

  // Merge active OPEN orders (live exchange openOrders + local workspace OPEN orders, deduped)
  const openOrderRows = useMemo<ActiveBlotterOrderRow[]>(() => {
    const rows: ActiveBlotterOrderRow[] = [];
    const seenExchangeIds = new Set<string>();

    if (executionMode === 'LIVE') {
      for (const ord of liveOpenOrders) {
        seenExchangeIds.add(ord.exchangeOrderId);
        const matched = matchProvenanceForOrder(provenanceRecords, {
          symbol: ord.symbol,
          exchangeOrderId: ord.exchangeOrderId,
          clientOrderId: ord.clientOrderId,
          side: ord.side,
          futuresAction: ord.futuresAction,
          marketType: ord.marketType,
        });
        const posSide: 'LONG' | 'SHORT' =
          ord.futuresAction === 'OPEN_SHORT' || ord.futuresAction === 'CLOSE_SHORT'
            ? 'SHORT'
            : ord.futuresAction === 'OPEN_LONG' || ord.futuresAction === 'CLOSE_LONG'
              ? 'LONG'
              : ord.side === 'SELL'
                ? 'SHORT'
                : 'LONG';
        rows.push({
          key: `open-live-${ord.exchangeOrderId}`,
          id: ord.exchangeOrderId,
          exchangeOrderId: ord.exchangeOrderId,
          clientOrderId: ord.clientOrderId,
          symbol: ord.symbol,
          venueId: activeVenueId,
          executionMode: 'LIVE',
          marketType: ord.marketType ?? 'SPOT',
          side: ord.side,
          positionSide: posSide,
          futuresAction: ord.futuresAction,
          reduceOnly: ord.reduceOnly,
          type: ord.type,
          orderSubType: ord.orderSubType,
          stopPrice: ord.stopPrice,
          isConditional: ord.isConditional,
          price: ord.stopPrice && ord.stopPrice > 0 ? ord.stopPrice : ord.price,
          quantity: ord.quantity,
          notionalUsd: ord.notionalUsdt ?? Number(((ord.stopPrice || ord.price) * ord.quantity).toFixed(2)),
          createdAt: ord.timestamp,
          provenance: matched,
          canCancelLive: true,
          canCancelPaper: false,
        });
      }
    }

    for (const ord of workspaceOrders) {
      if (ord.status !== 'OPEN') continue;
      if (ord.exchangeOrderId && seenExchangeIds.has(ord.exchangeOrderId)) continue;
      const matched = matchProvenanceForOrder(provenanceRecords, ord);
      const posSide: 'LONG' | 'SHORT' =
        ord.futuresAction === 'OPEN_SHORT' || ord.futuresAction === 'CLOSE_SHORT'
          ? 'SHORT'
          : ord.futuresAction === 'OPEN_LONG' || ord.futuresAction === 'CLOSE_LONG'
            ? 'LONG'
            : ord.side === 'SELL'
              ? 'SHORT'
              : 'LONG';
      rows.push({
        key: `open-ws-${ord.id}`,
        id: ord.id,
        exchangeOrderId: ord.exchangeOrderId,
        clientOrderId: ord.clientOrderId,
        symbol: ord.symbol,
        venueId: ord.exchange,
        executionMode,
        marketType: ord.marketType ?? 'SPOT',
        side: ord.side,
        positionSide: posSide,
        futuresAction: ord.futuresAction,
        reduceOnly: ord.reduceOnly,
        type: ord.type,
        price: ord.price,
        quantity: ord.quantity,
        notionalUsd: ord.notionalUsdt,
        createdAt: ord.timestamp,
        provenance: matched,
        canCancelLive: executionMode === 'LIVE' && Boolean(ord.exchangeOrderId),
        canCancelPaper: executionMode === 'PAPER',
      });
    }

    return rows.sort((a, b) => b.createdAt - a.createdAt);
  }, [executionMode, activeVenueId, liveOpenOrders, workspaceOrders, provenanceRecords]);

  // Unified Executed & Strategy Review Journal (View B)
  const journalEntries = useMemo(
    () =>
      buildUnifiedExecutionJournal({
        orders: workspaceOrders,
        provenanceRecords: provenanceRecords.filter((p) => p.executionMode === executionMode),
        currentPrices: priceMap,
      }),
    [workspaceOrders, provenanceRecords, executionMode, priceMap]
  );

  const strategyStats = useMemo(
    () => computeStrategyJournalStats(journalEntries),
    [journalEntries]
  );

  const filteredJournal = useMemo(() => {
    return journalEntries.filter((entry) => {
      if (statusFilter === 'FILLED' && entry.status !== 'FILLED') return false;
      if (statusFilter === 'CANCELED_REJECTED' && entry.status === 'FILLED') return false;
      if (strategyFilter === 'ALL') return true;
      if (strategyFilter === 'UNTRACKED') return entry.strategyMode === null;
      return entry.strategyMode === strategyFilter;
    });
  }, [journalEntries, strategyFilter, statusFilter]);

  const effectiveSubView: 'open' | 'journal' | 'rounds' = subView;

  const brokenOpenOrders = useMemo(
    () => selectCancelableStaleEntryOrders(openOrderRows, healthReports),
    [openOrderRows, healthReports]
  );

  const renderHealthBadge = (report: ProvenanceHealthReport | undefined, prov: TradeStrategyProvenance | null) => {
    if (!prov || report?.status === 'UNTRACKED') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--qd-text-muted)]">
          <span className="h-1.5 w-1.5 rounded-full bg-zinc-400" />
          手动外部单 · 未绑定
        </span>
      );
    }
    if (!report) {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--qd-text-muted)]">
          <Clock className="w-3 h-3 animate-pulse" />
          评估中…
        </span>
      );
    }
    if (report.status === 'THESIS_BROKEN') {
      return (
        <div className="space-y-0.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-400">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            🔴 {report.headline}
          </span>
          <p className="text-[10px] text-rose-300/90 leading-snug max-w-[260px]">
            {report.detail}
          </p>
        </div>
      );
    }
    if (report.status === 'TAKE_PROFIT_ALERT') {
      return (
        <div className="space-y-0.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-400">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            🟡 {report.headline}
          </span>
          <p className="text-[10px] text-amber-300/85 leading-snug max-w-[260px]">
            {report.detail}
          </p>
        </div>
      );
    }
    return (
      <div className="space-y-0.5">
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          🟢 {report.headline}
        </span>
        <p className="text-[10px] text-[var(--qd-text-muted)] leading-snug max-w-[260px]">
          {report.detail}
        </p>
      </div>
    );
  };

  return (
    <div className="space-y-3">
      {/* Top Clean Apple/Google Segmented Sub-view Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--qd-border)]">
        <div className="inline-flex flex-wrap items-center rounded-xl bg-[var(--qd-surface-elevated)] p-0.5 border border-[var(--qd-border)]">
          <button
            type="button"
            data-testid="blotter-subtab-rounds"
            onClick={() => setSubView('rounds')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
              effectiveSubView === 'rounds'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-sm'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            }`}
          >
            <span>按仓位轮次复盘</span>
          </button>
          <button
            type="button"
            data-testid="blotter-subtab-open"
            onClick={() => setSubView('open')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
              effectiveSubView === 'open'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-sm'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            }`}
          >
            <span>当前活跃挂单</span>
            <span className="font-mono tabular-nums text-[10px] px-1.5 py-0.2 rounded bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)]">
              {openOrderRows.length}
            </span>
          </button>
          <button
            type="button"
            data-testid="blotter-subtab-journal"
            onClick={() => setSubView('journal')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
              effectiveSubView === 'journal'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-sm'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            }`}
          >
            <span>已成交与策略复盘账本</span>
            <span className="font-mono tabular-nums text-[10px] px-1.5 py-0.2 rounded bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)]">
              {journalEntries.length}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {effectiveSubView === 'open' && brokenOpenOrders.length > 0 && (
            <button
              type="button"
              onClick={() => {
                for (const row of brokenOpenOrders) {
                  if (row.canCancelLive && row.exchangeOrderId) {
                    const liveItem = liveOpenOrders.find((o) => o.exchangeOrderId === row.exchangeOrderId);
                    if (liveItem) onCancelLiveOrder(liveItem);
                  } else if (row.canCancelPaper && onCancelPaperOrder) {
                    onCancelPaperOrder(row.id);
                  }
                }
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-rose-500/15 text-rose-400 border border-rose-500/35 hover:bg-rose-500/25 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              一键撤失效单 ({brokenOpenOrders.length})
            </button>
          )}

          {effectiveSubView === 'journal' && (
            <div className="inline-flex items-center gap-1 text-[11px]">
              <button
                type="button"
                onClick={() => setStatusFilter('ALL')}
                className={`px-2 py-0.5 rounded-md transition-colors ${
                  statusFilter === 'ALL'
                    ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent)] font-medium'
                    : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                }`}
              >
                全部
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('FILLED')}
                className={`px-2 py-0.5 rounded-md transition-colors ${
                  statusFilter === 'FILLED'
                    ? 'bg-emerald-500/15 text-emerald-400 font-medium'
                    : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                }`}
              >
                仅已成交
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('CANCELED_REJECTED')}
                className={`px-2 py-0.5 rounded-md transition-colors ${
                  statusFilter === 'CANCELED_REJECTED'
                    ? 'bg-zinc-500/15 text-[var(--qd-text-secondary)] font-medium'
                    : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                }`}
              >
                撤单/拦截
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ================================================================== */}
      {/* VIEW 0: BATCH 1 ROUND-TRIP POSITION REVIEW                         */}
      {/* ================================================================== */}
      {effectiveSubView === 'rounds' ? (
        <RoundTripReviewPanel
          localDataset={localReviewDataset}
          postHocByRoundId={postHocByRoundId}
          onSavePostHocAnnotation={(roundId, ann) => onSavePostHocAnnotation?.(roundId, ann)}
          onSelectSymbol={(sym) => onSelectSymbol(sym as SymbolId)}
        />
      ) : effectiveSubView === 'open' ? (
        openOrderRows.length === 0 ? (
          <div className="py-8 text-center space-y-1.5">
            <p className="text-xs font-medium text-[var(--qd-text-secondary)]">
              当前没有活跃中的限价挂单
            </p>
            <p className="text-[11px] text-[var(--qd-text-muted)]">
              提交任何限价单后，系统会自动烙印当前周期与策略并在后台实时监护挂单是否失效。
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--qd-border)] text-[10px] uppercase tracking-wider text-[var(--qd-text-muted)]">
                  <th className="py-2 pr-3 font-medium">标的 / 方向</th>
                  <th className="py-2 px-3 font-medium">绑定策略与周期</th>
                  <th className="py-2 px-3 font-medium">挂单价 & 距离成交</th>
                  <th className="py-2 px-3 font-medium">原策略实时状态 & 作废线</th>
                  <th className="py-2 pl-3 text-right font-medium">快捷操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--qd-border)]">
                {openOrderRows.map((row) => {
                  const isProtective = isConditionalProtectiveOrder(row);
                  const report = isProtective ? undefined : healthReports[row.key];
                  const triggerDistance = resolveOrderTriggerDistance({
                    order: {
                      symbol: row.symbol,
                      marketType: row.marketType,
                      stopPrice: row.stopPrice,
                      price: row.price,
                    },
                    exactPriceMap: priceMap,
                    exactPriceSourceMap: priceSourceMap,
                    futuresMarkPriceMap,
                  });
                  const distPct = triggerDistance.distPct;
                  const isBroken = !isProtective && report?.status === 'THESIS_BROKEN';
                  const invProg = report?.invalidationProgressPct ?? null;

                  return (
                    <tr
                      key={row.key}
                      className={`group transition-colors ${
                        isBroken ? 'bg-rose-500/[0.04]' : 'hover:bg-[var(--qd-surface-elevated)]/40'
                      }`}
                    >
                      <td className="py-2.5 pr-3 align-top">
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(row.symbol)}
                          className="font-mono text-xs font-semibold text-[var(--qd-text)] hover:text-[var(--qd-accent)] transition-colors"
                        >
                          {row.symbol}
                        </button>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[10px]">
                          <span
                            className={`font-medium ${
                              row.positionSide === 'LONG' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {row.futuresAction
                              ? row.futuresAction === 'OPEN_LONG'
                                ? '开多'
                                : row.futuresAction === 'OPEN_SHORT'
                                  ? '开空'
                                  : row.futuresAction === 'CLOSE_LONG'
                                    ? '平多'
                                    : '平空'
                              : row.side === 'BUY'
                                ? '买入'
                                : '卖出'}
                          </span>
                          <span className="text-[var(--qd-text-muted)]">· {row.type}</span>
                          {row.isConditional && row.orderSubType && (
                            <span
                              className={`px-1.5 py-0.2 rounded font-medium ${
                                row.orderSubType.includes('STOP')
                                  ? 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                                  : 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                              }`}
                            >
                              {row.orderSubType.includes('STOP') ? 'Algo 止损' : 'Algo 止盈'} ({row.orderSubType})
                              {row.exchangeOrderId ? ` #${row.exchangeOrderId.slice(-6)}` : ''}
                            </span>
                          )}
                          <span className="font-mono tabular-nums text-[var(--qd-text-muted)]">
                            · {fmtTime(row.createdAt)}
                          </span>
                        </div>
                      </td>

                      <td className="py-2.5 px-3 align-top">
                        {row.provenance ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--qd-text)]">
                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--qd-accent-soft)] text-[var(--qd-accent)]">
                                {row.provenance.boundTimeframe}
                              </span>
                              <span>{SHORT_STRATEGY_LABELS[row.provenance.strategyMode]}</span>
                            </span>
                            <p className="text-[10px] text-[var(--qd-text-muted)] line-clamp-1 max-w-[210px]">
                              {row.provenance.entryReasonSummary}
                            </p>
                          </div>
                        ) : (
                          <span className="text-[11px] text-[var(--qd-text-muted)]">
                            {row.isConditional ? '交易所保护单' : '未绑定策略'}
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 align-top font-mono tabular-nums">
                        <div className="text-xs font-semibold text-[var(--qd-text)]">
                          {row.isConditional ? '触发 ' : ''}
                          {fmtPrice(row.stopPrice && row.stopPrice > 0 ? row.stopPrice : row.price)}
                          <span className="ml-1.5 text-[10px] font-normal text-[var(--qd-text-muted)]">
                            × {row.quantity}
                          </span>
                        </div>
                        <div className="text-[10px] text-[var(--qd-text-muted)] mt-0.5">
                          {distPct !== null ? (
                            <span>
                              距触发{' '}
                              <span className="text-[var(--qd-text-secondary)]">
                                {triggerDistance.displayText}
                              </span>
                            </span>
                          ) : isProtective || row.marketType === 'FUTURES' ? (
                            <span>
                              距触发 <span className="text-amber-400/90">未知</span>
                            </span>
                          ) : (
                            <span>名义 ${row.notionalUsd.toLocaleString('en-US')}</span>
                          )}
                          {row.provenance?.plannedStopLoss ? (
                            <span className="ml-2 text-rose-400/90">
                              SL {fmtPrice(row.provenance.plannedStopLoss)}
                            </span>
                          ) : null}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 align-top">
                        {isProtective ? (
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400/90">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            持仓保护单 · 不参与失效批量撤单
                          </span>
                        ) : (
                          renderHealthBadge(report, row.provenance)
                        )}
                        {invProg !== null && row.provenance && (
                          <div className="mt-1.5 max-w-[190px]">
                            <div className="flex items-center justify-between text-[9px] text-[var(--qd-text-muted)] mb-0.5">
                              <span>距作废线风险</span>
                              <span className="font-mono tabular-nums">{invProg}%</span>
                            </div>
                            <div className="h-1 w-full rounded-full bg-[var(--qd-surface-elevated)] overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  invProg >= 85
                                    ? 'bg-rose-500'
                                    : invProg >= 55
                                      ? 'bg-amber-400'
                                      : 'bg-emerald-500'
                                }`}
                                style={{ width: `${Math.max(4, Math.min(100, invProg))}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 pl-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {row.provenance ? (
                            <button
                              type="button"
                              onClick={() => onRestoreView(row.provenance!, row.price)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--qd-accent-soft)] text-[var(--qd-accent)] hover:opacity-90 transition-opacity"
                              title="切回开仓周期与策略并在图上投影原定 SL/TP"
                            >
                              <Crosshair className="w-3 h-3" />
                              还原视图
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenBindModal({
                                  symbol: row.symbol,
                                  venueId: row.venueId,
                                  executionMode: row.executionMode,
                                  marketType: row.marketType,
                                  positionSide: row.positionSide,
                                  entryPrice: row.price,
                                  quantity: row.quantity,
                                  exchangeOrderId: row.exchangeOrderId,
                                  clientOrderId: row.clientOrderId,
                                  isOpenOrder: true,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                            >
                              <Link2 className="w-3 h-3" />
                              绑定策略
                            </button>
                          )}
                          {onInspectPlan &&
                            (() => {
                              const matchedPlan = orderPlans.find(
                                (p) =>
                                  p.entryLegs.some(
                                    (l) =>
                                      (row.exchangeOrderId && l.exchangeOrderId === row.exchangeOrderId) ||
                                      (row.clientOrderId && l.clientOrderId === row.clientOrderId)
                                  ) ||
                                  p.protectiveLegs.some(
                                    (l) =>
                                      (row.exchangeOrderId &&
                                        (l.algoId === row.exchangeOrderId ||
                                          l.exchangeOrderId === row.exchangeOrderId)) ||
                                      (row.clientOrderId && l.clientAlgoId === row.clientOrderId)
                                  )
                              );
                              if (!matchedPlan) return null;
                              return (
                                <button
                                  type="button"
                                  onClick={() => onInspectPlan(matchedPlan)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-sky-500/35 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
                                >
                                  计划详情
                                </button>
                              );
                            })()}

                          {(row.canCancelLive || row.canCancelPaper) && (
                            <button
                              type="button"
                              disabled={cancelingOrderId === row.id}
                              onClick={() => {
                                if (row.canCancelLive && row.exchangeOrderId) {
                                  const liveItem = liveOpenOrders.find(
                                    (o) => o.exchangeOrderId === row.exchangeOrderId
                                  );
                                  if (liveItem) onCancelLiveOrder(liveItem);
                                } else if (row.canCancelPaper && onCancelPaperOrder) {
                                  onCancelPaperOrder(row.id);
                                }
                              }}
                              className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                                isBroken
                                  ? 'bg-rose-500 text-white hover:bg-rose-600'
                                  : 'border border-rose-500/30 text-rose-400 hover:bg-rose-500/10'
                              }`}
                            >
                              {cancelingOrderId === row.id
                                ? '撤单中…'
                                : isBroken
                                  ? '一键撤失效单'
                                  : '撤单'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : (
        /* ================================================================== */
        /* VIEW B: EXECUTED & STRATEGY REVIEW JOURNAL                         */
        /* ================================================================== */
        <div className="space-y-3">
          {/* Interactive Strategy Performance Filter Strip */}
          {strategyStats.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setStrategyFilter('ALL')}
                className={`shrink-0 px-3 py-1.5 rounded-xl border text-left transition-colors ${
                  strategyFilter === 'ALL'
                    ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)]'
                    : 'border-[var(--qd-border)] bg-[var(--qd-surface-elevated)]/50 hover:bg-[var(--qd-surface-elevated)]'
                }`}
              >
                <div className="text-[11px] font-semibold text-[var(--qd-text)] flex items-center gap-1">
                  <TrendingUp className="w-3 h-3 text-[var(--qd-accent)]" />
                  全部策略 ({journalEntries.filter((e) => e.status === 'FILLED').length})
                </div>
                <div className="text-[10px] font-mono tabular-nums text-[var(--qd-text-muted)]">
                  点击筛选各策略实盘表现
                </div>
              </button>

              {strategyStats.map((stat) => {
                const active = strategyFilter === stat.key;
                const pnlColor =
                  stat.totalPnlUsd > 0
                    ? 'text-emerald-400'
                    : stat.totalPnlUsd < 0
                      ? 'text-rose-400'
                      : 'text-[var(--qd-text-muted)]';
                return (
                  <button
                    key={stat.key}
                    type="button"
                    onClick={() => setStrategyFilter(active ? 'ALL' : stat.key)}
                    className={`shrink-0 px-3 py-1.5 rounded-xl border text-left transition-colors ${
                      active
                        ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)]'
                        : 'border-[var(--qd-border)] bg-[var(--qd-surface-elevated)]/50 hover:bg-[var(--qd-surface-elevated)]'
                    }`}
                  >
                    <div className="text-[11px] font-semibold text-[var(--qd-text)] flex items-center justify-between gap-2">
                      <span>{stat.label}</span>
                      <span className="font-mono text-[10px] text-[var(--qd-text-muted)]">
                        {stat.totalTrades}笔
                      </span>
                    </div>
                    <div className="text-[10px] font-mono tabular-nums flex items-center gap-2 mt-0.5">
                      <span className="text-[var(--qd-text-secondary)]">
                        胜率 {stat.winRatePct !== null ? `${stat.winRatePct}%` : '—'}
                      </span>
                      <span className={pnlColor}>
                        {stat.totalPnlUsd >= 0 ? '+' : ''}${stat.totalPnlUsd.toFixed(2)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {filteredJournal.length === 0 ? (
            <div className="py-8 text-center space-y-1.5">
              <p className="text-xs font-medium text-[var(--qd-text-secondary)]">
                暂无匹配的成交与策略复盘记录
              </p>
              <p className="text-[11px] text-[var(--qd-text-muted)]">
                下单成交后将自动永久归档至本地账本，按策略统计胜率与 R 倍数盈亏。
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--qd-border)] text-[10px] uppercase tracking-wider text-[var(--qd-text-muted)]">
                    <th className="py-2 pr-3 font-medium">时间 / 标的</th>
                    <th className="py-2 px-3 font-medium">开仓策略与周期</th>
                    <th className="py-2 px-3 font-medium">开仓理由快照</th>
                    <th className="py-2 px-3 font-medium text-right">成交均价</th>
                    <th className="py-2 px-3 font-medium text-right">原定 SL / TP</th>
                    <th className="py-2 px-3 font-medium text-right">盈亏 ($ / R)</th>
                    <th className="py-2 pl-3 font-medium text-right">复盘</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--qd-border)]">
                  {filteredJournal.slice(0, 80).map((entry) => {
                    const isFilled = entry.status === 'FILLED';
                    const pnlClass =
                      entry.realizedPnlUsd !== null
                        ? entry.realizedPnlUsd > 0
                          ? 'text-emerald-400'
                          : entry.realizedPnlUsd < 0
                            ? 'text-rose-400'
                            : 'text-[var(--qd-text-muted)]'
                        : 'text-[var(--qd-text-muted)]';

                    return (
                      <tr
                        key={entry.id}
                        className="hover:bg-[var(--qd-surface-elevated)]/40 transition-colors"
                      >
                        <td className="py-2.5 pr-3 align-top">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectSymbol(entry.symbol)}
                              className="font-mono text-xs font-semibold text-[var(--qd-text)] hover:text-[var(--qd-accent)]"
                            >
                              {entry.symbol}
                            </button>
                            <span
                              className={`text-[10px] font-medium ${
                                entry.direction === 'LONG' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {entry.sideLabel}
                            </span>
                            {!isFilled && (
                              <span className="text-[9px] px-1.5 py-0.2 rounded bg-zinc-500/15 text-[var(--qd-text-muted)]">
                                {entry.status === 'CANCELED' ? '已撤单' : '已拦截'}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] font-mono tabular-nums text-[var(--qd-text-muted)] mt-0.5">
                            {fmtTime(entry.timestamp)} · {entry.channelLabel}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-top">
                          {entry.boundTimeframe && entry.strategyMode ? (
                            <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--qd-text)]">
                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--qd-accent-soft)] text-[var(--qd-accent)]">
                                {entry.boundTimeframe}
                              </span>
                              <span>{SHORT_STRATEGY_LABELS[entry.strategyMode]}</span>
                            </div>
                          ) : (
                            <span className="text-[11px] text-[var(--qd-text-muted)]">
                              手动外部单
                            </span>
                          )}
                        </td>

                        <td className="py-2.5 px-3 align-top max-w-[230px]">
                          <p
                            className="text-[11px] text-[var(--qd-text-secondary)] line-clamp-2 leading-snug"
                            title={entry.entryReasonSummary}
                          >
                            {entry.entryReasonSummary}
                          </p>
                        </td>

                        <td className="py-2.5 px-3 align-top text-right font-mono tabular-nums">
                          <div className="text-xs font-semibold text-[var(--qd-text)]">
                            {fmtPrice(entry.fillPrice)}
                          </div>
                          <div className="text-[10px] text-[var(--qd-text-muted)]">
                            {entry.quantity} (${entry.notionalUsd.toLocaleString('en-US')})
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-top text-right font-mono tabular-nums text-[11px]">
                          <div className="text-rose-400/90">
                            SL {fmtPrice(entry.plannedStopLoss)}
                          </div>
                          <div className="text-emerald-400/90">
                            TP {fmtPrice(entry.plannedTp1)}
                          </div>
                        </td>

                        <td className={`py-2.5 px-3 align-top text-right font-mono tabular-nums ${pnlClass}`}>
                          {entry.realizedPnlUsd !== null ? (
                            <>
                              <div className="text-xs font-semibold">
                                {entry.realizedPnlUsd >= 0 ? '+' : ''}$
                                {entry.realizedPnlUsd.toFixed(2)}
                              </div>
                              {entry.realizedRMultiple !== null && (
                                <div className="text-[10px]">
                                  {entry.realizedRMultiple >= 0 ? '+' : ''}
                                  {entry.realizedRMultiple.toFixed(2)}R
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="text-[11px] text-[var(--qd-text-muted)]">—</span>
                          )}
                        </td>

                        <td className="py-2.5 pl-3 align-top text-right whitespace-nowrap">
                          {entry.provenance ? (
                            <button
                              type="button"
                              onClick={() => onRestoreView(entry.provenance!, entry.fillPrice)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--qd-accent-soft)] text-[var(--qd-accent)] hover:opacity-90"
                              title="切回该笔交易的原开仓周期与策略并投影 SL/TP"
                            >
                              <Crosshair className="w-3 h-3" />
                              还原视图
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenBindModal({
                                  symbol: entry.symbol,
                                  venueId: entry.orderRecord?.exchange ?? activeVenueId,
                                  executionMode,
                                  marketType: entry.marketType,
                                  positionSide: entry.direction,
                                  entryPrice: entry.fillPrice,
                                  quantity: entry.quantity,
                                  exchangeOrderId: entry.orderRecord?.exchangeOrderId,
                                  clientOrderId: entry.orderRecord?.clientOrderId,
                                  isOpenOrder: false,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]"
                            >
                              <Link2 className="w-3 h-3" />
                              补绑
                            </button>
                          )}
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
  );
};
