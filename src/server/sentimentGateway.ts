import { resolveTokenizedEquityAnchor } from '../quant/equityAnchor.ts';
import {
  OPINION_SENTIMENT_DISCOUNT,
  decodeXmlEntities,
  mapSymbolToSeekingAlphaTicker,
  scoreBaselineSentiment,
} from '../quant/sentiment.ts';
import { fetchSeekingAlphaFeed } from './seekingAlpha.ts';
import type {
  SentimentEvent,
  SentimentImpactLevel,
  SentimentPolarity,
  SentimentProviderId,
  SentimentProviderInfo,
  SentimentProviderTestResult,
  SymbolId,
  UnifiedSentimentFeedPayload,
} from '../quant/types.ts';

export const ALL_SENTIMENT_PROVIDER_IDS: SentimentProviderId[] = [
  'seeking_alpha_rss',
  'finnhub',
  'alpha_vantage',
  'cryptopanic',
  'newsapi',
  'benzinga',
  'custom_rss',
];

const PROVIDER_CACHE_TTL_MS = 90_000;
const providerFeedCache = new Map<string, { fetchedAt: number; events: SentimentEvent[] }>();

/**
 * Checks whether a hostname or IPv4/IPv6 literal refers to loopback, link-local,
 * cloud metadata, or private RFC1918 space.
 */
function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd')
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true; // Cloud metadata / link-local
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }
  return false;
}

/**
 * Strictly validates server-configured CUSTOM_NEWS_RSS_URL against SSRF targets.
 */
export function validateCustomRssUrl(rawUrl: string): { ok: boolean; url?: string; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'CUSTOM_NEWS_RSS_URL 未配置。' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: '自定义 RSS/新闻源地址必须使用 HTTPS 协议。' };
    }
    if (isPrivateOrBlockedHost(parsed.hostname)) {
      return { ok: false, error: '出于安全策略，禁止接入内网、环回地址或元数据地址。' };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: 'CUSTOM_NEWS_RSS_URL 格式无效。' };
  }
}

/**
 * Sanitizes article links returned to the browser to prevent javascript:/data: injection.
 */
