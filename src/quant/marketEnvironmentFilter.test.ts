import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ENV_FILTER_THRESHOLDS,
  computeWeightedSplitBatchNetR,
  evaluateMarketEnvironment,
  filterClosedCandles,
  resolveUsdmEnvironmentContract,
  sanitizeEnvThresholds,
  type EnvScheduledEvent,
  type EnvSymbolInputFeed,
} from './marketEnvironmentFilter.ts';
import { runMarketEnvironmentFilter } from '../server/marketEnvironmentService.ts';
import type { Candle } from './types.ts';

/**
 * Helper: builds a deterministic series of closed klines ending at `anchorCloseMs`
 * (meaning the last bar has openTime = anchorCloseMs - intervalSec*1000).
 */
function buildSeries(params: {
  anchorCloseMs: number;
  intervalSec: number;
  closes: number[];
  spreadPct?: number;
  volume?: number;
  includeUnclosedFormingBar?: boolean;
}): Candle[] {
  const {
    anchorCloseMs,
    intervalSec,
    closes,
    spreadPct = 0.002,
    volume = 12_000,
    includeUnclosedFormingBar = false,
  } = params;
  const count = closes.length;
  const lastOpenSec = Math.floor(anchorCloseMs / 1000) - intervalSec;
  const candles: Candle[] = closes.map((close, idx) => {
    const openSec = lastOpenSec - (count - 1 - idx) * intervalSec;
    const prevClose = idx > 0 ? closes[idx - 1] : close;
    const high = Math.max(prevClose, close) * (1 + spreadPct);
    const low = Math.min(prevClose, close) * (1 - spreadPct);
    return {
      time: openSec,
      open: prevClose,
      high,
      low,
      close,
      volume,
    };
  });

  if (includeUnclosedFormingBar) {
    const last = candles[candles.length - 1];
    candles.push({
      time: last.time + intervalSec,
      open: last.close,
      high: last.close * 1.05,
      low: last.close * 0.95,
      close: last.close * 1.04, // Artificial spike in unclosed bar MUST be ignored!
      volume: volume * 2,
    });
  }
  return candles;
}

/**
 * Builds 1h candles with clear VPVR structure (POC around `pocPrice`, VAL below, VAH above, plus swing high/low).
 */
function buildStructured1hSeries(params: {
  anchorCloseMs: number;
  pocPrice: number;
  valPrice: number;
  vahPrice: number;
  swingLow: number;
  swingHigh: number;
}): Candle[] {
  const { anchorCloseMs, pocPrice, valPrice, vahPrice, swingLow, swingHigh } = params;
  const intervalSec = 3600;
  const lastHourCloseSec = Math.floor(anchorCloseMs / 1000 / 3600) * 3600;
  const candles: Candle[] = [];
  const total = 30;
  for (let i = 0; i < total; i++) {
    const openSec = lastHourCloseSec - (total - i) * intervalSec;
    // Concentrate heavy volume around POC so computeVisibleVolumeProfile places POC precisely near pocPrice
    let close = pocPrice;
    let high = pocPrice * 1.003;
    let low = pocPrice * 0.997;
    let volume = 50_000;

    if (i === 4) {
      // Swing low trough
      close = valPrice;
      low = swingLow;
      high = pocPrice;
      volume = 12_000;
    } else if (i === 10) {
      // Swing high peak
      close = vahPrice;
      high = swingHigh;
      low = pocPrice;
      volume = 12_000;
    } else if (i >= 18 && i <= 22) {
      close = valPrice;
      low = valPrice * 0.998;
      high = pocPrice;
      volume = 22_000;
    } else if (i >= 23 && i <= 26) {
      close = vahPrice;
      low = pocPrice;
      high = vahPrice * 1.002;
      volume = 22_000;
    }
    candles.push({
      time: openSec,
      open: close,
      high,
      low,
      close,
      volume,
    });
  }
  return candles;
}

