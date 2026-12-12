import test from 'node:test';
import assert from 'node:assert/strict';
import { computeExecutableOrderPlan } from './orderSizing.ts';
import { validateOrderRisk } from './risk.ts';
import { analyzeIctPriceAction } from './ict.ts';
import { runMaTrendBacktest } from './backtest.ts';
import {
  countActiveRadarBadgeSignals,
  evaluateSymbolRadar,
  isEquitySessionClosed,
} from './radarEngine.ts';
import { createPriceAlert, evaluatePriceAlerts } from './priceAlerts.ts';
import { evaluateStrategyStudyAlert } from './chartRegion.ts';
import {
  resetOrderbookImbalanceEmaCache,
  smoothOrderbookImbalanceRatio,
} from '../server/derivativesData.ts';
import type { Candle, MaStrategyConfig, OrderRecord, RadarSignalItem, RiskConfig } from './types.ts';

const BASE_RISK_CONFIG: RiskConfig = {
  maxPositionPct: 30,
  maxOrderNotionalUsdt: 50000,
  maxDailyDrawdownPct: 5,
  maxOpenPositions: 10,
  defaultStopLossPct: 2,
  defaultTakeProfitPct: 5,
};

const BASE_STRATEGY_CONFIG: MaStrategyConfig = {
  strategyMode: 'MA_ICT_CONFLUENCE',
  fastPeriod: 9,
  slowPeriod: 26,
  maType: 'EMA',
  positionSizePct: 25,
  stopLossPct: 2.5,
  takeProfitPct: 6,
  atrFilterEnabled: false,
  atrPeriod: 14,
  commissionBps: 4,
  slippageBps: 2,
  initialCapital: 100000,
  allowShort: true,
  ictSwingLookback: 3,
};

test('1. orderSizing risk-based sizing (以损定仓) sizes qty by maxRiskUsd / stopDistanceRatio', () => {
  const wallet = {
    executionMode: 'PAPER' as const,
    paperCashUsd: 10000,
    paperFuturesCashUsd: 10000,
    liveSpotAvailableUsd: 0,
    liveFuturesAvailableUsd: 0,
    liveEarnUsd: 0,
    liveTotalEquityUsd: 0,
    liveAccountSynced: false,
  };

  // Equity = $4,240, riskBudget = 0.5% => maxRiskUsd = $21.20
  // Entry = 50000, SL = 49000 (2% stop distance) => target notional = 21.2 / 0.02 = $1,060 => qty = 0.021 BTC
  const plan = computeExecutableOrderPlan({
    wallet,
    requestedMarketType: 'FUTURES',
    currentMarketType: 'FUTURES',
    supportsFutures: true,
    side: 'BUY',
    requestedFuturesAction: 'OPEN_LONG',
    entryPrice: 50000,
    stopLossPrice: 49000,
    riskBudgetPct: 0.5,
    accountEquityUsd: 4240,
    leverage: 3,
    lotSize: 0.001,
    qtyPrecision: 3,
    contractMultiplier: 1,
    allocationPct: 0.25,
    maxOrderNotionalUsd: 50000,
    minNotionalUsd: 5,
  });

  assert.ok(plan.riskBasedSizing);
  assert.equal(plan.riskBasedSizing.enabled, true);
  assert.equal(plan.quantity, 0.021);
  assert.ok(Math.abs(plan.riskBasedSizing.maxRiskUsd - 21.2) < 0.01);
  assert.ok(plan.riskBasedSizing.estimatedMaxLossUsd <= 21.21);
  assert.ok(plan.riskBasedSizing.equityPctAtRisk <= 0.51);
});

