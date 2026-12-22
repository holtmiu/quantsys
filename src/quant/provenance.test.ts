import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildProjectionFromProvenance,
  buildProvenanceClientOrderId,
  buildUnifiedExecutionJournal,
  computeAccountTotalLeveragePreview,
  computeStrategyJournalStats,
  createTradeProvenanceRecord,
  detectExchangeProtectionForPosition,
  doesPositionMatchSymbol,
  evaluateProvenanceHealth,
  findMatchingLiveFuturesPositions,
  mergeExecutedOrdersIntoPositionFills,
  normalizeBaseAsset,
} from './provenance.ts';
import {
  deleteProvenanceRecord,
  listProvenanceRecords,
  saveProvenanceRecord,
  updateProvenanceRecord,
  validateProvenanceInput,
} from '../server/provenanceLedger.ts';
import type { Candle, OrderRecord, VenuePositionItem } from './types.ts';

function makeTrendingCandles(
  count: number,
  startPrice: number,
  stepPerBar: number,
  startTs = 1_700_000_000,
  stepSec = 900
): Candle[] {
  const out: Candle[] = [];
  let px = startPrice;
  for (let i = 0; i < count; i++) {
    const open = px;
    const close = Math.max(1, px + stepPerBar);
    const high = Math.max(open, close) * 1.003;
    const low = Math.min(open, close) * 0.997;
    out.push({
      time: startTs + i * stepSec,
      open,
      high,
      low,
      close,
      volume: 1000 + i * 10,
    });
    px = close;
  }
  return out;
}

