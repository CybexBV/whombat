/** Shared flag and JSON-line protocol types between the 1Password pool and its worker process. */

/** The argument the pool starts the worker with; without it, importing the worker module serves nothing. */
export const ONEPASSWORD_WORKER_FLAG = '--whombat-onepassword-worker' as const;

/** What a request names. `probe` only loads the SDK (and so its WASM): the packaged layout's own check. */
export type OnePasswordCall =
  | { call: 'probe' }
  | { call: 'check'; token: string }
  | { call: 'overview'; token: string; vaultId: string }
  | { call: 'list'; token: string; vaultId: string }
  | { call: 'get'; token: string; vaultId: string; itemIds: string[] }
  | { call: 'create'; token: string; item: Record<string, unknown> }
  | { call: 'put'; token: string; item: Record<string, unknown> }
  | { call: 'archive'; token: string; vaultId: string; itemId: string };

export type OnePasswordRequest = OnePasswordCall & { id: number };

/**
 * Why a call failed: `limit` (1Password's “too many requests”), `auth` (the token was refused or expired),
 * `forbidden` (the token may not do this: a read-only token writing), `not_found`, `network` (1Password couldn't be
 * reached, or the address wasn't 1Password's), `invalid` (a request the worker couldn't read), `failed` (anything else,
 * a stale `put` among them).
 */
export type OnePasswordErrorKind =
  | 'limit'
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'network'
  | 'invalid'
  | 'failed';

export interface OnePasswordWorkerError {
  kind: OnePasswordErrorKind;
  /** The SDK's words with the token and every value of the request taken out, at most 300 characters. */
  message: string;
}

export type OnePasswordReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: OnePasswordWorkerError };

/** A `get`'s answer: the items read, the ids 1Password doesn't have, and those it couldn't read. */
export interface OnePasswordGetResult {
  items: unknown[];
  missing: string[];
  failed: string[];
}
