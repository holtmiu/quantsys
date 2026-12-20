import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVenueCatalog,
  getCompatibleVenuesForSymbol,
  isBinanceTradFiUsSymbol,
  mapToNativeSymbol,
  normalizeVenueOrder,
  resolveBinanceTokenizedSpotAlternative,
  resolveEffectiveVenueId,
} from './venues.ts';
import { evaluateExecutionStatus, executeUnifiedOrder } from '../server/liveExecution.ts';
import { DEFAULT_RISK_CONFIG } from './risk.ts';

test('US equity symbols (.US) include Binance TradFi perpetuals in compatible venues', () => {
  const catalog = buildVenueCatalog({ BINANCE_API_KEY: 'key' });
  assert.equal(isBinanceTradFiUsSymbol('AAPL.US'), true);
  assert.equal(isBinanceTradFiUsSymbol('BTC/USDT'), false);
  assert.equal(isBinanceTradFiUsSymbol('600519.SH'), false);

  const aaplVenues = getCompatibleVenuesForSymbol(catalog, 'AAPL.US', 'US_HK_EQUITY').map(
    (v) => v.id
  );
  assert.ok(aaplVenues.includes('binance'), 'AAPL.US should include binance TradFi perpetual');
  assert.ok(aaplVenues.includes('alpaca'));
  assert.ok(aaplVenues.includes('paper'));

  const hkVenues = getCompatibleVenuesForSymbol(catalog, '00700.HK', 'US_HK_EQUITY').map(
    (v) => v.id
  );
  assert.ok(!hkVenues.includes('binance'), '00700.HK should not route to binance');
});

test('resolveEffectiveVenueId prefers configured live Binance venue on AAPL.US when activeExchange is incompatible in LIVE mode', () => {
  const env = {
    LIVE_TRADING_ENABLED: 'true',
    BINANCE_API_KEY: 'k',
    BINANCE_API_SECRET: 's',
  };
  const catalog = buildVenueCatalog(env);
  const status = evaluateExecutionStatus(env);
  const compatible = getCompatibleVenuesForSymbol(catalog, 'AAPL.US', 'US_HK_EQUITY');

  // Switching from Binance on BTC/USDT to AAPL.US stays on Binance
  assert.equal(
    resolveEffectiveVenueId({
      compatibleAdapters: compatible,
      activeExchange: 'binance',
      defaultVenue: 'alpaca',
      executionMode: 'LIVE',
      executionStatus: status,
    }),
    'binance'
  );

  // Coming from an incompatible exchange (e.g., qmt) in LIVE mode picks configured binance instead of unconfigured alpaca
  assert.equal(
    resolveEffectiveVenueId({
      compatibleAdapters: compatible,
      activeExchange: 'qmt',
      defaultVenue: 'alpaca',
      executionMode: 'LIVE',
      executionStatus: status,
    }),
    'binance'
  );
});

test('Binance TradFi .US perpetual normalizes to AAPLUSDT with 0.01 stepSize', () => {
  assert.equal(mapToNativeSymbol('AAPL.US', 'binance', 'FUTURES'), 'AAPLUSDT');

  const fractional = normalizeVenueOrder({
    symbol: 'AAPL.US',
    venueId: 'binance',
    side: 'BUY',
    type: 'LIMIT',
    quantity: 2.578,
    price: 235.5,
    marketType: 'FUTURES',
    futuresAction: 'OPEN_LONG',
    leverage: 3,
  });
  assert.equal(fractional.nativeSymbol, 'AAPLUSDT');
  assert.equal(fractional.lotSizeApplied, 0.01);
  assert.equal(fractional.normalizedQty, 2.57);
});

test('executeUnifiedOrder blocks LIVE orders on paper venue and blocks Binance SPOT on .US tickers', async () => {
  const baseRisk = {
    accountEquityUsdt: 10000,
    dailyPnlPct: 0,
    positions: [],
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: false,
  };

  const liveOnPaper = await executeUnifiedOrder({
    symbol: 'AAPL.US',
    venueId: 'paper',
    side: 'BUY',
    type: 'LIMIT',
    quantity: 2,
    price: 230,
    marketType: 'FUTURES',
    futuresAction: 'OPEN_LONG',
    leverage: 3,
    executionMode: 'LIVE',
    source: 'MANUAL',
    riskContext: baseRisk,
    env: { LIVE_TRADING_ENABLED: 'true' },
  });
  assert.equal(liveOnPaper.approved, false);
  assert.equal(liveOnPaper.executed, false);
  assert.equal(liveOnPaper.rejectCode, 'PAPER_VENUE_IN_LIVE_MODE');

  const binanceSpotUs = await executeUnifiedOrder({
    symbol: 'AAPL.US',
    venueId: 'binance',
    side: 'BUY',
    type: 'MARKET',
    quantity: 2,
    price: 230,
    marketType: 'SPOT',
    executionMode: 'LIVE',
    source: 'MANUAL',
    riskContext: baseRisk,
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BINANCE_API_KEY: 'testkey',
      BINANCE_API_SECRET: 'testsecret',
    },
  });
  assert.equal(binanceSpotUs.approved, false);
  assert.equal(binanceSpotUs.executed, false);
  assert.equal(binanceSpotUs.rejectCode, 'BINANCE_US_EQUITY_REQUIRES_FUTURES');
});

