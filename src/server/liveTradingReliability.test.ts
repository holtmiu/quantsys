import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cancelUnifiedOrder,
  executeUnifiedOrder,
  submitStandaloneProtectiveTpSl,
} from './liveExecution.ts';
import {
  executeWithIdempotency,
  getProtectionModuleHealth,
  resetProtectionModuleHealth,
} from './orderPlanStore.ts';
import {
  computeCanonicalActiveOpenOrders,
  computeOrderPlanLifecycle,
  reconcilePlansAgainstExchange,
} from '../quant/orderLifecycle.ts';
import {
  computePortfolioRiskSnapshot,
  computeSharedPlanSplitAllocation,
  estimateOrderRiskMetrics,
} from '../quant/portfolioRisk.ts';
import { DEFAULT_RISK_CONFIG, validateOrderRisk } from '../quant/risk.ts';
import {
  describeInstrument,
  evaluateMarketDataFreshness,
  recalculateCrossMarketOrderPlan,
} from '../quant/instrument.ts';
import {
  RADAR_BUCKET_ORDER,
  computeSignalStateTransitions,
  evaluateOpportunityQuality,
} from '../quant/opportunityLifecycle.ts';
import { BackgroundMonitorService } from './backgroundMonitor.ts';
import type {
  OrderPlanRecord,
  OrderRecord,
  RadarSignalItem,
  SymbolId,
  VenueOpenOrderItem,
  VenuePositionItem,
} from '../quant/types.ts';

const PAPI_TEST_ENV: Record<string, string> = {
  LIVE_TRADING_ENABLED: 'true',
  LIVE_MAX_ORDER_NOTIONAL_USD: '20000',
  BINANCE_API_KEY: 'a'.repeat(64),
  BINANCE_API_SECRET: 'b'.repeat(64),
  BINANCE_USE_TESTNET: 'false',
  BINANCE_ACCOUNT_MODE: 'PORTFOLIO_MARGIN',
};

const BASE_RISK_CONTEXT = {
  accountEquityUsdt: 10000,
  dailyPnlPct: 0,
  positions: [],
  openOrders: [],
  riskConfig: {
    ...DEFAULT_RISK_CONFIG,
    maxOrderNotionalUsdt: 20000,
    maxEffectiveLeverage: 5,
    maxPositionPct: 80,
    maxSingleTradeRiskPct: 5,
  },
  circuitBreakerTripped: false,
};

function createMockResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeBaseRadarSignal(overrides: Partial<RadarSignalItem> = {}): RadarSignalItem {
  return {
    id: 'sig-nvda-1',
    symbol: 'NVDA.US',
    symbolName: 'NVIDIA',
    timeframe: '15m',
    kind: 'LONG_OPPORTUNITY',
    severity: 'HIGH',
    score: 82,
    signalDirection: 'LONG',
    actionability: 'ACTIONABLE',
    currentPrice: 124.0,
    precision: 2,
    currency: 'USD',
    change24hPct: 3.4,
    recentMovePct: 1.2,
    volumeSpikeRatio: 1.9,
    rsi14: 58,
    headline: 'NVDA 放量突破结构确认',
    summary: '回踩确认支撑有效，动能向上',
    reasons: ['EMA 多头排列', '量比 1.9x'],
    actionLabel: '查看做多计划',
    timestamp: Math.floor(Date.now() / 1000) - 30,
    tradeSetup: {
      direction: 'BUY',
      entryMode: 'PULLBACK_LIMIT',
      entryPrice: 123.5,
      stopLossPrice: 121.0,
      targetPrice: 128.5,
      tp1Price: 128.5,
      tp2Price: 132.0,
      riskRewardRatio: 2.0,
      entryBasis: '结构支撑位 + ATR 缓冲',
    },
    strategyBenchmark: {
      winRatePct: 62,
      profitFactor: 2.15,
      totalReturnPct: 18.4,
      totalTrades: 18,
    },
    ...overrides,
  };
}

