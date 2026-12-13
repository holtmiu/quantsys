import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateDerivativesAndNewsOverlay,
  formatFundingRatePct,
} from './derivativesOverlay.ts';
import type { AnchoredSentimentEvent, Candle, DerivativesSentimentSnapshot } from './types.ts';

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

test('US ETF active session, Weekend Vacuum + Friday dump penalty, and CME Friday 21:00 UTC close anchor work deterministically', () => {
  // Friday 2026-03-06 21:00:00 UTC = 1772830800
  const fri21Utc = Date.UTC(2026, 2, 6, 21, 0, 0) / 1000;
  // Build 1h candles from Thu 21:00 UTC through Sat 10:00 UTC showing a -4.8% Friday dump then Saturday bounce
  const candles: Candle[] = [];
  const start = fri21Utc - 24 * 3600;
  for (let h = 0; h <= 37; h++) {
    const t = start + h * 3600;
    let close: number;
    if (h <= 24) {
      // Friday drop: 50000 -> 47600 (-4.8%)
      close = 50000 - (h / 24) * 2400;
    } else {
      // Saturday slow short-covering bounce: 47600 -> 48500 (+1.89% above CME close)
      close = 47600 + ((h - 24) / 13) * 900;
    }
    const open = h === 0 ? 50000 : candles[h - 1].close;
    candles.push({
      time: t,
      open,
      high: Math.max(open, close) + 40,
      low: Math.min(open, close) - 40,
      close,
      volume: 100,
    });
  }

  // 1) Saturday 10:00 UTC (Weekend Vacuum)
  const satVerdict = evaluateDerivativesAndNewsOverlay({
    timeframe: '1h',
    currentPrice: 48500,
    atr: 220,
    dealingPct: 88,
    volumeSpikeRatio: 0.75,
    candles,
    nowSec: fri21Utc + 13 * 3600,
    derivatives: makeDeriv({
      fundingRate: 0.00002, // neutral/low funding
      bidDepth1PctUsd: 4_800_000,
      askDepth1PctUsd: 2_900_000,
      totalDepth1PctUsd: 7_700_000,
      orderbookImbalanceRatio: 1.66,
    }),
  });

  assert.equal(satVerdict.sessionRegime, 'WEEKEND_VACUUM');
  assert.equal(satVerdict.cmeReferencePrice, 47600, 'Must anchor CME reference price to Friday 21:00 UTC close');
  assert.ok((satVerdict.cmeGapPct ?? 0) > 1.5, 'Must compute positive weekend CME gap %');
  assert.ok(satVerdict.cmeGapNote && satVerdict.cmeGapNote.includes('CME 周末基准价'));
  assert.ok(satVerdict.shortScoreDelta <= -15, `Friday dump + thin asks must heavily penalize shorts, got ${satVerdict.shortScoreDelta}`);
  assert.ok(satVerdict.orderbookTag && satVerdict.orderbookTag.includes('盘口上方卖压极薄'));

  // 2) Monday 15:00 UTC (US ETF Active Session)
  const mon15Utc = Date.UTC(2026, 2, 9, 15, 0, 0) / 1000;
  const etfVerdict = evaluateDerivativesAndNewsOverlay({
    timeframe: '1h',
    currentPrice: 48200,
    atr: 220,
    nowSec: mon15Utc,
    derivatives: makeDeriv(),
  });
  assert.equal(etfVerdict.sessionRegime, 'US_ETF_ACTIVE');
  assert.equal(etfVerdict.sessionWeightMultiplier, 1.15);
});

test('in-progress slow short-covering grind vetoes shorts while strictly keeping 90%-premium anti-chase intact', () => {
  const verdict = evaluateDerivativesAndNewsOverlay({
    timeframe: '15m',
    currentPrice: 47900,
    atr: 180,
    dealingPct: 90,
    recent4hReturnPct: 2.1,
    volumeSpikeRatio: 0.8,
    derivatives: makeDeriv({
      fundingRate: 0.00001, // non-overheated funding
      orderbookImbalanceRatio: 1.48,
    }),
  });

  assert.equal(verdict.shortCoveringGrind, true);
  assert.equal(verdict.vetoShort, true, 'Must veto counter-trend shorts during slow short-covering grind');
  assert.equal(verdict.vetoChaseLong, true, 'Must STILL block chasing longs at 90% premium!');
  assert.ok(verdict.label.includes('空头回补慢逼空中'));
});

test('computeOrderbookDepth1Pct sums strictly within ±1% of mid price and flags thin ask walls', async () => {
  const { computeOrderbookDepth1Pct } = await import('../server/derivativesData.ts');
  // Mid = 50000 -> ±1% band is [49500, 50500]
  const bids: Array<[string, string]> = [
    ['49990', '20'], // inside: 999,800
    ['49600', '30'], // inside: 1,488,000
    ['49000', '500'], // OUTSIDE (-2%): must be excluded
  ];
  const asks: Array<[string, string]> = [
    ['50010', '10'], // inside: 500,100
    ['50400', '15'], // inside: 756,000
    ['51200', '800'], // OUTSIDE (+2.4%): must be excluded
  ];
  const depth = computeOrderbookDepth1Pct(bids, asks);
  assert.equal(depth.bidDepth1PctUsd, 2487800);
  assert.equal(depth.askDepth1PctUsd, 1256100);
  assert.equal(depth.totalDepth1PctUsd, 3743900);
  assert.equal(depth.orderbookImbalanceRatio, 1.98);
});

