import { getSymbolMeta, isPerpetualSymbol } from './marketGenerator.ts';
import { BINANCE_TOKENIZED_STOCK_TO_FUTURES } from './equityAnchor.ts';
import type {
  AssetClass,
  ExchangeAdapterInfo,
  ExchangeId,
  ExecutionMode,
  ExecutionStatusPayload,
  FuturesMarginMode,
  FuturesOrderAction,
  MarketType,
  NormalizedVenueOrder,
  OrderSide,
  OrderType,
  SymbolId,
} from './types.ts';

/**
 * Canonical catalog of Exchanges & Brokers behind one Unified Execution Abstraction Layer.
 * Eliminates protocol, symbol-naming, lot-size, settlement (T+0/T+1), and fee differences
 * between Crypto CEXs, Global Stock Brokers, and China A-Share / Futures Gateways.
 */
export function buildVenueCatalog(env: Record<string, string | undefined> = {}): ExchangeAdapterInfo[] {
  const modeFor = (key: string): ExchangeAdapterInfo['mode'] =>
    env[key] ? 'LIVE_CONFIGURED' : 'ENV_UNCONFIGURED';

  return [
    {
      id: 'paper',
      name: '统一模拟撮合引擎 (Paper)',
      category: 'SIMULATED',
      protocol: 'Internal Event Bus',
      adapterDriver: 'UnifiedPaperAdapter',
      mode: 'SIMULATED',
      envKeyName: 'BUILTIN_PAPER_ENGINE',
      makerFeeBps: 2,
      takerFeeBps: 5,
      stampDutySellBps: 0,
      lotSizeRule: '按标的自动适配手数',
      settlementRule: 'T+0',
      tradingSession: '全资产 24×7 仿真',
      rateLimitPerMin: 6000,
      supportedAssetClasses: ['CRYPTO', 'US_HK_EQUITY', 'CN_ASHARE_FUTURES'],
      supportedMarkets: ['加密现货/永续', '美港股', 'A股', '股指期货'],
      wsEndpoint: 'internal://unified-oms/v2/stream',
      restEndpoint: '/api/market/klines',
      abstractionNotes: '全市场统一仿真撮合，自动应用各标的真实手数、滑点与交易费率规则。',
    },
    {
      id: 'binance',
      name: 'Binance 币安',
      category: 'CRYPTO_EXCHANGE',
      protocol: 'REST / WebSocket (HMAC)',
      adapterDriver: 'CCXT · binance',
      mode: modeFor('BINANCE_API_KEY'),
      envKeyName: 'BINANCE_API_KEY',
      makerFeeBps: 2,
      takerFeeBps: 5,
      stampDutySellBps: 0,
      lotSizeRule: '小数步长 (stepSize)',
      settlementRule: 'T+0',
      tradingSession: '24×7 全天候',
      rateLimitPerMin: 1200,
      supportedAssetClasses: ['CRYPTO'],
      supportedMarkets: ['现货 Spot', 'U本位永续 USDT-M', '美股永续 TradFi (AAPLUSDT 等)', '币本位 COIN-M'],
      wsEndpoint: 'wss://stream.binance.com:9443/ws',
      restEndpoint: 'https://api.binance.com/api/v3',
      abstractionNotes: '自动映射 BTC/USDT → BTCUSDT、AAPL.US → AAPLUSDT (TradFi 永续)，按 exchangeInfo 过滤器裁剪 priceTick 与 stepSize。',
    },
    {
      id: 'okx',
      name: 'OKX 欧易',
      category: 'CRYPTO_EXCHANGE',
      protocol: 'V5 REST / WS (Passphrase)',
      adapterDriver: 'CCXT · okx',
      mode: modeFor('OKX_API_KEY'),
      envKeyName: 'OKX_API_KEY',
      makerFeeBps: 2,
      takerFeeBps: 5,
      stampDutySellBps: 0,
      lotSizeRule: '合约张数 (ctVal) 自动换算',
      settlementRule: 'T+0',
      tradingSession: '24×7 全天候',
      rateLimitPerMin: 600,
      supportedAssetClasses: ['CRYPTO'],
      supportedMarkets: ['统一账户 Unified', '永续 Swap', '期权'],
      wsEndpoint: 'wss://ws.okx.com:8443/ws/v5/public',
      restEndpoint: 'https://www.okx.com/api/v5',
      abstractionNotes: '屏蔽 V5 instId 命名差异与合约面值 ctVal 换算，统一接收基准币数量。',
    },
    {
      id: 'bybit',
      name: 'Bybit',
      category: 'CRYPTO_EXCHANGE',
      protocol: 'V5 Unified REST / WS',
      adapterDriver: 'CCXT · bybit',
      mode: modeFor('BYBIT_API_KEY'),
      envKeyName: 'BYBIT_API_KEY',
      makerFeeBps: 1,
      takerFeeBps: 5.5,
      stampDutySellBps: 0,
      lotSizeRule: '小数步长 (qtyStep)',
      settlementRule: 'T+0',
      tradingSession: '24×7 全天候',
      rateLimitPerMin: 600,
      supportedAssetClasses: ['CRYPTO'],
      supportedMarkets: ['统一保证金 UTA', '线性永续 Linear'],
      wsEndpoint: 'wss://stream.bybit.com/v5/public/linear',
      restEndpoint: 'https://api.bybit.com/v5',
      abstractionNotes: '统一 category=spot/linear 参数，自动附加幂等 orderLinkId 防重。',
    },
    {
      id: 'ibkr',
      name: 'Interactive Brokers 盈透证券',
      category: 'GLOBAL_BROKER',
      protocol: 'TWS API / Client Portal / FIX',
      adapterDriver: 'IBKRGatewayAdapter',
      mode: modeFor('IBKR_CLIENT_ID'),
      envKeyName: 'IBKR_CLIENT_ID',
      makerFeeBps: 0.5,
      takerFeeBps: 1.0,
      stampDutySellBps: 0,
      lotSizeRule: '美股 1 股起 / 港股按手',
      settlementRule: 'T+0',
      tradingSession: '美股盘前/盘中/盘后 + 全球多市场',
      rateLimitPerMin: 3000,
      supportedAssetClasses: ['US_HK_EQUITY', 'CN_ASHARE_FUTURES'],
      supportedMarkets: ['美股 NYSE/NASDAQ', '港股 HKEX', 'CME 期货', '外汇'],
      wsEndpoint: 'wss://localhost:5000/v1/api/ws',
      restEndpoint: 'https://localhost:5000/v1/api',
      abstractionNotes: '自动将标准代码解析为 SMART 智能路由 conid，屏蔽 TWS 异步回调与 OrderId 序列。',
    },
    {
      id: 'futu',
      name: '富途证券 OpenD (Futu)',
      category: 'GLOBAL_BROKER',
      protocol: 'OpenD Protobuf / TCP',
      adapterDriver: 'FutuOpenDAdapter',
      mode: modeFor('FUTU_OPEND_HOST'),
      envKeyName: 'FUTU_OPEND_HOST',
      makerFeeBps: 3,
      takerFeeBps: 3,
      stampDutySellBps: 10,
      lotSizeRule: '港股每手 100 股 / 美股 1 股',
      settlementRule: 'T+0',
      tradingSession: '港股 09:30-16:00 · 美股全时段',
      rateLimitPerMin: 180,
      supportedAssetClasses: ['US_HK_EQUITY'],
      supportedMarkets: ['港股正股/涡轮', '美股正股/期权', 'A股通'],
      wsEndpoint: 'tcp://127.0.0.1:11111 (Protobuf)',
      restEndpoint: 'opend://127.0.0.1:11111/trd',
      abstractionNotes: '自动转换 00700.HK → HK.00700，按港股每手股数取整并自动计提印花税。',
    },
    {
      id: 'alpaca',
      name: 'Alpaca 美股券商',
      category: 'GLOBAL_BROKER',
      protocol: 'REST / SSE Streaming',
      adapterDriver: 'AlpacaBrokerAdapter',
      mode: modeFor('ALPACA_API_KEY'),
      envKeyName: 'ALPACA_API_KEY',
      makerFeeBps: 0,
      takerFeeBps: 0,
      stampDutySellBps: 0,
      lotSizeRule: '美股 1 股（支持碎股）',
      settlementRule: 'T+0',
      tradingSession: '美东 09:30-16:00',
      rateLimitPerMin: 200,
      supportedAssetClasses: ['US_HK_EQUITY', 'CRYPTO'],
      supportedMarkets: ['美股免佣现货', 'ETF', '模拟盘 Paper'],
      wsEndpoint: 'wss://stream.data.alpaca.markets/v2/iex',
      restEndpoint: 'https://paper-api.alpaca.markets/v2',
      abstractionNotes: '美股原生 REST 接口，自动剥离 .US 后缀并统一 TIF (day/gtc) 参数。',
    },
    {
      id: 'qmt',
      name: '迅投 QMT / PTrade (A股券商)',
      category: 'CN_BROKER_FUTURES',
      protocol: 'MiniQMT Python / C++ 本地极速通道',
      adapterDriver: 'XtQuantQmtAdapter',
      mode: modeFor('QMT_ACCOUNT_ID'),
      envKeyName: 'QMT_ACCOUNT_ID',
      makerFeeBps: 1.5,
      takerFeeBps: 1.5,
      stampDutySellBps: 5,
      lotSizeRule: '买入强制 100 股整数倍',
      settlementRule: 'T+1',
      tradingSession: 'A股 09:30-11:30 · 13:00-15:00',
      rateLimitPerMin: 600,
      supportedAssetClasses: ['CN_ASHARE_FUTURES'],
      supportedMarkets: ['沪深 A 股', 'ETF / 可转债', '两融信用'],
      wsEndpoint: 'ipc://xtquant/quote_push',
      restEndpoint: 'ipc://xtquant/trader_bridge',
      abstractionNotes: '自动校验 T+1 可卖余额、将买入数量对齐至 100 股整手并映射 passorder 枚举值。',
    },
    {
      id: 'ctp',
      name: '上期技术 CTP (国内期货)',
      category: 'CN_BROKER_FUTURES',
      protocol: 'CTP C++ API (MdApi / TraderApi)',
      adapterDriver: 'VnPyCtpGateway',
      mode: modeFor('CTP_BROKER_ID'),
      envKeyName: 'CTP_BROKER_ID',
      makerFeeBps: 0.25,
      takerFeeBps: 0.25,
      stampDutySellBps: 0,
      lotSizeRule: '整数手 (1 手 × 合约乘数)',
      settlementRule: 'T+0',
      tradingSession: '日盘 09:00-15:00 · 夜盘 21:00-02:30',
      rateLimitPerMin: 300,
      supportedAssetClasses: ['CN_ASHARE_FUTURES'],
      supportedMarkets: ['中金所股指', '上期所/大商所/郑商所商品期货'],
      wsEndpoint: 'tcp://md-front.simnow.com.cn:41213',
      restEndpoint: 'tcp://td-front.simnow.com.cn:41205',
      abstractionNotes: '自动拆分买/卖与开仓/平今/平昨 (CombOffsetFlag)，屏蔽流控与保证金换算细节。',
    },
  ];
}

