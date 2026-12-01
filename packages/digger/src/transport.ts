/**
 * Model transport chooser for Digger turns: translates `turn.start.route` via
 * `turnRouteDataFromDiggerRoute` and constructs the concrete `ModelTransport` through
 * `chooseRouteTransport` (Claude subscription, Claude & ChatGPT AI gateway, Anthropic & OpenAI API
 * keys, ChatGPT subscription with `auth.lock`, and local Chat Completions endpoints), keeps the
 * development-only scripted fake when explicitly allowed outside production, and fails closed with
 * a plain-English refusal on any unknown or disallowed route.
 */
import { join } from 'node:path';
import type { DiggerRoute, DiggerTurnStart } from '@whombat/core';
import { CLAUDE_DEFAULT_MODEL, type ClaudeSparePool } from './claude/index.js';
import { type ModelTransport, ModelTransportError } from './model/types.js';
import {
  chooseRouteTransport,
  RouteSelectionError,
  type TurnRouteData,
  turnRouteDataFromDiggerRoute,
} from './routes/index.js';
import { createScriptedDevTransport } from './scripted.js';

/** The model the development stand-in (a route of kind `none`) takes when the turn names none. */
export const DEFAULT_DIGGER_MODEL = 'sonnet';

/**
 * The turn error's code when the turn names no model and its route can't pick one itself (API keys, ChatGPT, the AI
 * gateway's ChatGPT form): the provider would refuse any name Digger made up, so the turn ends before calling it.
 */
export const MODEL_NOT_NAMED_ERROR_CODE = 'model_not_named';

/** True when the route runs on Claude Code: the owner's own Claude plan or the AI gateway's Claude form. */
export function routeRunsClaudeCode(route: DiggerRoute): boolean {
  switch (route.kind) {
    case 'gateway':
      return (route.provider ?? 'claude') === 'claude';
    case 'own_plan':
      return (route.provider ?? 'claude') === 'claude' && route.authMode !== 'api_key';
    default:
      return false;
  }
}

/**
 * The model a turn runs on when it names none: the account's own default on Claude Code (`--model default`, as Hermes
 * sends it), the local route's configured model, the development stand-in's `DEFAULT_DIGGER_MODEL`; null for a route
 * that must be told which model to use (API keys, ChatGPT, the AI gateway's ChatGPT form), since those providers have
 * no default of their own and refuse a Claude alias.
 */
export function defaultModelForRoute(route: DiggerRoute): string | null {
  if (routeRunsClaudeCode(route)) return CLAUDE_DEFAULT_MODEL;
  if (route.kind === 'local') return route.model.trim() || null;
  if (route.kind === 'none') return DEFAULT_DIGGER_MODEL;
  return null;
}

export interface TransportChooserContext {
  readonly route: DiggerRoute;
  readonly start: DiggerTurnStart;
  readonly profileDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  /** True only on a development box when scripted stand-in turns are explicitly allowed (never production). */
  readonly allowScriptedFake: boolean;
  /** Whether Claude routes may use a prewarmed spare process (defaults to enabled unless disabled by env). */
  readonly claudeSpare?: boolean;
  /** Pod/engine-scoped spare pool for same-profile owner Claude turns (never shared across profiles). */
  readonly claudeSparePool?: ClaudeSparePool;
  /** Optional idle timeout override for an instance-owned Claude spare. */
  readonly claudeSpareIdleMs?: number;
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

function routeSelectionToPlainError(err: RouteSelectionError): ModelTransportError {
  const detail = err.message.trim();
  const message = detail
    ? `Whombat Engine can’t run this turn’s AI route: ${detail}`
    : 'Whombat Engine can’t run this turn’s AI route. Check Settings → AI and try again.';
  return new ModelTransportError({
    message,
    code: 'request_rejected',
    retryable: false,
  });
}

function enrichRouteData(base: TurnRouteData, ctx: TransportChooserContext): TurnRouteData {
  const { route, start, profileDir } = ctx;
  const sessionId = start.resumeSessionId ?? undefined;
  let result: TurnRouteData = base;

  if (result.chatgpt) {
    result = {
      ...result,
      chatgpt: {
        ...result.chatgpt,
        profileDir: result.chatgpt.profileDir.trim() || profileDir,
        fast: Boolean(start.fast),
        ...(sessionId ? { sessionId } : {}),
      },
    };
  }

  if (result.apiKey && sessionId && !result.apiKey.promptCacheKey) {
    result = {
      ...result,
      apiKey: {
        ...result.apiKey,
        promptCacheKey: sessionId,
      },
    };
  }

  if (route.kind === 'own_plan' && result.stage === 'parity') {
    if (route.authMode === 'api_key' && !result.apiKey) {
      result = {
        ...result,
        apiKey: {
          apiKeyFile: join(route.credentialHome, 'api-key'),
          ...(sessionId ? { promptCacheKey: sessionId } : {}),
        },
      };
    } else if (route.provider === 'codex' && route.authMode !== 'api_key' && !result.chatgpt) {
      result = {
        ...result,
        chatgpt: {
          profileDir: route.credentialHome || profileDir,
          fast: Boolean(start.fast),
          ...(sessionId ? { sessionId } : {}),
        },
      };
    }
  }

  return result;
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
 * any unknown, pilot-disallowed, or incomplete route configuration).
 */
export async function chooseModelTransport(
  ctx: TransportChooserContext,
  customChooser?: TransportChooser,
): Promise<ModelTransport> {
  if (customChooser) {
    const custom = await customChooser(ctx);
    if (custom) return custom;
  }

  const { route, env, fetch, now } = ctx;

  switch (route.kind) {
    case 'none': {
      const isProd = process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production';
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

    case 'gateway':
    case 'own_plan':
    case 'chatgpt':
    case 'api_key':
    case 'local': {
      const base = turnRouteDataFromDiggerRoute(route, {
        claude: {
          env,
          ...(ctx.claudeSpare !== undefined ? { spare: ctx.claudeSpare } : {}),
          ...(ctx.claudeSparePool ? { sparePool: ctx.claudeSparePool } : {}),
          ...(ctx.claudeSpareIdleMs !== undefined ? { spareIdleMs: ctx.claudeSpareIdleMs } : {}),
        },
        ...(fetch ? { fetch } : {}),
        ...(now ? { now } : {}),
      });
      const routeData = enrichRouteData(base, ctx);
      try {
        return chooseRouteTransport(routeData).transport;
      } catch (err) {
        if (err instanceof ModelTransportError) throw err;
        if (err instanceof RouteSelectionError) throw routeSelectionToPlainError(err);
        throw new ModelTransportError({
          message: `Whombat Engine couldn’t set up the AI route for this turn: ${err instanceof Error ? err.message : String(err)}`,
          code: 'request_rejected',
          retryable: false,
        });
      }
    }

    default: {
      const unknownKind = (route as { kind?: unknown })?.kind;
      throw new ModelTransportError({
        message: `Whombat Engine can’t run this turn because the AI route "${String(unknownKind ?? 'unknown')}" isn’t supported.`,
        code: 'request_rejected',
        retryable: false,
      });
    }
  }
}