test('truncated 5m Saturday window does not false-negative fridayDropPct and upgrades to higherTimeframeCandles when provided', async () => {
  const { evaluateMarketSessionAndCmeAnchor } = await import('./derivativesOverlay.ts');
  const fri21Utc = Date.UTC(2026, 2, 6, 21, 0, 0) / 1000;
  const sat10Utc = fri21Utc + 13 * 3600;

  // Truncated 5m chart starting only at Friday 19:20 UTC (after the -4.8% Friday dump already finished!)
  const short5mCandles: Candle[] = [];
  const start5m = fri21Utc - 100 * 60; // Fri 19:20 UTC
  for (let idx = 0; idx < 180; idx++) {
    const t = start5m + idx * 300;
    const close = t <= fri21Utc ? 47650 - idx * 2.5 : 47600 + (idx - 20) * 5;
    const open = idx === 0 ? 47650 : short5mCandles[idx - 1].close;
    short5mCandles.push({
      time: t,
      open,
      high: Math.max(open, close) + 15,
      low: Math.min(open, close) - 15,
      close,
      volume: 50,
    });
  }

  // Without HTF candles, truncated 5m chart must NOT fabricate a bogus -0.1% Friday drop
  const withoutHtf = evaluateMarketSessionAndCmeAnchor({
    candles: short5mCandles,
    nowSec: sat10Utc,
    currentPrice: 48400,
    isCrypto: true,
  });
  assert.equal(withoutHtf.fridayDropPct, null, 'Truncated Friday 19:20 UTC window must yield null fridayDropPct instead of bogus -0.1%');

  // With wider 1h higherTimeframeCandles spanning Thu 21:00 UTC -> Sat 10:00 UTC (-4.8% Friday drop)
  const htf1hCandles: Candle[] = [];
  const start1h = fri21Utc - 24 * 3600;
  for (let h = 0; h <= 37; h++) {
    const close = h <= 24 ? 50000 - (h / 24) * 2400 : 47600 + ((h - 24) / 13) * 800;
    const open = h === 0 ? 50000 : htf1hCandles[h - 1].close;
    htf1hCandles.push({
      time: start1h + h * 3600,
      open,
      high: Math.max(open, close) + 40,
      low: Math.min(open, close) - 40,
      close,
      volume: 200,
    });
  }

  const withHtf = evaluateMarketSessionAndCmeAnchor({
    candles: short5mCandles,
    higherTimeframeCandles: htf1hCandles,
    nowSec: sat10Utc,
    currentPrice: 48400,
    isCrypto: true,
  });
  assert.equal(withHtf.cmeReferencePrice, 47600);
  assert.equal(withHtf.fridayDumpDetected, true, 'Passing wider HTF candles must accurately detect Friday dump');
  assert.ok((withHtf.fridayDropPct ?? 0) <= -4.5);
});

test('SA priced-in filter matches signed price direction vs polarity and ignores stale (>24 bars) events', () => {
  // 1) Bearish SA headline followed by a +2.2x ATR RALLY (利空不跌反涨): must show +2.2xATR above event price, NEVER "低于 / 地板追空"!
  const bearishRally = evaluateDerivativesAndNewsOverlay({
    timeframe: '1h',
    currentPrice: 1486,
    atr: 10,
    latestBarIndex: 105,
    latestAnchoredEvent: makeEvent({
      anchoredCandleIndex: 100,
      eventBarPrice: 1464,
      baselinePolarity: 'BEARISH',
    }),
    derivatives: makeDeriv(),
  });
  assert.equal(bearishRally.pricedInStatus, 'PRICED_IN_LOCK');
  assert.equal(bearishRally.vetoChaseLong, true);
  assert.ok(
    bearishRally.pricedInNote?.includes('利空不跌反涨') &&
      bearishRally.pricedInNote?.includes('+2.2×ATR') &&
      !bearishRally.pricedInNote?.includes('低于') &&
      !bearishRally.pricedInNote?.includes('地板追空'),
    `Unexpected bearishRally pricedInNote: ${bearishRally.pricedInNote}`
  );

  // 2) Bullish SA headline followed by a -2.2x ATR DROP (利好见光死): must show -2.2xATR below event price
  const bullishSelloff = evaluateDerivativesAndNewsOverlay({
    timeframe: '1h',
    currentPrice: 1442,
    atr: 10,
    latestBarIndex: 105,
    latestAnchoredEvent: makeEvent({
      anchoredCandleIndex: 100,
      eventBarPrice: 1464,
      baselinePolarity: 'BULLISH',
    }),
    derivatives: makeDeriv(),
  });
  assert.equal(bullishSelloff.pricedInStatus, 'PRICED_IN_LOCK');
  assert.equal(bullishSelloff.vetoShort, true);
  assert.ok(
    bullishSelloff.pricedInNote?.includes('利好见光死') &&
      bullishSelloff.pricedInNote?.includes('-2.2×ATR'),
    `Unexpected bullishSelloff pricedInNote: ${bullishSelloff.pricedInNote}`
  );

  // 3) Stale SA event from 36 bars ago must NOT slap PRICED_IN_LOCK onto a brand-new intraday trend
  const staleEvent = evaluateDerivativesAndNewsOverlay({
    timeframe: '1h',
    currentPrice: 1486,
    atr: 10,
    latestBarIndex: 136,
    latestAnchoredEvent: makeEvent({
      anchoredCandleIndex: 100,
      eventBarPrice: 1510,
      baselinePolarity: 'BEARISH',
    }),
    derivatives: makeDeriv(),
  });
  assert.equal(staleEvent.pricedInStatus, 'EVENT_ACTIVE');
  assert.equal(staleEvent.vetoShort, false);
  assert.ok(staleEvent.pricedInNote?.includes('不拦截新趋势'));
});





