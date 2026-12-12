import type {
  OrderGuardianAlert,
  OrderRecord,
  RadarSignalItem,
  Timeframe,
} from './types.ts';

function timeframeToSeconds(tf: Timeframe | undefined): number {
  switch (tf) {
    case '1m':
      return 60;
    case '5m':
      return 300;
    case '15m':
      return 900;
    case '1h':
      return 3600;
    case '4h':
      return 14400;
    case '1d':
      return 86400;
    case '1w':
      return 604800;
    case '1M':
      return 2592000;
    default:
      return 3600;
  }
}

export interface EvaluateOrderGuardianInput {
  openOrders: OrderRecord[];
  priceBySymbol: Record<string, number>;
  radarSignals: RadarSignalItem[];
  macroBlackoutActive: boolean;
  macroEventLabel?: string | null;
  /** Optional explicit Unix timestamp in seconds (defaults to current clock) */
  nowSec?: number;
  /** Default stale limit-order TTL in seconds when no radar signal defines validForBars (default 12h) */
  defaultTtlSec?: number;
}

/**
 * Pure Order Guardian evaluator — monitors active OPEN limit orders against:
 * 1) Macro Blackout (CPI/FOMC/NFP high-volatility window)
 * 2) Strategy Breakout Invalidation Line (cancelIfPriceExceeds)
 * 3) Stale Order TTL Expiry (validForBars × timeframe)
 *
 * Returns high-priority cancel alerts so resting limit orders do not become stale knife-catches.
 */
export function evaluateOrderGuardianAlerts(
  input: EvaluateOrderGuardianInput
): OrderGuardianAlert[] {
  const {
    openOrders,
    priceBySymbol,
    radarSignals,
    macroBlackoutActive,
    macroEventLabel = null,
    nowSec = Math.floor(Date.now() / 1000),
    defaultTtlSec = 12 * 3600,
  } = input;

  const activeLimitOrders = openOrders.filter(
    (o) => o.status === 'OPEN' && o.type === 'LIMIT' && !o.reduceOnly
  );
  if (activeLimitOrders.length === 0) return [];

  const signalBySymbol = new Map<string, RadarSignalItem>();
  for (const sig of radarSignals) {
    if (!signalBySymbol.has(sig.symbol) && sig.tradeSetup) {
      signalBySymbol.set(sig.symbol, sig);
    }
  }

  const alerts: OrderGuardianAlert[] = [];

  for (const order of activeLimitOrders) {
    const livePrice = priceBySymbol[order.symbol];
    const sig = signalBySymbol.get(order.symbol);
    const ts = sig?.tradeSetup;

    // 1. Macro blackout window guard (highest priority)
    if (macroBlackoutActive) {
      alerts.push({
        id: `guard-macro-${order.id}`,
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
        limitPrice: order.price,
        quantity: order.quantity,
        severity: 'CRITICAL',
        reasonCode: 'MACRO_BLACKOUT',
        title: `宏观静默撤单警报 · ${order.symbol}`,
        detail: `${macroEventLabel || 'CPI/FOMC 高波数据窗口'} 已激活，建议立即撤销 ${order.side === 'BUY' ? '买单' : '卖单'} (${order.price})，防止数据瞬间双向插针成交。`,
        triggeredAt: nowSec,
      });
      continue;
    }

    // 2. Breakout invalidation line guard (cancelIfPriceExceeds)
    if (
      ts?.cancelIfPriceExceeds &&
      Number.isFinite(ts.cancelIfPriceExceeds) &&
      ts.cancelIfPriceExceeds > 0 &&
      Number.isFinite(livePrice) &&
      livePrice > 0
    ) {
      const isBuyInvalidated =
        order.side === 'BUY' &&
        ts.direction === 'BUY' &&
        livePrice >= ts.cancelIfPriceExceeds;
      const isSellInvalidated =
        order.side === 'SELL' &&
        ts.direction === 'SELL' &&
        livePrice <= ts.cancelIfPriceExceeds;

      if (isBuyInvalidated || isSellInvalidated) {
        alerts.push({
          id: `guard-inv-${order.id}`,
          orderId: order.id,
          symbol: order.symbol,
          side: order.side,
          limitPrice: order.price,
          quantity: order.quantity,
          severity: 'CRITICAL',
          reasonCode: 'INVALIDATION_BREACHED',
          title: `挂单失效警报 · ${order.symbol}`,
          detail: `现价 ${livePrice} 已突破原策略失效线 ${ts.cancelIfPriceExceeds}，原 ${order.price} 限价单已作废，建议立即撤单防止后续回落接飞刀。`,
          triggeredAt: nowSec,
        });
        continue;
      }
    }

    // 3. Stale TTL timeout guard
    const orderCreatedSec =
      order.timestamp > 1e12 ? Math.floor(order.timestamp / 1000) : order.timestamp;
    const elapsedSec = Math.max(0, nowSec - orderCreatedSec);
    const barSec = timeframeToSeconds(sig?.timeframe);
    const ttlSec =
      ts?.validForBars && ts.validForBars > 0 ? ts.validForBars * barSec : defaultTtlSec;

    if (elapsedSec >= ttlSec) {
      const elapsedHours = (elapsedSec / 3600).toFixed(1);
      const barsDesc =
        ts?.validForBars && sig?.timeframe
          ? `超过 ${ts.validForBars} 根 ${sig.timeframe} K 线`
          : `超过 ${elapsedHours} 小时`;
      alerts.push({
        id: `guard-ttl-${order.id}`,
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
        limitPrice: order.price,
        quantity: order.quantity,
        severity: 'HIGH',
        reasonCode: 'ORDER_EXPIRED',
        title: `陈旧挂单超时提醒 · ${order.symbol}`,
        detail: `${order.price} 限价${order.side === 'BUY' ? '买单' : '卖单'}已挂出 ${barsDesc}未成交，盘面结构可能已失效，建议撤单或重新评估点位。`,
        triggeredAt: nowSec,
      });
    }
  }

  return alerts;
}
