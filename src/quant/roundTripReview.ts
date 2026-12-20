import type { Candle } from './types.ts';

/**
 * 1A. Four orthogonal trade facts — NEVER conflated into a single label!
 */
export type IdeaOrigin = 'SYSTEM_SCENARIO' | 'PERSONAL_PLAN' | 'EXTERNAL_ADVICE' | 'UNKNOWN';
export type ExecutionMethod = 'SYSTEM_MANUAL_CONFIRM' | 'EXCHANGE_EXTERNAL_FILL' | 'PAPER_SIM' | 'UNKNOWN';
export type UserDecisionIntent =
  | 'FOLLOW_PLAN'
  | 'ACTIVE_PRICE_ADJUST'
  | 'EARLY_PROBE'
  | 'IMPULSE_CHASE'
  | 'INDEPENDENT_IDEA'
  | 'UNSPECIFIED';

export type ReviewPrimaryBucket =
  | 'FOLLOWED_PLAN'
  | 'ACTIVE_ADJUSTED'
  | 'INDEPENDENT_MANUAL'
  | 'UNKNOWN_ORIGIN'
  | 'MIXED';

export type ProtectionAuditStatus = 'VERIFIED' | 'PARTIAL' | 'UNVERIFIED' | 'FAILED' | 'NA';

export const IDEA_ORIGIN_LABELS: Record<IdeaOrigin, string> = {
  SYSTEM_SCENARIO: '系统场景',
  PERSONAL_PLAN: '个人计划',
  EXTERNAL_ADVICE: '外部建议',
  UNKNOWN: '未知来源',
};

export const EXECUTION_METHOD_LABELS: Record<ExecutionMethod, string> = {
  SYSTEM_MANUAL_CONFIRM: '本系统手动确认',
  EXCHANGE_EXTERNAL_FILL: '交易所外部成交',
  PAPER_SIM: '本地模拟',
  UNKNOWN: '未知通道',
};

export const USER_INTENT_LABELS: Record<UserDecisionIntent, string> = {
  FOLLOW_PLAN: '按计划执行',
  ACTIVE_PRICE_ADJUST: '主动改价',
  EARLY_PROBE: '提前试仓',
  IMPULSE_CHASE: '临时追价',
  INDEPENDENT_IDEA: '独立新想法',
  UNSPECIFIED: '未说明',
};

export const REVIEW_BUCKET_LABELS: Record<ReviewPrimaryBucket, string> = {
  FOLLOWED_PLAN: '遵循计划',
  ACTIVE_ADJUSTED: '主动调整',
  INDEPENDENT_MANUAL: '独立手动',
  UNKNOWN_ORIGIN: '来源不明',
  MIXED: '混合来源',
};

/** Snapshot A: Frozen pre-decision original plan (immutable once recorded) */
export interface PlanSnapshotA {
  frozenAtSec: number;
  scenarioLabel: string;
  zoneLow: number;
  zoneHigh: number;
  referenceEntryPrice: number;
  stopLossPrice: number;
  tp1Price: number;
  tp2Price?: number;
  plannedRr: number | null;
  version: number;
}

/** Snapshot B: User-confirmed order intent at submission time (immutable) */
export interface UserConfirmSnapshotB {
  confirmedAtSec: number;
  submittedPrice: number;
  orderType: 'MARKET' | 'LIMIT';
  quantity: number;
  stopLossPrice?: number | null;
  tp1Price?: number | null;
  priceAtDecision: number;
  explicitIntent?: UserDecisionIntent;
  independentIdeaOfPlanId?: string;
}

/** Snapshot C: Exchange execution & protection report (immutable per fill/report) */
export interface ExecutionReportSnapshotC {
  reportedAtSec: number;
  avgFillPrice: number;
  filledQuantity: number;
  feeUsd: number | null; // null if unknown; never fabricate 0 for missing fee
  protectionStatus: ProtectionAuditStatus;
  protectedQty?: number;
  exitPrice?: number;
  exitReason?: string;
}

export interface AppendOnlyRevision {
  revisionId: string;
  timestampSec: number;
  field: string;
  summary: string;
}

export interface PostHocAnnotation {
  annotationId: string;
  annotatedAtSec: number;
  isPostHocAnnotation: true;
  userIntent: UserDecisionIntent;
  note: string;
}

export interface FourFactLedgerRecord {
  recordId: string;
  planId: string | null;
  planVersion: number | null;
  orderId: string | null;
  tradeIds: string[];
  linkageStatus: 'LINKED' | 'UNLINKED';
  instrumentKey: string;
  direction: 'LONG' | 'SHORT';
  ideaOrigin: IdeaOrigin;
  executionMethod: ExecutionMethod;
  userIntent: UserDecisionIntent;
  userIntentUpdatedAtSec: number | null;
  reviewBucket: ReviewPrimaryBucket;
  filledOutsidePlanZone: boolean;
  activePriceRaiseDetected: boolean;
  executionSlippagePendingReview: boolean;
  userConfirmedChase: boolean;
  snapshotA: PlanSnapshotA | null;
  snapshotB: UserConfirmSnapshotB | null;
  snapshotC: ExecutionReportSnapshotC | null;
  revisions: AppendOnlyRevision[];
  postHocAnnotations: PostHocAnnotation[];
}

export interface RawPositionFillInput {
  tradeId: string;
  orderId: string;
  instrumentKey: string;
  side: 'BUY' | 'SELL';
  positionSide?: 'LONG' | 'SHORT' | 'BOTH';
  price: number;
  quantity: number;
  feeUsd: number | null; // null if exchange omitted fee
  feeAsset?: string;
  timestampSec: number;
  planId?: string | null;
  planVersion?: number | null;
  attribution?: FourFactLedgerRecord | null;
}

export interface RoundSegmentAttribution {
  segmentId: string;
  tradeIds: string[];
  orderIds: string[];
  quantity: number;
  avgPrice: number;
  reviewBucket: ReviewPrimaryBucket;
  ideaOrigin: IdeaOrigin;
  executionMethod: ExecutionMethod;
  userIntent: UserDecisionIntent;
  filledOutsidePlanZone: boolean;
  executionSlippagePendingReview: boolean;
  userConfirmedChase: boolean;
}

export interface PositionRoundRecord {
  roundId: string;
  instrumentKey: string;
  direction: 'LONG' | 'SHORT';
  status: 'OPEN' | 'CLOSED';
  openedAtSec: number;
  closedAtSec: number | null;
  maxQuantity: number;
  openQuantity: number;
  closedQuantity: number;
  avgEntryPrice: number;
  avgExitPrice: number | null;
  fillCount: number;
  orderIds: string[];
  tradeIds: string[];
  grossPnlUsd: number;
  totalFeeUsd: number | null; // null if any leg has missing fee
  hasMissingFee: boolean;
  netPnlUsd: number;
  planId: string | null;
  planVersion: number | null;
  linkageStatus: 'LINKED' | 'UNLINKED';
  ideaOrigin: IdeaOrigin;
  executionMethod: ExecutionMethod;
  userIntent: UserDecisionIntent;
  reviewBucket: ReviewPrimaryBucket;
  isMixedOrigin: boolean;
  segments: RoundSegmentAttribution[];
  filledOutsidePlanZone: boolean;
  activePriceRaiseDetected: boolean;
  executionSlippagePendingReview: boolean;
  userConfirmedChase: boolean;
  protectionStatus: ProtectionAuditStatus;
  snapshotA: PlanSnapshotA | null;
  snapshotB: UserConfirmSnapshotB | null;
  snapshotC: ExecutionReportSnapshotC | null;
  revisions: AppendOnlyRevision[];
  postHocAnnotations: PostHocAnnotation[];
}

