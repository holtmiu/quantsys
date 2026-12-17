import { evaluateDerivativesAndNewsOverlay } from '../derivativesOverlay.ts';
import { analyzeIctPriceAction } from '../ict.ts';
import { calculateATR, calculateEMA, calculateRSI } from '../indicators.ts';
import { getSymbolMeta } from '../marketGenerator.ts';
import { computeExecutableOrderPlan } from '../orderSizing.ts';
import { buildSymbolQuantTelemetry } from '../quantTelemetry.ts';
import { isActionTypePrefillable } from '../priceAlerts.ts';
import { buildStrategyChecklistSnapshot } from '../radarEngine.ts';
import { DEFAULT_RISK_CONFIG, validateOrderRisk } from '../risk.ts';
import { benchmarkAllStrategies } from '../strategies/benchmark.ts';
import { getStrategyPlugin } from '../strategies/registry.ts';
import type {
  Candle,
  DerivativesSentimentSnapshot,
  MaStrategyConfig,
  OrderRequest,
  PositionRecord,
  RadarSignalActionability,
  RiskConfig,
  StrategyMode,
  SymbolId,
  SymbolQuantTelemetry,
  TargetDerivationKind,
  Timeframe,
  UnifiedSentimentFeedPayload,
} from '../types.ts';
import { computeVisibleVolumeProfile } from '../volumeProfile.ts';
import { QUANT_TOOL_DEFINITIONS, type QuantToolName } from './schemas.ts';
import type {
  AgentApprovalRequest,
  AgentUiDirective,
  AmbientWorkspaceContext,
  ProposedActionType,
} from './types.ts';

export interface LiveCatalystSearchResponse {
  ok: boolean;
  provider: string;
  queryUsed: string;
  synthesizedSummary: string;
  hits: Array<{
    title: string;
    url: string;
    snippet: string;
    source?: string;
    publishedAt?: string;
  }>;
  fetchedAt: number;
  warning?: string;
}

export interface QuantToolExecutionDeps {
  ambientContext?: AmbientWorkspaceContext | null;
  riskConfig?: RiskConfig;
  fetchCandles: (symbol: SymbolId, timeframe: Timeframe, limit?: number) => Promise<Candle[]>;
  fetchDerivatives?: (symbol: SymbolId) => Promise<DerivativesSentimentSnapshot | null>;
  fetchSentiment?: (symbol: SymbolId) => Promise<UnifiedSentimentFeedPayload | null>;
  searchLiveWeb?: (params: {
    query: string;
    symbol?: string;
    focus?:
      | 'ALL'
      | 'EARNINGS_AND_GUIDANCE'
      | 'LOCKUP_AND_SUPPLY'
      | 'ANALYST_RATINGS'
      | 'MACRO_FOMC_CPI'
      | 'SECTOR_DIVERGENCE';
  }) => Promise<LiveCatalystSearchResponse>;
  /** Tier-3 execution callback invoked ONLY when `approvalGranted === true` */
  cancelExchangeOrder?: (params: {
    orderId: string;
    symbol: SymbolId;
    exchangeOrderId?: string;
    reason: string;
  }) => Promise<{ ok: boolean; message: string }>;
  /** Must be explicitly set true ONLY by the human approval endpoint or explicit MCP approval */
  approvalGranted?: boolean;
}

export interface QuantToolExecutionResult {
  ok: boolean;
  toolName: QuantToolName;
  tier: 1 | 2 | 3;
  summary: string;
  data: Record<string, unknown>;
  uiDirective?: AgentUiDirective;
  approvalRequest?: AgentApprovalRequest;
}

function roundPx(v: number, precision: number): number {
  const f = 10 ** Math.max(0, Math.min(8, precision));
  return Math.round(v * f) / f;
}

const US_TECH_SEMIS_TICKERS = new Set([
  'ANT',
  'AVGO',
  'MU',
  'MUU',
  'NVDA',
  'AMD',
  'TSM',
  'INTC',
  'ORCL',
  'MSFT',
  'GOOGL',
  'GOOGLB',
  'META',
  'AAPL',
  'AMZN',
  'TSLA',
  'PLTR',
  'QQQ',
]);

function extractBaseAsset(sym: string): string {
  return sym
    .trim()
    .toUpperCase()
    .replace(/:PERP$/i, '')
    .replace(/\/(USDT|USD|USDC)$/i, '')
    .replace(/\.(US|HK|SH|SZ|CFFEX)$/i, '')
    .replace(/(USDT|USD)$/i, '');
}

function computePortfolioDiagnostics(ambient: AmbientWorkspaceContext | null) {
  if (!ambient) {
    return {
      workspaceMode: 'PAPER' as const,
      executionMode: 'PAPER' as const,
      totalEquityUsd: 0,
      availableCashUsd: 0,
      futuresCashUsd: 0,
      totalPositionNotionalUsd: 0,
      totalEffectiveLeverage: 0,
      nakedPositions: [] as string[],
      usTechExposureUsd: 0,
      usTechConcentrationPct: 0,
      sectorConcentrationNote: '当前未挂载账户持仓上下文',
      positions: [],
    };
  }

  const equity = Math.max(0, ambient.portfolio.totalEquityUsd || 0);
  let totalNotional = 0;
  let usTechNotional = 0;
  const nakedPositions: string[] = [];

  const enrichedPositions = ambient.portfolio.positions.map((p) => {
    const base = extractBaseAsset(p.symbol);
    const notional =
      p.marketValueUsd && p.marketValueUsd > 0
        ? p.marketValueUsd
        : Math.abs(p.quantity * p.avgEntryPrice);
    totalNotional += notional;
    const isUsTech = US_TECH_SEMIS_TICKERS.has(base);
    if (isUsTech) {
      usTechNotional += notional;
    }
    const hasStop =
      p.hasStopLoss !== undefined
        ? p.hasStopLoss
        : ambient.portfolio.openOrders.some(
            (o) =>
              extractBaseAsset(o.symbol) === base &&
              Boolean(o.isStopLoss)
          );
    if (!hasStop) {
      nakedPositions.push(p.symbol);
    }
    return {
      ...p,
      baseAsset: base,
      marketValueUsd: Number(notional.toFixed(2)),
      weightOfEquityPct: equity > 0 ? Number(((notional / equity) * 100).toFixed(1)) : 0,
      hasStopLoss: hasStop,
      sectorTag: p.sectorTag ?? (isUsTech ? 'US_AI_SEMIS_TECH' : 'CRYPTO_OR_MACRO'),
    };
  });

  const totalEffectiveLeverage =
    ambient.portfolio.totalEffectiveLeverage !== undefined
      ? Number(ambient.portfolio.totalEffectiveLeverage.toFixed(2))
      : equity > 0
        ? Number((totalNotional / equity).toFixed(2))
        : 0;
  const usTechConcentrationPct =
    equity > 0 ? Number(((usTechNotional / equity) * 100).toFixed(1)) : 0;

  const sectorConcentrationNote =
    usTechConcentrationPct >= 120
      ? `美股 AI/芯片多头高度集中（名义敞口 $${usTechNotional.toFixed(0)}，占总权益 ${usTechConcentrationPct}%），受纳指/费半波动同向放大`
      : usTechNotional > 0
        ? `美股科技/芯片敞口 $${usTechNotional.toFixed(0)}（占总权益 ${usTechConcentrationPct}%）`
        : '无美股科技单边集中敞口';

  return {
    workspaceMode: ambient.workspaceMode,
    executionMode: ambient.executionMode,
    totalEquityUsd: equity,
    availableCashUsd: ambient.portfolio.availableCashUsd,
    futuresCashUsd: ambient.portfolio.futuresCashUsd,
    totalPositionNotionalUsd: Number(totalNotional.toFixed(2)),
    totalEffectiveLeverage,
    nakedPositions,
    usTechExposureUsd: Number(usTechNotional.toFixed(2)),
    usTechConcentrationPct,
    sectorConcentrationNote,
    positions: enrichedPositions,
  };
}

