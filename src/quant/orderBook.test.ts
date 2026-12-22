import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTickSizeOptions,
  createOrderBookHistoryState,
  pickDefaultStructuralTickSize,
  processOrderBook,
  updateOrderBookHistory,
  type OrderBookRawLevel,
} from './orderBook.ts';

test('processOrderBook aggregates bids/asks without inverting spread and detects whale walls', () => {
  const bids: OrderBookRawLevel[] = [
    [100.04, 10],
    [100.01, 15], // aggregates with 100.04 into 100.0
    [99.95, 20],
    [99.82, 25],
    [99.71, 20],
    [99.62, 500], // $49,810 whale support wall (>2.6x median & >$15k)
    [99.51, 18],
  ];
  const asks: OrderBookRawLevel[] = [
    [100.06, 12], // ceils to 100.1
    [100.09, 8], // aggregates into 100.1
    [100.18, 15],
    [100.25, 16],
    [100.34, 14],
    [100.45, 18],
  ];

  const out = processOrderBook({
    asks,
    bids,
    tickSize: 0.1,
    maxLevels: 10,
  });

  // Best ask is at bottom of asks array; best bid is at top of bids array
  const bestAskBucket = out.asks[out.asks.length - 1];
  const bestBidBucket = out.bids[0];
  assert.equal(bestBidBucket.price, 100.0);
  assert.equal(bestBidBucket.quantity, 25);
  assert.equal(bestAskBucket.price, 100.1);
  assert.equal(bestAskBucket.quantity, 20);
  assert.ok(bestAskBucket.price > bestBidBucket.price);

  assert.ok(out.analysis);
  assert.equal(out.analysis.bestBid, 100.04);
  assert.equal(out.analysis.bestAsk, 100.06);
  assert.ok(Math.abs(out.analysis.spreadAbs - 0.02) < 1e-9);
  assert.equal(out.analysis.bidWalls.length, 1);
  assert.equal(out.analysis.bidWalls[0].price, 99.6);
  assert.equal(out.analysis.bias, 'STRONG_BUY_PRESSURE');
});

test('processOrderBook tracks dynamic resting-order ADD and PULL deltas across ticks', () => {
  const tick1 = processOrderBook({
    bids: [
      [50000, 1.0],
      [49990, 2.0],
    ],
    asks: [
      [50010, 1.5],
      [50020, 2.0],
    ],
    tickSize: 10,
  });

  const tick2 = processOrderBook({
    bids: [
      [50000, 2.5], // +1.5 BTC added
      [49990, 1.0], // -1.0 BTC pulled/eaten
    ],
    asks: [
      [50010, 1.5], // unchanged
      [50020, 0.5], // -1.5 BTC pulled
    ],
    tickSize: 10,
    prevBids: tick1.bids,
    prevAsks: tick1.asks,
    prevBandBidUsd: tick1.analysis?.nearBandBidUsd,
    prevBandAskUsd: tick1.analysis?.nearBandAskUsd,
  });

  assert.equal(tick2.bids[0].deltaState, 'ADD');
  assert.ok(Math.abs(tick2.bids[0].deltaQty - 1.5) < 1e-9);
  assert.equal(tick2.bids[1].deltaState, 'PULL');
  assert.ok(Math.abs(tick2.bids[1].deltaQty - -1.0) < 1e-9);
  assert.equal(tick2.asks[0].deltaState, 'PULL'); // 50020 is top of reversed asks
  assert.equal(tick2.asks[1].deltaState, 'FLAT'); // 50010 unchanged
  assert.ok(tick2.analysis && tick2.analysis.netFlowDeltaUsd > 0);
});

test('processOrderBook handles empty depth honestly without fabricating levels', () => {
  const out = processOrderBook({ asks: [], bids: [], tickSize: 1 });
  assert.equal(out.asks.length, 0);
  assert.equal(out.bids.length, 0);
  assert.equal(out.analysis, null);
});

test('buildTickSizeOptions yields ascending positive tick intervals for BTC and low-priced tokens', () => {
  const btcOpts = buildTickSizeOptions(46500, 2);
  assert.ok(btcOpts.length >= 4);
  for (let i = 1; i < btcOpts.length; i++) {
    assert.ok(btcOpts[i] > btcOpts[i - 1]);
  }
  const smallOpts = buildTickSizeOptions(0.85, 4);
  assert.ok(smallOpts[0] >= 0.0001);
});

