import { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Loader2,
  Lock,
  Newspaper,
  Radio,
  ShieldCheck,
} from 'lucide-react';
import type {
  SentimentProviderCategory,
  SentimentProviderId,
  SentimentProviderInfo,
  SentimentProviderTestResult,
} from '../quant/types';

interface SentimentGatewaySectionProps {
  providers: SentimentProviderInfo[];
  enabledProviders: SentimentProviderId[];
  onToggleProvider: (id: SentimentProviderId) => void;
  onJumpToTerminal: () => void;
}

const PROVIDER_CATEGORY_LABELS: Record<'ALL' | SentimentProviderCategory, string> = {
  ALL: '全部舆情源',
  RESEARCH_RSS: '研报与快讯',
  MARKET_NEWS_API: '财经新闻 API',
  CRYPTO_SENTIMENT: '加密舆情',
  CUSTOM_FEED: '自定义 RSS',
};

const ASSET_LABEL_MAP: Record<string, string> = {
  CRYPTO: '加密',
  US_HK_EQUITY: '美港股',
  CN_ASHARE_FUTURES: 'A股/期',
};

const SENTIMENT_ABSTRACTION_PILLARS = [
  {
    index: '01',
    title: '多源协议统一标准',
    detail: '无论是 RSS/Atom XML 还是 Finnhub / Alpha Vantage / CryptoPanic / NewsAPI / Benzinga REST JSON，接入层统一输出标准 SentimentEvent 结构。',
  },
  {
    index: '02',
    title: '跨市场标的自动映射',
    detail: '策略与图表仅需传标准代码（NVDA.US · BTC/USDT · 00700.HK），接入层自动转换为各新闻接口所需代码（CRYPTO:BTC、TCEHY 或实体检索式）。',
  },
  {
    index: '03',
    title: '情绪打分归一化与去重',
    detail: '优先保留 Alpha Vantage NLP 原生情绪分与 CryptoPanic 社区投票净值，统一折算至 -100~+100，并按小时窗口自动剔除跨源重复新闻。',
  },
  {
    index: '04',
    title: '服务端密钥与安全校验',
    detail: '所有新闻 API Key 仅存于服务端环境变量，前端零明文暴露；自定义 RSS 地址强制校验公网 HTTPS，拦截内网与元数据地址。',
  },
];

