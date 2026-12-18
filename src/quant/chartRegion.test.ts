import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateBollingerBands,
  calculateMACD,
  calculateVWAP,
} from './indicators.ts';
import {
  CHART_AI_MODEL_OPTIONS,
  CHART_INDICATOR_CATALOG,
  evaluateStrategyStudyAlert,
  summarizeSelectedChartRegion,
} from './chartRegion.ts';
import { analyzeIctPriceAction } from './ict.ts';
import { generateDeterministicCandles } from './marketGenerator.ts';

test('calculateBollingerBands returns aligned upper > middle > lower bands after warmup', () => {
  const candles = generateDeterministicCandles('BTC/USDT', '1h', 60, 1730000000);
  const closes = candles.map((c) => c.close);
  const boll = calculateBollingerBands(closes, 20, 2);

  assert.equal(boll.upper.length, closes.length);
  assert.equal(boll.middle.length, closes.length);
  assert.equal(boll.lower.length, closes.length);
  assert.equal(boll.middle[18], null);
  assert.notEqual(boll.middle[19], null);

  for (let i = 19; i < closes.length; i++) {
    assert.ok(boll.upper[i]! >= boll.middle[i]!);
    assert.ok(boll.middle[i]! >= boll.lower[i]!);
  }
});

test('calculateVWAP computes volume-weighted typical price across candles', () => {
  const candles = generateDeterministicCandles('NVDA.US', '1h', 40, 1730000000);
  const vwap = calculateVWAP(candles);

  assert.equal(vwap.length, candles.length);
  const firstTypical = (candles[0].high + candles[0].low + candles[0].close) / 3;
  assert.ok(Math.abs((vwap[0] ?? 0) - firstTypical) < 1e-6);
  for (const val of vwap) {
    assert.ok(val !== null && Number.isFinite(val) && val > 0);
  }
});

test('calculateMACD produces DIF, DEA, and exact histogram difference', () => {
  const candles = generateDeterministicCandles('ETH/USDT', '1h', 80, 1730000000);
  const closes = candles.map((c) => c.close);
  const macd = calculateMACD(closes, 12, 26, 9);

  assert.equal(macd.macd.length, closes.length);
  assert.equal(macd.signal.length, closes.length);
  assert.equal(macd.histogram.length, closes.length);

  const lastIdx = closes.length - 1;
  assert.notEqual(macd.macd[lastIdx], null);
  assert.notEqual(macd.signal[lastIdx], null);
  assert.notEqual(macd.histogram[lastIdx], null);
  assert.ok(
    Math.abs(macd.histogram[lastIdx]! - (macd.macd[lastIdx]! - macd.signal[lastIdx]!)) < 1e-9
  );
});

test('summarizeSelectedChartRegion normalizes reversed range and computes OHLC + ICT summary', () => {
  const candles = generateDeterministicCandles('BTC/USDT', '1h', 90, 1730000000);
  const ict = analyzeIctPriceAction(candles, { swingLookback: 3 });

  const startBar = candles[35];
  const endBar = candles[55];
  // Pass endTime first to confirm reverse drag normalization
  const region = summarizeSelectedChartRegion(candles, endBar.time, startBar.time, ict);

  assert.ok(region !== null);
  assert.equal(region.startIndex, 35);
  assert.equal(region.endIndex, 55);
  assert.equal(region.barCount, 21);
  assert.equal(region.startTime, startBar.time);
  assert.equal(region.endTime, endBar.time);
  assert.ok(region.highPrice >= region.lowPrice);
  assert.ok(region.rangePct >= 0);
  assert.ok(Array.isArray(region.structureNotes));
});

test('evaluateStrategyStudyAlert generates advisory study-only alert with valid R:R and checklist', () => {
  const candles = generateDeterministicCandles('NVDA.US', '1h', 120, 1730000000);
  const alert = evaluateStrategyStudyAlert({
    symbol: 'NVDA.US',
    timeframe: '1h',
    candles,
    config: {
      strategyMode: 'MA_ICT_CONFLUENCE',
      maType: 'EMA',
      fastPeriod: 9,
      slowPeriod: 26,
      positionSizePct: 20,
      stopLossPct: 2.5,
      takeProfitPct: 6,
      atrFilterEnabled: false,
      atrPeriod: 14,
      commissionBps: 5,
      slippageBps: 3,
      initialCapital: 100000,
      allowShort: false,
      ictSwingLookback: 3,
    },
    stopLossPct: 2.5,
    takeProfitPct: 6,
  });

  assert.equal(alert.symbol, 'NVDA.US');
  assert.equal(alert.timeframe, '1h');
  assert.ok(['LONG_BIAS', 'SHORT_BIAS', 'WAIT'].includes(alert.direction));
  assert.ok(alert.confluenceScore >= 30 && alert.confluenceScore <= 95);
  assert.ok(alert.reasons.length >= 2);
  assert.ok(alert.studySetup.referenceEntry > 0);
  if (alert.direction === 'WAIT') {
    assert.equal(alert.studySetup.invalidationStop, 0);
    assert.equal(alert.studySetup.targetLevel, 0);
    assert.equal(alert.studySetup.riskRewardRatio, 0);
  } else {
    assert.ok(alert.studySetup.invalidationStop > 0);
    assert.ok(alert.studySetup.targetLevel > 0);
    assert.ok(alert.studySetup.riskRewardRatio > 0);
  }
  assert.ok(alert.lessonTip.includes('学习要点'));
  assert.ok(CHART_INDICATOR_CATALOG.length >= 10);
  assert.equal(CHART_AI_MODEL_OPTIONS.length, 3);
});