async function runTradePlanSimulation(params: {
  symbol: string;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  stopLossPrice: number;
  tp1Price: number;
  tp2Price: number;
  riskBudgetPct: number;
  leverage: number;
  marketTypeOverride?: 'SPOT' | 'FUTURES';
  ambient: AmbientWorkspaceContext | null;
  riskConfig?: RiskConfig;
}) {
  const {
    symbol,
    side,
    entryPrice,
    stopLossPrice,
    tp1Price,
    tp2Price,
    riskBudgetPct,
    leverage,
    marketTypeOverride,
    ambient,
    riskConfig,
  } = params;
  const meta = getSymbolMeta(symbol);
  const isPerpSym = symbol.includes(':PERP') || side === 'SELL' || leverage > 1;
  const marketType: 'SPOT' | 'FUTURES' = marketTypeOverride ?? (isPerpSym ? 'FUTURES' : 'SPOT');

  const stopDist = side === 'BUY' ? entryPrice - stopLossPrice : stopLossPrice - entryPrice;
  const tp1Dist = side === 'BUY' ? tp1Price - entryPrice : entryPrice - tp1Price;
  const tp2Dist = side === 'BUY' ? tp2Price - entryPrice : entryPrice - tp2Price;

  if (stopDist <= 0 || tp1Dist <= 0) {
    return {
      ok: false as const,
      summary: `价位方向矛盾: ${side === 'BUY' ? '做多要求 止损 < 入场 < 止盈' : '做空要求 止盈 < 入场 < 止损'}`,
      data: {
        validGeometry: false,
        error: 'INVALID_TP_SL_GEOMETRY',
        side,
        direction: side === 'BUY' ? 'LONG' : 'SHORT',
        entryPrice,
        stopLossPrice,
        tp1Price,
        tp2Price,
      },
    };
  }

  const tp1Rr = Number((tp1Dist / stopDist).toFixed(2));
  const tp2Rr = Number((Math.max(tp1Dist, tp2Dist) / stopDist).toFixed(2));
  const blendedRr = Number((0.5 * tp1Rr + 0.5 * tp2Rr).toFixed(2));

  const equityUsd =
    ambient?.portfolio.totalEquityUsd && ambient.portfolio.totalEquityUsd > 0
      ? ambient.portfolio.totalEquityUsd
      : 10000;
  const spotCash = ambient?.portfolio.availableCashUsd ?? equityUsd * 0.5;
  const futCash = ambient?.portfolio.futuresCashUsd ?? equityUsd * 0.5;

  const plan = computeExecutableOrderPlan({
    wallet: {
      executionMode: ambient?.executionMode ?? 'PAPER',
      liveAccountSynced: ambient?.executionMode === 'LIVE',
      paperCashUsd: spotCash,
      paperFuturesCashUsd: futCash,
      liveSpotAvailableUsd: spotCash,
      liveFuturesAvailableUsd: futCash,
      liveEarnUsd: 0,
    },
    requestedMarketType: marketType,
    currentMarketType: marketType,
    allowFuturesAutoRoute: true,
    supportsFutures: meta.assetClass === 'CRYPTO' || marketType === 'FUTURES',
    side,
    requestedFuturesAction:
      marketType === 'FUTURES' ? (side === 'BUY' ? 'OPEN_LONG' : 'OPEN_SHORT') : undefined,
    entryPrice,
    leverage,
    lotSize: meta.lotSize,
    qtyPrecision: meta.qtyPrecision,
    stopLossPrice,
    riskBudgetPct,
    accountEquityUsd: equityUsd,
    maxOrderNotionalUsd: riskConfig?.maxOrderNotionalUsdt ?? DEFAULT_RISK_CONFIG.maxOrderNotionalUsdt,
  });

  const exactRiskLossUsd = Number((plan.quantity * stopDist).toFixed(2));
  const exactTp1ProfitUsd = Number((plan.quantity * 0.5 * tp1Dist).toFixed(2));
  const exactTp2ProfitUsd = Number((plan.quantity * 0.5 * Math.max(tp1Dist, tp2Dist)).toFixed(2));
  const totalBlendedProfitUsd = Number((exactTp1ProfitUsd + exactTp2ProfitUsd).toFixed(2));

  const riskCfg = riskConfig ?? DEFAULT_RISK_CONFIG;
  const defaultExchange = meta.assetClass === 'CRYPTO' || symbol.includes('USDT') ? 'binance' : 'alpaca';
  const orderReq: OrderRequest = {
    symbol,
    exchange: defaultExchange,
    side,
    type: 'LIMIT',
    quantity: plan.quantity,
    price: entryPrice,
    source: 'MANUAL',
    executionMode: ambient?.executionMode ?? 'PAPER',
    marketType: plan.resolvedMarketType,
    futuresAction: plan.resolvedFuturesAction,
    leverage: plan.resolvedLeverage,
    stopLossPrice,
    takeProfitPrice: tp1Price,
    referenceMarketPrice: ambient?.currentPrice ?? entryPrice,
  };
  const existingPositions: PositionRecord[] = (ambient?.portfolio.positions ?? []).map((p) => ({
    symbol: p.symbol,
    exchange: defaultExchange,
    side: p.side,
    quantity: p.quantity,
    avgEntryPrice: p.avgEntryPrice,
    stopLossPrice:
      p.stopLossPrice && p.stopLossPrice > 0
        ? p.stopLossPrice
        : p.side === 'LONG'
          ? p.avgEntryPrice * 0.96
          : p.avgEntryPrice * 1.04,
    takeProfitPrice: p.side === 'LONG' ? p.avgEntryPrice * 1.08 : p.avgEntryPrice * 0.92,
    openedAt: Math.floor(Date.now() / 1000),
    marketType: 'FUTURES',
  }));
  const riskCheck = validateOrderRisk({
    order: orderReq,
    accountEquityUsdt: equityUsd,
    positions: existingPositions,
    dailyPnlPct: 0,
    riskConfig: riskCfg,
    circuitBreakerTripped: false,
  });

  const diag = computePortfolioDiagnostics(ambient);
  const currentAccountLeverage = diag.totalEffectiveLeverage;
  const postOrderNotionalUsd = Number((diag.totalPositionNotionalUsd + plan.notionalUsd).toFixed(2));
  const postOrderAccountLeverage =
    riskCheck.totalAccountFuturesLeverage !== undefined
      ? Number(riskCheck.totalAccountFuturesLeverage.toFixed(2))
      : equityUsd > 0
        ? Number((postOrderNotionalUsd / equityUsd).toFixed(2))
        : 0;

  const rrWarning =
    tp1Rr < 1.0
      ? `提醒：TP1 盈亏比 ${tp1Rr}R (< 1.0R)，第一止盈空间偏窄，可考虑优化挂单入场位。`
      : null;

  return {
    ok: true as const,
    summary: `${symbol} ${side === 'BUY' ? '做多' : '做空'} 预演: 数量 ${plan.quantity} · 最大止损 -$${exactRiskLossUsd} (${riskBudgetPct}%) · 综合 ${blendedRr}R · 全账户总杠杆 ${currentAccountLeverage}x → ${postOrderAccountLeverage}x`,
    data: {
      symbol,
      side,
      direction: side === 'BUY' ? 'LONG' : 'SHORT',
      marketType: plan.resolvedMarketType,
      leverage: plan.resolvedLeverage,
      entryPrice: roundPx(entryPrice, meta.precision),
      stopLossPrice: roundPx(stopLossPrice, meta.precision),
      tp1Price: roundPx(tp1Price, meta.precision),
      tp2Price: roundPx(tp2Price, meta.precision),
      recommendedQty: plan.quantity,
      notionalUsd: Number(plan.notionalUsd.toFixed(2)),
      requiredMarginUsd: Number(plan.requiredMarginUsd.toFixed(2)),
      accountEquityUsd: Number(equityUsd.toFixed(2)),
      riskBudgetPct,
      maxStopLossUsd: exactRiskLossUsd,
      blendedProfitUsd: totalBlendedProfitUsd,
      tp1Rr,
      tp2Rr,
      blendedRr,
      currentAccountLeverage,
      postOrderAccountLeverage,
      postOrderNotionalUsd,
      riskSized: Boolean(plan.riskBasedSizing?.enabled),
      balanceSufficient: plan.balanceSufficient,
      balanceWarning: plan.balanceWarning ?? null,
      rrWarning,
      riskGateApproved: riskCheck.approved,
      riskGateCode: riskCheck.code,
      riskGateReason: riskCheck.reason,
      projectedExposurePct: Number(riskCheck.projectedExposurePct.toFixed(1)),
    },
  };
}

