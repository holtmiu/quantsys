import { useEffect, useMemo, useRef, useState } from 'react';
import { Globe, Loader2, Plus, Search, Star, X } from 'lucide-react';
import { ASSET_CLASS_LABELS, type SymbolMeta } from '../quant/marketGenerator';
import { searchSymbols } from '../quant/symbolSearch';
import type {
  AssetClass,
  MarketSearchHit,
  MarketTicker,
  PositionRecord,
  SymbolId,
} from '../quant/types';

interface SymbolQuickSwitcherProps {
  open: boolean;
  activeSymbol: SymbolId;
  catalogSymbols: SymbolMeta[];
  tickers: Record<SymbolId, MarketTicker>;
  positions: PositionRecord[];
  favorites: SymbolId[];
  recentSymbols: SymbolId[];
  onSelectSymbol: (symbol: SymbolId) => void;
  onSelectRemoteHit: (hit: MarketSearchHit) => void;
  onToggleFavorite: (symbol: SymbolId) => void;
  onClose: () => void;
}

const FILTER_TABS: Array<{ id: 'ALL' | 'FAVORITES' | AssetClass; label: string }> = [
  { id: 'ALL', label: '全部标的' },
  { id: 'FAVORITES', label: '我的自选' },
  { id: 'CRYPTO', label: '加密市场' },
  { id: 'US_HK_EQUITY', label: '美港股' },
  { id: 'CN_ASHARE_FUTURES', label: 'A股与期货' },
];

type UnifiedRow =
  | { kind: 'local'; item: SymbolMeta }
  | { kind: 'remote'; hit: MarketSearchHit };

const PROVIDER_BADGE: Record<MarketSearchHit['provider'], string> = {
  eastmoney: '东方财富 API',
  yahoo: 'Yahoo API',
  binance: 'Binance API',
  local: '本地',
};

