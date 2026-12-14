import { resolveTokenizedEquityAnchor } from './equityAnchor.ts';
import type {
  AnchoredSentimentEvent,
  Candle,
  SentimentEvent,
  SentimentEventType,
  SentimentImpactLevel,
  SentimentPolarity,
  SymbolId,
} from './types.ts';

export interface SeekingAlphaMapping {
  saTicker: string;
  label: string;
  isProxy: boolean;
}

const HK_ADR_MAP: Record<string, { saTicker: string; label: string }> = {
  '00700.HK': { saTicker: 'TCEHY', label: 'Tencent ADR (TCEHY)' },
  '01810.HK': { saTicker: 'XIACF', label: 'Xiaomi ADR (XIACF)' },
  '09988.HK': { saTicker: 'BABA', label: 'Alibaba ADR (BABA)' },
  '03690.HK': { saTicker: 'MPNGY', label: 'Meituan ADR (MPNGY)' },
  '01211.HK': { saTicker: 'BYDDY', label: 'BYD ADR (BYDDY)' },
  '09618.HK': { saTicker: 'JD', label: 'JD.com ADR (JD)' },
  '09888.HK': { saTicker: 'BIDU', label: 'Baidu ADR (BIDU)' },
  '09999.HK': { saTicker: 'NTES', label: 'NetEase ADR (NTES)' },
  '02015.HK': { saTicker: 'LI', label: 'Li Auto ADR (LI)' },
  '09868.HK': { saTicker: 'XPEV', label: 'XPeng ADR (XPEV)' },
  '09866.HK': { saTicker: 'NIO', label: 'NIO ADR (NIO)' },
};

const TOKENIZED_EQUITY_SA_MAP: Record<string, { saTicker: string; label: string }> = {
  GOOGLB: { saTicker: 'GOOGL', label: 'Alphabet 代币化美股映射 (GOOGL)' },
  GOOGLC: { saTicker: 'GOOGL', label: 'Alphabet 代币化美股映射 (GOOGL)' },
  GOOGLX: { saTicker: 'GOOGL', label: 'Alphabet 代币化美股映射 (GOOGL)' },
  AAPLB: { saTicker: 'AAPL', label: 'Apple 代币化美股映射 (AAPL)' },
  AAPLX: { saTicker: 'AAPL', label: 'Apple 代币化美股映射 (AAPL)' },
  TSLAB: { saTicker: 'TSLA', label: 'Tesla 代币化美股映射 (TSLA)' },
  TSLAX: { saTicker: 'TSLA', label: 'Tesla 代币化美股映射 (TSLA)' },
  NVDAB: { saTicker: 'NVDA', label: 'NVIDIA 代币化美股映射 (NVDA)' },
  NVDAX: { saTicker: 'NVDA', label: 'NVIDIA 代币化美股映射 (NVDA)' },
  MSFTB: { saTicker: 'MSFT', label: 'Microsoft 代币化美股映射 (MSFT)' },
  AMZNB: { saTicker: 'AMZN', label: 'Amazon 代币化美股映射 (AMZN)' },
  METAB: { saTicker: 'META', label: 'Meta 代币化美股映射 (META)' },
  COINB: { saTicker: 'COIN', label: 'Coinbase 代币化美股映射 (COIN)' },
  MSTRB: { saTicker: 'MSTR', label: 'Strategy 代币化美股映射 (MSTR)' },
  NFLXB: { saTicker: 'NFLX', label: 'Netflix 代币化美股映射 (NFLX)' },
  AMDB: { saTicker: 'AMD', label: 'AMD 代币化美股映射 (AMD)' },
  PLTRB: { saTicker: 'PLTR', label: 'Palantir 代币化美股映射 (PLTR)' },
  AVGOB: { saTicker: 'AVGO', label: 'Broadcom 代币化美股映射 (AVGO)' },
  TSMB: { saTicker: 'TSM', label: 'TSMC 代币化美股映射 (TSM)' },
  MUB: { saTicker: 'MU', label: 'Micron 代币化美股映射 (MU)' },
  ORCLB: { saTicker: 'ORCL', label: 'Oracle 代币化美股映射 (ORCL)' },
  INTCB: { saTicker: 'INTC', label: 'Intel 代币化美股映射 (INTC)' },
  ARMB: { saTicker: 'ARM', label: 'ARM 代币化美股映射 (ARM)' },
  ASMLB: { saTicker: 'ASML', label: 'ASML 代币化美股映射 (ASML)' },
  SMCIB: { saTicker: 'SMCI', label: 'Super Micro 代币化美股映射 (SMCI)' },
  CRWDB: { saTicker: 'CRWD', label: 'CrowdStrike 代币化美股映射 (CRWD)' },
  COSTB: { saTicker: 'COST', label: 'Costco 代币化美股映射 (COST)' },
  LLYB: { saTicker: 'LLY', label: 'Eli Lilly 代币化美股映射 (LLY)' },
  BABAB: { saTicker: 'BABA', label: 'Alibaba 代币化美股映射 (BABA)' },
  HOODB: { saTicker: 'HOOD', label: 'Robinhood 代币化美股映射 (HOOD)' },
  CRCLB: { saTicker: 'CRCL', label: 'Circle 代币化美股映射 (CRCL)' },
  SOXXB: { saTicker: 'SOXX', label: 'SOXX 代币化美股映射 (SOXX)' },
  QQQB: { saTicker: 'QQQ', label: 'QQQ 代币化美股映射 (QQQ)' },
  SPYB: { saTicker: 'SPY', label: 'SPY 代币化美股映射 (SPY)' },
};

