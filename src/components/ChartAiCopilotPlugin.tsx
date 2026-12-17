import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Brush,
  Cpu,
  Crosshair,
  GripHorizontal,
  Loader2,
  Maximize2,
  Minus,
  Pin,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { CHART_AI_MODEL_OPTIONS } from '../quant/chartRegion';
import {
  AGENT_PROVIDER_PREF_EVENT,
  loadAgentProviderPref,
  type AgentProviderPref,
} from '../lib/agentProviderPrefs';
import {
  applyFloatingDrag,
  applyFloatingResize,
  clampFloatingRect,
  FLOATING_AI_COLLAPSED_HEIGHT,
  getDefaultFloatingAiRect,
  type FloatingRect,
} from '../quant/floatingWindow';
import type {
  AnchoredSentimentEvent,
  AnchoredTradeFill,
  Candle,
  ChartAiBreakdown,
  ChartAiMessage,
  ChartAiModelPreset,
  ChartAiPriceLevel,
  ChartIndicatorId,
  ChartSelectedRegion,
  IctAnalysisResult,
  MaStrategyConfig,
  SymbolId,
  Timeframe,
} from '../quant/types';

interface ChartAiCopilotPluginProps {
  open: boolean;
  symbol: SymbolId;
  symbolName: string;
  timeframe: Timeframe;
  precision: number;
  currency: string;
  candles: Candle[];
  strategyConfig: MaStrategyConfig;
  ictAnalysis?: IctAnalysisResult;
  sentimentEvents?: AnchoredSentimentEvent[];
  positionCostPrice?: number | null;
  positionQty?: number | null;
  positionFills?: AnchoredTradeFill[];
  activeIndicators?: ChartIndicatorId[];
  inspectedCandleTime: number | null;
  selectedRegion: ChartSelectedRegion | null;
  brushMode: boolean;
  pinnedPriceLevel: ChartAiPriceLevel | null;
  modelPreset: ChartAiModelPreset;
  externalPrompt?: { id: string; text: string } | null;
  onChangeModelPreset: (preset: ChartAiModelPreset) => void;
  onToggleBrushMode: () => void;
  onClearInspectedCandle: () => void;
  onClearSelectedRegion: () => void;
  onPinPriceLevel: (level: ChartAiPriceLevel | null) => void;
  onClose: () => void;
}

const LEVEL_KIND_META: Record<
  ChartAiPriceLevel['kind'],
  { label: string; colorClass: string; borderClass: string }
> = {
  SUPPORT: {
    label: '支撑/需求',
    colorClass: 'text-[#0ECB81]',
    borderClass: 'border-emerald-500/35 bg-emerald-500/10',
  },
  RESISTANCE: {
    label: '阻力/供给',
    colorClass: 'text-[#F6465D]',
    borderClass: 'border-rose-500/35 bg-rose-500/10',
  },
  INVALIDATION: {
    label: '结构失效',
    colorClass: 'text-amber-300',
    borderClass: 'border-amber-500/35 bg-amber-500/10',
  },
  TARGET: {
    label: '流动性目标',
    colorClass: 'text-sky-300',
    borderClass: 'border-sky-500/35 bg-sky-500/10',
  },
};

const EMPTY_SENTIMENT_EVENTS: AnchoredSentimentEvent[] = [];
const EMPTY_POSITION_FILLS: AnchoredTradeFill[] = [];
const FLOATING_RECT_STORAGE_KEY = 'quantdesk_ai_floating_rect_v1';

function getViewportSize() {
  if (typeof window === 'undefined') return { width: 1440, height: 900 };
  return { width: window.innerWidth, height: window.innerHeight };
}

function loadInitialFloatingRect(): FloatingRect {
  const viewport = getViewportSize();
  if (typeof window === 'undefined') return getDefaultFloatingAiRect(viewport);
  try {
    const raw = window.localStorage.getItem(FLOATING_RECT_STORAGE_KEY);
    if (!raw) return getDefaultFloatingAiRect(viewport);
    const parsed = JSON.parse(raw) as Partial<FloatingRect>;
    if (
      typeof parsed?.x === 'number' &&
      typeof parsed?.y === 'number' &&
      typeof parsed?.width === 'number' &&
      typeof parsed?.height === 'number' &&
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y) &&
      Number.isFinite(parsed.width) &&
      Number.isFinite(parsed.height)
    ) {
      return clampFloatingRect(
        { x: parsed.x, y: parsed.y, width: parsed.width, height: parsed.height },
        viewport,
        false
      );
    }
  } catch {
    // ignore malformed storage
  }
  return getDefaultFloatingAiRect(viewport);
}

