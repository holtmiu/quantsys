import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Edit3,
  FileText,
  Filter,
  GitBranch,
  History,
  Info,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  BATCH1_SYNTHETIC_REVIEW_DATASET,
  EXECUTION_METHOD_LABELS,
  IDEA_ORIGIN_LABELS,
  REVIEW_BUCKET_LABELS,
  USER_INTENT_LABELS,
  appendPostHocAnnotation,
  buildBatch1ReviewSummary,
  filterPositionRounds,
  type Batch1ReviewDataset,
  type PositionRoundRecord,
  type PostHocAnnotation,
  type ReviewPrimaryBucket,
  type UserDecisionIntent,
} from '../quant/roundTripReview.ts';
import { formatBeijingDateTime } from '../quant/scenarioDecision.ts';
import { cn } from '../lib/utils';

interface RoundTripReviewPanelProps {
  /** Local paper/recorded fills from this session (stored in versioned quantdesk_decision_review_v1) */
  localDataset?: Batch1ReviewDataset | null;
  postHocByRoundId: Record<string, PostHocAnnotation[]>;
  onSavePostHocAnnotation: (
    roundId: string,
    annotation: { userIntent: UserDecisionIntent; note: string }
  ) => void;
  onSelectSymbol?: (symbol: string) => void;
}

const PRIMARY_FILTERS: Array<{ key: 'ALL' | ReviewPrimaryBucket; label: string }> = [
  { key: 'ALL', label: '全部轮次' },
  { key: 'FOLLOWED_PLAN', label: '遵循计划' },
  { key: 'ACTIVE_ADJUSTED', label: '主动调整' },
  { key: 'INDEPENDENT_MANUAL', label: '独立手动' },
  { key: 'UNKNOWN_ORIGIN', label: '来源不明' },
  { key: 'MIXED', label: '混合来源' },
];

const POST_HOC_INTENTS: UserDecisionIntent[] = [
  'IMPULSE_CHASE',
  'INDEPENDENT_IDEA',
  'ACTIVE_PRICE_ADJUST',
  'EARLY_PROBE',
  'FOLLOW_PLAN',
];

