import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChartAiContextPrompt,
  explainChartWithAi,
  resolveChartAiModelPlan,
} from './chartAi.ts';
import { generateDeterministicCandles } from '../quant/marketGenerator.ts';

test('buildChartAiContextPrompt includes MA metrics, ICT structures, and inspected candle', () => {
  const candles = generateDeterministicCandles('NVDA.US', '1h', 80, 1730000000);
  const inspectedTime = candles[candles.length - 5].time;

  const prompt = buildChartAiContextPrompt({
    mode: 'breakdown',
    symbol: 'NVDA.US',
    symbolName: '英伟达',
    timeframe: '1h',
    precision: 2,
    currency: 'USD',
    candles,
    strategy: {
      mode: 'MA_ICT_CONFLUENCE',
      maType: 'EMA',
      fastPeriod: 9,
      slowPeriod: 26,
      ictSwingLookback: 3,
    },
    inspectedCandleTime: inspectedTime,
    recentSentimentHeadline: 'NVIDIA announces next-gen AI rack shipments',
  });

  assert.ok(prompt.includes('NVDA.US (英伟达)'), 'Should include symbol and name');
  assert.ok(prompt.includes('EMA(9)='), 'Should include fast EMA readout');
  assert.ok(prompt.includes('ICT 价格行为结构快照'), 'Should include ICT snapshot section');
  assert.ok(prompt.includes('Dealing Range'), 'Should include Premium/Discount dealing range');
  assert.ok(prompt.includes('用户特别点选的K线'), 'Should include inspected candle context');
  assert.ok(prompt.includes('NVIDIA announces next-gen AI rack shipments'));
});

test('buildChartAiContextPrompt includes brush-selected region and active technical indicators', () => {
  const candles = generateDeterministicCandles('BTC/USDT', '1h', 100, 1730000000);
  const prompt = buildChartAiContextPrompt({
    mode: 'qa',
    symbol: 'BTC/USDT',
    symbolName: '比特币',
    timeframe: '1h',
    precision: 2,
    currency: 'USDT',
    candles,
    strategy: {
      mode: 'MA_ICT_CONFLUENCE',
      maType: 'EMA',
      fastPeriod: 9,
      slowPeriod: 26,
      ictSwingLookback: 3,
    },
    activeIndicators: ['strategy_ma', 'bollinger', 'vwap', 'macd_12_26_9', 'ema_50'],
    selectedRegion: {
      startTime: candles[60].time,
      endTime: candles[78].time,
    },
    question: '请帮我复盘画笔框选的这一段行情结构',
  });

  assert.ok(prompt.includes('用户画笔框选重点区间'), 'Should include brush-selected region block');
  assert.ok(prompt.includes('共 19 根K线'), 'Should include exact bar count in region');
  assert.ok(prompt.includes('BOLL(20,2) 上轨='), 'Should include Bollinger band readout');
  assert.ok(prompt.includes('VWAP='), 'Should include VWAP readout');
  assert.ok(prompt.includes('MACD DIF='), 'Should include MACD readout');
  assert.ok(prompt.includes('EMA(50)='), 'Should include EMA 50 readout');
});

test('resolveChartAiModelPlan maps all 3 presets to approved Gemini models and thinking configs', () => {
  const lite = resolveChartAiModelPlan('gemini-3.5-flash-lite');
  assert.equal(lite[0].model, 'gemini-3.5-flash-lite');
  assert.equal(lite[0].thinkingLevel, undefined);

  const fast = resolveChartAiModelPlan('gemini-4-hydrogen-fast');
  assert.equal(fast[0].model, 'gemini-4-hydrogen');
  assert.equal(fast[0].thinkingLevel, 'LOW');

  const deep = resolveChartAiModelPlan('gemini-4-hydrogen-deep');
  assert.equal(deep[0].model, 'gemini-4-hydrogen');
  assert.equal(deep[0].thinkingLevel, 'HIGH');
});

test('explainChartWithAi validates inputs and returns explicit error when GEMINI_API_KEY is missing', async () => {
  const shortCandles = generateDeterministicCandles('BTC/USDT', '1h', 5, 1730000000);
  const tooShort = await explainChartWithAi(
    {
      mode: 'breakdown',
      symbol: 'BTC/USDT',
      timeframe: '1h',
      precision: 2,
      candles: shortCandles,
      strategy: {
        mode: 'MA_ICT_CONFLUENCE',
        maType: 'EMA',
        fastPeriod: 9,
        slowPeriod: 26,
      },
    },
    {}
  );
  assert.equal(tooShort.ok, false);
  assert.equal(tooShort.statusCode, 400);

  const validCandles = generateDeterministicCandles('BTC/USDT', '1h', 60, 1730000000);
  const missingKey = await explainChartWithAi(
    {
      mode: 'breakdown',
      symbol: 'BTC/USDT',
      timeframe: '1h',
      precision: 2,
      candles: validCandles,
      strategy: {
        mode: 'MA_ICT_CONFLUENCE',
        maType: 'EMA',
        fastPeriod: 9,
        slowPeriod: 26,
      },
    },
    {}
  );
  assert.equal(missingKey.ok, false);
  assert.equal(missingKey.statusCode, 503);
  assert.ok((missingKey.error ?? '').includes('GEMINI_API_KEY'));
});
