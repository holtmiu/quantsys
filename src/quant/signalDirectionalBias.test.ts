import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAmbientWorkspaceContext } from './agentKit/context.ts';
import { executeQuantTool } from './agentKit/executor.ts';
import { evaluateStrategyStudyAlert } from './chartRegion.ts';
import {
  buildProjectionFromRadarSignal,
  buildWatchAlertsFromAnomalySignal,
  hasValidTradeSetupGeometry,
  isActionTypePrefillable,
  isSignalActionableForOrder,
  resolveSignalActionability,
} from './priceAlerts.ts';
import {
  buildStrategyChecklistSnapshot,
  DEFAULT_RADAR_THRESHOLDS,
  evaluateSymbolRadar,
} from './radarEngine.ts';
import { getStrategyPlugin } from './strategies/registry.ts';
import type {
  AddPositionPlan,
  Candle,
  MaStrategyConfig,
  RadarSignalItem,
} from './types.ts';

const DEFAULT_CFG: MaStrategyConfig = {
  ...getStrategyPlugin('MA_ICT_CONFLUENCE').defaultConfig,
  strategyMode: 'MA_ICT_CONFLUENCE',
  fastPeriod: 9,
  slowPeriod: 26,
  maType: 'EMA',
  stopLossPct: 2.5,
  takeProfitPct: 6,
  allowShort: true,
};

function makeCandles(
  count: number,
  priceAt: (i: number) => { open: number; high: number; low: number; close: number; volume: number },
  startSec = 1_765_000_000,
  stepSec = 900
): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const p = priceAt(i);
    out.push({
      time: startSec + i * stepSec,
      open: Number(p.open.toFixed(4)),
      high: Number(p.high.toFixed(4)),
      low: Number(p.low.toFixed(4)),
      close: Number(p.close.toFixed(4)),
      volume: Number(p.volume.toFixed(2)),
    });
  }
  return out;
}

/** Smooth bearish downtrend with structural lower highs / lower lows and rally bounce into supply */
function buildBearishDowntrendCandles(count = 260): Candle[] {
  return makeCandles(count, (i) => {
    const base = 240 - i * 0.28 + Math.sin(i / 5) * 1.6;
    // Small dead-cat bounce in the last 8 bars inside a sustained downtrend
    const bounce = i >= count - 8 ? (i - (count - 8)) * 0.22 : 0;
    const close = Math.max(40, base + bounce);
    const open = i === 0 ? close + 0.3 : close + (i >= count - 8 ? -0.18 : 0.32);
    const high = Math.max(open, close) + 0.65;
    const low = Math.min(open, close) - 0.55;
    return { open, high, low, close, volume: 1200 + (i % 7) * 90 };
  });
}

/** Tight horizontal ranging/choppy market with zero trend conviction */
function buildRangingChoppyCandles(count = 240): Candle[] {
  return makeCandles(count, (i) => {
    const mid = 210 + Math.sin(i * 0.55) * 0.9 + Math.cos(i * 1.1) * 0.45;
    const prevMid = 210 + Math.sin((i - 1) * 0.55) * 0.9 + Math.cos((i - 1) * 1.1) * 0.45;
    const open = i === 0 ? mid : prevMid;
    const close = mid;
    const high = Math.max(open, close) + 0.35;
    const low = Math.min(open, close) - 0.35;
    return { open, high, low, close, volume: 950 + (i % 5) * 40 };
  });
}

/** Flat sideways base ending in a huge directionless volume/wick spike (AMZN-like anomaly) */
function buildDirectionlessAnomalyCandles(count = 240): Candle[] {
  return makeCandles(count, (i) => {
    if (i === count - 1) {
      // Huge two-sided wick doji with 6x volume spike and ~2.8% shock range, neutral close
      return {
        open: 210.0,
        high: 215.9,
        low: 204.2,
        close: 210.15,
        volume: 8500,
      };
    }
    const base = 210 + Math.sin(i * 0.45) * 0.8;
    const open = base - 0.1;
    const close = base + 0.1;
    return {
      open,
      high: base + 0.4,
      low: base - 0.4,
      close,
      volume: 1000 + (i % 4) * 50,
    };
  });
}

