import { evaluateDerivativesAndNewsOverlay } from '../derivativesOverlay.ts';
import { analyzeIctPriceAction } from '../ict.ts';
import { calculateATR, calculateEMA, calculateRSI } from '../indicators.ts';
import { getSymbolMeta } from '../marketGenerator.ts';
import { computeExecutableOrderPlan } from '../orderSizing.ts';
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
  RiskConfig,
  StrategyMode,
  SymbolId,
  Timeframe,
  UnifiedSentimentFeedPayload,
} from '../types.ts';
import { computeVisibleVolumeProfile } from '../volumeProfile.ts';
import { QUANT_TOOL_DEFINITIONS, type QuantToolName } from './schemas.ts';
import type {
  AgentApprovalRequest,
  AgentUiDirective,
  AmbientWorkspaceContext,
} from './types.ts';

export interface QuantToolExecutionDeps {
  ambientContext?: AmbientWorkspaceContext | null;
  riskConfig?: RiskConfig;
  fetchCandles: (symbol: SymbolId, timeframe: Timeframe, limit?: number) => Promise<Candle[]>;
  fetchDerivatives?: (symbol: SymbolId) => Promise<DerivativesSentimentSnapshot | null>;
  fetchSentiment?: (symbol: SymbolId) => Promise<UnifiedSentimentFeedPayload | null>;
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
    // ── TIER 1: Read-Only Perception & Calculation ─────────────────────────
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
          vetoShort: overlay.vetoShort,
          vetoChaseLong: overlay.vetoChaseLong,
          pauseShortTermLimits: overlay.pauseShortTermLimits,
          sizeMultiplier: overlay.sizeMultiplier,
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
      });
      const best = bench.bestRow;
      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${symbol} ${timeframe} 5套策略赛马完成 (${bench.barsEvaluated}根) · 最优: ${best?.shortName ?? '无'} (胜率 ${best?.winRatePct ?? 0}% · PF ${best?.profitFactor ?? 0})`,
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
        summary: `${symbol} ${timeframe} [${plugin.shortName}] ${snap.signalFired ? `已触发 ${snap.signalKind} (${snap.score}分)` : '观望等待'} · ${snap.checklist.filter((c) => c.status === 'PASS').length}/${snap.checklist.length} 项通过`,
        data: { ...snap, strategyName: plugin.shortName },
      };
    }

    case 'get_portfolio_and_ticket_draft': {
      const includeOpenOrders = args.includeOpenOrders !== false;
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
        summary: `${ambient.workspaceMode === 'LIVE' ? '实盘' : '模拟'}账户权益 $${ambient.portfolio.totalEquityUsd.toFixed(2)} · 持仓 ${ambient.portfolio.positions.length} · 挂单 ${ambient.portfolio.openOrders.length}`,
        data: {
          workspaceMode: ambient.workspaceMode,
          executionMode: ambient.executionMode,
          totalEquityUsd: ambient.portfolio.totalEquityUsd,
          availableCashUsd: ambient.portfolio.availableCashUsd,
          futuresCashUsd: ambient.portfolio.futuresCashUsd,
          positions: ambient.portfolio.positions,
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
      const meta = getSymbolMeta(symbol);
      const marketType =
        (args.marketType as 'SPOT' | 'FUTURES' | undefined) ??
        (side === 'SELL' || leverage > 1 ? 'FUTURES' : 'SPOT');

      // Validate directional geometry first
      const stopDist = side === 'BUY' ? entryPrice - stopLossPrice : stopLossPrice - entryPrice;
      const tp1Dist = side === 'BUY' ? tp1Price - entryPrice : entryPrice - tp1Price;
      const tp2Dist = side === 'BUY' ? tp2Price - entryPrice : entryPrice - tp2Price;

      if (stopDist <= 0 || tp1Dist <= 0) {
        return {
          ok: false,
          toolName,
          tier: 1,
          summary: `价位方向矛盾: ${side === 'BUY' ? '做多要求 止损 < 入场 < 止盈' : '做空要求 止盈 < 入场 < 止损'}`,
          data: {
            validGeometry: false,
            error: 'INVALID_TP_SL_GEOMETRY',
            side,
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

      const equityUsd = ambient?.portfolio.totalEquityUsd && ambient.portfolio.totalEquityUsd > 0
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
        maxOrderNotionalUsd: deps.riskConfig?.maxOrderNotionalUsdt ?? DEFAULT_RISK_CONFIG.maxOrderNotionalUsdt,
      });

      const exactRiskLossUsd = Number((plan.quantity * stopDist).toFixed(2));
      const exactTp1ProfitUsd = Number((plan.quantity * 0.5 * tp1Dist).toFixed(2));
      const exactTp2ProfitUsd = Number((plan.quantity * 0.5 * Math.max(tp1Dist, tp2Dist)).toFixed(2));
      const totalBlendedProfitUsd = Number((exactTp1ProfitUsd + exactTp2ProfitUsd).toFixed(2));

      const riskCfg = deps.riskConfig ?? DEFAULT_RISK_CONFIG;
      const defaultExchange = meta.assetClass === 'CRYPTO' ? 'binance' : 'alpaca';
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
        stopLossPrice: p.side === 'LONG' ? p.avgEntryPrice * 0.96 : p.avgEntryPrice * 1.04,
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

      const rrWarning =
        tp1Rr < 1.0
          ? `警告：TP1 盈亏比仅 ${tp1Rr}R (< 1.0R)，第一止盈空间偏窄，建议下移入场位或调整目标。`
          : null;

      return {
        ok: true,
        toolName,
        tier: 1,
        summary: `${symbol} ${side === 'BUY' ? '做多' : '做空'} 预演: 数量 ${plan.quantity} · 止损 -$${exactRiskLossUsd} (${riskBudgetPct}%) · 50/50综合 ${blendedRr}R · 风控${riskCheck.approved ? '通过' : '拦截'}`,
        data: {
          symbol,
          side,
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

    // ── TIER 2: Workbench UI Collaboration (Returns Structured UI Directive) ─
    case 'ui_project_plan_on_chart': {
      const symbol = String(args.symbol || ambient?.activeSymbol || 'BTC/USDT').toUpperCase();
      const timeframe = (args.timeframe as Timeframe) || ambient?.activeTimeframe || '15m';
      const direction = args.direction as 'LONG' | 'SHORT';
      const entryPrice = Number(args.entryPrice);
      const stopLossPrice = Number(args.stopLossPrice);
      const tp1Price = Number(args.tp1Price);
      const tp2Price = args.tp2Price ? Number(args.tp2Price) : tp1Price;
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
          targetPrice: tp2Price,
          riskRewardRatio: blendedRr,
          entryMode:
            (args.entryMode as 'DIRECT' | 'PULLBACK_LIMIT' | 'MOMENTUM_BREAKOUT') ??
            'PULLBACK_LIMIT',
          tag: args.tag ? String(args.tag) : `Agent 投影 · ${blendedRr}R`,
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
