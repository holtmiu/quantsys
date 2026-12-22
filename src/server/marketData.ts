import {
  DEFAULT_KLINE_LIMIT_BY_TIMEFRAME,
  SYMBOLS,
  generateDeterministicCandles,
  getSymbolMeta,
  inferSymbolMeta,
  isPerpetualSymbol,
  isValidCanonicalSymbol,
} from '../quant/marketGenerator.ts';
import { resolveTokenizedEquityAnchor } from '../quant/equityAnchor.ts';
import { parseBinanceProxyBaseUrl } from './liveExecution.ts';
import type {
  AssetClass,
  Candle,
  MarketDataSource,
  MarketSearchHit,
  SymbolId,
  Timeframe,
} from '../quant/types.ts';

const UPSTREAM_TIMEOUT_MS = 3800;
const USER_AGENT = 'Mozilla/5.0';

export interface LiveQuoteSnapshot {
  price: number;
  change24hPct: number;
  high24h: number;
  low24h: number;
  volume24hQuote: number;
  source: MarketDataSource;
}

export interface KlinesFetchResult {
  symbol: SymbolId;
  timeframe: Timeframe;
  source: MarketDataSource;
  candles: Candle[];
  quote?: LiveQuoteSnapshot;
}

/**
 * Converts a canonical QuantDesk symbol to Yahoo Finance's ticker format.
 * Examples:
 *  - 01810.HK -> 1810.HK
 *  - 00700.HK -> 0700.HK
 *  - 600519.SH -> 600519.SS
 *  - 002594.SZ -> 002594.SZ
 *  - NVDA.US -> NVDA
 *  - BTC/USDT -> BTC-USD
 */
export function toYahooTicker(symbol: SymbolId): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.endsWith('/USDT:PERP')) {
    const anchor = resolveTokenizedEquityAnchor(upper);
    if (anchor) return anchor.yahooTicker;
    const base = upper.replace('/USDT:PERP', '');
    return `${base}-USD`;
  }
  if (upper.endsWith('/USDT')) {
    const anchor = resolveTokenizedEquityAnchor(upper);
    if (anchor) return anchor.yahooTicker;
    const base = upper.replace('/USDT', '');
    return `${base}-USD`;
  }
  if (upper.endsWith('.HK')) {
    const rawCode = upper.replace('.HK', '');
    const numeric = Number(rawCode);
    if (Number.isFinite(numeric) && numeric > 0) {
      return `${String(numeric).padStart(4, '0')}.HK`;
    }
    return upper;
  }
  if (upper.endsWith('.SH')) {
    return `${upper.replace('.SH', '')}.SS`;
  }
  if (upper.endsWith('.SZ')) {
    return upper;
  }
  if (upper.endsWith('.US')) {
    return upper.replace('.US', '').replace(/\./g, '-');
  }
  if (upper.endsWith('.CFFEX')) {
    return '000300.SS';
  }
  return upper;
}

export interface EastMoneyRawItem {
  Code?: string;
  Name?: string;
  PinYin?: string;
  JYS?: string;
  Classify?: string;
  SecurityTypeName?: string;
  MktNum?: string;
}

/**
 * Normalizes a raw EastMoney suggest item into a canonical MarketSearchHit.
 */
export function normalizeEastMoneyHit(item: EastMoneyRawItem): MarketSearchHit | null {
  const code = String(item.Code ?? '').trim().toUpperCase();
  const name = String(item.Name ?? '').trim();
  const classify = String(item.Classify ?? '').trim();
  const mktNum = String(item.MktNum ?? '').trim();
  const secTypeName = String(item.SecurityTypeName ?? '').trim();

  if (!code || !name) return null;

  let canonical: SymbolId | null = null;
  let exchangeLabel = secTypeName || classify;

  if (classify === 'HK' || mktNum === '116') {
    if (!/^\d{1,5}$/.test(code)) return null;
    // Skip HKD-RMB dual counter 8xxxx unless code explicitly starts with 8 and user wants it
    const padded = code.padStart(5, '0');
    canonical = `${padded}.HK`;
    exchangeLabel = '港股 HKEX';
  } else if (classify === 'AStock' || secTypeName === '沪A' || secTypeName === '深A') {
    if (!/^\d{6}$/.test(code)) return null;
    if (mktNum === '1' || secTypeName === '沪A' || code.startsWith('6')) {
      canonical = `${code}.SH`;
      exchangeLabel = '沪A SSE';
    } else if (mktNum === '0' || secTypeName === '深A' || code.startsWith('0') || code.startsWith('3')) {
      canonical = `${code}.SZ`;
      exchangeLabel = '深A SZSE';
    } else {
      return null;
    }
  } else if (classify === 'UsStock' || secTypeName === '美股') {
    const cleanUs = code.replace(/[^A-Z0-9.-]/g, '');
    if (!cleanUs || cleanUs.length > 10) return null;
    canonical = `${cleanUs}.US`;
    exchangeLabel = `美股 ${item.JYS || 'US'}`;
  } else {
    return null;
  }

  if (!canonical || !isValidCanonicalSymbol(canonical)) return null;

  const inferred = inferSymbolMeta(canonical, { name });
  return {
    symbol: canonical,
    name,
    assetClass: inferred.assetClass,
    currency: inferred.currency,
    defaultVenue: inferred.defaultVenue,
    exchangeLabel,
    lotSize: inferred.lotSize,
    precision: inferred.precision,
    qtyPrecision: inferred.qtyPrecision,
    contractMultiplier: inferred.contractMultiplier,
    settlementRule: inferred.settlementRule,
    tradingHours: inferred.tradingHours,
    binancePair: inferred.binancePair,
    provider: 'eastmoney',
  };
}

export interface YahooRawQuote {
  symbol?: string;
  shortname?: string;
  longname?: string;
  exchange?: string;
  exchDisp?: string;
  quoteType?: string;
}

const US_YAHOO_EXCHANGES = new Set([
  'NMS',
  'NYQ',
  'ASE',
  'PCX',
  'NGM',
  'NCM',
  'BTS',
  'NAS',
  'NYS',
  'BATS',
  'OPR',
]);

/**
 * Normalizes a raw Yahoo Finance search quote into a canonical MarketSearchHit.
 */
export function normalizeYahooHit(item: YahooRawQuote): MarketSearchHit | null {
  const rawSym = String(item.symbol ?? '').trim().toUpperCase();
  const quoteType = String(item.quoteType ?? '').trim().toUpperCase();
  const exchange = String(item.exchange ?? '').trim().toUpperCase();
  const displayName = String(item.shortname ?? item.longname ?? '').trim();

  if (!rawSym || !displayName) return null;
  if (!['EQUITY', 'ETF', 'CRYPTOCURRENCY'].includes(quoteType)) return null;

  let canonical: SymbolId | null = null;
  let exchangeLabel = item.exchDisp || exchange || 'GLOBAL';

  if (quoteType === 'CRYPTOCURRENCY' && rawSym.endsWith('-USD')) {
    const base = rawSym.replace('-USD', '').replace(/[^A-Z0-9]/g, '');
    if (base.length >= 2 && base.length <= 10) {
      canonical = `${base}/USDT`;
      exchangeLabel = '加密现货';
    }
  } else if (rawSym.endsWith('.HK')) {
    const code = rawSym.replace('.HK', '');
    if (/^\d{1,5}$/.test(code)) {
      canonical = `${code.padStart(5, '0')}.HK`;
      exchangeLabel = '港股 HKEX';
    }
  } else if (rawSym.endsWith('.SS')) {
    const code = rawSym.replace('.SS', '');
    if (/^\d{6}$/.test(code)) {
      canonical = `${code}.SH`;
      exchangeLabel = '沪A SSE';
    }
  } else if (rawSym.endsWith('.SZ')) {
    const code = rawSym.replace('.SZ', '');
    if (/^\d{6}$/.test(code)) {
      canonical = `${code}.SZ`;
      exchangeLabel = '深A SZSE';
    }
  } else if (US_YAHOO_EXCHANGES.has(exchange) && /^[A-Z0-9.-]{1,10}$/.test(rawSym) && !rawSym.includes('=')) {
    canonical = `${rawSym}.US`;
    exchangeLabel = `美股 ${item.exchDisp || exchange}`;
  }

  if (!canonical || !isValidCanonicalSymbol(canonical)) return null;

  const inferred = inferSymbolMeta(canonical, { name: displayName });
  return {
    symbol: canonical,
    name: displayName,
    assetClass: inferred.assetClass,
    currency: inferred.currency,
    defaultVenue: inferred.defaultVenue,
    exchangeLabel,
    lotSize: inferred.lotSize,
    precision: inferred.precision,
    qtyPrecision: inferred.qtyPrecision,
    contractMultiplier: inferred.contractMultiplier,
    settlementRule: inferred.settlementRule,
    tradingHours: inferred.tradingHours,
    binancePair: inferred.binancePair,
    provider: 'yahoo',
  };
}

