import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Code2,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react';
import { SYMBOLS, getSymbolMeta } from '../quant/marketGenerator';
import { normalizeVenueOrder } from '../quant/venues';
import { SentimentGatewaySection } from './SentimentGatewaySection';
import { AiModelGatewaySection } from './AiModelGatewaySection';
import { AlertNotificationSettingsSection } from './AlertNotificationSettingsSection';
import type {
  ExchangeAdapterInfo,
  ExchangeId,
  ExecutionStatusPayload,
  LiveAccountSnapshot,
  OrderSide,
  OrderType,
  SentimentProviderId,
  SentimentProviderInfo,
  SymbolId,
  VenueCategory,
  VenueConnectivityResult,
} from '../quant/types';

interface ExchangeGatewayViewProps {
  adapters: ExchangeAdapterInfo[];
  activeExchange: ExchangeId;
  executionStatus: ExecutionStatusPayload | null;
  sentimentProviders: SentimentProviderInfo[];
  enabledSentimentProviders: SentimentProviderId[];
  initialSubTab?: 'venues' | 'sentiment' | 'ai_models' | 'alerts_push';
  onSelectExchange: (id: ExchangeId) => void;
  onToggleSentimentProvider: (id: SentimentProviderId) => void;
  onRefreshStatus: () => void;
  onAccountSynced?: (snapshot: LiveAccountSnapshot) => void;
  onJumpToTerminal: () => void;
  onOpenAgentDrawer?: () => void;
}

const CATEGORY_LABELS: Record<'ALL' | VenueCategory, string> = {
  ALL: '全部通道',
  CRYPTO_EXCHANGE: '加密交易所',
  GLOBAL_BROKER: '美港股券商',
  CN_BROKER_FUTURES: 'A股与期货',
  SIMULATED: '仿真引擎',
};

const ENV_LABELS: Record<'SIMULATED' | 'TESTNET' | 'MAINNET' | 'LOCAL_BRIDGE', string> = {
  SIMULATED: '内置仿真',
  TESTNET: '官方测试网',
  MAINNET: '实盘主网',
  LOCAL_BRIDGE: '本地桥接',
};

const ABSTRACTION_PILLARS = [
  {
    index: '01',
    title: '标的与手数自动对齐',
    detail: '策略层统一使用标准代码（BTC/USDT · NVDA.US · 600519.SH），接入层自动转换通道代码并按 100 股整手 / 整数合约 / 小数步长裁剪。',
  },
  {
    index: '02',
    title: '服务端真签名下单',
    detail: 'Binance / OKX / Bybit / Alpaca 在服务端使用 HMAC-SHA256 与官方接口直连签名下单与撤单；IBKR / 富途 / QMT / CTP 支持本地桥接转发。',
  },
  {
    index: '03',
    title: 'T+0 / T+1 与开平映射',
    detail: '自动对 A 股注入 T+1 昨日可卖余额校验，对 CTP 期货自动拆分买卖方向与开仓/平今/平昨标志，策略无需写市场分支。',
  },
  {
    index: '04',
    title: '双重安全闸门与硬限额',
    detail: '密钥仅存于服务端环境变量，前端零接触；默认先连测试网/模拟盘，需显式开启 LIVE_TRADING_ENABLED=true 并受服务端单笔限额保护。',
  },
];