/**
 * Returns true when a canonical symbol is a US equity ticker (.US) that can route
 * to Binance's USDT-M TradFi Perpetual Futures contracts (e.g. AAPL.US -> AAPLUSDT).
 */
export function isBinanceTradFiUsSymbol(symbol: SymbolId): boolean {
  return typeof symbol === 'string' && symbol.trim().toUpperCase().endsWith('.US');
}

const KNOWN_BINANCE_TOKENIZED_SPOT_BASES = new Set([
  'AAPL',
  'AMD',
  'AMZN',
  'ARM',
  'ASML',
  'AVGO',
  'BABA',
  'COIN',
  'COST',
  'CRCL',
  'CRWD',
  'GOOGL',
  'HOOD',
  'INTC',
  'LLY',
  'META',
  'MSFT',
  'MSTR',
  'MU',
  'NFLX',
  'NVDA',
  'ORCL',
  'PLTR',
  'QQQ',
  'SMCI',
  'SOXL',
  'SOXX',
  'SPY',
  'TSLA',
  'TSM',
]);

/**
 * If a `.US` stock ticker has a corresponding Binance tokenized-stock Spot pair
 * (`*B/USDT`, e.g. `GOOGL.US` -> `GOOGLB/USDT`, `NVDA.US` -> `NVDAB/USDT`), returns it;
 * otherwise returns null so the UI never fabricates non-existent Binance Spot pairs.
 */
