import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  STRATEGY_PLUGINS,
  STRATEGY_PLUGIN_ORDER,
  getStrategyPlugin,
  sanitizeConfigForPlugin,
} from './registry.ts';
import {
  bindPresetToSlot,
  createDefaultDeploymentStore,
  deleteStrategyPreset,
  exportDeploymentStoreJson,
  importDeploymentStoreJson,
  resolveDeployedStrategyForScan,
  setSymbolOverridePreset,
  updateGlobalOverlays,
  upsertPresetAndBindSlot,
} from './deploymentStore.ts';

describe('QuantStrategyPlugin registry & dynamic paramSchema', () => {
  it('excludes dead/irrelevant parameters per strategy mode', () => {
    const swingKeys = new Set(STRATEGY_PLUGINS.SWING_VOL_TREND.paramSchema.map((f) => f.key));
    assert.equal(swingKeys.has('takeProfitPct'), false, 'SWING_VOL_TREND uses chandelier stop, not fixed TP');
    assert.equal(swingKeys.has('ictUseFvgEntry'), false, 'SWING_VOL_TREND should hide ICT FVG toggle');
    assert.equal(swingKeys.has('atrPeriod'), true, 'SWING_VOL_TREND must expose atrPeriod');

    const sniperKeys = new Set(STRATEGY_PLUGINS.INTRADAY_ICT_SNIPER.paramSchema.map((f) => f.key));
    assert.equal(sniperKeys.has('takeProfitPct'), false, 'INTRADAY_ICT_SNIPER uses 1.5R partial + trailing');
    assert.equal(sniperKeys.has('htfTrendFilterEnabled'), true, 'INTRADAY_ICT_SNIPER exposes EMA200 regime lock');

    const pureIctKeys = new Set(STRATEGY_PLUGINS.ICT_PRICE_ACTION.paramSchema.map((f) => f.key));
    assert.equal(pureIctKeys.has('fastPeriod'), false, 'ICT_PRICE_ACTION hides MA fastPeriod');
    assert.equal(pureIctKeys.has('ictUseOrderBlockEntry'), true);

    const maOnlyKeys = new Set(STRATEGY_PLUGINS.MA_ONLY.paramSchema.map((f) => f.key));
    assert.equal(maOnlyKeys.has('ictSwingLookback'), false, 'MA_ONLY hides ICT parameters');
    assert.equal(maOnlyKeys.has('maType'), true);
    assert.equal(maOnlyKeys.has('takeProfitPct'), true);
  });

  it('sanitizes out-of-range values and enforces fastPeriod < slowPeriod', () => {
    const sanitized = sanitizeConfigForPlugin('SWING_VOL_TREND', {
      fastPeriod: 55,
      slowPeriod: 20,
      stopLossPct: 99,
      positionSizePct: 200,
    });
    assert.equal(sanitized.strategyMode, 'SWING_VOL_TREND');
    assert.equal(sanitized.stopLossPct, 12);
    assert.equal(sanitized.positionSizePct, 95);
    assert.ok(sanitized.slowPeriod > sanitized.fastPeriod);
    assert.equal(STRATEGY_PLUGIN_ORDER.length, 8);
    assert.equal(getStrategyPlugin('INTRADAY_ICT_SNIPER').category, 'SHORT_TERM');
    assert.equal(getStrategyPlugin('ORB_VWAP').category, 'SHORT_TERM');
    assert.equal(getStrategyPlugin('CONNORS_RSI2').category, 'HYBRID');
    assert.equal(getStrategyPlugin('EWMAC_VOL_TARGET').category, 'LONG_TERM');
  });
});

