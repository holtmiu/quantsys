import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateServerAlertCrossing,
  formatBeijingTime,
  formatUtcTime,
  resolveBinanceUsdmContract,
  validateTickForAlert,
  type UsdmTickEvent,
} from '../quant/alertTimeAndRules.ts';
import type {
  AlertDataQuality,
  AlertTriggerEvent,
  AlertWorkerHealthSnapshot,
  Candle,
  ContractFeedTelemetry,
} from '../quant/types.ts';
import {
  computeAsyncAlertAnalysis,
  fetchBinanceUsdmPublicKlines,
  type UsdmKlinesFetcher,
} from './alertAnalysisEnricher.ts';
import { AlertNotificationDispatcher } from './alertNotificationDispatcher.ts';
import { BackgroundMonitorService, globalBackgroundMonitor } from './backgroundMonitor.ts';
import { ServerPriceAlertStore, globalServerPriceAlertStore } from './priceAlertStore.ts';

const DEFAULT_HEARTBEAT_FILE = path.resolve(
  process.cwd(),
  '.quantdesk-data',
  'alert-worker-heartbeat.json'
);
const DEFAULT_WS_BASE = 'wss://fstream.binance.com/stream';
const MAX_STALE_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 10_000;
const OUTBOX_POLL_INTERVAL_MS = 5_000;
const RECONNECT_BASE_MS = 2_000;
const RECONNECT_MAX_MS = 30_000;

export interface MinimalWebSocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  close(): void;
}

export type WebSocketFactory = (url: string) => MinimalWebSocketLike;

export interface UsdmAlertWorkerOptions {
  mode?: 'EMBEDDED' | 'STANDALONE_DAEMON';
  store?: ServerPriceAlertStore;
  dispatcher?: AlertNotificationDispatcher;
  monitor?: BackgroundMonitorService;
  heartbeatFilePath?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  wsFactory?: WebSocketFactory;
  fetchBackfillKlines?: (
    contractSymbol: string,
    startTimeMs: number,
    endTimeMs: number
  ) => Promise<Candle[] | null>;
  fetchAnalysisKlines?: UsdmKlinesFetcher;
  maxStaleMs?: number;
  enableAsyncAnalysis?: boolean;
}

function resolveSafeHeartbeatPath(customPath?: string): string {
  if (!customPath) return DEFAULT_HEARTBEAT_FILE;
  const resolved = path.resolve(customPath);
  const cwdBase = path.resolve(process.cwd());
  const tmpBase = path.resolve('/tmp');
  if (
    !resolved.startsWith(cwdBase + path.sep) &&
    !resolved.startsWith(tmpBase + path.sep)
  ) {
    throw new Error('Worker heartbeat path outside allowed directory.');
  }
  return resolved;
}

/**
 * Independent, strictly READ-ONLY Binance USDⓈ-M Perpetual Alert Worker.
 * - Never holds or imports any trading execution / order write capabilities (`tradingWriteCapability: false`).
 * - Subscribes directly to Binance USDⓈ-M public aggTrade (LAST_PRICE) and kline_5m streams by exact contract.
 * - Detects disconnects, stale feeds, out-of-order ticks, and source conflicts.
 * - On reconnect, backfills gap via same-source same-priceType 1m fapi klines and marks `BACKFILL_DELAYED`
 *   or `UNKNOWN_UNVERIFIED` if backfill cannot be verified.
 * - Persists triggers atomically and delivers via durable outbox + non-blocking async 1h/5m analysis.
 */
export class UsdmAlertWorker {
  public readonly workerId: string;
  public readonly mode: 'EMBEDDED' | 'STANDALONE_DAEMON';
  private readonly store: ServerPriceAlertStore;
  private readonly dispatcher: AlertNotificationDispatcher;
  private readonly monitor: BackgroundMonitorService;
  private readonly heartbeatFilePath: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly wsFactory: WebSocketFactory;
  private readonly fetchBackfillKlines: (
    contractSymbol: string,
    startTimeMs: number,
    endTimeMs: number
  ) => Promise<Candle[] | null>;
  private readonly fetchAnalysisKlines: UsdmKlinesFetcher;
  private readonly maxStaleMs: number;
  private readonly enableAsyncAnalysis: boolean;

