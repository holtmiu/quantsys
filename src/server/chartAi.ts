import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  calculateATR,
  calculateBollingerBands,
  calculateEMA,
  calculateMACD,
  calculateRSI,
  calculateSMA,
  calculateVWAP,
} from '../quant/indicators.ts';
import { analyzeIctPriceAction } from '../quant/ict.ts';
import { STRATEGY_MODE_LABELS } from '../quant/backtest.ts';
import { summarizeSelectedChartRegion } from '../quant/chartRegion.ts';
import type {
  Candle,
  ChartAiBreakdown,
  ChartAiModelPreset,
  ChartAiPriceLevel,
  ChartIndicatorId,
  MaType,
  StrategyMode,
  SymbolId,
  Timeframe,
} from '../quant/types.ts';

import { generateText } from 'ai';
import type { AgentProviderId, AgentWireApiMode } from '../quant/agentKit/types.ts';
import { resolveAgentLanguageModel } from './agentProviders.ts';

export interface ChartAiExplainRequest {
  mode: 'breakdown' | 'qa';
  symbol: SymbolId;
  symbolName?: string;
  timeframe: Timeframe;
  precision: number;
  currency?: string;
  candles: Candle[];
  strategy: {
    mode: StrategyMode;
    maType: MaType;
    fastPeriod: number;
    slowPeriod: number;
    ictSwingLookback?: number;
  };
  inspectedCandleTime?: number | null;
  selectedRegion?: { startTime: number; endTime: number } | null;
  activeIndicators?: ChartIndicatorId[];
  modelPreset?: ChartAiModelPreset;
  provider?: AgentProviderId;
  modelId?: string;
  wireApi?: AgentWireApiMode;
  ollamaBaseUrl?: string;
  question?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  recentSentimentHeadline?: string;
  positionContext?: {
    avgCostPrice?: number | null;
    quantity?: number | null;
    unrealizedPnlPct?: number | null;
    recentFills?: Array<{
      action: string;
      price: number;
      quantity: number;
      timestamp: number;
    }>;
  };
}

export interface ChartAiExplainResponse {
  ok: boolean;
  mode: 'breakdown' | 'qa';
  breakdown?: ChartAiBreakdown;
  answer?: string;
  keyLevels?: ChartAiPriceLevel[];
  model?: string;
  error?: string;
  statusCode?: number;
}

export interface ResolvedModelAttempt {
  model: 'gemini-3.5-flash-lite' | 'gemini-4-hydrogen';
  thinkingLevel?: ThinkingLevel;
  displayLabel: string;
}

export function resolveChartAiModelPlan(
  preset: ChartAiModelPreset = 'gemini-4-hydrogen-fast'
): ResolvedModelAttempt[] {
  if (preset === 'gemini-3.5-flash-lite') {
    return [
      { model: 'gemini-3.5-flash-lite', displayLabel: 'Gemini 3.5 Flash Lite' },
      {
        model: 'gemini-4-hydrogen',
        thinkingLevel: ThinkingLevel.LOW,
        displayLabel: 'Gemini 4 Flash (均衡)',
      },
    ];
  }
  if (preset === 'gemini-4-hydrogen-deep') {
    return [
      {
        model: 'gemini-4-hydrogen',
        thinkingLevel: ThinkingLevel.HIGH,
        displayLabel: 'Gemini 4 Flash (深度思考)',
      },
      {
        model: 'gemini-4-hydrogen',
        thinkingLevel: ThinkingLevel.LOW,
        displayLabel: 'Gemini 4 Flash (均衡)',
      },
    ];
  }
  return [
    {
      model: 'gemini-4-hydrogen',
      thinkingLevel: ThinkingLevel.LOW,
      displayLabel: 'Gemini 4 Flash (均衡)',
    },
    { model: 'gemini-3.5-flash-lite', displayLabel: 'Gemini 3.5 Flash Lite' },
  ];
}

