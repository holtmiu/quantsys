import type {
  GlobalOverlayConfig,
  MaStrategyConfig,
  StrategyMode,
  SymbolId,
  Timeframe,
} from '../types.ts';
import {
  getDefaultConfigForMode,
  getStrategyPlugin,
  isValidStrategyMode,
  sanitizeConfigForPlugin,
} from './registry.ts';

export const STRATEGY_DEPLOYMENT_STORAGE_KEY = 'quantdesk_strategy_deployment_v1';

export type StrategySlotKind = 'SHORT_TERM' | 'LONG_TERM' | 'SYMBOL_OVERRIDE';

export const SHORT_TERM_TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h'];
export const LONG_TERM_TIMEFRAMES: Timeframe[] = ['4h', '1d', '1w', '1M'];

export interface StrategyPresetProfile {
  id: string;
  name: string;
  strategyMode: StrategyMode;
  config: MaStrategyConfig;
  description?: string;
  builtIn?: boolean;
  updatedAt: number;
  lastBacktestSummary?: {
    symbol: SymbolId;
    timeframe: Timeframe;
    totalReturnPct: number;
    winRatePct: number;
    profitFactor: number;
    maxDrawdownPct: number;
    totalTrades: number;
  };
}

export interface StrategyDeploymentStore {
  version: 1;
  presets: StrategyPresetProfile[];
  /** Preset bound to intraday timeframes (1m / 5m / 15m / 1h) */
  shortTermSlotPresetId: string;
  /** Preset bound to swing timeframes (4h / 1d / 1w / 1M) */
  longTermSlotPresetId: string;
  /** Optional per-symbol override: e.g. { "BTC/USDT": "preset_btc_sniper" } */
  symbolOverrides: Record<SymbolId, string>;
  /** Global risk & market-microstructure overlay switches */
  globalOverlays: GlobalOverlayConfig;
}

export interface ResolvedDeployedStrategy {
  preset: StrategyPresetProfile;
  slot: StrategySlotKind;
  slotLabel: string;
  config: MaStrategyConfig;
}

export const DEFAULT_GLOBAL_OVERLAYS: GlobalOverlayConfig = {
  riskBudgetPct: 0.5,
  longTermRiskBudgetPct: 1.0,
  enableVpvrSteppingAnchor: true,
  enableOrderbookImbalance: true,
  enableSessionAndCmeOverlay: true,
  enableSentimentAndMacroLock: true,
};

export function isShortTermTimeframe(timeframe: Timeframe): boolean {
  return SHORT_TERM_TIMEFRAMES.includes(timeframe);
}

/**
 * Resolves the effective per-trade risk budget (% of account equity) for a given timeframe:
 * - Intraday short-term (1m–1h): uses `riskBudgetPct` (default 0.5%)
 * - Swing long-term (4h–1M): uses `longTermRiskBudgetPct` (default 1.0%)
 */
export function resolveEffectiveRiskBudgetPct(
  overlays: GlobalOverlayConfig | undefined,
  timeframe: Timeframe
): number {
  const shortPct = overlays?.riskBudgetPct ?? DEFAULT_GLOBAL_OVERLAYS.riskBudgetPct;
  const longPct =
    overlays?.longTermRiskBudgetPct ?? DEFAULT_GLOBAL_OVERLAYS.longTermRiskBudgetPct ?? 1.0;
  return isShortTermTimeframe(timeframe) ? shortPct : longPct;
}

export function createDefaultDeploymentStore(): StrategyDeploymentStore {
  const now = Date.now();
  const builtInShortId = 'preset_builtin_intraday_sniper';
  const builtInLongId = 'preset_builtin_swing_chandelier';
  const builtInHybridId = 'preset_builtin_ma_ict';

  return {
    version: 1,
    presets: [
      {
        id: builtInShortId,
        name: '日内流动性狙击 · 标准版',
        strategyMode: 'INTRADAY_ICT_SNIPER',
        config: getDefaultConfigForMode('INTRADAY_ICT_SNIPER'),
        description: '默认绑定 1m–1h 短线盯盘槽位，开启 EMA200 顺势锁与 1.5R 保本',
        builtIn: true,
        updatedAt: now,
      },
      {
        id: builtInLongId,
        name: '长线波动率吊灯 · 标准版',
        strategyMode: 'SWING_VOL_TREND',
        config: getDefaultConfigForMode('SWING_VOL_TREND'),
        description: '默认绑定 4h–1w 长线波段槽位，ATR 吊灯追踪吃透主升浪',
        builtIn: true,
        updatedAt: now,
      },
      {
        id: builtInHybridId,
        name: 'MA × ICT 双核共振',
        strategyMode: 'MA_ICT_CONFLUENCE',
        config: getDefaultConfigForMode('MA_ICT_CONFLUENCE'),
        description: '均线斜率与 ICT 折价/溢价 FVG 共振方案，适合全周期平衡监控',
        builtIn: true,
        updatedAt: now,
      },
    ],
    shortTermSlotPresetId: builtInShortId,
    longTermSlotPresetId: builtInLongId,
    symbolOverrides: {},
    globalOverlays: { ...DEFAULT_GLOBAL_OVERLAYS },
  };
}

