import { calculateATR, calculateEMA, calculateSMA } from './indicators.ts';
import { analyzeIctPriceAction, evaluateCausalIctBarTriggers } from './ict.ts';
import type {
  BacktestMetrics,
  BacktestResult,
  BacktestTrade,
  Candle,
  DirectionPerfStats,
  EquityPoint,
  MaStrategyConfig,
  SignalMarker,
  StrategyMode,
} from './types.ts';

export const STRATEGY_MODE_LABELS: Record<StrategyMode, string> = {
  MA_ICT_CONFLUENCE: '均线 + ICT 价格行为共振',
  SWING_VOL_TREND: '[长线] 波动率趋势跟踪 (4h/1d · 吊灯止盈)',
  INTRADAY_ICT_SNIPER: '[日内] ICT 流动性狙击 (15m/1h · EMA200顺势锁)',
  ICT_PRICE_ACTION: '纯 ICT 价格行为策略',
  MA_ONLY: '经典双均线趋势',
};

export const DEFAULT_MA_STRATEGY: MaStrategyConfig = {
  strategyMode: 'MA_ICT_CONFLUENCE',
  fastPeriod: 9,
  slowPeriod: 26,
  maType: 'EMA',
  positionSizePct: 60,
  stopLossPct: 3.5,
  takeProfitPct: 8.5,
  atrFilterEnabled: true,
  atrPeriod: 14,
  commissionBps: 10,
  slippageBps: 4,
  initialCapital: 100000,
  allowShort: false,
  ictSwingLookback: 3,
  ictRequireDiscountPremium: true,
  ictUseFvgEntry: true,
  ictUseOrderBlockEntry: true,
  ictUseLiquiditySweep: true,
};

export const SWING_VOL_TREND_PRESET: MaStrategyConfig = {
  strategyMode: 'SWING_VOL_TREND',
  fastPeriod: 20,
  slowPeriod: 50,
  maType: 'EMA',
  positionSizePct: 50,
  stopLossPct: 4.5,
  takeProfitPct: 0, // Uncapped: governed by Chandelier Trailing Stop (3.0x ATR long / 2.2x ATR short)
  atrFilterEnabled: true,
  atrPeriod: 14,
  commissionBps: 5,
  slippageBps: 3,
  initialCapital: 100000,
  allowShort: true,
  ictSwingLookback: 3,
  ictRequireDiscountPremium: false,
  ictUseFvgEntry: true,
  ictUseOrderBlockEntry: true,
  ictUseLiquiditySweep: true,
};

export const INTRADAY_ICT_SNIPER_PRESET: MaStrategyConfig = {
  strategyMode: 'INTRADAY_ICT_SNIPER',
  fastPeriod: 9,
  slowPeriod: 26,
  maType: 'EMA',
  positionSizePct: 40,
  stopLossPct: 1.5,
  takeProfitPct: 0, // Governed by structural TP1 (50% partial + breakeven) & TP2
  atrFilterEnabled: true,
  atrPeriod: 14,
  commissionBps: 4, // Realistic close-confirmation fee (Binance taker ~4-5 bps)
  slippageBps: 1,
  initialCapital: 100000,
  allowShort: true,
  ictSwingLookback: 3,
  ictRequireDiscountPremium: true,
  ictUseFvgEntry: true,
  ictUseOrderBlockEntry: true,
  ictUseLiquiditySweep: true,
  htfTrendFilterEnabled: true,
};

function computeMa(closes: number[], period: number, type: 'EMA' | 'SMA'): (number | null)[] {
  return type === 'EMA' ? calculateEMA(closes, period) : calculateSMA(closes, period);
}

function computeRollingMeanNullable(series: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(series.length).fill(null);
  for (let i = 0; i < series.length; i++) {
    if (i < period - 1) continue;
    let sum = 0;
    let count = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const v = series[j];
      if (v !== null && Number.isFinite(v)) {
        sum += v;
        count++;
      }
    }
    if (count >= Math.ceil(period * 0.6)) {
      out[i] = sum / count;
    }
  }
  return out;
}

interface AggregatedPositionTrade {
  positionId: string;
  side: 'LONG' | 'SHORT';
  pnlUsdt: number;
  barsHeld: number;
}

/**
 * Aggregates partial execution legs (e.g. TP1_PARTIAL + breakeven/TP2 final close)
 * into strictly 1 position record per opened position so split exits never double-count
 * wins or inflate winRatePct / totalTrades.
 */
export function aggregateTradesByPosition(trades: BacktestTrade[]): AggregatedPositionTrade[] {
  const byPos = new Map<string, AggregatedPositionTrade>();
  for (const t of trades) {
    const key = t.positionId ?? t.id;
    const existing = byPos.get(key);
    if (existing) {
      existing.pnlUsdt += t.pnlUsdt;
      existing.barsHeld = Math.max(existing.barsHeld, t.barsHeld);
    } else {
      byPos.set(key, {
        positionId: key,
        side: t.side,
        pnlUsdt: t.pnlUsdt,
        barsHeld: t.barsHeld,
      });
    }
  }
  return Array.from(byPos.values());
}

function computeDirectionStats(
  positions: AggregatedPositionTrade[],
  side: 'LONG' | 'SHORT'
): DirectionPerfStats {
  const filtered = positions.filter((t) => t.side === side);
  const wins = filtered.filter((t) => t.pnlUsdt > 0);
  const losses = filtered.filter((t) => t.pnlUsdt <= 0);
  const grossProfit = wins.reduce((s, t) => s + t.pnlUsdt, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnlUsdt, 0));
  const netPnlUsdt = filtered.reduce((s, t) => s + t.pnlUsdt, 0);
  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 0;
  const winRatePct = filtered.length > 0 ? (wins.length / filtered.length) * 100 : 0;
  return {
    trades: filtered.length,
    wins: wins.length,
    winRatePct: Number(winRatePct.toFixed(1)),
    profitFactor: Number(profitFactor.toFixed(2)),
    netPnlUsdt: Number(netPnlUsdt.toFixed(2)),
  };
}

/**
 * Event-driven Strategy Backtest Engine supporting:
 * 1) MA_ONLY: Classic Dual Moving Average Crossover
 * 2) ICT_PRICE_ACTION: Pure Smart Money Concepts (BOS/CHoCH + FVG + Order Block + Liquidity Sweep + Discount/Premium)
 * 3) MA_ICT_CONFLUENCE: Higher-regime MA trend filter combined with ICT Price Action precision triggers
 * 4) SWING_VOL_TREND: Long-cycle (4h/1d) volatility expansion + breakout/shallow pullback + Chandelier trailing stop (uncapped) + crypto panic-bottom short lock
 * 5) INTRADAY_ICT_SNIPER: Short-cycle (5m/15m) sweep/fresh FVG Maker sniper + Headroom Veto (<1.0R) + 50% TP1 partial profit + breakeven stop
 */