export function resolveBinanceTokenizedSpotAlternative(symbol: SymbolId): SymbolId | null {
  if (!isBinanceTradFiUsSymbol(symbol)) return null;
  const base = symbol.trim().toUpperCase().replace(/\.US$/, '');
  if (!KNOWN_BINANCE_TOKENIZED_SPOT_BASES.has(base)) return null;
  return `${base}B/USDT` as SymbolId;
}

/**
 * Returns all execution venues compatible with the given symbol and asset class.
 * Includes Binance for `.US` symbols because Binance lists USDT-M TradFi stock perpetuals
 * (AAPLUSDT, NVDAUSDT, GOOGLUSDT, TSLAUSDT, etc.).
 */
export function getCompatibleVenuesForSymbol(
  adapters: ExchangeAdapterInfo[],
  symbol: SymbolId,
  assetClass: AssetClass
): ExchangeAdapterInfo[] {
  const allowBinanceTradFi = isBinanceTradFiUsSymbol(symbol);
  return adapters.filter(
    (a) =>
      a.id === 'paper' ||
      a.supportedAssetClasses.includes(assetClass) ||
      (allowBinanceTradFi && a.id === 'binance')
  );
}

/**
 * Resolves the effective venue for the order ticket.
 * In LIVE mode, if the current activeExchange is incompatible with the symbol,
 * prefers a configured real venue (e.g. binance for AAPL.US TradFi perp) over an
 * unconfigured broker or paper fallback.
 */
