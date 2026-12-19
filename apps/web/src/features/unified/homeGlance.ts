/**
 * Your homes in a Whombat's Inbox (docs/decisions/product-apps.md PAPP-01, PAPP-05, PAPP-13): for each home this
 * browser is on already, what its own sealed session says now (how it is, the power it uses, its lights and what is
 * open, its rooms) and the ways into Home's own pages for the next step. Whombat only shows and links: the reading
 * stays in this page while it shows, no address carries any of it, nothing goes to Chat, and every door opens the home's
 * own page, where Home checks the person again before anything changes.
 *
 * Pure apart from the watch, which takes the home's connection and its reader from the page.
 */

import {
  formatHomeCount,
  formatHomeNumber,
  formatHomeWatts,
  homeHealthWords,
} from '@whombat/client/home-box';
import type { HomeConnection, HomeOverview } from '@whombat/client/home-box-app';
import { allWhombatsWords, homeHealthChanged } from '@whombat/client/unified';

/** A way into one of the home's own pages. */
export type HomeDoorKey = 'rooms' | 'energy' | 'devices' | 'routine' | 'ask';

/**
 * The doors in their order, each with the page it opens under `/homebox/<key>`: Rooms (the room dashboards), Energy,
 * Devices (where a device that needs a look says why), a new routine, and Ask, the home's assistant page where the person
 * picks which of their Whombats helps (Energy, Devices and Routines carry their own Ask once one does).
 */
export const HOME_DOORS: readonly { key: HomeDoorKey; path: string }[] = [
  { key: 'rooms', path: '/rooms' },
  { key: 'energy', path: '/energy' },
  { key: 'devices', path: '/devices' },
  { key: 'routine', path: '/automations/new' },
  { key: 'ask', path: '/assistant' },
];

/** The minor from which a Home box has Automations, and so a new routine (Home API 2.1). */
const ROUTINES_FROM_MINOR = 1;

/**
 * The doors a home offers: all of them, without New routine on a home too old for automations. Who may do what on each
 * page stays Home's to say there; a door only opens the page.
 */
export function homeDoors(api: { major: number; minor: number } | null): readonly HomeDoorKey[] {
  const routines = !api || api.major > 2 || (api.major === 2 && api.minor >= ROUTINES_FROM_MINOR);
  return HOME_DOORS.filter((d) => d.key !== 'routine' || routines).map((d) => d.key);
}

/** The page a door opens, under the home's own pages. */
export function homeDoorPath(key: HomeDoorKey): string {
  return HOME_DOORS.find((d) => d.key === key)?.path ?? '';
}

/** A room's own page (its dashboard), under the home's own pages. */
export function homeRoomPath(room: string): string {
  return `/rooms/${encodeURIComponent(room)}`;
}

/** How the home is, in its first line: control paused, devices that need a look, or calm. */
export type HomeGlanceTone = 'warn' | 'info' | 'calm';

/** One of the small readings under a home's name. */
export interface HomeGlanceTile {
  key: 'using' | 'lights' | 'open';
  /** “Using now”. */
  label: string;
  /** “1.2 kW”. */
  value: string;
  /** “0.4 kW from the sun”; empty when there is nothing to add. */
  sub: string;
}

export interface HomeGlanceRoom {
  id: string;
  name: string;
  /** “21.5 °C”, or empty in a room without a temperature. */
  temperature: string;
}

/** What a home's card shows, drawn from one read of its overview. */
export interface HomeGlanceView {
  tone: HomeGlanceTone;
  /** “2 devices need a look”, “Control is paused”, “All calm”. */
  state: string;
  /** Where the state line leads: Devices for the devices, the start (its pause card) for a pause; null when calm. */
  statePath: string | null;
  tiles: HomeGlanceTile[];
  /** The rooms inside, in the home's order (floors, then rooms), at most `ROOMS_SHOWN`. */
  rooms: HomeGlanceRoom[];
  /** Rooms left out of `rooms`. */
  moreRooms: number;
}

/** How many rooms a home's card names before “All rooms”. */
export const ROOMS_SHOWN = 6;

/** The words the card's readings need, in the page's language (the web's catalog). */
export interface HomeGlanceWords {
  calm: string;
  using: string;
  /** “0.4 kW from the sun”. */
  fromSun: (power: string) => string;
  lights: string;
  /** “3 on”. */
  lightsOn: (n: string) => string;
  /** “in 2 rooms”. */
  lightsIn: (rooms: number) => string;
  lightsOff: string;
  open: string;
  openNone: string;
}

const formatTemperature = (value: number, locale?: string | null) =>
  `${formatHomeNumber(value, 1, locale)} °C`;

/**
 * A home's card from its overview. Only what Home said: a reading it didn't give is left out, never guessed (no tile
 * for power the home doesn't measure).
 */
