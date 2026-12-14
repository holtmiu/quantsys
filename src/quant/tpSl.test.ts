import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPaperPositionTpSlTrigger,
  clampChartContextMenuPosition,
  classifyRiskRewardSeverity,
  computeBlendedTpSlSummary,
  computePresetTpSlPrice,
  resolveOpeningDirection,
  resolveSingleOrderTpFallback,
  shouldPaperLimitOrderFill,
  validateTpSlLevels,
} from './tpSl';

test('resolveOpeningDirection resolves spot and futures actions accurately', () => {
  assert.equal(resolveOpeningDirection({ side: 'BUY', marketType: 'SPOT' }), 'LONG');
  assert.equal(resolveOpeningDirection({ side: 'SELL', marketType: 'SPOT' }), null);
  assert.equal(
    resolveOpeningDirection({ side: 'BUY', marketType: 'FUTURES', futuresAction: 'OPEN_LONG' }),
    'LONG'
  );
  assert.equal(
    resolveOpeningDirection({ side: 'SELL', marketType: 'FUTURES', futuresAction: 'OPEN_SHORT' }),
    'SHORT'
  );
  assert.equal(
    resolveOpeningDirection({ side: 'SELL', marketType: 'FUTURES', futuresAction: 'CLOSE_LONG' }),
    null
  );
  assert.equal(
    resolveOpeningDirection({ side: 'BUY', marketType: 'FUTURES', futuresAction: 'CLOSE_SHORT' }),
    null
  );
});