export function sanitizeExternalLink(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (isPrivateOrBlockedHost(parsed.hostname)) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function getSymbolQueryProfile(symbol: SymbolId): {
  finnhubTicker: string;
  finnhubIsCrypto: boolean;
  avTicker: string;
  cryptoCurrency: string | null;
  newsQuery: string;
  benzingaTicker: string | null;
} {
  switch (symbol) {
    case 'BTC/USDT':
      return {
        finnhubTicker: 'BTC',
        finnhubIsCrypto: true,
        avTicker: 'CRYPTO:BTC',
        cryptoCurrency: 'BTC',
        newsQuery: 'Bitcoin OR BTC crypto',
        benzingaTicker: 'IBIT',
      };
    case 'ETH/USDT':
      return {
        finnhubTicker: 'ETH',
        finnhubIsCrypto: true,
        avTicker: 'CRYPTO:ETH',
        cryptoCurrency: 'ETH',
        newsQuery: 'Ethereum OR ETH crypto',
        benzingaTicker: 'ETHA',
      };
    case 'SOL/USDT':
      return {
        finnhubTicker: 'SOL',
        finnhubIsCrypto: true,
        avTicker: 'CRYPTO:SOL',
        cryptoCurrency: 'SOL',
        newsQuery: 'Solana OR SOL crypto',
        benzingaTicker: null,
      };
    case 'NVDA.US':
      return {
        finnhubTicker: 'NVDA',
        finnhubIsCrypto: false,
        avTicker: 'NVDA',
        cryptoCurrency: null,
        newsQuery: 'NVIDIA OR NVDA stock',
        benzingaTicker: 'NVDA',
      };
    case 'AAPL.US':
      return {
        finnhubTicker: 'AAPL',
        finnhubIsCrypto: false,
        avTicker: 'AAPL',
        cryptoCurrency: null,
        newsQuery: 'Apple OR AAPL stock',
        benzingaTicker: 'AAPL',
      };
    case '00700.HK':
      return {
        finnhubTicker: 'TCEHY',
        finnhubIsCrypto: false,
        avTicker: 'TCEHY',
        cryptoCurrency: null,
        newsQuery: 'Tencent OR 00700.HK',
        benzingaTicker: 'TCEHY',
      };
    case '600519.SH':
      return {
        finnhubTicker: 'ASHR',
        finnhubIsCrypto: false,
        avTicker: 'ASHR',
        cryptoCurrency: null,
        newsQuery: 'Kweichow Moutai OR China A-shares',
        benzingaTicker: 'ASHR',
      };
    case 'IF2506.CFFEX':
      return {
        finnhubTicker: 'ASHR',
        finnhubIsCrypto: false,
        avTicker: 'ASHR',
        cryptoCurrency: null,
        newsQuery: 'CSI 300 OR China equities',
        benzingaTicker: 'ASHR',
      };
    default: {
      const upper = symbol.trim().toUpperCase();
      const equityAnchor = resolveTokenizedEquityAnchor(upper);
      if (equityAnchor) {
        return {
          finnhubTicker: equityAnchor.saTicker,
          finnhubIsCrypto: false,
          avTicker: equityAnchor.saTicker,
          cryptoCurrency: null,
          newsQuery: `${equityAnchor.saTicker} OR ${equityAnchor.displayName} stock`,
          benzingaTicker: equityAnchor.saTicker,
        };
      }
      if (upper.endsWith('/USDT:PERP')) {
        const base = upper.replace('/USDT:PERP', '');
        return {
          finnhubTicker: base,
          finnhubIsCrypto: true,
          avTicker: `CRYPTO:${base}`,
          cryptoCurrency: base,
          newsQuery: `${base} crypto`,
          benzingaTicker: null,
        };
      }
      if (upper.endsWith('/USDT')) {
        const base = upper.replace('/USDT', '');
        return {
          finnhubTicker: base,
          finnhubIsCrypto: true,
          avTicker: `CRYPTO:${base}`,
          cryptoCurrency: base,
          newsQuery: `${base} crypto`,
          benzingaTicker: null,
        };
      }
      if (upper.endsWith('.US')) {
        const base = upper.replace('.US', '');
        return {
          finnhubTicker: base,
          finnhubIsCrypto: false,
          avTicker: base,
          cryptoCurrency: null,
          newsQuery: `${base} stock`,
          benzingaTicker: base,
        };
      }
      const mapped = mapSymbolToSeekingAlphaTicker(upper);
      return {
        finnhubTicker: mapped.saTicker,
        finnhubIsCrypto: false,
        avTicker: mapped.saTicker,
        cryptoCurrency: null,
        newsQuery: `${upper} OR ${mapped.saTicker}`,
        benzingaTicker: mapped.saTicker,
      };
    }
  }
}

function hasEnv(env: NodeJS.ProcessEnv, key: string): boolean {
  const val = env[key];
  return typeof val === 'string' && val.trim().length > 0 && !val.startsWith('MY_');
}

/**
 * Evaluates all built-in News & Sentiment API gateway providers against server-side env vars.
 * Never returns raw API keys or secret values.
 */
export function evaluateSentimentProviders(env: NodeJS.ProcessEnv = process.env): SentimentProviderInfo[] {
  const customRssValid = hasEnv(env, 'CUSTOM_NEWS_RSS_URL')
    ? validateCustomRssUrl(env.CUSTOM_NEWS_RSS_URL ?? '').ok
    : false;

  const customHost = (() => {
    if (!customRssValid) return '未配置 HTTPS RSS/Atom 地址';
    try {
      return new URL((env.CUSTOM_NEWS_RSS_URL ?? '').trim()).hostname;
    } catch {
      return '格式无效';
    }
  })();

  return [
    {
      id: 'seeking_alpha_rss',
      name: 'Seeking Alpha 官方研报/快讯',
      shortLabel: 'Seeking Alpha',
      category: 'RESEARCH_RSS',
      protocol: 'RSS 2.0 XML (HTTPS)',
      endpointHost: 'seekingalpha.com',
      requiresKey: false,
      requiredEnvVars: [],
      missingEnvVars: [],
      configured: true,
      supportedAssetClasses: ['US_HK_EQUITY', 'CRYPTO', 'CN_ASHARE_FUTURES'],
      nativeSentimentScore: false,
      description: '直连 Seeking Alpha 官方 Combined XML 源，免密钥即开即用，涵盖深度研报与实时快讯。',
      abstractionNotes: '自动映射美股/加密货币代码（港A股通过 TCEHY/ASHR 映射），解析专栏作者与关联代码并锚定 K 线。',
    },
    {
      id: 'finnhub',
      name: 'Finnhub 机构新闻 API',
      shortLabel: 'Finnhub',
      category: 'MARKET_NEWS_API',
      protocol: 'REST JSON · Header Auth',
      endpointHost: 'finnhub.io',
      requiresKey: true,
      requiredEnvVars: ['FINNHUB_API_KEY'],
      missingEnvVars: hasEnv(env, 'FINNHUB_API_KEY') ? [] : ['FINNHUB_API_KEY'],
      configured: hasEnv(env, 'FINNHUB_API_KEY'),
      supportedAssetClasses: ['US_HK_EQUITY', 'CRYPTO'],
      nativeSentimentScore: false,
      description: '华尔街主流免费/商用实时公司新闻与加密货币快讯接口（支持每分钟 60 次免费调用）。',
      abstractionNotes: '美股自动路由至 /company-news（近7日窗口），加密货币自动切换 /news?category=crypto 并按关键词过滤。',
    },
    {
      id: 'alpha_vantage',
      name: 'Alpha Vantage 量化情绪 API',
      shortLabel: 'Alpha Vantage',
      category: 'MARKET_NEWS_API',
      protocol: 'REST JSON · NLP Sentiment',
      endpointHost: 'www.alphavantage.co',
      requiresKey: true,
      requiredEnvVars: ['ALPHA_VANTAGE_API_KEY'],
      missingEnvVars: hasEnv(env, 'ALPHA_VANTAGE_API_KEY') ? [] : ['ALPHA_VANTAGE_API_KEY'],
      configured: hasEnv(env, 'ALPHA_VANTAGE_API_KEY'),
      supportedAssetClasses: ['US_HK_EQUITY', 'CRYPTO'],
      nativeSentimentScore: true,
      description: '提供原生 NLP 实体级情绪打分（overall_sentiment_score）与相关性权重的财经新闻接口。',
      abstractionNotes: '直接将原生 -1.0~+1.0 情绪分映射为 -100~+100 统一量化分值，支持 CRYPTO:BTC 与美股原生代码。',
    },
    {
      id: 'cryptopanic',
      name: 'CryptoPanic 加密舆情聚合',
      shortLabel: 'CryptoPanic',
      category: 'CRYPTO_SENTIMENT',
      protocol: 'REST JSON · Token Auth',
      endpointHost: 'cryptopanic.com',
      requiresKey: true,
      requiredEnvVars: ['CRYPTOPANIC_API_KEY'],
      missingEnvVars: hasEnv(env, 'CRYPTOPANIC_API_KEY') ? [] : ['CRYPTOPANIC_API_KEY'],
      configured: hasEnv(env, 'CRYPTOPANIC_API_KEY'),
      supportedAssetClasses: ['CRYPTO'],
      nativeSentimentScore: true,
      description: '专为加密货币打造的实时新闻聚合器，附带社区多空投票（Bullish/Bearish Votes）热度。',
      abstractionNotes: '自动剥离 /USDT 后缀按币种拉取，并融合多空投票净值与金融词典打分输出统一情绪极性。',
    },
    {
      id: 'newsapi',
      name: 'NewsAPI 全球财经新闻',
      shortLabel: 'NewsAPI',
      category: 'MARKET_NEWS_API',
      protocol: 'REST JSON · X-Api-Key',
      endpointHost: 'newsapi.org',
      requiresKey: true,
      requiredEnvVars: ['NEWSAPI_KEY'],
      missingEnvVars: hasEnv(env, 'NEWSAPI_KEY') ? [] : ['NEWSAPI_KEY'],
      configured: hasEnv(env, 'NEWSAPI_KEY'),
      supportedAssetClasses: ['US_HK_EQUITY', 'CRYPTO', 'CN_ASHARE_FUTURES'],
      nativeSentimentScore: false,
      description: '聚合路透、彭博、WSJ、CNBC 等 150,000+ 全球主流媒体，适合宏观与跨市场事件追踪。',
      abstractionNotes: '按标的自动生成英文实体检索式（支持美股/加密/腾讯/茅台宏观），统一时间戳与来源元数据。',
    },
    {
      id: 'benzinga',
      name: 'Benzinga Pro 美股快讯 API',
      shortLabel: 'Benzinga',
      category: 'MARKET_NEWS_API',
      protocol: 'REST JSON · Token Auth',
      endpointHost: 'api.benzinga.com',
      requiresKey: true,
      requiredEnvVars: ['BENZINGA_API_KEY'],
      missingEnvVars: hasEnv(env, 'BENZINGA_API_KEY') ? [] : ['BENZINGA_API_KEY'],
      configured: hasEnv(env, 'BENZINGA_API_KEY'),
      supportedAssetClasses: ['US_HK_EQUITY', 'CRYPTO'],
      nativeSentimentScore: false,
      description: '美股机构交易员常用的低延迟盘中异动、评级调整与财报快讯数据接口。',
      abstractionNotes: '自动剥离 .US 后缀拉取标的快讯，提取作者、摘要并清洗 HTML 标签后无缝锚定 K 线。',
    },
    {
      id: 'custom_rss',
      name: '自定义财经 RSS / RSSHub 私有源',
      shortLabel: '自定义源',
      category: 'CUSTOM_FEED',
      protocol: 'RSS 2.0 / Atom XML (HTTPS)',
      endpointHost: customHost,
      requiresKey: true,
      requiredEnvVars: ['CUSTOM_NEWS_RSS_URL'],
      missingEnvVars: customRssValid ? [] : ['CUSTOM_NEWS_RSS_URL'],
      configured: customRssValid,
      supportedAssetClasses: ['US_HK_EQUITY', 'CRYPTO', 'CN_ASHARE_FUTURES'],
      nativeSentimentScore: false,
      description: '接入你自建的 RSSHub（金十数据/财联社/华尔街见闻/推特博主）或付费订阅私有 RSS 链接。',
      abstractionNotes: '强制校验公网 HTTPS 协议并拦截内网/元数据地址，同时兼容 RSS 2.0 与 Atom 格式解析。',
    },
  ];
}

// ============================================================================
// Pure Response Normalizers (Decoupled for fast deterministic unit tests)
// ============================================================================

export function normalizeFinnhubArticles(
  raw: unknown,
  symbol: SymbolId,
  tickerLabel: string,
  filterKeyword?: string
): SentimentEvent[] {
  if (!Array.isArray(raw)) return [];
  const kw = filterKeyword?.toLowerCase();
  const out: SentimentEvent[] = [];

  for (let i = 0; i < raw.length && out.length < 16; i++) {
    const item = raw[i] as Record<string, unknown>;
    const headline = typeof item?.headline === 'string' ? item.headline.trim() : '';
    if (!headline) continue;
    const summary = typeof item?.summary === 'string' ? item.summary.trim() : '';
    if (kw && !headline.toLowerCase().includes(kw) && !summary.toLowerCase().includes(kw)) {
      continue;
    }
    const ts = Number(item?.datetime);
    const publishedAt = Number.isFinite(ts) && ts > 1_000_000_000 ? Math.floor(ts) : Math.floor(Date.now() / 1000);
    const baseline = scoreBaselineSentiment(`${headline} ${summary}`);
    out.push({
      id: `fh_${String(item?.id ?? i)}_${publishedAt}`,
      symbol,
      saTicker: tickerLabel,
      providerId: 'finnhub',
      providerName: 'Finnhub',
      source: 'FINNHUB_API',
      eventType: 'NEWS',
      title: headline,
      summary: summary ? summary.slice(0, 500) : undefined,
      author: typeof item?.source === 'string' && item.source.trim() ? item.source.trim() : 'Finnhub',
      link: sanitizeExternalLink(item?.url),
      publishedAt,
      relatedTickers:
        typeof item?.related === 'string' && item.related.trim()
          ? item.related.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, 6)
          : [tickerLabel],
      baselinePolarity: baseline.polarity,
      baselineScore: baseline.score,
      baselineImpact: baseline.impact,
      isOpinion: baseline.isOpinion || undefined,
    });
  }
  return out;
}

