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
  submitStandaloneProtectiveTpSl,
  testVenueConnectivity,
} from './src/server/liveExecution.ts';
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
import {
  fetchRealKlines,
  fetchRealMultiAssetTickers,
  searchGlobalMarketSymbols,
} from './src/server/marketData.ts';
import { fetchBinanceDerivativesSentiment } from './src/server/derivativesData.ts';
import { explainChartWithAi } from './src/server/chartAi.ts';
import { getAgentProviderCatalog } from './src/server/agentProviders.ts';
import { runAgentChatStream } from './src/server/agentHarness.ts';
import {
  createMcpExpressHandler,
  updateMcpWorkspaceSnapshot,
} from './src/server/mcpServer.ts';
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
    const venueId = String(req.params.id ?? '') as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, message: '不支持的交易通道标识。' });
      return;
    }
    const result = await testVenueConnectivity(venueId, process.env);
    res.json(result);
  });

  app.get('/api/venues/:id/account', async (req, res) => {
    const venueId = String(req.params.id ?? '') as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, message: '不支持的交易通道标识。' });
      return;
    }
    const snapshot = await fetchLiveAccountSnapshot(venueId, process.env);
    res.json(snapshot);
  });

  app.get('/api/venues/:id/transfers', async (req, res) => {
    const venueId = String(req.params.id ?? '') as ExchangeId;
    if (!VALID_EXCHANGES.has(venueId)) {
      res.status(400).json({ ok: false, records: [], message: '不支持的交易通道标识。' });
      return;
    }
    const history = await fetchVenueTransferHistory(venueId, process.env);
    res.json(history);
  });

  app.get('/api/venues/:id/pnl-ledger', async (req, res) => {
    const venueId = String(req.params.id ?? '') as ExchangeId;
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
    const venueId = String(req.params.id ?? '') as ExchangeId;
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
    const venueId = String(req.params.id ?? '') as ExchangeId;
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
    const stopLossPrice =
      body.stopLossPrice !== undefined && body.stopLossPrice !== null && String(body.stopLossPrice) !== ''
        ? Number(body.stopLossPrice)
        : undefined;
    const takeProfitPrice =
      body.takeProfitPrice !== undefined && body.takeProfitPrice !== null && String(body.takeProfitPrice) !== ''
        ? Number(body.takeProfitPrice)
        : undefined;

    if (!Number.isFinite(quantity) || quantity <= 0) {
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

    const result = await submitStandaloneProtectiveTpSl({
      venueId: body.venueId,
      symbol: body.symbol,
      positionSide,
      quantity,
      markPrice,
      stopLossPrice,
      takeProfitPrice,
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
    res.json(payload);
  });

  app.get('/api/market/derivatives', async (req, res) => {
    const rawSymbol = String(req.query.symbol ?? 'BTC/USDT').trim().toUpperCase();
    const symbol: SymbolId = isValidCanonicalSymbol(rawSymbol) ? rawSymbol : 'BTC/USDT';
    const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';
    const payload = await fetchBinanceDerivativesSentiment(symbol, fetch, bypassCache);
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

  app.get('/api/agent/providers', (_req, res) => {
    const providers = getAgentProviderCatalog();
    const defaultProvider =
      providers.find((p) => p.id === 'gemini' && p.configured)?.id ??
      providers.find((p) => p.configured && !p.isLocal)?.id ??
      'gemini';
    res.json({
      ok: true,
      defaultProvider,
      mcpAuthConfigured: Boolean(String(process.env.MCP_AUTH_TOKEN || '').trim()),
      mcpEndpointPath: '/mcp',
      providers,
    });
  });

  app.post('/api/agent/context-sync', (req, res) => {
    const body = (req.body ?? {}) as { ambientContext?: AmbientWorkspaceContext };
    if (body.ambientContext && typeof body.ambientContext === 'object') {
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
      ollamaBaseUrl?: string;
    };

    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      res.status(400).json({ ok: false, message: '缺少有效对话消息。' });
      return;
    }

    if (body.ambientContext) {
      updateMcpWorkspaceSnapshot(body.ambientContext);
    }

    await runAgentChatStream({
      messages: body.messages,
      ambientContext: body.ambientContext ?? null,
      provider: body.provider,
      modelId: body.modelId,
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

  app.all('/mcp', createMcpExpressHandler(() => createLiveAgentToolDeps()));

  const httpServer = http.createServer(app);
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`QuantDesk server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
