import type { DerivativesSentimentSnapshot, SymbolId } from '../quant/types.ts';
import { getSymbolMeta, inferSymbolMeta } from '../quant/marketGenerator.ts';

interface CachedDerivatives {
  ts: number;
  data: DerivativesSentimentSnapshot;
}

const derivativesCache = new Map<string, CachedDerivatives>();
const DERIVATIVES_TTL_MS = 15_000;

interface OrderbookEmaState {
  ema: number;
  samples: number;
  lastUpdatedMs: number;
}

const orderbookImbalanceEmaCache = new Map<string, OrderbookEmaState>();
const ORDERBOOK_EMA_ALPHA = 0.4; // smoothed = 0.4 * curr + 0.6 * prev
const ORDERBOOK_EMA_STALE_MS = 5 * 60 * 1000;

/**
 * Applies 3-poll EMA smoothing (0.4 * curr + 0.6 * prev) to ±1% orderbook Bid/Ask ratio
 * so transient 100ms market-maker spoofing flashes don't flip imbalance warnings back and forth.
 */
export function smoothOrderbookImbalanceRatio(
  pairKey: string,
  rawRatio: number | null,
  nowMs: number = Date.now()
): { smoothedRatio: number | null; samples: number } {
  if (rawRatio === null || !Number.isFinite(rawRatio) || rawRatio <= 0) {
    const prev = orderbookImbalanceEmaCache.get(pairKey);
    if (prev && nowMs - prev.lastUpdatedMs <= ORDERBOOK_EMA_STALE_MS) {
      return { smoothedRatio: Number(prev.ema.toFixed(2)), samples: prev.samples };
    }
    return { smoothedRatio: null, samples: 0 };
  }

  const prev = orderbookImbalanceEmaCache.get(pairKey);
  if (!prev || nowMs - prev.lastUpdatedMs > ORDERBOOK_EMA_STALE_MS) {
    const initial = Number(rawRatio.toFixed(2));
    orderbookImbalanceEmaCache.set(pairKey, { ema: initial, samples: 1, lastUpdatedMs: nowMs });
    return { smoothedRatio: initial, samples: 1 };
  }

  const nextEma = ORDERBOOK_EMA_ALPHA * rawRatio + (1 - ORDERBOOK_EMA_ALPHA) * prev.ema;
  const rounded = Number(nextEma.toFixed(2));
  const nextSamples = Math.min(999, prev.samples + 1);
  orderbookImbalanceEmaCache.set(pairKey, {
    ema: nextEma,
    samples: nextSamples,
    lastUpdatedMs: nowMs,
  });
  return { smoothedRatio: rounded, samples: nextSamples };
}

export function resetOrderbookImbalanceEmaCache(): void {
  orderbookImbalanceEmaCache.clear();
}

export function resolveBinanceFuturesPairForDerivatives(symbol: SymbolId): string | null {
  const upper = String(symbol ?? '').trim().toUpperCase();
  if (!upper) return null;
  const meta = getSymbolMeta(upper) ?? inferSymbolMeta(upper);
  if (meta.assetClass !== 'CRYPTO') return null;
  if (meta.binancePair) {
    return meta.binancePair.toUpperCase();
  }
  const clean = upper.replace(/:PERP$/i, '');
  if (clean.includes('/')) {
    const [base, quote] = clean.split('/');
    if (base && (quote === 'USDT' || quote === 'USD' || quote === 'USDC')) {
      return `${base}USDT`;
    }
  }
  return null;
}

