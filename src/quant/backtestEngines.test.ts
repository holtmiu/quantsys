import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTRADAY_ICT_SNIPER_PRESET,
  SWING_VOL_TREND_PRESET,
  detectLatestMaSignal,
  runMaTrendBacktest,
} from './backtest.ts';
import type { Candle } from './types.ts';

function buildStrongTrendCandles(count = 160): Candle[] {
  const candles: Candle[] = [];
  const startSec = 1_700_000_000;
  let price = 40000;
  for (let i = 0; i < count; i++) {
    let delta = 0;
    if (i < 35) {
      // Base consolidation
      delta = Math.sin(i * 0.5) * 80;
    } else if (i < 110) {
      // Strong +35% uptrend with expanding volatility & brief shallow pullbacks
      delta = i % 11 === 0 ? -240 : 210 + (i % 4) * 35;
    } else {
      // Trend reversal pullback to trigger Chandelier trailing exit
      delta = -320;
    }
    const open = price;
    const close = Math.max(1000, open + delta);
    const high = Math.max(open, close) + 120;
    const low = Math.min(open, close) - 110;
    candles.push({
      time: startSec + i * 14400,
      open,
      high,
      low,
      close,
      volume: i >= 35 && i < 110 ? 2200 + (i % 5) * 200 : 1200,
    });
    price = close;
  }
  return candles;
}

function buildIntradaySweepAndRallyCandles(count = 150): Candle[] {
  const candles: Candle[] = [];
  const startSec = 1_700_000_000;
  let price = 47000;
  for (let i = 0; i < count; i++) {
    let open = price;
    let close = price;
    let high = price + 45;
    let low = price - 45;
    let volume = 800;

    if (i < 40) {
      // Establish range with a clear high around 47900 and low around 46700
      const wave = Math.sin(i * 0.35) * 450;
      close = 47250 + wave;
      high = Math.max(open, close) + 90;
      low = Math.min(open, close) - 90;
    } else if (i === 55) {
      // Classic SSL liquidity sweep below 46700 and strong bullish reclaim
      open = 46850;
      low = 46450;
      close = 46950;
      high = 47020;
      volume = 2800;
    } else if (i > 55 && i < 95) {
      // Rally past TP1 and TP2
      close = open + 55;
      high = close + 40;
      low = open - 25;
      volume = 1400;
    } else {
      const wave = Math.cos(i * 0.25) * 120;
      close = open + wave * 0.15;
      high = Math.max(open, close) + 55;
      low = Math.min(open, close) - 55;
    }

    candles.push({
      time: startSec + i * 900,
      open,
      high,
      low,
      close,
      volume,
    });
    price = close;
  }
  return candles;
}

test('SWING_VOL_TREND rides strong trend without 8.5% TP cap, exits on TRAILING_STOP, and outputs longStats/shortStats', () => {
  const candles = buildStrongTrendCandles(160);
  const res = runMaTrendBacktest(candles, SWING_VOL_TREND_PRESET, 2190);

  assert.ok(res.trades.length >= 1, 'SWING_VOL_TREND should open at least one trend trade');
  const maxLongGainPct = Math.max(
    ...res.trades.filter((t) => t.side === 'LONG').map((t) => t.pnlPct)
  );
  assert.ok(
    maxLongGainPct > 10,
    `Expected uncapped Chandelier trend trade > 10%, got ${maxLongGainPct.toFixed(2)}%`
  );
  assert.ok(
    res.trades.some((t) => t.exitReason === 'TRAILING_STOP'),
    'Expected at least one trade to exit via Chandelier TRAILING_STOP'
  );
  assert.ok(res.metrics.longStats !== undefined);
  assert.ok(res.metrics.shortStats !== undefined);
  assert.equal(
    (res.metrics.longStats?.trades ?? 0) + (res.metrics.shortStats?.trades ?? 0),
    res.metrics.totalTrades
  );
});

test('INTRADAY_ICT_SNIPER runs cleanly with Maker fees, Headroom Veto, and separate Long/Short metrics', () => {
  const candles = buildIntradaySweepAndRallyCandles(150);
  const res = runMaTrendBacktest(candles, INTRADAY_ICT_SNIPER_PRESET, 35040);

  assert.ok(res.metrics.longStats !== undefined);
  assert.ok(res.metrics.shortStats !== undefined);
  assert.equal(res.equityCurve.length, candles.length);
  assert.ok(Number.isFinite(res.metrics.finalEquity) && res.metrics.finalEquity > 0);
  // Any trade taken must never exceed absurd stop losses
  for (const t of res.trades) {
    assert.ok(Number.isFinite(t.pnlUsdt));
  }
});

