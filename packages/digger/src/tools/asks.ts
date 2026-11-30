/**
 * Per-turn keyed asks (`web.browse`, `browser.use`).
 *
 * Raises an ask through the turn's transport callback (which carries `turn.ask` / `turn.ask_answer`
 * over the pod socket), aborts promptly when the turn stops, fails closed when nobody can answer or
 * the ask fails, and remembers answers for the remainder of the turn when the person said so.
 */
import { randomBytes } from 'node:crypto';
import { NOBODY_ASKED, NOT_ASKED } from './policy';
import type { ToolAsk, ToolAskAnswer, ToolAskKeyId } from './types';

const DETAIL_MAX = 300;

export type RaiseAsk = (ask: ToolAsk, signal: AbortSignal) => Promise<ToolAskAnswer>;

export interface TurnAskerOptions {
  /** Optional upper bound in milliseconds for waiting on a keyed ask before failing closed. */
  timeoutMs?: number;
  /** Optional injectable timer wait used for deterministic timeout tests. */
  waitTimeout?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface TurnAsker {
  /** Asks the person (or returns a remembered answer for this turn). Never throws. */
  ask(ask: ToolAsk, signal: AbortSignal): Promise<ToolAskAnswer>;
  /** Returns the remembered answer for a key (or key+tool) in this turn, if any. */
  remembered(keyId: ToolAskKeyId, tool?: string): ToolAskAnswer | undefined;
  /** Clears remembered answers for this turn. */
  clear(): void;
}

function keyScopeKey(keyId: ToolAskKeyId): string {
  return `key:${keyId}`;
}

function toolScopeKey(keyId: ToolAskKeyId, tool: string): string {
  return `tool:${keyId}:${tool}`;
}

function normalizeDetail(detail: string): string {
  return detail.replace(/\s+/g, ' ').trim().slice(0, DETAIL_MAX);
}

/**
 * Creates a per-turn keyed-ask coordinator. Keep one instance per turn so remembered answers
 * stay scoped strictly to that turn and never leak across turns.
 */
export function createTurnAsker(raiseAsk?: RaiseAsk, options: TurnAskerOptions = {}): TurnAsker {
  const rememberedAnswers = new Map<string, ToolAskAnswer>();
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : null;
  const waitTimeout = options.waitTimeout;

  const lookup = (keyId: ToolAskKeyId, tool?: string): ToolAskAnswer | undefined => {
    if (tool) {
      const byTool = rememberedAnswers.get(toolScopeKey(keyId, tool));
      if (byTool) return { ...byTool };
    }
    const byKey = rememberedAnswers.get(keyScopeKey(keyId));
    return byKey ? { ...byKey } : undefined;
  };

  return {
    remembered(keyId, tool) {
      return lookup(keyId, tool);
    },

    clear() {
      rememberedAnswers.clear();
    },

    async ask(rawAsk, signal) {
      if (signal.aborted) {
        return { allow: false, reason: 'the turn stopped' };
      }

      const cached = lookup(rawAsk.keyId, rawAsk.tool);
      if (cached) {
        return cached;
      }

      if (!raiseAsk) {
        return {
          allow: false,
          reason: 'nobody can be asked in this turn',
          message: NOBODY_ASKED,
        };
      }

      const normalizedAsk: ToolAsk = {
        keyId: rawAsk.keyId,
        tool: rawAsk.tool,
        detail: normalizeDetail(rawAsk.detail ?? ''),
        id: rawAsk.id || randomBytes(16).toString('hex'),
      };

      // Race the underlying transport against `signal` (and optional `timeoutMs`) so Stop and ask
      // timeouts always unblock promptly and fail closed.
      const askAbort = new AbortController();
      let onAbort: (() => void) | null = null;
      const aborted = new Promise<ToolAskAnswer>((resolve) => {
        onAbort = () => {
          askAbort.abort();
          resolve({ allow: false, reason: 'the turn stopped' });
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });

      let timer: ReturnType<typeof setTimeout> | null = null;
      const timedOut: Promise<ToolAskAnswer> | null =
        timeoutMs === null
          ? null
          : waitTimeout
            ? waitTimeout(timeoutMs, askAbort.signal).then(
                () => {
                  askAbort.abort();
                  return {
                    allow: false,
                    reason: 'nobody answered in time',
                    message: NOT_ASKED,
                  };
                },
                () => new Promise<ToolAskAnswer>(() => {}),
              )
            : new Promise<ToolAskAnswer>((resolve) => {
                timer = setTimeout(() => {
                  askAbort.abort();
                  resolve({
                    allow: false,
                    reason: 'nobody answered in time',
                    message: NOT_ASKED,
                  });
                }, timeoutMs);
                timer.unref?.();
              });

      const pending = (async (): Promise<ToolAskAnswer> => {
        try {
          const answer = await raiseAsk(normalizedAsk, askAbort.signal);
          if (signal.aborted) {
            return { allow: false, reason: 'the turn stopped' };
          }
          if (!answer || typeof answer.allow !== 'boolean') {
            return {
              allow: false,
              reason: 'invalid answer to keyed ask',
              message: NOT_ASKED,
            };
          }
          return answer;
        } catch (err) {
          if (signal.aborted) {
            return { allow: false, reason: 'the turn stopped' };
          }
          const detail = err instanceof Error ? err.message : String(err);
          return {
            allow: false,
            reason: `the ask failed: ${detail}`,
            message: NOT_ASKED,
          };
        }
      })();

      let answer: ToolAskAnswer;
      try {
        answer = await Promise.race(timedOut ? [pending, aborted, timedOut] : [pending, aborted]);
      } finally {
        if (timer) clearTimeout(timer);
        if (onAbort) signal.removeEventListener('abort', onAbort);
        if (!askAbort.signal.aborted) askAbort.abort();
      }

      if (signal.aborted) {
        return { allow: false, reason: 'the turn stopped' };
      }

      if (answer.remember) {
        const cacheKey =
          answer.rememberScope === 'tool'
            ? toolScopeKey(normalizedAsk.keyId, normalizedAsk.tool)
            : keyScopeKey(normalizedAsk.keyId);
        rememberedAnswers.set(cacheKey, { ...answer });
      }

      return answer;
    },
  };
}
