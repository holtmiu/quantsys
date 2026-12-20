import { useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  FilePlus2,
  HelpCircle,
  Layers,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  BATCH1_SYNTHETIC_DECISION_CASES,
  EXECUTION_STYLE_LABELS,
  type ExecutionStyle,
  type HoldingIntent,
  type ScenarioDecisionSnapshot,
} from '../quant/scenarioDecision.ts';
import { cn } from '../lib/utils';

interface ScenarioDecisionCardProps {
  decision: ScenarioDecisionSnapshot;
  /** Optional synthetic demo override selection ('LIVE_CALC' or case id) */
  selectedDemoCaseId: string;
  onSelectDemoCaseId: (caseId: string) => void;
  selectedStyle: ExecutionStyle;
  onSelectStyle: (style: ExecutionStyle) => void;
  holdingIntent: HoldingIntent;
  onSelectHoldingIntent?: (intent: HoldingIntent) => void;
  compact?: boolean;
  onHighlightChartZone?: (decision: ScenarioDecisionSnapshot) => void;
  onCreateReturnAlert?: (decision: ScenarioDecisionSnapshot) => void;
  onPrefillFromDecision?: (decision: ScenarioDecisionSnapshot, asIndependentIdea?: boolean) => void;
  onOpenExitProtection?: (decision: ScenarioDecisionSnapshot) => void;
}

