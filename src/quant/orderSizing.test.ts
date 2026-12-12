import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeExecutableOrderPlan,
  evaluateTicketBalance,
  roundQtyDown,
} from './orderSizing';

test('roundQtyDown aligns BTC fractional lotSize without floating-point drift', () => {
  assert.equal(roundQtyDown(0.00389, 0.0001, 4), 0.0038);
  assert.equal(roundQtyDown(12.9, 1, 0), 12);
});

test('auto-routes LONG strategy prefill to Binance Futures OPEN_LONG when Live Spot is $0 and Futures has margin', () => {
  const plan = computeExecutableOrderPlan({
    wallet: {
      executionMode: 'LIVE',
      paperCashUsd: 100000,
      liveSpotAvailableUsd: 0,
      liveFuturesAvailableUsd: 420,
      liveEarnUsd: 300,
      liveAccountSynced: true,
    },
    currentMarketType: 'SPOT',
    allowFuturesAutoRoute: true,
    supportsFutures: true,
    side: 'BUY',
    entryPrice: 47056.64,
    leverage: 2,
    lotSize: 0.0001,
    qtyPrecision: 4,
    allocationPct: 0.25,
    minNotionalUsd: 10,
  });

  assert.equal(plan.resolvedMarketType, 'FUTURES');
  assert.equal(plan.resolvedFuturesAction, 'OPEN_LONG');
  assert.equal(plan.balanceSufficient, true);
  assert.ok(plan.quantity > 0 && plan.quantity < 0.01, `expected realistic BTC qty, got ${plan.quantity}`);
  assert.ok(plan.requiredMarginUsd <= 420, `margin ${plan.requiredMarginUsd} must not exceed $420`);
  assert.ok(plan.autoRoutedNote?.includes('永续合约 · 开多'));
});

test('strategy prefill NEVER leaves stale $4705 qty when Spot has $120 available', () => {
  const plan = computeExecutableOrderPlan({
    wallet: {
      executionMode: 'LIVE',
      paperCashUsd: 100000,
      liveSpotAvailableUsd: 120,
      liveFuturesAvailableUsd: 0,
      liveEarnUsd: 0,
      liveAccountSynced: true,
    },
    requestedMarketType: 'SPOT',
    currentMarketType: 'SPOT',
    allowFuturesAutoRoute: true,
    supportsFutures: true,
    side: 'BUY',
    entryPrice: 47056.64,
    leverage: 1,
    lotSize: 0.0001,
    qtyPrecision: 4,
    requestedQty: 0.1, // huge stale qty ($4,705)
    allocationPct: 0.5,
    minNotionalUsd: 6,
  });

  assert.equal(plan.resolvedMarketType, 'SPOT');
  assert.equal(plan.balanceSufficient, true);
  assert.ok(plan.notionalUsd <= 120 && plan.notionalUsd >= 6, `notional ${plan.notionalUsd} should fit $120 Spot`);
});

test('both Spot and Futures are $0 with Earn $500 -> fills small min-notional sample qty and warns about Earn redemption', () => {
  const plan = computeExecutableOrderPlan({
    wallet: {
      executionMode: 'LIVE',
      paperCashUsd: 100000,
      liveSpotAvailableUsd: 0,
      liveFuturesAvailableUsd: 0,
      liveEarnUsd: 500,
      liveAccountSynced: true,
    },
    currentMarketType: 'SPOT',
    allowFuturesAutoRoute: true,
    supportsFutures: true,
    side: 'BUY',
    entryPrice: 47056.64,
    leverage: 1,
    lotSize: 0.0001,
    qtyPrecision: 4,
    allocationPct: 0.5,
    minNotionalUsd: 10,
  });

  assert.equal(plan.balanceSufficient, false);
  assert.ok(plan.notionalUsd < 20, `should show realistic ~$10-$15 min qty instead of $4705, got ${plan.notionalUsd}`);
  assert.ok(plan.balanceWarning?.includes('活期理财'), `expected Earn hint, got: ${plan.balanceWarning}`);
});

test('SHORT strategy always routes to FUTURES OPEN_SHORT and sizes from Futures margin', () => {
  const plan = computeExecutableOrderPlan({
    wallet: {
      executionMode: 'LIVE',
      paperCashUsd: 100000,
      liveSpotAvailableUsd: 500,
      liveFuturesAvailableUsd: 200,
      liveEarnUsd: 0,
      liveAccountSynced: true,
    },
    requestedMarketType: 'FUTURES',
    requestedFuturesAction: 'OPEN_SHORT',
    currentMarketType: 'SPOT',
    supportsFutures: true,
    side: 'SELL',
    entryPrice: 47500,
    leverage: 2,
    lotSize: 0.0001,
    qtyPrecision: 4,
    allocationPct: 0.25,
    minNotionalUsd: 10,
  });

  assert.equal(plan.resolvedMarketType, 'FUTURES');
  assert.equal(plan.resolvedFuturesAction, 'OPEN_SHORT');
  assert.equal(plan.resolvedSide, 'SELL');
  assert.equal(plan.balanceSufficient, true);
  assert.ok(plan.notionalUsd >= 10 && plan.notionalUsd <= 200 * 2);
});

test('evaluateTicketBalance recommends one-click switch from Spot to Futures when Spot is $0 and Futures has margin', () => {
  const res = evaluateTicketBalance({
    wallet: {
      executionMode: 'LIVE',
      paperCashUsd: 100000,
      liveSpotAvailableUsd: 0,
      liveFuturesAvailableUsd: 350,
      liveEarnUsd: 0,
      liveAccountSynced: true,
    },
    marketType: 'SPOT',
    side: 'BUY',
    supportsFutures: true,
    quantity: 0.002,
    entryPrice: 47000,
    leverage: 1,
    minNotionalUsd: 6,
  });

  assert.equal(res.sufficient, false);
  assert.equal(res.switchSuggestion?.targetMarketType, 'FUTURES');
  assert.equal(res.switchSuggestion?.targetFuturesAction, 'OPEN_LONG');
});
