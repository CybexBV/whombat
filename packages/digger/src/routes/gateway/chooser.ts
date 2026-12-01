/**
 * Route chooser for Digger: selects and constructs the concrete `ModelTransport` from a turn's
 * route data (provider, AI gateway vs own login, API key, local model, and gateway fallback).
 *
 * Pilot boundary: a Digger pilot thread runs only Claude (own login or Claude gateway) and never
 * falls back from the gateway to another provider. At parity, gateway fallback decisions made by
 * the server (`apps/server/src/gateway/claim.ts`) are allowed and followed faithfully.
 */
import type {
  DiggerRoute,
  DiggerRouteStage,
  GatewayKind,
  GatewayProvider,
  GatewayRefusalCode,
} from '@whombat/core';
import {
  type ClaudeGatewayOptions,
  ClaudeModelTransport,
  type ClaudeSubscriptionOptions,
} from '../../claude/client.js';
import type { ModelTransport } from '../../model/types.js';
import { AnthropicApiModelTransport, type AnthropicApiTransportOptions } from '../anthropic/transport.js';
import {
  ChatCompletionsModelTransport,
  type ChatCompletionsTransportOptions,
} from '../chat-completions/transport.js';
import { ChatGptCodexModelTransport, type ChatGptCodexTransportOptions } from '../chatgpt/transport.js';
import {
  DEFAULT_OPENAI_BASE_URL,
  OpenAiResponsesModelTransport,
  type OpenAiResponsesTransportOptions,
} from '../openai/transport.js';
import { trimTrailingSlashes } from '../shared/transforms.js';
import { ChatGptGatewayModelTransport } from './transport.js';

export type { DiggerRouteStage };

export type TurnRouteProvider = 'claude' | 'codex' | 'local';

export type TurnRouteAuthMode = 'subscription_cli' | 'chatgpt' | 'access_token' | 'api_key';

export type ChosenRouteKind =
  | 'claude-subscription'
  | 'claude-gateway'
  | 'anthropic-api'
  | 'openai-responses'
  | 'chat-completions'
  | 'chatgpt-subscription'
  | 'chatgpt-gateway';

export type RouteSelectionErrorCode =
  | 'route_unsupported_in_pilot'
  | 'gateway_fallback_forbidden'
  | 'gateway_fallback_requires_subscription'
  | 'gateway_provider_mismatch'
  | 'route_config_missing';

export class RouteSelectionError extends Error {
  readonly code: RouteSelectionErrorCode;

  constructor(code: RouteSelectionErrorCode, message: string) {
    super(message);
    this.name = 'RouteSelectionError';
    this.code = code;
  }
}

export interface TurnGatewayRouteData {
  provider: GatewayProvider;
  /** Relay base URL (`http://127.0.0.1:47104/ai-gateway/claude` or `.../ai-gateway/codex/v1`). */
  baseUrl: string;
  /** Per-turn relay token or pod forwarder placeholder (`whombat-pod`). */
  token: string;
  /** Display name of the gateway (e.g. `'Fusebox'`). */
  name?: string;
  kind?: GatewayKind;
  /** Test-only override allowing non-standard loopback relay paths. */
  allowCustomPath?: boolean;
}

/**
 * Server-decided fallback metadata when the AI gateway could not take the turn
 * (`apps/server/src/gateway/claim.ts` `{ kind: 'fallback', provider, from, code, name }`).
 */
export interface TurnGatewayFallbackData {
  /** The gateway provider the turn originally targeted before falling back. */
  from: GatewayProvider;
  code?: GatewayRefusalCode;
  name?: string;
}

