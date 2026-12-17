/**
 * Migrate from Home Assistant in three steps (Home API 2.23; `docs/design-handoff/home-migrate/`): Connect, Bring in
 * and Take over. What each screen says, from the Home box's `migration`, its `import.preview` and `import.review`, and
 * the person's Whombats' `ha.candidates`. Pure and shared by the web and the phone; the pages bring their own reads and
 * buttons. Take over, Hand back and what still needs Home Assistant are in `homeMoveTakeOver.ts`.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type FavouriteRow,
  HA_TOKEN_NAME_PREFIX,
  type HaCandidate,
  type HaCandidates,
  HOME_CLEAR_IMPORT_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type ImportPreview,
  type ImportReview,
  type ImportReviewItem,
  type Migration,
  type Overview,
} from '@whombat/home-api/v2';
import { formatHomeMaker } from '../homeBox/format';
import { formatHomeCount, homeList, homeMoment } from '../homeBox/views';
import { type HomeViewOptions, homeClock, homeDayKey, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { HOME_MOVE_WORDS } from '../i18n/messages/homeMove';
import { HOME_SETUP_WORDS } from '../i18n/messages/homeSetup';
import { fillWords } from './words';

/** A sentence cut around one `{hole}`, so a page can set what goes in it apart (an address in mono). */
export interface HomeMigrateSplit {
  before: string;
  hole: string;
  after: string;
}

/** What one of the person's Whombats said when asked which Home Assistants it reaches. */
export interface HomeMigrateWhombatAnswer {
  device: string;
  name: string;
  /** Its answer; null while it is asked, or when it couldn't answer. */
  answer: HaCandidates | null;
  testing: boolean;
}

/** A Home Assistant reached through a Whombat: which connection there leads to it. */
export interface HomeMigrateVia {
  device: string;
  whombat: string;
  connection: string;
  works: boolean;
}

/** The move's words in the page's language, read when shown. */
export function homeMoveWords(locale?: string | null) {
  return clientTree(locale, HOME_MOVE_WORDS);
}

export type HomeMoveWords = ReturnType<typeof homeMoveWords>;

type Vars = Record<string, string | number>;
/** Fills `{holes}`; one with no value stays as it is. */
export const homeMoveFill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const fill = homeMoveFill;
const words = (o: HomeViewOptions) => homeMoveWords(o.locale);
const loc = (o: HomeViewOptions) => formatLocaleOf(o.locale);
const tz = (o: HomeViewOptions) => (o.timeZone ? { timeZone: o.timeZone } : {});

/** A sentence cut around one `{hole}`, so a page can set what goes in it apart (an address in mono). */
export function homeMoveSplit(text: string, hole: string, value: string, vars: Vars = {}): HomeMigrateSplit {
  const filled = fill(text, vars);
  const at = filled.indexOf(`{${hole}}`);
  if (at < 0) return { before: filled, hole: '', after: '' };
  return { before: filled.slice(0, at), hole: value, after: filled.slice(at + hole.length + 2) };
}

/** `Saturday 5 December`. */
export function homeMoveDay(iso: string, o: HomeViewOptions = {}): string {
  return new Intl.DateTimeFormat(loc(o), { weekday: 'long', day: 'numeric', month: 'long', ...tz(o) }).format(
    new Date(iso),
  );
}

/** `14 December`. */
export function homeMoveDate(iso: string, o: HomeViewOptions = {}): string {
  return new Intl.DateTimeFormat(loc(o), { day: 'numeric', month: 'long', ...tz(o) }).format(new Date(iso));
}

/** “a and b”, or the one there is. */
export function homeMoveAnd(parts: readonly (string | null)[], o: HomeViewOptions = {}): string {
  const have = parts.filter((p): p is string => !!p);
  if (have.length <= 1) return have[0] ?? '';
  if (have.length === 2) return fill(words(o).and, { a: have[0] ?? '', b: have[1] ?? '' });
  return homeList(have, o.locale);
}

