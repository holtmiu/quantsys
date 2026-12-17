import {
  DEFAULT_ENV_FILTER_THRESHOLDS,
  DEFAULT_ENV_WATCHLIST_SYMBOLS,
  sanitizeEnvThresholds,
  type EnvEventSourceStatus,
  type EnvFilterThresholds,
  type EnvScheduledEvent,
  type EnvSplitBatchEntry,
  type MarketEnvironmentFilterResult,
} from '../quant/marketEnvironmentFilter';

/**
 * Strictly read-only client helper for the Market Environment Filter.
 * Uses a dedicated localStorage key so it NEVER touches alerts, live account config, or execution state.
 */

const STORAGE_KEY = 'quantdesk_market_env_filter_cfg_v1';

export interface MarketEnvFilterPrefs {
  watchlist: string[];
  thresholds: EnvFilterThresholds;
}

export interface FetchMarketEnvParams {
  watchlist?: string[];
  thresholds?: Partial<EnvFilterThresholds>;
  splitBatchesBySymbol?: Record<
    string,
    {
      long?: EnvSplitBatchEntry[];
      short?: EnvSplitBatchEntry[];
      customStopLong?: number | null;
      customStopShort?: number | null;
      customTargetLong?: number | null;
      customTargetShort?: number | null;
    }
  >;
  events?: EnvScheduledEvent[];
  eventSourceStatus?: EnvEventSourceStatus;
  eventSourceNote?: string;
  forceRefresh?: boolean;
}

export function loadEnvFilterPrefs(): MarketEnvFilterPrefs {
  if (typeof window === 'undefined') {
    return {
      watchlist: [...DEFAULT_ENV_WATCHLIST_SYMBOLS],
      thresholds: { ...DEFAULT_ENV_FILTER_THRESHOLDS },
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        watchlist: [...DEFAULT_ENV_WATCHLIST_SYMBOLS],
        thresholds: { ...DEFAULT_ENV_FILTER_THRESHOLDS },
      };
    }
    const parsed = JSON.parse(raw) as Partial<MarketEnvFilterPrefs>;
    const watchlist =
      Array.isArray(parsed.watchlist) && parsed.watchlist.length > 0
        ? parsed.watchlist.map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 30)
        : [...DEFAULT_ENV_WATCHLIST_SYMBOLS];
    return {
      watchlist,
      thresholds: sanitizeEnvThresholds(parsed.thresholds),
    };
  } catch {
    return {
      watchlist: [...DEFAULT_ENV_WATCHLIST_SYMBOLS],
      thresholds: { ...DEFAULT_ENV_FILTER_THRESHOLDS },
    };
  }
}

export function saveEnvFilterPrefs(prefs: MarketEnvFilterPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        watchlist: prefs.watchlist.slice(0, 30),
        thresholds: sanitizeEnvThresholds(prefs.thresholds),
      })
    );
  } catch {
    // Ignore quota/private-mode storage errors
  }
}

export function resetEnvFilterPrefs(): MarketEnvFilterPrefs {
  const defaults: MarketEnvFilterPrefs = {
    watchlist: [...DEFAULT_ENV_WATCHLIST_SYMBOLS],
    thresholds: { ...DEFAULT_ENV_FILTER_THRESHOLDS },
  };
  saveEnvFilterPrefs(defaults);
  return defaults;
}

export async function fetchMarketEnvironmentFilter(
  params: FetchMarketEnvParams = {}
): Promise<MarketEnvironmentFilterResult> {
  const res = await fetch('/api/market/environment-filter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const payload = (await res.json()) as {
    ok?: boolean;
    data?: MarketEnvironmentFilterResult;
    error?: string;
  };
  if (!res.ok || !payload.ok || !payload.data) {
    throw new Error(payload.error || `HTTP ${res.status}`);
  }
  return payload.data;
}
