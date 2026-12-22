import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_KLINE_LIMIT_BY_TIMEFRAME,
  TIMEFRAME_BARS_PER_YEAR,
  TIMEFRAME_SECONDS,
  isValidCanonicalSymbol,
  inferSymbolMeta,
} from '../quant/marketGenerator.ts';
import {
  aggregateCandles,
  clearMarketDataQuoteCachesForTest,
  computeRolling24hStatsFromCandles,
  fetchRealKlines,
  fetchRealMultiAssetTickers,
  normalizeEastMoneyHit,
  normalizeYahooHit,
  parseYahooChartResponse,
  resolveTokenizedEquityYahooTicker,
  stitchHistoricalCandles,
  toYahooTicker,
} from './marketData.ts';

test('isValidCanonicalSymbol validates multi-market symbols and rejects unsafe inputs', () => {
  assert.equal(isValidCanonicalSymbol('01810.HK'), true);
  assert.equal(isValidCanonicalSymbol('002594.SZ'), true);
  assert.equal(isValidCanonicalSymbol('600519.SH'), true);
  assert.equal(isValidCanonicalSymbol('TSLA.US'), true);
  assert.equal(isValidCanonicalSymbol('DOGE/USDT'), true);
  assert.equal(isValidCanonicalSymbol('IF2506.CFFEX'), true);

  assert.equal(isValidCanonicalSymbol('../etc/passwd'), false);
  assert.equal(isValidCanonicalSymbol('NVDA.US?foo=1'), false);
  assert.equal(isValidCanonicalSymbol(''), false);
  assert.equal(isValidCanonicalSymbol('invalid symbol'), false);
});

test('toYahooTicker maps HK, Shanghai, Shenzhen, US, and Crypto canonical symbols accurately', () => {
  assert.equal(toYahooTicker('01810.HK'), '1810.HK');
  assert.equal(toYahooTicker('00700.HK'), '0700.HK');
  assert.equal(toYahooTicker('00005.HK'), '0005.HK');
  assert.equal(toYahooTicker('600519.SH'), '600519.SS');
  assert.equal(toYahooTicker('002594.SZ'), '002594.SZ');
  assert.equal(toYahooTicker('TSLA.US'), 'TSLA');
  assert.equal(toYahooTicker('BTC/USDT'), 'BTC-USD');
});

test('normalizeEastMoneyHit converts Xiaomi HK, BYD SZ, and Tesla US search results cleanly', () => {
  const xiaomi = normalizeEastMoneyHit({
    Code: '01810',
    Name: '小米集团-W',
    JYS: 'HK',
    Classify: 'HK',
    SecurityTypeName: '港股',
    MktNum: '116',
  });
  assert.ok(xiaomi);
  assert.equal(xiaomi.symbol, '01810.HK');
  assert.equal(xiaomi.name, '小米集团-W');
  assert.equal(xiaomi.currency, 'HKD');
  assert.equal(xiaomi.defaultVenue, 'futu');
  assert.equal(xiaomi.lotSize, 100);

  const byd = normalizeEastMoneyHit({
    Code: '002594',
    Name: '比亚迪',
    Classify: 'AStock',
    SecurityTypeName: '深A',
    MktNum: '0',
  });
  assert.ok(byd);
  assert.equal(byd.symbol, '002594.SZ');
  assert.equal(byd.currency, 'CNY');
  assert.equal(byd.defaultVenue, 'qmt');
  assert.equal(byd.settlementRule, 'T+1');

  const tsla = normalizeEastMoneyHit({
    Code: 'TSLA',
    Name: '特斯拉',
    JYS: 'NASDAQ',
    Classify: 'UsStock',
    SecurityTypeName: '美股',
  });
  assert.ok(tsla);
  assert.equal(tsla.symbol, 'TSLA.US');
  assert.equal(tsla.currency, 'USD');
  assert.equal(tsla.defaultVenue, 'ibkr');
});