export function resolveEffectiveVenueId(params: {
  compatibleAdapters: ExchangeAdapterInfo[];
  activeExchange: ExchangeId;
  defaultVenue: ExchangeId;
  executionMode: ExecutionMode;
  executionStatus: ExecutionStatusPayload | null;
}): ExchangeId {
  const { compatibleAdapters, activeExchange, defaultVenue, executionMode, executionStatus } = params;
  const isCompatible = (id: ExchangeId) => compatibleAdapters.some((a) => a.id === id);
  const isConfiguredLive = (id: ExchangeId) =>
    id !== 'paper' && Boolean(executionStatus?.venues[id]?.configured);

  if (isCompatible(activeExchange)) {
    return activeExchange;
  }

  if (executionMode === 'LIVE') {
    if (isCompatible(defaultVenue) && isConfiguredLive(defaultVenue)) {
      return defaultVenue;
    }
    const configuredCompatible = compatibleAdapters.find((a) => isConfiguredLive(a.id));
    if (configuredCompatible) {
      return configuredCompatible.id;
    }
  }

  if (isCompatible(defaultVenue)) {
    return defaultVenue;
  }
  return compatibleAdapters[0]?.id ?? 'paper';
}

/**
 * Resolves any canonical symbol (e.g. AAPL/USDT:PERP, AAPLB/USDT, AAPL.US, BTC/USDT)
 * to its Binance USDT-M Futures native contract symbol (e.g. AAPLUSDT, BTCUSDT).
 */
export function mapToBinanceFuturesSymbol(symbol: SymbolId): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.endsWith('/USDT:PERP')) {
    const base = upper.replace('/USDT:PERP', '');
    return `${BINANCE_TOKENIZED_STOCK_TO_FUTURES[base] ?? base}USDT`;
  }
  if (upper.endsWith('/USDT')) {
    const base = upper.replace('/USDT', '');
    return `${BINANCE_TOKENIZED_STOCK_TO_FUTURES[base] ?? base}USDT`;
  }
  if (upper.endsWith('.US')) {
    const base = upper.replace('.US', '').replace(/[^A-Z0-9]/g, '');
    return `${base}USDT`;
  }
  return upper.replace('/', '').replace(/\.(US|HK|SH|SZ|CFFEX)$/, '');
}

/**
 * Maps canonical internal symbol (e.g., BTC/USDT, AAPL/USDT:PERP, AAPLB/USDT, NVDA.US, 00700.HK, 600519.SH, IF2506.CFFEX)
 * to each exchange or broker's native wire symbol format.
 */
