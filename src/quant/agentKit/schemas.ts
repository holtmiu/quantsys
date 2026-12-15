import { z } from 'zod';
import type { AgentToolTier } from './types.ts';

export const TimeframeSchema = z.enum(['1m', '5m', '15m', '1h', '4h', '1d', '1w']);
export const StrategyModeSchema = z.enum([
  'ORB_VWAP',
  'CONNORS_RSI2',
  'EWMAC_VOL_TARGET',
  'INTRADAY_ICT_SNIPER',
  'SWING_VOL_TREND',
  'MA_ICT_CONFLUENCE',
  'ICT_PRICE_ACTION',
  'MA_ONLY',
]);

export const InspectMarketStructureInput = z.object({
  symbol: z.string().min(1).describe('Trading symbol, e.g. BTC/USDT, ETH/USDT, NVDA.US'),
  timeframe: TimeframeSchema.default('15m').describe('K-line timeframe'),
});

export const InspectDerivativesAndNewsInput = z.object({
  symbol: z.string().min(1).describe('Trading symbol, e.g. BTC/USDT'),
});

export const BenchmarkStrategiesInput = z.object({
  symbol: z.string().min(1).describe('Trading symbol, e.g. BTC/USDT'),
  timeframe: TimeframeSchema.default('15m').describe('Timeframe to benchmark'),
  lookbackBars: z.number().int().min(80).max(1500).default(800).describe('Number of historical bars to benchmark'),
});

export const ExplainStrategyChecklistInput = z.object({
  symbol: z.string().min(1).describe('Trading symbol, e.g. BTC/USDT'),
  timeframe: TimeframeSchema.default('15m').describe('Timeframe to inspect'),
  strategyMode: StrategyModeSchema.optional().describe('Optional strategy mode to evaluate; defaults to active mode'),
});

export const GetPortfolioAndTicketDraftInput = z.object({
  includeOpenOrders: z.boolean().default(true).describe('Whether to include active open limit orders'),
});

export const SimulateOrderPlanInput = z.object({
  symbol: z.string().min(1).describe('Trading symbol, e.g. BTC/USDT'),
  side: z.enum(['BUY', 'SELL']).describe('Order direction: BUY (long) or SELL (short)'),
  entryPrice: z.number().positive().describe('Planned entry price'),
  stopLossPrice: z.number().positive().describe('Hard stop-loss trigger price'),
  tp1Price: z.number().positive().describe('First take-profit target (50% partial + breakeven)'),
  tp2Price: z.number().positive().optional().describe('Optional second take-profit target (remaining 50%)'),
  riskBudgetPct: z.number().min(0.1).max(5).default(0.5).describe('Risk budget % of total equity (e.g. 0.5 = 0.5%)'),
  leverage: z.number().min(1).max(20).default(1).describe('Leverage multiplier (1 for spot, 1-20 for futures)'),
  marketType: z.enum(['SPOT', 'FUTURES']).optional().describe('SPOT or FUTURES'),
});

export const UiProjectPlanOnChartInput = z.object({
  symbol: z.string().min(1).describe('Trading symbol'),
  timeframe: TimeframeSchema.default('15m').describe('Timeframe of the plan'),
  direction: z.enum(['LONG', 'SHORT']).describe('Trade direction'),
  title: z.string().min(1).max(80).describe('Short Chinese label for the chart banner'),
  entryPrice: z.number().positive().describe('Entry price'),
  stopLossPrice: z.number().positive().describe('Stop-loss price'),
  tp1Price: z.number().positive().describe('First take-profit price'),
  tp2Price: z.number().positive().optional().describe('Second take-profit price'),
  entryMode: z.enum(['DIRECT', 'PULLBACK_LIMIT', 'MOMENTUM_BREAKOUT']).default('PULLBACK_LIMIT'),
  tag: z.string().max(48).optional().describe('Optional concise note shown on chart banner'),
});