test('evaluateStrategyStudyAlert preserves valid stop, target, and R:R for explicit directional radar setup', () => {
  const candles = generateDeterministicCandles('NVDA.US', '1h', 80, 1730000000);
  const lastPrice = candles[candles.length - 1].close;
  const alert = evaluateStrategyStudyAlert({
    symbol: 'NVDA.US',
    timeframe: '1h',
    candles,
    config: {
      strategyMode: 'MA_ICT_CONFLUENCE',
      maType: 'EMA',
      fastPeriod: 9,
      slowPeriod: 26,
      positionSizePct: 20,
      stopLossPct: 2.5,
      takeProfitPct: 6,
      atrFilterEnabled: false,
      atrPeriod: 14,
      commissionBps: 5,
      slippageBps: 3,
      initialCapital: 100000,
      allowShort: false,
      ictSwingLookback: 3,
    },
    stopLossPct: 2.5,
    takeProfitPct: 6,
    radarSignal: {
      id: 'SIG-TEST-DIR',
      symbol: 'NVDA.US',
      symbolName: '英伟达 NVIDIA',
      timeframe: '1h',
      kind: 'LONG_OPPORTUNITY',
      actionability: 'ACTIONABLE',
      severity: 'HIGH',
      score: 78,
      timestamp: 1730100000,
      currentPrice: lastPrice,
      precision: 2,
      currency: 'USD',
      change24hPct: 2.1,
      recentMovePct: 1.4,
      volumeSpikeRatio: 1.3,
      rsi14: 58,
      headline: '测试顺势回踩确认做多信号',
      summary: '站稳均线与多头 OB 支撑有效',
      reasons: ['EMA 多头排列', '回踩多头 OB 支撑有效'],
      actionLabel: '回踩低吸',
      tradeSetup: {
        direction: 'BUY',
        entryMode: 'PULLBACK_LIMIT',
        entryPrice: lastPrice,
        stopLossPrice: Number((lastPrice * 0.97).toFixed(2)),
        targetPrice: Number((lastPrice * 1.075).toFixed(2)),
        tp1Price: Number((lastPrice * 1.045).toFixed(2)),
        riskRewardRatio: 2.5,
      },
    },
  });

  assert.equal(alert.direction, 'LONG_BIAS');
  assert.ok(alert.studySetup.referenceEntry > 0);
  assert.ok(alert.studySetup.invalidationStop > 0);
  assert.ok(alert.studySetup.targetLevel > 0);
  assert.equal(alert.studySetup.riskRewardRatio, 2.5);
});

test('evaluateStrategyStudyAlert never emits SHORT_BIAS during an active bullish MA uptrend', () => {
  const startSec = 1760000000;
  const candles = Array.from({ length: 80 }, (_, i) => {
    const close = 70000 + i * 240 + Math.sin(i / 4) * 180;
    const open = i === 0 ? close * 0.998 : 70000 + (i - 1) * 240;
    return {
      time: startSec + i * 3600,
      open,
      high: Math.max(open, close) * (i === 78 ? 1.03 : 1.006),
      low: Math.min(open, close) * 0.995,
      close: i === 79 ? close * 0.994 : close,
      volume: 1200 + (i % 4) * 150,
    };
  });

  const alert = evaluateStrategyStudyAlert({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles,
    config: {
      strategyMode: 'MA_ICT_CONFLUENCE',
      maType: 'EMA',
      fastPeriod: 9,
      slowPeriod: 26,
      positionSizePct: 20,
      stopLossPct: 2.5,
      takeProfitPct: 6,
      atrFilterEnabled: false,
      atrPeriod: 14,
      commissionBps: 5,
      slippageBps: 3,
      initialCapital: 100000,
      allowShort: false,
      ictSwingLookback: 3,
    },
    stopLossPct: 2.5,
    takeProfitPct: 6,
  });

  assert.notEqual(
    alert.direction,
    'SHORT_BIAS',
    'Active bullish MA uptrend must never output SHORT_BIAS study alert'
  );
});