function parseAlphaVantageTime(raw: unknown): number {
  if (typeof raw !== 'string') return Math.floor(Date.now() / 1000);
  // Format: YYYYMMDDTHHMMSS
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(raw.trim());
  if (!m) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : Math.floor(Date.now() / 1000);
  }
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
}

export function normalizeAlphaVantageFeed(
  raw: unknown,
  symbol: SymbolId,
  tickerLabel: string
): SentimentEvent[] {
  const feed = (raw as { feed?: unknown[] })?.feed;
  if (!Array.isArray(feed)) return [];
  const out: SentimentEvent[] = [];

  for (let i = 0; i < feed.length && out.length < 16; i++) {
    const item = feed[i] as Record<string, unknown>;
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    if (!title) continue;
    const summary = typeof item?.summary === 'string' ? item.summary.trim() : '';
    const publishedAt = parseAlphaVantageTime(item?.time_published);
    const nativeRaw = Number(item?.overall_sentiment_score);
    const hasNative = Number.isFinite(nativeRaw);
    const fallback = scoreBaselineSentiment(`${title} ${summary}`);

    const rawScore = hasNative
      ? Math.max(-100, Math.min(100, Math.round(nativeRaw * 100)))
      : fallback.score;
    const score =
      hasNative && fallback.isOpinion
        ? Math.round(rawScore * OPINION_SENTIMENT_DISCOUNT)
        : rawScore;
    const polarity: SentimentPolarity = hasNative
      ? score >= 15
        ? 'BULLISH'
        : score <= -15
          ? 'BEARISH'
          : 'NEUTRAL'
      : fallback.polarity;
    const impact: SentimentImpactLevel = fallback.isOpinion
      ? 'LOW'
      : Math.abs(score) >= 35
        ? 'HIGH'
        : Math.abs(score) >= 15
          ? 'MEDIUM'
          : 'LOW';

    const tickers = Array.isArray(item?.ticker_sentiment)
      ? (item.ticker_sentiment as Array<{ ticker?: string }>)
          .map((t) => String(t?.ticker ?? '').toUpperCase())
          .filter(Boolean)
          .slice(0, 6)
      : [tickerLabel];

    out.push({
      id: `av_${publishedAt}_${i}`,
      symbol,
      saTicker: tickerLabel,
      providerId: 'alpha_vantage',
      providerName: 'Alpha Vantage',
      source: 'ALPHA_VANTAGE_API',
      eventType: 'ANALYSIS',
      title,
      summary: summary ? summary.slice(0, 500) : undefined,
      author: typeof item?.source === 'string' && item.source.trim() ? item.source.trim() : 'Alpha Vantage',
      link: sanitizeExternalLink(item?.url),
      publishedAt,
      relatedTickers: tickers,
      baselinePolarity: polarity,
      baselineScore: score,
      baselineImpact: impact,
      isOpinion: fallback.isOpinion || undefined,
    });
  }
  return out;
}