export function ScenarioDecisionCard({
  decision,
  selectedDemoCaseId,
  onSelectDemoCaseId,
  selectedStyle,
  onSelectStyle,
  holdingIntent,
  onSelectHoldingIntent,
  compact = false,
  onHighlightChartZone,
  onCreateReturnAlert,
  onPrefillFromDecision,
  onOpenExitProtection,
}: ScenarioDecisionCardProps) {
  const [whyOpen, setWhyOpen] = useState(false);
  const [styleCompareOpen, setStyleCompareOpen] = useState(false);
  const [cardNotice, setCardNotice] = useState<string | null>(null);

  const isInvalidated = decision.status === 'INVALIDATED';
  const isInZone = decision.status === 'IN_PLAN_ZONE';
  const isAway = decision.status === 'AWAY_WAIT_PULLBACK';
  const dev = decision.deviationSummary;

  const statusTone = isInvalidated
    ? {
        border: 'border-rose-500/45',
        headerBg: 'bg-rose-500/10',
        badge: 'text-rose-400',
        dot: 'bg-rose-500',
      }
    : isInZone
      ? {
          border: 'border-emerald-500/40',
          headerBg: 'bg-emerald-500/10',
          badge: 'text-emerald-400',
          dot: 'bg-emerald-500',
        }
      : isAway
        ? {
            border: 'border-amber-500/40',
            headerBg: 'bg-amber-500/10',
            badge: 'text-amber-400',
            dot: 'bg-amber-400',
          }
        : {
            border: 'border-[var(--qd-border)]',
            headerBg: 'bg-[var(--qd-surface-elevated)]',
            badge: 'text-[var(--qd-text-secondary)]',
            dot: 'bg-sky-400',
          };

  const triggerNotice = (msg: string) => {
    setCardNotice(msg);
    window.setTimeout(() => setCardNotice((prev) => (prev === msg ? null : prev)), 2800);
  };

  return (
    <section
      data-testid="scenario-decision-card"
      data-decision-status={decision.status}
      aria-label="场景决策卡"
      className={cn(
        'rounded-2xl bg-[var(--qd-surface)] border shadow-[var(--qd-shadow-card)] overflow-hidden text-xs',
        statusTone.border
      )}
    >
      {/* Top Demo / Mode Switcher Bar */}
      <div className="px-3 py-2 border-b border-[var(--qd-border)] bg-[var(--qd-surface-alt)] flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <Compass className="h-3.5 w-3.5 text-[var(--qd-accent-text)] shrink-0" />
          <span className="text-[11px] font-semibold text-[var(--qd-text)] whitespace-nowrap">
            场景决策卡
          </span>
          {decision.isSyntheticDemo && (
            <span className="text-[10px] font-mono text-amber-400 whitespace-nowrap">
              · 本地合成模拟
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {onSelectHoldingIntent && (
            <div
              className="inline-flex rounded-lg bg-[var(--qd-input-bg)] border border-[var(--qd-border)] p-0.5 text-[10px]"
              role="group"
              aria-label="持有意图切换"
            >
              <button
                type="button"
                onClick={() => onSelectHoldingIntent('INTRADAY')}
                className={cn(
                  'px-1.5 py-0.5 rounded-md cursor-pointer transition-colors',
                  holdingIntent === 'INTRADAY'
                    ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] font-semibold'
                    : 'text-[var(--qd-text-muted)]'
                )}
              >
                日内
              </button>
              <button
                type="button"
                onClick={() => onSelectHoldingIntent('SWING')}
                className={cn(
                  'px-1.5 py-0.5 rounded-md cursor-pointer transition-colors',
                  holdingIntent === 'SWING'
                    ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] font-semibold'
                    : 'text-[var(--qd-text-muted)]'
                )}
              >
                中短线
              </button>
            </div>
          )}

          <select
            aria-label="切换场景决策演示案例"
            data-testid="scenario-demo-case-select"
            value={selectedDemoCaseId}
            onChange={(e) => onSelectDemoCaseId(e.target.value)}
            className="h-6 px-1.5 rounded-lg bg-[var(--qd-surface)] border border-[var(--qd-border)] text-[10.5px] text-[var(--qd-text-secondary)] max-w-[168px] focus:outline-none cursor-pointer"
          >
            <option value="LIVE_CALC">当前标的实时计算</option>
            {BATCH1_SYNTHETIC_DECISION_CASES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.shortTag}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Primary Decision Headline */}
      <div className={cn('px-3.5 py-2.5 border-b border-[var(--qd-border)] space-y-1', statusTone.headerBg)}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className={cn('h-2 w-2 rounded-full shrink-0', statusTone.dot)} />
              <span
                data-testid="scenario-card-title"
                className="text-[12.5px] font-bold text-[var(--qd-text)]"
              >
                {decision.scenarioLabel}
              </span>
              <span className="text-[var(--qd-text-muted)]">｜</span>
              <span
                data-testid="scenario-card-action-headline"
                className={cn('text-[12.5px] font-bold', statusTone.badge)}
              >
                {decision.actionHeadline}
              </span>
            </div>
          </div>

          <span className="font-mono text-[10px] text-[var(--qd-text-muted)] shrink-0">
            v{decision.version} · {decision.styleLabel}
          </span>
        </div>

        {/* Strict Instrument & Timeframe Attribution (preserves :PERP, Beijing time, separate decision/trigger/chart TFs) */}
        <div
          data-testid="scenario-card-instrument-meta"
          className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] font-mono tabular-nums text-[var(--qd-text-secondary)]"
        >
          <span className="font-semibold text-[var(--qd-text)]">
            {decision.exchange} · {decision.symbol}
          </span>
          <span>{decision.productLabel}</span>
          <span>{decision.direction === 'LONG' ? '做多' : '做空'}</span>
          <span>
            决策 {decision.decisionTimeframe} / 触发 {decision.triggerTimeframe} / 图 {decision.chartTimeframe}
          </span>
          <span>{decision.marketTimeBeijing}</span>
        </div>
      </div>

      {/* 10-Second Scannable Body */}
      <div className={cn('p-3.5 space-y-2.5', compact && 'p-3 space-y-2')}>
        {/* 1-Line Conclusion */}
        <p
          data-testid="scenario-card-conclusion"
          className="text-[12px] leading-relaxed text-[var(--qd-text)] font-medium"
        >
          {decision.oneLineConclusion}
        </p>

        {/* Live R-Multiple & Risk Delta Box (1B exact math) */}
        {dev && !isInvalidated && (
          <div
            data-testid="scenario-card-rr-box"
            className={cn(
              'rounded-xl px-2.5 py-2 border text-[11px] leading-relaxed space-y-1',
              !dev.applicable
                ? 'border-rose-500/45 bg-rose-500/10 text-rose-300'
                : dev.isSignificantDeviation
                  ? 'border-amber-500/40 bg-amber-500/10 text-[var(--qd-text)]'
                  : 'border-[var(--qd-border)] bg-[var(--qd-surface-alt)] text-[var(--qd-text-secondary)]'
            )}
          >
            <div className="font-medium">{dev.summaryLine}</div>
            {dev.applicable && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10.5px] tabular-nums text-[var(--qd-text-secondary)]">
                <span>
                  原计划区 {dev.originalZoneLow}–{dev.originalZoneHigh} (基准 {dev.referenceEntryPrice})
                </span>
                <span>SL {dev.stopLossPrice}</span>
                <span>TP1 {dev.tp1Price}</span>
                {dev.postCostEstimate.available && dev.postCostEstimate.netRr !== null && (
                  <span className="text-[var(--qd-text)]">
                    含费滑净比 {dev.postCostEstimate.netRr}R (费滑约 $
                    {((dev.postCostEstimate.feeUsd ?? 0) + (dev.postCostEstimate.slippageUsd ?? 0)).toFixed(2)})
                  </span>
                )}
              </div>
            )}
            <div className="text-[10px] text-[var(--qd-text-muted)]">
              {decision.costDisclaimer}
            </div>
          </div>
        )}

        {/* 4 Essential Scannable Facts: Support, Counter-Evidence, Next, Invalidation */}
        <div className="grid grid-cols-1 gap-1.5 text-[11px] leading-snug">
          <div className="flex items-start gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-[var(--qd-text)]">支持依据：</span>
              <span className="text-[var(--qd-text-secondary)]">{decision.strongestSupport}</span>
            </div>
          </div>
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-[var(--qd-text)]">反证与风险：</span>
              <span className="text-[var(--qd-text-secondary)]">{decision.strongestCounterEvidence}</span>
            </div>
          </div>
          <div className="flex items-start gap-1.5">
            <Crosshair className="h-3.5 w-3.5 text-sky-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-[var(--qd-text)]">下一步条件：</span>
              <span className="text-[var(--qd-text-secondary)]">{decision.nextCondition}</span>
            </div>
          </div>
          <div className="flex items-start gap-1.5">
            <ShieldAlert className="h-3.5 w-3.5 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-[var(--qd-text)]">作废条件：</span>
              <span className="text-[var(--qd-text-secondary)]">{decision.invalidationCondition}</span>
            </div>
          </div>
        </div>

        {/* Invalidation Hard Gate Banner (No residual entry suggestions; keeps exit/protection) */}
        {isInvalidated && (
          <div
            data-testid="scenario-card-invalidated-banner"
            className="rounded-xl border border-rose-500/45 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-300 space-y-1.5"
          >
            <div className="font-semibold">
              原计划已作废 · 已禁止新开仓预填与挂单建议（切换风格无法重新激活）
            </div>
            {decision.allowExitAndProtection && onOpenExitProtection && (
              <button
                type="button"
                data-testid="scenario-card-exit-protection-btn"
                onClick={() => onOpenExitProtection(decision)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 border border-rose-500/45 text-rose-200 font-medium hover:bg-rose-500/30 cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                保留功能：管理已有持仓退出与保护
              </button>
            )}
          </div>
        )}

        {/* Primary Action Buttons */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <button
            type="button"
            data-testid="scenario-card-why-btn"
            aria-expanded={whyOpen}
            onClick={() => setWhyOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[11px] font-medium text-[var(--qd-text)] cursor-pointer"
          >
            <HelpCircle className="h-3 w-3 text-[var(--qd-accent-text)]" />
            <span>为什么</span>
            {whyOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>

          {!isInvalidated && decision.canPrefillNewEntry && onPrefillFromDecision && (
            <button
              type="button"
              data-testid="scenario-card-prefill-plan-btn"
              onClick={() => {
                onPrefillFromDecision(decision, false);
                triggerNotice('已按原计划区预填至模拟委托预览（未改变原计划参数）');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/25 text-[11px] font-semibold cursor-pointer"
            >
              按计划预填
            </button>
          )}

          {!isInvalidated && decision.canCreateEntryAlert && onCreateReturnAlert && (
            <button
              type="button"
              data-testid="scenario-card-return-alert-btn"
              onClick={() => {
                onCreateReturnAlert(decision);
                triggerNotice(`已添加回踩 ${decision.plan.zoneHigh} 提醒`);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-400 hover:bg-amber-500/20 text-[11px] font-medium cursor-pointer"
            >
              <Bell className="h-3 w-3" />
              <span>回到区域提醒</span>
            </button>
          )}

          <button
            type="button"
            data-testid="scenario-card-style-compare-btn"
            aria-expanded={styleCompareOpen}
            onClick={() => setStyleCompareOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-alt)] hover:bg-[var(--qd-surface-elevated)] text-[11px] font-medium text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] cursor-pointer"
          >
            <Layers className="h-3 w-3" />
            <span>查看另一种风格</span>
          </button>

          {!isInvalidated && onPrefillFromDecision && (
            <button
              type="button"
              data-testid="scenario-card-independent-idea-btn"
              onClick={() => {
                onPrefillFromDecision(decision, true);
                triggerNotice('已按「独立新想法」载入委托预览（与原计划分开记账，不放宽风控校验）');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-alt)] hover:bg-[var(--qd-surface-elevated)] text-[11px] font-medium text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] cursor-pointer"
            >
              <FilePlus2 className="h-3 w-3" />
              <span>记录为独立想法</span>
            </button>
          )}
        </div>

        {cardNotice && (
          <div className="rounded-lg bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] px-2.5 py-1.5 text-[11px]">
            {cardNotice}
          </div>
        )}

        {/* Expandable "为什么" Panel: Underlying Indicators & Highlight Chart Zone */}
        {whyOpen && (
          <div
            data-testid="scenario-card-why-panel"
            className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-alt)] p-2.5 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--qd-text)]">
                底层指标与图上对应区域（Plan {decision.planId} · v{decision.version}）
              </span>
              {onHighlightChartZone && (
                <button
                  type="button"
                  data-testid="scenario-card-highlight-chart-btn"
                  onClick={() => {
                    onHighlightChartZone(decision);
                    triggerNotice('已在 K 线图上投影/高亮该计划区与止损目标位');
                  }}
                  className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--qd-accent-text)] hover:underline cursor-pointer"
                >
                  <Crosshair className="h-3 w-3" />
                  在图上高亮区域
                </button>
              )}
            </div>
            <div className="space-y-1">
              {decision.indicatorEvidence.map((ev) => (
                <div
                  key={ev.label}
                  className="flex items-baseline justify-between gap-2 text-[11px] border-t border-[var(--qd-border)]/60 pt-1 first:border-t-0 first:pt-0"
                >
                  <span className="text-[var(--qd-text-muted)]">{ev.label}</span>
                  <span className="font-mono text-[var(--qd-text)] text-right tabular-nums">
                    {ev.value}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Expandable Style Comparison Panel */}
        {styleCompareOpen && (
          <div
            data-testid="scenario-card-style-panel"
            className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-alt)] p-2.5 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--qd-text)]">
                同场景三种风格对照（当前主卡：{EXECUTION_STYLE_LABELS[selectedStyle]}）
              </span>
              {isInvalidated && (
                <span className="text-[10px] text-rose-400 font-medium">
                  已失效：任何风格均不可激活
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 gap-1.5">
              {decision.styleComparisons.map((sc) => {
                const active = sc.style === selectedStyle;
                return (
                  <button
                    key={sc.style}
                    type="button"
                    data-testid={`scenario-style-option-${sc.style}`}
                    onClick={() => onSelectStyle(sc.style)}
                    className={cn(
                      'w-full text-left rounded-lg px-2.5 py-1.5 border transition-colors cursor-pointer',
                      active
                        ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)]'
                        : 'border-[var(--qd-border)] bg-[var(--qd-surface)] hover:bg-[var(--qd-surface-elevated)]'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-[var(--qd-text)]">{sc.styleLabel}</span>
                      <span
                        className={cn(
                          'text-[10px] font-mono',
                          sc.allowedInCurrentState ? 'text-emerald-400' : 'text-[var(--qd-text-muted)]'
                        )}
                      >
                        {sc.allowedInCurrentState ? '当前允许' : isInvalidated ? '已失效禁用' : '等待条件'}
                      </span>
                    </div>
                    <div className="text-[10.5px] text-[var(--qd-text-secondary)] mt-0.5">
                      {sc.actionSummary} · 触发：{sc.triggerCondition}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