test('2. ict computeDealingRange preserves 60-bar origin low during high-level sideways consolidation', () => {
  const startSec = 1760000000;
  const candles: Candle[] = [];
  // Bars 0..19: base around 45,600 then rally strongly to 48,000
  for (let i = 0; i < 20; i++) {
    const close = i < 5 ? 45650 : 45650 + (i - 4) * 160;
    candles.push({
      time: startSec + i * 3600,
      open: close - 40,
      high: close + 60,
      low: i === 2 ? 45600 : close - 80,
      close,
      volume: 1000,
    });
  }
  // Bars 20..55: tight high-level chop creating >3 tiny fractal lows around 47,700
  for (let i = 20; i < 56; i++) {
    const wave = Math.sin(i * 1.1) * 90;
    const close = 47850 + wave;
    candles.push({
      time: startSec + i * 3600,
      open: close - 20,
      high: close + 80,
      low: close - 80,
      close,
      volume: 800,
    });
  }
  // Final bar breaks to a brand-new high 48,350 before 3-bar right-side confirmation
  candles.push({
    time: startSec + 56 * 3600,
    open: 47950,
    high: 48350,
    low: 47900,
    close: 48300,
    volume: 1500,
  });

  const ict = analyzeIctPriceAction(candles, { swingLookback: 3 });
  assert.ok(ict.dealingRange);
  assert.ok(
    ict.dealingRange.rangeLow <= 45650,
    `Expected rangeLow <= 45650, got ${ict.dealingRange.rangeLow}`
  );
  assert.ok(
    ict.dealingRange.rangeHigh >= 48350,
    `Expected rangeHigh >= 48350, got ${ict.dealingRange.rangeHigh}`
  );
});

test('3. backtest SWING_VOL_TREND slow-MA slope + spread filter suppresses flat chop whipsaws', () => {
  const startSec = 1760000000;
  const chopCandles: Candle[] = Array.from({ length: 140 }, (_, i) => {
    const close = 100 + Math.sin(i / 3) * 0.35;
    const open = i === 0 ? 100 : 100 + Math.sin((i - 1) / 3) * 0.35;
    return {
      time: startSec + i * 3600,
      open,
      high: Math.max(open, close) + 0.2,
      low: Math.min(open, close) - 0.2,
      close,
      volume: 1000,
    };
  });

  const res = runMaTrendBacktest(chopCandles, {
    ...BASE_STRATEGY_CONFIG,
    strategyMode: 'SWING_VOL_TREND',
    fastPeriod: 20,
    slowPeriod: 50,
  });

  assert.equal(res.trades.length, 0, 'Flat chop should not trigger SWING_VOL_TREND whipsaw entries');
});

test('4. risk validateOrderRisk includes active same-symbol OPEN limit orders in exposure cap', () => {
  const existingOpenLimit: OrderRecord = {
    id: 'ORD-OPEN-1',
    symbol: 'BTC/USDT',
    exchange: 'paper',
    side: 'BUY',
    type: 'LIMIT',
    quantity: 0.4,
    price: 50000, // $20,000 notional = 20% of $100,000 equity
    notionalUsdt: 20000,
    feeUsdt: 0,
    status: 'OPEN',
    timestamp: 1760000000,
    executionMode: 'PAPER',
    source: 'MANUAL',
  };

  // Placing a second $15,000 limit order => combined 35% > 30% maxPositionPct => MUST REJECT!
  const check = validateOrderRisk({
    order: {
      symbol: 'BTC/USDT',
      exchange: 'paper',
      side: 'BUY',
      type: 'LIMIT',
      quantity: 0.3,
      price: 50000,
      executionMode: 'PAPER',
      source: 'MANUAL',
    },
    accountEquityUsdt: 100000,
    positions: [],
    openOrders: [existingOpenLimit],
    dailyPnlPct: 0,
    riskConfig: BASE_RISK_CONFIG,
    circuitBreakerTripped: false,
  });

  assert.equal(check.approved, false);
  assert.ok(check.reason.includes('含未成交挂单'));
  assert.ok(check.projectedExposurePct >= 34.9);
});

