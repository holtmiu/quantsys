import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, Lock, Pause, Play, RefreshCw } from 'lucide-react';
import {
  buildTickSizeOptions,
  createOrderBookHistoryState,
  matchKeyLevelToPrice,
  pickDefaultStructuralTickSize,
  processOrderBook,
  updateOrderBookHistory,
  type AggregatedOrderBookLevel,
  type LiveOrderBookResponse,
  type OrderBookHistoryState,
  type OrderBookKeyLevel,
  type PersistentLiquidityWall,
  type ProcessedOrderBook,
  type StabilizedOrderBookInsight,
} from '../quant/orderBook.ts';
import type { MarketType, SymbolId } from '../quant/types.ts';
import { cn } from '../lib/utils';

interface OrderBookPanelProps {
  symbol: SymbolId;
  currency: string;
  precision: number;
  qtyPrecision: number;
  currentPrice: number;
  marketType: MarketType;
  supportsFutures: boolean;
  isPerpetualOnly: boolean;
  /** Optional read-only real chart/plan key levels for liquidity wall confluence */
  keyLevels?: OrderBookKeyLevel[];
  /** Clicking a price row prefills Limit order price & switches to order ticket */
  onSelectPrice: (price: number, side: 'BUY' | 'SELL') => void;
  /** Quick price alert creation on a detected resting liquidity wall */
  onCreateWallAlert?: (price: number, side: 'BID' | 'ASK') => void;
  /** Optional shortcut to switch symbol (used in unsupported equity empty state) */
  onSwitchSymbol?: (nextSymbol: SymbolId) => void;
}

type BookViewMode = 'BOTH' | 'BIDS' | 'ASKS';
type DisplayMetric = 'QTY' | 'USD';
type PollCadenceMs = 2000 | 3000 | 5000 | 10000;

const CADENCE_OPTIONS: ReadonlyArray<{ value: PollCadenceMs; label: string }> = [
  { value: 2000, label: '2s' },
  { value: 3000, label: '3s' },
  { value: 5000, label: '5s' },
  { value: 10000, label: '10s' },
];

function formatCompactSize(val: number, decimals: number): string {
  if (!Number.isFinite(val)) return '—';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 10_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toFixed(Math.min(4, Math.max(0, decimals)));
}

