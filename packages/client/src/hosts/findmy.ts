/**
 * Find My through a Mac, in words and numbers both apps share (docs/archive/implementation/macos/findmy.md §5): when the tab
 * reads again, what its one line says (the screen's own reason first, then a read under way, then why the last read
 * didn't work), each person's line, the map's size and zoom, where each person's avatar sits on the picture, the
 * exact picture's words, and how the box reads it while nobody looks. The tab is the Find My connection's
 * (docs/archive/implementation/macos/findmy-connection.md); the Mac's page links to it. Pure; the hooks are `findmy-react.ts`.
 */
import { thingHref } from '@whombat/core';
import {
  type ConnectionView,
  findMyPlaceKey,
  HOST_FIND_MY_AGAIN_MS,
  HOST_FIND_MY_FRESH_MS,
  HOST_FIND_MY_REFRESH_MS,
  HOST_SCREEN_LIMITS,
  type HostFindMy,
  type HostFindMyCode,
  type HostFindMyExact,
  type HostFindMyMap,
  type HostFindMyPerson,
  hostScreenProblemText,
} from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { HOSTS_FIND_MY_WORDS } from '../i18n/messages/connectionsHosts/findMy';
import { formatAgoIso } from './format';
import type { MacMay } from './macos';
import type { HostTone } from './thresholds';

/** The words of the Find My tab that aren't built from what was read. */
export function findMyWords(locale?: string | null) {
  const w = clientTree(locale, HOSTS_FIND_MY_WORDS);
  return {
    title: w.title,
    people: w.people,
    readAgain: w.readAgain,
    reading: (server: string) => interpolate(w.reading, { server }),
    read: (ago: string) => interpolate(w.read, { ago }),
    /** Where the map's spots are, and which button shows Find My's own map. */
    note: (follow: boolean) => (follow ? w.noteFollow : w.note),
    showExactly: w.showExactly,
    /** The button's spoken name beside the others on the list. */
    showExactlyLabel: (name: string) => interpolate(w.showExactlyLabel, { name }),
    taking: (server: string) => interpolate(w.taking, { server }),
    exactTitle: (name: string) => interpolate(w.exactTitle, { name }),
    exactLine: (server: string, when: string) => interpolate(w.exactLine, { server, when }),
    exactAlt: (name: string, server: string) => interpolate(w.exactAlt, { name, server }),
    noPlace: w.noPlace,
    nearby: w.nearby,
    nobody: (server: string) => interpolate(w.nobody, { server }),
    zoomIn: w.zoomIn,
    zoomOut: w.zoomOut,
    fit: w.fit,
    mapAlt: (server: string) => interpolate(w.mapAlt, { server }),
    drawing: w.drawing,
    close: w.close,
    /** Under the map, when the box reads only for whoever has the page open. */
    readsWhileLooking: w.readsWhileLooking,
    /** The Mac's page: its one link to the Find My connection that reads it. */
    linkTitle: w.linkTitle,
    linkHint: w.linkHint,
    sameName: w.sameName,
    follow: w.follow.button,
    /** The button's spoken name beside the others on the list. */
    followLabel: (name: string) => interpolate(w.follow.buttonLabel, { name }),
    followHint: w.follow.hint,
    followTurnOn: w.follow.turnOn,
  };
}

/** Why Find My couldn't be read on `server`, in a sentence a person reads (the screen's codes as a screen step's). */
export function findMyProblem(
  code: HostFindMyCode,
  server: string,
  message?: string | null,
  locale?: string | null,
): string {
  const w = clientTree(locale, HOSTS_FIND_MY_WORDS).problems;
  switch (code) {
    case 'in_use':
    case 'no_find_my':
    case 'helper_old':
      return interpolate(w[code], { server });
    default:
      return hostScreenProblemText(code, server, message, locale);
  }
}

/* Reading in the background ---------------------------------------------------------------------------- */

/** “every 15 minutes”, “every hour”, “every 2 hours”, “every minute”. */
export function findMyEvery(minutes: number, locale?: string | null): string {
  const w = clientTree(locale, HOSTS_FIND_MY_WORDS).every;
  if (minutes >= 60 && minutes % 60 === 0)
    return minutes === 60 ? w.hour : interpolate(w.hours, { count: minutes / 60 });
  return minutes === 1 ? w.minute : interpolate(w.minutes, { count: minutes });
}