/** `8 automations and 2 scenes`, leaving out a kind there is none of. */
export function homeMoveAutomationsScenes(
  automations: number,
  scenes: number,
  o: HomeViewOptions = {},
): string {
  const c = words(o).count;
  return homeMoveAnd(
    [automations > 0 ? c.automations(automations) : null, scenes > 0 ? c.scenes(scenes) : null],
    o,
  );
}

/* Who, which version, where ------------------------------------------------------------------------------------- */

/** The Home API minor the three-step move needs; a Home box below it updates itself first. */
export const HOME_MOVE_MINOR = HOME_CLEAR_IMPORT_MINOR;

/** Whether a Home box moves in three steps (Home API 2.23 or later). */
export function homeMoveSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MOVE_MINOR;
}

/** Whether this role runs the move: owners and admins. Taking control over is the owner's alone. */
export function homeMoveMayRun(role: HomeRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/** The move's screens: the three steps (Bring in has its page after), and what still needs Home Assistant. */
export type HomeMoveScreen = 'connect' | 'bring_in' | 'brought_in' | 'take_over';

/**
 * The screen the move opens on, from where it stands: Connect before a Home Assistant is picked, Bring in until the
 * home is brought in, Brought in where an older app left it after Bring in, and Take over from then on.
 */
export function homeMoveScreen(m: Pick<Migration, 'state' | 'step' | 'takeOver'>): HomeMoveScreen {
  if (m.state === 'shadow' || m.state === 'taking_over' || m.state === 'done') return 'take_over';
  if (m.state === 'not_started') return 'connect';
  if (m.step === 'bring_in') return 'bring_in';
  if (m.step === 'rooms' || m.step === 'choose') return m.takeOver ? 'brought_in' : 'bring_in';
  return 'connect';
}

/** Which of the three steps a screen is. */
export function homeMoveStepOf(screen: HomeMoveScreen): 1 | 2 | 3 {
  return screen === 'connect' ? 1 : screen === 'take_over' ? 3 : 2;
}

export interface HomeMoveHead {
  kick: string;
  steps: { n: 1 | 2 | 3; label: string; state: 'done' | 'current' | 'next' }[];
  /** `Step 2 of 3`, and the step's name, for the bars at phone width. */
  stepOf: string;
  stepName: string;
}

export function homeMoveHead(step: 1 | 2 | 3, o: HomeViewOptions = {}): HomeMoveHead {
  const w = words(o);
  const labels = [w.steps.connect, w.steps.bringIn, w.steps.takeOver];
  return {
    kick: w.kick,
    steps: ([1, 2, 3] as const).map((n) => ({
      n,
      label: labels[n - 1] ?? '',
      state: n < step ? 'done' : n === step ? 'current' : 'next',
    })),
    stepOf: fill(w.stepOf, { n: step }),
    stepName: labels[step - 1] ?? '',
  };
}

/* Step 1: Connect ------------------------------------------------------------------------------------------------ */

export interface HomeMoveConnectRow {
  /** Home Assistant's id, or its address when it has none. */
  key: string;
  name: string;
  /** `Home Assistant 2026.12 at 10.100.20.10:8123`, the address apart. */
  at: HomeMigrateSplit;
  through: string;
  /** The Whombat it goes through first: the one Continue asks for the token. */
  whombat: string;
  via: HomeMigrateVia[];
  ha: string | null;
  url: string;
  state: 'works' | 'cant_use';
  chip: string;
  line: string;
  /** `Burrow HQ also reaches its configuration folder…`, when a Whombat reads its folder; null otherwise. */
  folder: string | null;
}

export interface HomeMoveConnectView {
  title: string;
  lead: string;
  list: string;
  tested: string | null;
  rows: HomeMoveConnectRow[];
  /** The one Home chose by itself: the only Home Assistant that works. Null with none or several. */
  chosen: string | null;
  /** The row picked as the page opens: the first that works. */
  first: string | null;
  testing: boolean;
  /** No Home Assistant reached at all, and nothing being tested: the address and token are the way. */
  none: boolean;
  /** Home Assistants reached, but none can be used: each says why and what to do, and there is nothing to continue with. */
  cant: boolean;
  notHere: string;
  testAgain: string;
  testingLabel: string;
  manual: string;
}

const versionOf = (v: string | null) => (v ? v.split('.').slice(0, 2).join('.') : null);
const addressOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return url;
  }
};

