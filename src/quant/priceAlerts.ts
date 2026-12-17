import type {
  Candle,
  ChartPriceAlert,
  ChartRadarPlanProjection,
  RadarSignalItem,
  SymbolId,
} from './types.ts';

export const PRICE_ALERTS_STORAGE_KEY = 'quantdesk_price_alerts_v1';

export interface CreatePriceAlertInput {
  symbol: SymbolId;
  targetPrice: number;
  currentPrice: number;
  condition?: 'ABOVE' | 'BELOW';
  label?: string;
  note?: string;
  source?: 'MANUAL' | 'CHART_CTX' | 'RADAR_PLAN';
  requireReversalConfirm?: boolean;
  nowSec?: number;
}

export function createPriceAlert(input: CreatePriceAlertInput): ChartPriceAlert {
  const now = input.nowSec ?? Math.floor(Date.now() / 1000);
  const resolvedCondition: 'ABOVE' | 'BELOW' =
    input.condition ?? (input.targetPrice >= input.currentPrice ? 'ABOVE' : 'BELOW');
  return {
    id: `pa-${input.symbol.replace(/[^A-Z0-9]/gi, '')}-${now.toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 6)}`,
    symbol: input.symbol,
    targetPrice: input.targetPrice,
    condition: resolvedCondition,
    label: input.label?.trim() || undefined,
    note: input.note?.trim() || undefined,
    source: input.source ?? 'MANUAL',
    createdAt: now,
    createdPrice: input.currentPrice,
    status: 'ACTIVE',
    requireReversalConfirm: Boolean(input.requireReversalConfirm),
  };
}

export function computeAlertDistancePct(targetPrice: number, currentPrice: number): number | null {
  if (!Number.isFinite(targetPrice) || !Number.isFinite(currentPrice) || currentPrice <= 0) {
    return null;
  }
  return ((targetPrice - currentPrice) / currentPrice) * 100;
}

export interface AlertConfirmationContext {
  latestCandle?: Candle | null;
  orderbookImbalanceRatio?: number | null;
}

export interface EvaluatePriceAlertsResult {
  nextAlerts: ChartPriceAlert[];
  newlyTriggered: ChartPriceAlert[];
}

function evaluateReversalConfirmation(
  alert: ChartPriceAlert,
  livePrice: number,
  ctx?: AlertConfirmationContext
): { confirmed: boolean; reason?: string } {
  const bar = ctx?.latestCandle ?? null;
  const obRatio = ctx?.orderbookImbalanceRatio ?? null;

  if (alert.condition === 'BELOW') {
    // Support dip confirmation: stop-fall lower wick / bullish reclaim OR bid-side orderbook restoration (>= 0.9x)
    if (bar && bar.high > bar.low) {
      const range = bar.high - bar.low;
      const lowerWick = Math.min(bar.open, bar.close) - bar.low;
      const hasStopFallWick = lowerWick >= range * 0.35 && bar.close >= bar.open * 0.9985;
      const hasBullishReclaim =
        bar.close > bar.open &&
        bar.low <= alert.targetPrice * 1.0015 &&
        bar.close >= alert.targetPrice * 0.999;
      if (hasStopFallWick) {
        return { confirmed: true, reason: '收出止跌长下影线企稳确认' };
      }
      if (hasBullishReclaim) {
        return { confirmed: true, reason: '触价后收阳企稳收回目标位' };
      }
    }
    if (obRatio !== null && Number.isFinite(obRatio) && obRatio >= 0.9 && livePrice >= alert.targetPrice * 0.994) {
      return {
        confirmed: true,
        reason: `盘口托单恢复确认 (Bid/Ask ${obRatio.toFixed(2)}x)`,
      };
    }
    return { confirmed: false };
  }

  // ABOVE condition: check if resistance-rejection label or breakout confirmation
  const isResistanceWatch = Boolean(
    alert.label && /空|阻|压|卖|止盈|TP|OB/i.test(alert.label)
  );
  if (bar && bar.high > bar.low) {
    const range = bar.high - bar.low;
    const upperWick = bar.high - Math.max(bar.open, bar.close);
    if (isResistanceWatch) {
      if (upperWick >= range * 0.35 && bar.close <= bar.open * 1.0015) {
        return { confirmed: true, reason: '阻力区收出受阻上影线确认' };
      }
    } else if (bar.close >= alert.targetPrice && bar.close > bar.open) {
      return { confirmed: true, reason: '放量阳线站稳突破位确认' };
    }
  }
  if (
    isResistanceWatch &&
    obRatio !== null &&
    Number.isFinite(obRatio) &&
    obRatio <= 0.85
  ) {
    return {
      confirmed: true,
      reason: `上方压单增强确认 (Bid/Ask ${obRatio.toFixed(2)}x)`,
    };
  }
  if (
    !isResistanceWatch &&
    obRatio !== null &&
    Number.isFinite(obRatio) &&
    obRatio >= 1.05 &&
    livePrice >= alert.targetPrice
  ) {
    return {
      confirmed: true,
      reason: `突破买盘承接确认 (Bid/Ask ${obRatio.toFixed(2)}x)`,
    };
  }
  return { confirmed: false };
}

