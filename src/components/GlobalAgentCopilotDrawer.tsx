import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Crosshair,
  Eye,
  Loader2,
  Plug,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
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
  AgentProviderModelOption,
  AgentProviderModelsResult,
  AgentReasoningEffort,
  AgentStreamEvent,
  AgentToolTraceItem,
  AgentUiDirective,
  AgentWireApiMode,
  AmbientWorkspaceContext,
  ContextChipKey,
  ProposedActionCardPayload,
  ProposedActionType,
} from '../quant/agentKit/types';
import {
  AGENT_PROVIDER_PREF_EVENT,
  buildMcpClientSnippets,
  loadAgentProviderPref,
  saveAgentProviderPref,
  type AgentProviderPref,
} from '../lib/agentProviderPrefs';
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
  onOpenModelGateway?: () => void;
}

function getProposedActionMeta(actionType: ProposedActionType): {
  label: string;
  toneCls: string;
  prefillLabel: string;
} {
  switch (actionType) {
    case 'LONG':
      return { label: '做多方案', toneCls: 'text-[var(--qd-up)]', prefillLabel: '预填做多委托台' };
    case 'SHORT':
      return { label: '做空方案', toneCls: 'text-[var(--qd-down)]', prefillLabel: '预填做空委托台' };
    case 'HEDGE_SHORT':
      return { label: '做空对冲', toneCls: 'text-[var(--qd-warn)]', prefillLabel: '预填对冲空单' };
    case 'REDUCE':
      return { label: '减仓避险', toneCls: 'text-[var(--qd-warn)]', prefillLabel: '预填减仓委托' };
    case 'PROTECT_SL':
      return { label: '保护止损', toneCls: 'text-[var(--qd-accent-text)]', prefillLabel: '预填保护单' };
    case 'NO_TRADE':
      return { label: '禁止交易', toneCls: 'text-[var(--qd-text-secondary)]', prefillLabel: '' };
    case 'WATCH_ONLY':
      return { label: '仅观察提醒', toneCls: 'text-[var(--qd-text-secondary)]', prefillLabel: '' };
    default:
      return { label: '观望等待', toneCls: 'text-[var(--qd-text-secondary)]', prefillLabel: '' };
  }
}

