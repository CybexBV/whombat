/**
 * Model transport chooser for Digger turns: selects the concrete `ModelTransport` from
 * `turn.start.route` via `chooseRouteTransport` (Claude subscription, Claude & ChatGPT AI gateway,
 * Anthropic & OpenAI API keys, ChatGPT subscription with `auth.lock`, and local Chat Completions
 * endpoints), keeps the development-only scripted fake when explicitly allowed outside production,
 * and fails closed with a plain-English refusal on any route it cannot run.
 */
import { join } from 'node:path';
import type { DiggerRoute, DiggerTurnStart, GatewayRefusalCode } from '@whombat/core';
import { CLAUDE_DEFAULT_MODEL } from './claude/index.js';
import { type ModelTransport, ModelTransportError } from './model/types.js';
import {
  chooseRouteTransport,
  RouteSelectionError,
  type TurnGatewayFallbackData,
  type TurnRouteData,
} from './routes/index.js';
import { createScriptedDevTransport } from './scripted.js';

export const DEFAULT_DIGGER_MODEL = CLAUDE_DEFAULT_MODEL;

export interface TransportChooserContext {
  readonly route: DiggerRoute;
  readonly start: DiggerTurnStart;
  readonly profileDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  /** True only on a development box when scripted stand-in turns are explicitly allowed (never production). */
  readonly allowScriptedFake: boolean;
  /** Optional HTTP fetch override forwarded to HTTP-based parity transports (tests). */
  readonly fetch?: typeof globalThis.fetch;
  /** Optional clock override forwarded to parity transports (tests). */
  readonly now?: () => number;
}

/**
 * Seam for overriding model transport selection in tests or custom hosts.
 * Returning `null` or `undefined` falls back to Digger's built-in route chooser.
 */
export type TransportChooser = (
  ctx: TransportChooserContext,
) => Promise<ModelTransport | null | undefined> | ModelTransport | null | undefined;

function mapGatewayFallback(
  raw: { from: 'claude' | 'codex'; code?: string; name?: string } | undefined,
): TurnGatewayFallbackData | undefined {
  if (!raw) return undefined;
  return {
    from: raw.from,
    ...(raw.code ? { code: raw.code as GatewayRefusalCode } : {}),
    ...(raw.name ? { name: raw.name } : {}),
  };
}

function routeSelectionToPlainError(err: RouteSelectionError): ModelTransportError {
  const detail = err.message.trim();
  const message = detail
    ? `Digger can’t run this turn’s AI route: ${detail}`
    : 'Digger can’t run this turn’s AI route. Check Settings → AI and try again.';
  return new ModelTransportError({
    message,
    code: 'request_rejected',
    retryable: false,
  });
}