/**
 * The muted line under the map: how the box reads Find My while nobody looks. “Reads only while someone looks” (off, or
 * an older box that doesn't say), “Reads every 15 minutes”, or, when an automation is why, “Reads every 15 minutes for
 * “Tell me when Mara gets home””, when a one-time watch is, “Reads every 5 minutes while watching Noor Visser”, and when
 * the timeline is, “Reads every 15 minutes for the timeline”.
 */
export function findMyBackgroundLine(background: HostFindMy['background'], locale?: string | null): string {
  const w = clientTree(locale, HOSTS_FIND_MY_WORDS);
  if (!background) return w.readsWhileLooking;
  const every = findMyEvery(background.everyMinutes, locale);
  const b = w.background;
  if (background.automation) return interpolate(b.automation, { every, automation: background.automation });
  // A watch reads more often than the timeline, so it is the reason the person sees.
  if (background.watching) return interpolate(b.watching, { every, name: background.watching });
  return interpolate(background.timeline ? b.timeline : b.every, { every });
}

/* The connection a Mac reads for -------------------------------------------------------------------------- */

/** The Find My catalog entry's id. */
export const FIND_MY_CATALOG_ID = 'findmy';

export interface FindMyConnectionLink {
  connectionId: string;
  label: string;
  /** The connection's page (`/things/connection:con_…`), which opens on its Find My tab. */
  href: string;
}

/**
 * The Find My connection that reads Find My on the Mac `serverId` (its `mac` field names the Mac), for the one link on
 * the Mac's page; null when none does. Each Mac has at most one; the first by the list's order otherwise.
 */
export function findMyConnectionOf(
  connections: readonly Pick<ConnectionView, 'id' | 'catalogId' | 'label' | 'fields'>[] | null | undefined,
  serverId: string,
): FindMyConnectionLink | null {
  const c = (connections ?? []).find((x) => x.catalogId === FIND_MY_CATALOG_ID && x.fields.mac === serverId);
  return c ? { connectionId: c.id, label: c.label, href: thingHref('connection', c.id) } : null;
}

/** The Mac each Find My connection reads, by its `mac` field: `[connectionId, serverId]`, the ones without left out. */
export function findMyMacs(
  connections: readonly Pick<ConnectionView, 'id' | 'catalogId' | 'fields'>[] | null | undefined,
): { connectionId: string; serverId: string }[] {
  return (connections ?? []).flatMap((c) =>
    c.catalogId === FIND_MY_CATALOG_ID && c.fields.mac
      ? [{ connectionId: c.id, serverId: c.fields.mac }]
      : [],
  );
}

/** Whether a person's place is Home in Find My's own words (case and spaces don't count). */
export function findMyAtHome(person: Pick<HostFindMyPerson, 'place'>): boolean {
  return !!person.place && findMyPlaceKey(person.place) === 'home';
}

/** “just now” under a minute, else “5 min ago”. */
export function findMyAgo(iso: string, now: number, locale?: string | null): string {
  return now - Date.parse(iso) < 60_000
    ? clientTree(locale, HOSTS_FIND_MY_WORDS).justNow
    : formatAgoIso(iso, now, locale);
}

/* When to read ------------------------------------------------------------------------------------- */

/** The tab reads when it opens: nothing read yet, or the last read is older than the server keeps as fresh. */
export function findMyStale(state: Pick<HostFindMy, 'reading' | 'readAt'>, now: number): boolean {
  if (state.reading) return false;
  if (!state.readAt) return true;
  return now - Date.parse(state.readAt) >= HOST_FIND_MY_FRESH_MS;
}

/**
 * Whether the open tab reads again by itself: a quarter of an hour after the last read, or after this tab last asked for
 * one (`askedAt`, ms), so a Mac that can't be read isn't asked more often for that.
 */
export function findMyDue(
  state: Pick<HostFindMy, 'reading' | 'readAt'>,
  askedAt: number | null,
  now: number,
): boolean {
  if (state.reading) return false;
  const last = Math.max(askedAt ?? 0, state.readAt ? Date.parse(state.readAt) : 0);
  return now - last >= HOST_FIND_MY_REFRESH_MS;
}

/** A read or an exact picture is under way: the tab asks for the state again shortly. */
export function findMyPolls(
  state: Pick<HostFindMy, 'reading' | 'exact' | 'exacts'> | null | undefined,
): boolean {
  return (
    !!state &&
    (state.reading ||
      state.exact?.state === 'taking' ||
      (state.exacts ?? []).some((x) => x.state === 'taking'))
  );
}

