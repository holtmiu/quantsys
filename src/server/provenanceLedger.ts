import fs from 'node:fs';
import path from 'node:path';
import { isValidCanonicalSymbol } from '../quant/marketGenerator.ts';
import { normalizeBaseAsset } from '../quant/provenance.ts';
import type {
  StrategyMode,
  Timeframe,
  TradeProvenanceStatus,
  TradeStrategyProvenance,
} from '../quant/types.ts';

const VALID_TIMEFRAMES = new Set<Timeframe>(['1m', '5m', '15m', '1h', '4h', '1d', '1w', '1M']);
const VALID_STRATEGY_MODES = new Set<StrategyMode>([
  'MA_ONLY',
  'ICT_PRICE_ACTION',
  'MA_ICT_CONFLUENCE',
  'SWING_VOL_TREND',
  'INTRADAY_ICT_SNIPER',
  'ORB_VWAP',
  'CONNORS_RSI2',
  'EWMAC_VOL_TARGET',
]);
const VALID_STATUSES = new Set<TradeProvenanceStatus>(['OPEN', 'ACTIVE', 'CLOSED', 'CANCELED']);

const MAX_LEDGER_RECORDS = 500;
const DEFAULT_DATA_DIR = path.resolve(process.cwd(), '.quantdesk-data');
const DEFAULT_LEDGER_FILE = path.resolve(DEFAULT_DATA_DIR, 'trade-provenance-ledger.json');

interface PersistedLedgerFile {
  version: 1;
  updatedAt: number;
  records: TradeStrategyProvenance[];
}

function resolveSafeLedgerPath(customFilePath?: string): string {
  if (!customFilePath) return DEFAULT_LEDGER_FILE;
  const resolved = path.resolve(customFilePath);
  const allowedBase = path.resolve(process.cwd());
  const tmpBase = path.resolve('/tmp');
  if (
    !resolved.startsWith(allowedBase + path.sep) &&
    !resolved.startsWith(tmpBase + path.sep)
  ) {
    throw new Error('Ledger file path outside permitted workspace directory.');
  }
  return resolved;
}

function sanitizeOptionalNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sanitizeOptionalPositiveNumber(value: unknown): number | null {
  const n = sanitizeOptionalNumber(value);
  return n !== null && n > 0 ? n : null;
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/[\u0000-\u001F\u007F]/g, '').slice(0, maxLen);
}

