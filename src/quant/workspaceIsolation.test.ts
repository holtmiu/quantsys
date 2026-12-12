import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPaperSandboxResetPatch,
  buildWorkspaceHeldSymbolSet,
  filterAdaptersForWorkspace,
  filterOrdersForWorkspace,
  resolveWorkspaceAccountEquityUsd,
  resolveWorkspaceEffectiveVenue,
  validateWorkspaceOrderBoundary,
} from './workspaceIsolation';
import type { ExchangeAdapterInfo, ExecutionStatusPayload, LiveAccountSnapshot, OrderRecord } from './types';

const SAMPLE_ADAPTERS: ExchangeAdapterInfo[] = [
  {
    id: 'paper',
    name: '统一模拟撮合引擎 (Paper)',
    category: 'SIMULATED',
    protocol: 'SIM',
    adapterDriver: 'PaperEngine',
    mode: 'SIMULATED',
    envKeyName: '',
    makerFeeBps: 2,
    takerFeeBps: 4,
    stampDutySellBps: 0,
    lotSizeRule: '0.001',
    settlementRule: 'T+0',
    tradingSession: '24/7',
    rateLimitPerMin: 600,
    supportedAssetClasses: ['CRYPTO', 'US_HK_EQUITY', 'CN_ASHARE_FUTURES'],
    supportedMarkets: ['SPOT', 'FUTURES'],
    wsEndpoint: 'local://paper',
    restEndpoint: 'local://paper',
    abstractionNotes: 'Local simulation',
  },
  {
    id: 'binance',
    name: 'Binance 币安',
    category: 'CRYPTO_EXCHANGE',
    protocol: 'REST/WS',
    adapterDriver: 'BinanceRest',
    mode: 'LIVE_CONFIGURED',
    envKeyName: 'BINANCE_API_KEY',
    makerFeeBps: 2,
    takerFeeBps: 4,
    stampDutySellBps: 0,
    lotSizeRule: '0.001',
    settlementRule: 'T+0',
    tradingSession: '24/7',
    rateLimitPerMin: 1200,
    supportedAssetClasses: ['CRYPTO', 'US_HK_EQUITY'],
    supportedMarkets: ['SPOT', 'FUTURES'],
    wsEndpoint: 'wss://stream.binance.com',
    restEndpoint: 'https://api.binance.com',
    abstractionNotes: 'Binance',
  },
  {
    id: 'okx',
    name: 'OKX 欧易',
    category: 'CRYPTO_EXCHANGE',
    protocol: 'REST/WS',
    adapterDriver: 'OkxRest',
    mode: 'ENV_UNCONFIGURED',
    envKeyName: 'OKX_API_KEY',
    makerFeeBps: 2,
    takerFeeBps: 5,
    stampDutySellBps: 0,
    lotSizeRule: '0.001',
    settlementRule: 'T+0',
    tradingSession: '24/7',
    rateLimitPerMin: 600,
    supportedAssetClasses: ['CRYPTO'],
    supportedMarkets: ['SPOT', 'FUTURES'],
    wsEndpoint: 'wss://ws.okx.com',
    restEndpoint: 'https://www.okx.com',
    abstractionNotes: 'OKX',
  },
];

const SAMPLE_STATUS = {
  liveTradingArmed: true,
  serverTime: 1700000000,
  venues: {
    paper: {
      venueId: 'paper',
      configured: true,
      environment: 'PAPER',
      endpointHost: 'local-sim',
      missingEnvVars: [],
      liveReady: false,
    },
    binance: {
      venueId: 'binance',
      configured: true,
      environment: 'MAINNET',
      endpointHost: 'api.binance.com',
      missingEnvVars: [],
      liveReady: true,
    },
    okx: {
      venueId: 'okx',
      configured: false,
      environment: 'MAINNET',
      endpointHost: 'www.okx.com',
      missingEnvVars: ['OKX_API_KEY'],
      liveReady: false,
    },
  },
} as unknown as ExecutionStatusPayload;

test('filterAdaptersForWorkspace strictly separates LIVE venues and PAPER engine', () => {
  const liveOnly = filterAdaptersForWorkspace(SAMPLE_ADAPTERS, 'LIVE');
  assert.deepEqual(
    liveOnly.map((a) => a.id),
    ['binance', 'okx']
  );

  const paperOnly = filterAdaptersForWorkspace(SAMPLE_ADAPTERS, 'PAPER');
  assert.deepEqual(
    paperOnly.map((a) => a.id),
    ['paper']
  );
});

test('resolveWorkspaceEffectiveVenue never leaks paper venue into LIVE or live venue into PAPER', () => {
  const liveVenue = resolveWorkspaceEffectiveVenue({
    compatibleAdapters: SAMPLE_ADAPTERS,
    activeExchange: 'paper',
    defaultVenue: 'binance',
    executionStatus: SAMPLE_STATUS,
    workspaceMode: 'LIVE',
  });
  assert.equal(liveVenue, 'binance');

  const paperVenue = resolveWorkspaceEffectiveVenue({
    compatibleAdapters: SAMPLE_ADAPTERS,
    activeExchange: 'binance',
    defaultVenue: 'binance',
    executionStatus: SAMPLE_STATUS,
    workspaceMode: 'PAPER',
  });
  assert.equal(paperVenue, 'paper');
});

