import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateSMA, calculateEMA, calculateATR } from './indicators.ts';
import { runMaTrendBacktest, DEFAULT_MA_STRATEGY, detectLatestMaSignal } from './backtest.ts';
import { evaluateAlphaFactors } from './factors.ts';
import { validateOrderRisk, DEFAULT_RISK_CONFIG, RISK_CONFIG_PRESETS } from './risk.ts';
import { computeExecutableOrderPlan } from './orderSizing.ts';
import { generateDeterministicCandles } from './marketGenerator.ts';
import { buildVenueCatalog, mapToNativeSymbol, normalizeVenueOrder } from './venues.ts';
import type { Candle, PositionRecord } from './types.ts';

test('calculateSMA computes exact rolling window averages', () => {
  const sma = calculateSMA([10, 20, 30, 40, 50], 3);
  assert.deepEqual(sma, [null, null, 20, 30, 40]);
});

test('calculateEMA seeds with SMA and applies exponential smoothing', () => {
  const ema = calculateEMA([10, 20, 30, 40], 3);
  assert.equal(ema[0], null);
  assert.equal(ema[1], null);
  assert.equal(ema[2], 20);
  // k = 2/(3+1) = 0.5 => (40 - 20)*0.5 + 20 = 30
  assert.equal(ema[3], 30);
});

test('calculateATR returns positive volatility measures on OHLC candles', () => {
  const candles = generateDeterministicCandles('BTC/USDT', '1h', 50, 1730000000);
  const atr = calculateATR(candles, 14);
  assert.equal(atr[13], null);
  assert.ok(atr[14] !== null && atr[14] > 0);
  assert.ok(atr[49] !== null && atr[49] > 0);
});

test('runMaTrendBacktest executes trades, tracks commissions, and produces equity curve', () => {
  const candles = generateDeterministicCandles('BTC/USDT', '1h', 240, 1730000000);
  const res = runMaTrendBacktest(candles, {
    ...DEFAULT_MA_STRATEGY,
    fastPeriod: 7,
    slowPeriod: 21,
    atrFilterEnabled: false,
  });

  assert.equal(res.equityCurve.length, candles.length);
  assert.ok(res.metrics.totalTrades >= 1, 'Expected at least 1 executed MA crossover trade');
  assert.ok(res.metrics.totalCommissionUsdt > 0, 'Expected non-zero trading commissions');
  assert.ok(res.metrics.maxDrawdownPct >= 0 && res.metrics.maxDrawdownPct <= 100);
  assert.ok(res.markers.length >= 2, 'Expected buy and exit signal markers');
});

test('runMaTrendBacktest triggers stop-loss when bar low breaches threshold', () => {
  const baseTime = 1730000000;
  // Construct deterministic series: flat -> strong golden cross up -> sudden crash triggering 3% SL
  const prices = [
    100, 100, 100, 100, 100, 100, 100, 100,
    99, 98, 97, 98, 101, 105, 110, 112, 95, 94, 93,
  ];
  const candles: Candle[] = prices.map((p, idx) => ({
    time: baseTime + idx * 3600,
    open: p,
    high: p * 1.005,
    low: idx === 16 ? 90 : p * 0.995,
    close: p,
    volume: 1000,
  }));

  const res = runMaTrendBacktest(candles, {
    ...DEFAULT_MA_STRATEGY,
    fastPeriod: 3,
    slowPeriod: 6,
    maType: 'SMA',
    stopLossPct: 3,
    takeProfitPct: 20,
    atrFilterEnabled: false,
  });

  const slTrade = res.trades.find((t) => t.exitReason === 'STOP_LOSS');
  assert.ok(slTrade, 'Expected a trade closed by STOP_LOSS');
  assert.ok(slTrade.pnlUsdt < 0, 'Stop-loss trade should record negative net PnL');
});

test('runMaTrendBacktest does not emit a phantom SELL marker on the final live bar for END_OF_DATA', () => {
  const baseTime = 1730000000;
  // Dip then sustained strong rally so strategy enters LONG and stays LONG through the final candle
  const prices = [
    100, 99, 98, 97, 96, 95, 95, 96, 98, 101,
    104, 107, 110, 113, 116, 119, 122, 125, 128, 131,
  ];
  const candles: Candle[] = prices.map((p, idx) => ({
    time: baseTime + idx * 3600,
    open: p * 0.996,
    high: p * 1.006,
    low: p * 0.994,
    close: p,
    volume: 1500,
  }));

  const res = runMaTrendBacktest(candles, {
    ...DEFAULT_MA_STRATEGY,
    strategyMode: 'MA_ONLY',
    fastPeriod: 3,
    slowPeriod: 6,
    maType: 'EMA',
    stopLossPct: 10,
    takeProfitPct: 50,
    atrFilterEnabled: false,
  });

  const lastBarTime = candles[candles.length - 1].time;
  const endTrade = res.trades.find((t) => t.exitReason === 'END_OF_DATA');
  assert.ok(endTrade, 'Expected an open position settled at END_OF_DATA for accounting');
  const phantomLastBarExit = res.markers.find((m) => m.time === lastBarTime && m.type === 'SELL');
  assert.equal(phantomLastBarExit, undefined, 'END_OF_DATA must not stamp a misleading red SELL arrow on the last live candle');
});