describe('Trade Strategy Provenance & Live Symbol/Leverage Safeguards', () => {
  it('normalizes perpetual, spot, native ticker, and tokenized stock symbols consistently (Task 4 Bug #1)', () => {
    assert.equal(normalizeBaseAsset('MU/USDT:PERP'), 'MU');
    assert.equal(normalizeBaseAsset('MU/USDT'), 'MU');
    assert.equal(normalizeBaseAsset('MUUSDT'), 'MU');
    assert.equal(normalizeBaseAsset('MUB/USDT'), 'MU');
    assert.equal(normalizeBaseAsset('MU'), 'MU');

    assert.equal(doesPositionMatchSymbol('MU/USDT:PERP', 'MU/USDT'), true);
    assert.equal(doesPositionMatchSymbol('MUUSDT', 'MU/USDT:PERP'), true);
    assert.equal(doesPositionMatchSymbol('MUB/USDT', 'MU/USDT:PERP'), true);
    assert.equal(doesPositionMatchSymbol('BTC/USDT:PERP', 'MU/USDT'), false);

    const mockPositions: VenuePositionItem[] = [
      {
        symbol: 'MU/USDT:PERP',
        side: 'LONG',
        marketType: 'FUTURES',
        quantity: 3.42,
        avgEntryPrice: 102.5,
        leverage: 3,
        unrealizedPnl: 12.4,
      },
      {
        symbol: 'BTC/USDT:PERP',
        side: 'SHORT',
        marketType: 'FUTURES',
        quantity: 0.05,
        avgEntryPrice: 95000,
        leverage: 2,
      },
    ];
    const matched = findMatchingLiveFuturesPositions(mockPositions, 'MU/USDT');
    assert.equal(matched.length, 1);
    assert.equal(matched[0].quantity, 3.42);
    assert.equal(matched[0].symbol, 'MU/USDT:PERP');
  });

  it('computes cross-symbol total real account futures leverage and flags >2.0x heavy leverage (Task 4 Bug #2)', () => {
    const preview = computeAccountTotalLeveragePreview({
      positions: [
        { symbol: 'MU/USDT:PERP', marketType: 'FUTURES', quantity: 30, avgEntryPrice: 100 }, // $3,000
        { symbol: 'BTC/USDT:PERP', marketType: 'FUTURES', quantity: 0.04, avgEntryPrice: 100000 }, // $4,000
        { symbol: 'ETH/USDT', marketType: 'SPOT', quantity: 1, avgEntryPrice: 3000 }, // Spot ignored
      ],
      openOrders: [
        {
          status: 'OPEN',
          marketType: 'FUTURES',
          side: 'BUY',
          futuresAction: 'OPEN_LONG',
          quantity: 10,
          price: 100,
        }, // $1,000
        {
          status: 'OPEN',
          marketType: 'FUTURES',
          side: 'SELL',
          futuresAction: 'CLOSE_LONG',
          reduceOnly: true,
          quantity: 30,
          price: 95,
        }, // Reduce-only ignored
      ],
      newOrderNotionalUsd: 2500,
      newOrderMarginUsd: 833.33,
      isNewOrderOpeningFutures: true,
      accountEquityUsd: 4000,
      availableFuturesMarginUsd: 1500,
    });

    // Existing 7000 + Pending 1000 + New 2500 = 10500 / 4000 = 2.625 -> 2.63x
    assert.equal(preview.projectedTotalFuturesNotionalUsd, 10500);
    assert.equal(preview.projectedTotalLeverage, 2.63);
    assert.equal(preview.remainingAvailableMarginUsd, 666.67);
    assert.equal(preview.isHeavyLeverage, true);
  });

  it('evaluates thesis health transitions (UNTRACKED -> VALID -> TAKE_PROFIT_ALERT -> THESIS_BROKEN + nakedRiskWarning)', () => {
    const bullCandles = makeTrendingCandles(60, 100, 0.4);
    const currentUpPrice = bullCandles[bullCandles.length - 1].close; // ~123.6

    // 1. UNTRACKED
    const untracked = evaluateProvenanceHealth({
      provenance: null,
      candles: bullCandles,
      currentPrice: currentUpPrice,
    });
    assert.equal(untracked.status, 'UNTRACKED');

    // 2. VALID
    const prov = createTradeProvenanceRecord({
      symbol: 'MU/USDT:PERP',
      executionMode: 'LIVE',
      marketType: 'FUTURES',
      positionSide: 'LONG',
      quantity: 3.42,
      leverage: 3,
      strategyMode: 'MA_ONLY',
      boundTimeframe: '15m',
      strategyParamsSnapshot: {},
      entryReasonSummary: '15m 双均线多头回踩企稳低吸',
      plannedEntryPrice: 120,
      filledEntryPrice: 120,
      plannedStopLoss: 114,
      plannedTp1: 132,
      plannedTp2: 140,
    });
    const validReport = evaluateProvenanceHealth({
      provenance: prov,
      candles: bullCandles,
      currentPrice: 123.6,
      hasExchangeStopLoss: true,
    });
    assert.equal(validReport.status, 'VALID');
    assert.equal(validReport.boundTimeframe, '15m');

    // 3. TAKE_PROFIT_ALERT (price hits TP1 >= 132)
    const tpReport = evaluateProvenanceHealth({
      provenance: prov,
      candles: bullCandles,
      currentPrice: 133.5,
      hasExchangeStopLoss: true,
    });
    assert.equal(tpReport.status, 'TAKE_PROFIT_ALERT');

    // 4. THESIS_BROKEN + nakedRiskWarning when SL breached with no exchange stop loss
    const bearCandles = makeTrendingCandles(60, 130, -0.4);
    const brokenReport = evaluateProvenanceHealth({
      provenance: prov,
      candles: bearCandles,
      currentPrice: 111.0,
      hasExchangeStopLoss: false,
    });
    assert.equal(brokenReport.status, 'THESIS_BROKEN');
    assert.equal(brokenReport.nakedRiskWarning, true);

    // 5. Pending LIMIT order invalidation & expiry
    const oldOpenProv = createTradeProvenanceRecord({
      symbol: 'SOL/USDT:PERP',
      executionMode: 'LIVE',
      marketType: 'FUTURES',
      positionSide: 'LONG',
      quantity: 10,
      strategyMode: 'MA_ICT_CONFLUENCE',
      boundTimeframe: '15m',
      strategyParamsSnapshot: {},
      entryReasonSummary: '15m FVG 挂单低吸',
      plannedEntryPrice: 140,
      plannedStopLoss: 134,
      invalidationPrice: 134,
      status: 'OPEN',
    });
    const brokenLimit = evaluateProvenanceHealth({
      provenance: oldOpenProv,
      candles: bearCandles,
      currentPrice: 132,
      isOpenOrder: true,
    });
    assert.equal(brokenLimit.status, 'THESIS_BROKEN');
    assert.ok(brokenLimit.reasonCodes.includes('INVALIDATION_BREACHED'));

    // Projection builder for [🎯 还原视图]
    const proj = buildProjectionFromProvenance(prov);
    assert.equal(proj.symbol, 'MU/USDT:PERP');
    assert.equal(proj.timeframe, '15m');
    assert.equal(proj.stopLossPrice, 114);
    assert.equal(proj.tp1Price, 132);
  });

  it('persists, validates, updates, and deletes ledger records safely on disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-ledger-test-'));
    const ledgerPath = path.join(tmpDir, 'ledger.json');
    try {
      const clientId = buildProvenanceClientOrderId({
        strategyMode: 'MA_ICT_CONFLUENCE',
        boundTimeframe: '15m',
        symbol: 'NVDA.US',
        timestampMs: 1_700_000_000_000,
      });
      assert.match(clientId, /^qdp_mic_15m_/);

      const bad = validateProvenanceInput({ symbol: 'INVALID_$$$', quantity: -1 });
      assert.equal(bad.ok, false);

      const rec = createTradeProvenanceRecord({
        symbol: 'NVDA.US',
        executionMode: 'PAPER',
        marketType: 'SPOT',
        positionSide: 'LONG',
        quantity: 10,
        strategyMode: 'MA_ICT_CONFLUENCE',
        boundTimeframe: '1h',
        strategyParamsSnapshot: {},
        entryReasonSummary: '1h 均线+ICT共振放量突破',
        plannedEntryPrice: 135,
        plannedStopLoss: 128,
        plannedTp1: 148,
        clientOrderId: clientId,
      });

      const saved = saveProvenanceRecord(rec, ledgerPath);
      assert.equal(saved.record.id, rec.id);
      assert.equal(listProvenanceRecords(ledgerPath).records.length, 1);

      const updated = updateProvenanceRecord(
        rec.id,
        { status: 'CLOSED', realizedPnlUsd: 130 },
        ledgerPath
      );
      assert.equal(updated?.status, 'CLOSED');
      assert.equal(updated?.realizedPnlUsd, 130);

      assert.equal(deleteProvenanceRecord(rec.id, ledgerPath), true);
      assert.equal(listProvenanceRecords(ledgerPath).records.length, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('builds unified execution journal, strategy win-rate stats, exchange SL detection, and merges fills', () => {
    const prov = createTradeProvenanceRecord({
      symbol: 'MU/USDT:PERP',
      executionMode: 'PAPER',
      marketType: 'FUTURES',
      positionSide: 'LONG',
      quantity: 5,
      leverage: 3,
      strategyMode: 'MA_ONLY',
      boundTimeframe: '15m',
      strategyParamsSnapshot: {},
      entryReasonSummary: '15m 双均线多头回踩',
      plannedEntryPrice: 100,
      filledEntryPrice: 100,
      plannedStopLoss: 96,
      plannedTp1: 110,
      clientOrderId: 'qdp_ma_15m_test1',
    });

    const orders: OrderRecord[] = [
      {
        id: 'ORD-1',
        symbol: 'MU/USDT:PERP',
        exchange: 'binance',
        side: 'BUY',
        type: 'MARKET',
        quantity: 5,
        price: 100,
        marketType: 'FUTURES',
        futuresAction: 'OPEN_LONG',
        leverage: 3,
        source: 'MANUAL',
        executionMode: 'PAPER',
        clientOrderId: 'qdp_ma_15m_test1',
        timestamp: 1_700_000_100,
        notionalUsdt: 500,
        feeUsdt: 0.2,
        status: 'FILLED',
      },
      {
        id: 'ORD-2',
        symbol: 'MU/USDT:PERP',
        exchange: 'binance',
        side: 'SELL',
        type: 'MARKET',
        quantity: 5,
        price: 108,
        marketType: 'FUTURES',
        futuresAction: 'CLOSE_LONG',
        reduceOnly: true,
        leverage: 3,
        source: 'MANUAL',
        executionMode: 'PAPER',
        provenanceId: prov.id,
        timestamp: 1_700_003_700,
        notionalUsdt: 540,
        feeUsdt: 0.2,
        status: 'FILLED',
      },
    ];

    const journal = buildUnifiedExecutionJournal({
      orders,
      provenanceRecords: [prov],
    });
    assert.equal(journal.length, 2);
    const closeEntry = journal.find((j) => j.id === 'ORD-2');
    assert.equal(closeEntry?.realizedPnlUsd, 40);
    assert.equal(closeEntry?.realizedRMultiple, 2);

    const stats = computeStrategyJournalStats(journal);
    assert.equal(stats.length, 1);
    assert.equal(stats[0].key, 'MA_ONLY');
    assert.equal(stats[0].winRatePct, 100);
    assert.equal(stats[0].totalPnlUsd, 40);

    const mergedFills = mergeExecutedOrdersIntoPositionFills({
      symbol: 'MU/USDT',
      existingFills: [],
      orders,
    });
    assert.equal(mergedFills.length, 2);
    assert.equal(mergedFills[0].action, 'OPEN');
    assert.equal(mergedFills[1].action, 'CLOSE');
    assert.equal(mergedFills[1].realizedPnlUsd, 40);

    const protection = detectExchangeProtectionForPosition(
      [
        {
          exchangeOrderId: 'SL-1',
          symbol: 'MU/USDT:PERP',
          nativeSymbol: 'MUUSDT',
          marketType: 'FUTURES',
          side: 'SELL',
          futuresAction: 'CLOSE_LONG',
          type: 'LIMIT',
          price: 95,
          quantity: 5,
          notionalUsdt: 475,
          reduceOnly: true,
          timestamp: 1_700_000_200,
        },
      ],
      { symbol: 'MU/USDT:PERP', side: 'LONG', avgEntryPrice: 100 }
    );
    assert.equal(protection.hasStopLoss, true);
    assert.equal(protection.hasTakeProfit, false);
  });
});
