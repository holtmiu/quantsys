export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d' | '1w' | '1M';

export type AssetClass = 'CRYPTO' | 'US_HK_EQUITY' | 'CN_ASHARE_FUTURES';

export type SymbolId = string;

export type MarketDataSource = 'live-binance' | 'live-yahoo' | 'live-multi' | 'simulated-feed';

export type ExchangeId =
  | 'paper'
  | 'binance'
  | 'okx'
  | 'bybit'
  | 'ibkr'
  | 'futu'
  | 'alpaca'
  | 'qmt'
  | 'ctp';

export interface Candle {
  /** Unix timestamp in seconds */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MarketTicker {
  symbol: SymbolId;
  name: string;
  assetClass: AssetClass;
  currency: 'USDT' | 'USD' | 'HKD' | 'CNY';
  price: number;
  change24hPct: number;
  high24h: number;
  low24h: number;
  volume24hQuote: number;
  exchangeSource: MarketDataSource;
}

export type MarketType = 'SPOT' | 'FUTURES';
export type FuturesOrderAction = 'OPEN_LONG' | 'OPEN_SHORT' | 'CLOSE_LONG' | 'CLOSE_SHORT';
export type FuturesMarginMode = 'CROSS' | 'ISOLATED';

export interface MarketSearchHit {
  symbol: SymbolId;
  name: string;
  assetClass: AssetClass;
  currency: 'USDT' | 'USD' | 'HKD' | 'CNY';
  defaultVenue: ExchangeId;
  exchangeLabel: string;
  lotSize: number;
  precision: number;
  qtyPrecision: number;
  contractMultiplier: number;
  settlementRule: 'T+0' | 'T+1';
  tradingHours: string;
  binancePair?: string;
  marketType?: MarketType;
  supportsShort?: boolean;
  livePrice?: number;
  changePct?: number;
  provider: 'eastmoney' | 'yahoo' | 'binance' | 'local';
}

export type MaType = 'EMA' | 'SMA';

export type StrategyMode =
  | 'MA_ONLY'
  | 'ICT_PRICE_ACTION'
  | 'MA_ICT_CONFLUENCE'
  | 'SWING_VOL_TREND'
  | 'INTRADAY_ICT_SNIPER'
  | 'ORB_VWAP'
  | 'CONNORS_RSI2'
  | 'EWMAC_VOL_TARGET';

export interface MaStrategyConfig {
  strategyMode?: StrategyMode;
  fastPeriod: number;
  slowPeriod: number;
  maType: MaType;
  positionSizePct: number;
  stopLossPct: number;
  takeProfitPct: number;
  atrFilterEnabled: boolean;
  atrPeriod: number;
  commissionBps: number;
  slippageBps: number;
  initialCapital: number;
  allowShort: boolean;
  /** ICT Price Action parameters */
  ictSwingLookback?: number;
  ictRequireDiscountPremium?: boolean;
  ictUseFvgEntry?: boolean;
  ictUseOrderBlockEntry?: boolean;
  ictUseLiquiditySweep?: boolean;
  /** Higher-timeframe EMA200 regime lock (blocks counter-trend left-side catches in INTRADAY_ICT_SNIPER) */
  htfTrendFilterEnabled?: boolean;
  /** ORB Opening Range window in minutes (default 30 min: 14:30-15:00 UTC US open) */
  orbMinutes?: number;
  /** Connors RSI(2) extreme oversold entry threshold (default 10) */
  rsiOversold?: number;
  /** Rob Carver EWMAC annualized volatility target % for inverse-vol position sizing (default 20%) */
  targetVolPct?: number;
}

export type IctDirection = 'BULLISH' | 'BEARISH';

export interface IctSwingPoint {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

export interface IctStructureEvent {
  id: string;
  index: number;
  time: number;
  type: 'BOS' | 'CHOCH';
  direction: IctDirection;
  brokenLevel: number;
  price: number;
}

export interface IctFvgZone {
  id: string;
  direction: IctDirection;
  startIndex: number;
  time: number;
  top: number;
  bottom: number;
  midpoint: number;
  sizePct: number;
  mitigated: boolean;
  mitigatedIndex: number | null;
  firstTouchedIndex?: number | null;
  hasDeparted?: boolean;
  consumedIndex?: number | null;
}

export interface IctOrderBlock {
  id: string;
  direction: IctDirection;
  index: number;
  time: number;
  high: number;
  low: number;
  midpoint: number;
  mitigated: boolean;
  mitigatedIndex: number | null;
  firstTouchedIndex?: number | null;
  hasDeparted?: boolean;
  consumedIndex?: number | null;
  triggerType: 'BOS' | 'CHOCH' | 'FVG';
}

export interface IctLiquiditySweep {
  id: string;
  index: number;
  time: number;
  kind: 'SSL_SWEEP' | 'BSL_SWEEP';
  sweptLevel: number;
  wickPrice: number;
  closePrice: number;
}

export interface IctDealingRange {
  rangeHigh: number;
  rangeLow: number;
  equilibrium: number;
  oteUpper: number;
  oteLower: number;
  currentPricePct: number;
  zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  inOteZone: boolean;
}

export type IctAcceptanceState = 'HIGH_ACCEPTANCE' | 'HIGH_REJECTION' | 'NEUTRAL';

export interface IctAnalysisResult {
  bias: 'BULLISH' | 'BEARISH' | 'RANGING';
  swings: IctSwingPoint[];
  structureEvents: IctStructureEvent[];
  fvgs: IctFvgZone[];
  orderBlocks: IctOrderBlock[];
  liquiditySweeps: IctLiquiditySweep[];
  dealingRange: IctDealingRange | null;
  activeBullishFvgs: IctFvgZone[];
  activeBearishFvgs: IctFvgZone[];
  activeBullishObs: IctOrderBlock[];
  activeBearishObs: IctOrderBlock[];
  /** Fresh zones eligible for pullback/entry selection: unmitigated, departed, and consumedIndex not yet passed */
  freshBullishFvgs?: IctFvgZone[];
  freshBearishFvgs?: IctFvgZone[];
  freshBullishObs?: IctOrderBlock[];
  freshBearishObs?: IctOrderBlock[];
  /** Number of consecutive recent bars consolidating in upper premium hugging EMA9/EMA26 */
  highConsolidationBars?: number;
  /** Distinguishes high-level acceptance (以横代跌) vs genuine top rejection (真见顶) */
  acceptanceState?: IctAcceptanceState;
  acceptanceNote?: string | null;
}

export interface ChartAiPriceLevel {
  label: string;
  price: number;
  kind: 'SUPPORT' | 'RESISTANCE' | 'INVALIDATION' | 'TARGET';
  reason: string;
}

export interface ChartAiBreakdown {
  bias: 'BULLISH' | 'NEUTRAL' | 'BEARISH';
  confidencePct: number;
  headline: string;
  marketStructureSummary: string;
  maAnalysis: string;
  ictAnalysis: string;
  actionablePlan: string;
  keyLevels: ChartAiPriceLevel[];
  riskWarnings: string[];
  model: string;
  generatedAt: number;
}

export interface ChartAiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  keyLevels?: ChartAiPriceLevel[];
  model?: string;
}

export interface BacktestTrade {
  id: string;
  /** Shared identifier linking partial TP1 exits and final closes of the same opened position */
  positionId?: string;
  side: 'LONG' | 'SHORT';
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  pnlUsdt: number;
  pnlPct: number;
  commissionUsdt: number;
  exitReason:
    | 'MA_CROSS'
    | 'ICT_REVERSAL'
    | 'STOP_LOSS'
    | 'TAKE_PROFIT'
    | 'TRAILING_STOP'
    | 'TP1_PARTIAL'
    | 'END_OF_DATA';
  entryTag?: string;
  barsHeld: number;
}

export interface SignalMarker {
  time: number;
  type: 'BUY' | 'SELL' | 'STOP_LOSS' | 'TAKE_PROFIT';
  price: number;
  label: string;
}

export interface EquityPoint {
  time: number;
  equity: number;
  drawdownPct: number;
  benchmarkEquity: number;
}

export interface DirectionPerfStats {
  trades: number;
  wins: number;
  winRatePct: number;
  profitFactor: number;
  netPnlUsdt: number;
}

export interface BacktestMetrics {
  totalReturnPct: number;
  annualizedReturnPct: number;
  buyAndHoldReturnPct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  winRatePct: number;
  profitFactor: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  avgHoldBars: number;
  totalCommissionUsdt: number;
  finalEquity: number;
  longStats?: DirectionPerfStats;
  shortStats?: DirectionPerfStats;
}

export interface BacktestResult {
  metrics: BacktestMetrics;
  trades: BacktestTrade[];
  equityCurve: EquityPoint[];
  markers: SignalMarker[];
  fastMa: (number | null)[];
  slowMa: (number | null)[];
  ictAnalysis?: IctAnalysisResult;
}

export type FactorId = 'MOM_20' | 'MR_Z20' | 'VOL_ADJ_TREND' | 'VP_DIVERGENCE';

export interface FactorSeriesPoint {
  time: number;
  zScore: number;
  forwardReturnPct: number | null;
}

export interface FactorEvaluation {
  id: FactorId;
  name: string;
  category: '趋势动量' | '均值回归' | '波动率调整' | '量价微结构';
  formula: string;
  description: string;
  ic: number;
  rankIc: number;
  icir: number;
  longShortSpreadPct: number;
  currentZScore: number;
  signalBias: '看多' | '中性' | '看空';
  series: FactorSeriesPoint[];
}

export type OrderSide = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT';
export type OrderStatus = 'FILLED' | 'OPEN' | 'REJECTED' | 'CANCELED';
export type ExecutionMode = 'PAPER' | 'LIVE';
export type OrderExecutionChannel = 'PAPER_SIM' | 'TESTNET_API' | 'LIVE_API';

export type OrderLifecycleState =
  | 'ENTRY_PENDING'
  | 'ENTRY_PARTIALLY_FILLED'
  | 'ENTRY_FILLED'
  | 'PROTECTION_PENDING'
  | 'PARTIALLY_PROTECTED'
  | 'PROTECTED'
  | 'UNPROTECTED'
  | 'PROTECTION_FAILED'
  | 'CANCELLED'
  | 'CLOSED'
  | 'RECONCILING'
  | 'UNKNOWN';

export type ProtectiveLegStatus =
  | 'PENDING_ENTRY_FILL'
  | 'SUBMITTING'
  | 'VERIFIED_ACTIVE'
  | 'TRIGGERED'
  | 'CANCELLED'
  | 'FAILED'
  | 'UNVERIFIED';

export interface ProtectiveOrderLeg {
  id?: string;
  planId?: string;
  symbol?: SymbolId;
  venueId?: ExchangeId;
  side?: OrderSide;
  kind: 'STOP_LOSS' | 'TAKE_PROFIT';
  orderType: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
  algoId?: string;
  exchangeOrderId?: string;
  clientAlgoId: string;
  triggerPrice: number;
  activatePrice?: number;
  quantity?: number;
  closePosition?: boolean;
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  positionSide?: 'BOTH' | 'LONG' | 'SHORT';
  reduceOnly?: boolean;
  status: ProtectiveLegStatus;
  exchangeStatus?: string;
  verifiedOnExchange: boolean;
  verifiedAt?: number;
  httpStatus?: number;
  errorCode?: string | number;
  errorMessage?: string;
  deterministicFailure?: boolean;
  createdAt?: number;
  updatedAt: number;
}

export interface OrderPlanEntryLeg {
  legIndex: number;
  splitIndex?: number;
  splitTotal?: number;
  clientOrderId: string;
  exchangeOrderId?: string;
  side?: OrderSide;
  type?: OrderType;
  price: number;
  quantity: number;
  executedQty: number;
  avgFillPrice?: number;
  takeProfitTarget?: number;
  status: 'PENDING' | 'OPEN' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'REJECTED' | 'TIMEOUT_RECONCILING';
  message?: string;
  updatedAt: number;
}

export interface OrderPlanRecord {
  planId: string;
  idempotencyKey?: string;
  venueId: ExchangeId;
  symbol: SymbolId;
  nativeSymbol?: string;
  executionMode?: ExecutionMode;
  marketType: MarketType;
  futuresAction?: FuturesOrderAction;
  direction: 'LONG' | 'SHORT';
  leverage: number;
  totalQuantity?: number;
  totalTargetQuantity: number;
  filledQuantity: number;
  protectedSlQuantity: number;
  protectedTpQuantity: number;
  protectionCoveragePct: number;
  plannedEntryPrice: number;
  plannedStopLoss?: number;
  plannedTakeProfit?: number;
  plannedTakeProfit2?: number;
  plannedTp1?: number;
  plannedTp2?: number;
  plannedRiskUsd?: number;
  sharedRiskBudgetUsd?: number;
  estimatedNotionalUsd?: number;
  estimatedInitialMarginUsd?: number;
  estimatedFeeAndSlippageUsd?: number;
  splitReason?: string;
  lifecycleState: OrderLifecycleState;
  entryLegs: OrderPlanEntryLeg[];
  protectiveLegs: ProtectiveOrderLeg[];
  provenanceId?: string;
  strategySignalId?: string;
  strategySummary?: string;
  /** Signal / idea tracking for backend stop-loss re-entry guard */
  signalId?: string;
  signalTimestamp?: number;
  ideaKey?: string;
  exitReason?: 'STOP_LOSS' | 'TAKE_PROFIT' | 'MANUAL_CLOSE' | 'CANCELLED';
  stoppedOutAt?: number;
  reconcileNotes?: string[];
  createdAt: number;
  updatedAt: number;
}

export type SyncHealthState =
  | 'IDLE'
  | 'LOADING'
  | 'SYNCED'
  | 'STALE'
  | 'SYNC_ERROR'
  | 'EMPTY_CONFIRMED';

export interface ReconciliationDiffItem {
  category: 'ORDER' | 'CONDITIONAL_ORDER' | 'POSITION' | 'PROTECTION';
  severity: 'INFO' | 'WARN' | 'CRITICAL';
  symbol: string;
  detail: string;
  detectedAt: number;
}

export interface OrderRequest {
  symbol: SymbolId;
  exchange: ExchangeId;
  side: OrderSide;
  type: OrderType;
  quantity: number;
  price: number;
  source: 'MANUAL' | 'AUTO_MA_STRATEGY' | 'KILL_SWITCH';
  executionMode?: ExecutionMode;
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
  contractMultiplier?: number;
  signalId?: string;
  signalTimestamp?: number;
  ideaKey?: string;
  riskBudgetReverified?: boolean;
  allowUnprotectedOpen?: boolean;
  provenance?: TradeStrategyProvenance;
}

export interface ChartQuickOrderIntent {
  action: 'LIMIT_BUY_LONG' | 'LIMIT_SELL_SHORT' | 'SET_TAKE_PROFIT' | 'SET_STOP_LOSS' | 'PREFILL_LIMIT';
  price: number;
}

export interface OrderRecord extends OrderRequest {
  id: string;
  timestamp: number;
  notionalUsdt: number;
  feeUsdt: number;
  status: OrderStatus;
  executedQty?: number;
  lifecycleState?: OrderLifecycleState;
  rejectReason?: string;
  nativeSymbol?: string;
  exchangeOrderId?: string;
  clientOrderId?: string;
  executionChannel?: OrderExecutionChannel;
  venueMessage?: string;
  takeProfitOrderId?: string;
  stopLossOrderId?: string;
  protectiveLegs?: ProtectiveOrderLeg[];
  isConditional?: boolean;
  clientAlgoId?: string;
  provenanceId?: string;
}

export interface VenueReadinessItem {
  id: ExchangeId;
  configured: boolean;
  directApiSupported: boolean;
  environment: 'SIMULATED' | 'TESTNET' | 'MAINNET' | 'LOCAL_BRIDGE';
  requiredEnvVars: string[];
  missingEnvVars: string[];
  endpointHost: string;
}

export interface ExecutionStatusPayload {
  liveTradingArmed: boolean;
  serverMaxLiveNotionalUsd: number;
  venues: Record<ExchangeId, VenueReadinessItem>;
  protectionModuleHealthy?: boolean;
  protectionModuleReason?: string;
}

export interface VenueBalanceItem {
  asset: string;
  free: number;
  locked: number;
  unitPriceUsd?: number;
  usdValue?: number;
  isEarn?: boolean;
  category?: 'SPOT' | 'EARN' | 'CASH' | 'FUTURES';
  avgCostUsd?: number | null;
  breakevenCostUsd?: number | null;
  unrealizedPnlUsd?: number | null;
  unrealizedPnlPct?: number | null;
  realizedPnlUsd?: number | null;
  tradeCount?: number;
  tradeCoveredQty?: number | null;
  hasUntrackedQtyGap?: boolean;
  costSource?: 'EXCHANGE_TRADES' | 'MANUAL' | 'UNAVAILABLE';
}

export interface VenuePositionItem {
  symbol: string;
  quantity: number;
  avgEntryPrice: number;
  side?: 'LONG' | 'SHORT';
  marketType?: MarketType;
  leverage?: number;
  liquidationPrice?: number;
  markPrice?: number;
  marketValue?: number;
  unrealizedPnl?: number;
  unrealizedPnlPct?: number;
  costSource?: 'EXCHANGE_TRADES' | 'MANUAL' | 'UNAVAILABLE';
}

export type PositionTradeAction = 'OPEN' | 'ADD' | 'REDUCE' | 'CLOSE';

export interface PositionTradeFill {
  id: string;
  tradeId?: string;
  exchangeOrderId?: string;
  clientOrderId?: string;
  planId?: string;
  provenanceId?: string;
  symbol: SymbolId;
  nativeSymbol?: string;
  venueId: ExchangeId;
  side: OrderSide;
  action: PositionTradeAction;
  price: number;
  quantity: number;
  quoteQty: number;
  fee: number;
  feeAsset?: string;
  timestamp: number;
  source: 'LIVE_EXCHANGE' | 'PAPER_SIM';
  isMaker?: boolean;
  runningQtyAfter?: number;
  avgCostAfter?: number | null;
  realizedPnlUsd?: number;
}

export interface AnchoredTradeFill extends PositionTradeFill {
  inChartWindow: boolean;
  anchoredCandleTime: number | null;
  anchoredCandleIndex: number | null;
}

export interface SymbolTradeHistoryPayload {
  ok: boolean;
  venueId: ExchangeId;
  symbol: SymbolId;
  nativeSymbol?: string;
  fills: PositionTradeFill[];
  avgCostPrice: number | null;
  breakevenCostPrice?: number | null;
  netPositionQty: number;
  totalBuyQty: number;
  totalSellQty: number;
  buyCount: number;
  sellCount: number;
  realizedPnlUsd: number;
  convertFillCount?: number;
  hasUntrackedQtyGap?: boolean;
  unmatchedSellQty?: number;
  untrackedOutflowQty?: number;
  transferredOutQty?: number;
  costSource: 'EXCHANGE_TRADES' | 'UNAVAILABLE';
  message?: string;
}

export interface VenueDiagnosticCheck {
  item: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
}

export interface VenueConnectivityResult {
  venueId: ExchangeId;
  ok: boolean;
  latencyMs: number;
  environment: VenueReadinessItem['environment'];
  message: string;
  accountStatus?: string;
  balances?: VenueBalanceItem[];
  missingEnvVars?: string[];
  diagnostics?: VenueDiagnosticCheck[];
}

export interface VenueOpenOrderItem {
  exchangeOrderId: string;
  clientOrderId?: string;
  algoId?: string;
  clientAlgoId?: string;
  algoType?: string;
  algoStatus?: string;
  symbol: SymbolId;
  nativeSymbol: string;
  marketType: MarketType;
  side: OrderSide;
  futuresAction?: FuturesOrderAction;
  positionSide?: 'BOTH' | 'LONG' | 'SHORT';
  type: OrderType;
  /** Exchange conditional order sub-type (e.g. STOP_MARKET, TAKE_PROFIT_MARKET) */
  orderSubType?: string;
  /** Trigger price for conditional SL/TP orders */
  stopPrice?: number;
  triggerPrice?: number;
  activatePrice?: number;
  workingType?: 'MARK_PRICE' | 'CONTRACT_PRICE';
  closePosition?: boolean;
  /** True when synced from Binance PAPI/FAPI Algo/Conditional book or STOP_MARKET/TAKE_PROFIT_MARKET */
  isConditional?: boolean;
  price: number;
  quantity: number;
  executedQty?: number;
  notionalUsdt: number;
  reduceOnly?: boolean;
  timestamp: number;
}

export interface FreqtradeProtectionAlert {
  guard: 'STOPLOSS_GUARD' | 'MAX_DRAWDOWN' | 'CORRELATED_SECTOR';
  level: 'LOCK' | 'WARN';
  title: string;
  detail: string;
}

export interface FreqtradeProtectionResult {
  locked: boolean;
  alerts: FreqtradeProtectionAlert[];
  recentStopLossCount24h: number;
  sameDirectionTechCount: number;
}

export interface LiveAccountSnapshot {
  venueId: ExchangeId;
  ok: boolean;
  environment: VenueReadinessItem['environment'];
  timestamp: number;
  syncState?: SyncHealthState;
  latencyMs?: number;
  totalEquityUsd?: number;
  availableCashUsd?: number;
  futuresAvailableUsd?: number;
  futuresWalletBalanceUsd?: number;
  futuresUnrealizedPnlUsd?: number;
  futuresBalances?: VenueBalanceItem[];
  futuresSyncStatus?: 'OK' | 'NO_PERMISSION' | 'UNAVAILABLE';
  futuresSyncNote?: string;
  futuresAccountMode?: 'PORTFOLIO_MARGIN' | 'CLASSIC_FUTURES';
  portfolioMarginUniMMR?: number;
  portfolioMarginStatus?: string;
  earnUsd?: number;
  balances: VenueBalanceItem[];
  positions: VenuePositionItem[];
  openOrders?: VenueOpenOrderItem[];
  openOrdersSynced?: boolean;
  conditionalOrdersSynced?: boolean;
  conditionalOrdersSyncError?: string;
  reconciliationDiffs?: ReconciliationDiffItem[];
  message: string;
  missingEnvVars?: string[];
}

export type WalletTransferDirection =
  | 'MAIN_UMFUTURE'
  | 'UMFUTURE_MAIN'
  | 'MAIN_PORTFOLIO_MARGIN'
  | 'PORTFOLIO_MARGIN_MAIN'
  | 'MAIN_FUNDING'
  | 'FUNDING_MAIN';

export interface WalletTransferRecord {
  id: string;
  venueId: ExchangeId;
  direction: WalletTransferDirection;
  asset: string;
  amount: number;
  status: 'CONFIRMED' | 'PENDING' | 'FAILED';
  executionChannel: OrderExecutionChannel;
  timestamp: number;
  tranId?: string;
  message?: string;
}

export interface WalletTransferResponse {
  ok: boolean;
  venueId: ExchangeId;
  direction: WalletTransferDirection;
  asset: string;
  amount: number;
  executionChannel: OrderExecutionChannel;
  status: 'CONFIRMED' | 'PENDING' | 'FAILED';
  tranId?: string;
  message: string;
  record?: WalletTransferRecord;
  missingEnvVars?: string[];
}

export type UnifiedPnlMarketBucket = 'STOCK_SPOT' | 'CRYPTO_SPOT' | 'FUTURES';

export interface UnifiedPnlTradeRow {
  id: string;
  symbol: string;
  asset: string;
  marketBucket: UnifiedPnlMarketBucket;
  side: OrderSide;
  action: PositionTradeAction | 'FUNDING' | 'INCOME';
  price: number;
  quantity: number;
  quoteQty: number;
  feeUsd: number;
  realizedPnlUsd: number;
  fundingFeeUsd?: number;
  timestamp: number;
  source: 'LIVE_EXCHANGE' | 'PAPER_SIM';
  channelNote?: string;
}

export interface UnifiedPnlAssetSummary {
  symbol: string;
  asset: string;
  marketBucket: UnifiedPnlMarketBucket;
  tradeCount: number;
  buyCount: number;
  sellCount: number;
  winCount: number;
  lossCount: number;
  currentQty: number;
  avgCostUsd: number | null;
  currentPriceUsd: number | null;
  marketValueUsd: number;
  totalBuyNotionalUsd: number;
  totalSellNotionalUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  fundingFeeUsd: number;
  commissionUsd: number;
  totalPnlUsd: number;
  roiPct: number | null;
  lastTradeTime: number | null;
  costSource: 'EXCHANGE_TRADES' | 'CAPITAL_FLOW' | 'PAPER_SIM' | 'UNAVAILABLE';
  /** Reconstructed net qty from visible trades minus real wallet qty (>0 means untracked transfer/swap out). */
  untrackedOutflowQty?: number;
  /** Confirmed qty transferred out of Spot (e.g. MAIN_FUNDING) reconciled out of moving-average inventory. */
  transferredOutQty?: number;
  /** Sell qty that had no prior tracked buy in visible history (e.g. deposit/transfer in — excluded from PnL). */
  unmatchedSellQty?: number;
  /** True when visible buy/sell history does not fully reconcile with current wallet balance. */
  hasReconciliationGap?: boolean;
  reconciliationNote?: string;
}

export interface UnifiedPnlBucketSummary {
  bucket: UnifiedPnlMarketBucket;
  label: string;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  fundingFeeUsd: number;
  commissionUsd: number;
  netPnlUsd: number;
  tradeCount: number;
  symbolCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: number | null;
  marketValueUsd: number;
  isEstimatedFromCapitalFlow?: boolean;
  dataSourceNote: string;
}

export interface UnifiedPnlDailyPoint {
  date: string;
  dailyPnlUsd: number;
  cumulativePnlUsd: number;
  spotPnlUsd: number;
  stockSpotPnlUsd: number;
  futuresPnlUsd: number;
}

export interface UnifiedPnlCapitalFlowSummary {
  transferredInUsd: number;
  transferredOutUsd: number;
  netTransferredUsd: number;
  currentEquityUsd: number;
  /** Raw cross-margin / futures wallet balance before collateral haircut or margin debt adjustments. */
  walletBalanceUsd?: number;
  impliedNetPnlUsd: number;
  transferCount: number;
  earliestTransferTime: number | null;
  /** True when capital-flow estimate is intentionally excluded from grandTotal PnL to avoid counting transfers/deposits as PnL. */
  excludedFromTotalPnl?: boolean;
}

export type ExternalCapitalFlowChannel =
  | 'C2C_BUY'
  | 'C2C_SELL'
  | 'DEPOSIT'
  | 'WITHDRAW'
  | 'FIAT_DEPOSIT'
  | 'FIAT_WITHDRAW'
  | 'PAY_IN'
  | 'PAY_OUT';

export interface ExternalCapitalFlowRecord {
  id: string;
  channel: ExternalCapitalFlowChannel;
  direction: 'INFLOW' | 'OUTFLOW';
  asset: string;
  amount: number;
  usdValue: number;
  fiatCurrency?: string;
  fiatAmount?: number;
  unitFiatPrice?: number;
  timestamp: number;
  note?: string;
}

export interface WalletBalanceBreakdownItem {
  walletName: string;
  balanceUsd: number;
  includedInTotal: boolean;
  note?: string;
}

export interface FundingAssetHoldingItem {
  asset: string;
  amount: number;
  usdValue: number;
}

export interface ExternalFlowChannelStatus {
  channel: 'WALLET_BALANCE' | 'FUNDING_ASSET' | 'C2C' | 'DEPOSIT' | 'WITHDRAW' | 'FIAT' | 'PAY';
  label: string;
  ok: boolean;
  recordCount: number;
  errorNote?: string;
}

export interface AllWalletNetDepositSummary {
  /** Whether all-wallet equity & external cashflow endpoints were queried on live exchange */
  available: boolean;
  /** True only when core external flow channels (C2C + Deposit + Withdraw) succeeded with real records */
  reconciled: boolean;
  coverageDays: number;
  /** Sum of non-overlapping active Binance wallets (Spot + Portfolio Margin/Futures + Funding + Earn + etc.) */
  allWalletsEquityUsd: number;
  /** Balance specifically sitting in Funding Wallet (often excluded from Spot+Futures snapshots) */
  fundingWalletUsd: number;
  earnWalletUsd: number;
  walletBreakdown: WalletBalanceBreakdownItem[];
  fundingAssets: FundingAssetHoldingItem[];
  totalInflowUsd: number;
  totalOutflowUsd: number;
  /** Net external principal injected into Binance (= totalInflowUsd - totalOutflowUsd) */
  netDepositUsd: number;
  /** Exact C2C CNY totals when user funded via CNY P2P */
  c2cBuyCny: number;
  c2cSellCny: number;
  netC2cCny: number;
  /** Implied average CNY/USD rate from user's C2C orders (or null if no CNY C2C) */
  avgC2cCnyRate: number | null;
  /** True All-Wallet PnL = allWalletsEquityUsd - netDepositUsd (immune to internal transfers & Funding/Web3 blind spots) */
  trueAllWalletPnlUsd: number | null;
  /** Difference between True All-Wallet PnL and Closed-Loop Spot+Futures Trade Ledger PnL */
  crossWalletGapUsd: number | null;
  /** True when netDepositUsd > 0 so ROI % is meaningful */
  trueAllWalletRoiPct: number | null;
  earliestFlowTime: number | null;
  records: ExternalCapitalFlowRecord[];
  channelStatuses: ExternalFlowChannelStatus[];
  notes: string[];
}

export interface UnifiedPnlLedgerPayload {
  ok: boolean;
  venueId: ExchangeId;
  environment: VenueReadinessItem['environment'];
  generatedAt: number;
  lookbackDays: number;
  futuresSyncMode: 'PAPI_EXACT' | 'FAPI_EXACT' | 'SAPI_CAPITAL_FLOW' | 'PAPER_SIM' | 'UNAVAILABLE';
  grandTotal: {
    totalNetPnlUsd: number;
    realizedPnlUsd: number;
    unrealizedPnlUsd: number;
    fundingFeeUsd: number;
    commissionUsd: number;
    totalTrades: number;
    closedProfitCount: number;
    closedLossCount: number;
    winRatePct: number | null;
    profitFactor: number | null;
    totalMarketValueUsd: number;
    totalEquityUsd: number;
  };
  buckets: {
    stockSpot: UnifiedPnlBucketSummary;
    cryptoSpot: UnifiedPnlBucketSummary;
    futures: UnifiedPnlBucketSummary;
  };
  byAsset: UnifiedPnlAssetSummary[];
  recentTrades: UnifiedPnlTradeRow[];
  dailyPnlCurve: UnifiedPnlDailyPoint[];
  futuresCapitalFlow?: UnifiedPnlCapitalFlowSummary;
  /** All-wallet Net-Deposit reconciliation (Current All-Wallet Equity - External Net Deposits) */
  allWalletReconciliation?: AllWalletNetDepositSummary;
  diagnostics: string[];
  message: string;
}

export interface OrderExecuteResponse {
  approved: boolean;
  executed: boolean;
  executionChannel: OrderExecutionChannel;
  planId?: string;
  idempotencyKey?: string;
  deduplicated?: boolean;
  clientOrderId: string;
  exchangeOrderId?: string;
  nativeSymbol: string;
  normalizedQty: number;
  executedQty?: number;
  filledPrice: number;
  fee: number;
  status: OrderStatus;
  lifecycleState?: OrderLifecycleState;
  message: string;
  marketType?: MarketType;
  futuresAction?: FuturesOrderAction;
  leverage?: number;
  takeProfitPrice?: number;
  stopLossPrice?: number;
  takeProfitOrderId?: string;
  stopLossOrderId?: string;
  protectiveLegs?: ProtectiveOrderLeg[];
  protectionVerified?: boolean;
  protectionFailed?: boolean;
  protectionErrorCode?: string | number;
  tpSlWarning?: string;
  orderPlan?: OrderPlanRecord;
  rejectCode?: string;
  missingEnvVars?: string[];
}

export interface PositionRecord {
  symbol: SymbolId;
  exchange: ExchangeId;
  side: 'LONG' | 'SHORT';
  marketType?: MarketType;
  leverage?: number;
  quantity: number;
  avgEntryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  openedAt: number;
}

export interface RiskConfig {
  /** Max single-symbol position ratio % (0 = unlimited; for futures governs margin % >= 50%) */
  maxPositionPct: number;
  /** Max single-order notional in USDT (0 = unlimited) */
  maxOrderNotionalUsdt: number;
  /** Max daily drawdown breaker % (0 = disabled) */
  maxDailyDrawdownPct: number;
  /** Max concurrent open positions (0 = unlimited) */
  maxOpenPositions: number;
  /** Max account-wide effective futures leverage (0 = unlimited, undefined defaults to 3.0x) */
  maxEffectiveLeverage?: number;
  /** Max single-trade futures stop-loss risk % of equity (0 = unlimited, undefined defaults to 1.5%) */
  maxSingleTradeRiskPct?: number;
  defaultStopLossPct: number;
  defaultTakeProfitPct: number;
}

export interface RiskCheckResult {
  approved: boolean;
  code:
    | 'APPROVED'
    | 'CIRCUIT_BREAKER_ACTIVE'
    | 'INVALID_ORDER_PARAMS'
    | 'MAX_ORDER_NOTIONAL_EXCEEDED'
    | 'MAX_POSITION_PCT_EXCEEDED'
    | 'MAX_FUTURES_LEVERAGE_EXCEEDED'
    | 'MAX_SINGLE_TRADE_RISK_EXCEEDED'
    | 'MAX_OPEN_POSITIONS_EXCEEDED'
    | 'MAX_DAILY_DRAWDOWN_BREACHED'
    | 'INSUFFICIENT_POSITION_TO_SELL';
  reason: string;
  projectedExposurePct: number;
  totalAccountFuturesLeverage?: number;
  projectedAllFuturesNotional?: number;
}

export interface RiskAuditEvent {
  id: string;
  timestamp: number;
  severity: 'INFO' | 'WARN' | 'BLOCK';
  rule: string;
  symbol: SymbolId | 'SYSTEM';
  detail: string;
}

export type VenueCategory = 'SIMULATED' | 'CRYPTO_EXCHANGE' | 'GLOBAL_BROKER' | 'CN_BROKER_FUTURES';

export interface ExchangeAdapterInfo {
  id: ExchangeId;
  name: string;
  category: VenueCategory;
  protocol: string;
  adapterDriver: string;
  mode: 'SIMULATED' | 'LIVE_CONFIGURED' | 'ENV_UNCONFIGURED';
  envKeyName: string;
  makerFeeBps: number;
  takerFeeBps: number;
  stampDutySellBps: number;
  lotSizeRule: string;
  settlementRule: 'T+0' | 'T+1';
  tradingSession: string;
  rateLimitPerMin: number;
  supportedAssetClasses: AssetClass[];
  supportedMarkets: string[];
  wsEndpoint: string;
  restEndpoint: string;
  abstractionNotes: string;
}

export interface NormalizedVenueOrder {
  venueId: ExchangeId;
  venueName: string;
  protocol: string;
  canonicalSymbol: SymbolId;
  nativeSymbol: string;
  marketType: MarketType;
  futuresAction?: FuturesOrderAction;
  leverage: number;
  reduceOnly: boolean;
  estimatedMargin: number;
  requestedQty: number;
  normalizedQty: number;
  lotSizeApplied: number;
  contractMultiplier: number;
  orderOffset: 'OPEN' | 'CLOSE' | 'CLOSE_TODAY' | 'NET';
  settlementRule: 'T+0' | 'T+1';
  estimatedCommission: number;
  estimatedStampDuty: number;
  totalEstimatedCost: number;
  currency: 'USDT' | 'USD' | 'HKD' | 'CNY';
  adjustments: string[];
  nativePayload: Record<string, string | number | boolean>;
}

export type SentimentPolarity = 'BULLISH' | 'NEUTRAL' | 'BEARISH';
export type SentimentImpactLevel = 'HIGH' | 'MEDIUM' | 'LOW';
export type SentimentEventType = 'NEWS' | 'ANALYSIS' | 'SUBSCRIBER_NOTE';

export type SentimentProviderId =
  | 'seeking_alpha_rss'
  | 'finnhub'
  | 'alpha_vantage'
  | 'cryptopanic'
  | 'newsapi'
  | 'benzinga'
  | 'custom_rss';

export type SentimentProviderCategory = 'RESEARCH_RSS' | 'MARKET_NEWS_API' | 'CRYPTO_SENTIMENT' | 'CUSTOM_FEED';

export interface SentimentProviderInfo {
  id: SentimentProviderId;
  name: string;
  shortLabel: string;
  category: SentimentProviderCategory;
  protocol: string;
  endpointHost: string;
  requiresKey: boolean;
  requiredEnvVars: string[];
  missingEnvVars: string[];
  configured: boolean;
  supportedAssetClasses: AssetClass[];
  nativeSentimentScore: boolean;
  description: string;
  abstractionNotes: string;
}

export interface SentimentProviderTestResult {
  providerId: SentimentProviderId;
  ok: boolean;
  latencyMs: number;
  sampleCount: number;
  sampleHeadlines: string[];
  message: string;
  missingEnvVars?: string[];
}

export interface SentimentAiAnalysis {
  polarity: SentimentPolarity;
  score: number;
  impactLevel: SentimentImpactLevel;
  chineseHeadline: string;
  eventSummary: string;
  priceReactionAnalysis: string;
  tradingThesis: string;
  keyRisks: string[];
  analyzedAt: number;
  model: string;
}

export interface SentimentEvent {
  id: string;
  symbol: SymbolId;
  saTicker: string;
  providerId?: SentimentProviderId;
  providerName?: string;
  source:
    | 'SEEKING_ALPHA_RSS'
    | 'SEEKING_ALPHA_SUBSCRIBER'
    | 'FINNHUB_API'
    | 'ALPHA_VANTAGE_API'
    | 'CRYPTOPANIC_API'
    | 'NEWSAPI'
    | 'BENZINGA_API'
    | 'CUSTOM_RSS';
  eventType: SentimentEventType;
  title: string;
  summary?: string;
  author: string;
  link?: string;
  publishedAt: number;
  relatedTickers: string[];
  baselinePolarity: SentimentPolarity;
  baselineScore: number;
  baselineImpact: SentimentImpactLevel;
  /** True when headline is pundit commentary/price prediction rather than hard factual catalyst (discounted 0.3x) */
  isOpinion?: boolean;
  quantRating?: string;
  aiAnalysis?: SentimentAiAnalysis;
}

export interface UnifiedSentimentFeedPayload {
  symbol: SymbolId;
  saTicker: string;
  saLabel: string;
  isProxy: boolean;
  sourceMode: 'live-multi-source' | 'live-seeking-alpha' | 'unavailable';
  activeProviders: {
    id: SentimentProviderId;
    name: string;
    shortLabel: string;
    count: number;
    ok: boolean;
    error?: string;
  }[];
  fetchedAt: number;
  events: SentimentEvent[];
  message?: string;
}

export interface AnchoredSentimentEvent extends SentimentEvent {
  inChartWindow: boolean;
  anchoredCandleTime: number | null;
  anchoredCandleIndex: number | null;
  eventBarPrice: number | null;
  post1BarReturnPct: number | null;
  post4BarReturnPct: number | null;
  postToNowReturnPct: number | null;
  volumeSpikeRatio: number | null;
}

export type ChartIndicatorId =
  | 'strategy_ma'
  | 'ema_50'
  | 'ema_200'
  | 'sma_20'
  | 'bollinger'
  | 'vwap'
  | 'vpvr'
  | 'ict_structure'
  | 'radar_plan'
  | 'open_orders'
  | 'strategy_alerts'
  | 'sentiment_layer'
  | 'position_trades'
  | 'volume'
  | 'rsi_14'
  | 'macd_12_26_9';

export type PriceAlertMarketScope = 'BINANCE_USDM_PERP' | 'SPOT' | 'EQUITY';
export type PriceAlertPriceType = 'LAST_PRICE' | 'MARK_PRICE';
export type PriceAlertConfirmMode = 'TOUCH_ONLY' | 'CLOSE_5M_CONFIRM';
export type PriceAlertSessionFilter = 'ALL_24X7' | 'US_REGULAR' | 'US_EXTENDED';
export type PriceAlertSyncState =
  | 'LOCAL'
  | 'SYNCED'
  | 'MONITORING'
  | 'TRIGGERED'
  | 'EXPIRED'
  | 'ERROR';

export interface ChartPriceAlert {
  id: string;
  symbol: SymbolId;
  targetPrice: number;
  condition: 'ABOVE' | 'BELOW';
  label?: string;
  note?: string;
  source?: 'MANUAL' | 'CHART_CTX' | 'RADAR_PLAN';
  createdAt: number;
  createdPrice: number;
  status: 'ACTIVE' | 'TRIGGERED' | 'DISABLED' | 'EXPIRED' | 'ERROR';
  triggeredAt?: number;
  triggeredPrice?: number;
  /** When true, touching targetPrice arms the alert and waits for reversal wick/close or 5m candle close confirmation */
  requireReversalConfirm?: boolean;
  /** Unix sec timestamp when target price was touched while waiting for confirmation */
  armedAt?: number;
  armedPrice?: number;
  confirmReason?: string;
  /** Per-user owner partition for server-side isolation */
  userId?: string;
  /** Strict market scope; server USD-M worker only evaluates BINANCE_USDM_PERP contracts */
  marketType?: PriceAlertMarketScope;
  /** Canonical Binance USD-M contract symbol (e.g., PLTRUSDT, METAUSDT, BTCUSDT) */
  contractSymbol?: string;
  /** Price stream type monitored by worker (default LAST_PRICE) */
  priceType?: PriceAlertPriceType;
  /** Whether rule is enabled (false = paused without deleting) */
  enabled?: boolean;
  /** Explicit server/worker sync status shown in UI */
  syncState?: PriceAlertSyncState;
  /** TOUCH_ONLY or CLOSE_5M_CONFIRM (closed 5m candle confirmation) */
  confirmMode?: PriceAlertConfirmMode;
  /** Optional custom expiration Unix timestamp (seconds); null/undefined = GTC */
  expiresAt?: number | null;
  /** Trading session filter (handles US Eastern DST accurately) */
  sessionFilter?: PriceAlertSessionFilter;
  /** One-shot rule (default true): atomically persists TRIGGERED until explicitly rearmed */
  oneShot?: boolean;
  /** Optional cooldown seconds between triggers when oneShot=false or after rearm */
  cooldownSec?: number;
  /** Counter incremented on each explicit rearm so dedupe keys remain distinct across cycles */
  rearmCount?: number;
  /** Explicit marker when initial stream load already observed price beyond threshold */
  initialCrossedState?: 'NOT_CROSSED' | 'ALREADY_CROSSED_AT_LOAD';
  lastObservedPrice?: number;
  lastObservedEventTimeMs?: number;
  lastError?: string;
  updatedAt?: number;
  /** Original browser localStorage alert ID for idempotent migration */
  migratedFromLocalId?: string;
}

export interface OrderGuardianAlert {
  id: string;
  orderId: string;
  symbol: SymbolId;
  side: OrderSide;
  limitPrice: number;
  quantity: number;
  severity: 'CRITICAL' | 'HIGH';
  reasonCode: 'INVALIDATION_BREACHED' | 'ORDER_EXPIRED' | 'MACRO_BLACKOUT';
  title: string;
  detail: string;
  triggeredAt: number;
}

export type RadarSignalActionability =
  | 'ACTIONABLE'
  | 'HOLDING_MANAGEMENT'
  | 'WATCH_ONLY'
  | 'NO_TRADE';

export type TargetDerivationKind =
  | 'MARKET_STRUCTURE'
  | 'ATR_VOLATILITY'
  | 'MATHEMATICAL_RR';

export interface ChartRadarPlanProjection {
  id: string;
  symbol: SymbolId;
  timeframe: Timeframe;
  direction: 'LONG' | 'SHORT';
  title: string;
  convictionScore: number;
  entryPrice: number;
  splitEntries?: RadarSplitEntry[];
  stopLossPrice: number;
  tp1Price?: number;
  tp1Basis?: string;
  tp1Source?: TargetDerivationKind;
  tp2Price?: number;
  tp2Basis?: string;
  tp2Source?: TargetDerivationKind;
  targetPrice: number;
  cancelIfPriceExceeds?: number;
  riskRewardRatio: number;
  entryMode?: RadarEntryMode;
  tag?: string;
}

export interface ChartSelectedRegion {
  startTime: number;
  endTime: number;
  startIndex: number;
  endIndex: number;
  barCount: number;
  openPrice: number;
  closePrice: number;
  highPrice: number;
  lowPrice: number;
  priceChangePct: number;
  rangePct: number;
  avgVolume: number;
  structureNotes: string[];
}

export type ChartAiModelPreset =
  | 'gemini-3.5-flash-lite'
  | 'gemini-4-hydrogen-fast'
  | 'gemini-4-hydrogen-deep';

export interface StrategyStudyAlert {
  id: string;
  symbol: SymbolId;
  timeframe: Timeframe;
  timestamp: number;
  direction: 'LONG_BIAS' | 'SHORT_BIAS' | 'WAIT';
  title: string;
  confluenceScore: number;
  currentPrice: number;
  reasons: string[];
  studySetup: {
    referenceEntry: number;
    invalidationStop: number;
    targetLevel: number;
    riskRewardRatio: number;
  };
  lessonTip: string;
  strategyLabel: string;
}

export type RadarSignalKind =
  | 'REDUCE_RISK'
  | 'PROFIT_PROTECT'
  | 'ADD_ZONE_READY'
  | 'SHORT_OPPORTUNITY'
  | 'LONG_OPPORTUNITY'
  | 'ANOMALY_MOVE';

export type RadarSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM';

export type RadarChecklistStatus = 'PASS' | 'WAIT' | 'WARN';

export interface RadarChecklistItem {
  status: RadarChecklistStatus;
  label: string;
  detail: string;
}

export interface StrategyBenchmarkRow {
  strategyMode: StrategyMode;
  name: string;
  shortName: string;
  category: 'SHORT_TERM' | 'LONG_TERM' | 'HYBRID';
  winRatePct: number;
  profitFactor: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  totalTrades: number;
  longTrades: number;
  longWinRatePct: number;
  longProfitFactor?: number;
  shortTrades: number;
  shortWinRatePct: number;
  shortProfitFactor?: number;
  instantState?: 'LONG' | 'SHORT' | 'NEUTRAL';
  isRecommendedForTf: boolean;
  isActive: boolean;
}

export interface RadarHoldingInput {
  symbol: SymbolId;
  quantity: number;
  avgCostPrice: number | null;
  side?: 'LONG' | 'SHORT';
  marketValueUsd?: number;
  source?: 'LIVE' | 'PAPER';
  /** Total account equity in USD for computing position weight & risk impact */
  accountEquityUsd?: number;
  /** Number of reducing (trim/close) fills on this symbol in the last 72h */
  recentTrimCount72h?: number;
  /** Unix timestamp (seconds) of the most recent reducing fill on this symbol */
  lastTrimTimeSec?: number | null;
  /** Average execution price of the most recent reducing fill */
  lastTrimPrice?: number | null;
  /** Quantity reduced in the most recent reducing fill */
  lastTrimQty?: number | null;
  /** Number of adding (open/buy) fills on this symbol in the last 72h */
  recentAddCount72h?: number;
  /** Unix timestamp (seconds) of the most recent adding fill */
  lastAddTimeSec?: number | null;
  /** Quantity already covered by resting open exit/reduce limit orders */
  openExitOrderQty?: number;
}

export interface AddPositionTier {
  tier: 1 | 2;
  label: string;
  price: number;
  distancePct: number;
  suggestedAddRatioPct: number;
  projectedAvgCost: number | null;
  basis: string;
  triggerCondition: string;
}

export interface AddPositionPlan {
  /** Strictly identifies this plan as an independent spot scaling-in reference, never an executable directional trade signal */
  scope?: 'SPOT_SCALING_REFERENCE';
  symbol: SymbolId;
  symbolName: string;
  timeframe?: Timeframe;
  currentPrice: number;
  precision: number;
  currency: 'USDT' | 'USD' | 'HKD' | 'CNY';
  avgCostPrice: number | null;
  holdingQty: number;
  unrealizedPnlPct: number | null;
  rsi14: number | null;
  ictZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM' | 'UNKNOWN';
  statusSummary: string;
  tiers: AddPositionTier[];
  invalidationPrice: number;
  invalidationReason: string;
}

export interface RadarSplitEntry {
  tranche: 1 | 2;
  ratioPct: number;
  price: number;
  basis: string;
}

export interface RadarMtfConstraint {
  higherTimeframe: Timeframe;
  higherBias: 'BULLISH' | 'BEARISH' | 'RANGING';
  higherPremiumPct: number;
  anchorPrice?: number;
  anchorBasis?: string;
  scorePenalty: number;
  stopHuntRisk?: boolean;
  warning: string;
}

export interface RadarVpvrContext {
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
  steppingAnchorActive: boolean;
  overheadLvnVacuum: boolean;
  overheadDensityRatio: number;
  vacuumNote?: string;
  downsideLvnVacuum?: boolean;
  downsideDensityRatio?: number;
  downsideVacuumNote?: string;
}

export type RadarEntryMode = 'DIRECT' | 'PULLBACK_LIMIT' | 'MOMENTUM_BREAKOUT';

export interface RadarBreakoutContext {
  necklinePrice: number;
  necklineBasis: string;
  squeezeRatio: number;
  breakoutVolumeRatio: number;
  distanceFromNecklineAtr: number;
  breakoutBarIndexOffset: 0 | 1;
  headroomR: number;
}

export interface RadarAggressiveEntryTier {
  label: string;
  entryPrice: number;
  stopLossPrice: number;
  tp1Price: number;
  tp2Price: number;
  tp1Rr: number;
  tp1Source?: TargetDerivationKind;
  tp2Source?: TargetDerivationKind;
  riskRewardRatio: number;
  basis: string;
  distanceFromSpotPct: number;
}

export interface RadarRotationCandidate {
  id: string;
  targetSymbol: SymbolId;
  targetName: string;
  direction: 'SHORT' | 'LONG';
  convictionScore: number;
  currentPrice: number;
  precision: number;
  currency: 'USDT' | 'USD' | 'HKD' | 'CNY';
  entryPrice: number;
  stopLossPrice: number;
  targetPrice: number;
  tp1Price?: number;
  tp1Basis?: string;
  tp1Source?: TargetDerivationKind;
  tp1Rr?: number;
  tp2Price?: number;
  tp2Basis?: string;
  tp2Source?: TargetDerivationKind;
  riskRewardRatio: number;
  changePct: number;
  suggestedCapitalUsd: number;
  suggestedQty: number;
  headline: string;
  reasons: string[];
  venueNote: string;
  entryMode?: RadarEntryMode;
  entryBasis?: string;
  stopBasis?: string;
  premiumPct?: number;
  cancelIfPriceExceeds?: number;
  validForBars?: number;
  expiryNote?: string;
  splitEntries?: RadarSplitEntry[];
  lowVolumeWarning?: string;
  mtfConstraint?: RadarMtfConstraint;
  vpvrContext?: RadarVpvrContext;
  breakoutContext?: RadarBreakoutContext;
  aggressiveEntryTier?: RadarAggressiveEntryTier;
  acceptanceState?: IctAcceptanceState;
  acceptanceNote?: string | null;
  sessionTag?: string | null;
  orderbookTag?: string | null;
}

export interface RadarSignalItem {
  id: string;
  symbol: SymbolId;
  symbolName: string;
  timeframe: Timeframe;
  kind: RadarSignalKind;
  /** Explicit execution eligibility; WATCH_ONLY / NO_TRADE must NEVER project executable plans or prefill orders */
  actionability?: RadarSignalActionability;
  /** Explicit unbiased directional state derived strictly from strategy signal */
  signalDirection?: 'LONG' | 'SHORT' | 'NEUTRAL';
  severity: RadarSeverity;
  score: number;
  timestamp: number;
  currentPrice: number;
  precision: number;
  currency: 'USDT' | 'USD' | 'HKD' | 'CNY';
  change24hPct: number;
  recentMovePct: number;
  volumeSpikeRatio: number;
  rsi14: number | null;
  headline: string;
  summary: string;
  reasons: string[];
  actionLabel: string;
  holdingContext?: {
    side?: 'LONG' | 'SHORT';
    quantity: number;
    avgCostPrice: number | null;
    marketValueUsd?: number;
    unrealizedPnlUsd?: number | null;
    unrealizedPnlPct: number | null;
    positionWeightPct?: number | null;
    targetWeightPct?: number | null;
    equityImpactPct?: number | null;
    suggestedTrimPct?: number;
    suggestedTrimQty?: number;
    remainingQty?: number;
    remainingValueUsd?: number;
    releasedCapitalUsd?: number;
    estimatedRealizedPnlUsd?: number | null;
    recommendedTrimPrice?: number;
    hardExitPrice?: number;
    recoveryLevel?: number;
    breakevenStopPrice?: number;
    lastTrimTimeSec?: number | null;
    lastTrimPrice?: number | null;
    lastTrimQty?: number | null;
    recentTrimCount72h?: number;
    openExitOrderQty?: number;
    triggerGateSummary?: string;
  };
  /** Active deployed strategy preset metadata for UI attribution and quick backtest jump */
  strategyProfileId?: string;
  strategyProfileName?: string;
  strategySlot?: 'SHORT_TERM' | 'LONG_TERM' | 'SYMBOL_OVERRIDE';
  strategyMode?: StrategyMode;
  /** Plain-Chinese 1-sentence trader summary explaining trend, why wait vs act, and core risk */
  plainSummary?: string;
  /** 3-5 item pilot checklist showing passed, waiting, and warning conditions */
  checklist?: RadarChecklistItem[];
  /** Live backtested metrics for the active strategy on this symbol & timeframe */
  strategyBenchmark?: {
    winRatePct: number;
    profitFactor: number;
    totalTrades: number;
    totalReturnPct?: number;
    longWinRatePct?: number;
    longProfitFactor?: number;
    shortWinRatePct?: number;
    shortProfitFactor?: number;
  };
  /** True when active strategy historical backtest PF < 1.0 (negative expectancy circuit breaker applied) */
  negativeExpectancy?: boolean;
  /** Transparent breakdown of the composite 0-100 opportunity score (60% tech + 25% backtest + 15% proximity) */
  scoreBreakdown?: {
    techScore: number;
    backtestScore: number;
    proximityScore: number;
    highPfBonus: number;
    negativeExpectancyCapped: boolean;
  };
  /** True when US/HK/CN equity session is currently closed (folded out of active badge count) */
  marketClosed?: boolean;
  marketSessionNote?: string;
  /** True when live price has pulled back within 0.35% strike zone of a PULLBACK_LIMIT entry */
  inStrikeZone?: boolean;
  /** Absolute percentage distance from currentPrice to tradeSetup.entryPrice */
  strikeDistancePct?: number;
  /** Unified opportunity lifecycle, 6-bucket radar classification, PF sample-sufficiency & RS/ATR profile */
  opportunityProfile?: OpportunityQualityProfile;
  tradeSetup?: {
    direction: 'BUY' | 'SELL';
    entryPrice: number;
    stopLossPrice: number;
    targetPrice: number;
    tp1Price?: number;
    tp1Basis?: string;
    tp1Source?: TargetDerivationKind;
    tp1Rr?: number;
    tp2Price?: number;
    tp2Basis?: string;
    tp2Source?: TargetDerivationKind;
    riskRewardRatio: number;
    entryMode?: RadarEntryMode;
    entryBasis?: string;
    stopBasis?: string;
    premiumPct?: number;
    cancelIfPriceExceeds?: number;
    validForBars?: number;
    expiryNote?: string;
    splitEntries?: RadarSplitEntry[];
    lowVolumeWarning?: string;
    mtfConstraint?: RadarMtfConstraint;
    vpvrContext?: RadarVpvrContext;
    breakoutContext?: RadarBreakoutContext;
    aggressiveEntryTier?: RadarAggressiveEntryTier;
    acceptanceState?: IctAcceptanceState;
    acceptanceNote?: string | null;
    sessionTag?: string | null;
    orderbookTag?: string | null;
  };
  addPlan?: AddPositionPlan;
  rotationCandidates?: RadarRotationCandidate[];
  /** Unbiased multi-strategy bidirectional quant sensor telemetry snapshot */
  telemetry?: SymbolQuantTelemetry;
}

export interface RadarThresholds {
  dropAlertPct: number;
  costDrawdownAlertPct: number;
  volumeSpikeMin: number;
}

export interface GlobalOverlayConfig {
  /** Short-term intraday (1m–1h) account equity % risked per trade when stop-loss is defined (default 0.5%) */
  riskBudgetPct: number;
  /** Long-term swing (4h–1w) account equity % risked per trade when stop-loss is defined (default 1.0%) */
  longTermRiskBudgetPct?: number;
  /** Enable 4-bar stepping anchor above VPVR POC + EMA200 */
  enableVpvrSteppingAnchor: boolean;
  /** Enable ±1% orderbook depth imbalance tags & warnings */
  enableOrderbookImbalance: boolean;
  /** Enable Weekend Vacuum / US ETF session weight & CME Friday 21:00 UTC gap overlay */
  enableSessionAndCmeOverlay: boolean;
  /** Enable Seeking Alpha sentiment / news priced-in filter & CPI/FOMC macro blackout */
  enableSentimentAndMacroLock: boolean;
}

export interface RadarScanResult {
  scannedAt: number;
  timeframe: Timeframe;
  scannedSymbols: SymbolId[];
  signals: RadarSignalItem[];
  addPlans: AddPositionPlan[];
  rotationShortCandidates: RadarRotationCandidate[];
  rotationLongCandidates: RadarRotationCandidate[];
  summaryText: string;
  /** Keyed unbiased multi-strategy sensor matrix for every scanned symbol (even when no directional signal fires) */
  telemetryBySymbol?: Record<SymbolId, SymbolQuantTelemetry>;
}

export interface RadarTicketPrefill {
  id: string;
  symbol: SymbolId;
  timeframe?: Timeframe;
  side: OrderSide;
  orderType: OrderType;
  limitPrice: number;
  quantity?: number;
  allocationPct?: number;
  allowFuturesAutoRoute?: boolean;
  marketType?: MarketType;
  futuresAction?: FuturesOrderAction;
  leverage?: number;
  stopLossPrice?: number;
  takeProfitPrice?: number;
  takeProfit2Price?: number;
  /** Risk-based position sizing budget as % of total account equity (default 0.5% when stopLossPrice is supplied) */
  riskBudgetPct?: number;
  /** Guards the order ticket so WATCH_ONLY / NO_TRADE states can never accidentally prefill */
  actionability?: RadarSignalActionability;
  badge: string;
  reason: string;
  pinLevel?: ChartAiPriceLevel;
}

export interface DerivativesSentimentSnapshot {
  symbol: SymbolId;
  futuresPair: string | null;
  supported: boolean;
  source: 'live-binance-fapi' | 'unsupported' | 'unavailable';
  fetchedAt: number;
  markPrice: number | null;
  fundingRate: number | null; // decimal, e.g. 0.0001 = 0.01%
  nextFundingTime: number | null;
  openInterestContracts: number | null;
  openInterestUsd: number | null;
  oiChangePct24h: number | null;
  globalLongShortRatio: number | null;
  topTraderLongShortRatio: number | null;
  /** Total bid-side orderbook depth within -1% of mid/mark price (USD) */
  bidDepth1PctUsd?: number | null;
  /** Total ask-side orderbook depth within +1% of mid/mark price (USD) */
  askDepth1PctUsd?: number | null;
  /** Combined ±1% orderbook liquidity depth (USD) */
  totalDepth1PctUsd?: number | null;
  /** bidDepth1PctUsd / askDepth1PctUsd (>1.35 => thin overhead ask wall) */
  orderbookImbalanceRatio?: number | null;
  message?: string;
}

export type CrowdingRegime =
  | 'SHORT_SQUEEZE_RISK'
  | 'LONG_OVERHEAT_RISK'
  | 'MACRO_BLACKOUT'
  | 'BALANCED';

export type MarketSessionRegime =
  | 'US_ETF_ACTIVE'
  | 'WEEKEND_VACUUM'
  | 'ASIA_EU_STANDARD';

export interface OverlayModulationVerdict {
  regime: CrowdingRegime;
  label: string;
  summary: string;
  vetoShort: boolean;
  vetoChaseLong: boolean;
  pauseShortTermLimits: boolean;
  longScoreDelta: number;
  shortScoreDelta: number;
  sizeMultiplier: number;
  pricedInStatus: 'NONE' | 'PRICED_IN_LOCK' | 'NEWS_FADE_RECLAIM' | 'EVENT_ACTIVE';
  pricedInNote: string | null;
  eventDeviationAtr: number | null;
  signals: string[];
  /** Calendar session classification derived from UTC timestamp */
  sessionRegime?: MarketSessionRegime;
  sessionLabel?: string;
  sessionWeightMultiplier?: number;
  /** Friday 21:00 UTC reference close price (CME weekend gap magnet) */
  cmeReferencePrice?: number | null;
  /** Percentage gap from cmeReferencePrice to currentPrice */
  cmeGapPct?: number | null;
  cmeGapNote?: string | null;
  /** True when market is in an active slow short-covering grind (rising price + non-overheated funding + moderate volume) */
  shortCoveringGrind?: boolean;
  /** Highlight tag for ±1% Binance futures orderbook depth imbalance */
  orderbookTag?: string | null;
  orderbookImbalanceRatio?: number | null;
  bidDepth1PctUsd?: number | null;
  askDepth1PctUsd?: number | null;
  /** Unbiased risk/opportunity feature tags for AI Agent reasoning (no directional hard block) */
  featureTags?: OverlayFeatureTag[];
}

export interface OverlayFeatureTag {
  code: string;
  polarity: 'BULLISH_CONTEXT' | 'BEARISH_CONTEXT' | 'RISK_NOTE';
  label: string;
  detail: string;
}

export interface TelemetryPriceLevel {
  kind:
    | 'BEAR_OB'
    | 'BEAR_FVG'
    | 'VAH'
    | 'BSL_HIGH'
    | 'BULL_OB'
    | 'BULL_FVG'
    | 'POC'
    | 'VAL'
    | 'SSL_LOW'
    | 'EMA200';
  label: string;
  price: number;
  /** Signed percentage distance from currentPrice (+x.xx% overhead, -x.xx% support) */
  distancePct: number;
  zoneLow?: number;
  zoneHigh?: number;
}

export interface TelemetryStrategyRef {
  strategyMode: StrategyMode;
  shortName: string;
  category: 'SHORT_TERM' | 'LONG_TERM' | 'HYBRID';
  instantState: 'LONG' | 'SHORT' | 'NEUTRAL';
  totalTrades: number;
  winRatePct: number;
  profitFactor: number;
  longTrades: number;
  longWinRatePct: number;
  longProfitFactor: number;
  shortTrades: number;
  shortWinRatePct: number;
  shortProfitFactor: number;
  isRecommendedForTf: boolean;
}

export interface SymbolQuantTelemetry {
  symbol: SymbolId;
  symbolName: string;
  assetClass: AssetClass;
  timeframe: Timeframe;
  timestamp: number;
  currentPrice: number;
  precision: number;
  currency: 'USDT' | 'USD' | 'HKD' | 'CNY';
  change24hPct: number;
  recentMovePct: number;
  /** Objective plain-Chinese anomaly triggers (e.g. Z-Score ±2σ, OB/FVG test, volume burst, Keltner break) */
  anomalyTriggers: string[];
  structureAndVpvr: {
    ictBias: 'BULLISH' | 'BEARISH' | 'RANGING';
    dealingRangePct: number;
    zone: 'PREMIUM' | 'EQUILIBRIUM' | 'DISCOUNT';
    rangeHigh: number | null;
    rangeLow: number | null;
    equilibrium: number | null;
    pocPrice: number | null;
    vahPrice: number | null;
    valPrice: number | null;
    overheadLvnVacuum: boolean;
    downsideLvnVacuum: boolean;
    acceptanceState: IctAcceptanceState;
    acceptanceNote: string | null;
    nearestResistances: TelemetryPriceLevel[];
    nearestSupports: TelemetryPriceLevel[];
    recentStructureEvents: Array<{
      type: 'BOS' | 'CHOCH';
      direction: 'BULLISH' | 'BEARISH';
      price: number;
      barsAgo: number;
    }>;
    recentLiquiditySweeps: Array<{
      kind: 'BSL_SWEEP' | 'SSL_SWEEP';
      sweptLevel: number;
      barsAgo: number;
    }>;
  };
  trendAndExtremes: {
    maAlignment: 'BULLISH' | 'BEARISH' | 'MIXED';
    ema9: number | null;
    ema26: number | null;
    ema50: number | null;
    ema200: number | null;
    aboveEma200: boolean | null;
    zScore20: number | null;
    zScoreState:
      | 'EXTREME_HIGH_2SD'
      | 'HIGH_1SD'
      | 'NEUTRAL'
      | 'LOW_1SD'
      | 'EXTREME_LOW_2SD';
    zScoreLabel: string;
    keltnerState: 'ABOVE_UPPER' | 'BELOW_LOWER' | 'INSIDE';
    keltnerUpper: number | null;
    keltnerMiddle: number | null;
    keltnerLower: number | null;
    rsi14: number | null;
    atr14: number | null;
    atrPct: number | null;
    volumeSpikeRatio: number;
  };
  /** Bidirectional historical backtest win-rate & PF reference across strategies (allowShort=true) */
  strategyReferences: TelemetryStrategyRef[];
  derivativesAndMicrostructure: {
    supported: boolean;
    fundingRatePct: number | null;
    oiChangePct24h: number | null;
    globalLongShortRatio: number | null;
    topTraderLongShortRatio: number | null;
    orderbookBidAskRatio1Pct: number | null;
    bidDepth1PctUsd: number | null;
    askDepth1PctUsd: number | null;
    orderbookTag: string | null;
    cmeReferencePrice: number | null;
    cmeGapPct: number | null;
    cmeGapNote: string | null;
    sessionRegime: MarketSessionRegime;
    sessionLabel: string;
    saCompositeScore: number | null;
    pricedInStatus: OverlayModulationVerdict['pricedInStatus'];
    pricedInNote: string | null;
    featureTags: OverlayFeatureTag[];
  };
}

export type ProvenanceHealthStatus =
  | 'VALID'
  | 'TAKE_PROFIT_ALERT'
  | 'THESIS_BROKEN'
  | 'UNTRACKED';

export type TradeProvenanceStatus = 'OPEN' | 'ACTIVE' | 'CLOSED' | 'CANCELED';

export interface TradeStrategyProvenance {
  id: string;
  /** Deterministic clientOrderId prefix (qdp_...) sent as newClientOrderId to exchange */
  clientOrderId?: string;
  /** Exchange-returned orderId once accepted */
  exchangeOrderId?: string;
  symbol: SymbolId;
  normalizedBaseAsset: string;
  marketType: MarketType;
  positionSide: 'LONG' | 'SHORT';
  executionMode: ExecutionMode;
  status: TradeProvenanceStatus;
  /** Bound strategy DNA locked at entry */
  strategyMode: StrategyMode;
  strategyName: string;
  boundTimeframe: Timeframe;
  strategyParamsSnapshot: Partial<MaStrategyConfig>;
  /** Entry signal snapshot */
  entryReasonSummary: string;
  convictionScore?: number | null;
  backtestWinRateAtEntry?: number | null;
  backtestPfAtEntry?: number | null;
  checklistSnapshot?: string[];
  /** Original risk contract */
  plannedEntryPrice: number;
  filledEntryPrice?: number | null;
  quantity: number;
  leverage?: number;
  plannedStopLoss?: number | null;
  plannedTp1?: number | null;
  plannedTp2?: number | null;
  invalidationPrice?: number | null;
  plannedRiskUsd?: number | null;
  plannedRr?: number | null;
  hasExchangeStopLoss?: boolean;
  hasExchangeTakeProfit?: boolean;
  /** Max valid bars on boundTimeframe for pending limit orders before expiry alert */
  maxValidBars?: number;
  origin: 'AUTO_IMPRINT' | 'MANUAL_BIND';
  createdAt: number;
  updatedAt: number;
  closedAt?: number | null;
  exitPrice?: number | null;
  realizedPnlUsd?: number | null;
  realizedRMultiple?: number | null;
}

export interface ProvenanceHealthReport {
  status: ProvenanceHealthStatus;
  headline: string;
  detail: string;
  reasonCodes: string[];
  distanceToStopPct: number | null;
  distanceToTp1Pct: number | null;
  distanceToEntryPct: number | null;
  invalidationProgressPct: number | null;
  nakedRiskWarning: boolean;
  evaluatedAt: number;
  boundTimeframe: Timeframe | null;
  strategyMode: StrategyMode | null;
  strategyShortName: string | null;
}

export type OpportunityLifecycleState =
  | 'WATCH'
  | 'SETUP'
  | 'PENDING'
  | 'TRIGGERED'
  | 'INVALIDATED'
  | 'EXPIRED';

export type RadarBucketCategory =
  | 'HOLDING_RISK'
  | 'TRIGGERED'
  | 'NEAR_TRIGGER'
  | 'TREND_ANOMALY'
  | 'WAITING_PULLBACK'
  | 'INVALIDATED';

export type StrategyEntryPattern =
  | 'TREND_PULLBACK'
  | 'VOLUME_BREAKOUT'
  | 'BREAKOUT_RETEST'
  | 'RALLY_SHORT'
  | 'BREAKDOWN_RETEST'
  | 'RANGE_MEAN_REVERSION'
  | 'ANOMALY_WATCH'
  | 'OBSERVATION_ONLY';

export interface OpportunityQualityProfile {
  lifecycleState: OpportunityLifecycleState;
  bucket: RadarBucketCategory;
  entryPattern: StrategyEntryPattern;
  sampleSufficient: boolean;
  pfReliabilityLabel: string;
  entryDistancePct: number | null;
  atrDistance: number | null;
  relativeStrengthVsQqq: number | null;
  relativeStrengthVsSpy: number | null;
  correlationGroup: string;
  resonanceCount: number;
  conflictExplanation?: string;
  invalidationReason?: string;
  validUntilSec?: number | null;
}

export type InstrumentMarketCategory =
  | 'US_EQUITY'
  | 'HK_EQUITY'
  | 'CN_EQUITY'
  | 'CN_FUTURES'
  | 'CRYPTO_SPOT'
  | 'CRYPTO_PERP'
  | 'COMMODITY_PERP'
  | 'BINANCE_EQUITY_PERP'
  | 'BINANCE_TOKENIZED_SPOT';

export interface InstrumentDescriptor {
  canonicalSymbol: SymbolId;
  category: InstrumentMarketCategory;
  exchange: string;
  quoteCurrency: string;
  shortable: boolean;
  is24x7: boolean;
  tradingSession: 'OPEN' | 'PRE_MARKET' | 'AFTER_HOURS' | 'CLOSED' | 'CONTINUOUS_24X7';
  underlyingEquitySymbol?: SymbolId;
  linkedPerpSymbol?: SymbolId;
  lastPrice?: number;
  indexPrice?: number;
  markPrice?: number;
  basisUsd?: number;
  basisPct?: number;
  quoteUpdatedAtSec?: number;
  isDataStale: boolean;
  staleReason?: string;
}

export interface SectorExposureBreakdown {
  sector: string;
  symbols: string[];
  grossNotionalUsd: number;
  netNotionalUsd: number;
  shareOfEquityPct: number;
  warning: boolean;
}

export interface PortfolioRiskSnapshot {
  totalEquityUsd: number;
  currentPositionRiskUsd: number;
  pendingOrdersRiskUsd: number;
  verifiedStopCoveragePct: number;
  unprotectedNotionalUsd: number;
  unprotectedPositionCount: number;
  marginUtilizationPct: number;
  totalNotionalUsd: number;
  netLongExposureUsd: number;
  netShortExposureUsd: number;
  netExposureUsd: number;
  dailyRealizedPnlUsd: number;
  dailyUnrealizedPnlUsd: number;
  dailyTotalPnlUsd: number;
  sectorConcentration: SectorExposureBreakdown[];
}

export interface BackgroundMonitorPermissions {
  monitoringEnabled: boolean;
  advisoryEnabled: boolean;
  /** Strictly false by default: monitor-only, never executes live trades unless explicitly unlocked */
  autoExecutionEnabled: boolean;
}

export interface BackgroundMonitorAlertItem {
  id: string;
  timestamp: number;
  category:
    | 'POSITION_RISK'
    | 'PROTECTION_FAILURE'
    | 'SIGNAL_TRIGGERED'
    | 'DATA_DISCONNECT'
    | 'HOURLY_BRIEFING';
  severity: 'CRITICAL' | 'WARN' | 'INFO';
  symbol?: string;
  title: string;
  detail: string;
  dedupeKey: string;
}

export interface HourlyMarketBriefing {
  generatedAt: number;
  summary: string;
  positionAlerts: string[];
  triggeredOpportunities: string[];
  nearTriggers: string[];
  unprotectedExposureUsd: number;
}

export interface BackgroundMonitorStatus {
  running: boolean;
  startedAt: number;
  lastHeartbeatAt: number;
  lastPositionRiskCheckAt?: number;
  lastKlineScanByTimeframe: Partial<Record<Timeframe, number>>;
  wsReconnectCount: number;
  dataFresh: boolean;
  permissions: BackgroundMonitorPermissions;
  recentAlerts: BackgroundMonitorAlertItem[];
  latestBriefing?: HourlyMarketBriefing;
}

export type AlertDataQuality =
  | 'LIVE'
  | 'DEGRADED_STALE'
  | 'DEGRADED_OUT_OF_ORDER'
  | 'DISCONNECTED'
  | 'SOURCE_CONFLICT'
  | 'UNKNOWN_UNVERIFIED';

export type AlertTriggerOrigin = 'REALTIME' | 'BACKFILL_DELAYED' | 'UNKNOWN_UNVERIFIED';

export interface AlertAsyncTechnicalAnalysis {
  status: 'VERIFIED' | 'UNVERIFIED' | 'FAILED';
  computedAtMs: number;
  timeframe1hPoc?: number | null;
  timeframe1hVal?: number | null;
  timeframe1hVah?: number | null;
  nearestSupport?: number | null;
  nearestResistance?: number | null;
  invalidationPrice?: number | null;
  confirm5mSummary?: string;
  reclaimed5m?: boolean | null;
  feeBpsRoundTrip: number;
  slippageBpsRoundTrip: number;
  /** Net R after round-trip fees + slippage; null/UNVERIFIED when geometry or data insufficient */
  netR?: number | null;
  note: string;
}

export interface AlertTriggerEvent {
  eventId: string;
  dedupeKey: string;
  userId: string;
  alertId: string;
  symbol: SymbolId;
  contractSymbol: string;
  market: 'BINANCE_USDM_PERP';
  priceType: PriceAlertPriceType;
  source: 'BINANCE_USDM_WS' | 'BINANCE_USDM_REST_BACKFILL' | 'MANUAL_TEST';
  direction: 'ABOVE' | 'BELOW';
  threshold: number;
  prevPrice: number;
  triggerPrice: number;
  latestPrice: number;
  exchangeEventTimeMs: number;
  detectedAtMs: number;
  latencyMs: number;
  utcTime: string;
  beijingTime: string;
  usEasternTime: string;
  triggerOrigin: AlertTriggerOrigin;
  dataQuality: AlertDataQuality;
  confirmMode: PriceAlertConfirmMode;
  reclaimed: boolean | null;
  label?: string;
  note?: string;
  detailUrl: string;
  analysis?: AlertAsyncTechnicalAnalysis;
  /** Structured stable payload with [OpenQuant Alert] prefix for Slack/Gmail/ChatGPT automation */
  structuredPayload: AlertAutomationPayload;
}

export interface AlertAutomationPayload {
  prefix: '[OpenQuant Alert]';
  headline: string;
  event_id: string;
  symbol: string;
  contract_symbol: string;
  market: 'BINANCE_USDM_PERP';
  price_type: PriceAlertPriceType;
  source: string;
  direction: 'ABOVE' | 'BELOW';
  direction_zh: '上穿' | '下穿';
  threshold: number;
  trigger_price: number;
  latest_price: number;
  utc_time: string;
  beijing_time: string;
  us_eastern_time: string;
  trigger_origin: AlertTriggerOrigin;
  data_quality: AlertDataQuality;
  confirm_mode: PriceAlertConfirmMode;
  reclaimed: boolean | null;
  levels: {
    poc_1h: number | null;
    nearest_support: number | null;
    nearest_resistance: number | null;
    invalidation_price: number | null;
  };
  net_r_after_costs: number | 'UNVERIFIED';
  detail_url: string;
  note?: string;
}

export type NotificationChannelType = 'IN_APP' | 'SLACK' | 'EMAIL';

export interface UserNotificationChannelConfig {
  userId: string;
  inAppEnabled: boolean;
  slackEnabled: boolean;
  /** Optional display label (e.g. #openquant-alerts); actual webhook secret lives only in server process.env */
  slackChannelLabel?: string;
  emailEnabled: boolean;
  /** User-configured recipient email address; API key lives only in server process.env */
  emailTo?: string;
  updatedAtMs: number;
}

export interface NotificationChannelRuntimeStatus {
  externalPushConfigured: boolean;
  statusBanner: string;
  slack: {
    secretConfigured: boolean;
    enabled: boolean;
    maskedTarget: string | null;
    channelLabel: string;
  };
  email: {
    secretConfigured: boolean;
    enabled: boolean;
    fromConfigured: boolean;
    recipientConfigured: boolean;
    recipientMasked: string | null;
  };
  inApp: {
    enabled: boolean;
  };
}

export type OutboxDeliveryStatus =
  | 'PENDING'
  | 'RETRYING'
  | 'SENT'
  | 'FAILED'
  | 'SKIPPED_UNCONFIGURED';

export interface NotificationOutboxItem {
  outboxId: string;
  eventId: string;
  userId: string;
  channel: NotificationChannelType;
  status: OutboxDeliveryStatus;
  attempts: number;
  maxAttempts: number;
  nextRetryAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  sentAtMs?: number;
  httpStatus?: number;
  lastError?: string;
  subject: string;
  bodyText: string;
  structuredPayload: AlertAutomationPayload;
}

export interface ContractFeedTelemetry {
  contractSymbol: string;
  canonicalSymbol: SymbolId;
  priceType: PriceAlertPriceType;
  source: string;
  lastPrice: number | null;
  exchangeEventTimeMs: number | null;
  receivedAtMs: number | null;
  latencyMs: number | null;
  dataQuality: AlertDataQuality;
  lastError?: string;
}

export interface AlertWorkerHealthSnapshot {
  workerId: string;
  pid: number;
  mode: 'EMBEDDED' | 'STANDALONE_DAEMON';
  running: boolean;
  startedAtMs: number;
  lastHeartbeatAtMs: number;
  lastHeartbeatUtc: string;
  lastHeartbeatBeijing: string;
  wsConnected: boolean;
  wsReconnectCount: number;
  overallDataQuality: AlertDataQuality;
  watchedContracts: string[];
  activeAlertCount: number;
  contracts: Record<string, ContractFeedTelemetry>;
  outboxSummary: {
    pending: number;
    retrying: number;
    sent: number;
    failed: number;
    skippedUnconfigured: number;
  };
  /** Explicit read-only safety invariant: alert worker NEVER holds trading write capability */
  tradingWriteCapability: false;
}