test('detectLatestMaSignal detects golden cross on final bar', () => {
  const baseTime = 1730000000;
  const prices = [100, 100, 100, 99, 98, 97, 96, 95, 95, 106];
  const candles: Candle[] = prices.map((p, i) => ({
    time: baseTime + i * 3600,
    open: p,
    high: p,
    low: p,
    close: p,
    volume: 500,
  }));
  const res = detectLatestMaSignal(candles, {
    ...DEFAULT_MA_STRATEGY,
    fastPeriod: 2,
    slowPeriod: 5,
    maType: 'SMA',
  });
  assert.equal(res.signal, 'BUY');
});

test('evaluateAlphaFactors returns 4 bounded statistical factor evaluations', () => {
  const candles = generateDeterministicCandles('ETH/USDT', '4h', 200, 1730000000);
  const factors = evaluateAlphaFactors(candles, 5);
  assert.equal(factors.length, 4);
  for (const f of factors) {
    assert.ok(f.ic >= -1 && f.ic <= 1, `IC out of bounds for ${f.id}`);
    assert.ok(f.rankIc >= -1 && f.rankIc <= 1, `Rank IC out of bounds for ${f.id}`);
    assert.ok(f.series.length > 50, `Expected factor time series for ${f.id}`);
    assert.ok(['看多', '中性', '看空'].includes(f.signalBias));
  }
});

test('validateOrderRisk approves valid orders and blocks risk limit violations', () => {
  const positions: PositionRecord[] = [
    {
      symbol: 'BTC/USDT',
      exchange: 'paper',
      side: 'LONG',
      quantity: 0.1,
      avgEntryPrice: 90000,
      stopLossPrice: 87000,
      takeProfitPrice: 98000,
      openedAt: 1730000000,
    },
  ];

  // Valid buy order within limits
  const ok = validateOrderRisk({
    order: {
      symbol: 'ETH/USDT',
      exchange: 'paper',
      side: 'BUY',
      type: 'MARKET',
      quantity: 2,
      price: 3400,
      source: 'MANUAL',
    },
    accountEquityUsdt: 100000,
    positions,
    dailyPnlPct: 0.5,
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: false,
  });
  assert.equal(ok.approved, true);
  assert.equal(ok.code, 'APPROVED');

  // Exceeds single order notional cap
  const overNotional = validateOrderRisk({
    order: {
      symbol: 'ETH/USDT',
      exchange: 'paper',
      side: 'BUY',
      type: 'MARKET',
      quantity: 15,
      price: 3400,
      source: 'MANUAL',
    },
    accountEquityUsdt: 100000,
    positions,
    dailyPnlPct: 0.5,
    riskConfig: { ...DEFAULT_RISK_CONFIG, maxOrderNotionalUsdt: 10000 },
    circuitBreakerTripped: false,
  });
  assert.equal(overNotional.approved, false);
  assert.equal(overNotional.code, 'MAX_ORDER_NOTIONAL_EXCEEDED');

  // Blocked when circuit breaker is active
  const cb = validateOrderRisk({
    order: {
      symbol: 'ETH/USDT',
      exchange: 'paper',
      side: 'BUY',
      type: 'MARKET',
      quantity: 1,
      price: 3400,
      source: 'AUTO_MA_STRATEGY',
    },
    accountEquityUsdt: 100000,
    positions,
    dailyPnlPct: 0,
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: true,
  });
  assert.equal(cb.approved, false);
  assert.equal(cb.code, 'CIRCUIT_BREAKER_ACTIVE');
});

