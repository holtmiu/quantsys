import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONNORS_RSI2_PRESET,
  EWMAC_VOL_TARGET_PRESET,
  ORB_VWAP_PRESET,
  computeEwmacForecastSeries,
  computeOrbVwapSeries,
  detectLatestMaSignal,
  runMaTrendBacktest,
} from './backtest.ts';
import { DEFAULT_RISK_CONFIG, evaluateFreqtradeProtections } from './risk.ts';
import { detectExchangeProtectionForPosition } from './provenance.ts';
import type { Candle, VenueOpenOrderItem } from './types.ts';

describe('Classic Battle-Tested Strategies: ORB_VWAP, CONNORS_RSI2, EWMAC_VOL_TARGET', () => {
  it('ORB_VWAP blocks entries during US 14:30-15:00 UTC opening noise window and enters on breakout above OR_High + VWAP', () => {
    // Construct 15m bars across 2 days anchored on US cash open (14:30 UTC)
    const baseDay = Date.UTC(2026, 11, 14, 0, 0, 0) / 1000;
    const candles: Candle[] = [];
    // Warmup bars on Day 0 (30 bars before Day 1)
    for (let i = 0; i < 32; i++) {
      const t = baseDay - (32 - i) * 900;
      candles.push({
        time: t,
        open: 100,
        high: 100.5,
        low: 99.5,
        close: 100,
        volume: 1000,
      });
    }
    // Day 1: US cash open 14:30 UTC (two 15m bars: 14:30 and 14:45 -> noise window [99, 102])
    const usOpen = baseDay + 14 * 3600 + 30 * 60;
    candles.push({ time: usOpen, open: 100, high: 102, low: 99, close: 101.5, volume: 2000 });
    candles.push({ time: usOpen + 900, open: 101.5, high: 102, low: 100, close: 101.8, volume: 2000 });
    // 15:00 UTC: strong breakout above OR_High (102) and VWAP with volume surge
    candles.push({ time: usOpen + 1800, open: 101.8, high: 104, low: 101.7, close: 103.5, volume: 3500 });
    // 15:15 UTC: follow-through rally
    candles.push({ time: usOpen + 2700, open: 103.5, high: 106, low: 103.2, close: 105.5, volume: 2600 });
    // 15:30 UTC: reversal closes back below VWAP -> exit
    candles.push({ time: usOpen + 3600, open: 105.5, high: 105.5, low: 100.5, close: 101.0, volume: 2800 });

    const orbSeries = computeOrbVwapSeries(candles, 30);
    const bar1430 = orbSeries.find((_, idx) => candles[idx].time === usOpen)!;
    const bar1445 = orbSeries.find((_, idx) => candles[idx].time === usOpen + 900)!;
    const bar1500 = orbSeries.find((_, idx) => candles[idx].time === usOpen + 1800)!;

    assert.equal(bar1430.inNoiseWindow, true, '14:30 UTC must be marked inside noise window');
    assert.equal(bar1445.inNoiseWindow, true, '14:45 UTC must be marked inside noise window');
    assert.equal(bar1500.inNoiseWindow, false, '15:00 UTC must exit 30m opening noise window');
    assert.equal(bar1500.orHigh, 102);
    assert.equal(bar1500.orLow, 99);

    const res = runMaTrendBacktest(candles, { ...ORB_VWAP_PRESET, allowShort: false }, 252 * 26);
    assert.ok(res.trades.length >= 1, 'ORB_VWAP should execute post-window breakout trade');
    assert.equal(res.trades[0].entryTime, usOpen + 1800, 'Entry must occur at 15:00 UTC, NEVER during 14:30-15:00 noise');
    assert.equal(res.trades[0].side, 'LONG');
  });

  it('CONNORS_RSI2 enters LONG on Close > SMA(200) && RSI(2) < 10 and exits on Close > SMA(5)', () => {
    const startSec = Date.UTC(2025, 0, 1, 0, 0, 0) / 1000;
    const candles: Candle[] = [];
    // Steady uptrend for 210 bars so Close > SMA(200)
    let px = 100;
    for (let i = 0; i < 210; i++) {
      px += 0.5;
      candles.push({
        time: startSec + i * 86400,
        open: px - 0.3,
        high: px + 0.4,
        low: px - 0.5,
        close: px,
        volume: 1000,
      });
    }
    // Two sharp pullback bars (still well above SMA200 ~155) -> drives RSI(2) < 10
    const dip1 = px - 3.5;
    candles.push({
      time: startSec + 210 * 86400,
      open: px,
      high: px,
      low: dip1 - 0.5,
      close: dip1,
      volume: 1500,
    });
    const dip2 = dip1 - 3.0;
    candles.push({
      time: startSec + 211 * 86400,
      open: dip1,
      high: dip1,
      low: dip2 - 0.4,
      close: dip2,
      volume: 1600,
    });
    // Mean-reversion bounce above SMA(5) -> classic Connors exit
    const bounce = px + 1.5;
    candles.push({
      time: startSec + 212 * 86400,
      open: dip2,
      high: bounce + 0.5,
      low: dip2,
      close: bounce,
      volume: 1800,
    });

    const sigAtDip = detectLatestMaSignal(candles.slice(0, 212), CONNORS_RSI2_PRESET);
    assert.equal(sigAtDip.signal, 'BUY', 'RSI(2) extreme dip above SMA200 must fire BUY');

    const res = runMaTrendBacktest(candles, CONNORS_RSI2_PRESET, 252);
    assert.ok(res.trades.length >= 1, 'CONNORS_RSI2 should trigger dip entry and SMA5 exit');
    const lastTrade = res.trades[res.trades.length - 1];
    assert.equal(lastTrade.side, 'LONG');
    assert.ok(lastTrade.pnlUsdt > 0, 'Mean-reversion rebound should close profitably');
  });

  it('EWMAC_VOL_TARGET bounds forecast within [-20, +20] and shrinks position size when realized volatility is higher', () => {
    const startSec = Date.UTC(2026, 0, 1, 0, 0, 0) / 1000;
    const makeTrendSeries = (noiseAmp: number): Candle[] => {
      const out: Candle[] = [];
      let px = 100;
      for (let i = 0; i < 160; i++) {
        // Gentle steady uptrend with deterministic alternating noise
        const drift = i < 65 ? 0.05 : 0.45;
        const wiggle = (i % 2 === 0 ? 1 : -1) * noiseAmp;
        const nextPx = Math.max(10, px + drift + wiggle);
        out.push({
          time: startSec + i * 3600,
          open: px,
          high: Math.max(px, nextPx) + noiseAmp * 0.4,
          low: Math.min(px, nextPx) - noiseAmp * 0.4,
          close: nextPx,
          volume: 1000,
        });
        px = nextPx;
      }
      return out;
    };

    const lowVolCandles = makeTrendSeries(0.15);
    const highVolCandles = makeTrendSeries(2.4);

    const lowForecasts = computeEwmacForecastSeries(lowVolCandles, 252 * 6);
    for (const f of lowForecasts) {
      if (f.forecast !== null) {
        assert.ok(f.forecast >= -20 && f.forecast <= 20, `Forecast ${f.forecast} must stay within [-20, +20]`);
      }
    }

    const lowVolRes = runMaTrendBacktest(lowVolCandles, EWMAC_VOL_TARGET_PRESET, 252 * 6);
    const highVolRes = runMaTrendBacktest(highVolCandles, EWMAC_VOL_TARGET_PRESET, 252 * 6);
    assert.ok(lowVolRes.trades.length >= 1, 'Low-vol uptrend should open EWMAC LONG');
    assert.ok(highVolRes.trades.length >= 1, 'High-vol uptrend should open EWMAC LONG');

    const lowNotional = lowVolRes.trades[0].entryPrice * lowVolRes.trades[0].quantity;
    const highNotional = highVolRes.trades[0].entryPrice * highVolRes.trades[0].quantity;
    assert.ok(
      highNotional < lowNotional,
      `Inverse-volatility sizing must allocate less notional in high vol ($${highNotional.toFixed(0)}) than low vol ($${lowNotional.toFixed(0)})`
    );
  });
});

