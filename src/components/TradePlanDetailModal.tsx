import { AlertTriangle, CheckCircle2, Clock, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { OrderPlanRecord } from '../quant/types';

interface TradePlanDetailModalProps {
  plan: OrderPlanRecord | null;
  onClose: () => void;
  onOpenProtectModal?: (plan: OrderPlanRecord) => void;
  onRefreshReconcile?: () => void;
}

const LIFECYCLE_LABELS: Record<
  OrderPlanRecord['lifecycleState'],
  { label: string; tone: string }
> = {
  ENTRY_PENDING: { label: '开仓挂单中 (ENTRY_PENDING)', tone: 'border-sky-500/40 bg-sky-500/15 text-sky-200' },
  ENTRY_PARTIALLY_FILLED: { label: '部分成交 (PARTIALLY_FILLED)', tone: 'border-amber-500/40 bg-amber-500/15 text-amber-200' },
  ENTRY_FILLED: { label: '已成交未设保护 (ENTRY_FILLED)', tone: 'border-amber-500/50 bg-amber-500/15 text-amber-200' },
  PROTECTION_PENDING: { label: '保护单提交中 (PROTECTION_PENDING)', tone: 'border-amber-500/40 bg-amber-500/15 text-amber-200' },
  PARTIALLY_PROTECTED: { label: '部分受保护 (PARTIALLY_PROTECTED)', tone: 'border-amber-500/50 bg-amber-500/15 text-amber-200' },
  PROTECTED: { label: '交易所止损已确认 (PROTECTED)', tone: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200' },
  UNPROTECTED: { label: '危险：仓位无止损保护 (UNPROTECTED)', tone: 'border-rose-500/60 bg-rose-500/20 text-rose-200' },
  PROTECTION_FAILED: { label: '严重：保护单挂单失败 (PROTECTION_FAILED)', tone: 'border-rose-500/70 bg-rose-500/25 text-rose-100' },
  CANCELLED: { label: '已撤单 (CANCELLED)', tone: 'border-neutral-600 bg-neutral-800 text-neutral-300' },
  CLOSED: { label: '已平仓结束 (CLOSED)', tone: 'border-neutral-600 bg-neutral-800 text-neutral-300' },
  RECONCILING: { label: '交易所对账中 (RECONCILING)', tone: 'border-purple-500/45 bg-purple-500/15 text-purple-200' },
  UNKNOWN: { label: '状态未知 (UNKNOWN)', tone: 'border-neutral-600 bg-neutral-800 text-neutral-300' },
};

export function TradePlanDetailModal({
  plan,
  onClose,
  onOpenProtectModal,
  onRefreshReconcile,
}: TradePlanDetailModalProps) {
  if (!plan) return null;

  const badge = LIFECYCLE_LABELS[plan.lifecycleState] ?? LIFECYCLE_LABELS.UNKNOWN;
  const needsProtection =
    plan.lifecycleState === 'PROTECTION_FAILED' ||
    plan.lifecycleState === 'UNPROTECTED' ||
    plan.lifecycleState === 'PARTIALLY_PROTECTED';

  return (
    <div
      data-testid="trade-plan-detail-modal"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="交易计划与保护单详情"
    >
      <div className="w-full max-w-2xl rounded-lg border border-[#262C3D] bg-[#0F121A] shadow-2xl overflow-hidden text-xs">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#1E2330] flex items-center justify-between gap-3 bg-[#121621]">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="font-mono font-bold text-sm text-white">{plan.symbol}</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                  plan.direction === 'SHORT'
                    ? 'bg-rose-500/20 text-rose-300'
                    : 'bg-emerald-500/20 text-emerald-300'
                }`}
              >
                {plan.direction === 'SHORT' ? '做空 SHORT' : '做多 LONG'} {plan.leverage}x
              </span>
              <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${badge.tone}`}>
                {badge.label}
              </span>
            </div>
            <div className="font-mono text-[10px] text-neutral-400">
              计划 ID: {plan.planId} · 合约代码: {plan.nativeSymbol} · 通道: {plan.venueId.toUpperCase()} ({plan.executionMode})
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭计划详情"
            className="p-1 rounded text-neutral-400 hover:text-white hover:bg-[#1E2434]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[75vh] overflow-y-auto">
          {needsProtection && (
            <div className="rounded border border-rose-500/60 bg-rose-500/15 p-3 flex items-start justify-between gap-3 text-rose-100">
              <div className="flex items-start gap-2">
                <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">高优先级风险告警：当前持仓/计划保护单未完全生效</div>
                  <div className="text-[11px] text-rose-200/90 mt-0.5">
                    已验证止损覆盖率 {plan.protectionCoveragePct}%（已保护 {plan.protectedSlQuantity} / 目标 {plan.totalTargetQuantity}）。系统绝不会在未经你授权的情况下自动市价强平或反向开仓，请立即人工补挂 Algo 止损或手动减仓。
                  </div>
                </div>
              </div>
              {onOpenProtectModal && (
                <button
                  type="button"
                  onClick={() => onOpenProtectModal(plan)}
                  className="px-2.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-semibold shrink-0"
                >
                  立即补挂止损
                </button>
              )}
            </div>
          )}

          {/* Plan Summary Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="rounded border border-[#1E2330] bg-[#131722] p-2.5">
              <div className="text-[10px] text-neutral-500">计划数量 / 已成交</div>
              <div className="font-mono text-white font-semibold mt-0.5">
                {plan.totalTargetQuantity} / {plan.filledQuantity}
              </div>
            </div>
            <div className="rounded border border-[#1E2330] bg-[#131722] p-2.5">
              <div className="text-[10px] text-neutral-500">计划入场 / 止损 / 止盈</div>
              <div className="font-mono text-neutral-200 mt-0.5">
                {plan.plannedEntryPrice} · SL {plan.plannedStopLoss ?? '-'} · TP {plan.plannedTakeProfit ?? '-'}
              </div>
            </div>
            <div className="rounded border border-[#1E2330] bg-[#131722] p-2.5">
              <div className="text-[10px] text-neutral-500">已验证止损覆盖率</div>
              <div
                className={`font-mono font-semibold mt-0.5 ${
                  plan.protectionCoveragePct >= 99 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {plan.protectionCoveragePct}% ({plan.protectedSlQuantity})
              </div>
            </div>
            <div className="rounded border border-[#1E2330] bg-[#131722] p-2.5">
              <div className="text-[10px] text-neutral-500">计划风险预算</div>
              <div className="font-mono text-amber-300 mt-0.5">
                {plan.plannedRiskUsd ? `-$${plan.plannedRiskUsd.toFixed(2)}` : '按实际仓位'}
              </div>
            </div>
          </div>

          {plan.splitReason && (
            <div className="rounded border border-sky-500/35 bg-sky-500/10 px-3 py-2 text-sky-200">
              <strong>拆单原因与父子关联：</strong> {plan.splitReason}
            </div>
          )}

          {/* A / B / C Chronological Immutable Snapshot Summary (Batch 1) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="rounded border border-[#1E2330] bg-[#131722] p-2.5 space-y-0.5">
              <div className="text-[10px] font-semibold text-sky-400">A · 事前冻结原计划</div>
              <div className="font-mono text-[11px] text-neutral-200">
                入场 {plan.plannedEntryPrice} · SL {plan.plannedStopLoss ?? '—'} · TP {plan.plannedTakeProfit ?? '—'}
              </div>
              <div className="text-[10px] text-neutral-500">
                Plan {plan.planId}（只读冻结）
              </div>
            </div>
            <div className="rounded border border-[#1E2330] bg-[#131722] p-2.5 space-y-0.5">
              <div className="text-[10px] font-semibold text-amber-400">B · 用户确认委托意图</div>
              <div className="font-mono text-[11px] text-neutral-200">
                目标数量 {plan.totalTargetQuantity} · {plan.direction} {plan.leverage}x
              </div>
              <div className="text-[10px] text-neutral-500">
                拆单腿数 {plan.entryLegs.length} 笔
              </div>
            </div>
            <div className="rounded border border-[#1E2330] bg-[#131722] p-2.5 space-y-0.5">
              <div className="text-[10px] font-semibold text-emerald-400">C · 成交与保护回报</div>
              <div className="font-mono text-[11px] text-neutral-200">
                已成交 {plan.filledQuantity} / {plan.totalTargetQuantity} · 保护 {plan.protectionCoveragePct}%
              </div>
              <div className="text-[10px] text-neutral-500">
                状态：{plan.lifecycleState}
              </div>
            </div>
          </div>

          {/* Entry Legs */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-neutral-300">
              1. 主委托拆单明细 ({plan.entryLegs.length} 笔)
            </div>
            <div className="rounded border border-[#1E2330] overflow-hidden">
              <table className="w-full text-left font-mono text-[11px]">
                <thead className="bg-[#141824] text-neutral-400">
                  <tr>
                    <th className="px-2.5 py-1.5">腿次</th>
                    <th className="px-2.5 py-1.5">ClientOrderId</th>
                    <th className="px-2.5 py-1.5">交易所单号</th>
                    <th className="px-2.5 py-1.5">价格</th>
                    <th className="px-2.5 py-1.5">数量/成交</th>
                    <th className="px-2.5 py-1.5">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A1F2C]">
                  {plan.entryLegs.map((leg) => (
                    <tr key={leg.clientOrderId}>
                      <td className="px-2.5 py-1.5 text-neutral-400">
                        {leg.splitTotal ? `Leg ${leg.splitIndex}/${leg.splitTotal}` : '主单'}
                      </td>
                      <td className="px-2.5 py-1.5 text-neutral-300">{leg.clientOrderId}</td>
                      <td className="px-2.5 py-1.5 text-sky-300">#{leg.exchangeOrderId ?? '-'}</td>
                      <td className="px-2.5 py-1.5 text-white">{leg.price}</td>
                      <td className="px-2.5 py-1.5 text-neutral-200">
                        {leg.quantity} / {leg.executedQty}
                      </td>
                      <td className="px-2.5 py-1.5">
                        <span className="px-1.5 py-0.5 rounded bg-[#1B2130] text-neutral-200">
                          {leg.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Protective Algo Legs */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-neutral-300">
              2. 交易所 Algo 条件保护单明细 ({plan.protectiveLegs.length} 笔)
            </div>
            {plan.protectiveLegs.length === 0 ? (
              <div className="rounded border border-amber-500/35 bg-amber-500/10 p-3 text-amber-200 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>当前计划暂无已记录的交易所条件保护单。</span>
              </div>
            ) : (
              <div className="space-y-2">
                {plan.protectiveLegs.map((pLeg) => (
                  <div
                    key={pLeg.clientAlgoId}
                    className={`rounded border p-2.5 flex flex-wrap items-center justify-between gap-2 ${
                      pLeg.verifiedOnExchange
                        ? 'border-emerald-500/35 bg-emerald-500/10'
                        : 'border-rose-500/45 bg-rose-500/10'
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        {pLeg.verifiedOnExchange ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
                        )}
                        <span className="font-semibold text-white">
                          {pLeg.kind === 'STOP_LOSS' ? '止损单 (STOP_MARKET)' : '止盈单 (TAKE_PROFIT_MARKET)'}
                        </span>
                        <span className="font-mono text-neutral-200">
                          触发价 {pLeg.triggerPrice} · {pLeg.closePosition ? '整仓平仓' : `数量 ${pLeg.quantity}`}
                        </span>
                      </div>
                      <div className="font-mono text-[10px] text-neutral-400">
                        AlgoID: #{pLeg.algoId ?? '未生成'} · ClientAlgoId: {pLeg.clientAlgoId} · Working: {pLeg.workingType}
                      </div>
                      {pLeg.errorMessage && (
                        <div className="text-[11px] text-rose-300 mt-1">
                          失败原因 ({pLeg.httpStatus ? `HTTP ${pLeg.httpStatus}` : pLeg.errorCode ?? 'ERR'}): {pLeg.errorMessage}
                        </div>
                      )}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded font-mono text-[10px] ${
                        pLeg.verifiedOnExchange
                          ? 'bg-emerald-500/20 text-emerald-200'
                          : 'bg-rose-500/20 text-rose-200'
                      }`}
                    >
                      {pLeg.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[#1E2330] bg-[#121621] flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-[10px] text-neutral-400 font-mono">
            <Clock className="h-3 w-3" />
            更新于 {new Date(plan.updatedAt * 1000).toLocaleString('zh-CN', { hour12: false })}
          </span>
          <div className="flex items-center gap-2">
            {onRefreshReconcile && (
              <button
                type="button"
                onClick={onRefreshReconcile}
                className="px-2.5 py-1 rounded border border-[#2A3245] bg-[#171C28] text-neutral-200 hover:text-white"
              >
                立即交易所对账
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 rounded bg-[#232A3A] hover:bg-[#2E374C] text-white"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
