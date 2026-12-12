import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVenueCatalog,
  getCompatibleVenuesForSymbol,
  isBinanceTradFiUsSymbol,
  mapToNativeSymbol,
  normalizeVenueOrder,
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
