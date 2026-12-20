import { useRef } from 'react';
import {
  ArrowLeftRight,
  BookOpen,
  Brush,
  ChevronLeft,
  ChevronRight,
  Minimize2,
  Newspaper,
  PanelRightClose,
  Radar,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { Group, Panel, type PanelImperativeHandle } from 'react-resizable-panels';
import { TradingViewChart } from './TradingViewChart';
import { ResizableSplitter } from './ui/resizable-splitter';
import {
  IMMERSIVE_RIGHT_DEFAULT_PX,
  IMMERSIVE_RIGHT_MAX_PX,
  IMMERSIVE_RIGHT_MIN_PX,
  clampNumber,
} from '../lib/sidebarLayout';
import { ALL_TIMEFRAMES, getSymbolMeta } from '../quant/marketGenerator';
import type { ChartDrawing } from '../quant/chartScale';
import type {
  AnchoredSentimentEvent,
  AnchoredTradeFill,
  BacktestResult,
  Candle,
  ChartAiModelPreset,
  ChartAiPriceLevel,
  ChartIndicatorId,
  ChartPriceAlert,
  ChartQuickOrderIntent,
  ChartRadarPlanProjection,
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
  onToggleIndicator?: (id: ChartIndicatorId) => void;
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
  radarPlanProjection?: ChartRadarPlanProjection | null;
  onClearRadarPlanProjection?: () => void;
  priceAlerts?: ChartPriceAlert[];
  onAddPriceAlert?: (price: number, condition: 'ABOVE' | 'BELOW') => void;
  onDeletePriceAlert?: (alertId: string) => void;
  cmeReferencePrice?: number | null;
  drawingsBySymbol?: Record<string, ChartDrawing[]>;
  onChangeDrawingsBySymbol?: (
    updater: (prev: Record<string, ChartDrawing[]>) => Record<string, ChartDrawing[]>
  ) => void;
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
  /** Toggleable side panel inside immersive fullscreen: 委托下单 | 订单本 | 盯盘 */
  activeRightPanel?: 'order' | 'orderbook' | 'radar' | null;
  radarBadgeCount?: number;
  onToggleRightPanel?: (panel: 'order' | 'orderbook' | 'radar') => void;
  onSelectRightPanel?: (panel: 'order' | 'orderbook' | 'radar') => void;
  onCloseRightPanel?: () => void;
  onDockHostRef?: (node: HTMLDivElement | null) => void;
  rightDockWidthPx?: number;
  onChangeRightDockWidthPx?: (px: number) => void;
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
  onToggleIndicator,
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
  radarPlanProjection = null,
  onClearRadarPlanProjection,
  priceAlerts = [],
  onAddPriceAlert,
  onDeletePriceAlert,
  cmeReferencePrice = null,
  drawingsBySymbol,
  onChangeDrawingsBySymbol,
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
  activeRightPanel = null,
  radarBadgeCount = 0,
  onToggleRightPanel,
  onSelectRightPanel,
  onCloseRightPanel,
  onDockHostRef,
  rightDockWidthPx = IMMERSIVE_RIGHT_DEFAULT_PX,
  onChangeRightDockWidthPx,
  onExit,
}: ImmersiveChartOverlayProps) {
  const immersiveRightPanelRef = useRef<PanelImperativeHandle | null>(null);
  const clampedRightDockPx = clampNumber(
    rightDockWidthPx,
    IMMERSIVE_RIGHT_MIN_PX,
    IMMERSIVE_RIGHT_MAX_PX,
    IMMERSIVE_RIGHT_DEFAULT_PX
  );
  const stableDockDefaultPxRef = useRef<number>(clampedRightDockPx);
  if (activeRightPanel === null) {
    stableDockDefaultPxRef.current = clampedRightDockPx;
  }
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
      <div className="h-11 px-2.5 lg:px-3 border-b border-[#1D2029] bg-[#0D0F14] flex items-center justify-between gap-2 shrink-0 overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-2 shrink-0">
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
              title={`${activeSymbol} ${meta.name} — 搜索与快速切换标的 (⌘K / /)`}
              className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-mono font-semibold text-white hover:bg-[#171B24] transition-colors whitespace-nowrap border-x border-[#1E222C]"
            >
              <Search className="h-3 w-3 text-sky-400" />
              <span>{activeSymbol}</span>
              <span className="text-[11px] font-sans font-normal text-neutral-400 hidden 2xl:inline">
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
          <div className="flex items-baseline gap-1.5 font-mono tabular-nums whitespace-nowrap">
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

          {/* Fast Favorite Quick-Switch Strip (2xl+ only so 1280-1440px HUD never overflows) */}
          <div className="hidden 2xl:flex items-center gap-1 pl-2 border-l border-[#1E222C]">
            {quickTabs.slice(0, 4).map((sym) => {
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

        {/* Right Controls: Timeframes + Layers + Order/Radar Dock + Exit */}
        <div className="flex items-center gap-1.5 shrink-0">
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
                data-solid-cta={activeTimeframe === tf ? 'true' : undefined}
                className={`px-1.5 py-0.5 text-[11px] font-mono rounded transition-colors whitespace-nowrap ${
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
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-[#2A3142] bg-[#141925] text-neutral-100 hover:bg-[#1E2638] transition-colors whitespace-nowrap cursor-pointer"
          >
            <SlidersHorizontal className="h-3 w-3 text-sky-400" />
            <span>指标 ({activeIndicators.length})</span>
          </button>
          <button
            type="button"
            onClick={onToggleBrushMode}
            aria-label="沉浸模式画笔框选区域答疑"
            title="画笔框选 K 线区域进行 AI 复盘与答疑 (快捷键 B)"
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border transition-colors whitespace-nowrap cursor-pointer ${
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
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border transition-colors whitespace-nowrap cursor-pointer ${
              aiPluginOpen
                ? 'border-sky-400 bg-sky-500/20 text-white font-medium'
                : 'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
            }`}
          >
            <Sparkles className="h-3 w-3" />
            <span>AI 解盘</span>
          </button>

          {onToggleRightPanel && (
            <>
              <button
                type="button"
                data-testid="immersive-toggle-order"
                data-solid-cta={activeRightPanel === 'order' ? 'true' : undefined}
                onClick={() => onToggleRightPanel('order')}
                aria-pressed={activeRightPanel === 'order'}
                aria-label="沉浸模式切换委托下单面板"
                title="在大 K 线右侧调出/收起委托下单面板 (Alt+])"
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border transition-colors whitespace-nowrap cursor-pointer ${
                  activeRightPanel === 'order'
                    ? 'border-[#2563EB] bg-[#2563EB] text-white font-medium'
                    : 'border-[#2A3142] bg-[#141925] text-neutral-100 hover:bg-[#1E2638]'
                }`}
              >
                <ArrowLeftRight className="h-3 w-3" />
                <span>委托下单</span>
              </button>
              <button
                type="button"
                data-testid="immersive-toggle-orderbook"
                onClick={() => onToggleRightPanel('orderbook')}
                aria-pressed={activeRightPanel === 'orderbook'}
                aria-label="沉浸模式切换动态订单本面板"
                title="在大 K 线右侧调出/收起动态订单本与盘口深度"
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border transition-colors whitespace-nowrap cursor-pointer ${
                  activeRightPanel === 'orderbook'
                    ? 'border-sky-400 bg-sky-500/20 text-sky-200 font-medium'
                    : 'border-[#2A3142] bg-[#141925] text-neutral-100 hover:bg-[#1E2638]'
                }`}
              >
                <BookOpen className="h-3 w-3" />
                <span>订单本</span>
              </button>
              <button
                type="button"
                data-testid="immersive-toggle-radar"
                onClick={() => onToggleRightPanel('radar')}
                aria-pressed={activeRightPanel === 'radar'}
                aria-label="沉浸模式切换盯盘雷达与触价提醒面板"
                title="在大 K 线右侧调出/收起盯盘雷达与触价提醒 (Alt+])"
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border transition-colors whitespace-nowrap cursor-pointer ${
                  activeRightPanel === 'radar'
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200 font-medium'
                    : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                }`}
              >
                <Radar className="h-3 w-3" />
                <span>盯盘 · 🔔 {radarBadgeCount}</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onExit}
            aria-label="退出沉浸式 K 线模式"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#2B3140] bg-[#161B26] text-xs font-medium text-white hover:bg-[#1F2636] transition-colors whitespace-nowrap cursor-pointer"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            <span>退出沉浸</span>
            <span className="font-mono text-[10px] text-neutral-400 hidden xl:inline">Esc</span>
          </button>
        </div>
      </div>

      {/* Full-Viewport K-Line Canvas + Optional Resizable Side-by-Side Order / Radar Dock */}
      <Group
        orientation="horizontal"
        className="flex-1 min-h-0 flex overflow-hidden"
      >
        <Panel
          id="immersive-chart"
          minSize={420}
          className="min-w-0 min-h-0 flex flex-col"
        >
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
            onToggleIndicator={onToggleIndicator}
            onToggleBrushMode={onToggleBrushMode}
            showMaLines={showMaLines}
            showMarkers={showMarkers}
            showIctLayer={showIctLayer}
            showSentimentLayer={showSentimentLayer}
            selectedEventId={selectedEventId}
            aiPinnedLevel={pinnedPriceLevel}
            radarPlanProjection={radarPlanProjection}
            onClearRadarPlanProjection={onClearRadarPlanProjection}
            priceAlerts={priceAlerts}
            onAddPriceAlert={onAddPriceAlert}
            onDeletePriceAlert={onDeletePriceAlert}
            cmeReferencePrice={cmeReferencePrice}
            drawingsBySymbol={drawingsBySymbol}
            onChangeDrawingsBySymbol={onChangeDrawingsBySymbol}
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
        </Panel>

        {activeRightPanel !== null && (
          <>
            <ResizableSplitter
              axis="horizontal"
              id="immersive-right-splitter"
              testId="splitter-immersive-right"
              ariaLabel="拖拽调整沉浸模式图表与右侧栏宽度"
              title="拖拽调整右侧下单/盯盘栏宽度 · 双击恢复默认"
              onDoubleClick={() => {
                immersiveRightPanelRef.current?.resize(IMMERSIVE_RIGHT_DEFAULT_PX);
                onChangeRightDockWidthPx?.(IMMERSIVE_RIGHT_DEFAULT_PX);
              }}
            />
            <Panel
              id="immersive-dock"
              panelRef={immersiveRightPanelRef}
              defaultSize={stableDockDefaultPxRef.current}
              minSize={IMMERSIVE_RIGHT_MIN_PX}
              maxSize={IMMERSIVE_RIGHT_MAX_PX}
              groupResizeBehavior="preserve-pixel-size"
              onResize={(size) => {
                if (size.inPixels >= IMMERSIVE_RIGHT_MIN_PX) {
                  const nextPx = clampNumber(
                    size.inPixels,
                    IMMERSIVE_RIGHT_MIN_PX,
                    IMMERSIVE_RIGHT_MAX_PX,
                    IMMERSIVE_RIGHT_DEFAULT_PX
                  );
                  onChangeRightDockWidthPx?.(nextPx);
                }
              }}
              className="min-w-0 min-h-0 flex flex-col"
            >
              <aside
                data-testid="immersive-right-dock"
                aria-label="沉浸模式委托下单与盯盘侧边栏"
                className="h-full w-full border-l border-[var(--qd-border)] bg-[var(--qd-surface)] text-[var(--qd-text)] flex flex-col min-h-0 shadow-2xl"
              >
                <div className="px-3 py-2 border-b border-[var(--qd-border)] bg-[var(--qd-surface)] flex items-center gap-1.5 shrink-0">
                  <div
                    className="flex-1 grid grid-cols-3 gap-0.5 p-0.5 rounded-xl bg-[var(--qd-input-bg)] border border-[var(--qd-border)]"
                    role="tablist"
                    aria-label="沉浸模式右侧工作栏切换"
                  >
                    <button
                      type="button"
                      role="tab"
                      data-testid="immersive-dock-tab-order"
                      aria-selected={activeRightPanel === 'order'}
                      onClick={() => onSelectRightPanel?.('order')}
                      className={`py-1.5 px-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        activeRightPanel === 'order'
                          ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs border border-[var(--qd-border)]'
                          : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      委托
                    </button>
                    <button
                      type="button"
                      role="tab"
                      data-testid="immersive-dock-tab-orderbook"
                      aria-selected={activeRightPanel === 'orderbook'}
                      onClick={() => onSelectRightPanel?.('orderbook')}
                      className={`py-1.5 px-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        activeRightPanel === 'orderbook'
                          ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs border border-[var(--qd-border)]'
                          : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      订单本
                    </button>
                    <button
                      type="button"
                      role="tab"
                      data-testid="immersive-dock-tab-radar"
                      aria-selected={activeRightPanel === 'radar'}
                      onClick={() => onSelectRightPanel?.('radar')}
                      className={`py-1.5 px-1.5 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                        activeRightPanel === 'radar'
                          ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs border border-[var(--qd-border)]'
                          : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                      }`}
                    >
                      <Radar className="h-3 w-3 text-[var(--qd-up)] shrink-0" />
                      <span>盯盘 {radarBadgeCount}</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    data-testid="immersive-dock-close"
                    onClick={() => onCloseRightPanel?.()}
                    aria-label="收起沉浸右侧面板"
                    title="收起侧边栏，恢复全宽大 K 线"
                    className="qd-rail-btn h-7 w-7 shrink-0 cursor-pointer"
                  >
                    <PanelRightClose className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div
                  ref={onDockHostRef}
                  className="flex-1 min-h-0 flex flex-col overflow-hidden"
                />
              </aside>
            </Panel>
          </>
        )}
      </Group>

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
