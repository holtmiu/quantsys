import type { MarketType, SymbolId } from './types.ts';

export type OrderBookRawLevel = [number, number]; // [price, quantity]

export interface LiveOrderBookResponse {
  supported: boolean;
  symbol: SymbolId;
  marketType: MarketType;
  venue: string;
  source: 'live-binance-spot' | 'live-binance-futures' | 'live-okx' | 'live-bybit' | 'unsupported';
  lastUpdateId: number | null;
  updatedAtMs: number;
  bids: OrderBookRawLevel[];
  asks: OrderBookRawLevel[];
  reason?: string;
}

export interface AggregatedOrderBookLevel {
  price: number;
  quantity: number;
  notionalUsd: number;
  cumulativeQty: number;
  cumulativeNotionalUsd: number;
  /** 0..1 ratio against max cumulative notional in the displayed side (for depth bar width) */
  depthRatio: number;
  /** True when resting notional is significantly larger than median nearby liquidity */
  isWhaleWall: boolean;
  /** Change in quantity compared to previous snapshot at the same aggregated price bucket */
  deltaQty: number;
  /** 'ADD' = new resting size added, 'PULL' = resting size reduced/eaten, 'FLAT' = unchanged */
  deltaState: 'ADD' | 'PULL' | 'FLAT';
}

export interface LiquidityWall {
  side: 'BID' | 'ASK';
  price: number;
  quantity: number;
  notionalUsd: number;
  distancePct: number;
  multipleOfMedian: number;
}

export type OrderBookBias =
  | 'STRONG_BUY_PRESSURE'
  | 'MILD_BUY_PRESSURE'
  | 'BALANCED'
  | 'MILD_SELL_PRESSURE'
  | 'STRONG_SELL_PRESSURE';

export interface OrderBookMicrostructure {
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  spreadAbs: number;
  spreadBps: number;
  /** Order Book Imbalance on top 5 levels: -1 (pure ask) .. +1 (pure bid) */
  obiTop5: number;
  /** Order Book Imbalance on top 20 levels: -1 (pure ask) .. +1 (pure bid) */
  obiTop20: number;
  /** Bid share % within displayed depth (0..100) */
  bidSharePct: number;
  askSharePct: number;
  totalBidNotionalUsd: number;
  totalAskNotionalUsd: number;
  /** Band notional within +-0.25% of midPrice */
  nearBand25BidUsd: number;
  nearBand25AskUsd: number;
  /** Band notional within +-0.5% of midPrice */
  nearBandBidUsd: number;
  nearBandAskUsd: number;
  /** Actual percentage price span covered by fetched raw depth on each side */
  coveredBidRangePct: number;
  coveredAskRangePct: number;
  /** Dynamic resting-order net flow delta vs previous snapshot (USD) */
  bidFlowDeltaUsd: number;
  askFlowDeltaUsd: number;
  netFlowDeltaUsd: number;
  bidWalls: LiquidityWall[];
  askWalls: LiquidityWall[];
  bias: OrderBookBias;
  biasLabel: string;
  summary: string;
  caution: string;
}

export interface ProcessedOrderBook {
  tickSize: number;
  tickDecimals: number;
  asks: AggregatedOrderBookLevel[]; // sorted highest price -> lowest (best ask at bottom, classic ladder)
  bids: AggregatedOrderBookLevel[]; // sorted highest price (best bid at top) -> lowest
  analysis: OrderBookMicrostructure | null;
}

export interface OrderBookKeyLevel {
  price: number;
  label: string;
  kind: 'ENTRY' | 'SL' | 'TP' | 'LEVEL';
}

export type WallPersistenceStatus =
  | 'VERIFIED_STICKY'
  | 'THICKENING'
  | 'ABSORBING'
  | 'FLASH_UNVERIFIED';

export interface PersistentLiquidityWall extends LiquidityWall {
  key: string;
  firstSeenMs: number;
  lastSeenMs: number;
  durationSec: number;
  consecutivePolls: number;
  initialNotionalUsd: number;
  changePct: number;
  status: WallPersistenceStatus;
  statusLabel: string;
  nearKeyLevel?: OrderBookKeyLevel | null;
}

export interface PulledWallEvent {
  side: 'BID' | 'ASK';
  price: number;
  lastNotionalUsd: number;
  heldDurationSec: number;
  pulledAtMs: number;
}

export type StableBookRegime =
  | 'WARMING_UP'
  | 'BUY_DOMINANT'
  | 'SELL_DOMINANT'
  | 'BALANCED'
  | 'NOISY_CHOP';