export interface FrozenPlanSimulationRecord {
  simId: string;
  planId: string;
  planVersion: number;
  instrumentKey: string;
  scenarioLabel: string;
  direction: 'LONG' | 'SHORT';
  frozenAtSec: number;
  zoneLow: number;
  zoneHigh: number;
  stopLossPrice: number;
  tp1Price: number;
  status: 'TRIGGERED_WIN' | 'TRIGGERED_LOSS' | 'UNTRIGGERED' | 'INVALIDATED';
  displayStatusLabel: string;
  simulatedPnlUsd: number;
  simulatedR: number | null;
  countsAsMissedProfit: false;
  note: string;
}

export interface Batch1ReviewDataset {
  positionMode: 'ONE_WAY' | 'HEDGE';
  fills: RawPositionFillInput[];
  planSimulations: FrozenPlanSimulationRecord[];
  feeBasisNote: string;
  windowLabel: string;
}

export interface Batch1ReviewSummary {
  rounds: PositionRoundRecord[];
  planSimulations: FrozenPlanSimulationRecord[];
  realAccountSummary: {
    totalRounds: number;
    closedRounds: number;
    openRounds: number;
    totalGrossPnlUsd: number;
    totalNetPnlUsd: number;
    totalKnownFeesUsd: number;
    hasMissingFeeRounds: boolean;
    winRatePct: number | null;
    avgWinUsd: number | null;
    avgLossUsd: number | null;
    profitFactor: number | null;
    feeBasisNote: string;
    windowLabel: string;
  };
  planSimulationSummary: {
    totalFrozenSignals: number;
    triggeredCount: number;
    untriggeredCount: number;
    invalidatedCount: number;
    simulatedTotalPnlUsd: number;
    simulatedWinRatePct: number | null;
  };
  executionDeviationSummary: {
    matchedRoundsCount: number;
    matchedRatioPct: number;
    unknownOriginCount: number;
    activeAdjustedCount: number;
    slippagePendingReviewCount: number;
    userConfirmedChaseCount: number;
    outsidePlanZoneCount: number;
  };
}

function r4(v: number): number {
  return Number(v.toFixed(4));
}

function isPriceOutsideZone(price: number, zoneLow: number, zoneHigh: number): boolean {
  const lo = Math.min(zoneLow, zoneHigh);
  const hi = Math.max(zoneLow, zoneHigh);
  return price < lo - 1e-9 || price > hi + 1e-9;
}

/**
 * Creates a strictly separated 4-fact attribution record with immutable A / B / C snapshots (1A).
 */
export function createFourFactLedgerRecord(params: {
  recordId?: string;
  planId: string | null;
  planVersion?: number | null;
  orderId: string | null;
  tradeIds?: string[];
  instrumentKey: string;
  direction: 'LONG' | 'SHORT';
  ideaOrigin: IdeaOrigin;
  executionMethod: ExecutionMethod;
  userIntent: UserDecisionIntent;
  snapshotA: PlanSnapshotA | null;
  snapshotB: UserConfirmSnapshotB | null;
  snapshotC: ExecutionReportSnapshotC | null;
  revisions?: AppendOnlyRevision[];
  postHocAnnotations?: PostHocAnnotation[];
}): FourFactLedgerRecord {
  const linkageStatus: 'LINKED' | 'UNLINKED' =
    params.planId && params.orderId ? 'LINKED' : 'UNLINKED';

  const snapA = params.snapshotA ? { ...params.snapshotA } : null;
  const snapB = params.snapshotB ? { ...params.snapshotB } : null;
  const snapC = params.snapshotC ? { ...params.snapshotC } : null;

  const isLong = params.direction === 'LONG';

  // Check whether submitted price was outside Plan A zone (active price raise/adjust)
  let activePriceRaiseDetected = false;
  let submittedInsideZone = false;
  if (snapA && snapB) {
    const subOutside = isPriceOutsideZone(snapB.submittedPrice, snapA.zoneLow, snapA.zoneHigh);
    submittedInsideZone = !subOutside;
    const isAdverseMove = isLong
      ? snapB.submittedPrice > Math.max(snapA.zoneLow, snapA.zoneHigh) + 1e-9
      : snapB.submittedPrice < Math.min(snapA.zoneLow, snapA.zoneHigh) - 1e-9;
    activePriceRaiseDetected = subOutside && (isAdverseMove || snapB.orderType === 'LIMIT');
  }

  // Check whether actual fill price fell outside Plan A zone
  const filledOutsidePlanZone = Boolean(
    snapA && snapC && isPriceOutsideZone(snapC.avgFillPrice, snapA.zoneLow, snapA.zoneHigh)
  );

  // 1C#3: Submitted inside plan zone (typically MARKET), filled outside -> execution slippage pending review, NEVER chase!
  const executionSlippagePendingReview = Boolean(
    snapA && snapB && snapC && submittedInsideZone && filledOutsidePlanZone
  );

  const postHoc = params.postHocAnnotations ?? [];
  const latestPostHocIntent =
    postHoc.length > 0 ? postHoc[postHoc.length - 1].userIntent : null;
  const effectiveIntent = latestPostHocIntent ?? params.userIntent;

  // User-confirmed chase ONLY when user explicitly selected IMPULSE_CHASE (never inferred!)
  const userConfirmedChase = effectiveIntent === 'IMPULSE_CHASE';

  let reviewBucket: ReviewPrimaryBucket;
  if (params.ideaOrigin === 'UNKNOWN' || (linkageStatus === 'UNLINKED' && !snapA && params.ideaOrigin !== 'PERSONAL_PLAN')) {
    reviewBucket = 'UNKNOWN_ORIGIN';
  } else if (
    params.ideaOrigin === 'PERSONAL_PLAN' ||
    effectiveIntent === 'INDEPENDENT_IDEA'
  ) {
    reviewBucket = 'INDEPENDENT_MANUAL';
  } else if (
    activePriceRaiseDetected ||
    effectiveIntent === 'ACTIVE_PRICE_ADJUST' ||
    effectiveIntent === 'EARLY_PROBE' ||
    effectiveIntent === 'IMPULSE_CHASE'
  ) {
    reviewBucket = 'ACTIVE_ADJUSTED';
  } else if (snapA && linkageStatus === 'LINKED') {
    reviewBucket = 'FOLLOWED_PLAN';
  } else {
    reviewBucket = 'UNKNOWN_ORIGIN';
  }

  return {
    recordId: params.recordId ?? `FF-${params.orderId ?? 'UNL'}-${Date.now()}`,
    planId: params.planId,
    planVersion: params.planVersion ?? snapA?.version ?? null,
    orderId: params.orderId,
    tradeIds: params.tradeIds ? [...params.tradeIds] : [],
    linkageStatus,
    instrumentKey: params.instrumentKey,
    direction: params.direction,
    ideaOrigin: params.ideaOrigin,
    executionMethod: params.executionMethod,
    userIntent: params.userIntent,
    userIntentUpdatedAtSec: params.userIntent !== 'UNSPECIFIED' ? (snapB?.confirmedAtSec ?? null) : null,
    reviewBucket,
    filledOutsidePlanZone,
    activePriceRaiseDetected,
    executionSlippagePendingReview,
    userConfirmedChase,
    snapshotA: snapA,
    snapshotB: snapB,
    snapshotC: snapC,
    revisions: params.revisions ? [...params.revisions] : [],
    postHocAnnotations: [...postHoc],
  };
}

