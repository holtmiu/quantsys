import type {
  AlertAsyncTechnicalAnalysis,
  AlertAutomationPayload,
  AlertDataQuality,
  AlertTriggerEvent,
  AlertTriggerOrigin,
  Candle,
  ChartPriceAlert,
  PriceAlertConfirmMode,
  PriceAlertMarketScope,
  PriceAlertPriceType,
  PriceAlertSessionFilter,
  SymbolId,
} from './types.ts';

export const ALERT_AUTOMATION_PREFIX = '[OpenQuant Alert]' as const;

export interface UsdmTickEvent {
  contractSymbol: string;
  market: PriceAlertMarketScope;
  priceType: PriceAlertPriceType;
  source: 'BINANCE_USDM_WS' | 'BINANCE_USDM_REST_BACKFILL' | 'MANUAL_TEST';
  price: number;
  /** Exchange event timestamp in milliseconds */
  exchangeEventTimeMs: number;
  /** Local server receive timestamp in milliseconds */
  receivedAtMs: number;
  /** Explicit guard flag: 24h high/low summary values MUST NEVER trigger price alerts */
  is24hHighLow?: boolean;
}

export interface ContractResolutionResult {
  valid: boolean;
  canonicalSymbol: SymbolId;
  contractSymbol: string;
  marketType: PriceAlertMarketScope;
  reason?: string;
}

/**
 * Formats an epoch millisecond timestamp in ISO-8601 UTC (`YYYY-MM-DD HH:mm:ss UTC`).
 */
export function formatUtcTime(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return 'INVALID_TIME';
  const iso = d.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

/**
 * Formats an epoch millisecond timestamp in Beijing time (`Asia/Shanghai`, UTC+8).
 */
export function formatBeijingTime(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return 'INVALID_TIME';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}:${get('second')} CST (UTC+8)`;
}

/**
 * Formats an epoch millisecond timestamp in US Eastern Time (`America/New_York`),
 * automatically resolving EST (UTC-5) vs EDT (UTC-4) across DST transitions.
 */
export function formatUsEasternTime(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return 'INVALID_TIME';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  const tzName = get('timeZoneName') || 'ET';
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}:${get('second')} ${tzName}`;
}

/**
 * Evaluates whether `epochMs` falls inside the configured US Eastern trading session.
 * Automatically handles US Daylight Saving Time (EST vs EDT) and cross-midnight UTC/Beijing dates.
 */
export function isWithinUsTradingSession(
  epochMs: number,
  sessionFilter: PriceAlertSessionFilter = 'ALL_24X7'
): boolean {
  if (sessionFilter === 'ALL_24X7') return true;
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return false;

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  if (weekday === 'Sat' || weekday === 'Sun') return false;

  const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const minutesOfDay = hour * 60 + minute;

  if (sessionFilter === 'US_REGULAR') {
    // 09:30 - 16:00 ET
    return minutesOfDay >= 9 * 60 + 30 && minutesOfDay < 16 * 60;
  }
  if (sessionFilter === 'US_EXTENDED') {
    // 04:00 - 20:00 ET (pre-market + regular + after-hours)
    return minutesOfDay >= 4 * 60 && minutesOfDay < 20 * 60;
  }
  return true;
}

/**
 * Computes the next US regular-market close (16:00 America/New_York) Unix timestamp in seconds.
 * Correctly handles DST boundaries and cross-midnight UTC/Beijing transitions.
 */
export function computeNextUsMarketCloseEpochSec(nowMs: number = Date.now()): number {
  const probe = new Date(nowMs);
  // Search forward up to 7 days in 15-minute increments for the next weekday 16:00 ET
  const startMin = Math.ceil(probe.getTime() / (15 * 60_000)) * (15 * 60_000);
  for (let offsetMs = 0; offsetMs <= 7 * 24 * 3600_000; offsetMs += 15 * 60_000) {
    const candidate = new Date(startMin + offsetMs);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(candidate);
    const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
    const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    if (weekday !== 'Sat' && weekday !== 'Sun' && hour === 16 && minute === 0) {
      return Math.floor(candidate.getTime() / 1000);
    }
  }
  return Math.floor((nowMs + 24 * 3600_000) / 1000);
}