/**
 * Maps QuantDesk canonical symbols (including Binance stock perpetuals `ANT/USDT:PERP`,
 * tokenized stock spot `SPCXB/USDT`, crypto perps `BTC/USDT:PERP`, and global equities)
 * to official Seeking Alpha ticker symbols using the unified equity anchor registry.
 */
export function mapSymbolToSeekingAlphaTicker(symbol: SymbolId): SeekingAlphaMapping {
  const upper = symbol.trim().toUpperCase();
  if (upper === 'BTC/USDT' || upper === 'BTC/USDT:PERP') {
    return { saTicker: 'BTC-USD', label: 'Bitcoin (BTC-USD)', isProxy: false };
  }
  if (upper === 'ETH/USDT' || upper === 'ETH/USDT:PERP') {
    return { saTicker: 'ETH-USD', label: 'Ethereum (ETH-USD)', isProxy: false };
  }
  if (upper === 'SOL/USDT' || upper === 'SOL/USDT:PERP') {
    return { saTicker: 'SOL-USD', label: 'Solana (SOL-USD)', isProxy: false };
  }
  if (upper === 'NVDA.US') return { saTicker: 'NVDA', label: 'NVIDIA Corp (NVDA)', isProxy: false };
  if (upper === 'AAPL.US') return { saTicker: 'AAPL', label: 'Apple Inc. (AAPL)', isProxy: false };

  // Unified Binance tokenized stock spot (*B/USDT) & TradFi stock perpetual (*/USDT:PERP) anchor
  const anchor = resolveTokenizedEquityAnchor(upper);
  if (anchor) {
    return {
      saTicker: anchor.saTicker,
      label: `锚定美股 ${anchor.displayName} (${anchor.saTicker})`,
      isProxy: true,
    };
  }

  if (upper.endsWith('/USDT:PERP')) {
    const base = upper.replace('/USDT:PERP', '');
    return { saTicker: `${base}-USD`, label: `${base} (${base}-USD)`, isProxy: false };
  }
  if (upper.endsWith('/USDT')) {
    const base = upper.replace('/USDT', '');
    const tokenized = TOKENIZED_EQUITY_SA_MAP[base];
    if (tokenized) return { ...tokenized, isProxy: true };
    return { saTicker: `${base}-USD`, label: `${base} (${base}-USD)`, isProxy: false };
  }
  if (upper.endsWith('.US')) {
    const base = upper.replace('.US', '');
    return { saTicker: base, label: `${base} (美股)`, isProxy: false };
  }
  if (upper.endsWith('.HK')) {
    const adr = HK_ADR_MAP[upper];
    if (adr) return { ...adr, isProxy: true };
    return { saTicker: 'KWEB', label: `${upper} 港股中概映射 (KWEB)`, isProxy: true };
  }
  if (upper.endsWith('.SH') || upper.endsWith('.SZ') || upper.endsWith('.CFFEX')) {
    return { saTicker: 'ASHR', label: `${upper} A股/沪深300映射 (ASHR)`, isProxy: true };
  }
  return { saTicker: upper, label: upper, isProxy: true };
}

