/**
 * The words of what is the person's, wherever they are (docs/decisions/multi-box.md): your passkey on the account page
 * and its one row in each box's Settings, the menu at the foot of a home's pages, Rename on a home's own Settings and
 * the phone's account screen. A Whombat Home is a “home”; “box” is the word only when the person has both kinds.
 */
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { ACCOUNT_PAGE_WORDS } from '../i18n/messages/accountPage';

/** Which kinds of box the person has here: they choose between the Whombat words, the home words and “boxes”. */
export interface BoxKinds {
  whombats: number;
  homes: number;
}

type Kind = 'whombats' | 'homes' | 'boxes';

function kindOf(kinds: BoxKinds): Kind {
  if (kinds.homes > 0 && kinds.whombats > 0) return 'boxes';
  return kinds.homes > 0 ? 'homes' : 'whombats';
}

export function accountPageWords(locale?: string | null) {
  const w = clientTree(locale, ACCOUNT_PAGE_WORDS);
  const p = w.passkey;
  return {
    ...w,
    passkey: {
      ...p,
      /** What your passkey opens: “Opens every Whombat you’re in”, “Opens your home”, “Opens all your boxes”. */
      opens(kinds: BoxKinds): string {
        const kind = kindOf(kinds);
        if (kind === 'boxes') return p.opensBoxes;
        if (kind === 'homes') return kinds.homes === 1 ? p.opensHome : p.opensHomes;
        return p.opensWhombats;
      },
      /** The line under “Set up your passkey”. */
      none(kinds: BoxKinds): string {
        const kind = kindOf(kinds);
        return kind === 'boxes' ? p.noneBoxes : kind === 'homes' ? p.noneHomes : p.noneWhombats;
      },
      /** Asked before it goes from one Whombat. */
      removeConfirm(name: string, kinds: BoxKinds): string {
        return interpolate(kindOf(kinds) === 'boxes' ? p.removeBoxes : p.removeWhombats, { name });
      },
      removeFrom: (name: string) => interpolate(p.removeFrom, { name }),
      reaching: (name: string) => interpolate(p.reaching, { name }),
      noHome: (home: string) => interpolate(p.noHome, { home }),
    },
    frame: {
      ...w.frame,
      label: (name: string) => interpolate(w.frame.label, { name }),
      people: (role: string) => interpolate(w.frame.people, { role }),
    },
    rename: {
      ...w.rename,
      buttonLabel: (home: string) => interpolate(w.rename.buttonLabel, { home }),
      saved: (name: string) => interpolate(w.rename.saved, { name }),
    },
  };
}

export type AccountPageWords = ReturnType<typeof accountPageWords>;
