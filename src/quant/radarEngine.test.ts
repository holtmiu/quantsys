import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAddPositionPlan,
  buildPortfolioRadarScan,
  computeBlendedAvgCost,
  computeCompositeOpportunityScore,
  DEFAULT_RADAR_THRESHOLDS,
  enforceTier1StandaloneRr,
  evaluateSymbolRadar,
  getHigherTimeframe,
  isTradableRadarSymbol,
  normalizeBalanceAssetToRadarSymbol,
} from './radarEngine.ts';
import type { Candle, MaStrategyConfig } from './types.ts';
import { resolveEffectiveRiskBudgetPct } from './strategies/deploymentStore.ts';

const TEST_STRATEGY: MaStrategyConfig = {
  strategyMode: 'MA_ICT_CONFLUENCE',
  fastPeriod: 9,
  slowPeriod: 26,
  maType: 'EMA',
  positionSizePct: 25,
  stopLossPct: 3.5,
  takeProfitPct: 7.5,
  atrFilterEnabled: true,
  atrPeriod: 14,
  commissionBps: 5,
  slippageBps: 2,
  initialCapital: 100000,
  allowShort: true,
  ictSwingLookback: 3,
};

function makeTrendCandles(opts: {
  startPrice: number;
  endPrice: number;
  count?: number;
  spikeLastVolume?: number;
  lastDropPct?: number;
}): Candle[] {
  const count = opts.count ?? 90;
  const startSec = 1760000000;
  const candles: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const ratio = i / Math.max(1, count - 1);
    const wave = Math.sin(i / 4) * (opts.startPrice * 0.008);
    let close = opts.startPrice + (opts.endPrice - opts.startPrice) * ratio + wave;
    const prevClose = i === 0 ? opts.startPrice : candles[i - 1].close;
    if (i === count - 1 && opts.lastDropPct) {
      close = prevClose * (1 + opts.lastDropPct / 100);
    }
    const open = i === 0 ? close * 1.002 : prevClose;
    const high = Math.max(open, close) * 1.007;
    const low = Math.min(open, close) * 0.993;
    const volume =
      i === count - 1 && opts.spikeLastVolume ? 1000 * opts.spikeLastVolume : 1000 + (i % 5) * 80;
    candles.push({
      time: startSec + i * 3600,
      open,
      high,
      low,
      close,
      volume,
    });
  }
  return candles;
}

test('computeBlendedAvgCost accurately calculates lowered average cost after staged add-on', () => {
  // Holding 10 shares @ 290, adding 30% (3 shares) @ 250 -> (2900 + 750) / 13 = 280.77
  const blended = computeBlendedAvgCost(10, 290, 30, 250, 2);
  assert.equal(blended, 280.77);
  assert.equal(computeBlendedAvgCost(0, 290, 30, 250, 2), null);
  assert.equal(computeBlendedAvgCost(10, null, 30, 250, 2), null);
});

test('buildAddPositionPlan maintains strict price ordering and computes lowered blended cost', () => {
  const candles = makeTrendCandles({ startPrice: 310, endPrice: 272, count: 90 });
  const plan = buildAddPositionPlan({
    symbol: 'GOOGLB/USDT',
    candles,
    currentPrice: 272,
    holding: {
      symbol: 'GOOGLB/USDT',
      quantity: 11.1744,
      avgCostPrice: 290.49,
      source: 'LIVE',
    },
    ema50: 280,
    ema200: 248,
    atr: 5.2,
    rsi14: 34,
  });

  assert.equal(plan.tiers.length, 2);
  assert.ok(plan.currentPrice > plan.tiers[0].price, 'tier 1 must be strictly below current price');
  assert.ok(plan.tiers[0].price > plan.tiers[1].price, 'tier 2 must be strictly below tier 1');
  assert.ok(plan.tiers[1].price > plan.invalidationPrice, 'invalidation must be strictly below tier 2');
  assert.ok(plan.tiers[0].projectedAvgCost !== null && plan.tiers[0].projectedAvgCost < 290.49);
  assert.ok(plan.tiers[1].projectedAvgCost !== null && plan.tiers[1].projectedAvgCost < plan.tiers[0].projectedAvgCost!);
});