/**
 * Aggregates 1h candles into 4h candles while preserving OHLCV integrity.
 */
export function aggregateCandles(candles: Candle[], bucketSeconds: number): Candle[] {
  if (candles.length === 0 || bucketSeconds <= 0) return candles;
  const buckets = new Map<number, Candle>();
  for (const c of candles) {
    const bucketTime = Math.floor(c.time / bucketSeconds) * bucketSeconds;
    const existing = buckets.get(bucketTime);
    if (!existing) {
      buckets.set(bucketTime, {
        time: bucketTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume = Number((existing.volume + c.volume).toFixed(2));
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

/**
 * Resolves a Binance tokenized stock spot (GOOGLB/USDT, SPCXB/USDT, ANTB/USDT) or stock perpetual
 * (ANT/USDT:PERP, GOOGL/USDT:PERP, AVGO/USDT:PERP) symbol to its underlying Yahoo Finance equity
 * ticker via the unified equityAnchor registry so multi-year pre-listing K-line history can be
 * seamlessly stitched.
 */
export function resolveTokenizedEquityYahooTicker(symbol: SymbolId): string | null {
  return resolveTokenizedEquityAnchor(symbol)?.yahooTicker ?? null;
}

/**
 * Prepends strictly older historical candles before newer live candles (deduplicating overlaps)
 * so newer exchange listings (e.g. tokenized stocks) inherit multi-year historical K-line context
 * while preserving exact live exchange OHLCV from listing onward.
 */
export function stitchHistoricalCandles(
  olderCandles: Candle[],
  newerCandles: Candle[],
  maxBars: number
): Candle[] {
  if (newerCandles.length === 0) return olderCandles.slice(-maxBars);
  if (olderCandles.length === 0) return newerCandles.slice(-maxBars);

  const earliestNewTime = newerCandles[0].time;
  const preListing = olderCandles.filter((c) => c.time < earliestNewTime);
  if (preListing.length === 0) return newerCandles.slice(-maxBars);

  const combined = [...preListing, ...newerCandles];
  return combined.length > maxBars ? combined.slice(-maxBars) : combined;
}

/**
 * Parses a Yahoo Finance v8 chart API payload into clean OHLCV candles and quote metadata.
 */
export function parseYahooChartResponse(
  payload: unknown,
  timeframe: Timeframe,
  limit: number,
  precision = 2
): { candles: Candle[]; quote?: LiveQuoteSnapshot } | null {
  const root = payload as {
    chart?: {
      result?: Array<{
        meta?: {
          regularMarketPrice?: number;
          previousClose?: number;
          chartPreviousClose?: number;
          regularMarketChangePercent?: number;
          regularMarketDayHigh?: number;
          regularMarketDayLow?: number;
          regularMarketVolume?: number;
        };
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            open?: Array<number | null>;
            high?: Array<number | null>;
            low?: Array<number | null>;
            close?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
        };
      }>;
    };
  };

  const result = root?.chart?.result?.[0];
  if (!result) return null;

  const timestamps = result.timestamp ?? [];
  const quoteSeries = result.indicators?.quote?.[0];
  if (!quoteSeries || timestamps.length === 0) return null;

  const round = (v: number) => Number(v.toFixed(precision));
  const rawCandles: Candle[] = [];
  let lastTime = -1;

  for (let i = 0; i < timestamps.length; i++) {
    const t = Number(timestamps[i]);
    const o = quoteSeries.open?.[i];
    const h = quoteSeries.high?.[i];
    const l = quoteSeries.low?.[i];
    const c = quoteSeries.close?.[i];
    const v = quoteSeries.volume?.[i] ?? 0;

    if (
      !Number.isFinite(t) ||
      t <= lastTime ||
      typeof o !== 'number' ||
      typeof h !== 'number' ||
      typeof l !== 'number' ||
      typeof c !== 'number' ||
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c) ||
      o <= 0 ||
      c <= 0
    ) {
      continue;
    }

    lastTime = t;
    rawCandles.push({
      time: Math.floor(t),
      open: round(o),
      high: round(Math.max(o, h, l, c)),
      low: round(Math.min(o, h, l, c)),
      close: round(c),
      volume: Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0,
    });
  }

  if (rawCandles.length === 0) return null;

  const candles =
    timeframe === '4h' ? aggregateCandles(rawCandles, 14400).slice(-limit) : rawCandles.slice(-limit);

  const meta = result.meta;
  const lastBar = candles[candles.length - 1];
  const prevBar = candles[Math.max(0, candles.length - 2)];
  const price =
    typeof meta?.regularMarketPrice === 'number' && meta.regularMarketPrice > 0
      ? round(meta.regularMarketPrice)
      : lastBar.close;

  let change24hPct = 0;
  if (typeof meta?.regularMarketChangePercent === 'number' && Number.isFinite(meta.regularMarketChangePercent)) {
    change24hPct = Number(meta.regularMarketChangePercent.toFixed(2));
  } else {
    const prevClose = meta?.previousClose ?? meta?.chartPreviousClose ?? prevBar.close;
    if (prevClose > 0) {
      change24hPct = Number((((price - prevClose) / prevClose) * 100).toFixed(2));
    }
  }

  const high24h =
    typeof meta?.regularMarketDayHigh === 'number' && meta.regularMarketDayHigh > 0
      ? round(meta.regularMarketDayHigh)
      : Math.max(...candles.slice(-24).map((b) => b.high));
  const low24h =
    typeof meta?.regularMarketDayLow === 'number' && meta.regularMarketDayLow > 0
      ? round(meta.regularMarketDayLow)
      : Math.min(...candles.slice(-24).map((b) => b.low));
  const vol =
    typeof meta?.regularMarketVolume === 'number' && meta.regularMarketVolume > 0
      ? meta.regularMarketVolume * price
      : lastBar.volume * price;

  return {
    candles,
    quote: {
      price,
      change24hPct,
      high24h,
      low24h,
      volume24hQuote: vol,
      source: 'live-yahoo',
    },
  };
}

// ============================================================================
// Upstream Fetchers with Bounded Caching & Strict Host Allowlists
// ============================================================================

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const searchCache = new Map<string, CacheEntry<MarketSearchHit[]>>();
const klinesCache = new Map<string, CacheEntry<KlinesFetchResult>>();
const quoteCache = new Map<string, CacheEntry<LiveQuoteSnapshot>>();
/** Longer-lived stale-while-revalidate cache of verified real exchange quotes (never simulated) */
const lastRealQuoteCache = new Map<string, CacheEntry<LiveQuoteSnapshot>>();
const LAST_REAL_QUOTE_TTL_MS = 10 * 60_000;

function recordRealQuote(symbol: SymbolId, snapshot: LiveQuoteSnapshot, shortTtlMs = 2_000): void {
  if (snapshot.source === 'simulated-feed' || !Number.isFinite(snapshot.price) || snapshot.price <= 0) {
    return;
  }
  const now = Date.now();
  quoteCache.set(symbol, { value: snapshot, expiresAt: now + shortTtlMs });
  if (lastRealQuoteCache.size > 200) {
    lastRealQuoteCache.clear();
  }
  lastRealQuoteCache.set(symbol, { value: snapshot, expiresAt: now + LAST_REAL_QUOTE_TTL_MS });
}

export function clearMarketDataQuoteCachesForTest(): void {
  quoteCache.clear();
  lastRealQuoteCache.clear();
}

interface BinanceTickerEntry {
  symbol: string;
  base: string;
  price: number;
  changePct: number;
  high24h: number;
  low24h: number;
  quoteVolume: number;
}

let binanceUniverseCache: CacheEntry<BinanceTickerEntry[]> | null = null;
let binanceFuturesUniverseCache: CacheEntry<BinanceTickerEntry[]> | null = null;

function resolveBinancePublicSpotEndpoint(): { baseUrl: string; headers: Record<string, string> } {
  const proxyBase = parseBinanceProxyBaseUrl(process.env.BINANCE_API_BASE_URL);
  const proxyToken = String(process.env.BINANCE_PROXY_TOKEN ?? '').trim();
  if (proxyBase) {
    return {
      baseUrl: proxyBase,
      headers: proxyToken ? { 'X-Proxy-Token': proxyToken } : {},
    };
  }
  return { baseUrl: 'https://api.binance.com', headers: {} };
}

function resolveBinancePublicFuturesEndpoint(): { baseUrl: string; headers: Record<string, string> } {
  const futuresProxy = parseBinanceProxyBaseUrl(process.env.BINANCE_FUTURES_BASE_URL);
  const proxyToken = String(process.env.BINANCE_PROXY_TOKEN ?? '').trim();
  if (futuresProxy) {
    return {
      baseUrl: futuresProxy,
      headers: proxyToken ? { 'X-Proxy-Token': proxyToken } : {},
    };
  }
  return { baseUrl: 'https://fapi.binance.com', headers: {} };
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
  extraHeaders?: Record<string, string>
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, text/plain, */*',
        ...(extraHeaders ?? {}),
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function getBinanceUniverse(fetchImpl: typeof fetch = fetch): Promise<BinanceTickerEntry[]> {
  const now = Date.now();
  if (binanceUniverseCache && binanceUniverseCache.expiresAt > now) {
    return binanceUniverseCache.value;
  }
  const ep = resolveBinancePublicSpotEndpoint();
  let raw = await fetchJsonWithTimeout(
    `${ep.baseUrl}/api/v3/ticker/24hr`,
    4800,
    fetchImpl,
    ep.headers
  );
  if (!Array.isArray(raw) && ep.baseUrl !== 'https://api.binance.com') {
    raw = await fetchJsonWithTimeout('https://api.binance.com/api/v3/ticker/24hr', 3500, fetchImpl);
  }
  if (!Array.isArray(raw)) return binanceUniverseCache?.value ?? [];

  const parsed: BinanceTickerEntry[] = [];
  for (const row of raw as Array<Record<string, unknown>>) {
    const sym = String(row.symbol ?? '');
    if (!sym.endsWith('USDT') || sym.length < 6) continue;
    const base = sym.slice(0, -4);
    if (!/^[A-Z0-9]{2,10}$/.test(base)) continue;
    const price = Number(row.lastPrice);
    const quoteVolume = Number(row.quoteVolume);
    const isKnownStock = Boolean(resolveTokenizedEquityAnchor(`${base}/USDT`));
    if (
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(quoteVolume) ||
      (!isKnownStock && quoteVolume < 30000)
    ) {
      continue;
    }
    parsed.push({
      symbol: sym,
      base,
      price,
      changePct: Number(Number(row.priceChangePercent ?? 0).toFixed(2)),
      high24h: Number(row.highPrice ?? price),
      low24h: Number(row.lowPrice ?? price),
      quoteVolume,
    });
  }

  parsed.sort((a, b) => b.quoteVolume - a.quoteVolume);
  binanceUniverseCache = { value: parsed, expiresAt: now + 90_000 };
  return parsed;
}

async function getBinanceFuturesUniverse(
  fetchImpl: typeof fetch = fetch
): Promise<BinanceTickerEntry[]> {
  const now = Date.now();
  if (binanceFuturesUniverseCache && binanceFuturesUniverseCache.expiresAt > now) {
    return binanceFuturesUniverseCache.value;
  }
  const ep = resolveBinancePublicFuturesEndpoint();
  let raw = await fetchJsonWithTimeout(
    `${ep.baseUrl}/fapi/v1/ticker/24hr`,
    4500,
    fetchImpl,
    ep.headers
  );
  if (!Array.isArray(raw) && ep.baseUrl !== 'https://fapi.binance.com') {
    raw = await fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/ticker/24hr', 4000, fetchImpl);
  }
  if (!Array.isArray(raw)) return binanceFuturesUniverseCache?.value ?? [];

  const parsed: BinanceTickerEntry[] = [];
  for (const row of raw as Array<Record<string, unknown>>) {
    const sym = String(row.symbol ?? '');
    if (!sym.endsWith('USDT') || sym.length < 6) continue;
    const base = sym.slice(0, -4);
    if (!/^[A-Z0-9]{2,10}$/.test(base)) continue;
    const price = Number(row.lastPrice);
    const quoteVolume = Number(row.quoteVolume);
    const isKnownStock = Boolean(resolveTokenizedEquityAnchor(`${base}/USDT:PERP`));
    if (
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(quoteVolume) ||
      (!isKnownStock && quoteVolume < 100000)
    ) {
      continue;
    }
    parsed.push({
      symbol: sym,
      base,
      price,
      changePct: Number(Number(row.priceChangePercent ?? 0).toFixed(2)),
      high24h: Number(row.highPrice ?? price),
      low24h: Number(row.lowPrice ?? price),
      quoteVolume,
    });
  }

  parsed.sort((a, b) => b.quoteVolume - a.quoteVolume);
  binanceFuturesUniverseCache = { value: parsed, expiresAt: now + 90_000 };
  return parsed;
}

const CRYPTO_CN_ALIASES: Record<string, string[]> = {
  BTC: ['比特币', '大饼', 'bitcoin'],
  ETH: ['以太坊', '二饼', 'ethereum'],
  SOL: ['索拉纳', 'solana'],
  DOGE: ['狗狗币', 'dogecoin'],
  XRP: ['瑞波', '瑞波币', 'ripple'],
  BNB: ['币安币', 'binance', '币安', 'bian'],
  ADA: ['艾达币', 'cardano'],
  PEPE: ['佩佩', '青蛙'],
  SUI: ['sui'],
  AVAX: ['雪崩', 'avalanche'],
  LINK: ['chainlink', '林克'],
  LTC: ['莱特币', 'litecoin'],
  TON: ['toncoin'],
  TRX: ['波场', 'tron'],
  SHIB: ['柴犬币', 'shiba'],
  // Binance TradFi Stock Perpetuals & Tokenized Stocks
  AAPL: ['苹果', 'apple', '币安苹果', 'aapl', 'bian'],
  AAPLB: ['苹果', 'apple', '币安苹果', 'aapl', 'bian'],
  AVGO: ['博通', 'broadcom', 'avgo', '币安博通'],
  AVGOB: ['博通', 'broadcom', 'avgo', '币安博通'],
  GOOGL: ['谷歌', 'google', 'alphabet', '币安谷歌', 'googl', 'bian'],
  GOOGLB: ['谷歌', 'google', 'alphabet', '币安谷歌', 'googl', 'bian'],
  NVDA: ['英伟达', 'nvidia', '币安英伟达', 'nvda', 'bian'],
  NVDAB: ['英伟达', 'nvidia', '币安英伟达', 'nvda', 'bian'],
  TSLA: ['特斯拉', 'tesla', '币安特斯拉', 'tsla', 'bian'],
  TSLAB: ['特斯拉', 'tesla', '币安特斯拉', 'tsla', 'bian'],
  MSFT: ['微软', 'microsoft', 'msft'],
  MSFTB: ['微软', 'microsoft', 'msft'],
  AMZN: ['亚马逊', 'amazon', 'amzn'],
  AMZNB: ['亚马逊', 'amazon', 'amzn'],
  META: ['meta', '脸书', 'facebook'],
  METAB: ['meta', '脸书', 'facebook'],
  AMD: ['超威', '超威半导体', 'amd'],
  AMDB: ['超威', '超威半导体', 'amd'],
  TSM: ['台积电', 'tsmc', 'tsm'],
  TSMB: ['台积电', 'tsmc', 'tsm'],
  PLTR: ['palantir', '帕兰蒂尔', 'pltr'],
  PLTRB: ['palantir', '帕兰蒂尔', 'pltr'],
  MU: ['美光', '美光科技', 'micron', 'mu'],
  MUB: ['美光', '美光科技', 'micron', 'mu'],
  NFLX: ['奈飞', '网飞', 'netflix', 'nflx'],
  NFLXB: ['奈飞', '网飞', 'netflix', 'nflx'],
  ORCL: ['甲骨文', 'oracle', 'orcl'],
  ORCLB: ['甲骨文', 'oracle', 'orcl'],
  INTC: ['英特尔', 'intel', 'intc'],
  INTCB: ['英特尔', 'intel', 'intc'],
  ARM: ['安谋', 'arm'],
  ARMB: ['安谋', 'arm'],
  ASML: ['阿斯麦', 'asml'],
  ASMLB: ['阿斯麦', 'asml'],
  SPCX: ['spacex', '星舰', 'spcx'],
  SPCXB: ['spacex', '星舰', 'spcx'],
  SMCI: ['超微电脑', 'smci'],
  SMCIB: ['超微电脑', 'smci'],
  LLY: ['礼来', 'lilly', 'lly'],
  LLYB: ['礼来', 'lilly', 'lly'],
  COST: ['开市客', 'costco', 'cost'],
  COSTB: ['开市客', 'costco', 'cost'],
  BABA: ['阿里巴巴', '阿里', 'alibaba', 'baba'],
  BABAB: ['阿里巴巴', '阿里', 'alibaba', 'baba'],
  HOOD: ['robinhood', 'hood'],
  HOODB: ['robinhood', 'hood'],
  CRCL: ['circle', 'crcl'],
  CRCLB: ['circle', 'crcl'],
  COIN: ['coinbase', 'coin'],
  COINB: ['coinbase', 'coin'],
  MSTR: ['微策略', 'microstrategy', 'mstr'],
  MSTRB: ['微策略', 'microstrategy', 'mstr'],
  QQQ: ['纳指', '纳斯达克', 'qqq'],
  QQQB: ['纳指', '纳斯达克', 'qqq'],
  SPY: ['标普', '标普500', 'spy'],
  SPYB: ['标普', '标普500', 'spy'],
  SOXX: ['半导体', '费城半导体', 'soxx'],
  SOXXB: ['半导体', '费城半导体', 'soxx'],
  TQQQ: ['三倍纳指', '做多纳指', 'tqqq'],
  TQQQB: ['三倍纳指', '做多纳指', 'tqqq'],
  SQQQ: ['三倍做空纳指', '做空纳指', 'sqqq'],
  SQQQB: ['三倍做空纳指', '做空纳指', 'sqqq'],
  ANT: ['anthropic', 'claude', '克劳德', 'ant'],
  ANTB: ['anthropic', 'claude', '克劳德', 'ant'],
  MUU: ['两倍美光', '2倍美光', '美光', 'muu'],
  MUUB: ['两倍美光', '2倍美光', '美光', 'muu'],
  BRKB: ['伯克希尔', '巴菲特', 'berkshire', 'brk'],
  BRKBB: ['伯克希尔', '巴菲特', 'berkshire', 'brk'],
  CRWV: ['coreweave', 'crwv'],
  CRWVB: ['coreweave', 'crwv'],
  NBIS: ['nebius', 'nbis'],
  NBISB: ['nebius', 'nbis'],
  RDDT: ['reddit', 'rddt'],
  RDDTB: ['reddit', 'rddt'],
  RKLB: ['rocket lab', '火箭实验室', 'rklb'],
  RKLBB: ['rocket lab', '火箭实验室', 'rklb'],
  TENCENT: ['腾讯', 'tencent', 'tcehy'],
  TENCENTB: ['腾讯', 'tencent', 'tcehy'],
  XIAOMI: ['小米', 'xiaomi', 'xiacf'],
  XIAOMIB: ['小米', 'xiaomi', 'xiacf'],
};

async function searchBinanceHits(
  query: string,
  fetchImpl: typeof fetch = fetch
): Promise<MarketSearchHit[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const [spotUniverse, futuresUniverse] = await Promise.all([
    getBinanceUniverse(fetchImpl),
    getBinanceFuturesUniverse(fetchImpl),
  ]);

  const hits: MarketSearchHit[] = [];

  const matchEntry = (item: BinanceTickerEntry): boolean => {
    const baseLower = item.base.toLowerCase();
    const pairLower = item.symbol.toLowerCase();
    const aliases = CRYPTO_CN_ALIASES[item.base] ?? [];
    const anchor = resolveTokenizedEquityAnchor(`${item.base}/USDT`);
    const strippedB = baseLower.endsWith('b') && anchor
      ? baseLower.slice(0, -1)
      : '';
    return (
      baseLower === q ||
      pairLower === q ||
      (strippedB !== '' && (strippedB === q || strippedB.startsWith(q))) ||
      baseLower.startsWith(q) ||
      `${baseLower}/usdt` === q ||
      `${baseLower}/usdt:perp` === q ||
      aliases.some((a) => a.includes(q) || q.includes(a))
    );
  };

  // 1. Prioritize Binance USDT-M Perpetuals (supports Long & Short directly, including AAPLUSDT / GOOGLUSDT / NVDAUSDT / BTCUSDT)
  let futuresCount = 0;
  for (const item of futuresUniverse) {
    if (!matchEntry(item)) continue;
    const canonical = `${item.base}/USDT:PERP`;
    if (!isValidCanonicalSymbol(canonical)) continue;

    const precision = item.price >= 100 ? 2 : item.price >= 1 ? 3 : item.price >= 0.01 ? 4 : 6;
    const aliases = CRYPTO_CN_ALIASES[item.base] ?? [];
    const anchor = resolveTokenizedEquityAnchor(canonical);
    const isStock = Boolean(anchor);
    const cnLabel = aliases[0] ? `${aliases[0]} ` : anchor ? `${anchor.displayName} ` : '';
    const inferred = inferSymbolMeta(canonical, {
      name: isStock ? `${cnLabel}${item.base} 币安永续 (可做多/做空)` : `${item.base} U本位永续${cnLabel ? ` (${aliases[0]})` : ''}`,
      basePrice: item.price,
      precision,
      marketType: 'FUTURES',
      supportsShort: true,
    });

    hits.push({
      symbol: canonical,
      name: inferred.name,
      assetClass: 'CRYPTO',
      currency: 'USDT',
      defaultVenue: 'binance',
      exchangeLabel: 'Binance U本位永续 · 可做空',
      lotSize: inferred.lotSize,
      precision,
      qtyPrecision: inferred.qtyPrecision,
      contractMultiplier: 1,
      settlementRule: 'T+0',
      tradingHours: '24×7 U本位永续 (做多/做空)',
      binancePair: item.symbol,
      marketType: 'FUTURES',
      supportsShort: true,
      livePrice: item.price,
      changePct: item.changePct,
      provider: 'binance',
    });

    futuresCount += 1;
    if (futuresCount >= 5) break;
  }

  // 2. Also include Binance Spot (including tokenized stock tokens like AAPLB/USDT, GOOGLB/USDT)
  let spotCount = 0;
  for (const item of spotUniverse) {
    if (!matchEntry(item)) continue;
    const canonical = `${item.base}/USDT`;
    if (!isValidCanonicalSymbol(canonical)) continue;

    const precision = item.price >= 100 ? 2 : item.price >= 1 ? 3 : item.price >= 0.01 ? 4 : 6;
    const aliases = CRYPTO_CN_ALIASES[item.base] ?? [];
    const anchor = resolveTokenizedEquityAnchor(canonical);
    const isStock = Boolean(anchor);
    const cnLabel = aliases[0] ? ` (${aliases[0]})` : '';
    const inferred = inferSymbolMeta(canonical, {
      name: isStock ? `${aliases[0] ?? anchor?.displayName ?? item.base} ${item.base} 币安股票现货` : `${item.base} 现货${cnLabel}`,
      basePrice: item.price,
      precision,
      marketType: 'SPOT',
      supportsShort: isStock,
    });

    hits.push({
      symbol: canonical,
      name: inferred.name,
      assetClass: 'CRYPTO',
      currency: 'USDT',
      defaultVenue: 'binance',
      exchangeLabel: isStock ? 'Binance 股票代币现货' : 'Binance 现货',
      lotSize: inferred.lotSize,
      precision,
      qtyPrecision: inferred.qtyPrecision,
      contractMultiplier: 1,
      settlementRule: 'T+0',
      tradingHours: '24×7 全天候',
      binancePair: item.symbol,
      marketType: 'SPOT',
      supportsShort: isStock,
      livePrice: item.price,
      changePct: item.changePct,
      provider: 'binance',
    });

    spotCount += 1;
    if (spotCount >= 5) break;
  }

  return hits;
}

async function searchEastMoneyHits(
  query: string,
  fetchImpl: typeof fetch = fetch
): Promise<MarketSearchHit[]> {
  const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(
    query
  )}&type=14&token=D43BF722C8E33BDC906FB84D85E326E8&count=16`;
  const data = (await fetchJsonWithTimeout(url, UPSTREAM_TIMEOUT_MS, fetchImpl)) as {
    QuotationCodeTable?: { Data?: EastMoneyRawItem[] };
  } | null;

  const rows = data?.QuotationCodeTable?.Data;
  if (!Array.isArray(rows)) return [];

  const isNumericQuery = /^\d+$/.test(query.trim());
  const hits: MarketSearchHit[] = [];
  for (const row of rows) {
    const normalized = normalizeEastMoneyHit(row);
    if (!normalized) continue;
    if (normalized.symbol.endsWith('.HK') && !isNumericQuery) {
      const numCode = Number(normalized.symbol.replace('.HK', ''));
      // Keep HKEX main-board equities & ETFs (00001-09999); skip warrants (1xxxx-2xxxx), CBBCs (5xxxx-6xxxx), RMB dual-counters (8xxxx)
      if (!Number.isFinite(numCode) || numCode >= 10000) {
        continue;
      }
    }
    hits.push(normalized);
  }
  return hits;
}

async function fetchYahooJsonWithFailover(
  pathAndQuery: string,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch
): Promise<unknown | null> {
  const primary = await fetchJsonWithTimeout(
    `https://query1.finance.yahoo.com${pathAndQuery}`,
    timeoutMs,
    fetchImpl
  );
  if (primary) return primary;
  return fetchJsonWithTimeout(
    `https://query2.finance.yahoo.com${pathAndQuery}`,
    timeoutMs,
    fetchImpl
  );
}

async function searchYahooHits(
  query: string,
  fetchImpl: typeof fetch = fetch
): Promise<MarketSearchHit[]> {
  const path = `/v1/finance/search?q=${encodeURIComponent(
    query
  )}&quotesCount=10&newsCount=0&enableFuzzyQuery=false`;
  const data = (await fetchYahooJsonWithFailover(path, UPSTREAM_TIMEOUT_MS, fetchImpl)) as {
    quotes?: YahooRawQuote[];
  } | null;

  const quotes = data?.quotes;
  if (!Array.isArray(quotes)) return [];

  const hits: MarketSearchHit[] = [];
  for (const q of quotes) {
    const normalized = normalizeYahooHit(q);
    if (normalized) hits.push(normalized);
  }
  return hits;
}

/**
 * Searches global equities (HK / A-share / US) and Crypto markets in real time
 * by aggregating EastMoney Suggest API, Yahoo Finance Search API, and Binance Spot Universe.
 */
export async function searchGlobalMarketSymbols(params: {
  query: string;
  assetFilter?: 'ALL' | AssetClass;
  fetchImpl?: typeof fetch;
}): Promise<{ query: string; hits: MarketSearchHit[]; providers: string[] }> {
  const cleanQuery = params.query.replace(/[\r\n\t\x00-\x1f]/g, '').trim().slice(0, 48);
  const assetFilter = params.assetFilter ?? 'ALL';
  const fetchImpl = params.fetchImpl ?? fetch;

  if (!cleanQuery) {
    return { query: '', hits: [], providers: [] };
  }

  const cacheKey = `${cleanQuery.toLowerCase()}::${assetFilter}`;
  const now = Date.now();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return { query: cleanQuery, hits: cached.value, providers: ['cache'] };
  }

  const [emRes, yhRes, bnRes] = await Promise.allSettled([
    assetFilter === 'CRYPTO' ? Promise.resolve([]) : searchEastMoneyHits(cleanQuery, fetchImpl),
    searchYahooHits(cleanQuery, fetchImpl),
    // Also query Binance when user searches under US_HK_EQUITY or ALL so Binance stock perpetuals/tokens (AAPL/GOOGL/NVDA/TSLA) always show up
    assetFilter === 'CN_ASHARE_FUTURES'
      ? Promise.resolve([])
      : searchBinanceHits(cleanQuery, fetchImpl),
  ]);

  const providers: string[] = [];
  const emHits = emRes.status === 'fulfilled' ? emRes.value : [];
  const yhHits = yhRes.status === 'fulfilled' ? yhRes.value : [];
  const bnHits = bnRes.status === 'fulfilled' ? bnRes.value : [];

  if (emHits.length > 0) providers.push('eastmoney');
  if (yhHits.length > 0) providers.push('yahoo');
  if (bnHits.length > 0) providers.push('binance');

  // Deduplicate by canonical symbol — prefer EastMoney's Chinese display name & Binance's live crypto/perp quote
  const bySymbol = new Map<SymbolId, MarketSearchHit>();
  const addHit = (hit: MarketSearchHit) => {
    const isBinanceStockAlias =
      hit.provider === 'binance' && Boolean(resolveTokenizedEquityAnchor(hit.symbol));
    if (
      assetFilter !== 'ALL' &&
      hit.assetClass !== assetFilter &&
      !(assetFilter === 'US_HK_EQUITY' && isBinanceStockAlias)
    ) {
      return;
    }
    const existing = bySymbol.get(hit.symbol);
    if (!existing) {
      bySymbol.set(hit.symbol, hit);
      return;
    }
    if (hit.livePrice !== undefined && existing.livePrice === undefined) {
      existing.livePrice = hit.livePrice;
      existing.changePct = hit.changePct;
    }
  };

  for (const h of bnHits) addHit(h);
  for (const h of emHits) addHit(h);
  for (const h of yhHits) addHit(h);

  const qUpper = cleanQuery.toUpperCase();
  const scoreHit = (h: MarketSearchHit): number => {
    const sym = h.symbol.toUpperCase();
    const base = sym.replace(/(\/USDT:PERP|\/USDT|\.US|\.HK|\.SH|\.SZ|\.CFFEX)$/, '');
    const anchor = resolveTokenizedEquityAnchor(sym);
    const strippedB = anchor ? anchor.futuresBase : base;
    let score = 10;
    if (sym === qUpper || base === qUpper || strippedB === qUpper) score = 100;
    else if (base.startsWith(qUpper) || strippedB.startsWith(qUpper)) score = 65;
    else if (h.name.toUpperCase().includes(qUpper)) score = 55;
    // Slight priority boost for directly tradable Binance perpetuals & stock tokens
    if (h.provider === 'binance' && h.marketType === 'FUTURES') score += 12;
    else if (h.provider === 'binance') score += 8;
    return score;
  };

  const merged = Array.from(bySymbol.values())
    .sort((a, b) => scoreHit(b) - scoreHit(a))
    .slice(0, 14);
  if (searchCache.size > 200) searchCache.clear();
  searchCache.set(cacheKey, { value: merged, expiresAt: now + 45_000 });

  return { query: cleanQuery, hits: merged, providers };
}

function getYahooIntervalParams(timeframe: Timeframe): { interval: string; range: string } {
  switch (timeframe) {
    case '1m':
      return { interval: '1m', range: '5d' };
    case '5m':
      return { interval: '5m', range: '1mo' };
    case '15m':
      return { interval: '15m', range: '1mo' };
    case '1h':
      return { interval: '1h', range: '6mo' };
    case '4h':
      return { interval: '1h', range: '1y' };
    case '1d':
      return { interval: '1d', range: '10y' };
    case '1w':
      // Yahoo silently downgrades interval=1wk&range=max to monthly bars; 15y returns true 7-day weekly candles (~780 bars)
      return { interval: '1wk', range: '15y' };
    case '1M':
      return { interval: '1mo', range: 'max' };
    default:
      return { interval: '1d', range: '10y' };
  }
}

const BINANCE_MAX_PER_CALL = 1000;
const BINANCE_MAX_PAGES = 6;

async function fetchBinanceKlinesRaw(
  binancePair: string,
  timeframe: Timeframe,
  limit: number,
  fetchImpl: typeof fetch = fetch,
  isFutures = false
): Promise<Candle[] | null> {
  const target = Math.max(60, Math.min(6000, Math.floor(limit)));
  const maxPages = Math.min(BINANCE_MAX_PAGES, Math.ceil(target / BINANCE_MAX_PER_CALL));
  const byTime = new Map<number, Candle>();
  let endTimeMs: number | null = null;
  let fetchedAny = false;

  const ep = isFutures ? resolveBinancePublicFuturesEndpoint() : resolveBinancePublicSpotEndpoint();
  const apiPath = isFutures ? '/fapi/v1/klines' : '/api/v3/klines';
  const fallbackBase = isFutures ? 'https://fapi.binance.com' : 'https://api.binance.com';

  for (let page = 0; page < maxPages; page++) {
    const remaining = target - byTime.size;
    if (remaining <= 0) break;
    const batchLimit = Math.min(BINANCE_MAX_PER_CALL, remaining);
    const qs = new URLSearchParams({
      symbol: binancePair,
      interval: timeframe,
      limit: String(batchLimit),
    });
    if (endTimeMs !== null) {
      qs.set('endTime', String(endTimeMs));
    }
    const timeoutMs = page === 0 ? 5500 : 4500;
    let raw = await fetchJsonWithTimeout(
      `${ep.baseUrl}${apiPath}?${qs.toString()}`,
      timeoutMs,
      fetchImpl,
      ep.headers
    );
    if ((!Array.isArray(raw) || raw.length === 0) && ep.baseUrl !== fallbackBase) {
      raw = await fetchJsonWithTimeout(`${fallbackBase}${apiPath}?${qs.toString()}`, timeoutMs, fetchImpl);
    }
    if (!Array.isArray(raw) || raw.length === 0) {
      break;
    }
    fetchedAny = true;

    let earliestMs = Number.POSITIVE_INFINITY;
    for (const arr of raw as Array<(string | number)[]>) {
      const openMs = Number(arr[0]);
      if (!Number.isFinite(openMs) || openMs <= 0) continue;
      if (openMs < earliestMs) earliestMs = openMs;
      const tSec = Math.floor(openMs / 1000);
      if (!byTime.has(tSec)) {
        byTime.set(tSec, {
          time: tSec,
          open: Number(arr[1]),
          high: Number(arr[2]),
          low: Number(arr[3]),
          close: Number(arr[4]),
          volume: Number(arr[5]),
        });
      }
    }

    // Stop early when Binance returns fewer bars than requested (reached listing date)
    if (raw.length < batchLimit || !Number.isFinite(earliestMs)) {
      break;
    }
    endTimeMs = earliestMs - 1;
  }

  if (!fetchedAny || byTime.size === 0) return null;
  const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  return sorted.length > target ? sorted.slice(-target) : sorted;
}

async function fetchYahooKlinesRaw(
  symbol: SymbolId,
  timeframe: Timeframe,
  limit: number,
  fetchImpl: typeof fetch = fetch,
  yahooTickerOverride?: string
): Promise<{ candles: Candle[]; quote?: LiveQuoteSnapshot } | null> {
  const yahooTicker = yahooTickerOverride ?? toYahooTicker(symbol);
  const { interval, range } = getYahooIntervalParams(timeframe);
  const meta = getSymbolMeta(symbol);

  const path = `/v8/finance/chart/${encodeURIComponent(
    yahooTicker
  )}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}&includePrePost=false`;

  const timeoutMs = timeframe === '1d' || timeframe === '1w' || timeframe === '1M' ? 6500 : 4800;
  const payload = await fetchYahooJsonWithFailover(path, timeoutMs, fetchImpl);
  if (!payload) return null;

  const parsed = parseYahooChartResponse(payload, timeframe, limit, meta.precision);
  if (parsed && parsed.candles.length >= 10) return parsed;

  // If intraday chart is empty (e.g. weekend/holiday on 1m), gracefully fallback to 15m Yahoo candles before simulated
  if (timeframe === '1m' || timeframe === '5m') {
    const fallbackPath = `/v8/finance/chart/${encodeURIComponent(
      yahooTicker
    )}?interval=15m&range=5d&includePrePost=false`;
    const fbPayload = await fetchYahooJsonWithFailover(fallbackPath, UPSTREAM_TIMEOUT_MS, fetchImpl);
    if (fbPayload) {
      return parseYahooChartResponse(fbPayload, '15m', limit, meta.precision);
    }
  }
  return parsed;
}

const TIMEFRAME_BARS_PER_24H: Record<Timeframe, number> = {
  '1m': 1440,
  '5m': 288,
  '15m': 96,
  '1h': 24,
  '4h': 6,
  '1d': 1,
  '1w': 1,
  '1M': 1,
};

/**
 * Computes true rolling 24H statistics from a candle series using the candle timeframe
 * (e.g. 288 bars on 5m, 96 bars on 15m, 24 bars on 1h, 1 prior bar on 1d+).
 */
export function computeRolling24hStatsFromCandles(
  candles: Candle[],
  timeframe: Timeframe
): {
  price: number;
  change24hPct: number;
  high24h: number;
  low24h: number;
  volume24hQuote: number;
} {
  if (candles.length === 0) {
    return { price: 0, change24hPct: 0, high24h: 0, low24h: 0, volume24hQuote: 0 };
  }
  const last = candles[candles.length - 1];
  const bars24h = TIMEFRAME_BARS_PER_24H[timeframe] ?? 24;
  const lookbackIdx = Math.max(0, candles.length - 1 - bars24h);
  const refBar = candles[lookbackIdx];
  const windowBars = candles.slice(Math.max(0, candles.length - bars24h));
  const high24h = Math.max(...windowBars.map((c) => c.high));
  const low24h = Math.min(...windowBars.map((c) => c.low));
  const volume24hQuote = windowBars.reduce((acc, c) => acc + c.volume * c.close, 0);
  const refPrice = refBar.close > 0 ? refBar.close : refBar.open;
  const change24hPct =
    refPrice > 0 ? Number((((last.close - refPrice) / refPrice) * 100).toFixed(2)) : 0;
  return {
    price: last.close,
    change24hPct,
    high24h,
    low24h,
    volume24hQuote,
  };
}

/**
 * Fetches REAL K-lines for ANY canonical global symbol:
 * - Crypto (/USDT): Paginated Binance Spot API (up to 4,000 bars / 10+ years) -> Yahoo Finance fallback
 * - Binance Tokenized Stocks (GOOGLB/USDT, AAPLB/USDT, etc.): Seamless pre-listing multi-year backfill from Yahoo Finance
 * - HK / US / A-Share / Futures: Multi-year Yahoo Finance Chart API (up to 10y daily / max weekly & monthly)
 * - Offline fallback: deterministic generator using inferred symbol rules
 */
export async function fetchRealKlines(
  symbol: SymbolId,
  timeframe: Timeframe,
  limit = DEFAULT_KLINE_LIMIT_BY_TIMEFRAME[timeframe],
  fetchImpl: typeof fetch = fetch,
  options?: { bypassCache?: boolean }
): Promise<KlinesFetchResult> {
  const safeLimit = Math.max(60, Math.min(6000, Math.floor(limit)));
  const cacheKey = `${symbol}::${timeframe}::${safeLimit}`;
  const now = Date.now();
  if (!options?.bypassCache) {
    const cached = klinesCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
  }

  const isLongHorizon = timeframe === '1d' || timeframe === '1w' || timeframe === '1M';
  const isFastIntraday = timeframe === '1m' || timeframe === '5m' || timeframe === '15m';
  const cacheTtlMs = isLongHorizon ? 45_000 : isFastIntraday ? 5_000 : 10_000;
  const meta = getSymbolMeta(symbol);

  if (symbol.endsWith('/USDT') || isPerpetualSymbol(symbol)) {
    const isPerp = isPerpetualSymbol(symbol);
    const binancePair = meta.binancePair ?? symbol.replace('/USDT:PERP', 'USDT').replace('/', '');
    let liveCandles = await fetchBinanceKlinesRaw(
      binancePair,
      timeframe,
      safeLimit,
      fetchImpl,
      isPerp
    );
    if (liveCandles && liveCandles.length >= 1) {
      // Backfill multi-year pre-listing history for Binance tokenized stocks (e.g. GOOGLB -> GOOGL)
      const underlyingYahoo = resolveTokenizedEquityYahooTicker(symbol);
      if (
        underlyingYahoo &&
        (timeframe === '1h' || timeframe === '4h' || isLongHorizon) &&
        liveCandles.length < Math.min(safeLimit, 320)
      ) {
        const equityHistory = await fetchYahooKlinesRaw(
          symbol,
          timeframe,
          safeLimit,
          fetchImpl,
          underlyingYahoo
        );
        if (equityHistory && equityHistory.candles.length > 0) {
          liveCandles = stitchHistoricalCandles(equityHistory.candles, liveCandles, safeLimit);
        }
      }

      if (liveCandles.length >= 10) {
        const last = liveCandles[liveCandles.length - 1];
        const rolling = computeRolling24hStatsFromCandles(liveCandles, timeframe);
        const cachedTicker = quoteCache.get(symbol);
        const hasFreshOfficialTicker =
          Boolean(cachedTicker && cachedTicker.expiresAt > now && cachedTicker.value.source === 'live-binance');
        const quote: LiveQuoteSnapshot = hasFreshOfficialTicker
          ? {
              ...cachedTicker!.value,
              price: last.close,
              high24h: Math.max(cachedTicker!.value.high24h, last.high),
              low24h: Math.min(cachedTicker!.value.low24h, last.low),
            }
          : {
              price: last.close,
              change24hPct: rolling.change24hPct,
              high24h: rolling.high24h,
              low24h: rolling.low24h,
              volume24hQuote: rolling.volume24hQuote,
              source: 'live-binance',
            };
        const result: KlinesFetchResult = {
          symbol,
          timeframe,
          source: 'live-binance',
          candles: liveCandles,
          quote,
        };
        recordRealQuote(symbol, quote, 2_000);
        if (klinesCache.size > 140) klinesCache.clear();
        klinesCache.set(cacheKey, { value: result, expiresAt: now + cacheTtlMs });
        return result;
      }
    }
  }

  // Real Yahoo Finance Chart API for HK, US, A-share, and non-Binance Crypto
  const yahooData = await fetchYahooKlinesRaw(symbol, timeframe, safeLimit, fetchImpl);
  if (yahooData && yahooData.candles.length >= 10) {
    const result: KlinesFetchResult = {
      symbol,
      timeframe,
      source: 'live-yahoo',
      candles: yahooData.candles,
      quote: yahooData.quote,
    };
    if (yahooData.quote) {
      recordRealQuote(symbol, yahooData.quote, 20_000);
    }
    if (klinesCache.size > 140) klinesCache.clear();
    klinesCache.set(cacheKey, { value: result, expiresAt: now + cacheTtlMs });
    return result;
  }

  const fallback = generateDeterministicCandles(symbol, timeframe, Math.min(safeLimit, 1500));
  return {
    symbol,
    timeframe,
    source: 'simulated-feed',
    candles: fallback,
  };
}

async function fetchSingleYahooQuote(
  symbol: SymbolId,
  fetchImpl: typeof fetch = fetch
): Promise<LiveQuoteSnapshot | null> {
  const now = Date.now();
  const cached = quoteCache.get(symbol);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  const yahooTicker = toYahooTicker(symbol);
  const meta = getSymbolMeta(symbol);
  const path = `/v8/finance/chart/${encodeURIComponent(
    yahooTicker
  )}?interval=1m&range=1d&includePrePost=true`;
  let payload = await fetchYahooJsonWithFailover(path, 3200, fetchImpl);
  let parsed = payload ? parseYahooChartResponse(payload, '1m', 5, meta.precision) : null;
  if (!parsed?.quote) {
    const fallbackPath = `/v8/finance/chart/${encodeURIComponent(
      yahooTicker
    )}?interval=1d&range=5d&includePrePost=true`;
    payload = await fetchYahooJsonWithFailover(fallbackPath, 3200, fetchImpl);
    parsed = payload ? parseYahooChartResponse(payload, '1d', 5, meta.precision) : null;
  }
  if (!parsed?.quote) return null;
  quoteCache.set(symbol, { value: parsed.quote, expiresAt: now + 4_000 });
  return parsed.quote;
}

/**
 * Fetches live multi-asset tickers for any list of canonical symbols
 * (Binance real-time 24hr API for Spot & USDT-M Futures + parallel real-time Yahoo quotes for Equities/HK/A-shares).
 */
export async function fetchRealMultiAssetTickers(
  requestedSymbols: SymbolId[] = SYMBOLS.map((s) => s.symbol),
  fetchImpl: typeof fetch = fetch
): Promise<{ source: MarketDataSource; tickers: Record<string, LiveQuoteSnapshot> }> {
  const uniqueSymbols = Array.from(
    new Set(requestedSymbols.filter((s) => isValidCanonicalSymbol(s)))
  ).slice(0, 50);

  const cryptoSpotSymbols = uniqueSymbols.filter((s) => s.endsWith('/USDT'));
  const cryptoPerpSymbols = uniqueSymbols.filter((s) => isPerpetualSymbol(s));
  const equitySymbols = uniqueSymbols.filter(
    (s) => !s.endsWith('/USDT') && !isPerpetualSymbol(s)
  );

  const combined: Record<string, LiveQuoteSnapshot> = {};
  let hasBinance = false;
  let hasYahoo = false;

  // 1a. Batch fetch Binance Spot 24hr tickers (with automatic per-symbol fallback if any custom pair isn't listed on Spot)
  if (cryptoSpotSymbols.length > 0) {
    const pairs = cryptoSpotSymbols.map((s) => s.replace('/', ''));
    const spotEp = resolveBinancePublicSpotEndpoint();
    const qs = `symbols=${encodeURIComponent(JSON.stringify(pairs))}`;
    let raw = await fetchJsonWithTimeout(
      `${spotEp.baseUrl}/api/v3/ticker/24hr?${qs}`,
      3000,
      fetchImpl,
      spotEp.headers
    );
    if (!Array.isArray(raw) && spotEp.baseUrl !== 'https://api.binance.com') {
      raw = await fetchJsonWithTimeout(`https://api.binance.com/api/v3/ticker/24hr?${qs}`, 2600, fetchImpl);
    }

    const ingestSpotRow = (
      item: {
        symbol?: string;
        lastPrice?: string;
        priceChangePercent?: string;
        highPrice?: string;
        lowPrice?: string;
        quoteVolume?: string;
      },
      explicitSym?: SymbolId
    ) => {
      const matched = explicitSym ?? cryptoSpotSymbols.find((s) => s.replace('/', '') === item.symbol);
      if (!matched) return;
      const price = Number(item.lastPrice);
      if (!Number.isFinite(price) || price <= 0) return;
      hasBinance = true;
      const snapshot: LiveQuoteSnapshot = {
        price,
        change24hPct: Number(Number(item.priceChangePercent ?? 0).toFixed(2)),
        high24h: Number(item.highPrice ?? price),
        low24h: Number(item.lowPrice ?? price),
        volume24hQuote: Number(item.quoteVolume ?? 0),
        source: 'live-binance',
      };
      combined[matched] = snapshot;
      recordRealQuote(matched, snapshot, 2_000);
    };

    if (Array.isArray(raw)) {
      for (const item of raw as Array<Record<string, string>>) {
        ingestSpotRow(item);
      }
    } else {
      // Fallback: query each Spot pair independently so one delisted/non-spot token never breaks BTC/ETH/SOL
      const settled = await Promise.allSettled(
        cryptoSpotSymbols.map(async (sym) => {
          const pair = sym.replace('/', '');
          let row = await fetchJsonWithTimeout(
            `${spotEp.baseUrl}/api/v3/ticker/24hr?symbol=${encodeURIComponent(pair)}`,
            2400,
            fetchImpl,
            spotEp.headers
          );
          if ((!row || typeof row !== 'object' || !('lastPrice' in row)) && spotEp.baseUrl !== 'https://api.binance.com') {
            row = await fetchJsonWithTimeout(
              `https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(pair)}`,
              2400,
              fetchImpl
            );
          }
          return { sym, row };
        })
      );
      for (const s of settled) {
        if (s.status === 'fulfilled' && s.value.row && typeof s.value.row === 'object') {
          ingestSpotRow(s.value.row as Record<string, string>, s.value.sym);
        }
      }
    }
  }

  // 1b. Fetch REAL-TIME Binance USDT-M Perpetual tickers directly per symbol (never stale 90s universe cache)
  if (cryptoPerpSymbols.length > 0) {
    const futEp = resolveBinancePublicFuturesEndpoint();
    const settledPerps = await Promise.allSettled(
      cryptoPerpSymbols.map(async (sym) => {
        const pair = sym.replace('/USDT:PERP', 'USDT');
        let row = await fetchJsonWithTimeout(
          `${futEp.baseUrl}/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(pair)}`,
          2600,
          fetchImpl,
          futEp.headers
        );
        if ((!row || typeof row !== 'object' || !('lastPrice' in row)) && futEp.baseUrl !== 'https://fapi.binance.com') {
          row = await fetchJsonWithTimeout(
            `https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(pair)}`,
            2400,
            fetchImpl
          );
        }
        // Lightweight real-price fallback if 24hr stats endpoint briefly rate-limits or times out
        if (!row || typeof row !== 'object' || !('lastPrice' in row)) {
          const pxRow =
            (await fetchJsonWithTimeout(
              `${futEp.baseUrl}/fapi/v1/ticker/price?symbol=${encodeURIComponent(pair)}`,
              2000,
              fetchImpl,
              futEp.headers
            )) ??
            (futEp.baseUrl !== 'https://fapi.binance.com'
              ? await fetchJsonWithTimeout(
                  `https://fapi.binance.com/fapi/v1/ticker/price?symbol=${encodeURIComponent(pair)}`,
                  2000,
                  fetchImpl
                )
              : null);
          if (pxRow && typeof pxRow === 'object' && 'price' in pxRow) {
            const prevReal = lastRealQuoteCache.get(sym)?.value;
            const px = Number((pxRow as Record<string, string>).price);
            if (Number.isFinite(px) && px > 0) {
              row = {
                lastPrice: String(px),
                priceChangePercent: String(prevReal?.change24hPct ?? 0),
                highPrice: String(prevReal ? Math.max(prevReal.high24h, px) : px),
                lowPrice: String(prevReal ? Math.min(prevReal.low24h, px) : px),
                quoteVolume: String(prevReal?.volume24hQuote ?? 0),
              };
            }
          }
        }
        return { sym, row };
      })
    );
    for (const res of settledPerps) {
      if (res.status !== 'fulfilled' || !res.value.row || typeof res.value.row !== 'object') continue;
      const item = res.value.row as Record<string, string>;
      const price = Number(item.lastPrice);
      if (!Number.isFinite(price) || price <= 0) continue;
      hasBinance = true;
      const snapshot: LiveQuoteSnapshot = {
        price,
        change24hPct: Number(Number(item.priceChangePercent ?? 0).toFixed(2)),
        high24h: Number(item.highPrice ?? price),
        low24h: Number(item.lowPrice ?? price),
        volume24hQuote: Number(item.quoteVolume ?? 0),
        source: 'live-binance',
      };
      combined[res.value.sym] = snapshot;
      recordRealQuote(res.value.sym, snapshot, 2_000);
    }
  }

  // 2. Parallel fetch Yahoo Finance live quotes for equities (US / HK / A-share)
  if (equitySymbols.length > 0) {
    const settled = await Promise.allSettled(
      equitySymbols.map(async (sym) => ({ sym, quote: await fetchSingleYahooQuote(sym, fetchImpl) }))
    );
    for (const res of settled) {
      if (res.status === 'fulfilled' && res.value.quote) {
        hasYahoo = true;
        combined[res.value.sym] = res.value.quote;
        recordRealQuote(res.value.sym, res.value.quote, 4_000);
      }
    }
  }

  // 3. Stale-while-revalidate real quote BEFORE deterministic fallback (never overwrite a known live symbol with fake prices)
  const fallbackNow = Date.now();
  for (const sym of uniqueSymbols) {
    if (combined[sym]) continue;
    const recentReal = lastRealQuoteCache.get(sym);
    if (recentReal && recentReal.expiresAt > fallbackNow) {
      combined[sym] = recentReal.value;
      if (recentReal.value.source === 'live-binance') hasBinance = true;
      if (recentReal.value.source === 'live-yahoo') hasYahoo = true;
      continue;
    }
    const sample = generateDeterministicCandles(sym, '1h', 48);
    const last = sample[sample.length - 1];
    const prev = sample[Math.max(0, sample.length - 24)];
    combined[sym] = {
      price: last.close,
      change24hPct: prev.close > 0 ? Number((((last.close - prev.close) / prev.close) * 100).toFixed(2)) : 0,
      high24h: Math.max(...sample.slice(-24).map((c) => c.high)),
      low24h: Math.min(...sample.slice(-24).map((c) => c.low)),
      volume24hQuote: last.volume * last.close * 24,
      source: 'simulated-feed',
    };
  }

  const source: MarketDataSource =
    hasBinance && hasYahoo
      ? 'live-multi'
      : hasBinance
        ? 'live-binance'
        : hasYahoo
          ? 'live-yahoo'
          : 'simulated-feed';

  return { source, tickers: combined };
}
