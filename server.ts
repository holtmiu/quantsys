import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_KLINE_LIMIT_BY_TIMEFRAME,
  SYMBOLS,
  isValidCanonicalSymbol,
} from './src/quant/marketGenerator.ts';
import { buildVenueCatalog, normalizeVenueOrder } from './src/quant/venues.ts';
import { DEFAULT_RISK_CONFIG } from './src/quant/risk.ts';
import {
  DEFAULT_RADAR_SYMBOLS,
  DEFAULT_RADAR_THRESHOLDS,
  buildPortfolioRadarScan,
  getHigherTimeframe,
  isTradableRadarSymbol,
} from './src/quant/radarEngine.ts';
import {
  normalizeDeploymentStore,
  resolveDeployedStrategyForScan,
} from './src/quant/strategies/deploymentStore.ts';
import {
  cancelUnifiedOrder,
  evaluateExecutionStatus,
  executeUnifiedOrder,
  executeVenueWalletTransfer,
  fetchLiveAccountSnapshot,
  fetchUnifiedVenuePnlLedger,
  fetchVenueSymbolTrades,
  fetchVenueTransferHistory,
  getProtectionModuleHealth,
  submitStandaloneProtectiveTpSl,
  testVenueConnectivity,
} from './src/server/liveExecution.ts';
import {
  getOrderPlanById,
  listOrderPlans,
} from './src/server/orderPlanStore.ts';
import { globalBackgroundMonitor } from './src/server/backgroundMonitor.ts';
import {
  DEFAULT_LOCAL_USER_ID,
  globalServerPriceAlertStore,
  sanitizeUserId,
} from './src/server/priceAlertStore.ts';
import { AlertNotificationDispatcher } from './src/server/alertNotificationDispatcher.ts';
import {
  globalUsdmAlertWorker,
  readPersistedWorkerHeartbeat,
} from './src/server/usdmAlertWorker.ts';
import { buildAlertAutomationPayload } from './src/quant/alertTimeAndRules.ts';
import {
  runMarketEnvironmentFilter,
  type MarketEnvironmentFilterRequest,
} from './src/server/marketEnvironmentService.ts';
import {
  analyzeSeekingAlphaEvent,
  fetchSeekingAlphaFeed,
} from './src/server/seekingAlpha.ts';
import {
  ALL_SENTIMENT_PROVIDER_IDS,
  evaluateSentimentProviders,
  fetchUnifiedSentimentFeed,
  testSentimentProvider,
} from './src/server/sentimentGateway.ts';
import { fetchLiveOrderBook } from './src/server/orderBookData.ts';
import {
  fetchRealKlines,
  fetchRealMultiAssetTickers,
  searchGlobalMarketSymbols,
} from './src/server/marketData.ts';
import { fetchBinanceDerivativesSentiment } from './src/server/derivativesData.ts';
import {
  executeQuantTool,
  type QuantToolExecutionDeps,
} from './src/quant/agentKit/executor.ts';
import {
  deleteProvenanceRecord,
  listProvenanceRecords,
  saveProvenanceRecord,
  updateProvenanceRecord,
  validateProvenanceInput,
} from './src/server/provenanceLedger.ts';
import { evaluateProvenanceHealth } from './src/quant/provenance.ts';
import type {
  AgentProviderId,
  AmbientWorkspaceContext,
} from './src/quant/agentKit/types.ts';
import { getSymbolMeta } from './src/quant/marketGenerator.ts';
import type {
  AssetClass,
  Candle,
  ChartAiModelPreset,
  ChartIndicatorId,
  ExchangeId,
  ExecutionMode,
  FuturesMarginMode,
  FuturesOrderAction,
  MaType,
  MarketType,
  OrderRecord,
  OrderSide,
  OrderType,
  PositionRecord,
  ProvenanceHealthReport,
  RadarHoldingInput,
  RadarThresholds,
  RiskConfig,
  SentimentProviderId,
  StrategyMode,
  SymbolId,
  Timeframe,
  TradeStrategyProvenance,
  WalletTransferDirection,
} from './src/quant/types.ts';

const VALID_CHART_INDICATORS = new Set<ChartIndicatorId>([
  'strategy_ma',
  'ema_50',
  'ema_200',
  'sma_20',
  'bollinger',
  'vwap',
  'vpvr',
  'ict_structure',
  'strategy_alerts',
  'sentiment_layer',
  'position_trades',
  'volume',
  'rsi_14',
  'macd_12_26_9',
]);

const VALID_AI_MODEL_PRESETS = new Set<ChartAiModelPreset>([
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen-fast',
  'gemini-4-hydrogen-deep',
]);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VALID_TIMEFRAMES = new Set<Timeframe>(['1m', '5m', '15m', '1h', '4h', '1d', '1w', '1M']);
const radarLiveTradeHistoryCache = new Map<
  string,
  { ts: number; fills: Array<{ side: OrderSide; price: number; qty: number; timeSec: number }> }
