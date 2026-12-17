/**
 * The move from Home Assistant in the apps (docs/decisions/home.md, `docs/design-handoff/home-migrate/`): what each of
 * its screens says, from the Home box's `migration` and the Whombats' `ha.candidates`. Pure and shared by the web and
 * the phone; the pages bring their own reads and buttons.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  HA_TOKEN_NAME_PREFIX,
  type HaCandidate,
  type HaCandidates,
  HOME_MIGRATION_MINOR,
  type HomeApiVersion,
  type HomeCallOutput,
  type HomeRole,
  type ImportPreview,
  type ImportReview,
  MIGRATION_GOOD_DAYS,
  MIGRATION_STEPS,
  type Migration,
  type MigrationCard,
  type MigrationStep,
  type Overview,
  type RuleRow,
  type ShadowWeek,
  type TakeOverGroup,
  type TakeOverState,
  WHOLE_HOME_GROUP,
} from '@whombat/home-api/v2';
import { formatHomeMaker, formatHomeNumber } from '../homeBox/format';
import { type HomeRuleHold, homeRuleHeldBySuggestion } from '../homeBox/ruleChecks';
import { formatHomeCount, homeList, homeMoment } from '../homeBox/views';
import { type HomeViewOptions, homeClock, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { HOME_SETUP_WORDS } from '../i18n/messages/homeSetup';
import { type HomeMigrateFlowStep, homeMigrateFlowSteps } from './moveAi';
import { fillWords, homeMigrateWords } from './words';

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeMigrateWords(o.locale);
const loc = (o: HomeViewOptions) => formatLocaleOf(o.locale);
const tz = (o: HomeViewOptions) => (o.timeZone ? { timeZone: o.timeZone } : {});

/** `99.4 %`: a score with one decimal and the space the design writes; a full score is `100 %`, which fits a day. */
export function formatMigratePercent(value: number, locale?: string | null): string {
  return `${formatHomeNumber(value, value >= 100 ? 0 : 1, locale)} %`;
}

/** `Saturday 5 December`. */
function longDay(iso: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(loc(o), { weekday: 'long', day: 'numeric', month: 'long', ...tz(o) }).format(
    new Date(iso),
  );
}

/** `6 December`, from a timestamp or a home day (`2026-12-06`). */
function dayMonth(at: string, o: HomeViewOptions): string {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(at) ? new Date(`${at}T12:00:00Z`) : new Date(at);
  const zone = /^\d{4}-\d{2}-\d{2}$/.test(at) ? { timeZone: 'UTC' } : tz(o);
  return new Intl.DateTimeFormat(loc(o), { day: 'numeric', month: 'long', ...zone }).format(date);
}

/** A sentence cut around one `{hole}`, so a page can set what goes in it apart (an address in mono). */
export interface HomeMigrateSplit {
  before: string;
  hole: string;
  after: string;
}

function split(text: string, hole: string, value: string, vars: Vars = {}): HomeMigrateSplit {
  const filled = fill(text, vars);
  const at = filled.indexOf(`{${hole}}`);
  if (at < 0) return { before: filled, hole: '', after: '' };
  return { before: filled.slice(0, at), hole: value, after: filled.slice(at + hole.length + 2) };
}

/* Who, which version, where ------------------------------------------------------------------------------------- */

/** Whether a Home box moves from Home Assistant: Home API 2 from the minor that brought the move. */
export function homeMigrationSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MIGRATION_MINOR;
}

/** Whether this role runs the move (owners and admins; taking control over is the owner's alone). */
export function homeMigrateMayRun(role: HomeRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/** The wizard's screens: its four steps, then Shadow, then Take over (which also shows the move once it's done). */
export type HomeMigrateScreen = MigrationStep | 'shadow' | 'take_over';

/** Where the wizard opens for the move as it stands: where it was left, or Shadow, or Take over. */
export function homeMigrateScreen(m: Pick<Migration, 'state' | 'step'>): HomeMigrateScreen {
  if (m.state === 'shadow') return 'shadow';
  if (m.state === 'taking_over' || m.state === 'done') return 'take_over';
  return m.step ?? 'home_assistant';
}

/** The readiness page can open the plan as soon as Bring in supplies one, without advancing the wizard. */
export function homeMigrateCanPreviewTakeOver(
  screen: HomeMigrateScreen,
  plan: Migration['takeOver'],
  moveIn: boolean,
): boolean {
  if (plan === null) return false;
  return (
    screen === 'shadow' || screen === 'choose' || (moveIn && (screen === 'rooms' || screen === 'bring_in'))
  );
}

/** The step before this one, for Back; null on the first. */
export function homeMigratePrevStep(step: MigrationStep): MigrationStep | null {
  const i = MIGRATION_STEPS.indexOf(step);
  return i > 0 ? (MIGRATION_STEPS[i - 1] ?? null) : null;
}

/** A refusal of the Home box, in words: the move's own problems, the owner's step, anything else. */
export function homeMigrateProblemText(error: unknown, o: HomeViewOptions = {}): string {
  const w = words(o).problems;
  const e = (error as { error?: { code?: string; problem?: string; need?: string } } | null)?.error;
  if (e?.code === 'migration' && e.problem && e.problem in w) return w[e.problem as keyof typeof w];
  if (e?.code === 'not_allowed' && e.need === 'owner') return w.owner;
  return w.other;
}

/* The steps' head ------------------------------------------------------------------------------------------------ */

export interface HomeMigrateStepView {
  step: HomeMigrateFlowStep;
  n: number;
  label: string;
  state: 'done' | 'now' | 'later';
}

export interface HomeMigrateStepsView {
  kick: string;
  steps: HomeMigrateStepView[];
  /** `Step 2 of 4`, or `Step 3 of 5` with the AI move. */
  stepOf: string;
  now: string;
}

/**
 * The stepper: the Home box's four steps, or five with the AI move's Sort it out between Bring in and Rooms and devices
 * (`withSort`, for owners and admins on a Home box that has it).
 */
export function homeMigrateStepsView(
  step: HomeMigrateFlowStep,
  o: HomeViewOptions = {},
  withSort = step === 'sort',
): HomeMigrateStepsView {
  const w = words(o);
  const all = homeMigrateFlowSteps(withSort);
  const at = all.indexOf(step);
  return {
    kick: w.kick,
    steps: all.map((s, i) => ({
      step: s,
      n: i + 1,
      label: w.steps[s],
      state: i < at ? 'done' : i === at ? 'now' : 'later',
    })),
    stepOf: fill(withSort ? w.stepOf5 : w.stepOf, { n: at + 1 }),
    now: w.steps[step],
  };
}

/* Step 1: which Home Assistant ----------------------------------------------------------------------------------- */

/** One of the person's Whombats and what it said when asked for its Home Assistants. */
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

export interface HomeMigratePickRow {
  /** Home Assistant's id, or its address when it has none. */
  key: string;
  name: string;
  /** `Home Assistant 2026.12 at 10.100.20.10:8123`, the address apart. */
  at: HomeMigrateSplit;
  /** `Through Burrow HQ`, or `Through Burrow HQ, and Riverside too`. */
  through: string;
  /** Every Whombat that reaches it, the one Continue asks first. */
  via: HomeMigrateVia[];
  ha: string | null;
  url: string;
  state: 'works' | 'cant_use' | 'testing';
  chip: string;
  line: string;
}

export interface HomeMigratePickView {
  title: string;
  lead: string;
  list: string;
  /** `Tested at 10:12`; null while nothing was tested yet. */
  tested: string | null;
  rows: HomeMigratePickRow[];
  /** The row picked when the page opens: the first that works. */
  first: string | null;
  testing: boolean;
  /** When no Whombat reaches a Home Assistant at all. */
  none: string | null;
  notHere: string;
  testAgain: string;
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
  const w = words(o).pick;
  if (c.test.state === 'works') {
    const f = c.test.found;
    // An older Whombat offered only homes with KNX and leaves `knx` out.
    const knx = f.knx === false ? [] : [w.knx];
    return [w.admin, ...knx, fill(w.found, { rooms: w.rooms(f.rooms), devices: w.devices(f.devices) })].join(
      ' · ',
    );
  }
  switch (c.test.problem) {
    case 'not_admin':
      return fill(w.notAdmin, { whombat });
    case 'refused':
      return fill(w.refused, { whombat });
    case 'no_knx':
      return w.noKnx;
    default:
      return fill(w.noAnswer, { whombat });
  }
}

/** Each Home Assistant the person's Whombats reach, one row each however many Whombats reach it. */
export function homeMigratePickView(
  answers: readonly HomeMigrateWhombatAnswer[],
  home: string,
  o: HomeViewOptions = {},
): HomeMigratePickView {
  const w = words(o).pick;
  const groups = new Map<string, { c: HaCandidate; whombat: string; via: HomeMigrateVia[] }>();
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
      const had = groups.get(key);
      if (!had) groups.set(key, { c, whombat: a.name, via: [via] });
      else {
        had.via.push(via);
        // The row speaks of the best way in: one that works before one that doesn't.
        if (via.works && had.c.test.state !== 'works') {
          had.c = c;
          had.whombat = a.name;
        }
      }
    }
  }
  const rows: HomeMigratePickRow[] = [...groups.entries()].map(([key, g]) => {
    const via = [...g.via].sort((x, y) => Number(y.works) - Number(x.works));
    const others = via.filter((v) => v.whombat !== g.whombat).map((v) => v.whombat);
    const version = versionOf(g.c.version);
    const address = addressOf(g.c.url);
    return {
      key,
      name: g.c.name,
      at: version ? split(w.at, 'address', address, { version }) : split(w.atNoVersion, 'address', address),
      through: others.length
        ? fill(w.throughTwo, { whombat: g.whombat, other: homeList([...new Set(others)], o.locale) })
        : fill(w.through, { whombat: g.whombat }),
      via,
      ha: g.c.ha,
      url: g.c.url,
      state: g.c.test.state,
      chip: g.c.test.state === 'works' ? w.works : w.cant,
      line: candidateLine(g.c, g.whombat, o),
    };
  });
  const testing = answers.some((a) => a.testing);
  return {
    title: fill(w.h1, { home }),
    lead: w.lead,
    list: w.list,
    tested: checked ? fill(w.tested, { time: homeClock(checked, o) }) : null,
    rows,
    first: rows.find((r) => r.state === 'works')?.key ?? null,
    testing,
    none: !testing && rows.length === 0 ? w.none : null,
    notHere: w.notHere,
    testAgain: w.testAgain,
  };
}

