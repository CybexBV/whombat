/**
 * Phase 0 skeleton runner: answers every turn with a short plain-English fixed reply, issues and resumes
 * `digger:<uuid>` sessions in warm memory, honours cancel and acknowledges follow-up steers.
 */

import type { DiggerTurnStart } from '@whombat/core';
import { formatDiggerSessionId, isDiggerSessionId } from '@whombat/core';
import type { TurnContext, TurnResult, TurnRunner } from './runner';

/** Short plain-English reply posted while Digger is in its Phase 0 skeleton stage. */
export const DIGGER_SKELETON_REPLY =
  'Whombat Engine is switched on for this chat, but it can’t do anything yet.';

export interface SkeletonTurnRunnerOptions {
  /** Override the fixed reply text (tests). */
  reply?: string;
  /** Optional delay before answering so tests can exercise cancel and steer cleanly (default 0). */
  delayMs?: number;
  now?: () => number;
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class SkeletonTurnRunner implements TurnRunner {
  readonly #reply: string;
  readonly #delayMs: number;
  readonly #now: () => number;

  constructor(options: SkeletonTurnRunnerOptions = {}) {
    this.#reply = options.reply ?? DIGGER_SKELETON_REPLY;
    this.#delayMs = options.delayMs ?? 0;
    this.#now = options.now ?? Date.now;
  }

  async run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
    ctx.emit({ type: 'timing', phase: 'turn_start', atMs: this.#now() });
    if (ctx.signal.aborted) return { stopReason: 'cancelled' };

    let sessionId: string;
    const warm =
      start.resumeSessionId && isDiggerSessionId(start.resumeSessionId)
        ? ctx.sessions.get(start.resumeSessionId)
        : undefined;
    if (warm && !ctx.sessions.isForgotten(warm.id)) {
      warm.turns += 1;
      warm.updatedAt = this.#now();
      sessionId = formatDiggerSessionId(warm.id);
    } else {
      const created = ctx.sessions.create();
      created.session.turns = 1;
      sessionId = created.sessionId;
    }

    ctx.emit({ type: 'session', sessionId });

    const unsubSteer = ctx.onSteer((steer) => {
      if (!ctx.signal.aborted) ctx.steered(steer.id);
    });

    try {
      if (this.#delayMs > 0) {
        ctx.emit({ type: 'thinking' });
        const completed = await waitAbortable(this.#delayMs, ctx.signal);
        if (!completed || ctx.signal.aborted) return { stopReason: 'cancelled' };
      }
      if (ctx.signal.aborted) return { stopReason: 'cancelled' };

      ctx.emit({ type: 'timing', phase: 'first_text', atMs: this.#now() });
      ctx.emit({ type: 'text_delta', text: this.#reply });
      ctx.emit({
        type: 'final',
        text: this.#reply,
        usage: { inputTokens: 0, outputTokens: 0 },
      });
      ctx.emit({ type: 'timing', phase: 'final', atMs: this.#now() });
      return { stopReason: 'end_turn' };
    } finally {
      unsubSteer();
    }
  }
}