/**
 * Deterministic crossing evaluation for active price alerts.
 * Fires an ABOVE alert when live price >= targetPrice (and was previously below targetPrice or created below).
 * Fires a BELOW alert when live price <= targetPrice (and was previously above targetPrice or created above).
 * When `requireReversalConfirm` is enabled, touching the target first arms the alert and waits for
 * a stop-fall wick / reclaim candle or orderbook restoration before ringing.
 */
export function evaluatePriceAlerts(
  alerts: ChartPriceAlert[],
  priceBySymbol: Record<string, number>,
  prevPriceBySymbol: Record<string, number> = {},
  nowSec: number = Math.floor(Date.now() / 1000),
  confirmContextBySymbol: Record<string, AlertConfirmationContext> = {}
): EvaluatePriceAlertsResult {
  if (alerts.length === 0) {
    return { nextAlerts: alerts, newlyTriggered: [] };
  }

  let changed = false;
  const newlyTriggered: ChartPriceAlert[] = [];

  const nextAlerts = alerts.map((alert) => {
    if (alert.status !== 'ACTIVE') return alert;
    const livePrice = priceBySymbol[alert.symbol];
    if (livePrice === undefined || !Number.isFinite(livePrice) || livePrice <= 0) {
      return alert;
    }

    const prevPrice = prevPriceBySymbol[alert.symbol];
    const ctx = confirmContextBySymbol[alert.symbol];
    const latestBar = ctx?.latestCandle ?? null;

    let hit = false;
    if (alert.condition === 'ABOVE') {
      const wasBelow =
        prevPrice !== undefined && Number.isFinite(prevPrice)
          ? prevPrice < alert.targetPrice
          : alert.createdPrice < alert.targetPrice;
      const barTouched = Boolean(latestBar && latestBar.high >= alert.targetPrice);
      hit =
        (livePrice >= alert.targetPrice || Boolean(alert.requireReversalConfirm && barTouched)) &&
        (wasBelow || alert.createdPrice <= alert.targetPrice);
    } else {
      const wasAbove =
        prevPrice !== undefined && Number.isFinite(prevPrice)
          ? prevPrice > alert.targetPrice
          : alert.createdPrice > alert.targetPrice;
      const barTouched = Boolean(latestBar && latestBar.low <= alert.targetPrice);
      hit =
        (livePrice <= alert.targetPrice || Boolean(alert.requireReversalConfirm && barTouched)) &&
        (wasAbove || alert.createdPrice >= alert.targetPrice);
    }

    if (alert.requireReversalConfirm) {
      const alreadyArmed = Boolean(alert.armedAt);
      if (!alreadyArmed && !hit) return alert;

      const armedAt = alert.armedAt ?? nowSec;
      const armedPrice = alert.armedPrice ?? livePrice;
      const confirm = evaluateReversalConfirmation(alert, livePrice, ctx);
      if (!confirm.confirmed) {
        if (!alreadyArmed) {
          changed = true;
          return {
            ...alert,
            armedAt,
            armedPrice,
          };
        }
        return alert;
      }

      changed = true;
      const updated: ChartPriceAlert = {
        ...alert,
        armedAt,
        armedPrice,
        status: 'TRIGGERED',
        triggeredAt: nowSec,
        triggeredPrice: livePrice,
        confirmReason: confirm.reason,
      };
      newlyTriggered.push(updated);
      return updated;
    }

    if (!hit) return alert;

    changed = true;
    const updated: ChartPriceAlert = {
      ...alert,
      status: 'TRIGGERED',
      triggeredAt: nowSec,
      triggeredPrice: livePrice,
    };
    newlyTriggered.push(updated);
    return updated;
  });

  return {
    nextAlerts: changed ? nextAlerts : alerts,
    newlyTriggered,
  };
}