export interface TurnRouteData {
  /** Engine stage enforcing pilot boundary vs parity routes (default `'parity'`). */
  stage?: DiggerRouteStage;
  /** The turn's effective provider as decided by the server (after any server-side gateway fallback). */
  provider: TurnRouteProvider;
  /** Gateway route when the turn goes through the burrow's AI gateway (`DispatchContext.gateway`). */
  gateway?: TurnGatewayRouteData | null;
  /** Present when the server moved a gateway turn onto the person's own subscription. */
  gatewayFallback?: TurnGatewayFallbackData | null;
  /** Auth mode of the resolved credential (`TurnCredential.authMode`), omitted for gateway/local. */
  authMode?: TurnRouteAuthMode | null;
  /** Options for Claude Code (`ClaudeModelTransport`), subscription or gateway form. */
  claude?: Omit<ClaudeSubscriptionOptions, 'mode'> & Pick<ClaudeGatewayOptions, 'allowCustomGatewayPath'>;
  /** Options for Anthropic or OpenAI API-key routes. */
  apiKey?: Pick<
    AnthropicApiTransportOptions & OpenAiResponsesTransportOptions,
    | 'apiKey'
    | 'apiKeyFile'
    | 'baseUrl'
    | 'headers'
    | 'timeoutMs'
    | 'defaultMaxTokens'
    | 'thinkingBudgetTokens'
    | 'promptCacheKey'
    | 'serviceTier'
  >;
  /** Options for the ChatGPT subscription route (`chatgpt.com/backend-api/codex`). */
  chatgpt?: Omit<ChatGptCodexTransportOptions, 'fetch' | 'now'>;
  /** Options for a local or custom OpenAI-compatible Chat Completions endpoint. */
  localModel?: Omit<ChatCompletionsTransportOptions, 'fetch' | 'now'>;
  /** Optional `fetch` override forwarded to HTTP transports (tests). */
  fetch?: typeof globalThis.fetch;
  /** Optional clock override forwarded to HTTP transports (tests). */
  now?: () => number;
}

export interface ChosenRouteDescriptor {
  kind: ChosenRouteKind;
  provider: TurnRouteProvider;
  viaGateway: boolean;
  /** Non-null when this turn is running on a server-authorized gateway fallback. */
  fallbackFrom: GatewayProvider | null;
}

export interface ChosenRoute extends ChosenRouteDescriptor {
  transport: ModelTransport;
}

/**
 * Purely classifies which route a turn will use and enforces pilot boundary and gateway-fallback
 * invariants without instantiating any transport.
 */
export function describeTurnRoute(data: TurnRouteData): ChosenRouteDescriptor {
  const stage: DiggerRouteStage = data.stage ?? 'parity';
  const gateway = data.gateway ?? null;
  const fallback = data.gatewayFallback ?? null;

  if (gateway && gateway.provider !== data.provider) {
    throw new RouteSelectionError(
      'gateway_provider_mismatch',
      `Gateway route is configured for ${gateway.provider}, not ${data.provider}.`,
    );
  }

  // Pilot boundary: Claude only (own plan or Claude gateway), and never a cross-provider gateway fallback.
  if (stage === 'pilot') {
    if (fallback && fallback.from !== data.provider) {
      throw new RouteSelectionError(
        'gateway_fallback_forbidden',
        `A Whombat Engine pilot thread cannot fall back from ${fallback.from} gateway to ${data.provider}.`,
      );
    }
    if (data.provider !== 'claude') {
      throw new RouteSelectionError(
        'route_unsupported_in_pilot',
        `Provider "${data.provider}" is not available on Whombat Engine in pilot mode.`,
      );
    }
    if (!gateway && data.authMode === 'api_key') {
      throw new RouteSelectionError(
        'route_unsupported_in_pilot',
        'Anthropic API keys are not available on Whombat Engine in pilot mode.',
      );
    }
    if (gateway) {
      return {
        kind: 'claude-gateway',
        provider: 'claude',
        viaGateway: true,
        fallbackFrom: null,
      };
    }
    return {
      kind: 'claude-subscription',
      provider: 'claude',
      viaGateway: false,
      fallbackFrom: fallback ? fallback.from : null,
    };
  }

  // Parity mode: follows what the server decided at claim time.
  if (gateway) {
    return {
      kind: gateway.provider === 'claude' ? 'claude-gateway' : 'chatgpt-gateway',
      provider: gateway.provider,
      viaGateway: true,
      fallbackFrom: null,
    };
  }

  if (data.provider === 'local') {
    if (!data.localModel?.baseUrl?.trim()) {
      throw new RouteSelectionError('route_config_missing', 'Local model route requires localModel.baseUrl.');
    }
    return {
      kind: 'chat-completions',
      provider: 'local',
      viaGateway: false,
      fallbackFrom: null,
    };
  }

  if (data.authMode === 'api_key') {
    // A gateway fallback only ever uses a person's subscription, never a paid API key.
    if (fallback) {
      throw new RouteSelectionError(
        'gateway_fallback_requires_subscription',
        'A gateway fallback cannot run on an API key.',
      );
    }
    if (data.provider === 'claude') {
      return {
        kind: 'anthropic-api',
        provider: 'claude',
        viaGateway: false,
        fallbackFrom: null,
      };
    }
    const customBase = data.apiKey?.baseUrl?.trim();
    const isCustomEndpoint =
      Boolean(customBase) && trimTrailingSlashes(customBase as string) !== DEFAULT_OPENAI_BASE_URL;
    return {
      kind: isCustomEndpoint ? 'chat-completions' : 'openai-responses',
      provider: 'codex',
      viaGateway: false,
      fallbackFrom: null,
    };
  }

  if (data.provider === 'claude') {
    return {
      kind: 'claude-subscription',
      provider: 'claude',
      viaGateway: false,
      fallbackFrom: fallback ? fallback.from : null,
    };
  }

  // Provider is `codex` on own ChatGPT sign-in (or lent access token), including parity gateway fallback.
  if (!data.chatgpt?.profileDir?.trim()) {
    throw new RouteSelectionError(
      'route_config_missing',
      'ChatGPT subscription route requires chatgpt.profileDir.',
    );
  }
  return {
    kind: 'chatgpt-subscription',
    provider: 'codex',
    viaGateway: false,
    fallbackFrom: fallback ? fallback.from : null,
  };
}

