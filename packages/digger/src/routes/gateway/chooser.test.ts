import { describe, expect, it } from 'vitest';
import { ClaudeModelTransport } from '../../claude/client.js';
import { AnthropicApiModelTransport } from '../anthropic/transport.js';
import { ChatCompletionsModelTransport } from '../chat-completions/transport.js';
import { ChatGptCodexModelTransport } from '../chatgpt/transport.js';
import { OpenAiResponsesModelTransport } from '../openai/transport.js';
import {
  chooseRouteTransport,
  describeTurnRoute,
  RouteSelectionError,
  turnRouteDataFromDiggerRoute,
} from './chooser.js';
import { ChatGptGatewayModelTransport } from './transport.js';

describe('Digger route chooser (pilot vs parity)', () => {
  it('enforces the pilot boundary: Claude own plan and Claude gateway only, never gateway fallback to another provider', () => {
    const sub = chooseRouteTransport({
      stage: 'pilot',
      provider: 'claude',
      authMode: 'subscription_cli',
      claude: { claudeConfigDir: '/tmp/claude-cfg' },
    });
    expect(sub.kind).toBe('claude-subscription');
    expect(sub.viaGateway).toBe(false);
    expect(sub.transport).toBeInstanceOf(ClaudeModelTransport);

    const gw = chooseRouteTransport({
      stage: 'pilot',
      provider: 'claude',
      gateway: {
        provider: 'claude',
        baseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        token: 'wat_turn_1',
        name: 'Fusebox',
      },
    });
    expect(gw.kind).toBe('claude-gateway');
    expect(gw.viaGateway).toBe(true);
    expect(gw.transport).toBeInstanceOf(ClaudeModelTransport);

    // Pilot thread NEVER falls back from Claude gateway onto ChatGPT (or any other provider).
    expect(() =>
      chooseRouteTransport({
        stage: 'pilot',
        provider: 'codex',
        authMode: 'chatgpt',
        gatewayFallback: { from: 'claude', code: 'gateway.unreachable', name: 'Fusebox' },
        chatgpt: { profileDir: '/tmp/profile' },
      }),
    ).toThrowError(RouteSelectionError);

    try {
      describeTurnRoute({
        stage: 'pilot',
        provider: 'codex',
        authMode: 'chatgpt',
        gatewayFallback: { from: 'claude', code: 'gateway.unreachable', name: 'Fusebox' },
        chatgpt: { profileDir: '/tmp/profile' },
      });
      expect.unreachable('should forbid cross-provider fallback in pilot');
    } catch (err) {
      expect(err).toBeInstanceOf(RouteSelectionError);
      expect((err as RouteSelectionError).code).toBe('gateway_fallback_forbidden');
    }

    // Pilot also refuses non-Claude providers and Anthropic API keys.
    expect(() =>
      describeTurnRoute({
        stage: 'pilot',
        provider: 'local',
        localModel: { baseUrl: 'http://10.100.0.20:11434/v1' },
      }),
    ).toThrowError(RouteSelectionError);

    expect(() =>
      describeTurnRoute({
        stage: 'pilot',
        provider: 'claude',
        authMode: 'api_key',
        apiKey: { apiKey: 'sk-ant-test' },
      }),
    ).toThrowError(RouteSelectionError);
  });

  it('selects all five parity routes plus Claude routes accurately', () => {
    // 1. Anthropic API key
    const anthropicApi = chooseRouteTransport({
      stage: 'parity',
      provider: 'claude',
      authMode: 'api_key',
      apiKey: { apiKey: 'sk-ant-test' },
    });
    expect(anthropicApi.kind).toBe('anthropic-api');
    expect(anthropicApi.transport).toBeInstanceOf(AnthropicApiModelTransport);

    // 2. OpenAI API key -> Responses API
    const openaiApi = chooseRouteTransport({
      stage: 'parity',
      provider: 'codex',
      authMode: 'api_key',
      apiKey: { apiKey: 'sk-openai-test' },
    });
    expect(openaiApi.kind).toBe('openai-responses');
    expect(openaiApi.transport).toBeInstanceOf(OpenAiResponsesModelTransport);

    // 3a. Custom OpenAI-compatible API key URL -> Chat Completions
    const customCompat = chooseRouteTransport({
      stage: 'parity',
      provider: 'codex',
      authMode: 'api_key',
      apiKey: { apiKey: 'sk-or-test', baseUrl: 'https://openrouter.example.com/api/v1' },
    });
    expect(customCompat.kind).toBe('chat-completions');
    expect(customCompat.transport).toBeInstanceOf(ChatCompletionsModelTransport);

    // 3b. Local model -> Chat Completions
    const local = chooseRouteTransport({
      stage: 'parity',
      provider: 'local',
      localModel: { baseUrl: 'http://10.100.0.20:11434/v1' },
    });
    expect(local.kind).toBe('chat-completions');
    expect(local.transport).toBeInstanceOf(ChatCompletionsModelTransport);

    // 4. ChatGPT subscription -> Codex backend
    const chatgptSub = chooseRouteTransport({
      stage: 'parity',
      provider: 'codex',
      authMode: 'chatgpt',
      chatgpt: { profileDir: '/tmp/profile' },
    });
    expect(chatgptSub.kind).toBe('chatgpt-subscription');
    expect(chatgptSub.transport).toBeInstanceOf(ChatGptCodexModelTransport);

    // 5. AI gateway ChatGPT form -> Responses relay
    const chatgptGw = chooseRouteTransport({
      stage: 'parity',
      provider: 'codex',
      gateway: {
        provider: 'codex',
        baseUrl: 'http://127.0.0.1:47104/ai-gateway/codex/v1',
        token: 'whombat-pod',
        name: 'Fusebox',
      },
    });
    expect(chatgptGw.kind).toBe('chatgpt-gateway');
    expect(chatgptGw.viaGateway).toBe(true);
    expect(chatgptGw.transport).toBeInstanceOf(ChatGptGatewayModelTransport);
  });

  it('at parity, follows server-decided gateway fallback across providers onto own subscriptions, never API keys', () => {
    // Server's claim.ts fell back a Claude gateway turn onto the person's own ChatGPT subscription.
    const claudeToCodex = chooseRouteTransport({
      stage: 'parity',
      provider: 'codex',
      authMode: 'chatgpt',
      gatewayFallback: { from: 'claude', code: 'gateway.unreachable', name: 'Fusebox' },
      chatgpt: { profileDir: '/tmp/profile' },
    });
    expect(claudeToCodex.kind).toBe('chatgpt-subscription');
    expect(claudeToCodex.viaGateway).toBe(false);
    expect(claudeToCodex.fallbackFrom).toBe('claude');
    expect(claudeToCodex.transport).toBeInstanceOf(ChatGptCodexModelTransport);

    // Server's claim.ts fell back a ChatGPT gateway turn onto the person's own Claude subscription.
    const codexToClaude = chooseRouteTransport({
      stage: 'parity',
      provider: 'claude',
      authMode: 'subscription_cli',
      gatewayFallback: { from: 'codex', code: 'gateway.missing', name: 'Fusebox' },
      claude: { claudeConfigDir: '/tmp/claude-cfg' },
    });
    expect(codexToClaude.kind).toBe('claude-subscription');
    expect(codexToClaude.fallbackFrom).toBe('codex');
    expect(codexToClaude.transport).toBeInstanceOf(ClaudeModelTransport);

    // Gateway fallback never bills a paid API key.
    try {
      describeTurnRoute({
        stage: 'parity',
        provider: 'claude',
        authMode: 'api_key',
        gatewayFallback: { from: 'codex', code: 'gateway.unreachable' },
        apiKey: { apiKey: 'sk-ant-test' },
      });
      expect.unreachable('should reject api_key on gateway fallback');
    } catch (err) {
      expect(err).toBeInstanceOf(RouteSelectionError);
      expect((err as RouteSelectionError).code).toBe('gateway_fallback_requires_subscription');
    }

    // Mismatched gateway provider fails closed.
    try {
      describeTurnRoute({
        stage: 'parity',
        provider: 'claude',
        gateway: {
          provider: 'codex',
          baseUrl: 'http://127.0.0.1:47104/ai-gateway/codex/v1',
          token: 'wat_1',
        },
      });
      expect.unreachable('should reject provider mismatch');
    } catch (err) {
      expect(err).toBeInstanceOf(RouteSelectionError);
      expect((err as RouteSelectionError).code).toBe('gateway_provider_mismatch');
    }
  });

  it('maps wire-protocol DiggerRoute into TurnRouteData and enforces stage (pilot default vs parity)', () => {
    // Omitted stage defaults to pilot: Claude gateway works, parity-only routes are rejected.
    expect(
      describeTurnRoute(
        turnRouteDataFromDiggerRoute({
          kind: 'gateway',
          name: 'Fusebox',
          baseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
          home: '/tmp/gw',
          credentialRef: 'ref-1',
        }),
      ),
    ).toMatchObject({ kind: 'claude-gateway', provider: 'claude', viaGateway: true });

    expect(() =>
      describeTurnRoute(
        turnRouteDataFromDiggerRoute({
          kind: 'chatgpt',
          profileDir: '/tmp/profile',
          authMode: 'chatgpt',
        }),
      ),
    ).toThrowError(RouteSelectionError);

    expect(() =>
      describeTurnRoute(
        turnRouteDataFromDiggerRoute({
          kind: 'api_key',
          provider: 'claude',
          apiKeyFile: '/tmp/key',
        }),
      ),
    ).toThrowError(RouteSelectionError);

    expect(() =>
      describeTurnRoute(
        turnRouteDataFromDiggerRoute({
          kind: 'local',
          baseUrl: 'http://10.100.0.20:11434/v1',
          model: 'llama3',
        }),
      ),
    ).toThrowError(RouteSelectionError);

    // With stage: 'parity', every route variant and cross-provider gateway fallback is allowed.
    expect(
      describeTurnRoute(
        turnRouteDataFromDiggerRoute({
          kind: 'gateway',
          stage: 'parity',
          provider: 'codex',
          name: 'Fusebox',
          gatewayKind: 'fusebox',
          baseUrl: 'http://127.0.0.1:47104/ai-gateway/codex/v1',
          home: '/tmp/gw-codex',
          credentialRef: 'ref-2',
        }),
      ),
    ).toMatchObject({ kind: 'chatgpt-gateway', provider: 'codex', viaGateway: true });

    expect(
      describeTurnRoute(
        turnRouteDataFromDiggerRoute({
          kind: 'chatgpt',
          stage: 'parity',
          profileDir: '/tmp/profile',
          authMode: 'chatgpt',
          gatewayFallback: { from: 'claude', code: 'gateway.unreachable', name: 'Fusebox' },
        }),
      ),
    ).toMatchObject({
      kind: 'chatgpt-subscription',
      provider: 'codex',
      viaGateway: false,
      fallbackFrom: 'claude',
    });

    expect(
      describeTurnRoute(
        turnRouteDataFromDiggerRoute({
          kind: 'api_key',
          stage: 'parity',
          provider: 'claude',
          apiKeyFile: '/tmp/key',
        }),
      ),
    ).toMatchObject({ kind: 'anthropic-api', provider: 'claude', viaGateway: false });

    expect(
      describeTurnRoute(
        turnRouteDataFromDiggerRoute({
          kind: 'api_key',
          stage: 'parity',
          provider: 'codex',
          apiKeyFile: '/tmp/key',
        }),
      ),
    ).toMatchObject({ kind: 'openai-responses', provider: 'codex', viaGateway: false });

    expect(
      describeTurnRoute(
        turnRouteDataFromDiggerRoute({
          kind: 'local',
          stage: 'parity',
          baseUrl: 'http://10.100.0.20:11434/v1',
          model: 'llama3',
        }),
      ),
    ).toMatchObject({ kind: 'chat-completions', provider: 'local', viaGateway: false });
  });
});