function directiveLabel(d: AgentUiDirective): string {
  switch (d.type) {
    case 'PROPOSE_ACTION_CARD':
      return `已生成决策方案卡：${d.payload.symbol} · ${getProposedActionMeta(d.payload.actionType).label}`;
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

const ProposedActionDecisionCard: React.FC<{
  card: ProposedActionCardPayload;
  currentPrice: number;
  onApplyUiDirective: (directive: AgentUiDirective) => void;
}> = ({ card, currentPrice, onApplyUiDirective }) => {
  const meta = getProposedActionMeta(card.actionType);
  const isNonActionable =
    card.actionType === 'WAIT' ||
    card.actionType === 'WATCH_ONLY' ||
    card.actionType === 'NO_TRADE' ||
    card.actionability === 'WATCH_ONLY' ||
    card.actionability === 'NO_TRADE';
  const isDirectionalOpening =
    card.actionType === 'LONG' ||
    card.actionType === 'SHORT' ||
    card.actionType === 'HEDGE_SHORT';
  const hasCompleteOpeningLevels =
    card.entryPrice !== undefined &&
    card.stopLossPrice !== undefined &&
    (card.tp1Price !== undefined || card.tp2Price !== undefined);
  const canProject =
    !isNonActionable &&
    card.canProject !== false &&
    isDirectionalOpening &&
    hasCompleteOpeningLevels;
  const canPrefill =
    !isNonActionable &&
    card.canPrefill !== false &&
    card.entryPrice !== undefined &&
    card.stopLossPrice !== undefined &&
    (isDirectionalOpening ? card.tp1Price !== undefined || card.tp2Price !== undefined : true);
  const alertTargetPrice = card.entryPrice ?? card.stopLossPrice;

  const isShortLike =
    card.actionType === 'SHORT' ||
    card.actionType === 'HEDGE_SHORT' ||
    card.actionType === 'REDUCE';

  return (
    <div
      data-testid="agent-proposed-action-card"
      className="rounded-2xl border border-[var(--qd-border-strong)] bg-[var(--qd-surface)] p-3.5 space-y-3 shadow-xs text-[12px]"
    >
      {/* Card Header: Action Verdict + Symbol/TF + R:R + Account Leverage */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
            <span className={cn('font-bold text-[13px]', meta.toneCls)}>{meta.label}</span>
            <span className="text-[var(--qd-text-muted)]">·</span>
            <span className="font-bold text-[var(--qd-text)]">{card.symbol}</span>
            <span className="text-[11px] text-[var(--qd-text-muted)]">{card.timeframe}</span>
          </div>
          <div className="text-[12.5px] font-semibold text-[var(--qd-text)] mt-0.5 leading-snug">
            {card.title}
          </div>
        </div>
        <div className="text-right font-mono text-[11px] tabular-nums shrink-0 space-y-0.5">
          {card.blendedRr !== undefined && (
            <div className="font-semibold text-[var(--qd-accent-text)]">
              R:R 1:{card.blendedRr.toFixed(2)}
            </div>
          )}
          {card.postOrderAccountLeverage !== undefined && (
            <div className="text-[10.5px] text-[var(--qd-text-muted)]">
              总杠杆 {card.postOrderAccountLeverage.toFixed(2)}x
            </div>
          )}
        </div>
      </div>

      {/* Core Thesis + Live Web Catalyst + Portfolio Note */}
      <div className="space-y-1.5 text-[11.5px] leading-relaxed">
        <p className="text-[var(--qd-text)]">{card.thesisSummary}</p>
        {card.catalystSummary && (
          <p className="text-[var(--qd-warn)]">宏观/事件催化：{card.catalystSummary}</p>
        )}
        {card.portfolioNote && (
          <p className="text-[var(--qd-text-secondary)]">账户敞口评估：{card.portfolioNote}</p>
        )}
      </div>

      {/* Symmetric Bull vs Bear Evidence */}
      {(card.bullEvidence.length > 0 || card.bearEvidence.length > 0) && (
        <div className="grid grid-cols-2 gap-2.5 py-2 px-2.5 rounded-xl bg-[var(--qd-surface-alt)] text-[11px]">
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-[var(--qd-up)]">多头客观依据</div>
            <ul className="space-y-0.5 text-[var(--qd-text-secondary)] leading-snug">
              {card.bullEvidence.slice(0, 3).map((item, idx) => (
                <li key={idx}>· {item}</li>
              ))}
            </ul>
          </div>
          <div className="space-y-1 min-w-0 border-l border-[var(--qd-border)] pl-2.5">
            <div className="font-semibold text-[var(--qd-down)]">空头与风险依据</div>
            <ul className="space-y-0.5 text-[var(--qd-text-secondary)] leading-snug">
              {card.bearEvidence.slice(0, 3).map((item, idx) => (
                <li key={idx}>· {item}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Key Price & Risk Numbers */}
      {(card.entryPrice !== undefined ||
        card.stopLossPrice !== undefined ||
        card.tp1Price !== undefined) && (
        <div className="grid grid-cols-2 gap-x-3 gap-y-2 py-2 px-2.5 rounded-xl bg-[var(--qd-surface-alt)] font-mono text-[11.5px] tabular-nums">
          {card.entryPrice !== undefined && (
            <div>
              <div className="font-sans text-[10.5px] text-[var(--qd-text-muted)]">
                参考入场 ({card.orderType === 'MARKET' ? '市价' : '限价'})
              </div>
              <div className="font-bold text-[var(--qd-text)]">{card.entryPrice}</div>
            </div>
          )}
          {card.stopLossPrice !== undefined && (
            <div>
              <div className="font-sans text-[10.5px] text-[var(--qd-text-muted)]">
                保护止损{card.maxStopLossUsd ? ` (-$${card.maxStopLossUsd.toFixed(1)})` : ''}
              </div>
              <div className="font-bold text-[var(--qd-down)]">{card.stopLossPrice}</div>
            </div>
          )}
          {card.tp1Price !== undefined && (
            <div>
              <div className="font-sans text-[10.5px] text-[var(--qd-text-muted)]">
                止盈目标 (TP1{card.tp2Price ? ' / TP2' : ''})
              </div>
              <div className="font-bold text-[var(--qd-up)]">
                {card.tp1Price}
                {card.tp2Price ? ` / ${card.tp2Price}` : ''}
              </div>
            </div>
          )}
          {card.recommendedQty !== undefined && (
            <div>
              <div className="font-sans text-[10.5px] text-[var(--qd-text-muted)]">
                建议数量{card.leverage ? ` (${card.leverage}x)` : ''}
              </div>
              <div className="font-bold text-[var(--qd-text)]">{card.recommendedQty}</div>
            </div>
          )}
        </div>
      )}

      {/* 1-Click Safe Collaboration Actions (Never Auto-Submits Orders) */}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {canPrefill && (
          <button
            type="button"
            data-solid-cta="true"
            data-testid="action-card-prefill-btn"
            onClick={() => {
              if (!canPrefill || card.entryPrice === undefined || card.stopLossPrice === undefined) return;
              const entry = card.entryPrice;
              const tp1 = card.tp1Price ?? card.tp2Price;
              if (isDirectionalOpening && tp1 === undefined) return;
              onApplyUiDirective({
                type: 'PREFILL_ORDER_TICKET',
                payload: {
                  symbol: card.symbol,
                  timeframe: card.timeframe,
                  side: isShortLike ? 'SELL' : 'BUY',
                  orderType: card.orderType ?? 'LIMIT',
                  limitPrice: entry,
                  stopLossPrice: card.stopLossPrice,
                  takeProfitPrice: tp1 ?? entry,
                  takeProfit2Price: card.tp2Price,
                  leverage: card.leverage,
                  riskBudgetPct: card.riskBudgetPct,
                  actionability: card.actionability ?? 'ACTIONABLE',
                  reason: `[AI 决策官] ${card.title}`,
                },
              });
            }}
            className="flex-1 min-w-[128px] h-8 px-2.5 rounded-xl bg-[var(--qd-accent)] hover:opacity-95 text-white text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Send className="h-3 w-3" />
            <span>{meta.prefillLabel}</span>
          </button>
        )}

        {canProject && (
          <button
            type="button"
            data-testid="action-card-project-btn"
            onClick={() => {
              const target = card.tp2Price ?? card.tp1Price!;
              const entry = card.entryPrice!;
              const sl = card.stopLossPrice!;
              const riskDist = Math.abs(entry - sl);
              const computedRr =
                card.blendedRr !== undefined && card.blendedRr > 0
                  ? card.blendedRr
                  : riskDist > 1e-8
                    ? Number(
                        (
                          (0.5 * Math.abs((card.tp1Price ?? target) - entry) +
                            0.5 * Math.abs(target - entry)) /
                          riskDist
                        ).toFixed(2)
                      )
                    : 0;
              onApplyUiDirective({
                type: 'PROJECT_PLAN_ON_CHART',
                payload: {
                  symbol: card.symbol,
                  timeframe: card.timeframe,
                  direction: isShortLike ? 'SHORT' : 'LONG',
                  title: card.title,
                  entryPrice: entry,
                  stopLossPrice: sl,
                  tp1Price: card.tp1Price,
                  tp2Price: card.tp2Price,
                  tp1Source: card.tp1Source,
                  tp2Source: card.tp2Source,
                  targetPrice: target,
                  riskRewardRatio: computedRr,
                  entryMode: card.orderType === 'MARKET' ? 'DIRECT' : 'PULLBACK_LIMIT',
                  tag: `AI 决策官 · ${meta.label}`,
                },
              });
            }}
            className="h-8 px-2.5 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text)] text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Crosshair className="h-3 w-3 text-[var(--qd-accent-text)]" />
            <span>投影至 K 线图</span>
          </button>
        )}

        {alertTargetPrice !== undefined && (
          <button
            type="button"
            data-testid="action-card-alert-btn"
            onClick={() =>
              onApplyUiDirective({
                type: 'CREATE_SMART_ALERT',
                payload: {
                  symbol: card.symbol,
                  targetPrice: alertTargetPrice,
                  condition: alertTargetPrice >= currentPrice ? 'ABOVE' : 'BELOW',
                  label: `AI 决策官 · ${card.title}`,
                  requireReversalConfirm: true,
                },
              })
            }
            className="h-8 px-2.5 rounded-xl bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-warn)] text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Bell className="h-3 w-3" />
            <span>创建收针提醒</span>
          </button>
        )}
      </div>
    </div>
  );
};

export const GlobalAgentCopilotDrawer: React.FC<GlobalAgentCopilotDrawerProps> = ({
  open,
  onClose,
  ambientContext,
  seedRequest,
  onConsumeSeedRequest,
  onApplyUiDirective,
  onCancelOrderApproved,
  onOpenModelGateway,
}) => {
  const [providers, setProviders] = useState<AgentProviderCatalogItem[]>([]);
  const [mcpAuthConfigured, setMcpAuthConfigured] = useState(false);
  const [pref, setPref] = useState<AgentProviderPref>(() => loadAgentProviderPref());
  const [engineSettingsOpen, setEngineSettingsOpen] = useState(false);
  const [discoveringModels, setDiscoveringModels] = useState(false);
  const [discoveredModelsByProvider, setDiscoveredModelsByProvider] = useState<
    Record<string, AgentProviderModelOption[]>
  >({});
  const [discoveryNotice, setDiscoveryNotice] = useState<string | null>(null);
  const [mcpPanelOpen, setMcpPanelOpen] = useState(false);
  const [mcpClientTab, setMcpClientTab] = useState<'codex' | 'claude' | 'cursor'>('codex');
  const [mcpCopied, setMcpCopied] = useState(false);
  const [enabledChips, setEnabledChips] = useState<ContextChipKey[]>([
    'symbol_tf',
    'strategy',
    'portfolio',
    'sa_sentiment',
    'selected_region',
    'order_ticket',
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

  const prefRef = useRef<AgentProviderPref>(pref);
  prefRef.current = pref;

  // Persist provider preference & broadcast to Gateway / Chart AI (pure state update, side effect outside updater)
  const updatePref = useCallback((updater: (cur: AgentProviderPref) => AgentProviderPref) => {
    const next = updater(prefRef.current);
    prefRef.current = next;
    setPref(next);
    saveAgentProviderPref(next);
  }, []);

  // Listen for preference changes triggered from AI Model Gateway tab
  useEffect(() => {
    const onUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<AgentProviderPref>).detail;
      if (detail) {
        prefRef.current = detail;
        setPref(detail);
      }
    };
    window.addEventListener(AGENT_PROVIDER_PREF_EVENT, onUpdated);
    return () => window.removeEventListener(AGENT_PROVIDER_PREF_EVENT, onUpdated);
  }, []);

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
          const cur = prefRef.current;
          const exists = data.providers.find((p) => p.id === cur.provider);
          if (!exists) {
            const def =
              data.providers.find((p) => p.id === data.defaultProvider) ?? data.providers[0];
            const next: AgentProviderPref = {
              ...cur,
              provider: def.id,
              modelId: def.defaultModel,
              wireApi: def.defaultWireApi ?? 'auto',
            };
            prefRef.current = next;
            setPref(next);
            saveAgentProviderPref(next);
          }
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
            wireApi: pref.wireApi,
            reasoningEffort: pref.reasoningEffort,
            customSystemPrompt: pref.customSystemPrompt || undefined,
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
            if (ev.uiDirective && ev.uiDirective.type !== 'PROPOSE_ACTION_CARD') {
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

  const activeModelSuggestions = useMemo(() => {
    const discovered = discoveredModelsByProvider[pref.provider] ?? [];
    const base = activeProviderObj?.models ?? [];
    const seen = new Set<string>();
    const out: AgentProviderModelOption[] = [];
    for (const m of [...discovered, ...base]) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
    return out;
  }, [discoveredModelsByProvider, pref.provider, activeProviderObj]);

  const handleDiscoverActiveModels = useCallback(async () => {
    if (discoveringModels) return;
    setDiscoveringModels(true);
    setDiscoveryNotice(null);
    try {
      const qs =
        pref.provider === 'ollama'
          ? `?ollamaBaseUrl=${encodeURIComponent(pref.ollamaBaseUrl)}`
          : '';
      const resp = await fetch(
        `/api/agent/providers/${encodeURIComponent(pref.provider)}/models${qs}`
      );
      const data = (await resp.json()) as AgentProviderModelsResult;
      if (data?.models?.length) {
        setDiscoveredModelsByProvider((cur) => ({
          ...cur,
          [pref.provider]: data.models,
        }));
      }
      setDiscoveryNotice(data.message ?? (data.ok ? '已刷新模型列表' : '模型发现失败'));
    } catch {
      setDiscoveryNotice('拉取上游 /models 失败，可直接手输任意模型 ID。');
    } finally {
      setDiscoveringModels(false);
    }
  }, [discoveringModels, pref.provider, pref.ollamaBaseUrl]);

  const mcpOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const mcpSnippets = useMemo(
    () => buildMcpClientSnippets(mcpOrigin, mcpAuthConfigured),
    [mcpOrigin, mcpAuthConfigured]
  );
  const activeMcpSnippet =
    mcpClientTab === 'codex'
      ? mcpSnippets.codexCli
      : mcpClientTab === 'claude'
        ? mcpSnippets.claudeCode
        : mcpSnippets.cursorJson;

  const handleCopyMcp = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(activeMcpSnippet).then(() => {
        setMcpCopied(true);
        window.setTimeout(() => setMcpCopied(false), 2000);
      });
    }
  };

  const starterPrompts = [
    `请结合 ${ambientContext.activeSymbol} (${ambientContext.activeTimeframe}) 多周期量化传感器、实时联网搜索（最新财报/解禁/投行评级）与我当前账户总杠杆，给出多空双向综合研判并生成交互决策卡。`,
    `全面体检我当前实盘全部持仓的相关性敞口、真实总杠杆与无止损裸奔风险，告诉我哪笔单子最紧急、该如何设置保护止损或减仓对冲。`,
    `对比 ${ambientContext.activeSymbol} 当前多头与空头两种剧本的胜率参考、关键支撑阻力与盈亏比，按 0.5% 权益以损定仓测算最优方案卡。`,
    `联网检索 ${ambientContext.activeSymbol} 近 48 小时重大基本面事件与华尔街舆论，判断当前盘面是否已 Priced-in 或存在利好出尽/轧空风险。`,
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
                AI 决策官 (AI CIO)
              </span>
              <span className="text-[10.5px] font-mono text-[var(--qd-text-muted)]">
                17 Tools · 联网检索 · MCP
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
            onClick={() => {
              const next = !mcpPanelOpen;
              setMcpPanelOpen(next);
              if (next) setEngineSettingsOpen(false);
            }}
            title="标准 MCP Server 接入配置（Codex CLI / Claude Code / Cursor）"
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

      {/* Flexible Multi-Model Engine Switcher Row */}
      <div className="px-4 py-2 border-b border-[var(--qd-border)] bg-[var(--qd-surface-alt)] space-y-2 text-[11.5px]">
        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center gap-1 text-[var(--qd-text-muted)] shrink-0">
            <Cpu className="h-3.5 w-3.5" />
          </div>

          <select
            data-testid="agent-provider-select"
            value={pref.provider}
            onChange={(e) => {
              const nextId = e.target.value as AgentProviderId;
              const found = providers.find((p) => p.id === nextId);
              setDiscoveryNotice(null);
              updatePref((cur) => ({
                ...cur,
                provider: nextId,
                modelId: found?.defaultModel ?? cur.modelId,
                wireApi: found?.defaultWireApi ?? 'auto',
              }));
            }}
            aria-label="选择 AI 模型提供商"
            className="qd-input-surface h-7 px-2 rounded-lg text-[11.5px] font-medium text-[var(--qd-text)] cursor-pointer max-w-[132px]"
          >
            {(providers.length > 0
              ? providers
              : [
                  {
                    id: 'codex' as const,
                    name: 'OpenAI Codex',
                    shortLabel: 'Codex',
                    category: 'CODEX_OPENAI' as const,
                    protocolLabel: 'Responses',
                    configured: false,
                    defaultModel: 'gpt-5.3-codex',
                    envVarHint: 'CODEX_API_KEY',
                    requiredEnvVars: ['CODEX_API_KEY'],
                    missingEnvVars: ['CODEX_API_KEY'],
                    models: [{ id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' }],
                  },
                  {
                    id: 'anthropic' as const,
                    name: 'Anthropic Claude',
                    shortLabel: 'Claude',
                    category: 'ANTHROPIC' as const,
                    protocolLabel: 'Messages',
                    configured: false,
                    defaultModel: 'claude-sonnet-4-6',
                    envVarHint: 'ANTHROPIC_API_KEY',
                    requiredEnvVars: ['ANTHROPIC_API_KEY'],
                    missingEnvVars: ['ANTHROPIC_API_KEY'],
                    models: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }],
                  },
                  {
                    id: 'gemini' as const,
                    name: 'Google Gemini',
                    shortLabel: 'Gemini',
                    category: 'CLOUD_MULTI' as const,
                    protocolLabel: 'Google',
                    configured: true,
                    defaultModel: 'gemini-4-hydrogen',
                    envVarHint: 'GEMINI_API_KEY',
                    requiredEnvVars: ['GEMINI_API_KEY'],
                    missingEnvVars: [],
                    models: [{ id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' }],
                  },
                ]
            ).map((p) => (
              <option key={p.id} value={p.id}>
                {p.shortLabel} {p.configured ? '●' : '(待配)'}
              </option>
            ))}
          </select>

          {/* Editable Model ID Input with Preset + Live-Discovered Suggestions */}
          <div className="relative flex-1 min-w-[120px]">
            <input
              type="text"
              data-testid="agent-model-input"
              list="quantdesk-agent-model-suggestions"
              value={pref.modelId}
              onChange={(e) => updatePref((cur) => ({ ...cur, modelId: e.target.value }))}
              placeholder="输入任意模型 ID，如 gpt-5.3-codex / claude-opus-4-6"
              aria-label="模型名称（支持下拉或自定义输入）"
              className="qd-input-surface h-7 w-full px-2 rounded-lg text-[11.5px] font-mono text-[var(--qd-text)]"
            />
            <datalist id="quantdesk-agent-model-suggestions">
              {activeModelSuggestions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                  {m.note ? ` · ${m.note}` : ''}
                </option>
              ))}
            </datalist>
          </div>

          <button
            type="button"
            data-testid="agent-discover-models-btn"
            disabled={discoveringModels}
            onClick={() => void handleDiscoverActiveModels()}
            title="从上游 /models 实时拉取可用模型列表"
            aria-label="拉取可用模型"
            className="h-7 w-7 rounded-lg bg-[var(--qd-surface)] border border-[var(--qd-border-strong)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)] inline-flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', discoveringModels && 'animate-spin')} />
          </button>

          <button
            type="button"
            data-testid="agent-engine-settings-btn"
            onClick={() => {
              const next = !engineSettingsOpen;
              setEngineSettingsOpen(next);
              if (next) setMcpPanelOpen(false);
            }}
            title="协议、推理深度、自定义交易规则与模型网关"
            aria-label="展开引擎高级设置"
            aria-expanded={engineSettingsOpen}
            className={cn(
              'h-7 px-2 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors',
              engineSettingsOpen
                ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                : 'border-[var(--qd-border-strong)] bg-[var(--qd-surface)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)]'
            )}
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>调优</span>
          </button>
        </div>

        {/* Quick Model Switcher Chips (clickable buttons for fast selection) */}
        {activeModelSuggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            {activeModelSuggestions.slice(0, 5).map((m) => {
              const selected = pref.modelId === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => updatePref((cur) => ({ ...cur, modelId: m.id }))}
                  className={cn(
                    'px-2 py-0.5 rounded-md text-[10.5px] font-mono whitespace-nowrap shrink-0 transition-colors cursor-pointer',
                    selected
                      ? 'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] font-semibold'
                      : 'bg-[var(--qd-surface)] text-[var(--qd-text-muted)] hover:text-[var(--qd-text)] border border-[var(--qd-border)]'
                  )}
                >
                  {m.id}
                </button>
              );
            })}
          </div>
        )}

        {pref.provider === 'ollama' && (
          <div className="flex items-center gap-1.5">
            <span className="text-[10.5px] text-[var(--qd-text-muted)] shrink-0">本机地址</span>
            <input
              type="text"
              value={pref.ollamaBaseUrl}
              onChange={(e) => updatePref((cur) => ({ ...cur, ollamaBaseUrl: e.target.value }))}
              placeholder="http://localhost:11434/v1"
              aria-label="本机兼容代理 Base URL"
              className="qd-input-surface h-7 px-2 rounded-lg text-[11px] font-mono flex-1 min-w-0"
            />
          </div>
        )}

        {/* Collapsible Engine Tuning & Custom Persona Drawer */}
        {engineSettingsOpen && (
          <div
            data-testid="agent-engine-settings-panel"
            className="pt-2 border-t border-[var(--qd-border)] space-y-2.5"
          >
            <div className="grid grid-cols-2 gap-2">
              {activeProviderObj?.supportsWireApiSwitch && (
                <label className="space-y-1">
                  <span className="block text-[10.5px] text-[var(--qd-text-muted)]">接口协议</span>
                  <select
                    data-testid="agent-wire-api-select"
                    value={pref.wireApi}
                    onChange={(e) =>
                      updatePref((cur) => ({
                        ...cur,
                        wireApi: e.target.value as AgentWireApiMode,
                      }))
                    }
                    className="qd-input-surface h-7 w-full px-2 rounded-lg text-[11px] text-[var(--qd-text)]"
                  >
                    <option value="auto">自动匹配</option>
                    <option value="responses">Responses API (Codex)</option>
                    <option value="chat">Chat Completions</option>
                  </select>
                </label>
              )}

              {activeProviderObj?.supportsReasoningEffort && (
                <label className="space-y-1">
                  <span className="block text-[10.5px] text-[var(--qd-text-muted)]">
                    思考 / 推理深度
                  </span>
                  <select
                    data-testid="agent-reasoning-effort-select"
                    value={pref.reasoningEffort}
                    onChange={(e) =>
                      updatePref((cur) => ({
                        ...cur,
                        reasoningEffort: e.target.value as AgentReasoningEffort,
                      }))
                    }
                    className="qd-input-surface h-7 w-full px-2 rounded-lg text-[11px] text-[var(--qd-text)]"
                  >
                    <option value="auto">模型默认</option>
                    <option value="low">低（快速响应）</option>
                    <option value="medium">中（均衡推演）</option>
                    <option value="high">高（深度博弈）</option>
                  </select>
                </label>
              )}
            </div>

            <label className="block space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] text-[var(--qd-text-muted)]">
                  自定义交易风格 / 系统指令（打破死板默认提示词）
                </span>
                {pref.customSystemPrompt && (
                  <button
                    type="button"
                    onClick={() => updatePref((cur) => ({ ...cur, customSystemPrompt: '' }))}
                    className="text-[10.5px] text-[var(--qd-accent-text)] hover:underline cursor-pointer"
                  >
                    清空
                  </button>
                )}
              </div>
              <textarea
                data-testid="agent-custom-prompt-input"
                rows={2}
                value={pref.customSystemPrompt}
                onChange={(e) =>
                  updatePref((cur) => ({
                    ...cur,
                    customSystemPrompt: e.target.value.slice(0, 1600),
                  }))
                }
                placeholder="例如：只做顺势突破与事件驱动；优先保护本金、单笔止损不超过 1% 权益；直接给结论和关键点位，不要啰嗦..."
                className="qd-input-surface w-full px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--qd-text)] placeholder:text-[var(--qd-text-muted)] resize-y"
              />
            </label>

            <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--qd-text-muted)]">
              <span className="font-mono truncate">
                端点：{activeProviderObj?.endpointHost || '-'}
              </span>
              {onOpenModelGateway && (
                <button
                  type="button"
                  data-testid="agent-open-model-gateway-btn"
                  onClick={() => {
                    onClose();
                    onOpenModelGateway();
                  }}
                  className="text-[var(--qd-accent-text)] font-medium hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  管理模型网关与接入指南 →
                </button>
              )}
            </div>
          </div>
        )}

        {discoveryNotice && (
          <div className="text-[10.5px] text-[var(--qd-text-secondary)]">{discoveryNotice}</div>
        )}

        {activeProviderObj && !activeProviderObj.configured && (
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--qd-warn)]">
            <span>
              服务端未检测到 <code>{activeProviderObj.envVarHint}</code>
              {activeProviderObj.optionalEnvVars?.includes('ANTHROPIC_BASE_URL')
                ? '（支持 ANTHROPIC_BASE_URL 反代）'
                : activeProviderObj.optionalEnvVars?.includes('CODEX_BASE_URL')
                  ? '（支持 CODEX_BASE_URL 中转）'
                  : ''}
            </span>
            {onOpenModelGateway && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenModelGateway();
                }}
                className="text-[var(--qd-accent-text)] font-medium hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                去配置 →
              </button>
            )}
          </div>
        )}
      </div>

      {/* Collapsible MCP Server Config Panel (Codex CLI / Claude Code / Cursor) */}
      {mcpPanelOpen && (
        <div
          data-testid="agent-mcp-panel"
          className="px-4 py-3 border-b border-[var(--qd-border)] bg-[var(--qd-surface)] space-y-2 text-[11.5px]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--qd-text)]">
              外部 Codex CLI / Claude Code 挂载 (`/mcp`)
            </span>
            <button
              type="button"
              data-testid="agent-mcp-copy-btn"
              onClick={handleCopyMcp}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--qd-surface-elevated)] hover:bg-[var(--qd-surface-hover)] text-[11px] font-medium text-[var(--qd-accent-text)] cursor-pointer"
            >
              {mcpCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span>{mcpCopied ? '已复制' : '一键复制'}</span>
            </button>
          </div>
          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--qd-surface-alt)] border border-[var(--qd-border)]">
            {(
              [
                { id: 'codex', label: 'Codex CLI' },
                { id: 'claude', label: 'Claude Code' },
                { id: 'cursor', label: 'Cursor / JSON' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                data-testid={`agent-mcp-tab-${t.id}`}
                onClick={() => setMcpClientTab(t.id)}
                className={cn(
                  'flex-1 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap',
                  mcpClientTab === t.id
                    ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
                    : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-[var(--qd-text-muted)] leading-relaxed">
            将 QuantDesk 17 个量化传感器、联网催化与账户风控工具直接暴露给你的本地 Codex CLI 或 Claude Code。
            {mcpAuthConfigured
              ? ' 已启用 MCP_AUTH_TOKEN Bearer 鉴权。'
              : ' 未配 MCP_AUTH_TOKEN 时仅放行本机 localhost。'}
          </p>
          <pre className="p-2.5 rounded-xl bg-[var(--qd-surface-alt)] border border-[var(--qd-border)] text-[10.5px] font-mono text-[var(--qd-text-secondary)] overflow-x-auto leading-relaxed">
            {activeMcpSnippet}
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
                <span>AI 决策官（Quant-as-Sensors, AI-as-CIO）</span>
              </div>
              <p className="text-[11.5px] text-[var(--qd-text-secondary)] leading-relaxed">
                量化层仅提供无偏见多空对称传感器与双向胜率参考；我会综合多周期结构、实时联网搜索（宏观/财报/解禁/评级）、SA 舆论与您当前实盘总敞口进行自由推理，并输出可一键投影或预填的交互决策卡。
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

                  {/* Tier-2 UI Directive Confirmations & Interactive Proposed Action Cards */}
                  {msg.uiDirectives && msg.uiDirectives.length > 0 && (
                    <div className="space-y-2">
                      {msg.uiDirectives.map((dir, i) =>
                        dir.type === 'PROPOSE_ACTION_CARD' ? (
                          <ProposedActionDecisionCard
                            key={i}
                            card={dir.payload}
                            currentPrice={ambientContext.currentPrice}
                            onApplyUiDirective={onApplyUiDirective}
                          />
                        ) : (
                          <div
                            key={i}
                            data-testid="agent-ui-directive-notice"
                            className="px-3 py-1.5 rounded-xl bg-[var(--qd-up-soft)]/70 border border-[var(--qd-up)]/25 text-[11.5px] font-medium text-[var(--qd-up)] flex items-center gap-1.5"
                          >
                            <Check className="h-3.5 w-3.5 shrink-0" />
                            <span>{directiveLabel(dir)}</span>
                          </div>
                        )
                      )}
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
            placeholder={`向 AI 决策官提问（如：综合联网检索与多周期传感器分析 ${ambientContext.activeSymbol} 多空剧本）...`}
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
