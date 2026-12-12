import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deduplicateSentimentEvents,
  evaluateSentimentProviders,
  fetchUnifiedSentimentFeed,
  normalizeAlphaVantageFeed,
  normalizeCryptoPanicPosts,
  normalizeFinnhubArticles,
  normalizeNewsApiArticles,
  parseGenericRssXml,
  sanitizeExternalLink,
  testSentimentProvider,
  validateCustomRssUrl,
} from './sentimentGateway.ts';

test('evaluateSentimentProviders accurately detects zero-key Seeking Alpha and configured API keys', () => {
  const catalog = evaluateSentimentProviders({
    FINNHUB_API_KEY: 'demo_fh_token',
    ALPHA_VANTAGE_API_KEY: 'demo_av_token',
    CUSTOM_NEWS_RSS_URL: 'https://feeds.marketwatch.com/marketwatch/topstories/',
  });

  const sa = catalog.find((p) => p.id === 'seeking_alpha_rss');
  const fh = catalog.find((p) => p.id === 'finnhub');
  const cp = catalog.find((p) => p.id === 'cryptopanic');
  const custom = catalog.find((p) => p.id === 'custom_rss');

  assert.equal(sa?.configured, true);
  assert.equal(sa?.requiresKey, false);
  assert.equal(fh?.configured, true);
  assert.deepEqual(fh?.missingEnvVars, []);
  assert.equal(cp?.configured, false);
  assert.deepEqual(cp?.missingEnvVars, ['CRYPTOPANIC_API_KEY']);
  assert.equal(custom?.configured, true);
  assert.equal(custom?.endpointHost, 'feeds.marketwatch.com');
});

test('validateCustomRssUrl and sanitizeExternalLink block private/metadata SSRF hosts and unsafe schemes', () => {
  assert.equal(validateCustomRssUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateCustomRssUrl('https://127.0.0.1/feed.xml').ok, false);
  assert.equal(validateCustomRssUrl('https://localhost:8080/rss').ok, false);
  assert.equal(validateCustomRssUrl('https://10.0.0.8/internal.xml').ok, false);
  assert.equal(validateCustomRssUrl('http://feeds.reuters.com/news').ok, false);
  assert.equal(validateCustomRssUrl('https://rsshub.app/jin10').ok, true);

  assert.equal(sanitizeExternalLink('javascript:alert(1)'), undefined);
  assert.equal(sanitizeExternalLink('data:text/html,<h1>x</h1>'), undefined);
  assert.equal(sanitizeExternalLink('http://192.168.1.1/admin'), undefined);
  assert.equal(
    sanitizeExternalLink('https://finnhub.io/news/nvda-1'),
    'https://finnhub.io/news/nvda-1'
  );
});

