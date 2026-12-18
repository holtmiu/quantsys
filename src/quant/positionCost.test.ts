import assert from 'node:assert/strict';
import test from 'node:test';
import {
  anchorTradeFillsToCandles,
  computePositionCostBasis,
  convertPaperOrdersToFills,
} from './positionCost.ts';
import type { Candle, OrderRecord } from './types.ts';

test('computePositionCostBasis calculates weighted moving-average cost, realized/unrealized PnL, and OPEN/ADD/REDUCE/CLOSE tags', () => {
  const res = computePositionCostBasis(
    [
      // Intentionally out-of-order to verify chronological sorting
      {
        id: 't3',
        symbol: 'BTC/USDT',
        nativeSymbol: 'BTCUSDT',
        venueId: 'binance',
        side: 'SELL',
        price: 70000,
        quantity: 0.5,
        quoteQty: 35000,
        fee: 35,
        feeAsset: 'USDT',
        timestamp: 3000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 't1',
        symbol: 'BTC/USDT',
        nativeSymbol: 'BTCUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 60000,
        quantity: 1,
        quoteQty: 60000,
        fee: 60,
        feeAsset: 'USDT',
        timestamp: 1000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 't2',
        symbol: 'BTC/USDT',
        nativeSymbol: 'BTCUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 64000,
        quantity: 1,
        quoteQty: 64000,
        fee: 64,
        feeAsset: 'USDT',
        timestamp: 2000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 't4',
        symbol: 'BTC/USDT',
        nativeSymbol: 'BTCUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 68000,
        quantity: 0.5,
        quoteQty: 34000,
        fee: 0,
        feeAsset: 'BNB', // Non-quote fee should not inflate USD cost directly
        timestamp: 4000,
        source: 'LIVE_EXCHANGE',
      },
    ],
    { currentPrice: 72000 }
  );

  assert.equal(res.fills.length, 4);
  assert.deepEqual(
    res.fills.map((f) => f.action),
    ['OPEN', 'ADD', 'REDUCE', 'ADD']
  );

  // After t1: qty 1, cost = (60000 + 60) / 1 = 60060
  assert.equal(res.fills[0].avgCostAfter, 60060);
  // After t2: qty 2, cost = (60060 + 64064) / 2 = 62062
  assert.equal(res.fills[1].avgCostAfter, 62062);
  // After t3 (REDUCE 0.5 @ 70000, fee 35): avgCost stays 62062, qty = 1.5
  assert.equal(res.fills[2].avgCostAfter, 62062);
  assert.equal(res.fills[2].runningQtyAfter, 1.5);
  // Realized = (70000 - 62062) * 0.5 - 35 = 3969 - 35 = 3934
  assert.equal(res.fills[2].realizedPnlUsd, 3934);
  assert.equal(res.realizedPnlUsd, 3934);

  // After t4 (ADD 0.5 @ 68000, BNB fee ignored in USD):
  // avgCost = (1.5 * 62062 + 34000) / 2 = (93093 + 34000) / 2 = 63546.5
  assert.equal(res.netPositionQty, 2);
  assert.equal(res.avgCostPrice, 63546.5);
  assert.equal(res.buyCount, 3);
  assert.equal(res.sellCount, 1);

  // Unrealized at 72000 on 2 BTC = (72000 - 63546.5) * 2 = 16907
  assert.equal(res.unrealizedPnlUsd, 16907);
  assert.ok(res.unrealizedPnlPct !== null && Math.abs(res.unrealizedPnlPct - 13.3029) < 0.001);
  // Breakeven cost = (63546.5 * 2 - 3934) / 2 = 61579.5
  assert.equal(res.breakevenCostPrice, 61579.5);
  assert.equal(res.hasUntrackedQtyGap, false);
});

