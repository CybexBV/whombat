/**
 * A Home box's rows where the apps list boxes (docs/decisions/home.md, multi-box.md): the name menu, the phone's sheet
 * and All Whombats show each home once, with a house, after the Whombats. Its line and dot say what was just seen of it,
 * never what a stored address suggests. Pure, so the web and the phone say the same.
 */
import { shortFingerprint } from '@whombat/home-api/v2';
import { type HomeBoxEntry, type HomeBoxReach, homeBoxEntries, type OwnHomeBox } from '../homeBox/v2/boxes';
import { agoText } from '../managed/copy';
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

/**
 * What the app just saw of a home: the phase of the session it holds with it, the way that session came and when the
 * app last had one open. `phase` null: the app holds no session with it (the phone opens none just for a menu).
 */
export interface HomeSeen {
  phase: 'open' | 'connecting' | 'closed' | 'refused' | null;
  /** The way the open session came (`home_network` on the phone at home). */
  route?: HomeBoxReach['route'] | null;
  /** When the app last had a session with it open (ISO); null when it hasn't in this run. */
  lastSeen?: string | null;
}

/**
 * Which line a home's row shows, from what was just seen (never from a stored address): `here` the home open now
 * (ticked); `online` its session answers; `home_network` it answers over the home network now; `connecting`; `home_only`
 * its own Link is off, so only a phone at home reaches it; `waiting` the person's join waits for the owner's yes (no
 * dot, not a button); `unreachable` the last try didn't reach it; `unknown` the app holds no session with it.
 */
export type HomeRowReach =
  | 'here'
  | 'online'
  | 'home_network'
  | 'connecting'
  | 'home_only'
  | 'waiting'
  | 'unreachable'
  | 'unknown';

/** The state dot on a home's mark: green only while its session answers, grey otherwise, none while a join waits. */
export type HomeRowDot = 'on' | 'off' | null;

export interface HomeSwitchRow {
  box: string;
  name: string;
  /** Ready for the person, or only waiting for the owner's yes. */
  state: HomeBoxEntry['state'];
  /** Its session answers now. */
  reachable: boolean;
  /** The home the app has open. */
  here: boolean;
  /** Which line the row shows. */
  reach: HomeRowReach;
  dot: HomeRowDot;
  /** A row the person can open: not while their join waits. */
  opens: boolean;
  /** What waits there for the person (the phone's shade); 0 where nothing counts it. */
  waiting: number;
  /** The line under the name: “This home”, “Online”, “Only on your home network”, “Can’t reach it · last seen …”. */
  line: string;
  /** The whole row for a screen reader, its count included. */
  label: string;
}

/** A home opens on its own pages whenever a way may reach it; a join that waits, or a home nothing reaches, doesn't. */
export function homeBoxOpens(entry: Pick<HomeBoxEntry, 'state' | 'reach'>): boolean {
  return entry.state === 'ready' && entry.reach.length > 0;
}

/** A home on Manage your Whombats: its menu row, and what Manage does with it. */
export interface ManageHomeRow extends HomeSwitchRow {
  /** Always empty: no Whombat carries a home any more. Kept until Manage's own rows stop reading it. */
  linkedBy: readonly { device: string; name: string }[];
  /** This device keeps it in its own list: Remove forgets it here too. */
  kept: boolean;
}

/**
 * The person's Whombat Home boxes on Manage your Whombats, after the Whombats as the name menu lists them: those this
 * device joined itself, each once. Each opens on its own pages whenever a way may reach it (the home network, its own
 * Link); a join still waiting for the owner's yes, or a home nothing reaches, has nothing to open.
 */
