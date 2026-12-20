import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from './types';
import {
  buildChartDatasetIdentity,
  computePreservedLogicalRange,
  shouldScrollToInspectedCandle,
} from './chartViewportGuard';

function makeCandles(startTime: number, count: number, stepSec = 3600): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      time: startTime + i * stepSec,
      open: 100 + i * 0.1,
      high: 101 + i * 0.1,
      low: 99 + i * 0.1,
      close: 100.5 + i * 0.1,
      volume: 1000,
    });
  }
  return out;
}

test('buildChartDatasetIdentity stays identical across sliding-window bar rollovers', () => {
  const initial = makeCandles(1_700_000_000, 1500, 3600);
  const rolledByOne = makeCandles(1_700_003_600, 1500, 3600);
  const longerByFifty = makeCandles(1_700_000_000, 1550, 3600);

  assert.equal(
    buildChartDatasetIdentity('BTC/USDT', initial),
    buildChartDatasetIdentity('BTC/USDT', rolledByOne)
  );
  assert.equal(
    buildChartDatasetIdentity('BTC/USDT', initial),
    buildChartDatasetIdentity('BTC/USDT', longerByFifty)
  );
});

test('buildChartDatasetIdentity changes when symbol or timeframe changes', () => {
  const btc1h = makeCandles(1_700_000_000, 500, 3600);
  const btc15m = makeCandles(1_700_000_000, 500, 900);
  const eth1h = makeCandles(1_700_000_000, 500, 3600);

  assert.notEqual(
    buildChartDatasetIdentity('BTC/USDT', btc1h),
    buildChartDatasetIdentity('BTC/USDT', btc15m)
  );
  assert.notEqual(
    buildChartDatasetIdentity('BTC/USDT', btc1h),
    buildChartDatasetIdentity('ETH/USDT', eth1h)
  );
});

test('shouldScrollToInspectedCandle blocks repeated snap-back on live ticks and chart clicks', () => {
  // User clicked directly on the chart -> already visible, do not jump
  assert.equal(
    shouldScrollToInspectedCandle({
      inspectedCandleTime: 1_700_050_000,
      lastScrolledTime: null,
      lastChartClickedTime: 1_700_050_000,
    }),
    false
  );

  // External selection (e.g. from AI/event list) scrolls ONCE
  assert.equal(
    shouldScrollToInspectedCandle({
      inspectedCandleTime: 1_700_050_000,
      lastScrolledTime: null,
      lastChartClickedTime: null,
    }),
    true
  );

  // After scrolling once, subsequent live ticks must NEVER snap back when user pans away
  assert.equal(
    shouldScrollToInspectedCandle({
      inspectedCandleTime: 1_700_050_000,
      lastScrolledTime: 1_700_050_000,
      lastChartClickedTime: null,
    }),
    false
  );
});

test('computePreservedLogicalRange keeps historical pan glued when sliding window drops leading bars', () => {
  // User panned back to indices [400, 520] out of 1500 bars
  const prevRange = { from: 400, to: 520 };
  const rolled = makeCandles(1_700_000_000 + 2 * 3600, 1500, 3600);

  const preserved = computePreservedLogicalRange({
    prevRange,
    prevFirstTime: 1_700_000_000,
    prevLength: 1500,
    nextCandles: rolled,
  });

  // 2 oldest bars dropped -> shift logical indices left by 2 so exact same historical bars stay in view
  assert.deepEqual(preserved, { from: 398, to: 518 });
});

test('computePreservedLogicalRange keeps live right edge anchored when user is at latest bar', () => {
  // User is viewing live right edge [1360, 1510] out of 1500 bars
  const prevRange = { from: 1360, to: 1510 };
  const rolled = makeCandles(1_700_000_000 + 3600, 1500, 3600);

  const preserved = computePreservedLogicalRange({
    prevRange,
    prevFirstTime: 1_700_000_000,
    prevLength: 1500,
    nextCandles: rolled,
  });

  assert.deepEqual(preserved, { from: 1360, to: 1510 });
});
