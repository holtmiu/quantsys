import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowRightLeft,
  ArrowUpRight,
  Crosshair,
  Loader2,
  Maximize2,
  Pause,
  Play,
  Radar,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatFundingRatePct } from '../quant/derivativesOverlay';
import {
  isSignalActionableForOrder,
  resolveSignalActionability,
} from '../quant/priceAlerts';
import {
  RADAR_BUCKET_META,
  RADAR_BUCKET_ORDER,
  computeSignalStateTransitions,
  evaluateOpportunityQuality,
  type SignalStateTransition,
} from '../quant/opportunityLifecycle';
import { describeInstrument } from '../quant/instrument';
import type {
  AddPositionPlan,
  ChartAiPriceLevel,
  DerivativesSentimentSnapshot,
  MarketTicker,
  OverlayModulationVerdict,
  RadarBucketCategory,
  RadarRotationCandidate,
  RadarScanResult,
  RadarSignalItem,
  RadarThresholds,
  RadarTicketPrefill,
  SymbolId,
  Timeframe,
} from '../quant/types';

interface StrategyRadarPanelProps {
  scanResult: RadarScanResult | null;
  scanning: boolean;
  autoScanEnabled: boolean;
  scanTimeframe: Timeframe;
  activeChartTimeframe?: Timeframe;
  syncChartTimeframe?: boolean;
  scanIntervalSec: number;
  thresholds: RadarThresholds;
  soundEnabled: boolean;
  monitoredSymbols: SymbolId[];
  availableSymbols: Array<{ symbol: SymbolId; name: string; isHeld: boolean }>;
  tickers?: Record<SymbolId, MarketTicker>;
  derivatives?: DerivativesSentimentSnapshot | null;
  overlayVerdict?: OverlayModulationVerdict | null;
  macroBlackoutActive?: boolean;
  onToggleMacroBlackout?: () => void;
  onToggleAutoScan: () => void;
  onToggleSyncChartTimeframe?: () => void;
  onChangeScanTimeframe: (tf: Timeframe) => void;
  onChangeScanInterval: (sec: number) => void;
  onChangeThresholds: (next: RadarThresholds) => void;
  onToggleSound: () => void;
  onToggleSymbol: (sym: SymbolId) => void;
  onScanNow: () => void;
  onApplyPrefill: (prefill: RadarTicketPrefill) => void;
  onPinLevelOnChart: (symbol: SymbolId, level: ChartAiPriceLevel) => void;
  onJumpToSymbol: (symbol: SymbolId) => void;
  onAskAiAboutSignal: (symbol: SymbolId, prompt: string) => void;
  onPopoutFloating?: () => void;
}

const RADAR_TIMEFRAMES: Timeframe[] = ['5m', '15m', '1h', '4h', '1d'];
const INTERVAL_OPTIONS = [
  { sec: 15, label: '15秒' },
  { sec: 30, label: '30秒' },
  { sec: 60, label: '60秒' },
  { sec: 120, label: '2分钟' },
];

const SENSITIVITY_PRESETS: Array<{ label: string; thresholds: RadarThresholds }> = [
  { label: '敏锐 (-2.5%)', thresholds: { dropAlertPct: 2.5, costDrawdownAlertPct: 3.0, volumeSpikeMin: 1.7 } },
  { label: '标准 (-3.5%)', thresholds: { dropAlertPct: 3.5, costDrawdownAlertPct: 4.5, volumeSpikeMin: 2.0 } },
  { label: '稳健 (-5.5%)', thresholds: { dropAlertPct: 5.5, costDrawdownAlertPct: 7.0, volumeSpikeMin: 2.5 } },
];