async function fetchJsonSafe<T>(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs = 5000
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface OrderbookDepth1PctSummary {
  bidDepth1PctUsd: number | null;
  askDepth1PctUsd: number | null;
  totalDepth1PctUsd: number | null;
  orderbookImbalanceRatio: number | null;
}

/**
 * Computes total bid & ask liquidity (in USD) sitting within ±1% of mid/mark price
 * from a Binance orderbook depth snapshot (`bids: [price, qty][]`, `asks: [price, qty][]`).
 */
export function computeOrderbookDepth1Pct(
  bids: Array<[string, string]> | undefined,
  asks: Array<[string, string]> | undefined,
  fallbackRefPrice?: number | null
): OrderbookDepth1PctSummary {
  if (!Array.isArray(bids) || !Array.isArray(asks) || bids.length === 0 || asks.length === 0) {
    return {
      bidDepth1PctUsd: null,
      askDepth1PctUsd: null,
      totalDepth1PctUsd: null,
      orderbookImbalanceRatio: null,
    };
  }

  const bestBid = Number(bids[0]?.[0]);
  const bestAsk = Number(asks[0]?.[0]);
  const midPrice =
    Number.isFinite(bestBid) && bestBid > 0 && Number.isFinite(bestAsk) && bestAsk > 0
      ? (bestBid + bestAsk) / 2
      : fallbackRefPrice && Number.isFinite(fallbackRefPrice) && fallbackRefPrice > 0
        ? fallbackRefPrice
        : null;

  if (!midPrice || midPrice <= 0) {
    return {
      bidDepth1PctUsd: null,
      askDepth1PctUsd: null,
      totalDepth1PctUsd: null,
      orderbookImbalanceRatio: null,
    };
  }

  const lowerBound = midPrice * 0.99;
  const upperBound = midPrice * 1.01;

  let bidUsd = 0;
  for (const level of bids) {
    const p = Number(level[0]);
    const q = Number(level[1]);
    if (!Number.isFinite(p) || !Number.isFinite(q) || p <= 0 || q <= 0) continue;
    if (p < lowerBound) break;
    bidUsd += p * q;
  }

  let askUsd = 0;
  for (const level of asks) {
    const p = Number(level[0]);
    const q = Number(level[1]);
    if (!Number.isFinite(p) || !Number.isFinite(q) || p <= 0 || q <= 0) continue;
    if (p > upperBound) break;
    askUsd += p * q;
  }

  if (bidUsd <= 0 && askUsd <= 0) {
    return {
      bidDepth1PctUsd: null,
      askDepth1PctUsd: null,
      totalDepth1PctUsd: null,
      orderbookImbalanceRatio: null,
    };
  }

  const roundedBid = Number(bidUsd.toFixed(0));
  const roundedAsk = Number(askUsd.toFixed(0));
  const totalDepth1PctUsd = Number((bidUsd + askUsd).toFixed(0));
  const orderbookImbalanceRatio =
    askUsd > 0 ? Number((bidUsd / askUsd).toFixed(2)) : null;

  return {
    bidDepth1PctUsd: roundedBid,
    askDepth1PctUsd: roundedAsk,
    totalDepth1PctUsd,
    orderbookImbalanceRatio,
  };
}

/**
 * Fetches free public Binance USD-M Futures derivatives sentiment metrics:
 * 1) Funding Rate & Mark Price (/fapi/v1/premiumIndex)
 * 2) Live Open Interest (/fapi/v1/openInterest)
 * 3) 24h Open Interest Delta (/futures/data/openInterestHist)
 * 4) Global Retail Long/Short Account Ratio (/futures/data/globalLongShortAccountRatio)
 * 5) Top Trader Long/Short Position Ratio (/futures/data/topLongShortPositionRatio)
 * 6) ±1% Orderbook Depth Imbalance (/fapi/v1/depth?limit=100)
 */
export async function fetchBinanceDerivativesSentiment(
  symbol: SymbolId,
  fetchImpl: typeof fetch = fetch,
  bypassCache = false
): Promise<DerivativesSentimentSnapshot> {
  const canonical = String(symbol ?? 'BTC/USDT').trim().toUpperCase();
  const futuresPair = resolveBinanceFuturesPairForDerivatives(canonical);
  const nowSec = Math.floor(Date.now() / 1000);

  if (!futuresPair) {
    return {
      symbol: canonical,
      futuresPair: null,
      supported: false,
      source: 'unsupported',
      fetchedAt: nowSec,
      markPrice: null,
      fundingRate: null,
      nextFundingTime: null,
      openInterestContracts: null,
      openInterestUsd: null,
      oiChangePct24h: null,
      globalLongShortRatio: null,
      topTraderLongShortRatio: null,
      bidDepth1PctUsd: null,
      askDepth1PctUsd: null,
      totalDepth1PctUsd: null,
      orderbookImbalanceRatio: null,
      message: `${canonical} 为非加密合约标的，不适用币安永续资金费率与 OI 指标（仍适用 SA 事件价与宏观静默闸门）`,
    };
  }

  const cached = derivativesCache.get(futuresPair);
  if (!bypassCache && cached && Date.now() - cached.ts < DERIVATIVES_TTL_MS) {
    return { ...cached.data, symbol: canonical };
  }

  const base = 'https://fapi.binance.com';
  const [premRes, oiRes, oiHistRes, globalLsRes, topLsRes, depthRes] = await Promise.all([
    fetchJsonSafe<{
      markPrice?: string;
      lastFundingRate?: string;
      nextFundingTime?: number;
    }>(`${base}/fapi/v1/premiumIndex?symbol=${encodeURIComponent(futuresPair)}`, fetchImpl),
    fetchJsonSafe<{ openInterest?: string }>(
      `${base}/fapi/v1/openInterest?symbol=${encodeURIComponent(futuresPair)}`,
      fetchImpl
    ),
    fetchJsonSafe<Array<{ sumOpenInterest?: string; sumOpenInterestValue?: string }>>(
      `${base}/futures/data/openInterestHist?symbol=${encodeURIComponent(futuresPair)}&period=1h&limit=25`,
      fetchImpl
    ),
    fetchJsonSafe<Array<{ longShortRatio?: string }>>(
      `${base}/futures/data/globalLongShortAccountRatio?symbol=${encodeURIComponent(futuresPair)}&period=1h&limit=2`,
      fetchImpl
    ),
    fetchJsonSafe<Array<{ longShortRatio?: string }>>(
      `${base}/futures/data/topLongShortPositionRatio?symbol=${encodeURIComponent(futuresPair)}&period=1h&limit=2`,
      fetchImpl
    ),
    fetchJsonSafe<{ bids?: Array<[string, string]>; asks?: Array<[string, string]> }>(
      `${base}/fapi/v1/depth?symbol=${encodeURIComponent(futuresPair)}&limit=100`,
      fetchImpl
    ),
  ]);

  const markPrice = premRes?.markPrice ? Number(premRes.markPrice) : null;
  const fundingRate =
    premRes?.lastFundingRate !== undefined ? Number(premRes.lastFundingRate) : null;
  const nextFundingTime =
    premRes?.nextFundingTime && Number.isFinite(premRes.nextFundingTime)
      ? Math.floor(premRes.nextFundingTime / 1000)
      : null;

  const openInterestContracts = oiRes?.openInterest ? Number(oiRes.openInterest) : null;
  const openInterestUsd =
    openInterestContracts !== null &&
    Number.isFinite(openInterestContracts) &&
    markPrice !== null &&
    Number.isFinite(markPrice)
      ? openInterestContracts * markPrice
      : null;

  let oiChangePct24h: number | null = null;
  if (Array.isArray(oiHistRes) && oiHistRes.length >= 2) {
    const firstOi = Number(oiHistRes[0]?.sumOpenInterest);
    const lastOi = Number(oiHistRes[oiHistRes.length - 1]?.sumOpenInterest);
    if (Number.isFinite(firstOi) && firstOi > 0 && Number.isFinite(lastOi)) {
      oiChangePct24h = Number((((lastOi - firstOi) / firstOi) * 100).toFixed(2));
    }
  }

  const globalLongShortRatio =
    Array.isArray(globalLsRes) && globalLsRes.length > 0
      ? Number(globalLsRes[globalLsRes.length - 1]?.longShortRatio)
      : null;

  const topTraderLongShortRatio =
    Array.isArray(topLsRes) && topLsRes.length > 0
      ? Number(topLsRes[topLsRes.length - 1]?.longShortRatio)
      : null;

  const depthSummary = computeOrderbookDepth1Pct(
    depthRes?.bids,
    depthRes?.asks,
    markPrice
  );
  const smoothedDepth = smoothOrderbookImbalanceRatio(
    futuresPair,
    depthSummary.orderbookImbalanceRatio
  );

  const hasAnyLiveMetric =
    (fundingRate !== null && Number.isFinite(fundingRate)) ||
    (openInterestContracts !== null && Number.isFinite(openInterestContracts)) ||
    (globalLongShortRatio !== null && Number.isFinite(globalLongShortRatio)) ||
    smoothedDepth.smoothedRatio !== null;

  const snapshot: DerivativesSentimentSnapshot = {
    symbol: canonical,
    futuresPair,
    supported: true,
    source: hasAnyLiveMetric ? 'live-binance-fapi' : 'unavailable',
    fetchedAt: nowSec,
    markPrice: markPrice !== null && Number.isFinite(markPrice) ? markPrice : null,
    fundingRate: fundingRate !== null && Number.isFinite(fundingRate) ? fundingRate : null,
    nextFundingTime,
    openInterestContracts:
      openInterestContracts !== null && Number.isFinite(openInterestContracts)
        ? openInterestContracts
        : null,
    openInterestUsd:
      openInterestUsd !== null && Number.isFinite(openInterestUsd) ? openInterestUsd : null,
    oiChangePct24h,
    globalLongShortRatio:
      globalLongShortRatio !== null && Number.isFinite(globalLongShortRatio)
        ? Number(globalLongShortRatio.toFixed(2))
        : null,
    topTraderLongShortRatio:
      topTraderLongShortRatio !== null && Number.isFinite(topTraderLongShortRatio)
        ? Number(topTraderLongShortRatio.toFixed(2))
        : null,
    bidDepth1PctUsd: depthSummary.bidDepth1PctUsd,
    askDepth1PctUsd: depthSummary.askDepth1PctUsd,
    totalDepth1PctUsd: depthSummary.totalDepth1PctUsd,
    orderbookImbalanceRatio: smoothedDepth.smoothedRatio,
    message: hasAnyLiveMetric
      ? `已直连币安 U 本位永续公开数据 (${futuresPair})`
      : `${futuresPair} 暂无永续合约衍生品数据或上游限流`,
  };

  if (hasAnyLiveMetric) {
    derivativesCache.set(futuresPair, { ts: Date.now(), data: snapshot });
  }
  return snapshot;
}