function makeAmznSpotAddPlan(): AddPositionPlan {
  return {
    scope: 'SPOT_SCALING_REFERENCE',
    symbol: 'AMZN.US',
    symbolName: 'Amazon.com',
    precision: 2,
    currency: 'USD',
    currentPrice: 205.5,
    holdingQty: 0,
    avgCostPrice: null,
    unrealizedPnlPct: null,
    rsi14: 41.2,
    ictZone: 'DISCOUNT',
    statusSummary: '独立现货分批买入参考',
    tiers: [
      {
        tier: 1,
        label: '1档支撑低吸',
        price: 201.0,
        distancePct: -2.19,
        suggestedAddRatioPct: 35,
        projectedAvgCost: 201.0,
        basis: 'VPVR VAL 支撑参考',
        triggerCondition: '回踩企稳后分批考虑',
      },
      {
        tier: 2,
        label: '2档深度低吸',
        price: 196.5,
        distancePct: -4.38,
        suggestedAddRatioPct: 65,
        projectedAvgCost: 198.08,
        basis: '前低流动性区间',
        triggerCondition: '流动性扫损收回后考虑',
      },
    ],
    invalidationPrice: 192.0,
    invalidationReason: '有效跌破 192.00 放弃现货分批计划',
  };
}

test('P0 AMZN.US reproduction: ANOMALY_MOVE with addPlan NEVER fabricates LONG projection or 1.5R/2.5R targets', () => {
  const amznAnomalySignal: RadarSignalItem = {
    id: 'radar-AMZN.US-15m-ANOMALY_MOVE',
    symbol: 'AMZN.US',
    symbolName: 'Amazon.com',
    precision: 2,
    currency: 'USD',
    timeframe: '15m',
    kind: 'ANOMALY_MOVE',
    severity: 'MEDIUM',
    score: 68,
    currentPrice: 205.5,
    change24hPct: -1.8,
    recentMovePct: -1.2,
    volumeSpikeRatio: 3.2,
    rsi14: 41.2,
    headline: 'AMZN.US 放量异动（3.2x 量能）',
    summary: '短线放量波动，方向尚未确认。',
    reasons: ['成交量放大至均值 3.2 倍'],
    actionLabel: '查看异动观察',
    timestamp: 1_765_000_000,
    // Even if a caller/legacy payload mistakenly attaches addPlan without tradeSetup:
    addPlan: makeAmznSpotAddPlan(),
    telemetry: {
      symbol: 'AMZN.US',
      symbolName: 'Amazon.com',
      assetClass: 'US_HK_EQUITY',
      timeframe: '15m',
      timestamp: 1_765_000_000,
      currentPrice: 205.5,
      precision: 2,
      currency: 'USD',
      change24hPct: -1.8,
      recentMovePct: -1.2,
      anomalyTriggers: ['3.2x 放量异动'],
      structureAndVpvr: {
        ictBias: 'BEARISH',
        zone: 'DISCOUNT',
        dealingRangePct: 34,
        rangeHigh: 218,
        rangeLow: 198,
        equilibrium: 208,
        pocPrice: 209.2,
        vahPrice: 213.4,
        valPrice: 201.0,
        overheadLvnVacuum: false,
        downsideLvnVacuum: false,
        acceptanceState: 'NEUTRAL',
        acceptanceNote: null,
        nearestResistances: [
          { label: '空头 OB', price: 209.8, distancePct: 2.09, kind: 'BEAR_OB' },
        ],
        nearestSupports: [
          { label: 'VPVR VAL', price: 201.0, distancePct: -2.19, kind: 'VAL' },
        ],
        recentStructureEvents: [],
        recentLiquiditySweeps: [],
      },
      trendAndExtremes: {
        maAlignment: 'BEARISH',
        ema9: 206.4,
        ema26: 208.1,
        ema50: 209.5,
        ema200: 211.5,
        aboveEma200: false,
        zScore20: -1.3,
        zScoreState: 'LOW_1SD',
        zScoreLabel: '偏低 (-1.30σ)',
        keltnerState: 'INSIDE',
        keltnerUpper: 210.5,
        keltnerMiddle: 207.2,
        keltnerLower: 203.9,
        rsi14: 41.2,
        atr14: 1.9,
        atrPct: 0.92,
        volumeSpikeRatio: 3.2,
      },
      strategyReferences: [],
      derivativesAndMicrostructure: {
        supported: false,
        fundingRatePct: null,
        oiChangePct24h: null,
        globalLongShortRatio: null,
        topTraderLongShortRatio: null,
        orderbookBidAskRatio1Pct: null,
        bidDepth1PctUsd: null,
        askDepth1PctUsd: null,
        orderbookTag: null,
        cmeReferencePrice: null,
        cmeGapPct: null,
        cmeGapNote: null,
        sessionRegime: 'US_ETF_ACTIVE',
        sessionLabel: '常规时段',
        saCompositeScore: null,
        pricedInStatus: 'NONE',
        pricedInNote: null,
        featureTags: [],
      },
    },
  };

  // Requirement 1, 2, 3, 4, 6: must NOT produce a LONG projection or 1.5R/2.5R targets
  assert.equal(resolveSignalActionability(amznAnomalySignal), 'WATCH_ONLY');
  assert.equal(buildProjectionFromRadarSignal(amznAnomalySignal), null);
  assert.equal(isSignalActionableForOrder(amznAnomalySignal), false);

  // Requirement 2: ANOMALY_MOVE generates neutral observation alerts (resistance ABOVE & support BELOW)
  const watchAlerts = buildWatchAlertsFromAnomalySignal(amznAnomalySignal, 205.5, [], 1_765_000_000);
  assert.equal(watchAlerts.length, 2);
  const aboveAlert = watchAlerts.find((a) => a.condition === 'ABOVE');
  const belowAlert = watchAlerts.find((a) => a.condition === 'BELOW');
  assert.ok(aboveAlert && aboveAlert.targetPrice === 209.8, 'Expected neutral overhead resistance watch alert');
  assert.ok(belowAlert && belowAlert.targetPrice === 201.0, 'Expected neutral downside support watch alert');
});