export type PressureTrend = 'WARMING_UP' | 'BUY_BUILDING' | 'SELL_BUILDING' | 'STEADY';

export interface OrderBookHistoryState {
  tickSize: number;
  sampleCount: number;
  smoothedObi: number;
  smoothedBidSharePct: number;
  rawObiWindow: number[];
  stableRegime: StableBookRegime;
  trackedWalls: Record<
    string,
    {
      side: 'BID' | 'ASK';
      price: number;
      firstSeenMs: number;
      lastSeenMs: number;
      consecutivePolls: number;
      initialNotionalUsd: number;
      lastNotionalUsd: number;
    }
  >;
  recentPulledWalls: PulledWallEvent[];
}

export interface StabilizedOrderBookInsight {
  sampleCount: number;
  smoothedObi: number;
  smoothedBidSharePct: number;
  smoothedAskSharePct: number;
  regime: StableBookRegime;
  regimeLabel: string;
  pressureTrend: PressureTrend;
  pressureTrendLabel: string;
  isNoisy: boolean;
  flipRate: number;
  topBidWall: PersistentLiquidityWall | null;
  topAskWall: PersistentLiquidityWall | null;
  wallByKey: Record<string, PersistentLiquidityWall>;
  recentPulledWalls: PulledWallEvent[];
  actionableReadout: string;
}

function roundToDecimals(value: number, decimals: number): number {
  const factor = Math.pow(10, Math.max(0, Math.min(8, decimals)));
  return Math.round(value * factor) / factor;
}

export function countTickDecimals(tickSize: number): number {
  if (!Number.isFinite(tickSize) || tickSize <= 0) return 2;
  if (tickSize >= 1) return 0;
  const s = tickSize.toFixed(8).replace(/0+$/, '');
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

/**
 * Generates sensible tick-size grouping presets based on current price and symbol precision,
 * spanning both fine micro ticks and coarse structural liquidity buckets.
 */
export function buildTickSizeOptions(referencePrice: number, precision: number): number[] {
  const safePrecision = Math.max(0, Math.min(6, Math.floor(precision)));
  const minStep = Math.pow(10, -safePrecision);

  if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
    return [minStep, minStep * 5, minStep * 10, minStep * 50];
  }

  let candidates: number[];
  if (referencePrice >= 20000) {
    candidates = [1, 5, 10, 25, 50, 100];
  } else if (referencePrice >= 2000) {
    candidates = [0.5, 1, 2, 5, 10, 25];
  } else if (referencePrice >= 500) {
    candidates = [0.1, 0.5, 1, 2, 5, 10];
  } else if (referencePrice >= 50) {
    candidates = [0.05, 0.1, 0.25, 0.5, 1, 2];
  } else if (referencePrice >= 5) {
    candidates = [0.01, 0.02, 0.05, 0.1, 0.25];
  } else if (referencePrice >= 0.5) {
    candidates = [0.001, 0.002, 0.005, 0.01, 0.025];
  } else {
    const base = Math.max(minStep, 0.0001);
    candidates = [
      base,
      roundToDecimals(base * 5, safePrecision),
      roundToDecimals(base * 10, safePrecision),
      roundToDecimals(base * 25, safePrecision),
      roundToDecimals(base * 50, safePrecision),
    ];
  }

  const unique: number[] = [];
  for (const rawC of candidates) {
    const c = Math.max(minStep, roundToDecimals(rawC, safePrecision));
    if (!Number.isFinite(c) || c <= 0) continue;
    if (!unique.some((u) => Math.abs(u - c) <= 1e-10)) {
      unique.push(c);
    }
  }
  return unique.sort((a, b) => a - b);
}

/**
 * Picks a calm, structural default tick bucket (~3-4 bps of price) so the ladder shows
 * genuine resting liquidity zones instead of flickering on every micro-tick.
 */
export function pickDefaultStructuralTickSize(
  referencePrice: number,
  tickOptions: number[]
): number {
  if (tickOptions.length === 0) return 0.1;
  if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
    return tickOptions[Math.min(2, tickOptions.length - 1)];
  }
  const targetStep = referencePrice * 0.00032; // ~3.2 bps per bucket
  let best = tickOptions[0];
  let bestDist = Math.abs(Math.log(best / targetStep));
  for (const opt of tickOptions) {
    const dist = Math.abs(Math.log(opt / targetStep));
    if (dist < bestDist) {
      bestDist = dist;
      best = opt;
    }
  }
  return best;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function formatCompactUsd(usd: number): string {
  const abs = Math.abs(usd);
  if (abs >= 1_000_000) return `$${(usd / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(usd / 1_000).toFixed(1)}K`;
  return `$${usd.toFixed(0)}`;
}