function fmtUsd(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : '-'}$${Math.abs(val).toFixed(2)}`;
}

export function RoundTripReviewPanel({
  localDataset,
  postHocByRoundId,
  onSavePostHocAnnotation,
  onSelectSymbol,
}: RoundTripReviewPanelProps) {
  const hasLocalFills = Boolean(localDataset && localDataset.fills.length > 0);
  const [sourceMode, setSourceMode] = useState<'SYNTHETIC' | 'LOCAL'>(
    hasLocalFills ? 'LOCAL' : 'SYNTHETIC'
  );
  const [bucketFilter, setBucketFilter] = useState<'ALL' | ReviewPrimaryBucket>('ALL');
  const [onlyChase, setOnlyChase] = useState(false);
  const [onlyOutsideZone, setOnlyOutsideZone] = useState(false);
  const [expandedRoundId, setExpandedRoundId] = useState<string | null>(null);
  const [annotatingRoundId, setAnnotatingRoundId] = useState<string | null>(null);
  const [draftIntent, setDraftIntent] = useState<UserDecisionIntent>('IMPULSE_CHASE');
  const [draftNote, setDraftNote] = useState('');

  const activeDataset =
    sourceMode === 'LOCAL' && localDataset
      ? localDataset
      : BATCH1_SYNTHETIC_REVIEW_DATASET;

  const summary = useMemo(() => {
    const base = buildBatch1ReviewSummary(activeDataset);
    // Apply persisted append-only post-hoc annotations immutably (never altering original A/B/C or PnL!)
    const mergedRounds = base.rounds.map((r) => {
      const savedList = postHocByRoundId[r.roundId];
      if (!savedList || savedList.length === 0) return r;
      let acc = r;
      for (const ann of savedList) {
        if (acc.postHocAnnotations.some((x) => x.annotationId === ann.annotationId)) continue;
        acc = appendPostHocAnnotation(acc, {
          userIntent: ann.userIntent,
          note: ann.note,
          annotatedAtSec: ann.annotatedAtSec,
        });
      }
      return acc;
    });

    return {
      ...base,
      rounds: mergedRounds,
      executionDeviationSummary: {
        ...base.executionDeviationSummary,
        userConfirmedChaseCount: mergedRounds.filter((r) => r.userConfirmedChase).length,
      },
    };
  }, [activeDataset, postHocByRoundId]);

  const filteredRounds = useMemo(
    () =>
      filterPositionRounds(summary.rounds, {
        bucket: bucketFilter,
        onlyUserConfirmedChase: onlyChase,
        onlyFilledOutsidePlanZone: onlyOutsideZone,
      }),
    [summary.rounds, bucketFilter, onlyChase, onlyOutsideZone]
  );

  const handleSubmitAnnotation = (round: PositionRoundRecord) => {
    onSavePostHocAnnotation(round.roundId, {
      userIntent: draftIntent,
      note: draftNote.trim(),
    });
    setAnnotatingRoundId(null);
    setDraftNote('');
  };

  return (
    <div data-testid="round-trip-review-panel" className="space-y-3 text-xs">
      {/* Top Dataset Selector & Honesty Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 p-0.5 rounded-xl bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)]">
          <button
            type="button"
            data-testid="review-source-synthetic"
            onClick={() => setSourceMode('SYNTHETIC')}
            className={cn(
              'px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer',
              sourceMode === 'SYNTHETIC'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            Batch 1 合成验收样本 ({BATCH1_SYNTHETIC_REVIEW_DATASET.fills.length / 2} 轮)
          </button>
          <button
            type="button"
            data-testid="review-source-local"
            onClick={() => setSourceMode('LOCAL')}
            className={cn(
              'px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer',
              sourceMode === 'LOCAL'
                ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
            )}
          >
            本地模拟成交账本 ({localDataset?.fills.length ?? 0} 笔)
          </button>
        </div>

        <span className="text-[11px] text-[var(--qd-text-muted)] font-mono">
          {summary.realAccountSummary.windowLabel}
        </span>
      </div>

      {/* 3 Strictly Separated Review Metrics Strips (1A) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5">
        {/* Card 1: Real Account PnL (ALL real fills always included) */}
        <div
          data-testid="review-real-account-summary"
          className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)]/60 p-3 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[var(--qd-text)]">
              1. 账户真实盈亏（全量成交入账）
            </span>
            <span className="text-[10px] font-mono text-[var(--qd-text-muted)]">
              {summary.realAccountSummary.closedRounds} 轮已平 / {summary.realAccountSummary.openRounds} 持仓
            </span>
          </div>
          <div className="flex items-baseline gap-3 font-mono tabular-nums">
            <span
              data-testid="review-real-total-net-pnl"
              className={cn(
                'text-base font-bold',
                summary.realAccountSummary.totalNetPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
              )}
            >
              {fmtUsd(summary.realAccountSummary.totalNetPnlUsd)}
            </span>
            <span className="text-[11px] text-[var(--qd-text-secondary)]">
              毛盈亏 {fmtUsd(summary.realAccountSummary.totalGrossPnlUsd)} · 已知费 $
              {summary.realAccountSummary.totalKnownFeesUsd.toFixed(2)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] font-mono tabular-nums text-[var(--qd-text-muted)]">
            <span>
              轮次胜率{' '}
              {summary.realAccountSummary.winRatePct !== null
                ? `${summary.realAccountSummary.winRatePct}%`
                : '—'}
            </span>
            <span>
              PF{' '}
              {summary.realAccountSummary.profitFactor !== null
                ? summary.realAccountSummary.profitFactor.toFixed(2)
                : '—'}
            </span>
            <span>均盈 {fmtUsd(summary.realAccountSummary.avgWinUsd)}</span>
            <span>均亏 {fmtUsd(summary.realAccountSummary.avgLossUsd)}</span>
          </div>
          <p className="text-[10px] text-[var(--qd-text-muted)] leading-snug">
            {summary.realAccountSummary.feeBasisNote}
          </p>
        </div>

        {/* Card 2: Pre-Frozen Signal Plan Simulation */}
        <div
          data-testid="review-plan-simulation-summary"
          className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)]/60 p-3 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[var(--qd-text)]">
              2. 事前冻结计划模拟（与实盘分列）
            </span>
            <span className="text-[10px] font-mono text-[var(--qd-text-muted)]">
              共 {summary.planSimulationSummary.totalFrozenSignals} 个信号
            </span>
          </div>
          <div className="flex items-baseline gap-3 font-mono tabular-nums">
            <span className="text-base font-bold text-sky-400">
              {fmtUsd(summary.planSimulationSummary.simulatedTotalPnlUsd)}
            </span>
            <span className="text-[11px] text-[var(--qd-text-secondary)]">
              触发 {summary.planSimulationSummary.triggeredCount} · 未交易{' '}
              {summary.planSimulationSummary.untriggeredCount} · 作废{' '}
              {summary.planSimulationSummary.invalidatedCount}
            </span>
          </div>
          <p className="text-[10px] text-[var(--qd-text-muted)] leading-snug">
            未触发或撤单计划仅列为「未交易」，绝不把未成交的理论涨幅算成「漏赚」或混入真实账户盈亏。
          </p>
        </div>

        {/* Card 3: Matched Order Execution Deviation */}
        <div
          data-testid="review-execution-deviation-summary"
          className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)]/60 p-3 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[var(--qd-text)]">
              3. 可匹配执行偏差与样本透明度
            </span>
            <span className="text-[10px] font-mono text-amber-400">
              已匹配 {summary.executionDeviationSummary.matchedRatioPct}%
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-[var(--qd-text-secondary)]">
            <span>已关联计划：{summary.executionDeviationSummary.matchedRoundsCount} 轮</span>
            <span>来源不明：{summary.executionDeviationSummary.unknownOriginCount} 轮</span>
            <span>执行价差待核：{summary.executionDeviationSummary.slippagePendingReviewCount} 轮</span>
            <span>用户确认追价：{summary.executionDeviationSummary.userConfirmedChaseCount} 轮</span>
          </div>
          <p className="text-[10px] text-[var(--qd-text-muted)] leading-snug">
            严格区分主动改价、市价提交后滑点与交易所外部成交；无足够关联证据即标为「未关联」。
          </p>
        </div>
      </div>

      {/* 4 Primary Filters + 2 Independent Filters (1A) */}
      <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-y border-[var(--qd-border)]">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="按归因分类筛选">
          <Filter className="h-3.5 w-3.5 text-[var(--qd-text-muted)] mr-1" />
          {PRIMARY_FILTERS.map((f) => {
            const count =
              f.key === 'ALL'
                ? summary.rounds.length
                : summary.rounds.filter((r) => r.reviewBucket === f.key).length;
            if (f.key === 'MIXED' && count === 0) return null;
            const active = bucketFilter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                data-testid={`review-filter-${f.key}`}
                onClick={() => setBucketFilter(f.key)}
                className={cn(
                  'px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer',
                  active
                    ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] border border-[var(--qd-accent)]/45'
                    : 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] border border-transparent'
                )}
              >
                {f.label} ({count})
              </button>
            );
          })}
        </div>

        {/* 2 Independent Filters */}
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--qd-text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="review-toggle-confirmed-chase"
              checked={onlyChase}
              onChange={(e) => setOnlyChase(e.target.checked)}
              className="rounded border-[var(--qd-border)] accent-amber-500"
            />
            <span>用户确认追价 ({summary.executionDeviationSummary.userConfirmedChaseCount})</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--qd-text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="review-toggle-outside-zone"
              checked={onlyOutsideZone}
              onChange={(e) => setOnlyOutsideZone(e.target.checked)}
              className="rounded border-[var(--qd-border)] accent-sky-500"
            />
            <span>成交在计划区外 ({summary.executionDeviationSummary.outsidePlanZoneCount})</span>
          </label>
        </div>
      </div>

      {/* Round-Trip Position List */}
      {filteredRounds.length === 0 ? (
        <div className="py-8 text-center space-y-1">
          <p className="text-xs font-medium text-[var(--qd-text-secondary)]">
            当前筛选条件下暂无匹配仓位轮次
          </p>
          <p className="text-[11px] text-[var(--qd-text-muted)]">
            可切换顶部「Batch 1 合成验收样本」查看 1C #1–#6 完整演示，或在模拟盘下单后自动归档。
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {filteredRounds.map((round) => {
            const isExpanded = expandedRoundId === round.roundId;
            const isAnnotating = annotatingRoundId === round.roundId;
            const hasPostHoc = round.postHocAnnotations.length > 0;
            const displaySymbol = round.instrumentKey.includes(':')
              ? round.instrumentKey.slice(round.instrumentKey.indexOf(':') + 1)
              : round.instrumentKey;

            const bucketTone =
              round.reviewBucket === 'FOLLOWED_PLAN'
                ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/35'
                : round.reviewBucket === 'ACTIVE_ADJUSTED'
                  ? 'bg-amber-500/15 text-amber-400 border-amber-500/35'
                  : round.reviewBucket === 'INDEPENDENT_MANUAL'
                    ? 'bg-sky-500/15 text-sky-400 border-sky-500/35'
                    : round.reviewBucket === 'MIXED'
                      ? 'bg-purple-500/15 text-purple-300 border-purple-500/35'
                      : 'bg-zinc-500/15 text-zinc-300 border-zinc-500/35';

            return (
              <div
                key={round.roundId}
                data-testid={`review-round-card-${round.roundId}`}
                data-review-bucket={round.reviewBucket}
                className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface)] p-3 space-y-2"
              >
                {/* Row 1: Identity, Primary Bucket, Special Flags & Net PnL */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10.5px] text-[var(--qd-text-muted)]">
                        {round.roundId}
                      </span>
                      <button
                        type="button"
                        onClick={() => onSelectSymbol?.(displaySymbol)}
                        className="font-mono text-xs font-bold text-[var(--qd-text)] hover:text-[var(--qd-accent-text)] cursor-pointer"
                      >
                        {round.instrumentKey}
                      </button>
                      <span
                        className={cn(
                          'text-[10.5px] font-semibold',
                          round.direction === 'LONG' ? 'text-emerald-400' : 'text-rose-400'
                        )}
                      >
                        {round.direction === 'LONG' ? '做多' : '做空'}
                      </span>
                      <span
                        className={cn(
                          'px-1.5 py-0.5 rounded border text-[10px] font-semibold',
                          bucketTone
                        )}
                      >
                        {REVIEW_BUCKET_LABELS[round.reviewBucket]}
                      </span>
                      {round.executionSlippagePendingReview && (
                        <span
                          data-testid={`review-slippage-badge-${round.roundId}`}
                          className="px-1.5 py-0.5 rounded border border-sky-500/40 bg-sky-500/15 text-sky-300 text-[10px] font-medium"
                        >
                          执行价差待核（非追价）
                        </span>
                      )}
                      {round.filledOutsidePlanZone && !round.executionSlippagePendingReview && (
                        <span className="px-1.5 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 text-amber-300 text-[10px]">
                          成交在计划区外
                        </span>
                      )}
                      {round.userConfirmedChase && (
                        <span className="px-1.5 py-0.5 rounded border border-rose-500/40 bg-rose-500/15 text-rose-300 text-[10px] font-medium">
                          用户确认追价
                        </span>
                      )}
                      {hasPostHoc && (
                        <span
                          data-testid={`review-posthoc-badge-${round.roundId}`}
                          className="px-1.5 py-0.5 rounded border border-purple-500/40 bg-purple-500/15 text-purple-300 text-[10px] font-medium"
                        >
                          事后补录
                        </span>
                      )}
                    </div>

                    {/* 4-Dimension Fact Attribution Strip (1A) */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--qd-text-secondary)]">
                      <span>
                        想法来源：<strong className="text-[var(--qd-text)]">{IDEA_ORIGIN_LABELS[round.ideaOrigin]}</strong>
                      </span>
                      <span>
                        下单方式：<strong className="text-[var(--qd-text)]">{EXECUTION_METHOD_LABELS[round.executionMethod]}</strong>
                      </span>
                      <span>
                        用户决定：<strong className="text-[var(--qd-text)]">{USER_INTENT_LABELS[round.userIntent]}</strong>
                      </span>
                      <span>
                        关联状态：
                        <strong className="font-mono text-[var(--qd-text)]">
                          {round.linkageStatus === 'LINKED'
                            ? `${round.planId} (v${round.planVersion ?? 1})`
                            : '未关联'}
                        </strong>
                      </span>
                    </div>
                  </div>

                  {/* Right PnL & Fill Telemetry */}
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <div
                      className={cn(
                        'text-sm font-bold',
                        round.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      )}
                    >
                      净 {fmtUsd(round.netPnlUsd)}
                    </div>
                    <div className="text-[10.5px] text-[var(--qd-text-muted)]">
                      毛 {fmtUsd(round.grossPnlUsd)} · 费{' '}
                      {round.hasMissingFee ? '缺失' : `$${(round.totalFeeUsd ?? 0).toFixed(2)}`}
                    </div>
                    <div className="text-[10px] text-[var(--qd-text-muted)]">
                      均入 {round.avgEntryPrice} → 均出 {round.avgExitPrice ?? '持仓中'} · {round.fillCount} 笔成交
                    </div>
                  </div>
                </div>

                {/* Action Row: Inspect A/B/C Snapshots & Post-Hoc Annotate */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[var(--qd-border)]/70">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] font-mono text-[var(--qd-text-muted)]">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      开仓 {formatBeijingDateTime(round.openedAtSec)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      {round.protectionStatus === 'VERIFIED' ? (
                        <ShieldCheck className="h-3 w-3 text-emerald-400" />
                      ) : round.protectionStatus === 'FAILED' || round.protectionStatus === 'PARTIAL' ? (
                        <ShieldAlert className="h-3 w-3 text-rose-400" />
                      ) : (
                        <Info className="h-3 w-3 text-zinc-400" />
                      )}
                      保护状态：{round.protectionStatus}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`review-toggle-abc-${round.roundId}`}
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedRoundId(isExpanded ? null : round.roundId)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[11px] font-medium text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] cursor-pointer"
                    >
                      <History className="h-3 w-3" />
                      <span>{isExpanded ? '收起 A/B/C 快照' : '查看 A/B/C 快照'}</span>
                    </button>

                    <button
                      type="button"
                      data-testid={`review-annotate-btn-${round.roundId}`}
                      onClick={() => {
                        setAnnotatingRoundId(isAnnotating ? null : round.roundId);
                        setDraftIntent(
                          round.userIntent !== 'UNSPECIFIED' ? round.userIntent : 'IMPULSE_CHASE'
                        );
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-purple-500/35 bg-purple-500/10 text-[11px] font-medium text-purple-300 hover:bg-purple-500/20 cursor-pointer"
                    >
                      <Edit3 className="h-3 w-3" />
                      <span>事后补录原因</span>
                    </button>
                  </div>
                </div>

                {/* Inline Post-Hoc Annotation Editor (Append-Only, Never Forges Original Snapshot) */}
                {isAnnotating && (
                  <div
                    data-testid={`review-annotate-form-${round.roundId}`}
                    className="rounded-xl border border-purple-500/35 bg-purple-500/8 p-2.5 space-y-2"
                  >
                    <div className="text-[11px] font-semibold text-purple-200">
                      事后补录原因（仅追加记录并标明「事后补录」，绝不篡改原始 A/B/C 快照与账户总盈亏）
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {POST_HOC_INTENTS.map((intent) => (
                        <button
                          key={intent}
                          type="button"
                          onClick={() => setDraftIntent(intent)}
                          className={cn(
                            'px-2 py-0.5 rounded-md text-[10.5px] border cursor-pointer',
                            draftIntent === intent
                              ? 'border-purple-400 bg-purple-500/25 text-white font-semibold'
                              : 'border-[var(--qd-border)] bg-[var(--qd-surface)] text-[var(--qd-text-secondary)]'
                          )}
                        >
                          {USER_INTENT_LABELS[intent]}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        data-testid={`review-annotate-note-${round.roundId}`}
                        value={draftNote}
                        onChange={(e) => setDraftNote(e.target.value)}
                        placeholder="选填复盘说明（例如：在交易所 App 看到急拉直接追入）"
                        className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-lg bg-[var(--qd-input-bg)] border border-[var(--qd-border)] text-[11px] text-[var(--qd-text)]"
                      />
                      <button
                        type="button"
                        data-testid={`review-annotate-save-${round.roundId}`}
                        onClick={() => handleSubmitAnnotation(round)}
                        className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-[11px] font-semibold cursor-pointer"
                      >
                        保存事后补录
                      </button>
                    </div>
                  </div>
                )}

                {/* Expandable A / B / C Chronological Immutable Snapshots */}
                {isExpanded && (
                  <div
                    data-testid={`review-abc-detail-${round.roundId}`}
                    className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-alt)] p-3 space-y-2.5"
                  >
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                      {/* Snapshot A */}
                      <div className="rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface)] p-2 space-y-1">
                        <div className="text-[10.5px] font-semibold text-sky-400">
                          A · 决策前冻结原计划
                        </div>
                        {round.snapshotA ? (
                          <div className="text-[10.5px] font-mono text-[var(--qd-text-secondary)] space-y-0.5">
                            <div className="font-sans text-[var(--qd-text)] font-medium">
                              {round.snapshotA.scenarioLabel} (v{round.snapshotA.version})
                            </div>
                            <div>
                              原区间 {round.snapshotA.zoneLow}–{round.snapshotA.zoneHigh}
                            </div>
                            <div>
                              SL {round.snapshotA.stopLossPrice} · TP1 {round.snapshotA.tp1Price} ·{' '}
                              {round.snapshotA.plannedRr ?? '—'}R
                            </div>
                            <div className="text-[10px] text-[var(--qd-text-muted)]">
                              冻结：{formatBeijingDateTime(round.snapshotA.frozenAtSec)}
                            </div>
                          </div>
                        ) : (
                          <div className="text-[10.5px] text-[var(--qd-text-muted)]">
                            无事前系统计划快照（严禁事后伪造当时快照）。
                          </div>
                        )}
                      </div>

                      {/* Snapshot B */}
                      <div className="rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface)] p-2 space-y-1">
                        <div className="text-[10.5px] font-semibold text-amber-400">
                          B · 用户当时确认意图
                        </div>
                        {round.snapshotB ? (
                          <div className="text-[10.5px] font-mono text-[var(--qd-text-secondary)] space-y-0.5">
                            <div>
                              {round.snapshotB.orderType} 提交价 {round.snapshotB.submittedPrice} ×{' '}
                              {round.snapshotB.quantity}
                            </div>
                            <div>决策时现价 {round.snapshotB.priceAtDecision}</div>
                            <div>
                              确认意图：
                              {USER_INTENT_LABELS[round.snapshotB.explicitIntent ?? 'UNSPECIFIED']}
                            </div>
                            <div className="text-[10px] text-[var(--qd-text-muted)]">
                              确认：{formatBeijingDateTime(round.snapshotB.confirmedAtSec)}
                            </div>
                          </div>
                        ) : (
                          <div className="text-[10.5px] text-[var(--qd-text-muted)]">
                            非本系统发单，无事前提交快照（不能声称交易前曾提示）。
                          </div>
                        )}
                      </div>

                      {/* Snapshot C */}
                      <div className="rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface)] p-2 space-y-1">
                        <div className="text-[10.5px] font-semibold text-emerald-400">
                          C · 成交与保护回报
                        </div>
                        <div className="text-[10.5px] font-mono text-[var(--qd-text-secondary)] space-y-0.5">
                          <div>
                            均价 {round.avgEntryPrice} · 数量 {round.maxQuantity}
                          </div>
                          <div>
                            订单数 {round.orderIds.length} / 成交笔数 {round.fillCount} (1对多)
                          </div>
                          <div>保护状态：{round.protectionStatus}</div>
                          {round.snapshotC?.exitReason && (
                            <div className="font-sans text-[10px] text-[var(--qd-text-muted)]">
                              {round.snapshotC.exitReason}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Revisions & Post-hoc audit log */}
                    {(round.revisions.length > 0 || round.postHocAnnotations.length > 0) && (
                      <div className="space-y-1 pt-1 border-t border-[var(--qd-border)]">
                        <div className="text-[10.5px] font-semibold text-[var(--qd-text)] flex items-center gap-1">
                          <GitBranch className="h-3 w-3 text-purple-400" />
                          追加修订与事后补录日志
                        </div>
                        {round.revisions.map((rev) => (
                          <div
                            key={rev.revisionId}
                            className="text-[10.5px] text-[var(--qd-text-secondary)] flex items-baseline justify-between gap-2"
                          >
                            <span>• {rev.summary}</span>
                            <span className="font-mono text-[10px] text-[var(--qd-text-muted)] shrink-0">
                              {formatBeijingDateTime(rev.timestampSec)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Pre-Frozen Plan Simulation List (Explicitly shows "未交易" for untriggered plans, 1C#5) */}
      {summary.planSimulations.length > 0 && (
        <div
          data-testid="review-untriggered-sim-list"
          className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-alt)] p-3 space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[var(--qd-text)] inline-flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5 text-sky-400" />
              事前冻结计划模拟路径（含未触发/失效记录，独立于实盘盈亏）
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            {summary.planSimulations.map((ps) => (
              <div
                key={ps.simId}
                data-testid={`review-plan-sim-${ps.planId}`}
                className="rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface)] p-2.5 space-y-1"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-mono text-[11px] font-semibold text-[var(--qd-text)] truncate">
                    {ps.instrumentKey}
                  </span>
                  <span
                    className={cn(
                      'px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0',
                      ps.status === 'TRIGGERED_WIN'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : ps.status === 'UNTRIGGERED'
                          ? 'bg-zinc-500/20 text-zinc-300'
                          : 'bg-rose-500/15 text-rose-400'
                    )}
                  >
                    {ps.displayStatusLabel}
                  </span>
                </div>
                <div className="font-mono text-[10.5px] text-[var(--qd-text-secondary)]">
                  计划区 {ps.zoneLow}–{ps.zoneHigh} · SL {ps.stopLossPrice} · TP1 {ps.tp1Price}
                </div>
                <p className="text-[10.5px] text-[var(--qd-text-muted)] leading-snug">{ps.note}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