export function normalizeCryptoPanicPosts(
  raw: unknown,
  symbol: SymbolId,
  tickerLabel: string
): SentimentEvent[] {
  const results = (raw as { results?: unknown[] })?.results;
  if (!Array.isArray(results)) return [];
  const out: SentimentEvent[] = [];

  for (let i = 0; i < results.length && out.length < 16; i++) {
    const item = results[i] as Record<string, unknown>;
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    if (!title) continue;
    const ms = Date.parse(String(item?.published_at ?? ''));
    const publishedAt = Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
    const votes = (item?.votes ?? {}) as { positive?: number; negative?: number; important?: number };
    const pos = Number(votes.positive ?? 0);
    const neg = Number(votes.negative ?? 0);
    const imp = Number(votes.important ?? 0);
    const baseline = scoreBaselineSentiment(title);
    const voteTotal = pos + neg;
    const rawScore =
      voteTotal >= 2
        ? Math.max(-100, Math.min(100, Math.round(((pos - neg) / voteTotal) * 85)))
        : baseline.score;
    const score =
      voteTotal >= 2 && baseline.isOpinion
        ? Math.round(rawScore * OPINION_SENTIMENT_DISCOUNT)
        : rawScore;
    const polarity: SentimentPolarity =
      score >= 18 ? 'BULLISH' : score <= -18 ? 'BEARISH' : 'NEUTRAL';
    const impact: SentimentImpactLevel = baseline.isOpinion
      ? 'LOW'
      : imp >= 3 || Math.abs(score) >= 55
        ? 'HIGH'
        : voteTotal >= 2
          ? 'MEDIUM'
          : baseline.impact;

    const srcObj = (item?.source ?? {}) as { title?: string };
    out.push({
      id: `cp_${String(item?.id ?? i)}_${publishedAt}`,
      symbol,
      saTicker: tickerLabel,
      providerId: 'cryptopanic',
      providerName: 'CryptoPanic',
      source: 'CRYPTOPANIC_API',
      eventType: 'NEWS',
      title,
      author: typeof srcObj.title === 'string' && srcObj.title.trim() ? srcObj.title.trim() : 'CryptoPanic',
      link: sanitizeExternalLink(item?.url),
      publishedAt,
      relatedTickers: [tickerLabel],
      baselinePolarity: polarity,
      baselineScore: score,
      baselineImpact: impact,
      isOpinion: baseline.isOpinion || undefined,
    });
  }
  return out;
}

