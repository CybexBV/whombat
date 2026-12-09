import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { PERSONAL_PASSKEY_WORDS } from '../i18n/messages/personalPasskey';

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