export function manageHomeRows(input: {
  own: readonly OwnHomeBox[];
  app: 'phone' | 'web';
  locale?: string | null;
  /** What the app just saw of each home. */
  seen?: (box: string) => HomeSeen | null;
}): ManageHomeRow[] {
  const entries = homeBoxEntries({ own: input.own, app: input.app });
  const rows = homeSwitchRows(entries, null, input.locale, {
    app: input.app,
    ...(input.seen && { seen: input.seen }),
  });
  const kept = new Set(input.own.map((o) => o.box));
  return rows.map((row, i) => {
    const entry = entries[i];
    return {
      ...row,
      linkedBy: [],
      kept: kept.has(row.box),
      opens: entry ? homeBoxOpens(entry) : false,
    };
  });
}

/** What the menu's home rows know besides the list: what was just seen of each, what waits there, and when it is. */
export interface HomeRowsInput {
  /** The browser can't reach a home on its home network: a home without its own Link says to open it on the phone. */
  app?: 'phone' | 'web';
  seen?: (box: string) => HomeSeen | null;
  waiting?: (box: string) => number;
  now?: number;
}

/** The menu's rows for the person's Home boxes, in the order `homeBoxEntries` gives. */
export function homeSwitchRows(
  entries: readonly HomeBoxEntry[],
  current: string | null,
  locale?: string | null,
  input: HomeRowsInput = {},
): HomeSwitchRow[] {
  const words = homeBoxAppWords(locale);
  const w = words.menu;
  const now = input.now ?? Date.now();
  return entries.map((entry) => {
    const name = homeBoxName(entry);
    const here = entry.box === current;
    const seen = entry.state === 'ready' ? (input.seen?.(entry.box) ?? null) : null;
    const reach = homeRowReach(entry, here, seen);
    const reachable = seen?.phase === 'open';
    const waiting = entry.state === 'ready' && !here ? Math.max(0, input.waiting?.(entry.box) ?? 0) : 0;
    const lastSeen = seen?.lastSeen ? Date.parse(seen.lastSeen) : Number.NaN;
    const ago = Number.isNaN(lastSeen) ? null : agoText(Math.floor(lastSeen / 1000), now, locale);
    const line =
      reach === 'here'
        ? w.here
        : reach === 'waiting'
          ? w.waiting
          : reach === 'online'
            ? w.online
            : reach === 'home_network'
              ? words.session.homeNetwork
              : reach === 'connecting'
                ? w.connecting
                : reach === 'home_only'
                  ? input.app === 'web'
                    ? w.homeOnlyWeb
                    : w.homeOnly
                  : reach === 'unreachable'
                    ? ago
                      ? fillWords(w.unreachableSince, { ago })
                      : w.unreachable
                    : ago
                      ? fillWords(w.lastSeen, { ago })
                      : w.kind;
    const spokenLine =
      waiting > 0
        ? `${line} · ${waiting === 1 ? w.countOne : fillWords(w.countMany, { count: String(waiting) })}`
        : line;
    return {
      box: entry.box,
      name,
      state: entry.state,
      reachable,
      here,
      reach,
      dot: entry.state === 'waiting' ? null : reachable ? 'on' : 'off',
      opens: entry.state === 'ready',
      waiting,
      line,
      label: fillWords(w.spoken, { name, line: spokenLine }),
    };
  });
}

/**
 * The row's line: a join that waits, then the open home, then what its session says now. A home the app holds no
 * session with says only that its own Link is off, or nothing about whether it answers.
 */
export function homeRowReach(
  entry: Pick<HomeBoxEntry, 'state' | 'reach'>,
  here: boolean,
  seen: HomeSeen | null,
): HomeRowReach {
  if (entry.state === 'waiting') return 'waiting';
  if (here) return 'here';
  if (seen?.phase === 'open') return seen.route === 'home_network' ? 'home_network' : 'online';
  if (seen?.phase === 'connecting') return 'connecting';
  if (!entry.reach.some((r) => r.route === 'own_link')) return 'home_only';
  if (seen?.phase === 'closed' || seen?.phase === 'refused') return 'unreachable';
  return 'unknown';
}