function aggregateSide(
  rawLevels: OrderBookRawLevel[],
  side: 'BID' | 'ASK',
  tickSize: number,
  tickDecimals: number,
  maxLevels: number,
  prevQtyByBucket?: Map<string, number>
): AggregatedOrderBookLevel[] {
  const bucketMap = new Map<string, { price: number; qty: number; notional: number }>();

  for (const level of rawLevels) {
    const price = Number(level[0]);
    const qty = Number(level[1]);
    if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty <= 0) continue;

    // Bids floor to nearest tick; Asks ceil to nearest tick so spread never inverts on aggregation
    const bucketIdx =
      side === 'BID'
        ? Math.floor(price / tickSize + 1e-9)
        : Math.ceil(price / tickSize - 1e-9);
    const bucketPrice = roundToDecimals(bucketIdx * tickSize, tickDecimals);
    const key = bucketPrice.toFixed(tickDecimals);

    const prev = bucketMap.get(key);
    if (prev) {
      prev.qty += qty;
      prev.notional += price * qty;
    } else {
      bucketMap.set(key, { price: bucketPrice, qty, notional: price * qty });
    }
  }

  // Sort from best price outward first (bids descending, asks ascending)
  const ordered = [...bucketMap.values()].sort((a, b) =>
    side === 'BID' ? b.price - a.price : a.price - b.price
  );

  const sliced = ordered.slice(0, Math.max(1, maxLevels));
  const medNotional = median(sliced.map((l) => l.notional));
  const wallThreshold = Math.max(medNotional * 2.1, 15_000);

  let cumQty = 0;
  let cumNotional = 0;
  const rows: AggregatedOrderBookLevel[] = sliced.map((item) => {
    cumQty += item.qty;
    cumNotional += item.notional;
    const key = item.price.toFixed(tickDecimals);
    const prevQty = prevQtyByBucket?.get(key);
    const deltaQty = prevQty !== undefined ? item.qty - prevQty : 0;
    const relChange = prevQty && prevQty > 0 ? Math.abs(deltaQty) / prevQty : 0;
    const deltaState: 'ADD' | 'PULL' | 'FLAT' =
      prevQty === undefined || relChange < 0.04
        ? 'FLAT'
        : deltaQty > 0
          ? 'ADD'
          : 'PULL';

    return {
      price: item.price,
      quantity: item.qty,
      notionalUsd: item.notional,
      cumulativeQty: cumQty,
      cumulativeNotionalUsd: cumNotional,
      depthRatio: 0,
      isWhaleWall: medNotional > 0 && item.notional >= wallThreshold,
      deltaQty,
      deltaState,
    };
  });

  const maxCumNotional = rows.length > 0 ? rows[rows.length - 1].cumulativeNotionalUsd : 1;
  for (const row of rows) {
    row.depthRatio = maxCumNotional > 0 ? Math.min(1, row.cumulativeNotionalUsd / maxCumNotional) : 0;
  }

  return rows;
}

/**
 * Pure deterministic Order Book processor & microstructure analyzer.
 * Computes aggregated ladder, bid/ask imbalance (OBI), resting walls, dynamic flow deltas,
 * and an objective plain-language direction reading.
 */
