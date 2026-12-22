import crypto from 'node:crypto';
import {
  buildVenueCatalog,
  isBinanceTradFiUsSymbol,
  mapToBinanceFuturesSymbol,
  normalizeVenueOrder,
} from '../quant/venues.ts';
import { validateOrderRisk } from '../quant/risk.ts';
import { getSymbolMeta, isPerpetualSymbol } from '../quant/marketGenerator.ts';
import { computePositionCostBasis, type PositionTransferEvent } from '../quant/positionCost.ts';
import {
  resolveOpeningDirection,
  shouldPaperLimitOrderFill,
  validateTpSlLevels,
} from '../quant/tpSl.ts';
import {
  computeOrderPlanLifecycle,
  generateClientAlgoId,
  generateOrderPlanId,
  isDeterministicExchangeError,
  isProtectionEndpointOutageError,
  reconcilePlansAgainstExchange,
} from '../quant/orderLifecycle.ts';
import {
  executeWithIdempotency,
  getOrderPlanById,
  getProtectionModuleHealth,
  listOrderPlans,
  markOrderPlanStoppedOut,
  recordProtectionOutcome,
  resetProtectionModuleHealth,
  saveAllOrderPlans,
  upsertOrderPlan,
} from './orderPlanStore.ts';
export { markOrderPlanStoppedOut };
import type {
  ExchangeId,
  ExecutionMode,
  ExecutionStatusPayload,
  FuturesMarginMode,
  FuturesOrderAction,
  LiveAccountSnapshot,
  MarketType,
  OrderExecuteResponse,
  OrderLifecycleState,
  OrderPlanEntryLeg,
  OrderPlanRecord,
  OrderRecord,
  OrderSide,
  OrderStatus,
  OrderType,
  PositionRecord,
  PositionTradeFill,
  ProtectiveOrderLeg,
  ReconciliationDiffItem,
  RiskConfig,
  SymbolId,
  SymbolTradeHistoryPayload,
  SyncHealthState,
  VenueBalanceItem,
  VenueConnectivityResult,
  VenueDiagnosticCheck,
  VenueOpenOrderItem,
  VenuePositionItem,
  VenueReadinessItem,
  WalletTransferDirection,
  WalletTransferRecord,
  WalletTransferResponse,
} from '../quant/types.ts';
import {
  TRANSFER_ASSET_RE,
  TRANSFER_DIRECTION_META,
  VALID_TRANSFER_DIRECTIONS,
} from '../quant/walletTransfer.ts';
import {
  aggregateUnifiedPnlLedger,
  classifySpotMarketBucket,
  type FuturesIncomeLedgerInput,
  type FuturesOpenPositionInput,
  type FuturesTradeLedgerInput,
  type SpotAssetLedgerInput,
} from '../quant/pnlLedger.ts';
import type {
  AllWalletNetDepositSummary,
  ExternalCapitalFlowRecord,
  ExternalFlowChannelStatus,
  FundingAssetHoldingItem,
  UnifiedPnlCapitalFlowSummary,
  UnifiedPnlLedgerPayload,
} from '../quant/types.ts';
import {
  computeAllWalletNetDepositSummary,
  type RawWalletBalanceEntry,
} from '../quant/capitalFlowReconciliation.ts';

export { getProtectionModuleHealth, resetProtectionModuleHealth };

export interface SignedHttpRequest {
  url: string;
  method: 'GET' | 'POST' | 'DELETE';
  headers: Record<string, string>;
  body?: string;
}

