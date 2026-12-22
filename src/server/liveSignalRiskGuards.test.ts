import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildLiveScenarioDecision,
  selectExecutableRadarSignal,
  validateExecutableRadarSignal,
  validateTicketPrefillAndSubmit,
} from '../quant/scenarioDecision.ts';
import {
  analyzeIctPriceAction,
  filterFreshIctFvgs,
  filterFreshIctOrderBlocks,
  isFreshIctFvg,
  isFreshIctOrderBlock,
} from '../quant/ict.ts';
import {
  buildAddPositionPlan,
  computeCompositeOpportunityScore,
  evaluateSymbolRadar,
  resolveFreshIctZones,
} from '../quant/radarEngine.ts';
import { DEFAULT_MA_STRATEGY } from '../quant/backtest.ts';
import { evaluateOpportunityQuality } from '../quant/opportunityLifecycle.ts';
import {
  checkStopLossReentryGuard,
  computeAuthoritativePlanTotalRiskUsd,
  executeUnifiedOrder,
  fetchVenueSymbolTrades,
  markOrderPlanStoppedOut,
  reconcileConfirmedStopLossFills,
} from './liveExecution.ts';
import { listOrderPlans, upsertOrderPlan } from './orderPlanStore.ts';
import {
  buildStrictReviewFillsFromSyncedTrades,
  buildVerifiedRealPriceMap,
  isConditionalProtectiveOrder,
  reconcilePlansAgainstExchange,
  resolveOrderTriggerDistance,
  selectCancelableStaleEntryOrders,
} from '../quant/orderLifecycle.ts';
import {
  createTradeProvenanceRecord,
  matchProvenanceForOrder,
} from '../quant/provenance.ts';
import { DEFAULT_RISK_CONFIG } from '../quant/risk.ts';
import type {
  Candle,
  IctAnalysisResult,
  IctFvgZone,
  IctOrderBlock,
  PositionTradeFill,
  ProvenanceHealthReport,
  RadarSignalItem,
  RiskConfig,
} from '../quant/types.ts';

function makeCandles(count: number, startPrice: number, step: number, startSec = 1_766_000_000, stepSec = 900): Candle[] {
  const out: Candle[] = [];
  let px = startPrice;
  for (let i = 0; i < count; i++) {
    const open = px;
    const close = Math.max(1, px + step);
    out.push({
      time: startSec + i * stepSec,
      open,
      high: Math.max(open, close) * 1.002,
      low: Math.min(open, close) * 0.998,
      close,
      volume: 1200 + i * 5,
    });
    px = close;
  }
  return out;
}

