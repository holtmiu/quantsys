import { describeInstrument } from './instrument.ts';
import { classifyAssetSector } from './portfolioRisk.ts';
import type {
  OpportunityLifecycleState,
  OpportunityQualityProfile,
  RadarBucketCategory,
  RadarSignalItem,
  StrategyEntryPattern,
  Timeframe,
} from './types.ts';

export const RADAR_BUCKET_META: Record<
  RadarBucketCategory,
  { priority: number; label: string; shortLabel: string; description: string }
> = {
  HOLDING_RISK: {
    priority: 1,
    label: '持仓风险',
    shortLabel: '持仓风险',
    description: '现有持仓回撤/保护单缺失/止盈保护预警，最高优先级处理',
  },
  TRIGGERED: {
    priority: 2,
    label: '已触发',
    shortLabel: '已触发',
    description: '价格已进入击球区或满足确认触发条件，可核对参数执行',
  },
  NEAR_TRIGGER: {
    priority: 3,
    label: '接近触发',
    shortLabel: '接近触发',
    description: '距离目标入场价 ≤ 2.0% 或 ≤ 1.2 ATR，可提前设置条件单/提醒',
  },
  TREND_ANOMALY: {
    priority: 4,
    label: '趋势异动',
    shortLabel: '趋势异动',
    description: '量价偏离或结构异动，仅作观察提醒，禁止无条件预填开仓',
  },
  WAITING_PULLBACK: {
    priority: 5,
    label: '等待回调',
    shortLabel: '等待回调',
    description: '趋势结构已形成但偏离买/卖点较远，耐心等待回踩或反抽',
  },
  INVALIDATED: {
    priority: 6,
    label: '已失效',
    shortLabel: '已失效',
    description: '已破位止损线、样本不足/负期望(PF<1 或 PF=0)、或行情陈旧过期',
  },
};

export const RADAR_BUCKET_ORDER: RadarBucketCategory[] = [
  'HOLDING_RISK',
  'TRIGGERED',
  'NEAR_TRIGGER',
  'TREND_ANOMALY',
  'WAITING_PULLBACK',
  'INVALIDATED',
];

const TIMEFRAME_EXPIRY_SEC: Record<Timeframe, number> = {
  '1m': 15 * 60,
  '5m': 45 * 60,
  '15m': 2 * 3600,
  '1h': 6 * 3600,
  '4h': 24 * 3600,
  '1d': 72 * 3600,
  '1w': 7 * 24 * 3600,
  '1M': 30 * 24 * 3600,
};

export interface SignalStateTransition {
  symbol: string;
  signalId: string;
  previousState: OpportunityLifecycleState | 'NONE';
  nextState: OpportunityLifecycleState;
  changedAt: number;
  note: string;
}

function classifyEntryPattern(sig: RadarSignalItem): StrategyEntryPattern {
  if (sig.kind === 'ANOMALY_MOVE') return 'ANOMALY_WATCH';
  const dir = sig.signalDirection ?? (sig.tradeSetup?.direction === 'SELL' ? 'SHORT' : 'LONG');
  const entryMode = sig.tradeSetup?.entryMode;
  const text = `${sig.headline} ${sig.summary} ${(sig.reasons ?? []).join(' ')}`.toLowerCase();

  if (text.includes('rsi') || text.includes('回归') || text.includes('z-score') || text.includes('超卖') || text.includes('超买')) {
    return 'RANGE_MEAN_REVERSION';
  }
  if (dir === 'SHORT') {
    if (entryMode === 'PULLBACK_LIMIT' || text.includes('反抽') || text.includes('阻力')) {
      return text.includes('跌破') || text.includes('回测') ? 'BREAKDOWN_RETEST' : 'RALLY_SHORT';
    }
    return 'BREAKDOWN_RETEST';
  }
  if (entryMode === 'MOMENTUM_BREAKOUT' || text.includes('放量突破') || text.includes('orb')) {
    return sig.volumeSpikeRatio >= 1.5 ? 'VOLUME_BREAKOUT' : 'BREAKOUT_RETEST';
  }
  if (text.includes('回踩确认') || text.includes('retest')) {
    return 'BREAKOUT_RETEST';
  }
  return 'TREND_PULLBACK';
}

