/**
 * A second factor's challenge handed back to the form (connection-signin.md): sealed with what it belongs to and an
 * expiry, and opened only for the same entry, address and account.
 */
import type { Services } from '../services';
import { openJson, sealJson } from './crypto';

/** The AAD a handed-back challenge is sealed under. */
const CHALLENGE_AAD = 'provision-challenge';
/** How long a handed-back challenge opens (UniFi's own lasts about as long). */
export const CHALLENGE_TTL_MS = 10 * 60_000;
/** A sealed challenge longer than this isn't handed back (the contract's bound): the next try starts fresh. */
const CHALLENGE_SEALED_MAX = 4096;

/** What a challenge belongs to: the entry, the base URL's origin and the account, lowercased. */
export interface ChallengeBinding {
  entryId: string;
  baseUrl: string;
  account: string;
}

interface SealedChallenge {
  entryId: string;
  origin: string;
  account: string;
  value: string;
  expiresAt: number;
}

function originOrNull(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The challenge a provisioner handed back, sealed for the form (custody `sealJson`, AAD `provision-challenge`) with
 * what it belongs to and an expiry of 10 minutes; null when there is none or it is too long to hand back. Useless
 * without the password, and never the password.
 */
export function sealChallenge(
  services: Pick<Services, 'custody' | 'clock'>,
  bound: ChallengeBinding,
  value: string | null,
): string | null {
  const origin = originOrNull(bound.baseUrl);
  if (!value || !origin) return null;
  const sealed = sealJson(services.custody, CHALLENGE_AAD, {
    entryId: bound.entryId,
    origin,
    account: bound.account.trim().toLowerCase(),
    value,
    expiresAt: services.clock().getTime() + CHALLENGE_TTL_MS,
  } satisfies SealedChallenge);
  return sealed.length <= CHALLENGE_SEALED_MAX ? sealed : null;
}

/**
 * The challenge the form sent back, opened: null when there is none, it doesn't open, it belongs to another
 * entry, address or account, or it expired. The sign-in then starts fresh, as before.
 */
export function openChallenge(
  services: Pick<Services, 'custody' | 'clock'>,
  bound: ChallengeBinding,
  sealed: string | null | undefined,
): string | null {
  if (!sealed) return null;
  let opened: Partial<SealedChallenge>;
  try {
    opened = openJson<Partial<SealedChallenge>>(services.custody, CHALLENGE_AAD, sealed);
  } catch {
    return null;
  }
  if (
    opened.entryId !== bound.entryId ||
    opened.origin !== originOrNull(bound.baseUrl) ||
    opened.account !== bound.account.trim().toLowerCase() ||
    typeof opened.expiresAt !== 'number' ||
    opened.expiresAt <= services.clock().getTime() ||
    typeof opened.value !== 'string' ||
    !opened.value
  )
    return null;
  return opened.value;
}