function createGeminiClient(env: NodeJS.ProcessEnv = process.env): GoogleGenAI | null {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

/**
 * Pure deterministic context builder: computes MA, optional TradingView overlays,
 * RSI, ATR, MACD, ICT Price Action structures, clicked candle, and brush-selected
 * region directly from submitted OHLCV candles.
 */
export function buildChartAiContextPrompt(req: ChartAiExplainRequest): string {
  const candles = req.candles;
  const last = candles[candles.length - 1];
  const prec = Math.max(0, Math.min(6, Math.floor(req.precision)));
  const fmt = (n: number | null | undefined) =>
    n == null || !Number.isFinite(n) ? 'N/A' : n.toFixed(prec);

  const closes = candles.map((c) => c.close);
  const fastSeries =
    req.strategy.maType === 'EMA'
      ? calculateEMA(closes, req.strategy.fastPeriod)
      : calculateSMA(closes, req.strategy.fastPeriod);
  const slowSeries =
    req.strategy.maType === 'EMA'
      ? calculateEMA(closes, req.strategy.slowPeriod)
      : calculateSMA(closes, req.strategy.slowPeriod);
  const rsiSeries = calculateRSI(closes, 14);
  const atrSeries = calculateATR(candles, 14);
  const activeSet = new Set<ChartIndicatorId>(req.activeIndicators ?? []);

  const n = candles.length - 1;
  const fastNow = fastSeries[n];
  const fastPrev = n >= 3 ? fastSeries[n - 3] : null;
  const slowNow = slowSeries[n];
  const slowPrev = n >= 3 ? slowSeries[n - 3] : null;
  const rsiNow = rsiSeries[n];
  const atrNow = atrSeries[n];

  const extraIndicatorParts: string[] = [];
  if (activeSet.has('ema_50')) {
    extraIndicatorParts.push(`EMA(50)=${fmt(calculateEMA(closes, 50)[n])}`);
  }
  if (activeSet.has('ema_200')) {
    extraIndicatorParts.push(`EMA(200)=${fmt(calculateEMA(closes, 200)[n])}`);
  }
  if (activeSet.has('sma_20')) {
    extraIndicatorParts.push(`SMA(20)=${fmt(calculateSMA(closes, 20)[n])}`);
  }
  if (activeSet.has('bollinger')) {
    const boll = calculateBollingerBands(closes, 20, 2);
    extraIndicatorParts.push(
      `BOLL(20,2) 上轨=${fmt(boll.upper[n])} 中轨=${fmt(boll.middle[n])} 下轨=${fmt(boll.lower[n])}`
    );
  }
  if (activeSet.has('vwap')) {
    extraIndicatorParts.push(`VWAP=${fmt(calculateVWAP(candles)[n])}`);
  }
  if (activeSet.has('macd_12_26_9')) {
    const macd = calculateMACD(closes, 12, 26, 9);
    extraIndicatorParts.push(
      `MACD DIF=${fmt(macd.macd[n])} DEA=${fmt(macd.signal[n])} HIST=${fmt(macd.histogram[n])}`
    );
  }

  const maSpreadPct =
    fastNow !== null && slowNow !== null && slowNow > 0
      ? ((fastNow - slowNow) / slowNow) * 100
      : null;
  const fastSlope =
    fastNow !== null && fastPrev !== null
      ? fastNow > fastPrev
        ? '向上'
        : fastNow < fastPrev
          ? '向下'
          : '走平'
      : '未知';
  const slowSlope =
    slowNow !== null && slowPrev !== null
      ? slowNow > slowPrev
        ? '向上'
        : slowNow < slowPrev
          ? '向下'
          : '走平'
      : '未知';

  const ict = analyzeIctPriceAction(candles, {
    swingLookback: req.strategy.ictSwingLookback ?? 3,
  });

  const recentStruct = ict.structureEvents
    .slice(-4)
    .map(
      (e) =>
        `${e.type}(${e.direction === 'BULLISH' ? '看涨' : '看跌'}) @ ${fmt(e.brokenLevel)} [距今${n - e.index}根K线]`
    );

  const bullFvgs = ict.activeBullishFvgs
    .slice(-3)
    .map((z) => `[${fmt(z.bottom)} ~ ${fmt(z.top)}，中轴${fmt(z.midpoint)}]`);
  const bearFvgs = ict.activeBearishFvgs
    .slice(-3)
    .map((z) => `[${fmt(z.bottom)} ~ ${fmt(z.top)}，中轴${fmt(z.midpoint)}]`);

  const bullObs = ict.activeBullishObs
    .slice(-3)
    .map((o) => `[${fmt(o.low)} ~ ${fmt(o.high)}，触发:${o.triggerType}]`);
  const bearObs = ict.activeBearishObs
    .slice(-3)
    .map((o) => `[${fmt(o.low)} ~ ${fmt(o.high)}，触发:${o.triggerType}]`);

  const recentSweeps = ict.liquiditySweeps
    .slice(-3)
    .map(
      (s) =>
        `${s.kind === 'SSL_SWEEP' ? '扫下方SSL止损(偏多)' : '扫上方BSL止损(偏空)'} 刺穿${fmt(s.sweptLevel)}影线极值${fmt(s.wickPrice)} [距今${n - s.index}根K线]`
    );

  const dr = ict.dealingRange;
  const drSummary = dr
    ? `区间 ${fmt(dr.rangeLow)} ~ ${fmt(dr.rangeHigh)} | 平衡位(EQ 50%)=${fmt(dr.equilibrium)} | 当前位于 ${dr.currentPricePct.toFixed(1)}% (${dr.zone === 'PREMIUM' ? '溢价区 Premium' : dr.zone === 'DISCOUNT' ? '折价区 Discount' : '均衡区 EQ'}) | OTE(0.618-0.786)=${fmt(dr.oteLower)}~${fmt(dr.oteUpper)}${dr.inOteZone ? '【价格正处于OTE区】' : ''}`
    : '暂无有效震荡区间';

  // Brush-selected chart region (highest focus for tutoring & strategy learning)
  let selectedRegionSection = '';
  if (req.selectedRegion) {
    const region = summarizeSelectedChartRegion(
      candles,
      req.selectedRegion.startTime,
      req.selectedRegion.endTime,
      ict
    );
    if (region) {
      const startDt = new Date(region.startTime * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const endDt = new Date(region.endTime * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const regionBars = candles.slice(region.startIndex, region.endIndex + 1);
      const step = Math.max(1, Math.ceil(regionBars.length / 16));
      const sampledBars = regionBars
        .filter((_b, idx) => idx % step === 0 || idx === regionBars.length - 1)
        .map((c) => {
          const t = new Date(c.time * 1000).toISOString().slice(5, 16).replace('T', ' ');
          const dir = c.close >= c.open ? '阳' : '阴';
          return `${t}(${dir}):O=${fmt(c.open)},H=${fmt(c.high)},L=${fmt(c.low)},C=${fmt(c.close)},V=${Math.round(c.volume)}`;
        })
        .join('\n');

      selectedRegionSection = [
        '--- 用户画笔框选重点区间（请优先围绕该区域复盘与答疑） ---',
        `框选时间范围：${startDt} ~ ${endDt} UTC（共 ${region.barCount} 根K线）`,
        `区间起止与振幅：开=${fmt(region.openPrice)} → 收=${fmt(region.closePrice)} (${region.priceChangePct >= 0 ? '+' : ''}${region.priceChangePct.toFixed(2)}%) | 区间最高=${fmt(region.highPrice)} 最低=${fmt(region.lowPrice)} (振幅 ${region.rangePct.toFixed(2)}%)`,
        `区间内检测到的 ICT 事件：${region.structureNotes.length > 0 ? region.structureNotes.join('、') : '无显著新突破，偏整理/蓄势段'}`,
        '框选区间内关键 K 线抽样：',
        sampledBars,
      ].join('\n');
    }
  }

  // Inspected specific bar if user clicked a candle on the chart
  let inspectedLine = '';
  if (req.inspectedCandleTime) {
    const idx = candles.findIndex((c) => c.time === req.inspectedCandleTime);
    if (idx >= 0) {
      const c = candles[idx];
      const dt = new Date(c.time * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const chg = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
      inspectedLine = `用户特别点选的K线（距今${n - idx}根，时间 ${dt} UTC）：开=${fmt(c.open)} 高=${fmt(c.high)} 低=${fmt(c.low)} 收=${fmt(c.close)} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%) 量=${Math.round(c.volume)}`;
    }
  }

  // Last 12 compact candles for raw price action reading (wick rejections, engulfing, displacement)
  const tailCandles = candles
    .slice(-12)
    .map((c, idx, arr) => {
      const offset = arr.length - 1 - idx;
      const bodyDir = c.close >= c.open ? '阳' : '阴';
      return `T-${offset}(${bodyDir}):O=${fmt(c.open)},H=${fmt(c.high)},L=${fmt(c.low)},C=${fmt(c.close)},V=${Math.round(c.volume)}`;
    })
    .join('\n');

  const lines = [
    `标的：${req.symbol}${req.symbolName ? ` (${req.symbolName})` : ''} | 周期：${req.timeframe} | 计价：${req.currency ?? 'USD'}`,
    `当前策略学习模式：${STRATEGY_MODE_LABELS[req.strategy.mode]}（仅策略提醒与学习辅助，不自动实盘） | 现价：${fmt(last.close)}`,
    '--- 一、均线与已叠加指标 ---',
    `${req.strategy.maType}(${req.strategy.fastPeriod})=${fmt(fastNow)}（斜率${fastSlope}） | ${req.strategy.maType}(${req.strategy.slowPeriod})=${fmt(slowNow)}（斜率${slowSlope}）`,
    `快慢线关系：${fastNow !== null && slowNow !== null ? (fastNow > slowNow ? '多头排列' : '空头排列') : '未知'}（乖离差 ${maSpreadPct !== null ? `${maSpreadPct >= 0 ? '+' : ''}${maSpreadPct.toFixed(2)}%` : 'N/A'}） | RSI(14)=${rsiNow !== null ? rsiNow.toFixed(1) : 'N/A'} | ATR(14)=${fmt(atrNow)}`,
    extraIndicatorParts.length > 0 ? `图上额外开启指标：${extraIndicatorParts.join(' | ')}` : '',
    '--- 二、ICT 价格行为结构快照 ---',
    `当前市场结构偏向：${ict.bias === 'BULLISH' ? '看涨结构 (Bullish)' : ict.bias === 'BEARISH' ? '看跌结构 (Bearish)' : '区间震荡 (Ranging)'}`,
    `Dealing Range 溢价/折价与 OTE：${drSummary}`,
    `近期 BOS/CHoCH 结构突破：${recentStruct.length > 0 ? recentStruct.join('；') : '近期暂无新结构突破'}`,
    `活跃未回补多头 FVG（需求缺口）：${bullFvgs.length > 0 ? bullFvgs.join('，') : '无'}`,
    `活跃未回补空头 FVG（供给缺口）：${bearFvgs.length > 0 ? bearFvgs.join('，') : '无'}`,
    `活跃多头订单块 (Bullish OB)：${bullObs.length > 0 ? bullObs.join('，') : '无'}`,
    `活跃空头订单块 (Bearish OB)：${bearObs.length > 0 ? bearObs.join('，') : '无'}`,
    `近期流动性扫损 (Liquidity Sweep)：${recentSweeps.length > 0 ? recentSweeps.join('；') : '无'}`,
    req.recentSentimentHeadline ? `近期锚定舆情参考：${req.recentSentimentHeadline.slice(0, 180)}` : '',
    req.positionContext &&
    (req.positionContext.avgCostPrice || (req.positionContext.recentFills?.length ?? 0) > 0)
      ? [
          '--- 用户当前持仓成本与历史加减仓记录（请结合用户成本价给出复盘与风控参考） ---',
          req.positionContext.avgCostPrice
            ? `持仓成本均价=${fmt(req.positionContext.avgCostPrice)} | 持仓数量=${req.positionContext.quantity ?? 'N/A'} | 当前浮盈亏=${
                req.positionContext.unrealizedPnlPct != null
                  ? `${req.positionContext.unrealizedPnlPct >= 0 ? '+' : ''}${req.positionContext.unrealizedPnlPct.toFixed(2)}%`
                  : 'N/A'
              }`
            : '',
          req.positionContext.recentFills && req.positionContext.recentFills.length > 0
            ? `近期加减仓明细：${req.positionContext.recentFills
                .slice(-6)
                .map((f) => {
                  const dt = new Date(f.timestamp * 1000).toISOString().slice(5, 16).replace('T', ' ');
                  const actLabel =
                    f.action === 'OPEN'
                      ? '建仓'
                      : f.action === 'ADD'
                        ? '加仓'
                        : f.action === 'REDUCE'
                          ? '减仓'
                          : '清仓';
                  return `${dt} ${actLabel}@${fmt(f.price)}(量${f.quantity})`;
                })
                .join('；')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '',
    selectedRegionSection,
    inspectedLine,
    '--- 三、最近 12 根 K 线序列 (T-0为最新) ---',
    tailCandles,
  ].filter(Boolean);

  return lines.join('\n');
}

const BREAKDOWN_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    bias: {
      type: Type.STRING,
      description: '综合盘面倾向，必须是 BULLISH、NEUTRAL 或 BEARISH 之一',
    },
    confidencePct: {
      type: Type.NUMBER,
      description: '信号共振度/置信度，范围 35 到 95',
    },
    headline: {
      type: Type.STRING,
      description: '一句凝练的盘面定性标题（26字以内），突出均线与ICT共振或背离状态',
    },
    marketStructureSummary: {
      type: Type.STRING,
      description: '1-2句总结当前市场结构（多空偏向、溢价/折价区、是否处于OTE区）',
    },
    maAnalysis: {
      type: Type.STRING,
      description: '2句以内解读快慢均线排列、斜率、动态支撑/阻力及已开启指标状态',
    },
    ictAnalysis: {
      type: Type.STRING,
      description: '2-3句精准解读当前图表或框选区间上的BOS/CHoCH、FVG、订单块OB及流动性扫损含义',
    },
    actionablePlan: {
      type: Type.STRING,
      description: '2句以内给出客观的均线+ICT学习推演与提醒条件（强调何时观察、何时失效，仅作学习辅助）',
    },
    keyLevels: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING, description: '简短价位名称，如 多头FVG中轴 / 看涨OB上沿 / 结构失效位' },
          price: { type: Type.NUMBER, description: '精确数字价位，必须来源于盘面数据' },
          kind: { type: Type.STRING, description: 'SUPPORT、RESISTANCE、INVALIDATION 或 TARGET 之一' },
          reason: { type: Type.STRING, description: '一句话说明该价位的均线或ICT技术含义' },
        },
        required: ['label', 'price', 'kind', 'reason'],
      },
      description: '3-4个最关键的可标注价位',
    },
    riskWarnings: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '2条具体盘面风险或结构失效警示',
    },
  },
  required: [
    'bias',
    'confidencePct',
    'headline',
    'marketStructureSummary',
    'maAnalysis',
    'ictAnalysis',
    'actionablePlan',
    'keyLevels',
    'riskWarnings',
  ],
};

const QA_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    answer: {
      type: Type.STRING,
      description: '直接、专业、条理清晰且适合学习的简体中文解答，结合具体均线/指标数值与ICT结构价位，控制在180-360字左右，避免空泛套话',
    },
    keyLevels: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING, description: '简短价位标签（10字以内）' },
          price: { type: Type.NUMBER, description: '精确数字价位' },
          kind: { type: Type.STRING, description: 'SUPPORT、RESISTANCE、INVALIDATION 或 TARGET 之一' },
          reason: { type: Type.STRING, description: '简短技术含义' },
        },
        required: ['label', 'price', 'kind', 'reason'],
      },
      description: '0-3个回答中提到的最核心参考价位，供交易员一键标注到图表',
    },
  },
  required: ['answer', 'keyLevels'],
};

function sanitizeKeyLevels(raw: unknown): ChartAiPriceLevel[] {
  if (!Array.isArray(raw)) return [];
  const levels: ChartAiPriceLevel[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const price = Number(obj.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    const rawKind = String(obj.kind ?? '').toUpperCase();
    const kind: ChartAiPriceLevel['kind'] =
      rawKind === 'SUPPORT' ||
      rawKind === 'RESISTANCE' ||
      rawKind === 'INVALIDATION' ||
      rawKind === 'TARGET'
        ? rawKind
        : 'SUPPORT';
    levels.push({
      label: String(obj.label ?? '关键位').slice(0, 24),
      price,
      kind,
      reason: String(obj.reason ?? '').slice(0, 100),
    });
    if (levels.length >= 4) break;
  }
  return levels;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(candidate.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function buildBreakdownFromParsed(
  parsed: Record<string, unknown>,
  symbol: SymbolId,
  modelLabel: string
): ChartAiBreakdown {
  const rawBias = String(parsed.bias ?? '').toUpperCase();
  const bias: ChartAiBreakdown['bias'] =
    rawBias === 'BULLISH' || rawBias === 'BEARISH' ? rawBias : 'NEUTRAL';
  const conf = Number(parsed.confidencePct);
  const confidencePct = Number.isFinite(conf)
    ? Math.max(35, Math.min(95, Math.round(conf)))
    : 65;

  return {
    bias,
    confidencePct,
    headline: String(parsed.headline ?? `${symbol} 均线与 ICT 结构解读`).slice(0, 80),
    marketStructureSummary: String(parsed.marketStructureSummary ?? '').slice(0, 320),
    maAnalysis: String(parsed.maAnalysis ?? '').slice(0, 360),
    ictAnalysis: String(parsed.ictAnalysis ?? '').slice(0, 460),
    actionablePlan: String(parsed.actionablePlan ?? '').slice(0, 420),
    keyLevels: sanitizeKeyLevels(parsed.keyLevels),
    riskWarnings: Array.isArray(parsed.riskWarnings)
      ? parsed.riskWarnings.map((w) => String(w).slice(0, 140)).slice(0, 3)
      : [],
    model: modelLabel,
    generatedAt: Math.floor(Date.now() / 1000),
  };
}

/**
 * Calls either the user's selected multi-provider AI model (Codex, Anthropic Claude,
 * OpenAI, Custom OpenAI/Anthropic compatible, DeepSeek, OpenRouter, Ollama) or
 * server-side Gemini presets to explain the active chart, clicked candle, or region.
 */
export async function explainChartWithAi(
  req: ChartAiExplainRequest,
  env: NodeJS.ProcessEnv = process.env
): Promise<ChartAiExplainResponse> {
  if (!Array.isArray(req.candles) || req.candles.length < 15) {
    return {
      ok: false,
      mode: req.mode,
      statusCode: 400,
      error: 'K 线数据不足（至少需要 15 根 K 线）才能进行均线与 ICT 结构解盘。',
    };
  }

  const contextBlock = buildChartAiContextPrompt(req);
  const modelPlan = resolveChartAiModelPlan(req.modelPreset);

  let prompt: string;
  if (req.mode === 'breakdown') {
    prompt = [
      '请根据以下实时 K 线盘面数据，完成一次面向交易学习的「均线 + ICT 价格行为 + 已开启指标」深度拆解：',
      contextBlock,
      req.selectedRegion
        ? '重点要求：用户刚刚用画笔框选了一段特定区间，请优先针对框选区间内的走势演变、主力扫流动性/FVG/OB结构与可复用的策略规则进行教学式拆解。'
        : req.inspectedCandleTime
          ? '注意：用户刚刚在图表上点选了特定一根 K 线，请在 ictAnalysis 或 actionablePlan 中结合该根 K 线的形态与所处结构位置做重点说明。'
          : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  } else {
    const historyLines = (req.history ?? [])
      .slice(-6)
      .map((m) => `${m.role === 'user' ? '交易员问' : 'AI导师回复'}：${m.content.slice(0, 320)}`)
      .join('\n');
    const q = (req.question ?? '').trim();
    if (!q) {
      return {
        ok: false,
        mode: 'qa',
        statusCode: 400,
        error: '请输入你想询问的图表问题。',
      };
    }
    prompt = [
      '以下是当前实时图表与均线/ICT 价格行为数据快照：',
      contextBlock,
      historyLines ? `--- 近期对话记录 ---\n${historyLines}` : '',
      `--- 交易员当前提问 ---\n${q}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  const systemInstruction =
    '你是资深机构价格行为（ICT / Smart Money Concepts）与技术指标交易导师，专注于复盘教学、策略提醒拆解与风险控制指导（强调策略仅作学习提醒辅助，绝不鼓励盲目实盘自动下单）。请严格基于提供的 K 线数值、已开启指标、框选区间与 ICT 结构进行客观解释；禁止编造不存在的价位；回答清晰易懂、有条理，使用简体中文。';

  // Multi-provider route (Codex, Anthropic Claude, OpenAI, Custom Compatible, DeepSeek, OpenRouter, Ollama)
  if (req.provider && req.provider !== 'gemini') {
    let resolved;
    try {
      resolved = resolveAgentLanguageModel(
        {
          provider: req.provider,
          modelId: req.modelId,
          wireApi: req.wireApi,
          ollamaBaseUrl: req.ollamaBaseUrl,
        },
        env
      );
    } catch (err) {
      return {
        ok: false,
        mode: req.mode,
        statusCode: 503,
        error: err instanceof Error ? err.message : '模型提供商未就绪。',
      };
    }

    const jsonSchemaHint =
      req.mode === 'breakdown'
        ? '请严格只输出一个合法 JSON 对象（不要输出额外前后缀），字段包括：{"bias":"BULLISH|NEUTRAL|BEARISH","confidencePct":35-95,"headline":"26字内标题","marketStructureSummary":"...","maAnalysis":"...","ictAnalysis":"...","actionablePlan":"...","keyLevels":[{"label":"...","price":123.45,"kind":"SUPPORT|RESISTANCE|INVALIDATION|TARGET","reason":"..."}],"riskWarnings":["...","..."]}。'
        : '请严格只输出一个合法 JSON 对象（不要输出额外前后缀），字段包括：{"answer":"180-360字专业简体中文解答","keyLevels":[{"label":"...","price":123.45,"kind":"SUPPORT|RESISTANCE|INVALIDATION|TARGET","reason":"..."}]}。';

    try {
      const result = await generateText({
        model: resolved.model,
        system: `${systemInstruction}\n\n${jsonSchemaHint}`,
        prompt,
        ...(resolved.supportsTemperature ? { temperature: 0.25 } : {}),
      });
      const rawText = (result.text ?? '').trim();
      const parsed = extractJsonObject(rawText);
      const modelTag = `${resolved.provider}/${resolved.modelId}`;

      if (req.mode === 'breakdown') {
        if (!parsed) {
          return {
            ok: true,
            mode: 'breakdown',
            model: modelTag,
            breakdown: buildBreakdownFromParsed(
              {
                bias: 'NEUTRAL',
                confidencePct: 65,
                headline: `${req.symbol} 结构解析`,
                marketStructureSummary: rawText.slice(0, 320),
                maAnalysis: '详见结构汇总。',
                ictAnalysis: rawText.slice(0, 460),
                actionablePlan: '请结合盘面关键支撑阻力与风控位复核。',
                keyLevels: [],
                riskWarnings: [],
              },
              req.symbol,
              modelTag
            ),
          };
        }
        return {
          ok: true,
          mode: 'breakdown',
          model: modelTag,
          breakdown: buildBreakdownFromParsed(parsed, req.symbol, modelTag),
        };
      }

      return {
        ok: true,
        mode: 'qa',
        model: modelTag,
        answer: parsed ? String(parsed.answer ?? rawText).slice(0, 1200) : rawText.slice(0, 1200),
        keyLevels: parsed ? sanitizeKeyLevels(parsed.keyLevels) : [],
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : '未知错误';
      return {
        ok: false,
        mode: req.mode,
        statusCode: 502,
        error: `调用 ${resolved.provider}/${resolved.modelId} 失败：${raw.slice(0, 180)}`,
      };
    }
  }

  const ai = createGeminiClient(env);
  if (!ai) {
    return {
      ok: false,
      mode: req.mode,
      statusCode: 503,
      error: '服务端尚未检测到 GEMINI_API_KEY，请在 Settings > Secrets 中配置，或切换至已配置的 Codex / Anthropic 模型。',
    };
  }

  let lastErrMessage = 'AI 解盘服务暂时繁忙，请稍后重试。';

  for (let mIdx = 0; mIdx < modelPlan.length; mIdx++) {
    const plan = modelPlan[mIdx];
    const model = plan.model;
    const isLastModel = mIdx === modelPlan.length - 1;
    const maxAttempts = isLastModel ? 2 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const config: Record<string, unknown> = {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: req.mode === 'breakdown' ? BREAKDOWN_SCHEMA : QA_SCHEMA,
        };
        if (plan.thinkingLevel) {
          config.thinkingConfig = { thinkingLevel: plan.thinkingLevel };
        }

        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config,
        });

        const rawText = (response.text ?? '').trim();
        if (!rawText) {
          lastErrMessage = 'AI 模型返回空内容，请重试。';
          continue;
        }

        const parsed = JSON.parse(rawText) as Record<string, unknown>;

        if (req.mode === 'breakdown') {
          const rawBias = String(parsed.bias ?? '').toUpperCase();
          const bias: ChartAiBreakdown['bias'] =
            rawBias === 'BULLISH' || rawBias === 'BEARISH' ? rawBias : 'NEUTRAL';
          const conf = Number(parsed.confidencePct);
          const confidencePct = Number.isFinite(conf)
            ? Math.max(35, Math.min(95, Math.round(conf)))
            : 65;

          const breakdown: ChartAiBreakdown = {
            bias,
            confidencePct,
            headline: String(parsed.headline ?? `${req.symbol} 均线与 ICT 结构解读`).slice(0, 80),
            marketStructureSummary: String(parsed.marketStructureSummary ?? '').slice(0, 320),
            maAnalysis: String(parsed.maAnalysis ?? '').slice(0, 360),
            ictAnalysis: String(parsed.ictAnalysis ?? '').slice(0, 460),
            actionablePlan: String(parsed.actionablePlan ?? '').slice(0, 420),
            keyLevels: sanitizeKeyLevels(parsed.keyLevels),
            riskWarnings: Array.isArray(parsed.riskWarnings)
              ? parsed.riskWarnings.map((w) => String(w).slice(0, 140)).slice(0, 3)
              : [],
            model,
            generatedAt: Math.floor(Date.now() / 1000),
          };
          return {
            ok: true,
            mode: 'breakdown',
            breakdown,
            model,
          };
        }

        return {
          ok: true,
          mode: 'qa',
          answer: String(parsed.answer ?? '').slice(0, 1200),
          keyLevels: sanitizeKeyLevels(parsed.keyLevels),
          model,
        };
      } catch (err) {
        const raw = err instanceof Error ? err.message : '未知错误';
        if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED')) {
          return {
            ok: false,
            mode: req.mode,
            statusCode: 403,
            error: 'GEMINI_API_KEY 无效或权限不足，请在 Settings > Secrets 中检查密钥配置。',
          };
        }
        const isTransient =
          raw.includes('503') ||
          raw.includes('429') ||
          raw.includes('UNAVAILABLE') ||
          raw.includes('high demand');
        lastErrMessage = isTransient
          ? 'AI 解盘服务当前请求高峰，请几秒后重试。'
          : `AI 图表解盘调用失败：${raw.slice(0, 140)}`;
        if (isTransient && attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        if (isTransient) break;
        return { ok: false, mode: req.mode, statusCode: 502, error: lastErrMessage };
      }
    }
  }

  return {
    ok: false,
    mode: req.mode,
    statusCode: 503,
    error: lastErrMessage,
  };
}