export function ExchangeGatewayView({
  adapters,
  activeExchange,
  executionStatus,
  sentimentProviders,
  enabledSentimentProviders,
  initialSubTab = 'venues',
  onSelectExchange,
  onToggleSentimentProvider,
  onRefreshStatus,
  onAccountSynced,
  onJumpToTerminal,
  onOpenAgentDrawer,
}: ExchangeGatewayViewProps) {
  const [gatewayTab, setGatewayTab] = useState<'venues' | 'sentiment' | 'ai_models' | 'alerts_push'>(initialSubTab);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | VenueCategory>('ALL');
  const [testingVenue, setTestingVenue] = useState<ExchangeId | null>(null);
  const [syncingVenue, setSyncingVenue] = useState<ExchangeId | null>(null);
  const [connectivityResult, setConnectivityResult] = useState<VenueConnectivityResult | null>(null);
  const [accountSnapshot, setAccountSnapshot] = useState<LiveAccountSnapshot | null>(null);

  // Unified Order Normalizer Sandbox state
  const [simVenue, setSimVenue] = useState<ExchangeId>('qmt');
  const [simSymbol, setSimSymbol] = useState<SymbolId>('600519.SH');
  const [simSide, setSimSide] = useState<OrderSide>('BUY');
  const [simType, setSimType] = useState<OrderType>('LIMIT');
  const [simQty, setSimQty] = useState<string>('145');
  const [simPrice, setSimPrice] = useState<string>('1548');

  const filteredAdapters = useMemo(() => {
    if (categoryFilter === 'ALL') return adapters;
    return adapters.filter((a) => a.category === categoryFilter);
  }, [adapters, categoryFilter]);

  const handleTestConnectivity = async (venueId: ExchangeId) => {
    setTestingVenue(venueId);
    setAccountSnapshot(null);
    try {
      const res = await fetch(`/api/venues/${encodeURIComponent(venueId)}/test`, {
        method: 'POST',
      });
      const data = (await res.json()) as VenueConnectivityResult;
      setConnectivityResult(data);
    } catch {
      setConnectivityResult({
        venueId,
        ok: false,
        latencyMs: 0,
        environment: executionStatus?.venues[venueId]?.environment ?? 'TESTNET',
        message: '无法连接本地服务端接口，请确认后端服务正常运行。',
      });
    } finally {
      setTestingVenue(null);
    }
  };

  const handleSyncAccount = async (venueId: ExchangeId) => {
    setSyncingVenue(venueId);
    setConnectivityResult(null);
    try {
      const res = await fetch(`/api/venues/${encodeURIComponent(venueId)}/account`);
      const data = (await res.json()) as LiveAccountSnapshot;
      setAccountSnapshot(data);
      if (data.ok && onAccountSynced) {
        onAccountSynced(data);
      }
    } catch {
      setAccountSnapshot({
        venueId,
        ok: false,
        environment: executionStatus?.venues[venueId]?.environment ?? 'TESTNET',
        timestamp: Math.floor(Date.now() / 1000),
        balances: [],
        positions: [],
        message: '同步实盘账户请求失败，请检查后端连接。',
      });
    } finally {
      setSyncingVenue(null);
    }
  };

  const handleLoadVenueIntoSandbox = (adapter: ExchangeAdapterInfo) => {
    setSimVenue(adapter.id);
    const matchingSymbol =
      SYMBOLS.find((s) => s.defaultVenue === adapter.id) ??
      SYMBOLS.find((s) => adapter.supportedAssetClasses.includes(s.assetClass)) ??
      SYMBOLS[0];
    setSimSymbol(matchingSymbol.symbol);
    setSimPrice(String(matchingSymbol.basePrice));
    setSimQty(
      matchingSymbol.lotSize >= 100
        ? '145'
        : matchingSymbol.contractMultiplier > 1
          ? '2.7'
          : matchingSymbol.lotSize === 1
            ? '25'
            : '0.15834'
    );
  };

  const normalizedResult = useMemo(() => {
    const qtyNum = Number(simQty);
    const priceNum = Number(simPrice);
    const meta = getSymbolMeta(simSymbol);
    return normalizeVenueOrder({
      symbol: simSymbol,
      venueId: simVenue,
      side: simSide,
      type: simType,
      quantity: Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : meta.lotSize,
      price: Number.isFinite(priceNum) && priceNum > 0 ? priceNum : meta.basePrice,
      adapters,
    });
  }, [simSymbol, simVenue, simSide, simType, simQty, simPrice, adapters]);

  const activeName = adapters.find((a) => a.id === activeExchange)?.name ?? activeExchange;
  const liveArmed = executionStatus?.liveTradingArmed ?? false;

  return (
    <div className="flex-1 bg-[#090A0D] px-5 lg:px-8 py-6">
      <div className="max-w-[1360px] mx-auto space-y-8">
        {/* Page Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1E222C] pb-5">
          <div className="space-y-1.5">
            <h1 className="text-xl font-semibold text-white tracking-tight">
              统一接入网关（交易所执行 · AI 模型与 Agent · 舆情新闻 API）
            </h1>
            <p className="text-xs text-neutral-400 max-w-3xl leading-relaxed">
              同一接入层集中管理多市场交易通道（Binance / OKX / Bybit / Alpaca / IBKR / 富途 / QMT / CTP）、自有 AI 模型引擎（OpenAI Codex / Anthropic Claude / 自定义兼容中转 / MCP）与多源舆情新闻 API。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div
              className="flex items-center p-1 rounded bg-[#0F1117] border border-[#222633]"
              role="tablist"
              aria-label="接入层子模块切换"
            >
              <button
                type="button"
                role="tab"
                aria-selected={gatewayTab === 'venues'}
                onClick={() => setGatewayTab('venues')}
                className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap cursor-pointer ${
                  gatewayTab === 'venues'
                    ? 'bg-[#2563EB] text-white font-medium'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                交易与券商通道 ({adapters.length})
              </button>
              <button
                type="button"
                role="tab"
                data-testid="gateway-tab-ai-models"
                aria-selected={gatewayTab === 'ai_models'}
                onClick={() => setGatewayTab('ai_models')}
                className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap cursor-pointer ${
                  gatewayTab === 'ai_models'
                    ? 'bg-sky-600 text-white font-medium'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                AI 模型与 Agent 引擎
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={gatewayTab === 'sentiment'}
                onClick={() => setGatewayTab('sentiment')}
                className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap cursor-pointer ${
                  gatewayTab === 'sentiment'
                    ? 'bg-purple-600 text-white font-medium'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                舆情与新闻 API ({sentimentProviders.length})
              </button>
              <button
                type="button"
                role="tab"
                data-testid="gateway-tab-alerts-push"
                aria-selected={gatewayTab === 'alerts_push'}
                onClick={() => setGatewayTab('alerts_push')}
                className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap cursor-pointer ${
                  gatewayTab === 'alerts_push'
                    ? 'bg-emerald-600 text-white font-medium'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                服务端提醒与推送
              </button>
            </div>
            <button
              type="button"
              onClick={onRefreshStatus}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#272C3A] text-neutral-300 hover:text-white hover:bg-[#171B24] transition-colors whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>刷新凭据状态</span>
            </button>
          </div>
        </div>

        {gatewayTab === 'ai_models' ? (
          <AiModelGatewaySection onOpenAgentDrawer={onOpenAgentDrawer} />
        ) : gatewayTab === 'sentiment' ? (
          <SentimentGatewaySection
            providers={sentimentProviders}
            enabledProviders={enabledSentimentProviders}
            onToggleProvider={onToggleSentimentProvider}
            onJumpToTerminal={onJumpToTerminal}
          />
        ) : gatewayTab === 'alerts_push' ? (
          <AlertNotificationSettingsSection />
        ) : (
        <>
        {/* Live Trading Arming & Secrets Configuration Checklist */}
        <section className="border border-[#20242E] rounded-md bg-[#0F1117] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <ShieldCheck
                className={`h-4 w-4 ${liveArmed ? 'text-[#0ECB81]' : 'text-amber-400'}`}
              />
              <div>
                <h2 className="text-sm font-semibold text-white">
                  实盘路由总闸门与服务端凭据配置清单
                </h2>
                <p className="text-xs text-neutral-400 mt-0.5">
                  为保障资产安全，所有 API Key / Secret 仅通过左侧 AI Studio Secrets（或服务端 .env）注入，页面绝不采集或明文传输密钥。
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
              <div>
                <span className="text-neutral-500 font-sans">实盘总开关：</span>
                <span className={liveArmed ? 'text-[#0ECB81] font-semibold' : 'text-amber-400 font-semibold'}>
                  {liveArmed ? '已解锁 (LIVE_TRADING_ENABLED=true)' : '安全锁定 (仅模拟撮合)'}
                </span>
              </div>
              <div>
                <span className="text-neutral-500 font-sans">服务端单笔硬限额：</span>
                <span className="text-white tabular-nums">
                  ${(executionStatus?.serverMaxLiveNotionalUsd ?? 25000).toLocaleString('en-US')}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-[#1C202A] text-xs">
            <div className="space-y-1">
              <div className="font-semibold text-neutral-200">
                步骤 1 · 在 Secrets 写入通道密钥
              </div>
              <p className="text-neutral-400 leading-relaxed">
                例如币安配置 <code className="text-sky-300 font-mono">BINANCE_API_KEY</code> 与{' '}
                <code className="text-sky-300 font-mono">BINANCE_API_SECRET</code>（欧易另需{' '}
                <code className="text-sky-300 font-mono">OKX_PASSPHRASE</code>；美股 Alpaca 配{' '}
                <code className="text-sky-300 font-mono">ALPACA_API_KEY/SECRET</code>）。
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-neutral-200">
                步骤 2 · 开启实盘总开关（默认先连测试网）
              </div>
              <p className="text-neutral-400 leading-relaxed">
                设置 <code className="text-emerald-300 font-mono">LIVE_TRADING_ENABLED=true</code> 解锁真实路由。默认优先连接官方测试网/模拟盘；确认无误后再设{' '}
                <code className="text-amber-300 font-mono">BINANCE_USE_TESTNET=false</code> 切主网。
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-neutral-200">
                步骤 3 · 验签连通并在终端切换真实下单
              </div>
              <p className="text-neutral-400 leading-relaxed">
                点击下方通道的「测试连通」或「同步账户」验证签名无误后，前往「实时盯盘」右侧将执行模式切至「真实 API 下单」即可发单与撤单。
              </p>
            </div>
          </div>
        </section>

        {/* 4-Pillar Difference Elimination Matrix */}
        <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 border border-[#20242E] rounded-md bg-[#0F1117] divide-y md:divide-y-0 md:divide-x divide-[#1D2029]">
          {ABSTRACTION_PILLARS.map((p) => (
            <div key={p.index} className="p-4 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-sky-400">{p.index}</span>
                <h2 className="text-xs font-semibold text-white">{p.title}</h2>
              </div>
              <p className="text-xs text-neutral-400 leading-relaxed">{p.detail}</p>
            </div>
          ))}
        </section>

        {/* Venue Directory with Category Tabs */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="flex flex-wrap items-center gap-1 p-1 rounded bg-[#0F1117] border border-[#20242E]"
              role="tablist"
              aria-label="接入通道分类筛选"
            >
              {(
                ['ALL', 'CRYPTO_EXCHANGE', 'GLOBAL_BROKER', 'CN_BROKER_FUTURES', 'SIMULATED'] as const
              ).map((cat) => {
                const count =
                  cat === 'ALL'
                    ? adapters.length
                    : adapters.filter((a) => a.category === cat).length;
                return (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    aria-selected={categoryFilter === cat}
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap ${
                      categoryFilter === cat
                        ? 'bg-[#2563EB] text-white font-medium'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {CATEGORY_LABELS[cat]} ({count})
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 text-xs text-neutral-500">
              <Lock className="h-3.5 w-3.5 text-[#0ECB81]" />
              <span>所有通道密钥仅存于服务端进程内存，前端零明文暴露</span>
            </div>
          </div>

          {/* Live Connectivity / Account Sync Diagnostic Result Drawer */}
          {(connectivityResult || accountSnapshot) && (
            <div
              role="status"
              className="border border-[#242938] rounded-md bg-[#0C0E14] p-4 space-y-3"
            >
              {connectivityResult && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className={
                          connectivityResult.ok
                            ? 'text-[#0ECB81] font-semibold'
                            : 'text-amber-400 font-semibold'
                        }
                      >
                        {connectivityResult.ok ? '连通测试通过' : '通道尚未就绪 / 测试未通过'}
                      </span>
                      <span className="font-mono text-neutral-400">
                        · {connectivityResult.venueId.toUpperCase()} ({ENV_LABELS[connectivityResult.environment]})
                      </span>
                      {connectivityResult.latencyMs > 0 && (
                        <span className="font-mono text-neutral-500 tabular-nums">
                          · {connectivityResult.latencyMs}ms
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setConnectivityResult(null)}
                      className="text-neutral-500 hover:text-neutral-200"
                    >
                      收起
                    </button>
                  </div>
                  <p className="text-xs text-neutral-200 leading-relaxed">
                    {connectivityResult.message}
                  </p>
                  {connectivityResult.missingEnvVars && connectivityResult.missingEnvVars.length > 0 && (
                    <div className="text-[11px] font-mono text-sky-300 bg-[#090A0D] border border-[#1E222C] rounded px-3 py-2">
                      所需环境变量：{connectivityResult.missingEnvVars.join('  |  ')}
                    </div>
                  )}
                  {connectivityResult.diagnostics && connectivityResult.diagnostics.length > 0 && (
                    <div className="space-y-2">
                      <div className="rounded bg-[#090A0D] border border-[#1E222C] divide-y divide-[#171A23] text-[11px]">
                        {connectivityResult.diagnostics.map((d, idx) => (
                          <div
                            key={`${d.item}-${idx}`}
                            className="px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5"
                          >
                            <div className="flex items-center gap-2 shrink-0">
                              <span
                                className={`font-mono font-semibold ${
                                  d.status === 'PASS'
                                    ? 'text-[#0ECB81]'
                                    : d.status === 'WARN'
                                      ? 'text-amber-400'
                                      : 'text-[#F6465D]'
                                }`}
                              >
                                {d.status === 'PASS' ? '通过' : d.status === 'WARN' ? '提示' : '失败'}
                              </span>
                              <span className="text-neutral-200 font-medium">{d.item}</span>
                            </div>
                            <span className="font-mono text-neutral-400 sm:text-right break-all">
                              {d.detail}
                            </span>
                          </div>
                        ))}
                      </div>
                      {connectivityResult.venueId === 'binance' && !connectivityResult.ok && (
                        <div className="rounded bg-[#0B101A] border border-sky-500/25 p-3 text-[11px] text-neutral-300 space-y-1.5">
                          <div className="font-semibold text-sky-300">
                            币安实盘 IP 白名单长期解决方案（固定 IP 反代转发）
                          </div>
                          <p className="text-neutral-400 leading-relaxed">
                            1. <span className="text-white">临时立刻验证</span>：把上方「当前服务器出口 IP」加入币安 API 白名单，并在 Secrets 新增{' '}
                            <code className="font-mono text-amber-300">BINANCE_USE_TESTNET=false</code>。<br />
                            2. <span className="text-white">长期稳定实盘</span>：在任意固定 IP 海外小主机配置 Nginx 反代指向{' '}
                            <code className="font-mono text-sky-300">https://api.binance.com</code>，将该固定 IP 加入币安白名单，并在 Secrets 配置{' '}
                            <code className="font-mono text-emerald-300">BINANCE_API_BASE_URL=https://你的固定域名</code>（可选{' '}
                            <code className="font-mono text-emerald-300">BINANCE_PROXY_TOKEN</code> 防未授权访问）。签名仍在本系统本地完成，中转主机不接触你的 Secret。
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                  {connectivityResult.balances && connectivityResult.balances.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono text-xs tabular-nums">
                      {connectivityResult.balances.map((b) => (
                        <div
                          key={b.asset}
                          className="p-2.5 rounded bg-[#090A0D] border border-[#1D2029]"
                        >
                          <div className="text-neutral-400 text-[11px]">{b.asset}</div>
                          <div className="text-white font-semibold mt-0.5">
                            可用 {b.free.toLocaleString('en-US', { maximumFractionDigits: 4 })}
                          </div>
                          {b.locked > 0 && (
                            <div className="text-[11px] text-neutral-500">
                              冻结 {b.locked.toLocaleString('en-US', { maximumFractionDigits: 4 })}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {accountSnapshot && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className={
                          accountSnapshot.ok
                            ? 'text-[#0ECB81] font-semibold'
                            : 'text-amber-400 font-semibold'
                        }
                      >
                        {accountSnapshot.ok ? '实盘账户同步完成' : '实盘账户同步未就绪'}
                      </span>
                      <span className="font-mono text-neutral-400">
                        · {accountSnapshot.venueId.toUpperCase()} ({ENV_LABELS[accountSnapshot.environment]})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAccountSnapshot(null)}
                      className="text-neutral-500 hover:text-neutral-200"
                    >
                      收起
                    </button>
                  </div>
                  <p className="text-xs text-neutral-200 leading-relaxed">
                    {accountSnapshot.message}
                  </p>
                  {accountSnapshot.missingEnvVars && accountSnapshot.missingEnvVars.length > 0 && (
                    <div className="text-[11px] font-mono text-sky-300 bg-[#090A0D] border border-[#1E222C] rounded px-3 py-2">
                      请在 AI Studio Secrets 中配置：{accountSnapshot.missingEnvVars.join('  |  ')}
                    </div>
                  )}
                  {accountSnapshot.balances.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs tabular-nums">
                      {accountSnapshot.balances.map((b) => (
                        <div
                          key={b.asset}
                          className="p-2.5 rounded bg-[#090A0D] border border-[#1D2029]"
                        >
                          <div className="text-neutral-400 text-[11px]">{b.asset}</div>
                          <div className="text-white font-semibold mt-0.5">
                            {b.free.toLocaleString('en-US', { maximumFractionDigits: 4 })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="border border-[#20242E] rounded-md bg-[#0F1117] overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#0B0D11] text-neutral-500 border-b border-[#1E222C]">
                <tr>
                  <th className="py-3 px-4 font-medium">交易所 / 券商通道</th>
                  <th className="py-3 px-3 font-medium">底层协议与目标环境</th>
                  <th className="py-3 px-3 font-medium">已抹平的规则差异</th>
                  <th className="py-3 px-3 font-medium">制度 / 手数</th>
                  <th className="py-3 px-3 font-medium">实盘凭据状态</th>
                  <th className="py-3 px-4 font-medium text-right">诊断与操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#181B23]">
                {filteredAdapters.map((ex) => {
                  const isActive = ex.id === activeExchange;
                  const readiness = executionStatus?.venues[ex.id];
                  const isConfigured = readiness ? readiness.configured : ex.mode !== 'ENV_UNCONFIGURED';
                  const envType = readiness?.environment ?? (ex.id === 'paper' ? 'SIMULATED' : 'TESTNET');
                  const isTesting = testingVenue === ex.id;
                  const isSyncing = syncingVenue === ex.id;

                  return (
                    <tr
                      key={ex.id}
                      className={isActive ? 'bg-[#161B26]' : 'hover:bg-[#13161E]'}
                    >
                      <td className="py-3.5 px-4 align-top">
                        <div className="font-semibold text-white whitespace-nowrap">
                          {ex.name}
                        </div>
                        <div className="text-[11px] text-neutral-500 mt-0.5">
                          {ex.supportedMarkets.join(' · ')}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 align-top font-mono">
                        <div className="text-neutral-200">{ex.adapterDriver}</div>
                        <div className="text-[11px] text-neutral-500 mt-0.5">
                          {ENV_LABELS[envType]} · {readiness?.endpointHost ?? ex.restEndpoint}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 align-top text-neutral-400 max-w-[280px] leading-relaxed">
                        {ex.abstractionNotes}
                      </td>
                      <td className="py-3.5 px-3 align-top whitespace-nowrap">
                        <div className="font-mono text-neutral-200">{ex.settlementRule}</div>
                        <div className="text-[11px] text-neutral-500 mt-0.5">
                          {ex.lotSizeRule}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 align-top whitespace-nowrap">
                        {ex.id === 'paper' ? (
                          <span className="text-[#0ECB81] font-medium">内置仿真就绪</span>
                        ) : isConfigured ? (
                          <div>
                            <div className="text-[#0ECB81] font-medium">密钥已就绪</div>
                            <div className="text-[11px] text-neutral-500 font-mono mt-0.5">
                              {ENV_LABELS[envType]}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <div className="text-amber-400">待配服务端 Secrets</div>
                            <div className="text-[11px] text-neutral-500 font-mono mt-0.5">
                              {(readiness?.missingEnvVars ?? [ex.envKeyName]).slice(0, 2).join(', ')}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isTesting}
                            onClick={() => handleTestConnectivity(ex.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#272C3A] text-neutral-200 hover:text-white hover:bg-[#1C212E] disabled:opacity-50 transition-colors"
                          >
                            {isTesting ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Activity className="h-3 w-3 text-sky-400" />
                            )}
                            <span>测试连通</span>
                          </button>
                          {ex.id !== 'paper' && (
                            <button
                              type="button"
                              disabled={isSyncing}
                              onClick={() => handleSyncAccount(ex.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#272C3A] text-neutral-200 hover:text-white hover:bg-[#1C212E] disabled:opacity-50 transition-colors"
                            >
                              {isSyncing ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Wallet className="h-3 w-3 text-[#0ECB81]" />
                              )}
                              <span>同步账户</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleLoadVenueIntoSandbox(ex)}
                            className="px-2 py-1.5 rounded border border-[#272C3A] text-neutral-400 hover:text-white hover:bg-[#1C212E] transition-colors"
                          >
                            演练
                          </button>
                          {isActive ? (
                            <span className="inline-flex items-center gap-1 text-sky-400 font-medium px-1.5">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>默认</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSelectExchange(ex.id)}
                              className="px-2.5 py-1.5 rounded bg-[#1B2335] border border-blue-500/35 text-blue-300 hover:bg-[#24304B] transition-colors"
                            >
                              设为默认
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Interactive Unified Order Normalizer Sandbox */}
        <section className="border border-[#20242E] rounded-md bg-[#0F1117] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#1D2029] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <SlidersHorizontal className="h-4 w-4 text-sky-400" />
              <div>
                <h2 className="text-sm font-semibold text-white">
                  统一委托转换演练器 (Canonical Order → 通道原生报文)
                </h2>
                <p className="text-xs text-neutral-400 mt-0.5">
                  模拟同一条策略信号发往不同交易所或券商时，接入层如何自动完成代码映射、手数对齐、T+1/平今转换与税费计算。
                </p>
              </div>
            </div>
            <span className="text-[11px] font-mono text-neutral-500">
              IUnifiedVenueAdapter.normalizeAndSubmit()
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] divide-y lg:divide-y-0 lg:divide-x divide-[#1D2029]">
            {/* Left Canonical Input */}
            <div className="p-5 space-y-4 bg-[#0C0E13]">
              <div className="text-xs font-semibold text-neutral-300">
                1. 上游策略标准委托意图 (与市场无关)
              </div>

              <div className="space-y-3">
                <div className="space-y-1">
                  <label htmlFor="sim-venue" className="block text-xs text-neutral-400">
                    目标交易所 / 券商通道
                  </label>
                  <select
                    id="sim-venue"
                    value={simVenue}
                    onChange={(e) => {
                      const nextVenue = e.target.value as ExchangeId;
                      const ad = adapters.find((a) => a.id === nextVenue);
                      if (ad) handleLoadVenueIntoSandbox(ad);
                    }}
                    className="w-full px-3 py-2 rounded bg-[#090A0D] border border-[#262B38] text-xs text-white focus:outline-none focus:border-blue-500"
                  >
                    {adapters.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({CATEGORY_LABELS[a.category]})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="sim-symbol" className="block text-xs text-neutral-400">
                    标准标的 (Canonical Symbol)
                  </label>
                  <select
                    id="sim-symbol"
                    value={simSymbol}
                    onChange={(e) => {
                      const sym = e.target.value as SymbolId;
                      setSimSymbol(sym);
                      const m = getSymbolMeta(sym);
                      setSimPrice(String(m.basePrice));
                    }}
                    className="w-full px-3 py-2 rounded bg-[#090A0D] border border-[#262B38] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
                  >
                    {SYMBOLS.map((s) => (
                      <option key={s.symbol} value={s.symbol}>
                        {s.symbol} · {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="sim-side" className="block text-xs text-neutral-400">
                      买卖方向
                    </label>
                    <select
                      id="sim-side"
                      value={simSide}
                      onChange={(e) => setSimSide(e.target.value as OrderSide)}
                      className="w-full px-3 py-2 rounded bg-[#090A0D] border border-[#262B38] text-xs text-white"
                    >
                      <option value="BUY">买入 (BUY)</option>
                      <option value="SELL">卖出 (SELL)</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="sim-type" className="block text-xs text-neutral-400">
                      委托类型
                    </label>
                    <select
                      id="sim-type"
                      value={simType}
                      onChange={(e) => setSimType(e.target.value as OrderType)}
                      className="w-full px-3 py-2 rounded bg-[#090A0D] border border-[#262B38] text-xs text-white"
                    >
                      <option value="LIMIT">限价 (LIMIT)</option>
                      <option value="MARKET">市价 (MARKET)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="sim-qty" className="block text-xs text-neutral-400">
                      策略原始数量
                    </label>
                    <input
                      id="sim-qty"
                      type="number"
                      step="any"
                      value={simQty}
                      onChange={(e) => setSimQty(e.target.value)}
                      className="w-full px-3 py-2 rounded bg-[#090A0D] border border-[#262B38] text-xs font-mono tabular-nums text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="sim-price" className="block text-xs text-neutral-400">
                      目标价格
                    </label>
                    <input
                      id="sim-price"
                      type="number"
                      step="any"
                      value={simPrice}
                      onChange={(e) => setSimPrice(e.target.value)}
                      className="w-full px-3 py-2 rounded bg-[#090A0D] border border-[#262B38] text-xs font-mono tabular-nums text-white"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Right Normalized Output + Wire JSON */}
            <div className="p-5 grid grid-cols-1 xl:grid-cols-2 gap-5">
              <div className="space-y-4">
                <div className="text-xs font-semibold text-neutral-300 flex items-center gap-1.5">
                  <ArrowRight className="h-3.5 w-3.5 text-sky-400" />
                  <span>2. 接入层自动标准化结果</span>
                </div>

                <div className="grid grid-cols-2 gap-3 font-mono tabular-nums text-xs">
                  <div className="p-3 rounded bg-[#090A0D] border border-[#1D2029]">
                    <div className="text-[11px] font-sans text-neutral-500">通道原生代码</div>
                    <div className="text-sm font-semibold text-sky-400 mt-1">
                      {normalizedResult.nativeSymbol}
                    </div>
                  </div>
                  <div className="p-3 rounded bg-[#090A0D] border border-[#1D2029]">
                    <div className="text-[11px] font-sans text-neutral-500">手数对齐后数量</div>
                    <div className="text-sm font-semibold text-white mt-1">
                      {normalizedResult.normalizedQty}{' '}
                      <span className="text-[11px] text-neutral-500 font-normal">
                        (步长 {normalizedResult.lotSizeApplied})
                      </span>
                    </div>
                  </div>
                  <div className="p-3 rounded bg-[#090A0D] border border-[#1D2029]">
                    <div className="text-[11px] font-sans text-neutral-500">结算 / 开平标志</div>
                    <div className="text-sm font-semibold text-white mt-1">
                      {normalizedResult.settlementRule} · {normalizedResult.orderOffset}
                    </div>
                  </div>
                  <div className="p-3 rounded bg-[#090A0D] border border-[#1D2029]">
                    <div className="text-[11px] font-sans text-neutral-500">预估总成本 (佣金+税)</div>
                    <div className="text-sm font-semibold text-[#0ECB81] mt-1">
                      {normalizedResult.totalEstimatedCost.toFixed(2)} {normalizedResult.currency}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-neutral-400">
                    自动执行的差异抹平规则：
                  </div>
                  {normalizedResult.adjustments.length === 0 ? (
                    <p className="text-xs text-neutral-500">
                      当前参数已直接满足 {normalizedResult.venueName} 规范，无需额外裁剪。
                    </p>
                  ) : (
                    <ul className="space-y-1 text-xs text-neutral-300">
                      {normalizedResult.adjustments.map((adj, idx) => (
                        <li key={idx} className="leading-relaxed">
                          · {adj}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="space-y-3 flex flex-col">
                <div className="text-xs font-semibold text-neutral-300 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5">
                    <Code2 className="h-3.5 w-3.5 text-amber-400" />
                    <span>3. 目标通道原生协议载荷</span>
                  </span>
                  <span className="text-[11px] font-mono text-neutral-500">
                    {normalizedResult.protocol}
                  </span>
                </div>
                <pre className="flex-1 p-4 rounded bg-[#090A0D] border border-[#1D2029] font-mono text-[11px] text-sky-300 overflow-x-auto leading-relaxed">
                  {JSON.stringify(normalizedResult.nativePayload, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        </section>
        </>
        )}
      </div>
    </div>
  );
}