function formatCompactUsd(val: number): string {
  if (!Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function formatTimeHms(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function wallStatusTone(wall: PersistentLiquidityWall): string {
  if (wall.status === 'ABSORBING') return 'text-amber-500';
  if (wall.status === 'THICKENING') {
    return wall.side === 'BID' ? 'text-[var(--qd-up)]' : 'text-[var(--qd-down)]';
  }
  if (wall.status === 'VERIFIED_STICKY') return 'text-[var(--qd-text)]';
  return 'text-[var(--qd-text-muted)]';
}

function isMeaningfulRowDelta(row: AggregatedOrderBookLevel): 'ADD' | 'PULL' | null {
  if (row.deltaState === 'FLAT' || !Number.isFinite(row.deltaQty)) return null;
  const prevQty = row.quantity - row.deltaQty;
  if (prevQty <= 0) return null;
  const rel = Math.abs(row.deltaQty) / prevQty;
  // Ignore routine <25% micro-churn so ladder stays calm and legible
  if (rel < 0.25) return null;
  return row.deltaQty > 0 ? 'ADD' : 'PULL';
}

export function OrderBookPanel({
  symbol,
  currency,
  precision,
  qtyPrecision,
  currentPrice,
  marketType,
  supportsFutures,
  isPerpetualOnly,
  keyLevels,
  onSelectPrice,
  onCreateWallAlert,
  onSwitchSymbol,
}: OrderBookPanelProps) {
  const [bookMarketType, setBookMarketType] = useState<MarketType>(
    isPerpetualOnly ? 'FUTURES' : marketType
  );
  const [viewMode, setViewMode] = useState<BookViewMode>('BOTH');
  const [displayMetric, setDisplayMetric] = useState<DisplayMetric>('USD');
  const [pollCadenceMs, setPollCadenceMs] = useState<PollCadenceMs>(3000);
  const [paused, setPaused] = useState(false);
  const [hoverFrozen, setHoverFrozen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [rawBook, setRawBook] = useState<LiveOrderBookResponse | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Sync marketType when user switches symbol or Spot/Futures on ticket
  useEffect(() => {
    setBookMarketType(isPerpetualOnly ? 'FUTURES' : marketType);
  }, [symbol, marketType, isPerpetualOnly]);

  const referencePrice = useMemo(() => {
    if (rawBook?.bids?.[0]?.[0]) return rawBook.bids[0][0];
    return currentPrice;
  }, [rawBook, currentPrice]);

  const tickOptions = useMemo(
    () => buildTickSizeOptions(referencePrice, precision),
    [referencePrice, precision]
  );

  const [selectedTickSize, setSelectedTickSize] = useState<number>(() =>
    pickDefaultStructuralTickSize(currentPrice, buildTickSizeOptions(currentPrice, precision))
  );
  const userPickedTickRef = useRef(false);

  // Reset tick size cleanly whenever symbol changes
  useEffect(() => {
    userPickedTickRef.current = false;
    const opts = buildTickSizeOptions(currentPrice, precision);
    setSelectedTickSize(pickDefaultStructuralTickSize(currentPrice, opts));
  }, [symbol, precision]);

  // If first real book arrives with a better reference price and user hasn't manually picked a step, snap once
  useEffect(() => {
    if (userPickedTickRef.current) return;
    if (rawBook?.bids?.[0]?.[0]) {
      const livePx = rawBook.bids[0][0];
      const opts = buildTickSizeOptions(livePx, precision);
      setSelectedTickSize(pickDefaultStructuralTickSize(livePx, opts));
    }
  }, [rawBook?.symbol, rawBook?.marketType, Boolean(rawBook?.bids?.[0]?.[0]), precision]);

  const effectiveTickSize = useMemo(() => {
    if (tickOptions.some((o) => Math.abs(o - selectedTickSize) < 1e-10)) {
      return selectedTickSize;
    }
    return pickDefaultStructuralTickSize(referencePrice, tickOptions);
  }, [tickOptions, selectedTickSize, referencePrice]);

  const maxLevelsPerSide = viewMode === 'BOTH' ? 10 : 20;

  // Previous processed snapshot & rolling anti-spoof history state
  const prevSnapshotRef = useRef<{
    symbol: string;
    marketType: MarketType;
    tickSize: number;
    asks: AggregatedOrderBookLevel[];
    bids: AggregatedOrderBookLevel[];
    nearBandBidUsd?: number;
    nearBandAskUsd?: number;
  } | null>(null);
  const historyRef = useRef<OrderBookHistoryState | null>(null);

  const [liveProcessed, setLiveProcessed] = useState<ProcessedOrderBook | null>(null);
  const [liveInsight, setLiveInsight] = useState<StabilizedOrderBookInsight | null>(null);

  // Frozen ladder view while hovering over price rows so rows never jump out from under cursor
  const [frozenSnapshot, setFrozenSnapshot] = useState<{
    processed: ProcessedOrderBook;
    insight: StabilizedOrderBookInsight | null;
  } | null>(null);

  const keyLevelsRef = useRef<OrderBookKeyLevel[] | undefined>(keyLevels);
  keyLevelsRef.current = keyLevels;

  const abortRef = useRef<AbortController | null>(null);

  const applySnapshot = useCallback(
    (data: LiveOrderBookResponse, tickSize: number, maxLevels: number) => {
      if (!data.supported) {
        setLiveProcessed(null);
        setLiveInsight(null);
        return;
      }
      const prev = prevSnapshotRef.current;
      const sameSeries =
        prev &&
        prev.symbol === data.symbol &&
        prev.marketType === data.marketType &&
        Math.abs(prev.tickSize - tickSize) < 1e-10;

      const nextProcessed = processOrderBook({
        asks: data.asks,
        bids: data.bids,
        tickSize,
        maxLevels,
        prevAsks: sameSeries ? prev.asks : undefined,
        prevBids: sameSeries ? prev.bids : undefined,
        prevBandBidUsd: sameSeries ? prev.nearBandBidUsd : undefined,
        prevBandAskUsd: sameSeries ? prev.nearBandAskUsd : undefined,
      });

      const { state: nextHistory, insight: nextInsight } = updateOrderBookHistory(
        sameSeries ? historyRef.current : createOrderBookHistoryState(tickSize),
        nextProcessed,
        data.updatedAtMs || Date.now(),
        keyLevelsRef.current
      );

      historyRef.current = nextHistory;
      prevSnapshotRef.current = {
        symbol: data.symbol,
        marketType: data.marketType,
        tickSize,
        asks: nextProcessed.asks,
        bids: nextProcessed.bids,
        nearBandBidUsd: nextProcessed.analysis?.nearBandBidUsd,
        nearBandAskUsd: nextProcessed.analysis?.nearBandAskUsd,
      };
      setLiveProcessed(nextProcessed);
      setLiveInsight(nextInsight);
    },
    []
  );

  const loadOrderBook = useCallback(
    async (manual = false) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      if (manual) setRefreshing(true);

      try {
        const qs = new URLSearchParams({
          symbol,
          marketType: bookMarketType,
          limit: '500',
        });
        if (manual) qs.set('refresh', '1');
        const res = await fetch(`/api/market/orderbook?${qs.toString()}`, {
          signal: ctrl.signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as LiveOrderBookResponse;
        if (ctrl.signal.aborted) return;

        setRawBook(data);
        setFetchError(null);
        applySnapshot(data, effectiveTickSize, maxLevelsPerSide);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setFetchError('盘口深度拉取超时，稍后将自动重试。');
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [symbol, bookMarketType, effectiveTickSize, maxLevelsPerSide, applySnapshot]
  );

  // Re-aggregate immediately if user changes tick size or view mode on current rawBook
  useEffect(() => {
    if (!rawBook || !rawBook.supported) return;
    applySnapshot(rawBook, effectiveTickSize, maxLevelsPerSide);
  }, [effectiveTickSize, maxLevelsPerSide]);

  // Reset state cleanly on symbol or marketType change and fetch immediately
  useEffect(() => {
    setLoading(true);
    setRawBook(null);
    setLiveProcessed(null);
    setLiveInsight(null);
    setFrozenSnapshot(null);
    setHoverFrozen(false);
    prevSnapshotRef.current = null;
    historyRef.current = null;
    void loadOrderBook(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [symbol, bookMarketType]);

  // Calm live polling loop at user-chosen cadence (default 3s)
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadOrderBook(false);
      }
    }, pollCadenceMs);
    return () => window.clearInterval(timer);
  }, [paused, pollCadenceMs, loadOrderBook]);

  const handleLadderEnter = () => {
    if (liveProcessed) {
      setFrozenSnapshot({ processed: liveProcessed, insight: liveInsight });
      setHoverFrozen(true);
    }
  };

  const handleLadderLeave = () => {
    setHoverFrozen(false);
    setFrozenSnapshot(null);
  };

  const displayProcessed = hoverFrozen && frozenSnapshot ? frozenSnapshot.processed : liveProcessed;
  const displayInsight = hoverFrozen && frozenSnapshot ? frozenSnapshot.insight : liveInsight;

  const analysis = displayProcessed?.analysis ?? null;
  const priceDecimals = displayProcessed?.tickDecimals ?? precision;

  const regimeColorClass =
    displayInsight?.regime === 'BUY_DOMINANT'
      ? 'text-[var(--qd-up)]'
      : displayInsight?.regime === 'SELL_DOMINANT'
        ? 'text-[var(--qd-down)]'
        : displayInsight?.regime === 'NOISY_CHOP'
          ? 'text-amber-500'
          : 'text-[var(--qd-text)]';

  const smoothedBidShare = displayInsight?.smoothedBidSharePct ?? analysis?.bidSharePct ?? 50;
  const smoothedAskShare = 100 - smoothedBidShare;

  const coveredRangeLabel = analysis
    ? `±${Math.min(analysis.coveredBidRangePct, analysis.coveredAskRangePct).toFixed(2)}%`
    : '';

  const renderWallSlot = (
    side: 'ASK' | 'BID',
    wall: PersistentLiquidityWall | null
  ) => {
    const isAsk = side === 'ASK';
    const emptyText = isAsk ? '上方阻力墙 · 暂无明显持续压单' : '下方支撑墙 · 暂无明显持续托单';
    if (!wall) {
      return (
        <div
          data-testid={isAsk ? 'orderbook-ask-wall-slot' : 'orderbook-bid-wall-slot'}
          className="h-[22px] flex items-center justify-between gap-1.5 text-[10.5px] text-[var(--qd-text-muted)]"
        >
          <span className="truncate">{emptyText}</span>
        </div>
      );
    }

    return (
      <div
        data-testid={isAsk ? 'orderbook-ask-wall-slot' : 'orderbook-bid-wall-slot'}
        className="h-[22px] flex items-center justify-between gap-1.5 text-[10.5px] font-mono tabular-nums"
      >
        <button
          type="button"
          onClick={() => onSelectPrice(wall.price, isAsk ? 'SELL' : 'BUY')}
          className="min-w-0 flex items-center gap-1.5 text-left hover:underline truncate cursor-pointer"
          title={`点击带入限价 ${wall.price.toFixed(priceDecimals)} · ${wall.statusLabel}`}
        >
          <span className={cn('font-semibold shrink-0', isAsk ? 'text-[var(--qd-down)]' : 'text-[var(--qd-up)]')}>
            {isAsk ? '压' : '托'} {wall.price.toFixed(priceDecimals)}
          </span>
          <span className="text-[var(--qd-text)] shrink-0">{formatCompactUsd(wall.notionalUsd)}</span>
          <span className="text-[var(--qd-text-muted)] shrink-0">
            ({isAsk ? '+' : ''}
            {wall.distancePct.toFixed(2)}%)
          </span>
          <span className={cn('font-sans truncate', wallStatusTone(wall))}>
            · {wall.statusLabel}
          </span>
          {wall.nearKeyLevel && (
            <span className="font-sans text-[var(--qd-accent)] shrink-0">
              · 近{wall.nearKeyLevel.label}
            </span>
          )}
        </button>
        {onCreateWallAlert && (
          <button
            type="button"
            onClick={() => onCreateWallAlert(wall.price, side)}
            aria-label={`在${isAsk ? '阻力墙' : '支撑墙'} ${wall.price.toFixed(priceDecimals)} 设触价提醒`}
            title={`在此${isAsk ? '阻力墙' : '支撑墙'}设触价提醒`}
            className="p-0.5 rounded text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer shrink-0"
          >
            <Bell className="h-3 w-3" />
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      data-testid="order-book-panel"
      className="flex flex-col flex-1 min-h-0 bg-[var(--qd-surface)] text-[var(--qd-text)]"
    >
      {/* Top Toolbar: Venue metadata (clean unboxed text) + Cadence/Pause/Refresh */}
      <div className="px-3 py-2 border-b border-[var(--qd-border)] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-1.5 text-[11px] text-[var(--qd-text-secondary)] truncate">
            <span className="font-semibold text-[var(--qd-text)] whitespace-nowrap">{symbol}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono truncate">{rawBook?.supported ? rawBook.venue : 'L2'}</span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <label className="inline-flex items-center shrink-0">
              <span className="sr-only">盘口刷新频率</span>
              <select
                data-testid="orderbook-cadence-select"
                aria-label="盘口刷新频率"
                value={String(pollCadenceMs)}
                onChange={(e) => {
                  const v = Number(e.target.value) as PollCadenceMs;
                  if (CADENCE_OPTIONS.some((o) => o.value === v)) setPollCadenceMs(v);
                }}
                className="qd-input-surface rounded-md px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums cursor-pointer"
              >
                {CADENCE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={String(opt.value)}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              data-testid="orderbook-pause-btn"
              onClick={() => setPaused((p) => !p)}
              aria-label={paused ? '恢复订单本刷新' : '暂停订单本刷新'}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--qd-border)] text-[10.5px] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-alt)] transition-colors whitespace-nowrap cursor-pointer"
            >
              {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
              <span>{paused ? '已暂停' : '暂停'}</span>
            </button>
            <button
              type="button"
              data-testid="orderbook-refresh-btn"
              onClick={() => void loadOrderBook(true)}
              aria-label="立即刷新盘口深度"
              className="p-1 rounded-md border border-[var(--qd-border)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-alt)] transition-colors cursor-pointer"
            >
              <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} />
            </button>
          </div>
        </div>

        {/* Control row: Spot/Futures + View Mode + Structural Tick Grouping */}
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1 min-w-0">
            {supportsFutures && !isPerpetualOnly && (
              <div
                className="inline-flex p-0.5 rounded-lg bg-[var(--qd-input-bg)] border border-[var(--qd-border)] shrink-0"
                role="group"
                aria-label="盘口市场类型"
              >
                <button
                  type="button"
                  onClick={() => setBookMarketType('SPOT')}
                  className={cn(
                    'px-1.5 py-0.5 text-[10.5px] rounded-md transition-colors whitespace-nowrap cursor-pointer',
                    bookMarketType === 'SPOT'
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] font-medium shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  现货
                </button>
                <button
                  type="button"
                  onClick={() => setBookMarketType('FUTURES')}
                  className={cn(
                    'px-1.5 py-0.5 text-[10.5px] rounded-md transition-colors whitespace-nowrap cursor-pointer',
                    bookMarketType === 'FUTURES'
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] font-medium shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  永续
                </button>
              </div>
            )}

            <div
              className="inline-flex p-0.5 rounded-lg bg-[var(--qd-input-bg)] border border-[var(--qd-border)] shrink-0"
              role="group"
              aria-label="盘口显示方向"
            >
              {(
                [
                  { id: 'BOTH', label: '双边' },
                  { id: 'BIDS', label: '买' },
                  { id: 'ASKS', label: '卖' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setViewMode(m.id)}
                  className={cn(
                    'px-1.5 py-0.5 text-[10.5px] rounded-md transition-colors whitespace-nowrap cursor-pointer',
                    viewMode === m.id
                      ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] font-medium shadow-xs'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <label className="inline-flex items-center shrink-0">
            <span className="sr-only">价格聚合步长</span>
            <select
              data-testid="orderbook-tick-select"
              aria-label="价格聚合步长"
              value={String(effectiveTickSize)}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v > 0) {
                  userPickedTickRef.current = true;
                  setSelectedTickSize(v);
                }
              }}
              className="qd-input-surface rounded-md px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums cursor-pointer"
            >
              {tickOptions.map((opt) => (
                <option key={opt} value={String(opt)}>
                  合并 {opt}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Main Content Area */}
      {loading && !rawBook ? (
        <div className="p-3 space-y-1.5 flex-1" data-testid="orderbook-loading">
          {Array.from({ length: 14 }).map((_, idx) => (
            <div
              key={idx}
              className="h-5 rounded bg-[var(--qd-surface-alt)] animate-pulse"
              style={{ opacity: 0.4 + ((idx % 4) * 0.12) }}
            />
          ))}
        </div>
      ) : rawBook && !rawBook.supported ? (
        <div
          data-testid="orderbook-unsupported"
          className="flex-1 p-4 flex flex-col justify-center items-start gap-3 text-xs text-[var(--qd-text-secondary)]"
        >
          <div className="font-semibold text-[var(--qd-text)]">
            {symbol} 暂无实时 Level-2 委托盘口
          </div>
          <p className="leading-relaxed text-[11.5px] text-[var(--qd-text-muted)]">
            {rawBook.reason ??
              '免费行情接口暂不支持该标的逐档挂单深度，系统不会生成本地模拟假盘口。'}
          </p>
          {onSwitchSymbol && (
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => onSwitchSymbol('BTC/USDT')}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-alt)] text-[var(--qd-text)] hover:border-[var(--qd-accent)] text-[11px] font-medium transition-colors cursor-pointer"
              >
                查看 BTC/USDT 实时订单本
              </button>
              <button
                type="button"
                onClick={() => onSwitchSymbol('ETH/USDT')}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--qd-border)] bg-[var(--qd-surface-alt)] text-[var(--qd-text)] hover:border-[var(--qd-accent)] text-[11px] font-medium transition-colors cursor-pointer"
              >
                查看 ETH/USDT
              </button>
            </div>
          )}
        </div>
      ) : fetchError && !displayProcessed ? (
        <div className="flex-1 p-4 flex flex-col justify-center items-start gap-2 text-xs">
          <div className="text-[var(--qd-down)] font-medium">{fetchError}</div>
          <button
            type="button"
            onClick={() => void loadOrderBook(true)}
            className="px-3 py-1.5 rounded-lg border border-[var(--qd-border)] text-[11px] hover:bg-[var(--qd-surface-alt)] cursor-pointer"
          >
            重新拉取盘口
          </button>
        </div>
      ) : displayProcessed && analysis ? (
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
          {/* Fixed-Geometry Stabilized Microstructure Summary (zero vertical bounce between polls) */}
          <div
            data-testid="orderbook-analysis-strip"
            className="px-3 py-2.5 border-b border-[var(--qd-border)] bg-[var(--qd-surface-alt)]/45 space-y-2 shrink-0"
          >
            {/* Row 1: Smoothed Regime + Quiet Metadata */}
            <div className="flex items-center justify-between gap-2 h-4">
              <span
                data-testid="orderbook-stable-regime"
                className={cn('text-xs font-semibold truncate', regimeColorClass)}
              >
                {displayInsight?.regimeLabel ?? analysis.biasLabel}
              </span>
              <span className="text-[10.5px] font-mono tabular-nums text-[var(--qd-text-muted)] shrink-0">
                {displayInsight?.pressureTrendLabel ?? '平滑分析'} · {formatTimeHms(rawBook?.updatedAtMs ?? Date.now())}
              </span>
            </div>

            {/* Row 2: Smoothed ±0.5% Band Dominance Bar */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums">
                <span className="text-[var(--qd-up)] font-medium">
                  ±0.5% 买 {smoothedBidShare.toFixed(0)}% ({formatCompactUsd(analysis.nearBandBidUsd)})
                </span>
                <span className="text-[var(--qd-down)] font-medium">
                  卖 {smoothedAskShare.toFixed(0)}% ({formatCompactUsd(analysis.nearBandAskUsd)})
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full overflow-hidden flex bg-[var(--qd-down)]/25">
                <div
                  className="h-full w-full bg-[var(--qd-up)] origin-left transition-transform duration-300"
                  style={{
                    transform: `scaleX(${Math.max(0.04, Math.min(0.96, smoothedBidShare / 100))})`,
                  }}
                />
              </div>
            </div>

            {/* Row 3: Fixed 2-slot Persistent Wall Monitor (anti-spoof persistence + absorption) */}
            <div className="pt-0.5 space-y-0.5 border-t border-[var(--qd-border)]/60">
              {renderWallSlot('ASK', displayInsight?.topAskWall ?? null)}
              {renderWallSlot('BID', displayInsight?.topBidWall ?? null)}
            </div>

            {/* Row 4: Fixed 2-line max Readout (prevents vertical layout jumping) */}
            <p
              data-testid="orderbook-actionable-readout"
              className="text-[10.5px] leading-[1.4] text-[var(--qd-text-secondary)] h-[30px] overflow-hidden line-clamp-2"
            >
              {displayInsight?.actionableReadout ?? analysis.summary}
            </p>
          </div>

          {/* Ladder Column Headers + Hover-Freeze Indicator */}
          <div className="grid grid-cols-3 items-center px-3 py-1.5 text-[10.5px] text-[var(--qd-text-muted)] border-b border-[var(--qd-border)] shrink-0">
            <span className="text-left flex items-center gap-1 min-w-0">
              <span className="truncate">价格 ({currency})</span>
              {hoverFrozen && (
                <span
                  data-testid="orderbook-hover-frozen"
                  className="inline-flex items-center gap-0.5 text-[9.5px] text-[var(--qd-accent)] shrink-0"
                >
                  <Lock className="h-2.5 w-2.5" />
                  定格
                </span>
              )}
            </span>
            <button
              type="button"
              data-testid="orderbook-metric-toggle"
              onClick={() => setDisplayMetric((d) => (d === 'QTY' ? 'USD' : 'QTY'))}
              className="text-right hover:text-[var(--qd-text)] transition-colors cursor-pointer whitespace-nowrap"
              title="点击切换显示单档美元金额 / 挂单数量"
            >
              {displayMetric === 'USD' ? '单档额($) ⇄' : '挂单量 ⇄'}
            </button>
            <span className="text-right whitespace-nowrap">
              {displayMetric === 'USD' ? '累计额($)' : '累计量'}
            </span>
          </div>

          {/* Calm Aggregated Ladder (auto-freezes on hover so prices never jump under cursor) */}
          <div
            onMouseEnter={handleLadderEnter}
            onMouseLeave={handleLadderLeave}
            className="flex flex-col shrink-0"
          >
            {/* Asks Ladder (Sell Orders) */}
            {(viewMode === 'BOTH' || viewMode === 'ASKS') && (
              <div data-testid="orderbook-asks-list">
                {displayProcessed.asks.map((row) => {
                  const wallKey = `ASK|${row.price.toFixed(priceDecimals)}`;
                  const wallMeta = displayInsight?.wallByKey[wallKey];
                  const levelMatch = matchKeyLevelToPrice(
                    row.price,
                    displayProcessed.tickSize,
                    keyLevels
                  );
                  const meaningfulDelta = isMeaningfulRowDelta(row);
                  const isVerifiedWall =
                    wallMeta &&
                    (wallMeta.status === 'VERIFIED_STICKY' ||
                      wallMeta.status === 'THICKENING' ||
                      wallMeta.status === 'ABSORBING');

                  return (
                    <button
                      key={`ask-${row.price}`}
                      type="button"
                      data-testid="orderbook-ask-row"
                      onClick={() => onSelectPrice(row.price, 'SELL')}
                      className="relative w-full h-[22px] grid grid-cols-3 items-center px-3 text-[11px] font-mono tabular-nums hover:bg-[var(--qd-surface-alt)] transition-colors cursor-pointer"
                      title={`点击以 ${row.price.toFixed(priceDecimals)} 预填限价单 · 单档 ${formatCompactUsd(row.notionalUsd)}${wallMeta ? ` · ${wallMeta.statusLabel}` : ''}`}
                    >
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-0 right-0 w-full bg-[var(--qd-down)]/12 origin-right transition-transform duration-200"
                        style={{ transform: `scaleX(${Math.max(0.02, row.depthRatio)})` }}
                      />
                      <span className="relative z-10 text-left text-[var(--qd-down)] font-medium flex items-center gap-1 min-w-0">
                        <span>{row.price.toFixed(priceDecimals)}</span>
                        {isVerifiedWall ? (
                          <span className="text-[9.5px] font-sans font-semibold text-amber-500 shrink-0">
                            稳压
                          </span>
                        ) : row.isWhaleWall ? (
                          <span className="text-[9.5px] font-sans text-[var(--qd-text-muted)] shrink-0">
                            新压
                          </span>
                        ) : null}
                        {levelMatch && (
                          <span className="text-[9.5px] font-sans text-[var(--qd-accent)] truncate">
                            {levelMatch.label}
                          </span>
                        )}
                      </span>
                      <span className="relative z-10 text-right text-[var(--qd-text)]">
                        {displayMetric === 'QTY'
                          ? formatCompactSize(row.quantity, qtyPrecision)
                          : formatCompactUsd(row.notionalUsd)}
                        {meaningfulDelta && (
                          <span
                            className={cn(
                              'ml-1 text-[9.5px]',
                              meaningfulDelta === 'ADD'
                                ? 'text-[var(--qd-down)]'
                                : 'text-[var(--qd-text-muted)]'
                            )}
                          >
                            {meaningfulDelta === 'ADD' ? '+' : '-'}
                          </span>
                        )}
                      </span>
                      <span className="relative z-10 text-right text-[var(--qd-text-secondary)]">
                        {displayMetric === 'QTY'
                          ? formatCompactSize(row.cumulativeQty, qtyPrecision)
                          : formatCompactUsd(row.cumulativeNotionalUsd)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Mid-Price & Spread Divider */}
            <div
              data-testid="orderbook-spread-bar"
              className="px-3 py-1.5 border-y border-[var(--qd-border)] bg-[var(--qd-surface-alt)]/65 flex items-center justify-between gap-2 font-mono tabular-nums shrink-0"
            >
              <div className="flex items-baseline gap-1.5">
                <span className={cn('text-sm font-semibold', regimeColorClass)}>
                  {analysis.midPrice.toFixed(precision)}
                </span>
                <span className="text-[10px] text-[var(--qd-text-muted)]">{currency}</span>
              </div>
              <div className="text-[10.5px] text-[var(--qd-text-muted)] whitespace-nowrap shrink-0">
                价差 {analysis.spreadBps.toFixed(1)}bp · 深度 {coveredRangeLabel}
              </div>
            </div>

            {/* Bids Ladder (Buy Orders) */}
            {(viewMode === 'BOTH' || viewMode === 'BIDS') && (
              <div data-testid="orderbook-bids-list">
                {displayProcessed.bids.map((row) => {
                  const wallKey = `BID|${row.price.toFixed(priceDecimals)}`;
                  const wallMeta = displayInsight?.wallByKey[wallKey];
                  const levelMatch = matchKeyLevelToPrice(
                    row.price,
                    displayProcessed.tickSize,
                    keyLevels
                  );
                  const meaningfulDelta = isMeaningfulRowDelta(row);
                  const isVerifiedWall =
                    wallMeta &&
                    (wallMeta.status === 'VERIFIED_STICKY' ||
                      wallMeta.status === 'THICKENING' ||
                      wallMeta.status === 'ABSORBING');

                  return (
                    <button
                      key={`bid-${row.price}`}
                      type="button"
                      data-testid="orderbook-bid-row"
                      onClick={() => onSelectPrice(row.price, 'BUY')}
                      className="relative w-full h-[22px] grid grid-cols-3 items-center px-3 text-[11px] font-mono tabular-nums hover:bg-[var(--qd-surface-alt)] transition-colors cursor-pointer"
                      title={`点击以 ${row.price.toFixed(priceDecimals)} 预填限价单 · 单档 ${formatCompactUsd(row.notionalUsd)}${wallMeta ? ` · ${wallMeta.statusLabel}` : ''}`}
                    >
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-0 right-0 w-full bg-[var(--qd-up)]/12 origin-right transition-transform duration-200"
                        style={{ transform: `scaleX(${Math.max(0.02, row.depthRatio)})` }}
                      />
                      <span className="relative z-10 text-left text-[var(--qd-up)] font-medium flex items-center gap-1 min-w-0">
                        <span>{row.price.toFixed(priceDecimals)}</span>
                        {isVerifiedWall ? (
                          <span className="text-[9.5px] font-sans font-semibold text-amber-500 shrink-0">
                            稳托
                          </span>
                        ) : row.isWhaleWall ? (
                          <span className="text-[9.5px] font-sans text-[var(--qd-text-muted)] shrink-0">
                            新托
                          </span>
                        ) : null}
                        {levelMatch && (
                          <span className="text-[9.5px] font-sans text-[var(--qd-accent)] truncate">
                            {levelMatch.label}
                          </span>
                        )}
                      </span>
                      <span className="relative z-10 text-right text-[var(--qd-text)]">
                        {displayMetric === 'QTY'
                          ? formatCompactSize(row.quantity, qtyPrecision)
                          : formatCompactUsd(row.notionalUsd)}
                        {meaningfulDelta && (
                          <span
                            className={cn(
                              'ml-1 text-[9.5px]',
                              meaningfulDelta === 'ADD'
                                ? 'text-[var(--qd-up)]'
                                : 'text-[var(--qd-text-muted)]'
                            )}
                          >
                            {meaningfulDelta === 'ADD' ? '+' : '-'}
                          </span>
                        )}
                      </span>
                      <span className="relative z-10 text-right text-[var(--qd-text-secondary)]">
                        {displayMetric === 'QTY'
                          ? formatCompactSize(row.cumulativeQty, qtyPrecision)
                          : formatCompactUsd(row.cumulativeNotionalUsd)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Honest Analytical Role Footer */}
          <div className="px-3 py-1.5 mt-auto border-t border-[var(--qd-border)] text-[10px] leading-snug text-[var(--qd-text-muted)]">
            移入盘口自动定格防误点 · 盘口不单判趋势，仅在 K 线关键位核验真实大单是否托底、被吃或撤单。
          </div>
        </div>
      ) : null}
    </div>
  );
}