/** What Continue does, for the row picked: the Whombat that makes the token, and the token's name. */
export function homeMigrateTokenLine(row: HomeMigratePickRow, home: string, o: HomeViewOptions = {}): string {
  const via = row.via.find((v) => v.works) ?? row.via[0];
  return fill(words(o).pick.tokenLine, {
    whombat: via?.whombat ?? '',
    token: `${HA_TOKEN_NAME_PREFIX}${home}`,
  });
}

/* Step 2: Bring in ----------------------------------------------------------------------------------------------- */

export type HomeMigrateIcon =
  | 'cable'
  | 'plug'
  | 'battery'
  | 'zap'
  | 'drop'
  | 'help'
  | 'alert'
  | 'sparkles'
  | 'swap'
  | 'ear'
  | 'check';

export interface HomeMigrateListRow {
  key: string;
  icon: HomeMigrateIcon | null;
  tone: 'ok' | 'warn' | null;
  title: string;
  lines: string[];
  /** The KNX interface, set apart in mono. */
  mono: HomeMigrateSplit | null;
  count: string | null;
}

export interface HomeMigrateBringInView {
  title: string;
  read: string;
  groups: { key: string; label: string; rows: HomeMigrateListRow[]; quiet: boolean }[];
  submit: string | null;
  nothingNew: string;
  until: string;
}

const MODBUS_ICON: Record<string, HomeMigrateIcon> = { victron: 'battery', charger: 'zap', menerga: 'drop' };

