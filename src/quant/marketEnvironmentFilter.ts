import {
  formatBeijingTime,
  formatUsEasternTime,
  formatUtcTime,
} from './alertTimeAndRules.ts';
import { computeVisibleVolumeProfile } from './volumeProfile.ts';
import type { Candle, SymbolId } from './types.ts';

export type EnvDataQuality =
  | 'LIVE'
  | 'STALE'
  | 'INSUFFICIENT_SAMPLE'
  | 'CONFLICT'
  | 'MISSING'
  | 'UNKNOWN';

export type EnvTrendDirection = 'UP' | 'DOWN' | 'FLAT' | 'UNKNOWN';
export type EnvMarketRegime = 'STRONG' | 'NEUTRAL' | 'WEAK' | 'UNKNOWN';
export type EnvSectorSynchrony = 'SYNC_UP' | 'SYNC_DOWN' | 'MIXED' | 'UNKNOWN';
export type EnvCandidateGrade =
  | 'PRIORITY_CANDIDATE'
  | 'SECONDARY_CANDIDATE'
  | 'WATCH_ONLY'
  | 'BLOCKED'
  | 'UNKNOWN';

export type EnvFiveMinAction =
  | 'BREAKDOWN'
  | 'RECLAIM'
  | 'PULLBACK_HOLD'
  | 'BREAKOUT'
  | 'REJECTION'
  | 'CONSOLIDATION'
  | 'UNKNOWN';

export type EnvEventSourceStatus = 'VERIFIED' | 'MISSING' | 'STALE' | 'CONFLICT';
export type EnvEventWindowState =
  | 'CLEAR'
  | 'EARNINGS_BLACKOUT'
  | 'MACRO_BLACKOUT'
  | 'BOTH_BLACKOUT'
  | 'UNKNOWN';

export interface EnvFilterThresholds {
  /** Minimum net R after two-sided fees + slippage required for candidate status (default 3.0) */
  minNetR: number;
  /** Round-trip trading fee in bps (default 10 bps = 5 bps taker x 2) */
  feeBpsRoundTrip: number;
  /** Round-trip slippage in bps (default 6 bps = 3 bps x 2) */
  slippageBpsRoundTrip: number;
  /** QQQ 15m/30m return % below which market is weak (default -0.35) */
  qqqWeakThresholdPct: number;
  /** QQQ 15m/30m return % above which market is strong (default +0.35) */
  qqqStrongThresholdPct: number;
  /** Breadth advancing % at or below which market is weak (default 40) */
  breadthWeakMaxPct: number;
  /** Breadth advancing % at or above which market is strong (default 60) */
  breadthStrongMinPct: number;
  /** Minimum valid aligned watchlist contracts needed to trust breadth (default 4) */
  minValidBreadthSamples: number;
  /** Max allowed age (sec) from latest closed 5m bar end to nowMs before marking STALE (default 600s) */
  maxDataStaleSec: number;
  /** Hours before earnings/macro event that trigger blackout window (default 24h) */
  eventWindowHoursBefore: number;
  /** Hours after earnings/macro event that trigger blackout window (default 4h) */
  eventWindowHoursAfter: number;
  /** Excess return % threshold vs QQQ to consider a stock relatively strong/weak (default 0.25%) */
  relativeStrengthThresholdPct: number;
}

export const DEFAULT_ENV_FILTER_THRESHOLDS: EnvFilterThresholds = {
  minNetR: 3.0,
  feeBpsRoundTrip: 10,
  slippageBpsRoundTrip: 6,
  qqqWeakThresholdPct: -0.35,
  qqqStrongThresholdPct: 0.35,
  breadthWeakMaxPct: 40,
  breadthStrongMinPct: 60,
  minValidBreadthSamples: 4,
  maxDataStaleSec: 600,
  eventWindowHoursBefore: 24,
  eventWindowHoursAfter: 4,
  relativeStrengthThresholdPct: 0.25,
};

export const DEFAULT_ENV_WATCHLIST_SYMBOLS: SymbolId[] = [
  'NVDA/USDT:PERP',
  'AMD/USDT:PERP',
  'AVGO/USDT:PERP',
  'MU/USDT:PERP',
  'MUU/USDT:PERP',
  'META/USDT:PERP',
  'MSFT/USDT:PERP',
  'AAPL/USDT:PERP',
  'AMZN/USDT:PERP',
  'GOOGL/USDT:PERP',
  'PLTR/USDT:PERP',
  'ORCL/USDT:PERP',
  'PANW/USDT:PERP',
  'TSLA/USDT:PERP',
  'WMT/USDT:PERP',
];

export interface EnvContractIdentity {
  valid: boolean;
  inputSymbol: string;
  canonicalSymbol: SymbolId;
  contractSymbol: string;
  baseAsset: string;
  market: 'BINANCE_USDM_PERP' | 'US_EQUITY' | 'SPOT' | 'UNKNOWN';
  displayName: string;
  sectorId: string;
  sectorLabel: string;
  leverageFactor: number;
  underlyingBase?: string;
  disambiguationNote?: string;
  rejectionReason?: string;
}

export interface EnvScheduledEvent {
  id: string;
  kind: 'EARNINGS' | 'MACRO';
  title: string;
  /** Exact base ticker (e.g. 'MU', 'NVDA') for EARNINGS; '*' or undefined for MACRO */
  baseAsset?: string;
  eventTimeMs: number;
  source: string;
}

export interface EnvSplitBatchEntry {
  price: number;
  quantity: number;
}

export interface EnvWeightedNetRResult {
  status: 'QUALIFIED' | 'BELOW_MIN_R' | 'MISSING_DATA' | 'INVALID_GEOMETRY';
  side: 'LONG' | 'SHORT';
  weightedEntryPrice: number | null;
  totalQuantity: number;
  batchCount: number;
  stopLossPrice: number | null;
  structuralInvalidationPrice: number | null;
  targetPrice: number | null;
  grossR: number | null;
  netR: number | null;
  minNetR: number;
  feeBpsRoundTrip: number;
  slippageBpsRoundTrip: number;
  meetsMinNetR: boolean;
  /** Hard safety invariant: NEVER shrink stop-loss to manufacture 3R */
  stopShrunkForR: false;
  stopShrinkAttemptBlocked: boolean;
  reason: string;
}

export interface EnvDirectionalGrade {
  side: 'LONG' | 'SHORT';
  grade: EnvCandidateGrade;
  reasons: string[];
  keyLevel: number | null;
  keyLevelLabel: string;
  invalidationPrice: number | null;
  invalidationCondition: string;
  netRResult: EnvWeightedNetRResult;
}

export interface EnvBenchmarkSnapshot {
  contractSymbol: 'QQQUSDT';
  canonicalSymbol: 'QQQ/USDT:PERP';
  dataQuality: EnvDataQuality;
  lastClosedPrice: number | null;
  ret5mPct: number | null;
  ret15mPct: number | null;
  ret30mPct: number | null;
  trend5m: EnvTrendDirection;
  trend15m: EnvTrendDirection;
  trend30m: EnvTrendDirection;
  compositeTrend: EnvTrendDirection;
  anchorCloseTimeMs: number | null;
  anchorCloseUtc: string | null;
  anchorCloseBeijing: string | null;
  anchorCloseUsEastern: string | null;
  latencyMs: number | null;
  warning?: string;
}

export interface EnvBreadthSnapshot {
  status: EnvDataQuality;
  totalCount: number;
  validCount: number;
  minRequiredSamples: number;
  advancing5mCount: number;
  advancing5mPct: number | null;
  advancing15mCount: number;
  advancing15mPct: number | null;
  advancing30mCount: number;
  advancing30mPct: number | null;
  warning?: string;
}

export interface EnvSectorRankItem {
  rank: number | null;
  sectorId: string;
  sectorLabel: string;
  totalCount: number;
  validCount: number;
  advancing15mCount: number;
  advancing15mPct: number | null;
  avgReturn5mPct: number | null;
  avgReturn15mPct: number | null;
  avgReturn30mPct: number | null;
  excessVsQqq15mPct: number | null;
  synchrony: EnvSectorSynchrony;
  symbols: string[];
}

export interface EnvSymbolEvaluation {
  identity: EnvContractIdentity;
  dataQuality: EnvDataQuality;
  dataWarning?: string;
  lastClosedPrice: number | null;
  closedBarTimeMs: number | null;
  closedBarBeijing: string | null;
  closedBarUsEastern: string | null;
  latencyMs: number | null;
  ret5mPct: number | null;
  ret15mPct: number | null;
  ret30mPct: number | null;
  excessVsQqq5mPct: number | null;
  excessVsQqq15mPct: number | null;
  excessVsQqq30mPct: number | null;
  sectorRank: number | null;
  sectorSynchrony: EnvSectorSynchrony;
  vpvr1h: {
    status: EnvDataQuality;
    poc: number | null;
    vah: number | null;
    val: number | null;
    nearestSupport: number | null;
    nearestResistance: number | null;
  };
  fiveMinState: {
    action: EnvFiveMinAction;
    referenceLevel: number | null;
    referenceLabel: string;
    lastClosedClose: number | null;
    summary: string;
  };
  eventWindow: {
    sourceStatus: EnvEventSourceStatus;
    state: EnvEventWindowState;
    activeEvents: Array<{
      id: string;
      kind: 'EARNINGS' | 'MACRO';
      title: string;
      eventBeijingTime: string;
      hoursDelta: number;
    }>;
    summary: string;
  };
  longDecision: EnvDirectionalGrade;
  shortDecision: EnvDirectionalGrade;
}

export interface EnvSymbolInputFeed {
  symbol: string;
  candles5m?: Candle[] | null;
  candles1h?: Candle[] | null;
  source?: 'BINANCE_USDM_FAPI' | 'OTHER_CONFLICT' | 'MISSING';
  fetchError?: string;
  splitBatchesLong?: EnvSplitBatchEntry[];
  splitBatchesShort?: EnvSplitBatchEntry[];
  customStopLong?: number | null;
  customStopShort?: number | null;
  customTargetLong?: number | null;
  customTargetShort?: number | null;
}