test('computePositionCostBasis deducts base-asset buy commission and flags wallet-vs-trades coverage gap', () => {
  const res = computePositionCostBasis(
    [
      {
        id: 'g1',
        symbol: 'GOOGLB/USDT',
        nativeSymbol: 'GOOGLBUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 300,
        quantity: 10,
        quoteQty: 3000,
        fee: 0.01,
        feeAsset: 'GOOGLB',
        timestamp: 1000,
        source: 'LIVE_EXCHANGE',
      },
    ],
    { currentQty: 13, currentPrice: 280 }
  );

  // Net received = 10 - 0.01 = 9.99 GOOGLB; real unit cost = 3000 / 9.99 ≈ 300.3003003
  assert.equal(res.netPositionQty, 9.99);
  assert.ok(res.avgCostPrice !== null && Math.abs(res.avgCostPrice - 300.3003003) < 0.0001);
  // Wallet holds 13 while spot trades only cover 9.99 -> gap > 3%
  assert.equal(res.hasUntrackedQtyGap, true);
});

test('computePositionCostBasis handles CLOSE and falls back to lastPositiveAvgCost when currentQty > 0 (e.g. Earn/transfer)', () => {
  const res = computePositionCostBasis(
    [
      {
        id: 'b1',
        symbol: 'ETH/USDT',
        nativeSymbol: 'ETHUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 3000,
        quantity: 2,
        quoteQty: 6000,
        fee: 0,
        timestamp: 1000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 's1',
        symbol: 'ETH/USDT',
        nativeSymbol: 'ETHUSDT',
        venueId: 'binance',
        side: 'SELL',
        price: 3300,
        quantity: 2,
        quoteQty: 6600,
        fee: 0,
        timestamp: 2000,
        source: 'LIVE_EXCHANGE',
      },
    ],
    { currentQty: 1.5, currentPrice: 3600 }
  );

  assert.deepEqual(
    res.fills.map((f) => f.action),
    ['OPEN', 'CLOSE']
  );
  assert.equal(res.fills[1].avgCostAfter, null);
  assert.equal(res.netPositionQty, 0);
  assert.equal(res.avgCostPrice, 3000);
  // Unrealized uses currentQty (1.5): (3600 - 3000) * 1.5 = 900 (+20%)
  assert.equal(res.unrealizedPnlUsd, 900);
  assert.equal(res.unrealizedPnlPct, 20);
});

test('convertPaperOrdersToFills filters by target symbol and FILLED status only', () => {
  const orders: OrderRecord[] = [
    {
      id: 'o1',
      symbol: 'BTC/USDT',
      nativeSymbol: 'BTCUSDT',
      exchange: 'binance',
      side: 'BUY',
      type: 'MARKET',
      quantity: 0.2,
      price: 65000,
      notionalUsdt: 13000,
      feeUsdt: 0,
      status: 'FILLED',
      source: 'MANUAL',
      executionChannel: 'PAPER_SIM',
      timestamp: 1000,
    },
    {
      id: 'o2',
      symbol: 'BTC/USDT',
      nativeSymbol: 'BTCUSDT',
      exchange: 'binance',
      side: 'BUY',
      type: 'LIMIT',
      quantity: 0.5,
      price: 60000,
      notionalUsdt: 30000,
      feeUsdt: 0,
      status: 'REJECTED',
      source: 'MANUAL',
      executionChannel: 'PAPER_SIM',
      timestamp: 2000,
    },
    {
      id: 'o3',
      symbol: 'ETH/USDT',
      nativeSymbol: 'ETHUSDT',
      exchange: 'binance',
      side: 'BUY',
      type: 'MARKET',
      quantity: 2,
      price: 3200,
      notionalUsdt: 6400,
      feeUsdt: 0,
      status: 'FILLED',
      source: 'MANUAL',
      executionChannel: 'PAPER_SIM',
      timestamp: 2500,
    },
    {
      id: 'o4',
      symbol: 'BTC/USDT',
      nativeSymbol: 'BTCUSDT',
      exchange: 'binance',
      side: 'BUY',
      type: 'MARKET',
      quantity: 0.2,
      price: 67000,
      notionalUsdt: 13400,
      feeUsdt: 0,
      status: 'FILLED',
      source: 'AUTO_MA_STRATEGY',
      executionChannel: 'PAPER_SIM',
      timestamp: 3000,
    },
  ];

  const result = convertPaperOrdersToFills(orders, 'BTC/USDT');
  assert.equal(result.fills.length, 2);
  assert.deepEqual(
    result.fills.map((f) => [f.id, f.action]),
    [
      ['o1', 'OPEN'],
      ['o4', 'ADD'],
    ]
  );
  assert.equal(result.avgCostPrice, 66000);
});