export function runMaTrendBacktest(
  candles: Candle[],
  config: MaStrategyConfig,
  barsPerYear = 8760
): BacktestResult {
  const mode: StrategyMode = config.strategyMode ?? 'MA_ONLY';
  const swingLookback = Math.max(2, Math.min(8, Math.floor(config.ictSwingLookback ?? 3)));
  const ictAnalysis = analyzeIctPriceAction(candles, { swingLookback });

  if (candles.length < Math.max(config.slowPeriod, 5) + 2) {
    return {
      metrics: emptyMetrics(config.initialCapital),
      trades: [],
      equityCurve: [],
      markers: [],
      fastMa: new Array(candles.length).fill(null),
      slowMa: new Array(candles.length).fill(null),
      ictAnalysis,
    };
  }

  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);
  const fastMa = computeMa(closes, config.fastPeriod, config.maType);
  const slowMa = computeMa(closes, config.slowPeriod, config.maType);
  const atrSeries = calculateATR(candles, config.atrPeriod);
  const atrSma20 = computeRollingMeanNullable(atrSeries, 20);
  const avgVol20 = calculateSMA(volumes, 20);
  const htfEmaPeriod = candles.length >= 210 ? 200 : Math.max(50, Math.floor(candles.length * 0.4));
  const htfEma200 = calculateEMA(closes, htfEmaPeriod);

  const feeRate = config.commissionBps / 10000;
  const slipRate = config.slippageBps / 10000;
  const ictTriggerOpts = {
    useFvg: config.ictUseFvgEntry ?? true,
    useOrderBlock: config.ictUseOrderBlockEntry ?? true,
    useLiquiditySweep: config.ictUseLiquiditySweep ?? true,
    requireDiscountPremium: config.ictRequireDiscountPremium ?? true,
  };

  let cash = config.initialCapital;
  let totalCommission = 0;

  interface ActivePos {
    positionId: string;
    side: 'LONG' | 'SHORT';
    entryIndex: number;
    entryTime: number;
    entryPrice: number;
    quantity: number;
    entryFee: number;
    entryTag: string;
    /** Dynamic stop/trailing/partial-TP management for dual engines */
    stopPrice: number | null;
    initialRisk: number;
    highestSinceEntry: number;
    lowestSinceEntry: number;
    tp1Price: number | null;
    tp2Price: number | null;
    tp1Hit: boolean;
    breakevenArmed: boolean;
  }

  const posBox: { current: ActivePos | null } = { current: null };
  let posSeq = 0;
  let lastExitBarIndex = -999;
  let lastStopOrTrailingExitBarIndex = -999;
  const trades: BacktestTrade[] = [];
  const markers: SignalMarker[] = [];
  const equityCurve: EquityPoint[] = [];

  const firstClose = candles[0].close;
  let peakEquity = config.initialCapital;
  let maxDrawdownPct = 0;
  const barReturns: number[] = [];
  let prevEquity = config.initialCapital;

  const closePartialPosition = (
    idx: number,
    rawExitPrice: number,
    fraction: number,
    customLabel: string
  ) => {
    const position = posBox.current;
    if (!position || fraction <= 0 || fraction >= 1) return;
    const bar = candles[idx];
    const closeQty = position.quantity * fraction;
    if (closeQty <= 0) return;

    const execPrice =
      position.side === 'LONG'
        ? rawExitPrice * (1 - slipRate)
        : rawExitPrice * (1 + slipRate);
    const exitNotional = execPrice * closeQty;
    const exitFee = exitNotional * feeRate;
    const allocEntryFee = position.entryFee * fraction;
    totalCommission += exitFee;

    const grossPnl =
      position.side === 'LONG'
        ? (execPrice - position.entryPrice) * closeQty
        : (position.entryPrice - execPrice) * closeQty;
    const netPnl = grossPnl - allocEntryFee - exitFee;
    const entryNotional = position.entryPrice * closeQty;
    const pnlPct = entryNotional > 0 ? (netPnl / entryNotional) * 100 : 0;

    if (position.side === 'LONG') {
      cash += exitNotional - exitFee;
    } else {
      cash += entryNotional + grossPnl - exitFee;
    }

    trades.push({
      id: `T-${trades.length + 1}`,
      positionId: position.positionId,
      side: position.side,
      entryTime: position.entryTime,
      exitTime: bar.time,
      entryPrice: position.entryPrice,
      exitPrice: execPrice,
      quantity: closeQty,
      pnlUsdt: netPnl,
      pnlPct,
      commissionUsdt: allocEntryFee + exitFee,
      exitReason: 'TP1_PARTIAL',
      entryTag: `${position.entryTag} (TP1减半)`,
      barsHeld: idx - position.entryIndex,
    });

    markers.push({
      time: bar.time,
      type: 'TAKE_PROFIT',
      price: execPrice,
      label: customLabel,
    });

    position.quantity -= closeQty;
    position.entryFee -= allocEntryFee;
    position.tp1Hit = true;
    // Move remaining stop to true breakeven (covering round-trip fees + exit slippage so BE exits stay >= $0)
    position.stopPrice =
      position.side === 'LONG'
        ? position.entryPrice * (1 + feeRate * 2.2 + slipRate * 1.2)
        : position.entryPrice * (1 - feeRate * 2.2 - slipRate * 1.2);
    position.breakevenArmed = true;
  };

  const closePosition = (
    idx: number,
    rawExitPrice: number,
    exitReason: BacktestTrade['exitReason'],
    customExitLabel?: string
  ) => {
    const position = posBox.current;
    if (!position) return;
    const bar = candles[idx];
    const execPrice =
      position.side === 'LONG'
        ? rawExitPrice * (1 - slipRate)
        : rawExitPrice * (1 + slipRate);
    const exitNotional = execPrice * position.quantity;
    const exitFee = exitNotional * feeRate;
    totalCommission += exitFee;

    const grossPnl =
      position.side === 'LONG'
        ? (execPrice - position.entryPrice) * position.quantity
        : (position.entryPrice - execPrice) * position.quantity;
    const netPnl = grossPnl - position.entryFee - exitFee;
    const entryNotional = position.entryPrice * position.quantity;
    const pnlPct = entryNotional > 0 ? (netPnl / entryNotional) * 100 : 0;

    if (position.side === 'LONG') {
      cash += exitNotional - exitFee;
    } else {
      cash += entryNotional + grossPnl - exitFee;
    }

    trades.push({
      id: `T-${trades.length + 1}`,
      positionId: position.positionId,
      side: position.side,
      entryTime: position.entryTime,
      exitTime: bar.time,
      entryPrice: position.entryPrice,
      exitPrice: execPrice,
      quantity: position.quantity,
      pnlUsdt: netPnl,
      pnlPct,
      commissionUsdt: position.entryFee + exitFee,
      exitReason,
      entryTag: position.entryTag,
      barsHeld: idx - position.entryIndex,
    });

    const markerType =
      exitReason === 'STOP_LOSS'
        ? 'STOP_LOSS'
        : exitReason === 'TAKE_PROFIT' || exitReason === 'TRAILING_STOP'
          ? 'TAKE_PROFIT'
          : 'SELL';

    const compactExitLabel =
      customExitLabel ??
      (exitReason === 'STOP_LOSS'
        ? '止损'
        : exitReason === 'TRAILING_STOP'
          ? '吊灯止盈'
          : exitReason === 'TAKE_PROFIT'
            ? '止盈'
            : exitReason === 'ICT_REVERSAL'
              ? position.side === 'LONG'
                ? 'ICT平多'
                : 'ICT平空'
              : position.side === 'LONG'
                ? '平多'
                : '平空');

    if (exitReason !== 'END_OF_DATA') {
      markers.push({
        time: bar.time,
        type: markerType,
        price: execPrice,
        label: compactExitLabel,
      });
    }

    lastExitBarIndex = idx;
    if (exitReason === 'STOP_LOSS' || exitReason === 'TRAILING_STOP') {
      lastStopOrTrailingExitBarIndex = idx;
    }
    posBox.current = null;
  };

  const formatCompactEntryLabel = (side: 'LONG' | 'SHORT', entryTag: string): string => {
    const dir = side === 'LONG' ? '多' : '空';
    if (entryTag.includes('突破')) return `${dir}·突破`;
    if (entryTag.includes('回踩')) return `${dir}·回踩`;
    if (entryTag.includes('FVG')) return `${dir}·FVG`;
    if (entryTag.includes('OB')) return `${dir}·OB`;
    if (entryTag.includes('SSL')) return '多·SSL';
    if (entryTag.includes('BSL')) return '空·BSL';
    if (entryTag.includes('CHoCH')) return `${dir}·CHoCH`;
    if (entryTag.includes('结构')) return `${dir}·共振`;
    if (entryTag.includes('金叉')) return '金叉多';
    if (entryTag.includes('死叉')) return '死叉空';
    return `${dir}·买点`;
  };

  const openPosition = (
    idx: number,
    side: 'LONG' | 'SHORT',
    rawEntryPrice: number,
    entryTag: string,
    plan?: {
      stopPrice?: number | null;
      tp1Price?: number | null;
      tp2Price?: number | null;
      /** Fixed account risk budget per trade (%) for risk-based position sizing (以损定仓) */
      riskBudgetPct?: number;
    }
  ) => {
    const bar = candles[idx];
    const baseAllocCash = cash * (config.positionSizePct / 100);
    // When risk-based sizing (以损定仓) is active, relax notional cap to 95% (1x full equity)
    // so tight structural stops can achieve constant 1R dollar risk instead of clipping at 40%.
    const maxAllocCash =
      plan?.riskBudgetPct && plan.riskBudgetPct > 0
        ? cash * Math.max(config.positionSizePct / 100, 0.95)
        : baseAllocCash;
    if (maxAllocCash <= 10) return;

    const execPrice =
      side === 'LONG' ? rawEntryPrice * (1 + slipRate) : rawEntryPrice * (1 - slipRate);
    const stopPrice = plan?.stopPrice ?? null;

    let allocCash = baseAllocCash;
    if (
      plan?.riskBudgetPct &&
      plan.riskBudgetPct > 0 &&
      stopPrice !== null &&
      Number.isFinite(stopPrice)
    ) {
      const stopDistRatio = Math.abs(execPrice - stopPrice) / Math.max(execPrice, 1e-8);
      if (stopDistRatio > 0.001) {
        const riskUsd = cash * (plan.riskBudgetPct / 100);
        const riskSizedNotional = riskUsd / Math.max(stopDistRatio, 0.003);
        allocCash = Math.min(maxAllocCash, riskSizedNotional);
      }
    }
    if (allocCash <= 10) return;

    const entryFee = allocCash * feeRate;
    const usableNotional = allocCash - entryFee;
    const quantity = usableNotional / execPrice;
    if (quantity <= 0) return;

    const initialRisk =
      stopPrice !== null
        ? Math.max(Math.abs(execPrice - stopPrice), execPrice * 0.002)
        : execPrice * Math.max(config.stopLossPct / 100, 0.01);

    cash -= allocCash;
    totalCommission += entryFee;
    posSeq += 1;
    posBox.current = {
      positionId: `P-${posSeq}`,
      side,
      entryIndex: idx,
      entryTime: bar.time,
      entryPrice: execPrice,
      quantity,
      entryFee,
      entryTag,
      stopPrice,
      initialRisk,
      highestSinceEntry: Math.max(execPrice, bar.high),
      lowestSinceEntry: Math.min(execPrice, bar.low),
      tp1Price: plan?.tp1Price ?? null,
      tp2Price: plan?.tp2Price ?? null,
      tp1Hit: false,
      breakevenArmed: false,
    };

    markers.push({
      time: bar.time,
      type: side === 'LONG' ? 'BUY' : 'SELL',
      price: execPrice,
      label: formatCompactEntryLabel(side, entryTag),
    });
  };

  const findNearestUnbrokenOverheadResistance = (idx: number, currentClose: number): number | null => {
    const lookbackStart = Math.max(0, idx - 60);
    let nearest: number | null = null;
    for (const s of ictAnalysis.swings) {
      if (s.kind !== 'HIGH' || s.index >= idx || s.index < lookbackStart) continue;
      if (s.price <= currentClose * 1.001) continue;
      // Ensure not already broken between s.index+1 and idx
      let broken = false;
      for (let k = s.index + 1; k <= idx; k++) {
        if (candles[k].high > s.price * 1.001) {
          broken = true;
          break;
        }
      }
      if (!broken && (nearest === null || s.price < nearest)) {
        nearest = s.price;
      }
    }
    return nearest;
  };

  const findNearestUnbrokenUnderlyingSupport = (idx: number, currentClose: number): number | null => {
    const lookbackStart = Math.max(0, idx - 60);
    let nearest: number | null = null;
    for (const s of ictAnalysis.swings) {
      if (s.kind !== 'LOW' || s.index >= idx || s.index < lookbackStart) continue;
      if (s.price >= currentClose * 0.999) continue;
      let broken = false;
      for (let k = s.index + 1; k <= idx; k++) {
        if (candles[k].low < s.price * 0.999) {
          broken = true;
          break;
        }
      }
      if (!broken && (nearest === null || s.price > nearest)) {
        nearest = s.price;
      }
    }
    return nearest;
  };

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];
    const atr = atrSeries[i];

    // 1. Check stop-loss / trailing-stop / partial-TP / hard-TP intraday if holding position
    if (posBox.current) {
      const curPos = posBox.current;
      const safeAtr = atr && atr > 0 ? atr : bar.close * 0.012;

      if (mode === 'SWING_VOL_TREND') {
        // Strictly check prior bar's stopPrice FIRST before updating this bar's high/low excursion
        // so an explosive bullish bar (low dip -> huge rally) never raises its own Chandelier stop and self-kills!
        if (curPos.side === 'LONG') {
          const activeStop =
            curPos.stopPrice ?? curPos.entryPrice * (1 - Math.max(config.stopLossPct, 12) / 100);
          if (bar.low <= activeStop) {
            const isTrailingProfit = activeStop >= curPos.entryPrice;
            closePosition(
              i,
              activeStop,
              isTrailingProfit ? 'TRAILING_STOP' : 'STOP_LOSS',
              isTrailingProfit ? '吊灯止盈' : '结构止损'
            );
          } else {
            curPos.highestSinceEntry = Math.max(curPos.highestSinceEntry, bar.high);
            if (!curPos.breakevenArmed && bar.high >= curPos.entryPrice + 1.5 * curPos.initialRisk) {
              curPos.breakevenArmed = true;
              curPos.stopPrice = Math.max(
                activeStop,
                curPos.entryPrice * (1 + feeRate * 2.2 + slipRate * 1.2)
              );
            }
            const chandelierStop = curPos.highestSinceEntry - 3.0 * safeAtr;
            if (chandelierStop > (curPos.stopPrice ?? activeStop)) {
              curPos.stopPrice = chandelierStop;
            }
          }
        } else {
          // SHORT: check prior bar's stopPrice FIRST, then tighten Chandelier trailing (2.2x ATR above lowest low) for next bar
          const activeStop =
            curPos.stopPrice ?? curPos.entryPrice * (1 + Math.max(config.stopLossPct, 12) / 100);
          if (bar.high >= activeStop) {
            const isTrailingProfit = activeStop <= curPos.entryPrice;
            closePosition(
              i,
              activeStop,
              isTrailingProfit ? 'TRAILING_STOP' : 'STOP_LOSS',
              isTrailingProfit ? '吊灯平空' : '空单止损'
            );
          } else {
            curPos.lowestSinceEntry = Math.min(curPos.lowestSinceEntry, bar.low);
            if (!curPos.breakevenArmed && bar.low <= curPos.entryPrice - 1.5 * curPos.initialRisk) {
              curPos.breakevenArmed = true;
              curPos.stopPrice = Math.min(
                activeStop,
                curPos.entryPrice * (1 - feeRate * 2.2 - slipRate * 1.2)
              );
            }
            const chandelierStop = curPos.lowestSinceEntry + 2.2 * safeAtr;
            if (chandelierStop < (curPos.stopPrice ?? activeStop)) {
              curPos.stopPrice = chandelierStop;
            }
          }
        }
      } else if (mode === 'INTRADAY_ICT_SNIPER') {
        if (curPos.side === 'LONG') {
          const activeStop =
            curPos.stopPrice ?? curPos.entryPrice * (1 - Math.max(config.stopLossPct, 1) / 100);
          if (bar.low <= activeStop) {
            closePosition(
              i,
              activeStop,
              curPos.breakevenArmed ? 'TRAILING_STOP' : 'STOP_LOSS',
              curPos.breakevenArmed ? '保本平多' : '止损'
            );
          } else {
            if (!curPos.tp1Hit && curPos.tp1Price !== null && bar.high >= curPos.tp1Price) {
              closePartialPosition(i, curPos.tp1Price, 0.5, 'TP1·减半推保本');
            }
            if (posBox.current && curPos.tp2Price !== null && bar.high >= curPos.tp2Price) {
              closePosition(i, curPos.tp2Price, 'TAKE_PROFIT', 'TP2全止盈');
            }
          }
        } else {
          const activeStop =
            curPos.stopPrice ?? curPos.entryPrice * (1 + Math.max(config.stopLossPct, 1) / 100);
          if (bar.high >= activeStop) {
            closePosition(
              i,
              activeStop,
              curPos.breakevenArmed ? 'TRAILING_STOP' : 'STOP_LOSS',
              curPos.breakevenArmed ? '保本平空' : '空单止损'
            );
          } else {
            if (!curPos.tp1Hit && curPos.tp1Price !== null && bar.low <= curPos.tp1Price) {
              closePartialPosition(i, curPos.tp1Price, 0.5, 'TP1·减半推保本');
            }
            if (posBox.current && curPos.tp2Price !== null && bar.low <= curPos.tp2Price) {
              closePosition(i, curPos.tp2Price, 'TAKE_PROFIT', 'TP2空全止盈');
            }
          }
        }
      } else {
        // Legacy modes: MA_ONLY, ICT_PRICE_ACTION, MA_ICT_CONFLUENCE
        if (curPos.side === 'LONG') {
          const stopPrice = curPos.entryPrice * (1 - config.stopLossPct / 100);
          const tpPrice = curPos.entryPrice * (1 + config.takeProfitPct / 100);
          if (config.stopLossPct > 0 && bar.low <= stopPrice) {
            closePosition(i, stopPrice, 'STOP_LOSS');
          } else if (config.takeProfitPct > 0 && bar.high >= tpPrice) {
            closePosition(i, tpPrice, 'TAKE_PROFIT');
          }
        } else {
          const stopPrice = curPos.entryPrice * (1 + config.stopLossPct / 100);
          const tpPrice = curPos.entryPrice * (1 - config.takeProfitPct / 100);
          if (config.stopLossPct > 0 && bar.high >= stopPrice) {
            closePosition(i, stopPrice, 'STOP_LOSS');
          } else if (config.takeProfitPct > 0 && bar.low <= tpPrice) {
            closePosition(i, tpPrice, 'TAKE_PROFIT');
          }
        }
      }
    }

    // 2. Evaluate strategy signal according to selected mode
    if (i > 0) {
      const prevFast = fastMa[i - 1];
      const prevSlow = slowMa[i - 1];
      const currFast = fastMa[i];
      const currSlow = slowMa[i];

      const hasMa =
        prevFast !== null && prevSlow !== null && currFast !== null && currSlow !== null;
      const goldenCross = hasMa && prevFast <= prevSlow && currFast > currSlow;
      const deathCross = hasMa && prevFast >= prevSlow && currFast < currSlow;
      const maBullish = hasMa && currFast > currSlow;
      const maBearish = hasMa && currFast < currSlow;

      const atrVolatilityOk =
        !config.atrFilterEnabled ||
        atr === null ||
        atr / Math.max(bar.close, 1e-8) >= 0.002;

      if (mode === 'SWING_VOL_TREND') {
        const safeAtr = atr && atr > 0 ? atr : bar.close * 0.015;
        const atrMean = atrSma20[i];
        const volExpansionOk =
          !config.atrFilterEnabled ||
          atr === null ||
          atrMean === null ||
          atr >= atrMean * 0.95;

        const ictEval = evaluateCausalIctBarTriggers(candles, ictAnalysis, i, {
          useFvg: true,
          useOrderBlock: true,
          useLiquiditySweep: false,
          requireDiscountPremium: false, // Never lock out strong trend breakouts
        });

        // Compute recent 30-bar dealing percentile & volume spike for crypto panic-bottom short lock
        const winStart = Math.max(0, i - 30);
        let winHigh = -Infinity;
        let winLow = Infinity;
        for (let k = winStart; k <= i; k++) {
          if (candles[k].high > winHigh) winHigh = candles[k].high;
          if (candles[k].low < winLow) winLow = candles[k].low;
        }
        const dealingPct =
          winHigh > winLow ? ((bar.close - winLow) / (winHigh - winLow)) * 100 : 50;
        const avgV = avgVol20[i] ?? bar.volume;
        const volSpike = avgV > 0 ? bar.volume / avgV : 1;
        const panicBottomShortLocked = dealingPct < 35 && volSpike > 2.5;

        // Only exit on deep trend breakdown below Slow MA (let Chandelier trailing handle normal trend rides)
        if (posBox.current && posBox.current.side === 'LONG' && currSlow !== null) {
          if (bar.close < currSlow && deathCross) {
            closePosition(i, bar.close, 'MA_CROSS', '趋势跌破平多');
          }
        } else if (posBox.current && posBox.current.side === 'SHORT' && currSlow !== null) {
          if (bar.close > currSlow && goldenCross) {
            closePosition(i, bar.close, 'MA_CROSS', '趋势转强平空');
          }
        }

        // Guard against same-bar re-entry after Chandelier/Stop exit (and enforce 2-bar cooldown after stop/chandelier exit)
        const exitedThisBar = lastExitBarIndex === i;
        const stopCooldownClear = i - lastStopOrTrailingExitBarIndex >= 2;
        const hasCurrentMa = currFast !== null && currSlow !== null;
        if (
          !posBox.current &&
          !exitedThisBar &&
          stopCooldownClear &&
          hasCurrentMa &&
          volExpansionOk
        ) {
          const keltnerUpper = currFast + 1.5 * safeAtr;
          const keltnerLower = currFast - 1.5 * safeAtr;
          const prevKeltnerUpper = (prevFast ?? currFast) + 1.5 * safeAtr;
          const prevKeltnerLower = (prevFast ?? currFast) - 1.5 * safeAtr;
          const isInitialSlowWarmup = prevSlow === null && currSlow !== null;

          const slow5Ago = i >= 5 ? slowMa[i - 5] : null;
          const trendSpreadBullOk =
            currFast > currSlow * 1.004 && (slow5Ago === null || currSlow > slow5Ago);
          const trendSpreadBearOk =
            currFast < currSlow * 0.996 && (slow5Ago === null || currSlow < slow5Ago);

          const freshKeltnerBreakLong =
            bar.close > bar.open &&
            bar.close > keltnerUpper &&
            (candles[i - 1].close <= prevKeltnerUpper || goldenCross || isInitialSlowWarmup);
          const breakoutLong =
            bar.close > currFast &&
            currFast > currSlow &&
            (slow5Ago === null || currSlow >= slow5Ago || goldenCross) &&
            (freshKeltnerBreakLong || (bar.close > bar.open && ictEval.hasBullishStructureEvent));
          const shallowPullbackLong =
            trendSpreadBullOk &&
            bar.low <= currFast * 1.003 &&
            bar.close > currFast &&
            bar.close > bar.open;

          const freshKeltnerBreakShort =
            bar.close < bar.open &&
            bar.close < keltnerLower &&
            (candles[i - 1].close >= prevKeltnerLower || deathCross || isInitialSlowWarmup);
          const breakoutShort =
            config.allowShort &&
            !panicBottomShortLocked &&
            bar.close < currFast &&
            currFast < currSlow &&
            (slow5Ago === null || currSlow <= slow5Ago || deathCross) &&
            (freshKeltnerBreakShort || (bar.close < bar.open && ictEval.hasBearishStructureEvent));
          const shallowPullbackShort =
            config.allowShort &&
            !panicBottomShortLocked &&
            trendSpreadBearOk &&
            bar.high >= currFast * 0.997 &&
            bar.close < currFast &&
            bar.close < bar.open;

          if (breakoutLong || shallowPullbackLong) {
            const recentLow = Math.min(
              ...candles.slice(Math.max(0, i - 10), i + 1).map((c) => c.low)
            );
            const rawStop = Math.min(bar.close - 2.2 * safeAtr, recentLow * 0.998);
            const maxStopFloor = bar.close * (1 - Math.max(config.stopLossPct, 12) / 100);
            const stopPrice = Math.max(rawStop, maxStopFloor);
            openPosition(
              i,
              'LONG',
              bar.close,
              breakoutLong ? '波动突破多' : 'EMA20浅回踩多',
              { stopPrice, tp1Price: null, tp2Price: null, riskBudgetPct: 1.2 }
            );
          } else if (breakoutShort || shallowPullbackShort) {
            const recentHigh = Math.max(
              ...candles.slice(Math.max(0, i - 10), i + 1).map((c) => c.high)
            );
            const rawStop = Math.max(bar.close + 2.2 * safeAtr, recentHigh * 1.002);
            const maxStopCap = bar.close * (1 + Math.max(config.stopLossPct, 12) / 100);
            const stopPrice = Math.min(rawStop, maxStopCap);
            openPosition(
              i,
              'SHORT',
              bar.close,
              breakoutShort ? '波动跌破空' : 'EMA20反抽空',
              { stopPrice, tp1Price: null, tp2Price: null, riskBudgetPct: 1.2 }
            );
          }
        }
      } else if (mode === 'INTRADAY_ICT_SNIPER') {
        const safeAtr = atr && atr > 0 ? atr : bar.close * 0.005;
        const ictEval = evaluateCausalIctBarTriggers(candles, ictAnalysis, i, {
          useFvg: config.ictUseFvgEntry ?? true,
          useOrderBlock: config.ictUseOrderBlockEntry ?? true,
          useLiquiditySweep: config.ictUseLiquiditySweep ?? true,
          requireDiscountPremium: config.ictRequireDiscountPremium ?? true,
          freshZoneOnly: true,
        });

        // No MA golden-cross chasing; only liquidity sweep reversals or fresh FVG/OB pullback after displacement
        const avgV = avgVol20[i] ?? bar.volume;
        const recentDisplacement = candles
          .slice(Math.max(0, i - 4), i + 1)
          .some((c) => avgV > 0 && c.volume > avgV * 1.25);

        // Exit on hard opposing CHoCH
        if (posBox.current && posBox.current.side === 'LONG' && ictEval.bearishTrigger?.includes('CHoCH')) {
          closePosition(i, bar.close, 'ICT_REVERSAL', 'CHoCH平多');
        } else if (
          posBox.current &&
          posBox.current.side === 'SHORT' &&
          ictEval.bullishTrigger?.includes('CHoCH')
        ) {
          closePosition(i, bar.close, 'ICT_REVERSAL', 'CHoCH平空');
        }

        const exitedThisBar = lastExitBarIndex === i;
        if (!posBox.current && !exitedThisBar && atrVolatilityOk) {
          // Higher-Timeframe EMA200 Regime Lock (prevents left-side counter-trend knife catching)
          const htfFilterActive = config.htfTrendFilterEnabled ?? true;
          const currHtf = htfEma200[i];
          const prevHtf = i >= 8 ? htfEma200[i - 8] : null;
          const htfBearish =
            htfFilterActive &&
            currHtf !== null &&
            bar.close < currHtf &&
            (prevHtf === null || currHtf <= prevHtf * 1.0005);
          const htfBullish =
            htfFilterActive &&
            currHtf !== null &&
            bar.close > currHtf &&
            (prevHtf === null || currHtf >= prevHtf * 0.9995);

          // Local 40-bar dealing percentile for extreme exhaustion check
          const drStart = Math.max(0, i - 40);
          let drHigh = -Infinity;
          let drLow = Infinity;
          for (let k = drStart; k <= i; k++) {
            if (candles[k].high > drHigh) drHigh = candles[k].high;
            if (candles[k].low < drLow) drLow = candles[k].low;
          }
          const dealingPct = drHigh > drLow ? ((bar.close - drLow) / (drHigh - drLow)) * 100 : 50;

          const isLongSweep = Boolean(ictEval.bullishTrigger?.includes('扫SSL'));
          const isLongChochConfirmed =
            Boolean(ictEval.bullishTrigger?.includes('CHoCH')) || ictEval.hasBullishStructureEvent;
          const rawLongFvgOb =
            Boolean(ictEval.bullishTrigger) &&
            !isLongSweep &&
            recentDisplacement &&
            ictEval.structureBiasAtBar !== 'BEARISH';

          const isShortSweep = Boolean(ictEval.bearishTrigger?.includes('扫BSL'));
          const isShortChochConfirmed =
            Boolean(ictEval.bearishTrigger?.includes('CHoCH')) || ictEval.hasBearishStructureEvent;
          const rawShortFvgOb =
            Boolean(ictEval.bearishTrigger) &&
            !isShortSweep &&
            recentDisplacement &&
            ictEval.structureBiasAtBar !== 'BULLISH';

          // In HTF bear regime: block left-side LONG FVG/OB; only allow extreme deep-discount SSL sweep + right-side CHoCH
          const allowLong = htfBearish
            ? isLongSweep && dealingPct <= 28 && isLongChochConfirmed
            : isLongSweep || rawLongFvgOb;

          // Symmetrically in HTF bull regime: block left-side SHORT FVG/OB; only allow extreme premium BSL sweep + right-side CHoCH
          const allowShort = htfBullish
            ? isShortSweep && dealingPct >= 72 && isShortChochConfirmed
            : isShortSweep || rawShortFvgOb;

          // Structural stop uses tight sweep-wick / OB extreme + 0.12xATR cushion (0.35xATR floor prevents zero-div on tiny dojis)
          // while risk-based sizing (0.5% risk budget per trade up to 95% notional) keeps 1R dollar weight strictly uniform.
          const maxStructuralStopPct = Math.max(config.stopLossPct * 2.5, 4.5);

          if (allowLong) {
            const recentLow = Math.min(
              ...candles.slice(Math.max(0, i - 6), i + 1).map((c) => c.low)
            );
            const structuralStop = isLongSweep
              ? Math.min(bar.low - 0.12 * safeAtr, bar.close - 0.35 * safeAtr)
              : Math.min(recentLow - 0.12 * safeAtr, bar.close - 0.35 * safeAtr);
            const risk = bar.close - structuralStop;
            if (risk > 0 && (risk / bar.close) * 100 <= maxStructuralStopPct) {
              const unbrokenHigh = findNearestUnbrokenOverheadResistance(i, bar.close);
              const tp1Candidate =
                unbrokenHigh !== null
                  ? unbrokenHigh * 0.999
                  : bar.close + risk * 1.35;
              const tp1R = (tp1Candidate - bar.close) / risk;
              // Headroom Veto: skip sniper entry if first unbroken resistance is < 1.0R away!
              if (tp1R >= 1.0) {
                const tp2Candidate = Math.max(
                  tp1Candidate + risk * 0.85,
                  bar.close + risk * 2.2
                );
                openPosition(
                  i,
                  'LONG',
                  bar.close,
                  isLongSweep ? '扫SSL反转多' : `${ictEval.bullishTrigger ?? 'FVG回踩多'}`,
                  {
                    stopPrice: structuralStop,
                    tp1Price: tp1Candidate,
                    tp2Price: tp2Candidate,
                    riskBudgetPct: 0.5,
                  }
                );
              }
            }
          } else if (config.allowShort && allowShort) {
            const recentHigh = Math.max(
              ...candles.slice(Math.max(0, i - 6), i + 1).map((c) => c.high)
            );
            const structuralStop = isShortSweep
              ? Math.max(bar.high + 0.12 * safeAtr, bar.close + 0.35 * safeAtr)
              : Math.max(recentHigh + 0.12 * safeAtr, bar.close + 0.35 * safeAtr);
            const risk = structuralStop - bar.close;
            if (risk > 0 && (risk / bar.close) * 100 <= maxStructuralStopPct) {
              const unbrokenLow = findNearestUnbrokenUnderlyingSupport(i, bar.close);
              const tp1Candidate =
                unbrokenLow !== null
                  ? unbrokenLow * 1.001
                  : bar.close - risk * 1.35;
              const tp1R = (bar.close - tp1Candidate) / risk;
              // Headroom Veto for SHORT
              if (tp1R >= 1.0) {
                const tp2Candidate = Math.min(
                  tp1Candidate - risk * 0.85,
                  bar.close - risk * 2.2
                );
                openPosition(
                  i,
                  'SHORT',
                  bar.close,
                  isShortSweep ? '扫BSL反转空' : `${ictEval.bearishTrigger ?? 'FVG反抽空'}`,
                  {
                    stopPrice: structuralStop,
                    tp1Price: tp1Candidate,
                    tp2Price: tp2Candidate,
                    riskBudgetPct: 0.5,
                  }
                );
              }
            }
          }
        }
      } else if (mode === 'MA_ONLY') {
        if (goldenCross) {
          if (posBox.current && posBox.current.side === 'SHORT') {
            closePosition(i, bar.close, 'MA_CROSS');
          }
          if (!posBox.current && atrVolatilityOk) {
            openPosition(i, 'LONG', bar.close, '金叉做多');
          }
        } else if (deathCross) {
          if (posBox.current && posBox.current.side === 'LONG') {
            closePosition(i, bar.close, 'MA_CROSS');
          }
          if (!posBox.current && config.allowShort && atrVolatilityOk) {
            openPosition(i, 'SHORT', bar.close, '死叉做空');
          }
        }
      } else if (mode === 'ICT_PRICE_ACTION') {
        const ictEval = evaluateCausalIctBarTriggers(candles, ictAnalysis, i, ictTriggerOpts);

        const longEntryTag =
          ictEval.bullishTrigger &&
          (ictEval.structureBiasAtBar !== 'BEARISH' ||
            ictEval.bullishTrigger.includes('扫SSL') ||
            ictEval.bullishTrigger.includes('CHoCH'))
            ? ictEval.bullishTrigger
            : null;

        const shortEntryTag =
          ictEval.bearishTrigger &&
          (ictEval.structureBiasAtBar !== 'BULLISH' ||
            ictEval.bearishTrigger.includes('扫BSL') ||
            ictEval.bearishTrigger.includes('CHoCH'))
            ? ictEval.bearishTrigger
            : null;

        if (posBox.current && posBox.current.side === 'LONG' && (shortEntryTag || ictEval.hasBearishStructureEvent)) {
          closePosition(i, bar.close, 'ICT_REVERSAL', 'ICT平多');
        } else if (
          posBox.current &&
          posBox.current.side === 'SHORT' &&
          (longEntryTag || ictEval.hasBullishStructureEvent)
        ) {
          closePosition(i, bar.close, 'ICT_REVERSAL', 'ICT平空');
        }

        if (!posBox.current && atrVolatilityOk) {
          if (longEntryTag) {
            openPosition(i, 'LONG', bar.close, longEntryTag);
          } else if (shortEntryTag && config.allowShort) {
            openPosition(i, 'SHORT', bar.close, shortEntryTag);
          }
        }
      } else {
        // MA_ICT_CONFLUENCE
        const ictEval = evaluateCausalIctBarTriggers(candles, ictAnalysis, i, ictTriggerOpts);

        if (posBox.current && posBox.current.side === 'LONG') {
          const bslLostFastMa =
            Boolean(ictEval.bearishTrigger?.includes('扫BSL')) &&
            currFast !== null &&
            bar.close < currFast;
          if (deathCross) {
            closePosition(i, bar.close, 'MA_CROSS', '平多');
          } else if (ictEval.bearishTrigger?.includes('CHoCH') || bslLostFastMa) {
            closePosition(i, bar.close, 'ICT_REVERSAL', 'ICT平多');
          }
        } else if (posBox.current && posBox.current.side === 'SHORT') {
          const sslReclaimedFastMa =
            Boolean(ictEval.bullishTrigger?.includes('扫SSL')) &&
            currFast !== null &&
            bar.close > currFast;
          if (goldenCross) {
            closePosition(i, bar.close, 'MA_CROSS', '平空');
          } else if (ictEval.bullishTrigger?.includes('CHoCH') || sslReclaimedFastMa) {
            closePosition(i, bar.close, 'ICT_REVERSAL', 'ICT平空');
          }
        }

        if (!posBox.current && atrVolatilityOk) {
          if (maBullish && ictEval.bullishTrigger) {
            openPosition(i, 'LONG', bar.close, `MA+${ictEval.bullishTrigger}`);
          } else if (goldenCross && ictEval.structureBiasAtBar !== 'BEARISH') {
            openPosition(i, 'LONG', bar.close, '均线+结构多');
          } else if (config.allowShort && maBearish && ictEval.bearishTrigger) {
            openPosition(i, 'SHORT', bar.close, `MA+${ictEval.bearishTrigger}`);
          } else if (config.allowShort && deathCross && ictEval.structureBiasAtBar !== 'BULLISH') {
            openPosition(i, 'SHORT', bar.close, '均线+结构空');
          }
        }
      }
    }

    // 3. Mark-to-market equity
    let mtmEquity = cash;
    if (posBox.current) {
      const curPos = posBox.current;
      if (curPos.side === 'LONG') {
        mtmEquity += curPos.quantity * bar.close;
      } else {
        const entryNotional = curPos.entryPrice * curPos.quantity;
        const unrealized = (curPos.entryPrice - bar.close) * curPos.quantity;
        mtmEquity += entryNotional + unrealized;
      }
    }

    if (mtmEquity > peakEquity) peakEquity = mtmEquity;
    const drawdownPct = peakEquity > 0 ? ((peakEquity - mtmEquity) / peakEquity) * 100 : 0;
    if (drawdownPct > maxDrawdownPct) maxDrawdownPct = drawdownPct;

    if (i > 0 && prevEquity > 0) {
      barReturns.push((mtmEquity - prevEquity) / prevEquity);
    }
    prevEquity = mtmEquity;

    const benchmarkEquity = config.initialCapital * (bar.close / firstClose);
    equityCurve.push({
      time: bar.time,
      equity: mtmEquity,
      drawdownPct,
      benchmarkEquity,
    });
  }

  // Close open position at final bar for clean realized accounting
  if (posBox.current) {
    closePosition(candles.length - 1, candles[candles.length - 1].close, 'END_OF_DATA');
    if (equityCurve.length > 0) {
      equityCurve[equityCurve.length - 1].equity = cash;
    }
  }

  const finalEquity =
    equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].equity : config.initialCapital;
  const totalReturnPct = ((finalEquity - config.initialCapital) / config.initialCapital) * 100;
  const buyAndHoldReturnPct =
    ((candles[candles.length - 1].close - firstClose) / firstClose) * 100;

  const years = Math.max(candles.length / barsPerYear, 1 / 365);
  const annualizedReturnPct =
    finalEquity > 0
      ? (Math.pow(finalEquity / config.initialCapital, 1 / years) - 1) * 100
      : -100;

  let sharpeRatio = 0;
  if (barReturns.length > 2) {
    const meanRet = barReturns.reduce((a, b) => a + b, 0) / barReturns.length;
    const variance =
      barReturns.reduce((acc, r) => acc + (r - meanRet) * (r - meanRet), 0) /
      barReturns.length;
    const stdRet = Math.sqrt(variance);
    if (stdRet > 1e-10) {
      sharpeRatio = (meanRet / stdRet) * Math.sqrt(barsPerYear);
    }
  }

  // Aggregate partial exits (e.g. TP1_PARTIAL + breakeven/TP2 close) by positionId so
  // 1 opened position strictly counts as 1 trade in winRatePct, totalTrades, and direction stats.
  const positionTrades = aggregateTradesByPosition(trades);
  const winningTrades = positionTrades.filter((t) => t.pnlUsdt > 0);
  const losingTrades = positionTrades.filter((t) => t.pnlUsdt <= 0);
  const grossProfit = winningTrades.reduce((a, t) => a + t.pnlUsdt, 0);
  const grossLoss = Math.abs(losingTrades.reduce((a, t) => a + t.pnlUsdt, 0));
  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 0;
  const winRatePct = positionTrades.length > 0 ? (winningTrades.length / positionTrades.length) * 100 : 0;
  const avgHoldBars =
    positionTrades.length > 0
      ? positionTrades.reduce((a, t) => a + t.barsHeld, 0) / positionTrades.length
      : 0;

  const longStats = computeDirectionStats(positionTrades, 'LONG');
  const shortStats = computeDirectionStats(positionTrades, 'SHORT');

  const metrics: BacktestMetrics = {
    totalReturnPct,
    annualizedReturnPct: Math.max(-100, Math.min(9999, annualizedReturnPct)),
    buyAndHoldReturnPct,
    maxDrawdownPct,
    sharpeRatio,
    winRatePct,
    profitFactor,
    totalTrades: positionTrades.length,
    winningTrades: winningTrades.length,
    losingTrades: losingTrades.length,
    avgHoldBars,
    totalCommissionUsdt: totalCommission,
    finalEquity,
    longStats,
    shortStats,
  };

  return {
    metrics,
    trades,
    equityCurve,
    markers,
    fastMa,
    slowMa,
    ictAnalysis,
  };
}

