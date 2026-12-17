import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Calculator,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  Filter,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_ENV_FILTER_THRESHOLDS,
  computeWeightedSplitBatchNetR,
  sanitizeEnvThresholds,
  type EnvCandidateGrade,
  type EnvDataQuality,
  type EnvDirectionalGrade,
  type EnvFilterThresholds,
  type EnvFiveMinAction,
  type EnvMarketRegime,
  type EnvSectorSynchrony,
  type EnvSplitBatchEntry,
  type EnvSymbolEvaluation,
  type EnvTrendDirection,
  type MarketEnvironmentFilterResult,
} from '../quant/marketEnvironmentFilter';
import {
  fetchMarketEnvironmentFilter,
  loadEnvFilterPrefs,
  resetEnvFilterPrefs,
  saveEnvFilterPrefs,
} from '../lib/marketEnvironmentClient';
import type { SymbolId } from '../quant/types';
import { cn } from '../lib/utils';

interface MarketEnvironmentFilterPanelProps {
  onJumpToSymbol?: (symbol: SymbolId) => void;
}

type CandidateFilterBucket = 'ALL' | 'LONG' | 'SHORT' | 'WATCH' | 'BLOCKED';

function formatPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '未知';
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
}

function formatPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (value >= 1000) return value.toFixed(2);
  if (value >= 10) return value.toFixed(2);
  return value.toFixed(4);
}

function formatLatency(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '延迟未知';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 120) return `${sec}s`;
  return `${Math.round(sec / 60)}m`;
}

function getRegimeMeta(regime: EnvMarketRegime): { label: string; tone: string } {
  switch (regime) {
    case 'STRONG':
      return { label: '强市环境', tone: 'text-[var(--qd-up)] bg-[var(--qd-up-soft)]' };
    case 'WEAK':
      return { label: '弱市环境', tone: 'text-[var(--qd-down)] bg-[var(--qd-down-soft)]' };
    case 'NEUTRAL':
      return { label: '震荡分化', tone: 'text-[var(--qd-warn)] bg-[var(--qd-warn-soft)]' };
    default:
      return { label: '环境未知', tone: 'text-[var(--qd-text-muted)] bg-[var(--qd-surface-elevated)]' };
  }
}

function getTrendMeta(trend: EnvTrendDirection): { label: string; tone: string } {
  switch (trend) {
    case 'UP':
      return { label: '上行', tone: 'text-[var(--qd-up)]' };
    case 'DOWN':
      return { label: '下行', tone: 'text-[var(--qd-down)]' };
    case 'FLAT':
      return { label: '走平', tone: 'text-[var(--qd-text-secondary)]' };
    default:
      return { label: '未知', tone: 'text-[var(--qd-text-muted)]' };
  }
}

function getSynchronyMeta(sync: EnvSectorSynchrony): { label: string; tone: string } {
  switch (sync) {
    case 'SYNC_UP':
      return { label: '板块同涨', tone: 'text-[var(--qd-up)] bg-[var(--qd-up-soft)]' };
    case 'SYNC_DOWN':
      return { label: '板块同跌', tone: 'text-[var(--qd-down)] bg-[var(--qd-down-soft)]' };
    case 'MIXED':
      return { label: '板块分化', tone: 'text-[var(--qd-warn)] bg-[var(--qd-warn-soft)]' };
    default:
      return { label: '同步未知', tone: 'text-[var(--qd-text-muted)] bg-[var(--qd-surface-elevated)]' };
  }
}

function getQualityLabel(q: EnvDataQuality): string {
  switch (q) {
    case 'LIVE':
      return '同源已收盘';
    case 'STALE':
      return '数据过期(未知)';
    case 'INSUFFICIENT_SAMPLE':
      return '样本不足(未知)';
    case 'CONFLICT':
      return '源/时间冲突(未知)';
    case 'MISSING':
      return '数据缺失(未知)';
    default:
      return '未知';
  }
}

function getFiveMinActionLabel(action: EnvFiveMinAction): string {
  switch (action) {
    case 'BREAKDOWN':
      return '5m收盘跌破';
    case 'RECLAIM':
      return '5m收盘收复';
    case 'PULLBACK_HOLD':
      return '5m回踩守住';
    case 'BREAKOUT':
      return '5m收盘突破';
    case 'REJECTION':
      return '5m受阻回落';
    case 'CONSOLIDATION':
      return '5m窄幅整理';
    default:
      return '5m形态未知';
  }
}

function getGradeMeta(grade: EnvCandidateGrade): { label: string; tone: string } {
  switch (grade) {
    case 'PRIORITY_CANDIDATE':
      return { label: '优先候选', tone: 'text-[var(--qd-up)] bg-[var(--qd-up-soft)]' };
    case 'SECONDARY_CANDIDATE':
      return { label: '次选候选', tone: 'text-[var(--qd-accent-text)] bg-[var(--qd-accent-soft)]' };
    case 'WATCH_ONLY':
      return { label: '仅观察', tone: 'text-[var(--qd-warn)] bg-[var(--qd-warn-soft)]' };
    case 'BLOCKED':
      return { label: '拦截禁止', tone: 'text-[var(--qd-down)] bg-[var(--qd-down-soft)]' };
    default:
      return { label: '未知', tone: 'text-[var(--qd-text-muted)] bg-[var(--qd-surface-elevated)]' };
  }
}

