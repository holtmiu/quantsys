import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cancelUnifiedOrder,
  fetchLiveAccountSnapshot,
  fetchVenueSymbolTrades,
  submitStandaloneProtectiveTpSl,
} from './liveExecution.ts';

const TEST_ENV: Record<string, string> = {
  LIVE_TRADING_ENABLED: 'true',
  BINANCE_API_KEY: 'a'.repeat(64),
  BINANCE_API_SECRET: 'b'.repeat(64),
  BINANCE_USE_TESTNET: 'false',
  BINANCE_ACCOUNT_MODE: 'PORTFOLIO_MARGIN',
};

describe('PAPI Conditional Orders Sync, Cancel, Perp Trades & Safe Standalone Protection', () => {
  it('submitStandaloneProtectiveTpSl rejects dangerous wrong-side SL/TP prices before any network call', async () => {
    let networkCalled = false;
    const mockFetch: typeof fetch = async () => {
      networkCalled = true;
      return new Response('{}', { status: 200 });
    };

    // LONG SL above current markPrice -> would immediately market-sell!
    const badLongSl = await submitStandaloneProtectiveTpSl({
      venueId: 'binance',
      symbol: 'AVGO/USDT:PERP',
      positionSide: 'LONG',
      quantity: 5.66,
      markPrice: 353.96,
      stopLossPrice: 355.0,
      env: TEST_ENV,
      fetchImpl: mockFetch,
    });
    assert.equal(badLongSl.ok, false);
    assert.match(badLongSl.message, /必须严格低于当前市价/);
    assert.equal(networkCalled, false);

    // LONG TP below current markPrice -> invalid
    const badLongTp = await submitStandaloneProtectiveTpSl({
      venueId: 'binance',
      symbol: 'AVGO/USDT:PERP',
      positionSide: 'LONG',
      quantity: 5.66,
      markPrice: 353.96,
      takeProfitPrice: 350.0,
      env: TEST_ENV,
      fetchImpl: mockFetch,
    });
    assert.equal(badLongTp.ok, false);
    assert.match(badLongTp.message, /必须严格高于当前市价/);
    assert.equal(networkCalled, false);

    // SHORT SL below markPrice -> invalid
    const badShortSl = await submitStandaloneProtectiveTpSl({
      venueId: 'binance',
      symbol: 'BTC/USDT:PERP',
      positionSide: 'SHORT',
      quantity: 0.1,
      markPrice: 90000,
      stopLossPrice: 89000,
      env: TEST_ENV,
      fetchImpl: mockFetch,
    });
    assert.equal(badShortSl.ok, false);
    assert.match(badShortSl.message, /必须严格高于当前市价/);
    assert.equal(networkCalled, false);
  });

  it('submitStandaloneProtectiveTpSl sends PAPI STOP_MARKET & TAKE_PROFIT_MARKET conditional orders with reduceOnly', async () => {
    const capturedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      capturedUrls.push(url);
      if (url.includes('/fapi/v1/exchangeInfo')) {
        return new Response(
          JSON.stringify({
            symbols: [
              {
                symbol: 'AVGOUSDT',
                filters: [
                  { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                  { filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/papi/v1/um/algo/order')) {
        if (url.includes('type=STOP_MARKET') && url.includes('algoType=CONDITIONAL')) {
          return new Response(JSON.stringify({ algoId: 77001, algoStatus: 'NEW', type: 'STOP_MARKET' }), { status: 200 });
        }
        if (url.includes('type=TAKE_PROFIT_MARKET') && url.includes('algoType=CONDITIONAL')) {
          return new Response(JSON.stringify({ algoId: 77002, algoStatus: 'NEW', type: 'TAKE_PROFIT_MARKET' }), { status: 200 });
        }
      }
      return new Response(JSON.stringify({ code: -404, msg: 'unexpected' }), { status: 404 });
    };

    const res = await submitStandaloneProtectiveTpSl({
      venueId: 'binance',
      symbol: 'AVGO/USDT:PERP',
      positionSide: 'LONG',
      quantity: 5.66,
      markPrice: 353.96,
      stopLossPrice: 347.5,
      takeProfitPrice: 362.0,
      env: TEST_ENV,
      fetchImpl: mockFetch,
    });

    assert.equal(res.ok, true);
    assert.equal(res.stopLossOrderId, '77001');
    assert.equal(res.takeProfitOrderId, '77002');
    assert.equal(res.protectionVerified, true);
    assert.ok(
      capturedUrls.some((u) => u.includes('/papi/v1/um/algo/order') && u.includes('algoType=CONDITIONAL') && u.includes('type=STOP_MARKET') && u.includes('triggerPrice=347.5') && u.includes('reduceOnly=true')),
      'Must submit PAPI Algo STOP_MARKET order with algoType=CONDITIONAL, triggerPrice and reduceOnly=true'
    );
    assert.ok(
      capturedUrls.some((u) => u.includes('/papi/v1/um/algo/order') && u.includes('algoType=CONDITIONAL') && u.includes('type=TAKE_PROFIT_MARKET') && u.includes('triggerPrice=362') && u.includes('reduceOnly=true')),
      'Must submit PAPI Algo TAKE_PROFIT_MARKET order with algoType=CONDITIONAL, triggerPrice and reduceOnly=true'
    );
  });

  it('fetchLiveAccountSnapshot syncs PAPI /papi/v1/um/algo/openAlgoOrders into openOrders with STOP_MARKET metadata', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/v3/account')) {
        return new Response(JSON.stringify({ canTrade: true, balances: [{ asset: 'USDT', free: '100', locked: '0' }] }), { status: 200 });
      }
      if (url.includes('/api/v3/openOrders')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/api/v3/ticker/price')) {
        return new Response(JSON.stringify([{ symbol: 'BTCUSDT', price: '90000' }]), { status: 200 });
      }
      if (url.includes('/papi/v1/account')) {
        return new Response(JSON.stringify({ accountEquity: '4130.5', totalAvailableBalance: '1420.4' }), { status: 200 });
      }
      if (url.includes('/papi/v1/balance')) {
        return new Response(JSON.stringify([{ asset: 'USDT', totalWalletBalance: '4130.5', umWalletBalance: '4130.5' }]), { status: 200 });
      }
      if (url.includes('/papi/v1/um/positionRisk')) {
        return new Response(
          JSON.stringify([
            {
              symbol: 'ANTUSDT',
              positionAmt: '22.98',
              entryPrice: '126.65',
              markPrice: '127.30',
              unRealizedProfit: '14.94',
              leverage: '3',
              positionSide: 'BOTH',
            },
          ]),
          { status: 200 }
        );
      }
      if (url.includes('/papi/v1/um/openOrders')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/papi/v1/um/algo/openAlgoOrders')) {
        return new Response(
          JSON.stringify([
            {
              algoId: 881234,
              clientAlgoId: 'qda_SL_ANT_test1',
              algoType: 'CONDITIONAL',
              symbol: 'ANTUSDT',
              side: 'SELL',
              positionSide: 'BOTH',
              orderType: 'STOP_MARKET',
              triggerPrice: '126.80',
              quantity: '22.98',
              reduceOnly: true,
              algoStatus: 'NEW',
              createTime: 1765000000000,
            },
          ]),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    };

    const snap = await fetchLiveAccountSnapshot('binance', TEST_ENV, mockFetch);
    assert.equal(snap.ok, true);
    const cond = (snap.openOrders ?? []).find((o) => o.exchangeOrderId === '881234');
    assert.ok(cond, 'PAPI Algo STOP_MARKET order must be present in openOrders');
    assert.equal(cond!.symbol, 'ANT/USDT:PERP');
    assert.equal(cond!.isConditional, true);
    assert.equal(cond!.algoId, '881234');
    assert.equal(cond!.orderSubType, 'STOP_MARKET');
    assert.equal(cond!.triggerPrice, 126.8);
    assert.equal(cond!.stopPrice, 126.8);
    assert.equal(cond!.reduceOnly, true);
  });

  it('cancelUnifiedOrder falls back to DELETE /papi/v1/um/algo/order with algoId for PAPI conditional orders', async () => {
    const calledPaths: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calledPaths.push(url);
      if (url.includes('/papi/v1/um/order?')) {
        return new Response(JSON.stringify({ code: -2011, msg: 'Unknown order sent.' }), { status: 400 });
      }
      if (url.includes('/papi/v1/um/algo/order?') && url.includes('algoId=881234')) {
        return new Response(JSON.stringify({ algoId: 881234, algoStatus: 'CANCELED' }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: -404, msg: 'not found' }), { status: 404 });
    };

    const res = await cancelUnifiedOrder({
      venueId: 'binance',
      symbol: 'ANT/USDT:PERP',
      exchangeOrderId: '881234',
      marketType: 'FUTURES',
      env: TEST_ENV,
      fetchImpl: mockFetch,
    });
    assert.equal(res.ok, true);
    assert.ok(calledPaths.some((u) => u.includes('/papi/v1/um/algo/order') && u.includes('algoId=881234')));
  });

  it('fetchVenueSymbolTrades queries /papi/v1/um/userTrades for :PERP symbols and returns futures fills', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/papi/v1/um/userTrades') && url.includes('symbol=AVGOUSDT')) {
        return new Response(
          JSON.stringify([
            {
              id: 5001,
              orderId: 9001,
              symbol: 'AVGOUSDT',
              side: 'BUY',
              price: '362.43',
              qty: '5.66',
              quoteQty: '2051.35',
              commission: '0.82',
              realizedPnl: '0',
              time: 1765000000000,
            },
          ]),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    };

    const hist = await fetchVenueSymbolTrades({
      venueId: 'binance',
      symbol: 'AVGO/USDT:PERP',
      env: TEST_ENV,
      fetchImpl: mockFetch,
    });
    assert.equal(hist.ok, true);
    assert.equal(hist.fills.length, 1);
    assert.equal(hist.fills[0].price, 362.43);
    assert.equal(hist.fills[0].quantity, 5.66);
    assert.equal(hist.totalBuyQty, 5.66);
  });
});
