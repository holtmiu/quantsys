import { runMaTrendBacktest } from '../backtest.ts';
import type {
  Candle,
  MaStrategyConfig,
  StrategyBenchmarkRow,
  StrategyMode,
  SymbolId,
  Timeframe,
} from '../types.ts';
import {
  getStrategyPlugin,
  STRATEGY_PLUGIN_ORDER,
  STRATEGY_PLUGINS,
} from './registry.ts';

export interface StrategyBenchmarkInput {
  symbol: SymbolId;
  timeframe: Timeframe;
  candles: Candle[];
  activeStrategyMode?: StrategyMode;
  /** Optional active config overrides applied to the currently active mode */
  activeConfigOverride?: Partial<MaStrategyConfig>;
  /** Optional cap on bars evaluated (defaults to full loaded array up to 1500 bars) */
  lookbackBars?: number;
  /** When true (default for Quant Telemetry sensors), forces allowShort=true on all plugins for unbiased bidirectional stats */
  bidirectional?: boolean;
}

export interface StrategyBenchmarkResult {
  symbol: SymbolId;
  timeframe: Timeframe;
  barsEvaluated: number;
  lastBarTime: number;
  rows: StrategyBenchmarkRow[];
  activeRow: StrategyBenchmarkRow | null;
  bestRow: StrategyBenchmarkRow | null;
  computedAt: number;
}

const BENCHMARK_CACHE_LIMIT = 96;
const benchmarkCache = new Map<string, StrategyBenchmarkResult>();

function computeCompositeRank(row: StrategyBenchmarkRow): number {
  if (row.totalTrades === 0) return -1000;
  const sampleWeight = Math.min(1, row.totalTrades / 12);
  const pfCapped = Math.min(4, Math.max(0, row.profitFactor));
  return (
    (pfCapped * 28 + row.winRatePct * 0.45 + Math.max(-25, Math.min(40, row.totalReturnPct)) * 0.6 - row.maxDrawdownPct * 0.9) *
    sampleWeight
  );
}

function buildConfigFingerprint(override?: Partial<MaStrategyConfig>): string {
  if (!override) return '';
  return [
    override.fastPeriod ?? '',
    override.slowPeriod ?? '',
    override.maType ?? '',
    override.stopLossPct ?? '',
    override.takeProfitPct ?? '',
    override.allowShort ?? '',
    override.htfTrendFilterEnabled ?? '',
  ].join(':');
}

export function clearStrategyBenchmarkCache(): void {
  benchmarkCache.clear();
}

function deriveInstantStrategyState(
  candles: Candle[],
  trades: ReturnType<typeof runMaTrendBacktest>['trades'],
  fastMa: (number | null)[],
  slowMa: (number | null)[]
): 'LONG' | 'SHORT' | 'NEUTRAL' {
  if (candles.length === 0) return 'NEUTRAL';
  const lastTime = candles[candles.length - 1].time;
  const recentWindowSec =
    candles.length >= 2 ? Math.max(60, (lastTime - candles[candles.length - 2].time) * 4) : 3600;
  // Check if last simulated trade is still open at the latest bar or entered recently
  if (trades.length > 0) {
    const lastTrade = trades[trades.length - 1];
    if (lastTrade.exitReason === 'END_OF_DATA' || lastTime - lastTrade.entryTime <= recentWindowSec) {
      return lastTrade.side;
    }
  }
  const idx = candles.length - 1;
  const f = fastMa[idx];
  const s = slowMa[idx];
  if (f !== null && s !== null) {
    if (f > s * 1.0005) return 'LONG';
    if (f < s * 0.9995) return 'SHORT';
  }
  return 'NEUTRAL';
}

/**
 * Benchmarks all registered QuantStrategyPlugins in-memory on the currently loaded
 * candles for a symbol & timeframe, using strict position-level aggregation from
 * `runMaTrendBacktest`. Memoized by `(symbol, timeframe, lastBarTime, barCount, bidirectional, override)`.
 */