test('anchorTradeFillsToCandles anchors in-window fills to exact bar timestamps and flags out-of-window fills', () => {
  const candles: Candle[] = [
    { time: 10000, open: 100, high: 105, low: 98, close: 102, volume: 10 },
    { time: 13600, open: 102, high: 108, low: 101, close: 106, volume: 12 },
    { time: 17200, open: 106, high: 110, low: 104, close: 109, volume: 15 },
  ];

  const computed = computePositionCostBasis([
    {
      id: 'old',
      symbol: 'BTC/USDT',
      nativeSymbol: 'BTCUSDT',
      venueId: 'binance',
      side: 'BUY',
      price: 90,
      quantity: 1,
      quoteQty: 90,
      fee: 0,
      timestamp: 2000, // far before candle window
      source: 'PAPER_SIM',
    },
    {
      id: 'mid',
      symbol: 'BTC/USDT',
      nativeSymbol: 'BTCUSDT',
      venueId: 'binance',
      side: 'BUY',
      price: 104,
      quantity: 1,
      quoteQty: 104,
      fee: 0,
      timestamp: 14100, // within bar 1 (13600..17200)
      source: 'PAPER_SIM',
    },
    {
      id: 'latest',
      symbol: 'BTC/USDT',
      nativeSymbol: 'BTCUSDT',
      venueId: 'binance',
      side: 'SELL',
      price: 108,
      quantity: 0.5,
      quoteQty: 54,
      fee: 0,
      timestamp: 17500, // slightly after last bar start -> snaps to last bar
      source: 'PAPER_SIM',
    },
  ]);

  const anchored = anchorTradeFillsToCandles(computed.fills, candles);
  assert.equal(anchored[0].inChartWindow, false);
  assert.equal(anchored[0].anchoredCandleTime, null);

  assert.equal(anchored[1].inChartWindow, true);
  assert.equal(anchored[1].anchoredCandleTime, 13600);
  assert.equal(anchored[1].anchoredCandleIndex, 1);

  assert.equal(anchored[2].inChartWindow, true);
  assert.equal(anchored[2].anchoredCandleTime, 17200);
  assert.equal(anchored[2].anchoredCandleIndex, 2);
});

test('computePositionCostBasis reconciles confirmed MAIN_FUNDING outflow so SOXSB Dec-04 round-trip is not poisoned by phantom inventory', () => {
  // Reproduces real SOXSB/USDT bug:
  // 1) Nov 24 buy 10.14 @ 58.35 (net 10.13323 after base fee) -> transferred out via MAIN_FUNDING
  // 2) Nov 25 buy/sell round trip at ~72 (must NOT blend phantom 58.35 cost)
  // 3) Dec 04 buy 62.91 @ 44.22 -> sell 62.84 @ 44.35 (must be slight profit/breakeven, NOT -$245 fake loss!)
  const res = computePositionCostBasis(
    [
      {
        id: 'nov24-buy',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'SOXSBUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 58.35,
        quantity: 10.14,
        quoteQty: 591.669,
        fee: 0.00677,
        feeAsset: 'SOXSB',
        timestamp: 1000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'nov25-buy',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'SOXSBUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 72.0,
        quantity: 50,
        quoteQty: 3600,
        fee: 0.05,
        feeAsset: 'SOXSB',
        timestamp: 2000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'nov25-sell',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'SOXSBUSDT',
        venueId: 'binance',
        side: 'SELL',
        price: 72.5,
        quantity: 49.95,
        quoteQty: 3621.375,
        fee: 3.62,
        feeAsset: 'USDT',
        timestamp: 2100,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'dec04-buy',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'SOXSBUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 44.22,
        quantity: 62.91,
        quoteQty: 2781.8802,
        fee: 0.06291,
        feeAsset: 'SOXSB',
        timestamp: 3000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'dec04-sell',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'SOXSBUSDT',
        venueId: 'binance',
        side: 'SELL',
        price: 44.35,
        quantity: 62.84,
        quoteQty: 2786.954,
        fee: 2.79,
        feeAsset: 'USDT',
        timestamp: 3100,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'dec09-dust',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'CONVERT(SOXSB->USDT)',
        venueId: 'binance',
        side: 'SELL',
        price: 54.07,
        quantity: 0.00709,
        quoteQty: 0.3833,
        fee: 0,
        feeAsset: 'USDT',
        timestamp: 4000,
        source: 'LIVE_EXCHANGE',
      },
    ],
    {
      currentQty: 0,
      transfers: [
        { id: 'tr-1', timestamp: 1100, direction: 'OUT', amount: 10.13323 },
      ],
    }
  );

  assert.ok(Math.abs(res.transferredOutQty - 10.13323) < 1e-4);
  assert.equal(res.untrackedOutflowQty, 0);
  assert.equal(res.unmatchedSellQty, 0);
  assert.equal(res.netPositionQty, 0);

  const dec04Sell = res.fills.find((f) => f.id === 'dec04-sell');
  assert.ok(dec04Sell && dec04Sell.realizedPnlUsd !== undefined);
  // True Dec-04 realized PnL ≈ (44.35 - 44.264) * 62.84 - 2.79 ≈ +$2.60 (NEVER -$245!)
  assert.ok(dec04Sell.realizedPnlUsd > 0 && dec04Sell.realizedPnlUsd < 10);
});

