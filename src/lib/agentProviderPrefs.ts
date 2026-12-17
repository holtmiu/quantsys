import type {
  AgentProviderId,
  AgentReasoningEffort,
  AgentWireApiMode,
} from '../quant/agentKit/types';

export const AGENT_PROVIDER_PREF_KEY = 'quantdesk_agent_provider_pref_v1';
export const AGENT_PROVIDER_PREF_EVENT = 'quantdesk:agent-provider-pref-updated';

export interface AgentProviderPref {
  provider: AgentProviderId;
  modelId: string;
  wireApi: AgentWireApiMode;
  reasoningEffort: AgentReasoningEffort;
  customSystemPrompt: string;
  ollamaBaseUrl: string;
}

export const DEFAULT_AGENT_PROVIDER_PREF: AgentProviderPref = {
  provider: 'gemini',
  modelId: 'gemini-4-hydrogen',
  wireApi: 'auto',
  reasoningEffort: 'auto',
  customSystemPrompt: '',
  ollamaBaseUrl: 'http://localhost:11434/v1',
};

export function loadAgentProviderPref(): AgentProviderPref {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_AGENT_PROVIDER_PREF };
  }
  try {
    const raw = window.localStorage.getItem(AGENT_PROVIDER_PREF_KEY);
    if (!raw) return { ...DEFAULT_AGENT_PROVIDER_PREF };
    const parsed = JSON.parse(raw) as Partial<AgentProviderPref>;
    return {
      provider: (parsed.provider as AgentProviderId) || DEFAULT_AGENT_PROVIDER_PREF.provider,
      modelId:
        typeof parsed.modelId === 'string' && parsed.modelId.trim()
          ? parsed.modelId.trim()
          : DEFAULT_AGENT_PROVIDER_PREF.modelId,
      wireApi:
        parsed.wireApi === 'responses' || parsed.wireApi === 'chat' || parsed.wireApi === 'auto'
          ? parsed.wireApi
          : 'auto',
      reasoningEffort:
        parsed.reasoningEffort === 'low' ||
        parsed.reasoningEffort === 'medium' ||
        parsed.reasoningEffort === 'high' ||
        parsed.reasoningEffort === 'auto'
          ? parsed.reasoningEffort
          : 'auto',
      customSystemPrompt:
        typeof parsed.customSystemPrompt === 'string'
          ? parsed.customSystemPrompt.slice(0, 1600)
          : '',
      ollamaBaseUrl:
        typeof parsed.ollamaBaseUrl === 'string' && parsed.ollamaBaseUrl.trim()
          ? parsed.ollamaBaseUrl.trim()
          : DEFAULT_AGENT_PROVIDER_PREF.ollamaBaseUrl,
    };
  } catch {
    return { ...DEFAULT_AGENT_PROVIDER_PREF };
  }
}

export function saveAgentProviderPref(next: AgentProviderPref): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AGENT_PROVIDER_PREF_KEY, JSON.stringify(next));
    const broadcast = () => {
      window.dispatchEvent(
        new CustomEvent<AgentProviderPref>(AGENT_PROVIDER_PREF_EVENT, { detail: next })
      );
    };
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(broadcast);
    } else {
      window.setTimeout(broadcast, 0);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function buildMcpClientSnippets(origin: string, mcpAuthConfigured: boolean) {
  const mcpUrl = `${origin.replace(/\/+$/, '')}/mcp`;
  const authHeaderArg = mcpAuthConfigured
    ? ` \\\n  --header "Authorization: Bearer <YOUR_MCP_AUTH_TOKEN>"`
    : '';

  const codexCli = `# 方式 1：使用 Codex CLI 一行注册 QuantDesk MCP
codex mcp add quantdesk --url "${mcpUrl}"${
    mcpAuthConfigured ? ' --bearer-token-env-var MCP_AUTH_TOKEN' : ''
  }

# 方式 2：写入 ~/.codex/config.toml
[mcp_servers.quantdesk]
url = "${mcpUrl}"${
    mcpAuthConfigured ? '\nbearer_token_env_var = "MCP_AUTH_TOKEN"' : ''
  }`;

  const claudeCode = `# 在终端运行一行命令，让 Claude Code 直接挂载 QuantDesk 17 个交易/风控工具
claude mcp add --transport http quantdesk "${mcpUrl}"${authHeaderArg}`;

  const cursorJson = JSON.stringify(
    {
      mcpServers: {
        quantdesk: {
          type: 'http',
          url: mcpUrl,
          ...(mcpAuthConfigured
            ? { headers: { Authorization: 'Bearer <YOUR_MCP_AUTH_TOKEN>' } }
            : {}),
        },
      },
    },
    null,
    2
  );

  return { codexCli, claudeCode, cursorJson, mcpUrl };
}
