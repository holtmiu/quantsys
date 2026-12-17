import { getSymbolMeta, isPerpetualSymbol } from './marketGenerator.ts';
import type {
  InstrumentDescriptor,
  InstrumentMarketCategory,
  SymbolId,
} from './types.ts';

/**
 * Resolves a strict, unambiguous InstrumentDescriptor for any symbol in OpenQuant.
 * Strictly separates US cash equities (NVDA.US / GOOGL.US), Binance equity-linked perpetuals
 * (NVDA/USDT:PERP), Binance tokenized stock spot (GOOGLB/USDT), crypto spot, and crypto perps
 * so prices, trading hours, and shortability are NEVER conflated!
 */
export function describeInstrument(
  symbol: SymbolId,
  options?: {
    lastPrice?: number;
    indexPrice?: number;
    markPrice?: number;
    underlyingEquityPrice?: number;
    quoteUpdatedAtSec?: number;
    nowSec?: number;
  }
): InstrumentDescriptor {
  const upper = String(symbol ?? '').trim().toUpperCase();
  const meta = getSymbolMeta(symbol);
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const isPerp = isPerpetualSymbol(upper);

  let category: InstrumentMarketCategory = 'CRYPTO_SPOT';
  let is24x7 = true;
  let shortable = false;
  let underlyingEquitySymbol: SymbolId | undefined;
  let linkedPerpSymbol: SymbolId | undefined;
  let quoteCurrency = 'USDT';

  if (upper.endsWith('.US')) {
    category = 'US_EQUITY';
    is24x7 = false;
    shortable = false; // Binance spot/cash view cannot directly short US equity
    quoteCurrency = 'USD';
    const base = upper.replace(/\.US$/, '');
    underlyingEquitySymbol = upper as SymbolId;
    linkedPerpSymbol = `${base}/USDT:PERP` as SymbolId;
  } else if (upper.endsWith('.SS') || upper.endsWith('.SZ')) {
    category = 'CN_EQUITY';
    is24x7 = false;
    shortable = false;
    quoteCurrency = 'CNY';
  } else if (upper.endsWith('.HK')) {
    category = 'HK_EQUITY';
    is24x7 = false;
    shortable = false;
    quoteCurrency = 'HKD';
  } else if (isPerp) {
    const base = upper.replace(/\/USDT:PERP$/, '').replace(/\/USD:PERP$/, '');
    const KNOWN_US_EQUITY_PERP_BASES = new Set([
      'NVDA', 'TSLA', 'AVGO', 'AAPL', 'MSFT', 'GOOGL', 'GOOG', 'AMZN', 'META',
      'PLTR', 'MU', 'AMD', 'INTC', 'COIN', 'MSTR', 'ORCL', 'NFLX', 'ARM', 'TSM',
      'QQQ', 'SPY', 'ANT', 'SPCX', 'HOOD', 'CRCL', 'BABA',
    ]);
    const KNOWN_COMMODITY_BASES = new Set(['XAU', 'PAXG', 'XAG', 'CL', 'WTI', 'GC', 'SI', 'NG']);
    const isUsEquityPerp =
      meta.assetClass === 'US_HK_EQUITY' ||
      KNOWN_US_EQUITY_PERP_BASES.has(base) ||
      getSymbolMeta(`${base}.US` as SymbolId).assetClass === 'US_HK_EQUITY';
    if (isUsEquityPerp) {
      category = 'BINANCE_EQUITY_PERP';
      underlyingEquitySymbol = `${base}.US` as SymbolId;
      linkedPerpSymbol = upper as SymbolId;
    } else if (KNOWN_COMMODITY_BASES.has(base)) {
      category = 'COMMODITY_PERP';
      linkedPerpSymbol = upper as SymbolId;
    } else {
      category = 'CRYPTO_PERP';
      linkedPerpSymbol = upper as SymbolId;
    }
    is24x7 = true;
    shortable = true;
    quoteCurrency = 'USDT';
  } else if (/^[A-Z]{2,6}B\/USDT$/.test(upper)) {
    // Binance tokenized stock spot (e.g., GOOGLB/USDT, SPCXB/USDT) — distinct from GOOGL.US!
    category = 'BINANCE_TOKENIZED_SPOT';
    const baseWithoutB = upper.replace(/B\/USDT$/, '');
    underlyingEquitySymbol = `${baseWithoutB}.US` as SymbolId;
    linkedPerpSymbol = `${baseWithoutB}/USDT:PERP` as SymbolId;
    is24x7 = true;
    shortable = false;
    quoteCurrency = 'USDT';
  } else {
    category = 'CRYPTO_SPOT';
    is24x7 = true;
    shortable = false;
    const base = upper.split('/')[0];
    linkedPerpSymbol = `${base}/USDT:PERP` as SymbolId;
    quoteCurrency = upper.includes('/') ? upper.split('/')[1] : 'USDT';
  }

  const tradingSession = resolveTradingSession(category, nowSec);
  const staleCheck = evaluateMarketDataFreshness(options?.quoteUpdatedAtSec, category, nowSec);

  let basisUsd: number | undefined;
  let basisPct: number | undefined;
  const refPerp = options?.markPrice ?? options?.lastPrice;
  if (
    (category === 'BINANCE_EQUITY_PERP' || category === 'BINANCE_TOKENIZED_SPOT') &&
    typeof refPerp === 'number' &&
    refPerp > 0 &&
    typeof options?.underlyingEquityPrice === 'number' &&
    options.underlyingEquityPrice > 0
  ) {
    basisUsd = Number((refPerp - options.underlyingEquityPrice).toFixed(4));
    basisPct = Number((((refPerp - options.underlyingEquityPrice) / options.underlyingEquityPrice) * 100).toFixed(3));
  }

  return {
    canonicalSymbol: symbol,
    category,
    exchange: meta.defaultVenue.toUpperCase(),
    quoteCurrency,
    shortable,
    is24x7,
    tradingSession,
    underlyingEquitySymbol,
    linkedPerpSymbol,
    lastPrice: options?.lastPrice,
    indexPrice: options?.indexPrice,
    markPrice: options?.markPrice,
    basisUsd,
    basisPct,
    quoteUpdatedAtSec: options?.quoteUpdatedAtSec,
    isDataStale: staleCheck.isStale,
    staleReason: staleCheck.reason,
  };
}