export function evaluateOpportunityQuality(params: {
  signal: RadarSignalItem;
  benchmarkChange24hPct?: { qqq?: number | null; spy?: number | null };
  allSignalsForSymbol?: RadarSignalItem[];
  nowSec?: number;
}): OpportunityQualityProfile {
  const { signal: sig, benchmarkChange24hPct, allSignalsForSymbol = [] } = params;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const inst = describeInstrument(sig.symbol, {
    lastPrice: sig.currentPrice,
    quoteUpdatedAtSec: sig.timestamp,
    nowSec,
  });

  // 1. Sample sufficiency & PF honesty check (NEVER show PF=0 or tiny sample as high-conviction actionable!)
  const bench = sig.strategyBenchmark;
  const totalTrades = bench?.totalTrades ?? 0;
  const pf = bench?.profitFactor ?? 0;
  const sampleSufficient = Boolean(bench && totalTrades >= 5 && pf > 0);
  const isZeroOrNegativePf = Boolean(bench && (pf <= 0 || (totalTrades >= 3 && pf < 1.0)));

  let pfReliabilityLabel = '无历史回测样本（仅参考结构）';
  if (bench) {
    if (totalTrades < 5) {
      pfReliabilityLabel = `样本不足 (${totalTrades} 笔 < 5 笔)，PF ${pf.toFixed(2)} 仅供参考`;
    } else if (pf <= 0) {
      pfReliabilityLabel = `回测 PF=0.00（${totalTrades} 笔无有效盈利），禁止作为高胜率信号`;
    } else if (pf < 1.0) {
      pfReliabilityLabel = `负期望策略 (PF ${pf.toFixed(2)} < 1.0 · ${totalTrades} 笔)，已降权拦截`;
    } else if (pf >= 1.8) {
      pfReliabilityLabel = `历史正期望验证 (PF ${pf.toFixed(2)} · 胜率 ${bench.winRatePct.toFixed(0)}% · ${totalTrades} 笔)`;
    } else {
      pfReliabilityLabel = `中性正期望 (PF ${pf.toFixed(2)} · ${totalTrades} 笔)`;
    }
  }

  // 2. Price distance & ATR distance to planned entry
  const targetEntry = sig.tradeSetup?.entryPrice;
  const entryDistancePct =
    targetEntry && sig.currentPrice > 0
      ? Number(((Math.abs(sig.currentPrice - targetEntry) / sig.currentPrice) * 100).toFixed(2))
      : sig.strikeDistancePct ?? null;
  const atrVal = sig.telemetry?.trendAndExtremes?.atr14 ?? null;
  const atrDistance =
    targetEntry && atrVal && atrVal > 0
      ? Number((Math.abs(sig.currentPrice - targetEntry) / atrVal).toFixed(2))
      : null;

  // 3. Relative strength vs QQQ / SPY
  const qqqChg = benchmarkChange24hPct?.qqq;
  const spyChg = benchmarkChange24hPct?.spy;
  const relativeStrengthVsQqq =
    typeof qqqChg === 'number' && Number.isFinite(qqqChg)
      ? Number((sig.change24hPct - qqqChg).toFixed(2))
      : null;
  const relativeStrengthVsSpy =
    typeof spyChg === 'number' && Number.isFinite(spyChg)
      ? Number((sig.change24hPct - spyChg).toFixed(2))
      : null;

  // 4. Same-symbol multi-strategy resonance & long/short conflict detection
  const dir = sig.signalDirection ?? (sig.tradeSetup?.direction === 'SELL' ? 'SHORT' : sig.tradeSetup?.direction === 'BUY' ? 'LONG' : 'NEUTRAL');
  const peerSignals = allSignalsForSymbol.filter((s) => s.id !== sig.id);
  const oppositePeer = peerSignals.find((s) => {
    const pDir = s.signalDirection ?? (s.tradeSetup?.direction === 'SELL' ? 'SHORT' : s.tradeSetup?.direction === 'BUY' ? 'LONG' : 'NEUTRAL');
    return dir !== 'NEUTRAL' && pDir !== 'NEUTRAL' && pDir !== dir;
  });
  const sameDirPeers = peerSignals.filter((s) => {
    const pDir = s.signalDirection ?? (s.tradeSetup?.direction === 'SELL' ? 'SHORT' : s.tradeSetup?.direction === 'BUY' ? 'LONG' : 'NEUTRAL');
    return dir !== 'NEUTRAL' && pDir === dir;
  });
  const conflictExplanation = oppositePeer
    ? `多空冲突提示：同标的 ${sig.symbol} 同时存在 ${dir === 'LONG' ? '多头' : '空头'} 信号与反向 ${oppositePeer.headline}（${oppositePeer.timeframe}），建议缩小仓位或等待单边确认。`
    : undefined;

  // 5. Structural invalidation / expiration / stale-data checks
  const sl = sig.tradeSetup?.stopLossPrice;
  const breachedInvalidation = Boolean(
    sl &&
      sl > 0 &&
      sig.currentPrice > 0 &&
      ((dir === 'LONG' && sig.currentPrice <= sl) || (dir === 'SHORT' && sig.currentPrice >= sl))
  );
  const expiryLimit = TIMEFRAME_EXPIRY_SEC[sig.timeframe] ?? 6 * 3600;
  const isExpired = sig.timestamp > 0 && nowSec - sig.timestamp > expiryLimit && !sig.marketClosed;
  const isStaleBlocked = inst.isDataStale && sig.tradeSetup?.entryMode === 'MOMENTUM_BREAKOUT';

  // 6. Lifecycle State & 6-Bucket Classification
  let lifecycleState: OpportunityLifecycleState = 'WATCH';
  let bucket: RadarBucketCategory = 'WAITING_PULLBACK';
  let invalidationReason: string | undefined;

  if (sig.kind === 'REDUCE_RISK' || sig.kind === 'PROFIT_PROTECT') {
    lifecycleState = 'TRIGGERED';
    bucket = 'HOLDING_RISK';
  } else if (breachedInvalidation) {
    lifecycleState = 'INVALIDATED';
    bucket = 'INVALIDATED';
    invalidationReason = `现价 ${sig.currentPrice} 已突破结构失效位 (${sl})，原计划自动失效`;
  } else if (isStaleBlocked) {
    lifecycleState = 'INVALIDATED';
    bucket = 'INVALIDATED';
    invalidationReason = inst.staleReason ?? '行情延迟，已拦截确认突破信号';
  } else if (isExpired) {
    lifecycleState = 'EXPIRED';
    bucket = 'INVALIDATED';
    invalidationReason = `信号生成已超过 ${Math.round(expiryLimit / 60)} 分钟未触发，已过期`;
  } else if (sig.kind === 'ANOMALY_MOVE') {
    lifecycleState = 'WATCH';
    bucket = 'TREND_ANOMALY';
  } else if (sig.negativeExpectancy || isZeroOrNegativePf) {
    lifecycleState = 'INVALIDATED';
    bucket = 'INVALIDATED';
    invalidationReason = pfReliabilityLabel;
  } else if (sig.actionability === 'NO_TRADE') {
    lifecycleState = 'WATCH';
    bucket = 'WAITING_PULLBACK';
  } else {
    const isNearTrigger =
      (entryDistancePct !== null && entryDistancePct <= 2.0) ||
      (atrDistance !== null && atrDistance <= 1.2);
    const isWatchOrStopHunt =
      sig.actionability !== 'ACTIONABLE' || Boolean(sig.tradeSetup?.mtfConstraint?.stopHuntRisk);

    if (isWatchOrStopHunt) {
      lifecycleState = 'WATCH';
      bucket = isNearTrigger ? 'NEAR_TRIGGER' : 'WAITING_PULLBACK';
    } else {
      const setup = sig.tradeSetup;
      const isBreakoutTriggered =
        setup?.entryMode === 'MOMENTUM_BREAKOUT' && !sig.marketClosed;
      const isDirectTriggered =
        setup?.entryMode === 'DIRECT' &&
        !sig.marketClosed &&
        Boolean(targetEntry && targetEntry > 0 && sig.currentPrice > 0);
      const isPullbackPriceTouched = Boolean(
        setup &&
          !sig.marketClosed &&
          (setup.entryMode === 'PULLBACK_LIMIT' || sig.kind === 'ADD_ZONE_READY') &&
          targetEntry &&
          targetEntry > 0 &&
          sig.currentPrice > 0 &&
          ((setup.direction === 'BUY' && sig.currentPrice <= targetEntry) ||
            (setup.direction === 'SELL' && sig.currentPrice >= targetEntry))
      );

      if ((isBreakoutTriggered || isDirectTriggered || isPullbackPriceTouched) && !oppositePeer) {
        lifecycleState = 'TRIGGERED';
        bucket = 'TRIGGERED';
      } else if (isNearTrigger) {
        lifecycleState = 'PENDING';
        bucket = 'NEAR_TRIGGER';
      } else if (setup) {
        lifecycleState = 'SETUP';
        bucket = 'WAITING_PULLBACK';
      } else {
        lifecycleState = 'WATCH';
        bucket = 'WAITING_PULLBACK';
      }
    }
  }

  return {
    lifecycleState,
    bucket,
    entryPattern: classifyEntryPattern(sig),
    sampleSufficient,
    pfReliabilityLabel,
    entryDistancePct,
    atrDistance,
    relativeStrengthVsQqq,
    relativeStrengthVsSpy,
    correlationGroup: classifyAssetSector(sig.symbol),
    resonanceCount: 1 + sameDirPeers.length,
    conflictExplanation,
    invalidationReason,
  };
}

