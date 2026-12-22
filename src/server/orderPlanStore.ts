import fs from 'node:fs';
import path from 'node:path';
import type { OrderExecuteResponse, OrderPlanRecord } from '../quant/types.ts';

const MAX_PLANS = 300;
const MAX_IDEMPOTENCY_RECORDS = 500;
const IDEMPOTENCY_TTL_SEC = 24 * 60 * 60;

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), '.quantdesk-data');
const DEFAULT_PLANS_FILE = path.resolve(DEFAULT_DATA_DIR, 'order-plans.json');

interface IdempotencyEntry {
  key: string;
  createdAt: number;
  response: OrderExecuteResponse;
}

interface PersistedOrderPlanStore {
  version: 1;
  updatedAt: number;
  plans: OrderPlanRecord[];
  idempotency: IdempotencyEntry[];
}

// In-flight submission mutex keyed by idempotencyKey / clientOrderId to block concurrent race duplicates
const inFlightOrderRequests = new Map<string, Promise<OrderExecuteResponse>>();

// Protection module circuit breaker state (resets automatically when a protective order succeeds)
interface ProtectionBreakerState {
  healthy: boolean;
  consecutiveEndpointFailures: number;
  lastErrorCode?: string | number;
  lastHttpStatus?: number;
  lastErrorMessage?: string;
  lastFailureAt?: number;
  lastSuccessAt?: number;
}

const protectionBreaker: ProtectionBreakerState = {
  healthy: true,
  consecutiveEndpointFailures: 0,
};

export function getProtectionModuleHealth(): {
  healthy: boolean;
  consecutiveEndpointFailures: number;
  reason?: string;
  lastErrorCode?: string | number;
  lastHttpStatus?: number;
  lastFailureAt?: number;
  lastSuccessAt?: number;
} {
  return {
    healthy: protectionBreaker.healthy,
    consecutiveEndpointFailures: protectionBreaker.consecutiveEndpointFailures,
    reason: protectionBreaker.healthy
      ? undefined
      : protectionBreaker.lastErrorMessage ||
        '保护单模块近期出现接口故障（如 HTTP 404 / -4120），已默认阻止依赖自动保护的新杠杆开仓（仍允许正常减仓与平仓）。',
    lastErrorCode: protectionBreaker.lastErrorCode,
    lastHttpStatus: protectionBreaker.lastHttpStatus,
    lastFailureAt: protectionBreaker.lastFailureAt,
    lastSuccessAt: protectionBreaker.lastSuccessAt,
  };
}

export function recordProtectionOutcome(params: {
  ok: boolean;
  isEndpointOutage?: boolean;
  httpStatus?: number;
  errorCode?: string | number;
  errorMessage?: string;
}): void {
  const nowSec = Math.floor(Date.now() / 1000);
  if (params.ok) {
    protectionBreaker.healthy = true;
    protectionBreaker.consecutiveEndpointFailures = 0;
    protectionBreaker.lastSuccessAt = nowSec;
    protectionBreaker.lastErrorMessage = undefined;
    protectionBreaker.lastErrorCode = undefined;
    protectionBreaker.lastHttpStatus = undefined;
    return;
  }
  if (params.isEndpointOutage) {
    protectionBreaker.consecutiveEndpointFailures += 1;
    protectionBreaker.healthy = false;
    protectionBreaker.lastHttpStatus = params.httpStatus;
    protectionBreaker.lastErrorCode = params.errorCode;
    protectionBreaker.lastErrorMessage =
      params.errorMessage || '条件保护单接口返回不可用错误，已触发保护熔断。';
    protectionBreaker.lastFailureAt = nowSec;
  }
}

export function resetProtectionModuleHealth(): void {
  protectionBreaker.healthy = true;
  protectionBreaker.consecutiveEndpointFailures = 0;
  protectionBreaker.lastErrorCode = undefined;
  protectionBreaker.lastHttpStatus = undefined;
  protectionBreaker.lastErrorMessage = undefined;
  protectionBreaker.lastFailureAt = undefined;
}