export interface ExecuteLiveOrderParams {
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
  takeProfitPrice?: number;
  stopLossPrice?: number;
  referenceMarketPrice?: number;
  clientOrderId?: string;
  planId?: string;
  idempotencyKey?: string;
  splitIndex?: number;
  splitTotal?: number;
  splitReason?: string;
  planTotalRiskUsd?: number;
  planTotalQuantity?: number;
  /** Optional signal/idea metadata for backend stop-loss re-entry protection */
  signalId?: string;
  signalTimestamp?: number;
  ideaKey?: string;
  riskBudgetReverified?: boolean;
  allowUnprotectedOpen?: boolean;
  /** Optional custom file path for order plan & idempotency persistence (for isolated tests) */
  planStorePath?: string;
  executionMode: ExecutionMode;
  source: 'MANUAL' | 'AUTO_MA_STRATEGY' | 'KILL_SWITCH';
  riskContext: {
    accountEquityUsdt: number;
    dailyPnlPct: number;
    positions: PositionRecord[];
    openOrders?: OrderRecord[];
    riskConfig: RiskConfig;
    circuitBreakerTripped: boolean;
  };
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface CancelLiveOrderParams {
  venueId: ExchangeId;
  symbol: SymbolId;
  exchangeOrderId: string;
  clientAlgoId?: string;
  isConditional?: boolean;
  marketType?: MarketType;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

const DEFAULT_SERVER_MAX_LIVE_NOTIONAL_USD = 25000;
const REQUEST_TIMEOUT_MS = 8000;

function isNonEmpty(value: string | undefined): boolean {
  return typeof value === 'string' && sanitizeSecret(value).length > 0;
}

function sanitizeSecret(value: string | undefined): string {
  if (typeof value !== 'string') return '';
  let s = value.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function isEnvTrue(value: string | undefined): boolean {
  const v = sanitizeSecret(value).toLowerCase();
  return v === 'true' || v === '1' || v === 'yes' || v === 'on';
}

function isEnvFalse(value: string | undefined): boolean {
  const v = sanitizeSecret(value).toLowerCase();
  return v === 'false' || v === '0' || v === 'no' || v === 'off';
}

const BINANCE_OFFICIAL_BASES = {
  mainnet: 'https://api.binance.com',
  testnet: 'https://testnet.binance.vision',
  demo: 'https://demo-api.binance.com',
} as const;

type BinanceMode = keyof typeof BINANCE_OFFICIAL_BASES;

/**
 * Validates an optional server-side Binance static-IP reverse proxy URL (configured ONLY via
 * Secrets BINANCE_API_BASE_URL, never from client input). Blocks cloud metadata / loopback SSRF hosts.
 */
export function parseBinanceProxyBaseUrl(rawUrl: string | undefined): string | null {
  let cleaned = sanitizeSecret(rawUrl);
  if (!cleaned) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host.startsWith('169.254.')
    ) {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function resolveBinanceConfig(env: Record<string, string | undefined>): {
  mode: BinanceMode;
  useTestnet: boolean;
  baseUrl: string;
  usingStaticProxy: boolean;
  proxyToken: string | undefined;
  hostLabel: string;
  environment: 'TESTNET' | 'MAINNET';
} {
  const raw = sanitizeSecret(env.BINANCE_USE_TESTNET).toLowerCase();
  const proxyBase = parseBinanceProxyBaseUrl(env.BINANCE_API_BASE_URL);
  const proxyToken = sanitizeSecret(env.BINANCE_PROXY_TOKEN) || undefined;

  if (proxyBase) {
    const isMainnet = isEnvFalse(raw);
    const proxyHost = new URL(proxyBase).host;
    return {
      mode: isMainnet ? 'mainnet' : raw === 'demo' || raw === 'demo-api' ? 'demo' : 'testnet',
      useTestnet: !isMainnet,
      baseUrl: proxyBase,
      usingStaticProxy: true,
      proxyToken,
      hostLabel: `${proxyHost} (固定IP反代)`,
      environment: isMainnet ? 'MAINNET' : 'TESTNET',
    };
  }

  if (raw === 'demo' || raw === 'demo-api') {
    return {
      mode: 'demo',
      useTestnet: true,
      baseUrl: BINANCE_OFFICIAL_BASES.demo,
      usingStaticProxy: false,
      proxyToken: undefined,
      hostLabel: 'demo-api.binance.com (官网模拟盘)',
      environment: 'TESTNET',
    };
  }
  if (isEnvFalse(raw)) {
    return {
      mode: 'mainnet',
      useTestnet: false,
      baseUrl: BINANCE_OFFICIAL_BASES.mainnet,
      usingStaticProxy: false,
      proxyToken: undefined,
      hostLabel: 'api.binance.com',
      environment: 'MAINNET',
    };
  }
  return {
    mode: 'testnet',
    useTestnet: true,
    baseUrl: BINANCE_OFFICIAL_BASES.testnet,
    usingStaticProxy: false,
    proxyToken: undefined,
    hostLabel: 'testnet.binance.vision',
    environment: 'TESTNET',
  };
}

export function resolveBinanceFuturesConfig(env: Record<string, string | undefined>): {
  useTestnet: boolean;
  baseUrl: string;
  usingStaticProxy: boolean;
  proxyToken: string | undefined;
  hostLabel: string;
  environment: 'TESTNET' | 'MAINNET';
} {
  const spotCfg = resolveBinanceConfig(env);
  const futuresProxy = parseBinanceProxyBaseUrl(env.BINANCE_FUTURES_BASE_URL);
  const proxyToken = sanitizeSecret(env.BINANCE_PROXY_TOKEN) || undefined;

  if (futuresProxy) {
    const host = new URL(futuresProxy).host;
    return {
      useTestnet: spotCfg.useTestnet,
      baseUrl: futuresProxy,
      usingStaticProxy: true,
      proxyToken,
      hostLabel: `${host} (合约固定IP反代)`,
      environment: spotCfg.environment,
    };
  }

  if (spotCfg.environment === 'MAINNET') {
    return {
      useTestnet: false,
      baseUrl: 'https://fapi.binance.com',
      usingStaticProxy: false,
      proxyToken: undefined,
      hostLabel: 'fapi.binance.com',
      environment: 'MAINNET',
    };
  }

  return {
    useTestnet: true,
    baseUrl: 'https://testnet.binancefuture.com',
    usingStaticProxy: false,
    proxyToken: undefined,
    hostLabel: 'testnet.binancefuture.com',
    environment: 'TESTNET',
  };
}

export function resolveBinancePapiConfig(env: Record<string, string | undefined>): {
  useTestnet: boolean;
  baseUrl: string;
  usingStaticProxy: boolean;
  proxyToken: string | undefined;
  hostLabel: string;
  environment: 'TESTNET' | 'MAINNET';
} {
  const spotCfg = resolveBinanceConfig(env);
  const papiProxy = parseBinanceProxyBaseUrl(env.BINANCE_PAPI_BASE_URL);
  const proxyToken = sanitizeSecret(env.BINANCE_PROXY_TOKEN) || undefined;

  if (papiProxy) {
    const host = new URL(papiProxy).host;
    return {
      useTestnet: spotCfg.useTestnet,
      baseUrl: papiProxy,
      usingStaticProxy: true,
      proxyToken,
      hostLabel: `${host} (统一账户固定IP反代)`,
      environment: spotCfg.environment,
    };
  }

  return {
    useTestnet: spotCfg.useTestnet,
    baseUrl: 'https://papi.binance.com',
    usingStaticProxy: false,
    proxyToken: undefined,
    hostLabel: 'papi.binance.com (统一账户)',
    environment: spotCfg.environment,
  };
}

const detectedBinanceAccountModeCache = new Map<string, 'PORTFOLIO_MARGIN' | 'CLASSIC_FUTURES'>();

function getBinanceKeyFingerprint(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey || 'anon').digest('hex').slice(0, 16);
}

function getPreferredBinanceAccountMode(
  env: Record<string, string | undefined>,
  apiKey: string
): 'PORTFOLIO_MARGIN' | 'CLASSIC_FUTURES' | null {
  const explicit = sanitizeSecret(env.BINANCE_ACCOUNT_MODE).toLowerCase();
  if (explicit === 'portfolio_margin' || explicit === 'papi' || explicit === 'unified') {
    return 'PORTFOLIO_MARGIN';
  }
  if (explicit === 'classic' || explicit === 'fapi') {
    return 'CLASSIC_FUTURES';
  }
  if (parseBinanceProxyBaseUrl(env.BINANCE_PAPI_BASE_URL)) {
    return 'PORTFOLIO_MARGIN';
  }
  return detectedBinanceAccountModeCache.get(getBinanceKeyFingerprint(apiKey)) ?? null;
}

function getServerMaxLiveNotional(env: Record<string, string | undefined>): number {
  const parsed = Number(env.MAX_LIVE_ORDER_NOTIONAL_USD);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return DEFAULT_SERVER_MAX_LIVE_NOTIONAL_USD;
}

/**
 * Validates optional server-configured local bridge URL (never accepted from client requests).
 */
export function parseBridgeUrl(rawUrl: string | undefined): URL | null {
  if (!isNonEmpty(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl!.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function generateClientOrderId(prefix = 'qd'): string {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(4).toString('hex');
  return `${prefix}_${ts}_${rand}`.slice(0, 32);
}

/**
 * Evaluates server-side credential readiness and environment (Testnet vs Mainnet vs Bridge)
 * without ever exposing any secret value to the frontend.
 */
export function evaluateExecutionStatus(
  env: Record<string, string | undefined> = process.env
): ExecutionStatusPayload {
  const liveTradingArmed = isEnvTrue(env.LIVE_TRADING_ENABLED);
  const serverMaxLiveNotionalUsd = getServerMaxLiveNotional(env);

  const checkMissing = (keys: string[]) => keys.filter((k) => !isNonEmpty(env[k]));

  const binanceCfg = resolveBinanceConfig(env);
  const okxDemo = !isEnvFalse(env.OKX_USE_DEMO);
  const bybitTestnet = !isEnvFalse(env.BYBIT_USE_TESTNET);
  const alpacaPaper = !isEnvFalse(env.ALPACA_USE_PAPER);

  const binanceMissing = checkMissing(['BINANCE_API_KEY', 'BINANCE_API_SECRET']);
  const okxMissing = checkMissing(['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_PASSPHRASE']);
  const bybitMissing = checkMissing(['BYBIT_API_KEY', 'BYBIT_API_SECRET']);
  const alpacaMissing = checkMissing(['ALPACA_API_KEY', 'ALPACA_API_SECRET']);

  const ibkrMissing = checkMissing(['IBKR_PORTAL_URL']);
  const futuMissing = checkMissing(['FUTU_BRIDGE_URL']);
  const qmtMissing = checkMissing(['QMT_ACCOUNT_ID', 'QMT_BRIDGE_URL']);
  const ctpMissing = checkMissing(['CTP_BROKER_ID', 'CTP_USER_ID', 'CTP_BRIDGE_URL']);

  const hostOf = (raw: string | undefined, fallback: string): string => {
    const u = parseBridgeUrl(raw);
    return u ? u.host : fallback;
  };

  const venues: Record<ExchangeId, VenueReadinessItem> = {
    paper: {
      id: 'paper',
      configured: true,
      directApiSupported: true,
      environment: 'SIMULATED',
      requiredEnvVars: [],
      missingEnvVars: [],
      endpointHost: 'internal://paper-oms',
    },
    binance: {
      id: 'binance',
      configured: binanceMissing.length === 0,
      directApiSupported: true,
      environment: binanceCfg.environment,
      requiredEnvVars: ['BINANCE_API_KEY', 'BINANCE_API_SECRET'],
      missingEnvVars: binanceMissing,
      endpointHost: binanceCfg.hostLabel,
    },
    okx: {
      id: 'okx',
      configured: okxMissing.length === 0,
      directApiSupported: true,
      environment: okxDemo ? 'TESTNET' : 'MAINNET',
      requiredEnvVars: ['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_PASSPHRASE'],
      missingEnvVars: okxMissing,
      endpointHost: okxDemo ? 'www.okx.com (模拟盘)' : 'www.okx.com',
    },
    bybit: {
      id: 'bybit',
      configured: bybitMissing.length === 0,
      directApiSupported: true,
      environment: bybitTestnet ? 'TESTNET' : 'MAINNET',
      requiredEnvVars: ['BYBIT_API_KEY', 'BYBIT_API_SECRET'],
      missingEnvVars: bybitMissing,
      endpointHost: bybitTestnet ? 'api-testnet.bybit.com' : 'api.bybit.com',
    },
    alpaca: {
      id: 'alpaca',
      configured: alpacaMissing.length === 0,
      directApiSupported: true,
      environment: alpacaPaper ? 'TESTNET' : 'MAINNET',
      requiredEnvVars: ['ALPACA_API_KEY', 'ALPACA_API_SECRET'],
      missingEnvVars: alpacaMissing,
      endpointHost: alpacaPaper ? 'paper-api.alpaca.markets' : 'api.alpaca.markets',
    },
    ibkr: {
      id: 'ibkr',
      configured: ibkrMissing.length === 0 && parseBridgeUrl(env.IBKR_PORTAL_URL) !== null,
      directApiSupported: false,
      environment: 'LOCAL_BRIDGE',
      requiredEnvVars: ['IBKR_PORTAL_URL'],
      missingEnvVars: ibkrMissing,
      endpointHost: hostOf(env.IBKR_PORTAL_URL, 'localhost:5000 (需部署 Client Portal)'),
    },
    futu: {
      id: 'futu',
      configured: futuMissing.length === 0 && parseBridgeUrl(env.FUTU_BRIDGE_URL) !== null,
      directApiSupported: false,
      environment: 'LOCAL_BRIDGE',
      requiredEnvVars: ['FUTU_BRIDGE_URL'],
      missingEnvVars: futuMissing,
      endpointHost: hostOf(env.FUTU_BRIDGE_URL, '127.0.0.1:11111 (需部署 OpenD 桥接)'),
    },
    qmt: {
      id: 'qmt',
      configured: qmtMissing.length === 0 && parseBridgeUrl(env.QMT_BRIDGE_URL) !== null,
      directApiSupported: false,
      environment: 'LOCAL_BRIDGE',
      requiredEnvVars: ['QMT_ACCOUNT_ID', 'QMT_BRIDGE_URL'],
      missingEnvVars: qmtMissing,
      endpointHost: hostOf(env.QMT_BRIDGE_URL, 'local MiniQMT HTTP Bridge'),
    },
    ctp: {
      id: 'ctp',
      configured: ctpMissing.length === 0 && parseBridgeUrl(env.CTP_BRIDGE_URL) !== null,
      directApiSupported: false,
      environment: 'LOCAL_BRIDGE',
      requiredEnvVars: ['CTP_BROKER_ID', 'CTP_USER_ID', 'CTP_BRIDGE_URL'],
      missingEnvVars: ctpMissing,
      endpointHost: hostOf(env.CTP_BRIDGE_URL, 'local CTP HTTP Bridge'),
    },
  };

  const protHealth = getProtectionModuleHealth();
  return {
    liveTradingArmed,
    serverMaxLiveNotionalUsd,
    venues,
    protectionModuleHealthy: protHealth.healthy,
    protectionModuleReason: protHealth.reason,
  };
}

// ============================================================================
// Pure Cryptographic Request Builders (Unit-Testable)
// ============================================================================

export function buildBinanceSignedRequest(params: {
  method: 'GET' | 'POST' | 'DELETE';
  path:
    | '/api/v3/account'
    | '/api/v3/order'
    | '/api/v3/openOrders'
    | '/api/v3/myTrades'
    | '/sapi/v1/convert/tradeFlow'
    | '/sapi/v1/asset/transfer'
    | '/sapi/v1/asset/wallet/balance'
    | '/sapi/v1/asset/get-funding-asset'
    | '/sapi/v1/capital/deposit/hisrec'
    | '/sapi/v1/capital/withdraw/history'
    | '/sapi/v1/c2c/orderMatch/listUserOrderHistory'
    | '/sapi/v1/fiat/orders'
    | '/sapi/v1/fiat/payments'
    | '/sapi/v1/pay/transactions'
    | '/sapi/v1/portfolio/account'
    | '/sapi/v1/account/apiRestrictions'
    | '/fapi/v1/order'
    | '/fapi/v1/openOrders'
    | '/fapi/v1/algoOrder'
    | '/fapi/v1/algoOpenOrders'
    | '/fapi/v1/openAlgoOrders'
    | '/fapi/v1/allAlgoOrders'
    | '/fapi/v1/leverage'
    | '/fapi/v1/marginType'
    | '/fapi/v2/account'
    | '/fapi/v2/positionRisk'
    | '/fapi/v1/userTrades'
    | '/fapi/v1/income'
    | '/papi/v1/account'
    | '/papi/v1/balance'
    | '/papi/v1/um/account'
    | '/papi/v1/um/positionRisk'
    | '/papi/v1/um/order'
    | '/papi/v1/um/openOrders'
    | '/papi/v1/um/algo/order'
    | '/papi/v1/um/algo/allOpenOrders'
    | '/papi/v1/um/algo/algoOrder'
    | '/papi/v1/um/algo/openAlgoOrders'
    | '/papi/v1/um/algo/allAlgoOrders'
    | '/papi/v1/um/leverage'
    | '/papi/v1/um/income'
    | '/papi/v1/um/userTrades';
  queryParams: Record<string, string | number>;
  apiKey: string;
  apiSecret: string;
  useTestnet: boolean;
  baseUrlOverride?: string;
  proxyToken?: string;
  timestampMs?: number;
}): SignedHttpRequest {
  const baseUrl =
    params.baseUrlOverride ??
    (params.useTestnet ? BINANCE_OFFICIAL_BASES.testnet : BINANCE_OFFICIAL_BASES.mainnet);
  const ts = params.timestampMs ?? Date.now();
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params.queryParams)) {
    search.append(k, String(v));
  }
  search.append('recvWindow', '5000');
  search.append('timestamp', String(ts));

  const queryString = search.toString();
  const signature = crypto
    .createHmac('sha256', params.apiSecret)
    .update(queryString)
    .digest('hex');

  const headers: Record<string, string> = {
    'X-MBX-APIKEY': params.apiKey,
    Accept: 'application/json',
  };
  if (params.proxyToken) {
    headers['X-Proxy-Token'] = params.proxyToken;
  }

  return {
    url: `${baseUrl}${params.path}?${queryString}&signature=${signature}`,
    method: params.method,
    headers,
  };
}

export interface BinanceSymbolFilterSpec {
  tickSize?: string;
  stepSize?: string;
  minQty?: string;
  minNotional?: string;
}

/**
 * Pure Binance Algo Order API payload builder (shared by PAPI /papi/v1/um/algo/order
 * and Classic FAPI /fapi/v1/algoOrder).
 * Enforces official 2026 Algo Order field names (`algoType=CONDITIONAL`, `type`,
 * `triggerPrice`, `activatePrice`, `clientAlgoId`) and strict One-Way vs Hedge Mode
 * compatibility (`reduceOnly` omitted in Hedge Mode; `quantity` & `reduceOnly` omitted
 * whenever `closePosition=true`).
 */
export function buildBinanceAlgoOrderPayload(params: {
  nativeSymbol: string;
  side: OrderSide;
  type: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
  triggerPrice: string;
  activatePrice?: string;
  callbackRate?: number;
  quantity?: string;
  closePosition?: boolean;
  hedgePositionSide?: 'LONG' | 'SHORT';
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  clientAlgoId: string;
}): Record<string, string | number> {
  const query: Record<string, string | number> = {
    algoType: 'CONDITIONAL',
    symbol: params.nativeSymbol,
    side: params.side,
    type: params.type,
    workingType: params.workingType ?? 'MARK_PRICE',
    clientAlgoId: params.clientAlgoId,
  };

  if (params.type === 'TRAILING_STOP_MARKET') {
    if (params.activatePrice) {
      query.activatePrice = params.activatePrice;
    } else {
      query.activatePrice = params.triggerPrice;
    }
    if (params.callbackRate !== undefined && Number.isFinite(params.callbackRate)) {
      query.callbackRate = Number(Math.max(0.1, Math.min(5, params.callbackRate)).toFixed(2));
    }
  } else {
    query.triggerPrice = params.triggerPrice;
  }

  if (params.hedgePositionSide) {
    // Hedge Mode (双向持仓): positionSide specifies the leg; reduceOnly is forbidden by Binance
    query.positionSide = params.hedgePositionSide;
    if (params.closePosition) {
      query.closePosition = 'true';
    } else if (params.quantity && Number(params.quantity) > 0) {
      query.quantity = params.quantity;
    } else {
      query.closePosition = 'true';
    }
  } else {
    // One-Way Mode (单向持仓)
    if (params.closePosition) {
      // Binance strictly rejects closePosition=true combined with quantity or reduceOnly
      query.closePosition = 'true';
    } else if (params.quantity && Number(params.quantity) > 0) {
      query.quantity = params.quantity;
      query.reduceOnly = 'true';
    } else {
      query.closePosition = 'true';
    }
  }

  return query;
}

/**
 * Fallback tickSize & stepSize specs for major Binance USD-M Futures / PAPI contracts
 * when live /fapi/v1/exchangeInfo is unavailable (e.g., offline or mocked tests).
 * Notably BTCUSDT Futures tickSize is 0.1 (1 decimal), NOT Spot's 0.01 (2 decimals).
 */
export const BINANCE_FUTURES_FALLBACK_FILTERS: Record<string, BinanceSymbolFilterSpec> = {
  BTCUSDT: { tickSize: '0.1', stepSize: '0.001' },
  ETHUSDT: { tickSize: '0.01', stepSize: '0.001' },
  BNBUSDT: { tickSize: '0.01', stepSize: '0.01' },
  SOLUSDT: { tickSize: '0.01', stepSize: '0.01' },
  XRPUSDT: { tickSize: '0.0001', stepSize: '0.1' },
  DOGEUSDT: { tickSize: '0.00001', stepSize: '1' },
  ADAUSDT: { tickSize: '0.0001', stepSize: '1' },
  AVAXUSDT: { tickSize: '0.01', stepSize: '0.1' },
  LINKUSDT: { tickSize: '0.001', stepSize: '0.01' },
  LTCUSDT: { tickSize: '0.01', stepSize: '0.001' },
  SUIUSDT: { tickSize: '0.0001', stepSize: '0.1' },
  PAXGUSDT: { tickSize: '0.1', stepSize: '0.001' },
};

const binanceFilterCache = new Map<string, { spec: BinanceSymbolFilterSpec; fetchedAt: number }>();
const BINANCE_FILTER_TTL_MS = 15 * 60 * 1000;

function countDecimalsFromStep(stepSize: string | number): number {
  const raw = String(stepSize).trim();
  if (!raw) return 2;
  if (/e-/i.test(raw)) {
    const exp = Number(raw.split(/e-/i)[1]);
    return Number.isFinite(exp) ? Math.max(0, Math.min(8, exp)) : 2;
  }
  const dotIdx = raw.indexOf('.');
  if (dotIdx === -1) return 0;
  const frac = raw.slice(dotIdx + 1).replace(/0+$/, '');
  return Math.max(0, Math.min(8, frac.length));
}

/**
 * Quantizes a numeric price or quantity onto an exact multiple of Binance's
 * PRICE_FILTER tickSize or LOT_SIZE stepSize so orders never fail with
 * -4014 ("Price not increased by tick size.") or -1111 precision errors.
 */
export function quantizeToExchangeStep(
  value: number,
  stepSize: string | number | undefined,
  fallbackDecimals: number,
  mode: 'ROUND' | 'FLOOR' = 'ROUND'
): string {
  const safeFallbackDec = Math.max(0, Math.min(8, fallbackDecimals));
  if (!Number.isFinite(value) || value <= 0) {
    return (0).toFixed(safeFallbackDec);
  }
  const step = stepSize !== undefined ? Number(stepSize) : NaN;
  if (!Number.isFinite(step) || step <= 0) {
    return value.toFixed(safeFallbackDec);
  }
  const decimals = countDecimalsFromStep(stepSize as string | number);
  const ratio = value / step;
  const steps =
    mode === 'FLOOR'
      ? Math.floor(ratio + 1e-9)
      : Math.round(ratio);
  const aligned = Math.max(step, steps * step);
  return aligned.toFixed(decimals);
}

function parseBinanceExchangeInfoFilters(
  symbolsList: unknown
): Map<string, BinanceSymbolFilterSpec> {
  const map = new Map<string, BinanceSymbolFilterSpec>();
  if (!Array.isArray(symbolsList)) return map;
  for (const item of symbolsList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const sym = String(rec.symbol ?? '').toUpperCase();
    if (!sym) continue;
    const filters = Array.isArray(rec.filters) ? rec.filters : [];
    let tickSize: string | undefined;
    let stepSize: string | undefined;
    let minQty: string | undefined;
    let minNotional: string | undefined;
    for (const f of filters) {
      if (!f || typeof f !== 'object') continue;
      const fr = f as Record<string, unknown>;
      if (fr.filterType === 'PRICE_FILTER' && typeof fr.tickSize === 'string') {
        tickSize = fr.tickSize;
      } else if (fr.filterType === 'LOT_SIZE') {
        if (typeof fr.stepSize === 'string') stepSize = fr.stepSize;
        if (typeof fr.minQty === 'string') minQty = fr.minQty;
      } else if (fr.filterType === 'MIN_NOTIONAL' || fr.filterType === 'NOTIONAL') {
        if (typeof fr.notional === 'string') minNotional = fr.notional;
        else if (typeof fr.minNotional === 'string') minNotional = fr.minNotional;
      }
    }
    if (tickSize || stepSize || minQty || minNotional) {
      const spec: BinanceSymbolFilterSpec = {};
      if (tickSize !== undefined) spec.tickSize = tickSize;
      if (stepSize !== undefined) spec.stepSize = stepSize;
      if (minQty !== undefined) spec.minQty = minQty;
      if (minNotional !== undefined) spec.minNotional = minNotional;
      map.set(sym, spec);
    }
  }
  return map;
}

export async function fetchBinanceSymbolFilters(params: {
  marketType: 'FUTURES' | 'SPOT';
  nativeSymbol: string;
  baseUrl?: string;
  proxyToken?: string;
  useTestnet: boolean;
  fetchImpl?: typeof fetch;
  forceRefresh?: boolean;
}): Promise<BinanceSymbolFilterSpec | null> {
  const sym = params.nativeSymbol.toUpperCase();
  const cacheKey = `${params.marketType}:${params.useTestnet ? 'TEST' : 'MAIN'}:${sym}`;
  const now = Date.now();
  if (!params.forceRefresh) {
    const cached = binanceFilterCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < BINANCE_FILTER_TTL_MS) {
      return cached.spec;
    }
  }

  const fallback =
    params.marketType === 'FUTURES' ? BINANCE_FUTURES_FALLBACK_FILTERS[sym] ?? null : null;

  const isRealFetch = !params.fetchImpl || params.fetchImpl === fetch;
  const doFetch = params.fetchImpl ?? fetch;

  // When running with a custom mock fetch in unrelated order tests, only invoke live exchangeInfo
  // when explicitly forced or using the real runtime fetch.
  if (!isRealFetch && !params.forceRefresh) {
    return fallback;
  }

  const candidateBases: string[] = [];
  if (params.baseUrl) {
    candidateBases.push(params.baseUrl.replace(/\/+$/, ''));
  }
  if (params.marketType === 'FUTURES') {
    const direct = params.useTestnet
      ? 'https://testnet.binancefuture.com'
      : 'https://fapi.binance.com';
    if (!candidateBases.includes(direct)) candidateBases.push(direct);
  } else {
    const direct = params.useTestnet
      ? 'https://testnet.binance.vision'
      : 'https://api.binance.com';
    if (!candidateBases.includes(direct)) candidateBases.push(direct);
  }

  const path =
    params.marketType === 'FUTURES'
      ? '/fapi/v1/exchangeInfo'
      : `/api/v3/exchangeInfo?symbol=${encodeURIComponent(sym)}`;

  for (const base of candidateBases) {
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (params.proxyToken && params.baseUrl && base === params.baseUrl.replace(/\/+$/, '')) {
        headers['X-Proxy-Token'] = params.proxyToken;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      try {
        const res = await doFetch(`${base}${path}`, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
        if (!res.ok) continue;
        const json = (await res.json()) as Record<string, unknown>;
        const parsed = parseBinanceExchangeInfoFilters(json.symbols);
        for (const [k, spec] of parsed.entries()) {
          binanceFilterCache.set(
            `${params.marketType}:${params.useTestnet ? 'TEST' : 'MAIN'}:${k}`,
            { spec, fetchedAt: now }
          );
        }
        const exact = parsed.get(sym);
        if (exact) return exact;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Try next candidate base or fallback table
    }
  }

  return fallback;
}

export function buildOkxSignedRequest(params: {
  method: 'GET' | 'POST';
  requestPath: string;
  bodyObj?: Record<string, unknown>;
  apiKey: string;
  apiSecret: string;
  passphrase: string;
  useDemo: boolean;
  isoTimestamp?: string;
}): SignedHttpRequest {
  const timestamp = params.isoTimestamp ?? new Date().toISOString();
  const bodyStr = params.bodyObj ? JSON.stringify(params.bodyObj) : '';
  const prehash = `${timestamp}${params.method}${params.requestPath}${bodyStr}`;
  const sign = crypto
    .createHmac('sha256', params.apiSecret)
    .update(prehash)
    .digest('base64');

  const headers: Record<string, string> = {
    'OK-ACCESS-KEY': params.apiKey,
    'OK-ACCESS-SIGN': sign,
    'OK-ACCESS-TIMESTAMP': timestamp,
    'OK-ACCESS-PASSPHRASE': params.passphrase,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (params.useDemo) {
    headers['x-simulated-trading'] = '1';
  }

  return {
    url: `https://www.okx.com${params.requestPath}`,
    method: params.method,
    headers,
    body: bodyStr || undefined,
  };
}

export function buildBybitSignedRequest(params: {
  method: 'GET' | 'POST';
  path: '/v5/account/wallet-balance' | '/v5/order/create' | '/v5/order/cancel';
  queryString?: string;
  bodyObj?: Record<string, string | number | boolean>;
  apiKey: string;
  apiSecret: string;
  useTestnet: boolean;
  timestampMs?: number;
}): SignedHttpRequest {
  const baseUrl = params.useTestnet
    ? 'https://api-testnet.bybit.com'
    : 'https://api.bybit.com';
  const timestamp = String(params.timestampMs ?? Date.now());
  const recvWindow = '5000';
  const bodyStr = params.bodyObj ? JSON.stringify(params.bodyObj) : '';
  const payload = params.method === 'GET' ? params.queryString ?? '' : bodyStr;
  const prehash = `${timestamp}${params.apiKey}${recvWindow}${payload}`;
  const sign = crypto
    .createHmac('sha256', params.apiSecret)
    .update(prehash)
    .digest('hex');

  const url =
    params.method === 'GET' && params.queryString
      ? `${baseUrl}${params.path}?${params.queryString}`
      : `${baseUrl}${params.path}`;

  return {
    url,
    method: params.method,
    headers: {
      'X-BAPI-API-KEY': params.apiKey,
      'X-BAPI-SIGN': sign,
      'X-BAPI-TIMESTAMP': timestamp,
      'X-BAPI-RECV-WINDOW': recvWindow,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: params.method === 'POST' ? bodyStr : undefined,
  };
}

export function buildAlpacaSignedRequest(params: {
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  bodyObj?: Record<string, string | number>;
  apiKey: string;
  apiSecret: string;
  usePaper: boolean;
}): SignedHttpRequest {
  const baseUrl = params.usePaper
    ? 'https://paper-api.alpaca.markets'
    : 'https://api.alpaca.markets';
  const bodyStr = params.bodyObj ? JSON.stringify(params.bodyObj) : undefined;
  return {
    url: `${baseUrl}${params.path}`,
    method: params.method,
    headers: {
      'APCA-API-KEY-ID': params.apiKey,
      'APCA-API-SECRET-KEY': params.apiSecret,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: bodyStr,
  };
}

async function sendSignedRequest(
  req: SignedHttpRequest,
  fetchImpl: typeof fetch = fetch
): Promise<{
  status: number;
  ok: boolean;
  data: Record<string, unknown>;
  text: string;
  serverHeader?: string;
  redirected?: boolean;
  finalHost?: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: controller.signal,
    });
    const text = await res.text();
    const serverHeader = res.headers?.get('server') ?? undefined;
    let finalHost: string | undefined;
    try {
      if (res.url) finalHost = new URL(res.url).host;
    } catch {
      // ignore malformed URL
    }
    let data: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // Non-JSON error body
    }
    return {
      status: res.status,
      ok: res.ok,
      data,
      text,
      serverHeader,
      redirected: Boolean(res.redirected),
      finalHost,
    };
  } finally {
    clearTimeout(timer);
  }
}

function extractExchangeError(data: Record<string, unknown>, status: number, fallback: string): string {
  const candidates = [data.msg, data.retMsg, data.message, data.error];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return `通道返回错误 (HTTP ${status}): ${c.slice(0, 180)}`;
    }
  }
  return `${fallback} (HTTP ${status})`;
}

// ============================================================================
// Venue Connectivity & Live Account Snapshot
// ============================================================================

export async function testVenueConnectivity(
  venueId: ExchangeId,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<VenueConnectivityResult> {
  const started = Date.now();
  const status = evaluateExecutionStatus(env);
  const info = status.venues[venueId];

  if (venueId === 'paper') {
    return {
      venueId,
      ok: true,
      latencyMs: 1,
      environment: 'SIMULATED',
      accountStatus: 'ACTIVE_PAPER_OMS',
      message: '内置统一模拟撮合引擎运行正常，可随时切换至已配置密钥的实盘/测试网通道。',
    };
  }

  if (!info.configured) {
    return {
      venueId,
      ok: false,
      latencyMs: Date.now() - started,
      environment: info.environment,
      missingEnvVars: info.missingEnvVars,
      message: `尚未配置服务端凭据：请在 Secrets 中设置 ${info.missingEnvVars.join('、')} 后重新测试。`,
    };
  }

  try {
    if (venueId === 'binance') {
      const binanceCfg = resolveBinanceConfig(env);
      const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
      const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
      const req = buildBinanceSignedRequest({
        method: 'GET',
        path: '/api/v3/account',
        queryParams: {},
        apiKey,
        apiSecret,
        useTestnet: binanceCfg.useTestnet,
        baseUrlOverride: binanceCfg.baseUrl,
        proxyToken: binanceCfg.proxyToken,
      });
      const res = await sendSignedRequest(req, fetchImpl);
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        const errCode = res.data.code !== undefined ? Number(res.data.code) : null;
        const diagnostics: VenueDiagnosticCheck[] = [];

        // 1. Key & Secret format inspection (NEVER expose any secret characters!)
        const isPemKey =
          apiKey.includes('BEGIN ') ||
          apiSecret.includes('BEGIN ') ||
          apiSecret.includes('\n');
        const keyAlnum = /^[A-Za-z0-9]+$/.test(apiKey);
        const secAlnum = /^[A-Za-z0-9]+$/.test(apiSecret);
        const sameKeySecret = apiKey.length > 0 && apiKey === apiSecret;

        if (isPemKey) {
          diagnostics.push({
            item: '密钥格式校验',
            status: 'FAIL',
            detail: `检测到 PEM/私钥文本格式（Key ${apiKey.length} 位 / Secret ${apiSecret.length} 位）。当前通道使用 HMAC-SHA256，请在币安选择「系统生成」创建标准 64 位 API Key + Secret，而非 RSA / Ed25519。`,
          });
        } else if (sameKeySecret) {
          diagnostics.push({
            item: '密钥格式校验',
            status: 'FAIL',
            detail: `BINANCE_API_KEY 与 BINANCE_API_SECRET 内容完全相同（均为 ${apiKey.length} 位），请分别填写 API Key 和 Secret Key。`,
          });
        } else if (apiKey.length !== 64 || apiSecret.length !== 64 || !keyAlnum || !secAlnum) {
          diagnostics.push({
            item: '密钥格式校验',
            status: 'WARN',
            detail: `当前长度 Key=${apiKey.length}位(${keyAlnum ? '字母数字' : '含特殊字符/空格'})、Secret=${apiSecret.length}位(${secAlnum ? '字母数字' : '含特殊字符/空格'})；币安标准 HMAC 密钥通常各为 64 位纯字母数字，请检查是否复制截断或粘错内容。`,
          });
        } else {
          diagnostics.push({
            item: '密钥格式校验',
            status: 'PASS',
            detail: 'Key(64位) 与 Secret(64位) 均符合币安标准 HMAC-SHA256 字符格式。',
          });
        }

        const rawProxyEnv = sanitizeSecret(env.BINANCE_API_BASE_URL);
        if (binanceCfg.usingStaticProxy) {
          diagnostics.push({
            item: '固定 IP 反代配置',
            status: 'PASS',
            detail: `已启用 ${binanceCfg.hostLabel} · X-Proxy-Token=${binanceCfg.proxyToken ? '已携带' : '未配置'}`,
          });
        } else if (rawProxyEnv) {
          diagnostics.push({
            item: '固定 IP 反代配置',
            status: 'FAIL',
            detail: '检测到 BINANCE_API_BASE_URL 但地址格式无效或被安全策略拦截，请填 https://你的反代域名。',
          });
        } else {
          diagnostics.push({
            item: '固定 IP 反代配置',
            status: 'WARN',
            detail: '尚未检测到 BINANCE_API_BASE_URL（当前直连官方节点，走云端动态 IP）；请在 Secrets 中填入反代地址与 BINANCE_PROXY_TOKEN。',
          });
        }

        const primaryLabel = binanceCfg.usingStaticProxy
          ? `固定IP反代 (${binanceCfg.hostLabel})`
          : binanceCfg.mode === 'mainnet'
            ? '现货主网 (api.binance.com)'
            : binanceCfg.mode === 'demo'
              ? '官网模拟盘 (demo-api.binance.com)'
              : '现货测试网 (testnet.binance.vision)';
        const isProxyOwn403 =
          binanceCfg.usingStaticProxy &&
          res.status === 403 &&
          errCode === null &&
          res.text.trim().length < 200;
        diagnostics.push({
          item: `当前目标 · ${primaryLabel}`,
          status: 'FAIL',
          detail: isProxyOwn403
            ? `HTTP 403${res.serverHeader ? ` (由 ${res.serverHeader} 直接拦截，耗时 ${latencyMs}ms，请求未到达币安)` : ''} · 请检查 Secrets 中 BINANCE_PROXY_TOKEN 是否与反代配置中的 X-Proxy-Token 完全一致（区分大小写），以及是否放行了 /api/v3/account 路径`
            : `HTTP ${res.status}${errCode !== null ? ` · code=${errCode}` : ''}${res.serverHeader ? ` · server=${res.serverHeader}` : ''} · ${String(res.data.msg ?? (res.text.slice(0, 80) || '鉴权被拒'))}`,
        });

        // 2. Read-only cross-environment diagnostic across official Spot / Demo / Futures hosts
        let matchedEnvHint: string | null = null;
        let matchedStatus: string | undefined;
        if (res.status === 401 || res.status === 400 || res.status === 403) {
          const spotAlts: Array<{ mode: BinanceMode; label: string }> =
            binanceCfg.mode === 'mainnet'
              ? [
                  { mode: 'testnet', label: '现货测试网 (testnet.binance.vision)' },
                  { mode: 'demo', label: '官网模拟盘 (demo-api.binance.com)' },
                ]
              : binanceCfg.mode === 'demo'
                ? [
                    { mode: 'mainnet', label: '现货主网 (api.binance.com)' },
                    { mode: 'testnet', label: '现货测试网 (testnet.binance.vision)' },
                  ]
                : [
                    { mode: 'mainnet', label: '现货主网 (api.binance.com)' },
                    { mode: 'demo', label: '官网模拟盘 (demo-api.binance.com)' },
                  ];

          for (const alt of spotAlts) {
            try {
              const probeReq = buildBinanceSignedRequest({
                method: 'GET',
                path: '/api/v3/account',
                queryParams: {},
                apiKey,
                apiSecret,
                useTestnet: alt.mode !== 'mainnet',
                baseUrlOverride: BINANCE_OFFICIAL_BASES[alt.mode],
              });
              const probeRes = await sendSignedRequest(probeReq, fetchImpl);
              const pCode = probeRes.data.code !== undefined ? Number(probeRes.data.code) : null;
              if (probeRes.ok) {
                diagnostics.push({
                  item: alt.label,
                  status: 'PASS',
                  detail: `HTTP 200 鉴权通过！你的密钥属于该环境（可交易：${probeRes.data.canTrade ? '是' : '仅只读'}）。`,
                });
                matchedStatus = `ENV_MISMATCH_${alt.mode.toUpperCase()}`;
                matchedEnvHint =
                  alt.mode === 'mainnet'
                    ? '检测到你配置的是 Binance 实盘主网 API Key（已在 api.binance.com 鉴权通过），但当前通道默认运行在测试网模式。请在 Settings > Secrets 中新增 BINANCE_USE_TESTNET=false 并保存即可连通实盘主网。'
                    : alt.mode === 'demo'
                      ? '检测到你配置的是 Binance 官网模拟交易 Key（已在 demo-api.binance.com 鉴权通过）。请在 Settings > Secrets 中设置 BINANCE_USE_TESTNET=demo 并保存即可连通。'
                      : '检测到你配置的是 Binance Spot Testnet 测试网 Key（已在 testnet.binance.vision 鉴权通过）。请将 BINANCE_USE_TESTNET 设为 true 并保存即可连通。';
                break;
              }
              diagnostics.push({
                item: alt.label,
                status: 'FAIL',
                detail: `HTTP ${probeRes.status}${pCode !== null ? ` · code=${pCode}` : ''}${pCode === -1022 ? '（Key有效但 Secret 签名不匹配！）' : ''}`,
              });
            } catch {
              // Ignore probe network errors
            }
          }

          // Also check Futures Testnet in case user created key on testnet.binancefuture.com
          if (!matchedEnvHint && fetchImpl === fetch) {
            try {
              const ts = Date.now();
              const qs = `recvWindow=5000&timestamp=${ts}`;
              const sig = crypto.createHmac('sha256', apiSecret).update(qs).digest('hex');
              const futRes = await sendSignedRequest(
                {
                  url: `https://testnet.binancefuture.com/fapi/v2/account?${qs}&signature=${sig}`,
                  method: 'GET',
                  headers: { 'X-MBX-APIKEY': apiKey, Accept: 'application/json' },
                },
                fetchImpl
              );
              if (futRes.ok) {
                diagnostics.push({
                  item: '合约测试网 (testnet.binancefuture.com)',
                  status: 'WARN',
                  detail: 'HTTP 200 鉴权通过！你创建的是「合约测试网」Key，而当前通道为现货 API，请改用现货测试网 testnet.binance.vision 或实盘现货 Key。',
                });
                matchedEnvHint =
                  '检测到你的密钥是「币安合约测试网 (testnet.binancefuture.com)」的 Key，而非现货 API Key。请改用现货测试网 (testnet.binance.vision) 或实盘主网现货 Key。';
              }
            } catch {
              // Optional probe
            }
          }
        }

        // 3. Server clock drift + current public egress IP (helps verify Binance IP whitelist)
        if (fetchImpl === fetch) {
          try {
            const [timeRes, ipRes] = await Promise.all([
              sendSignedRequest(
                { url: 'https://api.binance.com/api/v3/time', method: 'GET', headers: {} },
                fetchImpl
              ),
              sendSignedRequest(
                { url: 'https://api.ipify.org?format=json', method: 'GET', headers: {} },
                fetchImpl
              ),
            ]);
            if (timeRes.ok && typeof timeRes.data.serverTime === 'number') {
              const driftMs = Math.abs(Date.now() - timeRes.data.serverTime);
              diagnostics.push({
                item: '时钟同步校验',
                status: driftMs < 1500 ? 'PASS' : 'WARN',
                detail: `与币安服务器时间差 ${driftMs}ms（阈值 5000ms）`,
              });
            }
            if (ipRes.ok && typeof ipRes.data.ip === 'string') {
              diagnostics.push({
                item: '当前服务器出口 IP',
                status: 'WARN',
                detail: `${ipRes.data.ip}（若币安 API 勾选了「限制仅信任 IP 访问」，请确认该 IP 已加入白名单；云端容器重启后出口 IP 可能变化）`,
              });
            }
          } catch {
            // Optional diagnostic
          }
        }

        if (matchedEnvHint) {
          return {
            venueId,
            ok: false,
            latencyMs: Date.now() - started,
            environment: info.environment,
            accountStatus: matchedStatus,
            message: matchedEnvHint,
            diagnostics,
          };
        }

        const baseErr = extractExchangeError(res.data, res.status, 'Binance 签名鉴权失败');
        const anySecretErr = diagnostics.some((d) => d.detail.includes('code=-1022'));
        const extraHint = isProxyOwn403
          ? '（已定位：请求在你的固定 IP 反代层就被直接拒绝并返回 403，尚未转发到币安！请核对 Secrets 中的 BINANCE_PROXY_TOKEN 与反代配置是否完全一致，以及反代是否允许转发 /api/v3/account）'
          : anySecretErr
            ? '（已定位：API Key 本身有效，但 BINANCE_API_SECRET 签名校验失败，请重新核对 Secret！）'
            : errCode === -2014
              ? '（已定位：API Key 格式无效，请检查是否复制错内容或包含多余字符）'
              : res.status === 451
                ? '（已定位：当前云端节点所在地区受币安合规限制）'
                : errCode === -2015
                  ? '（币安将「Key不存在/已删除」「IP不在白名单」「未开启读取/现货权限」合并返回 -2015，请查看下方逐项诊断结果）'
                  : errCode === -1022
                    ? '（已定位：API Key 有效但 BINANCE_API_SECRET 签名不匹配，请重新核对 Secret）'
                    : errCode === -1021
                      ? '（已定位：服务器时间戳偏移，请重试）'
                      : '';

        return {
          venueId,
          ok: false,
          latencyMs,
          environment: info.environment,
          message: `${baseErr}${extraHint}`,
          diagnostics,
        };
      }
      const rawBalances = Array.isArray(res.data.balances)
        ? (res.data.balances as Array<{ asset: string; free: string; locked: string }>)
        : [];
      const balances: VenueBalanceItem[] = rawBalances
        .map((b) => ({ asset: b.asset, free: Number(b.free), locked: Number(b.locked) }))
        .filter((b) => b.free + b.locked > 0)
        .slice(0, 30);
      const envTitle =
        binanceCfg.mode === 'mainnet'
          ? '实盘主网'
          : binanceCfg.mode === 'demo'
            ? '官网模拟盘 (Demo)'
            : '测试网 (Testnet)';
      return {
        venueId,
        ok: true,
        latencyMs,
        environment: info.environment,
        accountStatus: res.data.canTrade ? 'CAN_TRADE' : 'READ_ONLY',
        balances,
        message: `Binance ${envTitle} 签名验证通过 (${latencyMs}ms)，可交易状态：${res.data.canTrade ? '已开启' : '仅只读'}。`,
      };
    }

    if (venueId === 'okx') {
      const req = buildOkxSignedRequest({
        method: 'GET',
        requestPath: '/api/v5/account/balance',
        apiKey: env.OKX_API_KEY!.trim(),
        apiSecret: env.OKX_API_SECRET!.trim(),
        passphrase: env.OKX_PASSPHRASE!.trim(),
        useDemo: env.OKX_USE_DEMO !== 'false',
      });
      const res = await sendSignedRequest(req, fetchImpl);
      const latencyMs = Date.now() - started;
      if (!res.ok || String(res.data.code) !== '0') {
        return {
          venueId,
          ok: false,
          latencyMs,
          environment: info.environment,
          message: extractExchangeError(res.data, res.status, 'OKX V5 签名鉴权失败'),
        };
      }
      const rows = Array.isArray(res.data.data) ? (res.data.data as Array<{ details?: Array<{ ccy: string; availBal: string; frozenBal: string }> }>) : [];
      const details = rows[0]?.details ?? [];
      const balances: VenueBalanceItem[] = details
        .map((d) => ({ asset: d.ccy, free: Number(d.availBal), locked: Number(d.frozenBal) }))
        .filter((b) => b.free + b.locked > 0)
        .slice(0, 8);
      return {
        venueId,
        ok: true,
        latencyMs,
        environment: info.environment,
        accountStatus: 'OKX_V5_READY',
        balances,
        message: `OKX V5 ${info.environment === 'TESTNET' ? '模拟盘' : '实盘'} 鉴权成功 (${latencyMs}ms)，已同步 ${balances.length} 项资产余额。`,
      };
    }

    if (venueId === 'bybit') {
      const req = buildBybitSignedRequest({
        method: 'GET',
        path: '/v5/account/wallet-balance',
        queryString: 'accountType=UNIFIED',
        apiKey: env.BYBIT_API_KEY!.trim(),
        apiSecret: env.BYBIT_API_SECRET!.trim(),
        useTestnet: env.BYBIT_USE_TESTNET !== 'false',
      });
      const res = await sendSignedRequest(req, fetchImpl);
      const latencyMs = Date.now() - started;
      if (!res.ok || Number(res.data.retCode) !== 0) {
        return {
          venueId,
          ok: false,
          latencyMs,
          environment: info.environment,
          message: extractExchangeError(res.data, res.status, 'Bybit V5 鉴权失败'),
        };
      }
      const list = ((res.data.result as { list?: Array<{ coin?: Array<{ coin: string; availableToWithdraw: string; locked: string }> }> })?.list) ?? [];
      const coins = list[0]?.coin ?? [];
      const balances: VenueBalanceItem[] = coins
        .map((c) => ({ asset: c.coin, free: Number(c.availableToWithdraw || 0), locked: Number(c.locked || 0) }))
        .filter((b) => b.free + b.locked > 0)
        .slice(0, 8);
      return {
        venueId,
        ok: true,
        latencyMs,
        environment: info.environment,
        accountStatus: 'BYBIT_UTA_READY',
        balances,
        message: `Bybit ${info.environment === 'TESTNET' ? 'Testnet' : '主网'} V5 统一账户连接成功 (${latencyMs}ms)。`,
      };
    }

    if (venueId === 'alpaca') {
      const req = buildAlpacaSignedRequest({
        method: 'GET',
        path: '/v2/account',
        apiKey: env.ALPACA_API_KEY!.trim(),
        apiSecret: env.ALPACA_API_SECRET!.trim(),
        usePaper: env.ALPACA_USE_PAPER !== 'false',
      });
      const res = await sendSignedRequest(req, fetchImpl);
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        return {
          venueId,
          ok: false,
          latencyMs,
          environment: info.environment,
          message: extractExchangeError(res.data, res.status, 'Alpaca 账户认证失败'),
        };
      }
      const cash = Number(res.data.cash ?? 0);
      const buyingPower = Number(res.data.buying_power ?? 0);
      return {
        venueId,
        ok: true,
        latencyMs,
        environment: info.environment,
        accountStatus: String(res.data.status ?? 'ACTIVE'),
        balances: [
          { asset: 'USD_CASH', free: cash, locked: 0 },
          { asset: 'BUYING_POWER', free: buyingPower, locked: 0 },
        ],
        message: `Alpaca ${info.environment === 'TESTNET' ? 'Paper 模拟盘' : '实盘美股'} 认证通过 (${latencyMs}ms)，账户状态：${String(res.data.status ?? 'ACTIVE')}。`,
      };
    }

    // Local Broker Bridge (IBKR / Futu / QMT / CTP)
    const bridgeMap: Record<string, string | undefined> = {
      ibkr: env.IBKR_PORTAL_URL,
      futu: env.FUTU_BRIDGE_URL,
      qmt: env.QMT_BRIDGE_URL,
      ctp: env.CTP_BRIDGE_URL,
    };
    const bridgeUrl = parseBridgeUrl(bridgeMap[venueId]);
    if (!bridgeUrl) {
      return {
        venueId,
        ok: false,
        latencyMs: Date.now() - started,
        environment: 'LOCAL_BRIDGE',
        message: `无效的本地券商桥接地址，请检查 ${info.requiredEnvVars.join(' / ')} 格式。`,
      };
    }
    const healthUrl = new URL('/health', bridgeUrl).toString();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (isNonEmpty(env.BROKER_BRIDGE_TOKEN)) {
      headers.Authorization = `Bearer ${env.BROKER_BRIDGE_TOKEN!.trim()}`;
    }
    const res = await sendSignedRequest({ url: healthUrl, method: 'GET', headers }, fetchImpl);
    const latencyMs = Date.now() - started;
    return {
      venueId,
      ok: res.ok,
      latencyMs,
      environment: 'LOCAL_BRIDGE',
      accountStatus: res.ok ? 'BRIDGE_ONLINE' : 'BRIDGE_ERROR',
      message: res.ok
        ? `本地券商桥接服务 (${bridgeUrl.host}) 连通正常 (${latencyMs}ms)。`
        : extractExchangeError(res.data, res.status, `本地桥接 ${bridgeUrl.host} 响应异常`),
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const reason = err instanceof Error && err.name === 'AbortError' ? '请求超时 (8s)' : '网络连接失败';
    return {
      venueId,
      ok: false,
      latencyMs,
      environment: info.environment,
      message: `${venueId.toUpperCase()} 连通性测试失败：${reason}，请检查网络出口或环境变量配置。`,
    };
  }
}

const STABLECOIN_ASSETS = new Set([
  'USDT',
  'USDC',
  'FDUSD',
  'BUSD',
  'USD',
  'TUSD',
  'USDP',
  'DAI',
]);

let binancePriceMapCache: { expiresAt: number; prices: Map<string, number> } | null = null;

async function fetchBinancePriceMap(
  baseUrl: string,
  proxyToken: string | undefined,
  fetchImpl: typeof fetch
): Promise<Map<string, number>> {
  const now = Date.now();
  const useCache = fetchImpl === fetch;
  if (useCache && binancePriceMapCache && binancePriceMapCache.expiresAt > now) {
    return binancePriceMapCache.prices;
  }
  const map = new Map<string, number>();
  const proxyHeaders: Record<string, string> = { Accept: 'application/json' };
  if (proxyToken) proxyHeaders['X-Proxy-Token'] = proxyToken;

  const tryUrls = Array.from(
    new Set([
      `${baseUrl}/api/v3/ticker/price`,
      'https://data-api.binance.vision/api/v3/ticker/price',
      'https://api.binance.com/api/v3/ticker/price',
    ])
  );
  for (const url of tryUrls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const r = await fetchImpl(url, {
          headers: url.startsWith(baseUrl) ? proxyHeaders : { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!r.ok) continue;
        const arr = (await r.json()) as Array<{ symbol?: string; price?: string }>;
        if (Array.isArray(arr) && arr.length > 0) {
          for (const row of arr) {
            const p = Number(row.price);
            if (row.symbol && Number.isFinite(p) && p > 0) {
              map.set(row.symbol.toUpperCase(), p);
            }
          }
          if (useCache) {
            binancePriceMapCache = { expiresAt: now + 15_000, prices: map };
          }
          return map;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Try next URL
    }
  }
  return map;
}

const TOKENIZED_EQUITY_ASSET_RE = /^[A-Z]{2,5}B$/;

async function fetchYahooFallbackUsdPrice(
  ticker: string,
  fetchImpl: typeof fetch
): Promise<number> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const r = await fetchImpl(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=1d&interval=1d`,
        {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
          signal: controller.signal,
        }
      );
      if (!r.ok) return 0;
      const json = (await r.json()) as {
        chart?: { result?: Array<{ meta?: { regularMarketPrice?: number } }> };
      };
      const px = Number(json.chart?.result?.[0]?.meta?.regularMarketPrice);
      return Number.isFinite(px) && px > 0 ? px : 0;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return 0;
  }
}

function resolveAssetUsdPrice(asset: string, priceMap: Map<string, number>): {
  underlying: string;
  isEarn: boolean;
  isStable: boolean;
  unitPriceUsd: number;
} {
  const upper = asset.trim().toUpperCase();
  const isEarn = upper.startsWith('LD') && upper.length > 2;
  const underlying = isEarn ? upper.slice(2) : upper;

  if (STABLECOIN_ASSETS.has(underlying)) {
    return { underlying, isEarn, isStable: true, unitPriceUsd: 1 };
  }

  const direct =
    priceMap.get(`${underlying}USDT`) ??
    priceMap.get(`${underlying}USDC`) ??
    priceMap.get(`${underlying}FDUSD`);
  if (direct !== undefined && direct > 0) {
    return { underlying, isEarn, isStable: false, unitPriceUsd: direct };
  }

  const btcPx = priceMap.get('BTCUSDT');
  const viaBtc = priceMap.get(`${underlying}BTC`);
  if (btcPx && viaBtc) {
    return { underlying, isEarn, isStable: false, unitPriceUsd: viaBtc * btcPx };
  }

  return { underlying, isEarn, isStable: false, unitPriceUsd: 0 };
}

const BINANCE_NATIVE_PAIR_RE = /^[A-Z0-9]{2,20}$/;

function deriveBinanceCandidatePairs(symbol: SymbolId): string[] {
  const upper = symbol.trim().toUpperCase();
  let base = upper;
  let explicitQuote: string | null = null;

  if (upper.includes('/')) {
    const [b, q] = upper.split('/');
    base = b ?? upper;
    explicitQuote = q ?? null;
  } else if (upper.includes('.')) {
    base = upper.split('.')[0] ?? upper;
  }

  if (base.startsWith('LD') && base.length > 2) {
    base = base.slice(2);
  }

  const quotes = explicitQuote
    ? Array.from(new Set([explicitQuote, 'USDT', 'FDUSD', 'USDC']))
    : ['USDT', 'FDUSD', 'USDC'];

  const pairs: string[] = [];
  for (const q of quotes) {
    if (base === q) continue;
    const candidate = `${base}${q}`;
    if (BINANCE_NATIVE_PAIR_RE.test(candidate)) {
      pairs.push(candidate);
    }
  }
  return pairs;
}

const binanceTradeHistoryCache = new Map<
  string,
  { expiresAt: number; payload: SymbolTradeHistoryPayload }
>();

interface BinanceConvertRow {
  quoteId?: string;
  orderId?: number | string;
  orderStatus?: string;
  fromAsset?: string;
  fromAmount?: string;
  toAsset?: string;
  toAmount?: string;
  ratio?: string;
  inverseRatio?: string;
  createTime?: number;
}

const binanceConvertCache = new Map<number, { expiresAt: number; rows: BinanceConvertRow[] }>();
const historicalSpotPriceCache = new Map<string, number>();

async function lookupBinanceHistoricalUsdPrice(params: {
  asset: string;
  tsSec: number;
  priceMap: Map<string, number>;
  baseUrl: string;
  proxyToken?: string;
  fetchImpl: typeof fetch;
}): Promise<number> {
  const upper = params.asset.trim().toUpperCase();
  if (STABLECOIN_ASSETS.has(upper) || upper === 'USD') return 1;
  const hourBucket = Math.floor(params.tsSec / 3600);
  const cacheKey = `${upper}:${hourBucket}`;
  const cached = historicalSpotPriceCache.get(cacheKey);
  if (cached !== undefined && cached > 0) return cached;

  // Try public 1h kline at exact swap timestamp (fast, unauthenticated, exact to the hour)
  const quoteCandidates = [`${upper}USDT`, `${upper}USDC`, `${upper}FDUSD`].filter((pair) =>
    params.priceMap.size === 0 || params.priceMap.has(pair)
  );
  for (const pair of quoteCandidates) {
    try {
      const startMs = hourBucket * 3600 * 1000;
      const url = `${params.baseUrl}/api/v3/klines?symbol=${encodeURIComponent(pair)}&interval=1h&startTime=${startMs}&limit=1`;
      const headers: Record<string, string> = {};
      if (params.proxyToken) headers['X-Proxy-Token'] = params.proxyToken;
      const res = await params.fetchImpl(url, { headers });
      if (res.ok) {
        const rows = (await res.json()) as unknown;
        if (Array.isArray(rows) && Array.isArray(rows[0])) {
          const closePx = Number(rows[0][4]);
          if (Number.isFinite(closePx) && closePx > 0) {
            historicalSpotPriceCache.set(cacheKey, closePx);
            return closePx;
          }
        }
      }
    } catch {
      // Fall back to spot priceMap below
    }
  }

  const fallback =
    params.priceMap.get(`${upper}USDT`) ??
    params.priceMap.get(`${upper}USDC`) ??
    params.priceMap.get(`${upper}FDUSD`) ??
    0;
  if (fallback > 0) {
    historicalSpotPriceCache.set(cacheKey, fallback);
  }
  return fallback;
}

async function fetchBinanceConvertRows(params: {
  apiKey: string;
  apiSecret: string;
  binanceCfg: ReturnType<typeof resolveBinanceConfig>;
  fetchImpl: typeof fetch;
  lookbackDays?: number;
}): Promise<BinanceConvertRow[]> {
  const useCache = params.fetchImpl === fetch;
  const nowMs = Date.now();
  const windowCount = Math.max(3, Math.min(6, Math.ceil((params.lookbackDays ?? 90) / 29)));
  if (useCache) {
    const hit = binanceConvertCache.get(windowCount);
    if (hit && hit.expiresAt > nowMs) {
      return hit.rows;
    }
  }

  // Binance Convert API allows max 30-day window per query; scan consecutive 29-day windows up to lookbackDays
  const WINDOW_MS = 29 * 24 * 60 * 60 * 1000;
  const allRows: BinanceConvertRow[] = [];
  const seenIds = new Set<string>();

  for (let w = 0; w < windowCount; w++) {
    const endTime = nowMs - w * WINDOW_MS;
    const startTime = endTime - WINDOW_MS;
    try {
      const req = buildBinanceSignedRequest({
        method: 'GET',
        path: '/sapi/v1/convert/tradeFlow',
        queryParams: { startTime, endTime, limit: 1000 },
        apiKey: params.apiKey,
        apiSecret: params.apiSecret,
        useTestnet: params.binanceCfg.useTestnet,
        baseUrlOverride: params.binanceCfg.baseUrl,
        proxyToken: params.binanceCfg.proxyToken,
      });
      const res = await sendSignedRequest(req, params.fetchImpl);
      if (!res.ok) {
        // Proxy only forwarding /api/v3/* or API key without SAPI permission -> stop silently
        break;
      }
      const parsed = JSON.parse(res.text) as { list?: BinanceConvertRow[] };
      const list = Array.isArray(parsed?.list) ? parsed.list : [];
      for (const row of list) {
        if (row.orderStatus && row.orderStatus.toUpperCase() !== 'SUCCESS') continue;
        const key = String(row.orderId ?? row.quoteId ?? `${row.createTime}-${row.fromAsset}-${row.toAsset}`);
        if (seenIds.has(key)) continue;
        seenIds.add(key);
        allRows.push(row);
      }
    } catch {
      break;
    }
  }

  if (useCache) {
    binanceConvertCache.set(windowCount, { expiresAt: nowMs + 180_000, rows: allRows });
  }
  return allRows;
}

export async function fetchVenueSymbolTrades(params: {
  venueId: ExchangeId;
  symbol: SymbolId;
  limit?: number;
  currentQty?: number;
  currentPrice?: number;
  lookbackDays?: number;
  convertRowsOverride?: BinanceConvertRow[];
  priceMapOverride?: Map<string, number>;
  transfersOverride?: PositionTransferEvent[];
  bypassCache?: boolean;
  planStorePath?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<SymbolTradeHistoryPayload> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const limit = Math.max(1, Math.min(500, Math.floor(params.limit ?? 200)));

  const emptyPayload = (message?: string): SymbolTradeHistoryPayload => ({
    ok: true,
    venueId: params.venueId,
    symbol: params.symbol,
    fills: [],
    avgCostPrice: null,
    breakevenCostPrice: null,
    netPositionQty: 0,
    totalBuyQty: 0,
    totalSellQty: 0,
    buyCount: 0,
    sellCount: 0,
    realizedPnlUsd: 0,
    convertFillCount: 0,
    costSource: 'UNAVAILABLE',
    message,
  });

  if (params.venueId !== 'binance') {
    return emptyPayload('当前通道暂未开通自动历史成交拉取，已支持本地成交记录与手动校准成本价。');
  }

  const status = evaluateExecutionStatus(env);
  if (!status.venues.binance.configured) {
    return emptyPayload('Binance API 凭据尚未配置。');
  }

  const useCache = fetchImpl === fetch && !params.bypassCache;
  const qtyKey =
    params.currentQty !== undefined && Number.isFinite(params.currentQty)
      ? params.currentQty.toFixed(6)
      : 'na';
  const transferKey = params.transfersOverride ? `tr:${params.transfersOverride.length}` : 'auto';
  const cacheKey = `${params.venueId}:${params.symbol}:${limit}:${qtyKey}:${transferKey}`;
  const nowMs = Date.now();
  if (useCache) {
    const cached = binanceTradeHistoryCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) {
      return cached.payload;
    }
  }

  const binanceCfg = resolveBinanceConfig(env);
  const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
  const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
  const isPerpTarget = isPerpetualSymbol(params.symbol);
  const mergedRawFills: Array<Omit<PositionTradeFill, 'action'>> = [];
  let matchedNativePair: string | undefined;

  // For Perpetual Futures symbols (e.g. ANT/USDT:PERP, MU/USDT:PERP, AVGO/USDT:PERP),
  // query Binance Portfolio Margin PAPI (/papi/v1/um/userTrades) or Classic Futures (/fapi/v1/userTrades)
  if (isPerpTarget) {
    const nativeFuturesPair = params.symbol
      .trim()
      .toUpperCase()
      .replace(':PERP', '')
      .replace('/', '');
    const papiCfg = resolveBinancePapiConfig(env);
    const futuresCfg = resolveBinanceFuturesConfig(env);
    const tryTargets: Array<{
      path: '/papi/v1/um/userTrades' | '/fapi/v1/userTrades';
      baseUrl: string;
      proxyToken?: string;
      useTestnet: boolean;
    }> = [];
    if (binanceCfg.environment === 'MAINNET') {
      tryTargets.push({
        path: '/papi/v1/um/userTrades',
        baseUrl: papiCfg.baseUrl,
        proxyToken: papiCfg.proxyToken,
        useTestnet: false,
      });
      if (binanceCfg.usingStaticProxy && binanceCfg.baseUrl !== papiCfg.baseUrl && !papiCfg.usingStaticProxy) {
        tryTargets.push({
          path: '/papi/v1/um/userTrades',
          baseUrl: binanceCfg.baseUrl,
          proxyToken: binanceCfg.proxyToken,
          useTestnet: false,
        });
      }
    }
    tryTargets.push({
      path: '/fapi/v1/userTrades',
      baseUrl: futuresCfg.baseUrl,
      proxyToken: futuresCfg.proxyToken,
      useTestnet: futuresCfg.useTestnet,
    });

    for (const target of tryTargets) {
      try {
        const res = await sendSignedRequest(
          buildBinanceSignedRequest({
            method: 'GET',
            path: target.path,
            queryParams: { symbol: nativeFuturesPair, limit },
            apiKey,
            apiSecret,
            useTestnet: target.useTestnet,
            baseUrlOverride: target.baseUrl,
            proxyToken: target.proxyToken,
          }),
          fetchImpl
        );
        if (!res.ok) continue;
        const parsed = JSON.parse(res.text) as unknown;
        if (!Array.isArray(parsed)) continue;
        matchedNativePair = nativeFuturesPair;
        for (const row of parsed as Array<Record<string, unknown>>) {
          const price = Number(row.price);
          const qty = Number(row.qty);
          const quoteQty = Number(row.quoteQty);
          const fee = Number(row.commission ?? 0);
          const tsSec = Math.floor(Number(row.time ?? 0) / 1000);
          if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0 || tsSec <= 0) {
            continue;
          }
          const rawSide = String(row.side ?? '').toUpperCase();
          const side: OrderSide = rawSide === 'SELL' || row.buyer === false ? 'SELL' : 'BUY';
          mergedRawFills.push({
            id: `bn-fut-${nativeFuturesPair}-${String(row.id ?? tsSec)}`,
            tradeId: row.id !== undefined ? String(row.id) : undefined,
            exchangeOrderId: row.orderId !== undefined ? String(row.orderId) : undefined,
            symbol: params.symbol,
            nativeSymbol: nativeFuturesPair,
            venueId: 'binance',
            side,
            price,
            quantity: qty,
            quoteQty: Number.isFinite(quoteQty) && quoteQty > 0 ? quoteQty : price * qty,
            fee: Number.isFinite(fee) && fee >= 0 ? fee : 0,
            feeAsset: typeof row.commissionAsset === 'string' ? row.commissionAsset : 'USDT',
            timestamp: tsSec,
            source: 'LIVE_EXCHANGE',
            isMaker: Boolean(row.maker),
          });
        }
        break;
      } catch {
        // Try next futures trade endpoint
      }
    }

    if (mergedRawFills.length > 0) {
      const computed = computePositionCostBasis(mergedRawFills, {
        currentQty: params.currentQty,
        currentPrice: params.currentPrice,
      });
      const payload: SymbolTradeHistoryPayload = {
        ok: true,
        venueId: 'binance',
        symbol: params.symbol,
        nativeSymbol: matchedNativePair,
        fills: computed.fills,
        avgCostPrice: computed.avgCostPrice,
        breakevenCostPrice: computed.breakevenCostPrice,
        netPositionQty: computed.netPositionQty,
        totalBuyQty: computed.totalBuyQty,
        totalSellQty: computed.totalSellQty,
        buyCount: computed.buyCount,
        sellCount: computed.sellCount,
        realizedPnlUsd: computed.realizedPnlUsd,
        convertFillCount: 0,
        hasUntrackedQtyGap: computed.hasUntrackedQtyGap,
        costSource: computed.avgCostPrice !== null ? 'EXCHANGE_TRADES' : 'UNAVAILABLE',
        message: `已同步 ${computed.fills.length} 笔币安 U本位合约逐笔成交 (${matchedNativePair})`,
      };
      if (fetchImpl === fetch || params.planStorePath !== undefined) {
        try {
          reconcileConfirmedStopLossFills({
            fills: computed.fills,
            planStorePath: params.planStorePath,
          });
        } catch {
          // Non-blocking SL reconciliation
        }
      }
      if (useCache) {
        binanceTradeHistoryCache.set(cacheKey, { expiresAt: nowMs + 45_000, payload });
      }
      return payload;
    }
    return emptyPayload('币安 U本位合约近期未查到该标的成交记录。');
  }

  const candidatePairs = deriveBinanceCandidatePairs(params.symbol);

  if (candidatePairs.length === 0) {
    return emptyPayload('该标的暂无对应的币安现货交易对。');
  }

  const baseUnderlying = (() => {
    const upper = params.symbol.trim().toUpperCase();
    const rawBase = upper.includes('/') ? upper.split('/')[0] : upper.split('.')[0];
    return rawBase.startsWith('LD') && rawBase.length > 2 ? rawBase.slice(2) : rawBase;
  })();

  interface BinanceMyTradeRow {
    id?: number | string;
    orderId?: number | string;
    symbol?: string;
    price?: string;
    qty?: string;
    quoteQty?: string;
    commission?: string;
    commissionAsset?: string;
    time?: number;
    isBuyer?: boolean;
    isMaker?: boolean;
  }

  for (const pair of candidatePairs) {
    try {
      const req = buildBinanceSignedRequest({
        method: 'GET',
        path: '/api/v3/myTrades',
        queryParams: { symbol: pair, limit },
        apiKey,
        apiSecret,
        useTestnet: binanceCfg.useTestnet,
        baseUrlOverride: binanceCfg.baseUrl,
        proxyToken: binanceCfg.proxyToken,
      });
      const res = await sendSignedRequest(req, fetchImpl);
      if (!res.ok) {
        // -1121 Invalid symbol simply means that quote pair doesn't exist on Binance -> try next pair
        continue;
      }
      const parsed = JSON.parse(res.text) as unknown;
      if (!Array.isArray(parsed) || parsed.length === 0) {
        continue;
      }

      if (!matchedNativePair) matchedNativePair = pair;

      for (const row of parsed as BinanceMyTradeRow[]) {
        const price = Number(row.price);
        const qty = Number(row.qty);
        const quoteQty = Number(row.quoteQty);
        const fee = Number(row.commission ?? 0);
        const tsSec = Math.floor(Number(row.time ?? 0) / 1000);
        if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0 || tsSec <= 0) {
          continue;
        }
        mergedRawFills.push({
          id: `bn-${pair}-${String(row.id ?? tsSec)}`,
          tradeId: row.id !== undefined ? String(row.id) : undefined,
          exchangeOrderId: row.orderId !== undefined ? String(row.orderId) : undefined,
          symbol: params.symbol,
          nativeSymbol: pair,
          venueId: 'binance',
          side: row.isBuyer ? 'BUY' : 'SELL',
          price,
          quantity: qty,
          quoteQty: Number.isFinite(quoteQty) && quoteQty > 0 ? quoteQty : price * qty,
          fee: Number.isFinite(fee) && fee >= 0 ? fee : 0,
          feeAsset: typeof row.commissionAsset === 'string' ? row.commissionAsset : undefined,
          timestamp: tsSec,
          source: 'LIVE_EXCHANGE',
          isMaker: Boolean(row.isMaker),
        });
      }
    } catch {
      // Try next quote pair on transient error
    }
  }

  // Also merge Binance Convert (闪兑) orders — BOTH stablecoin swaps AND cross-asset swaps (e.g. NVDAB->GOOGLB, SOXLB->SOXSB)
  let convertFillCount = 0;
  if (!binanceCfg.useTestnet) {
    const convertRows =
      params.convertRowsOverride ??
      (await fetchBinanceConvertRows({
        apiKey,
        apiSecret,
        binanceCfg,
        fetchImpl,
        lookbackDays: params.lookbackDays,
      }));
    const priceMap = params.priceMapOverride ?? new Map<string, number>();

    for (const row of convertRows) {
      const fromA = (row.fromAsset ?? '').toUpperCase();
      const toA = (row.toAsset ?? '').toUpperCase();
      const fromAmt = Number(row.fromAmount);
      const toAmt = Number(row.toAmount);
      const tsSec = Math.floor(Number(row.createTime ?? 0) / 1000);
      if (!Number.isFinite(fromAmt) || fromAmt <= 0 || !Number.isFinite(toAmt) || toAmt <= 0 || tsSec <= 0) {
        continue;
      }
      if (toA === baseUnderlying && STABLECOIN_ASSETS.has(fromA)) {
        const unitPx = fromAmt / toAmt;
        mergedRawFills.push({
          id: `bn-conv-${String(row.orderId ?? row.quoteId ?? tsSec)}`,
          symbol: params.symbol,
          nativeSymbol: `CONVERT(${fromA}->${toA})`,
          venueId: 'binance',
          side: 'BUY',
          price: unitPx,
          quantity: toAmt,
          quoteQty: fromAmt,
          fee: 0,
          feeAsset: fromA,
          timestamp: tsSec,
          source: 'LIVE_EXCHANGE',
        });
        convertFillCount += 1;
        if (!matchedNativePair) matchedNativePair = `${baseUnderlying}${fromA}`;
      } else if (fromA === baseUnderlying && STABLECOIN_ASSETS.has(toA)) {
        const unitPx = toAmt / fromAmt;
        mergedRawFills.push({
          id: `bn-conv-${String(row.orderId ?? row.quoteId ?? tsSec)}`,
          symbol: params.symbol,
          nativeSymbol: `CONVERT(${fromA}->${toA})`,
          venueId: 'binance',
          side: 'SELL',
          price: unitPx,
          quantity: fromAmt,
          quoteQty: toAmt,
          fee: 0,
          feeAsset: toA,
          timestamp: tsSec,
          source: 'LIVE_EXCHANGE',
        });
        convertFillCount += 1;
        if (!matchedNativePair) matchedNativePair = `${baseUnderlying}${toA}`;
      } else if (toA === baseUnderlying && fromA !== baseUnderlying) {
        // Cross-asset Convert BUY (e.g. NVDAB -> GOOGLB): value in USD at historical 1h kline price
        const unitPx = await lookupBinanceHistoricalUsdPrice({
          asset: baseUnderlying,
          tsSec,
          priceMap,
          baseUrl: binanceCfg.baseUrl,
          proxyToken: binanceCfg.proxyToken,
          fetchImpl,
        });
        if (unitPx > 0) {
          mergedRawFills.push({
            id: `bn-conv-x-${String(row.orderId ?? row.quoteId ?? tsSec)}-buy`,
            symbol: params.symbol,
            nativeSymbol: `CONVERT(${fromA}->${toA})`,
            venueId: 'binance',
            side: 'BUY',
            price: unitPx,
            quantity: toAmt,
            quoteQty: unitPx * toAmt,
            fee: 0,
            feeAsset: 'USDT',
            timestamp: tsSec,
            source: 'LIVE_EXCHANGE',
          });
          convertFillCount += 1;
          if (!matchedNativePair) matchedNativePair = `CONVERT(${fromA}->${toA})`;
        }
      } else if (fromA === baseUnderlying && toA !== baseUnderlying) {
        // Cross-asset Convert SELL (e.g. SOXLB -> SOXSB): value in USD at historical 1h kline price
        const unitPx = await lookupBinanceHistoricalUsdPrice({
          asset: baseUnderlying,
          tsSec,
          priceMap,
          baseUrl: binanceCfg.baseUrl,
          proxyToken: binanceCfg.proxyToken,
          fetchImpl,
        });
        if (unitPx > 0) {
          mergedRawFills.push({
            id: `bn-conv-x-${String(row.orderId ?? row.quoteId ?? tsSec)}-sell`,
            symbol: params.symbol,
            nativeSymbol: `CONVERT(${fromA}->${toA})`,
            venueId: 'binance',
            side: 'SELL',
            price: unitPx,
            quantity: fromAmt,
            quoteQty: unitPx * fromAmt,
            fee: 0,
            feeAsset: 'USDT',
            timestamp: tsSec,
            source: 'LIVE_EXCHANGE',
          });
          convertFillCount += 1;
          if (!matchedNativePair) matchedNativePair = `CONVERT(${fromA}->${toA})`;
        }
      }
    }
  }

  if (mergedRawFills.length === 0) {
    const fallback = emptyPayload(
      '币安现货近期未查到该标的成交记录（可能来自充币转入、闪兑或理财划转），可点击「校准成本价」手动填入。'
    );
    if (useCache) {
      binanceTradeHistoryCache.set(cacheKey, { expiresAt: nowMs + 45_000, payload: fallback });
    }
    return fallback;
  }

  let assetTransfers = params.transfersOverride;
  if (
    assetTransfers === undefined &&
    !binanceCfg.useTestnet &&
    fetchImpl === fetch &&
    params.currentQty !== undefined
  ) {
    try {
      const trHist = await fetchVenueTransferHistory('binance', env, fetchImpl);
      if (trHist.ok && trHist.records.length > 0) {
        assetTransfers = extractAssetTransferEvents(trHist.records, baseUnderlying);
      }
    } catch {
      // Ignore transfer lookup errors for standalone trade history calls
    }
  }

  const computed = computePositionCostBasis(mergedRawFills, {
    currentQty: params.currentQty,
    currentPrice: params.currentPrice,
    transfers: assetTransfers,
  });

  const payload: SymbolTradeHistoryPayload = {
    ok: true,
    venueId: 'binance',
    symbol: params.symbol,
    nativeSymbol: matchedNativePair,
    fills: computed.fills,
    avgCostPrice: computed.avgCostPrice,
    breakevenCostPrice: computed.breakevenCostPrice,
    netPositionQty: computed.netPositionQty,
    totalBuyQty: computed.totalBuyQty,
    totalSellQty: computed.totalSellQty,
    buyCount: computed.buyCount,
    sellCount: computed.sellCount,
    realizedPnlUsd: computed.realizedPnlUsd,
    convertFillCount,
    hasUntrackedQtyGap: computed.hasUntrackedQtyGap,
    unmatchedSellQty: computed.unmatchedSellQty,
    untrackedOutflowQty: computed.untrackedOutflowQty,
    transferredOutQty: computed.transferredOutQty,
    costSource: computed.avgCostPrice !== null ? 'EXCHANGE_TRADES' : 'UNAVAILABLE',
    message: `已同步 ${computed.fills.length} 笔币安历史成交 (${matchedNativePair}${convertFillCount > 0 ? ` · 含 ${convertFillCount} 笔闪兑` : ''})`,
  };

  if (fetchImpl === fetch || params.planStorePath !== undefined) {
    try {
      reconcileConfirmedStopLossFills({
        fills: computed.fills,
        planStorePath: params.planStorePath,
      });
    } catch {
      // Non-blocking SL reconciliation
    }
  }

  if (useCache) {
    binanceTradeHistoryCache.set(cacheKey, { expiresAt: nowMs + 45_000, payload });
  }
  return payload;
}

export async function fetchLiveAccountSnapshot(
  venueId: ExchangeId,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<LiveAccountSnapshot> {
  const now = Math.floor(Date.now() / 1000);
  const testRes = await testVenueConnectivity(venueId, env, fetchImpl);
  if (!testRes.ok) {
    return {
      venueId,
      ok: false,
      environment: testRes.environment,
      timestamp: now,
      balances: [],
      positions: [],
      message: testRes.message,
      missingEnvVars: testRes.missingEnvVars,
    };
  }

  let balances = testRes.balances ?? [];
  let positions: VenuePositionItem[] = [];
  let totalEquityUsd: number | undefined;
  let availableCashUsd: number | undefined;
  let futuresAvailableUsd: number | undefined;
  let futuresWalletBalanceUsd: number | undefined;
  let futuresUnrealizedPnlUsd: number | undefined;
  let futuresBalances: VenueBalanceItem[] | undefined;
  let futuresSyncStatus: 'OK' | 'NO_PERMISSION' | 'UNAVAILABLE' | undefined;
  let futuresSyncNote: string | undefined;
  let futuresAccountMode: 'PORTFOLIO_MARGIN' | 'CLASSIC_FUTURES' | undefined;
  let portfolioMarginUniMMR: number | undefined;
  let portfolioMarginStatus: string | undefined;
  let earnUsd: number | undefined;
  const openOrders: VenueOpenOrderItem[] = [];
  let openOrdersSynced = false;

  if (venueId === 'binance') {
    const binanceCfg = resolveBinanceConfig(env);
    const priceMap = await fetchBinancePriceMap(
      binanceCfg.baseUrl,
      binanceCfg.proxyToken,
      fetchImpl
    );

    // Optional fallback for tokenized equity symbols (e.g. GOOGLB, AAPLB, SOXLB) if absent from spot ticker list
    const unresolvedTokenized = balances
      .map((b) => resolveAssetUsdPrice(b.asset, priceMap))
      .filter((m) => m.unitPriceUsd === 0 && TOKENIZED_EQUITY_ASSET_RE.test(m.underlying))
      .map((m) => m.underlying);

    if (unresolvedTokenized.length > 0) {
      const uniqueTokenized = Array.from(new Set(unresolvedTokenized)).slice(0, 8);
      const fallbackEntries = await Promise.all(
        uniqueTokenized.map(async (sym) => {
          const parentTicker = sym.slice(0, -1);
          const px = await fetchYahooFallbackUsdPrice(parentTicker, fetchImpl);
          return [sym, px] as const;
        })
      );
      for (const [sym, px] of fallbackEntries) {
        if (px > 0) {
          priceMap.set(`${sym}USDT`, px);
        }
      }
    }

    let equityAcc = 0;
    let spotCashAcc = 0;
    let earnAcc = 0;

    const enriched: VenueBalanceItem[] = balances.map((b) => {
      const qty = b.free + b.locked;
      const meta = resolveAssetUsdPrice(b.asset, priceMap);
      const usdVal = Number((qty * meta.unitPriceUsd).toFixed(4));
      equityAcc += usdVal;
      if (meta.isEarn) {
        earnAcc += usdVal;
      } else if (meta.isStable) {
        spotCashAcc += b.free * meta.unitPriceUsd;
      }

      if (!meta.isStable && qty > 0 && (usdVal >= 0.01 || meta.unitPriceUsd === 0)) {
        positions.push({
          symbol: meta.isEarn ? `${meta.underlying}/USDT` : `${b.asset.toUpperCase()}/USDT`,
          quantity: qty,
          avgEntryPrice: meta.unitPriceUsd,
          marketValue: Number(usdVal.toFixed(2)),
        });
      }

      return {
        ...b,
        unitPriceUsd: meta.unitPriceUsd,
        usdValue: Number(usdVal.toFixed(2)),
        isEarn: meta.isEarn,
      };
    });

    enriched.sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));

    // Enrich top non-stablecoin holdings with real cost basis from signed Binance myTrades
    const uniqueAssetsToLookup: Array<{ underlying: string; unitPriceUsd: number; totalQty: number }> = [];
    const seenUnderlying = new Set<string>();
    for (const item of enriched) {
      const meta = resolveAssetUsdPrice(item.asset, priceMap);
      if (meta.isStable || seenUnderlying.has(meta.underlying)) continue;
      const totalQty = enriched
        .filter((row) => resolveAssetUsdPrice(row.asset, priceMap).underlying === meta.underlying)
        .reduce((sum, row) => sum + row.free + row.locked, 0);
      if (totalQty <= 0) continue;
      seenUnderlying.add(meta.underlying);
      uniqueAssetsToLookup.push({
        underlying: meta.underlying,
        unitPriceUsd: meta.unitPriceUsd,
        totalQty,
      });
      if (uniqueAssetsToLookup.length >= 10) break;
    }

    const costByUnderlying = new Map<
      string,
      {
        avgCostUsd: number | null;
        breakevenCostUsd: number | null;
        realizedPnlUsd: number;
        tradeCount: number;
        tradeCoveredQty: number;
        hasUntrackedQtyGap: boolean;
        costSource: 'EXCHANGE_TRADES' | 'UNAVAILABLE';
      }
    >();

    // Bounded concurrency (4 at a time) to avoid rate-limit bursts
    for (let i = 0; i < uniqueAssetsToLookup.length; i += 4) {
      const batch = uniqueAssetsToLookup.slice(i, i + 4);
      const results = await Promise.all(
        batch.map(async (entry) => {
          const hist = await fetchVenueSymbolTrades({
            venueId: 'binance',
            symbol: `${entry.underlying}/USDT` as SymbolId,
            limit: 300,
            currentQty: entry.totalQty,
            currentPrice: entry.unitPriceUsd,
            env,
            fetchImpl,
          });
          return [entry, hist] as const;
        })
      );
      for (const [entry, hist] of results) {
        const hasGap =
          entry.totalQty > 1e-6 &&
          Math.abs(entry.totalQty - hist.netPositionQty) / entry.totalQty > 0.03;
        costByUnderlying.set(entry.underlying, {
          avgCostUsd: hist.avgCostPrice,
          breakevenCostUsd: hist.breakevenCostPrice ?? null,
          realizedPnlUsd: hist.realizedPnlUsd,
          tradeCount: hist.fills.length,
          tradeCoveredQty: hist.netPositionQty,
          hasUntrackedQtyGap: hasGap,
          costSource: hist.avgCostPrice !== null ? 'EXCHANGE_TRADES' : 'UNAVAILABLE',
        });
      }
    }

    const enrichedWithCost: VenueBalanceItem[] = enriched.map((item) => {
      const meta = resolveAssetUsdPrice(item.asset, priceMap);
      if (meta.isStable) {
        return {
          ...item,
          avgCostUsd: 1,
          breakevenCostUsd: 1,
          unrealizedPnlUsd: 0,
          unrealizedPnlPct: 0,
          tradeCoveredQty: item.free + item.locked,
          hasUntrackedQtyGap: false,
          costSource: 'EXCHANGE_TRADES',
        };
      }
      const costInfo = costByUnderlying.get(meta.underlying);
      const qty = item.free + item.locked;
      const avgCost = costInfo?.avgCostUsd ?? null;
      const unitPx = item.unitPriceUsd ?? 0;
      const unrealizedPnlUsd =
        avgCost !== null && avgCost > 0 && unitPx > 0 && qty > 0
          ? Number(((unitPx - avgCost) * qty).toFixed(2))
          : null;
      const unrealizedPnlPct =
        avgCost !== null && avgCost > 0 && unitPx > 0
          ? Number((((unitPx - avgCost) / avgCost) * 100).toFixed(2))
          : null;
      return {
        ...item,
        avgCostUsd: avgCost,
        breakevenCostUsd: costInfo?.breakevenCostUsd ?? null,
        unrealizedPnlUsd,
        unrealizedPnlPct,
        realizedPnlUsd: costInfo?.realizedPnlUsd ?? null,
        tradeCount: costInfo?.tradeCount ?? 0,
        tradeCoveredQty: costInfo?.tradeCoveredQty ?? 0,
        hasUntrackedQtyGap: costInfo?.hasUntrackedQtyGap ?? false,
        costSource: costInfo?.costSource ?? 'UNAVAILABLE',
      };
    });

    positions = positions.map((pos) => {
      const base = pos.symbol.split('/')[0].toUpperCase();
      const costInfo = costByUnderlying.get(base);
      const avgCost = costInfo?.avgCostUsd ?? null;
      const markPx = pos.avgEntryPrice; // was initialized to spot unit price
      if (avgCost !== null && avgCost > 0) {
        const uPnl = markPx > 0 ? Number(((markPx - avgCost) * pos.quantity).toFixed(2)) : undefined;
        const uPct = markPx > 0 ? Number((((markPx - avgCost) / avgCost) * 100).toFixed(2)) : undefined;
        return {
          ...pos,
          avgEntryPrice: avgCost,
          unrealizedPnl: uPnl,
          unrealizedPnlPct: uPct,
          costSource: 'EXCHANGE_TRADES',
        };
      }
      return {
        ...pos,
        costSource: 'UNAVAILABLE',
      };
    });

    // Best-effort 3-tier Binance Futures & Portfolio Margin (统一账户 / PAPI) sync:
    // Tier 1: Portfolio Margin PAPI (/papi/v1/account + /papi/v1/balance + /papi/v1/um/positionRisk)
    // Tier 2: Classic USD-M Futures FAPI (/fapi/v2/account + /fapi/v2/positionRisk)
    // Tier 3: Mainnet SAPI all-wallet summary (/sapi/v1/asset/wallet/balance + /sapi/v1/portfolio/account)
    //         via the Spot host/proxy that is already authenticated.
    try {
      const futuresCfg = resolveBinanceFuturesConfig(env);
      const papiCfg = resolveBinancePapiConfig(env);
      const binanceApiKey = sanitizeSecret(env.BINANCE_API_KEY);
      const binanceApiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
      const keyFp = getBinanceKeyFingerprint(binanceApiKey);

      const parseUmPositionRows = (rawText: string) => {
        const parsedRows = JSON.parse(rawText) as unknown;
        const out: VenuePositionItem[] = [];
        if (!Array.isArray(parsedRows)) return out;
        for (const raw of parsedRows as Array<Record<string, string | number>>) {
          const rawSym = String(raw.symbol ?? '').toUpperCase();
          const amt = Number(raw.positionAmt ?? 0);
          if (!rawSym.endsWith('USDT') || !Number.isFinite(amt) || Math.abs(amt) <= 1e-8) {
            continue;
          }
          const base = rawSym.slice(0, -4);
          const absQty = Math.abs(amt);
          const entryPx = Number(raw.entryPrice ?? 0);
          const markPx = Number(raw.markPrice ?? entryPx);
          const uPnl = Number(raw.unRealizedProfit ?? 0);
          const lev = Math.max(1, Math.round(Number(raw.leverage ?? 1)));
          const liqPx = Number(raw.liquidationPrice ?? 0);
          const notional = absQty * (markPx > 0 ? markPx : entryPx);
          const margin = lev > 0 ? notional / lev : notional;
          const uPct = margin > 0 ? Number(((uPnl / margin) * 100).toFixed(2)) : undefined;
          out.push({
            symbol: `${base}/USDT:PERP`,
            quantity: absQty,
            avgEntryPrice: entryPx,
            markPrice: Number.isFinite(markPx) && markPx > 0 ? markPx : undefined,
            marketValue: Number(notional.toFixed(2)),
            unrealizedPnl: Number(uPnl.toFixed(2)),
            unrealizedPnlPct: uPct,
            side: amt > 0 ? 'LONG' : 'SHORT',
            marketType: 'FUTURES',
            leverage: lev,
            liquidationPrice: Number.isFinite(liqPx) && liqPx > 0 ? liqPx : undefined,
            costSource: 'EXCHANGE_TRADES',
          });
        }
        return out;
      };

      const parseBinanceOpenOrders = (
        rawText: string,
        marketType: MarketType,
        isConditionalBook = false
      ): VenueOpenOrderItem[] => {
        const parsed = JSON.parse(rawText) as unknown;
        const rows = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).orders)
            ? ((parsed as Record<string, unknown>).orders as unknown[])
            : [];
        const out: VenueOpenOrderItem[] = [];
        for (const row of rows as Array<Record<string, unknown>>) {
          const nativeSym = String(row.symbol ?? '').toUpperCase();
          if (!nativeSym) continue;
          const rawOrigQty = Number(row.origQty ?? row.quantity ?? 0);
          const execQty = Number(row.executedQty ?? 0);
          const closePos =
            row.closePosition === true || String(row.closePosition ?? '').toLowerCase() === 'true';
          const remainingQty = Math.max(0, rawOrigQty - (Number.isFinite(execQty) ? execQty : 0));
          const rawTriggerPx = Number(row.triggerPrice ?? row.stopPrice ?? 0);
          const rawActivatePx = Number(row.activatePrice ?? row.activationPrice ?? 0);
          const rawLimitPx = Number(row.price ?? 0);
          const price =
            (Number.isFinite(rawLimitPx) && rawLimitPx > 0 ? rawLimitPx : 0) ||
            (Number.isFinite(rawTriggerPx) && rawTriggerPx > 0 ? rawTriggerPx : 0) ||
            (Number.isFinite(rawActivatePx) && rawActivatePx > 0 ? rawActivatePx : 0);
          if ((!closePos && (!Number.isFinite(remainingQty) || remainingQty <= 0)) || !Number.isFinite(price) || price <= 0) {
            continue;
          }
          const canonicalSym: SymbolId = nativeSym.endsWith('USDT')
            ? marketType === 'FUTURES'
              ? `${nativeSym.slice(0, -4)}/USDT:PERP`
              : `${nativeSym.slice(0, -4)}/USDT`
            : nativeSym.endsWith('USDC')
              ? marketType === 'FUTURES'
                ? `${nativeSym.slice(0, -4)}/USDC:PERP`
                : `${nativeSym.slice(0, -4)}/USDC`
              : `${nativeSym}/USDT`;
          const side: OrderSide = String(row.side ?? '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
          const reduceOnly =
            closePos ||
            row.reduceOnly === true ||
            String(row.reduceOnly ?? '').toLowerCase() === 'true';
          const posSideRaw = String(row.positionSide ?? 'BOTH').toUpperCase();
          const posSide: 'BOTH' | 'LONG' | 'SHORT' =
            posSideRaw === 'LONG' ? 'LONG' : posSideRaw === 'SHORT' ? 'SHORT' : 'BOTH';
          let futuresAction: FuturesOrderAction | undefined;
          if (marketType === 'FUTURES') {
            if (posSide === 'SHORT') {
              futuresAction = side === 'SELL' ? 'OPEN_SHORT' : 'CLOSE_SHORT';
            } else if (posSide === 'LONG') {
              futuresAction = side === 'BUY' ? 'OPEN_LONG' : 'CLOSE_LONG';
            } else if (reduceOnly) {
              futuresAction = side === 'BUY' ? 'CLOSE_SHORT' : 'CLOSE_LONG';
            } else {
              futuresAction = side === 'BUY' ? 'OPEN_LONG' : 'OPEN_SHORT';
            }
          }
          const rawSubType = String(row.orderType ?? row.type ?? row.strategyType ?? 'LIMIT').toUpperCase();
          const rawAlgoType = typeof row.algoType === 'string' ? row.algoType.toUpperCase() : undefined;
          const rawAlgoStatus =
            typeof row.algoStatus === 'string'
              ? row.algoStatus.toUpperCase()
              : typeof row.strategyStatus === 'string'
                ? row.strategyStatus.toUpperCase()
                : undefined;
          const isCond =
            isConditionalBook ||
            rawAlgoType === 'CONDITIONAL' ||
            rawSubType.includes('STOP') ||
            rawSubType.includes('TAKE_PROFIT') ||
            rawSubType.includes('TRAILING');
          const orderType: OrderType = rawSubType === 'MARKET' ? 'MARKET' : 'LIMIT';
          const tsMs = Number(row.updateTime ?? row.createTime ?? row.bookTime ?? row.time ?? now * 1000);
          const algoIdStr =
            row.algoId !== undefined && row.algoId !== null && String(row.algoId) !== ''
              ? String(row.algoId)
              : undefined;
          const idStr = String(algoIdStr ?? row.orderId ?? row.strategyId ?? '');
          const clientAlgoIdStr =
            typeof row.clientAlgoId === 'string' && row.clientAlgoId.trim()
              ? row.clientAlgoId.trim()
              : undefined;
          const clientIdStr =
            clientAlgoIdStr ??
            (typeof row.clientOrderId === 'string'
              ? row.clientOrderId
              : typeof row.newClientStrategyId === 'string'
                ? row.newClientStrategyId
                : undefined);
          const workingTypeRaw = String(row.workingType ?? 'MARK_PRICE').toUpperCase();
          out.push({
            exchangeOrderId: idStr,
            clientOrderId: clientIdStr,
            algoId: algoIdStr,
            clientAlgoId: clientAlgoIdStr,
            algoType: rawAlgoType ?? (isCond ? 'CONDITIONAL' : undefined),
            algoStatus: rawAlgoStatus,
            symbol: canonicalSym,
            nativeSymbol: nativeSym,
            marketType,
            side,
            futuresAction,
            positionSide: posSide,
            type: orderType,
            orderSubType: rawSubType,
            stopPrice: Number.isFinite(rawTriggerPx) && rawTriggerPx > 0 ? rawTriggerPx : undefined,
            triggerPrice: Number.isFinite(rawTriggerPx) && rawTriggerPx > 0 ? rawTriggerPx : undefined,
            activatePrice: Number.isFinite(rawActivatePx) && rawActivatePx > 0 ? rawActivatePx : undefined,
            workingType: workingTypeRaw === 'CONTRACT_PRICE' ? 'CONTRACT_PRICE' : 'MARK_PRICE',
            closePosition: closePos || undefined,
            isConditional: isCond,
            price,
            quantity: Number(remainingQty.toFixed(6)),
            executedQty: Number.isFinite(execQty) && execQty > 0 ? Number(execQty.toFixed(6)) : 0,
            notionalUsdt: Number((remainingQty * price).toFixed(2)),
            reduceOnly,
            timestamp: Number.isFinite(tsMs) && tsMs > 1e11 ? Math.floor(tsMs / 1000) : now,
          });
        }
        return out;
      };

      // Fetch real Spot open orders in parallel (best-effort)
      const spotOpenOrdersPromise = sendSignedRequest(
        buildBinanceSignedRequest({
          method: 'GET',
          path: '/api/v3/openOrders',
          queryParams: {},
          apiKey: binanceApiKey,
          apiSecret: binanceApiSecret,
          useTestnet: binanceCfg.useTestnet,
          baseUrlOverride: binanceCfg.baseUrl,
          proxyToken: binanceCfg.proxyToken,
        }),
        fetchImpl
      ).catch(() => null);

      let syncedViaPapi = false;
      let syncedViaFapi = false;
      let papiDiagDetail = '';
      let conditionalOrdersSynced = false;
      let conditionalOrdersSyncError: string | undefined;

      // Tier 1: Probe Binance Portfolio Margin (统一账户 PAPI) on Mainnet
      if (binanceCfg.environment === 'MAINNET') {
        const tryPapiHost = async (baseUrl: string, proxyToken?: string) => {
          const [acctRes, balRes, posRes, openOrdRes, condOpenOrdRes] = await Promise.allSettled([
            sendSignedRequest(
              buildBinanceSignedRequest({
                method: 'GET',
                path: '/papi/v1/account',
                queryParams: {},
                apiKey: binanceApiKey,
                apiSecret: binanceApiSecret,
                useTestnet: false,
                baseUrlOverride: baseUrl,
                proxyToken,
              }),
              fetchImpl
            ),
            sendSignedRequest(
              buildBinanceSignedRequest({
                method: 'GET',
                path: '/papi/v1/balance',
                queryParams: {},
                apiKey: binanceApiKey,
                apiSecret: binanceApiSecret,
                useTestnet: false,
                baseUrlOverride: baseUrl,
                proxyToken,
              }),
              fetchImpl
            ),
            sendSignedRequest(
              buildBinanceSignedRequest({
                method: 'GET',
                path: '/papi/v1/um/positionRisk',
                queryParams: {},
                apiKey: binanceApiKey,
                apiSecret: binanceApiSecret,
                useTestnet: false,
                baseUrlOverride: baseUrl,
                proxyToken,
              }),
              fetchImpl
            ),
            sendSignedRequest(
              buildBinanceSignedRequest({
                method: 'GET',
                path: '/papi/v1/um/openOrders',
                queryParams: {},
                apiKey: binanceApiKey,
                apiSecret: binanceApiSecret,
                useTestnet: false,
                baseUrlOverride: baseUrl,
                proxyToken,
              }),
              fetchImpl
            ),
            sendSignedRequest(
              buildBinanceSignedRequest({
                method: 'GET',
                path: '/papi/v1/um/algo/openAlgoOrders',
                queryParams: {},
                apiKey: binanceApiKey,
                apiSecret: binanceApiSecret,
                useTestnet: false,
                baseUrlOverride: baseUrl,
                proxyToken,
              }),
              fetchImpl
            ),
          ]);
          return { acctRes, balRes, posRes, openOrdRes, condOpenOrdRes };
        };

        let papiProbe = await tryPapiHost(papiCfg.baseUrl, papiCfg.proxyToken);

        // If direct papi.binance.com was rejected (e.g. IP whitelist) and user has a Spot static proxy,
        // test whether the same reverse proxy forwards /papi/* paths.
        if (
          (papiProbe.acctRes.status !== 'fulfilled' || !papiProbe.acctRes.value.ok) &&
          !papiCfg.usingStaticProxy &&
          binanceCfg.usingStaticProxy &&
          binanceCfg.baseUrl !== papiCfg.baseUrl
        ) {
          const proxyPapiProbe = await tryPapiHost(binanceCfg.baseUrl, binanceCfg.proxyToken);
          if (proxyPapiProbe.acctRes.status === 'fulfilled' && proxyPapiProbe.acctRes.value.ok) {
            papiProbe = proxyPapiProbe;
          }
        }

        if (papiProbe.acctRes.status === 'fulfilled' && !papiProbe.acctRes.value.ok) {
          const val = papiProbe.acctRes.value;
          const rawMsg =
            typeof val.data.msg === 'string' ? val.data.msg : val.text.slice(0, 120);
          const rawCode =
            val.data.code !== undefined ? ` code=${String(val.data.code)}` : '';
          const isMisroutedToSpotHost =
            val.status === 403 &&
            val.data.code === undefined &&
            Boolean(val.serverHeader && val.serverHeader.toLowerCase().includes('awselb'));
          const isPapiProxyOwn403 =
            papiCfg.usingStaticProxy &&
            val.status === 403 &&
            val.data.code === undefined &&
            !isMisroutedToSpotHost &&
            val.text.trim().length < 200;

          let extraAuthDiag = '';
          if (val.data.code === -2015 || val.status === 401) {
            const redirectNote =
              val.redirected && val.finalHost
                ? ` · 检测到反代触发了 HTTP 重定向直连 ${val.finalHost}（绕过了反代出口 IP）`
                : papiCfg.usingStaticProxy && /request ip:/i.test(rawMsg)
                  ? ` · 检测到币安收到的来源 IP 与反代出口不一致（Caddy 默认透传了 X-Forwarded-For，请在 /papi/* 的 reverse_proxy 中添加 header_up -X-Forwarded-For 与 header_up -X-Real-IP）`
                  : '';
            let permSummary = '';
            try {
              const restrRes = await sendSignedRequest(
                buildBinanceSignedRequest({
                  method: 'GET',
                  path: '/sapi/v1/account/apiRestrictions',
                  queryParams: {},
                  apiKey: binanceApiKey,
                  apiSecret: binanceApiSecret,
                  useTestnet: false,
                  baseUrlOverride: binanceCfg.baseUrl,
                  proxyToken: binanceCfg.proxyToken,
                }),
                fetchImpl
              );
              if (restrRes.ok && restrRes.data) {
                const r = restrRes.data;
                const flags = [
                  `IP白名单=${r.ipRestrict ? '开' : '关'}`,
                  `现货杠杆=${r.enableSpotAndMarginTrading ? '开' : '关'}`,
                  `合约=${r.enableFutures ? '开' : '关'}`,
                  `统一账户=${r.enablePortfolioMarginTrading ? '开' : '关'}`,
                ];
                permSummary = ` · 币安 API 实测权限(${flags.join(' / ')})`;
              }
            } catch {
              // Ignore optional apiRestrictions probe failures
            }
            extraAuthDiag = `${redirectNote}${permSummary}`;
          }

          papiDiagDetail = isMisroutedToSpotHost
            ? `[PAPI 通道: ${papiCfg.hostLabel} · HTTP 403 (awselb/2.0) · 你的反代把 /papi/* 错转发到了现货域名 api.binance.com，请单独将 /papi/* 转发至 https://papi.binance.com]`
            : isPapiProxyOwn403
              ? `[PAPI 通道: ${papiCfg.hostLabel} · HTTP 403${val.serverHeader ? ` (由反代 ${val.serverHeader} 直接拦截，未转发到 papi.binance.com)` : ' (被反代层拦截)'} · 请在反代配置中放行 /papi/* 并转发至 https://papi.binance.com]`
              : `[PAPI 通道: ${papiCfg.hostLabel} · HTTP ${val.status}${rawCode}${rawMsg ? ` · ${rawMsg}` : ''}${extraAuthDiag}]`;
        } else if (papiProbe.acctRes.status === 'rejected') {
          const reasonMsg =
            papiProbe.acctRes.reason instanceof Error
              ? papiProbe.acctRes.reason.message
              : '网络超时或无法解析域名';
          papiDiagDetail = `[PAPI 通道: ${papiCfg.hostLabel} · 连接失败: ${reasonMsg}]`;
        }

        if (papiProbe.acctRes.status === 'fulfilled' && papiProbe.acctRes.value.ok) {
          const pData = papiProbe.acctRes.value.data as Record<string, unknown>;
          const accountEquity = Number(pData.accountEquity ?? 0);
          const actualEquity = Number(pData.actualEquity ?? 0);
          const totalAvail = Number(pData.totalAvailableBalance ?? 0);
          const virtualMaxWithdraw = Number(pData.virtualMaxWithdrawAmount ?? 0);
          const initialMargin = Number(pData.accountInitialMargin ?? 0);
          const uniMMR = Number(pData.uniMMR ?? 0);
          const pmStatus = typeof pData.accountStatus === 'string' ? pData.accountStatus : undefined;

          const parsedPapiBalances: VenueBalanceItem[] = [];
          let sumBalanceUsd = 0;
          let sumUnrealizedUsd = 0;

          if (papiProbe.balRes.status === 'fulfilled' && papiProbe.balRes.value.ok) {
            try {
              const rawBals = JSON.parse(papiProbe.balRes.value.text) as unknown;
              if (Array.isArray(rawBals)) {
                for (const row of rawBals as Array<Record<string, string | number>>) {
                  const code = String(row.asset ?? '').toUpperCase();
                  if (!code) continue;
                  const totalWallet = Number(row.totalWalletBalance ?? 0);
                  const umWallet = Number(row.umWalletBalance ?? 0);
                  const umUnreal = Number(row.umUnrealizedPNL ?? 0);
                  const cmWallet = Number(row.cmWalletBalance ?? 0);
                  const cmUnreal = Number(row.cmUnrealizedPNL ?? 0);
                  const crossFree = Number(row.crossMarginFree ?? 0);
                  const crossLocked = Number(row.crossMarginLocked ?? 0);
                  const effectiveTotal = Number.isFinite(totalWallet) && Math.abs(totalWallet) > 1e-8
                    ? totalWallet
                    : umWallet + cmWallet + crossFree + crossLocked;
                  const totalUnreal = (Number.isFinite(umUnreal) ? umUnreal : 0) + (Number.isFinite(cmUnreal) ? cmUnreal : 0);
                  if (Math.abs(effectiveTotal) <= 1e-8 && Math.abs(totalUnreal) <= 1e-8) continue;

                  const metaPx = resolveAssetUsdPrice(code, priceMap);
                  const unitPx =
                    metaPx.unitPriceUsd > 0
                      ? metaPx.unitPriceUsd
                      : STABLECOIN_ASSETS.has(code) || code === 'BFUSD' || code === 'BNFCR'
                        ? 1
                        : 0;
                  const usdVal = (effectiveTotal + totalUnreal) * (unitPx || 1);
                  sumBalanceUsd += Math.max(0, usdVal);
                  sumUnrealizedUsd += totalUnreal * (unitPx || 1);
                  const lockedEst = Math.max(0, Number(Math.max(0, crossLocked, effectiveTotal - Math.max(0, crossFree + umWallet)).toFixed(6)));
                  parsedPapiBalances.push({
                    asset: code,
                    free: Number(Math.max(0, effectiveTotal - lockedEst).toFixed(6)),
                    locked: lockedEst,
                    unitPriceUsd: unitPx,
                    usdValue: Number(usdVal.toFixed(2)),
                    unrealizedPnlUsd: Number((totalUnreal * (unitPx || 1)).toFixed(2)),
                    category: 'FUTURES',
                  });
                }
              }
            } catch {
              // Ignore non-JSON balance payload
            }
          }

          let papiUmPositions: VenuePositionItem[] = [];
          if (papiProbe.posRes.status === 'fulfilled' && papiProbe.posRes.value.ok) {
            try {
              papiUmPositions = parseUmPositionRows(papiProbe.posRes.value.text);
            } catch {
              // Ignore malformed positionRisk
            }
          }

          const effectiveEquity =
            Number.isFinite(accountEquity) && accountEquity > 0
              ? accountEquity
              : Number.isFinite(actualEquity) && actualEquity > 0
                ? actualEquity
                : sumBalanceUsd;

          if (effectiveEquity > 0 || parsedPapiBalances.length > 0 || papiUmPositions.length > 0) {
            syncedViaPapi = true;
            futuresAccountMode = 'PORTFOLIO_MARGIN';
            futuresSyncStatus = 'OK';
            detectedBinanceAccountModeCache.set(keyFp, 'PORTFOLIO_MARGIN');
            if (Number.isFinite(uniMMR) && uniMMR > 0) {
              portfolioMarginUniMMR = Number(uniMMR.toFixed(2));
            }
            if (pmStatus) {
              portfolioMarginStatus = pmStatus;
            }
            parsedPapiBalances.sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
            futuresBalances = parsedPapiBalances;

            const availCandidate =
              Number.isFinite(totalAvail) && totalAvail > 0
                ? totalAvail
                : Number.isFinite(virtualMaxWithdraw) && virtualMaxWithdraw > 0
                  ? virtualMaxWithdraw
                  : Math.max(0, effectiveEquity - (Number.isFinite(initialMargin) ? initialMargin : 0));

            futuresAvailableUsd = Number(Math.max(0, availCandidate).toFixed(2));
            futuresWalletBalanceUsd = Number(Math.max(0, effectiveEquity).toFixed(2));
            const posUnrealSum = papiUmPositions.reduce((s, p) => s + (p.unrealizedPnl ?? 0), 0);
            futuresUnrealizedPnlUsd = Number(
              (Math.abs(sumUnrealizedUsd) > 1e-6 ? sumUnrealizedUsd : posUnrealSum).toFixed(2)
            );
            equityAcc += effectiveEquity;
            for (const p of papiUmPositions) {
              positions.push(p);
            }
            if (papiProbe.openOrdRes.status === 'fulfilled' && papiProbe.openOrdRes.value.ok) {
              try {
                openOrders.push(...parseBinanceOpenOrders(papiProbe.openOrdRes.value.text, 'FUTURES', false));
                openOrdersSynced = true;
              } catch {
                // Ignore malformed openOrders payload
              }
            }
            if (papiProbe.condOpenOrdRes.status === 'fulfilled' && papiProbe.condOpenOrdRes.value.ok) {
              try {
                openOrders.push(...parseBinanceOpenOrders(papiProbe.condOpenOrdRes.value.text, 'FUTURES', true));
                openOrdersSynced = true;
                conditionalOrdersSynced = true;
              } catch {
                // Ignore malformed algo openOrders payload
              }
            } else if (papiProbe.condOpenOrdRes.status === 'fulfilled') {
              conditionalOrdersSyncError = extractExchangeError(
                papiProbe.condOpenOrdRes.value.data,
                papiProbe.condOpenOrdRes.value.status,
                '条件/Algo挂单同步失败'
              );
            }
          }
        }
      }

      // Tier 2: Classic USD-M Futures FAPI (/fapi/v2/account + /fapi/v2/positionRisk + /fapi/v1/openAlgoOrders)
      if (!syncedViaPapi) {
        const posReq = buildBinanceSignedRequest({
          method: 'GET',
          path: '/fapi/v2/positionRisk',
          queryParams: {},
          apiKey: binanceApiKey,
          apiSecret: binanceApiSecret,
          useTestnet: futuresCfg.useTestnet,
          baseUrlOverride: futuresCfg.baseUrl,
          proxyToken: futuresCfg.proxyToken,
        });
        const acctReq = buildBinanceSignedRequest({
          method: 'GET',
          path: '/fapi/v2/account',
          queryParams: {},
          apiKey: binanceApiKey,
          apiSecret: binanceApiSecret,
          useTestnet: futuresCfg.useTestnet,
          baseUrlOverride: futuresCfg.baseUrl,
          proxyToken: futuresCfg.proxyToken,
        });
        const openOrdReq = buildBinanceSignedRequest({
          method: 'GET',
          path: '/fapi/v1/openOrders',
          queryParams: {},
          apiKey: binanceApiKey,
          apiSecret: binanceApiSecret,
          useTestnet: futuresCfg.useTestnet,
          baseUrlOverride: futuresCfg.baseUrl,
          proxyToken: futuresCfg.proxyToken,
        });
        const algoOpenOrdReq = buildBinanceSignedRequest({
          method: 'GET',
          path: '/fapi/v1/openAlgoOrders',
          queryParams: {},
          apiKey: binanceApiKey,
          apiSecret: binanceApiSecret,
          useTestnet: futuresCfg.useTestnet,
          baseUrlOverride: futuresCfg.baseUrl,
          proxyToken: futuresCfg.proxyToken,
        });
        const [posSettled, acctSettled, fapiOpenOrdSettled, fapiAlgoOpenSettled] = await Promise.allSettled([
          sendSignedRequest(posReq, fetchImpl),
          sendSignedRequest(acctReq, fetchImpl),
          sendSignedRequest(openOrdReq, fetchImpl),
          sendSignedRequest(algoOpenOrdReq, fetchImpl),
        ]);

        if (acctSettled.status === 'fulfilled' && acctSettled.value.ok) {
          const fData = acctSettled.value.data as Record<string, unknown>;
          let avail = Number(fData.availableBalance ?? 0);
          let walletBal = Number(fData.totalWalletBalance ?? 0);
          const unrealized = Number(fData.totalUnrealizedProfit ?? 0);
          const marginBal = Number(fData.totalMarginBalance ?? 0);

          const parsedFuturesBalances: VenueBalanceItem[] = [];
          if (Array.isArray(fData.assets)) {
            let stableAvail = 0;
            let stableWallet = 0;
            for (const a of fData.assets as Array<Record<string, string | number>>) {
              const code = String(a.asset ?? '').toUpperCase();
              if (!code) continue;
              const av = Number(a.availableBalance ?? 0);
              const wb = Number(a.walletBalance ?? 0);
              const up = Number(a.unrealizedProfit ?? 0);
              const initMargin = Number(a.initialMargin ?? 0);
              if (code === 'USDT' || code === 'USDC' || code === 'FDUSD' || code === 'BFUSD') {
                if (Number.isFinite(av) && av > 0) stableAvail += av;
                if (Number.isFinite(wb) && wb > 0) stableWallet += wb;
              }
              if ((Number.isFinite(wb) && wb > 1e-8) || (Number.isFinite(av) && av > 1e-8)) {
                const metaPx = resolveAssetUsdPrice(code, priceMap);
                const unitPx = metaPx.unitPriceUsd > 0 ? metaPx.unitPriceUsd : STABLECOIN_ASSETS.has(code) ? 1 : 0;
                const locked = Math.max(0, Number((Math.max(0, wb - av, initMargin)).toFixed(6)));
                parsedFuturesBalances.push({
                  asset: code,
                  free: Number(Math.max(0, av).toFixed(6)),
                  locked,
                  unitPriceUsd: unitPx,
                  usdValue: Number(((wb + (Number.isFinite(up) ? up : 0)) * (unitPx || 1)).toFixed(2)),
                  unrealizedPnlUsd: Number.isFinite(up) ? Number(up.toFixed(2)) : 0,
                  category: 'FUTURES',
                });
              }
            }
            parsedFuturesBalances.sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
            if ((!Number.isFinite(avail) || avail <= 0) && stableAvail > 0) avail = stableAvail;
            if (walletBal <= 0 && stableWallet > 0) walletBal = stableWallet;
          }

          let fapiPositions: VenuePositionItem[] = [];
          if (posSettled.status === 'fulfilled' && posSettled.value.ok) {
            try {
              fapiPositions = parseUmPositionRows(posSettled.value.text);
            } catch {
              // Ignore malformed positionRisk
            }
          }

          const futuresEquityContribution =
            Number.isFinite(marginBal) && marginBal > 0
              ? marginBal
              : Math.max(0, (Number.isFinite(walletBal) ? walletBal : 0) + (Number.isFinite(unrealized) ? unrealized : 0));

          if (futuresEquityContribution > 0 || parsedFuturesBalances.length > 0 || fapiPositions.length > 0) {
            syncedViaFapi = true;
            futuresAccountMode = 'CLASSIC_FUTURES';
            futuresSyncStatus = 'OK';
            detectedBinanceAccountModeCache.set(keyFp, 'CLASSIC_FUTURES');
            futuresBalances = parsedFuturesBalances;
            if (Number.isFinite(avail)) {
              futuresAvailableUsd = Number(Math.max(0, avail).toFixed(2));
            }
            if (Number.isFinite(walletBal)) {
              futuresWalletBalanceUsd = Number(Math.max(0, walletBal).toFixed(2));
            }
            if (Number.isFinite(unrealized)) {
              futuresUnrealizedPnlUsd = Number(unrealized.toFixed(2));
            }
            if (futuresEquityContribution > 0) {
              equityAcc += futuresEquityContribution;
            }
            for (const p of fapiPositions) {
              positions.push(p);
            }
            if (fapiOpenOrdSettled.status === 'fulfilled' && fapiOpenOrdSettled.value.ok) {
              try {
                openOrders.push(...parseBinanceOpenOrders(fapiOpenOrdSettled.value.text, 'FUTURES', false));
                openOrdersSynced = true;
              } catch {
                // Ignore malformed fapi openOrders
              }
            }
            if (fapiAlgoOpenSettled.status === 'fulfilled' && fapiAlgoOpenSettled.value.ok) {
              try {
                openOrders.push(...parseBinanceOpenOrders(fapiAlgoOpenSettled.value.text, 'FUTURES', true));
                openOrdersSynced = true;
                conditionalOrdersSynced = true;
              } catch {
                // Ignore malformed fapi algo openOrders
              }
            } else if (fapiAlgoOpenSettled.status === 'fulfilled') {
              conditionalOrdersSyncError = extractExchangeError(
                fapiAlgoOpenSettled.value.data,
                fapiAlgoOpenSettled.value.status,
                'FAPI Algo条件单同步失败'
              );
            }
          } else {
            // Classic FAPI returned 200 OK with $0 — still allow Tier 3 SAPI check in case user upgraded to Portfolio Margin!
            futuresSyncStatus = 'OK';
            futuresAvailableUsd = 0;
            futuresWalletBalanceUsd = 0;
            futuresUnrealizedPnlUsd = 0;
            futuresBalances = [];
          }
        } else if (acctSettled.status === 'fulfilled') {
          const fCode = acctSettled.value.data.code !== undefined ? Number(acctSettled.value.data.code) : null;
          if (fCode === -2015 || acctSettled.value.status === 401 || acctSettled.value.status === 403) {
            futuresSyncStatus = 'NO_PERMISSION';
            futuresSyncNote =
              '尚未直连合约/统一账户接口：请在币安 API 管理中勾选「允许合约 / 统一账户」，若使用 IP 白名单请配置 BINANCE_PAPI_BASE_URL（统一账户 papi.binance.com）或 BINANCE_FUTURES_BASE_URL（普通合约 fapi.binance.com）。';
          } else {
            futuresSyncStatus = 'UNAVAILABLE';
            futuresSyncNote = `合约/统一账户接口暂未响应 (HTTP ${acctSettled.value.status})，现货余额已正常同步。`;
          }
        } else {
          futuresSyncStatus = 'UNAVAILABLE';
          futuresSyncNote = '合约/统一账户接口连接超时，现货余额已正常同步。';
        }
      }

      // Tier 3: Mainnet SAPI All-Wallet Balance & Portfolio Margin Account Summary on Spot Host/Proxy.
      // Works even when papi.binance.com & fapi.binance.com are blocked by Binance IP Whitelist,
      // because it rides on api.binance.com (BINANCE_API_BASE_URL) which already authenticated!
      if (!syncedViaPapi && !syncedViaFapi && binanceCfg.environment === 'MAINNET') {
        const [walletSettled, sapiPmSettled] = await Promise.allSettled([
          sendSignedRequest(
            buildBinanceSignedRequest({
              method: 'GET',
              path: '/sapi/v1/asset/wallet/balance',
              queryParams: { quoteAsset: 'USDT' },
              apiKey: binanceApiKey,
              apiSecret: binanceApiSecret,
              useTestnet: false,
              baseUrlOverride: binanceCfg.baseUrl,
              proxyToken: binanceCfg.proxyToken,
            }),
            fetchImpl
          ),
          sendSignedRequest(
            buildBinanceSignedRequest({
              method: 'GET',
              path: '/sapi/v1/portfolio/account',
              queryParams: {},
              apiKey: binanceApiKey,
              apiSecret: binanceApiSecret,
              useTestnet: false,
              baseUrlOverride: binanceCfg.baseUrl,
              proxyToken: binanceCfg.proxyToken,
            }),
            fetchImpl
          ),
        ]);

        let pmEquityFromSapi = 0;
        let pmAvailFromSapi = 0;
        let detectedPmViaSapi = false;
        const walletBreakdownRows: VenueBalanceItem[] = [];

        if (sapiPmSettled.status === 'fulfilled' && sapiPmSettled.value.ok) {
          const sp = sapiPmSettled.value.data as Record<string, unknown>;
          const eq = Number(sp.accountEquity ?? 0);
          const actualEq = Number(sp.actualEquity ?? 0);
          const initM = Number(sp.accountInitialMargin ?? 0);
          const mmr = Number(sp.uniMMR ?? 0);
          const st = typeof sp.accountStatus === 'string' ? sp.accountStatus : undefined;
          const bestEq = Number.isFinite(actualEq) && actualEq > 0 ? actualEq : Number.isFinite(eq) && eq > 0 ? eq : 0;
          if (bestEq > 0) {
            const effectiveCollateral = Number.isFinite(eq) && eq > 0 ? eq : bestEq;
            pmEquityFromSapi = bestEq;
            pmAvailFromSapi = Math.max(
              0,
              Math.min(bestEq, effectiveCollateral - (Number.isFinite(initM) ? initM : 0))
            );
            detectedPmViaSapi = true;
            if (Number.isFinite(mmr) && mmr > 0) portfolioMarginUniMMR = Number(mmr.toFixed(2));
            if (st) portfolioMarginStatus = st;
          }
        }

        if (walletSettled.status === 'fulfilled' && walletSettled.value.ok) {
          try {
            const rawWallets = JSON.parse(walletSettled.value.text) as unknown;
            if (Array.isArray(rawWallets)) {
              let pmWalletVal = 0;
              let umWalletVal = 0;
              let cmWalletVal = 0;
              let crossMarginVal = 0;

              for (const w of rawWallets as Array<{ activate?: boolean; balance?: string | number; walletName?: string }>) {
                const name = String(w.walletName ?? '').trim();
                const lower = name.toLowerCase();
                const balUsdt = Number(w.balance ?? 0);
                if (!Number.isFinite(balUsdt) || balUsdt <= 1e-6) continue;

                if (lower.includes('portfolio') || lower.includes('unified')) {
                  pmWalletVal += balUsdt;
                } else if (lower.includes('usd') && lower.includes('future')) {
                  umWalletVal += balUsdt;
                } else if (lower.includes('coin') && lower.includes('future')) {
                  cmWalletVal += balUsdt;
                } else if (lower.includes('cross margin')) {
                  crossMarginVal += balUsdt;
                }
              }

              // Portfolio Margin accounts either report a dedicated "Portfolio Margin" wallet
              // or report their unified collateral under "USDⓈ-M Futures" / "Cross Margin".
              if (pmWalletVal > 0) {
                detectedPmViaSapi = true;
                if (pmEquityFromSapi <= 0) {
                  pmEquityFromSapi = pmWalletVal;
                  pmAvailFromSapi = pmWalletVal;
                }
                walletBreakdownRows.push({
                  asset: 'USDT',
                  free: Number(pmAvailFromSapi.toFixed(2)),
                  locked: Number(Math.max(0, pmEquityFromSapi - pmAvailFromSapi).toFixed(2)),
                  unitPriceUsd: 1,
                  usdValue: Number(pmEquityFromSapi.toFixed(2)),
                  category: 'FUTURES',
                });
              } else if (umWalletVal > 0 || cmWalletVal > 0 || crossMarginVal > 0) {
                const combinedFut = umWalletVal + cmWalletVal + (detectedPmViaSapi || crossMarginVal > 0 ? crossMarginVal : 0);
                if (crossMarginVal > 0 && umWalletVal > 0) {
                  detectedPmViaSapi = true;
                }
                if (pmEquityFromSapi <= 0) {
                  pmEquityFromSapi = combinedFut;
                  pmAvailFromSapi = combinedFut;
                }
                if (umWalletVal > 0) {
                  walletBreakdownRows.push({
                    asset: 'UM_USDT',
                    free: Number(umWalletVal.toFixed(2)),
                    locked: 0,
                    unitPriceUsd: 1,
                    usdValue: Number(umWalletVal.toFixed(2)),
                    category: 'FUTURES',
                  });
                }
                if (crossMarginVal > 0) {
                  walletBreakdownRows.push({
                    asset: 'PM_MARGIN',
                    free: Number(crossMarginVal.toFixed(2)),
                    locked: 0,
                    unitPriceUsd: 1,
                    usdValue: Number(crossMarginVal.toFixed(2)),
                    category: 'FUTURES',
                  });
                }
                if (cmWalletVal > 0) {
                  walletBreakdownRows.push({
                    asset: 'CM_FUTURES',
                    free: Number(cmWalletVal.toFixed(2)),
                    locked: 0,
                    unitPriceUsd: 1,
                    usdValue: Number(cmWalletVal.toFixed(2)),
                    category: 'FUTURES',
                  });
                }
              }
            }
          } catch {
            // Ignore malformed wallet/balance JSON
          }
        }

        if (pmEquityFromSapi > 0) {
          futuresAccountMode = detectedPmViaSapi ? 'PORTFOLIO_MARGIN' : 'CLASSIC_FUTURES';
          detectedBinanceAccountModeCache.set(keyFp, futuresAccountMode);
          futuresSyncStatus = 'OK';
          futuresAvailableUsd = Number(Math.max(0, pmAvailFromSapi).toFixed(2));
          futuresWalletBalanceUsd = Number(Math.max(0, pmEquityFromSapi).toFixed(2));
          futuresUnrealizedPnlUsd = 0;
          futuresBalances =
            walletBreakdownRows.length > 0
              ? walletBreakdownRows
              : [
                  {
                    asset: 'USDT',
                    free: futuresAvailableUsd,
                    locked: Number(Math.max(0, pmEquityFromSapi - pmAvailFromSapi).toFixed(2)),
                    unitPriceUsd: 1,
                    usdValue: futuresWalletBalanceUsd,
                    category: 'FUTURES',
                  },
                ];
          equityAcc += pmEquityFromSapi;
          futuresSyncNote =
            futuresAccountMode === 'PORTFOLIO_MARGIN'
              ? papiCfg.usingStaticProxy
                ? `已通过币安主站 SAPI 同步统一账户权益 $${futuresWalletBalanceUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}；${papiDiagDetail ? `${papiDiagDetail}。` : ''}已读取到 BINANCE_PAPI_BASE_URL，请检查你的反代配置是否放行了 /papi/* 并转发至 https://papi.binance.com（同时透传 Host: papi.binance.com）。`
                : `已通过币安主站 SAPI 同步统一账户权益 $${futuresWalletBalanceUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}；${papiDiagDetail ? `${papiDiagDetail}。` : ''}如需实时读取统一账户合约逐笔持仓并直接发合约单，请在 Secrets 配置 BINANCE_PAPI_BASE_URL 指向 papi.binance.com 固定 IP 反代（并在 API 管理勾选统一账户权限）。`
              : `已通过币安主站 SAPI 同步合约钱包余额 $${futuresWalletBalanceUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}；如需直接发合约单与同步持仓明细，请配置 BINANCE_FUTURES_BASE_URL。`;
        }
      }
      const spotOpenOrdRes = await spotOpenOrdersPromise;
      if (spotOpenOrdRes && spotOpenOrdRes.ok) {
        try {
          openOrders.push(...parseBinanceOpenOrders(spotOpenOrdRes.text, 'SPOT'));
          openOrdersSynced = true;
        } catch {
          // Ignore malformed spot openOrders
        }
      }
    } catch {
      // Optional Futures / Portfolio Margin sync (never blocks Spot sync)
    }

    positions.sort((a, b) => (b.marketValue ?? 0) - (a.marketValue ?? 0));
    balances = enrichedWithCost;
    totalEquityUsd = Number(equityAcc.toFixed(2));
    availableCashUsd = Number(spotCashAcc.toFixed(2));
    earnUsd = Number(earnAcc.toFixed(2));
  }

  if (venueId === 'alpaca') {
    const cashRow = balances.find((b) => b.asset === 'USD_CASH');
    if (cashRow) {
      availableCashUsd = cashRow.free;
      totalEquityUsd = cashRow.free;
    }
    try {
      const posReq = buildAlpacaSignedRequest({
        method: 'GET',
        path: '/v2/positions',
        apiKey: env.ALPACA_API_KEY!.trim(),
        apiSecret: env.ALPACA_API_SECRET!.trim(),
        usePaper: env.ALPACA_USE_PAPER !== 'false',
      });
      const posRes = await sendSignedRequest(posReq, fetchImpl);
      if (posRes.ok && Array.isArray(posRes.data)) {
        positions = (posRes.data as Array<Record<string, string>>).map((p) => ({
          symbol: p.symbol,
          quantity: Number(p.qty),
          avgEntryPrice: Number(p.avg_entry_price),
          marketValue: Number(p.market_value),
          unrealizedPnl: Number(p.unrealized_pl),
        }));
        const posVal = positions.reduce((s, p) => s + (p.marketValue ?? 0), 0);
        totalEquityUsd = Number(((availableCashUsd ?? 0) + posVal).toFixed(2));
      }
    } catch {
      // Positions fetch optional if balance succeeded
    }
  }

  // Reconcile persisted order plans against authoritative exchange state & surface diffs
  let reconciliationDiffs: ReconciliationDiffItem[] = [];
  if (openOrdersSynced) {
    try {
      const existingPlans = listOrderPlans();
      const venuePlans = existingPlans.filter((p) => p.venueId === venueId && p.executionMode === 'LIVE');
      const otherPlans = existingPlans.filter((p) => !(p.venueId === venueId && p.executionMode === 'LIVE'));
      const reconciled = reconcilePlansAgainstExchange({
        plans: venuePlans,
        positions,
        openOrders,
        nowSec: now,
      });
      reconciliationDiffs = reconciled.diffs;
      if (venuePlans.length > 0 && fetchImpl === fetch) {
        saveAllOrderPlans([...reconciled.updatedPlans, ...otherPlans]);
        for (const ev of reconciled.stoppedOutEvents) {
          markOrderPlanStoppedOut({
            planId: ev.planId,
            stoppedOutAt: ev.stoppedOutAt,
            note: `实盘快照对账确认止损单 #${ev.matchedOrderId} 成交离场，同一思路须新信号并复核风险预算方可重开`,
          });
        }
      }
    } catch {
      // Non-blocking plan reconciliation
    }
  }

  const syncState: SyncHealthState =
    positions.length === 0 && openOrders.length === 0 ? 'EMPTY_CONFIRMED' : 'SYNCED';

  return {
    venueId,
    ok: true,
    environment: testRes.environment,
    timestamp: now,
    syncState,
    latencyMs: testRes.latencyMs,
    totalEquityUsd,
    availableCashUsd,
    futuresAvailableUsd,
    futuresWalletBalanceUsd,
    futuresUnrealizedPnlUsd,
    futuresBalances,
    futuresSyncStatus,
    futuresSyncNote,
    futuresAccountMode,
    portfolioMarginUniMMR,
    portfolioMarginStatus,
    earnUsd,
    balances,
    positions,
    openOrders,
    openOrdersSynced,
    conditionalOrdersSynced: venueId === 'binance' ? openOrdersSynced : undefined,
    reconciliationDiffs,
    message: testRes.message,
  };
}

// ============================================================================
// Server-Side Authoritative Plan Risk & Stop-Loss Re-Entry Guards
// ============================================================================

/**
 * Reconciles confirmed exchange fills against persisted OrderPlanRecord STOP_LOSS legs
 * strictly by real SL order ID (`algoId === exchangeOrderId` or `clientAlgoId === clientOrderId`)
 * plus matching closing side. NEVER attributes a stop-loss solely by symbol or price.
 * Calls `markOrderPlanStoppedOut` so subsequent re-entry on the same plan/idea is blocked
 * until a new confirmed signal and fresh risk-budget reverification are provided.
 */
export function reconcileConfirmedStopLossFills(params: {
  fills: Array<{
    exchangeOrderId?: string;
    clientOrderId?: string;
    tradeId?: string;
    symbol?: string;
    side?: OrderSide;
    price?: number;
    timestamp?: number;
  }>;
  planStorePath?: string;
}): { stoppedOutPlanIds: string[]; updatedPlans: OrderPlanRecord[] } {
  const fills = params.fills ?? [];
  if (fills.length === 0) {
    return { stoppedOutPlanIds: [], updatedPlans: [] };
  }

  const fillByOrderId = new Map<
    string,
    { exchangeOrderId?: string; clientOrderId?: string; tradeId?: string; side?: OrderSide; price?: number; timestamp?: number }
  >();
  for (const f of fills) {
    if (f.exchangeOrderId) fillByOrderId.set(f.exchangeOrderId, f);
    if (f.clientOrderId) fillByOrderId.set(f.clientOrderId, f);
  }
  if (fillByOrderId.size === 0) {
    return { stoppedOutPlanIds: [], updatedPlans: [] };
  }

  const plans = listOrderPlans(params.planStorePath);
  const stoppedOutPlanIds: string[] = [];
  const updatedPlans: OrderPlanRecord[] = [];

  for (const plan of plans) {
    if (plan.exitReason === 'STOP_LOSS' && typeof plan.stoppedOutAt === 'number' && plan.stoppedOutAt > 0) {
      continue;
    }
    const expectedCloseSide: OrderSide = plan.direction === 'SHORT' ? 'BUY' : 'SELL';
    let matchedSlFill:
      | { exchangeOrderId?: string; clientOrderId?: string; tradeId?: string; side?: OrderSide; price?: number; timestamp?: number }
      | undefined;
    let matchedSlOrderId = '';

    for (const pLeg of plan.protectiveLegs) {
      if (pLeg.kind !== 'STOP_LOSS') continue;
      const hit =
        (pLeg.algoId ? fillByOrderId.get(pLeg.algoId) : undefined) ??
        (pLeg.clientAlgoId ? fillByOrderId.get(pLeg.clientAlgoId) : undefined);
      if (!hit) continue;
      if (hit.side && hit.side !== expectedCloseSide) continue;
      matchedSlFill = hit;
      matchedSlOrderId = hit.exchangeOrderId ?? hit.clientOrderId ?? pLeg.algoId ?? pLeg.clientAlgoId;
      break;
    }

    if (!matchedSlFill) continue;
    const rawTs = matchedSlFill.timestamp ?? Math.floor(Date.now() / 1000);
    const stoppedOutAt = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
    const updated = markOrderPlanStoppedOut({
      planId: plan.planId,
      stoppedOutAt,
      note: `成交对账确认止损单 #${matchedSlOrderId}${matchedSlFill.tradeId ? ` (trade ${matchedSlFill.tradeId})` : ''} 成交离场，同一思路须新信号并复核风险预算方可重开`,
      planStorePath: params.planStorePath,
    });
    if (updated) {
      stoppedOutPlanIds.push(plan.planId);
      updatedPlans.push(updated);
    }
  }

  return { stoppedOutPlanIds, updatedPlans };
}

export function computeAuthoritativePlanTotalRiskUsd(params: {
  isOpeningOrder: boolean;
  effectivePlanId: string;
  clientOrderId: string;
  finalQty: number;
  entryPrice: number;
  stopLossPrice?: number;
  contractMultiplier: number;
  planTotalQuantity?: number;
  clientPlanTotalRiskUsd?: number;
  existingPlan: OrderPlanRecord | null;
  openOrders?: OrderRecord[];
}): number | undefined {
  if (!params.isOpeningOrder) return undefined;
  const effectiveSl =
    typeof params.stopLossPrice === 'number' &&
    Number.isFinite(params.stopLossPrice) &&
    params.stopLossPrice > 0
      ? params.stopLossPrice
      : params.existingPlan?.plannedStopLoss;
  if (
    typeof effectiveSl !== 'number' ||
    !Number.isFinite(effectiveSl) ||
    effectiveSl <= 0 ||
    !Number.isFinite(params.entryPrice) ||
    params.entryPrice <= 0 ||
    !Number.isFinite(params.finalQty) ||
    params.finalQty <= 0
  ) {
    return undefined;
  }

  const mult =
    Number.isFinite(params.contractMultiplier) && params.contractMultiplier > 0
      ? params.contractMultiplier
      : 1;
  const unitRiskUsd = Math.abs(params.entryPrice - effectiveSl) * mult;
  const currentLegRiskUsd = unitRiskUsd * params.finalQty;

  const declaredTotalQty = Math.max(
    params.finalQty,
    typeof params.planTotalQuantity === 'number' &&
      Number.isFinite(params.planTotalQuantity) &&
      params.planTotalQuantity > 0
      ? params.planTotalQuantity
      : 0,
    params.existingPlan?.totalTargetQuantity ?? 0
  );
  const declaredPlanRiskUsd = unitRiskUsd * declaredTotalQty;

  // Sum all active/filled sibling legs already persisted on the same planId (excluding same-clientOrderId retries)
  const seenClientIds = new Set<string>([params.clientOrderId]);
  const seenExchangeIds = new Set<string>();
  let siblingPersistedRiskUsd = 0;
  if (params.existingPlan) {
    for (const leg of params.existingPlan.entryLegs) {
      if (leg.clientOrderId === params.clientOrderId) continue;
      if (leg.status === 'CANCELED' || leg.status === 'REJECTED') continue;
      seenClientIds.add(leg.clientOrderId);
      if (leg.exchangeOrderId) seenExchangeIds.add(leg.exchangeOrderId);
      const legPx =
        Number.isFinite(leg.price) && leg.price > 0
          ? leg.price
          : params.existingPlan.plannedEntryPrice;
      const legQty = Math.max(leg.quantity || 0, leg.executedQty || 0);
      if (legQty > 0 && Number.isFinite(legPx) && legPx > 0) {
        siblingPersistedRiskUsd += Math.abs(legPx - effectiveSl) * legQty * mult;
      }
    }
  }

  // Also include any open sibling orders in riskContext.openOrders sharing the same planId
  let siblingOpenOrdersRiskUsd = 0;
  for (const o of params.openOrders ?? []) {
    if (o.status !== 'OPEN' || o.planId !== params.effectivePlanId) continue;
    const oIsReducing =
      o.marketType === 'FUTURES'
        ? Boolean(
            o.reduceOnly ||
              o.futuresAction === 'CLOSE_LONG' ||
              o.futuresAction === 'CLOSE_SHORT'
          )
        : o.side === 'SELL';
    if (oIsReducing) continue;
    if (o.clientOrderId && seenClientIds.has(o.clientOrderId)) continue;
    if (o.exchangeOrderId && seenExchangeIds.has(o.exchangeOrderId)) continue;
    if (o.clientOrderId) seenClientIds.add(o.clientOrderId);
    if (o.exchangeOrderId) seenExchangeIds.add(o.exchangeOrderId);
    const oSl =
      typeof o.stopLossPrice === 'number' &&
      Number.isFinite(o.stopLossPrice) &&
      o.stopLossPrice > 0
        ? o.stopLossPrice
        : effectiveSl;
    const oMult =
      typeof o.contractMultiplier === 'number' &&
      Number.isFinite(o.contractMultiplier) &&
      o.contractMultiplier > 0
        ? o.contractMultiplier
        : mult;
    if (o.quantity > 0 && Number.isFinite(o.price) && o.price > 0) {
      siblingOpenOrdersRiskUsd += Math.abs(o.price - oSl) * o.quantity * oMult;
    }
  }

  const accumulatedLegsRiskUsd =
    siblingPersistedRiskUsd + siblingOpenOrdersRiskUsd + currentLegRiskUsd;
  const existingPlanRiskUsd =
    typeof params.existingPlan?.plannedRiskUsd === 'number' &&
    Number.isFinite(params.existingPlan.plannedRiskUsd) &&
    params.existingPlan.plannedRiskUsd > 0
      ? params.existingPlan.plannedRiskUsd
      : 0;
  const clientRiskUsd =
    typeof params.clientPlanTotalRiskUsd === 'number' &&
    Number.isFinite(params.clientPlanTotalRiskUsd) &&
    params.clientPlanTotalRiskUsd > 0
      ? params.clientPlanTotalRiskUsd
      : 0;

  return Number(
    Math.max(
      currentLegRiskUsd,
      declaredPlanRiskUsd,
      accumulatedLegsRiskUsd,
      existingPlanRiskUsd,
      clientRiskUsd
    ).toFixed(4)
  );
}

export interface StopLossReentryGuardResult {
  allowed: boolean;
  code?: 'STOP_LOSS_REENTRY_BLOCKED';
  stoppedPlanId?: string;
  reason?: string;
}

export function checkStopLossReentryGuard(params: {
  isOpeningOrder: boolean;
  source: ExecuteLiveOrderParams['source'];
  venueId: ExchangeId;
  symbol: SymbolId;
  marketType: MarketType;
  direction: 'LONG' | 'SHORT' | null;
  effectivePlanId: string;
  ideaKey?: string;
  signalId?: string;
  signalTimestamp?: number;
  riskBudgetReverified?: boolean;
  existingPlans: OrderPlanRecord[];
}): StopLossReentryGuardResult {
  if (!params.isOpeningOrder || !params.direction || params.source === 'KILL_SWITCH') {
    return { allowed: true };
  }

  const stoppedPlans = params.existingPlans
    .filter(
      (p) =>
        p.exitReason === 'STOP_LOSS' ||
        (typeof p.stoppedOutAt === 'number' && Number.isFinite(p.stoppedOutAt) && p.stoppedOutAt > 0)
    )
    .sort((a, b) => (b.stoppedOutAt ?? b.updatedAt) - (a.stoppedOutAt ?? a.updatedAt));

  const matchedStopped = stoppedPlans.find((p) => {
    if (p.planId === params.effectivePlanId) return true;
    if (params.ideaKey && p.ideaKey && p.ideaKey === params.ideaKey) return true;
    return (
      p.venueId === params.venueId &&
      p.symbol === params.symbol &&
      p.marketType === params.marketType &&
      p.direction === params.direction
    );
  });

  if (!matchedStopped) return { allowed: true };

  const stoppedAtSec = matchedStopped.stoppedOutAt ?? matchedStopped.updatedAt;
  if (matchedStopped.planId === params.effectivePlanId) {
    return {
      allowed: false,
      code: 'STOP_LOSS_REENTRY_BLOCKED',
      stoppedPlanId: matchedStopped.planId,
      reason: `计划 ${matchedStopped.planId} 已止损离场，禁止复用同一计划直接重开；须生成新计划、确认止损后的全新信号并完成风险预算复核。`,
    };
  }

  const cleanSignalId = typeof params.signalId === 'string' ? params.signalId.trim() : '';
  const hasNewSignal =
    cleanSignalId.length > 0 &&
    cleanSignalId !== (matchedStopped.signalId ?? '').trim() &&
    typeof params.signalTimestamp === 'number' &&
    Number.isFinite(params.signalTimestamp) &&
    params.signalTimestamp > stoppedAtSec;
  const hasRiskReverified = params.riskBudgetReverified === true;

  if (hasNewSignal && hasRiskReverified) {
    return { allowed: true };
  }

  const missingParts: string[] = [];
  if (!hasNewSignal) missingParts.push('止损后的全新确认信号（新 signalId 且 signalTimestamp > 止损时刻）');
  if (!hasRiskReverified) missingParts.push('最新风险预算复核确认（riskBudgetReverified）');

  return {
    allowed: false,
    code: 'STOP_LOSS_REENTRY_BLOCKED',
    stoppedPlanId: matchedStopped.planId,
    reason: `止损后禁止直接重开同一思路（原计划 ${matchedStopped.planId} 已止损离场）：缺少${missingParts.join('及')}。保护/减仓/平仓不受此限制。`,
  };
}

// ============================================================================
// Server-Side Order Execution (Paper + Signed Live/Testnet)
// ============================================================================

export async function executeUnifiedOrder(
  params: ExecuteLiveOrderParams
): Promise<OrderExecuteResponse> {
  const effectiveIdempotencyKey =
    params.executionMode === 'LIVE'
      ? params.idempotencyKey?.trim() || params.clientOrderId?.trim() || undefined
      : undefined;

  return executeWithIdempotency(
    effectiveIdempotencyKey,
    () => executeUnifiedOrderCore(params),
    params.planStorePath
  );
}

async function executeUnifiedOrderCore(
  params: ExecuteLiveOrderParams
): Promise<OrderExecuteResponse> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const adapters = buildVenueCatalog(env);
  const effectiveMarketType: MarketType =
    params.marketType ?? (isPerpetualSymbol(params.symbol) ? 'FUTURES' : 'SPOT');
  const effectiveFuturesAction: FuturesOrderAction | undefined =
    effectiveMarketType === 'FUTURES'
      ? params.futuresAction ?? (params.side === 'BUY' ? 'OPEN_LONG' : 'OPEN_SHORT')
      : undefined;
  const effectiveSide: OrderSide =
    effectiveMarketType === 'FUTURES' && effectiveFuturesAction
      ? effectiveFuturesAction === 'OPEN_LONG' || effectiveFuturesAction === 'CLOSE_SHORT'
        ? 'BUY'
        : 'SELL'
      : params.side;
  const effectiveReduceOnly =
    effectiveMarketType === 'FUTURES'
      ? Boolean(
          params.reduceOnly ||
            effectiveFuturesAction === 'CLOSE_LONG' ||
            effectiveFuturesAction === 'CLOSE_SHORT'
        )
      : false;
  const effectiveLeverage =
    effectiveMarketType === 'FUTURES'
      ? Math.max(1, Math.min(20, Math.round(params.leverage ?? 3)))
      : 1;
  const effectiveMarginMode: FuturesMarginMode = params.marginMode === 'ISOLATED' ? 'ISOLATED' : 'CROSS';

  const normalized = normalizeVenueOrder({
    symbol: params.symbol,
    venueId: params.venueId,
    side: effectiveSide,
    type: params.type,
    quantity: params.quantity,
    price: params.price,
    marketType: effectiveMarketType,
    futuresAction: effectiveFuturesAction,
    leverage: effectiveLeverage,
    reduceOnly: effectiveReduceOnly,
    marginMode: effectiveMarginMode,
    adapters,
  });

  const safeClientOrderId =
    typeof params.clientOrderId === 'string' && /^[A-Za-z0-9_-]{4,32}$/.test(params.clientOrderId.trim())
      ? params.clientOrderId.trim()
      : generateClientOrderId('qd');
  const clientOrderId = safeClientOrderId;
  const effectivePlanId =
    typeof params.planId === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(params.planId.trim())
      ? params.planId.trim()
      : generateOrderPlanId(params.symbol);
  const finalQty = params.quantity > 0 ? normalized.normalizedQty : 0;
  const meta = getSymbolMeta(params.symbol);

  const actionLabel =
    effectiveMarketType === 'FUTURES'
      ? effectiveFuturesAction === 'OPEN_LONG'
        ? '开多'
        : effectiveFuturesAction === 'OPEN_SHORT'
          ? '开空'
          : effectiveFuturesAction === 'CLOSE_LONG'
            ? '平多'
            : '平空'
      : effectiveSide === 'BUY'
        ? '买入'
        : '卖出';

  // 0. Validate optional Take-Profit / Stop-Loss price direction on opening orders
  const openingDir = resolveOpeningDirection({
    side: effectiveSide,
    marketType: effectiveMarketType,
    futuresAction: effectiveFuturesAction,
  });
  const safeTp =
    openingDir &&
    params.takeProfitPrice !== undefined &&
    Number.isFinite(params.takeProfitPrice) &&
    params.takeProfitPrice > 0
      ? params.takeProfitPrice
      : undefined;
  const safeSl =
    openingDir &&
    params.stopLossPrice !== undefined &&
    Number.isFinite(params.stopLossPrice) &&
    params.stopLossPrice > 0
      ? params.stopLossPrice
      : undefined;

  if (openingDir && (safeTp !== undefined || safeSl !== undefined)) {
    const tpSlCheck = validateTpSlLevels({
      positionSide: openingDir,
      entryPrice: params.price,
      takeProfitPrice: safeTp,
      stopLossPrice: safeSl,
      quantity: finalQty,
      contractMultiplier: meta.contractMultiplier,
    });
    if (!tpSlCheck.valid) {
      return {
        approved: false,
        executed: false,
        executionChannel: params.executionMode === 'LIVE' ? 'TESTNET_API' : 'PAPER_SIM',
        clientOrderId,
        nativeSymbol: normalized.nativeSymbol,
        normalizedQty: finalQty,
        filledPrice: params.price,
        fee: 0,
        status: 'REJECTED',
        rejectCode: 'INVALID_TP_SL',
        marketType: effectiveMarketType,
        futuresAction: effectiveFuturesAction,
        leverage: effectiveLeverage,
        message: `止盈止损参数校验未通过：${tpSlCheck.error}`,
      };
    }
  }

  const isOpeningOrder = Boolean(openingDir) && !effectiveReduceOnly;
  const shouldConsultPlanStore =
    params.executionMode === 'LIVE' ||
    params.planStorePath !== undefined ||
    (typeof params.planId === 'string' && params.planId.trim().length > 0) ||
    Boolean(params.ideaKey) ||
    Boolean(params.signalId);
  const existingPlanForRisk = shouldConsultPlanStore
    ? getOrderPlanById(effectivePlanId, params.planStorePath)
    : null;
  const existingPlansForGuard =
    isOpeningOrder && shouldConsultPlanStore
      ? listOrderPlans(params.planStorePath)
      : [];

  // 0b. Backend stop-loss re-entry guard (opening orders only; protective/reduce/close orders unaffected)
  const reentryGuard = checkStopLossReentryGuard({
    isOpeningOrder,
    source: params.source,
    venueId: params.venueId,
    symbol: params.symbol,
    marketType: effectiveMarketType,
    direction: openingDir,
    effectivePlanId,
    ideaKey: params.ideaKey,
    signalId: params.signalId,
    signalTimestamp: params.signalTimestamp,
    riskBudgetReverified: params.riskBudgetReverified,
    existingPlans: existingPlansForGuard,
  });
  if (!reentryGuard.allowed) {
    return {
      approved: false,
      executed: false,
      executionChannel: params.executionMode === 'LIVE' ? 'TESTNET_API' : 'PAPER_SIM',
      clientOrderId,
      planId: effectivePlanId,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: 0,
      status: 'REJECTED',
      rejectCode: reentryGuard.code ?? 'STOP_LOSS_REENTRY_BLOCKED',
      marketType: effectiveMarketType,
      futuresAction: effectiveFuturesAction,
      leverage: effectiveLeverage,
      message: reentryGuard.reason ?? '止损后禁止直接重开同一思路，须新信号并复核风险预算。',
    };
  }

  // 1. Independently recompute authoritative full-plan risk on the server (missing/spoofed/retried values cannot bypass)
  const authoritativePlanTotalRiskUsd = computeAuthoritativePlanTotalRiskUsd({
    isOpeningOrder,
    effectivePlanId,
    clientOrderId,
    finalQty,
    entryPrice: params.price,
    stopLossPrice: safeSl,
    contractMultiplier: meta.contractMultiplier,
    planTotalQuantity: params.planTotalQuantity,
    clientPlanTotalRiskUsd: params.planTotalRiskUsd,
    existingPlan: existingPlanForRisk,
    openOrders: params.riskContext.openOrders,
  });
  const effectiveSlForRisk = safeSl ?? existingPlanForRisk?.plannedStopLoss;

  // Always enforce server-side pre-trade risk validation with authoritative planTotalRiskUsd
  const riskCheck = validateOrderRisk({
    order: {
      symbol: params.symbol,
      exchange: params.venueId,
      side: effectiveSide,
      type: params.type,
      quantity: finalQty,
      price: params.price,
      marketType: effectiveMarketType,
      futuresAction: effectiveFuturesAction,
      leverage: effectiveLeverage,
      reduceOnly: effectiveReduceOnly,
      marginMode: effectiveMarginMode,
      takeProfitPrice: safeTp,
      stopLossPrice: effectiveSlForRisk,
      planId: effectivePlanId,
      splitIndex: params.splitIndex,
      splitTotal: params.splitTotal,
      planTotalQuantity: params.planTotalQuantity,
      planTotalRiskUsd: authoritativePlanTotalRiskUsd,
      contractMultiplier: meta.contractMultiplier,
      executionMode: params.executionMode,
      source: params.source,
    },
    accountEquityUsdt: params.riskContext.accountEquityUsdt,
    positions: params.riskContext.positions,
    openOrders: params.riskContext.openOrders,
    dailyPnlPct: params.riskContext.dailyPnlPct,
    riskConfig: params.riskContext.riskConfig,
    circuitBreakerTripped: params.riskContext.circuitBreakerTripped,
  });

  if (!riskCheck.approved) {
    return {
      approved: false,
      executed: false,
      executionChannel: params.executionMode === 'LIVE' ? 'TESTNET_API' : 'PAPER_SIM',
      clientOrderId,
      planId: effectivePlanId,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: 0,
      status: 'REJECTED',
      rejectCode: riskCheck.code,
      marketType: effectiveMarketType,
      futuresAction: effectiveFuturesAction,
      leverage: effectiveLeverage,
      message: riskCheck.reason,
    };
  }

  const tpSlSuffix =
    safeTp !== undefined || safeSl !== undefined
      ? ` · ${safeTp !== undefined ? `止盈 ${safeTp.toFixed(meta.precision)}` : ''}${safeTp !== undefined && safeSl !== undefined ? ' / ' : ''}${safeSl !== undefined ? `止损 ${safeSl.toFixed(meta.precision)}` : ''}`
      : '';

  // 2. Guard: LIVE mode must NEVER silently fall back to Paper simulation
  if (params.executionMode === 'LIVE' && params.venueId === 'paper') {
    return {
      approved: false,
      executed: false,
      executionChannel: 'LIVE_API',
      clientOrderId,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: 0,
      status: 'REJECTED',
      rejectCode: 'PAPER_VENUE_IN_LIVE_MODE',
      marketType: effectiveMarketType,
      futuresAction: effectiveFuturesAction,
      leverage: effectiveLeverage,
      message:
        '当前为「真实 API 下单」模式，但执行通道仍选择了「模拟撮合引擎 (Paper)」，系统已拦截且不会静默降级为模拟单。请切换至已配置的实盘通道（如 Binance 币安）后再提交。',
    };
  }

  // 2b. Paper mode -> resting LIMIT order or immediate fill
  if (params.executionMode === 'PAPER' || params.venueId === 'paper') {
    const isPendingLimit =
      params.type === 'LIMIT' &&
      !shouldPaperLimitOrderFill({
        side: effectiveSide,
        limitPrice: params.price,
        marketPrice: params.referenceMarketPrice,
      });
    const channelPrefix =
      effectiveMarketType === 'FUTURES'
        ? isPendingLimit
          ? `[模拟合约 ${effectiveLeverage}x 挂单]`
          : `[模拟合约 ${effectiveLeverage}x]`
        : isPendingLimit
          ? '[模拟限价挂单]'
          : '[模拟撮合]';
    let persistedPaperPlan: OrderPlanRecord | undefined;
    if (isOpeningOrder && shouldConsultPlanStore) {
      const nowSec = Math.floor(Date.now() / 1000);
      const paperLeg: OrderPlanEntryLeg = {
        legIndex: Math.max(0, (params.splitIndex ?? 1) - 1),
        clientOrderId,
        splitIndex: params.splitIndex,
        splitTotal: params.splitTotal,
        quantity: finalQty,
        executedQty: isPendingLimit ? 0 : finalQty,
        price: params.price,
        status: isPendingLimit ? 'OPEN' : 'FILLED',
        updatedAt: nowSec,
      };
      const combinedPaperLegs = existingPlanForRisk
        ? [...existingPlanForRisk.entryLegs.filter((l) => l.clientOrderId !== clientOrderId), paperLeg]
        : [paperLeg];
      const computedPaperLifecycle = computeOrderPlanLifecycle({
        entryLegs: combinedPaperLegs,
        protectiveLegs: existingPlanForRisk?.protectiveLegs ?? [],
        plannedStopLoss: effectiveSlForRisk,
        plannedTakeProfit: safeTp ?? existingPlanForRisk?.plannedTakeProfit,
      });
      persistedPaperPlan = upsertOrderPlan(
        {
          planId: effectivePlanId,
          symbol: params.symbol,
          nativeSymbol: normalized.nativeSymbol,
          venueId: params.venueId,
          executionMode: params.executionMode,
          marketType: effectiveMarketType,
          direction: openingDir ?? (effectiveSide === 'BUY' ? 'LONG' : 'SHORT'),
          leverage: effectiveLeverage,
          totalTargetQuantity: Math.max(
            params.planTotalQuantity ?? 0,
            existingPlanForRisk?.totalTargetQuantity ?? 0,
            combinedPaperLegs.reduce((s, l) => s + l.quantity, 0)
          ),
          filledQuantity: computedPaperLifecycle.filledQuantity,
          protectedSlQuantity: computedPaperLifecycle.protectedSlQuantity,
          protectedTpQuantity: computedPaperLifecycle.protectedTpQuantity,
          protectionCoveragePct: computedPaperLifecycle.protectionCoveragePct,
          plannedEntryPrice: existingPlanForRisk?.plannedEntryPrice ?? params.price,
          plannedStopLoss: effectiveSlForRisk,
          plannedTakeProfit: safeTp ?? existingPlanForRisk?.plannedTakeProfit,
          plannedRiskUsd: authoritativePlanTotalRiskUsd ?? existingPlanForRisk?.plannedRiskUsd,
          splitReason: params.splitReason ?? existingPlanForRisk?.splitReason,
          signalId: params.signalId ?? existingPlanForRisk?.signalId,
          signalTimestamp: params.signalTimestamp ?? existingPlanForRisk?.signalTimestamp,
          ideaKey: params.ideaKey ?? existingPlanForRisk?.ideaKey,
          lifecycleState: computedPaperLifecycle.lifecycleState,
          entryLegs: combinedPaperLegs,
          protectiveLegs: existingPlanForRisk?.protectiveLegs ?? [],
          createdAt: existingPlanForRisk?.createdAt ?? nowSec,
          updatedAt: nowSec,
        },
        params.planStorePath
      );
    }

    return {
      approved: true,
      executed: true,
      executionChannel: 'PAPER_SIM',
      clientOrderId,
      planId: persistedPaperPlan?.planId ?? (params.planId ? effectivePlanId : undefined),
      orderPlan: persistedPaperPlan,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: isPendingLimit ? 0 : normalized.totalEstimatedCost,
      status: isPendingLimit ? 'OPEN' : 'FILLED',
      marketType: effectiveMarketType,
      futuresAction: effectiveFuturesAction,
      leverage: effectiveLeverage,
      takeProfitPrice: safeTp,
      stopLossPrice: safeSl,
      message: `${channelPrefix} ${actionLabel} ${finalQty} ${params.symbol} (${normalized.nativeSymbol}) @ ${params.price.toFixed(meta.precision)}${tpSlSuffix}`,
    };
  }

  // 3. Live / Testnet API execution safety gates
  const execStatus = evaluateExecutionStatus(env);
  const venueInfo = execStatus.venues[params.venueId];
  const targetChannel = venueInfo.environment === 'MAINNET' ? 'LIVE_API' : 'TESTNET_API';

  if (!execStatus.liveTradingArmed) {
    return {
      approved: false,
      executed: false,
      executionChannel: targetChannel,
      clientOrderId,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: 0,
      status: 'REJECTED',
      rejectCode: 'LIVE_TRADING_DISARMED',
      missingEnvVars: ['LIVE_TRADING_ENABLED'],
      marketType: effectiveMarketType,
      futuresAction: effectiveFuturesAction,
      leverage: effectiveLeverage,
      message:
        '服务端真实下单总开关未启用：请在 AI Studio Secrets 中设置 LIVE_TRADING_ENABLED=true（建议同时保留测试网开关为 true 先行验证）。',
    };
  }

  if (!venueInfo.configured) {
    return {
      approved: false,
      executed: false,
      executionChannel: targetChannel,
      clientOrderId,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: 0,
      status: 'REJECTED',
      rejectCode: 'MISSING_VENUE_CREDENTIALS',
      missingEnvVars: venueInfo.missingEnvVars,
      marketType: effectiveMarketType,
      futuresAction: effectiveFuturesAction,
      leverage: effectiveLeverage,
      message: `通道 ${normalized.venueName} 尚未配置 API 凭据：请先在 Secrets 中配置 ${venueInfo.missingEnvVars.join('、')}。`,
    };
  }

  const orderNotional = finalQty * params.price * meta.contractMultiplier;
  if (orderNotional > execStatus.serverMaxLiveNotionalUsd) {
    return {
      approved: false,
      executed: false,
      executionChannel: targetChannel,
      clientOrderId,
      planId: effectivePlanId,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: 0,
      status: 'REJECTED',
      rejectCode: 'SERVER_MAX_NOTIONAL_EXCEEDED',
      marketType: effectiveMarketType,
      futuresAction: effectiveFuturesAction,
      leverage: effectiveLeverage,
      message: `实盘服务端硬风控拦截：单笔名义金额 ${orderNotional.toFixed(2)} 超出服务端上限 ${execStatus.serverMaxLiveNotionalUsd} USD。`,
    };
  }

  // 3b. Protection Module Circuit Breaker:
  // If Binance protective Algo endpoint recently suffered a systemic outage (e.g., HTTP 404 / -4120),
  // default-block new leveraged opening orders that rely on auto-protection, while ALWAYS allowing reduceOnly/close!
  const protectionHealth = getProtectionModuleHealth();
  if (
    !protectionHealth.healthy &&
    effectiveMarketType === 'FUTURES' &&
    Boolean(openingDir) &&
    !effectiveReduceOnly &&
    (safeSl !== undefined || safeTp !== undefined) &&
    !params.allowUnprotectedOpen
  ) {
    return {
      approved: false,
      executed: false,
      executionChannel: targetChannel,
      clientOrderId,
      planId: effectivePlanId,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: 0,
      status: 'REJECTED',
      rejectCode: 'PROTECTION_MODULE_DEGRADED',
      marketType: effectiveMarketType,
      futuresAction: effectiveFuturesAction,
      leverage: effectiveLeverage,
      protectionFailed: true,
      protectionVerified: false,
      message: `保护单熔断拦截：${protectionHealth.reason ?? '条件保护单模块当前不可用'}。系统已禁止新增依赖自动止损/止盈的杠杆开仓，仍允许正常减仓与平仓。`,
    };
  }

  // 4. Dispatch real signed order to exchange / broker
  try {
    if (params.venueId === 'binance') {
      const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
      const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);

      if (effectiveMarketType === 'SPOT' && isBinanceTradFiUsSymbol(params.symbol)) {
        const tradFiSym = mapToBinanceFuturesSymbol(params.symbol);
        return {
          approved: false,
          executed: false,
          executionChannel: targetChannel,
          clientOrderId,
          nativeSymbol: tradFiSym,
          normalizedQty: finalQty,
          filledPrice: params.price,
          fee: 0,
          status: 'REJECTED',
          rejectCode: 'BINANCE_US_EQUITY_REQUIRES_FUTURES',
          marketType: 'SPOT',
          message: `Binance 美股标的 ${params.symbol} 需通过 U本位美股永续合约 (${tradFiSym}) 下单，不支持现货直连。请将交易类型切换为「永续合约 · 做多/做空」后重试。`,
        };
      }

      if (effectiveMarketType === 'FUTURES') {
        const futuresCfg = resolveBinanceFuturesConfig(env);
        const papiCfg = resolveBinancePapiConfig(env);
        const preferredMode = getPreferredBinanceAccountMode(env, apiKey);
        const preferPapi =
          preferredMode === 'PORTFOLIO_MARGIN' && futuresCfg.environment === 'MAINNET';

        let resolvedFuturesSymbol = normalized.nativeSymbol;
        let symFilters = await fetchBinanceSymbolFilters({
          marketType: 'FUTURES',
          nativeSymbol: resolvedFuturesSymbol,
          baseUrl: futuresCfg.baseUrl,
          proxyToken: futuresCfg.proxyToken,
          useTestnet: futuresCfg.useTestnet,
          fetchImpl,
        });
        // Future-proof fallback: if a Binance tokenized stock (*B/USDT, e.g. SPCXB -> SPCXBUSDT)
        // is not listed under *BUSDT on USDT-M Futures, automatically probe the underlying *USDT contract.
        if (!symFilters && resolvedFuturesSymbol.endsWith('BUSDT') && resolvedFuturesSymbol.length >= 7) {
          const strippedSymbol = `${resolvedFuturesSymbol.slice(0, -5)}USDT`;
          let strippedFilters = await fetchBinanceSymbolFilters({
            marketType: 'FUTURES',
            nativeSymbol: strippedSymbol,
            baseUrl: futuresCfg.baseUrl,
            proxyToken: futuresCfg.proxyToken,
            useTestnet: futuresCfg.useTestnet,
            fetchImpl,
          });
          if (!strippedFilters) {
            strippedFilters = await fetchBinanceSymbolFilters({
              marketType: 'FUTURES',
              nativeSymbol: strippedSymbol,
              baseUrl: futuresCfg.baseUrl,
              proxyToken: futuresCfg.proxyToken,
              useTestnet: futuresCfg.useTestnet,
              fetchImpl,
              forceRefresh: true,
            });
          }
          if (strippedFilters) {
            resolvedFuturesSymbol = strippedSymbol;
            symFilters = strippedFilters;
          }
        }
        const formatFuturesPrice = (px: number, filters: BinanceSymbolFilterSpec | null) =>
          quantizeToExchangeStep(px, filters?.tickSize, meta.precision, 'ROUND');
        const formatFuturesQty = (qtyVal: number, filters: BinanceSymbolFilterSpec | null) =>
          filters?.stepSize
            ? quantizeToExchangeStep(qtyVal, filters.stepSize, meta.qtyPrecision, 'FLOOR')
            : String(qtyVal);

        const submitBinanceFuturesOnChannel = async (
          usePapi: boolean,
          activeFilters: BinanceSymbolFilterSpec | null
        ) => {
          const cfg = usePapi ? papiCfg : futuresCfg;
          const levPath = usePapi ? '/papi/v1/um/leverage' : '/fapi/v1/leverage';
          const orderPath = usePapi ? '/papi/v1/um/order' : '/fapi/v1/order';

          const alignedQtyStr = formatFuturesQty(finalQty, activeFilters);
          const alignedQtyNum = Number(alignedQtyStr);
          if (!Number.isFinite(alignedQtyNum) || alignedQtyNum <= 0) {
            return {
              res: {
                ok: false,
                status: 400,
                data: { code: -1013, msg: `Aligned quantity ${alignedQtyStr} is zero after stepSize floor.` },
                text: '',
              },
              cfg,
              usedPapi: usePapi,
              filterRejected: true,
              reconciledFromTimeout: false,
            };
          }
          if (activeFilters?.minQty && alignedQtyNum < Number(activeFilters.minQty)) {
            return {
              res: {
                ok: false,
                status: 400,
                data: {
                  code: -1013,
                  msg: `数量 ${alignedQtyStr} 低于交易所最小下单数量 minQty (${activeFilters.minQty})`,
                },
                text: '',
              },
              cfg,
              usedPapi: usePapi,
              filterRejected: true,
              reconciledFromTimeout: false,
            };
          }
          if (
            !effectiveReduceOnly &&
            activeFilters?.minNotional &&
            alignedQtyNum * params.price < Number(activeFilters.minNotional)
          ) {
            return {
              res: {
                ok: false,
                status: 400,
                data: {
                  code: -4164,
                  msg: `名义价值 ${(alignedQtyNum * params.price).toFixed(2)} USDT 低于交易所最小下单额 minNotional (${activeFilters.minNotional} USDT)`,
                },
                text: '',
              },
              cfg,
              usedPapi: usePapi,
              filterRejected: true,
              reconciledFromTimeout: false,
            };
          }

          // Best-effort leverage alignment
          try {
            const levReq = buildBinanceSignedRequest({
              method: 'POST',
              path: levPath,
              queryParams: {
                symbol: resolvedFuturesSymbol,
                leverage: effectiveLeverage,
              },
              apiKey,
              apiSecret,
              useTestnet: cfg.useTestnet,
              baseUrlOverride: cfg.baseUrl,
              proxyToken: cfg.proxyToken,
            });
            await sendSignedRequest(levReq, fetchImpl);
          } catch {
            // Non-fatal if leverage already matches
          }

          const baseQuery: Record<string, string | number> = {
            symbol: resolvedFuturesSymbol,
            side: effectiveSide,
            type: params.type,
            quantity: alignedQtyStr,
            newClientOrderId: clientOrderId,
          };
          if (params.type === 'LIMIT') {
            baseQuery.price = formatFuturesPrice(params.price, activeFilters);
            baseQuery.timeInForce = 'GTC';
          }
          if (effectiveReduceOnly) {
            baseQuery.reduceOnly = 'true';
          }

          let orderRes: {
            ok: boolean;
            status: number;
            data: Record<string, unknown>;
            text: string;
            serverHeader?: string;
          };
          let reconciledFromTimeout = false;
          try {
            orderRes = await sendSignedRequest(
              buildBinanceSignedRequest({
                method: 'POST',
                path: orderPath,
                queryParams: baseQuery,
                apiKey,
                apiSecret,
                useTestnet: cfg.useTestnet,
                baseUrlOverride: cfg.baseUrl,
                proxyToken: cfg.proxyToken,
              }),
              fetchImpl
            );
          } catch (submitErr) {
            // Timeout-first reconciliation: NEVER blindly resubmit on timeout; query exchange by origClientOrderId first!
            try {
              const queryRes = await sendSignedRequest(
                buildBinanceSignedRequest({
                  method: 'GET',
                  path: orderPath,
                  queryParams: {
                    symbol: resolvedFuturesSymbol,
                    origClientOrderId: clientOrderId,
                  },
                  apiKey,
                  apiSecret,
                  useTestnet: cfg.useTestnet,
                  baseUrlOverride: cfg.baseUrl,
                  proxyToken: cfg.proxyToken,
                }),
                fetchImpl
              );
              if (queryRes.ok && (queryRes.data.orderId !== undefined || queryRes.data.status !== undefined)) {
                orderRes = queryRes;
                reconciledFromTimeout = true;
              } else {
                throw submitErr;
              }
            } catch {
              throw submitErr;
            }
          }

          // Auto-retry ONCE in Hedge Mode (双向持仓) when Binance returns -4061
          if (!orderRes.ok && Number(orderRes.data.code) === -4061) {
            const hedgeQuery: Record<string, string | number> = { ...baseQuery };
            delete hedgeQuery.reduceOnly;
            hedgeQuery.positionSide =
              effectiveFuturesAction === 'OPEN_SHORT' || effectiveFuturesAction === 'CLOSE_SHORT'
                ? 'SHORT'
                : 'LONG';
            orderRes = await sendSignedRequest(
              buildBinanceSignedRequest({
                method: 'POST',
                path: orderPath,
                queryParams: hedgeQuery,
                apiKey,
                apiSecret,
                useTestnet: cfg.useTestnet,
                baseUrlOverride: cfg.baseUrl,
                proxyToken: cfg.proxyToken,
              }),
              fetchImpl
            );
          }

          return { res: orderRes, cfg, usedPapi: usePapi, filterRejected: false, reconciledFromTimeout };
        };

        let activeSymFilters = symFilters;
        let attempt = await submitBinanceFuturesOnChannel(preferPapi, activeSymFilters);

        // Auto-retry once with live-refreshed exchangeInfo filters if Binance returns -4014 (tick size) or -1111 (precision)
        if (
          !attempt.res.ok &&
          !attempt.filterRejected &&
          (Number(attempt.res.data.code) === -4014 || Number(attempt.res.data.code) === -1111)
        ) {
          const refreshed = await fetchBinanceSymbolFilters({
            marketType: 'FUTURES',
            nativeSymbol: resolvedFuturesSymbol,
            baseUrl: futuresCfg.baseUrl,
            proxyToken: futuresCfg.proxyToken,
            useTestnet: futuresCfg.useTestnet,
            fetchImpl,
            forceRefresh: true,
          });
          if (refreshed && (refreshed.tickSize || refreshed.stepSize)) {
            activeSymFilters = refreshed;
            attempt = await submitBinanceFuturesOnChannel(attempt.usedPapi, activeSymFilters);
          }
        }

        // Automatic fallback from Classic FAPI -> Portfolio Margin PAPI on Mainnet
        // when Binance indicates Portfolio Margin / unified account or permission mismatch on FAPI.
        if (!attempt.res.ok && !attempt.filterRejected && !preferPapi && futuresCfg.environment === 'MAINNET') {
          const errCode = attempt.res.data.code !== undefined ? Number(attempt.res.data.code) : null;
          const errMsg = String(attempt.res.data.msg ?? '').toLowerCase();
          const shouldTryPapi =
            errMsg.includes('portfolio') ||
            errMsg.includes('unified') ||
            errCode === -2015 ||
            errCode === -4003 ||
            errCode === -4059;
          if (shouldTryPapi) {
            const papiAttempt = await submitBinanceFuturesOnChannel(true, activeSymFilters);
            if (papiAttempt.res.ok) {
              attempt = papiAttempt;
              detectedBinanceAccountModeCache.set(
                getBinanceKeyFingerprint(apiKey),
                'PORTFOLIO_MARGIN'
              );
            }
          }
        }

        const { res, cfg: activeFuturesCfg, usedPapi, filterRejected } = attempt;

        if (!res.ok) {
          const code = res.data.code !== undefined ? Number(res.data.code) : null;
          const rawMsg = String(res.data.msg ?? '').toLowerCase();
          const isMisroutedToSpotHost =
            usedPapi &&
            res.status === 403 &&
            code === null &&
            Boolean(res.serverHeader && res.serverHeader.toLowerCase().includes('awselb'));
          const isProxyOwn403 =
            activeFuturesCfg.usingStaticProxy &&
            res.status === 403 &&
            code === null &&
            !isMisroutedToSpotHost &&
            res.text.trim().length < 200;
          const targetUpstream = usedPapi ? 'https://papi.binance.com' : 'https://fapi.binance.com';
          const targetPathPrefix = usedPapi ? '/papi/*' : '/fapi/*';
          const hint = isMisroutedToSpotHost
            ? `（已精准定位：你的反代 ${activeFuturesCfg.hostLabel} 把 /papi/* 错转发到了现货服务器 api.binance.com（返回 awselb/2.0 空体 403）！请在 Caddyfile / Nginx 中把 /papi/* 单独转发到 https://papi.binance.com 并设置 header_up Host papi.binance.com）`
            : isProxyOwn403
              ? `（已识别到你配置的反代 ${activeFuturesCfg.hostLabel}，但请求在反代层${res.serverHeader ? ` (${res.serverHeader})` : ''} 就被直接拦截返回空体 403，尚未到达币安！请检查你的反代配置（如 Caddyfile / Nginx），新增 ${targetPathPrefix} 路径规则并反向代理到 ${targetUpstream}，同时校验 X-Proxy-Token 与透传 Host）`
            : code === -2015 || res.status === 401 || res.status === 403
              ? usedPapi
                ? activeFuturesCfg.usingStaticProxy
                  ? /request ip:/i.test(rawMsg)
                    ? `（统一账户 PAPI 通道 ${activeFuturesCfg.hostLabel} 鉴权被拒：币安识别到了上游容器 IP 而非你的反代固定 IP！请在 Caddy 的 /papi/* reverse_proxy 中增加 header_up -X-Forwarded-For 与 header_up -X-Real-IP（勿用 301/302 重定向），同时确认币安 API 已勾选「允许统一账户 / 允许合约」）`
                    : `（统一账户 PAPI 通道 ${activeFuturesCfg.hostLabel} 返回鉴权拒绝：请确认币安 API 管理已勾选「允许统一账户交易 (Enable Portfolio Margin) / 允许合约」，且反代确已将 /papi/* 转发到 https://papi.binance.com）`
                  : '（统一账户 PAPI 鉴权受阻：请在币安 API 管理中勾选「允许统一账户 / 允许合约」权限；若开启了 IP 白名单，请在 Secrets 配置 BINANCE_PAPI_BASE_URL 指向 papi.binance.com 的固定 IP 反代）'
                : '（请确认币安 API 已勾选「允许合约 / 统一账户」权限；若开启了 IP 白名单，请在 Secrets 配置 BINANCE_PAPI_BASE_URL（统一账户）或 BINANCE_FUTURES_BASE_URL（普通合约）指向固定 IP 反代）'
              : code === -2019 || rawMsg.includes('margin is insufficient') || rawMsg.includes('insufficient')
                ? '（合约可用保证金不足：请调小数量/调高杠杆，或在「账户资产」页将现货资金划转至统一账户/合约钱包）'
                : code === -4164 || rawMsg.includes('notional')
                  ? '（低于币安 U本位合约最小名义下单额，例如 BTCUSDT 永续最低需 100 USDT 名义价值，可调高数量或切换现货下单）'
                  : code === -4014 || rawMsg.includes('tick size')
                    ? `（委托价精度未对齐币安合约最小跳动单位 tickSize${activeSymFilters?.tickSize ? ` (${activeSymFilters.tickSize})` : ''}，请按该步长微调价格后重试）`
                  : code === -1121 || rawMsg.includes('invalid symbol')
                    ? `（币安 U本位合约未上线代码 ${resolvedFuturesSymbol}：请确认该标的已上线币安合约，或切换为现货通道下单）`
                  : code === -1111 || rawMsg.includes('precision')
                    ? '（数量或价格精度超出币安合约步长限制，请按 0.001 步长调整后重试）'
                    : '';
          return {
            approved: false,
            executed: false,
            executionChannel: targetChannel,
            clientOrderId,
            planId: effectivePlanId,
            nativeSymbol: resolvedFuturesSymbol,
            normalizedQty: finalQty,
            filledPrice: params.price,
            fee: 0,
            status: 'REJECTED',
            rejectCode: filterRejected ? 'EXCHANGE_FILTER_REJECTED' : 'EXCHANGE_REJECTED',
            marketType: 'FUTURES',
            futuresAction: effectiveFuturesAction,
            leverage: effectiveLeverage,
            message: `${extractExchangeError(res.data, res.status, usedPapi ? 'Binance 统一账户合约下单被拒绝' : 'Binance U本位合约下单被拒绝')}${hint}`,
          };
        }

        const nowSec = Math.floor(Date.now() / 1000);
        const exOrderId = String(res.data.orderId ?? clientOrderId);
        const rawStatus = String(res.data.status ?? 'NEW').toUpperCase();
        const mappedStatus: OrderStatus =
          rawStatus === 'FILLED'
            ? 'FILLED'
            : rawStatus === 'CANCELED' || rawStatus === 'REJECTED' || rawStatus === 'EXPIRED'
              ? 'REJECTED'
              : 'OPEN';
        const executedQty = Number(res.data.executedQty ?? 0);
        const cumQuote = Number(res.data.cumQuote ?? 0);
        const avgPriceField = Number(res.data.avgPrice ?? 0);
        const avgFill =
          Number.isFinite(avgPriceField) && avgPriceField > 0
            ? avgPriceField
            : executedQty > 0 && cumQuote > 0
              ? cumQuote / executedQty
              : params.price;

        // Attach protective TAKE_PROFIT_MARKET / STOP_MARKET orders via Binance Algo Order API:
        // - Portfolio Margin (PAPI): POST /papi/v1/um/algo/order (replaces deprecated /papi/v1/um/conditional/order)
        // - Classic USD-M Futures (FAPI): POST /fapi/v1/algoOrder (replaces legacy /fapi/v1/order -4120)
        // CRITICAL: Never silently swallow failures, never infinitely retry deterministic 4xx/404,
        // and never auto-reverse or auto-market-close without explicit user consent!
        let takeProfitOrderId: string | undefined;
        let stopLossOrderId: string | undefined;
        const tpSlWarnings: string[] = [];
        const protectiveLegs: ProtectiveOrderLeg[] = [];
        let protectionFailed = false;
        let protectionErrorCode: string | number | undefined;

        if (openingDir && (safeTp !== undefined || safeSl !== undefined)) {
          const closeSide: OrderSide = openingDir === 'SHORT' ? 'BUY' : 'SELL';
          const alignedProtectiveQty = formatFuturesQty(finalQty, activeSymFilters);
          const hasProtectiveQty = Number(alignedProtectiveQty) > 0;
          const algoOrderPath = usedPapi ? '/papi/v1/um/algo/order' : '/fapi/v1/algoOrder';
          const algoQueryPath = usedPapi ? '/papi/v1/um/algo/algoOrder' : '/fapi/v1/algoOrder';

          const submitProtectiveAlgoOrder = async (
            kind: 'TAKE_PROFIT_MARKET' | 'STOP_MARKET',
            triggerPriceVal: number
          ): Promise<ProtectiveOrderLeg> => {
            const legKind: 'STOP_LOSS' | 'TAKE_PROFIT' =
              kind === 'STOP_MARKET' ? 'STOP_LOSS' : 'TAKE_PROFIT';
            const clientAlgoId = generateClientAlgoId({
              planId: effectivePlanId,
              kind: kind === 'STOP_MARKET' ? 'SL' : 'TP',
              symbol: resolvedFuturesSymbol,
              legIndex: params.splitIndex,
            });
            const alignedTriggerPrice = formatFuturesPrice(triggerPriceVal, activeSymFilters);
            const qtyValidForMin =
              !hasProtectiveQty ||
              !activeSymFilters?.minQty ||
              Number(alignedProtectiveQty) >= Number(activeSymFilters.minQty);

            if (!qtyValidForMin) {
              const errMsg = `保护单数量 ${alignedProtectiveQty} 低于 minQty (${activeSymFilters?.minQty})`;
              tpSlWarnings.push(`${kind === 'TAKE_PROFIT_MARKET' ? '止盈单' : '止损单'}失败：${errMsg}`);
              protectionFailed = true;
              return {
                kind: legKind,
                orderType: kind,
                clientAlgoId,
                triggerPrice: Number(alignedTriggerPrice),
                quantity: Number(alignedProtectiveQty),
                workingType: 'MARK_PRICE',
                reduceOnly: true,
                status: 'FAILED',
                verifiedOnExchange: false,
                errorCode: 'MIN_QTY',
                errorMessage: errMsg,
                updatedAt: nowSec,
              };
            }

            const algoQuery = buildBinanceAlgoOrderPayload({
              nativeSymbol: resolvedFuturesSymbol,
              side: closeSide,
              type: kind,
              triggerPrice: alignedTriggerPrice,
              quantity: hasProtectiveQty ? alignedProtectiveQty : undefined,
              closePosition: !hasProtectiveQty,
              workingType: 'MARK_PRICE',
              clientAlgoId,
            });

            let algoRes: {
              ok: boolean;
              status: number;
              data: Record<string, unknown>;
              text: string;
              serverHeader?: string;
            } | null = null;
            let usedHedgeSide: 'LONG' | 'SHORT' | undefined;

            try {
              algoRes = await sendSignedRequest(
                buildBinanceSignedRequest({
                  method: 'POST',
                  path: algoOrderPath,
                  queryParams: algoQuery,
                  apiKey,
                  apiSecret,
                  useTestnet: activeFuturesCfg.useTestnet,
                  baseUrlOverride: activeFuturesCfg.baseUrl,
                  proxyToken: activeFuturesCfg.proxyToken,
                }),
                fetchImpl
              );
            } catch (algoErr) {
              // Timeout-first query reconciliation by clientAlgoId before declaring failure!
              try {
                const lookupRes = await sendSignedRequest(
                  buildBinanceSignedRequest({
                    method: 'GET',
                    path: algoQueryPath,
                    queryParams: {
                      symbol: resolvedFuturesSymbol,
                      clientAlgoId,
                    },
                    apiKey,
                    apiSecret,
                    useTestnet: activeFuturesCfg.useTestnet,
                    baseUrlOverride: activeFuturesCfg.baseUrl,
                    proxyToken: activeFuturesCfg.proxyToken,
                  }),
                  fetchImpl
                );
                if (lookupRes.ok && (lookupRes.data.algoId !== undefined || lookupRes.data.algoStatus !== undefined)) {
                  algoRes = lookupRes;
                }
              } catch {
                // Keep algoRes null -> report network/timeout failure without blind retry
              }
              if (!algoRes) {
                const errMsg =
                  algoErr instanceof Error && algoErr.name === 'AbortError'
                    ? '保护单请求超时且交易所查询未确认，请先刷新挂单确认后再补挂'
                    : '保护单请求网络异常，未确认是否生效';
                tpSlWarnings.push(`${kind === 'TAKE_PROFIT_MARKET' ? '止盈单' : '止损单'}失败：${errMsg}`);
                protectionFailed = true;
                return {
                  kind: legKind,
                  orderType: kind,
                  clientAlgoId,
                  triggerPrice: Number(alignedTriggerPrice),
                  quantity: hasProtectiveQty ? Number(alignedProtectiveQty) : undefined,
                  closePosition: !hasProtectiveQty,
                  workingType: 'MARK_PRICE',
                  reduceOnly: hasProtectiveQty ? true : undefined,
                  status: 'FAILED',
                  verifiedOnExchange: false,
                  errorCode: 'TIMEOUT_UNCONFIRMED',
                  errorMessage: errMsg,
                  updatedAt: nowSec,
                };
              }
            }

            // Single Hedge-Mode retry ONLY on Binance -4061 (positionSide mismatch)
            if (!algoRes.ok && Number(algoRes.data.code) === -4061) {
              usedHedgeSide = openingDir;
              const hedgeAlgoQuery = buildBinanceAlgoOrderPayload({
                nativeSymbol: resolvedFuturesSymbol,
                side: closeSide,
                type: kind,
                triggerPrice: alignedTriggerPrice,
                quantity: hasProtectiveQty ? alignedProtectiveQty : undefined,
                closePosition: !hasProtectiveQty,
                hedgePositionSide: openingDir,
                workingType: 'MARK_PRICE',
                clientAlgoId,
              });
              algoRes = await sendSignedRequest(
                buildBinanceSignedRequest({
                  method: 'POST',
                  path: algoOrderPath,
                  queryParams: hedgeAlgoQuery,
                  apiKey,
                  apiSecret,
                  useTestnet: activeFuturesCfg.useTestnet,
                  baseUrlOverride: activeFuturesCfg.baseUrl,
                  proxyToken: activeFuturesCfg.proxyToken,
                }),
                fetchImpl
              );
            }

            if (!algoRes.ok) {
              const exCode = algoRes.data.code !== undefined ? Number(algoRes.data.code) : undefined;
              const errMsg = extractExchangeError(algoRes.data, algoRes.status, '交易所拒单');
              const isOutage = isProtectionEndpointOutageError({
                httpStatus: algoRes.status,
                errorCode: exCode,
                message: errMsg,
              });
              // Never infinitely retry deterministic 4xx / 404 / -4120! Record health and return structured failure.
              recordProtectionOutcome({
                ok: false,
                isEndpointOutage: isOutage,
                httpStatus: algoRes.status,
                errorCode: exCode ?? algoRes.status,
                errorMessage: errMsg,
              });
              protectionFailed = true;
              protectionErrorCode = exCode ?? algoRes.status;
              tpSlWarnings.push(
                `${kind === 'TAKE_PROFIT_MARKET' ? '止盈单' : '止损单'}失败：${errMsg}${
                  isDeterministicExchangeError({ httpStatus: algoRes.status, errorCode: exCode, message: errMsg })
                    ? '（确定性错误，已停止重试）'
                    : ''
                }`
              );
              return {
                id: clientAlgoId,
                kind: legKind,
                orderType: kind,
                clientAlgoId,
                triggerPrice: Number(alignedTriggerPrice),
                quantity: hasProtectiveQty ? Number(alignedProtectiveQty) : undefined,
                closePosition: !hasProtectiveQty,
                workingType: 'MARK_PRICE',
                positionSide: usedHedgeSide,
                reduceOnly: !usedHedgeSide && hasProtectiveQty ? true : undefined,
                status: 'FAILED',
                verifiedOnExchange: false,
                httpStatus: algoRes.status,
                errorCode: exCode ?? algoRes.status,
                errorMessage: errMsg,
                updatedAt: nowSec,
              };
            }

            const confirmedAlgoId = String(
              algoRes.data.algoId ?? algoRes.data.orderId ?? algoRes.data.strategyId ?? ''
            );
            const algoStatus = String(algoRes.data.algoStatus ?? algoRes.data.status ?? 'NEW').toUpperCase();
            recordProtectionOutcome({ ok: true });
            const resolvedClientAlgoId = String(algoRes.data.clientAlgoId ?? clientAlgoId);
            return {
              id: confirmedAlgoId || resolvedClientAlgoId,
              kind: legKind,
              orderType: kind,
              algoId: confirmedAlgoId || undefined,
              clientAlgoId: resolvedClientAlgoId,
              triggerPrice: Number(alignedTriggerPrice),
              quantity: hasProtectiveQty ? Number(alignedProtectiveQty) : undefined,
              closePosition: !hasProtectiveQty,
              workingType: 'MARK_PRICE',
              positionSide: usedHedgeSide,
              reduceOnly: !usedHedgeSide && hasProtectiveQty ? true : undefined,
              status: 'VERIFIED_ACTIVE',
              exchangeStatus: algoStatus,
              verifiedOnExchange: Boolean(confirmedAlgoId),
              verifiedAt: nowSec,
              updatedAt: nowSec,
            };
          };

          if (safeTp !== undefined) {
            const tpLeg = await submitProtectiveAlgoOrder('TAKE_PROFIT_MARKET', safeTp);
            protectiveLegs.push(tpLeg);
            if (tpLeg.verifiedOnExchange && tpLeg.algoId) {
              takeProfitOrderId = tpLeg.algoId;
            }
          }
          if (safeSl !== undefined) {
            const slLeg = await submitProtectiveAlgoOrder('STOP_MARKET', safeSl);
            protectiveLegs.push(slLeg);
            if (slLeg.verifiedOnExchange && slLeg.algoId) {
              stopLossOrderId = slLeg.algoId;
            }
          }
        }

        const entryLeg: OrderPlanEntryLeg = {
          legIndex: Math.max(0, (params.splitIndex ?? 1) - 1),
          clientOrderId,
          exchangeOrderId: exOrderId,
          splitIndex: params.splitIndex,
          splitTotal: params.splitTotal,
          quantity: finalQty,
          executedQty: rawStatus === 'FILLED' && executedQty <= 0 ? finalQty : executedQty,
          price: avgFill,
          status:
            rawStatus === 'FILLED'
              ? 'FILLED'
              : rawStatus === 'PARTIALLY_FILLED'
                ? 'PARTIALLY_FILLED'
                : mappedStatus === 'REJECTED'
                  ? 'REJECTED'
                  : 'OPEN',
          updatedAt: nowSec,
        };

        const existingPlan = getOrderPlanById(effectivePlanId, params.planStorePath);
        const combinedEntryLegs = existingPlan
          ? [...existingPlan.entryLegs.filter((l) => l.clientOrderId !== clientOrderId), entryLeg]
          : [entryLeg];
        const combinedProtectiveLegs = existingPlan
          ? [
              ...existingPlan.protectiveLegs.filter(
                (l) => !protectiveLegs.some((nl) => nl.clientAlgoId === l.clientAlgoId)
              ),
              ...protectiveLegs,
            ]
          : protectiveLegs;

        const computedLifecycle = computeOrderPlanLifecycle({
          entryLegs: combinedEntryLegs,
          protectiveLegs: combinedProtectiveLegs,
          plannedStopLoss: safeSl,
          plannedTakeProfit: safeTp,
        });

        const persistedPlan = upsertOrderPlan(
          {
            planId: effectivePlanId,
            symbol: params.symbol,
            nativeSymbol: resolvedFuturesSymbol,
            venueId: params.venueId,
            executionMode: params.executionMode,
            marketType: 'FUTURES',
            direction: openingDir ?? (effectiveSide === 'BUY' ? 'LONG' : 'SHORT'),
            leverage: effectiveLeverage,
            totalTargetQuantity: params.planTotalQuantity ?? combinedEntryLegs.reduce((s, l) => s + l.quantity, 0),
            filledQuantity: computedLifecycle.filledQuantity,
            protectedSlQuantity: computedLifecycle.protectedSlQuantity,
            protectedTpQuantity: computedLifecycle.protectedTpQuantity,
            protectionCoveragePct: computedLifecycle.protectionCoveragePct,
            plannedEntryPrice: existingPlan?.plannedEntryPrice ?? params.price,
            plannedStopLoss: effectiveSlForRisk,
            plannedTakeProfit: safeTp ?? existingPlan?.plannedTakeProfit,
            plannedRiskUsd: authoritativePlanTotalRiskUsd ?? params.planTotalRiskUsd ?? existingPlan?.plannedRiskUsd,
            splitReason: params.splitReason ?? existingPlan?.splitReason,
            signalId: params.signalId ?? existingPlan?.signalId,
            signalTimestamp: params.signalTimestamp ?? existingPlan?.signalTimestamp,
            ideaKey: params.ideaKey ?? existingPlan?.ideaKey,
            lifecycleState: computedLifecycle.lifecycleState,
            entryLegs: combinedEntryLegs,
            protectiveLegs: combinedProtectiveLegs,
            createdAt: existingPlan?.createdAt ?? nowSec,
            updatedAt: nowSec,
          },
          params.planStorePath
        );

        const slVerified =
          safeSl === undefined ||
          protectiveLegs.some((p) => p.kind === 'STOP_LOSS' && p.verifiedOnExchange);
        const tpVerified =
          safeTp === undefined ||
          protectiveLegs.some((p) => p.kind === 'TAKE_PROFIT' && p.verifiedOnExchange);
        const protectionVerified =
          (safeSl !== undefined || safeTp !== undefined) ? slVerified && tpVerified : false;

        const channelTitle = `Binance ${usedPapi ? '统一账户合约' : 'U本位合约'} ${effectiveLeverage}x · ${actionLabel}`;
        const verifiedProtParts = [
          stopLossOrderId ? `SL #${stopLossOrderId}` : null,
          takeProfitOrderId ? `TP #${takeProfitOrderId}` : null,
        ].filter(Boolean);

        let resultMessage: string;
        if (protectionFailed) {
          resultMessage = `[${channelTitle}] 主单已受理 #${exOrderId} (${rawStatus})，但保护单挂单失败【当前仓位未受保护】：${tpSlWarnings.join('；')}。请立即人工补挂止损或减仓！`;
        } else if (verifiedProtParts.length > 0) {
          resultMessage = `[${channelTitle}] 委托成功 · 单号 #${exOrderId} (${rawStatus}) · 已确认保护单(${verifiedProtParts.join(' / ')})`;
        } else {
          resultMessage = `[${channelTitle}] 委托成功 · 单号 #${exOrderId} (${rawStatus})`;
        }

        return {
          approved: true,
          executed: true,
          executionChannel: targetChannel,
          clientOrderId,
          exchangeOrderId: exOrderId,
          planId: effectivePlanId,
          lifecycleState: computedLifecycle.lifecycleState,
          nativeSymbol: resolvedFuturesSymbol,
          normalizedQty: finalQty,
          filledPrice: avgFill,
          fee: normalized.totalEstimatedCost,
          status: mappedStatus,
          marketType: 'FUTURES',
          futuresAction: effectiveFuturesAction,
          leverage: effectiveLeverage,
          takeProfitPrice: safeTp,
          stopLossPrice: safeSl,
          takeProfitOrderId,
          stopLossOrderId,
          protectiveLegs: protectiveLegs.length > 0 ? protectiveLegs : undefined,
          protectionVerified,
          protectionFailed,
          protectionErrorCode,
          orderPlan: persistedPlan,
          tpSlWarning: tpSlWarnings.length > 0 ? tpSlWarnings.join('；') : undefined,
          message: resultMessage,
        };
      }

      const binanceCfg = resolveBinanceConfig(env);
      const spotFilters = await fetchBinanceSymbolFilters({
        marketType: 'SPOT',
        nativeSymbol: normalized.nativeSymbol,
        baseUrl: binanceCfg.baseUrl,
        proxyToken: binanceCfg.proxyToken,
        useTestnet: binanceCfg.useTestnet,
        fetchImpl,
      });
      const q: Record<string, string | number> = {
        symbol: normalized.nativeSymbol,
        side: effectiveSide,
        type: params.type,
        quantity: spotFilters?.stepSize
          ? quantizeToExchangeStep(finalQty, spotFilters.stepSize, meta.qtyPrecision, 'FLOOR')
          : finalQty,
        newClientOrderId: clientOrderId,
      };
      if (params.type === 'LIMIT') {
        q.price = quantizeToExchangeStep(params.price, spotFilters?.tickSize, meta.precision, 'ROUND');
        q.timeInForce = 'GTC';
      }
      const signedReq = buildBinanceSignedRequest({
        method: 'POST',
        path: '/api/v3/order',
        queryParams: q,
        apiKey,
        apiSecret,
        useTestnet: binanceCfg.useTestnet,
        baseUrlOverride: binanceCfg.baseUrl,
        proxyToken: binanceCfg.proxyToken,
      });
      const res = await sendSignedRequest(signedReq, fetchImpl);
      if (!res.ok) {
        const spotCode = res.data.code !== undefined ? Number(res.data.code) : null;
        const spotRawMsg = String(res.data.msg ?? '').toLowerCase();
        const spotHint =
          spotCode === -2010 || spotRawMsg.includes('insufficient balance')
            ? '（现货可用余额不足：若资金在币安「U本位合约钱包」，可切换上方「永续合约」直接开多/开空；若 USDT 在活期理财，请先赎回至现货钱包）'
            : spotRawMsg.includes('notional')
              ? '（低于币安现货最小下单金额，请确保单笔委托额 >= 6 USDT）'
              : '';
        return {
          approved: false,
          executed: false,
          executionChannel: targetChannel,
          clientOrderId,
          nativeSymbol: normalized.nativeSymbol,
          normalizedQty: finalQty,
          filledPrice: params.price,
          fee: 0,
          status: 'REJECTED',
          rejectCode: 'EXCHANGE_REJECTED',
          marketType: 'SPOT',
          message: `${extractExchangeError(res.data, res.status, 'Binance 下单被拒绝')}${spotHint}`,
        };
      }
      const exOrderId = String(res.data.orderId ?? clientOrderId);
      const rawStatus = String(res.data.status ?? 'NEW');
      const mappedStatus: OrderStatus =
        rawStatus === 'FILLED' ? 'FILLED' : rawStatus === 'CANCELED' || rawStatus === 'REJECTED' ? 'REJECTED' : 'OPEN';
      const executedQty = Number(res.data.executedQty ?? 0);
      const cummulativeQuoteQty = Number(res.data.cummulativeQuoteQty ?? 0);
      const avgFill = executedQty > 0 && cummulativeQuoteQty > 0 ? cummulativeQuoteQty / executedQty : params.price;
      return {
        approved: true,
        executed: true,
        executionChannel: targetChannel,
        clientOrderId,
        exchangeOrderId: exOrderId,
        nativeSymbol: normalized.nativeSymbol,
        normalizedQty: finalQty,
        filledPrice: avgFill,
        fee: normalized.totalEstimatedCost,
        status: mappedStatus,
        marketType: 'SPOT',
        message: `[Binance ${venueInfo.environment === 'TESTNET' ? '测试网' : '实盘'}现货] 委托成功 · 交易所单号 #${exOrderId} (${rawStatus})`,
      };
    }

    if (params.venueId === 'okx') {
      const body: Record<string, unknown> = {
        instId: normalized.nativeSymbol,
        tdMode:
          effectiveMarketType === 'FUTURES'
            ? effectiveMarginMode === 'ISOLATED'
              ? 'isolated'
              : 'cross'
            : 'cash',
        side: effectiveSide.toLowerCase(),
        ordType: params.type.toLowerCase(),
        sz: String(finalQty),
        clOrdId: clientOrderId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 32),
      };
      if (effectiveMarketType === 'FUTURES' && effectiveReduceOnly) {
        body.reduceOnly = true;
      }
      if (params.type === 'LIMIT') {
        body.px = params.price.toFixed(meta.precision);
      }
      if (openingDir && (safeTp !== undefined || safeSl !== undefined)) {
        const algo: Record<string, string> = {};
        if (safeTp !== undefined) {
          algo.tpTriggerPx = safeTp.toFixed(meta.precision);
          algo.tpOrdPx = '-1';
        }
        if (safeSl !== undefined) {
          algo.slTriggerPx = safeSl.toFixed(meta.precision);
          algo.slOrdPx = '-1';
        }
        body.attachAlgoOrds = [algo];
      }
      const signedReq = buildOkxSignedRequest({
        method: 'POST',
        requestPath: '/api/v5/trade/order',
        bodyObj: body,
        apiKey: env.OKX_API_KEY!.trim(),
        apiSecret: env.OKX_API_SECRET!.trim(),
        passphrase: env.OKX_PASSPHRASE!.trim(),
        useDemo: env.OKX_USE_DEMO !== 'false',
      });
      const res = await sendSignedRequest(signedReq, fetchImpl);
      const firstRow = Array.isArray(res.data.data) ? (res.data.data[0] as Record<string, string>) : undefined;
      if (!res.ok || String(res.data.code) !== '0' || (firstRow && firstRow.sCode !== '0')) {
        const errMsg = firstRow?.sMsg || extractExchangeError(res.data, res.status, 'OKX 下单被拒绝');
        return {
          approved: false,
          executed: false,
          executionChannel: targetChannel,
          clientOrderId,
          nativeSymbol: normalized.nativeSymbol,
          normalizedQty: finalQty,
          filledPrice: params.price,
          fee: 0,
          status: 'REJECTED',
          rejectCode: 'EXCHANGE_REJECTED',
          marketType: effectiveMarketType,
          futuresAction: effectiveFuturesAction,
          leverage: effectiveLeverage,
          message: `OKX 拒单：${errMsg}`,
        };
      }
      const exOrderId = firstRow?.ordId ?? clientOrderId;
      return {
        approved: true,
        executed: true,
        executionChannel: targetChannel,
        clientOrderId,
        exchangeOrderId: exOrderId,
        nativeSymbol: normalized.nativeSymbol,
        normalizedQty: finalQty,
        filledPrice: params.price,
        fee: normalized.totalEstimatedCost,
        status: params.type === 'MARKET' ? 'FILLED' : 'OPEN',
        marketType: effectiveMarketType,
        futuresAction: effectiveFuturesAction,
        leverage: effectiveLeverage,
        takeProfitPrice: safeTp,
        stopLossPrice: safeSl,
        message: `[OKX ${venueInfo.environment === 'TESTNET' ? '模拟盘' : '实盘'}${effectiveMarketType === 'FUTURES' ? `永续 ${effectiveLeverage}x · ${actionLabel}` : '现货'}] 委托已受理 · 单号 #${exOrderId}${tpSlSuffix}`,
      };
    }

    if (params.venueId === 'bybit') {
      const body: Record<string, string | number | boolean> = {
        category: effectiveMarketType === 'FUTURES' ? 'linear' : 'spot',
        symbol: normalized.nativeSymbol,
        side: effectiveSide === 'BUY' ? 'Buy' : 'Sell',
        orderType: params.type === 'MARKET' ? 'Market' : 'Limit',
        qty: String(finalQty),
        orderLinkId: clientOrderId,
      };
      if (effectiveMarketType === 'FUTURES' && effectiveReduceOnly) {
        body.reduceOnly = true;
      }
      if (params.type === 'LIMIT') {
        body.price = params.price.toFixed(meta.precision);
      }
      if (openingDir && safeTp !== undefined) {
        body.takeProfit = safeTp.toFixed(meta.precision);
      }
      if (openingDir && safeSl !== undefined) {
        body.stopLoss = safeSl.toFixed(meta.precision);
      }
      const signedReq = buildBybitSignedRequest({
        method: 'POST',
        path: '/v5/order/create',
        bodyObj: body,
        apiKey: env.BYBIT_API_KEY!.trim(),
        apiSecret: env.BYBIT_API_SECRET!.trim(),
        useTestnet: env.BYBIT_USE_TESTNET !== 'false',
      });
      const res = await sendSignedRequest(signedReq, fetchImpl);
      if (!res.ok || Number(res.data.retCode) !== 0) {
        return {
          approved: false,
          executed: false,
          executionChannel: targetChannel,
          clientOrderId,
          nativeSymbol: normalized.nativeSymbol,
          normalizedQty: finalQty,
          filledPrice: params.price,
          fee: 0,
          status: 'REJECTED',
          rejectCode: 'EXCHANGE_REJECTED',
          marketType: effectiveMarketType,
          futuresAction: effectiveFuturesAction,
          leverage: effectiveLeverage,
          message: extractExchangeError(res.data, res.status, 'Bybit 下单被拒绝'),
        };
      }
      const exOrderId = String((res.data.result as { orderId?: string })?.orderId ?? clientOrderId);
      return {
        approved: true,
        executed: true,
        executionChannel: targetChannel,
        clientOrderId,
        exchangeOrderId: exOrderId,
        nativeSymbol: normalized.nativeSymbol,
        normalizedQty: finalQty,
        filledPrice: params.price,
        fee: normalized.totalEstimatedCost,
        status: params.type === 'MARKET' ? 'FILLED' : 'OPEN',
        marketType: effectiveMarketType,
        futuresAction: effectiveFuturesAction,
        leverage: effectiveLeverage,
        takeProfitPrice: safeTp,
        stopLossPrice: safeSl,
        message: `[Bybit ${venueInfo.environment === 'TESTNET' ? '测试网' : '实盘'}${effectiveMarketType === 'FUTURES' ? `永续 ${effectiveLeverage}x · ${actionLabel}` : '现货'}] 委托成功 · 单号 #${exOrderId}${tpSlSuffix}`,
      };
    }

    if (params.venueId === 'alpaca') {
      const body: Record<string, string | number> = {
        symbol: normalized.nativeSymbol,
        qty: String(finalQty),
        side: params.side.toLowerCase(),
        type: params.type.toLowerCase(),
        time_in_force: 'day',
        client_order_id: clientOrderId,
      };
      if (params.type === 'LIMIT') {
        body.limit_price = params.price.toFixed(meta.precision);
      }
      const signedReq = buildAlpacaSignedRequest({
        method: 'POST',
        path: '/v2/orders',
        bodyObj: body,
        apiKey: env.ALPACA_API_KEY!.trim(),
        apiSecret: env.ALPACA_API_SECRET!.trim(),
        usePaper: env.ALPACA_USE_PAPER !== 'false',
      });
      const res = await sendSignedRequest(signedReq, fetchImpl);
      if (!res.ok) {
        return {
          approved: false,
          executed: false,
          executionChannel: targetChannel,
          clientOrderId,
          nativeSymbol: normalized.nativeSymbol,
          normalizedQty: finalQty,
          filledPrice: params.price,
          fee: 0,
          status: 'REJECTED',
          rejectCode: 'EXCHANGE_REJECTED',
          message: extractExchangeError(res.data, res.status, 'Alpaca 美股委托被拒绝'),
        };
      }
      const exOrderId = String(res.data.id ?? clientOrderId);
      const rawStatus = String(res.data.status ?? 'accepted');
      return {
        approved: true,
        executed: true,
        executionChannel: targetChannel,
        clientOrderId,
        exchangeOrderId: exOrderId,
        nativeSymbol: normalized.nativeSymbol,
        normalizedQty: finalQty,
        filledPrice: Number(res.data.filled_avg_price || params.price),
        fee: 0,
        status: rawStatus === 'filled' ? 'FILLED' : 'OPEN',
        message: `[Alpaca ${venueInfo.environment === 'TESTNET' ? 'Paper' : '实盘美股'}] 委托已提交 · 单号 #${exOrderId.slice(0, 12)} (${rawStatus})`,
      };
    }

    // Local Broker Bridge forwarding (IBKR / Futu / QMT / CTP)
    const bridgeMap: Record<string, string | undefined> = {
      ibkr: env.IBKR_PORTAL_URL,
      futu: env.FUTU_BRIDGE_URL,
      qmt: env.QMT_BRIDGE_URL,
      ctp: env.CTP_BRIDGE_URL,
    };
    const bridgeBase = parseBridgeUrl(bridgeMap[params.venueId]);
    if (!bridgeBase) {
      return {
        approved: false,
        executed: false,
        executionChannel: 'LIVE_API',
        clientOrderId,
        nativeSymbol: normalized.nativeSymbol,
        normalizedQty: finalQty,
        filledPrice: params.price,
        fee: 0,
        status: 'REJECTED',
        rejectCode: 'BRIDGE_NOT_CONFIGURED',
        message: `${normalized.venueName} 属于本地券商/期货通道，请配置对应的本地 HTTP 桥接地址后再发实盘委托。`,
      };
    }
    const orderUrl = new URL('/orders', bridgeBase).toString();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (isNonEmpty(env.BROKER_BRIDGE_TOKEN)) {
      headers.Authorization = `Bearer ${env.BROKER_BRIDGE_TOKEN!.trim()}`;
    }
    const res = await sendSignedRequest(
      {
        url: orderUrl,
        method: 'POST',
        headers,
        body: JSON.stringify({
          venueId: params.venueId,
          clientOrderId,
          canonicalSymbol: params.symbol,
          nativeSymbol: normalized.nativeSymbol,
          side: params.side,
          type: params.type,
          quantity: finalQty,
          price: params.price,
          orderOffset: normalized.orderOffset,
          nativePayload: normalized.nativePayload,
        }),
      },
      fetchImpl
    );
    if (!res.ok) {
      return {
        approved: false,
        executed: false,
        executionChannel: 'LIVE_API',
        clientOrderId,
        nativeSymbol: normalized.nativeSymbol,
        normalizedQty: finalQty,
        filledPrice: params.price,
        fee: 0,
        status: 'REJECTED',
        rejectCode: 'BRIDGE_REJECTED',
        message: extractExchangeError(res.data, res.status, `${normalized.venueName} 桥接拒单`),
      };
    }
    const exOrderId = String(res.data.orderId ?? res.data.id ?? clientOrderId);
    return {
      approved: true,
      executed: true,
      executionChannel: 'LIVE_API',
      clientOrderId,
      exchangeOrderId: exOrderId,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: normalized.totalEstimatedCost,
      status: 'OPEN',
      message: `[${normalized.venueName} 桥接实盘] 委托已送达 · 单号 #${exOrderId}`,
    };
  } catch (err) {
    const reason = err instanceof Error && err.name === 'AbortError' ? '交易所接口超时 (8s)' : '网络请求异常';
    return {
      approved: false,
      executed: false,
      executionChannel: targetChannel,
      clientOrderId,
      nativeSymbol: normalized.nativeSymbol,
      normalizedQty: finalQty,
      filledPrice: params.price,
      fee: 0,
      status: 'REJECTED',
      rejectCode: 'NETWORK_ERROR',
      message: `真实下单发送失败：${reason}，请检查交易所 API 权限与网络连通性。`,
    };
  }
}

export async function cancelUnifiedOrder(
  params: CancelLiveOrderParams
): Promise<{
  ok: boolean;
  message: string;
  resolvedStatus?: 'CANCELED' | 'FILLED' | 'REJECTED';
  alreadyClosed?: boolean;
}> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const status = evaluateExecutionStatus(env);
  const info = status.venues[params.venueId];

  if (params.venueId === 'paper') {
    return { ok: true, resolvedStatus: 'CANCELED', message: '模拟挂单已撤销。' };
  }
  if (!status.liveTradingArmed || !info.configured) {
    return { ok: false, message: '实盘总开关未开启或通道未配置，无法向交易所撤单。' };
  }

  const effectiveMarketType: MarketType =
    params.marketType ?? (isPerpetualSymbol(params.symbol) ? 'FUTURES' : 'SPOT');

  const normalized = normalizeVenueOrder({
    symbol: params.symbol,
    venueId: params.venueId,
    side: 'BUY',
    type: 'LIMIT',
    quantity: 1,
    price: 1,
    marketType: effectiveMarketType,
  });

  try {
    if (params.venueId === 'binance') {
      const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
      const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
      const usePapiCancel =
        effectiveMarketType === 'FUTURES' &&
        getPreferredBinanceAccountMode(env, apiKey) === 'PORTFOLIO_MARGIN';
      const binanceCfg =
        effectiveMarketType === 'FUTURES'
          ? usePapiCancel
            ? resolveBinancePapiConfig(env)
            : resolveBinanceFuturesConfig(env)
          : resolveBinanceConfig(env);
      const orderPath =
        effectiveMarketType === 'FUTURES'
          ? usePapiCancel
            ? '/papi/v1/um/order'
            : '/fapi/v1/order'
          : '/api/v3/order';
      const algoCancelPath = usePapiCancel ? '/papi/v1/um/algo/order' : '/fapi/v1/algoOrder';
      const algoQueryPath = usePapiCancel ? '/papi/v1/um/algo/algoOrder' : '/fapi/v1/algoOrder';
      const marketLabel =
        effectiveMarketType === 'FUTURES'
          ? usePapiCancel
            ? '统一账户合约'
            : '合约'
          : '现货';

      const tryCancelBinanceAlgoOrder = async (): Promise<{
        ok: boolean;
        status: number;
        data: Record<string, unknown>;
        text: string;
      }> => {
        const algoQuery: Record<string, string | number> = {
          symbol: normalized.nativeSymbol,
        };
        if (params.clientAlgoId && params.clientAlgoId.trim()) {
          algoQuery.clientAlgoId = params.clientAlgoId.trim();
        } else {
          algoQuery.algoId = params.exchangeOrderId;
        }
        return sendSignedRequest(
          buildBinanceSignedRequest({
            method: 'DELETE',
            path: algoCancelPath,
            queryParams: algoQuery,
            apiKey,
            apiSecret,
            useTestnet: binanceCfg.useTestnet,
            baseUrlOverride: binanceCfg.baseUrl,
            proxyToken: binanceCfg.proxyToken,
          }),
          fetchImpl
        );
      };

      // Route directly to Binance Algo Order cancel endpoint when explicitly flagged as conditional/Algo
      if (effectiveMarketType === 'FUTURES' && params.isConditional) {
        const algoRes = await tryCancelBinanceAlgoOrder();
        if (algoRes.ok) {
          return {
            ok: true,
            resolvedStatus: 'CANCELED',
            message: `Binance ${marketLabel}条件保护单 (Algo #${params.exchangeOrderId}) 已撤销。`,
          };
        }
        const algoErrCode = Number(algoRes.data?.code ?? 0);
        const algoErrMsg = String(algoRes.data?.msg ?? algoRes.text ?? '').toLowerCase();
        if (
          algoErrCode === -2011 ||
          algoErrCode === -2013 ||
          algoErrMsg.includes('unknown') ||
          algoErrMsg.includes('not exist') ||
          algoErrMsg.includes('not found')
        ) {
          try {
            const checkAlgoRes = await sendSignedRequest(
              buildBinanceSignedRequest({
                method: 'GET',
                path: algoQueryPath,
                queryParams: params.clientAlgoId
                  ? { symbol: normalized.nativeSymbol, clientAlgoId: params.clientAlgoId }
                  : { symbol: normalized.nativeSymbol, algoId: params.exchangeOrderId },
                apiKey,
                apiSecret,
                useTestnet: binanceCfg.useTestnet,
                baseUrlOverride: binanceCfg.baseUrl,
                proxyToken: binanceCfg.proxyToken,
              }),
              fetchImpl
            );
            if (checkAlgoRes.ok) {
              const st = String(checkAlgoRes.data?.algoStatus ?? checkAlgoRes.data?.status ?? '').toUpperCase();
              if (st === 'FINISHED' || st === 'TRIGGERED' || st === 'FILLED') {
                return {
                  ok: true,
                  alreadyClosed: true,
                  resolvedStatus: 'FILLED',
                  message: `交易所确认条件保护单 #${params.exchangeOrderId} 已触发/成交 (${st})。`,
                };
              }
            }
          } catch {
            // Fall through to cleaned status
          }
          return {
            ok: true,
            alreadyClosed: true,
            resolvedStatus: 'CANCELED',
            message: `条件保护单 #${params.exchangeOrderId} 在交易所已不存在或已撤单，已同步清理。`,
          };
        }
        return {
          ok: false,
          message: extractExchangeError(algoRes.data, algoRes.status, 'Binance 条件保护单撤单失败'),
        };
      }

      const req = buildBinanceSignedRequest({
        method: 'DELETE',
        path: orderPath,
        queryParams: { symbol: normalized.nativeSymbol, orderId: params.exchangeOrderId },
        apiKey,
        apiSecret,
        useTestnet: binanceCfg.useTestnet,
        baseUrlOverride: binanceCfg.baseUrl,
        proxyToken: binanceCfg.proxyToken,
      });
      const res = await sendSignedRequest(req, fetchImpl);
      if (res.ok) {
        return {
          ok: true,
          resolvedStatus: 'CANCELED',
          message: `Binance ${marketLabel}委托 #${params.exchangeOrderId} 已撤销。`,
        };
      }

      // Reconcile Binance -2011 ("Unknown order sent") / -2013 ("Order does not exist"):
      // Happens when the order is an Algo conditional order or was ALREADY filled/canceled/expired.
      const errCode = Number(res.data?.code ?? 0);
      const errMsg = String(res.data?.msg ?? res.text ?? '').toLowerCase();
      const isUnknownOrder =
        errCode === -2011 ||
        errCode === -2013 ||
        errMsg.includes('unknown order') ||
        errMsg.includes('order does not exist');

      if (isUnknownOrder) {
        // In Binance Futures/Portfolio Margin, STOP_MARKET / TAKE_PROFIT_MARKET live on the Algo Order API
        // keyed by algoId / clientAlgoId — try cancelling there before assuming already closed.
        if (effectiveMarketType === 'FUTURES') {
          try {
            const condCancelRes = await tryCancelBinanceAlgoOrder();
            if (condCancelRes.ok) {
              return {
                ok: true,
                resolvedStatus: 'CANCELED',
                message: `Binance ${marketLabel}条件止盈/止损单 (Algo #${params.exchangeOrderId}) 已撤销。`,
              };
            }
          } catch {
            // Fall through to normal GET reconciliation
          }
        }
        try {
          const checkReq = buildBinanceSignedRequest({
            method: 'GET',
            path: orderPath,
            queryParams: { symbol: normalized.nativeSymbol, orderId: params.exchangeOrderId },
            apiKey,
            apiSecret,
            useTestnet: binanceCfg.useTestnet,
            baseUrlOverride: binanceCfg.baseUrl,
            proxyToken: binanceCfg.proxyToken,
          });
          const checkRes = await sendSignedRequest(checkReq, fetchImpl);
          if (checkRes.ok) {
            const exStatus = String(checkRes.data?.status ?? '').toUpperCase();
            if (exStatus === 'FILLED') {
              return {
                ok: true,
                alreadyClosed: true,
                resolvedStatus: 'FILLED',
                message: `交易所确认委托 #${params.exchangeOrderId} 已成交，已自动更新本地委托状态。`,
              };
            }
            if (
              exStatus === 'CANCELED' ||
              exStatus === 'EXPIRED' ||
              exStatus === 'EXPIRED_IN_MATCH' ||
              exStatus === 'REJECTED'
            ) {
              return {
                ok: true,
                alreadyClosed: true,
                resolvedStatus: exStatus === 'REJECTED' ? 'REJECTED' : 'CANCELED',
                message: `交易所确认委托 #${params.exchangeOrderId} 已结束 (${exStatus})，已自动清理本地陈旧挂单。`,
              };
            }
          } else {
            const checkCode = Number(checkRes.data?.code ?? 0);
            if (checkCode === -2013) {
              return {
                ok: true,
                alreadyClosed: true,
                resolvedStatus: 'CANCELED',
                message: `该委托 #${params.exchangeOrderId} 在交易所已不存在（已撤单或已归档），已自动清理本地挂单。`,
              };
            }
          }
        } catch {
          // Fall through to safe stale cleanup if -2011 explicitly said unknown order
        }
        return {
          ok: true,
          alreadyClosed: true,
          resolvedStatus: 'CANCELED',
          message: `该委托 #${params.exchangeOrderId} 在 Binance 已非挂单状态（已成交或已撤销），已自动清理本地陈旧挂单。`,
        };
      }

      return {
        ok: false,
        message: extractExchangeError(res.data, res.status, 'Binance 撤单失败'),
      };
    }

    if (params.venueId === 'okx') {
      const req = buildOkxSignedRequest({
        method: 'POST',
        requestPath: '/api/v5/trade/cancel-order',
        bodyObj: { instId: normalized.nativeSymbol, ordId: params.exchangeOrderId },
        apiKey: env.OKX_API_KEY!.trim(),
        apiSecret: env.OKX_API_SECRET!.trim(),
        passphrase: env.OKX_PASSPHRASE!.trim(),
        useDemo: env.OKX_USE_DEMO !== 'false',
      });
      const res = await sendSignedRequest(req, fetchImpl);
      const firstRow = Array.isArray(res.data?.data) ? (res.data.data[0] as Record<string, unknown> | undefined) : undefined;
      const sCode = String(firstRow?.sCode ?? '');
      if (res.ok && String(res.data.code) === '0') {
        return { ok: true, resolvedStatus: 'CANCELED', message: `OKX 委托 #${params.exchangeOrderId} 已撤销。` };
      }
      if (sCode === '51400' || sCode === '51401') {
        return {
          ok: true,
          alreadyClosed: true,
          resolvedStatus: 'CANCELED',
          message: `OKX 委托 #${params.exchangeOrderId} 已成交或已撤销，已自动清理本地挂单。`,
        };
      }
      return { ok: false, message: extractExchangeError(res.data, res.status, 'OKX 撤单失败') };
    }

    if (params.venueId === 'bybit') {
      const req = buildBybitSignedRequest({
        method: 'POST',
        path: '/v5/order/cancel',
        bodyObj: {
          category: effectiveMarketType === 'FUTURES' ? 'linear' : 'spot',
          symbol: normalized.nativeSymbol,
          orderId: params.exchangeOrderId,
        },
        apiKey: env.BYBIT_API_KEY!.trim(),
        apiSecret: env.BYBIT_API_SECRET!.trim(),
        useTestnet: env.BYBIT_USE_TESTNET !== 'false',
      });
      const res = await sendSignedRequest(req, fetchImpl);
      return res.ok && Number(res.data.retCode) === 0
        ? { ok: true, message: `Bybit 委托 #${params.exchangeOrderId} 已撤销。` }
        : { ok: false, message: extractExchangeError(res.data, res.status, 'Bybit 撤单失败') };
    }

    if (params.venueId === 'alpaca') {
      const req = buildAlpacaSignedRequest({
        method: 'DELETE',
        path: `/v2/orders/${encodeURIComponent(params.exchangeOrderId)}`,
        apiKey: env.ALPACA_API_KEY!.trim(),
        apiSecret: env.ALPACA_API_SECRET!.trim(),
        usePaper: env.ALPACA_USE_PAPER !== 'false',
      });
      const res = await sendSignedRequest(req, fetchImpl);
      return res.ok
        ? { ok: true, message: `Alpaca 委托 #${params.exchangeOrderId.slice(0, 12)} 已撤销。` }
        : { ok: false, message: extractExchangeError(res.data, res.status, 'Alpaca 撤单失败') };
    }

    return { ok: false, message: '该通道需通过本地券商桥接撤单。' };
  } catch {
    return { ok: false, message: '撤单请求超时或网络异常。' };
  }
}

// ============================================================================
// Binance Algo Order Query & Batch Cancel Helpers
// ============================================================================

export async function queryBinanceAlgoOrder(params: {
  symbol: SymbolId;
  algoId?: string;
  clientAlgoId?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  algoId?: string;
  clientAlgoId?: string;
  algoStatus?: string;
  triggerPrice?: number;
  actualOrderId?: string;
  raw?: Record<string, unknown>;
  message: string;
}> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
  const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
  if (!apiKey || !apiSecret) {
    return { ok: false, message: 'Binance API 凭据未配置。' };
  }
  const resolvedNative = params.symbol.trim().toUpperCase().replace(':PERP', '').replace('/', '');
  const futuresCfg = resolveBinanceFuturesConfig(env);
  const papiCfg = resolveBinancePapiConfig(env);
  const usePapi =
    !futuresCfg.useTestnet && getPreferredBinanceAccountMode(env, apiKey) === 'PORTFOLIO_MARGIN';
  const cfg = usePapi ? papiCfg : futuresCfg;
  const queryPath = usePapi ? '/papi/v1/um/algo/algoOrder' : '/fapi/v1/algoOrder';

  const queryParams: Record<string, string | number> = { symbol: resolvedNative };
  if (params.algoId) queryParams.algoId = params.algoId;
  if (params.clientAlgoId) queryParams.clientAlgoId = params.clientAlgoId;

  try {
    const res = await sendSignedRequest(
      buildBinanceSignedRequest({
        method: 'GET',
        path: queryPath,
        queryParams,
        apiKey,
        apiSecret,
        useTestnet: cfg.useTestnet,
        baseUrlOverride: cfg.baseUrl,
        proxyToken: cfg.proxyToken,
      }),
      fetchImpl
    );
    if (!res.ok) {
      return {
        ok: false,
        message: extractExchangeError(res.data, res.status, '查询 Binance 条件单失败'),
      };
    }
    return {
      ok: true,
      algoId: res.data.algoId !== undefined ? String(res.data.algoId) : undefined,
      clientAlgoId: res.data.clientAlgoId !== undefined ? String(res.data.clientAlgoId) : undefined,
      algoStatus: res.data.algoStatus !== undefined ? String(res.data.algoStatus) : undefined,
      triggerPrice: Number(res.data.triggerPrice ?? res.data.stopPrice ?? 0) || undefined,
      actualOrderId: res.data.actualOrderId !== undefined ? String(res.data.actualOrderId) : undefined,
      raw: res.data,
      message: '查询成功',
    };
  } catch {
    return { ok: false, message: '查询 Binance 条件单超时或网络异常。' };
  }
}

export async function cancelAllBinanceAlgoOrders(params: {
  symbol: SymbolId;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; message: string }> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const status = evaluateExecutionStatus(env);
  if (!status.liveTradingArmed || !status.venues.binance.configured) {
    return { ok: false, message: '实盘总开关未开启或 Binance 未配置。' };
  }
  const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
  const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
  const resolvedNative = params.symbol.trim().toUpperCase().replace(':PERP', '').replace('/', '');
  const futuresCfg = resolveBinanceFuturesConfig(env);
  const papiCfg = resolveBinancePapiConfig(env);
  const usePapi =
    !futuresCfg.useTestnet && getPreferredBinanceAccountMode(env, apiKey) === 'PORTFOLIO_MARGIN';
  const cfg = usePapi ? papiCfg : futuresCfg;
  const cancelAllPath = usePapi ? '/papi/v1/um/algo/allOpenOrders' : '/fapi/v1/algoOpenOrders';
  try {
    const res = await sendSignedRequest(
      buildBinanceSignedRequest({
        method: 'DELETE',
        path: cancelAllPath,
        queryParams: { symbol: resolvedNative },
        apiKey,
        apiSecret,
        useTestnet: cfg.useTestnet,
        baseUrlOverride: cfg.baseUrl,
        proxyToken: cfg.proxyToken,
      }),
      fetchImpl
    );
    return res.ok
      ? { ok: true, message: `已批量撤销 ${resolvedNative} 的全部条件保护单。` }
      : { ok: false, message: extractExchangeError(res.data, res.status, '批量撤销条件保护单失败') };
  } catch {
    return { ok: false, message: '批量撤销条件保护单超时或网络异常。' };
  }
}

// ============================================================================
// Standalone Protective Conditional TP/SL Submission (Binance Algo Order API)
// ============================================================================

export interface StandaloneProtectParams {
  venueId: ExchangeId;
  symbol: SymbolId;
  positionSide: 'LONG' | 'SHORT';
  quantity: number;
  markPrice: number;
  stopLossPrice?: number;
  takeProfitPrice?: number;
  closePosition?: boolean;
  planId?: string;
  planStorePath?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface StandaloneProtectResult {
  ok: boolean;
  venueId: ExchangeId;
  symbol: SymbolId;
  nativeSymbol?: string;
  planId?: string;
  stopLossOrderId?: string;
  takeProfitOrderId?: string;
  protectiveLegs?: ProtectiveOrderLeg[];
  protectionVerified?: boolean;
  lifecycleState?: OrderLifecycleState;
  warnings?: string[];
  message: string;
}

export async function submitStandaloneProtectiveTpSl(
  params: StandaloneProtectParams
): Promise<StandaloneProtectResult> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const status = evaluateExecutionStatus(env);
  const info = status.venues[params.venueId];

