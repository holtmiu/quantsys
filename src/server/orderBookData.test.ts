import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchLiveOrderBook } from './orderBookData.ts';

test('fetchLiveOrderBook rejects traditional equities honestly without fabricating order book levels', async () => {
  const res = await fetchLiveOrderBook('AAPL.US', 'SPOT', 50);
  assert.equal(res.supported, false);
  assert.equal(res.source, 'unsupported');
  assert.equal(res.bids.length, 0);
  assert.equal(res.asks.length, 0);
  assert.ok(res.reason && res.reason.length > 0);
});

test('fetchLiveOrderBook parses Binance depth payload and enforces strict numeric levels', async () => {
  const mockFetch = (async (url: string | URL) => {
    const s = String(url);
    assert.ok(s.includes('/api/v3/depth?symbol=ETHUSDT&limit=50'), `unexpected url: ${s}`);
    return new Response(
      JSON.stringify({
        lastUpdateId: 987654,
        bids: [
          ['3200.50', '12.5'],
          ['3200.00', '20.0'],
          ['bad', '1'],
        ],
        asks: [
          ['3201.00', '8.2'],
          ['3201.50', '15.0'],
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const res = await fetchLiveOrderBook('ETH/USDT', 'SPOT', 50, mockFetch, { bypassCache: true });
  assert.equal(res.supported, true);
  assert.equal(res.venue, 'BINANCE');
  assert.equal(res.source, 'live-binance-spot');
  assert.equal(res.lastUpdateId, 987654);
  assert.equal(res.bids.length, 2);
  assert.equal(res.asks.length, 2);
  assert.deepEqual(res.bids[0], [3200.5, 12.5]);
  assert.deepEqual(res.asks[0], [3201, 8.2]);
});

test('fetchLiveOrderBook falls back to OKX public depth when Binance fails', async () => {
  const calls: string[] = [];
  const mockFetch = (async (url: string | URL) => {
    const s = String(url);
    calls.push(s);
    if (s.includes('okx.com')) {
      return new Response(
        JSON.stringify({
          code: '0',
          data: [
            {
              ts: '1700000000000',
              bids: [['46500.1', '1.2', '0', '3']],
              asks: [['46501.2', '0.9', '0', '2']],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('blocked', { status: 451 });
  }) as typeof fetch;

  const res = await fetchLiveOrderBook('BTC/USDT', 'SPOT', 20, mockFetch, { bypassCache: true });
  assert.equal(res.supported, true);
  assert.equal(res.venue, 'OKX');
  assert.equal(res.source, 'live-okx');
  assert.equal(res.bids[0][0], 46500.1);
  assert.equal(res.asks[0][0], 46501.2);
  assert.ok(calls.some((c) => c.includes('okx.com')));
});

test('fetchLiveOrderBook forwards limit=500 for wider structural order book coverage', async () => {
  const mockFetch = (async (url: string | URL) => {
    const s = String(url);
    assert.ok(s.includes('/api/v3/depth?symbol=BTCUSDT&limit=500'), `unexpected url: ${s}`);
    return new Response(
      JSON.stringify({
        lastUpdateId: 12345,
        bids: [['65000.0', '2.5']],
        asks: [['65010.0', '3.0']],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const res = await fetchLiveOrderBook('BTC/USDT', 'SPOT', 500, mockFetch, { bypassCache: true });
  assert.equal(res.supported, true);
  assert.equal(res.venue, 'BINANCE');
  assert.equal(res.bids[0][0], 65000);
});