describe('Market Environment Filter — Contract Disambiguation & Closed-Bar Guard', () => {
  it('strictly distinguishes MU (MUUSDT 1x) vs MUU (MUUUSDT 2x ETF) and rejects US equities & spot', () => {
    const mu = resolveUsdmEnvironmentContract('MU/USDT:PERP');
    assert.equal(mu.valid, true);
    assert.equal(mu.contractSymbol, 'MUUSDT');
    assert.equal(mu.baseAsset, 'MU');
    assert.equal(mu.leverageFactor, 1);
    assert.equal(mu.sectorId, 'semiconductor');
    assert.match(mu.disambiguationNote ?? '', /MUU/);

    const muu = resolveUsdmEnvironmentContract('MUUUSDT');
    assert.equal(muu.valid, true);
    assert.equal(muu.contractSymbol, 'MUUUSDT');
    assert.equal(muu.baseAsset, 'MUU');
    assert.equal(muu.leverageFactor, 2);
    assert.equal(muu.underlyingBase, 'MU');
    assert.equal(muu.sectorId, 'leveraged_etf');
    assert.match(muu.disambiguationNote ?? '', /2倍/);

    // Reject US cash equities
    const muEquity = resolveUsdmEnvironmentContract('MU.US');
    assert.equal(muEquity.valid, false);
    assert.equal(muEquity.market, 'US_EQUITY');

    const muuEquity = resolveUsdmEnvironmentContract('MUU.US');
    assert.equal(muuEquity.valid, false);
    assert.equal(muuEquity.market, 'US_EQUITY');

    const qqqEquity = resolveUsdmEnvironmentContract('QQQ.US');
    assert.equal(qqqEquity.valid, false);
    assert.equal(qqqEquity.market, 'US_EQUITY');

    // Reject spot pairs & tokenized spot
    const btcSpot = resolveUsdmEnvironmentContract('BTC/USDT');
    assert.equal(btcSpot.valid, false);
    assert.equal(btcSpot.market, 'SPOT');

    const mubSpot = resolveUsdmEnvironmentContract('MUB/USDT');
    assert.equal(mubSpot.valid, false);
    assert.equal(mubSpot.market, 'SPOT');

    const muubSpot = resolveUsdmEnvironmentContract('MUUB/USDT');
    assert.equal(muubSpot.valid, false);
    assert.equal(muubSpot.market, 'SPOT');
  });

  it('drops unclosed forming bars when filtering closed 5m candles', () => {
    const anchorCloseMs = Date.UTC(2026, 6, 15, 19, 55, 0); // 19:55:00 UTC
    const nowMs = anchorCloseMs + 45_000; // 45s into the next forming 5m bar
    const raw = buildSeries({
      anchorCloseMs,
      intervalSec: 300,
      closes: [100, 100.2, 100.4, 100.6, 100.8, 101.0, 101.2],
      includeUnclosedFormingBar: true,
    });
    assert.equal(raw.length, 8);
    const closed = filterClosedCandles(raw, 300, nowMs);
    assert.equal(closed.length, 7);
    assert.equal(closed[closed.length - 1].close, 101.2);
  });
});

