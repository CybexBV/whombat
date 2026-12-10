import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { PERSONAL_PASSKEY_WORDS } from '../i18n/messages/personalPasskey';
import { PasskeyCancelled, PasskeyError, passkeyErrorOf, passkeyErrorText } from './passkeys';

/**
 * The person picked an existing passkey, and neither this device nor control has its list (a Whombat without Link, or
 * a passkey from another service): there is no owner key to sign a newer list with.
 */
export class PersonalPasskeyListMissing extends Error {
  override name = 'PersonalPasskeyListMissing';
}

/** Your passkey's words in a locale (English when none is given). */
export function personalPasskeyWords(locale?: string | null) {
  const w = clientTree(locale, PERSONAL_PASSKEY_WORDS);
  return {
    ...w,
    done: {
      ...w.done,
      opened: (count: number) => w.done.opened(count, { count }),
      pending: (names: readonly string[]) => interpolate(w.done.pending, { names: names.join(', ') }),
    },
  };
}

/** What a failure of these flows says; null when the person dismissed the prompt (said nowhere). */
export function personalPasskeyProblem(error: unknown, locale?: string | null): string | null {
  const w = clientTree(locale, PERSONAL_PASSKEY_WORDS).errors;
  if (error instanceof PasskeyCancelled) return null;
  if (error instanceof PersonalPasskeyListMissing) return w.noList;
  const code = passkeyErrorOf(error);
  if (code === 'unsupported') return w.unsupported;
  if (code === 'unreachable') return w.offline;
  if (code === 'failed') return w.failed;
  return passkeyErrorText(error, locale) ?? w.failed;
}

/**
 * Your passkey can't sign in on this device yet, before any Whombat saw a touch: the platform can't use it (its
 * association with `whombat.app` not there yet), an older control has no sign-in for it, or control keeps no list of the
 * one picked. The account's older passkey is the way on, as when none was picked.
 */
export class PersonalPasskeyUnusable extends Error {
  override name = 'PersonalPasskeyUnusable';
}

/**
 * Whether a failure means the person has no passkey of theirs to use here: then making one (on a page) or the
 * account's older passkey (on a phone) is the way on.
 */
export function personalPasskeyNoneHere(error: unknown): boolean {
  return (
    error instanceof PasskeyCancelled ||
    error instanceof PersonalPasskeyUnusable ||
    (error instanceof PasskeyError && error.code === 'none')
  );
}

/**
 * Where a setup screen goes after a try (`way` the one tried) failed: to making one when the person has no passkey of
 * theirs to use here, either none picked (nothing went wrong, nothing said) or one that opens no Whombat we can find (a
 * passkey whose making stopped halfway, say: it can never open anything); else the same way with `problemOf`'s words.
 */
export function personalSetupAfter(
  error: unknown,
  way: 'link' | 'make',
  problemOf: (error: unknown) => string | null,
  locale?: string | null,
): { way: 'link' | 'make'; problem: string | null } {
  if (way === 'link' && personalPasskeyNoneHere(error)) return { way: 'make', problem: null };
  if (way === 'link' && error instanceof PersonalPasskeyListMissing)
    return { way: 'make', problem: clientTree(locale, PERSONAL_PASSKEY_WORDS).errors.noListHere };
  return { way, problem: problemOf(error) };
}

/** How many boxes a sign-in or a link opened, Whombats and homes each by their own word (“1 Whombat and 2 homes”). */
export function personalPasskeyOpenedWords(
  outcomes: readonly { kind: string; homeBox?: true }[],
  locale?: string | null,
): string {
  const done = clientTree(locale, PERSONAL_PASSKEY_WORDS).done;
  const ok = outcomes.filter((o) => o.kind === 'open' || o.kind === 'linked');
  const homes = ok.filter((o) => o.homeBox).length;
  const whombats = ok.length - homes;
  if (homes === 0) return done.opened(whombats, { count: whombats });
  if (whombats === 0) return done.openedHomes(homes, { count: homes });
  return interpolate(done.openedBoth, {
    whombats: done.whombats(whombats, { count: whombats }),
    homes: done.homes(homes, { count: homes }),
  });
}

/** What a sign-in or a link did, in a sentence or two: how many Whombats it opens, and which weren't reached. */
export function personalPasskeyOutcomeWords(
  outcomes: readonly ({ kind: string; appliance: string } & { name?: string | null })[],
  locale?: string | null,
  nameOf: (appliance: string) => string | null = () => null,
): string {
  const w = personalPasskeyWords(locale);
  const missed = outcomes
    .filter((o) => o.kind !== 'open' && o.kind !== 'linked')
    .map((o) => o.name ?? nameOf(o.appliance))
    .filter((n): n is string => !!n);
  return [personalPasskeyOpenedWords(outcomes, locale), missed.length ? w.done.pending(missed) : '']
    .filter(Boolean)
    .join(' ');
}
