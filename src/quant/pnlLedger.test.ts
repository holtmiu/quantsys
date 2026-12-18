import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateUnifiedPnlLedger,
  buildPaperUnifiedPnlLedger,
  classifySpotMarketBucket,
} from './pnlLedger.ts';

test('classifySpotMarketBucket accurately separates tokenized stocks/equities from crypto spot', () => {
  assert.equal(classifySpotMarketBucket('GOOGLB/USDT'), 'STOCK_SPOT');
  assert.equal(classifySpotMarketBucket('SOXLB'), 'STOCK_SPOT');
  assert.equal(classifySpotMarketBucket('AAPLB/USDT'), 'STOCK_SPOT');
  assert.equal(classifySpotMarketBucket('NVDA.US'), 'STOCK_SPOT');
  assert.equal(classifySpotMarketBucket('00700.HK'), 'STOCK_SPOT');
  assert.equal(classifySpotMarketBucket('BTC/USDT'), 'CRYPTO_SPOT');
  assert.equal(classifySpotMarketBucket('LDBTC'), 'CRYPTO_SPOT');
  assert.equal(classifySpotMarketBucket('BNB'), 'CRYPTO_SPOT');
  assert.equal(classifySpotMarketBucket('ARB'), 'CRYPTO_SPOT');
});

test('aggregateUnifiedPnlLedger unifies tokenized stocks, crypto spot, and exact PAPI futures PnL + funding + fees', () => {
  const ledger = aggregateUnifiedPnlLedger({
    venueId: 'binance',
    environment: 'MAINNET',
    lookbackDays: 90,
    totalEquityUsd: 4252.57,
    futuresSyncMode: 'PAPI_EXACT',
    nowSec: 1_797_050_000,
    spotAssets: [
      {
        asset: 'GOOGLB',
        symbol: 'GOOGLB/USDT',
        fills: [
          {
            id: 'g1',
            symbol: 'GOOGLB/USDT',
            venueId: 'binance',
            side: 'BUY',
            action: 'OPEN',
            price: 300,
            quantity: 2,
            quoteQty: 600,
            fee: 0.6,
            feeAsset: 'USDT',
            timestamp: 1_795_000_000,
            source: 'LIVE_EXCHANGE',
          },
          {
            id: 'g2',
            symbol: 'GOOGLB/USDT',
            venueId: 'binance',
            side: 'SELL',
            action: 'REDUCE',
            price: 280,
            quantity: 1,
            quoteQty: 280,
            fee: 0.28,
            feeAsset: 'USDT',
            timestamp: 1_796_000_000,
            source: 'LIVE_EXCHANGE',
            realizedPnlUsd: -20,
          },
        ],
        currentQty: 1,
        currentPriceUsd: 270,
        avgCostUsd: 300,
        realizedPnlUsd: -20,
        unrealizedPnlUsd: -30,
      },
      {
        asset: 'BTC',
        symbol: 'BTC/USDT',
        fills: [
          {
            id: 'b1',
            symbol: 'BTC/USDT',
            venueId: 'binance',
            side: 'BUY',
            action: 'OPEN',
            price: 45000,
            quantity: 0.1,
            quoteQty: 4500,
            fee: 4.5,
            feeAsset: 'USDT',
            timestamp: 1_795_500_000,
            source: 'LIVE_EXCHANGE',
          },
          {
            id: 'b2',
            symbol: 'BTC/USDT',
            venueId: 'binance',
            side: 'SELL',
            action: 'CLOSE',
            price: 46000,
            quantity: 0.1,
            quoteQty: 4600,
            fee: 4.6,
            feeAsset: 'USDT',
            timestamp: 1_796_200_000,
            source: 'LIVE_EXCHANGE',
            realizedPnlUsd: 90.9,
          },
        ],
        currentQty: 0,
        currentPriceUsd: 47500,
        avgCostUsd: null,
        realizedPnlUsd: 90.9,
        unrealizedPnlUsd: 0,
      },
    ],
    futuresTrades: [
      {
        id: 'ft1',
        symbol: 'ETHUSDT',
        side: 'BUY',
        price: 2500,
        quantity: 2,
        quoteQty: 5000,
        realizedPnlUsd: 0,
        commissionUsd: 2.0,
        timestamp: 1_796_400_000,
      },
      {
        id: 'ft2',
        symbol: 'ETHUSDT',
        side: 'SELL',
        price: 2650,
        quantity: 2,
        quoteQty: 5300,
        realizedPnlUsd: 300,
        commissionUsd: 2.12,
        timestamp: 1_796_500_000,
      },
    ],
    futuresIncomes: [
      {
        id: 'inc-fund-1',
        symbol: 'ETHUSDT',
        incomeType: 'FUNDING_FEE',
        incomeUsd: -3.5,
        timestamp: 1_796_450_000,
      },
    ],
    futuresOpenPositions: [
      {
        symbol: 'BTCUSDT',
        side: 'SHORT',
        quantity: 0.05,
        avgEntryPrice: 48000,
        markPrice: 47000,
        marketValueUsd: 2350,
        unrealizedPnlUsd: 50,
      },
    ],
  });

  assert.equal(ledger.buckets.stockSpot.netPnlUsd, -50);
  assert.equal(ledger.buckets.cryptoSpot.netPnlUsd, 90.9);
  // Futures: realized 300 + unrealized 50 + funding (-3.5) - commission 4.12 = 342.38
  assert.equal(ledger.buckets.futures.netPnlUsd, 342.38);
  assert.equal(ledger.buckets.futures.fundingFeeUsd, -3.5);
  assert.equal(ledger.buckets.futures.commissionUsd, 4.12);
  // Grand total: -50 + 90.9 + 342.38 = 383.28
  assert.equal(ledger.grandTotal.totalNetPnlUsd, 383.28);
  assert.equal(ledger.grandTotal.closedProfitCount, 2); // BTC spot + ETH futures
  assert.equal(ledger.grandTotal.closedLossCount, 1); // GOOGLB spot
  assert.equal(ledger.grandTotal.winRatePct, 66.67);
  assert.ok(ledger.dailyPnlCurve.length >= 3);
  assert.equal(ledger.recentTrades.length, 6);
});