/** Chooses and instantiates the `ModelTransport` matching `data`. */
export function chooseRouteTransport(data: TurnRouteData): ChosenRoute {
  const descriptor = describeTurnRoute(data);

  switch (descriptor.kind) {
    case 'claude-gateway': {
      const gw = data.gateway as TurnGatewayRouteData;
      const claude = data.claude ?? {};
      const transport = new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: gw.baseUrl,
        gatewayToken: gw.token,
        allowCustomGatewayPath: gw.allowCustomPath ?? claude.allowCustomGatewayPath,
        command: claude.command,
        env: claude.env,
        rawEnv: claude.rawEnv,
        timeoutMs: claude.timeoutMs,
        drainGraceMs: claude.drainGraceMs,
        maxConcurrent: claude.maxConcurrent,
        slotPool: claude.slotPool,
        excludeTools: claude.excludeTools,
        tmpRoot: claude.tmpRoot,
        workdir: claude.workdir,
        spare: claude.spare,
        sparePool: claude.sparePool,
        spareIdleMs: claude.spareIdleMs,
        onMetrics: claude.onMetrics,
      });
      return { ...descriptor, transport };
    }

    case 'claude-subscription': {
      const claude = data.claude ?? {};
      const transport = new ClaudeModelTransport({
        mode: 'subscription',
        ...claude,
      });
      return { ...descriptor, transport };
    }

    case 'chatgpt-gateway': {
      const gw = data.gateway as TurnGatewayRouteData;
      const transport = new ChatGptGatewayModelTransport({
        gatewayBaseUrl: gw.baseUrl,
        gatewayToken: gw.token,
        gatewayName: gw.name,
        allowCustomPath: gw.allowCustomPath,
        fetch: data.fetch,
        now: data.now,
      });
      return { ...descriptor, transport };
    }

    case 'anthropic-api': {
      const key = data.apiKey;
      if (!key?.apiKey?.trim() && !key?.apiKeyFile?.trim()) {
        throw new RouteSelectionError(
          'route_config_missing',
          'Anthropic API route requires apiKey.apiKey or apiKey.apiKeyFile.',
        );
      }
      const transport = new AnthropicApiModelTransport({
        apiKey: key.apiKey,
        apiKeyFile: key.apiKeyFile,
        baseUrl: key.baseUrl,
        headers: key.headers,
        defaultMaxTokens: key.defaultMaxTokens,
        thinkingBudgetTokens: key.thinkingBudgetTokens,
        timeoutMs: key.timeoutMs,
        fetch: data.fetch,
        now: data.now,
      });
      return { ...descriptor, transport };
    }

    case 'openai-responses': {
      const key = data.apiKey;
      if (!key?.apiKey?.trim() && !key?.apiKeyFile?.trim()) {
        throw new RouteSelectionError(
          'route_config_missing',
          'OpenAI API route requires apiKey.apiKey or apiKey.apiKeyFile.',
        );
      }
      const transport = new OpenAiResponsesModelTransport({
        apiKey: key.apiKey,
        apiKeyFile: key.apiKeyFile,
        baseUrl: key.baseUrl,
        headers: key.headers,
        promptCacheKey: key.promptCacheKey,
        serviceTier: key.serviceTier,
        timeoutMs: key.timeoutMs,
        fetch: data.fetch,
        now: data.now,
      });
      return { ...descriptor, transport };
    }

    case 'chat-completions': {
      if (data.provider === 'local') {
        const local = data.localModel as Omit<ChatCompletionsTransportOptions, 'fetch' | 'now'>;
        const transport = new ChatCompletionsModelTransport({
          ...local,
          fetch: data.fetch,
          now: data.now,
        });
        return { ...descriptor, transport };
      }
      const key = data.apiKey;
      if (!key?.baseUrl?.trim()) {
        throw new RouteSelectionError(
          'route_config_missing',
          'Custom OpenAI-compatible API route requires apiKey.baseUrl.',
        );
      }
      if (!key.apiKey?.trim() && !key.apiKeyFile?.trim()) {
        throw new RouteSelectionError(
          'route_config_missing',
          'Custom OpenAI-compatible API route requires apiKey.apiKey or apiKey.apiKeyFile.',
        );
      }
      const transport = new ChatCompletionsModelTransport({
        baseUrl: key.baseUrl,
        apiKey: key.apiKey,
        apiKeyFile: key.apiKeyFile,
        headers: key.headers,
        timeoutMs: key.timeoutMs,
        fetch: data.fetch,
        now: data.now,
      });
      return { ...descriptor, transport };
    }

    case 'chatgpt-subscription': {
      const chatgpt = data.chatgpt as Omit<ChatGptCodexTransportOptions, 'fetch' | 'now'>;
      const transport = new ChatGptCodexModelTransport({
        ...chatgpt,
        fetch: data.fetch,
        now: data.now,
      });
      return { ...descriptor, transport };
    }
  }
}