/**
 * Append-only post-hoc annotation (1A + 1C#4).
 * Marks `isPostHocAnnotation: true`, preserves original snapshots A/B/C and real PnL completely untouched.
 */
export function appendPostHocAnnotation(
  round: PositionRoundRecord,
  input: {
    userIntent: UserDecisionIntent;
    note: string;
    annotatedAtSec?: number;
  }
): PositionRoundRecord {
  const ts = input.annotatedAtSec ?? Math.floor(Date.now() / 1000);
  const annotation: PostHocAnnotation = {
    annotationId: `PHA-${round.roundId}-${round.postHocAnnotations.length + 1}-${ts}`,
    annotatedAtSec: ts,
    isPostHocAnnotation: true,
    userIntent: input.userIntent,
    note: input.note.trim() || `事后补录：${USER_INTENT_LABELS[input.userIntent]}`,
  };
  const revision: AppendOnlyRevision = {
    revisionId: `REV-${round.roundId}-${round.revisions.length + 1}`,
    timestampSec: ts,
    field: 'postHocAnnotations',
    summary: `事后补录原因：${USER_INTENT_LABELS[input.userIntent]}${input.note.trim() ? `（${input.note.trim()}）` : ''}`,
  };

  return {
    ...round,
    // Keep original A/B/C snapshots and PnL 100% immutable!
    userIntent: input.userIntent,
    userConfirmedChase: round.userConfirmedChase || input.userIntent === 'IMPULSE_CHASE',
    postHocAnnotations: [...round.postHocAnnotations, annotation],
    revisions: [...round.revisions, revision],
  };
}

/**
 * Idempotent Round-Trip Position Aggregator (Section 4).
 * - Deduplicates strictly by `tradeId` so replaying or receiving duplicate exchange reports NEVER double-counts fills or fees.
 * - `ONE_WAY`: zero -> non-zero -> zero forms 1 round; crossing zero splits cleanly into closing round + new opposite round.
 * - `HEDGE`: separates `LONG` and `SHORT` streams independently.
 * - Short cover (`BUY` closing `SHORT`) NEVER contaminates subsequent `LONG` cost basis!
 */