test('aggregateUnifiedPnlLedger excludes unverified SAPI capital-flow transfer differences from grandTotal PnL', () => {
  const ledger = aggregateUnifiedPnlLedger({
    venueId: 'binance',
    environment: 'MAINNET',
    lookbackDays: 90,
    totalEquityUsd: 4252.57,
    futuresSyncMode: 'SAPI_CAPITAL_FLOW',
    nowSec: 1_797_050_000,
    spotAssets: [
      {
        asset: 'GOOGLB',
        symbol: 'GOOGLB/USDT',
        fills: [],
        currentQty: 1.7944,
        currentPriceUsd: 271.18,
        avgCostUsd: 290.49,
        realizedPnlUsd: -197.43,
        unrealizedPnlUsd: -34.65,
      },
    ],
    futuresCapitalFlow: {
      transferredInUsd: 3738.49,
      transferredOutUsd: 0,
      netTransferredUsd: 3738.49,
      currentEquityUsd: 3529.76,
      walletBalanceUsd: 3892.18,
      impliedNetPnlUsd: -208.73,
      transferCount: 2,
      earliestTransferTime: 1_797_005_809,
    },
  });

  assert.equal(ledger.buckets.futures.isEstimatedFromCapitalFlow, true);
  assert.equal(ledger.buckets.futures.netPnlUsd, 0);
  assert.equal(ledger.buckets.futures.marketValueUsd, 3529.76);
  assert.equal(ledger.futuresCapitalFlow?.excludedFromTotalPnl, true);
  assert.equal(ledger.buckets.stockSpot.netPnlUsd, -232.08);
  // Grand total ONLY includes verified trade PnL (-232.08), NOT the transfer difference (-208.73)!
  assert.equal(ledger.grandTotal.totalNetPnlUsd, -232.08);
});

