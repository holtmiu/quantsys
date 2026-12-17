import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  computeNetRAfterCosts,
  computeNextUsMarketCloseEpochSec,
  formatBeijingTime,
  formatUsEasternTime,
  isWithinUsTradingSession,
  resolveBinanceUsdmContract,
  validateTickForAlert,
} from '../quant/alertTimeAndRules.ts';
import type { Candle, ChartPriceAlert } from '../quant/types.ts';
import { computeAsyncAlertAnalysis } from './alertAnalysisEnricher.ts';
import {
  AlertNotificationDispatcher,
  validateTrustedSlackWebhookUrl,
} from './alertNotificationDispatcher.ts';
import { BackgroundMonitorService } from './backgroundMonitor.ts';
import { ServerPriceAlertStore } from './priceAlertStore.ts';
import {
  UsdmAlertWorker,
  type MinimalWebSocketLike,
} from './usdmAlertWorker.ts';

const createdTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

class FakeWebSocket implements MinimalWebSocketLike {
  public readyState = 0;
  public onopen: ((ev: unknown) => void) | null = null;
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onerror: ((ev: unknown) => void) | null = null;
  public onclose: ((ev: unknown) => void) | null = null;
  public readonly url: string;
  public closed = false;

  constructor(url: string) {
    this.url = url;
  }

  public emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  public emitJson(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  public emitClose(): void {
    this.readyState = 3;
    this.onclose?.({});
  }

  public close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}

function makeMock1hCandles(basePrice: number, count = 60): Candle[] {
  const startSec = Math.floor(Date.UTC(2026, 6, 15, 0, 0, 0) / 1000);
  const candles: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 4) * (basePrice * 0.015);
    const open = Number((basePrice + wave).toFixed(4));
    const close = Number((basePrice + wave + (i % 2 === 0 ? basePrice * 0.004 : -basePrice * 0.003)).toFixed(4));
    const high = Number((Math.max(open, close) + basePrice * 0.006).toFixed(4));
    const low = Number((Math.min(open, close) - basePrice * 0.006).toFixed(4));
    candles.push({
      time: startSec + i * 3600,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 10) * 500,
    });
  }
  return candles;
}

function makeMock5mCandles(basePrice: number, closePrice: number, count = 12): Candle[] {
  const startSec = Math.floor(Date.UTC(2026, 6, 16, 14, 0, 0) / 1000);
  const candles: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const isLast = i === count - 1;
    const open = Number((basePrice + (i - count) * 0.05).toFixed(4));
    const close = isLast ? closePrice : Number((open - 0.03).toFixed(4));
    const high = Number((Math.max(open, close) + 0.25).toFixed(4));
    const low = Number((Math.min(open, close) - 0.35).toFixed(4));
    candles.push({
      time: startSec + i * 300,
      open,
      high,
      low,
      close,
      volume: 420 + i * 15,
    });
  }
  return candles;
}

