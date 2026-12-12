import { DEFAULT_MA_STRATEGY } from '../quant/backtest';
import { DEFAULT_RISK_CONFIG } from '../quant/risk';
import type {
  ExchangeId,
  MaStrategyConfig,
  OrderRecord,
  PositionRecord,
  RiskAuditEvent,
  RiskConfig,
  SymbolId,
  Timeframe,
  WalletTransferRecord,
} from '../quant/types';

export interface PersistedTradingState {
  activeSymbol: SymbolId;
  activeTimeframe: Timeframe;
  activeExchange: ExchangeId;
  cashUsdt: number;
  futuresCashUsdt: number;
  dailyStartEquityUsdt: number;
  positions: PositionRecord[];
  orders: OrderRecord[];
  transferHistory: WalletTransferRecord[];
  strategyConfig: MaStrategyConfig;
  riskConfig: RiskConfig;
  riskEvents: RiskAuditEvent[];
  autoTradingEnabled: boolean;
  circuitBreakerTripped: boolean;
  seedAnchored?: boolean;
  maxOpenPositionsMigratedV1?: boolean;
}

const STORAGE_KEY = 'quantdesk_terminal_state_v3';

export function createSeedTradingState(): PersistedTradingState {
  const now = Math.floor(Date.now() / 1000);
  return {
    activeSymbol: 'BTC/USDT',
    activeTimeframe: '1h',
    activeExchange: 'paper',
    cashUsdt: 52800,
    futuresCashUsdt: 20000,
    dailyStartEquityUsdt: 100000,
    seedAnchored: false,
    transferHistory: [],
    positions: [
      {
        symbol: 'BTC/USDT',
        exchange: 'binance',
        side: 'LONG',
        quantity: 0.16,
        avgEntryPrice: 93080,
        stopLossPrice: 89820,
        takeProfitPrice: 100520,
        openedAt: now - 32400,
      },
      {
        symbol: 'NVDA.US',
        exchange: 'ibkr',
        side: 'LONG',
        quantity: 80,
        avgEntryPrice: 136.8,
        stopLossPrice: 132.0,
        takeProfitPrice: 147.8,
        openedAt: now - 21600,
      },
    ],
    orders: [
      {
        id: 'ORD-24095',
        symbol: 'BTC/USDT',
        nativeSymbol: 'BTCUSDT',
        exchange: 'binance',
        side: 'SELL',
        type: 'LIMIT',
        quantity: 0.04,
        price: 94950,
        notionalUsdt: 3798,
        feeUsdt: 1.9,
        status: 'FILLED',
        source: 'MANUAL',
        timestamp: now - 7200,
      },
      {
        id: 'ORD-24094',
        symbol: 'NVDA.US',
        nativeSymbol: 'NVDA@SMART (USD)',
        exchange: 'ibkr',
        side: 'BUY',
        type: 'MARKET',
        quantity: 20,
        price: 141.6,
        notionalUsdt: 2832,
        feeUsdt: 0.35,
        status: 'FILLED',
        source: 'MANUAL',
        timestamp: now - 10800,
      },
      {
        id: 'ORD-24093',
        symbol: 'BTC/USDT',
        nativeSymbol: 'BTCUSDT',
        exchange: 'binance',
        side: 'BUY',
        type: 'MARKET',
        quantity: 0.08,
        price: 94100,
        notionalUsdt: 7528,
        feeUsdt: 3.76,
        status: 'FILLED',
        source: 'MANUAL',
        timestamp: now - 18000,
      },
      {
        id: 'ORD-24092',
        symbol: 'NVDA.US',
        nativeSymbol: 'NVDA@SMART (USD)',
        exchange: 'ibkr',
        side: 'BUY',
        type: 'MARKET',
        quantity: 60,
        price: 135.2,
        notionalUsdt: 8112,
        feeUsdt: 0.81,
        status: 'FILLED',
        source: 'AUTO_MA_STRATEGY',
        timestamp: now - 21600,
      },
      {
        id: 'ORD-24091',
        symbol: 'BTC/USDT',
        nativeSymbol: 'BTCUSDT',
        exchange: 'binance',
        side: 'BUY',
        type: 'MARKET',
        quantity: 0.12,
        price: 92400,
        notionalUsdt: 11088,
        feeUsdt: 5.54,
        status: 'FILLED',
        source: 'AUTO_MA_STRATEGY',
        timestamp: now - 32400,
      },
      {
        id: 'ORD-24090',
        symbol: '600519.SH',
        nativeSymbol: '600519.SH',
        exchange: 'qmt',
        side: 'SELL',
        type: 'LIMIT',
        quantity: 100,
        price: 1552.0,
        notionalUsdt: 155200,
        feeUsdt: 100.88,
        status: 'FILLED',
        source: 'MANUAL',
        timestamp: now - 43200,
      },
    ],
    strategyConfig: { ...DEFAULT_MA_STRATEGY },
    riskConfig: { ...DEFAULT_RISK_CONFIG },
    riskEvents: [
      {
        id: 'RSK-102',
        timestamp: now - 7200,
        severity: 'INFO',
        rule: 'PRE_TRADE_PASS',
        symbol: 'NVDA.US',
        detail: '均线金叉委托 80 股 NVDA.US → 映射 NVDA@SMART (IBKR)，通过事前风控校验。',
      },
      {
        id: 'RSK-101',
        timestamp: now - 14400,
        severity: 'INFO',
        rule: 'PRE_TRADE_PASS',
        symbol: 'BTC/USDT',
        detail: '均线金叉委托 BTC/USDT → 映射 BTCUSDT (Binance)，已附加 3.5% 止损保护。',
      },
    ],
    autoTradingEnabled: true,
    circuitBreakerTripped: false,
    maxOpenPositionsMigratedV1: true,
  };
}

export function loadTradingState(): PersistedTradingState {
  if (typeof window === 'undefined') return createSeedTradingState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createSeedTradingState();
    const parsed = JSON.parse(raw) as Partial<PersistedTradingState>;
    const seed = createSeedTradingState();
    const mergedRiskConfig: RiskConfig = {
      ...seed.riskConfig,
      ...(parsed.riskConfig ?? {}),
    };
    if (!parsed.maxOpenPositionsMigratedV1 && mergedRiskConfig.maxOpenPositions === 4) {
      mergedRiskConfig.maxOpenPositions = 0;
    }
    return {
      ...seed,
      ...parsed,
      futuresCashUsdt:
        typeof parsed.futuresCashUsdt === 'number' && Number.isFinite(parsed.futuresCashUsdt) && parsed.futuresCashUsdt >= 0
          ? parsed.futuresCashUsdt
          : seed.futuresCashUsdt,
      strategyConfig: { ...seed.strategyConfig, ...(parsed.strategyConfig ?? {}) },
      riskConfig: mergedRiskConfig,
      maxOpenPositionsMigratedV1: true,
      positions: Array.isArray(parsed.positions) ? parsed.positions : seed.positions,
      orders: Array.isArray(parsed.orders) ? parsed.orders : seed.orders,
      transferHistory: Array.isArray(parsed.transferHistory) ? parsed.transferHistory : seed.transferHistory,
      riskEvents: Array.isArray(parsed.riskEvents) ? parsed.riskEvents : seed.riskEvents,
    };
  } catch {
    return createSeedTradingState();
  }
}

export function saveTradingState(state: PersistedTradingState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}