/**
 * Evaluate latest live bar for automated strategy signal (MA + ICT + Dual Engines)
 */
export function detectLatestMaSignal(
  candles: Candle[],
  config: MaStrategyConfig
): {
  signal: 'BUY' | 'SELL' | 'HOLD';
  fastVal: number | null;
  slowVal: number | null;
  reason?: string;
} {
  if (candles.length < config.slowPeriod + 2) {
    return { signal: 'HOLD', fastVal: null, slowVal: null };
  }
  const closes = candles.map((c) => c.close);
  const fastMa = computeMa(closes, config.fastPeriod, config.maType);
  const slowMa = computeMa(closes, config.slowPeriod, config.maType);
  const n = candles.length - 1;
  const pf = fastMa[n - 1];
  const ps = slowMa[n - 1];
  const cf = fastMa[n];
  const cs = slowMa[n];

  if (pf === null || ps === null || cf === null || cs === null) {
    return { signal: 'HOLD', fastVal: cf, slowVal: cs };
  }

  const mode: StrategyMode = config.strategyMode ?? 'MA_ONLY';
  if (mode === 'MA_ONLY') {
    if (pf <= ps && cf > cs) return { signal: 'BUY', fastVal: cf, slowVal: cs, reason: '均线金叉' };
    if (pf >= ps && cf < cs) return { signal: 'SELL', fastVal: cf, slowVal: cs, reason: '均线死叉' };
    return { signal: 'HOLD', fastVal: cf, slowVal: cs };
  }

  const ict = analyzeIctPriceAction(candles, { swingLookback: config.ictSwingLookback ?? 3 });
  const ictEval = evaluateCausalIctBarTriggers(candles, ict, n, {
    useFvg: config.ictUseFvgEntry ?? true,
    useOrderBlock: config.ictUseOrderBlockEntry ?? true,
    useLiquiditySweep: config.ictUseLiquiditySweep ?? true,
    requireDiscountPremium: mode === 'SWING_VOL_TREND' ? false : (config.ictRequireDiscountPremium ?? true),
    freshZoneOnly: mode === 'INTRADAY_ICT_SNIPER',
  });

  if (mode === 'SWING_VOL_TREND') {
    const atrSeries = calculateATR(candles, config.atrPeriod);
    const atr = atrSeries[n] ?? candles[n].close * 0.015;
    const bar = candles[n];
    const prevBar = candles[n - 1];
    const keltnerUpper = cf + 1.5 * atr;
    const prevKeltnerUpper = pf + 1.5 * atr;
    const keltnerLower = cf - 1.5 * atr;
    const prevKeltnerLower = pf - 1.5 * atr;
    const goldenCross = pf <= ps && cf > cs;
    const deathCross = pf >= ps && cf < cs;
    const freshKeltnerBreakLong =
      bar.close > bar.open &&
      bar.close > keltnerUpper &&
      (prevBar.close <= prevKeltnerUpper || goldenCross);
    const freshKeltnerBreakShort =
      bar.close < bar.open &&
      bar.close < keltnerLower &&
      (prevBar.close >= prevKeltnerLower || deathCross);

    if (
      bar.close > cf &&
      cf > cs &&
      (freshKeltnerBreakLong || (bar.close > bar.open && ictEval.hasBullishStructureEvent))
    ) {
      return { signal: 'BUY', fastVal: cf, slowVal: cs, reason: '长周期波动率突破多' };
    }
    if (cf > cs && bar.low <= cf * 1.003 && bar.close > cf && bar.close > bar.open) {
      return { signal: 'BUY', fastVal: cf, slowVal: cs, reason: '长周期均线浅回踩多' };
    }
    if (
      bar.close < cf &&
      cf < cs &&
      (freshKeltnerBreakShort || (bar.close < bar.open && ictEval.hasBearishStructureEvent))
    ) {
      return { signal: 'SELL', fastVal: cf, slowVal: cs, reason: '长周期波动率跌破空' };
    }
    return { signal: 'HOLD', fastVal: cf, slowVal: cs };
  }

  if (mode === 'INTRADAY_ICT_SNIPER') {
    const bar = candles[n];
    const atrSeries = calculateATR(candles, config.atrPeriod);
    const safeAtr = (atrSeries[n] ?? 0) > 0 ? atrSeries[n]! : bar.close * 0.005;
    const htfPeriod = candles.length >= 210 ? 200 : Math.max(50, Math.floor(candles.length * 0.4));
    const htfEma = calculateEMA(closes, htfPeriod);
    const htfFilterActive = config.htfTrendFilterEnabled ?? true;
    const currHtf = htfEma[n];
    const prevHtf = n >= 8 ? htfEma[n - 8] : null;
    const htfBearish =
      htfFilterActive &&
      currHtf !== null &&
      bar.close < currHtf &&
      (prevHtf === null || currHtf <= prevHtf * 1.0005);
    const htfBullish =
      htfFilterActive &&
      currHtf !== null &&
      bar.close > currHtf &&
      (prevHtf === null || currHtf >= prevHtf * 0.9995);

    const drStart = Math.max(0, n - 40);
    let drHigh = -Infinity;
    let drLow = Infinity;
    for (let k = drStart; k <= n; k++) {
      if (candles[k].high > drHigh) drHigh = candles[k].high;
      if (candles[k].low < drLow) drLow = candles[k].low;
    }
    const dealingPct = drHigh > drLow ? ((bar.close - drLow) / (drHigh - drLow)) * 100 : 50;

    const isLongSweep = Boolean(ictEval.bullishTrigger?.includes('扫SSL'));
    const isLongChoch =
      Boolean(ictEval.bullishTrigger?.includes('CHoCH')) || ictEval.hasBullishStructureEvent;
    const rawLong =
      isLongSweep || (Boolean(ictEval.bullishTrigger) && ictEval.structureBiasAtBar !== 'BEARISH');
    const allowLong = htfBearish ? isLongSweep && dealingPct <= 28 && isLongChoch : rawLong;

    const isShortSweep = Boolean(ictEval.bearishTrigger?.includes('扫BSL'));
    const isShortChoch =
      Boolean(ictEval.bearishTrigger?.includes('CHoCH')) || ictEval.hasBearishStructureEvent;
    const rawShort =
      isShortSweep || (Boolean(ictEval.bearishTrigger) && ictEval.structureBiasAtBar !== 'BULLISH');
    const allowShort = htfBullish ? isShortSweep && dealingPct >= 72 && isShortChoch : rawShort;

    const lookbackStart = Math.max(0, n - 60);
    if (allowLong) {
      const recentLow = Math.min(...candles.slice(Math.max(0, n - 6), n + 1).map((c) => c.low));
      const stop = isLongSweep
        ? Math.min(bar.low - 0.12 * safeAtr, bar.close - 0.35 * safeAtr)
        : Math.min(recentLow - 0.12 * safeAtr, bar.close - 0.35 * safeAtr);
      const risk = bar.close - stop;
      let nearestHigh: number | null = null;
      for (const s of ict.swings) {
        if (s.kind !== 'HIGH' || s.index >= n || s.index < lookbackStart || s.price <= bar.close * 1.001) continue;
        let broken = false;
        for (let k = s.index + 1; k <= n; k++) {
          if (candles[k].high > s.price * 1.001) {
            broken = true;
            break;
          }
        }
        if (!broken && (nearestHigh === null || s.price < nearestHigh)) nearestHigh = s.price;
      }
      const tp1 = nearestHigh !== null ? nearestHigh * 0.999 : bar.close + risk * 1.35;
      if (risk > 0 && (tp1 - bar.close) / risk >= 1.0) {
        return { signal: 'BUY', fastVal: cf, slowVal: cs, reason: `短线狙击·${ictEval.bullishTrigger}` };
      }
    }
    if (allowShort) {
      const recentHigh = Math.max(...candles.slice(Math.max(0, n - 6), n + 1).map((c) => c.high));
      const stop = isShortSweep
        ? Math.max(bar.high + 0.12 * safeAtr, bar.close + 0.35 * safeAtr)
        : Math.max(recentHigh + 0.12 * safeAtr, bar.close + 0.35 * safeAtr);
      const risk = stop - bar.close;
      let nearestLow: number | null = null;
      for (const s of ict.swings) {
        if (s.kind !== 'LOW' || s.index >= n || s.index < lookbackStart || s.price >= bar.close * 0.999) continue;
        let broken = false;
        for (let k = s.index + 1; k <= n; k++) {
          if (candles[k].low < s.price * 0.999) {
            broken = true;
            break;
          }
        }
        if (!broken && (nearestLow === null || s.price > nearestLow)) nearestLow = s.price;
      }
      const tp1 = nearestLow !== null ? nearestLow * 1.001 : bar.close - risk * 1.35;
      if (risk > 0 && (bar.close - tp1) / risk >= 1.0) {
        return { signal: 'SELL', fastVal: cf, slowVal: cs, reason: `短线狙击·${ictEval.bearishTrigger}` };
      }
    }
    return { signal: 'HOLD', fastVal: cf, slowVal: cs };
  }

  if (mode === 'ICT_PRICE_ACTION') {
    if (
      ictEval.bullishTrigger &&
      (ictEval.structureBiasAtBar !== 'BEARISH' || ictEval.bullishTrigger.includes('CHoCH'))
    ) {
      return { signal: 'BUY', fastVal: cf, slowVal: cs, reason: ictEval.bullishTrigger };
    }
    if (
      ictEval.bearishTrigger &&
      (ictEval.structureBiasAtBar !== 'BULLISH' || ictEval.bearishTrigger.includes('CHoCH')) &&
      !(cf > cs && candles[n].close > cf && !ictEval.bearishTrigger.includes('CHoCH'))
    ) {
      return { signal: 'SELL', fastVal: cf, slowVal: cs, reason: ictEval.bearishTrigger };
    }
    return { signal: 'HOLD', fastVal: cf, slowVal: cs };
  }

  // MA_ICT_CONFLUENCE
  const goldenCross = pf <= ps && cf > cs;
  const deathCross = pf >= ps && cf < cs;
  if ((cf > cs && ictEval.bullishTrigger) || (goldenCross && ictEval.structureBiasAtBar !== 'BEARISH')) {
    return {
      signal: 'BUY',
      fastVal: cf,
      slowVal: cs,
      reason: ictEval.bullishTrigger ? `MA+${ictEval.bullishTrigger}` : '均线金叉+ICT结构确认',
    };
  }
  if ((cf < cs && ictEval.bearishTrigger) || (deathCross && ictEval.structureBiasAtBar !== 'BULLISH')) {
    return {
      signal: 'SELL',
      fastVal: cf,
      slowVal: cs,
      reason: ictEval.bearishTrigger ? `MA+${ictEval.bearishTrigger}` : '均线死叉+ICT结构确认',
    };
  }
  return { signal: 'HOLD', fastVal: cf, slowVal: cs };
}

function emptyMetrics(initialCapital: number): BacktestMetrics {
  const zeroDir: DirectionPerfStats = {
    trades: 0,
    wins: 0,
    winRatePct: 0,
    profitFactor: 0,
    netPnlUsdt: 0,
  };
  return {
    totalReturnPct: 0,
    annualizedReturnPct: 0,
    buyAndHoldReturnPct: 0,
    maxDrawdownPct: 0,
    sharpeRatio: 0,
    winRatePct: 0,
    profitFactor: 0,
    totalTrades: 0,
    winningTrades: 0,
    losingTrades: 0,
    avgHoldBars: 0,
    totalCommissionUsdt: 0,
    finalEquity: initialCapital,
    longStats: zeroDir,
    shortStats: zeroDir,
  };
}