export function benchmarkAllStrategies(input: StrategyBenchmarkInput): StrategyBenchmarkResult {
  const {
    symbol,
    timeframe,
    activeStrategyMode,
    activeConfigOverride,
    lookbackBars,
    bidirectional = true,
  } = input;
  const effectiveCandles =
    lookbackBars && lookbackBars > 60 && input.candles.length > lookbackBars
      ? input.candles.slice(-lookbackBars)
      : input.candles.length > 1500
        ? input.candles.slice(-1500)
        : input.candles;

  const lastBarTime = effectiveCandles.length > 0 ? effectiveCandles[effectiveCandles.length - 1].time : 0;
  const overrideFp = buildConfigFingerprint(activeConfigOverride);
  const fp = activeStrategyMode && overrideFp ? `${activeStrategyMode}:${overrideFp}` : '';
  const cacheKey = `${symbol}|${timeframe}|${lastBarTime}|${effectiveCandles.length}|bidir=${bidirectional ? 1 : 0}|${fp}`;

  const cached = benchmarkCache.get(cacheKey);
  if (cached) {
    const refreshedRows = cached.rows.map((r) => ({
      ...r,
      isActive: activeStrategyMode ? r.strategyMode === activeStrategyMode : r.isActive,
    }));
    return {
      ...cached,
      rows: refreshedRows,
      activeRow:
        (activeStrategyMode ? refreshedRows.find((r) => r.strategyMode === activeStrategyMode) : cached.activeRow) ??
        refreshedRows[0] ??
        null,
    };
  }

  const rows: StrategyBenchmarkRow[] = [];

  for (const mode of STRATEGY_PLUGIN_ORDER) {
    const plugin = STRATEGY_PLUGINS[mode];
    const baseCfg: MaStrategyConfig = {
      ...plugin.defaultConfig,
      ...(bidirectional ? { allowShort: true } : {}),
      ...(activeStrategyMode === mode && activeConfigOverride ? activeConfigOverride : {}),
      ...(bidirectional && activeConfigOverride?.allowShort === undefined ? { allowShort: true } : {}),
      strategyMode: mode,
    };

    if (effectiveCandles.length < 40) {
      rows.push({
        strategyMode: mode,
        name: plugin.name,
        shortName: plugin.shortName,
        category: plugin.category,
        winRatePct: 0,
        profitFactor: 0,
        totalReturnPct: 0,
        maxDrawdownPct: 0,
        sharpeRatio: 0,
        totalTrades: 0,
        longTrades: 0,
        longWinRatePct: 0,
        longProfitFactor: 0,
        shortTrades: 0,
        shortWinRatePct: 0,
        shortProfitFactor: 0,
        instantState: 'NEUTRAL',
        isRecommendedForTf: plugin.recommendedTimeframes.includes(timeframe),
        isActive: activeStrategyMode === mode,
      });
      continue;
    }

    const res = runMaTrendBacktest(effectiveCandles, baseCfg);
    const m = res.metrics;
    rows.push({
      strategyMode: mode,
      name: plugin.name,
      shortName: plugin.shortName,
      category: plugin.category,
      winRatePct: Number(m.winRatePct.toFixed(1)),
      profitFactor: Number(m.profitFactor.toFixed(2)),
      totalReturnPct: Number(m.totalReturnPct.toFixed(2)),
      maxDrawdownPct: Number(m.maxDrawdownPct.toFixed(2)),
      sharpeRatio: Number(m.sharpeRatio.toFixed(2)),
      totalTrades: m.totalTrades,
      longTrades: m.longStats?.trades ?? 0,
      longWinRatePct: Number((m.longStats?.winRatePct ?? 0).toFixed(1)),
      longProfitFactor: Number((m.longStats?.profitFactor ?? 0).toFixed(2)),
      shortTrades: m.shortStats?.trades ?? 0,
      shortWinRatePct: Number((m.shortStats?.winRatePct ?? 0).toFixed(1)),
      shortProfitFactor: Number((m.shortStats?.profitFactor ?? 0).toFixed(2)),
      instantState: deriveInstantStrategyState(effectiveCandles, res.trades, res.fastMa, res.slowMa),
      isRecommendedForTf: plugin.recommendedTimeframes.includes(timeframe),
      isActive: activeStrategyMode === mode,
    });
  }

  // Sort by composite risk-adjusted score (keep trades > 0 ahead of 0-trade strategies)
  const ranked = [...rows].sort((a, b) => computeCompositeRank(b) - computeCompositeRank(a));
  const bestRow = ranked.find((r) => r.totalTrades > 0) ?? ranked[0] ?? null;
  const activeRow =
    (activeStrategyMode ? rows.find((r) => r.strategyMode === activeStrategyMode) : null) ??
    bestRow ??
    null;

  const result: StrategyBenchmarkResult = {
    symbol,
    timeframe,
    barsEvaluated: effectiveCandles.length,
    lastBarTime,
    rows,
    activeRow,
    bestRow,
    computedAt: Math.floor(Date.now() / 1000),
  };

  if (benchmarkCache.size >= BENCHMARK_CACHE_LIMIT) {
    const oldestKey = benchmarkCache.keys().next().value;
    if (oldestKey) benchmarkCache.delete(oldestKey);
  }
  benchmarkCache.set(cacheKey, result);
  return result;
}

/**
 * Convenience lookup for a single active strategy mode's live backtest metrics on loaded candles.
 */
export function getActiveStrategyBenchmark(
  symbol: SymbolId,
  timeframe: Timeframe,
  candles: Candle[],
  strategyMode: StrategyMode,
  configOverride?: Partial<MaStrategyConfig>
): StrategyBenchmarkRow | null {
  if (!candles || candles.length < 40) return null;
  const bench = benchmarkAllStrategies({
    symbol,
    timeframe,
    candles,
    activeStrategyMode: strategyMode,
    activeConfigOverride: configOverride,
    bidirectional: true,
  });
  return (
    bench.rows.find((r) => r.strategyMode === strategyMode) ??
    (() => {
      const plugin = getStrategyPlugin(strategyMode);
      return {
        strategyMode,
        name: plugin.name,
        shortName: plugin.shortName,
        category: plugin.category,
        winRatePct: 0,
        profitFactor: 0,
        totalReturnPct: 0,
        maxDrawdownPct: 0,
        sharpeRatio: 0,
        totalTrades: 0,
        longTrades: 0,
        longWinRatePct: 0,
        longProfitFactor: 0,
        shortTrades: 0,
        shortWinRatePct: 0,
        shortProfitFactor: 0,
        instantState: 'NEUTRAL',
        isRecommendedForTf: plugin.recommendedTimeframes.includes(timeframe),
        isActive: true,
      };
    })()
  );
}
