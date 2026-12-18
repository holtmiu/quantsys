import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAllWalletNetDepositSummary } from './capitalFlowReconciliation.ts';
import type { ExternalCapitalFlowRecord, ExternalFlowChannelStatus } from './types.ts';

const okStatuses: ExternalFlowChannelStatus[] = [
  { channel: 'WALLET_BALANCE', label: '全钱包余额', ok: true, recordCount: 3 },
  { channel: 'FUNDING_ASSET', label: '资金钱包明细', ok: true, recordCount: 1 },
  { channel: 'C2C', label: 'C2C 买卖币', ok: true, recordCount: 2 },
  { channel: 'DEPOSIT', label: '链上充币', ok: true, recordCount: 1 },
  { channel: 'WITHDRAW', label: '链上提币', ok: true, recordCount: 1 },
];

test('computes true all-wallet PnL from C2C CNY + deposits - withdrawals and reveals cross-wallet profit gap', () => {
  const records: ExternalCapitalFlowRecord[] = [
    {
      id: 'c2c-1',
      channel: 'C2C_BUY',
      direction: 'INFLOW',
      asset: 'USDT',
      amount: 3000,
      usdValue: 3000,
      fiatCurrency: 'CNY',
      fiatAmount: 21300,
      unitFiatPrice: 7.1,
      timestamp: 1790000000,
    },
    {
      id: 'c2c-2',
      channel: 'C2C_BUY',
      direction: 'INFLOW',
      asset: 'USDC',
      amount: 1500,
      usdValue: 1500,
      fiatCurrency: 'CNY',
      fiatAmount: 10650,
      unitFiatPrice: 7.1,
      timestamp: 1791000000,
    },
    {
      id: 'dep-1',
      channel: 'DEPOSIT',
      direction: 'INFLOW',
      asset: 'USDT',
      amount: 500,
      usdValue: 500,
      timestamp: 1792000000,
    },
    {
      id: 'wd-1',
      channel: 'WITHDRAW',
      direction: 'OUTFLOW',
      asset: 'USDT',
      amount: 600,
      usdValue: 600,
      timestamp: 1793000000,
    },
  ];

  // Net deposits = 3000 + 1500 + 500 - 600 = $4,400
  // All-wallet equity = Spot 200 + Portfolio Margin 4087 + Funding 150 = $4,437
  // True All-Wallet PnL = 4437 - 4400 = +$37 (even though Spot+Futures closed-loop trade ledger showed -$703!)
  // Cross-wallet gap = +37 - (-703) = +$740 (profits realized in Funding/Web3 wallet)
  const summary = computeAllWalletNetDepositSummary({
    coverageDays: 360,
    snapshotTotalEquityUsd: 4287,
    walletBalances: [
      { walletName: 'Spot', balanceUsd: 200 },
      { walletName: 'Portfolio Margin', balanceUsd: 4087 },
      { walletName: 'USDⓈ-M Futures', balanceUsd: 4087 }, // Overlapping sub-wallet must NOT be double-counted!
      { walletName: 'Funding', balanceUsd: 150 },
    ],
    fundingAssets: [{ asset: 'USDT', amount: 150, usdValue: 150 }],
    records,
    channelStatuses: okStatuses,
    tradeLedgerNetPnlUsd: -703,
  });

  assert.equal(summary.reconciled, true);
  assert.equal(summary.allWalletsEquityUsd, 4437);
  assert.equal(summary.fundingWalletUsd, 150);
  assert.equal(summary.totalInflowUsd, 5000);
  assert.equal(summary.totalOutflowUsd, 600);
  assert.equal(summary.netDepositUsd, 4400);
  assert.equal(summary.c2cBuyCny, 31950);
  assert.equal(summary.c2cSellCny, 0);
  assert.equal(summary.netC2cCny, 31950);
  assert.equal(summary.avgC2cCnyRate, 7.1);
  assert.equal(summary.trueAllWalletPnlUsd, 37);
  assert.equal(summary.crossWalletGapUsd, 740);

  const umRow = summary.walletBreakdown.find((w) => w.walletName === 'USDⓈ-M Futures');
  assert.equal(umRow?.includedInTotal, false);
});

test('deduplicates records by id and includes Funding assets missing from wallet/balance', () => {
  const rec: ExternalCapitalFlowRecord = {
    id: 'dup-1',
    channel: 'C2C_BUY',
    direction: 'INFLOW',
    asset: 'USDT',
    amount: 2000,
    usdValue: 2000,
    fiatCurrency: 'CNY',
    fiatAmount: 14200,
    timestamp: 1790000000,
  };
  const summary = computeAllWalletNetDepositSummary({
    coverageDays: 360,
    snapshotTotalEquityUsd: 1800,
    walletBalances: [
      { walletName: 'Spot', balanceUsd: 1800 },
      { walletName: 'Funding', balanceUsd: 0 },
    ],
    fundingAssets: [{ asset: 'NVDAB', amount: 2, usdValue: 300 }],
    records: [rec, rec],
    channelStatuses: okStatuses,
    tradeLedgerNetPnlUsd: -200,
  });

  assert.equal(summary.records.length, 1);
  assert.equal(summary.fundingWalletUsd, 300);
  assert.equal(summary.allWalletsEquityUsd, 2100);
  assert.equal(summary.netDepositUsd, 2000);
  assert.equal(summary.trueAllWalletPnlUsd, 100);
  assert.equal(summary.crossWalletGapUsd, 300);
});

test('does not fabricate trueAllWalletPnlUsd when external cashflow channels return no records', () => {
  const summary = computeAllWalletNetDepositSummary({
    coverageDays: 360,
    snapshotTotalEquityUsd: 4287,
    walletBalances: [{ walletName: 'Spot', balanceUsd: 4287 }],
    fundingAssets: [],
    records: [],
    channelStatuses: [
      { channel: 'C2C', label: 'C2C 买卖币', ok: false, recordCount: 0, errorNote: 'API 无权限' },
      { channel: 'DEPOSIT', label: '链上充币', ok: true, recordCount: 0 },
      { channel: 'WITHDRAW', label: '链上提币', ok: true, recordCount: 0 },
    ],
    tradeLedgerNetPnlUsd: -703,
  });

  assert.equal(summary.reconciled, false);
  assert.equal(summary.trueAllWalletPnlUsd, null);
  assert.equal(summary.crossWalletGapUsd, null);
});

test('anchors Spot + Cross Margin (PM) to live real-time snapshotTotalEquityUsd instead of stale SAPI PM summary', () => {
  const summary = computeAllWalletNetDepositSummary({
    coverageDays: 356,
    snapshotTotalEquityUsd: 4094.89,
    walletBalances: [
      { walletName: 'Spot', balanceUsd: 199.84 },
      { walletName: 'Cross Margin (PM)', balanceUsd: 4308.5 },
    ],
    fundingAssets: [],
    records: [
      {
        id: 'c2c-1',
        channel: 'C2C_BUY',
        direction: 'INFLOW',
        asset: 'USDT',
        amount: 4657.73,
        usdValue: 4657.73,
        fiatCurrency: 'CNY',
        fiatAmount: 31183,
        unitFiatPrice: 6.6948,
        timestamp: 1792890231,
      },
    ],
    channelStatuses: okStatuses,
    tradeLedgerNetPnlUsd: -894.09,
  });

  assert.equal(summary.allWalletsEquityUsd, 4094.89);
  assert.equal(summary.trueAllWalletPnlUsd, -562.84);
  assert.equal(summary.crossWalletGapUsd, 331.25);
});