export function aggregatePositionRounds(params: {
  positionMode: 'ONE_WAY' | 'HEDGE';
  fills: RawPositionFillInput[];
}): PositionRoundRecord[] {
  // 1. Strictly dedupe by tradeId
  const uniqueMap = new Map<string, RawPositionFillInput>();
  for (const f of params.fills) {
    if (!f.tradeId || !Number.isFinite(f.price) || f.price <= 0 || !Number.isFinite(f.quantity) || f.quantity <= 0) {
      continue;
    }
    if (!uniqueMap.has(f.tradeId)) {
      uniqueMap.set(f.tradeId, f);
    }
  }

  const deduped = Array.from(uniqueMap.values()).sort(
    (a, b) => a.timestampSec - b.timestampSec || a.tradeId.localeCompare(b.tradeId)
  );

  // Group into independent streams: by instrumentKey (and positionSide in HEDGE mode)
  const streams = new Map<string, RawPositionFillInput[]>();
  for (const fill of deduped) {
    const streamKey =
      params.positionMode === 'HEDGE'
        ? `${fill.instrumentKey}::${fill.positionSide ?? (fill.side === 'BUY' ? 'LONG' : 'SHORT')}`
        : fill.instrumentKey;
    const list = streams.get(streamKey) ?? [];
    list.push(fill);
    streams.set(streamKey, list);
  }

  const allRounds: PositionRoundRecord[] = [];
  let roundCounter = 0;

  interface ActiveRoundBuilder {
    roundId: string;
    instrumentKey: string;
    direction: 'LONG' | 'SHORT';
    openedAtSec: number;
    openQty: number;
    maxQty: number;
    avgEntry: number;
    closedQty: number;
    exitNotional: number;
    grossPnl: number;
    knownFeeSum: number;
    hasMissingFee: boolean;
    fillCount: number;
    orderIds: Set<string>;
    tradeIds: string[];
    attributions: FourFactLedgerRecord[];
    segments: RoundSegmentAttribution[];
  }

  const finalizeBuilder = (b: ActiveRoundBuilder, closedAtSec: number | null): PositionRoundRecord => {
    const primaryAttr = b.attributions[0] ?? null;
    const distinctBuckets = new Set(b.segments.map((s) => s.reviewBucket));
    const isMixedOrigin = distinctBuckets.size > 1;
    const reviewBucket: ReviewPrimaryBucket = isMixedOrigin
      ? 'MIXED'
      : primaryAttr?.reviewBucket ?? 'UNKNOWN_ORIGIN';
    const totalFeeUsd = b.hasMissingFee ? null : r4(b.knownFeeSum);
    const netPnlUsd = r4(b.grossPnl - b.knownFeeSum);

    const anyOutside = b.attributions.some((a) => a.filledOutsidePlanZone);
    const anyRaise = b.attributions.some((a) => a.activePriceRaiseDetected);
    const anySlippage = b.attributions.some((a) => a.executionSlippagePendingReview);
    const anyChase = b.attributions.some((a) => a.userConfirmedChase);
    const protectionStatus: ProtectionAuditStatus =
      primaryAttr?.snapshotC?.protectionStatus ?? (closedAtSec ? 'NA' : 'UNVERIFIED');

    return {
      roundId: b.roundId,
      instrumentKey: b.instrumentKey,
      direction: b.direction,
      status: closedAtSec !== null ? 'CLOSED' : 'OPEN',
      openedAtSec: b.openedAtSec,
      closedAtSec,
      maxQuantity: r4(b.maxQty),
      openQuantity: r4(b.openQty),
      closedQuantity: r4(b.closedQty),
      avgEntryPrice: r4(b.avgEntry),
      avgExitPrice: b.closedQty > 1e-9 ? r4(b.exitNotional / b.closedQty) : null,
      fillCount: b.fillCount,
      orderIds: Array.from(b.orderIds),
      tradeIds: [...b.tradeIds],
      grossPnlUsd: r4(b.grossPnl),
      totalFeeUsd,
      hasMissingFee: b.hasMissingFee,
      netPnlUsd,
      planId: primaryAttr?.planId ?? null,
      planVersion: primaryAttr?.planVersion ?? null,
      linkageStatus: primaryAttr?.linkageStatus ?? 'UNLINKED',
      ideaOrigin: primaryAttr?.ideaOrigin ?? 'UNKNOWN',
      executionMethod: primaryAttr?.executionMethod ?? 'UNKNOWN',
      userIntent: primaryAttr?.userIntent ?? 'UNSPECIFIED',
      reviewBucket,
      isMixedOrigin,
      segments: b.segments,
      filledOutsidePlanZone: anyOutside,
      activePriceRaiseDetected: anyRaise,
      executionSlippagePendingReview: anySlippage,
      userConfirmedChase: anyChase,
      protectionStatus,
      snapshotA: primaryAttr?.snapshotA ?? null,
      snapshotB: primaryAttr?.snapshotB ?? null,
      snapshotC: primaryAttr?.snapshotC ?? null,
      revisions: primaryAttr ? [...primaryAttr.revisions] : [],
      postHocAnnotations: primaryAttr ? [...primaryAttr.postHocAnnotations] : [],
    };
  };

  for (const [, streamFills] of streams) {
    let active: ActiveRoundBuilder | null = null;

    const recordSegment = (
      builder: ActiveRoundBuilder,
      fill: RawPositionFillInput,
      qtyUsed: number
    ) => {
      const attr = fill.attribution ?? null;
      if (attr && !builder.attributions.some((a) => a.recordId === attr.recordId)) {
        builder.attributions.push(attr);
      }
      const bucket: ReviewPrimaryBucket = attr?.reviewBucket ?? 'UNKNOWN_ORIGIN';
      const existing = builder.segments.find(
        (s) => s.reviewBucket === bucket && s.ideaOrigin === (attr?.ideaOrigin ?? 'UNKNOWN')
      );
      if (existing) {
        const nextQty = existing.quantity + qtyUsed;
        existing.avgPrice = r4((existing.avgPrice * existing.quantity + fill.price * qtyUsed) / nextQty);
        existing.quantity = r4(nextQty);
        if (!existing.tradeIds.includes(fill.tradeId)) existing.tradeIds.push(fill.tradeId);
        if (fill.orderId && !existing.orderIds.includes(fill.orderId)) existing.orderIds.push(fill.orderId);
      } else {
        builder.segments.push({
          segmentId: `SEG-${builder.roundId}-${builder.segments.length + 1}`,
          tradeIds: [fill.tradeId],
          orderIds: fill.orderId ? [fill.orderId] : [],
          quantity: r4(qtyUsed),
          avgPrice: r4(fill.price),
          reviewBucket: bucket,
          ideaOrigin: attr?.ideaOrigin ?? 'UNKNOWN',
          executionMethod: attr?.executionMethod ?? 'UNKNOWN',
          userIntent: attr?.userIntent ?? 'UNSPECIFIED',
          filledOutsidePlanZone: Boolean(attr?.filledOutsidePlanZone),
          executionSlippagePendingReview: Boolean(attr?.executionSlippagePendingReview),
          userConfirmedChase: Boolean(attr?.userConfirmedChase),
        });
      }
    };

    const startNewRound = (
      fill: RawPositionFillInput,
      dir: 'LONG' | 'SHORT',
      qty: number,
      proratedFee: number | null
    ): ActiveRoundBuilder => {
      roundCounter += 1;
      const builder: ActiveRoundBuilder = {
        roundId: `RND-${String(roundCounter).padStart(3, '0')}`,
        instrumentKey: fill.instrumentKey,
        direction: dir,
        openedAtSec: fill.timestampSec,
        openQty: qty,
        maxQty: qty,
        avgEntry: fill.price,
        closedQty: 0,
        exitNotional: 0,
        grossPnl: 0,
        knownFeeSum: proratedFee ?? 0,
        hasMissingFee: proratedFee === null,
        fillCount: 1,
        orderIds: new Set(fill.orderId ? [fill.orderId] : []),
        tradeIds: [fill.tradeId],
        attributions: [],
        segments: [],
      };
      recordSegment(builder, fill, qty);
      return builder;
    };

    for (const fill of streamFills) {
      const fillDir: 'LONG' | 'SHORT' = fill.side === 'BUY' ? 'LONG' : 'SHORT';

      if (!active) {
        const startDir: 'LONG' | 'SHORT' =
          params.positionMode === 'HEDGE' && fill.positionSide && fill.positionSide !== 'BOTH'
            ? fill.positionSide
            : fillDir;
        active = startNewRound(fill, startDir, fill.quantity, fill.feeUsd);
        continue;
      }

      const isAdding =
        (active.direction === 'LONG' && fill.side === 'BUY') ||
        (active.direction === 'SHORT' && fill.side === 'SELL');

      if (isAdding) {
        const nextQty = active.openQty + fill.quantity;
        active.avgEntry = (active.avgEntry * active.openQty + fill.price * fill.quantity) / nextQty;
        active.openQty = nextQty;
        active.maxQty = Math.max(active.maxQty, nextQty);
        active.fillCount += 1;
        if (fill.orderId) active.orderIds.add(fill.orderId);
        active.tradeIds.push(fill.tradeId);
        if (fill.feeUsd === null) active.hasMissingFee = true;
        else active.knownFeeSum += fill.feeUsd;
        recordSegment(active, fill, fill.quantity);
      } else {
        // Closing or reducing (or crossing zero in ONE_WAY mode)
        const closeQty = Math.min(active.openQty, fill.quantity);
        const remainderQty = Math.max(0, fill.quantity - closeQty);
        const closeFeeShare =
          fill.feeUsd === null ? null : fill.feeUsd * (closeQty / fill.quantity);
        const remFeeShare =
          fill.feeUsd === null ? null : fill.feeUsd * (remainderQty / fill.quantity);

        const realized =
          active.direction === 'LONG'
            ? (fill.price - active.avgEntry) * closeQty
            : (active.avgEntry - fill.price) * closeQty;

        active.grossPnl += realized;
        active.closedQty += closeQty;
        active.exitNotional += fill.price * closeQty;
        active.openQty = Math.max(0, active.openQty - closeQty);
        active.fillCount += 1;
        if (fill.orderId) active.orderIds.add(fill.orderId);
        active.tradeIds.push(fill.tradeId);
        if (closeFeeShare === null) active.hasMissingFee = true;
        else active.knownFeeSum += closeFeeShare;

        if (active.openQty <= 1e-9) {
          allRounds.push(finalizeBuilder(active, fill.timestampSec));
          active = null;
          // Cross-zero in ONE_WAY mode starts a clean opposite round with ZERO cost contamination!
          if (remainderQty > 1e-9 && params.positionMode === 'ONE_WAY') {
            active = startNewRound(fill, fillDir, remainderQty, remFeeShare);
          }
        }
      }
    }

    if (active) {
      allRounds.push(finalizeBuilder(active, null));
    }
  }

  return allRounds.sort((a, b) => a.openedAtSec - b.openedAtSec || a.roundId.localeCompare(b.roundId));
}

/**
 * Section 4 Regression #3 & disappeared-order reconciliation:
 * - Never default-cancels a disappeared order without terminal exchange confirmation!
 * - Partial fill + cancel remainder preserves real filled position quantity (e.g. 6/10 -> 6, not 0).
 */