test('Binance tokenized *B stocks (SPCXB, AVGOB, AMDB, TSMB, etc.) map to underlying *USDT perpetuals without touching real crypto BNB', () => {
  assert.equal(mapToNativeSymbol('SPCXB/USDT', 'binance', 'FUTURES'), 'SPCXUSDT');
  assert.equal(mapToNativeSymbol('SPCXB/USDT', 'binance', 'SPOT'), 'SPCXBUSDT');
  assert.equal(mapToNativeSymbol('AVGOB/USDT', 'binance', 'FUTURES'), 'AVGOUSDT');
  assert.equal(mapToNativeSymbol('AVGO.US', 'binance', 'FUTURES'), 'AVGOUSDT');
  assert.equal(mapToNativeSymbol('AMDB/USDT', 'binance', 'FUTURES'), 'AMDUSDT');
  assert.equal(mapToNativeSymbol('TSMB/USDT', 'binance', 'FUTURES'), 'TSMUSDT');
  assert.equal(mapToNativeSymbol('PLTRB/USDT', 'binance', 'FUTURES'), 'PLTRUSDT');
  assert.equal(mapToNativeSymbol('MUB/USDT', 'binance', 'FUTURES'), 'MUUSDT');
  // Legitimate crypto assets ending in B must NOT be stripped
  assert.equal(mapToNativeSymbol('BNB/USDT', 'binance', 'FUTURES'), 'BNBUSDT');
  assert.equal(mapToNativeSymbol('ARB/USDT', 'binance', 'FUTURES'), 'ARBUSDT');
});

test('executeUnifiedOrder dynamically resolves unknown *B tokenized stock to *USDT via Binance Futures exchangeInfo fallback', async () => {
  const sentOrderUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/fapi/v1/exchangeInfo')) {
      return new Response(
        JSON.stringify({
          symbols: [
            {
              symbol: 'NEWSTKUSDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/fapi/v1/leverage') || url.includes('/papi/v1/um/leverage')) {
      return new Response(JSON.stringify({ leverage: 3, symbol: 'NEWSTKUSDT' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/fapi/v1/order') || url.includes('/papi/v1/um/order')) {
      sentOrderUrls.push(url);
      return new Response(
        JSON.stringify({
          orderId: 998877,
          status: 'NEW',
          executedQty: '0',
          avgPrice: '0',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ code: -1, msg: 'unexpected' }), { status: 400 });
  };

  const res = await executeUnifiedOrder({
    symbol: 'NEWSTKB/USDT',
    venueId: 'binance',
    side: 'BUY',
    type: 'LIMIT',
    quantity: 5,
    price: 100.126,
    marketType: 'FUTURES',
    futuresAction: 'OPEN_LONG',
    leverage: 3,
    executionMode: 'LIVE',
    source: 'MANUAL',
    riskContext: {
      accountEquityUsdt: 10000,
      dailyPnlPct: 0,
      positions: [],
      riskConfig: DEFAULT_RISK_CONFIG,
      circuitBreakerTripped: false,
    },
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BINANCE_API_KEY: 'testkey',
      BINANCE_API_SECRET: 'testsecret',
      BINANCE_ACCOUNT_MODE: 'CLASSIC',
    },
    fetchImpl: mockFetch,
  });

  assert.equal(res.approved, true);
  assert.equal(res.executed, true);
  assert.equal(res.nativeSymbol, 'NEWSTKUSDT');
  assert.equal(sentOrderUrls.length, 1);
  assert.ok(sentOrderUrls[0].includes('symbol=NEWSTKUSDT'), 'should submit stripped NEWSTKUSDT contract');
  assert.ok(sentOrderUrls[0].includes('price=100.13'), 'should quantize price using NEWSTKUSDT tickSize 0.01');
});

test('Mainstream US stocks including Broadcom (AVGO.US) are present in default SYMBOLS and radar defaults', async () => {
  const { SYMBOLS } = await import('./marketGenerator.ts');
  const { DEFAULT_RADAR_SYMBOLS } = await import('./radarEngine.ts');
  const catalogSet = new Set(SYMBOLS.map((s) => s.symbol));
  const radarSet = new Set(DEFAULT_RADAR_SYMBOLS);
  for (const sym of ['AVGO.US', 'NVDA.US', 'AAPL.US', 'MSFT.US', 'GOOGL.US', 'AMZN.US', 'META.US', 'TSLA.US', 'AMD.US', 'TSM.US', 'PLTR.US', 'MU.US', 'QQQ.US', 'SPY.US']) {
    assert.ok(catalogSet.has(sym), `${sym} should exist in SYMBOLS catalog`);
    assert.ok(radarSet.has(sym), `${sym} should exist in DEFAULT_RADAR_SYMBOLS`);
  }
});

test('resolveBinanceTokenizedSpotAlternative maps supported .US equities to *B/USDT Spot pairs and rejects unsupported tickers', () => {
  assert.equal(resolveBinanceTokenizedSpotAlternative('GOOGL.US'), 'GOOGLB/USDT');
  assert.equal(resolveBinanceTokenizedSpotAlternative('NVDA.US'), 'NVDAB/USDT');
  assert.equal(resolveBinanceTokenizedSpotAlternative('MU.US'), 'MUB/USDT');
  assert.equal(resolveBinanceTokenizedSpotAlternative('ASML.US'), 'ASMLB/USDT');
  assert.equal(resolveBinanceTokenizedSpotAlternative('BTC/USDT'), null);
  assert.equal(resolveBinanceTokenizedSpotAlternative('00700.HK'), null);
  assert.equal(resolveBinanceTokenizedSpotAlternative('UNKNOWNXYZ.US'), null);
});