>();
const VALID_ASSET_CLASSES = new Set<AssetClass>(['CRYPTO', 'US_HK_EQUITY', 'CN_ASHARE_FUTURES']);
const VALID_EXCHANGES = new Set<ExchangeId>([
  'paper',
  'binance',
  'okx',
  'bybit',
  'ibkr',
  'futu',
  'alpaca',
  'qmt',
  'ctp',
]);
const VALID_SENTIMENT_PROVIDERS = new Set<SentimentProviderId>(ALL_SENTIMENT_PROVIDER_IDS);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '128kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/exchanges/adapters', (_req, res) => {
    res.json({ adapters: buildVenueCatalog(process.env) });
  });

  app.get('/api/venues/execution-status', (_req, res) => {
    res.json(evaluateExecutionStatus(process.env));
  });

  app.post('/api/venues/:id/test', async (req, res) => {
    const venueId = String(req.params.id ?? '').trim().toLowerCase() as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, message: '不支持的交易通道标识。' });
      return;
    }
    const result = await testVenueConnectivity(venueId, process.env);
    res.json(result);
  });

  app.get('/api/venues/:id/account', async (req, res) => {
    const venueId = String(req.params.id ?? '').trim().toLowerCase() as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, message: '不支持的交易通道标识。' });
      return;
    }
    const snapshot = await fetchLiveAccountSnapshot(venueId, process.env);
    res.json(snapshot);
  });

  app.get('/api/venues/:id/transfers', async (req, res) => {
    const venueId = String(req.params.id ?? '').trim().toLowerCase() as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, records: [], message: '不支持的交易通道标识。' });
      return;
    }
    const history = await fetchVenueTransferHistory(venueId, process.env);
    res.json(history);
  });

  app.get('/api/venues/:id/pnl-ledger', async (req, res) => {
    const venueId = String(req.params.id ?? '').trim().toLowerCase() as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, message: '不支持的交易通道标识。' });
      return;
    }
    const rawDays = Number(req.query.days ?? 90);
    const lookbackDays = Number.isFinite(rawDays)
      ? Math.max(7, Math.min(365, Math.floor(rawDays)))
      : 90;
    const rawSymbols = typeof req.query.symbols === 'string' ? req.query.symbols : '';
    const extraSymbols = rawSymbols
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length > 0 && isValidCanonicalSymbol(s))
      .slice(0, 20);
    const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';

    const payload = await fetchUnifiedVenuePnlLedger({
      venueId,
      lookbackDays,
      extraSymbols,
      bypassCache,
      env: process.env,
    });
    res.json(payload);
  });

  app.post('/api/venues/:id/transfer', async (req, res) => {
    const venueId = String(req.params.id ?? '').trim().toLowerCase() as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, message: '不支持的交易通道标识。' });
      return;
    }
    const body = (req.body ?? {}) as {
      direction?: WalletTransferDirection;
      asset?: string;
      amount?: number;
    };
    const direction = body.direction as WalletTransferDirection;
    const asset = typeof body.asset === 'string' ? body.asset.trim().toUpperCase() : '';
    const amount = Number(body.amount);
    if (!direction || !asset || !Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({
        ok: false,
        venueId,
        direction: direction || 'MAIN_UMFUTURE',
        asset: asset || 'USDT',
        amount: 0,
        executionChannel: 'LIVE_API',
        status: 'FAILED',
        message: '请提供有效的划转方向、币种与大于 0 的划转金额。',
      });
      return;
    }
    const result = await executeVenueWalletTransfer({
      venueId,
      direction,
      asset,
      amount,
      env: process.env,
    });
    res.json(result);
  });

  app.get('/api/venues/:id/trades', async (req, res) => {
    const venueId = String(req.params.id ?? '').trim().toLowerCase() as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, message: '不支持的交易通道标识。' });
      return;
    }
    const rawSymbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
    if (!rawSymbol || !isValidCanonicalSymbol(rawSymbol)) {
      res.status(400).json({ ok: false, message: '缺少有效的标准交易标的 (symbol)。' });
      return;
    }
    const rawLimit = Number(req.query.limit ?? 200);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(500, Math.floor(rawLimit)))
      : 200;
    const rawQty = Number(req.query.currentQty);
    const rawPrice = Number(req.query.currentPrice);

    const payload = await fetchVenueSymbolTrades({
      venueId,
      symbol: rawSymbol as SymbolId,
      limit,
      currentQty: Number.isFinite(rawQty) && rawQty >= 0 ? rawQty : undefined,
      currentPrice: Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : undefined,
      env: process.env,
    });
    res.json(payload);
  });

  app.post('/api/orders/execute', async (req, res) => {
    const body = (req.body ?? {}) as {
      symbol?: SymbolId;
      venueId?: ExchangeId;
      side?: OrderSide;
      type?: OrderType;
      quantity?: number;
      price?: number;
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
      signalId?: string;
      signalTimestamp?: number;
      ideaKey?: string;
      riskBudgetReverified?: boolean;
      allowUnprotectedOpen?: boolean;
      provenance?: unknown;
      executionMode?: ExecutionMode;
      source?: 'MANUAL' | 'AUTO_MA_STRATEGY' | 'KILL_SWITCH';
      riskContext?: {
        accountEquityUsdt?: number;
        dailyPnlPct?: number;
        positions?: PositionRecord[];
        openOrders?: OrderRecord[];
        riskConfig?: Partial<RiskConfig>;
        circuitBreakerTripped?: boolean;
      };
    };

    if (!body.symbol || !isValidCanonicalSymbol(body.symbol)) {
      res.status(400).json({ approved: false, executed: false, message: '无效的交易标的。' });
      return;
    }
    if (!body.venueId || !VALID_EXCHANGES.has(body.venueId)) {
      res.status(400).json({ approved: false, executed: false, message: '无效的交易所/券商通道。' });
      return;
    }
    const side: OrderSide = body.side === 'SELL' ? 'SELL' : 'BUY';
    const type: OrderType = body.type === 'LIMIT' ? 'LIMIT' : 'MARKET';
    const marketType: MarketType | undefined =
      body.marketType === 'FUTURES'
        ? 'FUTURES'
        : body.marketType === 'SPOT'
          ? 'SPOT'
          : undefined;
    const futuresAction: FuturesOrderAction | undefined =
      body.futuresAction === 'OPEN_LONG' ||
      body.futuresAction === 'OPEN_SHORT' ||
      body.futuresAction === 'CLOSE_LONG' ||
      body.futuresAction === 'CLOSE_SHORT'
        ? body.futuresAction
        : undefined;
    const rawLeverage = Number(body.leverage);
    const leverage =
      Number.isFinite(rawLeverage) && rawLeverage >= 1
        ? Math.max(1, Math.min(20, Math.round(rawLeverage)))
        : undefined;
    const reduceOnly = typeof body.reduceOnly === 'boolean' ? body.reduceOnly : undefined;
    const marginMode: FuturesMarginMode | undefined =
      body.marginMode === 'ISOLATED'
        ? 'ISOLATED'
        : body.marginMode === 'CROSS'
          ? 'CROSS'
          : undefined;
    const rawTp = body.takeProfitPrice !== undefined ? Number(body.takeProfitPrice) : undefined;
    const rawSl = body.stopLossPrice !== undefined ? Number(body.stopLossPrice) : undefined;
    const rawRefPrice =
      body.referenceMarketPrice !== undefined ? Number(body.referenceMarketPrice) : undefined;
    const takeProfitPrice =
      rawTp !== undefined && Number.isFinite(rawTp) && rawTp > 0 ? rawTp : undefined;
    const stopLossPrice =
      rawSl !== undefined && Number.isFinite(rawSl) && rawSl > 0 ? rawSl : undefined;
    const referenceMarketPrice =
      rawRefPrice !== undefined && Number.isFinite(rawRefPrice) && rawRefPrice > 0
        ? rawRefPrice
        : undefined;
    const executionMode: ExecutionMode = body.executionMode === 'LIVE' ? 'LIVE' : 'PAPER';
    const source =
      body.source === 'AUTO_MA_STRATEGY' || body.source === 'KILL_SWITCH' ? body.source : 'MANUAL';
    const quantity = Number(body.quantity);
    const price = Number(body.price);

    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(price) || price <= 0) {
      res.status(400).json({
        approved: false,
        executed: false,
        message: '委托数量和委托价格必须为大于 0 的有效数字。',
      });
      return;
    }

    const rc = body.riskContext ?? {};
    const mergedRiskConfig: RiskConfig = {
      ...DEFAULT_RISK_CONFIG,
      ...(rc.riskConfig ?? {}),
    };
    const safePositions: PositionRecord[] = Array.isArray(rc.positions)
      ? rc.positions.filter(
          (p) =>
            p &&
            isValidCanonicalSymbol(p.symbol) &&
            Number.isFinite(p.quantity) &&
            p.quantity >= 0 &&
            Number.isFinite(p.avgEntryPrice)
        )
      : [];

    const safeOpenOrders: OrderRecord[] = Array.isArray(rc.openOrders)
      ? rc.openOrders.filter(
          (o) =>
            o &&
            o.status === 'OPEN' &&
            isValidCanonicalSymbol(o.symbol) &&
            Number.isFinite(o.quantity) &&
            o.quantity > 0 &&
            Number.isFinite(o.price) &&
            o.price > 0
        )
      : [];

    const safeClientOrderId =
      typeof body.clientOrderId === 'string' && /^[A-Za-z0-9_-]{4,32}$/.test(body.clientOrderId.trim())
        ? body.clientOrderId.trim()
        : undefined;
    const safePlanId =
      typeof body.planId === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(body.planId.trim())
        ? body.planId.trim()
        : undefined;
    const safeIdempotencyKey =
      typeof body.idempotencyKey === 'string' && /^[A-Za-z0-9_:-]{4,80}$/.test(body.idempotencyKey.trim())
        ? body.idempotencyKey.trim()
        : undefined;
    const rawSplitIdx = body.splitIndex !== undefined ? Number(body.splitIndex) : undefined;
    const rawSplitTotal = body.splitTotal !== undefined ? Number(body.splitTotal) : undefined;
    const rawPlanRisk = body.planTotalRiskUsd !== undefined ? Number(body.planTotalRiskUsd) : undefined;
    const rawPlanQty = body.planTotalQuantity !== undefined ? Number(body.planTotalQuantity) : undefined;

    const result = await executeUnifiedOrder({
      symbol: body.symbol,
      venueId: body.venueId,
      side,
      type,
      quantity,
      price,
      marketType,
      futuresAction,
      leverage,
      reduceOnly,
      marginMode,
      takeProfitPrice,
      stopLossPrice,
      referenceMarketPrice,
      clientOrderId: safeClientOrderId,
      planId: safePlanId,
      idempotencyKey: safeIdempotencyKey,
      splitIndex: rawSplitIdx !== undefined && Number.isFinite(rawSplitIdx) ? Math.floor(rawSplitIdx) : undefined,
      splitTotal: rawSplitTotal !== undefined && Number.isFinite(rawSplitTotal) ? Math.floor(rawSplitTotal) : undefined,
      splitReason: typeof body.splitReason === 'string' ? body.splitReason.trim().slice(0, 120) : undefined,
      planTotalRiskUsd: rawPlanRisk !== undefined && Number.isFinite(rawPlanRisk) && rawPlanRisk > 0 ? rawPlanRisk : undefined,
      planTotalQuantity: rawPlanQty !== undefined && Number.isFinite(rawPlanQty) && rawPlanQty > 0 ? rawPlanQty : undefined,
      signalId: typeof body.signalId === 'string' && body.signalId.trim().length > 0 ? body.signalId.trim().slice(0, 80) : undefined,
      signalTimestamp:
        body.signalTimestamp !== undefined && Number.isFinite(Number(body.signalTimestamp)) && Number(body.signalTimestamp) > 0
          ? Math.floor(Number(body.signalTimestamp))
          : undefined,
      ideaKey: typeof body.ideaKey === 'string' && body.ideaKey.trim().length > 0 ? body.ideaKey.trim().slice(0, 120) : undefined,
      riskBudgetReverified: body.riskBudgetReverified === true,
      allowUnprotectedOpen: body.allowUnprotectedOpen === true,
      executionMode,
      source,
      riskContext: {
        accountEquityUsdt:
          Number.isFinite(Number(rc.accountEquityUsdt)) && Number(rc.accountEquityUsdt) > 0
            ? Number(rc.accountEquityUsdt)
            : 100000,
        dailyPnlPct: Number.isFinite(Number(rc.dailyPnlPct)) ? Number(rc.dailyPnlPct) : 0,
        positions: safePositions,
        openOrders: safeOpenOrders,
        riskConfig: mergedRiskConfig,
        circuitBreakerTripped: Boolean(rc.circuitBreakerTripped),
      },
      env: process.env,
    });

    let savedProvenance: TradeStrategyProvenance | null = null;
    if (result.approved && result.executed && body.provenance && typeof body.provenance === 'object') {
      const mergedInput = {
        ...(body.provenance as Record<string, unknown>),
        symbol: body.symbol,
        venueId: body.venueId,
        executionMode,
        marketType: marketType ?? (body.symbol.endsWith(':PERP') ? 'FUTURES' : 'SPOT'),
        clientOrderId: result.clientOrderId || safeClientOrderId,
        exchangeOrderId: result.exchangeOrderId,
        filledEntryPrice: result.status === 'FILLED' ? result.filledPrice : undefined,
        // Never mark hasExchangeStopLoss=true unless the exchange actually confirmed an Algo SL order!
        hasExchangeStopLoss: executionMode === 'LIVE' ? Boolean(result.stopLossOrderId) : Boolean(stopLossPrice),
        hasExchangeTakeProfit: executionMode === 'LIVE' ? Boolean(result.takeProfitOrderId) : Boolean(takeProfitPrice),
        status: result.status === 'OPEN' ? 'OPEN' : 'ACTIVE',
      };
      const validated = validateProvenanceInput(mergedInput);
      if (validated.ok) {
        try {
          savedProvenance = saveProvenanceRecord(validated.record).record;
        } catch (err) {
          console.error('[QuantDesk] Failed to persist trade provenance:', err);
        }
      }
    }

    res.json({
      ...result,
      provenance: savedProvenance ?? undefined,
    });
  });

  app.post('/api/orders/cancel', async (req, res) => {
    const body = (req.body ?? {}) as {
      venueId?: ExchangeId;
      symbol?: SymbolId;
      exchangeOrderId?: string;
      marketType?: MarketType;
      isConditional?: boolean;
      clientAlgoId?: string;
    };
    if (
      !body.venueId ||
      !VALID_EXCHANGES.has(body.venueId) ||
      !body.symbol ||
      !isValidCanonicalSymbol(body.symbol) ||
      typeof body.exchangeOrderId !== 'string' ||
      body.exchangeOrderId.trim().length === 0 ||
      body.exchangeOrderId.length > 80
    ) {
      res.status(400).json({ ok: false, message: '撤单参数无效。' });
      return;
    }
    const result = await cancelUnifiedOrder({
      venueId: body.venueId,
      symbol: body.symbol,
      exchangeOrderId: body.exchangeOrderId.trim(),
      marketType: body.marketType === 'FUTURES' ? 'FUTURES' : body.marketType === 'SPOT' ? 'SPOT' : undefined,
      isConditional: body.isConditional === true,
      clientAlgoId:
        typeof body.clientAlgoId === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(body.clientAlgoId.trim())
          ? body.clientAlgoId.trim()
          : undefined,
      env: process.env,
    });
    if (result.ok) {
      try {
        const existing = listProvenanceRecords().records.find(
          (r) => r.exchangeOrderId && r.exchangeOrderId === body.exchangeOrderId?.trim()
        );
        if (existing) {
          updateProvenanceRecord(existing.id, { status: 'CANCELED' });
        }
      } catch {
        // Non-blocking ledger status sync
      }
    }
    res.json(result);
  });

  app.post('/api/orders/protect', async (req, res) => {
    const body = (req.body ?? {}) as {
      venueId?: ExchangeId;
      symbol?: SymbolId;
      positionSide?: 'LONG' | 'SHORT';
      quantity?: number;
      markPrice?: number;
      stopLossPrice?: number | null;
      takeProfitPrice?: number | null;
      closePosition?: boolean;
      planId?: string;
      provenanceId?: string;
    };

    if (
      !body.venueId ||
      !VALID_EXCHANGES.has(body.venueId) ||
      !body.symbol ||
      !isValidCanonicalSymbol(body.symbol)
    ) {
      res.status(400).json({ ok: false, message: '保护单参数无效：交易所或标的不合法。' });
      return;
    }

    const positionSide: 'LONG' | 'SHORT' = body.positionSide === 'SHORT' ? 'SHORT' : 'LONG';
    const quantity = Number(body.quantity);
    const markPrice = Number(body.markPrice);
    const closePosition = body.closePosition === true;
    const stopLossPrice =
      body.stopLossPrice !== undefined && body.stopLossPrice !== null && String(body.stopLossPrice) !== ''
        ? Number(body.stopLossPrice)
        : undefined;
    const takeProfitPrice =
      body.takeProfitPrice !== undefined && body.takeProfitPrice !== null && String(body.takeProfitPrice) !== ''
        ? Number(body.takeProfitPrice)
        : undefined;

    if (!closePosition && (!Number.isFinite(quantity) || quantity <= 0)) {
      res.status(400).json({ ok: false, message: '保护单数量必须大于 0。' });
      return;
    }
    if (!Number.isFinite(markPrice) || markPrice <= 0) {
      res.status(400).json({ ok: false, message: '缺少有效的参考市价。' });
      return;
    }
    if (
      (stopLossPrice !== undefined && (!Number.isFinite(stopLossPrice) || stopLossPrice <= 0)) ||
      (takeProfitPrice !== undefined && (!Number.isFinite(takeProfitPrice) || takeProfitPrice <= 0))
    ) {
      res.status(400).json({ ok: false, message: '止损/止盈触发价必须为正数。' });
      return;
    }

    const safePlanId =
      typeof body.planId === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(body.planId.trim())
        ? body.planId.trim()
        : undefined;

    const result = await submitStandaloneProtectiveTpSl({
      venueId: body.venueId,
      symbol: body.symbol,
      positionSide,
      quantity: Number.isFinite(quantity) ? quantity : 0,
      markPrice,
      stopLossPrice,
      takeProfitPrice,
      closePosition,
      planId: safePlanId,
      env: process.env,
    });

    if (result.ok) {
      try {
        const patch: Partial<TradeStrategyProvenance> = {};
        if (stopLossPrice !== undefined && result.stopLossOrderId) {
          patch.plannedStopLoss = stopLossPrice;
          patch.invalidationPrice = stopLossPrice;
          patch.hasExchangeStopLoss = true;
        }
        if (takeProfitPrice !== undefined && result.takeProfitOrderId) {
          patch.plannedTp1 = takeProfitPrice;
          patch.hasExchangeTakeProfit = true;
        }
        if (Object.keys(patch).length > 0) {
          const allRecords = listProvenanceRecords().records;
          const targetId =
            typeof body.provenanceId === 'string' && body.provenanceId.trim()
              ? body.provenanceId.trim()
              : allRecords.find(
                  (r) =>
                    r.executionMode === 'LIVE' &&
                    r.status === 'ACTIVE' &&
                    r.positionSide === positionSide &&
                    r.symbol.toUpperCase() === body.symbol!.toUpperCase()
                )?.id;
          if (targetId) {
            updateProvenanceRecord(targetId, patch);
          }
        }
      } catch {
        // Non-blocking provenance sync
      }
    }

    res.status(result.ok ? 200 : 400).json(result);
  });

  app.get('/api/orders/plans', (_req, res) => {
    try {
      const plans = listOrderPlans();
      res.json({
        ok: true,
        plans,
        protectionHealth: getProtectionModuleHealth(),
      });
    } catch {
      res.status(500).json({ ok: false, plans: [], message: '读取交易计划失败。' });
    }
  });

  app.get('/api/orders/plans/:planId', (req, res) => {
    const planId = String(req.params.planId ?? '').trim();
    if (!/^[A-Za-z0-9_-]{4,40}$/.test(planId)) {
      res.status(400).json({ ok: false, message: '无效的交易计划编号。' });
      return;
    }
    const plan = getOrderPlanById(planId);
    if (!plan) {
      res.status(404).json({ ok: false, message: '未找到该交易计划。' });
      return;
    }
    res.json({ ok: true, plan });
  });

  app.post('/api/orders/reconcile', async (req, res) => {
    const venueId = (req.body?.venueId ?? 'binance') as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, message: '无效的交易所通道。' });
      return;
    }
    const snapshot = await fetchLiveAccountSnapshot(venueId, process.env);
    res.json({
      ok: snapshot.ok,
      snapshot,
      plans: listOrderPlans(),
      protectionHealth: getProtectionModuleHealth(),
    });
  });

  app.get('/api/execution/protection-health', (_req, res) => {
    res.json({
      ok: true,
      ...getProtectionModuleHealth(),
    });
  });

  // ============================================================================
  // Trade Strategy Provenance Ledger & Independent Thesis Health Evaluation
  // ============================================================================
  const ledgerKlineCache = new Map<string, { fetchedAt: number; candles: Candle[] }>();
  const LEDGER_KLINE_TTL_MS = 30_000;

  app.get('/api/ledger', (_req, res) => {
    try {
      const { records } = listProvenanceRecords();
      res.json({ ok: true, records });
    } catch (err) {
      console.error('[QuantDesk] GET /api/ledger failed:', err);
      res.status(500).json({ ok: false, records: [], message: '读取策略烙印账本失败。' });
    }
  });

  app.post('/api/ledger', (req, res) => {
    const validated = validateProvenanceInput(req.body);
    if (!validated.ok) {
      res.status(400).json({ ok: false, message: validated.error ?? '策略烙印参数校验失败。' });
      return;
    }
    try {
      const { record: saved } = saveProvenanceRecord(validated.record);
      res.json({ ok: true, record: saved });
    } catch (err) {
      console.error('[QuantDesk] POST /api/ledger failed:', err);
      res.status(500).json({ ok: false, message: '保存策略烙印失败。' });
    }
  });

  app.patch('/api/ledger/:id', (req, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!id || id.length > 100 || !/^[A-Za-z0-9_.:-]+$/.test(id)) {
      res.status(400).json({ ok: false, message: '无效的烙印记录 ID。' });
      return;
    }
    try {
      const updated = updateProvenanceRecord(id, (req.body ?? {}) as Partial<TradeStrategyProvenance>);
      if (!updated) {
        res.status(404).json({ ok: false, message: '未找到对应的策略烙印记录。' });
        return;
      }
      res.json({ ok: true, record: updated });
    } catch (err) {
      console.error('[QuantDesk] PATCH /api/ledger failed:', err);
      res.status(500).json({ ok: false, message: '更新策略烙印失败。' });
    }
  });

  app.delete('/api/ledger/:id', (req, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!id || id.length > 100 || !/^[A-Za-z0-9_.:-]+$/.test(id)) {
      res.status(400).json({ ok: false, message: '无效的烙印记录 ID。' });
      return;
    }
    try {
      const removed = deleteProvenanceRecord(id);
      res.json({ ok: removed });
    } catch (err) {
      console.error('[QuantDesk] DELETE /api/ledger failed:', err);
      res.status(500).json({ ok: false, message: '删除策略烙印失败。' });
    }
  });

  app.post('/api/ledger/evaluate', async (req, res) => {
    const body = (req.body ?? {}) as {
      items?: Array<{
        key?: string;
        symbol?: string;
        positionSide?: 'LONG' | 'SHORT';
        isOpenOrder?: boolean;
        currentPrice?: number;
        entryPrice?: number;
        hasExchangeStopLoss?: boolean;
        provenanceId?: string;
        provenance?: unknown;
      }>;
    };
    const rawItems = Array.isArray(body.items) ? body.items.slice(0, 40) : [];
    if (rawItems.length === 0) {
      res.json({ ok: true, evaluatedAt: Date.now(), reports: {} });
      return;
    }

    const storedRecords = listProvenanceRecords().records;
    const recordMap = new Map<string, TradeStrategyProvenance>(
      storedRecords.map((r) => [r.id, r])
    );

    interface PreparedEvalItem {
      key: string;
      symbol: SymbolId;
      positionSide: 'LONG' | 'SHORT';
      isOpenOrder: boolean;
      currentPrice: number;
      entryPrice: number;
      hasExchangeStopLoss: boolean;
      provenance: TradeStrategyProvenance | null;
    }

    const prepared: PreparedEvalItem[] = [];
    const klinePairs = new Map<string, { symbol: SymbolId; timeframe: Timeframe }>();

    for (const item of rawItems) {
      if (!item || typeof item.key !== 'string' || !item.key.trim() || item.key.length > 140) continue;
      const sym = typeof item.symbol === 'string' ? item.symbol.trim().toUpperCase() : '';
      if (!sym || !isValidCanonicalSymbol(sym)) continue;
      let prov: TradeStrategyProvenance | null = null;
      if (typeof item.provenanceId === 'string' && recordMap.has(item.provenanceId)) {
        prov = recordMap.get(item.provenanceId) ?? null;
      } else if (item.provenance && typeof item.provenance === 'object') {
        const validated = validateProvenanceInput(item.provenance);
        if (validated.ok) prov = validated.record;
      }
      const positionSide: 'LONG' | 'SHORT' = item.positionSide === 'SHORT' ? 'SHORT' : 'LONG';
      const currentPrice = Number(item.currentPrice);
      const entryPrice = Number(item.entryPrice);
      prepared.push({
        key: item.key.trim(),
        symbol: sym,
        positionSide,
        isOpenOrder: Boolean(item.isOpenOrder),
        currentPrice: Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : 0,
        entryPrice: Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 0,
        hasExchangeStopLoss: Boolean(item.hasExchangeStopLoss),
        provenance: prov,
      });
      if (prov) {
        const pairKey = `${sym}::${prov.boundTimeframe}`;
        if (!klinePairs.has(pairKey)) {
          klinePairs.set(pairKey, { symbol: sym, timeframe: prov.boundTimeframe });
        }
      }
    }

    // Fetch distinct (symbol, boundTimeframe) K-lines in parallel with short 30s cache
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const klineResults = new Map<string, Candle[]>();
    await Promise.all(
      Array.from(klinePairs.entries()).map(async ([pairKey, { symbol, timeframe }]) => {
        const cached = ledgerKlineCache.get(pairKey);
        if (cached && nowMs - cached.fetchedAt < LEDGER_KLINE_TTL_MS && cached.candles.length >= 20) {
          klineResults.set(pairKey, cached.candles);
          return;
        }
        try {
          const fetched = await fetchRealKlines(symbol, timeframe, 180);
          if (fetched.candles && fetched.candles.length > 0) {
            ledgerKlineCache.set(pairKey, { fetchedAt: nowMs, candles: fetched.candles });
            klineResults.set(pairKey, fetched.candles);
          }
        } catch {
          if (cached?.candles) {
            klineResults.set(pairKey, cached.candles);
          }
        }
      })
    );

    const reports: Record<string, ProvenanceHealthReport> = {};
    for (const item of prepared) {
      const candles = item.provenance
        ? klineResults.get(`${item.symbol}::${item.provenance.boundTimeframe}`) ?? []
        : [];
      const fallbackPrice =
        item.currentPrice > 0
          ? item.currentPrice
          : candles.length > 0
            ? candles[candles.length - 1].close
            : item.entryPrice;
      reports[item.key] = evaluateProvenanceHealth({
        provenance: item.provenance,
        candles,
        currentPrice: fallbackPrice,
        isOpenOrder: item.isOpenOrder,
        hasExchangeStopLoss: item.hasExchangeStopLoss,
        nowSec,
      });
    }

    res.json({ ok: true, evaluatedAt: nowMs, reports });
  });

  app.get('/api/sentiment/providers', (_req, res) => {
    res.json({ providers: evaluateSentimentProviders(process.env) });
  });

  app.post('/api/sentiment/providers/:id/test', async (req, res) => {
    const providerId = String(req.params.id ?? '') as SentimentProviderId;
    if (!VALID_SENTIMENT_PROVIDERS.has(providerId)) {
      res.status(400).json({ ok: false, message: '不支持的舆情与新闻 API 标识。' });
      return;
    }
    const result = await testSentimentProvider(providerId, process.env);
    res.json(result);
  });

  app.get('/api/sentiment/feed', async (req, res) => {
    const rawSymbol = String(req.query.symbol ?? 'NVDA.US').trim().toUpperCase();
    const symbol: SymbolId = isValidCanonicalSymbol(rawSymbol) ? rawSymbol : 'NVDA.US';
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const rawProviders = typeof req.query.providers === 'string' ? req.query.providers : '';
    const requestedProviders = rawProviders
      .split(',')
      .map((p) => p.trim() as SentimentProviderId)
      .filter((p) => VALID_SENTIMENT_PROVIDERS.has(p));

    const payload = await fetchUnifiedSentimentFeed({
      symbol,
      enabledProviders: requestedProviders.length > 0 ? requestedProviders : ['seeking_alpha_rss'],
      forceRefresh,
      env: process.env,
    });
    res.json(payload);
  });

  app.get('/api/sentiment/seeking-alpha', async (req, res) => {
    const rawSymbol = String(req.query.symbol ?? 'NVDA.US').trim().toUpperCase();
    const symbol: SymbolId = isValidCanonicalSymbol(rawSymbol) ? rawSymbol : 'NVDA.US';
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const payload = await fetchSeekingAlphaFeed(symbol, forceRefresh);
    res.json(payload);
  });

  app.post('/api/sentiment/analyze', async (req, res) => {
    const body = (req.body ?? {}) as {
      symbol?: SymbolId;
      saTicker?: string;
      eventTitle?: string;
      eventSummary?: string;
      eventType?: string;
      author?: string;
      quantRating?: string;
      publishedAtIso?: string;
      marketContext?: {
        currentPrice?: number;
        eventBarPrice?: number | null;
        post1BarReturnPct?: number | null;
        post4BarReturnPct?: number | null;
        postToNowReturnPct?: number | null;
        volumeSpikeRatio?: number | null;
        maTrendLabel?: string;
      };
    };

    if (!body.symbol || !isValidCanonicalSymbol(body.symbol)) {
      res.status(400).json({ ok: false, error: '无效的交易标的。' });
      return;
    }
    if (typeof body.eventTitle !== 'string' || body.eventTitle.trim().length < 3 || body.eventTitle.length > 400) {
      res.status(400).json({ ok: false, error: '事件标题不能为空且不能超过 400 字符。' });
      return;
    }
    const mc = body.marketContext ?? {};
    const currentPrice = Number(mc.currentPrice);
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
      res.status(400).json({ ok: false, error: '缺少有效的当前市场价格上下文。' });
      return;
    }

    const result = await analyzeSeekingAlphaEvent({
      symbol: body.symbol,
      saTicker: typeof body.saTicker === 'string' ? body.saTicker.slice(0, 16) : body.symbol,
      eventTitle: body.eventTitle.trim(),
      eventSummary: typeof body.eventSummary === 'string' ? body.eventSummary.slice(0, 2000) : undefined,
      eventType: typeof body.eventType === 'string' ? body.eventType.slice(0, 24) : 'NEWS',
      author: typeof body.author === 'string' ? body.author.slice(0, 80) : undefined,
      quantRating: typeof body.quantRating === 'string' ? body.quantRating.slice(0, 40) : undefined,
      publishedAtIso:
        typeof body.publishedAtIso === 'string'
          ? body.publishedAtIso.slice(0, 40)
          : new Date().toISOString(),
      marketContext: {
        currentPrice,
        eventBarPrice: typeof mc.eventBarPrice === 'number' && Number.isFinite(mc.eventBarPrice) ? mc.eventBarPrice : null,
        post1BarReturnPct:
          typeof mc.post1BarReturnPct === 'number' && Number.isFinite(mc.post1BarReturnPct)
            ? mc.post1BarReturnPct
            : null,
        post4BarReturnPct:
          typeof mc.post4BarReturnPct === 'number' && Number.isFinite(mc.post4BarReturnPct)
            ? mc.post4BarReturnPct
            : null,
        postToNowReturnPct:
          typeof mc.postToNowReturnPct === 'number' && Number.isFinite(mc.postToNowReturnPct)
            ? mc.postToNowReturnPct
            : null,
        volumeSpikeRatio:
          typeof mc.volumeSpikeRatio === 'number' && Number.isFinite(mc.volumeSpikeRatio)
            ? mc.volumeSpikeRatio
            : null,
        maTrendLabel: typeof mc.maTrendLabel === 'string' ? mc.maTrendLabel.slice(0, 40) : undefined,
      },
    });

    if (!result.ok) {
      res.status(result.statusCode ?? 500).json({ ok: false, error: result.error });
      return;
    }
    res.json(result);
  });

  app.post('/api/ai/chart-explain', async (req, res) => {
    const body = (req.body ?? {}) as {
      mode?: 'breakdown' | 'qa';
      symbol?: SymbolId;
      symbolName?: string;
      timeframe?: Timeframe;
      precision?: number;
      currency?: string;
      candles?: Candle[];
      strategy?: {
        mode?: StrategyMode;
        maType?: MaType;
        fastPeriod?: number;
        slowPeriod?: number;
        ictSwingLookback?: number;
      };
      inspectedCandleTime?: number | null;
      selectedRegion?: { startTime?: number; endTime?: number } | null;
      activeIndicators?: string[];
      modelPreset?: string;
      question?: string;
      history?: Array<{ role?: string; content?: string }>;
      recentSentimentHeadline?: string;
    };

    const mode: 'breakdown' | 'qa' = body.mode === 'qa' ? 'qa' : 'breakdown';
    if (!body.symbol || !isValidCanonicalSymbol(body.symbol)) {
      res.status(400).json({ ok: false, mode, error: '无效的交易标的。' });
      return;
    }
    const timeframe: Timeframe =
      body.timeframe && VALID_TIMEFRAMES.has(body.timeframe) ? body.timeframe : '1h';

    const rawCandles = Array.isArray(body.candles) ? body.candles.slice(-260) : [];
    const safeCandles: Candle[] = rawCandles
      .filter(
        (c): c is Candle =>
          Boolean(c) &&
          Number.isFinite(Number(c.time)) &&
          Number.isFinite(Number(c.open)) &&
          Number.isFinite(Number(c.high)) &&
          Number.isFinite(Number(c.low)) &&
          Number.isFinite(Number(c.close)) &&
          Number(c.close) > 0
      )
      .map((c) => ({
        time: Number(c.time),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number.isFinite(Number(c.volume)) ? Math.max(0, Number(c.volume)) : 0,
      }));

    if (safeCandles.length < 15) {
      res.status(400).json({ ok: false, mode, error: '缺少足够的有效 K 线序列（至少 15 根）。' });
      return;
    }

    const rawStrategyMode = body.strategy?.mode;
    const strategyMode: StrategyMode =
      rawStrategyMode === 'MA_ONLY' ||
      rawStrategyMode === 'ICT_PRICE_ACTION' ||
      rawStrategyMode === 'MA_ICT_CONFLUENCE' ||
      rawStrategyMode === 'SWING_VOL_TREND' ||
      rawStrategyMode === 'INTRADAY_ICT_SNIPER' ||
      rawStrategyMode === 'ORB_VWAP' ||
      rawStrategyMode === 'CONNORS_RSI2' ||
      rawStrategyMode === 'EWMAC_VOL_TARGET'
        ? rawStrategyMode
        : 'MA_ICT_CONFLUENCE';
    const maType: MaType = body.strategy?.maType === 'SMA' ? 'SMA' : 'EMA';
    const fastPeriod = Math.max(2, Math.min(120, Math.floor(Number(body.strategy?.fastPeriod ?? 9))));
    const slowPeriod = Math.max(
      fastPeriod + 1,
      Math.min(250, Math.floor(Number(body.strategy?.slowPeriod ?? 26)))
    );
    const ictSwingLookback = Math.max(
      2,
      Math.min(8, Math.floor(Number(body.strategy?.ictSwingLookback ?? 3)))
    );

    const safeHistory = Array.isArray(body.history)
      ? body.history
          .filter(
            (h) =>
              h &&
              (h.role === 'user' || h.role === 'assistant') &&
              typeof h.content === 'string' &&
              h.content.trim().length > 0
          )
          .slice(-6)
          .map((h) => ({
            role: h.role as 'user' | 'assistant',
            content: String(h.content).slice(0, 500),
          }))
      : [];

    const question =
      typeof body.question === 'string' ? body.question.trim().slice(0, 360) : undefined;
    if (mode === 'qa' && (!question || question.length < 2)) {
      res.status(400).json({ ok: false, mode, error: '请输入至少 2 个字符的盘面提问。' });
      return;
    }

    const safeSelectedRegion =
      body.selectedRegion &&
      Number.isFinite(Number(body.selectedRegion.startTime)) &&
      Number.isFinite(Number(body.selectedRegion.endTime))
        ? {
            startTime: Number(body.selectedRegion.startTime),
            endTime: Number(body.selectedRegion.endTime),
          }
        : null;

    const safeActiveIndicators = Array.isArray(body.activeIndicators)
      ? Array.from(
          new Set(
            body.activeIndicators.filter((id): id is ChartIndicatorId =>
              VALID_CHART_INDICATORS.has(id as ChartIndicatorId)
            )
          )
        )
      : undefined;

    const safeModelPreset: ChartAiModelPreset =
      typeof body.modelPreset === 'string' &&
      VALID_AI_MODEL_PRESETS.has(body.modelPreset as ChartAiModelPreset)
        ? (body.modelPreset as ChartAiModelPreset)
        : 'gemini-4-hydrogen-fast';

    const rawPosCtx = (
      body as {
        positionContext?: {
          avgCostPrice?: number;
          quantity?: number;
          unrealizedPnlPct?: number;
          recentFills?: Array<{
            action?: string;
            price?: number;
            quantity?: number;
            timestamp?: number;
          }>;
        };
      }
    ).positionContext;

    const safePositionContext =
      rawPosCtx && typeof rawPosCtx === 'object'
        ? {
            avgCostPrice:
              typeof rawPosCtx.avgCostPrice === 'number' &&
              Number.isFinite(rawPosCtx.avgCostPrice) &&
              rawPosCtx.avgCostPrice > 0
                ? rawPosCtx.avgCostPrice
                : null,
            quantity:
              typeof rawPosCtx.quantity === 'number' &&
              Number.isFinite(rawPosCtx.quantity) &&
              rawPosCtx.quantity >= 0
                ? rawPosCtx.quantity
                : null,
            unrealizedPnlPct:
              typeof rawPosCtx.unrealizedPnlPct === 'number' &&
              Number.isFinite(rawPosCtx.unrealizedPnlPct)
                ? rawPosCtx.unrealizedPnlPct
                : null,
            recentFills: Array.isArray(rawPosCtx.recentFills)
              ? rawPosCtx.recentFills
                  .filter(
                    (f) =>
                      f &&
                      typeof f.action === 'string' &&
                      typeof f.price === 'number' &&
                      Number.isFinite(f.price) &&
                      typeof f.quantity === 'number' &&
                      Number.isFinite(f.quantity) &&
                      typeof f.timestamp === 'number' &&
                      Number.isFinite(f.timestamp)
                  )
                  .slice(0, 8)
                  .map((f) => ({
                    action: String(f.action).slice(0, 12),
                    price: Number(f.price),
                    quantity: Number(f.quantity),
                    timestamp: Number(f.timestamp),
                  }))
              : [],
          }
        : undefined;

    const { explainChartWithAi } = await import('./src/server/chartAi.ts');
    const rawProvider =
      typeof (body as { provider?: unknown }).provider === 'string'
        ? (String((body as { provider?: unknown }).provider).trim() as AgentProviderId)
        : undefined;
    const rawModelId =
      typeof (body as { modelId?: unknown }).modelId === 'string'
        ? String((body as { modelId?: unknown }).modelId).trim().slice(0, 120)
        : undefined;
    const rawWireApi = (body as { wireApi?: unknown }).wireApi;
    const safeWireApi =
      rawWireApi === 'responses' || rawWireApi === 'chat' || rawWireApi === 'auto'
        ? rawWireApi
        : undefined;
    const rawOllamaUrl =
      typeof (body as { ollamaBaseUrl?: unknown }).ollamaBaseUrl === 'string'
        ? String((body as { ollamaBaseUrl?: unknown }).ollamaBaseUrl).trim()
        : undefined;

    const result = await explainChartWithAi({
      mode,
      symbol: body.symbol,
      symbolName: typeof body.symbolName === 'string' ? body.symbolName.slice(0, 48) : undefined,
      timeframe,
      precision: Math.max(0, Math.min(6, Math.floor(Number(body.precision ?? 2)))),
      currency: typeof body.currency === 'string' ? body.currency.slice(0, 8) : 'USD',
      candles: safeCandles,
      strategy: {
        mode: strategyMode,
        maType,
        fastPeriod,
        slowPeriod,
        ictSwingLookback,
      },
      activeIndicators: safeActiveIndicators,
      inspectedCandleTime:
        typeof body.inspectedCandleTime === 'number' && Number.isFinite(body.inspectedCandleTime)
          ? body.inspectedCandleTime
          : null,
      selectedRegion: safeSelectedRegion,
      modelPreset: safeModelPreset,
      provider: rawProvider,
      modelId: rawModelId,
      wireApi: safeWireApi,
      ollamaBaseUrl: rawOllamaUrl,
      question,
      history: safeHistory,
      recentSentimentHeadline:
        typeof body.recentSentimentHeadline === 'string'
          ? body.recentSentimentHeadline.slice(0, 200)
          : undefined,
      positionContext: safePositionContext,
    });

    if (!result.ok) {
      res.status(result.statusCode ?? 500).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/venues/normalize-order', (req, res) => {
    const body = (req.body ?? {}) as {
      symbol?: SymbolId;
      venueId?: ExchangeId;
      side?: OrderSide;
      type?: OrderType;
      quantity?: number;
      price?: number;
      marketType?: MarketType;
      futuresAction?: FuturesOrderAction;
      leverage?: number;
      reduceOnly?: boolean;
      marginMode?: FuturesMarginMode;
    };
    const symbol: SymbolId =
      body.symbol && isValidCanonicalSymbol(body.symbol) ? body.symbol : 'BTC/USDT';
    const venueId: ExchangeId =
      body.venueId && VALID_EXCHANGES.has(body.venueId) ? body.venueId : 'paper';
    const side: OrderSide = body.side === 'SELL' ? 'SELL' : 'BUY';
    const type: OrderType = body.type === 'LIMIT' ? 'LIMIT' : 'MARKET';
    const quantity = Number(body.quantity ?? 1);
    const price = Number(body.price ?? 100);

    const normalized = normalizeVenueOrder({
      symbol,
      venueId,
      side,
      type,
      quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
      price: Number.isFinite(price) && price > 0 ? price : 100,
      marketType: body.marketType === 'FUTURES' ? 'FUTURES' : body.marketType === 'SPOT' ? 'SPOT' : undefined,
      futuresAction:
        body.futuresAction === 'OPEN_LONG' ||
        body.futuresAction === 'OPEN_SHORT' ||
        body.futuresAction === 'CLOSE_LONG' ||
        body.futuresAction === 'CLOSE_SHORT'
          ? body.futuresAction
          : undefined,
      leverage: Number.isFinite(Number(body.leverage)) ? Math.max(1, Math.min(20, Math.round(Number(body.leverage)))) : undefined,
      reduceOnly: typeof body.reduceOnly === 'boolean' ? body.reduceOnly : undefined,
      marginMode: body.marginMode === 'ISOLATED' ? 'ISOLATED' : 'CROSS',
      adapters: buildVenueCatalog(process.env),
    });
    res.json(normalized);
  });

  app.get('/api/market/search', async (req, res) => {
    const rawQuery = typeof req.query.q === 'string' ? req.query.q : '';
    const rawAsset = typeof req.query.assetClass === 'string' ? req.query.assetClass : 'ALL';
    const assetFilter: 'ALL' | AssetClass = VALID_ASSET_CLASSES.has(rawAsset as AssetClass)
      ? (rawAsset as AssetClass)
      : 'ALL';

    const result = await searchGlobalMarketSymbols({
      query: rawQuery,
      assetFilter,
    });
    res.json(result);
  });

  app.get('/api/market/tickers', async (req, res) => {
    const rawSymbols = typeof req.query.symbols === 'string' ? req.query.symbols : '';
    const requested = rawSymbols
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => isValidCanonicalSymbol(s));

    const targetSymbols =
      requested.length > 0 ? requested : SYMBOLS.map((s) => s.symbol);

    const payload = await fetchRealMultiAssetTickers(targetSymbols);
    if (payload.tickers && Object.keys(payload.tickers).length > 0 && payload.source.startsWith('live-')) {
      globalBackgroundMonitor.recordMarketDataTick();
    }
    res.json(payload);
  });

  app.get('/api/market/klines', async (req, res) => {
    const rawSymbol = String(req.query.symbol ?? 'BTC/USDT').trim().toUpperCase();
    const rawTf = String(req.query.timeframe ?? '1h') as Timeframe;
    const symbol: SymbolId = isValidCanonicalSymbol(rawSymbol) ? rawSymbol : 'BTC/USDT';
    const timeframe: Timeframe = VALID_TIMEFRAMES.has(rawTf) ? rawTf : '1h';
    const defaultLimit = DEFAULT_KLINE_LIMIT_BY_TIMEFRAME[timeframe];
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : defaultLimit;
    const limit = Math.max(
      60,
      Math.min(6000, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : defaultLimit)
    );

    const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';
    const payload = await fetchRealKlines(symbol, timeframe, limit, fetch, { bypassCache });
    if (Array.isArray(payload.candles) && payload.candles.length > 0 && payload.source.startsWith('live-')) {
      globalBackgroundMonitor.recordMarketDataTick();
    }
    res.json(payload);
  });

  app.get('/api/market/derivatives', async (req, res) => {
    const rawSymbol = String(req.query.symbol ?? 'BTC/USDT').trim().toUpperCase();
    const symbol: SymbolId = isValidCanonicalSymbol(rawSymbol) ? rawSymbol : 'BTC/USDT';
    const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';
    const payload = await fetchBinanceDerivativesSentiment(symbol, fetch, bypassCache);
    if (payload.supported) {
      globalBackgroundMonitor.recordMarketDataTick();
    }
    res.json(payload);
  });

  app.get('/api/market/orderbook', async (req, res) => {
    const rawSymbol = String(req.query.symbol ?? 'BTC/USDT').trim().toUpperCase();
    const symbol: SymbolId = isValidCanonicalSymbol(rawSymbol) ? rawSymbol : 'BTC/USDT';
    const rawMarketType = String(req.query.marketType ?? 'SPOT').trim().toUpperCase();
    const marketType = rawMarketType === 'FUTURES' ? 'FUTURES' : 'SPOT';
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 100;
    const limit = Number.isFinite(rawLimit) ? Math.max(20, Math.min(500, Math.floor(rawLimit))) : 100;
    const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';

    const payload = await fetchLiveOrderBook(symbol, marketType, limit, fetch, { bypassCache });
    if (payload.supported) {
      globalBackgroundMonitor.recordMarketDataTick();
    }
    res.json(payload);
  });

  app.post('/api/radar/scan', async (req, res) => {
    const body = req.body ?? {};
    const rawTf = String(body.timeframe ?? '1h') as Timeframe;
    const timeframe: Timeframe = VALID_TIMEFRAMES.has(rawTf) ? rawTf : '1h';

    const rawSymbols: string[] = Array.isArray(body.symbols)
      ? body.symbols.map((s: unknown) => String(s ?? '').trim().toUpperCase())
      : DEFAULT_RADAR_SYMBOLS;

    const validSymbols: SymbolId[] = [];
    const seen = new Set<string>();
    for (const sym of rawSymbols) {
      if (!isValidCanonicalSymbol(sym) || !isTradableRadarSymbol(sym) || seen.has(sym)) continue;
      seen.add(sym);
      validSymbols.push(sym);
      if (validSymbols.length >= 30) break;
    }
    const targetSymbols = validSymbols.length > 0 ? validSymbols : DEFAULT_RADAR_SYMBOLS;

    const holdings: RadarHoldingInput[] = Array.isArray(body.holdings)
      ? body.holdings
          .slice(0, 30)
          .map((h: Record<string, unknown>) => {
            const sym = String(h?.symbol ?? '').trim().toUpperCase();
            const qty = Number(h?.quantity ?? 0);
            const avg =
              h?.avgCostPrice !== null && h?.avgCostPrice !== undefined
                ? Number(h.avgCostPrice)
                : null;
            const numOrUndef = (v: unknown): number | undefined => {
              const n = Number(v);
              return v !== null && v !== undefined && Number.isFinite(n) && n > 0 ? n : undefined;
            };
            const numOrNull = (v: unknown): number | null => {
              const n = Number(v);
              return v !== null && v !== undefined && Number.isFinite(n) && n > 0 ? n : null;
            };
            return {
              symbol: sym,
              side: h?.side === 'SHORT' ? 'SHORT' : 'LONG',
              quantity: Number.isFinite(qty) && qty > 0 ? qty : 0,
              avgCostPrice: avg !== null && Number.isFinite(avg) && avg > 0 ? avg : null,
              marketValueUsd: Number.isFinite(Number(h?.marketValueUsd))
                ? Number(h.marketValueUsd)
                : undefined,
              source: h?.source === 'LIVE' ? 'LIVE' : 'PAPER',
              accountEquityUsd: numOrUndef(h?.accountEquityUsd),
              recentTrimCount72h: numOrUndef(h?.recentTrimCount72h),
              lastTrimTimeSec: numOrNull(h?.lastTrimTimeSec),
              lastTrimPrice: numOrNull(h?.lastTrimPrice),
              lastTrimQty: numOrNull(h?.lastTrimQty),
              recentAddCount72h: numOrUndef(h?.recentAddCount72h),
              lastAddTimeSec: numOrNull(h?.lastAddTimeSec),
              openExitOrderQty: numOrUndef(h?.openExitOrderQty),
            } as RadarHoldingInput;
          })
          .filter(
            (h: RadarHoldingInput) =>
              isValidCanonicalSymbol(h.symbol) &&
              isTradableRadarSymbol(h.symbol) &&
              h.quantity > 0
          )
      : [];

    // Best-effort 90s-cached live trade history enrichment for LIVE Binance holdings
    // that didn't already carry recent fill history from the active chart tab.
    const liveHoldingsNeedingHistory = holdings
      .filter((h) => h.source === 'LIVE' && !h.lastTrimTimeSec && !h.recentTrimCount72h)
      .slice(0, 6);
    if (liveHoldingsNeedingHistory.length > 0 && Boolean(process.env.BINANCE_API_KEY)) {
      const nowMs = Date.now();
      const nowUnixSec = Math.floor(nowMs / 1000);
      const win72hSec = 72 * 3600;
      const toSec = (ts: number) => (ts > 1e11 ? Math.floor(ts / 1000) : Math.floor(ts));
      await Promise.allSettled(
        liveHoldingsNeedingHistory.map(async (h) => {
          const cacheKey = `binance:${h.symbol}`;
          const cached = radarLiveTradeHistoryCache.get(cacheKey);
          let fills = cached && nowMs - cached.ts < 90_000 ? cached.fills : null;
          if (!fills) {
            const tradeRes = await fetchVenueSymbolTrades({
              venueId: 'binance',
              symbol: h.symbol,
              env: process.env,
            });
            if (tradeRes.ok && Array.isArray(tradeRes.fills)) {
              fills = tradeRes.fills.map((f) => ({
                side: f.side,
                price: f.price,
                qty: f.quantity,
                timeSec: toSec(f.timestamp),
              }));
              radarLiveTradeHistoryCache.set(cacheKey, { ts: nowMs, fills });
            }
          }
          if (!fills || fills.length === 0) return;
          const exitSide: OrderSide = h.side === 'SHORT' ? 'BUY' : 'SELL';
          const addSide: OrderSide = h.side === 'SHORT' ? 'SELL' : 'BUY';
          const recentTrims = fills
            .filter((f) => f.side === exitSide && nowUnixSec - f.timeSec <= win72hSec)
            .sort((a, b) => b.timeSec - a.timeSec);
          const recentAdds = fills
            .filter((f) => f.side === addSide && nowUnixSec - f.timeSec <= win72hSec)
            .sort((a, b) => b.timeSec - a.timeSec);
          if (recentTrims.length > 0) {
            h.recentTrimCount72h = recentTrims.length;
            h.lastTrimTimeSec = recentTrims[0].timeSec;
            h.lastTrimPrice = recentTrims[0].price;
            h.lastTrimQty = recentTrims[0].qty;
          }
          if (recentAdds.length > 0) {
            h.recentAddCount72h = recentAdds.length;
            h.lastAddTimeSec = recentAdds[0].timeSec;
          }
        })
      );
    }

    const macroBlackoutActive = Boolean(body.macroBlackoutActive);
    const macroEventLabel =
      typeof body.macroEventLabel === 'string' && body.macroEventLabel.trim().length > 0
        ? body.macroEventLabel.trim().slice(0, 80)
        : null;
    const rawSentimentBySymbol =
      body.sentimentBySymbol && typeof body.sentimentBySymbol === 'object'
        ? (body.sentimentBySymbol as Record<string, Record<string, unknown>>)
        : {};

    const rawCfg = (body.strategyConfig ?? {}) as Record<string, unknown>;
    const fastPeriod = Math.max(2, Math.min(50, Math.floor(Number(rawCfg.fastPeriod) || 9)));
    const slowPeriod = Math.max(fastPeriod + 1, Math.min(200, Math.floor(Number(rawCfg.slowPeriod) || 26)));
    const strategyMode: StrategyMode =
      rawCfg.strategyMode === 'MA_ONLY' ||
      rawCfg.strategyMode === 'ICT_PRICE_ACTION' ||
      rawCfg.strategyMode === 'MA_ICT_CONFLUENCE' ||
      rawCfg.strategyMode === 'SWING_VOL_TREND' ||
      rawCfg.strategyMode === 'INTRADAY_ICT_SNIPER' ||
      rawCfg.strategyMode === 'ORB_VWAP' ||
      rawCfg.strategyMode === 'CONNORS_RSI2' ||
      rawCfg.strategyMode === 'EWMAC_VOL_TARGET'
        ? rawCfg.strategyMode
        : 'MA_ICT_CONFLUENCE';
    const maType: MaType = rawCfg.maType === 'SMA' ? 'SMA' : 'EMA';

    const rawTh = (body.thresholds ?? {}) as Record<string, unknown>;
    const thresholds: RadarThresholds = {
      dropAlertPct: Math.max(
        1,
        Math.min(25, Number(rawTh.dropAlertPct) || DEFAULT_RADAR_THRESHOLDS.dropAlertPct)
      ),
      costDrawdownAlertPct: Math.max(
        1,
        Math.min(40, Number(rawTh.costDrawdownAlertPct) || DEFAULT_RADAR_THRESHOLDS.costDrawdownAlertPct)
      ),
      volumeSpikeMin: Math.max(
        1.2,
        Math.min(8, Number(rawTh.volumeSpikeMin) || DEFAULT_RADAR_THRESHOLDS.volumeSpikeMin)
      ),
    };

    const higherTimeframe = getHigherTimeframe(timeframe);
    const [tickerBatch, klineResults, htfKlineResults, derivResults] = await Promise.all([
      fetchRealMultiAssetTickers(targetSymbols).catch(() => ({
        source: 'simulated-feed' as const,
        tickers: {} as Record<string, { price: number; change24hPct: number }>,
      })),
      Promise.allSettled(
        targetSymbols.map((sym) => fetchRealKlines(sym, timeframe, 600, fetch, { bypassCache: true }))
      ),
      higherTimeframe
        ? Promise.allSettled(
            targetSymbols.map((sym) =>
              fetchRealKlines(sym, higherTimeframe, 300, fetch, { bypassCache: false })
            )
          )
        : Promise.resolve([] as PromiseSettledResult<Awaited<ReturnType<typeof fetchRealKlines>>>[]),
      Promise.allSettled(
        targetSymbols.map((sym) => fetchBinanceDerivativesSentiment(sym, fetch, false))
      ),
    ]);

    const patchLiveTick = (rawCandles: Candle[], livePrice: number | undefined): Candle[] => {
      if (!livePrice || !Number.isFinite(livePrice) || livePrice <= 0 || rawCandles.length === 0) {
        return rawCandles;
      }
      const last = rawCandles[rawCandles.length - 1];
      if (last && last.close > 0 && Math.abs(livePrice - last.close) / last.close <= 0.12) {
        return [
          ...rawCandles.slice(0, -1),
          {
            ...last,
            close: livePrice,
            high: Math.max(last.high, livePrice),
            low: Math.min(last.low, livePrice),
          },
        ];
      }
      return rawCandles;
    };

    const deploymentStore =
      body.deploymentStore && typeof body.deploymentStore === 'object'
        ? normalizeDeploymentStore(body.deploymentStore)
        : null;
    const overlayFlags = deploymentStore?.globalOverlays ?? (body.overlayFlags && typeof body.overlayFlags === 'object' ? body.overlayFlags : undefined);

    const items = targetSymbols
      .map((sym, idx) => {
        const r = klineResults[idx];
        if (r.status !== 'fulfilled' || !r.value || r.value.candles.length === 0) {
          return null;
        }
        const liveTicker = tickerBatch.tickers[sym];
        const syncedCandles = patchLiveTick(r.value.candles, liveTicker?.price);
        const htfRes = higherTimeframe ? htfKlineResults[idx] : undefined;
        const higherTimeframeCandles =
          htfRes && htfRes.status === 'fulfilled' && htfRes.value && htfRes.value.candles.length >= 25
            ? patchLiveTick(htfRes.value.candles, liveTicker?.price)
            : undefined;
        const derivRes = derivResults[idx];
        const derivatives =
          derivRes && derivRes.status === 'fulfilled' && derivRes.value?.supported
            ? derivRes.value
            : null;
        const symSentiment = rawSentimentBySymbol[sym];
        const saCompositeScore =
          symSentiment && Number.isFinite(Number(symSentiment.saCompositeScore))
            ? Number(symSentiment.saCompositeScore)
            : null;
        const latestAnchoredEvent =
          symSentiment?.latestAnchoredEvent && typeof symSentiment.latestAnchoredEvent === 'object'
            ? (symSentiment.latestAnchoredEvent as NonNullable<
                Parameters<typeof buildPortfolioRadarScan>[0]['items'][number]['latestAnchoredEvent']
              >)
            : null;
        const resolved = deploymentStore
          ? resolveDeployedStrategyForScan(deploymentStore, sym, timeframe)
          : null;
        return {
          symbol: sym,
          candles: syncedCandles,
          higherTimeframe: higherTimeframe ?? undefined,
          higherTimeframeCandles,
          livePrice: liveTicker?.price ?? r.value.quote?.price,
          change24hPct: liveTicker?.change24hPct ?? r.value.quote?.change24hPct,
          derivatives,
          saCompositeScore,
          latestAnchoredEvent,
          macroBlackoutActive,
          macroEventLabel,
          strategyConfig: resolved?.config,
          strategyProfile: resolved
            ? {
                id: resolved.preset.id,
                name: resolved.preset.name,
                slot: resolved.slot,
              }
            : undefined,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const scanResult = buildPortfolioRadarScan({
      timeframe,
      items,
      holdings,
      macroBlackoutActive,
      macroEventLabel,
      overlayFlags,
      strategyConfig: {
        strategyMode,
        fastPeriod,
        slowPeriod,
        maType,
        positionSizePct: 25,
        stopLossPct: 3.5,
        takeProfitPct: 7.5,
        atrFilterEnabled: true,
        atrPeriod: 14,
        commissionBps: 5,
        slippageBps: 2,
        initialCapital: 100000,
        allowShort: true,
        ictSwingLookback: Math.max(2, Math.min(8, Math.floor(Number(rawCfg.ictSwingLookback) || 3))),
      },
      thresholds,
    });

    res.json({ ok: true, scanResult });
  });

  // ── QuantDesk Agent Harness & Standard MCP Server (/mcp) ─────────────────
  const createLiveAgentToolDeps = (
    ambientContext?: AmbientWorkspaceContext | null
  ): QuantToolExecutionDeps => ({
    ambientContext: ambientContext ?? null,
    riskConfig: DEFAULT_RISK_CONFIG,
    fetchCandles: async (symbol, timeframe, limit) => {
      const targetLimit = limit ?? DEFAULT_KLINE_LIMIT_BY_TIMEFRAME[timeframe] ?? 600;
      const res = await fetchRealKlines(symbol, timeframe, targetLimit);
      return res.candles;
    },
    fetchDerivatives: async (symbol) => {
      return fetchBinanceDerivativesSentiment(symbol);
    },
    fetchSentiment: async (symbol) => {
      return fetchUnifiedSentimentFeed({
        symbol,
        enabledProviders: ALL_SENTIMENT_PROVIDER_IDS,
        env: process.env,
      });
    },
    searchLiveWeb: async ({ query, symbol, focus }) => {
      const { searchLiveMacroAndCatalysts } = await import('./src/server/liveWebSearch.ts');
      return searchLiveMacroAndCatalysts({
        query,
        symbol,
        focus,
        env: process.env,
      });
    },
    cancelExchangeOrder: async ({ orderId, symbol, exchangeOrderId }) => {
      const meta = getSymbolMeta(symbol);
      const matched = ambientContext?.portfolio.openOrders.find(
        (o) => o.id === orderId || (exchangeOrderId && o.exchangeOrderId === exchangeOrderId)
      );
      if (ambientContext?.workspaceMode === 'PAPER' || !exchangeOrderId) {
        return {
          ok: true,
          message: `已确认撤销 ${symbol} 委托单 #${orderId}`,
        };
      }
      const res = await cancelUnifiedOrder({
        venueId: meta.assetClass === 'CRYPTO' ? 'binance' : 'alpaca',
        symbol,
        exchangeOrderId,
        marketType: matched?.marketType,
        env: process.env,
      });
      return {
        ok: res.ok,
        message: res.message,
      };
    },
  });

  app.get('/api/agent/providers', async (_req, res) => {
    const { getAgentProviderCatalog, pickDefaultAgentProvider } = await import(
      './src/server/agentProviders.ts'
    );
    const providers = getAgentProviderCatalog();
    const defaultProvider = pickDefaultAgentProvider(providers);
    res.json({
      ok: true,
      defaultProvider,
      mcpAuthConfigured: Boolean(String(process.env.MCP_AUTH_TOKEN || '').trim()),
      mcpEndpointPath: '/mcp',
      providers,
    });
  });

  app.get('/api/agent/providers/:id/models', async (req, res) => {
    const providerId = decodeURIComponent(String(req.params.id || '')).trim() as AgentProviderId;
    const ollamaBaseUrl =
      typeof req.query.ollamaBaseUrl === 'string' ? req.query.ollamaBaseUrl : undefined;
    const { discoverProviderModels } = await import('./src/server/agentProviders.ts');
    const result = await discoverProviderModels(providerId, { ollamaBaseUrl });
    res.json(result);
  });

  app.post('/api/agent/providers/:id/test', async (req, res) => {
    const providerId = decodeURIComponent(String(req.params.id || '')).trim() as AgentProviderId;
    const body = (req.body ?? {}) as { ollamaBaseUrl?: string };
    const { testAgentProviderConnection } = await import('./src/server/agentProviders.ts');
    const result = await testAgentProviderConnection(providerId, {
      ollamaBaseUrl: body.ollamaBaseUrl,
    });
    res.json(result);
  });

  app.post('/api/agent/context-sync', async (req, res) => {
    const body = (req.body ?? {}) as { ambientContext?: AmbientWorkspaceContext };
    if (body.ambientContext && typeof body.ambientContext === 'object') {
      const { updateMcpWorkspaceSnapshot } = await import('./src/server/mcpServer.ts');
      updateMcpWorkspaceSnapshot(body.ambientContext);
    }
    res.json({ ok: true });
  });

  app.post('/api/agent/chat', async (req, res) => {
    const body = (req.body ?? {}) as {
      messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
      ambientContext?: AmbientWorkspaceContext | null;
      provider?: AgentProviderId;
      modelId?: string;
      wireApi?: 'auto' | 'responses' | 'chat';
      reasoningEffort?: 'auto' | 'low' | 'medium' | 'high';
      customSystemPrompt?: string;
      ollamaBaseUrl?: string;
    };

    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      res.status(400).json({ ok: false, message: '缺少有效对话消息。' });
      return;
    }

    if (body.ambientContext) {
      const { updateMcpWorkspaceSnapshot } = await import('./src/server/mcpServer.ts');
      updateMcpWorkspaceSnapshot(body.ambientContext);
    }

    const { runAgentChatStream } = await import('./src/server/agentHarness.ts');
    await runAgentChatStream({
      messages: body.messages,
      ambientContext: body.ambientContext ?? null,
      provider: body.provider,
      modelId: body.modelId,
      wireApi:
        body.wireApi === 'responses' || body.wireApi === 'chat' || body.wireApi === 'auto'
          ? body.wireApi
          : 'auto',
      reasoningEffort:
        body.reasoningEffort === 'low' ||
        body.reasoningEffort === 'medium' ||
        body.reasoningEffort === 'high' ||
        body.reasoningEffort === 'auto'
          ? body.reasoningEffort
          : 'auto',
      customSystemPrompt:
        typeof body.customSystemPrompt === 'string'
          ? body.customSystemPrompt.slice(0, 1600)
          : undefined,
      ollamaBaseUrl: body.ollamaBaseUrl,
      deps: createLiveAgentToolDeps(body.ambientContext ?? null),
      res,
    });
  });

  app.post('/api/agent/approve-tool', async (req, res) => {
    const body = (req.body ?? {}) as {
      toolName?: string;
      args?: Record<string, unknown>;
      ambientContext?: AmbientWorkspaceContext | null;
      approved?: boolean;
    };

    if (body.toolName !== 'exchange_cancel_open_order') {
      res.status(400).json({ ok: false, message: '仅支持 Tier-3 审批工具 exchange_cancel_open_order。' });
      return;
    }
    if (body.approved !== true) {
      res.json({ ok: true, status: 'REJECTED', message: '用户已拒绝撤单请求，未执行任何操作。' });
      return;
    }

    const result = await executeQuantTool('exchange_cancel_open_order', body.args ?? {}, {
      ...createLiveAgentToolDeps(body.ambientContext ?? null),
      approvalGranted: true,
    });
    res.json({
      ok: result.ok,
      summary: result.summary,
      data: result.data,
    });
  });

  let mcpHandlerPromise: Promise<express.RequestHandler> | null = null;
  app.all('/mcp', async (req, res, next) => {
    try {
      if (!mcpHandlerPromise) {
        mcpHandlerPromise = import('./src/server/mcpServer.ts').then(({ createMcpExpressHandler }) =>
          createMcpExpressHandler(() => createLiveAgentToolDeps())
        );
      }
      const handler = await mcpHandlerPromise;
      handler(req, res, next);
    } catch (err) {
      next(err);
    }
  });

  // Background Monitor API (Default: monitoringEnabled=true, advisoryEnabled=true, autoExecutionEnabled=false)
  app.get('/api/monitor/status', (_req, res) => {
    res.json({
      ok: true,
      status: globalBackgroundMonitor.getStatus(),
    });
  });

  app.get('/api/monitor/briefing', (_req, res) => {
    const status = globalBackgroundMonitor.getStatus();
    res.json({
      ok: true,
      briefing: status.latestBriefing ?? null,
      running: status.running,
      dataFresh: status.dataFresh,
    });
  });

  app.post('/api/monitor/permissions', (req, res) => {
    const body = (req.body ?? {}) as {
      monitoringEnabled?: boolean;
      advisoryEnabled?: boolean;
      autoExecutionEnabled?: boolean;
    };
    const permissions = globalBackgroundMonitor.updatePermissions({
      monitoringEnabled:
        typeof body.monitoringEnabled === 'boolean' ? body.monitoringEnabled : undefined,
      advisoryEnabled:
        typeof body.advisoryEnabled === 'boolean' ? body.advisoryEnabled : undefined,
      autoExecutionEnabled:
        typeof body.autoExecutionEnabled === 'boolean' ? body.autoExecutionEnabled : undefined,
    });
    res.json({ ok: true, permissions });
  });

  app.post('/api/monitor/ingest', (req, res) => {
    const body = (req.body ?? {}) as {
      timeframe?: Timeframe;
      scanResult?: import('./src/quant/types.ts').RadarScanResult | null;
      portfolioRisk?: import('./src/quant/types.ts').PortfolioRiskSnapshot | null;
    };
    const tf: Timeframe = body.timeframe ?? '15m';
    const result = globalBackgroundMonitor.ingestScanAndRisk({
      timeframe: tf,
      scanResult: body.scanResult ?? null,
      portfolioRisk: body.portfolioRisk ?? null,
    });
    res.json({
      ok: true,
      ...result,
      status: globalBackgroundMonitor.getStatus(),
    });
  });

  // ===========================================================================
  // Server-Side USD-M Price Alerts, Migration, Outbox & Worker Health (Strictly Read-Only Trading)
  // ===========================================================================
  const alertNotificationDispatcher = new AlertNotificationDispatcher(
    globalServerPriceAlertStore,
    { env: process.env }
  );

  const resolveAlertUserId = (req: express.Request): string => {
    const raw = req.header('x-openquant-user') ?? req.query.userId ?? DEFAULT_LOCAL_USER_ID;
    return sanitizeUserId(Array.isArray(raw) ? raw[0] : raw);
  };

  app.get('/api/price-alerts', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const alerts = globalServerPriceAlertStore.listAlerts(userId);
      const workerHealth =
        process.env.ALERT_WORKER_EMBEDDED === 'false'
          ? readPersistedWorkerHeartbeat() ?? globalUsdmAlertWorker.getHealthSnapshot()
          : globalUsdmAlertWorker.getHealthSnapshot();
      res.json({
        ok: true,
        userId,
        alerts,
        workerHealth,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '读取服务端提醒失败',
      });
    }
  });

  app.post('/api/price-alerts', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const created = globalServerPriceAlertStore.createAlert(userId, {
        symbol: String(body.symbol ?? ''),
        targetPrice: Number(body.targetPrice),
        condition: body.condition === 'ABOVE' ? 'ABOVE' : 'BELOW',
        currentPrice:
          body.currentPrice !== undefined ? Number(body.currentPrice) : undefined,
        label: typeof body.label === 'string' ? body.label : undefined,
        note: typeof body.note === 'string' ? body.note : undefined,
        source:
          body.source === 'CHART_CTX' || body.source === 'RADAR_PLAN'
            ? body.source
            : 'MANUAL',
        marketType:
          body.marketType === 'BINANCE_USDM_PERP' ||
          body.marketType === 'SPOT' ||
          body.marketType === 'EQUITY'
            ? body.marketType
            : undefined,
        contractSymbol:
          typeof body.contractSymbol === 'string' ? body.contractSymbol : undefined,
        priceType: body.priceType === 'MARK_PRICE' ? 'MARK_PRICE' : 'LAST_PRICE',
        confirmMode:
          body.confirmMode === 'CLOSE_5M_CONFIRM'
            ? 'CLOSE_5M_CONFIRM'
            : body.confirmMode === 'TOUCH_ONLY'
              ? 'TOUCH_ONLY'
              : undefined,
        requireReversalConfirm:
          typeof body.requireReversalConfirm === 'boolean'
            ? body.requireReversalConfirm
            : undefined,
        expiresAt:
          body.expiresAt === null
            ? null
            : typeof body.expiresAt === 'number'
              ? body.expiresAt
              : undefined,
        sessionFilter:
          body.sessionFilter === 'US_REGULAR' ||
          body.sessionFilter === 'US_EXTENDED' ||
          body.sessionFilter === 'ALL_24X7'
            ? body.sessionFilter
            : 'ALL_24X7',
        oneShot: typeof body.oneShot === 'boolean' ? body.oneShot : true,
        cooldownSec:
          typeof body.cooldownSec === 'number' ? body.cooldownSec : undefined,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
      });
      globalUsdmAlertWorker.syncSubscriptions();
      res.status(201).json({ ok: true, alert: created });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '创建服务端提醒失败',
      });
    }
  });

  app.patch('/api/price-alerts/:id', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const alertId = String(req.params.id ?? '').trim();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const updated = globalServerPriceAlertStore.updateAlert(userId, alertId, {
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        label: typeof body.label === 'string' ? body.label : undefined,
        note: typeof body.note === 'string' ? body.note : undefined,
        targetPrice:
          body.targetPrice !== undefined ? Number(body.targetPrice) : undefined,
        condition:
          body.condition === 'ABOVE' || body.condition === 'BELOW'
            ? body.condition
            : undefined,
        confirmMode:
          body.confirmMode === 'CLOSE_5M_CONFIRM' || body.confirmMode === 'TOUCH_ONLY'
            ? body.confirmMode
            : undefined,
        requireReversalConfirm:
          typeof body.requireReversalConfirm === 'boolean'
            ? body.requireReversalConfirm
            : undefined,
        expiresAt:
          body.expiresAt === null
            ? null
            : typeof body.expiresAt === 'number'
              ? body.expiresAt
              : undefined,
        sessionFilter:
          body.sessionFilter === 'US_REGULAR' ||
          body.sessionFilter === 'US_EXTENDED' ||
          body.sessionFilter === 'ALL_24X7'
            ? body.sessionFilter
            : undefined,
        cooldownSec:
          typeof body.cooldownSec === 'number' ? body.cooldownSec : undefined,
        oneShot: typeof body.oneShot === 'boolean' ? body.oneShot : undefined,
        rearm: body.rearm === true,
        currentPrice:
          body.currentPrice !== undefined ? Number(body.currentPrice) : undefined,
      });
      if (!updated) {
        res.status(404).json({ ok: false, error: '未找到该提醒或无访问权限' });
        return;
      }
      globalUsdmAlertWorker.syncSubscriptions();
      res.json({ ok: true, alert: updated });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '更新服务端提醒失败',
      });
    }
  });

  app.delete('/api/price-alerts/:id', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const alertId = String(req.params.id ?? '').trim();
      const deleted = globalServerPriceAlertStore.deleteAlert(userId, alertId);
      if (!deleted) {
        res.status(404).json({ ok: false, error: '未找到该提醒或无访问权限' });
        return;
      }
      globalUsdmAlertWorker.syncSubscriptions();
      res.json({ ok: true, deletedId: alertId });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '删除服务端提醒失败',
      });
    }
  });

  app.post('/api/price-alerts/migrate', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const body = (req.body ?? {}) as { alerts?: import('./src/quant/types.ts').ChartPriceAlert[] };
      const incoming = Array.isArray(body.alerts) ? body.alerts : [];
      const result = globalServerPriceAlertStore.migrateLocalAlerts(userId, incoming);
      globalUsdmAlertWorker.syncSubscriptions();
      res.json({ ok: true, userId, ...result });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '幂等迁移本地提醒失败',
      });
    }
  });

  app.get('/api/alert-events', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
      const events = globalServerPriceAlertStore.listEvents(userId, limit);
      res.json({ ok: true, userId, events });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '读取触价事件记录失败',
      });
    }
  });

  app.get('/api/notifications/config', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const config = globalServerPriceAlertStore.getUserChannelConfig(userId);
      const runtimeStatus = alertNotificationDispatcher.getRuntimeStatus(userId);
      res.json({ ok: true, userId, config, runtimeStatus });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '读取推送通道配置失败',
      });
    }
  });

  app.post('/api/notifications/config', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const config = globalServerPriceAlertStore.updateUserChannelConfig(userId, {
        inAppEnabled: typeof body.inAppEnabled === 'boolean' ? body.inAppEnabled : undefined,
        slackEnabled: typeof body.slackEnabled === 'boolean' ? body.slackEnabled : undefined,
        slackChannelLabel:
          typeof body.slackChannelLabel === 'string' ? body.slackChannelLabel : undefined,
        emailEnabled: typeof body.emailEnabled === 'boolean' ? body.emailEnabled : undefined,
        emailTo: typeof body.emailTo === 'string' ? body.emailTo : undefined,
      });
      const runtimeStatus = alertNotificationDispatcher.getRuntimeStatus(userId);
      res.json({ ok: true, userId, config, runtimeStatus });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '更新推送通道配置失败',
      });
    }
  });

  app.get('/api/notifications/outbox', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
      const outbox = globalServerPriceAlertStore.listOutbox(userId, limit);
      res.json({
        ok: true,
        userId,
        outbox,
        summary: globalServerPriceAlertStore.getOutboxSummary(),
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '读取投递队列失败',
      });
    }
  });

  app.post('/api/notifications/outbox/:id/retry', async (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const outboxId = String(req.params.id ?? '').trim();
      const reset = globalServerPriceAlertStore.resetOutboxItemForManualRetry(userId, outboxId);
      if (!reset) {
        res.status(404).json({ ok: false, error: '未找到该投递记录或无访问权限' });
        return;
      }
      const delivered = await alertNotificationDispatcher.deliverSingleOutboxItem(reset);
      res.json({ ok: true, item: delivered ?? reset });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '重试投递失败',
      });
    }
  });

  app.post('/api/notifications/test', async (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const result = await alertNotificationDispatcher.sendTestNotification(userId);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '测试推送失败',
      });
    }
  });

  app.get('/api/worker/health', (req, res) => {
    try {
      const userId = resolveAlertUserId(req);
      const embedded = process.env.ALERT_WORKER_EMBEDDED !== 'false';
      const persisted = readPersistedWorkerHeartbeat();
      const worker =
        !embedded && persisted ? persisted : globalUsdmAlertWorker.getHealthSnapshot();
      const nowMs = Date.now();
      const baseUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
      const exampleAutomationPayload = buildAlertAutomationPayload({
        eventId: 'evt_example_pltr_17788',
        symbol: 'PLTR/USDT:PERP',
        contractSymbol: 'PLTRUSDT',
        priceType: 'LAST_PRICE',
        source: 'BINANCE_USDM_WS',
        direction: 'BELOW',
        threshold: 177.88,
        triggerPrice: 177.85,
        latestPrice: 177.82,
        exchangeEventTimeMs: nowMs,
        triggerOrigin: 'REALTIME',
        dataQuality: 'LIVE',
        confirmMode: 'TOUCH_ONLY',
        reclaimed: false,
        detailUrl: `${baseUrl}/#terminal?symbol=PLTR%2FUSDT%3APERP&eventId=evt_example_pltr_17788`,
        note: '示例载荷（仅格式参考，非真实行情）',
      });
      res.json({
        ok: true,
        worker,
        heartbeatAgeMs: Math.max(0, nowMs - worker.lastHeartbeatAtMs),
        runtimeStatus: alertNotificationDispatcher.getRuntimeStatus(userId),
        exampleAutomationPayload,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '读取 Worker 心跳失败',
      });
    }
  });

  // Strictly read-only Market Environment Filter (盯盘 / 候选筛选 / 复盘，不触达任何实盘下单或提醒配置)
  app.get('/api/market/environment-filter', async (req, res) => {
    try {
      const forceRefresh = req.query.forceRefresh === 'true' || req.query.forceRefresh === '1';
      const rawWatchlist =
        typeof req.query.watchlist === 'string' && req.query.watchlist.trim()
          ? req.query.watchlist
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
      const snapshot = await runMarketEnvironmentFilter({
        watchlist: rawWatchlist,
        forceRefresh,
      });
      if (snapshot.marketRegime !== 'UNKNOWN') {
        globalBackgroundMonitor.recordMarketDataTick();
      }
      res.json({ ok: true, data: snapshot });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '市场环境过滤器计算失败',
      });
    }
  });

  app.post('/api/market/environment-filter', async (req, res) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as MarketEnvironmentFilterRequest;
      const snapshot = await runMarketEnvironmentFilter({
        watchlist: Array.isArray(body.watchlist) ? body.watchlist : undefined,
        thresholds: body.thresholds && typeof body.thresholds === 'object' ? body.thresholds : undefined,
        splitBatchesBySymbol:
          body.splitBatchesBySymbol && typeof body.splitBatchesBySymbol === 'object'
            ? body.splitBatchesBySymbol
            : undefined,
        events: Array.isArray(body.events) ? body.events : undefined,
        eventSourceStatus: body.eventSourceStatus,
        eventSourceNote: typeof body.eventSourceNote === 'string' ? body.eventSourceNote : undefined,
        forceRefresh: Boolean(body.forceRefresh),
      });
      if (snapshot.marketRegime !== 'UNKNOWN') {
        globalBackgroundMonitor.recordMarketDataTick();
      }
      res.json({ ok: true, data: snapshot });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '市场环境过滤器计算失败',
      });
    }
  });

  const httpServer = http.createServer(app);
  const isProd = process.env.NODE_ENV === 'production';
  const disableHmr = process.env.DISABLE_HMR === 'true';

  if (!isProd) {
    let viteMiddleware: express.RequestHandler | null = null;
    const viteReadyPromise = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: {
            middlewareMode: true,
            allowedHosts: true,
            hmr: disableHmr ? false : { server: httpServer },
            ...(disableHmr ? { ws: false as const, watch: null } : {}),
          },
          appType: 'spa',
        })
      )
      .then((vite) => {
        viteMiddleware = vite.middlewares;
        return vite.middlewares;
      })
      .catch((err) => {
        console.error('Failed to initialize Vite dev middleware:', err);
        throw err;
      });

    app.use(async (req, res, next) => {
      try {
        const mw = viteMiddleware ?? (await viteReadyPromise);
        mw(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const argv = process.argv.slice(2);
  let cliPort: number | null = null;
  let cliHost: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') {
      const next = Number(argv[i + 1]);
      if (Number.isFinite(next) && next > 0) cliPort = next;
      i++;
    } else if (arg.startsWith('--port=')) {
      const next = Number(arg.slice('--port='.length));
      if (Number.isFinite(next) && next > 0) cliPort = next;
    } else if (arg === '--host') {
      if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
        cliHost = argv[i + 1];
        i++;
      } else {
        cliHost = '0.0.0.0';
      }
    } else if (arg.startsWith('--host=')) {
      cliHost = arg.slice('--host='.length) || '0.0.0.0';
    }
  }
  const envPort = Number(process.env.PORT);
  const port = cliPort ?? (Number.isFinite(envPort) && envPort > 0 ? envPort : 3000);
  const host = cliHost ?? process.env.HOST ?? '0.0.0.0';

  httpServer.listen(port, host, () => {
    globalBackgroundMonitor.start();
    if (process.env.ALERT_WORKER_EMBEDDED !== 'false') {
      globalUsdmAlertWorker.start();
    }
    console.log(`QuantDesk server listening on http://${host}:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