test('buildPaperUnifiedPnlLedger aggregates local paper spot + futures holdings and trades', () => {
  const paper = buildPaperUnifiedPnlLedger({
    positions: [
      {
        symbol: 'NVDA.US',
        exchange: 'ibkr',
        side: 'LONG',
        quantity: 10,
        avgEntryPrice: 120,
        stopLossPrice: 110,
        takeProfitPrice: 140,
        openedAt: 1_796_000_000,
      },
      {
        symbol: 'BTC/USDT:PERP',
        exchange: 'binance',
        side: 'SHORT',
        marketType: 'FUTURES',
        leverage: 3,
        quantity: 0.1,
        avgEntryPrice: 50000,
        stopLossPrice: 52000,
        takeProfitPrice: 46000,
        openedAt: 1_796_100_000,
      },
    ],
    tradeHistory: [
      {
        id: 'p1',
        symbol: 'NVDA.US',
        venueId: 'paper',
        side: 'BUY',
        action: 'OPEN',
        price: 120,
        quantity: 10,
        quoteQty: 1200,
        fee: 1.2,
        feeAsset: 'USD',
        timestamp: 1_796_000_000,
        source: 'PAPER_SIM',
      },
    ],
    prices: {
      'NVDA.US': 130,
      'BTC/USDT:PERP': 48000,
    },
    totalEquityUsd: 100300,
  });

  assert.equal(paper.buckets.stockSpot.unrealizedPnlUsd, 100);
  assert.equal(paper.buckets.futures.unrealizedPnlUsd, 200);
  assert.equal(paper.grandTotal.totalNetPnlUsd, 300);
});

test('aggregateUnifiedPnlLedger preserves older futures income rows before userTrades window without double-counting overlapping trades', () => {
  const ledger = aggregateUnifiedPnlLedger({
    venueId: 'binance',
    environment: 'MAINNET',
    lookbackDays: 90,
    totalEquityUsd: 4000,
    futuresSyncMode: 'PAPI_EXACT',
    nowSec: 1_797_100_000,
    spotAssets: [],
    futuresTrades: [
      // Recent window only (ts >= 1_796_500_000)
      {
        id: 'ft-recent-1',
        symbol: 'BTCUSDT',
        side: 'SELL',
        price: 50000,
        quantity: 0.1,
        quoteQty: 5000,
        realizedPnlUsd: -50,
        commissionUsd: 2.5,
        timestamp: 1_796_500_000,
      },
    ],
    futuresIncomes: [
      // Older trade BEFORE userTrades window -> MUST be included!
      {
        id: 'inc-old-pnl',
        symbol: 'BTCUSDT',
        incomeType: 'REALIZED_PNL',
        incomeUsd: 220,
        timestamp: 1_795_000_000,
      },
      {
        id: 'inc-old-comm',
        symbol: 'BTCUSDT',
        incomeType: 'COMMISSION',
        incomeUsd: -3.5,
        timestamp: 1_795_000_000,
      },
      // Overlapping recent income (same ts as ft-recent-1) -> MUST NOT double-count!
      {
        id: 'inc-recent-pnl',
        symbol: 'BTCUSDT',
        incomeType: 'REALIZED_PNL',
        incomeUsd: -50,
        timestamp: 1_796_500_000,
      },
      {
        id: 'inc-recent-comm',
        symbol: 'BTCUSDT',
        incomeType: 'COMMISSION',
        incomeUsd: -2.5,
        timestamp: 1_796_500_000,
      },
      // Funding fee -> ALWAYS included
      {
        id: 'inc-fund',
        symbol: 'BTCUSDT',
        incomeType: 'FUNDING_FEE',
        incomeUsd: 1.5,
        timestamp: 1_796_500_000,
      },
    ],
  });

  const btc = ledger.byAsset.find((a) => a.symbol === 'BTC/USDT:PERP');
  assert.ok(btc);
  // Realized = +220 (older income) - 50 (recent userTrade) = +170
  assert.equal(btc.realizedPnlUsd, 170);
  // Commission = 3.5 (older income) + 2.5 (recent userTrade) = 6.0
  assert.equal(btc.commissionUsd, 6);
  assert.equal(btc.fundingFeeUsd, 1.5);
  // Net = 170 + 1.5 - 6 = 165.5
  assert.equal(btc.totalPnlUsd, 165.5);
  assert.equal(ledger.grandTotal.totalNetPnlUsd, 165.5);
});