export function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

const BULLISH_TERMS = [
  'upgrade',
  'upgrades',
  'buy',
  'strong buy',
  'beat',
  'beats',
  'surge',
  'surges',
  'rally',
  'rallies',
  'soar',
  'soars',
  'record',
  'breakout',
  'bullish',
  'raises guidance',
  'growth',
  'buyback',
  'partnership',
  'approval',
  'etf inflow',
  'outperform',
  'top pick',
  'jumps',
  '利好',
  '超预期',
  '增持',
  '上调',
];

const BEARISH_TERMS = [
  'downgrade',
  'downgrades',
  'sell',
  'strong sell',
  'miss',
  'misses',
  'slide',
  'slides',
  'drop',
  'drops',
  'plunge',
  'plunges',
  'fall',
  'falls',
  'risk',
  'risks',
  'warning',
  'cuts',
  'cut',
  'lawsuit',
  'probe',
  'sec',
  'ban',
  'tariff',
  'bearish',
  'overvalued',
  'underperform',
  'headwind',
  'delay',
  'slump',
  '利空',
  '下调',
  '减持',
  '风险',
];

const HIGH_IMPACT_TERMS = [
  '10-q',
  '10-k',
  'earnings',
  'guidance',
  'fed',
  'fomc',
  'cpi',
  'sec',
  'upgrade',
  'downgrade',
  'etf',
  'tariff',
  'antitrust',
  'buyback',
  'dividend',
  'ceo',
  'merger',
  'acquisition',
  '财报',
  '指引',
  '评级',
];

const OPINION_SPECULATION_PATTERNS: RegExp[] = [
  /\bcould\s+(reach|hit|fall|drop|sink|plunge|crash|tumble|surge|rally|soar|top|bottom|test|retest|slide)\b/i,
  /\bmay\s+(reach|hit|fall|drop|plunge|slide|tumble|surge)\b/i,
  /\bmight\s+(reach|hit|fall|drop|plunge|slide)\b/i,
  /\b(says|said|predicts|predicted|prediction|forecasts|forecast|warns|warned|believes|thinks|expects|opines|speculates|claims|reckons|sees\s+.+\s+(at|reaching|falling|hitting))\b/i,
  /\b(price\s+target|analyst\s+says|strategist|pundit|commentary|opinion)\b/i,
  /(称|预测|预计|或将|或下探|可能下探|可能跌至|可能跌破|可能涨至|看空至|看涨至|认为|喊话|观点|名嘴|分析师称|警告称)/,
];

const HARD_FACTUAL_CATALYST_PATTERNS: RegExp[] = [
  /\b(sec\s+(sues|charges|approves|rejects|files|investigates)|lawsuit|indicted|arrested|antitrust|subpoena)\b/i,
  /\b(hacked|hack|exploit|exploited|breach|stolen|drained|insolvent|bankruptcy|chapter\s+11|delist|delisting|halted)\b/i,
  /\b(10-q|10-k|8-k|earnings\s+(beat|miss|report|results)|q[1-4]\s+(eps|revenue|results)|cpi|fomc|fed\s+(cuts|hikes|holds|raises)|tariff|etf\s+(approved|approval|inflow|outflow))\b/i,
  /(被盗|黑客|漏洞攻击|破产|退市|下架|起诉|立案|监管处罚|财报|议息|加息|降息|通胀数据|批准etf)/i,
];

export const OPINION_SENTIMENT_DISCOUNT = 0.3;

/**
 * Identifies pundit commentary / speculative price predictions (e.g. "Scaramucci says Bitcoin could reach $30k")
 * so they can be discounted (0.3x) rather than polluting real event anchors and risk gates.
 * Hard factual catalysts (hacks, lawsuits, earnings, CPI/FOMC, SEC filings) are never discounted.
 */