export function normalizeNewsApiArticles(
  raw: unknown,
  symbol: SymbolId,
  tickerLabel: string
): SentimentEvent[] {
  const articles = (raw as { articles?: unknown[] })?.articles;
  if (!Array.isArray(articles)) return [];
  const out: SentimentEvent[] = [];

  for (let i = 0; i < articles.length && out.length < 16; i++) {
    const item = articles[i] as Record<string, unknown>;
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    if (!title || title === '[Removed]') continue;
    const summary = typeof item?.description === 'string' ? item.description.trim() : '';
    const ms = Date.parse(String(item?.publishedAt ?? ''));
    const publishedAt = Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
    const baseline = scoreBaselineSentiment(`${title} ${summary}`);
    const srcObj = (item?.source ?? {}) as { name?: string };
    out.push({
      id: `na_${publishedAt}_${i}`,
      symbol,
      saTicker: tickerLabel,
      providerId: 'newsapi',
      providerName: 'NewsAPI',
      source: 'NEWSAPI',
      eventType: 'NEWS',
      title,
      summary: summary ? summary.slice(0, 500) : undefined,
      author: typeof srcObj.name === 'string' && srcObj.name.trim() ? srcObj.name.trim() : 'NewsAPI',
      link: sanitizeExternalLink(item?.url),
      publishedAt,
      relatedTickers: [tickerLabel],
      baselinePolarity: baseline.polarity,
      baselineScore: baseline.score,
      baselineImpact: baseline.impact,
      isOpinion: baseline.isOpinion || undefined,
    });
  }
  return out;
}

export function normalizeBenzingaArticles(
  raw: unknown,
  symbol: SymbolId,
  tickerLabel: string
): SentimentEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: SentimentEvent[] = [];

  for (let i = 0; i < raw.length && out.length < 16; i++) {
    const item = raw[i] as Record<string, unknown>;
    const title = typeof item?.title === 'string' ? decodeXmlEntities(item.title) : '';
    if (!title) continue;
    const summary = typeof item?.teaser === 'string' ? decodeXmlEntities(item.teaser) : '';
    const ms = Date.parse(String(item?.created ?? item?.updated ?? ''));
    const publishedAt = Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
    const baseline = scoreBaselineSentiment(`${title} ${summary}`);
    out.push({
      id: `bz_${String(item?.id ?? i)}_${publishedAt}`,
      symbol,
      saTicker: tickerLabel,
      providerId: 'benzinga',
      providerName: 'Benzinga',
      source: 'BENZINGA_API',
      eventType: 'NEWS',
      title,
      summary: summary ? summary.slice(0, 500) : undefined,
      author: typeof item?.author === 'string' && item.author.trim() ? item.author.trim() : 'Benzinga',
      link: sanitizeExternalLink(item?.url),
      publishedAt,
      relatedTickers: [tickerLabel],
      baselinePolarity: baseline.polarity,
      baselineScore: baseline.score,
      baselineImpact: baseline.impact,
      isOpinion: baseline.isOpinion || undefined,
    });
  }
  return out;
}