  const sl =
    typeof params.stopLossPrice === 'number' && Number.isFinite(params.stopLossPrice) && params.stopLossPrice > 0
      ? params.stopLossPrice
      : undefined;
  const tp =
    typeof params.takeProfitPrice === 'number' && Number.isFinite(params.takeProfitPrice) && params.takeProfitPrice > 0
      ? params.takeProfitPrice
      : undefined;

  if (sl === undefined && tp === undefined) {
    return {
      ok: false,
      venueId: params.venueId,
      symbol: params.symbol,
      message: '请至少填写一个有效的止损触发价 (SL) 或止盈触发价 (TP)。',
    };
  }
  if (!Number.isFinite(params.markPrice) || params.markPrice <= 0) {
    return {
      ok: false,
      venueId: params.venueId,
      symbol: params.symbol,
      message: '缺少有效的当前参考市价，无法校验保护单触发方向。',
    };
  }
  if (!params.closePosition && (!Number.isFinite(params.quantity) || params.quantity <= 0)) {
    return {
      ok: false,
      venueId: params.venueId,
      symbol: params.symbol,
      message: '保护单数量必须大于 0（为防止误反向开仓，已拦截零数量保护单）。',
    };
  }

  // Strict directional guardrail: prevent immediate market trigger!
  if (params.positionSide === 'LONG') {
    if (sl !== undefined && sl >= params.markPrice * 0.9995) {
      return {
        ok: false,
        venueId: params.venueId,
        symbol: params.symbol,
        message: `多头止损触发价 (${sl}) 必须严格低于当前市价 (${params.markPrice})，否则会立刻市价平仓！`,
      };
    }
    if (tp !== undefined && tp <= params.markPrice * 1.0005) {
      return {
        ok: false,
        venueId: params.venueId,
        symbol: params.symbol,
        message: `多头止盈触发价 (${tp}) 必须严格高于当前市价 (${params.markPrice})。`,
      };
    }
  } else {
    if (sl !== undefined && sl <= params.markPrice * 1.0005) {
      return {
        ok: false,
        venueId: params.venueId,
        symbol: params.symbol,
        message: `空头止损触发价 (${sl}) 必须严格高于当前市价 (${params.markPrice})，否则会立刻市价平仓！`,
      };
    }
    if (tp !== undefined && tp >= params.markPrice * 0.9995) {
      return {
        ok: false,
        venueId: params.venueId,
        symbol: params.symbol,
        message: `空头止盈触发价 (${tp}) 必须严格低于当前市价 (${params.markPrice})。`,
      };
    }
  }

