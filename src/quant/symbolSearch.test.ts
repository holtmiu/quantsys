import test from 'node:test';
import assert from 'node:assert/strict';
import { getAdjacentSymbol, searchSymbols } from './symbolSearch.ts';

test('searchSymbols matches by ticker, Chinese name, alias, and venue', () => {
  const nvdaByCn = searchSymbols({ query: '英伟达' });
  assert.equal(nvdaByCn[0]?.symbol, 'NVDA.US');

  const moutaiByCode = searchSymbols({ query: '600519' });
  assert.equal(moutaiByCode[0]?.symbol, '600519.SH');

  const tencentByShort = searchSymbols({ query: '700' });
  assert.equal(tencentByShort[0]?.symbol, '00700.HK');

  const qmtByVenue = searchSymbols({ query: 'qmt' });
  assert.equal(qmtByVenue[0]?.symbol, '600519.SH');

  const btcByAlias = searchSymbols({ query: '大饼' });
  assert.equal(btcByAlias[0]?.symbol, 'BTC/USDT');
});

test('searchSymbols prioritizes favorites and supports asset/favorite filtering', () => {
  const favOnly = searchSymbols({
    query: '',
    assetFilter: 'FAVORITES',
    favorites: ['NVDA.US', '600519.SH'],
  });
  assert.deepEqual(
    favOnly.map((s) => s.symbol),
    ['NVDA.US', '600519.SH']
  );

  const ordered = searchSymbols({
    query: '',
    favorites: ['600519.SH'],
    recent: ['AAPL.US'],
  });
  assert.equal(ordered[0]?.symbol, '600519.SH');
  assert.equal(ordered[1]?.symbol, 'AAPL.US');
});

test('getAdjacentSymbol wraps cleanly in both directions', () => {
  assert.equal(getAdjacentSymbol('BTC/USDT', 'next'), 'ETH/USDT');
  assert.equal(getAdjacentSymbol('BTC/USDT', 'prev'), 'IF2506.CFFEX');
  assert.equal(getAdjacentSymbol('IF2506.CFFEX', 'next'), 'BTC/USDT');
});