function sanitizeOverlays(raw: Partial<GlobalOverlayConfig> | null | undefined): GlobalOverlayConfig {
  const riskRaw = Number(raw?.riskBudgetPct);
  const riskBudgetPct = Number.isFinite(riskRaw)
    ? Math.max(0.1, Math.min(5, Number(riskRaw.toFixed(2))))
    : DEFAULT_GLOBAL_OVERLAYS.riskBudgetPct;

  const longRiskRaw = Number(raw?.longTermRiskBudgetPct);
  const longTermRiskBudgetPct = Number.isFinite(longRiskRaw)
    ? Math.max(0.1, Math.min(5, Number(longRiskRaw.toFixed(2))))
    : (DEFAULT_GLOBAL_OVERLAYS.longTermRiskBudgetPct ?? 1.0);

  return {
    riskBudgetPct,
    longTermRiskBudgetPct,
    enableVpvrSteppingAnchor:
      typeof raw?.enableVpvrSteppingAnchor === 'boolean'
        ? raw.enableVpvrSteppingAnchor
        : DEFAULT_GLOBAL_OVERLAYS.enableVpvrSteppingAnchor,
    enableOrderbookImbalance:
      typeof raw?.enableOrderbookImbalance === 'boolean'
        ? raw.enableOrderbookImbalance
        : DEFAULT_GLOBAL_OVERLAYS.enableOrderbookImbalance,
    enableSessionAndCmeOverlay:
      typeof raw?.enableSessionAndCmeOverlay === 'boolean'
        ? raw.enableSessionAndCmeOverlay
        : DEFAULT_GLOBAL_OVERLAYS.enableSessionAndCmeOverlay,
    enableSentimentAndMacroLock:
      typeof raw?.enableSentimentAndMacroLock === 'boolean'
        ? raw.enableSentimentAndMacroLock
        : DEFAULT_GLOBAL_OVERLAYS.enableSentimentAndMacroLock,
  };
}