  if (!status.liveTradingArmed || !info?.configured) {
    return {
      ok: false,
      venueId: params.venueId,
      symbol: params.symbol,
      message: '实盘总开关未开启或交易所 API 未配置，无法发送条件保护单。',
    };
  }
  if (params.venueId !== 'binance') {
    return {
      ok: false,
      venueId: params.venueId,
      symbol: params.symbol,
      message: `通道 ${params.venueId} 暂不支持独立补挂条件止盈止损，请在交易所 App 设置。`,
    };
  }

  const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
  const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
  const resolvedNative = params.symbol
    .trim()
    .toUpperCase()
    .replace(':PERP', '')
    .replace('/', '');
  const futuresCfg = resolveBinanceFuturesConfig(env);
  const papiCfg = resolveBinancePapiConfig(env);
  const preferredMode = getPreferredBinanceAccountMode(env, apiKey);
  const usePapi = !futuresCfg.useTestnet && preferredMode === 'PORTFOLIO_MARGIN';
  const activeCfg = usePapi ? papiCfg : futuresCfg;
  const algoOrderPath = usePapi ? '/papi/v1/um/algo/order' : '/fapi/v1/algoOrder';
  const algoQueryPath = usePapi ? '/papi/v1/um/algo/algoOrder' : '/fapi/v1/algoOrder';