after(() => {
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Server-Side Binance USDⓈ-M Perpetual Price Alerts & Independent Worker', () => {
  it('1. Production store starts completely empty (zero hardcoded legacy watch levels) and supports idempotent legacy migration preserving TRIGGERED & DISABLED alerts', () => {
    const dir = makeTempDir('oq-alerts-migrate-');
    const store = new ServerPriceAlertStore(path.join(dir, 'alerts.json'));

    // Production store must NEVER pre-seed or hardcode legacy watches
    assert.equal(store.listAlerts('owner-1').length, 0);
    assert.equal(store.listAllActiveUsdmAlerts().length, 0);

    // Migration fixture covering all 6 legacy USDⓈ-M watch levels + one TRIGGERED + one DISABLED
    const legacyFixtures: ChartPriceAlert[] = [
      {
        id: 'legacy-pltr',
        symbol: 'PLTR/USDT:PERP',
        targetPrice: 177.88,
        condition: 'BELOW',
        status: 'ACTIVE',
        createdAt: 1_750_000_000,
        createdPrice: 181.2,
        label: 'PLTR 永续下穿观察',
        source: 'MANUAL',
      },
      {
        id: 'legacy-meta',
        symbol: 'META/USDT:PERP',
        targetPrice: 665.19,
        condition: 'BELOW',
        status: 'ACTIVE',
        createdAt: 1_750_000_001,
        createdPrice: 672.0,
        source: 'MANUAL',
      },
      {
        id: 'legacy-panw',
        symbol: 'PANW/USDT:PERP',
        targetPrice: 442.81,
        condition: 'BELOW',
        status: 'TRIGGERED',
        createdAt: 1_750_000_002,
        createdPrice: 448.0,
        triggeredAt: 1_750_005_000,
        triggeredPrice: 442.5,
        source: 'MANUAL',
      },
      {
        id: 'legacy-mu',
        symbol: 'MU/USDT:PERP',
        targetPrice: 781.55,
        condition: 'BELOW',
        status: 'DISABLED',
        enabled: false,
        createdAt: 1_750_000_003,
        createdPrice: 790.0,
        source: 'MANUAL',
      },
      {
        id: 'legacy-orcl',
        symbol: 'ORCL/USDT:PERP',
        targetPrice: 111.92,
        condition: 'BELOW',
        status: 'ACTIVE',
        createdAt: 1_750_000_004,
        createdPrice: 115.0,
        source: 'MANUAL',
      },
      {
        id: 'legacy-wmt',
        symbol: 'WMT/USDT:PERP',
        targetPrice: 118.98,
        condition: 'BELOW',
        status: 'ACTIVE',
        createdAt: 1_750_000_005,
        createdPrice: 121.0,
        source: 'MANUAL',
      },
    ];

    const first = store.migrateLocalAlerts('owner-1', legacyFixtures);
    assert.equal(first.migratedCount, 6);
    assert.equal(first.skippedDuplicates, 0);

    // Re-running migration must be 100% idempotent with zero duplicates
    const second = store.migrateLocalAlerts('owner-1', legacyFixtures);
    assert.equal(second.migratedCount, 0);
    assert.equal(second.skippedDuplicates, 6);

    const all = store.listAlerts('owner-1');
    assert.equal(all.length, 6);

    const panw = all.find((a) => a.id === 'legacy-panw');
    const mu = all.find((a) => a.id === 'legacy-mu');
    const pltr = all.find((a) => a.id === 'legacy-pltr');

    assert.equal(panw?.status, 'TRIGGERED', 'Already-triggered alert must NOT be reactivated');
    assert.equal(mu?.status, 'DISABLED', 'Already-disabled alert must NOT be reactivated');
    assert.equal(mu?.enabled, false);
    assert.equal(pltr?.contractSymbol, 'PLTRUSDT');
    assert.equal(pltr?.marketType, 'BINANCE_USDM_PERP');
    assert.equal(pltr?.priceType, 'LAST_PRICE');
    assert.equal(store.listAllActiveUsdmAlerts().length, 4);
  });

  it('2. Independent worker (no browser) triggers BELOW & ABOVE alerts from simulated Binance USDⓈ-M aggTrade stream, delivers to mock Slack/Email, and attaches async 1h/5m analysis', async () => {
    const dir = makeTempDir('oq-alerts-e2e-');
    const store = new ServerPriceAlertStore(path.join(dir, 'alerts.json'));
    const monitor = new BackgroundMonitorService(path.join(dir, 'monitor.json'));

    const sentSlackPayloads: Array<Record<string, unknown>> = [];
    const sentEmailPayloads: Array<Record<string, unknown>> = [];

    const mockFetch: typeof fetch = (async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url.includes('127.0.0.1:19991')) {
        sentSlackPayloads.push(body);
        return new Response('ok', { status: 200 });
      }
      if (url.includes('api.resend.com/emails')) {
        sentEmailPayloads.push(body);
        return new Response(JSON.stringify({ id: 'email-mock-1' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const env: NodeJS.ProcessEnv = {
      ALERT_SLACK_WEBHOOK_URL: 'http://127.0.0.1:19991/services/T000/B000/MOCKTOKEN',
      ALERT_EMAIL_API_KEY: 're_test_secret_key_never_leak',
      ALERT_EMAIL_FROM: 'alerts@openquant.local',
      ALERT_EMAIL_TO: 'trader@example.com',
      APP_URL: 'https://openquant.example.com',
    };

    store.updateUserChannelConfig('trader-a', {
      slackEnabled: true,
      emailEnabled: true,
      inAppEnabled: true,
      emailTo: 'trader@example.com',
    });

    const belowAlert = store.createAlert('trader-a', {
      symbol: 'PLTR/USDT:PERP',
      targetPrice: 177.88,
      condition: 'BELOW',
      currentPrice: 179.5,
      label: '美股开盘下穿观察位',
    });
    const aboveAlert = store.createAlert('trader-a', {
      symbol: 'META/USDT:PERP',
      targetPrice: 665.19,
      condition: 'ABOVE',
      currentPrice: 662.0,
      label: '突破回抽位',
    });

    const sockets: FakeWebSocket[] = [];
    const dispatcher = new AlertNotificationDispatcher(store, {
      env,
      fetchImpl: mockFetch,
      allowMockEndpointInTest: true,
    });

    const worker = new UsdmAlertWorker({
      mode: 'STANDALONE_DAEMON',
      store,
      dispatcher,
      monitor,
      heartbeatFilePath: path.join(dir, 'heartbeat.json'),
      env,
      wsFactory: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      fetchAnalysisKlines: async (contract, interval) => {
        const base = contract === 'PLTRUSDT' ? 178.0 : 665.0;
        if (interval === '1h') return makeMock1hCandles(base, 60);
        return makeMock5mCandles(base, contract === 'PLTRUSDT' ? 177.6 : 665.5, 12);
      },
    });

    worker.start();
    assert.equal(sockets.length, 1);
    assert.match(sockets[0].url, /metausdt@aggTrade/);
    assert.match(sockets[0].url, /pltrusdt@aggTrade/);
    sockets[0].emitOpen();

    const baseTimeMs = Date.UTC(2026, 6, 16, 14, 30, 0);

    // Tick 1: initial load prices on uncrossed side (no trigger)
    await worker.handleRawStreamMessage(
      JSON.stringify({
        stream: 'pltrusdt@aggTrade',
        data: { e: 'aggTrade', E: baseTimeMs, s: 'PLTRUSDT', p: '179.10', T: baseTimeMs },
      }),
      baseTimeMs + 50
    );
    await worker.handleRawStreamMessage(
      JSON.stringify({
        stream: 'metausdt@aggTrade',
        data: { e: 'aggTrade', E: baseTimeMs, s: 'METAUSDT', p: '663.50', T: baseTimeMs },
      }),
      baseTimeMs + 50
    );
    assert.equal(store.listEvents('trader-a').length, 0);

    // Tick 2: PLTR crosses BELOW 177.88 AND META crosses ABOVE 665.19
    const pltrEvents = await worker.handleRawStreamMessage(
      JSON.stringify({
        stream: 'pltrusdt@aggTrade',
        data: { e: 'aggTrade', E: baseTimeMs + 2000, s: 'PLTRUSDT', p: '177.80', T: baseTimeMs + 2000 },
      }),
      baseTimeMs + 2100
    );
    const metaEvents = await worker.handleRawStreamMessage(
      JSON.stringify({
        stream: 'metausdt@aggTrade',
        data: { e: 'aggTrade', E: baseTimeMs + 2500, s: 'METAUSDT', p: '665.30', T: baseTimeMs + 2500 },
      }),
      baseTimeMs + 2600
    );

    assert.equal(pltrEvents.length, 1);
    assert.equal(metaEvents.length, 1);

    await worker.flushPendingAnalysis();

    // Verify atomic one-shot status & persisted events with async analysis
    const pltrUpdated = store.getAlertForUser('trader-a', belowAlert.id);
    const metaUpdated = store.getAlertForUser('trader-a', aboveAlert.id);
    assert.equal(pltrUpdated?.status, 'TRIGGERED');
    assert.equal(metaUpdated?.status, 'TRIGGERED');

    const events = store.listEvents('trader-a');
    assert.equal(events.length, 2);
    const pltrEv = events.find((e) => e.contractSymbol === 'PLTRUSDT');
    assert.ok(pltrEv);
    assert.equal(pltrEv.triggerOrigin, 'REALTIME');
    assert.equal(pltrEv.priceType, 'LAST_PRICE');
    assert.ok(
      pltrEv.analysis?.status === 'VERIFIED' || pltrEv.analysis?.status === 'UNVERIFIED',
      `Unexpected analysis status: ${pltrEv.analysis?.status}`
    );
    assert.ok(typeof pltrEv.analysis?.timeframe1hPoc === 'number');

    // Verify mock Slack & Email received [OpenQuant Alert] prefix + structured JSON payload
    assert.equal(sentSlackPayloads.length, 2);
    assert.equal(sentEmailPayloads.length, 2);
    assert.match(String(sentSlackPayloads[0].text), /^\[OpenQuant Alert\]/);
    const slackBlocks = sentSlackPayloads[0].blocks as Array<{ elements?: Array<{ text?: string }> }>;
    const slackJsonBlockText = slackBlocks?.[1]?.elements?.[0]?.text ?? '';
    assert.match(slackJsonBlockText, /"contract_symbol":\s*"PLTRUSDT"/);
    assert.match(String(sentEmailPayloads[0].subject), /^\[OpenQuant Alert\]/);
    // Ensure secret API key is NEVER leaked into notification payloads
    assert.equal(JSON.stringify(sentSlackPayloads).includes('re_test_secret_key'), false);
    assert.equal(JSON.stringify(sentEmailPayloads).includes('re_test_secret_key'), false);

    // Health snapshot confirms strictly read-only worker & written heartbeat file
    const health = worker.getHealthSnapshot(baseTimeMs + 3000);
    assert.equal(health.tradingWriteCapability, false);
    assert.equal(health.running, true);
    assert.equal(fs.existsSync(path.join(dir, 'heartbeat.json')), true);

    worker.stop();
  });

  it('3. Deduplicates duplicate ticks and multi-replica workers, blocks initial-load already-crossed false firing, and supports rearm + cooldown', async () => {
    const dir = makeTempDir('oq-alerts-dedupe-');
    const storePath = path.join(dir, 'shared-alerts.json');
    const storeA = new ServerPriceAlertStore(storePath);
    const storeB = new ServerPriceAlertStore(storePath);

    // Alert 1: already crossed at initial load (target 118.98 BELOW, first tick is 118.50)
    const alreadyCrossed = storeA.createAlert('u1', {
      symbol: 'WMT/USDT:PERP',
      targetPrice: 118.98,
      condition: 'BELOW',
      currentPrice: 118.5,
    });
    // Alert 2: normal crossing tested across 2 replica workers
    const normalAlert = storeA.createAlert('u1', {
      symbol: 'ORCL/USDT:PERP',
      targetPrice: 111.92,
      condition: 'BELOW',
      currentPrice: 113.0,
    });
    // Alert 3: recurring (oneShot: false) with 60s cooldown
    const recurringAlert = storeA.createAlert('u1', {
      symbol: 'MU/USDT:PERP',
      targetPrice: 781.55,
      condition: 'BELOW',
      currentPrice: 785.0,
      oneShot: false,
      cooldownSec: 60,
    });

    storeB.reloadFromDisk();

    const workerA = new UsdmAlertWorker({
      store: storeA,
      dispatcher: new AlertNotificationDispatcher(storeA, { env: {} }),
      monitor: new BackgroundMonitorService(path.join(dir, 'mA.json')),
      heartbeatFilePath: path.join(dir, 'hbA.json'),
      env: {},
      enableAsyncAnalysis: false,
    });
    const workerB = new UsdmAlertWorker({
      store: storeB,
      dispatcher: new AlertNotificationDispatcher(storeB, { env: {} }),
      monitor: new BackgroundMonitorService(path.join(dir, 'mB.json')),
      heartbeatFilePath: path.join(dir, 'hbB.json'),
      env: {},
      enableAsyncAnalysis: false,
    });

    const t0 = Date.UTC(2026, 6, 16, 15, 0, 0);

    // WMT first tick already below 118.98 -> MUST mark ALREADY_CROSSED_AT_LOAD and NOT fire!
    const wmtRes = await workerA.processTick(
      {
        contractSymbol: 'WMTUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 118.4,
        exchangeEventTimeMs: t0,
        receivedAtMs: t0 + 10,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 10
    );
    assert.equal(wmtRes.length, 0);
    assert.equal(
      storeA.getAlertForUser('u1', alreadyCrossed.id)?.initialCrossedState,
      'ALREADY_CROSSED_AT_LOAD'
    );
    assert.equal(storeA.getAlertForUser('u1', alreadyCrossed.id)?.status, 'ACTIVE');

    // ORCL: both workers see prev=112.5 then duplicate cross tick=111.80 -> ONLY 1 event total!
    for (const w of [workerA, workerB]) {
      await w.processTick(
        {
          contractSymbol: 'ORCLUSDT',
          market: 'BINANCE_USDM_PERP',
          priceType: 'LAST_PRICE',
          price: 112.5,
          exchangeEventTimeMs: t0,
          receivedAtMs: t0 + 10,
          source: 'BINANCE_USDM_WS',
        },
        t0 + 10
      );
    }

    const evA = await workerA.processTick(
      {
        contractSymbol: 'ORCLUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 111.8,
        exchangeEventTimeMs: t0 + 1000,
        receivedAtMs: t0 + 1020,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 1020
    );
    // Worker B reloads shared state & receives the exact same tick
    storeB.reloadFromDisk();
    const evB = await workerB.processTick(
      {
        contractSymbol: 'ORCLUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 111.8,
        exchangeEventTimeMs: t0 + 1000,
        receivedAtMs: t0 + 1030,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 1030
    );
    assert.equal(evA.length, 1);
    assert.equal(evB.length, 0);
    assert.equal(storeA.listEvents('u1').filter((e) => e.alertId === normalAlert.id).length, 1);

    // Rearm ORCL alert and verify it can cleanly trigger a second time when crossed again
    const rearmed = storeA.updateAlert('u1', normalAlert.id, { rearm: true, currentPrice: 112.6 });
    assert.ok(rearmed);
    assert.equal(rearmed.status, 'ACTIVE');
    assert.equal(rearmed.rearmCount, 1);
    await workerA.processTick(
      {
        contractSymbol: 'ORCLUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 112.6,
        exchangeEventTimeMs: t0 + 5000,
        receivedAtMs: t0 + 5010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 5010
    );
    const evRearmed = await workerA.processTick(
      {
        contractSymbol: 'ORCLUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 111.7,
        exchangeEventTimeMs: t0 + 6000,
        receivedAtMs: t0 + 6010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 6010
    );
    assert.equal(evRearmed.length, 1);

    // Cooldown test on recurring MU alert (60s cooldown)
    await workerA.processTick(
      {
        contractSymbol: 'MUUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 784.0,
        exchangeEventTimeMs: t0,
        receivedAtMs: t0 + 10,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 10
    );
    const mu1 = await workerA.processTick(
      {
        contractSymbol: 'MUUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 781.0,
        exchangeEventTimeMs: t0 + 1000,
        receivedAtMs: t0 + 1010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 1010
    );
    assert.equal(mu1.length, 1);
    assert.equal(storeA.getAlertForUser('u1', recurringAlert.id)?.status, 'ACTIVE');

    // Rebound then cross again within 15s (< 60s cooldown) -> suppressed
    await workerA.processTick(
      {
        contractSymbol: 'MUUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 783.0,
        exchangeEventTimeMs: t0 + 10_000,
        receivedAtMs: t0 + 10_010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 10_010
    );
    const muSuppressed = await workerA.processTick(
      {
        contractSymbol: 'MUUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 780.9,
        exchangeEventTimeMs: t0 + 15_000,
        receivedAtMs: t0 + 15_010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 15_010
    );
    assert.equal(muSuppressed.length, 0);

    // After 65s (> 60s cooldown), rebound & cross again -> fires!
    await workerA.processTick(
      {
        contractSymbol: 'MUUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 782.5,
        exchangeEventTimeMs: t0 + 62_000,
        receivedAtMs: t0 + 62_010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 62_010
    );
    const mu2 = await workerA.processTick(
      {
        contractSymbol: 'MUUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 781.2,
        exchangeEventTimeMs: t0 + 66_000,
        receivedAtMs: t0 + 66_010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 66_010
    );
    assert.equal(mu2.length, 1);
  });

  it('4. CLOSE_5M_CONFIRM arms on touch without immediate firing and fires only upon closed 5m kline with accurate reclaimed flag', async () => {
    const dir = makeTempDir('oq-alerts-5m-');
    const store = new ServerPriceAlertStore(path.join(dir, 'alerts.json'));
    const worker = new UsdmAlertWorker({
      store,
      dispatcher: new AlertNotificationDispatcher(store, { env: {} }),
      monitor: new BackgroundMonitorService(path.join(dir, 'm.json')),
      heartbeatFilePath: path.join(dir, 'hb.json'),
      env: {},
      enableAsyncAnalysis: false,
    });

    const alert = store.createAlert('u1', {
      symbol: 'PANW/USDT:PERP',
      targetPrice: 442.81,
      condition: 'BELOW',
      currentPrice: 445.0,
      confirmMode: 'CLOSE_5M_CONFIRM',
    });

    const t0 = Date.UTC(2026, 6, 16, 15, 0, 0);
    await worker.processTick(
      {
        contractSymbol: 'PANWUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 444.2,
        exchangeEventTimeMs: t0,
        receivedAtMs: t0 + 10,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 10
    );

    // Touch below 442.81 -> arms only, does NOT fire yet
    const touchEvents = await worker.processTick(
      {
        contractSymbol: 'PANWUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 442.5,
        exchangeEventTimeMs: t0 + 2000,
        receivedAtMs: t0 + 2010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 2010
    );
    assert.equal(touchEvents.length, 0);
    const armedAlert = store.getAlertForUser('u1', alert.id);
    assert.equal(armedAlert?.status, 'ACTIVE');
    assert.ok(armedAlert?.armedAt);

    // Closed 5m candle closes back ABOVE 442.81 (443.10) -> triggers with reclaimed = true!
    const confirmEvents = await worker.processClosed5mCandle(
      'PANWUSDT',
      {
        time: Math.floor(t0 / 1000),
        open: 444.0,
        high: 444.1,
        low: 442.4,
        close: 443.1,
        volume: 850,
      },
      t0 + 300_000,
      t0 + 300_050
    );
    assert.equal(confirmEvents.length, 1);
    assert.equal(confirmEvents[0].reclaimed, true);
    assert.equal(store.getAlertForUser('u1', alert.id)?.status, 'TRIGGERED');
  });

  it('5. Restart recovery restores active & triggered alerts and pending outbox from disk without re-firing already-triggered alerts', async () => {
    const dir = makeTempDir('oq-alerts-restart-');
    const storePath = path.join(dir, 'alerts.json');

    const store1 = new ServerPriceAlertStore(storePath);
    const a1 = store1.createAlert('u1', {
      symbol: 'PLTR/USDT:PERP',
      targetPrice: 177.88,
      condition: 'BELOW',
      currentPrice: 180.0,
    });
    const a2 = store1.createAlert('u1', {
      symbol: 'META/USDT:PERP',
      targetPrice: 665.19,
      condition: 'BELOW',
      currentPrice: 670.0,
    });

    const worker1 = new UsdmAlertWorker({
      store: store1,
      dispatcher: new AlertNotificationDispatcher(store1, { env: {} }),
      monitor: new BackgroundMonitorService(path.join(dir, 'm1.json')),
      heartbeatFilePath: path.join(dir, 'hb1.json'),
      env: {},
      enableAsyncAnalysis: false,
    });

    const t0 = Date.UTC(2026, 6, 16, 15, 0, 0);
    await worker1.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 179.0,
        exchangeEventTimeMs: t0,
        receivedAtMs: t0 + 10,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 10
    );
    await worker1.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 177.5,
        exchangeEventTimeMs: t0 + 1000,
        receivedAtMs: t0 + 1010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 1010
    );
    assert.equal(store1.getAlertForUser('u1', a1.id)?.status, 'TRIGGERED');

    // Simulate process restart: brand-new store & worker loaded from same disk path
    const store2 = new ServerPriceAlertStore(storePath);
    const worker2 = new UsdmAlertWorker({
      store: store2,
      dispatcher: new AlertNotificationDispatcher(store2, { env: {} }),
      monitor: new BackgroundMonitorService(path.join(dir, 'm2.json')),
      heartbeatFilePath: path.join(dir, 'hb2.json'),
      env: {},
      enableAsyncAnalysis: false,
    });

    assert.equal(store2.getAlertForUser('u1', a1.id)?.status, 'TRIGGERED');
    assert.equal(store2.getAlertForUser('u1', a2.id)?.status, 'ACTIVE');
    assert.deepEqual(worker2.getWatchedContracts(), ['METAUSDT']);

    // Feeding PLTR cross tick again after restart MUST NOT re-fire already-triggered a1
    const replay = await worker2.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 177.1,
        exchangeEventTimeMs: t0 + 2000,
        receivedAtMs: t0 + 2010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 2010
    );
    assert.equal(replay.length, 0);
    assert.equal(store2.listEvents('u1').length, 1);
  });

  it('6. Disconnect emits degraded alert; reconnect backfills gap via same-source 1m klines (BACKFILL_DELAYED) or marks UNKNOWN_UNVERIFIED on backfill failure', async () => {
    const dir = makeTempDir('oq-alerts-backfill-');
    const store = new ServerPriceAlertStore(path.join(dir, 'alerts.json'));
    const monitor = new BackgroundMonitorService(path.join(dir, 'monitor.json'));

    store.createAlert('u1', {
      symbol: 'PLTR/USDT:PERP',
      targetPrice: 177.88,
      condition: 'BELOW',
      currentPrice: 179.0,
    });
    store.createAlert('u1', {
      symbol: 'META/USDT:PERP',
      targetPrice: 665.19,
      condition: 'BELOW',
      currentPrice: 670.0,
    });

    const t0 = Date.UTC(2026, 6, 16, 15, 0, 0);
    const worker = new UsdmAlertWorker({
      store,
      dispatcher: new AlertNotificationDispatcher(store, { env: {} }),
      monitor,
      heartbeatFilePath: path.join(dir, 'hb.json'),
      env: {},
      enableAsyncAnalysis: false,
      fetchBackfillKlines: async (contract) => {
        if (contract === 'PLTRUSDT') {
          return [
            {
              time: Math.floor((t0 + 60_000) / 1000),
              open: 178.9,
              high: 179.0,
              low: 177.6,
              close: 177.9,
              volume: 1200,
            },
          ];
        }
        // META backfill unavailable -> must mark UNKNOWN_UNVERIFIED
        return null;
      },
    });

    // Establish initial good prices before outage
    await worker.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 179.0,
        exchangeEventTimeMs: t0,
        receivedAtMs: t0 + 10,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 10
    );
    await worker.processTick(
      {
        contractSymbol: 'METAUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 670.0,
        exchangeEventTimeMs: t0,
        receivedAtMs: t0 + 10,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 10
    );

    // Stream disconnects
    worker.handleStreamDisconnect(['PLTRUSDT', 'METAUSDT'], 'WebSocket 断流', t0 + 10_000);
    assert.ok(
      monitor
        .getStatus()
        .recentAlerts.some(
          (a) => a.category === 'DATA_DISCONNECT' && (a.title.includes('重连') || a.detail.includes('断流'))
        )
    );

    // Reconnects 120s later -> backfill runs
    const backfill = await worker.backfillAfterDisconnect(['PLTRUSDT', 'METAUSDT'], t0 + 120_000);
    assert.equal(backfill.backfilledEvents.length, 1);
    assert.equal(backfill.backfilledEvents[0].contractSymbol, 'PLTRUSDT');
    assert.equal(backfill.backfilledEvents[0].triggerOrigin, 'BACKFILL_DELAYED');
    assert.equal(backfill.backfilledEvents[0].dataQuality, 'LIVE');
    assert.deepEqual(backfill.unverifiedContracts, ['METAUSDT']);

    const health = worker.getHealthSnapshot(t0 + 120_100);
    const metaFeed = health.contracts['METAUSDT'];
    assert.equal(metaFeed?.dataQuality, 'UNKNOWN_UNVERIFIED');
  });

  it('7. Strictly rejects US cash equities, spot symbols, wrong contract, 24h high/low, wrong priceType, stale ticks, and out-of-order ticks', async () => {
    // Contract resolver rejects US stocks & Spot pairs
    assert.equal(resolveBinanceUsdmContract('PLTR.US').valid, false);
    assert.equal(resolveBinanceUsdmContract('BTC/USDT').valid, false);
    assert.equal(resolveBinanceUsdmContract('PLTR/USDT:PERP').valid, true);
    assert.equal(resolveBinanceUsdmContract('PLTR/USDT:PERP').contractSymbol, 'PLTRUSDT');

    const dir = makeTempDir('oq-alerts-reject-');
    const store = new ServerPriceAlertStore(path.join(dir, 'alerts.json'));
    const monitor = new BackgroundMonitorService(path.join(dir, 'monitor.json'));

    const alert = store.createAlert('u1', {
      symbol: 'PLTR/USDT:PERP',
      targetPrice: 177.88,
      condition: 'BELOW',
      currentPrice: 180.0,
    });

    const t0 = Date.UTC(2026, 6, 16, 15, 0, 0);

    // Direct tick validator rejects wrong contract, spot market, 24h HL, wrong priceType
    assert.equal(
      validateTickForAlert({
        alert,
        tick: {
          contractSymbol: 'METAUSDT',
          market: 'BINANCE_USDM_PERP',
          priceType: 'LAST_PRICE',
          price: 170.0,
          exchangeEventTimeMs: t0,
          receivedAtMs: t0,
          source: 'BINANCE_USDM_WS',
        },
        lastAcceptedEventTimeMs: null,
        nowMs: t0,
      }).accepted,
      false
    );
    assert.equal(
      validateTickForAlert({
        alert,
        tick: {
          contractSymbol: 'PLTRUSDT',
          market: 'SPOT',
          priceType: 'LAST_PRICE',
          price: 170.0,
          exchangeEventTimeMs: t0,
          receivedAtMs: t0,
          source: 'BINANCE_USDM_WS',
        },
        lastAcceptedEventTimeMs: null,
        nowMs: t0,
      }).accepted,
      false
    );
    assert.equal(
      validateTickForAlert({
        alert,
        tick: {
          contractSymbol: 'PLTRUSDT',
          market: 'BINANCE_USDM_PERP',
          priceType: 'LAST_PRICE',
          price: 170.0,
          exchangeEventTimeMs: t0,
          receivedAtMs: t0,
          source: 'BINANCE_USDM_WS',
          is24hHighLow: true,
        },
        lastAcceptedEventTimeMs: null,
        nowMs: t0,
      }).accepted,
      false
    );
    assert.equal(
      validateTickForAlert({
        alert,
        tick: {
          contractSymbol: 'PLTRUSDT',
          market: 'BINANCE_USDM_PERP',
          priceType: 'MARK_PRICE',
          price: 170.0,
          exchangeEventTimeMs: t0,
          receivedAtMs: t0,
          source: 'BINANCE_USDM_WS',
        },
        lastAcceptedEventTimeMs: null,
        nowMs: t0,
      }).accepted,
      false
    );

    const worker = new UsdmAlertWorker({
      store,
      dispatcher: new AlertNotificationDispatcher(store, { env: {} }),
      monitor,
      heartbeatFilePath: path.join(dir, 'hb.json'),
      env: {},
      maxStaleMs: 10_000,
      enableAsyncAnalysis: false,
    });

    // Seed valid tick at t0
    await worker.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 179.0,
        exchangeEventTimeMs: t0,
        receivedAtMs: t0 + 10,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 10
    );

    // Out-of-order tick (t0 - 5000 < t0) below threshold -> rejected & degraded
    const ooo = await worker.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 176.0,
        exchangeEventTimeMs: t0 - 5000,
        receivedAtMs: t0 + 50,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 50
    );
    assert.equal(ooo.length, 0);

    // Stale tick (25s old > maxStaleMs 10s) below threshold -> rejected & degraded
    const stale = await worker.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 176.0,
        exchangeEventTimeMs: t0 + 1000,
        receivedAtMs: t0 + 26_000,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 26_000
    );
    assert.equal(stale.length, 0);
    assert.equal(store.getAlertForUser('u1', alert.id)?.status, 'ACTIVE');
    assert.ok(monitor.getStatus().recentAlerts.length >= 2);
  });

  it('8. Handles US Eastern DST (EST winter vs EDT summer), cross-midnight Beijing time display, and alert expiry', async () => {
    // Winter EST (UTC-5): 2026-01-15 15:00 UTC = 10:00 ET (US Regular Open) = 23:00 Beijing
    const winterRegularMs = Date.UTC(2026, 0, 15, 15, 0, 0);
    assert.equal(isWithinUsTradingSession(winterRegularMs, 'US_REGULAR'), true);
    assert.match(formatUsEasternTime(winterRegularMs), /10:00:00/);
    assert.match(formatBeijingTime(winterRegularMs), /2026-01-15 23:00:00/);

    // Summer EDT (UTC-4): 2026-07-15 13:35 UTC = 09:35 ET (US Regular Open) = 21:35 Beijing
    const summerRegularMs = Date.UTC(2026, 6, 15, 13, 35, 0);
    assert.equal(isWithinUsTradingSession(summerRegularMs, 'US_REGULAR'), true);
    assert.match(formatUsEasternTime(summerRegularMs), /09:35:00/);
    assert.match(formatBeijingTime(summerRegularMs), /2026-07-15 21:35:00/);

    // Cross-midnight in Beijing: 2026-07-15 19:30 UTC = 15:30 ET (same US day), 2026-07-16 03:30 Beijing (next day!)
    const crossMidnightMs = Date.UTC(2026, 6, 15, 19, 30, 0);
    assert.equal(isWithinUsTradingSession(crossMidnightMs, 'US_REGULAR'), true);
    assert.match(formatBeijingTime(crossMidnightMs), /2026-07-16 03:30:00/);

    // Weekend closed for US_REGULAR, open for ALL_24X7
    const saturdayMs = Date.UTC(2026, 6, 18, 15, 0, 0);
    assert.equal(isWithinUsTradingSession(saturdayMs, 'US_REGULAR'), false);
    assert.equal(isWithinUsTradingSession(saturdayMs, 'ALL_24X7'), true);

    // Next US market close helper returns future timestamp at 16:00 ET
    const nextCloseSec = computeNextUsMarketCloseEpochSec(summerRegularMs);
    assert.ok(nextCloseSec * 1000 > summerRegularMs);
    assert.match(formatUsEasternTime(nextCloseSec * 1000), /16:00:00/);

    // Expiry enforcement in worker
    const dir = makeTempDir('oq-alerts-expiry-');
    const store = new ServerPriceAlertStore(path.join(dir, 'alerts.json'));
    const expAlert = store.createAlert('u1', {
      symbol: 'PLTR/USDT:PERP',
      targetPrice: 177.88,
      condition: 'BELOW',
      currentPrice: 180.0,
      expiresAt: Math.floor(summerRegularMs / 1000) + 10,
      nowSec: Math.floor(summerRegularMs / 1000),
    });

    const worker = new UsdmAlertWorker({
      store,
      dispatcher: new AlertNotificationDispatcher(store, { env: {} }),
      monitor: new BackgroundMonitorService(path.join(dir, 'm.json')),
      heartbeatFilePath: path.join(dir, 'hb.json'),
      env: {},
      enableAsyncAnalysis: false,
    });

    await worker.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 179.0,
        exchangeEventTimeMs: summerRegularMs,
        receivedAtMs: summerRegularMs + 10,
        source: 'BINANCE_USDM_WS',
      },
      summerRegularMs + 10
    );

    // Cross happens AFTER expiry (+20s) -> must mark EXPIRED and NOT trigger
    const afterExpiry = await worker.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 177.0,
        exchangeEventTimeMs: summerRegularMs + 20_000,
        receivedAtMs: summerRegularMs + 20_010,
        source: 'BINANCE_USDM_WS',
      },
      summerRegularMs + 20_010
    );
    assert.equal(afterExpiry.length, 0);
    assert.equal(store.getAlertForUser('u1', expAlert.id)?.status, 'EXPIRED');
  });

  it('9. Notification security & reliability: unconfigured reports 未接通外部推送, rejects untrusted/SSRF URLs, and performs bounded retries on transient failures', async () => {
    const dir = makeTempDir('oq-alerts-notify-');
    const store = new ServerPriceAlertStore(path.join(dir, 'alerts.json'));

    // Untrusted / private / metadata / non-HTTPS URLs must be rejected
    assert.equal(validateTrustedSlackWebhookUrl('http://169.254.169.254/latest/meta-data/').valid, false);
    assert.equal(validateTrustedSlackWebhookUrl('http://127.0.0.1:8080/services/T1/B1/X1').valid, false);
    assert.equal(validateTrustedSlackWebhookUrl('https://evil.example.com/services/T1/B1/X1').valid, false);
    assert.equal(
      validateTrustedSlackWebhookUrl('https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXX').valid,
      true
    );

    // Unconfigured env must explicitly report 未接通外部推送 and skip cleanly
    const unconfiguredDispatcher = new AlertNotificationDispatcher(store, { env: {} });
    const status = unconfiguredDispatcher.getRuntimeStatus('u1');
    assert.equal(status.externalPushConfigured, false);
    assert.match(status.statusBanner, /未接通外部推送/);

    // Transient failure -> RETRYING -> succeeds on attempt 2
    let callCount = 0;
    const flakyFetch: typeof fetch = (async () => {
      callCount++;
      if (callCount === 1) {
        return new Response('temporary outage', { status: 503 });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    store.updateUserChannelConfig('u1', {
      slackEnabled: true,
      emailEnabled: false,
      inAppEnabled: true,
    });

    const retryDispatcher = new AlertNotificationDispatcher(store, {
      env: {
        ALERT_SLACK_WEBHOOK_URL: 'http://127.0.0.1:19992/services/T1/B1/MOCK',
      },
      fetchImpl: flakyFetch,
      allowMockEndpointInTest: true,
    });

    const t0 = Date.UTC(2026, 6, 16, 15, 0, 0);
    const testResult = await retryDispatcher.sendTestNotification('u1', t0);
    const slackItem1 = testResult.deliveries.find((d) => d.channel === 'SLACK');
    assert.equal(slackItem1?.status, 'RETRYING');
    assert.equal(slackItem1?.attempts, 1);

    // Process due outbox after backoff -> succeeds on attempt 2!
    const retried = await retryDispatcher.processDueOutbox(t0 + 10_000);
    const slackItem2 = retried.find((d) => d.outboxId === slackItem1?.outboxId);
    assert.equal(slackItem2?.status, 'SENT');
    assert.equal(slackItem2?.attempts, 2);
  });

  it('10. Strictly isolates alerts, events, and outbox across different users', async () => {
    const dir = makeTempDir('oq-alerts-isolation-');
    const store = new ServerPriceAlertStore(path.join(dir, 'alerts.json'));
    const dispatcher = new AlertNotificationDispatcher(store, { env: {} });

    const aliceAlert = store.createAlert('alice', {
      symbol: 'PLTR/USDT:PERP',
      targetPrice: 177.88,
      condition: 'BELOW',
      currentPrice: 180.0,
    });
    const bobAlert = store.createAlert('bob', {
      symbol: 'META/USDT:PERP',
      targetPrice: 665.19,
      condition: 'BELOW',
      currentPrice: 670.0,
    });

    await dispatcher.sendTestNotification('alice');
    await dispatcher.sendTestNotification('bob');

    assert.equal(store.listAlerts('alice').length, 1);
    assert.equal(store.listAlerts('alice')[0].id, aliceAlert.id);
    assert.equal(store.listAlerts('bob').length, 1);
    assert.equal(store.listAlerts('bob')[0].id, bobAlert.id);

    // Cross-user read, patch, and delete must all fail
    assert.equal(store.getAlertForUser('alice', bobAlert.id), null);
    assert.equal(store.deleteAlert('alice', bobAlert.id), false);
    assert.equal(store.updateAlert('alice', bobAlert.id, { enabled: false }), null);
    assert.equal(store.listEvents('alice').every((e) => e.userId === 'alice'), true);
    assert.equal(store.listOutbox('bob').every((o) => o.userId === 'bob'), true);
  });

  it('11. Enforces strict read-only trading isolation: alert/worker/notification modules NEVER import liveExecution or hold write capability', () => {
    const readOnlyFiles = [
      'src/quant/alertTimeAndRules.ts',
      'src/server/priceAlertStore.ts',
      'src/server/alertNotificationDispatcher.ts',
      'src/server/alertAnalysisEnricher.ts',
      'src/server/usdmAlertWorker.ts',
      'src/server/alertWorkerEntry.ts',
    ];
    for (const rel of readOnlyFiles) {
      const source = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(
        /liveExecution|executeLiveOrder|cancelLiveOrder|attachProtection|unlockLive/i.test(source),
        false,
        `${rel} must NEVER reference live trading execution modules or order write functions`
      );
    }

    const dir = makeTempDir('oq-alerts-ro-');
    const worker = new UsdmAlertWorker({
      store: new ServerPriceAlertStore(path.join(dir, 'alerts.json')),
      dispatcher: new AlertNotificationDispatcher(
        new ServerPriceAlertStore(path.join(dir, 'alerts.json')),
        { env: {} }
      ),
      monitor: new BackgroundMonitorService(path.join(dir, 'm.json')),
      heartbeatFilePath: path.join(dir, 'hb.json'),
      env: {},
    });
    assert.equal(worker.getHealthSnapshot().tradingWriteCapability, false);
  });

  it('12. Async technical analysis deducts round-trip fees+slippage, marks insufficient data UNVERIFIED without fabricating 3R, and never blocks fact dispatch if analyzer throws', async () => {
    // Fee + slippage Net R check (must be strictly less than gross R and never shrink SL)
    const netRRes = computeNetRAfterCosts({
      entryPrice: 100,
      targetPrice: 103,
      stopLossPrice: 99,
      feeBpsRoundTrip: 10,
      slippageBpsRoundTrip: 6,
    });
    assert.ok(netRRes.netR !== null);
    // Gross R = (103-100)/(100-99) = 3.0; deducting 16bps on both entry/exit gives (3 - 0.16) / (1 + 0.16) = 2.45
    assert.ok(
      netRRes.netR >= 2.4 && netRRes.netR <= 2.5,
      `Expected netR after 16bps two-sided cost to be ~2.45, got ${netRRes.netR}`
    );

    const dir = makeTempDir('oq-alerts-analysis-');
    const store = new ServerPriceAlertStore(path.join(dir, 'alerts.json'));
    const dispatcher = new AlertNotificationDispatcher(store, { env: {} });
    const { event } = await dispatcher.sendTestNotification('u1');

    // Insufficient candles -> explicitly UNVERIFIED
    const insufficient = await computeAsyncAlertAnalysis({
      event,
      fetchKlines: async () => [],
    });
    assert.equal(insufficient.status, 'UNVERIFIED');
    assert.equal(insufficient.netR, null);

    // Throwing analyzer inside worker must NEVER block immediate fact outbox dispatch!
    let mockSlackDelivered = 0;
    store.updateUserChannelConfig('u1', {
      slackEnabled: true,
      emailEnabled: false,
      inAppEnabled: true,
    });
    const alert = store.createAlert('u1', {
      symbol: 'PLTR/USDT:PERP',
      targetPrice: 177.88,
      condition: 'BELOW',
      currentPrice: 180.0,
    });
    const worker = new UsdmAlertWorker({
      store,
      dispatcher: new AlertNotificationDispatcher(store, {
        env: { ALERT_SLACK_WEBHOOK_URL: 'http://127.0.0.1:19993/services/T1/B1/MOCK' },
        fetchImpl: (async () => {
          mockSlackDelivered++;
          return new Response('ok', { status: 200 });
        }) as typeof fetch,
        allowMockEndpointInTest: true,
      }),
      monitor: new BackgroundMonitorService(path.join(dir, 'm.json')),
      heartbeatFilePath: path.join(dir, 'hb.json'),
      env: {},
      fetchAnalysisKlines: async () => {
        throw new Error('simulated klines upstream failure');
      },
    });

    const t0 = Date.UTC(2026, 6, 16, 15, 0, 0);
    await worker.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 179.0,
        exchangeEventTimeMs: t0,
        receivedAtMs: t0 + 10,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 10
    );
    const fired = await worker.processTick(
      {
        contractSymbol: 'PLTRUSDT',
        market: 'BINANCE_USDM_PERP',
        priceType: 'LAST_PRICE',
        price: 177.5,
        exchangeEventTimeMs: t0 + 1000,
        receivedAtMs: t0 + 1010,
        source: 'BINANCE_USDM_WS',
      },
      t0 + 1010
    );
    assert.equal(fired.length, 1);
    assert.equal(mockSlackDelivered, 1, 'Fact notification must succeed even when async analyzer fails');
    await worker.flushPendingAnalysis();
    const updatedEv = store.listEvents('u1').find((e) => e.alertId === alert.id);
    assert.equal(updatedEv?.analysis?.status, 'FAILED');
  });
});
