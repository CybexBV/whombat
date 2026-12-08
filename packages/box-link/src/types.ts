/**
 * Minimal logger and manager error predicates shared across `@whombat/box-link`.
 * Compatible with Pino / Whombat's `Logger` and lightweight loggers in Whombat Home.
 */

export interface BoxLinkLogger {
  info(objOrMsg: object | string, msg?: string): void;
  warn(objOrMsg: object | string, msg?: string): void;
  debug(objOrMsg: object | string, msg?: string): void;
}

/** A silent logger for tests or callers without structured logging. */
export const silentBoxLinkLogger: BoxLinkLogger = {
  info() {},
  warn() {},
  debug() {},
};

/**
 * Structural check for manager socket errors that mean the manager or control behind it is temporarily unreachable
 * (socket missing/refused or HTTP 5xx). Matches `ManagerCallError` from Whombat's server and equivalent errors in
 * other box runtimes without coupling to a single class instance.
 */
export function isManagerUnreachableError(err: unknown): boolean {
  if (!(err instanceof Error) || err.name !== 'ManagerCallError') return false;
  const e = err as Error & { code?: unknown; status?: unknown };
  return e.code === 'unreachable' || (typeof e.status === 'number' && e.status >= 500);
}