describe('Freqtrade Protections & PAPI Conditional Stop Recognition', () => {
  it('triggers StoplossGuard on >=2 losing closes in 24h, MaxDrawdown on daily breach, and CorrelatedSectorExposure on 3+ US tech perps', () => {
    const nowSec = 1_765_000_000;
    const res = evaluateFreqtradeProtections({
      positions: [
        { symbol: 'ANT/USDT:PERP', side: 'LONG', marketType: 'FUTURES', quantity: 22.98 },
        { symbol: 'AVGO/USDT:PERP', side: 'LONG', marketType: 'FUTURES', quantity: 5.66 },
        { symbol: 'MU/USDT:PERP', side: 'LONG', marketType: 'FUTURES', quantity: 3.42 },
      ],
      recentClosedPnlRecords: [
        { realizedPnlUsd: -45, closedAtSec: nowSec - 3600 },
        { realizedPnlUsd: -62, closedAtSec: nowSec - 7200 },
      ],
      dailyPnlPct: -4.2,
      riskConfig: { ...DEFAULT_RISK_CONFIG, maxDailyDrawdownPct: 3.5 },
      prospectiveOrder: {
        symbol: 'NVDA/USDT:PERP',
        side: 'LONG',
        marketType: 'FUTURES',
        isOpening: true,
      },
      nowSec,
    });

    assert.equal(res.locked, true);
    assert.equal(res.recentStopLossCount24h, 2);
    assert.equal(res.sameDirectionTechCount, 4);
    const guards = new Set(res.alerts.map((a) => a.guard));
    assert.ok(guards.has('STOPLOSS_GUARD'), 'Must fire StoplossGuard after 2 losses in 24h');
    assert.ok(guards.has('MAX_DRAWDOWN'), 'Must fire MaxDrawdown when daily PnL breaches limit');
    assert.ok(guards.has('CORRELATED_SECTOR'), 'Must warn/lock when stacking 4 US tech/semis longs');
  });

  it('recognizes PAPI conditional STOP_MARKET (even trailed above entry for breakeven!) and TAKE_PROFIT_MARKET', () => {
    const openOrders: VenueOpenOrderItem[] = [
      {
        exchangeOrderId: '991001',
        symbol: 'ANT/USDT:PERP',
        nativeSymbol: 'ANTUSDT',
        side: 'SELL',
        type: 'MARKET',
        orderSubType: 'STOP_MARKET',
        stopPrice: 126.8, // Above avgEntryPrice 126.65 (breakeven stop!)
        isConditional: true,
        price: 126.8,
        quantity: 22.98,
        notionalUsdt: 2913.86,
        marketType: 'FUTURES',
        futuresAction: 'CLOSE_LONG',
        reduceOnly: true,
        timestamp: 1_765_000_000,
      },
      {
        exchangeOrderId: '991002',
        symbol: 'ANT/USDT:PERP',
        nativeSymbol: 'ANTUSDT',
        side: 'SELL',
        type: 'MARKET',
        orderSubType: 'TAKE_PROFIT_MARKET',
        stopPrice: 128.2,
        isConditional: true,
        price: 128.2,
        quantity: 22.98,
        notionalUsdt: 2946.04,
        marketType: 'FUTURES',
        futuresAction: 'CLOSE_LONG',
        reduceOnly: true,
        timestamp: 1_765_000_001,
      },
    ];

    const prot = detectExchangeProtectionForPosition(openOrders, {
      symbol: 'ANT/USDT:PERP',
      side: 'LONG',
      avgEntryPrice: 126.65,
    });
    assert.equal(prot.hasStopLoss, true, 'Breakeven STOP_MARKET above entry must still count as hasStopLoss');
    assert.equal(prot.hasTakeProfit, true, 'TAKE_PROFIT_MARKET must count as hasTakeProfit');
  });
});
