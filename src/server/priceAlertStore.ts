import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildAlertAutomationPayload,
  formatAlertNotificationText,
  formatBeijingTime,
  formatUsEasternTime,
  formatUtcTime,
  resolveBinanceUsdmContract,
} from '../quant/alertTimeAndRules.ts';
import type {
  AlertAsyncTechnicalAnalysis,
  AlertDataQuality,
  AlertTriggerEvent,
  AlertTriggerOrigin,
  ChartPriceAlert,
  NotificationChannelType,
  NotificationOutboxItem,
  PriceAlertConfirmMode,
  PriceAlertMarketScope,
  PriceAlertPriceType,
  PriceAlertSessionFilter,
  SymbolId,
  UserNotificationChannelConfig,
} from '../quant/types.ts';

const DEFAULT_STORE_FILE = path.resolve(
  process.cwd(),
  '.quantdesk-data',
  'server-price-alerts.json'
);
const MAX_ALERTS_PER_USER = 120;
const MAX_EVENTS_PER_USER = 200;
const MAX_OUTBOX_ITEMS = 400;
const MAX_DEDUPE_KEYS = 2000;

export const DEFAULT_LOCAL_USER_ID = 'default-owner';

interface PersistedServerAlertsState {
  version: 1;
  updatedAtMs: number;
  alerts: ChartPriceAlert[];
  events: AlertTriggerEvent[];
  outbox: NotificationOutboxItem[];
  channelConfigs: Record<string, UserNotificationChannelConfig>;
  seenDedupeKeys: Record<string, number>;
}

export interface CreateServerPriceAlertInput {
  symbol: SymbolId;
  targetPrice: number;
  condition: 'ABOVE' | 'BELOW';
  currentPrice?: number;
  label?: string;
  note?: string;
  source?: 'MANUAL' | 'CHART_CTX' | 'RADAR_PLAN';
  marketType?: PriceAlertMarketScope;
  contractSymbol?: string;
  priceType?: PriceAlertPriceType;
  confirmMode?: PriceAlertConfirmMode;
  requireReversalConfirm?: boolean;
  expiresAt?: number | null;
  sessionFilter?: PriceAlertSessionFilter;
  oneShot?: boolean;
  cooldownSec?: number;
  enabled?: boolean;
  nowSec?: number;
}

export interface UpdateServerPriceAlertPatch {
  enabled?: boolean;
  label?: string;
  note?: string;
  targetPrice?: number;
  condition?: 'ABOVE' | 'BELOW';
  confirmMode?: PriceAlertConfirmMode;
  requireReversalConfirm?: boolean;
  expiresAt?: number | null;
  sessionFilter?: PriceAlertSessionFilter;
  cooldownSec?: number;
  oneShot?: boolean;
  rearm?: boolean;
  currentPrice?: number;
}

export function sanitizeUserId(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return DEFAULT_LOCAL_USER_ID;
  if (!/^[a-zA-Z0-9._@-]{2,64}$/.test(s)) {
    throw new Error('无效的用户标识格式（仅允许 2-64 位字母、数字及 ._@-）。');
  }
  return s;
}

function resolveSafeStorePath(customPath?: string): string {
  if (!customPath) return DEFAULT_STORE_FILE;
  const resolved = path.resolve(customPath);
  const cwdBase = path.resolve(process.cwd());
  const tmpBase = path.resolve('/tmp');
  if (
    !resolved.startsWith(cwdBase + path.sep) &&
    !resolved.startsWith(tmpBase + path.sep)
  ) {
    throw new Error('Alert store path outside allowed directory.');
  }
  return resolved;
}

function emptyState(nowMs = Date.now()): PersistedServerAlertsState {
  return {
    version: 1,
    updatedAtMs: nowMs,
    alerts: [],
    events: [],
    outbox: [],
    channelConfigs: {},
    seenDedupeKeys: {},
  };
}

function buildSemanticKey(alert: {
  symbol: string;
  contractSymbol?: string;
  condition: string;
  targetPrice: number;
  note?: string;
  label?: string;
}): string {
  const sym = (alert.contractSymbol || alert.symbol).trim().toUpperCase();
  const px = Number(alert.targetPrice).toFixed(6);
  const memo = (alert.note || alert.label || '').trim().toLowerCase();
  return `${sym}|${alert.condition}|${px}|${memo}`;
}