function candidateLine(c: HaCandidate, whombat: string, o: HomeViewOptions): string {
  const w = words(o).connect;
  const n = words(o).count;
  if (c.test.state === 'works') {
    const f = c.test.found;
    return fill(w.found, { rooms: n.rooms(f.rooms), devices: n.devices(f.devices) });
  }
  switch (c.test.problem) {
    case 'not_admin':
      return fill(w.notAdmin, { whombat });
    case 'refused':
      return fill(w.refused, { whombat });
    case 'no_knx':
      // Only a Whombat from before Home moved homes without KNX says this: it needs an update, not the home.
      return fill(w.noKnx, { whombat });
    default:
      return fill(w.noAnswer, { whombat });
  }
}

/** Each Home Assistant the person's Whombats reach, one row each however many Whombats reach it. */
export function homeMoveConnectView(
  answers: readonly HomeMigrateWhombatAnswer[],
  home: string,
  o: HomeViewOptions = {},
): HomeMoveConnectView {
  const w = words(o).connect;
  const groups = new Map<
    string,
    { c: HaCandidate; whombat: string; via: HomeMigrateVia[]; folder: string | null }
  >();
  let checked: string | null = null;
  for (const a of answers) {
    for (const c of a.answer?.candidates ?? []) {
      if (!checked || c.test.checked > checked) checked = c.test.checked;
      const key = c.ha ?? c.url;
      const via: HomeMigrateVia = {
        device: a.device,
        whombat: a.name,
        connection: c.connection,
        works: c.test.state === 'works',
      };
      const folder = c.files?.state === 'ready' ? a.name : null;
      const had = groups.get(key);
      if (!had) groups.set(key, { c, whombat: a.name, via: [via], folder });
      else {
        had.via.push(via);
        had.folder ??= folder;
        // The row speaks of the best way in: one that works before one that doesn't.
        if (via.works && had.c.test.state !== 'works') {
          had.c = c;
          had.whombat = a.name;
        }
      }
    }
  }
  const rows: HomeMoveConnectRow[] = [...groups.entries()].map(([key, g]) => {
    const via = [...g.via].sort((x, y) => Number(y.works) - Number(x.works));
    const others = [...new Set(via.filter((v) => v.whombat !== g.whombat).map((v) => v.whombat))];
    const version = versionOf(g.c.version);
    const address = addressOf(g.c.url);
    return {
      key,
      name: g.c.name,
      at: version
        ? homeMoveSplit(w.at, 'address', address, { version })
        : homeMoveSplit(w.atAddress, 'address', address),
      through: others.length
        ? fill(w.throughTwo, { whombat: g.whombat, other: homeList(others, o.locale) })
        : fill(w.through, { whombat: g.whombat }),
      whombat: g.whombat,
      via,
      ha: g.c.ha,
      url: g.c.url,
      state: g.c.test.state,
      chip: g.c.test.state === 'works' ? w.works : w.cant,
      line: candidateLine(g.c, g.whombat, o),
      folder: g.folder && g.c.test.state === 'works' ? fill(w.folder, { whombat: g.folder }) : null,
    };
  });
  const testing = answers.some((a) => a.testing);
  const working = rows.filter((r) => r.state === 'works');
  const none = !testing && rows.length === 0;
  const cant = !testing && rows.length > 0 && working.length === 0;
  return {
    title: fill(w.title, { home }),
    lead: working.length === 1 ? w.leadOne : none ? w.leadNone : cant ? w.leadCant : w.leadMany,
    list: w.list,
    tested: checked ? fill(w.tested, { time: homeClock(checked, o) }) : null,
    rows,
    chosen: working.length === 1 ? (working[0]?.key ?? null) : null,
    first: working[0]?.key ?? null,
    testing,
    none,
    cant,
    notHere: w.notHere,
    testAgain: w.testAgain,
    testingLabel: w.testing,
    manual: none || cant ? w.manualNone : w.manual,
  };
}