/** The exact picture of a person, whoever else's was asked for since. */
export function findMyExactOf(
  state: Pick<HostFindMy, 'exact' | 'exacts'> | null | undefined,
  person: string,
): HostFindMyExact | null {
  const mine = state?.exacts?.find((x) => x.person === person);
  return mine ?? (state?.exact?.person === person ? state.exact : null);
}

/* The tab in words ----------------------------------------------------------------------------------- */

export interface FindMyPersonRow {
  id: string;
  name: string;
  /** The name on the map: the first word (“Ilse” for “Ilse de Wit”). */
  firstName: string;
  /** “Home · Kerkpad, Wilgendam · seen 5 min ago”, or “No location found”. */
  line: string;
  nearby: boolean;
  /** Find My shows where they are and Whombat can tell who it is, so its own map can be taken (Show exactly, Follow). */
  placed: boolean;
  /** Whombat found a spot for them on the map. */
  located: boolean;
  /** Their avatar's tone: an index into the five human tones (`HUMAN_TONES`). */
  tone: number;
}

export interface FindMyView {
  /** The tab's one line: the screen's reason, a read under way, or why the last read didn't work. */
  status: { tone: HostTone; text: string } | null;
  /** A read is under way, or about to start (nothing read yet). */
  reading: boolean;
  /** Read again may be pressed. */
  canRead: boolean;
  /** “Read 5 min ago”, once something was read. */
  readLine: string | null;
  people: FindMyPersonRow[];
  /** Read, and nobody is on the People tab. */
  empty: string | null;
  /** Someone has a spot: the map is worth drawing. */
  anyLocated: boolean;
  /** Whombat couldn't lock the Mac again: said whatever else there is to say. */
  leftUnlocked: string | null;
  /** The people's button is Follow; else Show exactly. */
  follow: boolean;
  /** Follow is there and off: the tab says so once. */
  followOff: boolean;
}

export interface FindMyViewInput {
  /** The Mac's name as the page shows it. */
  name: string;
  now: number;
  /** Whether the Mac's screen can be used now (`macScreenView(…).screen`): its reason comes first. */
  screen: MacMay;
  /** The language the words are in (English when none is given). */
  locale?: string | null;
}

/** The first word of a name, for the map's small labels. */
export function findMyFirstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/** How many human avatar tones there are (the design README's five). */
const TONES = 5;

/**
 * Each person's avatar tone, an index into the five: stable for the person (from their id), and not one a person
 * before them has while there are tones left, so the map's avatars tell apart.
 */
export function findMyTones(ids: readonly string[]): number[] {
  const used = new Set<number>();
  return ids.map((id) => {
    if (used.size >= TONES) used.clear();
    let i = (Number.parseInt(id.slice(0, 8), 16) || 0) % TONES;
    while (used.has(i)) i = (i + 1) % TONES;
    used.add(i);
    return i;
  });
}

/** Where someone is in Find My's words: its place and street, once each (“Home · Kerkpad 4, Wilgendam”, “Havenkade, Oosterhaven”). */
export function findMyWhereText(
  p: Pick<HostFindMyPerson, 'place' | 'address'> & Pick<Partial<HostFindMyPerson>, 'spot'>,
  locale?: string | null,
): string | null {
  if (!p.address)
    return p.place && p.spot === 'place'
      ? interpolate(clientTree(locale, HOSTS_FIND_MY_WORDS).noStreet, { place: p.place })
      : p.place;
  return !p.place || p.address.toLowerCase().includes(p.place.toLowerCase())
    ? p.address
    : `${p.place} · ${p.address}`;
}

/**
 * How long ago Find My last had someone's location, counted to now (“seen 5 min ago”). Words that name no age are said
 * as Find My said them, with when that was; an older box gives only the words.
 */
export function findMySeenText(
  p: Pick<HostFindMyPerson, 'when' | 'seen' | 'rowAt'>,
  now: number,
  locale?: string | null,
): string | null {
  const w = clientTree(locale, HOSTS_FIND_MY_WORDS);
  // A screen's clock ticks now and then, and a phone's may run behind: it is never earlier than when the row was read.
  const at = Math.max(now, p.rowAt ? Date.parse(p.rowAt) : 0);
  if (p.seen) return interpolate(w.seen, { ago: findMyAgo(p.seen.at, at, locale) });
  if (!p.when || !p.rowAt) return p.when;
  return interpolate(w.saidThen, { when: p.when, ago: findMyAgo(p.rowAt, at, locale) });
}