describe('StrategyDeploymentStore slot bindings & JSON import/export', () => {
  it('resolves short-term, long-term, and per-symbol override presets accurately', () => {
    let store = createDefaultDeploymentStore();

    const shortRes = resolveDeployedStrategyForScan(store, 'BTC/USDT', '15m');
    assert.equal(shortRes.slot, 'SHORT_TERM');
    assert.equal(shortRes.preset.strategyMode, 'INTRADAY_ICT_SNIPER');

    const longRes = resolveDeployedStrategyForScan(store, 'BTC/USDT', '4h');
    assert.equal(longRes.slot, 'LONG_TERM');
    assert.equal(longRes.preset.strategyMode, 'SWING_VOL_TREND');

    const created = upsertPresetAndBindSlot(store, {
      name: 'BTC 极致短线狙击',
      strategyMode: 'MA_ICT_CONFLUENCE',
      config: {
        ...STRATEGY_PLUGINS.MA_ICT_CONFLUENCE.defaultConfig,
        fastPeriod: 7,
        slowPeriod: 21,
      },
      bindSymbolOverride: 'BTC/USDT',
    });
    store = created.store;

    const btcOverride = resolveDeployedStrategyForScan(store, 'BTC/USDT', '15m');
    assert.equal(btcOverride.slot, 'SYMBOL_OVERRIDE');
    assert.equal(btcOverride.preset.name, 'BTC 极致短线狙击');
    assert.equal(btcOverride.config.fastPeriod, 7);

    // Other symbols still inherit short-term slot
    const ethShort = resolveDeployedStrategyForScan(store, 'ETH/USDT', '1h');
    assert.equal(ethShort.slot, 'SHORT_TERM');
    assert.equal(ethShort.preset.strategyMode, 'INTRADAY_ICT_SNIPER');

    // Clear override -> falls back to slot
    store = setSymbolOverridePreset(store, 'BTC/USDT', null);
    assert.equal(resolveDeployedStrategyForScan(store, 'BTC/USDT', '15m').slot, 'SHORT_TERM');
  });

  it('persists global overlays and round-trips through JSON export/import', () => {
    let store = createDefaultDeploymentStore();
    store = updateGlobalOverlays(store, {
      riskBudgetPct: 1.25,
      enableOrderbookImbalance: false,
      enableSessionAndCmeOverlay: false,
    });

    const added = upsertPresetAndBindSlot(store, {
      name: 'ETH 4H 波段趋势',
      strategyMode: 'SWING_VOL_TREND',
      config: {
        ...STRATEGY_PLUGINS.SWING_VOL_TREND.defaultConfig,
        stopLossPct: 8,
      },
      bindSlot: 'LONG_TERM',
    });
    store = bindPresetToSlot(added.store, 'LONG_TERM', added.preset.id);

    const exported = exportDeploymentStoreJson(store);
    const imported = importDeploymentStoreJson(exported);
    assert.equal(imported.ok, true);
    if (imported.ok) {
      assert.equal(imported.store.globalOverlays.riskBudgetPct, 1.25);
      assert.equal(imported.store.globalOverlays.enableOrderbookImbalance, false);
      assert.equal(imported.store.globalOverlays.enableVpvrSteppingAnchor, true);
      const resolvedLong = resolveDeployedStrategyForScan(imported.store, 'ETH/USDT', '1d');
      assert.equal(resolvedLong.preset.name, 'ETH 4H 波段趋势');
      assert.equal(resolvedLong.config.stopLossPct, 8);

      // Deleting custom preset safely falls back without broken references
      const afterDelete = deleteStrategyPreset(imported.store, added.preset.id);
      assert.ok(afterDelete.presets.some((p) => p.id === afterDelete.longTermSlotPresetId));
    }

    const bad = importDeploymentStoreJson('{not valid json');
    assert.equal(bad.ok, false);
  });

  it('resolves per-slot risk budget (0.5% short-term intraday vs 1.0% long-term swing)', async () => {
    const { resolveEffectiveRiskBudgetPct } = await import('./deploymentStore.ts');
    const store = createDefaultDeploymentStore();
    assert.equal(resolveEffectiveRiskBudgetPct(store.globalOverlays, '15m'), 0.5);
    assert.equal(resolveEffectiveRiskBudgetPct(store.globalOverlays, '1h'), 0.5);
    assert.equal(resolveEffectiveRiskBudgetPct(store.globalOverlays, '4h'), 1.0);
    assert.equal(resolveEffectiveRiskBudgetPct(store.globalOverlays, '1d'), 1.0);

    const updated = updateGlobalOverlays(store, {
      riskBudgetPct: 0.4,
      longTermRiskBudgetPct: 1.2,
    });
    assert.equal(resolveEffectiveRiskBudgetPct(updated.globalOverlays, '15m'), 0.4);
    assert.equal(resolveEffectiveRiskBudgetPct(updated.globalOverlays, '4h'), 1.2);
  });
});

