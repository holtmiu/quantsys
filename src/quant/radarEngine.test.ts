import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAddPositionPlan,
  buildPortfolioRadarScan,
  computeBlendedAvgCost,
  DEFAULT_RADAR_THRESHOLDS,
  evaluateSymbolRadar,
  isTradableRadarSymbol,
  normalizeBalanceAssetToRadarSymbol,
} from './radarEngine.ts';
import type { Candle, MaStrategyConfig } from './types.ts';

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