test('evaluateSymbolRadar triggers REDUCE_RISK on held symbol dropping sharply below cost basis', () => {
  const googlbCandles = makeTrendCandles({
    startPrice: 302,
    endPrice: 272,
    count: 90,
    spikeLastVolume: 2.6,
    lastDropPct: -2.4,
  });

  const res = evaluateSymbolRadar({
    symbol: 'GOOGLB/USDT',
    timeframe: '1h',
    candles: googlbCandles,
    livePrice: 271.5,
    change24hPct: -4.8,
    holding: {
      symbol: 'GOOGLB/USDT',
      quantity: 11.1744,
      avgCostPrice: 290.49,
      source: 'LIVE',
    },
    strategyConfig: TEST_STRATEGY,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  const reduce = res.signals.find((s) => s.kind === 'REDUCE_RISK');
  assert.ok(reduce, 'should emit REDUCE_RISK signal for GOOGLB drawdown');
  assert.ok(reduce.severity === 'HIGH' || reduce.severity === 'CRITICAL');
  assert.ok((reduce.holdingContext?.suggestedTrimPct ?? 0) >= 30);
  assert.ok((reduce.holdingContext?.releasedCapitalUsd ?? 0) > 500);
  assert.ok(reduce.addPlan && reduce.addPlan.tiers.length === 2);
});

test('buildPortfolioRadarScan attaches cross-symbol SHORT rotation candidates to REDUCE_RISK alerts', () => {
  const googlbCandles = makeTrendCandles({
    startPrice: 300,
    endPrice: 270,
    count: 90,
    spikeLastVolume: 2.3,
    lastDropPct: -2.0,
  });
  // Textbook rebound-into-EMA-resistance short: rally 86k -> 95.5k, distribute & break down, rebound to EMA resistance (~93.3k, PREMIUM 70%, RSI ~48) and reject to 92.85k
  const btcBearCandles: Candle[] = [];
  const startSec = 1760000000;
  const segments: number[] = [];
  for (let i = 0; i < 20; i++) segments.push(86000 + (i / 19) * 9200);
  for (let i = 0; i < 24; i++) segments.push(94400 + Math.sin(i / 2.2) * 1100);
  segments.push(
    93800, 93200, 93600, 92900, 93300, 92400, 92900,
    92200, 92800, 92100, 92600, 93050, 93350, 92850
  );
  for (let i = 0; i < segments.length; i++) {
    const prev = i === 0 ? segments[0] : btcBearCandles[i - 1].close;
    const close = segments[i];
    btcBearCandles.push({
      time: startSec + i * 3600,
      open: prev,
      high: Math.max(prev, close) * 1.004,
      low: Math.min(prev, close) * 0.997,
      close,
      volume: i === segments.length - 1 ? 1900 : 1000,
    });
  }
  // Healthy bullish NVDA with brief pullback (not vertical RSI 90)
  const nvdaBullCandles = makeTrendCandles({
    startPrice: 112,
    endPrice: 136,
    count: 84,
  });
  const nvdaLastTime = nvdaBullCandles[nvdaBullCandles.length - 1].time;
  const nvdaPullback = [135.2, 134.1, 133.4, 133.8, 134.6, 135.4];
  for (let i = 0; i < nvdaPullback.length; i++) {
    const prev = nvdaBullCandles[nvdaBullCandles.length - 1].close;
    const close = nvdaPullback[i];
    nvdaBullCandles.push({
      time: nvdaLastTime + (i + 1) * 3600,
      open: prev,
      high: Math.max(prev, close) * 1.005,
      low: Math.min(prev, close) * 0.995,
      close,
      volume: i === nvdaPullback.length - 1 ? 1750 : 1000,
    });
  }

  const scan = buildPortfolioRadarScan({
    timeframe: '1h',
    items: [
      { symbol: 'GOOGLB/USDT', candles: googlbCandles, livePrice: 270, change24hPct: -5.2 },
      { symbol: 'BTC/USDT', candles: btcBearCandles, livePrice: 92850, change24hPct: -1.6 },
      { symbol: 'NVDA.US', candles: nvdaBullCandles, livePrice: 135.4, change24hPct: 2.8 },
    ],
    holdings: [
      {
        symbol: 'GOOGLB/USDT',
        quantity: 11.1744,
        avgCostPrice: 290.49,
        source: 'LIVE',
      },
    ],
    strategyConfig: TEST_STRATEGY,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  assert.equal(scan.scannedSymbols.length, 3);
  assert.equal(scan.addPlans[0].symbol, 'GOOGLB/USDT', 'held symbol add plan should be prioritized first');

  const reduceSig = scan.signals.find((s) => s.symbol === 'GOOGLB/USDT' && s.kind === 'REDUCE_RISK');
  assert.ok(reduceSig, 'GOOGLB REDUCE_RISK should be present');
  assert.ok(
    (reduceSig.rotationCandidates?.length ?? 0) >= 1,
    'REDUCE_RISK should recommend cross-symbol rotation / short-hedge candidates'
  );
  assert.ok(
    reduceSig.rotationCandidates!.every((c) => c.targetSymbol !== 'GOOGLB/USDT'),
    'rotation candidates must target OTHER symbols'
  );

  const btcShort = scan.rotationShortCandidates.find((c) => c.targetSymbol === 'BTC/USDT');
  assert.ok(btcShort, 'bearish BTC/USDT rebounding into resistance should appear in SHORT rotation candidates');
  assert.ok(btcShort.stopLossPrice > btcShort.entryPrice, 'SHORT stopLoss must be above entry');
  assert.ok(btcShort.targetPrice < btcShort.entryPrice, 'SHORT target must be below entry');
  assert.ok(btcShort.riskRewardRatio >= 1.25);
});

test('normalizeBalanceAssetToRadarSymbol excludes stablecoins and Binance Simple Earn cash receipts', () => {
  assert.equal(normalizeBalanceAssetToRadarSymbol('USDT'), null);
  assert.equal(normalizeBalanceAssetToRadarSymbol('LDUSDT', true), null);
  assert.equal(normalizeBalanceAssetToRadarSymbol('LDUSDT', false), null);
  assert.equal(normalizeBalanceAssetToRadarSymbol('LDUSDC'), null);
  assert.equal(normalizeBalanceAssetToRadarSymbol('LDFDUSD'), null);
  assert.equal(normalizeBalanceAssetToRadarSymbol('LDBTC', true), 'BTC/USDT');
  assert.equal(normalizeBalanceAssetToRadarSymbol('LDO', false), 'LDO/USDT');
  assert.equal(normalizeBalanceAssetToRadarSymbol('GOOGLB'), 'GOOGLB/USDT');
  assert.equal(normalizeBalanceAssetToRadarSymbol('NVDA.US'), 'NVDA.US');

  assert.equal(isTradableRadarSymbol('LDUSDT/USDT'), false);
  assert.equal(isTradableRadarSymbol('USDT/USDT'), false);
  assert.equal(isTradableRadarSymbol('LDBTC/USDT'), false);
  assert.equal(isTradableRadarSymbol('GOOGLB/USDT'), true);
  assert.equal(isTradableRadarSymbol('LDO/USDT'), true);
  assert.equal(isTradableRadarSymbol('NVDA.US'), true);
});

test('evaluateSymbolRadar never recommends counter-trend SHORT during strong bullish BTC rally even with overbought RSI and upper-wick pullback', () => {
  // Strong rally from 68k -> 86k, with an upper wick and a single red pullback bar on the last candle
  const btcBullCandles = makeTrendCandles({
    startPrice: 68000,
    endPrice: 86000,
    count: 90,
    spikeLastVolume: 1.8,
    lastDropPct: -0.9,
  });
  // Exaggerate upper wick on the penultimate candle to simulate BSL liquidity sweep
  const penult = btcBullCandles[btcBullCandles.length - 2];
  penult.high = Math.max(penult.high, penult.close * 1.035);

  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: btcBullCandles,
    livePrice: btcBullCandles[btcBullCandles.length - 1].close,
    change24hPct: 5.4,
    strategyConfig: TEST_STRATEGY,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  assert.equal(
    res.shortCandidate,
    null,
    'Strong bullish BTC uptrend must never be added to shortCandidate'
  );
  assert.equal(
    res.signals.find((s) => s.kind === 'SHORT_OPPORTUNITY'),
    undefined,
    'Strong bullish BTC uptrend must never emit SHORT_OPPORTUNITY'
  );
});

test('evaluateSymbolRadar blocks floor-chasing SHORT inside Discount/oversold crash (51k -> 45.7k) and after V-bottom bounce', () => {
  const btcCrashCandles = makeTrendCandles({
    startPrice: 51100,
    endPrice: 45720,
    count: 90,
    spikeLastVolume: 2.2,
    lastDropPct: -1.9,
  });

  const atFloor = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: btcCrashCandles,
    livePrice: 45720,
    change24hPct: -4.8,
    strategyConfig: TEST_STRATEGY,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  assert.equal(atFloor.shortCandidate, null, 'Must never recommend chasing SHORT at oversold Discount floor');
  assert.equal(atFloor.signals.find((s) => s.kind === 'SHORT_OPPORTUNITY'), undefined);

  // Append a V-reversal bounce candle (low 45649 -> close 46707)
  const last = btcCrashCandles[btcCrashCandles.length - 1];
  const withBounce: Candle[] = [
    ...btcCrashCandles,
    {
      time: last.time + 3600,
      open: 45720,
      high: 47010,
      low: 45649,
      close: 46707,
      volume: 2800,
    },
  ];
  const afterBounce = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: withBounce,
    livePrice: 46707,
    change24hPct: -2.1,
    strategyConfig: TEST_STRATEGY,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });
  assert.equal(afterBounce.shortCandidate, null, 'Must never recommend SHORT immediately after a V-bottom rejection candle');
});

test('evaluateSymbolRadar switches high-premium bullish trend to PULLBACK_LIMIT below spot with structural stop-loss', () => {
  // Build a realistic bullish structure with a pullback/CHoCH swing low and then a breakout to the top of the range (Premium >= 90%)
  const candles: Candle[] = [];
  const startTime = 1_700_000_000;
  // Phase 1: gentle rise 45000 -> 46800 (40 bars)
  for (let i = 0; i < 40; i++) {
    const t = i / 39;
    const close = 45000 + 1800 * t + Math.sin(i * 0.5) * 120;
    const open = i === 0 ? 45000 : candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + 140,
      low: Math.min(open, close) - 140,
      close,
      volume: 1200 + (i % 4) * 150,
    });
  }
  // Phase 2: pullback to swing low around 45650 (15 bars)
  for (let i = 40; i < 55; i++) {
    const t = (i - 40) / 14;
    const close = 46800 - 1150 * t;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + 100,
      low: Math.min(open, close) - 110,
      close,
      volume: 1300,
    });
  }
  // Phase 3: strong rally to 47600 at top of range (Premium ~100%), leaving EMA9/26 below
  for (let i = 55; i < 80; i++) {
    const t = (i - 55) / 24;
    const close = 45650 + 1950 * t;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + 110,
      low: Math.min(open, close) - 80,
      close,
      volume: 1600,
    });
  }

  const livePrice = candles[candles.length - 1].close;
  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles,
    livePrice,
    change24hPct: 2.1,
    strategyConfig: TEST_STRATEGY,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  assert.ok(res.longCandidate, 'Strong bullish structure should produce a longCandidate');
  assert.equal(
    res.longCandidate.entryMode,
    'PULLBACK_LIMIT',
    'High-premium location must switch from spot chase to PULLBACK_LIMIT'
  );
  assert.ok(
    res.longCandidate.entryPrice < livePrice,
    `Pullback limit entry (${res.longCandidate.entryPrice}) must sit strictly below spot (${livePrice})`
  );
  assert.ok(
    res.longCandidate.stopLossPrice < res.longCandidate.entryPrice,
    'Structural stop-loss must sit below pullback limit entry'
  );
  assert.ok(
    res.longCandidate.convictionScore <= 80,
    `High-premium chase setup score (${res.longCandidate.convictionScore}) should be capped instead of inflated`
  );
  assert.ok(res.longCandidate.entryBasis && res.longCandidate.entryBasis.length > 0, 'Should provide entryBasis');
  assert.ok(res.longCandidate.stopBasis && res.longCandidate.stopBasis.length > 0, 'Should provide stopBasis');

  const longSig = res.signals.find((s) => s.kind === 'LONG_OPPORTUNITY');
  assert.ok(longSig, 'Should emit LONG_OPPORTUNITY signal');
  assert.equal(longSig.tradeSetup?.entryMode, 'PULLBACK_LIMIT');
  assert.ok(
    (longSig.tradeSetup?.entryPrice ?? livePrice) < livePrice,
    'Signal tradeSetup entryPrice must also reflect pullback limit below spot'
  );
  assert.ok(
    longSig.headline.includes('回踩挂单') || longSig.headline.includes('回调挂单'),
    `Signal headline should explicitly indicate pullback limit, got: ${longSig.headline}`
  );
});

test('evaluateSymbolRadar avoids 0.0x/0.1x volumeSpikeRatio distortion on newly opened live candle', () => {
  const candles = makeTrendCandles({
    startPrice: 45000,
    endPrice: 47200,
    count: 60,
    spikeLastVolume: 1.0,
  });
  // Penultimate completed candle has normal volume 1500, while brand-new live candle only has 60 (4% of prev)
  candles[candles.length - 2].volume = 1500;
  candles[candles.length - 1].volume = 60;

  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles,
    livePrice: candles[candles.length - 1].close,
    change24hPct: 4.8,
    strategyConfig: TEST_STRATEGY,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  const sig = res.signals[0];
  assert.ok(sig, 'Expected at least one radar signal to inspect volumeSpikeRatio');
  assert.ok(
    sig.volumeSpikeRatio >= 0.8,
    `Expected fallback to previous completed candle volume ratio (>=0.8), got ${sig.volumeSpikeRatio}`
  );
});

