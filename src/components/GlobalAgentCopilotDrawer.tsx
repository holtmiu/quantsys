import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Eye,
  Loader2,
  Plug,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { buildAmbientWorkspaceContext } from '../quant/agentKit/context';
import type {
  AgentApprovalRequest,
  AgentChatMessage,
  AgentProviderCatalogItem,
  AgentProviderId,
  AgentStreamEvent,
  AgentToolTraceItem,
  AgentUiDirective,
  AmbientWorkspaceContext,
  ContextChipKey,
} from '../quant/agentKit/types';
import { cn } from '../lib/utils';

export interface AgentSeedPromptRequest {
  id: string;
  prompt: string;
  autoSend?: boolean;
}

interface GlobalAgentCopilotDrawerProps {
  open: boolean;
  onClose: () => void;
  ambientContext: AmbientWorkspaceContext;
  seedRequest?: AgentSeedPromptRequest | null;
  onConsumeSeedRequest?: () => void;
  onApplyUiDirective: (directive: AgentUiDirective) => void;
  onCancelOrderApproved?: (params: { orderId: string; symbol: string; exchangeOrderId?: string }) => void;
}

const PROVIDER_PREF_KEY = 'quantdesk_agent_provider_pref_v1';

interface ProviderPref {
  provider: AgentProviderId;
  modelId: string;
  ollamaBaseUrl: string;
}

function loadProviderPref(): ProviderPref {
  if (typeof window === 'undefined') {
    return {
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      ollamaBaseUrl: 'http://localhost:11434/v1',
    };
  }
  try {
    const raw = window.localStorage.getItem(PROVIDER_PREF_KEY);
    if (!raw) throw new Error('empty');
    const parsed = JSON.parse(raw) as Partial<ProviderPref>;
    return {
      provider: parsed.provider ?? 'gemini',
      modelId: parsed.modelId ?? 'gemini-4-hydrogen',
      ollamaBaseUrl: parsed.ollamaBaseUrl ?? 'http://localhost:11434/v1',
    };
  } catch {
    return {
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      ollamaBaseUrl: 'http://localhost:11434/v1',
    };
  }
}

function directiveLabel(d: AgentUiDirective): string {
  switch (d.type) {
    case 'PROJECT_PLAN_ON_CHART':
      return `已投影主图：${d.payload.symbol} ${d.payload.direction === 'LONG' ? '多头' : '空头'} @ ${d.payload.entryPrice}`;
    case 'PREFILL_ORDER_TICKET':
      return `已预填下单台：${d.payload.side} ${d.payload.symbol} @ ${d.payload.limitPrice}（等待人工提交）`;
    case 'SWITCH_ACTIVE_STRATEGY':
      return `已切换策略：${d.payload.strategyMode}`;
    case 'CREATE_SMART_ALERT':
      return `已建触价提醒：${d.payload.symbol} ${d.payload.condition === 'ABOVE' ? '上穿' : '下穿'} ${d.payload.targetPrice}`;
  }
}

