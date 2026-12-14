import type { SymbolId } from './types.ts';

export interface TokenizedEquityAnchor {
  /** Official Seeking Alpha / US exchange ticker (e.g. 'ANT', 'SPCX', 'AVGO', 'BRK.B', 'TCEHY') */
  saTicker: string;
  /** Yahoo Finance ticker for live US stock quotes & pre-listing K-line backfill */
  yahooTicker: string;
  /** Underlying Binance USDT-M Futures contract base (e.g. 'ANT', 'SPCX', 'AVGO', 'BRKB') */
  futuresBase: string;
  /** Canonical QuantDesk symbol for fetching real-time underlying stock quote (e.g. 'ANT.US', '00700.HK') */
  quoteSymbol: SymbolId | null;
  /** Human-readable display name */
  displayName: string;
}

/**
 * Complete single source of truth mapping Binance Spot tokenized stock bases (*B)
 * to their underlying Binance USDT-M Perpetual contract base (without trailing B).
 */
export const BINANCE_TOKENIZED_STOCK_TO_FUTURES: Record<string, string> = {
  AAOIB: 'AAOI',
  AAPLB: 'AAPL',
  ADBEB: 'ADBE',
  AGPUB: 'AGPU',
  ALABB: 'ALAB',
  AMATB: 'AMAT',
  AMCB: 'AMC',
  AMDB: 'AMD',
  AMZNB: 'AMZN',
  ANTB: 'ANT',
  APPB: 'APP',
  ARMB: 'ARM',
  ARTYB: 'ARTY',
  ASMLB: 'ASML',
  ASTSB: 'ASTS',
  AVGOB: 'AVGO',
  AXTIB: 'AXTI',
  BABAB: 'BABA',
  BBB: 'BB',
  BEB: 'BE',
  BMNRB: 'BMNR',
  BNCB: 'BNC',
  BOTB: 'BOT',
  BRKBB: 'BRKB',
  BSPB: 'BSP',
  CBRSB: 'CBRS',
  COHRB: 'COHR',
  COINB: 'COIN',
  COSTB: 'COST',
  CRCLB: 'CRCL',
  CRDOB: 'CRDO',
  CRMB: 'CRM',
  CRWDB: 'CRWD',
  CRWVB: 'CRWV',
  CYPHB: 'CYPH',
  DELLB: 'DELL',
  DJTB: 'DJT',
  DRAMB: 'DRAM',
  EWJB: 'EWJ',
  EWTB: 'EWT',
  EWYB: 'EWY',
  EWZB: 'EWZ',
  EWZSB: 'EWZS',
  FLNCB: 'FLNC',
  FRHCB: 'FRHC',
  FWDIB: 'FWDI',
  GEVB: 'GEV',
  GLWB: 'GLW',
  GMEB: 'GME',
  GOOGLB: 'GOOGL',
  GPROB: 'GPRO',
  GSB: 'GS',
  HIMSB: 'HIMS',
  HOODB: 'HOOD',
  HPEB: 'HPE',
  IBITB: 'IBIT',
  IBMB: 'IBM',
  IGVB: 'IGV',
  INTCB: 'INTC',
  INTWB: 'INTW',
  IRENB: 'IREN',
  IWMB: 'IWM',
  JPMB: 'JPM',
  KORUB: 'KORU',
  KSTRB: 'KSTR',
  LITEB: 'LITE',
  LLYB: 'LLY',
  MDBB: 'MDB',
  MELIB: 'MELI',
  METAB: 'META',
  MINIMAXB: 'MINIMAX',
  MRNAB: 'MRNA',
  MRVLB: 'MRVL',
  MSFTB: 'MSFT',
  MSTRB: 'MSTR',
  MUB: 'MU',
  MUUB: 'MUU',
  MVLLB: 'MVLL',
  NBISB: 'NBIS',
  NFLXB: 'NFLX',
  NOKB: 'NOK',
  NUB: 'NU',
  NVDAB: 'NVDA',
  ORCLB: 'ORCL',
  PDDB: 'PDD',
  PENGB: 'PENG',
  PLTRB: 'PLTR',
  PYPLB: 'PYPL',
  QCOMB: 'QCOM',
  QNTB: 'QNT',
  QQQB: 'QQQ',
  RDDTB: 'RDDT',
  RKLBB: 'RKLB',
  SECZB: 'SECZ',
  SHAZB: 'SHAZ',
  SKDDB: 'SKDD',
  SKHYB: 'SKHY',
  SKUUB: 'SKUU',
  SMCIB: 'SMCI',
  SMHB: 'SMH',
  SNDKB: 'SNDK',
  SNXXB: 'SNXX',
  SOXLB: 'SOXL',
  SOXSB: 'SOXS',
  SOXXB: 'SOXX',
  SPCXB: 'SPCX',
  SPYB: 'SPY',
  SQQQB: 'SQQQ',
  STXB: 'STX',
  TENCENTB: 'TENCENT',
  TMFB: 'TMF',
  TQQQB: 'TQQQ',
  TSLAB: 'TSLA',
  TSMB: 'TSM',
  TTWOB: 'TTWO',
  USARB: 'USAR',
  UVXYB: 'UVXY',
  VSTB: 'VST',
  WDCB: 'WDC',
  WENB: 'WEN',
  XIAOMIB: 'XIAOMI',
  ZHIPUB: 'ZHIPU',
  ZHONGJIB: 'ZHONGJI',
  ZMB: 'ZM',
};