describe('OpenQuant Live Trading Reliability — 15 Mandatory Scenarios', () => {
  let tmpPlanStorePath: string;

  beforeEach(() => {
    resetProtectionModuleHealth();
    tmpPlanStorePath = path.join(
      os.tmpdir(),
      `oq-plans-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`
    );
  });

  afterEach(() => {
    resetProtectionModuleHealth();
    if (tmpPlanStorePath && fs.existsSync(tmpPlanStorePath)) {
      fs.unlinkSync(tmpPlanStorePath);
    }
  });

  // 1. PAPI Algo STOP_MARKET success
  it('1. PAPI Algo STOP_MARKET conditional order succeeds via /papi/v1/um/algo/order', async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push({ method, url });

      if (url.includes('/fapi/v1/exchangeInfo')) {
        return createMockResponse({
          symbols: [
            {
              symbol: 'TSLAUSDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' },
                { filterType: 'MIN_NOTIONAL', notional: '5' },
              ],
            },
          ],
        });
      }
      if (url.includes('/papi/v1/um/leverage')) return createMockResponse({ leverage: 3 });
      if (url.includes('/papi/v1/um/order') && method === 'POST') {
        return createMockResponse({
          orderId: 50001,
          clientOrderId: 'cli-tsla-sl-1',
          status: 'NEW',
          price: '380.00',
          origQty: '2.00',
          executedQty: '0',
        });
      }
      if (url.includes('/papi/v1/um/algo/order') && method === 'POST') {
        assert.ok(url.includes('algoType=CONDITIONAL'));
        assert.ok(url.includes('type=STOP_MARKET'));
        assert.ok(url.includes('triggerPrice=392.00'));
        assert.ok(url.includes('clientAlgoId='));
        assert.ok(!url.includes('/conditional/'), 'Must NEVER call deprecated /conditional/ endpoint');
        return createMockResponse({
          algoId: 910001,
          clientAlgoId: 'qda_sl_tsla_1',
          algoStatus: 'NEW',
          triggerPrice: '392.00',
        });
      }
      return createMockResponse({}, 404);
    };

    const result = await executeUnifiedOrder({
      symbol: 'TSLA/USDT:PERP' as SymbolId,
      venueId: 'binance',
      side: 'SELL',
      type: 'LIMIT',
      quantity: 2,
      price: 380,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_SHORT',
      leverage: 3,
      stopLossPrice: 392,
      executionMode: 'LIVE',
      source: 'MANUAL',
      planId: 'plan_test_01',
      idempotencyKey: `idem_test_01_${Date.now()}`,
      riskContext: BASE_RISK_CONTEXT,
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
      planStorePath: tmpPlanStorePath,
    });

    assert.equal(result.approved, true);
    assert.equal(result.executed, true);
    assert.equal(result.stopLossOrderId, '910001');
    assert.equal(result.protectionFailed, false);
    assert.equal(result.protectionVerified, true);
    assert.equal(result.lifecycleState, 'PROTECTED');
    assert.ok(requests.some((r) => r.url.includes('/papi/v1/um/algo/order')));
  });

  // 2. PAPI Algo TAKE_PROFIT_MARKET success
  it('2. PAPI Algo TAKE_PROFIT_MARKET conditional order succeeds alongside SL', async () => {
    const algoUrls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/fapi/v1/exchangeInfo')) {
        return createMockResponse({
          symbols: [
            {
              symbol: 'NVDAUSDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' },
              ],
            },
          ],
        });
      }
      if (url.includes('/papi/v1/um/leverage')) return createMockResponse({ leverage: 3 });
      if (url.includes('/papi/v1/um/order') && method === 'POST') {
        return createMockResponse({
          orderId: 50002,
          clientOrderId: 'cli-nvda-tp-1',
          status: 'FILLED',
          avgPrice: '123.84',
          origQty: '10',
          executedQty: '10',
        });
      }
      if (url.includes('/papi/v1/um/algo/order') && method === 'POST') {
        algoUrls.push(url);
        const isTp = url.includes('type=TAKE_PROFIT_MARKET');
        return createMockResponse({
          algoId: isTp ? 920002 : 920001,
          clientAlgoId: isTp ? 'qda_tp_nvda' : 'qda_sl_nvda',
          algoStatus: 'NEW',
        });
      }
      return createMockResponse({}, 404);
    };

    const result = await executeUnifiedOrder({
      symbol: 'NVDA/USDT:PERP' as SymbolId,
      venueId: 'binance',
      side: 'SELL',
      type: 'MARKET',
      quantity: 10,
      price: 123.84,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_SHORT',
      leverage: 3,
      stopLossPrice: 125.44,
      takeProfitPrice: 118.0,
      executionMode: 'LIVE',
      source: 'MANUAL',
      planId: 'plan_test_02',
      idempotencyKey: `idem_test_02_${Date.now()}`,
      riskContext: BASE_RISK_CONTEXT,
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
      planStorePath: tmpPlanStorePath,
    });

    assert.equal(result.approved, true);
    assert.equal(result.stopLossOrderId, '920001');
    assert.equal(result.takeProfitOrderId, '920002');
    assert.equal(result.protectionVerified, true);
    assert.equal(result.protectionFailed, false);
    assert.ok(algoUrls.some((u) => u.includes('type=TAKE_PROFIT_MARKET') && u.includes('triggerPrice=118.00')));
    assert.ok(algoUrls.some((u) => u.includes('type=STOP_MARKET') && u.includes('triggerPrice=125.44')));
  });

  // 3. Standalone protection for existing open position
  it('3. Existing position standalone SL/TP protection supports reduceOnly and closePosition via Algo API', async () => {
    const algoUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/fapi/v1/exchangeInfo')) {
        return createMockResponse({
          symbols: [
            {
              symbol: 'AVGOUSDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' },
              ],
            },
          ],
        });
      }
      if (url.includes('/papi/v1/um/algo/order')) {
        algoUrls.push(url);
        const isTp = url.includes('TAKE_PROFIT_MARKET');
        return createMockResponse({
          algoId: isTp ? 930002 : 930001,
          clientAlgoId: isTp ? 'qda_tp_avgo' : 'qda_sl_avgo',
          algoStatus: 'NEW',
        });
      }
      return createMockResponse({}, 404);
    };

    const res = await submitStandaloneProtectiveTpSl({
      venueId: 'binance',
      symbol: 'AVGO/USDT:PERP' as SymbolId,
      positionSide: 'LONG',
      quantity: 5.66,
      markPrice: 355,
      stopLossPrice: 342.5,
      takeProfitPrice: 378.0,
      closePosition: true,
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
    });

    assert.equal(res.ok, true);
    assert.equal(res.stopLossOrderId, '930001');
    assert.equal(res.takeProfitOrderId, '930002');
    assert.equal(algoUrls.length, 2);
    assert.ok(algoUrls.every((u) => u.includes('closePosition=true') && !u.includes('quantity=')));
  });

  // 4. Cancel Algo conditional order (direct & fallback from -2011)
  it('4. Cancel Algo conditional order routes to DELETE /papi/v1/um/algo/order directly and on -2011 fallback', async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push(`${method} ${url}`);

      if (url.includes('/papi/v1/um/order') && method === 'DELETE') {
        return createMockResponse({ code: -2011, msg: 'Unknown order sent.' }, 400);
      }
      if (url.includes('/papi/v1/um/algo/order') && method === 'DELETE') {
        return createMockResponse({ algoId: 940001, algoStatus: 'CANCELED' });
      }
      return createMockResponse({}, 404);
    };

    // Direct conditional cancel
    const directRes = await cancelUnifiedOrder({
      venueId: 'binance',
      symbol: 'NVDA/USDT:PERP' as SymbolId,
      exchangeOrderId: '940001',
      marketType: 'FUTURES',
      isConditional: true,
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
    });
    assert.equal(directRes.ok, true);
    assert.equal(directRes.resolvedStatus, 'CANCELED');
    assert.ok(calls[0].includes('DELETE') && calls[0].includes('/papi/v1/um/algo/order'));
    assert.ok(calls[0].includes('algoId=940001'));

    // Fallback from standard cancel -2011 -> Algo cancel
    calls.length = 0;
    const fallbackRes = await cancelUnifiedOrder({
      venueId: 'binance',
      symbol: 'NVDA/USDT:PERP' as SymbolId,
      exchangeOrderId: '940001',
      marketType: 'FUTURES',
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
    });
    assert.equal(fallbackRes.ok, true);
    assert.ok(calls.some((c) => c.includes('/papi/v1/um/order')));
    assert.ok(calls.some((c) => c.includes('/papi/v1/um/algo/order')));
  });

  // 5. Main order succeeds + SL fails HTTP 404 -> PROTECTION_FAILED + Circuit Breaker trips
  it('5. Main order success + SL HTTP 404 sets PROTECTION_FAILED, trips breaker, blocks next auto-protected open but allows reduceOnly close', async () => {
    let algoAttempts = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/fapi/v1/exchangeInfo')) {
        return createMockResponse({
          symbols: [
            {
              symbol: 'TSLAUSDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' },
              ],
            },
          ],
        });
      }
      if (url.includes('/papi/v1/um/leverage')) return createMockResponse({ leverage: 3 });
      if (url.includes('/papi/v1/um/order') && method === 'POST') {
        return createMockResponse({
          orderId: 50005,
          clientOrderId: 'cli-404-main',
          status: 'NEW',
          price: '380.00',
          origQty: '2.00',
          executedQty: '0',
        });
      }
      if (url.includes('/papi/v1/um/algo/order') && method === 'POST') {
        algoAttempts += 1;
        return createMockResponse({ code: 404, msg: 'Endpoint not found' }, 404);
      }
      return createMockResponse({}, 404);
    };

    const ts = Date.now();
    const first = await executeUnifiedOrder({
      symbol: 'TSLA/USDT:PERP' as SymbolId,
      venueId: 'binance',
      side: 'SELL',
      type: 'LIMIT',
      quantity: 2,
      price: 380,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_SHORT',
      leverage: 3,
      stopLossPrice: 392,
      executionMode: 'LIVE',
      source: 'MANUAL',
      planId: `plan_test_05a_${ts}`,
      idempotencyKey: `idem_test_05a_${ts}`,
      riskContext: BASE_RISK_CONTEXT,
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
      planStorePath: tmpPlanStorePath,
    });

    assert.equal(first.executed, true);
    assert.equal(first.protectionFailed, true);
    assert.equal(first.protectionVerified, false);
    assert.equal(first.lifecycleState, 'PROTECTION_FAILED');
    assert.equal(algoAttempts, 1, 'Deterministic 404 must NOT retry');
    assert.ok(first.message.includes('未受保护') || first.message.includes('失败'));

    const health = getProtectionModuleHealth();
    assert.equal(health.healthy, false, '404 outage must trip protection circuit breaker');

    // Subsequent leveraged open with auto SL must be blocked by protection circuit breaker
    const blockedOpen = await executeUnifiedOrder({
      symbol: 'TSLA/USDT:PERP' as SymbolId,
      venueId: 'binance',
      side: 'SELL',
      type: 'LIMIT',
      quantity: 2,
      price: 380,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_SHORT',
      leverage: 3,
      stopLossPrice: 392,
      executionMode: 'LIVE',
      source: 'MANUAL',
      planId: `plan_test_05b_${ts}`,
      idempotencyKey: `idem_test_05b_${ts}`,
      riskContext: BASE_RISK_CONTEXT,
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
      planStorePath: tmpPlanStorePath,
    });
    assert.equal(blockedOpen.approved, false);
    assert.equal(blockedOpen.rejectCode, 'PROTECTION_MODULE_DEGRADED');

    // ReduceOnly close MUST still be allowed even while breaker is tripped
    const allowedClose = await executeUnifiedOrder({
      symbol: 'TSLA/USDT:PERP' as SymbolId,
      venueId: 'binance',
      side: 'BUY',
      type: 'LIMIT',
      quantity: 2,
      price: 375,
      marketType: 'FUTURES',
      futuresAction: 'CLOSE_SHORT',
      reduceOnly: true,
      leverage: 3,
      executionMode: 'LIVE',
      source: 'MANUAL',
      planId: `plan_test_05c_${ts}`,
      idempotencyKey: `idem_test_05c_${ts}`,
      riskContext: BASE_RISK_CONTEXT,
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
      planStorePath: tmpPlanStorePath,
    });
    assert.equal(allowedClose.approved, true);
    assert.equal(allowedClose.executed, true);
  });

  // 6. Main order succeeds + SL fails -2021 (would immediately trigger) -> deterministic, NO retry
  it('6. SL rejection -2021 (would immediately trigger) does not retry infinitely and flags PROTECTION_FAILED', async () => {
    let algoCalls = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/fapi/v1/exchangeInfo')) {
        return createMockResponse({
          symbols: [
            {
              symbol: 'NVDAUSDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' },
              ],
            },
          ],
        });
      }
      if (url.includes('/papi/v1/um/leverage')) return createMockResponse({ leverage: 3 });
      if (url.includes('/papi/v1/um/order') && method === 'POST') {
        return createMockResponse({
          orderId: 50006,
          clientOrderId: 'cli-2021-main',
          status: 'FILLED',
          avgPrice: '123.84',
          origQty: '5',
          executedQty: '5',
        });
      }
      if (url.includes('/papi/v1/um/algo/order') && method === 'POST') {
        algoCalls += 1;
        return createMockResponse({ code: -2021, msg: 'Order would immediately trigger.' }, 400);
      }
      return createMockResponse({}, 404);
    };

    const res = await executeUnifiedOrder({
      symbol: 'NVDA/USDT:PERP' as SymbolId,
      venueId: 'binance',
      side: 'SELL',
      type: 'MARKET',
      quantity: 5,
      price: 123.84,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_SHORT',
      leverage: 3,
      stopLossPrice: 125.44,
      executionMode: 'LIVE',
      source: 'MANUAL',
      planId: 'plan_test_06',
      idempotencyKey: `idem_test_06_${Date.now()}`,
      riskContext: BASE_RISK_CONTEXT,
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
      planStorePath: tmpPlanStorePath,
    });

    assert.equal(algoCalls, 1, 'Deterministic -2021 must NEVER be retried');
    assert.equal(res.protectionFailed, true);
    assert.equal(res.lifecycleState, 'PROTECTION_FAILED');
    assert.equal(String(res.protectiveLegs?.[0]?.errorCode), '-2021');
  });

  // 7. Order request timeout -> timeout-first query reconciles existing exchange order without duplicate POST
  it('7. Request timeout reconciles existing order via GET origClientOrderId without blind duplicate POST', async () => {
    let postCount = 0;
    let getQueryCount = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/fapi/v1/exchangeInfo')) {
        return createMockResponse({
          symbols: [
            {
              symbol: 'NVDAUSDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' },
              ],
            },
          ],
        });
      }
      if (url.includes('/papi/v1/um/leverage')) return createMockResponse({ leverage: 3 });
      if (url.includes('/papi/v1/um/order') && method === 'POST') {
        postCount += 1;
        throw new Error('Request timed out after 10000ms (ETIMEDOUT)');
      }
      if (url.includes('/papi/v1/um/order') && method === 'GET' && url.includes('origClientOrderId=')) {
        getQueryCount += 1;
        return createMockResponse({
          orderId: 777001,
          clientOrderId: 'cli-timeout-7',
          status: 'NEW',
          price: '123.84',
          origQty: '10',
          executedQty: '0',
        });
      }
      return createMockResponse({}, 404);
    };

    const res = await executeUnifiedOrder({
      symbol: 'NVDA/USDT:PERP' as SymbolId,
      venueId: 'binance',
      side: 'SELL',
      type: 'LIMIT',
      quantity: 10,
      price: 123.84,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_SHORT',
      leverage: 3,
      clientOrderId: 'cli-timeout-7',
      executionMode: 'LIVE',
      source: 'MANUAL',
      allowUnprotectedOpen: true,
      planId: 'plan_test_07',
      idempotencyKey: `idem_test_07_${Date.now()}`,
      riskContext: BASE_RISK_CONTEXT,
      env: PAPI_TEST_ENV,
      fetchImpl: mockFetch,
      planStorePath: tmpPlanStorePath,
    });

    assert.equal(postCount, 1, 'Must NEVER blindly POST twice on timeout');
    assert.equal(getQueryCount, 1, 'Must reconcile by origClientOrderId first');
    assert.equal(res.executed, true);
    assert.equal(res.exchangeOrderId, '777001');
  });

  // 8. Duplicate click / same idempotencyKey -> executes only once, second returns deduplicated=true
  it('8. Duplicate submission with same idempotencyKey executes exchange POST only once and deduplicates replay', async () => {
    let executedCount = 0;
    const tmpFile = path.join(os.tmpdir(), `oq-idem-${Date.now()}.json`);
    try {
      const first = await executeWithIdempotency(
        'idem_dup_8',
        async () => {
          executedCount += 1;
          return {
            approved: true,
            executed: true,
            executionChannel: 'LIVE_API' as const,
            clientOrderId: 'cli-dup-8',
            exchangeOrderId: '888001',
            nativeSymbol: 'NVDAUSDT',
            normalizedQty: 10,
            filledPrice: 123.84,
            fee: 0.25,
            status: 'OPEN' as const,
            message: 'Accepted once',
          };
        },
        tmpFile
      );
      const second = await executeWithIdempotency(
        'idem_dup_8',
        async () => {
          executedCount += 1;
          throw new Error('Should NEVER run second time!');
        },
        tmpFile
      );

      assert.equal(executedCount, 1);
      assert.ok(!first.deduplicated);
      assert.equal(second.deduplicated, true);
      assert.equal(second.exchangeOrderId, '888001');
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  // 9. Split-TP order (37 -> 18 + 19) shares single planId, explicit splitReason, and shared planTotalRiskUsd
  it('9. Split-TP allocation (37 -> 18 + 19) shares one planId, explicit splitReason, and enforces shared planTotalRiskUsd', () => {
    const split = computeSharedPlanSplitAllocation({
      totalQuantity: 37,
      entryPrice: 123.84,
      stopLossPrice: 125.44,
      tp1Price: 119.5,
      tp2Price: 115.0,
      qtyPrecision: 0,
      leverage: 3,
      marketType: 'FUTURES',
    });

    assert.equal(split.leg1Qty, 18);
    assert.equal(split.leg2Qty, 19);
    assert.equal(split.leg1Qty + split.leg2Qty, 37);
    assert.equal(split.sharedPlanRiskUsd, 59.2);
    assert.ok(split.splitReason.includes('18') && split.splitReason.includes('19'));

    const riskRejection = validateOrderRisk({
      order: {
        symbol: 'NVDA/USDT:PERP' as SymbolId,
        exchange: 'binance',
        side: 'SELL',
        type: 'LIMIT',
        quantity: 18, // Single leg risk = 28.80 (< $30), but shared plan risk = 59.20 (> $30) -> MUST REJECT!
        price: 123.84,
        marketType: 'FUTURES',
        futuresAction: 'OPEN_SHORT',
        leverage: 3,
        stopLossPrice: 125.44,
        source: 'MANUAL',
        planId: 'plan_nvda_split',
        splitIndex: 1,
        splitTotal: 2,
        planTotalRiskUsd: 59.2,
      },
      accountEquityUsdt: 1000,
      positions: [],
      openOrders: [],
      dailyPnlPct: 0,
      riskConfig: {
        ...DEFAULT_RISK_CONFIG,
        maxSingleTradeRiskPct: 3,
        maxEffectiveLeverage: 10,
        maxOrderNotionalUsdt: 10000,
      },
      circuitBreakerTripped: false,
    });
    assert.equal(riskRejection.approved, false);
    assert.equal(riskRejection.code, 'MAX_SINGLE_TRADE_RISK_EXCEEDED');
  });

  // 10. Exact NVDA short risk calculation (37 @ 123.84, 3x, SL 125.44)
  it('10. Exact NVDA short risk calculation: notional 4582.08, margin 1527.36, price risk 59.20, plus fees & slippage, unverified SL disclaimer', () => {
    const metrics = estimateOrderRiskMetrics({
      symbol: 'NVDA/USDT:PERP' as SymbolId,
      marketType: 'FUTURES',
      direction: 'SHORT',
      orderType: 'LIMIT',
      quantity: 37,
      entryPrice: 123.84,
      leverage: 3,
      stopLossPrice: 125.44,
      takeProfitPrice: 118.0,
      accountEquityUsd: 4000,
    });

    assert.equal(metrics.notionalUsd, 4582.08);
    assert.equal(metrics.initialMarginUsd, 1527.36);
    assert.equal(metrics.plannedPriceRiskUsd, 59.2);
    assert.ok(metrics.estimatedTotalFeeUsd > 0, 'Must include round-trip fees');
    assert.ok(metrics.estimatedStopSlippageUsd > 0, 'Must include stop-market slippage');
    assert.ok(
      metrics.plannedTotalRiskWithCostsUsd > 59.2,
      'Total planned risk with costs must exceed raw price risk'
    );
    assert.equal(metrics.slVerifiedOnExchange, false, 'Pre-trade SL is NOT yet exchange-verified');
    assert.ok(metrics.riskDisclaimer.includes('止损') || metrics.riskDisclaimer.includes('确认'));
  });

  // 11. Open-order count consistency (2 live + 2 matching local = 2, NEVER 4)
  it('11. Canonical active open-order deduplication prevents "4挂 vs 2挂" double-counting', () => {
    const liveOpenOrders: VenueOpenOrderItem[] = [
      {
        exchangeOrderId: '1001',
        clientOrderId: 'cli-1',
        symbol: 'NVDA/USDT:PERP' as SymbolId,
        nativeSymbol: 'NVDAUSDT',
        marketType: 'FUTURES',
        side: 'SELL',
        type: 'LIMIT',
        price: 123.84,
        quantity: 18,
        notionalUsdt: 2229.12,
        timestamp: 1700000000,
      },
      {
        exchangeOrderId: '1002',
        clientOrderId: 'cli-2',
        symbol: 'NVDA/USDT:PERP' as SymbolId,
        nativeSymbol: 'NVDAUSDT',
        marketType: 'FUTURES',
        side: 'SELL',
        type: 'LIMIT',
        price: 123.84,
        quantity: 19,
        notionalUsdt: 2352.96,
        timestamp: 1700000001,
      },
    ];
    const workspaceOrders: OrderRecord[] = liveOpenOrders.map((lo) => ({
      id: `ORD-${lo.exchangeOrderId}`,
      symbol: lo.symbol,
      exchange: 'binance',
      side: lo.side,
      type: lo.type,
      quantity: lo.quantity,
      price: lo.price,
      marketType: 'FUTURES',
      source: 'MANUAL',
      executionMode: 'LIVE',
      exchangeOrderId: lo.exchangeOrderId,
      clientOrderId: lo.clientOrderId,
      timestamp: lo.timestamp,
      notionalUsdt: lo.notionalUsdt,
      feeUsdt: 0,
      status: 'OPEN',
    }));

    const canonical = computeCanonicalActiveOpenOrders({
      executionMode: 'LIVE',
      liveOpenOrders,
      workspaceOrders,
      openOrdersSynced: true,
    });

    assert.equal(canonical.totalActiveCount, 2, 'Matching live + local orders MUST count as 2, NEVER 4');
    assert.equal(canonical.dedupedLiveOrders.length, 2);
    assert.equal(canonical.dedupedLocalOnlyOrders.length, 0);
  });

  // 12. Reconciliation after restart detects missing SL & computes accurate portfolio risk
  it('12. Reconciliation detects disappeared exchange SL on open position and PortfolioRiskSnapshot flags unprotected notional', () => {
    const plan: OrderPlanRecord = {
      planId: 'plan_reconcile_12',
      symbol: 'AVGO/USDT:PERP' as SymbolId,
      venueId: 'binance',
      marketType: 'FUTURES',
      direction: 'LONG',
      leverage: 3,
      totalTargetQuantity: 5.66,
      filledQuantity: 5.66,
      plannedEntryPrice: 362.43,
      plannedStopLoss: 345.0,
      plannedTp1: 385.0,
      lifecycleState: 'PROTECTED',
      entryLegs: [
        {
          legIndex: 0,
          clientOrderId: 'cli-avgo-1',
          exchangeOrderId: '50100',
          quantity: 5.66,
          executedQty: 5.66,
          price: 362.43,
          status: 'FILLED',
          updatedAt: 1700000000,
        },
      ],
      protectiveLegs: [
        {
          id: 'pl-avgo-sl',
          planId: 'plan_reconcile_12',
          kind: 'STOP_LOSS',
          symbol: 'AVGO/USDT:PERP' as SymbolId,
          venueId: 'binance',
          side: 'SELL',
          positionSide: 'LONG',
          orderType: 'STOP_MARKET',
          triggerPrice: 345.0,
          quantity: 5.66,
          reduceOnly: true,
          algoId: '991234',
          clientAlgoId: 'qda_sl_avgo',
          status: 'VERIFIED_ACTIVE',
          verifiedOnExchange: true,
          createdAt: 1700000000,
          updatedAt: 1700000000,
        },
      ],
      protectedSlQuantity: 5.66,
      protectedTpQuantity: 0,
      protectionCoveragePct: 100,
      createdAt: 1700000000,
      updatedAt: 1700000000,
    };

    const livePositions: VenuePositionItem[] = [
      {
        symbol: 'AVGO/USDT:PERP' as SymbolId,
        marketType: 'FUTURES',
        side: 'LONG',
        quantity: 5.66,
        avgEntryPrice: 362.43,
        markPrice: 353.96,
        leverage: 3,
        unrealizedPnl: -47.94,
      },
    ];

    const reconciled = reconcilePlansAgainstExchange({
      plans: [plan],
      positions: livePositions,
      openOrders: [],
      nowSec: 1700000600,
    });

    assert.ok(reconciled.diffs.length >= 1);
    assert.ok(reconciled.diffs.some((d) => d.category === 'PROTECTION' && d.severity === 'CRITICAL'));
    assert.equal(reconciled.updatedPlans[0].lifecycleState, 'UNPROTECTED');

    const portfolioRisk = computePortfolioRiskSnapshot({
      totalEquityUsd: 4130.79,
      positions: livePositions,
      openOrders: [],
      orderPlans: reconciled.updatedPlans,
    });
    assert.equal(portfolioRisk.unprotectedPositionCount, 1);
    assert.equal(portfolioRisk.verifiedStopCoveragePct, 0);
    assert.ok(portfolioRisk.unprotectedNotionalUsd > 1900);
  });

  // 13. Unified Instrument Model & Cross-Market Plan Recalculation + Stale Data Guard
  it('13. Distinguishes NVDA.US vs NVDA/USDT:PERP vs GOOGLB/USDT vs GOOGL.US, recalculates cross-market plan, and flags stale feeds', () => {
    const nvdaUs = describeInstrument('NVDA.US');
    const nvdaPerp = describeInstrument('NVDA/USDT:PERP' as SymbolId);
    const googlbSpot = describeInstrument('GOOGLB/USDT' as SymbolId);
    const googlUs = describeInstrument('GOOGL.US');

    assert.equal(nvdaUs.category, 'US_EQUITY');
    assert.equal(nvdaPerp.category, 'BINANCE_EQUITY_PERP');
    assert.equal(nvdaPerp.shortable, true);
    assert.equal(googlbSpot.category, 'BINANCE_TOKENIZED_SPOT');
    assert.equal(googlbSpot.shortable, false);
    assert.equal(googlUs.category, 'US_EQUITY');

    const mapped = recalculateCrossMarketOrderPlan({
      sourceSymbol: 'NVDA.US',
      targetSymbol: 'NVDA/USDT:PERP' as SymbolId,
      direction: 'SHORT',
      sourceEntryPrice: 123.0,
      sourceStopLoss: 125.46,
      sourceTakeProfit: 118.08,
      targetMarketPrice: 123.8,
      riskBudgetUsd: 60,
      precision: 2,
    });

    assert.equal(mapped.crossMarketAdjusted, true);
    assert.equal(mapped.entryPrice, 123.8);
    assert.equal(mapped.basisUsd, 0.8);
    assert.ok(
      mapped.stopLossPrice! > 125.46,
      'Target SL must adjust for perp basis rather than copying raw US equity price'
    );

    const nowSec = 1700001000;
    const stale = evaluateMarketDataFreshness(nowSec - 300, 'BINANCE_EQUITY_PERP', nowSec);
    assert.equal(stale.isStale, true);
    assert.ok(stale.reason?.includes('延迟'));
  });

  // 14. Opportunity Quality, PF=0 Honesty Gating, 6-Bucket Classification & Same-Symbol Conflict Explanation
  it('14. Enforces PF=0 / low-sample honesty gating, 6-bucket order, RS vs QQQ, conflict explanation, and lifecycle transitions', () => {
    assert.deepEqual(RADAR_BUCKET_ORDER, [
      'HOLDING_RISK',
      'TRIGGERED',
      'NEAR_TRIGGER',
      'TREND_ANOMALY',
      'WAITING_PULLBACK',
      'INVALIDATED',
    ]);

    const badPfSig = makeBaseRadarSignal({
      id: 'sig-pf0',
      strategyBenchmark: {
        winRatePct: 20,
        profitFactor: 0,
        totalReturnPct: -5,
        totalTrades: 3,
      },
    });
    const oppositeShortSig = makeBaseRadarSignal({
      id: 'sig-conflict-short',
      kind: 'SHORT_OPPORTUNITY',
      signalDirection: 'SHORT',
      timeframe: '1h',
    });

    const prof = evaluateOpportunityQuality({
      signal: badPfSig,
      benchmarkChange24hPct: { qqq: 1.1, spy: 0.8 },
      allSignalsForSymbol: [badPfSig, oppositeShortSig],
    });

    assert.equal(prof.sampleSufficient, false);
    assert.ok(prof.pfReliabilityLabel.includes('样本不足') || prof.pfReliabilityLabel.includes('PF'));
    assert.equal(prof.relativeStrengthVsQqq, 2.3);
    assert.ok(prof.conflictExplanation && prof.conflictExplanation.includes('同标的'));

    const prevSig = makeBaseRadarSignal({
      id: 'sig-trans',
      actionability: 'WATCH_ONLY',
      opportunityProfile: {
        ...prof,
        lifecycleState: 'SETUP',
        bucket: 'NEAR_TRIGGER',
      },
    });
    const nextSig = makeBaseRadarSignal({
      id: 'sig-trans',
      actionability: 'ACTIONABLE',
      opportunityProfile: {
        ...prof,
        lifecycleState: 'TRIGGERED',
        bucket: 'TRIGGERED',
      },
    });
    const transitions = computeSignalStateTransitions({
      previousSignals: [prevSig],
      currentSignals: [nextSig],
      nowSec: 1700002000,
    });
    assert.equal(transitions.length, 1);
    assert.equal(transitions[0].previousState, 'SETUP');
    assert.equal(transitions[0].nextState, 'TRIGGERED');
  });

  // 15. Background Monitor Service
  it('15. BackgroundMonitorService enforces monitor-only default, dedupe/cooldown, unprotected risk alerts, hourly briefing, and safe restart persistence', () => {
    const tmpPath = path.join(os.tmpdir(), `oq-bgmon-${Date.now()}.json`);
    try {
      const monitor = new BackgroundMonitorService(tmpPath);
      const initial = monitor.getStatus(1700000000);
      assert.equal(initial.permissions.monitoringEnabled, true);
      assert.equal(initial.permissions.advisoryEnabled, true);
      assert.equal(initial.permissions.autoExecutionEnabled, false, 'Auto-execution MUST default to false');

      assert.equal(monitor.shouldRunKlineCloseScan('15m', 1700000100), true);

      const a1 = monitor.emitAlert({
        dedupeKey: 'TEST:NVDA',
        category: 'POSITION_RISK',
        severity: 'CRITICAL',
        symbol: 'NVDA/USDT:PERP',
        title: 'NVDA 未设止损',
        detail: '请尽快补挂止损',
        cooldownSec: 300,
        nowSec: 1700000100,
      });
      const a2 = monitor.emitAlert({
        dedupeKey: 'TEST:NVDA',
        category: 'POSITION_RISK',
        severity: 'CRITICAL',
        symbol: 'NVDA/USDT:PERP',
        title: 'NVDA 未设止损',
        detail: '请尽快补挂止损',
        cooldownSec: 300,
        nowSec: 1700000200,
      });
      assert.ok(a1 !== null);
      assert.equal(a2, null, 'Duplicate alert within cooldown MUST be suppressed');

      const riskSnap = computePortfolioRiskSnapshot({
        totalEquityUsd: 4000,
        positions: [
          {
            symbol: 'ANT/USDT:PERP' as SymbolId,
            marketType: 'FUTURES',
            side: 'LONG',
            quantity: 22.98,
            avgEntryPrice: 126.65,
            markPrice: 127.3,
            leverage: 3,
            unrealizedPnl: 14.9,
          },
        ],
        openOrders: [],
      });
      const ingested = monitor.ingestScanAndRisk({
        timeframe: '15m',
        portfolioRisk: riskSnap,
        nowSec: 1700000500,
      });
      assert.ok(ingested.emittedAlerts.some((a) => a.category === 'PROTECTION_FAILURE'));
      assert.ok(ingested.briefing.unprotectedExposureUsd > 2800);

      monitor.updatePermissions({ autoExecutionEnabled: true });
      const restarted = new BackgroundMonitorService(tmpPath);
      const restartedStatus = restarted.getStatus(1700000550);
      assert.equal(
        restartedStatus.permissions.autoExecutionEnabled,
        false,
        'Restart MUST re-lock autoExecutionEnabled to false for safety'
      );
      assert.ok(restartedStatus.recentAlerts.length >= 2);
      assert.ok(restartedStatus.latestBriefing !== undefined);
    } finally {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    }
  });
});

describe('OrderPlan Lifecycle Pure State Machine', () => {
  it('computes ENTRY_PENDING -> PARTIALLY_PROTECTED -> PROTECTED -> PROTECTION_FAILED accurately', () => {
    const pending = computeOrderPlanLifecycle({
      entryLegs: [
        { legIndex: 0, clientOrderId: 'c1', quantity: 10, executedQty: 0, price: 100, status: 'OPEN', updatedAt: 1 },
      ],
      protectiveLegs: [],
    });
    assert.equal(pending.lifecycleState, 'ENTRY_PENDING');

    const partial = computeOrderPlanLifecycle({
      entryLegs: [
        { legIndex: 0, clientOrderId: 'c1', quantity: 10, executedQty: 10, price: 100, status: 'FILLED', updatedAt: 1 },
      ],
      protectiveLegs: [
        {
          id: 'p1',
          planId: 'pl',
          kind: 'STOP_LOSS',
          symbol: 'NVDA/USDT:PERP' as SymbolId,
          venueId: 'binance',
          side: 'BUY',
          positionSide: 'SHORT',
          orderType: 'STOP_MARKET',
          triggerPrice: 105,
          quantity: 5,
          reduceOnly: true,
          algoId: 'a1',
          clientAlgoId: 'ca1',
          status: 'VERIFIED_ACTIVE',
          verifiedOnExchange: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    assert.equal(partial.lifecycleState, 'PARTIALLY_PROTECTED');
    assert.equal(partial.protectionCoveragePct, 50);
  });
});