export function parseGenericRssXml(
  xml: string,
  symbol: SymbolId,
  tickerLabel: string,
  providerLabel = '自定义 RSS',
  maxItems = 16
): SentimentEvent[] {
  const out: SentimentEvent[] = [];
  // Support both RSS 2.0 <item> and Atom <entry>
  const blocks = [...xml.matchAll(/<(?:item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/(?:item|entry)>/gi)];
  for (let i = 0; i < blocks.length && out.length < maxItems; i++) {
    const block = blocks[i][1];
    const extract = (tag: string): string => {
      const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block);
      return m ? decodeXmlEntities(m[1]) : '';
    };
    const title = extract('title');
    if (!title) continue;
    const summary = extract('description') || extract('summary');
    const atomLinkMatch = /<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(block);
    const rawLink = extract('link') || (atomLinkMatch ? atomLinkMatch[1] : '');
    const dateStr = extract('pubDate') || extract('published') || extract('updated');
    const ms = Date.parse(dateStr);
    const publishedAt = Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
    const author = extract('author') || extract('dc:creator') || providerLabel;
    const baseline = scoreBaselineSentiment(`${title} ${summary}`);

    out.push({
      id: `rss_${publishedAt}_${i}`,
      symbol,
      saTicker: tickerLabel,
      providerId: 'custom_rss',
      providerName: providerLabel,
      source: 'CUSTOM_RSS',
      eventType: 'NEWS',
      title,
      summary: summary ? summary.slice(0, 400) : undefined,
      author: author.slice(0, 60),
      link: sanitizeExternalLink(rawLink),
      publishedAt,
      relatedTickers: [tickerLabel],
      baselinePolarity: baseline.polarity,
      baselineScore: baseline.score,
      baselineImpact: baseline.impact,
      isOpinion: baseline.isOpinion || undefined,
    });
  }
  return out;
}

