/**
 * The owner getting their Home box back on the phone (docs/decisions/home.md, joining by the six letters): the letters
 * on its screen and the recovery code they wrote down add this phone to the same owner, as a new way in. The owner's
 * other ways in stay. It runs only straight at the Home box on the home network, and it is never a join: the phone asks
 * only to recover (`as: 'recover'`), and anything but the owner's own `join_done` is a failure, never a fallback.
 *
 * The recovery code is a secret: it is held only in memory, handed to the letters channel after the Home box has
 * proved the letters back, and never kept, logged or put in a link.
 */
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  type DirectLettersTransport,
  type HomeError,
  homeAppErrorText,
  homeBoxAppWords,
  joinDirectly,
  type PairLetters,
  type PeerIdString,
} from '@whombat/client/home-box-app';
import type { Identity, InitiatorOptions } from '@whombat/secure-channel';
import { mobileTranslator } from '../i18n/translate';

/** How getting the Home box back went: on it as its owner again, or why not. */
export type OwnerRecoveryOutcome =
  | { ok: true; box: PeerIdString; fingerprint: string; home: string; person: string; you: string }
  | { ok: false; error: HomeError | null };

/** Recovers the owner straight at the Home box: the letters, then the recovery code, never an ordinary join. */
export async function recoverOwnerDirectly(input: {
  transport: DirectLettersTransport;
  letters: PairLetters;
  recoveryCode: string;
  identity: Identity;
  joiner: { kind: 'phone'; device: string };
  signal?: AbortSignal;
  crypto?: InitiatorOptions['crypto'];
}): Promise<OwnerRecoveryOutcome> {
  const outcome = await joinDirectly({
    transport: input.transport,
    letters: input.letters,
    // The Home box keeps the owner's own name; join_start needs one, so it carries the phone's.
    name: input.joiner.device,
    identity: input.identity,
    joiner: input.joiner,
    as: 'recover',
    recoveryCode: input.recoveryCode,
    ...(input.signal && { signal: input.signal }),
    ...(input.crypto && { crypto: input.crypto }),
  });
  if (outcome.ok === true) {
    // Only the owner comes back by recovering; anything else is no way in this phone should keep.
    if (outcome.role !== 'owner') return { ok: false, error: null };
    return {
      ok: true,
      box: outcome.box,
      fingerprint: outcome.fingerprint,
      home: outcome.home,
      person: outcome.person,
      you: outcome.you,
    };
  }
  // Recovering never waits for anyone's yes.
  if (outcome.ok === 'waiting') return { ok: false, error: null };
  return { ok: false, error: outcome.error };
}

/**
 * What the form forgets after a failed try: the letters once the Home box has used them (it shows new ones), the
 * recovery code once it reached the Home box and the try is over.
 */
export function ownerRecoveryForgets(error: HomeError | null): { letters: boolean; code: boolean } {
  switch (error?.code) {
    case 'unreachable':
      return { letters: false, code: false };
    case 'wrong_letters':
    case 'too_many_tries':
    case 'unsupported_version':
      return { letters: true, code: false };
    default:
      return { letters: true, code: true };
  }
}

/** What the form says when getting the Home box back didn't work: the remedy, in the person's words. */
export function ownerRecoveryProblemText(error: HomeError | null, locale: string): string {
  const { t } = mobileTranslator(locale);
  if (!error) return homeBoxAppWords(locale).errors.failed;
  switch (error.code) {
    case 'wrong_recovery_code':
      return t('homeRecover.wrongCode');
    case 'already_joined':
      return t('homeRecover.alreadyIn');
    case 'full':
      return t('homeRecover.full');
    default:
      return homeAppErrorText(new HomeBoxV2Error(error), { locale });
  }
}

/** Whether the chosen Home box can be got back: one with an owner, or an address typed in (nothing is known yet). */
export function ownerRecoveryTarget(
  found: { claimed: boolean; typed?: boolean } | null,
): 'none' | 'no_owner' | 'ready' {
  if (!found) return 'none';
  if (!found.typed && !found.claimed) return 'no_owner';
  return 'ready';
}

/** The words of the last screen once the owner is back. */
export function ownerRecoveredText(home: string, locale: string): { title: string; line: string } {
  const { t } = mobileTranslator(locale);
  return { title: t('homeRecover.done', { home }), line: t('homeRecover.doneLine') };
}
