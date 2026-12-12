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
};

/**
 * Maps QuantDesk canonical symbols (including dynamically searched global symbols)
 * to official Seeking Alpha ticker symbols.
 */
export function mapSymbolToSeekingAlphaTicker(symbol: SymbolId): SeekingAlphaMapping {
  const upper = symbol.trim().toUpperCase();
  if (upper === 'BTC/USDT') return { saTicker: 'BTC-USD', label: 'Bitcoin (BTC-USD)', isProxy: false };
  if (upper === 'ETH/USDT') return { saTicker: 'ETH-USD', label: 'Ethereum (ETH-USD)', isProxy: false };
  if (upper === 'SOL/USDT') return { saTicker: 'SOL-USD', label: 'Solana (SOL-USD)', isProxy: false };
  if (upper === 'NVDA.US') return { saTicker: 'NVDA', label: 'NVIDIA Corp (NVDA)', isProxy: false };
  if (upper === 'AAPL.US') return { saTicker: 'AAPL', label: 'Apple Inc. (AAPL)', isProxy: false };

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
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/g, "'")
    .replace(/&#xA9;/gi, '©')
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

/**
 * Computes fast deterministic financial-lexicon sentiment baseline for an event title/summary
 * prior to optional LLM deep analysis.
 */
export function scoreBaselineSentiment(text: string): {
  polarity: SentimentPolarity;
  score: number;
  impact: SentimentImpactLevel;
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

  const rawScore = Math.max(-90, Math.min(90, (bullHits - bearHits) * 28));
  const polarity: SentimentPolarity =
    rawScore >= 18 ? 'BULLISH' : rawScore <= -18 ? 'BEARISH' : 'NEUTRAL';
  const impact: SentimentImpactLevel =
    impactHits >= 2 || Math.abs(rawScore) >= 56
      ? 'HIGH'
      : impactHits >= 1 || Math.abs(rawScore) >= 24
        ? 'MEDIUM'
        : 'LOW';

  return { polarity, score: rawScore, impact };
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

    const baseline = scoreBaselineSentiment(title);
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
      author,
      link: sanitizeSeekingAlphaUrl(rawLink),
      publishedAt,
      relatedTickers: relatedTickers.slice(0, 6),
      baselinePolarity: baseline.polarity,
      baselineScore: baseline.score,
      baselineImpact: baseline.impact,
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
  let scoreSum = 0;

  for (const ev of pool) {
    const pol = ev.aiAnalysis?.polarity ?? ev.baselinePolarity;
    const sc = ev.aiAnalysis?.score ?? ev.baselineScore;
    if (pol === 'BULLISH') bullishCount += 1;
    else if (pol === 'BEARISH') bearishCount += 1;
    else neutralCount += 1;
    scoreSum += sc;
  }

  const compositeScore = pool.length > 0 ? Math.round(scoreSum / pool.length) : 0;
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
