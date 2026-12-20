import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, Pause, Play, RefreshCw } from 'lucide-react';
import {
  buildTickSizeOptions,
  processOrderBook,
  type AggregatedOrderBookLevel,
  type LiveOrderBookResponse,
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
  /** Clicking a price row prefills Limit order price & switches to order ticket */
  onSelectPrice: (price: number, side: 'BUY' | 'SELL') => void;
  /** Quick price alert creation on a detected resting liquidity wall */
  onCreateWallAlert?: (price: number, side: 'BID' | 'ASK') => void;
  /** Optional shortcut to switch symbol (used in unsupported equity empty state) */
  onSwitchSymbol?: (nextSymbol: SymbolId) => void;
}

type BookViewMode = 'BOTH' | 'BIDS' | 'ASKS';
type DisplayMetric = 'QTY' | 'USD';

const POLL_INTERVAL_MS = 1600;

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

function formatSignedUsd(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 100) return '$0';
  const prefix = val > 0 ? '+' : '';
  return `${prefix}${formatCompactUsd(val)}`;
}

function formatTimeHms(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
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
  onSelectPrice,
  onCreateWallAlert,
  onSwitchSymbol,
}: OrderBookPanelProps) {
  const [bookMarketType, setBookMarketType] = useState<MarketType>(
    isPerpetualOnly ? 'FUTURES' : marketType
  );
  const [viewMode, setViewMode] = useState<BookViewMode>('BOTH');
  const [displayMetric, setDisplayMetric] = useState<DisplayMetric>('QTY');
  const [paused, setPaused] = useState(false);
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

  const [selectedTickSize, setSelectedTickSize] = useState<number>(() => tickOptions[1] ?? tickOptions[0] ?? 0.1);

  // Reset tick size cleanly whenever symbol changes
  useEffect(() => {
    const opts = buildTickSizeOptions(currentPrice, precision);
    setSelectedTickSize(opts[1] ?? opts[0] ?? 0.1);
  }, [symbol, precision]);

  const effectiveTickSize = useMemo(() => {
    if (tickOptions.some((o) => Math.abs(o - selectedTickSize) < 1e-10)) {
      return selectedTickSize;
    }
    return tickOptions[1] ?? tickOptions[0] ?? 0.1;
  }, [tickOptions, selectedTickSize]);

  // Previous processed snapshot for dynamic ADD / PULL delta detection
  const prevSnapshotRef = useRef<{
    symbol: string;
    marketType: MarketType;
    tickSize: number;
    asks: AggregatedOrderBookLevel[];
    bids: AggregatedOrderBookLevel[];
    nearBandBidUsd?: number;
    nearBandAskUsd?: number;
  } | null>(null);

  const [prevForCalc, setPrevForCalc] = useState<{
    asks: AggregatedOrderBookLevel[];
    bids: AggregatedOrderBookLevel[];
    nearBandBidUsd?: number;
    nearBandAskUsd?: number;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);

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
          limit: '50',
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

        // Snapshot previous processed levels before updating rawBook so delta highlights real tick changes
        const prev = prevSnapshotRef.current;
        if (
          prev &&
          prev.symbol === symbol &&
          prev.marketType === bookMarketType &&
          Math.abs(prev.tickSize - effectiveTickSize) < 1e-10
        ) {
          setPrevForCalc({
            asks: prev.asks,
            bids: prev.bids,
            nearBandBidUsd: prev.nearBandBidUsd,
            nearBandAskUsd: prev.nearBandAskUsd,
          });
        } else {
          setPrevForCalc(null);
        }

        setRawBook(data);
        setFetchError(null);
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
    [symbol, bookMarketType, effectiveTickSize]
  );

  // Reset loading state on symbol or marketType change and fetch immediately
  useEffect(() => {
    setLoading(true);
    setRawBook(null);
    setPrevForCalc(null);
    prevSnapshotRef.current = null;
    void loadOrderBook(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [symbol, bookMarketType]);

  // Dynamic live polling loop (1.6s) when unpaused
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadOrderBook(false);
      }
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [paused, loadOrderBook]);

  const maxLevelsPerSide = viewMode === 'BOTH' ? 11 : 22;

  const processed = useMemo(() => {
    if (!rawBook || !rawBook.supported) return null;
    return processOrderBook({
      asks: rawBook.asks,
      bids: rawBook.bids,
      tickSize: effectiveTickSize,
      maxLevels: maxLevelsPerSide,
      prevAsks: prevForCalc?.asks,
      prevBids: prevForCalc?.bids,
      prevBandBidUsd: prevForCalc?.nearBandBidUsd,
      prevBandAskUsd: prevForCalc?.nearBandAskUsd,
    });
  }, [rawBook, effectiveTickSize, maxLevelsPerSide, prevForCalc]);

  // Persist latest processed snapshot for next poll tick delta calculation
  useEffect(() => {
    if (!processed) return;
    prevSnapshotRef.current = {
      symbol,
      marketType: bookMarketType,
      tickSize: effectiveTickSize,
      asks: processed.asks,
      bids: processed.bids,
      nearBandBidUsd: processed.analysis?.nearBandBidUsd,
      nearBandAskUsd: processed.analysis?.nearBandAskUsd,
    };
  }, [processed, symbol, bookMarketType, effectiveTickSize]);

  const analysis = processed?.analysis ?? null;
  const priceDecimals = processed?.tickDecimals ?? precision;

  const biasColorClass =
    analysis?.bias === 'STRONG_BUY_PRESSURE' || analysis?.bias === 'MILD_BUY_PRESSURE'
      ? 'text-[var(--qd-up)]'
      : analysis?.bias === 'STRONG_SELL_PRESSURE' || analysis?.bias === 'MILD_SELL_PRESSURE'
        ? 'text-[var(--qd-down)]'
        : 'text-[var(--qd-text)]';

  return (
    <div
      data-testid="order-book-panel"
      className="flex flex-col flex-1 min-h-0 bg-[var(--qd-surface)] text-[var(--qd-text)]"
    >
      {/* Top Toolbar: Venue metadata (clean text, zero pill clutter) + Market/Grouping/Live controls */}
      <div className="px-3 py-2 border-b border-[var(--qd-border)] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-1.5 text-[11px] text-[var(--qd-text-secondary)] truncate">
            <span className="font-semibold text-[var(--qd-text)] truncate">{symbol}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">
              {rawBook?.supported ? rawBook.venue : 'L2'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{bookMarketType === 'FUTURES' ? '永续盘口' : '现货盘口'}</span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="orderbook-pause-btn"
              onClick={() => setPaused((p) => !p)}
              aria-label={paused ? '恢复订单本动态刷新' : '暂停订单本动态刷新'}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--qd-border)] text-[11px] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-alt)] transition-colors whitespace-nowrap cursor-pointer"
            >
              {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
              <span>{paused ? '已暂停' : '动态'}</span>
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

        {/* Control row: Spot/Futures + View Mode + Tick Size Grouping (strict single-line, zero wrap) */}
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
                if (Number.isFinite(v) && v > 0) setSelectedTickSize(v);
              }}
              className="qd-input-surface rounded-md px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums cursor-pointer"
            >
              {tickOptions.map((opt) => (
                <option key={opt} value={String(opt)}>
                  步长 {opt}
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
      ) : fetchError && !processed ? (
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
      ) : processed && analysis ? (
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
          {/* Dynamic Microstructure & Trend Analysis Header */}
          <div
            data-testid="orderbook-analysis-strip"
            className="px-3 py-2.5 border-b border-[var(--qd-border)] bg-[var(--qd-surface-alt)]/45 space-y-2 shrink-0"
          >
            <div className="flex items-center justify-between gap-2">
              <span className={cn('text-xs font-semibold', biasColorClass)}>
                {analysis.biasLabel}
              </span>
              <span className="text-[10.5px] font-mono tabular-nums text-[var(--qd-text-muted)]">
                更新 {formatTimeHms(rawBook?.updatedAtMs ?? Date.now())}
              </span>
            </div>

            {/* Buy vs Sell Dominance Bar */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums">
                <span className="text-[var(--qd-up)] font-medium">
                  买盘 {analysis.bidSharePct.toFixed(1)}% ({formatCompactUsd(analysis.totalBidNotionalUsd)})
                </span>
                <span className="text-[var(--qd-down)] font-medium">
                  卖盘 {analysis.askSharePct.toFixed(1)}% ({formatCompactUsd(analysis.totalAskNotionalUsd)})
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full overflow-hidden flex bg-[var(--qd-down)]/25">
                <div
                  className="h-full bg-[var(--qd-up)] transition-all duration-300"
                  style={{ width: `${Math.max(4, Math.min(96, analysis.bidSharePct))}%` }}
                />
              </div>
            </div>

            {/* 3-Metric Microstructure Grid */}
            <div className="grid grid-cols-3 gap-2 pt-0.5 text-[10.5px] font-mono tabular-nums">
              <div>
                <div className="text-[var(--qd-text-muted)] font-sans">前5档失衡</div>
                <div
                  className={cn(
                    'font-semibold',
                    analysis.obiTop5 > 0.08
                      ? 'text-[var(--qd-up)]'
                      : analysis.obiTop5 < -0.08
                        ? 'text-[var(--qd-down)]'
                        : 'text-[var(--qd-text)]'
                  )}
                >
                  {analysis.obiTop5 >= 0 ? '+' : ''}
                  {(analysis.obiTop5 * 100).toFixed(0)}%
                </div>
              </div>
              <div>
                <div className="text-[var(--qd-text-muted)] font-sans">前20档失衡</div>
                <div
                  className={cn(
                    'font-semibold',
                    analysis.obiTop20 > 0.08
                      ? 'text-[var(--qd-up)]'
                      : analysis.obiTop20 < -0.08
                        ? 'text-[var(--qd-down)]'
                        : 'text-[var(--qd-text)]'
                  )}
                >
                  {analysis.obiTop20 >= 0 ? '+' : ''}
                  {(analysis.obiTop20 * 100).toFixed(0)}%
                </div>
              </div>
              <div>
                <div className="text-[var(--qd-text-muted)] font-sans">近端挂单净变</div>
                <div
                  className={cn(
                    'font-semibold',
                    analysis.netFlowDeltaUsd > 500
                      ? 'text-[var(--qd-up)]'
                      : analysis.netFlowDeltaUsd < -500
                        ? 'text-[var(--qd-down)]'
                        : 'text-[var(--qd-text-secondary)]'
                  )}
                >
                  {formatSignedUsd(analysis.netFlowDeltaUsd)}
                </div>
              </div>
            </div>

            {/* Plain-language Summary */}
            <p className="text-[11px] leading-relaxed text-[var(--qd-text-secondary)]">
              {analysis.summary}
            </p>

            {/* Detected Resting Whale Walls (clickable to prefill or set alert) */}
            {(analysis.bidWalls.length > 0 || analysis.askWalls.length > 0) && (
              <div className="space-y-1 pt-0.5">
                {analysis.askWalls.slice(0, 1).map((wall) => (
                  <div
                    key={`ask-wall-${wall.price}`}
                    className="flex items-center justify-between gap-1.5 text-[10.5px] font-mono tabular-nums"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectPrice(wall.price, 'SELL')}
                      className="text-left text-[var(--qd-down)] hover:underline truncate cursor-pointer"
                      title="点击带入限价委托价格"
                    >
                      压单阻力 {wall.price.toFixed(priceDecimals)} · {formatCompactUsd(wall.notionalUsd)} (+
                      {Math.abs(wall.distancePct).toFixed(2)}%)
                    </button>
                    {onCreateWallAlert && (
                      <button
                        type="button"
                        onClick={() => onCreateWallAlert(wall.price, 'ASK')}
                        aria-label={`在阻力墙 ${wall.price.toFixed(priceDecimals)} 设触价提醒`}
                        title="在此压单墙设触价提醒"
                        className="p-0.5 rounded text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer shrink-0"
                      >
                        <Bell className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
                {analysis.bidWalls.slice(0, 1).map((wall) => (
                  <div
                    key={`bid-wall-${wall.price}`}
                    className="flex items-center justify-between gap-1.5 text-[10.5px] font-mono tabular-nums"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectPrice(wall.price, 'BUY')}
                      className="text-left text-[var(--qd-up)] hover:underline truncate cursor-pointer"
                      title="点击带入限价委托价格"
                    >
                      托单支撑 {wall.price.toFixed(priceDecimals)} · {formatCompactUsd(wall.notionalUsd)} (
                      {wall.distancePct.toFixed(2)}%)
                    </button>
                    {onCreateWallAlert && (
                      <button
                        type="button"
                        onClick={() => onCreateWallAlert(wall.price, 'BID')}
                        aria-label={`在支撑墙 ${wall.price.toFixed(priceDecimals)} 设触价提醒`}
                        title="在此托单墙设触价提醒"
                        className="p-0.5 rounded text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] cursor-pointer shrink-0"
                      >
                        <Bell className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Ladder Column Headers (click size column to toggle QTY / USD) */}
          <div className="grid grid-cols-3 px-3 py-1.5 text-[10.5px] text-[var(--qd-text-muted)] border-b border-[var(--qd-border)] shrink-0">
            <span className="text-left">价格 ({currency})</span>
            <button
              type="button"
              data-testid="orderbook-metric-toggle"
              onClick={() => setDisplayMetric((d) => (d === 'QTY' ? 'USD' : 'QTY'))}
              className="text-right hover:text-[var(--qd-text)] transition-colors cursor-pointer"
              title="点击切换显示挂单数量 / 美元金额"
            >
              {displayMetric === 'QTY' ? '挂单量 ⇄' : '单档额($) ⇄'}
            </button>
            <span className="text-right">
              {displayMetric === 'QTY' ? '累计量' : '累计额($)'}
            </span>
          </div>

          {/* Asks Ladder (Sell Orders) */}
          {(viewMode === 'BOTH' || viewMode === 'ASKS') && (
            <div className="divide-y divide-transparent" data-testid="orderbook-asks-list">
              {processed.asks.map((row) => (
                <button
                  key={`ask-${row.price}`}
                  type="button"
                  data-testid="orderbook-ask-row"
                  onClick={() => onSelectPrice(row.price, 'SELL')}
                  className={cn(
                    'relative w-full grid grid-cols-3 items-center px-3 py-[3px] text-[11px] font-mono tabular-nums hover:bg-[var(--qd-surface-alt)] transition-colors cursor-pointer',
                    row.deltaState === 'ADD' && 'bg-[var(--qd-down)]/10',
                    row.deltaState === 'PULL' && 'opacity-80'
                  )}
                  title={`点击以 ${row.price.toFixed(priceDecimals)} 预填限价单 · 单档 ${formatCompactUsd(row.notionalUsd)}`}
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-0 bg-[var(--qd-down)]/14 transition-all duration-200"
                    style={{ width: `${Math.max(2, Math.round(row.depthRatio * 100))}%` }}
                  />
                  <span className="relative z-10 text-left text-[var(--qd-down)] font-medium flex items-center gap-1">
                    <span>{row.price.toFixed(priceDecimals)}</span>
                    {row.isWhaleWall && (
                      <span className="text-[9.5px] font-sans font-semibold text-amber-500">
                        压
                      </span>
                    )}
                  </span>
                  <span className="relative z-10 text-right text-[var(--qd-text)]">
                    {displayMetric === 'QTY'
                      ? formatCompactSize(row.quantity, qtyPrecision)
                      : formatCompactUsd(row.notionalUsd)}
                    {row.deltaState !== 'FLAT' && (
                      <span
                        className={cn(
                          'ml-1 text-[9px]',
                          row.deltaState === 'ADD'
                            ? 'text-[var(--qd-down)]'
                            : 'text-[var(--qd-text-muted)]'
                        )}
                      >
                        {row.deltaState === 'ADD' ? '▲' : '▼'}
                      </span>
                    )}
                  </span>
                  <span className="relative z-10 text-right text-[var(--qd-text-secondary)]">
                    {displayMetric === 'QTY'
                      ? formatCompactSize(row.cumulativeQty, qtyPrecision)
                      : formatCompactUsd(row.cumulativeNotionalUsd)}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Mid-Price & Spread Divider */}
          <div
            data-testid="orderbook-spread-bar"
            className="px-3 py-1.5 border-y border-[var(--qd-border)] bg-[var(--qd-surface-alt)]/65 flex items-center justify-between gap-2 font-mono tabular-nums shrink-0"
          >
            <div className="flex items-baseline gap-1.5">
              <span className={cn('text-sm font-semibold', biasColorClass)}>
                {analysis.midPrice.toFixed(precision)}
              </span>
              <span className="text-[10px] text-[var(--qd-text-muted)]">{currency}</span>
            </div>
            <div className="text-[10.5px] text-[var(--qd-text-muted)]">
              价差 {analysis.spreadAbs.toFixed(precision)} ({analysis.spreadBps.toFixed(2)} bps)
            </div>
          </div>

          {/* Bids Ladder (Buy Orders) */}
          {(viewMode === 'BOTH' || viewMode === 'BIDS') && (
            <div className="divide-y divide-transparent" data-testid="orderbook-bids-list">
              {processed.bids.map((row) => (
                <button
                  key={`bid-${row.price}`}
                  type="button"
                  data-testid="orderbook-bid-row"
                  onClick={() => onSelectPrice(row.price, 'BUY')}
                  className={cn(
                    'relative w-full grid grid-cols-3 items-center px-3 py-[3px] text-[11px] font-mono tabular-nums hover:bg-[var(--qd-surface-alt)] transition-colors cursor-pointer',
                    row.deltaState === 'ADD' && 'bg-[var(--qd-up)]/10',
                    row.deltaState === 'PULL' && 'opacity-80'
                  )}
                  title={`点击以 ${row.price.toFixed(priceDecimals)} 预填限价单 · 单档 ${formatCompactUsd(row.notionalUsd)}`}
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-0 bg-[var(--qd-up)]/14 transition-all duration-200"
                    style={{ width: `${Math.max(2, Math.round(row.depthRatio * 100))}%` }}
                  />
                  <span className="relative z-10 text-left text-[var(--qd-up)] font-medium flex items-center gap-1">
                    <span>{row.price.toFixed(priceDecimals)}</span>
                    {row.isWhaleWall && (
                      <span className="text-[9.5px] font-sans font-semibold text-amber-500">
                        托
                      </span>
                    )}
                  </span>
                  <span className="relative z-10 text-right text-[var(--qd-text)]">
                    {displayMetric === 'QTY'
                      ? formatCompactSize(row.quantity, qtyPrecision)
                      : formatCompactUsd(row.notionalUsd)}
                    {row.deltaState !== 'FLAT' && (
                      <span
                        className={cn(
                          'ml-1 text-[9px]',
                          row.deltaState === 'ADD'
                            ? 'text-[var(--qd-up)]'
                            : 'text-[var(--qd-text-muted)]'
                        )}
                      >
                        {row.deltaState === 'ADD' ? '▲' : '▼'}
                      </span>
                    )}
                  </span>
                  <span className="relative z-10 text-right text-[var(--qd-text-secondary)]">
                    {displayMetric === 'QTY'
                      ? formatCompactSize(row.cumulativeQty, qtyPrecision)
                      : formatCompactUsd(row.cumulativeNotionalUsd)}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Microstructure Caution Footer */}
          <div className="px-3 py-2 mt-auto border-t border-[var(--qd-border)] text-[10px] leading-relaxed text-[var(--qd-text-muted)]">
            点击任意价格行可直接预填限价单 · ▲/▼ 表示相邻周期挂单增减。{analysis.caution}
          </div>
        </div>
      ) : null}
    </div>
  );
}
