import { GoogleGenAI } from '@google/genai';

export type CatalystSearchFocus =
  | 'ALL'
  | 'EARNINGS_AND_GUIDANCE'
  | 'LOCKUP_AND_SUPPLY'
  | 'ANALYST_RATINGS'
  | 'MACRO_FOMC_CPI'
  | 'SECTOR_DIVERGENCE';

export interface LiveWebSearchInput {
  query: string;
  symbol?: string;
  focus?: CatalystSearchFocus;
  maxResults?: number;
  env?: NodeJS.ProcessEnv;
}

export interface LiveWebSearchHit {
  title: string;
  url: string;
  snippet: string;
  source?: string;
  publishedAt?: string;
}

export interface LiveWebSearchResult {
  ok: boolean;
  provider:
    | 'tavily'
    | 'brave'
    | 'exa'
    | 'perplexity'
    | 'gemini-google-search'
    | 'google-news-rss'
    | 'unavailable';
  queryUsed: string;
  synthesizedSummary: string;
  hits: LiveWebSearchHit[];
  fetchedAt: number;
  warning?: string;
}

const SYMBOL_SEARCH_ALIASES: Record<string, string> = {
  ANT: 'Anthropic ANT stock IPO lock-up analyst rating',
  AVGO: 'Broadcom AVGO AI chip guidance earnings stock',
  MU: 'Micron MU HBM earnings guidance stock',
  MUU: 'Micron MU 2x leveraged ETF MUU earnings',
  NVDA: 'NVIDIA NVDA AI GPU stock',
  GOOGL: 'Alphabet Google GOOGL stock',
  GOOGLB: 'Alphabet Google GOOGL stock',
  AAPL: 'Apple AAPL stock',
  MSFT: 'Microsoft MSFT stock',
  AMZN: 'Amazon AMZN stock',
  META: 'Meta Platforms META stock',
  TSLA: 'Tesla TSLA stock',
  AMD: 'AMD AI GPU stock',
  TSM: 'TSMC TSM semiconductor stock',
  PLTR: 'Palantir PLTR stock',
  ORCL: 'Oracle ORCL cloud AI stock',
  NFLX: 'Netflix NFLX stock',
  INTC: 'Intel INTC stock',
  QQQ: 'Nasdaq 100 QQQ tech sector',
  SPY: 'S&P 500 SPY macro',
  BTC: 'Bitcoin BTC ETF CME macro Fed',
  ETH: 'Ethereum ETH ETF crypto',
  SOL: 'Solana SOL crypto',
};

