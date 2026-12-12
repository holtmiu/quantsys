import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_THEME_ID, THEMES, THEME_ORDER, isValidThemeId } from './themes.ts';
import { DEFAULT_RISK_CONFIG, validateOrderRisk } from '../quant/risk.ts';

test('curated theme registry exposes 5 valid institutional themes with complete chart palettes', () => {
  assert.equal(THEME_ORDER.length, 5);
  assert.equal(isValidThemeId(DEFAULT_THEME_ID), true);
  assert.equal(isValidThemeId('nonexistent'), false);

  for (const id of THEME_ORDER) {
    const def = THEMES[id];
    assert.ok(def, `Missing theme ${id}`);
    assert.equal(def.id, id);
    assert.equal(def.swatches.length, 4);
    assert.ok(def.chartPalette.bg.startsWith('#'));
    assert.ok(def.chartPalette.up.startsWith('#'));
    assert.ok(def.chartPalette.down.startsWith('#'));
    assert.ok(def.chartPalette.poc.startsWith('#'));
  }

  assert.equal(THEMES['daylight-paper'].isDark, false);
  assert.equal(THEMES['tv-midnight'].isDark, true);
  assert.equal(THEMES['obsidian-gold'].isDark, true);
  assert.equal(THEMES['emerald-private'].isDark, true);
  assert.equal(THEMES['slate-nord'].isDark, true);
});

test('DEFAULT_RISK_CONFIG disables concurrent position cap (maxOpenPositions = 0) unless explicitly configured', () => {
  assert.equal(DEFAULT_RISK_CONFIG.maxOpenPositions, 0);

  const fourExisting = ['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'NVDA.US'].map((sym) => ({
    symbol: sym,
    exchange: 'binance' as const,
    side: 'LONG' as const,
    quantity: 1,
    avgEntryPrice: 100,
    stopLossPrice: 95,
    takeProfitPrice: 115,
    openedAt: 1700000000,
  }));

  const order = {
    symbol: 'MUU/USDT:PERP',
    exchange: 'binance' as const,
    marketType: 'FUTURES' as const,
    futuresAction: 'OPEN_LONG' as const,
    side: 'BUY' as const,
    type: 'MARKET' as const,
    quantity: 10,
    price: 20,
    source: 'MANUAL' as const,
  };

  // Unlimited by default (0): 5th concurrent position is approved
  const unlimitedResult = validateOrderRisk({
    order,
    accountEquityUsdt: 10000,
    positions: fourExisting,
    dailyPnlPct: 0,
    riskConfig: DEFAULT_RISK_CONFIG,
    circuitBreakerTripped: false,
  });
  assert.equal(unlimitedResult.approved, true);

  // Explicit positive limit (4) still enforces when user turns it on in account settings
  const cappedResult = validateOrderRisk({
    order,
    accountEquityUsdt: 10000,
    positions: fourExisting,
    dailyPnlPct: 0,
    riskConfig: { ...DEFAULT_RISK_CONFIG, maxOpenPositions: 4 },
    circuitBreakerTripped: false,
  });
  assert.equal(cappedResult.approved, false);
  assert.equal(cappedResult.code, 'MAX_OPEN_POSITIONS_EXCEEDED');
});