export function reconcileOrderDisappearanceAndPartialFill(params: {
  orderedQty: number;
  reportedFilledQty: number;
  exchangeStatus?: 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'EXPIRED' | 'REJECTED';
  isPresentInOpenOrders: boolean;
  actualPositionQty: number;
}): {
  orderState:
    | 'OPEN'
    | 'PARTIALLY_FILLED'
    | 'FILLED'
    | 'PARTIAL_FILLED_REMAINDER_CANCELLED'
    | 'CANCELLED_NO_FILL'
    | 'UNKNOWN_RECONCILING';
  effectivePositionQty: number;
  requiresManualQuery: boolean;
  note: string;
} {
  const filled = Math.max(0, params.reportedFilledQty);
  if (params.isPresentInOpenOrders) {
    return {
      orderState: filled > 1e-8 ? 'PARTIALLY_FILLED' : 'OPEN',
      effectivePositionQty: Math.max(filled, params.actualPositionQty),
      requiresManualQuery: false,
      note: '委托仍在交易所活跃挂单簿中。',
    };
  }

  if (params.exchangeStatus === 'FILLED') {
    return {
      orderState: 'FILLED',
      effectivePositionQty: Math.max(filled, params.actualPositionQty),
      requiresManualQuery: false,
      note: '交易所确认全部成交。',
    };
  }

  if (params.exchangeStatus === 'CANCELED' || params.exchangeStatus === 'EXPIRED') {
    const effectiveQty = filled > 1e-8 ? filled : params.actualPositionQty;
    if (effectiveQty > 1e-8) {
      return {
        orderState: 'PARTIAL_FILLED_REMAINDER_CANCELLED',
        effectivePositionQty: effectiveQty,
        requiresManualQuery: false,
        note: `已部分成交 ${effectiveQty} / ${params.orderedQty}，剩余 ${Math.max(0, params.orderedQty - effectiveQty)} 已撤单，按实际持仓 ${effectiveQty} 核对保护单。`,
      };
    }
    return {
      orderState: 'CANCELLED_NO_FILL',
      effectivePositionQty: 0,
      requiresManualQuery: false,
      note: '交易所明确确认零成交撤单。',
    };
  }

  // Disappeared from openOrders without explicit terminal status!
  return {
    orderState: 'UNKNOWN_RECONCILING',
    effectivePositionQty: Math.max(filled, params.actualPositionQty),
    requiresManualQuery: true,
    note: '订单已从当前挂单列表消失且无终态回报，标记为状态未知/待对账（禁止默认记作已撤单），请核查成交与持仓。',
  };
}

/**
 * Section 4 Regression #6: Protection failure / partial coverage blocks new risk and forbids background auto-resend.
 */
export function validateProtectionCoverageGate(params: {
  positionQty: number;
  verifiedStopLossQty: number;
  protectionRequestFailed?: boolean;
}): {
  status: ProtectionAuditStatus;
  coveragePct: number;
  unprotectedGapQty: number;
  blocksNewRisk: boolean;
  autoResendAllowed: false;
  warning: string | null;
} {
  const pos = Math.max(0, params.positionQty);
  const prot = Math.max(0, params.verifiedStopLossQty);
  if (pos <= 1e-9) {
    return {
      status: 'NA',
      coveragePct: 100,
      unprotectedGapQty: 0,
      blocksNewRisk: false,
      autoResendAllowed: false,
      warning: null,
    };
  }

  const gap = r4(Math.max(0, pos - prot));
  const coveragePct = Math.min(100, Math.round((prot / pos) * 100));

  if (params.protectionRequestFailed) {
    return {
      status: 'FAILED',
      coveragePct,
      unprotectedGapQty: gap,
      blocksNewRisk: true,
      autoResendAllowed: false,
      warning: `保护单提交失败：未受保护敞口 ${gap}（已保护 ${prot} / 持仓 ${pos}），已阻止新增风险，请手动处理（系统绝不后台自动重发）。`,
    };
  }

  if (gap > 1e-6) {
    return {
      status: prot > 1e-6 ? 'PARTIAL' : 'UNVERIFIED',
      coveragePct,
      unprotectedGapQty: gap,
      blocksNewRisk: true,
      autoResendAllowed: false,
      warning: `止损保护覆盖不足（${coveragePct}%，缺口 ${gap}），已阻止新增风险，请手动补齐保护或减仓。`,
    };
  }

  return {
    status: 'VERIFIED',
    coveragePct: 100,
    unprotectedGapQty: 0,
    blocksNewRisk: false,
    autoResendAllowed: false,
    warning: null,
  };
}

/**
 * Section 4 Regression #7: Reject stale plan binding if TP/SL geometry conflicts with new entry price.
 */
export function validatePlanToOrderBinding(params: {
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  planStopLoss?: number | null;
  planTakeProfit?: number | null;
}): {
  valid: boolean;
  bindingVerified: boolean;
  reason: string | null;
} {
  const { direction, entryPrice, planStopLoss, planTakeProfit } = params;
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    return { valid: false, bindingVerified: false, reason: '入场价无效，拒绝绑定旧计划。' };
  }
  const isLong = direction === 'LONG';
  if (planStopLoss !== undefined && planStopLoss !== null && Number.isFinite(planStopLoss)) {
    if ((isLong && planStopLoss >= entryPrice) || (!isLong && planStopLoss <= entryPrice)) {
      return {
        valid: false,
        bindingVerified: false,
        reason: `旧计划止损 (${planStopLoss}) 与新${isLong ? '多' : '空'}单入场价 (${entryPrice}) 方向冲突，已拒绝自动绑定并保留原历史。`,
      };
    }
  }
  if (planTakeProfit !== undefined && planTakeProfit !== null && Number.isFinite(planTakeProfit)) {
    if ((isLong && planTakeProfit <= entryPrice) || (!isLong && planTakeProfit >= entryPrice)) {
      return {
        valid: false,
        bindingVerified: false,
        reason: `旧计划目标 (${planTakeProfit}) 位于新${isLong ? '多' : '空'}单入场价 (${entryPrice}) 不利一侧，已拒绝绑定并标为待核验。`,
      };
    }
  }
  return { valid: true, bindingVerified: true, reason: null };
}

/**
 * Section 4 Regression #10:
 * - SL hit before TP never reports missed profit.
 * - Same-bar dual touch (both SL and TP inside one bar) marks `ORDER_UNKNOWN` ("顺序未知") with conservative bounds.
 */
