import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateDeterministicCandles } from '../marketGenerator.ts';
import {
  buildStrategyChecklistSnapshot,
  evaluateSymbolRadar,
} from '../radarEngine.ts';
import {
  benchmarkAllStrategies,
  clearStrategyBenchmarkCache,
} from '../strategies/benchmark.ts';
import { getDefaultConfigForMode } from '../strategies/registry.ts';
import { buildAmbientWorkspaceContext } from './context.ts';
import { executeQuantTool, type QuantToolExecutionDeps } from './executor.ts';
import { QUANT_TOOL_NAMES } from './schemas.ts';
import type { AmbientWorkspaceContext } from './types.ts';
import { validateOllamaBaseUrl } from '../../server/agentProviders.ts';
import { authorizeMcpRequest } from '../../server/mcpServer.ts';

function createSampleAmbientContext(): AmbientWorkspaceContext {
  return {
    workspaceMode: 'LIVE',
    executionMode: 'LIVE',
    activeSymbol: 'BTC/USDT',
    activeTimeframe: '15m',
    currentPrice: 68500,
    change24hPct: 2.35,
    activeStrategy: {
      mode: 'INTRADAY_ICT_SNIPER',
      name: '日内 ICT 狙击',
      fastPeriod: 9,
      slowPeriod: 26,
      maType: 'EMA',
      winRatePct: 58.3,
      profitFactor: 1.74,
      totalTrades: 24,
    },
    selectedRegion: {
      barCount: 18,
      openPrice: 67800,
      closePrice: 68500,
      highPrice: 68720,
      lowPrice: 67500,
      priceChangePct: 1.03,
      rangePct: 1.8,
    },
    ticketDraft: {
      symbol: 'BTC/USDT',
      side: 'BUY',
      orderType: 'LIMIT',
      limitPrice: 68000,
      quantity: 0.05,
      leverage: 2,
      marketType: 'FUTURES',
      stopLossPrice: 67200,
      takeProfitPrice: 69200,
      takeProfit2Price: 70400,
      riskBudgetPct: 0.5,
      estimatedRr: 2.25,
      riskGateStatus: 'PASS',
    },
    portfolio: {
      totalEquityUsd: 10000,
      availableCashUsd: 4000,
      futuresCashUsd: 6000,
      positions: [
        {
          symbol: 'BTC/USDT',
          side: 'LONG',
          quantity: 0.04,
          avgEntryPrice: 67900,
          unrealizedPnlUsd: 24,
          unrealizedPnlPct: 0.88,
        },
      ],
      openOrders: [
        {
          id: 'ORD-1001',
          exchangeOrderId: 'EX-9991',
          symbol: 'BTC/USDT',
          side: 'BUY',
          price: 67600,
          quantity: 0.03,
          marketType: 'FUTURES',
        },
      ],
    },
  };
}

function createDeterministicDeps(ambient = createSampleAmbientContext()): QuantToolExecutionDeps {
  return {
    ambientContext: ambient,
    fetchCandles: async (symbol, timeframe, limit = 600) =>
      generateDeterministicCandles(symbol, timeframe, Math.min(800, limit)),
    fetchDerivatives: async (symbol) => ({
      symbol,
      futuresPair: 'BTCUSDT',
      supported: true,
      source: 'live-binance-fapi',
      fetchedAt: Math.floor(Date.now() / 1000),
      markPrice: 68500,
      fundingRate: -0.00015,
      nextFundingTime: null,
      openInterestContracts: 100000,
      openInterestUsd: 6_850_000_000,
      oiChangePct24h: -2.4,
      globalLongShortRatio: 1.05,
      topTraderLongShortRatio: 1.12,
      bidDepth1PctUsd: 45_000_000,
      askDepth1PctUsd: 30_000_000,
      totalDepth1PctUsd: 75_000_000,
      orderbookImbalanceRatio: 1.5,
    }),
    fetchSentiment: async (symbol) => ({
      symbol,
      saTicker: 'BTC-USD',
      saLabel: 'Bitcoin',
      isProxy: false,
      sourceMode: 'live-seeking-alpha',
      activeProviders: [],
      fetchedAt: Math.floor(Date.now() / 1000),
      events: [],
    }),
    cancelExchangeOrder: async ({ orderId, symbol }) => ({
      ok: true,
      message: `Mock canceled ${symbol} #${orderId}`,
    }),
  };
}