export function validateProvenanceInput(
  raw: unknown
): { ok: true; record: TradeStrategyProvenance } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '无效的账本记录格式。' };
  }
  const obj = raw as Record<string, unknown>;
  const symbol = sanitizeText(obj.symbol, 26).toUpperCase();
  if (!symbol || !isValidCanonicalSymbol(symbol)) {
    return { ok: false, error: '无效的交易标的代码。' };
  }

  const boundTimeframe = sanitizeText(obj.boundTimeframe, 4) as Timeframe;
  if (!VALID_TIMEFRAMES.has(boundTimeframe)) {
    return { ok: false, error: '无效的绑定周期。' };
  }

  const strategyMode = sanitizeText(obj.strategyMode, 32) as StrategyMode;
  if (!VALID_STRATEGY_MODES.has(strategyMode)) {
    return { ok: false, error: '无效的策略模式。' };
  }

  const plannedEntryPrice = sanitizeOptionalPositiveNumber(obj.plannedEntryPrice);
  const quantity = sanitizeOptionalPositiveNumber(obj.quantity);
  if (plannedEntryPrice === null || quantity === null) {
    return { ok: false, error: '计划入场价与数量必须大于 0。' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const rawStatus = sanitizeText(obj.status, 16) as TradeProvenanceStatus;
  const status: TradeProvenanceStatus = VALID_STATUSES.has(rawStatus) ? rawStatus : 'ACTIVE';
  const id =
    sanitizeText(obj.id, 64).replace(/[^A-Za-z0-9_-]/g, '') ||
    `PRV-${nowSec.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const clientOrderId = sanitizeText(obj.clientOrderId, 40).replace(/[^A-Za-z0-9_-]/g, '') || undefined;
  const exchangeOrderId = sanitizeText(obj.exchangeOrderId, 64).replace(/[^A-Za-z0-9_-]/g, '') || undefined;

  const rawSnap =
    obj.strategyParamsSnapshot && typeof obj.strategyParamsSnapshot === 'object'
      ? (obj.strategyParamsSnapshot as Record<string, unknown>)
      : {};
  const strategyParamsSnapshot = {
    strategyMode,
    fastPeriod: sanitizeOptionalPositiveNumber(rawSnap.fastPeriod) ?? undefined,
    slowPeriod: sanitizeOptionalPositiveNumber(rawSnap.slowPeriod) ?? undefined,
    maType: rawSnap.maType === 'SMA' ? ('SMA' as const) : ('EMA' as const),
    stopLossPct: sanitizeOptionalNumber(rawSnap.stopLossPct) ?? undefined,
    takeProfitPct: sanitizeOptionalNumber(rawSnap.takeProfitPct) ?? undefined,
    ictSwingLookback: sanitizeOptionalPositiveNumber(rawSnap.ictSwingLookback) ?? undefined,
    htfTrendFilterEnabled:
      typeof rawSnap.htfTrendFilterEnabled === 'boolean' ? rawSnap.htfTrendFilterEnabled : undefined,
  };

  const checklistSnapshot = Array.isArray(obj.checklistSnapshot)
    ? obj.checklistSnapshot
        .filter((x): x is string => typeof x === 'string')
        .map((x) => sanitizeText(x, 120))
        .filter(Boolean)
        .slice(0, 10)
    : undefined;

  const createdAtRaw = sanitizeOptionalPositiveNumber(obj.createdAt);
  const createdAt = createdAtRaw ? Math.floor(createdAtRaw) : nowSec;

  const record: TradeStrategyProvenance = {
    id,
    clientOrderId,
    exchangeOrderId,
    symbol,
    normalizedBaseAsset: normalizeBaseAsset(symbol),
    marketType: obj.marketType === 'FUTURES' ? 'FUTURES' : 'SPOT',
    positionSide: obj.positionSide === 'SHORT' ? 'SHORT' : 'LONG',
    executionMode: obj.executionMode === 'LIVE' ? 'LIVE' : 'PAPER',
    status,
    strategyMode,
    strategyName: sanitizeText(obj.strategyName, 80) || strategyMode,
    boundTimeframe,
    strategyParamsSnapshot,
    entryReasonSummary: sanitizeText(obj.entryReasonSummary, 240) || `${boundTimeframe} ${strategyMode}`,
    convictionScore: sanitizeOptionalNumber(obj.convictionScore),
    backtestWinRateAtEntry: sanitizeOptionalNumber(obj.backtestWinRateAtEntry),
    backtestPfAtEntry: sanitizeOptionalNumber(obj.backtestPfAtEntry),
    checklistSnapshot,
    plannedEntryPrice,
    filledEntryPrice: sanitizeOptionalPositiveNumber(obj.filledEntryPrice),
    quantity,
    leverage: sanitizeOptionalPositiveNumber(obj.leverage) ?? undefined,
    plannedStopLoss: sanitizeOptionalPositiveNumber(obj.plannedStopLoss),
    plannedTp1: sanitizeOptionalPositiveNumber(obj.plannedTp1),
    plannedTp2: sanitizeOptionalPositiveNumber(obj.plannedTp2),
    invalidationPrice: sanitizeOptionalPositiveNumber(obj.invalidationPrice),
    plannedRiskUsd: sanitizeOptionalNumber(obj.plannedRiskUsd),
    plannedRr: sanitizeOptionalNumber(obj.plannedRr),
    hasExchangeStopLoss: Boolean(obj.hasExchangeStopLoss),
    hasExchangeTakeProfit: Boolean(obj.hasExchangeTakeProfit),
    maxValidBars: sanitizeOptionalPositiveNumber(obj.maxValidBars) ?? 24,
    origin: obj.origin === 'MANUAL_BIND' ? 'MANUAL_BIND' : 'AUTO_IMPRINT',
    createdAt,
    updatedAt: nowSec,
    closedAt: sanitizeOptionalPositiveNumber(obj.closedAt),
    exitPrice: sanitizeOptionalPositiveNumber(obj.exitPrice),
    realizedPnlUsd: sanitizeOptionalNumber(obj.realizedPnlUsd),
    realizedRMultiple: sanitizeOptionalNumber(obj.realizedRMultiple),
  };

  return { ok: true, record };
}

function readLedgerFile(filePath: string): PersistedLedgerFile {
  try {
    if (!fs.existsSync(filePath)) {
      return { version: 1, updatedAt: Math.floor(Date.now() / 1000), records: [] };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedLedgerFile>;
    const records = Array.isArray(parsed.records) ? parsed.records : [];
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Math.floor(Date.now() / 1000),
      records,
    };
  } catch {
    return { version: 1, updatedAt: Math.floor(Date.now() / 1000), records: [] };
  }
}

function writeLedgerFileAtomic(filePath: string, data: PersistedLedgerFile): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function listProvenanceRecords(customFilePath?: string): {
  records: TradeStrategyProvenance[];
  updatedAt: number;
} {
  const safePath = resolveSafeLedgerPath(customFilePath);
  const data = readLedgerFile(safePath);
  const sorted = [...data.records].sort((a, b) => b.updatedAt - a.updatedAt);
  return { records: sorted, updatedAt: data.updatedAt };
}

export function saveProvenanceRecord(
  record: TradeStrategyProvenance,
  customFilePath?: string
): { record: TradeStrategyProvenance; total: number } {
  const safePath = resolveSafeLedgerPath(customFilePath);
  const data = readLedgerFile(safePath);
  const nowSec = Math.floor(Date.now() / 1000);
  const nextRecord: TradeStrategyProvenance = {
    ...record,
    normalizedBaseAsset: normalizeBaseAsset(record.symbol),
    updatedAt: nowSec,
  };

  const existingIdx = data.records.findIndex(
    (r) =>
      r.id === nextRecord.id ||
      (nextRecord.clientOrderId && r.clientOrderId === nextRecord.clientOrderId) ||
      (nextRecord.exchangeOrderId && r.exchangeOrderId === nextRecord.exchangeOrderId)
  );

  if (existingIdx >= 0) {
    data.records[existingIdx] = {
      ...data.records[existingIdx],
      ...nextRecord,
      id: data.records[existingIdx].id,
      createdAt: data.records[existingIdx].createdAt,
      updatedAt: nowSec,
    };
  } else {
    data.records.unshift(nextRecord);
  }

  data.records = data.records.slice(0, MAX_LEDGER_RECORDS);
  data.updatedAt = nowSec;
  writeLedgerFileAtomic(safePath, data);
  return {
    record: existingIdx >= 0 ? data.records[existingIdx] : nextRecord,
    total: data.records.length,
  };
}

export function updateProvenanceRecord(
  id: string,
  patch: Partial<TradeStrategyProvenance>,
  customFilePath?: string
): TradeStrategyProvenance | null {
  const safeId = sanitizeText(id, 64).replace(/[^A-Za-z0-9_-]/g, '');
  if (!safeId) return null;
  const safePath = resolveSafeLedgerPath(customFilePath);
  const data = readLedgerFile(safePath);
  const idx = data.records.findIndex((r) => r.id === safeId);
  if (idx < 0) return null;

  const cur = data.records[idx];
  const nowSec = Math.floor(Date.now() / 1000);
  const nextStatus =
    patch.status && VALID_STATUSES.has(patch.status) ? patch.status : cur.status;
  const nextTf =
    patch.boundTimeframe && VALID_TIMEFRAMES.has(patch.boundTimeframe)
      ? patch.boundTimeframe
      : cur.boundTimeframe;
  const nextMode =
    patch.strategyMode && VALID_STRATEGY_MODES.has(patch.strategyMode)
      ? patch.strategyMode
      : cur.strategyMode;

  const updated: TradeStrategyProvenance = {
    ...cur,
    status: nextStatus,
    boundTimeframe: nextTf,
    strategyMode: nextMode,
    strategyName: patch.strategyName ? sanitizeText(patch.strategyName, 80) : cur.strategyName,
    entryReasonSummary:
      patch.entryReasonSummary !== undefined
        ? sanitizeText(patch.entryReasonSummary, 240)
        : cur.entryReasonSummary,
    exchangeOrderId:
      patch.exchangeOrderId !== undefined
        ? sanitizeText(patch.exchangeOrderId, 64).replace(/[^A-Za-z0-9_-]/g, '') || cur.exchangeOrderId
        : cur.exchangeOrderId,
    filledEntryPrice:
      patch.filledEntryPrice !== undefined
        ? sanitizeOptionalPositiveNumber(patch.filledEntryPrice)
        : cur.filledEntryPrice,
    plannedStopLoss:
      patch.plannedStopLoss !== undefined
        ? sanitizeOptionalPositiveNumber(patch.plannedStopLoss)
        : cur.plannedStopLoss,
    plannedTp1:
      patch.plannedTp1 !== undefined
        ? sanitizeOptionalPositiveNumber(patch.plannedTp1)
        : cur.plannedTp1,
    plannedTp2:
      patch.plannedTp2 !== undefined
        ? sanitizeOptionalPositiveNumber(patch.plannedTp2)
        : cur.plannedTp2,
    invalidationPrice:
      patch.invalidationPrice !== undefined
        ? sanitizeOptionalPositiveNumber(patch.invalidationPrice)
        : cur.invalidationPrice,
    hasExchangeStopLoss:
      typeof patch.hasExchangeStopLoss === 'boolean'
        ? patch.hasExchangeStopLoss
        : cur.hasExchangeStopLoss,
    hasExchangeTakeProfit:
      typeof patch.hasExchangeTakeProfit === 'boolean'
        ? patch.hasExchangeTakeProfit
        : cur.hasExchangeTakeProfit,
    closedAt:
      patch.closedAt !== undefined
        ? sanitizeOptionalPositiveNumber(patch.closedAt)
        : nextStatus === 'CLOSED' && !cur.closedAt
          ? nowSec
          : cur.closedAt,
    exitPrice:
      patch.exitPrice !== undefined ? sanitizeOptionalPositiveNumber(patch.exitPrice) : cur.exitPrice,
    realizedPnlUsd:
      patch.realizedPnlUsd !== undefined
        ? sanitizeOptionalNumber(patch.realizedPnlUsd)
        : cur.realizedPnlUsd,
    realizedRMultiple:
      patch.realizedRMultiple !== undefined
        ? sanitizeOptionalNumber(patch.realizedRMultiple)
        : cur.realizedRMultiple,
    updatedAt: nowSec,
  };

  data.records[idx] = updated;
  data.updatedAt = nowSec;
  writeLedgerFileAtomic(safePath, data);
  return updated;
}

export function deleteProvenanceRecord(id: string, customFilePath?: string): boolean {
  const safeId = sanitizeText(id, 64).replace(/[^A-Za-z0-9_-]/g, '');
  if (!safeId) return false;
  const safePath = resolveSafeLedgerPath(customFilePath);
  const data = readLedgerFile(safePath);
  const before = data.records.length;
  data.records = data.records.filter((r) => r.id !== safeId);
  if (data.records.length === before) return false;
  data.updatedAt = Math.floor(Date.now() / 1000);
  writeLedgerFileAtomic(safePath, data);
  return true;
}