/** A person's line: where they are and how long ago Find My saw them there, or that it has no location for them. */
export function findMyPersonLine(
  p: Pick<HostFindMyPerson, 'place' | 'address' | 'when' | 'seen' | 'rowAt' | 'spot'>,
  now: number,
  locale?: string | null,
): string {
  const where = findMyWhereText(p, locale);
  if (!where) return clientTree(locale, HOSTS_FIND_MY_WORDS).noPlace;
  return [where, findMySeenText(p, now, locale)].filter(Boolean).join(' · ');
}

/**
 * The Find My tab from what Whombat read last (undefined: not answered yet). The screen's reason (the Mac not checking
 * in, the shell switch, Screen Sharing, its password) comes first, as the Screen tab says it, and stops a read.
 */
export function findMyView(state: HostFindMy | undefined, input: FindMyViewInput): FindMyView {
  const { name, now, screen, locale } = input;
  const words = findMyWords(locale);
  const tones = findMyTones((state?.people ?? []).map((p) => p.id));
  const people: FindMyPersonRow[] = (state?.people ?? []).map((p, i) => ({
    id: p.id,
    name: p.name,
    firstName: findMyFirstName(p.name),
    line: p.ambiguous
      ? `${findMyPersonLine(p, now, locale)}. ${words.sameName}`
      : findMyPersonLine(p, now, locale),
    nearby: p.nearby,
    placed: !p.ambiguous && !!(p.place || p.address),
    located: !!p.location,
    tone: tones[i] ?? 0,
  }));
  const readAt = state?.readAt ?? null;
  // Nothing read and nothing wrong: the tab's own read is about to start.
  const pending = !state || (!state.reading && !readAt && !state.problem);
  const reading = screen.can && (!!state?.reading || pending);
  const status: FindMyView['status'] = !screen.can
    ? { tone: 'warn', text: screen.why }
    : reading
      ? { tone: 'mut', text: words.reading(name) }
      : state?.problem
        ? { tone: 'warn', text: findMyProblem(state.problem.code, name, state.problem.message, locale) }
        : null;
  const follow = state?.follow ?? null;
  return {
    status,
    reading,
    // A read of just now answers by itself, so asking again then does nothing.
    canRead: screen.can && !state?.reading && !(readAt && now - Date.parse(readAt) < HOST_FIND_MY_AGAIN_MS),
    readLine: readAt ? words.read(findMyAgo(readAt, now, locale)) : null,
    people,
    empty: readAt && people.length === 0 && !state?.problem ? words.nobody(name) : null,
    anyLocated: people.some((p) => p.located),
    leftUnlocked: state?.leftUnlocked
      ? interpolate(clientTree(locale, HOSTS_FIND_MY_WORDS).leftUnlocked, { server: name })
      : null,
    follow: follow === 'unlocked' || follow === 'locked',
    followOff: follow === 'off' && people.some((p) => p.placed),
  };
}

/* The exact picture ---------------------------------------------------------------------------------- */

export type FindMyExactView =
  | { kind: 'taking'; text: string }
  | { kind: 'failed'; text: string }
  | { kind: 'ready'; text: string; takenAt: string };

/**
 * The exact picture of `person` as the dialog shows it: being taken (also before the server's answer names them),
 * failed with its reason, or ready with when it was taken and how old the location on it was: a picture of just now may
 * show where someone was an hour ago.
 */
export function findMyExactView(
  state: Pick<HostFindMy, 'exact' | 'exacts'> | undefined,
  person: Pick<HostFindMyPerson, 'id' | 'name'>,
  server: string,
  now: number,
  locale?: string | null,
): FindMyExactView {
  const words = findMyWords(locale);
  const w = clientTree(locale, HOSTS_FIND_MY_WORDS);
  const e = findMyExactOf(state, person.id);
  if (!e || e.state === 'taking') return { kind: 'taking', text: words.taking(server) };
  if (e.state === 'failed' || !e.takenAt)
    return {
      kind: 'failed',
      text:
        e.problem?.code === 'not_found'
          ? interpolate(w.exactGone, { name: person.name })
          : findMyProblem(e.problem?.code ?? 'failed', server, e.problem?.message, locale),
    };
  const when = findMyAgo(e.takenAt, now, locale);
  const seen = findMySeenText(
    { when: e.when ?? null, seen: e.seen ?? null, rowAt: e.when ? e.takenAt : undefined },
    now,
    locale,
  );
  return {
    kind: 'ready',
    text: seen ? interpolate(w.exactSeen, { server, when, seen }) : words.exactLine(server, when),
    takenAt: e.takenAt,
  };
}

