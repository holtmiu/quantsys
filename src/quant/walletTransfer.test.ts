import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPaperWalletTransfer,
  computeWalletAllocationSummary,
  validateWalletTransfer,
} from './walletTransfer';

test('validateWalletTransfer accepts valid USDT transfer and rejects negative/oversized/malformed inputs', () => {
  const ok = validateWalletTransfer({
    direction: 'MAIN_UMFUTURE',
    asset: 'usdt',
    amount: 500,
    sourceAvailable: 1200,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.normalizedAsset, 'USDT');
  assert.equal(ok.normalizedAmount, 500);

  const tooMuch = validateWalletTransfer({
    direction: 'MAIN_UMFUTURE',
    asset: 'USDT',
    amount: 1500,
    sourceAvailable: 1200,
  });
  assert.equal(tooMuch.valid, false);
  assert.match(tooMuch.error ?? '', /不足/);

  const badAmt = validateWalletTransfer({
    direction: 'UMFUTURE_MAIN',
    asset: 'USDT',
    amount: 0,
    sourceAvailable: 100,
  });
  assert.equal(badAmt.valid, false);

  const badAsset = validateWalletTransfer({
    direction: 'MAIN_UMFUTURE',
    asset: 'USD$T',
    amount: 10,
    sourceAvailable: 100,
  });
  assert.equal(badAsset.valid, false);
});

test('applyPaperWalletTransfer moves USDT accurately between Spot and Futures wallets in both directions', () => {
  const toFutures = applyPaperWalletTransfer({
    spotCashUsdt: 50000,
    futuresCashUsdt: 20000,
    direction: 'MAIN_UMFUTURE',
    asset: 'USDT',
    amount: 5000,
  });
  assert.equal(toFutures.ok, true);
  assert.equal(toFutures.nextSpotCashUsdt, 45000);
  assert.equal(toFutures.nextFuturesCashUsdt, 25000);

  const toSpot = applyPaperWalletTransfer({
    spotCashUsdt: toFutures.nextSpotCashUsdt,
    futuresCashUsdt: toFutures.nextFuturesCashUsdt,
    direction: 'UMFUTURE_MAIN',
    asset: 'USDT',
    amount: 10000,
  });
  assert.equal(toSpot.ok, true);
  assert.equal(toSpot.nextSpotCashUsdt, 55000);
  assert.equal(toSpot.nextFuturesCashUsdt, 15000);

  const rejectedFunding = applyPaperWalletTransfer({
    spotCashUsdt: 55000,
    futuresCashUsdt: 15000,
    direction: 'MAIN_FUNDING',
    asset: 'USDT',
    amount: 100,
  });
  assert.equal(rejectedFunding.ok, false);
});

test('computeWalletAllocationSummary produces non-negative percentages totaling ~100%', () => {
  const summary = computeWalletAllocationSummary({
    totalEquityUsd: 10000,
    spotAvailableUsd: 2500,
    futuresAvailableUsd: 1500,
    earnUsd: 1000,
  });
  assert.equal(summary.investedPositionsUsd, 5000);
  assert.equal(summary.spotSharePct, 25);
  assert.equal(summary.futuresSharePct, 15);
  assert.equal(summary.earnSharePct, 10);
  assert.equal(summary.investedSharePct, 50);
});