export function ChartAiCopilotPlugin({
  open,
  symbol,
  symbolName,
  timeframe,
  precision,
  currency,
  candles,
  strategyConfig,
  ictAnalysis,
  sentimentEvents = EMPTY_SENTIMENT_EVENTS,
  positionCostPrice = null,
  positionQty = null,
  positionFills = EMPTY_POSITION_FILLS,
  activeIndicators = [],
  inspectedCandleTime,
  selectedRegion,
  brushMode,
  pinnedPriceLevel,
  modelPreset,
  externalPrompt = null,
  onChangeModelPreset,
  onToggleBrushMode,
  onClearInspectedCandle,
  onClearSelectedRegion,
  onPinPriceLevel,
  onClose,
}: ChartAiCopilotPluginProps) {
  const [activeMode, setActiveMode] = useState<'breakdown' | 'qa'>('breakdown');
  const [breakdownByKey, setBreakdownByKey] = useState<Record<string, ChartAiBreakdown>>({});
  const [messagesByKey, setMessagesByKey] = useState<Record<string, ChartAiMessage[]>>({});
  const [loadingBreakdown, setLoadingBreakdown] = useState(false);
  const [loadingQa, setLoadingQa] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [questionInput, setQuestionInput] = useState('');
  const [floatingRect, setFloatingRect] = useState<FloatingRect>(() => loadInitialFloatingRect());
  const [collapsed, setCollapsed] = useState(false);
  const [interactionMode, setInteractionMode] = useState<'idle' | 'drag' | 'resize'>('idle');
  const [agentPref, setAgentPref] = useState<AgentProviderPref>(() => loadAgentProviderPref());
  const [useActiveAgentEngine, setUseActiveAgentEngine] = useState<boolean>(
    () => loadAgentProviderPref().provider !== 'gemini'
  );
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const lastExternalPromptIdRef = useRef<string | null>(null);
  const rectRef = useRef<FloatingRect>(floatingRect);
  rectRef.current = floatingRect;

  useEffect(() => {
    const onPrefUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<AgentProviderPref>).detail;
      if (detail) {
        setAgentPref(detail);
        if (detail.provider !== 'gemini') {
          setUseActiveAgentEngine(true);
        }
      }
    };
    window.addEventListener(AGENT_PROVIDER_PREF_EVENT, onPrefUpdated);
    return () => window.removeEventListener(AGENT_PROVIDER_PREF_EVENT, onPrefUpdated);
  }, []);

  const contextKey = `${symbol}:${timeframe}`;
  const currentBreakdown = breakdownByKey[contextKey] ?? null;
  const currentMessages = messagesByKey[contextKey] ?? [];

  // Persist floating window geometry whenever user stops moving/resizing
  useEffect(() => {
    if (interactionMode !== 'idle' || typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(FLOATING_RECT_STORAGE_KEY, JSON.stringify(floatingRect));
    } catch {
      // ignore storage quota errors
    }
  }, [floatingRect, interactionMode]);

  // Keep floating panel inside viewport when browser window resizes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleViewportResize = () => {
      setFloatingRect((prev) => clampFloatingRect(prev, getViewportSize(), collapsed));
    };
    window.addEventListener('resize', handleViewportResize);
    return () => window.removeEventListener('resize', handleViewportResize);
  }, [collapsed]);

  // Auto-expand when user finishes a brush selection or triggers an external prompt
  useEffect(() => {
    if (open && (selectedRegion || externalPrompt)) {
      setCollapsed(false);
    }
  }, [open, selectedRegion, externalPrompt]);

  const handleStartDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, select, input, textarea, a')) return;
      e.preventDefault();

      const startX = e.clientX;
      const startY = e.clientY;
      const startRect = rectRef.current;
      setInteractionMode('drag');

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        setFloatingRect(applyFloatingDrag(startRect, dx, dy, getViewportSize(), collapsed));
      };

      const handlePointerEnd = () => {
        setInteractionMode('idle');
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerEnd);
        window.removeEventListener('pointercancel', handlePointerEnd);
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerEnd);
      window.addEventListener('pointercancel', handlePointerEnd);
    },
    [collapsed]
  );

  const handleStartResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = rectRef.current;
    setInteractionMode('resize');

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      setFloatingRect(applyFloatingResize(startRect, dx, dy, getViewportSize()));
    };

    const handlePointerEnd = () => {
      setInteractionMode('idle');
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);
  }, []);

  const handleResetFloatingRect = useCallback(() => {
    setCollapsed(false);
    setFloatingRect(getDefaultFloatingAiRect(getViewportSize()));
  }, []);

  const handleToggleCollapse = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      setFloatingRect((cur) => clampFloatingRect(cur, getViewportSize(), next));
      return next;
    });
  }, []);

  const inspectedCandle = useMemo(() => {
    if (!inspectedCandleTime) return null;
    return candles.find((c) => c.time === inspectedCandleTime) ?? null;
  }, [candles, inspectedCandleTime]);

  const latestSentimentHeadline = useMemo(() => {
    const first = sentimentEvents.find((e) => e.inChartWindow) ?? sentimentEvents[0];
    return first ? first.aiAnalysis?.chineseHeadline ?? first.title : undefined;
  }, [sentimentEvents]);

  useEffect(() => {
    if (activeMode === 'qa') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [currentMessages.length, activeMode]);

  useEffect(() => {
    setErrorText(null);
  }, [contextKey]);

  const selectAiCandleWindow = (maxBars = 180): Candle[] => {
    if (candles.length <= maxBars) return candles;

    if (selectedRegion) {
      let startIdx = candles.findIndex((c) => c.time >= selectedRegion.startTime);
      let endIdx = candles.length - 1;
      for (let i = candles.length - 1; i >= 0; i--) {
        if (candles[i].time <= selectedRegion.endTime) {
          endIdx = i;
          break;
        }
      }
      if (startIdx < 0) startIdx = Math.max(0, candles.length - maxBars);
      if (endIdx < startIdx) endIdx = startIdx;
      const span = endIdx - startIdx + 1;
      if (span <= maxBars) {
        const extra = maxBars - span;
        const padLeft = Math.floor(extra * 0.65);
        const from = Math.max(0, startIdx - padLeft);
        const to = Math.min(candles.length, from + maxBars);
        const adjFrom = Math.max(0, to - maxBars);
        return candles.slice(adjFrom, to);
      }
      // Region spans more than maxBars (e.g. multi-year drag): preserve start/end and evenly sample
      const sampled: Candle[] = [];
      const step = (span - 1) / (maxBars - 1);
      for (let i = 0; i < maxBars; i++) {
        const idx = startIdx + Math.round(i * step);
        sampled.push(candles[Math.min(endIdx, idx)]);
      }
      return sampled;
    }

    if (inspectedCandleTime) {
      const idx = candles.findIndex((c) => c.time === inspectedCandleTime);
      if (idx >= 0) {
        const from = Math.max(0, idx - Math.floor(maxBars * 0.65));
        const to = Math.min(candles.length, from + maxBars);
        const adjFrom = Math.max(0, to - maxBars);
        return candles.slice(adjFrom, to);
      }
    }

    return candles.slice(-maxBars);
  };

  const buildPayloadBase = () => {
    const lastClose = candles.length > 0 ? candles[candles.length - 1].close : 0;
    const unrealizedPnlPct =
      positionCostPrice && positionCostPrice > 0 && lastClose > 0
        ? ((lastClose - positionCostPrice) / positionCostPrice) * 100
        : null;
    return {
      symbol,
      symbolName,
      timeframe,
      precision,
      currency,
      candles: selectAiCandleWindow(180),
      strategy: {
        mode: strategyConfig.strategyMode ?? 'MA_ICT_CONFLUENCE',
        maType: strategyConfig.maType,
        fastPeriod: strategyConfig.fastPeriod,
        slowPeriod: strategyConfig.slowPeriod,
        ictSwingLookback: strategyConfig.ictSwingLookback ?? 3,
      },
      inspectedCandleTime,
      selectedRegion: selectedRegion
        ? { startTime: selectedRegion.startTime, endTime: selectedRegion.endTime }
        : null,
      activeIndicators,
      modelPreset,
      ...(useActiveAgentEngine && agentPref.provider !== 'gemini'
        ? {
            provider: agentPref.provider,
            modelId: agentPref.modelId,
            wireApi: agentPref.wireApi,
            ollamaBaseUrl:
              agentPref.provider === 'ollama' ? agentPref.ollamaBaseUrl : undefined,
          }
        : {}),
      recentSentimentHeadline: latestSentimentHeadline,
      positionContext:
        positionCostPrice || positionFills.length > 0
          ? {
              avgCostPrice: positionCostPrice,
              quantity: positionQty,
              unrealizedPnlPct,
              recentFills: positionFills.slice(-8).map((f) => ({
                action: f.action,
                price: f.price,
                quantity: f.quantity,
                timestamp: f.timestamp,
              })),
            }
          : undefined,
    };
  };

  const handleRunBreakdown = async () => {
    if (loadingBreakdown) return;
    setLoadingBreakdown(true);
    setErrorText(null);
    setActiveMode('breakdown');
    try {
      const res = await fetch('/api/ai/chart-explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...buildPayloadBase(),
          mode: 'breakdown',
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        breakdown?: ChartAiBreakdown;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.breakdown) {
        setErrorText(data.error || 'AI 盘面解盘请求失败，请稍后重试。');
        return;
      }
      setBreakdownByKey((prev) => ({ ...prev, [contextKey]: data.breakdown! }));
    } catch {
      setErrorText('无法连接 AI 解盘服务，请检查网络或稍后重试。');
    } finally {
      setLoadingBreakdown(false);
    }
  };

  const handleAskQuestion = async (rawQuestion: string) => {
    const q = rawQuestion.trim();
    if (!q || loadingQa) return;
    setActiveMode('qa');
    setQuestionInput('');
    setErrorText(null);

    const userMsg: ChartAiMessage = {
      id: `u_${Date.now().toString(36)}`,
      role: 'user',
      content: q,
      timestamp: Math.floor(Date.now() / 1000),
    };

    const nextHistory = [...currentMessages, userMsg];
    setMessagesByKey((prev) => ({
      ...prev,
      [contextKey]: nextHistory.slice(-16),
    }));
    setLoadingQa(true);

    try {
      const res = await fetch('/api/ai/chart-explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...buildPayloadBase(),
          mode: 'qa',
          question: q,
          history: currentMessages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        answer?: string;
        keyLevels?: ChartAiPriceLevel[];
        model?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.answer) {
        setErrorText(data.error || 'AI 问答请求失败，请稍后重试。');
        return;
      }

      const aiMsg: ChartAiMessage = {
        id: `a_${Date.now().toString(36)}`,
        role: 'assistant',
        content: data.answer,
        keyLevels: data.keyLevels,
        model: data.model,
        timestamp: Math.floor(Date.now() / 1000),
      };

      setMessagesByKey((prev) => ({
        ...prev,
        [contextKey]: [...(prev[contextKey] ?? []), aiMsg].slice(-16),
      }));
    } catch {
      setErrorText('无法连接 AI 解盘服务，请检查网络后重试。');
    } finally {
      setLoadingQa(false);
    }
  };

  // Trigger external one-click study prompt (e.g., from clicked candle or strategy study alert)
  useEffect(() => {
    if (!open || !externalPrompt) return;
    if (lastExternalPromptIdRef.current === externalPrompt.id) return;
    lastExternalPromptIdRef.current = externalPrompt.id;
    void handleAskQuestion(externalPrompt.text);
  });

  if (!open) return null;

  const fmt = (v: number) =>
    v.toLocaleString('en-US', {
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    });

  const quickPrompts = selectedRegion
    ? [
        '请用均线 + ICT 价格行为帮我完整复盘刚框选的这段走势',
        '框选区间内有哪些关键入场点、订单块/FVG 和止损失效位？',
        '如果把这段走势总结成一条学习提醒规则，该怎么设定触发条件？',
      ]
    : [
        ...(inspectedCandle
          ? ['结合均线与 ICT 结构，解释我刚点选的这根 K 线代表什么资金行为？']
          : []),
        '当前是否处于 ICT 折价区或 OTE 回调学习观察位？',
        '帮我拆解当前图上最关键的 FVG 和订单块 (OB)',
        '均线排列、已叠加指标和 ICT 市场结构现在是共振还是背离？',
      ];

  const ictBiasLabel =
    ictAnalysis?.bias === 'BULLISH'
      ? '看涨结构'
      : ictAnalysis?.bias === 'BEARISH'
        ? '看跌结构'
        : '震荡结构';
  const ictBiasTone =
    ictAnalysis?.bias === 'BULLISH'
      ? 'text-[#0ECB81]'
      : ictAnalysis?.bias === 'BEARISH'
        ? 'text-[#F6465D]'
        : 'text-amber-300';

  const dr = ictAnalysis?.dealingRange;
  const drZoneLabel =
    dr?.zone === 'PREMIUM' ? '溢价区' : dr?.zone === 'DISCOUNT' ? '折价区' : '均衡区';

  const activeModelMeta =
    CHART_AI_MODEL_OPTIONS.find((m) => m.id === modelPreset) ?? CHART_AI_MODEL_OPTIONS[1];

  const togglePin = (lvl: ChartAiPriceLevel) => {
    if (
      pinnedPriceLevel &&
      Math.abs(pinnedPriceLevel.price - lvl.price) < 1e-8 &&
      pinnedPriceLevel.label === lvl.label
    ) {
      onPinPriceLevel(null);
    } else {
      onPinPriceLevel(lvl);
    }
  };

  const panelNode = (
    <aside
      aria-label="AI 图表解盘与策略学习导师"
      data-testid="chart-ai-plugin"
      data-floating="true"
      data-collapsed={collapsed ? 'true' : 'false'}
      style={{
        left: `${floatingRect.x}px`,
        top: `${floatingRect.y}px`,
        width: `${floatingRect.width}px`,
        height: collapsed ? `${FLOATING_AI_COLLAPSED_HEIGHT}px` : `${floatingRect.height}px`,
      }}
      className={`fixed z-[60] rounded-xl border bg-[#0B0E15]/95 backdrop-blur-xl flex flex-col shadow-[0_24px_64px_rgba(0,0,0,0.68)] overflow-hidden ${
        interactionMode !== 'idle'
          ? 'select-none border-sky-400/75 ring-1 ring-sky-400/50'
          : 'border-[#2A3348]'
      }`}
    >
      {/* Draggable Floating Header */}
      <div
        data-testid="chart-ai-drag-handle"
        onPointerDown={handleStartDrag}
        onDoubleClick={handleResetFloatingRect}
        title="按住拖动到屏幕任意位置 · 双击恢复默认位置"
        className={`px-3 py-2 border-b border-[#1E2433] flex items-center justify-between gap-2 shrink-0 bg-[#101521] select-none ${
          interactionMode === 'drag' ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <GripHorizontal className="h-4 w-4 text-neutral-500 shrink-0" />
          <Sparkles className="h-3.5 w-3.5 text-sky-400 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-white truncate flex items-center gap-1.5">
              <span>AI 盘面答疑与导师</span>
              <span className="text-[10px] font-normal text-neutral-500 hidden sm:inline">
                可任意拖动
              </span>
            </div>
            {!collapsed && (
              <div className="text-[10px] font-mono text-neutral-400 truncate">
                {symbol} · {timeframe} · 仅复盘教学辅助
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onToggleBrushMode}
            aria-pressed={brushMode}
            aria-label="切换画笔框选模式"
            title="画笔框选 K 线区间答疑 (B)"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors whitespace-nowrap ${
              brushMode
                ? 'border-amber-400 bg-amber-500/20 text-amber-200 font-medium'
                : 'border-[#242B3A] bg-[#131824] text-neutral-300 hover:text-white hover:bg-[#1B2233]'
            }`}
          >
            <Brush className="h-3 w-3" />
            <span>{brushMode ? '框选中' : '框选'}</span>
          </button>
          {!collapsed && (
            <button
              type="button"
              onClick={handleRunBreakdown}
              disabled={loadingBreakdown}
              aria-label="刷新 AI 盘面深度解盘"
              title="重新生成当前盘面结构解读"
              className="p-1.5 rounded border border-[#242B3A] bg-[#131824] text-neutral-300 hover:text-white hover:bg-[#1B2233] transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingBreakdown ? 'animate-spin text-sky-400' : ''}`} />
            </button>
          )}
          <button
            type="button"
            onClick={handleResetFloatingRect}
            aria-label="重置 AI 窗口位置与大小"
            title="恢复默认位置与尺寸"
            className="p-1.5 rounded text-neutral-400 hover:text-white hover:bg-[#1A202E] transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleToggleCollapse}
            aria-label={collapsed ? '展开 AI 答疑窗口' : '收起为悬浮条'}
            title={collapsed ? '展开窗口' : '收起为悬浮条（方便看图画笔框选）'}
            className="p-1.5 rounded text-neutral-400 hover:text-white hover:bg-[#1A202E] transition-colors"
          >
            {collapsed ? <Maximize2 className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭 AI 图表解盘插件"
            className="p-1.5 rounded text-neutral-400 hover:text-white hover:bg-[#1A202E] transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          {/* Model Switcher Bar */}
          <div className="px-3.5 py-2 border-b border-[#1A1F2C] bg-[#0B0E16] flex items-center justify-between gap-2 shrink-0">
            <label
              htmlFor="chart-ai-model-select"
              className="inline-flex items-center gap-1.5 text-[11px] text-neutral-400 shrink-0"
            >
              <Cpu className="h-3.5 w-3.5 text-sky-400" />
              <span>推理模型</span>
            </label>
            <select
              id="chart-ai-model-select"
              aria-label="切换 AI 解盘模型"
              value={useActiveAgentEngine && agentPref.provider !== 'gemini' ? '__agent_engine__' : modelPreset}
              onChange={(e) => {
                if (e.target.value === '__agent_engine__') {
                  setUseActiveAgentEngine(true);
                } else {
                  setUseActiveAgentEngine(false);
                  onChangeModelPreset(e.target.value as ChartAiModelPreset);
                }
              }}
              className="flex-1 min-w-0 px-2 py-1 rounded bg-[#090B10] border border-[#252C3D] text-[11px] text-white font-medium focus:outline-none focus:border-sky-500"
            >
              {agentPref.provider !== 'gemini' && (
                <option value="__agent_engine__">
                  同步 AI 决策官 ({agentPref.provider} / {agentPref.modelId})
                </option>
              )}
              {CHART_AI_MODEL_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label} · {opt.badge}
                </option>
              ))}
            </select>
          </div>

      {/* Live Deterministic ICT Telemetry Strip */}
      <div className="px-3.5 py-1.5 border-b border-[#1A1F2C] bg-[#090C12] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums shrink-0">
        <div className="flex items-center gap-2">
          <span className={`font-sans font-semibold ${ictBiasTone}`}>{ictBiasLabel}</span>
          {dr && (
            <span className="text-neutral-400">
              {drZoneLabel} {dr.currentPricePct.toFixed(0)}%
              {dr.inOteZone ? ' · OTE' : ''}
            </span>
          )}
        </div>
        <div className="text-neutral-400">
          FVG{' '}
          <span className="text-[#0ECB81]">{ictAnalysis?.activeBullishFvgs.length ?? 0}</span>/
          <span className="text-[#F6465D]">{ictAnalysis?.activeBearishFvgs.length ?? 0}</span> · OB{' '}
          <span className="text-[#0ECB81]">{ictAnalysis?.activeBullishObs.length ?? 0}</span>/
          <span className="text-[#F6465D]">{ictAnalysis?.activeBearishObs.length ?? 0}</span>
        </div>
      </div>

      {/* Brush-Selected Region Context Card */}
      {selectedRegion && (
        <div
          data-testid="ai-selected-region-card"
          className="px-3.5 py-2 border-b border-amber-500/30 bg-amber-500/10 space-y-1 text-[11px] shrink-0"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-amber-200 min-w-0">
              <Brush className="h-3 w-3 text-amber-300 shrink-0" />
              <span className="truncate">
                画笔已框选 {selectedRegion.barCount} 根 K 线 (
                {selectedRegion.priceChangePct >= 0 ? '+' : ''}
                {selectedRegion.priceChangePct.toFixed(2)}%)
              </span>
            </div>
            <button
              type="button"
              onClick={onClearSelectedRegion}
              aria-label="清除框选区间上下文"
              className="text-amber-300 hover:text-white shrink-0"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="font-mono text-[10px] text-amber-100/80">
            区间高 {fmt(selectedRegion.highPrice)} · 低 {fmt(selectedRegion.lowPrice)} · 振幅{' '}
            {selectedRegion.rangePct.toFixed(2)}%
          </div>
          {selectedRegion.structureNotes.length > 0 && (
            <div className="text-[10px] text-amber-200/90 truncate">
              含结构：{selectedRegion.structureNotes.join(' · ')}
            </div>
          )}
        </div>
      )}

      {/* Optional Inspected Candle Chip */}
      {!selectedRegion && inspectedCandle && (
        <div className="px-3.5 py-1.5 border-b border-[#1A2233] bg-sky-500/10 flex items-center justify-between gap-2 text-[11px] shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 text-sky-200 font-mono">
            <Crosshair className="h-3 w-3 text-sky-400 shrink-0" />
            <span className="truncate">
              已点选K线{' '}
              {new Date(inspectedCandle.time * 1000).toLocaleString('zh-CN', {
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })}{' '}
              收 {fmt(inspectedCandle.close)}
            </span>
          </div>
          <button
            type="button"
            onClick={onClearInspectedCandle}
            aria-label="取消选中 K 线"
            className="text-sky-300 hover:text-white shrink-0"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Mode Switch Tabs */}
      <div
        className="grid grid-cols-2 border-b border-[#1D2332] bg-[#0D1018] shrink-0"
        role="tablist"
        aria-label="AI 解盘视图切换"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeMode === 'breakdown'}
          onClick={() => setActiveMode('breakdown')}
          className={`py-2 text-xs font-medium border-b-2 transition-colors ${
            activeMode === 'breakdown'
              ? 'border-sky-400 text-white'
              : 'border-transparent text-neutral-400 hover:text-neutral-200'
          }`}
        >
          {selectedRegion ? '框选区间拆解' : '一键盘面拆解'}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeMode === 'qa'}
          onClick={() => setActiveMode('qa')}
          className={`py-2 text-xs font-medium border-b-2 transition-colors ${
            activeMode === 'qa'
              ? 'border-sky-400 text-white'
              : 'border-transparent text-neutral-400 hover:text-neutral-200'
          }`}
        >
          答疑与策略学习 ({currentMessages.filter((m) => m.role === 'user').length})
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 text-xs">
        {errorText && (
          <div
            role="alert"
            className="rounded border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-200 flex items-start gap-2"
          >
            <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
            <div className="leading-relaxed">{errorText}</div>
          </div>
        )}

        {activeMode === 'breakdown' ? (
          <>
            {loadingBreakdown ? (
              <div className="py-10 flex flex-col items-center justify-center gap-2.5 text-neutral-400">
                <Loader2 className="h-5 w-5 text-sky-400 animate-spin" />
                <span>
                  {activeModelMeta.label} 正在拆解
                  {selectedRegion ? '框选区间' : '当前盘面'}结构...
                </span>
              </div>
            ) : currentBreakdown ? (
              <div className="space-y-3">
                <div className="rounded border border-[#222A3B] bg-[#101520] p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                        currentBreakdown.bias === 'BULLISH'
                          ? 'bg-emerald-500/15 text-[#0ECB81]'
                          : currentBreakdown.bias === 'BEARISH'
                            ? 'bg-rose-500/15 text-[#F6465D]'
                            : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {currentBreakdown.bias === 'BULLISH'
                        ? '结构偏多'
                        : currentBreakdown.bias === 'BEARISH'
                          ? '结构偏空'
                          : '中性震荡'}
                    </span>
                    <span className="font-mono text-[10px] text-neutral-400">
                      共振度 {currentBreakdown.confidencePct}% · {currentBreakdown.model}
                    </span>
                  </div>
                  <h3 className="text-[13px] font-semibold text-white leading-snug">
                    {currentBreakdown.headline}
                  </h3>
                  <p className="text-neutral-300 leading-relaxed">
                    {currentBreakdown.marketStructureSummary}
                  </p>
                </div>

                <div className="rounded border border-[#1E2433] bg-[#0E121B] p-2.5 space-y-1">
                  <div className="text-[11px] font-semibold text-sky-400">
                    均线与指标解读 ({strategyConfig.maType} {strategyConfig.fastPeriod}/
                    {strategyConfig.slowPeriod})
                  </div>
                  <p className="text-neutral-300 leading-relaxed">{currentBreakdown.maAnalysis}</p>
                </div>

                <div className="rounded border border-[#1E2433] bg-[#0E121B] p-2.5 space-y-1">
                  <div className="text-[11px] font-semibold text-purple-300">
                    ICT 价格行为拆解（BOS/CHoCH · FVG · OB · 流动性）
                  </div>
                  <p className="text-neutral-300 leading-relaxed">{currentBreakdown.ictAnalysis}</p>
                </div>

                {currentBreakdown.keyLevels.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-neutral-300">
                        关键学习观察位（点击标线到图表）
                      </span>
                      {pinnedPriceLevel && (
                        <button
                          type="button"
                          onClick={() => onPinPriceLevel(null)}
                          className="text-sky-400 hover:text-sky-300"
                        >
                          清除标线
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {currentBreakdown.keyLevels.map((lvl, idx) => {
                        const kindMeta = LEVEL_KIND_META[lvl.kind];
                        const isPinned =
                          pinnedPriceLevel !== null &&
                          Math.abs(pinnedPriceLevel.price - lvl.price) < 1e-8 &&
                          pinnedPriceLevel.label === lvl.label;
                        return (
                          <button
                            key={`${lvl.label}-${idx}`}
                            type="button"
                            onClick={() => togglePin(lvl)}
                            className={`w-full text-left rounded border px-2.5 py-2 transition-colors ${
                              isPinned
                                ? 'border-sky-400 bg-sky-500/15'
                                : 'border-[#202636] bg-[#0D1119] hover:bg-[#141A26]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <Pin
                                  className={`h-3 w-3 shrink-0 ${
                                    isPinned ? 'text-sky-300' : 'text-neutral-500'
                                  }`}
                                />
                                <span className="font-medium text-white truncate">{lvl.label}</span>
                                <span
                                  className={`px-1 py-0.2 rounded text-[10px] border shrink-0 ${kindMeta.borderClass} ${kindMeta.colorClass}`}
                                >
                                  {kindMeta.label}
                                </span>
                              </div>
                              <span
                                className={`font-mono font-semibold tabular-nums shrink-0 ${kindMeta.colorClass}`}
                              >
                                {fmt(lvl.price)}
                              </span>
                            </div>
                            {lvl.reason && (
                              <p className="text-[11px] text-neutral-400 mt-1 leading-snug">
                                {lvl.reason}
                              </p>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="rounded border border-[#1E2433] bg-[#0E121B] p-2.5 space-y-1">
                  <div className="text-[11px] font-semibold text-emerald-400">
                    学习提醒与情景推演（非自动下单）
                  </div>
                  <p className="text-neutral-300 leading-relaxed">
                    {currentBreakdown.actionablePlan}
                  </p>
                </div>

                {currentBreakdown.riskWarnings.length > 0 && (
                  <div className="rounded border border-amber-500/25 bg-amber-500/5 p-2.5 space-y-1">
                    <div className="text-[11px] font-semibold text-amber-300">风险与失效提示</div>
                    <ul className="space-y-1 text-[11px] text-neutral-400 list-disc pl-4">
                      {currentBreakdown.riskWarnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <div className="py-4 space-y-3.5">
                <div className="rounded border border-[#202738] bg-[#0E121C] p-3.5 space-y-2">
                  <div className="text-xs font-semibold text-white">
                    {selectedRegion
                      ? `复盘已框选的 ${selectedRegion.barCount} 根 K 线区间`
                      : '画笔框选 / 点选 K 线随时答疑'}
                  </div>
                  <p className="text-[11px] text-neutral-400 leading-relaxed">
                    {selectedRegion
                      ? `将结合你框选的区间结构（涨跌 ${selectedRegion.priceChangePct >= 0 ? '+' : ''}${selectedRegion.priceChangePct.toFixed(2)}%）以及当前图上所有指标，由 ${activeModelMeta.label} 输出教学式拆解与关键位。`
                      : `你可以点击任意单根 K 线，或点上方「框选」用画笔在图表上拖出一段行情，让 ${activeModelMeta.label} 结合均线、布林带/VWAP/RSI 和 ICT 结构为你讲解。`}
                  </p>
                  <button
                    type="button"
                    onClick={handleRunBreakdown}
                    className="w-full mt-1 py-2 px-3 rounded bg-[#2563EB] hover:bg-[#3B82F6] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{selectedRegion ? 'AI 深度复盘框选区域' : '立即 AI 深度解盘'}</span>
                  </button>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] text-neutral-500">
                    {selectedRegion ? '围绕框选区间一键提问：' : '或直接快捷提问：'}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {quickPrompts.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => void handleAskQuestion(q)}
                        className="text-left px-2.5 py-2 rounded border border-[#1E2433] bg-[#0D111A] hover:bg-[#151B29] text-[11px] text-neutral-300 hover:text-white transition-colors"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="space-y-3">
            {currentMessages.length === 0 ? (
              <div className="space-y-2 py-2">
                <p className="text-[11px] text-neutral-400 leading-relaxed">
                  {selectedRegion
                    ? `已锁定你框选的 ${selectedRegion.barCount} 根 K 线区间，直接提问即可：`
                    : '直接提问任何关于当前走势、已叠加指标、ICT 订单块、点选 K 线或策略规则的问题：'}
                </p>
                <div className="flex flex-col gap-1.5">
                  {quickPrompts.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void handleAskQuestion(q)}
                      className="text-left px-2.5 py-2 rounded border border-[#1E2433] bg-[#0D111A] hover:bg-[#151B29] text-[11px] text-neutral-300 hover:text-white transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              currentMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={`rounded p-2.5 leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-[#1A2438] border border-blue-500/30 text-blue-100 ml-5'
                      : 'bg-[#0F131E] border border-[#202738] text-neutral-200 mr-2'
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px] font-mono text-neutral-500 mb-1">
                    <span>{msg.role === 'user' ? '你的提问' : 'AI 交易导师'}</span>
                    {msg.model && <span>{msg.model}</span>}
                  </div>
                  <div className="whitespace-pre-wrap">{msg.content}</div>
                  {msg.keyLevels && msg.keyLevels.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-[#1D2434] flex flex-wrap gap-1.5">
                      {msg.keyLevels.map((lvl, idx) => {
                        const kindMeta = LEVEL_KIND_META[lvl.kind];
                        const isPinned =
                          pinnedPriceLevel !== null &&
                          Math.abs(pinnedPriceLevel.price - lvl.price) < 1e-8;
                        return (
                          <button
                            key={`${lvl.label}-${idx}`}
                            type="button"
                            onClick={() => togglePin(lvl)}
                            title={lvl.reason}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono transition-colors ${
                              isPinned
                                ? 'border-sky-400 bg-sky-500/20 text-white'
                                : `${kindMeta.borderClass} ${kindMeta.colorClass} hover:brightness-125`
                            }`}
                          >
                            <Pin className="h-2.5 w-2.5" />
                            <span>{lvl.label}</span>
                            <span>{fmt(lvl.price)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))
            )}
            {loadingQa && (
              <div className="flex items-center gap-2 text-neutral-400 px-2 py-1">
                <Loader2 className="h-3.5 w-3.5 text-sky-400 animate-spin" />
                <span>{activeModelMeta.label} 正在分析当前图表与指标...</span>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>
        )}
      </div>

      {/* Bottom Ask Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleAskQuestion(questionInput);
        }}
        className="p-2.5 border-t border-[#1E2433] bg-[#0D1018] flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={questionInput}
          onChange={(e) => setQuestionInput(e.target.value)}
          placeholder={
            selectedRegion
              ? '针对刚框选的区域提问，如：这里为什么假突破？'
              : '提问 K 线形态、均线、ICT 或策略逻辑...'
          }
          aria-label="向 AI 提问当前图表走势"
          className="flex-1 px-2.5 py-1.5 rounded bg-[#090B10] border border-[#242B3C] text-xs text-white placeholder:text-neutral-500 focus:outline-none focus:border-sky-500"
        />
        <button
          type="submit"
          disabled={loadingQa || questionInput.trim().length < 2}
          aria-label="发送图表提问"
          className="px-2.5 py-1.5 rounded bg-[#2563EB] hover:bg-[#3B82F6] text-white disabled:opacity-45 transition-colors inline-flex items-center justify-center shrink-0"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>

          {/* Bottom-Right Resize Grip */}
          <div
            data-testid="chart-ai-resize-handle"
            role="separator"
            aria-label="拖拽调整 AI 答疑窗口大小"
            title="按住拖拽调整窗口宽高"
            onPointerDown={handleStartResize}
            className="absolute bottom-0 right-0 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5 text-neutral-500 hover:text-sky-400 transition-colors"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path
                d="M9 1L1 9M9 4.5L4.5 9M9 8L8 9"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinecap="round"
              />
            </svg>
          </div>
        </>
      )}
    </aside>
  );

  if (typeof document === 'undefined') return panelNode;
  return createPortal(panelNode, document.body);
}