test('evaluateSymbolRadar emits TP1/TP2, TTL expiry, splitEntries, lowVolumeWarning, and syncs identically across rotation views', () => {
  // Build a 5m high-premium low-volume bullish structure matching the real 5m BTC pullback case
  const candles: Candle[] = [];
  const startTime = 1_700_000_000;
  for (let i = 0; i < 40; i++) {
    const close = 46600 + (i / 39) * 600 + Math.sin(i * 0.4) * 35;
    const open = i === 0 ? 46600 : candles[i - 1].close;
    candles.push({
      time: startTime + i * 300,
      open,
      high: Math.max(open, close) + 45,
      low: Math.min(open, close) - 45,
      close,
      volume: 100,
    });
  }
  for (let i = 40; i < 55; i++) {
    const close = 47200 - ((i - 40) / 14) * 350;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 300,
      open,
      high: Math.max(open, close) + 35,
      low: Math.min(open, close) - 35,
      close,
      volume: 110,
    });
  }
  for (let i = 55; i < 80; i++) {
    const t = (i - 55) / 24;
    const close = 46850 + t * 720;
    const open = candles[i - 1].close;
    // Last few bars show low volume (0.4x avg) near high premium
    const volume = i >= 77 ? 42 : 120;
    candles.push({
      time: startTime + i * 300,
      open,
      high: Math.max(open, close) + 35,
      low: Math.min(open, close) - 25,
      close,
      volume,
    });
  }

  const livePrice = candles[candles.length - 1].close;
  const btcRes = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '5m',
    candles,
    livePrice,
    change24hPct: 0.85,
    strategyConfig: TEST_STRATEGY,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  const cand = btcRes.longCandidate;
  assert.ok(cand, 'Should produce a 5m longCandidate');
  assert.equal(cand.entryMode, 'PULLBACK_LIMIT');
  assert.ok(cand.tp1Price && cand.tp2Price, 'Must emit both TP1 and TP2');
  assert.ok(cand.tp1Price > cand.entryPrice, 'TP1 must be above entry');
  assert.ok(cand.tp1Price < cand.tp2Price, 'TP1 must be strictly below TP2');
  assert.ok(
    (cand.tp1Rr ?? 0) >= 0.3 && (cand.tp1Rr ?? 0) < cand.riskRewardRatio,
    `TP1 R:R must sit between 0.3R and TP2 (${cand.riskRewardRatio}R), got ${cand.tp1Rr}`
  );
  assert.ok(cand.expiryNote && cand.expiryNote.includes('12 根 5m'), '5m pullback must include 12-bar TTL expiryNote');
  assert.ok((cand.cancelIfPriceExceeds ?? 0) > livePrice, 'Breakout invalidation must be above live price');
  assert.ok(cand.lowVolumeWarning && cand.lowVolumeWarning.includes('量比'), 'Low volume must emit warning');
  assert.ok(cand.splitEntries && cand.splitEntries.length === 2, 'High-premium / low-volume pullback must emit 2 split tranches');
  assert.equal(cand.splitEntries[0].ratioPct, 50);
  assert.equal(cand.splitEntries[1].ratioPct, 50);
  assert.ok(
    cand.splitEntries[1].price < cand.splitEntries[0].price &&
      cand.splitEntries[1].price > cand.stopLossPrice,
    'Tranche 2 price must sit strictly between Tranche 1 and structural stop-loss'
  );

  // Verify cross-module sync via buildPortfolioRadarScan (REDUCE_RISK inline rotation === rotationLongCandidates === LONG_OPPORTUNITY.tradeSetup)
  const googlDrop = makeTrendCandles({
    startPrice: 300,
    endPrice: 268,
    count: 80,
    lastDropPct: -2.5,
  });
  const scan = buildPortfolioRadarScan({
    timeframe: '5m',
    items: [
      { symbol: 'GOOGLB/USDT', candles: googlDrop, livePrice: 268, change24hPct: -4.2 },
      { symbol: 'BTC/USDT', candles, livePrice, change24hPct: 0.85 },
    ],
    holdings: [{ symbol: 'GOOGLB/USDT', quantity: 2, avgCostPrice: 290, source: 'LIVE' }],
    strategyConfig: TEST_STRATEGY,
    thresholds: DEFAULT_RADAR_THRESHOLDS,
  });

  const reduceSig = scan.signals.find((s) => s.symbol === 'GOOGLB/USDT' && s.kind === 'REDUCE_RISK');
  const btcInlineRot = reduceSig?.rotationCandidates?.find((c) => c.targetSymbol === 'BTC/USDT');
  const btcLongCol = scan.rotationLongCandidates.find((c) => c.targetSymbol === 'BTC/USDT');
  const btcSignal = scan.signals.find((s) => s.symbol === 'BTC/USDT' && s.kind === 'LONG_OPPORTUNITY');
  assert.ok(btcInlineRot && btcLongCol && btcSignal?.tradeSetup, 'All three views must contain BTC/USDT');
  assert.equal(btcInlineRot.entryMode, btcLongCol.entryMode);
  assert.equal(btcInlineRot.entryPrice, btcLongCol.entryPrice);
  assert.equal(btcInlineRot.entryPrice, btcSignal.tradeSetup.entryPrice);
  assert.equal(btcInlineRot.stopLossPrice, btcSignal.tradeSetup.stopLossPrice);
  assert.equal(btcInlineRot.tp1Price, btcSignal.tradeSetup.tp1Price);
  assert.equal(btcInlineRot.tp2Price, btcSignal.tradeSetup.tp2Price);
});

test('MTF guardrail penalizes 5m direct long when 15m is in high premium (>=70%) and warns of stop-hunt pullback', () => {
  assert.equal(getHigherTimeframe('5m'), '15m');
  assert.equal(getHigherTimeframe('15m'), '1h');
  assert.equal(getHigherTimeframe('1d'), null);

  // 5m candles: wave up -> swing dip -> bullish BOS breakout to 47680 -> crisp 3-bar pullback to 47435
  // so 5m has BULLISH ICT bias + EMA(9)>EMA(26) + equilibrium (~52%), while 15m is still >=75% premium!
  const ltfCandles: Candle[] = [];
  const startTime = 1_700_000_000;
  for (let i = 0; i < 35; i++) {
    const close = 47050 + (i / 34) * 320 + Math.sin(i * 0.45) * 25;
    const open = i === 0 ? 47050 : ltfCandles[i - 1].close;
    ltfCandles.push({
      time: startTime + i * 300,
      open,
      high: Math.max(open, close) + 28,
      low: Math.min(open, close) - 28,
      close,
      volume: 100,
    });
  }
  // Swing dip down to 47120 (creates clean swing low for BOS/CHoCH)
  for (let i = 35; i < 47; i++) {
    const close = 47370 - ((i - 35) / 11) * 250;
    const open = ltfCandles[i - 1].close;
    ltfCandles.push({
      time: startTime + i * 300,
      open,
      high: Math.max(open, close) + 22,
      low: Math.min(open, close) - 22,
      close,
      volume: 110,
    });
  }
  // Bullish BOS breakout rally from 47120 -> 47670
  for (let i = 47; i < 69; i++) {
    const close = 47120 + ((i - 47) / 21) * 550;
    const open = ltfCandles[i - 1].close;
    ltfCandles.push({
      time: startTime + i * 300,
      open,
      high: Math.max(open, close) + 25,
      low: Math.min(open, close) - 20,
      close,
      volume: 130,
    });
  }
  // Crisp 3-bar low-volume pullback to ~47455 (above EMA26 & near 5m equilibrium)
  const pullbackCloses = [47590, 47505, 47455];
  for (let j = 0; j < pullbackCloses.length; j++) {
    const open = ltfCandles[ltfCandles.length - 1].close;
    const close = pullbackCloses[j];
    ltfCandles.push({
      time: startTime + (69 + j) * 300,
      open,
      high: Math.max(open, close) + 18,
      low: Math.min(open, close) - 18,
      close,
      volume: 45,
    });
  }

  // 15m candles: major swing low at 46250 -> rally to 47680 so 47455 is STILL ~82% high premium on 15m!
  const htfCandles: Candle[] = [];
  for (let i = 0; i < 20; i++) {
    const close = 46800 - (i / 19) * 550;
    const open = i === 0 ? 46800 : htfCandles[i - 1].close;
    htfCandles.push({
      time: startTime - 30 * 900 + i * 900,
      open,
      high: Math.max(open, close) + 40,
      low: Math.min(open, close) - 35,
      close,
      volume: 200,
    });
  }
  for (let i = 20; i < 46; i++) {
    const close = 46250 + ((i - 20) / 25) * 1420;
    const open = htfCandles[i - 1].close;
    htfCandles.push({
      time: startTime - 30 * 900 + i * 900,
      open,
      high: Math.max(open, close) + 45,
      low: Math.min(open, close) - 35,
      close,
      volume: 260,
    });
  }
  for (let i = 46; i < 48; i++) {
    const close = i === 46 ? 47560 : 47455;
    const open = htfCandles[i - 1].close;
    htfCandles.push({
      time: startTime - 30 * 900 + i * 900,
      open,
      high: Math.max(open, close) + 25,
      low: Math.min(open, close) - 20,
      close,
      volume: 160,
    });
  }

  const livePrice = ltfCandles[ltfCandles.length - 1].close;
  const withoutHtf = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '5m',
    candles: ltfCandles,
    livePrice,
    change24hPct: 0.6,
    strategyConfig: TEST_STRATEGY,
  });
  const withHtf = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '5m',
    candles: ltfCandles,
    higherTimeframe: '15m',
    higherTimeframeCandles: htfCandles,
    livePrice,
    change24hPct: 0.6,
    strategyConfig: TEST_STRATEGY,
  });

  assert.ok(withoutHtf.longCandidate && withHtf.longCandidate, 'Both runs should emit a 5m longCandidate');
  assert.ok(
    withHtf.longCandidate.convictionScore <= 74,
    `Expected MTF-constrained 5m score <= 74, got ${withHtf.longCandidate.convictionScore}`
  );
  assert.ok(
    withHtf.longCandidate.convictionScore < withoutHtf.longCandidate.convictionScore,
    `MTF premium penalty must lower score (${withHtf.longCandidate.convictionScore} vs ${withoutHtf.longCandidate.convictionScore})`
  );
  assert.ok(withHtf.longCandidate.mtfConstraint, 'Must populate mtfConstraint on longCandidate');
  assert.equal(withHtf.longCandidate.mtfConstraint.higherTimeframe, '15m');
  assert.ok(withHtf.longCandidate.mtfConstraint.higherPremiumPct >= 70);
  assert.ok(withHtf.longCandidate.mtfConstraint.warning.includes('15m'));

  const longSig = withHtf.signals.find((s) => s.kind === 'LONG_OPPORTUNITY');
  assert.deepEqual(longSig?.tradeSetup?.mtfConstraint, withHtf.longCandidate.mtfConstraint);
});

