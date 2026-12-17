import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Loader2,
  Lock,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react';
import {
  AGENT_PROVIDER_PREF_EVENT,
  buildMcpClientSnippets,
  loadAgentProviderPref,
  saveAgentProviderPref,
  type AgentProviderPref,
} from '../lib/agentProviderPrefs';
import type {
  AgentProviderCatalogItem,
  AgentProviderCategory,
  AgentProviderId,
  AgentProviderModelOption,
  AgentProviderModelsResult,
  AgentProviderTestResult,
} from '../quant/agentKit/types';

interface AiModelGatewaySectionProps {
  onOpenAgentDrawer?: () => void;
}

const CATEGORY_LABELS: Record<'ALL' | AgentProviderCategory, string> = {
  ALL: '全部模型引擎',
  CODEX_OPENAI: 'Codex / OpenAI',
  ANTHROPIC: 'Anthropic Claude',
  CUSTOM_COMPATIBLE: '自定义兼容中转',
  CLOUD_MULTI: '云端聚合',
  LOCAL_BRIDGE: '本机代理',
};

const MODEL_GATEWAY_PILLARS = [
  {
    index: '01',
    title: '原生 Codex 与 Claude 双协议',
    detail:
      'Codex 走 OpenAI Responses API（可切换 Chat），Anthropic 走原生 Messages API 并支持 Extended Thinking 与 ANTHROPIC_BASE_URL 反代。',
  },
  {
    index: '02',
    title: '任意自定义模型与中转网关',
    detail:
      '接入 OneAPI / NewAPI / LiteLLM / Codex 反代 / vLLM，支持在抽屉直接输入任意 Model ID 或通过 AI_PROVIDERS_JSON 挂载无限自定义引擎。',
  },
  {
    index: '03',
    title: '在线模型发现与一键验活',
    detail:
      '点击「拉取模型」自动调用上游 /models 实时列出账户可用模型；「测试连通」校验服务端凭据、延迟与可用模型样本。',
  },
  {
    index: '04',
    title: '双向 Codex CLI / Claude Code 挂载',
    detail:
      '既可在 QuantDesk 内调用你的 Codex/Claude 模型，也可通过标准 /mcp 将 QuantDesk 的 17 个量化/风控/联网工具直接挂入 Codex CLI 与 Claude Code。',
  },
];