export function processOrderBook(params: {
  asks: OrderBookRawLevel[];
  bids: OrderBookRawLevel[];
  tickSize: number;
  maxLevels?: number;
  prevAsks?: AggregatedOrderBookLevel[];
  prevBids?: AggregatedOrderBookLevel[];
  prevBandBidUsd?: number;
  prevBandAskUsd?: number;
}): ProcessedOrderBook {
  const tickSize = Number.isFinite(params.tickSize) && params.tickSize > 0 ? params.tickSize : 0.1;
  const tickDecimals = countTickDecimals(tickSize);
  const maxLevels = Math.max(5, Math.min(40, params.maxLevels ?? 14));

  const prevAskMap = params.prevAsks
    ? new Map(params.prevAsks.map((r) => [r.price.toFixed(tickDecimals), r.quantity]))
    : undefined;
  const prevBidMap = params.prevBids
    ? new Map(params.prevBids.map((r) => [r.price.toFixed(tickDecimals), r.quantity]))
    : undefined;

  // Aggregate from best price outward
  const asksAscending = aggregateSide(
    params.asks,
    'ASK',
    tickSize,
    tickDecimals,
    maxLevels,
    prevAskMap
  );
  const bidsDescending = aggregateSide(
    params.bids,
    'BID',
    tickSize,
    tickDecimals,
    maxLevels,
    prevBidMap
  );

  // Extract raw best bid/ask for accurate spread before tick aggregation
  const validRawBids = params.bids
    .filter((l) => Number.isFinite(l[0]) && Number.isFinite(l[1]) && l[0] > 0 && l[1] > 0)
    .sort((a, b) => b[0] - a[0]);
  const validRawAsks = params.asks
    .filter((l) => Number.isFinite(l[0]) && Number.isFinite(l[1]) && l[0] > 0 && l[1] > 0)
    .sort((a, b) => a[0] - b[0]);

  if (validRawBids.length === 0 || validRawAsks.length === 0) {
    return {
      tickSize,
      tickDecimals,
      asks: [...asksAscending].reverse(),
      bids: bidsDescending,
      analysis: null,
    };
  }

  const bestBid = validRawBids[0][0];
  const bestAsk = validRawAsks[0][0];
  const midPrice = (bestBid + bestAsk) / 2;
  const spreadAbs = Math.max(0, bestAsk - bestBid);
  const spreadBps = midPrice > 0 ? (spreadAbs / midPrice) * 10000 : 0;

  const sumNotional = (levels: OrderBookRawLevel[], count: number) =>
    levels.slice(0, count).reduce((acc, [p, q]) => acc + p * q, 0);

  const bidTop5 = sumNotional(validRawBids, 5);
  const askTop5 = sumNotional(validRawAsks, 5);
  const obiTop5 = bidTop5 + askTop5 > 0 ? (bidTop5 - askTop5) / (bidTop5 + askTop5) : 0;

  const bidTop20 = sumNotional(validRawBids, 20);
  const askTop20 = sumNotional(validRawAsks, 20);
  const obiTop20 = bidTop20 + askTop20 > 0 ? (bidTop20 - askTop20) / (bidTop20 + askTop20) : 0;

  const totalBidNotionalUsd = bidsDescending.reduce((s, r) => s + r.notionalUsd, 0);
  const totalAskNotionalUsd = asksAscending.reduce((s, r) => s + r.notionalUsd, 0);
  const totalDisplayed = totalBidNotionalUsd + totalAskNotionalUsd;
  const bidSharePct = totalDisplayed > 0 ? (totalBidNotionalUsd / totalDisplayed) * 100 : 50;
  const askSharePct = 100 - bidSharePct;

  const band25Floor = midPrice * 0.9975;
  const band25Ceil = midPrice * 1.0025;
  const nearBand25BidUsd = validRawBids
    .filter(([p]) => p >= band25Floor)
    .reduce((acc, [p, q]) => acc + p * q, 0);
  const nearBand25AskUsd = validRawAsks
    .filter(([p]) => p <= band25Ceil)
    .reduce((acc, [p, q]) => acc + p * q, 0);

  const bandFloor = midPrice * 0.995;
  const bandCeil = midPrice * 1.005;
  const nearBandBidUsd = validRawBids
    .filter(([p]) => p >= bandFloor)
    .reduce((acc, [p, q]) => acc + p * q, 0);
  const nearBandAskUsd = validRawAsks
    .filter(([p]) => p <= bandCeil)
    .reduce((acc, [p, q]) => acc + p * q, 0);

  const deepestRawBid = validRawBids[validRawBids.length - 1][0];
  const deepestRawAsk = validRawAsks[validRawAsks.length - 1][0];
  const coveredBidRangePct =
    midPrice > 0 ? Math.max(0, ((midPrice - deepestRawBid) / midPrice) * 100) : 0;
  const coveredAskRangePct =
    midPrice > 0 ? Math.max(0, ((deepestRawAsk - midPrice) / midPrice) * 100) : 0;

  const bidFlowDeltaUsd =
    params.prevBandBidUsd !== undefined ? nearBandBidUsd - params.prevBandBidUsd : 0;
  const askFlowDeltaUsd =
    params.prevBandAskUsd !== undefined ? nearBandAskUsd - params.prevBandAskUsd : 0;
  const netFlowDeltaUsd = bidFlowDeltaUsd - askFlowDeltaUsd;

  // Detect strongest resting walls across aggregated depth
  const medBid = median(bidsDescending.map((r) => r.notionalUsd));
  const medAsk = median(asksAscending.map((r) => r.notionalUsd));

  const bidWalls: LiquidityWall[] = bidsDescending
    .filter((r) => r.isWhaleWall && medBid > 0)
    .sort((a, b) => b.notionalUsd - a.notionalUsd)
    .slice(0, 3)
    .map((r) => ({
      side: 'BID',
      price: r.price,
      quantity: r.quantity,
      notionalUsd: r.notionalUsd,
      distancePct: midPrice > 0 ? ((r.price - midPrice) / midPrice) * 100 : 0,
      multipleOfMedian: r.notionalUsd / medBid,
    }));

  const askWalls: LiquidityWall[] = asksAscending
    .filter((r) => r.isWhaleWall && medAsk > 0)
    .sort((a, b) => b.notionalUsd - a.notionalUsd)
    .slice(0, 3)
    .map((r) => ({
      side: 'ASK',
      price: r.price,
      quantity: r.quantity,
      notionalUsd: r.notionalUsd,
      distancePct: midPrice > 0 ? ((r.price - midPrice) / midPrice) * 100 : 0,
      multipleOfMedian: r.notionalUsd / medAsk,
    }));

  // Composite pressure score weighted toward near-field Top-20 + immediate Top-5
  const compositeObi = obiTop20 * 0.6 + obiTop5 * 0.4;
  let bias: OrderBookBias = 'BALANCED';
  let biasLabel = '多空盘口均衡';
  if (compositeObi >= 0.28) {
    bias = 'STRONG_BUY_PRESSURE';
    biasLabel = bidSharePct < 45 ? '近端买盘占优 · 上方压单较厚' : '买盘托单占优';
  } else if (compositeObi >= 0.1) {
    bias = 'MILD_BUY_PRESSURE';
    biasLabel = bidSharePct < 45 ? '近端买盘略强 · 上方有压单' : '买盘略占上风';
  } else if (compositeObi <= -0.28) {
    bias = 'STRONG_SELL_PRESSURE';
    biasLabel = bidSharePct > 55 ? '近端卖压占优 · 下方托单较厚' : '卖盘压单占优';
  } else if (compositeObi <= -0.1) {
    bias = 'MILD_SELL_PRESSURE';
    biasLabel = bidSharePct > 55 ? '近端卖压略重 · 下方有托单' : '卖盘略占上风';
  }

  const topBidWall = bidWalls[0];
  const topAskWall = askWalls[0];
  const wallNotes: string[] = [];
  if (topBidWall) {
    wallNotes.push(
      `下方托单墙 ${topBidWall.price.toFixed(tickDecimals)} (${formatCompactUsd(topBidWall.notionalUsd)}, ${topBidWall.distancePct.toFixed(2)}%)`
    );
  }
  if (topAskWall) {
    wallNotes.push(
      `上方压单墙 ${topAskWall.price.toFixed(tickDecimals)} (${formatCompactUsd(topAskWall.notionalUsd)}, +${Math.abs(topAskWall.distancePct).toFixed(2)}%)`
    );
  }

  const summary =
    wallNotes.length > 0
      ? `盘口买单占比 ${bidSharePct.toFixed(1)}%（前20档失衡 ${obiTop20 >= 0 ? '+' : ''}${(obiTop20 * 100).toFixed(0)}%），${wallNotes.join('；')}。`
      : `盘口买单占比 ${bidSharePct.toFixed(1)}%，前5档失衡 ${obiTop5 >= 0 ? '+' : ''}${(obiTop5 * 100).toFixed(0)}%，前20档失衡 ${obiTop20 >= 0 ? '+' : ''}${(obiTop20 * 100).toFixed(0)}%，当前无明显单档巨额墙。`;

  const caution =
    '盘口不单独预测大趋势，主要用于观察价格靠近关键 K 线支撑/阻力位时，真实大单是稳固托底、正在被吃穿，还是临时撤单（假墙）。';

  return {
    tickSize,
    tickDecimals,
    // Reverse asks so highest ask is at top and best ask sits right above mid-price spread bar
    asks: [...asksAscending].reverse(),
    bids: bidsDescending,
    analysis: {
      bestBid,
      bestAsk,
      midPrice,
      spreadAbs,
      spreadBps,
      obiTop5,
      obiTop20,
      bidSharePct,
      askSharePct,
      totalBidNotionalUsd,
      totalAskNotionalUsd,
      nearBand25BidUsd,
      nearBand25AskUsd,
      nearBandBidUsd,
      nearBandAskUsd,
      coveredBidRangePct,
      coveredAskRangePct,
      bidFlowDeltaUsd,
      askFlowDeltaUsd,
      netFlowDeltaUsd,
      bidWalls,
      askWalls,
      bias,
      biasLabel,
      summary,
      caution,
    },
  };
}