describe('Regression Suite — Live Signal Validation, Radar Freshness, Server Plan Risk & Strict Reconciliation', () => {
  // =========================================================================
  // 1. Scenario Decision & Market Isolation (Fix #1)
  // =========================================================================
  describe('1. Scenario Decision & Strict Market/Signal Validation', () => {
    const nowSec = 1_766_100_000;
    const candles = makeCandles(40, 46000, 6.5, nowSec - 40 * 900, 900);

    it('alert-only (ANOMALY_MOVE) at 46256.6 NEVER fabricates a 46349.113 LONG plan or -2%/+6% geometry', () => {
      const anomalyOnly: RadarSignalItem = {
        id: 'radar-anomaly-BTC-15m',
        symbol: 'BTC/USDT',
        symbolName: 'BTC/USDT',
        timeframe: '15m',
        kind: 'ANOMALY_MOVE',
        actionability: 'WATCH_ONLY',
        severity: 'MEDIUM',
        score: 55,
        timestamp: nowSec - 30,
        currentPrice: 46256.6,
        precision: 2,
        currency: 'USDT',
        change24hPct: 1.2,
        recentMovePct: 0.9,
        volumeSpikeRatio: 1.8,
        rsi14: 56,
        headline: 'BTC/USDT 放量异动',
        summary: '仅异动提示，无开仓计划',
        reasons: ['放量异动'],
        actionLabel: '仅观察',
      };

      const decision = buildLiveScenarioDecision({
        venueId: 'binance',
        symbol: 'BTC/USDT',
        marketType: 'SPOT',
        chartTimeframe: '15m',
        holdingIntent: 'INTRADAY',
        style: 'LEFT_PROBE',
        candles,
        currentPrice: 46256.6,
        quoteUpdatedAtSec: nowSec - 10,
        nowSec,
        hasOpenPosition: false,
        signals: [anomalyOnly],
      });

      assert.equal(decision.status, 'OBSERVE_ONLY');
      assert.equal(decision.hasExecutablePlan, false);
      assert.equal(decision.canPrefillNewEntry, false);
      assert.equal(decision.canCreateEntryAlert, false);
      assert.equal(decision.canProjectOnChart, false);
      assert.equal(decision.direction, null);
      assert.equal(decision.plan, null);
      assert.equal(decision.sourceSignalId, null);
      // Confirm no fabricated 46349.113 / -2% / +6% values leaked anywhere
      assert.ok(!decision.oneLineConclusion.includes('46349'));
      assert.ok(!decision.actionHeadline.includes('46349'));
    });

    it('empty list, WATCH_ONLY, NO_TRADE, REDUCE_RISK, expired, invalidated, stale quote, and wrong timeframe all yield OBSERVE_ONLY', () => {
      // Empty list
      const emptyDec = buildLiveScenarioDecision({
        venueId: 'binance',
        symbol: 'BTC/USDT:PERP',
        marketType: 'FUTURES',
        chartTimeframe: '15m',
        holdingIntent: 'INTRADAY',
        style: 'LEFT_PROBE',
        candles,
        currentPrice: 46256.6,
        quoteUpdatedAtSec: nowSec - 15,
        nowSec,
        hasOpenPosition: false,
        signals: [],
      });
      assert.equal(emptyDec.status, 'OBSERVE_ONLY');
      assert.equal(emptyDec.plan, null);
      assert.equal(emptyDec.canPrefillNewEntry, false);

      const baseActionable: RadarSignalItem = {
        id: 'sig-long-1',
        symbol: 'BTC/USDT:PERP',
        symbolName: 'BTC/USDT:PERP',
        timeframe: '15m',
        kind: 'LONG_OPPORTUNITY',
        actionability: 'ACTIONABLE',
        signalDirection: 'LONG',
        severity: 'HIGH',
        score: 82,
        timestamp: nowSec - 60,
        currentPrice: 46256.6,
        precision: 2,
        currency: 'USDT',
        change24hPct: 2.1,
        recentMovePct: 0.6,
        volumeSpikeRatio: 1.5,
        rsi14: 58,
        headline: 'BTC 永续多头回调',
        summary: '结构完好',
        reasons: ['EMA 多头排列'],
        actionLabel: '预填回调单',
        tradeSetup: {
          direction: 'BUY',
          entryPrice: 46100,
          stopLossPrice: 45800,
          targetPrice: 47000,
          tp1Price: 46700,
          tp2Price: 47000,
          riskRewardRatio: 2.0,
          entryMode: 'PULLBACK_LIMIT',
          validForBars: 6,
          cancelIfPriceExceeds: 46600,
        },
      };

      // WATCH_ONLY
      assert.equal(
        buildLiveScenarioDecision({
          venueId: 'binance',
          symbol: 'BTC/USDT:PERP',
          marketType: 'FUTURES',
          chartTimeframe: '15m',
          holdingIntent: 'INTRADAY',
          style: 'LEFT_PROBE',
          candles,
          currentPrice: 46256.6,
          quoteUpdatedAtSec: nowSec - 15,
          nowSec,
          hasOpenPosition: false,
          signals: [{ ...baseActionable, actionability: 'WATCH_ONLY' }],
        }).hasExecutablePlan,
        false
      );

      // NO_TRADE
      assert.equal(
        buildLiveScenarioDecision({
          venueId: 'binance',
          symbol: 'BTC/USDT:PERP',
          marketType: 'FUTURES',
          chartTimeframe: '15m',
          holdingIntent: 'INTRADAY',
          style: 'LEFT_PROBE',
          candles,
          currentPrice: 46256.6,
          quoteUpdatedAtSec: nowSec - 15,
          nowSec,
          hasOpenPosition: false,
          signals: [{ ...baseActionable, actionability: 'NO_TRADE' }],
        }).hasExecutablePlan,
        false
      );

      // REDUCE_RISK (position-management only, not new entry)
      const reduceDec = buildLiveScenarioDecision({
        venueId: 'binance',
        symbol: 'BTC/USDT:PERP',
        marketType: 'FUTURES',
        chartTimeframe: '15m',
        holdingIntent: 'INTRADAY',
        style: 'LEFT_PROBE',
        candles,
        currentPrice: 46256.6,
        quoteUpdatedAtSec: nowSec - 15,
        nowSec,
        hasOpenPosition: true,
        signals: [{ ...baseActionable, kind: 'REDUCE_RISK', actionability: 'HOLDING_MANAGEMENT' }],
      });
      assert.equal(reduceDec.hasExecutablePlan, false);
      assert.equal(reduceDec.allowExitAndProtection, true);

      // Expired signal (validForBars=6 on 15m -> 5400s, timestamp older by 7200s)
      assert.equal(
        validateExecutableRadarSignal(
          { ...baseActionable, timestamp: nowSec - 7200 },
          {
            venueId: 'binance',
            symbol: 'BTC/USDT:PERP',
            marketType: 'FUTURES',
            chartTimeframe: '15m',
            currentPrice: 46256.6,
            nowSec,
          }
        ).executable,
        false
      );

      // Invalidated signal (currentPrice > cancelIfPriceExceeds 46600)
      assert.equal(
        validateExecutableRadarSignal(baseActionable, {
          venueId: 'binance',
          symbol: 'BTC/USDT:PERP',
          marketType: 'FUTURES',
          chartTimeframe: '15m',
          currentPrice: 46750,
          nowSec,
        }).executable,
        false
      );

      // Wrong timeframe (1h signal on 15m chart — no cross-timeframe fabrication)
      assert.equal(
        validateExecutableRadarSignal(
          { ...baseActionable, timeframe: '1h' },
          {
            venueId: 'binance',
            symbol: 'BTC/USDT:PERP',
            marketType: 'FUTURES',
            chartTimeframe: '15m',
            currentPrice: 46256.6,
            nowSec,
          }
        ).executable,
        false
      );

      // stopHuntRisk signal is strictly rejected by validator (WATCH_ONLY until reclaim confirmation)
      const stopHuntCheck = validateExecutableRadarSignal(
        {
          ...baseActionable,
          tradeSetup: {
            ...baseActionable.tradeSetup!,
            mtfConstraint: {
              higherTimeframe: '1h',
              higherBias: 'BULLISH',
              higherPremiumPct: 78,
              anchorBasis: '1h 多OB',
              anchorPrice: 45900,
              scorePenalty: 14,
              stopHuntRisk: true,
              warning: '扫损风险',
            },
          },
        },
        {
          venueId: 'binance',
          symbol: 'BTC/USDT:PERP',
          marketType: 'FUTURES',
          chartTimeframe: '15m',
          currentPrice: 46256.6,
          nowSec,
        }
      );
      assert.equal(stopHuntCheck.executable, false);
      assert.equal(stopHuntCheck.reasonCode, 'STOP_HUNT_RISK');

      // Stale quote timestamp is preserved (NOT fabricated fresh) and blocks new entry
      // On 15m (tfSec=900), maxStaleAgeSec = 2250s -> 3600s old quote is definitively stale
      const staleQuoteTs = nowSec - 3600;
      const staleDec = buildLiveScenarioDecision({
        venueId: 'binance',
        symbol: 'BTC/USDT:PERP',
        marketType: 'FUTURES',
        chartTimeframe: '15m',
        holdingIntent: 'INTRADAY',
        style: 'LEFT_PROBE',
        candles,
        currentPrice: 46256.6,
        quoteUpdatedAtSec: staleQuoteTs,
        nowSec,
        hasOpenPosition: false,
        signals: [baseActionable],
      });
      assert.equal(staleDec.status, 'OBSERVE_ONLY');
      assert.equal(staleDec.observeReasonCode, 'STALE_DATA');
      assert.equal(staleDec.hasExecutablePlan, false);
      assert.equal(staleDec.marketTimeUtcSec, staleQuoteTs);

      // Filters first: skips leading ANOMALY_MOVE and selects valid second signal
      const picked = selectExecutableRadarSignal(
        [
          {
            ...baseActionable,
            id: 'first-anomaly',
            kind: 'ANOMALY_MOVE',
            actionability: 'WATCH_ONLY',
            tradeSetup: undefined,
          },
          baseActionable,
        ],
        {
          venueId: 'binance',
          symbol: 'BTC/USDT:PERP',
          marketType: 'FUTURES',
          chartTimeframe: '15m',
          currentPrice: 46256.6,
          nowSec,
        }
      );
      assert.equal(picked.signal?.id, 'sig-long-1');
    });

    it('forbids Spot strategy prices from leaking into Perpetual execution, while preserving independent manual ideas and exits', () => {
      const spotSignal: RadarSignalItem = {
        id: 'spot-sig-1',
        symbol: 'BTC/USDT',
        symbolName: 'BTC/USDT',
        timeframe: '15m',
        kind: 'LONG_OPPORTUNITY',
        actionability: 'ACTIONABLE',
        signalDirection: 'LONG',
        severity: 'HIGH',
        score: 80,
        timestamp: nowSec - 30,
        currentPrice: 46256.6,
        precision: 2,
        currency: 'USDT',
        change24hPct: 1.5,
        recentMovePct: 0.4,
        volumeSpikeRatio: 1.3,
        rsi14: 54,
        headline: 'BTC 现货买点',
        summary: '现货策略',
        reasons: ['现货支撑'],
        actionLabel: '预填现货买单',
        tradeSetup: {
          direction: 'BUY',
          entryPrice: 46100,
          stopLossPrice: 45800,
          targetPrice: 47000,
          tp1Price: 46700,
          riskRewardRatio: 2.0,
          entryMode: 'PULLBACK_LIMIT',
        },
      };

      // Spot signal rejected on FUTURES execution market
      const spotOnPerp = validateExecutableRadarSignal(spotSignal, {
        venueId: 'binance',
        symbol: 'BTC/USDT',
        marketType: 'FUTURES',
        chartTimeframe: '15m',
        currentPrice: 46256.6,
        nowSec,
      });
      assert.equal(spotOnPerp.executable, false);
      assert.equal(spotOnPerp.reasonCode, 'MARKET_MISMATCH');

      // Ticket prefill/submit guard rejects Spot -> Futures pass-through
      const crossMarketTicket = validateTicketPrefillAndSubmit({
        intent: 'RADAR_PREFILL',
        sourceSymbol: 'BTC/USDT',
        sourceMarketType: 'SPOT',
        sourceVenueId: 'binance',
        targetSymbol: 'BTC/USDT:PERP',
        targetMarketType: 'FUTURES',
        targetVenueId: 'binance',
      });
      assert.equal(crossMarketTicket.ok, false);

      // Observe-only decision blocks system-plan prefill, but permits independent manual idea & exit/protection
      const observeDecision = buildLiveScenarioDecision({
        venueId: 'binance',
        symbol: 'BTC/USDT:PERP',
        marketType: 'FUTURES',
        chartTimeframe: '15m',
        holdingIntent: 'INTRADAY',
        style: 'LEFT_PROBE',
        candles,
        currentPrice: 46256.6,
        quoteUpdatedAtSec: nowSec - 10,
        nowSec,
        hasOpenPosition: true,
        signals: [],
      });

      assert.equal(
        validateTicketPrefillAndSubmit({
          intent: 'SCENARIO_PLAN',
          sourceSymbol: 'BTC/USDT:PERP',
          sourceMarketType: 'FUTURES',
          sourceVenueId: 'binance',
          targetSymbol: 'BTC/USDT:PERP',
          targetMarketType: 'FUTURES',
          targetVenueId: 'binance',
          decision: observeDecision,
        }).ok,
        false
      );

      assert.equal(
        validateTicketPrefillAndSubmit({
          intent: 'INDEPENDENT_MANUAL_IDEA',
          sourceSymbol: 'BTC/USDT:PERP',
          sourceMarketType: 'FUTURES',
          sourceVenueId: 'binance',
          targetSymbol: 'BTC/USDT:PERP',
          targetMarketType: 'FUTURES',
          targetVenueId: 'binance',
          decision: observeDecision,
        }).ok,
        true
      );

      assert.equal(
        validateTicketPrefillAndSubmit({
          intent: 'EXIT_OR_PROTECTION',
          sourceSymbol: 'BTC/USDT:PERP',
          sourceMarketType: 'FUTURES',
          sourceVenueId: 'binance',
          targetSymbol: 'BTC/USDT:PERP',
          targetMarketType: 'FUTURES',
          targetVenueId: 'binance',
          decision: observeDecision,
        }).ok,
        true
      );
    });
  });

  // =========================================================================
  // 2. Radar Engine Freshness, stopHuntRisk, 0.35% Proximity & Small Sample (Fix #2)
  // =========================================================================
  describe('2. Radar Engine OB/FVG Freshness & Risk Discipline', () => {
    it('excludes consumed (consumedIndex passed), non-departed, and mitigated OBs & FVGs in BOTH LONG and SHORT directions', () => {
      const currentIndex = 60;
      const obs: IctOrderBlock[] = [
        // Consumed bullish OB (consumedIndex 48 < 60) -> MUST NOT be reused
        {
          id: 'OB-B-consumed',
          direction: 'BULLISH',
          index: 30,
          time: 1_766_000_000,
          high: 99.0,
          low: 98.0,
          midpoint: 98.5,
          mitigated: false,
          mitigatedIndex: null,
          hasDeparted: true,
          firstTouchedIndex: 47,
          consumedIndex: 48,
          triggerType: 'BOS',
        },
        // Non-departed bullish OB -> MUST be excluded
        {
          id: 'OB-B-nodepart',
          direction: 'BULLISH',
          index: 55,
          time: 1_766_020_000,
          high: 99.2,
          low: 98.4,
          midpoint: 98.8,
          mitigated: false,
          mitigatedIndex: null,
          hasDeparted: false,
          firstTouchedIndex: null,
          consumedIndex: null,
          triggerType: 'BOS',
        },
        // Fresh bullish OB -> ALLOWED
        {
          id: 'OB-B-fresh',
          direction: 'BULLISH',
          index: 40,
          time: 1_766_010_000,
          high: 97.5,
          low: 96.5,
          midpoint: 97.0,
          mitigated: false,
          mitigatedIndex: null,
          hasDeparted: true,
          firstTouchedIndex: null,
          consumedIndex: null,
          triggerType: 'BOS',
        },
        // Consumed bearish OB (consumedIndex 50 < 60) -> MUST NOT be reused
        {
          id: 'OB-S-consumed',
          direction: 'BEARISH',
          index: 32,
          time: 1_766_002_000,
          high: 103.0,
          low: 102.0,
          midpoint: 102.5,
          mitigated: false,
          mitigatedIndex: null,
          hasDeparted: true,
          firstTouchedIndex: 49,
          consumedIndex: 50,
          triggerType: 'BOS',
        },
        // Mitigated bearish OB -> MUST be excluded
        {
          id: 'OB-S-mitigated',
          direction: 'BEARISH',
          index: 35,
          time: 1_766_005_000,
          high: 104.0,
          low: 103.2,
          midpoint: 103.6,
          mitigated: true,
          mitigatedIndex: 52,
          hasDeparted: true,
          firstTouchedIndex: 51,
          consumedIndex: null,
          triggerType: 'BOS',
        },
        // Fresh bearish OB -> ALLOWED
        {
          id: 'OB-S-fresh',
          direction: 'BEARISH',
          index: 42,
          time: 1_766_012_000,
          high: 105.0,
          low: 104.2,
          midpoint: 104.6,
          mitigated: false,
          mitigatedIndex: null,
          hasDeparted: true,
          firstTouchedIndex: null,
          consumedIndex: null,
          triggerType: 'BOS',
        },
      ];

      const fvgs: IctFvgZone[] = [
        {
          id: 'FVG-B-consumed',
          direction: 'BULLISH',
          startIndex: 28,
          time: 1_766_000_000,
          top: 99.1,
          bottom: 98.6,
          midpoint: 98.85,
          sizePct: 0.5,
          mitigated: false,
          mitigatedIndex: null,
          hasDeparted: true,
          firstTouchedIndex: 45,
          consumedIndex: 46,
        },
        {
          id: 'FVG-S-nodepart',
          direction: 'BEARISH',
          startIndex: 57,
          time: 1_766_022_000,
          top: 102.8,
          bottom: 102.2,
          midpoint: 102.5,
          sizePct: 0.6,
          mitigated: false,
          mitigatedIndex: null,
          hasDeparted: false,
          firstTouchedIndex: null,
          consumedIndex: null,
        },
        {
          id: 'FVG-S-fresh',
          direction: 'BEARISH',
          startIndex: 44,
          time: 1_766_014_000,
          top: 104.0,
          bottom: 103.5,
          midpoint: 103.75,
          sizePct: 0.5,
          mitigated: false,
          mitigatedIndex: null,
          hasDeparted: true,
          firstTouchedIndex: null,
          consumedIndex: null,
        },
      ];

      assert.equal(isFreshIctOrderBlock(obs[0], currentIndex), false);
      assert.equal(isFreshIctOrderBlock(obs[1], currentIndex), false);
      assert.equal(isFreshIctOrderBlock(obs[2], currentIndex), true);
      assert.equal(isFreshIctOrderBlock(obs[3], currentIndex), false);
      assert.equal(isFreshIctOrderBlock(obs[4], currentIndex), false);
      assert.equal(isFreshIctOrderBlock(obs[5], currentIndex), true);

      assert.equal(isFreshIctFvg(fvgs[0], currentIndex), false);
      assert.equal(isFreshIctFvg(fvgs[1], currentIndex), false);
      assert.equal(isFreshIctFvg(fvgs[2], currentIndex), true);

      const mockIct: IctAnalysisResult = {
        bias: 'BULLISH',
        swings: [],
        structureEvents: [],
        fvgs,
        orderBlocks: obs,
        liquiditySweeps: [],
        dealingRange: null,
        activeBullishFvgs: [fvgs[0]],
        activeBearishFvgs: [fvgs[1], fvgs[2]],
        activeBullishObs: [obs[0], obs[1], obs[2]],
        activeBearishObs: [obs[3], obs[5]],
      };

      const resolved = resolveFreshIctZones(mockIct, currentIndex);
      assert.deepEqual(
        resolved.freshBullishObs.map((o) => o.id),
        ['OB-B-fresh']
      );
      assert.deepEqual(
        resolved.freshBearishObs.map((o) => o.id),
        ['OB-S-fresh']
      );
      assert.deepEqual(resolved.freshBullishFvgs.map((f) => f.id), []);
      assert.deepEqual(
        resolved.freshBearishFvgs.map((f) => f.id),
        ['FVG-S-fresh']
      );

      // Verify buildAddPositionPlan ignores the consumed bullish OB at 99.0 and uses fresh OB at 97.5
      const addCandles = makeCandles(61, 95, 0.08);
      const addPlan = buildAddPositionPlan({
        symbol: 'NVDA/USDT:PERP',
        timeframe: '15m',
        candles: addCandles,
        currentPrice: 100,
        ict: mockIct,
        atr: 1.0,
      });
      assert.notEqual(addPlan.tiers[0].price, 99.0, 'Consumed OB at 99.0 must NOT be picked as pullback tier');
      assert.equal(addPlan.tiers[0].price, 97.5, 'Fresh bullish OB at 97.5 should be selected');

      // Also verify analyzeIctPriceAction populates fresh* subsets matching filterFreshIct*
      const realIct = analyzeIctPriceAction(addCandles);
      assert.deepEqual(
        realIct.freshBullishObs,
        filterFreshIctOrderBlocks(realIct.orderBlocks, addCandles.length - 1, 'BULLISH')
      );
      assert.deepEqual(
        realIct.freshBearishFvgs,
        filterFreshIctFvgs(realIct.fvgs, addCandles.length - 1, 'BEARISH')
      );
    });

    it('small sample (< 20 trades) receives zero highPfBonus and NEVER bypasses baseCap or hardMaxCap', () => {
      const smallSample = computeCompositeOpportunityScore({
        techScore: 68,
        benchmark: { winRatePct: 70, profitFactor: 4.5, totalTrades: 12 },
        entryDistancePct: 0.2,
        baseCap: 70,
      });
      assert.equal(smallSample.breakdown.highPfBonus, 0);
      assert.ok(smallSample.score <= 70, `Small sample score ${smallSample.score} must NOT bypass baseCap 70`);

      const smallSampleHardCap = computeCompositeOpportunityScore({
        techScore: 68,
        benchmark: { winRatePct: 80, profitFactor: 6.0, totalTrades: 8 },
        entryDistancePct: 0.1,
        baseCap: 74,
        hardMaxCap: 62,
      });
      assert.equal(smallSampleHardCap.breakdown.highPfBonus, 0);
      assert.ok(smallSampleHardCap.score <= 62);
    });

    it('stopHuntRisk forces WATCH_ONLY + MEDIUM + <=62 cap in evaluateSymbolRadar and rejects scenario execution until reclaim', () => {
      // Build a verified bullish trend structure where 1h LONG_OPPORTUNITY triggers PULLBACK_LIMIT
      // and 4h HTF EQ 50% anchor sits strictly below 1h stopLossPrice within 1.8% -> genuine stopHuntRisk=true
      const startTime = 1_700_000_000;
      const ltfCandles: Candle[] = [];
      for (let i = 0; i < 40; i++) {
        const t = i / 39;
        const close = 45000 + 1800 * t + Math.sin(i * 0.5) * 120;
        const open = i === 0 ? 45000 : ltfCandles[i - 1].close;
        ltfCandles.push({
          time: startTime + i * 3600,
          open,
          high: Math.max(open, close) + 140,
          low: Math.min(open, close) - 140,
          close,
          volume: 1200 + (i % 4) * 150,
        });
      }
      for (let i = 40; i < 55; i++) {
        const t = (i - 40) / 14;
        const close = 46800 - 1150 * t;
        const open = ltfCandles[i - 1].close;
        ltfCandles.push({
          time: startTime + i * 3600,
          open,
          high: Math.max(open, close) + 100,
          low: Math.min(open, close) - 110,
          close,
          volume: 1300,
        });
      }
      for (let i = 55; i < 80; i++) {
        const t = (i - 55) / 24;
        const close = 45650 + 1950 * t;
        const open = ltfCandles[i - 1].close;
        ltfCandles.push({
          time: startTime + i * 3600,
          open,
          high: Math.max(open, close) + 110,
          low: Math.min(open, close) - 80,
          close,
          volume: 1600,
        });
      }

      // 4h HTF in high premium with EQ 50% at ~45300 (strictly below 1h SL ~45403 and within 1.8%)
      const htfCandles: Candle[] = [];
      for (let i = 0; i < 60; i++) {
        const open = i === 0 ? 43000 : htfCandles[i - 1].close;
        const close = 43000 + (i / 59) * 4600;
        htfCandles.push({
          time: startTime + i * 14400,
          open,
          high: Math.max(open, close) + 60,
          low: Math.min(open, close) - 60,
          close,
          volume: 3000,
        });
      }

      const lastCandle = ltfCandles[ltfCandles.length - 1];
      const res = evaluateSymbolRadar({
        symbol: 'BTC/USDT:PERP',
        timeframe: '1h',
        candles: ltfCandles,
        higherTimeframe: '4h',
        higherTimeframeCandles: htfCandles,
        livePrice: lastCandle.close,
        change24hPct: 2.1,
        strategyConfig: DEFAULT_MA_STRATEGY,
        nowSec: lastCandle.time + 30,
      });

      const huntSig = res.signals.find((s) => s.kind === 'LONG_OPPORTUNITY');
      assert.ok(huntSig, 'Expected LONG_OPPORTUNITY signal to be emitted');
      assert.equal(huntSig.tradeSetup?.mtfConstraint?.stopHuntRisk, true, 'Expected genuine stopHuntRisk=true');
      assert.equal(huntSig.actionability, 'WATCH_ONLY', 'stopHuntRisk signal MUST be downgraded to WATCH_ONLY');
      assert.equal(huntSig.severity, 'MEDIUM', 'stopHuntRisk signal MUST cap severity to MEDIUM');
      assert.ok(huntSig.score <= 62, `stopHuntRisk score ${huntSig.score} MUST be capped <= 62`);
      assert.equal(huntSig.inStrikeZone, false, 'stopHuntRisk signal MUST NOT trigger inStrikeZone');

      const huntChecklistItem = huntSig.checklist?.find((c) => c.label.includes('扫损风险'));
      assert.ok(huntChecklistItem, 'Expected explicit stop-hunt WARN checklist item');
      assert.equal(huntChecklistItem.status, 'WARN');

      // Entry checklist on PULLBACK_LIMIT MUST remain WAIT (never PASS)
      const entryChecklistItem = huntSig.checklist?.find(
        (c) => c.label.includes('临近计划区') || c.label.includes('入场位置')
      );
      assert.ok(entryChecklistItem);
      assert.equal(entryChecklistItem.status, 'WAIT');

      // Passing this emitted signal into buildLiveScenarioDecision MUST stay OBSERVE_ONLY
      const decision = buildLiveScenarioDecision({
        venueId: 'binance',
        symbol: 'BTC/USDT:PERP',
        marketType: 'FUTURES',
        chartTimeframe: '1h',
        holdingIntent: 'INTRADAY',
        style: 'LEFT_PROBE',
        candles: ltfCandles,
        currentPrice: lastCandle.close,
        quoteUpdatedAtSec: lastCandle.time,
        nowSec: lastCandle.time + 30,
        signals: res.signals,
      });
      assert.equal(decision.status, 'OBSERVE_ONLY');
      assert.equal(decision.hasExecutablePlan, false);
      assert.equal(decision.canPrefillNewEntry, false);
    });
  });

  // =========================================================================
  // 3. Server-Side Authoritative Plan Risk & Stop-Loss Re-Entry Guards (Fix #3)
  // =========================================================================
  describe('3. Server Plan Risk (Split Orders) & Stop-Loss Re-Entry Guards', () => {
    const riskConfig: RiskConfig = {
      ...DEFAULT_RISK_CONFIG,
      maxSingleTradeRiskPct: 1.5, // 1.5% of 10000 = $150 max risk
      maxEffectiveLeverage: 10,
      maxOrderNotionalUsdt: 100_000,
      maxPositionPct: 100,
    };

    const baseRiskCtx = {
      accountEquityUsdt: 10_000,
      dailyPnlPct: 0,
      positions: [],
      openOrders: [],
      riskConfig,
      circuitBreakerTripped: false,
    };

    it('blocks equity=10000 / 1.5% ($150) split into two $100 legs even when planTotalRiskUsd is missing, spoofed small, or split across calls', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-plan-risk-'));
      const storePath = path.join(tmpDir, 'plans.json');
      try {
        // Case A: planTotalRiskUsd OMITTED, planTotalQuantity=2 (entry 1000, SL 900 -> $200 > $150)
        const resMissing = await executeUnifiedOrder({
          symbol: 'ETH/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'LIMIT',
          quantity: 1, // leg 1 = $100 risk
          price: 1000,
          stopLossPrice: 900,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 3,
          planId: 'PLAN_MISSING_RISK',
          splitIndex: 1,
          splitTotal: 2,
          planTotalQuantity: 2, // total plan = 2 * $100 = $200 > $150
          // planTotalRiskUsd intentionally omitted!
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(resMissing.approved, false);
        assert.equal(resMissing.rejectCode, 'MAX_SINGLE_TRADE_RISK_EXCEEDED');

        // Case B: planTotalRiskUsd SPOOFED SMALL (50), planTotalQuantity=2 -> server recomputes $200 and blocks!
        const resSpoofed = await executeUnifiedOrder({
          symbol: 'ETH/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'LIMIT',
          quantity: 1,
          price: 1000,
          stopLossPrice: 900,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 3,
          planId: 'PLAN_SPOOFED_RISK',
          splitIndex: 1,
          splitTotal: 2,
          planTotalQuantity: 2,
          planTotalRiskUsd: 50, // spoofed artificially small!
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(resSpoofed.approved, false);
        assert.equal(resSpoofed.rejectCode, 'MAX_SINGLE_TRADE_RISK_EXCEEDED');

        // Case C: Client omits BOTH planTotalQuantity & planTotalRiskUsd and sends two $100 legs sequentially on same planId
        const leg1 = await executeUnifiedOrder({
          symbol: 'ETH/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'LIMIT',
          quantity: 1, // $100 risk
          price: 1000,
          stopLossPrice: 900,
          referenceMarketPrice: 1050,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 3,
          planId: 'PLAN_SEQ_TWO_LEGS',
          clientOrderId: 'qd_seq_leg1',
          splitIndex: 1,
          splitTotal: 2,
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(leg1.approved, true, 'First $100 leg alone fits within $150');

        const leg2 = await executeUnifiedOrder({
          symbol: 'ETH/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'LIMIT',
          quantity: 1, // +$100 risk => $200 total > $150!
          price: 1000,
          stopLossPrice: 900,
          referenceMarketPrice: 1050,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 3,
          planId: 'PLAN_SEQ_TWO_LEGS',
          clientOrderId: 'qd_seq_leg2',
          splitIndex: 2,
          splitTotal: 2,
          planTotalRiskUsd: 100, // even if leg2 spoofs 100, server sums leg1(100) + leg2(100) = 200!
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(leg2.approved, false, 'Second $100 leg MUST be blocked ($200 > $150)');
        assert.equal(leg2.rejectCode, 'MAX_SINGLE_TRADE_RISK_EXCEEDED');

        // Case D: Valid split two legs of $60 each ($120 <= $150) succeeds
        const validLeg1 = await executeUnifiedOrder({
          symbol: 'ETH/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'LIMIT',
          quantity: 0.6, // $60 risk
          price: 1000,
          stopLossPrice: 900,
          referenceMarketPrice: 1050,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 3,
          planId: 'PLAN_VALID_120',
          clientOrderId: 'qd_val_leg1',
          splitIndex: 1,
          splitTotal: 2,
          planTotalQuantity: 1.2,
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(validLeg1.approved, true);

        const validLeg2 = await executeUnifiedOrder({
          symbol: 'ETH/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'LIMIT',
          quantity: 0.6, // +$60 = $120 <= $150
          price: 1000,
          stopLossPrice: 900,
          referenceMarketPrice: 1050,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 3,
          planId: 'PLAN_VALID_120',
          clientOrderId: 'qd_val_leg2',
          splitIndex: 2,
          splitTotal: 2,
          planTotalQuantity: 1.2,
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(validLeg2.approved, true);

        // Direct unit check on computeAuthoritativePlanTotalRiskUsd
        const authRisk = computeAuthoritativePlanTotalRiskUsd({
          isOpeningOrder: true,
          effectivePlanId: 'PLAN_X',
          clientOrderId: 'c2',
          finalQty: 1,
          entryPrice: 1000,
          stopLossPrice: 900,
          contractMultiplier: 1,
          planTotalQuantity: 2,
          clientPlanTotalRiskUsd: 10,
          existingPlan: null,
        });
        assert.equal(authRisk, 200);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('blocks direct re-entry after stop-loss until new signal + riskBudgetReverified, while leaving close/reduce orders unaffected', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-sl-reentry-'));
      const storePath = path.join(tmpDir, 'plans.json');
      try {
        // 1. Open initial plan
        const openRes = await executeUnifiedOrder({
          symbol: 'SOL/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'MARKET',
          quantity: 10,
          price: 100,
          stopLossPrice: 95, // $50 risk <= $150
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 2,
          planId: 'PLAN_SOL_SL_1',
          signalId: 'sig-sol-1',
          signalTimestamp: 1_766_000_100,
          ideaKey: 'SOL_LONG_PULLBACK',
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(openRes.approved, true);

        // 2. Mark plan stopped out at t = 1_766_001_000
        const stopped = markOrderPlanStoppedOut({
          planId: 'PLAN_SOL_SL_1',
          stoppedOutAt: 1_766_001_000,
          planStorePath: storePath,
        });
        assert.equal(stopped?.exitReason, 'STOP_LOSS');

        // 3a. Direct re-entry on same planId -> BLOCKED
        const samePlanRetry = await executeUnifiedOrder({
          symbol: 'SOL/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'MARKET',
          quantity: 10,
          price: 96,
          stopLossPrice: 92,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 2,
          planId: 'PLAN_SOL_SL_1',
          signalId: 'sig-sol-2',
          signalTimestamp: 1_766_002_000,
          riskBudgetReverified: true,
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(samePlanRetry.approved, false);
        assert.equal(samePlanRetry.rejectCode, 'STOP_LOSS_REENTRY_BLOCKED');

        // 3b. Re-entry on new planId WITHOUT new signal or riskBudgetReverified -> BLOCKED
        const directReentry = await executeUnifiedOrder({
          symbol: 'SOL/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'MARKET',
          quantity: 10,
          price: 96,
          stopLossPrice: 92,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 2,
          planId: 'PLAN_SOL_SL_2',
          ideaKey: 'SOL_LONG_PULLBACK',
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(directReentry.approved, false);
        assert.equal(directReentry.rejectCode, 'STOP_LOSS_REENTRY_BLOCKED');

        // 3c. Re-entry with new signal (after stoppedOutAt) + missing riskBudgetReverified -> BLOCKED
        const noBudgetReverify = await executeUnifiedOrder({
          symbol: 'SOL/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'MARKET',
          quantity: 10,
          price: 96,
          stopLossPrice: 92,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 2,
          planId: 'PLAN_SOL_SL_2',
          signalId: 'sig-sol-new-2',
          signalTimestamp: 1_766_002_000,
          riskBudgetReverified: false,
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(noBudgetReverify.approved, false);
        assert.equal(noBudgetReverify.rejectCode, 'STOP_LOSS_REENTRY_BLOCKED');

        // 3d. Re-entry with BOTH new signal after stoppedOutAt AND riskBudgetReverified -> APPROVED
        const verifiedReentry = await executeUnifiedOrder({
          symbol: 'SOL/USDT:PERP',
          venueId: 'paper',
          side: 'BUY',
          type: 'MARKET',
          quantity: 10,
          price: 96,
          stopLossPrice: 92,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 2,
          planId: 'PLAN_SOL_SL_3',
          signalId: 'sig-sol-new-2',
          signalTimestamp: 1_766_002_000,
          riskBudgetReverified: true,
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: baseRiskCtx,
        });
        assert.equal(verifiedReentry.approved, true);

        // 4. Close / reduce-only order is ALWAYS unaffected by stop-loss re-entry guard
        const closeRes = await executeUnifiedOrder({
          symbol: 'SOL/USDT:PERP',
          venueId: 'paper',
          side: 'SELL',
          type: 'MARKET',
          quantity: 10,
          price: 95,
          marketType: 'FUTURES',
          futuresAction: 'CLOSE_LONG',
          reduceOnly: true,
          leverage: 2,
          planId: 'PLAN_SOL_SL_1',
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: {
            ...baseRiskCtx,
            positions: [
              {
                symbol: 'SOL/USDT:PERP',
                exchange: 'paper',
                marketType: 'FUTURES',
                side: 'LONG',
                leverage: 2,
                quantity: 10,
                avgEntryPrice: 100,
                stopLossPrice: 95,
                takeProfitPrice: 115,
                openedAt: 1_766_100_000,
              },
            ],
          },
        });
        assert.equal(closeRes.approved, true);

        // Pure helper sanity check
        assert.equal(
          checkStopLossReentryGuard({
            isOpeningOrder: false,
            source: 'MANUAL',
            venueId: 'binance',
            symbol: 'SOL/USDT:PERP',
            marketType: 'FUTURES',
            direction: null,
            effectivePlanId: 'PLAN_SOL_SL_1',
            existingPlans: [stopped!],
          }).allowed,
          true
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  // =========================================================================
  // 4. Strict ID Reconciliation, Protective Order Safety, Perp Trigger Distance & .gitignore (Fix #4)
  // =========================================================================
  describe('4. Strict ID Reconciliation, Protective Orders, Perpetual Trigger Distance & .gitignore', () => {
    it('rejects fuzzy symbol+direction+time attribution and only links by real order/trade/plan IDs', () => {
      const oldProv = createTradeProvenanceRecord({
        symbol: 'BTC/USDT:PERP',
        executionMode: 'LIVE',
        marketType: 'FUTURES',
        positionSide: 'LONG',
        quantity: 0.1,
        leverage: 3,
        strategyMode: 'MA_ICT_CONFLUENCE',
        boundTimeframe: '15m',
        strategyParamsSnapshot: {},
        entryReasonSummary: '旧计划 15m 多单',
        plannedEntryPrice: 80_000,
        plannedStopLoss: 79_000,
        plannedTp1: 83_000,
        clientOrderId: 'qdp_real_client_1',
        exchangeOrderId: 'EX_REAL_999',
      });

      // Unlinked order with SAME symbol, SAME side, SAME marketType, within 10s -> MUST return null!
      const fuzzyAttempt = matchProvenanceForOrder([oldProv], {
        symbol: 'BTC/USDT:PERP',
        side: 'BUY',
        futuresAction: 'OPEN_LONG',
        marketType: 'FUTURES',
        clientOrderId: 'external_manual_order_777',
        exchangeOrderId: 'EX_EXTERNAL_777',
        timestamp: oldProv.createdAt + 10,
      });
      assert.equal(fuzzyAttempt, null, 'Must NOT link order solely by symbol + side + time proximity');

      // Exact exchangeOrderId match -> links cleanly
      const exactMatch = matchProvenanceForOrder([oldProv], {
        symbol: 'BTC/USDT:PERP',
        side: 'BUY',
        futuresAction: 'OPEN_LONG',
        marketType: 'FUTURES',
        exchangeOrderId: 'EX_REAL_999',
      });
      assert.equal(exactMatch?.id, oldProv.id);

      // Synced fills review attribution: unlinked fill within 20s MUST NOT become FOLLOW_PLAN!
      const unlinkedFill: PositionTradeFill = {
        id: 'bn-fut-BTCUSDT-555',
        tradeId: '555',
        exchangeOrderId: 'EX_EXTERNAL_777',
        symbol: 'BTC/USDT:PERP',
        venueId: 'binance',
        side: 'BUY',
        action: 'OPEN',
        price: 80_100,
        quantity: 0.1,
        quoteQty: 8010,
        fee: 3.2,
        timestamp: oldProv.createdAt + 20,
        source: 'LIVE_EXCHANGE',
      };
      const linkedFill: PositionTradeFill = {
        id: 'bn-fut-BTCUSDT-556',
        tradeId: '556',
        exchangeOrderId: 'EX_REAL_999',
        symbol: 'BTC/USDT:PERP',
        venueId: 'binance',
        side: 'BUY',
        action: 'OPEN',
        price: 80_000,
        quantity: 0.1,
        quoteQty: 8000,
        fee: 3.2,
        timestamp: oldProv.createdAt + 5,
        source: 'LIVE_EXCHANGE',
      };

      const reviewFills = buildStrictReviewFillsFromSyncedTrades({
        fills: [unlinkedFill, linkedFill],
        provenanceRecords: [oldProv],
        defaultVenueId: 'binance',
      });

      assert.ok(reviewFills[0].attribution);
      assert.equal(reviewFills[0].attribution!.planId, null);
      assert.equal(reviewFills[0].attribution!.ideaOrigin, 'UNKNOWN');
      assert.equal(reviewFills[0].attribution!.executionMethod, 'EXCHANGE_EXTERNAL_FILL');
      assert.equal(reviewFills[0].attribution!.userIntent, 'UNSPECIFIED');
      assert.equal(reviewFills[0].attribution!.snapshotA, null);

      assert.ok(reviewFills[1].attribution);
      assert.equal(reviewFills[1].attribution!.planId, oldProv.id);
      assert.equal(reviewFills[1].attribution!.ideaOrigin, 'SYSTEM_SCENARIO');
      assert.equal(reviewFills[1].attribution!.userIntent, 'FOLLOW_PLAN');
    });

    it('excludes conditional/protective/reduceOnly orders from stale-entry batch cancellations', () => {
      const rows = [
        {
          key: 'open-live-entry-1',
          isConditional: false,
          reduceOnly: false,
          futuresAction: 'OPEN_LONG',
          type: 'LIMIT',
        },
        {
          key: 'open-live-sl-1',
          isConditional: true,
          reduceOnly: true,
          closePosition: true,
          futuresAction: 'CLOSE_LONG',
          type: 'STOP_MARKET',
          orderSubType: 'STOP_MARKET',
        },
        {
          key: 'open-live-tp-1',
          isConditional: true,
          reduceOnly: true,
          futuresAction: 'CLOSE_LONG',
          type: 'TAKE_PROFIT_MARKET',
          orderSubType: 'TAKE_PROFIT_MARKET',
        },
        {
          key: 'open-live-reduce-1',
          isConditional: false,
          reduceOnly: true,
          futuresAction: 'CLOSE_LONG',
          type: 'LIMIT',
        },
      ];

      const brokenReport: ProvenanceHealthReport = {
        status: 'THESIS_BROKEN',
        boundTimeframe: '15m',
        headline: '结构破坏',
        detail: '跌破失效线',
        reasonCodes: ['INVALIDATION_BREACHED'],
        distanceToStopPct: -1.2,
        distanceToTp1Pct: 4.5,
        distanceToEntryPct: -2.0,
        invalidationProgressPct: 100,
        nakedRiskWarning: false,
        evaluatedAt: 1_766_100_000,
        strategyMode: 'MA_ICT_CONFLUENCE',
        strategyShortName: 'MA+ICT',
      };
      const healthReports: Record<string, ProvenanceHealthReport> = {
        'open-live-entry-1': brokenReport,
        'open-live-sl-1': brokenReport,
        'open-live-tp-1': brokenReport,
        'open-live-reduce-1': brokenReport,
      };

      assert.equal(isConditionalProtectiveOrder(rows[0]), false);
      assert.equal(isConditionalProtectiveOrder(rows[1]), true);
      assert.equal(isConditionalProtectiveOrder(rows[2]), true);
      assert.equal(isConditionalProtectiveOrder(rows[3]), true);

      const cancelable = selectCancelableStaleEntryOrders(rows, healthReports);
      assert.deepEqual(
        cancelable.map((r) => r.key),
        ['open-live-entry-1']
      );
    });

    it('computes perpetual protective trigger distance strictly from exact perpetual quote and shows 未知 when unavailable (never uses spot price)', () => {
      // Only Spot BTC/USDT price exists; Perp order MUST NOT use Spot price -> displays 未知
      const missingPerpQuote = resolveOrderTriggerDistance({
        order: {
          symbol: 'BTC/USDT:PERP',
          marketType: 'FUTURES',
          stopPrice: 79_000,
          price: 79_000,
        },
        exactPriceMap: {
          'BTC/USDT': 80_000, // Spot price only!
        },
        futuresMarkPriceMap: {},
      });
      assert.equal(missingPerpQuote.distPct, null);
      assert.equal(missingPerpQuote.referenceSource, 'UNAVAILABLE');
      assert.equal(missingPerpQuote.displayText, '未知');

      // Exact perpetual mark price available (82_000 vs spot 80_000) -> uses 82_000!
      const exactPerpMark = resolveOrderTriggerDistance({
        order: {
          symbol: 'BTC/USDT:PERP',
          marketType: 'FUTURES',
          stopPrice: 80_360,
          price: 80_360,
        },
        exactPriceMap: {
          'BTC/USDT': 80_000,
          'BTC/USDT:PERP': 81_500,
        },
        futuresMarkPriceMap: {
          'BTC/USDT:PERP': 82_000,
        },
      });
      assert.equal(exactPerpMark.referenceSource, 'FUTURES_MARK');
      assert.equal(exactPerpMark.referencePrice, 82_000);
      assert.ok(Math.abs((exactPerpMark.distPct ?? 0) - -2.0) < 1e-6);
      assert.equal(exactPerpMark.displayText, '-2.00%');

      // Spot order uses exact spot price only (ignores perp mark price)
      const spotOrder = resolveOrderTriggerDistance({
        order: {
          symbol: 'BTC/USDT',
          marketType: 'SPOT',
          stopPrice: 78_400,
          price: 78_400,
        },
        exactPriceMap: {
          'BTC/USDT': 80_000,
          'BTC/USDT:PERP': 82_000,
        },
        futuresMarkPriceMap: {
          'BTC/USDT:PERP': 82_000,
        },
      });
      assert.equal(spotOrder.referenceSource, 'EXACT_SPOT_TICKER');
      assert.equal(spotOrder.displayText, '-2.00%');
    });

    it('.gitignore excludes .quantdesk-data/ runtime data directory', () => {
      const gitignore = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
      assert.ok(
        gitignore.split(/\r?\n/).some((line) => line.trim() === '.quantdesk-data/' || line.trim() === '.quantdesk-data'),
        '.gitignore must exclude .quantdesk-data/'
      );
    });
  });

  // =========================================================================
  // 5. Targeted Audit Regression: evaluateOpportunityQuality, simulated-feed 8.506 & Production SL Reconciliation
  // =========================================================================
  describe('5. Targeted Audit Regressions — Trigger Quality, simulated-feed 8.506 Guard & Production SL Reconciliation', () => {
    it('evaluateOpportunityQuality blocks all 4 unconfirmed proximity/WATCH_ONLY counterexamples from TRIGGERED, while passing legal touched, breakout, and protection signals', () => {
      const nowSec = 1_797_776_880;
      const makePullbackSignal = (overrides: {
        id: string;
        direction: 'BUY' | 'SELL';
        currentPrice: number;
        actionability: 'ACTIONABLE' | 'WATCH_ONLY';
        inStrikeZone: boolean;
      }): RadarSignalItem => ({
        id: overrides.id,
        symbol: 'BTC/USDT:PERP',
        symbolName: 'BTC/USDT:PERP',
        timeframe: '15m',
        kind: overrides.direction === 'BUY' ? 'LONG_OPPORTUNITY' : 'SHORT_OPPORTUNITY',
        actionability: overrides.actionability,
        signalDirection: overrides.direction === 'BUY' ? 'LONG' : 'SHORT',
        severity: 'MEDIUM',
        score: 76,
        timestamp: nowSec - 15,
        currentPrice: overrides.currentPrice,
        precision: 2,
        currency: 'USDT',
        change24hPct: 1.4,
        recentMovePct: 0.3,
        volumeSpikeRatio: 1.2,
        rsi14: 52,
        headline: '15m 回踩限价计划',
        summary: '未触价仅接近',
        reasons: ['结构完好'],
        actionLabel: '等待回踩',
        marketClosed: false,
        inStrikeZone: overrides.inStrikeZone,
        strategyBenchmark: {
          winRatePct: 58,
          profitFactor: 2.1,
          totalTrades: 25,
          totalReturnPct: 18,
        },
        tradeSetup: {
          direction: overrides.direction,
          entryPrice: 100,
          stopLossPrice: overrides.direction === 'BUY' ? 98 : 102,
          targetPrice: overrides.direction === 'BUY' ? 106 : 94,
          tp1Price: overrides.direction === 'BUY' ? 106 : 94,
          riskRewardRatio: 3.0,
          entryMode: 'PULLBACK_LIMIT',
        },
      });

      // 4 Counterexamples (none may return TRIGGERED!)
      const ce1BuyActionableNotTouched = evaluateOpportunityQuality({
        signal: makePullbackSignal({
          id: 'ce1-buy-act',
          direction: 'BUY',
          currentPrice: 100.2,
          actionability: 'ACTIONABLE',
          inStrikeZone: false,
        }),
        nowSec,
      });
      assert.notEqual(ce1BuyActionableNotTouched.lifecycleState, 'TRIGGERED');
      assert.notEqual(ce1BuyActionableNotTouched.bucket, 'TRIGGERED');
      assert.equal(ce1BuyActionableNotTouched.lifecycleState, 'PENDING');
      assert.equal(ce1BuyActionableNotTouched.bucket, 'NEAR_TRIGGER');

      const ce2BuyWatchInStrike = evaluateOpportunityQuality({
        signal: makePullbackSignal({
          id: 'ce2-buy-watch',
          direction: 'BUY',
          currentPrice: 100.2,
          actionability: 'WATCH_ONLY',
          inStrikeZone: true,
        }),
        nowSec,
      });
      assert.notEqual(ce2BuyWatchInStrike.lifecycleState, 'TRIGGERED');
      assert.notEqual(ce2BuyWatchInStrike.bucket, 'TRIGGERED');
      assert.equal(ce2BuyWatchInStrike.lifecycleState, 'WATCH');

      const ce3SellActionableNotTouched = evaluateOpportunityQuality({
        signal: makePullbackSignal({
          id: 'ce3-sell-act',
          direction: 'SELL',
          currentPrice: 99.8,
          actionability: 'ACTIONABLE',
          inStrikeZone: false,
        }),
        nowSec,
      });
      assert.notEqual(ce3SellActionableNotTouched.lifecycleState, 'TRIGGERED');
      assert.notEqual(ce3SellActionableNotTouched.bucket, 'TRIGGERED');
      assert.equal(ce3SellActionableNotTouched.lifecycleState, 'PENDING');
      assert.equal(ce3SellActionableNotTouched.bucket, 'NEAR_TRIGGER');

      const ce4SellWatchInStrike = evaluateOpportunityQuality({
        signal: makePullbackSignal({
          id: 'ce4-sell-watch',
          direction: 'SELL',
          currentPrice: 99.8,
          actionability: 'WATCH_ONLY',
          inStrikeZone: true,
        }),
        nowSec,
      });
      assert.notEqual(ce4SellWatchInStrike.lifecycleState, 'TRIGGERED');
      assert.notEqual(ce4SellWatchInStrike.bucket, 'TRIGGERED');
      assert.equal(ce4SellWatchInStrike.lifecycleState, 'WATCH');

      // Truly touched legal BUY (currentPrice 100.00 <= 100, > SL 98) -> TRIGGERED
      const legalBuyTouched = evaluateOpportunityQuality({
        signal: makePullbackSignal({
          id: 'legal-buy-touch',
          direction: 'BUY',
          currentPrice: 100.0,
          actionability: 'ACTIONABLE',
          inStrikeZone: true,
        }),
        nowSec,
      });
      assert.equal(legalBuyTouched.lifecycleState, 'TRIGGERED');
      assert.equal(legalBuyTouched.bucket, 'TRIGGERED');

      // Truly touched legal SELL (currentPrice 100.00 >= 100, < SL 102) -> TRIGGERED
      const legalSellTouched = evaluateOpportunityQuality({
        signal: makePullbackSignal({
          id: 'legal-sell-touch',
          direction: 'SELL',
          currentPrice: 100.0,
          actionability: 'ACTIONABLE',
          inStrikeZone: true,
        }),
        nowSec,
      });
      assert.equal(legalSellTouched.lifecycleState, 'TRIGGERED');
      assert.equal(legalSellTouched.bucket, 'TRIGGERED');

      // WATCH_ONLY even if price touches 100.00 MUST still stay WATCH (never TRIGGERED)
      const watchTouched = evaluateOpportunityQuality({
        signal: makePullbackSignal({
          id: 'watch-touched-blocked',
          direction: 'BUY',
          currentPrice: 99.9,
          actionability: 'WATCH_ONLY',
          inStrikeZone: true,
        }),
        nowSec,
      });
      assert.notEqual(watchTouched.lifecycleState, 'TRIGGERED');
      assert.equal(watchTouched.lifecycleState, 'WATCH');

      // Confirmed breakout remains TRIGGERED
      const breakoutSig = makePullbackSignal({
        id: 'legal-breakout',
        direction: 'BUY',
        currentPrice: 100.5,
        actionability: 'ACTIONABLE',
        inStrikeZone: false,
      });
      breakoutSig.tradeSetup!.entryMode = 'MOMENTUM_BREAKOUT';
      const breakoutProf = evaluateOpportunityQuality({ signal: breakoutSig, nowSec });
      assert.equal(breakoutProf.lifecycleState, 'TRIGGERED');
      assert.equal(breakoutProf.bucket, 'TRIGGERED');

      // Holding risk / reduce-protect remains TRIGGERED in HOLDING_RISK bucket
      const protectSig = makePullbackSignal({
        id: 'legal-protect',
        direction: 'SELL',
        currentPrice: 99.8,
        actionability: 'HOLDING_MANAGEMENT' as any,
        inStrikeZone: false,
      });
      protectSig.kind = 'PROFIT_PROTECT';
      const protectProf = evaluateOpportunityQuality({ signal: protectSig, nowSec });
      assert.equal(protectProf.lifecycleState, 'TRIGGERED');
      assert.equal(protectProf.bucket, 'HOLDING_RISK');
    });

    it('rejects initial simulated-feed placeholder quote 8.506 for BTC/USDT:PERP trigger distance and displays 未知', () => {
      const verifiedPriceMap = buildVerifiedRealPriceMap(
        {
          'BTC/USDT': { price: 46500.6, exchangeSource: 'live-binance' },
          'BTC/USDT:PERP': { price: 8.506, exchangeSource: 'simulated-feed' },
        },
        {
          symbol: 'BTC/USDT:PERP',
          price: 8.506,
          source: 'simulated-feed',
        }
      );
      assert.equal(verifiedPriceMap['BTC/USDT:PERP'], undefined);
      assert.equal(verifiedPriceMap['BTC/USDT'], 46500.6);

      // Even if a caller passes raw 8.506 in exactPriceMap with simulated-feed source, resolveOrderTriggerDistance MUST reject it
      const dist = resolveOrderTriggerDistance({
        order: {
          symbol: 'BTC/USDT:PERP',
          marketType: 'FUTURES',
          stopPrice: 46200,
          price: 46200,
        },
        exactPriceMap: {
          'BTC/USDT': 46500.6,
          'BTC/USDT:PERP': 8.506,
        },
        exactPriceSourceMap: {
          'BTC/USDT': 'live-binance',
          'BTC/USDT:PERP': 'simulated-feed',
        },
        futuresMarkPriceMap: {},
      });
      assert.equal(dist.referencePrice, null);
      assert.equal(dist.referenceSource, 'UNAVAILABLE');
      assert.equal(dist.distPct, null);
      assert.equal(dist.displayText, '未知');
    });

    it('wires markOrderPlanStoppedOut into real fetchVenueSymbolTrades & reconcilePlansAgainstExchange strictly by SL order ID (never by symbol alone)', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oq-sl-reconcile-'));
      const storePath = path.join(tmpDir, 'order-plans.json');
      try {
        const slAlgoId = 'ALGO_SL_888123';
        const nowSec = 1_766_300_000;
        const plan = upsertOrderPlan(
          {
            planId: 'PLAN_PROD_SL_1',
            venueId: 'binance',
            executionMode: 'LIVE',
            symbol: 'SOL/USDT:PERP',
            marketType: 'FUTURES',
            direction: 'LONG',
            leverage: 2,
            totalTargetQuantity: 10,
            filledQuantity: 10,
            protectedSlQuantity: 10,
            protectedTpQuantity: 0,
            protectionCoveragePct: 100,
            plannedEntryPrice: 100,
            plannedStopLoss: 95,
            plannedTakeProfit: 115,
            plannedRiskUsd: 50,
            signalId: 'SIG_SOL_OLD_1',
            signalTimestamp: nowSec - 120,
            ideaKey: 'IDEA_SOL_PROD_1',
            lifecycleState: 'PROTECTED',
            entryLegs: [
              {
                legIndex: 1,
                splitTotal: 1,
                clientOrderId: 'qdp_sol_entry_1',
                exchangeOrderId: 'ENTRY_EX_1',
                quantity: 10,
                executedQty: 10,
                price: 100,
                status: 'FILLED',
                updatedAt: nowSec - 100,
              },
            ],
            protectiveLegs: [
              {
                kind: 'STOP_LOSS',
                orderType: 'STOP_MARKET',
                algoId: slAlgoId,
                clientAlgoId: 'qda_SL_SOL_888123',
                triggerPrice: 95,
                quantity: 10,
                reduceOnly: true,
                status: 'VERIFIED_ACTIVE',
                verifiedOnExchange: true,
                updatedAt: nowSec - 95,
              },
            ],
            createdAt: nowSec - 100,
            updatedAt: nowSec - 95,
          },
          storePath
        );

        // 1. Unrelated SELL fill on SAME symbol at SL price 95 with DIFFERENT orderId MUST NOT mark plan stopped out!
        const unrelatedFetch: typeof fetch = async () =>
          new Response(
            JSON.stringify([
              {
                id: 70001,
                orderId: 999999999,
                symbol: 'SOLUSDT',
                side: 'SELL',
                price: '95.00',
                qty: '10',
                quoteQty: '950',
                commission: '0.38',
                commissionAsset: 'USDT',
                time: (nowSec + 10) * 1000,
                maker: false,
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );

        await fetchVenueSymbolTrades({
          venueId: 'binance',
          symbol: 'SOL/USDT:PERP',
          bypassCache: true,
          planStorePath: storePath,
          env: { BINANCE_API_KEY: 'test-key', BINANCE_API_SECRET: 'test-secret' },
          fetchImpl: unrelatedFetch,
        });
        const afterUnrelated = listOrderPlans(storePath).find((p) => p.planId === plan.planId);
        assert.notEqual(
          afterUnrelated?.exitReason,
          'STOP_LOSS',
          'Unrelated fill on same symbol with different orderId must NOT attribute STOP_LOSS'
        );

        // 2. Confirmed fill matching REAL SL algoId via fetchVenueSymbolTrades automatically triggers markOrderPlanStoppedOut!
        const slFillFetch: typeof fetch = async () =>
          new Response(
            JSON.stringify([
              {
                id: 70002,
                orderId: slAlgoId,
                symbol: 'SOLUSDT',
                side: 'SELL',
                price: '94.95',
                qty: '10',
                quoteQty: '949.5',
                commission: '0.38',
                commissionAsset: 'USDT',
                time: (nowSec + 60) * 1000,
                maker: false,
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );

        await fetchVenueSymbolTrades({
          venueId: 'binance',
          symbol: 'SOL/USDT:PERP',
          bypassCache: true,
          planStorePath: storePath,
          env: { BINANCE_API_KEY: 'test-key', BINANCE_API_SECRET: 'test-secret' },
          fetchImpl: slFillFetch,
        });

        const afterSlFill = listOrderPlans(storePath).find((p) => p.planId === plan.planId);
        assert.equal(afterSlFill?.exitReason, 'STOP_LOSS');
        assert.equal(afterSlFill?.lifecycleState, 'CLOSED');
        assert.equal(afterSlFill?.stoppedOutAt, nowSec + 60);

        // 3. Subsequent re-entry on same idea/plan is now automatically blocked by backend guard!
        const blockedReentry = await executeUnifiedOrder({
          symbol: 'SOL/USDT:PERP',
          venueId: 'binance',
          side: 'BUY',
          type: 'LIMIT',
          quantity: 10,
          price: 96,
          stopLossPrice: 92,
          marketType: 'FUTURES',
          futuresAction: 'OPEN_LONG',
          leverage: 2,
          planId: 'PLAN_PROD_SL_RETRY',
          ideaKey: 'IDEA_SOL_PROD_1',
          signalId: 'SIG_SOL_OLD_1',
          signalTimestamp: nowSec + 100,
          executionMode: 'PAPER',
          source: 'MANUAL',
          planStorePath: storePath,
          riskContext: {
            accountEquityUsdt: 10_000,
            dailyPnlPct: 0,
            positions: [],
            openOrders: [],
            riskConfig: { ...DEFAULT_RISK_CONFIG, maxSingleTradeRiskPct: 1.5 },
            circuitBreakerTripped: false,
          },
        });
        assert.equal(blockedReentry.approved, false);
        assert.equal(blockedReentry.rejectCode, 'STOP_LOSS_REENTRY_BLOCKED');

        // 4. reconcilePlansAgainstExchange also emits stoppedOutEvents strictly on SL orderId match
        const recNoMatch = reconcilePlansAgainstExchange({
          plans: [plan],
          positions: [],
          openOrders: [],
          confirmedFills: [{ exchangeOrderId: 'OTHER_999', side: 'SELL', timestamp: nowSec + 60 }],
          nowSec: nowSec + 65,
        });
        assert.equal(recNoMatch.stoppedOutEvents.length, 0);

        const recMatch = reconcilePlansAgainstExchange({
          plans: [plan],
          positions: [],
          openOrders: [],
          confirmedFills: [{ exchangeOrderId: slAlgoId, tradeId: '70002', side: 'SELL', timestamp: nowSec + 60 }],
          nowSec: nowSec + 65,
        });
        assert.equal(recMatch.stoppedOutEvents.length, 1);
        assert.equal(recMatch.stoppedOutEvents[0].planId, plan.planId);
        assert.equal(recMatch.updatedPlans[0].exitReason, 'STOP_LOSS');

        // Direct reconcileConfirmedStopLossFills is idempotent once already marked STOP_LOSS
        const idempotent = reconcileConfirmedStopLossFills({
          fills: [{ exchangeOrderId: slAlgoId, side: 'SELL', timestamp: nowSec + 60 }],
          planStorePath: storePath,
        });
        assert.equal(idempotent.stoppedOutPlanIds.length, 0);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