/**
 * Whether going on with the Home Assistant the Home box already reads still takes the move to Bring in: before Bring in,
 * and after Start over, which starts the move again and keeps that Home Assistant.
 */
export function homeMoveToBringIn(m: Pick<Migration, 'state' | 'step'>): boolean {
  return m.state === 'not_started' || (m.state === 'setting_up' && m.step === 'home_assistant');
}

/** What Continue does: the token Home gets, by its name in Home Assistant. */
export function homeMoveTokenLine(home: string, o: HomeViewOptions = {}): { label: string; line: string } {
  const w = words(o).connect;
  return { label: w.what, line: fill(w.whatLine, { token: `${HA_TOKEN_NAME_PREFIX}${home}` }) };
}

/** Under which field the address-and-token form says why it didn't work. */
export function homeMoveManualProblem(
  problem: 'bad_url' | 'unreachable' | 'refused' | 'not_admin' | 'failed',
  o: HomeViewOptions = {},
): { field: 'url' | 'token' | 'form'; text: string } {
  const w = words(o).manual;
  switch (problem) {
    case 'bad_url':
      return { field: 'url', text: w.badUrl };
    case 'unreachable':
      return { field: 'url', text: w.unreachable };
    case 'refused':
      return { field: 'token', text: w.refused };
    case 'not_admin':
      return { field: 'token', text: w.notAdmin };
    default:
      return { field: 'form', text: words(o).failed };
  }
}

/** Whether an address can be a Home Assistant's: http or https, with a host. */
export function homeMoveUrlOk(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.length > 0;
  } catch {
    return false;
  }
}

/* Step 2: Bring in ----------------------------------------------------------------------------------------------- */

export type HomeMoveIcon =
  | 'home'
  | 'cable'
  | 'help'
  | 'alert'
  | 'zap'
  | 'sparkles'
  | 'ha'
  | 'dash'
  | 'star'
  | 'eye'
  | 'check'
  | 'bulb'
  | 'merge'
  | 'layers'
  | 'thermo';

export interface HomeMoveRow {
  key: string;
  icon: HomeMoveIcon | null;
  tone: 'ok' | 'warn' | null;
  title: string;
  /** The line under it; `mono` cuts it around an address set apart. */
  line: string | null;
  mono: HomeMigrateSplit | null;
  count: string | null;
}

export interface HomeMoveFloorView {
  key: string;
  name: string;
  line: string;
  rooms: { room: string; name: string; devices: string }[];
}

export interface HomeMoveCard {
  title: string;
  sub: string | null;
  rows: HomeMoveRow[];
}

export interface HomeMoveBringInView {
  title: string;
  lead: string;
  /** `Read from Home Assistant and its configuration folder at 10:13`, and what the folder added, if anything. */
  read: string;
  yaml: string | null;
  rooms: { title: string; sub: string; floors: HomeMoveFloorView[]; note: string | null };
  devices: HomeMoveCard;
  look: HomeMoveCard | null;
  routines: HomeMoveCard | null;
  leftOut: HomeMoveCard;
  /** Bring in N devices; Bring in when it adds no device but the home isn't brought in yet. */
  submit: string;
  adds: number;
  nothingNew: string;
}

const MODBUS = new Set(['victron', 'charger', 'menerga']);

/** The rooms the Home box has, by floor, each with its devices. */
export function homeMoveFloors(
  overview: Pick<Overview, 'floors'> | null | undefined,
  o: HomeViewOptions = {},
): HomeMoveFloorView[] {
  const w = words(o);
  return (overview?.floors ?? []).map((f) => ({
    key: f.id,
    name: f.name,
    line: fill(w.bringIn.floorLine, {
      rooms: w.count.rooms(f.rooms.length),
      devices: w.count.devices(f.rooms.reduce((n, r) => n + r.devices, 0)),
    }),
    rooms: f.rooms.map((r) => ({ room: r.id, name: r.name, devices: formatHomeCount(r.devices, o.locale) })),
  }));
}

