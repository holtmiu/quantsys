import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import type {
  AgentProviderCatalogItem,
  AgentProviderId,
  AgentProviderModelOption,
  AgentProviderModelsResult,
  AgentProviderTestResult,
  AgentWireApiMode,
} from '../quant/agentKit/types.ts';

function readEnv(key: string, env: NodeJS.ProcessEnv = process.env): string {
  return String(env[key] || '').trim();
}

function safeHostFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host;
  } catch {
    return url;
  }
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/**
 * Validates custom local Ollama / loopback proxy URL strictly to loopback (`localhost` / `127.0.0.1` / `[::1]`)
 * to prevent SSRF against cloud metadata services (169.254.169.254) or LAN hosts from browser inputs.
 */
export function validateOllamaBaseUrl(raw?: string | null): string {
  const fallback = 'http://localhost:11434/v1';
  const trimmed = String(raw || '').trim();
  if (!trimmed) return fallback;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Ollama Base URL 格式无效，仅允许 http://localhost:11434/v1 等本机地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Ollama Base URL 仅支持 http/https 协议');
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (!isLoopback) {
    throw new Error('安全策略拦截：Ollama Base URL 仅允许本机回环地址 (localhost / 127.0.0.1)');
  }
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Validates server-side configured AI provider base URLs (e.g. ANTHROPIC_BASE_URL, CODEX_BASE_URL,
 * CUSTOM_OPENAI_BASE_URL, AI_PROVIDERS_JSON). Blocks cloud metadata endpoints and non-HTTP schemes.
 */
export function validateServerEndpointUrl(raw: string, label: string): string {
  const trimmed = String(raw || '').trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} 格式无效，请填写合法的 http(s) Base URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} 仅支持 http/https 协议`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === '169.254.169.254' ||
    host === '169.254.170.2' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host === '[fd00:ec2::254]'
  ) {
    throw new Error(`安全策略拦截：${label} 禁止指向云元数据地址`);
  }
  return normalizeBaseUrl(parsed.toString());
}

function parseExtraModelsEnv(raw: string): AgentProviderModelOption[] {
  if (!raw.trim()) return [];
  const seen = new Set<string>();
  const out: AgentProviderModelOption[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const id = part.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: id, note: '自定义' });
  }
  return out;
}

function mergeModelOptions(
  primaryDefault: string,
  base: AgentProviderModelOption[],
  extras: AgentProviderModelOption[] = []
): AgentProviderModelOption[] {
  const seen = new Set<string>();
  const result: AgentProviderModelOption[] = [];

  const push = (item: AgentProviderModelOption) => {
    const id = item.id.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    result.push({ ...item, id });
  };

  if (primaryDefault.trim() && !base.some((m) => m.id === primaryDefault.trim())) {
    push({ id: primaryDefault.trim(), label: primaryDefault.trim(), note: '环境默认' });
  }
  for (const item of base) push(item);
  for (const item of extras) push(item);
  return result;
}

export interface DynamicCustomProviderConfig {
  id: `custom:${string}`;
  rawId: string;
  name: string;
  shortLabel: string;
  protocol: 'openai-responses' | 'openai-chat' | 'anthropic' | 'google';
  baseUrl: string;
  apiKeyEnv?: string;
  inlineApiKey?: string;
  defaultModel: string;
  models: AgentProviderModelOption[];
  notes?: string;
}

export function parseCustomProvidersFromEnv(
  env: NodeJS.ProcessEnv = process.env
): DynamicCustomProviderConfig[] {
  const raw = readEnv('AI_PROVIDERS_JSON', env);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const results: DynamicCustomProviderConfig[] = [];
    const seen = new Set<string>();

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const rawId = String(obj.id ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '');
      if (!rawId || seen.has(rawId)) continue;

      const rawProtocol = String(obj.protocol ?? 'openai-chat').trim().toLowerCase();
      const protocol: DynamicCustomProviderConfig['protocol'] =
        rawProtocol === 'openai-responses' || rawProtocol === 'responses' || rawProtocol === 'codex'
          ? 'openai-responses'
          : rawProtocol === 'anthropic'
            ? 'anthropic'
            : rawProtocol === 'google' || rawProtocol === 'gemini'
              ? 'google'
              : 'openai-chat';

      const baseUrlRaw = String(obj.baseUrl ?? '').trim();
      if (!baseUrlRaw && protocol !== 'google') continue;
      let validatedUrl = '';
      if (baseUrlRaw) {
        try {
          validatedUrl = validateServerEndpointUrl(baseUrlRaw, `AI_PROVIDERS_JSON[${rawId}].baseUrl`);
        } catch {
          continue;
        }
      }

      const defaultModel = String(obj.defaultModel ?? '').trim() || 'gpt-5.3-codex';
      const rawModels = Array.isArray(obj.models) ? obj.models : [];
      const modelList: AgentProviderModelOption[] = [];
      for (const m of rawModels) {
        if (typeof m === 'string' && m.trim()) {
          modelList.push({ id: m.trim(), label: m.trim() });
        } else if (m && typeof m === 'object') {
          const mo = m as Record<string, unknown>;
          const mid = String(mo.id ?? '').trim();
          if (mid) {
            modelList.push({
              id: mid,
              label: String(mo.label ?? mid).trim() || mid,
              note: typeof mo.note === 'string' ? mo.note : undefined,
            });
          }
        }
      }

      seen.add(rawId);
      const name = String(obj.name ?? rawId).trim() || rawId;
      const shortLabel = String(obj.shortLabel ?? name).trim().slice(0, 18) || rawId;

      results.push({
        id: `custom:${rawId}`,
        rawId,
        name,
        shortLabel,
        protocol,
        baseUrl: validatedUrl,
        apiKeyEnv: typeof obj.apiKeyEnv === 'string' && obj.apiKeyEnv.trim() ? obj.apiKeyEnv.trim() : undefined,
        inlineApiKey: typeof obj.apiKey === 'string' && obj.apiKey.trim() ? obj.apiKey.trim() : undefined,
        defaultModel,
        models: mergeModelOptions(defaultModel, modelList),
        notes: typeof obj.notes === 'string' ? obj.notes.trim() : undefined,
      });
    }
    return results;
  } catch {
    return [];
  }
}

function getDynamicProviderApiKey(
  cfg: DynamicCustomProviderConfig,
  env: NodeJS.ProcessEnv
): string {
  if (cfg.apiKeyEnv) {
    const val = readEnv(cfg.apiKeyEnv, env);
    if (val) return val;
  }
  if (cfg.inlineApiKey) return cfg.inlineApiKey;
  return '';
}

function normalizeAnthropicBaseUrl(raw: string): string {
  const clean = normalizeBaseUrl(raw);
  if (!clean) return 'https://api.anthropic.com/v1';
  if (/\/v1$/i.test(clean)) return clean;
  return `${clean}/v1`;
}

export function getAgentProviderCatalog(
  env: NodeJS.ProcessEnv = process.env
): AgentProviderCatalogItem[] {
  const codexKey = readEnv('CODEX_API_KEY', env) || readEnv('OPENAI_API_KEY', env);
  const codexBaseUrl =
    readEnv('CODEX_BASE_URL', env) ||
    readEnv('OPENAI_BASE_URL', env) ||
    'https://api.openai.com/v1';
  const codexDefaultModel = readEnv('CODEX_MODEL', env) || 'gpt-5.3-codex';

  const anthropicKey = readEnv('ANTHROPIC_API_KEY', env);
  const anthropicBaseUrl =
    readEnv('ANTHROPIC_BASE_URL', env) || 'https://api.anthropic.com/v1';
  const anthropicDefaultModel = readEnv('ANTHROPIC_MODEL', env) || 'claude-sonnet-4-6';

  const openaiKey = readEnv('OPENAI_API_KEY', env);
  const openaiBaseUrl = readEnv('OPENAI_BASE_URL', env) || 'https://api.openai.com/v1';
  const openaiDefaultModel = readEnv('OPENAI_MODEL', env) || 'gpt-5.4';

  const customOpenAiBaseUrl = readEnv('CUSTOM_OPENAI_BASE_URL', env);
  const customOpenAiKey = readEnv('CUSTOM_OPENAI_API_KEY', env);
  const customOpenAiDefaultModel = readEnv('CUSTOM_OPENAI_MODEL', env) || 'gpt-5.3-codex';
  const customOpenAiWire = readEnv('CUSTOM_OPENAI_WIRE_API', env).toLowerCase();

  const customAnthropicBaseUrl = readEnv('CUSTOM_ANTHROPIC_BASE_URL', env);
  const customAnthropicKey = readEnv('CUSTOM_ANTHROPIC_API_KEY', env);
  const customAnthropicDefaultModel =
    readEnv('CUSTOM_ANTHROPIC_MODEL', env) || 'claude-sonnet-4-6';

  const geminiKey = readEnv('GEMINI_API_KEY', env) || readEnv('GOOGLE_GENERATIVE_AI_API_KEY', env);
  const deepseekKey = readEnv('DEEPSEEK_API_KEY', env);
  const deepseekBaseUrl = readEnv('DEEPSEEK_BASE_URL', env) || 'https://api.deepseek.com/v1';
  const openrouterKey = readEnv('OPENROUTER_API_KEY', env);
  const ollamaUrl = readEnv('OLLAMA_BASE_URL', env) || 'http://localhost:11434/v1';
  const ollamaDefaultModel = readEnv('OLLAMA_MODEL', env) || 'qwen2.5:14b';

  const builtin: AgentProviderCatalogItem[] = [
    {
      id: 'codex',
      name: 'OpenAI Codex (Responses API)',
      shortLabel: 'Codex',
      category: 'CODEX_OPENAI',
      protocolLabel: 'OpenAI Responses / Chat',
      configured: Boolean(codexKey),
      supportsWireApiSwitch: true,
      supportsReasoningEffort: true,
      supportsModelDiscovery: true,
      defaultWireApi: 'responses',
      defaultModel: codexDefaultModel,
      envVarHint: 'CODEX_API_KEY 或 OPENAI_API_KEY',
      requiredEnvVars: ['CODEX_API_KEY (或 OPENAI_API_KEY)'],
      optionalEnvVars: ['CODEX_BASE_URL', 'CODEX_MODEL', 'CODEX_MODELS'],
      missingEnvVars: codexKey ? [] : ['CODEX_API_KEY (或 OPENAI_API_KEY)'],
      baseUrl: codexBaseUrl,
      endpointHost: safeHostFromUrl(codexBaseUrl),
      notes: '原生走 OpenAI Responses API，支持 Codex 系列与推理深度调节，并兼容自建 CODEX_BASE_URL 中转。',
      models: mergeModelOptions(
        codexDefaultModel,
        [
          { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', note: 'Codex 旗舰' },
          { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex', note: '稳定推荐' },
          { id: 'gpt-5.1-codex', label: 'GPT-5.1 Codex', note: '工具调用' },
          { id: 'gpt-5.4', label: 'GPT-5.4', note: '通用旗舰' },
          { id: 'codex-mini-latest', label: 'Codex Mini Latest', note: '极速' },
          { id: 'o4-mini', label: 'o4-mini', note: '深度推理' },
          { id: 'o3', label: 'o3', note: '强逻辑' },
        ],
        parseExtraModelsEnv(readEnv('CODEX_MODELS', env))
      ),
    },
    {
      id: 'anthropic',
      name: 'Anthropic Claude',
      shortLabel: 'Claude',
      category: 'ANTHROPIC',
      protocolLabel: 'Anthropic Messages API',
      configured: Boolean(anthropicKey),
      supportsReasoningEffort: true,
      supportsModelDiscovery: true,
      defaultModel: anthropicDefaultModel,
      envVarHint: 'ANTHROPIC_API_KEY',
      requiredEnvVars: ['ANTHROPIC_API_KEY'],
      optionalEnvVars: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_MODELS'],
      missingEnvVars: anthropicKey ? [] : ['ANTHROPIC_API_KEY'],
      baseUrl: anthropicBaseUrl,
      endpointHost: safeHostFromUrl(anthropicBaseUrl),
      notes: '支持 Claude 4.6 / 4.5 全系、扩展思考（Extended Thinking）以及 ANTHROPIC_BASE_URL 私有反代中转。',
      models: mergeModelOptions(
        anthropicDefaultModel,
        [
          { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', note: '主力推荐' },
          { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', note: '旗舰研判' },
          { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', note: '高性价比' },
          { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', note: '低延迟' },
          { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4', note: '兼容旧版' },
        ],
        parseExtraModelsEnv(readEnv('ANTHROPIC_MODELS', env))
      ),
    },
    {
      id: 'openai',
      name: 'OpenAI GPT',
      shortLabel: 'OpenAI',
      category: 'CODEX_OPENAI',
      protocolLabel: 'OpenAI Chat / Responses',
      configured: Boolean(openaiKey),
      supportsWireApiSwitch: true,
      supportsReasoningEffort: true,
      supportsModelDiscovery: true,
      defaultWireApi: 'auto',
      defaultModel: openaiDefaultModel,
      envVarHint: 'OPENAI_API_KEY',
      requiredEnvVars: ['OPENAI_API_KEY'],
      optionalEnvVars: ['OPENAI_BASE_URL', 'OPENAI_MODEL', 'OPENAI_MODELS'],
      missingEnvVars: openaiKey ? [] : ['OPENAI_API_KEY'],
      baseUrl: openaiBaseUrl,
      endpointHost: safeHostFromUrl(openaiBaseUrl),
      notes: '支持官方 OpenAI 与任意 OPENAI_BASE_URL 网关，可自由切换 Chat / Responses 协议及任意模型 ID。',
      models: mergeModelOptions(
        openaiDefaultModel,
        [
          { id: 'gpt-5.4', label: 'GPT-5.4', note: '旗舰' },
          { id: 'gpt-5.2', label: 'GPT-5.2', note: '均衡' },
          { id: 'gpt-4.1', label: 'GPT-4.1', note: '工具稳健' },
          { id: 'gpt-4o', label: 'GPT-4o', note: '经典' },
          { id: 'o4-mini', label: 'o4-mini', note: '推理' },
        ],
        parseExtraModelsEnv(readEnv('OPENAI_MODELS', env))
      ),
    },
    {
      id: 'openai_compatible',
      name: '自定义 OpenAI 兼容网关',
      shortLabel: 'OpenAI兼容',
      category: 'CUSTOM_COMPATIBLE',
      protocolLabel:
        customOpenAiWire === 'responses' ? 'Custom Responses API' : 'OpenAI-Compatible /v1',
      configured: Boolean(customOpenAiBaseUrl),
      supportsWireApiSwitch: true,
      supportsReasoningEffort: true,
      supportsModelDiscovery: true,
      defaultWireApi: customOpenAiWire === 'responses' ? 'responses' : 'chat',
      defaultModel: customOpenAiDefaultModel,
      envVarHint: 'CUSTOM_OPENAI_BASE_URL',
      requiredEnvVars: ['CUSTOM_OPENAI_BASE_URL'],
      optionalEnvVars: [
        'CUSTOM_OPENAI_API_KEY',
        'CUSTOM_OPENAI_MODEL',
        'CUSTOM_OPENAI_MODELS',
        'CUSTOM_OPENAI_WIRE_API',
      ],
      missingEnvVars: customOpenAiBaseUrl ? [] : ['CUSTOM_OPENAI_BASE_URL'],
      baseUrl: customOpenAiBaseUrl || undefined,
      endpointHost: customOpenAiBaseUrl ? safeHostFromUrl(customOpenAiBaseUrl) : '未配置 Base URL',
      notes: '适配 OneAPI / NewAPI / LiteLLM / Codex 反代 / xAI Grok / Qwen / Kimi / vLLM 等任意 OpenAI 协议网关。',
      models: mergeModelOptions(
        customOpenAiDefaultModel,
        [
          { id: customOpenAiDefaultModel, label: customOpenAiDefaultModel, note: '默认' },
          { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
          { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6' },
        ],
        parseExtraModelsEnv(readEnv('CUSTOM_OPENAI_MODELS', env))
      ),
    },
    {
      id: 'anthropic_compatible',
      name: '自定义 Anthropic 中转',
      shortLabel: 'Claude中转',
      category: 'CUSTOM_COMPATIBLE',
      protocolLabel: 'Anthropic-Compatible /v1',
      configured: Boolean(customAnthropicBaseUrl && customAnthropicKey),
      supportsReasoningEffort: true,
      supportsModelDiscovery: true,
      defaultModel: customAnthropicDefaultModel,
      envVarHint: 'CUSTOM_ANTHROPIC_BASE_URL',
      requiredEnvVars: ['CUSTOM_ANTHROPIC_BASE_URL', 'CUSTOM_ANTHROPIC_API_KEY'],
      optionalEnvVars: ['CUSTOM_ANTHROPIC_MODEL', 'CUSTOM_ANTHROPIC_MODELS'],
      missingEnvVars: [
        ...(customAnthropicBaseUrl ? [] : ['CUSTOM_ANTHROPIC_BASE_URL']),
        ...(customAnthropicKey ? [] : ['CUSTOM_ANTHROPIC_API_KEY']),
      ],
      baseUrl: customAnthropicBaseUrl || undefined,
      endpointHost: customAnthropicBaseUrl
        ? safeHostFromUrl(customAnthropicBaseUrl)
        : '未配置 Base URL',
      notes: '适配自建 Claude Proxy / LiteLLM Anthropic / Bedrock 兼容代理，原生走 Anthropic Messages 协议。',
      models: mergeModelOptions(
        customAnthropicDefaultModel,
        [
          { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6', note: '主力' },
          { id: 'claude-opus-4-6', label: 'claude-opus-4-6', note: '旗舰' },
          { id: 'claude-haiku-4-5', label: 'claude-haiku-4-5', note: '极速' },
        ],
        parseExtraModelsEnv(readEnv('CUSTOM_ANTHROPIC_MODELS', env))
      ),
    },
    {
      id: 'gemini',
      name: 'Google Gemini',
      shortLabel: 'Gemini',
      category: 'CLOUD_MULTI',
      protocolLabel: 'Google Generative AI',
      configured: Boolean(geminiKey),
      supportsModelDiscovery: true,
      defaultModel: 'gemini-4-hydrogen',
      envVarHint: 'GEMINI_API_KEY',
      requiredEnvVars: ['GEMINI_API_KEY'],
      missingEnvVars: geminiKey ? [] : ['GEMINI_API_KEY'],
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      endpointHost: 'generativelanguage.googleapis.com',
      notes: '内置默认就绪引擎，适合多工具并行调用与 Google 实时联网搜索。',
      models: [
        { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (快速多工具)', note: '默认' },
        { id: 'gemini-4-neon', label: 'Gemini 4 Neon (深度推演)', note: '复杂博弈' },
      ],
    },
    {
      id: 'openrouter',
      name: 'OpenRouter 聚合路由',
      shortLabel: 'OpenRouter',
      category: 'CLOUD_MULTI',
      protocolLabel: 'OpenAI-Compatible Router',
      configured: Boolean(openrouterKey),
      supportsModelDiscovery: true,
      defaultModel: readEnv('OPENROUTER_MODEL', env) || 'anthropic/claude-sonnet-4.6',
      envVarHint: 'OPENROUTER_API_KEY',
      requiredEnvVars: ['OPENROUTER_API_KEY'],
      optionalEnvVars: ['OPENROUTER_MODEL'],
      missingEnvVars: openrouterKey ? [] : ['OPENROUTER_API_KEY'],
      baseUrl: 'https://openrouter.ai/api/v1',
      endpointHost: 'openrouter.ai',
      notes: '一个密钥路由 Claude / Codex / GPT-5 / Gemini / DeepSeek 等数百款模型，支持在线拉取模型表。',
      models: mergeModelOptions(
        readEnv('OPENROUTER_MODEL', env) || 'anthropic/claude-sonnet-4.6',
        [
          { id: 'anthropic/claude-sonnet-4.6', label: 'Claude Sonnet 4.6 (OR)', note: '推荐' },
          { id: 'anthropic/claude-opus-4.6', label: 'Claude Opus 4.6 (OR)', note: '旗舰' },
          { id: 'openai/gpt-5.3-codex', label: 'GPT-5.3 Codex (OR)', note: 'Codex' },
          { id: 'openai/gpt-5.4', label: 'GPT-5.4 (OR)' },
          { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash (OR)' },
          { id: 'deepseek/deepseek-chat', label: 'DeepSeek V3 (OR)' },
        ]
      ),
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      shortLabel: 'DeepSeek',
      category: 'CLOUD_MULTI',
      protocolLabel: 'OpenAI-Compatible /v1',
      configured: Boolean(deepseekKey),
      supportsModelDiscovery: true,
      defaultModel: readEnv('DEEPSEEK_MODEL', env) || 'deepseek-chat',
      envVarHint: 'DEEPSEEK_API_KEY',
      requiredEnvVars: ['DEEPSEEK_API_KEY'],
      optionalEnvVars: ['DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL'],
      missingEnvVars: deepseekKey ? [] : ['DEEPSEEK_API_KEY'],
      baseUrl: deepseekBaseUrl,
      endpointHost: safeHostFromUrl(deepseekBaseUrl),
      notes: '支持 DeepSeek V3 工具调用与 R1 推理模型。',
      models: [
        { id: 'deepseek-chat', label: 'DeepSeek V3 (Chat)', note: '支持 ToolCall' },
        { id: 'deepseek-reasoner', label: 'DeepSeek R1 (Reasoner)', note: '推理' },
      ],
    },
    {
      id: 'ollama',
      name: 'Ollama / 本机兼容代理',
      shortLabel: '本机代理',
      category: 'LOCAL_BRIDGE',
      protocolLabel: 'Loopback OpenAI /v1',
      configured: true,
      isLocal: true,
      supportsWireApiSwitch: true,
      supportsModelDiscovery: true,
      defaultWireApi: 'chat',
      defaultModel: ollamaDefaultModel,
      envVarHint: 'OLLAMA_BASE_URL',
      requiredEnvVars: ['OLLAMA_BASE_URL (默认 http://localhost:11434/v1)'],
      missingEnvVars: [],
      baseUrl: ollamaUrl,
      endpointHost: safeHostFromUrl(ollamaUrl),
      notes: '连接本机 Ollama、LM Studio 或本地 Codex/Claude Loopback 代理（严格限 localhost / 127.0.0.1）。',
      models: mergeModelOptions(ollamaDefaultModel, [
        { id: 'qwen2.5:14b', label: 'Qwen 2.5 14B (本地)', note: '需支持 Tools' },
        { id: 'llama3.1:8b', label: 'Llama 3.1 8B (本地)' },
      ]),
    },
  ];

  // Append any user-defined providers from AI_PROVIDERS_JSON
  const dynamicCustom = parseCustomProvidersFromEnv(env).map((cfg): AgentProviderCatalogItem => {
    const key = getDynamicProviderApiKey(cfg, env);
    const requiresKey = Boolean(cfg.apiKeyEnv) || cfg.protocol === 'anthropic' || cfg.protocol === 'google';
    const configured = requiresKey ? Boolean(key) : Boolean(cfg.baseUrl);
    return {
      id: cfg.id,
      name: cfg.name,
      shortLabel: cfg.shortLabel,
      category: 'CUSTOM_COMPATIBLE',
      protocolLabel:
        cfg.protocol === 'openai-responses'
          ? 'Custom Responses API'
          : cfg.protocol === 'anthropic'
            ? 'Custom Anthropic API'
            : cfg.protocol === 'google'
              ? 'Custom Gemini API'
              : 'Custom OpenAI Chat API',
      configured,
      isDynamicCustom: true,
      supportsWireApiSwitch: cfg.protocol === 'openai-responses' || cfg.protocol === 'openai-chat',
      supportsReasoningEffort: cfg.protocol !== 'google',
      supportsModelDiscovery: true,
      defaultWireApi: cfg.protocol === 'openai-responses' ? 'responses' : 'chat',
      defaultModel: cfg.defaultModel,
      models: cfg.models,
      envVarHint: cfg.apiKeyEnv || 'AI_PROVIDERS_JSON',
      requiredEnvVars: cfg.apiKeyEnv ? [cfg.apiKeyEnv] : ['AI_PROVIDERS_JSON'],
      missingEnvVars: configured ? [] : [cfg.apiKeyEnv || 'AI_PROVIDERS_JSON'],
      baseUrl: cfg.baseUrl || undefined,
      endpointHost: cfg.baseUrl ? safeHostFromUrl(cfg.baseUrl) : 'AI_PROVIDERS_JSON',
      notes: cfg.notes || '通过服务端 AI_PROVIDERS_JSON 动态注册的自定义模型网关。',
    };
  });

  return [...builtin, ...dynamicCustom];
}

export function pickDefaultAgentProvider(
  catalog: AgentProviderCatalogItem[],
  env: NodeJS.ProcessEnv = process.env
): AgentProviderId {
  const explicit = readEnv('DEFAULT_AI_PROVIDER', env) as AgentProviderId;
  if (explicit) {
    const match = catalog.find((p) => p.id === explicit && p.configured);
    if (match) return match.id;
  }
  const preferredOrder: AgentProviderId[] = [
    'codex',
    'anthropic',
    'openai',
    'openai_compatible',
    'anthropic_compatible',
    'gemini',
    'openrouter',
    'deepseek',
  ];
  // Prefer user-configured custom/codex/anthropic engines if explicitly provided, else Gemini
  for (const id of preferredOrder) {
    const found = catalog.find((p) => p.id === id && p.configured);
    if (found) return found.id;
  }
  const dynamicReady = catalog.find((p) => p.isDynamicCustom && p.configured);
  if (dynamicReady) return dynamicReady.id;
  return 'gemini';
}

export interface ResolvedAgentModel {
  provider: AgentProviderId;
  modelId: string;
  wireApiUsed: 'responses' | 'chat' | 'anthropic' | 'google';
  providerFamily: 'openai' | 'anthropic' | 'google';
  supportsTemperature: boolean;
  model: LanguageModel;
}

function isReasoningModelId(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return (
    /^o[134](-|$)/.test(lower) ||
    lower.includes('codex') ||
    lower.startsWith('gpt-5') ||
    lower.includes('reasoner')
  );
}

export function resolveAgentLanguageModel(
  params: {
    provider?: AgentProviderId;
    modelId?: string;
    wireApi?: AgentWireApiMode;
    ollamaBaseUrl?: string;
  },
  env: NodeJS.ProcessEnv = process.env
): ResolvedAgentModel {
  const catalog = getAgentProviderCatalog(env);
  const requestedProvider = params.provider ?? pickDefaultAgentProvider(catalog, env);
  const entry =
    catalog.find((p) => p.id === requestedProvider) ??
    catalog.find((p) => p.id === 'gemini') ??
    catalog[0];
  const provider = entry.id;
  const modelId = String(params.modelId || '').trim() || entry.defaultModel;
  const wirePref: AgentWireApiMode = params.wireApi ?? 'auto';

  // Dynamic custom:* providers from AI_PROVIDERS_JSON
  if (provider.startsWith('custom:')) {
    const dynamicCfg = parseCustomProvidersFromEnv(env).find((c) => c.id === provider);
    if (!dynamicCfg) {
      throw new Error(`未在服务端 AI_PROVIDERS_JSON 中找到自定义模型提供商 ${provider}。`);
    }
    const apiKey = getDynamicProviderApiKey(dynamicCfg, env);
    if (dynamicCfg.protocol === 'anthropic') {
      if (!apiKey) {
        throw new Error(`自定义 Anthropic 提供商 ${dynamicCfg.name} 缺少密钥 (${dynamicCfg.apiKeyEnv || 'apiKey'})。`);
      }
      const anthropic = createAnthropic({
        apiKey,
        baseURL: normalizeAnthropicBaseUrl(dynamicCfg.baseUrl),
      });
      return {
        provider,
        modelId,
        wireApiUsed: 'anthropic',
        providerFamily: 'anthropic',
        supportsTemperature: true,
        model: anthropic(modelId),
      };
    }
    if (dynamicCfg.protocol === 'google') {
      if (!apiKey) {
        throw new Error(`自定义 Gemini 提供商 ${dynamicCfg.name} 缺少密钥。`);
      }
      const google = createGoogleGenerativeAI({
        apiKey,
        ...(dynamicCfg.baseUrl ? { baseURL: dynamicCfg.baseUrl } : {}),
      });
      return {
        provider,
        modelId,
        wireApiUsed: 'google',
        providerFamily: 'google',
        supportsTemperature: false,
        model: google(modelId),
      };
    }
    const openai = createOpenAI({
      apiKey: apiKey || 'custom-proxy-key',
      baseURL: dynamicCfg.baseUrl,
    });
    const useResponses =
      wirePref === 'responses' ||
      (wirePref === 'auto' && dynamicCfg.protocol === 'openai-responses');
    return {
      provider,
      modelId,
      wireApiUsed: useResponses ? 'responses' : 'chat',
      providerFamily: 'openai',
      supportsTemperature: !isReasoningModelId(modelId),
      model: useResponses ? openai.responses(modelId) : openai.chat(modelId),
    };
  }

  switch (provider) {
    case 'codex': {
      const apiKey = readEnv('CODEX_API_KEY', env) || readEnv('OPENAI_API_KEY', env);
      if (!apiKey) {
        throw new Error(
          '服务端未配置 CODEX_API_KEY 或 OPENAI_API_KEY，请在 Secrets / .env 中配置后重启或刷新，或切换到已就绪引擎。'
        );
      }
      const rawBase = readEnv('CODEX_BASE_URL', env) || readEnv('OPENAI_BASE_URL', env);
      const baseURL = rawBase
        ? validateServerEndpointUrl(rawBase, 'CODEX_BASE_URL')
        : undefined;
      const openai = createOpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
      const useResponses = wirePref !== 'chat';
      return {
        provider,
        modelId,
        wireApiUsed: useResponses ? 'responses' : 'chat',
        providerFamily: 'openai',
        supportsTemperature: !isReasoningModelId(modelId),
        model: useResponses ? openai.responses(modelId) : openai.chat(modelId),
      };
    }

    case 'anthropic': {
      const apiKey = readEnv('ANTHROPIC_API_KEY', env);
      if (!apiKey) {
        throw new Error(
          '服务端未配置 ANTHROPIC_API_KEY，请在 Secrets / .env 中配置（可选配置 ANTHROPIC_BASE_URL 接入私有中转）后重试。'
        );
      }
      const rawBase = readEnv('ANTHROPIC_BASE_URL', env);
      const baseURL = rawBase
        ? normalizeAnthropicBaseUrl(validateServerEndpointUrl(rawBase, 'ANTHROPIC_BASE_URL'))
        : undefined;
      const anthropic = createAnthropic({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
      });
      return {
        provider,
        modelId,
        wireApiUsed: 'anthropic',
        providerFamily: 'anthropic',
        supportsTemperature: true,
        model: anthropic(modelId),
      };
    }

    case 'openai': {
      const apiKey = readEnv('OPENAI_API_KEY', env);
      if (!apiKey) {
        throw new Error('服务端未配置 OPENAI_API_KEY，请配置环境变量或切换至已就绪的模型提供商。');
      }
      const rawBase = readEnv('OPENAI_BASE_URL', env);
      const baseURL = rawBase
        ? validateServerEndpointUrl(rawBase, 'OPENAI_BASE_URL')
        : undefined;
      const openai = createOpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
      const useResponses =
        wirePref === 'responses' ||
        (wirePref === 'auto' && isReasoningModelId(modelId));
      return {
        provider,
        modelId,
        wireApiUsed: useResponses ? 'responses' : 'chat',
        providerFamily: 'openai',
        supportsTemperature: !isReasoningModelId(modelId),
        model: useResponses ? openai.responses(modelId) : openai.chat(modelId),
      };
    }

    case 'openai_compatible': {
      const rawBase = readEnv('CUSTOM_OPENAI_BASE_URL', env);
      if (!rawBase) {
        throw new Error(
          '服务端未配置 CUSTOM_OPENAI_BASE_URL（如 OneAPI / NewAPI / LiteLLM / Codex 反代地址），请在环境变量中配置后重试。'
        );
      }
      const baseURL = validateServerEndpointUrl(rawBase, 'CUSTOM_OPENAI_BASE_URL');
      const apiKey = readEnv('CUSTOM_OPENAI_API_KEY', env) || 'custom-proxy-key';
      const envWire = readEnv('CUSTOM_OPENAI_WIRE_API', env).toLowerCase();
      const useResponses =
        wirePref === 'responses' || (wirePref === 'auto' && envWire === 'responses');
      const compat = createOpenAI({ apiKey, baseURL });
      return {
        provider,
        modelId,
        wireApiUsed: useResponses ? 'responses' : 'chat',
        providerFamily: 'openai',
        supportsTemperature: !isReasoningModelId(modelId),
        model: useResponses ? compat.responses(modelId) : compat.chat(modelId),
      };
    }

    case 'anthropic_compatible': {
      const rawBase = readEnv('CUSTOM_ANTHROPIC_BASE_URL', env);
      const apiKey = readEnv('CUSTOM_ANTHROPIC_API_KEY', env);
      if (!rawBase || !apiKey) {
        throw new Error(
          '服务端未完整配置 CUSTOM_ANTHROPIC_BASE_URL 与 CUSTOM_ANTHROPIC_API_KEY，请补全后重试。'
        );
      }
      const baseURL = normalizeAnthropicBaseUrl(
        validateServerEndpointUrl(rawBase, 'CUSTOM_ANTHROPIC_BASE_URL')
      );
      const anthropic = createAnthropic({ apiKey, baseURL });
      return {
        provider,
        modelId,
        wireApiUsed: 'anthropic',
        providerFamily: 'anthropic',
        supportsTemperature: true,
        model: anthropic(modelId),
      };
    }

    case 'gemini': {
      const apiKey =
        readEnv('GEMINI_API_KEY', env) || readEnv('GOOGLE_GENERATIVE_AI_API_KEY', env);
      if (!apiKey) {
        throw new Error('服务端未配置 GEMINI_API_KEY，请在环境变量或 AI Studio Secrets 中配置后重试。');
      }
      const google = createGoogleGenerativeAI({ apiKey });
      return {
        provider,
        modelId,
        wireApiUsed: 'google',
        providerFamily: 'google',
        supportsTemperature: false,
        model: google(modelId),
      };
    }

    case 'deepseek': {
      const apiKey = readEnv('DEEPSEEK_API_KEY', env);
      if (!apiKey) {
        throw new Error('服务端未配置 DEEPSEEK_API_KEY，请配置环境变量或切换至已就绪的模型提供商。');
      }
      const rawBase = readEnv('DEEPSEEK_BASE_URL', env) || 'https://api.deepseek.com/v1';
      const baseURL = validateServerEndpointUrl(rawBase, 'DEEPSEEK_BASE_URL');
      const deepseek = createOpenAI({ apiKey, baseURL });
      return {
        provider,
        modelId,
        wireApiUsed: 'chat',
        providerFamily: 'openai',
        supportsTemperature: !modelId.toLowerCase().includes('reasoner'),
        model: deepseek.chat(modelId),
      };
    }

    case 'openrouter': {
      const apiKey = readEnv('OPENROUTER_API_KEY', env);
      if (!apiKey) {
        throw new Error('服务端未配置 OPENROUTER_API_KEY，请配置环境变量或切换至已就绪的模型提供商。');
      }
      const openrouter = createOpenAI({
        apiKey,
        baseURL: 'https://openrouter.ai/api/v1',
      });
      return {
        provider,
        modelId,
        wireApiUsed: 'chat',
        providerFamily: 'openai',
        supportsTemperature: !isReasoningModelId(modelId),
        model: openrouter.chat(modelId),
      };
    }

    case 'ollama': {
      const safeUrl = validateOllamaBaseUrl(params.ollamaBaseUrl || readEnv('OLLAMA_BASE_URL', env));
      const ollama = createOpenAI({
        apiKey: 'ollama-local',
        baseURL: safeUrl,
      });
      const useResponses = wirePref === 'responses';
      return {
        provider,
        modelId,
        wireApiUsed: useResponses ? 'responses' : 'chat',
        providerFamily: 'openai',
        supportsTemperature: true,
        model: useResponses ? ollama.responses(modelId) : ollama.chat(modelId),
      };
    }

    default:
      throw new Error(`暂不支持的模型提供商：${String(provider)}`);
  }
}

interface ProbeSpec {
  url: string;
  headers: Record<string, string>;
  kind: 'openai' | 'anthropic' | 'google';
  endpointHost: string;
}

function buildModelsProbeSpec(
  providerId: AgentProviderId,
  opts: { ollamaBaseUrl?: string },
  env: NodeJS.ProcessEnv
): { ok: true; spec: ProbeSpec } | { ok: false; missingEnvVars: string[]; endpointHost: string; message: string } {
  const catalog = getAgentProviderCatalog(env);
  const entry = catalog.find((p) => p.id === providerId);
  if (!entry) {
    return {
      ok: false,
      missingEnvVars: [],
      endpointHost: '-',
      message: `未知的模型提供商：${providerId}`,
    };
  }
  if (!entry.configured && !entry.isLocal) {
    return {
      ok: false,
      missingEnvVars: entry.missingEnvVars,
      endpointHost: entry.endpointHost || '-',
      message: `服务端尚未配置 ${entry.missingEnvVars.join(' / ')}，请在 Secrets / .env 中配置后再测连通。`,
    };
  }

  if (providerId.startsWith('custom:')) {
    const dyn = parseCustomProvidersFromEnv(env).find((c) => c.id === providerId);
    if (!dyn) {
      return { ok: false, missingEnvVars: ['AI_PROVIDERS_JSON'], endpointHost: '-', message: '未找到自定义配置' };
    }
    const key = getDynamicProviderApiKey(dyn, env);
    if (dyn.protocol === 'anthropic') {
      const base = normalizeAnthropicBaseUrl(dyn.baseUrl);
      return {
        ok: true,
        spec: {
          url: `${base}/models`,
          headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
          kind: 'anthropic',
          endpointHost: safeHostFromUrl(base),
        },
      };
    }
    if (dyn.protocol === 'google') {
      const base = dyn.baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
      return {
        ok: true,
        spec: {
          url: `${normalizeBaseUrl(base)}/models?key=${encodeURIComponent(key)}`,
          headers: {},
          kind: 'google',
          endpointHost: safeHostFromUrl(base),
        },
      };
    }
    return {
      ok: true,
      spec: {
        url: `${normalizeBaseUrl(dyn.baseUrl)}/models`,
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        kind: 'openai',
        endpointHost: safeHostFromUrl(dyn.baseUrl),
      },
    };
  }

  switch (providerId) {
    case 'codex': {
      const key = readEnv('CODEX_API_KEY', env) || readEnv('OPENAI_API_KEY', env);
      const base = validateServerEndpointUrl(
        readEnv('CODEX_BASE_URL', env) || readEnv('OPENAI_BASE_URL', env) || 'https://api.openai.com/v1',
        'CODEX_BASE_URL'
      );
      return {
        ok: true,
        spec: {
          url: `${base}/models`,
          headers: { Authorization: `Bearer ${key}` },
          kind: 'openai',
          endpointHost: safeHostFromUrl(base),
        },
      };
    }
    case 'openai': {
      const key = readEnv('OPENAI_API_KEY', env);
      const base = validateServerEndpointUrl(
        readEnv('OPENAI_BASE_URL', env) || 'https://api.openai.com/v1',
        'OPENAI_BASE_URL'
      );
      return {
        ok: true,
        spec: {
          url: `${base}/models`,
          headers: { Authorization: `Bearer ${key}` },
          kind: 'openai',
          endpointHost: safeHostFromUrl(base),
        },
      };
    }
    case 'anthropic': {
      const key = readEnv('ANTHROPIC_API_KEY', env);
      const base = normalizeAnthropicBaseUrl(
        validateServerEndpointUrl(
          readEnv('ANTHROPIC_BASE_URL', env) || 'https://api.anthropic.com/v1',
          'ANTHROPIC_BASE_URL'
        )
      );
      return {
        ok: true,
        spec: {
          url: `${base}/models`,
          headers: {
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
          },
          kind: 'anthropic',
          endpointHost: safeHostFromUrl(base),
        },
      };
    }
    case 'openai_compatible': {
      const base = validateServerEndpointUrl(
        readEnv('CUSTOM_OPENAI_BASE_URL', env),
        'CUSTOM_OPENAI_BASE_URL'
      );
      const key = readEnv('CUSTOM_OPENAI_API_KEY', env);
      return {
        ok: true,
        spec: {
          url: `${base}/models`,
          headers: key ? { Authorization: `Bearer ${key}` } : {},
          kind: 'openai',
          endpointHost: safeHostFromUrl(base),
        },
      };
    }
    case 'anthropic_compatible': {
      const base = normalizeAnthropicBaseUrl(
        validateServerEndpointUrl(
          readEnv('CUSTOM_ANTHROPIC_BASE_URL', env),
          'CUSTOM_ANTHROPIC_BASE_URL'
        )
      );
      const key = readEnv('CUSTOM_ANTHROPIC_API_KEY', env);
      return {
        ok: true,
        spec: {
          url: `${base}/models`,
          headers: {
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
          },
          kind: 'anthropic',
          endpointHost: safeHostFromUrl(base),
        },
      };
    }
    case 'deepseek': {
      const key = readEnv('DEEPSEEK_API_KEY', env);
      const base = validateServerEndpointUrl(
        readEnv('DEEPSEEK_BASE_URL', env) || 'https://api.deepseek.com/v1',
        'DEEPSEEK_BASE_URL'
      );
      return {
        ok: true,
        spec: {
          url: `${base}/models`,
          headers: { Authorization: `Bearer ${key}` },
          kind: 'openai',
          endpointHost: safeHostFromUrl(base),
        },
      };
    }
    case 'openrouter': {
      const key = readEnv('OPENROUTER_API_KEY', env);
      return {
        ok: true,
        spec: {
          url: 'https://openrouter.ai/api/v1/models',
          headers: { Authorization: `Bearer ${key}` },
          kind: 'openai',
          endpointHost: 'openrouter.ai',
        },
      };
    }
    case 'gemini': {
      const key =
        readEnv('GEMINI_API_KEY', env) || readEnv('GOOGLE_GENERATIVE_AI_API_KEY', env);
      return {
        ok: true,
        spec: {
          url: `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
          headers: {},
          kind: 'google',
          endpointHost: 'generativelanguage.googleapis.com',
        },
      };
    }
    case 'ollama': {
      const safeUrl = validateOllamaBaseUrl(opts.ollamaBaseUrl || readEnv('OLLAMA_BASE_URL', env));
      return {
        ok: true,
        spec: {
          url: `${safeUrl}/models`,
          headers: {},
          kind: 'openai',
          endpointHost: safeHostFromUrl(safeUrl),
        },
      };
    }
    default:
      return {
        ok: false,
        missingEnvVars: [],
        endpointHost: '-',
        message: `暂不支持的模型提供商：${String(providerId)}`,
      };
  }
}

