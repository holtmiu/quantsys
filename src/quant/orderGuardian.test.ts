import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateOrderGuardianAlerts } from './orderGuardian.ts';
import type { OrderRecord, RadarSignalItem } from './types.ts';

function makeOpenLimitOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  return {
    id: 'ORD-GUARD-1',
    symbol: 'BTC/USDT',
    exchange: 'binance',
    side: 'BUY',
    type: 'LIMIT',
    quantity: 0.02,
    price: 47000,
    notionalUsdt: 940,
    feeUsdt: 0,
    status: 'OPEN',
    timestamp: 1_760_000_000,
    executionMode: 'PAPER',
    source: 'MANUAL',
    ...overrides,
  };
}

function makeRadarSignal(overrides: Partial<RadarSignalItem> = {}): RadarSignalItem {
  return {
    id: 'SIG-BTC-1H',
    symbol: 'BTC/USDT',
    symbolName: 'Bitcoin / USDT',
    timeframe: '1h',
    kind: 'LONG_OPPORTUNITY',
    severity: 'HIGH',
    score: 80,
    timestamp: 1_760_000_000,
    currentPrice: 47800,
    precision: 2,
    currency: 'USDT',
    change24hPct: 1.8,
    recentMovePct: 1.2,
    volumeSpikeRatio: 1.1,
    rsi14: 58,
    headline: 'BTC 1h 回调低吸',
    summary: '多头顺势回踩低吸',
    reasons: ['多头顺势'],
    actionLabel: '挂单低吸',
    tradeSetup: {
      direction: 'BUY',
      entryMode: 'PULLBACK_LIMIT',
      entryPrice: 47000,
      stopLossPrice: 46200,
      targetPrice: 48400,
      riskRewardRatio: 1.75,
      cancelIfPriceExceeds: 48200,
      validForBars: 4,
    },
    ...overrides,
  };
}

test('evaluateOrderGuardianAlerts fires MACRO_BLACKOUT alert for active opening limit orders', () => {
  const order = makeOpenLimitOrder();
  const alerts = evaluateOrderGuardianAlerts({
    openOrders: [order],
    priceBySymbol: { 'BTC/USDT': 47800 },
    radarSignals: [],
    macroBlackoutActive: true,
    macroEventLabel: 'FOMC 利率决议',
    nowSec: 1_760_000_600,
  });

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].reasonCode, 'MACRO_BLACKOUT');
  assert.equal(alerts[0].orderId, order.id);
  assert.equal(alerts[0].severity, 'CRITICAL');
  assert.ok(alerts[0].detail.includes('FOMC 利率决议'));
});

test('evaluateOrderGuardianAlerts fires INVALIDATION_BREACHED when price crosses cancelIfPriceExceeds', () => {
  const order = makeOpenLimitOrder({ side: 'BUY', price: 47000 });
  const alerts = evaluateOrderGuardianAlerts({
    openOrders: [order],
    priceBySymbol: { 'BTC/USDT': 48350 },
    radarSignals: [makeRadarSignal()],
    macroBlackoutActive: false,
    nowSec: 1_760_001_000,
  });

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].reasonCode, 'INVALIDATION_BREACHED');
  assert.equal(alerts[0].severity, 'CRITICAL');
  assert.ok(alerts[0].detail.includes('48200'));
});

test('evaluateOrderGuardianAlerts fires ORDER_EXPIRED when limit order exceeds validForBars TTL', () => {
  const order = makeOpenLimitOrder({ timestamp: 1_760_000_000 });
  // 1h timeframe * 4 validForBars = 14,400s TTL; 16,000s elapsed => expired!
  const alerts = evaluateOrderGuardianAlerts({
    openOrders: [order],
    priceBySymbol: { 'BTC/USDT': 47500 },
    radarSignals: [makeRadarSignal()],
    macroBlackoutActive: false,
    nowSec: 1_760_016_000,
  });

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].reasonCode, 'ORDER_EXPIRED');
  assert.equal(alerts[0].severity, 'HIGH');
});

test('evaluateOrderGuardianAlerts ignores reduceOnly orders and FILLED orders', () => {
  const alerts = evaluateOrderGuardianAlerts({
    openOrders: [
      makeOpenLimitOrder({ id: 'ORD-CLOSE', reduceOnly: true }),
      makeOpenLimitOrder({ id: 'ORD-FILLED', status: 'FILLED' }),
    ],
    priceBySymbol: { 'BTC/USDT': 49000 },
    radarSignals: [makeRadarSignal()],
    macroBlackoutActive: true,
    nowSec: 1_760_050_000,
  });

  assert.equal(alerts.length, 0);
});