/**
 * Strictly resolves whether a symbol represents a Binance USDⓈ-M Perpetual contract.
 * NEVER silently aliases cash US equities (`NVDA.US`, `PLTR.US`) or Spot (`BTC/USDT`, `GOOGLB/USDT`)
 * into a perpetual contract unless the caller explicitly specifies `marketType: 'BINANCE_USDM_PERP'`
 * and a valid `contractSymbol` (or passes `/USDT:PERP`).
 */
export function resolveBinanceUsdmContract(
  symbol: SymbolId,
  explicitMarketType?: PriceAlertMarketScope,
  explicitContractSymbol?: string
): ContractResolutionResult {
  const raw = String(symbol ?? '').trim().toUpperCase();
  const explicitContract = String(explicitContractSymbol ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  if (raw.endsWith('/USDT:PERP')) {
    const base = raw.slice(0, -'/USDT:PERP'.length).replace(/[^A-Z0-9]/g, '');
    if (!base) {
      return {
        valid: false,
        canonicalSymbol: raw,
        contractSymbol: '',
        marketType: 'BINANCE_USDM_PERP',
        reason: '无效永续合约标的格式',
      };
    }
    const contract = `${base}USDT`;
    if (explicitContract && explicitContract !== contract) {
      return {
        valid: false,
        canonicalSymbol: raw,
        contractSymbol: contract,
        marketType: 'BINANCE_USDM_PERP',
        reason: `合约标识冲突：${raw} 对应 ${contract}，与指定合约 ${explicitContract} 不一致`,
      };
    }
    return {
      valid: true,
      canonicalSymbol: `${base}/USDT:PERP`,
      contractSymbol: contract,
      marketType: 'BINANCE_USDM_PERP',
    };
  }

  // Raw Binance USD-M contract format like "PLTRUSDT" when marketType explicitly declared BINANCE_USDM_PERP
  if (explicitMarketType === 'BINANCE_USDM_PERP') {
    const candidate = explicitContract || raw.replace(/[^A-Z0-9]/g, '');
    if (
      candidate.endsWith('USDT') &&
      candidate.length > 4 &&
      !raw.endsWith('.US') &&
      !raw.endsWith('.HK') &&
      !raw.endsWith('.SH') &&
      !raw.endsWith('.SZ')
    ) {
      const base = candidate.slice(0, -4);
      return {
        valid: true,
        canonicalSymbol: `${base}/USDT:PERP`,
        contractSymbol: candidate,
        marketType: 'BINANCE_USDM_PERP',
      };
    }
    return {
      valid: false,
      canonicalSymbol: raw,
      contractSymbol: '',
      marketType: 'BINANCE_USDM_PERP',
      reason: `禁止混用正股/现货标的 (${raw}) 作为币安 U 本位永续合约监听目标`,
    };
  }

  if (raw.endsWith('.US') || raw.endsWith('.HK') || raw.endsWith('.SH') || raw.endsWith('.SZ')) {
    return {
      valid: false,
      canonicalSymbol: raw,
      contractSymbol: '',
      marketType: 'EQUITY',
      reason: `${raw} 为正股标的，不是币安 U 本位永续合约（如需监听永续，请使用 ${raw.split('.')[0]}/USDT:PERP）`,
    };
  }

  return {
    valid: false,
    canonicalSymbol: raw,
    contractSymbol: '',
    marketType: 'SPOT',
    reason: `${raw} 为现货标的，不是币安 U 本位永续合约（如需监听永续，请使用 :PERP 合约标识）`,
  };
}

export interface TickValidationResult {
  accepted: boolean;
  quality: AlertDataQuality;
  reason?: string;
}

/**
 * Validates that an incoming tick strictly matches an alert's contract, market, price type,
 * monotonic event time, and freshness constraints.
 */
export function validateTickForAlert(params: {
  alert: ChartPriceAlert;
  tick: UsdmTickEvent;
  maxStaleMs?: number;
  lastAcceptedEventTimeMs?: number | null;
  nowMs?: number;
}): TickValidationResult {
  const { alert, tick, lastAcceptedEventTimeMs } = params;
  const nowMs = params.nowMs ?? Date.now();
  const maxStaleMs = params.maxStaleMs ?? 30_000;

  if (tick.is24hHighLow) {
    return {
      accepted: false,
      quality: 'SOURCE_CONFLICT',
      reason: '拒绝使用 24 小时高低价作为触价依据',
    };
  }

  if (!Number.isFinite(tick.price) || tick.price <= 0) {
    return {
      accepted: false,
      quality: 'SOURCE_CONFLICT',
      reason: '无效行情价格',
    };
  }

  const resolved = resolveBinanceUsdmContract(
    alert.symbol,
    alert.marketType,
    alert.contractSymbol
  );
  if (!resolved.valid) {
    return {
      accepted: false,
      quality: 'SOURCE_CONFLICT',
      reason: resolved.reason ?? '非币安 U 本位永续合约',
    };
  }

  if (tick.market !== 'BINANCE_USDM_PERP') {
    return {
      accepted: false,
      quality: 'SOURCE_CONFLICT',
      reason: `行情市场类型冲突：期望 BINANCE_USDM_PERP，实际收到 ${tick.market}`,
    };
  }

  if (tick.contractSymbol.toUpperCase() !== resolved.contractSymbol.toUpperCase()) {
    return {
      accepted: false,
      quality: 'SOURCE_CONFLICT',
      reason: `合约不匹配：提醒监听 ${resolved.contractSymbol}，收到 ${tick.contractSymbol}`,
    };
  }

  const expectedPriceType = alert.priceType ?? 'LAST_PRICE';
  if (tick.priceType !== expectedPriceType) {
    return {
      accepted: false,
      quality: 'SOURCE_CONFLICT',
      reason: `价格类型冲突：期望 ${expectedPriceType}，收到 ${tick.priceType}`,
    };
  }

  if (
    typeof lastAcceptedEventTimeMs === 'number' &&
    lastAcceptedEventTimeMs > 0 &&
    tick.exchangeEventTimeMs < lastAcceptedEventTimeMs
  ) {
    return {
      accepted: false,
      quality: 'DEGRADED_OUT_OF_ORDER',
      reason: `检测到乱序报价：事件时间 ${tick.exchangeEventTimeMs} < 上一次 ${lastAcceptedEventTimeMs}`,
    };
  }

  if (
    tick.source === 'BINANCE_USDM_WS' &&
    nowMs - tick.exchangeEventTimeMs > maxStaleMs
  ) {
    return {
      accepted: false,
      quality: 'DEGRADED_STALE',
      reason: `报价陈旧：延迟 ${Math.round((nowMs - tick.exchangeEventTimeMs) / 1000)}s 超过 ${Math.round(maxStaleMs / 1000)}s 阈值`,
    };
  }

  return { accepted: true, quality: 'LIVE' };
}

export interface CrossingEvaluationResult {
  action:
    | 'NO_CHANGE'
    | 'EXPIRED'
    | 'MARK_INITIAL_CROSSED'
    | 'ARMED_WAIT_5M_CLOSE'
    | 'TRIGGERED';
  reclaimed: boolean | null;
  reason?: string;
}

/**
 * Pure deterministic crossing evaluator for server-side USDⓈ-M alerts:
 * - BELOW: `prevPrice > threshold && newPrice <= threshold`
 * - ABOVE: `prevPrice < threshold && newPrice >= threshold`
 * - Initial load already beyond threshold: marks `ALREADY_CROSSED_AT_LOAD` without false trigger!
 * - Supports expiry, US Eastern session window, cooldown, one-shot, TOUCH_ONLY & CLOSE_5M_CONFIRM.
 */
export function evaluateServerAlertCrossing(params: {
  alert: ChartPriceAlert;
  prevPrice: number | null;
  newPrice: number;
  eventTimeMs: number;
  isInitialLoad?: boolean;
  closed5mCandle?: Candle | null;
}): CrossingEvaluationResult {
  const { alert, prevPrice, newPrice, eventTimeMs, isInitialLoad = false, closed5mCandle } = params;

  if (alert.status !== 'ACTIVE' || alert.enabled === false) {
    return { action: 'NO_CHANGE', reclaimed: null };
  }

  const eventSec = Math.floor(eventTimeMs / 1000);
  if (typeof alert.expiresAt === 'number' && alert.expiresAt > 0 && eventSec >= alert.expiresAt) {
    return {
      action: 'EXPIRED',
      reclaimed: null,
      reason: `提醒已于 ${formatBeijingTime(alert.expiresAt * 1000)} 过期`,
    };
  }

  if (!isWithinUsTradingSession(eventTimeMs, alert.sessionFilter ?? 'ALL_24X7')) {
    return { action: 'NO_CHANGE', reclaimed: null, reason: '当前不在设定的美东监听时段内' };
  }

  if (
    typeof alert.cooldownSec === 'number' &&
    alert.cooldownSec > 0 &&
    typeof alert.triggeredAt === 'number' &&
    eventSec - alert.triggeredAt < alert.cooldownSec
  ) {
    return { action: 'NO_CHANGE', reclaimed: null, reason: '冷却期内忽略重复触发' };
  }

  const threshold = alert.targetPrice;
  const confirmMode: PriceAlertConfirmMode =
    alert.confirmMode ?? (alert.requireReversalConfirm ? 'CLOSE_5M_CONFIRM' : 'TOUCH_ONLY');

  const alreadyBeyondNow =
    alert.condition === 'BELOW' ? newPrice <= threshold : newPrice >= threshold;

  // Initial load without previous observed tick: if already beyond threshold, mark separately and DO NOT false-trigger!
  if (isInitialLoad || prevPrice === null || !Number.isFinite(prevPrice) || prevPrice <= 0) {
    if (alreadyBeyondNow && alert.initialCrossedState !== 'ALREADY_CROSSED_AT_LOAD') {
      return {
        action: 'MARK_INITIAL_CROSSED',
        reclaimed: null,
        reason: `首次加载时现价 (${newPrice}) 已越过阈值 (${threshold})，仅标记不误触发`,
      };
    }
    return { action: 'NO_CHANGE', reclaimed: null };
  }

  // Strict crossing check:
  // BELOW: prevPrice > threshold && newPrice <= threshold
  // ABOVE: prevPrice < threshold && newPrice >= threshold
  const crossedNow =
    alert.condition === 'BELOW'
      ? prevPrice > threshold && newPrice <= threshold
      : prevPrice < threshold && newPrice >= threshold;

  if (confirmMode === 'TOUCH_ONLY') {
    if (!crossedNow) {
      return { action: 'NO_CHANGE', reclaimed: null };
    }
    return {
      action: 'TRIGGERED',
      reclaimed: false,
      reason: `${alert.condition === 'BELOW' ? '下穿' : '上穿'}阈值 ${threshold}（前价 ${prevPrice} → 现价 ${newPrice}）`,
    };
  }

  // CLOSE_5M_CONFIRM mode:
  // 1) If already armed and a closed 5m candle arrives whose end >= armedAt, confirm trigger!
  if (alert.armedAt) {
    if (closed5mCandle) {
      const candleCloseTimeSec = closed5mCandle.time + 300;
      if (candleCloseTimeSec >= alert.armedAt) {
        const reclaimed =
          alert.condition === 'BELOW'
            ? closed5mCandle.close > threshold
            : closed5mCandle.close < threshold;
        return {
          action: 'TRIGGERED',
          reclaimed,
          reason: reclaimed
            ? `5m 已收盘 K 线收回阈值 (${closed5mCandle.close} ${alert.condition === 'BELOW' ? '>' : '<'} ${threshold})`
            : `5m 已收盘 K 线确认有效${alert.condition === 'BELOW' ? '跌破' : '突破'} (${closed5mCandle.close})`,
        };
      }
    }
    return { action: 'NO_CHANGE', reclaimed: null };
  }

  // 2) Not yet armed: arm on strict crossing
  if (crossedNow) {
    return {
      action: 'ARMED_WAIT_5M_CLOSE',
      reclaimed: null,
      reason: `已触及 ${threshold}，等待当前 5m K 线收盘确认`,
    };
  }

  return { action: 'NO_CHANGE', reclaimed: null };
}

/**
 * Builds the stable `[OpenQuant Alert]` automation payload and concise Chinese mobile-first headline
 * suitable for Slack Incoming Webhooks, Email/Gmail, and ChatGPT Slack/Gmail event automations.
 */
export function buildAlertAutomationPayload(params: {
  eventId: string;
  symbol: SymbolId;
  contractSymbol: string;
  priceType: PriceAlertPriceType;
  source: string;
  direction: 'ABOVE' | 'BELOW';
  threshold: number;
  triggerPrice: number;
  latestPrice: number;
  exchangeEventTimeMs: number;
  triggerOrigin: AlertTriggerOrigin;
  dataQuality: AlertDataQuality;
  confirmMode: PriceAlertConfirmMode;
  reclaimed: boolean | null;
  detailUrl: string;
  label?: string;
  note?: string;
  analysis?: AlertAsyncTechnicalAnalysis;
}): AlertAutomationPayload {
  const dirZh = params.direction === 'BELOW' ? '下穿' : '上穿';
  const originTag =
    params.triggerOrigin === 'BACKFILL_DELAYED'
      ? ' [断流补报]'
      : params.triggerOrigin === 'UNKNOWN_UNVERIFIED'
        ? ' [待核验]'
        : '';
  const reclaimedTag =
    params.reclaimed === true ? ' · 已收回' : params.reclaimed === false ? '' : '';
  const headline = `${ALERT_AUTOMATION_PREFIX} ${params.symbol} ${dirZh} ${params.threshold} | 触发 ${params.triggerPrice} | 现价 ${params.latestPrice}${reclaimedTag}${originTag}`;

  return {
    prefix: ALERT_AUTOMATION_PREFIX,
    headline,
    event_id: params.eventId,
    symbol: params.symbol,
    contract_symbol: params.contractSymbol,
    market: 'BINANCE_USDM_PERP',
    price_type: params.priceType,
    source: params.source,
    direction: params.direction,
    direction_zh: dirZh,
    threshold: params.threshold,
    trigger_price: params.triggerPrice,
    latest_price: params.latestPrice,
    utc_time: formatUtcTime(params.exchangeEventTimeMs),
    beijing_time: formatBeijingTime(params.exchangeEventTimeMs),
    us_eastern_time: formatUsEasternTime(params.exchangeEventTimeMs),
    trigger_origin: params.triggerOrigin,
    data_quality: params.dataQuality,
    confirm_mode: params.confirmMode,
    reclaimed: params.reclaimed,
    levels: {
      poc_1h: params.analysis?.timeframe1hPoc ?? null,
      nearest_support: params.analysis?.nearestSupport ?? null,
      nearest_resistance: params.analysis?.nearestResistance ?? null,
      invalidation_price: params.analysis?.invalidationPrice ?? null,
    },
    net_r_after_costs:
      params.analysis?.status === 'VERIFIED' &&
      typeof params.analysis.netR === 'number' &&
      Number.isFinite(params.analysis.netR)
        ? Number(params.analysis.netR.toFixed(2))
        : 'UNVERIFIED',
    detail_url: params.detailUrl,
    note: params.note || params.label || undefined,
  };
}

/**
 * Formats a concise mobile-friendly notification body (facts first; never mentions trading actions or account secrets).
 */
export function formatAlertNotificationText(event: AlertTriggerEvent): string {
  const p = event.structuredPayload;
  const lines = [
    p.headline,
    `合约: ${p.contract_symbol} (${p.market} · ${p.price_type})`,
    `来源: ${p.source} · 数据质量: ${p.data_quality} · 延迟: ${event.latencyMs}ms`,
    `时间: ${p.beijing_time} | ${p.us_eastern_time} | ${p.utc_time}`,
    `模式: ${p.confirm_mode === 'CLOSE_5M_CONFIRM' ? '5m收盘确认' : '仅触价'}${p.reclaimed !== null ? ` · 是否收回: ${p.reclaimed ? '是' : '否'}` : ''}`,
  ];
  if (p.note) {
    lines.push(`备注: ${p.note}`);
  }
  if (event.analysis) {
    if (event.analysis.status === 'VERIFIED') {
      lines.push(
        `结构参考(异步): 1h POC=${p.levels.poc_1h ?? '-'} · 支撑=${p.levels.nearest_support ?? '-'} · 阻力=${p.levels.nearest_resistance ?? '-'} · 失效位=${p.levels.invalidation_price ?? '-'} · 净R(含双边费+滑点)=${p.net_r_after_costs}`
      );
      if (event.analysis.confirm5mSummary) {
        lines.push(`5m确认: ${event.analysis.confirm5mSummary}`);
      }
    } else {
      lines.push(`结构参考(异步): 未验证 (${event.analysis.note})`);
    }
  }
  lines.push(`详情: ${p.detail_url}`);
  lines.push(`event_id: ${p.event_id}`);
  return lines.join('\n');
}

/**
 * Computes net reward-to-risk ratio after explicit round-trip fees and slippage.
 * NEVER shrinks stop-loss to chase an artificial 3R target; returns null when inputs or geometry are invalid.
 */
export function computeNetRAfterCosts(params: {
  entryPrice: number;
  stopLossPrice: number;
  targetPrice: number;
  feeBpsRoundTrip?: number;
  slippageBpsRoundTrip?: number;
}): { netR: number | null; reason?: string } {
  const { entryPrice, stopLossPrice, targetPrice } = params;
  const feeBps = params.feeBpsRoundTrip ?? 10; // 5 bps per side * 2
  const slipBps = params.slippageBpsRoundTrip ?? 6; // 3 bps per side * 2

  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(stopLossPrice) ||
    stopLossPrice <= 0 ||
    !Number.isFinite(targetPrice) ||
    targetPrice <= 0
  ) {
    return { netR: null, reason: '价位数据不足，标为未验证' };
  }

  const rawRisk = Math.abs(entryPrice - stopLossPrice);
  const rawReward = Math.abs(targetPrice - entryPrice);
  if (rawRisk <= 1e-8 || rawReward <= 1e-8) {
    return { netR: null, reason: '止损或目标距离为零，标为未验证' };
  }

  // Geometry check: target and stop must be on opposite sides of entry
  const isLong = targetPrice > entryPrice;
  if (isLong && stopLossPrice >= entryPrice) {
    return { netR: null, reason: '多头失效位未低于入场价，标为未验证' };
  }
  if (!isLong && stopLossPrice <= entryPrice) {
    return { netR: null, reason: '空头失效位未高于入场价，标为未验证' };
  }

  const roundTripCostPrice = entryPrice * ((feeBps + slipBps) / 10_000);
  const effectiveRisk = rawRisk + roundTripCostPrice;
  const effectiveReward = Math.max(0, rawReward - roundTripCostPrice);
  return {
    netR: Number((effectiveReward / effectiveRisk).toFixed(2)),
  };
}
