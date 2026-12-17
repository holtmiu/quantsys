import type {
  ChartSelectedRegion,
  ExecutionMode,
  OrderSide,
  OrderType,
  RadarSignalActionability,
  StrategyMode,
  SymbolId,
  TargetDerivationKind,
  Timeframe,
} from '../types.ts';

export type AgentToolTier = 1 | 2 | 3;

export type AgentProviderId =
  | 'codex'
  | 'anthropic'
  | 'openai'
  | 'openai_compatible'
  | 'anthropic_compatible'
  | 'gemini'
  | 'deepseek'
  | 'openrouter'
  | 'ollama'
  | (string & {});

export type AgentProviderCategory =
  | 'CODEX_OPENAI'
  | 'ANTHROPIC'
  | 'CUSTOM_COMPATIBLE'
  | 'CLOUD_MULTI'
  | 'LOCAL_BRIDGE';

export type AgentWireApiMode = 'auto' | 'responses' | 'chat';

export type AgentReasoningEffort = 'auto' | 'low' | 'medium' | 'high';

export interface AgentProviderModelOption {
  id: string;
  label: string;
  note?: string;
}

export interface AgentProviderCatalogItem {
  id: AgentProviderId;
  name: string;
  shortLabel: string;
  category?: AgentProviderCategory;
  protocolLabel?: string;
  configured: boolean;
  isLocal?: boolean;
  isDynamicCustom?: boolean;
  supportsWireApiSwitch?: boolean;
  supportsReasoningEffort?: boolean;
  supportsModelDiscovery?: boolean;
  defaultWireApi?: AgentWireApiMode;
  defaultModel: string;
  models: AgentProviderModelOption[];
  envVarHint: string;
  requiredEnvVars?: string[];
  optionalEnvVars?: string[];
  missingEnvVars: string[];
  baseUrl?: string;
  endpointHost?: string;
  notes?: string;
}

export interface AgentProviderModelsResult {
  providerId: AgentProviderId;
  ok: boolean;
  source: 'live-api' | 'catalog-fallback';
  models: AgentProviderModelOption[];
  message?: string;
}

export interface AgentProviderTestResult {
  providerId: AgentProviderId;
  ok: boolean;
  latencyMs: number;
  endpointHost: string;
  missingEnvVars?: string[];
  discoveredModelCount?: number;
  sampleModels?: string[];
  message: string;
}

export type ContextChipKey =
  | 'symbol_tf'
  | 'strategy'
  | 'sa_sentiment'
  | 'selected_region'
  | 'order_ticket'
  | 'portfolio';

export interface ContextChipDescriptor {
  key: ContextChipKey;
  label: string;
  summary: string;
  available: boolean;
  enabled: boolean;
  preview: Record<string, unknown>;
}

export interface AmbientTicketDraft {
  symbol: SymbolId;
  side: OrderSide;
  orderType: OrderType;
  limitPrice: number;
  quantity: number;
  leverage: number;
  marketType: 'SPOT' | 'FUTURES';
  stopLossPrice?: number | null;
  takeProfitPrice?: number | null;
  takeProfit2Price?: number | null;
  riskBudgetPct: number;
  estimatedRr?: number | null;
  riskGateStatus: 'PASS' | 'BLOCKED';
  riskGateReason?: string;
}

export interface AmbientOpenOrderSummary {
  id: string;
  exchangeOrderId?: string;
  symbol: SymbolId;
  side: OrderSide;
  price: number;
  quantity: number;
  marketType?: 'SPOT' | 'FUTURES';
  executionChannel?: string;
  isStopLoss?: boolean;
  isTakeProfit?: boolean;
}

export interface AmbientPositionSummary {
  symbol: SymbolId;
  side: 'LONG' | 'SHORT';
  quantity: number;
  avgEntryPrice: number;
  marketValueUsd?: number;
  leverage?: number;
  hasStopLoss?: boolean;
  stopLossPrice?: number | null;
  sectorTag?: string;
  unrealizedPnlUsd?: number;
  unrealizedPnlPct?: number;
}