export function isOpinionPredictionText(text: string): boolean {
  if (!text) return false;
  if (HARD_FACTUAL_CATALYST_PATTERNS.some((re) => re.test(text))) {
    return false;
  }
  return OPINION_SPECULATION_PATTERNS.some((re) => re.test(text));
}

/**
 * Computes fast deterministic financial-lexicon sentiment baseline for an event title/summary
 * prior to optional LLM deep analysis. Opinion/prediction pieces are automatically discounted by 0.3x.
 */
export function scoreBaselineSentiment(text: string): {
  polarity: SentimentPolarity;
  score: number;
  impact: SentimentImpactLevel;
  isOpinion: boolean;
} {
  const lower = text.toLowerCase();
  let bullHits = 0;
  let bearHits = 0;
  let impactHits = 0;

  for (const t of BULLISH_TERMS) {
    if (lower.includes(t)) bullHits += 1;
  }
  for (const t of BEARISH_TERMS) {
    if (lower.includes(t)) bearHits += 1;
  }
  for (const t of HIGH_IMPACT_TERMS) {
    if (lower.includes(t)) impactHits += 1;
  }

  const isOpinion = isOpinionPredictionText(text);
  const rawBase = Math.max(-90, Math.min(90, (bullHits - bearHits) * 28));
  const rawScore = isOpinion ? Math.round(rawBase * OPINION_SENTIMENT_DISCOUNT) : rawBase;
  const polarity: SentimentPolarity =
    rawScore >= 18 ? 'BULLISH' : rawScore <= -18 ? 'BEARISH' : 'NEUTRAL';
  const impact: SentimentImpactLevel = isOpinion
    ? 'LOW'
    : impactHits >= 2 || Math.abs(rawScore) >= 56
      ? 'HIGH'
      : impactHits >= 1 || Math.abs(rawScore) >= 24
        ? 'MEDIUM'
        : 'LOW';

  return { polarity, score: rawScore, impact, isOpinion };
}

function sanitizeSeekingAlphaUrl(rawUrl: string): string | undefined {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol === 'https:' && (u.hostname === 'seekingalpha.com' || u.hostname.endsWith('.seekingalpha.com'))) {
      return u.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Safely parses Seeking Alpha official RSS XML (`https://seekingalpha.com/api/sa/combined/{TICKER}.xml`)
 * into normalized SentimentEvent objects.
 */
export function parseSeekingAlphaRssXml(
  xml: string,
  symbol: SymbolId,
  saTicker: string,
  maxItems = 24
): SentimentEvent[] {
  const items: SentimentEvent[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null && items.length < maxItems) {
    const block = match[1];
    const extract = (tag: string): string => {
      const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block);
      return m ? decodeXmlEntities(m[1]) : '';
    };

    const title = extract('title');
    if (!title) continue;

    const rawLink = extract('link');
    const guid = extract('guid');
    const pubDateStr = extract('pubDate');
    const author = extract('sa:author_name') || 'Seeking Alpha';

    const parsedMs = Date.parse(pubDateStr);
    const publishedAt = Number.isFinite(parsedMs)
      ? Math.floor(parsedMs / 1000)
      : Math.floor(Date.now() / 1000);

    const relatedTickers: string[] = [];
    const stockRegex = /<sa:symbol>([\s\S]*?)<\/sa:symbol>/gi;
    let stockMatch: RegExpExecArray | null;
    while ((stockMatch = stockRegex.exec(block)) !== null) {
      const tk = decodeXmlEntities(stockMatch[1]).toUpperCase();
      if (tk && !relatedTickers.includes(tk)) relatedTickers.push(tk);
    }

    const isArticle =
      guid.includes('Article:') || rawLink.includes('/article/') || title.includes(':');
    const eventType: SentimentEventType =
      guid.includes('Article:') || rawLink.includes('/article/')
        ? 'ANALYSIS'
        : isArticle && !guid.includes('MarketCurrent:')
          ? 'ANALYSIS'
          : 'NEWS';

    const rawSummary = extract('description') || extract('content:encoded') || extract('sa:summary');
    const summary =
      rawSummary && rawSummary.toLowerCase() !== title.toLowerCase()
        ? rawSummary.slice(0, 320)
        : undefined;

    const baseline = scoreBaselineSentiment(summary ? `${title} ${summary}` : title);
    const idSeed = guid.replace(/[^a-zA-Z0-9_-]/g, '').slice(-16) || String(publishedAt);

    items.push({
      id: `sa_${saTicker.toLowerCase()}_${idSeed}_${items.length}`,
      symbol,
      saTicker,
      providerId: 'seeking_alpha_rss',
      providerName: 'Seeking Alpha',
      source: 'SEEKING_ALPHA_RSS',
      eventType,
      title,
      summary,
      author,
      link: sanitizeSeekingAlphaUrl(rawLink),
      publishedAt,
      relatedTickers: relatedTickers.slice(0, 6),
      baselinePolarity: baseline.polarity,
      baselineScore: baseline.score,
      baselineImpact: baseline.impact,
      isOpinion: baseline.isOpinion || undefined,
    });
  }

  return items.sort((a, b) => b.publishedAt - a.publishedAt);
}