export function deduplicateSentimentEvents(events: SentimentEvent[]): SentimentEvent[] {
  const seen = new Set<string>();
  const unique: SentimentEvent[] = [];
  const sorted = [...events].sort((a, b) => b.publishedAt - a.publishedAt);
  for (const ev of sorted) {
    const normTitle = ev.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '').slice(0, 48);
    const bucket = Math.floor(ev.publishedAt / 3600);
    const key = `${normTitle}_${bucket}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(ev);
  }
  return unique;
}

// ============================================================================
// Live Provider Adapters (Strict Host Allowlists + Server-Side Env Keys)
// ============================================================================

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSingleProviderEvents(
  providerId: SentimentProviderId,
  symbol: SymbolId,
  forceRefresh: boolean,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch
): Promise<{ ok: boolean; events: SentimentEvent[]; error?: string }> {
  const saMap = mapSymbolToSeekingAlphaTicker(symbol);
  const profile = getSymbolQueryProfile(symbol);
  const cacheKey = `${providerId}:${symbol}`;
  const cached = providerFeedCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < PROVIDER_CACHE_TTL_MS) {
    return { ok: true, events: cached.events };
  }

  try {
    if (providerId === 'seeking_alpha_rss') {
      const res = await fetchSeekingAlphaFeed(symbol, forceRefresh, fetchImpl);
      const tagged = res.events.map((e) => ({
        ...e,
        providerId: 'seeking_alpha_rss' as const,
        providerName: 'Seeking Alpha',
      }));
      if (res.sourceMode === 'live-seeking-alpha') {
        providerFeedCache.set(cacheKey, { fetchedAt: Date.now(), events: tagged });
        return { ok: true, events: tagged };
      }
      return { ok: false, events: [], error: res.message ?? 'Seeking Alpha 实时源暂时不可达。' };
    }

    if (providerId === 'finnhub') {
      const key = env.FINNHUB_API_KEY?.trim();
      if (!key) return { ok: false, events: [], error: '未配置 FINNHUB_API_KEY' };
      let url: string;
      if (profile.finnhubIsCrypto) {
        url = 'https://finnhub.io/api/v1/news?category=crypto';
      } else {
        const toDate = new Date();
        const fromDate = new Date(Date.now() - 10 * 86400 * 1000);
        const fmt = (d: Date) => d.toISOString().slice(0, 10);
        url = `https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(profile.finnhubTicker)}&from=${fmt(fromDate)}&to=${fmt(toDate)}`;
      }
      const res = await fetchWithTimeout(url, { headers: { 'X-Finnhub-Token': key } }, fetchImpl);
      if (!res.ok) return { ok: false, events: [], error: `Finnhub HTTP ${res.status}` };
      const json = await res.json();
      const events = normalizeFinnhubArticles(
        json,
        symbol,
        profile.finnhubTicker,
        profile.finnhubIsCrypto ? profile.finnhubTicker : undefined
      );
      providerFeedCache.set(cacheKey, { fetchedAt: Date.now(), events });
      return { ok: true, events };
    }

    if (providerId === 'alpha_vantage') {
      const key = env.ALPHA_VANTAGE_API_KEY?.trim();
      if (!key) return { ok: false, events: [], error: '未配置 ALPHA_VANTAGE_API_KEY' };
      const url = `https://www.alphavantage.co/query?function=NEWS_SENTIMENT&tickers=${encodeURIComponent(profile.avTicker)}&limit=16&apikey=${encodeURIComponent(key)}`;
      const res = await fetchWithTimeout(url, {}, fetchImpl);
      if (!res.ok) return { ok: false, events: [], error: `Alpha Vantage HTTP ${res.status}` };
      const json = (await res.json()) as { Information?: string; Note?: string; feed?: unknown[] };
      if (!Array.isArray(json?.feed) && (json?.Information || json?.Note)) {
        return { ok: false, events: [], error: 'Alpha Vantage 达到免费频次上限或密钥无效。' };
      }
      const events = normalizeAlphaVantageFeed(json, symbol, saMap.saTicker);
      providerFeedCache.set(cacheKey, { fetchedAt: Date.now(), events });
      return { ok: true, events };
    }

    if (providerId === 'cryptopanic') {
      const key = env.CRYPTOPANIC_API_KEY?.trim();
      if (!key) return { ok: false, events: [], error: '未配置 CRYPTOPANIC_API_KEY' };
      if (!profile.cryptoCurrency) {
        return { ok: true, events: [] }; // Non-crypto asset: gracefully return empty
      }
      const url = `https://cryptopanic.com/api/v1/posts/?auth_token=${encodeURIComponent(key)}&currencies=${encodeURIComponent(profile.cryptoCurrency)}&kind=news&public=true`;
      const res = await fetchWithTimeout(url, {}, fetchImpl);
      if (!res.ok) return { ok: false, events: [], error: `CryptoPanic HTTP ${res.status}` };
      const json = await res.json();
      const events = normalizeCryptoPanicPosts(json, symbol, profile.cryptoCurrency);
      providerFeedCache.set(cacheKey, { fetchedAt: Date.now(), events });
      return { ok: true, events };
    }

    if (providerId === 'newsapi') {
      const key = env.NEWSAPI_KEY?.trim();
      if (!key) return { ok: false, events: [], error: '未配置 NEWSAPI_KEY' };
      const url = `https://newsapi.org/v2/everything?q=${encodeURIComponent(profile.newsQuery)}&language=en&sortBy=publishedAt&pageSize=12`;
      const res = await fetchWithTimeout(url, { headers: { 'X-Api-Key': key } }, fetchImpl);
      if (!res.ok) return { ok: false, events: [], error: `NewsAPI HTTP ${res.status}` };
      const json = await res.json();
      const events = normalizeNewsApiArticles(json, symbol, saMap.saTicker);
      providerFeedCache.set(cacheKey, { fetchedAt: Date.now(), events });
      return { ok: true, events };
    }

    if (providerId === 'benzinga') {
      const key = env.BENZINGA_API_KEY?.trim();
      if (!key) return { ok: false, events: [], error: '未配置 BENZINGA_API_KEY' };
      if (!profile.benzingaTicker) return { ok: true, events: [] };
      const url = `https://api.benzinga.com/api/v2/news?tickers=${encodeURIComponent(profile.benzingaTicker)}&pageSize=12&token=${encodeURIComponent(key)}`;
      const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, fetchImpl);
      if (!res.ok) return { ok: false, events: [], error: `Benzinga HTTP ${res.status}` };
      const json = await res.json();
      const events = normalizeBenzingaArticles(json, symbol, profile.benzingaTicker);
      providerFeedCache.set(cacheKey, { fetchedAt: Date.now(), events });
      return { ok: true, events };
    }

    if (providerId === 'custom_rss') {
      const check = validateCustomRssUrl(env.CUSTOM_NEWS_RSS_URL ?? '');
      if (!check.ok || !check.url) {
        return { ok: false, events: [], error: check.error ?? '未配置 CUSTOM_NEWS_RSS_URL' };
      }
      const res = await fetchWithTimeout(
        check.url,
        { headers: { Accept: 'application/xml, application/rss+xml, application/atom+xml, text/xml' } },
        fetchImpl
      );
      if (!res.ok) return { ok: false, events: [], error: `自定义源 HTTP ${res.status}` };
      const xml = await res.text();
      const hostLabel = new URL(check.url).hostname;
      const events = parseGenericRssXml(xml, symbol, saMap.saTicker, hostLabel);
      providerFeedCache.set(cacheKey, { fetchedAt: Date.now(), events });
      return { ok: true, events };
    }

    return { ok: false, events: [], error: '未知舆情源标识。' };
  } catch (err) {
    const reason = err instanceof Error && err.name === 'AbortError' ? '请求超时' : '网络不可达';
    return { ok: false, events: [], error: `${providerId} 拉取失败（${reason}）` };
  }
}

