import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BATCH1_SYNTHETIC_REVIEW_DATASET,
  aggregatePositionRounds,
  appendPostHocAnnotation,
  buildBatch1ReviewSummary,
  createFourFactLedgerRecord,
  evaluateExitSequence,
  filterPositionRounds,
  reconcileOrderDisappearanceAndPartialFill,
  validatePlanToOrderBinding,
  validateProtectionCoverageGate,
} from './roundTripReview';

test('1C#1: System plan executed via manual click is classified as FOLLOWED_PLAN (遵循计划)', () => {
  const rec = createFourFactLedgerRecord({
    planId: 'PLAN-001',
    planVersion: 1,
    orderId: 'ORD-001',
    instrumentKey: 'NVDA/USDT:PERP',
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
      confirmedAtSec: 1766000120,
      submittedPrice: 99.8,
      orderType: 'LIMIT',
      quantity: 10,
      stopLossPrice: 98,
      tp1Price: 106,
      priceAtDecision: 99.8,
    },
    snapshotC: {
      reportedAtSec: 1766000180,
      avgFillPrice: 99.8,
      filledQuantity: 10,
      feeUsd: 0.5,
      protectionStatus: 'VERIFIED',
      protectedQty: 10,
    },
  });

  assert.equal(rec.reviewBucket, 'FOLLOWED_PLAN');
  assert.equal(rec.filledOutsidePlanZone, false);
  assert.equal(rec.userConfirmedChase, false);
  assert.equal(rec.executionSlippagePendingReview, false);
});

test('1C#2: Plan 99-100 raised manually to 102 without subjective reason -> ACTIVE_ADJUSTED with UNSPECIFIED intent, Plan A immutable', () => {
  const rec = createFourFactLedgerRecord({
    planId: 'PLAN-002',
    planVersion: 1,
    orderId: 'ORD-002',
    instrumentKey: 'NVDA/USDT:PERP',
    direction: 'LONG',
    ideaOrigin: 'SYSTEM_SCENARIO',
    executionMethod: 'SYSTEM_MANUAL_CONFIRM',
    userIntent: 'UNSPECIFIED',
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
      confirmedAtSec: 1766000300,
      submittedPrice: 102,
      orderType: 'LIMIT',
      quantity: 10,
      stopLossPrice: 98,
      tp1Price: 106,
      priceAtDecision: 102,
    },
    snapshotC: {
      reportedAtSec: 1766000310,
      avgFillPrice: 102,
      filledQuantity: 10,
      feeUsd: 0.51,
      protectionStatus: 'VERIFIED',
      protectedQty: 10,
    },
  });

  assert.equal(rec.reviewBucket, 'ACTIVE_ADJUSTED');
  assert.equal(rec.userIntent, 'UNSPECIFIED');
  assert.equal(rec.userConfirmedChase, false); // MUST NOT fabricate subjective chase tag!
  assert.equal(rec.filledOutsidePlanZone, true);
  assert.equal(rec.activePriceRaiseDetected, true);
  assert.equal(rec.snapshotA?.zoneLow, 99);
  assert.equal(rec.snapshotA?.zoneHigh, 100);
});

test('1C#3: Market order submitted inside plan zone but filled outside -> 执行价差待核, NEVER auto-labeled chase', () => {
  const rec = createFourFactLedgerRecord({
    planId: 'PLAN-003',
    planVersion: 1,
    orderId: 'ORD-003',
    instrumentKey: 'NVDA/USDT:PERP',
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
      confirmedAtSec: 1766000400,
      submittedPrice: 99.9,
      orderType: 'MARKET',
      quantity: 10,
      stopLossPrice: 98,
      tp1Price: 106,
      priceAtDecision: 99.9,
    },
    snapshotC: {
      reportedAtSec: 1766000402,
      avgFillPrice: 101.4, // slipped outside 99-100 after submission
      filledQuantity: 10,
      feeUsd: 0.52,
      protectionStatus: 'VERIFIED',
      protectedQty: 10,
    },
  });

  assert.equal(rec.executionSlippagePendingReview, true);
  assert.equal(rec.filledOutsidePlanZone, true);
  assert.equal(rec.userConfirmedChase, false);
  assert.equal(rec.activePriceRaiseDetected, false);
});

