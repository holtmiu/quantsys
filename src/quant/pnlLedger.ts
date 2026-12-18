import type {
  ExchangeId,
  PositionRecord,
  PositionTradeFill,
  SymbolId,
  UnifiedPnlAssetSummary,
  UnifiedPnlBucketSummary,
  UnifiedPnlCapitalFlowSummary,
  UnifiedPnlDailyPoint,
  UnifiedPnlLedgerPayload,
  UnifiedPnlMarketBucket,
  UnifiedPnlTradeRow,
  VenueReadinessItem,
} from './types.ts';

const KNOWN_TOKENIZED_STOCK_ASSETS = new Set([
  'GOOGLB',
  'SOXLB',
  'AAPLB',
  'TSLAB',
  'NVDAB',
  'MSFTB',
  'AMZNB',
  'METAB',
  'COINB',
  'MSTRB',
  'NFLXB',
  'AMDB',
  'INTCB',
  'MUB',
  'PLTRB',
  'SPY',
  'QQQ',
  'NVDA',
  'AAPL',
  'TSLA',
  'GOOGL',
  'MSFT',
  'AMZN',
  'META',
  'SOXL',
  'MU',
]);

const KNOWN_CRYPTO_ENDING_WITH_B = new Set([
  'BNB',
  'ARB',
  'SHIB',
  'STRB',
  'SNB',
  'WLD',
  'MOB',
  'VIB',
  'BGB',
  'OKB',
  'HTB',
  'CROB',
]);

/**
 * Classifies a non-futures symbol or base asset as STOCK_SPOT (tokenized equities, US/HK/CN stocks)
 * vs CRYPTO_SPOT (native crypto spot assets).
 */
export function classifySpotMarketBucket(symbolOrAsset: string): 'STOCK_SPOT' | 'CRYPTO_SPOT' {
  const upper = symbolOrAsset.trim().toUpperCase();
  if (
    upper.endsWith('.US') ||
    upper.endsWith('.HK') ||
    upper.endsWith('.SH') ||
    upper.endsWith('.SZ')
  ) {
    return 'STOCK_SPOT';
  }
  const base = upper.includes('/') ? upper.split('/')[0].trim() : upper.split('.')[0].trim();
  const cleanBase = base.startsWith('LD') && base.length > 2 ? base.slice(2) : base;

  if (KNOWN_TOKENIZED_STOCK_ASSETS.has(cleanBase)) {
    return 'STOCK_SPOT';
  }
  if (
    !KNOWN_CRYPTO_ENDING_WITH_B.has(cleanBase) &&
    /^[A-Z]{3,5}B$/.test(cleanBase) &&
    cleanBase.length >= 4
  ) {
    return 'STOCK_SPOT';
  }
  return 'CRYPTO_SPOT';
}

export interface SpotAssetLedgerInput {
  asset: string;
  symbol: string;
  marketBucket?: 'STOCK_SPOT' | 'CRYPTO_SPOT';
  fills: PositionTradeFill[];
  currentQty: number;
  currentPriceUsd: number | null;
  avgCostUsd: number | null;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  commissionUsd?: number;
  costSource?: 'EXCHANGE_TRADES' | 'PAPER_SIM' | 'UNAVAILABLE';
  unmatchedSellQty?: number;
  untrackedOutflowQty?: number;
  transferredOutQty?: number;
  hasReconciliationGap?: boolean;
  reconciliationNote?: string;
}

export interface FuturesIncomeLedgerInput {
  id: string;
  symbol: string;
  incomeType: 'REALIZED_PNL' | 'FUNDING_FEE' | 'COMMISSION' | 'INSURANCE_CLEAR' | 'OTHER';
  incomeUsd: number;
  timestamp: number;
  channelNote?: string;
}

export interface FuturesTradeLedgerInput {
  id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  price: number;
  quantity: number;
  quoteQty: number;
  realizedPnlUsd: number;
  commissionUsd: number;
  timestamp: number;
  channelNote?: string;
}

export interface FuturesOpenPositionInput {
  symbol: string;
  side: 'LONG' | 'SHORT';
  quantity: number;
  avgEntryPrice: number;
  markPrice: number;
  marketValueUsd: number;
  unrealizedPnlUsd: number;
}

