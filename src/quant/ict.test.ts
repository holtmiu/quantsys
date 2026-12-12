import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeIctPriceAction } from './ict.ts';
import { DEFAULT_MA_STRATEGY, runMaTrendBacktest } from './backtest.ts';
import { generateDeterministicCandles } from './marketGenerator.ts';
import type { Candle } from './types.ts';

function makeCandles(
  specs: Array<{ o: number; h: number; l: number; c: number; v?: number }>,
  startTime = 1730000000
): Candle[] {
  return specs.map((s, idx) => ({
    time: startTime + idx * 3600,
    open: s.o,
    high: s.h,
    low: s.l,
    close: s.c,
    volume: s.v ?? 1000,
  }));
}

test('analyzeIctPriceAction detects Bullish & Bearish FVG and tracks mitigation', () => {
  // Bar 0..3 stable, Bar 4..6 creates Bullish FVG (bar6.low 106 > bar4.high 102), Bar 7 mitigates it (low 101)
  const candles = makeCandles([
    { o: 100, h: 101, l: 99, c: 100 },
    { o: 100, h: 101, l: 99, c: 100 },
    { o: 100, h: 101, l: 99, c: 100 },
    { o: 100, h: 101, l: 99, c: 100 },
    { o: 100, h: 102, l: 99.5, c: 101 }, // i=4 (cPrev2)
    { o: 101, h: 108, l: 101, c: 107.5 }, // i=5 (displacement bullish)
    { o: 107, h: 110, l: 106, c: 109 }, // i=6 (low 106 > bar4.high 102 => Bullish FVG [102..106])
    { o: 109, h: 111, l: 107, c: 110 }, // i=7 (still unmitigated)
    { o: 110, h: 111, l: 108, c: 109 }, // i=8
    { o: 109, h: 109.5, l: 101, c: 103 }, // i=9 (mitigates FVG bottom 102)
  ]);

  const res = analyzeIctPriceAction(candles, { swingLookback: 2, minFvgPct: 0.1 });
  const bullFvg = res.fvgs.find((f) => f.direction === 'BULLISH');
  assert.ok(bullFvg, 'Expected Bullish FVG to be detected');
  assert.equal(bullFvg.bottom, 102);
  assert.equal(bullFvg.top, 106);
  assert.equal(bullFvg.mitigated, true);
  assert.equal(bullFvg.mitigatedIndex, 9);
});

test('analyzeIctPriceAction detects Swing Pivots, BOS/CHoCH, Order Blocks, and SSL Liquidity Sweep', () => {
  const candles = makeCandles([
    { o: 105, h: 106, l: 104, c: 105 }, // 0
    { o: 105, h: 107, l: 104, c: 106 }, // 1
    { o: 106, h: 112, l: 105, c: 111 }, // 2 -> Swing High (112) confirmed at idx 4
    { o: 111, h: 111, l: 106, c: 107 }, // 3
    { o: 107, h: 108, l: 103, c: 104 }, // 4
    { o: 104, h: 105, l: 100, c: 101 }, // 5 -> Swing Low (100) confirmed at idx 7
    { o: 101, h: 106, l: 101, c: 105 }, // 6
    { o: 105, h: 108, l: 104, c: 107 }, // 7 (Swing Low 100 known here)
    // SSL Sweep: wick dips below 100 to 98.5, closes back above 100 at 103
    { o: 104, h: 104.5, l: 98.5, c: 103 }, // 8 -> SSL_SWEEP
    { o: 103, h: 109, l: 102, c: 108 }, // 9 (bearish/bullish lead)
    { o: 108, h: 108.5, l: 106, c: 106.5 }, // 10 -> last bearish candle before BOS => Bullish OB
    { o: 106.5, h: 116, l: 106.5, c: 115 }, // 11 -> Close 115 > Swing High 112 => Bullish BOS
    { o: 115, h: 117, l: 113, c: 116 }, // 12
    { o: 116, h: 118, l: 114, c: 117 }, // 13
  ]);

  const res = analyzeIctPriceAction(candles, { swingLookback: 2 });
  assert.ok(
    res.liquiditySweeps.some((s) => s.kind === 'SSL_SWEEP' && s.index === 8),
    'Expected SSL Liquidity Sweep on bar 8'
  );
  assert.ok(
    res.structureEvents.some((e) => e.direction === 'BULLISH' && e.index === 11),
    'Expected Bullish BOS on bar 11'
  );
  assert.ok(
    res.orderBlocks.some((ob) => ob.direction === 'BULLISH' && ob.index === 10),
    'Expected Bullish Order Block at bar 10'
  );
  assert.equal(res.bias, 'BULLISH');
  assert.ok(res.dealingRange !== null, 'Expected dealing range to be calculated');
});