test('1C#4: Unplanned exchange loss stays UNKNOWN_ORIGIN, post-hoc annotation adds 事后补录 without mutating original snapshot or PnL', () => {
  const dataset = BATCH1_SYNTHETIC_REVIEW_DATASET;
  const beforeSummary = buildBatch1ReviewSummary(dataset);
  const unknownRound = beforeSummary.rounds.find((r) => r.reviewBucket === 'UNKNOWN_ORIGIN');
  assert.ok(unknownRound, 'expected an UNKNOWN_ORIGIN round in synthetic dataset');
  assert.ok(unknownRound.netPnlUsd < 0, 'unplanned exchange import is a losing trade');
  assert.equal(unknownRound.linkageStatus, 'UNLINKED');

  // Annotate post-hoc
  const annotated = appendPostHocAnnotation(unknownRound, {
    userIntent: 'IMPULSE_CHASE',
    note: '当时在交易所 App 看到急拉直接追入',
    annotatedAtSec: 1766090000,
  });

  assert.equal(annotated.postHocAnnotations.length, 1);
  assert.equal(annotated.postHocAnnotations[0].isPostHocAnnotation, true);
  assert.equal(annotated.userConfirmedChase, true);
  // Original trade fill & real PnL MUST NOT change!
  assert.equal(annotated.netPnlUsd, unknownRound.netPnlUsd);
  assert.equal(annotated.grossPnlUsd, unknownRound.grossPnlUsd);
  assert.equal(annotated.snapshotA, null);

  // Filter verification
  const chaseRounds = filterPositionRounds([annotated], {
    bucket: 'ALL',
    onlyUserConfirmedChase: true,
    onlyFilledOutsidePlanZone: false,
  });
  assert.equal(chaseRounds.length, 1);
});

test('1C#5: Untriggered plan shows 未交易 in simulation and is NEVER counted as 漏赚 or real PnL', () => {
  const summary = buildBatch1ReviewSummary(BATCH1_SYNTHETIC_REVIEW_DATASET);
  const untriggered = summary.planSimulations.find((p) => p.status === 'UNTRIGGERED');
  assert.ok(untriggered, 'expected untriggered plan simulation in synthetic dataset');
  assert.equal(untriggered.displayStatusLabel, '未交易');
  assert.equal(untriggered.countsAsMissedProfit, false);
  assert.equal(untriggered.simulatedPnlUsd, 0);

  // Real account PnL includes ALL real fills (including unknown & manual)
  const expectedRealNet = Number(
    summary.rounds.reduce((acc, r) => acc + r.netPnlUsd, 0).toFixed(4)
  );
  assert.equal(summary.realAccountSummary.totalNetPnlUsd, expectedRealNet);
});

test('Section 4 Regression #4: Short 10@105 cover 10@103 then Long 2@110 -> Round 1 +20 gross, Round 2 cost 110', () => {
  const rounds = aggregatePositionRounds({
    positionMode: 'ONE_WAY',
    fills: [
      {
        tradeId: 'T1',
        orderId: 'O1',
        instrumentKey: 'NVDA/USDT:PERP',
        side: 'SELL',
        price: 105,
        quantity: 10,
        feeUsd: 0.5,
        timestampSec: 1000,
      },
      {
        tradeId: 'T2',
        orderId: 'O2',
        instrumentKey: 'NVDA/USDT:PERP',
        side: 'BUY',
        price: 103,
        quantity: 10,
        feeUsd: 0.5,
        timestampSec: 2000,
      },
      {
        tradeId: 'T3',
        orderId: 'O3',
        instrumentKey: 'NVDA/USDT:PERP',
        side: 'BUY',
        price: 110,
        quantity: 2,
        feeUsd: 0.1,
        timestampSec: 3000,
      },
    ],
  });

  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].direction, 'SHORT');
  assert.equal(rounds[0].status, 'CLOSED');
  assert.equal(rounds[0].grossPnlUsd, 20);
  assert.equal(rounds[0].netPnlUsd, 19);

  assert.equal(rounds[1].direction, 'LONG');
  assert.equal(rounds[1].status, 'OPEN');
  assert.equal(rounds[1].avgEntryPrice, 110);
  assert.equal(rounds[1].openQuantity, 2);
});

