/**
 * Model transport chooser for Digger turns: selects Claude Code (personal plan or AI gateway)
 * from `turn.start.route`, falls back to the development-only scripted fake when explicitly allowed
 * outside production, and exposes a chooser seam so additional routes plug in without changing
 * `DiggerTurnRunner`.
 */
import type { DiggerRoute, DiggerTurnStart } from '@whombat/core';
import { CLAUDE_DEFAULT_MODEL, ClaudeModelTransport } from './claude/index.js';
import { type ModelTransport, ModelTransportError } from './model/types.js';
import { createScriptedDevTransport } from './scripted.js';

export const DEFAULT_DIGGER_MODEL = CLAUDE_DEFAULT_MODEL;

export interface TransportChooserContext {
  readonly route: DiggerRoute;
  readonly start: DiggerTurnStart;
  readonly profileDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  /** True only on a development box when scripted stand-in turns are explicitly allowed (never production). */
  readonly allowScriptedFake: boolean;
}

/**
 * Seam for routing additional model providers (for example API keys, ChatGPT, or local models).
 * Returning `null` or `undefined` falls back to Digger's built-in Claude pilot chooser.
 */
export type TransportChooser = (
  ctx: TransportChooserContext,
) => Promise<ModelTransport | null | undefined> | ModelTransport | null | undefined;

/**
 * Resolves the `ModelTransport` for one `turn.start`. Throws `ModelTransportError` when no usable
 * route exists (failing closed on `route.kind === 'none'` outside development stand-in mode).
 */
export async function chooseModelTransport(
  ctx: TransportChooserContext,
  customChooser?: TransportChooser,
): Promise<ModelTransport> {
  if (customChooser) {
    const custom = await customChooser(ctx);
    if (custom) return custom;
  }

  const { route, env } = ctx;
  switch (route.kind) {
    case 'own_plan': {
      if (route.authMode === 'api_key') {
        throw new ModelTransportError({
          message:
            'API-key Claude routes are not enabled on Digger yet. Switch back to Hermes or use your Claude sign-in.',
          code: 'request_rejected',
          retryable: false,
        });
      }
      return new ClaudeModelTransport({
        mode: 'subscription',
        claudeConfigDir: route.credentialHome,
        env,
      });
    }

    case 'gateway': {
      return new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: route.baseUrl,
        gatewayToken: route.credentialRef,
        env,
      });
    }

    case 'none': {
      const isProd = process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production';
      if (ctx.allowScriptedFake && !isProd) {
        return createScriptedDevTransport();
      }
      throw new ModelTransportError({
        message: 'Claude isn’t signed in on this Whombat yet. Sign in under Settings → AI, then try again.',
        code: 'logged_out',
        retryable: false,
        credentialState: 'auth_expired',
      });
    }

    default:
      // Routes the engine can't run yet fail closed; the server only sends them once parity is on.
      throw new ModelTransportError({
        message:
          'Digger can’t use this AI sign-in yet. Switch this chat back to Hermes, or use your Claude sign-in.',
        code: 'request_rejected',
        retryable: false,
      });
  }
}
