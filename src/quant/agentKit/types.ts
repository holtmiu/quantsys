import type {
  ChartSelectedRegion,
  ExecutionMode,
  OrderSide,
  OrderType,
  StrategyMode,
  SymbolId,
  Timeframe,
} from '../types.ts';

export type AgentToolTier = 1 | 2 | 3;

export type AgentProviderId =
  | 'gemini'
  | 'anthropic'
  | 'openai'
  | 'deepseek'
  | 'openrouter'
  | 'ollama';

export interface AgentProviderModelOption {
  id: string;
  label: string;
  note?: string;
}

export interface AgentProviderCatalogItem {
  id: AgentProviderId;
  name: string;
  shortLabel: string;
  configured: boolean;
  isLocal?: boolean;
  defaultModel: string;
  models: AgentProviderModelOption[];
  envVarHint: string;
  baseUrl?: string;
}

export type ContextChipKey =
  | 'symbol_tf'
  | 'strategy'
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
}

export interface AmbientPositionSummary {
  symbol: SymbolId;
  side: 'LONG' | 'SHORT';
  quantity: number;
  avgEntryPrice: number;
  unrealizedPnlUsd?: number;
  unrealizedPnlPct?: number;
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
  };
  selectedRegion?: Pick<
    ChartSelectedRegion,
    'barCount' | 'openPrice' | 'closePrice' | 'highPrice' | 'lowPrice' | 'priceChangePct' | 'rangePct'
  > | null;
  ticketDraft?: AmbientTicketDraft | null;
  portfolio: {
    totalEquityUsd: number;
    availableCashUsd: number;
    futuresCashUsd: number;
    positions: AmbientPositionSummary[];
    openOrders: AmbientOpenOrderSummary[];
  };
  activeRadarSignal?: {
    id: string;
    kind: string;
    score: number;
    plainSummary: string;
    entryPrice?: number;
    stopLossPrice?: number;
    tp1Price?: number;
    tp2Price?: number;
    riskRewardRatio?: number;
  } | null;
  enabledChips?: ContextChipKey[];
}

export type AgentUiDirective =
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
