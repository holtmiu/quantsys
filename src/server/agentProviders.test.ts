import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  discoverProviderModels,
  getAgentProviderCatalog,
  parseCustomProvidersFromEnv,
  pickDefaultAgentProvider,
  resolveAgentLanguageModel,
  testAgentProviderConnection,
  validateOllamaBaseUrl,
  validateServerEndpointUrl,
} from './agentProviders.ts';

describe('Multi-Provider AI Engine (Codex, Anthropic, Custom Compatible & AI_PROVIDERS_JSON)', () => {
  it('exposes Codex, Anthropic, OpenAI, Custom Compatible & Ollama in catalog and prefers user-configured Codex/Anthropic', () => {
    const env: NodeJS.ProcessEnv = {
      GEMINI_API_KEY: 'gem-key',
      ANTHROPIC_API_KEY: 'sk-ant-test',
      ANTHROPIC_BASE_URL: 'https://relay.example.com',
      ANTHROPIC_MODEL: 'claude-opus-4-6',
      OPENAI_API_KEY: 'sk-openai-test',
      CODEX_MODELS: 'gpt-5.3-codex,my-fine-tuned-codex',
    };

    const catalog = getAgentProviderCatalog(env);
    const codex = catalog.find((p) => p.id === 'codex');
    const anthropic = catalog.find((p) => p.id === 'anthropic');
    const customOpenAi = catalog.find((p) => p.id === 'openai_compatible');

    assert.ok(codex);
    // Codex automatically reuses OPENAI_API_KEY when CODEX_API_KEY is unset
    assert.equal(codex.configured, true);
    assert.equal(codex.defaultWireApi, 'responses');
    assert.ok(codex.models.some((m) => m.id === 'my-fine-tuned-codex'));

    assert.ok(anthropic);
    assert.equal(anthropic.configured, true);
    assert.equal(anthropic.defaultModel, 'claude-opus-4-6');
    assert.equal(anthropic.endpointHost, 'relay.example.com');

    assert.ok(customOpenAi);
    assert.equal(customOpenAi.configured, false);

    // Preferred default picks configured codex first when DEFAULT_AI_PROVIDER is unset
    assert.equal(pickDefaultAgentProvider(catalog, env), 'codex');
    assert.equal(
      pickDefaultAgentProvider(catalog, { ...env, DEFAULT_AI_PROVIDER: 'anthropic' }),
      'anthropic'
    );
  });

  it('resolves Codex Responses API vs Chat API, Anthropic custom Base URL, and arbitrary custom model IDs', () => {
    const env: NodeJS.ProcessEnv = {
      CODEX_API_KEY: 'sk-codex-123',
      CODEX_BASE_URL: 'https://codex-proxy.example.com/v1',
      ANTHROPIC_API_KEY: 'sk-ant-123',
      ANTHROPIC_BASE_URL: 'https://claude-proxy.example.com',
      CUSTOM_OPENAI_BASE_URL: 'https://oneapi.example.com/v1',
      CUSTOM_OPENAI_API_KEY: 'sk-oneapi-123',
    };

    const codexResp = resolveAgentLanguageModel(
      { provider: 'codex', modelId: 'gpt-5.3-codex' },
      env
    );
    assert.equal(codexResp.provider, 'codex');
    assert.equal(codexResp.modelId, 'gpt-5.3-codex');
    assert.equal(codexResp.wireApiUsed, 'responses');
    assert.equal(codexResp.providerFamily, 'openai');
    assert.equal(codexResp.supportsTemperature, false);

    const codexChat = resolveAgentLanguageModel(
      { provider: 'codex', modelId: 'custom-codex-alias', wireApi: 'chat' },
      env
    );
    assert.equal(codexChat.wireApiUsed, 'chat');
    assert.equal(codexChat.modelId, 'custom-codex-alias');

    const claude = resolveAgentLanguageModel(
      { provider: 'anthropic', modelId: 'claude-opus-4-6' },
      env
    );
    assert.equal(claude.provider, 'anthropic');
    assert.equal(claude.wireApiUsed, 'anthropic');
    assert.equal(claude.providerFamily, 'anthropic');

    const compat = resolveAgentLanguageModel(
      { provider: 'openai_compatible', modelId: 'grok-3-mini', wireApi: 'chat' },
      env
    );
    assert.equal(compat.provider, 'openai_compatible');
    assert.equal(compat.modelId, 'grok-3-mini');
    assert.equal(compat.wireApiUsed, 'chat');
  });

  it('parses and resolves dynamic providers from AI_PROVIDERS_JSON safely', () => {
    const env: NodeJS.ProcessEnv = {
      MY_PROXY_TOKEN: 'secret-proxy-key',
      AI_PROVIDERS_JSON: JSON.stringify([
        {
          id: 'my-codex-hub',
          name: 'My Private Codex Hub',
          protocol: 'openai-responses',
          baseUrl: 'https://hub.example.com/v1',
          apiKeyEnv: 'MY_PROXY_TOKEN',
          defaultModel: 'gpt-5.3-codex',
          models: ['gpt-5.3-codex', 'o3'],
        },
        {
          id: 'evil-metadata',
          name: 'Blocked Metadata',
          protocol: 'openai-chat',
          baseUrl: 'http://169.254.169.254/latest/meta-data',
          defaultModel: 'bad',
        },
      ]),
    };

    const parsed = parseCustomProvidersFromEnv(env);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, 'custom:my-codex-hub');

    const catalog = getAgentProviderCatalog(env);
    const entry = catalog.find((p) => p.id === 'custom:my-codex-hub');
    assert.ok(entry);
    assert.equal(entry.configured, true);
    assert.equal(entry.isDynamicCustom, true);

    const resolved = resolveAgentLanguageModel(
      { provider: 'custom:my-codex-hub', modelId: 'o3' },
      env
    );
    assert.equal(resolved.provider, 'custom:my-codex-hub');
    assert.equal(resolved.wireApiUsed, 'responses');
  });

  it('blocks SSRF cloud metadata URLs on server endpoints and non-loopback on Ollama', () => {
    assert.throws(() => validateServerEndpointUrl('http://169.254.169.254/v1', 'TEST'));
    assert.throws(() => validateServerEndpointUrl('http://metadata.google.internal/v1', 'TEST'));
    assert.throws(() => validateServerEndpointUrl('file:///etc/passwd', 'TEST'));
    assert.equal(
      validateServerEndpointUrl('https://proxy.example.com/v1/', 'TEST'),
      'https://proxy.example.com/v1'
    );
    assert.throws(() => validateOllamaBaseUrl('https://remote.example.com/v1'));
  });

  it('discovers live models and tests connectivity via mocked upstream /models', async () => {
    const env: NodeJS.ProcessEnv = {
      ANTHROPIC_API_KEY: 'sk-ant-live',
      ANTHROPIC_BASE_URL: 'https://claude-gateway.example.com',
    };

    const mockFetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      assert.equal(url, 'https://claude-gateway.example.com/v1/models');
      const headers = (init?.headers ?? {}) as Record<string, string>;
      assert.equal(headers['x-api-key'], 'sk-ant-live');
      return new Response(
        JSON.stringify({
          data: [
            { id: 'claude-opus-4-6', display_name: 'Claude Opus 4.6' },
            { id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const discovered = await discoverProviderModels('anthropic', {}, env, mockFetch);
    assert.equal(discovered.ok, true);
    assert.equal(discovered.source, 'live-api');
    assert.ok(discovered.models.some((m) => m.id === 'claude-opus-4-6'));

    const tested = await testAgentProviderConnection('anthropic', {}, env, mockFetch);
    assert.equal(tested.ok, true);
    assert.equal(tested.discoveredModelCount, 2);
    assert.equal(tested.endpointHost, 'claude-gateway.example.com');

    // Unconfigured provider returns actionable missingEnvVars
    const missingRes = await testAgentProviderConnection('codex', {}, env, mockFetch);
    assert.equal(missingRes.ok, false);
    assert.ok((missingRes.missingEnvVars ?? []).length > 0);
  });
});
