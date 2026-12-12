import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateDerivativesAndNewsOverlay,
  formatFundingRatePct,
} from './derivativesOverlay.ts';
import type { AnchoredSentimentEvent, DerivativesSentimentSnapshot } from './types.ts';

function makeDeriv(overrides: Partial<DerivativesSentimentSnapshot> = {}): DerivativesSentimentSnapshot {
  return {
    symbol: 'BTC/USDT',
    futuresPair: 'BTCUSDT',
    supported: true,
    source: 'live-binance-fapi',
    fetchedAt: 1700000000,
    markPrice: 47500,
    fundingRate: 0.0001,
    nextFundingTime: 1700007200,
    openInterestContracts: 85000,
    openInterestUsd: 4_037_500_000,
    oiChangePct24h: 1.2,
    globalLongShortRatio: 1.15,
    topTraderLongShortRatio: 1.25,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<AnchoredSentimentEvent> = {}): AnchoredSentimentEvent {
  return {
    id: 'ev-1',
    symbol: 'BTC/USDT',
    saTicker: 'BTC-USD',
    source: 'SEEKING_ALPHA_RSS',
    eventType: 'NEWS',
    title: 'Macro release test',
    author: 'SA',
    publishedAt: 1700000000,
    relatedTickers: ['BTC-USD'],
    baselinePolarity: 'BEARISH',
    baselineScore: -45,
    baselineImpact: 'HIGH',
    inChartWindow: true,
    anchoredCandleTime: 1700000000,
    anchoredCandleIndex: 100,
    eventBarPrice: 47000,
    post1BarReturnPct: -0.6,
    post4BarReturnPct: 0.4,
    postToNowReturnPct: 0.3,
    volumeSpikeRatio: 1.8,
    ...overrides,
  };
}

test('formatFundingRatePct formats signed basis percentages cleanly', () => {
  assert.equal(formatFundingRatePct(0.0001), '+0.0100%');
  assert.equal(formatFundingRatePct(-0.00025), '-0.0250%');
  assert.equal(formatFundingRatePct(null), '—');
});

test('macro blackout pauses short-term intraday limits and halves long-cycle size', () => {
  const shortTerm = evaluateDerivativesAndNewsOverlay({
    timeframe: '15m',
    currentPrice: 47500,
    atr: 200,
    macroBlackoutActive: true,
    macroEventLabel: 'CPI 公布窗口',
    derivatives: makeDeriv(),
  });
  assert.equal(shortTerm.regime, 'MACRO_BLACKOUT');
  assert.equal(shortTerm.pauseShortTermLimits, true);
  assert.equal(shortTerm.vetoShort, true);
  assert.equal(shortTerm.vetoChaseLong, true);
  assert.equal(shortTerm.sizeMultiplier, 0);

  const longTerm = evaluateDerivativesAndNewsOverlay({
    timeframe: '4h',
    currentPrice: 47500,
    atr: 600,
    macroBlackoutActive: true,
    macroEventLabel: 'FOMC 决议',
    derivatives: makeDeriv(),
  });
  assert.equal(longTerm.pauseShortTermLimits, false);
  assert.equal(longTerm.sizeMultiplier, 0.5);
});

test('priced-in filter blocks directional chase when deviation exceeds 2.0x ATR from SA event price', () => {
  const chasedUp = evaluateDerivativesAndNewsOverlay({
    timeframe: '15m',
    currentPrice: 47500,
    atr: 200,
    latestAnchoredEvent: makeEvent({ eventBarPrice: 47000, baselinePolarity: 'BULLISH' }),
    derivatives: makeDeriv(),
  });
  assert.equal(chasedUp.pricedInStatus, 'PRICED_IN_LOCK');
  assert.equal(chasedUp.vetoChaseLong, true);
  assert.ok((chasedUp.eventDeviationAtr ?? 0) >= 2.0);

  const chasedDown = evaluateDerivativesAndNewsOverlay({
    timeframe: '15m',
    currentPrice: 46500,
    atr: 200,
    latestAnchoredEvent: makeEvent({ eventBarPrice: 47000, baselinePolarity: 'BEARISH' }),
    derivatives: makeDeriv(),
  });
  assert.equal(chasedDown.pricedInStatus, 'PRICED_IN_LOCK');
  assert.equal(chasedDown.vetoShort, true);
  assert.ok((chasedDown.eventDeviationAtr ?? 0) <= -2.0);
});

test('news fade reclaim detects bearish dip recovered above SA event price', () => {
  const verdict = evaluateDerivativesAndNewsOverlay({
    timeframe: '15m',
    currentPrice: 47120,
    atr: 220,
    latestAnchoredEvent: makeEvent({
      eventBarPrice: 47000,
      baselinePolarity: 'BEARISH',
      post1BarReturnPct: -0.75,
    }),
    derivatives: makeDeriv(),
  });
  assert.equal(verdict.pricedInStatus, 'NEWS_FADE_RECLAIM');
  assert.equal(verdict.vetoShort, true);
  assert.ok(verdict.longScoreDelta >= 10);
});

test('negative funding + crowded shorts triggers SHORT_SQUEEZE_RISK with short veto and +15 long bonus', () => {
  const verdict = evaluateDerivativesAndNewsOverlay({
    timeframe: '15m',
    currentPrice: 46800,
    atr: 210,
    saCompositeScore: -35,
    dealingPct: 22,
    derivatives: makeDeriv({ fundingRate: -0.0002, globalLongShortRatio: 0.78 }),
  });
  assert.equal(verdict.regime, 'SHORT_SQUEEZE_RISK');
  assert.equal(verdict.vetoShort, true);
  assert.ok(verdict.longScoreDelta >= 15);
  assert.ok(verdict.sizeMultiplier > 1);
});

test('high funding + surging OI at premium zone triggers LONG_OVERHEAT_RISK and blocks chase long', () => {
  const verdict = evaluateDerivativesAndNewsOverlay({
    timeframe: '1h',
    currentPrice: 48200,
    atr: 300,
    saCompositeScore: 40,
    dealingPct: 86,
    derivatives: makeDeriv({ fundingRate: 0.00045, oiChangePct24h: 6.4, globalLongShortRatio: 2.1 }),
  });
  assert.equal(verdict.regime, 'LONG_OVERHEAT_RISK');
  assert.equal(verdict.vetoChaseLong, true);
  assert.ok(verdict.longScoreDelta <= -15);
  assert.ok(verdict.sizeMultiplier <= 0.7);
});

test('1h timeframe obeys intraday macro blackout and stale >8 bar bearish news does not trigger NEWS_FADE_RECLAIM', () => {
  const hourlyBlackout = evaluateDerivativesAndNewsOverlay({
    timeframe: '1h',
    currentPrice: 47500,
    atr: 300,
    macroBlackoutActive: true,
    macroEventLabel: '非农数据窗口',
    derivatives: makeDeriv(),
  });
  assert.equal(hourlyBlackout.pauseShortTermLimits, true);
  assert.equal(hourlyBlackout.sizeMultiplier, 0);

  const staleNews = evaluateDerivativesAndNewsOverlay({
    timeframe: '15m',
    currentPrice: 47120,
    atr: 220,
    latestBarIndex: 120, // 20 bars after anchoredCandleIndex=100 (> 8 bar freshness window)
    latestAnchoredEvent: makeEvent({
      anchoredCandleIndex: 100,
      eventBarPrice: 47000,
      baselinePolarity: 'BEARISH',
      post1BarReturnPct: -0.75,
    }),
    derivatives: makeDeriv(),
  });
  assert.notEqual(staleNews.pricedInStatus, 'NEWS_FADE_RECLAIM');
});