export function normalizeDeploymentStore(raw: unknown): StrategyDeploymentStore {
  const defaults = createDefaultDeploymentStore();
  if (!raw || typeof raw !== 'object') return defaults;

  const obj = raw as Record<string, unknown>;
  const rawPresets = Array.isArray(obj.presets) ? obj.presets : [];
  const validPresets: StrategyPresetProfile[] = [];
  const seen = new Set<string>();

  for (const item of rawPresets) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    const id = typeof p.id === 'string' && p.id.trim().length > 0 ? p.id.trim() : '';
    const name = typeof p.name === 'string' && p.name.trim().length > 0 ? p.name.trim() : '';
    const mode = isValidStrategyMode(p.strategyMode)
      ? p.strategyMode
      : isValidStrategyMode((p.config as Record<string, unknown> | undefined)?.strategyMode)
        ? ((p.config as Record<string, unknown>).strategyMode as StrategyMode)
        : null;
    if (!id || !name || !mode || seen.has(id)) continue;
    seen.add(id);

    validPresets.push({
      id,
      name: name.slice(0, 60),
      strategyMode: mode,
      config: sanitizeConfigForPlugin(mode, p.config as Partial<MaStrategyConfig>),
      description: typeof p.description === 'string' ? p.description.slice(0, 200) : undefined,
      builtIn: Boolean(p.builtIn),
      updatedAt: Number.isFinite(Number(p.updatedAt)) ? Number(p.updatedAt) : Date.now(),
      lastBacktestSummary:
        p.lastBacktestSummary && typeof p.lastBacktestSummary === 'object'
          ? (p.lastBacktestSummary as StrategyPresetProfile['lastBacktestSummary'])
          : undefined,
    });
  }

  // Always guarantee at least the default presets exist if user cleared everything
  const mergedPresets = validPresets.length > 0 ? validPresets : defaults.presets;
  const presetIds = new Set(mergedPresets.map((p) => p.id));

  const shortTermSlotPresetId =
    typeof obj.shortTermSlotPresetId === 'string' && presetIds.has(obj.shortTermSlotPresetId)
      ? obj.shortTermSlotPresetId
      : mergedPresets[0].id;

  const longTermSlotPresetId =
    typeof obj.longTermSlotPresetId === 'string' && presetIds.has(obj.longTermSlotPresetId)
      ? obj.longTermSlotPresetId
      : mergedPresets.find((p) => getStrategyPlugin(p.strategyMode).category === 'LONG_TERM')?.id ??
        mergedPresets[0].id;

  const symbolOverrides: Record<SymbolId, string> = {};
  if (obj.symbolOverrides && typeof obj.symbolOverrides === 'object') {
    for (const [rawSym, rawPresetId] of Object.entries(obj.symbolOverrides as Record<string, unknown>)) {
      const sym = rawSym.trim().toUpperCase();
      if (sym && typeof rawPresetId === 'string' && presetIds.has(rawPresetId)) {
        symbolOverrides[sym] = rawPresetId;
      }
    }
  }

  return {
    version: 1,
    presets: mergedPresets,
    shortTermSlotPresetId,
    longTermSlotPresetId,
    symbolOverrides,
    globalOverlays: sanitizeOverlays(obj.globalOverlays as Partial<GlobalOverlayConfig>),
  };
}

export function loadStrategyDeploymentStore(): StrategyDeploymentStore {
  if (typeof window === 'undefined') return createDefaultDeploymentStore();
  try {
    const raw = window.localStorage.getItem(STRATEGY_DEPLOYMENT_STORAGE_KEY);
    if (!raw) return createDefaultDeploymentStore();
    return normalizeDeploymentStore(JSON.parse(raw));
  } catch {
    return createDefaultDeploymentStore();
  }
}

export function saveStrategyDeploymentStore(store: StrategyDeploymentStore): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STRATEGY_DEPLOYMENT_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota errors
  }
}

export function resolveDeployedStrategyForScan(
  store: StrategyDeploymentStore,
  symbol: SymbolId,
  timeframe: Timeframe
): ResolvedDeployedStrategy {
  const symKey = symbol.trim().toUpperCase();
  const overrideId = store.symbolOverrides[symKey];
  if (overrideId) {
    const found = store.presets.find((p) => p.id === overrideId);
    if (found) {
      return {
        preset: found,
        slot: 'SYMBOL_OVERRIDE',
        slotLabel: `${symKey} 专属`,
        config: sanitizeConfigForPlugin(found.strategyMode, found.config),
      };
    }
  }

  const shortTerm = isShortTermTimeframe(timeframe);
  const slotId = shortTerm ? store.shortTermSlotPresetId : store.longTermSlotPresetId;
  const matched =
    store.presets.find((p) => p.id === slotId) ??
    store.presets[0] ??
    createDefaultDeploymentStore().presets[0];

  return {
    preset: matched,
    slot: shortTerm ? 'SHORT_TERM' : 'LONG_TERM',
    slotLabel: shortTerm ? '短线槽位' : '长线槽位',
    config: sanitizeConfigForPlugin(matched.strategyMode, matched.config),
  };
}

export interface UpsertPresetParams {
  id?: string;
  name: string;
  strategyMode: StrategyMode;
  config: MaStrategyConfig;
  description?: string;
  bindSlot?: 'SHORT_TERM' | 'LONG_TERM' | 'NONE';
  bindSymbolOverride?: SymbolId | null;
  lastBacktestSummary?: StrategyPresetProfile['lastBacktestSummary'];
}

