import { calculateATR, calculateEMA, calculateSMA } from './indicators.ts';
import { analyzeIctPriceAction, evaluateCausalIctBarTriggers } from './ict.ts';
import type {
  BacktestMetrics,
  BacktestResult,
  BacktestTrade,
  Candle,
  EquityPoint,
  MaStrategyConfig,
  SignalMarker,
  StrategyMode,
} from './types.ts';

export const STRATEGY_MODE_LABELS: Record<StrategyMode, string> = {
  MA_ICT_CONFLUENCE: '均线 + ICT 价格行为共振',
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

function computeMa(closes: number[], period: number, type: 'EMA' | 'SMA'): (number | null)[] {
  return type === 'EMA' ? calculateEMA(closes, period) : calculateSMA(closes, period);
}

/**
 * Event-driven Strategy Backtest Engine supporting:
 * 1) MA_ONLY: Classic Dual Moving Average Crossover
 * 2) ICT_PRICE_ACTION: Pure Smart Money Concepts (BOS/CHoCH + FVG + Order Block + Liquidity Sweep + Discount/Premium)
 * 3) MA_ICT_CONFLUENCE: Higher-regime MA trend filter combined with ICT Price Action precision triggers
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
  const fastMa = computeMa(closes, config.fastPeriod, config.maType);
  const slowMa = computeMa(closes, config.slowPeriod, config.maType);
  const atrSeries = calculateATR(candles, config.atrPeriod);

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
    side: 'LONG' | 'SHORT';
    entryIndex: number;
    entryTime: number;
    entryPrice: number;
    quantity: number;
    entryFee: number;
    entryTag: string;
  }

  const posBox: { current: ActivePos | null } = { current: null };
  const trades: BacktestTrade[] = [];
  const markers: SignalMarker[] = [];
  const equityCurve: EquityPoint[] = [];

  const firstClose = candles[0].close;
  let peakEquity = config.initialCapital;
  let maxDrawdownPct = 0;
  const barReturns: number[] = [];
  let prevEquity = config.initialCapital;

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
        : exitReason === 'TAKE_PROFIT'
          ? 'TAKE_PROFIT'
          : 'SELL';

    const compactExitLabel =
      customExitLabel ??
      (exitReason === 'STOP_LOSS'
        ? '止损'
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

    posBox.current = null;
  };

  const formatCompactEntryLabel = (side: 'LONG' | 'SHORT', entryTag: string): string => {
    const dir = side === 'LONG' ? '多' : '空';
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
    entryTag: string
  ) => {
    const bar = candles[idx];
    const allocCash = cash * (config.positionSizePct / 100);
    if (allocCash <= 10) return;

    const execPrice =
      side === 'LONG' ? rawEntryPrice * (1 + slipRate) : rawEntryPrice * (1 - slipRate);
    const entryFee = allocCash * feeRate;
    const usableNotional = allocCash - entryFee;
    const quantity = usableNotional / execPrice;
    if (quantity <= 0) return;

    cash -= allocCash;
    totalCommission += entryFee;
    posBox.current = {
      side,
      entryIndex: idx,
      entryTime: bar.time,
      entryPrice: execPrice,
      quantity,
      entryFee,
      entryTag,
    };

    markers.push({
      time: bar.time,
      type: side === 'LONG' ? 'BUY' : 'SELL',
      price: execPrice,
      label: formatCompactEntryLabel(side, entryTag),
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];

    // 1. Check stop-loss / take-profit intraday if holding position
    if (posBox.current) {
      const curPos = posBox.current;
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

      const atr = atrSeries[i];
      const atrVolatilityOk =
        !config.atrFilterEnabled ||
        atr === null ||
        atr / Math.max(bar.close, 1e-8) >= 0.002;

      if (mode === 'MA_ONLY') {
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

        // Exit on opposing ICT reversal / sweep
        if (posBox.current && posBox.current.side === 'LONG' && (shortEntryTag || ictEval.hasBearishStructureEvent)) {
          closePosition(i, bar.close, 'ICT_REVERSAL', 'ICT平多');
        } else if (
          posBox.current &&
          posBox.current.side === 'SHORT' &&
          (longEntryTag || ictEval.hasBullishStructureEvent)
        ) {
          closePosition(i, bar.close, 'ICT_REVERSAL', 'ICT平空');
        }

        // Open on ICT setup
        if (!posBox.current && atrVolatilityOk) {
          if (longEntryTag) {
            openPosition(i, 'LONG', bar.close, longEntryTag);
          } else if (shortEntryTag && config.allowShort) {
            openPosition(i, 'SHORT', bar.close, shortEntryTag);
          }
        }
      } else {
        // MA_ICT_CONFLUENCE: MA defines trend regime, ICT provides precision entry/exit confirmation
        const ictEval = evaluateCausalIctBarTriggers(candles, ictAnalysis, i, ictTriggerOpts);

        // Exit rules: MA cross against position OR bearish CHoCH OR BSL sweep confirmed by close below fast MA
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

        // Entry rules:
        // 1) Bullish MA regime + ICT bullish pullback/sweep/CHoCH -> high-conviction confluence long
        // 2) Fresh MA Golden Cross when ICT structure is NOT bearish -> trend breakout confluence long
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

  // Sharpe Ratio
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

  const winningTrades = trades.filter((t) => t.pnlUsdt > 0);
  const losingTrades = trades.filter((t) => t.pnlUsdt <= 0);
  const grossProfit = winningTrades.reduce((a, t) => a + t.pnlUsdt, 0);
  const grossLoss = Math.abs(losingTrades.reduce((a, t) => a + t.pnlUsdt, 0));
  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 0;
  const winRatePct = trades.length > 0 ? (winningTrades.length / trades.length) * 100 : 0;
  const avgHoldBars =
    trades.length > 0
      ? trades.reduce((a, t) => a + t.barsHeld, 0) / trades.length
      : 0;

  const metrics: BacktestMetrics = {
    totalReturnPct,
    annualizedReturnPct: Math.max(-100, Math.min(9999, annualizedReturnPct)),
    buyAndHoldReturnPct,
    maxDrawdownPct,
    sharpeRatio,
    winRatePct,
    profitFactor,
    totalTrades: trades.length,
    winningTrades: winningTrades.length,
    losingTrades: losingTrades.length,
    avgHoldBars,
    totalCommissionUsdt: totalCommission,
    finalEquity,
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
 * Evaluate latest live bar for automated strategy signal (MA + optional ICT confluence)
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
    requireDiscountPremium: config.ictRequireDiscountPremium ?? true,
  });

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
  };
}