export interface MarketEnvironmentFilterResult {
  readOnlyMode: true;
  tradingWriteCapability: false;
  generatedAtMs: number;
  generatedUtc: string;
  generatedBeijing: string;
  generatedUsEastern: string;
  marketRegime: EnvMarketRegime;
  marketRegimeSummary: string;
  eventSourceStatus: EnvEventSourceStatus;
  eventSourceNote: string;
  thresholds: EnvFilterThresholds;
  benchmark: EnvBenchmarkSnapshot;
  breadth: EnvBreadthSnapshot;
  sectorRankings: EnvSectorRankItem[];
  symbols: EnvSymbolEvaluation[];
  rejectedInputs: Array<{
    inputSymbol: string;
    market: EnvContractIdentity['market'];
    reason: string;
  }>;
  summaryCounts: {
    longPriority: number;
    longSecondary: number;
    shortPriority: number;
    shortSecondary: number;
    watchOnly: number;
    blockedOrUnknown: number;
  };
}

interface ExactBaseMeta {
  displayName: string;
  sectorId: string;
  sectorLabel: string;
  leverageFactor: number;
  underlyingBase?: string;
  disambiguationNote?: string;
}

/**
 * Exact base-asset metadata registry (strict exact-key lookup — NEVER prefix matched!).
 * Explicitly separates MU (Micron Technology 1x) vs MUU (Direxion 2x Long MU ETF).
 */
const EXACT_USDM_BASE_REGISTRY: Record<string, ExactBaseMeta> = {
  QQQ: {
    displayName: '纳指100 ETF 永续 (QQQ)',
    sectorId: 'benchmark_index',
    sectorLabel: '大盘基准指数',
    leverageFactor: 1,
    disambiguationNote: '币安 USDT 永续 QQQUSDT（区别于美股正股 QQQ.US）',
  },
  SPY: {
    displayName: '标普500 ETF 永续 (SPY)',
    sectorId: 'benchmark_index',
    sectorLabel: '大盘基准指数',
    leverageFactor: 1,
  },
  NVDA: {
    displayName: '英伟达 NVIDIA 永续',
    sectorId: 'semiconductor',
    sectorLabel: 'AI芯片 / 半导体',
    leverageFactor: 1,
  },
  AMD: {
    displayName: '超威半导体 AMD 永续',
    sectorId: 'semiconductor',
    sectorLabel: 'AI芯片 / 半导体',
    leverageFactor: 1,
  },
  AVGO: {
    displayName: '博通 Broadcom 永续',
    sectorId: 'semiconductor',
    sectorLabel: 'AI芯片 / 半导体',
    leverageFactor: 1,
  },
  TSM: {
    displayName: '台积电 TSMC 永续',
    sectorId: 'semiconductor',
    sectorLabel: 'AI芯片 / 半导体',
    leverageFactor: 1,
  },
  INTC: {
    displayName: '英特尔 Intel 永续',
    sectorId: 'semiconductor',
    sectorLabel: 'AI芯片 / 半导体',
    leverageFactor: 1,
  },
  ARM: {
    displayName: 'ARM 永续',
    sectorId: 'semiconductor',
    sectorLabel: 'AI芯片 / 半导体',
    leverageFactor: 1,
  },
  MU: {
    displayName: '美光科技 Micron 永续 (1x正股映射)',
    sectorId: 'semiconductor',
    sectorLabel: 'AI芯片 / 半导体',
    leverageFactor: 1,
    disambiguationNote: '严格区分：MUUSDT = 美光 1x 永续，非 MUU(2倍杠杆ETF)，非美股正股 MU.US',
  },
  MUU: {
    displayName: '2倍做多美光 ETF 永续 (MUU 2x)',
    sectorId: 'leveraged_etf',
    sectorLabel: '杠杆ETF / 衍生映射',
    leverageFactor: 2,
    underlyingBase: 'MU',
    disambiguationNote: '严格区分：MUUUSDT = 2倍杠杆美光ETF永续（独立标的与波动），非 MU 1x，非美股正股 MUU.US',
  },
  META: {
    displayName: 'Meta 脸书 永续',
    sectorId: 'megacap_tech',
    sectorLabel: '大型科技 / 云计算',
    leverageFactor: 1,
  },
  MSFT: {
    displayName: '微软 Microsoft 永续',
    sectorId: 'megacap_tech',
    sectorLabel: '大型科技 / 云计算',
    leverageFactor: 1,
  },
  AAPL: {
    displayName: '苹果 Apple 永续',
    sectorId: 'megacap_tech',
    sectorLabel: '大型科技 / 云计算',
    leverageFactor: 1,
  },
  AMZN: {
    displayName: '亚马逊 Amazon 永续',
    sectorId: 'megacap_tech',
    sectorLabel: '大型科技 / 云计算',
    leverageFactor: 1,
  },
  GOOGL: {
    displayName: '谷歌 Alphabet 永续',
    sectorId: 'megacap_tech',
    sectorLabel: '大型科技 / 云计算',
    leverageFactor: 1,
  },
  ORCL: {
    displayName: '甲骨文 Oracle 永续',
    sectorId: 'megacap_tech',
    sectorLabel: '大型科技 / 云计算',
    leverageFactor: 1,
  },
  PLTR: {
    displayName: 'Palantir 帕兰蒂尔 永续',
    sectorId: 'software_ai',
    sectorLabel: '软件与AI安全',
    leverageFactor: 1,
  },
  PANW: {
    displayName: 'Palo Alto 网安 永续',
    sectorId: 'software_ai',
    sectorLabel: '软件与AI安全',
    leverageFactor: 1,
  },
  NFLX: {
    displayName: '奈飞 Netflix 永续',
    sectorId: 'software_ai',
    sectorLabel: '软件与AI安全',
    leverageFactor: 1,
  },
  TSLA: {
    displayName: '特斯拉 Tesla 永续',
    sectorId: 'ev_autonomy',
    sectorLabel: '新能源与智驾',
    leverageFactor: 1,
  },
  WMT: {
    displayName: '沃尔玛 Walmart 永续',
    sectorId: 'consumer_defensive',
    sectorLabel: '消费与防御',
    leverageFactor: 1,
  },
  BTC: {
    displayName: '比特币 BTC 永续',
    sectorId: 'crypto_major',
    sectorLabel: '主流加密永续',
    leverageFactor: 1,
  },
  ETH: {
    displayName: '以太坊 ETH 永续',
    sectorId: 'crypto_major',
    sectorLabel: '主流加密永续',
    leverageFactor: 1,
  },
  SOL: {
    displayName: 'Solana SOL 永续',
    sectorId: 'crypto_major',
    sectorLabel: '主流加密永续',
    leverageFactor: 1,
  },
};