export function SentimentGatewaySection({
  providers,
  enabledProviders,
  onToggleProvider,
  onJumpToTerminal,
}: SentimentGatewaySectionProps) {
  const [catFilter, setCatFilter] = useState<'ALL' | SentimentProviderCategory>('ALL');
  const [testingId, setTestingId] = useState<SentimentProviderId | null>(null);
  const [testResult, setTestResult] = useState<SentimentProviderTestResult | null>(null);

  const filteredProviders = useMemo(() => {
    if (catFilter === 'ALL') return providers;
    return providers.filter((p) => p.category === catFilter);
  }, [providers, catFilter]);

  const configuredCount = providers.filter((p) => p.configured).length;
  const activeReadyCount = providers.filter(
    (p) => p.configured && enabledProviders.includes(p.id)
  ).length;

  const handleTestProvider = async (id: SentimentProviderId) => {
    setTestingId(id);
    setTestResult(null);
    try {
      const res = await fetch(`/api/sentiment/providers/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      });
      const data = (await res.json()) as SentimentProviderTestResult;
      setTestResult(data);
    } catch {
      setTestResult({
        providerId: id,
        ok: false,
        latencyMs: 0,
        sampleCount: 0,
        sampleHeadlines: [],
        message: '无法连接服务端舆情检测接口，请检查后端服务状态。',
      });
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Server-Side News & Sentiment API Configuration Checklist */}
      <section className="border border-[#20242E] rounded-md bg-[#0F1117] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 text-purple-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                多源舆情与新闻 API 统一接入配置（与交易所网关同层管理）
              </h2>
              <p className="text-xs text-neutral-400 mt-0.5">
                所有新闻与情绪 API 均在服务端完成拉取、清洗、去重与 K 线时间锚定；支持同时开启多个数据源聚合叠加至主图。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
            <div>
              <span className="text-neutral-500 font-sans">服务端已就绪：</span>
              <span className="text-[#0ECB81] font-semibold tabular-nums">
                {configuredCount} / {providers.length} 源
              </span>
            </div>
            <div>
              <span className="text-neutral-500 font-sans">图表当前聚合：</span>
              <span className="text-purple-300 font-semibold tabular-nums">
                {activeReadyCount} 源运行中
              </span>
            </div>
            <button
              type="button"
              onClick={onJumpToTerminal}
              className="px-3 py-1.5 rounded bg-[#1B2335] border border-blue-500/35 text-blue-300 hover:bg-[#24304B] font-sans transition-colors whitespace-nowrap"
            >
              前往图表查看舆情图层
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-[#1C202A] text-xs">
          <div className="space-y-1">
            <div className="font-semibold text-neutral-200">
              方式 1 · Seeking Alpha 免密钥默认直连
            </div>
            <p className="text-neutral-400 leading-relaxed">
              Seeking Alpha 官方 Combined XML 已默认开启，零配置即可实时同步研报与快讯并锚定至 K 线图。
            </p>
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-neutral-200">
              方式 2 · 在 Secrets 配置主流财经新闻 API Key
            </div>
            <p className="text-neutral-400 leading-relaxed">
              在左侧 Secrets 添加 <code className="text-sky-300 font-mono">FINNHUB_API_KEY</code>、
              <code className="text-sky-300 font-mono">ALPHA_VANTAGE_API_KEY</code>、
              <code className="text-sky-300 font-mono">CRYPTOPANIC_API_KEY</code>、
              <code className="text-sky-300 font-mono">NEWSAPI_KEY</code> 或{' '}
              <code className="text-sky-300 font-mono">BENZINGA_API_KEY</code>。
            </p>
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-neutral-200">
              方式 3 · 接入私有 RSSHub / 付费财经订阅源
            </div>
            <p className="text-neutral-400 leading-relaxed">
              配置 <code className="text-purple-300 font-mono">CUSTOM_NEWS_RSS_URL</code>（如自建 RSSHub 金十/财联社/推特 HTTPS 地址），即可自动标准化入图。
            </p>
          </div>
        </div>
      </section>

      {/* 4-Pillar Sentiment Gateway Abstraction Matrix */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 border border-[#20242E] rounded-md bg-[#0F1117] divide-y md:divide-y-0 md:divide-x divide-[#1D2029]">
        {SENTIMENT_ABSTRACTION_PILLARS.map((p) => (
          <div key={p.index} className="p-4 space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-purple-400">{p.index}</span>
              <h3 className="text-xs font-semibold text-white">{p.title}</h3>
            </div>
            <p className="text-xs text-neutral-400 leading-relaxed">{p.detail}</p>
          </div>
        ))}
      </section>

      {/* Provider Category Tabs + Security Note */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex flex-wrap items-center gap-1 p-1 rounded bg-[#0F1117] border border-[#20242E]"
            role="tablist"
            aria-label="舆情与新闻源分类筛选"
          >
            {(
              ['ALL', 'RESEARCH_RSS', 'MARKET_NEWS_API', 'CRYPTO_SENTIMENT', 'CUSTOM_FEED'] as const
            ).map((cat) => {
              const count =
                cat === 'ALL'
                  ? providers.length
                  : providers.filter((p) => p.category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={catFilter === cat}
                  onClick={() => setCatFilter(cat)}
                  className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap ${
                    catFilter === cat
                      ? 'bg-purple-600 text-white font-medium'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {PROVIDER_CATEGORY_LABELS[cat]} ({count})
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-xs text-neutral-500">
            <Lock className="h-3.5 w-3.5 text-[#0ECB81]" />
            <span>API 密钥与私有源地址仅由服务端进程读取，前端零泄露</span>
          </div>
        </div>

        {/* Connectivity Diagnostic Drawer */}
        {testResult && (
          <div
            role="status"
            className="border border-[#242938] rounded-md bg-[#0C0E14] p-4 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span
                  className={
                    testResult.ok
                      ? 'text-[#0ECB81] font-semibold'
                      : 'text-amber-400 font-semibold'
                  }
                >
                  {testResult.ok ? '舆情 API 连通测试通过' : '舆情源尚未配置或测试未通过'}
                </span>
                <span className="font-mono text-neutral-400">
                  · {testResult.providerId.toUpperCase()}
                </span>
                {testResult.latencyMs > 0 && (
                  <span className="font-mono text-neutral-500 tabular-nums">
                    · {testResult.latencyMs}ms · 样本 {testResult.sampleCount} 条
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setTestResult(null)}
                className="text-neutral-500 hover:text-neutral-200"
              >
                收起
              </button>
            </div>
            <p className="text-xs text-neutral-200 leading-relaxed">{testResult.message}</p>
            {testResult.missingEnvVars && testResult.missingEnvVars.length > 0 && (
              <div className="text-[11px] font-mono text-sky-300 bg-[#090A0D] border border-[#1E222C] rounded px-3 py-2">
                所需 Secrets 环境变量：{testResult.missingEnvVars.join('  |  ')}
              </div>
            )}
            {testResult.sampleHeadlines.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-[#181B23]">
                <div className="text-[11px] text-neutral-500">最新拉取样本预览：</div>
                <ul className="space-y-1 text-xs text-neutral-300">
                  {testResult.sampleHeadlines.map((hl, idx) => (
                    <li key={idx} className="truncate">
                      · {hl}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Sentiment & News API Directory Table */}
        <div className="border border-[#20242E] rounded-md bg-[#0F1117] overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#0B0D11] text-neutral-500 border-b border-[#1E222C]">
              <tr>
                <th className="py-3 px-4 font-medium">舆情 / 新闻 API 通道</th>
                <th className="py-3 px-3 font-medium">协议与目标主机</th>
                <th className="py-3 px-3 font-medium">接入层标准化能力</th>
                <th className="py-3 px-3 font-medium">服务端凭据状态</th>
                <th className="py-3 px-4 font-medium text-right">诊断与图层开关</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181B23]">
              {filteredProviders.map((prov) => {
                const isEnabled = enabledProviders.includes(prov.id);
                const isTesting = testingId === prov.id;

                return (
                  <tr
                    key={prov.id}
                    className={isEnabled && prov.configured ? 'bg-[#151826]' : 'hover:bg-[#13161E]'}
                  >
                    <td className="py-3.5 px-4 align-top">
                      <div className="flex items-center gap-1.5 font-semibold text-white whitespace-nowrap">
                        <Newspaper className="h-3.5 w-3.5 text-purple-400 shrink-0" />
                        <span>{prov.name}</span>
                      </div>
                      <div className="text-[11px] text-neutral-500 mt-0.5">
                        支持：{prov.supportedAssetClasses.map((a) => ASSET_LABEL_MAP[a] ?? a).join(' · ')}
                        {prov.nativeSentimentScore ? ' · 含原生情绪分' : ''}
                      </div>
                    </td>

                    <td className="py-3.5 px-3 align-top font-mono">
                      <div className="text-neutral-200">{prov.protocol}</div>
                      <div className="text-[11px] text-neutral-500 mt-0.5">{prov.endpointHost}</div>
                    </td>

                    <td className="py-3.5 px-3 align-top text-neutral-400 max-w-[320px] leading-relaxed">
                      {prov.abstractionNotes}
                    </td>

                    <td className="py-3.5 px-3 align-top whitespace-nowrap">
                      {!prov.requiresKey ? (
                        <div>
                          <div className="text-[#0ECB81] font-medium">免密钥直连就绪</div>
                          <div className="text-[11px] text-neutral-500 mt-0.5">官方公共 XML</div>
                        </div>
                      ) : prov.configured ? (
                        <div>
                          <div className="text-[#0ECB81] font-medium">密钥已就绪</div>
                          <div className="text-[11px] text-neutral-500 font-mono mt-0.5">
                            {prov.requiredEnvVars[0]}
                          </div>
                        </div>
                      ) : (
                        <div>
                          <div className="text-amber-400">待配服务端 Secrets</div>
                          <div className="text-[11px] text-neutral-500 font-mono mt-0.5">
                            {prov.missingEnvVars.join(', ')}
                          </div>
                        </div>
                      )}
                    </td>

                    <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isTesting}
                          onClick={() => handleTestProvider(prov.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#272C3A] text-neutral-200 hover:text-white hover:bg-[#1C212E] disabled:opacity-50 transition-colors"
                        >
                          {isTesting ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Activity className="h-3 w-3 text-sky-400" />
                          )}
                          <span>测试连通</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onToggleProvider(prov.id)}
                          aria-pressed={isEnabled}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded border transition-colors ${
                            isEnabled
                              ? 'bg-purple-500/15 border-purple-500/45 text-purple-200 hover:bg-purple-500/25'
                              : 'bg-[#11141C] border-[#272C3A] text-neutral-400 hover:text-white hover:bg-[#1C212E]'
                          }`}
                        >
                          {isEnabled ? (
                            <>
                              <CheckCircle2 className="h-3.5 w-3.5 text-purple-300" />
                              <span>已接入图层</span>
                            </>
                          ) : (
                            <>
                              <Radio className="h-3.5 w-3.5" />
                              <span>接入图层</span>
                            </>
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