function resolveSafeStorePath(customFilePath?: string): string {
  if (!customFilePath) return DEFAULT_PLANS_FILE;
  const resolved = path.resolve(customFilePath);
  const allowedBase = path.resolve(process.cwd());
  const tmpBase = path.resolve('/tmp');
  if (
    !resolved.startsWith(allowedBase + path.sep) &&
    !resolved.startsWith(tmpBase + path.sep)
  ) {
    throw new Error('Order plan store path outside permitted workspace directory.');
  }
  return resolved;
}

function readStore(filePath: string): PersistedOrderPlanStore {
  try {
    if (!fs.existsSync(filePath)) {
      return {
        version: 1,
        updatedAt: Math.floor(Date.now() / 1000),
        plans: [],
        idempotency: [],
      };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedOrderPlanStore>;
    return {
      version: 1,
      updatedAt:
        typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Math.floor(Date.now() / 1000),
      plans: Array.isArray(parsed.plans) ? parsed.plans : [],
      idempotency: Array.isArray(parsed.idempotency) ? parsed.idempotency : [],
    };
  } catch {
    return {
      version: 1,
      updatedAt: Math.floor(Date.now() / 1000),
      plans: [],
      idempotency: [],
    };
  }
}

function writeStoreAtomic(filePath: string, data: PersistedOrderPlanStore): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function listOrderPlans(customFilePath?: string): OrderPlanRecord[] {
  const safePath = resolveSafeStorePath(customFilePath);
  const store = readStore(safePath);
  return [...store.plans].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getOrderPlanById(planId: string, customFilePath?: string): OrderPlanRecord | null {
  const safePath = resolveSafeStorePath(customFilePath);
  const store = readStore(safePath);
  return store.plans.find((p) => p.planId === planId) ?? null;
}

export function upsertOrderPlan(
  plan: OrderPlanRecord,
  customFilePath?: string
): OrderPlanRecord {
  const safePath = resolveSafeStorePath(customFilePath);
  const store = readStore(safePath);
  const nowSec = Math.floor(Date.now() / 1000);
  const idx = store.plans.findIndex((p) => p.planId === plan.planId);
  if (idx >= 0) {
    const existing = store.plans[idx];
    // Merge entry legs & protective legs without losing previously recorded legs of the same planId
    const mergedEntryLegs = [...existing.entryLegs];
    for (const leg of plan.entryLegs) {
      const legIdx = mergedEntryLegs.findIndex((l) => l.clientOrderId === leg.clientOrderId);
      if (legIdx >= 0) mergedEntryLegs[legIdx] = leg;
      else mergedEntryLegs.push(leg);
    }
    const mergedProtectiveLegs = [...existing.protectiveLegs];
    for (const pLeg of plan.protectiveLegs) {
      const pIdx = mergedProtectiveLegs.findIndex(
        (l) =>
          (pLeg.algoId && l.algoId === pLeg.algoId) ||
          l.clientAlgoId === pLeg.clientAlgoId
      );
      if (pIdx >= 0) mergedProtectiveLegs[pIdx] = pLeg;
      else mergedProtectiveLegs.push(pLeg);
    }
    store.plans[idx] = {
      ...existing,
      ...plan,
      entryLegs: mergedEntryLegs,
      protectiveLegs: mergedProtectiveLegs,
      createdAt: existing.createdAt,
      updatedAt: nowSec,
    };
  } else {
    store.plans.unshift({ ...plan, updatedAt: nowSec });
  }
  store.plans = store.plans.slice(0, MAX_PLANS);
  store.updatedAt = nowSec;
  writeStoreAtomic(safePath, store);
  return idx >= 0 ? store.plans[idx] : store.plans[0];
}

export function saveAllOrderPlans(
  plans: OrderPlanRecord[],
  customFilePath?: string
): void {
  const safePath = resolveSafeStorePath(customFilePath);
  const store = readStore(safePath);
  const nowSec = Math.floor(Date.now() / 1000);
  store.plans = plans.slice(0, MAX_PLANS);
  store.updatedAt = nowSec;
  writeStoreAtomic(safePath, store);
}

/**
 * Mark an existing order plan as exited via STOP_LOSS so the backend re-entry guard
 * blocks re-opening the same plan/idea until a new confirmed signal + fresh risk budget
 * verification are provided.
 */
export function markOrderPlanStoppedOut(params: {
  planId: string;
  stoppedOutAt?: number;
  note?: string;
  planStorePath?: string;
}): OrderPlanRecord | null {
  const safePath = resolveSafeStorePath(params.planStorePath);
  const store = readStore(safePath);
  const idx = store.plans.findIndex((p) => p.planId === params.planId);
  if (idx < 0) return null;
  const nowSec =
    typeof params.stoppedOutAt === 'number' && Number.isFinite(params.stoppedOutAt) && params.stoppedOutAt > 0
      ? Math.floor(params.stoppedOutAt)
      : Math.floor(Date.now() / 1000);
  const existing = store.plans[idx];
  const nextNotes = [
    ...(existing.reconcileNotes ?? []),
    params.note ?? `已触发止损离场（${new Date(nowSec * 1000).toISOString()}），同一思路须新信号并复核风险预算方可重开`,
  ].slice(-8);
  store.plans[idx] = {
    ...existing,
    lifecycleState: 'CLOSED',
    exitReason: 'STOP_LOSS',
    stoppedOutAt: nowSec,
    reconcileNotes: nextNotes,
    updatedAt: Math.max(existing.updatedAt, nowSec),
  };
  store.updatedAt = Math.max(store.updatedAt, nowSec);
  writeStoreAtomic(safePath, store);
  return store.plans[idx];
}

export function lookupIdempotentResponse(
  idempotencyKey: string,
  customFilePath?: string
): OrderExecuteResponse | null {
  const key = idempotencyKey.trim();
  if (!key) return null;
  const safePath = resolveSafeStorePath(customFilePath);
  const store = readStore(safePath);
  const nowSec = Math.floor(Date.now() / 1000);
  const hit = store.idempotency.find(
    (entry) => entry.key === key && nowSec - entry.createdAt <= IDEMPOTENCY_TTL_SEC
  );
  if (!hit) return null;
  return {
    ...hit.response,
    deduplicated: true,
  };
}

export function saveIdempotentResponse(
  idempotencyKey: string,
  response: OrderExecuteResponse,
  customFilePath?: string
): void {
  const key = idempotencyKey.trim();
  if (!key) return;
  const safePath = resolveSafeStorePath(customFilePath);
  const store = readStore(safePath);
  const nowSec = Math.floor(Date.now() / 1000);
  const filtered = store.idempotency.filter(
    (entry) => entry.key !== key && nowSec - entry.createdAt <= IDEMPOTENCY_TTL_SEC
  );
  filtered.unshift({ key, createdAt: nowSec, response });
  store.idempotency = filtered.slice(0, MAX_IDEMPOTENCY_RECORDS);
  store.updatedAt = nowSec;
  writeStoreAtomic(safePath, store);
}

/**
 * Coordinates in-flight + persistent idempotency so duplicate HTTP requests (retries,
 * double-clicks, React race submits) with the same key NEVER send extra exchange orders.
 */
export async function executeWithIdempotency(
  idempotencyKey: string | undefined,
  fn: () => Promise<OrderExecuteResponse>,
  customFilePath?: string
): Promise<OrderExecuteResponse> {
  const key = idempotencyKey?.trim();
  if (!key) {
    return fn();
  }

  const cached = lookupIdempotentResponse(key, customFilePath);
  if (cached) {
    return cached;
  }

  const existingInFlight = inFlightOrderRequests.get(key);
  if (existingInFlight) {
    const res = await existingInFlight;
    return { ...res, deduplicated: true };
  }

  const runPromise = (async () => {
    const res = await fn();
    // Persist idempotency for executed orders (and deduplicate cleanly on retries)
    if (res.executed || res.exchangeOrderId) {
      try {
        saveIdempotentResponse(key, res, customFilePath);
      } catch {
        // Non-blocking persistence error
      }
    }
    return res;
  })();

  inFlightOrderRequests.set(key, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightOrderRequests.delete(key);
  }
}