export const UiPrefillOrderTicketInput = z.object({
  symbol: z.string().min(1).describe('Trading symbol'),
  timeframe: TimeframeSchema.optional(),
  side: z.enum(['BUY', 'SELL']).describe('BUY or SELL'),
  orderType: z.enum(['LIMIT', 'MARKET']).default('LIMIT'),
  limitPrice: z.number().positive().describe('Entry price to prefill'),
  stopLossPrice: z.number().positive().describe('Stop-loss price to prefill'),
  takeProfitPrice: z.number().positive().describe('TP1 price to prefill'),
  takeProfit2Price: z.number().positive().optional().describe('Optional TP2 price'),
  leverage: z.number().min(1).max(20).default(1),
  riskBudgetPct: z.number().min(0.1).max(5).default(0.5),
  reason: z.string().min(2).max(160).describe('Concise rationale shown in ticket banner'),
});

export const UiSwitchActiveStrategyInput = z.object({
  strategyMode: StrategyModeSchema.describe('Target strategy plugin mode to activate'),
  timeframe: TimeframeSchema.optional().describe('Optional timeframe slot target'),
  fastPeriod: z.number().int().min(2).max(100).optional(),
  slowPeriod: z.number().int().min(5).max(250).optional(),
  reason: z.string().min(2).max(140).describe('Why switching to this strategy improves fit'),
});

export const UiCreateSmartAlertInput = z.object({
  symbol: z.string().min(1).describe('Trading symbol'),
  targetPrice: z.number().positive().describe('Alert trigger price'),
  condition: z.enum(['ABOVE', 'BELOW']).describe('Trigger when price crosses ABOVE or BELOW targetPrice'),
  label: z.string().min(1).max(60).describe('Short Chinese alert label'),
  requireReversalConfirm: z
    .boolean()
    .default(false)
    .describe('Wait for reversal wick or orderbook recovery after touching targetPrice'),
});

export const ExchangeCancelOpenOrderInput = z.object({
  orderId: z.string().min(1).describe('Local or exchange order ID to cancel'),
  symbol: z.string().min(1).describe('Symbol of the open order'),
  exchangeOrderId: z.string().optional().describe('Exchange-native order ID if known'),
  reason: z.string().min(2).max(140).describe('Clear reason why canceling this open order is requested'),
});

export type QuantToolName =
  | 'inspect_market_structure'
  | 'inspect_derivatives_and_news'
  | 'benchmark_strategies'
  | 'explain_strategy_checklist'
  | 'get_portfolio_and_ticket_draft'
  | 'simulate_order_plan'
  | 'ui_project_plan_on_chart'
  | 'ui_prefill_order_ticket'
  | 'ui_switch_active_strategy'
  | 'ui_create_smart_alert'
  | 'exchange_cancel_open_order';

export interface QuantToolSpec<T extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>> {
  name: QuantToolName;
  title: string;
  tier: AgentToolTier;
  requiresApproval: boolean;
  description: string;
  inputSchema: T;
}

