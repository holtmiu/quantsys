import {
  Brush,
  ChevronLeft,
  ChevronRight,
  Minimize2,
  Newspaper,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { TradingViewChart } from './TradingViewChart';
import { ALL_TIMEFRAMES, getSymbolMeta } from '../quant/marketGenerator';
import type {
  AnchoredSentimentEvent,
  AnchoredTradeFill,
  BacktestResult,
  Candle,
  ChartAiModelPreset,
  ChartAiPriceLevel,
  ChartIndicatorId,
  ChartQuickOrderIntent,
  ChartSelectedRegion,
  ExecutionMode,
  MarketTicker,
  MarketType,
  MaStrategyConfig,
  OrderRecord,
  SymbolId,
  Timeframe,
} from '../quant/types';

interface ImmersiveChartOverlayProps {
  activeSymbol: SymbolId;
  activeTimeframe: Timeframe;
  tickers: Record<SymbolId, MarketTicker>;
  candles: Candle[];
  backtestPreview: BacktestResult;
  strategyConfig: MaStrategyConfig;
  sentimentEvents: AnchoredSentimentEvent[];
  positionCostPrice?: number | null;
  positionQty?: number | null;
  positionFills?: AnchoredTradeFill[];
  positionCostSource?: 'EXCHANGE_TRADES' | 'MANUAL' | 'PAPER' | 'UNAVAILABLE';
  takeProfitPrice?: number | null;
  stopLossPrice?: number | null;
  openOrders?: OrderRecord[];
  marketType?: MarketType;
  executionMode?: ExecutionMode;
  defaultOrderQty?: number;
  hasActivePosition?: boolean;
  activePositionSide?: 'LONG' | 'SHORT' | null;
  onChartQuickOrder?: (intent: ChartQuickOrderIntent) => void;
  favorites: SymbolId[];
  activeIndicators: ChartIndicatorId[];
  showMaLines: boolean;
  showMarkers: boolean;
  showIctLayer: boolean;
  showSentimentLayer: boolean;
  brushMode: boolean;
  selectedRegion: ChartSelectedRegion | null;
  aiPluginOpen: boolean;
  modelPreset: ChartAiModelPreset;
  externalPrompt?: { id: string; text: string } | null;
  selectedEventId: string | null;
  inspectedCandleTime: number | null;
  pinnedPriceLevel: ChartAiPriceLevel | null;
  onSelectSymbol: (s: SymbolId) => void;
  onCycleSymbol: (dir: 'prev' | 'next') => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onOpenIndicators: () => void;
  onToggleBrushMode: () => void;
  onSelectRegion: (region: ChartSelectedRegion | null) => void;
  onExitBrushMode: () => void;
  onChangeModelPreset: (preset: ChartAiModelPreset) => void;
  onToggleAiPlugin: () => void;
  onSelectEvent: (id: string | null) => void;
  onInspectCandle: (time: number | null) => void;
  onAskAboutCandle: (time: number) => void;
  onPinPriceLevel: (level: ChartAiPriceLevel | null) => void;
  onOpenQuickSwitcher: () => void;
  onAnalyzeEventAndExit: (ev: AnchoredSentimentEvent) => void;
  onExit: () => void;
}

const TIMEFRAMES: Timeframe[] = ALL_TIMEFRAMES;

export function ImmersiveChartOverlay({
  activeSymbol,
  activeTimeframe,
  tickers,
  candles,
  backtestPreview,
  strategyConfig,
  sentimentEvents,
  positionCostPrice = null,
  positionQty = null,
  positionFills = [],
  positionCostSource,
  takeProfitPrice = null,
  stopLossPrice = null,
  openOrders = [],
  marketType = 'SPOT',
  executionMode = 'PAPER',
  defaultOrderQty,
  hasActivePosition = false,
  activePositionSide = null,
  onChartQuickOrder,
  favorites,
  activeIndicators,
  showMaLines,
  showMarkers,
  showIctLayer,
  showSentimentLayer,
  brushMode,
  selectedRegion,
  aiPluginOpen,
  modelPreset,
  externalPrompt,
  selectedEventId,
  inspectedCandleTime,
  pinnedPriceLevel,
  onSelectSymbol,
  onCycleSymbol,
  onSelectTimeframe,
  onOpenIndicators,
  onToggleBrushMode,
  onSelectRegion,
  onExitBrushMode,
  onChangeModelPreset,
  onToggleAiPlugin,
  onSelectEvent,
  onInspectCandle,
  onAskAboutCandle,
  onPinPriceLevel,
  onOpenQuickSwitcher,
  onAnalyzeEventAndExit,
  onExit,
}: ImmersiveChartOverlayProps) {
  const meta = getSymbolMeta(activeSymbol);
  const activeTicker = tickers[activeSymbol];
  const currentPrice =
    activeTicker?.price ?? (candles.length > 0 ? candles[candles.length - 1].close : meta.basePrice);
  const changePct = activeTicker?.change24hPct ?? 0;

  const inspectedEvent = selectedEventId
    ? sentimentEvents.find((e) => e.id === selectedEventId && e.inChartWindow) ?? null
    : null;

  const quickTabs: SymbolId[] = favorites.length > 0 ? favorites.slice(0, 5) : ['BTC/USDT', 'NVDA.US', 'AAPL.US', '600519.SH'];

  return (
    <div
      className="fixed inset-0 z-50 bg-[#090A0D] flex flex-col"
      role="region"
      aria-label="沉浸式全屏 K 线看盘模式"
      data-testid="immersive-kline-overlay"
    >
      {/* Ultra-slim Single-Row Immersive Top HUD */}
      <div className="h-11 px-3 lg:px-4 border-b border-[#1D2029] bg-[#0D0F14] flex items-center justify-between gap-3 shrink-0 overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-2.5 shrink-0">
          {/* Quick Symbol Search Trigger + Prev/Next */}
          <div className="flex items-center rounded border border-[#242936] bg-[#090A0D]">
            <button
              type="button"
              onClick={() => onCycleSymbol('prev')}
              aria-label="切换上一个标的"
              title="上一个标的 ([)"
              className="px-1.5 py-1 text-neutral-400 hover:text-white hover:bg-[#171B24] transition-colors"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onOpenQuickSwitcher}
              aria-label="打开标的快速搜索"
              title="搜索与快速切换标的 (⌘K / /)"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono font-semibold text-white hover:bg-[#171B24] transition-colors whitespace-nowrap border-x border-[#1E222C]"
            >
              <Search className="h-3 w-3 text-sky-400" />
              <span>{activeSymbol}</span>
              <span className="text-[11px] font-sans font-normal text-neutral-400 hidden sm:inline">
                {meta.name}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onCycleSymbol('next')}
              aria-label="切换下一个标的"
              title="下一个标的 (])"
              className="px-1.5 py-1 text-neutral-400 hover:text-white hover:bg-[#171B24] transition-colors"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Live Price Telemetry */}
          <div className="flex items-baseline gap-2 font-mono tabular-nums whitespace-nowrap">
            <span
              className={`text-sm font-semibold ${changePct >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}
            >
              {currentPrice.toLocaleString('en-US', {
                minimumFractionDigits: meta.precision,
                maximumFractionDigits: meta.precision,
              })}
            </span>
            <span
              className={`text-[11px] ${changePct >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}
            >
              {changePct >= 0 ? '+' : ''}
              {changePct.toFixed(2)}%
            </span>
          </div>

          {/* Fast Favorite Quick-Switch Strip (xl+) */}
          <div className="hidden xl:flex items-center gap-1 pl-2 border-l border-[#1E222C]">
            {quickTabs.map((sym) => {
              const active = sym === activeSymbol;
              return (
                <button
                  key={sym}
                  type="button"
                  onClick={() => onSelectSymbol(sym)}
                  className={`px-2 py-1 rounded text-[11px] font-mono transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#1D2331] text-white font-semibold'
                      : 'text-neutral-500 hover:text-neutral-200 hover:bg-[#141720]'
                  }`}
                >
                  {sym}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Controls: Timeframes + Layers + Exit */}
        <div className="flex items-center gap-2 shrink-0">
          <div
            className="flex items-center bg-[#090A0D] border border-[#222631] rounded p-0.5"
            role="group"
            aria-label="沉浸模式周期切换"
          >
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onSelectTimeframe(tf)}
                className={`px-2 py-0.5 text-[11px] font-mono rounded transition-colors whitespace-nowrap ${
                  activeTimeframe === tf
                    ? 'bg-[#2563EB] text-white font-medium'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onOpenIndicators}
            aria-label="沉浸模式打开技术指标选择器"
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] rounded border border-[#2A3142] bg-[#141925] text-neutral-100 hover:bg-[#1E2638] transition-colors whitespace-nowrap"
          >
            <SlidersHorizontal className="h-3 w-3 text-sky-400" />
            <span>指标 ({activeIndicators.length})</span>
          </button>
          <button
            type="button"
            onClick={onToggleBrushMode}
            aria-label="沉浸模式画笔框选区域答疑"
            title="画笔框选 K 线区域进行 AI 复盘与答疑 (快捷键 B)"
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] rounded border transition-colors whitespace-nowrap ${
              brushMode
                ? 'border-amber-400 bg-amber-500/20 text-amber-200 font-medium'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
            }`}
          >
            <Brush className="h-3 w-3" />
            <span>{brushMode ? '框选中' : '画笔框选'}</span>
          </button>
          <button
            type="button"
            onClick={onToggleAiPlugin}
            aria-label="沉浸模式 AI 解盘"
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] rounded border transition-colors whitespace-nowrap ${
              aiPluginOpen
                ? 'border-sky-400 bg-sky-500/20 text-white font-medium'
                : 'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
            }`}
          >
            <Sparkles className="h-3 w-3" />
            <span>AI 解盘</span>
          </button>

          <button
            type="button"
            onClick={onExit}
            aria-label="退出沉浸式 K 线模式"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#2B3140] bg-[#161B26] text-xs font-medium text-white hover:bg-[#1F2636] transition-colors whitespace-nowrap"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            <span>退出沉浸</span>
            <span className="font-mono text-[10px] text-neutral-400 hidden sm:inline">Esc</span>
          </button>
        </div>
      </div>

      {/* Full-Viewport K-Line Canvas + Dockable AI Chart Interpreter */}
      <div className="flex-1 min-h-0 flex flex-col">
        <TradingViewChart
          candles={candles}
          fastMa={backtestPreview.fastMa}
          slowMa={backtestPreview.slowMa}
          fastPeriod={strategyConfig.fastPeriod}
          slowPeriod={strategyConfig.slowPeriod}
          maType={strategyConfig.maType}
          markers={backtestPreview.markers}
          sentimentEvents={sentimentEvents}
          positionCostPrice={positionCostPrice}
          positionQty={positionQty}
          positionFills={positionFills}
          positionCostSource={positionCostSource}
          takeProfitPrice={takeProfitPrice}
          stopLossPrice={stopLossPrice}
          openOrders={openOrders}
          symbol={activeSymbol}
          currency={meta.currency}
          marketType={marketType}
          executionMode={executionMode}
          defaultOrderQty={defaultOrderQty}
          hasActivePosition={hasActivePosition}
          activePositionSide={activePositionSide}
          onChartQuickOrder={onChartQuickOrder}
          ictAnalysis={backtestPreview.ictAnalysis}
          activeIndicators={activeIndicators}
          onToggleBrushMode={onToggleBrushMode}
          showMaLines={showMaLines}
          showMarkers={showMarkers}
          showIctLayer={showIctLayer}
          showSentimentLayer={showSentimentLayer}
          selectedEventId={selectedEventId}
          aiPinnedLevel={pinnedPriceLevel}
          brushMode={brushMode}
          selectedRegion={selectedRegion}
          inspectedCandleTime={inspectedCandleTime}
          onSelectSentimentEvent={(eventId) => onSelectEvent(eventId)}
          onInspectCandle={(t) => onInspectCandle(t)}
          onAskAboutCandle={onAskAboutCandle}
          onClearInspectedCandle={() => onInspectCandle(null)}
          onSelectRegion={onSelectRegion}
          onExitBrushMode={onExitBrushMode}
          precision={meta.precision}
          fillContainer
          isImmersive
          onToggleImmersive={onExit}
        />
      </div>

      {/* Optional Micro Bottom Bar when user clicks a sentiment marker inside immersive mode */}
      {showSentimentLayer && inspectedEvent && (
        <div className="px-4 py-2 border-t border-[#1D2029] bg-[#0D0F14] flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Newspaper className="h-3.5 w-3.5 text-purple-400 shrink-0" />
            <span className="font-mono text-purple-300 shrink-0">
              {inspectedEvent.providerName ?? 'Seeking Alpha'}
            </span>
            <span className="text-white truncate">
              {inspectedEvent.aiAnalysis?.chineseHeadline ?? inspectedEvent.title}
            </span>
            {inspectedEvent.postToNowReturnPct !== null && (
              <span
                className={`font-mono tabular-nums shrink-0 ${
                  inspectedEvent.postToNowReturnPct >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                }`}
              >
                发后 {inspectedEvent.postToNowReturnPct >= 0 ? '+' : ''}
                {inspectedEvent.postToNowReturnPct.toFixed(2)}%
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onAnalyzeEventAndExit(inspectedEvent)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#2563EB] hover:bg-[#3B82F6] text-[11px] font-medium text-white transition-colors whitespace-nowrap"
            >
              <Sparkles className="h-3 w-3" />
              <span>回到终端 AI 深度研判</span>
            </button>
            <button
              type="button"
              onClick={() => onSelectEvent(null)}
              aria-label="关闭底部事件条"
              className="p-1 text-neutral-500 hover:text-neutral-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