/**
 * Computes state transitions between a previous radar scan and the current scan
 * so traders & background monitors can see exactly what moved from SETUP -> NEAR_TRIGGER -> TRIGGERED / INVALIDATED.
 */
export function computeSignalStateTransitions(params: {
  previousSignals: RadarSignalItem[];
  currentSignals: RadarSignalItem[];
  nowSec?: number;
}): SignalStateTransition[] {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const prevByKey = new Map<string, RadarSignalItem>();
  for (const s of params.previousSignals) {
    prevByKey.set(`${s.symbol}:${s.kind}:${s.timeframe}`, s);
  }
  const transitions: SignalStateTransition[] = [];
  for (const cur of params.currentSignals) {
    const key = `${cur.symbol}:${cur.kind}:${cur.timeframe}`;
    const prev = prevByKey.get(key);
    const prevState: OpportunityLifecycleState | 'NONE' =
      prev?.opportunityProfile?.lifecycleState ?? 'NONE';
    const nextState: OpportunityLifecycleState =
      cur.opportunityProfile?.lifecycleState ?? 'WATCH';
    if (prevState !== nextState) {
      transitions.push({
        symbol: cur.symbol,
        signalId: cur.id,
        previousState: prevState,
        nextState,
        changedAt: nowSec,
        note:
          prevState === 'NONE'
            ? `${cur.symbol} 新发现 [${nextState}]：${cur.headline}`
            : `${cur.symbol} 状态切换 ${prevState} → ${nextState}：${cur.headline}`,
      });
    }
  }
  return transitions;
}