export function upsertPresetAndBindSlot(
  store: StrategyDeploymentStore,
  params: UpsertPresetParams
): { store: StrategyDeploymentStore; preset: StrategyPresetProfile } {
  const cleanName = params.name.trim().slice(0, 60) || `${getStrategyPlugin(params.strategyMode).shortName} 自定义`;
  const id =
    params.id?.trim() ||
    `preset_${params.strategyMode.toLowerCase()}_${Date.now().toString(36)}`;
  const sanitizedConfig = sanitizeConfigForPlugin(params.strategyMode, params.config);

  const existingIdx = store.presets.findIndex((p) => p.id === id);
  const preset: StrategyPresetProfile = {
    id,
    name: cleanName,
    strategyMode: params.strategyMode,
    config: sanitizedConfig,
    description: params.description?.trim() || undefined,
    builtIn: existingIdx >= 0 ? store.presets[existingIdx].builtIn : false,
    updatedAt: Date.now(),
    lastBacktestSummary: params.lastBacktestSummary ?? (existingIdx >= 0 ? store.presets[existingIdx].lastBacktestSummary : undefined),
  };

  const nextPresets =
    existingIdx >= 0
      ? store.presets.map((p, idx) => (idx === existingIdx ? preset : p))
      : [preset, ...store.presets];

  const nextOverrides = { ...store.symbolOverrides };
  if (params.bindSymbolOverride && params.bindSymbolOverride.trim().length > 0) {
    nextOverrides[params.bindSymbolOverride.trim().toUpperCase()] = preset.id;
  }

  const nextStore: StrategyDeploymentStore = {
    ...store,
    presets: nextPresets,
    shortTermSlotPresetId:
      params.bindSlot === 'SHORT_TERM' ? preset.id : store.shortTermSlotPresetId,
    longTermSlotPresetId:
      params.bindSlot === 'LONG_TERM' ? preset.id : store.longTermSlotPresetId,
    symbolOverrides: nextOverrides,
  };

  return { store: nextStore, preset };
}

export function bindPresetToSlot(
  store: StrategyDeploymentStore,
  slot: 'SHORT_TERM' | 'LONG_TERM',
  presetId: string
): StrategyDeploymentStore {
  if (!store.presets.some((p) => p.id === presetId)) return store;
  return slot === 'SHORT_TERM'
    ? { ...store, shortTermSlotPresetId: presetId }
    : { ...store, longTermSlotPresetId: presetId };
}

export function setSymbolOverridePreset(
  store: StrategyDeploymentStore,
  symbol: SymbolId,
  presetId: string | null
): StrategyDeploymentStore {
  const symKey = symbol.trim().toUpperCase();
  const nextOverrides = { ...store.symbolOverrides };
  if (!presetId) {
    delete nextOverrides[symKey];
  } else if (store.presets.some((p) => p.id === presetId)) {
    nextOverrides[symKey] = presetId;
  }
  return { ...store, symbolOverrides: nextOverrides };
}

export function deleteStrategyPreset(
  store: StrategyDeploymentStore,
  presetId: string
): StrategyDeploymentStore {
  const target = store.presets.find((p) => p.id === presetId);
  if (!target || target.builtIn || store.presets.length <= 1) return store;

  const remaining = store.presets.filter((p) => p.id !== presetId);
  const fallbackId = remaining[0].id;
  const nextOverrides: Record<SymbolId, string> = {};
  for (const [sym, pid] of Object.entries(store.symbolOverrides)) {
    if (pid !== presetId) nextOverrides[sym] = pid;
  }

  return {
    ...store,
    presets: remaining,
    shortTermSlotPresetId:
      store.shortTermSlotPresetId === presetId ? fallbackId : store.shortTermSlotPresetId,
    longTermSlotPresetId:
      store.longTermSlotPresetId === presetId ? fallbackId : store.longTermSlotPresetId,
    symbolOverrides: nextOverrides,
  };
}

export function updateGlobalOverlays(
  store: StrategyDeploymentStore,
  patch: Partial<GlobalOverlayConfig>
): StrategyDeploymentStore {
  return {
    ...store,
    globalOverlays: sanitizeOverlays({
      ...store.globalOverlays,
      ...patch,
    }),
  };
}

export function exportDeploymentStoreJson(store: StrategyDeploymentStore): string {
  return JSON.stringify(store, null, 2);
}

export function importDeploymentStoreJson(
  jsonText: string
): { ok: true; store: StrategyDeploymentStore } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as Record<string, unknown>).presets)) {
      return { ok: false, error: 'JSON 格式无效：缺少 presets 策略预设数组。' };
    }
    return { ok: true, store: normalizeDeploymentStore(parsed) };
  } catch (err) {
    return {
      ok: false,
      error: `无法解析策略配置 JSON：${err instanceof Error ? err.message : '语法错误'}`,
    };
  }
}
