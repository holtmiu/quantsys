import type {
  AllWalletNetDepositSummary,
  ExternalCapitalFlowRecord,
  ExternalFlowChannelStatus,
  FundingAssetHoldingItem,
  WalletBalanceBreakdownItem,
} from './types.ts';

export interface RawWalletBalanceEntry {
  walletName: string;
  balanceUsd: number;
  activate?: boolean;
}

export interface ComputeAllWalletNetDepositInput {
  coverageDays: number;
  snapshotTotalEquityUsd: number;
  walletBalances: RawWalletBalanceEntry[];
  fundingAssets: FundingAssetHoldingItem[];
  records: ExternalCapitalFlowRecord[];
  channelStatuses: ExternalFlowChannelStatus[];
  tradeLedgerNetPnlUsd: number;
}

const r2 = (v: number): number => (Number.isFinite(v) ? Number(v.toFixed(2)) : 0);

function isPortfolioMarginWallet(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    lower.includes('portfolio') ||
    lower.includes('unified') ||
    lower.includes('(pm)') ||
    lower.endsWith(' pm')
  );
}

function isSpotWallet(name: string): boolean {
  return name.trim().toLowerCase() === 'spot';
}

function isSubMarginOrFuturesWallet(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    (lower.includes('usd') && lower.includes('future')) ||
    (lower.includes('coin') && lower.includes('future')) ||
    lower.includes('cross margin')
  );
}

function isFundingWallet(name: string): boolean {
  return name.trim().toLowerCase().includes('funding');
}

function isEarnWallet(name: string): boolean {
  return name.trim().toLowerCase().includes('earn');
}

/**
 * Pure all-wallet Net-Deposit reconciliation engine.
 *
 * Computes:
 *   True All-Wallet PnL = Current All-Wallet Equity - Historical Net External Deposits
 *
 * Strictly excludes internal transfers (MAIN_FUNDING, MAIN_PORTFOLIO_MARGIN, etc.)
 * because internal movements between wallets never change total account principal.
 * Captures all cross-wallet profits/losses (including Funding / Web3 / Alpha / unmatched sales)
 * that Spot-only trade history cannot observe.
 */