export function evaluateExitSequence(params: {
  direction: 'LONG' | 'SHORT';
  stopLossPrice: number;
  tp1Price: number;
  bars: Candle[];
}): {
  outcome: 'STOP_LOSS_FIRST' | 'TAKE_PROFIT_FIRST' | 'ORDER_UNKNOWN' | 'STILL_OPEN';
  label: string;
  reportsMissedProfit: boolean;
  conservativeNote: string;
} {
  const isLong = params.direction === 'LONG';
  for (const bar of params.bars) {
    const hitSl = isLong ? bar.low <= params.stopLossPrice : bar.high >= params.stopLossPrice;
    const hitTp = isLong ? bar.high >= params.tp1Price : bar.low <= params.tp1Price;
    if (hitSl && hitTp) {
      return {
        outcome: 'ORDER_UNKNOWN',
        label: '同根 K 线先后触及 SL/TP · 顺序未知',
        reportsMissedProfit: false,
        conservativeNote: '同一根 K 线同时覆盖止损与目标价，缺乏更细周期逐笔数据时标记「顺序未知」，按最保守止损边界提示。',
      };
    }
    if (hitSl) {
      return {
        outcome: 'STOP_LOSS_FIRST',
        label: '先触发止损离场',
        reportsMissedProfit: false,
        conservativeNote: '止损在目标前已触发，后续反弹不计入「漏赚」。',
      };
    }
    if (hitTp) {
      return {
        outcome: 'TAKE_PROFIT_FIRST',
        label: '先到达第一目标',
        reportsMissedProfit: false,
        conservativeNote: '按计划先触及第一目标位。',
      };
    }
  }
  return {
    outcome: 'STILL_OPEN',
    label: '未触发止损或目标',
    reportsMissedProfit: false,
    conservativeNote: '观察窗口内尚未触发退出条件。',
  };
}

export function filterPositionRounds(
  rounds: PositionRoundRecord[],
  filter: {
    bucket: 'ALL' | ReviewPrimaryBucket;
    onlyUserConfirmedChase: boolean;
    onlyFilledOutsidePlanZone: boolean;
  }
): PositionRoundRecord[] {
  return rounds.filter((r) => {
    if (filter.bucket !== 'ALL' && r.reviewBucket !== filter.bucket) return false;
    if (filter.onlyUserConfirmedChase && !r.userConfirmedChase) return false;
    if (filter.onlyFilledOutsidePlanZone && !r.filledOutsidePlanZone) return false;
    return true;
  });
}

export function buildBatch1ReviewSummary(dataset: Batch1ReviewDataset): Batch1ReviewSummary {
  const rounds = aggregatePositionRounds({
    positionMode: dataset.positionMode,
    fills: dataset.fills,
  });

  const closedRounds = rounds.filter((r) => r.status === 'CLOSED');
  const openRounds = rounds.filter((r) => r.status === 'OPEN');

  const totalGrossPnlUsd = r4(rounds.reduce((s, r) => s + r.grossPnlUsd, 0));
  const totalNetPnlUsd = r4(rounds.reduce((s, r) => s + r.netPnlUsd, 0));
  const totalKnownFeesUsd = r4(
    rounds.reduce((s, r) => s + (r.totalFeeUsd ?? 0), 0)
  );
  const hasMissingFeeRounds = rounds.some((r) => r.hasMissingFee);

  const winners = closedRounds.filter((r) => r.netPnlUsd > 0);
  const losers = closedRounds.filter((r) => r.netPnlUsd < 0);
  const grossWinSum = winners.reduce((s, r) => s + r.netPnlUsd, 0);
  const grossLossAbs = Math.abs(losers.reduce((s, r) => s + r.netPnlUsd, 0));

  const winRatePct =
    closedRounds.length > 0 ? Math.round((winners.length / closedRounds.length) * 100) : null;
  const avgWinUsd = winners.length > 0 ? r4(grossWinSum / winners.length) : null;
  const avgLossUsd = losers.length > 0 ? r4(-grossLossAbs / losers.length) : null;
  const profitFactor =
    grossLossAbs > 1e-8 ? r4(grossWinSum / grossLossAbs) : winners.length > 0 ? 99 : null;

  const sims = dataset.planSimulations;
  const triggeredSims = sims.filter(
    (s) => s.status === 'TRIGGERED_WIN' || s.status === 'TRIGGERED_LOSS'
  );
  const simWins = sims.filter((s) => s.status === 'TRIGGERED_WIN');

  const matchedRounds = rounds.filter((r) => r.linkageStatus === 'LINKED' && r.snapshotA !== null);
  const matchedRatioPct =
    rounds.length > 0 ? Math.round((matchedRounds.length / rounds.length) * 100) : 0;

  return {
    rounds,
    planSimulations: sims,
    realAccountSummary: {
      totalRounds: rounds.length,
      closedRounds: closedRounds.length,
      openRounds: openRounds.length,
      totalGrossPnlUsd,
      totalNetPnlUsd,
      totalKnownFeesUsd,
      hasMissingFeeRounds,
      winRatePct,
      avgWinUsd,
      avgLossUsd,
      profitFactor,
      feeBasisNote: dataset.feeBasisNote,
      windowLabel: dataset.windowLabel,
    },
    planSimulationSummary: {
      totalFrozenSignals: sims.length,
      triggeredCount: triggeredSims.length,
      untriggeredCount: sims.filter((s) => s.status === 'UNTRIGGERED').length,
      invalidatedCount: sims.filter((s) => s.status === 'INVALIDATED').length,
      simulatedTotalPnlUsd: r4(triggeredSims.reduce((s, x) => s + x.simulatedPnlUsd, 0)),
      simulatedWinRatePct:
        triggeredSims.length > 0 ? Math.round((simWins.length / triggeredSims.length) * 100) : null,
    },
    executionDeviationSummary: {
      matchedRoundsCount: matchedRounds.length,
      matchedRatioPct,
      unknownOriginCount: rounds.filter((r) => r.reviewBucket === 'UNKNOWN_ORIGIN').length,
      activeAdjustedCount: rounds.filter((r) => r.reviewBucket === 'ACTIVE_ADJUSTED').length,
      slippagePendingReviewCount: rounds.filter((r) => r.executionSlippagePendingReview).length,
      userConfirmedChaseCount: rounds.filter((r) => r.userConfirmedChase).length,
      outsidePlanZoneCount: rounds.filter((r) => r.filledOutsidePlanZone).length,
    },
  };
}

/**
 * Versioned localStorage persistence for Batch 1 review records & post-hoc annotations.
 * Completely isolated from legacy storage keys so rollback is 1-click and zero-loss.
 */
export const QUANTDESK_BATCH1_REVIEW_KEY = 'quantdesk_decision_review_v1';

export interface StoredBatch1ReviewState {
  schemaVersion: 1;
  paperFills: RawPositionFillInput[];
  postHocByRoundId: Record<string, PostHocAnnotation[]>;
}

export function loadBatch1ReviewState(): StoredBatch1ReviewState {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { schemaVersion: 1, paperFills: [], postHocByRoundId: {} };
    }
    const raw = window.localStorage.getItem(QUANTDESK_BATCH1_REVIEW_KEY);
    if (!raw) return { schemaVersion: 1, paperFills: [], postHocByRoundId: {} };
    const parsed = JSON.parse(raw) as Partial<StoredBatch1ReviewState>;
    if (parsed.schemaVersion !== 1) {
      return { schemaVersion: 1, paperFills: [], postHocByRoundId: {} };
    }
    return {
      schemaVersion: 1,
      paperFills: Array.isArray(parsed.paperFills) ? parsed.paperFills : [],
      postHocByRoundId:
        parsed.postHocByRoundId && typeof parsed.postHocByRoundId === 'object'
          ? parsed.postHocByRoundId
          : {},
    };
  } catch {
    return { schemaVersion: 1, paperFills: [], postHocByRoundId: {} };
  }
}

export function saveBatch1ReviewState(state: StoredBatch1ReviewState): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(QUANTDESK_BATCH1_REVIEW_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors safely
  }
}