export function rearmPriceAlert(
  alert: ChartPriceAlert,
  currentPrice: number,
  nowSec: number = Math.floor(Date.now() / 1000)
): ChartPriceAlert {
  const validCurrent = Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : alert.createdPrice;
  const condition: 'ABOVE' | 'BELOW' = alert.targetPrice >= validCurrent ? 'ABOVE' : 'BELOW';
  return {
    ...alert,
    condition,
    createdAt: nowSec,
    createdPrice: validCurrent,
    status: 'ACTIVE',
    triggeredAt: undefined,
    triggeredPrice: undefined,
    armedAt: undefined,
    armedPrice: undefined,
    confirmReason: undefined,
  };
}

/**
 * Resolves the canonical actionability of a radar signal.
 * - `ANOMALY_MOVE` is ALWAYS `WATCH_ONLY` (never an executable directional trade plan).
 * - `NO_TRADE` / `WATCH_ONLY` explicitly marked on the signal are preserved.
 * - `REDUCE_RISK` / `PROFIT_PROTECT` with holding context are `HOLDING_MANAGEMENT`.
 * - Directional signals without a valid `tradeSetup` downgrade to `WATCH_ONLY`.
 */
export function resolveSignalActionability(
  signal: RadarSignalItem | null | undefined
): 'ACTIONABLE' | 'HOLDING_MANAGEMENT' | 'WATCH_ONLY' | 'NO_TRADE' {
  if (!signal) return 'NO_TRADE';
  if (signal.actionability === 'NO_TRADE' || signal.actionability === 'WATCH_ONLY') {
    return signal.actionability;
  }
  if (signal.kind === 'ANOMALY_MOVE') {
    return 'WATCH_ONLY';
  }
  if (signal.kind === 'REDUCE_RISK' || signal.kind === 'PROFIT_PROTECT') {
    return signal.holdingContext || signal.tradeSetup ? 'HOLDING_MANAGEMENT' : 'WATCH_ONLY';
  }
  if (!signal.tradeSetup) {
    return 'WATCH_ONLY';
  }
  return signal.actionability ?? 'ACTIONABLE';
}

/**
 * Validates that a tradeSetup has finite positive prices and non-inverted SL/TP geometry
 * matching its explicit strategy direction (`BUY` or `SELL`).
 */
export function hasValidTradeSetupGeometry(
  ts: RadarSignalItem['tradeSetup'] | null | undefined
): boolean {
  if (!ts) return false;
  if (ts.direction !== 'BUY' && ts.direction !== 'SELL') return false;
  const entry = ts.entryPrice;
  const sl = ts.stopLossPrice;
  const tp = ts.tp1Price ?? ts.targetPrice;
  if (
    !Number.isFinite(entry) ||
    entry <= 0 ||
    !Number.isFinite(sl) ||
    sl <= 0 ||
    !Number.isFinite(tp) ||
    tp <= 0
  ) {
    return false;
  }
  if (ts.direction === 'BUY') {
    return sl < entry && tp > entry;
  }
  return sl > entry && tp < entry;
}

/**
 * Single source of truth for whether a radar signal is permitted to prefill the Order Ticket.
 * Strictly blocks `ANOMALY_MOVE`, `WATCH_ONLY`, `NO_TRADE`, and signals without an explicit valid `tradeSetup`
 * (except holding risk exits with explicit `holdingContext`). Never falls back to `addPlan`.
 */
export function isSignalActionableForOrder(
  signal: RadarSignalItem | null | undefined
): boolean {
  if (!signal) return false;
  const actionability = resolveSignalActionability(signal);
  if (actionability === 'WATCH_ONLY' || actionability === 'NO_TRADE') {
    return false;
  }
  if (actionability === 'HOLDING_MANAGEMENT') {
    return Boolean(signal.holdingContext || hasValidTradeSetupGeometry(signal.tradeSetup));
  }
  return hasValidTradeSetupGeometry(signal.tradeSetup);
}

/**
 * Guards AI decision cards and directives so neutral / observation states never prefill orders.
 */
export function isActionTypePrefillable(actionType: string | null | undefined): boolean {
  if (!actionType) return false;
  const upper = String(actionType).toUpperCase();
  return (
    upper !== 'WAIT' &&
    upper !== 'WATCH_ONLY' &&
    upper !== 'NO_TRADE' &&
    upper !== 'NEUTRAL'
  );
}

/**
 * Converts a RadarSignalItem into a TradingView-style chart projection payload.
 * Strictly requires an actionable signal with an explicit, geometrically valid `tradeSetup`.
 * NEVER falls back to `addPlan` and NEVER fabricates a default LONG direction or fixed 1.5R/2.5R targets.
 */
