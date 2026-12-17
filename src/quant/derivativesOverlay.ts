import type {
  AnchoredSentimentEvent,
  Candle,
  CrowdingRegime,
  DerivativesSentimentSnapshot,
  MarketSessionRegime,
  OverlayFeatureTag,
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

export interface MarketSessionCmeContext {
  sessionRegime: MarketSessionRegime;
  sessionLabel: string;
  sessionWeightMultiplier: number;
  cmeReferencePrice: number | null;
  cmeGapPct: number | null;
  cmeGapNote: string | null;
  fridayDumpDetected: boolean;
  fridayDropPct: number | null;
}

/**
 * Pure UTC-calendar Session & CME Friday Close Anchor evaluator (zero external API cost, 100% backtestable):
 * - US Stock / ETF Active Session: Mon–Fri 13:30–21:00 UTC -> trend weight ×1.15
 * - Weekend Vacuum Session: Sat 00:00 – Sun 20:00 UTC -> detects Friday dump slow-squeeze risk (-15 short penalty)
 * - CME Weekend Reference Anchor: Friday 21:00 UTC closing price & gap magnet warning
 */
export function evaluateMarketSessionAndCmeAnchor(params: {
  candles?: Candle[] | null;
  higherTimeframeCandles?: Candle[] | null;
  nowSec?: number | null;
  currentPrice: number;
  isCrypto?: boolean;
}): MarketSessionCmeContext {
  const { candles = null, higherTimeframeCandles = null, currentPrice, isCrypto = true } = params;
  const lastCandleTime =
    candles && candles.length > 0 ? candles[candles.length - 1].time : null;
  const refSec =
    params.nowSec !== null && params.nowSec !== undefined && Number.isFinite(params.nowSec)
      ? params.nowSec
      : lastCandleTime !== null && Number.isFinite(lastCandleTime)
        ? lastCandleTime
        : Math.floor(Date.now() / 1000);

  const dt = new Date(refSec * 1000);
  const utcDay = dt.getUTCDay(); // 0=Sun, 1=Mon, ..., 5=Fri, 6=Sat
  const utcMinutes = dt.getUTCHours() * 60 + dt.getUTCMinutes();

  const isUsEtfActive =
    utcDay >= 1 && utcDay <= 5 && utcMinutes >= 13 * 60 + 30 && utcMinutes < 21 * 60;
  const isWeekendVacuum =
    utcDay === 6 || (utcDay === 0 && utcMinutes < 20 * 60);

  const sessionRegime: MarketSessionRegime = isUsEtfActive
    ? 'US_ETF_ACTIVE'
    : isWeekendVacuum
      ? 'WEEKEND_VACUUM'
      : 'ASIA_EU_STANDARD';

  const sessionLabel =
    sessionRegime === 'US_ETF_ACTIVE'
      ? '美股/ETF 活跃时段 (13:30–21:00 UTC)'
      : sessionRegime === 'WEEKEND_VACUUM'
        ? '周末低流动性真空期 (ETF休市)'
        : '亚欧常规流动性时段';

  const sessionWeightMultiplier =
    sessionRegime === 'US_ETF_ACTIVE'
      ? 1.15
      : sessionRegime === 'WEEKEND_VACUUM'
        ? 0.9
        : 1.0;

  // Locate most recent Friday 21:00 UTC anchor timestamp <= refSec.
  // If the primary chart spans < 36h (e.g. 5m/15m intraday window), upgrade to higherTimeframeCandles
  // so Friday's 24h drop and CME Friday 21:00 UTC close are measured accurately instead of truncated.
  const primarySpanSec =
    candles && candles.length >= 2
      ? candles[candles.length - 1].time - candles[0].time
      : 0;
  const htfSpanSec =
    higherTimeframeCandles && higherTimeframeCandles.length >= 2
      ? higherTimeframeCandles[higherTimeframeCandles.length - 1].time -
        higherTimeframeCandles[0].time
      : 0;
  const cmeCandles =
    primarySpanSec < 36 * 3600 && htfSpanSec > primarySpanSec
      ? higherTimeframeCandles
      : candles;

  let cmeReferencePrice: number | null = null;
  let cmeGapPct: number | null = null;
  let cmeGapNote: string | null = null;
  let fridayDumpDetected = false;
  let fridayDropPct: number | null = null;

  if (isCrypto && cmeCandles && cmeCandles.length >= 2 && currentPrice > 0) {
    // Compute start of current UTC day
    const dayStartSec = Math.floor(refSec / 86400) * 86400;
    const daysSinceFriday = (utcDay - 5 + 7) % 7;
    let friday21Sec = dayStartSec - daysSinceFriday * 86400 + 21 * 3600;
    if (friday21Sec > refSec) {
      friday21Sec -= 7 * 86400;
    }

    // Find the last candle at or before Friday 21:00 UTC (within 24h prior to Fri 21:00 UTC)
    let cmeCandleIdx = -1;
    for (let i = cmeCandles.length - 1; i >= 0; i--) {
      const t = cmeCandles[i].time;
      if (t <= friday21Sec + 300 && t >= friday21Sec - 24 * 3600) {
        cmeCandleIdx = i;
        break;
      }
    }

    if (cmeCandleIdx >= 0) {
      const cmeClose = cmeCandles[cmeCandleIdx].close;
      if (Number.isFinite(cmeClose) && cmeClose > 0) {
        cmeReferencePrice = cmeClose;
        cmeGapPct = Number((((currentPrice - cmeClose) / cmeClose) * 100).toFixed(2));

        // Check Friday pre-weekend drop (require baseline candle at or before Fri 09:00 UTC
        // so truncated late-Friday 5m/15m windows never produce false-negative -0.2% readings)
        const friWindowStart = friday21Sec - 24 * 3600;
        const friWindowMaxStart = friday21Sec - 12 * 3600;
        let friStartClose: number | null = null;
        for (let i = 0; i <= cmeCandleIdx; i++) {
          const t = cmeCandles[i].time;
          if (t >= friWindowStart && t <= friWindowMaxStart) {
            friStartClose = cmeCandles[i].open;
            break;
          }
        }
        if (friStartClose && friStartClose > 0) {
          fridayDropPct = Number((((cmeClose - friStartClose) / friStartClose) * 100).toFixed(2));
          if (sessionRegime === 'WEEKEND_VACUUM' && fridayDropPct <= -3.5) {
            fridayDumpDetected = true;
          }
        }

        const nearMondayOpen =
          (utcDay === 0 && utcMinutes >= 16 * 60) ||
          (utcDay === 1 && utcMinutes < 6 * 60);
        const absGap = Math.abs(cmeGapPct);
        const priceStr = cmeReferencePrice >= 100 ? cmeReferencePrice.toFixed(2) : cmeReferencePrice.toFixed(4);
        if ((sessionRegime === 'WEEKEND_VACUUM' || nearMondayOpen) && absGap >= 1.5) {
          cmeGapNote = `CME 周末基准价 ${priceStr}（偏离 ${cmeGapPct >= 0 ? '+' : ''}${cmeGapPct.toFixed(2)}%），警惕周日深夜至周一早盘回补缺口反向画门`;
        } else {
          cmeGapNote = `CME 周五收盘基准价 ${priceStr}（偏离 ${cmeGapPct >= 0 ? '+' : ''}${cmeGapPct.toFixed(2)}%）`;
        }
      }
    }
  }

  return {
    sessionRegime,
    sessionLabel,
    sessionWeightMultiplier,
    cmeReferencePrice,
    cmeGapPct,
    cmeGapNote,
    fridayDumpDetected,
    fridayDropPct,
  };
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
  /** Optional candles for UTC session, CME Friday close anchor, and 4h slow-grind return calculation */
  candles?: Candle[] | null;
  /** Optional wider higher-timeframe candles used when primary candles span < 36h for Friday dump / CME close */
  higherTimeframeCandles?: Candle[] | null;
  /** Optional explicit UTC unix timestamp in seconds (primarily for deterministic testing / replay) */
  nowSec?: number | null;
  /** Optional explicit 4h price return percentage (overrides candle-derived 4h return) */
  recent4hReturnPct?: number | null;
  /** Whether the target symbol is a 24/7 crypto instrument (defaults to true) */
  isCrypto?: boolean;
  /** When true, acts strictly as an unbiased sensor (populates featureTags without setting hard directional vetoes) */
  sensorOnly?: boolean;
}

function deriveRecent4hReturnPct(
  candles: Candle[] | null | undefined,
  currentPrice: number
): number | null {
  if (!candles || candles.length < 3 || currentPrice <= 0) return null;
  const lastTime = candles[candles.length - 1].time;
  const targetTime = lastTime - 4 * 3600;
  let refCandle: Candle | null = null;
  for (let i = candles.length - 2; i >= 0; i--) {
    if (candles[i].time <= targetTime) {
      refCandle = candles[i];
      break;
    }
  }
  // If chart window is shorter than 4h (e.g., 1m chart with 120 bars), require at least 90 minutes span
  if (!refCandle) {
    const spanSec = lastTime - candles[0].time;
    if (spanSec >= 90 * 60) {
      refCandle = candles[0];
    }
  }
  if (!refCandle || refCandle.close <= 0) return null;
  return Number((((currentPrice - refCandle.close) / refCandle.close) * 100).toFixed(2));
}

/**
 * Decoupled Macro + Breaking News + Derivatives Crowding + Session/CME + Orderbook Overlay (Modulation Layer).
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
    candles = null,
    higherTimeframeCandles = null,
    nowSec = null,
    recent4hReturnPct: explicit4hReturn = null,
    isCrypto = derivatives ? derivatives.supported : true,
    sensorOnly = false,
  } = input;

  const isIntraday =
    timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '1h';
  const signals: string[] = [];
  const featureTags: OverlayFeatureTag[] = [];

  let vetoShort = false;
  let vetoChaseLong = false;
  let pauseShortTermLimits = false;
  let longScoreDelta = 0;
  let shortScoreDelta = 0;
  let sizeMultiplier = 1.0;

  // 0. Session Regime (US ETF Active vs Weekend Vacuum) + CME Friday 21:00 UTC Close Anchor
  const sessionCtx = evaluateMarketSessionAndCmeAnchor({
    candles,
    higherTimeframeCandles,
    nowSec,
    currentPrice,
    isCrypto,
  });

  if (sessionCtx.fridayDumpDetected) {
    shortScoreDelta -= 15;
    signals.push(
      `周末低流动性预警：周五美盘大跌 (${sessionCtx.fridayDropPct?.toFixed(1)}%) 后进入 ETF 休市期，极易出现缩量慢逼空修复，逆势做空门槛收紧 (-15分)`
    );
  }
  if (sessionCtx.cmeGapNote && sessionCtx.cmeGapPct !== null && Math.abs(sessionCtx.cmeGapPct) >= 1.5) {
    signals.push(sessionCtx.cmeGapNote);
  }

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

    const isRecentPricedInWindow =
      barsSinceEvent === null || (barsSinceEvent >= 0 && barsSinceEvent <= 24);
    const eventPxStr =
      latestAnchoredEvent.eventBarPrice >= 100
        ? latestAnchoredEvent.eventBarPrice.toFixed(2)
        : latestAnchoredEvent.eventBarPrice.toFixed(4);

    if (isRecentPricedInWindow && Math.abs(devAtr) >= 2.0) {
      pricedInStatus = 'PRICED_IN_LOCK';
      if (devAtr >= 2.0) {
        vetoChaseLong = true;
        longScoreDelta -= 12;
        pricedInNote =
          eventPolarity === 'BEARISH'
            ? `已计价拦截（利空不跌反涨）：现价已高于 SA 事件价 (${eventPxStr}) +${devAtr.toFixed(1)}×ATR，反拉幅度已大，禁止高位追多`
            : `已计价拦截：现价已高于 SA 事件价 (${eventPxStr}) +${devAtr.toFixed(1)}×ATR，禁止顺势利好追高`;
      } else {
        vetoShort = true;
        shortScoreDelta -= 12;
        pricedInNote =
          eventPolarity === 'BULLISH'
            ? `已计价拦截（利好见光死）：现价已低于 SA 事件价 (${eventPxStr}) ${devAtr.toFixed(1)}×ATR，跌幅已深，禁止低位地板追空`
            : `已计价拦截：现价已低于 SA 事件价 (${eventPxStr}) ${devAtr.toFixed(1)}×ATR，禁止顺势利空地板追空`;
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
      pricedInNote = `利空出尽收复：利空砸盘后价格已重新站回 SA 事件价 (${eventPxStr}) 上方，禁空并强化回踩多单 (+10分)`;
      signals.push(pricedInNote);
    } else if (!isRecentPricedInWindow) {
      pricedInStatus = 'EVENT_ACTIVE';
      pricedInNote = `历史 SA 事件价 ${eventPxStr}（距今 ${barsSinceEvent} 根K线，当前偏离 ${devAtr >= 0 ? '+' : ''}${devAtr.toFixed(1)}×ATR，不拦截新趋势）`;
    } else {
      pricedInStatus = 'EVENT_ACTIVE';
      pricedInNote = `SA 事件价锚定 ${eventPxStr}（偏离 ${devAtr >= 0 ? '+' : ''}${devAtr.toFixed(2)}×ATR，未超 2.0×ATR 追尾阈值）`;
    }
  }

  // 3. Binance Derivatives Crowding / Squeeze / Short-Covering Grind / Overheat Detection
  const funding = derivatives?.fundingRate ?? null;
  const oiDelta = derivatives?.oiChangePct24h ?? null;
  const globalLs = derivatives?.globalLongShortRatio ?? null;
  const topLs = derivatives?.topTraderLongShortRatio ?? null;
  const bidDepth1PctUsd = derivatives?.bidDepth1PctUsd ?? null;
  const askDepth1PctUsd = derivatives?.askDepth1PctUsd ?? null;
  const orderbookImbalanceRatio = derivatives?.orderbookImbalanceRatio ?? null;
  const saScore = saCompositeScore ?? 0;

  const recent4hReturnPct =
    explicit4hReturn !== null && explicit4hReturn !== undefined && Number.isFinite(explicit4hReturn)
      ? explicit4hReturn
      : (deriveRecent4hReturnPct(candles, currentPrice) ??
          deriveRecent4hReturnPct(higherTimeframeCandles, currentPrice));

  const isNegativeFunding = funding !== null && funding <= -0.00005; // <= -0.005%
  const isDeepNegativeFunding = funding !== null && funding <= -0.0001; // <= -0.01%
  const isOverheatedFunding = funding !== null && funding >= 0.0003; // >= +0.03%
  const isCrowdedShorts =
    isDeepNegativeFunding ||
    (isNegativeFunding && ((globalLs !== null && globalLs < 0.92) || saScore <= -18)) ||
    (saScore <= -30 &&
      ((dealingPct !== null && dealingPct <= 35) || (volumeSpikeRatio !== null && volumeSpikeRatio >= 2.2)));

  // In-Progress Slow Short-Covering Grind:
  // Price steadily rising (> +1.5% in ~4h) while funding remains low/negative (<= +0.005%, longs NOT overheated)
  // and volume stays moderate (0.45x–1.2x or unprovided) -> classic slow grind short squeeze.
  const isShortCoveringGrind =
    !macroBlackoutActive &&
    !isCrowdedShorts &&
    recent4hReturnPct !== null &&
    recent4hReturnPct >= 1.5 &&
    funding !== null &&
    funding <= 0.00005 &&
    (volumeSpikeRatio === null || (volumeSpikeRatio >= 0.45 && volumeSpikeRatio <= 1.2));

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

  // 4. ±1% Orderbook Depth Imbalance Highlight
  let orderbookTag: string | null = null;
  if (orderbookImbalanceRatio !== null && Number.isFinite(orderbookImbalanceRatio)) {
    if (orderbookImbalanceRatio >= 1.35) {
      orderbookTag = `盘口上方卖压极薄 (Bid/Ask ${orderbookImbalanceRatio.toFixed(2)}x) · 少量买盘即可推高`;
      shortScoreDelta -= 6;
      signals.push(orderbookTag);
    } else if (orderbookImbalanceRatio <= 0.72) {
      orderbookTag = `盘口下方买盘偏薄 (Bid/Ask ${orderbookImbalanceRatio.toFixed(2)}x) · 谨防砸盘插针`;
      signals.push(orderbookTag);
    }
  }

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
  } else if (isShortCoveringGrind) {
    regime = 'SHORT_SQUEEZE_RISK';
    vetoShort = true;
    shortScoreDelta -= 15;
    if (dealingPct !== null && dealingPct >= 85) {
      // Strictly preserve anti-chase discipline at high premium
      vetoChaseLong = true;
    }
    signals.unshift(
      `空头回补慢逼空中 (Short-Covering Grind)：近4h稳步推升 +${recent4hReturnPct!.toFixed(1)}% 而费率仅 ${formatFundingRatePct(funding)}（多头未过热），严禁摸顶做空；高位禁追多，仅等近端支撑回踩`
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
      : isShortCoveringGrind
        ? '空头回补慢逼空中 · 禁摸顶做空'
        : regime === 'SHORT_SQUEEZE_RISK'
          ? '轧空预警 · 禁空 / 多单+15分'
          : regime === 'LONG_OVERHEAT_RISK'
            ? '多头过热 · 禁追多 / 降仓0.65x'
            : '衍生品与舆情均衡 · 正常执行';

  const summary =
    signals.length > 0
      ? signals[0]
      : '未触发宏观静默或极端拥挤阈值，技术引擎按默认权重运行。';

  // Build objective featureTags for AI Agent & Quant Telemetry reasoning
  if (macroBlackoutActive) {
    featureTags.push({
      code: 'MACRO_EVENT_WINDOW',
      polarity: 'RISK_NOTE',
      label: `宏观事件窗口${macroEventLabel ? ` (${macroEventLabel})` : ''}`,
      detail: signals[0] ?? '重大宏观数据临近，双向点差与插针波动加剧',
    });
  }
  if (sessionCtx.fridayDumpDetected) {
    featureTags.push({
      code: 'WEEKEND_VACUUM_REBOUND_RISK',
      polarity: 'BULLISH_CONTEXT',
      label: '周末低流动性修复倾向',
      detail: `周五美盘急跌 ${sessionCtx.fridayDropPct?.toFixed(1)}% 后进入 ETF 休市期，需留意缩量慢逼空反抽`,
    });
  }
  if (sessionCtx.cmeGapNote && sessionCtx.cmeGapPct !== null && Math.abs(sessionCtx.cmeGapPct) >= 1.5) {
    featureTags.push({
      code: 'CME_WEEKEND_GAP',
      polarity: 'RISK_NOTE',
      label: `CME 缺口偏离 ${sessionCtx.cmeGapPct >= 0 ? '+' : ''}${sessionCtx.cmeGapPct.toFixed(2)}%`,
      detail: sessionCtx.cmeGapNote,
    });
  }
  if (pricedInStatus === 'PRICED_IN_LOCK' && pricedInNote) {
    featureTags.push({
      code: 'EVENT_PRICED_IN_STRETCH',
      polarity: eventDeviationAtr !== null && eventDeviationAtr > 0 ? 'BEARISH_CONTEXT' : 'BULLISH_CONTEXT',
      label: `事件价偏离 ${eventDeviationAtr !== null ? `${eventDeviationAtr >= 0 ? '+' : ''}${eventDeviationAtr.toFixed(1)}×ATR` : '≥2×ATR'}`,
      detail: pricedInNote,
    });
  } else if (pricedInStatus === 'NEWS_FADE_RECLAIM' && pricedInNote) {
    featureTags.push({
      code: 'BEARISH_NEWS_RECLAIMED',
      polarity: 'BULLISH_CONTEXT',
      label: '利空砸盘已收复事件价',
      detail: pricedInNote,
    });
  }
  if (isCrowdedShorts) {
    featureTags.push({
      code: 'CROWDED_SHORTS_FUNDING',
      polarity: 'BULLISH_CONTEXT',
      label: `空头拥挤 (${funding !== null ? formatFundingRatePct(funding) : '负费率'})`,
      detail: '资金费率为负或散户空头拥挤，存在空头回补逼空弹性，但若伴随重大利空催化剂仍可顺势破位',
    });
  } else if (isShortCoveringGrind) {
    featureTags.push({
      code: 'SHORT_COVERING_GRIND',
      polarity: 'BULLISH_CONTEXT',
      label: '空头回补推升特征',
      detail: `近 4h 涨幅 +${recent4hReturnPct?.toFixed(1)}% 且资金费率未过热 (${formatFundingRatePct(funding)})`,
    });
  } else if (isCrowdedLongs) {
    featureTags.push({
      code: 'CROWDED_LONGS_FUNDING',
      polarity: 'BEARISH_CONTEXT',
      label: `多头杠杆偏拥挤 (${funding !== null ? formatFundingRatePct(funding) : '高费率'})`,
      detail: '正费率与未平仓合约偏热，追高存在多头踩踏清算风险',
    });
  }
  if (orderbookImbalanceRatio !== null && Number.isFinite(orderbookImbalanceRatio)) {
    if (orderbookImbalanceRatio >= 1.35) {
      featureTags.push({
        code: 'THIN_ASK_BOOK',
        polarity: 'BULLISH_CONTEXT',
        label: `盘口买厚卖薄 (${orderbookImbalanceRatio.toFixed(2)}x)`,
        detail: orderbookTag ?? '±1% 买盘托单显著厚于上方卖单',
      });
    } else if (orderbookImbalanceRatio <= 0.72) {
      featureTags.push({
        code: 'THIN_BID_BOOK',
        polarity: 'BEARISH_CONTEXT',
        label: `盘口买薄卖厚 (${orderbookImbalanceRatio.toFixed(2)}x)`,
        detail: orderbookTag ?? '±1% 下方买盘支撑较薄，上方挂压较重',
      });
    }
  }

  return {
    regime,
    label,
    summary,
    vetoShort: sensorOnly ? false : vetoShort,
    vetoChaseLong: sensorOnly ? false : vetoChaseLong,
    pauseShortTermLimits: sensorOnly ? false : pauseShortTermLimits,
    longScoreDelta: sensorOnly ? 0 : longScoreDelta,
    shortScoreDelta: sensorOnly ? 0 : shortScoreDelta,
    sizeMultiplier: Number(sizeMultiplier.toFixed(2)),
    pricedInStatus,
    pricedInNote,
    eventDeviationAtr,
    signals,
    sessionRegime: sessionCtx.sessionRegime,
    sessionLabel: sessionCtx.sessionLabel,
    sessionWeightMultiplier: sessionCtx.sessionWeightMultiplier,
    cmeReferencePrice: sessionCtx.cmeReferencePrice,
    cmeGapPct: sessionCtx.cmeGapPct,
    cmeGapNote: sessionCtx.cmeGapNote,
    shortCoveringGrind: isShortCoveringGrind,
    orderbookTag,
    orderbookImbalanceRatio,
    bidDepth1PctUsd,
    askDepth1PctUsd,
    featureTags,
  };
}

