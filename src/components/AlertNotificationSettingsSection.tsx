import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Copy,
  Mail,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import {
  fetchNotificationOutbox,
  fetchNotificationSettings,
  fetchServerAlertEvents,
  fetchWorkerHealth,
  retryNotificationOutboxItem,
  triggerTestNotification,
  updateNotificationSettings,
  type WorkerHealthResponse,
} from '../lib/priceAlertClient';
import type {
  AlertTriggerEvent,
  NotificationChannelRuntimeStatus,
  NotificationOutboxItem,
  UserNotificationChannelConfig,
} from '../quant/types';

export function AlertNotificationSettingsSection() {
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<UserNotificationChannelConfig | null>(null);
  const [runtimeStatus, setRuntimeStatus] =
    useState<NotificationChannelRuntimeStatus | null>(null);
  const [workerHealth, setWorkerHealth] = useState<WorkerHealthResponse | null>(null);
  const [outbox, setOutbox] = useState<NotificationOutboxItem[]>([]);
  const [events, setEvents] = useState<AlertTriggerEvent[]>([]);

  const [slackLabelInput, setSlackLabelInput] = useState('#openquant-alerts');
  const [emailToInput, setEmailToInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedPayload, setCopiedPayload] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    const [settingsRes, outboxRes, healthRes, eventsRes] = await Promise.all([
      fetchNotificationSettings(),
      fetchNotificationOutbox(30),
      fetchWorkerHealth(),
      fetchServerAlertEvents(20),
    ]);
    if (settingsRes) {
      setConfig(settingsRes.config);
      setRuntimeStatus(settingsRes.runtimeStatus);
      setSlackLabelInput(settingsRes.config.slackChannelLabel || '#openquant-alerts');
      setEmailToInput(settingsRes.config.emailTo || '');
    }
    if (outboxRes) {
      setOutbox(outboxRes.outbox);
    }
    if (healthRes) {
      setWorkerHealth(healthRes);
    }
    setEvents(eventsRes);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveConfig = async (
    patch: Partial<
      Pick<
        UserNotificationChannelConfig,
        'inAppEnabled' | 'slackEnabled' | 'slackChannelLabel' | 'emailEnabled' | 'emailTo'
      >
    >
  ) => {
    setSaving(true);
    setNotice(null);
    const res = await updateNotificationSettings(patch);
    if (res.ok && res.config && res.runtimeStatus) {
      setConfig(res.config);
      setRuntimeStatus(res.runtimeStatus);
      setNotice('已保存推送通道偏好（密钥仅由服务端环境变量保管）');
    } else {
      setNotice(res.error || '保存失败');
    }
    setSaving(false);
  };

  const handleTestPush = async () => {
    setTesting(true);
    setNotice(null);
    const res = await triggerTestNotification();
    if (res.ok) {
      if (res.runtimeStatus) setRuntimeStatus(res.runtimeStatus);
      const extConfigured = res.runtimeStatus?.externalPushConfigured;
      setNotice(
        extConfigured
          ? '已发送测试推送事件，请检查手机通知与下方投递回执。'
          : '已生成站内测试事件；当前未接通外部推送（请在服务端配置 Slack Webhook 或邮件密钥）。'
      );
      await loadAll();
    } else {
      setNotice(res.error || '测试发送失败');
    }
    setTesting(false);
  };

  const handleRetryOutbox = async (outboxId: string) => {
    setRetryingId(outboxId);
    const res = await retryNotificationOutboxItem(outboxId);
    if (res.ok) {
      setNotice('已重新投递该条通知。');
      await loadAll();
    } else {
      setNotice(res.error || '重试失败');
    }
    setRetryingId(null);
  };

  const handleCopyPayload = () => {
    if (!workerHealth?.exampleAutomationPayload) return;
    void navigator.clipboard?.writeText(
      JSON.stringify(workerHealth.exampleAutomationPayload, null, 2)
    );
    setCopiedPayload(true);
    setTimeout(() => setCopiedPayload(false), 1800);
  };

  const worker = workerHealth?.worker;

  return (
    <div data-testid="alert-notification-settings" className="space-y-5">
      {/* 1. Independent USD-M Worker Health & Read-Only Safety Invariant */}
      <section className="border border-[#20242E] rounded-md bg-[#0F1117] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Activity
              className={`h-4 w-4 ${worker?.running ? 'text-[#0ECB81]' : 'text-amber-400'}`}
            />
            <div>
              <h2 className="text-sm font-semibold text-white">
                服务端币安 U 本位永续监听 Worker 与实时心跳
              </h2>
              <p className="text-xs text-neutral-400 mt-0.5">
                独立于网页运行：关闭浏览器后仍按精确合约（aggTrade 最新成交价 + 5m 收盘 K 线）持续监听与断流补查。
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/10 border border-emerald-500/30 text-[11px] font-medium text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              严格只读 · 禁止自动下单/改仓
            </span>
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#272C3A] text-xs text-neutral-300 hover:text-white cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新心跳
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono">
          <div className="p-3 rounded bg-[#090A0D] border border-[#1D2029]">
            <div className="text-[11px] font-sans text-neutral-500">Worker 状态 / 模式</div>
            <div className="mt-1 text-white font-semibold">
              {worker?.running ? '运行中' : '未启动'} · {worker?.mode ?? 'EMBEDDED'} (PID{' '}
              {worker?.pid ?? '-'})
            </div>
          </div>
          <div className="p-3 rounded bg-[#090A0D] border border-[#1D2029]">
            <div className="text-[11px] font-sans text-neutral-500">最近心跳（北京时间）</div>
            <div className="mt-1 text-emerald-400 font-semibold truncate">
              {worker?.lastHeartbeatBeijing ?? '-'}
            </div>
          </div>
          <div className="p-3 rounded bg-[#090A0D] border border-[#1D2029]">
            <div className="text-[11px] font-sans text-neutral-500">监听合约 / 活跃提醒</div>
            <div className="mt-1 text-sky-300 font-semibold">
              {worker?.watchedContracts.length ?? 0} 个合约 · {worker?.activeAlertCount ?? 0} 条活跃
            </div>
          </div>
          <div className="p-3 rounded bg-[#090A0D] border border-[#1D2029]">
            <div className="text-[11px] font-sans text-neutral-500">数据质量 / 重连次数</div>
            <div
              className={`mt-1 font-semibold ${
                worker?.overallDataQuality === 'LIVE' ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {worker?.overallDataQuality ?? 'LIVE'} · 重连 {worker?.wsReconnectCount ?? 0} 次
            </div>
          </div>
        </div>

        {worker && worker.watchedContracts.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {worker.watchedContracts.map((c) => {
              const tel = worker.contracts[c];
              return (
                <span
                  key={c}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#141720] border border-[#242938] text-[11px] font-mono text-neutral-200"
                >
                  <span className="font-semibold text-white">{c}</span>
                  <span className="text-neutral-400">
                    {tel?.lastPrice !== null && tel?.lastPrice !== undefined
                      ? tel.lastPrice
                      : '等待流'}
                  </span>
                  <span
                    className={
                      tel?.dataQuality === 'LIVE' ? 'text-emerald-400' : 'text-amber-400'
                    }
                  >
                    {tel?.dataQuality ?? 'LIVE'}
                    {tel?.latencyMs !== null && tel?.latencyMs !== undefined
                      ? ` ${tel.latencyMs}ms`
                      : ''}
                  </span>
                </span>
              );
            })}
          </div>
        )}
      </section>

      {/* 2. External Push Channels Status, User Config & Test Button */}
      <section className="border border-[#20242E] rounded-md bg-[#0F1117] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Bell className="h-4 w-4 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">手机主动推送与外部通知渠道</h2>
              <p className="text-xs text-neutral-400 mt-0.5">
                所有 Webhook URL 与邮件 API 密钥仅由服务端环境变量读取，前端不采集、不存储、不打印密钥。
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="notification-test-btn"
            disabled={testing}
            onClick={() => void handleTestPush()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{testing ? '发送测试中...' : '发送测试推送'}</span>
          </button>
        </div>

        {/* Explicit honest status banner */}
        {runtimeStatus && (
          <div
            data-testid="external-push-status-banner"
            className={`px-3.5 py-2.5 rounded border text-xs flex items-center gap-2 ${
              runtimeStatus.externalPushConfigured
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
            }`}
          >
            {runtimeStatus.externalPushConfigured ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span>{runtimeStatus.statusBanner}</span>
          </div>
        )}

        {notice && (
          <div className="px-3 py-2 rounded bg-[#161B26] border border-[#273147] text-xs text-sky-300">
            {notice}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Slack Incoming Webhook */}
          <div className="p-4 rounded bg-[#090A0D] border border-[#1D2029] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-purple-400" />
                <span className="text-xs font-semibold text-white">Slack Incoming Webhook</span>
              </div>
              <span
                className={`text-[11px] font-mono px-2 py-0.5 rounded whitespace-nowrap shrink-0 ${
                  runtimeStatus?.slack.secretConfigured
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                {runtimeStatus?.slack.secretConfigured ? '密钥已配置' : '未配置环境变量'}
              </span>
            </div>
            <p className="text-[11px] text-neutral-400 leading-relaxed">
              服务端环境变量：<code className="text-neutral-200">ALERT_SLACK_WEBHOOK_URL</code>（仅允许{' '}
              <code>https://hooks.slack.com/services/...</code> 受信目标）。
            </p>
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(config?.slackEnabled)}
                  onChange={(e) => void handleSaveConfig({ slackEnabled: e.target.checked })}
                  className="accent-sky-500"
                />
                启用 Slack 推送
              </label>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={slackLabelInput}
                onChange={(e) => setSlackLabelInput(e.target.value)}
                placeholder="#openquant-alerts"
                aria-label="Slack 频道备注"
                className="flex-1 h-8 px-2.5 rounded bg-[#12151E] border border-[#272C3A] text-xs text-white"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveConfig({ slackChannelLabel: slackLabelInput })}
                className="h-8 px-3 rounded bg-[#1C2230] hover:bg-[#252D3F] text-xs text-neutral-200 cursor-pointer"
              >
                保存
              </button>
            </div>
          </div>

          {/* Email Delivery (Resend / Gmail automation) */}
          <div className="p-4 rounded bg-[#090A0D] border border-[#1D2029] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-sky-400" />
                <span className="text-xs font-semibold text-white">邮件投递（适配 Gmail 手机通知）</span>
              </div>
              <span
                className={`text-[11px] font-mono px-2 py-0.5 rounded whitespace-nowrap shrink-0 ${
                  runtimeStatus?.email.secretConfigured && runtimeStatus?.email.fromConfigured
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                {runtimeStatus?.email.secretConfigured ? 'API 已配置' : '未配置环境变量'}
              </span>
            </div>
            <p className="text-[11px] text-neutral-400 leading-relaxed">
              服务端环境变量：<code className="text-neutral-200">ALERT_EMAIL_API_KEY</code>、
              <code className="text-neutral-200">ALERT_EMAIL_FROM</code>。收件邮箱由下方配置（默认读取{' '}
              <code>ALERT_EMAIL_TO</code>）。
            </p>
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(config?.emailEnabled)}
                  onChange={(e) => void handleSaveConfig({ emailEnabled: e.target.checked })}
                  className="accent-sky-500"
                />
                启用邮件推送
              </label>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="email"
                value={emailToInput}
                onChange={(e) => setEmailToInput(e.target.value)}
                placeholder="your-email@gmail.com"
                aria-label="告警收件邮箱"
                className="flex-1 h-8 px-2.5 rounded bg-[#12151E] border border-[#272C3A] text-xs text-white"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveConfig({ emailTo: emailToInput })}
                className="h-8 px-3 rounded bg-[#1C2230] hover:bg-[#252D3F] text-xs text-neutral-200 cursor-pointer"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Persistent Outbox Delivery Ledger & Manual Retry */}
      <section className="border border-[#20242E] rounded-md bg-[#0F1117] p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-white">
            最近推送投递记录（持久化 Outbox · 幂等事件 ID · 有限重试）
          </h3>
          <span className="text-[11px] text-neutral-400 font-mono">
            共 {outbox.length} 条 · 站内事件 {events.length} 条
          </span>
        </div>

        {outbox.length === 0 ? (
          <div className="py-5 text-center text-xs text-neutral-500">
            暂无投递记录，可点击上方「发送测试推送」验证站内与外部通道。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[11px] text-neutral-400 border-b border-[#1D2029]">
                <tr>
                  <th className="py-2 pr-3">通道</th>
                  <th className="py-2 pr-3">状态</th>
                  <th className="py-2 pr-3">标题 / 事件 ID</th>
                  <th className="py-2 pr-3">尝试 / 错误</th>
                  <th className="py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A1E28]">
                {outbox.slice(0, 15).map((item) => (
                  <tr key={item.outboxId} className="text-neutral-300">
                    <td className="py-2 pr-3 font-mono text-[11px]">{item.channel}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10.5px] font-mono ${
                          item.status === 'SENT'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : item.status === 'SKIPPED_UNCONFIGURED'
                              ? 'bg-amber-500/15 text-amber-300'
                              : item.status === 'FAILED'
                                ? 'bg-rose-500/15 text-rose-300'
                                : 'bg-sky-500/15 text-sky-300'
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="py-2 pr-3 max-w-md">
                      <div className="truncate text-white">{item.subject}</div>
                      <div className="text-[10.5px] font-mono text-neutral-500">
                        {item.eventId} · {item.structuredPayload.beijing_time}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-[11px] text-neutral-400 max-w-xs">
                      <div>
                        {item.attempts}/{item.maxAttempts}
                        {item.httpStatus ? ` (HTTP ${item.httpStatus})` : ''}
                      </div>
                      {item.lastError && (
                        <div className="text-amber-400 truncate" title={item.lastError}>
                          {item.lastError}
                        </div>
                      )}
                    </td>
                    <td className="py-2 text-right">
                      {(item.status === 'FAILED' ||
                        item.status === 'RETRYING' ||
                        item.status === 'SKIPPED_UNCONFIGURED') && (
                        <button
                          type="button"
                          disabled={retryingId === item.outboxId}
                          onClick={() => void handleRetryOutbox(item.outboxId)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1A202E] hover:bg-[#252E42] text-[11px] text-sky-300 cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          重试
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 4. ChatGPT Slack / Gmail Event Automation Payload & Extra Auth Checklist */}
      <section className="border border-[#20242E] rounded-md bg-[#0F1117] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-white">
              ChatGPT Slack / Gmail 事件自动化接入规范（固定前缀 [OpenQuant Alert]）
            </h3>
            <p className="text-[11px] text-neutral-400 mt-0.5">
              本系统不假定 ChatGPT 可直接接收任意 Webhook，也不以调模型 API 替代唤醒现有会话；而是通过稳定主题前缀与结构化 JSON，供你在 ChatGPT 已授权的 Slack / Gmail 自动化中检索与复盘。
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopyPayload}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#272C3A] text-xs text-neutral-300 hover:text-white cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5" />
            {copiedPayload ? '已复制示例' : '复制 JSON 示例'}
          </button>
        </div>

        <div className="p-3 rounded bg-[#141720] border border-[#242938] text-[11px] text-neutral-300 space-y-1">
          <div className="font-semibold text-amber-300">接入 ChatGPT 所需的额外配置与授权清单：</div>
          <div>1. Slack 路径：在 Slack 创建 Incoming Webhook 并将 URL 写入服务端 <code>ALERT_SLACK_WEBHOOK_URL</code>；在 ChatGPT Settings → Connected Apps 授权连接你的 Slack 工作区，再配置按前缀 <code>[OpenQuant Alert]</code> 过滤的自动化/检索规则。</div>
          <div>2. Gmail 路径：在 Resend 验证发件域名并配置 <code>ALERT_EMAIL_API_KEY</code> + <code>ALERT_EMAIL_FROM</code>，在上方填写你的 Gmail 收件地址；在 ChatGPT 授权 Gmail 连接器，并在 Gmail 建立过滤规则 <code>subject:&quot;[OpenQuant Alert]&quot;</code> 标星/推送到手机。</div>
        </div>

        {workerHealth?.exampleAutomationPayload && (
          <pre className="p-3.5 rounded bg-[#090A0D] border border-[#1D2029] font-mono text-[11px] text-sky-300 overflow-x-auto leading-relaxed">
            {JSON.stringify(workerHealth.exampleAutomationPayload, null, 2)}
          </pre>
        )}
      </section>
    </div>
  );
}
