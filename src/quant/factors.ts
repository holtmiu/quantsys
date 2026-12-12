import { calculateATR, calculateEMA, calculateRollingStd, calculateSMA } from './indicators.ts';
import type { Candle, FactorEvaluation, FactorId, FactorSeriesPoint } from './types.ts';

function pearsonCorrelation(xs: number[], ys: number[]): number {
  if (xs.length !== ys.length || xs.length < 3) return 0;
  const n = xs.length;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  const denom = Math.sqrt(varX * varY);
  return denom > 1e-12 ? cov / denom : 0;
}

function toRanks(values: number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length);
  for (let r = 0; r < indexed.length; r++) {
    ranks[indexed[r].i] = r + 1;
  }
  return ranks;
}

function spearmanCorrelation(xs: number[], ys: number[]): number {
  if (xs.length !== ys.length || xs.length < 3) return 0;
  return pearsonCorrelation(toRanks(xs), toRanks(ys));
}

function zScoreNormalize(raw: (number | null)[]): (number | null)[] {
  const valid = raw.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length < 3) return raw.map(() => null);
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  const variance = valid.reduce((a, b) => a + (b - mean) ** 2, 0) / valid.length;
  const std = Math.sqrt(variance);
  if (std < 1e-12) return raw.map((v) => (v === null ? null : 0));
  return raw.map((v) => (v === null || !Number.isFinite(v) ? null : Math.max(-3.5, Math.min(3.5, (v - mean) / std))));
}

function evaluateSingleFactor(
  id: FactorId,
  name: string,
  category: FactorEvaluation['category'],
  formula: string,
  description: string,
  candles: Candle[],
  rawValues: (number | null)[],
  forwardHorizon = 5
): FactorEvaluation {
  const zScores = zScoreNormalize(rawValues);
  const xs: number[] = [];
  const ys: number[] = [];
  const series: FactorSeriesPoint[] = [];

  for (let i = 0; i < candles.length; i++) {
    const z = zScores[i];
    if (z === null) continue;
    let fwdRet: number | null = null;
    if (i + forwardHorizon < candles.length) {
      fwdRet = ((candles[i + forwardHorizon].close - candles[i].close) / candles[i].close) * 100;
      xs.push(z);
      ys.push(fwdRet);
    }
    series.push({
      time: candles[i].time,
      zScore: z,
      forwardReturnPct: fwdRet,
    });
  }

  const ic = pearsonCorrelation(xs, ys);
  const rankIc = spearmanCorrelation(xs, ys);

  // Rolling window IC for ICIR stability
  const windowSize = 30;
  const rollingIcs: number[] = [];
  for (let i = windowSize; i <= xs.length; i += 10) {
    rollingIcs.push(pearsonCorrelation(xs.slice(i - windowSize, i), ys.slice(i - windowSize, i)));
  }
  let icir = 0;
  if (rollingIcs.length >= 2) {
    const meanIc = rollingIcs.reduce((a, b) => a + b, 0) / rollingIcs.length;
    const stdIc = Math.sqrt(
      rollingIcs.reduce((a, b) => a + (b - meanIc) ** 2, 0) / rollingIcs.length
    );
    icir = stdIc > 1e-8 ? meanIc / stdIc : 0;
  }

  // Top quintile vs bottom quintile average forward return spread
  let longShortSpreadPct = 0;
  if (xs.length >= 10) {
    const pairs = xs.map((x, idx) => ({ x, y: ys[idx] })).sort((a, b) => a.x - b.x);
    const qSize = Math.max(1, Math.floor(pairs.length * 0.2));
    const bottomAvg = pairs.slice(0, qSize).reduce((a, p) => a + p.y, 0) / qSize;
    const topAvg = pairs.slice(pairs.length - qSize).reduce((a, p) => a + p.y, 0) / qSize;
    longShortSpreadPct = topAvg - bottomAvg;
  }

  const currentZScore = series.length > 0 ? series[series.length - 1].zScore : 0;
  const signalBias: FactorEvaluation['signalBias'] =
    currentZScore >= 0.6 ? '看多' : currentZScore <= -0.6 ? '看空' : '中性';

  return {
    id,
    name,
    category,
    formula,
    description,
    ic,
    rankIc,
    icir,
    longShortSpreadPct,
    currentZScore,
    signalBias,
    series,
  };
}