test('normalizeYahooHit normalizes HK, Shanghai, US ETF, and Crypto hits', () => {
  const xiaomi = normalizeYahooHit({
    symbol: '1810.HK',
    shortname: 'XIAOMI-W',
    exchange: 'HKG',
    quoteType: 'EQUITY',
  });
  assert.ok(xiaomi);
  assert.equal(xiaomi.symbol, '01810.HK');

  const moutai = normalizeYahooHit({
    symbol: '600519.SS',
    shortname: 'KWEICHOW MOUTAI',
    exchange: 'SHH',
    quoteType: 'EQUITY',
  });
  assert.ok(moutai);
  assert.equal(moutai.symbol, '600519.SH');

  const doge = normalizeYahooHit({
    symbol: 'DOGE-USD',
    shortname: 'Dogecoin USD',
    exchange: 'CCC',
    quoteType: 'CRYPTOCURRENCY',
  });
  assert.ok(doge);
  assert.equal(doge.symbol, 'DOGE/USDT');
  assert.equal(doge.assetClass, 'CRYPTO');
});

test('parseYahooChartResponse cleans null bars and aggregates 4h candles accurately', () => {
  const payload = {
    chart: {
      result: [
        {
          meta: {
            regularMarketPrice: 24.5,
            regularMarketChangePercent: 2.15,
            regularMarketDayHigh: 25.0,
            regularMarketDayLow: 23.8,
            regularMarketVolume: 1200000,
          },
          timestamp: [1700000000, 1700003600, 1700007200, 1700010800, 1700014400],
          indicators: {
            quote: [
              {
                open: [24.0, 24.2, null, 24.4, 24.6],
                high: [24.5, 24.8, null, 24.7, 25.0],
                low: [23.8, 24.1, null, 24.2, 24.4],
                close: [24.2, 24.4, null, 24.6, 24.5],
                volume: [100, 200, null, 300, 400],
              },
            ],
          },
        },
      ],
    },
  };

  const hourly = parseYahooChartResponse(payload, '1h', 100, 2);
  assert.ok(hourly);
  assert.equal(hourly.candles.length, 4);
  assert.equal(hourly.quote?.price, 24.5);
  assert.equal(hourly.quote?.change24hPct, 2.15);

  const fourHour = parseYahooChartResponse(payload, '4h', 100, 2);
  assert.ok(fourHour);
  assert.ok(fourHour.candles.length <= hourly.candles.length);

  const aggregated = aggregateCandles(hourly.candles, 14400);
  assert.equal(aggregated[0].open, 24.0);
  assert.ok(aggregated[0].high >= 24.8);
});

test('inferSymbolMeta provides accurate trading rules for dynamically discovered symbols', () => {
  const meta = inferSymbolMeta('01810.HK', { name: '小米集团-W', basePrice: 24.28 });
  assert.equal(meta.currency, 'HKD');
  assert.equal(meta.defaultVenue, 'futu');
  assert.equal(meta.lotSize, 100);
  assert.equal(meta.settlementRule, 'T+0');
});

test('1w and 1M timeframes define valid intervals, annualization, and multi-year limits', () => {
  assert.equal(TIMEFRAME_SECONDS['1w'], 604800);
  assert.equal(TIMEFRAME_SECONDS['1M'], 2592000);
  assert.equal(TIMEFRAME_BARS_PER_YEAR['1w'], 52);
  assert.equal(TIMEFRAME_BARS_PER_YEAR['1M'], 12);
  assert.ok(DEFAULT_KLINE_LIMIT_BY_TIMEFRAME['1d'] >= 3000);
  assert.ok(DEFAULT_KLINE_LIMIT_BY_TIMEFRAME['1w'] >= 500);
});

test('resolveTokenizedEquityYahooTicker maps Binance stock tokens to underlying US equity tickers', () => {
  assert.equal(resolveTokenizedEquityYahooTicker('GOOGLB/USDT'), 'GOOGL');
  assert.equal(resolveTokenizedEquityYahooTicker('AAPLB/USDT'), 'AAPL');
  assert.equal(resolveTokenizedEquityYahooTicker('SOXLB/USDT'), 'SOXL');
  assert.equal(resolveTokenizedEquityYahooTicker('NVDAX/USDT'), 'NVDA');
  assert.equal(resolveTokenizedEquityYahooTicker('BTC/USDT'), null);
  assert.equal(resolveTokenizedEquityYahooTicker('ETH/USDT'), null);
  assert.equal(resolveTokenizedEquityYahooTicker('NVDA.US'), null);
});

