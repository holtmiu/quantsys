import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  BarChartHorizontal,
  Brush,
  Crosshair,
  Expand,
  GitCommitHorizontal,
  Layers,
  Maximize2,
  Minimize2,
  Minus,
  Ruler,
  Sparkles,
  Trash2,
  TrendingUp,
  Undo2,
  X,
} from 'lucide-react';
import {
  calculateBollingerBands,
  calculateEMA,
  calculateMACD,
  calculateRSI,
  calculateSMA,
  calculateVWAP,
} from '../quant/indicators';
import { DEFAULT_CHART_INDICATORS, summarizeSelectedChartRegion } from '../quant/chartRegion';
import { POSITION_ACTION_META } from '../quant/positionCost';
import { useTheme } from '../theme/ThemeProvider';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { clampChartContextMenuPosition } from '../quant/tpSl';
import { computeVisibleVolumeProfile, type VisibleVolumeProfile } from '../quant/volumeProfile';
import type {
  AnchoredSentimentEvent,
  AnchoredTradeFill,
  Candle,
  ChartAiPriceLevel,
  ChartIndicatorId,
  ChartQuickOrderIntent,
  ChartSelectedRegion,
  ExecutionMode,
  IctAnalysisResult,
  MarketType,
  MaType,
  OrderRecord,
  SignalMarker,
} from '../quant/types';

type DrawingToolId = 'cursor' | 'trendline' | 'hline' | 'fib' | 'measure';

interface ChartAnchorPoint {
  time: number;
  price: number;
}

type ChartDrawing =
  | { id: string; type: 'trendline'; p1: ChartAnchorPoint; p2: ChartAnchorPoint; color: string }
  | { id: string; type: 'hline'; price: number; color: string }
  | { id: string; type: 'fib'; p1: ChartAnchorPoint; p2: ChartAnchorPoint }
  | { id: string; type: 'measure'; p1: ChartAnchorPoint; p2: ChartAnchorPoint };

interface TradingViewChartProps {
  candles: Candle[];
  fastMa: (number | null)[];
  slowMa: (number | null)[];
  fastPeriod: number;
  slowPeriod: number;
  maType: MaType;
  markers?: SignalMarker[];
  sentimentEvents?: AnchoredSentimentEvent[];
  positionCostPrice?: number | null;
  positionQty?: number | null;
  positionFills?: AnchoredTradeFill[];
  positionCostSource?: 'EXCHANGE_TRADES' | 'MANUAL' | 'PAPER' | 'UNAVAILABLE';
  takeProfitPrice?: number | null;
  stopLossPrice?: number | null;
  openOrders?: OrderRecord[];
  symbol?: string;
  currency?: string;
  marketType?: MarketType;
  executionMode?: ExecutionMode;
  defaultOrderQty?: number;
  hasActivePosition?: boolean;
  activePositionSide?: 'LONG' | 'SHORT' | null;
  onChartQuickOrder?: (intent: ChartQuickOrderIntent) => void;
  ictAnalysis?: IctAnalysisResult;
  activeIndicators?: ChartIndicatorId[];
  onToggleIndicator?: (id: ChartIndicatorId) => void;
  onToggleBrushMode?: () => void;
  showMaLines: boolean;
  showMarkers: boolean;
  showIctLayer?: boolean;
  showSentimentLayer?: boolean;
  selectedEventId?: string | null;
  aiPinnedLevel?: ChartAiPriceLevel | null;
  /** Friday 21:00 UTC CME close anchor price (weekend gap magnet reference line) */
  cmeReferencePrice?: number | null;
  brushMode?: boolean;
  selectedRegion?: ChartSelectedRegion | null;
  inspectedCandleTime?: number | null;
  onSelectSentimentEvent?: (eventId: string) => void;
  onInspectCandle?: (candleTime: number) => void;
  onAskAboutCandle?: (candleTime: number) => void;
  onClearInspectedCandle?: () => void;
  onSelectRegion?: (region: ChartSelectedRegion | null) => void;
  onExitBrushMode?: () => void;
  precision: number;
  height?: number;
  fillContainer?: boolean;
  isImmersive?: boolean;
  onToggleImmersive?: () => void;
  children?: React.ReactNode;
}

interface LegendSnapshot {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  fast: number | null;
  slow: number | null;
  ema50: number | null;
  ema200: number | null;
  sma20: number | null;
  bollUpper: number | null;
  bollMid: number | null;
  bollLower: number | null;
  vwap: number | null;
  rsi14: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHist: number | null;
  changePct: number;
}

const EMPTY_MARKERS: SignalMarker[] = [];
const EMPTY_SENTIMENT_EVENTS: AnchoredSentimentEvent[] = [];
const EMPTY_POSITION_FILLS: AnchoredTradeFill[] = [];
const EMPTY_OPEN_ORDERS: OrderRecord[] = [];

const FIB_LEVELS = [
  { ratio: 0, label: '0%', color: '#787B86' },
  { ratio: 0.236, label: '23.6%', color: '#F59E0B' },
  { ratio: 0.382, label: '38.2%', color: '#26A69A' },
  { ratio: 0.5, label: '50.0%', color: '#2962FF' },
  { ratio: 0.618, label: '61.8%', color: '#EAB308' },
  { ratio: 0.786, label: '78.6%', color: '#A855F7' },
  { ratio: 1, label: '100%', color: '#787B86' },
];

function formatCompactVol(v: number): string {
  if (!Number.isFinite(v)) return '0';
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toFixed(abs >= 100 ? 0 : 2);
}