export interface AmbientTelemetrySummary {
  dealingRangePct: number;
  zone: 'PREMIUM' | 'EQUILIBRIUM' | 'DISCOUNT';
  ictBias: 'BULLISH' | 'BEARISH' | 'RANGING';
  maAlignment: 'BULLISH' | 'BEARISH' | 'MIXED';
  zScore20: number | null;
  zScoreLabel: string;
  keltnerState: 'ABOVE_UPPER' | 'BELOW_LOWER' | 'INSIDE';
  pocPrice: number | null;
  nearestResistance?: { label: string; price: number; distancePct: number } | null;
  nearestSupport?: { label: string; price: number; distancePct: number } | null;
  anomalyTriggers: string[];
}

export interface AmbientStrategyMatrixSummaryItem {
  strategyMode: StrategyMode;
  shortName: string;
  instantState: 'LONG' | 'SHORT' | 'NEUTRAL';
  longWinRatePct: number;
  longProfitFactor: number;
  shortWinRatePct: number;
  shortProfitFactor: number;
}

export interface AmbientSentimentSummary {
  eventCount: number;
  saCompositeScore: number | null;
  fundingRatePct?: number | null;
  oiChangePct24h?: number | null;
  topHeadlines: Array<{
    title: string;
    polarity: 'BULLISH' | 'NEUTRAL' | 'BEARISH';
    isOpinion?: boolean;
  }>;
}

export interface AmbientWorkspaceContext {
  workspaceMode: 'LIVE' | 'PAPER';
  executionMode: ExecutionMode;
  activeSymbol: SymbolId;
  activeTimeframe: Timeframe;
  currentPrice: number;
  change24hPct: number;
  activeStrategy: {
    mode: StrategyMode;
    name: string;
    presetName?: string;
    fastPeriod: number;
    slowPeriod: number;
    maType: 'EMA' | 'SMA';
    winRatePct?: number;
    profitFactor?: number;
    totalTrades?: number;
    longWinRatePct?: number;
    longProfitFactor?: number;
    shortWinRatePct?: number;
    shortProfitFactor?: number;
  };
  telemetrySummary?: AmbientTelemetrySummary | null;
  strategyMatrixSummary?: AmbientStrategyMatrixSummaryItem[];
  sentimentSummary?: AmbientSentimentSummary | null;
  selectedRegion?: Pick<
    ChartSelectedRegion,
    'barCount' | 'openPrice' | 'closePrice' | 'highPrice' | 'lowPrice' | 'priceChangePct' | 'rangePct'
  > | null;
  ticketDraft?: AmbientTicketDraft | null;
  portfolio: {
    totalEquityUsd: number;
    availableCashUsd: number;
    futuresCashUsd: number;
    totalEffectiveLeverage?: number;
    futuresNotionalUsd?: number;
    nakedPositionCount?: number;
    sectorConcentrationNote?: string;
    positions: AmbientPositionSummary[];
    openOrders: AmbientOpenOrderSummary[];
  };
  activeRadarSignal?: {
    id: string;
    kind: string;
    score: number;
    plainSummary: string;
    actionability?: RadarSignalActionability;
    direction?: 'LONG' | 'SHORT' | 'NEUTRAL';
    entryPrice?: number;
    stopLossPrice?: number;
    tp1Price?: number;
    tp2Price?: number;
    tp1Source?: TargetDerivationKind;
    tp2Source?: TargetDerivationKind;
    riskRewardRatio?: number;
  } | null;
  enabledChips?: ContextChipKey[];
}

export type ProposedActionType =
  | 'LONG'
  | 'SHORT'
  | 'REDUCE'
  | 'HEDGE_SHORT'
  | 'PROTECT_SL'
  | 'WAIT'
  | 'WATCH_ONLY'
  | 'NO_TRADE';

