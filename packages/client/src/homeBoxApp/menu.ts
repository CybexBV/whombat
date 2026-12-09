/**
 * A Home box's rows where the apps list boxes (docs/decisions/home.md): the name menu and All Whombats show each Home
 * box once, with a house, however many of the person's Whombats reach it, after the Whombats. Pure, so the web and the
 * phone say the same.
 */
import { shortFingerprint } from '@whombat/home-api/v2';
import { type HomeBoxEntry, homeBoxEntries, type OwnHomeBox, type WhombatLinks } from '../homeBox/v2/boxes';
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
 * Which of a row's lines it shows (the Home box mock's decision 3), so the web and the phone draw the same row:
 * `here` the Home box open now (ticked); `whombat` it opens through one of the person's Whombats; `home_network` the
 * phone reaches it straight; `own_link` through the Home box's own Link; `waiting` the person's join waits for the
 * owner's yes (no dot, not a button); `unreachable` nothing reaches it now.
 */
export type HomeRowReach = 'here' | 'whombat' | 'home_network' | 'own_link' | 'waiting' | 'unreachable';

/** The state dot on a home's mark: green while a way reaches it, grey when none does, none while a join waits. */
export type HomeRowDot = 'on' | 'off' | null;

export interface HomeSwitchRow {
  box: string;
  name: string;
  /** Ready for the person, or only waiting for the owner's yes. */
  state: HomeBoxEntry['state'];
  /** There is a way to reach it now. */
  reachable: boolean;
  /** The Home box the app has open. */
  here: boolean;
  /** Which line the row shows. */
  reach: HomeRowReach;
  dot: HomeRowDot;
  /** A row the person can open: not while their join waits. */
  opens: boolean;
  /** The line under the name: “This home”, “Through Home Whombat”, “On your home network”, “Waiting for the owner’s yes”. */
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

/**
 * Where a Home box's pages are on the web: inside one of the person's Whombats' pages (`whombat`), or, when the person
 * has no Whombat here, in a frame of their own (`home`), as the Home box's session goes straight to it either way.
 */
export type HomeBoxFrame = { kind: 'whombat'; device: string } | { kind: 'home' };

/**
 * The frame of a Home box's pages on the web: a Whombat that carries its session (`homeBoxVia`), else, when the Home
 * box's own Link reaches it, the Whombat open now or the person's first, as the session goes straight to the Home box
 * and the frame is only where its pages are; with no Whombat here, the Home box's own frame. Null when nothing reaches
 * it.
 */
export function homeBoxFrame(
  entry: HomeBoxEntry,
  prefer: string | null | undefined,
  whombats: readonly string[],
): HomeBoxFrame | null {
  const via = homeBoxVia(entry, prefer);
  if (via) return { kind: 'whombat', device: via };
  if (!entry.reach.some((r) => r.route === 'own_link')) return null;
  const device = prefer && whombats.includes(prefer) ? prefer : (whombats[0] ?? null);
  return device ? { kind: 'whombat', device } : { kind: 'home' };
}

/**
 * A home on Manage your Whombats: its menu row, and the Whombat it opens in; null with `opens` is its own pages (no
 * Whombat here), null without it nothing to open now.
 */
export interface ManageHomeRow extends HomeSwitchRow {
  openIn: string | null;
  /** The person's Whombats that carry it (or hold their join to it): Remove unlinks it on each. */
  linkedBy: readonly { device: string; name: string }[];
  /** This device keeps it in its own list: Remove forgets it here too. */
  kept: boolean;
}

/**
 * The person's Whombat Home boxes on Manage your Whombats, after the Whombats as the name menu lists them: those their
 * own Whombats link and those this device joined itself, each once. Each opens in a Whombat that carries it, else
 * (its own Link reaches it, or the phone finds it on the home network) in the one opened last or the first, and with no
 * Whombat at all in its own pages; a join still waiting for the owner's yes, or a home nothing reaches, has nothing to
 * open.
 */
export function manageHomeRows(input: {
  /** The Whombats this device is let in to, with what each owned one links (`boxes`). */
  whombats: readonly WhombatLinks[];
  own: readonly OwnHomeBox[];
  app: 'phone' | 'web';
  /** The Whombat opened last. */
  prefer: string | null;
  locale?: string | null;
}): ManageHomeRow[] {
  const entries = homeBoxEntries(input);
  const devices = input.whombats.map((w) => w.device);
  const fallback = input.prefer && devices.includes(input.prefer) ? input.prefer : (devices[0] ?? null);
  const rows = homeSwitchRows(entries, null, input.locale, input.prefer);
  const kept = new Set(input.own.map((o) => o.box));
  return rows.map((row, i) => {
    const entry = entries[i];
    const held = {
      linkedBy: input.whombats
        .filter((w) => w.boxes?.some((b) => b.box === row.box))
        .map((w) => ({ device: w.device, name: w.name })),
      kept: kept.has(row.box),
    };
    if (entry?.state !== 'ready') return { ...row, ...held, opens: false, openIn: null };
    const frame = homeBoxFrame(entry, input.prefer, devices);
    // With no Whombat here, the Home box opens in its own pages: `opens` with no Whombat to open it in.
    if (frame?.kind === 'home') return { ...row, ...held, opens: true, openIn: null };
    const openIn = frame?.device ?? (input.app === 'phone' && entry.reach.length > 0 ? fallback : null);
    return { ...row, ...held, opens: openIn !== null, openIn };
  });
}

/**
 * Remove on Manage your Whombats: each of the person's Whombats that carries the home unlinks it (the Home box needn't
 * answer, so a dead one goes too), and this device forgets its own copy. The person stays on the Home box, and so does
 * everyone else. Resolves to the names of the Whombats that couldn't unlink it now (offline); empty when it's gone.
 */
export async function removeManageHome(
  home: Pick<ManageHomeRow, 'box' | 'linkedBy' | 'kept'>,
  ways: {
    /** True once the Whombat no longer carries it (also when it already didn't). */
    unlink(device: string, box: string): Promise<boolean>;
    forget(box: string): void;
  },
): Promise<string[]> {
  const done = await Promise.all(
    home.linkedBy.map((w) => ways.unlink(w.device, home.box).catch(() => false)),
  );
  if (home.kept) ways.forget(home.box);
  return home.linkedBy.filter((_, i) => !done[i]).map((w) => w.name);
}

/** The menu's rows for the person's Home boxes, in the order `homeBoxEntries` gives. */
export function homeSwitchRows(
  entries: readonly HomeBoxEntry[],
  current: string | null,
  locale?: string | null,
  prefer?: string | null,
): HomeSwitchRow[] {
  const words = homeBoxAppWords(locale);
  const w = words.menu;
  return entries.map((entry) => {
    const name = homeBoxName(entry);
    const here = entry.box === current;
    const via = entry.state === 'ready' ? homeBoxVia(entry, prefer) : null;
    const reachable = entry.state === 'ready' && entry.reach.length > 0;
    const viaName = via ? (entry.via.find((v) => v.device === via)?.name ?? null) : null;
    const reach = homeRowReach(entry, here, via);
    const line =
      reach === 'here'
        ? w.here
        : reach === 'waiting'
          ? w.waiting
          : reach === 'unreachable'
            ? w.unreachable
            : reach === 'home_network'
              ? words.session.homeNetwork
              : reach === 'own_link'
                ? words.session.ownLink
                : viaName
                  ? fillWords(w.through, { whombat: viaName })
                  : w.kind;
    return {
      box: entry.box,
      name,
      state: entry.state,
      reachable,
      here,
      reach,
      dot: entry.state === 'waiting' ? null : reachable ? 'on' : 'off',
      opens: entry.state === 'ready',
      line,
      label: fillWords(w.spoken, { name, line }),
      via,
    };
  });
}

/**
 * The row's line: the open Home box first, then a join that waits, then the first way the app tries (the home network
 * on the phone, then the person's Whombats, then the Home box's own Link), else out of reach.
 */
export function homeRowReach(
  entry: Pick<HomeBoxEntry, 'state' | 'reach'>,
  here: boolean,
  via: string | null,
): HomeRowReach {
  if (entry.state === 'waiting') return 'waiting';
  if (here) return 'here';
  const first = entry.reach[0];
  if (!first) return 'unreachable';
  if (first.route === 'home_network') return 'home_network';
  if (first.route === 'whombat' || via) return 'whombat';
  return 'own_link';
}
