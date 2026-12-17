import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  buildAlpacaSignedRequest,
  buildBinanceSignedRequest,
  buildBybitSignedRequest,
  buildOkxSignedRequest,
  cancelUnifiedOrder,
  evaluateExecutionStatus,
  executeUnifiedOrder,
  fetchBinanceSymbolFilters,
  parseBinanceProxyBaseUrl,
  parseBridgeUrl,
  quantizeToExchangeStep,
  testVenueConnectivity,
} from './liveExecution.ts';
import { DEFAULT_RISK_CONFIG } from '../quant/risk.ts';

test('Binance HMAC-SHA256 signature matches exact specification and routes to official hosts', () => {
  const secret = 'test-binance-secret';
  const req = buildBinanceSignedRequest({
    method: 'POST',
    path: '/api/v3/order',
    queryParams: { symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: 0.05 },
    apiKey: 'bn-key-123',
    apiSecret: secret,
    useTestnet: true,
    timestampMs: 1700000000000,
  });

  assert.ok(req.url.startsWith('https://testnet.binance.vision/api/v3/order?'));
  assert.equal(req.headers['X-MBX-APIKEY'], 'bn-key-123');
  const expectedQuery =
    'symbol=BTCUSDT&side=BUY&type=MARKET&quantity=0.05&recvWindow=5000&timestamp=1700000000000';
  const expectedSig = crypto.createHmac('sha256', secret).update(expectedQuery).digest('hex');
  assert.ok(req.url.endsWith(`&signature=${expectedSig}`));

  const mainnetReq = buildBinanceSignedRequest({
    method: 'GET',
    path: '/api/v3/account',
    queryParams: {},
    apiKey: 'bn-key-123',
    apiSecret: secret,
    useTestnet: false,
    timestampMs: 1700000000000,
  });
  assert.ok(mainnetReq.url.startsWith('https://api.binance.com/api/v3/account?'));
});