function sanitizeExternalUrl(rawUrl: unknown): string {
  const str = String(rawUrl ?? '').trim();
  if (!str) return '';
  try {
    const parsed = new URL(str);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

function stripXmlTags(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBaseTicker(symbol?: string): string {
  if (!symbol) return '';
  return symbol
    .trim()
    .toUpperCase()
    .replace(/:PERP$/i, '')
    .replace(/\/(USDT|USD|USDC)$/i, '')
    .replace(/\.(US|HK|SH|SZ|CFFEX)$/i, '')
    .replace(/(USDT|USD)$/i, '');
}

export function buildEnrichedCatalystQuery(input: {
  query: string;
  symbol?: string;
  focus?: CatalystSearchFocus;
}): string {
  const baseTicker = normalizeBaseTicker(input.symbol);
  const alias = baseTicker ? SYMBOL_SEARCH_ALIASES[baseTicker] || baseTicker : '';
  const focusHint =
    input.focus === 'EARNINGS_AND_GUIDANCE'
      ? 'earnings date guidance revenue Wall Street consensus'
      : input.focus === 'LOCKUP_AND_SUPPLY'
        ? 'IPO lock-up expiration share unlock dilution insider selling'
        : input.focus === 'ANALYST_RATINGS'
          ? 'Wall Street analyst upgrade downgrade price target initiation'
          : input.focus === 'MACRO_FOMC_CPI'
            ? 'CPI PPI FOMC Fed rate decision Treasury yields macro'
            : input.focus === 'SECTOR_DIVERGENCE'
              ? 'QQQ NVDA semiconductor sector performance divergence'
              : '';

  const rawQuery = input.query.trim();
  const parts = [rawQuery];
  if (alias && !rawQuery.toUpperCase().includes(baseTicker)) {
    parts.unshift(alias);
  }
  if (focusHint) {
    parts.push(focusHint);
  }
  return parts.filter(Boolean).join(' ').slice(0, 320);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 9000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function searchLiveMacroAndCatalysts(
  input: LiveWebSearchInput
): Promise<LiveWebSearchResult> {
  const env = input.env ?? process.env;
  const maxResults = Math.max(2, Math.min(8, input.maxResults ?? 5));
  const queryUsed = buildEnrichedCatalystQuery({
    query: input.query,
    symbol: input.symbol,
    focus: input.focus,
  });
  const nowSec = Math.floor(Date.now() / 1000);

  // 1) Tavily Search API
  const tavilyKey = String(env.TAVILY_API_KEY || '').trim();
  if (tavilyKey) {
    try {
      const resp = await fetchWithTimeout('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: tavilyKey,
          query: queryUsed,
          search_depth: 'advanced',
          include_answer: true,
          max_results: maxResults,
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          answer?: string;
          results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
        };
        const hits: LiveWebSearchHit[] = (json.results ?? [])
          .map((r) => ({
            title: String(r.title || '').trim(),
            url: sanitizeExternalUrl(r.url),
            snippet: String(r.content || '').trim().slice(0, 360),
            publishedAt: r.published_date,
          }))
          .filter((h) => h.title && h.url);
        return {
          ok: true,
          provider: 'tavily',
          queryUsed,
          synthesizedSummary:
            String(json.answer || '').trim() ||
            hits.map((h) => `• ${h.title}: ${h.snippet}`).join('\n'),
          hits,
          fetchedAt: nowSec,
        };
      }
    } catch {
      // Fall through to next configured provider
    }
  }

  // 2) Brave Search API
  const braveKey = String(env.BRAVE_SEARCH_API_KEY || '').trim();
  if (braveKey) {
    try {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(queryUsed)}&count=${maxResults}`;
      const resp = await fetchWithTimeout(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': braveKey,
        },
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          web?: { results?: Array<{ title?: string; url?: string; description?: string; age?: string }> };
        };
        const hits: LiveWebSearchHit[] = (json.web?.results ?? [])
          .slice(0, maxResults)
          .map((r) => ({
            title: stripXmlTags(String(r.title || '')),
            url: sanitizeExternalUrl(r.url),
            snippet: stripXmlTags(String(r.description || '')).slice(0, 360),
            publishedAt: r.age,
          }))
          .filter((h) => h.title && h.url);
        if (hits.length > 0) {
          return {
            ok: true,
            provider: 'brave',
            queryUsed,
            synthesizedSummary: hits.map((h) => `• ${h.title}: ${h.snippet}`).join('\n'),
            hits,
            fetchedAt: nowSec,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  // 3) Exa Search API
  const exaKey = String(env.EXA_API_KEY || '').trim();
  if (exaKey) {
    try {
      const resp = await fetchWithTimeout('https://api.exa.ai/search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': exaKey,
        },
        body: JSON.stringify({
          query: queryUsed,
          numResults: maxResults,
          contents: { text: { maxCharacters: 400 } },
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          results?: Array<{ title?: string; url?: string; text?: string; publishedDate?: string }>;
        };
        const hits: LiveWebSearchHit[] = (json.results ?? [])
          .map((r) => ({
            title: String(r.title || '').trim(),
            url: sanitizeExternalUrl(r.url),
            snippet: String(r.text || '').trim().slice(0, 360),
            publishedAt: r.publishedDate,
          }))
          .filter((h) => h.title && h.url);
        if (hits.length > 0) {
          return {
            ok: true,
            provider: 'exa',
            queryUsed,
            synthesizedSummary: hits.map((h) => `• ${h.title}: ${h.snippet}`).join('\n'),
            hits,
            fetchedAt: nowSec,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  // 4) Perplexity Sonar Search API
  const perplexityKey = String(env.PERPLEXITY_API_KEY || '').trim();
  if (perplexityKey) {
    try {
      const resp = await fetchWithTimeout('https://api.perplexity.ai/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${perplexityKey}`,
        },
        body: JSON.stringify({
          model: 'sonar',
          messages: [
            {
              role: 'system',
              content:
                'You are a real-time financial catalyst researcher. Return concise factual dates, numbers, earnings, lock-up expirations, analyst price targets, and macro risks in Simplified Chinese.',
            },
            { role: 'user', content: queryUsed },
          ],
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          citations?: string[];
        };
        const content = String(json.choices?.[0]?.message?.content || '').trim();
        const hits: LiveWebSearchHit[] = (json.citations ?? [])
          .slice(0, maxResults)
          .map((u, idx) => ({
            title: `实时信源 #${idx + 1}`,
            url: sanitizeExternalUrl(u),
            snippet: '',
          }))
          .filter((h) => Boolean(h.url));
        if (content) {
          return {
            ok: true,
            provider: 'perplexity',
            queryUsed,
            synthesizedSummary: content,
            hits,
            fetchedAt: nowSec,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  // 5) Gemini Google Search Grounding (Server-Side via @google/genai + gemini-4-hydrogen)
  const geminiKey =
    String(env.GEMINI_API_KEY || '').trim() ||
    String(env.GOOGLE_GENERATIVE_AI_API_KEY || '').trim();
  if (geminiKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
      const prompt = [
        `请实时联网检索以下金融标的/宏观事件催化剂，并用简洁客观的简体中文列出关键事实（重点核查：财报发布日与指引、限售股大额解禁日与规模、华尔街投行最新评级与目标价、指数纳入/剔除、CPI/PPI/FOMC宏观日程、以及与 QQQ/NVDA 板块背离情况）：`,
        `检索主题：${queryUsed}`,
        `要求：只陈述检索到的客观日期、金额、机构观点与市场反应，控制在 250 字以内。`,
      ].join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

      const summaryText = String(response.text ?? '').trim();
      const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const hits: LiveWebSearchHit[] = [];
      for (const chunk of rawChunks) {
        const web = (chunk as { web?: { uri?: string; title?: string } }).web;
        const safeUrl = sanitizeExternalUrl(web?.uri);
        if (!safeUrl) continue;
        if (hits.some((h) => h.url === safeUrl)) continue;
        hits.push({
          title: String(web?.title || safeUrl).trim(),
          url: safeUrl,
          snippet: '',
          source: 'Google Search Grounding',
        });
        if (hits.length >= maxResults) break;
      }

      if (summaryText || hits.length > 0) {
        return {
          ok: true,
          provider: 'gemini-google-search',
          queryUsed,
          synthesizedSummary:
            summaryText || hits.map((h) => `• ${h.title}`).join('\n'),
          hits,
          fetchedAt: nowSec,
        };
      }
    } catch {
      // Fall through to live RSS search fallback
    }
  }

  // 6) Zero-Key Live Financial News RSS Fallback (Google News RSS)
  try {
    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(queryUsed)}&hl=en-US&gl=US&ceid=US:en`;
    const resp = await fetchWithTimeout(rssUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; QuantDeskBot/1.0)',
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
    });
    if (resp.ok) {
      const xml = await resp.text();
      const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
      const hits: LiveWebSearchHit[] = [];
      let match: RegExpExecArray | null;
      while ((match = itemRegex.exec(xml)) !== null && hits.length < maxResults) {
        const block = match[1];
        const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
        const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/i);
        const pubMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
        const srcMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i);
        const descMatch = block.match(/<description>([\s\S]*?)<\/description>/i);

        const title = titleMatch ? stripXmlTags(titleMatch[1]) : '';
        const url = linkMatch ? sanitizeExternalUrl(stripXmlTags(linkMatch[1])) : '';
        if (!title || !url) continue;
        hits.push({
          title,
          url,
          snippet: descMatch ? stripXmlTags(descMatch[1]).slice(0, 260) : '',
          source: srcMatch ? stripXmlTags(srcMatch[1]) : 'Google News',
          publishedAt: pubMatch ? stripXmlTags(pubMatch[1]) : undefined,
        });
      }

      if (hits.length > 0) {
        return {
          ok: true,
          provider: 'google-news-rss',
          queryUsed,
          synthesizedSummary: hits
            .map((h) => `• [${h.source || 'News'}] ${h.title}${h.publishedAt ? ` (${h.publishedAt})` : ''}`)
            .join('\n'),
          hits,
          fetchedAt: nowSec,
        };
      }
    }
  } catch {
    // Final unavailable fallback
  }

  return {
    ok: false,
    provider: 'unavailable',
    queryUsed,
    synthesizedSummary:
      '当前实时外部联网检索暂不可达，请结合本地 SA 舆情流、衍生品资金费率与多周期量化传感器综合评估。',
    hits: [],
    fetchedAt: nowSec,
    warning: 'LIVE_SEARCH_UNAVAILABLE',
  };
}