/* The map ---------------------------------------------------------------------------------------------- */

/** The part of the world the map shows: its centre and its shorter side in metres. */
export interface FindMyRegion {
  lat: number;
  lon: number;
  spanM: number;
}

/** The spans the map may show (the contract's): 50 m to half the world. */
export const FIND_MY_SPAN = { min: 50, max: 20_000_000 } as const;

/** One step of ＋ or −: half or twice the span around the same centre, within the spans the Mac draws. */
export function findMyZoom(region: FindMyRegion, dir: 'in' | 'out'): FindMyRegion {
  const next = dir === 'in' ? region.spanM / 2 : region.spanM * 2;
  return {
    lat: region.lat,
    lon: region.lon,
    spanM: Math.round(Math.min(FIND_MY_SPAN.max, Math.max(FIND_MY_SPAN.min, next))),
  };
}

/** Whether ＋ or − still changes anything. */
export function findMyCanZoom(region: Pick<FindMyRegion, 'spanM'> | null, dir: 'in' | 'out'): boolean {
  if (!region) return true;
  return dir === 'in' ? region.spanM > FIND_MY_SPAN.min : region.spanM < FIND_MY_SPAN.max;
}

/** Points are asked in steps of this many, so a card that grows a little reuses the picture it has. */
const ASK_STEP = 32;

/**
 * The size to ask the Mac for, in points, for a map box of `box` (CSS pixels or points): rounded up to a step, within
 * the sides the Mac draws. Null until the box has a size.
 */
export function findMyMapAsk(box: { w: number; h: number }): { w: number; h: number } | null {
  if (!(box.w > 0) || !(box.h > 0)) return null;
  const side = (v: number) =>
    Math.min(HOST_SCREEN_LIMITS.mapSide, Math.max(64, Math.ceil(v / ASK_STEP) * ASK_STEP));
  return { w: side(box.w), h: side(box.h) };
}

/** The map's query: its size, the app's theme, and the region once someone zoomed (else the Mac fits everyone). */
export function findMyMapQuery(ask: { w: number; h: number }, dark: boolean, region: FindMyRegion | null) {
  return {
    w: ask.w,
    h: ask.h,
    dark: dark ? ('true' as const) : ('false' as const),
    ...(region ? { lat: region.lat, lon: region.lon, spanM: region.spanM } : {}),
  };
}

/** The region a map picture shows, to zoom from. */
export function findMyMapRegion(map: Pick<HostFindMyMap, 'lat' | 'lon' | 'spanM'>): FindMyRegion {
  return { lat: map.lat, lon: map.lon, spanM: map.spanM };
}

export interface FindMyPin {
  person: string;
  /** Where the avatar's middle sits in the box. */
  x: number;
  y: number;
  /** The name goes above the avatar: under it, it would leave the box. */
  above: boolean;
}

/** Avatars closer than this many points are moved apart so each stays readable. */
export const FIND_MY_PIN_GAP = 34;

/** Room an avatar's name takes under its middle. */
const NAME_ROOM = 44;

/**
 * Each person's avatar in the map box: the Mac's points (asked at `ask`) carried to a box of `box` showing the picture
 * as `cover` does (scaled to fill, centred), people outside the box left out, and avatars that would cover each other
 * moved sideways by one gap at a time, in the People tab's order.
 */
export function findMyPins(
  points: readonly { person: string; x: number; y: number }[],
  ask: { w: number; h: number },
  box: { w: number; h: number },
): FindMyPin[] {
  if (!(ask.w > 0 && ask.h > 0 && box.w > 0 && box.h > 0)) return [];
  const s = Math.max(box.w / ask.w, box.h / ask.h);
  const out: FindMyPin[] = [];
  for (const p of points) {
    const x0 = box.w / 2 + (p.x - ask.w / 2) * s;
    const y = box.h / 2 + (p.y - ask.h / 2) * s;
    if (x0 < 0 || x0 > box.w || y < 0 || y > box.h) continue;
    let x = x0;
    // Bounded: at most one step a pin already placed.
    for (let i = 0; i <= out.length && out.some((q) => Math.hypot(q.x - x, q.y - y) < FIND_MY_PIN_GAP); i++)
      x += FIND_MY_PIN_GAP;
    out.push({ person: p.person, x, y, above: y > box.h - NAME_ROOM });
  }
  return out;
}
