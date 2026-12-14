import assert from 'node:assert/strict';
import test from 'node:test';
import {
  anchorEventsToCandles,
  buildInstantSentimentAnalysis,
  decodeXmlEntities,
  mapSymbolToSeekingAlphaTicker,
  parseSeekingAlphaRssXml,
  summarizeChartSentiment,
} from './sentiment.ts';
import type { Candle } from './types.ts';

const SAMPLE_RSS = `<?xml version="1.0"?>
<rss xmlns:sa="https://seekingalpha.com/api/1.0" version="2.0">
  <channel>
    <item>
      <title>Nvidia beats guidance &amp; surges on record AI demand</title>
      <link>https://seekingalpha.com/article/4681999-nvidia-strong-buy</link>
      <guid isPermaLink="false">https://seekingalpha.com/Article:4681999</guid>
      <pubDate>Thu, 10 Dec 2026 02:15:00 GMT</pubDate>
      <sa:author_name>Alpha Quant Research</sa:author_name>
      <sa:stock><sa:symbol>NVDA</sa:symbol></sa:stock>
      <sa:stock><sa:symbol>AMD</sa:symbol></sa:stock>
    </item>
    <item>
      <title>Nvidia flags supply risks in 10-Q filing as shares slide</title>
      <link>https://evil.example.com/phishing</link>
      <guid isPermaLink="false">https://seekingalpha.com/MarketCurrent:4681055</guid>
      <pubDate>Thu, 10 Dec 2026 00:30:00 GMT</pubDate>
      <sa:author_name>Preeti Singh</sa:author_name>
      <sa:stock><sa:symbol>NVDA</sa:symbol></sa:stock>
    </item>
  </channel>
</rss>`;

test('parseSeekingAlphaRssXml extracts articles/news, decodes entities, and strips untrusted links', () => {
  const events = parseSeekingAlphaRssXml(SAMPLE_RSS, 'NVDA.US', 'NVDA');
  assert.equal(events.length, 2);

  // Sorted newest first
  const first = events[0];
  assert.equal(first.title, 'Nvidia beats guidance & surges on record AI demand');
  assert.equal(first.eventType, 'ANALYSIS');
  assert.equal(first.baselinePolarity, 'BULLISH');
  assert.equal(first.link, 'https://seekingalpha.com/article/4681999-nvidia-strong-buy');
  assert.deepEqual(first.relatedTickers, ['NVDA', 'AMD']);

  const second = events[1];
  assert.equal(second.eventType, 'NEWS');
  assert.equal(second.baselinePolarity, 'BEARISH');
  // Untrusted non-seekingalpha.com link must be stripped
  assert.equal(second.link, undefined);
});

test('anchorEventsToCandles snaps events onto exact candle bars and calculates post-event returns & volume spike', () => {
  const baseTs = Math.floor(Date.parse('2026-12-10T00:00:00Z') / 1000);
  const candles: Candle[] = [
    { time: baseTs, open: 100, high: 102, low: 98, close: 100, volume: 200 },
    { time: baseTs + 3600, open: 100, high: 101, low: 95, close: 96, volume: 100 },
    { time: baseTs + 7200, open: 96, high: 105, low: 96, close: 104, volume: 400 },
    { time: baseTs + 10800, open: 104, high: 112, low: 103, close: 110, volume: 150 },
    { time: baseTs + 14400, open: 110, high: 115, low: 109, close: 112, volume: 150 },
  ];

  const events = parseSeekingAlphaRssXml(SAMPLE_RSS, 'NVDA.US', 'NVDA');
  const anchored = anchorEventsToCandles(events, candles);

  const bullEv = anchored[0]; // 02:15 GMT -> snaps to 02:00 bar (baseTs + 7200, close 104)
  assert.equal(bullEv.inChartWindow, true);
  assert.equal(bullEv.anchoredCandleTime, baseTs + 7200);
  assert.equal(bullEv.eventBarPrice, 104);
  assert.equal(bullEv.post1BarReturnPct, Number((((110 - 104) / 104) * 100).toFixed(2)));
  assert.equal(bullEv.postToNowReturnPct, Number((((112 - 104) / 104) * 100).toFixed(2)));
  assert.ok((bullEv.volumeSpikeRatio ?? 0) > 1.5);

  const bearEv = anchored[1]; // 00:30 GMT -> snaps to 00:00 bar (baseTs, close 100)
  assert.equal(bearEv.anchoredCandleTime, baseTs);
  assert.equal(bearEv.post1BarReturnPct, -4);
  assert.equal(bearEv.post4BarReturnPct, 12);

  const summary = summarizeChartSentiment(anchored);
  assert.equal(summary.anchoredCount, 2);
  assert.equal(summary.bullishCount, 1);
  assert.equal(summary.bearishCount, 1);
});