describe('Module 1: Strategy Benchmark & Mode-Specific Radar Checklist', () => {
  it('benchmarks all 8 strategy plugins and hits memoization cache on repeat call', () => {
    clearStrategyBenchmarkCache();
    const candles = generateDeterministicCandles('BTC/USDT', '15m', 600);
    const first = benchmarkAllStrategies({
      symbol: 'BTC/USDT',
      timeframe: '15m',
      candles,
      activeStrategyMode: 'INTRADAY_ICT_SNIPER',
    });
    assert.equal(first.rows.length, 8);
    assert.equal(first.barsEvaluated, 600);
    assert.ok(first.rows.some((r) => r.strategyMode === 'INTRADAY_ICT_SNIPER' && r.isActive));
    assert.ok(first.rows.some((r) => r.strategyMode === 'ORB_VWAP'));
    assert.ok(first.rows.some((r) => r.strategyMode === 'CONNORS_RSI2'));
    assert.ok(first.rows.some((r) => r.strategyMode === 'EWMAC_VOL_TARGET'));

    const second = benchmarkAllStrategies({
      symbol: 'BTC/USDT',
      timeframe: '15m',
      candles,
      activeStrategyMode: 'MA_ONLY',
    });
    assert.equal(second.computedAt, first.computedAt);
    assert.ok(second.rows.some((r) => r.strategyMode === 'MA_ONLY' && r.isActive));
  });

  it('produces plainSummary & 3-5 item pilot checklist across distinct strategy modes', () => {
    const candles = generateDeterministicCandles('BTC/USDT', '15m', 600);

    const ictSnap = buildStrategyChecklistSnapshot({
      symbol: 'BTC/USDT',
      timeframe: '15m',
      candles,
      strategyConfig: getDefaultConfigForMode('ICT_PRICE_ACTION'),
    });
    assert.ok(ictSnap.plainSummary.length >= 10);
    assert.ok(ictSnap.checklist.length >= 2 && ictSnap.checklist.length <= 5);
    assert.ok(
      ictSnap.checklist.every((c) => ['PASS', 'WAIT', 'WARN'].includes(c.status))
    );

    const maSnap = buildStrategyChecklistSnapshot({
      symbol: 'BTC/USDT',
      timeframe: '15m',
      candles,
      strategyConfig: getDefaultConfigForMode('MA_ONLY'),
    });
    assert.ok(maSnap.plainSummary.length >= 10);
    assert.ok(maSnap.checklist.some((c) => c.label.includes('双均线')));

    // Verify evaluateSymbolRadar populates plainSummary, checklist, and strategyBenchmark on emitted signals
    const evalRes = evaluateSymbolRadar({
      symbol: 'BTC/USDT',
      timeframe: '15m',
      candles,
      strategyConfig: getDefaultConfigForMode('MA_ICT_CONFLUENCE'),
    });
    for (const sig of evalRes.signals) {
      assert.ok(typeof sig.plainSummary === 'string' && sig.plainSummary.length > 5);
      assert.ok(Array.isArray(sig.checklist) && sig.checklist.length >= 1);
      assert.ok(sig.strategyBenchmark !== undefined);
    }
  });
});