function parseDiscoveredModels(
  payload: unknown,
  kind: 'openai' | 'anthropic' | 'google',
  providerId: AgentProviderId
): AgentProviderModelOption[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  const rawList =
    kind === 'google'
      ? Array.isArray(obj.models)
        ? obj.models
        : []
      : Array.isArray(obj.data)
        ? obj.data
        : Array.isArray(obj.models)
          ? obj.models
          : [];

  const out: AgentProviderModelOption[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    let id =
      kind === 'google'
        ? String(rec.name ?? '').replace(/^models\//, '').trim()
        : String(rec.id ?? rec.name ?? '').trim();
    if (!id || seen.has(id)) continue;

    // Filter out pure embedding / audio / image-only / moderation models on noisy OpenAI catalogs
    if (
      (providerId === 'openai' || providerId === 'codex') &&
      /^(text-embedding|whisper|tts-|dall-e|omni-moderation|babbage|davinci|gpt-image|sora)/i.test(id)
    ) {
      continue;
    }

    seen.add(id);
    const displayName =
      typeof rec.display_name === 'string' && rec.display_name.trim()
        ? rec.display_name.trim()
        : typeof rec.displayName === 'string' && rec.displayName.trim()
          ? rec.displayName.trim()
          : id;
    out.push({ id, label: displayName, note: '在线发现' });
    if (out.length >= 80) break;
  }

  // Sort Codex/Claude/GPT newest models to top
  out.sort((a, b) => {
    const score = (id: string) => {
      const l = id.toLowerCase();
      if (providerId === 'codex' && l.includes('codex')) return 100;
      if (l.includes('claude-opus-4-6') || l.includes('claude-sonnet-4-6')) return 95;
      if (l.includes('gpt-5')) return 90;
      if (l.includes('claude-sonnet-4') || l.includes('claude-opus-4')) return 85;
      if (/^o[34]/.test(l)) return 80;
      return 10;
    };
    return score(b.id) - score(a.id);
  });

  return out;
}

export async function discoverProviderModels(
  providerId: AgentProviderId,
  opts: { ollamaBaseUrl?: string } = {},
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<AgentProviderModelsResult> {
  const catalog = getAgentProviderCatalog(env);
  const entry = catalog.find((p) => p.id === providerId);
  const fallbackModels = entry?.models ?? [];

  let probe;
  try {
    probe = buildModelsProbeSpec(providerId, opts, env);
  } catch (err) {
    return {
      providerId,
      ok: false,
      source: 'catalog-fallback',
      models: fallbackModels,
      message: err instanceof Error ? err.message : 'Base URL 校验失败',
    };
  }

  if (!probe.ok) {
    return {
      providerId,
      ok: false,
      source: 'catalog-fallback',
      models: fallbackModels,
      message: probe.message,
    };
  }

  try {
    const resp = await fetchImpl(probe.spec.url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...probe.spec.headers,
      },
      signal: AbortSignal.timeout(6500),
    });

    if (!resp.ok) {
      const errSnippet = (await resp.text().catch(() => '')).slice(0, 140);
      return {
        providerId,
        ok: false,
        source: 'catalog-fallback',
        models: fallbackModels,
        message: `上游 /models 返回 HTTP ${resp.status}${errSnippet ? `：${errSnippet}` : ''}（仍可手动输入任意模型 ID）`,
      };
    }

    const json = (await resp.json()) as unknown;
    const discovered = parseDiscoveredModels(json, probe.spec.kind, providerId);
    if (discovered.length === 0) {
      return {
        providerId,
        ok: true,
        source: 'catalog-fallback',
        models: fallbackModels,
        message: '上游接口已连通但未返回标准模型列表，可直接使用预设或手输模型 ID。',
      };
    }

    const merged = mergeModelOptions(
      entry?.defaultModel ?? discovered[0].id,
      discovered,
      fallbackModels
    );
    return {
      providerId,
      ok: true,
      source: 'live-api',
      models: merged,
      message: `已从 ${probe.spec.endpointHost} 实时发现 ${discovered.length} 个可用模型。`,
    };
  } catch (err) {
    return {
      providerId,
      ok: false,
      source: 'catalog-fallback',
      models: fallbackModels,
      message: `拉取模型列表失败：${err instanceof Error ? err.message : '网络超时'}（可手动输入模型 ID）`,
    };
  }
}