test('normalizeVenueOrder unifies A-share QMT lot rounding, T+1 rule, and sell stamp duty', () => {
  const buy = normalizeVenueOrder({
    symbol: '600519.SH',
    venueId: 'qmt',
    side: 'BUY',
    type: 'LIMIT',
    quantity: 145,
    price: 1550,
  });
  assert.equal(buy.normalizedQty, 100);
  assert.equal(buy.settlementRule, 'T+1');
  assert.equal(buy.estimatedStampDuty, 0);
  assert.equal(buy.nativePayload.order_type, 23);

  const sell = normalizeVenueOrder({
    symbol: '600519.SH',
    venueId: 'qmt',
    side: 'SELL',
    type: 'LIMIT',
    quantity: 100,
    price: 1550,
  });
  assert.ok(sell.estimatedStampDuty > 0, 'A-share sell should compute stamp duty');
  assert.equal(sell.nativePayload.order_type, 24);
});

test('normalizeVenueOrder maps symbols and offsets across Binance, IBKR, Futu, and CTP', () => {
  assert.equal(mapToNativeSymbol('BTC/USDT', 'binance'), 'BTCUSDT');
  assert.equal(mapToNativeSymbol('00700.HK', 'futu'), 'HK.00700');
  assert.equal(mapToNativeSymbol('NVDA.US', 'ibkr'), 'NVDA@SMART (USD)');

  const ctpSell = normalizeVenueOrder({
    symbol: 'IF2506.CFFEX',
    venueId: 'ctp',
    side: 'SELL',
    type: 'LIMIT',
    quantity: 2.7,
    price: 3920,
  });
  assert.equal(ctpSell.normalizedQty, 2);
  assert.equal(ctpSell.orderOffset, 'CLOSE_TODAY');
  assert.equal(ctpSell.contractMultiplier, 300);

  const catalog = buildVenueCatalog({ BINANCE_API_KEY: 'configured', IBKR_CLIENT_ID: '1' });
  assert.equal(catalog.find((v) => v.id === 'binance')?.mode, 'LIVE_CONFIGURED');
  assert.equal(catalog.find((v) => v.id === 'ibkr')?.mode, 'LIVE_CONFIGURED');
  assert.equal(catalog.find((v) => v.id === 'qmt')?.mode, 'ENV_UNCONFIGURED');
});

test('normalizeVenueOrder supports Binance/OKX/Bybit Futures long/short payloads and margin estimate', async () => {
  const { mapToBinanceFuturesSymbol } = await import('./venues.ts');
  assert.equal(mapToBinanceFuturesSymbol('AAPL/USDT:PERP'), 'AAPLUSDT');
  assert.equal(mapToBinanceFuturesSymbol('AAPLB/USDT'), 'AAPLUSDT');
  assert.equal(mapToBinanceFuturesSymbol('BTC/USDT'), 'BTCUSDT');
  assert.equal(mapToNativeSymbol('AAPL/USDT:PERP', 'binance', 'FUTURES'), 'AAPLUSDT');
  assert.equal(mapToNativeSymbol('BTC/USDT', 'okx', 'FUTURES'), 'BTC-USDT-SWAP');

  const binanceShort = normalizeVenueOrder({
    symbol: 'AAPL/USDT:PERP',
    venueId: 'binance',
    side: 'SELL',
    type: 'MARKET',
    quantity: 3,
    price: 340,
    marketType: 'FUTURES',
    futuresAction: 'OPEN_SHORT',
    leverage: 5,
    marginMode: 'CROSS',
  });
  assert.equal(binanceShort.nativeSymbol, 'AAPLUSDT');
  assert.equal(binanceShort.marketType, 'FUTURES');
  assert.equal(binanceShort.futuresAction, 'OPEN_SHORT');
  assert.equal(binanceShort.leverage, 5);
  assert.equal(binanceShort.orderOffset, 'OPEN');
  assert.equal(binanceShort.estimatedMargin, 204);
  assert.equal(binanceShort.nativePayload.side, 'SELL');

  const okxShort = normalizeVenueOrder({
    symbol: 'BTC/USDT',
    venueId: 'okx',
    side: 'SELL',
    type: 'MARKET',
    quantity: 0.1,
    price: 90000,
    marketType: 'FUTURES',
    futuresAction: 'OPEN_SHORT',
    leverage: 3,
    marginMode: 'CROSS',
  });
  assert.equal(okxShort.nativePayload.instId, 'BTC-USDT-SWAP');
  assert.equal(okxShort.nativePayload.tdMode, 'cross');

  const bybitCloseShort = normalizeVenueOrder({
    symbol: 'ETH/USDT:PERP',
    venueId: 'bybit',
    side: 'BUY',
    type: 'MARKET',
    quantity: 1,
    price: 3000,
    marketType: 'FUTURES',
    futuresAction: 'CLOSE_SHORT',
    leverage: 3,
    reduceOnly: true,
  });
  assert.equal(bybitCloseShort.nativePayload.category, 'linear');
  assert.equal(bybitCloseShort.nativePayload.reduceOnly, true);
});