export function buildProjectionFromRadarSignal(
  signal: RadarSignalItem | null | undefined
): ChartRadarPlanProjection | null {
  if (!signal) return null;

  const actionability = resolveSignalActionability(signal);
  if (actionability === 'WATCH_ONLY' || actionability === 'NO_TRADE') {
    return null;
  }
  if (signal.kind === 'ANOMALY_MOVE') {
    return null;
  }
  if (!signal.tradeSetup || !hasValidTradeSetupGeometry(signal.tradeSetup)) {
    return null;
  }

  const ts = signal.tradeSetup;
  const direction: 'LONG' | 'SHORT' = ts.direction === 'SELL' ? 'SHORT' : 'LONG';
  const tags: string[] = [];
  if (ts.entryMode === 'MOMENTUM_BREAKOUT') tags.push('放量突破');
  if (ts.acceptanceState === 'HIGH_ACCEPTANCE') tags.push('以横代跌');
  else if (ts.acceptanceState === 'HIGH_REJECTION') tags.push('高位拒绝');
  if (ts.vpvrContext?.steppingAnchorActive) tags.push('锚点上移');
  if (ts.vpvrContext?.overheadLvnVacuum) tags.push('筹码真空');
  if (ts.orderbookTag) tags.push(ts.orderbookTag);
  else if (ts.sessionTag) tags.push(ts.sessionTag);

  const tp1Price = ts.tp1Price;
  const tp2Price = ts.tp2Price ?? ts.targetPrice;
  const riskDist = Math.abs(ts.entryPrice - ts.stopLossPrice);
  const recomputedRr =
    Number.isFinite(ts.riskRewardRatio) && ts.riskRewardRatio > 0
      ? ts.riskRewardRatio
      : riskDist > 1e-8
        ? Number(
            (
              (0.5 * Math.abs((tp1Price ?? tp2Price) - ts.entryPrice) +
                0.5 * Math.abs(tp2Price - ts.entryPrice)) /
              riskDist
            ).toFixed(2)
          )
        : 0;

  return {
    id: signal.id,
    symbol: signal.symbol,
    timeframe: signal.timeframe,
    direction,
    title: signal.actionLabel || (direction === 'LONG' ? '多头计划' : '空头计划'),
    convictionScore: signal.score,
    entryPrice: ts.entryPrice,
    splitEntries: ts.splitEntries,
    stopLossPrice: ts.stopLossPrice,
    tp1Price,
    tp1Basis: ts.tp1Basis,
    tp1Source: ts.tp1Source,
    tp2Price,
    tp2Basis: ts.tp2Basis,
    tp2Source: ts.tp2Source,
    targetPrice: ts.targetPrice,
    cancelIfPriceExceeds: ts.cancelIfPriceExceeds,
    riskRewardRatio: recomputedRr,
    entryMode: ts.entryMode,
    tag: tags.slice(0, 2).join(' · ') || undefined,
  };
}

/**
 * Generates neutral observation-only price alerts for `ANOMALY_MOVE` / `WATCH_ONLY` signals
 * using symmetric nearest overhead resistance and nearest downside support from quant telemetry.
 * Never invents a trade direction, stop-loss, or R-multiple take-profit plan.
 */
export function buildWatchAlertsFromAnomalySignal(
  signal: RadarSignalItem,
  currentPrice: number,
  existingAlerts: ChartPriceAlert[],
  nowSec: number = Math.floor(Date.now() / 1000)
): ChartPriceAlert[] {
  const activeForSymbol = existingAlerts.filter(
    (a) => a.symbol === signal.symbol && a.status === 'ACTIVE'
  );
  const isDuplicate = (price: number, created: ChartPriceAlert[]) => {
    const pool = [...activeForSymbol, ...created];
    return pool.some(
      (a) => Math.abs(a.targetPrice - price) / Math.max(price, 1e-8) < 0.0008
    );
  };

  const candidates: Array<{
    price: number;
    condition: 'ABOVE' | 'BELOW';
    label: string;
    note: string;
  }> = [];

  const topRes = signal.telemetry?.structureAndVpvr.nearestResistances[0];
  const topSup = signal.telemetry?.structureAndVpvr.nearestSupports[0];

  if (topRes && Number.isFinite(topRes.price) && topRes.price > currentPrice) {
    candidates.push({
      price: topRes.price,
      condition: 'ABOVE',
      label: `异动观察阻力 (${topRes.label})`,
      note: `${signal.symbol} ${signal.timeframe} 仅观察提醒 · 关注上方阻力得失`,
    });
  }
  if (topSup && Number.isFinite(topSup.price) && topSup.price < currentPrice) {
    candidates.push({
      price: topSup.price,
      condition: 'BELOW',
      label: `异动观察支撑 (${topSup.label})`,
      note: `${signal.symbol} ${signal.timeframe} 仅观察提醒 · 关注下方支撑得失`,
    });
  }

  const created: ChartPriceAlert[] = [];
  for (const c of candidates) {
    if (!Number.isFinite(c.price) || c.price <= 0) continue;
    if (isDuplicate(c.price, created)) continue;
    created.push(
      createPriceAlert({
        symbol: signal.symbol,
        targetPrice: c.price,
        currentPrice,
        condition: c.condition,
        label: c.label,
        note: c.note,
        source: 'RADAR_PLAN',
        requireReversalConfirm: false,
        nowSec,
      })
    );
  }
  return created;
}

