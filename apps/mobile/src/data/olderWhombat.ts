/**
 * A Whombat from before an operation the phone asks for: the box answers `unknown_op`, and the person is told to
 * update it rather than shown a failure they can't fix. Pure.
 */
import { ApiError, problemText, problemWords } from '@whombat/client';

/**
 * What a toast says when an action didn't go through: a Whombat from before it (`unknown_op`) needs an update;
 * otherwise the server's own words or the usual sentence.
 */
export function olderWhombatProblem(error: unknown, locale?: string): string {
  if (olderWhombat(error)) return problemWords(locale).whombatUpdate;
  return problemText(error, undefined, locale);
}

/** The box answered that it has no such operation: a Whombat from before it, which needs an update. */
export function olderWhombat(error: unknown): boolean {
  return bodyCode(error) === 'unknown_op';
}

/** The error code the box answered with: `unknown_op` isn't in the contract's list, so `ApiError.code` says `unknown`. */
function bodyCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const code = (error.body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === 'string' ? code : error.code;
}