describe('Market Environment Filter — Weak Market/Weak Stock, Counter-Trend Strong Stock & Symmetry', () => {
  const anchorCloseMs = Date.UTC(2026, 6, 15, 19, 55, 0); // 15:55 EDT -> 2026-07-16 03:55 CST (cross-midnight!)
  const nowMs = anchorCloseMs + 12_000; // 12s latency (fresh)

  // QQQ dropping steadily over 5m/15m/30m: 500 -> 496 (-0.80% 30m, -0.50% 15m, -0.25% 5m)
  const weakQqq5m = buildSeries({
    anchorCloseMs,
    intervalSec: 300,
    closes: [500.5, 500.0, 499.2, 498.5, 497.8, 497.2, 496.0],
    includeUnclosedFormingBar: true,
  });

  it('blocks Weak Market + Weak Stock unreclaimed from LONG candidates while symmetrically grading valid SHORT', () => {
    // 4 weak stocks so breadth = 0% (<= 40%) -> marketRegime = WEAK
    const weakStock1h = buildStructured1hSeries({
      anchorCloseMs,
      pocPrice: 100,
      valPrice: 99,
      vahPrice: 101.5,
      swingLow: 92, // Wide downside target for SHORT >= 3R
      swingHigh: 103,
    });

    // MU drops hard and closes below VAL (99): prev=99.2 -> close=97.6 (BREAKDOWN), excess vs QQQ is deeply negative
    const muWeak5m = buildSeries({
      anchorCloseMs,
      intervalSec: 300,
      closes: [100.4, 100.2, 100.0, 99.8, 99.5, 99.2, 97.6],
    });
    // Other 3 weak watchlist symbols to satisfy minValidBreadthSamples=4
    const makeWeakFeed = (symbol: string): EnvSymbolInputFeed => ({
      symbol,
      candles5m: buildSeries({
        anchorCloseMs,
        intervalSec: 300,
        closes: [100.3, 100.1, 99.9, 99.6, 99.3, 99.0, 98.2],
      }),
      candles1h: weakStock1h,
      source: 'BINANCE_USDM_FAPI',
    });

    const result = evaluateMarketEnvironment({
      benchmarkQqqCandles5m: weakQqq5m,
      benchmarkSource: 'BINANCE_USDM_FAPI',
      symbolFeeds: [
        {
          symbol: 'MU/USDT:PERP',
          candles5m: muWeak5m,
          candles1h: weakStock1h,
          source: 'BINANCE_USDM_FAPI',
          // Explicit short target at 86.0 gives Net R > 3 against structural stop above recent 5m high (~100.6)
          customTargetShort: 86.0,
        },
        makeWeakFeed('AMD/USDT:PERP'),
        makeWeakFeed('NVDA/USDT:PERP'),
        makeWeakFeed('MSFT/USDT:PERP'),
        // Also verify rejected equity input is tracked separately
        { symbol: 'MU.US', candles5m: muWeak5m, candles1h: weakStock1h, source: 'BINANCE_USDM_FAPI' },
      ],
      events: [],
      eventSourceStatus: 'VERIFIED',
      nowMs,
    });

    assert.equal(result.readOnlyMode, true);
    assert.equal(result.tradingWriteCapability, false);
    assert.equal(result.marketRegime, 'WEAK');
    assert.equal(result.benchmark.compositeTrend, 'DOWN');
    assert.equal(result.breadth.validCount, 4);
    assert.equal(result.breadth.advancing15mPct, 0);
    assert.equal(result.rejectedInputs.length, 1);
    assert.equal(result.rejectedInputs[0].inputSymbol, 'MU.US');

    // Verify cross-midnight Beijing time formatting (2026-07-15 19:55 UTC = 2026-07-16 03:55:00 CST)
    assert.match(result.benchmark.anchorCloseBeijing ?? '', /^2026-07-16 03:55:00/);
    assert.match(result.benchmark.anchorCloseUsEastern ?? '', /^2026-07-15 15:55:00/);
    assert.equal(result.benchmark.latencyMs, 12_000);

    const muEval = result.symbols.find((s) => s.identity.contractSymbol === 'MUUSDT');
    assert.ok(muEval);
    assert.equal(muEval.fiveMinState.action, 'BREAKDOWN');
    // HARD RULE: Weak market + weak stock unreclaimed MUST be BLOCKED for LONG
    assert.equal(muEval.longDecision.grade, 'BLOCKED');
    assert.ok(muEval.longDecision.reasons.some((r) => r.includes('弱市弱股未收复拦截')));

    // Symmetric SHORT grading: weak market + weak stock + breakdown + Net R >= 3 -> PRIORITY_CANDIDATE
    assert.equal(muEval.shortDecision.netRResult.meetsMinNetR, true);
    assert.equal(muEval.shortDecision.grade, 'PRIORITY_CANDIDATE');
  });

  it('grades Counter-Trend Strong Stock in Weak Market when 5m reclaimed & Net R >= 3, and downgrades to WATCH_ONLY if Net R < 3', () => {
    const strong1h = buildStructured1hSeries({
      anchorCloseMs,
      pocPrice: 100,
      valPrice: 99,
      vahPrice: 102,
      swingLow: 98.2,
      swingHigh: 112, // Rich upside structural room
    });

    // PLTR reclaims POC (100) from below: prev=99.6 -> close=100.8 (+1.4% 15m while QQQ -0.5% -> excess ~ +1.9%)
    const pltrReclaim5m = buildSeries({
      anchorCloseMs,
      intervalSec: 300,
      closes: [98.8, 99.0, 99.2, 99.4, 99.5, 99.6, 100.8],
    });

    const weakOthers = ['NVDA/USDT:PERP', 'AMD/USDT:PERP', 'META/USDT:PERP', 'AMZN/USDT:PERP'].map(
      (sym): EnvSymbolInputFeed => ({
        symbol: sym,
        candles5m: buildSeries({
          anchorCloseMs,
          intervalSec: 300,
          closes: [100.5, 100.3, 100.1, 99.8, 99.5, 99.2, 98.4],
        }),
        candles1h: strong1h,
        source: 'BINANCE_USDM_FAPI',
      })
    );

    const resultWith3R = evaluateMarketEnvironment({
      benchmarkQqqCandles5m: weakQqq5m,
      benchmarkSource: 'BINANCE_USDM_FAPI',
      symbolFeeds: [
        {
          symbol: 'PLTR/USDT:PERP',
          candles5m: pltrReclaim5m,
          candles1h: strong1h,
          source: 'BINANCE_USDM_FAPI',
          customTargetLong: 112,
        },
        ...weakOthers,
      ],
      events: [],
      eventSourceStatus: 'VERIFIED',
      nowMs,
    });

    assert.equal(resultWith3R.marketRegime, 'WEAK');
    const pltr3R = resultWith3R.symbols.find((s) => s.identity.contractSymbol === 'PLTRUSDT');
    assert.ok(pltr3R);
    assert.equal(pltr3R.fiveMinState.action, 'RECLAIM');
    assert.ok((pltr3R.excessVsQqq15mPct ?? 0) > 1.0);
    assert.equal(pltr3R.longDecision.netRResult.meetsMinNetR, true);
    // Counter-trend strong stock with verified events + Net R >= 3 -> candidate!
    assert.ok(
      pltr3R.longDecision.grade === 'SECONDARY_CANDIDATE' ||
        pltr3R.longDecision.grade === 'PRIORITY_CANDIDATE'
    );

    // Same stock, but target only gives ~1.2R (< 3.0R) -> MUST downgrade to WATCH_ONLY!
    const resultLowR = evaluateMarketEnvironment({
      benchmarkQqqCandles5m: weakQqq5m,
      benchmarkSource: 'BINANCE_USDM_FAPI',
      symbolFeeds: [
        {
          symbol: 'PLTR/USDT:PERP',
          candles5m: pltrReclaim5m,
          candles1h: strong1h,
          source: 'BINANCE_USDM_FAPI',
          customTargetLong: 102.5,
        },
        ...weakOthers,
      ],
      events: [],
      eventSourceStatus: 'VERIFIED',
      nowMs,
    });

    const pltrLowR = resultLowR.symbols.find((s) => s.identity.contractSymbol === 'PLTRUSDT');
    assert.ok(pltrLowR);
    assert.equal(pltrLowR.longDecision.netRResult.meetsMinNetR, false);
    assert.equal(pltrLowR.longDecision.grade, 'WATCH_ONLY');
    assert.ok(pltrLowR.longDecision.reasons.some((r) => r.includes('禁止缩止损凑R')));
  });
});