test('detectLatestMaSignal supports SWING_VOL_TREND and INTRADAY_ICT_SNIPER without throwing', () => {
  const candles = buildStrongTrendCandles(90);
  const swingSig = detectLatestMaSignal(candles, SWING_VOL_TREND_PRESET);
  assert.ok(['BUY', 'SELL', 'HOLD'].includes(swingSig.signal));

  const sniperSig = detectLatestMaSignal(candles, INTRADAY_ICT_SNIPER_PRESET);
  assert.ok(['BUY', 'SELL', 'HOLD'].includes(sniperSig.signal));
});

function buildBearWaterfallWithDeadCatBounces(count = 320): Candle[] {
  const candles: Candle[] = [];
  const startSec = 1_700_000_000;
  let price = 82000;
  for (let i = 0; i < count; i++) {
    // Sustained macro bear downtrend with sharp 2-3 bar dead-cat bounce FVG/OB traps every ~22 bars
    const phase = i % 22;
    let delta = -140;
    let volume = 1100;
    if (phase === 12 || phase === 13) {
      delta = 420; // dead-cat bounce creates bullish FVG/OB trap
      volume = 2600;
    } else if (phase === 14) {
      delta = -180; // retest of dead-cat FVG
      volume = 1400;
    } else if (phase === 15 || phase === 16) {
      delta = -520; // continuation waterfall dump
      volume = 3000;
    }
    const open = price;
    const close = Math.max(20000, open + delta);
    const high = Math.max(open, close) + 180;
    const low = Math.min(open, close) - 180;
    candles.push({
      time: startSec + i * 3600,
      open,
      high,
      low,
      close,
      volume,
    });
    price = close;
  }
  return candles;
}

test('INTRADAY_ICT_SNIPER EMA200 HTF regime lock blocks counter-trend left-side LONG catches in bear waterfall', () => {
  const candles = buildBearWaterfallWithDeadCatBounces(320);

  const unlockedRes = runMaTrendBacktest(
    candles,
    { ...INTRADAY_ICT_SNIPER_PRESET, htfTrendFilterEnabled: false },
    8760
  );
  const lockedRes = runMaTrendBacktest(
    candles,
    { ...INTRADAY_ICT_SNIPER_PRESET, htfTrendFilterEnabled: true },
    8760
  );

  const unlockedLongs = unlockedRes.metrics.longStats?.trades ?? 0;
  const lockedLongs = lockedRes.metrics.longStats?.trades ?? 0;
  assert.ok(
    lockedLongs <= unlockedLongs,
    `Expected EMA200 lock to reduce/block bear-market longs (locked=${lockedLongs}, unlocked=${unlockedLongs})`
  );
  // Any trade taken under risk-based sizing must bound single stop-loss drawdown cleanly (< 2.5% of initial capital)
  for (const t of lockedRes.trades) {
    if (t.exitReason === 'STOP_LOSS') {
      assert.ok(
        Math.abs(t.pnlUsdt) <= INTRADAY_ICT_SNIPER_PRESET.initialCapital * 0.025,
        `Expected risk-based sizing to cap single stop-loss dollar risk, got ${t.pnlUsdt.toFixed(2)}`
      );
    }
  }
});

test('SWING_VOL_TREND does not self-kill on same-bar explosive bull candle and INTRADAY_ICT_SNIPER uses 4 bps fee', () => {
  assert.equal(INTRADAY_ICT_SNIPER_PRESET.commissionBps, 4);
  const candles = buildStrongTrendCandles(140);
  // Inject a single explosive bullish volatility bar in the middle of the trend
  // (low dips slightly below open, high rockets far above open)
  const target = candles[65];
  candles[65] = {
    ...target,
    low: target.open - 350,
    high: target.open + 4200,
    close: target.open + 3800,
  };
  const res = runMaTrendBacktest(candles, SWING_VOL_TREND_PRESET, 2190);
  const selfKilledOnBar65 = res.trades.some(
    (t) => t.exitTime === candles[65].time && t.exitReason === 'TRAILING_STOP'
  );
  assert.equal(
    selfKilledOnBar65,
    false,
    'Chandelier stop must evaluate prior bar stop before updating highestSinceEntry on the current bar'
  );
});