/**
 * What Bring in brings, before it does: the rooms (by floor where the Home box has them already, else as many as Home
 * Assistant has), devices by maker, what needs a look, the routines and scenes, and what stays out.
 */
export function homeMoveBringInView(
  p: ImportPreview,
  overview: Pick<Overview, 'floors'> | null | undefined,
  o: HomeViewOptions = {},
): HomeMoveBringInView {
  const all = words(o);
  const w = all.bringIn;
  const n = all.count;
  const nouns = clientTree(o.locale, HOME_BOX_WORDS).kindNouns as Record<string, (count: number) => string>;
  const makers = clientTree(o.locale, HOME_SETUP_WORDS).sources.makers as Record<string, string>;
  const kinds = (m: ImportPreview['makers'][number]) =>
    m.kinds
      .map((k) => {
        const noun = nouns[k.kind];
        return noun ? `${formatHomeCount(k.count, o.locale)} ${noun(k.count)}` : null;
      })
      .filter((x): x is string => x !== null)
      .join(', ');
  const devices: HomeMoveRow[] = p.makers.map((m) => {
    const modbus = MODBUS.has(m.maker);
    const title = modbus
      ? (makers[m.maker] ?? formatHomeMaker(m.maker, o.locale))
      : formatHomeMaker(m.maker, o.locale);
    return {
      key: m.maker,
      icon: null,
      tone: null,
      title,
      line: modbus ? w.modbusLine : kinds(m) || null,
      mono:
        m.maker === 'knx' && p.knxInterface ? homeMoveSplit(w.knxThrough, 'address', p.knxInterface) : null,
      count: modbus ? n.values(m.values) : n.devices(m.devices),
    };
  });
  const lookRows: HomeMoveRow[] = p.needsLook.map((l, i) =>
    l.look === 'no_room'
      ? {
          key: `look-${i}`,
          icon: 'help',
          tone: 'warn',
          title: w.noRoom(l.devices),
          line: w.noRoomLine,
          mono: null,
          count: null,
        }
      : {
          key: `look-${i}`,
          icon: 'alert',
          tone: 'warn',
          title: w.twice(l.addresses.length),
          line: fill(w.twiceLine, {
            names: homeList(l.names, o.locale),
            addresses: homeList(l.addresses, o.locale),
          }),
          mono: null,
          count: null,
        },
  );
  let routines: HomeMoveCard | null = null;
  const a = p.automations;
  if (a && (a.inHomeAssistant.automations > 0 || a.inHomeAssistant.scenes > 0)) {
    const rows: HomeMoveRow[] = [];
    if (a.ownVersions > 0)
      rows.push({
        key: 'become',
        icon: 'zap',
        tone: 'ok',
        title: w.become(a.ownVersions),
        line: w.becomeLine,
        mono: null,
        count: null,
      });
    if (a.sceneButtons > 0)
      rows.push({
        key: 'scenes',
        icon: 'sparkles',
        tone: 'ok',
        title: w.scenes(a.sceneButtons),
        line: null,
        mono: null,
        count: null,
      });
    const stays = a.stay.automations + a.stay.scenes;
    if (stays > 0)
      rows.push({
        key: 'stay',
        icon: 'ha',
        tone: null,
        title: w.stay(stays, { what: homeMoveAutomationsScenes(a.stay.automations, a.stay.scenes, o) }),
        line: w.stayLine,
        mono: null,
        count: null,
      });
    routines = {
      title: w.routines,
      sub: fill(w.routinesSub, {
        what: homeMoveAutomationsScenes(a.inHomeAssistant.automations, a.inHomeAssistant.scenes, o),
      }),
      rows,
    };
  }
  const left = (what: string) => p.leftOut.find((l) => l.what === what)?.count ?? 0;
  const leftRow = (key: string, title: string, line: string): HomeMoveRow => ({
    key,
    icon: null,
    tone: null,
    title,
    line,
    mono: null,
    count: null,
  });
  const leftOut: HomeMoveRow[] = [];
  if (left('zigbee')) leftOut.push(leftRow('zigbee', n.zigbee(left('zigbee')), w.zigbeeLine));
  if (left('cloud')) leftOut.push(leftRow('cloud', n.cloud(left('cloud')), w.cloudLine));
  if (left('other')) leftOut.push(leftRow('other', n.other(left('other')), w.zigbeeLine));
  leftOut.push(leftRow('rest', w.rest, w.restLine));
  const floors = homeMoveFloors(overview, o);
  const yaml = p.sources?.files ? (p.sources.fromFiles?.yamlEntities ?? 0) : 0;
  return {
    title: w.title,
    lead: w.lead,
    read: fill(p.sources?.files ? w.read : w.readLive, { time: homeClock(p.readAt, o) }),
    yaml: yaml > 0 ? w.yaml(yaml) : null,
    rooms: {
      title: w.rooms,
      sub: fill(w.roomsSub, { rooms: n.rooms(p.rooms), floors: n.floors(p.floors) }),
      floors,
      note: floors.length === 0 ? w.roomsAsHa : null,
    },
    devices: { title: w.devices, sub: n.devices(p.devices), rows: devices },
    look: lookRows.length ? { title: w.look, sub: w.lookSub, rows: lookRows } : null,
    routines,
    leftOut: { title: w.leftOut, sub: null, rows: leftOut },
    submit: p.adds > 0 ? w.submit(p.adds) : all.steps.bringIn,
    adds: p.adds,
    nothingNew: w.nothingNew,
  };
}

