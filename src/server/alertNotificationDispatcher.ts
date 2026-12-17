import {
  buildAlertAutomationPayload,
  formatBeijingTime,
  formatUsEasternTime,
  formatUtcTime,
} from '../quant/alertTimeAndRules.ts';
import type {
  AlertTriggerEvent,
  NotificationChannelRuntimeStatus,
  NotificationOutboxItem,
} from '../quant/types.ts';
import { ServerPriceAlertStore, sanitizeUserId } from './priceAlertStore.ts';

const RETRY_BACKOFF_MS = [5_000, 20_000, 60_000];
const ALLOWED_SLACK_HOSTS = new Set(['hooks.slack.com', 'hooks.slack-gov.com']);
const RESEND_API_URL = 'https://api.resend.com/emails';

export interface NotificationDispatcherOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** Strictly for isolated unit tests using local mock endpoints; NEVER enabled in production routes */
  allowMockEndpointInTest?: boolean;
}

/**
 * Validates that a Slack Incoming Webhook URL points strictly to an official HTTPS Slack host
 * and blocks loopback, private RFC1918, or cloud metadata addresses.
 */
export function validateTrustedSlackWebhookUrl(
  rawUrl: string | undefined,
  allowMockEndpointInTest = false
): { valid: boolean; normalizedUrl?: string; maskedUrl?: string; reason?: string } {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    return { valid: false, reason: '未配置 ALERT_SLACK_WEBHOOK_URL' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Slack Webhook URL 格式无效' };
  }

  if (allowMockEndpointInTest && parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1') {
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      maskedUrl: 'http://127.0.0.1/***(test-mock)',
    };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Slack Webhook 仅允许 HTTPS 协议' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_SLACK_HOSTS.has(host)) {
    return {
      valid: false,
      reason: `拒绝非受信目标主机 (${host})，仅允许 hooks.slack.com / hooks.slack-gov.com`,
    };
  }

  if (!parsed.pathname.startsWith('/services/') || parsed.pathname.length < 18) {
    return { valid: false, reason: 'Slack Webhook 路径必须以 /services/ 开头' };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    maskedUrl: `https://${host}/services/***/***/***`,
  };
}