test('mapSymbolToSeekingAlphaTicker maps multi-asset symbols to Seeking Alpha tickers', () => {
  assert.equal(mapSymbolToSeekingAlphaTicker('BTC/USDT').saTicker, 'BTC-USD');
  assert.equal(mapSymbolToSeekingAlphaTicker('NVDA.US').saTicker, 'NVDA');
  assert.equal(mapSymbolToSeekingAlphaTicker('00700.HK').saTicker, 'TCEHY');
});

test('decodeXmlEntities decodes hex apostrophes and buildInstantSentimentAnalysis generates structured verdict immediately', () => {
  assert.equal(decodeXmlEntities('Micron&#x2019;s buyback &amp; Q4&nbsp;guide'), 'Micron’s buyback & Q4 guide');

  const rssWithDesc = `<?xml version="1.0"?><rss xmlns:sa="https://seekingalpha.com/api/1.0"><channel><item>
    <title>Micron&#x2019;s buyback lifts chip sentiment</title>
    <description><![CDATA[<p>Micron expanded its buyback program citing resilient HBM demand.</p>]]></description>
    <link>https://seekingalpha.com/news/12345</link>
    <guid>https://seekingalpha.com/MarketCurrent:12345</guid>
    <pubDate>Thu, 10 Dec 2026 02:15:00 GMT</pubDate>
  </item></channel></rss>`;

  const parsed = parseSeekingAlphaRssXml(rssWithDesc, 'NVDA.US', 'NVDA');
  assert.equal(parsed[0].title, 'Micron’s buyback lifts chip sentiment');
  assert.ok(parsed[0].summary?.includes('Micron expanded its buyback program'));

  const baseTs = Math.floor(Date.parse('2026-12-10T02:00:00Z') / 1000);
  const anchored = anchorEventsToCandles(parsed, [
    { time: baseTs - 3600, open: 100, high: 101, low: 99, close: 100, volume: 100 },
    { time: baseTs, open: 100, high: 103, low: 100, close: 102, volume: 30 },
    { time: baseTs + 3600, open: 102, high: 105, low: 101, close: 104, volume: 120 },
  ]);
  const instant = buildInstantSentimentAnalysis(anchored[0]);
  assert.ok(instant.eventSummary.length > 10);
  assert.ok(instant.priceReactionAnalysis.includes('锚定价'));
  assert.ok(instant.tradingThesis.length > 10);
  assert.ok(instant.keyRisks.length >= 1);
});

test('opinion/pundit prediction headlines are discounted by 0.3x while hard factual catalysts keep full weight', async () => {
  const { isOpinionPredictionText, scoreBaselineSentiment } = await import('./sentiment.ts');

  const punditEn = 'Scaramucci says Bitcoin sell-off could reach $30,000 low on bearish risk warning';
  assert.equal(isOpinionPredictionText(punditEn), true);
  const scoredPunditEn = scoreBaselineSentiment(punditEn);
  assert.equal(scoredPunditEn.isOpinion, true);
  assert.equal(scoredPunditEn.impact, 'LOW');
  // Raw bearish hits would be <= -56; 0.3x discount keeps magnitude small
  assert.ok(Math.abs(scoredPunditEn.score) <= 27, `Expected discounted score, got ${scoredPunditEn.score}`);

  const punditZh = '斯卡拉穆奇称比特币抛售潮或下探3万美元低位，警告风险并看空至低点';
  assert.equal(isOpinionPredictionText(punditZh), true);
  const scoredPunditZh = scoreBaselineSentiment(punditZh);
  assert.equal(scoredPunditZh.isOpinion, true);
  assert.equal(scoredPunditZh.impact, 'LOW');

  // Hard factual event (SEC lawsuit / exchange hack) must NOT be discounted even if "says" appears
  const factualHard = 'SEC sues exchange after hack as token drops and trading plunges';
  assert.equal(isOpinionPredictionText(factualHard), false);
  const scoredFact = scoreBaselineSentiment(factualHard);
  assert.equal(scoredFact.isOpinion, false);
  assert.equal(scoredFact.polarity, 'BEARISH');
  assert.ok(scoredFact.score <= -56);
});