test('multi-provider normalizers convert Finnhub, Alpha Vantage, CryptoPanic, NewsAPI, and Atom/RSS payloads cleanly', () => {
  const fh = normalizeFinnhubArticles(
    [
      {
        id: 101,
        headline: 'NVIDIA beats revenue estimates with strong AI demand',
        summary: 'Data center revenue surges 90% YoY.',
        source: 'Reuters',
        datetime: 1765300000,
        url: 'https://www.reuters.com/tech/nvda',
        related: 'NVDA,AMD',
      },
    ],
    'NVDA.US',
    'NVDA'
  );
  assert.equal(fh.length, 1);
  assert.equal(fh[0].providerId, 'finnhub');
  assert.equal(fh[0].baselinePolarity, 'BULLISH');
  assert.deepEqual(fh[0].relatedTickers, ['NVDA', 'AMD']);

  const av = normalizeAlphaVantageFeed(
    {
      feed: [
        {
          title: 'Nvidia faces fresh export headwinds in Q4',
          summary: 'Regulatory tightening impacts margins.',
          time_published: '20261210T013000',
          overall_sentiment_score: -0.42,
          source: 'Barrons',
          url: 'https://www.barrons.com/articles/nvda',
          ticker_sentiment: [{ ticker: 'NVDA' }],
        },
      ],
    },
    'NVDA.US',
    'NVDA'
  );
  assert.equal(av.length, 1);
  assert.equal(av[0].providerId, 'alpha_vantage');
  assert.equal(av[0].baselineScore, -42);
  assert.equal(av[0].baselinePolarity, 'BEARISH');
  assert.equal(av[0].baselineImpact, 'HIGH');

  const cp = normalizeCryptoPanicPosts(
    {
      results: [
        {
          id: 55,
          title: 'Spot Bitcoin ETF sees record daily inflow',
          published_at: '2026-12-10T02:00:00Z',
          url: 'https://cryptopanic.com/news/55',
          source: { title: 'CoinDesk' },
          votes: { positive: 18, negative: 2, important: 5 },
        },
      ],
    },
    'BTC/USDT',
    'BTC'
  );
  assert.equal(cp.length, 1);
  assert.equal(cp[0].providerId, 'cryptopanic');
  assert.equal(cp[0].baselinePolarity, 'BULLISH');
  assert.ok(cp[0].baselineScore >= 60);

  const na = normalizeNewsApiArticles(
    {
      articles: [
        {
          title: '[Removed]',
          publishedAt: '2026-12-10T01:00:00Z',
        },
        {
          title: 'Apple unveils new Mac silicon lineup',
          description: 'Strong upgrade cycle expected.',
          publishedAt: '2026-12-10T01:15:00Z',
          url: 'https://www.cnbc.com/apple',
          source: { name: 'CNBC' },
        },
      ],
    },
    'AAPL.US',
    'AAPL'
  );
  assert.equal(na.length, 1);
  assert.equal(na[0].author, 'CNBC');

  const atom = parseGenericRssXml(
    `<feed><entry><title>金十快讯：美联储维持利率不变</title><link href="https://rsshub.app/jin10/1"/><updated>2026-12-10T01:40:00Z</updated><summary>市场风险偏好回升</summary></entry></feed>`,
    'NVDA.US',
    'NVDA',
    'rsshub.app'
  );
  assert.equal(atom.length, 1);
  assert.equal(atom[0].providerId, 'custom_rss');
  assert.equal(atom[0].link, 'https://rsshub.app/jin10/1');
});

test('fetchUnifiedSentimentFeed aggregates and deduplicates multiple enabled providers', async () => {
  const mockFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('finnhub.io')) {
      return new Response(
        JSON.stringify([
          {
            id: 1,
            headline: 'NVIDIA beats Q4 revenue target',
            datetime: 1765301000,
            source: 'Reuters',
            url: 'https://www.reuters.com/1',
          },
        ]),
        { status: 200 }
      );
    }
    if (url.includes('alphavantage.co')) {
      return new Response(
        JSON.stringify({
          feed: [
            {
              title: 'NVIDIA beats Q4 revenue target',
              time_published: '20251209T172500',
              overall_sentiment_score: 0.55,
              source: 'CNBC',
              url: 'https://www.cnbc.com/1',
            },
            {
              title: 'Blackwell rack shipments accelerate into Q1',
              time_published: '20251209T180000',
              overall_sentiment_score: 0.48,
              source: 'Bloomberg',
              url: 'https://www.bloomberg.com/2',
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response('Not found', { status: 404 });
  }) as unknown as typeof fetch;

  const env: NodeJS.ProcessEnv = {
    FINNHUB_API_KEY: 'test_fh',
    ALPHA_VANTAGE_API_KEY: 'test_av',
  };

  const payload = await fetchUnifiedSentimentFeed({
    symbol: 'NVDA.US',
    enabledProviders: ['finnhub', 'alpha_vantage'],
    forceRefresh: true,
    env,
    fetchImpl: mockFetch,
  });

  assert.equal(payload.sourceMode, 'live-multi-source');
  assert.equal(payload.activeProviders.length, 2);
  assert.equal(payload.events.length, 2); // Duplicate headline within same hour deduplicated!

  const deduped = deduplicateSentimentEvents([payload.events[0], { ...payload.events[0], id: 'dup' }]);
  assert.equal(deduped.length, 1);

  const missingTest = await testSentimentProvider('newsapi', {}, mockFetch);
  assert.equal(missingTest.ok, false);
  assert.deepEqual(missingTest.missingEnvVars, ['NEWSAPI_KEY']);
});