/**
 * Deterministic Synthetic Acceptance Dataset covering ALL 1C #1–#6 scenarios.
 */
const attr1Followed = createFourFactLedgerRecord({
  recordId: 'FF-DEMO-1',
  planId: 'SIM-PLAN-001',
  planVersion: 1,
  orderId: 'SIM-ORD-101',
  tradeIds: ['SIM-TRD-101A', 'SIM-TRD-101B'],
  instrumentKey: 'BINANCE:NVDA/USDT:PERP',
  direction: 'LONG',
  ideaOrigin: 'SYSTEM_SCENARIO',
  executionMethod: 'SYSTEM_MANUAL_CONFIRM',
  userIntent: 'FOLLOW_PLAN',
  snapshotA: {
    frozenAtSec: 1765980000,
    scenarioLabel: '日内 · 强势回调做多',
    zoneLow: 99,
    zoneHigh: 100,
    referenceEntryPrice: 100,
    stopLossPrice: 98,
    tp1Price: 106,
    plannedRr: 3,
    version: 1,
  },
  snapshotB: {
    confirmedAtSec: 1765980300,
    submittedPrice: 99.8,
    orderType: 'LIMIT',
    quantity: 10,
    stopLossPrice: 98,
    tp1Price: 106,
    priceAtDecision: 99.8,
    explicitIntent: 'FOLLOW_PLAN',
  },
  snapshotC: {
    reportedAtSec: 1765980360,
    avgFillPrice: 99.8,
    filledQuantity: 10,
    feeUsd: 1.0,
    protectionStatus: 'VERIFIED',
    protectedQty: 10,
    exitPrice: 106,
    exitReason: '到达原定第一目标 TP1',
  },
});

const attr2Raised102 = createFourFactLedgerRecord({
  recordId: 'FF-DEMO-2',
  planId: 'SIM-PLAN-002',
  planVersion: 1,
  orderId: 'SIM-ORD-102',
  tradeIds: ['SIM-TRD-102A'],
  instrumentKey: 'BINANCE:NVDA/USDT:PERP',
  direction: 'LONG',
  ideaOrigin: 'SYSTEM_SCENARIO',
  executionMethod: 'SYSTEM_MANUAL_CONFIRM',
  userIntent: 'UNSPECIFIED',
  snapshotA: {
    frozenAtSec: 1765990000,
    scenarioLabel: '日内 · 强势回调做多',
    zoneLow: 99,
    zoneHigh: 100,
    referenceEntryPrice: 100,
    stopLossPrice: 98,
    tp1Price: 106,
    plannedRr: 3,
    version: 1,
  },
  snapshotB: {
    confirmedAtSec: 1765990400,
    submittedPrice: 102,
    orderType: 'LIMIT',
    quantity: 10,
    stopLossPrice: 98,
    tp1Price: 106,
    priceAtDecision: 102,
  },
  snapshotC: {
    reportedAtSec: 1765990420,
    avgFillPrice: 102,
    filledQuantity: 10,
    feeUsd: 1.02,
    protectionStatus: 'VERIFIED',
    protectedQty: 10,
    exitPrice: 104,
    exitReason: '主动减仓离场',
  },
  revisions: [
    {
      revisionId: 'REV-102-1',
      timestampSec: 1765990400,
      field: 'submittedPrice',
      summary: '入场价由原区间 99–100 主动提高至 102（3R→1R，原计划未改动；主观原因未说明）',
    },
  ],
});

const attr3SlippagePending = createFourFactLedgerRecord({
  recordId: 'FF-DEMO-3',
  planId: 'SIM-PLAN-003',
  planVersion: 1,
  orderId: 'SIM-ORD-103',
  tradeIds: ['SIM-TRD-103A'],
  instrumentKey: 'BINANCE:BTC/USDT:PERP',
  direction: 'LONG',
  ideaOrigin: 'SYSTEM_SCENARIO',
  executionMethod: 'SYSTEM_MANUAL_CONFIRM',
  userIntent: 'FOLLOW_PLAN',
  snapshotA: {
    frozenAtSec: 1766000000,
    scenarioLabel: '日内 · 强势回调做多',
    zoneLow: 99,
    zoneHigh: 100,
    referenceEntryPrice: 100,
    stopLossPrice: 98,
    tp1Price: 106,
    plannedRr: 3,
    version: 1,
  },
  snapshotB: {
    confirmedAtSec: 1766000200,
    submittedPrice: 99.9,
    orderType: 'MARKET',
    quantity: 10,
    stopLossPrice: 98,
    tp1Price: 106,
    priceAtDecision: 99.9,
    explicitIntent: 'FOLLOW_PLAN',
  },
  snapshotC: {
    reportedAtSec: 1766000203,
    avgFillPrice: 101.4,
    filledQuantity: 10,
    feeUsd: 1.01,
    protectionStatus: 'VERIFIED',
    protectedQty: 10,
    exitPrice: 103.4,
    exitReason: '市价提交在计划区内，回报滑点超出区间（执行价差待核）',
  },
});

const attr4UnknownExchange = createFourFactLedgerRecord({
  recordId: 'FF-DEMO-4',
  planId: null,
  planVersion: null,
  orderId: 'EX-IMPORT-9981',
  tradeIds: ['EX-TRD-9981'],
  instrumentKey: 'BINANCE:ETH/USDT:PERP',
  direction: 'LONG',
  ideaOrigin: 'UNKNOWN',
  executionMethod: 'EXCHANGE_EXTERNAL_FILL',
  userIntent: 'UNSPECIFIED',
  snapshotA: null,
  snapshotB: null,
  snapshotC: {
    reportedAtSec: 1766010000,
    avgFillPrice: 105,
    filledQuantity: 10,
    feeUsd: 1.05,
    protectionStatus: 'UNVERIFIED',
    exitPrice: 101.5,
    exitReason: '交易所导入外部成交（无系统计划快照）',
  },
});

const attr5IndependentManual = createFourFactLedgerRecord({
  recordId: 'FF-DEMO-5',
  planId: null,
  planVersion: null,
  orderId: 'SIM-ORD-105',
  tradeIds: ['SIM-TRD-105A'],
  instrumentKey: 'BINANCE:SOL/USDT:PERP',
  direction: 'LONG',
  ideaOrigin: 'PERSONAL_PLAN',
  executionMethod: 'SYSTEM_MANUAL_CONFIRM',
  userIntent: 'INDEPENDENT_IDEA',
  snapshotA: null,
  snapshotB: {
    confirmedAtSec: 1766012000,
    submittedPrice: 100,
    orderType: 'LIMIT',
    quantity: 10,
    stopLossPrice: 98.5,
    tp1Price: 104,
    priceAtDecision: 100,
    explicitIntent: 'INDEPENDENT_IDEA',
    independentIdeaOfPlanId: 'SIM-PLAN-UNTRIGGERED-005',
  },
  snapshotC: {
    reportedAtSec: 1766012060,
    avgFillPrice: 100,
    filledQuantity: 10,
    feeUsd: 0.9,
    protectionStatus: 'VERIFIED',
    protectedQty: 10,
    exitPrice: 103.2,
    exitReason: '独立手动想法止盈平仓',
  },
});