export interface ProposedActionCardPayload {
  symbol: SymbolId;
  timeframe: Timeframe;
  actionType: ProposedActionType;
  actionability?: RadarSignalActionability;
  canPrefill?: boolean;
  canProject?: boolean;
  title: string;
  thesisSummary: string;
  bullEvidence: string[];
  bearEvidence: string[];
  catalystSummary?: string;
  portfolioNote?: string;
  orderType?: OrderType;
  entryPrice?: number;
  stopLossPrice?: number;
  tp1Price?: number;
  tp2Price?: number;
  tp1Source?: TargetDerivationKind;
  tp2Source?: TargetDerivationKind;
  recommendedQty?: number;
  leverage?: number;
  riskBudgetPct?: number;
  maxStopLossUsd?: number;
  blendedRr?: number;
  postOrderAccountLeverage?: number;
}

export type AgentUiDirective =
  | {
      type: 'PROPOSE_ACTION_CARD';
      payload: ProposedActionCardPayload;
    }
  | {
      type: 'PROJECT_PLAN_ON_CHART';
      payload: {
        symbol: SymbolId;
        timeframe: Timeframe;
        direction: 'LONG' | 'SHORT';
        title: string;
        entryPrice: number;
        stopLossPrice: number;
        tp1Price?: number;
        tp2Price?: number;
        tp1Source?: TargetDerivationKind;
        tp2Source?: TargetDerivationKind;
        targetPrice: number;
        riskRewardRatio: number;
        entryMode?: 'DIRECT' | 'PULLBACK_LIMIT' | 'MOMENTUM_BREAKOUT';
        tag?: string;
      };
    }
  | {
      type: 'PREFILL_ORDER_TICKET';
      payload: {
        symbol: SymbolId;
        timeframe?: Timeframe;
        side: OrderSide;
        orderType: OrderType;
        limitPrice: number;
        stopLossPrice: number;
        takeProfitPrice: number;
        takeProfit2Price?: number;
        leverage?: number;
        riskBudgetPct?: number;
        actionability?: RadarSignalActionability;
        reason: string;
      };
    }
  | {
      type: 'SWITCH_ACTIVE_STRATEGY';
      payload: {
        strategyMode: StrategyMode;
        timeframe?: Timeframe;
        fastPeriod?: number;
        slowPeriod?: number;
        reason: string;
      };
    }
  | {
      type: 'CREATE_SMART_ALERT';
      payload: {
        symbol: SymbolId;
        targetPrice: number;
        condition: 'ABOVE' | 'BELOW';
        label: string;
        requireReversalConfirm?: boolean;
      };
    };

export interface AgentApprovalRequest {
  approvalId: string;
  toolName: 'exchange_cancel_open_order';
  title: string;
  summary: string;
  riskNotice: string;
  args: {
    orderId: string;
    symbol: SymbolId;
    reason: string;
    exchangeOrderId?: string;
  };
}

export interface AgentToolTraceItem {
  id: string;
  toolName: string;
  tier: AgentToolTier;
  status: 'running' | 'done' | 'error' | 'approval_required';
  args: Record<string, unknown>;
  resultSummary?: string;
  rawResult?: unknown;
  uiDirective?: AgentUiDirective;
  approvalRequest?: AgentApprovalRequest;
}

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  toolTraces?: AgentToolTraceItem[];
  uiDirectives?: AgentUiDirective[];
  pendingApproval?: AgentApprovalRequest | null;
  approvalResolution?: { status: 'APPROVED' | 'REJECTED'; message: string } | null;
  providerUsed?: string;
  modelUsed?: string;
}

export type AgentStreamEvent =
  | { type: 'meta'; provider: AgentProviderId; model: string }
  | { type: 'text-delta'; delta: string }
  | { type: 'tool-call'; id: string; toolName: string; tier: AgentToolTier; args: Record<string, unknown> }
  | {
      type: 'tool-result';
      id: string;
      toolName: string;
      tier: AgentToolTier;
      ok: boolean;
      summary: string;
      result: unknown;
      uiDirective?: AgentUiDirective;
      approvalRequest?: AgentApprovalRequest;
    }
  | { type: 'done'; finishReason?: string }
  | { type: 'error'; message: string };