test('unified equityAnchor maps Binance stock perpetuals and *B tokenized stocks to exact US/ADR tickers', async () => {
  const { resolveTokenizedEquityAnchor } = await import('./equityAnchor.ts');
  const { resolveTokenizedEquityYahooTicker } = await import('../server/marketData.ts');

  // Stock perpetuals (*/USDT:PERP)
  const antPerp = mapSymbolToSeekingAlphaTicker('ANT/USDT:PERP');
  assert.equal(antPerp.saTicker, 'ANT');
  assert.equal(antPerp.isProxy, true);
  assert.ok(antPerp.label.includes('Anthropic'));
  assert.equal(resolveTokenizedEquityAnchor('ANT/USDT:PERP')?.quoteSymbol, 'ANT.US');
  assert.equal(resolveTokenizedEquityYahooTicker('ANT/USDT:PERP'), 'ANT');

  assert.equal(mapSymbolToSeekingAlphaTicker('SPCX/USDT:PERP').saTicker, 'SPCX');
  assert.equal(mapSymbolToSeekingAlphaTicker('SPCXB/USDT').saTicker, 'SPCX');
  assert.equal(mapSymbolToSeekingAlphaTicker('AVGO/USDT:PERP').saTicker, 'AVGO');
  assert.equal(mapSymbolToSeekingAlphaTicker('MUU/USDT:PERP').saTicker, 'MUU');
  assert.equal(mapSymbolToSeekingAlphaTicker('MUUB/USDT').saTicker, 'MUU');

  // Special overrides: BRK.B / BRK-B & HK ADRs
  const brk = resolveTokenizedEquityAnchor('BRKBB/USDT');
  assert.equal(brk?.saTicker, 'BRK.B');
  assert.equal(brk?.yahooTicker, 'BRK-B');
  assert.equal(brk?.quoteSymbol, 'BRK-B.US');
  assert.equal(mapSymbolToSeekingAlphaTicker('BRKBB/USDT').saTicker, 'BRK.B');
  assert.equal(mapSymbolToSeekingAlphaTicker('TENCENT/USDT:PERP').saTicker, 'TCEHY');
  assert.equal(resolveTokenizedEquityYahooTicker('TENCENT/USDT:PERP'), '0700.HK');

  // Pure crypto perpetuals still map cleanly to -USD without colliding
  assert.equal(mapSymbolToSeekingAlphaTicker('BTC/USDT:PERP').saTicker, 'BTC-USD');
  assert.equal(mapSymbolToSeekingAlphaTicker('ETH/USDT:PERP').saTicker, 'ETH-USD');
  assert.equal(mapSymbolToSeekingAlphaTicker('DOGE/USDT:PERP').saTicker, 'DOGE-USD');
  assert.equal(resolveTokenizedEquityAnchor('BTC/USDT:PERP'), null);
  assert.equal(resolveTokenizedEquityAnchor('QNT/USDT:PERP'), null);
  assert.equal(resolveTokenizedEquityAnchor('QNTB/USDT')?.saTicker, 'QNT');
});

test('fetchSeekingAlphaFeed retries plain equity ticker when unknown stock perp -USD RSS returns 404', async () => {
  const { fetchSeekingAlphaFeed } = await import('../server/seekingAlpha.ts');
  const requestedUrls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('NEWCO-USD.xml')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('NEWCO.xml')) {
      return new Response(
        `<?xml version="1.0"?><rss xmlns:sa="https://seekingalpha.com/api/1.0"><channel><item>
          <title>NewCo beats Q4 revenue estimates</title>
          <link>https://seekingalpha.com/news/99999</link>
          <guid>https://seekingalpha.com/MarketCurrent:99999</guid>
          <pubDate>Thu, 10 Dec 2026 02:15:00 GMT</pubDate>
        </item></channel></rss>`,
        { status: 200 }
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  const result = await fetchSeekingAlphaFeed('NEWCO/USDT:PERP', true, fakeFetch);
  assert.equal(result.sourceMode, 'live-seeking-alpha');
  assert.equal(result.saTicker, 'NEWCO');
  assert.equal(result.events.length, 1);
  assert.ok(requestedUrls.some((u) => u.includes('NEWCO-USD.xml')));
  assert.ok(requestedUrls.some((u) => u.includes('NEWCO.xml')));
});