export function homeMigrateBringInView(p: ImportPreview, o: HomeViewOptions = {}): HomeMigrateBringInView {
  const w = words(o).bringIn;
  const nouns = clientTree(o.locale, HOME_BOX_WORDS).kindNouns;
  const makers = clientTree(o.locale, HOME_SETUP_WORDS).sources.makers;
  const kinds = (maker: string) =>
    (p.makers.find((m) => m.maker === maker)?.kinds ?? [])
      .map((k) => `${formatHomeCount(k.count, o.locale)} ${nouns[k.kind](k.count)}`)
      .join(', ');
  const devices: HomeMigrateListRow[] = [];
  for (const m of p.makers) {
    if (m.maker === 'knx')
      devices.push({
        key: 'knx',
        icon: 'cable',
        tone: null,
        title: formatHomeMaker('knx', o.locale),
        lines: [kinds('knx')],
        mono: p.knxInterface ? split(w.knxThrough, 'address', p.knxInterface) : null,
        count: w.nDevices(m.devices),
      });
    else if (m.maker === 'shelly')
      devices.push({
        key: 'shelly',
        icon: 'plug',
        tone: null,
        title: formatHomeMaker('shelly', o.locale),
        lines: [kinds('shelly')],
        mono: null,
        count: w.nDevices(m.devices),
      });
    else
      devices.push({
        key: m.maker,
        icon: MODBUS_ICON[m.maker] ?? 'plug',
        tone: null,
        title: (makers as Record<string, string>)[m.maker] ?? formatHomeMaker(m.maker, o.locale),
        lines: [w.modbusLine],
        mono: null,
        count: w.nValues(m.values),
      });
  }
  const look: HomeMigrateListRow[] = p.needsLook.map((n, i) =>
    n.look === 'no_room'
      ? {
          key: `look-${i}`,
          icon: 'help',
          tone: 'warn',
          title: w.noRoom(n.devices),
          lines: [w.noRoomLine],
          mono: null,
          count: null,
        }
      : {
          key: `look-${i}`,
          icon: 'alert',
          tone: 'warn',
          title: w.twice(n.addresses.length),
          lines: [
            fill(w.twiceLine, {
              names: homeList(n.names, o.locale),
              addresses: homeList(n.addresses, o.locale),
            }),
          ],
          mono: null,
          count: null,
        },
  );
  const auto: HomeMigrateListRow[] = [];
  const a = p.automations;
  if (a) {
    if (a.inHomeAssistant.automations > 0)
      auto.push({
        key: 'automations',
        icon: 'zap',
        tone: 'ok',
        title: w.automations(a.inHomeAssistant.automations),
        lines: [
          a.ownVersions > 0
            ? fill(w.autoLine, { own: a.ownVersions, all: a.inHomeAssistant.automations })
            : w.autoLineNone,
        ],
        mono: null,
        count: null,
      });
    if (a.inHomeAssistant.scenes > 0)
      auto.push({
        key: 'scenes',
        icon: 'sparkles',
        tone: 'ok',
        title: w.scenes(a.inHomeAssistant.scenes),
        lines: [a.sceneButtons > 0 ? fill(w.scenesLine, { own: a.sceneButtons }) : w.scenesLineNone],
        mono: null,
        count: null,
      });
    const stay = [
      a.stay.automations > 0 ? w.automations(a.stay.automations) : null,
      a.stay.scenes > 0 ? w.scenes(a.stay.scenes) : null,
    ].filter((x): x is string => x !== null);
    if (stay.length)
      auto.push({
        key: 'stay',
        icon: 'swap',
        tone: null,
        title: w.stays(a.stay.automations + a.stay.scenes, {
          what: stay.length === 2 ? fill(w.and, { a: stay[0] ?? '', b: stay[1] ?? '' }) : (stay[0] ?? ''),
        }),
        lines: [w.staysLine],
        mono: null,
        count: null,
      });
  }
  const count = (what: string) => p.leftOut.find((l) => l.what === what)?.count ?? 0;
  const left = (key: string, title: string, line: string): HomeMigrateListRow => ({
    key,
    icon: null,
    tone: null,
    title,
    lines: [line],
    mono: null,
    count: null,
  });
  const leftOut: HomeMigrateListRow[] = [];
  if (count('zigbee')) leftOut.push(left('zigbee', w.zigbee(count('zigbee')), w.leftOutLine));
  if (count('cloud')) leftOut.push(left('cloud', w.cloud(count('cloud')), w.cloudLine));
  // A Home box before 2.4 says nothing of its own versions: its automations and scenes are left out.
  if (!a && count('automations'))
    leftOut.push(left('automations', w.automations(count('automations')), w.leftOutLine));
  if (!a && count('scenes')) leftOut.push(left('scenes', w.scenes(count('scenes')), w.leftOutLine));
  if (count('other')) leftOut.push(left('other', w.other(count('other')), w.leftOutLine));
  leftOut.push(left('rest', w.rest, w.restLine));
  return {
    title: fill(w.title, {
      floors: w.floors(p.floors),
      rooms: w.rooms(p.rooms),
      devices: w.devices(p.devices),
    }),
    read: fill(w.read, { values: w.values(p.values), time: homeClock(p.readAt, o) }),
    groups: [
      { key: 'devices', label: w.kinds, rows: devices, quiet: false },
      { key: 'look', label: w.look, rows: look, quiet: false },
      { key: 'auto', label: w.auto, rows: auto, quiet: false },
      { key: 'left', label: w.leftOut, rows: leftOut, quiet: true },
    ].filter((g) => g.rows.length > 0),
    // A Home API 2.22 preview also saves dashboards and light identities. A home with only
    // API-controlled lights (or a second import) can have no new native devices at all.
    submit: p.adds > 0 ? w.submit(p.adds) : p.sources ? words(o).steps.bring_in : null,
    nothingNew: w.nothingNew,
    until: fill(w.until, { time: homeClock(p.until, o) }),
  };
}

/* Step 3: rooms and devices -------------------------------------------------------------------------------------- */

export interface HomeMigrateFloorView {
  key: string;
  name: string;
  line: string;
  rooms: { room: string; name: string; devices: string; guessed: string | null }[];
}

export interface HomeMigrateRoomsView {
  sub: string;
  floors: HomeMigrateFloorView[];
}

/** The rooms Bring in made, by floor, each with how many of its devices were guessed there and nobody checked yet. */
export function homeMigrateRoomsView(
  overview: Pick<Overview, 'floors' | 'devices'>,
  review: Pick<ImportReview, 'items'> | null,
  o: HomeViewOptions = {},
): HomeMigrateRoomsView {
  const w = words(o).rooms;
  const guessed = new Map<string, number>();
  for (const item of review?.items ?? []) {
    if (item.checked || item.kind !== 'guess' || item.target.kind !== 'device' || !item.target.room) continue;
    guessed.set(item.target.room.room, (guessed.get(item.target.room.room) ?? 0) + 1);
  }
  const rooms = overview.floors.reduce((n, f) => n + f.rooms.length, 0);
  return {
    sub: fill(w.roomsSub, {
      rooms: w.roomsN(rooms),
      floors: w.floorsN(overview.floors.length),
      devices: w.devicesN(overview.devices),
    }),
    floors: overview.floors.map((f) => ({
      key: f.id,
      name: f.name,
      line: fill(w.floorRooms, {
        rooms: w.roomsN(f.rooms.length),
        devices: w.devicesN(f.rooms.reduce((n, r) => n + r.devices, 0)),
      }),
      rooms: f.rooms.map((r) => {
        const g = guessed.get(r.id) ?? 0;
        return {
          room: r.id,
          name: r.name,
          devices: formatHomeCount(r.devices, o.locale),
          guessed: g > 0 ? w.guessed(g) : null,
        };
      }),
    })),
  };
}

export interface HomeMigrateGuessView {
  item: string;
  icon: 'room' | 'floor' | 'merge' | 'sensor' | 'note';
  title: string;
  /** What it is: `KNX 1/3/2 · no room in Home Assistant`, or `A room · 5 devices`. */
  what: HomeMigrateSplit | null;
  says: string;
  /** The device a Change moves, and the room it is in now. */
  device: string | null;
  room: string | null;
  /** What the person may answer, or what was answered. */
  actions: 'right' | 'merge' | 'none';
  checked: { text: string; small: string | null } | null;
}

export interface HomeMigrateGuessesView {
  sub: string;
  rows: HomeMigrateGuessView[];
  empty: string | null;
}

/** Where a device comes from, for the guess's second line: its maker and address (`KNX 1/3/2`). */
export interface HomeMigrateDeviceWhere {
  where: string;
  /** Home Assistant gave it no room. */
  noRoom: boolean;
}

/**
 * Bring in's guesses to check: each with Home's reason, and Right or Change (two rooms made one: Keep as one or Keep
 * apart), or who checked it. `you` is the person's own name on the Home box, so their own checks say “by you”.
 */
