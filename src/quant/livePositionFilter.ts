import type {
  LiveAccountSnapshot,
  VenueBalanceItem,
  VenuePositionItem,
} from './types.ts';

export const STABLE_OR_FIAT_ASSETS = new Set([
  'USDT',
  'USDC',
  'FDUSD',
  'BUSD',
  'USD',
  'DAI',
  'TUSD',
  'USDP',
  'EUR',
  'HKD',
  'CNY',
]);

/**
 * Simple Earn / Flexible Staking products (e.g. Binance LDUSDT, LDBTC, LDPEPE)
 * belong in the Account Assets / Earn view, NEVER in active Trading Positions.
 */
export function isEarnAssetBalance(bal: VenueBalanceItem): boolean {
  const upper = bal.asset.trim().toUpperCase();
  return (
    Boolean(bal.isEarn) ||
    bal.category === 'EARN' ||
    (upper.startsWith('LD') && upper.length > 2)
  );
}

/**
 * Cash & quote stablecoins (USDT, USDC, FDUSD, USD, etc.) are available funds,
 * not directional trading positions.
 */
export function isCashOrStableBalance(bal: VenueBalanceItem): boolean {
  if (isEarnAssetBalance(bal)) return false;
  const upper = bal.asset.trim().toUpperCase();
  return bal.category === 'CASH' || STABLE_OR_FIAT_ASSETS.has(upper);
}

/**
 * Returns true ONLY for real tradable Spot / Tokenized Stock / Equity holdings
 * above the dust threshold (default $1.00 USD). Strictly excludes Earn & Cash/Stablecoins.
 */
export function isLiveTradingPositionBalance(
  bal: VenueBalanceItem,
  minUsdValue = 1
): boolean {
  if (isEarnAssetBalance(bal)) return false;
  if (isCashOrStableBalance(bal)) return false;
  const totalQty = (bal.free ?? 0) + (bal.locked ?? 0);
  if (!Number.isFinite(totalQty) || totalQty <= 0) return false;
  if (bal.usdValue !== undefined && Number.isFinite(bal.usdValue) && bal.usdValue < minUsdValue) {
    return false;
  }
  return true;
}

export interface PartitionedLiveHoldings {
  spotAndStockPositions: VenueBalanceItem[];
  futuresPositions: VenuePositionItem[];
  brokerEquityPositions: VenuePositionItem[];
  earnBalances: VenueBalanceItem[];
  earnTotalUsd: number;
  cashBalances: VenueBalanceItem[];
  dustSpotBalances: VenueBalanceItem[];
  totalTradingPositionCount: number;
}

export function partitionLiveAccountHoldings(
  snapshot: LiveAccountSnapshot | null,
  minUsdValue = 1
): PartitionedLiveHoldings {
  if (!snapshot || !snapshot.ok) {
    return {
      spotAndStockPositions: [],
      futuresPositions: [],
      brokerEquityPositions: [],
      earnBalances: [],
      earnTotalUsd: 0,
      cashBalances: [],
      dustSpotBalances: [],
      totalTradingPositionCount: 0,
    };
  }

  const spotAndStockPositions: VenueBalanceItem[] = [];
  const earnBalances: VenueBalanceItem[] = [];
  const cashBalances: VenueBalanceItem[] = [];
  const dustSpotBalances: VenueBalanceItem[] = [];

  for (const bal of snapshot.balances ?? []) {
    const totalQty = (bal.free ?? 0) + (bal.locked ?? 0);
    if (!Number.isFinite(totalQty) || totalQty <= 0) continue;

    if (isEarnAssetBalance(bal)) {
      earnBalances.push(bal);
    } else if (isCashOrStableBalance(bal)) {
      cashBalances.push(bal);
    } else if (
      bal.usdValue !== undefined &&
      Number.isFinite(bal.usdValue) &&
      bal.usdValue < minUsdValue
    ) {
      dustSpotBalances.push(bal);
    } else {
      spotAndStockPositions.push(bal);
    }
  }

  const balanceAssets = new Set<string>();
  for (const bal of snapshot.balances ?? []) {
    const upper = bal.asset.trim().toUpperCase();
    if (!upper) continue;
    balanceAssets.add(upper);
  }

  const activePositions = (snapshot.positions ?? []).filter(
    (p) => Number.isFinite(p.quantity) && Math.abs(p.quantity) > 0
  );
  const futuresPositions = activePositions.filter((p) => p.marketType === 'FUTURES');
  const brokerEquityPositions = activePositions.filter((p) => {
    if (p.marketType === 'FUTURES') return false;
    const rawSym = p.symbol.trim().toUpperCase();
    const baseAsset = rawSym.split('/')[0].trim();
    if (balanceAssets.has(rawSym) || balanceAssets.has(baseAsset)) {
      return false;
    }
    if (baseAsset.startsWith('LD') && baseAsset.length > 2) {
      return false;
    }
    return true;
  });

  const earnTotalUsd = earnBalances.reduce(
    (sum, item) => sum + (Number.isFinite(item.usdValue ?? 0) ? (item.usdValue ?? 0) : 0),
    0
  );

  return {
    spotAndStockPositions,
    futuresPositions,
    brokerEquityPositions,
    earnBalances,
    earnTotalUsd: Number(earnTotalUsd.toFixed(2)),
    cashBalances,
    dustSpotBalances,
    totalTradingPositionCount:
      spotAndStockPositions.length + futuresPositions.length + brokerEquityPositions.length,
  };
}