/**
 * Determines whether a traditional equity session is open / pre-market / after-hours / closed.
 */
export function resolveTradingSession(
  category: InstrumentMarketCategory,
  nowSec = Math.floor(Date.now() / 1000)
): InstrumentDescriptor['tradingSession'] {
  if (
    category === 'CRYPTO_SPOT' ||
    category === 'CRYPTO_PERP' ||
    category === 'BINANCE_EQUITY_PERP' ||
    category === 'BINANCE_TOKENIZED_SPOT' ||
    category === 'COMMODITY_PERP'
  ) {
    return 'CONTINUOUS_24X7';
  }

  // Approximate US Eastern Time (UTC-5 standard / UTC-4 DST; use Intl if available)
  try {
    const dt = new Date(nowSec * 1000);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: category === 'US_EQUITY' ? 'America/New_York' : 'Asia/Shanghai',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = fmt.formatToParts(dt);
    const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '12');
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const mins = hour * 60 + minute;

    if (weekday === 'Sat' || weekday === 'Sun') return 'CLOSED';

    if (category === 'US_EQUITY') {
      if (mins >= 9 * 60 + 30 && mins < 16 * 60) return 'OPEN';
      if (mins >= 4 * 60 && mins < 9 * 60 + 30) return 'PRE_MARKET';
      if (mins >= 16 * 60 && mins < 20 * 60) return 'AFTER_HOURS';
      return 'CLOSED';
    }
    if (category === 'CN_EQUITY') {
      if ((mins >= 9 * 60 + 30 && mins <= 11 * 60 + 30) || (mins >= 13 * 60 && mins <= 15 * 60)) {
        return 'OPEN';
      }
      return 'CLOSED';
    }
    if (category === 'HK_EQUITY') {
      if ((mins >= 9 * 60 + 30 && mins <= 12 * 60) || (mins >= 13 * 60 && mins <= 16 * 60)) {
        return 'OPEN';
      }
      return 'CLOSED';
    }
  } catch {
    // Fallback if timezone data unavailable
  }
  return 'OPEN';
}

/**
 * Evaluates whether quote data is too stale to support confirmed breakout / trigger signals.
 * 24x7 crypto/perp feeds stale after 180s; equity feeds during active regular session stale after 300s.
 */
export function evaluateMarketDataFreshness(
  quoteUpdatedAtSec: number | undefined,
  category: InstrumentMarketCategory,
  nowSec = Math.floor(Date.now() / 1000)
): { isStale: boolean; ageSec: number | null; reason?: string } {
  if (!quoteUpdatedAtSec || !Number.isFinite(quoteUpdatedAtSec) || quoteUpdatedAtSec <= 0) {
    return { isStale: false, ageSec: null };
  }
  const ageSec = Math.max(0, nowSec - quoteUpdatedAtSec);
  const session = resolveTradingSession(category, nowSec);
  if (session === 'CLOSED') {
    return {
      isStale: false,
      ageSec,
      reason: '休市时段（最新收盘/盘后参考价）',
    };
  }
  const maxFreshSec =
    category === 'CRYPTO_SPOT' ||
    category === 'CRYPTO_PERP' ||
    category === 'BINANCE_EQUITY_PERP' ||
    category === 'BINANCE_TOKENIZED_SPOT'
      ? 180
      : 300;
  if (ageSec > maxFreshSec) {
    return {
      isStale: true,
      ageSec,
      reason: `行情已延迟 ${Math.round(ageSec)}s（超过阈值 ${maxFreshSec}s），禁止触发确认突破信号`,
    };
  }
  return { isStale: false, ageSec };
}