/**
 * Generates deduplicated price alerts for a projected trade plan's key levels (Entry / SL / TP1).
 */
export function buildPlanAlertsFromProjection(
  plan: ChartRadarPlanProjection,
  currentPrice: number,
  existingAlerts: ChartPriceAlert[],
  nowSec: number = Math.floor(Date.now() / 1000)
): ChartPriceAlert[] {
  const activeForSymbol = existingAlerts.filter(
    (a) => a.symbol === plan.symbol && a.status === 'ACTIVE'
  );
  const isDuplicate = (price: number, created: ChartPriceAlert[]) => {
    const pool = [...activeForSymbol, ...created];
    return pool.some(
      (a) => Math.abs(a.targetPrice - price) / Math.max(price, 1e-8) < 0.0008
    );
  };

  const candidates: Array<{ price: number; label: string; note: string }> = [];
  if (plan.splitEntries && plan.splitEntries.length >= 2) {
    candidates.push({
      price: plan.splitEntries[0].price,
      label: `${plan.direction === 'LONG' ? '多' : '空'}1档入场`,
      note: plan.splitEntries[0].basis,
    });
    candidates.push({
      price: plan.splitEntries[1].price,
      label: `${plan.direction === 'LONG' ? '多' : '空'}2档深吸`,
      note: plan.splitEntries[1].basis,
    });
  } else {
    candidates.push({
      price: plan.entryPrice,
      label: `${plan.direction === 'LONG' ? '多头' : '空头'}入场位`,
      note: plan.title,
    });
  }

  if (plan.stopLossPrice > 0) {
    candidates.push({
      price: plan.stopLossPrice,
      label: '计划止损 SL',
      note: `${plan.symbol} ${plan.timeframe} 失效保护位`,
    });
  }

  const tpLevel = plan.tp1Price ?? plan.targetPrice;
  if (tpLevel > 0) {
    candidates.push({
      price: tpLevel,
      label: plan.tp1Price ? '目标 TP1' : '目标 TP',
      note: `${plan.symbol} ${plan.timeframe} 减仓止盈位`,
    });
  }

  const created: ChartPriceAlert[] = [];
  for (const c of candidates) {
    if (!Number.isFinite(c.price) || c.price <= 0) continue;
    if (isDuplicate(c.price, created)) continue;
    created.push(
      createPriceAlert({
        symbol: plan.symbol,
        targetPrice: c.price,
        currentPrice,
        label: c.label,
        note: c.note,
        source: 'RADAR_PLAN',
        nowSec,
      })
    );
  }

  return created;
}

export function loadPersistedPriceAlerts(): ChartPriceAlert[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PRICE_ALERTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ChartPriceAlert =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.symbol === 'string' &&
          typeof item.targetPrice === 'number' &&
          Number.isFinite(item.targetPrice) &&
          item.targetPrice > 0 &&
          (item.condition === 'ABOVE' || item.condition === 'BELOW') &&
          (item.status === 'ACTIVE' ||
            item.status === 'TRIGGERED' ||
            item.status === 'DISABLED' ||
            item.status === 'EXPIRED' ||
            item.status === 'ERROR')
      )
      .slice(0, 60);
  } catch {
    return [];
  }
}

export function savePersistedPriceAlerts(alerts: ChartPriceAlert[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PRICE_ALERTS_STORAGE_KEY, JSON.stringify(alerts.slice(0, 60)));
  } catch {
    // Ignore storage quota errors
  }
}
