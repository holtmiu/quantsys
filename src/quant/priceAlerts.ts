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
 * Converts a RadarSignalItem into a clean TradingView-style chart projection payload.
 * Returns null if the signal lacks numeric entry/SL/target levels.
 */
export function buildProjectionFromRadarSignal(
  signal: RadarSignalItem | null | undefined
): ChartRadarPlanProjection | null {
  if (!signal) return null;

  if (signal.tradeSetup) {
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
      tp1Price: ts.tp1Price,
      tp2Price: ts.tp2Price ?? ts.targetPrice,
      targetPrice: ts.targetPrice,
      cancelIfPriceExceeds: ts.cancelIfPriceExceeds,
      riskRewardRatio: ts.riskRewardRatio,
      entryMode: ts.entryMode,
      tag: tags.slice(0, 2).join(' · ') || undefined,
    };
  }

  if (signal.addPlan && signal.addPlan.tiers.length > 0) {
    const t1 = signal.addPlan.tiers[0];
    const t2 = signal.addPlan.tiers[1];
    const inv = signal.addPlan.invalidationPrice;
    const risk = Math.max(1e-8, t1.price - inv);
    const tp1 = t1.price + risk * 1.5;
    const tp2 = t1.price + risk * 2.5;
    return {
      id: signal.id,
      symbol: signal.symbol,
      timeframe: signal.timeframe,
      direction: 'LONG',
      title: '分批加仓计划',
      convictionScore: signal.score,
      entryPrice: t1.price,
      splitEntries: t2
        ? [
            { tranche: 1, ratioPct: 40, price: t1.price, basis: t1.label },
            { tranche: 2, ratioPct: 60, price: t2.price, basis: t2.label },
          ]
        : undefined,
      stopLossPrice: inv,
      tp1Price: tp1,
      tp2Price: tp2,
      targetPrice: tp2,
      riskRewardRatio: 2.5,
      entryMode: 'PULLBACK_LIMIT',
      tag: '回调接针',
    };
  }

  return null;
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
          (item.status === 'ACTIVE' || item.status === 'TRIGGERED')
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