function isCandidateGrade(grade: EnvCandidateGrade): boolean {
  return grade === 'PRIORITY_CANDIDATE' || grade === 'SECONDARY_CANDIDATE';
}

interface BatchDraftRow {
  price: string;
  quantity: string;
}

function SymbolBatchCalculator({
  item,
  thresholds,
}: {
  item: EnvSymbolEvaluation;
  thresholds: EnvFilterThresholds;
}) {
  const [side, setSide] = useState<'LONG' | 'SHORT'>('LONG');
  const activeDecision = side === 'LONG' ? item.longDecision : item.shortDecision;
  const basePrice = item.lastClosedPrice ?? 100;

  const [rows, setRows] = useState<BatchDraftRow[]>(() => [
    { price: formatPrice(basePrice), quantity: '10' },
    {
      price: formatPrice(basePrice * (side === 'LONG' ? 0.992 : 1.008)),
      quantity: '20',
    },
  ]);
  const [customStop, setCustomStop] = useState<string>('');
  const [customTarget, setCustomTarget] = useState<string>('');

  const parsedBatches: EnvSplitBatchEntry[] = useMemo(
    () =>
      rows
        .map((r) => ({ price: Number(r.price), quantity: Number(r.quantity) }))
        .filter((b) => Number.isFinite(b.price) && b.price > 0 && Number.isFinite(b.quantity) && b.quantity > 0),
    [rows]
  );

  const liveCalc = useMemo(() => {
    const parsedStop = Number(customStop);
    const parsedTarget = Number(customTarget);
    return computeWeightedSplitBatchNetR({
      side,
      batches: parsedBatches,
      structuralInvalidationPrice: activeDecision.invalidationPrice,
      customStopPrice: Number.isFinite(parsedStop) && parsedStop > 0 ? parsedStop : null,
      targetPrice:
        Number.isFinite(parsedTarget) && parsedTarget > 0
          ? parsedTarget
          : activeDecision.netRResult.targetPrice,
      minNetR: thresholds.minNetR,
      feeBpsRoundTrip: thresholds.feeBpsRoundTrip,
      slippageBpsRoundTrip: thresholds.slippageBpsRoundTrip,
    });
  }, [
    side,
    parsedBatches,
    activeDecision.invalidationPrice,
    activeDecision.netRResult.targetPrice,
    customStop,
    customTarget,
    thresholds.minNetR,
    thresholds.feeBpsRoundTrip,
    thresholds.slippageBpsRoundTrip,
  ]);

  return (
    <div
      data-testid={`env-batch-calc-${item.identity.contractSymbol}`}
      className="mt-2 rounded-lg bg-[var(--qd-surface-elevated)] p-2.5 space-y-2 border border-[var(--qd-border)]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--qd-text)]">
          <Calculator className="h-3 w-3 text-[var(--qd-accent-text)]" />
          分批按数量加权净R试算（只读 · 禁缩止损）
        </span>
        <div className="inline-flex rounded-md bg-[var(--qd-surface)] p-0.5 text-[10.5px] shrink-0">
          <button
            type="button"
            onClick={() => setSide('LONG')}
            className={cn(
              'px-2 py-0.5 rounded font-medium whitespace-nowrap cursor-pointer',
              side === 'LONG' ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]' : 'text-[var(--qd-text-muted)]'
            )}
          >
            做多
          </button>
          <button
            type="button"
            onClick={() => setSide('SHORT')}
            className={cn(
              'px-2 py-0.5 rounded font-medium whitespace-nowrap cursor-pointer',
              side === 'SHORT' ? 'bg-[var(--qd-down-soft)] text-[var(--qd-down)]' : 'text-[var(--qd-text-muted)]'
            )}
          >
            做空
          </button>
        </div>
      </div>

      <div className="space-y-1.5">
        {rows.map((row, idx) => (
          <div key={idx} className="grid grid-cols-[1fr_1fr_auto] gap-1.5 items-center">
            <input
              type="number"
              step="any"
              value={row.price}
              onChange={(e) =>
                setRows((prev) =>
                  prev.map((r, i) => (i === idx ? { ...r, price: e.target.value } : r))
                )
              }
              placeholder={`第${idx + 1}批入场价`}
              aria-label={`第${idx + 1}批入场价`}
              className="h-7 px-2 rounded-md bg-[var(--qd-surface)] border border-[var(--qd-border)] text-[11px] font-mono text-[var(--qd-text)] min-w-0"
            />
            <input
              type="number"
              step="any"
              value={row.quantity}
              onChange={(e) =>
                setRows((prev) =>
                  prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r))
                )
              }
              placeholder="数量"
              aria-label={`第${idx + 1}批数量`}
              className="h-7 px-2 rounded-md bg-[var(--qd-surface)] border border-[var(--qd-border)] text-[11px] font-mono text-[var(--qd-text)] min-w-0"
            />
            <button
              type="button"
              onClick={() => setRows((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev))}
              disabled={rows.length <= 1}
              aria-label="删除批次"
              className="h-7 w-7 inline-flex items-center justify-center rounded-md text-[var(--qd-text-muted)] hover:text-[var(--qd-down)] disabled:opacity-40 cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        ))}
        {rows.length < 4 && (
          <button
            type="button"
            onClick={() => setRows((prev) => [...prev, { price: formatPrice(basePrice), quantity: '10' }])}
            className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--qd-accent-text)] hover:underline cursor-pointer"
          >
            <Plus className="h-3 w-3" /> 添加分批
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <label className="space-y-0.5 text-[10px] text-[var(--qd-text-muted)]">
          <span>自定义止损（仅允许放宽）</span>
          <input
            type="number"
            step="any"
            value={customStop}
            onChange={(e) => setCustomStop(e.target.value)}
            placeholder={
              activeDecision.invalidationPrice !== null
                ? `结构位 ${formatPrice(activeDecision.invalidationPrice)}`
                : '缺结构止损位'
            }
            className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface)] border border-[var(--qd-border)] text-[11px] font-mono text-[var(--qd-text)]"
          />
        </label>
        <label className="space-y-0.5 text-[10px] text-[var(--qd-text-muted)]">
          <span>自定义目标位</span>
          <input
            type="number"
            step="any"
            value={customTarget}
            onChange={(e) => setCustomTarget(e.target.value)}
            placeholder={
              activeDecision.netRResult.targetPrice !== null
                ? `结构位 ${formatPrice(activeDecision.netRResult.targetPrice)}`
                : '缺目标位'
            }
            className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface)] border border-[var(--qd-border)] text-[11px] font-mono text-[var(--qd-text)]"
          />
        </label>
      </div>

      <div className="rounded-md bg-[var(--qd-surface)] p-2 text-[11px] space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-1 font-mono">
          <span className="text-[var(--qd-text-secondary)]">
            加权均价: <strong className="text-[var(--qd-text)]">{formatPrice(liveCalc.weightedEntryPrice)}</strong>
          </span>
          <span className="text-[var(--qd-text-secondary)]">
            有效止损: <strong className="text-[var(--qd-text)]">{formatPrice(liveCalc.stopLossPrice)}</strong>
          </span>
          <span
            className={cn(
              'font-semibold',
              liveCalc.meetsMinNetR ? 'text-[var(--qd-up)]' : 'text-[var(--qd-warn)]'
            )}
          >
            净R: {liveCalc.netR !== null ? `${liveCalc.netR.toFixed(2)}R` : '未知'}
          </span>
        </div>
        <p className="text-[10.5px] leading-snug text-[var(--qd-text-secondary)]">{liveCalc.reason}</p>
        {liveCalc.stopShrinkAttemptBlocked && (
          <p className="text-[10.5px] font-medium text-[var(--qd-down)]">
            已拦截缩止损企图：禁止为凑足 {thresholds.minNetR}R 将止损收窄至结构失效位内侧。
          </p>
        )}
      </div>
    </div>
  );
}

