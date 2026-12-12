import crypto from 'node:crypto';
import { buildVenueCatalog, normalizeVenueOrder } from '../quant/venues.ts';
import { validateOrderRisk } from '../quant/risk.ts';
import { getSymbolMeta, isPerpetualSymbol } from '../quant/marketGenerator.ts';
import { computePositionCostBasis } from '../quant/positionCost.ts';
import {
  resolveOpeningDirection,
  shouldPaperLimitOrderFill,
  validateTpSlLevels,
} from '../quant/tpSl.ts';
import type {
  ExchangeId,
  ExecutionMode,
  ExecutionStatusPayload,
  FuturesMarginMode,
  FuturesOrderAction,
  LiveAccountSnapshot,
  MarketType,
  OrderExecuteResponse,
  OrderSide,
  OrderStatus,
  OrderType,
  PositionRecord,
  PositionTradeFill,
  RiskConfig,
  SymbolId,
  SymbolTradeHistoryPayload,
  VenueBalanceItem,
  VenueConnectivityResult,
  VenueDiagnosticCheck,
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
  executionMode: ExecutionMode;
  source: 'MANUAL' | 'AUTO_MA_STRATEGY' | 'KILL_SWITCH';
  riskContext: {
    accountEquityUsdt: number;
    dailyPnlPct: number;
    positions: PositionRecord[];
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

  return {
    liveTradingArmed,
    serverMaxLiveNotionalUsd,
    venues,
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
    | '/api/v3/myTrades'
    | '/sapi/v1/convert/tradeFlow'
    | '/sapi/v1/asset/transfer'
    | '/fapi/v1/order'
    | '/fapi/v1/leverage'
    | '/fapi/v1/marginType'
    | '/fapi/v2/account'
    | '/fapi/v2/positionRisk'
    | '/fapi/v1/userTrades';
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
    let data: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // Non-JSON error body
    }
    return { status: res.status, ok: res.ok, data, text, serverHeader };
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

let binanceConvertCache: { expiresAt: number; rows: BinanceConvertRow[] } | null = null;

async function fetchBinanceConvertRows(params: {
  apiKey: string;
  apiSecret: string;
  binanceCfg: ReturnType<typeof resolveBinanceConfig>;
  fetchImpl: typeof fetch;
}): Promise<BinanceConvertRow[]> {
  const useCache = params.fetchImpl === fetch;
  const nowMs = Date.now();
  if (useCache && binanceConvertCache && binanceConvertCache.expiresAt > nowMs) {
    return binanceConvertCache.rows;
  }

  // Binance Convert API allows max 30-day window per query; scan 3 consecutive 30-day windows (90 days total)
  const WINDOW_MS = 29 * 24 * 60 * 60 * 1000;
  const allRows: BinanceConvertRow[] = [];
  const seenIds = new Set<string>();

  for (let w = 0; w < 3; w++) {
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
    binanceConvertCache = { expiresAt: nowMs + 180_000, rows: allRows };
  }
  return allRows;
}

export async function fetchVenueSymbolTrades(params: {
  venueId: ExchangeId;
  symbol: SymbolId;
  limit?: number;
  currentQty?: number;
  currentPrice?: number;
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

  const useCache = fetchImpl === fetch;
  const cacheKey = `${params.venueId}:${params.symbol}:${limit}`;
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

  const mergedRawFills: Array<Omit<PositionTradeFill, 'action'>> = [];
  let matchedNativePair: string | undefined;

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

  // Also merge Binance Convert (闪兑) orders if /sapi/v1/convert/tradeFlow is accessible
  let convertFillCount = 0;
  if (!binanceCfg.useTestnet) {
    const convertRows = await fetchBinanceConvertRows({
      apiKey,
      apiSecret,
      binanceCfg,
      fetchImpl,
    });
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
    convertFillCount,
    costSource: computed.avgCostPrice !== null ? 'EXCHANGE_TRADES' : 'UNAVAILABLE',
    message: `已同步 ${computed.fills.length} 笔币安历史成交 (${matchedNativePair}${convertFillCount > 0 ? ` · 含 ${convertFillCount} 笔闪兑` : ''})`,
  };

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
  let earnUsd: number | undefined;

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

    // Best-effort parallel sync of Binance USDT-M Futures positions & wallet margin (never breaks Spot sync)
    try {
      const futuresCfg = resolveBinanceFuturesConfig(env);
      const binanceApiKey = sanitizeSecret(env.BINANCE_API_KEY);
      const binanceApiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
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
      const [posSettled, acctSettled] = await Promise.allSettled([
        sendSignedRequest(posReq, fetchImpl),
        sendSignedRequest(acctReq, fetchImpl),
      ]);

      if (acctSettled.status === 'fulfilled' && acctSettled.value.ok) {
        futuresSyncStatus = 'OK';
        const fData = acctSettled.value.data as Record<string, unknown>;
        let avail = Number(fData.availableBalance ?? 0);
        let walletBal = Number(fData.totalWalletBalance ?? 0);
        const unrealized = Number(fData.totalUnrealizedProfit ?? 0);
        const marginBal = Number(fData.totalMarginBalance ?? 0);

        if (Array.isArray(fData.assets)) {
          const parsedFuturesBalances: VenueBalanceItem[] = [];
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
              });
            }
          }
          parsedFuturesBalances.sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
          futuresBalances = parsedFuturesBalances;
          if ((!Number.isFinite(avail) || avail <= 0) && stableAvail > 0) avail = stableAvail;
          if (walletBal <= 0 && stableWallet > 0) walletBal = stableWallet;
        }

        if (Number.isFinite(avail)) {
          futuresAvailableUsd = Number(Math.max(0, avail).toFixed(2));
        }
        if (Number.isFinite(walletBal)) {
          futuresWalletBalanceUsd = Number(Math.max(0, walletBal).toFixed(2));
        }
        if (Number.isFinite(unrealized)) {
          futuresUnrealizedPnlUsd = Number(unrealized.toFixed(2));
        }
        const futuresEquityContribution =
          Number.isFinite(marginBal) && marginBal > 0
            ? marginBal
            : Math.max(0, (Number.isFinite(walletBal) ? walletBal : 0) + (Number.isFinite(unrealized) ? unrealized : 0));
        if (futuresEquityContribution > 0) {
          equityAcc += futuresEquityContribution;
        }
      } else if (acctSettled.status === 'fulfilled') {
        const fCode = acctSettled.value.data.code !== undefined ? Number(acctSettled.value.data.code) : null;
        if (fCode === -2015 || acctSettled.value.status === 401 || acctSettled.value.status === 403) {
          futuresSyncStatus = 'NO_PERMISSION';
          futuresSyncNote =
            '尚未同步 U本位合约余额：请在币安 API 管理中勾选「允许合约」，若使用 IP 白名单请配置 BINANCE_FUTURES_BASE_URL 指向合约反代。';
        } else {
          futuresSyncStatus = 'UNAVAILABLE';
          futuresSyncNote = `U本位合约接口暂未响应 (HTTP ${acctSettled.value.status})，现货余额已正常同步。`;
        }
      } else {
        futuresSyncStatus = 'UNAVAILABLE';
        futuresSyncNote = 'U本位合约接口连接超时，现货余额已正常同步。';
      }

      if (posSettled.status === 'fulfilled' && posSettled.value.ok) {
        const parsedRows = JSON.parse(posSettled.value.text) as unknown;
        if (Array.isArray(parsedRows)) {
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
            positions.push({
              symbol: `${base}/USDT:PERP`,
              quantity: absQty,
              avgEntryPrice: entryPx,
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
        }
      }
    } catch {
      // Optional Futures sync (e.g. key without Futures permission or IP restriction on fapi)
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

  return {
    venueId,
    ok: true,
    environment: testRes.environment,
    timestamp: now,
    totalEquityUsd,
    availableCashUsd,
    futuresAvailableUsd,
    futuresWalletBalanceUsd,
    futuresUnrealizedPnlUsd,
    futuresBalances,
    futuresSyncStatus,
    futuresSyncNote,
    earnUsd,
    balances,
    positions,
    message: testRes.message,
  };
}

// ============================================================================
// Server-Side Order Execution (Paper + Signed Live/Testnet)
// ============================================================================

export async function executeUnifiedOrder(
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

  const clientOrderId = generateClientOrderId('qd');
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

  // 1. Always enforce server-side pre-trade risk validation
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
      stopLossPrice: safeSl,
      executionMode: params.executionMode,
      source: params.source,
    },
    accountEquityUsdt: params.riskContext.accountEquityUsdt,
    positions: params.riskContext.positions,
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

  // 2. Paper mode or built-in paper engine -> resting LIMIT order or immediate fill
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
    return {
      approved: true,
      executed: true,
      executionChannel: 'PAPER_SIM',
      clientOrderId,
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

  // 4. Dispatch real signed order to exchange / broker
  try {
    if (params.venueId === 'binance') {
      const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
      const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);

      if (effectiveMarketType === 'FUTURES') {
        const futuresCfg = resolveBinanceFuturesConfig(env);
        // Best-effort leverage alignment on Binance USDT-M Futures
        try {
          const levReq = buildBinanceSignedRequest({
            method: 'POST',
            path: '/fapi/v1/leverage',
            queryParams: {
              symbol: normalized.nativeSymbol,
              leverage: effectiveLeverage,
            },
            apiKey,
            apiSecret,
            useTestnet: futuresCfg.useTestnet,
            baseUrlOverride: futuresCfg.baseUrl,
            proxyToken: futuresCfg.proxyToken,
          });
          await sendSignedRequest(levReq, fetchImpl);
        } catch {
          // Non-fatal if leverage already matches
        }

        const baseQuery: Record<string, string | number> = {
          symbol: normalized.nativeSymbol,
          side: effectiveSide,
          type: params.type,
          quantity: finalQty,
          newClientOrderId: clientOrderId,
        };
        if (params.type === 'LIMIT') {
          baseQuery.price = params.price.toFixed(meta.precision);
          baseQuery.timeInForce = 'GTC';
        }
        if (effectiveReduceOnly) {
          baseQuery.reduceOnly = 'true';
        }

        let res = await sendSignedRequest(
          buildBinanceSignedRequest({
            method: 'POST',
            path: '/fapi/v1/order',
            queryParams: baseQuery,
            apiKey,
            apiSecret,
            useTestnet: futuresCfg.useTestnet,
            baseUrlOverride: futuresCfg.baseUrl,
            proxyToken: futuresCfg.proxyToken,
          }),
          fetchImpl
        );

        // Auto-retry in Hedge Mode (双向持仓) when Binance returns -4061 ("Order's position side does not match user's setting")
        if (!res.ok && Number(res.data.code) === -4061) {
          const hedgeQuery: Record<string, string | number> = { ...baseQuery };
          delete hedgeQuery.reduceOnly;
          hedgeQuery.positionSide =
            effectiveFuturesAction === 'OPEN_SHORT' || effectiveFuturesAction === 'CLOSE_SHORT'
              ? 'SHORT'
              : 'LONG';
          res = await sendSignedRequest(
            buildBinanceSignedRequest({
              method: 'POST',
              path: '/fapi/v1/order',
              queryParams: hedgeQuery,
              apiKey,
              apiSecret,
              useTestnet: futuresCfg.useTestnet,
              baseUrlOverride: futuresCfg.baseUrl,
              proxyToken: futuresCfg.proxyToken,
            }),
            fetchImpl
          );
        }

        if (!res.ok) {
          const code = res.data.code !== undefined ? Number(res.data.code) : null;
          const rawMsg = String(res.data.msg ?? '').toLowerCase();
          const hint =
            code === -2015 || res.status === 401 || res.status === 403
              ? '（请确认币安 API 已勾选「允许合约」权限；若开启了 IP 白名单，请在 Secrets 配置 BINANCE_FUTURES_BASE_URL 指向 fapi.binance.com 的固定 IP 反代）'
              : code === -2019 || rawMsg.includes('margin is insufficient') || rawMsg.includes('insufficient')
                ? '（U本位合约钱包可用保证金不足：请调小数量/调高杠杆，或在币安将现货/理财 USDT 划转至「U本位合约账户」）'
                : code === -4164 || rawMsg.includes('notional')
                  ? '（低于币安 U本位合约最小名义下单额，例如 BTCUSDT 永续最低需 100 USDT 名义价值，可调高数量或切换现货下单）'
                  : code === -1111 || rawMsg.includes('precision')
                    ? '（数量或价格精度超出币安合约步长限制，请按 0.001 步长调整后重试）'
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
            marketType: 'FUTURES',
            futuresAction: effectiveFuturesAction,
            leverage: effectiveLeverage,
            message: `${extractExchangeError(res.data, res.status, 'Binance U本位合约下单被拒绝')}${hint}`,
          };
        }

        const exOrderId = String(res.data.orderId ?? clientOrderId);
        const rawStatus = String(res.data.status ?? 'NEW');
        const mappedStatus: OrderStatus =
          rawStatus === 'FILLED'
            ? 'FILLED'
            : rawStatus === 'CANCELED' || rawStatus === 'REJECTED'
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

        // Attach protective Binance USDT-M Futures TAKE_PROFIT_MARKET / STOP_MARKET conditional orders
        let takeProfitOrderId: string | undefined;
        let stopLossOrderId: string | undefined;
        const tpSlWarnings: string[] = [];
        if (openingDir && (safeTp !== undefined || safeSl !== undefined)) {
          const closeSide: OrderSide = openingDir === 'SHORT' ? 'BUY' : 'SELL';
          const submitProtectiveOrder = async (
            kind: 'TAKE_PROFIT_MARKET' | 'STOP_MARKET',
            stopPriceVal: number
          ): Promise<string | null> => {
            const condQuery: Record<string, string | number> = {
              symbol: normalized.nativeSymbol,
              side: closeSide,
              type: kind,
              stopPrice: stopPriceVal.toFixed(meta.precision),
              closePosition: 'true',
              workingType: 'MARK_PRICE',
            };
            let condRes = await sendSignedRequest(
              buildBinanceSignedRequest({
                method: 'POST',
                path: '/fapi/v1/order',
                queryParams: condQuery,
                apiKey,
                apiSecret,
                useTestnet: futuresCfg.useTestnet,
                baseUrlOverride: futuresCfg.baseUrl,
                proxyToken: futuresCfg.proxyToken,
              }),
              fetchImpl
            );
            if (!condRes.ok && Number(condRes.data.code) === -4061) {
              condRes = await sendSignedRequest(
                buildBinanceSignedRequest({
                  method: 'POST',
                  path: '/fapi/v1/order',
                  queryParams: { ...condQuery, positionSide: openingDir },
                  apiKey,
                  apiSecret,
                  useTestnet: futuresCfg.useTestnet,
                  baseUrlOverride: futuresCfg.baseUrl,
                  proxyToken: futuresCfg.proxyToken,
                }),
                fetchImpl
              );
            }
            if (!condRes.ok) {
              tpSlWarnings.push(
                `${kind === 'TAKE_PROFIT_MARKET' ? '止盈单' : '止损单'}失败：${extractExchangeError(condRes.data, condRes.status, '交易所拒单')}`
              );
              return null;
            }
            return String(condRes.data.orderId ?? '');
          };

          if (safeTp !== undefined) {
            const tpId = await submitProtectiveOrder('TAKE_PROFIT_MARKET', safeTp);
            if (tpId) takeProfitOrderId = tpId;
          }
          if (safeSl !== undefined) {
            const slId = await submitProtectiveOrder('STOP_MARKET', safeSl);
            if (slId) stopLossOrderId = slId;
          }
        }

        const tpSlNote =
          takeProfitOrderId || stopLossOrderId
            ? ` · 已挂保护单(${[takeProfitOrderId ? `TP #${takeProfitOrderId}` : null, stopLossOrderId ? `SL #${stopLossOrderId}` : null].filter(Boolean).join(' / ')})`
            : tpSlWarnings.length > 0
              ? ` · 提示：${tpSlWarnings.join('；')}`
              : '';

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
          marketType: 'FUTURES',
          futuresAction: effectiveFuturesAction,
          leverage: effectiveLeverage,
          takeProfitPrice: safeTp,
          stopLossPrice: safeSl,
          takeProfitOrderId,
          stopLossOrderId,
          tpSlWarning: tpSlWarnings.length > 0 ? tpSlWarnings.join('；') : undefined,
          message: `[Binance U本位合约 ${effectiveLeverage}x · ${actionLabel}] 委托成功 · 单号 #${exOrderId} (${rawStatus})${tpSlNote}`,
        };
      }

      const q: Record<string, string | number> = {
        symbol: normalized.nativeSymbol,
        side: effectiveSide,
        type: params.type,
        quantity: finalQty,
        newClientOrderId: clientOrderId,
      };
      if (params.type === 'LIMIT') {
        q.price = params.price.toFixed(meta.precision);
        q.timeInForce = 'GTC';
      }
      const binanceCfg = resolveBinanceConfig(env);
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
): Promise<{ ok: boolean; message: string }> {
  const env = params.env ?? process.env;
  const fetchImpl = params.fetchImpl ?? fetch;
  const status = evaluateExecutionStatus(env);
  const info = status.venues[params.venueId];

  if (params.venueId === 'paper') {
    return { ok: true, message: '模拟挂单已撤销。' };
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
      const binanceCfg =
        effectiveMarketType === 'FUTURES'
          ? resolveBinanceFuturesConfig(env)
          : resolveBinanceConfig(env);
      const req = buildBinanceSignedRequest({
        method: 'DELETE',
        path: effectiveMarketType === 'FUTURES' ? '/fapi/v1/order' : '/api/v3/order',
        queryParams: { symbol: normalized.nativeSymbol, orderId: params.exchangeOrderId },
        apiKey: sanitizeSecret(env.BINANCE_API_KEY),
        apiSecret: sanitizeSecret(env.BINANCE_API_SECRET),
        useTestnet: binanceCfg.useTestnet,
        baseUrlOverride: binanceCfg.baseUrl,
        proxyToken: binanceCfg.proxyToken,
      });
      const res = await sendSignedRequest(req, fetchImpl);
      return res.ok
        ? { ok: true, message: `Binance ${effectiveMarketType === 'FUTURES' ? '合约' : '现货'}委托 #${params.exchangeOrderId} 已撤销。` }
        : { ok: false, message: extractExchangeError(res.data, res.status, 'Binance 撤单失败') };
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
      return res.ok && String(res.data.code) === '0'
        ? { ok: true, message: `OKX 委托 #${params.exchangeOrderId} 已撤销。` }
        : { ok: false, message: extractExchangeError(res.data, res.status, 'OKX 撤单失败') };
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

export async function fetchVenueTransferHistory(
  venueId: ExchangeId,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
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

  const apiKey = sanitizeSecret(env.BINANCE_API_KEY);
  const apiSecret = sanitizeSecret(env.BINANCE_API_SECRET);
  const directions: WalletTransferDirection[] = ['MAIN_UMFUTURE', 'UMFUTURE_MAIN'];

  try {
    const settled = await Promise.allSettled(
      directions.map((dir) =>
        sendSignedRequest(
          buildBinanceSignedRequest({
            method: 'GET',
            path: '/sapi/v1/asset/transfer',
            queryParams: { type: dir, size: 15 },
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
    for (let i = 0; i < directions.length; i++) {
      const dir = directions[i];
      const item = settled[i];
      if (item.status !== 'fulfilled' || !item.value.ok) continue;
      const rows = Array.isArray(item.value.data.rows)
        ? (item.value.data.rows as Array<Record<string, unknown>>)
        : [];
      for (const row of rows) {
        const tranId = row.tranId !== undefined ? String(row.tranId) : `${dir}_${row.timestamp ?? Date.now()}`;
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
    return { ok: true, records: records.slice(0, 30) };
  } catch {
    return { ok: false, records: [], message: '拉取 Binance 划转历史失败。' };
  }
}