export function TradingViewChart({
  candles,
  fastMa,
  slowMa,
  fastPeriod,
  slowPeriod,
  maType,
  markers = EMPTY_MARKERS,
  sentimentEvents = EMPTY_SENTIMENT_EVENTS,
  positionCostPrice = null,
  positionQty = null,
  positionFills = EMPTY_POSITION_FILLS,
  positionCostSource,
  takeProfitPrice = null,
  stopLossPrice = null,
  openOrders = EMPTY_OPEN_ORDERS,
  symbol,
  currency = 'USDT',
  marketType = 'SPOT',
  executionMode = 'PAPER',
  defaultOrderQty,
  hasActivePosition = false,
  activePositionSide = null,
  onChartQuickOrder,
  ictAnalysis,
  activeIndicators = DEFAULT_CHART_INDICATORS,
  onToggleIndicator,
  onToggleBrushMode,
  showMaLines,
  showMarkers,
  showIctLayer = false,
  showSentimentLayer = false,
  selectedEventId = null,
  aiPinnedLevel = null,
  cmeReferencePrice = null,
  brushMode = false,
  selectedRegion = null,
  inspectedCandleTime = null,
  onSelectSentimentEvent,
  onInspectCandle,
  onAskAboutCandle,
  onClearInspectedCandle,
  onSelectRegion,
  onExitBrushMode,
  precision,
  height = 440,
  fillContainer = false,
  isImmersive = false,
  onToggleImmersive,
  children,
}: TradingViewChartProps) {
  const { theme } = useTheme();
  const chartPaletteRef = useRef(theme.chartPalette);
  chartPaletteRef.current = theme.chartPalette;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const fastSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const slowSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema50SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema200SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const sma20SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bollUpperSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bollMidSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bollLowerSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const vwapSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const markerPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const dynamicPriceLinesRef = useRef<IPriceLine[]>([]);

  const [contextMenu, setContextMenu] = useState<{
    left: number;
    top: number;
    price: number;
  } | null>(null);

  // Interactive TradingView Left-Rail Drawing State
  const [activeTool, setActiveTool] = useState<DrawingToolId>('cursor');
  const [drawingsBySymbol, setDrawingsBySymbol] = useState<Record<string, ChartDrawing[]>>({});
  const [pendingAnchor, setPendingAnchor] = useState<ChartAnchorPoint | null>(null);
  const [previewCursor, setPreviewCursor] = useState<ChartAnchorPoint | null>(null);
  const [localVpvrOverride, setLocalVpvrOverride] = useState<boolean | null>(null);
  const [visibleVpvr, setVisibleVpvr] = useState<VisibleVolumeProfile | null>(null);

  const symbolKey = symbol || '__DEFAULT__';
  const drawings = useMemo(
    () => drawingsBySymbol[symbolKey] ?? [],
    [drawingsBySymbol, symbolKey]
  );

  const dataLookupRef = useRef<Map<number, LegendSnapshot>>(new Map());
  const eventByBarTimeRef = useRef<Map<number, AnchoredSentimentEvent[]>>(new Map());
  const tradeFillsByBarTimeRef = useRef<Map<number, AnchoredTradeFill[]>>(new Map());
  const candlesRef = useRef(candles);
  candlesRef.current = candles;
  const ictRef = useRef(ictAnalysis);
  ictRef.current = ictAnalysis;
  const selectedRegionRef = useRef(selectedRegion);
  selectedRegionRef.current = selectedRegion;
  const brushModeRef = useRef(brushMode);
  brushModeRef.current = brushMode;
  const activeToolRef = useRef<DrawingToolId>(activeTool);
  activeToolRef.current = activeTool;
  const drawingsRef = useRef<ChartDrawing[]>(drawings);
  drawingsRef.current = drawings;
  const pendingAnchorRef = useRef<ChartAnchorPoint | null>(pendingAnchor);
  pendingAnchorRef.current = pendingAnchor;
  const previewCursorRef = useRef<ChartAnchorPoint | null>(previewCursor);
  previewCursorRef.current = previewCursor;
  const precisionRef = useRef(precision);
  precisionRef.current = precision;

  const onSelectEventRef = useRef(onSelectSentimentEvent);
  onSelectEventRef.current = onSelectSentimentEvent;
  const onInspectCandleRef = useRef(onInspectCandle);
  onInspectCandleRef.current = onInspectCandle;
  const onSelectRegionRef = useRef(onSelectRegion);
  onSelectRegionRef.current = onSelectRegion;
  const onExitBrushModeRef = useRef(onExitBrushMode);
  onExitBrushModeRef.current = onExitBrushMode;

  const latestSnapshotRef = useRef<LegendSnapshot | null>(null);
  const datasetSigRef = useRef<string>('');
  const lastFullRenderSigRef = useRef<string>('');
  const rafOverlayRef = useRef<number | null>(null);
  const lastVpvrSigRef = useRef<string>('');
  const vpvrCacheRef = useRef<VisibleVolumeProfile | null>(null);

  const [legend, setLegend] = useState<LegendSnapshot | null>(null);
  const [activeRangeKey, setActiveRangeKey] = useState<'1M' | '3M' | '6M' | '1Y' | '3Y' | 'ALL' | null>(null);
  const [hoveredEvents, setHoveredEvents] = useState<AnchoredSentimentEvent[]>([]);
  const [hoveredTradeFills, setHoveredTradeFills] = useState<AnchoredTradeFill[]>([]);

  // Brush dragging pixel coordinates (relative to chart canvas wrapper)
  const [dragBox, setDragBox] = useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);
  const [anchoredBox, setAnchoredBox] = useState<{ left: number; width: number } | null>(null);

  const indicatorSet = useMemo(() => new Set<ChartIndicatorId>(activeIndicators), [activeIndicators]);
  const showVolume = indicatorSet.has('volume');
  const showEma50 = indicatorSet.has('ema_50');
  const showEma200 = indicatorSet.has('ema_200');
  const showSma20 = indicatorSet.has('sma_20');
  const showBollinger = indicatorSet.has('bollinger');
  const showVwap = indicatorSet.has('vwap');
  const showVpvr = localVpvrOverride !== null ? localVpvrOverride : indicatorSet.has('vpvr');
  const showRsi = indicatorSet.has('rsi_14');
  const showMacd = indicatorSet.has('macd_12_26_9');
  const showPositionLayer = indicatorSet.has('position_trades');

  const showVpvrRef = useRef(showVpvr);
  showVpvrRef.current = showVpvr;

  // Reset pending drawing on symbol change or brushMode activation
  useEffect(() => {
    setPendingAnchor(null);
    setPreviewCursor(null);
  }, [symbolKey, brushMode]);

  useEffect(() => {
    if (brushMode && activeTool !== 'cursor') {
      setActiveTool('cursor');
    }
  }, [brushMode, activeTool]);

  // Escape cancels active drawing tool
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (pendingAnchorRef.current) {
          setPendingAnchor(null);
          setPreviewCursor(null);
        } else if (activeToolRef.current !== 'cursor') {
          setActiveTool('cursor');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const recomputeAnchoredBox = useCallback(() => {
    const chart = chartRef.current;
    const region = selectedRegionRef.current;
    const el = containerRef.current;
    if (!chart || !region || !el) {
      setAnchoredBox(null);
      return;
    }
    const ts = chart.timeScale();
    const x1 = ts.timeToCoordinate(region.startTime as UTCTimestamp);
    const x2 = ts.timeToCoordinate(region.endTime as UTCTimestamp);
    if (x1 === null && x2 === null) {
      setAnchoredBox(null);
      return;
    }
    const maxW = Math.max(100, el.clientWidth - 66);
    const rawLeft = x1 !== null && x2 !== null ? Math.min(x1, x2) : (x1 ?? x2 ?? 0);
    const rawRight = x1 !== null && x2 !== null ? Math.max(x1, x2) : rawLeft + 24;
    const left = Math.max(0, Math.min(maxW - 8, rawLeft));
    const right = Math.max(left + 12, Math.min(maxW, rawRight));
    setAnchoredBox({ left, width: Math.max(12, right - left) });
  }, []);

  // Synchronized Canvas Renderer for VPVR (筹码分布图) & TradingView Drawings
  const drawOverlayNow = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    const container = containerRef.current;
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const list = candlesRef.current;
    if (!canvas || !container || !chart || !series) return;

    const width = container.clientWidth;
    const heightPx = container.clientHeight;
    if (width <= 80 || heightPx <= 80) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.floor(width * dpr);
    const targetH = Math.floor(heightPx * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${heightPx}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, heightPx);

    const priceAxisWidth = Math.max(54, Math.min(84, chart.priceScale('right').width() || 66));
    const plotRight = Math.max(80, width - priceAxisWidth);
    const plotBottom = Math.max(60, heightPx - 28);
    const prec = precisionRef.current;
    const fmtPx = (v: number) =>
      v.toLocaleString('en-US', {
        minimumFractionDigits: prec,
        maximumFractionDigits: prec,
      });

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotRight, plotBottom);
    ctx.clip();

    // 1. Render TradingView VPVR (Visible Range Volume Profile / 筹码分布图)
    if (showVpvrRef.current && list.length > 0) {
      const logical = chart.timeScale().getVisibleLogicalRange();
      const fromIdx = logical ? Math.max(0, Math.floor(logical.from)) : Math.max(0, list.length - 160);
      const toIdx = logical
        ? Math.min(list.length - 1, Math.ceil(logical.to))
        : list.length - 1;

      if (toIdx >= fromIdx) {
        const vpSig = `${list.length}:${fromIdx}:${toIdx}:${list[toIdx]?.close ?? 0}:${list[toIdx]?.volume ?? 0}`;
        let vp = vpvrCacheRef.current;
        if (vpSig !== lastVpvrSigRef.current) {
          lastVpvrSigRef.current = vpSig;
          vp = computeVisibleVolumeProfile(list.slice(fromIdx, toIdx + 1), {
            binCount: 38,
            valueAreaPct: 0.7,
          });
          vpvrCacheRef.current = vp;
          setVisibleVpvr(vp);
        }

        if (vp && vp.maxBinVolume > 0) {
          const maxBarWidth = Math.min(180, Math.max(64, plotRight * 0.22));
          const vahY = series.priceToCoordinate(vp.vahPrice);
          const valY = series.priceToCoordinate(vp.valPrice);
          const pocY = series.priceToCoordinate(vp.pocPrice);

          // Value Area (70%) subtle background tint
          const palette = chartPaletteRef.current;
          if (vahY !== null && valY !== null) {
            const topY = Math.min(vahY, valY);
            const bandH = Math.max(2, Math.abs(valY - vahY));
            ctx.fillStyle = palette.vaFill;
            ctx.fillRect(0, topY, plotRight, bandH);

            // Subtle VAH / VAL dashed hairlines
            ctx.save();
            ctx.strokeStyle = palette.vaStroke;
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            for (const [label, yPos] of [
              ['VAH', vahY],
              ['VAL', valY],
            ] as const) {
              if (yPos >= 14 && yPos <= plotBottom - 10) {
                ctx.beginPath();
                ctx.moveTo(0, Math.round(yPos) + 0.5);
                ctx.lineTo(plotRight, Math.round(yPos) + 0.5);
                ctx.stroke();

                ctx.font = '500 9.5px "JetBrains Mono", ui-monospace, monospace';
                ctx.fillStyle = palette.vaStroke;
                ctx.textAlign = 'right';
                ctx.fillText(label, plotRight - 6, yPos - 3);
              }
            }
            ctx.restore();
          }

          // Horizontal Volume Profile Bars (right-aligned flush against price axis)
          for (const bin of vp.bins) {
            if (bin.totalVolume <= 0) continue;
            const yTop = series.priceToCoordinate(bin.priceHigh);
            const yBot = series.priceToCoordinate(bin.priceLow);
            if (yTop === null || yBot === null) continue;
            const rowTop = Math.min(yTop, yBot);
            const rowH = Math.max(1.5, Math.abs(yBot - yTop) - 1);
            if (rowTop + rowH < 0 || rowTop > plotBottom) continue;

            const totalW = (bin.totalVolume / vp.maxBinVolume) * maxBarWidth;
            const buyW = (bin.buyVolume / bin.totalVolume) * totalW;
            const sellW = Math.max(0, totalW - buyW);
            const xStart = plotRight - totalW;

            const sellFill = bin.isPoc
              ? palette.down
              : bin.inValueArea
                ? palette.vpvrDownVa
                : palette.vpvrDownOut;
            const buyFill = bin.isPoc
              ? palette.up
              : bin.inValueArea
                ? palette.vpvrUpVa
                : palette.vpvrUpOut;
            // Sell portion on left of bar, Buy portion flush right
            if (sellW > 0.5) {
              ctx.save();
              if (bin.isPoc) ctx.globalAlpha = 0.68;
              ctx.fillStyle = sellFill;
              ctx.fillRect(xStart, rowTop, sellW, rowH);
              ctx.restore();
            }
            if (buyW > 0.5) {
              ctx.save();
              if (bin.isPoc) ctx.globalAlpha = 0.68;
              ctx.fillStyle = buyFill;
              ctx.fillRect(xStart + sellW, rowTop, buyW, rowH);
              ctx.restore();
            }
            if (bin.isPoc) {
              ctx.strokeStyle = palette.poc;
              ctx.lineWidth = 1;
              ctx.strokeRect(xStart + 0.5, rowTop + 0.5, Math.max(1, totalW - 1), Math.max(1, rowH - 1));
            }
          }

          // POC (Point of Control) dashed golden ray & pill tag
          if (pocY !== null && pocY >= 12 && pocY <= plotBottom - 8) {
            ctx.save();
            ctx.strokeStyle = palette.poc;
            ctx.lineWidth = 1.25;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(0, Math.round(pocY) + 0.5);
            ctx.lineTo(plotRight, Math.round(pocY) + 0.5);
            ctx.stroke();

            const pocText = `POC ${fmtPx(vp.pocPrice)}`;
            ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
            const tw = ctx.measureText(pocText).width + 10;
            const bx = plotRight - tw - 4;
            const by = Math.max(4, pocY - 17);
            ctx.fillStyle = palette.bg;
            ctx.fillRect(bx, by, tw, 15);
            ctx.strokeStyle = palette.poc;
            ctx.setLineDash([]);
            ctx.strokeRect(bx + 0.5, by + 0.5, tw - 1, 14);
            ctx.fillStyle = palette.poc;
            ctx.textAlign = 'left';
            ctx.fillText(pocText, bx + 5, by + 11);
            ctx.restore();
          }
        }
      }
    } else if (vpvrCacheRef.current !== null) {
      vpvrCacheRef.current = null;
      lastVpvrSigRef.current = '';
      setVisibleVpvr(null);
    }

    // Helper: map anchored (time, price) -> canvas (x, y)
    const timeToX = (ts: number): number | null => {
      const direct = chart.timeScale().timeToCoordinate(ts as UTCTimestamp);
      if (direct !== null) return direct;
      if (list.length < 2) return null;
      const step = Math.max(1, list[1].time - list[0].time);
      const approxIdx = (ts - list[0].time) / step;
      return chart.timeScale().logicalToCoordinate(approxIdx as never);
    };

    const drawSingleShape = (shape: ChartDrawing, isPreview = false) => {
      ctx.save();
      if (shape.type === 'hline') {
        const y = series.priceToCoordinate(shape.price);
        if (y === null) {
          ctx.restore();
          return;
        }
        ctx.strokeStyle = shape.color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(isPreview ? [4, 4] : []);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(plotRight, Math.round(y) + 0.5);
        ctx.stroke();

        const label = fmtPx(shape.price);
        ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
        const tw = ctx.measureText(label).width + 10;
        ctx.fillStyle = '#2962FF';
        ctx.fillRect(plotRight - tw - 4, y - 9, tw, 17);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'left';
        ctx.fillText(label, plotRight - tw + 1, y + 3);
      } else if (shape.type === 'trendline') {
        const x1 = timeToX(shape.p1.time);
        const y1 = series.priceToCoordinate(shape.p1.price);
        const x2 = timeToX(shape.p2.time);
        const y2 = series.priceToCoordinate(shape.p2.price);
        if (x1 === null || y1 === null || x2 === null || y2 === null) {
          ctx.restore();
          return;
        }
        ctx.strokeStyle = shape.color;
        ctx.lineWidth = 1.75;
        ctx.setLineDash(isPreview ? [5, 4] : []);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        ctx.setLineDash([]);
        for (const [px, py] of [
          [x1, y1],
          [x2, y2],
        ]) {
          ctx.beginPath();
          ctx.arc(px, py, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = '#131722';
          ctx.fill();
          ctx.strokeStyle = shape.color;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      } else if (shape.type === 'fib') {
        const x1 = timeToX(shape.p1.time);
        const y1 = series.priceToCoordinate(shape.p1.price);
        const x2 = timeToX(shape.p2.time);
        const y2 = series.priceToCoordinate(shape.p2.price);
        if (x1 === null || y1 === null || x2 === null || y2 === null) {
          ctx.restore();
          return;
        }
        const leftX = Math.min(x1, x2);
        const rightX = Math.max(x1, x2, leftX + 60);
        const diff = shape.p2.price - shape.p1.price;

        // Diagonal anchor guide
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Subtle fill between 0.382 and 0.618 Golden Pocket
        const p382 = shape.p2.price - diff * 0.382;
        const p618 = shape.p2.price - diff * 0.618;
        const y382 = series.priceToCoordinate(p382);
        const y618 = series.priceToCoordinate(p618);
        if (y382 !== null && y618 !== null) {
          ctx.fillStyle = 'rgba(234, 179, 8, 0.08)';
          ctx.fillRect(leftX, Math.min(y382, y618), rightX - leftX, Math.abs(y618 - y382));
        }

        ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
        for (const lvl of FIB_LEVELS) {
          const price = shape.p2.price - diff * lvl.ratio;
          const y = series.priceToCoordinate(price);
          if (y === null) continue;
          ctx.strokeStyle = lvl.color;
          ctx.lineWidth = lvl.ratio === 0.618 || lvl.ratio === 0.5 ? 1.4 : 1;
          ctx.beginPath();
          ctx.moveTo(leftX, Math.round(y) + 0.5);
          ctx.lineTo(rightX, Math.round(y) + 0.5);
          ctx.stroke();

          ctx.fillStyle = lvl.color;
          ctx.textAlign = 'left';
          ctx.fillText(`${lvl.label} (${fmtPx(price)})`, leftX + 4, y - 3);
        }
      } else if (shape.type === 'measure') {
        const x1 = timeToX(shape.p1.time);
        const y1 = series.priceToCoordinate(shape.p1.price);
        const x2 = timeToX(shape.p2.time);
        const y2 = series.priceToCoordinate(shape.p2.price);
        if (x1 === null || y1 === null || x2 === null || y2 === null) {
          ctx.restore();
          return;
        }
        const delta = shape.p2.price - shape.p1.price;
        const pct = shape.p1.price > 0 ? (delta / shape.p1.price) * 100 : 0;
        const isUp = delta >= 0;
        const boxColor = isUp ? 'rgba(38, 166, 154, 0.16)' : 'rgba(239, 83, 80, 0.16)';
        const strokeColor = isUp ? '#26A69A' : '#EF5350';

        const rx = Math.min(x1, x2);
        const ry = Math.min(y1, y2);
        const rw = Math.max(2, Math.abs(x2 - x1));
        const rh = Math.max(2, Math.abs(y2 - y1));

        ctx.fillStyle = boxColor;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
        ctx.setLineDash([]);

        // Estimate bars between p1 and p2
        let bars = 0;
        if (list.length > 1) {
          const step = Math.max(1, list[1].time - list[0].time);
          bars = Math.round(Math.abs(shape.p2.time - shape.p1.time) / step);
        }
        const label = `${delta >= 0 ? '+' : ''}${fmtPx(delta)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${bars}根`;
        ctx.font = '600 10.5px "JetBrains Mono", ui-monospace, monospace';
        const tw = ctx.measureText(label).width + 14;
        const labelX = Math.max(6, Math.min(plotRight - tw - 6, rx + rw / 2 - tw / 2));
        const labelY = isUp ? Math.max(8, ry - 24) : Math.min(plotBottom - 24, ry + rh + 6);
        ctx.fillStyle = strokeColor;
        ctx.fillRect(labelX, labelY, tw, 19);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'left';
        ctx.fillText(label, labelX + 7, labelY + 13);
      }
      ctx.restore();
    };

    // 2. Render saved drawings
    for (const d of drawingsRef.current) {
      drawSingleShape(d, false);
    }

    // 3. Render live preview while drawing 2-point tools
    const anchor = pendingAnchorRef.current;
    const cursor = previewCursorRef.current;
    const tool = activeToolRef.current;
    if (anchor && cursor && (tool === 'trendline' || tool === 'fib' || tool === 'measure')) {
      if (tool === 'trendline') {
        drawSingleShape({ id: '__preview', type: 'trendline', p1: anchor, p2: cursor, color: '#2962FF' }, true);
      } else if (tool === 'fib') {
        drawSingleShape({ id: '__preview', type: 'fib', p1: anchor, p2: cursor }, true);
      } else if (tool === 'measure') {
        drawSingleShape({ id: '__preview', type: 'measure', p1: anchor, p2: cursor }, true);
      }
    }

    ctx.restore();
  }, []);

  const scheduleOverlayRedraw = useCallback(() => {
    if (rafOverlayRef.current !== null) return;
    rafOverlayRef.current = window.requestAnimationFrame(() => {
      rafOverlayRef.current = null;
      drawOverlayNow();
    });
  }, [drawOverlayNow]);

  useEffect(() => {
    scheduleOverlayRedraw();
  }, [drawings, pendingAnchor, previewCursor, showVpvr, candles, precision, scheduleOverlayRedraw]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const initialHeight = fillContainer ? Math.max(320, el.clientHeight || height) : height;
    const p = chartPaletteRef.current;
    const chart = createChart(el, {
      width: el.clientWidth || 720,
      height: initialHeight,
      layout: {
        background: { type: ColorType.Solid, color: p.bg },
        textColor: p.text,
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: p.grid },
        horzLines: { color: p.grid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: p.crosshair,
          width: 1,
          style: 2,
          labelBackgroundColor: p.crosshairLabelBg,
        },
        horzLine: {
          color: p.crosshair,
          width: 1,
          style: 2,
          labelBackgroundColor: p.crosshairLabelBg,
        },
      },
      rightPriceScale: {
        borderColor: p.border,
        scaleMargins: { top: 0.12, bottom: 0.2 },
      },
      timeScale: {
        borderColor: p.border,
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: p.up,
      downColor: p.down,
      borderVisible: false,
      wickUpColor: p.up,
      wickDownColor: p.down,
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.84, bottom: 0 },
    });

    const makeOverlayLine = (
      color: string,
      lineWidth: 1 | 2 = 1,
      lineStyle: LineStyle = LineStyle.Solid
    ) =>
      chart.addSeries(LineSeries, {
        color,
        lineWidth,
        lineStyle,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });

    const fastSeries = makeOverlayLine('#2962FF', 2);
    const slowSeries = makeOverlayLine('#F59E0B', 2);
    const ema50Series = makeOverlayLine('#A78BFA', 1);
    const ema200Series = makeOverlayLine('#EC4899', 2);
    const sma20Series = makeOverlayLine('#26A69A', 1);
    const bollUpperSeries = makeOverlayLine('rgba(41, 98, 255, 0.72)', 1, LineStyle.Dashed);
    const bollMidSeries = makeOverlayLine('rgba(148, 163, 184, 0.55)', 1, LineStyle.Dotted);
    const bollLowerSeries = makeOverlayLine('rgba(41, 98, 255, 0.72)', 1, LineStyle.Dashed);
    const vwapSeries = makeOverlayLine('#FACC15', 1, LineStyle.Solid);

    const markerPlugin = createSeriesMarkers(candleSeries, []);

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setLegend(latestSnapshotRef.current);
        setHoveredEvents([]);
        setHoveredTradeFills([]);
        return;
      }
      const ts = typeof param.time === 'number' ? param.time : null;
      if (ts !== null) {
        const hit = dataLookupRef.current.get(ts);
        if (hit) setLegend(hit);
        const barEvents = eventByBarTimeRef.current.get(ts) ?? [];
        setHoveredEvents(barEvents);
        const barFills = tradeFillsByBarTimeRef.current.get(ts) ?? [];
        setHoveredTradeFills(barFills);
        return;
      }
      setLegend(latestSnapshotRef.current);
      setHoveredEvents([]);
      setHoveredTradeFills([]);
    });

    chart.subscribeClick((param) => {
      if (brushModeRef.current || activeToolRef.current !== 'cursor') return;
      if (!param.time || typeof param.time !== 'number') return;
      const barEvents = eventByBarTimeRef.current.get(param.time);
      if (barEvents && barEvents.length > 0 && onSelectEventRef.current) {
        onSelectEventRef.current(barEvents[0].id);
      }
      if (onInspectCandleRef.current) {
        onInspectCandleRef.current(param.time);
      }
    });

    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      recomputeAnchoredBox();
      scheduleOverlayRedraw();
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    fastSeriesRef.current = fastSeries;
    slowSeriesRef.current = slowSeries;
    ema50SeriesRef.current = ema50Series;
    ema200SeriesRef.current = ema200Series;
    sma20SeriesRef.current = sma20Series;
    bollUpperSeriesRef.current = bollUpperSeries;
    bollMidSeriesRef.current = bollMidSeries;
    bollLowerSeriesRef.current = bollLowerSeries;
    vwapSeriesRef.current = vwapSeries;
    markerPluginRef.current = markerPlugin;

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = fillContainer ? Math.floor(entry.contentRect.height) : height;
        if (w > 100 && h > 160) {
          chart.applyOptions({ width: w, height: h });
          recomputeAnchoredBox();
          scheduleOverlayRedraw();
        }
      }
    });
    resizeObserver.observe(el);

    return () => {
      if (rafOverlayRef.current !== null) {
        window.cancelAnimationFrame(rafOverlayRef.current);
        rafOverlayRef.current = null;
      }
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      fastSeriesRef.current = null;
      slowSeriesRef.current = null;
      ema50SeriesRef.current = null;
      ema200SeriesRef.current = null;
      sma20SeriesRef.current = null;
      bollUpperSeriesRef.current = null;
      bollMidSeriesRef.current = null;
      bollLowerSeriesRef.current = null;
      vwapSeriesRef.current = null;
      markerPluginRef.current = null;
      dynamicPriceLinesRef.current = [];
    };
  }, [height, fillContainer, recomputeAnchoredBox, scheduleOverlayRedraw]);

  useEffect(() => {
    recomputeAnchoredBox();
  }, [selectedRegion, candles, recomputeAnchoredBox]);

  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    const fastSeries = fastSeriesRef.current;
    const slowSeries = slowSeriesRef.current;
    const ema50Series = ema50SeriesRef.current;
    const ema200Series = ema200SeriesRef.current;
    const sma20Series = sma20SeriesRef.current;
    const bollUpperSeries = bollUpperSeriesRef.current;
    const bollMidSeries = bollMidSeriesRef.current;
    const bollLowerSeries = bollLowerSeriesRef.current;
    const vwapSeries = vwapSeriesRef.current;
    const markerPlugin = markerPluginRef.current;
    if (
      !candleSeries ||
      !volumeSeries ||
      !fastSeries ||
      !slowSeries ||
      !ema50Series ||
      !ema200Series ||
      !sma20Series ||
      !bollUpperSeries ||
      !bollMidSeries ||
      !bollLowerSeries ||
      !vwapSeries ||
      !markerPlugin
    ) {
      return;
    }
    if (candles.length === 0) return;

    const lastCandle = candles[candles.length - 1];
    const fullRenderSig = [
      candles.length,
      candles[0].time,
      lastCandle.time,
      candles[0].close,
      fastMa.length,
      slowMa.length,
      markers.length,
      sentimentEvents.length,
      positionCostPrice ?? '',
      positionFills.length,
      positionCostSource ?? '',
      takeProfitPrice ?? '',
      stopLossPrice ?? '',
      openOrders.map((o) => `${o.id}:${o.price}:${o.quantity}:${o.status}`).join(','),
      showVolume ? 1 : 0,
      showEma50 ? 1 : 0,
      showEma200 ? 1 : 0,
      showSma20 ? 1 : 0,
      showBollinger ? 1 : 0,
      showVwap ? 1 : 0,
      showRsi ? 1 : 0,
      showMacd ? 1 : 0,
      showPositionLayer ? 1 : 0,
      showMaLines ? 1 : 0,
      showMarkers ? 1 : 0,
      showIctLayer ? 1 : 0,
      showSentimentLayer ? 1 : 0,
      selectedEventId ?? '',
      aiPinnedLevel?.price ?? '',
      inspectedCandleTime ?? '',
      precision,
    ].join('|');

    if (fullRenderSig === lastFullRenderSigRef.current && latestSnapshotRef.current) {
      candleSeries.update({
        time: lastCandle.time as UTCTimestamp,
        open: lastCandle.open,
        high: lastCandle.high,
        low: lastCandle.low,
        close: lastCandle.close,
      });
      const updatedSnap: LegendSnapshot = {
        ...latestSnapshotRef.current,
        open: lastCandle.open,
        high: lastCandle.high,
        low: lastCandle.low,
        close: lastCandle.close,
        volume: lastCandle.volume,
        changePct:
          lastCandle.open > 0 ? ((lastCandle.close - lastCandle.open) / lastCandle.open) * 100 : 0,
      };
      dataLookupRef.current.set(lastCandle.time, updatedSnap);
      latestSnapshotRef.current = updatedSnap;
      setLegend((cur) => (cur && cur.time === lastCandle.time ? updatedSnap : cur));
      scheduleOverlayRedraw();
      return;
    }
    lastFullRenderSigRef.current = fullRenderSig;

    const closes = candles.map((c) => c.close);
    const ema50Arr = showEma50 ? calculateEMA(closes, 50) : [];
    const ema200Arr = showEma200 ? calculateEMA(closes, 200) : [];
    const sma20Arr = showSma20 ? calculateSMA(closes, 20) : [];
    const boll = showBollinger ? calculateBollingerBands(closes, 20, 2) : null;
    const vwapArr = showVwap ? calculateVWAP(candles) : [];
    const rsiArr = showRsi ? calculateRSI(closes, 14) : [];
    const macdObj = showMacd ? calculateMACD(closes, 12, 26, 9) : null;

    const toLineData = (arr: (number | null)[]) =>
      candles
        .map((c, idx) =>
          arr[idx] !== null && arr[idx] !== undefined
            ? { time: c.time as UTCTimestamp, value: arr[idx] as number }
            : null
        )
        .filter((x): x is { time: UTCTimestamp; value: number } => x !== null);

    candleSeries.applyOptions({
      priceFormat: {
        type: 'price',
        precision,
        minMove: Number((1 / Math.pow(10, precision)).toFixed(precision)),
      },
    });

    candleSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    volumeSeries.setData(
      showVolume
        ? candles.map((c) => ({
            time: c.time as UTCTimestamp,
            value: c.volume,
            color: c.close >= c.open ? 'rgba(38, 166, 154, 0.28)' : 'rgba(239, 83, 80, 0.28)',
          }))
        : []
    );

    fastSeries.setData(showMaLines ? toLineData(fastMa) : []);
    slowSeries.setData(showMaLines ? toLineData(slowMa) : []);
    ema50Series.setData(showEma50 ? toLineData(ema50Arr) : []);
    ema200Series.setData(showEma200 ? toLineData(ema200Arr) : []);
    sma20Series.setData(showSma20 ? toLineData(sma20Arr) : []);
    bollUpperSeries.setData(boll ? toLineData(boll.upper) : []);
    bollMidSeries.setData(boll ? toLineData(boll.middle) : []);
    bollLowerSeries.setData(boll ? toLineData(boll.lower) : []);
    vwapSeries.setData(showVwap ? toLineData(vwapArr) : []);

    const barMap = new Map<number, AnchoredSentimentEvent[]>();
    if (showSentimentLayer) {
      for (const ev of sentimentEvents) {
        if (!ev.inChartWindow || ev.anchoredCandleTime === null) continue;
        const list = barMap.get(ev.anchoredCandleTime) ?? [];
        list.push(ev);
        barMap.set(ev.anchoredCandleTime, list);
      }
    }
    eventByBarTimeRef.current = barMap;

    const fillsByBar = new Map<number, AnchoredTradeFill[]>();
    if (showPositionLayer) {
      for (const fill of positionFills) {
        if (!fill.inChartWindow || fill.anchoredCandleTime === null) continue;
        const list = fillsByBar.get(fill.anchoredCandleTime) ?? [];
        list.push(fill);
        fillsByBar.set(fill.anchoredCandleTime, list);
      }
    }
    tradeFillsByBarTimeRef.current = fillsByBar;

    const candleIndexByTime = new Map<number, number>();
    for (let i = 0; i < candles.length; i++) {
      candleIndexByTime.set(candles[i].time, i);
    }

    const combinedMarkers: Array<SeriesMarker<Time> & { _sortTime: number }> = [];
    const occupiedBarIndices: number[] = [];
    const isNearOccupied = (barIdx: number, minGap = 4) =>
      occupiedBarIndices.some((idx) => Math.abs(idx - barIdx) <= minGap);

    if (inspectedCandleTime && candleIndexByTime.has(inspectedCandleTime)) {
      const bIdx = candleIndexByTime.get(inspectedCandleTime)!;
      occupiedBarIndices.push(bIdx);
      combinedMarkers.push({
        _sortTime: inspectedCandleTime,
        time: inspectedCandleTime as UTCTimestamp,
        position: 'aboveBar',
        color: '#2962FF',
        shape: 'arrowDown',
        size: 1,
        text: '点选',
      });
    }

    if (showPositionLayer && fillsByBar.size > 0) {
      const sortedFillBars = Array.from(fillsByBar.entries()).sort((a, b) => a[0] - b[0]);
      for (const [barTime, barFills] of sortedFillBars) {
        const bIdx = candleIndexByTime.get(barTime);
        if (bIdx !== undefined) occupiedBarIndices.push(bIdx);

        const buys = barFills.filter((f) => f.side === 'BUY');
        const sells = barFills.filter((f) => f.side === 'SELL');

        if (buys.length > 0) {
          const primary = buys[0];
          const actMeta = POSITION_ACTION_META[primary.action];
          const tag = buys.length > 1 ? `B×${buys.length}` : actMeta.shortLabel;
          combinedMarkers.push({
            _sortTime: barTime,
            time: barTime as UTCTimestamp,
            position: 'belowBar',
            color: '#26A69A',
            shape: 'arrowUp',
            size: 1,
            text: tag,
          });
        }

        if (sells.length > 0) {
          const primary = sells[sells.length - 1];
          const actMeta = POSITION_ACTION_META[primary.action];
          const tag = sells.length > 1 ? `S×${sells.length}` : actMeta.shortLabel;
          combinedMarkers.push({
            _sortTime: barTime,
            time: barTime as UTCTimestamp,
            position: 'aboveBar',
            color: '#EF5350',
            shape: 'arrowDown',
            size: 1,
            text: tag,
          });
        }
      }
    }

    if (showMarkers) {
      const visibleStrategyMarkers = markers.length > 28 ? markers.slice(-28) : markers;
      for (const m of visibleStrategyMarkers) {
        const bIdx = candleIndexByTime.get(m.time);
        if (bIdx !== undefined && isNearOccupied(bIdx, 2)) continue;
        if (bIdx !== undefined) occupiedBarIndices.push(bIdx);
        const isLongCloseOnly =
          m.type === 'SELL' && (m.label.includes('平多') || m.label.includes('平仓'));
        const isShortCloseOnly = m.type === 'SELL' && m.label.includes('平空');
        combinedMarkers.push({
          _sortTime: m.time,
          time: m.time as UTCTimestamp,
          position: m.type === 'BUY' || isShortCloseOnly ? 'belowBar' : 'aboveBar',
          color:
            m.type === 'BUY'
              ? '#26A69A'
              : m.type === 'TAKE_PROFIT' || isShortCloseOnly
                ? '#2962FF'
                : m.type === 'STOP_LOSS' || isLongCloseOnly
                  ? '#F59E0B'
                  : '#EF5350',
          shape: m.type === 'BUY' || isShortCloseOnly ? 'arrowUp' : 'arrowDown',
          size: 1,
          text: m.label,
        });
      }
    }

    if (showIctLayer && ictAnalysis) {
      const recentStructs = ictAnalysis.structureEvents.slice(-2);
      for (const ev of recentStructs) {
        const bIdx = candleIndexByTime.get(ev.time);
        if (bIdx !== undefined && isNearOccupied(bIdx, 4)) continue;
        if (bIdx !== undefined) occupiedBarIndices.push(bIdx);
        combinedMarkers.push({
          _sortTime: ev.time,
          time: ev.time as UTCTimestamp,
          position: ev.direction === 'BULLISH' ? 'aboveBar' : 'belowBar',
          color: ev.type === 'CHOCH' ? '#F59E0B' : ev.direction === 'BULLISH' ? '#26A69A' : '#EF5350',
          shape: 'circle',
          size: 1,
          text:
            ev.type === 'CHOCH'
              ? ev.direction === 'BULLISH'
                ? 'CHoCH↑'
                : 'CHoCH↓'
              : ev.direction === 'BULLISH'
                ? 'BOS↑'
                : 'BOS↓',
        });
      }

      const recentSweeps = ictAnalysis.liquiditySweeps.slice(-1);
      for (const sw of recentSweeps) {
        const bIdx = candleIndexByTime.get(sw.time);
        if (bIdx !== undefined && isNearOccupied(bIdx, 4)) continue;
        if (bIdx !== undefined) occupiedBarIndices.push(bIdx);
        combinedMarkers.push({
          _sortTime: sw.time,
          time: sw.time as UTCTimestamp,
          position: sw.kind === 'SSL_SWEEP' ? 'belowBar' : 'aboveBar',
          color: sw.kind === 'SSL_SWEEP' ? '#26A69A' : '#EF5350',
          shape: 'circle',
          size: 1,
          text: sw.kind === 'SSL_SWEEP' ? 'SSL' : 'BSL',
        });
      }
    }

    if (showSentimentLayer) {
      const sortedBars = Array.from(barMap.entries()).sort((a, b) => a[0] - b[0]);
      let lastLabeledIdx = -999;

      for (const [barTime, list] of sortedBars) {
        const primary = list.find((e) => e.id === selectedEventId) ?? list[0];
        const polarity = primary.aiAnalysis?.polarity ?? primary.baselinePolarity;
        const isSelected = list.some((e) => e.id === selectedEventId);
        const barIdx = candleIndexByTime.get(barTime) ?? 0;

        const color = isSelected
          ? '#2962FF'
          : polarity === 'BULLISH'
            ? '#26A69A'
            : polarity === 'BEARISH'
              ? '#EF5350'
              : '#9598A1';

        const showLabel = isSelected || (barIdx - lastLabeledIdx >= 10 && !isNearOccupied(barIdx, 4));
        let labelText = '';
        if (showLabel) {
          const tag = polarity === 'BULLISH' ? '多' : polarity === 'BEARISH' ? '空' : '讯';
          labelText = list.length > 1 ? `SA${tag}+${list.length - 1}` : `SA${tag}`;
          lastLabeledIdx = barIdx;
        }

        combinedMarkers.push({
          _sortTime: barTime,
          time: barTime as UTCTimestamp,
          position: polarity === 'BULLISH' ? 'belowBar' : 'aboveBar',
          color,
          shape: 'circle',
          size: isSelected ? 2 : 1,
          text: labelText,
        });
      }
    }

    combinedMarkers.sort((a, b) => a._sortTime - b._sortTime);
    markerPlugin.setMarkers(combinedMarkers.map(({ _sortTime: _ignored, ...rest }) => rest));

    for (const line of dynamicPriceLinesRef.current) {
      candleSeries.removePriceLine(line);
    }
    dynamicPriceLinesRef.current = [];

    const drawnPrices: number[] = [];
    const lastClose = candles[candles.length - 1].close;
    const canAddAtPrice = (price: number, minSeparationPct = 1.1) =>
      drawnPrices.every(
        (existing) =>
          (Math.abs(existing - price) / Math.max(existing, lastClose, 1e-8)) * 100 >= minSeparationPct
      );

    const addLine = (
      opts: Parameters<ISeriesApi<'Candlestick'>['createPriceLine']>[0],
      alwaysShow = false
    ) => {
      if (!alwaysShow && !canAddAtPrice(opts.price)) return;
      drawnPrices.push(opts.price);
      dynamicPriceLinesRef.current.push(candleSeries.createPriceLine(opts));
    };

    if (
      showPositionLayer &&
      positionCostPrice !== null &&
      Number.isFinite(positionCostPrice) &&
      positionCostPrice > 0
    ) {
      const diffPct = ((lastClose - positionCostPrice) / positionCostPrice) * 100;
      const inProfit = diffPct >= 0;
      const sourceTag = positionCostSource === 'MANUAL' ? '校准成本' : '成本均价';
      addLine(
        {
          price: positionCostPrice,
          color: inProfit ? '#26A69A' : '#F59E0B',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `${sourceTag} ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(1)}%`,
        },
        true
      );
    }

    if (takeProfitPrice !== null && Number.isFinite(takeProfitPrice) && takeProfitPrice > 0) {
      addLine(
        {
          price: takeProfitPrice,
          color: '#26A69A',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'TP 止盈',
        },
        true
      );
    }

    if (stopLossPrice !== null && Number.isFinite(stopLossPrice) && stopLossPrice > 0) {
      addLine(
        {
          price: stopLossPrice,
          color: '#EF5350',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'SL 止损',
        },
        true
      );
    }

    if (openOrders.length > 0) {
      for (const ord of openOrders.slice(0, 6)) {
        if (!Number.isFinite(ord.price) || ord.price <= 0) continue;
        const isLongSide =
          ord.futuresAction === 'OPEN_LONG' ||
          ord.futuresAction === 'CLOSE_SHORT' ||
          (!ord.futuresAction && ord.side === 'BUY');
        const label =
          ord.marketType === 'FUTURES' && ord.futuresAction
            ? ord.futuresAction === 'OPEN_LONG'
              ? `开多 ${ord.quantity}`
              : ord.futuresAction === 'OPEN_SHORT'
                ? `开空 ${ord.quantity}`
                : ord.futuresAction === 'CLOSE_LONG'
                  ? `平多 ${ord.quantity}`
                  : `平空 ${ord.quantity}`
            : ord.side === 'BUY'
              ? `限买 ${ord.quantity}`
              : `限卖 ${ord.quantity}`;
        addLine(
          {
            price: ord.price,
            color: isLongSide ? '#2962FF' : '#EF5350',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: label,
          },
          true
        );
      }
    }

    if (aiPinnedLevel && Number.isFinite(aiPinnedLevel.price) && aiPinnedLevel.price > 0) {
      const color =
        aiPinnedLevel.kind === 'SUPPORT'
          ? '#26A69A'
          : aiPinnedLevel.kind === 'RESISTANCE'
            ? '#EF5350'
            : aiPinnedLevel.kind === 'INVALIDATION'
              ? '#F59E0B'
              : '#2962FF';
      addLine(
        {
          price: aiPinnedLevel.price,
          color,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `AI·${aiPinnedLevel.label.slice(0, 8)}`,
        },
        true
      );
    }

    if (showSentimentLayer && selectedEventId) {
      const selectedEv = sentimentEvents.find(
        (e) => e.id === selectedEventId && e.inChartWindow && e.eventBarPrice !== null
      );
      if (selectedEv && selectedEv.eventBarPrice !== null) {
        const pol = selectedEv.aiAnalysis?.polarity ?? selectedEv.baselinePolarity;
        addLine(
          {
            price: selectedEv.eventBarPrice,
            color: pol === 'BULLISH' ? '#26A69A' : pol === 'BEARISH' ? '#EF5350' : '#9598A1',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: '事件锚价',
          },
          true
        );
      }
    }

    if (cmeReferencePrice !== null && Number.isFinite(cmeReferencePrice) && cmeReferencePrice > 0) {
      addLine(
        {
          price: cmeReferencePrice,
          color: '#C084FC',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'CME基准价',
        },
        true
      );
    }

    if (showIctLayer && ictAnalysis) {
      const nearestBullOb = [...ictAnalysis.activeBullishObs].sort(
        (a, b) => Math.abs(a.high - lastClose) - Math.abs(b.high - lastClose)
      )[0];
      if (nearestBullOb) {
        addLine({
          price: nearestBullOb.high,
          color: 'rgba(38, 166, 154, 0.65)',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '多OB',
        });
      }

      const nearestBearOb = [...ictAnalysis.activeBearishObs].sort(
        (a, b) => Math.abs(a.low - lastClose) - Math.abs(b.low - lastClose)
      )[0];
      if (nearestBearOb) {
        addLine({
          price: nearestBearOb.low,
          color: 'rgba(239, 83, 80, 0.65)',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '空OB',
        });
      }
    }

    const lookup = new Map<number, LegendSnapshot>();
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const changePct = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
      lookup.set(c.time, {
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        fast: fastMa[i] ?? null,
        slow: slowMa[i] ?? null,
        ema50: ema50Arr[i] ?? null,
        ema200: ema200Arr[i] ?? null,
        sma20: sma20Arr[i] ?? null,
        bollUpper: boll?.upper[i] ?? null,
        bollMid: boll?.middle[i] ?? null,
        bollLower: boll?.lower[i] ?? null,
        vwap: vwapArr[i] ?? null,
        rsi14: rsiArr[i] ?? null,
        macd: macdObj?.macd[i] ?? null,
        macdSignal: macdObj?.signal[i] ?? null,
        macdHist: macdObj?.histogram[i] ?? null,
        changePct,
      });
    }
    dataLookupRef.current = lookup;
    const last = lookup.get(candles[candles.length - 1].time) ?? null;
    latestSnapshotRef.current = last;
    setLegend(last);

    const firstTime = candles[0].time;
    const barStep = candles.length > 1 ? candles[1].time - candles[0].time : 0;
    const countBucket = Math.floor(candles.length / 40);
    const sig = `${firstTime}:${barStep}:${countBucket}`;
    if (sig !== datasetSigRef.current) {
      datasetSigRef.current = sig;
      setActiveRangeKey(null);
      if (!inspectedCandleTime) {
        if (candles.length > 220) {
          chartRef.current?.timeScale().setVisibleLogicalRange({
            from: Math.max(0, candles.length - 140),
            to: candles.length + 10,
          });
        } else {
          chartRef.current?.timeScale().fitContent();
        }
      }
    }

    recomputeAnchoredBox();
    scheduleOverlayRedraw();
  }, [
    candles,
    fastMa,
    slowMa,
    markers,
    sentimentEvents,
    positionCostPrice,
    positionFills,
    positionCostSource,
    takeProfitPrice,
    stopLossPrice,
    openOrders,
    ictAnalysis,
    showVolume,
    showEma50,
    showEma200,
    showSma20,
    showBollinger,
    showVwap,
    showRsi,
    showMacd,
    showPositionLayer,
    showMaLines,
    showMarkers,
    showIctLayer,
    showSentimentLayer,
    selectedEventId,
    aiPinnedLevel,
    cmeReferencePrice,
    inspectedCandleTime,
    precision,
    recomputeAnchoredBox,
    scheduleOverlayRedraw,
  ]);

  useEffect(() => {
    setContextMenu(null);
  }, [symbol, brushMode, activeTool]);

  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (ev: MouseEvent) => {
      if (contextMenuRef.current && contextMenuRef.current.contains(ev.target as Node)) {
        return;
      }
      setContextMenu(null);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setContextMenu(null);
    };
    const handleWheel = () => setContextMenu(null);
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('wheel', handleWheel, { passive: true });
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('wheel', handleWheel);
    };
  }, [contextMenu]);

  const handleChartContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (brushMode || activeTool !== 'cursor' || !onChartQuickOrder) return;
    const container = containerRef.current;
    const series = candleSeriesRef.current;
    if (!container || !series || candlesRef.current.length === 0) return;

    const rect = container.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;

    const rawPrice = series.coordinateToPrice(y);
    if (rawPrice === null || !Number.isFinite(rawPrice) || rawPrice <= 0) return;

    e.preventDefault();
    const roundedPrice = Number(rawPrice.toFixed(Math.max(0, Math.min(8, precision))));
    const pos = clampChartContextMenuPosition({
      x,
      y,
      containerWidth: rect.width,
      containerHeight: rect.height,
      menuWidth: 256,
      menuHeight: 256,
      padding: 8,
    });
    setContextMenu({ left: pos.left, top: pos.top, price: roundedPrice });
  };

  const triggerContextAction = (action: ChartQuickOrderIntent['action']) => {
    if (!contextMenu || !onChartQuickOrder) return;
    const px = contextMenu.price;
    setContextMenu(null);
    onChartQuickOrder({ action, price: px });
  };

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !inspectedCandleTime || candles.length === 0) return;
    const idx = candles.findIndex((c) => c.time === inspectedCandleTime);
    if (idx < 0) return;
    const ts = chart.timeScale();
    const visible = ts.getVisibleLogicalRange();
    if (!visible) return;
    if (idx < visible.from + 2 || idx > visible.to - 2) {
      const span = Math.max(24, Math.min(120, visible.to - visible.from));
      const half = span / 2;
      const from = Math.max(-4, idx - half);
      const to = Math.min(candles.length + 4, idx + half);
      ts.setVisibleLogicalRange({ from, to });
    }
  }, [inspectedCandleTime, candles]);

  const handleFitContent = () => {
    setActiveRangeKey('ALL');
    chartRef.current?.timeScale().fitContent();
  };

  const handleZoomRange = (key: '1M' | '3M' | '6M' | '1Y' | '3Y' | 'ALL', days: number | 'ALL') => {
    const chart = chartRef.current;
    if (!chart || candles.length === 0) return;
    setActiveRangeKey(key);
    if (days === 'ALL') {
      chart.timeScale().fitContent();
      return;
    }
    const lastTime = candles[candles.length - 1].time;
    const cutoff = lastTime - days * 86400;
    let startIdx = candles.findIndex((c) => c.time >= cutoff);
    if (startIdx < 0) startIdx = 0;
    chart.timeScale().setVisibleLogicalRange({
      from: Math.max(0, startIdx - 2),
      to: candles.length + 8,
    });
  };

  const resolvePixelToTime = (px: number): number | null => {
    const chart = chartRef.current;
    const list = candlesRef.current;
    const el = containerRef.current;
    if (!chart || list.length === 0 || !el) return null;

    const ts = chart.timeScale();
    const directTime = ts.coordinateToTime(px);
    if (typeof directTime === 'number') return directTime;

    const logical = ts.coordinateToLogical(px);
    if (logical !== null && Number.isFinite(logical)) {
      if (list.length > 1) {
        const step = Math.max(1, list[1].time - list[0].time);
        return Math.round(list[0].time + logical * step);
      }
      return list[0].time;
    }

    const plotWidth = Math.max(1, el.clientWidth - 66);
    const ratio = Math.max(0, Math.min(1, px / plotWidth));
    const idx = Math.max(0, Math.min(list.length - 1, Math.round(ratio * (list.length - 1))));
    return list[idx].time;
  };

  const resolvePointerToAnchor = (clientX: number, clientY: number): ChartAnchorPoint | null => {
    const el = containerRef.current;
    const series = candleSeriesRef.current;
    if (!el || !series) return null;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width - 62, clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height - 24, clientY - rect.top));
    const time = resolvePixelToTime(x);
    const price = series.coordinateToPrice(y);
    if (time === null || price === null || !Number.isFinite(price) || price <= 0) return null;
    return { time, price: Number(price.toFixed(Math.max(0, Math.min(8, precision)))) };
  };

  const handleDrawingClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (activeTool === 'cursor' || brushMode) return;
    const pt = resolvePointerToAnchor(e.clientX, e.clientY);
    if (!pt) return;

    if (activeTool === 'hline') {
      const next: ChartDrawing = {
        id: `drw-${Date.now().toString(36)}`,
        type: 'hline',
        price: pt.price,
        color: '#2962FF',
      };
      setDrawingsBySymbol((prev) => ({
        ...prev,
        [symbolKey]: [...(prev[symbolKey] ?? []), next],
      }));
      setActiveTool('cursor');
      return;
    }

    if (!pendingAnchor) {
      setPendingAnchor(pt);
      setPreviewCursor(pt);
      return;
    }

    const id = `drw-${Date.now().toString(36)}`;
    const finished: ChartDrawing =
      activeTool === 'trendline'
        ? { id, type: 'trendline', p1: pendingAnchor, p2: pt, color: '#2962FF' }
        : activeTool === 'fib'
          ? { id, type: 'fib', p1: pendingAnchor, p2: pt }
          : { id, type: 'measure', p1: pendingAnchor, p2: pt };

    setDrawingsBySymbol((prev) => ({
      ...prev,
      [symbolKey]: [...(prev[symbolKey] ?? []), finished],
    }));
    setPendingAnchor(null);
    setPreviewCursor(null);
    setActiveTool('cursor');
  };

  const handleDrawingMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!pendingAnchor || activeTool === 'cursor' || brushMode) return;
    const pt = resolvePointerToAnchor(e.clientX, e.clientY);
    if (pt) setPreviewCursor(pt);
  };

  const handleToggleVpvr = () => {
    if (onToggleIndicator) {
      setLocalVpvrOverride(null);
      onToggleIndicator('vpvr');
    } else {
      setLocalVpvrOverride((prev) => !(prev !== null ? prev : indicatorSet.has('vpvr')));
    }
  };

  const handleUndoDrawing = () => {
    setDrawingsBySymbol((prev) => {
      const list = prev[symbolKey] ?? [];
      if (list.length === 0) return prev;
      return { ...prev, [symbolKey]: list.slice(0, -1) };
    });
  };

  const handleClearDrawings = () => {
    setPendingAnchor(null);
    setPreviewCursor(null);
    setDrawingsBySymbol((prev) => ({ ...prev, [symbolKey]: [] }));
  };

  const handleBrushPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!brushMode) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    setDragBox({ startX: x, startY: y, currentX: x, currentY: y });
  };

  const handleBrushPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragBox) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    setDragBox((prev) => (prev ? { ...prev, currentX: x, currentY: y } : null));
  };

  const finishBrushDrag = (box: { startX: number; currentX: number } | null) => {
    if (!box) return;
    setDragBox(null);
    const dx = Math.abs(box.currentX - box.startX);
    if (dx < 8) {
      const t = resolvePixelToTime(box.startX);
      if (t !== null && onInspectCandleRef.current) {
        onInspectCandleRef.current(t);
      }
      return;
    }
    const t1 = resolvePixelToTime(Math.min(box.startX, box.currentX));
    const t2 = resolvePixelToTime(Math.max(box.startX, box.currentX));
    if (t1 !== null && t2 !== null) {
      const region = summarizeSelectedChartRegion(candlesRef.current, t1, t2, ictRef.current);
      if (region && onSelectRegionRef.current) {
        onSelectRegionRef.current(region);
      }
      if (onExitBrushModeRef.current) {
        onExitBrushModeRef.current();
      }
    }
  };

  const fmt = (v: number) =>
    v.toLocaleString('en-US', {
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    });

  const activeHoverEvent = hoveredEvents[0] ?? null;
  const inspectedCandleObj = useMemo(() => {
    if (!inspectedCandleTime) return null;
    return candles.find((c) => c.time === inspectedCandleTime) ?? null;
  }, [candles, inspectedCandleTime]);

  const inWindowFillCount = useMemo(
    () => positionFills.filter((f) => f.inChartWindow).length,
    [positionFills]
  );

  const liveCostDiffPct =
    positionCostPrice && positionCostPrice > 0 && legend && legend.close > 0
      ? ((legend.close - positionCostPrice) / positionCostPrice) * 100
      : null;

  const historyMeta = useMemo(() => {
    if (candles.length === 0) {
      return {
        spanDays: 0,
        spanLabel: '',
        rangeButtons: [] as Array<{
          key: '1M' | '3M' | '6M' | '1Y' | '3Y' | 'ALL';
          label: string;
          days: number | 'ALL';
        }>,
      };
    }
    const firstTime = candles[0].time;
    const lastTime = candles[candles.length - 1].time;
    const spanDays = Math.max(0, (lastTime - firstTime) / 86400);
    const startD = new Date(firstTime * 1000);
    const endD = new Date(lastTime * 1000);
    const startY = startD.getUTCFullYear();
    const endY = endD.getUTCFullYear();
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const spanLabel =
      startY !== endY
        ? `${startY}–${endY} · ${candles.length.toLocaleString('en-US')}根`
        : `${pad2(startD.getMonth() + 1)}/${pad2(startD.getDate())}–${pad2(endD.getMonth() + 1)}/${pad2(endD.getDate())} · ${candles.length.toLocaleString('en-US')}根`;

    const rangeButtons: Array<{
      key: '1M' | '3M' | '6M' | '1Y' | '3Y' | 'ALL';
      label: string;
      days: number | 'ALL';
    }> = [];
    if (spanDays >= 25) rangeButtons.push({ key: '1M', label: '1月', days: 30 });
    if (spanDays >= 60) rangeButtons.push({ key: '3M', label: '3月', days: 90 });
    if (spanDays >= 140) rangeButtons.push({ key: '6M', label: '6月', days: 180 });
    if (spanDays >= 260) rangeButtons.push({ key: '1Y', label: '1年', days: 365 });
    if (spanDays >= 730) rangeButtons.push({ key: '3Y', label: '3年', days: 365 * 3 });
    if (spanDays >= 25) rangeButtons.push({ key: 'ALL', label: '全部', days: 'ALL' });
    return { spanDays, spanLabel, rangeButtons };
  }, [candles]);

  const showOscillatorStrip = (showRsi || showMacd) && legend !== null;
  const activeToolHint =
    activeTool === 'trendline'
      ? pendingAnchor
        ? '点击终点完成趋势线 · Esc 取消'
        : '趋势线：点击起点与终点'
      : activeTool === 'hline'
        ? '水平线：在目标价位单击放置支撑/阻力线'
        : activeTool === 'fib'
          ? pendingAnchor
            ? '点击波段终点绘制斐波那契回撤 · Esc 取消'
            : '斐波那契回撤：点击波段起点与终点'
          : activeTool === 'measure'
            ? pendingAnchor
              ? '点击终点测算涨跌幅与 K 线数 · Esc 取消'
              : '测距尺：点击起点与终点测算空间与时间'
            : null;

  // Dynamically apply theme palette to live Lightweight Charts & VPVR canvas without destroying chart
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const p = theme.chartPalette;
    if (chart) {
      chart.applyOptions({
        layout: {
          background: { type: ColorType.Solid, color: p.bg },
          textColor: p.text,
        },
        grid: {
          vertLines: { color: p.grid },
          horzLines: { color: p.grid },
        },
        crosshair: {
          vertLine: {
            color: p.crosshair,
            labelBackgroundColor: p.crosshairLabelBg,
          },
          horzLine: {
            color: p.crosshair,
            labelBackgroundColor: p.crosshairLabelBg,
          },
        },
        rightPriceScale: { borderColor: p.border },
        timeScale: { borderColor: p.border },
      });
    }
    if (candleSeries) {
      candleSeries.applyOptions({
        upColor: p.up,
        downColor: p.down,
        wickUpColor: p.up,
        wickDownColor: p.down,
      });
    }
    scheduleOverlayRedraw();
  }, [theme, scheduleOverlayRedraw]);

  return (
    <div
      className={`relative w-full bg-[var(--qd-surface)] flex flex-col ${fillContainer ? 'h-full flex-1' : ''}`}
      data-testid="tradingview-chart-wrapper"
      data-candle-count={candles.length}
      data-history-span={historyMeta.spanLabel}
      data-position-cost={positionCostPrice ?? ''}
      data-tp-price={takeProfitPrice ?? ''}
      data-sl-price={stopLossPrice ?? ''}
      data-open-orders-count={openOrders.length}
      data-position-fills-in-window={showPositionLayer ? inWindowFillCount : 0}
      data-vpvr-enabled={showVpvr ? '1' : '0'}
      data-chart-theme={theme.id}
    >
      {/* Main Chart Row: Left TradingView Drawing Rail + Right Chart Canvas */}
      <div className={`relative w-full flex ${fillContainer ? 'flex-1 min-h-0' : ''}`}>
        {/* Authentic TradingView Left Vertical Drawing Toolbar */}
        <div
          data-testid="tv-drawing-toolbar"
          role="toolbar"
          aria-label="TradingView 绘图与筹码工具栏"
          className="w-10 shrink-0 bg-[var(--qd-surface)] border-r border-[var(--qd-border)] flex flex-col items-center py-2 gap-1 select-none z-20"
        >
          {(
            [
              { id: 'cursor', label: '十字光标 (Esc)', icon: Crosshair },
              { id: 'trendline', label: '趋势线', icon: TrendingUp },
              { id: 'hline', label: '水平支撑/阻力线', icon: Minus },
              { id: 'fib', label: '斐波那契回撤', icon: GitCommitHorizontal },
              { id: 'measure', label: '价格区间测距尺', icon: Ruler },
            ] as const
          ).map((tool) => {
            const Icon = tool.icon;
            const active = !brushMode && activeTool === tool.id;
            return (
              <Tooltip key={tool.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={tool.label}
                    aria-pressed={active}
                    onClick={() => {
                      if (brushMode && onExitBrushMode) onExitBrushMode();
                      setPendingAnchor(null);
                      setPreviewCursor(null);
                      setActiveTool(tool.id);
                    }}
                    className={`h-7 w-7 rounded flex items-center justify-center transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                        : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">{tool.label}</TooltipContent>
              </Tooltip>
            );
          })}

          {onToggleBrushMode && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="AI 画笔框选复盘"
                  aria-pressed={brushMode}
                  onClick={() => {
                    setPendingAnchor(null);
                    setPreviewCursor(null);
                    setActiveTool('cursor');
                    onToggleBrushMode();
                  }}
                  className={`h-7 w-7 rounded flex items-center justify-center transition-colors cursor-pointer ${
                    brushMode
                      ? 'bg-[var(--qd-warn-soft)] text-[var(--qd-warn)]'
                      : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)]'
                  }`}
                >
                  <Brush className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">AI 画笔框选复盘</TooltipContent>
            </Tooltip>
          )}

          <div className="w-5 my-1 border-t border-[var(--qd-border-strong)]" />

          {/* VPVR 筹码分布图 Quick Toggle */}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-testid="tv-toggle-vpvr"
                aria-label="切换筹码分布图 VPVR"
                aria-pressed={showVpvr}
                onClick={handleToggleVpvr}
                className={`h-7 w-7 rounded flex items-center justify-center transition-colors cursor-pointer ${
                  showVpvr
                    ? 'bg-[var(--qd-warn-soft)] text-[var(--qd-warn)]'
                    : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)]'
                }`}
              >
                <BarChartHorizontal className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">
              {showVpvr ? '隐藏筹码分布图 (VPVR)' : '显示筹码分布图 (VPVR)'}
            </TooltipContent>
          </Tooltip>

          {drawings.length > 0 && (
            <>
              <div className="w-5 my-1 border-t border-[var(--qd-border-strong)]" />
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="撤销上一条画线"
                    onClick={handleUndoDrawing}
                    className="h-7 w-7 rounded flex items-center justify-center text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">撤销上一条画线</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="清除全部画线"
                    onClick={handleClearDrawings}
                    className="h-7 w-7 rounded flex items-center justify-center text-[var(--qd-text-muted)] hover:text-[var(--qd-down)] hover:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">清除全部 {drawings.length} 条画线</TooltipContent>
              </Tooltip>
            </>
          )}
        </div>

        {/* Chart Canvas Viewport */}
        <div
          className={`relative flex-1 min-w-0 ${fillContainer ? 'h-full min-h-0' : ''}`}
          onContextMenu={handleChartContextMenu}
        >
          {/* Clean TradingView Floating Top-Left OHLCV & Indicator Telemetry */}
          {legend && (
            <div className="pointer-events-none absolute top-2 left-3 right-56 z-10 flex flex-col gap-0.5 font-mono tabular-nums">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]">
                {symbol && (
                  <span className="font-sans font-semibold text-[#D1D4DC] tracking-tight">
                    {symbol}
                  </span>
                )}
                <span className="text-[#787B86]">
                  O <span className="text-[#D1D4DC]">{fmt(legend.open)}</span>
                </span>
                <span className="text-[#787B86]">
                  H <span className="text-[#D1D4DC]">{fmt(legend.high)}</span>
                </span>
                <span className="text-[#787B86]">
                  L <span className="text-[#D1D4DC]">{fmt(legend.low)}</span>
                </span>
                <span className="text-[#787B86]">
                  C{' '}
                  <span className={legend.changePct >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'}>
                    {fmt(legend.close)} ({legend.changePct >= 0 ? '+' : ''}
                    {legend.changePct.toFixed(2)}%)
                  </span>
                </span>
                {showVolume && (
                  <span className="text-[#787B86]">
                    Vol <span className="text-[#B2B5BE]">{formatCompactVol(legend.volume)}</span>
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px]">
                {showMaLines && legend.fast !== null && (
                  <span className="text-[#5B8DEF]">
                    {maType}{fastPeriod} {fmt(legend.fast)}
                  </span>
                )}
                {showMaLines && legend.slow !== null && (
                  <span className="text-[#F59E0B]">
                    {maType}{slowPeriod} {fmt(legend.slow)}
                  </span>
                )}
                {showEma50 && legend.ema50 !== null && (
                  <span className="text-violet-400">EMA50 {fmt(legend.ema50)}</span>
                )}
                {showEma200 && legend.ema200 !== null && (
                  <span className="text-pink-400">EMA200 {fmt(legend.ema200)}</span>
                )}
                {showSma20 && legend.sma20 !== null && (
                  <span className="text-[#26A69A]">SMA20 {fmt(legend.sma20)}</span>
                )}
                {showBollinger && legend.bollUpper !== null && legend.bollLower !== null && (
                  <span className="text-[#5B8DEF]">
                    BOLL {fmt(legend.bollUpper)}/{fmt(legend.bollLower)}
                  </span>
                )}
                {showVwap && legend.vwap !== null && (
                  <span className="text-yellow-300">VWAP {fmt(legend.vwap)}</span>
                )}
                {showVpvr && visibleVpvr && (
                  <span data-testid="chart-vpvr-legend" className="text-amber-300/95">
                    VPVR POC {fmt(visibleVpvr.pocPrice)} · VA {fmt(visibleVpvr.valPrice)}–
                    {fmt(visibleVpvr.vahPrice)}
                  </span>
                )}
                {showIctLayer && ictAnalysis && (
                  <span className="text-[#787B86]">
                    ICT{' '}
                    <span
                      className={
                        ictAnalysis.bias === 'BULLISH'
                          ? 'text-[#26A69A]'
                          : ictAnalysis.bias === 'BEARISH'
                            ? 'text-[#EF5350]'
                            : 'text-[#B2B5BE]'
                      }
                    >
                      {ictAnalysis.bias === 'BULLISH'
                        ? '看涨'
                        : ictAnalysis.bias === 'BEARISH'
                          ? '看跌'
                          : '震荡'}
                    </span>
                    {ictAnalysis.dealingRange
                      ? ` ${ictAnalysis.dealingRange.currentPricePct.toFixed(0)}%`
                      : ''}
                  </span>
                )}
                {showPositionLayer && positionCostPrice !== null && positionCostPrice > 0 && (
                  <span
                    data-testid="chart-cost-legend"
                    className={(liveCostDiffPct ?? 0) >= 0 ? 'text-[#26A69A]' : 'text-amber-300'}
                  >
                    {positionCostSource === 'MANUAL' ? '校准成本' : '均价'} {fmt(positionCostPrice)}
                    {liveCostDiffPct !== null
                      ? ` (${liveCostDiffPct >= 0 ? '+' : ''}${liveCostDiffPct.toFixed(2)}%)`
                      : ''}
                    {positionQty && positionQty >= 0.0001
                      ? ` · ${Number(positionQty.toFixed(4))}`
                      : ''}
                  </span>
                )}
                {showPositionLayer && inWindowFillCount > 0 && (
                  <span data-testid="chart-fills-legend" className="text-[#787B86]">
                    加减仓 {inWindowFillCount} 笔
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Active Drawing Tool Hint Pill */}
          {activeToolHint && !brushMode && (
            <div className="pointer-events-none absolute top-11 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded bg-[#1E222D]/95 border border-[#2962FF]/50 px-3 py-1 text-[11px] text-[#D1D4DC] shadow-lg">
              <Layers className="h-3 w-3 text-[#5B8DEF]" />
              <span>{activeToolHint}</span>
            </div>
          )}

          {/* Active Brush Mode Banner */}
          {brushMode && (
            <div
              data-testid="brush-mode-banner"
              className="pointer-events-none absolute top-11 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded border border-amber-400/50 bg-[#1E222D]/95 px-3 py-1.5 text-[11px] text-amber-200 shadow-lg"
            >
              <Brush className="h-3.5 w-3.5 text-amber-300" />
              <span>画笔框选模式：按住左键在 K 线上拖动选区，松开即召唤 AI 复盘答疑</span>
            </div>
          )}

          {/* Click-Candle Quick Q&A Action Chip */}
          {!brushMode && !selectedRegion && inspectedCandleObj && (
            <div
              data-testid="inspected-candle-chip"
              className="absolute bottom-9 left-3 z-20 inline-flex items-center gap-2 rounded border border-[#2962FF]/45 bg-[#1E222D]/95 px-2.5 py-1.5 text-[11px] shadow-lg"
            >
              <Crosshair className="h-3.5 w-3.5 text-[#5B8DEF] shrink-0" />
              <span className="font-mono text-[#D1D4DC]">
                {new Date(inspectedCandleObj.time * 1000).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                })}{' '}
                · 收 {fmt(inspectedCandleObj.close)}
              </span>
              {onAskAboutCandle && (
                <button
                  type="button"
                  onClick={() => onAskAboutCandle(inspectedCandleObj.time)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#2962FF] hover:bg-[#3B73FF] text-[11px] font-medium text-white transition-colors"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>AI 拆解这根K线</span>
                </button>
              )}
              {onClearInspectedCandle && (
                <button
                  type="button"
                  onClick={onClearInspectedCandle}
                  aria-label="取消点选 K 线"
                  className="p-0.5 text-[#787B86] hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          {/* Floating Historical Trade Fill Crosshair Overlay */}
          {showPositionLayer && hoveredTradeFills.length > 0 && !brushMode && (
            <div className="pointer-events-none absolute top-11 left-3 right-44 z-20 flex flex-wrap items-center gap-2 rounded border border-amber-500/35 bg-[#1E222D]/95 px-2.5 py-1 text-[11px] font-mono shadow-md">
              <span className="font-sans font-semibold text-amber-300 shrink-0">
                本K线成交 ({hoveredTradeFills.length})
              </span>
              {hoveredTradeFills.slice(0, 3).map((fill) => {
                const actMeta = POSITION_ACTION_META[fill.action];
                return (
                  <span key={fill.id} className="inline-flex items-center gap-1.5 text-[#D1D4DC]">
                    <span
                      className={`font-sans font-semibold ${
                        fill.side === 'BUY' ? 'text-[#26A69A]' : 'text-[#EF5350]'
                      }`}
                    >
                      {actMeta.shortLabel}
                    </span>
                    <span>
                      {Number(fill.quantity.toFixed(4))} @ {fmt(fill.price)}
                    </span>
                  </span>
                );
              })}
            </div>
          )}

          {/* Floating Multi-Source Sentiment Event Crosshair Overlay */}
          {showSentimentLayer && activeHoverEvent && hoveredTradeFills.length === 0 && !brushMode && (
            <div className="pointer-events-none absolute top-11 left-3 right-44 z-10 flex items-center gap-2 rounded border border-[#2A2E39] bg-[#1E222D]/95 px-2.5 py-1 text-[11px] shadow-md">
              <span className="font-mono text-[#5B8DEF] font-semibold shrink-0">
                {activeHoverEvent.providerName ?? 'Seeking Alpha'}
              </span>
              <span
                className={`font-semibold shrink-0 ${
                  (activeHoverEvent.aiAnalysis?.polarity ?? activeHoverEvent.baselinePolarity) ===
                  'BULLISH'
                    ? 'text-[#26A69A]'
                    : (activeHoverEvent.aiAnalysis?.polarity ??
                          activeHoverEvent.baselinePolarity) === 'BEARISH'
                      ? 'text-[#EF5350]'
                      : 'text-[#B2B5BE]'
                }`}
              >
                {(activeHoverEvent.aiAnalysis?.polarity ?? activeHoverEvent.baselinePolarity) ===
                'BULLISH'
                  ? '偏多'
                  : (activeHoverEvent.aiAnalysis?.polarity ??
                        activeHoverEvent.baselinePolarity) === 'BEARISH'
                    ? '偏空'
                    : '中性'}
              </span>
              <span className="text-[#D1D4DC] truncate">
                {activeHoverEvent.aiAnalysis?.chineseHeadline ?? activeHoverEvent.title}
              </span>
            </div>
          )}

          {/* Top-Right Compact Viewport Controls */}
          <div className="hidden sm:inline-flex absolute top-2 right-20 z-10 items-center gap-1">
            <button
              type="button"
              onClick={handleFitContent}
              aria-label="重置图表缩放视野"
              title="重置缩放视野"
              className="inline-flex items-center gap-1 rounded border border-[#2A2E39] bg-[#1E222D]/90 px-2 py-1 text-[11px] text-[#B2B5BE] hover:bg-[#2A2E39] hover:text-white transition-colors whitespace-nowrap"
            >
              <Maximize2 className="h-3 w-3" />
              <span>自适应</span>
            </button>
            {onToggleImmersive && (
              <button
                type="button"
                onClick={onToggleImmersive}
                aria-label={isImmersive ? '退出沉浸式 K 线' : '进入沉浸式全屏 K 线'}
                title={isImmersive ? '退出沉浸式 K 线 (Esc / F)' : '沉浸式全屏 K 线 (F)'}
                className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition-colors whitespace-nowrap ${
                  isImmersive
                    ? 'border-[#2962FF]/50 bg-[#2962FF]/20 text-blue-200 hover:bg-[#2962FF]/30'
                    : 'border-[#2A2E39] bg-[#1E222D]/90 text-[#B2B5BE] hover:bg-[#2A2E39] hover:text-white'
                }`}
              >
                {isImmersive ? (
                  <>
                    <Minimize2 className="h-3 w-3" />
                    <span>退出</span>
                  </>
                ) : (
                  <>
                    <Expand className="h-3 w-3" />
                    <span>全屏</span>
                  </>
                )}
              </button>
            )}
          </div>

          {/* Lightweight-Charts Native Canvas */}
          <div
            ref={containerRef}
            className={fillContainer ? 'w-full h-full' : 'w-full'}
            style={fillContainer ? undefined : { height }}
          />

          {/* Synchronized Retina Canvas Overlay: VPVR (筹码分布图) & Drawings */}
          <canvas
            ref={overlayCanvasRef}
            data-testid="tv-vpvr-drawings-canvas"
            className="pointer-events-none absolute inset-0 z-10"
          />

          {/* Interactive Drawing Capture Layer when a Drawing Tool is Active */}
          {activeTool !== 'cursor' && !brushMode && (
            <div
              data-testid="tv-drawing-capture"
              onClick={handleDrawingClick}
              onMouseMove={handleDrawingMove}
              className="absolute inset-y-0 left-0 right-16 z-20 cursor-crosshair select-none"
            />
          )}

          {/* Persisted Highlight Box for Brush-Selected Region */}
          {selectedRegion && anchoredBox && (
            <div
              data-testid="selected-region-overlay"
              className="pointer-events-none absolute top-8 bottom-7 z-10 border-x-2 border-amber-400/80 bg-amber-400/10"
              style={{ left: `${anchoredBox.left}px`, width: `${anchoredBox.width}px` }}
            >
              <div className="pointer-events-auto inline-flex items-center gap-1.5 px-2 py-0.5 bg-[#1E222D]/95 border border-amber-400/60 rounded text-[10px] font-mono text-amber-200 whitespace-nowrap shadow">
                <span>
                  框选 {selectedRegion.barCount} 根 ({selectedRegion.priceChangePct >= 0 ? '+' : ''}
                  {selectedRegion.priceChangePct.toFixed(2)}%)
                </span>
                {onSelectRegion && (
                  <button
                    type="button"
                    onClick={() => onSelectRegion(null)}
                    aria-label="清除框选区域"
                    className="text-amber-300 hover:text-white"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Interactive Brush Capture Layer when Brush Mode is active */}
          {brushMode && (
            <div
              data-testid="chart-brush-capture"
              onPointerDown={handleBrushPointerDown}
              onPointerMove={handleBrushPointerMove}
              onPointerUp={() => finishBrushDrag(dragBox)}
              onPointerCancel={() => setDragBox(null)}
              className="absolute inset-y-0 left-0 right-16 z-20 cursor-crosshair select-none touch-none"
            >
              {dragBox && (
                <div
                  className="pointer-events-none absolute top-6 bottom-7 border-2 border-[#2962FF] bg-[#2962FF]/15"
                  style={{
                    left: `${Math.min(dragBox.startX, dragBox.currentX)}px`,
                    width: `${Math.max(4, Math.abs(dragBox.currentX - dragBox.startX))}px`,
                  }}
                />
              )}
            </div>
          )}

          {/* TradingView-style Right-Click Quick Limit Order & TP/SL Context Menu */}
          {contextMenu && !brushMode && onChartQuickOrder && (() => {
            const lastPx =
              latestSnapshotRef.current?.close ??
              (candles.length > 0 ? candles[candles.length - 1].close : contextMenu.price);
            const diffPct = lastPx > 0 ? ((contextMenu.price - lastPx) / lastPx) * 100 : 0;
            const isBelowMarket = contextMenu.price < lastPx;
            const isLiveMode = executionMode === 'LIVE';
            const qtyTag =
              defaultOrderQty && Number.isFinite(defaultOrderQty) && defaultOrderQty > 0
                ? ` · ${defaultOrderQty}`
                : '';
            const buyLabel = marketType === 'FUTURES' ? '限价开多' : '限价买入';
            const sellLabel = marketType === 'FUTURES' ? '限价开空' : '限价卖出 / 开空';

            return (
              <div
                ref={contextMenuRef}
                role="menu"
                aria-label="K线右键快捷挂单与止盈止损菜单"
                data-testid="chart-context-menu"
                data-clicked-price={contextMenu.price}
                style={{ left: `${contextMenu.left}px`, top: `${contextMenu.top}px` }}
                className="absolute z-40 w-64 rounded-md border border-[#2A2E39] bg-[#1E222D]/98 shadow-2xl overflow-hidden text-xs"
              >
                <div className="px-3 py-2 border-b border-[#2A2E39] bg-[#131722] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-white tabular-nums">
                      @ {fmt(contextMenu.price)} {currency}
                    </div>
                    <div className="text-[10px] font-mono text-[#787B86]">
                      相对现价 {diffPct >= 0 ? '+' : ''}
                      {diffPct.toFixed(2)}%
                      {isLiveMode ? ' · 实盘带入' : ' · 模拟直挂'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setContextMenu(null)}
                    aria-label="关闭右键菜单"
                    className="p-0.5 text-[#787B86] hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="py-1">
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="ctx-limit-buy-long"
                    onClick={() => triggerContextAction('LIMIT_BUY_LONG')}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#26A69A]/15 transition-colors"
                  >
                    <span className="font-medium text-[#26A69A]">
                      {buyLabel}
                      <span className="font-mono text-[11px] text-[#26A69A]/80">{qtyTag}</span>
                    </span>
                    <span className="text-[10px] font-mono text-[#787B86]">
                      {isBelowMarket ? '低吸挂单' : '突破成交'}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="ctx-limit-sell-short"
                    onClick={() => triggerContextAction('LIMIT_SELL_SHORT')}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#EF5350]/15 transition-colors"
                  >
                    <span className="font-medium text-[#EF5350]">
                      {sellLabel}
                      <span className="font-mono text-[11px] text-[#EF5350]/80">{qtyTag}</span>
                    </span>
                    <span className="text-[10px] font-mono text-[#787B86]">
                      {!isBelowMarket ? '高抛 / 挂空' : '追空成交'}
                    </span>
                  </button>

                  <div className="my-1 border-t border-[#2A2E39]" />

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="ctx-set-tp"
                    onClick={() => triggerContextAction('SET_TAKE_PROFIT')}
                    className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[#2A2E39] transition-colors"
                  >
                    <span className="text-[#26A69A]">
                      {hasActivePosition
                        ? `设${activePositionSide === 'SHORT' ? '空仓' : '持仓'}止盈 (TP)`
                        : '设为下单止盈价 (TP)'}
                    </span>
                    <span className="font-mono text-[10px] text-[#787B86]">
                      {fmt(contextMenu.price)}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="ctx-set-sl"
                    onClick={() => triggerContextAction('SET_STOP_LOSS')}
                    className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[#2A2E39] transition-colors"
                  >
                    <span className="text-[#EF5350]">
                      {hasActivePosition
                        ? `设${activePositionSide === 'SHORT' ? '空仓' : '持仓'}止损 (SL)`
                        : '设为下单止损价 (SL)'}
                    </span>
                    <span className="font-mono text-[10px] text-[#787B86]">
                      {fmt(contextMenu.price)}
                    </span>
                  </button>

                  <div className="my-1 border-t border-[#2A2E39]" />

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="ctx-prefill-limit"
                    onClick={() => triggerContextAction('PREFILL_LIMIT')}
                    className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-[#5B8DEF] hover:bg-[#2962FF]/15 transition-colors"
                  >
                    <span>带入右侧限价面板微调</span>
                    <span className="font-mono text-[10px] text-[#787B86]">LIMIT</span>
                  </button>
                </div>
              </div>
            );
          })()}

          {children}
        </div>
      </div>

      {/* Synchronized Oscillator Strip (RSI / MACD) */}
      {showOscillatorStrip && legend && (
        <div
          data-testid="oscillator-telemetry-strip"
          className="px-3.5 py-1.5 border-t border-[#1E222D] bg-[#131722] flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] font-mono tabular-nums"
        >
          {showRsi && (
            <div className="flex items-center gap-2">
              <span className="text-[#787B86]">RSI(14)</span>
              <span
                className={`font-semibold ${
                  legend.rsi14 === null
                    ? 'text-[#787B86]'
                    : legend.rsi14 >= 70
                      ? 'text-[#EF5350]'
                      : legend.rsi14 <= 30
                        ? 'text-[#26A69A]'
                        : 'text-[#D1D4DC]'
                }`}
              >
                {legend.rsi14 !== null ? legend.rsi14.toFixed(1) : '—'}
              </span>
              {legend.rsi14 !== null && (
                <span className="font-sans text-[10px] text-[#787B86]">
                  {legend.rsi14 >= 70 ? '超买区' : legend.rsi14 <= 30 ? '超卖区' : '中性'}
                </span>
              )}
            </div>
          )}
          {showMacd && (
            <div className="flex items-center gap-2.5">
              <span className="text-[#787B86]">MACD(12,26,9)</span>
              <span className="text-[#5B8DEF]">
                DIF {legend.macd !== null ? legend.macd.toFixed(Math.max(2, precision)) : '—'}
              </span>
              <span className="text-amber-300">
                DEA{' '}
                {legend.macdSignal !== null
                  ? legend.macdSignal.toFixed(Math.max(2, precision))
                  : '—'}
              </span>
              <span
                className={
                  legend.macdHist === null
                    ? 'text-[#787B86]'
                    : legend.macdHist >= 0
                      ? 'text-[#26A69A]'
                      : 'text-[#EF5350]'
                }
              >
                HIST{' '}
                {legend.macdHist !== null
                  ? `${legend.macdHist >= 0 ? '+' : ''}${legend.macdHist.toFixed(Math.max(2, precision))}`
                  : '—'}
              </span>
            </div>
          )}
        </div>
      )}

      {/* TradingView-style Bottom Time Range & Status Bar */}
      {candles.length > 0 && (
        <div
          data-testid="chart-range-bar"
          className="px-3 py-1 border-t border-[#1E222D] bg-[#131722] flex flex-wrap items-center justify-between gap-2 text-[11px]"
        >
          <div className="flex items-center gap-1" role="group" aria-label="快捷切换历年K线视野">
            {historyMeta.rangeButtons.length > 0 ? (
              historyMeta.rangeButtons.map((btn) => (
                <button
                  key={btn.key}
                  type="button"
                  onClick={() => handleZoomRange(btn.key, btn.days)}
                  className={`px-2 py-0.5 rounded font-mono transition-colors ${
                    activeRangeKey === btn.key
                      ? 'bg-[#2962FF] text-white font-medium'
                      : 'text-[#787B86] hover:text-[#D1D4DC] hover:bg-[#1E222D]'
                  }`}
                >
                  {btn.label}
                </button>
              ))
            ) : (
              <span className="text-[#787B86] font-sans">左键拖拽看历史 · 滚轮缩放 · 左侧画线工具</span>
            )}
          </div>
          <div className="flex items-center gap-3 font-mono tabular-nums text-[#787B86]">
            {onChartQuickOrder && (
              <span className="hidden md:inline font-sans text-[11px] text-[#787B86]">
                右键快捷挂单 / 止盈止损
              </span>
            )}
            <div className="flex items-center gap-1.5">
              <span className="font-sans text-[#787B86]">跨度</span>
              <span className="text-[#B2B5BE]">{historyMeta.spanLabel}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