export function computeAllWalletNetDepositSummary(
  input: ComputeAllWalletNetDepositInput
): AllWalletNetDepositSummary {
  const notes: string[] = [];
  const fundingAssetsSumUsd = input.fundingAssets.reduce(
    (sum, item) => sum + (Number.isFinite(item.usdValue) && item.usdValue > 0 ? item.usdValue : 0),
    0
  );

  // 1. Reconcile all-wallet balances without double-counting or using stale SAPI PM estimates.
  // Binance's /sapi/v1/asset/wallet/balance can lag real-time /papi/v1/account actualEquity on
  // "Cross Margin (PM)" accounts (or report gross collateral before negative USDC / unsettled PnL).
  // Therefore, when live real-time snapshotTotalEquityUsd (Spot + PAPI/FAPI) is available,
  // anchor Spot + PM/Futures to that exact real-time figure and add ONLY genuinely separate
  // wallets (Funding, Earn, Isolated Margin, Options, Trading Bots, Copy Trading, etc.).
  const positiveWallets = input.walletBalances.filter(
    (w) => Number.isFinite(w.balanceUsd) && w.balanceUsd > 0.005
  );
  const liveSnapshotEq =
    Number.isFinite(input.snapshotTotalEquityUsd) && input.snapshotTotalEquityUsd > 0
      ? input.snapshotTotalEquityUsd
      : 0;

  const walletBreakdown: WalletBalanceBreakdownItem[] = [];
  let walletFundingUsd = 0;
  let earnWalletUsd = 0;
  let extraSeparateWalletsUsd = 0;
  let sapiAllSumUsd = 0;
  const hasPortfolioMargin = positiveWallets.some((w) => isPortfolioMarginWallet(w.walletName));

  if (liveSnapshotEq > 0) {
    walletBreakdown.push({
      walletName: '现货 + 统一账户 / 合约（实时净值）',
      balanceUsd: r2(liveSnapshotEq),
      includedInTotal: true,
    });
  }

  for (const w of positiveWallets) {
    const isSpotOrPmOrFut =
      isSpotWallet(w.walletName) ||
      isPortfolioMarginWallet(w.walletName) ||
      isSubMarginOrFuturesWallet(w.walletName);

    if (isFundingWallet(w.walletName)) {
      walletFundingUsd += w.balanceUsd;
    }
    if (isEarnWallet(w.walletName)) {
      earnWalletUsd += w.balanceUsd;
    }

    if (liveSnapshotEq > 0) {
      if (isSpotOrPmOrFut) {
        walletBreakdown.push({
          walletName: w.walletName,
          balanceUsd: r2(w.balanceUsd),
          includedInTotal: false,
          note: '已由实时现货与统一账户净值精准计入',
        });
      } else {
        extraSeparateWalletsUsd += w.balanceUsd;
        walletBreakdown.push({
          walletName: w.walletName,
          balanceUsd: r2(w.balanceUsd),
          includedInTotal: true,
        });
      }
    } else {
      let included = true;
      let note: string | undefined;
      if (hasPortfolioMargin && !isPortfolioMarginWallet(w.walletName) && isSubMarginOrFuturesWallet(w.walletName)) {
        included = false;
        note = '已计入统一账户（Portfolio Margin），避免重复统计';
      }
      walletBreakdown.push({
        walletName: w.walletName,
        balanceUsd: r2(w.balanceUsd),
        includedInTotal: included,
        note,
      });
      if (included) {
        sapiAllSumUsd += w.balanceUsd;
      }
    }
  }

  // If get-funding-asset reports more valued holdings than wallet/balance's Funding line
  // (e.g. tokenized equities or assets omitted by BTC-quoted summary), add only the positive delta.
  const effectiveFundingUsd = Math.max(walletFundingUsd, fundingAssetsSumUsd);
  const fundingDeltaUsd = Math.max(0, fundingAssetsSumUsd - walletFundingUsd);
  if (fundingDeltaUsd > 0.5) {
    if (walletFundingUsd <= 0.005) {
      walletBreakdown.push({
        walletName: 'Funding (明细重估)',
        balanceUsd: r2(fundingAssetsSumUsd),
        includedInTotal: true,
        note: '来自资金账户持仓明细',
      });
    }
    extraSeparateWalletsUsd += fundingDeltaUsd;
    sapiAllSumUsd += fundingDeltaUsd;
  }

  const allWalletsEquityUsd =
    liveSnapshotEq > 0 ? liveSnapshotEq + extraSeparateWalletsUsd : sapiAllSumUsd;

  // 2. Deduplicate and sum external capital flows
  const seenIds = new Set<string>();
  const dedupedRecords: ExternalCapitalFlowRecord[] = [];
  for (const rec of input.records) {
    if (!rec.id || seenIds.has(rec.id)) continue;
    if (!Number.isFinite(rec.usdValue) || rec.usdValue <= 0) continue;
    seenIds.add(rec.id);
    dedupedRecords.push({
      ...rec,
      amount: Number(rec.amount.toFixed(8)),
      usdValue: r2(rec.usdValue),
      fiatAmount: rec.fiatAmount !== undefined ? r2(rec.fiatAmount) : undefined,
      unitFiatPrice: rec.unitFiatPrice !== undefined ? Number(rec.unitFiatPrice.toFixed(4)) : undefined,
    });
  }
  dedupedRecords.sort((a, b) => b.timestamp - a.timestamp);

  let totalInflowUsd = 0;
  let totalOutflowUsd = 0;
  let c2cBuyCny = 0;
  let c2cSellCny = 0;
  let c2cCnyNotionalUsd = 0;
  let c2cCnyNotionalFiat = 0;
  let earliestFlowTime: number | null = null;

  for (const rec of dedupedRecords) {
    if (rec.direction === 'INFLOW') {
      totalInflowUsd += rec.usdValue;
    } else {
      totalOutflowUsd += rec.usdValue;
    }
    if (
      (rec.channel === 'C2C_BUY' || rec.channel === 'C2C_SELL') &&
      rec.fiatCurrency?.toUpperCase() === 'CNY' &&
      rec.fiatAmount &&
      rec.fiatAmount > 0
    ) {
      if (rec.channel === 'C2C_BUY') {
        c2cBuyCny += rec.fiatAmount;
      } else {
        c2cSellCny += rec.fiatAmount;
      }
      c2cCnyNotionalUsd += rec.usdValue;
      c2cCnyNotionalFiat += rec.fiatAmount;
    }
    if (rec.timestamp > 0 && (earliestFlowTime === null || rec.timestamp < earliestFlowTime)) {
      earliestFlowTime = rec.timestamp;
    }
  }

  const netDepositUsd = totalInflowUsd - totalOutflowUsd;
  const netC2cCny = c2cBuyCny - c2cSellCny;
  const avgC2cCnyRate =
    c2cCnyNotionalUsd > 1 && c2cCnyNotionalFiat > 1
      ? Number((c2cCnyNotionalFiat / c2cCnyNotionalUsd).toFixed(4))
      : null;

  // 3. Evaluate channel completeness honestly
  const statusByChannel = new Map(input.channelStatuses.map((s) => [s.channel, s]));
  const c2cStatus = statusByChannel.get('C2C');
  const depStatus = statusByChannel.get('DEPOSIT');
  const wdStatus = statusByChannel.get('WITHDRAW');
  const failedChannels = input.channelStatuses.filter((s) => !s.ok);

  const coreOk = Boolean(depStatus?.ok) && Boolean(wdStatus?.ok) && (c2cStatus?.ok ?? true);
  const anyFlowChannelOk = Boolean(depStatus?.ok || wdStatus?.ok || c2cStatus?.ok);
  const hasExternalFlows = dedupedRecords.length > 0;

  // Compute true all-wallet PnL whenever we have observed real external cashflows
  // (or when all core channels succeeded cleanly).
  const canComputeTruePnl = hasExternalFlows && anyFlowChannelOk;
  const reconciled = coreOk && hasExternalFlows;

  const trueAllWalletPnlUsd = canComputeTruePnl ? r2(allWalletsEquityUsd - netDepositUsd) : null;
  const crossWalletGapUsd =
    trueAllWalletPnlUsd !== null && Number.isFinite(input.tradeLedgerNetPnlUsd)
      ? r2(trueAllWalletPnlUsd - input.tradeLedgerNetPnlUsd)
      : null;
  const trueAllWalletRoiPct =
    trueAllWalletPnlUsd !== null && netDepositUsd > 1
      ? r2((trueAllWalletPnlUsd / netDepositUsd) * 100)
      : null;

  if (reconciled) {
    notes.push(
      `已按「当前全钱包总资产 − 近 ${input.coverageDays} 天外部净入金（C2C + 链上充提 + 法币/Pay）」精确对账，自动消除内部划转与资金/链上钱包盲区。`
    );
  } else if (canComputeTruePnl) {
    const failedLabels = failedChannels.map((f) => f.label).join('、');
    notes.push(
      `已基于可读取的外部资金流水估算全钱包净盈亏，但部分通道未返回（${failedLabels}），请对照币安 App 确认是否有额外入金或提现。`
    );
  } else {
    notes.push(
      '当前 API 密钥未读取到近 360 天内的 C2C / 链上充提记录（可能为更早入金或 API 权限限制），暂无法按净入金口径反推全钱包总盈亏。'
    );
  }

  if (effectiveFundingUsd > 1) {
    notes.push(
      `检测到资金钱包（Funding）仍有 $${r2(effectiveFundingUsd).toLocaleString('en-US', { minimumFractionDigits: 2 })} 资产，已自动计入全钱包总资产。`
    );
  }

  return {
    available: input.channelStatuses.length > 0,
    reconciled,
    coverageDays: input.coverageDays,
    allWalletsEquityUsd: r2(allWalletsEquityUsd),
    fundingWalletUsd: r2(effectiveFundingUsd),
    earnWalletUsd: r2(earnWalletUsd),
    walletBreakdown,
    fundingAssets: input.fundingAssets
      .filter((a) => Number.isFinite(a.amount) && a.amount > 1e-8)
      .sort((a, b) => b.usdValue - a.usdValue),
    totalInflowUsd: r2(totalInflowUsd),
    totalOutflowUsd: r2(totalOutflowUsd),
    netDepositUsd: r2(netDepositUsd),
    c2cBuyCny: r2(c2cBuyCny),
    c2cSellCny: r2(c2cSellCny),
    netC2cCny: r2(netC2cCny),
    avgC2cCnyRate,
    trueAllWalletPnlUsd,
    crossWalletGapUsd,
    trueAllWalletRoiPct,
    earliestFlowTime,
    records: dedupedRecords,
    channelStatuses: input.channelStatuses,
    notes,
  };
}