export function mapToNativeSymbol(
  symbol: SymbolId,
  venueId: ExchangeId,
  marketType?: MarketType
): string {
  const effectiveMarket: MarketType =
    marketType ?? (isPerpetualSymbol(symbol) ? 'FUTURES' : 'SPOT');
  const cleanWithoutPerp = symbol.replace(/:PERP$/i, '');

  switch (venueId) {
    case 'binance':
      if (effectiveMarket === 'FUTURES') {
        return mapToBinanceFuturesSymbol(symbol);
      }
      return cleanWithoutPerp.replace('/', '').replace(/\.(US|HK|SH|SZ|CFFEX)$/, '');
    case 'bybit':
      if (effectiveMarket === 'FUTURES') {
        return mapToBinanceFuturesSymbol(symbol);
      }
      return cleanWithoutPerp.replace('/', '').replace(/\.(US|HK|SH|SZ|CFFEX)$/, '');
    case 'okx': {
      const baseHyphen = cleanWithoutPerp.includes('/')
        ? cleanWithoutPerp.replace('/', '-')
        : `${cleanWithoutPerp.replace(/\.(US|HK|SH|SZ|CFFEX)$/, '')}-USDT`;
      return effectiveMarket === 'FUTURES' ? `${baseHyphen}-SWAP` : baseHyphen;
    }
    case 'ibkr': {
      const base = cleanWithoutPerp.split('.')[0].replace('/USDT', '');
      if (symbol.endsWith('.US')) return `${base}@SMART (USD)`;
      if (symbol.endsWith('.HK')) return `${Number(base)}@SEHK (HKD)`;
      if (symbol.endsWith('.SH') || symbol.endsWith('.SZ')) return `${base}@SEHKNTL (CNY)`;
      return `${base}@SMART`;
    }
    case 'futu': {
      if (symbol.endsWith('.HK')) return `HK.${symbol.replace('.HK', '')}`;
      if (symbol.endsWith('.US')) return `US.${symbol.replace('.US', '')}`;
      if (symbol.endsWith('.SH')) return `SH.${symbol.replace('.SH', '')}`;
      if (symbol.endsWith('.SZ')) return `SZ.${symbol.replace('.SZ', '')}`;
      return cleanWithoutPerp;
    }
    case 'alpaca':
      return cleanWithoutPerp.replace('.US', '').replace('/', '');
    case 'qmt':
      return cleanWithoutPerp;
    case 'ctp':
      return cleanWithoutPerp.split('.')[0];
    case 'paper':
    default:
      return symbol;
  }
}

/**
 * Unified Order Normalization Engine:
 * Translates ONE canonical strategy order into any Exchange or Broker's exact wire specification,
 * handling Spot vs Perpetual Futures (Long/Short + Leverage + ReduceOnly), lot-size rounding,
 * T+1/offset mapping, stamp duty, and native payload serialization.
 */
