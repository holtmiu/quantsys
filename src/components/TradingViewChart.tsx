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
import { Brush, Crosshair, Expand, Maximize2, Minimize2, Sparkles, X } from 'lucide-react';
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
import { clampChartContextMenuPosition } from '../quant/tpSl';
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
  showMaLines: boolean;
  showMarkers: boolean;
  showIctLayer?: boolean;
  showSentimentLayer?: boolean;
  selectedEventId?: string | null;
  aiPinnedLevel?: ChartAiPriceLevel | null;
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
  showMaLines,
  showMarkers,
  showIctLayer = false,
  showSentimentLayer = true,
  selectedEventId = null,
  aiPinnedLevel = null,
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
  const containerRef = useRef<HTMLDivElement | null>(null);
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
  const showRsi = indicatorSet.has('rsi_14');
  const showMacd = indicatorSet.has('macd_12_26_9');
  const showPositionLayer = indicatorSet.has('position_trades');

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
    const maxW = Math.max(100, el.clientWidth - 62);
    const rawLeft = x1 !== null && x2 !== null ? Math.min(x1, x2) : (x1 ?? x2 ?? 0);
    const rawRight = x1 !== null && x2 !== null ? Math.max(x1, x2) : rawLeft + 24;
    const left = Math.max(0, Math.min(maxW - 8, rawLeft));
    const right = Math.max(left + 12, Math.min(maxW, rawRight));
    setAnchoredBox({ left, width: Math.max(12, right - left) });
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const initialHeight = fillContainer ? Math.max(320, el.clientHeight || height) : height;
    const chart = createChart(el, {
      width: el.clientWidth || 720,
      height: initialHeight,
      layout: {
        background: { type: ColorType.Solid, color: '#090A0D' },
        textColor: '#8B93A7',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#14171F' },
        horzLines: { color: '#14171F' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: '#3B82F6',
          width: 1,
          style: 2,
          labelBackgroundColor: '#1E2430',
        },
        horzLine: {
          color: '#3B82F6',
          width: 1,
          style: 2,
          labelBackgroundColor: '#1E2430',
        },
      },
      rightPriceScale: {
        borderColor: '#20242E',
        scaleMargins: { top: 0.14, bottom: 0.22 },
      },
      timeScale: {
        borderColor: '#20242E',
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#0ECB81',
      downColor: '#F6465D',
      borderVisible: false,
      wickUpColor: '#0ECB81',
      wickDownColor: '#F6465D',
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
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

    const fastSeries = makeOverlayLine('#38BDF8', 2);
    const slowSeries = makeOverlayLine('#F59E0B', 2);
    const ema50Series = makeOverlayLine('#A78BFA', 1);
    const ema200Series = makeOverlayLine('#EC4899', 2);
    const sma20Series = makeOverlayLine('#2DD4BF', 1);
    const bollUpperSeries = makeOverlayLine('rgba(96, 165, 250, 0.72)', 1, LineStyle.Dashed);
    const bollMidSeries = makeOverlayLine('rgba(148, 163, 184, 0.6)', 1, LineStyle.Dotted);
    const bollLowerSeries = makeOverlayLine('rgba(96, 165, 250, 0.72)', 1, LineStyle.Dashed);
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
      if (brushModeRef.current) return;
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
        }
      }
    });
    resizeObserver.observe(el);

    return () => {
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
  }, [height, fillContainer, recomputeAnchoredBox]);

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

    // Fast O(1) incremental update path when only the latest bar's price ticked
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
            color: c.close >= c.open ? 'rgba(14, 203, 129, 0.24)' : 'rgba(246, 70, 93, 0.24)',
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

    // Map anchored Seeking Alpha events by bar timestamp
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

    // Map historical position OPEN/ADD/REDUCE/CLOSE fills by bar timestamp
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
    const isNearOccupied = (barIdx: number, minGap = 3) =>
      occupiedBarIndices.some((idx) => Math.abs(idx - barIdx) <= minGap);

    if (inspectedCandleTime && candleIndexByTime.has(inspectedCandleTime)) {
      const bIdx = candleIndexByTime.get(inspectedCandleTime)!;
      occupiedBarIndices.push(bIdx);
      combinedMarkers.push({
        _sortTime: inspectedCandleTime,
        time: inspectedCandleTime as UTCTimestamp,
        position: 'aboveBar',
        color: '#38BDF8',
        shape: 'arrowDown',
        size: 2,
        text: '点选答疑',
      });
    }

    // Highest priority: user's actual historical OPEN/ADD/REDUCE/CLOSE operations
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
          const tag = buys.length > 1 ? `${actMeta.shortLabel}×${buys.length}` : actMeta.shortLabel;
          combinedMarkers.push({
            _sortTime: barTime,
            time: barTime as UTCTimestamp,
            position: 'belowBar',
            color: actMeta.color,
            shape: 'arrowUp',
            size: 2,
            text: tag,
          });
        }

        if (sells.length > 0) {
          const primary = sells[sells.length - 1];
          const actMeta = POSITION_ACTION_META[primary.action];
          const tag = sells.length > 1 ? `${actMeta.shortLabel}×${sells.length}` : actMeta.shortLabel;
          combinedMarkers.push({
            _sortTime: barTime,
            time: barTime as UTCTimestamp,
            position: 'aboveBar',
            color: actMeta.color,
            shape: 'arrowDown',
            size: 2,
            text: tag,
          });
        }
      }
    }

    if (showMarkers) {
      const visibleStrategyMarkers = markers.length > 48 ? markers.slice(-48) : markers;
      for (const m of visibleStrategyMarkers) {
        const bIdx = candleIndexByTime.get(m.time);
        if (bIdx !== undefined && isNearOccupied(bIdx, 1)) continue;
        if (bIdx !== undefined) occupiedBarIndices.push(bIdx);
        const isLongCloseOnly =
          m.type === 'SELL' && (m.label.includes('平多') || m.label.includes('平仓'));
        const isShortCloseOnly =
          m.type === 'SELL' && m.label.includes('平空');
        combinedMarkers.push({
          _sortTime: m.time,
          time: m.time as UTCTimestamp,
          position: m.type === 'BUY' || isShortCloseOnly ? 'belowBar' : 'aboveBar',
          color:
            m.type === 'BUY'
              ? '#0ECB81'
              : m.type === 'TAKE_PROFIT' || isShortCloseOnly
                ? '#38BDF8'
                : m.type === 'STOP_LOSS' || isLongCloseOnly
                  ? '#F59E0B'
                  : '#F6465D',
          shape: m.type === 'BUY' || isShortCloseOnly ? 'arrowUp' : 'arrowDown',
          text: m.label,
        });
      }
    }

    if (showIctLayer && ictAnalysis) {
      const recentStructs = ictAnalysis.structureEvents.slice(-3);
      for (const ev of recentStructs) {
        const bIdx = candleIndexByTime.get(ev.time);
        if (bIdx !== undefined && isNearOccupied(bIdx, 3)) continue;
        if (bIdx !== undefined) occupiedBarIndices.push(bIdx);
        combinedMarkers.push({
          _sortTime: ev.time,
          time: ev.time as UTCTimestamp,
          position: ev.direction === 'BULLISH' ? 'aboveBar' : 'belowBar',
          color: ev.type === 'CHOCH' ? '#F59E0B' : ev.direction === 'BULLISH' ? '#22D3EE' : '#FB7185',
          shape: 'square',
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

      const recentSweeps = ictAnalysis.liquiditySweeps.slice(-2);
      for (const sw of recentSweeps) {
        const bIdx = candleIndexByTime.get(sw.time);
        if (bIdx !== undefined && isNearOccupied(bIdx, 3)) continue;
        if (bIdx !== undefined) occupiedBarIndices.push(bIdx);
        combinedMarkers.push({
          _sortTime: sw.time,
          time: sw.time as UTCTimestamp,
          position: sw.kind === 'SSL_SWEEP' ? 'belowBar' : 'aboveBar',
          color: sw.kind === 'SSL_SWEEP' ? '#34D399' : '#F43F5E',
          shape: 'circle',
          size: 1,
          text: sw.kind === 'SSL_SWEEP' ? '扫SSL' : '扫BSL',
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
          ? '#38BDF8'
          : polarity === 'BULLISH'
            ? '#0ECB81'
            : polarity === 'BEARISH'
              ? '#F6465D'
              : '#A855F7';

        const showLabel = isSelected || (barIdx - lastLabeledIdx >= 5 && !isNearOccupied(barIdx, 2));
        let labelText = '';
        if (showLabel) {
          const tag =
            polarity === 'BULLISH'
              ? 'SA多'
              : polarity === 'BEARISH'
                ? 'SA空'
                : primary.eventType === 'ANALYSIS'
                  ? 'SA研'
                  : 'SA讯';
          labelText = list.length > 1 ? `${tag}+${list.length - 1}` : tag;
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
    const canAddAtPrice = (price: number, minSeparationPct = 0.9) =>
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

    // Draw active position horizontal cost-basis price line (highest priority alongside AI pinned level)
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
          color: inProfit ? '#0ECB81' : '#F59E0B',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `${sourceTag} ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(1)}%`,
        },
        true
      );
    }

    // Draw Take-Profit (TP) line
    if (takeProfitPrice !== null && Number.isFinite(takeProfitPrice) && takeProfitPrice > 0) {
      addLine(
        {
          price: takeProfitPrice,
          color: '#0ECB81',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: '止盈 TP',
        },
        true
      );
    }

    // Draw Stop-Loss (SL) line
    if (stopLossPrice !== null && Number.isFinite(stopLossPrice) && stopLossPrice > 0) {
      addLine(
        {
          price: stopLossPrice,
          color: '#F6465D',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: '止损 SL',
        },
        true
      );
    }

    // Draw resting OPEN limit order lines directly on K-line chart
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
              ? `挂单·开多 ${ord.quantity}`
              : ord.futuresAction === 'OPEN_SHORT'
                ? `挂单·开空 ${ord.quantity}`
                : ord.futuresAction === 'CLOSE_LONG'
                  ? `挂单·平多 ${ord.quantity}`
                  : `挂单·平空 ${ord.quantity}`
            : ord.side === 'BUY'
              ? `挂单·限价买 ${ord.quantity}`
              : `挂单·限价卖 ${ord.quantity}`;
        addLine(
          {
            price: ord.price,
            color: isLongSide ? '#38BDF8' : '#FB7185',
            lineWidth: 2,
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
          ? '#0ECB81'
          : aiPinnedLevel.kind === 'RESISTANCE'
            ? '#F6465D'
            : aiPinnedLevel.kind === 'INVALIDATION'
              ? '#F59E0B'
              : '#38BDF8';
      addLine(
        {
          price: aiPinnedLevel.price,
          color,
          lineWidth: 2,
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
            color: pol === 'BULLISH' ? '#0ECB81' : pol === 'BEARISH' ? '#F6465D' : '#A855F7',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: 'SA事件价',
          },
          true
        );
      }
    }

    if (showIctLayer && ictAnalysis) {
      if (ictAnalysis.dealingRange) {
        addLine({
          price: ictAnalysis.dealingRange.equilibrium,
          color: 'rgba(168, 85, 247, 0.7)',
          lineWidth: 1,
          lineStyle: LineStyle.SparseDotted,
          axisLabelVisible: true,
          title: 'EQ 50%',
        });
      }

      const nearestBullOb = [...ictAnalysis.activeBullishObs].sort(
        (a, b) => Math.abs(a.high - lastClose) - Math.abs(b.high - lastClose)
      )[0];
      if (nearestBullOb) {
        addLine({
          price: nearestBullOb.high,
          color: 'rgba(56, 189, 248, 0.78)',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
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
          color: 'rgba(251, 146, 60, 0.78)',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: '空OB',
        });
      }

      const nearestBullFvg = [...ictAnalysis.activeBullishFvgs].sort(
        (a, b) => Math.abs(a.midpoint - lastClose) - Math.abs(b.midpoint - lastClose)
      )[0];
      if (nearestBullFvg) {
        addLine({
          price: nearestBullFvg.midpoint,
          color: 'rgba(14, 203, 129, 0.72)',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '多FVG',
        });
      }

      const nearestBearFvg = [...ictAnalysis.activeBearishFvgs].sort(
        (a, b) => Math.abs(a.midpoint - lastClose) - Math.abs(b.midpoint - lastClose)
      )[0];
      if (nearestBearFvg) {
        addLine({
          price: nearestBearFvg.midpoint,
          color: 'rgba(246, 70, 93, 0.72)',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '空FVG',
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
            from: Math.max(0, candles.length - 160),
            to: candles.length + 6,
          });
        } else {
          chartRef.current?.timeScale().fitContent();
        }
      }
    }

    recomputeAnchoredBox();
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
    inspectedCandleTime,
    precision,
    recomputeAnchoredBox,
  ]);

  // Close right-click context menu on outside click, Escape, or symbol/brush change
  useEffect(() => {
    setContextMenu(null);
  }, [symbol, brushMode]);

  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (ev: MouseEvent) => {
      if (contextMenuRef.current && contextMenuRef.current.contains(ev.target as Node)) {
        return;
      }
      setContextMenu(null);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setContextMenu(null);
      }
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
    if (brushMode || !onChartQuickOrder) return;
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
      to: candles.length + 5,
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
      const idx = Math.max(0, Math.min(list.length - 1, Math.round(logical)));
      return list[idx].time;
    }

    const plotWidth = Math.max(1, el.clientWidth - 62);
    const ratio = Math.max(0, Math.min(1, px / plotWidth));
    const idx = Math.max(0, Math.min(list.length - 1, Math.round(ratio * (list.length - 1))));
    return list[idx].time;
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
      // Short click inside brush mode acts as clicking a single candle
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
      return { spanDays: 0, spanLabel: '', rangeButtons: [] as Array<{ key: '1M' | '3M' | '6M' | '1Y' | '3Y' | 'ALL'; label: string; days: number | 'ALL' }> };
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

  return (
    <div
      className={`relative w-full bg-[#090A0D] flex flex-col ${fillContainer ? 'h-full flex-1' : ''}`}
      data-testid="tradingview-chart-wrapper"
      data-candle-count={candles.length}
      data-history-span={historyMeta.spanLabel}
      data-position-cost={positionCostPrice ?? ''}
      data-tp-price={takeProfitPrice ?? ''}
      data-sl-price={stopLossPrice ?? ''}
      data-open-orders-count={openOrders.length}
      data-position-fills-in-window={showPositionLayer ? inWindowFillCount : 0}
    >
      <div
        className={`relative w-full ${fillContainer ? 'flex-1 min-h-0' : ''}`}
        onContextMenu={handleChartContextMenu}
      >
        {legend && (
          <div className="pointer-events-none absolute top-2.5 left-3 right-48 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums">
            <span className="text-neutral-500">
              开 <span className="text-neutral-200">{fmt(legend.open)}</span>
            </span>
            <span className="text-neutral-500">
              高 <span className="text-neutral-200">{fmt(legend.high)}</span>
            </span>
            <span className="text-neutral-500">
              低 <span className="text-neutral-200">{fmt(legend.low)}</span>
            </span>
            <span className="text-neutral-500">
              收{' '}
              <span className={legend.changePct >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}>
                {fmt(legend.close)} ({legend.changePct >= 0 ? '+' : ''}
                {legend.changePct.toFixed(2)}%)
              </span>
            </span>
            {showMaLines && legend.fast !== null && (
              <span className="text-sky-400">
                {maType}({fastPeriod}) {fmt(legend.fast)}
              </span>
            )}
            {showMaLines && legend.slow !== null && (
              <span className="text-amber-400">
                {maType}({slowPeriod}) {fmt(legend.slow)}
              </span>
            )}
            {showEma50 && legend.ema50 !== null && (
              <span className="text-violet-400">EMA(50) {fmt(legend.ema50)}</span>
            )}
            {showEma200 && legend.ema200 !== null && (
              <span className="text-pink-400">EMA(200) {fmt(legend.ema200)}</span>
            )}
            {showSma20 && legend.sma20 !== null && (
              <span className="text-teal-300">SMA(20) {fmt(legend.sma20)}</span>
            )}
            {showBollinger && legend.bollUpper !== null && legend.bollLower !== null && (
              <span className="text-blue-400">
                BOLL {fmt(legend.bollUpper)}/{fmt(legend.bollLower)}
              </span>
            )}
            {showVwap && legend.vwap !== null && (
              <span className="text-yellow-300">VWAP {fmt(legend.vwap)}</span>
            )}
            {showIctLayer && ictAnalysis && (
              <span className="text-cyan-300">
                ICT·
                {ictAnalysis.bias === 'BULLISH'
                  ? '看涨'
                  : ictAnalysis.bias === 'BEARISH'
                    ? '看跌'
                    : '震荡'}
                {ictAnalysis.dealingRange
                  ? `(${ictAnalysis.dealingRange.zone === 'DISCOUNT' ? '折价' : ictAnalysis.dealingRange.zone === 'PREMIUM' ? '溢价' : '均衡'}${ictAnalysis.dealingRange.currentPricePct.toFixed(0)}%)`
                  : ''}
              </span>
            )}
            {showPositionLayer && positionCostPrice !== null && positionCostPrice > 0 && (
              <span
                data-testid="chart-cost-legend"
                className={`px-1.5 py-0.5 rounded border ${
                  (liveCostDiffPct ?? 0) >= 0
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-[#0ECB81]'
                    : 'border-amber-500/45 bg-amber-500/10 text-amber-300'
                }`}
              >
                {positionCostSource === 'MANUAL' ? '校准成本' : '成本均价'}{' '}
                {fmt(positionCostPrice)}
                {liveCostDiffPct !== null
                  ? ` (${liveCostDiffPct >= 0 ? '+' : ''}${liveCostDiffPct.toFixed(2)}%)`
                  : ''}
                {positionQty && positionQty >= 0.0001
                  ? ` · 持仓 ${Number(positionQty.toFixed(4))}`
                  : positionQty && positionQty > 0
                    ? ' · 持仓 <0.0001'
                    : ''}
              </span>
            )}
            {showPositionLayer && inWindowFillCount > 0 && (
              <span
                data-testid="chart-fills-legend"
                className="text-amber-300"
              >
                加减仓锚点 {inWindowFillCount} 笔
              </span>
            )}
          </div>
        )}

        {/* Active Brush Mode Instruction Banner */}
        {brushMode && (
          <div
            data-testid="brush-mode-banner"
            className="pointer-events-none absolute top-9 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded border border-amber-400/50 bg-[#141720]/95 px-3 py-1.5 text-[11px] text-amber-200 shadow-lg"
          >
            <Brush className="h-3.5 w-3.5 text-amber-300" />
            <span>画笔框选模式已开启：按住左键在 K 线上拖动选区，松开即召唤 AI 复盘与策略答疑</span>
          </div>
        )}

        {/* Click-Candle Quick Q&A Action Chip */}
        {!brushMode && !selectedRegion && inspectedCandleObj && (
          <div
            data-testid="inspected-candle-chip"
            className="absolute bottom-9 left-3 z-20 inline-flex items-center gap-2 rounded border border-sky-500/45 bg-[#0D1320]/95 px-2.5 py-1.5 text-[11px] shadow-lg"
          >
            <Crosshair className="h-3.5 w-3.5 text-sky-400 shrink-0" />
            <span className="font-mono text-sky-100">
              已点选{' '}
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
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#2563EB] hover:bg-[#3B82F6] text-[11px] font-medium text-white transition-colors"
              >
                <Sparkles className="h-3 w-3" />
                <span>AI 解释这根K线</span>
              </button>
            )}
            {onClearInspectedCandle && (
              <button
                type="button"
                onClick={onClearInspectedCandle}
                aria-label="取消点选 K 线"
                className="p-0.5 text-neutral-400 hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {/* Floating Historical Trade Fill Crosshair Overlay */}
        {showPositionLayer && hoveredTradeFills.length > 0 && !brushMode && (
          <div className="pointer-events-none absolute top-9 left-3 right-48 z-20 flex flex-wrap items-center gap-2 rounded border border-amber-500/40 bg-[#0D1017]/95 px-2.5 py-1.5 text-[11px] font-mono shadow-md">
            <span className="font-sans font-semibold text-amber-300 shrink-0">
              本K线操作记录 ({hoveredTradeFills.length})
            </span>
            {hoveredTradeFills.slice(0, 3).map((fill) => {
              const actMeta = POSITION_ACTION_META[fill.action];
              return (
                <span key={fill.id} className="inline-flex items-center gap-1.5 text-neutral-200">
                  <span
                    className={`font-sans font-semibold ${
                      fill.side === 'BUY' ? 'text-[#0ECB81]' : 'text-[#F59E0B]'
                    }`}
                  >
                    {actMeta.shortLabel}
                  </span>
                  <span>
                    {Number(fill.quantity.toFixed(4))} @ {fmt(fill.price)}
                  </span>
                  <span className="text-neutral-500 font-sans">
                    ({fill.source === 'LIVE_EXCHANGE' ? '实盘' : '模拟'})
                  </span>
                </span>
              );
            })}
            {hoveredTradeFills.length > 3 && (
              <span className="text-neutral-400">+{hoveredTradeFills.length - 3} 笔</span>
            )}
          </div>
        )}

        {/* Floating Multi-Source Sentiment Event Crosshair Overlay */}
        {showSentimentLayer && activeHoverEvent && hoveredTradeFills.length === 0 && !brushMode && (
          <div className="pointer-events-none absolute top-8 left-3 right-48 z-10 flex items-center gap-2 rounded border border-[#262C3B] bg-[#0D1017]/95 px-2.5 py-1.5 text-[11px] shadow-md">
            <span className="font-mono text-purple-400 font-semibold shrink-0">
              {activeHoverEvent.providerName ?? 'Seeking Alpha'}
            </span>
            <span
              className={`font-semibold shrink-0 ${
                (activeHoverEvent.aiAnalysis?.polarity ?? activeHoverEvent.baselinePolarity) ===
                'BULLISH'
                  ? 'text-[#0ECB81]'
                  : (activeHoverEvent.aiAnalysis?.polarity ?? activeHoverEvent.baselinePolarity) ===
                      'BEARISH'
                    ? 'text-[#F6465D]'
                    : 'text-purple-300'
              }`}
            >
              {(activeHoverEvent.aiAnalysis?.polarity ?? activeHoverEvent.baselinePolarity) ===
              'BULLISH'
                ? '偏多'
                : (activeHoverEvent.aiAnalysis?.polarity ?? activeHoverEvent.baselinePolarity) ===
                    'BEARISH'
                  ? '偏空'
                  : '中性'}
            </span>
            <span className="text-neutral-200 truncate">
              {activeHoverEvent.aiAnalysis?.chineseHeadline ?? activeHoverEvent.title}
            </span>
            {hoveredEvents.length > 1 && (
              <span className="font-mono text-neutral-500 shrink-0">
                (+{hoveredEvents.length - 1} 条同K线事件)
              </span>
            )}
            <span className="text-neutral-500 shrink-0 ml-auto hidden md:inline">
              点击K线查看完整分析
            </span>
          </div>
        )}

        <div className="hidden sm:inline-flex absolute top-2 right-20 z-10 items-center gap-1.5">
          <button
            type="button"
            onClick={handleFitContent}
            aria-label="重置图表缩放视野"
            title="重置缩放视野"
            className="inline-flex items-center gap-1 rounded border border-[#242936] bg-[#13161D]/90 px-2 py-1 text-[11px] text-neutral-300 hover:bg-[#1C212C] hover:text-white transition-colors whitespace-nowrap"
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
                  ? 'border-blue-500/45 bg-blue-600/20 text-blue-200 hover:bg-blue-600/30'
                  : 'border-[#242936] bg-[#13161D]/90 text-neutral-300 hover:bg-[#1C212C] hover:text-white'
              }`}
            >
              {isImmersive ? (
                <>
                  <Minimize2 className="h-3 w-3" />
                  <span>退出沉浸</span>
                </>
              ) : (
                <>
                  <Expand className="h-3 w-3" />
                  <span>沉浸全屏</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Chart Canvas */}
        <div
          ref={containerRef}
          className={fillContainer ? 'w-full h-full' : 'w-full'}
          style={fillContainer ? undefined : { height }}
        />

        {/* Persisted Highlight Box for Brush-Selected Region */}
        {selectedRegion && anchoredBox && (
          <div
            data-testid="selected-region-overlay"
            className="pointer-events-none absolute top-8 bottom-7 z-10 border-x-2 border-amber-400/80 bg-amber-400/10"
            style={{ left: `${anchoredBox.left}px`, width: `${anchoredBox.width}px` }}
          >
            <div className="pointer-events-auto inline-flex items-center gap-1.5 px-2 py-0.5 bg-[#161922]/95 border border-amber-400/60 rounded text-[10px] font-mono text-amber-200 whitespace-nowrap shadow">
              <span>
                框选 {selectedRegion.barCount} 根K线 ({selectedRegion.priceChangePct >= 0 ? '+' : ''}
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
                className="pointer-events-none absolute top-6 bottom-7 border-2 border-sky-400 bg-sky-400/15"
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
              className="absolute z-40 w-64 rounded-md border border-[#2C3345] bg-[#11151F]/95 shadow-2xl backdrop-blur-sm overflow-hidden text-xs"
            >
              <div className="px-3 py-2 border-b border-[#1E2432] bg-[#0B0E16] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-white tabular-nums">
                    @ {fmt(contextMenu.price)} {currency}
                  </div>
                  <div className="text-[10px] font-mono text-neutral-400">
                    相对现价 {diffPct >= 0 ? '+' : ''}
                    {diffPct.toFixed(2)}%
                    {isLiveMode ? ' · 实盘带入面板' : ' · 模拟直挂'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setContextMenu(null)}
                  aria-label="关闭右键菜单"
                  className="p-0.5 text-neutral-500 hover:text-white"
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
                  className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-emerald-500/15 transition-colors"
                >
                  <span className="font-medium text-[#0ECB81]">
                    {buyLabel}
                    <span className="font-mono text-[11px] text-emerald-300/80">{qtyTag}</span>
                  </span>
                  <span className="text-[10px] font-mono text-neutral-400">
                    {isBelowMarket ? '低吸挂单' : '突破 / 即时成交'}
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-testid="ctx-limit-sell-short"
                  onClick={() => triggerContextAction('LIMIT_SELL_SHORT')}
                  className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-rose-500/15 transition-colors"
                >
                  <span className="font-medium text-[#F6465D]">
                    {sellLabel}
                    <span className="font-mono text-[11px] text-rose-300/80">{qtyTag}</span>
                  </span>
                  <span className="text-[10px] font-mono text-neutral-400">
                    {!isBelowMarket ? '高抛 / 挂空' : '追空 / 即时成交'}
                  </span>
                </button>

                <div className="my-1 border-t border-[#1E2432]" />

                <button
                  type="button"
                  role="menuitem"
                  data-testid="ctx-set-tp"
                  onClick={() => triggerContextAction('SET_TAKE_PROFIT')}
                  className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[#1A2030] transition-colors"
                >
                  <span className="text-emerald-300">
                    {hasActivePosition
                      ? `设${activePositionSide === 'SHORT' ? '空仓' : '持仓'}止盈 (TP)`
                      : '设为下单止盈价 (TP)'}
                  </span>
                  <span className="font-mono text-[10px] text-neutral-400">
                    {fmt(contextMenu.price)}
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-testid="ctx-set-sl"
                  onClick={() => triggerContextAction('SET_STOP_LOSS')}
                  className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[#1A2030] transition-colors"
                >
                  <span className="text-rose-300">
                    {hasActivePosition
                      ? `设${activePositionSide === 'SHORT' ? '空仓' : '持仓'}止损 (SL)`
                      : '设为下单止损价 (SL)'}
                  </span>
                  <span className="font-mono text-[10px] text-neutral-400">
                    {fmt(contextMenu.price)}
                  </span>
                </button>

                <div className="my-1 border-t border-[#1E2432]" />

                <button
                  type="button"
                  role="menuitem"
                  data-testid="ctx-prefill-limit"
                  onClick={() => triggerContextAction('PREFILL_LIMIT')}
                  className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-sky-300 hover:bg-sky-500/15 transition-colors"
                >
                  <span>带入右侧限价面板微调</span>
                  <span className="font-mono text-[10px] text-neutral-500">LIMIT</span>
                </button>
              </div>
            </div>
          );
        })()}

        {children}
      </div>

      {/* Compact Synchronized Oscillator Bar when RSI(14) or MACD is enabled */}
      {showOscillatorStrip && legend && (
        <div
          data-testid="oscillator-telemetry-strip"
          className="px-3.5 py-1.5 border-t border-[#181C26] bg-[#0B0D13] flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] font-mono tabular-nums"
        >
          {showRsi && (
            <div className="flex items-center gap-2">
              <span className="text-neutral-500">RSI(14)</span>
              <span
                className={`font-semibold ${
                  legend.rsi14 === null
                    ? 'text-neutral-500'
                    : legend.rsi14 >= 70
                      ? 'text-[#F6465D]'
                      : legend.rsi14 <= 30
                        ? 'text-[#0ECB81]'
                        : 'text-emerald-300'
                }`}
              >
                {legend.rsi14 !== null ? legend.rsi14.toFixed(1) : '—'}
              </span>
              {legend.rsi14 !== null && (
                <span className="font-sans text-[10px] text-neutral-400">
                  {legend.rsi14 >= 70 ? '超买区' : legend.rsi14 <= 30 ? '超卖区' : '中性区间'}
                </span>
              )}
            </div>
          )}
          {showMacd && (
            <div className="flex items-center gap-2.5">
              <span className="text-neutral-500">MACD(12,26,9)</span>
              <span className="text-sky-300">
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
                    ? 'text-neutral-500'
                    : legend.macdHist >= 0
                      ? 'text-[#0ECB81]'
                      : 'text-[#F6465D]'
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

      {/* TradingView-style Quick Multi-Year Range Bar & History Span Telemetry */}
      {candles.length > 0 && (
        <div
          data-testid="chart-range-bar"
          className="px-3 py-1 border-t border-[#181C26] bg-[#0B0D12] flex flex-wrap items-center justify-between gap-2 text-[11px]"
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
                      ? 'bg-[#2563EB] text-white font-medium'
                      : 'text-neutral-400 hover:text-white hover:bg-[#161B26]'
                  }`}
                >
                  {btn.label}
                </button>
              ))
            ) : (
              <span className="text-neutral-500 font-sans">可向左拖拽查看历史 K 线 · 滚轮缩放</span>
            )}
          </div>
          <div className="flex items-center gap-3 font-mono tabular-nums text-neutral-400">
            {onChartQuickOrder && (
              <span className="hidden md:inline font-sans text-[11px] text-neutral-500">
                右键K线快速挂单 / 设止盈止损
              </span>
            )}
            <div className="flex items-center gap-2">
              <span className="text-neutral-500 font-sans">历史跨度</span>
              <span className="text-neutral-300">{historyMeta.spanLabel}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