test('5. radarEngine SHORT holding loss triggers REDUCE_RISK + closed equity excluded from badge count', () => {
  const startSec = 1760000000;
  // Uptrend where price is 112 while SHORT entry was 100 (-12% unrealized loss on short)
  const candles: Candle[] = Array.from({ length: 90 }, (_, i) => {
    const close = 96 + (i / 89) * 16;
    return {
      time: startSec + i * 3600,
      open: close - 0.15,
      high: close + 0.3,
      low: close - 0.3,
      close,
      volume: 1000,
    };
  });

  const evalRes = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles,
    holding: {
      symbol: 'BTC/USDT',
      side: 'SHORT',
      quantity: 1,
      avgCostPrice: 100,
      source: 'PAPER',
    },
    strategyConfig: BASE_STRATEGY_CONFIG,
  });

  const sig = evalRes.signals.find((s) => s.kind === 'REDUCE_RISK');
  assert.ok(sig, 'Expected SHORT holding losing >10% to trigger REDUCE_RISK');
  assert.equal(sig.holdingContext?.side, 'SHORT');
  assert.ok((sig.holdingContext?.unrealizedPnlPct ?? 0) <= -10);

  // Saturday UTC => US equity closed, crypto open
  const saturdayMs = Date.UTC(2026, 11, 12, 18, 0, 0);
  assert.equal(isEquitySessionClosed('NVDA.US', saturdayMs).closed, true);
  assert.equal(isEquitySessionClosed('BTC/USDT', saturdayMs).closed, false);

  const badgeCount = countActiveRadarBadgeSignals([
    { ...sig, symbol: 'BTC/USDT', marketClosed: false },
    { ...sig, id: 'SIG-NVDA', symbol: 'NVDA.US', marketClosed: true },
  ]);
  assert.equal(badgeCount, 1);
});

test('6. priceAlerts requireReversalConfirm arms on touch and waits for lower-wick or bid recovery', () => {
  const alert = createPriceAlert({
    symbol: 'BTC/USDT',
    targetPrice: 47000,
    currentPrice: 47600,
    condition: 'BELOW',
    label: '回踩多OB',
    requireReversalConfirm: true,
    nowSec: 1000,
  });

  // Step 1: Knife-fall bar touches 46950 and closes on its low with thin bids (0.52x) => ARMED only, NOT triggered!
  const step1 = evaluatePriceAlerts(
    [alert],
    { 'BTC/USDT': 46950 },
    { 'BTC/USDT': 47200 },
    1060,
    {
      'BTC/USDT': {
        latestCandle: {
          time: 1060,
          open: 47200,
          high: 47220,
          low: 46940,
          close: 46950,
          volume: 1000,
        },
        orderbookImbalanceRatio: 0.52,
      },
    }
  );
  assert.equal(step1.newlyTriggered.length, 0);
  assert.equal(step1.nextAlerts[0].status, 'ACTIVE');
  assert.ok(step1.nextAlerts[0].armedAt);

  // Step 2: Reversal pin-bar prints strong lower wick and reclaims above target 47080 => TRIGGERS with confirmReason!
  const step2 = evaluatePriceAlerts(
    step1.nextAlerts,
    { 'BTC/USDT': 47080 },
    { 'BTC/USDT': 46950 },
    1120,
    {
      'BTC/USDT': {
        latestCandle: {
          time: 1120,
          open: 46990,
          high: 47100,
          low: 46880,
          close: 47080,
          volume: 1200,
        },
        orderbookImbalanceRatio: 1.05,
      },
    }
  );
  assert.equal(step2.newlyTriggered.length, 1);
  assert.equal(step2.nextAlerts[0].status, 'TRIGGERED');
  assert.ok(step2.nextAlerts[0].confirmReason);
});

test('7. derivativesData smoothOrderbookImbalanceRatio damps single spoof flips with 0.4/0.6 EMA', () => {
  resetOrderbookImbalanceEmaCache();
  const baseMs = 1_760_000_000_000;

  // Poll 1: 1.35x
  const p1 = smoothOrderbookImbalanceRatio('BTCUSDT', 1.35, baseMs);
  assert.equal(p1.smoothedRatio, 1.35);

  // Poll 2: sudden spoof flip to 0.54x => EMA = 0.4 * 0.54 + 0.6 * 1.35 = 1.026 -> 1.03 (neutral, no flip!)
  const p2 = smoothOrderbookImbalanceRatio('BTCUSDT', 0.54, baseMs + 20_000);
  assert.equal(p2.smoothedRatio, 1.03);
  assert.ok(p2.smoothedRatio! > 0.72 && p2.smoothedRatio! < 1.35);

  // Poll 3 & 4: persistent 0.54x => 0.83 -> 0.71 <= 0.72 (confirmed sustained imbalance!)
  const p3 = smoothOrderbookImbalanceRatio('BTCUSDT', 0.54, baseMs + 40_000);
  assert.equal(p3.smoothedRatio, 0.83);
  const p4 = smoothOrderbookImbalanceRatio('BTCUSDT', 0.54, baseMs + 60_000);
  assert.equal(p4.smoothedRatio, 0.71);
});

