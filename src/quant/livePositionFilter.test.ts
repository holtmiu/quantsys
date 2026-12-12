import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isEarnAssetBalance,
  isLiveTradingPositionBalance,
  partitionLiveAccountHoldings,
} from './livePositionFilter.ts';
import type { LiveAccountSnapshot } from './types.ts';

test('partitionLiveAccountHoldings excludes Simple Earn (LD*), stablecoins, and dust from trading positions', () => {
  const snapshot: LiveAccountSnapshot = {
    ok: true,
    venueId: 'binance',
    environment: 'MAINNET',
    timestamp: 1_700_000_000,
    totalEquityUsd: 722.05,
    availableCashUsd: 0,
    earnUsd: 236.19,
    message: 'synced',
    balances: [
      { asset: 'GOOGLB', free: 1.7944, locked: 0, usdValue: 485.86, unitPriceUsd: 270.76, category: 'SPOT' },
      { asset: 'LDUSDT', free: 236.1899, locked: 0, usdValue: 236.19, unitPriceUsd: 1, isEarn: true, category: 'EARN' },
      { asset: 'LDBTC', free: 0.00000001, locked: 0, usdValue: 0.0005, unitPriceUsd: 47472, isEarn: true, category: 'EARN' },
      { asset: 'LDUSDC', free: 0.00000001, locked: 0, usdValue: 0, unitPriceUsd: 1, isEarn: true, category: 'EARN' },
      { asset: 'LDPEPE', free: 140.38, locked: 0, usdValue: 0.0006, unitPriceUsd: 0.000004, isEarn: true, category: 'EARN' },
      { asset: 'SOXLB', free: 0.000143, locked: 0, usdValue: 0.0049, unitPriceUsd: 34.06, category: 'SPOT' },
      { asset: 'USDT', free: 120.5, locked: 0, usdValue: 120.5, unitPriceUsd: 1, category: 'CASH' },
    ],
    positions: [
      {
        symbol: 'BTC/USDT:PERP',
        side: 'SHORT',
        marketType: 'FUTURES',
        leverage: 3,
        quantity: 0.05,
        avgEntryPrice: 48000,
        marketValue: 2400,
        unrealizedPnl: 32.5,
      },
    ],
  };

  const part = partitionLiveAccountHoldings(snapshot);
  assert.equal(part.spotAndStockPositions.length, 1);
  assert.equal(part.spotAndStockPositions[0].asset, 'GOOGLB');
  assert.equal(part.futuresPositions.length, 1);
  assert.equal(part.totalTradingPositionCount, 2);
  assert.equal(part.earnBalances.length, 4);
  assert.equal(part.earnTotalUsd, 236.19);
  assert.equal(part.dustSpotBalances.length, 1);
  assert.equal(part.dustSpotBalances[0].asset, 'SOXLB');
  assert.equal(part.cashBalances.length, 1);
});

test('isEarnAssetBalance catches LD-prefixed assets even when isEarn flag is omitted', () => {
  assert.equal(isEarnAssetBalance({ asset: 'LDUSDT', free: 100, locked: 0 }), true);
  assert.equal(isEarnAssetBalance({ asset: 'LDBTC', free: 0.01, locked: 0 }), true);
  assert.equal(isEarnAssetBalance({ asset: 'BTC', free: 0.1, locked: 0 }), false);
  assert.equal(
    isLiveTradingPositionBalance({ asset: 'LDUSDT', free: 236, locked: 0, usdValue: 236 }),
    false
  );
  assert.equal(
    isLiveTradingPositionBalance({ asset: 'BTC', free: 0.1, locked: 0, usdValue: 4700 }),
    true
  );
});

test('partitionLiveAccountHoldings deduplicates Binance spot positions mirrored in snapshot.positions while keeping broker equities', () => {
  const binanceSnapshot: LiveAccountSnapshot = {
    ok: true,
    venueId: 'binance',
    environment: 'MAINNET',
    timestamp: 1_700_000_000,
    totalEquityUsd: 4252.57,
    availableCashUsd: 0,
    earnUsd: 236.19,
    futuresAccountMode: 'PORTFOLIO_MARGIN',
    futuresAvailableUsd: 3529.41,
    message: 'synced',
    balances: [
      { asset: 'GOOGLB', free: 1.7944, locked: 0, usdValue: 486.64, unitPriceUsd: 271.2, category: 'SPOT' },
      { asset: 'SOXLB', free: 0.000143, locked: 0, usdValue: 0.0049, unitPriceUsd: 34.06, category: 'SPOT' },
      { asset: 'LDUSDT', free: 236.19, locked: 0, usdValue: 236.19, unitPriceUsd: 1, isEarn: true, category: 'EARN' },
    ],
    positions: [
      {
        symbol: 'GOOGLB/USDT',
        side: 'LONG',
        quantity: 1.7944,
        avgEntryPrice: 271.2,
        marketValue: 486.64,
        unrealizedPnl: 0,
      },
    ],
  };

  const part = partitionLiveAccountHoldings(binanceSnapshot);
  assert.equal(part.spotAndStockPositions.length, 1);
  assert.equal(part.brokerEquityPositions.length, 0);
  assert.equal(part.futuresPositions.length, 0);
  assert.equal(part.totalTradingPositionCount, 1);

  const ibkrSnapshot: LiveAccountSnapshot = {
    ok: true,
    venueId: 'ibkr',
    environment: 'LOCAL_BRIDGE',
    timestamp: 1_700_000_000,
    totalEquityUsd: 25000,
    availableCashUsd: 10000,
    message: 'synced',
    balances: [{ asset: 'USD', free: 10000, locked: 0, usdValue: 10000, category: 'CASH' }],
    positions: [
      {
        symbol: 'NVDA.US',
        side: 'LONG',
        quantity: 100,
        avgEntryPrice: 130,
        marketValue: 15000,
        unrealizedPnl: 2000,
      },
    ],
  };
  const ibkrPart = partitionLiveAccountHoldings(ibkrSnapshot);
  assert.equal(ibkrPart.brokerEquityPositions.length, 1);
  assert.equal(ibkrPart.totalTradingPositionCount, 1);
});

