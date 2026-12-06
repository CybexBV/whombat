/**
 * The one shared request: what an app sends through Whombat's session request for Home, and what it gets back.
 *
 * Whombat reads a `HomeCall` loosely (any call name of the right shape, any input) and passes it on, so a Home box at a
 * newer minor can be asked what Whombat's box doesn't know yet; the answering side checks the call and its input. The
 * `HomeAnswer` names the answering side's version. An app checks an answer's `output` with `homeAnswerOutput`.
 */
import { z } from 'zod';
import { HOME_CALLS, type HomeCallName, type HomeCallOutput, isHomeCallName } from './calls.js';
import { Lang } from './common.js';
import { HomeError } from './errors.js';
import { HomeApiVersion } from './version.js';

/** A call's name: `area` or `area.action`, lower camel case. */
export const HOME_CALL_NAME_RE = /^[a-z][a-zA-Z]{0,31}(?:\.[a-z][a-zA-Z]{0,31}){0,2}$/;
export const HomeCallNameText = z.string().regex(HOME_CALL_NAME_RE);

export const HomeCall = z.object({
  /** The asking app's version of this definition. */
  api: HomeApiVersion,
  lang: Lang,
  call: HomeCallNameText,
  input: z.unknown(),
});
export type HomeCall = z.infer<typeof HomeCall>;

export const HomeAnswer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), api: HomeApiVersion, output: z.unknown() }),
  z.object({ ok: z.literal(false), api: HomeApiVersion, error: HomeError }),
]);
export type HomeAnswer = z.infer<typeof HomeAnswer>;

export type ReadCall =
  | { ok: true; call: HomeCallName; input: unknown }
  | { ok: false; error: Extract<HomeError, { code: 'unknown_call' | 'invalid_input' }> };

/** What the answering side does first: the call is one it has, at the asker's minor, and its input fits. */
export function readCall(call: string, input: unknown, askerMinor: number, ownMinor: number): ReadCall {
  if (!isHomeCallName(call) || HOME_CALLS[call].since > Math.min(askerMinor, ownMinor)) {
    return { ok: false, error: { code: 'unknown_call', call: call.slice(0, 64) } };
  }
  const parsed = HOME_CALLS[call].input.safeParse(input ?? {});
  if (!parsed.success) {
    const paths = parsed.error.issues.slice(0, 8).map((i) => i.path.join('.').slice(0, 120) || '(input)');
    return { ok: false, error: { code: 'invalid_input', paths } };
  }
  return { ok: true, call, input: parsed.data };
}

/** An answer's output, checked against the call's own schema; throws when it doesn't fit. */
export function homeAnswerOutput<N extends HomeCallName>(call: N, output: unknown): HomeCallOutput<N> {
  return HOME_CALLS[call].output.parse(output) as HomeCallOutput<N>;
}
