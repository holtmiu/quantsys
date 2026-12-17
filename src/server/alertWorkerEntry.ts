import 'dotenv/config';
import http from 'node:http';
import { globalBackgroundMonitor } from './backgroundMonitor.ts';
import { globalServerPriceAlertStore } from './priceAlertStore.ts';
import { AlertNotificationDispatcher } from './alertNotificationDispatcher.ts';
import { UsdmAlertWorker } from './usdmAlertWorker.ts';

/**
 * Standalone Always-On Binance USDⓈ-M Alert Worker Entrypoint.
 * Run independently of Vite/browser via: `npm run worker:alerts`
 * Strictly READ-ONLY relative to exchange trading (zero order/cancel/position-modify capabilities).
 */
const healthPort = Number(process.env.ALERT_WORKER_HEALTH_PORT ?? 3001);
const healthHost = process.env.ALERT_WORKER_HEALTH_HOST ?? '127.0.0.1';

const dispatcher = new AlertNotificationDispatcher(globalServerPriceAlertStore, {
  env: process.env,
});

const worker = new UsdmAlertWorker({
  mode: 'STANDALONE_DAEMON',
  store: globalServerPriceAlertStore,
  dispatcher,
  monitor: globalBackgroundMonitor,
  env: process.env,
});

globalBackgroundMonitor.start();
worker.start();

const healthServer = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/health' || req.url === '/api/worker/health')) {
    const snapshot = worker.getHealthSnapshot();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify(
        {
          ok: true,
          worker: snapshot,
          monitor: globalBackgroundMonitor.getStatus(),
        },
        null,
        2
      )
    );
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
});

healthServer.listen(healthPort, healthHost, () => {
  console.log(
    `[OpenQuant Alert Worker] Standalone USDⓈ-M daemon started (pid=${process.pid}, health=http://${healthHost}:${healthPort}/health, tradingWriteCapability=false)`
  );
});

function shutdown(signal: string): void {
  console.log(`[OpenQuant Alert Worker] Received ${signal}, shutting down cleanly...`);
  worker.stop();
  globalBackgroundMonitor.stop();
  healthServer.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