test('8. chartRegion evaluateStrategyStudyAlert delegates to unified radarSignal (no dual-brain conflict)', () => {
  const startSec = 1760000000;
  const candles: Candle[] = Array.from({ length: 60 }, (_, i) => ({
    time: startSec + i * 900,
    open: 47500 + i * 5,
    high: 47540 + i * 5,
    low: 47480 + i * 5,
    close: 47520 + i * 5,
    volume: 500,
  }));

  const liveRadarSignal: RadarSignalItem = {
    id: 'SIG-BTC-1H-UNIFIED',
    symbol: 'BTC/USDT',
    symbolName: 'Bitcoin / USDT',
    timeframe: '1h',
    kind: 'LONG_OPPORTUNITY',
    severity: 'HIGH',
    score: 80,
    timestamp: 1_760_000_000,
    currentPrice: 47790,
    precision: 2,
    currency: 'USDT',
    change24hPct: 2.1,
    recentMovePct: 1.5,
    volumeSpikeRatio: 1.2,
    rsi14: 61,
    headline: 'BTC 1h 多头顺势 · 挂单低吸',
    summary: '站稳 VPVR POC 上方，回踩低吸为主',
    reasons: ['EMA200 顺势锁激活', '站稳 VPVR POC 上方'],
    actionLabel: '挂单低吸',
    tradeSetup: {
      direction: 'BUY',
      entryMode: 'PULLBACK_LIMIT',
      entryPrice: 47073.54,
      stopLossPrice: 46268.07,
      targetPrice: 48480,
      tp1Price: 48100.06,
      riskRewardRatio: 1.8,
    },
  };

  const studyAlert = evaluateStrategyStudyAlert({
    symbol: 'BTC/USDT',
    timeframe: '15m',
    candles,
    config: BASE_STRATEGY_CONFIG,
    stopLossPct: 2.5,
    takeProfitPct: 6,
    radarSignal: liveRadarSignal,
  });

  // Must strictly align with the 1h unified radar signal — NEVER output counter-trend SHORT_BIAS!
  assert.equal(studyAlert.direction, 'LONG_BIAS');
  assert.equal(studyAlert.timeframe, '1h');
  assert.equal(studyAlert.confluenceScore, 80);
  assert.equal(studyAlert.studySetup.referenceEntry, 47073.54);
  assert.equal(studyAlert.studySetup.invalidationStop, 46268.07);
});