describe('Market Environment Filter — Split-Batch Weighted Net R & Anti-SL-Shrink Boundary', () => {
  it('weights entry by quantity, deducts two-sided fees+slippage at 3R boundary, and blocks SL shrinking', () => {
    // Weighted entry = (100 * 10 + 96 * 30) / 40 = 97.0
    // Structural stop = 95.0 -> rawRisk = 2.0
    // Target = 103.1 -> rawReward = 6.1 -> grossR = 3.05 (> 3.0)
    // Two-sided cost = 16 bps on 97.0 = 0.1552
    // effectiveReward = 6.1 - 0.1552 = 5.9448; effectiveRisk = 2.0 + 0.1552 = 2.1552
    // netR = 5.9448 / 2.1552 = 2.76 < 3.0 -> BELOW_MIN_R (WATCH_ONLY)!
    const boundaryFail = computeWeightedSplitBatchNetR({
      side: 'LONG',
      batches: [
        { price: 100, quantity: 10 },
        { price: 96, quantity: 30 },
      ],
      structuralInvalidationPrice: 95.0,
      targetPrice: 103.1,
      minNetR: 3.0,
      feeBpsRoundTrip: 10,
      slippageBpsRoundTrip: 6,
    });

    assert.equal(boundaryFail.weightedEntryPrice, 97);
    assert.equal(boundaryFail.totalQuantity, 40);
    assert.equal(boundaryFail.batchCount, 2);
    assert.equal(boundaryFail.grossR, 3.05);
    assert.ok((boundaryFail.netR ?? 99) < 3.0);
    assert.equal(boundaryFail.meetsMinNetR, false);
    assert.equal(boundaryFail.status, 'BELOW_MIN_R');
    assert.equal(boundaryFail.stopShrunkForR, false);

    // Attempt to shrink stop-loss from 95.0 up to 96.2 to fake 3R -> MUST be blocked!
    const shrinkAttempt = computeWeightedSplitBatchNetR({
      side: 'LONG',
      batches: [
        { price: 100, quantity: 10 },
        { price: 96, quantity: 30 },
      ],
      structuralInvalidationPrice: 95.0,
      customStopPrice: 96.2,
      targetPrice: 103.1,
      minNetR: 3.0,
      feeBpsRoundTrip: 10,
      slippageBpsRoundTrip: 6,
    });

    assert.equal(shrinkAttempt.stopShrinkAttemptBlocked, true);
    assert.equal(shrinkAttempt.stopShrunkForR, false);
    assert.equal(shrinkAttempt.stopLossPrice, 95.0);
    assert.equal(shrinkAttempt.meetsMinNetR, false);

    // Passing Net R >= 3.0 with real target 104.2 (rawReward = 7.2, netR = (7.2-0.1552)/(2+0.1552) = 3.27 >= 3.0)
    const qualified = computeWeightedSplitBatchNetR({
      side: 'LONG',
      batches: [
        { price: 100, quantity: 10 },
        { price: 96, quantity: 30 },
      ],
      structuralInvalidationPrice: 95.0,
      targetPrice: 104.2,
      minNetR: 3.0,
      feeBpsRoundTrip: 10,
      slippageBpsRoundTrip: 6,
    });
    assert.equal(qualified.meetsMinNetR, true);
    assert.equal(qualified.status, 'QUALIFIED');
    assert.ok((qualified.netR ?? 0) >= 3.0);

    // Missing stop/target -> MISSING_DATA (never qualifies)
    const missing = computeWeightedSplitBatchNetR({
      side: 'SHORT',
      batches: [{ price: 100, quantity: 5 }],
      structuralInvalidationPrice: null,
      targetPrice: 90,
      minNetR: 3.0,
      feeBpsRoundTrip: 10,
      slippageBpsRoundTrip: 6,
    });
    assert.equal(missing.status, 'MISSING_DATA');
    assert.equal(missing.meetsMinNetR, false);
    assert.equal(missing.netR, null);
  });
});

