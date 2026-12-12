import type {
  AnchoredSentimentEvent,
  CrowdingRegime,
  DerivativesSentimentSnapshot,
  OverlayModulationVerdict,
  Timeframe,
} from './types.ts';

export function formatFundingRatePct(fundingRate: number | null | undefined): string {
  if (fundingRate === null || fundingRate === undefined || !Number.isFinite(fundingRate)) {
    return '—';
  }
  const pct = fundingRate * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(4)}%`;
}

export interface OverlayEvaluationInput {
  timeframe: Timeframe;
  currentPrice: number;
  atr: number | null;
  dealingPct?: number | null; // 0..100 (ICT premium/discount percentile)
  volumeSpikeRatio?: number | null;
  derivatives?: DerivativesSentimentSnapshot | null;
  saCompositeScore?: number | null; // -100..+100
  latestAnchoredEvent?: AnchoredSentimentEvent | null;
  /** Index of the latest candle in the active chart series for event freshness checks */
  latestBarIndex?: number | null;
  macroBlackoutActive?: boolean;
  macroEventLabel?: string | null;
}

/**
 * Decoupled Macro + Breaking News + Derivatives Crowding Overlay (Modulation Layer).
 * Never hard-coupled into historical K-line backtest logic; acts as a real-time
 * veto gate, position-size multiplier, and score modulator for live execution & radar.
 */
export function evaluateDerivativesAndNewsOverlay(
  input: OverlayEvaluationInput
): OverlayModulationVerdict {
  const {
    timeframe,
    currentPrice,
    atr,
    dealingPct = null,
    volumeSpikeRatio = null,
    derivatives = null,
    saCompositeScore = null,
    latestAnchoredEvent = null,
    latestBarIndex = null,
    macroBlackoutActive = false,
    macroEventLabel = null,
  } = input;

  const isIntraday =
    timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '1h';
  const signals: string[] = [];

  let vetoShort = false;
  let vetoChaseLong = false;
  let pauseShortTermLimits = false;
  let longScoreDelta = 0;
  let shortScoreDelta = 0;
  let sizeMultiplier = 1.0;

  // 1. Macro Calendar Blackout Gate (pre-scheduled CPI / FOMC / NFP)
  if (macroBlackoutActive) {
    if (isIntraday) {
      pauseShortTermLimits = true;
      vetoChaseLong = true;
      vetoShort = true;
      sizeMultiplier = 0;
      signals.push(
        `宏观静默窗口激活${macroEventLabel ? `（${macroEventLabel}）` : ''}：暂停 ${timeframe} 短线限价挂单，规避数据瞬间双向插针`
      );
    } else {
      sizeMultiplier = Math.min(sizeMultiplier, 0.5);
      signals.push(
        `宏观事件窗口${macroEventLabel ? `（${macroEventLabel}）` : ''}：长周期单次仓位系数压降至 0.5x`
      );
    }
  }

  // 2. Breaking News Priced-in Filter & SA Event Price Reclaim (News Fade)
  let pricedInStatus: OverlayModulationVerdict['pricedInStatus'] = 'NONE';
  let pricedInNote: string | null = null;
  let eventDeviationAtr: number | null = null;

  if (
    latestAnchoredEvent &&
    latestAnchoredEvent.eventBarPrice !== null &&
    latestAnchoredEvent.eventBarPrice > 0 &&
    currentPrice > 0
  ) {
    const safeAtr = atr && Number.isFinite(atr) && atr > 0 ? atr : currentPrice * 0.008;
    const rawDelta = currentPrice - latestAnchoredEvent.eventBarPrice;
    const devAtr = Number((rawDelta / safeAtr).toFixed(2));
    eventDeviationAtr = devAtr;

    const eventPolarity =
      latestAnchoredEvent.aiAnalysis?.polarity ?? latestAnchoredEvent.baselinePolarity;
    const post1 = latestAnchoredEvent.post1BarReturnPct ?? 0;

    const barsSinceEvent =
      latestBarIndex !== null &&
      latestBarIndex !== undefined &&
      latestAnchoredEvent.anchoredCandleIndex !== null &&
      latestAnchoredEvent.anchoredCandleIndex !== undefined
        ? latestBarIndex - latestAnchoredEvent.anchoredCandleIndex
        : null;
    const isRecentNewsFadeWindow = barsSinceEvent === null || (barsSinceEvent >= 0 && barsSinceEvent <= 8);

    if (Math.abs(devAtr) >= 2.0) {
      pricedInStatus = 'PRICED_IN_LOCK';
      if (devAtr >= 2.0) {
        vetoChaseLong = true;
        longScoreDelta -= 12;
        pricedInNote = `已计价拦截：现价已高于 SA 事件价 +${devAtr.toFixed(1)}×ATR，禁止顺利好追高`;
      } else {
        vetoShort = true;
        shortScoreDelta -= 12;
        pricedInNote = `已计价拦截：现价已低于 SA 事件价 ${devAtr.toFixed(1)}×ATR，禁止顺利空地板追空`;
      }
      signals.push(pricedInNote);
    } else if (
      isRecentNewsFadeWindow &&
      eventPolarity === 'BEARISH' &&
      post1 < -0.25 &&
      currentPrice > latestAnchoredEvent.eventBarPrice
    ) {
      pricedInStatus = 'NEWS_FADE_RECLAIM';
      vetoShort = true;
      longScoreDelta += 10;
      pricedInNote = `利空出尽收复：利空砸盘后价格已重新站回 SA 事件价 (${latestAnchoredEvent.eventBarPrice.toFixed(2)}) 上方，禁空并强化回踩多单 (+10分)`;
      signals.push(pricedInNote);
    } else {
      pricedInStatus = 'EVENT_ACTIVE';
      pricedInNote = `SA 事件价锚定 ${latestAnchoredEvent.eventBarPrice.toFixed(2)}（偏离 ${devAtr >= 0 ? '+' : ''}${devAtr.toFixed(2)}×ATR，未超 2.0×ATR 追尾阈值）`;
    }
  }

  // 3. Binance Derivatives Crowding / Squeeze / Overheat Detection
  const funding = derivatives?.fundingRate ?? null;
  const oiDelta = derivatives?.oiChangePct24h ?? null;
  const globalLs = derivatives?.globalLongShortRatio ?? null;
  const topLs = derivatives?.topTraderLongShortRatio ?? null;
  const saScore = saCompositeScore ?? 0;

  const isNegativeFunding = funding !== null && funding <= -0.00005; // <= -0.005%
  const isDeepNegativeFunding = funding !== null && funding <= -0.0001; // <= -0.01%
  const isOverheatedFunding = funding !== null && funding >= 0.0003; // >= +0.03%
  const isCrowdedShorts =
    isDeepNegativeFunding ||
    (isNegativeFunding && ((globalLs !== null && globalLs < 0.92) || saScore <= -18)) ||
    (saScore <= -30 &&
      ((dealingPct !== null && dealingPct <= 35) || (volumeSpikeRatio !== null && volumeSpikeRatio >= 2.2)));

  const isCrowdedLongs =
    (isOverheatedFunding &&
      ((oiDelta !== null && oiDelta >= 2.5) ||
        (globalLs !== null && globalLs >= 1.7) ||
        (dealingPct !== null && dealingPct >= 78) ||
        saScore >= 18)) ||
    (funding !== null &&
      funding >= 0.0005 &&
      dealingPct !== null &&
      dealingPct >= 80);

  let regime: CrowdingRegime = 'BALANCED';

  if (macroBlackoutActive) {
    regime = 'MACRO_BLACKOUT';
  } else if (isCrowdedShorts) {
    regime = 'SHORT_SQUEEZE_RISK';
    vetoShort = true;
    longScoreDelta += 15;
    shortScoreDelta -= 20;
    sizeMultiplier = Math.min(1.2, sizeMultiplier * 1.15);
    const fundingTxt = funding !== null ? `费率 ${formatFundingRatePct(funding)}` : '舆情极度恐慌';
    const lsTxt = globalLs !== null ? ` · 多空人数比 ${globalLs.toFixed(2)}` : '';
    signals.push(
      `轧空预警 / 禁空令：${fundingTxt}${lsTxt}，空头极度拥挤，屏蔽追空并给反转做多信号 +15 分`
    );
  } else if (isCrowdedLongs) {
    regime = 'LONG_OVERHEAT_RISK';
    vetoChaseLong = true;
    longScoreDelta -= 15;
    sizeMultiplier = Math.min(sizeMultiplier, 0.65);
    const fundingTxt = funding !== null ? `费率 ${formatFundingRatePct(funding)}` : '资金过热';
    const oiTxt = oiDelta !== null ? ` · 24h OI ${oiDelta >= 0 ? '+' : ''}${oiDelta.toFixed(1)}%` : '';
    signals.push(
      `多头过热 / 禁追多：${fundingTxt}${oiTxt}，杠杆多头拥挤，封锁现价追多并压降仓位至 0.65x`
    );
  } else if (derivatives?.supported && funding !== null) {
    const oiTxt =
      oiDelta !== null ? ` · 24h OI ${oiDelta >= 0 ? '+' : ''}${oiDelta.toFixed(1)}%` : '';
    const lsTxt = topLs !== null ? ` · 大户多空比 ${topLs.toFixed(2)}` : '';
    signals.push(
      `合约拥挤度正常（费率 ${formatFundingRatePct(funding)}${oiTxt}${lsTxt}），按技术结构正常执行`
    );
  }

  const label =
    regime === 'MACRO_BLACKOUT'
      ? isIntraday
        ? '宏观静默闸门 · 暂停短线挂单'
        : '宏观事件窗口 · 仓位压降 0.5x'
      : regime === 'SHORT_SQUEEZE_RISK'
        ? '轧空预警 · 禁空 / 多单+15分'
        : regime === 'LONG_OVERHEAT_RISK'
          ? '多头过热 · 禁追多 / 降仓0.65x'
          : '衍生品与舆情均衡 · 正常执行';

  const summary =
    signals.length > 0
      ? signals[0]
      : '未触发宏观静默或极端拥挤阈值，技术引擎按默认权重运行。';

  return {
    regime,
    label,
    summary,
    vetoShort,
    vetoChaseLong,
    pauseShortTermLimits,
    longScoreDelta,
    shortScoreDelta,
    sizeMultiplier: Number(sizeMultiplier.toFixed(2)),
    pricedInStatus,
    pricedInNote,
    eventDeviationAtr,
    signals,
  };
}
