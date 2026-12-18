import type {
  AnchoredTradeFill,
  Candle,
  OrderRecord,
  PositionTradeAction,
  PositionTradeFill,
  SymbolId,
} from './types.ts';

const USD_LIKE_FEE_ASSETS = new Set(['USDT', 'USDC', 'FDUSD', 'BUSD', 'USD', 'DAI', 'TUSD']);

export const POSITION_ACTION_META: Record<
  PositionTradeAction,
  { label: string; shortLabel: string; color: string }
> = {
  OPEN: { label: '建仓买入', shortLabel: '建仓', color: '#0ECB81' },
  ADD: { label: '加仓买入', shortLabel: '加仓', color: '#10B981' },
  REDUCE: { label: '减仓卖出', shortLabel: '减仓', color: '#F59E0B' },
  CLOSE: { label: '清仓卖出', shortLabel: '清仓', color: '#F6465D' },
};

export interface PositionTransferEvent {
  id?: string;
  timestamp: number;
  direction: 'OUT' | 'IN';
  amount: number;
}

export interface CostBasisResult {
  fills: PositionTradeFill[];
  avgCostPrice: number | null;
  breakevenCostPrice: number | null;
  netPositionQty: number;
  totalBuyQty: number;
  totalSellQty: number;
  buyCount: number;
  sellCount: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number | null;
  unrealizedPnlPct: number | null;
  hasUntrackedQtyGap: boolean;
  unmatchedSellQty: number;
  untrackedOutflowQty: number;
  transferredOutQty: number;
}

function extractBaseAssetFromSymbol(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  let base = upper;
  if (upper.includes('/')) {
    base = upper.split('/')[0] ?? upper;
  } else if (upper.includes('.')) {
    base = upper.split('.')[0] ?? upper;
  }
  if (base.startsWith('LD') && base.length > 2) {
    base = base.slice(2);
  }
  return base;
}

type RawFillInput = Omit<PositionTradeFill, 'action'> & { action?: PositionTradeAction };

interface OutflowAdjustment {
  id: string;
  timestamp: number;
  amount: number;
}

interface ReplayState {
  enriched: PositionTradeFill[];
  runningQty: number;
  avgCost: number;
  lastPositiveAvgCost: number;
  totalBuyQty: number;
  totalSellQty: number;
  buyCount: number;
  sellCount: number;
  realizedPnlUsd: number;
  unmatchedSellQty: number;
  transferredOutQty: number;
}

