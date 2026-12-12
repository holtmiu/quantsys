import { STRATEGY_MODE_LABELS } from './backtest.ts';
import { analyzeIctPriceAction } from './ict.ts';
import {
  calculateATR,
  calculateEMA,
  calculateMACD,
  calculateRSI,
  calculateSMA,
} from './indicators.ts';
import type {
  Candle,
  ChartAiModelPreset,
  ChartIndicatorId,
  ChartSelectedRegion,
  IctAnalysisResult,
  MaStrategyConfig,
  StrategyStudyAlert,
  SymbolId,
  Timeframe,
} from './types.ts';

export type IndicatorCategory = 'TREND' | 'STRUCTURE' | 'MOMENTUM';

export interface ChartIndicatorMeta {
  id: ChartIndicatorId;
  name: string;
  shortLabel: string;
  category: IndicatorCategory;
  color: string;
  description: string;
  isOverlay: boolean;
}

export const CHART_INDICATOR_CATALOG: ChartIndicatorMeta[] = [
  {
    id: 'strategy_ma',
    name: '策略快慢均线 (EMA/SMA)',
    shortLabel: '策略均线',
    category: 'TREND',
    color: '#38BDF8',
    description: '跟随当前策略参数绘制快线与慢线，用于判断趋势方向与动态支撑阻力。',
    isOverlay: true,
  },
  {
    id: 'ema_50',
    name: 'EMA 50 中期均线',
    shortLabel: 'EMA 50',
    category: 'TREND',
    color: '#A78BFA',
    description: '机构常用波段趋势参考线，回踩不破常作为顺势延续参考。',
    isOverlay: true,
  },
  {
    id: 'ema_200',
    name: 'EMA 200 牛熊分界线',
    shortLabel: 'EMA 200',
    category: 'TREND',
    color: '#EC4899',
    description: '长期趋势分水岭，价格位于其上方偏多、下方偏空。',
    isOverlay: true,
  },
  {
    id: 'sma_20',
    name: 'SMA 20 均线',
    shortLabel: 'SMA 20',
    category: 'TREND',
    color: '#2DD4BF',
    description: '经典 20 周期简单移动平均线，适合观察短中期均值回归。',
    isOverlay: true,
  },
  {
    id: 'bollinger',
    name: '布林带 BOLL (20, 2)',
    shortLabel: 'BOLL',
    category: 'TREND',
    color: '#60A5FA',
    description: '20 周期中轨与 ±2 倍标准差通道，用于识别波动率收口与突破极值。',
    isOverlay: true,
  },
  {
    id: 'vwap',
    name: '成交量加权均价 (VWAP)',
    shortLabel: 'VWAP',
    category: 'TREND',
    color: '#FACC15',
    description: '机构日内成交均价基准线，衡量当前买盘相对平均成本的溢价或折价。',
    isOverlay: true,
  },
  {
    id: 'vpvr',
    name: '筹码分布图 VPVR (POC / 70% 价值区)',
    shortLabel: '筹码 VPVR',
    category: 'STRUCTURE',
    color: '#F59E0B',
    description: '实时计算可视区间的水平成交量筹码分布，标出最大成交量控制点 (POC) 与 70% 价值区间 (VAH/VAL)。',
    isOverlay: true,
  },
  {
    id: 'ict_structure',
    name: 'ICT 智能资金结构图层',
    shortLabel: 'ICT 结构',
    category: 'STRUCTURE',
    color: '#22D3EE',
    description: '自动标注 BOS/CHoCH 结构突破、流动性扫荡、活跃 FVG 缺口、订单块 OB 与 50% 均衡位。',
    isOverlay: true,
  },
  {
    id: 'radar_plan',
    name: '盯盘计划投影区间 (入场 / TP / SL)',
    shortLabel: '计划投影',
    category: 'STRUCTURE',
    color: '#26A69A',
    description: '在 K 线图右侧投影当前选中盯盘方案的红绿止损/止盈区间与分批入场位，不遮挡主图。',
    isOverlay: true,
  },
  {
    id: 'open_orders',
    name: '当前活跃委托与止盈止损线',
    shortLabel: '当前委托',
    category: 'STRUCTURE',
    color: '#38BDF8',
    description: '在 K 线图叠加当前活跃限价挂单与持仓止盈/止损价位线（关闭可快速净化图面）。',
    isOverlay: true,
  },
  {
    id: 'strategy_alerts',
    name: '历史策略回测信号点 (仅复盘)',
    shortLabel: '策略信号',
    category: 'STRUCTURE',
    color: '#0ECB81',
    description: '在历史 K 线上标注策略回测买卖点，仅用于复盘学习，默认关闭保持盘面干净。',
    isOverlay: true,
  },
  {
    id: 'sentiment_layer',
    name: '新闻舆情底轨时间轴',
    shortLabel: '新闻底轨',
    category: 'STRUCTURE',
    color: '#A855F7',
    description: '在 K 线图底部独立事件轨展示新闻时间点，悬停或点击看详情，不遮挡 K 线实体。',
    isOverlay: true,
  },
  {
    id: 'position_trades',
    name: '持仓成本线与历史加减仓标记',
    shortLabel: '历史成交',
    category: 'STRUCTURE',
    color: '#F59E0B',
    description: '绘制持仓成本均价线与精简版历史买卖箭头，悬停可查逐笔明细，默认关闭避免图面杂乱。',
    isOverlay: true,
  },
  {
    id: 'volume',
    name: '成交量柱状图 (Volume)',
    shortLabel: '成交量',
    category: 'MOMENTUM',
    color: '#0ECB81',
    description: '底部展示红绿成交量柱，验证突破放量与回调缩量。',
    isOverlay: false,
  },
  {
    id: 'rsi_14',
    name: 'RSI (14) 相对强弱指标',
    shortLabel: 'RSI(14)',
    category: 'MOMENTUM',
    color: '#34D399',
    description: '在图表底部指标栏实时追踪超买 (>70) / 超卖 (<30) 状态并同步给 AI 解盘。',
    isOverlay: false,
  },
  {
    id: 'macd_12_26_9',
    name: 'MACD (12, 26, 9) 趋势动量',
    shortLabel: 'MACD',
    category: 'MOMENTUM',
    color: '#F59E0B',
    description: '追踪快慢指数均线差值 (DIF/DEA/柱体)，辅助判断动量金叉、死叉与背离。',
    isOverlay: false,
  },
];