export async function executeQuantTool(
  toolName: QuantToolName,
  rawArgs: unknown,
  deps: QuantToolExecutionDeps
): Promise<QuantToolExecutionResult> {
  const spec = QUANT_TOOL_DEFINITIONS[toolName];
  if (!spec) {
    return {
      ok: false,
      toolName,
      tier: 1,
      summary: `未知工具: ${toolName}`,
      data: { error: `Unknown tool ${toolName}` },
    };
  }

  const parsed = spec.inputSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      toolName,
      tier: spec.tier,
      summary: `参数校验失败: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      data: { error: 'VALIDATION_ERROR', issues: parsed.error.issues },
    };
  }

  const args = parsed.data as Record<string, unknown>;
  const ambient = deps.ambientContext ?? null;

  switch (toolName) {
    // ── MODULE 2 HOLISTIC AI CIO TOOLS ──────────────────────────────────────
    case 'get_quant_telemetry': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const timeframes = ((args.timeframes as Timeframe[] | undefined) ?? ['15m', '1h', '4h']).slice(0, 4);
      const [derivatives, ...candleSets] = await Promise.all([
        deps.fetchDerivatives ? deps.fetchDerivatives(symbol).catch(() => null) : Promise.resolve(null),
        ...timeframes.map((tf) => deps.fetchCandles(symbol, tf, 600).catch(() => [] as Candle[])),
      ]);

      const byTimeframe: Record<string, SymbolQuantTelemetry> = {};
      for (let i = 0; i < timeframes.length; i++) {
        const tf = timeframes[i];
        const candles = candleSets[i] ?? [];
        byTimeframe[tf] = buildSymbolQuantTelemetry({
          symbol,
          timeframe: tf,
          candles,
          derivatives,
        });
      }

      const primaryTf = timeframes[0];
      const primary = byTimeframe[primaryTf];
      const topRes = primary?.structureAndVpvr.nearestResistances[0];
      const topSup = primary?.structureAndVpvr.nearestSupports[0];

      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${symbol} [${timeframes.join('/')}] 传感器采集完成 · 现价 ${primary?.currentPrice ?? '—'} · Z=${primary?.trendAndExtremes.zScore20 ?? 'N/A'}σ · 上阻 ${topRes ? `${topRes.price}(+${topRes.distancePct}%)` : '—'} / 下撑 ${topSup ? `${topSup.price}(${topSup.distancePct}%)` : '—'}`,
        data: {
          symbol,
          timeframes,
          currentPrice: primary?.currentPrice ?? null,
          byTimeframe,
        },
      };
    }

    case 'get_local_sentiment_and_derivatives': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const meta = getSymbolMeta(symbol);
      const [candles, htfCandles, derivatives, sentiment] = await Promise.all([
        deps.fetchCandles(symbol, '15m', 240).catch(() => [] as Candle[]),
        deps.fetchCandles(symbol, '1h', 120).catch(() => [] as Candle[]),
        deps.fetchDerivatives ? deps.fetchDerivatives(symbol).catch(() => null) : Promise.resolve(null),
        deps.fetchSentiment ? deps.fetchSentiment(symbol).catch(() => null) : Promise.resolve(null),
      ]);

      const currentPrice =
        derivatives?.markPrice ??
        candles[candles.length - 1]?.close ??
        ambient?.currentPrice ??
        0;
      const atrArr = candles.length >= 16 ? calculateATR(candles, 14) : [];
      const atr = atrArr[atrArr.length - 1] ?? currentPrice * 0.008;
      const events = sentiment?.events ?? [];
      const saCompositeScore =
        events.length > 0
          ? Number(
              (
                events
                  .slice(0, 8)
                  .reduce((sum, ev) => sum + (ev.aiAnalysis?.score ?? ev.baselineScore) * (ev.isOpinion ? 0.3 : 1), 0) /
                Math.min(8, events.length)
              ).toFixed(2)
            )
          : null;

      const overlay = evaluateDerivativesAndNewsOverlay({
        timeframe: '15m',
        currentPrice,
        atr,
        derivatives,
        saCompositeScore,
        candles,
        higherTimeframeCandles: htfCandles,
        isCrypto: meta.assetClass === 'CRYPTO',
        sensorOnly: true,
      });

      const fundingPct =
        derivatives?.fundingRate !== null && derivatives?.fundingRate !== undefined
          ? Number((derivatives.fundingRate * 100).toFixed(4))
          : null;

      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${symbol} SA本地舆情 ${events.length} 条 · 费率 ${fundingPct !== null ? `${fundingPct}%` : '—'} · 24h OI ${derivatives?.oiChangePct24h !== null && derivatives?.oiChangePct24h !== undefined ? `${derivatives.oiChangePct24h}%` : '—'} · 盘口 Bid/Ask ${overlay.orderbookImbalanceRatio ? `${overlay.orderbookImbalanceRatio.toFixed(2)}x` : '—'}`,
        data: {
          symbol,
          saTicker: sentiment?.saTicker ?? symbol,
          currentPrice: roundPx(currentPrice, meta.precision),
          saCompositeScore,
          fundingRatePct: fundingPct,
          oiChangePct24h: derivatives?.oiChangePct24h ?? null,
          globalLongShortRatio: derivatives?.globalLongShortRatio ?? null,
          topTraderLongShortRatio: derivatives?.topTraderLongShortRatio ?? null,
          bidDepth1PctUsd: overlay.bidDepth1PctUsd ?? null,
          askDepth1PctUsd: overlay.askDepth1PctUsd ?? null,
          orderbookBidAskRatio1Pct: overlay.orderbookImbalanceRatio ?? null,
          orderbookTag: overlay.orderbookTag ?? null,
          cmeReferencePrice: overlay.cmeReferencePrice ?? null,
          cmeGapPct: overlay.cmeGapPct ?? null,
          cmeGapNote: overlay.cmeGapNote ?? null,
          sessionRegime: overlay.sessionRegime,
          sessionLabel: overlay.sessionLabel,
          featureTags: overlay.featureTags ?? [],
          articles: events.slice(0, 6).map((e) => ({
            title: e.title,
            summary: e.aiAnalysis?.eventSummary ?? e.summary?.slice(0, 220) ?? '',
            polarity: e.aiAnalysis?.polarity ?? e.baselinePolarity,
            impact: e.aiAnalysis?.impactLevel ?? e.baselineImpact,
            isOpinion: Boolean(e.isOpinion),
            publishedAt: e.publishedAt,
            source: e.source,
          })),
        },
      };
    }

    case 'search_live_macro_and_catalysts': {
      const query = String(args.query || '').trim();
      const symbol = args.symbol ? String(args.symbol).trim().toUpperCase() : ambient?.activeSymbol;
      const focus =
        (args.focus as
          | 'ALL'
          | 'EARNINGS_AND_GUIDANCE'
          | 'LOCKUP_AND_SUPPLY'
          | 'ANALYST_RATINGS'
          | 'MACRO_FOMC_CPI'
          | 'SECTOR_DIVERGENCE'
          | undefined) ?? 'ALL';

      if (!deps.searchLiveWeb) {
        return {
          ok: true,
          toolName,
          tier: 1,
          summary: `实时联网检索未注入外部驱动（测试/离线模式），请参考本地舆情与盘面传感器`,
          data: {
            ok: false,
            provider: 'unconfigured',
            queryUsed: query,
            synthesizedSummary: '当前运行环境未注入 searchLiveWeb 适配器。',
            hits: [],
          },
        };
      }

      const searchRes = await deps.searchLiveWeb({ query, symbol, focus });
      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `联网检索完成 [${searchRes.provider}] · 命中 ${searchRes.hits.length} 条信源 · "${searchRes.queryUsed.slice(0, 48)}"`,
        data: {
          ok: searchRes.ok,
          provider: searchRes.provider,
          queryUsed: searchRes.queryUsed,
          synthesizedSummary: searchRes.synthesizedSummary,
          hits: searchRes.hits,
          fetchedAt: searchRes.fetchedAt,
          warning: searchRes.warning ?? null,
        },
      };
    }

    case 'get_portfolio_context': {
      const includeOpenOrders = args.includeOpenOrders !== false;
      const diag = computePortfolioDiagnostics(ambient);
      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${diag.workspaceMode === 'LIVE' ? '实盘' : '模拟'}权益 $${diag.totalEquityUsd.toFixed(2)} · 真实总杠杆 ${diag.totalEffectiveLeverage}x · 持仓 ${diag.positions.length} (${diag.nakedPositions.length > 0 ? `⚠️无止损裸仓: ${diag.nakedPositions.join(', ')}` : '全部已设止损'})`,
        data: {
          ...diag,
          openOrders: includeOpenOrders ? (ambient?.portfolio.openOrders ?? []) : [],
          ticketDraft: ambient?.ticketDraft ?? null,
        },
      };
    }

    case 'simulate_trade_plan': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const rawSide = String(args.side).toUpperCase();
      const side: 'BUY' | 'SELL' = rawSide === 'SHORT' || rawSide === 'SELL' ? 'SELL' : 'BUY';
      const entryPrice = Number(args.entryPrice);
      const stopLossPrice = Number(args.stopLossPrice);
      const tp1Price = Number(args.tp1Price);
      const tp2Price = args.tp2Price ? Number(args.tp2Price) : tp1Price;
      const riskBudgetPct = Number(args.riskBudgetPct ?? 0.5);
      const leverage = Number(args.leverage ?? 1);
      const sim = await runTradePlanSimulation({
        symbol,
        side,
        entryPrice,
        stopLossPrice,
        tp1Price,
        tp2Price,
        riskBudgetPct,
        leverage,
        marketTypeOverride: args.marketType as 'SPOT' | 'FUTURES' | undefined,
        ambient,
        riskConfig: deps.riskConfig,
      });
      return {
        ok: sim.ok,
        toolName,
        tier: 1,
        summary: sim.summary,
        data: sim.data,
      };
    }

    case 'propose_action_card': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const timeframe = (args.timeframe as Timeframe) || ambient?.activeTimeframe || '15m';
      const actionType = args.actionType as ProposedActionType;
      const isNonActionable =
        actionType === 'WAIT' || actionType === 'WATCH_ONLY' || actionType === 'NO_TRADE';
      const actionability: RadarSignalActionability =
        actionType === 'NO_TRADE'
          ? 'NO_TRADE'
          : actionType === 'WAIT' || actionType === 'WATCH_ONLY'
            ? 'WATCH_ONLY'
            : actionType === 'REDUCE' || actionType === 'PROTECT_SL'
              ? 'HOLDING_MANAGEMENT'
              : 'ACTIONABLE';

      const entryPrice = !isNonActionable && args.entryPrice ? Number(args.entryPrice) : undefined;
      const stopLossPrice =
        !isNonActionable && args.stopLossPrice ? Number(args.stopLossPrice) : undefined;
      const tp1Price = !isNonActionable && args.tp1Price ? Number(args.tp1Price) : undefined;
      const tp2Price = !isNonActionable && args.tp2Price ? Number(args.tp2Price) : undefined;
      const tp1Source = args.tp1Source as TargetDerivationKind | undefined;
      const tp2Source = args.tp2Source as TargetDerivationKind | undefined;

      // Validate directional geometry for new LONG / SHORT / HEDGE_SHORT openings when prices are supplied
      if (
        (actionType === 'LONG' || actionType === 'SHORT' || actionType === 'HEDGE_SHORT') &&
        entryPrice &&
        stopLossPrice &&
        tp1Price
      ) {
        const isLong = actionType === 'LONG';
        const invalidGeo = isLong
          ? stopLossPrice >= entryPrice || tp1Price <= entryPrice
          : stopLossPrice <= entryPrice || tp1Price >= entryPrice;
        if (invalidGeo) {
          return {
            ok: false,
            toolName,
            tier: 2,
            summary: `决策卡价位几何冲突：${isLong ? '做多要求 止损 < 入场 < 止盈' : '做空/对冲要求 止盈 < 入场 < 止损'}`,
            data: { error: 'INVALID_ACTION_CARD_GEOMETRY', actionType, entryPrice, stopLossPrice, tp1Price },
          };
        }
      }

      const diag = computePortfolioDiagnostics(ambient);
      const computedRr = isNonActionable
        ? undefined
        : args.blendedRr !== undefined
          ? Number(args.blendedRr)
          : entryPrice && stopLossPrice && tp1Price && Math.abs(entryPrice - stopLossPrice) > 1e-8
            ? Number(
                (
                  (0.5 * Math.abs(tp1Price - entryPrice) +
                    0.5 * Math.abs((tp2Price ?? tp1Price) - entryPrice)) /
                  Math.abs(entryPrice - stopLossPrice)
                ).toFixed(2)
              )
            : undefined;

      const isDirectionalOpening =
        actionType === 'LONG' || actionType === 'SHORT' || actionType === 'HEDGE_SHORT';
      const canProject = Boolean(
        !isNonActionable &&
          isDirectionalOpening &&
          entryPrice &&
          stopLossPrice &&
          tp1Price
      );
      const canPrefill = Boolean(
        !isNonActionable &&
          isActionTypePrefillable(actionType) &&
          (isDirectionalOpening
            ? entryPrice && stopLossPrice && tp1Price
            : entryPrice || stopLossPrice)
      );

      const uiDirective: AgentUiDirective = {
        type: 'PROPOSE_ACTION_CARD',
        payload: {
          symbol,
          timeframe,
          actionType,
          actionability,
          canPrefill,
          canProject,
          title: String(args.title),
          thesisSummary: String(args.thesisSummary),
          bullEvidence: (args.bullEvidence as string[] | undefined) ?? [],
          bearEvidence: (args.bearEvidence as string[] | undefined) ?? [],
          catalystSummary: args.catalystSummary ? String(args.catalystSummary) : undefined,
          portfolioNote: args.portfolioNote ? String(args.portfolioNote) : diag.sectorConcentrationNote,
          orderType: (args.orderType as 'LIMIT' | 'MARKET' | undefined) ?? 'LIMIT',
          entryPrice,
          stopLossPrice,
          tp1Price,
          tp2Price,
          tp1Source,
          tp2Source,
          recommendedQty: !isNonActionable && args.recommendedQty ? Number(args.recommendedQty) : undefined,
          leverage: Number(args.leverage ?? 1),
          riskBudgetPct: Number(args.riskBudgetPct ?? 0.5),
          maxStopLossUsd:
            !isNonActionable && args.maxStopLossUsd !== undefined
              ? Number(args.maxStopLossUsd)
              : undefined,
          blendedRr: computedRr,
          postOrderAccountLeverage:
            args.postOrderAccountLeverage !== undefined
              ? Number(args.postOrderAccountLeverage)
              : diag.totalEffectiveLeverage,
        },
      };

      return {
        ok: true,
        toolName,
        tier: 2,
        summary: `已生成 AI 决策卡片：[${actionType}${isNonActionable ? '/仅观察' : ''}] ${symbol} · ${String(args.title)}`,
        data: { proposed: true, ...uiDirective.payload },
        uiDirective,
      };
    }

    // ── TIER 1: Existing Read-Only Perception & Calculation ─────────────────
    case 'inspect_market_structure': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const timeframe = (args.timeframe as Timeframe) || ambient?.activeTimeframe || '15m';
      const candles = await deps.fetchCandles(symbol, timeframe, 600);
      if (candles.length < 30) {
        return {
          ok: false,
          toolName,
          tier: 1,
          summary: `${symbol} ${timeframe} K 线数据不足 (${candles.length} 根)`,
          data: { symbol, timeframe, bars: candles.length, error: 'INSUFFICIENT_CANDLES' },
        };
      }
      const meta = getSymbolMeta(symbol);
      const closes = candles.map((c) => c.close);
      const last = candles[candles.length - 1];
      const ema9 = calculateEMA(closes, 9);
      const ema26 = calculateEMA(closes, 26);
      const ema200 = calculateEMA(closes, 200);
      const rsi14 = calculateRSI(closes, 14);
      const atr14 = calculateATR(candles, 14);
      const idx = candles.length - 1;
      const ict = analyzeIctPriceAction(candles, { swingLookback: 3 });
      const vpvr = computeVisibleVolumeProfile(candles.slice(-180), { binCount: 28 });

      const e9 = ema9[idx];
      const e26 = ema26[idx];
      const e200 = ema200[idx];
      const r14 = rsi14[idx];
      const a14 = atr14[idx];
      const dealingPct = Math.round(ict.dealingRange?.currentPricePct ?? 50);
      const maState =
        e9 !== null && e26 !== null ? (e9 > e26 ? 'BULLISH' : e9 < e26 ? 'BEARISH' : 'FLAT') : 'UNKNOWN';

      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${symbol} ${timeframe} 现价 ${roundPx(last.close, meta.precision)} · ICT ${ict.bias} · 区间 ${dealingPct}% · POC ${vpvr ? roundPx(vpvr.pocPrice, meta.precision) : 'N/A'}`,
        data: {
          symbol,
          timeframe,
          barsEvaluated: candles.length,
          currentPrice: roundPx(last.close, meta.precision),
          maAlignment: maState,
          ema9: e9 !== null ? roundPx(e9, meta.precision) : null,
          ema26: e26 !== null ? roundPx(e26, meta.precision) : null,
          ema200: e200 !== null ? roundPx(e200, meta.precision) : null,
          aboveEma200: e200 !== null ? last.close >= e200 : null,
          rsi14: r14 !== null ? Number(r14.toFixed(1)) : null,
          atr14: a14 !== null ? roundPx(a14, meta.precision) : null,
          ict: {
            bias: ict.bias,
            zone: ict.dealingRange?.zone ?? 'EQUILIBRIUM',
            dealingPct,
            rangeHigh: ict.dealingRange ? roundPx(ict.dealingRange.rangeHigh, meta.precision) : null,
            rangeLow: ict.dealingRange ? roundPx(ict.dealingRange.rangeLow, meta.precision) : null,
            equilibrium: ict.dealingRange ? roundPx(ict.dealingRange.equilibrium, meta.precision) : null,
            acceptanceState: ict.acceptanceState,
            acceptanceNote: ict.acceptanceNote,
            activeBullishObs: ict.activeBullishObs.slice(-3).map((ob) => ({
              high: roundPx(ob.high, meta.precision),
              low: roundPx(ob.low, meta.precision),
              midpoint: roundPx(ob.midpoint, meta.precision),
            })),
            activeBearishObs: ict.activeBearishObs.slice(-3).map((ob) => ({
              high: roundPx(ob.high, meta.precision),
              low: roundPx(ob.low, meta.precision),
              midpoint: roundPx(ob.midpoint, meta.precision),
            })),
            activeBullishFvgs: ict.activeBullishFvgs.slice(-3).map((f) => ({
              top: roundPx(f.top, meta.precision),
              bottom: roundPx(f.bottom, meta.precision),
            })),
            activeBearishFvgs: ict.activeBearishFvgs.slice(-3).map((f) => ({
              top: roundPx(f.top, meta.precision),
              bottom: roundPx(f.bottom, meta.precision),
            })),
            recentEvents: ict.structureEvents.slice(-3).map((e) => ({
              type: e.type,
              direction: e.direction,
              price: roundPx(e.price, meta.precision),
            })),
            recentSweeps: ict.liquiditySweeps.slice(-2).map((s) => ({
              kind: s.kind,
              sweptLevel: roundPx(s.sweptLevel, meta.precision),
            })),
          },
          vpvr: vpvr
            ? {
                pocPrice: roundPx(vpvr.pocPrice, meta.precision),
                vahPrice: roundPx(vpvr.vahPrice, meta.precision),
                valPrice: roundPx(vpvr.valPrice, meta.precision),
              }
            : null,
        },
      };
    }

    case 'inspect_derivatives_and_news': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const meta = getSymbolMeta(symbol);
      const [candles, htfCandles, derivatives, sentiment] = await Promise.all([
        deps.fetchCandles(symbol, '15m', 240).catch(() => [] as Candle[]),
        deps.fetchCandles(symbol, '1h', 120).catch(() => [] as Candle[]),
        deps.fetchDerivatives ? deps.fetchDerivatives(symbol).catch(() => null) : Promise.resolve(null),
        deps.fetchSentiment ? deps.fetchSentiment(symbol).catch(() => null) : Promise.resolve(null),
      ]);

      const currentPrice =
        derivatives?.markPrice ??
        candles[candles.length - 1]?.close ??
        ambient?.currentPrice ??
        0;
      const atrArr = candles.length >= 16 ? calculateATR(candles, 14) : [];
      const atr = atrArr[atrArr.length - 1] ?? currentPrice * 0.008;
      const events = sentiment?.events ?? [];
      const saCompositeScore =
        events.length > 0
          ? Number(
              (
                events
                  .slice(0, 6)
                  .reduce((sum, ev) => sum + (ev.aiAnalysis?.score ?? ev.baselineScore) * (ev.isOpinion ? 0.3 : 1), 0) /
                Math.min(6, events.length)
              ).toFixed(2)
            )
          : null;

      const overlay = evaluateDerivativesAndNewsOverlay({
        timeframe: '15m',
        currentPrice,
        atr,
        derivatives,
        saCompositeScore,
        candles,
        higherTimeframeCandles: htfCandles,
        isCrypto: meta.assetClass === 'CRYPTO',
        sensorOnly: true,
      });

      const fundingPct =
        derivatives?.fundingRate !== null && derivatives?.fundingRate !== undefined
          ? Number((derivatives.fundingRate * 100).toFixed(4))
          : null;

      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${symbol} 衍生品/舆情: ${overlay.label} · 费率 ${fundingPct !== null ? `${fundingPct}%` : '—'} · Bid/Ask ${overlay.orderbookImbalanceRatio ? `${overlay.orderbookImbalanceRatio.toFixed(2)}x` : '—'}`,
        data: {
          symbol,
          currentPrice: roundPx(currentPrice, meta.precision),
          regime: overlay.regime,
          label: overlay.label,
          summary: overlay.summary,
          featureTags: overlay.featureTags ?? [],
          sessionRegime: overlay.sessionRegime,
          sessionLabel: overlay.sessionLabel,
          cmeReferencePrice: overlay.cmeReferencePrice,
          cmeGapPct: overlay.cmeGapPct,
          cmeGapNote: overlay.cmeGapNote,
          orderbookTag: overlay.orderbookTag,
          orderbookImbalanceRatio: overlay.orderbookImbalanceRatio,
          fundingRatePct: fundingPct,
          oiChangePct24h: derivatives?.oiChangePct24h ?? null,
          topTraderLongShortRatio: derivatives?.topTraderLongShortRatio ?? null,
          saCompositeScore,
          signals: overlay.signals,
          latestHeadlines: events.slice(0, 4).map((e) => ({
            title: e.title,
            polarity: e.aiAnalysis?.polarity ?? e.baselinePolarity,
            isOpinion: Boolean(e.isOpinion),
            publishedAt: e.publishedAt,
          })),
        },
      };
    }

    case 'benchmark_strategies': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const timeframe = (args.timeframe as Timeframe) || ambient?.activeTimeframe || '15m';
      const lookbackBars = Number(args.lookbackBars || 800);
      const candles = await deps.fetchCandles(symbol, timeframe, Math.min(1500, Math.max(200, lookbackBars)));
      const bench = benchmarkAllStrategies({
        symbol,
        timeframe,
        candles,
        activeStrategyMode: ambient?.activeStrategy.mode,
        lookbackBars,
        bidirectional: true,
      });
      const best = bench.bestRow;
      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${symbol} ${timeframe} 多策略双向统计完成 (${bench.barsEvaluated}根) · 参考最优: ${best?.shortName ?? '无'} (多 ${best?.longWinRatePct ?? 0}%/PF ${best?.longProfitFactor ?? 0} · 空 ${best?.shortWinRatePct ?? 0}%/PF ${best?.shortProfitFactor ?? 0})`,
        data: {
          symbol,
          timeframe,
          barsEvaluated: bench.barsEvaluated,
          activeStrategyMode: ambient?.activeStrategy.mode ?? null,
          bestStrategy: best,
          strategies: bench.rows,
        },
      };
    }

    case 'explain_strategy_checklist': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const timeframe = (args.timeframe as Timeframe) || ambient?.activeTimeframe || '15m';
      const strategyMode =
        (args.strategyMode as StrategyMode | undefined) ??
        ambient?.activeStrategy.mode ??
        'INTRADAY_ICT_SNIPER';
      const plugin = getStrategyPlugin(strategyMode);
      const strategyConfig: MaStrategyConfig = {
        ...plugin.defaultConfig,
        strategyMode,
        allowShort: true,
      };
      const [candles, derivatives] = await Promise.all([
        deps.fetchCandles(symbol, timeframe, 600),
        deps.fetchDerivatives ? deps.fetchDerivatives(symbol).catch(() => null) : Promise.resolve(null),
      ]);
      const snap = buildStrategyChecklistSnapshot({
        symbol,
        timeframe,
        candles,
        strategyConfig,
        derivatives,
      });
      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${symbol} ${timeframe} [${plugin.shortName}] ${snap.actionability === 'ACTIONABLE' ? `可执行 ${snap.direction} · ${snap.signalKind} (${snap.score}分)` : `${snap.actionability} (${snap.direction})`} · ${snap.checklist.filter((c) => c.status === 'PASS').length}/${snap.checklist.length} 项通过`,
        data: { ...snap, strategyName: plugin.shortName },
      };
    }

    case 'get_portfolio_and_ticket_draft': {
      const includeOpenOrders = args.includeOpenOrders !== false;
      const diag = computePortfolioDiagnostics(ambient);
      if (!ambient) {
        return {
          ok: true,
          toolName,
          tier: 1,
          summary: '当前会话未附带前端账户快照（默认演示/MCP 无状态上下文）',
          data: {
            workspaceMode: 'PAPER',
            totalEquityUsd: 0,
            availableCashUsd: 0,
            futuresCashUsd: 0,
            totalEffectiveLeverage: 0,
            positions: [],
            openOrders: [],
            ticketDraft: null,
          },
        };
      }
      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${ambient.workspaceMode === 'LIVE' ? '实盘' : '模拟'}账户权益 $${ambient.portfolio.totalEquityUsd.toFixed(2)} · 总杠杆 ${diag.totalEffectiveLeverage}x · 持仓 ${ambient.portfolio.positions.length} · 挂单 ${ambient.portfolio.openOrders.length}`,
        data: {
          ...diag,
          openOrders: includeOpenOrders ? ambient.portfolio.openOrders : [],
          ticketDraft: ambient.ticketDraft ?? null,
        },
      };
    }

    case 'simulate_order_plan': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const side = args.side as 'BUY' | 'SELL';
      const entryPrice = Number(args.entryPrice);
      const stopLossPrice = Number(args.stopLossPrice);
      const tp1Price = Number(args.tp1Price);
      const tp2Price = args.tp2Price ? Number(args.tp2Price) : tp1Price;
      const riskBudgetPct = Number(args.riskBudgetPct ?? 0.5);
      const leverage = Number(args.leverage ?? 1);
      const sim = await runTradePlanSimulation({
        symbol,
        side,
        entryPrice,
        stopLossPrice,
        tp1Price,
        tp2Price,
        riskBudgetPct,
        leverage,
        marketTypeOverride: args.marketType as 'SPOT' | 'FUTURES' | undefined,
        ambient,
        riskConfig: deps.riskConfig,
      });
      return {
        ok: sim.ok,
        toolName,
        tier: 1,
        summary: sim.summary,
        data: sim.data,
      };
    }

    // ── TIER 2: Workbench UI Collaboration (Returns Structured UI Directive) ─
    case 'ui_project_plan_on_chart': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const timeframe = (args.timeframe as Timeframe) || ambient?.activeTimeframe || '15m';
      const direction = args.direction as 'LONG' | 'SHORT';
      const entryPrice = Number(args.entryPrice);
      const stopLossPrice = Number(args.stopLossPrice);
      const tp1Price = Number(args.tp1Price);
      const tp2Price = args.tp2Price ? Number(args.tp2Price) : tp1Price;
      const tp1Source = args.tp1Source as TargetDerivationKind | undefined;
      const tp2Source = args.tp2Source as TargetDerivationKind | undefined;

      const invalidProjectionGeo =
        (direction === 'LONG' && (stopLossPrice >= entryPrice || tp1Price <= entryPrice || tp2Price < tp1Price)) ||
        (direction === 'SHORT' && (stopLossPrice <= entryPrice || tp1Price >= entryPrice || tp2Price > tp1Price));
      if (invalidProjectionGeo) {
        return {
          ok: false,
          toolName,
          tier: 2,
          summary: `投影拦截：${direction === 'LONG' ? '做多要求 止损 < 入场 < TP1 ≤ TP2' : '做空要求 TP2 ≤ TP1 < 入场 < 止损'}`,
          data: {
            error: 'INVALID_PROJECTION_GEOMETRY',
            direction,
            entryPrice,
            stopLossPrice,
            tp1Price,
            tp2Price,
          },
        };
      }

      const riskDist = Math.max(1e-8, Math.abs(entryPrice - stopLossPrice));
      const tp1R = Math.abs(tp1Price - entryPrice) / riskDist;
      const tp2R = Math.abs(tp2Price - entryPrice) / riskDist;
      const blendedRr = Number((0.5 * tp1R + 0.5 * tp2R).toFixed(2));

      const uiDirective: AgentUiDirective = {
        type: 'PROJECT_PLAN_ON_CHART',
        payload: {
          symbol,
          timeframe,
          direction,
          title: String(args.title),
          entryPrice,
          stopLossPrice,
          tp1Price,
          tp2Price,
          tp1Source,
          tp2Source,
          targetPrice: tp2Price,
          riskRewardRatio: blendedRr,
          entryMode:
            (args.entryMode as 'DIRECT' | 'PULLBACK_LIMIT' | 'MOMENTUM_BREAKOUT') ??
            'PULLBACK_LIMIT',
          tag: args.tag ? String(args.tag) : `AI 决策投影 · ${blendedRr}R`,
        },
      };

      return {
        ok: true,
        toolName,
        tier: 2,
        summary: `已生成主图投影指令：${symbol} ${direction === 'LONG' ? '多头' : '空头'} @ ${entryPrice} (综合 ${blendedRr}R)`,
        data: { projected: true, ...uiDirective.payload },
        uiDirective,
      };
    }

    case 'ui_prefill_order_ticket': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const side = args.side as 'BUY' | 'SELL';
      const limitPrice = Number(args.limitPrice);
      const stopLossPrice = Number(args.stopLossPrice);
      const takeProfitPrice = Number(args.takeProfitPrice);
      const takeProfit2Price = args.takeProfit2Price ? Number(args.takeProfit2Price) : undefined;
      const actionability = args.actionability as RadarSignalActionability | undefined;

      if (actionability === 'WATCH_ONLY' || actionability === 'NO_TRADE') {
        return {
          ok: false,
          toolName,
          tier: 2,
          summary: `预填拦截：${actionability} 状态禁止预填订单，请仅作观察提醒`,
          data: { error: 'NON_ACTIONABLE_SIGNAL_BLOCKED', actionability },
        };
      }

      // Hard directional guard so Agent never prefills inverted SL/TP
      if (
        (side === 'BUY' && (stopLossPrice >= limitPrice || takeProfitPrice <= limitPrice)) ||
        (side === 'SELL' && (stopLossPrice <= limitPrice || takeProfitPrice >= limitPrice))
      ) {
        return {
          ok: false,
          toolName,
          tier: 2,
          summary: '预填拦截：止盈止损方向与买卖方向冲突，已阻止写入下单台',
          data: { error: 'INVALID_TP_SL_GEOMETRY' },
        };
      }

      const uiDirective: AgentUiDirective = {
        type: 'PREFILL_ORDER_TICKET',
        payload: {
          symbol,
          timeframe: (args.timeframe as Timeframe | undefined) ?? ambient?.activeTimeframe,
          side,
          orderType: (args.orderType as 'LIMIT' | 'MARKET') ?? 'LIMIT',
          limitPrice,
          stopLossPrice,
          takeProfitPrice,
          takeProfit2Price,
          leverage: Number(args.leverage ?? 1),
          riskBudgetPct: Number(args.riskBudgetPct ?? 0.5),
          actionability: actionability ?? 'ACTIONABLE',
          reason: String(args.reason),
        },
      };

      return {
        ok: true,
        toolName,
        tier: 2,
        summary: `已预填下单台（等待人工复核提交）：${side} ${symbol} @ ${limitPrice} · 止损 ${stopLossPrice} · TP1 ${takeProfitPrice}`,
        data: { prefilled: true, autoSubmitted: false, ...uiDirective.payload },
        uiDirective,
      };
    }

    case 'ui_switch_active_strategy': {
      const strategyMode = args.strategyMode as StrategyMode;
      const plugin = getStrategyPlugin(strategyMode);
      const uiDirective: AgentUiDirective = {
        type: 'SWITCH_ACTIVE_STRATEGY',
        payload: {
          strategyMode,
          timeframe: (args.timeframe as Timeframe | undefined) ?? ambient?.activeTimeframe,
          fastPeriod: args.fastPeriod ? Number(args.fastPeriod) : undefined,
          slowPeriod: args.slowPeriod ? Number(args.slowPeriod) : undefined,
          reason: String(args.reason),
        },
      };

      return {
        ok: true,
        toolName,
        tier: 2,
        summary: `已切换当前生效策略为「${plugin.shortName}」`,
        data: { switched: true, strategyName: plugin.shortName, ...uiDirective.payload },
        uiDirective,
      };
    }

    case 'ui_create_smart_alert': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const targetPrice = Number(args.targetPrice);
      const condition = args.condition as 'ABOVE' | 'BELOW';
      const requireReversalConfirm = Boolean(args.requireReversalConfirm);

      const uiDirective: AgentUiDirective = {
        type: 'CREATE_SMART_ALERT',
        payload: {
          symbol,
          targetPrice,
          condition,
          label: String(args.label),
          requireReversalConfirm,
        },
      };

      return {
        ok: true,
        toolName,
        tier: 2,
        summary: `已创建智能提醒：${symbol} ${condition === 'ABOVE' ? '上穿' : '下穿'} ${targetPrice}${requireReversalConfirm ? '（需收针/托单确认）' : ''}`,
        data: { created: true, ...uiDirective.payload },
        uiDirective,
      };
    }

    // ── TIER 3: High-Risk Execution (PreToolUse Gate + Human Approval) ─────
    case 'exchange_cancel_open_order': {
      const orderId = String(args.orderId);
      const symbol = String(args.symbol).toUpperCase();
      const exchangeOrderId = args.exchangeOrderId ? String(args.exchangeOrderId) : undefined;
      const reason = String(args.reason);

      if (!deps.approvalGranted) {
        const approvalRequest: AgentApprovalRequest = {
          approvalId: `apr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          toolName: 'exchange_cancel_open_order',
          title: `人工审批：撤销 ${symbol} 挂单`,
          summary: `Agent 请求撤销 ${symbol} 挂单 #${orderId}。理由：${reason}`,
          riskNotice:
            'Tier-3 高危交易权限已拦截自动执行。请您核对订单号与原因后点击「批准撤单」，或点击「拒绝」。',
          args: {
            orderId,
            symbol,
            exchangeOrderId,
            reason,
          },
        };
        return {
          ok: false,
          toolName,
          tier: 3,
          summary: `⏸ 等待人工审批：撤销 ${symbol} 挂单 #${orderId}`,
          data: {
            status: 'APPROVAL_REQUIRED',
            approvalRequest,
          },
          approvalRequest,
        };
      }

      if (!deps.cancelExchangeOrder) {
        return {
          ok: false,
          toolName,
          tier: 3,
          summary: '当前环境未挂载实盘撤单通道，请在终端委托单栏手动撤单。',
          data: { status: 'UNAVAILABLE', orderId, symbol },
        };
      }

      const execRes = await deps.cancelExchangeOrder({
        orderId,
        symbol,
        exchangeOrderId,
        reason,
      });
      return {
        ok: execRes.ok,
        toolName,
        tier: 3,
        summary: execRes.ok
          ? `✅ 已批准并撤销 ${symbol} 挂单 #${orderId}`
          : `撤单失败：${execRes.message}`,
        data: {
          status: execRes.ok ? 'CANCELED' : 'FAILED',
          orderId,
          symbol,
          message: execRes.message,
        },
      };
    }
  }
}