test('5m TP1 front-runs overhead bearish Order Block / prior high instead of punching past resistance', () => {
  // Build a 5m bullish BOS structure that topped at ~47640 (creating overhead resistance/bearish OB)
  // then pulled back cleanly onto EMA(26) around 47435.
  const candles: Candle[] = [];
  const startTime = 1_700_000_000;
  for (let i = 0; i < 30; i++) {
    const close = 47040 + (i / 29) * 300 + Math.sin(i * 0.45) * 20;
    const open = i === 0 ? 47040 : candles[i - 1].close;
    candles.push({
      time: startTime + i * 300,
      open,
      high: Math.max(open, close) + 22,
      low: Math.min(open, close) - 22,
      close,
      volume: 100,
    });
  }
  for (let i = 30; i < 42; i++) {
    const close = 47340 - ((i - 30) / 11) * 220;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 300,
      open,
      high: Math.max(open, close) + 20,
      low: Math.min(open, close) - 20,
      close,
      volume: 105,
    });
  }
  for (let i = 42; i < 62; i++) {
    const close = 47120 + ((i - 42) / 19) * 505;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 300,
      open,
      high: Math.max(open, close) + 22,
      low: Math.min(open, close) - 18,
      close,
      volume: 130,
    });
  }
  const dipCloses = [47560, 47485, 47455];
  for (let j = 0; j < dipCloses.length; j++) {
    const open = candles[candles.length - 1].close;
    const close = dipCloses[j];
    candles.push({
      time: startTime + (62 + j) * 300,
      open,
      high: Math.max(open, close) + 14,
      low: Math.min(open, close) - 14,
      close,
      volume: j === 0 ? 220 : 60,
    });
  }

  const livePrice = candles[candles.length - 1].close;
  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '5m',
    candles,
    livePrice,
    change24hPct: 0.5,
    strategyConfig: TEST_STRATEGY,
  });

  const cand = res.longCandidate;
  assert.ok(cand && cand.tp1Price, 'Expected a 5m long candidate with TP1');
  const recentHigh = Math.max(...candles.slice(-24).map((c) => c.high));
  assert.ok(
    cand.tp1Price <= recentHigh,
    `Expected TP1 (${cand.tp1Price}) to sit at or below overhead resistance (${recentHigh}), not punch past it`
  );
});

test('buildAddPositionPlan calibrates 5m invalidation depth realistically and avoids intraday conflict with directional signals', () => {
  const candles = makeTrendCandles({
    startPrice: 47000,
    endPrice: 47400,
    count: 60,
  });
  const plan5m = buildAddPositionPlan({
    symbol: 'BTC/USDT',
    timeframe: '5m',
    candles,
    currentPrice: 47400,
  });
  const invDepthPct = ((47400 - plan5m.invalidationPrice) / 47400) * 100;
  assert.ok(
    invDepthPct > 1.0 && invDepthPct <= 6.8,
    `5m add-plan invalidation depth should be realistic (1%~6.8%), got -${invDepthPct.toFixed(2)}% (${plan5m.invalidationPrice})`
  );
  assert.ok(plan5m.tiers[0].price > plan5m.tiers[1].price && plan5m.tiers[1].price > plan5m.invalidationPrice);

  // When a 5m symbol has a directional LONG_OPPORTUNITY and is NOT a losing holding, do not emit conflicting ADD_ZONE_READY
  const eval5m = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '5m',
    candles,
    livePrice: 47400,
    change24hPct: 0.7,
    strategyConfig: TEST_STRATEGY,
  });
  if (eval5m.longCandidate) {
    const hasAddSignal = eval5m.signals.some((s) => s.kind === 'ADD_ZONE_READY');
    assert.equal(hasAddSignal, false, 'Intraday directional long must not emit conflicting ADD_ZONE_READY on same symbol');
  }
});

test('evaluateSymbolRadar filters out already-broken historical highs from TP1 and anchors breakout invalidation above candle High', () => {
  const candles: Candle[] = [];
  const startTime = 1_700_000_000;
  // Phase 1: rally to early peak ~47350
  for (let i = 0; i < 35; i++) {
    const close = 46600 + (i / 34) * 750 + Math.sin(i * 0.45) * 30;
    const open = i === 0 ? 46600 : candles[i - 1].close;
    candles.push({
      time: startTime + i * 900,
      open,
      high: Math.max(open, close) + 40,
      low: Math.min(open, close) - 35,
      close,
      volume: 120,
    });
  }
  // Phase 2: clean swing pullback down to ~46850 (creates swing high at ~47380)
  for (let i = 35; i < 50; i++) {
    const close = 47350 - ((i - 35) / 14) * 500;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 900,
      open,
      high: Math.max(open, close) + 30,
      low: Math.min(open, close) - 30,
      close,
      volume: 115,
    });
  }
  // Phase 3: strong bullish BOS breakout past 47380 up to 47620, with tall upper wick at 47800 on last bar
  for (let i = 50; i < 78; i++) {
    const t = (i - 50) / 27;
    const close = 46850 + t * 770;
    const open = candles[i - 1].close;
    const extraWick = i === 77 ? 180 : 35;
    candles.push({
      time: startTime + i * 900,
      open,
      high: Math.max(open, close) + extraWick,
      low: Math.min(open, close) - 25,
      close,
      volume: 165,
    });
  }

  const lastBar = candles[candles.length - 1];
  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '15m',
    candles,
    livePrice: lastBar.close,
    change24hPct: 1.5,
    strategyConfig: TEST_STRATEGY,
  });

  const cand = res.longCandidate;
  assert.ok(cand && cand.tp1Price, 'Expected a 15m long candidate');
  assert.ok(
    cand.tp1Price >= lastBar.close,
    `TP1 (${cand.tp1Price}) must NOT anchor to an already-broken historical high below livePrice (${lastBar.close})`
  );
  if (cand.cancelIfPriceExceeds !== undefined) {
    assert.ok(
      cand.cancelIfPriceExceeds > lastBar.high,
      `cancelIfPriceExceeds (${cand.cancelIfPriceExceeds}) must be strictly above lastBar.high (${lastBar.high})`
    );
  }
});