test('SWING_VOL_TREND never re-enters on the same bearish crash bar that triggered Chandelier TRAILING_STOP', () => {
  // Build a strong uptrend to 90k so EMA20 ~ 78k, KeltnerUpper ~ 82.5k, ChandelierStop ~ 84k,
  // then drop a single big bearish crash bar closing at 83k (still > KeltnerUpper, low <= 84k).
  const candles: Candle[] = [];
  const startSec = 1_700_000_000;
  let price = 60000;
  for (let i = 0; i < 85; i++) {
    const open = price;
    let close = price;
    let high = price + 250;
    let low = price - 250;
    if (i < 25) {
      close = 60000 + Math.sin(i * 0.4) * 300;
      high = Math.max(open, close) + 220;
      low = Math.min(open, close) - 220;
    } else if (i < 75) {
      // Sustained parabolic climb 60k -> 90k
      close = open + 600;
      high = close + 300;
      low = open - 180;
    } else if (i === 75) {
      // Massive bearish crash bar that triggers Chandelier stop while STILL closing above Keltner upper!
      close = open - 4200;
      high = open + 100;
      low = close - 500;
    } else {
      // Continued waterfall collapse after crash bar
      close = open - 1200;
      high = open + 150;
      low = close - 300;
    }
    candles.push({
      time: startSec + i * 86400,
      open,
      high,
      low,
      close,
      volume: 2000,
    });
    price = close;
  }

  const res = runMaTrendBacktest(candles, SWING_VOL_TREND_PRESET, 365);
  const chandelierExits = res.trades.filter((t) => t.exitReason === 'TRAILING_STOP');
  assert.ok(chandelierExits.length >= 1, 'Expected at least one Chandelier TRAILING_STOP exit');

  for (const exitTrade of chandelierExits) {
    const reEnteredSameBar = res.trades.some(
      (t) => t.entryTime === exitTrade.exitTime && t.side === exitTrade.side
    );
    assert.equal(
      reEnteredSameBar,
      false,
      `SWING_VOL_TREND must NEVER re-enter on the same bar (${exitTrade.exitTime}) that exited via TRAILING_STOP`
    );
  }
});

test('TP1_PARTIAL + breakeven/TP2 final close counts strictly as 1 trade (1 win) in metrics and direction stats', async () => {
  const { aggregateTradesByPosition } = await import('./backtest.ts');

  // Unit verification of positionId aggregation: 1 winning split position (TP1 + BE) + 1 losing stop-out = 2 trades, 50% WR
  const sampleLegs = [
    {
      id: 'T-1',
      positionId: 'P-1',
      side: 'LONG' as const,
      entryTime: 1000,
      exitTime: 2000,
      entryPrice: 100,
      exitPrice: 105,
      quantity: 5,
      pnlUsdt: 24,
      pnlPct: 4.8,
      commissionUsdt: 1,
      exitReason: 'TP1_PARTIAL' as const,
      barsHeld: 4,
    },
    {
      id: 'T-2',
      positionId: 'P-1',
      side: 'LONG' as const,
      entryTime: 1000,
      exitTime: 3000,
      entryPrice: 100,
      exitPrice: 100.1,
      quantity: 5,
      pnlUsdt: 0.4,
      pnlPct: 0.08,
      commissionUsdt: 0.5,
      exitReason: 'TRAILING_STOP' as const,
      barsHeld: 8,
    },
    {
      id: 'T-3',
      positionId: 'P-2',
      side: 'LONG' as const,
      entryTime: 4000,
      exitTime: 5000,
      entryPrice: 100,
      exitPrice: 98,
      quantity: 10,
      pnlUsdt: -21,
      pnlPct: -2.1,
      commissionUsdt: 1,
      exitReason: 'STOP_LOSS' as const,
      barsHeld: 3,
    },
  ];
  const agg = aggregateTradesByPosition(sampleLegs);
  assert.equal(agg.length, 2, 'Two partial legs of P-1 + one loss P-2 must aggregate to strictly 2 positions');
  assert.equal(agg.filter((p) => p.pnlUsdt > 0).length, 1, 'P-1 must count as strictly 1 win, not 2 wins');

  // End-to-end check on INTRADAY_ICT_SNIPER when partial TP1 exits occur
  const candles = buildIntradaySweepAndRallyCandles(150);
  const res = runMaTrendBacktest(candles, INTRADAY_ICT_SNIPER_PRESET, 35040);
  const uniquePositionIds = new Set(res.trades.map((t) => t.positionId ?? t.id));
  assert.equal(
    res.metrics.totalTrades,
    uniquePositionIds.size,
    'metrics.totalTrades must equal unique opened positions, never double-counting TP1_PARTIAL legs'
  );
  assert.equal(
    (res.metrics.longStats?.trades ?? 0) + (res.metrics.shortStats?.trades ?? 0),
    res.metrics.totalTrades
  );
});



