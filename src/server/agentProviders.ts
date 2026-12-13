import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import type {
  AgentProviderCatalogItem,
  AgentProviderId,
} from '../quant/agentKit/types.ts';

function readEnv(key: string): string {
  return String(process.env[key] || '').trim();
}

/**
 * Validates custom local Ollama URL strictly to loopback (`localhost` / `127.0.0.1`)
 * to prevent SSRF against cloud metadata services (169.254.169.254) or LAN hosts.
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

export function getAgentProviderCatalog(): AgentProviderCatalogItem[] {
  const geminiKey = readEnv('GEMINI_API_KEY') || readEnv('GOOGLE_GENERATIVE_AI_API_KEY');
  const anthropicKey = readEnv('ANTHROPIC_API_KEY');
  const openaiKey = readEnv('OPENAI_API_KEY');
  const deepseekKey = readEnv('DEEPSEEK_API_KEY');
  const openrouterKey = readEnv('OPENROUTER_API_KEY');
  const ollamaUrl = readEnv('OLLAMA_BASE_URL') || 'http://localhost:11434/v1';

  return [
    {
      id: 'gemini',
      name: 'Google Gemini',
      shortLabel: 'Gemini',
      configured: Boolean(geminiKey),
      defaultModel: 'gemini-4-hydrogen',
      envVarHint: 'GEMINI_API_KEY',
      models: [
        { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (快速多工具)', note: '默认推荐' },
        { id: 'gemini-4-neon', label: 'Gemini 4 Neon (深度推演)', note: '复杂博弈' },
      ],
    },
    {
      id: 'anthropic',
      name: 'Anthropic Claude',
      shortLabel: 'Claude',
      configured: Boolean(anthropicKey),
      defaultModel: 'claude-sonnet-4-20250514',
      envVarHint: 'ANTHROPIC_API_KEY',
      models: [
        { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4', note: '均衡推荐' },
        { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku', note: '极速' },
      ],
    },
    {
      id: 'openai',
      name: 'OpenAI',
      shortLabel: 'OpenAI',
      configured: Boolean(openaiKey),
      defaultModel: 'gpt-4o-mini',
      envVarHint: 'OPENAI_API_KEY',
      models: [
        { id: 'gpt-4o-mini', label: 'GPT-4o mini', note: '快速' },
        { id: 'gpt-4o', label: 'GPT-4o', note: '旗舰' },
      ],
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      shortLabel: 'DeepSeek',
      configured: Boolean(deepseekKey),
      defaultModel: 'deepseek-chat',
      envVarHint: 'DEEPSEEK_API_KEY',
      models: [
        { id: 'deepseek-chat', label: 'DeepSeek V3 (Chat)', note: '支持 ToolCall' },
        { id: 'deepseek-reasoner', label: 'DeepSeek R1 (Reasoner)', note: '推理' },
      ],
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      shortLabel: 'OpenRouter',
      configured: Boolean(openrouterKey),
      defaultModel: 'google/gemini-2.5-flash',
      envVarHint: 'OPENROUTER_API_KEY',
      models: [
        { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash (OR)' },
        { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4 (OR)' },
        { id: 'openai/gpt-4o-mini', label: 'GPT-4o mini (OR)' },
      ],
    },
    {
      id: 'ollama',
      name: 'Ollama 本地模型',
      shortLabel: 'Ollama',
      configured: true,
      isLocal: true,
      defaultModel: readEnv('OLLAMA_MODEL') || 'qwen2.5:14b',
      envVarHint: 'OLLAMA_BASE_URL',
      baseUrl: ollamaUrl,
      models: [
        { id: 'qwen2.5:14b', label: 'Qwen 2.5 14B (本地)', note: '需支持 Tools' },
        { id: 'llama3.1:8b', label: 'Llama 3.1 8B (本地)' },
      ],
    },
  ];
}

export function resolveAgentLanguageModel(params: {
  provider?: AgentProviderId;
  modelId?: string;
  ollamaBaseUrl?: string;
}): {
  provider: AgentProviderId;
  modelId: string;
  model: LanguageModel;
} {
  const catalog = getAgentProviderCatalog();
  let provider: AgentProviderId = params.provider ?? 'gemini';
  const entry = catalog.find((p) => p.id === provider) ?? catalog[0];
  provider = entry.id;

  const modelId = String(params.modelId || '').trim() || entry.defaultModel;

  switch (provider) {
    case 'gemini': {
      const apiKey = readEnv('GEMINI_API_KEY') || readEnv('GOOGLE_GENERATIVE_AI_API_KEY');
      if (!apiKey) {
        throw new Error('服务端未配置 GEMINI_API_KEY，请在环境变量或 AI Studio Secrets 中配置后重试。');
      }
      const google = createGoogleGenerativeAI({ apiKey });
      return { provider, modelId, model: google(modelId) };
    }

    case 'anthropic': {
      const apiKey = readEnv('ANTHROPIC_API_KEY');
      if (!apiKey) {
        throw new Error('服务端未配置 ANTHROPIC_API_KEY，请配置环境变量或切换至已就绪的模型提供商。');
      }
      const anthropic = createAnthropic({ apiKey });
      return { provider, modelId, model: anthropic(modelId) };
    }

    case 'openai': {
      const apiKey = readEnv('OPENAI_API_KEY');
      if (!apiKey) {
        throw new Error('服务端未配置 OPENAI_API_KEY，请配置环境变量或切换至已就绪的模型提供商。');
      }
      const openai = createOpenAI({ apiKey });
      return { provider, modelId, model: openai(modelId) };
    }

    case 'deepseek': {
      const apiKey = readEnv('DEEPSEEK_API_KEY');
      if (!apiKey) {
        throw new Error('服务端未配置 DEEPSEEK_API_KEY，请配置环境变量或切换至已就绪的模型提供商。');
      }
      const deepseek = createOpenAI({
        apiKey,
        baseURL: 'https://api.deepseek.com/v1',
      });
      return { provider, modelId, model: deepseek.chat(modelId) };
    }

    case 'openrouter': {
      const apiKey = readEnv('OPENROUTER_API_KEY');
      if (!apiKey) {
        throw new Error('服务端未配置 OPENROUTER_API_KEY，请配置环境变量或切换至已就绪的模型提供商。');
      }
      const openrouter = createOpenAI({
        apiKey,
        baseURL: 'https://openrouter.ai/api/v1',
      });
      return { provider, modelId, model: openrouter.chat(modelId) };
    }

    case 'ollama': {
      const safeUrl = validateOllamaBaseUrl(params.ollamaBaseUrl || readEnv('OLLAMA_BASE_URL'));
      const ollama = createOpenAI({
        apiKey: 'ollama-local',
        baseURL: safeUrl,
      });
      return { provider, modelId, model: ollama.chat(modelId) };
    }
  }
}