test('pickDefaultStructuralTickSize chooses calm structural buckets rather than 1-dollar BTC micro-ticks', () => {
  const btcOpts = buildTickSizeOptions(65000, 2);
  const btcDefault = pickDefaultStructuralTickSize(65000, btcOpts);
  assert.ok(btcDefault >= 10 && btcDefault <= 25, `expected structural BTC step, got ${btcDefault}`);

  const ethOpts = buildTickSizeOptions(3000, 2);
  const ethDefault = pickDefaultStructuralTickSize(3000, ethOpts);
  assert.ok(ethDefault >= 1 && ethDefault <= 2, `expected structural ETH step, got ${ethDefault}`);
});

test('updateOrderBookHistory distinguishes flash walls, persistent sticky walls, absorbing walls, and pulled spoof walls', () => {
  const makeSnap = (wallQty: number | null, midShift = 0) =>
    processOrderBook({
      bids: [
        [60000 + midShift, 0.5],
        [59980 + midShift, 0.6],
        [59960 + midShift, 0.5],
        [59940 + midShift, 0.6],
        ...(wallQty !== null ? ([[59900, wallQty]] as OrderBookRawLevel[]) : []),
      ],
      asks: [
        [60020 + midShift, 0.5],
        [60040 + midShift, 0.6],
        [60060 + midShift, 0.5],
        [60080 + midShift, 0.6],
      ],
      tickSize: 20,
      maxLevels: 10,
    });

  const keyLevels = [{ price: 59905, label: '计划区', kind: 'ENTRY' as const }];
  let hist = createOrderBookHistoryState(20);

  // Poll 1: new wall is FLASH_UNVERIFIED (anti-spoof protection) and regime is WARMING_UP
  let res = updateOrderBookHistory(hist, makeSnap(10), 10_000, keyLevels);
  hist = res.state;
  assert.ok(res.insight);
  assert.equal(res.insight.regime, 'WARMING_UP');
  assert.equal(res.insight.topBidWall?.status, 'FLASH_UNVERIFIED');
  assert.equal(res.insight.topBidWall?.nearKeyLevel?.label, '计划区');

  // Poll 2: still present
  res = updateOrderBookHistory(hist, makeSnap(10), 13_000, keyLevels);
  hist = res.state;
  assert.equal(res.insight?.regime, 'WARMING_UP');

  // Poll 3 (9s total, 3 consecutive polls): promoted to VERIFIED_STICKY and regime stabilizes to BUY_DOMINANT
  res = updateOrderBookHistory(hist, makeSnap(10.2), 19_000, keyLevels);
  hist = res.state;
  assert.equal(res.insight?.regime, 'BUY_DOMINANT');
  assert.equal(res.insight?.topBidWall?.status, 'VERIFIED_STICKY');

  // Poll 4: wall shrinks by >20% (from 10 BTC to 7 BTC, still whale) -> ABSORBING
  res = updateOrderBookHistory(hist, makeSnap(7.0), 22_000, keyLevels);
  hist = res.state;
  assert.equal(res.insight?.topBidWall?.status, 'ABSORBING');

  // Poll 5: wall suddenly disappears while midPrice is still >0.08% above 59900 -> flagged as pulled spoof wall
  res = updateOrderBookHistory(hist, makeSnap(null, 20), 25_000, keyLevels);
  hist = res.state;
  assert.ok(res.insight);
  assert.equal(res.insight.recentPulledWalls.length, 1);
  assert.equal(res.insight.recentPulledWalls[0].price, 59900);
  assert.equal(res.insight.recentPulledWalls[0].side, 'BID');
});

test('updateOrderBookHistory detects rapid HFT sign-flipping churn as NOISY_CHOP instead of chasing false direction', () => {
  const makeSideSkewed = (bidHeavy: boolean) =>
    processOrderBook({
      bids: [
        [1000, bidHeavy ? 200 : 30],
        [999, bidHeavy ? 200 : 30],
      ],
      asks: [
        [1001, bidHeavy ? 30 : 200],
        [1002, bidHeavy ? 30 : 200],
      ],
      tickSize: 1,
      maxLevels: 10,
    });

  let hist = createOrderBookHistoryState(1);
  let lastInsight = null;
  const sequence = [true, false, true, false, true, false];
  for (let i = 0; i < sequence.length; i++) {
    const res = updateOrderBookHistory(hist, makeSideSkewed(sequence[i]), 1000 + i * 3000);
    hist = res.state;
    lastInsight = res.insight;
  }

  assert.ok(lastInsight);
  assert.equal(lastInsight.isNoisy, true);
  assert.equal(lastInsight.regime, 'NOISY_CHOP');
  assert.ok(lastInsight.flipRate >= 0.45);
});