export function homeMigrateGuessesView(
  review: ImportReview,
  o: HomeViewOptions & {
    you?: string | null;
    where?: (device: string) => HomeMigrateDeviceWhere | null;
    devicesIn?: (room: string) => number | null;
  } = {},
): HomeMigrateGuessesView {
  const w = words(o).rooms;
  const rows = review.items
    .filter((i) => i.kind !== 'note')
    .map((i): HomeMigrateGuessView => {
      const target = i.target;
      const mine = !!o.you && i.checked?.by === o.you;
      let checked: HomeMigrateGuessView['checked'] = null;
      if (i.checked) {
        const time = homeClock(i.checked.at, o);
        const room = target.kind === 'device' ? (target.room?.name ?? w.noRoom) : '';
        checked =
          i.checked.answer === 'changed'
            ? {
                text: mine ? fill(w.movedBy, { room }) : fill(w.movedByName, { room, name: i.checked.by }),
                small: null,
              }
            : i.checked.answer === 'keep_apart'
              ? { text: mine ? w.keptApart : fill(w.keptApartByName, { name: i.checked.by }), small: null }
              : {
                  text: w.checked,
                  small: mine ? fill(w.byYou, { time }) : fill(w.byName, { name: i.checked.by, time }),
                };
      }
      let what: HomeMigrateSplit | null = null;
      if (target.kind === 'device') {
        const where = o.where?.(target.device) ?? null;
        if (where)
          what = {
            before: '',
            hole: where.where,
            after: where.noRoom ? ` · ${w.noRoomHa}` : '',
          };
      } else if (target.kind === 'room') {
        const n = o.devicesIn?.(target.room);
        if (n !== null && n !== undefined) what = { before: w.areaLine(n), hole: '', after: '' };
      }
      return {
        item: i.item,
        icon:
          i.kind === 'merge'
            ? 'merge'
            : i.why === 'floor'
              ? 'floor'
              : i.why === 'sensor_kind'
                ? 'sensor'
                : target.kind === 'device'
                  ? 'room'
                  : 'note',
        title: target.name,
        what,
        says: i.says,
        device: target.kind === 'device' ? target.device : null,
        room: target.kind === 'device' ? (target.room?.room ?? null) : null,
        actions: i.checked ? 'none' : i.kind === 'merge' && i.why === 'rooms_made_one' ? 'merge' : 'right',
        checked,
      };
    });
  const all = review.counts.guesses + review.counts.merges;
  return {
    sub: fill(w.guessesSub, { left: review.counts.open, all }),
    rows,
    empty: all === 0 ? w.noGuesses : null,
  };
}

export interface HomeMigrateMatchView {
  bringIn: string;
  guess: string;
  none: string;
  suggestions: { value: string; name: string; device: string; entity: string }[];
  allLabel: string | null;
}

/** Compared with Home Assistant: how many values Bring in matched, how many only by a guess, how many not at all. */
export function homeMigrateMatchView(
  all: Pick<HomeCallOutput<'compare.mapping'>, 'total' | 'unmapped'>,
  unmapped: Pick<HomeCallOutput<'compare.mapping'>, 'rows'>,
  o: HomeViewOptions & { deviceName?: (device: string) => string | null } = {},
): HomeMigrateMatchView {
  const w = words(o).rooms;
  const suggestions = unmapped.rows
    .filter((r) => r.entity === null && r.suggested !== null)
    .map((r) => ({
      value: r.value,
      name: r.name,
      device: o.deviceName?.(r.device) ?? formatHomeMaker(r.maker, o.locale),
      entity: r.suggested as string,
    }));
  const guess = suggestions.length;
  return {
    bringIn: formatHomeCount(Math.max(0, all.total - all.unmapped), o.locale),
    guess: formatHomeCount(guess, o.locale),
    none: formatHomeCount(Math.max(0, all.unmapped - guess), o.locale),
    suggestions,
    allLabel: guess > 1 ? w.allSuggestions(guess) : null,
  };
}

/* Step 4: Shadow or Take over ------------------------------------------------------------------------------------ */

/** Home Assistant's automations, as far as the move knows them: those Home takes over and those that stay. */
export function homeMigrateHaAutomations(m: Pick<Migration, 'takeOver'>): number | null {
  if (!m.takeOver) return null;
  const taken = m.takeOver.rooms.groups.reduce((n, g) => n + g.automations, 0);
  return taken + m.takeOver.rooms.stay.filter((s) => s.entity.startsWith('automation.')).length;
}

/* Shadow --------------------------------------------------------------------------------------------------------- */

/**
 * Whether Shadow has nothing to wait for: a Home box that stops reading Home Assistant after Bring in keeps no score
 * and counts no good days, so it needs none (`needs` 0) and is ready as soon as Shadow starts. An older Home box needs
 * its seven good days, and the move shows their week.
 */
export function homeMigrateScoreless(shadow: { needs: number } | null | undefined): boolean {
  return !!shadow && shadow.needs === 0;
}

export interface HomeMigrateDayView {
  day: string;
  label: string;
  score: string;
  /** The bar's width in percent: from 95 % to 100 %, so small differences show. */
  bar: number;
  state: 'good' | 'warn' | 'today' | 'none';
  text: string;
  small: string | null;
  /** Whether it opens its report on Compare (`day`; today opens Compare as it is). */
  opens: boolean;
}

export interface HomeMigrateTileView {
  key: 'matched' | 'good' | 'sent' | 'ha';
  label: string;
  value: string;
  sub: string;
  /** `1 to explain`, linked to Compare. */
  link: string | null;
  tone: 'ok' | null;
  word: boolean;
}

export interface HomeMigrateShadowView {
  /** Nothing to wait for (`homeMigrateScoreless`): no score, good days, week or Home Assistant tile; Take over at once. */
  scoreless: boolean;
  /** That Home doesn't need Home Assistant to take over; only without a score. */
  free: string | null;
  sub: string;
  tiles: HomeMigrateTileView[];
  days: HomeMigrateDayView[];
  /** The offer to take over, after the seventh good day, until someone keeps listening. */
  ready: { title: string; line: string } | null;
  /** Take over now, beside the title, while the offer isn't there. */
  takeNow: boolean;
  nothingSent: string;
  haState: { tone: 'ok' | 'warn'; text: string } | null;
  foot: string | null;
}

const barOf = (score: number) => Math.max(4, Math.min(100, ((score - 95) / 5) * 100));

function weekday(day: string, o: HomeViewOptions): string {
  const date = new Date(`${day}T12:00:00Z`);
  const wd = new Intl.DateTimeFormat(loc(o), { weekday: 'short', timeZone: 'UTC' })
    .format(date)
    .replace(/\.$/, '');
  return `${wd} ${date.getUTCDate()}`;
}

export function homeMigrateStopped(shadow: Migration['shadow'], o: HomeViewOptions = {}): string | null {
  const refused = shadow?.refused;
  return refused && refused.count > 0
    ? words(o).shadow.refused(refused.count, { who: refusedWho(refused.latest, o) })
    : null;
}