test('runMaTrendBacktest executes both ICT_PRICE_ACTION and MA_ICT_CONFLUENCE modes cleanly', () => {
  const candles = generateDeterministicCandles('BTC/USDT', '1h', 240, 1730000000);

  const ictOnly = runMaTrendBacktest(candles, {
    ...DEFAULT_MA_STRATEGY,
    strategyMode: 'ICT_PRICE_ACTION',
    atrFilterEnabled: false,
    ictRequireDiscountPremium: false,
  });
  assert.equal(ictOnly.equityCurve.length, candles.length);
  assert.ok(ictOnly.ictAnalysis, 'Expected ictAnalysis attached to backtest result');
  assert.ok(ictOnly.metrics.totalTrades >= 1, 'Expected ICT_PRICE_ACTION to execute at least 1 trade');
  assert.ok(
    ictOnly.trades.some((t) => (t.entryTag ?? '').includes('ICT')),
    'Expected ICT entry tags in trade ledger'
  );

  const confluence = runMaTrendBacktest(candles, {
    ...DEFAULT_MA_STRATEGY,
    strategyMode: 'MA_ICT_CONFLUENCE',
    atrFilterEnabled: false,
  });
  assert.equal(confluence.equityCurve.length, candles.length);
  assert.ok(confluence.metrics.totalTrades >= 1, 'Expected MA_ICT_CONFLUENCE to execute trades');
  assert.ok(
    confluence.metrics.maxDrawdownPct >= 0 && confluence.metrics.maxDrawdownPct <= 100
  );
});

test('analyzeIctPriceAction distinguishes HIGH_ACCEPTANCE (以横代跌) from HIGH_REJECTION (真见顶)', () => {
  // 1) HIGH_ACCEPTANCE: rally from 46000 to 47600, then hold 9 consecutive tight bars hugging EMA9 at >= 85% premium
  const accCandles: Candle[] = [];
  const t0 = 1_730_000_000;
  for (let i = 0; i < 25; i++) {
    const close = 46000 + (i / 24) * 1550;
    const open = i === 0 ? 46000 : accCandles[i - 1].close;
    accCandles.push({
      time: t0 + i * 900,
      open,
      high: Math.max(open, close) + 95,
      low: Math.min(open, close) - 95,
      close,
      volume: 140,
    });
  }
  for (let i = 25; i < 36; i++) {
    const close = 47560 + (i - 25) * 14;
    const open = accCandles[i - 1].close;
    accCandles.push({
      time: t0 + i * 900,
      open,
      high: close + 28,
      low: open - 22,
      close,
      volume: 85,
    });
  }

  const accRes = analyzeIctPriceAction(accCandles, { swingLookback: 3 });
  assert.equal(accRes.acceptanceState, 'HIGH_ACCEPTANCE', 'expected HIGH_ACCEPTANCE for tight upper-premium EMA9 consolidation');
  assert.ok((accRes.highConsolidationBars ?? 0) >= 6, `expected >= 6 consolidation bars, got ${accRes.highConsolidationBars}`);
  assert.ok(accRes.acceptanceNote && accRes.acceptanceNote.includes('严禁摸顶做空'));

  // 2) HIGH_REJECTION: create a confirmed swing high at bar 15 (47600), pull back, sweep above 47600 with BSL wick, then dump below EMA9 with volume
  const rejCandles: Candle[] = [];
  for (let i = 0; i < 15; i++) {
    const close = 46200 + (i / 14) * 1300;
    const open = i === 0 ? 46200 : rejCandles[i - 1].close;
    rejCandles.push({
      time: t0 + i * 900,
      open,
      high: close + 40,
      low: open - 40,
      close,
      volume: 100,
    });
  }
  // Peak swing high at index 15 (high = 47650)
  rejCandles.push({
    time: t0 + 15 * 900,
    open: 47500,
    high: 47650,
    low: 47420,
    close: 47560,
    volume: 110,
  });
  // Pullback for 6 bars to confirm swing high
  for (let i = 16; i < 22; i++) {
    const close = 47500 - (i - 15) * 55;
    const open = rejCandles[i - 1].close;
    rejCandles.push({
      time: t0 + i * 900,
      open,
      high: open + 30,
      low: close - 30,
      close,
      volume: 95,
    });
  }
  // Rally back up to sweep 47650 (BSL_SWEEP: high > 47650, close <= 47650)
  for (let i = 22; i < 27; i++) {
    const close = 47170 + (i - 21) * 90;
    const open = rejCandles[i - 1].close;
    rejCandles.push({
      time: t0 + i * 900,
      open,
      high: close + 25,
      low: open - 20,
      close,
      volume: 105,
    });
  }
  // Bar 27: BSL sweep bar piercing 47650 up to 47740 and closing back under 47650
  rejCandles.push({
    time: t0 + 27 * 900,
    open: 47620,
    high: 47740,
    low: 47560,
    close: 47600,
    volume: 130,
  });
  // Bar 28: High-volume bearish rejection candle breaking cleanly below EMA9
  rejCandles.push({
    time: t0 + 28 * 900,
    open: 47600,
    high: 47610,
    low: 47120,
    close: 47160,
    volume: 260,
  });

  const rejRes = analyzeIctPriceAction(rejCandles, { swingLookback: 3 });
  assert.equal(rejRes.acceptanceState, 'HIGH_REJECTION', 'expected HIGH_REJECTION after BSL sweep + heavy bearish break below EMA9');
});