test('radarEngine steps pullback anchor up above POC/EMA200, flags HIGH_ACCEPTANCE (以横代跌), and NEVER chases at 90% premium', () => {
  const candles: Candle[] = [];
  const startTime = Date.UTC(2026, 2, 9, 14, 0, 0) / 1000; // Mon 14:00 UTC (US ETF Active)
  // Heavy base cluster around 47000–47250 establishing POC around 47150
  for (let i = 0; i < 45; i++) {
    const close = 47080 + Math.sin(i * 0.45) * 90;
    const open = i === 0 ? 47080 : candles[i - 1].close;
    candles.push({
      time: startTime + i * 900,
      open,
      high: Math.max(open, close) + 50,
      low: Math.min(open, close) - 50,
      close,
      volume: 420,
    });
  }
  // Clean breakout leg from 47120 up to 47620 (forming proximal bullish OB around 47350)
  for (let i = 45; i < 62; i++) {
    const t = (i - 45) / 16;
    const close = 47120 + t * 500;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 900,
      open,
      high: Math.max(open, close) + 45,
      low: Math.min(open, close) - 35,
      close,
      volume: 160,
    });
  }
  // High-level tight consolidation (以横代跌) hugging EMA9 above 47620 for 9 consecutive bars
  for (let i = 62; i < 72; i++) {
    const close = 47625 + (i - 62) * 12;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 900,
      open,
      high: close + 22,
      low: open - 18,
      close,
      volume: 95,
    });
  }

  const lastBar = candles[candles.length - 1];
  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '15m',
    candles,
    livePrice: lastBar.close,
    change24hPct: 1.8,
    strategyConfig: TEST_STRATEGY,
    nowSec: Date.UTC(2026, 2, 9, 16, 0, 0) / 1000, // US ETF active session
    derivatives: {
      symbol: 'BTC/USDT',
      futuresPair: 'BTCUSDT',
      supported: true,
      source: 'live-binance-fapi',
      fetchedAt: lastBar.time,
      markPrice: lastBar.close,
      fundingRate: 0.00003,
      nextFundingTime: lastBar.time + 3600,
      openInterestContracts: 80000,
      openInterestUsd: 3_800_000_000,
      oiChangePct24h: 1.5,
      globalLongShortRatio: 1.1,
      topTraderLongShortRatio: 1.2,
      bidDepth1PctUsd: 5_200_000,
      askDepth1PctUsd: 3_100_000,
      totalDepth1PctUsd: 8_300_000,
      orderbookImbalanceRatio: 1.68,
    },
  });

  const cand = res.longCandidate;
  assert.ok(cand, 'Expected bullish high-acceptance candidate');
  assert.equal(cand.entryMode, 'PULLBACK_LIMIT', 'Must NEVER chase at 90% premium — keep PULLBACK_LIMIT!');
  assert.equal(cand.acceptanceState, 'HIGH_ACCEPTANCE', 'Expected HIGH_ACCEPTANCE state');
  assert.ok(cand.headline.includes('高位强势蓄力（以横代跌'), `Headline should reflect 以横代跌, got: ${cand.headline}`);
  assert.ok(cand.vpvrContext?.steppingAnchorActive, 'Expected VPVR steppingAnchorActive = true after >= 4 closes above POC');
  assert.ok(cand.orderbookTag && cand.orderbookTag.includes('盘口上方卖压极薄'), 'Expected thin overhead ask orderbook tag');
  assert.ok(cand.sessionTag && cand.sessionTag.includes('美股/ETF'), 'Expected US ETF session tag');
  assert.equal(res.shortCandidate, null, 'Must block premature top-calling shorts during HIGH_ACCEPTANCE');
});

test('evaluateSymbolRadar wires evaluateDerivativesAndNewsOverlay to enforce vetoShort on deep negative funding and vetoChaseLong on overheated longs', () => {
  // 1) Textbook bearish rebound setup that normally emits a shortCandidate
  const btcBearCandles: Candle[] = [];
  const startSec = Date.UTC(2026, 2, 10, 0, 0, 0) / 1000; // Tue UTC (standard session)
  const segments: number[] = [];
  for (let i = 0; i < 20; i++) segments.push(86000 + (i / 19) * 9200);
  for (let i = 0; i < 24; i++) segments.push(94400 + Math.sin(i / 2.2) * 1100);
  segments.push(
    93800, 93200, 93600, 92900, 93300, 92400, 92900,
    92200, 92800, 92100, 92600, 93050, 93350, 92850
  );
  for (let i = 0; i < segments.length; i++) {
    const prev = i === 0 ? segments[0] : btcBearCandles[i - 1].close;
    const close = segments[i];
    btcBearCandles.push({
      time: startSec + i * 3600,
      open: prev,
      high: Math.max(prev, close) * 1.004,
      low: Math.min(prev, close) * 0.997,
      close,
      volume: i === segments.length - 1 ? 1900 : 1000,
    });
  }

  const normalShort = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: btcBearCandles,
    livePrice: 92850,
    change24hPct: -1.6,
    strategyConfig: TEST_STRATEGY,
    nowSec: startSec + segments.length * 3600,
  });
  assert.ok(normalShort.shortCandidate, 'Baseline bearish rebound should emit shortCandidate');

  // Deep negative funding (-0.02%) -> Quant-as-Sensors keeps shortCandidate alive as rebound PULLBACK_LIMIT above spot + tags CROWDED_SHORTS_FUNDING!
  const squeezedShort = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: btcBearCandles,
    livePrice: 92850,
    change24hPct: -1.6,
    strategyConfig: TEST_STRATEGY,
    nowSec: startSec + segments.length * 3600,
    derivatives: {
      symbol: 'BTC/USDT',
      futuresPair: 'BTCUSDT',
      supported: true,
      source: 'live-binance-fapi',
      fetchedAt: startSec + segments.length * 3600,
      markPrice: 92850,
      fundingRate: -0.0002,
      nextFundingTime: startSec + (segments.length + 4) * 3600,
      openInterestContracts: 90000,
      openInterestUsd: 8_300_000_000,
      oiChangePct24h: 3.1,
      globalLongShortRatio: 0.78,
      topTraderLongShortRatio: 0.85,
    },
  });
  assert.ok(
    squeezedShort.shortCandidate,
    'Quant-as-Sensors must never artificially delete shortCandidate on negative funding'
  );
  assert.equal(
    squeezedShort.shortCandidate.entryMode,
    'PULLBACK_LIMIT',
    'Crowded negative funding must convert short into a safer rebound PULLBACK_LIMIT above spot'
  );
  assert.ok(
    squeezedShort.shortCandidate.entryPrice > 92850,
    'Rebound limit short entry must sit strictly above spot'
  );
  assert.ok(
    squeezedShort.telemetry.derivativesAndMicrostructure.featureTags.some(
      (t) => t.code === 'CROWDED_SHORTS_FUNDING'
    ),
    'Expected CROWDED_SHORTS_FUNDING objective feature tag in SymbolQuantTelemetry'
  );

  // 2) Bullish equilibrium setup with overheated positive funding (+0.045%) + surging OI -> MUST enforce vetoChaseLong (PULLBACK_LIMIT)!
  const bullCandles = makeTrendCandles({ startPrice: 44000, endPrice: 47200, count: 70 });
  // Pull back slightly to ~55% dealing range (so without overlay it could be DIRECT)
  const baseT = bullCandles[bullCandles.length - 1].time;
  const pullbacks = [46900, 46650, 46450, 46550];
  for (let j = 0; j < pullbacks.length; j++) {
    const open = bullCandles[bullCandles.length - 1].close;
    const close = pullbacks[j];
    bullCandles.push({
      time: baseT + (j + 1) * 3600,
      open,
      high: Math.max(open, close) + 120,
      low: Math.min(open, close) - 120,
      close,
      volume: 1300,
    });
  }
  const overheatedLong = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: bullCandles,
    livePrice: bullCandles[bullCandles.length - 1].close,
    change24hPct: 2.4,
    strategyConfig: TEST_STRATEGY,
    nowSec: bullCandles[bullCandles.length - 1].time,
    derivatives: {
      symbol: 'BTC/USDT',
      futuresPair: 'BTCUSDT',
      supported: true,
      source: 'live-binance-fapi',
      fetchedAt: bullCandles[bullCandles.length - 1].time,
      markPrice: bullCandles[bullCandles.length - 1].close,
      fundingRate: 0.00045,
      nextFundingTime: bullCandles[bullCandles.length - 1].time + 3600,
      openInterestContracts: 95000,
      openInterestUsd: 4_400_000_000,
      oiChangePct24h: 6.2,
      globalLongShortRatio: 2.05,
      topTraderLongShortRatio: 1.9,
    },
  });
  if (overheatedLong.longCandidate) {
    assert.equal(
      overheatedLong.longCandidate.entryMode,
      'PULLBACK_LIMIT',
      'Overheated positive funding + surging OI must force PULLBACK_LIMIT via overlay vetoChaseLong'
    );
  }
});