test('OKX V5 HMAC-SHA256 Base64 signature and demo header follow spec', () => {
  const secret = 'okx-secret-xyz';
  const bodyObj = { instId: 'BTC-USDT', tdMode: 'cash', side: 'buy', ordType: 'market', sz: '0.1' };
  const ts = '2026-01-01T00:00:00.000Z';
  const req = buildOkxSignedRequest({
    method: 'POST',
    requestPath: '/api/v5/trade/order',
    bodyObj,
    apiKey: 'okx-key',
    apiSecret: secret,
    passphrase: 'okx-pass',
    useDemo: true,
    isoTimestamp: ts,
  });

  assert.equal(req.url, 'https://www.okx.com/api/v5/trade/order');
  assert.equal(req.headers['x-simulated-trading'], '1');
  assert.equal(req.headers['OK-ACCESS-PASSPHRASE'], 'okx-pass');
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${ts}POST/api/v5/trade/order${JSON.stringify(bodyObj)}`)
    .digest('base64');
  assert.equal(req.headers['OK-ACCESS-SIGN'], expected);
});

test('Bybit V5 HMAC-SHA256 hex signature and Alpaca auth headers are valid', () => {
  const bybitReq = buildBybitSignedRequest({
    method: 'POST',
    path: '/v5/order/create',
    bodyObj: { category: 'spot', symbol: 'ETHUSDT', side: 'Buy', orderType: 'Market', qty: '0.5' },
    apiKey: 'bybit-key',
    apiSecret: 'bybit-secret',
    useTestnet: true,
    timestampMs: 1700000005000,
  });
  assert.equal(bybitReq.url, 'https://api-testnet.bybit.com/v5/order/create');
  const bybitExpected = crypto
    .createHmac('sha256', 'bybit-secret')
    .update(`1700000005000bybit-key5000${bybitReq.body}`)
    .digest('hex');
  assert.equal(bybitReq.headers['X-BAPI-SIGN'], bybitExpected);

  const alpacaReq = buildAlpacaSignedRequest({
    method: 'POST',
    path: '/v2/orders',
    bodyObj: { symbol: 'NVDA', qty: '10', side: 'buy', type: 'market', time_in_force: 'day' },
    apiKey: 'alpaca-key',
    apiSecret: 'alpaca-secret',
    usePaper: true,
  });
  assert.equal(alpacaReq.url, 'https://paper-api.alpaca.markets/v2/orders');
  assert.equal(alpacaReq.headers['APCA-API-KEY-ID'], 'alpaca-key');
  assert.equal(alpacaReq.headers['APCA-API-SECRET-KEY'], 'alpaca-secret');
});

test('Live execution safety gates block orders when disarmed, missing keys, or exceeding server cap', async () => {
  const baseRisk = {
    accountEquityUsdt: 100000,
    dailyPnlPct: 0.2,
    positions: [],
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: false,
  };

  // 1. Disarmed live switch
  const disarmed = await executeUnifiedOrder({
    symbol: 'BTC/USDT',
    venueId: 'binance',
    side: 'BUY',
    type: 'MARKET',
    quantity: 0.1,
    price: 50000,
    executionMode: 'LIVE',
    source: 'MANUAL',
    riskContext: baseRisk,
    env: { BINANCE_API_KEY: 'k', BINANCE_API_SECRET: 's', LIVE_TRADING_ENABLED: 'false' },
  });
  assert.equal(disarmed.approved, false);
  assert.equal(disarmed.rejectCode, 'LIVE_TRADING_DISARMED');

  // 2. Armed but missing venue credentials
  const missingCreds = await executeUnifiedOrder({
    symbol: 'BTC/USDT',
    venueId: 'binance',
    side: 'BUY',
    type: 'MARKET',
    quantity: 0.1,
    price: 50000,
    executionMode: 'LIVE',
    source: 'MANUAL',
    riskContext: baseRisk,
    env: { LIVE_TRADING_ENABLED: 'true' },
  });
  assert.equal(missingCreds.approved, false);
  assert.equal(missingCreds.rejectCode, 'MISSING_VENUE_CREDENTIALS');
  assert.deepEqual(missingCreds.missingEnvVars, ['BINANCE_API_KEY', 'BINANCE_API_SECRET']);

  // 3. Armed + configured + mocked Binance testnet fill succeeds with exchangeOrderId
  let calledUrl = '';
  const mockFetch = (async (input: string | URL | Request) => {
    calledUrl = String(input);
    return new Response(
      JSON.stringify({
        orderId: 99887766,
        status: 'FILLED',
        executedQty: '0.1',
        cummulativeQuoteQty: '5010.0',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const filled = await executeUnifiedOrder({
    symbol: 'BTC/USDT',
    venueId: 'binance',
    side: 'BUY',
    type: 'MARKET',
    quantity: 0.1,
    price: 50000,
    executionMode: 'LIVE',
    source: 'MANUAL',
    riskContext: baseRisk,
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BINANCE_API_KEY: 'bn-key',
      BINANCE_API_SECRET: 'bn-secret',
      BINANCE_USE_TESTNET: 'true',
    },
    fetchImpl: mockFetch,
  });
  assert.equal(filled.approved, true);
  assert.equal(filled.executed, true);
  assert.equal(filled.executionChannel, 'TESTNET_API');
  assert.equal(filled.exchangeOrderId, '99887766');
  assert.equal(filled.filledPrice, 50100);
  assert.ok(calledUrl.startsWith('https://testnet.binance.vision/api/v3/order?'));
});

test('Bridge URL validation rejects non-http protocols and evaluates readiness safely', () => {
  assert.equal(parseBridgeUrl('javascript:alert(1)'), null);
  assert.equal(parseBridgeUrl('file:///etc/passwd'), null);
  assert.ok(parseBridgeUrl('http://127.0.0.1:8888') !== null);

  const status = evaluateExecutionStatus({
    LIVE_TRADING_ENABLED: 'true',
    BINANCE_API_KEY: 'abc',
    BINANCE_API_SECRET: 'def',
  });
  assert.equal(status.liveTradingArmed, true);
  assert.equal(status.venues.binance.configured, true);
  assert.equal(status.venues.binance.environment, 'TESTNET');
  assert.equal(status.venues.okx.configured, false);
});

test('Binance connectivity test detects Mainnet key used under default Testnet mode and supports Demo host', async () => {
  const demoStatus = evaluateExecutionStatus({
    BINANCE_API_KEY: ' "demo-key" ',
    BINANCE_API_SECRET: ' "demo-secret" ',
    BINANCE_USE_TESTNET: 'demo',
  });
  assert.equal(demoStatus.venues.binance.configured, true);
  assert.equal(demoStatus.venues.binance.endpointHost, 'demo-api.binance.com (官网模拟盘)');

  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith('https://testnet.binance.vision/')) {
      return new Response(
        JSON.stringify({ code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('https://api.binance.com/')) {
      return new Response(
        JSON.stringify({ canTrade: true, balances: [{ asset: 'USDT', free: '100', locked: '0' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const diag = await testVenueConnectivity(
    'binance',
    { BINANCE_API_KEY: 'mainnet-key', BINANCE_API_SECRET: 'mainnet-sec' },
    mockFetch
  );
  assert.equal(diag.ok, false);
  assert.equal(diag.accountStatus, 'ENV_MISMATCH_MAINNET');
  assert.ok(diag.message.includes('BINANCE_USE_TESTNET=false'));
});

test('Binance static-IP reverse proxy routes signed requests cleanly and blocks metadata SSRF hosts', async () => {
  assert.equal(parseBinanceProxyBaseUrl('http://169.254.169.254/latest'), null);
  assert.equal(parseBinanceProxyBaseUrl('http://metadata.google.internal'), null);
  assert.equal(parseBinanceProxyBaseUrl('http://127.0.0.1:8080'), null);
  assert.equal(parseBinanceProxyBaseUrl('https://relay.example.com/bn/'), 'https://relay.example.com/bn');

  let capturedUrl = '';
  let capturedToken = '';
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    capturedToken = hdrs['X-Proxy-Token'] ?? '';
    return new Response(
      JSON.stringify({ canTrade: true, balances: [{ asset: 'USDT', free: '500', locked: '0' }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const env = {
    BINANCE_API_KEY: 'a'.repeat(64),
    BINANCE_API_SECRET: 'b'.repeat(64),
    BINANCE_USE_TESTNET: 'false',
    BINANCE_API_BASE_URL: 'https://relay.example.com/',
    BINANCE_PROXY_TOKEN: 'relay-secret-token',
  };
  const status = evaluateExecutionStatus(env);
  assert.equal(status.venues.binance.environment, 'MAINNET');
  assert.ok(status.venues.binance.endpointHost.includes('relay.example.com'));

  const res = await testVenueConnectivity('binance', env, mockFetch);
  assert.equal(res.ok, true);
  assert.ok(capturedUrl.startsWith('https://relay.example.com/api/v3/account?'));
  assert.equal(capturedToken, 'relay-secret-token');
});

test('fetchLiveAccountSnapshot computes Binance total equity, spot cash, Simple Earn balance, and tokenized equity USD valuations', async () => {
  const { fetchLiveAccountSnapshot } = await import('./liveExecution.ts');
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/api/v3/account')) {
      return new Response(
        JSON.stringify({
          canTrade: true,
          balances: [
            { asset: 'USDT', free: '250.5', locked: '0' },
            { asset: 'LDUSDT', free: '1000', locked: '0' },
            { asset: 'LDBTC', free: '0.02', locked: '0' },
            { asset: 'GOOGLB', free: '2', locked: '0' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/ticker/price')) {
      return new Response(
        JSON.stringify([{ symbol: 'BTCUSDT', price: '100000' }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('query1.finance.yahoo.com/v8/finance/chart/GOOGL')) {
      return new Response(
        JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: 280 } }] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const snap = await fetchLiveAccountSnapshot(
    'binance',
    {
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_API_BASE_URL: 'https://relay.example.com',
      BINANCE_PROXY_TOKEN: 'tok',
    },
    mockFetch
  );

  assert.equal(snap.ok, true);
  // 250.5 USDT + 1000 LDUSDT + 0.02*100000 LDBTC (2000) + 2*280 GOOGLB (560) = 3810.5
  assert.equal(snap.totalEquityUsd, 3810.5);
  assert.equal(snap.availableCashUsd, 250.5);
  assert.equal(snap.earnUsd, 3000);
  const googlb = snap.balances.find((b) => b.asset === 'GOOGLB');
  assert.equal(googlb?.unitPriceUsd, 280);
  assert.equal(googlb?.usdValue, 560);
  const ldbtc = snap.balances.find((b) => b.asset === 'LDBTC');
  assert.equal(ldbtc?.isEarn, true);
  assert.equal(ldbtc?.usdValue, 2000);
});

test('fetchVenueSymbolTrades fetches signed Binance myTrades via static-IP proxy, falls back USDT -> FDUSD, and computes moving-average cost', async () => {
  const { fetchVenueSymbolTrades } = await import('./liveExecution.ts');
  const seenUrls: string[] = [];
  const seenTokens: string[] = [];

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seenUrls.push(url);
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    seenTokens.push(hdrs['X-Proxy-Token'] ?? '');

    if (url.includes('/api/v3/myTrades') && url.includes('symbol=BTCUSDT')) {
      // Simulate user bought BTC with FDUSD instead of USDT
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/v3/myTrades') && url.includes('symbol=BTCFDUSD')) {
      return new Response(
        JSON.stringify([
          {
            id: 101,
            orderId: 5001,
            price: '60000.00',
            qty: '0.1',
            quoteQty: '6000.00',
            commission: '0',
            commissionAsset: 'FDUSD',
            time: 1710000000000,
            isBuyer: true,
          },
          {
            id: 102,
            orderId: 5002,
            price: '66000.00',
            qty: '0.1',
            quoteQty: '6600.00',
            commission: '0',
            commissionAsset: 'FDUSD',
            time: 1710003600000,
            isBuyer: true,
          },
          {
            id: 103,
            orderId: 5003,
            price: '70000.00',
            qty: '0.05',
            quoteQty: '3500.00',
            commission: '0',
            commissionAsset: 'FDUSD',
            time: 1710007200000,
            isBuyer: false,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const signedReq = buildBinanceSignedRequest({
    method: 'GET',
    path: '/api/v3/myTrades',
    queryParams: { symbol: 'BTCUSDT', limit: 200 },
    apiKey: 'k',
    apiSecret: 's',
    useTestnet: false,
    baseUrlOverride: 'https://relay.example.com',
    proxyToken: 'tok-99',
    timestampMs: 1710000000000,
  });
  assert.ok(signedReq.url.startsWith('https://relay.example.com/api/v3/myTrades?'));
  assert.equal(signedReq.headers['X-Proxy-Token'], 'tok-99');

  const history = await fetchVenueSymbolTrades({
    venueId: 'binance',
    symbol: 'BTC/USDT',
    limit: 200,
    currentPrice: 73000,
    env: {
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_API_BASE_URL: 'https://relay.example.com',
      BINANCE_PROXY_TOKEN: 'tok-99',
    },
    fetchImpl: mockFetch,
  });

  assert.equal(history.ok, true);
  assert.equal(history.nativeSymbol, 'BTCFDUSD');
  assert.equal(history.fills.length, 3);
  assert.deepEqual(
    history.fills.map((f) => f.action),
    ['OPEN', 'ADD', 'REDUCE']
  );
  // Avg cost after 0.1@60k + 0.1@66k = 63000; after 0.05 sell, remaining qty = 0.15, avgCost = 63000
  assert.equal(history.avgCostPrice, 63000);
  assert.equal(history.netPositionQty, 0.15);
  assert.equal(history.realizedPnlUsd, 350);
  assert.ok(seenUrls.some((u) => u.includes('symbol=BTCUSDT')));
  assert.ok(seenUrls.some((u) => u.includes('symbol=BTCFDUSD')));
  assert.ok(seenTokens.every((t) => t === 'tok-99'));
});

test('fetchLiveAccountSnapshot enriches Binance holdings and positions with myTrades cost basis and unrealized PnL', async () => {
  const { fetchLiveAccountSnapshot } = await import('./liveExecution.ts');
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/api/v3/account')) {
      return new Response(
        JSON.stringify({
          canTrade: true,
          balances: [
            { asset: 'USDT', free: '500', locked: '0' },
            { asset: 'LDBTC', free: '0.1', locked: '0' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/ticker/price')) {
      return new Response(
        JSON.stringify([{ symbol: 'BTCUSDT', price: '80000' }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/myTrades') && url.includes('symbol=BTCUSDT')) {
      return new Response(
        JSON.stringify([
          {
            id: 201,
            orderId: 6001,
            price: '60000',
            qty: '0.05',
            quoteQty: '3000',
            commission: '0',
            commissionAsset: 'USDT',
            time: 1710000000000,
            isBuyer: true,
          },
          {
            id: 202,
            orderId: 6002,
            price: '68000',
            qty: '0.05',
            quoteQty: '3400',
            commission: '0',
            commissionAsset: 'USDT',
            time: 1710003600000,
            isBuyer: true,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const snap = await fetchLiveAccountSnapshot(
    'binance',
    {
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_API_BASE_URL: 'https://relay.example.com',
      BINANCE_PROXY_TOKEN: 'tok',
    },
    mockFetch
  );

  assert.equal(snap.ok, true);
  const ldbtc = snap.balances.find((b) => b.asset === 'LDBTC');
  assert.equal(ldbtc?.avgCostUsd, 64000);
  assert.equal(ldbtc?.unrealizedPnlUsd, 1600);
  assert.equal(ldbtc?.unrealizedPnlPct, 25);
  assert.equal(ldbtc?.tradeCount, 2);
  assert.equal(ldbtc?.costSource, 'EXCHANGE_TRADES');

  const btcPos = snap.positions.find((p) => p.symbol === 'BTC/USDT');
  assert.equal(btcPos?.avgEntryPrice, 64000);
  assert.equal(btcPos?.unrealizedPnl, 1600);
});

test('fetchVenueSymbolTrades merges Binance Convert (sapi/v1/convert/tradeFlow) fills with spot myTrades', async () => {
  const { fetchVenueSymbolTrades } = await import('./liveExecution.ts');
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/api/v3/myTrades') && url.includes('symbol=GOOGLBUSDT')) {
      return new Response(
        JSON.stringify([
          {
            id: 301,
            price: '288',
            qty: '8',
            quoteQty: '2304',
            commission: '0',
            commissionAsset: 'USDT',
            time: 1710000000000,
            isBuyer: true,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/sapi/v1/convert/tradeFlow')) {
      return new Response(
        JSON.stringify({
          list: [
            {
              orderId: 'conv-1',
              orderStatus: 'SUCCESS',
              fromAsset: 'USDT',
              fromAmount: '888',
              toAsset: 'GOOGLB',
              toAmount: '3',
              createTime: 1710003600000,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const res = await fetchVenueSymbolTrades({
    venueId: 'binance',
    symbol: 'GOOGLB/USDT',
    limit: 200,
    currentQty: 11,
    currentPrice: 273,
    env: {
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_API_BASE_URL: 'https://relay.example.com',
      BINANCE_PROXY_TOKEN: 'tok',
    },
    fetchImpl: mockFetch,
  });

  assert.equal(res.ok, true);
  assert.equal(res.convertFillCount, 1);
  assert.equal(res.fills.length, 2);
  assert.equal(res.netPositionQty, 11);
  // (2304 + 888) / 11 = 3192 / 11 = 290.18181818
  assert.ok(res.avgCostPrice !== null && Math.abs(res.avgCostPrice - 290.18181818) < 0.001);
});

test('executeUnifiedOrder handles Binance Futures OPEN_SHORT, leverage sync, and automatic -4061 Hedge Mode retry', async () => {
  const calls: { url: string; method: string }[] = [];
  let orderAttempts = 0;

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method });

    if (url.includes('/fapi/v1/leverage')) {
      return new Response(JSON.stringify({ symbol: 'AAPLUSDT', leverage: 5 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/fapi/v1/order')) {
      orderAttempts += 1;
      if (orderAttempts === 1) {
        // Simulate Hedge Mode rejection on One-Way request
        return new Response(
          JSON.stringify({ code: -4061, msg: 'Order\'s position side does not match user\'s setting.' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          orderId: 88112233,
          status: 'FILLED',
          executedQty: '2',
          avgPrice: '340.50',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const res = await executeUnifiedOrder({
    symbol: 'AAPL/USDT:PERP',
    venueId: 'binance',
    side: 'SELL',
    type: 'MARKET',
    quantity: 2,
    price: 340,
    executionMode: 'LIVE',
    source: 'MANUAL',
    marketType: 'FUTURES',
    futuresAction: 'OPEN_SHORT',
    leverage: 5,
    marginMode: 'CROSS',
    riskContext: {
      accountEquityUsdt: 100000,
      dailyPnlPct: 0,
      positions: [],
      riskConfig: DEFAULT_RISK_CONFIG,
      circuitBreakerTripped: false,
    },
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_FUTURES_BASE_URL: 'https://fapi-relay.example.com',
    },
    fetchImpl: mockFetch,
  });

  assert.equal(res.approved, true);
  assert.equal(res.executed, true);
  assert.equal(res.exchangeOrderId, '88112233');
  assert.equal(res.marketType, 'FUTURES');
  assert.equal(res.futuresAction, 'OPEN_SHORT');
  assert.equal(res.leverage, 5);
  assert.equal(res.filledPrice, 340.5);
  assert.equal(orderAttempts, 2);
  assert.ok(calls.some((c) => c.url.startsWith('https://fapi-relay.example.com/fapi/v1/leverage?')));
  const retryCall = calls.filter((c) => c.url.includes('/fapi/v1/order'))[1];
  assert.ok(retryCall.url.includes('positionSide=SHORT'));
  assert.ok(!retryCall.url.includes('reduceOnly=true'));
});

test('executeUnifiedOrder routes OKX SWAP OPEN_SHORT and Bybit Linear CLOSE_SHORT with correct payloads', async () => {
  let okxBody: Record<string, unknown> | null = null;
  let bybitBody: Record<string, unknown> | null = null;

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.includes('okx.com/api/v5/trade/order')) {
      okxBody = body;
      return new Response(JSON.stringify({ code: '0', data: [{ ordId: 'okx-991', sCode: '0', sMsg: '' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('bybit.com/v5/order/create')) {
      bybitBody = body;
      return new Response(JSON.stringify({ retCode: 0, result: { orderId: 'bybit-772' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const baseRisk = {
    accountEquityUsdt: 100000,
    dailyPnlPct: 0,
    positions: [],
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: false,
  };

  const okxRes = await executeUnifiedOrder({
    symbol: 'BTC/USDT',
    venueId: 'okx',
    side: 'SELL',
    type: 'MARKET',
    quantity: 0.05,
    price: 90000,
    executionMode: 'LIVE',
    source: 'MANUAL',
    marketType: 'FUTURES',
    futuresAction: 'OPEN_SHORT',
    leverage: 3,
    marginMode: 'CROSS',
    riskContext: baseRisk,
    env: {
      LIVE_TRADING_ENABLED: 'true',
      OKX_API_KEY: 'okx-k',
      OKX_API_SECRET: 'okx-s',
      OKX_PASSPHRASE: 'okx-p',
      OKX_USE_DEMO: 'true',
    },
    fetchImpl: mockFetch,
  });
  assert.equal(okxRes.executed, true);
  assert.equal((okxBody as Record<string, unknown> | null)?.instId, 'BTC-USDT-SWAP');
  assert.equal((okxBody as Record<string, unknown> | null)?.tdMode, 'cross');
  assert.equal((okxBody as Record<string, unknown> | null)?.side, 'sell');

  const bybitRes = await executeUnifiedOrder({
    symbol: 'ETH/USDT:PERP',
    venueId: 'bybit',
    side: 'BUY',
    type: 'MARKET',
    quantity: 1,
    price: 3000,
    executionMode: 'LIVE',
    source: 'MANUAL',
    marketType: 'FUTURES',
    futuresAction: 'CLOSE_SHORT',
    leverage: 3,
    reduceOnly: true,
    riskContext: baseRisk,
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BYBIT_API_KEY: 'bybit-k',
      BYBIT_API_SECRET: 'bybit-s',
      BYBIT_USE_TESTNET: 'true',
    },
    fetchImpl: mockFetch,
  });
  assert.equal(bybitRes.executed, true);
  assert.equal((bybitBody as Record<string, unknown> | null)?.category, 'linear');
  assert.equal((bybitBody as Record<string, unknown> | null)?.symbol, 'ETHUSDT');
  assert.equal((bybitBody as Record<string, unknown> | null)?.reduceOnly, true);
});

test('fetchLiveAccountSnapshot syncs Binance Futures short positions from /fapi/v2/positionRisk', async () => {
  const { fetchLiveAccountSnapshot } = await import('./liveExecution.ts');
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/api/v3/account')) {
      return new Response(
        JSON.stringify({ canTrade: true, balances: [{ asset: 'USDT', free: '1000', locked: '0' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/ticker/price')) {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/fapi/v2/positionRisk')) {
      return new Response(
        JSON.stringify([
          {
            symbol: 'AAPLUSDT',
            positionAmt: '-2.5',
            entryPrice: '345.0',
            markPrice: '335.0',
            unRealizedProfit: '25.0',
            leverage: '5',
            liquidationPrice: '410.0',
            marginType: 'cross',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const snap = await fetchLiveAccountSnapshot(
    'binance',
    {
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_API_BASE_URL: 'https://relay.example.com',
      BINANCE_FUTURES_BASE_URL: 'https://fapi-relay.example.com',
    },
    mockFetch
  );

  assert.equal(snap.ok, true);
  const aaplShort = snap.positions.find((p) => p.symbol === 'AAPL/USDT:PERP');
  assert.ok(aaplShort, 'Expected AAPL/USDT:PERP short position from Binance Futures');
  assert.equal(aaplShort.side, 'SHORT');
  assert.equal(aaplShort.marketType, 'FUTURES');
  assert.equal(aaplShort.quantity, 2.5);
  assert.equal(aaplShort.leverage, 5);
  assert.equal(aaplShort.unrealizedPnl, 25);
});

test('Paper LIMIT order below market rests as OPEN and invalid TP/SL direction is rejected', async () => {
  const baseRisk = {
    accountEquityUsdt: 100000,
    dailyPnlPct: 0,
    positions: [],
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: false,
  };

  // Resting limit buy below current market price -> status OPEN, fee 0
  const resting = await executeUnifiedOrder({
    symbol: 'BTC/USDT',
    venueId: 'paper',
    side: 'BUY',
    type: 'LIMIT',
    quantity: 0.1,
    price: 85000,
    referenceMarketPrice: 90000,
    takeProfitPrice: 92000,
    stopLossPrice: 82000,
    executionMode: 'PAPER',
    source: 'MANUAL',
    riskContext: baseRisk,
    env: {},
  });
  assert.equal(resting.approved, true);
  assert.equal(resting.status, 'OPEN');
  assert.equal(resting.fee, 0);
  assert.equal(resting.takeProfitPrice, 92000);
  assert.equal(resting.stopLossPrice, 82000);

  // Invalid LONG TP below entry price -> rejected with INVALID_TP_SL
  const invalidTp = await executeUnifiedOrder({
    symbol: 'BTC/USDT',
    venueId: 'paper',
    side: 'BUY',
    type: 'MARKET',
    quantity: 0.1,
    price: 90000,
    takeProfitPrice: 88000,
    executionMode: 'PAPER',
    source: 'MANUAL',
    riskContext: baseRisk,
    env: {},
  });
  assert.equal(invalidTp.approved, false);
  assert.equal(invalidTp.rejectCode, 'INVALID_TP_SL');
});

test('Binance Futures attaches TAKE_PROFIT_MARKET and STOP_MARKET Algo orders and OKX/Bybit attach native TP/SL', async () => {
  const fapiOrderUrls: string[] = [];
  const fapiAlgoUrls: string[] = [];
  let okxPayload: Record<string, unknown> | null = null;
  let bybitPayload: Record<string, unknown> | null = null;

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/fapi/v1/leverage')) {
      return new Response(JSON.stringify({ leverage: 3 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/fapi/v1/algoOrder')) {
      fapiAlgoUrls.push(url);
      return new Response(
        JSON.stringify({
          algoId: 9001 + fapiAlgoUrls.length,
          algoStatus: 'NEW',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/fapi/v1/order')) {
      fapiOrderUrls.push(url);
      return new Response(
        JSON.stringify({
          orderId: 9000 + fapiOrderUrls.length,
          status: 'FILLED',
          executedQty: '0.1',
          avgPrice: '90000',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('okx.com/api/v5/trade/order')) {
      okxPayload = init?.body ? JSON.parse(String(init.body)) : {};
      return new Response(JSON.stringify({ code: '0', data: [{ ordId: 'okx-tpsl-1', sCode: '0' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('bybit.com/v5/order/create')) {
      bybitPayload = init?.body ? JSON.parse(String(init.body)) : {};
      return new Response(JSON.stringify({ retCode: 0, result: { orderId: 'bybit-tpsl-1' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const baseRisk = {
    accountEquityUsdt: 100000,
    dailyPnlPct: 0,
    positions: [],
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: false,
  };

  const bnRes = await executeUnifiedOrder({
    symbol: 'BTC/USDT:PERP',
    venueId: 'binance',
    side: 'BUY',
    type: 'MARKET',
    quantity: 0.1,
    price: 90000,
    takeProfitPrice: 95000,
    stopLossPrice: 87000,
    executionMode: 'LIVE',
    source: 'MANUAL',
    marketType: 'FUTURES',
    futuresAction: 'OPEN_LONG',
    leverage: 3,
    planStorePath: '/tmp/qd-test-fapi-algo-1.json',
    riskContext: baseRisk,
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_FUTURES_BASE_URL: 'https://fapi-relay.example.com',
    },
    fetchImpl: mockFetch,
  });
  assert.equal(bnRes.executed, true);
  assert.equal(fapiOrderUrls.length, 1);
  assert.equal(fapiAlgoUrls.length, 2);
  assert.ok(fapiAlgoUrls.some((u) => u.includes('algoType=CONDITIONAL') && u.includes('type=TAKE_PROFIT_MARKET') && u.includes('triggerPrice=95000')));
  assert.ok(fapiAlgoUrls.some((u) => u.includes('algoType=CONDITIONAL') && u.includes('type=STOP_MARKET') && u.includes('triggerPrice=87000')));
  assert.equal(bnRes.takeProfitOrderId, '9002');
  assert.equal(bnRes.stopLossOrderId, '9003');
  assert.equal(bnRes.protectionVerified, true);

  const okxRes = await executeUnifiedOrder({
    symbol: 'BTC/USDT',
    venueId: 'okx',
    side: 'SELL',
    type: 'MARKET',
    quantity: 0.05,
    price: 90000,
    takeProfitPrice: 85000,
    stopLossPrice: 93000,
    executionMode: 'LIVE',
    source: 'MANUAL',
    marketType: 'FUTURES',
    futuresAction: 'OPEN_SHORT',
    leverage: 3,
    riskContext: baseRisk,
    env: {
      LIVE_TRADING_ENABLED: 'true',
      OKX_API_KEY: 'okx-k',
      OKX_API_SECRET: 'okx-s',
      OKX_PASSPHRASE: 'okx-p',
      OKX_USE_DEMO: 'true',
    },
    fetchImpl: mockFetch,
  });
  assert.equal(okxRes.executed, true);
  const attach = (okxPayload as { attachAlgoOrds?: Array<{ tpTriggerPx?: string; slTriggerPx?: string }> } | null)
    ?.attachAlgoOrds;
  assert.ok(Array.isArray(attach) && attach.length === 1);
  assert.equal(Number(attach[0].tpTriggerPx), 85000);
  assert.equal(Number(attach[0].slTriggerPx), 93000);

  const bybitRes = await executeUnifiedOrder({
    symbol: 'ETH/USDT:PERP',
    venueId: 'bybit',
    side: 'BUY',
    type: 'MARKET',
    quantity: 1,
    price: 3000,
    takeProfitPrice: 3300,
    stopLossPrice: 2850,
    executionMode: 'LIVE',
    source: 'MANUAL',
    marketType: 'FUTURES',
    futuresAction: 'OPEN_LONG',
    leverage: 3,
    riskContext: baseRisk,
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BYBIT_API_KEY: 'bybit-k',
      BYBIT_API_SECRET: 'bybit-s',
      BYBIT_USE_TESTNET: 'true',
    },
    fetchImpl: mockFetch,
  });
  assert.equal(bybitRes.executed, true);
  assert.equal(Number((bybitPayload as Record<string, unknown> | null)?.takeProfit), 3300);
  assert.equal(Number((bybitPayload as Record<string, unknown> | null)?.stopLoss), 2850);
});

test('fetchLiveAccountSnapshot syncs Binance USD-M Futures /fapi/v2/account available balance into totalEquityUsd', async () => {
  const { fetchLiveAccountSnapshot } = await import('./liveExecution.ts');
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/api/v3/account')) {
      return new Response(
        JSON.stringify({ canTrade: true, balances: [{ asset: 'USDT', free: '12.5', locked: '0' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/fapi/v2/account')) {
      return new Response(
        JSON.stringify({
          availableBalance: '320.45',
          totalWalletBalance: '350.00',
          totalUnrealizedProfit: '15.20',
          totalMarginBalance: '365.20',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/fapi/v2/positionRisk')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/v3/ticker/price')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const snap = await fetchLiveAccountSnapshot(
    'binance',
    {
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
    },
    mockFetch
  );

  assert.equal(snap.ok, true);
  assert.equal(snap.availableCashUsd, 12.5);
  assert.equal(snap.futuresAvailableUsd, 320.45);
  assert.equal(snap.futuresWalletBalanceUsd, 350);
  assert.equal(snap.futuresUnrealizedPnlUsd, 15.2);
  // Spot 12.5 + Futures MarginBalance 365.2 = 377.7
  assert.equal(snap.totalEquityUsd, 377.7);
});

test('executeVenueWalletTransfer enforces LIVE_TRADING_ENABLED gate, signs /sapi/v1/asset/transfer, and surfaces -2015 permission hints', async () => {
  const { executeVenueWalletTransfer } = await import('./liveExecution.ts');

  const disarmed = await executeVenueWalletTransfer({
    venueId: 'binance',
    direction: 'MAIN_UMFUTURE',
    asset: 'USDT',
    amount: 50,
    env: {
      LIVE_TRADING_ENABLED: 'false',
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
    },
  });
  assert.equal(disarmed.ok, false);
  assert.deepEqual(disarmed.missingEnvVars, ['LIVE_TRADING_ENABLED']);

  let calledUrl = '';
  let calledMethod = '';
  const okFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calledUrl = String(input);
    calledMethod = init?.method ?? 'GET';
    return new Response(JSON.stringify({ tranId: 99887766 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const res = await executeVenueWalletTransfer({
    venueId: 'binance',
    direction: 'MAIN_UMFUTURE',
    asset: 'usdt',
    amount: 120.5,
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_API_BASE_URL: 'https://relay.example.com',
      BINANCE_PROXY_TOKEN: 'tok',
    },
    fetchImpl: okFetch,
  });
  assert.equal(res.ok, true);
  assert.equal(res.tranId, '99887766');
  assert.equal(calledMethod, 'POST');
  assert.ok(calledUrl.startsWith('https://relay.example.com/sapi/v1/asset/transfer?'));
  assert.ok(calledUrl.includes('type=MAIN_UMFUTURE'));
  assert.ok(calledUrl.includes('asset=USDT'));
  assert.ok(calledUrl.includes('amount=120.5'));

  const errFetch = (async () =>
    new Response(JSON.stringify({ code: -2015, msg: 'Invalid API-key, IP, or permissions for action' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  const denied = await executeVenueWalletTransfer({
    venueId: 'binance',
    direction: 'UMFUTURE_MAIN',
    asset: 'USDT',
    amount: 20,
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
    },
    fetchImpl: errFetch,
  });
  assert.equal(denied.ok, false);
  assert.match(denied.message, /允许万向划转/);
});

test('fetchLiveAccountSnapshot syncs Binance Portfolio Margin (PAPI) equity, balances, uniMMR, and UM positions', async () => {
  const { fetchLiveAccountSnapshot } = await import('./liveExecution.ts');
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/api/v3/account')) {
      return new Response(
        JSON.stringify({ canTrade: true, balances: [{ asset: 'USDT', free: '100.00', locked: '0' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/papi/v1/account')) {
      return new Response(
        JSON.stringify({
          uniMMR: '18.42',
          accountEquity: '3280.50',
          actualEquity: '3250.00',
          accountInitialMargin: '250.00',
          totalAvailableBalance: '3000.00',
          accountStatus: 'NORMAL',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/papi/v1/balance')) {
      return new Response(
        JSON.stringify([
          {
            asset: 'USDT',
            totalWalletBalance: '3220.00',
            umWalletBalance: '3220.00',
            umUnrealizedPNL: '60.50',
            crossMarginFree: '0',
            crossMarginLocked: '0',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/papi/v1/um/positionRisk')) {
      return new Response(
        JSON.stringify([
          {
            symbol: 'ETHUSDT',
            positionAmt: '-2.5',
            entryPrice: '2100.00',
            markPrice: '2075.80',
            unRealizedProfit: '60.50',
            liquidationPrice: '3100.00',
            leverage: '5',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/ticker/price')) {
      return new Response(JSON.stringify([{ symbol: 'ETHUSDT', price: '2075.80' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const snap = await fetchLiveAccountSnapshot(
    'binance',
    {
      BINANCE_API_KEY: 'p'.repeat(64),
      BINANCE_API_SECRET: 'q'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
    },
    mockFetch
  );

  assert.equal(snap.ok, true);
  assert.equal(snap.futuresAccountMode, 'PORTFOLIO_MARGIN');
  assert.equal(snap.futuresSyncStatus, 'OK');
  assert.equal(snap.portfolioMarginUniMMR, 18.42);
  assert.equal(snap.futuresAvailableUsd, 3000);
  assert.equal(snap.futuresWalletBalanceUsd, 3280.5);
  assert.equal(snap.futuresUnrealizedPnlUsd, 60.5);
  assert.equal(snap.totalEquityUsd, 3380.5);
  assert.equal(snap.positions.length, 1);
  assert.equal(snap.positions[0].symbol, 'ETH/USDT:PERP');
  assert.equal(snap.positions[0].side, 'SHORT');
});

test('fetchLiveAccountSnapshot falls back to SAPI wallet/balance & portfolio/account on Spot proxy when PAPI/FAPI return -2015', async () => {
  const { fetchLiveAccountSnapshot } = await import('./liveExecution.ts');
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/api/v3/account')) {
      return new Response(
        JSON.stringify({ canTrade: true, balances: [{ asset: 'LDUSDT', free: '236.19', locked: '0' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/papi/') || url.includes('/fapi/')) {
      return new Response(JSON.stringify({ code: -2015, msg: 'Invalid API-key, IP, or permissions' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/sapi/v1/asset/wallet/balance')) {
      return new Response(
        JSON.stringify([
          { activate: true, balance: '236.19', walletName: 'Spot' },
          { activate: true, balance: '3412.80', walletName: 'Portfolio Margin' },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/sapi/v1/portfolio/account')) {
      return new Response(
        JSON.stringify({
          uniMMR: '22.50',
          accountEquity: '3412.80',
          actualEquity: '3412.80',
          accountInitialMargin: '312.80',
          accountStatus: 'NORMAL',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/ticker/price')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const snap = await fetchLiveAccountSnapshot(
    'binance',
    {
      BINANCE_API_KEY: 's'.repeat(64),
      BINANCE_API_SECRET: 't'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_API_BASE_URL: 'https://spot-proxy.example.com',
      BINANCE_PROXY_TOKEN: 'secret-tok',
    },
    mockFetch
  );

  assert.equal(snap.ok, true);
  assert.equal(snap.futuresAccountMode, 'PORTFOLIO_MARGIN');
  assert.equal(snap.futuresSyncStatus, 'OK');
  assert.equal(snap.futuresWalletBalanceUsd, 3412.8);
  assert.equal(snap.futuresAvailableUsd, 3100);
  assert.equal(snap.totalEquityUsd, 3648.99);
  assert.equal(snap.portfolioMarginUniMMR, 22.5);
});

test('executeUnifiedOrder routes Binance Portfolio Margin UM orders and conditional TP/SL via /papi/v1/um/*', async () => {
  const calledUrls: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calledUrls.push(url);
    if (url.includes('/papi/v1/um/leverage')) {
      return new Response(JSON.stringify({ leverage: 3, symbol: 'BTCUSDT' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/papi/v1/um/order')) {
      return new Response(
        JSON.stringify({ orderId: 778899, status: 'FILLED', executedQty: '0.01', avgPrice: '48000' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/papi/v1/um/algo/order')) {
      return new Response(JSON.stringify({ algoId: 556677, algoStatus: 'NEW' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const res = await executeUnifiedOrder({
    symbol: 'BTC/USDT:PERP',
    venueId: 'binance',
    side: 'SELL',
    type: 'MARKET',
    quantity: 0.01,
    price: 48000,
    takeProfitPrice: 46000,
    stopLossPrice: 49200,
    executionMode: 'LIVE',
    source: 'MANUAL',
    marketType: 'FUTURES',
    futuresAction: 'OPEN_SHORT',
    leverage: 3,
    planStorePath: '/tmp/qd-test-papi-algo-1.json',
    riskContext: {
      accountEquityUsdt: 100000,
      dailyPnlPct: 0,
      positions: [],
      riskConfig: {
        maxPositionPct: 30,
        maxOrderNotionalUsdt: 25000,
        maxDailyDrawdownPct: 5,
        maxOpenPositions: 10,
        defaultStopLossPct: 2,
        defaultTakeProfitPct: 5,
      },
      circuitBreakerTripped: false,
    },
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BINANCE_API_KEY: 'u'.repeat(64),
      BINANCE_API_SECRET: 'v'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
      BINANCE_PAPI_BASE_URL: 'https://papi-relay.example.com',
      BINANCE_PROXY_TOKEN: 'ptok',
    },
    fetchImpl: mockFetch,
  });

  assert.equal(res.executed, true);
  assert.equal(res.exchangeOrderId, '778899');
  assert.equal(res.takeProfitOrderId, '556677');
  assert.equal(res.stopLossOrderId, '556677');
  assert.equal(res.protectionVerified, true);
  assert.ok(calledUrls.some((u) => u.startsWith('https://papi-relay.example.com/papi/v1/um/order?')));
  assert.ok(
    calledUrls.some(
      (u) =>
        u.startsWith('https://papi-relay.example.com/papi/v1/um/algo/order?') &&
        u.includes('algoType=CONDITIONAL') &&
        u.includes('type=STOP_MARKET')
    )
  );
  assert.match(res.message, /统一账户合约/);
});

test('cancelUnifiedOrder reconciles Binance -2011 Unknown order sent via GET order query to FILLED or CANCELED', async () => {
  const env = {
    LIVE_TRADING_ENABLED: 'true',
    BINANCE_API_KEY: 'a'.repeat(64),
    BINANCE_API_SECRET: 'b'.repeat(64),
    BINANCE_USE_TESTNET: 'false',
    BINANCE_API_BASE_URL: 'https://spot-relay.example.com',
  };

  // Case 1: Order already FILLED on Binance
  const mockFetchFilled: typeof fetch = async (_input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'DELETE') {
      return new Response(JSON.stringify({ code: -2011, msg: 'Unknown order sent.' }), { status: 400 });
    }
    return new Response(JSON.stringify({ orderId: 93374867, status: 'FILLED' }), { status: 200 });
  };
  const filledRes = await cancelUnifiedOrder({
    venueId: 'binance',
    symbol: 'GOOGLB/USDT',
    exchangeOrderId: '93374867',
    marketType: 'SPOT',
    env,
    fetchImpl: mockFetchFilled,
  });
  assert.equal(filledRes.ok, true);
  assert.equal(filledRes.alreadyClosed, true);
  assert.equal(filledRes.resolvedStatus, 'FILLED');

  // Case 2: Order already CANCELED on Binance
  const mockFetchCanceled: typeof fetch = async (_input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'DELETE') {
      return new Response(JSON.stringify({ code: -2011, msg: 'Unknown order sent.' }), { status: 400 });
    }
    return new Response(JSON.stringify({ orderId: 93374867, status: 'CANCELED' }), { status: 200 });
  };
  const canceledRes = await cancelUnifiedOrder({
    venueId: 'binance',
    symbol: 'GOOGLB/USDT',
    exchangeOrderId: '93374867',
    marketType: 'SPOT',
    env,
    fetchImpl: mockFetchCanceled,
  });
  assert.equal(canceledRes.ok, true);
  assert.equal(canceledRes.alreadyClosed, true);
  assert.equal(canceledRes.resolvedStatus, 'CANCELED');
});

test('quantizeToExchangeStep and Binance Futures/PAPI order alignment quantize BTCUSDT price & stopPrice to tickSize 0.1', async () => {
  assert.equal(quantizeToExchangeStep(47073.54, '0.10', 2, 'ROUND'), '47073.5');
  assert.equal(quantizeToExchangeStep(48802.37, '0.10', 2, 'ROUND'), '48802.4');
  assert.equal(quantizeToExchangeStep(0.0854, '0.001000', 4, 'FLOOR'), '0.085');

  // Verify live exchangeInfo parser caches custom tickSize/stepSize
  const parsedSpec = await fetchBinanceSymbolFilters({
    marketType: 'FUTURES',
    nativeSymbol: 'TESTTICKUSDT',
    useTestnet: false,
    forceRefresh: true,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          symbols: [
            {
              symbol: 'TESTTICKUSDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.05' },
                { filterType: 'LOT_SIZE', stepSize: '0.1' },
              ],
            },
          ],
        }),
        { status: 200 }
      ),
  });
  assert.deepEqual(parsedSpec, { tickSize: '0.05', stepSize: '0.1' });
  assert.equal(quantizeToExchangeStep(12.34, parsedSpec?.tickSize, 2, 'ROUND'), '12.35');

  // Verify PAPI BTCUSDT LIMIT order + TP/SL conditional orders quantize 2-decimal prices to 0.1 tickSize
  const capturedUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    capturedUrls.push(url);
    if (url.includes('/papi/v1/um/leverage')) {
      return new Response(JSON.stringify({ leverage: 3 }), { status: 200 });
    }
    if (url.includes('/papi/v1/um/algo/order')) {
      return new Response(JSON.stringify({ algoId: 77881, algoStatus: 'NEW' }), { status: 200 });
    }
    if (url.includes('/papi/v1/um/order')) {
      return new Response(
        JSON.stringify({ orderId: 991122, status: 'NEW', executedQty: '0' }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ code: -2015, msg: 'Portfolio Margin required' }), {
      status: 401,
    });
  };

  const res = await executeUnifiedOrder({
    venueId: 'binance',
    symbol: 'BTC/USDT:PERP',
    side: 'BUY',
    marketType: 'FUTURES',
    futuresAction: 'OPEN_LONG',
    leverage: 3,
    type: 'LIMIT',
    quantity: 0.085,
    price: 47073.54,
    takeProfitPrice: 48802.37,
    stopLossPrice: 46326.97,
    executionMode: 'LIVE',
    source: 'MANUAL',
    planStorePath: '/tmp/qd-test-papi-algo-2.json',
    riskContext: {
      accountEquityUsdt: 10000,
      dailyPnlPct: 0,
      positions: [],
      riskConfig: DEFAULT_RISK_CONFIG,
      circuitBreakerTripped: false,
    },
    env: {
      LIVE_TRADING_ENABLED: 'true',
      BINANCE_USE_TESTNET: 'false',
      BINANCE_API_KEY: 'k'.repeat(64),
      BINANCE_API_SECRET: 's'.repeat(64),
      BINANCE_PAPI_BASE_URL: 'https://papi-relay.example.com',
      SERVER_MAX_LIVE_NOTIONAL_USD: '50000',
    },
    fetchImpl: mockFetch,
  });

  assert.equal(res.approved, true);
  assert.equal(res.executed, true);
  const orderUrl = capturedUrls.find((u) => u.includes('/papi/v1/um/order?')) ?? '';
  assert.ok(orderUrl.includes('price=47073.5&'), `Expected BTCUSDT limit price quantized to 47073.5, got ${orderUrl}`);
  assert.ok(orderUrl.includes('quantity=0.085&'), `Expected BTCUSDT qty quantized to 0.085, got ${orderUrl}`);
  const condUrls = capturedUrls.filter((u) => u.includes('/papi/v1/um/algo/order?'));
  assert.equal(condUrls.length, 2);
  assert.ok(condUrls.some((u) => u.includes('triggerPrice=48802.4&')), `Expected TP triggerPrice quantized to 48802.4`);
  assert.ok(condUrls.some((u) => u.includes('triggerPrice=46327.0&')), `Expected SL triggerPrice quantized to 46327.0`);
  // Split-TP compatibility: protective orders use exact quantity + reduceOnly=true rather than closePosition=true
  assert.ok(
    condUrls.every((u) => u.includes('algoType=CONDITIONAL&') && u.includes('quantity=0.085&') && u.includes('reduceOnly=true&') && !u.includes('closePosition=true')),
    `Expected protective Algo orders to send algoType=CONDITIONAL + quantity + reduceOnly=true without closePosition=true, got ${condUrls.join(' | ')}`
  );
});

test('fetchLiveAccountSnapshot syncs Binance PAPI and Spot openOrders and sets openOrdersSynced=true', async () => {
  const { fetchLiveAccountSnapshot } = await import('./liveExecution.ts');
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/api/v3/account')) {
      return new Response(
        JSON.stringify({ canTrade: true, balances: [{ asset: 'USDT', free: '100', locked: '0' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/openOrders')) {
      return new Response(
        JSON.stringify([
          {
            orderId: 93374867,
            symbol: 'GOOGLBUSDT',
            side: 'SELL',
            type: 'LIMIT',
            price: '271.30',
            origQty: '0.31',
            executedQty: '0',
            status: 'NEW',
            time: 1765600000000,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/papi/v1/account')) {
      return new Response(
        JSON.stringify({
          uniMMR: '99.9',
          accountEquity: '3672.38',
          actualEquity: '3672.38',
          accountInitialMargin: '0',
          totalAvailableBalance: '3672.38',
          accountStatus: 'NORMAL',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/papi/v1/balance')) {
      return new Response(
        JSON.stringify([{ asset: 'USDT', totalWalletBalance: '3672.38', umWalletBalance: '3672.38', umUnrealizedPNL: '0' }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/papi/v1/um/positionRisk')) {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/papi/v1/um/openOrders')) {
      return new Response(
        JSON.stringify([
          {
            orderId: 88220011,
            symbol: 'SOLUSDT',
            side: 'SELL',
            type: 'LIMIT',
            price: '59.33',
            origQty: '15.32',
            executedQty: '0',
            status: 'NEW',
            reduceOnly: false,
            time: 1765600100000,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/ticker/price')) {
      return new Response(JSON.stringify([{ symbol: 'SOLUSDT', price: '58.50' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const snap = await fetchLiveAccountSnapshot(
    'binance',
    {
      BINANCE_API_KEY: 'a'.repeat(64),
      BINANCE_API_SECRET: 'b'.repeat(64),
      BINANCE_USE_TESTNET: 'false',
    },
    mockFetch
  );

  assert.equal(snap.ok, true);
  assert.equal(snap.openOrdersSynced, true);
  assert.equal(snap.openOrders?.length, 2);
  const spotOrd = snap.openOrders?.find((o) => o.exchangeOrderId === '93374867');
  assert.equal(spotOrd?.marketType, 'SPOT');
  assert.equal(spotOrd?.symbol, 'GOOGLB/USDT');
  const futOrd = snap.openOrders?.find((o) => o.exchangeOrderId === '88220011');
  assert.equal(futOrd?.marketType, 'FUTURES');
  assert.equal(futOrd?.symbol, 'SOL/USDT:PERP');
  assert.equal(futOrd?.quantity, 15.32);
  assert.equal(futOrd?.price, 59.33);
});

test('validateOrderRisk futures leverage rejection includes position + open orders + new order notional breakdown', async () => {
  const { validateOrderRisk } = await import('../quant/risk.ts');
  const decision = validateOrderRisk({
    order: {
      symbol: 'SOL/USDT:PERP',
      exchange: 'binance',
      side: 'SELL',
      type: 'LIMIT',
      quantity: 30,
      price: 60,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_SHORT',
      leverage: 1,
      source: 'MANUAL',
    },
    accountEquityUsdt: 4000,
    dailyPnlPct: 0,
    positions: [],
    riskConfig: { ...DEFAULT_RISK_CONFIG, maxEffectiveLeverage: 3 },
    circuitBreakerTripped: false,
    openOrders: [
      {
        id: 'ghost-1',
        symbol: 'BTC/USDT:PERP',
        exchange: 'binance',
        nativeSymbol: 'BTCUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marketType: 'FUTURES',
        futuresAction: 'OPEN_LONG',
        quantity: 0.3,
        price: 50000,
        notionalUsdt: 15000,
        feeUsdt: 0,
        status: 'OPEN',
        timestamp: Date.now(),
        source: 'MANUAL',
      },
    ],
  });

  assert.equal(decision.approved, false);
  assert.equal(decision.code, 'MAX_FUTURES_LEVERAGE_EXCEEDED');
  assert.match(decision.reason, /未成交挂单 \$15000 \+ 本单 \$1800/);
});




