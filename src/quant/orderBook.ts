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
  /** Band notional within +-0.5% of midPrice */
  nearBandBidUsd: number;
  nearBandAskUsd: number;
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
 * Generates sensible tick-size grouping presets based on current price and symbol precision.
 */
export function buildTickSizeOptions(referencePrice: number, precision: number): number[] {
  const safePrecision = Math.max(0, Math.min(6, Math.floor(precision)));
  const minStep = Math.pow(10, -safePrecision);

  if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
    return [minStep, minStep * 5, minStep * 10, minStep * 50];
  }

  let base: number;
  if (referencePrice >= 20000) base = 1;
  else if (referencePrice >= 2000) base = 0.5;
  else if (referencePrice >= 500) base = 0.1;
  else if (referencePrice >= 50) base = 0.05;
  else if (referencePrice >= 5) base = 0.01;
  else if (referencePrice >= 0.5) base = 0.001;
  else base = Math.max(minStep, 0.0001);

  const candidates = [
    Math.max(minStep, roundToDecimals(base * 0.1, safePrecision)),
    Math.max(minStep, roundToDecimals(base, safePrecision)),
    roundToDecimals(base * 5, Math.max(0, safePrecision - 1)),
    roundToDecimals(base * 10, Math.max(0, safePrecision - 1)),
    roundToDecimals(base * 50, Math.max(0, safePrecision - 2)),
  ];

  const unique: number[] = [];
  for (const c of candidates) {
    if (!Number.isFinite(c) || c <= 0) continue;
    if (!unique.some((u) => Math.abs(u - c) <= 1e-10)) {
      unique.push(c);
    }
  }
  return unique.sort((a, b) => a - b);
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
  const wallThreshold = Math.max(medNotional * 2.6, 15_000);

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

  const bandFloor = midPrice * 0.995;
  const bandCeil = midPrice * 1.005;
  const nearBandBidUsd = validRawBids
    .filter(([p]) => p >= bandFloor)
    .reduce((acc, [p, q]) => acc + p * q, 0);
  const nearBandAskUsd = validRawAsks
    .filter(([p]) => p <= bandCeil)
    .reduce((acc, [p, q]) => acc + p * q, 0);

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
    .slice(0, 2)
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
    .slice(0, 2)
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
    '挂单墙随时可能撤单（诱多/诱空）或被大市价单吃穿，盘口失衡仅作短线流动性辅助，需结合 K 线结构与成交量确认。';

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
      nearBandBidUsd,
      nearBandAskUsd,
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
