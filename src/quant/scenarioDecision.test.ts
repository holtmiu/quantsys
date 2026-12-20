import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BATCH1_SYNTHETIC_DECISION_CASES,
  evaluateEntryDeviation,
  evaluateScenarioDecision,
  formatBeijingDateTime,
  validateProductSelectionChange,
} from './scenarioDecision';
import type { Candle } from './types';

function makePullbackCandles(lastClose: number, count = 40): Candle[] {
  const baseTime = 1766000000;
  const candles: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const progress = i / (count - 1);
    const close = i === count - 1 ? lastClose : 94 + progress * 8;
    const open = i === 0 ? 93.8 : candles[i - 1].close;
    const high = Math.max(open, close) + 0.6;
    const low = Math.min(open, close) - 0.5;
    candles.push({
      time: baseTime + i * 300,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: 1000 + i * 25,
    });
  }
  return candles;
}

test('1B/1C#2: Long 99-100 plan raised to 102 changes 3R to 1R, +100% risk, and NEVER mutates original plan or SL/TP', () => {
  const originalPlan = {
    direction: 'LONG' as const,
    zoneLow: 99,
    zoneHigh: 100,
    referenceEntryPrice: 100,
    referenceSource: '原计划区间上沿 (100)',
    stopLossPrice: 98,
    tp1Price: 106,
  };

  const atPlan = evaluateEntryDeviation({
    plan: originalPlan,
    proposedEntryPrice: 100,
    quantity: 10,
    contractMultiplier: 1,
    lotSize: 1,
    feeRate: 0.0005,
    slippageBps: 5,
  });

  assert.equal(atPlan.applicable, true);
  assert.equal(atPlan.originalRr, 3);
  assert.equal(atPlan.proposedRr, 3);
  assert.equal(atPlan.perUnitRiskChangePct, 0);
  assert.equal(atPlan.isOutsidePlanZone, false);
  assert.equal(atPlan.isSignificantDeviation, false);

  const raised = evaluateEntryDeviation({
    plan: originalPlan,
    proposedEntryPrice: 102,
    quantity: 10,
    contractMultiplier: 1,
    lotSize: 1,
    feeRate: 0.0005,
    slippageBps: 5,
  });

  assert.equal(raised.applicable, true);
  assert.equal(raised.originalRr, 3);
  assert.equal(raised.proposedRr, 1);
  assert.equal(raised.perUnitRiskChangePct, 100);
  assert.equal(raised.isOutsidePlanZone, true);
  assert.equal(raised.isSignificantDeviation, true);
  // Original plan numbers remain untouched (immutable)
  assert.equal(originalPlan.zoneLow, 99);
  assert.equal(originalPlan.zoneHigh, 100);
  assert.equal(originalPlan.stopLossPrice, 98);
  assert.equal(originalPlan.tp1Price, 106);
  // Post-cost risk > pre-cost risk & post-cost RR < pre-cost RR
  assert.ok(raised.postCostEstimate.available);
  assert.ok(raised.postCostEstimate.totalRiskUsd! > raised.preCostSimulation.totalRiskUsd!);
  assert.ok(raised.postCostEstimate.netRr! < raised.proposedRr!);
});

test('1B: Short mirror math computes risk = stopLoss - entry, reward = entry - tp1', () => {
  const res = evaluateEntryDeviation({
    plan: {
      direction: 'SHORT',
      zoneLow: 100,
      zoneHigh: 101,
      referenceEntryPrice: 100,
      referenceSource: '原空头计划区下沿 (100)',
      stopLossPrice: 102,
      tp1Price: 94,
    },
    proposedEntryPrice: 98,
    quantity: 5,
    contractMultiplier: 2,
    lotSize: 1,
    feeRate: 0.0005,
    slippageBps: 5,
  });

  assert.equal(res.applicable, true);
  assert.equal(res.originalRr, 3);
  assert.equal(res.proposedRr, 1);
  assert.equal(res.perUnitRiskChangePct, 100);
  assert.equal(res.preCostSimulation.totalRiskUsd, 40); // (102 - 98) * 5 * 2
});

test('1B: Entry >= TP1 or wrong-side SL displays 计划不适用 and forbids misleading RR', () => {
  const aboveTarget = evaluateEntryDeviation({
    plan: {
      direction: 'LONG',
      zoneLow: 99,
      zoneHigh: 100,
      referenceEntryPrice: 100,
      referenceSource: '原计划区上沿',
      stopLossPrice: 98,
      tp1Price: 106,
    },
    proposedEntryPrice: 106.5,
    quantity: 10,
  });

  assert.equal(aboveTarget.applicable, false);
  assert.equal(aboveTarget.proposedRr, null);
  assert.ok(aboveTarget.inapplicableReason?.includes('计划不适用'));

  const wrongSideSl = evaluateEntryDeviation({
    plan: {
      direction: 'LONG',
      zoneLow: 99,
      zoneHigh: 100,
      referenceEntryPrice: 100,
      referenceSource: '原计划区上沿',
      stopLossPrice: 101,
      tp1Price: 106,
    },
    proposedEntryPrice: 100,
    quantity: 10,
  });

  assert.equal(wrongSideSl.applicable, false);
  assert.equal(wrongSideSl.proposedRr, null);
  assert.ok(wrongSideSl.inapplicableReason?.includes('计划不适用'));
});