  const meta = getSymbolMeta(params.symbol);
  const symFilters = await fetchBinanceSymbolFilters({
    marketType: 'FUTURES',
    nativeSymbol: resolvedNative,
    baseUrl: futuresCfg.baseUrl,
    proxyToken: futuresCfg.proxyToken,
    useTestnet: futuresCfg.useTestnet,
    fetchImpl,
  });
  const alignedQty = symFilters?.stepSize
    ? quantizeToExchangeStep(params.quantity, symFilters.stepSize, meta.qtyPrecision, 'FLOOR')
    : String(params.quantity);
  const useClosePos = Boolean(params.closePosition || Number(alignedQty) <= 0);
  const closeSide: OrderSide = params.positionSide === 'SHORT' ? 'BUY' : 'SELL';
  const nowSec = Math.floor(Date.now() / 1000);

  const warnings: string[] = [];
  const protectiveLegs: ProtectiveOrderLeg[] = [];
  let stopLossOrderId: string | undefined;
  let takeProfitOrderId: string | undefined;

  const sendCond = async (
    kind: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET',
    triggerPx: number
  ): Promise<ProtectiveOrderLeg> => {
    const legKind: 'STOP_LOSS' | 'TAKE_PROFIT' =
      kind === 'STOP_MARKET' ? 'STOP_LOSS' : 'TAKE_PROFIT';
    const clientAlgoId = generateClientAlgoId({
      planId: params.planId,
      kind: kind === 'STOP_MARKET' ? 'SL' : 'TP',
      symbol: resolvedNative,
    });
    const alignedTriggerPrice = quantizeToExchangeStep(
      triggerPx,
      symFilters?.tickSize,
      meta.precision,
      'ROUND'
    );

    if (!useClosePos && symFilters?.minQty && Number(alignedQty) < Number(symFilters.minQty)) {
      const errMsg = `补挂数量 ${alignedQty} 低于 minQty (${symFilters.minQty})，可勾选「整仓平仓 (closePosition)」模式`;
      warnings.push(`${kind === 'STOP_MARKET' ? '止损单' : '止盈单'}失败：${errMsg}`);
      return {
        kind: legKind,
        orderType: kind,
        clientAlgoId,
        triggerPrice: Number(alignedTriggerPrice),
        quantity: Number(alignedQty),
        workingType: 'MARK_PRICE',
        reduceOnly: true,
        status: 'FAILED',
        verifiedOnExchange: false,
        errorCode: 'MIN_QTY',
        errorMessage: errMsg,
        updatedAt: nowSec,
      };
    }

    const baseQuery = buildBinanceAlgoOrderPayload({
      nativeSymbol: resolvedNative,
      side: closeSide,
      type: kind,
      triggerPrice: alignedTriggerPrice,
      quantity: useClosePos ? undefined : alignedQty,
      closePosition: useClosePos,
      workingType: 'MARK_PRICE',
      clientAlgoId,
    });

    let res: {
      ok: boolean;
      status: number;
      data: Record<string, unknown>;
      text: string;
      serverHeader?: string;
    } | null = null;
    let usedHedgeSide: 'LONG' | 'SHORT' | undefined;

    try {
      res = await sendSignedRequest(
        buildBinanceSignedRequest({
          method: 'POST',
          path: algoOrderPath,
          queryParams: baseQuery,
          apiKey,
          apiSecret,
          useTestnet: activeCfg.useTestnet,
          baseUrlOverride: activeCfg.baseUrl,
          proxyToken: activeCfg.proxyToken,
        }),
        fetchImpl
      );
    } catch {
      // Timeout-first reconciliation query by clientAlgoId before declaring failure
      try {
        const lookupRes = await sendSignedRequest(
          buildBinanceSignedRequest({
            method: 'GET',
            path: algoQueryPath,
            queryParams: { symbol: resolvedNative, clientAlgoId },
            apiKey,
            apiSecret,
            useTestnet: activeCfg.useTestnet,
            baseUrlOverride: activeCfg.baseUrl,
            proxyToken: activeCfg.proxyToken,
          }),
          fetchImpl
        );
        if (lookupRes.ok && (lookupRes.data.algoId !== undefined || lookupRes.data.algoStatus !== undefined)) {
          res = lookupRes;
        }
      } catch {
        // Unconfirmed network failure
      }
      if (!res) {
        const errMsg = '补挂保护单请求超时且查询未确认，请先刷新挂单确认';
        warnings.push(`${kind === 'STOP_MARKET' ? '止损单' : '止盈单'}失败：${errMsg}`);
        return {
          kind: legKind,
          orderType: kind,
          clientAlgoId,
          triggerPrice: Number(alignedTriggerPrice),
          quantity: useClosePos ? undefined : Number(alignedQty),
          closePosition: useClosePos,
          workingType: 'MARK_PRICE',
          reduceOnly: !useClosePos ? true : undefined,
          status: 'FAILED',
          verifiedOnExchange: false,
          errorCode: 'TIMEOUT_UNCONFIRMED',
          errorMessage: errMsg,
          updatedAt: nowSec,
        };
      }
    }

    // Retry ONCE with explicit positionSide in Hedge Mode (-4061)
    if (!res.ok && Number(res.data?.code) === -4061) {
      usedHedgeSide = params.positionSide;
      const hedgeQuery = buildBinanceAlgoOrderPayload({
        nativeSymbol: resolvedNative,
        side: closeSide,
        type: kind,
        triggerPrice: alignedTriggerPrice,
        quantity: useClosePos ? undefined : alignedQty,
        closePosition: useClosePos,
        hedgePositionSide: params.positionSide,
        workingType: 'MARK_PRICE',
        clientAlgoId,
      });
      res = await sendSignedRequest(
        buildBinanceSignedRequest({
          method: 'POST',
          path: algoOrderPath,
          queryParams: hedgeQuery,
          apiKey,
          apiSecret,
          useTestnet: activeCfg.useTestnet,
          baseUrlOverride: activeCfg.baseUrl,
          proxyToken: activeCfg.proxyToken,
        }),
        fetchImpl
      );
    }

    if (!res.ok) {
      const exCode = res.data?.code !== undefined ? Number(res.data.code) : undefined;
      const errMsg = extractExchangeError(res.data, res.status, '交易所拒单');
      recordProtectionOutcome({
        ok: false,
        isEndpointOutage: isProtectionEndpointOutageError({
          httpStatus: res.status,
          errorCode: exCode,
          message: errMsg,
        }),
        httpStatus: res.status,
        errorCode: exCode ?? res.status,
        errorMessage: errMsg,
      });
      warnings.push(`${kind === 'STOP_MARKET' ? '止损单' : '止盈单'}失败：${errMsg}`);
      return {
        id: clientAlgoId,
        kind: legKind,
        orderType: kind,
        clientAlgoId,
        triggerPrice: Number(alignedTriggerPrice),
        quantity: useClosePos ? undefined : Number(alignedQty),
        closePosition: useClosePos,
        workingType: 'MARK_PRICE',
        positionSide: usedHedgeSide,
        reduceOnly: !usedHedgeSide && !useClosePos ? true : undefined,
        status: 'FAILED',
        verifiedOnExchange: false,
        httpStatus: res.status,
        errorCode: exCode ?? res.status,
        errorMessage: errMsg,
        updatedAt: nowSec,
      };
    }

    const confirmedId = String(res.data.algoId ?? res.data.strategyId ?? res.data.orderId ?? '');
    const algoStatus = String(res.data.algoStatus ?? res.data.status ?? 'NEW').toUpperCase();
    recordProtectionOutcome({ ok: true });
    const resolvedClientAlgoId = String(res.data.clientAlgoId ?? clientAlgoId);
    return {
      id: confirmedId || resolvedClientAlgoId,
      kind: legKind,
      orderType: kind,
      algoId: confirmedId || undefined,
      clientAlgoId: resolvedClientAlgoId,
      triggerPrice: Number(alignedTriggerPrice),
      quantity: useClosePos ? undefined : Number(alignedQty),
      closePosition: useClosePos,
      workingType: 'MARK_PRICE',
      positionSide: usedHedgeSide,
      reduceOnly: !usedHedgeSide && !useClosePos ? true : undefined,
      status: 'VERIFIED_ACTIVE',
      exchangeStatus: algoStatus,
      verifiedOnExchange: Boolean(confirmedId),
      verifiedAt: nowSec,
      updatedAt: nowSec,
    };
  };