test('9. risk validateOrderRisk applies institutional futures rules (<=3x leverage, <=1.5% SL risk) without Spot 30% notional false blocks', () => {
  // Real-world scenario: $4,253 total equity, 3x futures BTC long sized via 0.5% SL risk (~0.038 BTC @ 47795, SL 47245)
  // Notional = $1,816 (42.7% notional > Spot 30%, effective leverage 0.43x <= 3x, SL loss = $20.90 = 0.49% <= 1.5%)
  const safeFuturesCheck = validateOrderRisk({
    order: {
      symbol: 'BTC/USDT:PERP',
      exchange: 'binance',
      side: 'BUY',
      type: 'LIMIT',
      quantity: 0.038,
      price: 47795,
      stopLossPrice: 47245,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_LONG',
      leverage: 3,
      executionMode: 'LIVE',
      source: 'MANUAL',
    },
    accountEquityUsdt: 4253,
    positions: [],
    openOrders: [],
    dailyPnlPct: 0,
    riskConfig: BASE_RISK_CONFIG,
    circuitBreakerTripped: false,
  });
  assert.equal(safeFuturesCheck.approved, true, `Expected safe 0.5% SL risk futures order to pass, got: ${safeFuturesCheck.reason}`);

  // Oversized SL risk: 0.14 BTC @ 47795 with SL 47245 => loss = $77.00 = 1.81% > 1.5% => MUST REJECT!
  const excessRiskCheck = validateOrderRisk({
    order: {
      symbol: 'BTC/USDT:PERP',
      exchange: 'binance',
      side: 'BUY',
      type: 'LIMIT',
      quantity: 0.14,
      price: 47795,
      stopLossPrice: 47245,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_LONG',
      leverage: 3,
      executionMode: 'LIVE',
      source: 'MANUAL',
    },
    accountEquityUsdt: 4253,
    positions: [],
    openOrders: [],
    dailyPnlPct: 0,
    riskConfig: BASE_RISK_CONFIG,
    circuitBreakerTripped: false,
  });
  assert.equal(excessRiskCheck.approved, false);
  assert.equal(excessRiskCheck.code, 'MAX_SINGLE_TRADE_RISK_EXCEEDED');

  // Effective leverage > 3.0x: $14,000 notional on $4,253 equity = 3.29x > 3.0x => MUST REJECT!
  const excessLevCheck = validateOrderRisk({
    order: {
      symbol: 'BTC/USDT:PERP',
      exchange: 'binance',
      side: 'BUY',
      type: 'LIMIT',
      quantity: 0.3,
      price: 47795,
      marketType: 'FUTURES',
      futuresAction: 'OPEN_LONG',
      leverage: 5,
      executionMode: 'LIVE',
      source: 'MANUAL',
    },
    accountEquityUsdt: 4253,
    positions: [],
    openOrders: [],
    dailyPnlPct: 0,
    riskConfig: BASE_RISK_CONFIG,
    circuitBreakerTripped: false,
  });
  assert.equal(excessLevCheck.approved, false);
  assert.equal(excessLevCheck.code, 'MAX_FUTURES_LEVERAGE_EXCEEDED');
});

test('10. radarEngine riskRewardRatio equals true 50/50 blended expectation of TP1 and TP2', () => {
  const startSec = 1760000000;
  // Construct clean uptrend with pullback so LONG_OPPORTUNITY emits with TP1 and TP2
  const candles: Candle[] = Array.from({ length: 120 }, (_, i) => {
    const base = 44000 + i * 35;
    const wave = Math.sin(i / 4) * 120;
    const close = base + wave;
    const open = i === 0 ? close - 15 : 44000 + (i - 1) * 35 + Math.sin((i - 1) / 4) * 120;
    return {
      time: startSec + i * 900,
      open,
      high: Math.max(open, close) + 55,
      low: Math.min(open, close) - 45,
      close,
      volume: 1000 + (i > 110 ? 500 : 0),
    };
  });

  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '15m',
    candles,
    strategyConfig: BASE_STRATEGY_CONFIG,
  });

  const longSig = res.signals.find((s) => s.kind === 'LONG_OPPORTUNITY' && s.tradeSetup);
  if (longSig?.tradeSetup) {
    const { entryPrice, stopLossPrice, tp1Price, tp2Price, targetPrice, riskRewardRatio } =
      longSig.tradeSetup;
    const risk = Math.max(1e-8, Math.abs(entryPrice - stopLossPrice));
    const tp1R = Number((Math.abs((tp1Price ?? targetPrice) - entryPrice) / risk).toFixed(2));
    const tp2R = Number((Math.abs((tp2Price ?? targetPrice) - entryPrice) / risk).toFixed(2));
    const expectedBlended = Number((0.5 * tp1R + 0.5 * tp2R).toFixed(2));
    assert.ok(
      Math.abs(riskRewardRatio - expectedBlended) <= 0.05,
      `Expected blended R:R ${expectedBlended}, got ${riskRewardRatio} (tp1R=${tp1R}, tp2R=${tp2R})`
    );
  }
});
