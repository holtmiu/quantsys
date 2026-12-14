import { resolveTokenizedEquityAnchor } from './equityAnchor.ts';
import type { AssetClass, Candle, ExchangeId, MarketType, SymbolId, Timeframe } from './types.ts';

export interface SymbolMeta {
  symbol: SymbolId;
  binancePair?: string;
  marketType?: MarketType;
  supportsShort?: boolean;
  name: string;
  assetClass: AssetClass;
  currency: 'USDT' | 'USD' | 'HKD' | 'CNY';
  defaultVenue: ExchangeId;
  basePrice: number;
  volatility: number;
  precision: number;
  qtyPrecision: number;
  lotSize: number;
  contractMultiplier: number;
  settlementRule: 'T+0' | 'T+1';
  tradingHours: string;
  seed: number;
}

export const SYMBOLS: SymbolMeta[] = [
  {
    symbol: 'BTC/USDT',
    binancePair: 'BTCUSDT',
    name: '比特币现货/永续',
    assetClass: 'CRYPTO',
    currency: 'USDT',
    defaultVenue: 'binance',
    basePrice: 94200,
    volatility: 0.0085,
    precision: 2,
    qtyPrecision: 4,
    lotSize: 0.0001,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '24×7 全天候',
    seed: 101,
  },
  {
    symbol: 'ETH/USDT',
    binancePair: 'ETHUSDT',
    name: '以太坊现货/永续',
    assetClass: 'CRYPTO',
    currency: 'USDT',
    defaultVenue: 'okx',
    basePrice: 3420,
    volatility: 0.011,
    precision: 2,
    qtyPrecision: 3,
    lotSize: 0.001,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '24×7 全天候',
    seed: 207,
  },
  {
    symbol: 'SOL/USDT',
    binancePair: 'SOLUSDT',
    name: 'Solana 现货',
    assetClass: 'CRYPTO',
    currency: 'USDT',
    defaultVenue: 'bybit',
    basePrice: 214.5,
    volatility: 0.015,
    precision: 2,
    qtyPrecision: 2,
    lotSize: 0.01,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '24×7 全天候',
    seed: 313,
  },
  {
    symbol: 'NVDA.US',
    name: '英伟达 NVIDIA',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 138.4,
    volatility: 0.013,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00 (含盘前盘后)',
    seed: 419,
  },
  {
    symbol: 'AAPL.US',
    name: '苹果 Apple',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'alpaca',
    basePrice: 232.6,
    volatility: 0.0075,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 523,
  },
  {
    symbol: 'AVGO.US',
    name: '博通 Broadcom',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 362.5,
    volatility: 0.0125,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00 (含盘前盘后)',
    seed: 541,
  },
  {
    symbol: 'MSFT.US',
    name: '微软 Microsoft',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 437.0,
    volatility: 0.008,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 547,
  },
  {
    symbol: 'GOOGL.US',
    name: '谷歌 Alphabet',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 273.0,
    volatility: 0.0095,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 557,
  },
  {
    symbol: 'AMZN.US',
    name: '亚马逊 Amazon',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 255.0,
    volatility: 0.01,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 563,
  },
  {
    symbol: 'META.US',
    name: 'Meta 脸书',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 681.0,
    volatility: 0.011,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 569,
  },
  {
    symbol: 'TSLA.US',
    name: '特斯拉 Tesla',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 365.5,
    volatility: 0.016,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00 (含盘前盘后)',
    seed: 571,
  },
  {
    symbol: 'AMD.US',
    name: '超威半导体 AMD',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 438.0,
    volatility: 0.014,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 577,
  },
  {
    symbol: 'TSM.US',
    name: '台积电 TSMC',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 333.5,
    volatility: 0.0115,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 587,
  },
  {
    symbol: 'PLTR.US',
    name: 'Palantir 帕兰蒂尔',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 182.0,
    volatility: 0.0165,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 593,
  },
  {
    symbol: 'MU.US',
    name: '美光科技 Micron',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 112.0,
    volatility: 0.0145,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 599,
  },
  {
    symbol: 'NFLX.US',
    name: '奈飞 Netflix',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 950.0,
    volatility: 0.011,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 601,
  },
  {
    symbol: 'ORCL.US',
    name: '甲骨文 Oracle',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 165.0,
    volatility: 0.011,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 607,
  },
  {
    symbol: 'INTC.US',
    name: '英特尔 Intel',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 54.5,
    volatility: 0.0135,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 613,
  },
  {
    symbol: 'QQQ.US',
    name: '纳指100 ETF (QQQ)',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 648.5,
    volatility: 0.007,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 617,
  },
  {
    symbol: 'SPY.US',
    name: '标普500 ETF (SPY)',
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: 710.5,
    volatility: 0.0055,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed: 619,
  },
  {
    symbol: '00700.HK',
    name: '腾讯控股 (港股)',
    assetClass: 'US_HK_EQUITY',
    currency: 'HKD',
    defaultVenue: 'futu',
    basePrice: 418.2,
    volatility: 0.0095,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 100,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '港股 09:30-16:00',
    seed: 631,
  },
  {
    symbol: '600519.SH',
    name: '贵州茅台 (A股)',
    assetClass: 'CN_ASHARE_FUTURES',
    currency: 'CNY',
    defaultVenue: 'qmt',
    basePrice: 1548.0,
    volatility: 0.0068,
    precision: 2,
    qtyPrecision: 0,
    lotSize: 100,
    contractMultiplier: 1,
    settlementRule: 'T+1',
    tradingHours: 'A股 09:30-15:00',
    seed: 739,
  },
  {
    symbol: 'IF2506.CFFEX',
    name: '沪深300股指期货',
    assetClass: 'CN_ASHARE_FUTURES',
    currency: 'CNY',
    defaultVenue: 'ctp',
    basePrice: 3924.6,
    volatility: 0.0078,
    precision: 1,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 300,
    settlementRule: 'T+0',
    tradingHours: '中金所 09:30-15:00',
    seed: 853,
  },
];