test('stitchHistoricalCandles prepends strictly older history without duplicating overlapping timestamps', () => {
  const older = [
    { time: 100, open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { time: 200, open: 11, high: 13, low: 10, close: 12, volume: 120 },
    { time: 300, open: 12, high: 14, low: 11, close: 13, volume: 140 },
    { time: 400, open: 13, high: 15, low: 12, close: 14, volume: 160 },
  ];
  const newer = [
    { time: 300, open: 12.1, high: 14.1, low: 11.1, close: 13.5, volume: 999 },
    { time: 400, open: 13.5, high: 15.5, low: 12.5, close: 14.5, volume: 888 },
  ];
  const merged = stitchHistoricalCandles(older, newer, 10);
  assert.equal(merged.length, 4);
  assert.deepEqual(
    merged.map((c) => c.time),
    [100, 200, 300, 400]
  );
  // Newer Binance bar must win on overlapping timestamps
  assert.equal(merged[2].close, 13.5);
  assert.equal(merged[2].volume, 999);

  // Respects maxBars cap by trimming oldest bars
  const capped = stitchHistoricalCandles(older, newer, 3);
  assert.deepEqual(
    capped.map((c) => c.time),
    [200, 300, 400]
  );
});

test('fetchRealKlines paginates Binance backwards and backfills tokenized stock pre-listing history', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];

  try {
    // 1) Multi-page pagination for BTC/USDT 1d (requesting 1500 bars -> 2 Binance pages)
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes('/api/v3/klines') && url.includes('symbol=BTCUSDT')) {
        const hasEndTime = url.includes('endTime=');
        const startSec = hasEndTime ? 1500000000 : 1500000000 + 1000 * 86400;
        const count = hasEndTime ? 500 : 1000;
        const rows = Array.from({ length: count }, (_, idx) => {
          const tMs = (startSec + idx * 86400) * 1000;
          return [tMs, '100', '105', '95', '102', '500'];
        });
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (url.includes('/api/v3/ticker/24hr')) {
        return new Response(
          JSON.stringify({ lastPrice: '102', priceChangePercent: '2.0', highPrice: '105', lowPrice: '95', quoteVolume: '100000' }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const btcRes = await fetchRealKlines('BTC/USDT', '1d', 1500);
    assert.equal(btcRes.source, 'live-binance');
    assert.equal(btcRes.candles.length, 1500);
    assert.ok(btcRes.candles[0].time < btcRes.candles[btcRes.candles.length - 1].time);
    assert.ok(requestedUrls.some((u) => u.includes('endTime=')), 'should paginate backwards with endTime');

    // 2) Tokenized stock (GOOGLB/USDT 1d) with only 25 Binance bars -> backfills Yahoo GOOGL history before listing
    requestedUrls.length = 0;
    const listingStart = 1760000000;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes('/api/v3/klines') && url.includes('symbol=GOOGLBUSDT')) {
        const rows = Array.from({ length: 25 }, (_, idx) => {
          const tMs = (listingStart + idx * 86400) * 1000;
          return [tMs, '285', '292', '280', '290', '1200'];
        });
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (url.includes('/api/v3/ticker/24hr')) {
        return new Response(
          JSON.stringify({ lastPrice: '290.5', priceChangePercent: '1.2', highPrice: '292', lowPrice: '280', quoteVolume: '500000' }),
          { status: 200 }
        );
      }
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/GOOGL')) {
        const timestamps = Array.from({ length: 500 }, (_, idx) => listingStart - (490 - idx) * 86400);
        const payload = {
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 290 },
                timestamp: timestamps,
                indicators: {
                  quote: [
                    {
                      open: timestamps.map(() => 180),
                      high: timestamps.map(() => 185),
                      low: timestamps.map(() => 175),
                      close: timestamps.map(() => 182),
                      volume: timestamps.map(() => 50000),
                    },
                  ],
                },
              },
            ],
          },
        };
        return new Response(JSON.stringify(payload), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const googlbRes = await fetchRealKlines('GOOGLB/USDT', '1d', 1000);
    assert.equal(googlbRes.source, 'live-binance');
    assert.equal(googlbRes.candles.length, 490 + 25);
    assert.equal(googlbRes.candles[0].close, 182);
    assert.equal(googlbRes.candles[googlbRes.candles.length - 1].close, 290);
    assert.ok(requestedUrls.some((u) => u.includes('chart/GOOGL?interval=1d&range=10y')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Perpetual canonical symbols validate cleanly and searchGlobalMarketSymbols finds Binance 苹果 AAPL perp + spot', async () => {
  const { searchGlobalMarketSymbols } = await import('./marketData.ts');
  assert.equal(isValidCanonicalSymbol('AAPL/USDT:PERP'), true);
  assert.equal(isValidCanonicalSymbol('NVDA/USDT:PERP'), true);
  const meta = inferSymbolMeta('AAPL/USDT:PERP');
  assert.equal(meta.defaultVenue, 'binance');
  assert.equal(meta.assetClass, 'CRYPTO');
  assert.ok(meta.name.includes('苹果'));

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/fapi/v1/ticker/24hr')) {
        return new Response(
          JSON.stringify([
            {
              symbol: 'AAPLUSDT',
              lastPrice: '340.94',
              priceChangePercent: '1.25',
              quoteVolume: '85000000',
            },
            {
              symbol: 'GOOGLUSDT',
              lastPrice: '267.87',
              priceChangePercent: '-2.10',
              quoteVolume: '62000000',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v3/ticker/24hr')) {
        return new Response(
          JSON.stringify([
            {
              symbol: 'AAPLBUSDT',
              lastPrice: '341.10',
              priceChangePercent: '1.20',
              quoteVolume: '12000000',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('[]', { status: 404 });
    }) as typeof fetch;

    const result = await searchGlobalMarketSymbols({ query: '苹果', assetFilter: 'ALL' });
    const aaplPerp = result.hits.find((h) => h.symbol === 'AAPL/USDT:PERP');
    const aaplSpot = result.hits.find((h) => h.symbol === 'AAPLB/USDT');
    assert.ok(aaplPerp, 'Expected Binance AAPL/USDT:PERP in search results for 苹果');
    assert.equal(aaplPerp.marketType, 'FUTURES');
    assert.equal(aaplPerp.supportsShort, true);
    assert.equal(aaplPerp.defaultVenue, 'binance');
    assert.equal(aaplPerp.livePrice, 340.94);

    assert.ok(aaplSpot, 'Expected Binance AAPLB/USDT spot token in search results for 苹果');
    assert.equal(aaplSpot.marketType, 'SPOT');
    assert.equal(aaplSpot.defaultVenue, 'binance');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchRealKlines loads Binance Futures /fapi/v1/klines for AAPL/USDT:PERP and stitches Yahoo AAPL history', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  const listingStart = 1765000000;

  try {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes('/fapi/v1/klines') && url.includes('symbol=AAPLUSDT')) {
        const rows = Array.from({ length: 15 }, (_, idx) => {
          const tMs = (listingStart + idx * 86400) * 1000;
          return [tMs, '338', '343', '335', '340.94', '25000'];
        });
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (url.includes('/fapi/v1/ticker/24hr')) {
        return new Response(
          JSON.stringify({ lastPrice: '340.94', priceChangePercent: '1.1', highPrice: '343', lowPrice: '335', quoteVolume: '90000000' }),
          { status: 200 }
        );
      }
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/AAPL')) {
        const timestamps = Array.from({ length: 300 }, (_, idx) => listingStart - (295 - idx) * 86400);
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { regularMarketPrice: 340.94 },
                  timestamp: timestamps,
                  indicators: {
                    quote: [
                      {
                        open: timestamps.map(() => 220),
                        high: timestamps.map(() => 225),
                        low: timestamps.map(() => 218),
                        close: timestamps.map(() => 222),
                        volume: timestamps.map(() => 80000),
                      },
                    ],
                  },
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const res = await fetchRealKlines('AAPL/USDT:PERP', '1d', 500);
    assert.equal(res.source, 'live-binance');
    assert.equal(res.candles.length, 295 + 15);
    assert.equal(res.candles[res.candles.length - 1].close, 340.94);
    assert.ok(requestedUrls.some((u) => u.includes('/fapi/v1/klines?symbol=AAPLUSDT')));
    assert.ok(requestedUrls.some((u) => u.includes('chart/AAPL?interval=1d')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('computeRolling24hStatsFromCandles computes true 24h change and range instead of 1-bar change', () => {
  const start = 1_700_000_000;
  // 300 5m candles: 24h ago (idx = 299 - 288 = 11) close is 48000, previous bar close is 47400, latest close is 47520 (-1.00% over 24h, NOT +0.25% 1-bar)
  const candles5m = Array.from({ length: 300 }, (_, i) => {
    const close = i === 11 ? 48000 : i === 299 ? 47520 : 47400;
    return {
      time: start + i * 300,
      open: close,
      high: i === 50 ? 48500 : close + 20,
      low: i === 200 ? 46200 : close - 20,
      close,
      volume: 10,
    };
  });
  const stats5m = computeRolling24hStatsFromCandles(candles5m, '5m');
  assert.equal(stats5m.price, 47520);
  assert.equal(stats5m.change24hPct, -1.0);
  assert.equal(stats5m.high24h, 48500);
  assert.equal(stats5m.low24h, 46200);

  // 30 1h candles: 24h ago (idx = 29 - 24 = 5) close is 50000, latest close is 49000 (-2.00% over 24h)
  const candles1h = Array.from({ length: 30 }, (_, i) => {
    const close = i === 5 ? 50000 : i === 29 ? 49000 : 49500;
    return {
      time: start + i * 3600,
      open: close,
      high: close + 100,
      low: close - 100,
      close,
      volume: 100,
    };
  });
  const stats1h = computeRolling24hStatsFromCandles(candles1h, '1h');
  assert.equal(stats1h.change24hPct, -2.0);
});

test('fetchRealMultiAssetTickers falls back to /fapi/v1/ticker/price and lastRealQuoteCache instead of fake simulated-feed 252.91', async () => {
  clearMarketDataQuoteCachesForTest();

  // 1. When 24hr endpoint transiently fails but lightweight /fapi/v1/ticker/price succeeds -> returns real 142.38
  const priceOnlyFetch: typeof fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/fapi/v1/ticker/24hr')) {
      return new Response('rate limited', { status: 429 });
    }
    if (url.includes('/fapi/v1/ticker/price?symbol=ANTUSDT')) {
      return new Response(JSON.stringify({ symbol: 'ANTUSDT', price: '142.38' }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const first = await fetchRealMultiAssetTickers(['ANT/USDT:PERP'], priceOnlyFetch);
  assert.equal(first.tickers['ANT/USDT:PERP']?.source, 'live-binance');
  assert.equal(first.tickers['ANT/USDT:PERP']?.price, 142.38);

  // 2. When BOTH 24hr and price endpoints transiently fail right after a verified live quote ->
  //    serves stale-while-revalidate 142.38 live quote instead of fabricating simulated-feed 252.91
  const totalOutageFetch: typeof fetch = (async () => new Response('timeout', { status: 504 })) as typeof fetch;
  const second = await fetchRealMultiAssetTickers(['ANT/USDT:PERP'], totalOutageFetch);
  assert.equal(second.tickers['ANT/USDT:PERP']?.source, 'live-binance');
  assert.equal(second.tickers['ANT/USDT:PERP']?.price, 142.38);
});