test('Bearish downtrend scenario: zero bogus LONG bias, symmetric SHORT geometry & target provenance', () => {
  const bearishCandles = buildBearishDowntrendCandles(260);
  const evalRes = evaluateSymbolRadar({
    symbol: 'AMZN.US',
    timeframe: '15m',
    candles: bearishCandles,
    strategyConfig: DEFAULT_CFG,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  // Spot addPlan remains isolated on evalRes.addPlan with SPOT_SCALING_REFERENCE scope
  if (evalRes.addPlan) {
    assert.equal(evalRes.addPlan.scope, 'SPOT_SCALING_REFERENCE');
  }

  for (const sig of evalRes.signals) {
    // No ANOMALY_MOVE may ever produce a chart projection or order prefill
    if (sig.kind === 'ANOMALY_MOVE') {
      assert.equal(sig.actionability, 'WATCH_ONLY');
      assert.equal(sig.signalDirection, 'NEUTRAL');
      assert.equal(sig.tradeSetup, undefined);
      assert.equal(sig.addPlan, undefined);
      assert.equal(buildProjectionFromRadarSignal(sig), null);
      assert.equal(isSignalActionableForOrder(sig), false);
    }

    // No signal without explicit tradeSetup may project or prefill
    if (!sig.tradeSetup) {
      assert.equal(buildProjectionFromRadarSignal(sig), null);
    }

    // In a clean bearish downtrend, any SHORT_OPPORTUNITY must have valid SHORT geometry & provenance
    if (sig.kind === 'SHORT_OPPORTUNITY' && sig.tradeSetup) {
      assert.equal(sig.tradeSetup.direction, 'SELL');
      assert.equal(sig.signalDirection, 'SHORT');
      assert.equal(sig.addPlan, undefined, 'SHORT_OPPORTUNITY must not attach spot addPlan');
      assert.equal(hasValidTradeSetupGeometry(sig.tradeSetup), true);
      assert.ok(sig.tradeSetup.stopLossPrice > sig.tradeSetup.entryPrice);
      assert.ok((sig.tradeSetup.tp1Price ?? sig.tradeSetup.targetPrice) < sig.tradeSetup.entryPrice);
      assert.ok(
        sig.tradeSetup.tp1Source === 'MARKET_STRUCTURE' ||
          sig.tradeSetup.tp1Source === 'ATR_VOLATILITY',
        `Expected explicit tp1Source, got ${sig.tradeSetup.tp1Source}`
      );
      assert.ok(
        sig.tradeSetup.tp2Source === 'MARKET_STRUCTURE' ||
          sig.tradeSetup.tp2Source === 'ATR_VOLATILITY',
        `Expected explicit tp2Source, got ${sig.tradeSetup.tp2Source}`
      );
      // ATR fallback must never disguise itself as structural '第一支撑位'
      if (sig.tradeSetup.tp1Source === 'ATR_VOLATILITY') {
        assert.ok(
          !sig.tradeSetup.tp1Basis?.includes('第一支撑位'),
          'ATR target must not be mislabeled as 第一支撑位'
        );
      }

      const proj = buildProjectionFromRadarSignal(sig);
      if (resolveSignalActionability(sig) === 'ACTIONABLE') {
        assert.ok(proj !== null);
        assert.equal(proj!.direction, 'SHORT');
        assert.equal(proj!.tp1Source, sig.tradeSetup.tp1Source);
        assert.equal(proj!.tp2Source, sig.tradeSetup.tp2Source);
      }
    }

    // Never emit an actionable LONG trade plan in a strict persistent downtrend
    if (sig.kind === 'LONG_OPPORTUNITY') {
      assert.notEqual(
        resolveSignalActionability(sig),
        'ACTIONABLE',
        'Persistent bearish downtrend must not produce an actionable LONG entry plan'
      );
    }
  }
});

test('Ranging / choppy scenario: neutral direction, no fabricated LONG/2.1R study alert, blocked prefill & projection', () => {
  const choppyCandles = buildRangingChoppyCandles(240);
  const evalRes = evaluateSymbolRadar({
    symbol: 'AMZN.US',
    timeframe: '15m',
    candles: choppyCandles,
    strategyConfig: DEFAULT_CFG,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  // Ensure no bogus actionable LONG projection in flat chop
  for (const sig of evalRes.signals) {
    if (sig.kind === 'ANOMALY_MOVE' || !sig.tradeSetup) {
      assert.equal(buildProjectionFromRadarSignal(sig), null);
      assert.equal(isSignalActionableForOrder(sig), false);
    }
  }

  const snap = buildStrategyChecklistSnapshot({
    symbol: 'AMZN.US',
    timeframe: '15m',
    candles: choppyCandles,
    strategyConfig: DEFAULT_CFG,
  });
  if (!snap.canProject) {
    assert.equal(snap.tradeSetup, undefined);
    assert.equal(snap.canPrefill, false);
  }

  const studyAlert = evaluateStrategyStudyAlert({
    symbol: 'AMZN.US',
    timeframe: '15m',
    candles: choppyCandles,
    config: DEFAULT_CFG,
    stopLossPct: DEFAULT_CFG.stopLossPct,
    takeProfitPct: DEFAULT_CFG.takeProfitPct,
  });
  if (studyAlert.direction === 'WAIT') {
    assert.equal(studyAlert.studySetup.invalidationStop, 0);
    assert.equal(studyAlert.studySetup.targetLevel, 0);
    assert.equal(studyAlert.studySetup.riskRewardRatio, 0);
  }
});

test('Directionless volume/volatility anomaly scenario: ANOMALY_MOVE is strictly WATCH_ONLY and isolated from spot addPlan', () => {
  const anomalyCandles = buildDirectionlessAnomalyCandles(240);
  const evalRes = evaluateSymbolRadar({
    symbol: 'AMZN.US',
    timeframe: '15m',
    candles: anomalyCandles,
    strategyConfig: DEFAULT_CFG,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  const anomaly = evalRes.signals.find((s) => s.kind === 'ANOMALY_MOVE');
  assert.ok(anomaly, 'Expected ANOMALY_MOVE to trigger on 6x directionless volume/wick shock');
  assert.equal(anomaly!.actionability, 'WATCH_ONLY');
  assert.equal(anomaly!.signalDirection, 'NEUTRAL');
  assert.equal(anomaly!.tradeSetup, undefined);
  assert.equal(anomaly!.addPlan, undefined);
  assert.equal(buildProjectionFromRadarSignal(anomaly), null);
  assert.equal(isSignalActionableForOrder(anomaly), false);

  if (evalRes.addPlan) {
    assert.equal(evalRes.addPlan.scope, 'SPOT_SCALING_REFERENCE');
  }
});

test('NO_TRADE & WATCH_ONLY hard guards across Radar, Chart, AI Context, AgentKit Executor & MCP', async () => {
  // 1. Even if a signal carries a valid tradeSetup, explicit WATCH_ONLY / NO_TRADE blocks projection & order prefill
  const watchOnlyWithSetup: RadarSignalItem = {
    id: 'radar-TEST-WATCH',
    symbol: 'AMZN.US',
    symbolName: 'Amazon.com',
    precision: 2,
    currency: 'USD',
    timeframe: '15m',
    kind: 'LONG_OPPORTUNITY',
    actionability: 'WATCH_ONLY',
    signalDirection: 'LONG',
    severity: 'MEDIUM',
    score: 52,
    currentPrice: 205,
    change24hPct: -0.4,
    recentMovePct: -0.2,
    volumeSpikeRatio: 1.1,
    rsi14: 48,
    headline: '宏观静默期暂停挂单',
    summary: '仅观察',
    reasons: ['宏观事件窗口'],
    actionLabel: '仅观察',
    timestamp: 1_765_000_000,
    tradeSetup: {
      direction: 'BUY',
      entryPrice: 204,
      stopLossPrice: 200,
      tp1Price: 210,
      tp1Source: 'MARKET_STRUCTURE',
      tp2Price: 214,
      tp2Source: 'ATR_VOLATILITY',
      targetPrice: 214,
      riskRewardRatio: 2.0,
      entryMode: 'PULLBACK_LIMIT',
    },
  };
  const noTradeSignal: RadarSignalItem = {
    ...watchOnlyWithSetup,
    id: 'radar-TEST-NOTRADE',
    actionability: 'NO_TRADE',
  };

  assert.equal(buildProjectionFromRadarSignal(watchOnlyWithSetup), null);
  assert.equal(isSignalActionableForOrder(watchOnlyWithSetup), false);
  assert.equal(buildProjectionFromRadarSignal(noTradeSignal), null);
  assert.equal(isSignalActionableForOrder(noTradeSignal), false);
  assert.equal(isActionTypePrefillable('WAIT'), false);
  assert.equal(isActionTypePrefillable('WATCH_ONLY'), false);
  assert.equal(isActionTypePrefillable('NO_TRADE'), false);
  assert.equal(isActionTypePrefillable('SHORT'), true);
  assert.equal(isActionTypePrefillable('LONG'), true);

  // 2. Ambient AI / MCP workspace context omits executable plan for WATCH_ONLY / NO_TRADE
  const ambient = buildAmbientWorkspaceContext({
    workspaceMode: 'PAPER',
    executionMode: 'PAPER',
    activeSymbol: 'AMZN.US',
    activeTimeframe: '15m',
    currentPrice: 205.5,
    change24hPct: -1.8,
    activeStrategy: {
      mode: 'MA_ICT_CONFLUENCE',
      name: 'MA+ICT',
      fastPeriod: 9,
      slowPeriod: 26,
      maType: 'EMA',
    },
    portfolio: {
      totalEquityUsd: 10000,
      availableCashUsd: 10000,
      futuresCashUsd: 5000,
      positions: [],
      openOrders: [],
    },
    activeRadarSignal: {
      id: 'radar-AMZN.US-15m-ANOMALY_MOVE',
      kind: 'ANOMALY_MOVE',
      actionability: 'WATCH_ONLY',
      direction: 'NEUTRAL',
      score: 65,
      plainSummary: '放量无方向异动，仅观察',
    },
  });
  assert.match(ambient.promptBlock, /ActiveRadarSignal: kind=ANOMALY_MOVE actionability=WATCH_ONLY dir=NEUTRAL/);
  assert.match(ambient.promptBlock, /NO_EXECUTABLE_PLAN\(observation_only\)/);

  // 3. AgentKit executor guards: propose_action_card, ui_prefill_order_ticket, ui_project_plan_on_chart
  const deps = {
    fetchCandles: async () => buildRangingChoppyCandles(120),
    ambientContext: ambient.snapshot,
  };

  const watchCardRes = await executeQuantTool(
    'propose_action_card',
    {
      symbol: 'AMZN.US',
      timeframe: '15m',
      actionType: 'WATCH_ONLY',
      title: 'AMZN 放量异动仅观察',
      thesisSummary: '当前处于震荡放量期，无明确多空方向，仅观察上下边界。',
      entryPrice: 205,
      stopLossPrice: 200,
      tp1Price: 215,
    },
    deps
  );
  assert.equal(watchCardRes.ok, true);
  assert.equal(watchCardRes.data.actionability, 'WATCH_ONLY');
  assert.equal(watchCardRes.data.canPrefill, false);
  assert.equal(watchCardRes.data.canProject, false);
  assert.equal(watchCardRes.data.entryPrice, undefined, 'WATCH_ONLY card must strip executable entryPrice');

  const noTradePrefillRes = await executeQuantTool(
    'ui_prefill_order_ticket',
    {
      symbol: 'AMZN.US',
      side: 'BUY',
      limitPrice: 205,
      stopLossPrice: 200,
      takeProfitPrice: 212,
      actionability: 'NO_TRADE',
      reason: 'Should be blocked',
    },
    deps
  );
  assert.equal(noTradePrefillRes.ok, false);
  assert.equal(noTradePrefillRes.data.error, 'NON_ACTIONABLE_SIGNAL_BLOCKED');

  const invalidProjRes = await executeQuantTool(
    'ui_project_plan_on_chart',
    {
      symbol: 'AMZN.US',
      timeframe: '15m',
      direction: 'SHORT',
      title: 'Invalid inverted short',
      entryPrice: 205,
      stopLossPrice: 200, // Inverted for SHORT!
      tp1Price: 210, // Inverted for SHORT!
    },
    deps
  );
  assert.equal(invalidProjRes.ok, false);
  assert.equal(invalidProjRes.data.error, 'INVALID_PROJECTION_GEOMETRY');

  const validShortProjRes = await executeQuantTool(
    'ui_project_plan_on_chart',
    {
      symbol: 'AMZN.US',
      timeframe: '15m',
      direction: 'SHORT',
      title: '空头结构反弹做空',
      entryPrice: 209.5,
      stopLossPrice: 212.0,
      tp1Price: 204.0,
      tp2Price: 201.0,
      tp1Source: 'MARKET_STRUCTURE',
      tp2Source: 'ATR_VOLATILITY',
    },
    deps
  );
  assert.equal(validShortProjRes.ok, true);
  assert.equal(validShortProjRes.data.direction, 'SHORT');
  assert.equal(validShortProjRes.data.tp1Source, 'MARKET_STRUCTURE');
  assert.equal(validShortProjRes.data.tp2Source, 'ATR_VOLATILITY');
});