function roundNum(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function sanitizeEnvThresholds(
  partial?: Partial<EnvFilterThresholds> | null
): EnvFilterThresholds {
  const src = partial ?? {};
  const clamp = (val: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  return {
    minNetR: clamp(src.minNetR, DEFAULT_ENV_FILTER_THRESHOLDS.minNetR, 1.0, 10.0),
    feeBpsRoundTrip: clamp(src.feeBpsRoundTrip, DEFAULT_ENV_FILTER_THRESHOLDS.feeBpsRoundTrip, 0, 100),
    slippageBpsRoundTrip: clamp(
      src.slippageBpsRoundTrip,
      DEFAULT_ENV_FILTER_THRESHOLDS.slippageBpsRoundTrip,
      0,
      100
    ),
    qqqWeakThresholdPct: clamp(
      src.qqqWeakThresholdPct,
      DEFAULT_ENV_FILTER_THRESHOLDS.qqqWeakThresholdPct,
      -5.0,
      -0.05
    ),
    qqqStrongThresholdPct: clamp(
      src.qqqStrongThresholdPct,
      DEFAULT_ENV_FILTER_THRESHOLDS.qqqStrongThresholdPct,
      0.05,
      5.0
    ),
    breadthWeakMaxPct: clamp(
      src.breadthWeakMaxPct,
      DEFAULT_ENV_FILTER_THRESHOLDS.breadthWeakMaxPct,
      5,
      49
    ),
    breadthStrongMinPct: clamp(
      src.breadthStrongMinPct,
      DEFAULT_ENV_FILTER_THRESHOLDS.breadthStrongMinPct,
      51,
      95
    ),
    minValidBreadthSamples: Math.round(
      clamp(src.minValidBreadthSamples, DEFAULT_ENV_FILTER_THRESHOLDS.minValidBreadthSamples, 1, 50)
    ),
    maxDataStaleSec: Math.round(
      clamp(src.maxDataStaleSec, DEFAULT_ENV_FILTER_THRESHOLDS.maxDataStaleSec, 60, 7200)
    ),
    eventWindowHoursBefore: clamp(
      src.eventWindowHoursBefore,
      DEFAULT_ENV_FILTER_THRESHOLDS.eventWindowHoursBefore,
      1,
      168
    ),
    eventWindowHoursAfter: clamp(
      src.eventWindowHoursAfter,
      DEFAULT_ENV_FILTER_THRESHOLDS.eventWindowHoursAfter,
      0.5,
      72
    ),
    relativeStrengthThresholdPct: clamp(
      src.relativeStrengthThresholdPct,
      DEFAULT_ENV_FILTER_THRESHOLDS.relativeStrengthThresholdPct,
      0.05,
      5.0
    ),
  };
}

/**
 * Strictly resolves a Binance USDⓈ-M Perpetual contract identity.
 * - Explicitly distinguishes MU (MUUSDT) vs MUU (MUUUSDT) using exact equality.
 * - Explicitly rejects US/HK/CN cash equities (MU.US, MUU.US, QQQ.US) and spot pairs (BTC/USDT, MUB/USDT, MUUB/USDT).
 */
export function resolveUsdmEnvironmentContract(rawInput: string): EnvContractIdentity {
  const trimmed = String(rawInput ?? '').trim();
  const upper = trimmed.toUpperCase();

  if (!upper) {
    return {
      valid: false,
      inputSymbol: trimmed,
      canonicalSymbol: '' as SymbolId,
      contractSymbol: '',
      baseAsset: '',
      market: 'UNKNOWN',
      displayName: '无效代码',
      sectorId: 'unknown',
      sectorLabel: '未知板块',
      leverageFactor: 1,
      rejectionReason: '合约代码为空',
    };
  }

  // Strictly reject US / HK / CN cash equities
  if (
    upper.endsWith('.US') ||
    upper.endsWith('.HK') ||
    upper.endsWith('.SH') ||
    upper.endsWith('.SZ') ||
    upper.endsWith('.SS') ||
    upper.endsWith('.CFFEX')
  ) {
    return {
      valid: false,
      inputSymbol: trimmed,
      canonicalSymbol: upper as SymbolId,
      contractSymbol: '',
      baseAsset: upper.split('.')[0] ?? '',
      market: 'US_EQUITY',
      displayName: `${upper} (正股/非永续)`,
      sectorId: 'rejected_equity',
      sectorLabel: '正股(非永续)',
      leverageFactor: 1,
      rejectionReason: `拒绝正股/场内股票 ${upper}：环境过滤器仅接受币安 USDT 永续合约（例如 ${upper.split('.')[0]}/USDT:PERP）`,
    };
  }

  // Strictly reject spot pairs (including tokenized stock spot like MUB/USDT, MUUB/USDT, BTC/USDT)
  if (upper.includes('/') && !upper.endsWith(':PERP')) {
    return {
      valid: false,
      inputSymbol: trimmed,
      canonicalSymbol: upper as SymbolId,
      contractSymbol: '',
      baseAsset: upper.split('/')[0] ?? '',
      market: 'SPOT',
      displayName: `${upper} (现货/非永续)`,
      sectorId: 'rejected_spot',
      sectorLabel: '现货(非永续)',
      leverageFactor: 1,
      rejectionReason: `拒绝现货标的 ${upper}：禁止混用现货与币安 USDT 永续合约（如需监听请使用 :PERP）`,
    };
  }

  let base = '';
  const perpSlash = /^([A-Z0-9]{1,14})\/USDT:PERP$/.exec(upper);
  const rawUsdt = /^([A-Z0-9]{1,14})USDT$/.exec(upper);

  if (perpSlash) {
    base = perpSlash[1];
  } else if (rawUsdt) {
    base = rawUsdt[1];
  } else {
    return {
      valid: false,
      inputSymbol: trimmed,
      canonicalSymbol: upper as SymbolId,
      contractSymbol: '',
      baseAsset: '',
      market: 'UNKNOWN',
      displayName: upper,
      sectorId: 'unknown',
      sectorLabel: '未知板块',
      leverageFactor: 1,
      rejectionReason: `不支持的合约格式 ${upper}：仅接受 BASE/USDT:PERP 或 BASEUSDT 格式的币安 U 本位永续合约`,
    };
  }

  // Guard against tokenized spot suffix accidentally written as MUBUSDT / MUUBUSDT when base is known tokenized spot
  const contractSymbol = `${base}USDT`;
  const canonicalSymbol = `${base}/USDT:PERP` as SymbolId;
  const meta = EXACT_USDM_BASE_REGISTRY[base];

  return {
    valid: true,
    inputSymbol: trimmed,
    canonicalSymbol,
    contractSymbol,
    baseAsset: base,
    market: 'BINANCE_USDM_PERP',
    displayName: meta?.displayName ?? `${base} USDT 永续`,
    sectorId: meta?.sectorId ?? 'other_perp',
    sectorLabel: meta?.sectorLabel ?? '其他永续',
    leverageFactor: meta?.leverageFactor ?? 1,
    underlyingBase: meta?.underlyingBase,
    disambiguationNote:
      meta?.disambiguationNote ??
      `币安 USDT 永续 ${contractSymbol}（区别于正股 ${base}.US 与现货 ${base}/USDT）`,
  };
}

/**
 * Strictly retains only CLOSED klines whose close timestamp `openTime + intervalSec` is <= `nowMs`.
 * Deduplicates by open time and sorts ascending.
 */
export function filterClosedCandles(
  candles: Candle[] | null | undefined,
  intervalSec: number,
  nowMs: number
): Candle[] {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const byTime = new Map<number, Candle>();
  for (const c of candles) {
    if (
      !c ||
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.close <= 0 ||
      c.high < c.low
    ) {
      continue;
    }
    const closeTimeMs = (c.time + intervalSec) * 1000;
    // Strict closed-bar check: drop currently forming bar!
    if (closeTimeMs > nowMs) continue;
    byTime.set(c.time, c);
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/**
 * Computes exact return (%) over `barsBack` closed bars ending at `endIndex`.
 * For 5m candles: barsBack=1 -> 5m return (close[end] vs open[end] or close[end-1]),
 * barsBack=3 -> 15m return, barsBack=6 -> 30m return.
 */
function computeClosedWindowReturnPct(
  closed5m: Candle[],
  endIdx: number,
  barsBack: number
): number | null {
  if (endIdx < 0 || endIdx >= closed5m.length) return null;
  const endBar = closed5m[endIdx];
  const refIdx = endIdx - barsBack;
  let basePrice: number;
  if (refIdx >= 0) {
    basePrice = closed5m[refIdx].close;
  } else if (barsBack === 1 && endIdx === 0) {
    basePrice = endBar.open;
  } else {
    return null;
  }
  if (!Number.isFinite(basePrice) || basePrice <= 0) return null;
  return roundNum(((endBar.close - basePrice) / basePrice) * 100, 3);
}

function classifyTrend(retPct: number | null, strongPct: number, weakPct: number): EnvTrendDirection {
  if (retPct === null || !Number.isFinite(retPct)) return 'UNKNOWN';
  if (retPct >= strongPct) return 'UP';
  if (retPct <= weakPct) return 'DOWN';
  return 'FLAT';
}

/**
 * Computes quantity-weighted split-batch Net R after two-sided fees & slippage.
 * - NEVER shrinks stop-loss to manufacture 3R!
 * - If a custom stop is tighter than structuralInvalidationPrice, it is blocked and replaced
 *   by the real structural invalidation price (`stopShrinkAttemptBlocked: true`).
 */
export function computeWeightedSplitBatchNetR(params: {
  side: 'LONG' | 'SHORT';
  batches: EnvSplitBatchEntry[];
  structuralInvalidationPrice: number | null;
  customStopPrice?: number | null;
  targetPrice: number | null;
  minNetR: number;
  feeBpsRoundTrip: number;
  slippageBpsRoundTrip: number;
}): EnvWeightedNetRResult {
  const {
    side,
    batches,
    structuralInvalidationPrice,
    customStopPrice,
    targetPrice,
    minNetR,
    feeBpsRoundTrip,
    slippageBpsRoundTrip,
  } = params;

  const validBatches = (batches ?? []).filter(
    (b) => Number.isFinite(b.price) && b.price > 0 && Number.isFinite(b.quantity) && b.quantity > 0
  );

  if (validBatches.length === 0) {
    return {
      status: 'MISSING_DATA',
      side,
      weightedEntryPrice: null,
      totalQuantity: 0,
      batchCount: 0,
      stopLossPrice: structuralInvalidationPrice,
      structuralInvalidationPrice,
      targetPrice,
      grossR: null,
      netR: null,
      minNetR,
      feeBpsRoundTrip,
      slippageBpsRoundTrip,
      meetsMinNetR: false,
      stopShrunkForR: false,
      stopShrinkAttemptBlocked: false,
      reason: '缺少有效分批入场价/数量，净R标为未知（仅观察）',
    };
  }

  const totalQty = validBatches.reduce((sum, b) => sum + b.quantity, 0);
  const weightedEntry =
    validBatches.reduce((sum, b) => sum + b.price * b.quantity, 0) / totalQty;
  const weightedEntryPrice = roundNum(weightedEntry, 4);

  if (
    structuralInvalidationPrice === null ||
    !Number.isFinite(structuralInvalidationPrice) ||
    structuralInvalidationPrice <= 0 ||
    targetPrice === null ||
    !Number.isFinite(targetPrice) ||
    targetPrice <= 0
  ) {
    return {
      status: 'MISSING_DATA',
      side,
      weightedEntryPrice,
      totalQuantity: roundNum(totalQty, 4),
      batchCount: validBatches.length,
      stopLossPrice: structuralInvalidationPrice,
      structuralInvalidationPrice,
      targetPrice,
      grossR: null,
      netR: null,
      minNetR,
      feeBpsRoundTrip,
      slippageBpsRoundTrip,
      meetsMinNetR: false,
      stopShrunkForR: false,
      stopShrinkAttemptBlocked: false,
      reason: '缺少有效结构止损位或对侧结构目标位，净R不可核验（仅观察）',
    };
  }

  // Enforce NO stop-loss shrinking to chase 3R!
  let effectiveStop = structuralInvalidationPrice;
  let stopShrinkAttemptBlocked = false;
  if (typeof customStopPrice === 'number' && Number.isFinite(customStopPrice) && customStopPrice > 0) {
    if (side === 'LONG') {
      // For LONG, tighter stop means customStop > structuralInvalidationPrice -> FORBIDDEN!
      if (customStopPrice > structuralInvalidationPrice) {
        stopShrinkAttemptBlocked = true;
        effectiveStop = structuralInvalidationPrice;
      } else {
        // Wider stop is allowed (more conservative)
        effectiveStop = customStopPrice;
      }
    } else {
      // For SHORT, tighter stop means customStop < structuralInvalidationPrice -> FORBIDDEN!
      if (customStopPrice < structuralInvalidationPrice) {
        stopShrinkAttemptBlocked = true;
        effectiveStop = structuralInvalidationPrice;
      } else {
        effectiveStop = customStopPrice;
      }
    }
  }

  const rawRisk = side === 'LONG' ? weightedEntryPrice - effectiveStop : effectiveStop - weightedEntryPrice;
  const rawReward = side === 'LONG' ? targetPrice - weightedEntryPrice : weightedEntryPrice - targetPrice;

  if (rawRisk <= 0 || rawReward <= 0) {
    return {
      status: 'INVALID_GEOMETRY',
      side,
      weightedEntryPrice,
      totalQuantity: roundNum(totalQty, 4),
      batchCount: validBatches.length,
      stopLossPrice: roundNum(effectiveStop, 4),
      structuralInvalidationPrice: roundNum(structuralInvalidationPrice, 4),
      targetPrice: roundNum(targetPrice, 4),
      grossR: null,
      netR: null,
      minNetR,
      feeBpsRoundTrip,
      slippageBpsRoundTrip,
      meetsMinNetR: false,
      stopShrunkForR: false,
      stopShrinkAttemptBlocked,
      reason: '加权入场价与结构止损/目标几何方向冲突（止损或目标在错误一侧），仅观察',
    };
  }

  const totalCostRate = (Math.max(0, feeBpsRoundTrip) + Math.max(0, slippageBpsRoundTrip)) / 10_000;
  const roundTripCostPerUnit = weightedEntryPrice * totalCostRate;
  const effectiveReward = rawReward - roundTripCostPerUnit;
  const effectiveRisk = rawRisk + roundTripCostPerUnit;

  const grossR = roundNum(rawReward / rawRisk, 2);
  const netR = effectiveReward > 0 && effectiveRisk > 0 ? roundNum(effectiveReward / effectiveRisk, 2) : 0;
  const meetsMinNetR = netR >= minNetR;

  const shrinkTag = stopShrinkAttemptBlocked ? '（已拦截缩止损企图，强制沿用结构失效位）' : '';

  return {
    status: meetsMinNetR ? 'QUALIFIED' : 'BELOW_MIN_R',
    side,
    weightedEntryPrice,
    totalQuantity: roundNum(totalQty, 4),
    batchCount: validBatches.length,
    stopLossPrice: roundNum(effectiveStop, 4),
    structuralInvalidationPrice: roundNum(structuralInvalidationPrice, 4),
    targetPrice: roundNum(targetPrice, 4),
    grossR,
    netR,
    minNetR,
    feeBpsRoundTrip,
    slippageBpsRoundTrip,
    meetsMinNetR,
    stopShrunkForR: false,
    stopShrinkAttemptBlocked,
    reason: meetsMinNetR
      ? `加权均价 ${weightedEntryPrice}，扣双边费用(${feeBpsRoundTrip}bps)+滑点(${slippageBpsRoundTrip}bps)后净R=${netR} >= ${minNetR}${shrinkTag}`
      : `加权均价 ${weightedEntryPrice}，毛R=${grossR}，扣双边费用(${feeBpsRoundTrip}bps)+滑点(${slippageBpsRoundTrip}bps)后净R=${netR} < ${minNetR}，仅观察，禁止缩止损凑R${shrinkTag}`,
  };
}

function derive1hStructureLevels(closed1h: Candle[], lastPrice: number) {
  if (closed1h.length < 12) {
    return {
      status: 'INSUFFICIENT_SAMPLE' as EnvDataQuality,
      poc: null,
      vah: null,
      val: null,
      nearestSupport: null,
      nearestResistance: null,
    };
  }
  const vpvr = computeVisibleVolumeProfile(closed1h, { binCount: 36 });
  if (!vpvr) {
    return {
      status: 'UNKNOWN' as EnvDataQuality,
      poc: null,
      vah: null,
      val: null,
      nearestSupport: null,
      nearestResistance: null,
    };
  }

  // Structural swing lows & highs from 1h closed candles
  const swingSupports: number[] = [vpvr.valPrice, vpvr.pocPrice].filter((p) => p < lastPrice);
  const swingResistances: number[] = [vpvr.vahPrice, vpvr.pocPrice].filter((p) => p > lastPrice);

  for (let i = 2; i < closed1h.length - 2; i++) {
    const c = closed1h[i];
    if (
      c.low <= closed1h[i - 1].low &&
      c.low <= closed1h[i - 2].low &&
      c.low <= closed1h[i + 1].low &&
      c.low <= closed1h[i + 2].low &&
      c.low < lastPrice
    ) {
      swingSupports.push(c.low);
    }
    if (
      c.high >= closed1h[i - 1].high &&
      c.high >= closed1h[i - 2].high &&
      c.high >= closed1h[i + 1].high &&
      c.high >= closed1h[i + 2].high &&
      c.high > lastPrice
    ) {
      swingResistances.push(c.high);
    }
  }

  const periodLow = Math.min(...closed1h.slice(-24).map((c) => c.low));
  const periodHigh = Math.max(...closed1h.slice(-24).map((c) => c.high));
  if (periodLow < lastPrice) swingSupports.push(periodLow);
  if (periodHigh > lastPrice) swingResistances.push(periodHigh);

  const nearestSupport =
    swingSupports.length > 0 ? roundNum(Math.max(...swingSupports), 4) : null;
  const nearestResistance =
    swingResistances.length > 0 ? roundNum(Math.min(...swingResistances), 4) : null;

  return {
    status: 'LIVE' as EnvDataQuality,
    poc: roundNum(vpvr.pocPrice, 4),
    vah: roundNum(vpvr.vahPrice, 4),
    val: roundNum(vpvr.valPrice, 4),
    nearestSupport,
    nearestResistance,
  };
}

function classify5mClosedAction(
  closed5m: Candle[],
  vpvr1h: ReturnType<typeof derive1hStructureLevels>
): EnvSymbolEvaluation['fiveMinState'] {
  if (closed5m.length < 3 || vpvr1h.poc === null) {
    return {
      action: 'UNKNOWN',
      referenceLevel: vpvr1h.poc,
      referenceLabel: '1h POC',
      lastClosedClose: closed5m.length > 0 ? closed5m[closed5m.length - 1].close : null,
      summary: '5m 或 1h 筹码峰样本不足，5m 收盘形态标为未知',
    };
  }

  const last = closed5m[closed5m.length - 1];
  const prev = closed5m[closed5m.length - 2];
  const prev2 = closed5m[closed5m.length - 3];

  const candidates: Array<{ label: string; price: number }> = [
    { label: '1h POC', price: vpvr1h.poc },
  ];
  if (vpvr1h.val !== null) candidates.push({ label: '1h VAL', price: vpvr1h.val });
  if (vpvr1h.vah !== null) candidates.push({ label: '1h VAH', price: vpvr1h.vah });

  // Pick nearest key VPVR level to last closed price
  candidates.sort((a, b) => Math.abs(a.price - last.close) - Math.abs(b.price - last.close));
  const ref = candidates[0];
  const tol = ref.price * 0.002; // 0.20% pullback tolerance around key level

  // 1. RECLAIM: prior bar(s) closed below key level OR wicked meaningfully below, and latest closed 5m closed back above it
  const hadBreakBelow = prev.close < ref.price || prev2.close < ref.price || last.low < ref.price - tol;
  if (hadBreakBelow && last.close > ref.price && (prev.close < ref.price || prev2.close < ref.price)) {
    return {
      action: 'RECLAIM',
      referenceLevel: ref.price,
      referenceLabel: ref.label,
      lastClosedClose: last.close,
      summary: `5m 收盘(${last.close})重新收复 ${ref.label}(${ref.price})`,
    };
  }

  // 2. PULLBACK_HOLD: prior bar above key level, latest bar dipped to test key level (low <= ref + tol) and closed above ref
  if (prev.close >= ref.price && last.low <= ref.price + tol && last.close > ref.price) {
    return {
      action: 'PULLBACK_HOLD',
      referenceLevel: ref.price,
      referenceLabel: ref.label,
      lastClosedClose: last.close,
      summary: `5m 回踩测试 ${ref.label}(${ref.price}) 后收盘守住(${last.close})`,
    };
  }

  // 3. BREAKOUT: closed cleanly above VAH (or above ref with strong upward break)
  if (vpvr1h.vah !== null && last.close > vpvr1h.vah && (prev.close <= vpvr1h.vah || last.close > prev.high)) {
    return {
      action: 'BREAKOUT',
      referenceLevel: vpvr1h.vah,
      referenceLabel: '1h VAH',
      lastClosedClose: last.close,
      summary: `5m 收盘(${last.close})站上 1h VAH(${vpvr1h.vah}) 形成突破`,
    };
  }

  // 4. REJECTION: pushed above key level (high >= ref - tol) then rejected & closed back below ref
  if (
    (prev.close >= ref.price || last.high >= ref.price - tol) &&
    last.close < ref.price &&
    last.high > ref.price
  ) {
    return {
      action: 'REJECTION',
      referenceLevel: ref.price,
      referenceLabel: ref.label,
      lastClosedClose: last.close,
      summary: `5m 上冲 ${ref.label}(${ref.price}) 受阻，收盘回落至 ${last.close}`,
    };
  }

  // 5. BREAKDOWN: closed cleanly below ref (or below 1h VAL)
  if (last.close < ref.price && (prev.close >= ref.price || (vpvr1h.val !== null && last.close < vpvr1h.val))) {
    const breakRef = vpvr1h.val !== null && last.close < vpvr1h.val ? { label: '1h VAL', price: vpvr1h.val } : ref;
    return {
      action: 'BREAKDOWN',
      referenceLevel: breakRef.price,
      referenceLabel: breakRef.label,
      lastClosedClose: last.close,
      summary: `5m 收盘(${last.close})跌破 ${breakRef.label}(${breakRef.price}) 且未收复`,
    };
  }

  // Still below POC/VAL without reclaiming -> treat as BREAKDOWN (unreclaimed weakness)
  if (last.close < vpvr1h.poc && prev.close < vpvr1h.poc) {
    return {
      action: 'BREAKDOWN',
      referenceLevel: vpvr1h.poc,
      referenceLabel: '1h POC',
      lastClosedClose: last.close,
      summary: `5m 收盘(${last.close})持续位于 1h POC(${vpvr1h.poc}) 下方未收复`,
    };
  }

  return {
    action: 'CONSOLIDATION',
    referenceLevel: ref.price,
    referenceLabel: ref.label,
    lastClosedClose: last.close,
    summary: `5m 收盘(${last.close})在 ${ref.label}(${ref.price}) 附近整理`,
  };
}

function evaluateSymbolEventWindow(params: {
  baseAsset: string;
  underlyingBase?: string;
  events: EnvScheduledEvent[];
  eventSourceStatus: EnvEventSourceStatus;
  nowMs: number;
  thresholds: EnvFilterThresholds;
}): EnvSymbolEvaluation['eventWindow'] {
  const { baseAsset, underlyingBase, events, eventSourceStatus, nowMs, thresholds } = params;

  if (eventSourceStatus !== 'VERIFIED') {
    const statusLabel =
      eventSourceStatus === 'MISSING'
        ? '事件源缺失（财报/宏观窗口未知）'
        : eventSourceStatus === 'STALE'
          ? '事件源已过期（财报/宏观窗口未知）'
          : '事件源存在冲突（财报/宏观窗口未知）';
    return {
      sourceStatus: eventSourceStatus,
      state: 'UNKNOWN',
      activeEvents: [],
      summary: statusLabel,
    };
  }

  const beforeMs = thresholds.eventWindowHoursBefore * 3_600_000;
  const afterMs = thresholds.eventWindowHoursAfter * 3_600_000;
  const matchedBases = new Set([baseAsset.toUpperCase()]);
  if (underlyingBase) matchedBases.add(underlyingBase.toUpperCase());

  const active: EnvSymbolEvaluation['eventWindow']['activeEvents'] = [];
  let hasEarnings = false;
  let hasMacro = false;

  for (const ev of events) {
    if (!Number.isFinite(ev.eventTimeMs)) continue;
    const deltaMs = ev.eventTimeMs - nowMs; // positive = upcoming, negative = already passed
    if (deltaMs > beforeMs || deltaMs < -afterMs) continue;

    if (ev.kind === 'MACRO') {
      hasMacro = true;
      active.push({
        id: ev.id,
        kind: 'MACRO',
        title: ev.title,
        eventBeijingTime: formatBeijingTime(ev.eventTimeMs),
        hoursDelta: roundNum(deltaMs / 3_600_000, 1),
      });
    } else if (ev.kind === 'EARNINGS') {
      const evBase = String(ev.baseAsset ?? '').trim().toUpperCase();
      if (evBase && matchedBases.has(evBase)) {
        hasEarnings = true;
        active.push({
          id: ev.id,
          kind: 'EARNINGS',
          title: ev.title,
          eventBeijingTime: formatBeijingTime(ev.eventTimeMs),
          hoursDelta: roundNum(deltaMs / 3_600_000, 1),
        });
      }
    }
  }

  const state: EnvEventWindowState =
    hasEarnings && hasMacro
      ? 'BOTH_BLACKOUT'
      : hasEarnings
        ? 'EARNINGS_BLACKOUT'
        : hasMacro
          ? 'MACRO_BLACKOUT'
          : 'CLEAR';

  const summary =
    state === 'CLEAR'
      ? '财报与重大宏观事件窗口安全（已核验）'
      : `处于事件风险窗口：${active.map((a) => a.title).join(' / ')}`;

  return {
    sourceStatus: eventSourceStatus,
    state,
    activeEvents: active,
    summary,
  };
}

/**
 * Pure, deterministic, read-only Market Environment Filter evaluation engine.
 * - Uses ONLY closed Binance USDⓈ-M perpetual klines aligned to QQQUSDT's latest closed bar.
 * - NEVER falls back to fake/simulated data when inputs are missing, stale, or conflicting.
 * - Grades LONG and SHORT symmetrically, enforcing weak-market/weak-stock long block and Net R >= minNetR.
 */
export function evaluateMarketEnvironment(params: {
  benchmarkQqqCandles5m?: Candle[] | null;
  benchmarkSource?: 'BINANCE_USDM_FAPI' | 'OTHER_CONFLICT' | 'MISSING';
  benchmarkError?: string;
  symbolFeeds: EnvSymbolInputFeed[];
  events?: EnvScheduledEvent[];
  eventSourceStatus?: EnvEventSourceStatus;
  eventSourceNote?: string;
  thresholds?: Partial<EnvFilterThresholds> | null;
  nowMs?: number;
}): MarketEnvironmentFilterResult {
  const nowMs = params.nowMs ?? Date.now();
  const thresholds = sanitizeEnvThresholds(params.thresholds);
  const eventSourceStatus: EnvEventSourceStatus = params.eventSourceStatus ?? 'MISSING';
  const eventSourceNote =
    params.eventSourceNote ??
    (eventSourceStatus === 'VERIFIED'
      ? '财报与宏观事件源已校验'
      : eventSourceStatus === 'STALE'
        ? '事件源已过期，窗口标为未知'
        : eventSourceStatus === 'CONFLICT'
          ? '多事件源冲突，窗口标为未知'
          : '未接入已校验的结构化财报/宏观日历源，事件窗口标为未知');

  // 1. Evaluate QQQUSDT Benchmark from strictly CLOSED 5m bars
  const qqqClosed5m =
    params.benchmarkSource === 'OTHER_CONFLICT'
      ? []
      : filterClosedCandles(params.benchmarkQqqCandles5m, 300, nowMs);

  let qqqQuality: EnvDataQuality = 'LIVE';
  let qqqWarning: string | undefined = params.benchmarkError;
  let anchorBar: Candle | null = null;
  let anchorCloseTimeMs: number | null = null;
  let qqqLatencyMs: number | null = null;

  if (params.benchmarkSource === 'OTHER_CONFLICT') {
    qqqQuality = 'CONFLICT';
    qqqWarning = 'QQQUSDT 数据源冲突（非币安 USDⓈ-M 永续同源）';
  } else if (qqqClosed5m.length === 0) {
    qqqQuality = 'MISSING';
    qqqWarning = qqqWarning ?? '无法获取 QQQUSDT 已收盘 5m K 线（不使用假行情兜底）';
  } else {
    anchorBar = qqqClosed5m[qqqClosed5m.length - 1];
    anchorCloseTimeMs = (anchorBar.time + 300) * 1000;
    qqqLatencyMs = Math.max(0, nowMs - anchorCloseTimeMs);
    if (qqqLatencyMs > thresholds.maxDataStaleSec * 1000) {
      qqqQuality = 'STALE';
      qqqWarning = `QQQUSDT 最新已收盘 5m K线已过期（延迟 ${Math.round(qqqLatencyMs / 1000)}s > 阈值 ${thresholds.maxDataStaleSec}s）`;
    } else if (qqqClosed5m.length < 7) {
      qqqQuality = 'INSUFFICIENT_SAMPLE';
      qqqWarning = `QQQUSDT 已收盘 5m K线仅 ${qqqClosed5m.length} 根（需 >= 7 根以计算 30m 涨跌）`;
    }
  }

  const qqqEndIdx = qqqClosed5m.length - 1;
  const qqqRet5m = qqqQuality === 'LIVE' || qqqQuality === 'INSUFFICIENT_SAMPLE'
    ? computeClosedWindowReturnPct(qqqClosed5m, qqqEndIdx, 1)
    : null;
  const qqqRet15m = qqqQuality === 'LIVE' || qqqQuality === 'INSUFFICIENT_SAMPLE'
    ? computeClosedWindowReturnPct(qqqClosed5m, qqqEndIdx, 3)
    : null;
  const qqqRet30m = qqqQuality === 'LIVE'
    ? computeClosedWindowReturnPct(qqqClosed5m, qqqEndIdx, 6)
    : null;

  const qqqTrend5m = classifyTrend(
    qqqRet5m,
    thresholds.qqqStrongThresholdPct * 0.5,
    thresholds.qqqWeakThresholdPct * 0.5
  );
  const qqqTrend15m = classifyTrend(
    qqqRet15m,
    thresholds.qqqStrongThresholdPct,
    thresholds.qqqWeakThresholdPct
  );
  const qqqTrend30m = classifyTrend(
    qqqRet30m,
    thresholds.qqqStrongThresholdPct * 1.25,
    thresholds.qqqWeakThresholdPct * 1.25
  );

  let qqqCompositeTrend: EnvTrendDirection = 'UNKNOWN';
  if (qqqQuality === 'LIVE') {
    const upVotes = [qqqTrend5m, qqqTrend15m, qqqTrend30m].filter((t) => t === 'UP').length;
    const downVotes = [qqqTrend5m, qqqTrend15m, qqqTrend30m].filter((t) => t === 'DOWN').length;
    if (downVotes >= 2 || (qqqTrend15m === 'DOWN' && qqqTrend30m === 'DOWN')) {
      qqqCompositeTrend = 'DOWN';
    } else if (upVotes >= 2 || (qqqTrend15m === 'UP' && qqqTrend30m === 'UP')) {
      qqqCompositeTrend = 'UP';
    } else {
      qqqCompositeTrend = 'FLAT';
    }
  }

  const benchmark: EnvBenchmarkSnapshot = {
    contractSymbol: 'QQQUSDT',
    canonicalSymbol: 'QQQ/USDT:PERP',
    dataQuality: qqqQuality,
    lastClosedPrice: anchorBar ? roundNum(anchorBar.close, 4) : null,
    ret5mPct: qqqRet5m,
    ret15mPct: qqqRet15m,
    ret30mPct: qqqRet30m,
    trend5m: qqqTrend5m,
    trend15m: qqqTrend15m,
    trend30m: qqqTrend30m,
    compositeTrend: qqqCompositeTrend,
    anchorCloseTimeMs,
    anchorCloseUtc: anchorCloseTimeMs !== null ? formatUtcTime(anchorCloseTimeMs) : null,
    anchorCloseBeijing: anchorCloseTimeMs !== null ? formatBeijingTime(anchorCloseTimeMs) : null,
    anchorCloseUsEastern: anchorCloseTimeMs !== null ? formatUsEasternTime(anchorCloseTimeMs) : null,
    latencyMs: qqqLatencyMs,
    warning: qqqWarning,
  };

  // 2. Validate contract identities & align closed 5m/1h bars for all watchlist inputs
  const rejectedInputs: MarketEnvironmentFilterResult['rejectedInputs'] = [];
  const seenContracts = new Set<string>();

  interface PreparedSymbol {
    feed: EnvSymbolInputFeed;
    identity: EnvContractIdentity;
    dataQuality: EnvDataQuality;
    dataWarning?: string;
    closed5m: Candle[];
    closed1h: Candle[];
    lastClosedPrice: number | null;
    closedBarTimeMs: number | null;
    latencyMs: number | null;
    ret5mPct: number | null;
    ret15mPct: number | null;
    ret30mPct: number | null;
    excess5mPct: number | null;
    excess15mPct: number | null;
    excess30mPct: number | null;
  }

  const prepared: PreparedSymbol[] = [];

  for (const feed of params.symbolFeeds) {
    const identity = resolveUsdmEnvironmentContract(feed.symbol);
    if (!identity.valid) {
      rejectedInputs.push({
        inputSymbol: feed.symbol,
        market: identity.market,
        reason: identity.rejectionReason ?? '非合法币安 USDT 永续合约',
      });
      continue;
    }
    // Deduplicate exact contract (MUUSDT !== MUUUSDT — both preserved distinctly!)
    if (seenContracts.has(identity.contractSymbol)) continue;
    seenContracts.add(identity.contractSymbol);

    if (feed.source === 'OTHER_CONFLICT') {
      prepared.push({
        feed,
        identity,
        dataQuality: 'CONFLICT',
        dataWarning: feed.fetchError ?? '行情来源与币安 USDT 永续冲突，已隔离为未知',
        closed5m: [],
        closed1h: [],
        lastClosedPrice: null,
        closedBarTimeMs: null,
        latencyMs: null,
        ret5mPct: null,
        ret15mPct: null,
        ret30mPct: null,
        excess5mPct: null,
        excess15mPct: null,
        excess30mPct: null,
      });
      continue;
    }

    const closed5m = filterClosedCandles(feed.candles5m, 300, nowMs);
    const closed1h = filterClosedCandles(feed.candles1h, 3600, nowMs);

    if (closed5m.length === 0) {
      prepared.push({
        feed,
        identity,
        dataQuality: 'MISSING',
        dataWarning: feed.fetchError ?? '缺少币安 USDT 永续已收盘 5m K 线（不使用假行情兜底）',
        closed5m,
        closed1h,
        lastClosedPrice: null,
        closedBarTimeMs: null,
        latencyMs: null,
        ret5mPct: null,
        ret15mPct: null,
        ret30mPct: null,
        excess5mPct: null,
        excess15mPct: null,
        excess30mPct: null,
      });
      continue;
    }

    // Align strictly to QQQUSDT's anchor closed bar open time if QQQ is available
    let alignedEndIdx = closed5m.length - 1;
    let dataQuality: EnvDataQuality = 'LIVE';
    let dataWarning: string | undefined = feed.fetchError;

    if (anchorBar) {
      const exactIdx = closed5m.findIndex((c) => c.time === anchorBar!.time);
      if (exactIdx === -1) {
        dataQuality = 'CONFLICT';
        dataWarning = `与 QQQUSDT 最新已收盘 5m 时间戳(${formatBeijingTime((anchorBar.time + 300) * 1000)})不一致，标为冲突/未知`;
      } else {
        alignedEndIdx = exactIdx;
      }
    }

    const symAnchor = closed5m[alignedEndIdx];
    const closedBarTimeMs = (symAnchor.time + 300) * 1000;
    const latencyMs = Math.max(0, nowMs - closedBarTimeMs);

    if (dataQuality === 'LIVE') {
      if (latencyMs > thresholds.maxDataStaleSec * 1000) {
        dataQuality = 'STALE';
        dataWarning = `已收盘 5m 数据过期（延迟 ${Math.round(latencyMs / 1000)}s > ${thresholds.maxDataStaleSec}s）`;
      } else if (alignedEndIdx < 6) {
        dataQuality = 'INSUFFICIENT_SAMPLE';
        dataWarning = `已收盘 5m 样本不足（仅 ${alignedEndIdx + 1} 根，需 >= 7 根）`;
      }
    }

    const canComputeReturns = dataQuality === 'LIVE';
    const ret5mPct = canComputeReturns ? computeClosedWindowReturnPct(closed5m, alignedEndIdx, 1) : null;
    const ret15mPct = canComputeReturns ? computeClosedWindowReturnPct(closed5m, alignedEndIdx, 3) : null;
    const ret30mPct = canComputeReturns ? computeClosedWindowReturnPct(closed5m, alignedEndIdx, 6) : null;

    const excess5mPct =
      ret5mPct !== null && qqqRet5m !== null ? roundNum(ret5mPct - qqqRet5m, 3) : null;
    const excess15mPct =
      ret15mPct !== null && qqqRet15m !== null ? roundNum(ret15mPct - qqqRet15m, 3) : null;
    const excess30mPct =
      ret30mPct !== null && qqqRet30m !== null ? roundNum(ret30mPct - qqqRet30m, 3) : null;

    prepared.push({
      feed,
      identity,
      dataQuality,
      dataWarning,
      closed5m: closed5m.slice(0, alignedEndIdx + 1),
      closed1h,
      lastClosedPrice: roundNum(symAnchor.close, 4),
      closedBarTimeMs,
      latencyMs,
      ret5mPct,
      ret15mPct,
      ret30mPct,
      excess5mPct,
      excess15mPct,
      excess30mPct,
    });
  }

  // 3. Compute Watchlist Breadth
  const validBreadthItems = prepared.filter(
    (p) => p.dataQuality === 'LIVE' && p.ret15mPct !== null
  );
  const validCount = validBreadthItems.length;
  const totalCount = prepared.length;

  const adv5 = validBreadthItems.filter((p) => (p.ret5mPct ?? 0) > 0).length;
  const adv15 = validBreadthItems.filter((p) => (p.ret15mPct ?? 0) > 0).length;
  const adv30 = validBreadthItems.filter((p) => (p.ret30mPct ?? 0) > 0).length;

  const hasEnoughBreadth = validCount >= thresholds.minValidBreadthSamples;
  const breadth: EnvBreadthSnapshot = {
    status: hasEnoughBreadth ? 'LIVE' : 'INSUFFICIENT_SAMPLE',
    totalCount,
    validCount,
    minRequiredSamples: thresholds.minValidBreadthSamples,
    advancing5mCount: adv5,
    advancing5mPct: hasEnoughBreadth ? roundNum((adv5 / validCount) * 100, 1) : null,
    advancing15mCount: adv15,
    advancing15mPct: hasEnoughBreadth ? roundNum((adv15 / validCount) * 100, 1) : null,
    advancing30mCount: adv30,
    advancing30mPct: hasEnoughBreadth ? roundNum((adv30 / validCount) * 100, 1) : null,
    warning: hasEnoughBreadth
      ? undefined
      : `观察池有效对齐样本不足（仅 ${validCount}/${totalCount}，阈值需 >= ${thresholds.minValidBreadthSamples}），上涨占比标为未知`,
  };

  // 4. Composite Market Regime (QQQUSDT + Breadth)
  let marketRegime: EnvMarketRegime = 'UNKNOWN';
  let marketRegimeSummary = '大盘基准或观察池样本不足/异常，当前市场环境标为未知';

  if (benchmark.dataQuality === 'LIVE' && breadth.status === 'LIVE' && breadth.advancing15mPct !== null) {
    const bPct = breadth.advancing15mPct;
    if (
      (benchmark.compositeTrend === 'DOWN' && bPct <= thresholds.breadthWeakMaxPct + 10) ||
      (bPct <= thresholds.breadthWeakMaxPct && (benchmark.ret15mPct ?? 0) < 0)
    ) {
      marketRegime = 'WEAK';
      marketRegimeSummary = `弱市环境：QQQUSDT 15m ${benchmark.ret15mPct}% / 30m ${benchmark.ret30mPct}%，观察池 15m 上涨占比 ${bPct}%（${adv15}/${validCount}），弱股未收复严禁列为做多候选`;
    } else if (
      (benchmark.compositeTrend === 'UP' && bPct >= thresholds.breadthStrongMinPct - 10) ||
      (bPct >= thresholds.breadthStrongMinPct && (benchmark.ret15mPct ?? 0) > 0)
    ) {
      marketRegime = 'STRONG';
      marketRegimeSummary = `强市环境：QQQUSDT 15m +${benchmark.ret15mPct}% / 30m ${benchmark.ret30mPct}%，观察池 15m 上涨占比 ${bPct}%（${adv15}/${validCount}），顺势强股优先、强股未破位不列为空头候选`;
    } else {
      marketRegime = 'NEUTRAL';
      marketRegimeSummary = `震荡分化环境：QQQUSDT 15m ${benchmark.ret15mPct}%，观察池 15m 上涨占比 ${bPct}%（${adv15}/${validCount}），多空按结构位与相对强弱对称精选`;
    }
  } else if (benchmark.dataQuality === 'LIVE') {
    marketRegime = 'UNKNOWN';
    marketRegimeSummary = `QQQUSDT 趋势 ${benchmark.compositeTrend}，但观察池有效样本不足(${validCount}/${thresholds.minValidBreadthSamples})，整体环境降级为未知`;
  }

  // 5. Sector Synchrony & Strength Ranking
  const sectorMap = new Map<
    string,
    { label: string; items: PreparedSymbol[] }
  >();
  for (const item of prepared) {
    const sid = item.identity.sectorId;
    const entry = sectorMap.get(sid) ?? { label: item.identity.sectorLabel, items: [] };
    entry.items.push(item);
    sectorMap.set(sid, entry);
  }

  const sectorDrafts: EnvSectorRankItem[] = [];
  for (const [sectorId, group] of sectorMap.entries()) {
    const valids = group.items.filter((i) => i.dataQuality === 'LIVE' && i.ret15mPct !== null);
    const vCount = valids.length;
    if (vCount === 0) {
      sectorDrafts.push({
        rank: null,
        sectorId,
        sectorLabel: group.label,
        totalCount: group.items.length,
        validCount: 0,
        advancing15mCount: 0,
        advancing15mPct: null,
        avgReturn5mPct: null,
        avgReturn15mPct: null,
        avgReturn30mPct: null,
        excessVsQqq15mPct: null,
        synchrony: 'UNKNOWN',
        symbols: group.items.map((i) => i.identity.contractSymbol),
      });
      continue;
    }

    const adv15Sec = valids.filter((i) => (i.ret15mPct ?? 0) > 0).length;
    const adv15SecPct = roundNum((adv15Sec / vCount) * 100, 1);
    const avg5 = roundNum(
      valids.reduce((s, i) => s + (i.ret5mPct ?? 0), 0) / vCount,
      3
    );
    const avg15 = roundNum(
      valids.reduce((s, i) => s + (i.ret15mPct ?? 0), 0) / vCount,
      3
    );
    const avg30 = roundNum(
      valids.reduce((s, i) => s + (i.ret30mPct ?? 0), 0) / vCount,
      3
    );
    const excess15 = qqqRet15m !== null ? roundNum(avg15 - qqqRet15m, 3) : null;

    let synchrony: EnvSectorSynchrony = 'MIXED';
    if (adv15SecPct >= 75 && avg15 > 0) synchrony = 'SYNC_UP';
    else if (adv15SecPct <= 25 && avg15 < 0) synchrony = 'SYNC_DOWN';
    else if (vCount === 1) synchrony = avg15 > 0 ? 'SYNC_UP' : avg15 < 0 ? 'SYNC_DOWN' : 'MIXED';

    sectorDrafts.push({
      rank: null,
      sectorId,
      sectorLabel: group.label,
      totalCount: group.items.length,
      validCount: vCount,
      advancing15mCount: adv15Sec,
      advancing15mPct: adv15SecPct,
      avgReturn5mPct: avg5,
      avgReturn15mPct: avg15,
      avgReturn30mPct: avg30,
      excessVsQqq15mPct: excess15,
      synchrony,
      symbols: group.items.map((i) => i.identity.contractSymbol),
    });
  }

  const rankedValidSectors = sectorDrafts
    .filter((s) => s.avgReturn15mPct !== null)
    .sort((a, b) => (b.avgReturn15mPct ?? -999) - (a.avgReturn15mPct ?? -999));
  rankedValidSectors.forEach((s, idx) => {
    s.rank = idx + 1;
  });
  const unknownSectors = sectorDrafts.filter((s) => s.avgReturn15mPct === null);
  const sectorRankings = [...rankedValidSectors, ...unknownSectors];
  const sectorById = new Map(sectorRankings.map((s) => [s.sectorId, s]));

  // 6. Symmetric Long & Short Grading per Symbol
  const scheduledEvents = params.events ?? [];
  const symbols: EnvSymbolEvaluation[] = [];

  for (const item of prepared) {
    const sectorInfo = sectorById.get(item.identity.sectorId);
    const eventWindow = evaluateSymbolEventWindow({
      baseAsset: item.identity.baseAsset,
      underlyingBase: item.identity.underlyingBase,
      events: scheduledEvents,
      eventSourceStatus,
      nowMs,
      thresholds,
    });

    const vpvr1h =
      item.lastClosedPrice !== null
        ? derive1hStructureLevels(item.closed1h, item.lastClosedPrice)
        : {
            status: 'MISSING' as EnvDataQuality,
            poc: null,
            vah: null,
            val: null,
            nearestSupport: null,
            nearestResistance: null,
          };

    const fiveMinState = classify5mClosedAction(item.closed5m, vpvr1h);

    const isUsable =
      item.dataQuality === 'LIVE' &&
      item.lastClosedPrice !== null &&
      vpvr1h.status === 'LIVE' &&
      fiveMinState.action !== 'UNKNOWN';

    // Derive structural invalidation & targets strictly from real 1h/5m structure (NEVER shrunk for 3R)
    const recent5mWindow = item.closed5m.slice(-6);
    const recent5mLow =
      recent5mWindow.length > 0 ? roundNum(Math.min(...recent5mWindow.map((c) => c.low)), 4) : null;
    const recent5mHigh =
      recent5mWindow.length > 0 ? roundNum(Math.max(...recent5mWindow.map((c) => c.high)), 4) : null;

    const longStructuralStop =
      item.lastClosedPrice !== null && recent5mLow !== null
        ? roundNum(
            vpvr1h.nearestSupport !== null && vpvr1h.nearestSupport < item.lastClosedPrice
              ? Math.min(vpvr1h.nearestSupport, recent5mLow)
              : recent5mLow,
            4
          )
        : null;
    const longStructuralTarget =
      item.feed.customTargetLong ??
      (item.lastClosedPrice !== null
        ? vpvr1h.nearestResistance !== null && vpvr1h.nearestResistance > item.lastClosedPrice
          ? vpvr1h.nearestResistance
          : vpvr1h.vah !== null && vpvr1h.vah > item.lastClosedPrice
            ? vpvr1h.vah
            : vpvr1h.poc !== null && vpvr1h.poc > item.lastClosedPrice
              ? vpvr1h.poc
              : null
        : null);

    const shortStructuralStop =
      item.lastClosedPrice !== null && recent5mHigh !== null
        ? roundNum(
            vpvr1h.nearestResistance !== null && vpvr1h.nearestResistance > item.lastClosedPrice
              ? Math.max(vpvr1h.nearestResistance, recent5mHigh)
              : recent5mHigh,
            4
          )
        : null;
    const shortStructuralTarget =
      item.feed.customTargetShort ??
      (item.lastClosedPrice !== null
        ? vpvr1h.nearestSupport !== null && vpvr1h.nearestSupport < item.lastClosedPrice
          ? vpvr1h.nearestSupport
          : vpvr1h.val !== null && vpvr1h.val < item.lastClosedPrice
            ? vpvr1h.val
            : vpvr1h.poc !== null && vpvr1h.poc < item.lastClosedPrice
              ? vpvr1h.poc
              : null
        : null);

    const defaultBatches: EnvSplitBatchEntry[] =
      item.lastClosedPrice !== null ? [{ price: item.lastClosedPrice, quantity: 1 }] : [];

    const longNetR = computeWeightedSplitBatchNetR({
      side: 'LONG',
      batches:
        item.feed.splitBatchesLong && item.feed.splitBatchesLong.length > 0
          ? item.feed.splitBatchesLong
          : defaultBatches,
      structuralInvalidationPrice: longStructuralStop,
      customStopPrice: item.feed.customStopLong,
      targetPrice: longStructuralTarget,
      minNetR: thresholds.minNetR,
      feeBpsRoundTrip: thresholds.feeBpsRoundTrip,
      slippageBpsRoundTrip: thresholds.slippageBpsRoundTrip,
    });

    const shortNetR = computeWeightedSplitBatchNetR({
      side: 'SHORT',
      batches:
        item.feed.splitBatchesShort && item.feed.splitBatchesShort.length > 0
          ? item.feed.splitBatchesShort
          : defaultBatches,
      structuralInvalidationPrice: shortStructuralStop,
      customStopPrice: item.feed.customStopShort,
      targetPrice: shortStructuralTarget,
      minNetR: thresholds.minNetR,
      feeBpsRoundTrip: thresholds.feeBpsRoundTrip,
      slippageBpsRoundTrip: thresholds.slippageBpsRoundTrip,
    });

    const longDecision = gradeDirectionalSide({
      side: 'LONG',
      isUsable,
      dataWarning: item.dataWarning,
      marketRegime,
      excess15mPct: item.excess15mPct,
      excess30mPct: item.excess30mPct,
      sectorSynchrony: sectorInfo?.synchrony ?? 'UNKNOWN',
      fiveMinAction: fiveMinState.action,
      keyLevel: fiveMinState.referenceLevel ?? vpvr1h.poc,
      keyLevelLabel: fiveMinState.referenceLabel,
      eventWindow,
      netRResult: longNetR,
      thresholds,
      leverageFactor: item.identity.leverageFactor,
    });

    const shortDecision = gradeDirectionalSide({
      side: 'SHORT',
      isUsable,
      dataWarning: item.dataWarning,
      marketRegime,
      excess15mPct: item.excess15mPct,
      excess30mPct: item.excess30mPct,
      sectorSynchrony: sectorInfo?.synchrony ?? 'UNKNOWN',
      fiveMinAction: fiveMinState.action,
      keyLevel: fiveMinState.referenceLevel ?? vpvr1h.poc,
      keyLevelLabel: fiveMinState.referenceLabel,
      eventWindow,
      netRResult: shortNetR,
      thresholds,
      leverageFactor: item.identity.leverageFactor,
    });

    symbols.push({
      identity: item.identity,
      dataQuality: !isUsable && item.dataQuality === 'LIVE' ? vpvr1h.status : item.dataQuality,
      dataWarning:
        item.dataWarning ??
        (vpvr1h.status !== 'LIVE' ? '1h 筹码峰样本不足，部分结构位标为未知' : undefined),
      lastClosedPrice: item.lastClosedPrice,
      closedBarTimeMs: item.closedBarTimeMs,
      closedBarBeijing: item.closedBarTimeMs !== null ? formatBeijingTime(item.closedBarTimeMs) : null,
      closedBarUsEastern:
        item.closedBarTimeMs !== null ? formatUsEasternTime(item.closedBarTimeMs) : null,
      latencyMs: item.latencyMs,
      ret5mPct: item.ret5mPct,
      ret15mPct: item.ret15mPct,
      ret30mPct: item.ret30mPct,
      excessVsQqq5mPct: item.excess5mPct,
      excessVsQqq15mPct: item.excess15mPct,
      excessVsQqq30mPct: item.excess30mPct,
      sectorRank: sectorInfo?.rank ?? null,
      sectorSynchrony: sectorInfo?.synchrony ?? 'UNKNOWN',
      vpvr1h,
      fiveMinState,
      eventWindow,
      longDecision,
      shortDecision,
    });
  }

  // Sort symbols cleanly: actionable candidates first, then by 15m excess return descending
  const gradeRank: Record<EnvCandidateGrade, number> = {
    PRIORITY_CANDIDATE: 4,
    SECONDARY_CANDIDATE: 3,
    WATCH_ONLY: 2,
    BLOCKED: 1,
    UNKNOWN: 0,
  };
  symbols.sort((a, b) => {
    const aBest = Math.max(gradeRank[a.longDecision.grade], gradeRank[a.shortDecision.grade]);
    const bBest = Math.max(gradeRank[b.longDecision.grade], gradeRank[b.shortDecision.grade]);
    if (bBest !== aBest) return bBest - aBest;
    return (b.excessVsQqq15mPct ?? -999) - (a.excessVsQqq15mPct ?? -999);
  });

  const summaryCounts = {
    longPriority: symbols.filter((s) => s.longDecision.grade === 'PRIORITY_CANDIDATE').length,
    longSecondary: symbols.filter((s) => s.longDecision.grade === 'SECONDARY_CANDIDATE').length,
    shortPriority: symbols.filter((s) => s.shortDecision.grade === 'PRIORITY_CANDIDATE').length,
    shortSecondary: symbols.filter((s) => s.shortDecision.grade === 'SECONDARY_CANDIDATE').length,
    watchOnly: symbols.filter(
      (s) =>
        s.longDecision.grade !== 'PRIORITY_CANDIDATE' &&
        s.longDecision.grade !== 'SECONDARY_CANDIDATE' &&
        s.shortDecision.grade !== 'PRIORITY_CANDIDATE' &&
        s.shortDecision.grade !== 'SECONDARY_CANDIDATE' &&
        (s.longDecision.grade === 'WATCH_ONLY' || s.shortDecision.grade === 'WATCH_ONLY')
    ).length,
    blockedOrUnknown: symbols.filter(
      (s) =>
        (s.longDecision.grade === 'BLOCKED' || s.longDecision.grade === 'UNKNOWN') &&
        (s.shortDecision.grade === 'BLOCKED' || s.shortDecision.grade === 'UNKNOWN')
    ).length,
  };

  return {
    readOnlyMode: true,
    tradingWriteCapability: false,
    generatedAtMs: nowMs,
    generatedUtc: formatUtcTime(nowMs),
    generatedBeijing: formatBeijingTime(nowMs),
    generatedUsEastern: formatUsEasternTime(nowMs),
    marketRegime,
    marketRegimeSummary,
    eventSourceStatus,
    eventSourceNote,
    thresholds,
    benchmark,
    breadth,
    sectorRankings,
    symbols,
    rejectedInputs,
    summaryCounts,
  };
}

function gradeDirectionalSide(params: {
  side: 'LONG' | 'SHORT';
  isUsable: boolean;
  dataWarning?: string;
  marketRegime: EnvMarketRegime;
  excess15mPct: number | null;
  excess30mPct: number | null;
  sectorSynchrony: EnvSectorSynchrony;
  fiveMinAction: EnvFiveMinAction;
  keyLevel: number | null;
  keyLevelLabel: string;
  eventWindow: EnvSymbolEvaluation['eventWindow'];
  netRResult: EnvWeightedNetRResult;
  thresholds: EnvFilterThresholds;
  leverageFactor: number;
}): EnvDirectionalGrade {
  const {
    side,
    isUsable,
    dataWarning,
    marketRegime,
    excess15mPct,
    excess30mPct,
    sectorSynchrony,
    fiveMinAction,
    keyLevel,
    keyLevelLabel,
    eventWindow,
    netRResult,
    thresholds,
    leverageFactor,
  } = params;

  const isLong = side === 'LONG';
  const invalidationPrice = netRResult.stopLossPrice;
  const invalidationCondition =
    invalidationPrice !== null
      ? isLong
        ? `5m 收盘有效跌破结构失效位 ${invalidationPrice} 则做多失效`
        : `5m 收盘有效站上结构失效位 ${invalidationPrice} 则做空失效`
      : '缺少可靠结构失效位，不可判定';

  if (!isUsable || marketRegime === 'UNKNOWN' || excess15mPct === null) {
    return {
      side,
      grade: 'UNKNOWN',
      reasons: [dataWarning ?? '行情/大盘/筹码峰样本缺失或冲突，无法分级（不用假数据兜底）'],
      keyLevel,
      keyLevelLabel,
      invalidationPrice,
      invalidationCondition,
      netRResult,
    };
  }

  const reasons: string[] = [];
  if (leverageFactor > 1) {
    reasons.push(`注意：该合约为 ${leverageFactor}x 杠杆ETF映射标的，波动损耗与正股1x合约不同`);
  }

  const rsThresh = thresholds.relativeStrengthThresholdPct;
  const isRelStrong = excess15mPct >= rsThresh || (excess15mPct > 0 && (excess30mPct ?? 0) >= rsThresh);
  const isRelWeak = excess15mPct <= -rsThresh || (excess15mPct < 0 && (excess30mPct ?? 0) <= -rsThresh);

  const longStructureConfirmed =
    fiveMinAction === 'RECLAIM' ||
    fiveMinAction === 'PULLBACK_HOLD' ||
    fiveMinAction === 'BREAKOUT';
  const shortStructureConfirmed =
    fiveMinAction === 'BREAKDOWN' || fiveMinAction === 'REJECTION';

  // HARD RULE 1 (Symmetric):
  // - LONG: Weak market + weak stock (excess < 0) + NOT reclaimed -> BLOCKED (never long candidate!)
  // - SHORT: Strong market + strong stock (excess > 0) + NOT broken down/rejected -> BLOCKED (never short candidate!)
  if (isLong && marketRegime === 'WEAK' && excess15mPct < 0 && !longStructureConfirmed) {
    reasons.push(
      `弱市弱股未收复拦截：大盘弱势且相对QQQ超额 ${excess15mPct}%，5m 形态为 ${fiveMinAction} 未收复 ${keyLevelLabel}，不列为做多候选`
    );
    return {
      side,
      grade: 'BLOCKED',
      reasons,
      keyLevel,
      keyLevelLabel,
      invalidationPrice,
      invalidationCondition,
      netRResult,
    };
  }

  if (!isLong && marketRegime === 'STRONG' && excess15mPct > 0 && !shortStructureConfirmed) {
    reasons.push(
      `强市强股未破位拦截：大盘强势且相对QQQ超额 +${excess15mPct}%，5m 形态为 ${fiveMinAction} 未跌破/受阻，不列为做空候选`
    );
    return {
      side,
      grade: 'BLOCKED',
      reasons,
      keyLevel,
      keyLevelLabel,
      invalidationPrice,
      invalidationCondition,
      netRResult,
    };
  }

  // HARD RULE 2: Active earnings/macro blackout window -> BLOCKED/WATCH_ONLY
  if (
    eventWindow.state === 'EARNINGS_BLACKOUT' ||
    eventWindow.state === 'MACRO_BLACKOUT' ||
    eventWindow.state === 'BOTH_BLACKOUT'
  ) {
    reasons.push(`事件风险窗口拦截：${eventWindow.summary}，仅观察不开新仓`);
    return {
      side,
      grade: 'WATCH_ONLY',
      reasons,
      keyLevel,
      keyLevelLabel,
      invalidationPrice,
      invalidationCondition,
      netRResult,
    };
  }

  // Evaluate directional confluence symmetrically
  const structureOk = isLong ? longStructureConfirmed : shortStructureConfirmed;
  const alignedRegime = isLong ? marketRegime === 'STRONG' : marketRegime === 'WEAK';
  const counterRegime = isLong ? marketRegime === 'WEAK' : marketRegime === 'STRONG';
  const alignedRs = isLong ? isRelStrong : isRelWeak;
  const alignedSector = isLong ? sectorSynchrony === 'SYNC_UP' : sectorSynchrony === 'SYNC_DOWN';

  if (!structureOk) {
    reasons.push(
      isLong
        ? `5m 收盘尚未出现收复/回踩守住/突破确认（当前 ${fiveMinAction}），仅观察`
        : `5m 收盘尚未出现跌破/受阻回落确认（当前 ${fiveMinAction}），仅观察`
    );
    return {
      side,
      grade: 'WATCH_ONLY',
      reasons,
      keyLevel,
      keyLevelLabel,
      invalidationPrice,
      invalidationCondition,
      netRResult,
    };
  }

  // Structure IS confirmed; determine preliminary tier before Net R & Event Source gates
  let grade: EnvCandidateGrade = 'WATCH_ONLY';

  if (alignedRegime && alignedRs) {
    grade = 'PRIORITY_CANDIDATE';
    reasons.push(
      isLong
        ? `顺势强股共振：强市 + 相对QQQ超额 +${excess15mPct}% + 5m ${fiveMinAction}`
        : `顺势弱股共振：弱市 + 相对QQQ超额 ${excess15mPct}% + 5m ${fiveMinAction}`
    );
  } else if (counterRegime && alignedRs) {
    // Counter-trend strong stock (in weak market) OR counter-trend weak stock (in strong market)
    grade = alignedSector ? 'PRIORITY_CANDIDATE' : 'SECONDARY_CANDIDATE';
    reasons.push(
      isLong
        ? `逆势强股：弱市环境下相对QQQ超额 +${excess15mPct}% 且 5m 已 ${fiveMinAction} 关键位（需注意大盘逆风）`
        : `逆势弱股：强市环境下相对QQQ弱势 ${excess15mPct}% 且 5m 已 ${fiveMinAction} 关键位（需注意大盘逆风）`
    );
  } else if (alignedRegime || alignedRs || alignedSector) {
    grade = 'SECONDARY_CANDIDATE';
    reasons.push(
      isLong
        ? `中性/部分共振做多：相对QQQ ${excess15mPct >= 0 ? '+' : ''}${excess15mPct}% + 5m ${fiveMinAction}`
        : `中性/部分共振做空：相对QQQ ${excess15mPct >= 0 ? '+' : ''}${excess15mPct}% + 5m ${fiveMinAction}`
    );
  } else {
    grade = 'WATCH_ONLY';
    reasons.push(
      isLong
        ? `相对QQQ偏弱(${excess15mPct}%)且板块未同步走强，仅观察`
        : `相对QQQ偏强(+${excess15mPct}%)且板块未同步走弱，仅观察`
    );
  }

  // HARD RULE 3: Net R after two-sided fees + slippage MUST meet minNetR (default 3.0)
  // Missing R data or netR < minNetR -> STRICTLY downgrade to WATCH_ONLY (never shrink SL!)
  if (grade === 'PRIORITY_CANDIDATE' || grade === 'SECONDARY_CANDIDATE') {
    if (!netRResult.meetsMinNetR) {
      grade = 'WATCH_ONLY';
      reasons.push(netRResult.reason);
    } else {
      reasons.push(netRResult.reason);
    }
  }

  // HARD RULE 4: Missing / stale / conflicting event source -> explicitly flag and cap PRIORITY -> SECONDARY or WATCH_ONLY
  if (eventWindow.state === 'UNKNOWN') {
    reasons.push(`风险提示：${eventWindow.summary}（人工核验财报/宏观日程前降级观察）`);
    if (grade === 'PRIORITY_CANDIDATE' || grade === 'SECONDARY_CANDIDATE') {
      grade = 'WATCH_ONLY';
    }
  }

  return {
    side,
    grade,
    reasons,
    keyLevel,
    keyLevelLabel,
    invalidationPrice,
    invalidationCondition,
    netRResult,
  };
}