function refusedWho(
  latest: NonNullable<Migration['shadow']>['refused']['latest'],
  o: HomeViewOptions,
): string {
  const w = words(o).shadow;
  const counts = new Map<string, number>();
  for (const r of latest) {
    const name = r.by.who === 'screen' ? (r.by.name ?? w.aScreen) : r.by.name;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return homeList(
    [...counts.entries()].map(([name, n]) =>
      n === 1
        ? fill(w.once, { name })
        : n === 2
          ? fill(w.twice, { name })
          : fill(w.times, { name, count: n }),
    ),
    o.locale,
  );
}

/** The days of the shadow week as the move shows them: the last good run's days and today. */
export function homeMigrateDaysView(week: ShadowWeek, o: HomeViewOptions = {}): HomeMigrateDayView[] {
  const w = words(o).shadow;
  const days: ShadowWeek['days'] = week.days.slice(-(MIGRATION_GOOD_DAYS + 1));
  return days.map((d) => {
    const score = d.matched;
    const base = {
      day: d.day,
      label: weekday(d.day, o),
      score: score === undefined ? '—' : formatMigratePercent(score, o.locale),
      bar: score === undefined ? 0 : barOf(score),
      opens: true,
    };
    switch (d.state) {
      case 'today':
        return { ...base, state: 'today', text: w.dToday, small: null };
      case 'clean':
        return { ...base, state: 'good', text: w.dGood, small: null };
      case 'short':
        return {
          ...base,
          state: 'warn',
          text: w.dShort,
          small: fill(w.dShortSub, { pct: `${formatHomeNumber(d.coverage, 0, o.locale)} %` }),
        };
      case 'gap':
        return {
          ...base,
          state: 'warn',
          text: w.dGap,
          small: `${formatHomeCount(Math.round(d.longestGap / 60), o.locale)} min`,
        };
      default:
        return score === undefined
          ? { ...base, state: 'none', text: w.dNone, small: null }
          : { ...base, state: 'warn', text: w.dToExplain(d.toExplain), small: null };
    }
  });
}

export function homeMigrateShadowView(
  m: Pick<Migration, 'shadow' | 'homeAssistant'>,
  week: ShadowWeek | null,
  ha: HomeCallOutput<'homeAssistant'> | null,
  o: HomeViewOptions = {},
): HomeMigrateShadowView | null {
  const s = m.shadow;
  if (!s) return null;
  const w = words(o).shadow;
  const sent: HomeMigrateTileView = {
    key: 'sent',
    label: w.sent,
    value: s.sent === 0 ? w.nothing : w.sentSome(s.sent),
    sub: fill(w.sentSub, { when: homeMoment(s.since, o) }),
    link: null,
    tone: s.sent === 0 ? 'ok' : null,
    word: true,
  };
  const nothingSent = [w.nothingSentLine, homeMigrateStopped(s, o)].filter(Boolean).join(' ');
  if (homeMigrateScoreless(s))
    return {
      scoreless: true,
      free: w.free,
      sub: fill(w.sub, { when: longDay(s.since, o) }),
      tiles: [sent],
      days: [],
      ready: null,
      takeNow: true,
      nothingSent,
      // Home no longer reads Home Assistant, so how it last answered says nothing about the move.
      haState: null,
      foot: null,
    };
  const offer = !!s.ready && (!s.keepListening || s.keepListening < s.ready);
  const today = week?.days.find((d) => d.state === 'today') ?? null;
  // `ready` is when the last good day ended, so its own day is the minute before.
  const end = s.ready ? new Date(new Date(s.ready).getTime() - 60_000) : null;
  const from = end ? dayMonth(new Date(end.getTime() - (s.needs - 1) * 86_400_000).toISOString(), o) : null;
  const to = end ? dayMonth(end.toISOString(), o) : null;
  const range = from && to ? fill(w.range, { from, to }) : null;
  const matchedSub = [
    today?.readings !== undefined
      ? w.matchedSub(today.readings, { count: formatHomeCount(today.readings, o.locale) })
      : null,
    s.today ? null : w.noReading,
  ].filter((x): x is string => x !== null);
  const conn = ha?.connection ?? null;
  return {
    scoreless: false,
    free: null,
    sub: fill(w.sub, { when: longDay(s.since, o) }),
    tiles: [
      {
        key: 'matched',
        label: w.matched,
        value: s.today ? formatMigratePercent(s.today.matched, o.locale) : '—',
        sub: matchedSub.join(' · '),
        link: s.today && s.today.toExplain > 0 ? w.toExplain(s.today.toExplain) : null,
        tone: null,
        word: false,
      },
      {
        key: 'good',
        label: w.good,
        value: fill(w.goodV, { n: s.goodDays, of: s.needs }),
        sub:
          offer && range
            ? range
            : s.goodDays >= s.needs - 1
              ? w.goodSubToday
              : w.goodSubMore(s.needs - s.goodDays),
        link: null,
        tone: null,
        word: false,
      },
      sent,
      {
        key: 'ha',
        label: w.ha,
        value: s.homeAssistant ? fill(w.haV, { on: s.homeAssistant.on }) : w.haUnknown,
        sub: w.haSub,
        link: null,
        tone: null,
        word: !s.homeAssistant,
      },
    ],
    days: week ? homeMigrateDaysView(week, o) : [],
    ready: offer && from && to ? { title: w.ready, line: fill(w.readyLine, { from, to }) } : null,
    takeNow: !offer,
    nothingSent,
    haState: conn
      ? {
          tone: conn.state === 'ok' ? 'ok' : 'warn',
          text: fill(w.haState[conn.state], { time: homeClock(conn.checked, o) }),
        }
      : null,
    foot: offer ? null : w.foot,
  };
}

/* Take over ------------------------------------------------------------------------------------------------------ */

export interface HomeMigrateGroupView {
  group: string;
  name: string;
  state: TakeOverGroup['state'];
  tone: 'ok' | 'warn' | null;
  /** The row's line under its name. */
  line: string;
  /** What the person may do: Take over, Hand back, Try again and Hand back, or wait while it goes. */
  actions: ('take' | 'hand_back' | 'try_again')[];
  busy: 'take' | 'hand_back' | null;
}

export interface HomeMigrateStageView {
  n: 1 | 2 | 3;
  title: string;
  state: 'done' | 'now' | 'wait';
  chip: { tone: 'ok' | 'plain'; text: string; busy: boolean } | null;
  text: string;
  /** The stage's own button: Take over, Hand back, or none. */
  action: 'take' | 'hand_back' | null;
  /** Take over, but only the owner may (control), so it shows disabled with why. */
  ownerOnly: boolean;
  busy: boolean;
}

export interface HomeMigrateTakeOverView {
  sub: string;
  done: { title: string; line: string } | null;
  control: HomeMigrateStageView;
  rooms: HomeMigrateStageView & {
    groups: HomeMigrateGroupView[];
    /** The bar over the list: how many taken, needing a look, switching, ready. */
    progress: { taken: number; look: number; busy: number; ready: number; label: string } | null;
    foot: string | null;
    /** Once every group is taken: `All 11 taken over…`. */
    allTaken: string | null;
  };
  energy: HomeMigrateStageView;
  /** Hand back everything: shown while anything is Home's. */
  everything: boolean;
}

export interface HomeMigratePairView {
  key: string;
  /** Home Assistant's automation or scene, by its name there and its entity. */
  ha: string;
  entity: string;
  /** Home's own version, and what it does in a sentence. */
  name: string;
  says: string;
}

/** A room's pairs in Take over, opened: each Home Assistant automation that goes off, beside Home's own version. */
export function homeMigrateGroupPairs(
  g: Pick<TakeOverGroup, 'rules'>,
  rules: readonly Pick<RuleRow, 'rule' | 'name' | 'says' | 'takesOver'>[],
): HomeMigratePairView[] {
  const byId = new Map(rules.map((r) => [r.rule, r]));
  return g.rules.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    return r.takesOver.map((c) => ({
      key: `${id}:${c.entity}`,
      ha: c.name,
      entity: c.entity,
      name: r.name,
      says: r.says,
    }));
  });
}

function groupName(g: TakeOverGroup, o: HomeViewOptions): string {
  if (g.group === WHOLE_HOME_GROUP || g.rooms.length === 0) return words(o).takeOver.rooms.wholeHome;
  return homeList(
    g.rooms.map((r) => r.name),
    o.locale,
  );
}

function whatOf(g: Pick<TakeOverGroup, 'automations' | 'scenes'>, o: HomeViewOptions): string {
  const w = words(o).takeOver.rooms;
  const a = w.automations(g.automations);
  if (g.scenes === 0) return a;
  if (g.automations === 0) return w.scenes(g.scenes);
  return fill(w.and, { a, b: w.scenes(g.scenes) });
}