export const ASSET_CLASS_LABELS: Record<AssetClass, string> = {
  CRYPTO: '加密交易所',
  US_HK_EQUITY: '美港股券商',
  CN_ASHARE_FUTURES: 'A股与期货',
};

export const ALL_TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h', '4h', '1d', '1w', '1M'];

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
  '1w': 604800,
  '1M': 2592000,
};

export const TIMEFRAME_BARS_PER_YEAR: Record<Timeframe, number> = {
  '1m': 525600,
  '5m': 105120,
  '15m': 35040,
  '1h': 8760,
  '4h': 2190,
  '1d': 365,
  '1w': 52,
  '1M': 12,
};

export const DEFAULT_KLINE_LIMIT_BY_TIMEFRAME: Record<Timeframe, number> = {
  '1m': 720,
  '5m': 1500,
  '15m': 2000,
  '1h': 1500,
  '4h': 2000,
  '1d': 3650,
  '1w': 1000,
  '1M': 360,
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CANONICAL_SYMBOL_REGEX =
  /^(?:[A-Z0-9]{2,12}\/USDT(?::PERP)?|[A-Z0-9][A-Z0-9.-]{0,11}\.(?:US|HK|SH|SZ|CFFEX))$/;

export function isPerpetualSymbol(symbol: string): boolean {
  return typeof symbol === 'string' && symbol.trim().toUpperCase().endsWith('/USDT:PERP');
}

export function isValidCanonicalSymbol(symbol: string): boolean {
  if (typeof symbol !== 'string') return false;
  const trimmed = symbol.trim();
  if (trimmed.length < 4 || trimmed.length > 26) return false;
  if (trimmed.includes('..') || /\s/.test(trimmed)) return false;
  return CANONICAL_SYMBOL_REGEX.test(trimmed);
}

function hashSymbolSeed(symbol: string): number {
  let h = 2166136261;
  for (let i = 0; i < symbol.length; i++) {
    h ^= symbol.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 9000 + 1000;
}

const dynamicRegistry = new Map<SymbolId, SymbolMeta>();
for (const sym of SYMBOLS) {
  dynamicRegistry.set(sym.symbol, sym);
}

const KNOWN_BINANCE_EQUITY_NAMES: Record<string, string> = {
  AAPL: '苹果 Apple',
  AAPLB: '苹果 Apple',
  AVGO: '博通 Broadcom',
  AVGOB: '博通 Broadcom',
  GOOGL: '谷歌 Alphabet',
  GOOGLB: '谷歌 Alphabet',
  NVDA: '英伟达 NVIDIA',
  NVDAB: '英伟达 NVIDIA',
  TSLA: '特斯拉 Tesla',
  TSLAB: '特斯拉 Tesla',
  MSFT: '微软 Microsoft',
  MSFTB: '微软 Microsoft',
  AMZN: '亚马逊 Amazon',
  AMZNB: '亚马逊 Amazon',
  META: 'Meta 脸书',
  METAB: 'Meta 脸书',
  AMD: '超威半导体 AMD',
  AMDB: '超威半导体 AMD',
  TSM: '台积电 TSMC',
  TSMB: '台积电 TSMC',
  PLTR: 'Palantir 帕兰蒂尔',
  PLTRB: 'Palantir 帕兰蒂尔',
  MU: '美光科技 Micron',
  MUB: '美光科技 Micron',
  NFLX: '奈飞 Netflix',
  NFLXB: '奈飞 Netflix',
  ORCL: '甲骨文 Oracle',
  ORCLB: '甲骨文 Oracle',
  INTC: '英特尔 Intel',
  INTCB: '英特尔 Intel',
  ARM: '安谋 ARM',
  ARMB: '安谋 ARM',
  ASML: '阿斯麦 ASML',
  ASMLB: '阿斯麦 ASML',
  SPCX: 'SpaceX 星舰',
  SPCXB: 'SpaceX 星舰',
  COIN: 'Coinbase',
  COINB: 'Coinbase',
  MSTR: '微策略 MicroStrategy',
  MSTRB: '微策略 MicroStrategy',
  HOOD: 'Robinhood',
  HOODB: 'Robinhood',
  CRCL: 'Circle',
  CRCLB: 'Circle',
  SMCI: '超微电脑 SMCI',
  SMCIB: '超微电脑 SMCI',
  CRWD: 'CrowdStrike',
  CRWDB: 'CrowdStrike',
  COST: '开市客 Costco',
  COSTB: '开市客 Costco',
  LLY: '礼来 Eli Lilly',
  LLYB: '礼来 Eli Lilly',
  BABA: '阿里巴巴 Alibaba',
  BABAB: '阿里巴巴 Alibaba',
  QQQ: '纳指100 ETF (QQQ)',
  QQQB: '纳指100 ETF (QQQ)',
  SPY: '标普500 ETF (SPY)',
  SPYB: '标普500 ETF (SPY)',
  SOXX: '费城半导体 ETF (SOXX)',
  SOXXB: '费城半导体 ETF (SOXX)',
  SOXL: '3倍做多半导体 SOXL',
  SOXLB: '3倍做多半导体 SOXL',
  TQQQ: '3倍做多纳指 TQQQ',
  TQQQB: '3倍做多纳指 TQQQ',
  SQQQ: '3倍做空纳指 SQQQ',
  SQQQB: '3倍做空纳指 SQQQ',
};

/**
 * Infers complete trading specification metadata for any valid canonical symbol
 * (HKEX, US stocks/ETFs, China A-shares SH/SZ, Crypto USDT Spot/Perp pairs, or CFFEX futures).
 */
export function inferSymbolMeta(symbol: SymbolId, partial?: Partial<SymbolMeta>): SymbolMeta {
  const existing = dynamicRegistry.get(symbol);
  if (existing) {
    return partial ? { ...existing, ...partial, symbol } : existing;
  }

  const upper = symbol.trim().toUpperCase();
  const seed = hashSymbolSeed(upper);

  if (upper.endsWith('/USDT:PERP')) {
    const base = upper.replace('/USDT:PERP', '');
    const anchor = resolveTokenizedEquityAnchor(upper);
    const equityLabel = KNOWN_BINANCE_EQUITY_NAMES[base] ?? anchor?.displayName;
    return {
      symbol: upper,
      binancePair: `${base}USDT`,
      marketType: 'FUTURES',
      supportsShort: true,
      name: partial?.name ?? (equityLabel ? `${equityLabel} · 币安永续` : `${base} U本位永续合约`),
      assetClass: 'CRYPTO',
      currency: 'USDT',
      defaultVenue: 'binance',
      basePrice: partial?.basePrice ?? (equityLabel ? 250 : 10),
      volatility: 0.014,
      precision: partial?.precision ?? (equityLabel ? 2 : 3),
      qtyPrecision: equityLabel ? 2 : 3,
      lotSize: equityLabel ? 0.01 : 0.001,
      contractMultiplier: 1,
      settlementRule: 'T+0',
      tradingHours: '24×7 U本位永续 (双向做多/做空)',
      seed,
      ...partial,
    };
  }

  if (upper.endsWith('/USDT')) {
    const base = upper.replace('/USDT', '');
    const anchor = resolveTokenizedEquityAnchor(upper);
    const equityLabel = KNOWN_BINANCE_EQUITY_NAMES[base] ?? anchor?.displayName;
    return {
      symbol: upper,
      binancePair: `${base}USDT`,
      marketType: 'SPOT',
      supportsShort: Boolean(equityLabel) || ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE'].includes(base),
      name: partial?.name ?? (equityLabel ? `${equityLabel} · 币安现货` : `${base} 现货/永续`),
      assetClass: 'CRYPTO',
      currency: 'USDT',
      defaultVenue: 'binance',
      basePrice: partial?.basePrice ?? (equityLabel ? 250 : 10),
      volatility: 0.015,
      precision: partial?.precision ?? (equityLabel ? 2 : 4),
      qtyPrecision: 2,
      lotSize: 0.01,
      contractMultiplier: 1,
      settlementRule: 'T+0',
      tradingHours: '24×7 全天候',
      seed,
      ...partial,
    };
  }

  if (upper.endsWith('.HK')) {
    return {
      symbol: upper,
      name: partial?.name ?? `${upper} (港股)`,
      assetClass: 'US_HK_EQUITY',
      currency: 'HKD',
      defaultVenue: 'futu',
      basePrice: partial?.basePrice ?? 25,
      volatility: 0.012,
      precision: partial?.precision ?? 2,
      qtyPrecision: 0,
      lotSize: 100,
      contractMultiplier: 1,
      settlementRule: 'T+0',
      tradingHours: '港股 09:30-16:00',
      seed,
      ...partial,
    };
  }

  if (upper.endsWith('.SH') || upper.endsWith('.SZ')) {
    return {
      symbol: upper,
      name: partial?.name ?? `${upper} (A股)`,
      assetClass: 'CN_ASHARE_FUTURES',
      currency: 'CNY',
      defaultVenue: 'qmt',
      basePrice: partial?.basePrice ?? 50,
      volatility: 0.011,
      precision: partial?.precision ?? 2,
      qtyPrecision: 0,
      lotSize: 100,
      contractMultiplier: 1,
      settlementRule: 'T+1',
      tradingHours: 'A股 09:30-15:00',
      seed,
      ...partial,
    };
  }

  if (upper.endsWith('.CFFEX')) {
    return {
      symbol: upper,
      name: partial?.name ?? `${upper} (股指期货)`,
      assetClass: 'CN_ASHARE_FUTURES',
      currency: 'CNY',
      defaultVenue: 'ctp',
      basePrice: partial?.basePrice ?? 3900,
      volatility: 0.008,
      precision: partial?.precision ?? 1,
      qtyPrecision: 0,
      lotSize: 1,
      contractMultiplier: 300,
      settlementRule: 'T+0',
      tradingHours: '中金所 09:30-15:00',
      seed,
      ...partial,
    };
  }

  // Default to US Equity / ETF (.US)
  return {
    symbol: upper,
    name: partial?.name ?? `${upper.replace('.US', '')} (美股)`,
    assetClass: 'US_HK_EQUITY',
    currency: 'USD',
    defaultVenue: 'ibkr',
    basePrice: partial?.basePrice ?? 100,
    volatility: 0.012,
    precision: partial?.precision ?? 2,
    qtyPrecision: 0,
    lotSize: 1,
    contractMultiplier: 1,
    settlementRule: 'T+0',
    tradingHours: '美东 09:30-16:00',
    seed,
    ...partial,
  };
}

export function registerSymbolMeta(meta: Partial<SymbolMeta> & { symbol: SymbolId }): SymbolMeta {
  const full = inferSymbolMeta(meta.symbol, meta);
  dynamicRegistry.set(full.symbol, full);
  return full;
}

export function registerSymbolMetas(metas: Array<Partial<SymbolMeta> & { symbol: SymbolId }>): void {
  for (const m of metas) {
    registerSymbolMeta(m);
  }
}

export function getAllKnownSymbols(): SymbolMeta[] {
  return Array.from(dynamicRegistry.values());
}

export function generateDeterministicCandles(
  symbol: SymbolId,
  timeframe: Timeframe,
  count = 260,
  endTimestampSec?: number
): Candle[] {
  const meta = getSymbolMeta(symbol);
  const stepSec = TIMEFRAME_SECONDS[timeframe];
  const nowSec = endTimestampSec ?? Math.floor(Date.now() / 1000);
  const alignedEnd = Math.floor(nowSec / stepSec) * stepSec;
  const startSec = alignedEnd - (count - 1) * stepSec;

  const tfMultiplier = Math.sqrt(stepSec / 3600);
  const vol = meta.volatility * Math.max(0.35, Math.min(2.2, tfMultiplier));
  const rng = mulberry32(meta.seed * 31 + stepSec);

  const candles: Candle[] = [];
  let price = meta.basePrice * (0.88 + rng() * 0.12);

  for (let i = 0; i < count; i++) {
    const macroWave = Math.sin((i / count) * Math.PI * 3.4 + meta.seed) * 0.0022;
    const swingWave = Math.cos((i / 28) * Math.PI + meta.seed * 0.3) * 0.0018;
    const gaussian = (rng() + rng() + rng() - 1.5) * 0.85;
    const ret = macroWave + swingWave + gaussian * vol;

    const open = price;
    const close = Math.max(open * (1 + ret), meta.basePrice * 0.25);
    const bodyHigh = Math.max(open, close);
    const bodyLow = Math.min(open, close);
    const upperWick = bodyHigh * (rng() * vol * 0.65);
    const lowerWick = bodyLow * (rng() * vol * 0.65);
    const high = bodyHigh + upperWick;
    const low = Math.max(bodyLow - lowerWick, meta.basePrice * 0.2);

    const baseVol = (12000000 / Math.max(meta.basePrice, 0.01)) * Math.max(0.25, tfMultiplier);
    const volumeSpike = 1 + (Math.abs(ret) / Math.max(vol, 0.001)) * 1.4;
    const volume = Number((baseVol * (0.6 + rng() * 0.9) * volumeSpike).toFixed(2));

    const round = (v: number) => Number(v.toFixed(meta.precision));
    candles.push({
      time: startSec + i * stepSec,
      open: round(open),
      high: round(high),
      low: round(low),
      close: round(close),
      volume,
    });
    price = close;
  }

  return candles;
}

export function getSymbolMeta(symbol: SymbolId): SymbolMeta {
  return dynamicRegistry.get(symbol) ?? inferSymbolMeta(symbol);
}