/** Alternate xStocks / tokenized suffix aliases (e.g. NVDAX, GOOGLC) */
const EXTRA_TOKENIZED_ALIASES: Record<string, string> = {
  AAPLX: 'AAPL',
  GOOGLC: 'GOOGL',
  GOOGLX: 'GOOGL',
  NVDAX: 'NVDA',
  TSLAX: 'TSLA',
  AMDL: 'AMDL',
  NVDL: 'NVDL',
  TSLL: 'TSLL',
  CONL: 'CONL',
  MSTU: 'MSTU',
  MCD: 'MCD',
};

/**
 * Special ticker overrides where the Binance Futures base differs from
 * the Seeking Alpha / Yahoo Finance stock ticker (e.g. BRKB -> BRK.B / BRK-B,
 * TENCENT -> TCEHY / 0700.HK, XIAOMI -> XIACF / 1810.HK).
 */
const EQUITY_TICKER_OVERRIDES: Record<
  string,
  { saTicker: string; yahooTicker: string; quoteSymbol: SymbolId | null; displayName: string }
> = {
  BRKB: {
    saTicker: 'BRK.B',
    yahooTicker: 'BRK-B',
    quoteSymbol: 'BRK-B.US',
    displayName: '伯克希尔 Berkshire',
  },
  TENCENT: {
    saTicker: 'TCEHY',
    yahooTicker: '0700.HK',
    quoteSymbol: '00700.HK',
    displayName: '腾讯控股 ADR',
  },
  XIAOMI: {
    saTicker: 'XIACF',
    yahooTicker: '1810.HK',
    quoteSymbol: '01810.HK',
    displayName: '小米集团 ADR',
  },
};

/** Human-readable Chinese / English display names for underlying equities */
export const EQUITY_ANCHOR_DISPLAY_NAMES: Record<string, string> = {
  AAPL: '苹果 Apple',
  ADBE: 'Adobe',
  AMAT: '应用材料 AMAT',
  AMD: '超威半导体 AMD',
  AMDL: '2倍做多 AMD ETF',
  AMZN: '亚马逊 Amazon',
  ANT: 'Anthropic',
  APP: 'AppLovin',
  ARM: '安谋 ARM',
  ASML: '阿斯麦 ASML',
  ASTS: 'AST SpaceMobile',
  AVGO: '博通 Broadcom',
  BABA: '阿里巴巴 Alibaba',
  BRKB: '伯克希尔 Berkshire',
  COHR: 'Coherent',
  COIN: 'Coinbase',
  COST: '开市客 Costco',
  CRCL: 'Circle',
  CRDO: 'Credo Tech',
  CRM: 'Salesforce',
  CRWD: 'CrowdStrike',
  CRWV: 'CoreWeave',
  DELL: '戴尔 Dell',
  GEV: 'GE Vernova',
  GOOGL: '谷歌 Alphabet',
  GS: '高盛 Goldman Sachs',
  HIMS: 'Hims & Hers',
  HOOD: 'Robinhood',
  IBIT: '贝莱德比特币 ETF (IBIT)',
  IBM: 'IBM',
  INTC: '英特尔 Intel',
  IWM: '罗素2000 ETF (IWM)',
  JPM: '摩根大通 JPMorgan',
  LITE: 'Lumentum',
  LLY: '礼来 Eli Lilly',
  MCD: '麦当劳 McDonald’s',
  MDB: 'MongoDB',
  MELI: 'MercadoLibre',
  META: 'Meta 脸书',
  MRVL: '迈威尔 Marvell',
  MSFT: '微软 Microsoft',
  MSTR: '微策略 Strategy',
  MU: '美光科技 Micron',
  MUU: '2倍做多美光 ETF (MUU)',
  NBIS: 'Nebius Group',
  NFLX: '奈飞 Netflix',
  NU: 'Nu Holdings',
  NVDA: '英伟达 NVIDIA',
  NVDL: '2倍做多英伟达 ETF',
  ORCL: '甲骨文 Oracle',
  PDD: '拼多多 PDD',
  PLTR: 'Palantir 帕兰蒂尔',
  PYPL: 'PayPal',
  QCOM: '高通 Qualcomm',
  QQQ: '纳指100 ETF (QQQ)',
  RDDT: 'Reddit',
  RKLB: 'Rocket Lab',
  SMCI: '超微电脑 SMCI',
  SMH: '半导体 ETF (SMH)',
  SNDK: '闪迪 SanDisk',
  SOXL: '3倍做多半导体 SOXL',
  SOXS: '3倍做空半导体 SOXS',
  SOXX: '费城半导体 ETF (SOXX)',
  SPCX: 'SpaceX',
  SPY: '标普500 ETF (SPY)',
  SQQQ: '3倍做空纳指 SQQQ',
  STX: '希捷 Seagate',
  TENCENT: '腾讯控股',
  TQQQ: '3倍做多纳指 TQQQ',
  TSLA: '特斯拉 Tesla',
  TSLL: '2倍做多特斯拉 ETF',
  TSM: '台积电 TSMC',
  VST: 'Vistra Corp',
  WDC: '西部数据 WDC',
  XIAOMI: '小米集团',
};

