import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPaperPositionTpSlTrigger,
  clampChartContextMenuPosition,
  computePresetTpSlPrice,
  resolveOpeningDirection,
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