function replayPositionFills(
  validSorted: RawFillInput[],
  outflows: OutflowAdjustment[]
): ReplayState {
  type StreamItem =
    | { kind: 'FILL'; order: number; timestamp: number; id: string; fill: RawFillInput }
    | { kind: 'OUTFLOW'; order: number; timestamp: number; id: string; amount: number };

  const stream: StreamItem[] = validSorted.map((fill) => ({
    kind: 'FILL',
    // On identical timestamps, apply BUY (0) before OUTFLOW (1) before SELL (2)
    order: fill.side === 'BUY' ? 0 : 2,
    timestamp: fill.timestamp,
    id: fill.id,
    fill,
  }));

  for (const out of outflows) {
    if (!Number.isFinite(out.amount) || out.amount <= 0 || !Number.isFinite(out.timestamp)) continue;
    stream.push({
      kind: 'OUTFLOW',
      order: 1,
      timestamp: out.timestamp,
      id: out.id,
      amount: out.amount,
    });
  }

  stream.sort(
    (a, b) => a.timestamp - b.timestamp || a.order - b.order || a.id.localeCompare(b.id)
  );

  let runningQty = 0;
  let avgCost = 0;
  let lastPositiveAvgCost = 0;
  let totalBuyQty = 0;
  let totalSellQty = 0;
  let buyCount = 0;
  let sellCount = 0;
  let realizedPnlUsd = 0;
  let unmatchedSellQty = 0;
  let transferredOutQty = 0;

  const enriched: PositionTradeFill[] = [];

  for (const item of stream) {
    if (item.kind === 'OUTFLOW') {
      // Confirmed transfer out of Spot wallet (e.g. MAIN_FUNDING):
      // Removes shares at current moving-average cost with $0 realized PnL (transfers are not sales),
      // preventing stale phantom inventory from poisoning the cost basis of subsequent fresh trades.
      const removedQty = Math.min(item.amount, runningQty);
      if (removedQty > 1e-10) {
        runningQty = Math.max(0, runningQty - removedQty);
        transferredOutQty += removedQty;
        if (runningQty <= 1e-8) {
          runningQty = 0;
          avgCost = 0;
        }
      }
      continue;
    }

    const fill = item.fill;
    const fee = Number.isFinite(fill.fee) && fill.fee > 0 ? fill.fee : 0;
    const feeAssetUpper = (fill.feeAsset ?? '').toUpperCase();
    const baseAssetUpper = extractBaseAssetFromSymbol(fill.symbol);
    const isQuoteFee = !feeAssetUpper || USD_LIKE_FEE_ASSETS.has(feeAssetUpper);
    const isBaseFee = Boolean(feeAssetUpper) && feeAssetUpper === baseAssetUpper;
    const feeUsd = isQuoteFee ? fee : 0;
    const quoteQty =
      Number.isFinite(fill.quoteQty) && fill.quoteQty > 0
        ? fill.quoteQty
        : fill.price * fill.quantity;

    if (fill.side === 'BUY') {
      const action: PositionTradeAction = runningQty <= 1e-8 ? 'OPEN' : 'ADD';
      // On Binance spot buys, commission is typically deducted from received base asset (e.g. GOOGLB/BTC)
      const netReceivedQty = isBaseFee
        ? Math.max(fill.quantity * 0.5, fill.quantity - fee)
        : fill.quantity;
      const newQty = runningQty + netReceivedQty;
      const prevCostNotional = runningQty * avgCost;
      const buyCostNotional = quoteQty + feeUsd;
      avgCost = newQty > 0 ? (prevCostNotional + buyCostNotional) / newQty : fill.price;
      runningQty = newQty;
      if (avgCost > 0) {
        lastPositiveAvgCost = avgCost;
      }
      totalBuyQty += netReceivedQty;
      buyCount += 1;

      enriched.push({
        ...fill,
        quoteQty,
        fee,
        action,
        runningQtyAfter: Number(runningQty.toFixed(8)),
        avgCostAfter: Number(avgCost.toFixed(8)),
      });
    } else {
      const qtyBefore = runningQty;
      const priorCost = avgCost > 0 ? avgCost : lastPositiveAvgCost;
      const matchedQty = Math.min(fill.quantity, qtyBefore);
      if (fill.quantity > qtyBefore + 1e-8) {
        unmatchedSellQty += fill.quantity - qtyBefore;
      }
      // Prorate sell commission to only the matched portion so deposits/untracked transfers
      // never distort realized PnL with full-order fees.
      const matchedFeeUsd =
        fill.quantity > 0 && matchedQty > 0 ? feeUsd * (matchedQty / fill.quantity) : 0;
      const tradeRealized =
        priorCost > 0 && matchedQty > 0
          ? (fill.price - priorCost) * matchedQty - matchedFeeUsd
          : 0;
      realizedPnlUsd += tradeRealized;
      runningQty = Math.max(0, runningQty - fill.quantity);
      const action: PositionTradeAction = runningQty <= 1e-8 ? 'CLOSE' : 'REDUCE';
      const avgCostAfter = runningQty <= 1e-8 ? null : Number(avgCost.toFixed(8));
      if (runningQty <= 1e-8) {
        avgCost = 0;
      }
      totalSellQty += fill.quantity;
      sellCount += 1;

      enriched.push({
        ...fill,
        quoteQty,
        fee,
        action,
        runningQtyAfter: Number(runningQty.toFixed(8)),
        avgCostAfter,
        realizedPnlUsd: Number(tradeRealized.toFixed(4)),
      });
    }
  }

  return {
    enriched,
    runningQty,
    avgCost,
    lastPositiveAvgCost,
    totalBuyQty,
    totalSellQty,
    buyCount,
    sellCount,
    realizedPnlUsd,
    unmatchedSellQty,
    transferredOutQty,
  };
}

/**
 * Pure moving-average cost basis calculator.
 * Chronologically replays spot BUY/SELL fills to compute:
 * - OPEN / ADD / REDUCE / CLOSE tags for every historical trade
 * - Weighted average cost price after every trade and at current state (handling both quote-asset and base-asset fees)
 * - Breakeven (diluted) cost price factoring in realized PnL
 * - Realized PnL, unrealized PnL ($ and %), and wallet-vs-trade coverage gap detection
 * - Strictly excludes deposits/transfers with no prior buy cost from realized PnL (matchedQty = min(sell, runningQty))
 * - Reconciles confirmed unreturned outflow transfers (e.g. MAIN_FUNDING) and dust-sweep checkpoints so phantom
 *   inventory never poisons the cost basis of later fresh round-trip trades.
 */