export function normalizeVenueOrder(params: {
  symbol: SymbolId;
  venueId: ExchangeId;
  side: OrderSide;
  type: OrderType;
  quantity: number;
  price: number;
  marketType?: MarketType;
  futuresAction?: FuturesOrderAction;
  leverage?: number;
  reduceOnly?: boolean;
  marginMode?: FuturesMarginMode;
  adapters?: ExchangeAdapterInfo[];
}): NormalizedVenueOrder {
  const { symbol, venueId, side, type, quantity, price } = params;
  const marketType: MarketType =
    params.marketType ?? (isPerpetualSymbol(symbol) ? 'FUTURES' : 'SPOT');
  const futuresAction: FuturesOrderAction | undefined =
    marketType === 'FUTURES'
      ? params.futuresAction ?? (side === 'BUY' ? 'OPEN_LONG' : 'OPEN_SHORT')
      : undefined;
  const leverage =
    marketType === 'FUTURES'
      ? Math.max(1, Math.min(20, Math.round(Number(params.leverage) || 3)))
      : 1;
  const reduceOnly =
    marketType === 'FUTURES'
      ? Boolean(params.reduceOnly) ||
        futuresAction === 'CLOSE_LONG' ||
        futuresAction === 'CLOSE_SHORT'
      : false;
  const marginMode: FuturesMarginMode = params.marginMode === 'ISOLATED' ? 'ISOLATED' : 'CROSS';

  const catalog = params.adapters ?? buildVenueCatalog();
  const venue = catalog.find((v) => v.id === venueId) ?? catalog[0];
  const meta = getSymbolMeta(symbol);
  const nativeSymbol = mapToNativeSymbol(symbol, venueId, marketType);

  const adjustments: string[] = [];

  // Determine effective lot size based on venue & asset class
  let lotSize = meta.lotSize;
  if (venueId === 'qmt' && side === 'BUY') {
    lotSize = 100;
  } else if (venueId === 'futu' && symbol.endsWith('.HK')) {
    lotSize = 100;
  } else if (venueId === 'ctp') {
    lotSize = 1;
  } else if ((venueId === 'ibkr' || venueId === 'alpaca') && symbol.endsWith('.US')) {
    lotSize = 1;
  } else if (venueId === 'binance' && marketType === 'FUTURES') {
    if (isBinanceTradFiUsSymbol(symbol)) {
      lotSize = 0.01;
    } else if (nativeSymbol === 'BTCUSDT' || nativeSymbol === 'ETHUSDT') {
      lotSize = Math.max(lotSize, 0.001);
    } else if (nativeSymbol === 'SOLUSDT' || nativeSymbol === 'BNBUSDT') {
      lotSize = Math.max(lotSize, 0.01);
    }
  }

  let normalizedQty = Math.max(0, quantity);
  if (lotSize >= 1) {
    const rounded = Math.max(lotSize, Math.floor(normalizedQty / lotSize) * lotSize);
    if (Math.abs(rounded - normalizedQty) > 1e-8) {
      adjustments.push(
        `数量已按 ${venue.name} 最小手数 (${lotSize}) 自动对齐：${quantity} → ${rounded}`
      );
    }
    normalizedQty = rounded;
  } else {
    const factor = Math.round(1 / lotSize);
    const rounded = Math.floor(normalizedQty * factor) / factor;
    if (Math.abs(rounded - normalizedQty) > 1e-8) {
      adjustments.push(`数量已按步长精度 (${lotSize}) 裁剪：${quantity} → ${rounded}`);
    }
    normalizedQty = Math.max(lotSize, rounded);
  }

  // Settlement & offset rules
  const settlementRule: 'T+0' | 'T+1' =
    venueId === 'qmt' || meta.settlementRule === 'T+1' ? 'T+1' : 'T+0';
  let orderOffset: NormalizedVenueOrder['orderOffset'] = 'NET';
  if (venueId === 'ctp') {
    orderOffset = side === 'BUY' ? 'OPEN' : 'CLOSE_TODAY';
    adjustments.push(
      side === 'BUY'
        ? 'CTP 期货指令已自动附加开平标志：CombOffsetFlag = OPEN (0)'
        : 'CTP 期货卖出已自动映射为平今指令：CombOffsetFlag = CLOSE_TODAY (3)'
    );
  } else if (marketType === 'FUTURES' && futuresAction) {
    orderOffset = reduceOnly ? 'CLOSE' : 'OPEN';
    const actionZh =
      futuresAction === 'OPEN_LONG'
        ? '开多 (做多)'
        : futuresAction === 'OPEN_SHORT'
          ? '开空 (做空)'
          : futuresAction === 'CLOSE_LONG'
            ? '平多 (reduceOnly)'
            : '平空 (reduceOnly)';
    adjustments.push(
      `U本位永续合约模式：${actionZh} · ${leverage}x ${marginMode === 'ISOLATED' ? '逐仓' : '全仓'}`
    );
  } else if (settlementRule === 'T+1' && side === 'SELL') {
    adjustments.push('A股 T+1 规则已注入：仅校验昨日已交割可用余额 (can_use_volume)');
  }

  // Cost calculation (Commission + Stamp Duty + Estimated Margin)
  const notional = normalizedQty * price * meta.contractMultiplier;
  const estimatedMargin = marketType === 'FUTURES' ? notional / leverage : notional;
  const feeBps = type === 'LIMIT' ? venue.makerFeeBps : venue.takerFeeBps;
  const estimatedCommission = notional * (feeBps / 10000);
  const estimatedStampDuty =
    side === 'SELL' && venue.stampDutySellBps > 0
      ? notional * (venue.stampDutySellBps / 10000)
      : 0;
  if (estimatedStampDuty > 0) {
    adjustments.push(
      `卖出自动计提印花税 (${venue.stampDutySellBps} bps)：${estimatedStampDuty.toFixed(2)} ${meta.currency}`
    );
  }

  if (nativeSymbol !== symbol) {
    adjustments.push(`标的代码标准化映射：${symbol} → ${nativeSymbol}`);
  }

  // Build authentic native protocol payload preview
  let nativePayload: Record<string, string | number | boolean>;
  if (venueId === 'qmt') {
    nativePayload = {
      api: 'xttrader.order_stock',
      stock_code: nativeSymbol,
      order_type: side === 'BUY' ? 23 : 24,
      order_volume: normalizedQty,
      price_type: type === 'MARKET' ? 42 : 11,
      price: type === 'MARKET' ? 0 : price,
      strategy_name: 'QuantDesk_MA_Trend',
    };
  } else if (venueId === 'ctp') {
    nativePayload = {
      struct: 'CThostFtdcInputOrderField',
      InstrumentID: nativeSymbol,
      Direction: side === 'BUY' ? '0 (Buy)' : '1 (Sell)',
      CombOffsetFlag: orderOffset === 'OPEN' ? '0 (Open)' : '3 (CloseToday)',
      VolumeTotalOriginal: normalizedQty,
      LimitPrice: price,
      OrderPriceType: type === 'MARKET' ? '1 (AnyPrice)' : '2 (LimitPrice)',
    };
  } else if (venueId === 'ibkr') {
    nativePayload = {
      endpoint: 'POST /iserver/account/{id}/orders',
      conid_route: nativeSymbol,
      side,
      orderType: type === 'MARKET' ? 'MKT' : 'LMT',
      quantity: normalizedQty,
      price: type === 'LIMIT' ? price : 0,
      tif: 'DAY',
    };
  } else if (venueId === 'futu') {
    nativePayload = {
      proto: 'Trd_PlaceOrder.C2S',
      code: nativeSymbol,
      trdSide: side === 'BUY' ? 'TrdSide_Buy' : 'TrdSide_Sell',
      orderType: type === 'MARKET' ? 'OrderType_Market' : 'OrderType_Normal',
      qty: normalizedQty,
      price,
    };
  } else if (venueId === 'alpaca') {
    nativePayload = {
      endpoint: 'POST /v2/orders',
      symbol: nativeSymbol,
      side: side.toLowerCase(),
      type: type.toLowerCase(),
      qty: normalizedQty,
      time_in_force: 'day',
    };
  } else if (venueId === 'binance' && marketType === 'FUTURES') {
    nativePayload = {
      endpoint: 'POST /fapi/v1/order',
      symbol: nativeSymbol,
      side,
      type,
      quantity: normalizedQty,
      price: type === 'LIMIT' ? price : 0,
      leverage,
      reduceOnly,
      marginMode,
    };
  } else if (venueId === 'okx' && marketType === 'FUTURES') {
    nativePayload = {
      endpoint: 'POST /api/v5/trade/order',
      instId: nativeSymbol,
      tdMode: marginMode === 'ISOLATED' ? 'isolated' : 'cross',
      side: side.toLowerCase(),
      ordType: type.toLowerCase(),
      sz: normalizedQty,
      reduceOnly,
    };
  } else if (venueId === 'bybit' && marketType === 'FUTURES') {
    nativePayload = {
      endpoint: 'POST /v5/order/create',
      category: 'linear',
      symbol: nativeSymbol,
      side: side === 'BUY' ? 'Buy' : 'Sell',
      orderType: type === 'MARKET' ? 'Market' : 'Limit',
      qty: normalizedQty,
      reduceOnly,
    };
  } else {
    nativePayload = {
      endpoint: venueId === 'binance' ? 'POST /api/v3/order' : venue.adapterDriver,
      symbol: nativeSymbol,
      side,
      type,
      quantity: normalizedQty,
      price: type === 'LIMIT' ? price : 0,
      newClientOrderId: `qd_${Date.now().toString(36)}`,
    };
  }

  return {
    venueId: venue.id,
    venueName: venue.name,
    protocol: venue.protocol,
    canonicalSymbol: symbol,
    nativeSymbol,
    marketType,
    futuresAction,
    leverage,
    reduceOnly,
    estimatedMargin,
    requestedQty: quantity,
    normalizedQty,
    lotSizeApplied: lotSize,
    contractMultiplier: meta.contractMultiplier,
    orderOffset,
    settlementRule,
    estimatedCommission,
    estimatedStampDuty,
    totalEstimatedCost: estimatedCommission + estimatedStampDuty,
    currency: meta.currency,
    adjustments,
    nativePayload,
  };
}