/** Whether a preview is too old to bring in, so Home reads again first. */
export function homeMoveStale(p: Pick<ImportPreview, 'until'>, now: Date = new Date()): boolean {
  return new Date(p.until).getTime() <= now.getTime() + 15_000;
}

/** `Read again at 10:44: the last read was too old…`. */
export function homeMoveFreshLine(p: Pick<ImportPreview, 'readAt'>, o: HomeViewOptions = {}): string {
  return fill(words(o).bringIn.fresh, { time: homeClock(p.readAt, o) });
}

/* Step 2: Brought in --------------------------------------------------------------------------------------------- */

/**
 * The line about the person's favourites right after their Bring in: they had some already and keep them, or Bring in
 * made them from their Home Assistant start page. Null when they have none, or the app didn't see Bring in run.
 */
export function homeMoveFavouritesLine(
  before: readonly FavouriteRow[] | null,
  after: readonly FavouriteRow[] | null,
  o: HomeViewOptions = {},
): string | null {
  if (!before || !after) return null;
  const w = words(o);
  if (before.length > 0) return w.broughtIn.favKept;
  if (after.length === 0) return null;
  const values = after.filter((f) => f.kind === 'value');
  const scenes = after.length - values.length;
  const lights = values.every((v) => v.kind === 'value' && v.deviceKind === 'light');
  const things = values.length
    ? lights
      ? w.count.lights(values.length)
      : w.count.devices(values.length)
    : null;
  return fill(w.broughtIn.fav, {
    what: homeMoveAnd([things, scenes > 0 ? w.count.scenes(scenes) : null], o),
  });
}

/** What a Change on a guess does: another room, the device's own page, the room's own page, or Keep apart. */
export type HomeMoveChange = 'place' | 'device' | 'room' | 'apart' | null;

export interface HomeMoveGuessView {
  item: string;
  icon: HomeMoveIcon;
  title: string;
  /** Where the device comes from (`KNX 1/3/2`), in mono. */
  src: string | null;
  /** Home's reason, or who changed it and when. */
  says: string;
  by: string | null;
  /** The room it is in now (a device's), for the room picker. */
  device: string | null;
  room: string | null;
  change: HomeMoveChange;
  checked: boolean;
}

export interface HomeMoveRoomGuesses {
  room: string;
  name: string;
  devices: string;
  guesses: HomeMoveGuessView[];
}

export interface HomeMoveBroughtInView {
  title: string;
  sub: string | null;
  lead: string;
  rooms: string;
  roomsSub: string | null;
  floors: { key: string; name: string; line: string; rooms: HomeMoveRoomGuesses[] }[];
  /** Guesses about devices in no room. */
  loose: { title: string; guesses: HomeMoveGuessView[] } | null;
  /** That Home only reads until Take over; null once Take over began (Bring in again on a home Home runs). */
  quiet: string | null;
}