/**
 * Safely maps an order plan across markets (e.g. from NVDA.US equity analysis -> NVDA/USDT:PERP execution).
 * NEVER copies raw source-market prices onto the target market; preserves percentage stop/target structure
 * relative to the target instrument's own live mark/last price and recalculates risk-sized quantity & R:R!
 */
export function recalculateCrossMarketOrderPlan(params: {
  sourceSymbol: SymbolId;
  targetSymbol: SymbolId;
  direction: 'LONG' | 'SHORT';
  sourceEntryPrice: number;
  sourceStopLoss?: number;
  sourceTakeProfit?: number;
  targetMarketPrice: number;
  riskBudgetUsd?: number;
  precision?: number;
}): {
  entryPrice: number;
  stopLossPrice?: number;
  takeProfitPrice?: number;
  basisUsd: number;
  basisPct: number;
  recommendedQty?: number;
  riskRewardRatio?: number;
  crossMarketAdjusted: boolean;
  adjustmentNote: string;
} {
  const prec = params.precision ?? getSymbolMeta(params.targetSymbol).precision;
  const roundPx = (v: number) => Number(v.toFixed(prec));
  const sameSymbol = params.sourceSymbol.toUpperCase() === params.targetSymbol.toUpperCase();

  const basisUsd = Number((params.targetMarketPrice - params.sourceEntryPrice).toFixed(4));
  const basisPct =
    params.sourceEntryPrice > 0
      ? Number(((basisUsd / params.sourceEntryPrice) * 100).toFixed(3))
      : 0;

  const targetEntry = sameSymbol ? roundPx(params.sourceEntryPrice) : roundPx(params.targetMarketPrice);

  let targetSl: number | undefined;
  if (params.sourceStopLoss && params.sourceStopLoss > 0 && params.sourceEntryPrice > 0) {
    const slPctDist = Math.abs(params.sourceEntryPrice - params.sourceStopLoss) / params.sourceEntryPrice;
    const rawSl =
      params.direction === 'LONG'
        ? targetEntry * (1 - slPctDist)
        : targetEntry * (1 + slPctDist);
    targetSl = roundPx(rawSl);
  }

  let targetTp: number | undefined;
  if (params.sourceTakeProfit && params.sourceTakeProfit > 0 && params.sourceEntryPrice > 0) {
    const tpPctDist = Math.abs(params.sourceTakeProfit - params.sourceEntryPrice) / params.sourceEntryPrice;
    const rawTp =
      params.direction === 'LONG'
        ? targetEntry * (1 + tpPctDist)
        : targetEntry * (1 - tpPctDist);
    targetTp = roundPx(rawTp);
  }

  let recommendedQty: number | undefined;
  if (
    params.riskBudgetUsd &&
    params.riskBudgetUsd > 0 &&
    targetSl !== undefined &&
    Math.abs(targetEntry - targetSl) > 0
  ) {
    const qtyPrec = getSymbolMeta(params.targetSymbol).qtyPrecision;
    recommendedQty = Number(
      (params.riskBudgetUsd / Math.abs(targetEntry - targetSl)).toFixed(qtyPrec)
    );
  }

  let riskRewardRatio: number | undefined;
  if (targetSl !== undefined && targetTp !== undefined && Math.abs(targetEntry - targetSl) > 0) {
    riskRewardRatio = Number(
      (Math.abs(targetTp - targetEntry) / Math.abs(targetEntry - targetSl)).toFixed(2)
    );
  }

  const adjustmentNote = sameSymbol
    ? '同标的直连，无需跨市场基差换算。'
    : `已按 ${params.sourceSymbol} → ${params.targetSymbol} 跨市场价差（基差 ${basisUsd >= 0 ? '+' : ''}${basisUsd.toFixed(2)} / ${basisPct >= 0 ? '+' : ''}${basisPct.toFixed(2)}%）重算入场价、止损价、止盈价与仓位数量。`;

  return {
    entryPrice: targetEntry,
    stopLossPrice: targetSl,
    takeProfitPrice: targetTp,
    basisUsd,
    basisPct,
    recommendedQty,
    riskRewardRatio,
    crossMarketAdjusted: !sameSymbol,
    adjustmentNote,
  };
}
