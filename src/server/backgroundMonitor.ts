import fs from 'node:fs';
import path from 'node:path';
import type {
  BackgroundMonitorAlertItem,
  BackgroundMonitorPermissions,
  BackgroundMonitorStatus,
  HourlyMarketBriefing,
  PortfolioRiskSnapshot,
  RadarScanResult,
  Timeframe,
} from '../quant/types.ts';

const DEFAULT_STATE_FILE = path.resolve(process.cwd(), '.quantdesk-data', 'monitor-state.json');
const MAX_ALERTS = 120;
const DEFAULT_COOLDOWN_SEC = 300;
const FEED_STALE_ALERT_SEC = 180;

interface PersistedMonitorState {
  version: 1;
  permissions: BackgroundMonitorPermissions;
  startedAt: number;
  lastHeartbeatAt: number;
  lastPositionRiskCheckAt?: number;
  lastKlineScanByTimeframe: Partial<Record<Timeframe, number>>;
  wsReconnectCount: number;
  alerts: BackgroundMonitorAlertItem[];
  dedupeTimestamps: Record<string, number>;
  latestBriefing?: HourlyMarketBriefing;
}

const DEFAULT_PERMISSIONS: BackgroundMonitorPermissions = {
  monitoringEnabled: true,
  advisoryEnabled: true,
  autoExecutionEnabled: false, // STRICT DEFAULT: monitor + advise only, NEVER auto-trade!
};

function resolveSafeStatePath(customPath?: string): string {
  if (!customPath) return DEFAULT_STATE_FILE;
  const resolved = path.resolve(customPath);
  const cwdBase = path.resolve(process.cwd());
  const tmpBase = path.resolve('/tmp');
  if (!resolved.startsWith(cwdBase + path.sep) && !resolved.startsWith(tmpBase + path.sep)) {
    throw new Error('Monitor state path outside allowed directory.');
  }
  return resolved;
}

export class BackgroundMonitorService {
  private readonly statePath: string;
  private state: PersistedMonitorState;
  private timer: ReturnType<typeof setInterval> | null = null;
  private dataLastSeenAt: number;

  constructor(customStatePath?: string) {
    this.statePath = resolveSafeStatePath(customStatePath);
    const nowSec = Math.floor(Date.now() / 1000);
    this.dataLastSeenAt = nowSec;
    this.state = this.loadState(nowSec);
  }