test('Section 4 Regression #5: 30 fills + 2 partial trims + duplicate fill reports -> 1 round, fee charged once, idempotent', () => {
  const fills: Array<{
    tradeId: string;
    orderId: string;
    instrumentKey: string;
    side: 'BUY' | 'SELL';
    price: number;
    quantity: number;
    feeUsd: number;
    timestampSec: number;
  }> = [];

  for (let i = 0; i < 28; i++) {
    fills.push({
      tradeId: `OPEN-${i}`,
      orderId: 'ORD-ENTRY',
      instrumentKey: 'BTC/USDT:PERP',
      side: 'BUY',
      price: 100,
      quantity: 1,
      feeUsd: 0.05,
      timestampSec: 1000 + i,
    });
  }
  // 2 partial trims closing all 28
  fills.push({
    tradeId: 'TRIM-1',
    orderId: 'ORD-TRIM-1',
    instrumentKey: 'BTC/USDT:PERP',
    side: 'SELL',
    price: 105,
    quantity: 14,
    feeUsd: 0.7,
    timestampSec: 2000,
  });
  fills.push({
    tradeId: 'TRIM-2',
    orderId: 'ORD-TRIM-2',
    instrumentKey: 'BTC/USDT:PERP',
    side: 'SELL',
    price: 110,
    quantity: 14,
    feeUsd: 0.7,
    timestampSec: 2100,
  });

  // Duplicate reports of existing fills!
  const duplicated = [...fills, fills[0], fills[10], fills[28], fills[29]];

  const run1 = aggregatePositionRounds({ positionMode: 'ONE_WAY', fills: duplicated });
  const run2 = aggregatePositionRounds({ positionMode: 'ONE_WAY', fills: duplicated });

  assert.equal(run1.length, 1);
  assert.equal(run1[0].fillCount, 30);
  assert.equal(run1[0].totalFeeUsd, Number((28 * 0.05 + 1.4).toFixed(4)));
  assert.equal(run1[0].grossPnlUsd, 14 * 5 + 14 * 10); // 210
  assert.deepEqual(run1, run2);
});

test('Section 4 Regression #3, #6, #7, #10: Partial fill 6/10+cancel 4, disappeared order=UNKNOWN, failed protection blocks risk, stale TP rejected, same-bar dual-touch=顺序未知', () => {
  // #3: 10 ordered, 6 filled, 4 cancelled -> position 6, not 0
  const partialCancel = reconcileOrderDisappearanceAndPartialFill({
    orderedQty: 10,
    reportedFilledQty: 6,
    exchangeStatus: 'CANCELED',
    isPresentInOpenOrders: false,
    actualPositionQty: 6,
  });
  assert.equal(partialCancel.effectivePositionQty, 6);
  assert.equal(partialCancel.orderState, 'PARTIAL_FILLED_REMAINDER_CANCELLED');

  // Disappeared order without terminal confirmation -> UNKNOWN/RECONCILING (never silently CANCELLED)
  const disappeared = reconcileOrderDisappearanceAndPartialFill({
    orderedQty: 10,
    reportedFilledQty: 0,
    exchangeStatus: undefined,
    isPresentInOpenOrders: false,
    actualPositionQty: 0,
  });
  assert.equal(disappeared.orderState, 'UNKNOWN_RECONCILING');

  // #6: Partial/failed protection blocks new risk and never auto-resends
  const protGate = validateProtectionCoverageGate({
    positionQty: 10,
    verifiedStopLossQty: 4,
    protectionRequestFailed: true,
  });
  assert.equal(protGate.status, 'FAILED');
  assert.equal(protGate.unprotectedGapQty, 6);
  assert.equal(protGate.blocksNewRisk, true);
  assert.equal(protGate.autoResendAllowed, false);

  // #7: Stale plan TP (105) below new long entry (110) rejected
  const staleBind = validatePlanToOrderBinding({
    direction: 'LONG',
    entryPrice: 110,
    planStopLoss: 98,
    planTakeProfit: 105,
  });
  assert.equal(staleBind.valid, false);
  assert.equal(staleBind.bindingVerified, false);

  // #10: SL before TP -> no missed profit; same-bar dual-touch -> 顺序未知
  const slFirst = evaluateExitSequence({
    direction: 'LONG',
    stopLossPrice: 98,
    tp1Price: 106,
    bars: [
      { time: 100, open: 100, high: 101, low: 97.5, close: 98.2, volume: 100 },
      { time: 200, open: 98.2, high: 108, low: 98, close: 107, volume: 100 },
    ],
  });
  assert.equal(slFirst.outcome, 'STOP_LOSS_FIRST');
  assert.equal(slFirst.reportsMissedProfit, false);

  const dualTouch = evaluateExitSequence({
    direction: 'LONG',
    stopLossPrice: 98,
    tp1Price: 106,
    bars: [{ time: 100, open: 100, high: 107, low: 97, close: 102, volume: 100 }],
  });
  assert.equal(dualTouch.outcome, 'ORDER_UNKNOWN');
  assert.ok(dualTouch.label.includes('顺序未知'));
});