export const DEFAULT_CHART_INDICATORS: ChartIndicatorId[] = [
  'strategy_ma',
  'ema_200',
  'vpvr',
  'radar_plan',
  'volume',
];

export interface ChartAiModelOption {
  id: ChartAiModelPreset;
  label: string;
  badge: string;
  description: string;
}

export const CHART_AI_MODEL_OPTIONS: ChartAiModelOption[] = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    badge: '极速',
    description: '响应最快，适合盯盘时快速点选 K 线提问与名词解释',
  },
  {
    id: 'gemini-4-hydrogen-fast',
    label: 'Gemini 4 Flash (均衡)',
    badge: '推荐',
    description: '速度与分析质量均衡，适合日常均线 + ICT 结构解盘',
  },
  {
    id: 'gemini-4-hydrogen-deep',
    label: 'Gemini 4 Flash (深度思考)',
    badge: '深度',
    description: '启用深度推理，适合画笔框选区间复盘与策略逻辑教学',
  },
];

/**
 * Pure deterministic summary of a brush-selected K-line range on the chart.
 */
export function summarizeSelectedChartRegion(
  candles: Candle[],
  rawStartTime: number,
  rawEndTime: number,
  ictAnalysis?: IctAnalysisResult
): ChartSelectedRegion | null {
  if (candles.length === 0) return null;
  const startTs = Math.min(rawStartTime, rawEndTime);
  const endTs = Math.max(rawStartTime, rawEndTime);

  let startIndex = -1;
  let endIndex = -1;
  for (let i = 0; i < candles.length; i++) {
    const t = candles[i].time;
    if (t >= startTs && startIndex === -1) startIndex = i;
    if (t <= endTs) endIndex = i;
  }

  // Fallback to nearest bars if selection falls between bar timestamps
  if (startIndex === -1 || endIndex === -1 || startIndex > endIndex) {
    let nearestStart = 0;
    let nearestEnd = 0;
    let bestStartDiff = Infinity;
    let bestEndDiff = Infinity;
    for (let i = 0; i < candles.length; i++) {
      const ds = Math.abs(candles[i].time - startTs);
      const de = Math.abs(candles[i].time - endTs);
      if (ds < bestStartDiff) {
        bestStartDiff = ds;
        nearestStart = i;
      }
      if (de < bestEndDiff) {
        bestEndDiff = de;
        nearestEnd = i;
      }
    }
    startIndex = Math.min(nearestStart, nearestEnd);
    endIndex = Math.max(nearestStart, nearestEnd);
  }

  const slice = candles.slice(startIndex, endIndex + 1);
  if (slice.length === 0) return null;

  const first = slice[0];
  const last = slice[slice.length - 1];
  let highPrice = -Infinity;
  let lowPrice = Infinity;
  let volSum = 0;

  for (const c of slice) {
    if (c.high > highPrice) highPrice = c.high;
    if (c.low < lowPrice) lowPrice = c.low;
    volSum += c.volume;
  }

  const priceChangePct =
    first.open > 0 ? ((last.close - first.open) / first.open) * 100 : 0;
  const rangePct = lowPrice > 0 ? ((highPrice - lowPrice) / lowPrice) * 100 : 0;

  const structureNotes: string[] = [];
  if (ictAnalysis) {
    for (const ev of ictAnalysis.structureEvents) {
      if (ev.index >= startIndex && ev.index <= endIndex) {
        structureNotes.push(
          `${ev.type === 'CHOCH' ? 'CHoCH 反转' : 'BOS 延续'}(${ev.direction === 'BULLISH' ? '看涨' : '看跌'})`
        );
      }
    }
    for (const sw of ictAnalysis.liquiditySweeps) {
      if (sw.index >= startIndex && sw.index <= endIndex) {
        structureNotes.push(sw.kind === 'SSL_SWEEP' ? '扫下方SSL止损' : '扫上方BSL止损');
      }
    }
    for (const fvg of ictAnalysis.fvgs) {
      if (fvg.startIndex >= startIndex && fvg.startIndex <= endIndex) {
        structureNotes.push(fvg.direction === 'BULLISH' ? '形成多头FVG缺口' : '形成空头FVG缺口');
      }
    }
    for (const ob of ictAnalysis.orderBlocks) {
      if (ob.index >= startIndex && ob.index <= endIndex) {
        structureNotes.push(ob.direction === 'BULLISH' ? '形成看涨订单块OB' : '形成看跌订单块OB');
      }
    }
  }

  const uniqueNotes = Array.from(new Set(structureNotes)).slice(0, 6);

  return {
    startTime: first.time,
    endTime: last.time,
    startIndex,
    endIndex,
    barCount: slice.length,
    openPrice: first.open,
    closePrice: last.close,
    highPrice,
    lowPrice,
    priceChangePct,
    rangePct,
    avgVolume: volSum / slice.length,
    structureNotes: uniqueNotes,
  };
}