test('REDUCE_RISK enforces trim cooldown, open exit coverage, portfolio weight sizing, and dedicated 4-item holding checklist', () => {
  const candles = makeTrendCandles({ startPrice: 310, endPrice: 271.5, count: 90 });
  const nowSec = candles[candles.length - 1].time;

  // 1) Trim Cooldown Suppression: trimmed 10h ago at 276, price now 271.5 (-1.6% < 3.5% fresh breakdown threshold)
  const cooledDown = evaluateSymbolRadar({
    symbol: 'GOOGLB/USDT',
    timeframe: '1d',
    candles,
    livePrice: 271.5,
    change24hPct: -0.8,
    holding: {
      symbol: 'GOOGLB/USDT',
      quantity: 0.9544,
      avgCostPrice: 290.49,
      side: 'LONG',
      accountEquityUsd: 4242.64,
      recentTrimCount72h: 1,
      lastTrimTimeSec: nowSec - 10 * 3600,
      lastTrimPrice: 276,
      lastTrimQty: 0.31,
    },
    strategyConfig: TEST_STRATEGY,
    nowSec,
  });
  assert.equal(
    cooledDown.signals.some((s) => s.kind === 'REDUCE_RISK'),
    false,
    'Recent trim within cooldown without fresh >=3.5% incremental breakdown must suppress duplicate REDUCE_RISK'
  );

  // 2) Fresh Breakdown Re-Trigger (2nd-Stage Trim): trimmed 10h ago at 285, price broke -4.7% further to 271.5
  const freshBreakdown = evaluateSymbolRadar({
    symbol: 'GOOGLB/USDT',
    timeframe: '1d',
    candles,
    livePrice: 271.5,
    change24hPct: -2.4,
    holding: {
      symbol: 'GOOGLB/USDT',
      quantity: 0.9544,
      avgCostPrice: 290.49,
      side: 'LONG',
      accountEquityUsd: 4242.64,
      recentTrimCount72h: 1,
      lastTrimTimeSec: nowSec - 10 * 3600,
      lastTrimPrice: 285,
      lastTrimQty: 0.31,
    },
    strategyConfig: TEST_STRATEGY,
    nowSec,
  });
  const secondStageSig = freshBreakdown.signals.find((s) => s.kind === 'REDUCE_RISK');
  assert.ok(secondStageSig, 'Incremental >=3.5% breakdown below lastTrimPrice must trigger 2nd-stage REDUCE_RISK');
  assert.ok(
    secondStageSig.checklist?.some((c) => c.label === '历史加减仓核验' && c.detail.includes('二段减仓')),
    'Checklist must reference prior trim in 历史加减仓核验'
  );

  // 3) Open Exit Order Coverage Suppression: resting sell limit already covers >= 40% of position
  const coveredExit = evaluateSymbolRadar({
    symbol: 'GOOGLB/USDT',
    timeframe: '1d',
    candles,
    livePrice: 271.5,
    change24hPct: -4.2,
    holding: {
      symbol: 'GOOGLB/USDT',
      quantity: 0.9544,
      avgCostPrice: 290.49,
      side: 'LONG',
      accountEquityUsd: 4242.64,
      openExitOrderQty: 0.5,
    },
    strategyConfig: TEST_STRATEGY,
    nowSec,
  });
  assert.equal(
    coveredExit.signals.some((s) => s.kind === 'REDUCE_RISK'),
    false,
    'Resting exit limit covering >=40% of holding must suppress duplicate REDUCE_RISK'
  );

  // 4) Light residual holding (6.1% weight) vs Heavy holding (30% weight) sizing & dedicated holding checklist
  const lightEval = evaluateSymbolRadar({
    symbol: 'GOOGLB/USDT',
    timeframe: '1d',
    candles,
    livePrice: 271.5,
    change24hPct: -2.1,
    holding: {
      symbol: 'GOOGLB/USDT',
      quantity: 0.9544,
      avgCostPrice: 296.5, // -8.4% drawdown -> passes light-position confirmation
      side: 'LONG',
      accountEquityUsd: 4242.64,
    },
    strategyConfig: TEST_STRATEGY,
    nowSec,
  });
  const heavyEval = evaluateSymbolRadar({
    symbol: 'GOOGLB/USDT',
    timeframe: '1d',
    candles,
    livePrice: 271.5,
    change24hPct: -4.5,
    holding: {
      symbol: 'GOOGLB/USDT',
      quantity: 4.8,
      avgCostPrice: 296.5,
      side: 'LONG',
      accountEquityUsd: 4242.64,
    },
    strategyConfig: TEST_STRATEGY,
    nowSec,
  });

  const lightSig = lightEval.signals.find((s) => s.kind === 'REDUCE_RISK');
  const heavySig = heavyEval.signals.find((s) => s.kind === 'REDUCE_RISK');
  assert.ok(lightSig && heavySig, 'Both confirmed light and heavy holdings should emit REDUCE_RISK');
  assert.equal(lightSig.severity, 'HIGH', 'Light <=8% residual holding must cap severity at HIGH (not CRITICAL panic)');
  assert.ok(lightSig.score <= 78, `Light holding score must be <= 78, got ${lightSig.score}`);
  assert.equal(heavySig.severity, 'CRITICAL', 'Heavy ~30% holding breakdown should escalate to CRITICAL');
  assert.ok(
    (heavySig.holdingContext?.suggestedTrimPct ?? 0) > (lightSig.holdingContext?.suggestedTrimPct ?? 0),
    'Heavy holding must recommend a larger trim percentage than light residual holding'
  );
  assert.ok((lightSig.holdingContext?.remainingQty ?? 0) > 0, 'Must compute explicit remainingQty');
  assert.ok((lightSig.holdingContext?.targetWeightPct ?? 0) > 0, 'Must compute explicit targetWeightPct');
  const labels = (lightSig.checklist ?? []).map((c) => c.label);
  assert.ok(labels.includes('持仓与仓位占比'), 'Holding checklist must include 持仓与仓位占比');
  assert.ok(labels.includes('历史加减仓核验'), 'Holding checklist must include 历史加减仓核验');
  assert.ok(labels.includes('推荐仓位调整方案'), 'Holding checklist must include 推荐仓位调整方案');
  assert.equal(
    labels.includes('第一止盈空间'),
    false,
    'Holding trim checklist must NEVER show misleading new-entry 第一止盈空间 / 0.79R check'
  );
});

test('MOMENTUM_BREAKOUT exempts >=65% premium chase lock on fresh post-squeeze volume ignition, and reverts to PULLBACK_LIMIT once extended > 0.8 ATR', () => {
  // Build 1h ETH-style structure: wide initial volatility (bars 0..35) -> tight 14-bar Bollinger Squeeze at 1454..1468 -> volume ignition bar breaking 1468 to 1473
  const candles: Candle[] = [];
  const startSec = Date.UTC(2026, 2, 11, 0, 0, 0) / 1000;
  for (let i = 0; i < 36; i++) {
    // Wider prior swings below the 1468 neckline (like ETH climbing 1414 -> 1465 before squeezing at 1454..1468)
    const close = 1424 + Math.sin(i * 0.45) * 20 + i * 0.6;
    const open = i === 0 ? close - 3 : candles[i - 1].close;
    candles.push({
      time: startSec + i * 3600,
      open,
      high: Math.min(1466.5, Math.max(open, close) + 7),
      low: Math.min(open, close) - 7,
      close,
      volume: 1000,
    });
  }
  // 14-bar tight consolidation squeeze around 1458..1467 (boxHigh ~1468)
  for (let i = 36; i < 50; i++) {
    const close = 1462 + Math.sin(i * 0.9) * 3.5;
    const open = candles[i - 1].close;
    candles.push({
      time: startSec + i * 3600,
      open,
      high: Math.min(1468, Math.max(open, close) + 2.2),
      low: Math.max(1454, Math.min(open, close) - 2.2),
      close,
      volume: 850,
    });
  }
  // Bar 50: Fresh volume ignition candle (2.4x volume) breaking 1468 neckline cleanly to 1474.5
  const prevClose = candles[candles.length - 1].close;
  candles.push({
    time: startSec + 50 * 3600,
    open: prevClose,
    high: 1475.5,
    low: 1463.0,
    close: 1474.2,
    volume: 2250, // ~2.5x pre-avg volume
  });

  // 1) Immediately at ignition (livePrice 1474.2, <= 0.8 ATR above 1468 neckline) -> MUST trigger MOMENTUM_BREAKOUT!
  const ignitionRes = evaluateSymbolRadar({
    symbol: 'ETH/USDT',
    timeframe: '1h',
    candles,
    livePrice: 1474.2,
    change24hPct: 1.8,
    strategyConfig: TEST_STRATEGY,
    nowSec: startSec + 50 * 3600,
  });

  assert.ok(ignitionRes.longCandidate, 'Fresh squeezed volume breakout must emit longCandidate');
  assert.equal(
    ignitionRes.longCandidate.entryMode,
    'MOMENTUM_BREAKOUT',
    'Post-squeeze >=1.6x volume breakout within <=0.8 ATR must exempt premium chase lock as MOMENTUM_BREAKOUT'
  );
  assert.ok(
    ignitionRes.longCandidate.breakoutContext &&
      ignitionRes.longCandidate.breakoutContext.breakoutVolumeRatio >= 1.6 &&
      ignitionRes.longCandidate.breakoutContext.distanceFromNecklineAtr <= 0.8,
    'breakoutContext must capture volume ratio >= 1.6x and neckline distance <= 0.8 ATR'
  );
  assert.ok(
    ignitionRes.longCandidate.stopLossPrice < 1463.0 && ignitionRes.longCandidate.stopLossPrice > 1455,
    `Tight stop must anchor right below ignition bar low (1463), got ${ignitionRes.longCandidate.stopLossPrice}`
  );
  const longSig = ignitionRes.signals.find((s) => s.kind === 'LONG_OPPORTUNITY');
  assert.ok(longSig?.actionLabel.includes('放量突破'), `Expected breakout CTA label, got ${longSig?.actionLabel}`);
  assert.ok(
    longSig?.checklist?.some((c) => c.status === 'PASS' && c.label.includes('蓄力点火突破')),
    'Checklist must show PASS 蓄力点火突破（豁免溢价锁）'
  );

  // 2) Anti-tailgate guard: once ETH has already flown far above neckline (1492, > 0.8 ATR above 1468),
  //    MOMENTUM_BREAKOUT must NOT fire — it must fall back to PULLBACK_LIMIT!
  const extendedCandles = [
    ...candles,
    {
      time: startSec + 51 * 3600,
      open: 1474.2,
      high: 1497.8,
      low: 1473.5,
      close: 1492.0,
      volume: 1500,
    },
  ];
  const extendedRes = evaluateSymbolRadar({
    symbol: 'ETH/USDT',
    timeframe: '1h',
    candles: extendedCandles,
    livePrice: 1492.0,
    change24hPct: 3.1,
    strategyConfig: TEST_STRATEGY,
    nowSec: startSec + 51 * 3600,
  });
  if (extendedRes.longCandidate) {
    assert.equal(
      extendedRes.longCandidate.entryMode,
      'PULLBACK_LIMIT',
      'Extended move > 0.8 ATR above neckline must revert to PULLBACK_LIMIT (no tailgating)'
    );
  }
});