export function homeGlanceView(
  overview: Pick<HomeOverview, 'tiles' | 'floors' | 'pause' | 'health'>,
  words: HomeGlanceWords,
  locale?: string | null,
): HomeGlanceView {
  const look = overview.health ? overview.health.notResponding + overview.health.batteryLow : 0;
  const paused = overview.pause?.paused === true;
  const tone: HomeGlanceTone = look > 0 ? 'warn' : paused ? 'info' : 'calm';
  const state =
    look > 0
      ? homeHealthWords(locale).room.look(look)
      : paused
        ? allWhombatsWords(locale).homes.paused
        : words.calm;
  const statePath = look > 0 ? '/devices' : paused ? '' : null;

  const tiles: HomeGlanceTile[] = [];
  const { using, lights, open } = overview.tiles;
  if (using) {
    tiles.push({
      key: 'using',
      label: words.using,
      value: formatHomeWatts(using.watts, locale),
      sub: using.fromSun > 0 ? words.fromSun(formatHomeWatts(using.fromSun, locale)) : '',
    });
  }
  tiles.push({
    key: 'lights',
    label: words.lights,
    value: lights.on > 0 ? words.lightsOn(formatHomeCount(lights.on, locale)) : words.lightsOff,
    sub: lights.on > 0 && lights.rooms > 0 ? words.lightsIn(lights.rooms) : '',
  });
  tiles.push({
    key: 'open',
    label: words.open,
    value: open.count > 0 ? formatHomeCount(open.count, locale) : words.openNone,
    sub: open.count > 0 && open.first ? open.first.name : '',
  });

  const all = overview.floors.flatMap((f) => f.rooms.filter((r) => !r.outside));
  const rooms = all.slice(0, ROOMS_SHOWN).map((r) => ({
    id: r.id,
    name: r.name,
    temperature: r.temperature === null ? '' : formatTemperature(r.temperature, locale),
  }));
  return { tone, state, statePath, tiles, rooms, moreRooms: Math.max(0, all.length - rooms.length) };
}

/* Reading the home ------------------------------------------------------------------------------------------------ */

/** What a home's card knows now: nothing yet, a read (with when), or that its session couldn't say. */
export type HomeGlanceRead =
  | { kind: 'waiting' }
  | { kind: 'read'; overview: HomeOverview; at: number }
  | { kind: 'failed' };

/** How long one read may take before the card says the home didn't answer. */
const READ_DEADLINE_MS = 10_000;

export interface HomeGlanceWatch {
  stop(): void;
}

type OverviewReader = (connection: HomeGlanceConnection) => Promise<HomeOverview | null>;

export type HomeGlanceConnection = Pick<HomeConnection, 'state' | 'subscribe' | 'session' | 'onLive'>;

/**
 * The page's reader: the overview over the home's own session, through Home's API (loaded when first needed). A call
 * the home refuses, or a session that closed meanwhile, throws; the watch takes that as no answer.
 */
export const readHomeOverview: OverviewReader = async (connection) => {
  const { homeAppApi } = await import('@whombat/client/home-box-app');
  return homeAppApi(() => connection.session()).call('overview', {});
};

/**
 * Watches one home while the Inbox shows: reads its overview once its session is open, again when the home says its
 * health, devices or pause changed, never on a timer. Reads never overlap. A session that closes leaves the last read
 * standing; one that never opens leaves the card waiting.
 */
export function watchHomeGlance(
  connection: HomeGlanceConnection,
  onRead: (read: HomeGlanceRead) => void,
  options: { read?: OverviewReader; now?: () => number; deadlineMs?: number } = {},
): HomeGlanceWatch {
  const read = options.read ?? readHomeOverview;
  const now = options.now ?? Date.now;
  const deadlineMs = options.deadlineMs ?? READ_DEADLINE_MS;
  let stopped = false;
  let reading = false;
  let again = false;
  let wasOpen = false;

  const run = async () => {
    if (stopped) return;
    if (reading) {
      again = true;
      return;
    }
    if (connection.state().phase !== 'open') return;
    reading = true;
    again = false;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((done) => {
        timer = setTimeout(() => done(null), deadlineMs);
      });
      const overview = await Promise.race([read(connection), late])
        .catch(() => null)
        .finally(() => clearTimeout(timer));
      if (stopped) return;
      onRead(overview ? { kind: 'read', overview, at: now() } : { kind: 'failed' });
    } finally {
      reading = false;
    }
    if (again && !stopped) void run();
  };

  const offState = connection.subscribe(() => {
    const open = connection.state().phase === 'open';
    if (open && !wasOpen) void run();
    wasOpen = open;
  });
  const offLive = connection.onLive((event) => {
    if (homeHealthChanged(event)) void run();
  });
  wasOpen = connection.state().phase === 'open';
  if (wasOpen) void run();

  return {
    stop() {
      stopped = true;
      offState();
      offLive();
    },
  };
}