/** A room group's rules a Home box without checks holds back from taking over, by why. */
export interface HomeMigrateGroupHeld {
  held: { rule: string; why: HomeRuleHold }[];
  /** Whether Take over still has a rule of the group to switch on that nothing holds. */
  free: boolean;
}

/**
 * The rules of a ready room group that a Home box without checks holds back: one the AI move holds (`holding`:
 * `homeMoveAiHolding`), or one Take over left off while it took the others, which only an automation deleted beside it
 * does. Null on an older Home box, whose rules carry checks that say why on the Take over page, and while the group
 * isn't ready.
 */
export function homeMigrateGroupHeld(
  g: Pick<TakeOverGroup, 'rules' | 'state'>,
  rules: readonly Pick<RuleRow, 'rule' | 'on' | 'check' | 'takesOver'>[],
  holding: ReadonlySet<string> | null | undefined,
): HomeMigrateGroupHeld | null {
  if (g.state !== 'ready') return null;
  const byId = new Map(rules.map((r) => [r.rule, r]));
  const members = g.rules.flatMap((id) => {
    const r = byId.get(id);
    return r ? [r] : [];
  });
  if (members.length === 0 || members.some((r) => r.check)) return null;
  const partly = members.some((r) => r.on);
  const left = members.filter((r) => !r.on && r.takesOver.length > 0);
  const held: HomeMigrateGroupHeld['held'] = [];
  for (const r of left) {
    if (homeRuleHeldBySuggestion(r, holding)) held.push({ rule: r.rule, why: 'suggestion' });
    else if (partly) held.push({ rule: r.rule, why: 'deleted_part' });
  }
  return held.length ? { held, free: held.length < left.length } : null;
}

export function homeMigrateGroupView(
  g: TakeOverGroup,
  o: HomeViewOptions & { held?: HomeMigrateGroupHeld | null; owner?: boolean } = {},
): HomeMigrateGroupView {
  const w = words(o).takeOver.rooms;
  const what = whatOf(g, o);
  const base = { group: g.group, name: groupName(g, o), state: g.state };
  switch (g.state) {
    case 'taken':
      return {
        ...base,
        tone: 'ok',
        line: g.since ? fill(w.runs, { what, when: homeSince(g.since, o) }) : fill(w.runsNoWhen, { what }),
        actions: ['hand_back'],
        busy: null,
      };
    case 'switching':
      return { ...base, tone: null, line: w.switching, actions: [], busy: 'take' };
    case 'handing_back':
      return { ...base, tone: null, line: w.handing, actions: [], busy: 'hand_back' };
    case 'needs_look':
      return {
        ...base,
        tone: 'warn',
        line: g.problem ? fill(w.look[g.problem.why], { entity: g.problem.entity }) : w.look.unreachable,
        actions: ['try_again', 'hand_back'],
        busy: null,
      };
    case 'waiting':
      return { ...base, tone: null, line: fill(w.ready, { what }), actions: [], busy: null };
    default:
      // Ready: when a hand back left one of Home Assistant's automations off, Home keeps trying and says so.
      if (g.problem)
        return {
          ...base,
          tone: 'warn',
          line: fill(w.notTaken, { entity: g.problem.entity }),
          actions: [],
          busy: null,
        };
      if (g.automations === 0 && g.scenes === 0)
        return { ...base, tone: null, line: w.nothing, actions: [], busy: null };
      if (o.held) {
        // Rules a hold keeps back wait, and say why; the owner takes one over anyway on its own page.
        const count = (why: HomeRuleHold) => o.held?.held.filter((h) => h.why === why).length ?? 0;
        const waits = [
          count('suggestion') ? w.held.suggestion(count('suggestion')) : null,
          count('deleted_part') ? w.held.deleted_part(count('deleted_part')) : null,
        ].filter((x): x is string => x !== null);
        const line = [o.held.free ? fill(w.ready, { what }) : null, ...waits].filter(Boolean).join(' · ');
        return {
          ...base,
          tone: null,
          line: o.owner ? `${line}. ${w.heldAnyway}` : line,
          actions: o.held.free ? ['take'] : [],
          busy: null,
        };
      }
      return { ...base, tone: null, line: fill(w.ready, { what }), actions: ['take'], busy: null };
  }
}

export function homeMigrateTakeOverView(
  m: Pick<Migration, 'takeOver' | 'done' | 'state'>,
  home: string,
  o: HomeViewOptions & {
    role?: HomeRole | null;
    /** The rules, to say which of a group a Home box without checks holds back (`homeMigrateGroupHeld`). */
    rules?: readonly Pick<RuleRow, 'rule' | 'on' | 'check' | 'takesOver'>[] | null;
    /** The automations the AI move holds back (`homeMoveAiHolding`). */
    holding?: ReadonlySet<string> | null;
  } = {},
): HomeMigrateTakeOverView | null {
  const t = m.takeOver;
  if (!t) return null;
  const w = words(o).takeOver;
  const owner = o.role === 'owner';
  const controlTaken = t.control.state === 'taken';
  const control: HomeMigrateStageView = {
    n: 1,
    title: w.control.title,
    state: controlTaken ? 'done' : 'now',
    chip: controlTaken
      ? { tone: 'ok', text: w.done, busy: false }
      : t.control.state === 'switching'
        ? { tone: 'plain', text: w.control.title, busy: true }
        : null,
    text: controlTaken
      ? fill(w.control.text, { when: t.control.since ? homeMoment(t.control.since, o) : '' })
      : owner
        ? w.control.ready
        : `${w.control.ready} ${w.control.owner}`,
    // Control alone is never handed back: its Hand back is everything's, which asks first.
    action: controlTaken ? 'hand_back' : 'take',
    ownerOnly: !controlTaken && !owner,
    busy: t.control.state === 'switching',
  };
  const groups = t.rooms.groups.map((g) =>
    homeMigrateGroupView(g, {
      ...o,
      owner,
      held: o.rules ? homeMigrateGroupHeld(g, o.rules, o.holding) : null,
    }),
  );
  const of = t.rooms.groups.length;
  const taken = t.rooms.groups.filter((g) => g.state === 'taken').length;
  const look = t.rooms.groups.filter((g) => g.state === 'needs_look').length;
  const busy = t.rooms.groups.filter((g) => g.state === 'switching' || g.state === 'handing_back').length;
  const ready = of - taken - look - busy;
  const roomsDone = t.rooms.state === 'taken';
  const foot = [
    t.rooms.quiet.length
      ? fill(w.rooms.quiet, {
          rooms: homeList(
            t.rooms.quiet.map((r) => r.name),
            o.locale,
          ),
        })
      : null,
    t.rooms.stay.length
      ? w.rooms.stay(
          t.rooms.stay.filter((s) => s.entity.startsWith('automation.')).length || t.rooms.stay.length,
        )
      : null,
  ].filter((x): x is string => x !== null);
  const rooms: HomeMigrateTakeOverView['rooms'] = {
    n: 2,
    title: w.rooms.title,
    state: roomsDone ? 'done' : t.rooms.state === 'waiting' ? 'wait' : 'now',
    chip: roomsDone
      ? { tone: 'ok', text: w.done, busy: false }
      : t.rooms.state === 'waiting'
        ? { tone: 'plain', text: w.waiting, busy: false }
        : { tone: 'plain', text: fill(w.rooms.count, { n: taken, of }), busy: false },
    text: t.rooms.state === 'waiting' ? `${w.rooms.text} ${w.rooms.wait}` : w.rooms.text,
    // Once every room is Home's, the step's Hand back gives every room back, one after another.
    action: roomsDone ? 'hand_back' : null,
    ownerOnly: false,
    busy: false,
    groups: roomsDone ? [] : groups,
    progress:
      !roomsDone && t.rooms.state !== 'waiting' && of > 0
        ? { taken, look, busy, ready, label: fill(w.progress, { taken, look, busy, ready }) }
        : null,
    foot: !roomsDone && foot.length ? foot.join(' ') : null,
    allTaken: roomsDone ? fill(w.rooms.allRooms, { count: of }) : null,
  };
  const e = t.energy;
  const energyDone = e.state === 'taken';
  const energy: HomeMigrateStageView = {
    n: 3,
    title: w.energy.title,
    state: energyDone ? 'done' : e.state === 'waiting' ? 'wait' : 'now',
    chip: energyDone
      ? { tone: 'ok', text: w.done, busy: false }
      : e.state === 'waiting'
        ? { tone: 'plain', text: w.waiting, busy: false }
        : e.state === 'handing_back'
          ? { tone: 'plain', text: w.handingBack, busy: true }
          : e.state === 'switching'
            ? { tone: 'plain', text: w.take, busy: true }
            : null,
    text: energyDone
      ? fill(w.energy.textDone, { when: e.since ? homeMoment(e.since, o) : '' })
      : e.state === 'needs_look'
        ? w.energy.look
        : e.state === 'waiting'
          ? w.energy.text
          : w.energy.open,
    // While rooms are still Home Assistant's, Take over shows greyed beside Waiting, as the reference draws it.
    action:
      energyDone || e.state === 'needs_look'
        ? 'hand_back'
        : e.state === 'ready' || e.state === 'waiting'
          ? 'take'
          : null,
    ownerOnly: false,
    busy: e.state === 'switching' || e.state === 'handing_back',
  };
  const doneAt = m.done;
  const started = t.control.since;
  return {
    sub:
      doneAt && started
        ? fill(w.subDone, { from: longDay(started, o), to: longDay(doneAt, o) })
        : started && controlTaken
          ? fill(w.sub, { when: longDay(started, o) })
          : w.subNew,
    done: doneAt
      ? { title: fill(w.allDone, { home }), line: fill(w.allDoneLine, { when: homeMoment(doneAt, o) }) }
      : null,
    control,
    rooms,
    energy,
    everything: controlTaken,
  };
}