/**
 * Evaluate mainstream quantitative alpha factors on a single-asset OHLCV series
 * Bridges Stage 1 (MA Trend) toward Stage 2 (Multi-Factor Alpha Modeling)
 */
export function evaluateAlphaFactors(candles: Candle[], forwardHorizon = 5): FactorEvaluation[] {
  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);

  // 1. MOM_20: 20-bar log momentum
  const mom20: (number | null)[] = closes.map((c, i) =>
    i >= 20 ? Math.log(c / Math.max(closes[i - 20], 1e-8)) : null
  );

  // 2. MR_Z20: 20-bar mean reversion negative z-score (oversold => positive alpha)
  const sma20 = calculateSMA(closes, 20);
  const std20 = calculateRollingStd(closes, 20);
  const mrZ20: (number | null)[] = closes.map((c, i) => {
    const m = sma20[i];
    const s = std20[i];
    if (m === null || s === null || s < 1e-10) return null;
    return -((c - m) / s);
  });

  // 3. VOL_ADJ_TREND: (EMA12 - EMA26) / ATR14
  const ema12 = calculateEMA(closes, 12);
  const ema26 = calculateEMA(closes, 26);
  const atr14 = calculateATR(candles, 14);
  const volAdjTrend: (number | null)[] = closes.map((_, i) => {
    const f = ema12[i];
    const s = ema26[i];
    const a = atr14[i];
    if (f === null || s === null || a === null || a < 1e-10) return null;
    return (f - s) / a;
  });

  // 4. VP_DIVERGENCE: Volume-weighted short-term return momentum
  const volSma20 = calculateSMA(volumes, 20);
  const vpDiv: (number | null)[] = closes.map((c, i) => {
    const vAvg = volSma20[i];
    if (i < 5 || vAvg === null || vAvg < 1e-10) return null;
    const ret5 = (c - closes[i - 5]) / Math.max(closes[i - 5], 1e-8);
    const volRatio = volumes[i] / vAvg;
    return ret5 * Math.log1p(volRatio);
  });

  return [
    evaluateSingleFactor(
      'VOL_ADJ_TREND',
      '波动率调整均线趋势',
      '波动率调整',
      '(EMA₁₂ - EMA₂₆) / ATR₁₄',
      '将双均线价差按真实波幅标准化，过滤高噪震荡区间的虚假趋势信号。',
      candles,
      volAdjTrend,
      forwardHorizon
    ),
    evaluateSingleFactor(
      'MOM_20',
      '20周期截面动量',
      '趋势动量',
      'ln(Closeₜ / Closeₜ₋₂₀)',
      '捕捉中短期价格惯性延续效应，适合与均线趋势策略形成多因子打分叠加。',
      candles,
      mom20,
      forwardHorizon
    ),
    evaluateSingleFactor(
      'MR_Z20',
      '20周期均值回归 Z-Score',
      '均值回归',
      '-(Closeₜ - SMA₂₀) / σ₂₀',
      '度量价格偏离短期均值的标准差倍数，在趋势策略回撤期提供逆势对冲信号。',
      candles,
      mrZ20,
      forwardHorizon
    ),
    evaluateSingleFactor(
      'VP_DIVERGENCE',
      '量价放量协动因子',
      '量价微结构',
      'Ret₅ × ln(1 + Volₜ / SMA(Vol)₂₀)',
      '结合 5 周期涨幅与相对成交量倍数，识别有资金量能确认的有效突破。',
      candles,
      vpDiv,
      forwardHorizon
    ),
  ];
}