export function createOrderBookHistoryState(tickSize: number): OrderBookHistoryState {
  return {
    tickSize,
    sampleCount: 0,
    smoothedObi: 0,
    smoothedBidSharePct: 50,
    rawObiWindow: [],
    stableRegime: 'WARMING_UP',
    trackedWalls: {},
    recentPulledWalls: [],
  };
}

export function matchKeyLevelToPrice(
  price: number,
  tickSize: number,
  keyLevels?: OrderBookKeyLevel[]
): OrderBookKeyLevel | null {
  if (!keyLevels || keyLevels.length === 0 || !Number.isFinite(price) || price <= 0) return null;
  // Match if within either 1.25 ticks or 0.15% of price
  const maxDist = Math.max(tickSize * 1.25, price * 0.0015);
  let best: OrderBookKeyLevel | null = null;
  let bestDist = Infinity;
  for (const lvl of keyLevels) {
    if (!Number.isFinite(lvl.price) || lvl.price <= 0) continue;
    const dist = Math.abs(lvl.price - price);
    if (dist <= maxDist && dist < bestDist) {
      bestDist = dist;
      best = lvl;
    }
  }
  return best;
}

const HISTORY_WINDOW_MAX = 20;
const PULLED_WALL_RETENTION_MS = 20_000;
const EMA_ALPHA = 0.28;