/** What Hand back everything gives back: each group Home runs, the energy manager, then control. */
export function homeMigrateHandBackRows(
  m: Pick<Migration, 'takeOver'>,
  o: HomeViewOptions = {},
): { key: string; name: string; what: string }[] {
  const t = m.takeOver;
  if (!t) return [];
  const w = words(o);
  const rows = t.rooms.groups
    .filter((g) => g.state === 'taken' || g.state === 'needs_look')
    .map((g) => ({ key: g.group, name: groupName(g, o), what: whatOf(g, o) }));
  if (t.energy.state === 'taken' || t.energy.state === 'needs_look')
    rows.push({ key: 'energy', name: w.takeOver.energy.title, what: w.handBack.energy });
  if (t.control.state === 'taken')
    rows.push({ key: 'control', name: w.takeOver.control.title, what: w.handBack.control });
  return rows;
}

/* The card on Home ----------------------------------------------------------------------------------------------- */

export interface HomeMigrateCardView {
  kind: 'start' | 'left' | 'shadow' | 'ready' | 'taking';
  icon: 'swap' | 'ear' | 'check';
  title: string;
  line: string;
  /** The button, for owners and admins; members see the card without one. */
  action: string | null;
  primary: boolean;
  /** Seven dots: the good days, and today's while it can still be good; none when Shadow has nothing to wait for. */
  dots: { good: number; of: number; today: boolean } | null;
}

/**
 * The card on Home for the move as it stands, or null: nothing while it hasn't started (unless `offer`, when a Whombat
 * of the person's reaches a working Home Assistant) and nothing once it is done. A member sees Shadow and Take over,
 * never where the wizard was left. Without a score (`scoreless`, or Shadow needing no good days) it says neither a week
 * to listen nor good days, and draws no dots.
 */
export function homeMigrateCardView(
  card: MigrationCard,
  o: HomeViewOptions & {
    role?: HomeRole | null;
    /** A Whombat of the person's reaches a Home Assistant that works: its name. */
    offer?: string | null;
    /** Today's score, when the person reads `migration` too. */
    matched?: number | null;
    /** The Home box keeps no score in Shadow (from Home API 2.22), so the move has no week to wait out. */
    scoreless?: boolean;
  } = {},
): HomeMigrateCardView | null {
  const w = words(o).card;
  const can = homeMigrateMayRun(o.role);
  const open = words(o).open;
  const scoreless = o.scoreless === true || homeMigrateScoreless(card.shadow);
  switch (card.state) {
    case 'not_started':
      if (!can || o.offer === undefined) return null;
      return {
        kind: 'start',
        icon: 'swap',
        title: w.start,
        line: scoreless
          ? o.offer
            ? fill(w.startLineViaNow, { whombat: o.offer })
            : w.startLineNow
          : o.offer
            ? fill(w.startLineVia, { whombat: o.offer })
            : w.startLine,
        action: words(o).start,
        primary: true,
        dots: null,
      };
    case 'setting_up':
      if (!can) return null;
      return {
        kind: 'left',
        icon: 'swap',
        title: fill(w.left, { step: words(o).steps[card.step ?? 'home_assistant'] }),
        line: card.guessesOpen ? w.leftLine(card.guessesOpen) : w.leftLineNone,
        action: w.goOn,
        primary: false,
        dots: null,
      };
    case 'shadow': {
      const s = card.shadow ?? { goodDays: 0, needs: MIGRATION_GOOD_DAYS, ready: false };
      if (scoreless)
        return {
          kind: s.ready ? 'ready' : 'shadow',
          icon: s.ready ? 'check' : 'ear',
          title: s.ready ? w.ready : w.shadow,
          line: can ? w.shadowLineNow : w.shadowMember,
          action: can ? (s.ready ? words(o).takeOver.take : open) : null,
          primary: s.ready,
          dots: null,
        };
      if (s.ready)
        return {
          kind: 'ready',
          icon: 'check',
          title: w.ready,
          line: can ? w.readyLine : w.shadowMember,
          action: can ? words(o).takeOver.take : null,
          primary: true,
          dots: { good: s.goodDays, of: s.needs, today: false },
        };
      const progress = [
        fill(w.goodDays, { n: s.goodDays, of: s.needs }),
        o.matched !== null && o.matched !== undefined
          ? fill(w.matchedToday, { pct: formatMigratePercent(o.matched, o.locale) })
          : null,
      ]
        .filter((x): x is string => x !== null)
        .join(' · ');
      return {
        kind: 'shadow',
        icon: 'ear',
        title: w.shadow,
        line: can ? fill(w.shadowLine, { progress }) : w.shadowMember,
        action: can ? open : null,
        primary: false,
        dots: can ? { good: s.goodDays, of: s.needs, today: true } : null,
      };
    }
    case 'taking_over': {
      const r = card.takeOver?.rooms ?? { taken: 0, of: 0 };
      return {
        kind: 'taking',
        icon: 'swap',
        title: w.taking,
        line: can ? fill(w.takingLine, { taken: r.taken, of: r.of }) : w.takingMember(r.taken),
        action: can ? open : null,
        primary: false,
        dots: null,
      };
    }
    default:
      return null;
  }
}

