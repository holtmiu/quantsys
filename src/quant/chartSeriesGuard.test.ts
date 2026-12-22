import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyLivePriceToOwnedSeries,
  buildSeriesCacheKey,
  isLiveMarketDataSource,
  prioritizeActiveSymbol,
  resolveSeriesTransition,
  sanitizeCandlesForChart,
  selectActiveOwnedCandles,
  shouldAcceptTickerUpdate,
  shouldCommitAsyncResponse,
  type OwnedCandleSeries,
} from './chartSeriesGuard';
import type { Candle } from './types';

function makeCandles(basePrice: number, count = 5, startTime = 1_700_000_000): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    time: startTime + i * 3600,
    open: basePrice,
    high: basePrice * 1.005,
    low: basePrice * 0.995,
    close: basePrice * 1.001,
    volume: 100 + i,
  }));
}

describe('chartSeriesGuard — rapid symbol/timeframe switching isolation', () => {
  it('blocks cross-symbol live price patching (prevents 1317 -> 282 -78.5% fake crash candle)', () => {
    const prevSeries: OwnedCandleSeries = {
      symbol: '600519.SH',
      timeframe: '1h',
      candles: makeCandles(1312.8),
      source: 'live-yahoo',
      loading: false,
    };

    // User switches activeSymbol to GOOGL.US ($282.38) while prevSeries still owned by 600519.SH
    const afterTick = applyLivePriceToOwnedSeries(prevSeries, 'GOOGL.US', '1h', 282.38);
    assert.strictEqual(afterTick, prevSeries, 'Must NOT mutate 600519.SH candles with GOOGL.US tick');
    assert.ok(
      afterTick.candles[afterTick.candles.length - 1].close > 1300,
      '600519.SH close must remain untouched'
    );
  });

  it('blocks extreme single-tick outlier scale mismatch even if symbol tag matches', () => {
    const series: OwnedCandleSeries = {
      symbol: 'GOOGL.US',
      timeframe: '1h',
      candles: makeCandles(1312.8),
      source: 'live-yahoo',
      loading: false,
    };
    const afterOutlier = applyLivePriceToOwnedSeries(series, 'GOOGL.US', '1h', 282.38);
    assert.strictEqual(afterOutlier, series, 'Must reject 0.21x single-tick jump');

    const afterHighOutlier = applyLivePriceToOwnedSeries(series, 'GOOGL.US', '1h', 4000);
    assert.strictEqual(afterHighOutlier, series, 'Must reject >2.5x single-tick jump');
  });

  it('applies normal live ticks cleanly when symbol and timeframe match', () => {
    const series: OwnedCandleSeries = {
      symbol: 'GOOGL.US',
      timeframe: '1h',
      candles: makeCandles(282.0),
      source: 'live-yahoo',
      loading: false,
    };
    const updated = applyLivePriceToOwnedSeries(series, 'GOOGL.US', '1h', 284.5);
    assert.notStrictEqual(updated, series);
    const last = updated.candles[updated.candles.length - 1];
    assert.equal(last.close, 284.5);
    assert.equal(last.high, 284.5);
    assert.ok(last.low < 282);
  });

  it('clears candles immediately on uncached switch and restores instantly from cache on revisit', () => {
    const moutaiCandles = makeCandles(1315);
    const googlCandles = makeCandles(282.38);
    const current: OwnedCandleSeries = {
      symbol: '600519.SH',
      timeframe: '1h',
      candles: moutaiCandles,
      source: 'live-yahoo',
      loading: false,
    };

    // Uncached transition -> immediately clears candles so old symbol never renders under new symbol
    const loadingGoogl = resolveSeriesTransition(current, 'GOOGL.US', '1h', null);
    assert.equal(loadingGoogl.symbol, 'GOOGL.US');
    assert.equal(loadingGoogl.candles.length, 0);
    assert.equal(loadingGoogl.loading, true);

    // Cached transition -> instant restore with zero flash
    const cachedGoogl = resolveSeriesTransition(current, 'GOOGL.US', '1h', {
      candles: googlCandles,
      source: 'live-yahoo',
      updatedAt: Date.now(),
    });
    assert.equal(cachedGoogl.symbol, 'GOOGL.US');
    assert.equal(cachedGoogl.loading, false);
    assert.equal(cachedGoogl.candles.length, googlCandles.length);
    assert.equal(cachedGoogl.candles[0].open, 282.38);
  });

  it('selectActiveOwnedCandles never leaks previous symbol candles during synchronous render frame', () => {
    const moutaiSeries: OwnedCandleSeries = {
      symbol: '600519.SH',
      timeframe: '1h',
      candles: makeCandles(1315),
      source: 'live-yahoo',
      loading: false,
    };
    // Synchronous render right after activeSymbol changes to GOOGL.US (before effect runs)
    const uncachedResult = selectActiveOwnedCandles(moutaiSeries, 'GOOGL.US', '1h', null);
    assert.deepEqual(uncachedResult, []);

    const googlCache = makeCandles(282.38);
    const cachedResult = selectActiveOwnedCandles(moutaiSeries, 'GOOGL.US', '1h', {
      candles: googlCache,
      source: 'live-yahoo',
      updatedAt: Date.now(),
    });
    assert.equal(cachedResult[0].open, 282.38);
  });

  it('rejects out-of-order stale async responses during rapid A -> B -> C switching', () => {
    assert.equal(
      shouldCommitAsyncResponse({
        requestId: 3,
        latestRequestId: 5,
        cancelled: false,
        responseSymbol: '600519.SH',
        expectedSymbol: '600519.SH',
      }),
      false,
      'Older requestId must be discarded'
    );
    assert.equal(
      shouldCommitAsyncResponse({
        requestId: 5,
        latestRequestId: 5,
        cancelled: false,
        responseSymbol: '600519.SH',
        expectedSymbol: 'GOOGL.US',
      }),
      false,
      'Mismatched responseSymbol must be discarded'
    );
    assert.equal(
      shouldCommitAsyncResponse({
        requestId: 5,
        latestRequestId: 5,
        cancelled: false,
        responseSymbol: 'GOOGL.US',
        expectedSymbol: 'GOOGL.US',
        responseTimeframe: '15m',
        expectedTimeframe: '1h',
      }),
      false,
      'Mismatched timeframe must be discarded'
    );
    assert.equal(
      shouldCommitAsyncResponse({
        requestId: 5,
        latestRequestId: 5,
        cancelled: false,
        responseSymbol: 'GOOGL.US',
        expectedSymbol: 'GOOGL.US',
        responseTimeframe: '1h',
        expectedTimeframe: '1h',
      }),
      true
    );
  });

  it('sanitizeCandlesForChart sorts ascending, deduplicates timestamps, and strips malformed bars', () => {
    const cleaned = sanitizeCandlesForChart([
      { time: 200, open: 100, high: 95, low: 105, close: 102, volume: 10 },
      { time: 100, open: 90, high: 95, low: 88, close: 92, volume: 20 },
      { time: 200, open: 101, high: 106, low: 99, close: 104, volume: 30 }, // newer dup wins
      { time: 300, open: NaN, high: 110, low: 90, close: 100, volume: 5 },
      { time: 400, open: -5, high: 10, low: -5, close: 8, volume: 5 },
    ]);
    assert.equal(cleaned.length, 2);
    assert.equal(cleaned[0].time, 100);
    assert.equal(cleaned[1].time, 200);
    assert.equal(cleaned[1].close, 104);
    assert.equal(buildSeriesCacheKey('googl.us', '1h'), 'GOOGL.US::1h');
  });

  it('blocks simulated-feed fallback price (e.g. 252.91) from patching live-binance candles (142.38)', () => {
    const antLive5m: OwnedCandleSeries = {
      symbol: 'ANT/USDT:PERP',
      timeframe: '5m',
      candles: makeCandles(142.38, 10),
      source: 'live-binance',
      loading: false,
    };

    // Exact regression from screenshot: simulated-feed 252.91 (+77%) must NEVER touch live 142.38 candle
    const patchedBySim = applyLivePriceToOwnedSeries(
      antLive5m,
      'ANT/USDT:PERP',
      '5m',
      252.91,
      'simulated-feed'
    );
    assert.strictEqual(patchedBySim, antLive5m);
    assert.ok(patchedBySim.candles[patchedBySim.candles.length - 1].high < 145);

    // Even if an unverified/stale tick arrives with live-binance tag, +77% single-tick jump on 5m is blocked
    const patchedBySpuriousJump = applyLivePriceToOwnedSeries(
      antLive5m,
      'ANT/USDT:PERP',
      '5m',
      252.91,
      'live-binance'
    );
    assert.strictEqual(patchedBySpuriousJump, antLive5m);

    // Normal live-binance tick (142.85) is still applied cleanly
    const patchedByReal = applyLivePriceToOwnedSeries(
      antLive5m,
      'ANT/USDT:PERP',
      '5m',
      142.85,
      'live-binance'
    );
    assert.notStrictEqual(patchedByReal, antLive5m);
    assert.equal(patchedByReal.candles[patchedByReal.candles.length - 1].close, 142.85);
  });

  it('shouldAcceptTickerUpdate prevents simulated-feed fallback from downgrading a verified live ticker', () => {
    assert.equal(isLiveMarketDataSource('live-binance'), true);
    assert.equal(isLiveMarketDataSource('live-yahoo'), true);
    assert.equal(isLiveMarketDataSource('simulated-feed'), false);

    assert.equal(
      shouldAcceptTickerUpdate({ exchangeSource: 'live-binance', price: 142.38 }, 'simulated-feed'),
      false
    );
    assert.equal(
      shouldAcceptTickerUpdate({ exchangeSource: 'live-binance', price: 142.38 }, 'live-binance'),
      true
    );
    assert.equal(
      shouldAcceptTickerUpdate({ exchangeSource: 'simulated-feed', price: 252.91 }, 'live-binance'),
      true
    );
    assert.equal(shouldAcceptTickerUpdate(undefined, 'simulated-feed'), true);
  });

  it('prioritizeActiveSymbol puts active custom perpetual first so slice caps never drop it', () => {
    const items = [
      { symbol: 'BTC/USDT' },
      { symbol: 'ETH/USDT' },
      { symbol: 'ANT/USDT:PERP' },
    ];
    const ordered = prioritizeActiveSymbol(items, 'ANT/USDT:PERP');
    assert.deepEqual(
      ordered.map((x) => x.symbol),
      ['ANT/USDT:PERP', 'BTC/USDT', 'ETH/USDT']
    );
  });
});