function classifyWallPersistence(params: {
  consecutivePolls: number;
  durationSec: number;
  changePct: number;
}): { status: WallPersistenceStatus; statusLabel: string } {
  const { consecutivePolls, durationSec, changePct } = params;
  if (consecutivePolls >= 2 && changePct <= -20) {
    return {
      status: 'ABSORBING',
      statusLabel: `变薄/被吃 ${Math.round(changePct)}%`,
    };
  }
  if (consecutivePolls >= 2 && changePct >= 20) {
    return {
      status: 'THICKENING',
      statusLabel: `持续加厚 +${Math.round(changePct)}%`,
    };
  }
  if (consecutivePolls >= 3 || durationSec >= 8) {
    return {
      status: 'VERIFIED_STICKY',
      statusLabel: durationSec >= 6 ? `持续稳固 ${durationSec}s` : `持续稳固 (${consecutivePolls}次)`,
    };
  }
  return {
    status: 'FLASH_UNVERIFIED',
    statusLabel: '新挂待验证(防假墙)',
  };
}

/**
 * Pure rolling-window stabilizer & anti-spoof analyzer.
 * Smooths noisy tick-by-tick order book imbalance, detects rapid sign-flipping (HFT churn),
 * distinguishes persistent resting walls from short-lived spoof flashes, and flags walls
 * that were pulled while price was still far away.
 */