function buildRouteData(ctx: TransportChooserContext): TurnRouteData | null {
  const { route, start, profileDir, env, fetch, now } = ctx;
  const common = {
    stage: 'parity' as const,
    ...(fetch ? { fetch } : {}),
    ...(now ? { now } : {}),
  };

  switch (route.kind) {
    case 'gateway': {
      const provider = route.provider ?? 'claude';
      return {
        ...common,
        provider,
        gateway: {
          provider,
          baseUrl: route.baseUrl,
          token: route.credentialRef,
          name: route.name,
          ...(route.gatewayKind ? { kind: route.gatewayKind } : {}),
        },
        ...(provider === 'claude' ? { claude: { env } } : {}),
      };
    }

    case 'own_plan': {
      const provider = route.provider ?? 'claude';
      const fallback = mapGatewayFallback(route.gatewayFallback);
      if (route.authMode === 'api_key') {
        const apiKeyFile = route.apiKeyFile?.trim() || join(route.credentialHome, 'api-key');
        return {
          ...common,
          provider,
          authMode: 'api_key',
          ...(fallback ? { gatewayFallback: fallback } : {}),
          apiKey: {
            apiKeyFile,
            ...(route.baseUrl ? { baseUrl: route.baseUrl } : {}),
            ...(start.resumeSessionId ? { promptCacheKey: start.resumeSessionId } : {}),
          },
        };
      }
      if (provider === 'codex') {
        return {
          ...common,
          provider: 'codex',
          authMode: route.authMode === 'access_token' ? 'access_token' : 'chatgpt',
          ...(fallback ? { gatewayFallback: fallback } : {}),
          chatgpt: {
            profileDir: route.credentialHome || profileDir,
            ...(route.baseUrl ? { baseUrl: route.baseUrl } : {}),
            fast: Boolean(start.fast),
            ...(start.resumeSessionId ? { sessionId: start.resumeSessionId } : {}),
          },
        };
      }
      return {
        ...common,
        provider: 'claude',
        authMode: 'subscription_cli',
        ...(fallback ? { gatewayFallback: fallback } : {}),
        claude: {
          claudeConfigDir: route.credentialHome,
          env,
        },
      };
    }

    case 'api_key': {
      return {
        ...common,
        provider: route.provider,
        authMode: 'api_key',
        apiKey: {
          apiKeyFile: route.apiKeyFile,
          ...(route.baseUrl ? { baseUrl: route.baseUrl } : {}),
          ...(start.resumeSessionId ? { promptCacheKey: start.resumeSessionId } : {}),
        },
      };
    }

    case 'chatgpt': {
      const fallback = mapGatewayFallback(route.gatewayFallback);
      return {
        ...common,
        provider: 'codex',
        authMode: route.authMode ?? 'chatgpt',
        ...(fallback ? { gatewayFallback: fallback } : {}),
        chatgpt: {
          profileDir: route.profileDir?.trim() || profileDir,
          ...(route.baseUrl ? { baseUrl: route.baseUrl } : {}),
          fast: Boolean(start.fast),
          ...(start.resumeSessionId ? { sessionId: start.resumeSessionId } : {}),
        },
      };
    }

    case 'local': {
      return {
        ...common,
        provider: 'local',
        localModel: {
          baseUrl: route.baseUrl,
          ...(route.apiKeyFile ? { apiKeyFile: route.apiKeyFile } : { apiKey: 'no-key-required' }),
        },
      };
    }

    case 'none':
      return null;

    default: {
      const unknownKind = (route as { kind?: unknown })?.kind;
      throw new ModelTransportError({
        message: `Digger can’t run this turn because the AI route "${String(unknownKind ?? 'unknown')}" isn’t supported.`,
        code: 'request_rejected',
        retryable: false,
      });
    }
  }
}

/** True when the turn's route uses a model family with native image input support. */
export function routeSupportsNativeVision(route: DiggerRoute): boolean {
  switch (route.kind) {
    case 'gateway':
    case 'own_plan':
    case 'api_key':
    case 'chatgpt':
    case 'none':
      return true;
    case 'local':
      return false;
    default:
      return false;
  }
}

/**
 * Resolves the `ModelTransport` for one `turn.start`. Throws `ModelTransportError` when no usable
 * route exists (failing closed on `route.kind === 'none'` outside development stand-in mode, and on
 * any unsupported or incomplete route configuration).
 */
export async function chooseModelTransport(
  ctx: TransportChooserContext,
  customChooser?: TransportChooser,
): Promise<ModelTransport> {
  if (customChooser) {
    const custom = await customChooser(ctx);
    if (custom) return custom;
  }

  const routeData = buildRouteData(ctx);
  if (!routeData) {
    const isProd = process.env.NODE_ENV === 'production' || ctx.env.NODE_ENV === 'production';
    if (ctx.allowScriptedFake && !isProd) {
      return createScriptedDevTransport();
    }
    throw new ModelTransportError({
      message: 'No AI account is signed in for this turn. Check Settings → AI, then try again.',
      code: 'logged_out',
      retryable: false,
      credentialState: 'auth_expired',
    });
  }

  try {
    return chooseRouteTransport(routeData).transport;
  } catch (err) {
    if (err instanceof ModelTransportError) throw err;
    if (err instanceof RouteSelectionError) throw routeSelectionToPlainError(err);
    throw new ModelTransportError({
      message: `Digger couldn’t set up the AI route for this turn: ${err instanceof Error ? err.message : String(err)}`,
      code: 'request_rejected',
      retryable: false,
    });
  }
}