/**
 * Tests connectivity and API credentials for a single News/Sentiment provider from the Gateway Console.
 */
export async function testSentimentProvider(
  providerId: SentimentProviderId,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<SentimentProviderTestResult> {
  const catalog = evaluateSentimentProviders(env);
  const info = catalog.find((p) => p.id === providerId);
  if (!info) {
    return {
      providerId,
      ok: false,
      latencyMs: 0,
      sampleCount: 0,
      sampleHeadlines: [],
      message: '不支持的舆情与新闻 API 标识。',
    };
  }

  if (!info.configured) {
    return {
      providerId,
      ok: false,
      latencyMs: 0,
      sampleCount: 0,
      sampleHeadlines: [],
      missingEnvVars: info.missingEnvVars,
      message: `服务端尚未检测到 ${info.name} 的配置。请在左侧 Settings > Secrets 中添加以下环境变量后重试。`,
    };
  }

  const testSymbol: SymbolId = providerId === 'cryptopanic' ? 'BTC/USDT' : 'NVDA.US';
  const start = Date.now();
  const res = await fetchSingleProviderEvents(providerId, testSymbol, true, env, fetchImpl);
  const latencyMs = Math.max(1, Date.now() - start);

  if (!res.ok) {
    return {
      providerId,
      ok: false,
      latencyMs,
      sampleCount: 0,
      sampleHeadlines: [],
      message: `${info.name} 连通测试未通过：${res.error ?? '上游接口返回异常'}`,
    };
  }

  return {
    providerId,
    ok: true,
    latencyMs,
    sampleCount: res.events.length,
    sampleHeadlines: res.events.slice(0, 3).map((e) => e.title),
    message: `${info.name} 连通正常（耗时 ${latencyMs}ms），成功拉取并标准化 ${res.events.length} 条 ${testSymbol} 实时舆情/新闻。`,
  };
}

/**
 * Aggregates live events across all enabled & configured sentiment providers into one unified stream.
 */
export async function fetchUnifiedSentimentFeed(params: {
  symbol: SymbolId;
  enabledProviders?: SentimentProviderId[];
  forceRefresh?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<UnifiedSentimentFeedPayload> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const saMap = mapSymbolToSeekingAlphaTicker(params.symbol);
  const catalog = evaluateSentimentProviders(env);

  const requested =
    params.enabledProviders && params.enabledProviders.length > 0
      ? params.enabledProviders
      : (['seeking_alpha_rss'] as SentimentProviderId[]);

  const eligible = catalog.filter((p) => requested.includes(p.id) && p.configured);
  if (eligible.length === 0) {
    return {
      symbol: params.symbol,
      saTicker: saMap.saTicker,
      saLabel: saMap.label,
      isProxy: saMap.isProxy,
      sourceMode: 'unavailable',
      activeProviders: [],
      fetchedAt: Date.now(),
      events: [],
      message: '当前未启用任何已配置就绪的舆情与新闻 API，请前往「接入网关 → 舆情与新闻 API」启用或配置密钥。',
    };
  }

  const settled = await Promise.all(
    eligible.map(async (provider) => {
      const result = await fetchSingleProviderEvents(
        provider.id,
        params.symbol,
        Boolean(params.forceRefresh),
        env,
        fetchImpl
      );
      return { provider, result };
    })
  );

  const allEvents: SentimentEvent[] = [];
  const activeProviders: UnifiedSentimentFeedPayload['activeProviders'] = [];
  let liveCount = 0;

  for (const { provider, result } of settled) {
    if (result.ok) {
      liveCount += 1;
      allEvents.push(...result.events);
    }
    activeProviders.push({
      id: provider.id,
      name: provider.name,
      shortLabel: provider.shortLabel,
      count: result.events.length,
      ok: result.ok,
      error: result.error,
    });
  }

  const deduped = deduplicateSentimentEvents(allEvents).slice(0, 36);
  const sourceMode: UnifiedSentimentFeedPayload['sourceMode'] =
    liveCount === 0
      ? 'unavailable'
      : eligible.length > 1
        ? 'live-multi-source'
        : 'live-seeking-alpha';

  return {
    symbol: params.symbol,
    saTicker: saMap.saTicker,
    saLabel: saMap.label,
    isProxy: saMap.isProxy,
    sourceMode,
    activeProviders,
    fetchedAt: Date.now(),
    events: deduped,
    message:
      liveCount === 0
        ? activeProviders.map((p) => p.error).filter(Boolean).join('；') || '舆情源暂时不可达。'
        : undefined,
  };
}