/**
 * Anchors Seeking Alpha events to the exact corresponding candlestick bar on the chart
 * and computes post-event price reaction (+1 bar, +4 bars, to latest) and volume spike ratio.
 */
export function anchorEventsToCandles(
  events: SentimentEvent[],
  candles: Candle[]
): AnchoredSentimentEvent[] {
  if (candles.length === 0) {
    return events.map((ev) => ({
      ...ev,
      inChartWindow: false,
      anchoredCandleTime: null,
      anchoredCandleIndex: null,
      eventBarPrice: null,
      post1BarReturnPct: null,
      post4BarReturnPct: null,
      postToNowReturnPct: null,
      volumeSpikeRatio: null,
    }));
  }

  const firstTime = candles[0].time;
  const lastCandle = candles[candles.length - 1];
  const stepSec = candles.length >= 2 ? Math.max(60, candles[1].time - candles[0].time) : 3600;
  const windowEnd = lastCandle.time + stepSec;

  return events.map((ev) => {
    // Allow anchoring events within [firstTime - stepSec, windowEnd + stepSec]
    if (ev.publishedAt < firstTime - stepSec || ev.publishedAt > windowEnd + stepSec) {
      return {
        ...ev,
        inChartWindow: false,
        anchoredCandleTime: null,
        anchoredCandleIndex: null,
        eventBarPrice: null,
        post1BarReturnPct: null,
        post4BarReturnPct: null,
        postToNowReturnPct: null,
        volumeSpikeRatio: null,
      };
    }

    // Binary search for the candle whose interval contains ev.publishedAt
    let lo = 0;
    let hi = candles.length - 1;
    let bestIdx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (candles[mid].time <= ev.publishedAt) {
        bestIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    const bar = candles[bestIdx];
    const barPrice = bar.close;
    const post1 = bestIdx + 1 < candles.length ? candles[bestIdx + 1].close : null;
    const post4 = bestIdx + 4 < candles.length ? candles[bestIdx + 4].close : null;

    const pct = (target: number | null): number | null => {
      if (target === null || barPrice <= 0) return null;
      return Number((((target - barPrice) / barPrice) * 100).toFixed(2));
    };

    // Trailing 20-bar average volume for spike ratio
    const volStart = Math.max(0, bestIdx - 20);
    const volSlice = candles.slice(volStart, bestIdx + 1);
    const avgVol =
      volSlice.length > 0
        ? volSlice.reduce((acc, c) => acc + c.volume, 0) / volSlice.length
        : 0;
    const volumeSpikeRatio = avgVol > 0 ? Number((bar.volume / avgVol).toFixed(2)) : null;

    return {
      ...ev,
      inChartWindow: true,
      anchoredCandleTime: bar.time,
      anchoredCandleIndex: bestIdx,
      eventBarPrice: barPrice,
      post1BarReturnPct: pct(post1),
      post4BarReturnPct: pct(post4),
      postToNowReturnPct: pct(lastCandle.close),
      volumeSpikeRatio,
    };
  });
}

/**
 * Computes aggregate Seeking Alpha sentiment score across anchored events.
 */
export function summarizeChartSentiment(events: AnchoredSentimentEvent[]): {
  anchoredCount: number;
  totalCount: number;
  bullishCount: number;
  bearishCount: number;
  neutralCount: number;
  compositeScore: number;
  compositeBias: SentimentPolarity;
} {
  const anchored = events.filter((e) => e.inChartWindow);
  const pool = anchored.length > 0 ? anchored : events;
  let bullishCount = 0;
  let bearishCount = 0;
  let neutralCount = 0;
  let weightedScoreSum = 0;
  let totalWeight = 0;

  for (const ev of pool) {
    const opinion = Boolean(ev.isOpinion ?? isOpinionPredictionText(ev.title));
    const pol = ev.aiAnalysis?.polarity ?? ev.baselinePolarity;
    const rawSc = ev.aiAnalysis?.score ?? ev.baselineScore;
    // If LLM returned an undiscounted score for an opinion headline, apply 0.3x weight in aggregate
    const sc = opinion && ev.aiAnalysis ? Math.round(rawSc * OPINION_SENTIMENT_DISCOUNT) : rawSc;
    const weight = opinion ? OPINION_SENTIMENT_DISCOUNT : 1;
    if (pol === 'BULLISH') bullishCount += 1;
    else if (pol === 'BEARISH') bearishCount += 1;
    else neutralCount += 1;
    weightedScoreSum += sc * weight;
    totalWeight += weight;
  }

  const compositeScore = totalWeight > 0 ? Math.round(weightedScoreSum / totalWeight) : 0;
  const compositeBias: SentimentPolarity =
    compositeScore >= 15 ? 'BULLISH' : compositeScore <= -15 ? 'BEARISH' : 'NEUTRAL';

  return {
    anchoredCount: anchored.length,
    totalCount: events.length,
    bullishCount,
    bearishCount,
    neutralCount,
    compositeScore,
    compositeBias,
  };
}

/**
 * Generates an instant, zero-latency structured Chinese quantitative verdict for an anchored
 * sentiment event so users immediately see actionable analysis before/while Gemini deep analysis runs.
 */
export function buildInstantSentimentAnalysis(ev: AnchoredSentimentEvent): {
  chineseHeadline: string;
  polarity: SentimentPolarity;
  score: number;
  impactLevel: SentimentImpactLevel;
  eventSummary: string;
  priceReactionAnalysis: string;
  tradingThesis: string;
  keyRisks: string[];
  analyzedAt: number;
  model: string;
} {
  const polarity = ev.baselinePolarity;
  const score = ev.baselineScore;
  const impactLevel = ev.baselineImpact;
  const srcLabel = ev.providerName ?? 'Seeking Alpha';
  const kindLabel =
    ev.eventType === 'SUBSCRIBER_NOTE'
      ? '订阅深度研报'
      : ev.eventType === 'ANALYSIS'
        ? '专栏深度研报'
        : '实时市场快讯';
  const biasText =
    polarity === 'BULLISH' ? '偏多催化' : polarity === 'BEARISH' ? '偏空压制' : '中性观察';

  const isOpinion = Boolean(ev.isOpinion ?? isOpinionPredictionText(ev.title));
  const opinionTag = isOpinion ? '（名嘴/预测类观点，系统已自动按 0.3 折降权，不干扰主趋势风控）' : '';
  const eventSummary = ev.summary
    ? `${srcLabel}${kindLabel}（${ev.author}）释放${biasText}信号（初始情绪分 ${score >= 0 ? `+${score}` : score}）${opinionTag}，正文要点指向「${ev.summary.slice(0, 90)}${ev.summary.length > 90 ? '...' : ''}」。`
    : `${srcLabel}${kindLabel}（${ev.author}）聚焦 ${ev.symbol}，文本情绪判定为${biasText}（评分 ${score >= 0 ? `+${score}` : score}，影响度 ${impactLevel}）${opinionTag}，核心议题围绕原文标题展开。`;

  const p1 = ev.post1BarReturnPct;
  const pNow = ev.postToNowReturnPct;
  const vol = ev.volumeSpikeRatio;

  let priceReactionAnalysis: string;
  let tradingThesis: string;
  const keyRisks: string[] = [];

  if (!ev.inChartWindow || ev.eventBarPrice === null) {
    priceReactionAnalysis =
      '该事件发布时间早于当前 K 线视野窗口，可切换 4h / 1d 周期查看历史锚点上的完整价量反应。';
    tradingThesis =
      '暂仅作背景情绪参考，以当前周期均线排列、ICT 折溢价位置与关键支撑/阻力反应作为实际下单依据。';
    keyRisks.push('历史消息可能已被市场充分定价，切忌滞后追单');
  } else {
    const moveDesc = `锚定价 ${ev.eventBarPrice}，发后首根 ${
      p1 !== null ? `${p1 >= 0 ? '+' : ''}${p1.toFixed(2)}%` : '—'
    }，累计至今 ${pNow !== null ? `${pNow >= 0 ? '+' : ''}${pNow.toFixed(2)}%` : '—'}`;
    const volDesc =
      vol !== null
        ? vol >= 1.5
          ? `，伴随放量 ${vol.toFixed(2)}x（资金真实介入）`
          : vol < 0.65
            ? `，但量能仅 ${vol.toFixed(2)}x（偏缩量，延续性待放量验证）`
            : `，量能 ${vol.toFixed(2)}x（温和换手）`
        : '';

    const confirmedBull = polarity === 'BULLISH' && (pNow ?? 0) > 0.25;
    const confirmedBear = polarity === 'BEARISH' && (pNow ?? 0) < -0.25;
    const divergedBull = polarity === 'BULLISH' && (pNow ?? 0) < -0.35;
    const divergedBear = polarity === 'BEARISH' && (pNow ?? 0) > 0.35;

    if (confirmedBull) {
      priceReactionAnalysis = `${moveDesc}${volDesc}，盘面顺势走高验证了多头情绪催化。`;
      tradingThesis =
        '消息面与盘面形成正向共振，但不宜情绪冲高直接追涨，优先等回踩均线或 ICT 支撑位结合止损分批介入。';
    } else if (confirmedBear) {
      priceReactionAnalysis = `${moveDesc}${volDesc}，价格同步承压走弱，空头情绪已传导至盘面。`;
      tradingThesis =
        '利空已引发下探，持仓建议严守结构防守位或反抽阻力减仓；未持仓者切忌急跌途中盲目抄底，待放量止跌再观察。';
    } else if (divergedBull) {
      priceReactionAnalysis = `${moveDesc}${volDesc}，呈现「利好发布但价格走弱」的典型背离/利好出尽特征。`;
      tradingThesis =
        '警惕“买预期、卖事实”抛压，切勿仅凭偏多标题逆势重仓接盘，需观察下方支撑是否出现真实承接阳线。';
      keyRisks.push('情绪与价格走势背离，谨防利好兑现后的持续回调');
    } else if (divergedBear) {
      priceReactionAnalysis = `${moveDesc}${volDesc}，呈现「利空落地反涨」的韧性特征，下方买盘承接较强。`;
      tradingThesis =
        '盘面对偏空言论消化良好，切忌看空标题地板追空；若能稳守均线支撑，可顺盘面结构而非单一消息交易。';
      keyRisks.push('消息面仍存分歧，短线反弹遇前高压力时注意分批止盈');
    } else {
      priceReactionAnalysis = `${moveDesc}${volDesc}，市场对单条消息反应相对克制，仍按原有技术结构运行。`;
      tradingThesis =
        '单条舆情尚未扭转主趋势，建议将其作为辅助参考，严格以盯盘雷达的折溢价区间与结构止损计划为准。';
    }

    if (vol !== null && vol < 0.65) {
      keyRisks.push(`当前量能仅 ${vol.toFixed(2)}x 偏低，警惕缩量浅插针洗盘`);
    }
  }

  keyRisks.push('单一研报/快讯观点具有时效性与立场偏差，实盘下单务必附带结构止损');

  return {
    chineseHeadline: ev.title,
    polarity,
    score,
    impactLevel,
    eventSummary,
    priceReactionAnalysis,
    tradingThesis,
    keyRisks: keyRisks.slice(0, 3),
    analyzedAt: Math.floor(Date.now() / 1000),
    model: 'instant-quant-baseline',
  };
}