export const BATCH1_SYNTHETIC_REVIEW_DATASET: Batch1ReviewDataset = {
  positionMode: 'ONE_WAY',
  windowLabel: '合成验收样本（近 24h · 零实盘操作）',
  feeBasisNote: '已同时列示毛盈亏与扣已知手续费净盈亏；未报告手续费的单笔单列缺失标记，绝不补 0。',
  fills: [
    // 1C#1: System plan + manual click -> FOLLOWED_PLAN (+$62 gross, -$1 fee = +$61 net)
    {
      tradeId: 'SIM-TRD-101A',
      orderId: 'SIM-ORD-101',
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      side: 'BUY',
      price: 99.8,
      quantity: 10,
      feeUsd: 0.5,
      timestampSec: 1765980360,
      planId: 'SIM-PLAN-001',
      planVersion: 1,
      attribution: attr1Followed,
    },
    {
      tradeId: 'SIM-TRD-101B',
      orderId: 'SIM-ORD-101-EXIT',
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      side: 'SELL',
      price: 106,
      quantity: 10,
      feeUsd: 0.5,
      timestampSec: 1765984000,
      planId: 'SIM-PLAN-001',
      planVersion: 1,
      attribution: attr1Followed,
    },
    // 1C#2: Plan 99-100 manually raised to 102, no reason selected -> ACTIVE_ADJUSTED
    {
      tradeId: 'SIM-TRD-102A',
      orderId: 'SIM-ORD-102',
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      side: 'BUY',
      price: 102,
      quantity: 10,
      feeUsd: 0.51,
      timestampSec: 1765990420,
      planId: 'SIM-PLAN-002',
      planVersion: 1,
      attribution: attr2Raised102,
    },
    {
      tradeId: 'SIM-TRD-102B',
      orderId: 'SIM-ORD-102-EXIT',
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      side: 'SELL',
      price: 104,
      quantity: 10,
      feeUsd: 0.51,
      timestampSec: 1765993000,
      planId: 'SIM-PLAN-002',
      planVersion: 1,
      attribution: attr2Raised102,
    },
    // 1C#3: Inside-zone market submit (99.9), outside-zone fill (101.4) -> 执行价差待核, NOT chase
    {
      tradeId: 'SIM-TRD-103A',
      orderId: 'SIM-ORD-103',
      instrumentKey: 'BINANCE:BTC/USDT:PERP',
      side: 'BUY',
      price: 101.4,
      quantity: 10,
      feeUsd: 0.51,
      timestampSec: 1766000203,
      planId: 'SIM-PLAN-003',
      planVersion: 1,
      attribution: attr3SlippagePending,
    },
    {
      tradeId: 'SIM-TRD-103B',
      orderId: 'SIM-ORD-103-EXIT',
      instrumentKey: 'BINANCE:BTC/USDT:PERP',
      side: 'SELL',
      price: 103.4,
      quantity: 10,
      feeUsd: 0.5,
      timestampSec: 1766002200,
      planId: 'SIM-PLAN-003',
      planVersion: 1,
      attribution: attr3SlippagePending,
    },
    // 1C#4: Unplanned exchange import with loss (-$35 gross, -$1.05 fee = -$36.05 net) -> UNKNOWN_ORIGIN
    {
      tradeId: 'EX-TRD-9981',
      orderId: 'EX-IMPORT-9981',
      instrumentKey: 'BINANCE:ETH/USDT:PERP',
      side: 'BUY',
      price: 105,
      quantity: 10,
      feeUsd: 0.55,
      timestampSec: 1766010000,
      planId: null,
      attribution: attr4UnknownExchange,
    },
    {
      tradeId: 'EX-TRD-9982',
      orderId: 'EX-IMPORT-9982',
      instrumentKey: 'BINANCE:ETH/USDT:PERP',
      side: 'SELL',
      price: 101.5,
      quantity: 10,
      feeUsd: 0.5,
      timestampSec: 1766011200,
      planId: null,
      attribution: attr4UnknownExchange,
    },
    // 1C#5: Independent manual idea (+$32 gross, -$0.9 fee = +$31.1 net) while original plan never triggered
    {
      tradeId: 'SIM-TRD-105A',
      orderId: 'SIM-ORD-105',
      instrumentKey: 'BINANCE:SOL/USDT:PERP',
      side: 'BUY',
      price: 100,
      quantity: 10,
      feeUsd: 0.45,
      timestampSec: 1766012060,
      planId: null,
      attribution: attr5IndependentManual,
    },
    {
      tradeId: 'SIM-TRD-105B',
      orderId: 'SIM-ORD-105-EXIT',
      instrumentKey: 'BINANCE:SOL/USDT:PERP',
      side: 'SELL',
      price: 103.2,
      quantity: 10,
      feeUsd: 0.45,
      timestampSec: 1766013900,
      planId: null,
      attribution: attr5IndependentManual,
    },
  ],
  planSimulations: [
    {
      simId: 'PSIM-1',
      planId: 'SIM-PLAN-001',
      planVersion: 1,
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      scenarioLabel: '日内 · 强势回调做多',
      direction: 'LONG',
      frozenAtSec: 1765980000,
      zoneLow: 99,
      zoneHigh: 100,
      stopLossPrice: 98,
      tp1Price: 106,
      status: 'TRIGGERED_WIN',
      displayStatusLabel: '已触发 · 到达 TP1',
      simulatedPnlUsd: 60,
      simulatedR: 3,
      countsAsMissedProfit: false,
      note: '事前冻结信号触发并到达原定 TP1 (106)。',
    },
    {
      simId: 'PSIM-2',
      planId: 'SIM-PLAN-UNTRIGGERED-005',
      planVersion: 1,
      instrumentKey: 'BINANCE:SOL/USDT:PERP',
      scenarioLabel: '日内 · 强势回调做多',
      direction: 'LONG',
      frozenAtSec: 1766011500,
      zoneLow: 95,
      zoneHigh: 96,
      stopLossPrice: 94,
      tp1Price: 102,
      status: 'UNTRIGGERED',
      displayStatusLabel: '未交易',
      simulatedPnlUsd: 0,
      simulatedR: null,
      countsAsMissedProfit: false,
      note: '1C#5：价格未回踩至 95–96 计划区，模拟路径记录为「未交易」，绝不把未成交的理论涨幅算成「漏赚」；真实独立手动盈亏在实盘账本中独立列出。',
    },
    {
      simId: 'PSIM-3',
      planId: 'SIM-PLAN-SUPPORT-100',
      planVersion: 2,
      instrumentKey: 'BINANCE:NVDA/USDT:PERP',
      scenarioLabel: '日内 · 强势回调做多',
      direction: 'LONG',
      frozenAtSec: 1766013500,
      zoneLow: 99.8,
      zoneHigh: 100.4,
      stopLossPrice: 98.5,
      tp1Price: 104.5,
      status: 'INVALIDATED',
      displayStatusLabel: '已失效 · 未触发',
      simulatedPnlUsd: 0,
      simulatedR: null,
      countsAsMissedProfit: false,
      note: '5m 收盘 99.70 失守 100 支撑后自动作废，未产生开仓成交。',
    },
  ],
};