export function AiModelGatewaySection({ onOpenAgentDrawer }: AiModelGatewaySectionProps) {
  const [providers, setProviders] = useState<AgentProviderCatalogItem[]>([]);
  const [mcpAuthConfigured, setMcpAuthConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [catFilter, setCatFilter] = useState<'ALL' | AgentProviderCategory>('ALL');
  const [pref, setPref] = useState<AgentProviderPref>(() => loadAgentProviderPref());
  const [testingId, setTestingId] = useState<AgentProviderId | null>(null);
  const [testResult, setTestResult] = useState<AgentProviderTestResult | null>(null);
  const [discoveringId, setDiscoveringId] = useState<AgentProviderId | null>(null);
  const [discoveredByProvider, setDiscoveredByProvider] = useState<
    Record<string, AgentProviderModelsResult>
  >({});
  const [mcpClientTab, setMcpClientTab] = useState<'codex' | 'claude' | 'cursor'>('codex');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fetchProviders = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/agent/providers');
      const data = (await resp.json()) as {
        ok?: boolean;
        mcpAuthConfigured?: boolean;
        providers?: AgentProviderCatalogItem[];
      };
      if (data?.providers) {
        setProviders(data.providers);
        setMcpAuthConfigured(Boolean(data.mcpAuthConfigured));
      }
    } catch {
      // keep previous list on transient failure
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchProviders();
  }, [fetchProviders]);

  useEffect(() => {
    const onUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<AgentProviderPref>).detail;
      if (detail) setPref(detail);
    };
    window.addEventListener(AGENT_PROVIDER_PREF_EVENT, onUpdated);
    return () => window.removeEventListener(AGENT_PROVIDER_PREF_EVENT, onUpdated);
  }, []);

  const filteredProviders = useMemo(() => {
    if (catFilter === 'ALL') return providers;
    return providers.filter((p) => p.category === catFilter);
  }, [providers, catFilter]);

  const configuredCount = providers.filter((p) => p.configured && !p.isLocal).length;
  const activeProviderObj = providers.find((p) => p.id === pref.provider) ?? null;

  const handleActivateProvider = (prov: AgentProviderCatalogItem, overrideModelId?: string) => {
    const next: AgentProviderPref = {
      ...pref,
      provider: prov.id,
      modelId: overrideModelId?.trim() || prov.defaultModel,
      wireApi: prov.defaultWireApi ?? 'auto',
    };
    setPref(next);
    saveAgentProviderPref(next);
  };

  const handleTestProvider = async (prov: AgentProviderCatalogItem) => {
    setTestingId(prov.id);
    setTestResult(null);
    try {
      const resp = await fetch(`/api/agent/providers/${encodeURIComponent(prov.id)}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ollamaBaseUrl: prov.id === 'ollama' ? pref.ollamaBaseUrl : undefined,
        }),
      });
      const data = (await resp.json()) as AgentProviderTestResult;
      setTestResult(data);
    } catch {
      setTestResult({
        providerId: prov.id,
        ok: false,
        latencyMs: 0,
        endpointHost: prov.endpointHost || '-',
        message: '无法连接服务端模型连通检测接口，请确认后端服务运行正常。',
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleDiscoverModels = async (prov: AgentProviderCatalogItem) => {
    setDiscoveringId(prov.id);
    try {
      const qs =
        prov.id === 'ollama'
          ? `?ollamaBaseUrl=${encodeURIComponent(pref.ollamaBaseUrl)}`
          : '';
      const resp = await fetch(`/api/agent/providers/${encodeURIComponent(prov.id)}/models${qs}`);
      const data = (await resp.json()) as AgentProviderModelsResult;
      setDiscoveredByProvider((cur) => ({ ...cur, [prov.id]: data }));
    } catch {
      setDiscoveredByProvider((cur) => ({
        ...cur,
        [prov.id]: {
          providerId: prov.id,
          ok: false,
          source: 'catalog-fallback',
          models: prov.models,
          message: '拉取上游模型表失败，请检查网络连接。',
        },
      }));
    } finally {
      setDiscoveringId(null);
    }
  };

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const mcpSnippets = useMemo(
    () => buildMcpClientSnippets(origin, mcpAuthConfigured),
    [origin, mcpAuthConfigured]
  );

  const activeMcpCode =
    mcpClientTab === 'codex'
      ? mcpSnippets.codexCli
      : mcpClientTab === 'claude'
        ? mcpSnippets.claudeCode
        : mcpSnippets.cursorJson;

  const handleCopyText = (key: string, text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text).then(() => {
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey(null), 1800);
      });
    }
  };

  return (
    <div className="space-y-6" data-testid="ai-model-gateway-section">
      {/* Configuration & Security Architecture Banner */}
      <section className="border border-[#20242E] rounded-md bg-[#0F1117] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                AI 模型与 Agent 引擎网关（支持自有 Codex / Anthropic / 任意兼容中转）
              </h2>
              <p className="text-xs text-neutral-400 mt-0.5">
                所有模型 API Key 仅由服务端 Secrets / .env 读取，页面绝不采集明文密钥；选中任意引擎后，「AI 决策官」与「图表解盘」自动同步切换。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
            <div>
              <span className="text-neutral-500 font-sans">已配置云端引擎：</span>
              <span className="text-[#0ECB81] font-semibold tabular-nums">
                {configuredCount} / {providers.filter((p) => !p.isLocal).length}
              </span>
            </div>
            <div>
              <span className="text-neutral-500 font-sans">当前默认：</span>
              <span className="text-sky-300 font-semibold">
                {activeProviderObj?.shortLabel ?? pref.provider} · {pref.modelId}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void fetchProviders()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#272C3A] text-neutral-300 hover:text-white hover:bg-[#171B24] font-sans transition-colors whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新引擎状态</span>
            </button>
            {onOpenAgentDrawer && (
              <button
                type="button"
                onClick={onOpenAgentDrawer}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#1B2335] border border-blue-500/35 text-blue-300 hover:bg-[#24304B] font-sans transition-colors whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>打开 AI 决策官</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-[#1C202A] text-xs">
          <div className="space-y-1">
            <div className="font-semibold text-neutral-200">
              方式 1 · 接入你的 OpenAI Codex / GPT-5
            </div>
            <p className="text-neutral-400 leading-relaxed">
              在 Secrets 配置 <code className="text-sky-300 font-mono">CODEX_API_KEY</code>（或复用{' '}
              <code className="text-sky-300 font-mono">OPENAI_API_KEY</code>），若有私有中转可加配{' '}
              <code className="text-sky-300 font-mono">CODEX_BASE_URL</code> 与{' '}
              <code className="text-sky-300 font-mono">CODEX_MODEL</code>。
            </p>
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-neutral-200">
              方式 2 · 接入你的 Anthropic Claude（含反代）
            </div>
            <p className="text-neutral-400 leading-relaxed">
              配置 <code className="text-emerald-300 font-mono">ANTHROPIC_API_KEY</code>，若使用私有中转 / LiteLLM 同步配置{' '}
              <code className="text-emerald-300 font-mono">ANTHROPIC_BASE_URL</code>（自动补齐 /v1），支持 Claude 4.6 与扩展思考。
            </p>
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-neutral-200">
              方式 3 · 接入 OneAPI / NewAPI / 多自定义网关
            </div>
            <p className="text-neutral-400 leading-relaxed">
              配置 <code className="text-amber-300 font-mono">CUSTOM_OPENAI_BASE_URL</code> +{' '}
              <code className="text-amber-300 font-mono">CUSTOM_OPENAI_API_KEY</code>，或通过{' '}
              <code className="text-amber-300 font-mono">AI_PROVIDERS_JSON</code> 一次注册多个私有模型池。
            </p>
          </div>
        </div>
      </section>

      {/* 4-Pillar Abstraction Matrix */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 border border-[#20242E] rounded-md bg-[#0F1117] divide-y md:divide-y-0 md:divide-x divide-[#1D2029]">
        {MODEL_GATEWAY_PILLARS.map((p) => (
          <div key={p.index} className="p-4 space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-sky-400">{p.index}</span>
              <h3 className="text-xs font-semibold text-white">{p.title}</h3>
            </div>
            <p className="text-xs text-neutral-400 leading-relaxed">{p.detail}</p>
          </div>
        ))}
      </section>

      {/* Provider Directory */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex flex-wrap items-center gap-1 p-1 rounded bg-[#0F1117] border border-[#20242E]"
            role="tablist"
            aria-label="AI 模型提供商分类筛选"
          >
            {(
              [
                'ALL',
                'CODEX_OPENAI',
                'ANTHROPIC',
                'CUSTOM_COMPATIBLE',
                'CLOUD_MULTI',
                'LOCAL_BRIDGE',
              ] as const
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
                  className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap cursor-pointer ${
                    catFilter === cat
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
            <span>所有模型密钥严格隔离在服务端环境变量，支持任意自定义模型名</span>
          </div>
        </div>

        {/* Live Connectivity Test Diagnostic Result */}
        {testResult && (
          <div
            role="status"
            data-testid="ai-provider-test-result"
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
                  {testResult.ok ? '模型端点连通测试通过' : '引擎尚未配置或连接未通过'}
                </span>
                <span className="font-mono text-neutral-400">
                  · {testResult.providerId.toUpperCase()} ({testResult.endpointHost})
                </span>
                {testResult.latencyMs > 0 && (
                  <span className="font-mono text-neutral-500 tabular-nums">
                    · {testResult.latencyMs}ms
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setTestResult(null)}
                className="text-neutral-500 hover:text-neutral-200 cursor-pointer"
              >
                收起
              </button>
            </div>
            <p className="text-xs text-neutral-200 leading-relaxed">{testResult.message}</p>
            {testResult.missingEnvVars && testResult.missingEnvVars.length > 0 && (
              <div className="text-[11px] font-mono text-sky-300 bg-[#090A0D] border border-[#1E222C] rounded px-3 py-2">
                请在 Secrets / .env 配置：{testResult.missingEnvVars.join('  |  ')}
              </div>
            )}
            {testResult.sampleModels && testResult.sampleModels.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] font-mono text-neutral-300">
                <span className="font-sans text-neutral-500">在线模型样本：</span>
                <span>{testResult.sampleModels.join(' · ')}</span>
              </div>
            )}
          </div>
        )}

        {/* Providers Table */}
        <div className="border border-[#20242E] rounded-md bg-[#0F1117] overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#0B0D11] text-neutral-500 border-b border-[#1E222C]">
              <tr>
                <th className="py-3 px-4 font-medium">模型提供商 / 引擎</th>
                <th className="py-3 px-3 font-medium">通信协议与目标端点</th>
                <th className="py-3 px-3 font-medium">预设与发现模型</th>
                <th className="py-3 px-3 font-medium">服务端凭据状态</th>
                <th className="py-3 px-4 font-medium text-right">诊断与启用</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181B23]">
              {filteredProviders.map((prov) => {
                const isActive = pref.provider === prov.id;
                const isTesting = testingId === prov.id;
                const isDiscovering = discoveringId === prov.id;
                const discovered = discoveredByProvider[prov.id];
                const displayModels: AgentProviderModelOption[] =
                  discovered?.models && discovered.models.length > 0
                    ? discovered.models
                    : prov.models;

                return (
                  <tr
                    key={prov.id}
                    data-testid={`ai-provider-row-${prov.id}`}
                    className={isActive ? 'bg-[#161B26]' : 'hover:bg-[#13161E]'}
                  >
                    <td className="py-3.5 px-4 align-top">
                      <div className="flex items-center gap-1.5 font-semibold text-white whitespace-nowrap">
                        <Bot className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                        <span>{prov.name}</span>
                      </div>
                      <p className="text-[11px] text-neutral-400 mt-1 max-w-[290px] leading-relaxed">
                        {prov.notes}
                      </p>
                    </td>

                    <td className="py-3.5 px-3 align-top font-mono">
                      <div className="text-neutral-200">{prov.protocolLabel}</div>
                      <div className="text-[11px] text-neutral-500 mt-0.5 break-all">
                        {prov.endpointHost || '-'}
                      </div>
                      {prov.optionalEnvVars && prov.optionalEnvVars.length > 0 && (
                        <div className="text-[10.5px] text-neutral-500 mt-1">
                          可选：{prov.optionalEnvVars.slice(0, 2).join(' · ')}
                        </div>
                      )}
                    </td>

                    <td className="py-3.5 px-3 align-top max-w-[270px]">
                      <div className="font-mono text-neutral-200">
                        默认：{prov.defaultModel}
                      </div>
                      <div className="flex flex-wrap gap-1 mt-1.5">
                        {displayModels.slice(0, 4).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => handleActivateProvider(prov, m.id)}
                            title={`一键启用 ${prov.shortLabel} / ${m.id}`}
                            className={`px-1.5 py-0.5 rounded border text-[10.5px] font-mono transition-colors cursor-pointer ${
                              isActive && pref.modelId === m.id
                                ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                                : 'border-[#252B3B] bg-[#0B0E14] text-neutral-400 hover:text-white hover:border-[#3A4358]'
                            }`}
                          >
                            {m.id}
                          </button>
                        ))}
                      </div>
                      {discovered?.message && (
                        <div
                          className={`text-[10.5px] mt-1.5 ${
                            discovered.ok ? 'text-[#0ECB81]' : 'text-amber-400'
                          }`}
                        >
                          {discovered.message}
                        </div>
                      )}
                    </td>

                    <td className="py-3.5 px-3 align-top whitespace-nowrap">
                      {prov.isLocal ? (
                        <div>
                          <div className="text-[#0ECB81] font-medium">本机回环就绪</div>
                          <div className="text-[11px] text-neutral-500 font-mono mt-0.5">
                            localhost / 127.0.0.1
                          </div>
                        </div>
                      ) : prov.configured ? (
                        <div>
                          <div className="text-[#0ECB81] font-medium">服务端密钥已就绪</div>
                          <div className="text-[11px] text-neutral-500 font-mono mt-0.5">
                            {prov.envVarHint}
                          </div>
                        </div>
                      ) : (
                        <div>
                          <div className="text-amber-400">待配 Secrets</div>
                          <div className="text-[11px] text-neutral-500 font-mono mt-0.5">
                            {prov.missingEnvVars.slice(0, 2).join(', ')}
                          </div>
                        </div>
                      )}
                    </td>

                    <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isTesting}
                          data-testid={`ai-provider-test-btn-${prov.id}`}
                          onClick={() => void handleTestProvider(prov)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#272C3A] text-neutral-200 hover:text-white hover:bg-[#1C212E] disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          {isTesting ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Activity className="h-3 w-3 text-sky-400" />
                          )}
                          <span>测试连通</span>
                        </button>

                        {prov.supportsModelDiscovery && (
                          <button
                            type="button"
                            disabled={isDiscovering}
                            data-testid={`ai-provider-discover-btn-${prov.id}`}
                            onClick={() => void handleDiscoverModels(prov)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#272C3A] text-neutral-300 hover:text-white hover:bg-[#1C212E] disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            {isDiscovering ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Cpu className="h-3 w-3 text-neutral-400" />
                            )}
                            <span>拉取模型</span>
                          </button>
                        )}

                        {isActive ? (
                          <span className="inline-flex items-center gap-1 text-sky-400 font-medium px-2">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>当前引擎</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            data-testid={`ai-provider-activate-btn-${prov.id}`}
                            onClick={() => handleActivateProvider(prov)}
                            className="px-2.5 py-1.5 rounded bg-[#1B2335] border border-blue-500/35 text-blue-300 hover:bg-[#24304B] transition-colors cursor-pointer"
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

      {/* External Agent CLI & MCP Bidirectional Integration */}
      <section className="border border-[#20242E] rounded-md bg-[#0F1117] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2029] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Terminal className="h-4 w-4 text-emerald-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                外部 Codex CLI / Claude Code 反向接入 QuantDesk（标准 MCP Server）
              </h2>
              <p className="text-xs text-neutral-400 mt-0.5">
                如果你已经在本地订阅了 Codex CLI 或 Claude Code，可直接把本终端的 17 个量化传感器、实盘敞口体检、联网催化与预填下单工具通过标准 Streamable HTTP MCP 挂载进去。
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="font-mono text-neutral-400">{mcpSnippets.mcpUrl}</span>
            <span className="text-neutral-600">·</span>
            <span className={mcpAuthConfigured ? 'text-[#0ECB81]' : 'text-amber-400'}>
              {mcpAuthConfigured ? 'Bearer Token 鉴权已启用' : '仅限本机 localhost 访问'}
            </span>
          </div>
        </div>

        <div className="p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="flex items-center gap-1 p-1 rounded bg-[#090A0D] border border-[#1E222C]"
              role="tablist"
              aria-label="选择外部 Agent 客户端配置"
            >
              {(
                [
                  { id: 'codex', label: 'OpenAI Codex CLI' },
                  { id: 'claude', label: 'Anthropic Claude Code' },
                  { id: 'cursor', label: 'Cursor / 通用 MCP JSON' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={mcpClientTab === tab.id}
                  onClick={() => setMcpClientTab(tab.id)}
                  className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap cursor-pointer ${
                    mcpClientTab === tab.id
                      ? 'bg-[#2563EB] text-white font-medium'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => handleCopyText(mcpClientTab, activeMcpCode)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#272C3A] bg-[#131722] text-xs text-sky-300 hover:bg-[#1B2130] transition-colors cursor-pointer"
            >
              {copiedKey === mcpClientTab ? (
                <Check className="h-3.5 w-3.5 text-[#0ECB81]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copiedKey === mcpClientTab ? '已复制命令/配置' : '一键复制'}</span>
            </button>
          </div>

          <pre className="p-4 rounded bg-[#090A0D] border border-[#1D2029] font-mono text-[11.5px] text-sky-200 overflow-x-auto leading-relaxed">
            {activeMcpCode}
          </pre>

          <div className="flex items-center gap-2 text-[11px] text-neutral-500">
            <Plug className="h-3.5 w-3.5 text-sky-400 shrink-0" />
            <span>
              如需从公网或远程机器连接 <code className="font-mono text-neutral-300">/mcp</code>，请在服务端 Secrets 设置{' '}
              <code className="font-mono text-sky-300">MCP_AUTH_TOKEN</code> 启用 Bearer 令牌校验。
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