/** The room a guess sits under: its device's, or the room it is about. */
function guessRoom(i: ImportReviewItem): string | null {
  if (i.target.kind === 'device') return i.target.room?.room ?? null;
  if (i.target.kind === 'room') return i.target.room;
  return null;
}

/**
 * One of Bring in's guesses, in place under its room. `you` is the person's own name on the Home box, so their own
 * changes say “by you”; `where` says where a device comes from; `before` is the room a device was in before this
 * person moved it, while the page remembers it.
 */
export function homeMoveGuessView(
  i: ImportReviewItem,
  o: HomeViewOptions & {
    you?: string | null;
    where?: (device: string) => string | null;
    before?: (item: string) => string | null;
  } = {},
): HomeMoveGuessView {
  const w = words(o).guess;
  const t = i.target;
  const mine = !!o.you && i.checked?.by === o.you;
  let by: string | null = null;
  let says = i.says;
  const changed = i.checked && i.checked.answer !== 'right' ? i.checked : null;
  if (changed) {
    const time = homeClock(changed.at, o);
    if (changed.answer === 'changed') {
      by = mine ? fill(w.movedBy, { time }) : fill(w.movedByName, { name: changed.by, time });
      const was = o.before?.(i.item);
      if (was) says = fill(w.movedFrom, { room: was });
    } else {
      by = mine ? fill(w.apartBy, { time }) : fill(w.apartByName, { name: changed.by, time });
      says = w.apart;
    }
  }
  const merge = i.kind === 'merge' && i.why === 'rooms_made_one';
  const title =
    t.kind === 'room' && i.why === 'floor' && t.floor
      ? fill(w.floor, { floor: t.floor.name })
      : merge
        ? w.merged
        : t.name;
  let change: HomeMoveChange = null;
  if (merge) change = changed ? null : 'apart';
  else if (t.kind === 'device') change = i.why === 'sensor_kind' ? 'device' : 'place';
  else if (t.kind === 'room') change = 'room';
  return {
    item: i.item,
    icon: changed
      ? 'check'
      : merge
        ? 'merge'
        : i.why === 'floor'
          ? 'layers'
          : i.why === 'sensor_kind'
            ? 'thermo'
            : t.kind === 'device'
              ? 'bulb'
              : 'help',
    title,
    src: t.kind === 'device' ? (o.where?.(t.device) ?? null) : null,
    says,
    by,
    device: t.kind === 'device' ? t.device : null,
    room: guessRoom(i),
    change,
    checked: !!changed,
  };
}

/**
 * Brought in: the rooms by floor, with Home's guesses under the room each is about. A guess counts as right unless
 * someone changes it. `state` is the move's, so the page says Home only reads only while it does.
 */