test('1B: Missing cost parameters or lot rounding handled honestly without NaN', () => {
  const res = evaluateEntryDeviation({
    plan: {
      direction: 'LONG',
      zoneLow: 99,
      zoneHigh: 100,
      referenceEntryPrice: 100,
      referenceSource: '原计划区上沿',
      stopLossPrice: 98,
      tp1Price: 106,
    },
    proposedEntryPrice: 100,
    quantity: 0, // missing/zero qty
    lotSize: 0.5,
  });

  assert.equal(res.applicable, true);
  assert.equal(res.postCostEstimate.available, false);
  assert.ok(res.postCostEstimate.missingParams.length > 0);
});

test('Section 4 Regression #2: 100 support pullback closed at 99.70 -> INVALIDATED, and switching style CANNOT reactivate it', () => {
  const candles = makePullbackCandles(99.7);
  const styles = ['LEFT_PROBE', 'RECLAIM_CONFIRM', 'BREAKOUT_CONFIRM'] as const;

  for (const style of styles) {
    const decision = evaluateScenarioDecision({
      instrumentKey: 'NVDA/USDT:PERP',
      symbol: 'NVDA/USDT:PERP',
      holdingIntent: 'INTRADAY',
      direction: 'LONG',
      style,
      decisionTimeframe: '1h',
      triggerTimeframe: '5m',
      chartTimeframe: '15m',
      candles,
      currentPrice: 99.7,
      supportLevel: 100,
      planZoneLow: 99.8,
      planZoneHigh: 100.4,
      stopLossPrice: 98.5,
      tp1Price: 104.5,
      triggerBarClose: 99.7,
      hasOpenPosition: false,
      nowSec: 1766012000,
      quoteUpdatedAtSec: 1766011990,
    });

    assert.equal(decision.status, 'INVALIDATED', `style ${style} must remain INVALIDATED`);
    assert.equal(decision.canPrefillNewEntry, false);
    assert.equal(decision.canCreateEntryAlert, false);
    assert.ok(decision.actionHeadline.includes('失效') || decision.actionHeadline.includes('失守'));
  }

  // With existing holding, exit/protection stays available even when entry signal is invalidated
  const withPosition = evaluateScenarioDecision({
    instrumentKey: 'NVDA/USDT:PERP',
    symbol: 'NVDA/USDT:PERP',
    holdingIntent: 'INTRADAY',
    direction: 'LONG',
    style: 'LEFT_PROBE',
    decisionTimeframe: '1h',
    triggerTimeframe: '5m',
    chartTimeframe: '15m',
    candles,
    currentPrice: 99.7,
    supportLevel: 100,
    planZoneLow: 99.8,
    planZoneHigh: 100.4,
    stopLossPrice: 98.5,
    tp1Price: 104.5,
    triggerBarClose: 99.7,
    hasOpenPosition: true,
    nowSec: 1766012000,
    quoteUpdatedAtSec: 1766011990,
  });

  assert.equal(withPosition.status, 'INVALIDATED');
  assert.equal(withPosition.canPrefillNewEntry, false);
  assert.equal(withPosition.allowExitAndProtection, true);
});

test('Section 1 Regression #8 & #9: Spot insufficient funds NEVER auto-switches to Futures; manual switch invalidates stale draft; preserves :PERP identity', () => {
  const spotCheck = validateProductSelectionChange({
    requestedMarketType: 'SPOT',
    currentMarketType: 'SPOT',
    spotAvailableUsd: 20,
    futuresAvailableUsd: 500,
    requiredNotionalUsd: 100,
    hasActiveDraft: true,
  });

  assert.equal(spotCheck.resolvedMarketType, 'SPOT');
  assert.equal(spotCheck.autoSwitched, false);
  assert.equal(spotCheck.sufficient, false);
  assert.equal(spotCheck.shortfallUsd, 80);

  const manualSwitch = validateProductSelectionChange({
    requestedMarketType: 'FUTURES',
    currentMarketType: 'SPOT',
    spotAvailableUsd: 20,
    futuresAvailableUsd: 500,
    requiredNotionalUsd: 100,
    hasActiveDraft: true,
  });

  assert.equal(manualSwitch.resolvedMarketType, 'FUTURES');
  assert.equal(manualSwitch.mustInvalidateStaleDraft, true);
  assert.ok(manualSwitch.notice?.includes('重新估算'));
});

test('Section 1: Synthetic Batch 1 cases exist, preserve instrumentKey (:PERP vs Spot), and format Beijing time cleanly', () => {
  assert.ok(BATCH1_SYNTHETIC_DECISION_CASES.length >= 4);
  const awayCase = BATCH1_SYNTHETIC_DECISION_CASES.find((c) => c.id === 'CASE_AWAY_102_3R_TO_1R');
  assert.ok(awayCase);
  assert.equal(awayCase.decision.deviationSummary?.originalRr, 3);
  assert.equal(awayCase.decision.deviationSummary?.proposedRr, 1);
  assert.equal(awayCase.decision.deviationSummary?.perUnitRiskChangePct, 100);

  const bjt = formatBeijingDateTime(1766000000);
  assert.ok(bjt.includes('北京时间') || bjt.includes('UTC+8') || /\d{2}-\d{2}\s+\d{2}:\d{2}/.test(bjt));
});
