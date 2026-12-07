/**
 * Helpers for stored-only token connections that re-run their password/code provisioner on `connections.setSecret`
 * (T3 Code’s pairing code, Picnic’s email + password + SMS code) instead of pasting a replacement token.
 */
import type { CatalogEntry } from '@whombat/core';
import { connectionFieldError } from './errors';
import { provisionerFor } from './provision/index';
import type { Provisioner } from './provision/types';
import type { CatalogConnectionRow } from './types';

export type TokenSignIn = Extract<CatalogEntry['signIn'][number], { kind: 'token' }>;

export interface StoredSignInAgain {
  secretLabel: string | undefined;
  accountLabel: string | null;
  fixedAccount: string | null;
  tokenMethod: TokenSignIn;
  provisioner: Provisioner;
}

/**
 * What to do when sign in once didn't work out: make a token by hand, or, where the token is only ever a sign-in's
 * result, try again with a new pairing code (when named) or simply try again.
 */
export function wayOutOf(tokenMethod: TokenSignIn, secretLabel: string | undefined): string {
  if (!tokenMethod.storedOnly) return 'Try again, or make a token instead.';
  return secretLabel ? `Try again with a new ${secretLabel.toLowerCase()}.` : 'Try again.';
}

/**
 * How a connection kept as a token signs in again when that token was only ever a sign-in's result: the entry's
 * password sign-in whose stored token sign-in is `storedOnly`, and its provisioner. Null for every other entry.
 */
export function signInAgainOf(entry: CatalogEntry): StoredSignInAgain | null {
  const method = entry.signIn.find((m) => m.kind === 'password');
  if (method?.kind !== 'password') return null;
  const tokenMethod = entry.signIn.filter((m) => m.kind === 'token')[method.tokenMethod];
  if (tokenMethod?.kind !== 'token' || !tokenMethod.storedOnly) return null;
  const provisioner = provisionerFor(entry.id);
  if (!provisioner) return null;
  return {
    secretLabel: method.secret?.label,
    accountLabel: method.account?.label ?? null,
    fixedAccount: method.account?.fixed ?? null,
    tokenMethod,
    provisioner,
  };
}

/** Validates and resolves the account and secret for a stored-only Sign in again request. */
export function resolveSignInAgainInputs(
  how: StoredSignInAgain,
  row: Pick<CatalogConnectionRow, 'externalName'>,
  secret: string,
  accountInput?: string,
): { account: string; secret: string } {
  const account = how.accountLabel
    ? (how.fixedAccount ?? accountInput?.trim() ?? row.externalName?.trim() ?? '')
    : '';
  const fieldProblems: Record<string, string> = {};
  if (how.accountLabel && !account) fieldProblems.account = `${how.accountLabel} is needed.`;
  if (!secret.trim()) fieldProblems.secret = `Enter the ${(how.secretLabel ?? 'password').toLowerCase()}.`;
  if (Object.keys(fieldProblems).length)
    throw connectionFieldError(fieldProblems, Object.values(fieldProblems)[0] as string);
  return { account, secret };
}