test('validateTpSlLevels validates LONG TP/SL direction and calculates R:R and PnL', () => {
  const valid = validateTpSlLevels({
    positionSide: 'LONG',
    entryPrice: 100,
    takeProfitPrice: 105,
    stopLossPrice: 97,
    quantity: 10,
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.riskRewardRatio, 1.67);
  assert.equal(valid.estimatedProfitUsd, 50);
  assert.equal(valid.estimatedLossUsd, 30);

  const badTp = validateTpSlLevels({
    positionSide: 'LONG',
    entryPrice: 100,
    takeProfitPrice: 99,
  });
  assert.equal(badTp.valid, false);
  assert.match(badTp.error ?? '', /做多止盈价必须高于/);

  const badSl = validateTpSlLevels({
    positionSide: 'LONG',
    entryPrice: 100,
    stopLossPrice: 102,
  });
  assert.equal(badSl.valid, false);
  assert.match(badSl.error ?? '', /做多止损价必须低于/);
});

test('validateTpSlLevels validates SHORT TP/SL direction and calculates R:R', () => {
  const valid = validateTpSlLevels({
    positionSide: 'SHORT',
    entryPrice: 200,
    takeProfitPrice: 180,
    stopLossPrice: 210,
    quantity: 5,
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.riskRewardRatio, 2);
  assert.equal(valid.estimatedProfitUsd, 100);
  assert.equal(valid.estimatedLossUsd, 50);

  const badTp = validateTpSlLevels({
    positionSide: 'SHORT',
    entryPrice: 200,
    takeProfitPrice: 205,
  });
  assert.equal(badTp.valid, false);
  assert.match(badTp.error ?? '', /做空止盈价必须低于/);

  const badSl = validateTpSlLevels({
    positionSide: 'SHORT',
    entryPrice: 200,
    stopLossPrice: 195,
  });
  assert.equal(badSl.valid, false);
  assert.match(badSl.error ?? '', /做空止损价必须高于/);
});

test('computePresetTpSlPrice inverts percentage offsets for SHORT vs LONG', () => {
  assert.equal(
    computePresetTpSlPrice({
      positionSide: 'LONG',
      entryPrice: 100,
      kind: 'TP',
      pct: 5,
      precision: 2,
    }),
    105
  );
  assert.equal(
    computePresetTpSlPrice({
      positionSide: 'LONG',
      entryPrice: 100,
      kind: 'SL',
      pct: 3,
      precision: 2,
    }),
    97
  );
  assert.equal(
    computePresetTpSlPrice({
      positionSide: 'SHORT',
      entryPrice: 100,
      kind: 'TP',
      pct: 5,
      precision: 2,
    }),
    95
  );
  assert.equal(
    computePresetTpSlPrice({
      positionSide: 'SHORT',
      entryPrice: 100,
      kind: 'SL',
      pct: 3,
      precision: 2,
    }),
    103
  );
});

test('shouldPaperLimitOrderFill keeps non-marketable limit orders resting as OPEN', () => {
  assert.equal(
    shouldPaperLimitOrderFill({ side: 'BUY', limitPrice: 95, marketPrice: 100 }),
    false
  );
  assert.equal(
    shouldPaperLimitOrderFill({ side: 'BUY', limitPrice: 100.5, marketPrice: 100 }),
    true
  );
  assert.equal(
    shouldPaperLimitOrderFill({ side: 'SELL', limitPrice: 105, marketPrice: 100 }),
    false
  );
  assert.equal(
    shouldPaperLimitOrderFill({ side: 'SELL', limitPrice: 99.5, marketPrice: 100 }),
    true
  );
});

test('checkPaperPositionTpSlTrigger triggers TP/SL for both LONG and SHORT', () => {
  assert.equal(
    checkPaperPositionTpSlTrigger({
      position: { side: 'LONG', takeProfitPrice: 110, stopLossPrice: 95 },
      markPrice: 111,
    }),
    'TAKE_PROFIT'
  );
  assert.equal(
    checkPaperPositionTpSlTrigger({
      position: { side: 'LONG', takeProfitPrice: 110, stopLossPrice: 95 },
      markPrice: 94,
    }),
    'STOP_LOSS'
  );
  assert.equal(
    checkPaperPositionTpSlTrigger({
      position: { side: 'SHORT', takeProfitPrice: 90, stopLossPrice: 105 },
      markPrice: 89,
    }),
    'TAKE_PROFIT'
  );
  assert.equal(
    checkPaperPositionTpSlTrigger({
      position: { side: 'SHORT', takeProfitPrice: 90, stopLossPrice: 105 },
      markPrice: 106,
    }),
    'STOP_LOSS'
  );
});

test('clampChartContextMenuPosition prevents overflow past chart canvas boundaries', () => {
  const clamped = clampChartContextMenuPosition({
    x: 780,
    y: 410,
    containerWidth: 800,
    containerHeight: 440,
    menuWidth: 256,
    menuHeight: 256,
    padding: 8,
  });
  assert.equal(clamped.left, 536);
  assert.equal(clamped.top, 176);

  const clampedTopLeft = clampChartContextMenuPosition({
    x: -10,
    y: 0,
    containerWidth: 800,
    containerHeight: 440,
    menuWidth: 256,
    menuHeight: 256,
    padding: 8,
  });
  assert.equal(clampedTopLeft.left, 8);
  assert.equal(clampedTopLeft.top, 8);
});

test('computeBlendedTpSlSummary computes exact 50% TP1 + 50% TP2 blended profit and R:R', () => {
  // User GOOGLB case: entry 268.25, SL 259.58 (risk 8.67), TP1 276.24 (0.92R), TP2 285.59 (2.0R), qty 7.33
  const res = computeBlendedTpSlSummary({
    positionSide: 'LONG',
    entryPrice: 268.25,
    takeProfit1Price: 276.24,
    takeProfit2Price: 285.59,
    stopLossPrice: 259.58,
    quantity: 7.33,
  });
  assert.equal(res.valid, true);
  // Blended diff = 0.5 * 7.99 + 0.5 * 17.34 = 12.665 -> 12.665 / 8.67 = 1.46
  assert.equal(res.blendedRr, 1.46);
  assert.equal(res.blendedProfitUsd, Number((12.665 * 7.33).toFixed(2)));

  // Rejects inverted TP2 for LONG
  const bad = computeBlendedTpSlSummary({
    positionSide: 'LONG',
    entryPrice: 268.25,
    takeProfit1Price: 276.24,
    takeProfit2Price: 265,
    stopLossPrice: 259.58,
    quantity: 7.33,
  });
  assert.equal(bad.valid, false);
});

test('resolveSingleOrderTpFallback upgrades single TP from TP1 to (TP1+TP2)/2 midpoint for LONG and SHORT', () => {
  assert.equal(
    resolveSingleOrderTpFallback({
      positionSide: 'LONG',
      tp1Price: 276.24,
      tp2Price: 285.6,
      precision: 2,
    }),
    280.92
  );
  assert.equal(
    resolveSingleOrderTpFallback({
      positionSide: 'SHORT',
      tp1Price: 95,
      tp2Price: 89,
      precision: 2,
    }),
    92
  );
  assert.equal(
    resolveSingleOrderTpFallback({
      positionSide: 'LONG',
      tp1Price: 276.24,
      tp2Price: 285.6,
      precision: 2,
      mode: 'TP2',
    }),
    285.6
  );
});

test('classifyRiskRewardSeverity classifies <1.0 DANGER, 1.0-1.2 WARN, 1.2-1.5 OK, >=1.5 GREAT', () => {
  const danger = classifyRiskRewardSeverity({
    riskRewardRatio: 0.92,
    positionSide: 'LONG',
    splitTpEnabled: false,
  });
  assert.equal(danger.severity, 'DANGER');
  assert.match(danger.warningText ?? '', /单笔止盈过近/);

  const warn = classifyRiskRewardSeverity({
    riskRewardRatio: 1.1,
    positionSide: 'SHORT',
    splitTpEnabled: false,
  });
  assert.equal(warn.severity, 'WARN');
  assert.match(warn.warningText ?? '', /抬高委托卖价/);

  const ok = classifyRiskRewardSeverity({
    riskRewardRatio: 1.35,
    positionSide: 'LONG',
    splitTpEnabled: true,
  });
  assert.equal(ok.severity, 'OK');
  assert.equal(ok.warningText, null);

  const great = classifyRiskRewardSeverity({
    riskRewardRatio: 1.85,
    positionSide: 'LONG',
    splitTpEnabled: true,
  });
  assert.equal(great.severity, 'GREAT');
  assert.equal(great.warningText, null);
});