  if (sl !== undefined) {
    const slLeg = await sendCond('STOP_MARKET', sl);
    protectiveLegs.push(slLeg);
    if (slLeg.verifiedOnExchange && slLeg.algoId) {
      stopLossOrderId = slLeg.algoId;
    }
  }
  if (tp !== undefined) {
    const tpLeg = await sendCond('TAKE_PROFIT_MARKET', tp);
    protectiveLegs.push(tpLeg);
    if (tpLeg.verifiedOnExchange && tpLeg.algoId) {
      takeProfitOrderId = tpLeg.algoId;
    }
  }

  let updatedLifecycleState: OrderLifecycleState | undefined;
  if (params.planId) {
    const existingPlan = getOrderPlanById(params.planId, params.planStorePath);
    if (existingPlan) {
      const mergedLegs = [
        ...existingPlan.protectiveLegs.filter((p) => p.status !== 'FAILED'),
        ...protectiveLegs,
      ];
      const computed = computeOrderPlanLifecycle({
        entryLegs: existingPlan.entryLegs,
        protectiveLegs: mergedLegs,
        plannedStopLoss: sl ?? existingPlan.plannedStopLoss,
        plannedTakeProfit: tp ?? existingPlan.plannedTakeProfit,
        actualPositionQty: params.quantity,
      });
      updatedLifecycleState = computed.lifecycleState;
      upsertOrderPlan(
        {
          ...existingPlan,
          plannedStopLoss: sl ?? existingPlan.plannedStopLoss,
          plannedTakeProfit: tp ?? existingPlan.plannedTakeProfit,
          protectiveLegs: mergedLegs,
          protectedSlQuantity: computed.protectedSlQuantity,
          protectedTpQuantity: computed.protectedTpQuantity,
          protectionCoveragePct: computed.protectionCoveragePct,
          lifecycleState: computed.lifecycleState,
          updatedAt: nowSec,
        },
        params.planStorePath
      );
    }
  }