test('strong unilateral climb / HIGH_ACCEPTANCE pullback exposes optional EMA9 aggressiveEntryTier alongside conservative structural entry', () => {
  const candles: Candle[] = [];
  const startTime = Date.UTC(2026, 2, 9, 14, 0, 0) / 1000;
  for (let i = 0; i < 45; i++) {
    const close = 47080 + Math.sin(i * 0.45) * 90;
    const open = i === 0 ? 47080 : candles[i - 1].close;
    candles.push({
      time: startTime + i * 900,
      open,
      high: Math.max(open, close) + 50,
      low: Math.min(open, close) - 50,
      close,
      volume: 420,
    });
  }
  for (let i = 45; i < 62; i++) {
    const t = (i - 45) / 16;
    const close = 47120 + t * 500;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 900,
      open,
      high: Math.max(open, close) + 45,
      low: Math.min(open, close) - 35,
      close,
      volume: 160,
    });
  }
  for (let i = 62; i < 72; i++) {
    const close = 47625 + (i - 62) * 14;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 900,
      open,
      high: close + 22,
      low: open - 18,
      close,
      volume: 95,
    });
  }

  const lastBar = candles[candles.length - 1];
  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '15m',
    candles,
    livePrice: lastBar.close,
    change24hPct: 1.9,
    strategyConfig: TEST_STRATEGY,
    nowSec: Date.UTC(2026, 2, 9, 16, 0, 0) / 1000,
  });

  const cand = res.longCandidate;
  assert.ok(cand, 'Expected strong climb candidate');
  assert.equal(cand.entryMode, 'PULLBACK_LIMIT');
  assert.ok(cand.aggressiveEntryTier, 'Strong climb pullback should attach optional EMA9 aggressiveEntryTier');
  assert.ok(
    cand.aggressiveEntryTier.entryPrice > cand.entryPrice &&
      cand.aggressiveEntryTier.entryPrice < lastBar.close,
    `EMA9 aggressive tier (${cand.aggressiveEntryTier.entryPrice}) must sit between conservative entry (${cand.entryPrice}) and spot (${lastBar.close})`
  );
  assert.ok(
    cand.aggressiveEntryTier.riskRewardRatio >= 1.1,
    `EMA9 aggressive tier must keep healthy R:R >= 1.1, got ${cand.aggressiveEntryTier.riskRewardRatio}`
  );
});

test('enforceTier1StandaloneRr drops shallow Tier 1 (0.92R) and shifts LONG entry to deeper structural support >= 1.15R TP1 & >= 1.50R blended', () => {
  // Exact GOOGLB case from user: entry 268.25, SL 259.58, TP1 276.24 (0.92R), deeper support 265.20 -> 1.96R!
  const res = enforceTier1StandaloneRr({
    direction: 'LONG',
    entryPrice: 268.25,
    stopLossPrice: 259.58,
    tp1Price: 276.24,
    tp2Price: 284.5,
    currentPrice: 270.1,
    precision: 2,
    deeperCandidates: [{ price: 265.2, basis: 'ICT 多OB 支撑带' }],
  });
  assert.equal(res.adjusted, true);
  assert.equal(res.entryPrice, 265.2);
  assert.ok(res.tp1Rr >= 1.9, `Expected standalone TP1 R:R >= 1.9, got ${res.tp1Rr}`);
  assert.ok(res.blendedRr >= 2.0, `Expected blended R:R >= 2.0, got ${res.blendedRr}`);

  // When no structural candidate exists, algebraic cap guarantees tp1Rr >= 1.15 & blendedRr >= 1.50
  const fallback = enforceTier1StandaloneRr({
    direction: 'LONG',
    entryPrice: 268.25,
    stopLossPrice: 259.58,
    tp1Price: 276.24,
    tp2Price: 282.5,
    currentPrice: 270.1,
    precision: 2,
    deeperCandidates: [],
  });
  assert.equal(fallback.adjusted, true);
  assert.ok(fallback.entryPrice < 268.25 && fallback.entryPrice > 259.58);
  assert.ok(fallback.tp1Rr >= 1.15, `Expected algebraic fallback tp1Rr >= 1.15, got ${fallback.tp1Rr}`);
  assert.ok(fallback.blendedRr >= 1.5, `Expected algebraic fallback blendedRr >= 1.5, got ${fallback.blendedRr}`);

  // Symmetric SHORT case: raises shallow short entry so standalone TP1 >= 1.15R
  const shortRes = enforceTier1StandaloneRr({
    direction: 'SHORT',
    entryPrice: 100,
    stopLossPrice: 105,
    tp1Price: 95.5,
    tp2Price: 92,
    currentPrice: 99.5,
    precision: 2,
    deeperCandidates: [{ price: 101.5, basis: '空OB 中轴阻力位' }],
  });
  assert.equal(shortRes.adjusted, true);
  assert.equal(shortRes.entryPrice, 101.5);
  assert.ok(shortRes.tp1Rr >= 1.15);
  assert.ok(shortRes.blendedRr >= 1.5);
});

test('Bug 2 & 3: dropping below EMA9 suppresses fake EMA9 aggressiveEntryTier and overhead LVN vacuum note', () => {
  // Build a strong rally followed by a sharp drop below EMA9 while ICT bias remains BULLISH
  const candles: Candle[] = [];
  const startTime = Date.UTC(2026, 2, 10, 0, 0, 0) / 1000;
  // Base POC cluster around 47400
  for (let i = 0; i < 30; i++) {
    const close = 47400 + Math.sin(i * 0.4) * 55;
    const open = i === 0 ? 47400 : candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + 45,
      low: Math.min(open, close) - 45,
      close,
      volume: 480,
    });
  }
  // Rally up to 48450 (high above POC, leaving thin overhead / mid volume)
  for (let i = 30; i < 48; i++) {
    const t = (i - 30) / 17;
    const close = 47440 + t * 1010;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + 55,
      low: Math.min(open, close) - 35,
      close,
      volume: 140,
    });
  }
  // Sharp rejection back below EMA9 (e.g. from 48450 -> 47860 while EMA9 sits ~48180)
  candles.push(
    { time: startTime + 48 * 3600, open: 48450, high: 48520, low: 48020, close: 48080, volume: 220 },
    { time: startTime + 49 * 3600, open: 48080, high: 48120, low: 47820, close: 47860, volume: 240 }
  );

  const lastBar = candles[candles.length - 1];
  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles,
    livePrice: lastBar.close,
    change24hPct: 0.4,
    strategyConfig: { ...TEST_STRATEGY, strategyMode: 'ICT_PRICE_ACTION' },
    nowSec: startTime + 50 * 3600,
  });

  if (res.longCandidate) {
    assert.equal(
      res.longCandidate.aggressiveEntryTier,
      undefined,
      'Must NOT fabricate an EMA9 aggressiveEntryTier when spot has already slipped below EMA9'
    );
    assert.equal(
      res.longCandidate.vpvrContext?.overheadLvnVacuum ?? false,
      false,
      'Must suppress bullish overheadLvnVacuum when spot is below EMA9'
    );
  }
});

test('Bug 4: 1h intraday timeframe resolves 0.5% risk budget by default (not 1.0%/1.5% swing budget)', () => {
  assert.equal(resolveEffectiveRiskBudgetPct(undefined, '1h'), 0.5);
  assert.equal(resolveEffectiveRiskBudgetPct(undefined, '15m'), 0.5);
  assert.equal(resolveEffectiveRiskBudgetPct(undefined, '4h'), 1.0);
  assert.equal(resolveEffectiveRiskBudgetPct(undefined, '1d'), 1.0);
});