export class ServerPriceAlertStore {
  private readonly storePath: string;
  private state: PersistedServerAlertsState;

  constructor(customStorePath?: string) {
    this.storePath = resolveSafeStorePath(customStorePath);
    this.state = this.loadFromDisk();
  }

  public getStorePath(): string {
    return this.storePath;
  }

  /**
   * Reloads latest persisted state from disk (supports multi-process coordination between
   * web server and standalone daemon worker sharing the same state file).
   */
  public reloadFromDisk(): void {
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): PersistedServerAlertsState {
    try {
      if (fs.existsSync(this.storePath)) {
        const raw = fs.readFileSync(this.storePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedServerAlertsState>;
        return {
          version: 1,
          updatedAtMs:
            typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : Date.now(),
          alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
          events: Array.isArray(parsed.events) ? parsed.events : [],
          outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
          channelConfigs:
            parsed.channelConfigs && typeof parsed.channelConfigs === 'object'
              ? parsed.channelConfigs
              : {},
          seenDedupeKeys:
            parsed.seenDedupeKeys && typeof parsed.seenDedupeKeys === 'object'
              ? parsed.seenDedupeKeys
              : {},
        };
      }
    } catch {
      // Fallback to fresh empty state on corrupt JSON
    }
    return emptyState();
  }

  private persist(): void {
    this.state.updatedAtMs = Date.now();
    // Bound seenDedupeKeys to prevent unbounded file growth
    const dedupeEntries = Object.entries(this.state.seenDedupeKeys);
    if (dedupeEntries.length > MAX_DEDUPE_KEYS) {
      dedupeEntries.sort((a, b) => b[1] - a[1]);
      this.state.seenDedupeKeys = Object.fromEntries(dedupeEntries.slice(0, MAX_DEDUPE_KEYS));
    }
    const dir = path.dirname(this.storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${this.storePath}.tmp.${process.pid}.${Date.now()}.${Math.random()
      .toString(36)
      .slice(2, 6)}`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.storePath);
  }

  public getUserChannelConfig(userId: string): UserNotificationChannelConfig {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    const existing = this.state.channelConfigs[uid];
    if (existing) {
      return { ...existing };
    }
    return {
      userId: uid,
      inAppEnabled: true,
      slackEnabled: true,
      slackChannelLabel: '#openquant-alerts',
      emailEnabled: false,
      emailTo: undefined,
      updatedAtMs: Date.now(),
    };
  }

  public updateUserChannelConfig(
    userId: string,
    patch: Partial<
      Pick<
        UserNotificationChannelConfig,
        'inAppEnabled' | 'slackEnabled' | 'slackChannelLabel' | 'emailEnabled' | 'emailTo'
      >
    >
  ): UserNotificationChannelConfig {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    const current = this.getUserChannelConfig(uid);
    const emailTo =
      patch.emailTo !== undefined ? String(patch.emailTo).trim() || undefined : current.emailTo;
    if (emailTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTo)) {
      throw new Error('收件邮箱格式无效，请输入有效的邮箱地址。');
    }
    const slackChannelLabel =
      patch.slackChannelLabel !== undefined
        ? String(patch.slackChannelLabel).trim().slice(0, 80) || '#openquant-alerts'
        : current.slackChannelLabel;

    const updated: UserNotificationChannelConfig = {
      userId: uid,
      inAppEnabled:
        typeof patch.inAppEnabled === 'boolean' ? patch.inAppEnabled : current.inAppEnabled,
      slackEnabled:
        typeof patch.slackEnabled === 'boolean' ? patch.slackEnabled : current.slackEnabled,
      slackChannelLabel,
      emailEnabled:
        typeof patch.emailEnabled === 'boolean' ? patch.emailEnabled : current.emailEnabled,
      emailTo,
      updatedAtMs: Date.now(),
    };
    this.state.channelConfigs[uid] = updated;
    this.persist();
    return { ...updated };
  }

  public listAlerts(userId: string): ChartPriceAlert[] {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    return this.state.alerts.filter((a) => (a.userId ?? DEFAULT_LOCAL_USER_ID) === uid);
  }

  /**
   * Lists all enabled ACTIVE Binance USD-M perp alerts across all users for the background worker.
   * Each alert retains its strict `userId` so triggers and notifications stay strictly isolated.
   */
  public listAllActiveUsdmAlerts(): ChartPriceAlert[] {
    this.reloadFromDisk();
    return this.state.alerts.filter(
      (a) =>
        a.status === 'ACTIVE' &&
        a.enabled !== false &&
        a.marketType === 'BINANCE_USDM_PERP' &&
        Boolean(a.contractSymbol)
    );
  }

  public getAlertForUser(userId: string, alertId: string): ChartPriceAlert | null {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    return (
      this.state.alerts.find(
        (a) => a.id === alertId && (a.userId ?? DEFAULT_LOCAL_USER_ID) === uid
      ) ?? null
    );
  }

  public createAlert(userId: string, input: CreateServerPriceAlertInput): ChartPriceAlert {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();

    if (!Number.isFinite(input.targetPrice) || input.targetPrice <= 0) {
      throw new Error('目标触发价必须是大于 0 的有效数字。');
    }
    if (input.condition !== 'ABOVE' && input.condition !== 'BELOW') {
      throw new Error('触发方向必须为 ABOVE（上穿）或 BELOW（下穿）。');
    }

    const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
    const resolved = resolveBinanceUsdmContract(
      input.symbol,
      input.marketType,
      input.contractSymbol
    );

    if (input.marketType === 'BINANCE_USDM_PERP' && !resolved.valid) {
      throw new Error(resolved.reason ?? '非有效币安 U 本位永续合约标识');
    }

    const confirmMode: PriceAlertConfirmMode =
      input.confirmMode ?? (input.requireReversalConfirm ? 'CLOSE_5M_CONFIRM' : 'TOUCH_ONLY');
    const enabled = input.enabled !== false;
    const isUsdm = resolved.valid;
    const status: ChartPriceAlert['status'] = enabled ? 'ACTIVE' : 'DISABLED';

    const alert: ChartPriceAlert = {
      id: `spa_${nowSec.toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      userId: uid,
      symbol: isUsdm ? resolved.canonicalSymbol : input.symbol.trim().toUpperCase(),
      contractSymbol: isUsdm ? resolved.contractSymbol : undefined,
      marketType: isUsdm ? 'BINANCE_USDM_PERP' : resolved.marketType,
      priceType: input.priceType ?? 'LAST_PRICE',
      targetPrice: input.targetPrice,
      condition: input.condition,
      label: input.label?.trim().slice(0, 120) || undefined,
      note: input.note?.trim().slice(0, 300) || undefined,
      source: input.source ?? 'MANUAL',
      createdAt: nowSec,
      updatedAt: nowSec,
      createdPrice:
        typeof input.currentPrice === 'number' &&
        Number.isFinite(input.currentPrice) &&
        input.currentPrice > 0
          ? input.currentPrice
          : input.targetPrice,
      status,
      enabled,
      syncState: isUsdm && enabled ? 'MONITORING' : 'SYNCED',
      confirmMode,
      requireReversalConfirm: confirmMode === 'CLOSE_5M_CONFIRM',
      expiresAt:
        typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt) && input.expiresAt > 0
          ? Math.floor(input.expiresAt)
          : null,
      sessionFilter: input.sessionFilter ?? 'ALL_24X7',
      oneShot: input.oneShot !== false,
      cooldownSec:
        typeof input.cooldownSec === 'number' && input.cooldownSec > 0
          ? Math.floor(input.cooldownSec)
          : 0,
      rearmCount: 0,
      initialCrossedState: 'NOT_CROSSED',
    };

    const userAlerts = this.state.alerts.filter(
      (a) => (a.userId ?? DEFAULT_LOCAL_USER_ID) === uid
    );
    const otherAlerts = this.state.alerts.filter(
      (a) => (a.userId ?? DEFAULT_LOCAL_USER_ID) !== uid
    );
    this.state.alerts = [alert, ...userAlerts].slice(0, MAX_ALERTS_PER_USER).concat(otherAlerts);
    this.persist();
    return { ...alert };
  }

  public updateAlert(
    userId: string,
    alertId: string,
    patch: UpdateServerPriceAlertPatch,
    nowSec = Math.floor(Date.now() / 1000)
  ): ChartPriceAlert | null {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    const idx = this.state.alerts.findIndex(
      (a) => a.id === alertId && (a.userId ?? DEFAULT_LOCAL_USER_ID) === uid
    );
    if (idx === -1) return null;

    const existing = this.state.alerts[idx];
    const next: ChartPriceAlert = { ...existing, updatedAt: nowSec };

    if (typeof patch.targetPrice === 'number' && Number.isFinite(patch.targetPrice) && patch.targetPrice > 0) {
      next.targetPrice = patch.targetPrice;
    }
    if (patch.condition === 'ABOVE' || patch.condition === 'BELOW') {
      next.condition = patch.condition;
    }
    if (patch.label !== undefined) {
      next.label = patch.label.trim().slice(0, 120) || undefined;
    }
    if (patch.note !== undefined) {
      next.note = patch.note.trim().slice(0, 300) || undefined;
    }
    if (patch.confirmMode === 'TOUCH_ONLY' || patch.confirmMode === 'CLOSE_5M_CONFIRM') {
      next.confirmMode = patch.confirmMode;
      next.requireReversalConfirm = patch.confirmMode === 'CLOSE_5M_CONFIRM';
    } else if (typeof patch.requireReversalConfirm === 'boolean') {
      next.requireReversalConfirm = patch.requireReversalConfirm;
      next.confirmMode = patch.requireReversalConfirm ? 'CLOSE_5M_CONFIRM' : 'TOUCH_ONLY';
    }
    if (patch.expiresAt !== undefined) {
      next.expiresAt =
        typeof patch.expiresAt === 'number' && Number.isFinite(patch.expiresAt) && patch.expiresAt > 0
          ? Math.floor(patch.expiresAt)
          : null;
    }
    if (
      patch.sessionFilter === 'ALL_24X7' ||
      patch.sessionFilter === 'US_REGULAR' ||
      patch.sessionFilter === 'US_EXTENDED'
    ) {
      next.sessionFilter = patch.sessionFilter;
    }
    if (typeof patch.cooldownSec === 'number' && patch.cooldownSec >= 0) {
      next.cooldownSec = Math.floor(patch.cooldownSec);
    }
    if (typeof patch.oneShot === 'boolean') {
      next.oneShot = patch.oneShot;
    }

    if (patch.rearm) {
      const refPx =
        typeof patch.currentPrice === 'number' && Number.isFinite(patch.currentPrice) && patch.currentPrice > 0
          ? patch.currentPrice
          : existing.lastObservedPrice ?? existing.createdPrice;
      next.status = 'ACTIVE';
      next.enabled = true;
      next.syncState = next.marketType === 'BINANCE_USDM_PERP' ? 'MONITORING' : 'SYNCED';
      next.createdPrice = refPx;
      next.triggeredAt = undefined;
      next.triggeredPrice = undefined;
      next.armedAt = undefined;
      next.armedPrice = undefined;
      next.confirmReason = undefined;
      next.lastError = undefined;
      next.initialCrossedState = 'NOT_CROSSED';
      next.rearmCount = (existing.rearmCount ?? 0) + 1;
    } else if (typeof patch.enabled === 'boolean') {
      next.enabled = patch.enabled;
      if (!patch.enabled) {
        if (next.status === 'ACTIVE') {
          next.status = 'DISABLED';
        }
        next.syncState = 'SYNCED';
      } else if (next.status === 'DISABLED' || next.status === 'ERROR') {
        next.status = 'ACTIVE';
        next.syncState = next.marketType === 'BINANCE_USDM_PERP' ? 'MONITORING' : 'SYNCED';
        next.lastError = undefined;
      }
    }

    this.state.alerts[idx] = next;
    this.persist();
    return { ...next };
  }

  public deleteAlert(userId: string, alertId: string): boolean {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    const before = this.state.alerts.length;
    this.state.alerts = this.state.alerts.filter(
      (a) => !(a.id === alertId && (a.userId ?? DEFAULT_LOCAL_USER_ID) === uid)
    );
    if (this.state.alerts.length === before) return false;
    this.persist();
    return true;
  }

  /**
   * Idempotently migrates legacy browser localStorage alerts to the server for `userId`.
   * CRITICAL INVARIANT: Already TRIGGERED, DISABLED, or EXPIRED alerts preserve their exact
   * state and are NEVER reactivated!
   */
  public migrateLocalAlerts(
    userId: string,
    localAlerts: ChartPriceAlert[],
    nowSec = Math.floor(Date.now() / 1000)
  ): {
    migratedCount: number;
    skippedDuplicates: number;
    alerts: ChartPriceAlert[];
  } {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();

    const userExisting = this.state.alerts.filter(
      (a) => (a.userId ?? DEFAULT_LOCAL_USER_ID) === uid
    );
    const existingIds = new Set<string>();
    const existingSemantic = new Set<string>();
    for (const a of userExisting) {
      existingIds.add(a.id);
      if (a.migratedFromLocalId) existingIds.add(a.migratedFromLocalId);
      existingSemantic.add(buildSemanticKey(a));
    }

    let migratedCount = 0;
    let skippedDuplicates = 0;
    const newlyAdded: ChartPriceAlert[] = [];

    for (const raw of localAlerts) {
      if (
        !raw ||
        typeof raw.id !== 'string' ||
        typeof raw.symbol !== 'string' ||
        !Number.isFinite(raw.targetPrice) ||
        raw.targetPrice <= 0 ||
        (raw.condition !== 'ABOVE' && raw.condition !== 'BELOW')
      ) {
        continue;
      }

      const resolved = resolveBinanceUsdmContract(raw.symbol, raw.marketType, raw.contractSymbol);
      const semantic = buildSemanticKey({
        symbol: resolved.valid ? resolved.canonicalSymbol : raw.symbol,
        contractSymbol: resolved.valid ? resolved.contractSymbol : undefined,
        condition: raw.condition,
        targetPrice: raw.targetPrice,
        note: raw.note,
        label: raw.label,
      });

      if (existingIds.has(raw.id) || existingSemantic.has(semantic)) {
        skippedDuplicates += 1;
        continue;
      }

      // Preserve exact legacy status — NEVER reactivate TRIGGERED / DISABLED / EXPIRED alerts!
      const preservedStatus: ChartPriceAlert['status'] =
        raw.status === 'TRIGGERED'
          ? 'TRIGGERED'
          : raw.status === 'DISABLED' || raw.enabled === false
            ? 'DISABLED'
            : raw.status === 'EXPIRED'
              ? 'EXPIRED'
              : raw.status === 'ERROR'
                ? 'ERROR'
                : 'ACTIVE';
      const isEnabled =
        preservedStatus === 'ACTIVE' && raw.enabled !== false;
      const confirmMode: PriceAlertConfirmMode =
        raw.confirmMode ?? (raw.requireReversalConfirm ? 'CLOSE_5M_CONFIRM' : 'TOUCH_ONLY');
      const syncState: ChartPriceAlert['syncState'] =
        preservedStatus === 'TRIGGERED'
          ? 'TRIGGERED'
          : preservedStatus === 'EXPIRED'
            ? 'EXPIRED'
            : preservedStatus === 'ERROR'
              ? 'ERROR'
              : resolved.valid && isEnabled
                ? 'MONITORING'
                : 'SYNCED';

      const migrated: ChartPriceAlert = {
        ...raw,
        id: raw.id,
        userId: uid,
        migratedFromLocalId: raw.id,
        symbol: resolved.valid ? resolved.canonicalSymbol : raw.symbol.trim().toUpperCase(),
        contractSymbol: resolved.valid ? resolved.contractSymbol : undefined,
        marketType: resolved.valid ? 'BINANCE_USDM_PERP' : resolved.marketType,
        priceType: raw.priceType ?? 'LAST_PRICE',
        status: preservedStatus,
        enabled: isEnabled,
        syncState,
        confirmMode,
        requireReversalConfirm: confirmMode === 'CLOSE_5M_CONFIRM',
        expiresAt: raw.expiresAt ?? null,
        sessionFilter: raw.sessionFilter ?? 'ALL_24X7',
        oneShot: raw.oneShot !== false,
        cooldownSec: raw.cooldownSec ?? 0,
        rearmCount: raw.rearmCount ?? 0,
        initialCrossedState: raw.initialCrossedState ?? 'NOT_CROSSED',
        updatedAt: nowSec,
      };

      newlyAdded.push(migrated);
      existingIds.add(raw.id);
      existingSemantic.add(semantic);
      migratedCount += 1;
    }

    if (newlyAdded.length > 0) {
      const otherAlerts = this.state.alerts.filter(
        (a) => (a.userId ?? DEFAULT_LOCAL_USER_ID) !== uid
      );
      this.state.alerts = [...newlyAdded, ...userExisting]
        .slice(0, MAX_ALERTS_PER_USER)
        .concat(otherAlerts);
      this.persist();
    }

    return {
      migratedCount,
      skippedDuplicates,
      alerts: this.listAlerts(uid),
    };
  }

  /**
   * Updates non-trigger worker state on an alert (EXPIRED, initial crossed marker, armed waiting 5m close, or error).
   */
  public applyWorkerStateUpdate(
    alertId: string,
    updater: (alert: ChartPriceAlert) => ChartPriceAlert
  ): ChartPriceAlert | null {
    this.reloadFromDisk();
    const idx = this.state.alerts.findIndex((a) => a.id === alertId);
    if (idx === -1) return null;
    const updated = updater({ ...this.state.alerts[idx] });
    this.state.alerts[idx] = updated;
    this.persist();
    return { ...updated };
  }

  /**
   * Atomically transitions an alert on trigger, deduplicating across repeated ticks and multi-replica
   * workers via `dedupeKey`, and creates the durable `AlertTriggerEvent` + `NotificationOutboxItem`s.
   */
  public recordTriggerAtomically(params: {
    alertId: string;
    dedupeKey: string;
    prevPrice: number;
    triggerPrice: number;
    latestPrice: number;
    exchangeEventTimeMs: number;
    detectedAtMs: number;
    source: 'BINANCE_USDM_WS' | 'BINANCE_USDM_REST_BACKFILL' | 'MANUAL_TEST';
    triggerOrigin: AlertTriggerOrigin;
    dataQuality: AlertDataQuality;
    reclaimed: boolean | null;
    confirmReason?: string;
    appBaseUrl?: string;
  }): {
    deduplicated: boolean;
    event: AlertTriggerEvent | null;
    outboxItems: NotificationOutboxItem[];
  } {
    this.reloadFromDisk();

    if (this.state.seenDedupeKeys[params.dedupeKey]) {
      return { deduplicated: true, event: null, outboxItems: [] };
    }

    const idx = this.state.alerts.findIndex((a) => a.id === params.alertId);
    if (idx === -1) {
      return { deduplicated: true, event: null, outboxItems: [] };
    }

    const alert = this.state.alerts[idx];
    // For one-shot alerts, if already TRIGGERED by another worker replica, abort cleanly!
    if (alert.oneShot !== false && alert.status === 'TRIGGERED') {
      return { deduplicated: true, event: null, outboxItems: [] };
    }

    const uid = sanitizeUserId(alert.userId);
    const resolved = resolveBinanceUsdmContract(
      alert.symbol,
      alert.marketType,
      alert.contractSymbol
    );
    const contractSymbol = resolved.contractSymbol || alert.contractSymbol || alert.symbol;
    const confirmMode: PriceAlertConfirmMode =
      alert.confirmMode ?? (alert.requireReversalConfirm ? 'CLOSE_5M_CONFIRM' : 'TOUCH_ONLY');
    const eventId = `evt_${params.exchangeEventTimeMs.toString(36)}_${crypto
      .createHash('sha256')
      .update(params.dedupeKey)
      .digest('hex')
      .slice(0, 10)}`;
    const baseUrl = (params.appBaseUrl || process.env.APP_URL || 'http://localhost:3000').replace(
      /\/+$/,
      ''
    );
    const detailUrl = `${baseUrl}/#terminal?symbol=${encodeURIComponent(
      alert.symbol
    )}&eventId=${encodeURIComponent(eventId)}`;
    const latencyMs = Math.max(0, params.detectedAtMs - params.exchangeEventTimeMs);

    const structuredPayload = buildAlertAutomationPayload({
      eventId,
      symbol: alert.symbol,
      contractSymbol,
      priceType: alert.priceType ?? 'LAST_PRICE',
      source: params.source,
      direction: alert.condition,
      threshold: alert.targetPrice,
      triggerPrice: params.triggerPrice,
      latestPrice: params.latestPrice,
      exchangeEventTimeMs: params.exchangeEventTimeMs,
      triggerOrigin: params.triggerOrigin,
      dataQuality: params.dataQuality,
      confirmMode,
      reclaimed: params.reclaimed,
      detailUrl,
      label: alert.label,
      note: alert.note,
    });

    const event: AlertTriggerEvent = {
      eventId,
      dedupeKey: params.dedupeKey,
      userId: uid,
      alertId: alert.id,
      symbol: alert.symbol,
      contractSymbol,
      market: 'BINANCE_USDM_PERP',
      priceType: alert.priceType ?? 'LAST_PRICE',
      source: params.source,
      direction: alert.condition,
      threshold: alert.targetPrice,
      prevPrice: params.prevPrice,
      triggerPrice: params.triggerPrice,
      latestPrice: params.latestPrice,
      exchangeEventTimeMs: params.exchangeEventTimeMs,
      detectedAtMs: params.detectedAtMs,
      latencyMs,
      utcTime: formatUtcTime(params.exchangeEventTimeMs),
      beijingTime: formatBeijingTime(params.exchangeEventTimeMs),
      usEasternTime: formatUsEasternTime(params.exchangeEventTimeMs),
      triggerOrigin: params.triggerOrigin,
      dataQuality: params.dataQuality,
      confirmMode,
      reclaimed: params.reclaimed,
      label: alert.label,
      note: alert.note,
      detailUrl,
      structuredPayload,
    };

    const eventSec = Math.floor(params.exchangeEventTimeMs / 1000);
    const updatedAlert: ChartPriceAlert = {
      ...alert,
      status: alert.oneShot !== false ? 'TRIGGERED' : 'ACTIVE',
      syncState: alert.oneShot !== false ? 'TRIGGERED' : 'MONITORING',
      triggeredAt: eventSec,
      triggeredPrice: params.triggerPrice,
      lastObservedPrice: params.latestPrice,
      lastObservedEventTimeMs: params.exchangeEventTimeMs,
      confirmReason: params.confirmReason ?? alert.confirmReason,
      armedAt: undefined,
      armedPrice: undefined,
      updatedAt: Math.floor(params.detectedAtMs / 1000),
    };

    this.state.alerts[idx] = updatedAlert;
    this.state.seenDedupeKeys[params.dedupeKey] = params.detectedAtMs;

    const userEvents = this.state.events.filter((e) => e.userId === uid);
    const otherEvents = this.state.events.filter((e) => e.userId !== uid);
    this.state.events = [event, ...userEvents].slice(0, MAX_EVENTS_PER_USER).concat(otherEvents);

    // Enqueue durable outbox items for this user's channels
    const outboxItems = this.enqueueOutboxItemsForEventInternal(uid, event, params.detectedAtMs);

    this.persist();
    return {
      deduplicated: false,
      event,
      outboxItems,
    };
  }

  /**
   * Appends a standalone synthetic test event + outbox items (used only by explicit user "Test Push").
   */
  public recordManualTestEvent(
    userId: string,
    event: AlertTriggerEvent,
    nowMs = Date.now()
  ): NotificationOutboxItem[] {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    const userEvents = this.state.events.filter((e) => e.userId === uid);
    const otherEvents = this.state.events.filter((e) => e.userId !== uid);
    this.state.events = [event, ...userEvents].slice(0, MAX_EVENTS_PER_USER).concat(otherEvents);
    const items = this.enqueueOutboxItemsForEventInternal(uid, event, nowMs);
    this.persist();
    return items;
  }

  private enqueueOutboxItemsForEventInternal(
    uid: string,
    event: AlertTriggerEvent,
    nowMs: number
  ): NotificationOutboxItem[] {
    const cfg = this.state.channelConfigs[uid] ?? {
      userId: uid,
      inAppEnabled: true,
      slackEnabled: true,
      slackChannelLabel: '#openquant-alerts',
      emailEnabled: false,
      updatedAtMs: nowMs,
    };
    const bodyText = formatAlertNotificationText(event);
    const subject = event.structuredPayload.headline;
    const channels: NotificationChannelType[] = [];
    if (cfg.inAppEnabled) channels.push('IN_APP');
    if (cfg.slackEnabled) channels.push('SLACK');
    if (cfg.emailEnabled) channels.push('EMAIL');

    const created: NotificationOutboxItem[] = [];
    for (const channel of channels) {
      const outboxId = `obx_${event.eventId}_${channel}`;
      if (this.state.outbox.some((o) => o.outboxId === outboxId)) {
        continue;
      }
      const item: NotificationOutboxItem = {
        outboxId,
        eventId: event.eventId,
        userId: uid,
        channel,
        status: channel === 'IN_APP' ? 'SENT' : 'PENDING',
        attempts: channel === 'IN_APP' ? 1 : 0,
        maxAttempts: channel === 'IN_APP' ? 1 : 3,
        nextRetryAtMs: channel === 'IN_APP' ? null : nowMs,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        sentAtMs: channel === 'IN_APP' ? nowMs : undefined,
        subject,
        bodyText,
        structuredPayload: event.structuredPayload,
      };
      created.push(item);
    }

    if (created.length > 0) {
      this.state.outbox = [...created, ...this.state.outbox].slice(0, MAX_OUTBOX_ITEMS);
    }
    return created;
  }

  /**
   * Attaches async technical analysis to an already-persisted trigger event without blocking initial delivery.
   */
  public attachEventAnalysis(
    eventId: string,
    analysis: AlertAsyncTechnicalAnalysis
  ): AlertTriggerEvent | null {
    this.reloadFromDisk();
    const idx = this.state.events.findIndex((e) => e.eventId === eventId);
    if (idx === -1) return null;
    const existing = this.state.events[idx];
    const updatedPayload = buildAlertAutomationPayload({
      eventId: existing.eventId,
      symbol: existing.symbol,
      contractSymbol: existing.contractSymbol,
      priceType: existing.priceType,
      source: existing.source,
      direction: existing.direction,
      threshold: existing.threshold,
      triggerPrice: existing.triggerPrice,
      latestPrice: existing.latestPrice,
      exchangeEventTimeMs: existing.exchangeEventTimeMs,
      triggerOrigin: existing.triggerOrigin,
      dataQuality: existing.dataQuality,
      confirmMode: existing.confirmMode,
      reclaimed: existing.reclaimed,
      detailUrl: existing.detailUrl,
      label: existing.label,
      note: existing.note,
      analysis,
    });
    const updated: AlertTriggerEvent = {
      ...existing,
      analysis,
      structuredPayload: updatedPayload,
    };
    this.state.events[idx] = updated;
    this.persist();
    return updated;
  }

  public listEvents(userId: string, limit = 50): AlertTriggerEvent[] {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    return this.state.events.filter((e) => e.userId === uid).slice(0, limit);
  }

  public listOutbox(userId: string, limit = 50): NotificationOutboxItem[] {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    return this.state.outbox.filter((o) => o.userId === uid).slice(0, limit);
  }

  public listDueOutboxItems(nowMs = Date.now()): NotificationOutboxItem[] {
    this.reloadFromDisk();
    return this.state.outbox.filter(
      (o) =>
        (o.status === 'PENDING' || o.status === 'RETRYING') &&
        (o.nextRetryAtMs === null || o.nextRetryAtMs <= nowMs)
    );
  }

  public updateOutboxItem(
    outboxId: string,
    updater: (item: NotificationOutboxItem) => NotificationOutboxItem
  ): NotificationOutboxItem | null {
    this.reloadFromDisk();
    const idx = this.state.outbox.findIndex((o) => o.outboxId === outboxId);
    if (idx === -1) return null;
    const updated = updater({ ...this.state.outbox[idx] });
    this.state.outbox[idx] = updated;
    this.persist();
    return { ...updated };
  }

  public resetOutboxItemForManualRetry(
    userId: string,
    outboxId: string,
    nowMs = Date.now()
  ): NotificationOutboxItem | null {
    const uid = sanitizeUserId(userId);
    this.reloadFromDisk();
    const idx = this.state.outbox.findIndex(
      (o) => o.outboxId === outboxId && o.userId === uid
    );
    if (idx === -1) return null;
    const current = this.state.outbox[idx];
    const updated: NotificationOutboxItem = {
      ...current,
      status: 'PENDING',
      nextRetryAtMs: nowMs,
      maxAttempts: Math.max(current.maxAttempts, current.attempts + 1),
      updatedAtMs: nowMs,
    };
    this.state.outbox[idx] = updated;
    this.persist();
    return { ...updated };
  }

  public getOutboxSummary(): {
    pending: number;
    retrying: number;
    sent: number;
    failed: number;
    skippedUnconfigured: number;
  } {
    this.reloadFromDisk();
    const summary = {
      pending: 0,
      retrying: 0,
      sent: 0,
      failed: 0,
      skippedUnconfigured: 0,
    };
    for (const o of this.state.outbox) {
      if (o.status === 'PENDING') summary.pending += 1;
      else if (o.status === 'RETRYING') summary.retrying += 1;
      else if (o.status === 'SENT') summary.sent += 1;
      else if (o.status === 'FAILED') summary.failed += 1;
      else if (o.status === 'SKIPPED_UNCONFIGURED') summary.skippedUnconfigured += 1;
    }
    return summary;
  }
}

export const globalServerPriceAlertStore = new ServerPriceAlertStore();
