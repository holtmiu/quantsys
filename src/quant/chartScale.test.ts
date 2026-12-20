import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVolumeSeriesPayload,
  computeSmartVolumeAxisMax,
  computeVerticalZoomRange,
  findLogicalIndexForTime,
  isPointOnRightPriceAxis,
  summarizeOffscreenLevels,
} from './chartScale';
import type { Candle } from './types';

test('isPointOnRightPriceAxis detects pointer strictly on right price scale column', () => {
  assert.equal(
    isPointOnRightPriceAxis({ offsetX: 860, containerWidth: 900, priceScaleWidth: 68 }),
    true
  );
  assert.equal(
    isPointOnRightPriceAxis({ offsetX: 832, containerWidth: 900, priceScaleWidth: 68 }),
    true
  );
  assert.equal(
    isPointOnRightPriceAxis({ offsetX: 820, containerWidth: 900, priceScaleWidth: 68 }),
    false
  );
  assert.equal(
    isPointOnRightPriceAxis({ offsetX: 400, containerWidth: 900, priceScaleWidth: 68 }),
    false
  );
});

test('computeVerticalZoomRange zooms in on scroll up (deltaY < 0) and out on scroll down (deltaY > 0) while anchoring hovered price', () => {
  const initial = { from: 255, to: 285 }; // span = 30
  const zoomedIn = computeVerticalZoomRange({
    ...initial,
    deltaY: -120,
    anchorRatio: 0.5,
    clampMinZero: true,
  });
  assert.ok(zoomedIn !== null);
  assert.ok(zoomedIn.to - zoomedIn.from < 30, 'scroll up must narrow vertical price span');
  assert.ok(
    Math.abs((zoomedIn.from + zoomedIn.to) / 2 - 270) < 1e-6,
    'center anchor price stays fixed'
  );

  const zoomedOut = computeVerticalZoomRange({
    ...initial,
    deltaY: 120,
    anchorRatio: 0.25, // anchor at 285 - 0.25*30 = 277.5
    clampMinZero: true,
  });
  assert.ok(zoomedOut !== null);
  assert.ok(zoomedOut.to - zoomedOut.from > 30, 'scroll down must widen vertical price span');
  const newAnchor = zoomedOut.to - 0.25 * (zoomedOut.to - zoomedOut.from);
  assert.ok(Math.abs(newAnchor - 277.5) < 1e-6, 'cursor anchor price stays fixed during zoom out');
});

test('computeVerticalZoomRange keeps bottom anchored at 0 for volume pane zoom', () => {
  const volZoom = computeVerticalZoomRange({
    from: 0,
    to: 1000,
    deltaY: -100,
    anchorBottomAtZero: true,
  });
  assert.ok(volZoom !== null);
  assert.equal(volZoom.from, 0);
  assert.ok(volZoom.to < 1000 && volZoom.to > 0);
});

test('computeSmartVolumeAxisMax prevents a single 15x outlier spike from crushing normal volume bars', () => {
  const normalBars = Array.from({ length: 40 }, (_, i) => 100 + (i % 5) * 15);
  const withOutlier = [...normalBars, 3500];
  const smartMax = computeSmartVolumeAxisMax(withOutlier);
  assert.ok(smartMax !== null);
  assert.ok(
    smartMax < 1000 && smartMax > 400,
    `Expected outlier-resistant cap between 400 and 1000, got ${smartMax}`
  );

  // Without extreme outlier, preserve full height with slight headroom
  const noOutlierMax = computeSmartVolumeAxisMax(normalBars);
  assert.ok(noOutlierMax !== null);
  assert.ok(Math.abs(noOutlierMax - 160 * 1.12) < 1e-6);
});

test('buildVolumeSeriesPayload produces high-contrast bars, highlights >=1.8x MA20 surges, and computes MA20 line', () => {
  const candles: Candle[] = Array.from({ length: 25 }, (_, i) => ({
    time: 1730000000 + i * 3600,
    open: 270,
    high: 274,
    low: 268,
    close: i % 2 === 0 ? 272 : 269,
    volume: i === 24 ? 500 : 100,
  }));

  const payload = buildVolumeSeriesPayload(candles, { isLightTheme: false });
  assert.equal(payload.bars.length, 25);
  assert.equal(payload.ma20.length, 6); // indices 19..24
  assert.ok(payload.bars[24].color.includes('0.96'), 'surge bar should use high-opacity surge color');
  assert.ok(payload.bars[23].color.includes('0.72'), 'normal bar should use 0.72 vivid opacity');
});

test('findLogicalIndexForTime accurately resolves bar indices across weekend/overnight gaps without drifting', () => {
  // Simulate US stock 1h candles with a 64-hour weekend gap between index 2 and index 3
  const candles = [
    { time: 1700000000 },
    { time: 1700003600 },
    { time: 1700007200 }, // Friday close
    { time: 1700237600 }, // Monday open (+64h)
    { time: 1700241200 },
    { time: 1700244800 },
  ];
  assert.equal(findLogicalIndexForTime(candles, 1700000000), 0);
  assert.equal(findLogicalIndexForTime(candles, 1700007200), 2);
  assert.equal(findLogicalIndexForTime(candles, 1700237600), 3);
  assert.equal(findLogicalIndexForTime(candles, 1700244800), 5);

  // Midpoint inside weekend gap interpolates between 2 and 3 (NOT bar 34!)
  const midWeekend = findLogicalIndexForTime(candles, (1700007200 + 1700237600) / 2);
  assert.equal(midWeekend, 2.5);

  // Extrapolation before first bar uses initial bar step
  assert.equal(findLogicalIndexForTime(candles, 1700000000 - 3600), -1);
});

test('summarizeOffscreenLevels detects resistance above and support below the zoomed Y-axis range', () => {
  const levels = [
    { price: 150, label: '阻力 150' },
    { price: 142, label: '阻力 142' },
    { price: 135, label: '当前价附近' },
    { price: 120, label: '支撑 120' },
  ];
  const summary = summarizeOffscreenLevels(levels, 128, 139);
  assert.equal(summary.aboveCount, 2);
  assert.equal(summary.belowCount, 1);
  assert.equal(summary.maxAbovePrice, 150);
  assert.equal(summary.minBelowPrice, 120);
  assert.equal(summary.nearestAboveLabel, '阻力 142');
  assert.equal(summary.nearestBelowLabel, '支撑 120');

  // When zoomed out to include all levels, counts drop to 0
  const allVisible = summarizeOffscreenLevels(levels, 110, 160);
  assert.equal(allVisible.aboveCount, 0);
  assert.equal(allVisible.belowCount, 0);
});