function maskEmail(email: string | undefined): string | null {
  const trimmed = String(email ?? '').trim();
  if (!trimmed || !trimmed.includes('@')) return null;
  const [local, domain] = trimmed.split('@');
  if (!local || !domain) return null;
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

export class AlertNotificationDispatcher {
  private readonly store: ServerPriceAlertStore;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly allowMockEndpointInTest: boolean;

  constructor(store: ServerPriceAlertStore, options: NotificationDispatcherOptions = {}) {
    this.store = store;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.allowMockEndpointInTest = Boolean(options.allowMockEndpointInTest);
  }

  public getRuntimeStatus(userId: string): NotificationChannelRuntimeStatus {
    const uid = sanitizeUserId(userId);
    const cfg = this.store.getUserChannelConfig(uid);
    const slackValidation = validateTrustedSlackWebhookUrl(
      this.env.ALERT_SLACK_WEBHOOK_URL,
      this.allowMockEndpointInTest
    );
    const emailApiKey = String(this.env.ALERT_EMAIL_API_KEY ?? '').trim();
    const emailFrom = String(this.env.ALERT_EMAIL_FROM ?? '').trim();
    const recipient = (cfg.emailTo || String(this.env.ALERT_EMAIL_TO ?? '').trim()).trim();

    const slackReady = slackValidation.valid && cfg.slackEnabled;
    const emailReady = Boolean(emailApiKey && emailFrom && recipient) && cfg.emailEnabled;
    const externalPushConfigured = slackReady || emailReady;

    const statusBanner = externalPushConfigured
      ? `外部推送已就绪（${[slackReady ? 'Slack' : null, emailReady ? '邮件' : null]
          .filter(Boolean)
          .join(' + ')}）`
      : '未接通外部推送（当前仅记录站内事件，请在服务端环境变量配置 Slack Webhook 或邮件 API 密钥）';

    return {
      externalPushConfigured,
      statusBanner,
      slack: {
        secretConfigured: slackValidation.valid,
        enabled: cfg.slackEnabled,
        maskedTarget: slackValidation.valid ? (slackValidation.maskedUrl ?? null) : null,
        channelLabel: cfg.slackChannelLabel || '#openquant-alerts',
      },
      email: {
        secretConfigured: Boolean(emailApiKey),
        enabled: cfg.emailEnabled,
        fromConfigured: Boolean(emailFrom),
        recipientConfigured: Boolean(recipient),
        recipientMasked: maskEmail(recipient),
      },
      inApp: {
        enabled: cfg.inAppEnabled,
      },
    };
  }

  /**
   * Processes all due PENDING / RETRYING outbox items with bounded retries & explicit failure logging.
   * Never leaks secrets into logs, responses, or outbox records.
   */
  public async processDueOutbox(nowMs = Date.now()): Promise<NotificationOutboxItem[]> {
    const due = this.store.listDueOutboxItems(nowMs);
    const results: NotificationOutboxItem[] = [];
    for (const item of due) {
      const updated = await this.deliverSingleOutboxItem(item, nowMs);
      if (updated) results.push(updated);
    }
    return results;
  }

  public async deliverSingleOutboxItem(
    item: NotificationOutboxItem,
    nowMs = Date.now()
  ): Promise<NotificationOutboxItem | null> {
    if (item.channel === 'IN_APP') {
      return this.store.updateOutboxItem(item.outboxId, (cur) => ({
        ...cur,
        status: 'SENT',
        sentAtMs: cur.sentAtMs ?? nowMs,
        updatedAtMs: nowMs,
      }));
    }

    if (item.channel === 'SLACK') {
      return this.deliverSlack(item, nowMs);
    }

    if (item.channel === 'EMAIL') {
      return this.deliverEmail(item, nowMs);
    }

    return null;
  }

  private async deliverSlack(
    item: NotificationOutboxItem,
    nowMs: number
  ): Promise<NotificationOutboxItem | null> {
    const validation = validateTrustedSlackWebhookUrl(
      this.env.ALERT_SLACK_WEBHOOK_URL,
      this.allowMockEndpointInTest
    );
    if (!validation.valid || !validation.normalizedUrl) {
      return this.store.updateOutboxItem(item.outboxId, (cur) => ({
        ...cur,
        status: 'SKIPPED_UNCONFIGURED',
        nextRetryAtMs: null,
        lastError: `未接通外部推送：${validation.reason ?? '未配置 Slack Webhook'}`,
        updatedAtMs: nowMs,
      }));
    }

    const slackBody = {
      text: item.subject,
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `*${item.subject}*\n\`\`\`\n${item.bodyText}\n\`\`\``,
          },
        },
        {
          type: 'context',
          elements: [
            {
              type: 'mrkdwn',
              text: `ChatGPT/Slack Automation JSON:\n\`\`\`json\n${JSON.stringify(
                item.structuredPayload
              )}\n\`\`\``,
            },
          ],
        },
      ],
    };

    return this.executeHttpDelivery(
      item,
      validation.normalizedUrl,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(slackBody),
      },
      nowMs
    );
  }

  private async deliverEmail(
    item: NotificationOutboxItem,
    nowMs: number
  ): Promise<NotificationOutboxItem | null> {
    const apiKey = String(this.env.ALERT_EMAIL_API_KEY ?? '').trim();
    const fromAddr = String(this.env.ALERT_EMAIL_FROM ?? '').trim();
    const userCfg = this.store.getUserChannelConfig(item.userId);
    const recipient = (userCfg.emailTo || String(this.env.ALERT_EMAIL_TO ?? '').trim()).trim();

    if (!apiKey || !fromAddr || !recipient) {
      const missing: string[] = [];
      if (!apiKey) missing.push('ALERT_EMAIL_API_KEY');
      if (!fromAddr) missing.push('ALERT_EMAIL_FROM');
      if (!recipient) missing.push('收件邮箱(emailTo / ALERT_EMAIL_TO)');
      return this.store.updateOutboxItem(item.outboxId, (cur) => ({
        ...cur,
        status: 'SKIPPED_UNCONFIGURED',
        nextRetryAtMs: null,
        lastError: `未接通外部推送：缺少 ${missing.join('、')}`,
        updatedAtMs: nowMs,
      }));
    }

    const endpoint =
      this.allowMockEndpointInTest && this.env.ALERT_EMAIL_MOCK_URL
        ? this.env.ALERT_EMAIL_MOCK_URL
        : RESEND_API_URL;

    if (!this.allowMockEndpointInTest && endpoint !== RESEND_API_URL) {
      return this.store.updateOutboxItem(item.outboxId, (cur) => ({
        ...cur,
        status: 'FAILED',
        nextRetryAtMs: null,
        lastError: '邮件投递端点非受信地址',
        updatedAtMs: nowMs,
      }));
    }

    const emailPayload = {
      from: fromAddr,
      to: [recipient],
      subject: item.subject,
      text: `${item.bodyText}\n\n--- OpenQuant Structured JSON ---\n${JSON.stringify(
        item.structuredPayload,
        null,
        2
      )}`,
    };

    return this.executeHttpDelivery(
      item,
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(emailPayload),
      },
      nowMs
    );
  }

  private async executeHttpDelivery(
    item: NotificationOutboxItem,
    url: string,
    init: RequestInit,
    nowMs: number
  ): Promise<NotificationOutboxItem | null> {
    const attemptNum = item.attempts + 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);

    try {
      const res = await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });

      if (res.ok) {
        return this.store.updateOutboxItem(item.outboxId, (cur) => ({
          ...cur,
          status: 'SENT',
          attempts: attemptNum,
          httpStatus: res.status,
          nextRetryAtMs: null,
          lastError: undefined,
          sentAtMs: nowMs,
          updatedAtMs: nowMs,
        }));
      }

      const rawErrText = await res.text().catch(() => '');
      const safeErr = `HTTP ${res.status}${rawErrText ? `: ${rawErrText.slice(0, 140)}` : ''}`;
      const canRetry = attemptNum < item.maxAttempts && (res.status >= 500 || res.status === 429);
      const backoff = RETRY_BACKOFF_MS[Math.min(attemptNum - 1, RETRY_BACKOFF_MS.length - 1)];

      return this.store.updateOutboxItem(item.outboxId, (cur) => ({
        ...cur,
        status: canRetry ? 'RETRYING' : 'FAILED',
        attempts: attemptNum,
        httpStatus: res.status,
        nextRetryAtMs: canRetry ? nowMs + backoff : null,
        lastError: safeErr,
        updatedAtMs: nowMs,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : '网络请求失败';
      const canRetry = attemptNum < item.maxAttempts;
      const backoff = RETRY_BACKOFF_MS[Math.min(attemptNum - 1, RETRY_BACKOFF_MS.length - 1)];

      return this.store.updateOutboxItem(item.outboxId, (cur) => ({
        ...cur,
        status: canRetry ? 'RETRYING' : 'FAILED',
        attempts: attemptNum,
        nextRetryAtMs: canRetry ? nowMs + backoff : null,
        lastError: msg.slice(0, 180),
        updatedAtMs: nowMs,
      }));
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Sends a safe, user-triggered test notification event through configured channels.
   * Never exposes secrets, never triggers live orders, and transparently flags unconfigured channels.
   */
  public async sendTestNotification(
    userId: string,
    nowMs = Date.now()
  ): Promise<{
    event: AlertTriggerEvent;
    deliveries: NotificationOutboxItem[];
    runtimeStatus: NotificationChannelRuntimeStatus;
  }> {
    const uid = sanitizeUserId(userId);
    const eventId = `evt_test_${nowMs.toString(36)}`;
    const baseUrl = (this.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
    const detailUrl = `${baseUrl}/#terminal?eventId=${encodeURIComponent(eventId)}`;
    const structuredPayload = buildAlertAutomationPayload({
      eventId,
      symbol: 'BTC/USDT:PERP',
      contractSymbol: 'BTCUSDT',
      priceType: 'LAST_PRICE',
      source: 'MANUAL_TEST',
      direction: 'BELOW',
      threshold: 90000,
      triggerPrice: 89995,
      latestPrice: 89995,
      exchangeEventTimeMs: nowMs,
      triggerOrigin: 'REALTIME',
      dataQuality: 'LIVE',
      confirmMode: 'TOUCH_ONLY',
      reclaimed: false,
      detailUrl,
      note: 'OpenQuant 通道连通性测试（仅测试推送，不含实盘交易权限）',
    });

    const event: AlertTriggerEvent = {
      eventId,
      dedupeKey: `TEST:${uid}:${nowMs}`,
      userId: uid,
      alertId: 'test_channel_probe',
      symbol: 'BTC/USDT:PERP',
      contractSymbol: 'BTCUSDT',
      market: 'BINANCE_USDM_PERP',
      priceType: 'LAST_PRICE',
      source: 'MANUAL_TEST',
      direction: 'BELOW',
      threshold: 90000,
      prevPrice: 90010,
      triggerPrice: 89995,
      latestPrice: 89995,
      exchangeEventTimeMs: nowMs,
      detectedAtMs: nowMs,
      latencyMs: 0,
      utcTime: formatUtcTime(nowMs),
      beijingTime: formatBeijingTime(nowMs),
      usEasternTime: formatUsEasternTime(nowMs),
      triggerOrigin: 'REALTIME',
      dataQuality: 'LIVE',
      confirmMode: 'TOUCH_ONLY',
      reclaimed: false,
      note: 'OpenQuant 通道连通性测试',
      detailUrl,
      structuredPayload,
    };

    const items = this.store.recordManualTestEvent(uid, event, nowMs);
    const deliveries: NotificationOutboxItem[] = [];
    for (const item of items) {
      const delivered = await this.deliverSingleOutboxItem(item, nowMs);
      if (delivered) deliveries.push(delivered);
    }

    return {
      event,
      deliveries,
      runtimeStatus: this.getRuntimeStatus(uid),
    };
  }
}