function fmtNum(val: number, precision: number): string {
  return val.toLocaleString('en-US', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}

export function StrategyRadarPanel({
  scanResult,
  scanning,
  autoScanEnabled,
  scanTimeframe,
  activeChartTimeframe,
  syncChartTimeframe = false,
  scanIntervalSec,
  thresholds,
  soundEnabled,
  monitoredSymbols,
  availableSymbols,
  tickers,
  derivatives,
  overlayVerdict,
  macroBlackoutActive = false,
  onToggleMacroBlackout,
  onToggleAutoScan,
  onToggleSyncChartTimeframe,
  onChangeScanTimeframe,
  onChangeScanInterval,
  onChangeThresholds,
  onToggleSound,
  onToggleSymbol,
  onScanNow,
  onApplyPrefill,
  onPinLevelOnChart,
  onJumpToSymbol,
  onAskAiAboutSignal,
  onPopoutFloating,
}: StrategyRadarPanelProps) {
  const [subView, setSubView] = useState<'all' | 'reduce' | 'rotation' | 'add_map'>('all');
  const [selectedBucket, setSelectedBucket] = useState<RadarBucketCategory | 'ALL'>('ALL');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'LONG' | 'SHORT' | 'NEUTRAL'>('ALL');
  const [instrumentFilter, setInstrumentFilter] = useState<'ALL' | 'PERP' | 'US_EQUITY' | 'SPOT'>('ALL');
  const [distanceFilter, setDistanceFilter] = useState<'ALL' | 'LE_1' | 'LE_2'>('ALL');
  const [showTransitions, setShowTransitions] = useState(false);
  const [transitionLog, setTransitionLog] = useState<SignalStateTransition[]>([]);
  const prevSignalsRef = useRef<RadarSignalItem[]>([]);
  const [showSymbolPicker, setShowSymbolPicker] = useState(false);

  const rawSignals = scanResult?.signals ?? [];
  const signals = useMemo(() => {
    const qqqChg = tickers?.['QQQ.US']?.change24hPct ?? null;
    const spyChg = tickers?.['SPY.US']?.change24hPct ?? null;
    return rawSignals.map((sig) =>
      sig.opportunityProfile
        ? sig
        : {
            ...sig,
            opportunityProfile: evaluateOpportunityQuality({
              signal: sig,
              benchmarkChange24hPct: { qqq: qqqChg, spy: spyChg },
              allSignalsForSymbol: rawSignals.filter((s) => s.symbol === sig.symbol),
            }),
          }
    );
  }, [rawSignals, tickers]);

  useEffect(() => {
    if (signals.length === 0) return;
    const nextTransitions = computeSignalStateTransitions({
      previousSignals: prevSignalsRef.current,
      currentSignals: signals,
    });
    prevSignalsRef.current = signals;
    if (nextTransitions.length > 0) {
      setTransitionLog((prev) => [...nextTransitions, ...prev].slice(0, 30));
    }
  }, [signals]);

  const addPlans = scanResult?.addPlans ?? [];
  const shortCandidates = scanResult?.rotationShortCandidates ?? [];
  const longCandidates = scanResult?.rotationLongCandidates ?? [];

  const reduceSignals = useMemo(
    () => signals.filter((s) => s.kind === 'REDUCE_RISK' || s.kind === 'PROFIT_PROTECT'),
    [signals]
  );

  const bucketCounts = useMemo(() => {
    const counts: Record<RadarBucketCategory, number> = {
      HOLDING_RISK: 0,
      TRIGGERED: 0,
      NEAR_TRIGGER: 0,
      TREND_ANOMALY: 0,
      WAITING_PULLBACK: 0,
      INVALIDATED: 0,
    };
    for (const s of signals) {
      const b = s.opportunityProfile?.bucket ?? 'WAITING_PULLBACK';
      counts[b] = (counts[b] ?? 0) + 1;
    }
    return counts;
  }, [signals]);

  const filteredSignals = useMemo(() => {
    let base = subView === 'reduce' ? reduceSignals : signals;
    if (subView === 'all' && selectedBucket !== 'ALL') {
      base = base.filter((s) => (s.opportunityProfile?.bucket ?? 'WAITING_PULLBACK') === selectedBucket);
    }
    if (directionFilter !== 'ALL') {
      base = base.filter((s) => {
        const dir =
          s.signalDirection ??
          (s.tradeSetup?.direction === 'SELL'
            ? 'SHORT'
            : s.tradeSetup?.direction === 'BUY'
              ? 'LONG'
              : 'NEUTRAL');
        return dir === directionFilter;
      });
    }
    if (instrumentFilter !== 'ALL') {
      base = base.filter((s) => {
        const desc = describeInstrument(s.symbol);
        if (instrumentFilter === 'PERP') {
          return (
            desc.category === 'CRYPTO_PERP' ||
            desc.category === 'BINANCE_EQUITY_PERP' ||
            desc.category === 'COMMODITY_PERP'
          );
        }
        if (instrumentFilter === 'US_EQUITY') return desc.category === 'US_EQUITY';
        return desc.category === 'CRYPTO_SPOT' || desc.category === 'BINANCE_TOKENIZED_SPOT';
      });
    }
    if (distanceFilter !== 'ALL') {
      const maxDist = distanceFilter === 'LE_1' ? 1.0 : 2.0;
      base = base.filter((s) => {
        const d = s.opportunityProfile?.entryDistancePct ?? s.strikeDistancePct;
        return typeof d === 'number' && d <= maxDist;
      });
    }
    return base;
  }, [subView, reduceSignals, signals, selectedBucket, directionFilter, instrumentFilter, distanceFilter]);

  const activePresetLabel =
    SENSITIVITY_PRESETS.find((p) => p.thresholds.dropAlertPct === thresholds.dropAlertPct)?.label ??
    `自定义 (-${thresholds.dropAlertPct}%)`;

  const triggerPrefillFromReduce = (sig: RadarSignalItem) => {
    const qty = sig.holdingContext?.suggestedTrimQty;
    onApplyPrefill({
      id: `prefill-${sig.id}-${Date.now()}`,
      symbol: sig.symbol,
      side: 'SELL',
      orderType: 'LIMIT',
      limitPrice: sig.currentPrice,
      quantity: qty,
      badge: `雷达减仓 ${sig.holdingContext?.suggestedTrimPct ?? 30}%`,
      reason: `${sig.symbol} 触发急跌/回撤风控预警，已预填分批减仓卖单（需你核对后手动确认下单）`,
      pinLevel: {
        label: '减仓观察位',
        price: sig.currentPrice,
        kind: 'RESISTANCE',
        reason: sig.headline,
      },
    });
  };

  const triggerPrefillFromRotation = (
    cand: RadarRotationCandidate,
    overrideMarketType?: 'SPOT' | 'FUTURES'
  ) => {
    const isShort = cand.direction === 'SHORT';
    const isPullback = cand.entryMode === 'PULLBACK_LIMIT';
    const resolvedMarketType: 'SPOT' | 'FUTURES' = isShort
      ? 'FUTURES'
      : overrideMarketType ?? 'SPOT';
    onApplyPrefill({
      id: `prefill-${cand.id}-${resolvedMarketType}-${Date.now()}`,
      symbol: cand.targetSymbol,
      timeframe: scanTimeframe,
      side: isShort ? 'SELL' : 'BUY',
      marketType: resolvedMarketType,
      futuresAction:
        resolvedMarketType === 'FUTURES' ? (isShort ? 'OPEN_SHORT' : 'OPEN_LONG') : undefined,
      leverage: resolvedMarketType === 'FUTURES' ? (isShort ? 1 : 2) : undefined,
      orderType: 'LIMIT',
      limitPrice: cand.entryPrice,
      allocationPct: 0.25,
      allowFuturesAutoRoute: !isShort && !overrideMarketType,
      stopLossPrice: cand.stopLossPrice,
      takeProfitPrice: cand.tp1Price ?? cand.targetPrice,
      takeProfit2Price: cand.tp2Price ?? cand.targetPrice,
      badge: isShort
        ? '反抽遇阻短空观察 (合约 1x · 自动带止损)'
        : resolvedMarketType === 'FUTURES'
          ? '永续合约开多 (默认 2x · 自动带结构止损)'
          : isPullback
            ? '强势回调挂单 (勿追高 · 自动带结构止损)'
            : '轮动顺势做多 (自动带结构止损)',
      reason: `${cand.headline} · 止损 ${fmtNum(cand.stopLossPrice, cand.precision)} / 目标 ${fmtNum(cand.tp1Price ?? cand.targetPrice, cand.precision)} (盈亏比 ${cand.riskRewardRatio}:1)`,
      pinLevel: {
        label: isShort ? '参考空点' : isPullback ? '回调限价买点' : '参考买点',
        price: cand.entryPrice,
        kind: isShort ? 'RESISTANCE' : 'SUPPORT',
        reason: cand.entryBasis ?? cand.reasons[0] ?? cand.headline,
      },
    });
  };

  const triggerPrefillFromAddTier = (plan: AddPositionPlan, tierIdx: 0 | 1) => {
    const tier = plan.tiers[tierIdx];
    if (!tier) return;
    const suggestedQty =
      plan.holdingQty > 0
        ? Number((plan.holdingQty * (tier.suggestedAddRatioPct / 100)).toFixed(4))
        : undefined;
    onApplyPrefill({
      id: `prefill-add-${plan.symbol}-${tier.tier}-${Date.now()}`,
      symbol: plan.symbol,
      side: 'BUY',
      orderType: 'LIMIT',
      limitPrice: tier.price,
      quantity: suggestedQty,
      allocationPct: tier.suggestedAddRatioPct / 100,
      allowFuturesAutoRoute: true,
      badge: `第${tier.tier}批限价加仓`,
      reason: `${plan.symbol} ${tier.label}（${tier.basis}），若成交预计均价${
        tier.projectedAvgCost !== null
          ? `降至 ${fmtNum(tier.projectedAvgCost, plan.precision)}`
          : '更优'
      }；跌破 ${fmtNum(plan.invalidationPrice, plan.precision)} 取消补仓。`,
      pinLevel: {
        label: `第${tier.tier}批加仓位`,
        price: tier.price,
        kind: 'SUPPORT',
        reason: tier.basis,
      },
    });
  };

  return (
    <div className="divide-y divide-[#181C26]" data-testid="strategy-radar-panel">
      {/* Top Control & Automation Strip */}
      <div className="px-5 py-2.5 bg-[#0B0D13] flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleAutoScan}
            aria-label={autoScanEnabled ? '暂停自动盯盘雷达' : '开启自动盯盘雷达'}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] font-medium transition-colors ${
              autoScanEnabled
                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                : 'border-[#2A3040] bg-[#141720] text-neutral-400 hover:text-white'
            }`}
          >
            {autoScanEnabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            <span>{autoScanEnabled ? '自动盯盘中' : '盯盘已暂停'}</span>
          </button>

          <div
            className="inline-flex items-center bg-[#090A0D] border border-[#222631] rounded p-0.5"
            role="group"
            aria-label="雷达扫描周期"
          >
            {RADAR_TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onChangeScanTimeframe(tf)}
                className={`px-2 py-0.5 text-[11px] font-mono rounded transition-colors ${
                  scanTimeframe === tf
                    ? 'bg-[#2563EB] text-white font-medium'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          {onToggleSyncChartTimeframe && (
            <button
              type="button"
              onClick={onToggleSyncChartTimeframe}
              title="开启后，切换主图 5m/15m/1h/4h/1d 周期时雷达会自动跟随同步"
              className={`px-2 py-1 rounded border text-[11px] transition-colors ${
                syncChartTimeframe
                  ? 'border-sky-500/45 bg-sky-500/15 text-sky-300'
                  : 'border-[#252A38] bg-[#12151E] text-neutral-400 hover:text-white'
              }`}
            >
              {syncChartTimeframe
                ? `跟随主图 (${activeChartTimeframe ?? scanTimeframe})`
                : '独立周期'}
            </button>
          )}

          <select
            aria-label="雷达扫描频率"
            value={scanIntervalSec}
            onChange={(e) => onChangeScanInterval(Number(e.target.value))}
            className="bg-[#12151E] border border-[#252A38] rounded px-2 py-1 text-[11px] text-neutral-300 outline-none focus:border-sky-500"
          >
            {INTERVAL_OPTIONS.map((opt) => (
              <option key={opt.sec} value={opt.sec}>
                每 {opt.label}
              </option>
            ))}
          </select>

          <select
            aria-label="急跌与异动预警灵敏度"
            value={activePresetLabel}
            onChange={(e) => {
              const found = SENSITIVITY_PRESETS.find((p) => p.label === e.target.value);
              if (found) onChangeThresholds(found.thresholds);
            }}
            className="bg-[#12151E] border border-[#252A38] rounded px-2 py-1 text-[11px] text-neutral-300 outline-none focus:border-sky-500"
          >
            {SENSITIVITY_PRESETS.map((p) => (
              <option key={p.label} value={p.label}>
                预警: {p.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setShowSymbolPicker((v) => !v)}
            aria-label="管理雷达监控标的"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors ${
              showSymbolPicker
                ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                : 'border-[#252A38] bg-[#12151E] text-neutral-300 hover:text-white'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>监控标的 ({monitoredSymbols.length}/24)</span>
          </button>

          <button
            type="button"
            onClick={onToggleSound}
            aria-label={soundEnabled ? '关闭预警提示音' : '开启预警提示音'}
            title={soundEnabled ? '预警提示音已开启' : '预警提示音已静音'}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors ${
              soundEnabled
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                : 'border-[#252A38] bg-[#12151E] text-neutral-400 hover:text-white'
            }`}
          >
            {soundEnabled ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
            <span>{soundEnabled ? '提示音开' : '静音'}</span>
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          {scanResult && (
            <span className="text-[11px] font-mono text-neutral-500 hidden md:inline">
              上次扫描{' '}
              {new Date(scanResult.scannedAt * 1000).toLocaleTimeString('zh-CN', { hour12: false })}
            </span>
          )}
          {onPopoutFloating && (
            <button
              type="button"
              onClick={onPopoutFloating}
              aria-label="以悬浮弹窗打开盯盘雷达"
              title="以悬浮弹窗打开雷达，不遮挡底部持仓与委托明细"
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 text-[11px] font-medium transition-colors"
            >
              <Maximize2 className="h-3 w-3" />
              <span>悬浮弹窗</span>
            </button>
          )}
          <button
            type="button"
            onClick={onScanNow}
            disabled={scanning}
            aria-label="立即扫描全市场盯盘雷达"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#2563EB] hover:bg-[#3B82F6] text-white text-[11px] font-medium transition-colors disabled:opacity-50"
          >
            {scanning ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
            <span>{scanning ? '扫描中...' : '立即扫描'}</span>
          </button>
        </div>
      </div>

      {/* Decoupled Macro + Derivatives Crowding + News Overlay Strip */}
      {overlayVerdict && (
        <div
          data-testid="radar-overlay-bar"
          className="px-5 py-2 bg-[#090C13] flex flex-wrap items-center justify-between gap-2 text-[11px]"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`px-1.5 py-0.5 rounded border font-semibold ${
                overlayVerdict.regime === 'MACRO_BLACKOUT'
                  ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                  : overlayVerdict.regime === 'SHORT_SQUEEZE_RISK'
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                    : overlayVerdict.regime === 'LONG_OVERHEAT_RISK'
                      ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                      : 'border-sky-500/35 bg-sky-500/10 text-sky-300'
              }`}
            >
              {overlayVerdict.label}
            </span>
            {overlayVerdict.sessionLabel && (
              <span
                data-testid="radar-session-badge"
                className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                  overlayVerdict.sessionRegime === 'US_ETF_ACTIVE'
                    ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200'
                    : overlayVerdict.sessionRegime === 'WEEKEND_VACUUM'
                      ? 'border-purple-500/40 bg-purple-500/15 text-purple-200'
                      : 'border-[#252A38] bg-[#12151E] text-neutral-400'
                }`}
              >
                {overlayVerdict.sessionLabel}
              </span>
            )}
            {overlayVerdict.cmeReferencePrice !== null &&
              overlayVerdict.cmeReferencePrice !== undefined && (
                <span
                  data-testid="radar-cme-badge"
                  className="px-1.5 py-0.5 rounded border border-purple-500/35 bg-purple-500/10 text-purple-200 font-mono text-[10px] tabular-nums"
                  title={overlayVerdict.cmeGapNote ?? undefined}
                >
                  CME基准{' '}
                  {overlayVerdict.cmeReferencePrice >= 100
                    ? overlayVerdict.cmeReferencePrice.toFixed(2)
                    : overlayVerdict.cmeReferencePrice.toFixed(4)}
                  {overlayVerdict.cmeGapPct !== null && overlayVerdict.cmeGapPct !== undefined
                    ? ` (${overlayVerdict.cmeGapPct >= 0 ? '+' : ''}${overlayVerdict.cmeGapPct.toFixed(2)}%)`
                    : ''}
                </span>
              )}
            {derivatives?.supported && derivatives.fundingRate !== null && (
              <span className="font-mono tabular-nums text-neutral-400">
                {derivatives.futuresPair} 费率{' '}
                <strong className={derivatives.fundingRate < 0 ? 'text-[#0ECB81]' : 'text-neutral-200'}>
                  {formatFundingRatePct(derivatives.fundingRate)}
                </strong>
                {derivatives.oiChangePct24h !== null && (
                  <>
                    {' '}· 24h OI{' '}
                    <strong className={derivatives.oiChangePct24h >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}>
                      {derivatives.oiChangePct24h >= 0 ? '+' : ''}
                      {derivatives.oiChangePct24h.toFixed(1)}%
                    </strong>
                  </>
                )}
                {derivatives.globalLongShortRatio !== null && (
                  <>
                    {' '}· 多空比 <strong className="text-neutral-200">{derivatives.globalLongShortRatio.toFixed(2)}</strong>
                  </>
                )}
                {derivatives.orderbookImbalanceRatio !== null &&
                  derivatives.orderbookImbalanceRatio !== undefined && (
                    <>
                      {' '}· ±1%盘口 Bid/Ask{' '}
                      <strong
                        className={
                          derivatives.orderbookImbalanceRatio >= 1.35
                            ? 'text-[#0ECB81]'
                            : derivatives.orderbookImbalanceRatio <= 0.72
                              ? 'text-[#F6465D]'
                              : 'text-neutral-200'
                        }
                        title={overlayVerdict.orderbookTag ?? undefined}
                      >
                        {derivatives.orderbookImbalanceRatio.toFixed(2)}x
                      </strong>
                    </>
                  )}
              </span>
            )}
            {overlayVerdict.orderbookTag && (
              <span
                data-testid="radar-orderbook-tag"
                className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                  (overlayVerdict.orderbookImbalanceRatio ?? 1) >= 1.35
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                }`}
              >
                {overlayVerdict.orderbookTag}
              </span>
            )}
            <span className="text-neutral-400">
              {overlayVerdict.pricedInNote ?? overlayVerdict.summary}
            </span>
          </div>
          {onToggleMacroBlackout && (
            <button
              type="button"
              onClick={onToggleMacroBlackout}
              className={`px-2 py-0.5 rounded border text-[10px] font-medium transition-colors shrink-0 ${
                macroBlackoutActive
                  ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                  : 'border-[#252A38] bg-[#12151E] text-neutral-400 hover:text-amber-200 hover:border-amber-500/40'
              }`}
            >
              {macroBlackoutActive ? '静默闸门开启中' : 'CPI/FOMC 静默闸门'}
            </button>
          )}
        </div>
      )}

      {/* Optional Collapsible Symbol Watch Pool Editor */}
      {showSymbolPicker && (
        <div
          data-testid="radar-symbol-picker"
          className="px-5 py-2.5 bg-[#0F121A] flex flex-wrap items-center gap-1.5 text-[11px]"
        >
          <span className="text-neutral-400 mr-1">
            勾选参与自动盯盘的标的（最多 24 个 · 当前已选 {monitoredSymbols.length}/24 · 持仓自动纳入）：
          </span>
          {availableSymbols.map((item) => {
            const active = monitoredSymbols.includes(item.symbol);
            return (
              <button
                key={item.symbol}
                type="button"
                data-testid={`radar-sym-toggle-${item.symbol}`}
                aria-pressed={active}
                onClick={() => onToggleSymbol(item.symbol)}
                className={`px-2 py-0.5 rounded border font-mono transition-colors ${
                  active
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                    : 'border-[#252A38] bg-[#141720] text-neutral-500 hover:text-neutral-200'
                }`}
              >
                {item.symbol}
                {item.isHeld && <span className="ml-1 font-sans text-amber-300">持</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* Sub-Navigation Pills + Advisory Disclaimer */}
      <div className="px-5 py-2 bg-[#0D1017] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="雷达视图筛选">
          <button
            type="button"
            onClick={() => setSubView('all')}
            className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
              subView === 'all'
                ? 'bg-[#1D2433] text-white border border-sky-500/40'
                : 'text-neutral-400 hover:text-white border border-transparent'
            }`}
          >
            全部信号 ({signals.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView('reduce')}
            className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
              subView === 'reduce'
                ? 'bg-[#29171B] text-rose-200 border border-rose-500/45'
                : 'text-neutral-400 hover:text-white border border-transparent'
            }`}
          >
            持仓减仓预警 ({reduceSignals.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView('rotation')}
            className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
              subView === 'rotation'
                ? 'bg-[#1A2033] text-amber-200 border border-amber-500/45'
                : 'text-neutral-400 hover:text-white border border-transparent'
            }`}
          >
            短线做空与轮动 ({shortCandidates.length + longCandidates.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView('add_map')}
            className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
              subView === 'add_map'
                ? 'bg-[#122620] text-emerald-200 border border-emerald-500/45'
                : 'text-neutral-400 hover:text-white border border-transparent'
            }`}
          >
            分批加仓价位地图 ({addPlans.length})
          </button>
        </div>

        <span className="text-[11px] text-neutral-500">
          {scanResult?.summaryText ?? '点击「立即扫描」或等待自动扫描主流与持仓标的'} · 仅辅助预填不自动实盘
        </span>
      </div>

      {/* 6 Prioritized Radar Buckets + Multi-Axis Filters (Direction / Instrument / Distance) */}
      {subView === 'all' && (
        <div
          data-testid="radar-6-buckets-bar"
          className="px-5 py-2 bg-[#0A0D14] flex flex-wrap items-center justify-between gap-2 text-[11px]"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedBucket('ALL')}
              className={`px-2 py-0.5 rounded border transition-colors ${
                selectedBucket === 'ALL'
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-200 font-medium'
                  : 'border-[#242A38] bg-[#121620] text-neutral-400 hover:text-white'
              }`}
            >
              全部分桶 ({signals.length})
            </button>
            {RADAR_BUCKET_ORDER.map((bucketId) => {
              const meta = RADAR_BUCKET_META[bucketId];
              const cnt = bucketCounts[bucketId] ?? 0;
              const active = selectedBucket === bucketId;
              const tone =
                bucketId === 'HOLDING_RISK'
                  ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                  : bucketId === 'TRIGGERED'
                    ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                    : bucketId === 'NEAR_TRIGGER'
                      ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                      : bucketId === 'TREND_ANOMALY'
                        ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                        : bucketId === 'INVALIDATED'
                          ? 'border-neutral-600 bg-neutral-800/70 text-neutral-300'
                          : 'border-indigo-500/45 bg-indigo-500/15 text-indigo-200';
              return (
                <button
                  key={bucketId}
                  type="button"
                  data-testid={`radar-bucket-${bucketId.toLowerCase()}`}
                  onClick={() => setSelectedBucket(bucketId)}
                  title={meta.description}
                  className={`px-2 py-0.5 rounded border transition-colors ${
                    active ? `${tone} font-medium` : 'border-[#222836] bg-[#11151E] text-neutral-400 hover:text-white'
                  }`}
                >
                  {meta.shortLabel} ({cnt})
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="方向筛选"
              value={directionFilter}
              onChange={(e) => setDirectionFilter(e.target.value as 'ALL' | 'LONG' | 'SHORT' | 'NEUTRAL')}
              className="bg-[#121620] border border-[#252C3D] rounded px-1.5 py-0.5 text-[10px] text-neutral-300"
            >
              <option value="ALL">方向: 全部</option>
              <option value="LONG">仅做多</option>
              <option value="SHORT">仅做空</option>
              <option value="NEUTRAL">仅观察/中性</option>
            </select>
            <select
              aria-label="品种类型筛选"
              value={instrumentFilter}
              onChange={(e) => setInstrumentFilter(e.target.value as 'ALL' | 'PERP' | 'US_EQUITY' | 'SPOT')}
              className="bg-[#121620] border border-[#252C3D] rounded px-1.5 py-0.5 text-[10px] text-neutral-300"
            >
              <option value="ALL">品种: 全部</option>
              <option value="PERP">永续合约</option>
              <option value="US_EQUITY">美股正股</option>
              <option value="SPOT">现货/代币股</option>
            </select>
            <select
              aria-label="入场距离筛选"
              value={distanceFilter}
              onChange={(e) => setDistanceFilter(e.target.value as 'ALL' | 'LE_1' | 'LE_2')}
              className="bg-[#121620] border border-[#252C3D] rounded px-1.5 py-0.5 text-[10px] text-neutral-300"
            >
              <option value="ALL">入场距离: 全部</option>
              <option value="LE_1">距离 ≤ 1%</option>
              <option value="LE_2">距离 ≤ 2%</option>
            </select>
            <button
              type="button"
              onClick={() => setShowTransitions((v) => !v)}
              className="px-2 py-0.5 rounded border border-[#252C3D] bg-[#121620] text-[10px] text-neutral-400 hover:text-sky-200"
            >
              状态日志 ({transitionLog.length})
            </button>
          </div>
        </div>
      )}

      {showTransitions && transitionLog.length > 0 && (
        <div
          data-testid="radar-transition-log"
          className="px-5 py-2 bg-[#0D1018] border-b border-[#181C26] space-y-1 max-h-36 overflow-y-auto text-[11px]"
        >
          <div className="text-[10px] font-medium text-neutral-400">
            信号生命周期变更记录（最近 {transitionLog.length} 条）
          </div>
          {transitionLog.slice(0, 12).map((t, idx) => (
            <div key={`${t.signalId}-${idx}`} className="flex items-center justify-between gap-2 text-neutral-300">
              <span className="truncate">{t.note}</span>
              <span className="font-mono text-[10px] text-neutral-500 shrink-0">
                {new Date(t.changedAt * 1000).toLocaleTimeString('zh-CN', { hour12: false })}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Main Content Area */}
      <div className="p-4 space-y-3">
        {scanning && !scanResult && (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-neutral-400">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>正在并行扫描 {monitoredSymbols.length} 个主流与持仓标的的真实 K 线结构...</span>
          </div>
        )}

        {/* VIEW 1 & 2: Signals Feed (All / Reduce Risk) */}
        {(subView === 'all' || subView === 'reduce') && scanResult && (
          <>
            {filteredSignals.length === 0 ? (
              <div className="py-8 text-center space-y-2">
                <Radar className="h-6 w-6 text-neutral-600 mx-auto" />
                <p className="text-xs text-neutral-400">
                  {subView === 'reduce'
                    ? '当前持仓暂未触发急跌或深度回撤减仓预警，可在上方「分批加仓价位地图」提前规划挂单支撑位。'
                    : '本轮扫描暂无高优先级急跌/异动信号，自动盯盘将持续守护你的监控标的。'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredSignals.map((sig) => {
                  const isReduce = sig.kind === 'REDUCE_RISK';
                  const isShort = sig.kind === 'SHORT_OPPORTUNITY';
                  const isAdd = sig.kind === 'ADD_ZONE_READY';
                  const isLong = sig.kind === 'LONG_OPPORTUNITY';

                  const accentBorder = isReduce
                    ? 'border-rose-500/40 bg-[#181116]'
                    : isShort
                      ? 'border-amber-500/35 bg-[#161411]'
                      : isAdd || isLong
                        ? 'border-emerald-500/35 bg-[#101815]'
                        : 'border-sky-500/35 bg-[#10141C]';

                  const badgeStyle = isReduce
                    ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                    : isShort
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                      : isAdd
                        ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                        : isLong
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                          : 'bg-sky-500/20 text-sky-300 border-sky-500/40';

                  const isPullbackLong = isLong && sig.tradeSetup?.entryMode === 'PULLBACK_LIMIT';
                  const isHighAcceptanceLong =
                    isPullbackLong && sig.tradeSetup?.acceptanceState === 'HIGH_ACCEPTANCE';

                  const badgeText = isReduce
                    ? '持仓减仓预警'
                    : isShort
                      ? '反抽短空观察'
                      : isAdd
                        ? '现货/波段补仓区'
                        : isHighAcceptanceLong
                          ? '高位强势蓄力（以横代跌）'
                          : isPullbackLong
                            ? '强势回调挂单'
                            : isLong
                              ? '顺势做多机会'
                              : '放量异动';

                  return (
                    <div
                      key={sig.id}
                      data-testid={`radar-signal-${sig.kind.toLowerCase()}`}
                      className={`rounded-md border p-3.5 space-y-2.5 ${accentBorder}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold ${badgeStyle}`}
                            >
                              {isReduce && <AlertTriangle className="h-3 w-3" />}
                              {isShort && <TrendingDown className="h-3 w-3" />}
                              {(isAdd || isLong) && <TrendingUp className="h-3 w-3" />}
                              {!isReduce && !isShort && !isAdd && !isLong && (
                                <Activity className="h-3 w-3" />
                              )}
                              {badgeText}
                            </span>
                            <button
                              type="button"
                              onClick={() => onJumpToSymbol(sig.symbol)}
                              className="font-mono font-bold text-sm text-white hover:text-sky-300 transition-colors"
                            >
                              {sig.symbol}
                            </button>
                            <span className="px-1.5 py-0.5 rounded bg-[#151A26] border border-[#262E40] text-[10px] font-mono text-sky-300">
                              {sig.timeframe}
                            </span>
                            <span className="text-xs text-neutral-400">{sig.symbolName}</span>
                            {(() => {
                              const liveTicker = tickers?.[sig.symbol];
                              const displayPrice =
                                liveTicker && Number.isFinite(liveTicker.price) && liveTicker.price > 0
                                  ? liveTicker.price
                                  : sig.currentPrice;
                              const displayChange =
                                liveTicker && Number.isFinite(liveTicker.change24hPct)
                                  ? liveTicker.change24hPct
                                  : sig.change24hPct;
                              return (
                                <>
                                  <span className="font-mono text-xs text-neutral-200 tabular-nums">
                                    {fmtNum(displayPrice, sig.precision)} {sig.currency}
                                  </span>
                                  <span
                                    className={`font-mono text-xs tabular-nums ${
                                      displayChange >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                    }`}
                                  >
                                    {displayChange >= 0 ? '+' : ''}
                                    {displayChange.toFixed(2)}%
                                  </span>
                                </>
                              );
                            })()}
                            <span className="text-[11px] font-mono text-neutral-500">
                              评分 {sig.score} · 量比 {sig.volumeSpikeRatio.toFixed(1)}x
                            </span>
                            {sig.opportunityProfile && (
                              <>
                                <span
                                  className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${
                                    sig.opportunityProfile.lifecycleState === 'TRIGGERED'
                                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                                      : sig.opportunityProfile.lifecycleState === 'PENDING'
                                        ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                                        : sig.opportunityProfile.lifecycleState === 'INVALIDATED' ||
                                            sig.opportunityProfile.lifecycleState === 'EXPIRED'
                                          ? 'border-rose-500/45 bg-rose-500/15 text-rose-300'
                                          : 'border-[#2A3142] bg-[#141925] text-neutral-300'
                                  }`}
                                >
                                  {RADAR_BUCKET_META[sig.opportunityProfile.bucket].shortLabel} · {sig.opportunityProfile.lifecycleState}
                                </span>
                                {sig.opportunityProfile.atrDistance !== null && (
                                  <span className="text-[10px] font-mono text-neutral-400">
                                    距入场 {sig.opportunityProfile.entryDistancePct?.toFixed(2)}% ({sig.opportunityProfile.atrDistance} ATR)
                                  </span>
                                )}
                                {sig.opportunityProfile.relativeStrengthVsQqq !== null && (
                                  <span
                                    className={`text-[10px] font-mono ${
                                      sig.opportunityProfile.relativeStrengthVsQqq >= 0
                                        ? 'text-emerald-400'
                                        : 'text-rose-400'
                                    }`}
                                  >
                                    RS vs QQQ {sig.opportunityProfile.relativeStrengthVsQqq >= 0 ? '+' : ''}
                                    {sig.opportunityProfile.relativeStrengthVsQqq.toFixed(1)}%
                                  </span>
                                )}
                                {!sig.opportunityProfile.sampleSufficient && (
                                  <span
                                    className="px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-[10px]"
                                    title={sig.opportunityProfile.pfReliabilityLabel}
                                  >
                                    {sig.opportunityProfile.pfReliabilityLabel}
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                          {sig.opportunityProfile?.conflictExplanation && (
                            <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded px-2 py-1">
                              {sig.opportunityProfile.conflictExplanation}
                            </div>
                          )}
                          {sig.opportunityProfile?.invalidationReason && (
                            <div className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                              失效/降级说明：{sig.opportunityProfile.invalidationReason}
                            </div>
                          )}
                          <h3 className="text-xs font-semibold text-white">{sig.headline}</h3>
                          <p className="text-xs text-neutral-300 leading-relaxed">{sig.summary}</p>
                        </div>

                        {/* Action Buttons */}
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {isReduce && (
                            <button
                              type="button"
                              onClick={() => triggerPrefillFromReduce(sig)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium transition-colors"
                            >
                              <ArrowDownRight className="h-3.5 w-3.5" />
                              <span>{sig.actionLabel}</span>
                            </button>
                          )}

                          {isShort && sig.tradeSetup && isSignalActionableForOrder(sig) && (
                            <button
                              type="button"
                              onClick={() =>
                                onApplyPrefill({
                                  id: `prefill-${sig.id}-${Date.now()}`,
                                  symbol: sig.symbol,
                                  timeframe: sig.timeframe,
                                  side: 'SELL',
                                  marketType: 'FUTURES',
                                  futuresAction: 'OPEN_SHORT',
                                  leverage: 1,
                                  orderType: 'LIMIT',
                                  limitPrice: sig.tradeSetup!.entryPrice,
                                  allocationPct: 0.25,
                                  stopLossPrice: sig.tradeSetup!.stopLossPrice,
                                  takeProfitPrice: sig.tradeSetup!.tp1Price ?? sig.tradeSetup!.targetPrice,
                                  takeProfit2Price: sig.tradeSetup!.tp2Price ?? sig.tradeSetup!.targetPrice,
                                  actionability: resolveSignalActionability(sig),
                                  badge: '合约开空预填 (默认 1x · 自动带止损)',
                                  reason: sig.headline,
                                  pinLevel: {
                                    label: '短线空点',
                                    price: sig.tradeSetup!.entryPrice,
                                    kind: 'RESISTANCE',
                                    reason: sig.summary,
                                  },
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-medium transition-colors"
                            >
                              <TrendingDown className="h-3.5 w-3.5" />
                              <span>{sig.actionLabel}</span>
                            </button>
                          )}

                          {(isAdd || isLong) && sig.tradeSetup && isSignalActionableForOrder(sig) && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  onApplyPrefill({
                                    id: `prefill-${sig.id}-spot-${Date.now()}`,
                                    symbol: sig.symbol,
                                    timeframe: sig.timeframe,
                                    side: 'BUY',
                                    marketType: 'SPOT',
                                    orderType: 'LIMIT',
                                    limitPrice: sig.tradeSetup!.entryPrice,
                                    allocationPct: 0.25,
                                    allowFuturesAutoRoute: true,
                                    stopLossPrice: sig.tradeSetup!.stopLossPrice,
                                    takeProfitPrice: sig.tradeSetup!.tp1Price ?? sig.tradeSetup!.targetPrice,
                                    takeProfit2Price: sig.tradeSetup!.tp2Price ?? sig.tradeSetup!.targetPrice,
                                    badge: isAdd
                                      ? '支撑位限价加仓 (自动带止损)'
                                      : isPullbackLong
                                        ? '强势回调挂单 (勿追高 · 自动带结构止损)'
                                        : '顺势做多预填 (自动带结构止损)',
                                    reason: sig.headline,
                                    pinLevel: {
                                      label: isAdd
                                        ? '加仓支撑位'
                                        : isPullbackLong
                                          ? '回调限价买点'
                                          : '做多观察位',
                                      price: sig.tradeSetup!.entryPrice,
                                      kind: 'SUPPORT',
                                      reason: sig.tradeSetup!.entryBasis ?? sig.summary,
                                    },
                                  })
                                }
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-white text-[11px] font-medium transition-colors ${
                                  isPullbackLong
                                    ? 'bg-teal-600 hover:bg-teal-500'
                                    : 'bg-emerald-600 hover:bg-emerald-500'
                                }`}
                              >
                                <ArrowUpRight className="h-3.5 w-3.5" />
                                <span>{sig.actionLabel}</span>
                              </button>
                              {sig.symbol.includes('/USDT') && (
                                <button
                                  type="button"
                                  data-testid={`radar-futures-long-${sig.symbol}`}
                                  onClick={() =>
                                    onApplyPrefill({
                                      id: `prefill-${sig.id}-fut-long-${Date.now()}`,
                                      symbol: sig.symbol,
                                      timeframe: sig.timeframe,
                                      side: 'BUY',
                                      marketType: 'FUTURES',
                                      futuresAction: 'OPEN_LONG',
                                      leverage: 2,
                                      orderType: 'LIMIT',
                                      limitPrice: sig.tradeSetup!.entryPrice,
                                      allocationPct: 0.25,
                                      stopLossPrice: sig.tradeSetup!.stopLossPrice,
                                      takeProfitPrice: sig.tradeSetup!.tp1Price ?? sig.tradeSetup!.targetPrice,
                                      takeProfit2Price: sig.tradeSetup!.tp2Price ?? sig.tradeSetup!.targetPrice,
                                      badge: '永续合约开多 (2x · 自动带结构止损)',
                                      reason: `${sig.headline}（已切换 U本位合约开多）`,
                                      pinLevel: {
                                        label: '合约开多点',
                                        price: sig.tradeSetup!.entryPrice,
                                        kind: 'SUPPORT',
                                        reason: sig.tradeSetup!.entryBasis ?? sig.summary,
                                      },
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-sky-500/45 bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 text-[11px] font-medium transition-colors"
                                >
                                  <TrendingUp className="h-3 w-3" />
                                  <span>合约开多</span>
                                </button>
                              )}
                            </>
                          )}

                          {(sig.kind === 'ADD_ZONE_READY' || sig.kind === 'REDUCE_RISK') && sig.addPlan && (
                            <button
                              type="button"
                              onClick={() => {
                                const t1 = sig.addPlan!.tiers[0];
                                onPinLevelOnChart(sig.symbol, {
                                  label: `第1加仓 ${fmtNum(t1.price, sig.precision)}`,
                                  price: t1.price,
                                  kind: 'SUPPORT',
                                  reason: t1.basis,
                                });
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1.5 rounded border border-[#2B3245] bg-[#131722] hover:bg-[#1C2233] text-neutral-200 text-[11px] transition-colors"
                            >
                              <Crosshair className="h-3 w-3 text-emerald-400" />
                              <span>标出加仓位</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              onAskAiAboutSignal(
                                sig.symbol,
                                `智能盯盘雷达刚触发「${sig.headline}」：${sig.summary}。请结合当前 K 线与我的持仓情况，帮我分析：1）现在是否适合按建议减仓/操作；2）减仓后如果换仓做短线对冲需要注意哪些风控；3）下方两个加仓支撑位该如何确认企稳再接回？`
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 text-[11px] transition-colors"
                          >
                            <Sparkles className="h-3 w-3" />
                            <span>AI 拆解</span>
                          </button>
                        </div>
                      </div>

                      {/* Reasons & Key Levels Row */}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-neutral-400">
                        {sig.reasons.map((r, i) => (
                          <span key={i}>• {r}</span>
                        ))}
                      </div>

                      {/* VPVR Stepping Anchor / LVN Vacuum & Orderbook Microstructure Chips */}
                      {(sig.tradeSetup?.vpvrContext?.steppingAnchorActive ||
                        sig.tradeSetup?.vpvrContext?.overheadLvnVacuum ||
                        sig.tradeSetup?.orderbookTag ||
                        sig.tradeSetup?.sessionTag) && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          {sig.tradeSetup.vpvrContext?.steppingAnchorActive && (
                            <span className="px-1.5 py-0.5 rounded border border-teal-500/35 bg-teal-500/10 text-teal-200 font-mono">
                              VPVR 动态上移买点 · POC {fmtNum(sig.tradeSetup.vpvrContext.pocPrice, sig.precision)}
                            </span>
                          )}
                          {sig.tradeSetup.vpvrContext?.overheadLvnVacuum && (
                            <span className="px-1.5 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 text-amber-200 font-mono">
                              上方筹码真空 → VAH {fmtNum(sig.tradeSetup.vpvrContext.vahPrice, sig.precision)}
                            </span>
                          )}
                          {sig.tradeSetup.orderbookTag && (
                            <span className="px-1.5 py-0.5 rounded border border-emerald-500/35 bg-emerald-500/10 text-emerald-300">
                              {sig.tradeSetup.orderbookTag}
                            </span>
                          )}
                          {sig.tradeSetup.sessionTag && (
                            <span className="px-1.5 py-0.5 rounded border border-indigo-500/35 bg-indigo-500/10 text-indigo-200">
                              {sig.tradeSetup.sessionTag}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Structured Execution Matrix (TP1/TP2 + Split Entries + TTL Invalidation) on Long/Short Signals */}
                      {(isLong || isShort) && sig.tradeSetup && (
                        <div className="space-y-2 pt-2 border-t border-white/5 text-[11px]">
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums bg-[#0C0F16] border border-[#1E2534] rounded px-2.5 py-2">
                            <div>
                              <span className="text-neutral-500 block font-sans text-[10px]">
                                {isShort ? '参考空点' : isPullbackLong ? '一档回调挂单' : '参考买点'}
                              </span>
                              <span className={isShort ? 'text-amber-300 font-semibold' : 'text-emerald-300 font-semibold'}>
                                {fmtNum(sig.tradeSetup.entryPrice, sig.precision)}
                              </span>
                            </div>
                            <div>
                              <span className="text-neutral-500 block font-sans text-[10px]">结构止损</span>
                              <span className="text-rose-400 font-semibold">
                                {fmtNum(sig.tradeSetup.stopLossPrice, sig.precision)}
                              </span>
                            </div>
                            <div>
                              <span className="text-neutral-500 block font-sans text-[10px]">
                                TP1 · 止盈50%推保本
                              </span>
                              <span className="text-teal-300 font-semibold">
                                {fmtNum(sig.tradeSetup.tp1Price ?? sig.tradeSetup.targetPrice, sig.precision)}
                                {sig.tradeSetup.tp1Rr ? ` (${sig.tradeSetup.tp1Rr}R)` : ''}
                              </span>
                              {sig.tradeSetup.tp1Basis && (
                                <span
                                  className="block font-sans text-[9px] text-teal-400/80 truncate"
                                  title={sig.tradeSetup.tp1Basis}
                                >
                                  {sig.tradeSetup.tp1Basis.split('（')[0]}
                                </span>
                              )}
                            </div>
                            <div>
                              <span className="text-neutral-500 block font-sans text-[10px]">
                                TP2 · 扩展完整目标
                              </span>
                              <span className="text-sky-300 font-semibold">
                                {fmtNum(sig.tradeSetup.tp2Price ?? sig.tradeSetup.targetPrice, sig.precision)} ({sig.tradeSetup.riskRewardRatio}R)
                              </span>
                            </div>
                          </div>

                          {sig.tradeSetup.mtfConstraint && (
                            <div
                              data-testid={`radar-mtf-warning-${sig.symbol}`}
                              className="rounded border border-orange-500/35 bg-orange-500/10 px-2.5 py-1.5 text-[11px] text-orange-200 flex items-start gap-1.5"
                            >
                              <span className="shrink-0 font-semibold text-orange-300">
                                大周期联防 ({sig.tradeSetup.mtfConstraint.higherTimeframe}
                                {sig.tradeSetup.mtfConstraint.scorePenalty > 0
                                  ? ` · 评分-${sig.tradeSetup.mtfConstraint.scorePenalty}`
                                  : ''}
                                ):
                              </span>
                              <span>{sig.tradeSetup.mtfConstraint.warning}</span>
                            </div>
                          )}

                          {sig.tradeSetup.splitEntries && sig.tradeSetup.splitEntries.length === 2 && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {sig.tradeSetup.splitEntries.map((tr) => (
                                <div
                                  key={tr.tranche}
                                  className="rounded border border-teal-500/25 bg-[#0D1517] px-2.5 py-1.5 flex items-center justify-between gap-2"
                                >
                                  <div className="min-w-0">
                                    <div className="text-teal-300 font-medium font-mono tabular-nums">
                                      分批第{tr.tranche}档 ({tr.ratioPct}%) · {fmtNum(tr.price, sig.precision)}
                                    </div>
                                    <div className="text-[10px] text-neutral-400 truncate" title={tr.basis}>
                                      {tr.basis}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onApplyPrefill({
                                        id: `prefill-${sig.id}-tr${tr.tranche}-${Date.now()}`,
                                        symbol: sig.symbol,
                                        timeframe: sig.timeframe,
                                        side: 'BUY',
                                        marketType: 'SPOT',
                                        orderType: 'LIMIT',
                                        limitPrice: tr.price,
                                        allocationPct: tr.ratioPct / 100,
                                        allowFuturesAutoRoute: true,
                                        stopLossPrice: sig.tradeSetup!.stopLossPrice,
                                        takeProfitPrice: sig.tradeSetup!.tp1Price ?? sig.tradeSetup!.targetPrice,
                                        takeProfit2Price: sig.tradeSetup!.tp2Price ?? sig.tradeSetup!.targetPrice,
                                        badge: `分批第${tr.tranche}档 (${tr.ratioPct}%) · 回调限价挂单`,
                                        reason: `${sig.symbol} 分批接单第${tr.tranche}档 (${tr.basis})，止损 ${fmtNum(sig.tradeSetup!.stopLossPrice, sig.precision)} / TP1 ${fmtNum(sig.tradeSetup!.tp1Price ?? sig.tradeSetup!.targetPrice, sig.precision)}`,
                                        pinLevel: {
                                          label: `回调第${tr.tranche}档`,
                                          price: tr.price,
                                          kind: 'SUPPORT',
                                          reason: tr.basis,
                                        },
                                      })
                                    }
                                    className="shrink-0 px-2 py-1 rounded border border-teal-500/40 bg-teal-500/15 hover:bg-teal-500/25 text-teal-200 text-[10px] font-medium transition-colors"
                                  >
                                    预填 {tr.ratioPct}%
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          {sig.tradeSetup.expiryNote && (() => {
                            const livePx = tickers?.[sig.symbol]?.price ?? sig.currentPrice;
                            const isLiveBreached =
                              sig.tradeSetup!.cancelIfPriceExceeds !== undefined &&
                              livePx >= sig.tradeSetup!.cancelIfPriceExceeds;
                            return (
                              <div
                                className={`rounded border px-2.5 py-1.5 text-[11px] flex items-start gap-1.5 ${
                                  isLiveBreached
                                    ? 'border-rose-500/45 bg-rose-500/15 text-rose-200'
                                    : 'border-amber-500/25 bg-amber-500/10 text-amber-200/90'
                                }`}
                              >
                                <span
                                  className={`shrink-0 font-semibold ${
                                    isLiveBreached ? 'text-rose-300' : 'text-amber-300'
                                  }`}
                                >
                                  {isLiveBreached ? '实时已触发突破失效:' : '失效条件:'}
                                </span>
                                <span>
                                  {isLiveBreached
                                    ? `实时现价 (${fmtNum(livePx, sig.precision)}) 已突破失效阈值 ${fmtNum(sig.tradeSetup!.cancelIfPriceExceeds!, sig.precision)}，建议点击「立即扫描」刷新最新点位。`
                                    : sig.tradeSetup!.expiryNote}
                                </span>
                              </div>
                            );
                          })()}
                        </div>
                      )}

                      {/* Inline Add-Back Zones Preview on Reduce Alerts */}
                      {isReduce && sig.addPlan && (
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1.5 border-t border-white/5 text-[11px]">
                          {sig.addPlan.tiers.map((tier, idx) => (
                            <div
                              key={tier.tier}
                              className="rounded border border-emerald-500/25 bg-[#0D1413] px-2.5 py-2 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="text-emerald-300 font-medium truncate">
                                  {tier.label} · {fmtNum(tier.price, sig.precision)} ({tier.distancePct}%)
                                </div>
                                <div className="text-neutral-400 truncate">
                                  {tier.basis}
                                  {tier.projectedAvgCost !== null
                                    ? ` · 补后均价 ${fmtNum(tier.projectedAvgCost, sig.precision)}`
                                    : ''}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => triggerPrefillFromAddTier(sig.addPlan!, idx as 0 | 1)}
                                className="shrink-0 px-2 py-1 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 font-medium transition-colors"
                              >
                                预填加仓
                              </button>
                            </div>
                          ))}
                          <div className="rounded border border-rose-500/25 bg-[#160F13] px-2.5 py-2 flex flex-col justify-center">
                            <div className="text-rose-300 font-medium">
                              暂停抄底警戒线 · {fmtNum(sig.addPlan.invalidationPrice, sig.precision)}
                            </div>
                            <div className="text-neutral-400 truncate" title={sig.addPlan.invalidationReason}>
                              跌破该位暂停补仓，防止越跌越套
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Inline Cross-Symbol Capital Rotation Strip ("减仓后换仓/做空其他主流标的") */}
                      {isReduce && sig.rotationCandidates && sig.rotationCandidates.length > 0 && (
                        <div className="pt-2 border-t border-white/10 space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="inline-flex items-center gap-1.5 font-medium text-amber-300">
                              <ArrowRightLeft className="h-3.5 w-3.5" />
                              减仓后资金轮动方案（预计释放 $
                              {(sig.holdingContext?.releasedCapitalUsd ?? 0).toLocaleString('en-US')}
                              ，可一键切换至以下主流标的）：
                            </span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                            {sig.rotationCandidates.map((cand) => (
                              <div
                                key={cand.id}
                                className="rounded border border-[#262C3C] bg-[#0D1018] p-2.5 flex flex-col justify-between gap-2"
                              >
                                <div className="space-y-1">
                                  <div className="flex items-center justify-between gap-1">
                                    <div className="flex items-center gap-1.5">
                                      <span
                                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                          cand.direction === 'SHORT'
                                            ? 'bg-amber-500/20 text-amber-300'
                                            : cand.entryMode === 'PULLBACK_LIMIT'
                                              ? 'bg-teal-500/20 text-teal-300'
                                              : 'bg-emerald-500/20 text-emerald-300'
                                        }`}
                                      >
                                        {cand.direction === 'SHORT'
                                          ? '反抽短空对冲'
                                          : cand.entryMode === 'PULLBACK_LIMIT' &&
                                              cand.acceptanceState === 'HIGH_ACCEPTANCE'
                                            ? '高位强势蓄力（以横代跌）'
                                            : cand.entryMode === 'PULLBACK_LIMIT'
                                              ? '强势回调挂单'
                                              : '强势轮动做多'}
                                      </span>
                                      <span className="font-mono font-bold text-xs text-white">
                                        {cand.targetSymbol}
                                      </span>
                                    </div>
                                    <span className="font-mono text-[10px] text-neutral-400">
                                      R:R {cand.riskRewardRatio}:1
                                    </span>
                                  </div>
                                  <div className="font-mono text-[11px] text-neutral-300 tabular-nums space-y-0.5">
                                    <div>
                                      {cand.entryMode === 'PULLBACK_LIMIT' ? '挂单' : '入场'}{' '}
                                      {fmtNum(cand.entryPrice, cand.precision)} · 止损{' '}
                                      {fmtNum(cand.stopLossPrice, cand.precision)}
                                    </div>
                                    <div className="text-[10px] text-neutral-400">
                                      {cand.tp1Price ? `TP1 ${fmtNum(cand.tp1Price, cand.precision)} (50%保本) · ` : ''}
                                      TP2 {fmtNum(cand.tp2Price ?? cand.targetPrice, cand.precision)}
                                    </div>
                                  </div>
                                  {cand.splitEntries && cand.splitEntries.length === 2 && (
                                    <div className="text-[10px] font-mono text-teal-300/90">
                                      分批: 50%@{fmtNum(cand.splitEntries[0].price, cand.precision)} + 50%@{fmtNum(cand.splitEntries[1].price, cand.precision)}
                                    </div>
                                  )}
                                  {cand.mtfConstraint && (
                                    <p
                                      className="text-[10px] text-orange-300/95 line-clamp-2"
                                      title={cand.mtfConstraint.warning}
                                    >
                                      联防({cand.mtfConstraint.higherTimeframe}): {cand.mtfConstraint.warning}
                                    </p>
                                  )}
                                  {cand.expiryNote ? (
                                    <p className="text-[10px] text-amber-300/85 line-clamp-1" title={cand.expiryNote}>
                                      失效: {cand.expiryNote}
                                    </p>
                                  ) : !cand.mtfConstraint ? (
                                    <p className="text-[11px] text-neutral-400 line-clamp-1">
                                      {cand.reasons[0] ?? cand.headline}
                                    </p>
                                  ) : null}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => triggerPrefillFromRotation(cand)}
                                  className={`w-full py-1 px-2 rounded text-[11px] font-medium transition-colors ${
                                    cand.direction === 'SHORT'
                                      ? 'bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200'
                                      : cand.entryMode === 'PULLBACK_LIMIT'
                                        ? 'bg-teal-500/20 hover:bg-teal-500/30 border border-teal-500/40 text-teal-200'
                                        : 'bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200'
                                  }`}
                                >
                                  {cand.direction === 'SHORT'
                                    ? '切换看图并预填短空'
                                    : cand.entryMode === 'PULLBACK_LIMIT'
                                      ? '预填回调挂单 (勿追高)'
                                      : '切换看图并预填轮动买入'}{' '}
                                  (~${cand.suggestedCapitalUsd.toFixed(0)})
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* VIEW 3: Mainstream Short-Term Short & Long Rotation Radar */}
        {subView === 'rotation' && scanResult && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {/* Short-Term Short / Hedge Column */}
            <div className="rounded-md border border-amber-500/25 bg-[#12100E] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                  <TrendingDown className="h-4 w-4" />
                  <span>主流标的 · 短线做空 / 对冲雷达 ({shortCandidates.length})</span>
                </div>
                <span className="text-[10px] text-neutral-400">
                  已拦截折价区/超卖地板追空 · 仅反弹遇阻时提示并自动带止损
                </span>
              </div>
              {shortCandidates.length === 0 ? (
                <p className="text-xs text-neutral-500 py-4 text-center">
                  当前扫描周期暂无非超卖、非折价区的高胜率反抽空头结构（已自动屏蔽地板追空与逆势摸顶）。
                </p>
              ) : (
                <div className="space-y-2">
                  {shortCandidates.map((cand) => (
                    <div
                      key={cand.id}
                      className="rounded border border-[#27241D] bg-[#0D0F14] p-2.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                          <span className="font-mono font-bold text-xs text-white whitespace-nowrap">
                            {cand.targetSymbol}
                          </span>
                          <span className="text-[11px] text-neutral-400 truncate max-w-[120px]">
                            {cand.targetName}
                          </span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 whitespace-nowrap">
                            评分 {cand.convictionScore} · R:R {cand.riskRewardRatio}:1
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => triggerPrefillFromRotation(cand)}
                          className="shrink-0 whitespace-nowrap px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-medium transition-colors"
                        >
                          切换并预填做空
                        </button>
                      </div>
                      <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums bg-[#12151E] rounded px-2.5 py-1.5">
                        <div>
                          <span className="text-neutral-500 block font-sans text-[10px]">参考空点</span>
                          <span className="text-amber-300">
                            {fmtNum(cand.entryPrice, cand.precision)}
                          </span>
                        </div>
                        <div>
                          <span className="text-neutral-500 block font-sans text-[10px]">防守止损</span>
                          <span className="text-rose-400">
                            {fmtNum(cand.stopLossPrice, cand.precision)}
                          </span>
                        </div>
                        <div>
                          <span className="text-neutral-500 block font-sans text-[10px]">短线目标</span>
                          <span className="text-emerald-400">
                            {fmtNum(cand.targetPrice, cand.precision)}
                          </span>
                        </div>
                      </div>
                      <div className="text-[11px] text-neutral-400 space-y-0.5">
                        {cand.reasons.map((r, i) => (
                          <div key={i}>• {r}</div>
                        ))}
                        <div className="text-[10px] text-neutral-500 pt-0.5">{cand.venueNote}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Strong Long Rotation Column */}
            <div className="rounded-md border border-emerald-500/25 bg-[#0E1311] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                  <TrendingUp className="h-4 w-4" />
                  <span>主流标的 · 强势顺势 / 回调挂单 ({longCandidates.length})</span>
                </div>
                <span className="text-[10px] text-neutral-400">
                  溢价高位自动切换等回踩限价单 · 结合结构低点设止损
                </span>
              </div>
              {longCandidates.length === 0 ? (
                <p className="text-xs text-neutral-500 py-4 text-center">
                  当前扫描周期暂无高共振顺势做多标的，可耐心持有现金等待支撑。
                </p>
              ) : (
                <div className="space-y-2">
                  {longCandidates.map((cand) => {
                    const isPullback = cand.entryMode === 'PULLBACK_LIMIT';
                    const isHighAcceptance =
                      isPullback && cand.acceptanceState === 'HIGH_ACCEPTANCE';
                    return (
                      <div
                        key={cand.id}
                        className="rounded border border-[#1E2A25] bg-[#0D0F14] p-2.5 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                            <span className="font-mono font-bold text-xs text-white whitespace-nowrap">
                              {cand.targetSymbol}
                            </span>
                            <span className="text-[11px] text-neutral-400 truncate max-w-[120px]">
                              {cand.targetName}
                            </span>
                            {isPullback && (
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded border whitespace-nowrap ${
                                  isHighAcceptance
                                    ? 'bg-amber-500/20 text-amber-200 border-amber-500/40 font-semibold'
                                    : 'bg-teal-500/20 text-teal-300 border-teal-500/30'
                                }`}
                              >
                                {isHighAcceptance
                                  ? `高位强势蓄力（以横代跌）· 溢价 ${cand.premiumPct ?? 85}%`
                                  : `等回踩挂单 · 溢价 ${cand.premiumPct ?? 80}%`}
                              </span>
                            )}
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 whitespace-nowrap">
                              评分 {cand.convictionScore} · R:R {cand.riskRewardRatio}:1
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => triggerPrefillFromRotation(cand)}
                              className={`whitespace-nowrap px-2.5 py-1 rounded text-white text-[11px] font-medium transition-colors ${
                                isPullback
                                  ? 'bg-teal-600 hover:bg-teal-500'
                                  : 'bg-emerald-600 hover:bg-emerald-500'
                              }`}
                            >
                              {isPullback ? '预填回调挂单' : '现货买入'}
                            </button>
                            {cand.targetSymbol.includes('/USDT') && (
                              <button
                                type="button"
                                onClick={() => triggerPrefillFromRotation(cand, 'FUTURES')}
                                className="whitespace-nowrap px-2 py-1 rounded border border-sky-500/45 bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 text-[11px] font-medium transition-colors"
                              >
                                合约开多
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] tabular-nums bg-[#12151E] rounded px-2.5 py-1.5">
                          <div>
                            <span className="text-neutral-500 block font-sans text-[10px]">
                              {isPullback ? '回调限价买点' : '参考买点'}
                            </span>
                            <span className="text-emerald-300">
                              {fmtNum(cand.entryPrice, cand.precision)}
                            </span>
                          </div>
                          <div>
                            <span className="text-neutral-500 block font-sans text-[10px]">
                              结构止损
                            </span>
                            <span className="text-rose-400">
                              {fmtNum(cand.stopLossPrice, cand.precision)}
                            </span>
                          </div>
                          <div>
                            <span className="text-neutral-500 block font-sans text-[10px]">
                              TP1 (50%保本)
                            </span>
                            <span className="text-teal-300">
                              {fmtNum(cand.tp1Price ?? cand.targetPrice, cand.precision)}
                            </span>
                          </div>
                          <div>
                            <span className="text-neutral-500 block font-sans text-[10px]">
                              TP2 (完整目标)
                            </span>
                            <span className="text-sky-300">
                              {fmtNum(cand.tp2Price ?? cand.targetPrice, cand.precision)}
                            </span>
                          </div>
                        </div>
                        {cand.splitEntries && cand.splitEntries.length === 2 && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                            {cand.splitEntries.map((tr) => (
                              <span
                                key={tr.tranche}
                                className="px-1.5 py-0.5 rounded border border-teal-500/30 bg-teal-500/10 text-teal-200"
                                title={tr.basis}
                              >
                                分批{tr.tranche} ({tr.ratioPct}%): {fmtNum(tr.price, cand.precision)}
                              </span>
                            ))}
                          </div>
                        )}
                        {(cand.vpvrContext?.steppingAnchorActive ||
                          cand.vpvrContext?.overheadLvnVacuum ||
                          cand.orderbookTag) && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                            {cand.vpvrContext?.steppingAnchorActive && (
                              <span className="px-1.5 py-0.5 rounded border border-teal-500/35 bg-teal-500/10 text-teal-200 font-mono">
                                动态上移买点 · POC {fmtNum(cand.vpvrContext.pocPrice, cand.precision)}
                              </span>
                            )}
                            {cand.vpvrContext?.overheadLvnVacuum && (
                              <span className="px-1.5 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 text-amber-200 font-mono">
                                筹码真空 → VAH {fmtNum(cand.vpvrContext.vahPrice, cand.precision)}
                              </span>
                            )}
                            {cand.orderbookTag && (
                              <span className="px-1.5 py-0.5 rounded border border-emerald-500/35 bg-emerald-500/10 text-emerald-300">
                                {cand.orderbookTag}
                              </span>
                            )}
                          </div>
                        )}
                        {cand.mtfConstraint && (
                          <div className="rounded border border-orange-500/35 bg-orange-500/10 px-2 py-1 text-[10px] text-orange-200">
                            <span className="font-semibold text-orange-300">
                              大周期联防 ({cand.mtfConstraint.higherTimeframe}):{' '}
                            </span>
                            {cand.mtfConstraint.warning}
                          </div>
                        )}
                        <div className="text-[11px] text-neutral-400 space-y-0.5">
                          {cand.reasons.map((r, i) => (
                            <div key={i}>• {r}</div>
                          ))}
                          {cand.expiryNote && (
                            <div className="text-[10px] text-amber-300/90 pt-0.5">
                              失效条件: {cand.expiryNote}
                            </div>
                          )}
                          {(cand.entryBasis || cand.stopBasis) && (
                            <div className="text-[10px] text-neutral-500 pt-0.5">
                              {cand.entryBasis ? `挂单锚点: ${cand.entryBasis}` : ''}
                              {cand.entryBasis && cand.stopBasis ? ' · ' : ''}
                              {cand.stopBasis ? `止损参考: ${cand.stopBasis}` : ''}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* VIEW 4: Staged Add-Position Support Ladder ("到什么位置可以去加仓") */}
        {subView === 'add_map' && scanResult && (
          <div className="space-y-2.5">
            <div className="rounded border border-cyan-500/25 bg-cyan-500/10 px-3 py-2 text-[11px] text-cyan-200/90 flex items-center justify-between gap-2 flex-wrap">
              <span>
                以下为<strong>独立现货分批买入参考</strong>（按 <strong className="font-mono text-white">{scanTimeframe}</strong> 波动校准），仅作现货分批低吸参考，不会自动生成方向性交易投影或预填委托单。
              </span>
            </div>
            {addPlans.map((plan) => (
              <div
                key={plan.symbol}
                data-testid={`add-plan-${plan.symbol}`}
                className="rounded-md border border-[#222838] bg-[#0F121A] p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onJumpToSymbol(plan.symbol)}
                      className="font-mono font-bold text-sm text-white hover:text-sky-300 transition-colors"
                    >
                      {plan.symbol}
                    </button>
                    <span className="text-xs text-neutral-400">{plan.symbolName}</span>
                    {plan.holdingQty > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-medium">
                        当前持仓 {Number(plan.holdingQty.toFixed(4))}
                        {plan.avgCostPrice !== null
                          ? ` · 成本 ${fmtNum(plan.avgCostPrice, plan.precision)}`
                          : ''}
                      </span>
                    )}
                    <span className="font-mono text-xs text-neutral-200 tabular-nums">
                      现价 {fmtNum(plan.currentPrice, plan.precision)} {plan.currency}
                    </span>
                    {plan.unrealizedPnlPct !== null && (
                      <span
                        className={`font-mono text-xs tabular-nums ${
                          plan.unrealizedPnlPct >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                        }`}
                      >
                        ({plan.unrealizedPnlPct >= 0 ? '+' : ''}
                        {plan.unrealizedPnlPct.toFixed(2)}%)
                      </span>
                    )}
                    {plan.rsi14 !== null && (
                      <span className="text-[11px] font-mono text-neutral-500">
                        RSI {plan.rsi14.toFixed(1)}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onAskAiAboutSignal(
                        plan.symbol,
                        `请结合 ${plan.symbol} 当前走势与雷达算出的两个加仓支撑位（第一批 ${fmtNum(plan.tiers[0].price, plan.precision)}、第二批 ${fmtNum(plan.tiers[1].price, plan.precision)}、失效位 ${fmtNum(plan.invalidationPrice, plan.precision)}），教我怎么判断价格跌到这些位置时是真正企稳可加仓，还是会继续下跌？`
                      )
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 text-[11px] transition-colors"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>AI 评估加仓位</span>
                  </button>
                </div>

                <p className="text-xs text-neutral-400">{plan.statusSummary}</p>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                  {plan.tiers.map((tier, idx) => (
                    <div
                      key={tier.tier}
                      className="rounded border border-emerald-500/25 bg-[#0C1412] p-2.5 space-y-1.5 flex flex-col justify-between"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-emerald-300">
                            {tier.label}
                          </span>
                          <span className="font-mono text-[11px] text-neutral-400">
                            距现价 {tier.distancePct}%
                          </span>
                        </div>
                        <div className="font-mono text-base font-bold text-white tabular-nums">
                          {fmtNum(tier.price, plan.precision)}{' '}
                          <span className="text-[11px] font-normal text-neutral-400">
                            {plan.currency}
                          </span>
                        </div>
                        <div className="text-[11px] text-neutral-300">依据：{tier.basis}</div>
                        {tier.projectedAvgCost !== null && (
                          <div className="text-[11px] text-sky-300 font-mono">
                            若补仓 {tier.suggestedAddRatioPct}% → 均价摊低至{' '}
                            {fmtNum(tier.projectedAvgCost, plan.precision)}
                          </div>
                        )}
                        <div className="text-[10px] text-neutral-500 leading-relaxed">
                          确认条件：{tier.triggerCondition}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            onPinLevelOnChart(plan.symbol, {
                              label: `第${tier.tier}加仓位`,
                              price: tier.price,
                              kind: 'SUPPORT',
                              reason: tier.basis,
                            })
                          }
                          className="flex-1 py-1 px-2 rounded border border-[#2A3142] bg-[#131722] hover:bg-[#1C2233] text-neutral-200 text-[11px] transition-colors"
                        >
                          图上标出
                        </button>
                        <button
                          type="button"
                          onClick={() => triggerPrefillFromAddTier(plan, idx as 0 | 1)}
                          className="flex-1 py-1 px-2 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium transition-colors"
                        >
                          预填限价加仓
                        </button>
                      </div>
                    </div>
                  ))}

                  <div className="rounded border border-rose-500/25 bg-[#160F13] p-2.5 space-y-1.5 flex flex-col justify-between">
                    <div className="space-y-1">
                      <span className="text-[11px] font-semibold text-rose-300">
                        防守 / 暂停补仓警戒位
                      </span>
                      <div className="font-mono text-base font-bold text-rose-200 tabular-nums">
                        {fmtNum(plan.invalidationPrice, plan.precision)}{' '}
                        <span className="text-[11px] font-normal text-neutral-400">
                          {plan.currency}
                        </span>
                      </div>
                      <p className="text-[11px] text-neutral-400 leading-relaxed">
                        {plan.invalidationReason}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onPinLevelOnChart(plan.symbol, {
                          label: '暂停补仓线',
                          price: plan.invalidationPrice,
                          kind: 'INVALIDATION',
                          reason: plan.invalidationReason,
                        })
                      }
                      className="w-full py-1 px-2 rounded border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 text-[11px] transition-colors"
                    >
                      在图上标出防守警戒线
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