describe('Market Environment Filter — Missing/Stale/Conflicting Data, Event Window & Sector Ranking', () => {
  const anchorCloseMs = Date.UTC(2026, 0, 15, 20, 0, 0); // Winter EST: 15:00 EST -> 2026-01-16 04:00:00 CST (cross-midnight winter DST test!)
  const nowMs = anchorCloseMs + 10_000;

  it('marks UNKNOWN on missing QQQ, stale bars, insufficient breadth, timestamp conflict, and missing event source (no fake fallback)', () => {
    // 1. Missing QQQ
    const missingRes = evaluateMarketEnvironment({
      benchmarkQqqCandles5m: null,
      benchmarkSource: 'MISSING',
      symbolFeeds: [{ symbol: 'NVDA/USDT:PERP', candles5m: null, candles1h: null, source: 'MISSING' }],
      eventSourceStatus: 'MISSING',
      nowMs,
    });
    assert.equal(missingRes.benchmark.dataQuality, 'MISSING');
    assert.equal(missingRes.marketRegime, 'UNKNOWN');
    assert.equal(missingRes.breadth.status, 'INSUFFICIENT_SAMPLE');
    assert.equal(missingRes.symbols[0].longDecision.grade, 'UNKNOWN');
    assert.equal(missingRes.symbols[0].shortDecision.grade, 'UNKNOWN');

    // 2. Stale data (age > maxDataStaleSec = 600s)
    const staleNowMs = anchorCloseMs + 900_000;
    const qqq5m = buildSeries({
      anchorCloseMs,
      intervalSec: 300,
      closes: [500, 501, 502, 503, 504, 505, 506],
    });
    const staleRes = evaluateMarketEnvironment({
      benchmarkQqqCandles5m: qqq5m,
      benchmarkSource: 'BINANCE_USDM_FAPI',
      symbolFeeds: [{ symbol: 'NVDA/USDT:PERP', candles5m: qqq5m, candles1h: null, source: 'BINANCE_USDM_FAPI' }],
      eventSourceStatus: 'MISSING',
      nowMs: staleNowMs,
    });
    assert.equal(staleRes.benchmark.dataQuality, 'STALE');
    assert.equal(staleRes.marketRegime, 'UNKNOWN');

    // 3. Timestamp alignment conflict (symbol last closed bar differs from QQQ anchor by 15 minutes)
    const shifted5m = buildSeries({
      anchorCloseMs: anchorCloseMs - 900_000,
      intervalSec: 300,
      closes: [100, 101, 102, 103, 104, 105, 106],
    });
    const conflictRes = evaluateMarketEnvironment({
      benchmarkQqqCandles5m: qqq5m,
      benchmarkSource: 'BINANCE_USDM_FAPI',
      symbolFeeds: [{ symbol: 'NVDA/USDT:PERP', candles5m: shifted5m, candles1h: null, source: 'BINANCE_USDM_FAPI' }],
      eventSourceStatus: 'VERIFIED',
      nowMs,
    });
    assert.equal(conflictRes.symbols[0].dataQuality, 'CONFLICT');
    assert.equal(conflictRes.symbols[0].longDecision.grade, 'UNKNOWN');

    // Verify winter cross-midnight Beijing time (2026-01-15 20:00 UTC -> 2026-01-16 04:00:00 CST)
    assert.match(conflictRes.benchmark.anchorCloseBeijing ?? '', /^2026-01-16 04:00:00/);
    assert.match(conflictRes.benchmark.anchorCloseUsEastern ?? '', /^2026-01-15 15:00:00/);
  });

  it('ranks multiple sectors by excess return vs QQQ, detects event blackout windows, and honors configurable thresholds', () => {
    const qqq5m = buildSeries({
      anchorCloseMs,
      intervalSec: 300,
      closes: [500, 500.2, 500.4, 500.6, 501.0, 501.8, 502.5], // +0.38% 15m -> STRONG
    });
    const h1 = buildStructured1hSeries({
      anchorCloseMs,
      pocPrice: 100,
      valPrice: 99,
      vahPrice: 101,
      swingLow: 98,
      swingHigh: 112,
    });
    const strongSemi5m = buildSeries({
      anchorCloseMs,
      intervalSec: 300,
      closes: [98.5, 98.8, 99.0, 99.2, 99.5, 99.7, 101.2], // Strong breakout/reclaim +2.0%
    });
    const flatTech5m = buildSeries({
      anchorCloseMs,
      intervalSec: 300,
      closes: [100.0, 100.0, 100.1, 100.0, 100.0, 100.0, 99.9], // Lagging -0.1%
    });

    const events: EnvScheduledEvent[] = [
      {
        id: 'evt_nvda_er',
        kind: 'EARNINGS',
        title: 'NVDA 季度财报发布',
        baseAsset: 'NVDA',
        eventTimeMs: nowMs + 6 * 3600 * 1000, // 6h ahead (inside default 24h window)
        source: 'VERIFIED_CALENDAR',
      },
    ];

    const res = evaluateMarketEnvironment({
      benchmarkQqqCandles5m: qqq5m,
      benchmarkSource: 'BINANCE_USDM_FAPI',
      symbolFeeds: [
        { symbol: 'NVDA/USDT:PERP', candles5m: strongSemi5m, candles1h: h1, source: 'BINANCE_USDM_FAPI', customTargetLong: 112 },
        { symbol: 'MU/USDT:PERP', candles5m: strongSemi5m, candles1h: h1, source: 'BINANCE_USDM_FAPI', customTargetLong: 112 },
        { symbol: 'MSFT/USDT:PERP', candles5m: flatTech5m, candles1h: h1, source: 'BINANCE_USDM_FAPI' },
        { symbol: 'AAPL/USDT:PERP', candles5m: flatTech5m, candles1h: h1, source: 'BINANCE_USDM_FAPI' },
      ],
      events,
      eventSourceStatus: 'VERIFIED',
      thresholds: sanitizeEnvThresholds({ minNetR: 2.5, breadthStrongMinPct: 50 }),
      nowMs,
    });

    assert.equal(res.thresholds.minNetR, 2.5);
    assert.equal(res.sectorRankings.length, 2);
    // Semiconductor sector must outrank Big Tech
    assert.equal(res.sectorRankings[0].sectorId, 'semiconductor');
    assert.equal(res.sectorRankings[0].rank, 1);
    assert.equal(res.sectorRankings[0].synchrony, 'SYNC_UP');
    assert.equal(res.sectorRankings[1].sectorId, 'megacap_tech');
    assert.equal(res.sectorRankings[1].rank, 2);

    // NVDA has earnings in 6h -> EARNINGS_BLACKOUT -> downgraded to WATCH_ONLY even though trend/R are great!
    const nvda = res.symbols.find((s) => s.identity.contractSymbol === 'NVDAUSDT');
    assert.ok(nvda);
    assert.equal(nvda.eventWindow.state, 'EARNINGS_BLACKOUT');
    assert.equal(nvda.longDecision.grade, 'WATCH_ONLY');

    // MU has NO earnings -> passes cleanly as PRIORITY_CANDIDATE!
    const mu = res.symbols.find((s) => s.identity.contractSymbol === 'MUUSDT');
    assert.ok(mu);
    assert.equal(mu.eventWindow.state, 'CLEAR');
    assert.equal(mu.longDecision.grade, 'PRIORITY_CANDIDATE');
  });

  it('server service never fabricates fallback candles when upstream fetcher fails', async () => {
    const res = await runMarketEnvironmentFilter(
      { watchlist: ['MU/USDT:PERP', 'MUU/USDT:PERP', 'MU.US'] },
      {
        fetchKlines: async () => ({ candles: null, error: 'Simulated upstream 503' }),
        env: {},
        nowMs,
      }
    );
    assert.equal(res.readOnlyMode, true);
    assert.equal(res.tradingWriteCapability, false);
    assert.equal(res.benchmark.dataQuality, 'MISSING');
    assert.equal(res.marketRegime, 'UNKNOWN');
    assert.equal(res.eventSourceStatus, 'MISSING');
    assert.equal(res.rejectedInputs.length, 1);
    assert.equal(res.rejectedInputs[0].inputSymbol, 'MU.US');
    assert.equal(res.symbols.length, 2);
    assert.equal(res.symbols[0].dataQuality, 'MISSING');
    assert.equal(res.symbols[1].dataQuality, 'MISSING');
  });
});

describe('Market Environment Filter — Strict Read-Only Isolation Audit', () => {
  it('contains ZERO imports or references to liveExecution, priceAlertStore, or usdmAlertWorker', () => {
    const files = [
      path.resolve('src/quant/marketEnvironmentFilter.ts'),
      path.resolve('src/server/marketEnvironmentService.ts'),
      path.resolve('src/lib/marketEnvironmentClient.ts'),
      path.resolve('src/components/MarketEnvironmentFilterPanel.tsx'),
    ];
    const forbiddenPatterns = [
      'liveExecution',
      'executeUnifiedOrder',
      'cancelUnifiedOrder',
      'submitStandaloneProtectiveTpSl',
      'priceAlertStore',
      'usdmAlertWorker',
      '/api/live/',
      '/api/price-alerts',
    ];
    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const token of forbiddenPatterns) {
        assert.equal(
          content.includes(token),
          false,
          `Read-only violation: ${path.basename(filePath)} must NOT reference ${token}`
        );
      }
    }
    assert.equal(DEFAULT_ENV_FILTER_THRESHOLDS.minNetR, 3.0);
  });
});