  private loadState(nowSec: number): PersistedMonitorState {
    try {
      if (fs.existsSync(this.statePath)) {
        const raw = fs.readFileSync(this.statePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedMonitorState>;
        return {
          version: 1,
          permissions: {
            monitoringEnabled: parsed.permissions?.monitoringEnabled ?? true,
            advisoryEnabled: parsed.permissions?.advisoryEnabled ?? true,
            autoExecutionEnabled: false, // Always re-lock autoExecution to false after restart for safety!
          },
          startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : nowSec,
          lastHeartbeatAt: nowSec,
          lastPositionRiskCheckAt: parsed.lastPositionRiskCheckAt,
          lastKlineScanByTimeframe: parsed.lastKlineScanByTimeframe ?? {},
          wsReconnectCount: typeof parsed.wsReconnectCount === 'number' ? parsed.wsReconnectCount : 0,
          alerts: Array.isArray(parsed.alerts) ? parsed.alerts.slice(0, MAX_ALERTS) : [],
          dedupeTimestamps: parsed.dedupeTimestamps ?? {},
          latestBriefing: parsed.latestBriefing,
        };
      }
    } catch {
      // Fallback to fresh state on corrupt file
    }
    return {
      version: 1,
      permissions: { ...DEFAULT_PERMISSIONS },
      startedAt: nowSec,
      lastHeartbeatAt: nowSec,
      lastKlineScanByTimeframe: {},
      wsReconnectCount: 0,
      alerts: [],
      dedupeTimestamps: {},
    };
  }

  private persist(): void {
    try {
      const dir = path.dirname(this.statePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.statePath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.statePath);
    } catch {
      // Non-fatal persistence error
    }
  }

  public start(heartbeatIntervalMs = 30_000): void {
    if (this.timer) return;
    this.recordHeartbeat();
    this.timer = setInterval(() => {
      this.recordHeartbeat();
    }, heartbeatIntervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public recordHeartbeat(nowSec = Math.floor(Date.now() / 1000)): void {
    this.state.lastHeartbeatAt = nowSec;
    if (nowSec - this.dataLastSeenAt > FEED_STALE_ALERT_SEC) {
      this.emitAlert({
        dedupeKey: 'DATA_DISCONNECT:GLOBAL',
        category: 'DATA_DISCONNECT',
        severity: 'WARN',
        title: '行情流心跳延迟告警',
        detail: `后台监控已连续 ${nowSec - this.dataLastSeenAt}s 未收到新行情刷新，确认突破信号已自动降级保护。`,
        cooldownSec: 300,
        nowSec,
      });
    }
    this.persist();
  }

  public recordMarketDataTick(nowSec = Math.floor(Date.now() / 1000)): void {
    this.dataLastSeenAt = nowSec;
    this.state.lastHeartbeatAt = nowSec;
  }

  public recordWsReconnect(reason?: string, nowSec = Math.floor(Date.now() / 1000)): void {
    this.state.wsReconnectCount += 1;
    this.emitAlert({
      dedupeKey: `WS_RECONNECT:${Math.floor(nowSec / 60)}`,
      category: 'DATA_DISCONNECT',
      severity: 'INFO',
      title: `行情连接重连 (#${this.state.wsReconnectCount})`,
      detail: reason || '已触发断线重连与状态恢复。',
      cooldownSec: 120,
      nowSec,
    });
    this.persist();
  }

  public updatePermissions(next: Partial<BackgroundMonitorPermissions>): BackgroundMonitorPermissions {
    this.state.permissions = {
      monitoringEnabled:
        typeof next.monitoringEnabled === 'boolean'
          ? next.monitoringEnabled
          : this.state.permissions.monitoringEnabled,
      advisoryEnabled:
        typeof next.advisoryEnabled === 'boolean'
          ? next.advisoryEnabled
          : this.state.permissions.advisoryEnabled,
      // Auto-execution remains strictly guarded (explicit opt-in only, defaults to false)
      autoExecutionEnabled:
        typeof next.autoExecutionEnabled === 'boolean'
          ? next.autoExecutionEnabled
          : this.state.permissions.autoExecutionEnabled,
    };
    this.persist();
    return { ...this.state.permissions };
  }

  /**
   * Emits a deduplicated, cooldown-governed alert. Returns null if suppressed by cooldown.
   */
  public emitAlert(params: {
    dedupeKey: string;
    category: BackgroundMonitorAlertItem['category'];
    severity: BackgroundMonitorAlertItem['severity'];
    symbol?: string;
    title: string;
    detail: string;
    cooldownSec?: number;
    nowSec?: number;
  }): BackgroundMonitorAlertItem | null {
    if (!this.state.permissions.monitoringEnabled) return null;
    const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
    const cooldown = params.cooldownSec ?? DEFAULT_COOLDOWN_SEC;
    const lastSent = this.state.dedupeTimestamps[params.dedupeKey];
    if (lastSent !== undefined && nowSec - lastSent < cooldown) {
      return null;
    }

    const item: BackgroundMonitorAlertItem = {
      id: `mon_${nowSec}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: nowSec,
      severity: params.severity,
      category: params.category,
      symbol: params.symbol,
      title: params.title,
      detail: params.detail,
      dedupeKey: params.dedupeKey,
    };

    this.state.dedupeTimestamps[params.dedupeKey] = nowSec;
    this.state.alerts = [item, ...this.state.alerts].slice(0, MAX_ALERTS);
    this.persist();
    return item;
  }

  /**
   * Determines whether a timeframe bar has closed since the last recorded scan.
   */
  public shouldRunKlineCloseScan(
    timeframe: '5m' | '15m' | '1h' | '4h',
    nowSec = Math.floor(Date.now() / 1000)
  ): boolean {
    const periodMap: Record<'5m' | '15m' | '1h' | '4h', number> = {
      '5m': 300,
      '15m': 900,
      '1h': 3600,
      '4h': 14400,
    };
    const period = periodMap[timeframe];
    const currentBucketStart = Math.floor(nowSec / period) * period;
    const lastScanned = this.state.lastKlineScanByTimeframe[timeframe] ?? 0;
    return lastScanned < currentBucketStart;
  }

  /**
   * Ingests a completed radar scan + optional portfolio risk snapshot, updates kline scan watermarks,
   * emits deduplicated alerts for unprotected positions & triggered signals, and refreshes hourly briefing.
   */
  public ingestScanAndRisk(params: {
    timeframe: Timeframe;
    scanResult?: RadarScanResult | null;
    portfolioRisk?: PortfolioRiskSnapshot | null;
    nowSec?: number;
  }): {
    emittedAlerts: BackgroundMonitorAlertItem[];
    briefing: HourlyMarketBriefing;
  } {
    const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
    this.recordMarketDataTick(nowSec);
    this.state.lastKlineScanByTimeframe[params.timeframe] = nowSec;
    const emitted: BackgroundMonitorAlertItem[] = [];

    if (params.portfolioRisk) {
      this.state.lastPositionRiskCheckAt = nowSec;
      if (params.portfolioRisk.unprotectedPositionCount > 0) {
        const alert = this.emitAlert({
          dedupeKey: `UNPROTECTED_POS:${params.portfolioRisk.unprotectedPositionCount}`,
          category: 'PROTECTION_FAILURE',
          severity: 'CRITICAL',
          title: `检测到 ${params.portfolioRisk.unprotectedPositionCount} 个合约持仓缺少交易所止损`,
          detail: `未保护名义敞口 $${params.portfolioRisk.unprotectedNotionalUsd.toFixed(2)}（已验证止损覆盖率 ${params.portfolioRisk.verifiedStopCoveragePct.toFixed(1)}%），请立即人工补挂 Algo 止损或减仓。`,
          cooldownSec: 180,
          nowSec,
        });
        if (alert) emitted.push(alert);
      }
      for (const sec of params.portfolioRisk.sectorConcentration) {
        if (sec.warning) {
          const alert = this.emitAlert({
            dedupeKey: `SECTOR_CONC:${sec.sector}`,
            category: 'POSITION_RISK',
            severity: 'WARN',
            title: `同板块集中度过高：${sec.sector}`,
            detail: `${sec.symbols.join('/')} 合计名义敞口 $${sec.grossNotionalUsd.toFixed(0)}（占权益 ${sec.shareOfEquityPct}%），注意同向大盘波动叠加风险。`,
            cooldownSec: 600,
            nowSec,
          });
          if (alert) emitted.push(alert);
        }
      }
    }

    const signals = params.scanResult?.signals ?? [];
    const triggeredOpportunities: string[] = [];
    const nearTriggers: string[] = [];
    const positionAlerts: string[] = [];

    for (const sig of signals) {
      const bucket = sig.opportunityProfile?.bucket;
      if (bucket === 'HOLDING_RISK') {
        positionAlerts.push(`${sig.symbol}: ${sig.headline}`);
        const alert = this.emitAlert({
          dedupeKey: `HOLDING_RISK:${sig.symbol}:${sig.kind}`,
          category: 'POSITION_RISK',
          severity: 'CRITICAL',
          symbol: sig.symbol,
          title: `${sig.symbol} 持仓风险预警`,
          detail: sig.headline,
          cooldownSec: 300,
          nowSec,
        });
        if (alert) emitted.push(alert);
      } else if (bucket === 'TRIGGERED') {
        triggeredOpportunities.push(`${sig.symbol} (${sig.signalDirection ?? 'NEUTRAL'} @ ${sig.currentPrice})`);
        if (this.state.permissions.advisoryEnabled) {
          const alert = this.emitAlert({
            dedupeKey: `TRIGGERED:${sig.symbol}:${sig.timeframe}:${sig.signalDirection ?? 'N'}`,
            category: 'SIGNAL_TRIGGERED',
            severity: 'INFO',
            symbol: sig.symbol,
            title: `${sig.symbol} 机会已触发 (${sig.timeframe})`,
            detail: sig.headline,
            cooldownSec: 600,
            nowSec,
          });
          if (alert) emitted.push(alert);
        }
      } else if (bucket === 'NEAR_TRIGGER') {
        nearTriggers.push(`${sig.symbol} (距入场 ${sig.opportunityProfile?.entryDistancePct ?? '-'}%)`);
      }
    }

    const briefing: HourlyMarketBriefing = {
      generatedAt: nowSec,
      summary: `监控正常（仅监控/建议模式，自动下单=${this.state.permissions.autoExecutionEnabled ? '开启' : '关闭'}）：持仓预警 ${positionAlerts.length} 项 · 已触发机会 ${triggeredOpportunities.length} 项 · 接近触发 ${nearTriggers.length} 项。`,
      positionAlerts: positionAlerts.slice(0, 6),
      triggeredOpportunities: triggeredOpportunities.slice(0, 6),
      nearTriggers: nearTriggers.slice(0, 6),
      unprotectedExposureUsd: params.portfolioRisk?.unprotectedNotionalUsd ?? 0,
    };

    this.state.latestBriefing = briefing;
    this.persist();
    return { emittedAlerts: emitted, briefing };
  }

  public getStatus(nowSec = Math.floor(Date.now() / 1000)): BackgroundMonitorStatus {
    const dataFresh = nowSec - this.dataLastSeenAt <= FEED_STALE_ALERT_SEC;
    return {
      running: Boolean(this.timer) || this.state.permissions.monitoringEnabled,
      startedAt: this.state.startedAt,
      lastHeartbeatAt: this.state.lastHeartbeatAt,
      lastPositionRiskCheckAt: this.state.lastPositionRiskCheckAt,
      lastKlineScanByTimeframe: { ...this.state.lastKlineScanByTimeframe },
      wsReconnectCount: this.state.wsReconnectCount,
      dataFresh,
      permissions: { ...this.state.permissions },
      recentAlerts: this.state.alerts.slice(0, 30),
      latestBriefing: this.state.latestBriefing,
    };
  }
}

export const globalBackgroundMonitor = new BackgroundMonitorService();
