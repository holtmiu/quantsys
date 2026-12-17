import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateKeltnerChannels, calculateZScore } from './indicators.ts';
import { generateDeterministicCandles } from './marketGenerator.ts';
import { buildSymbolQuantTelemetry } from './quantTelemetry.ts';
import type { Candle } from './types.ts';

test('calculateZScore and calculateKeltnerChannels accurately flag ±2σ statistical extremes and channel breakouts', () => {
  const baseCloses = Array.from({ length: 24 }, (_, idx) => 100 + Math.sin(idx) * 0.6);
  baseCloses.push(108.5); // Sharp upside +2σ spike
  const zScores = calculateZScore(baseCloses, 20);
  const lastZ = zScores[zScores.length - 1];
  assert.ok(lastZ !== null && lastZ > 2.0, `Expected upside Z-Score > +2.0, got ${lastZ}`);

  const dropCloses = Array.from({ length: 24 }, (_, idx) => 100 + Math.cos(idx) * 0.6);
  dropCloses.push(91.5); // Sharp downside -2σ flush
  const dropZScores = calculateZScore(dropCloses, 20);
  const lastDropZ = dropZScores[dropZScores.length - 1];
  assert.ok(lastDropZ !== null && lastDropZ < -2.0, `Expected downside Z-Score < -2.0, got ${lastDropZ}`);

  const candles: Candle[] = baseCloses.map((close, i) => ({
    time: 1_700_000_000 + i * 900,
    open: close - 0.3,
    high: close + 0.8,
    low: close - 0.8,
    close,
    volume: 1000,
  }));
  const keltner = calculateKeltnerChannels(candles, 20, 14, 1.5);
  const lastIdx = candles.length - 1;
  assert.ok(keltner.upper[lastIdx] !== null && keltner.lower[lastIdx] !== null);
  assert.ok(
    candles[lastIdx].close > keltner.upper[lastIdx]!,
    'Expected +2σ spike candle to break above Keltner upper band'
  );
});

test('buildSymbolQuantTelemetry outputs symmetric resistances/supports and bidirectional strategy win-rates (allowShort: true)', () => {
  const antCandles = generateDeterministicCandles('ANT/USDT:PERP', '15m', 320);
  const telemetry = buildSymbolQuantTelemetry({
    symbol: 'ANT/USDT:PERP',
    timeframe: '15m',
    candles: antCandles,
    derivatives: {
      symbol: 'ANT/USDT:PERP',
      futuresPair: 'ANTUSDT',
      supported: true,
      source: 'live-binance-fapi',
      fetchedAt: antCandles[antCandles.length - 1].time,
      markPrice: antCandles[antCandles.length - 1].close,
      fundingRate: -0.00025,
      nextFundingTime: null,
      openInterestContracts: 45000,
      openInterestUsd: 5_700_000,
      oiChangePct24h: 17.5,
      globalLongShortRatio: 0.72,
      topTraderLongShortRatio: 0.81,
      bidDepth1PctUsd: 420_000,
      askDepth1PctUsd: 210_000,
      totalDepth1PctUsd: 630_000,
      orderbookImbalanceRatio: 2.0,
    },
    saCompositeScore: 22,
  });

  assert.equal(telemetry.symbol, 'ANT/USDT:PERP');
  assert.ok(
    telemetry.structureAndVpvr.nearestResistances.every((r) => r.price > telemetry.currentPrice && r.distancePct > 0),
    'All overhead resistances must sit strictly above currentPrice with positive distancePct'
  );
  assert.ok(
    telemetry.structureAndVpvr.nearestSupports.every((s) => s.price < telemetry.currentPrice && s.distancePct < 0),
    'All downside supports must sit strictly below currentPrice with negative distancePct'
  );
  assert.equal(telemetry.strategyReferences.length, 8, 'Expected all 8 strategy plugins in bidirectional reference matrix');
  const totalShortTradesAcrossPlugins = telemetry.strategyReferences.reduce(
    (sum, r) => sum + r.shortTrades,
    0
  );
  assert.ok(
    totalShortTradesAcrossPlugins > 0,
    'Bidirectional strategy reference matrix must enable allowShort: true and record short-side backtest trades'
  );

  // Verify sensorOnly derivatives featureTags expose crowded shorts & thin ask book objectively without directional veto
  const tagCodes = telemetry.derivativesAndMicrostructure.featureTags.map((t) => t.code);
  assert.ok(tagCodes.includes('CROWDED_SHORTS_FUNDING'), `Expected CROWDED_SHORTS_FUNDING tag, got ${tagCodes.join(',')}`);
  assert.ok(tagCodes.includes('THIN_ASK_BOOK'), `Expected THIN_ASK_BOOK tag, got ${tagCodes.join(',')}`);
});
