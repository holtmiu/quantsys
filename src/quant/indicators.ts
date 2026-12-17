import type { Candle } from './types.ts';

/**
 * Simple Moving Average (SMA)
 */
export function calculateSMA(values: number[], period: number): (number | null)[] {
  if (period <= 0) {
    throw new Error('SMA period must be positive');
  }
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return result;

  let windowSum = 0;
  for (let i = 0; i < values.length; i++) {
    windowSum += values[i];
    if (i >= period) {
      windowSum -= values[i - period];
    }
    if (i >= period - 1) {
      result[i] = windowSum / period;
    }
  }
  return result;
}

/**
 * Exponential Moving Average (EMA) seeded with initial SMA
 */
export function calculateEMA(values: number[], period: number): (number | null)[] {
  if (period <= 0) {
    throw new Error('EMA period must be positive');
  }
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return result;

  let seedSum = 0;
  for (let i = 0; i < period; i++) {
    seedSum += values[i];
  }
  let prevEma = seedSum / period;
  result[period - 1] = prevEma;

  const multiplier = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prevEma = (values[i] - prevEma) * multiplier + prevEma;
    result[i] = prevEma;
  }
  return result;
}

/**
 * Average True Range (ATR) using Wilder's smoothing
 */
export function calculateATR(candles: Candle[], period: number): (number | null)[] {
  if (period <= 0) {
    throw new Error('ATR period must be positive');
  }
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length < period + 1) return result;

  const trueRanges: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const highLow = candles[i].high - candles[i].low;
    const highPrevClose = Math.abs(candles[i].high - candles[i - 1].close);
    const lowPrevClose = Math.abs(candles[i].low - candles[i - 1].close);
    trueRanges.push(Math.max(highLow, highPrevClose, lowPrevClose));
  }

  let sum = 0;
  for (let i = 1; i <= period; i++) {
    sum += trueRanges[i];
  }
  let atr = sum / period;
  result[period] = atr;

  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + trueRanges[i]) / period;
    result[i] = atr;
  }
  return result;
}

/**
 * Rolling Standard Deviation
 */
export function calculateRollingStd(values: number[], period: number): (number | null)[] {
  if (period <= 1) {
    throw new Error('Rolling std period must be > 1');
  }
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return result;

  for (let i = period - 1; i < values.length; i++) {
    let mean = 0;
    for (let j = i - period + 1; j <= i; j++) {
      mean += values[j];
    }
    mean /= period;

    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = values[j] - mean;
      variance += diff * diff;
    }
    result[i] = Math.sqrt(variance / period);
  }
  return result;
}

/**
 * Relative Strength Index (RSI)
 */
export function calculateRSI(values: number[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length <= period) return result;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = values[i] - values[i - 1];
    if (delta >= 0) avgGain += delta;
    else avgLoss += Math.abs(delta);
  }
  avgGain /= period;
  avgLoss /= period;

  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < values.length; i++) {
    const delta = values[i] - values[i - 1];
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? Math.abs(delta) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return result;
}

/**
 * Bollinger Bands (middle SMA, upper/lower ± mult * std)
 */
export function calculateBollingerBands(
  values: number[],
  period = 20,
  mult = 2
): {
  upper: (number | null)[];
  middle: (number | null)[];
  lower: (number | null)[];
} {
  const middle = calculateSMA(values, period);
  const std = calculateRollingStd(values, period);
  const upper: (number | null)[] = new Array(values.length).fill(null);
  const lower: (number | null)[] = new Array(values.length).fill(null);
  for (let i = 0; i < values.length; i++) {
    const m = middle[i];
    const s = std[i];
    if (m !== null && s !== null) {
      upper[i] = m + mult * s;
      lower[i] = m - mult * s;
    }
  }
  return { upper, middle, lower };
}

/**
 * Volume Weighted Average Price (VWAP) over the loaded candle window
 */
export function calculateVWAP(candles: Candle[]): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  let cumPV = 0;
  let cumVol = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const typicalPrice = (c.high + c.low + c.close) / 3;
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 1;
    cumPV += typicalPrice * vol;
    cumVol += vol;
    result[i] = cumVol > 0 ? cumPV / cumVol : null;
  }
  return result;
}

/**
 * Moving Average Convergence Divergence (MACD)
 */
export function calculateMACD(
  values: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): {
  macd: (number | null)[];
  signal: (number | null)[];
  histogram: (number | null)[];
} {
  const fast = calculateEMA(values, fastPeriod);
  const slow = calculateEMA(values, slowPeriod);
  const macd: (number | null)[] = new Array(values.length).fill(null);
  const signal: (number | null)[] = new Array(values.length).fill(null);
  const histogram: (number | null)[] = new Array(values.length).fill(null);

  const validMacdValues: number[] = [];
  const validIndices: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (fast[i] !== null && slow[i] !== null) {
      const diff = (fast[i] as number) - (slow[i] as number);
      macd[i] = diff;
      validMacdValues.push(diff);
      validIndices.push(i);
    }
  }

  if (validMacdValues.length >= signalPeriod) {
    const sigSeries = calculateEMA(validMacdValues, signalPeriod);
    for (let k = 0; k < sigSeries.length; k++) {
      const sigVal = sigSeries[k];
      const idx = validIndices[k];
      if (sigVal !== null && macd[idx] !== null) {
        signal[idx] = sigVal;
        histogram[idx] = (macd[idx] as number) - sigVal;
      }
    }
  }

  return { macd, signal, histogram };
}

/**
 * Rolling Z-Score standard deviation departure: (value - SMA(period)) / RollingStd(period).
 * Quantifies objective extreme price deviation (e.g., > +2σ overbought stretch vs < -2σ oversold washout).
 */
export function calculateZScore(values: number[], period = 20): (number | null)[] {
  if (period <= 1) {
    throw new Error('Z-Score period must be > 1');
  }
  const sma = calculateSMA(values, period);
  const std = calculateRollingStd(values, period);
  const result: (number | null)[] = new Array(values.length).fill(null);
  for (let i = 0; i < values.length; i++) {
    const m = sma[i];
    const s = std[i];
    if (m !== null && s !== null) {
      result[i] = s <= 1e-12 ? 0 : (values[i] - m) / s;
    }
  }
  return result;
}

/**
 * Keltner Volatility Channels: EMA(emaPeriod) ± atrMultiplier * ATR(atrPeriod)
 */
export function calculateKeltnerChannels(
  candles: Candle[],
  emaPeriod = 20,
  atrPeriod = 14,
  atrMultiplier = 1.5
): {
  upper: (number | null)[];
  middle: (number | null)[];
  lower: (number | null)[];
} {
  const closes = candles.map((c) => c.close);
  const middle = calculateEMA(closes, emaPeriod);
  const atr = calculateATR(candles, atrPeriod);
  const upper: (number | null)[] = new Array(candles.length).fill(null);
  const lower: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = 0; i < candles.length; i++) {
    const m = middle[i];
    const a = atr[i];
    if (m !== null && a !== null) {
      upper[i] = m + atrMultiplier * a;
      lower[i] = m - atrMultiplier * a;
    }
  }
  return { upper, middle, lower };
}


