import type {
  AlertAutomationPayload,
  AlertTriggerEvent,
  AlertWorkerHealthSnapshot,
  ChartPriceAlert,
  NotificationChannelRuntimeStatus,
  NotificationOutboxItem,
  PriceAlertConfirmMode,
  PriceAlertMarketScope,
  PriceAlertSessionFilter,
  SymbolId,
  UserNotificationChannelConfig,
} from '../quant/types';

export interface ServerAlertsFetchResponse {
  ok: boolean;
  userId: string;
  alerts: ChartPriceAlert[];
  workerHealth: AlertWorkerHealthSnapshot;
}

export interface CreateServerAlertPayload {
  symbol: SymbolId;
  targetPrice: number;
  condition: 'ABOVE' | 'BELOW';
  currentPrice?: number;
  label?: string;
  note?: string;
  source?: 'MANUAL' | 'CHART_CTX' | 'RADAR_PLAN';
  marketType?: PriceAlertMarketScope;
  contractSymbol?: string;
  confirmMode?: PriceAlertConfirmMode;
  requireReversalConfirm?: boolean;
  expiresAt?: number | null;
  sessionFilter?: PriceAlertSessionFilter;
  oneShot?: boolean;
  cooldownSec?: number;
}

export interface WorkerHealthResponse {
  ok: boolean;
  worker: AlertWorkerHealthSnapshot;
  heartbeatAgeMs: number;
  runtimeStatus: NotificationChannelRuntimeStatus;
  exampleAutomationPayload: AlertAutomationPayload;
}

const DEFAULT_HEADERS = {
  'Content-Type': 'application/json',
};

export async function fetchServerPriceAlerts(): Promise<ServerAlertsFetchResponse | null> {
  try {
    const res = await fetch('/api/price-alerts');
    if (!res.ok) return null;
    return (await res.json()) as ServerAlertsFetchResponse;
  } catch {
    return null;
  }
}

export async function migrateLocalPriceAlertsToServer(
  alerts: ChartPriceAlert[]
): Promise<{ ok: boolean; migratedCount: number; skippedDuplicates: number; alerts: ChartPriceAlert[] } | null> {
  try {
    const res = await fetch('/api/price-alerts/migrate', {
      method: 'POST',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify({ alerts }),
    });
    if (!res.ok) return null;
    return (await res.json()) as {
      ok: boolean;
      migratedCount: number;
      skippedDuplicates: number;
      alerts: ChartPriceAlert[];
    };
  } catch {
    return null;
  }
}

export async function createServerPriceAlert(
  payload: CreateServerAlertPayload
): Promise<{ ok: boolean; alert?: ChartPriceAlert; error?: string }> {
  try {
    const res = await fetch('/api/price-alerts', {
      method: 'POST',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify(payload),
    });
    return (await res.json()) as { ok: boolean; alert?: ChartPriceAlert; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '网络请求失败' };
  }
}

export async function patchServerPriceAlert(
  alertId: string,
  patch: {
    enabled?: boolean;
    rearm?: boolean;
    currentPrice?: number;
    expiresAt?: number | null;
    sessionFilter?: PriceAlertSessionFilter;
    confirmMode?: PriceAlertConfirmMode;
    label?: string;
    note?: string;
  }
): Promise<{ ok: boolean; alert?: ChartPriceAlert; error?: string }> {
  try {
    const res = await fetch(`/api/price-alerts/${encodeURIComponent(alertId)}`, {
      method: 'PATCH',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify(patch),
    });
    return (await res.json()) as { ok: boolean; alert?: ChartPriceAlert; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '网络请求失败' };
  }
}

export async function deleteServerPriceAlert(alertId: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/price-alerts/${encodeURIComponent(alertId)}`, {
      method: 'DELETE',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchServerAlertEvents(limit = 40): Promise<AlertTriggerEvent[]> {
  try {
    const res = await fetch(`/api/alert-events?limit=${limit}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { ok: boolean; events?: AlertTriggerEvent[] };
    return Array.isArray(data.events) ? data.events : [];
  } catch {
    return [];
  }
}

export async function fetchNotificationSettings(): Promise<{
  config: UserNotificationChannelConfig;
  runtimeStatus: NotificationChannelRuntimeStatus;
} | null> {
  try {
    const res = await fetch('/api/notifications/config');
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok: boolean;
      config: UserNotificationChannelConfig;
      runtimeStatus: NotificationChannelRuntimeStatus;
    };
    return data.ok ? { config: data.config, runtimeStatus: data.runtimeStatus } : null;
  } catch {
    return null;
  }
}

export async function updateNotificationSettings(
  patch: Partial<
    Pick<
      UserNotificationChannelConfig,
      'inAppEnabled' | 'slackEnabled' | 'slackChannelLabel' | 'emailEnabled' | 'emailTo'
    >
  >
): Promise<{
  ok: boolean;
  config?: UserNotificationChannelConfig;
  runtimeStatus?: NotificationChannelRuntimeStatus;
  error?: string;
}> {
  try {
    const res = await fetch('/api/notifications/config', {
      method: 'POST',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify(patch),
    });
    return (await res.json()) as {
      ok: boolean;
      config?: UserNotificationChannelConfig;
      runtimeStatus?: NotificationChannelRuntimeStatus;
      error?: string;
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '保存配置失败' };
  }
}

export async function fetchNotificationOutbox(limit = 40): Promise<{
  outbox: NotificationOutboxItem[];
  summary: {
    pending: number;
    retrying: number;
    sent: number;
    failed: number;
    skippedUnconfigured: number;
  };
} | null> {
  try {
    const res = await fetch(`/api/notifications/outbox?limit=${limit}`);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok: boolean;
      outbox: NotificationOutboxItem[];
      summary: {
        pending: number;
        retrying: number;
        sent: number;
        failed: number;
        skippedUnconfigured: number;
      };
    };
    return data.ok ? { outbox: data.outbox, summary: data.summary } : null;
  } catch {
    return null;
  }
}

export async function retryNotificationOutboxItem(
  outboxId: string
): Promise<{ ok: boolean; item?: NotificationOutboxItem; error?: string }> {
  try {
    const res = await fetch(`/api/notifications/outbox/${encodeURIComponent(outboxId)}/retry`, {
      method: 'POST',
    });
    return (await res.json()) as { ok: boolean; item?: NotificationOutboxItem; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '重试失败' };
  }
}

export async function triggerTestNotification(): Promise<{
  ok: boolean;
  event?: AlertTriggerEvent;
  deliveries?: NotificationOutboxItem[];
  runtimeStatus?: NotificationChannelRuntimeStatus;
  error?: string;
}> {
  try {
    const res = await fetch('/api/notifications/test', {
      method: 'POST',
    });
    return (await res.json()) as {
      ok: boolean;
      event?: AlertTriggerEvent;
      deliveries?: NotificationOutboxItem[];
      runtimeStatus?: NotificationChannelRuntimeStatus;
      error?: string;
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '测试发送失败' };
  }
}

export async function fetchWorkerHealth(): Promise<WorkerHealthResponse | null> {
  try {
    const res = await fetch('/api/worker/health');
    if (!res.ok) return null;
    return (await res.json()) as WorkerHealthResponse;
  } catch {
    return null;
  }
}
