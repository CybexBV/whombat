/**
 * What Finance's log lines say of an error: its kind and code, never its message. A parser's or a check's message can
 * quote what it read (an amount, a name, an invoice number, a line of a bank file), and the box's log is no place for
 * the owner's books.
 */
import { ApiError } from '../lib/errors';

export interface LoggedError {
  /** The error's class (`ApiError`, `TypeError`, …). */
  name: string;
  /** Its code: Finance's own (`details.code`), else the API's, else a system or database code (`ENOENT`, `23505`). */
  code: string | null;
}

const short = (value: unknown): string | null =>
  typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 60) : null;

export function loggedError(err: unknown): LoggedError {
  if (err instanceof ApiError) {
    const details = err.extra.details;
    const own =
      details && typeof details === 'object' && !Array.isArray(details) ? short(details.code) : null;
    return { name: err.name, code: own ?? err.code };
  }
  if (err instanceof Error) return { name: err.name, code: short((err as { code?: unknown }).code) };
  return { name: typeof err, code: null };
}
