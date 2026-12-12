import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlanAlertsFromProjection,
  buildProjectionFromRadarSignal,
  computeAlertDistancePct,
  createPriceAlert,
  evaluatePriceAlerts,
  rearmPriceAlert,
} from './priceAlerts.ts';
import type { RadarSignalItem } from './types.ts';

test('createPriceAlert auto-infers ABOVE / BELOW condition relative to currentPrice', () => {
  const above = createPriceAlert({
    symbol: 'BTC/USDT',
    targetPrice: 72000,
    currentPrice: 70000,
    label: '突破观察',
    nowSec: 1760000000,
  });
  const below = createPriceAlert({
    symbol: 'BTC/USDT',
    targetPrice: 68500,
    currentPrice: 70000,
    label: '回踩多OB',
    nowSec: 1760000000,
  });

  assert.equal(above.condition, 'ABOVE');
  assert.equal(above.status, 'ACTIVE');
  assert.equal(below.condition, 'BELOW');
  assert.equal(below.status, 'ACTIVE');
});

test('evaluatePriceAlerts triggers only when price crosses target in the configured direction', () => {
  const alertUp = createPriceAlert({
    symbol: 'BTC/USDT',
    targetPrice: 71000,
    currentPrice: 70000,
    nowSec: 1760000000,
  });
  const alertDown = createPriceAlert({
    symbol: 'ETH/USDT',
    targetPrice: 3400,
    currentPrice: 3500,
    nowSec: 1760000000,
  });

  // Still inside band -> nothing triggers
  const step1 = evaluatePriceAlerts(
    [alertUp, alertDown],
    { 'BTC/USDT': 70600, 'ETH/USDT': 3450 },
    { 'BTC/USDT': 70000, 'ETH/USDT': 3500 },
    1760000060
  );
  assert.equal(step1.newlyTriggered.length, 0);
  assert.equal(step1.nextAlerts.every((a) => a.status === 'ACTIVE'), true);

  // BTC crosses above 71000 -> triggers only BTC alert
  const step2 = evaluatePriceAlerts(
    step1.nextAlerts,
    { 'BTC/USDT': 71120, 'ETH/USDT': 3440 },
    { 'BTC/USDT': 70600, 'ETH/USDT': 3450 },
    1760000120
  );
  assert.equal(step2.newlyTriggered.length, 1);
  assert.equal(step2.newlyTriggered[0].symbol, 'BTC/USDT');
  assert.equal(step2.newlyTriggered[0].triggeredPrice, 71120);
  assert.equal(step2.nextAlerts[0].status, 'TRIGGERED');
  assert.equal(step2.nextAlerts[1].status, 'ACTIVE');

  // Subsequent tick does NOT re-fire an already triggered alert
  const step3 = evaluatePriceAlerts(
    step2.nextAlerts,
    { 'BTC/USDT': 71500, 'ETH/USDT': 3380 },
    { 'BTC/USDT': 71120, 'ETH/USDT': 3440 },
    1760000180
  );
  assert.equal(step3.newlyTriggered.length, 1);
  assert.equal(step3.newlyTriggered[0].symbol, 'ETH/USDT');

  // Re-arming resets status and updates condition based on live price
  const rearmed = rearmPriceAlert(step3.nextAlerts[0], 71500, 1760000240);
  assert.equal(rearmed.status, 'ACTIVE');
  assert.equal(rearmed.condition, 'BELOW');
  assert.equal(rearmed.triggeredAt, undefined);
});

test('buildProjectionFromRadarSignal and buildPlanAlertsFromProjection map key levels without duplicates', () => {
  const signal: RadarSignalItem = {
    id: 'sig-btc-1h',
    symbol: 'BTC/USDT',
    symbolName: 'Bitcoin',
    timeframe: '1h',
    kind: 'LONG_OPPORTUNITY',
    severity: 'HIGH',
    score: 82,
    timestamp: 1760000000,
    currentPrice: 47600,
    precision: 2,
    currency: 'USDT',
    change24hPct: 2.4,
    recentMovePct: 1.1,
    volumeSpikeRatio: 1.4,
    rsi14: 58,
    headline: '站稳POC回调接多',
    summary: '回调近端多OB分批低吸',
    reasons: ['站稳POC与EMA200', '上方筹码真空'],
    actionLabel: '回调低吸做多',
    tradeSetup: {
      direction: 'BUY',
      entryPrice: 47300,
      stopLossPrice: 46800,
      targetPrice: 48400,
      tp1Price: 47950,
      tp2Price: 48400,
      riskRewardRatio: 2.2,
      entryMode: 'PULLBACK_LIMIT',
      splitEntries: [
        { tranche: 1, ratioPct: 40, price: 47400, basis: 'EMA200/多OB上沿' },
        { tranche: 2, ratioPct: 60, price: 47220, basis: '多OB下沿' },
      ],
      acceptanceState: 'HIGH_ACCEPTANCE',
      vpvrContext: {
        pocPrice: 47520,
        vahPrice: 48320,
        valPrice: 46200,
        steppingAnchorActive: true,
        overheadLvnVacuum: true,
        overheadDensityRatio: 0.28,
      },
    },
  };

  const proj = buildProjectionFromRadarSignal(signal);
  assert.ok(proj !== null);
  assert.equal(proj.direction, 'LONG');
  assert.equal(proj.entryPrice, 47300);
  assert.equal(proj.tp1Price, 47950);
  assert.equal(proj.tp2Price, 48400);
  assert.ok(proj.tag?.includes('以横代跌'));

  const batch1 = buildPlanAlertsFromProjection(proj, 47600, [], 1760000010);
  assert.equal(batch1.length, 4); // 2 split entries + SL + TP1

  // Running again with existing active alerts produces 0 duplicates
  const batch2 = buildPlanAlertsFromProjection(proj, 47600, batch1, 1760000020);
  assert.equal(batch2.length, 0);

  const dist = computeAlertDistancePct(47400, 47600);
  assert.ok(dist !== null && dist < 0 && Math.abs(dist + 0.420168) < 0.01);
});