export function updateOrderBookHistory(
  prevState: OrderBookHistoryState | null,
  processed: ProcessedOrderBook,
  nowMs: number,
  keyLevels?: OrderBookKeyLevel[]
): { state: OrderBookHistoryState; insight: StabilizedOrderBookInsight | null } {
  const analysis = processed.analysis;
  if (!analysis) {
    const emptyState = createOrderBookHistoryState(processed.tickSize);
    return { state: emptyState, insight: null };
  }

  const resetHistory =
    !prevState || Math.abs(prevState.tickSize - processed.tickSize) > 1e-10;
  const base = resetHistory ? createOrderBookHistoryState(processed.tickSize) : prevState;

  // Prefer wider +-0.5% band imbalance over noisy Top-5 imbalance
  const bandTotal = analysis.nearBandBidUsd + analysis.nearBandAskUsd;
  const rawBandObi =
    bandTotal > 0
      ? (analysis.nearBandBidUsd - analysis.nearBandAskUsd) / bandTotal
      : analysis.obiTop20;
  const rawBidShare =
    bandTotal > 0 ? (analysis.nearBandBidUsd / bandTotal) * 100 : analysis.bidSharePct;

  const sampleCount = base.sampleCount + 1;
  const smoothedObi =
    base.sampleCount === 0
      ? rawBandObi
      : base.smoothedObi * (1 - EMA_ALPHA) + rawBandObi * EMA_ALPHA;
  const smoothedBidSharePct =
    base.sampleCount === 0
      ? rawBidShare
      : base.smoothedBidSharePct * (1 - EMA_ALPHA) + rawBidShare * EMA_ALPHA;
  const smoothedAskSharePct = 100 - smoothedBidSharePct;

  const rawObiWindow = [...base.rawObiWindow, rawBandObi].slice(-HISTORY_WINDOW_MAX);

  // Detect high-frequency direction flipping (spoofing / market-maker churn)
  let flipCount = 0;
  let comparablePairs = 0;
  for (let i = 1; i < rawObiWindow.length; i++) {
    const prevVal = rawObiWindow[i - 1];
    const currVal = rawObiWindow[i];
    if (Math.abs(prevVal) >= 0.06 || Math.abs(currVal) >= 0.06) {
      comparablePairs += 1;
      if ((prevVal > 0.06 && currVal < -0.06) || (prevVal < -0.06 && currVal > 0.06)) {
        flipCount += 1;
      }
    }
  }
  const flipRate = comparablePairs >= 4 ? flipCount / comparablePairs : 0;
  const isNoisy = rawObiWindow.length >= 5 && flipRate >= 0.45;

  // Hysteresis regime classification to prevent label flickering
  let stableRegime: StableBookRegime = 'BALANCED';
  if (sampleCount < 3) {
    stableRegime = 'WARMING_UP';
  } else if (isNoisy) {
    stableRegime = 'NOISY_CHOP';
  } else {
    const prevRegime = base.stableRegime;
    if (
      smoothedObi >= 0.16 ||
      (prevRegime === 'BUY_DOMINANT' && smoothedObi >= 0.09)
    ) {
      stableRegime = 'BUY_DOMINANT';
    } else if (
      smoothedObi <= -0.16 ||
      (prevRegime === 'SELL_DOMINANT' && smoothedObi <= -0.09)
    ) {
      stableRegime = 'SELL_DOMINANT';
    } else {
      stableRegime = 'BALANCED';
    }
  }

  const regimeLabelMap: Record<StableBookRegime, string> = {
    WARMING_UP: `样本观察中 (${sampleCount}/3)`,
    BUY_DOMINANT: '持续买盘承接偏厚',
    SELL_DOMINANT: '持续卖盘挂压偏厚',
    BALANCED: '多空挂单结构均衡',
    NOISY_CHOP: '盘口高频撤挂 · 噪音偏高',
  };

  // Rolling pressure trend (recent 3 vs earlier 3 samples)
  let pressureTrend: PressureTrend = 'WARMING_UP';
  let pressureTrendLabel = `趋势采样 ${Math.min(sampleCount, 6)}/6`;
  if (rawObiWindow.length >= 6) {
    const recent = rawObiWindow.slice(-3);
    const earlier = rawObiWindow.slice(-6, -3);
    const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length;
    const earlierAvg = earlier.reduce((a, b) => a + b, 0) / earlier.length;
    const trendDelta = recentAvg - earlierAvg;
    if (trendDelta >= 0.08) {
      pressureTrend = 'BUY_BUILDING';
      pressureTrendLabel = '买盘承接增强';
    } else if (trendDelta <= -0.08) {
      pressureTrend = 'SELL_BUILDING';
      pressureTrendLabel = '卖盘压制增强';
    } else {
      pressureTrend = 'STEADY';
      pressureTrendLabel = '深度结构平稳';
    }
  }

  // Track active whale walls across snapshots to distinguish real walls vs flash spoofs
  const nextTrackedWalls: OrderBookHistoryState['trackedWalls'] = {};
  const wallByKey: Record<string, PersistentLiquidityWall> = {};
  const activeWallKeys = new Set<string>();

  const registerWallList = (walls: LiquidityWall[]) => {
    for (const wall of walls) {
      const key = `${wall.side}|${wall.price.toFixed(processed.tickDecimals)}`;
      activeWallKeys.add(key);
      const prev = base.trackedWalls[key];
      const firstSeenMs = prev ? prev.firstSeenMs : nowMs;
      const consecutivePolls = prev ? prev.consecutivePolls + 1 : 1;
      const initialNotionalUsd = prev ? prev.initialNotionalUsd : wall.notionalUsd;
      const durationSec = Math.max(0, Math.round((nowMs - firstSeenMs) / 1000));
      const changePct =
        initialNotionalUsd > 0
          ? ((wall.notionalUsd - initialNotionalUsd) / initialNotionalUsd) * 100
          : 0;

      nextTrackedWalls[key] = {
        side: wall.side,
        price: wall.price,
        firstSeenMs,
        lastSeenMs: nowMs,
        consecutivePolls,
        initialNotionalUsd,
        lastNotionalUsd: wall.notionalUsd,
      };

      const { status, statusLabel } = classifyWallPersistence({
        consecutivePolls,
        durationSec,
        changePct,
      });

      wallByKey[key] = {
        ...wall,
        key,
        firstSeenMs,
        lastSeenMs: nowMs,
        durationSec,
        consecutivePolls,
        initialNotionalUsd,
        changePct,
        status,
        statusLabel,
        nearKeyLevel: matchKeyLevelToPrice(wall.price, processed.tickSize, keyLevels),
      };
    }
  };

  registerWallList(analysis.bidWalls);
  registerWallList(analysis.askWalls);

  // Detect pulled walls (previously tracked wall vanished while midPrice stayed far from it)
  const freshPulled: PulledWallEvent[] = [];
  for (const [key, prevWall] of Object.entries(base.trackedWalls)) {
    if (activeWallKeys.has(key)) continue;
    if (prevWall.consecutivePolls < 2 || prevWall.lastNotionalUsd < 20_000) continue;
    const priceStillFar =
      prevWall.side === 'BID'
        ? analysis.midPrice > prevWall.price * 1.0008
        : analysis.midPrice < prevWall.price * 0.9992;
    if (priceStillFar) {
      freshPulled.push({
        side: prevWall.side,
        price: prevWall.price,
        lastNotionalUsd: prevWall.lastNotionalUsd,
        heldDurationSec: Math.max(0, Math.round((nowMs - prevWall.firstSeenMs) / 1000)),
        pulledAtMs: nowMs,
      });
    }
  }

  const recentPulledWalls = [...freshPulled, ...base.recentPulledWalls]
    .filter((ev) => nowMs - ev.pulledAtMs <= PULLED_WALL_RETENTION_MS)
    .slice(0, 3);

  // Rank walls: prioritize verified/persistent walls over unverified 1-tick flashes
  const persistenceRank = (w: PersistentLiquidityWall): number => {
    if (w.status === 'VERIFIED_STICKY' || w.status === 'THICKENING') return 3;
    if (w.status === 'ABSORBING') return 2;
    return 1;
  };
  const sortPersistentWalls = (side: 'BID' | 'ASK') =>
    Object.values(wallByKey)
      .filter((w) => w.side === side)
      .sort((a, b) => {
        const rankDiff = persistenceRank(b) - persistenceRank(a);
        if (rankDiff !== 0) return rankDiff;
        return b.notionalUsd - a.notionalUsd;
      });

  const topBidWall = sortPersistentWalls('BID')[0] ?? null;
  const topAskWall = sortPersistentWalls('ASK')[0] ?? null;

  // Concise single-line plain-language interpretation (no layout wrapping spikes)
  let actionableReadout = '挂单分布均衡，以 K 线关键位突破或回踩确认为主。';
  if (recentPulledWalls.length > 0 && freshPulled.length > 0) {
    const p = freshPulled[0];
    actionableReadout = `${p.side === 'BID' ? '下方托单墙' : '上方压单墙'} ${p.price.toFixed(processed.tickDecimals)} 疑似主动撤单，警惕假墙诱单。`;
  } else if (isNoisy) {
    actionableReadout = '近端挂单高频撤挂反复翻转，当前盘口方向参考价值低，建议拉大步长观察。';
  } else if (topBidWall?.nearKeyLevel) {
    actionableReadout = `托单墙靠近${topBidWall.nearKeyLevel.label} (${topBidWall.statusLabel})，可重点观察是否承接有效。`;
  } else if (topAskWall?.nearKeyLevel) {
    actionableReadout = `压单墙靠近${topAskWall.nearKeyLevel.label} (${topAskWall.statusLabel})，留意上方受阻或吸收情况。`;
  } else if (topBidWall?.status === 'ABSORBING') {
    actionableReadout = `下方支撑墙 ${topBidWall.price.toFixed(processed.tickDecimals)} 正在变薄被吃，注意下破风险。`;
  } else if (topAskWall?.status === 'ABSORBING') {
    actionableReadout = `上方阻力墙 ${topAskWall.price.toFixed(processed.tickDecimals)} 正在变薄被吃，留意放量上破。`;
  } else if (stableRegime === 'BUY_DOMINANT') {
    actionableReadout = '中近端买盘深度持续占优，适合在回踩支撑位时观察承接确认，不宜直接追高。';
  } else if (stableRegime === 'SELL_DOMINANT') {
    actionableReadout = '中近端卖盘压单持续偏厚，反弹至阻力位附近易受压，等待放量消化更稳妥。';
  }

  const nextState: OrderBookHistoryState = {
    tickSize: processed.tickSize,
    sampleCount,
    smoothedObi,
    smoothedBidSharePct,
    rawObiWindow,
    stableRegime,
    trackedWalls: nextTrackedWalls,
    recentPulledWalls,
  };

  const insight: StabilizedOrderBookInsight = {
    sampleCount,
    smoothedObi,
    smoothedBidSharePct,
    smoothedAskSharePct,
    regime: stableRegime,
    regimeLabel: regimeLabelMap[stableRegime],
    pressureTrend,
    pressureTrendLabel,
    isNoisy,
    flipRate,
    topBidWall,
    topAskWall,
    wallByKey,
    recentPulledWalls,
    actionableReadout,
  };

  return { state: nextState, insight };
}