/**
 * Pure advisory strategy study alert generator.
 * Strictly educational/reminder-only: never executes live orders.
 */
export function evaluateStrategyStudyAlert(params: {
  symbol: SymbolId;
  timeframe: Timeframe;
  candles: Candle[];
  config: MaStrategyConfig;
  stopLossPct: number;
  takeProfitPct: number;
  activeIndicators?: ChartIndicatorId[];
}): StrategyStudyAlert {
  const { symbol, timeframe, candles, config, stopLossPct, takeProfitPct } = params;
  const now = Math.floor(Date.now() / 1000);
  const last = candles[candles.length - 1];
  const price = last?.close ?? 0;
  const closes = candles.map((c) => c.close);

  const fastSeries =
    config.maType === 'EMA'
      ? calculateEMA(closes, config.fastPeriod)
      : calculateSMA(closes, config.fastPeriod);
  const slowSeries =
    config.maType === 'EMA'
      ? calculateEMA(closes, config.slowPeriod)
      : calculateSMA(closes, config.slowPeriod);
  const rsiSeries = calculateRSI(closes, 14);
  const atrSeries = calculateATR(candles, 14);
  const macd = calculateMACD(closes, 12, 26, 9);

  const n = candles.length - 1;
  const fastNow = fastSeries[n];
  const slowNow = slowSeries[n];
  const rsiNow = rsiSeries[n];
  const atrNow = atrSeries[n];
  const macdHist = macd.histogram[n];

  const ict = analyzeIctPriceAction(candles, {
    swingLookback: config.ictSwingLookback ?? 3,
  });

  let bullScore = 0;
  let bearScore = 0;
  const reasons: string[] = [];

  if (fastNow !== null && slowNow !== null) {
    if (fastNow > slowNow) {
      bullScore += 28;
      reasons.push(`✓ ${config.maType}(${config.fastPeriod}) 高于 ${config.maType}(${config.slowPeriod})，均线呈多头排列`);
    } else {
      bearScore += 28;
      reasons.push(`✓ ${config.maType}(${config.fastPeriod}) 低于 ${config.maType}(${config.slowPeriod})，均线呈空头排列`);
    }
  }

  if (ict.bias === 'BULLISH') {
    bullScore += 26;
    reasons.push('✓ ICT 市场结构偏向看涨（近期存在看涨 BOS/CHoCH）');
  } else if (ict.bias === 'BEARISH') {
    bearScore += 26;
    reasons.push('✓ ICT 市场结构偏向看跌（近期存在看跌 BOS/CHoCH）');
  } else {
    reasons.push('• ICT 结构当前偏震荡，等待清晰 BOS/CHoCH 破位确认');
  }

  if (ict.dealingRange) {
    const zone = ict.dealingRange.zone;
    if (zone === 'DISCOUNT') {
      bullScore += 18;
      reasons.push(
        `✓ 价格位于 ICT 折价区 (${ict.dealingRange.currentPricePct.toFixed(0)}%)${ict.dealingRange.inOteZone ? ' 且落入 OTE 区间' : ''}`
      );
    } else if (zone === 'PREMIUM') {
      bearScore += 18;
      reasons.push(
        `✓ 价格位于 ICT 溢价区 (${ict.dealingRange.currentPricePct.toFixed(0)}%)${ict.dealingRange.inOteZone ? ' 且落入 OTE 区间' : ''}`
      );
    } else {
      reasons.push(`• 价格接近 50% 均衡位 (${ict.dealingRange.currentPricePct.toFixed(0)}%)，盈亏比一般`);
    }
  }

  const recentSweeps = ict.liquiditySweeps.filter((s) => n - s.index <= 8);
  const sslSweep = recentSweeps.find((s) => s.kind === 'SSL_SWEEP');
  const bslSweep = recentSweeps.find((s) => s.kind === 'BSL_SWEEP');
  if (sslSweep) {
    bullScore += 18;
    reasons.push('✓ 近 8 根 K 线出现扫下方 SSL 流动性后收回（买方介入痕迹）');
  }
  if (bslSweep) {
    bearScore += 18;
    reasons.push('✓ 近 8 根 K 线出现扫上方 BSL 流动性后回落（卖方派发痕迹）');
  }

  if (ict.activeBullishFvgs.length > 0) {
    bullScore += 8;
    reasons.push(`• 下方存在 ${ict.activeBullishFvgs.length} 个未回补多头 FVG 需求缺口`);
  }
  if (ict.activeBearishFvgs.length > 0) {
    bearScore += 8;
    reasons.push(`• 上方存在 ${ict.activeBearishFvgs.length} 个未回补空头 FVG 供给缺口`);
  }

  if (rsiNow !== null) {
    if (rsiNow < 35) {
      bullScore += 8;
      reasons.push(`• RSI(14)=${rsiNow.toFixed(1)} 偏低位，关注止跌反抽`);
    } else if (rsiNow > 68) {
      bearScore += 8;
      reasons.push(`• RSI(14)=${rsiNow.toFixed(1)} 偏高位，警惕追高回落`);
    }
  }

  if (macdHist !== null) {
    if (macdHist > 0) bullScore += 6;
    else if (macdHist < 0) bearScore += 6;
  }

  const diff = bullScore - bearScore;
  const inBullishMaTrend =
    fastNow !== null && slowNow !== null && fastNow > slowNow && price > slowNow && ict.bias !== 'BEARISH';
  const inBearishMaTrend =
    fastNow !== null && slowNow !== null && fastNow < slowNow && price < slowNow && ict.bias !== 'BULLISH';

  let direction: StrategyStudyAlert['direction'] =
    diff >= 18 ? 'LONG_BIAS' : diff <= -18 ? 'SHORT_BIAS' : 'WAIT';

  if (direction === 'SHORT_BIAS' && inBullishMaTrend) {
    direction = 'WAIT';
    reasons.unshift('⚠ 均线仍处于多头排列且价格站稳慢线上方，高位溢价仅提示防追高/分批止盈，禁止逆势摸顶做空');
  } else if (direction === 'LONG_BIAS' && inBearishMaTrend) {
    direction = 'WAIT';
    reasons.unshift('⚠ 均线仍处于空头排列且价格位于慢线下方，超卖仅提示观察企稳，暂不建议左侧逆势抄底');
  }

  const confluenceScore = Math.max(
    30,
    Math.min(95, Math.round(direction === 'LONG_BIAS' ? bullScore : direction === 'SHORT_BIAS' ? bearScore : 45 + Math.abs(diff)))
  );

  const fallbackRiskDist = Math.max(price * (stopLossPct / 100), atrNow ? atrNow * 1.4 : price * 0.015);
  const fallbackRewardDist = Math.max(price * (takeProfitPct / 100), fallbackRiskDist * 2.1);

  const invalidationStop =
    direction === 'SHORT_BIAS' ? price + fallbackRiskDist : Math.max(price * 0.5, price - fallbackRiskDist);
  const targetLevel =
    direction === 'SHORT_BIAS' ? Math.max(price * 0.5, price - fallbackRewardDist) : price + fallbackRewardDist;
  const rr =
    Math.abs(price - invalidationStop) > 0
      ? Number((Math.abs(targetLevel - price) / Math.abs(price - invalidationStop)).toFixed(2))
      : 2.0;

  const title =
    direction === 'LONG_BIAS'
      ? `${symbol} 触发「偏多学习观察」提醒`
      : direction === 'SHORT_BIAS'
        ? `${symbol} 触发「偏空/风控警惕」提醒`
        : `${symbol} 当前结构分歧，建议观望学习`;

  const lessonTip =
    direction === 'LONG_BIAS'
      ? '学习要点：不要见提醒就市价追高，观察价格是否回踩快线或下方未回补多头 FVG/OB 并收出拒绝下影线，跌破结构失效位即放弃假设。'
      : direction === 'SHORT_BIAS'
        ? '学习要点：空头结构与溢价区叠加时优先检查持仓保护，重点观察反弹至空头 OB/FVG 后的滞涨信号，切忌逆势抄底。'
        : '学习要点：均线与 ICT 结构尚未形成同向共振，强行交易胜率偏低；可以用「画笔框选」把当前震荡区间圈出来让 AI 帮你拆解区间上下沿。';

  return {
    id: `ALT-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 899)}`,
    symbol,
    timeframe,
    timestamp: now,
    direction,
    title,
    confluenceScore,
    currentPrice: price,
    reasons: reasons.slice(0, 5),
    studySetup: {
      referenceEntry: price,
      invalidationStop,
      targetLevel,
      riskRewardRatio: rr,
    },
    lessonTip,
    strategyLabel: STRATEGY_MODE_LABELS[config.strategyMode ?? 'MA_ICT_CONFLUENCE'],
  };
}