  const allRequestedSucceeded =
    (sl === undefined || Boolean(stopLossOrderId)) &&
    (tp === undefined || Boolean(takeProfitOrderId));
  const ok = Boolean(stopLossOrderId || takeProfitOrderId);
  const parts = [
    stopLossOrderId ? `SL 触发价 ${sl} (Algo #${stopLossOrderId})` : null,
    takeProfitOrderId ? `TP 触发价 ${tp} (Algo #${takeProfitOrderId})` : null,
  ].filter(Boolean);

  return {
    ok,
    venueId: params.venueId,
    symbol: params.symbol,
    nativeSymbol: resolvedNative,
    planId: params.planId,
    stopLossOrderId,
    takeProfitOrderId,
    protectiveLegs,
    protectionVerified: allRequestedSucceeded,
    lifecycleState: updatedLifecycleState ?? (allRequestedSucceeded ? 'PROTECTED' : ok ? 'PARTIALLY_PROTECTED' : 'PROTECTION_FAILED'),
    warnings: warnings.length > 0 ? warnings : undefined,
    message: ok
      ? `已为 ${params.symbol} 成功挂出交易所 Algo 条件保护单：${parts.join(' · ')}${warnings.length > 0 ? `（警告：${warnings.join('；')}）` : ''}`
      : warnings.join('；') || '条件保护单提交失败。',
  };
}

// ============================================================================
// Server-Side Internal Wallet Transfer (Binance Universal Transfer SAPI)
// ============================================================================

export interface ExecuteWalletTransferParams {
  venueId: ExchangeId;
  direction: WalletTransferDirection;
  asset: string;
  amount: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export async function executeVenueWalletTransfer(
  params: ExecuteWalletTransferParams
): Promise<WalletTransferResponse> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const normalizedAsset = String(params.asset ?? '').trim().toUpperCase();
  const rawAmount = Number(params.amount);
  const amount = Number.isFinite(rawAmount) ? Number(rawAmount.toFixed(6)) : 0;

  const execStatus = evaluateExecutionStatus(env);
  const venueInfo = execStatus.venues[params.venueId];
  const channel = venueInfo?.environment === 'MAINNET' ? 'LIVE_API' : 'TESTNET_API';

  if (!VALID_TRANSFER_DIRECTIONS.has(params.direction)) {
    return {
      ok: false,
      venueId: params.venueId,
      direction: params.direction,
      asset: normalizedAsset,
      amount,
      executionChannel: channel,
      status: 'FAILED',
      message: '不支持的划转方向，仅支持现货、U本位合约与资金账户之间互转。',
    };
  }
  if (!TRANSFER_ASSET_RE.test(normalizedAsset)) {
    return {
      ok: false,
      venueId: params.venueId,
      direction: params.direction,
      asset: normalizedAsset,
      amount,
      executionChannel: channel,
      status: 'FAILED',
      message: '无效的划转币种代码，请使用标准币种（如 USDT、USDC、BNB、BTC）。',
    };
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      ok: false,
      venueId: params.venueId,
      direction: params.direction,
      asset: normalizedAsset,
      amount: 0,
      executionChannel: channel,
      status: 'FAILED',
      message: '划转数量必须为大于 0 的有效数字。',
    };
  }

  if (params.venueId !== 'binance') {
    return {
      ok: false,
      venueId: params.venueId,
      direction: params.direction,
      asset: normalizedAsset,
      amount,
      executionChannel: channel,
      status: 'FAILED',
      message: `当前实盘一键划转已接入 Binance 万向划转接口；${params.venueId.toUpperCase()} 通道请暂在交易所客户端划转后点击刷新余额。`,
    };
  }

  if (!execStatus.liveTradingArmed) {
    return {
      ok: false,
      venueId: params.venueId,
      direction: params.direction,
      asset: normalizedAsset,
      amount,
      executionChannel: channel,
      status: 'FAILED',
      missingEnvVars: ['LIVE_TRADING_ENABLED'],
      message:
        '服务端实盘操作总开关未启用：请在 AI Studio Secrets 中设置 LIVE_TRADING_ENABLED=true 后再执行实盘资金划转。',
    };
  }

  if (!venueInfo.configured) {
    return {
      ok: false,
      venueId: params.venueId,
      direction: params.direction,
      asset: normalizedAsset,
      amount,
      executionChannel: channel,
      status: 'FAILED',
      missingEnvVars: venueInfo.missingEnvVars,
      message: `Binance API 凭据尚未配置：请在 Secrets 中设置 ${venueInfo.missingEnvVars.join('、')}。`,
    };
  }

  const binanceCfg = resolveBinanceConfig(env);
  if (binanceCfg.environment !== 'MAINNET') {
    return {
      ok: false,
      venueId: params.venueId,
      direction: params.direction,
      asset: normalizedAsset,
      amount,
      executionChannel: 'TESTNET_API',
      status: 'FAILED',
      message:
        'Binance 现货测试网 (Testnet) 不提供 /sapi/v1/asset/transfer 万向划转接口；主网实盘账户（BINANCE_USE_TESTNET=false）可直接划转，或切换至「模拟账户」体验即时划转。',
    };
  }

  try {
    const req = buildBinanceSignedRequest({
      method: 'POST',
      path: '/sapi/v1/asset/transfer',
      queryParams: {
        type: params.direction,
        asset: normalizedAsset,
        amount: String(amount),
      },
      apiKey: sanitizeSecret(env.BINANCE_API_KEY),
      apiSecret: sanitizeSecret(env.BINANCE_API_SECRET),
      useTestnet: false,
      baseUrlOverride: binanceCfg.baseUrl,
      proxyToken: binanceCfg.proxyToken,
    });

    const res = await sendSignedRequest(req, fetchImpl);
    if (!res.ok) {
      const code = res.data.code !== undefined ? Number(res.data.code) : null;
      const rawMsg = String(res.data.msg ?? '').toLowerCase();
      const hint =
        code === -2015 || res.status === 401 || res.status === 403
          ? '（请在币安 API 管理中勾选「允许万向划转 (Permits Universal Transfer)」，并确认出口 IP 在白名单内或固定 IP 反代已放行 /sapi/v1/asset/transfer）'
          : rawMsg.includes('insufficient') || code === -3041 || code === -2010
            ? '（源账户可用余额不足：请确认资金不在挂单冻结或活期理财中，并调小划转金额）'
            : '';
      return {
        ok: false,
        venueId: params.venueId,
        direction: params.direction,
        asset: normalizedAsset,
        amount,
        executionChannel: 'LIVE_API',
        status: 'FAILED',
        message: `${extractExchangeError(res.data, res.status, 'Binance 万向划转被拒绝')}${hint}`,
      };
    }

    const tranId = res.data.tranId !== undefined ? String(res.data.tranId) : undefined;
    const meta = TRANSFER_DIRECTION_META[params.direction];
    return {
      ok: true,
      venueId: params.venueId,
      direction: params.direction,
      asset: normalizedAsset,
      amount,
      executionChannel: 'LIVE_API',
      status: 'CONFIRMED',
      tranId,
      message: `[Binance 实盘划转成功] ${meta.shortLabel} ${amount} ${normalizedAsset}${tranId ? ` · 流水号 #${tranId}` : ''}`,
    };
  } catch (err) {
    const reason = err instanceof Error && err.name === 'AbortError' ? '请求超时 (8s)' : '网络异常';
    return {
      ok: false,
      venueId: params.venueId,
      direction: params.direction,
      asset: normalizedAsset,
      amount,
      executionChannel: 'LIVE_API',
      status: 'FAILED',
      message: `Binance 万向划转请求失败：${reason}，请刷新账户余额确认状态后重试。`,
    };
  }
}

const binanceTransferHistoryCache = new Map<
  string,
  { expiresAt: number; payload: { ok: boolean; records: WalletTransferRecord[]; message?: string } }
>();

function extractAssetTransferEvents(
  records: WalletTransferRecord[],
  assetUpper: string
): PositionTransferEvent[] {
  const out: PositionTransferEvent[] = [];
  for (const r of records) {
    if (r.status !== 'CONFIRMED') continue;
    if ((r.asset ?? '').trim().toUpperCase() !== assetUpper) continue;
    if (!Number.isFinite(r.amount) || r.amount <= 0 || !Number.isFinite(r.timestamp)) continue;
    const isOut =
      r.direction === 'MAIN_FUNDING' ||
      r.direction === 'MAIN_PORTFOLIO_MARGIN' ||
      r.direction === 'MAIN_UMFUTURE';
    const isIn =
      r.direction === 'FUNDING_MAIN' ||
      r.direction === 'PORTFOLIO_MARGIN_MAIN' ||
      r.direction === 'UMFUTURE_MAIN';
    if (!isOut && !isIn) continue;
    out.push({
      id: r.id,
      timestamp: r.timestamp,
      direction: isOut ? 'OUT' : 'IN',
      amount: r.amount,
    });
  }
  return out;
}

export async function fetchVenueTransferHistory(
  venueId: ExchangeId,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
  bypassCache = false
): Promise<{ ok: boolean; records: WalletTransferRecord[]; message?: string }> {
  const execStatus = evaluateExecutionStatus(env);
  const info = execStatus.venues[venueId];
  if (venueId !== 'binance' || !info?.configured) {
    return { ok: false, records: [], message: '当前通道未配置实盘划转历史查询。' };
  }
  const binanceCfg = resolveBinanceConfig(env);
  if (binanceCfg.environment !== 'MAINNET') {
    return { ok: true, records: [], message: '测试网暂不提供万向划转历史记录。' };
  }

  const useCache = fetchImpl === fetch && !bypassCache;
  const cacheKey = `${venueId}:${binanceCfg.environment}`;
  if (useCache) {
    const hit = binanceTransferHistoryCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.payload;
    }
  }

  const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
  const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
  const directions: WalletTransferDirection[] = [
    'MAIN_PORTFOLIO_MARGIN',
    'PORTFOLIO_MARGIN_MAIN',
    'MAIN_UMFUTURE',
    'UMFUTURE_MAIN',
    'MAIN_FUNDING',
    'FUNDING_MAIN',
  ];
  // Query up to 175 days (within Binance's 6-month Universal Transfer history limit) with size=100
  const startTimeMs = Date.now() - 175 * 24 * 60 * 60 * 1000;

  try {
    const settled = await Promise.allSettled(
      directions.map((dir) =>
        sendSignedRequest(
          buildBinanceSignedRequest({
            method: 'GET',
            path: '/sapi/v1/asset/transfer',
            queryParams: { type: dir, size: 100, startTime: startTimeMs },
            apiKey,
            apiSecret,
            useTestnet: false,
            baseUrlOverride: binanceCfg.baseUrl,
            proxyToken: binanceCfg.proxyToken,
          }),
          fetchImpl
        )
      )
    );

    const records: WalletTransferRecord[] = [];
    const seenTranIds = new Set<string>();
    for (let i = 0; i < directions.length; i++) {
      const dir = directions[i];
      const item = settled[i];
      if (item.status !== 'fulfilled' || !item.value.ok) continue;
      const rows = Array.isArray(item.value.data.rows)
        ? (item.value.data.rows as Array<Record<string, unknown>>)
        : [];
      for (const row of rows) {
        const tranId = row.tranId !== undefined ? String(row.tranId) : `${dir}_${row.timestamp ?? Date.now()}`;
        const dedupeKey = `${dir}:${tranId}`;
        if (seenTranIds.has(dedupeKey)) continue;
        seenTranIds.add(dedupeKey);
        const rawStatus = String(row.status ?? 'CONFIRMED').toUpperCase();
        const status: WalletTransferRecord['status'] =
          rawStatus === 'CONFIRMED'
            ? 'CONFIRMED'
            : rawStatus === 'FAILED'
              ? 'FAILED'
              : 'PENDING';
        const tsMs = Number(row.timestamp ?? Date.now());
        records.push({
          id: `bn_tr_${tranId}`,
          venueId: 'binance',
          direction: dir,
          asset: String(row.asset ?? 'USDT').toUpperCase(),
          amount: Number(row.amount ?? 0),
          status,
          executionChannel: 'LIVE_API',
          timestamp: Number.isFinite(tsMs) ? Math.floor(tsMs / 1000) : Math.floor(Date.now() / 1000),
          tranId,
        });
      }
    }

    records.sort((a, b) => b.timestamp - a.timestamp);
    const result = { ok: true, records: records.slice(0, 300) };
    if (useCache) {
      binanceTransferHistoryCache.set(cacheKey, { expiresAt: Date.now() + 60_000, payload: result });
    }
    return result;
  } catch {
    return { ok: false, records: [], message: '拉取 Binance 划转历史失败。' };
  }
}

const binancePnlLedgerCache = new Map<
  string,
  { expiresAt: number; payload: UnifiedPnlLedgerPayload }
>();

const CURATED_BINANCE_SPOT_PROBE_ASSETS = [
  'GOOGLB',
  'SOXLB',
  'AAPLB',
  'TSLAB',
  'NVDAB',
  'AVGOB',
  'MSFTB',
  'AMZNB',
  'METAB',
  'AMDB',
  'TSMB',
  'PLTRB',
  'MUB',
  'SPCXB',
  'COINB',
  'MSTRB',
  'BTC',
  'ETH',
  'SOL',
  'BNB',
  'PEPE',
  'DOGE',
  'XRP',
  'SUI',
];

interface CachedExternalFlowsData {
  coverageDays: number;
  walletBalances: RawWalletBalanceEntry[];
  fundingAssets: FundingAssetHoldingItem[];
  records: ExternalCapitalFlowRecord[];
  channelStatuses: ExternalFlowChannelStatus[];
}

const binanceExternalFlowCache = new Map<string, { expiresAt: number; data: CachedExternalFlowsData }>();

function parseBinanceTimestampSec(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e11 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum > 1e11 ? Math.floor(asNum / 1000) : Math.floor(asNum);
    }
    // Binance withdraw applyTime format: "2026-11-15 10:20:30" (UTC)
    const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed / 1000);
    }
  }
  return 0;
}