test('resolveWorkspaceAccountEquityUsd never falls back to fake paper equity in LIVE workspace', () => {
  const liveSnap: LiveAccountSnapshot = {
    ok: true,
    venueId: 'binance',
    environment: 'MAINNET',
    timestamp: 1700000000,
    totalEquityUsd: 4253.15,
    availableCashUsd: 0.01,
    futuresAvailableUsd: 3673.27,
    balances: [],
    positions: [],
    message: 'ok',
  };

  assert.equal(
    resolveWorkspaceAccountEquityUsd({
      workspaceMode: 'LIVE',
      liveAccountSnapshot: liveSnap,
      paperTotalEquityUsdt: 100000,
    }),
    4253.15
  );

  // When live account is disconnected, LIVE workspace equity must be 0, NEVER $100,000 paper cash
  assert.equal(
    resolveWorkspaceAccountEquityUsd({
      workspaceMode: 'LIVE',
      liveAccountSnapshot: null,
      paperTotalEquityUsdt: 100000,
    }),
    0
  );

  assert.equal(
    resolveWorkspaceAccountEquityUsd({
      workspaceMode: 'PAPER',
      liveAccountSnapshot: liveSnap,
      paperTotalEquityUsdt: 96249.75,
    }),
    96249.75
  );

  // If totalEquityUsd omits PAPI/Futures wallet ($3,673.22), walletFloor guarantees full equity denominator!
  const underReportedSnap: LiveAccountSnapshot = {
    ok: true,
    venueId: 'binance',
    environment: 'MAINNET',
    timestamp: 1700000001,
    totalEquityUsd: 1178.0,
    availableCashUsd: 0.01,
    futuresWalletBalanceUsd: 3673.22,
    earnUsd: 236.19,
    balances: [{ asset: 'GOOGLB', free: 1.26, locked: 0, usdValue: 343.4 }],
    positions: [],
    message: 'ok',
  };
  assert.ok(
    Math.abs(
      resolveWorkspaceAccountEquityUsd({
        workspaceMode: 'LIVE',
        liveAccountSnapshot: underReportedSnap,
        paperTotalEquityUsdt: 100000,
      }) - (343.4 + 3673.22 + 236.19)
    ) < 0.01
  );
});

test('validateWorkspaceOrderBoundary blocks cross-mode order execution', () => {
  assert.equal(
    validateWorkspaceOrderBoundary({
      workspaceMode: 'LIVE',
      executionMode: 'LIVE',
      venueId: 'binance',
    }).ok,
    true
  );
  assert.equal(
    validateWorkspaceOrderBoundary({
      workspaceMode: 'LIVE',
      executionMode: 'PAPER',
      venueId: 'paper',
    }).ok,
    false
  );
  assert.equal(
    validateWorkspaceOrderBoundary({
      workspaceMode: 'PAPER',
      executionMode: 'PAPER',
      venueId: 'paper',
    }).ok,
    true
  );
  assert.equal(
    validateWorkspaceOrderBoundary({
      workspaceMode: 'PAPER',
      executionMode: 'LIVE',
      venueId: 'binance',
    }).ok,
    false
  );
});

test('filterOrdersForWorkspace and buildPaperSandboxResetPatch preserve live orders cleanly', () => {
  const orders: OrderRecord[] = [
    {
      id: 'ORD-PAPER-1',
      symbol: 'BTC/USDT',
      exchange: 'paper',
      side: 'BUY',
      type: 'MARKET',
      quantity: 0.1,
      price: 50000,
      notionalUsdt: 5000,
      feeUsdt: 2.5,
      status: 'FILLED',
      source: 'MANUAL',
      timestamp: 100,
      executionChannel: 'PAPER_SIM',
    },
    {
      id: 'ORD-LIVE-1',
      symbol: 'GOOGLB/USDT',
      exchange: 'binance',
      side: 'BUY',
      type: 'LIMIT',
      quantity: 1.26,
      price: 290,
      notionalUsdt: 365,
      feeUsdt: 0.36,
      status: 'FILLED',
      source: 'MANUAL',
      timestamp: 200,
      executionChannel: 'LIVE_API',
    },
  ];

  assert.deepEqual(
    filterOrdersForWorkspace(orders, 'LIVE').map((o) => o.id),
    ['ORD-LIVE-1']
  );
  assert.deepEqual(
    filterOrdersForWorkspace(orders, 'PAPER').map((o) => o.id),
    ['ORD-PAPER-1']
  );

  const resetPatch = buildPaperSandboxResetPatch(orders, 80000, 20000);
  assert.equal(resetPatch.cashUsdt, 80000);
  assert.equal(resetPatch.futuresCashUsdt, 20000);
  assert.equal(resetPatch.dailyStartEquityUsdt, 100000);
  assert.equal(resetPatch.positions.length, 0);
  assert.deepEqual(
    resetPatch.orders.map((o) => o.id),
    ['ORD-LIVE-1']
  );

  const liveHeld = buildWorkspaceHeldSymbolSet({
    workspaceMode: 'LIVE',
    liveHoldingSymbols: ['GOOGLB/USDT'],
    paperPositions: [
      {
        symbol: 'BTC/USDT',
        exchange: 'paper',
        side: 'LONG',
        quantity: 0.16,
        avgEntryPrice: 93000,
        stopLossPrice: 0,
        takeProfitPrice: 0,
        openedAt: 100,
      },
    ],
  });
  assert.equal(liveHeld.has('GOOGLB/USDT'), true);
  assert.equal(liveHeld.has('BTC/USDT'), false);
});
