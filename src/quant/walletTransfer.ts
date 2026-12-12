import type { WalletTransferDirection } from './types';

export interface TransferDirectionMeta {
  id: WalletTransferDirection;
  fromLabel: string;
  toLabel: string;
  shortLabel: string;
  reverse: WalletTransferDirection;
  paperSupported: boolean;
}

export const TRANSFER_DIRECTION_META: Record<WalletTransferDirection, TransferDirectionMeta> = {
  MAIN_UMFUTURE: {
    id: 'MAIN_UMFUTURE',
    fromLabel: '现货钱包 (Spot)',
    toLabel: 'U本位合约钱包 (USD-M)',
    shortLabel: '现货 → U本位合约',
    reverse: 'UMFUTURE_MAIN',
    paperSupported: true,
  },
  UMFUTURE_MAIN: {
    id: 'UMFUTURE_MAIN',
    fromLabel: 'U本位合约钱包 (USD-M)',
    toLabel: '现货钱包 (Spot)',
    shortLabel: 'U本位合约 → 现货',
    reverse: 'MAIN_UMFUTURE',
    paperSupported: true,
  },
  MAIN_PORTFOLIO_MARGIN: {
    id: 'MAIN_PORTFOLIO_MARGIN',
    fromLabel: '现货钱包 (Spot)',
    toLabel: '统一账户 (Portfolio Margin)',
    shortLabel: '现货 → 统一账户',
    reverse: 'PORTFOLIO_MARGIN_MAIN',
    paperSupported: false,
  },
  PORTFOLIO_MARGIN_MAIN: {
    id: 'PORTFOLIO_MARGIN_MAIN',
    fromLabel: '统一账户 (Portfolio Margin)',
    toLabel: '现货钱包 (Spot)',
    shortLabel: '统一账户 → 现货',
    reverse: 'MAIN_PORTFOLIO_MARGIN',
    paperSupported: false,
  },
  MAIN_FUNDING: {
    id: 'MAIN_FUNDING',
    fromLabel: '现货钱包 (Spot)',
    toLabel: '资金账户 (Funding)',
    shortLabel: '现货 → 资金账户',
    reverse: 'FUNDING_MAIN',
    paperSupported: false,
  },
  FUNDING_MAIN: {
    id: 'FUNDING_MAIN',
    fromLabel: '资金账户 (Funding)',
    toLabel: '现货钱包 (Spot)',
    shortLabel: '资金账户 → 现货',
    reverse: 'MAIN_FUNDING',
    paperSupported: false,
  },
};

export const VALID_TRANSFER_DIRECTIONS = new Set<WalletTransferDirection>([
  'MAIN_UMFUTURE',
  'UMFUTURE_MAIN',
  'MAIN_PORTFOLIO_MARGIN',
  'PORTFOLIO_MARGIN_MAIN',
  'MAIN_FUNDING',
  'FUNDING_MAIN',
]);

export const TRANSFER_ASSET_RE = /^[A-Z0-9]{2,12}$/;

export interface ValidateTransferInput {
  direction: WalletTransferDirection;
  asset: string;
  amount: number;
  sourceAvailable: number;
  maxAmount?: number;
}

export interface ValidateTransferResult {
  valid: boolean;
  normalizedAsset: string;
  normalizedAmount: number;
  error?: string;
}

export function validateWalletTransfer(input: ValidateTransferInput): ValidateTransferResult {
  const normalizedAsset = String(input.asset ?? '').trim().toUpperCase();
  if (!VALID_TRANSFER_DIRECTIONS.has(input.direction)) {
    return {
      valid: false,
      normalizedAsset,
      normalizedAmount: 0,
      error: '不支持的账户划转方向。',
    };
  }
  if (!TRANSFER_ASSET_RE.test(normalizedAsset)) {
    return {
      valid: false,
      normalizedAsset,
      normalizedAmount: 0,
      error: '无效的划转币种代码（仅支持 2-12 位大写字母或数字，例如 USDT / USDC / BTC）。',
    };
  }
  const rawAmt = Number(input.amount);
  if (!Number.isFinite(rawAmt) || rawAmt <= 0) {
    return {
      valid: false,
      normalizedAsset,
      normalizedAmount: 0,
      error: '划转金额必须为大于 0 的有效数字。',
    };
  }
  const normalizedAmount = Number(rawAmt.toFixed(6));
  if (normalizedAmount <= 0) {
    return {
      valid: false,
      normalizedAsset,
      normalizedAmount: 0,
      error: '划转金额过小，请至少输入 0.000001。',
    };
  }
  if (input.maxAmount !== undefined && normalizedAmount > input.maxAmount) {
    return {
      valid: false,
      normalizedAsset,
      normalizedAmount,
      error: `单笔划转上限为 ${input.maxAmount.toLocaleString('en-US')} ${normalizedAsset}，请分批操作。`,
    };
  }
  const avail = Number.isFinite(input.sourceAvailable) ? Math.max(0, input.sourceAvailable) : 0;
  if (normalizedAmount > avail + 1e-6) {
    const meta = TRANSFER_DIRECTION_META[input.direction];
    return {
      valid: false,
      normalizedAsset,
      normalizedAmount,
      error: `${meta.fromLabel}可用 ${normalizedAsset} 不足：当前仅 ${avail.toFixed(2)} ${normalizedAsset}。`,
    };
  }

  return {
    valid: true,
    normalizedAsset,
    normalizedAmount,
  };
}