test('computePositionCostBasis reconciles SOXLB MAIN_FUNDING outflow so Dec-11 trade records +$2 profit instead of -$36 fake loss', () => {
  const res = computePositionCostBasis(
    [
      {
        id: 'dec01-buy',
        symbol: 'SOXLB/USDT',
        nativeSymbol: 'SOXLBUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 41.19,
        quantity: 28.251697,
        quoteQty: 1163.6874,
        fee: 0.028251,
        feeAsset: 'SOXLB',
        timestamp: 1000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'dec04-buy',
        symbol: 'SOXLB/USDT',
        nativeSymbol: 'SOXLBUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 46.32,
        quantity: 14.857,
        quoteQty: 688.1762,
        fee: 0.014857,
        feeAsset: 'SOXLB',
        timestamp: 2000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'dec04-sell',
        symbol: 'SOXLB/USDT',
        nativeSymbol: 'SOXLBUSDT',
        venueId: 'binance',
        side: 'SELL',
        price: 42.0,
        quantity: 14.842,
        quoteQty: 623.364,
        fee: 0.62,
        feeAsset: 'USDT',
        timestamp: 2100,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'dec11-buy',
        symbol: 'SOXLB/USDT',
        nativeSymbol: 'SOXLBUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 33.93,
        quantity: 5.0,
        quoteQty: 169.65,
        fee: 0.005,
        feeAsset: 'SOXLB',
        timestamp: 3000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'dec11-sell',
        symbol: 'SOXLB/USDT',
        nativeSymbol: 'SOXLBUSDT',
        venueId: 'binance',
        side: 'SELL',
        price: 34.39,
        quantity: 4.995,
        quoteQty: 171.778,
        fee: 0.17,
        feeAsset: 'USDT',
        timestamp: 3100,
        source: 'LIVE_EXCHANGE',
      },
    ],
    {
      currentQty: 0.000143,
      transfers: [
        { id: 'tr-soxl', timestamp: 1200, direction: 'OUT', amount: 28.223446 },
      ],
    }
  );

  const dec11Sell = res.fills.find((f) => f.id === 'dec11-sell');
  assert.ok(dec11Sell && dec11Sell.realizedPnlUsd !== undefined);
  // Bought 5 @ 33.93 ($169.65, net 4.995), sold 4.995 @ 34.39 ($171.78 - $0.17 fee) => ≈ +$1.96 profit!
  assert.ok(dec11Sell.realizedPnlUsd > 1.5 && dec11Sell.realizedPnlUsd < 2.5);
  assert.ok(Math.abs(res.transferredOutQty - 28.223446) < 1e-4);
  assert.ok(res.untrackedOutflowQty < 1e-4);
});

