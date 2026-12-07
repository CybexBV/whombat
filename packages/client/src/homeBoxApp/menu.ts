/**
 * A Home box's rows where the apps list boxes (docs/decisions/home.md): the name menu and All Whombats show each Home
 * box once, with a house, however many of the person's Whombats reach it, after the Whombats. Pure, so the web and the
 * phone say the same.
 */
import { shortFingerprint } from '@whombat/home-api/v2';
import type { HomeBoxEntry } from '../homeBox/v2/boxes';
import { fillWords, homeBoxAppWords } from './words';

/** Where a Home box's pages are, in the web app: `/homebox/<its key>`. */
export const HOME_BOX_PATH = '/homebox';

/** The address of a Home box's pages; `rest` is a page under it (`/people`, `/devices`). */
export function homeBoxPath(box: string, rest = ''): string {
  return `${HOME_BOX_PATH}/${encodeURIComponent(box)}${rest}`;
}

/** The Home box an address is about, or null when it isn't one of a Home box's pages. */
export function homeBoxOfPath(pathname: string): string | null {
  const m = /^\/homebox\/([^/?#]+)/.exec(pathname);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/** The name a Home box goes by: the home's name, or the short form of its key while nobody has told it. */
export function homeBoxName(entry: Pick<HomeBoxEntry, 'name' | 'fingerprint'>): string {
  if (entry.name) return entry.name;
  try {
    return shortFingerprint(entry.fingerprint as never);
  } catch {
    return entry.fingerprint;
  }
}

export interface HomeSwitchRow {
  box: string;
  name: string;
  /** Ready for the person, or only waiting for the owner's yes. */
  state: HomeBoxEntry['state'];
  /** There is a way to reach it now. */
  reachable: boolean;
  /** The Home box the app has open. */
  here: boolean;
  /** The line under the name: “This home”, “Through Home Whombat”, “Waiting for the owner’s yes”. */
  line: string;
  /** The whole row for a screen reader. */
  label: string;
  /** The Whombat to open it through (a device of the person's pool), or null when none reaches it now. */
  via: string | null;
}

/**
 * The Whombat a Home box opens through: the open Whombat when its link to the Home box is up, else the first of the
 * person's Whombats whose link is up, in the pool's order; null when none is.
 */
export function homeBoxVia(entry: HomeBoxEntry, prefer?: string | null): string | null {
  const whombats = entry.reach.flatMap((r) => (r.route === 'whombat' ? [r.device] : []));
  if (prefer && whombats.includes(prefer)) return prefer;
  return whombats[0] ?? null;
}

/** The menu's rows for the person's Home boxes, in the order `homeBoxEntries` gives. */
export function homeSwitchRows(
  entries: readonly HomeBoxEntry[],
  current: string | null,
  locale?: string | null,
  prefer?: string | null,
): HomeSwitchRow[] {
  const w = homeBoxAppWords(locale).menu;
  return entries.map((entry) => {
    const name = homeBoxName(entry);
    const here = entry.box === current;
    const via = entry.state === 'ready' ? homeBoxVia(entry, prefer) : null;
    const reachable = entry.state === 'ready' && entry.reach.length > 0;
    const viaName = via ? (entry.via.find((v) => v.device === via)?.name ?? null) : null;
    const line = here
      ? w.here
      : entry.state === 'waiting'
        ? w.waiting
        : !reachable
          ? w.unreachable
          : viaName
            ? fillWords(w.through, { whombat: viaName })
            : w.kind;
    return {
      box: entry.box,
      name,
      state: entry.state,
      reachable,
      here,
      line,
      label: fillWords(w.spoken, { name, line }),
      via,
    };
  });
}