export function computePositionCostBasis(
  rawFills: RawFillInput[],
  options?: {
    currentQty?: number;
    currentPrice?: number;
    transfers?: PositionTransferEvent[];
  }
): CostBasisResult {
  const validSorted = rawFills
    .filter(
      (f) =>
        Number.isFinite(f.price) &&
        f.price > 0 &&
        Number.isFinite(f.quantity) &&
        f.quantity > 0 &&
        Number.isFinite(f.timestamp)
    )
    .sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));

  let state = replayPositionFills(validSorted, []);
  const acceptedOutflows: OutflowAdjustment[] = [];

  const hasKnownCurrentQty =
    options?.currentQty !== undefined &&
    Number.isFinite(options.currentQty) &&
    options.currentQty >= 0;

  if (hasKnownCurrentQty && validSorted.length > 0) {
    const knownQty = options!.currentQty!;
    const firstFillTs = validSorted[0].timestamp;
    const tryAcceptOutflow = (candidate: OutflowAdjustment): boolean => {
      const remainingGap = state.runningQty - knownQty;
      if (remainingGap <= 1e-6) return false;

      const amountsToTry =
        candidate.amount > remainingGap + 1e-6
          ? [candidate.amount, remainingGap]
          : [candidate.amount];

      for (const amt of amountsToTry) {
        if (amt <= 1e-6) continue;
        const trialList = [...acceptedOutflows, { ...candidate, amount: amt }];
        const trial = replayPositionFills(validSorted, trialList);
        // Three strict accounting invariants:
        // 1. Never break a real subsequent spot/convert sale (unmatchedSellQty must not rise)
        // 2. Never push ending reconstructed balance below actual live wallet balance
        // 3. Must strictly reduce the unexplained phantom inventory gap
        const preservesSubsequentSells = trial.unmatchedSellQty <= state.unmatchedSellQty + 1e-4;
        const staysAboveLiveWallet = trial.runningQty >= knownQty - 1e-4;
        const reducesPhantomGap = trial.runningQty < state.runningQty - 1e-6;
        if (preservesSubsequentSells && staysAboveLiveWallet && reducesPhantomGap) {
          acceptedOutflows.push({ ...candidate, amount: amt });
          state = trial;
          return true;
        }
      }
      return false;
    };

    // Phase A: Reconcile explicit OUT transfer events (e.g. Binance MAIN_FUNDING)
    if (state.runningQty - knownQty > 1e-6 && (options?.transfers?.length ?? 0) > 0) {
      const outTransfers = (options?.transfers ?? [])
        .filter(
          (t) =>
            t.direction === 'OUT' &&
            Number.isFinite(t.amount) &&
            t.amount > 0 &&
            Number.isFinite(t.timestamp) &&
            t.timestamp >= firstFillTs - 60
        )
        .sort((a, b) => a.timestamp - b.timestamp);

      for (let i = 0; i < outTransfers.length; i++) {
        if (state.runningQty - knownQty <= 1e-6) break;
        const t = outTransfers[i];
        tryAcceptOutflow({
          id: t.id ?? `tr-out-${i}-${t.timestamp}`,
          timestamp: t.timestamp,
          amount: t.amount,
        });
      }
    }

    // Phase B: Dust-sweep zero-out fallback when transfer records are unavailable/expired,
    // yet an unexplained phantom outflow gap still persists after a tiny Convert dust sweep (< $2).
    if (state.runningQty - knownQty > 1e-4) {
      const dustSweeps = state.enriched.filter(
        (f) =>
          f.side === 'SELL' &&
          Boolean(f.nativeSymbol?.startsWith('CONVERT(')) &&
          f.quoteQty > 0 &&
          f.quoteQty < 2.0 &&
          (f.runningQtyAfter ?? 0) > knownQty + 1e-4
      );
      for (let i = 0; i < dustSweeps.length; i++) {
        const remainingGap = state.runningQty - knownQty;
        if (remainingGap <= 1e-4) break;
        const sweep = dustSweeps[i];
        const excessAtSweep = Math.min(remainingGap, (sweep.runningQtyAfter ?? 0) - knownQty);
        if (excessAtSweep > 1e-4) {
          tryAcceptOutflow({
            id: `dust-zero-${i}-${sweep.timestamp}`,
            timestamp: sweep.timestamp + 1,
            amount: excessAtSweep,
          });
        }
      }
    }
  }

  const {
    enriched,
    runningQty,
    avgCost,
    lastPositiveAvgCost,
    totalBuyQty,
    totalSellQty,
    buyCount,
    sellCount,
    realizedPnlUsd,
    unmatchedSellQty,
    transferredOutQty,
  } = state;

  const effectiveQty = hasKnownCurrentQty ? options!.currentQty! : runningQty;

  let avgCostPrice: number | null = null;
  if (runningQty > 1e-8 && avgCost > 0) {
    avgCostPrice = Number(avgCost.toFixed(8));
  } else if (effectiveQty > 1e-8 && lastPositiveAvgCost > 0) {
    // e.g. spot tokens moved into Binance Flexible Earn (LD*) or partial transfer
    avgCostPrice = Number(lastPositiveAvgCost.toFixed(8));
  }

  let breakevenCostPrice: number | null = null;
  if (avgCostPrice !== null && avgCostPrice > 0 && effectiveQty > 1e-8) {
    const rawBreakeven = (avgCostPrice * effectiveQty - realizedPnlUsd) / effectiveQty;
    breakevenCostPrice = rawBreakeven > 0 ? Number(rawBreakeven.toFixed(8)) : 0;
  }

  const untrackedOutflowQty = hasKnownCurrentQty
    ? Math.max(0, runningQty - options!.currentQty!)
    : 0;

  const qtyScale = Math.max(options?.currentQty ?? 0, totalBuyQty, totalSellQty, 1e-9);
  const hasUntrackedQtyGap =
    (hasKnownCurrentQty && Math.abs(options!.currentQty! - runningQty) / qtyScale > 0.03) ||
    unmatchedSellQty / qtyScale > 0.03;

  let unrealizedPnlUsd: number | null = null;
  let unrealizedPnlPct: number | null = null;
  if (
    avgCostPrice !== null &&
    avgCostPrice > 0 &&
    effectiveQty > 1e-8 &&
    options?.currentPrice !== undefined &&
    Number.isFinite(options.currentPrice) &&
    options.currentPrice > 0
  ) {
    unrealizedPnlUsd = Number(((options.currentPrice - avgCostPrice) * effectiveQty).toFixed(4));
    unrealizedPnlPct = Number(
      (((options.currentPrice - avgCostPrice) / avgCostPrice) * 100).toFixed(4)
    );
  }

  return {
    fills: enriched,
    avgCostPrice,
    breakevenCostPrice,
    netPositionQty: Number(runningQty.toFixed(8)),
    totalBuyQty: Number(totalBuyQty.toFixed(8)),
    totalSellQty: Number(totalSellQty.toFixed(8)),
    buyCount,
    sellCount,
    realizedPnlUsd: Number(realizedPnlUsd.toFixed(4)),
    unrealizedPnlUsd,
    unrealizedPnlPct,
    hasUntrackedQtyGap,
    unmatchedSellQty: Number(unmatchedSellQty.toFixed(8)),
    untrackedOutflowQty: Number(untrackedOutflowQty.toFixed(8)),
    transferredOutQty: Number(transferredOutQty.toFixed(8)),
  };
}