test('computePositionCostBasis rejects transient MAIN_FUNDING transfer when those shares are later sold on Spot (NVDAB preservation)', () => {
  // Nov 23 buy 19.571 -> MAIN_FUNDING 19.5514 -> Nov 25 sold 19.551 on Spot (MUST NOT erase real -$225 loss!)
  // Nov 27 buy 14.6467 -> MAIN_FUNDING 14.63209 -> never sold on Spot (MUST accept!)
  const res = computePositionCostBasis(
    [
      {
        id: 'nv-b1',
        symbol: 'NVDAB/USDT',
        nativeSymbol: 'NVDABUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 163.23,
        quantity: 19.571,
        quoteQty: 3194.5743,
        fee: 0.019571,
        feeAsset: 'NVDAB',
        timestamp: 1000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'nv-s1',
        symbol: 'NVDAB/USDT',
        nativeSymbol: 'NVDABUSDT',
        venueId: 'binance',
        side: 'SELL',
        price: 151.93,
        quantity: 19.551429,
        quoteQty: 2970.4486,
        fee: 2.97,
        feeAsset: 'USDT',
        timestamp: 2000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'nv-b2',
        symbol: 'NVDAB/USDT',
        nativeSymbol: 'NVDABUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 150.0,
        quantity: 14.646737,
        quoteQty: 2197.01,
        fee: 0.014647,
        feeAsset: 'NVDAB',
        timestamp: 3000,
        source: 'LIVE_EXCHANGE',
      },
    ],
    {
      currentQty: 0,
      transfers: [
        { id: 'tr-nv-1', timestamp: 1200, direction: 'OUT', amount: 19.551429 },
        { id: 'tr-nv-2', timestamp: 3200, direction: 'OUT', amount: 14.63209 },
      ],
    }
  );

  assert.equal(res.unmatchedSellQty, 0);
  // Real Nov 25 loss must be preserved (≈ -$227)
  assert.ok(res.realizedPnlUsd < -220 && res.realizedPnlUsd > -235);
  // Only the unreturned Nov 30 transfer (14.63209) is accepted
  assert.ok(Math.abs(res.transferredOutQty - 14.63209) < 1e-4);
  assert.equal(res.netPositionQty, 0);
});

test('computePositionCostBasis uses dust-sweep zero-out fallback when transfer logs are missing', () => {
  const res = computePositionCostBasis(
    [
      {
        id: 'old-buy',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'SOXSBUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 72.0,
        quantity: 10,
        quoteQty: 720,
        fee: 0,
        feeAsset: 'USDT',
        timestamp: 1000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'dust-sweep',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'CONVERT(SOXSB->USDT)',
        venueId: 'binance',
        side: 'SELL',
        price: 72.0,
        quantity: 0.005,
        quoteQty: 0.36,
        fee: 0,
        feeAsset: 'USDT',
        timestamp: 1500,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'fresh-buy',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'SOXSBUSDT',
        venueId: 'binance',
        side: 'BUY',
        price: 44.0,
        quantity: 50,
        quoteQty: 2200,
        fee: 0,
        feeAsset: 'USDT',
        timestamp: 2000,
        source: 'LIVE_EXCHANGE',
      },
      {
        id: 'fresh-sell',
        symbol: 'SOXSB/USDT',
        nativeSymbol: 'SOXSBUSDT',
        venueId: 'binance',
        side: 'SELL',
        price: 45.0,
        quantity: 50,
        quoteQty: 2250,
        fee: 0,
        feeAsset: 'USDT',
        timestamp: 2500,
        source: 'LIVE_EXCHANGE',
      },
    ],
    { currentQty: 0 }
  );

  const freshSell = res.fills.find((f) => f.id === 'fresh-sell');
  assert.ok(freshSell && freshSell.realizedPnlUsd !== undefined);
  assert.equal(freshSell.realizedPnlUsd, 50);
  assert.equal(res.netPositionQty, 0);
});

