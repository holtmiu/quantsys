import { GoogleGenAI, Type } from '@google/genai';
import {
  mapSymbolToSeekingAlphaTicker,
  parseSeekingAlphaRssXml,
} from '../quant/sentiment.ts';
import type {
  SentimentAiAnalysis,
  SentimentEvent,
  SentimentImpactLevel,
  SentimentPolarity,
  SymbolId,
} from '../quant/types.ts';

const SAFE_TICKER_REGEX = /^[A-Z0-9.-]{1,12}$/;
const FEED_CACHE_TTL_MS = 90_000;

interface FeedCacheEntry {
  fetchedAt: number;
  events: SentimentEvent[];
  sourceMode: 'live-seeking-alpha' | 'unavailable';
}

const feedCache = new Map<string, FeedCacheEntry>();

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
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
 * Fetches live Seeking Alpha RSS news & analyst feed strictly from the official
 * seekingalpha.com host (with short in-memory caching to avoid rate limits).
 */
export async function fetchSeekingAlphaFeed(
  symbol: SymbolId,
  forceRefresh = false,
  fetchImpl: typeof fetch = fetch
): Promise<{
  symbol: SymbolId;
  saTicker: string;
  saLabel: string;
  isProxy: boolean;
  sourceMode: 'live-seeking-alpha' | 'unavailable';
  fetchedAt: number;
  events: SentimentEvent[];
  message?: string;
}> {
  const mapping = mapSymbolToSeekingAlphaTicker(symbol);
  if (!SAFE_TICKER_REGEX.test(mapping.saTicker)) {
    return {
      symbol,
      saTicker: mapping.saTicker,
      saLabel: mapping.label,
      isProxy: mapping.isProxy,
      sourceMode: 'unavailable',
      fetchedAt: Date.now(),
      events: [],
      message: '标的代码不符合 Seeking Alpha 规范。',
    };
  }

  const cacheKey = `${symbol}:${mapping.saTicker}`;
  const cached = feedCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < FEED_CACHE_TTL_MS) {
    return {
      symbol,
      saTicker: mapping.saTicker,
      saLabel: mapping.label,
      isProxy: mapping.isProxy,
      sourceMode: cached.sourceMode,
      fetchedAt: cached.fetchedAt,
      events: cached.events,
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    let activeTicker = mapping.saTicker;
    let activeLabel = mapping.label;
    let activeIsProxy = mapping.isProxy;

    const fetchFeed = (ticker: string) =>
      fetchImpl(`https://seekingalpha.com/api/sa/combined/${encodeURIComponent(ticker)}.xml`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; QuantDeskFeedReader/1.0)',
          Accept: 'application/xml, text/xml, */*',
        },
        signal: controller.signal,
      });

    let res = await fetchFeed(activeTicker);
    let xml = res.ok ? await res.text() : '';
    let events = res.ok ? parseSeekingAlphaRssXml(xml, symbol, activeTicker, 24) : [];

    // Future-proof fallback for unlisted tokenized stocks or stock perpetuals
    // (e.g. XYZB-USD -> XYZ, or NEWCO-USD -> NEWCO) when primary -USD RSS returns 404 or 0 items
    if ((!res.ok || events.length === 0) && activeTicker.endsWith('-USD')) {
      const base = activeTicker.slice(0, -4);
      const candidates: string[] = [];
      if (base.length >= 4 && /[BCX]$/.test(base)) {
        candidates.push(base.slice(0, -1));
      }
      if (base.length >= 2 && base.length <= 6) {
        candidates.push(base);
      }
      for (const candidate of candidates) {
        if (!SAFE_TICKER_REGEX.test(candidate)) continue;
        const retryRes = await fetchFeed(candidate);
        if (!retryRes.ok) continue;
        const retryXml = await retryRes.text();
        const retryEvents = parseSeekingAlphaRssXml(retryXml, symbol, candidate, 24);
        if (retryEvents.length > 0 || !res.ok) {
          res = retryRes;
          xml = retryXml;
          events = retryEvents;
          activeTicker = candidate;
          activeLabel = `锚定美股映射 (${candidate})`;
          activeIsProxy = true;
          if (retryEvents.length > 0) break;
        }
      }
    }

    if (!res.ok) {
      return {
        symbol,
        saTicker: activeTicker,
        saLabel: activeLabel,
        isProxy: activeIsProxy,
        sourceMode: 'unavailable',
        fetchedAt: Date.now(),
        events: [],
        message:
          res.status === 404
            ? `Seeking Alpha 暂无 ${activeTicker} 专属舆情频道（常见于代币化股票或小市值币种），可切换对应正股标的，或在「管理舆情 API」中接入 CryptoPanic / Finnhub。`
            : `Seeking Alpha 舆情源返回 HTTP ${res.status}，请稍后重试或手动导入订阅研报。`,
      };
    }

    const fetchedAt = Date.now();
    feedCache.set(cacheKey, { fetchedAt, events, sourceMode: 'live-seeking-alpha' });

    return {
      symbol,
      saTicker: activeTicker,
      saLabel: activeLabel,
      isProxy: activeIsProxy,
      sourceMode: 'live-seeking-alpha',
      fetchedAt,
      events,
    };
  } catch (err) {
    const reason = err instanceof Error && err.name === 'AbortError' ? '连接超时' : '网络不可达';
    return {
      symbol,
      saTicker: mapping.saTicker,
      saLabel: mapping.label,
      isProxy: mapping.isProxy,
      sourceMode: 'unavailable',
      fetchedAt: Date.now(),
      events: [],
      message: `拉取 Seeking Alpha 实时源失败（${reason}），可稍后刷新或直接导入订阅文章进行事件锚定。`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export interface AnalyzeEventRequest {
  symbol: SymbolId;
  saTicker: string;
  eventTitle: string;
  eventSummary?: string;
  eventType: string;
  author?: string;
  quantRating?: string;
  publishedAtIso: string;
  marketContext: {
    currentPrice: number;
    eventBarPrice?: number | null;
    post1BarReturnPct?: number | null;
    post4BarReturnPct?: number | null;
    postToNowReturnPct?: number | null;
    volumeSpikeRatio?: number | null;
    maTrendLabel?: string;
  };
}

/**
 * Analyzes a Seeking Alpha event anchored to K-line price reaction using server-side Gemini.
 */
export async function analyzeSeekingAlphaEvent(
  req: AnalyzeEventRequest
): Promise<{ ok: boolean; analysis?: SentimentAiAnalysis; error?: string; statusCode?: number }> {
  const ai = createGeminiClient();
  if (!ai) {
    return {
      ok: false,
      statusCode: 503,
      error: '服务端尚未检测到 GEMINI_API_KEY，请在 Settings > Secrets 中配置后再运行 AI 事件深度分析。',
    };
  }

  const mc = req.marketContext;
  const formatPct = (val?: number | null) =>
    val == null || !Number.isFinite(val) ? '无数据' : `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;

  const prompt = [
    `标的：${req.symbol}（Seeking Alpha 代码：${req.saTicker}）`,
    `事件类型：${req.eventType}`,
    `发布时间：${req.publishedAtIso}`,
    req.author ? `作者/来源：${req.author}` : '',
    req.quantRating ? `Seeking Alpha Quant 评级：${req.quantRating}` : '',
    `事件标题：${req.eventTitle}`,
    req.eventSummary ? `正文摘要/笔记：${req.eventSummary.slice(0, 1200)}` : '',
    '--- 锚定 K 线盘面上下文 ---',
    `当前现价：${Number.isFinite(mc.currentPrice) ? mc.currentPrice : '未知'}`,
    `事件锚定 K 线收盘价：${mc.eventBarPrice != null && Number.isFinite(mc.eventBarPrice) ? mc.eventBarPrice : '不在当前图表窗口内'}`,
    `事件后 +1 根 K 线涨跌幅：${formatPct(mc.post1BarReturnPct)}`,
    `事件后 +4 根 K 线涨跌幅：${formatPct(mc.post4BarReturnPct)}`,
    `事件锚定至当前累计涨跌幅：${formatPct(mc.postToNowReturnPct)}`,
    `事件 K 线成交量相对 20 周期均量倍数：${mc.volumeSpikeRatio != null && Number.isFinite(mc.volumeSpikeRatio) ? `${mc.volumeSpikeRatio.toFixed(2)}x` : '无数据'}`,
    mc.maTrendLabel ? `当前均线趋势状态：${mc.maTrendLabel}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const candidateModels = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] as const;
  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      polarity: {
        type: Type.STRING,
        description: '必须是 BULLISH、NEUTRAL 或 BEARISH 之一',
      },
      score: {
        type: Type.NUMBER,
        description: '情绪量化打分，范围 -100 到 100',
      },
      impactLevel: {
        type: Type.STRING,
        description: '必须是 HIGH、MEDIUM 或 LOW 之一',
      },
      chineseHeadline: {
        type: Type.STRING,
        description: '精准的简体中文事件标题（28字以内）',
      },
      eventSummary: {
        type: Type.STRING,
        description: '1-2 句核心事件逻辑解读',
      },
      priceReactionAnalysis: {
        type: Type.STRING,
        description: '结合事件发布后 K 线涨跌幅与量能倍数的盘面定价验证（说明市场是否已消化或出现量价背离）',
      },
      tradingThesis: {
        type: Type.STRING,
        description: '结合当前均线趋势的量化策略应对与仓位/止损建议',
      },
      keyRisks: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: '2-3 条具体风险提示',
      },
    },
    required: [
      'polarity',
      'score',
      'impactLevel',
      'chineseHeadline',
      'eventSummary',
      'priceReactionAnalysis',
      'tradingThesis',
      'keyRisks',
    ],
  };

  let lastErrMessage = '上游分析服务暂时繁忙，请稍后重试。';

  for (const model of candidateModels) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction:
              '你是一名资深买方量化研究员与事件驱动交易专家。请基于 Seeking Alpha 舆情事件及其发布后的实际 K 线价量反应，输出结构化简体中文分析。结论客观克制、数据驱动、不夸大，每段控制在 1-2 句精炼专业表达。',
            responseMimeType: 'application/json',
            responseSchema,
          },
        });

        const rawText = (response.text ?? '').trim();
        if (!rawText) {
          lastErrMessage = '分析模型返回内容为空，请重试。';
          continue;
        }

        const parsed = JSON.parse(rawText) as {
          polarity?: string;
          score?: number;
          impactLevel?: string;
          chineseHeadline?: string;
          eventSummary?: string;
          priceReactionAnalysis?: string;
          tradingThesis?: string;
          keyRisks?: string[];
        };

        const polarity: SentimentPolarity =
          parsed.polarity === 'BULLISH' || parsed.polarity === 'BEARISH' ? parsed.polarity : 'NEUTRAL';
        const impactLevel: SentimentImpactLevel =
          parsed.impactLevel === 'HIGH' || parsed.impactLevel === 'LOW' ? parsed.impactLevel : 'MEDIUM';
        const score = Number.isFinite(Number(parsed.score))
          ? Math.max(-100, Math.min(100, Math.round(Number(parsed.score))))
          : 0;

        return {
          ok: true,
          analysis: {
            polarity,
            score,
            impactLevel,
            chineseHeadline: String(parsed.chineseHeadline || req.eventTitle).slice(0, 100),
            eventSummary: String(parsed.eventSummary || '').slice(0, 400),
            priceReactionAnalysis: String(parsed.priceReactionAnalysis || '').slice(0, 400),
            tradingThesis: String(parsed.tradingThesis || '').slice(0, 400),
            keyRisks: Array.isArray(parsed.keyRisks)
              ? parsed.keyRisks.map((r) => String(r).slice(0, 160)).slice(0, 4)
              : [],
            analyzedAt: Math.floor(Date.now() / 1000),
            model,
          },
        };
      } catch (err) {
        const raw = err instanceof Error ? err.message : '未知错误';
        const isTransient = raw.includes('503') || raw.includes('429') || raw.includes('UNAVAILABLE') || raw.includes('high demand');
        if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED')) {
          return {
            ok: false,
            statusCode: 403,
            error: 'GEMINI_API_KEY 无效或权限不足，请在 Settings > Secrets 中检查密钥配置。',
          };
        }
        lastErrMessage = isTransient
          ? 'AI 分析服务当前请求高峰，请几秒后点击「AI 事件研判」重试。'
          : `AI 事件分析调用失败：${raw.slice(0, 140)}`;
        if (isTransient && attempt === 0) {
          await new Promise((r) => setTimeout(r, 700));
          continue;
        }
        if (isTransient) {
          break; // try next fallback model
        }
        return { ok: false, statusCode: 502, error: lastErrMessage };
      }
    }
  }

  return {
    ok: false,
    statusCode: 503,
    error: lastErrMessage,
  };
}