export const QUANT_TOOL_DEFINITIONS: Record<QuantToolName, QuantToolSpec> = {
  inspect_market_structure: {
    name: 'inspect_market_structure',
    title: '盘面结构与筹码透视',
    tier: 1,
    requiresApproval: false,
    description:
      'Inspect causal ICT price action (premium/discount %, unconsumed FVG/OB, BOS/CHoCH/liquidity sweep, acceptance), EMA/MA alignment, RSI14, ATR14, and VPVR (POC/VAH/VAL) for a symbol and timeframe.',
    inputSchema: InspectMarketStructureInput,
  },
  inspect_derivatives_and_news: {
    name: 'inspect_derivatives_and_news',
    title: '衍生品与消息面叠加评估',
    tier: 1,
    requiresApproval: false,
    description:
      'Inspect futures funding rate, 24h OI change, ±1% orderbook Bid/Ask imbalance, CME weekend gap reference, and latest Seeking Alpha / market sentiment headlines.',
    inputSchema: InspectDerivativesAndNewsInput,
  },
  benchmark_strategies: {
    name: 'benchmark_strategies',
    title: '5套策略实时胜率赛马',
    tier: 1,
    requiresApproval: false,
    description:
      'Run all 5 QuantDesk strategy plugins on historical candles for a symbol & timeframe and return true position-level win rate %, profit factor (PF), Sharpe, net return %, max drawdown %, and long/short breakdown.',
    inputSchema: BenchmarkStrategiesInput,
  },
  explain_strategy_checklist: {
    name: 'explain_strategy_checklist',
    title: '策略触发与拦截检查单',
    tier: 1,
    requiresApproval: false,
    description:
      'Evaluate a symbol & timeframe under a specific strategy mode and return the plain-Chinese summary and 3-5 item pilot checklist (PASS/WAIT/WARN) explaining why a signal fired or is waiting.',
    inputSchema: ExplainStrategyChecklistInput,
  },
  get_portfolio_and_ticket_draft: {
    name: 'get_portfolio_and_ticket_draft',
    title: '读取账户持仓与下单台草稿',
    tier: 1,
    requiresApproval: false,
    description:
      'Read current workspace mode (LIVE/PAPER), account equity, available cash, open positions, open limit orders, and the active order ticket draft + risk gate status.',
    inputSchema: GetPortfolioAndTicketDraftInput,
  },
  simulate_order_plan: {
    name: 'simulate_order_plan',
    title: '以损定仓与风控预演',
    tier: 1,
    requiresApproval: false,
    description:
      'MANDATORY before recommending any concrete entry/SL/TP levels. Computes exact risk-budgeted order quantity, max stop-loss USD, TP1/TP2/blended 50-50 R:R, and pre-trade risk gate approval.',
    inputSchema: SimulateOrderPlanInput,
  },
  ui_project_plan_on_chart: {
    name: 'ui_project_plan_on_chart',
    title: '投影交易计划到主图',
    tier: 2,
    requiresApproval: false,
    description:
      'Project a validated long/short trade plan box (entry, stop-loss, TP1, TP2) directly onto the user K-line chart.',
    inputSchema: UiProjectPlanOnChartInput,
  },
  ui_prefill_order_ticket: {
    name: 'ui_prefill_order_ticket',
    title: '预填委托下单台（不直接提交）',
    tier: 2,
    requiresApproval: false,
    description:
      'Prefill a validated order plan into the right-hand Order Ticket for human review. NEVER submits an order automatically.',
    inputSchema: UiPrefillOrderTicketInput,
  },
  ui_switch_active_strategy: {
    name: 'ui_switch_active_strategy',
    title: '切换当前生效策略槽位',
    tier: 2,
    requiresApproval: false,
    description:
      'Switch the active strategy mode (and optional MA periods) bound to the current timeframe slot after benchmarking.',
    inputSchema: UiSwitchActiveStrategyInput,
  },
  ui_create_smart_alert: {
    name: 'ui_create_smart_alert',
    title: '创建智能触价提醒',
    tier: 2,
    requiresApproval: false,
    description:
      'Create a price alert on the chart (optionally with wick-rejection / orderbook recovery confirmation).',
    inputSchema: UiCreateSmartAlertInput,
  },
  exchange_cancel_open_order: {
    name: 'exchange_cancel_open_order',
    title: '撤销交易所挂单（需人工审批）',
    tier: 3,
    requiresApproval: true,
    description:
      'Tier-3 high-risk tool: Request cancellation of an active open order. Always pauses for explicit human approval before executing.',
    inputSchema: ExchangeCancelOpenOrderInput,
  },
};

export const QUANT_TOOL_NAMES = Object.keys(QUANT_TOOL_DEFINITIONS) as QuantToolName[];
