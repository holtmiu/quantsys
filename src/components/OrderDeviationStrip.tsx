import { AlertTriangle, CheckCircle2, FilePlus2, Info } from 'lucide-react';
import type { EntryDeviationEvaluation, ScenarioDecisionSnapshot } from '../quant/scenarioDecision.ts';
import {
  USER_INTENT_LABELS,
  type UserDecisionIntent,
} from '../quant/roundTripReview.ts';
import { cn } from '../lib/utils';

interface OrderDeviationStripProps {
  decision: ScenarioDecisionSnapshot;
  evaluation: EntryDeviationEvaluation | null;
  orderDirection?: 'LONG' | 'SHORT' | 'CLOSE';
  selectedIntent: UserDecisionIntent;
  onSelectIntent: (intent: UserDecisionIntent) => void;
  independentIdeaMode: boolean;
  onToggleIndependentIdea: (next: boolean) => void;
}

const QUICK_INTENTS: UserDecisionIntent[] = [
  'UNSPECIFIED',
  'ACTIVE_PRICE_ADJUST',
  'IMPULSE_CHASE',
  'EARLY_PROBE',
];

export function OrderDeviationStrip({
  decision,
  evaluation,
  orderDirection,
  selectedIntent,
  onSelectIntent,
  independentIdeaMode,
  onToggleIndependentIdea,
}: OrderDeviationStripProps) {
  // Never apply an entry-plan deviation strip to a closing/exit order or when no validated plan exists
  if (
    orderDirection === 'CLOSE' ||
    !decision.hasExecutablePlan ||
    !decision.plan ||
    !decision.direction ||
    !evaluation
  ) {
    return null;
  }

  // Never show a SHORT plan's SL/TP inside a LONG order ticket (or vice versa)
  if (orderDirection && orderDirection !== decision.direction) {
    return (
      <div
        data-testid="order-deviation-direction-mismatch"
        className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-alt)]/70 px-2.5 py-2 text-[11px] flex items-start gap-2 text-[var(--qd-text-secondary)]"
      >
        <Info className="h-3.5 w-3.5 text-[var(--qd-text-muted)] shrink-0 mt-0.5" />
        <span className="leading-relaxed">
          当前雷达主场景为{decision.direction === 'SHORT' ? '做空' : '做多'}计划（
          <span className="font-mono tabular-nums">
            {evaluation.originalZoneLow}–{evaluation.originalZoneHigh}
          </span>
          ），与当前「{orderDirection === 'LONG' ? '买入做多' : '卖出开空'}」方向相反，不套用原计划盈亏比。
        </span>
      </div>
    );
  }

  // Low-distraction rule: when inside plan zone and applicable, keep ultra-quiet 1-line confirmation
  if (evaluation.applicable && !evaluation.isSignificantDeviation && !independentIdeaMode) {
    return (
      <div
        data-testid="order-deviation-in-zone"
        className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2 text-emerald-400"
      >
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">
            位于原计划区 {evaluation.originalZoneLow}–{evaluation.originalZoneHigh} 内（按计划{' '}
            {evaluation.proposedRr ?? evaluation.originalRr}R）
          </span>
        </span>
        <span className="text-[10px] font-mono text-[var(--qd-text-muted)] shrink-0">
          Plan {decision.planId}
        </span>
      </div>
    );
  }

  return (
    <div
      data-testid="order-deviation-summary-strip"
      data-applicable={evaluation.applicable ? 'true' : 'false'}
      className={cn(
        'rounded-xl border p-2.5 text-[11px] space-y-2',
        !evaluation.applicable
          ? 'border-rose-500/50 bg-rose-500/10 text-rose-200'
          : independentIdeaMode
            ? 'border-sky-500/45 bg-sky-500/10 text-[var(--qd-text)]'
            : 'border-amber-500/45 bg-amber-500/10 text-[var(--qd-text)]'
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-1.5 min-w-0">
          {!evaluation.applicable ? (
            <AlertTriangle className="h-3.5 w-3.5 text-rose-400 shrink-0 mt-0.5" />
          ) : (
            <Info className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="space-y-0.5 min-w-0">
            <div className="font-semibold leading-snug">
              {!evaluation.applicable
                ? '原计划不适用（已禁止输出误导性盈亏比）'
                : independentIdeaMode
                  ? '已标记为独立新想法（与原计划分开记账）'
                  : '入场价已偏离原计划区 · 风险收益变化摘要'}
            </div>
            <p className="text-[11px] text-[var(--qd-text-secondary)] leading-relaxed">
              {evaluation.summaryLine}
            </p>
          </div>
        </div>
      </div>

      {/* Immutable original plan reminder + Post-cost estimate */}
      <div className="rounded-lg bg-[var(--qd-surface)]/80 border border-[var(--qd-border)] px-2 py-1.5 font-mono text-[10.5px] tabular-nums space-y-0.5 text-[var(--qd-text-secondary)]">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <span>
            原计划未改动：{evaluation.originalZoneLow}–{evaluation.originalZoneHigh} (SL{' '}
            {evaluation.stopLossPrice} / TP1 {evaluation.tp1Price})
          </span>
          {evaluation.applicable && evaluation.originalRr !== null && evaluation.proposedRr !== null && (
            <span className="font-semibold text-amber-400">
              {evaluation.originalRr}R → {evaluation.proposedRr}R
              {evaluation.perUnitRiskChangePct !== null && evaluation.perUnitRiskChangePct > 0
                ? ` · 风险 +${evaluation.perUnitRiskChangePct}%`
                : ''}
            </span>
          )}
        </div>
        {evaluation.applicable && evaluation.postCostEstimate.available ? (
          <div className="text-[10px] text-[var(--qd-text-muted)]">
            含成本估算（数量 {evaluation.postCostEstimate.normalizedQty}）：净盈亏比{' '}
            <strong className="text-[var(--qd-text)]">
              {evaluation.postCostEstimate.netRr ?? '—'}R
            </strong>
            ，含费滑总风险约{' '}
            <strong className="text-rose-400">
              -${evaluation.postCostEstimate.totalRiskUsd?.toFixed(2)}
            </strong>{' '}
            （模拟价差风险 -${evaluation.preCostSimulation.totalRiskUsd?.toFixed(2)} + 费 $
            {evaluation.postCostEstimate.feeUsd?.toFixed(2)} + 滑点 $
            {evaluation.postCostEstimate.slippageUsd?.toFixed(2)}）
          </div>
        ) : evaluation.applicable ? (
          <div className="text-[10px] text-[var(--qd-text-muted)]">
            含成本估算待补全：{evaluation.postCostEstimate.missingParams.join('、')}（上方比率仅用于模拟，未计成本）
          </div>
        ) : null}
      </div>

      {/* Optional 1-click reason selector (NEVER forced) + Independent Idea toggle */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--qd-text-muted)]">
          <span>可选标明本次操作原因（不强迫填写，默认仅记价位偏离）：</span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {QUICK_INTENTS.map((intent) => {
            const active = !independentIdeaMode && selectedIntent === intent;
            return (
              <button
                key={intent}
                type="button"
                data-testid={`order-intent-chip-${intent}`}
                onClick={() => {
                  onToggleIndependentIdea(false);
                  onSelectIntent(intent);
                }}
                className={cn(
                  'px-2 py-0.5 rounded-md text-[10.5px] border transition-colors cursor-pointer',
                  active
                    ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] font-semibold'
                    : 'border-[var(--qd-border)] bg-[var(--qd-surface)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
                )}
              >
                {USER_INTENT_LABELS[intent]}
              </button>
            );
          })}
          <button
            type="button"
            data-testid="order-intent-independent-idea"
            onClick={() => {
              const next = !independentIdeaMode;
              onToggleIndependentIdea(next);
              if (next) onSelectIntent('INDEPENDENT_IDEA');
              else onSelectIntent('UNSPECIFIED');
            }}
            className={cn(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] border transition-colors cursor-pointer',
              independentIdeaMode
                ? 'border-sky-400 bg-sky-500/20 text-sky-300 font-semibold'
                : 'border-[var(--qd-border)] bg-[var(--qd-surface)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
            )}
          >
            <FilePlus2 className="h-3 w-3" />
            <span>记录为独立想法</span>
          </button>
        </div>
      </div>
    </div>
  );
}