export const GlobalAgentCopilotDrawer: React.FC<GlobalAgentCopilotDrawerProps> = ({
  open,
  onClose,
  ambientContext,
  seedRequest,
  onConsumeSeedRequest,
  onApplyUiDirective,
  onCancelOrderApproved,
}) => {
  const [providers, setProviders] = useState<AgentProviderCatalogItem[]>([]);
  const [mcpAuthConfigured, setMcpAuthConfigured] = useState(false);
  const [pref, setPref] = useState<ProviderPref>(() => loadProviderPref());
  const [mcpPanelOpen, setMcpPanelOpen] = useState(false);
  const [mcpCopied, setMcpCopied] = useState(false);
  const [enabledChips, setEnabledChips] = useState<ContextChipKey[]>([
    'symbol_tf',
    'strategy',
    'selected_region',
    'order_ticket',
    'portfolio',
  ]);
  const [inspectedChip, setInspectedChip] = useState<ContextChipKey | null>(null);
  const [messages, setMessages] = useState<AgentChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [expandedTraceIds, setExpandedTraceIds] = useState<Record<string, boolean>>({});
  const [approvingId, setApprovingId] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastSeedIdRef = useRef<string | null>(null);

  const builtContext = useMemo(
    () => buildAmbientWorkspaceContext(ambientContext, enabledChips),
    [ambientContext, enabledChips]
  );

  // Persist provider preference
  useEffect(() => {
    try {
      window.localStorage.setItem(PROVIDER_PREF_KEY, JSON.stringify(pref));
    } catch {
      // ignore storage quota errors
    }
  }, [pref]);

  // Fetch provider catalog from server when drawer opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch('/api/agent/providers')
      .then((r) => r.json())
      .then(
        (data: {
          ok?: boolean;
          defaultProvider?: AgentProviderId;
          mcpAuthConfigured?: boolean;
          providers?: AgentProviderCatalogItem[];
        }) => {
          if (cancelled || !data?.providers) return;
          setProviders(data.providers);
          setMcpAuthConfigured(Boolean(data.mcpAuthConfigured));
          setPref((cur) => {
            const exists = data.providers!.find((p) => p.id === cur.provider);
            if (!exists) {
              const def =
                data.providers!.find((p) => p.id === data.defaultProvider) ?? data.providers![0];
              return {
                ...cur,
                provider: def.id,
                modelId: def.defaultModel,
              };
            }
            return cur;
          });
        }
      )
      .catch(() => {
        // ignore network error
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Sync live workspace snapshot to MCP server quietly when drawer is open
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      fetch('/api/agent/context-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ambientContext: builtContext.snapshot }),
      }).catch(() => {});
    }, 300);
    return () => window.clearTimeout(timer);
  }, [open, builtContext.snapshot]);

  // Auto-scroll messages
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, streaming]);

  // Escape key closes drawer
  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (mcpPanelOpen) {
          setMcpPanelOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, mcpPanelOpen, onClose]);

  const sendMessage = useCallback(
    async (textToSend: string) => {
      const trimmed = textToSend.trim();
      if (!trimmed || streaming) return;

      const userMsg: AgentChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: trimmed,
        createdAt: Date.now(),
      };
      const assistantId = `a-${Date.now() + 1}`;
      const assistantPlaceholder: AgentChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        toolTraces: [],
        uiDirectives: [],
        pendingApproval: null,
      };

      const historyForApi = [
        ...messages.slice(-10).map((m) => ({ role: m.role, content: m.content })),
        { role: 'user' as const, content: trimmed },
      ];

      setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);
      setInput('');
      setStreaming(true);

      const ctrl = new AbortController();
      abortRef.current = ctrl;

      try {
        const resp = await fetch('/api/agent/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            messages: historyForApi,
            ambientContext: builtContext.snapshot,
            provider: pref.provider,
            modelId: pref.modelId,
            ollamaBaseUrl: pref.provider === 'ollama' ? pref.ollamaBaseUrl : undefined,
          }),
        });

        if (!resp.ok || !resp.body) {
          const errText = await resp.text().catch(() => `HTTP ${resp.status}`);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, content: `请求失败 (${resp.status})：${errText}` }
                : m
            )
          );
          return;
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const processLine = (line: string) => {
          const clean = line.trim();
          if (!clean) return;
          let ev: AgentStreamEvent;
          try {
            ev = JSON.parse(clean) as AgentStreamEvent;
          } catch {
            return;
          }

          if (ev.type === 'meta') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, providerUsed: ev.provider, modelUsed: ev.model }
                  : m
              )
            );
          } else if (ev.type === 'text-delta') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, content: m.content + ev.delta } : m
              )
            );
          } else if (ev.type === 'tool-call') {
            const trace: AgentToolTraceItem = {
              id: ev.id,
              toolName: ev.toolName,
              tier: ev.tier,
              status: 'running',
              args: ev.args,
            };
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, toolTraces: [...(m.toolTraces ?? []), trace] }
                  : m
              )
            );
          } else if (ev.type === 'tool-result') {
            if (ev.uiDirective) {
              onApplyUiDirective(ev.uiDirective);
            }
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantId) return m;
                const traces = (m.toolTraces ?? []).map((t) =>
                  t.id === ev.id
                    ? {
                        ...t,
                        status: ev.approvalRequest
                          ? ('approval_required' as const)
                          : ev.ok
                            ? ('done' as const)
                            : ('error' as const),
                        resultSummary: ev.summary,
                        rawResult: ev.result,
                        uiDirective: ev.uiDirective,
                        approvalRequest: ev.approvalRequest,
                      }
                    : t
                );
                const nextDirectives = ev.uiDirective
                  ? [...(m.uiDirectives ?? []), ev.uiDirective]
                  : m.uiDirectives ?? [];
                return {
                  ...m,
                  toolTraces: traces,
                  uiDirectives: nextDirectives,
                  pendingApproval: ev.approvalRequest ?? m.pendingApproval,
                };
              })
            );
          } else if (ev.type === 'error') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: m.content
                        ? `${m.content}\n\n⚠ ${ev.message}`
                        : `⚠ ${ev.message}`,
                    }
                  : m
              )
            );
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const ln of lines) {
            processLine(ln);
          }
        }
        if (buffer.trim()) {
          processLine(buffer);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          const msg = err instanceof Error ? err.message : String(err);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, content: `连接中断：${msg}` } : m
            )
          );
        }
      } finally {
        setStreaming(false);
        abortRef.current = null;
      }
    },
    [streaming, messages, builtContext.snapshot, pref, onApplyUiDirective]
  );

  // Consume external contextual trigger (Signal "问 AI", Chart "AI 解盘", Ticket "AI 调优", Backtest "AI 诊断")
  useEffect(() => {
    if (!open || !seedRequest || seedRequest.id === lastSeedIdRef.current) return;
    lastSeedIdRef.current = seedRequest.id;
    onConsumeSeedRequest?.();
    if (seedRequest.autoSend !== false) {
      void sendMessage(seedRequest.prompt);
    } else {
      setInput(seedRequest.prompt);
    }
  }, [open, seedRequest, onConsumeSeedRequest, sendMessage]);

  const handleApprovalDecision = async (
    msgId: string,
    approval: AgentApprovalRequest,
    approved: boolean
  ) => {
    setApprovingId(approval.approvalId);
    try {
      const resp = await fetch('/api/agent/approve-tool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toolName: approval.toolName,
          args: approval.args,
          ambientContext: builtContext.snapshot,
          approved,
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; summary?: string; message?: string };
      if (approved && data.ok) {
        onCancelOrderApproved?.({
          orderId: approval.args.orderId,
          symbol: approval.args.symbol,
          exchangeOrderId: approval.args.exchangeOrderId,
        });
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                pendingApproval: null,
                approvalResolution: {
                  status: approved ? 'APPROVED' : 'REJECTED',
                  message: data.summary ?? data.message ?? (approved ? '已执行撤单' : '已拒绝执行'),
                },
              }
            : m
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                approvalResolution: { status: 'REJECTED', message: `审批请求失败: ${msg}` },
              }
            : m
        )
      );
    } finally {
      setApprovingId(null);
    }
  };

  const toggleChip = (key: ContextChipKey) => {
    setEnabledChips((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const activeProviderObj =
    providers.find((p) => p.id === pref.provider) ?? providers[0] ?? null;

  const mcpOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const mcpConfigJson = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            quantdesk: {
              type: 'http',
              url: `${mcpOrigin}/mcp`,
              ...(mcpAuthConfigured
                ? { headers: { Authorization: 'Bearer <YOUR_MCP_AUTH_TOKEN>' } }
                : {}),
            },
          },
        },
        null,
        2
      ),
    [mcpOrigin, mcpAuthConfigured]
  );

  const handleCopyMcp = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(mcpConfigJson).then(() => {
        setMcpCopied(true);
        window.setTimeout(() => setMcpCopied(false), 2000);
      });
    }
  };

  const starterPrompts = [
    `对比 ${ambientContext.activeSymbol} ${ambientContext.activeTimeframe} 全部 5 套策略的胜率和 PF，告诉我最适合切换哪套？`,
    `检查 ${ambientContext.activeSymbol} ${ambientContext.activeTimeframe} 盘面结构、筹码峰与衍生品防轧空风险，用大白话给结论。`,
    `帮我按 0.5% 权益以损定仓，为 ${ambientContext.activeSymbol} 测算一套高盈亏比（TP1≥1.0R）的回踩限价单方案并投影到图表。`,
    `诊断我当前策略为什么触发或观望，列出逐条检查单。`,
  ];

  if (!open) return null;

  return (
    <div
      data-testid="global-agent-drawer"
      className="fixed inset-y-0 right-0 z-50 w-[min(460px,96vw)] flex flex-col bg-[var(--qd-surface)] border-l border-[var(--qd-border-strong)] shadow-[var(--qd-shadow-popover)]"
    >
      {/* Drawer Header */}
      <div className="px-4 py-3 border-b border-[var(--qd-border)] flex items-center justify-between gap-2 bg-[var(--qd-surface)]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-7 w-7 rounded-xl bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] flex items-center justify-center shrink-0">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[13.5px] font-semibold text-[var(--qd-text)] truncate">
                QuantDesk Agent
              </span>
              <span className="text-[10.5px] font-mono text-[var(--qd-text-muted)]">
                11 Tools · MCP
              </span>
            </div>
            <div className="text-[11px] text-[var(--qd-text-muted)] truncate tabular-nums">
              {ambientContext.activeSymbol} {ambientContext.activeTimeframe} · 语境 ~
              {builtContext.estimatedTokens} tokens
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="agent-mcp-toggle-btn"
            onClick={() => setMcpPanelOpen((v) => !v)}
            title="标准 MCP Server 接入配置（Claude Code / Cursor / Pi）"
            className={cn(
              'h-7 px-2 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer',
              mcpPanelOpen
                ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)]'
            )}
          >
            <Plug className="h-3 w-3" />
            <span>MCP</span>
          </button>
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              setMessages([]);
              setStreaming(false);
            }}
            title="开启新对话"
            className="h-7 w-7 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)] inline-flex items-center justify-center cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="agent-drawer-close-btn"
            onClick={onClose}
            title="收起面板 (Esc / Cmd+J)"
            className="h-7 w-7 rounded-lg text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Model Provider Switcher Row */}
      <div className="px-4 py-2 border-b border-[var(--qd-border)] bg-[var(--qd-surface-alt)] flex flex-wrap items-center gap-2 text-[11.5px]">
        <div className="inline-flex items-center gap-1 text-[var(--qd-text-muted)] shrink-0">
          <Cpu className="h-3.5 w-3.5" />
          <span>引擎</span>
        </div>

        <select
          data-testid="agent-provider-select"
          value={pref.provider}
          onChange={(e) => {
            const nextId = e.target.value as AgentProviderId;
            const found = providers.find((p) => p.id === nextId);
            setPref((cur) => ({
              ...cur,
              provider: nextId,
              modelId: found?.defaultModel ?? cur.modelId,
            }));
          }}
          aria-label="选择 AI 模型提供商"
          className="qd-input-surface h-7 px-2 rounded-lg text-[11.5px] font-medium text-[var(--qd-text)] cursor-pointer"
        >
          {(providers.length > 0
            ? providers
            : [
                {
                  id: 'gemini' as const,
                  name: 'Google Gemini',
                  shortLabel: 'Gemini',
                  configured: true,
                  defaultModel: 'gemini-4-hydrogen',
                  envVarHint: 'GEMINI_API_KEY',
                  models: [{ id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' }],
                },
              ]
          ).map((p) => (
            <option key={p.id} value={p.id}>
              {p.shortLabel} {p.configured ? '●' : '(未配Env)'}
            </option>
          ))}
        </select>

        {activeProviderObj && pref.provider !== 'ollama' ? (
          <select
            data-testid="agent-model-select"
            value={pref.modelId}
            onChange={(e) => setPref((cur) => ({ ...cur, modelId: e.target.value }))}
            aria-label="选择模型版本"
            className="qd-input-surface h-7 px-2 rounded-lg text-[11.5px] text-[var(--qd-text)] flex-1 min-w-[140px] cursor-pointer"
          >
            {activeProviderObj.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        ) : (
          <div className="flex items-center gap-1.5 flex-1 min-w-[180px]">
            <input
              type="text"
              value={pref.modelId}
              onChange={(e) => setPref((cur) => ({ ...cur, modelId: e.target.value }))}
              placeholder="模型名如 qwen2.5:14b"
              className="qd-input-surface h-7 px-2 rounded-lg text-[11.5px] w-28"
            />
            <input
              type="text"
              value={pref.ollamaBaseUrl}
              onChange={(e) => setPref((cur) => ({ ...cur, ollamaBaseUrl: e.target.value }))}
              placeholder="http://localhost:11434/v1"
              className="qd-input-surface h-7 px-2 rounded-lg text-[11px] font-mono flex-1 min-w-0"
            />
          </div>
        )}

        {activeProviderObj && !activeProviderObj.configured && (
          <div className="w-full text-[11px] text-[var(--qd-warn)]">
            服务端未检测到 <code>{activeProviderObj.envVarHint}</code>，请在部署环境变量中配置或切换已就绪引擎。
          </div>
        )}
      </div>

      {/* Collapsible MCP Server Config Panel */}
      {mcpPanelOpen && (
        <div
          data-testid="agent-mcp-panel"
          className="px-4 py-3 border-b border-[var(--qd-border)] bg-[var(--qd-surface)] space-y-2 text-[11.5px]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--qd-text)]">
              标准 MCP Server 端点 (`/mcp`)
            </span>
            <button
              type="button"
              data-testid="agent-mcp-copy-btn"
              onClick={handleCopyMcp}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[11px] font-medium text-[var(--qd-accent-text)] cursor-pointer"
            >
              {mcpCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span>{mcpCopied ? '已复制 JSON' : '一键复制配置'}</span>
            </button>
          </div>
          <p className="text-[11px] text-[var(--qd-text-muted)] leading-relaxed">
            支持 Claude Code / Cursor / Pi 直接挂载 QuantDesk 全部 11 个工具与实时语境资源。
            {mcpAuthConfigured
              ? ' 已启用 MCP_AUTH_TOKEN Bearer 鉴权。'
              : ' 未配置 MCP_AUTH_TOKEN 时仅放行本机 localhost 访问。'}
          </p>
          <pre className="p-2.5 rounded-xl bg-[var(--qd-surface-alt)] border border-[var(--qd-border)] text-[10.5px] font-mono text-[var(--qd-text-secondary)] overflow-x-auto leading-relaxed">
            {mcpConfigJson}
          </pre>
        </div>
      )}

      {/* Messages Stream Body */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3.5">
        {messages.length === 0 ? (
          <div className="space-y-4 pt-2">
            <div className="rounded-2xl bg-[var(--qd-surface-alt)] border border-[var(--qd-border)] p-3.5 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--qd-text)]">
                <Bot className="h-4 w-4 text-[var(--qd-accent-text)]" />
                <span>原生量化 Agent 副驾已接入工作台</span>
              </div>
              <p className="text-[11.5px] text-[var(--qd-text-secondary)] leading-relaxed">
                我可以直接读取当前 K 线结构、跑 5 套策略胜率赛马、用真实风控引擎验算「以损定仓」并投影到主图或预填下单台（绝不未经复核直接下单）。
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[var(--qd-text-muted)]">
                快捷指令
              </div>
              {starterPrompts.map((p, idx) => (
                <button
                  key={idx}
                  type="button"
                  data-testid={`agent-starter-prompt-${idx}`}
                  onClick={() => void sendMessage(p)}
                  className="w-full text-left px-3 py-2.5 rounded-xl bg-[var(--qd-surface-alt)] hover:bg-[var(--qd-surface-hover)] border border-[var(--qd-border)] text-[12px] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] transition-colors cursor-pointer leading-snug"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={cn(
                'space-y-2',
                msg.role === 'user' ? 'flex flex-col items-end' : 'flex flex-col items-start'
              )}
            >
              {msg.role === 'user' ? (
                <div className="max-w-[88%] px-3.5 py-2.5 rounded-2xl rounded-br-md bg-[var(--qd-accent)] text-white text-[12.5px] leading-relaxed whitespace-pre-wrap">
                  {msg.content}
                </div>
              ) : (
                <div className="w-full space-y-2">
                  {/* Transparent Tool-Call Execution Trace Cards */}
                  {msg.toolTraces && msg.toolTraces.length > 0 && (
                    <div className="space-y-1.5" data-testid="agent-tool-traces">
                      {msg.toolTraces.map((tr) => {
                        const expanded = Boolean(expandedTraceIds[tr.id]);
                        return (
                          <div
                            key={tr.id}
                            className="rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface-alt)] overflow-hidden text-[11px]"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedTraceIds((cur) => ({ ...cur, [tr.id]: !cur[tr.id] }))
                              }
                              className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-[var(--qd-surface-hover)] cursor-pointer text-left"
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                {tr.status === 'running' ? (
                                  <Loader2 className="h-3 w-3 animate-spin text-[var(--qd-accent-text)] shrink-0" />
                                ) : tr.status === 'done' ? (
                                  <CheckCircle2 className="h-3 w-3 text-[var(--qd-up)] shrink-0" />
                                ) : tr.status === 'approval_required' ? (
                                  <ShieldAlert className="h-3 w-3 text-[var(--qd-warn)] shrink-0" />
                                ) : (
                                  <AlertTriangle className="h-3 w-3 text-[var(--qd-down)] shrink-0" />
                                )}
                                <Wrench className="h-3 w-3 text-[var(--qd-text-muted)] shrink-0" />
                                <span className="font-mono font-semibold text-[var(--qd-text)] shrink-0">
                                  {tr.toolName}
                                </span>
                                {tr.resultSummary && (
                                  <span className="text-[var(--qd-text-muted)] truncate">
                                    · {tr.resultSummary}
                                  </span>
                                )}
                              </div>
                              {expanded ? (
                                <ChevronDown className="h-3 w-3 text-[var(--qd-text-muted)] shrink-0" />
                              ) : (
                                <ChevronRight className="h-3 w-3 text-[var(--qd-text-muted)] shrink-0" />
                              )}
                            </button>
                            {expanded && (
                              <pre className="px-2.5 py-2 border-t border-[var(--qd-border)] text-[10px] font-mono text-[var(--qd-text-secondary)] overflow-x-auto max-h-44">
                                {JSON.stringify({ args: tr.args, result: tr.rawResult }, null, 2)}
                              </pre>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Tier-2 UI Directive Confirmations */}
                  {msg.uiDirectives && msg.uiDirectives.length > 0 && (
                    <div className="space-y-1">
                      {msg.uiDirectives.map((dir, i) => (
                        <div
                          key={i}
                          data-testid="agent-ui-directive-notice"
                          className="px-3 py-1.5 rounded-xl bg-[var(--qd-up-soft)]/70 border border-[var(--qd-up)]/25 text-[11.5px] font-medium text-[var(--qd-up)] flex items-center gap-1.5"
                        >
                          <Check className="h-3.5 w-3.5 shrink-0" />
                          <span>{directiveLabel(dir)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Tier-3 Human Approval Interrupt Card */}
                  {msg.pendingApproval && (
                    <div
                      data-testid="agent-approval-card"
                      className="rounded-2xl border border-[var(--qd-warn)]/50 bg-[var(--qd-warn-soft)]/50 p-3.5 space-y-2.5"
                    >
                      <div className="flex items-start gap-2">
                        <ShieldAlert className="h-4 w-4 text-[var(--qd-warn)] shrink-0 mt-0.5" />
                        <div className="space-y-0.5 min-w-0">
                          <div className="text-[12.5px] font-semibold text-[var(--qd-text)]">
                            {msg.pendingApproval.title}
                          </div>
                          <p className="text-[11.5px] text-[var(--qd-text-secondary)] leading-relaxed">
                            {msg.pendingApproval.summary}
                          </p>
                          <p className="text-[11px] text-[var(--qd-warn)]">
                            {msg.pendingApproval.riskNotice}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          data-testid="agent-approve-btn"
                          disabled={approvingId === msg.pendingApproval.approvalId}
                          onClick={() =>
                            void handleApprovalDecision(msg.id, msg.pendingApproval!, true)
                          }
                          className="flex-1 h-8 rounded-xl bg-[var(--qd-warn)] text-white text-[12px] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {approvingId === msg.pendingApproval.approvalId
                            ? '执行中...'
                            : '批准撤单'}
                        </button>
                        <button
                          type="button"
                          data-testid="agent-reject-btn"
                          disabled={approvingId === msg.pendingApproval.approvalId}
                          onClick={() =>
                            void handleApprovalDecision(msg.id, msg.pendingApproval!, false)
                          }
                          className="flex-1 h-8 rounded-xl bg-[var(--qd-surface)] border border-[var(--qd-border-strong)] text-[var(--qd-text)] text-[12px] font-medium cursor-pointer"
                        >
                          拒绝
                        </button>
                      </div>
                    </div>
                  )}

                  {msg.approvalResolution && (
                    <div className="px-3 py-1.5 rounded-xl bg-[var(--qd-surface-alt)] border border-[var(--qd-border)] text-[11.5px] text-[var(--qd-text-secondary)]">
                      {msg.approvalResolution.status === 'APPROVED' ? '✅ ' : '⛔ '}
                      {msg.approvalResolution.message}
                    </div>
                  )}

                  {/* Assistant Markdown/Prose Response */}
                  {(msg.content || streaming) && (
                    <div className="rounded-2xl rounded-tl-md bg-[var(--qd-surface-alt)] border border-[var(--qd-border)] px-3.5 py-2.5 text-[12.5px] text-[var(--qd-text)] leading-relaxed whitespace-pre-wrap">
                      {msg.content || (
                        <span className="inline-flex items-center gap-1.5 text-[var(--qd-text-muted)]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>正在调用量化工具并分析...</span>
                        </span>
                      )}
                      {msg.modelUsed && msg.content && (
                        <div className="mt-2 pt-1.5 border-t border-[var(--qd-border)] text-[10px] font-mono text-[var(--qd-text-muted)]">
                          {msg.providerUsed} · {msg.modelUsed}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Ambient @Context Chips Strip + Composer */}
      <div className="px-3.5 py-3 border-t border-[var(--qd-border)] bg-[var(--qd-surface)] space-y-2">
        <div className="flex flex-wrap items-center gap-1.5" data-testid="agent-context-chips">
          {builtContext.chips.map((chip) => {
            if (!chip.available) return null;
            return (
              <div
                key={chip.key}
                className={cn(
                  'inline-flex items-center rounded-lg border text-[11px] transition-colors',
                  chip.enabled
                    ? 'border-[var(--qd-accent)]/40 bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                    : 'border-[var(--qd-border)] bg-[var(--qd-surface-alt)] text-[var(--qd-text-muted)] line-through'
                )}
              >
                <button
                  type="button"
                  data-testid={`agent-chip-${chip.key}`}
                  onClick={() => toggleChip(chip.key)}
                  title={`${chip.summary}（点击切换是否注入语境）`}
                  className="px-2 py-0.5 cursor-pointer font-medium"
                >
                  {chip.label}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setInspectedChip((cur) => (cur === chip.key ? null : chip.key))
                  }
                  title="查看该语境块内容"
                  className="pr-1.5 pl-0.5 py-0.5 hover:text-[var(--qd-text)] cursor-pointer"
                >
                  <Eye className="h-2.5 w-2.5" />
                </button>
              </div>
            );
          })}
        </div>

        {inspectedChip && (
          <div className="rounded-xl bg-[var(--qd-surface-alt)] border border-[var(--qd-border)] p-2 text-[10.5px] font-mono text-[var(--qd-text-secondary)] max-h-28 overflow-y-auto">
            <div className="flex items-center justify-between mb-1 text-[var(--qd-text-muted)]">
              <span>语境预览：{inspectedChip}</span>
              <button
                type="button"
                onClick={() => setInspectedChip(null)}
                className="hover:text-[var(--qd-text)] cursor-pointer"
              >
                关闭
              </button>
            </div>
            <pre className="whitespace-pre-wrap break-all">
              {JSON.stringify(
                builtContext.chips.find((c) => c.key === inspectedChip)?.preview ?? {},
                null,
                2
              )}
            </pre>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(input);
          }}
          className="flex items-end gap-2"
        >
          <textarea
            rows={2}
            data-testid="agent-chat-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendMessage(input);
              }
            }}
            placeholder={`向 QuantDesk Agent 提问（如：跑一下 ${ambientContext.activeSymbol} 5套策略赛马，帮我算 0.5% 止损仓位）...`}
            className="qd-input-surface flex-1 px-3 py-2 rounded-xl text-[12.5px] resize-none leading-snug"
          />
          <button
            type="submit"
            data-solid-cta="true"
            data-testid="agent-send-btn"
            disabled={streaming || !input.trim()}
            className="h-10 w-10 rounded-xl bg-[var(--qd-accent)] hover:opacity-95 disabled:opacity-45 text-white inline-flex items-center justify-center shrink-0 cursor-pointer transition-opacity"
          >
            {streaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </form>
      </div>
    </div>
  );
};