test('validateOrderRisk approves FUTURES OPEN_SHORT with zero existing position while still enforcing Spot sell check', () => {
  const shortOpen = validateOrderRisk({
    order: {
      symbol: 'AAPL/USDT:PERP',
      exchange: 'binance',
      side: 'SELL',
      type: 'MARKET',
      quantity: 2,
      price: 340,
      source: 'MANUAL',
      marketType: 'FUTURES',
      futuresAction: 'OPEN_SHORT',
      leverage: 3,
    },
    accountEquityUsdt: 100000,
    positions: [],
    dailyPnlPct: 0,
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: false,
  });
  assert.equal(shortOpen.approved, true);
  assert.equal(shortOpen.code, 'APPROVED');

  const spotSellWithoutPos = validateOrderRisk({
    order: {
      symbol: 'AAPLB/USDT',
      exchange: 'binance',
      side: 'SELL',
      type: 'MARKET',
      quantity: 2,
      price: 340,
      source: 'MANUAL',
      marketType: 'SPOT',
    },
    accountEquityUsdt: 100000,
    positions: [],
    dailyPnlPct: 0,
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: false,
  });
  assert.equal(spotSellWithoutPos.approved, false);
  assert.equal(spotSellWithoutPos.code, 'INSUFFICIENT_POSITION_TO_SELL');
});

test('validateOrderRisk supports configurable leverage/SL caps and 0=unlimited presets without breaking order sizing', () => {
  // 5x effective leverage ($21,000 notional on $4,242 equity) with 3.2% SL risk:
  // blocked under STANDARD (3x / 1.5%), approved under LEVERAGED (10x / 5%)
  const levOrder = {
    symbol: 'BTC/USDT:PERP',
    exchange: 'binance' as const,
    side: 'BUY' as const,
    type: 'MARKET' as const,
    quantity: 0.43,
    price: 48500,
    stopLossPrice: 48190, // ~$133.3 loss = 3.14% of $4,242
    source: 'MANUAL' as const,
    marketType: 'FUTURES' as const,
    futuresAction: 'OPEN_LONG' as const,
    leverage: 10,
    executionMode: 'LIVE' as const,
  };

  const stdRes = validateOrderRisk({
    order: levOrder,
    accountEquityUsdt: 4242,
    positions: [],
    dailyPnlPct: 0,
    riskConfig: RISK_CONFIG_PRESETS.STANDARD,
    circuitBreakerTripped: false,
  });
  assert.equal(stdRes.approved, false);

  const levRes = validateOrderRisk({
    order: levOrder,
    accountEquityUsdt: 4242,
    positions: [],
    dailyPnlPct: 0,
    riskConfig: RISK_CONFIG_PRESETS.LEVERAGED,
    circuitBreakerTripped: false,
  });
  assert.equal(levRes.approved, true, `Expected LEVERAGED preset to approve 5x/3.1%SL order, got: ${levRes.reason}`);

  // UNRESTRICTED (all 0s) approves even 15x effective leverage and -25% daily drawdown
  const freeRes = validateOrderRisk({
    order: { ...levOrder, quantity: 1.3, leverage: 20 },
    accountEquityUsdt: 4242,
    positions: [],
    dailyPnlPct: -25,
    riskConfig: RISK_CONFIG_PRESETS.UNRESTRICTED,
    circuitBreakerTripped: false,
  });
  assert.equal(freeRes.approved, true, `Expected UNRESTRICTED preset to approve, got: ${freeRes.reason}`);

  // computeExecutableOrderPlan must treat maxOrderNotionalUsd=0 as unlimited (never zero out quantity)
  const plan = computeExecutableOrderPlan({
    wallet: {
      executionMode: 'LIVE',
      paperCashUsd: 0,
      liveSpotAvailableUsd: 0.01,
      liveFuturesAvailableUsd: 3673.34,
      liveEarnUsd: 309.75,
      liveAccountSynced: true,
    },
    requestedMarketType: 'FUTURES',
    currentMarketType: 'FUTURES',
    supportsFutures: true,
    side: 'BUY',
    requestedFuturesAction: 'OPEN_LONG',
    entryPrice: 48500,
    leverage: 5,
    lotSize: 0.001,
    qtyPrecision: 3,
    allocationPct: 0.25,
    maxOrderNotionalUsd: 0,
    minNotionalUsd: 10,
  });
  assert.ok(plan.quantity > 0, `Expected non-zero quantity when maxOrderNotionalUsd=0, got ${plan.quantity}`);
});