/**
 * Converts local/paper filled orders for a specific symbol into enriched PositionTradeFill records.
 */
export function convertPaperOrdersToFills(
  orders: OrderRecord[],
  symbol: SymbolId
): CostBasisResult {
  const filledForSymbol = orders
    .filter((o) => o.symbol === symbol && o.status === 'FILLED' && o.quantity > 0 && o.price > 0)
    .map((o) => ({
      id: o.id,
      symbol: o.symbol,
      nativeSymbol: o.nativeSymbol,
      venueId: o.exchange,
      side: o.side,
      price: o.price,
      quantity: o.quantity,
      quoteQty: o.notionalUsdt > 0 ? o.notionalUsdt : o.price * o.quantity,
      fee: o.feeUsdt ?? 0,
      feeAsset: 'USDT',
      timestamp: o.timestamp,
      source:
        o.executionChannel === 'LIVE_API' || o.executionChannel === 'TESTNET_API'
          ? ('LIVE_EXCHANGE' as const)
          : ('PAPER_SIM' as const),
    }));

  return computePositionCostBasis(filledForSymbol);
}

/**
 * Anchors historical trade fills onto visible K-line candle timestamps so they can be
 * rendered as buy/add/reduce/close markers directly on TradingView Lightweight Charts.
 */
export function anchorTradeFillsToCandles(
  fills: PositionTradeFill[],
  candles: Candle[]
): AnchoredTradeFill[] {
  if (candles.length === 0 || fills.length === 0) {
    return fills.map((f) => ({
      ...f,
      inChartWindow: false,
      anchoredCandleTime: null,
      anchoredCandleIndex: null,
    }));
  }

  const barStep =
    candles.length >= 2 ? Math.max(60, candles[1].time - candles[0].time) : 3600;
  const firstTime = candles[0].time;
  const lastTime = candles[candles.length - 1].time;

  return fills.map((fill) => {
    if (fill.timestamp < firstTime - barStep * 0.5 || fill.timestamp > lastTime + barStep) {
      return {
        ...fill,
        inChartWindow: false,
        anchoredCandleTime: null,
        anchoredCandleIndex: null,
      };
    }

    let matchedIdx = 0;
    if (fill.timestamp >= lastTime) {
      matchedIdx = candles.length - 1;
    } else if (fill.timestamp <= firstTime) {
      matchedIdx = 0;
    } else {
      let lo = 0;
      let hi = candles.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (candles[mid].time <= fill.timestamp) {
          matchedIdx = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
    }

    return {
      ...fill,
      inChartWindow: true,
      anchoredCandleTime: candles[matchedIdx].time,
      anchoredCandleIndex: matchedIdx,
    };
  });
}