export interface DiggerRouteAdapterOptions {
  /** Extra Claude Code transport options (command path, workdir, slot pool, etc.). */
  claude?: TurnRouteData['claude'];
  /** Optional `fetch` override forwarded to HTTP transports (tests). */
  fetch?: typeof globalThis.fetch;
  /** Optional clock override forwarded to HTTP transports (tests). */
  now?: () => number;
}

/**
 * Converts a wire-protocol `DiggerRoute` from `turn.start.route` into `TurnRouteData` for `chooseRouteTransport`.
 * Defaults an omitted `stage` to `'pilot'` so older pilot-only callers stay inside the pilot boundary.
 */
export function turnRouteDataFromDiggerRoute(
  route: DiggerRoute,
  options: DiggerRouteAdapterOptions = {},
): TurnRouteData {
  const stage: DiggerRouteStage = route.stage ?? 'pilot';
  const shared = {
    stage,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.now ? { now: options.now } : {}),
  };

  switch (route.kind) {
    case 'gateway': {
      const provider: GatewayProvider = route.provider ?? 'claude';
      return {
        ...shared,
        provider,
        gateway: {
          provider,
          baseUrl: route.baseUrl,
          token: route.credentialRef,
          name: route.name,
          ...(route.gatewayKind ? { kind: route.gatewayKind } : {}),
        },
        ...(provider === 'claude'
          ? { claude: { ...(options.claude ?? {}), claudeConfigDir: route.home } }
          : {}),
      };
    }

    case 'own_plan': {
      const provider = route.provider ?? 'claude';
      return {
        ...shared,
        provider,
        authMode: route.authMode ?? 'subscription_cli',
        ...(route.gatewayFallback ? { gatewayFallback: route.gatewayFallback } : {}),
        ...(provider === 'claude'
          ? { claude: { ...(options.claude ?? {}), claudeConfigDir: route.credentialHome } }
          : {}),
      };
    }

    case 'chatgpt':
      return {
        ...shared,
        provider: 'codex',
        authMode: route.authMode ?? 'chatgpt',
        ...(route.gatewayFallback ? { gatewayFallback: route.gatewayFallback } : {}),
        chatgpt: { profileDir: route.profileDir },
      };

    case 'api_key':
      return {
        ...shared,
        provider: route.provider,
        authMode: 'api_key',
        apiKey: {
          apiKeyFile: route.apiKeyFile,
          ...(route.baseUrl ? { baseUrl: route.baseUrl } : {}),
        },
      };

    case 'local':
      return {
        ...shared,
        provider: 'local',
        localModel: {
          baseUrl: route.baseUrl,
          ...(route.apiKeyFile ? { apiKeyFile: route.apiKeyFile } : {}),
        },
      };

    case 'none':
      return {
        ...shared,
        provider: route.provider ?? 'claude',
        ...(options.claude ? { claude: options.claude } : {}),
      };
  }
}