function DirectionalGradeBox({ decision }: { decision: EnvDirectionalGrade }) {
  const isLong = decision.side === 'LONG';
  const gradeMeta = getGradeMeta(decision.grade);
  return (
    <div className="rounded-lg bg-[var(--qd-surface-elevated)] p-2 space-y-1.5 min-w-0">
      <div className="flex items-center justify-between gap-1">
        <span
          className={cn(
            'inline-flex items-center gap-0.5 text-[11px] font-semibold',
            isLong ? 'text-[var(--qd-up)]' : 'text-[var(--qd-down)]'
          )}
        >
          {isLong ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
          {isLong ? '做多分级' : '做空分级'}
        </span>
        <span className={cn('px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap', gradeMeta.tone)}>
          {gradeMeta.label}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] font-mono">
        <div className="whitespace-nowrap text-[var(--qd-text-secondary)]">
          关键位: <span className="text-[var(--qd-text)] font-medium">{formatPrice(decision.keyLevel)}</span>
        </div>
        <div className="whitespace-nowrap text-[var(--qd-text-secondary)]">
          净R:{' '}
          <span
            className={cn(
              'font-semibold',
              decision.netRResult.meetsMinNetR ? 'text-[var(--qd-up)]' : 'text-[var(--qd-warn)]'
            )}
          >
            {decision.netRResult.netR !== null ? `${decision.netRResult.netR.toFixed(2)}R` : '未知'}
          </span>
        </div>
      </div>

      <div className="text-[10px] text-[var(--qd-text-muted)] leading-snug break-words">
        失效条件：{decision.invalidationCondition}
      </div>

      <ul className="space-y-0.5 text-[10px] text-[var(--qd-text-secondary)] leading-snug">
        {decision.reasons.slice(0, 3).map((reason, idx) => (
          <li key={idx} className="break-words">
            • {reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MarketEnvironmentFilterPanel({
  onJumpToSymbol,
}: MarketEnvironmentFilterPanelProps) {
  const [prefs, setPrefs] = useState(() => loadEnvFilterPrefs());
  const [snapshot, setSnapshot] = useState<MarketEnvironmentFilterResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [filterBucket, setFilterBucket] = useState<CandidateFilterBucket>('ALL');
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [watchlistDraft, setWatchlistDraft] = useState<string>(() => prefs.watchlist.join(', '));
  const [thresholdDraft, setThresholdDraft] = useState<EnvFilterThresholds>(() => prefs.thresholds);
  const [expandedCalcSymbol, setExpandedCalcSymbol] = useState<string | null>(null);

  const loadSnapshot = useCallback(
    async (
      customWatchlist?: string[],
      customThresholds?: EnvFilterThresholds,
      forceRefresh = false
    ) => {
      setLoading(true);
      setError(null);
      try {
        const result = await fetchMarketEnvironmentFilter({
          watchlist: customWatchlist ?? prefs.watchlist,
          thresholds: customThresholds ?? prefs.thresholds,
          forceRefresh,
        });
        setSnapshot(result);
      } catch (err) {
        setError(err instanceof Error ? err.message : '市场环境过滤器加载失败');
      } finally {
        setLoading(false);
      }
    },
    [prefs.watchlist, prefs.thresholds]
  );

  useEffect(() => {
    void loadSnapshot(prefs.watchlist, prefs.thresholds, false);
    // Run on initial mount; subsequent changes trigger via Apply/Refresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleApplySettings = () => {
    const parsedList = watchlistDraft
      .split(/[\n,;，；\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 30);
    const nextPrefs = {
      watchlist: parsedList.length > 0 ? parsedList : prefs.watchlist,
      thresholds: sanitizeEnvThresholds(thresholdDraft),
    };
    setPrefs(nextPrefs);
    setThresholdDraft(nextPrefs.thresholds);
    setWatchlistDraft(nextPrefs.watchlist.join(', '));
    saveEnvFilterPrefs(nextPrefs);
    setSettingsOpen(false);
    void loadSnapshot(nextPrefs.watchlist, nextPrefs.thresholds, true);
  };

  const handleResetSettings = () => {
    const defaults = resetEnvFilterPrefs();
    setPrefs(defaults);
    setThresholdDraft(defaults.thresholds);
    setWatchlistDraft(defaults.watchlist.join(', '));
    void loadSnapshot(defaults.watchlist, defaults.thresholds, true);
  };

  const filteredSymbols = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.symbols.filter((s) => {
      if (filterBucket === 'LONG') return isCandidateGrade(s.longDecision.grade);
      if (filterBucket === 'SHORT') return isCandidateGrade(s.shortDecision.grade);
      if (filterBucket === 'WATCH') {
        return (
          !isCandidateGrade(s.longDecision.grade) &&
          !isCandidateGrade(s.shortDecision.grade) &&
          (s.longDecision.grade === 'WATCH_ONLY' || s.shortDecision.grade === 'WATCH_ONLY')
        );
      }
      if (filterBucket === 'BLOCKED') {
        return (
          s.longDecision.grade === 'BLOCKED' ||
          s.shortDecision.grade === 'BLOCKED' ||
          s.longDecision.grade === 'UNKNOWN' ||
          s.shortDecision.grade === 'UNKNOWN'
        );
      }
      return true;
    });
  }, [snapshot, filterBucket]);

  const regimeMeta = getRegimeMeta(snapshot?.marketRegime ?? 'UNKNOWN');

  return (
    <div
      data-testid="market-env-filter-panel"
      className="flex-1 overflow-y-auto px-3 py-2.5 space-y-2.5 min-w-0"
    >
      {/* Read-only banner & controls */}
      <div className="rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <Filter className="h-3.5 w-3.5 text-[var(--qd-accent-text)] shrink-0" />
              <span className="text-[12.5px] font-semibold text-[var(--qd-text)] truncate">
                市场环境过滤器
              </span>
              <span className="px-1.5 py-0.5 rounded bg-[var(--qd-surface-elevated)] text-[10px] font-medium text-[var(--qd-text-secondary)] shrink-0">
                只读盯盘
              </span>
            </div>
            <p className="text-[10.5px] text-[var(--qd-text-muted)] mt-0.5 leading-snug">
              仅币安 USDT 永续同源已收盘K线 · 不发单、不改实盘与提醒
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="env-filter-settings-btn"
              onClick={() => setSettingsOpen((v) => !v)}
              aria-label="阈值与观察池配置"
              title="阈值与观察池配置"
              className={cn(
                'h-7 w-7 inline-flex items-center justify-center rounded-lg border border-[var(--qd-border)] cursor-pointer',
                settingsOpen
                  ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                  : 'bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
              )}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="env-filter-refresh-btn"
              onClick={() => void loadSnapshot(prefs.watchlist, prefs.thresholds, true)}
              disabled={loading}
              aria-label="刷新市场环境过滤"
              title="刷新已收盘K线"
              className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-elevated)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] disabled:opacity-50 cursor-pointer"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--qd-accent-text)]" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {snapshot && (
          <div className="flex flex-wrap items-center justify-between gap-1 text-[10.5px] text-[var(--qd-text-muted)] border-t border-[var(--qd-border)] pt-1.5">
            <span className="inline-flex items-center gap-1 font-mono">
              <Clock className="h-3 w-3 shrink-0" />
              北京 {snapshot.benchmark.anchorCloseBeijing ?? snapshot.generatedBeijing}
            </span>
            <span className="font-mono">
              {formatLatency(snapshot.benchmark.latencyMs)}
            </span>
          </div>
        )}
      </div>

      {/* Collapsible Settings Drawer */}
      {settingsOpen && (
        <div
          data-testid="env-filter-settings-drawer"
          className="rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-3 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-semibold text-[var(--qd-text)]">
              过滤阈值与观察池配置（仅本地保存）
            </span>
            <button
              type="button"
              onClick={handleResetSettings}
              className="inline-flex items-center gap-1 text-[10.5px] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" /> 恢复默认
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[10.5px]">
            <label className="space-y-0.5 text-[var(--qd-text-secondary)]">
              <span>最低净R要求</span>
              <input
                type="number"
                step="0.1"
                value={thresholdDraft.minNetR}
                onChange={(e) =>
                  setThresholdDraft((prev) => ({ ...prev, minNetR: Number(e.target.value) || DEFAULT_ENV_FILTER_THRESHOLDS.minNetR }))
                }
                className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] font-mono text-[var(--qd-text)]"
              />
            </label>
            <label className="space-y-0.5 text-[var(--qd-text-secondary)]">
              <span>双边手续费 (bps)</span>
              <input
                type="number"
                step="1"
                value={thresholdDraft.feeBpsRoundTrip}
                onChange={(e) =>
                  setThresholdDraft((prev) => ({ ...prev, feeBpsRoundTrip: Number(e.target.value) }))
                }
                className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] font-mono text-[var(--qd-text)]"
              />
            </label>
            <label className="space-y-0.5 text-[var(--qd-text-secondary)]">
              <span>双边滑点 (bps)</span>
              <input
                type="number"
                step="1"
                value={thresholdDraft.slippageBpsRoundTrip}
                onChange={(e) =>
                  setThresholdDraft((prev) => ({ ...prev, slippageBpsRoundTrip: Number(e.target.value) }))
                }
                className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] font-mono text-[var(--qd-text)]"
              />
            </label>
            <label className="space-y-0.5 text-[var(--qd-text-secondary)]">
              <span>广度最低有效样本数</span>
              <input
                type="number"
                step="1"
                value={thresholdDraft.minValidBreadthSamples}
                onChange={(e) =>
                  setThresholdDraft((prev) => ({ ...prev, minValidBreadthSamples: Number(e.target.value) }))
                }
                className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] font-mono text-[var(--qd-text)]"
              />
            </label>
            <label className="space-y-0.5 text-[var(--qd-text-secondary)]">
              <span>QQQ弱市阈值 (%)</span>
              <input
                type="number"
                step="0.05"
                value={thresholdDraft.qqqWeakThresholdPct}
                onChange={(e) =>
                  setThresholdDraft((prev) => ({ ...prev, qqqWeakThresholdPct: Number(e.target.value) }))
                }
                className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] font-mono text-[var(--qd-text)]"
              />
            </label>
            <label className="space-y-0.5 text-[var(--qd-text-secondary)]">
              <span>QQQ强市阈值 (%)</span>
              <input
                type="number"
                step="0.05"
                value={thresholdDraft.qqqStrongThresholdPct}
                onChange={(e) =>
                  setThresholdDraft((prev) => ({ ...prev, qqqStrongThresholdPct: Number(e.target.value) }))
                }
                className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] font-mono text-[var(--qd-text)]"
              />
            </label>
            <label className="space-y-0.5 text-[var(--qd-text-secondary)]">
              <span>过期阈值 (秒)</span>
              <input
                type="number"
                step="60"
                value={thresholdDraft.maxDataStaleSec}
                onChange={(e) =>
                  setThresholdDraft((prev) => ({ ...prev, maxDataStaleSec: Number(e.target.value) }))
                }
                className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] font-mono text-[var(--qd-text)]"
              />
            </label>
            <label className="space-y-0.5 text-[var(--qd-text-secondary)]">
              <span>事件前避让窗 (小时)</span>
              <input
                type="number"
                step="1"
                value={thresholdDraft.eventWindowHoursBefore}
                onChange={(e) =>
                  setThresholdDraft((prev) => ({ ...prev, eventWindowHoursBefore: Number(e.target.value) }))
                }
                className="w-full h-7 px-2 rounded-md bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] font-mono text-[var(--qd-text)]"
              />
            </label>
          </div>

          <label className="block space-y-1 text-[10.5px] text-[var(--qd-text-secondary)]">
            <span>观察池 USDT 永续合约（逗号分隔，自动区分 MU / MUU，拦截正股与现货）</span>
            <textarea
              rows={3}
              value={watchlistDraft}
              onChange={(e) => setWatchlistDraft(e.target.value)}
              className="w-full p-2 rounded-md bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] font-mono text-[11px] text-[var(--qd-text)]"
            />
          </label>

          <button
            type="button"
            data-testid="env-filter-apply-settings-btn"
            onClick={handleApplySettings}
            className="w-full h-8 rounded-lg bg-[var(--qd-accent)] text-white text-[12px] font-medium hover:opacity-90 cursor-pointer"
          >
            应用配置并重新过滤
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl bg-[var(--qd-down-soft)] border border-[var(--qd-down)]/25 p-2.5 text-[11.5px] text-[var(--qd-down)] flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="min-w-0 break-words">
            <div className="font-semibold">过滤器数据请求异常（未启用假行情兜底）</div>
            <div className="text-[11px] opacity-90">{error}</div>
          </div>
        </div>
      )}

      {loading && !snapshot && (
        <div className="rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-6 flex flex-col items-center justify-center gap-2 text-[12px] text-[var(--qd-text-muted)]">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--qd-accent-text)]" />
          <span>正在拉取币安 USDT 永续已收盘 5m / 1h K线...</span>
        </div>
      )}

      {snapshot && (
        <>
          {/* 1. QQQUSDT Benchmark + Market Regime + Breadth Card */}
          <div
            data-testid="env-qqq-benchmark-card"
            className="rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-3 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-[12.5px] font-bold font-mono text-[var(--qd-text)]">
                    QQQUSDT
                  </span>
                  <span className="text-[10.5px] text-[var(--qd-text-muted)] truncate">
                    基准永续 · {getQualityLabel(snapshot.benchmark.dataQuality)}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-[var(--qd-text-secondary)]">
                  收盘价 {formatPrice(snapshot.benchmark.lastClosedPrice)}
                </div>
              </div>
              <span className={cn('px-2 py-0.5 rounded-md text-[11px] font-semibold shrink-0', regimeMeta.tone)}>
                {regimeMeta.label}
              </span>
            </div>

            {/* 5m / 15m / 30m QQQ returns & trends */}
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { label: '5m', ret: snapshot.benchmark.ret5mPct, trend: snapshot.benchmark.trend5m },
                  { label: '15m', ret: snapshot.benchmark.ret15mPct, trend: snapshot.benchmark.trend15m },
                  { label: '30m', ret: snapshot.benchmark.ret30mPct, trend: snapshot.benchmark.trend30m },
                ] as const
              ).map((tf) => {
                const tm = getTrendMeta(tf.trend);
                return (
                  <div
                    key={tf.label}
                    className="rounded-lg bg-[var(--qd-surface-elevated)] p-2 text-center"
                  >
                    <div className="text-[10px] text-[var(--qd-text-muted)]">QQQ {tf.label}</div>
                    <div
                      className={cn(
                        'text-[12px] font-mono font-semibold mt-0.5',
                        tf.ret === null
                          ? 'text-[var(--qd-text-muted)]'
                          : tf.ret >= 0
                            ? 'text-[var(--qd-up)]'
                            : 'text-[var(--qd-down)]'
                      )}
                    >
                      {formatPct(tf.ret)}
                    </div>
                    <div className={cn('text-[10px] font-medium', tm.tone)}>{tm.label}</div>
                  </div>
                );
              })}
            </div>

            {/* Watchlist Breadth */}
            <div className="rounded-lg bg-[var(--qd-surface-elevated)] p-2 space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[var(--qd-text-secondary)] font-medium">
                  观察池广度 (15m上涨占比)
                </span>
                <span className="font-mono font-semibold text-[var(--qd-text)]">
                  {snapshot.breadth.advancing15mPct !== null
                    ? `${snapshot.breadth.advancing15mPct.toFixed(1)}%`
                    : '未知'}{' '}
                  <span className="text-[10px] font-normal text-[var(--qd-text-muted)]">
                    (有效 {snapshot.breadth.validCount}/{snapshot.breadth.totalCount})
                  </span>
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--qd-text-muted)] font-mono">
                <span>5m上涨: {snapshot.breadth.advancing5mPct !== null ? `${snapshot.breadth.advancing5mPct.toFixed(0)}%` : '未知'}</span>
                <span>30m上涨: {snapshot.breadth.advancing30mPct !== null ? `${snapshot.breadth.advancing30mPct.toFixed(0)}%` : '未知'}</span>
              </div>
              {snapshot.breadth.warning && (
                <p className="text-[10px] text-[var(--qd-warn)] leading-snug">
                  {snapshot.breadth.warning}
                </p>
              )}
            </div>

            {/* Event Source Honesty Banner */}
            <div
              data-testid="env-event-source-banner"
              className={cn(
                'rounded-lg p-2 text-[10.5px] flex items-start gap-1.5',
                snapshot.eventSourceStatus === 'VERIFIED'
                  ? 'bg-[var(--qd-up-soft)] text-[var(--qd-up)]'
                  : 'bg-[var(--qd-warn-soft)] text-[var(--qd-warn)]'
              )}
            >
              <CalendarClock className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <div className="min-w-0 break-words">
                <span className="font-semibold">
                  事件源 [{snapshot.eventSourceStatus === 'VERIFIED' ? '已核验' : '未知'}]：
                </span>
                <span>{snapshot.eventSourceNote}</span>
              </div>
            </div>

            {snapshot.benchmark.warning && (
              <div className="rounded-lg bg-[var(--qd-down-soft)] p-2 text-[10.5px] text-[var(--qd-down)] flex items-start gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span className="break-words">{snapshot.benchmark.warning}</span>
              </div>
            )}

            <p className="text-[10.5px] text-[var(--qd-text-secondary)] leading-snug">
              {snapshot.marketRegimeSummary}
            </p>
          </div>

          {/* 2. Rejected Non-Perp Inputs Warning (e.g. MU.US / BTC/USDT) */}
          {snapshot.rejectedInputs.length > 0 && (
            <div className="rounded-xl bg-[var(--qd-warn-soft)] border border-[var(--qd-warn)]/25 p-2.5 space-y-1 text-[10.5px] text-[var(--qd-warn)]">
              <div className="font-semibold">
                已拦截非币安 USDT 永续输入 ({snapshot.rejectedInputs.length})
              </div>
              {snapshot.rejectedInputs.map((rej, idx) => (
                <div key={idx} className="break-words">
                  • <span className="font-mono">{rej.inputSymbol}</span>: {rej.reason}
                </div>
              ))}
            </div>
          )}

          {/* 3. Sector Synchrony & Strength Ranking */}
          <div
            data-testid="env-sector-ranking-card"
            className="rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-3 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--qd-text)]">
                板块同步性与强弱排名
              </span>
              <span className="text-[10px] text-[var(--qd-text-muted)]">
                按 15m 相对 QQQ 超额排序
              </span>
            </div>

            {snapshot.sectorRankings.length === 0 ? (
              <div className="text-[11px] text-[var(--qd-text-muted)]">暂无有效板块样本（未知）</div>
            ) : (
              <div className="space-y-1.5">
                {snapshot.sectorRankings.map((sec) => {
                  const syncMeta = getSynchronyMeta(sec.synchrony);
                  return (
                    <div
                      key={sec.sectorId}
                      className="rounded-lg bg-[var(--qd-surface-elevated)] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10.5px] font-bold text-[var(--qd-accent-text)]">
                            {sec.rank !== null ? `#${sec.rank}` : '#?'}
                          </span>
                          <span className="font-medium text-[var(--qd-text)] truncate">
                            {sec.sectorLabel}
                          </span>
                        </div>
                        <div className="text-[10px] text-[var(--qd-text-muted)] truncate">
                          有效 {sec.validCount}/{sec.totalCount} · 上涨{' '}
                          {sec.advancing15mPct !== null ? `${sec.advancing15mPct.toFixed(0)}%` : '未知'}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-0.5 shrink-0">
                        <span className={cn('px-1.5 py-0.5 rounded text-[9.5px] font-semibold', syncMeta.tone)}>
                          {syncMeta.label}
                        </span>
                        <span
                          className={cn(
                            'font-mono text-[10.5px] font-semibold',
                            sec.excessVsQqq15mPct === null
                              ? 'text-[var(--qd-text-muted)]'
                              : sec.excessVsQqq15mPct >= 0
                                ? 'text-[var(--qd-up)]'
                                : 'text-[var(--qd-down)]'
                          )}
                        >
                          超额 {formatPct(sec.excessVsQqq15mPct)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 4. Candidate Filter Bar */}
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {(
              [
                { key: 'ALL', label: `全部 (${snapshot.symbols.length})` },
                {
                  key: 'LONG',
                  label: `做多候选 (${snapshot.summaryCounts.longPriority + snapshot.summaryCounts.longSecondary})`,
                },
                {
                  key: 'SHORT',
                  label: `做空候选 (${snapshot.summaryCounts.shortPriority + snapshot.summaryCounts.shortSecondary})`,
                },
                { key: 'WATCH', label: `仅观察 (${snapshot.summaryCounts.watchOnly})` },
                { key: 'BLOCKED', label: `拦截/未知 (${snapshot.summaryCounts.blockedOrUnknown})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilterBucket(tab.key)}
                className={cn(
                  'h-7 px-2.5 rounded-lg text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors',
                  filterBucket === tab.key
                    ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                    : 'bg-[var(--qd-surface)] text-[var(--qd-text-secondary)] border border-[var(--qd-border)] hover:text-[var(--qd-text)]'
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* 5. Symmetric Long/Short Symbol Cards */}
          <div className="space-y-2">
            {filteredSymbols.length === 0 ? (
              <div className="rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-4 text-center text-[11.5px] text-[var(--qd-text-muted)] flex flex-col items-center gap-1">
                <Eye className="h-4 w-4 opacity-60" />
                <span>当前筛选分组下无符合条件标的</span>
              </div>
            ) : (
              filteredSymbols.map((item) => {
                const calcOpen = expandedCalcSymbol === item.identity.contractSymbol;
                return (
                  <div
                    key={item.identity.contractSymbol}
                    data-testid={`env-symbol-card-${item.identity.contractSymbol}`}
                    className="rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border)] p-2.5 space-y-2"
                  >
                    {/* Header: Exact Contract Identity + Jump to Chart (Read-only) */}
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onJumpToSymbol?.(item.identity.canonicalSymbol)}
                        className="text-left min-w-0 group cursor-pointer"
                        title="只读切换主图到该永续合约"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[12.5px] font-bold text-[var(--qd-text)] group-hover:text-[var(--qd-accent-text)]">
                            {item.identity.contractSymbol}
                          </span>
                          {item.identity.leverageFactor > 1 && (
                            <span className="px-1.5 py-0.5 rounded bg-[var(--qd-warn-soft)] text-[var(--qd-warn)] text-[9.5px] font-semibold">
                              {item.identity.leverageFactor}x杠杆ETF
                            </span>
                          )}
                          <span className="text-[10px] text-[var(--qd-text-muted)]">
                            {item.identity.sectorLabel}
                            {item.sectorRank !== null ? ` #${item.sectorRank}` : ''}
                          </span>
                        </div>
                        {item.identity.disambiguationNote && (
                          <div className="text-[10px] text-[var(--qd-accent-text)] leading-snug mt-0.5">
                            {item.identity.disambiguationNote}
                          </div>
                        )}
                      </button>

                      <div className="text-right shrink-0">
                        <div className="font-mono text-[12px] font-semibold text-[var(--qd-text)]">
                          {formatPrice(item.lastClosedPrice)}
                        </div>
                        <div className="text-[9.5px] text-[var(--qd-text-muted)]">
                          {getQualityLabel(item.dataQuality)}
                        </div>
                      </div>
                    </div>

                    {/* Excess Returns vs QQQ */}
                    <div className="grid grid-cols-3 gap-1 text-[10px] font-mono bg-[var(--qd-surface-elevated)] rounded-lg px-2 py-1.5">
                      <div>
                        <span className="text-[var(--qd-text-muted)]">5m超额 </span>
                        <span
                          className={cn(
                            'font-semibold',
                            item.excessVsQqq5mPct === null
                              ? 'text-[var(--qd-text-muted)]'
                              : item.excessVsQqq5mPct >= 0
                                ? 'text-[var(--qd-up)]'
                                : 'text-[var(--qd-down)]'
                          )}
                        >
                          {formatPct(item.excessVsQqq5mPct)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--qd-text-muted)]">15m超额 </span>
                        <span
                          className={cn(
                            'font-semibold',
                            item.excessVsQqq15mPct === null
                              ? 'text-[var(--qd-text-muted)]'
                              : item.excessVsQqq15mPct >= 0
                                ? 'text-[var(--qd-up)]'
                                : 'text-[var(--qd-down)]'
                          )}
                        >
                          {formatPct(item.excessVsQqq15mPct)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--qd-text-muted)]">30m超额 </span>
                        <span
                          className={cn(
                            'font-semibold',
                            item.excessVsQqq30mPct === null
                              ? 'text-[var(--qd-text-muted)]'
                              : item.excessVsQqq30mPct >= 0
                                ? 'text-[var(--qd-up)]'
                                : 'text-[var(--qd-down)]'
                          )}
                        >
                          {formatPct(item.excessVsQqq30mPct)}
                        </span>
                      </div>
                    </div>

                    {/* 1h VPVR + 5m Closed Action + Event Window */}
                    <div className="text-[10.5px] space-y-1 text-[var(--qd-text-secondary)]">
                      <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px]">
                        <span>
                          1h筹码峰: POC {formatPrice(item.vpvr1h.poc)} / VAL {formatPrice(item.vpvr1h.val)} / VAH{' '}
                          {formatPrice(item.vpvr1h.vah)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-medium text-[var(--qd-text)]">
                          {getFiveMinActionLabel(item.fiveMinState.action)}
                        </span>
                        <span className="text-[10px] text-[var(--qd-text-muted)] font-mono">
                          北京 {item.closedBarBeijing ?? '未知'} · {formatLatency(item.latencyMs)}
                        </span>
                      </div>
                      <div className="text-[10px] text-[var(--qd-text-muted)] break-words">
                        {item.fiveMinState.summary}
                      </div>
                      <div className="text-[10px] text-[var(--qd-text-muted)] break-words">
                        事件窗口：{item.eventWindow.summary}
                      </div>
                    </div>

                    {item.dataWarning && (
                      <div className="rounded-md bg-[var(--qd-warn-soft)] px-2 py-1 text-[10px] text-[var(--qd-warn)] break-words">
                        {item.dataWarning}
                      </div>
                    )}

                    {/* Symmetric LONG and SHORT Grading */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <DirectionalGradeBox decision={item.longDecision} />
                      <DirectionalGradeBox decision={item.shortDecision} />
                    </div>

                    {/* Expandable Split-Batch Net R Calculator */}
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedCalcSymbol((prev) =>
                          prev === item.identity.contractSymbol ? null : item.identity.contractSymbol
                        )
                      }
                      className="w-full h-7 px-2 rounded-lg bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[10.5px] font-medium text-[var(--qd-text-secondary)] flex items-center justify-between cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1">
                        <Calculator className="h-3 w-3 text-[var(--qd-accent-text)]" />
                        分批按数量加权净R试算（只读）
                      </span>
                      {calcOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    </button>

                    {calcOpen && (
                      <SymbolBatchCalculator item={item} thresholds={snapshot.thresholds} />
                    )}
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}