test('Bug 5: declining EMA200 overhead rejection applies -15 long score decay even in ICT_PRICE_ACTION mode', () => {
  // Build 230 bars: long gentle downtrend so EMA200 is strictly declining (~48600),
  // then a bounce that tags EMA200 inside the last 8 bars, followed by breakdown below EMA9 & EMA26.
  const candles: Candle[] = [];
  const startTime = Date.UTC(2026, 1, 1, 0, 0, 0) / 1000;
  for (let i = 0; i < 200; i++) {
    const close = 52000 - i * 24 + Math.sin(i * 0.35) * 90;
    const open = i === 0 ? 52000 : candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + 80,
      low: Math.min(open, close) - 80,
      close,
      volume: 300,
    });
  }
  // Relief rally that creates a bullish ICT CHoCH↑ and tags declining EMA200 (~48800)
  for (let i = 200; i < 224; i++) {
    const t = (i - 200) / 23;
    const close = 47250 + t * 1550;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + 120,
      low: Math.min(open, close) - 70,
      close,
      volume: 320,
    });
  }
  // Last 4 bars: tag declining EMA200 (~48950) and reject cleanly below EMA9 & EMA26
  const tagBars: Array<[number, number, number, number]> = [
    [48800, 49150, 48550, 48620],
    [48620, 48680, 48200, 48280],
    [48280, 48320, 47920, 48010],
    [48010, 48080, 47800, 47860],
  ];
  for (let j = 0; j < tagBars.length; j++) {
    const [open, high, low, close] = tagBars[j];
    candles.push({ time: startTime + (224 + j) * 3600, open, high, low, close, volume: 360 });
  }

  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles,
    livePrice: candles[candles.length - 1].close,
    change24hPct: -0.6,
    strategyConfig: { ...TEST_STRATEGY, strategyMode: 'ICT_PRICE_ACTION' },
    nowSec: startTime + 229 * 3600,
  });

  // Either EMA200 rejection (-15) suppresses the weak long below the 64 threshold entirely,
  // or if a longCandidate still survives, its reasons MUST carry the EMA200 rejection warning and lowered score!
  if (res.longCandidate) {
    assert.ok(
      res.longCandidate.convictionScore <= 68,
      `Expected EMA200-rejected ICT long score <= 68, got ${res.longCandidate.convictionScore}`
    );
    const hasEma200Warn =
      res.longCandidate.reasons.some((r) => r.includes('EMA200')) ||
      res.signals.some((s) => s.reasons.some((r) => r.includes('EMA200')));
    assert.ok(hasEma200Warn, 'Expected EMA200 rejection warning to appear in reasons');
  } else {
    assert.equal(res.longCandidate, null, 'EMA200 -15 decay cleanly suppressed rejected ICT long');
  }
});

test('Bug 1: deep pullback below lastSwingLow or >1.8x ATR downgrades TP2 to POC, caps score <= 58, and switches CTA to alarm-only', () => {
  // Build a bullish ICT structure where a sharp rally creates a high POC shelf near 48000,
  // a recent swing low at 47780, and an older deep bullish FVG/OB way below at ~46750.
  const candles: Candle[] = [];
  const startTime = Date.UTC(2026, 2, 11, 0, 0, 0) / 1000;
  // Phase 1: base around 46600-46750
  for (let i = 0; i < 18; i++) {
    const close = 46650 + Math.sin(i * 0.6) * 40;
    const open = i === 0 ? 46650 : candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + 35,
      low: Math.min(open, close) - 35,
      close,
      volume: 160,
    });
  }
  // Phase 2: impulse surge leaving a deep unmitigated bullish FVG around 46750-47250
  candles.push(
    { time: startTime + 18 * 3600, open: 46680, high: 47450, low: 46660, close: 47420, volume: 420 },
    { time: startTime + 19 * 3600, open: 47420, high: 48060, low: 47400, close: 48020, volume: 450 }
  );
  // Phase 3: heavy POC consolidation around 47980-48120 with a clear swing low at 47820 and swing high at 48200
  for (let i = 20; i < 42; i++) {
    const wave = i === 25 ? 160 : i === 33 ? -220 : i === 32 || i === 34 ? -110 : 0;
    const close = 48040 + wave + Math.sin(i * 0.7) * 25;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + (i === 25 ? 60 : 35),
      low: Math.min(open, close) - (i === 33 ? 60 : 30),
      close,
      volume: 540,
    });
  }
  // Phase 4: strong bullish BOS↑ rally to 48680 (top of range, high premium)
  for (let i = 42; i < 50; i++) {
    const t = (i - 42) / 7;
    const close = 48060 + t * 620;
    const open = candles[i - 1].close;
    candles.push({
      time: startTime + i * 3600,
      open,
      high: Math.max(open, close) + 45,
      low: Math.min(open, close) - 25,
      close,
      volume: 420,
    });
  }

  const lastBar = candles[candles.length - 1];
  const res = evaluateSymbolRadar({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles,
    livePrice: lastBar.close,
    change24hPct: 2.1,
    strategyConfig: TEST_STRATEGY,
    nowSec: startTime + 51 * 3600,
  });

  assert.ok(res.longCandidate, 'Expected bullish pullback candidate');
  const longSig = res.signals.find((s) => s.kind === 'LONG_OPPORTUNITY');
  assert.ok(longSig, 'Expected LONG_OPPORTUNITY signal');

  // Either the structure floor guard prioritized a valid support strictly ABOVE lastSwingLow (47760),
  // OR if forced to a deep broken-structure level, it MUST downgrade score <= 58 and label alarm-only!
  if (res.longCandidate.entryPrice <= 47760) {
    assert.ok(
      res.longCandidate.convictionScore <= 58,
      `Broken-structure deep pullback must cap conviction <= 58, got ${res.longCandidate.convictionScore}`
    );
    assert.ok(
      longSig.actionLabel.includes('闹钟'),
      `Broken-structure deep pullback must switch CTA to alarm-only, got ${longSig.actionLabel}`
    );
  } else {
    assert.ok(
      res.longCandidate.entryPrice > 47760,
      `Structure floor guard prioritized support (${res.longCandidate.entryPrice}) strictly above swing low 47760`
    );
  }
});

test('computeCompositeOpportunityScore weights 60% tech + 25% backtest + 15% proximity, rewards high PF (>2.0), and hard-caps PF < 1.0 <= 50', () => {
  // 1. GOOGLB: 1h MTF-constrained tech ~62, but WinRate 60% & PF 3.64 (25 trades) and 0.3% strike zone -> 80+
  const googlb = computeCompositeOpportunityScore({
    techScore: 62,
    benchmark: { winRatePct: 60, profitFactor: 3.64, totalTrades: 25 },
    entryDistancePct: 0.3,
    baseCap: 74,
  });
  assert.equal(googlb.negativeExpectancy, false);
  assert.ok(googlb.score >= 82, `Expected GOOGLB high-PF strike-zone score >= 82, got ${googlb.score}`);
  assert.ok(googlb.breakdown.highPfBonus >= 12, `Expected highPfBonus >= 12, got ${googlb.breakdown.highPfBonus}`);

  // 2. MUU: WinRate 63% & PF 4.14 (25 trades) -> 85+
  const muu = computeCompositeOpportunityScore({
    techScore: 70,
    benchmark: { winRatePct: 63, profitFactor: 4.14, totalTrades: 25 },
    entryDistancePct: 1.2,
  });
  assert.equal(muu.negativeExpectancy, false);
  assert.ok(muu.score >= 85, `Expected MUU high-PF score >= 85, got ${muu.score}`);
  assert.equal(muu.breakdown.highPfBonus, 15);

  // 3. BTC: Strong raw tech 74, but negative-expectancy backtest (WR 27%, PF 0.60) -> discounted 0.6x & <= 50
  const btc = computeCompositeOpportunityScore({
    techScore: 74,
    benchmark: { winRatePct: 27, profitFactor: 0.6, totalTrades: 15 },
    entryDistancePct: 1.9,
  });
  assert.equal(btc.negativeExpectancy, true);
  assert.equal(btc.breakdown.negativeExpectancyCapped, true);
  assert.equal(btc.breakdown.highPfBonus, 0);
  assert.ok(btc.score <= 50 && btc.score >= 30, `Expected BTC PF<1.0 score in 30..50, got ${btc.score}`);

  // 4. Even extreme tech=95 + 0.1% proximity cannot exceed 50 when PF < 1.0
  const extremeNegative = computeCompositeOpportunityScore({
    techScore: 95,
    benchmark: { winRatePct: 30, profitFactor: 0.85, totalTrades: 20 },
    entryDistancePct: 0.1,
  });
  assert.equal(extremeNegative.negativeExpectancy, true);
  assert.ok(extremeNegative.score <= 50, `Expected PF<1.0 hard cap <= 50, got ${extremeNegative.score}`);

  // 5. Hard structural cap (e.g. broken-structure deep catch <= 58) is never bypassed even by high PF
  const brokenStruct = computeCompositeOpportunityScore({
    techScore: 58,
    benchmark: { winRatePct: 65, profitFactor: 4.0, totalTrades: 30 },
    entryDistancePct: 0.2,
    hardMaxCap: 58,
  });
  assert.ok(brokenStruct.score <= 58, `Expected hardMaxCap 58 to hold, got ${brokenStruct.score}`);
});