describe('Module 2: QuantDesk AgentKit Context & 11 Tiered Tools', () => {
  it('registers exactly 11 standardized tools across Tiers 1-3', () => {
    assert.equal(QUANT_TOOL_NAMES.length, 11);
  });

  it('keeps buildAmbientWorkspaceContext compact (< 500 tokens) and honors chip toggles', () => {
    const builtFull = buildAmbientWorkspaceContext(createSampleAmbientContext());
    assert.ok(builtFull.estimatedTokens <= 500, `Expected <= 500 tokens, got ${builtFull.estimatedTokens}`);
    assert.ok(builtFull.promptBlock.includes('BTC/USDT'));
    assert.ok(builtFull.promptBlock.includes('TicketDraft:'));

    const builtMinimal = buildAmbientWorkspaceContext(createSampleAmbientContext(), ['symbol_tf']);
    assert.ok(builtMinimal.promptBlock.includes('BTC/USDT'));
    assert.ok(!builtMinimal.promptBlock.includes('TicketDraft:'));
    assert.ok(!builtMinimal.promptBlock.includes('Positions:'));
  });

  it('executes Tier-1 tools (inspect_market_structure, benchmark_strategies, simulate_order_plan)', async () => {
    const deps = createDeterministicDeps();

    const structRes = await executeQuantTool(
      'inspect_market_structure',
      { symbol: 'BTC/USDT', timeframe: '15m' },
      deps
    );
    assert.equal(structRes.ok, true);
    assert.equal(structRes.tier, 1);
    assert.ok(typeof structRes.data.currentPrice === 'number');

    const benchRes = await executeQuantTool(
      'benchmark_strategies',
      { symbol: 'BTC/USDT', timeframe: '15m', lookbackBars: 500 },
      deps
    );
    assert.equal(benchRes.ok, true);
    assert.ok(Array.isArray(benchRes.data.strategies));
    assert.equal((benchRes.data.strategies as unknown[]).length, 8);

    const simRes = await executeQuantTool(
      'simulate_order_plan',
      {
        symbol: 'BTC/USDT',
        side: 'BUY',
        entryPrice: 68000,
        stopLossPrice: 67000,
        tp1Price: 69500,
        tp2Price: 71000,
        riskBudgetPct: 0.5,
        leverage: 2,
      },
      deps
    );
    assert.equal(simRes.ok, true);
    assert.equal(simRes.data.tp1Rr, 1.5);
    assert.equal(simRes.data.tp2Rr, 3);
    assert.equal(simRes.data.blendedRr, 2.25);
    assert.ok(Number(simRes.data.maxStopLossUsd) <= 55); // 0.5% of $10,000 = $50

    // Reject inverted geometry
    const badSim = await executeQuantTool(
      'simulate_order_plan',
      {
        symbol: 'BTC/USDT',
        side: 'BUY',
        entryPrice: 68000,
        stopLossPrice: 69000,
        tp1Price: 67000,
      },
      deps
    );
    assert.equal(badSim.ok, false);
  });

  it('emits structured Tier-2 UI directives without ever auto-submitting orders', async () => {
    const deps = createDeterministicDeps();
    const prefillRes = await executeQuantTool(
      'ui_prefill_order_ticket',
      {
        symbol: 'BTC/USDT',
        side: 'BUY',
        orderType: 'LIMIT',
        limitPrice: 68000,
        stopLossPrice: 67000,
        takeProfitPrice: 69500,
        takeProfit2Price: 71000,
        reason: '回踩多OB支撑且 50/50 综合盈亏比 2.25R',
      },
      deps
    );
    assert.equal(prefillRes.ok, true);
    assert.equal(prefillRes.tier, 2);
    assert.equal(prefillRes.data.autoSubmitted, false);
    assert.equal(prefillRes.uiDirective?.type, 'PREFILL_ORDER_TICKET');

    const switchRes = await executeQuantTool(
      'ui_switch_active_strategy',
      {
        strategyMode: 'SWING_VOL_TREND',
        timeframe: '4h',
        reason: '4h 波段趋势下波动率跟踪 PF 最优',
      },
      deps
    );
    assert.equal(switchRes.ok, true);
    assert.equal(switchRes.uiDirective?.type, 'SWITCH_ACTIVE_STRATEGY');
  });

  it('enforces Tier-3 human approval interrupt for exchange_cancel_open_order', async () => {
    const deps = createDeterministicDeps();

    // Without approvalGranted -> MUST pause with APPROVAL_REQUIRED
    const blocked = await executeQuantTool(
      'exchange_cancel_open_order',
      {
        orderId: 'ORD-1001',
        symbol: 'BTC/USDT',
        reason: '价格已突破失效取消线',
      },
      { ...deps, approvalGranted: false }
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.tier, 3);
    assert.equal(blocked.data.status, 'APPROVAL_REQUIRED');
    assert.ok(blocked.approvalRequest?.approvalId);

    // With explicit approvalGranted -> executes cleanly
    const approved = await executeQuantTool(
      'exchange_cancel_open_order',
      {
        orderId: 'ORD-1001',
        symbol: 'BTC/USDT',
        reason: '价格已突破失效取消线',
      },
      { ...deps, approvalGranted: true }
    );
    assert.equal(approved.ok, true);
    assert.equal(approved.data.status, 'CANCELED');
  });
});

describe('Module 3: MCP Auth Guard & Ollama SSRF Protection', () => {
  it('enforces Bearer token or strict localhost access for /mcp', () => {
    // Unset token: allows localhost, blocks remote IP & X-Forwarded-For
    assert.equal(
      authorizeMcpRequest({ remoteAddress: '127.0.0.1' }).allowed,
      true
    );
    assert.equal(
      authorizeMcpRequest({ remoteAddress: '::ffff:127.0.0.1' }).allowed,
      true
    );
    assert.equal(
      authorizeMcpRequest({ remoteAddress: '203.0.113.42' }).allowed,
      false
    );
    assert.equal(
      authorizeMcpRequest({ remoteAddress: '127.0.0.1', forwardedFor: '203.0.113.42' }).allowed,
      false
    );

    // Configured token: requires exact timing-safe Bearer header
    assert.equal(
      authorizeMcpRequest({
        remoteAddress: '203.0.113.42',
        configuredToken: 'secret-token-123',
        authorizationHeader: 'Bearer secret-token-123',
      }).allowed,
      true
    );
    assert.equal(
      authorizeMcpRequest({
        remoteAddress: '127.0.0.1',
        configuredToken: 'secret-token-123',
        authorizationHeader: 'Bearer wrong-token',
      }).allowed,
      false
    );
  });

  it('restricts Ollama Base URL strictly to localhost loopback to prevent SSRF', () => {
    assert.equal(
      validateOllamaBaseUrl('http://localhost:11434/v1'),
      'http://localhost:11434/v1'
    );
    assert.equal(
      validateOllamaBaseUrl('http://127.0.0.1:11434/v1/'),
      'http://127.0.0.1:11434/v1'
    );
    assert.throws(() => validateOllamaBaseUrl('http://169.254.169.254/latest/meta-data/'));
    assert.throws(() => validateOllamaBaseUrl('http://10.0.0.1:11434/v1'));
    assert.throws(() => validateOllamaBaseUrl('https://evil.example.com/v1'));
  });
});