export async function testAgentProviderConnection(
  providerId: AgentProviderId,
  opts: { ollamaBaseUrl?: string } = {},
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<AgentProviderTestResult> {
  const startedAt = Date.now();
  let probe;
  try {
    probe = buildModelsProbeSpec(providerId, opts, env);
  } catch (err) {
    return {
      providerId,
      ok: false,
      latencyMs: Date.now() - startedAt,
      endpointHost: '-',
      message: err instanceof Error ? err.message : 'URL 配置无效',
    };
  }

  if (!probe.ok) {
    return {
      providerId,
      ok: false,
      latencyMs: Date.now() - startedAt,
      endpointHost: probe.endpointHost,
      missingEnvVars: probe.missingEnvVars,
      message: probe.message,
    };
  }

  try {
    const resp = await fetchImpl(probe.spec.url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...probe.spec.headers,
      },
      signal: AbortSignal.timeout(6500),
    });
    const latencyMs = Date.now() - startedAt;

    if (!resp.ok) {
      const errBody = (await resp.text().catch(() => '')).slice(0, 180);
      return {
        providerId,
        ok: false,
        latencyMs,
        endpointHost: probe.spec.endpointHost,
        message: `连接 ${probe.spec.endpointHost} 失败 (HTTP ${resp.status})：${errBody || '请检查 API Key、Base URL 或权限'}`,
      };
    }

    const json = (await resp.json().catch(() => null)) as unknown;
    const discovered = parseDiscoveredModels(json, probe.spec.kind, providerId);
    return {
      providerId,
      ok: true,
      latencyMs,
      endpointHost: probe.spec.endpointHost,
      discoveredModelCount: discovered.length,
      sampleModels: discovered.slice(0, 6).map((m) => m.id),
      message:
        discovered.length > 0
          ? `已成功连通 ${probe.spec.endpointHost}（${latencyMs}ms），在线发现 ${discovered.length} 个可用模型。`
          : `已成功连通 ${probe.spec.endpointHost}（${latencyMs}ms），鉴权校验通过。`,
    };
  } catch (err) {
    return {
      providerId,
      ok: false,
      latencyMs: Date.now() - startedAt,
      endpointHost: probe.spec.endpointHost,
      message: `无法连接 ${probe.spec.endpointHost}：${err instanceof Error ? err.message : '请求超时'}`,
    };
  }
}