export function homeMoveBroughtInView(
  overview: Pick<Overview, 'floors' | 'devices'> | null | undefined,
  review: Pick<ImportReview, 'items'> | null | undefined,
  at: string | null,
  o: HomeViewOptions & {
    you?: string | null;
    where?: (device: string) => string | null;
    before?: (item: string) => string | null;
    state?: Migration['state'] | null;
  } = {},
): HomeMoveBroughtInView {
  const all = words(o);
  const w = all.broughtIn;
  const items = (review?.items ?? []).filter((i) => i.kind !== 'note');
  const guesses = items.map((i) => homeMoveGuessView(i, o));
  const byRoom = new Map<string, HomeMoveGuessView[]>();
  const loose: HomeMoveGuessView[] = [];
  for (const g of guesses) {
    if (!g.room) {
      loose.push(g);
      continue;
    }
    const list = byRoom.get(g.room) ?? [];
    list.push(g);
    byRoom.set(g.room, list);
  }
  const placed = new Set<string>();
  const floors = (overview?.floors ?? []).map((f) => ({
    key: f.id,
    name: f.name,
    line: fill(all.bringIn.floorLine, {
      rooms: all.count.rooms(f.rooms.length),
      devices: all.count.devices(f.rooms.reduce((n, r) => n + r.devices, 0)),
    }),
    rooms: f.rooms.map((r) => {
      placed.add(r.id);
      return {
        room: r.id,
        name: r.name,
        devices: formatHomeCount(r.devices, o.locale),
        guesses: byRoom.get(r.id) ?? [],
      };
    }),
  }));
  // A guess about a room the overview doesn't have (any more) stays in sight with those in no room.
  for (const [room, list] of byRoom) if (!placed.has(room)) loose.push(...list);
  const rooms = (overview?.floors ?? []).reduce((n, f) => n + f.rooms.length, 0);
  return {
    title: w.title,
    sub: at
      ? fill(w.sub, {
          devices: all.count.devices(overview?.devices ?? 0),
          rooms: all.count.rooms(rooms),
          when: homeMoment(at, o),
        })
      : null,
    lead: w.lead,
    rooms: w.rooms,
    roomsSub: guesses.length ? fill(w.roomsSub, { guesses: all.count.guesses(guesses.length) }) : null,
    floors,
    loose: loose.length ? { title: w.noRoom, guesses: loose } : null,
    quiet: o.state === 'taking_over' || o.state === 'done' ? null : w.quiet,
  };
}

/* Start over ----------------------------------------------------------------------------------------------------- */

export interface HomeMoveStartOverView {
  title: string;
  text: string;
  removes: string;
  counts: { key: string; n: string; noun: string }[];
  more: string;
  understand: string;
  submit: string;
  cancel: string;
}

/** What Start over removes, by kind, from a `migration.clearImport` preview. */
export function homeMoveStartOverView(
  r: { devices: number; rooms: number; floors: number; rules: number; scenes: number; dashboards: number },
  o: HomeViewOptions = {},
): HomeMoveStartOverView {
  const all = words(o);
  const w = all.startOver;
  const kinds = [
    ['devices', r.devices, w.devices],
    ['rooms', r.rooms, w.rooms],
    ['floors', r.floors, w.floors],
    ['routines', r.rules, w.routines],
    ['scenes', r.scenes, w.scenes],
    ['dashboards', r.dashboards, w.dashboards],
  ] as const;
  return {
    title: w.title,
    text: w.text,
    removes: w.removes,
    counts: kinds
      .filter(([key, n]) => n > 0 || key === 'devices' || key === 'rooms')
      .map(([key, n, noun]) => ({ key, n: formatHomeCount(n, o.locale), noun: noun(n) })),
    more: `${w.also} ${w.keeps}`,
    understand: w.understand,
    submit: w.submit,
    cancel: all.cancel,
  };
}

/** Whether two previews count the same things, so a confirmation made for one holds for the other. */
export function homeMoveSameCounts(
  a: { devices: number; rooms: number; floors: number; rules: number; scenes: number; dashboards: number },
  b: { devices: number; rooms: number; floors: number; rules: number; scenes: number; dashboards: number },
): boolean {
  return (['devices', 'rooms', 'floors', 'rules', 'scenes', 'dashboards'] as const).every(
    (k) => a[k] === b[k],
  );
}

export function homeMoveInWhen(iso: string, o: HomeViewOptions = {}): string {
  const w = words(o).when;
  const now = o.now ?? new Date();
  if (homeDayKey(new Date(iso), o) === homeDayKey(now, o)) return fill(w.today, { time: homeClock(iso, o) });
  return fill(w.day, { day: homeSince(iso, o) });
}

export function homeMigrateProblemText(error: unknown, o: HomeViewOptions = {}): string {
  const w = words(o).problems;
  const e = (error as { error?: { code?: string; problem?: string; need?: string } } | null)?.error;
  if (e?.code === 'migration' && e.problem === 'not_in_shadow') return w.notReading;
  if (e?.code === 'migration' && e.problem && Object.hasOwn(w, e.problem))
    return w[e.problem as keyof typeof w];
  if (e?.code === 'not_allowed' && e.need === 'owner') return w.owner;
  return w.other;
}