export interface PaperTransferResult {
  ok: boolean;
  nextSpotCashUsdt: number;
  nextFuturesCashUsdt: number;
  transferredAmount: number;
  message: string;
}

export function applyPaperWalletTransfer(params: {
  spotCashUsdt: number;
  futuresCashUsdt: number;
  direction: WalletTransferDirection;
  asset: string;
  amount: number;
}): PaperTransferResult {
  const { spotCashUsdt, futuresCashUsdt, direction, asset, amount } = params;
  const meta = TRANSFER_DIRECTION_META[direction];
  if (!meta?.paperSupported) {
    return {
      ok: false,
      nextSpotCashUsdt: spotCashUsdt,
      nextFuturesCashUsdt: futuresCashUsdt,
      transferredAmount: 0,
      message: '模拟账户仅支持「现货钱包 ⇄ U本位合约钱包」划转，请切换实盘模式进行资金账户划转。',
    };
  }
  const upperAsset = String(asset ?? '').trim().toUpperCase();
  if (upperAsset !== 'USDT') {
    return {
      ok: false,
      nextSpotCashUsdt: spotCashUsdt,
      nextFuturesCashUsdt: futuresCashUsdt,
      transferredAmount: 0,
      message: '模拟保证金账户目前仅支持 USDT 在现货与合约之间划转。',
    };
  }

  const sourceAvailable = direction === 'MAIN_UMFUTURE' ? spotCashUsdt : futuresCashUsdt;
  const check = validateWalletTransfer({
    direction,
    asset: upperAsset,
    amount,
    sourceAvailable,
  });
  if (!check.valid) {
    return {
      ok: false,
      nextSpotCashUsdt: spotCashUsdt,
      nextFuturesCashUsdt: futuresCashUsdt,
      transferredAmount: 0,
      message: check.error ?? '划转校验失败。',
    };
  }

  const amt = check.normalizedAmount;
  if (direction === 'MAIN_UMFUTURE') {
    const nextSpot = Number(Math.max(0, spotCashUsdt - amt).toFixed(2));
    const nextFutures = Number((futuresCashUsdt + amt).toFixed(2));
    return {
      ok: true,
      nextSpotCashUsdt: nextSpot,
      nextFuturesCashUsdt: nextFutures,
      transferredAmount: amt,
      message: `[模拟划转成功] 已从现货钱包划转 ${amt.toFixed(2)} USDT 至 U本位合约钱包。`,
    };
  }

  const nextFutures = Number(Math.max(0, futuresCashUsdt - amt).toFixed(2));
  const nextSpot = Number((spotCashUsdt + amt).toFixed(2));
  return {
    ok: true,
    nextSpotCashUsdt: nextSpot,
    nextFuturesCashUsdt: nextFutures,
    transferredAmount: amt,
    message: `[模拟划转成功] 已从 U本位合约钱包划转 ${amt.toFixed(2)} USDT 至现货钱包。`,
  };
}

export interface WalletAllocationSummary {
  totalUsd: number;
  spotAvailableUsd: number;
  futuresAvailableUsd: number;
  earnUsd: number;
  investedPositionsUsd: number;
  spotSharePct: number;
  futuresSharePct: number;
  earnSharePct: number;
  investedSharePct: number;
}

export function computeWalletAllocationSummary(params: {
  totalEquityUsd: number;
  spotAvailableUsd: number;
  futuresAvailableUsd: number;
  earnUsd?: number;
}): WalletAllocationSummary {
  const totalUsd = Math.max(0, Number.isFinite(params.totalEquityUsd) ? params.totalEquityUsd : 0);
  const spotAvailableUsd = Math.max(0, Number.isFinite(params.spotAvailableUsd) ? params.spotAvailableUsd : 0);
  const futuresAvailableUsd = Math.max(
    0,
    Number.isFinite(params.futuresAvailableUsd) ? params.futuresAvailableUsd : 0
  );
  const earnUsd = Math.max(0, Number.isFinite(params.earnUsd ?? 0) ? (params.earnUsd ?? 0) : 0);
  const investedPositionsUsd = Math.max(
    0,
    Number((totalUsd - spotAvailableUsd - futuresAvailableUsd - earnUsd).toFixed(2))
  );
  const denom = Math.max(totalUsd, spotAvailableUsd + futuresAvailableUsd + earnUsd + investedPositionsUsd, 1e-6);

  return {
    totalUsd: Number(totalUsd.toFixed(2)),
    spotAvailableUsd: Number(spotAvailableUsd.toFixed(2)),
    futuresAvailableUsd: Number(futuresAvailableUsd.toFixed(2)),
    earnUsd: Number(earnUsd.toFixed(2)),
    investedPositionsUsd,
    spotSharePct: Number(((spotAvailableUsd / denom) * 100).toFixed(1)),
    futuresSharePct: Number(((futuresAvailableUsd / denom) * 100).toFixed(1)),
    earnSharePct: Number(((earnUsd / denom) * 100).toFixed(1)),
    investedSharePct: Number(((investedPositionsUsd / denom) * 100).toFixed(1)),
  };
}