export function SymbolQuickSwitcher({
  open,
  activeSymbol,
  catalogSymbols,
  tickers,
  positions,
  favorites,
  recentSymbols,
  onSelectSymbol,
  onSelectRemoteHit,
  onToggleFavorite,
  onClose,
}: SymbolQuickSwitcherProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'FAVORITES' | AssetClass>('ALL');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [remoteHits, setRemoteHits] = useState<MarketSearchHit[]>([]);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const localResults = useMemo(() => {
    return searchSymbols({
      query,
      assetFilter: filter,
      favorites,
      recent: recentSymbols,
      catalog: catalogSymbols,
    });
  }, [query, filter, favorites, recentSymbols, catalogSymbols]);

  // Live debounced global market search via /api/market/search (EastMoney + Yahoo + Binance)
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed || filter === 'FAVORITES') {
      setRemoteHits([]);
      setSearchingRemote(false);
      return;
    }

    const controller = new AbortController();
    setSearchingRemote(true);

    const timer = window.setTimeout(() => {
      const assetParam = filter === 'ALL' ? 'ALL' : filter;
      fetch(
        `/api/market/search?q=${encodeURIComponent(trimmed)}&assetClass=${encodeURIComponent(assetParam)}`,
        { signal: controller.signal }
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { hits?: MarketSearchHit[] } | null) => {
          if (controller.signal.aborted) return;
          setRemoteHits(Array.isArray(data?.hits) ? data.hits : []);
          setSearchingRemote(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setRemoteHits([]);
            setSearchingRemote(false);
          }
        });
    }, 200);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, filter]);

  const rows: UnifiedRow[] = useMemo(() => {
    const localSet = new Set(localResults.map((i) => i.symbol));
    const list: UnifiedRow[] = localResults.map((item) => ({ kind: 'local', item }));
    for (const hit of remoteHits) {
      if (!localSet.has(hit.symbol)) {
        list.push({ kind: 'remote', hit });
      }
    }
    return list;
  }, [localResults, remoteHits]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setFilter('ALL');
      setHighlightIdx(0);
      setRemoteHits([]);
      setSearchingRemote(false);
      const timer = window.setTimeout(() => {
        inputRef.current?.focus();
      }, 20);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    setHighlightIdx((prev) => (rows.length === 0 ? 0 : Math.min(prev, rows.length - 1)));
  }, [rows.length]);

  if (!open) return null;

  const selectRow = (row: UnifiedRow) => {
    if (row.kind === 'local') {
      onSelectSymbol(row.item.symbol);
    } else {
      onSelectRemoteHit(row.hit);
    }
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (rows.length > 0) {
        setHighlightIdx((prev) => (prev + 1) % rows.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows.length > 0) {
        setHighlightIdx((prev) => (prev - 1 + rows.length) % rows.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = rows[highlightIdx];
      if (target) {
        selectRow(target);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-black/70 backdrop-blur-[2px] pt-[10vh] px-4"
      role="dialog"
      aria-modal="true"
      aria-label="标的快速搜索与切换"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="w-full max-w-2xl rounded-md border border-[#272D3B] bg-[#0D1017] shadow-2xl overflow-hidden flex flex-col">
        {/* Search Input Header */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[#1D222D]">
          {searchingRemote ? (
            <Loader2 className="h-4 w-4 text-sky-400 animate-spin shrink-0" />
          ) : (
            <Search className="h-4 w-4 text-sky-400 shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlightIdx(0);
            }}
            placeholder="全市场实时搜索：输入 苹果、谷歌、小米、AAPL、TSLA、DOGE、币安..."
            aria-label="搜索交易标的"
            className="flex-1 bg-transparent text-sm text-white placeholder:text-neutral-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setRemoteHits([]);
                inputRef.current?.focus();
              }}
              aria-label="清空搜索关键词"
              className="text-neutral-500 hover:text-neutral-200 p-1"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭标的搜索窗口"
            className="px-2 py-1 rounded border border-[#262B38] text-[11px] font-mono text-neutral-400 hover:text-white transition-colors"
          >
            Esc
          </button>
        </div>

        {/* Category Filter Tabs */}
        <div
          className="flex items-center justify-between gap-2 px-4 py-2 border-b border-[#181C26] bg-[#0A0C12] overflow-x-auto"
          role="tablist"
          aria-label="快速切换资产分类"
        >
          <div className="flex items-center gap-1">
            {FILTER_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={filter === tab.id}
                onClick={() => {
                  setFilter(tab.id);
                  setHighlightIdx(0);
                }}
                className={`px-2.5 py-1 rounded text-xs transition-colors whitespace-nowrap shrink-0 ${
                  filter === tab.id
                    ? 'bg-[#2563EB] text-white font-medium'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {tab.label}
                {tab.id === 'FAVORITES' ? ` (${favorites.length})` : ''}
              </button>
            ))}
          </div>
          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-neutral-500 whitespace-nowrap shrink-0">
            <Globe className="h-3 w-3 text-sky-400" />
            <span>已接入东方财富 / Yahoo / Binance 实时标的库</span>
          </span>
        </div>

        {/* Results List */}
        <div className="max-h-[410px] overflow-y-auto divide-y divide-[#161923]">
          {rows.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-neutral-500">
              {searchingRemote
                ? `正在从全市场行情 API 检索「${query}」...`
                : `未找到匹配「${query || '自选'}」的标的，可尝试输入股票代码（如 1810、002594、TSLA）或中文名称。`}
            </div>
          ) : (
            rows.map((row, idx) => {
              const isHighlighted = idx === highlightIdx;
              const isFirstRemote =
                row.kind === 'remote' && (idx === 0 || rows[idx - 1]?.kind === 'local');

              if (row.kind === 'local') {
                const { item } = row;
                const ticker = tickers[item.symbol];
                const price = ticker?.price ?? item.basePrice;
                const change = ticker?.change24hPct ?? 0;
                const isFav = favorites.includes(item.symbol);
                const isCurrent = item.symbol === activeSymbol;
                const hasPos = positions.some((p) => p.symbol === item.symbol);

                return (
                  <div
                    key={`local-${item.symbol}`}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    className={`flex items-center justify-between gap-3 px-4 py-2.5 transition-colors ${
                      isHighlighted ? 'bg-[#181E2B]' : 'hover:bg-[#131720]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectRow(row)}
                      className="flex-1 flex items-center justify-between gap-4 text-left min-w-0"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-white">
                            {item.symbol}
                          </span>
                          <span className="text-xs text-neutral-300 truncate">{item.name}</span>
                          {isCurrent && (
                            <span className="text-[11px] text-sky-400 font-medium shrink-0">
                              当前图表
                            </span>
                          )}
                          {hasPos && (
                            <span className="text-[11px] text-[#0ECB81] font-medium shrink-0">
                              持仓中
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-neutral-500 mt-0.5 flex items-center gap-1.5">
                          <span>{ASSET_CLASS_LABELS[item.assetClass]}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono uppercase">{item.defaultVenue}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{item.settlementRule}</span>
                        </div>
                      </div>

                      <div className="text-right font-mono tabular-nums shrink-0">
                        <div className="text-xs font-semibold text-white">
                          {price.toLocaleString('en-US', {
                            minimumFractionDigits: item.precision,
                            maximumFractionDigits: item.precision,
                          })}{' '}
                          <span className="text-[10px] font-normal text-neutral-500">
                            {item.currency}
                          </span>
                        </div>
                        <div
                          className={`text-[11px] ${change >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}
                        >
                          {change >= 0 ? '+' : ''}
                          {change.toFixed(2)}%
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleFavorite(item.symbol)}
                      aria-label={isFav ? `取消收藏 ${item.symbol}` : `收藏 ${item.symbol} 到自选`}
                      title={isFav ? '移出自选快捷栏' : '加入自选快捷栏'}
                      className={`p-1.5 rounded transition-colors shrink-0 ${
                        isFav
                          ? 'text-amber-400 hover:bg-amber-500/10'
                          : 'text-neutral-600 hover:text-neutral-300 hover:bg-[#1E2330]'
                      }`}
                    >
                      <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-amber-400' : ''}`} />
                    </button>
                  </div>
                );
              }

              const { hit } = row;
              return (
                <div key={`remote-${hit.symbol}`}>
                  {isFirstRemote && (
                    <div className="px-4 py-1.5 bg-[#0A0D14] text-[11px] text-sky-400/90 flex items-center justify-between">
                      <span>全市场实时检索结果（点击即加入盯盘并拉取实盘 K 线）</span>
                      {searchingRemote && <span className="text-neutral-500">同步中...</span>}
                    </div>
                  )}
                  <div
                    onMouseEnter={() => setHighlightIdx(idx)}
                    className={`flex items-center justify-between gap-3 px-4 py-2.5 transition-colors ${
                      isHighlighted ? 'bg-[#181E2B]' : 'hover:bg-[#131720]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectRow(row)}
                      className="flex-1 flex items-center justify-between gap-4 text-left min-w-0"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-white">
                            {hit.symbol}
                          </span>
                          <span className="text-xs text-neutral-200 truncate">{hit.name}</span>
                          {hit.marketType === 'FUTURES' || hit.supportsShort ? (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold shrink-0">
                              合约·可做多做空
                            </span>
                          ) : (
                            <span className="text-[10px] font-mono text-sky-400/90 shrink-0">
                              {PROVIDER_BADGE[hit.provider]}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-neutral-500 mt-0.5 flex items-center gap-1.5">
                          <span>{hit.exchangeLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono uppercase">{hit.defaultVenue}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{hit.currency}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{hit.settlementRule}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        {hit.livePrice !== undefined && (
                          <div className="text-right font-mono tabular-nums">
                            <div className="text-xs font-semibold text-white">
                              {hit.livePrice.toLocaleString('en-US', {
                                minimumFractionDigits: hit.precision,
                                maximumFractionDigits: hit.precision,
                              })}
                            </div>
                            {hit.changePct !== undefined && (
                              <div
                                className={`text-[11px] ${hit.changePct >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}
                              >
                                {hit.changePct >= 0 ? '+' : ''}
                                {hit.changePct.toFixed(2)}%
                              </div>
                            )}
                          </div>
                        )}
                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-500/40 bg-sky-500/10 text-[11px] text-sky-300 font-medium whitespace-nowrap">
                          <Plus className="h-3 w-3" />
                          <span>盯盘</span>
                        </span>
                      </div>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Keyboard Hint Footer */}
        <div className="px-4 py-2 border-t border-[#181C26] bg-[#0A0C12] flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500 font-mono">
          <div className="flex items-center gap-3">
            <span>↑↓ 选择</span>
            <span>Enter 立即切换/加入盯盘</span>
            <span>[ / ] 前后切换</span>
          </div>
          <div className="flex items-center gap-3">
            <span>F 沉浸全屏</span>
            <span>1-6 切换周期</span>
          </div>
        </div>
      </div>
    </div>
  );
}