export interface AggregateUnifiedPnlInput {
  venueId: ExchangeId;
  environment: VenueReadinessItem['environment'];
  lookbackDays: number;
  totalEquityUsd: number;
  futuresSyncMode: UnifiedPnlLedgerPayload['futuresSyncMode'];
  spotAssets: SpotAssetLedgerInput[];
  futuresIncomes?: FuturesIncomeLedgerInput[];
  futuresTrades?: FuturesTradeLedgerInput[];
  futuresOpenPositions?: FuturesOpenPositionInput[];
  futuresCapitalFlow?: UnifiedPnlCapitalFlowSummary;
  diagnostics?: string[];
  nowSec?: number;
}

const r2 = (v: number): number => (Number.isFinite(v) ? Number(v.toFixed(2)) : 0);
const r4 = (v: number): number => (Number.isFinite(v) ? Number(v.toFixed(4)) : 0);

function toDateKeyUtc8(tsSec: number): string {
  // Format in UTC+8 (CN trading day) for intuitive daily PnL curves
  const d = new Date((tsSec + 8 * 3600) * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function normalizeFuturesCanonicalSymbol(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (!upper) return 'UNKNOWN:PERP';
  if (upper.includes(':PERP')) return upper;
  if (upper.includes('/')) return `${upper}:PERP`;
  for (const q of ['USDT', 'USDC', 'FDUSD', 'BUSD']) {
    if (upper.endsWith(q) && upper.length > q.length) {
      return `${upper.slice(0, -q.length)}/${q}:PERP`;
    }
  }
  return `${upper}/USDT:PERP`;
}

export function aggregateUnifiedPnlLedger(input: AggregateUnifiedPnlInput): UnifiedPnlLedgerPayload {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const assetSummaries: UnifiedPnlAssetSummary[] = [];
  const allTrades: UnifiedPnlTradeRow[] = [];

  let grossProfitUsd = 0;
  let grossLossUsd = 0;

  const dailyBuckets = new Map<
    string,
    { spot: number; stockSpot: number; futures: number }
  >();
  const addDaily = (tsSec: number, bucket: UnifiedPnlMarketBucket, pnlUsd: number) => {
    if (!Number.isFinite(tsSec) || tsSec <= 0 || !Number.isFinite(pnlUsd) || Math.abs(pnlUsd) < 1e-6) {
      return;
    }
    const key = toDateKeyUtc8(tsSec);
    const cur = dailyBuckets.get(key) ?? { spot: 0, stockSpot: 0, futures: 0 };
    if (bucket === 'STOCK_SPOT') cur.stockSpot += pnlUsd;
    else if (bucket === 'CRYPTO_SPOT') cur.spot += pnlUsd;
    else cur.futures += pnlUsd;
    dailyBuckets.set(key, cur);
  };

  // 1. Aggregate Spot & Tokenized Stock assets
  for (const item of input.spotAssets) {
    const marketBucket = item.marketBucket ?? classifySpotMarketBucket(item.symbol || item.asset);
    const fills = [...(item.fills ?? [])].sort((a, b) => a.timestamp - b.timestamp);

    let buyCount = 0;
    let sellCount = 0;
    let winCount = 0;
    let lossCount = 0;
    let totalBuyNotionalUsd = 0;
    let totalSellNotionalUsd = 0;
    let feeUsdAcc = 0;
    let lastTradeTime: number | null = null;

    for (const f of fills) {
      if (f.side === 'BUY') {
        buyCount += 1;
        totalBuyNotionalUsd += f.quoteQty;
      } else {
        sellCount += 1;
        totalSellNotionalUsd += f.quoteQty;
      }
      if (lastTradeTime === null || f.timestamp > lastTradeTime) {
        lastTradeTime = f.timestamp;
      }

      // Estimate per-fill fee in USD when feeAsset is quote or base
      let fillFeeUsd = 0;
      const fa = (f.feeAsset ?? '').toUpperCase();
      if (f.fee > 0) {
        if (fa === 'USDT' || fa === 'USDC' || fa === 'FDUSD' || fa === 'USD' || fa === 'BUSD') {
          fillFeeUsd = f.fee;
        } else if (fa === item.asset.toUpperCase()) {
          fillFeeUsd = f.fee * f.price;
        }
      }
      feeUsdAcc += fillFeeUsd;

      const rp = Number.isFinite(f.realizedPnlUsd ?? NaN) ? (f.realizedPnlUsd ?? 0) : 0;
      if (f.side === 'SELL' && Math.abs(rp) >= 0.005) {
        if (rp > 0) {
          winCount += 1;
          grossProfitUsd += rp;
        } else {
          lossCount += 1;
          grossLossUsd += Math.abs(rp);
        }
        addDaily(f.timestamp, marketBucket, rp);
      }

      allTrades.push({
        id: f.id,
        symbol: item.symbol,
        asset: item.asset,
        marketBucket,
        side: f.side,
        action: f.action,
        price: f.price,
        quantity: f.quantity,
        quoteQty: r2(f.quoteQty),
        feeUsd: r4(fillFeeUsd),
        realizedPnlUsd: r4(rp),
        timestamp: f.timestamp,
        source: f.source,
        channelNote: f.nativeSymbol?.startsWith('CONVERT(')
          ? '币安闪兑'
          : f.source === 'PAPER_SIM'
            ? '模拟撮合'
            : '现货撮合',
      });
    }

    const commissionUsd =
      item.commissionUsd !== undefined && Number.isFinite(item.commissionUsd)
        ? item.commissionUsd
        : feeUsdAcc;
    const marketValueUsd =
      item.currentQty > 0 && item.currentPriceUsd && item.currentPriceUsd > 0
        ? item.currentQty * item.currentPriceUsd
        : 0;
    const realizedPnlUsd = Number.isFinite(item.realizedPnlUsd) ? item.realizedPnlUsd : 0;
    const unrealizedPnlUsd = Number.isFinite(item.unrealizedPnlUsd) ? item.unrealizedPnlUsd : 0;
    const totalPnlUsd = realizedPnlUsd + unrealizedPnlUsd;

    // Only keep assets that have actual trade activity or active market value >= $1
    if (fills.length === 0 && marketValueUsd < 1 && Math.abs(totalPnlUsd) < 0.01) {
      continue;
    }

    const denom = Math.max(totalBuyNotionalUsd, marketValueUsd);
    const roiPct = denom > 1 ? r2((totalPnlUsd / denom) * 100) : null;

    assetSummaries.push({
      symbol: item.symbol,
      asset: item.asset,
      marketBucket,
      tradeCount: fills.length,
      buyCount,
      sellCount,
      winCount,
      lossCount,
      currentQty: item.currentQty,
      avgCostUsd: item.avgCostUsd,
      currentPriceUsd: item.currentPriceUsd,
      marketValueUsd: r2(marketValueUsd),
      totalBuyNotionalUsd: r2(totalBuyNotionalUsd),
      totalSellNotionalUsd: r2(totalSellNotionalUsd),
      realizedPnlUsd: r2(realizedPnlUsd),
      unrealizedPnlUsd: r2(unrealizedPnlUsd),
      fundingFeeUsd: 0,
      commissionUsd: r2(commissionUsd),
      totalPnlUsd: r2(totalPnlUsd),
      roiPct,
      lastTradeTime,
      costSource: item.costSource ?? (fills.length > 0 ? 'EXCHANGE_TRADES' : 'UNAVAILABLE'),
      unmatchedSellQty: item.unmatchedSellQty,
      untrackedOutflowQty: item.untrackedOutflowQty,
      transferredOutQty: item.transferredOutQty,
      hasReconciliationGap: item.hasReconciliationGap,
      reconciliationNote: item.reconciliationNote,
    });
  }

  // 2. Aggregate Futures (exact PAPI/FAPI trades & incomes OR SAPI capital-flow estimate)
  const futuresBySym = new Map<
    string,
    {
      symbol: string;
      asset: string;
      tradeCount: number;
      buyCount: number;
      sellCount: number;
      winCount: number;
      lossCount: number;
      currentQty: number;
      avgCostUsd: number | null;
      currentPriceUsd: number | null;
      marketValueUsd: number;
      totalBuyNotionalUsd: number;
      totalSellNotionalUsd: number;
      realizedPnlUsd: number;
      unrealizedPnlUsd: number;
      fundingFeeUsd: number;
      commissionUsd: number;
      lastTradeTime: number | null;
    }
  >();

  const ensureFut = (rawSymbol: string) => {
    const sym = normalizeFuturesCanonicalSymbol(rawSymbol);
    let rec = futuresBySym.get(sym);
    if (!rec) {
      rec = {
        symbol: sym,
        asset: sym.split('/')[0],
        tradeCount: 0,
        buyCount: 0,
        sellCount: 0,
        winCount: 0,
        lossCount: 0,
        currentQty: 0,
        avgCostUsd: null,
        currentPriceUsd: null,
        marketValueUsd: 0,
        totalBuyNotionalUsd: 0,
        totalSellNotionalUsd: 0,
        realizedPnlUsd: 0,
        unrealizedPnlUsd: 0,
        fundingFeeUsd: 0,
        commissionUsd: 0,
        lastTradeTime: null,
      };
      futuresBySym.set(sym, rec);
    }
    return rec;
  };

  const hasExactFuturesTrades = (input.futuresTrades?.length ?? 0) > 0;
  const hasExactFuturesIncomes = (input.futuresIncomes?.length ?? 0) > 0;

  if (hasExactFuturesTrades) {
    for (const ft of input.futuresTrades ?? []) {
      const rec = ensureFut(ft.symbol);
      rec.tradeCount += 1;
      if (ft.side === 'BUY') {
        rec.buyCount += 1;
        rec.totalBuyNotionalUsd += ft.quoteQty;
      } else {
        rec.sellCount += 1;
        rec.totalSellNotionalUsd += ft.quoteQty;
      }
      rec.realizedPnlUsd += ft.realizedPnlUsd;
      rec.commissionUsd += Math.abs(ft.commissionUsd);
      if (rec.lastTradeTime === null || ft.timestamp > rec.lastTradeTime) {
        rec.lastTradeTime = ft.timestamp;
      }
      if (Math.abs(ft.realizedPnlUsd) >= 0.005) {
        if (ft.realizedPnlUsd > 0) {
          rec.winCount += 1;
          grossProfitUsd += ft.realizedPnlUsd;
        } else {
          rec.lossCount += 1;
          grossLossUsd += Math.abs(ft.realizedPnlUsd);
        }
        addDaily(ft.timestamp, 'FUTURES', ft.realizedPnlUsd - Math.abs(ft.commissionUsd));
      } else if (Math.abs(ft.commissionUsd) >= 0.005) {
        addDaily(ft.timestamp, 'FUTURES', -Math.abs(ft.commissionUsd));
      }

      allTrades.push({
        id: ft.id,
        symbol: rec.symbol,
        asset: rec.asset,
        marketBucket: 'FUTURES',
        side: ft.side,
        action: Math.abs(ft.realizedPnlUsd) > 1e-6 ? 'CLOSE' : 'OPEN',
        price: ft.price,
        quantity: ft.quantity,
        quoteQty: r2(ft.quoteQty),
        feeUsd: r4(Math.abs(ft.commissionUsd)),
        realizedPnlUsd: r4(ft.realizedPnlUsd),
        timestamp: ft.timestamp,
        source: input.futuresSyncMode === 'PAPER_SIM' ? 'PAPER_SIM' : 'LIVE_EXCHANGE',
        channelNote:
          ft.channelNote ??
          (input.futuresSyncMode === 'PAPI_EXACT'
            ? '统一账户合约'
            : input.futuresSyncMode === 'PAPER_SIM'
              ? '模拟合约'
              : 'U本位合约'),
      });
    }
  }

  // Merge Futures income ledger:
  // - Always include FUNDING_FEE and INSURANCE_CLEAR.
  // - Include REALIZED_PNL and COMMISSION when a symbol has no userTrades, OR when the income row
  //   predates the earliest fetched userTrade for that symbol (preventing silent drops when userTrades
  //   hits Binance's per-call limit or returns only a more recent subset of the lookback window).
  if (hasExactFuturesIncomes) {
    const earliestTradeTsBySym = new Map<string, number>();
    for (const t of input.futuresTrades ?? []) {
      const sym = normalizeFuturesCanonicalSymbol(t.symbol);
      const prev = earliestTradeTsBySym.get(sym);
      if (prev === undefined || t.timestamp < prev) {
        earliestTradeTsBySym.set(sym, t.timestamp);
      }
    }
    for (const inc of input.futuresIncomes ?? []) {
      const sym = normalizeFuturesCanonicalSymbol(inc.symbol || 'UM_ACCOUNT');
      const rec = ensureFut(sym);
      if (rec.lastTradeTime === null || inc.timestamp > rec.lastTradeTime) {
        rec.lastTradeTime = inc.timestamp;
      }

      const earliestTradeTs = earliestTradeTsBySym.get(sym);
      const uncoveredByUserTrades =
        earliestTradeTs === undefined || inc.timestamp < earliestTradeTs - 5;

      if (inc.incomeType === 'FUNDING_FEE') {
        rec.fundingFeeUsd += inc.incomeUsd;
        addDaily(inc.timestamp, 'FUTURES', inc.incomeUsd);
      } else if (inc.incomeType === 'REALIZED_PNL' && uncoveredByUserTrades) {
        rec.realizedPnlUsd += inc.incomeUsd;
        rec.tradeCount += 1;
        if (inc.incomeUsd > 0.005) {
          rec.winCount += 1;
          grossProfitUsd += inc.incomeUsd;
        } else if (inc.incomeUsd < -0.005) {
          rec.lossCount += 1;
          grossLossUsd += Math.abs(inc.incomeUsd);
        }
        addDaily(inc.timestamp, 'FUTURES', inc.incomeUsd);
        allTrades.push({
          id: inc.id,
          symbol: rec.symbol,
          asset: rec.asset,
          marketBucket: 'FUTURES',
          side: inc.incomeUsd >= 0 ? 'SELL' : 'BUY',
          action: 'INCOME',
          price: 0,
          quantity: 0,
          quoteQty: 0,
          feeUsd: 0,
          realizedPnlUsd: r4(inc.incomeUsd),
          timestamp: inc.timestamp,
          source: 'LIVE_EXCHANGE',
          channelNote: inc.channelNote ?? '合约已实现盈亏',
        });
      } else if (inc.incomeType === 'COMMISSION' && uncoveredByUserTrades) {
        const absFee = Math.abs(inc.incomeUsd);
        rec.commissionUsd += absFee;
        addDaily(inc.timestamp, 'FUTURES', -absFee);
      } else if (inc.incomeType === 'INSURANCE_CLEAR') {
        rec.realizedPnlUsd += inc.incomeUsd;
        addDaily(inc.timestamp, 'FUTURES', inc.incomeUsd);
      }
    }
  }

  for (const pos of input.futuresOpenPositions ?? []) {
    if (!Number.isFinite(pos.quantity) || Math.abs(pos.quantity) <= 0) continue;
    const rec = ensureFut(pos.symbol);
    rec.currentQty = Math.abs(pos.quantity);
    rec.avgCostUsd = pos.avgEntryPrice > 0 ? pos.avgEntryPrice : rec.avgCostUsd;
    rec.currentPriceUsd = pos.markPrice > 0 ? pos.markPrice : rec.currentPriceUsd;
    rec.marketValueUsd = Math.abs(pos.marketValueUsd);
    rec.unrealizedPnlUsd += pos.unrealizedPnlUsd;
  }

  for (const rec of futuresBySym.values()) {
    const totalPnlUsd = rec.realizedPnlUsd + rec.unrealizedPnlUsd + rec.fundingFeeUsd - rec.commissionUsd;
    const denom = Math.max(rec.totalBuyNotionalUsd, rec.totalSellNotionalUsd, rec.marketValueUsd);
    assetSummaries.push({
      symbol: rec.symbol,
      asset: rec.asset,
      marketBucket: 'FUTURES',
      tradeCount: rec.tradeCount,
      buyCount: rec.buyCount,
      sellCount: rec.sellCount,
      winCount: rec.winCount,
      lossCount: rec.lossCount,
      currentQty: rec.currentQty,
      avgCostUsd: rec.avgCostUsd,
      currentPriceUsd: rec.currentPriceUsd,
      marketValueUsd: r2(rec.marketValueUsd),
      totalBuyNotionalUsd: r2(rec.totalBuyNotionalUsd),
      totalSellNotionalUsd: r2(rec.totalSellNotionalUsd),
      realizedPnlUsd: r2(rec.realizedPnlUsd),
      unrealizedPnlUsd: r2(rec.unrealizedPnlUsd),
      fundingFeeUsd: r2(rec.fundingFeeUsd),
      commissionUsd: r2(rec.commissionUsd),
      totalPnlUsd: r2(totalPnlUsd),
      roiPct: denom > 1 ? r2((totalPnlUsd / denom) * 100) : null,
      lastTradeTime: rec.lastTradeTime,
      costSource: input.futuresSyncMode === 'PAPER_SIM' ? 'PAPER_SIM' : 'EXCHANGE_TRADES',
    });
  }

  // Tier 3 SAPI Capital Flow fallback for Futures/Portfolio Margin when exact PAPI/FAPI trades aren't accessible.
  // CRITICAL ACCOUNTING RULE: Never mix an incomplete transfer-balance difference (equity - partial transfers)
  // into grandTotal.totalNetPnlUsd or realizedPnlUsd, because missing Funding/C2C/Margin transfers or collateral
  // haircuts would falsely turn deposits/transfers into fake profit or loss.
  const useCapitalFlowFutures =
    input.futuresSyncMode === 'SAPI_CAPITAL_FLOW' &&
    futuresBySym.size === 0 &&
    Boolean(input.futuresCapitalFlow) &&
    (input.futuresCapitalFlow!.netTransferredUsd > 0 || input.futuresCapitalFlow!.currentEquityUsd > 0);

  const normalizedCapitalFlow: UnifiedPnlCapitalFlowSummary | undefined = input.futuresCapitalFlow
    ? {
        ...input.futuresCapitalFlow,
        excludedFromTotalPnl: useCapitalFlowFutures,
      }
    : undefined;

  // Sort asset summaries by absolute impact
  assetSummaries.sort((a, b) => Math.abs(b.totalPnlUsd) - Math.abs(a.totalPnlUsd));
  allTrades.sort((a, b) => b.timestamp - a.timestamp);

  // Build 3 Bucket Summaries
  const buildBucket = (
    bucket: UnifiedPnlMarketBucket,
    label: string,
    defaultNote: string
  ): UnifiedPnlBucketSummary => {
    const rows = assetSummaries.filter((a) => a.marketBucket === bucket);
    const realized = rows.reduce((s, r) => s + r.realizedPnlUsd, 0);
    const unrealized = rows.reduce((s, r) => s + r.unrealizedPnlUsd, 0);
    const funding = rows.reduce((s, r) => s + r.fundingFeeUsd, 0);
    const commission = rows.reduce((s, r) => s + r.commissionUsd, 0);
    const net = rows.reduce((s, r) => s + r.totalPnlUsd, 0);
    const tradeCount = rows.reduce((s, r) => s + r.tradeCount, 0);
    const winCount = rows.reduce((s, r) => s + r.winCount, 0);
    const lossCount = rows.reduce((s, r) => s + r.lossCount, 0);
    const marketValue = rows.reduce((s, r) => s + r.marketValueUsd, 0);
    const closedTotal = winCount + lossCount;

    return {
      bucket,
      label,
      realizedPnlUsd: r2(realized),
      unrealizedPnlUsd: r2(unrealized),
      fundingFeeUsd: r2(funding),
      commissionUsd: r2(commission),
      netPnlUsd: r2(net),
      tradeCount,
      symbolCount: rows.length,
      winCount,
      lossCount,
      winRatePct: closedTotal > 0 ? r2((winCount / closedTotal) * 100) : null,
      marketValueUsd: r2(marketValue),
      isEstimatedFromCapitalFlow: bucket === 'FUTURES' && useCapitalFlowFutures,
      dataSourceNote: defaultNote,
    };
  };

  const stockSpotBucket = buildBucket(
    'STOCK_SPOT',
    '股票现货 / 代币化美股',
    '基于现货撮合 + 币安闪兑移动加权成本法精确计算'
  );
  const cryptoSpotBucket = buildBucket(
    'CRYPTO_SPOT',
    '加密现货',
    '基于现货撮合 + 币安闪兑移动加权成本法精确计算'
  );
  const futuresNote =
    input.futuresSyncMode === 'PAPI_EXACT'
      ? '基于统一账户 PAPI 逐笔合约成交、资金费率与当前持仓精确计算'
      : input.futuresSyncMode === 'FAPI_EXACT'
        ? '基于 U 本位合约逐笔成交、资金费率与当前持仓精确计算'
        : input.futuresSyncMode === 'SAPI_CAPITAL_FLOW'
          ? '统一账户暂仅同步实时权益与划转记录；为防止把转账/充值或抵押率折算误算成盈亏，未计入总盈亏（配置 BINANCE_PAPI_BASE_URL 后自动按逐笔成交计入）'
          : input.futuresSyncMode === 'PAPER_SIM'
            ? '基于本地模拟合约成交与当前持仓实时计算'
            : '暂未拉取到合约历史数据';

  const futuresBucket = buildBucket('FUTURES', '历史合约 / 统一账户', futuresNote);
  if (useCapitalFlowFutures && normalizedCapitalFlow) {
    futuresBucket.marketValueUsd = r2(normalizedCapitalFlow.currentEquityUsd);
  }

  const totalRealized = stockSpotBucket.realizedPnlUsd + cryptoSpotBucket.realizedPnlUsd + futuresBucket.realizedPnlUsd;
  const totalUnrealized =
    stockSpotBucket.unrealizedPnlUsd + cryptoSpotBucket.unrealizedPnlUsd + futuresBucket.unrealizedPnlUsd;
  const totalFunding = futuresBucket.fundingFeeUsd;
  const totalCommission =
    stockSpotBucket.commissionUsd + cryptoSpotBucket.commissionUsd + futuresBucket.commissionUsd;
  const totalNetPnl = stockSpotBucket.netPnlUsd + cryptoSpotBucket.netPnlUsd + futuresBucket.netPnlUsd;
  const closedProfitCount = stockSpotBucket.winCount + cryptoSpotBucket.winCount + futuresBucket.winCount;
  const closedLossCount = stockSpotBucket.lossCount + cryptoSpotBucket.lossCount + futuresBucket.lossCount;
  const totalClosed = closedProfitCount + closedLossCount;
  const totalMarketValueUsd =
    stockSpotBucket.marketValueUsd + cryptoSpotBucket.marketValueUsd + futuresBucket.marketValueUsd;

  // Build Daily Cumulative PnL Curve (chronological)
  // Add current open unrealized PnL onto today's bucket so the final point matches grandTotal.totalNetPnlUsd!
  const todayKey = toDateKeyUtc8(nowSec);
  if (Math.abs(totalUnrealized) >= 0.01 || dailyBuckets.size > 0) {
    const cur = dailyBuckets.get(todayKey) ?? { spot: 0, stockSpot: 0, futures: 0 };
    cur.stockSpot += stockSpotBucket.unrealizedPnlUsd;
    cur.spot += cryptoSpotBucket.unrealizedPnlUsd;
    cur.futures += futuresBucket.unrealizedPnlUsd;
    dailyBuckets.set(todayKey, cur);
  }

  const sortedDates = Array.from(dailyBuckets.keys()).sort();
  let cumPnl = 0;
  const dailyPnlCurve: UnifiedPnlDailyPoint[] = sortedDates.map((date) => {
    const b = dailyBuckets.get(date)!;
    const daily = b.stockSpot + b.spot + b.futures;
    cumPnl += daily;
    return {
      date,
      dailyPnlUsd: r2(daily),
      cumulativePnlUsd: r2(cumPnl),
      stockSpotPnlUsd: r2(b.stockSpot),
      spotPnlUsd: r2(b.spot),
      futuresPnlUsd: r2(b.futures),
    };
  });

  const profitFactor =
    grossLossUsd > 0.01
      ? r2(grossProfitUsd / grossLossUsd)
      : grossProfitUsd > 0.01
        ? 99.99
        : null;

  return {
    ok: true,
    venueId: input.venueId,
    environment: input.environment,
    generatedAt: nowSec,
    lookbackDays: input.lookbackDays,
    futuresSyncMode: input.futuresSyncMode,
    grandTotal: {
      totalNetPnlUsd: r2(totalNetPnl),
      realizedPnlUsd: r2(totalRealized),
      unrealizedPnlUsd: r2(totalUnrealized),
      fundingFeeUsd: r2(totalFunding),
      commissionUsd: r2(totalCommission),
      totalTrades: stockSpotBucket.tradeCount + cryptoSpotBucket.tradeCount + futuresBucket.tradeCount,
      closedProfitCount,
      closedLossCount,
      winRatePct: totalClosed > 0 ? r2((closedProfitCount / totalClosed) * 100) : null,
      profitFactor,
      totalMarketValueUsd: r2(totalMarketValueUsd),
      totalEquityUsd: r2(input.totalEquityUsd),
    },
    buckets: {
      stockSpot: stockSpotBucket,
      cryptoSpot: cryptoSpotBucket,
      futures: futuresBucket,
    },
    byAsset: assetSummaries,
    recentTrades: allTrades.slice(0, 300),
    dailyPnlCurve,
    futuresCapitalFlow: normalizedCapitalFlow,
    diagnostics: input.diagnostics ?? [],
    message: `已汇总近 ${input.lookbackDays} 天 ${assetSummaries.length} 个标的的可核验成交盈亏总账（已排除充值、提现与账户间划转）。`,
  };
}

/**
 * Builds a Unified PnL Ledger for the local Paper simulation account so both Live and Paper views
 * share the exact same attribution analytics & UI.
 */
export function buildPaperUnifiedPnlLedger(params: {
  positions: PositionRecord[];
  tradeHistory: PositionTradeFill[];
  prices: Record<SymbolId, number>;
  totalEquityUsd: number;
  lookbackDays?: number;
}): UnifiedPnlLedgerPayload {
  const lookbackDays = params.lookbackDays ?? 90;
  const spotBySym = new Map<string, PositionTradeFill[]>();
  const futuresTrades: FuturesTradeLedgerInput[] = [];
  const futuresOpenPositions: FuturesOpenPositionInput[] = [];

  for (const pos of params.positions) {
    const isFut =
      pos.marketType === 'FUTURES' || pos.side === 'SHORT' || pos.symbol.includes(':PERP');
    const mark = params.prices[pos.symbol] ?? pos.avgEntryPrice;
    if (isFut) {
      const uPnl =
        pos.side === 'SHORT'
          ? (pos.avgEntryPrice - mark) * pos.quantity
          : (mark - pos.avgEntryPrice) * pos.quantity;
      futuresOpenPositions.push({
        symbol: pos.symbol,
        side: pos.side,
        quantity: pos.quantity,
        avgEntryPrice: pos.avgEntryPrice,
        markPrice: mark,
        marketValueUsd: pos.quantity * mark,
        unrealizedPnlUsd: uPnl,
      });
    } else if (!spotBySym.has(pos.symbol)) {
      spotBySym.set(pos.symbol, []);
    }
  }

  for (const fill of params.tradeHistory) {
    if (fill.symbol.includes(':PERP')) {
      futuresTrades.push({
        id: fill.id,
        symbol: fill.symbol,
        side: fill.side,
        price: fill.price,
        quantity: fill.quantity,
        quoteQty: fill.quoteQty,
        realizedPnlUsd: fill.realizedPnlUsd ?? 0,
        commissionUsd: fill.fee ?? 0,
        timestamp: fill.timestamp,
        channelNote: '模拟合约',
      });
    } else {
      const arr = spotBySym.get(fill.symbol) ?? [];
      arr.push(fill);
      spotBySym.set(fill.symbol, arr);
    }
  }

  const spotAssets: SpotAssetLedgerInput[] = [];
  for (const [sym, fills] of spotBySym.entries()) {
    const pos = params.positions.find(
      (p) => p.symbol === sym && p.marketType !== 'FUTURES' && p.side !== 'SHORT'
    );
    const mark = params.prices[sym as SymbolId] ?? pos?.avgEntryPrice ?? fills[fills.length - 1]?.price ?? 0;
    const currentQty = pos?.quantity ?? 0;
    const avgCost = pos?.avgEntryPrice ?? null;
    const unrealized = pos ? (mark - pos.avgEntryPrice) * pos.quantity : 0;
    const realized = fills.reduce((s, f) => s + (f.realizedPnlUsd ?? 0), 0);
    const asset = sym.includes('/') ? sym.split('/')[0] : sym;
    spotAssets.push({
      asset,
      symbol: sym,
      fills,
      currentQty,
      currentPriceUsd: mark > 0 ? mark : null,
      avgCostUsd: avgCost,
      realizedPnlUsd: realized,
      unrealizedPnlUsd: unrealized,
      costSource: 'PAPER_SIM',
    });
  }

  return aggregateUnifiedPnlLedger({
    venueId: 'paper',
    environment: 'SIMULATED',
    lookbackDays,
    totalEquityUsd: params.totalEquityUsd,
    futuresSyncMode: 'PAPER_SIM',
    spotAssets,
    futuresTrades,
    futuresOpenPositions,
    diagnostics: ['模拟保证金账户盈亏总账基于本地历史撮合成交与实时行情浮盈亏汇总计算。'],
  });
}