/**
 * Set of Binance USDT-M Futures base assets known to represent TradFi equities/ETFs
 * (derived automatically from BINANCE_TOKENIZED_STOCK_TO_FUTURES + EXTRA_TOKENIZED_ALIASES,
 * excluding pure crypto tickers like QNT or ANT only when not an equity — note ANT on
 * Binance TradFi/Seeking Alpha is Anthropic, PBC).
 */
const PURE_CRYPTO_COLLISIONS = new Set<string>([
  'QNT', // Quant Network crypto (QNT/USDT is crypto; QNTB is tokenized stock)
  'NU',  // NuCypher legacy crypto; keep NUB explicitly equity
  'BB',  // BounceBit crypto; keep BBB explicitly equity
  'WEN', // Wen memecoin; keep WENB explicitly equity
  'BOT', // Crypto bot token; keep BOTB explicitly equity
]);

const KNOWN_FUTURES_EQUITY_BASES = new Set<string>([
  ...Object.values(BINANCE_TOKENIZED_STOCK_TO_FUTURES).filter(
    (base) => !PURE_CRYPTO_COLLISIONS.has(base)
  ),
  ...Object.values(EXTRA_TOKENIZED_ALIASES),
]);

function buildAnchorForFuturesBase(futuresBase: string): TokenizedEquityAnchor {
  const override = EQUITY_TICKER_OVERRIDES[futuresBase];
  if (override) {
    return {
      saTicker: override.saTicker,
      yahooTicker: override.yahooTicker,
      futuresBase,
      quoteSymbol: override.quoteSymbol,
      displayName: override.displayName,
    };
  }
  return {
    saTicker: futuresBase,
    yahooTicker: futuresBase,
    futuresBase,
    quoteSymbol: `${futuresBase}.US`,
    displayName: EQUITY_ANCHOR_DISPLAY_NAMES[futuresBase] ?? futuresBase,
  };
}

/**
 * Unified resolver: given any Binance tokenized stock spot (*B/USDT, *X/USDT)
 * or TradFi stock perpetual (ANT/USDT:PERP, AVGO/USDT:PERP, MUU/USDT:PERP, SPCX/USDT:PERP, etc.),
 * returns the exact anchored underlying US/ADR stock metadata (Seeking Alpha ticker, Yahoo ticker,
 * Futures base, quote symbol, and display name), or `null` for pure crypto / native `.US`/`.HK` symbols.
 */
export function resolveTokenizedEquityAnchor(symbol: SymbolId): TokenizedEquityAnchor | null {
  if (typeof symbol !== 'string') return null;
  const upper = symbol.trim().toUpperCase();
  if (!upper) return null;

  if (upper.endsWith('/USDT:PERP')) {
    const base = upper.replace('/USDT:PERP', '');
    if (BINANCE_TOKENIZED_STOCK_TO_FUTURES[base]) {
      return buildAnchorForFuturesBase(BINANCE_TOKENIZED_STOCK_TO_FUTURES[base]);
    }
    if (EXTRA_TOKENIZED_ALIASES[base]) {
      return buildAnchorForFuturesBase(EXTRA_TOKENIZED_ALIASES[base]);
    }
    if (KNOWN_FUTURES_EQUITY_BASES.has(base)) {
      return buildAnchorForFuturesBase(base);
    }
    return null;
  }

  if (upper.endsWith('/USDT')) {
    const base = upper.replace('/USDT', '');
    if (BINANCE_TOKENIZED_STOCK_TO_FUTURES[base]) {
      return buildAnchorForFuturesBase(BINANCE_TOKENIZED_STOCK_TO_FUTURES[base]);
    }
    if (EXTRA_TOKENIZED_ALIASES[base]) {
      return buildAnchorForFuturesBase(EXTRA_TOKENIZED_ALIASES[base]);
    }
    if (KNOWN_FUTURES_EQUITY_BASES.has(base)) {
      return buildAnchorForFuturesBase(base);
    }
    return null;
  }

  return null;
}