  private running = false;
  private startedAtMs = Date.now();
  private lastHeartbeatAtMs = Date.now();
  private ws: MinimalWebSocketLike | null = null;
  private wsConnected = false;
  private wsReconnectCount = 0;
  private subscribedContractsKey = '';
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private outboxTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly lastPriceByContract = new Map<string, number>();
  private readonly lastEventTimeByContract = new Map<string, number>();
  private readonly lastGoodEventTimeByContract = new Map<string, number>();
  private readonly contractTelemetry = new Map<string, ContractFeedTelemetry>();
  private readonly observedAlertIds = new Set<string>();
  private pendingAnalysisPromises: Promise<unknown>[] = [];

  constructor(options: UsdmAlertWorkerOptions = {}) {
    this.workerId = `usdm_worker_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
    this.mode = options.mode ?? 'EMBEDDED';
    this.store = options.store ?? globalServerPriceAlertStore;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.dispatcher =
      options.dispatcher ??
      new AlertNotificationDispatcher(this.store, {
        env: this.env,
        fetchImpl: this.fetchImpl,
      });
    this.monitor = options.monitor ?? globalBackgroundMonitor;
    this.heartbeatFilePath = resolveSafeHeartbeatPath(options.heartbeatFilePath);
    this.maxStaleMs = options.maxStaleMs ?? MAX_STALE_MS;
    this.enableAsyncAnalysis = options.enableAsyncAnalysis !== false;

    this.wsFactory =
      options.wsFactory ??
      ((url: string) => {
        const WsCtor = globalThis.WebSocket as unknown as new (u: string) => MinimalWebSocketLike;
        return new WsCtor(url);
      });

    this.fetchBackfillKlines =
      options.fetchBackfillKlines ??
      (async (contractSymbol, startTimeMs, endTimeMs) => {
        const bars = await fetchBinanceUsdmPublicKlines(contractSymbol, '1m', 120, {
          env: this.env,
          fetchImpl: this.fetchImpl,
          startTimeMs,
          endTimeMs,
        });
        return bars.length > 0 ? bars : null;
      });

    this.fetchAnalysisKlines =
      options.fetchAnalysisKlines ??
      ((sym, iv, lim) =>
        fetchBinanceUsdmPublicKlines(sym, iv, lim, {
          env: this.env,
          fetchImpl: this.fetchImpl,
        }));
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAtMs = Date.now();
    this.recordHeartbeat();
    this.syncSubscriptions();

    this.heartbeatTimer = setInterval(() => {
      this.checkFeedHealthAndExpiry();
      this.syncSubscriptions();
      this.recordHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }

    this.outboxTimer = setInterval(() => {
      void this.dispatcher.processDueOutbox();
    }, OUTBOX_POLL_INTERVAL_MS);
    if (typeof this.outboxTimer.unref === 'function') {
      this.outboxTimer.unref();
    }
  }

  public stop(): void {
    this.running = false;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.outboxTimer) {
      clearInterval(this.outboxTimer);
      this.outboxTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeSocket();
    this.recordHeartbeat();
  }

  public async flushPendingAnalysis(): Promise<void> {
    if (this.pendingAnalysisPromises.length === 0) return;
    await Promise.allSettled(this.pendingAnalysisPromises);
    this.pendingAnalysisPromises = [];
  }

  private closeSocket(): void {
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.wsConnected = false;
  }

  public getWatchedContracts(): string[] {
    const active = this.store.listAllActiveUsdmAlerts();
    const set = new Set<string>();
    for (const a of active) {
      const resolved = resolveBinanceUsdmContract(a.symbol, a.marketType, a.contractSymbol);
      if (resolved.valid && resolved.contractSymbol) {
        set.add(resolved.contractSymbol);
        if (!this.contractTelemetry.has(resolved.contractSymbol)) {
          this.contractTelemetry.set(resolved.contractSymbol, {
            contractSymbol: resolved.contractSymbol,
            canonicalSymbol: resolved.canonicalSymbol,
            priceType: a.priceType ?? 'LAST_PRICE',
            source: 'BINANCE_USDM_WS',
            lastPrice: a.lastObservedPrice ?? null,
            exchangeEventTimeMs: a.lastObservedEventTimeMs ?? null,
            receivedAtMs: null,
            latencyMs: null,
            dataQuality: this.wsConnected ? 'LIVE' : 'DISCONNECTED',
          });
        }
      }
    }
    return Array.from(set).sort();
  }

  /**
   * Synchronizes the active Binance USDⓈ-M combined WebSocket subscription list with current alerts.
   */
  public syncSubscriptions(): void {
    if (!this.running) return;
    const contracts = this.getWatchedContracts();
    const nextKey = contracts.join(',');

    if (contracts.length === 0) {
      if (this.ws) {
        this.closeSocket();
      }
      this.subscribedContractsKey = '';
      return;
    }

    if (nextKey === this.subscribedContractsKey && this.ws) {
      return;
    }

    this.subscribedContractsKey = nextKey;
    this.connectCombinedStream(contracts);
  }

  private buildCombinedStreamUrl(contracts: string[]): string {
    const rawWsBase = String(this.env.BINANCE_USDM_WS_BASE_URL ?? '').trim().replace(/\/+$/, '');
    const wsBase =
      rawWsBase && (rawWsBase.startsWith('wss://') || rawWsBase.startsWith('ws://127.0.0.1'))
        ? rawWsBase
        : DEFAULT_WS_BASE;
    const streams: string[] = [];
    for (const c of contracts) {
      const lower = c.toLowerCase();
      streams.push(`${lower}@aggTrade`, `${lower}@kline_5m`);
    }
    const sep = wsBase.includes('?') ? '&' : '?';
    return `${wsBase}${sep}streams=${streams.join('/')}`;
  }

  private connectCombinedStream(contracts: string[]): void {
    this.closeSocket();
    const url = this.buildCombinedStreamUrl(contracts);
    let sock: MinimalWebSocketLike;
    try {
      sock = this.wsFactory(url);
    } catch (err) {
      this.handleStreamDisconnect(
        contracts,
        `创建 Binance USDⓈ-M WebSocket 失败: ${err instanceof Error ? err.message : 'unknown'}`
      );
      return;
    }

    this.ws = sock;
    sock.onopen = () => {
      const wasReconnect = this.wsReconnectCount > 0;
      this.wsConnected = true;
      const nowMs = Date.now();
      this.monitor.recordMarketDataTick(Math.floor(nowMs / 1000));
      for (const c of contracts) {
        const prev = this.contractTelemetry.get(c);
        if (prev) {
          prev.dataQuality = 'LIVE';
          prev.lastError = undefined;
        }
      }
      this.recordHeartbeat(nowMs);
      if (wasReconnect) {
        void this.backfillAfterDisconnect(contracts, nowMs);
      }
    };

    sock.onmessage = (ev) => {
      void this.handleRawStreamMessage(ev.data);
    };

    sock.onerror = () => {
      for (const c of contracts) {
        const prev = this.contractTelemetry.get(c);
        if (prev) {
          prev.dataQuality = 'DISCONNECTED';
          prev.lastError = 'Binance USDⓈ-M 实时流连接异常';
        }
      }
    };

    sock.onclose = () => {
      if (this.ws !== sock) return;
      this.wsConnected = false;
      if (this.running) {
        this.handleStreamDisconnect(contracts, 'Binance USDⓈ-M WebSocket 断开，准备重连与补查');
      }
    };
  }

  public handleStreamDisconnect(contracts: string[], reason: string, nowMs = Date.now()): void {
    this.wsConnected = false;
    this.wsReconnectCount += 1;
    for (const c of contracts) {
      const prev = this.contractTelemetry.get(c);
      if (prev) {
        prev.dataQuality = 'DISCONNECTED';
        prev.lastError = reason;
      }
    }
    this.monitor.recordWsReconnect(reason, Math.floor(nowMs / 1000));
    this.recordHeartbeat(nowMs);

    if (!this.running || contracts.length === 0) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delayMs = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_BASE_MS * Math.pow(1.6, Math.min(this.wsReconnectCount - 1, 6))
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.running) {
        const latestContracts = this.getWatchedContracts();
        if (latestContracts.length > 0) {
          this.connectCombinedStream(latestContracts);
        }
      }
    }, delayMs);
    if (typeof this.reconnectTimer.unref === 'function') {
      this.reconnectTimer.unref();
    }
  }

  /**
   * Parses raw Binance USDⓈ-M combined stream frame (`aggTrade` or `kline_5m`) and processes it.
   */
  public async handleRawStreamMessage(raw: unknown, nowMs = Date.now()): Promise<AlertTriggerEvent[]> {
    let parsed: Record<string, unknown>;
    try {
      const text = typeof raw === 'string' ? raw : String(raw ?? '');
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return [];
    }

    const payload = (parsed.data ?? parsed) as Record<string, unknown>;
    const eventType = String(payload.e ?? '');

    if (eventType === 'aggTrade') {
      const contractSymbol = String(payload.s ?? '').toUpperCase();
      const price = Number(payload.p);
      const exchangeEventTimeMs = Number(payload.T ?? payload.E ?? nowMs);
      if (!contractSymbol || !Number.isFinite(price) || price <= 0) return [];
      return this.processTick(
        {
          contractSymbol,
          market: 'BINANCE_USDM_PERP',
          priceType: 'LAST_PRICE',
          source: 'BINANCE_USDM_WS',
          price,
          exchangeEventTimeMs,
          receivedAtMs: nowMs,
        },
        nowMs
      );
    }

    if (eventType === 'kline') {
      const k = (payload.k ?? {}) as Record<string, unknown>;
      const contractSymbol = String(payload.s ?? k.s ?? '').toUpperCase();
      const interval = String(k.i ?? '');
      const isClosed = Boolean(k.x);
      if (!contractSymbol || interval !== '5m' || !isClosed) return [];

      const closedCandle: Candle = {
        time: Math.floor(Number(k.t) / 1000),
        open: Number(k.o),
        high: Number(k.h),
        low: Number(k.l),
        close: Number(k.c),
        volume: Number(k.v ?? 0),
      };
      const eventTimeMs = Number(k.T ?? payload.E ?? nowMs);
      if (!Number.isFinite(closedCandle.close) || closedCandle.close <= 0) return [];
      return this.processClosed5mCandle(contractSymbol, closedCandle, eventTimeMs, nowMs);
    }

    return [];
  }

  /**
   * Core tick processor — validates strict contract/market/priceType/order/freshness,
   * updates telemetry, evaluates all active alerts for that contract across all users
   * (strictly isolated by `userId`), records atomic triggers, dispatches outbox, and kicks off async analysis.
   */
  public async processTick(
    tick: UsdmTickEvent,
    nowMs = tick.receivedAtMs || Date.now()
  ): Promise<AlertTriggerEvent[]> {
    const contract = tick.contractSymbol.toUpperCase();
    const prevAcceptedTime = this.lastEventTimeByContract.get(contract) ?? null;
    const prevPrice = this.lastPriceByContract.get(contract) ?? null;

    // Validate market & contract sanity before updating contract state
    if (tick.is24hHighLow || tick.market !== 'BINANCE_USDM_PERP') {
      this.markContractDegraded(
        contract,
        'SOURCE_CONFLICT',
        tick.is24hHighLow ? '拒绝 24h 高低价入流' : `拒绝非 USD-M 市场来源 (${tick.market})`,
        nowMs
      );
      return [];
    }

    if (prevAcceptedTime !== null && tick.exchangeEventTimeMs < prevAcceptedTime) {
      this.markContractDegraded(
        contract,
        'DEGRADED_OUT_OF_ORDER',
        `乱序报价被丢弃 (${tick.exchangeEventTimeMs} < ${prevAcceptedTime})`,
        nowMs
      );
      return [];
    }

    if (tick.source === 'BINANCE_USDM_WS' && nowMs - tick.exchangeEventTimeMs > this.maxStaleMs) {
      this.markContractDegraded(
        contract,
        'DEGRADED_STALE',
        `陈旧报价被降级拦截（延迟 ${Math.round((nowMs - tick.exchangeEventTimeMs) / 1000)}s）`,
        nowMs
      );
      return [];
    }

    const activeAlerts = this.store
      .listAllActiveUsdmAlerts()
      .filter((a) => (a.contractSymbol ?? '').toUpperCase() === contract);

    const latencyMs = Math.max(0, nowMs - tick.exchangeEventTimeMs);
    const resolved = resolveBinanceUsdmContract(
      activeAlerts[0]?.symbol ?? `${contract.replace(/USDT$/, '')}/USDT:PERP`,
      'BINANCE_USDM_PERP',
      contract
    );

    this.contractTelemetry.set(contract, {
      contractSymbol: contract,
      canonicalSymbol: resolved.canonicalSymbol,
      priceType: tick.priceType,
      source: tick.source,
      lastPrice: tick.price,
      exchangeEventTimeMs: tick.exchangeEventTimeMs,
      receivedAtMs: nowMs,
      latencyMs,
      dataQuality: 'LIVE',
    });

    this.lastEventTimeByContract.set(contract, tick.exchangeEventTimeMs);
    this.lastGoodEventTimeByContract.set(contract, tick.exchangeEventTimeMs);
    this.lastPriceByContract.set(contract, tick.price);
    this.monitor.recordMarketDataTick(Math.floor(nowMs / 1000));

    const emittedEvents: AlertTriggerEvent[] = [];

    for (const alert of activeAlerts) {
      const check = validateTickForAlert({
        alert,
        tick,
        maxStaleMs: this.maxStaleMs,
        lastAcceptedEventTimeMs: prevAcceptedTime,
        nowMs,
      });
      if (!check.accepted) {
        this.markContractDegraded(contract, check.quality, check.reason ?? '数据源校验失败', nowMs);
        continue;
      }

      const isInitialForAlert =
        prevPrice === null && !this.observedAlertIds.has(alert.id) && !alert.lastObservedPrice;
      const effectivePrevPrice = prevPrice ?? alert.lastObservedPrice ?? null;

      const evalRes = evaluateServerAlertCrossing({
        alert,
        prevPrice: effectivePrevPrice,
        newPrice: tick.price,
        eventTimeMs: tick.exchangeEventTimeMs,
        isInitialLoad: isInitialForAlert,
      });

      this.observedAlertIds.add(alert.id);

      if (evalRes.action === 'EXPIRED') {
        this.store.applyWorkerStateUpdate(alert.id, (cur) => ({
          ...cur,
          status: 'EXPIRED',
          syncState: 'EXPIRED',
          lastObservedPrice: tick.price,
          lastObservedEventTimeMs: tick.exchangeEventTimeMs,
          updatedAt: Math.floor(nowMs / 1000),
        }));
        continue;
      }

      if (evalRes.action === 'MARK_INITIAL_CROSSED') {
        this.store.applyWorkerStateUpdate(alert.id, (cur) => ({
          ...cur,
          initialCrossedState: 'ALREADY_CROSSED_AT_LOAD',
          lastObservedPrice: tick.price,
          lastObservedEventTimeMs: tick.exchangeEventTimeMs,
          updatedAt: Math.floor(nowMs / 1000),
        }));
        continue;
      }

      if (evalRes.action === 'ARMED_WAIT_5M_CLOSE') {
        this.store.applyWorkerStateUpdate(alert.id, (cur) => ({
          ...cur,
          armedAt: Math.floor(tick.exchangeEventTimeMs / 1000),
          armedPrice: tick.price,
          lastObservedPrice: tick.price,
          lastObservedEventTimeMs: tick.exchangeEventTimeMs,
          updatedAt: Math.floor(nowMs / 1000),
        }));
        continue;
      }

      if (evalRes.action === 'TRIGGERED') {
        const dedupeBucket =
          alert.oneShot !== false
            ? `oneshot_r${alert.rearmCount ?? 0}`
            : `cd_${Math.floor(tick.exchangeEventTimeMs / Math.max(60_000, (alert.cooldownSec ?? 60) * 1000))}`;
        const dedupeKey = `${alert.userId ?? 'default-owner'}:${alert.id}:${dedupeBucket}`;

        const recorded = this.store.recordTriggerAtomically({
          alertId: alert.id,
          dedupeKey,
          prevPrice: effectivePrevPrice ?? tick.price,
          triggerPrice: tick.price,
          latestPrice: tick.price,
          exchangeEventTimeMs: tick.exchangeEventTimeMs,
          detectedAtMs: nowMs,
          source: tick.source,
          triggerOrigin: 'REALTIME',
          dataQuality: 'LIVE',
          reclaimed: evalRes.reclaimed,
          confirmReason: evalRes.reason,
          appBaseUrl: this.env.APP_URL,
        });

        if (!recorded.deduplicated && recorded.event) {
          emittedEvents.push(recorded.event);
          await this.dispatcher.processDueOutbox(nowMs);
          this.scheduleAsyncAnalysis(recorded.event);
        }
        continue;
      }

      // Persist latest observed price periodically for restart continuity
      if (
        alert.lastObservedPrice === undefined ||
        Math.abs(alert.lastObservedPrice - tick.price) / Math.max(tick.price, 1e-8) > 0.0005
      ) {
        this.store.applyWorkerStateUpdate(alert.id, (cur) => ({
          ...cur,
          lastObservedPrice: tick.price,
          lastObservedEventTimeMs: tick.exchangeEventTimeMs,
        }));
      }
    }

    return emittedEvents;
  }

  /**
   * Evaluates armed `CLOSE_5M_CONFIRM` alerts when an official closed 5m Binance USDⓈ-M kline arrives.
   */
  public async processClosed5mCandle(
    contractSymbol: string,
    closedCandle: Candle,
    eventTimeMs: number,
    nowMs = Date.now()
  ): Promise<AlertTriggerEvent[]> {
    const contract = contractSymbol.toUpperCase();
    const activeAlerts = this.store
      .listAllActiveUsdmAlerts()
      .filter((a) => (a.contractSymbol ?? '').toUpperCase() === contract && Boolean(a.armedAt));

    const emitted: AlertTriggerEvent[] = [];
    for (const alert of activeAlerts) {
      const prevPx = this.lastPriceByContract.get(contract) ?? alert.lastObservedPrice ?? closedCandle.open;
      const evalRes = evaluateServerAlertCrossing({
        alert,
        prevPrice: prevPx,
        newPrice: closedCandle.close,
        eventTimeMs,
        isInitialLoad: false,
        closed5mCandle: closedCandle,
      });

      if (evalRes.action === 'TRIGGERED') {
        const dedupeKey = `${alert.userId ?? 'default-owner'}:${alert.id}:5m_r${
          alert.rearmCount ?? 0
        }_${closedCandle.time}`;
        const recorded = this.store.recordTriggerAtomically({
          alertId: alert.id,
          dedupeKey,
          prevPrice: prevPx,
          triggerPrice: alert.armedPrice ?? closedCandle.close,
          latestPrice: closedCandle.close,
          exchangeEventTimeMs: eventTimeMs,
          detectedAtMs: nowMs,
          source: 'BINANCE_USDM_WS',
          triggerOrigin: 'REALTIME',
          dataQuality: 'LIVE',
          reclaimed: evalRes.reclaimed,
          confirmReason: evalRes.reason,
          appBaseUrl: this.env.APP_URL,
        });

        if (!recorded.deduplicated && recorded.event) {
          emitted.push(recorded.event);
          await this.dispatcher.processDueOutbox(nowMs);
          this.scheduleAsyncAnalysis(recorded.event);
        }
      }
    }
    return emitted;
  }

  /**
   * Reconnect backfill: queries same-source, same-priceType (USDⓈ-M LAST_PRICE) 1m klines covering
   * `[lastGoodEventTimeMs, nowMs]`.
   * - If crossing occurred during outage, emits `triggerOrigin: 'BACKFILL_DELAYED'`.
   * - If backfill cannot be fetched/verified, marks contract & alerts `UNKNOWN_UNVERIFIED`!
   */
  public async backfillAfterDisconnect(
    contracts: string[],
    nowMs = Date.now()
  ): Promise<{
    backfilledEvents: AlertTriggerEvent[];
    unverifiedContracts: string[];
  }> {
    const backfilledEvents: AlertTriggerEvent[] = [];
    const unverifiedContracts: string[] = [];

    for (const rawContract of contracts) {
      const contract = rawContract.toUpperCase();
      const lastGoodMs = this.lastGoodEventTimeByContract.get(contract);
      const startMs = lastGoodMs ? Math.max(0, lastGoodMs - 60_000) : nowMs - 5 * 60_000;
      const gapMs = lastGoodMs ? nowMs - lastGoodMs : 60_000;

      const bars = await this.fetchBackfillKlines(contract, startMs, nowMs).catch(() => null);
      if (!bars || bars.length === 0) {
        if (gapMs > 30_000) {
          unverifiedContracts.push(contract);
          this.markContractDegraded(
            contract,
            'UNKNOWN_UNVERIFIED',
            `断流 ${Math.round(gapMs / 1000)}s 后无法拉取同源 1m 补查数据，断流期触价状态标为未知`,
            nowMs
          );
        }
        continue;
      }

      const activeAlerts = this.store
        .listAllActiveUsdmAlerts()
        .filter((a) => (a.contractSymbol ?? '').toUpperCase() === contract);

      let runningPrev = this.lastPriceByContract.get(contract) ?? bars[0].open;
      for (const bar of bars) {
        const barTimeMs = bar.time * 1000 + 60_000;
        for (const alert of activeAlerts) {
          const freshAlert = this.store.getAlertForUser(alert.userId ?? 'default-owner', alert.id);
          if (!freshAlert || freshAlert.status !== 'ACTIVE' || freshAlert.enabled === false) continue;

          const probePrice = freshAlert.condition === 'BELOW' ? bar.low : bar.high;
          const evalRes = evaluateServerAlertCrossing({
            alert: freshAlert,
            prevPrice: runningPrev,
            newPrice: probePrice,
            eventTimeMs: barTimeMs,
            isInitialLoad: false,
          });

          if (evalRes.action === 'TRIGGERED') {
            const dedupeKey = `${freshAlert.userId ?? 'default-owner'}:${freshAlert.id}:oneshot_r${
              freshAlert.rearmCount ?? 0
            }`;
            const latestBarClose = bars[bars.length - 1].close;
            const reclaimed =
              freshAlert.condition === 'BELOW'
                ? latestBarClose > freshAlert.targetPrice
                : latestBarClose < freshAlert.targetPrice;

            const recorded = this.store.recordTriggerAtomically({
              alertId: freshAlert.id,
              dedupeKey,
              prevPrice: runningPrev,
              triggerPrice: probePrice,
              latestPrice: latestBarClose,
              exchangeEventTimeMs: barTimeMs,
              detectedAtMs: nowMs,
              source: 'BINANCE_USDM_REST_BACKFILL',
              triggerOrigin: 'BACKFILL_DELAYED',
              dataQuality: 'LIVE',
              reclaimed,
              confirmReason: `断流后同源 1m K 线补查命中（区间最低/最高 ${probePrice}，最新收盘 ${latestBarClose}）`,
              appBaseUrl: this.env.APP_URL,
            });
            if (!recorded.deduplicated && recorded.event) {
              backfilledEvents.push(recorded.event);
              await this.dispatcher.processDueOutbox(nowMs);
              this.scheduleAsyncAnalysis(recorded.event);
            }
          }
        }
        runningPrev = bar.close;
      }

      const lastBar = bars[bars.length - 1];
      this.lastPriceByContract.set(contract, lastBar.close);
      this.lastGoodEventTimeByContract.set(contract, Math.max(nowMs, lastBar.time * 1000));
    }

    return { backfilledEvents, unverifiedContracts };
  }

  private scheduleAsyncAnalysis(event: AlertTriggerEvent): void {
    if (!this.enableAsyncAnalysis) return;
    const job = computeAsyncAlertAnalysis({
      event,
      fetchKlines: this.fetchAnalysisKlines,
    })
      .then((analysis) => {
        this.store.attachEventAnalysis(event.eventId, analysis);
      })
      .catch(() => {
        // Non-blocking: never fail or stall fact notification
      });
    this.pendingAnalysisPromises.push(job);
    if (this.pendingAnalysisPromises.length > 50) {
      this.pendingAnalysisPromises = this.pendingAnalysisPromises.slice(-25);
    }
  }

  private markContractDegraded(
    contract: string,
    quality: AlertDataQuality,
    reason: string,
    nowMs: number
  ): void {
    const existing = this.contractTelemetry.get(contract);
    this.contractTelemetry.set(contract, {
      contractSymbol: contract,
      canonicalSymbol: existing?.canonicalSymbol ?? `${contract.replace(/USDT$/, '')}/USDT:PERP`,
      priceType: existing?.priceType ?? 'LAST_PRICE',
      source: existing?.source ?? 'BINANCE_USDM_WS',
      lastPrice: existing?.lastPrice ?? null,
      exchangeEventTimeMs: existing?.exchangeEventTimeMs ?? null,
      receivedAtMs: existing?.receivedAtMs ?? nowMs,
      latencyMs: existing?.latencyMs ?? null,
      dataQuality: quality,
      lastError: reason,
    });
    this.monitor.emitAlert({
      dedupeKey: `USDM_FEED:${contract}:${quality}`,
      category: 'DATA_DISCONNECT',
      severity: quality === 'SOURCE_CONFLICT' ? 'CRITICAL' : 'WARN',
      symbol: contract,
      title: `USDⓈ-M 实时流异常 (${contract} · ${quality})`,
      detail: reason,
      cooldownSec: 120,
      nowSec: Math.floor(nowMs / 1000),
    });
  }

  public checkFeedHealthAndExpiry(nowMs = Date.now()): void {
    const nowSec = Math.floor(nowMs / 1000);
    const active = this.store.listAllActiveUsdmAlerts();
    for (const a of active) {
      if (typeof a.expiresAt === 'number' && a.expiresAt > 0 && nowSec >= a.expiresAt) {
        this.store.applyWorkerStateUpdate(a.id, (cur) => ({
          ...cur,
          status: 'EXPIRED',
          syncState: 'EXPIRED',
          updatedAt: nowSec,
        }));
      }
    }

    for (const [contract, tel] of this.contractTelemetry.entries()) {
      if (
        tel.receivedAtMs !== null &&
        nowMs - tel.receivedAtMs > this.maxStaleMs &&
        tel.dataQuality === 'LIVE'
      ) {
        this.markContractDegraded(
          contract,
          'DEGRADED_STALE',
          `超过 ${Math.round(this.maxStaleMs / 1000)}s 未收到 ${contract} 最新成交价`,
          nowMs
        );
      }
    }
  }

  public recordHeartbeat(nowMs = Date.now()): void {
    this.lastHeartbeatAtMs = nowMs;
    const snap = this.getHealthSnapshot(nowMs);
    try {
      const dir = path.dirname(this.heartbeatFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.heartbeatFilePath}.tmp.${process.pid}.${nowMs}`;
      fs.writeFileSync(tmp, JSON.stringify(snap, null, 2), 'utf8');
      fs.renameSync(tmp, this.heartbeatFilePath);
    } catch {
      // Non-fatal heartbeat persistence error
    }
  }

  public getHealthSnapshot(nowMs = Date.now()): AlertWorkerHealthSnapshot {
    const watchedContracts = this.getWatchedContracts();
    const contractsObj: Record<string, ContractFeedTelemetry> = {};
    let overallDataQuality: AlertDataQuality =
      watchedContracts.length === 0 ? 'LIVE' : this.wsConnected ? 'LIVE' : 'DISCONNECTED';

    for (const c of watchedContracts) {
      const tel = this.contractTelemetry.get(c);
      if (tel) {
        contractsObj[c] = { ...tel };
        if (tel.dataQuality !== 'LIVE') {
          overallDataQuality = tel.dataQuality;
        }
      }
    }

    return {
      workerId: this.workerId,
      pid: process.pid,
      mode: this.mode,
      running: this.running,
      startedAtMs: this.startedAtMs,
      lastHeartbeatAtMs: this.lastHeartbeatAtMs,
      lastHeartbeatUtc: formatUtcTime(this.lastHeartbeatAtMs),
      lastHeartbeatBeijing: formatBeijingTime(this.lastHeartbeatAtMs),
      wsConnected: this.wsConnected,
      wsReconnectCount: this.wsReconnectCount,
      overallDataQuality,
      watchedContracts,
      activeAlertCount: this.store.listAllActiveUsdmAlerts().length,
      contracts: contractsObj,
      outboxSummary: this.store.getOutboxSummary(),
      tradingWriteCapability: false,
    };
  }
}

export function readPersistedWorkerHeartbeat(
  customPath?: string
): AlertWorkerHealthSnapshot | null {
  try {
    const target = resolveSafeHeartbeatPath(customPath);
    if (!fs.existsSync(target)) return null;
    const raw = fs.readFileSync(target, 'utf8');
    return JSON.parse(raw) as AlertWorkerHealthSnapshot;
  } catch {
    return null;
  }
}

export const globalUsdmAlertWorker = new UsdmAlertWorker({ mode: 'EMBEDDED' });
