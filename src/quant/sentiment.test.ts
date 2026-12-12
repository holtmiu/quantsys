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