/** The line under Home's rooms while Home listens: it only watches. */
export function homeMigrateShadowNote(
  card: MigrationCard | null | undefined,
  o: HomeViewOptions = {},
): string | null {
  return card?.state === 'shadow' ? words(o).card.shadowNote : null;
}

/* Settings ------------------------------------------------------------------------------------------------------- */

export interface HomeMigrateSettingsRow {
  title: string;
  /** Bold, then a quieter line under it. */
  strong: string | null;
  text: string | null;
  note: string | null;
  action: 'start' | 'open' | 'take';
  primary: boolean;
  ghost: boolean;
}

/**
 * Settings' Migrate from Home Assistant row, for owners and admins. Without a score (`scoreless`, or Shadow needing no
 * good days) it says neither a week to listen nor good days, and Shadow offers Take over at once.
 */
export function homeMigrateSettingsRow(
  m: Migration,
  o: HomeViewOptions & { matched?: number | null; scoreless?: boolean } = {},
): HomeMigrateSettingsRow {
  const w = words(o).settings;
  const title = w.migrate;
  const s = m.shadow;
  const scoreless = o.scoreless === true || homeMigrateScoreless(s);
  switch (m.state) {
    case 'not_started':
      return {
        title,
        strong: null,
        text: scoreless ? w.rowNoneNow : w.rowNone,
        note: null,
        action: 'start',
        primary: true,
        ghost: false,
      };
    case 'setting_up':
      return {
        title,
        strong: fill(w.rowLeft, { step: words(o).steps[m.step ?? 'home_assistant'] }),
        text: null,
        note: w.rowLeftNote,
        action: 'open',
        primary: false,
        ghost: false,
      };
    case 'shadow': {
      if (scoreless)
        return {
          title,
          strong: w.rowShadowNow,
          text: null,
          note: w.rowShadowNote,
          action: 'take',
          primary: true,
          ghost: false,
        };
      const offer = !!s?.ready && (!s.keepListening || s.keepListening < s.ready);
      if (offer)
        return {
          title,
          strong: fill(w.rowReady, { count: s?.needs ?? MIGRATION_GOOD_DAYS }),
          text: null,
          note: w.rowShadowNote,
          action: 'take',
          primary: true,
          ghost: false,
        };
      const card = words(o).card;
      const progress = [
        fill(card.goodDays, { n: s?.goodDays ?? 0, of: s?.needs ?? MIGRATION_GOOD_DAYS }),
        s?.today ? fill(card.matchedToday, { pct: formatMigratePercent(s.today.matched, o.locale) }) : null,
      ]
        .filter((x): x is string => x !== null)
        .join(' · ');
      return {
        title,
        strong: fill(w.rowShadow, { progress }),
        text: null,
        note: w.rowShadowNote,
        action: 'open',
        primary: false,
        ghost: false,
      };
    }
    case 'taking_over': {
      const t = m.takeOver;
      const taken = t?.rooms.groups.filter((g) => g.state === 'taken').length ?? 0;
      const of = t?.rooms.groups.length ?? 0;
      return {
        title,
        strong: t?.control.state === 'taken' ? fill(w.rowTaking, { taken, of }) : w.rowTakingStart,
        text: null,
        note: w.rowTakingNote,
        action: 'open',
        primary: false,
        ghost: false,
      };
    }
    default: {
      const stay = m.takeOver?.rooms.stay.filter((x) => x.entity.startsWith('automation.')).length ?? 0;
      return {
        title,
        strong: fill(w.rowDone, { day: dayMonth(m.done ?? new Date().toISOString(), o) }),
        text: null,
        note: stay > 0 ? w.rowDoneNote(stay) : w.rowDoneNoteNone,
        action: 'open',
        primary: false,
        ghost: true,
      };
    }
  }
}

export interface HomeMigrateHaRow {
  title: string;
  /** `Linden Lane at 10.100.20.10:8123, through Burrow HQ. …`, the address apart; null when there is none yet. */
  text: HomeMigrateSplit | null;
  none: string | null;
  state: { tone: 'ok' | 'warn'; text: string } | null;
  /** Why Change waits, while Home runs part of the home; null when another Home Assistant may be picked. */
  changeWaits: string | null;
}

const untouched = (state: TakeOverState) => state === 'waiting' || state === 'ready';

/**
 * Whether another Home Assistant may be picked: only while Home runs nothing of the one it moves from. Hand back
 * switches automations on again in the Home Assistant the Home box reads, so once anything is taken over the pick
 * waits until everything is handed back; otherwise Hand back would reach the new one while the old one's stay off.
 */
export function homeMigrateMayChangeHa(m: Pick<Migration, 'state' | 'takeOver'>): boolean {
  if (m.state === 'taking_over' || m.state === 'done') return false;
  const t = m.takeOver;
  if (!t) return true;
  return (
    untouched(t.control.state) && t.rooms.groups.every((g) => untouched(g.state)) && untouched(t.energy.state)
  );
}

/** Settings' Home Assistant row: the one the Home box moves from, how it answered last, or None yet. */
export function homeMigrateHaRow(
  m: Pick<Migration, 'homeAssistant' | 'state' | 'takeOver'>,
  conn: HomeCallOutput<'homeAssistant'> | null,
  home: string,
  o: HomeViewOptions = {},
): HomeMigrateHaRow {
  const w = words(o).settings;
  const s = words(o).shadow;
  const ha = m.homeAssistant;
  const c = conn?.connection ?? null;
  const url = ha?.url ?? c?.url ?? null;
  if (!url) return { title: w.ha, text: null, none: w.haNone, state: null, changeWaits: null };
  const address = addressOf(url);
  return {
    title: w.ha,
    text: ha?.through
      ? split(w.haText, 'address', address, { name: home, whombat: ha.through })
      : split(w.haTextNoThrough, 'address', address, { name: home }),
    none: null,
    state: c
      ? {
          tone: c.state === 'ok' ? 'ok' : 'warn',
          text: fill(s.haState[c.state], { time: homeClock(c.checked, o) }),
        }
      : null,
    changeWaits: homeMigrateMayChangeHa(m) ? null : w.haChangeWaits,
  };
}

/** The Control row's words while control is paused for Shadow: `me` is the person's own name there, said as “you”. */
export function homeMigratePausedRow(
  pause: { since: string | null; by: string | null },
  me: string | null | undefined,
  o: HomeViewOptions = {},
): { strong: string; text: string } {
  const w = words(o).settings;
  const c = clientTree(o.locale, HOME_BOX_WORDS).control;
  const who = pause.by && me && pause.by === me ? c.youObject : (pause.by ?? c.anOwnerObject);
  return {
    strong: w.paused,
    text: fill(w.pausedText, { when: pause.since ? homeMoment(pause.since, o) : '', who }),
  };
}