async function fetchBinanceExternalCapitalFlowsAndWallets(params: {
  apiKey: string;
  apiSecret: string;
  binanceCfg: ReturnType<typeof resolveBinanceConfig>;
  priceMap: Map<string, number>;
  bypassCache?: boolean;
  fetchImpl: typeof fetch;
}): Promise<CachedExternalFlowsData> {
  const COVERAGE_DAYS = 356;
  const useCache = params.fetchImpl === fetch && !params.bypassCache;
  const cacheKey = `${params.binanceCfg.environment}:${COVERAGE_DAYS}`;
  if (useCache) {
    const hit = binanceExternalFlowCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.data;
    }
  }

  const nowMs = Date.now();
  const walletBalances: RawWalletBalanceEntry[] = [];
  const fundingAssets: FundingAssetHoldingItem[] = [];
  const records: ExternalCapitalFlowRecord[] = [];
  const channelStatuses: ExternalFlowChannelStatus[] = [];

  const priceAssetUsdAt = async (assetRaw: string, tsSec: number): Promise<number> => {
    const upper = assetRaw.trim().toUpperCase();
    if (!upper) return 0;
    if (STABLECOIN_ASSETS.has(upper) || upper === 'USD') return 1;
    if (tsSec > 0) {
      const histPx = await lookupBinanceHistoricalUsdPrice({
        asset: upper,
        tsSec,
        priceMap: params.priceMap,
        baseUrl: params.binanceCfg.baseUrl,
        proxyToken: params.binanceCfg.proxyToken,
        fetchImpl: params.fetchImpl,
      });
      if (histPx > 0) return histPx;
    }
    return (
      params.priceMap.get(`${upper}USDT`) ??
      params.priceMap.get(`${upper}USDC`) ??
      params.priceMap.get(`${upper}FDUSD`) ??
      0
    );
  };

  const sapiGet = (
    path:
      | '/sapi/v1/asset/wallet/balance'
      | '/sapi/v1/capital/deposit/hisrec'
      | '/sapi/v1/capital/withdraw/history'
      | '/sapi/v1/c2c/orderMatch/listUserOrderHistory'
      | '/sapi/v1/fiat/orders'
      | '/sapi/v1/fiat/payments'
      | '/sapi/v1/pay/transactions',
    queryParams: Record<string, string | number>
  ) =>
    sendSignedRequest(
      buildBinanceSignedRequest({
        method: 'GET',
        path,
        queryParams,
        apiKey: params.apiKey,
        apiSecret: params.apiSecret,
        useTestnet: false,
        baseUrlOverride: params.binanceCfg.baseUrl,
        proxyToken: params.binanceCfg.proxyToken,
      }),
      params.fetchImpl
    );

  // 1. All-Wallet Summary & Funding Wallet Assets
  const [walletRes, fundingRes] = await Promise.allSettled([
    sapiGet('/sapi/v1/asset/wallet/balance', { quoteAsset: 'USDT' }),
    sendSignedRequest(
      buildBinanceSignedRequest({
        method: 'POST',
        path: '/sapi/v1/asset/get-funding-asset',
        queryParams: { needBtcValuation: 'true' },
        apiKey: params.apiKey,
        apiSecret: params.apiSecret,
        useTestnet: false,
        baseUrlOverride: params.binanceCfg.baseUrl,
        proxyToken: params.binanceCfg.proxyToken,
      }),
      params.fetchImpl
    ),
  ]);

  if (walletRes.status === 'fulfilled' && walletRes.value.ok) {
    try {
      const arr = JSON.parse(walletRes.value.text) as unknown;
      if (Array.isArray(arr)) {
        for (const item of arr as Array<Record<string, unknown>>) {
          const walletName = String(item.walletName ?? '').trim();
          const balanceUsd = Number(item.balance ?? 0);
          if (walletName && Number.isFinite(balanceUsd)) {
            walletBalances.push({
              walletName,
              balanceUsd,
              activate: Boolean(item.activate),
            });
          }
        }
      }
      channelStatuses.push({
        channel: 'WALLET_BALANCE',
        label: '全钱包余额',
        ok: true,
        recordCount: walletBalances.filter((w) => w.balanceUsd > 0.005).length,
      });
    } catch {
      channelStatuses.push({
        channel: 'WALLET_BALANCE',
        label: '全钱包余额',
        ok: false,
        recordCount: 0,
        errorNote: '返回解析失败',
      });
    }
  } else {
    channelStatuses.push({
      channel: 'WALLET_BALANCE',
      label: '全钱包余额',
      ok: false,
      recordCount: 0,
      errorNote:
        walletRes.status === 'fulfilled'
          ? `HTTP ${walletRes.value.status}`
          : '请求失败',
    });
  }

  if (fundingRes.status === 'fulfilled' && fundingRes.value.ok) {
    try {
      const arr = JSON.parse(fundingRes.value.text) as unknown;
      const btcPx = params.priceMap.get('BTCUSDT') ?? 0;
      if (Array.isArray(arr)) {
        for (const item of arr as Array<Record<string, unknown>>) {
          const asset = String(item.asset ?? '').trim().toUpperCase();
          const amount =
            Number(item.free ?? 0) + Number(item.locked ?? 0) + Number(item.freeze ?? 0);
          if (!asset || !Number.isFinite(amount) || amount <= 1e-8) continue;
          const btcVal = Number(item.btcValuation ?? 0);
          let usdValue = 0;
          if (STABLECOIN_ASSETS.has(asset)) {
            usdValue = amount;
          } else {
            const directPx =
              params.priceMap.get(`${asset}USDT`) ??
              params.priceMap.get(`${asset}USDC`) ??
              params.priceMap.get(`${asset}FDUSD`) ??
              0;
            if (directPx > 0) {
              usdValue = amount * directPx;
            } else if (Number.isFinite(btcVal) && btcVal > 0 && btcPx > 0) {
              usdValue = btcVal * btcPx;
            }
          }
          fundingAssets.push({
            asset,
            amount: Number(amount.toFixed(8)),
            usdValue: Number(usdValue.toFixed(2)),
          });
        }
      }
      channelStatuses.push({
        channel: 'FUNDING_ASSET',
        label: '资金钱包持仓',
        ok: true,
        recordCount: fundingAssets.length,
      });
    } catch {
      channelStatuses.push({
        channel: 'FUNDING_ASSET',
        label: '资金钱包持仓',
        ok: false,
        recordCount: 0,
        errorNote: '返回解析失败',
      });
    }
  } else {
    channelStatuses.push({
      channel: 'FUNDING_ASSET',
      label: '资金钱包持仓',
      ok: false,
      recordCount: 0,
      errorNote:
        fundingRes.status === 'fulfilled'
          ? `HTTP ${fundingRes.value.status}`
          : '请求失败',
    });
  }

  // 2. On-chain Deposits & Withdrawals (4 x 89-day windows = 356 days)
  const DEP_WIN_MS = 89 * 86_400_000;
  const depWindows = [0, 1, 2, 3].map((i) => ({
    endTime: nowMs - i * DEP_WIN_MS,
    startTime: nowMs - (i + 1) * DEP_WIN_MS,
  }));

  const [depSettled, wdSettled] = await Promise.all([
    Promise.allSettled(
      depWindows.map((w) =>
        sapiGet('/sapi/v1/capital/deposit/hisrec', {
          startTime: w.startTime,
          endTime: w.endTime,
          limit: 1000,
        })
      )
    ),
    Promise.allSettled(
      depWindows.map((w) =>
        sapiGet('/sapi/v1/capital/withdraw/history', {
          startTime: w.startTime,
          endTime: w.endTime,
          limit: 1000,
        })
      )
    ),
  ]);

  let depOkAny = false;
  let depCount = 0;
  let depErrNote: string | undefined;
  for (const item of depSettled) {
    if (item.status === 'fulfilled' && item.value.ok) {
      depOkAny = true;
      try {
        const arr = JSON.parse(item.value.text) as unknown;
        if (!Array.isArray(arr)) continue;
        for (const row of arr as Array<Record<string, unknown>>) {
          const st = Number(row.status ?? -1);
          // 1 = Success, 6 = Credited but cannot withdraw (still credited to balance)
          if (st !== 1 && st !== 6) continue;
          const coin = String(row.coin ?? '').trim().toUpperCase();
          const amt = Number(row.amount ?? 0);
          const tsSec = parseBinanceTimestampSec(row.insertTime ?? row.completeTime);
          if (!coin || !Number.isFinite(amt) || amt <= 0) continue;
          const unitPx = await priceAssetUsdAt(coin, tsSec);
          const usdVal = amt * unitPx;
          if (usdVal <= 0) continue;
          const id = `bn-dep-${String(row.id ?? row.txId ?? `${coin}-${tsSec}-${amt}`)}`;
          records.push({
            id,
            channel: 'DEPOSIT',
            direction: 'INFLOW',
            asset: coin,
            amount: amt,
            usdValue: usdVal,
            timestamp: tsSec,
            note: typeof row.network === 'string' ? `链上充币 (${row.network})` : '链上充币',
          });
          depCount += 1;
        }
      } catch {
        // ignore parse error on individual window
      }
    } else if (!depErrNote) {
      depErrNote =
        item.status === 'fulfilled' ? `HTTP ${item.value.status}` : '请求失败';
    }
  }
  channelStatuses.push({
    channel: 'DEPOSIT',
    label: '链上充币',
    ok: depOkAny,
    recordCount: depCount,
    errorNote: depOkAny ? undefined : depErrNote,
  });

  let wdOkAny = false;
  let wdCount = 0;
  let wdErrNote: string | undefined;
  for (const item of wdSettled) {
    if (item.status === 'fulfilled' && item.value.ok) {
      wdOkAny = true;
      try {
        const arr = JSON.parse(item.value.text) as unknown;
        if (!Array.isArray(arr)) continue;
        for (const row of arr as Array<Record<string, unknown>>) {
          const st = Number(row.status ?? -1);
          // 6 = Completed withdrawal
          if (st !== 6) continue;
          const coin = String(row.coin ?? '').trim().toUpperCase();
          const amt = Number(row.amount ?? 0);
          const tsSec = parseBinanceTimestampSec(row.completeTime ?? row.applyTime);
          if (!coin || !Number.isFinite(amt) || amt <= 0) continue;
          const unitPx = await priceAssetUsdAt(coin, tsSec);
          const usdVal = amt * unitPx;
          if (usdVal <= 0) continue;
          const id = `bn-wd-${String(row.id ?? row.txId ?? `${coin}-${tsSec}-${amt}`)}`;
          records.push({
            id,
            channel: 'WITHDRAW',
            direction: 'OUTFLOW',
            asset: coin,
            amount: amt,
            usdValue: usdVal,
            timestamp: tsSec,
            note: typeof row.network === 'string' ? `链上提币 (${row.network})` : '链上提币',
          });
          wdCount += 1;
        }
      } catch {
        // ignore parse error
      }
    } else if (!wdErrNote) {
      wdErrNote =
        item.status === 'fulfilled' ? `HTTP ${item.value.status}` : '请求失败';
    }
  }
  channelStatuses.push({
    channel: 'WITHDRAW',
    label: '链上提币',
    ok: wdOkAny,
    recordCount: wdCount,
    errorNote: wdOkAny ? undefined : wdErrNote,
  });

  // 3. C2C / P2P Order History (BUY & SELL, 12 x 29-day windows = 348 days in batches)
  const C2C_WIN_MS = 29 * 86_400_000;
  const c2cWinIndexes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let c2cOkAny = false;
  let c2cCount = 0;
  let c2cErrNote: string | undefined;
  let c2cHardBlocked = false;

  for (const tradeType of ['BUY', 'SELL'] as const) {
    if (c2cHardBlocked) break;
    for (let b = 0; b < c2cWinIndexes.length; b += 4) {
      if (c2cHardBlocked) break;
      const batch = c2cWinIndexes.slice(b, b + 4);
      const settled = await Promise.allSettled(
        batch.map((wIdx) =>
          sapiGet('/sapi/v1/c2c/orderMatch/listUserOrderHistory', {
            tradeType,
            startTimestamp: nowMs - (wIdx + 1) * C2C_WIN_MS,
            endTimestamp: nowMs - wIdx * C2C_WIN_MS,
            rows: 100,
            page: 1,
          })
        )
      );
      for (const item of settled) {
        if (item.status === 'fulfilled' && item.value.ok) {
          c2cOkAny = true;
          try {
            const parsed = JSON.parse(item.value.text) as {
              code?: string;
              success?: boolean;
              data?: Array<Record<string, unknown>>;
            };
            const rows = Array.isArray(parsed?.data) ? parsed.data : [];
            for (const row of rows) {
              const statusStr = String(row.orderStatus ?? '').trim().toUpperCase();
              if (statusStr !== 'COMPLETED') continue;
              const asset = String(row.asset ?? '').trim().toUpperCase();
              const amt = Number(row.amount ?? 0);
              const fiat = String(row.fiat ?? '').trim().toUpperCase();
              const totalPrice = Number(row.totalPrice ?? 0);
              const unitFiatPrice = Number(row.unitPrice ?? 0);
              const tsSec = parseBinanceTimestampSec(row.createTime);
              if (!asset || !Number.isFinite(amt) || amt <= 0) continue;
              const unitPx = await priceAssetUsdAt(asset, tsSec);
              const usdVal = amt * unitPx;
              if (usdVal <= 0) continue;
              const orderNo = String(row.orderNumber ?? `${tradeType}-${asset}-${tsSec}-${amt}`);
              records.push({
                id: `bn-c2c-${orderNo}`,
                channel: tradeType === 'BUY' ? 'C2C_BUY' : 'C2C_SELL',
                direction: tradeType === 'BUY' ? 'INFLOW' : 'OUTFLOW',
                asset,
                amount: amt,
                usdValue: usdVal,
                fiatCurrency: fiat || undefined,
                fiatAmount: Number.isFinite(totalPrice) && totalPrice > 0 ? totalPrice : undefined,
                unitFiatPrice:
                  Number.isFinite(unitFiatPrice) && unitFiatPrice > 0 ? unitFiatPrice : undefined,
                timestamp: tsSec,
                note:
                  tradeType === 'BUY'
                    ? `C2C 买币 (${fiat || '法币'})`
                    : `C2C 卖币 (${fiat || '法币'})`,
              });
              c2cCount += 1;
            }
          } catch {
            // ignore parse error
          }
        } else {
          const status = item.status === 'fulfilled' ? item.value.status : 0;
          if (!c2cErrNote) {
            c2cErrNote = status > 0 ? `HTTP ${status}` : '请求失败';
          }
          if (status === 401 || status === 403) {
            c2cHardBlocked = true;
          }
        }
      }
    }
  }
  channelStatuses.push({
    channel: 'C2C',
    label: 'C2C 买卖币',
    ok: c2cOkAny,
    recordCount: c2cCount,
    errorNote: c2cOkAny ? undefined : c2cErrNote,
  });

  // 4. Fiat Orders / Payments & Binance Pay (best-effort parallel; never block core reconciliation)
  const [fiatDepRes, fiatWdRes, fiatBuyRes, fiatSellRes, payRes] = await Promise.allSettled([
    sapiGet('/sapi/v1/fiat/orders', { transactionType: '0', beginTime: nowMs - COVERAGE_DAYS * 86_400_000, rows: 500 }),
    sapiGet('/sapi/v1/fiat/orders', { transactionType: '1', beginTime: nowMs - COVERAGE_DAYS * 86_400_000, rows: 500 }),
    sapiGet('/sapi/v1/fiat/payments', { transactionType: '0', beginTime: nowMs - COVERAGE_DAYS * 86_400_000, rows: 500 }),
    sapiGet('/sapi/v1/fiat/payments', { transactionType: '1', beginTime: nowMs - COVERAGE_DAYS * 86_400_000, rows: 500 }),
    sapiGet('/sapi/v1/pay/transactions', { limit: 100 }),
  ]);

  let fiatOkAny = false;
  let fiatCount = 0;
  const parseFiatPayments = async (
    settled: PromiseSettledResult<Awaited<ReturnType<typeof sendSignedRequest>>>,
    isBuy: boolean
  ) => {
    if (settled.status !== 'fulfilled' || !settled.value.ok) return;
    fiatOkAny = true;
    try {
      const parsed = JSON.parse(settled.value.text) as { data?: Array<Record<string, unknown>> };
      for (const row of Array.isArray(parsed?.data) ? parsed.data : []) {
        const st = String(row.status ?? '').toLowerCase();
        if (st !== 'completed' && st !== 'successful') continue;
        const asset = String(row.cryptoCurrency ?? row.fiatCurrency ?? '').trim().toUpperCase();
        const amt = Number(row.obtainAmount ?? row.indicatedAmount ?? row.amount ?? 0);
        const tsSec = parseBinanceTimestampSec(row.createTime);
        if (!asset || !Number.isFinite(amt) || amt <= 0) continue;
        const unitPx = await priceAssetUsdAt(asset, tsSec);
        const usdVal = amt * unitPx;
        if (usdVal <= 0) continue;
        records.push({
          id: `bn-fiat-${String(row.orderNo ?? `${isBuy ? 'b' : 's'}-${tsSec}-${amt}`)}`,
          channel: isBuy ? 'FIAT_DEPOSIT' : 'FIAT_WITHDRAW',
          direction: isBuy ? 'INFLOW' : 'OUTFLOW',
          asset,
          amount: amt,
          usdValue: usdVal,
          fiatCurrency: typeof row.fiatCurrency === 'string' ? row.fiatCurrency : undefined,
          fiatAmount: Number(row.sourceAmount ?? row.indicatedAmount ?? 0) || undefined,
          timestamp: tsSec,
          note: isBuy ? '法币快捷买币/入金' : '法币卖出/提现',
        });
        fiatCount += 1;
      }
    } catch {
      // ignore parse error
    }
  };
  await Promise.all([
    parseFiatPayments(fiatDepRes, true),
    parseFiatPayments(fiatWdRes, false),
    parseFiatPayments(fiatBuyRes, true),
    parseFiatPayments(fiatSellRes, false),
  ]);
  channelStatuses.push({
    channel: 'FIAT',
    label: '法币通道',
    ok: fiatOkAny,
    recordCount: fiatCount,
    errorNote: fiatOkAny ? undefined : '未开通或无记录',
  });

  let payOk = false;
  let payCount = 0;
  if (payRes.status === 'fulfilled' && payRes.value.ok) {
    payOk = true;
    try {
      const parsed = JSON.parse(payRes.value.text) as { data?: Array<Record<string, unknown>> };
      for (const row of Array.isArray(parsed?.data) ? parsed.data : []) {
        const orderType = String(row.orderType ?? '').toUpperCase();
        // Skip C2C entries echoed in Pay when C2C API succeeded to prevent double-counting
        if (orderType === 'C2C' && c2cOkAny) continue;
        const asset = String(row.currency ?? '').trim().toUpperCase();
        const signedAmt = Number(row.amount ?? 0);
        const tsSec = parseBinanceTimestampSec(row.transactionTime);
        if (!asset || !Number.isFinite(signedAmt) || Math.abs(signedAmt) <= 1e-8) continue;
        const absAmt = Math.abs(signedAmt);
        const unitPx = await priceAssetUsdAt(asset, tsSec);
        const usdVal = absAmt * unitPx;
        if (usdVal <= 0) continue;
        const isInflow = signedAmt > 0;
        records.push({
          id: `bn-pay-${String(row.orderId ?? row.transactionId ?? `${asset}-${tsSec}-${signedAmt}`)}`,
          channel: isInflow ? 'PAY_IN' : 'PAY_OUT',
          direction: isInflow ? 'INFLOW' : 'OUTFLOW',
          asset,
          amount: absAmt,
          usdValue: usdVal,
          timestamp: tsSec,
          note: `Binance Pay (${orderType || (isInflow ? '收款' : '付款')})`,
        });
        payCount += 1;
      }
    } catch {
      // ignore parse error
    }
  }
  channelStatuses.push({
    channel: 'PAY',
    label: 'Binance Pay',
    ok: payOk,
    recordCount: payCount,
    errorNote:
      payOk
        ? undefined
        : payRes.status === 'fulfilled'
          ? `HTTP ${payRes.value.status}`
          : '请求失败',
  });

  const data: CachedExternalFlowsData = {
    coverageDays: COVERAGE_DAYS,
    walletBalances,
    fundingAssets,
    records,
    channelStatuses,
  };
  if (useCache) {
    binanceExternalFlowCache.set(cacheKey, { expiresAt: Date.now() + 120_000, data });
  }
  return data;
}

export async function fetchUnifiedVenuePnlLedger(params: {
  venueId: ExchangeId;
  lookbackDays?: number;
  extraSymbols?: string[];
  bypassCache?: boolean;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<UnifiedPnlLedgerPayload> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const lookbackDays = Math.max(7, Math.min(365, Math.floor(params.lookbackDays ?? 90)));
  const nowSec = Math.floor(Date.now() / 1000);
  const cutoffSec = nowSec - lookbackDays * 86400;

  const execStatus = evaluateExecutionStatus(env);
  const info = execStatus.venues[params.venueId];

  if (params.venueId !== 'binance' || !info?.configured) {
    return aggregateUnifiedPnlLedger({
      venueId: params.venueId,
      environment: info?.environment ?? 'SIMULATED',
      lookbackDays,
      totalEquityUsd: 0,
      futuresSyncMode: 'UNAVAILABLE',
      spotAssets: [],
      diagnostics: ['当前通道暂未配置实盘历史盈亏自动拉取，请确认已完成币安 API 密钥配置或切换至模拟账户查看。'],
      nowSec,
    });
  }

  const extraClean = (params.extraSymbols ?? [])
    .map((s) => s.trim().toUpperCase())
    .filter((s) => s.length > 0 && s.length <= 24)
    .slice(0, 20);
  const cacheKey = `${params.venueId}:${lookbackDays}:${extraClean.sort().join(',')}`;
  const useCache = fetchImpl === fetch && !params.bypassCache;
  if (useCache) {
    const hit = binancePnlLedgerCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.payload;
    }
  }

  const binanceCfg = resolveBinanceConfig(env);
  const papiCfg = resolveBinancePapiConfig(env);
  const futuresCfg = resolveBinanceFuturesConfig(env);
  const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
  const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
  const diagnostics: string[] = [];

  // 1. Fetch live account snapshot, spot priceMap, Convert history, and Universal Transfer history in parallel
  const [snapshot, priceMap, convertRows, transferHist] = await Promise.all([
    fetchLiveAccountSnapshot('binance', env, fetchImpl),
    fetchBinancePriceMap(binanceCfg.baseUrl, binanceCfg.proxyToken, fetchImpl),
    binanceCfg.useTestnet
      ? Promise.resolve([])
      : fetchBinanceConvertRows({ apiKey, apiSecret, binanceCfg, fetchImpl, lookbackDays }),
    binanceCfg.useTestnet
      ? Promise.resolve({ ok: true, records: [] as WalletTransferRecord[] })
      : fetchVenueTransferHistory('binance', env, fetchImpl, Boolean(params.bypassCache)),
  ]);

  // Launch All-Wallet Balance & External Capital-Flow reconciliation in parallel with Spot/Futures scanning
  const externalFlowsPromise: Promise<CachedExternalFlowsData | null> =
    !binanceCfg.useTestnet && binanceCfg.environment === 'MAINNET'
      ? fetchBinanceExternalCapitalFlowsAndWallets({
          apiKey,
          apiSecret,
          binanceCfg,
          priceMap,
          bypassCache: Boolean(params.bypassCache),
          fetchImpl,
        }).catch(() => null)
      : Promise.resolve(null);

  if (!snapshot.ok) {
    return aggregateUnifiedPnlLedger({
      venueId: 'binance',
      environment: binanceCfg.environment,
      lookbackDays,
      totalEquityUsd: 0,
      futuresSyncMode: 'UNAVAILABLE',
      spotAssets: [],
      diagnostics: [`同步账户快照失败：${snapshot.message}`],
      nowSec,
    });
  }

  // 2. Discover ALL traded Spot & Tokenized Stock assets (prioritize observed balances + Convert + Transfers + extraSymbols, then curated active pairs)
  const assetQtyMap = new Map<string, number>();
  const assetPriceMap = new Map<string, number>();
  const candidateAssets = new Set<string>();
  const transferRecords = transferHist.ok ? transferHist.records : [];

  for (const bal of snapshot.balances) {
    const meta = resolveAssetUsdPrice(bal.asset, priceMap);
    if (meta.isStable) continue;
    const underlying = meta.underlying.toUpperCase();
    const qty = (bal.free ?? 0) + (bal.locked ?? 0);
    // Only count real spot holdings (non-Earn) as active trading position qty,
    // while still discovering historical trades for LD* Earn underlyings (e.g. LDBTC -> BTC)!
    if (!meta.isEarn && qty > 0) {
      assetQtyMap.set(underlying, (assetQtyMap.get(underlying) ?? 0) + qty);
    }
    if (meta.unitPriceUsd > 0) {
      assetPriceMap.set(underlying, meta.unitPriceUsd);
    }
    candidateAssets.add(underlying);
  }

  for (const row of convertRows) {
    const fromA = (row.fromAsset ?? '').trim().toUpperCase();
    const toA = (row.toAsset ?? '').trim().toUpperCase();
    if (fromA && !STABLECOIN_ASSETS.has(fromA)) candidateAssets.add(fromA);
    if (toA && !STABLECOIN_ASSETS.has(toA)) candidateAssets.add(toA);
  }

  const pairExistsOnBinance = (asset: string): boolean =>
    priceMap.has(`${asset}USDT`) || priceMap.has(`${asset}FDUSD`) || priceMap.has(`${asset}USDC`);

  for (const tr of transferRecords) {
    const asset = (tr.asset ?? '').trim().toUpperCase();
    if (asset && !STABLECOIN_ASSETS.has(asset) && pairExistsOnBinance(asset)) {
      candidateAssets.add(asset);
    }
  }

  for (const sym of extraClean) {
    if (sym.includes(':PERP') || sym.endsWith('.US') || sym.endsWith('.HK') || sym.endsWith('.SH') || sym.endsWith('.SZ')) {
      continue;
    }
    const base = sym.includes('/') ? sym.split('/')[0] : sym;
    const cleanBase = base.startsWith('LD') && base.length > 2 ? base.slice(2) : base;
    if (cleanBase && !STABLECOIN_ASSETS.has(cleanBase) && pairExistsOnBinance(cleanBase)) {
      candidateAssets.add(cleanBase);
    }
  }

  for (const probeAsset of CURATED_BINANCE_SPOT_PROBE_ASSETS) {
    if (pairExistsOnBinance(probeAsset)) {
      candidateAssets.add(probeAsset);
    }
  }

  const orderedAssets = Array.from(candidateAssets).slice(0, 48);
  const spotAssets: SpotAssetLedgerInput[] = [];

  for (let i = 0; i < orderedAssets.length; i += 6) {
    const batch = orderedAssets.slice(i, i + 6);
    const settled = await Promise.all(
      batch.map(async (asset) => {
        const currentQty = assetQtyMap.get(asset) ?? 0;
        const unitPrice =
          assetPriceMap.get(asset) ??
          priceMap.get(`${asset}USDT`) ??
          priceMap.get(`${asset}FDUSD`) ??
          priceMap.get(`${asset}USDC`) ??
          0;
        const assetTransfers = extractAssetTransferEvents(transferRecords, asset);
        const hist = await fetchVenueSymbolTrades({
          venueId: 'binance',
          symbol: `${asset}/USDT` as SymbolId,
          limit: 500,
          currentQty,
          currentPrice: unitPrice > 0 ? unitPrice : undefined,
          lookbackDays,
          convertRowsOverride: convertRows,
          priceMapOverride: priceMap,
          transfersOverride: assetTransfers,
          bypassCache: params.bypassCache,
          env,
          fetchImpl,
        });
        return { asset, currentQty, unitPrice, hist };
      })
    );

    for (const { asset, currentQty, unitPrice, hist } of settled) {
      const fillsInWindow = hist.fills.filter((f) => f.timestamp >= cutoffSec);
      const realizedWindow = fillsInWindow.reduce((sum, f) => sum + (f.realizedPnlUsd ?? 0), 0);
      const marketValue = currentQty * unitPrice;
      const avgCost = hist.avgCostPrice;
      const unrealized =
        currentQty > 0 && unitPrice > 0 && avgCost !== null && avgCost > 0
          ? (unitPrice - avgCost) * currentQty
          : 0;

      if (fillsInWindow.length === 0 && marketValue < 1) {
        continue;
      }

      // Compute exact USD fees using live priceMap for BNB/quote/base fee assets
      let commissionUsd = 0;
      for (const f of fillsInWindow) {
        if (!Number.isFinite(f.fee) || f.fee <= 0) continue;
        const fa = (f.feeAsset ?? '').toUpperCase();
        if (STABLECOIN_ASSETS.has(fa) || fa === 'USD') {
          commissionUsd += f.fee;
        } else if (fa === asset) {
          commissionUsd += f.fee * f.price;
        } else if (fa && priceMap.has(`${fa}USDT`)) {
          commissionUsd += f.fee * (priceMap.get(`${fa}USDT`) ?? 0);
        }
      }

      const unmatchedSellQty = hist.unmatchedSellQty ?? 0;
      const untrackedOutflowQty = hist.untrackedOutflowQty ?? 0;
      const transferredOutQty = hist.transferredOutQty ?? 0;
      const qtyScale = Math.max(currentQty, hist.totalBuyQty, hist.totalSellQty, 1e-9);
      const hasTransferReconciled = transferredOutQty / qtyScale > 0.03;
      const hasGap = Boolean(hist.hasUntrackedQtyGap) || hasTransferReconciled;
      let reconciliationNote: string | undefined;
      if (hasGap) {
        const parts: string[] = [];
        if (transferredOutQty > 1e-4) {
          parts.push(
            `已校准 ${transferredOutQty.toFixed(4)} 份转出至资金/其它钱包（不计入现货盈亏，且已隔离后续交易成本）`
          );
        }
        if (unmatchedSellQty > 1e-4) {
          parts.push(`存在 ${unmatchedSellQty.toFixed(4)} 份卖出无前置现货买入成本（可能来自资金钱包划入/其它通道），已按 $0 盈亏排除`);
        }
        if (untrackedOutflowQty > 1e-4) {
          parts.push(`存在 ${untrackedOutflowQty.toFixed(4)} 份未匹配去向的现货差额，均价仅供参考`);
        }
        if (parts.length === 0) {
          parts.push('现货成交流水与当前钱包余额存在差异（可能涉及账户间划转或充提），仅供参考');
        }
        reconciliationNote = parts.join('；');
      }

      spotAssets.push({
        asset,
        symbol: `${asset}/USDT`,
        marketBucket: classifySpotMarketBucket(asset),
        fills: fillsInWindow,
        currentQty,
        currentPriceUsd: unitPrice > 0 ? unitPrice : null,
        avgCostUsd: avgCost,
        realizedPnlUsd: realizedWindow,
        unrealizedPnlUsd: unrealized,
        commissionUsd,
        costSource: hist.costSource,
        unmatchedSellQty: unmatchedSellQty > 1e-6 ? unmatchedSellQty : undefined,
        untrackedOutflowQty: untrackedOutflowQty > 1e-6 ? untrackedOutflowQty : undefined,
        transferredOutQty: transferredOutQty > 1e-6 ? transferredOutQty : undefined,
        hasReconciliationGap: hasGap,
        reconciliationNote,
      });
    }
  }

  // 3. Collect Futures / Portfolio Margin History (Tier 1: PAPI -> Tier 2: FAPI -> Tier 3: SAPI Capital Flow)
  const futuresIncomes: FuturesIncomeLedgerInput[] = [];
  const futuresTrades: FuturesTradeLedgerInput[] = [];
  const futuresOpenPositions: FuturesOpenPositionInput[] = snapshot.positions
    .filter((p) => p.marketType === 'FUTURES' && Math.abs(p.quantity) > 0)
    .map((p) => {
      const mark =
        p.marketValue && Math.abs(p.quantity) > 0
          ? Math.abs(p.marketValue) / Math.abs(p.quantity)
          : p.avgEntryPrice;
      return {
        symbol: p.symbol,
        side: p.side === 'SHORT' ? 'SHORT' : 'LONG',
        quantity: Math.abs(p.quantity),
        avgEntryPrice: p.avgEntryPrice,
        markPrice: mark,
        marketValueUsd: Math.abs(p.marketValue ?? p.quantity * mark),
        unrealizedPnlUsd: p.unrealizedPnl ?? 0,
      };
    });

  let futuresSyncMode: UnifiedPnlLedgerPayload['futuresSyncMode'] = 'UNAVAILABLE';
  let futuresCapitalFlow: UnifiedPnlCapitalFlowSummary | undefined;

  const parseIncomeRows = (
    rawList: unknown,
    channelNote: string,
    pageOffset = 0
  ): { incomes: FuturesIncomeLedgerInput[]; symbols: Set<string>; maxTimeMs: number } => {
    const out: FuturesIncomeLedgerInput[] = [];
    const symbols = new Set<string>();
    let maxTimeMs = 0;
    if (!Array.isArray(rawList)) return { incomes: out, symbols, maxTimeMs };
    let rowIdx = 0;
    for (const row of rawList as Array<Record<string, unknown>>) {
      rowIdx += 1;
      const incomeTypeRaw = String(row.incomeType ?? '').toUpperCase();
      const rawIncome = Number(row.income ?? 0);
      const incAsset = String(row.asset ?? 'USDT').trim().toUpperCase();
      const incomeUsd =
        STABLECOIN_ASSETS.has(incAsset) || incAsset === 'USD' || !incAsset
          ? rawIncome
          : priceMap.has(`${incAsset}USDT`)
            ? rawIncome * (priceMap.get(`${incAsset}USDT`) ?? 0)
            : rawIncome;
      const tsMs = Number(row.time ?? 0);
      if (Number.isFinite(tsMs) && tsMs > maxTimeMs) maxTimeMs = tsMs;
      const tsSec = Math.floor(tsMs / 1000);
      const sym = String(row.symbol ?? '').trim().toUpperCase();
      if (!Number.isFinite(incomeUsd) || tsSec < cutoffSec) continue;
      if (
        incomeTypeRaw !== 'REALIZED_PNL' &&
        incomeTypeRaw !== 'FUNDING_FEE' &&
        incomeTypeRaw !== 'COMMISSION' &&
        incomeTypeRaw !== 'INSURANCE_CLEAR'
      ) {
        continue;
      }
      if (sym) symbols.add(sym);
      const tranPart = String(row.tranId ?? '0');
      const tradePart = row.tradeId !== undefined ? String(row.tradeId) : '';
      out.push({
        id: `bn-inc-${tranPart}-${tradePart}-${tsMs}-${sym}-${incomeTypeRaw}-${pageOffset + rowIdx}`,
        symbol: sym || 'UM_ACCOUNT',
        incomeType: incomeTypeRaw,
        incomeUsd,
        timestamp: tsSec,
        channelNote,
      });
    }
    return { incomes: out, symbols, maxTimeMs };
  };

  const fetchPaginatedIncomeRows = async (args: {
    path: '/papi/v1/um/income' | '/fapi/v1/income';
    useTestnet: boolean;
    baseUrl: string;
    proxyToken?: string;
    channelNote: string;
  }): Promise<{ ok: boolean; incomes: FuturesIncomeLedgerInput[]; symbols: Set<string> }> => {
    const allIncomes: FuturesIncomeLedgerInput[] = [];
    const allSymbols = new Set<string>();
    let cursorMs = cutoffSec * 1000;
    const nowMs = Date.now();
    let gotFirstOk = false;

    for (let page = 0; page < 5; page++) {
      const incRes = await sendSignedRequest(
        buildBinanceSignedRequest({
          method: 'GET',
          path: args.path,
          queryParams: { startTime: cursorMs, limit: 1000 },
          apiKey,
          apiSecret,
          useTestnet: args.useTestnet,
          baseUrlOverride: args.baseUrl,
          proxyToken: args.proxyToken,
        }),
        fetchImpl
      );
      if (!incRes.ok) {
        break;
      }
      gotFirstOk = true;
      const parsed = JSON.parse(incRes.text) as unknown;
      const rawCount = Array.isArray(parsed) ? parsed.length : 0;
      const { incomes, symbols, maxTimeMs } = parseIncomeRows(
        parsed,
        args.channelNote,
        page * 1000
      );
      allIncomes.push(...incomes);
      for (const s of symbols) allSymbols.add(s);

      if (rawCount < 1000 || maxTimeMs <= cursorMs || maxTimeMs >= nowMs - 1000) {
        break;
      }
      // Strictly advance past maxTimeMs so subsequent pages never overlap prior rows
      cursorMs = maxTimeMs + 1;
    }

    return { ok: gotFirstOk, incomes: allIncomes, symbols: allSymbols };
  };

  const parseFuturesTrades = (
    rawList: unknown,
    fallbackSym: string,
    channelNote: string
  ): FuturesTradeLedgerInput[] => {
    if (!Array.isArray(rawList)) return [];
    const out: FuturesTradeLedgerInput[] = [];
    for (const row of rawList as Array<Record<string, unknown>>) {
      const price = Number(row.price ?? 0);
      const qty = Number(row.qty ?? 0);
      const quoteQty = Number(row.quoteQty ?? price * qty);
      const realizedPnlUsd = Number(row.realizedPnl ?? 0);
      const commission = Math.abs(Number(row.commission ?? 0));
      const commAsset = String(row.commissionAsset ?? 'USDT').toUpperCase();
      const commissionUsd =
        STABLECOIN_ASSETS.has(commAsset) || commAsset === 'USD'
          ? commission
          : priceMap.has(`${commAsset}USDT`)
            ? commission * (priceMap.get(`${commAsset}USDT`) ?? 0)
            : commission;
      const tsMs = Number(row.time ?? 0);
      const tsSec = Math.floor(tsMs / 1000);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0 || tsSec < cutoffSec) {
        continue;
      }
      const sideRaw = String(row.side ?? (row.buyer ? 'BUY' : 'SELL')).toUpperCase();
      out.push({
        id: `bn-ft-${String(row.id ?? `${tsMs}-${fallbackSym}`)}`,
        symbol: String(row.symbol ?? fallbackSym).toUpperCase(),
        side: sideRaw === 'SELL' ? 'SELL' : 'BUY',
        price,
        quantity: qty,
        quoteQty: Number.isFinite(quoteQty) && quoteQty > 0 ? quoteQty : price * qty,
        realizedPnlUsd: Number.isFinite(realizedPnlUsd) ? realizedPnlUsd : 0,
        commissionUsd: Number.isFinite(commissionUsd) ? commissionUsd : 0,
        timestamp: tsSec,
        channelNote,
      });
    }
    return out;
  };

  // Tier 1: Portfolio Margin PAPI (/papi/v1/um/income + /papi/v1/um/userTrades)
  if (binanceCfg.environment === 'MAINNET') {
    const papiTargets: Array<{ baseUrl: string; proxyToken?: string }> = [
      { baseUrl: papiCfg.baseUrl, proxyToken: papiCfg.proxyToken },
    ];
    if (
      binanceCfg.usingStaticProxy &&
      binanceCfg.baseUrl !== papiCfg.baseUrl &&
      !papiCfg.usingStaticProxy
    ) {
      papiTargets.push({ baseUrl: binanceCfg.baseUrl, proxyToken: binanceCfg.proxyToken });
    }

    for (const target of papiTargets) {
      try {
        const incResult = await fetchPaginatedIncomeRows({
          path: '/papi/v1/um/income',
          useTestnet: false,
          baseUrl: target.baseUrl,
          proxyToken: target.proxyToken,
          channelNote: '统一账户合约',
        });
        if (incResult.ok) {
          const { incomes, symbols } = incResult;
          futuresIncomes.push(...incomes);
          for (const op of futuresOpenPositions) {
            const rawSym = op.symbol.replace(':PERP', '').replace('/', '').toUpperCase();
            if (rawSym) symbols.add(rawSym);
          }

          const symList = Array.from(symbols).slice(0, 50);
          for (let i = 0; i < symList.length; i += 5) {
            const batch = symList.slice(i, i + 5);
            const tradeSettled = await Promise.allSettled(
              batch.map((sym) =>
                sendSignedRequest(
                  buildBinanceSignedRequest({
                    method: 'GET',
                    path: '/papi/v1/um/userTrades',
                    queryParams: { symbol: sym, limit: 1000 },
                    apiKey,
                    apiSecret,
                    useTestnet: false,
                    baseUrlOverride: target.baseUrl,
                    proxyToken: target.proxyToken,
                  }),
                  fetchImpl
                ).then((r) => ({ sym, r }))
              )
            );
            for (const item of tradeSettled) {
              if (item.status === 'fulfilled' && item.value.r.ok) {
                try {
                  const rawTrades = JSON.parse(item.value.r.text) as unknown;
                  futuresTrades.push(
                    ...parseFuturesTrades(rawTrades, item.value.sym, '统一账户合约')
                  );
                } catch {
                  // ignore malformed JSON
                }
              }
            }
          }

          futuresSyncMode = 'PAPI_EXACT';
          diagnostics.push(
            `已通过统一账户 PAPI 同步近 ${lookbackDays} 天 ${symList.length} 个合约标的、${futuresTrades.length} 笔逐笔成交与 ${futuresIncomes.length} 条资金费率/盈亏流水。`
          );
          break;
        }
      } catch {
        // try next target
      }
    }
  }

  // Tier 2: Classic USD-M Futures FAPI (/fapi/v1/income + /fapi/v1/userTrades)
  if (futuresSyncMode === 'UNAVAILABLE') {
    try {
      const incResult = await fetchPaginatedIncomeRows({
        path: '/fapi/v1/income',
        useTestnet: futuresCfg.useTestnet,
        baseUrl: futuresCfg.baseUrl,
        proxyToken: futuresCfg.proxyToken,
        channelNote: 'U本位合约',
      });
      if (incResult.ok) {
        const { incomes, symbols } = incResult;
        futuresIncomes.push(...incomes);
        for (const op of futuresOpenPositions) {
          const rawSym = op.symbol.replace(':PERP', '').replace('/', '').toUpperCase();
          if (rawSym) symbols.add(rawSym);
        }

        const symList = Array.from(symbols).slice(0, 50);
        for (let i = 0; i < symList.length; i += 5) {
          const batch = symList.slice(i, i + 5);
          const tradeSettled = await Promise.allSettled(
            batch.map((sym) =>
              sendSignedRequest(
                buildBinanceSignedRequest({
                  method: 'GET',
                  path: '/fapi/v1/userTrades',
                  queryParams: { symbol: sym, limit: 1000 },
                  apiKey,
                  apiSecret,
                  useTestnet: futuresCfg.useTestnet,
                  baseUrlOverride: futuresCfg.baseUrl,
                  proxyToken: futuresCfg.proxyToken,
                }),
                fetchImpl
              ).then((r) => ({ sym, r }))
            )
          );
          for (const item of tradeSettled) {
            if (item.status === 'fulfilled' && item.value.r.ok) {
              try {
                const rawTrades = JSON.parse(item.value.r.text) as unknown;
                futuresTrades.push(...parseFuturesTrades(rawTrades, item.value.sym, 'U本位合约'));
              } catch {
                // ignore malformed JSON
              }
            }
          }
        }

        futuresSyncMode = 'FAPI_EXACT';
        diagnostics.push(
          `已通过 U 本位合约 FAPI 同步近 ${lookbackDays} 天 ${symList.length} 个合约标的、${futuresTrades.length} 笔成交与 ${futuresIncomes.length} 条流水。`
        );
      }
    } catch {
      // fall through to Tier 3
    }
  }

  // Tier 3: SAPI Balance & Transfer Audit Reference on Spot host/proxy (when PAPI/FAPI are blocked by IP whitelist).
  // Strictly excluded from grandTotal PnL so missing deposits/funding transfers/collateral haircuts never distort PnL!
  if (futuresSyncMode === 'UNAVAILABLE' && binanceCfg.environment === 'MAINNET') {
    const pmEquity = snapshot.futuresWalletBalanceUsd ?? snapshot.futuresAvailableUsd ?? 0;
    const rawWalletBal = (snapshot.futuresBalances ?? []).reduce((sum, b) => sum + (b.usdValue ?? 0), 0);
    if (transferHist.ok && (transferHist.records.length > 0 || pmEquity > 0)) {
      let inUsd = 0;
      let outUsd = 0;
      let earliest: number | null = null;
      let count = 0;

      for (const tr of transferHist.records) {
        if (tr.status !== 'CONFIRMED') continue;
        const unitPx =
          STABLECOIN_ASSETS.has(tr.asset.toUpperCase())
            ? 1
            : priceMap.get(`${tr.asset.toUpperCase()}USDT`) ?? 0;
        const usd = tr.amount * unitPx;
        if (!Number.isFinite(usd) || usd <= 0) continue;

        if (tr.direction === 'MAIN_PORTFOLIO_MARGIN' || tr.direction === 'MAIN_UMFUTURE') {
          inUsd += usd;
          count += 1;
          if (earliest === null || tr.timestamp < earliest) earliest = tr.timestamp;
        } else if (tr.direction === 'PORTFOLIO_MARGIN_MAIN' || tr.direction === 'UMFUTURE_MAIN') {
          outUsd += usd;
          count += 1;
          if (earliest === null || tr.timestamp < earliest) earliest = tr.timestamp;
        }
      }

      const netTransferred = inUsd - outUsd;
      if (count > 0 || pmEquity > 0) {
        futuresSyncMode = 'SAPI_CAPITAL_FLOW';
        futuresCapitalFlow = {
          transferredInUsd: Number(inUsd.toFixed(2)),
          transferredOutUsd: Number(outUsd.toFixed(2)),
          netTransferredUsd: Number(netTransferred.toFixed(2)),
          currentEquityUsd: Number(pmEquity.toFixed(2)),
          walletBalanceUsd: rawWalletBal > 0 ? Number(rawWalletBal.toFixed(2)) : undefined,
          impliedNetPnlUsd: Number((pmEquity - netTransferred).toFixed(2)),
          transferCount: count,
          earliestTransferTime: earliest,
          excludedFromTotalPnl: true,
        };
        diagnostics.push(
          `统一账户防误算保护已开启：当前未直连 PAPI 合约成交接口，因此仅展示统一账户实时权益 $${pmEquity.toFixed(2)}${rawWalletBal > 0 && Math.abs(rawWalletBal - pmEquity) > 1 ? `（全仓钱包余额 $${rawWalletBal.toFixed(2)}）` : ''} 与近180天可查划转净额 $${netTransferred.toFixed(2)} 作为资金对账参考，已严格排除出「全账户总净盈亏」，避免将充值、资金账户划转或抵押率折算误算为盈亏。`
        );
      }
    }
  }

  diagnostics.unshift(
    `口径核验：已严格排除充值、提现与账户间划转金额，全账户总净盈亏仅统计可逐笔核验的真实买卖成交盈亏（现货与股票代币扫描 ${orderedAssets.length} 个标的，命中 ${spotAssets.length} 个，含币安闪兑及币换币记录）。`
  );

  const payload = aggregateUnifiedPnlLedger({
    venueId: 'binance',
    environment: binanceCfg.environment,
    lookbackDays,
    totalEquityUsd: snapshot.totalEquityUsd ?? 0,
    futuresSyncMode,
    spotAssets,
    futuresIncomes,
    futuresTrades,
    futuresOpenPositions,
    futuresCapitalFlow,
    diagnostics,
    nowSec,
  });

  const externalFlows = await externalFlowsPromise;
  if (externalFlows) {
    const recon: AllWalletNetDepositSummary = computeAllWalletNetDepositSummary({
      coverageDays: externalFlows.coverageDays,
      snapshotTotalEquityUsd: snapshot.totalEquityUsd ?? 0,
      walletBalances: externalFlows.walletBalances,
      fundingAssets: externalFlows.fundingAssets,
      records: externalFlows.records,
      channelStatuses: externalFlows.channelStatuses,
      tradeLedgerNetPnlUsd: payload.grandTotal.totalNetPnlUsd,
    });
    payload.allWalletReconciliation = recon;
  }

  if (useCache) {
    binancePnlLedgerCache.set(cacheKey, { expiresAt: Date.now() + 60_000, payload });
  }
  return payload;
}

