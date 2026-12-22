/**
 * What Home does with the home's energy, as the apps say it (Home API 2.56): the sentences for what is missing, what
 * is checked and what goes on, and which part of the setup page each belongs to. Pure, so the web and the phone say
 * and show the same.
 *
 * Two things are told apart everywhere: what Home really steers, and what it only gives advice about because it
 * doesn't steer that equipment yet. Advice never gets the words or the colour of the real thing. A code this app
 * doesn't know is left out; its row stays.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  ENERGY_UNIT_ROLES,
  type EnergyCommand,
  type EnergyFunction,
  type EnergyMissing,
  type EnergyNeed,
  type EnergyNow,
  type EnergySetup,
  type EnergySetupCheckOutput,
  type EnergySetupTestOutput,
  type EnergyUnit,
  type EnergyUnitReading,
  type EnergyUnitRole,
  HOME_ENERGY_SETUP_MINOR,
  type HomeApiVersion,
  type HomeRole,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { type HomeViewOptions, homeClock, homeDayKey } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ENERGY_SETUP_WORDS } from '../i18n/messages/homeEnergySetup';
import { fillWords } from './words';

export type {
  EnergyFunction,
  EnergyMissing,
  EnergyNeed,
  EnergyNow,
  EnergySetup,
  EnergyUnit,
  EnergyUnitReading,
  EnergyUnitRole,
} from '@whombat/home-api/v2';

/** Whether this Home box has the setup and says what it does. An older one keeps its Energy tab as it is. */
export function homeEnergySetupSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return api?.major === 2 && api.minor >= HOME_ENERGY_SETUP_MINOR;
}

const plainWords = (locale?: string | null) => clientTree(locale, HOME_ENERGY_SETUP_WORDS);
export type HomeEnergySetupWords = ReturnType<typeof plainWords>;

/** `over` laid on `words`, group by group; what it doesn't say stays. */
function laidOver<T>(words: T, over: object): T {
  const out: Record<string, unknown> = { ...(words as Record<string, unknown>) };
  for (const [key, value] of Object.entries(over))
    if (key in out) out[key] = typeof value === 'object' && value ? laidOver(out[key], value) : value;
  return out as T;
}
const adviceWords = new WeakMap<HomeEnergySetupWords, HomeEnergySetupWords>();

/**
 * The words of this page and its card. `advice`: of a home where Home steers nothing, where the same places say what
 * Home would do and promise no more.
 */
export function homeEnergySetupWords(locale?: string | null, advice = false): HomeEnergySetupWords {
  const words = plainWords(locale);
  if (!advice) return words;
  const known = adviceWords.get(words) ?? laidOver(words, words.advice);
  adviceWords.set(words, known);
  return known;
}

/** A word by a code from the box, or null for one this app doesn't know. */
const wordOf = (words: object, code: string | undefined): string | null => {
  const found =
    code !== undefined && Object.hasOwn(words, code) ? (words as Record<string, unknown>)[code] : null;
  return typeof found === 'string' ? found : null;
};

/* Figures ---------------------------------------------------------------------------------------------------------- */

const NBSP = '\u00a0';

/** Whole watts below 1,000, else kilowatts with one decimal. */
export function energyPower(watts: number, locale?: string | null): string {
  const whole = Math.round(watts);
  return Math.abs(whole) < 1_000
    ? `${formatHomeNumber(whole, 0, locale)}${NBSP}W`
    : `${formatHomeNumber(whole / 1_000, 1, locale)}${NBSP}kW`;
}

export const energyAmps = (amps: number, locale?: string | null): string =>
  `${formatHomeNumber(Math.round(amps), 0, locale)}${NBSP}A`;

const plain = (n: number, locale?: string | null, most = 2): string => {
  let decimals = 0;
  while (decimals < most && Math.abs(n * 10 ** decimals - Math.round(n * 10 ** decimals)) > 1e-9)
    decimals += 1;
  return formatHomeNumber(n, decimals, locale);
};

/** A reading as a figure; null without one. A device's own word is shown as it says it. */
export function energyReadingValue(
  r: Pick<EnergyUnitReading, 'now' | 'word' | 'unit'>,
  locale?: string | null,
): string | null {
  if (r.now === null) {
    if (r.word === null) return null;
    const spoken = r.word.replaceAll('_', ' ');
    return spoken.charAt(0).toLocaleUpperCase() + spoken.slice(1);
  }
  if (r.unit === 'W') return energyPower(r.now, locale);
  if (r.unit === 'A') return energyAmps(r.now, locale);
  return `${plain(r.now, locale, 1)}${r.unit ? `${NBSP}${r.unit}` : ''}`;
}

/** A moment in the coming or past days: the time, with the weekday when it isn't today. */
export function energyMoment(iso: string, o: HomeViewOptions): string {
  const at = new Date(iso);
  const time = homeClock(at, o);
  if (homeDayKey(at, o) === homeDayKey(o.now ?? new Date(), o)) return time;
  const day = new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    weekday: 'long',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(at);
  return `${day} ${time}`;
}

/* What Home really does, and what it only advises ------------------------------------------------------------------ */

export const ENERGY_PARTS = ['equipment', 'limits', 'check', 'functions'] as const;
export type EnergyPart = (typeof ENERGY_PARTS)[number];

/** Where on the page something is solved; the contract and the permissions have pages of their own. */
export interface EnergyPlace {
  part: EnergyPart | 'contract' | 'permissions';
  unit: string | null;
  /** The setting or limit to put the cursor in. */
  field: string | null;
}

export const energyUnitUsed = (u: Pick<EnergyUnit, 'state'>): boolean => u.state === 'used';

/**
 * Whether Home steers nothing in this home, so everything it says is advice. A new home counts too, before anything is in
 * use and also when it is empty: nothing there says that Home would really steer it, so nothing may promise it.
 */
export function energyOnlyAdvice(setup: Pick<EnergySetup, 'state' | 'units'>): boolean {
  return setup.state === 'rehearsal' || !setup.units.some((u) => u.steers === 'live');
}

/** What each function works with. The guard is about everything Home may switch. */
const FUNCTION_ROLES: Partial<Record<EnergyFunction, readonly EnergyUnitRole[]>> = {
  car_sun: ['car_charger'],
  car_cheap: ['car_charger'],
  water_sun: ['hot_water'],
  water_cheap: ['hot_water'],
  legionella: ['hot_water'],
  battery_cheap: ['battery'],
  battery_peak: ['battery'],
  negative_price: ['battery', 'solar'],
  precool: ['air', 'heat_pump'],
};

/** Whether a function could only give advice here: none of the equipment for it is really steered. */
function onlyAdvises(setup: EnergySetup, row: Pick<FunctionRow, 'function' | 'units'>): boolean {
  if (energyOnlyAdvice(setup)) return true;
  const roles = FUNCTION_ROLES[row.function];
  const about =
    row.function !== 'fuse_guard' && row.units.length > 0
      ? setup.units.filter((u) => row.units.includes(u.id))
      : setup.units.filter((u) => energyUnitUsed(u) && (!roles || roles.includes(u.role)));
  // The box names only the meter for the guard, but it guards nothing unless there is a load it may really switch off.
  return !about.some((u) => u.steers === 'live');
}

/**
 * How a function stands. `does`: Home does it by itself. `advises`: everything it would use only gives advice. `waits`:
 * something is missing. `off`: chosen and ready, but Home as a whole is off. `rooms`: it goes through rooms Home cools
 * itself, and the box doesn't say here whether that is live. `no`: not chosen.
 */
export type EnergyFunctionKind = 'does' | 'advises' | 'waits' | 'off' | 'rooms' | 'no';

type FunctionRow = EnergySetup['functions'][number];

function functionKind(setup: EnergySetup, row: FunctionRow): EnergyFunctionKind {
  if (!row.on) return 'no';
  if (!row.ready) return 'waits';
  // Cooling ahead through the rooms Home cools itself names no unit, and the box doesn't say here whether that is live.
  if (row.function === 'precool' && row.units.length === 0 && !energyOnlyAdvice(setup))
    return setup.on ? 'rooms' : 'off';
  if (onlyAdvises(setup, row)) return 'advises';
  return setup.on ? 'does' : 'off';
}

/* What is missing -------------------------------------------------------------------------------------------------- */

/** What someone can do something about. A device Home doesn't steer yet can't be tried, whatever the list says. */
function solvable(setup: EnergySetup, missing: readonly EnergyMissing[], of?: EnergyUnit): EnergyMissing[] {
  return missing.filter((m) => {
    if (m.what === 'rehearsal') return false;
    if (m.what !== 'test') return true;
    const unit = m.unit ? setup.units.find((u) => u.id === m.unit) : of;
    return unit?.steers !== 'rehearsal';
  });
}

/** A role nothing fills, while something Home found for it still waits for a yes or a no. */
const waiting = (setup: Pick<EnergySetup, 'units'>, m: EnergyMissing): EnergyUnit | undefined =>
  m.what === 'equipment'
    ? setup.units.find((u) => u.role === m.role && (u.state === 'suggested' || u.state === 'possible'))
    : undefined;

export function energyMissingPlace(m: EnergyMissing, of?: Pick<EnergyUnit, 'id'>): EnergyPlace {
  const unit = m.unit ?? of?.id ?? null;
  const at = (part: EnergyPlace['part'], field: string | null = null): EnergyPlace => ({ part, unit, field });
  switch (m.what) {
    case 'limit':
      return { part: 'limits', unit: null, field: m.setting ?? null };
    case 'check':
    case 'test':
      return at('check');
    case 'permission':
      return at('permissions');
    case 'prices':
      return { part: 'contract', unit: null, field: null };
    case 'setting':
      return at('equipment', m.setting ?? null);
    default:
      return at('equipment');
  }
}

/** One missing thing as a sentence; null for one this app has no words for. */
export function energyMissingText(
  m: EnergyMissing,
  setup: Pick<EnergySetup, 'units'>,
  locale?: string | null,
  of?: EnergyUnit,
): string | null {
  const w = homeEnergySetupWords(locale);
  const found = waiting(setup, m);
  const unit = found ?? (m.unit ? setup.units.find((u) => u.id === m.unit) : of);
  const role = wordOf(w.roles, m.role ?? unit?.role);
  const name = unit?.name ?? role;
  const need = wordOf(w.needs, m.need);
  const text = found
    ? w.missing.use
    : m.what === 'permission' && unit?.steers === 'rehearsal'
      ? w.missing.permissionAdvice
      : wordOf(w.missing, m.what);
  if (!text) return null;
  const vars: Record<string, string | null> = {
    name,
    role: role?.toLocaleLowerCase(formatLocaleOf(locale)) ?? null,
    need,
    setting: wordOf(m.what === 'limit' ? w.limits : w.settings, m.setting),
  };
  // A sentence with a hole in it says nothing.
  for (const [, hole] of text.matchAll(/\{(\w+)\}/g)) if (!hole || !vars[hole]) return null;
  return fillWords(text, vars as Record<string, string>);
}

export interface EnergyTodo {
  key: string;
  text: string;
  place: EnergyPlace;
}

function todosOf(
  setup: EnergySetup,
  missing: readonly EnergyMissing[],
  locale?: string | null,
  of?: EnergyUnit,
): EnergyTodo[] {
  const seen = new Set<string>();
  return solvable(setup, missing, of).flatMap((m) => {
    const text = energyMissingText(m, setup, locale, of);
    if (!text || seen.has(text)) return [];
    seen.add(text);
    return [{ key: text, text, place: energyMissingPlace(m, waiting(setup, m) ?? of) }];
  });
}

/* The one next thing ----------------------------------------------------------------------------------------------- */

export interface EnergyNext {
  text: string;
  place: EnergyPlace;
  /** Only the owner can do it, and this person isn't. */
  owners: boolean;
}

/** What stands between this home and Home doing what was chosen, one thing at a time. Null when nothing does. */
export function energyNext(setup: EnergySetup, role: HomeRole, locale?: string | null): EnergyNext | null {
  const w = homeEnergySetupWords(locale, energyOnlyAdvice(setup));
  const say = (text: string, part: EnergyPlace['part'], unit: string | null = null): EnergyNext => ({
    text,
    place: { part, unit, field: null },
    owners: role !== 'owner' && part !== 'functions' && part !== 'contract' && part !== 'permissions',
  });
  if (setup.origin === 'moved') return say(w.glance.goThrough, 'equipment');
  const used = setup.units.filter(energyUnitUsed);
  if (used.length === 0) return say(w.glance.choose, 'equipment');
  // A device someone checked before and that changed since stops more than a question nobody answered.
  const broken = used.find((u) => u.problem !== null && wordOf(w.problem, u.problem));
  if (broken?.problem)
    return say(
      `${broken.name}: ${w.problem[broken.problem]}`,
      broken.problem === 'ignores' ? 'check' : 'equipment',
      broken.id,
    );
  const chosen = setup.functions.filter((f) => f.function !== 'fuse_guard' && f.on);
  const guard = setup.functions.filter((f) => f.function === 'fuse_guard');
  for (const row of [...guard, ...chosen]) {
    if (row.ready) continue;
    const [todo] = todosOf(setup, row.missing, locale);
    if (todo) return { ...say(todo.text, todo.place.part), place: todo.place };
  }
  if (chosen.length === 0) return say(w.glance.pick, 'functions');
  if (!setup.on && setup.rule === null)
    return { ...say(w.glance.switchOn, 'functions'), owners: role !== 'owner' };
  return null;
}

/* The page --------------------------------------------------------------------------------------------------------- */

export type EnergyTone = 'plain' | 'ok' | 'advice' | 'warn';

/** On is green only while something is really steered. */
export function energyStateTone(state: EnergySetup['state']): EnergyTone {
  if (state === 'on') return 'ok';
  if (state === 'rehearsal') return 'advice';
  return state === 'attention' || state === 'paused' ? 'warn' : 'plain';
}

export interface EnergyGlance {
  /** What Home does by itself, or why it is nothing. Null in a home that only gets advice: there it is no question. */
  does: { names: string[]; none: string } | null;
  /** What it only gives advice about; empty leaves the line out. */
  advises: string[];
  next: EnergyNext | null;
}

export interface EnergyReadingRow {
  need: EnergyNeed;
  label: string;
  /** Null: no reading now. */
  value: string | null;
  asOf: string | null;
  required: boolean;
  here: boolean;
}

export interface EnergyCommandRow {
  command: EnergyCommand;
  label: string;
  here: boolean;
  /** How the last try went. */
  proof: string | null;
}

export interface EnergyUnitView {
  id: string;
  unit: EnergyUnit;
  name: string;
  room: string | null;
  state: string;
  used: boolean;
  /** Someone still has to say yes or no. */
  open: boolean;
  /** Using it lets Home switch it off when the fuse is full: said before someone says yes. */
  sheds: boolean;
  /** What Home may do with it. */
  steers: { text: string; tone: EnergyTone } | null;
  /** The same under the name, where it differs from the rest of the home. */
  note: string | null;
  /** It isn't the device it was: Home takes nothing for it until its owner says this is the one. */
  again: boolean;
  problem: string | null;
  todos: EnergyTodo[];
  readings: EnergyReadingRow[];
  commands: EnergyCommandRow[];
  /** An add-on whose action Home may not use yet. */
  allow: string | null;
}

export interface EnergyRoleGroup {
  role: EnergyUnitRole;
  title: string;
  units: EnergyUnitView[];
}

export interface EnergyFunctionView {
  function: EnergyFunction;
  name: string;
  sub: string;
  on: boolean;
  kind: EnergyFunctionKind;
  /** How it stands, in a few words; null when it isn't chosen. */
  says: { text: string; tone: EnergyTone } | null;
  /** The guard is no choice. */
  choice: boolean;
  /** This person may switch it. */
  may: boolean;
  todos: EnergyTodo[];
  /** Not chosen, and this home has nothing for it: said quietly, since nobody asked for it. */
  gap: string | null;
  /** The unit does it by itself. */
  note: string | null;
}

export interface EnergySetupView {
  state: { word: string; sub: string; tone: EnergyTone };
  /** Home steers nothing here: every word on the page follows it. */
  advice: boolean;
  /** Named so that a home that only gets advice never reads as one that is steered. */
  switch: string;
  owner: boolean;
  glance: EnergyGlance;
  groups: EnergyRoleGroup[];
  without: { role: EnergyUnitRole; title: string }[];
  functions: EnergyFunctionView[];
  battery: boolean;
}

/** A reading this old is shown with its time. */
const OLD_MS = 10 * 60_000;

export function energyUnitView(setup: EnergySetup, unit: EnergyUnit, o: HomeViewOptions): EnergyUnitView {
  const advice = energyOnlyAdvice(setup);
  const w = homeEnergySetupWords(o.locale, advice);
  const now = (o.now ?? new Date()).getTime();
  const used = energyUnitUsed(unit);
  const allow = unit.commands.some(
    (c) => c.value !== null && c.permission !== null && c.permission !== 'allowed',
  );
  return {
    id: unit.id,
    unit,
    name: unit.name,
    room: unit.room,
    state: used ? w.equipment.used : unit.state === 'left_out' ? w.equipment.leftOut : w.equipment.suggested,
    used,
    open: unit.state === 'suggested' || unit.state === 'possible',
    sheds: unit.role === 'hot_water' && unit.steers === 'live',
    steers:
      unit.steers === 'rehearsal'
        ? { text: w.equipment.rehearsal, tone: 'advice' }
        : unit.steers === 'reads'
          ? { text: w.equipment.reads, tone: 'plain' }
          : null,
    note: unit.steers === 'rehearsal' && !advice ? w.equipment.rehearsal : null,
    again: used && unit.problem === 'changed',
    problem: wordOf(w.problem, unit.problem ?? undefined),
    todos: used && unit.problem !== 'changed' ? todosOf(setup, unit.missing, o.locale, unit) : [],
    readings: unit.readings.flatMap((r) => {
      const label = wordOf(w.needs, r.need);
      if (!label) return [];
      const old = r.asOf !== null && (r.check === 'silent' || now - Date.parse(r.asOf) > OLD_MS);
      return [
        {
          need: r.need,
          label,
          value: energyReadingValue(r, o.locale),
          asOf: old && r.asOf ? fillWords(w.equipment.asOf, { time: energyMoment(r.asOf, o) }) : null,
          required: r.required,
          here: r.value !== null,
        },
      ];
    }),
    commands: unit.commands.flatMap((c) => {
      const label = wordOf(w.commands, c.command);
      if (!label) return [];
      return [
        {
          command: c.command,
          label,
          here: c.value !== null,
          proof: c.value !== null && unit.steers === 'live' ? wordOf(w.check.proof, c.proof) : null,
        },
      ];
    }),
    allow: allow
      ? fillWords(unit.steers === 'rehearsal' ? w.equipment.allowAdvice : w.equipment.allow, {
          name: unit.name,
        })
      : null,
  };
}

/** The unit heats all its water once a week by a program of its own. */
const heatsWeekly = (setup: EnergySetup): boolean =>
  setup.units.some(
    (u) =>
      energyUnitUsed(u) &&
      u.role === 'hot_water' &&
      u.readings.some((r) => r.need === 'water_program' && (r.word === 'on' || r.now === 1)),
  );

export function energySetupView(setup: EnergySetup, role: HomeRole, o: HomeViewOptions): EnergySetupView {
  const advice = energyOnlyAdvice(setup);
  const w = homeEnergySetupWords(o.locale, advice);
  const owner = role === 'owner';
  const functions = setup.functions.flatMap((row): EnergyFunctionView[] => {
    const words = Object.hasOwn(w.functions, row.function) ? w.functions[row.function] : null;
    if (!words) return [];
    const kind = functionKind(setup, row);
    const nothing = row.missing.find((m) => m.what === 'equipment');
    const choice = row.function !== 'fuse_guard';
    const says =
      // Where everything is advice the page says so once, on top.
      kind === 'no' || (kind === 'advises' && advice)
        ? null
        : {
            text: w.functionState[kind],
            tone: (kind === 'does'
              ? 'ok'
              : kind === 'advises'
                ? 'advice'
                : kind === 'waits'
                  ? 'warn'
                  : 'plain') as EnergyTone,
          };
    return [
      {
        function: row.function,
        name: words.name,
        sub: onlyAdvises(setup, row) ? w.adviceSub[row.function] : words.sub,
        on: row.on,
        kind,
        says,
        choice,
        may: choice && (owner || (role === 'admin' && row.function !== 'legionella')),
        todos: row.ready || !row.on ? [] : todosOf(setup, row.missing, o.locale),
        gap: !row.on && nothing ? energyMissingText(nothing, setup, o.locale) : null,
        note: row.function === 'legionella' && heatsWeekly(setup) ? w.watching : null,
      },
    ];
  });
  const named = (kind: EnergyFunctionKind) => functions.filter((f) => f.kind === kind).map((f) => f.name);
  const running = setup.on && setup.state !== 'paused';
  const views = setup.units.map((u) => energyUnitView(setup, u, o));
  return {
    state: { word: w.state[setup.state], sub: w.stateSub[setup.state], tone: energyStateTone(setup.state) },
    advice,
    switch: advice ? w.onAdvice : w.on,
    owner,
    glance: {
      does: advice
        ? null
        : {
            names: running ? named('does') : [],
            none: !setup.on
              ? w.glance.doesOff
              : setup.state === 'paused'
                ? w.glance.doesPaused
                : w.glance.doesNothing,
          },
      advises: setup.on ? named('advises') : [],
      next: energyNext(setup, role, o.locale),
    },
    groups: ENERGY_UNIT_ROLES.flatMap((r) => {
      const units = views.filter((v) => v.unit.role === r);
      return units.length ? [{ role: r, title: w.roles[r], units }] : [];
    }),
    without: setup.without
      .filter((r) => !setup.units.some((u) => u.role === r))
      .flatMap((r) => (Object.hasOwn(w.roles, r) ? [{ role: r, title: w.roles[r] }] : [])),
    functions,
    battery: setup.units.some((u) => energyUnitUsed(u) && u.role === 'battery'),
  };
}

/* Checking a reading ----------------------------------------------------------------------------------------------- */

/** What can count the other way round. A temperature or a word can't. */
const DIRECTED: ReadonlySet<EnergyNeed> = new Set([
  'grid_power',
  'phase_1',
  'phase_2',
  'phase_3',
  'home_power',
  'solar_power',
  'battery_power',
  'charger_power',
  'water_power',
  'unit_power',
]);

export interface EnergyCheckRow {
  need: EnergyNeed;
  says: string;
  state: string;
  tone: EnergyTone;
  todo: string | null;
  /** The answers this person may give now. */
  may: readonly ('right' | 'other_way' | 'turn')[];
}

function checkSays(r: EnergyUnitReading, locale?: string | null): string {
  const w = homeEnergySetupWords(locale);
  const { says } = w.check;
  const label = wordOf(w.needs, r.need) ?? '';
  const value = energyReadingValue(r, locale);
  if (value === null)
    return fillWords(w.check.value, { need: label, value: w.equipment.noReading.toLowerCase() });
  if (r.now === null) return fillWords(w.check.value, { need: label, value });
  const size = energyReadingValue({ ...r, now: Math.abs(r.now) }, locale) ?? value;
  const still = Math.abs(r.now) < 1;
  switch (r.need) {
    case 'grid_power':
      return fillWords(still ? says.nothing : r.now > 0 ? says.grid_in : says.grid_out, { power: size });
    case 'battery_power':
      return fillWords(still ? says.nothing : r.now > 0 ? says.battery_in : says.battery_out, {
        power: size,
      });
    case 'solar_power':
      return fillWords(r.now < 0 ? says.nothing : says.solar, { power: value });
    case 'charger_power':
      return fillWords(r.now < 0 ? says.nothing : says.car, { power: value });
    case 'phase_1':
    case 'phase_2':
    case 'phase_3':
      return fillWords(says.phase, { n: r.need.slice(-1), amps: value });
    default:
      return fillWords(w.check.value, { need: label, value });
  }
}

/** The required readings of one unit, as someone would check them against what they see. */
export function energyCheckRows(
  readings: readonly EnergyUnitReading[],
  owner: boolean,
  locale?: string | null,
): EnergyCheckRow[] {
  const w = homeEnergySetupWords(locale);
  return readings
    .filter((r) => r.required && r.value !== null && wordOf(w.needs, r.need))
    .map((r) => ({
      need: r.need,
      says: checkSays(r, locale),
      state: w.check.state[r.check],
      tone: r.check === 'right' ? 'ok' : r.check === 'unclear' ? 'plain' : 'warn',
      todo: r.check === 'unclear' ? wordOf(w.check.todo, r.todo ?? undefined) : null,
      may: !owner
        ? []
        : r.check === 'unclear'
          ? DIRECTED.has(r.need)
            ? ['right', 'other_way']
            : ['right']
          : r.check === 'other_way'
            ? ['turn']
            : [],
    }));
}

/** Whether the parts add up; null while one is missing, since then nothing can be said. */
export function energyBalanceText(
  balance: EnergySetupCheckOutput['balance'],
  locale?: string | null,
): { text: string; tone: EnergyTone } | null {
  const w = homeEnergySetupWords(locale).check;
  if (balance.off === null) return null;
  const off = Math.abs(balance.off);
  const most = Math.max(
    ...[balance.grid, balance.solar, balance.battery, balance.home].map((v) => Math.abs(v ?? 0)),
  );
  return off > 200 && off > most * 0.1
    ? { text: fillWords(w.addsNot, { power: energyPower(off, locale) }), tone: 'warn' }
    : { text: w.adds, tone: 'ok' };
}

/** A unit Home may steer live has something to try; a unit that is only read or advised on hasn't. */
export const energyUnitTries = (unit: EnergyUnit): boolean =>
  unit.steers === 'live' && unit.commands.some((c) => c.value !== null);

/** The worst of a unit's commands: one that ignores Home matters more than one that works. */
export function energyUnitProof(unit: EnergyUnit): EnergyUnit['commands'][number]['proof'] | null {
  const proofs = unit.commands.filter((c) => c.value !== null && c.required).map((c) => c.proof);
  return (['ignored', 'failed', 'untested', 'works'] as const).find((p) => proofs.includes(p)) ?? null;
}

/** Where a unit stands as a whole: a wrong reading first, then one nobody is sure of, then whether it listens. */
export function energyUnitStands(
  unit: EnergyUnit,
  locale?: string | null,
): { text: string; tone: EnergyTone; look: boolean } {
  const w = homeEnergySetupWords(locale).check;
  const checks = unit.readings.filter((r) => r.required).map((r) => r.check);
  const wrong = (['other_way', 'silent', 'unclear'] as const).find((c) => checks.includes(c));
  if (wrong) return { text: w.state[wrong], tone: 'warn', look: true };
  const proof = energyUnitTries(unit) ? energyUnitProof(unit) : null;
  if (proof && proof !== 'works') return { text: w.proof[proof], tone: 'warn', look: true };
  return { text: w.state.right, tone: 'ok', look: false };
}

export interface EnergyTestView {
  /** What will happen, before someone presses. */
  sub: string;
  running: string | null;
  result: { text: string; tone: EnergyTone } | null;
}

export function energyTestView(
  unit: EnergyUnit,
  test: EnergySetupTestOutput | null,
  locale?: string | null,
): EnergyTestView {
  const w = homeEnergySetupWords(locale).check;
  const name = (text: string) => fillWords(text, { name: unit.name });
  const sub =
    unit.role === 'car_charger' || unit.role === 'hot_water' ? w.testSub[unit.role] : w.testSub.other;
  const proof = energyUnitProof(unit);
  const stands = proof && {
    text: w.proof[proof],
    tone: (proof === 'works' ? 'ok' : proof === 'untested' ? 'plain' : 'warn') as EnergyTone,
  };
  if (!test || test.state === 'never') return { sub, running: null, result: stands };
  if (test.state === 'running')
    return { sub, running: test.step ? name(w.testStep[test.step]) : null, result: null };
  if (test.state === 'works') return { sub, running: null, result: { text: w.proof.works, tone: 'ok' } };
  const why = wordOf(w.testWhy, test.why ?? undefined);
  return { sub, running: null, result: { text: name(why ?? w.proof.failed), tone: 'warn' } };
}

/* What Home does now ----------------------------------------------------------------------------------------------- */

export interface EnergyDoingRow {
  key: string;
  title: string;
  why: string | null;
  /** The power or current, and from or until when. */
  detail: string | null;
  tone: EnergyTone;
  device: string | null;
  /** Its device is a car charger, which has a card of its own. */
  charger: boolean;
  state: EnergyNow['doing'][number]['state'];
}

export interface EnergyFuseView {
  word: string;
  tone: EnergyTone;
  /** Only while it isn't fine: a quiet line is enough then. */
  phases: { line: number; text: string; share: number; tone: EnergyTone }[];
}

export interface EnergyNowProblem {
  key: string;
  text: string;
  /** The device its owner may say they switched off themselves. */
  stop: { device: string; name: string } | null;
  /** The setup page says it at the device itself. */
  atDevice: boolean;
}

export interface EnergyNowView {
  state: { word: string; tone: EnergyTone };
  sub: string | null;
  problems: EnergyNowProblem[];
  /** Nothing in it is steered. */
  onlyAdvice: boolean;
  /** What Home does or will do itself. */
  live: EnergyDoingRow[];
  /** What it would do. */
  advice: EnergyDoingRow[];
  nothing: boolean;
  fuse: EnergyFuseView | null;
  earlier: { key: string; text: string; time: string }[];
}

const GROUPS: Record<EnergyFunction, keyof HomeEnergySetupWords['now']['doing']> = {
  fuse_guard: 'fuse_guard',
  car_sun: 'car',
  car_cheap: 'car',
  water_sun: 'water',
  water_cheap: 'water',
  legionella: 'legionella',
  battery_cheap: 'battery_cheap',
  battery_peak: 'battery_peak',
  negative_price: 'negative_price',
  precool: 'precool',
};
const groupOf = (f: EnergyFunction) => (Object.hasOwn(GROUPS, f) ? GROUPS[f] : null);

const ORDER = { active: 0, held_back: 1, waiting: 2 } as const;

/** `advice`: what the setup says of the home, for who may read it; what goes on says it for everyone else. */
export function energyNowView(now: EnergyNow, o: HomeViewOptions, advice?: boolean): EnergyNowView {
  const only =
    now.state === 'rehearsal' || (advice ?? (now.doing.length > 0 && now.doing.every((d) => d.rehearsal)));
  const w = homeEnergySetupWords(o.locale, only);
  const { locale } = o;
  // One charger needs no name; with two it says which car.
  const chargers = new Set(now.doing.filter((d) => groupOf(d.function) === 'car').map((d) => d.device)).size;
  const rows = now.doing.flatMap((d, i): (EnergyDoingRow & { advice: boolean })[] => {
    const group = groupOf(d.function);
    if (!group) return [];
    const advice = d.rehearsal || only;
    const name = d.name ?? w.functions[d.function].name;
    const words = (advice ? w.now.would : w.now.doing)[group][d.state];
    const at = d.from
      ? fillWords(w.now.from, { time: energyMoment(d.from, o) })
      : d.until
        ? fillWords(w.now.until, { time: energyMoment(d.until, o) })
        : null;
    const size =
      d.watts !== null && Math.abs(d.watts) >= 1
        ? energyPower(d.watts, locale)
        : d.amps !== null && d.amps >= 1
          ? energyAmps(d.amps, locale)
          : null;
    return [
      {
        key: `${d.function}:${d.unit ?? i}`,
        title: `${fillWords(words, { name })}${group === 'car' && chargers > 1 && !words.includes('{name}') ? ` · ${name}` : ''}`,
        why: wordOf(w.now.why, d.why),
        detail: [at, size].filter(Boolean).join(' · ') || null,
        tone: advice ? 'advice' : d.state === 'active' ? 'ok' : d.state === 'held_back' ? 'warn' : 'plain',
        device: d.device,
        charger: group === 'car',
        state: d.state,
        advice,
      },
    ];
  });
  rows.sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  const fuse = now.fuse;
  const strain = (state: NonNullable<EnergyNow['fuse']>['state']): EnergyTone =>
    state === 'fine' ? 'plain' : 'warn';
  const loud =
    now.state === 'attention' || now.state === 'paused' || now.state === 'starting' || now.state === 'off';
  return {
    state: { word: w.state[now.state], tone: energyStateTone(now.state) },
    // Off doesn't leave everything alone while something Home switched on wasn't seen off yet.
    sub:
      now.state === 'off' && now.problems.some((p) => p.problem === 'does_not_stop')
        ? w.now.switchedOff.whileOff
        : loud
          ? w.stateSub[now.state]
          : null,
    problems: now.problems.flatMap((p, i) => {
      const text = wordOf(w.now.problem, p.problem);
      if (!text || (text.includes('{name}') && !p.name)) return [];
      const { device, name } = p;
      return [
        {
          key: `${p.problem}:${p.device ?? p.unit ?? i}`,
          text: fillWords(text, { name: name ?? '' }),
          stop: p.problem === 'does_not_stop' && device && name ? { device, name } : null,
          atDevice: ['changed', 'gone', 'ignores'].includes(p.problem),
        },
      ];
    }),
    onlyAdvice: only,
    live: rows.filter((r) => !r.advice),
    advice: rows.filter((r) => r.advice),
    nothing: rows.length === 0 && now.state !== 'off',
    fuse: fuse && {
      word: w.now.fuseState[fuse.state],
      tone: strain(fuse.state),
      phases:
        fuse.state === 'fine'
          ? []
          : fuse.phases.map((p) => ({
              line: p.line,
              text: fillWords(w.now.phase, {
                n: String(p.line),
                amps:
                  p.amps === null
                    ? w.equipment.noReading.toLowerCase()
                    : energyAmps(Math.abs(p.amps), locale),
                fuse: energyAmps(fuse.fuseA, locale),
              }),
              share: p.amps === null ? 0 : Math.min(100, (Math.abs(p.amps) / fuse.fuseA) * 100),
              tone: p.amps !== null && Math.abs(p.amps) >= fuse.fuseA * 0.9 ? 'warn' : 'plain',
            })),
    },
    // A home that only gets advice did nothing earlier either.
    earlier: (only ? [] : now.recent).flatMap((r, i) => {
      if (!groupOf(r.function)) return [];
      const what = r.name ?? w.functions[r.function].name;
      const why = wordOf(w.now.why, r.why);
      return [
        {
          key: `${r.at}:${i}`,
          time: energyMoment(r.at, o),
          text: `${what} ${w.now.did[r.did]}.${why ? ` ${why}` : ''}`,
        },
      ];
    }),
  };
}

/**
 * Whether the Energy tab shows the card at all: the household only once Home does something with its energy, or when
 * something it switched on may still be on.
 */
export function energyCardShown(now: EnergyNow | null | undefined, role: HomeRole | null): boolean {
  if (!now || role === null) return false;
  return now.state !== 'off' || now.problems.length > 0 || role === 'owner' || role === 'admin';
}

/* The charger's card ------------------------------------------------------------------------------------------------ */

/** What the charger's modal offers the owner under “Home doesn't steer this charger”. */
export type EnergyChargerOffer = { kind: 'set_up' | 'advice'; unit: string };

export function energyChargerOffer(
  setup: EnergySetup | null | undefined,
  charger: { device: string; blocked: string | null },
): EnergyChargerOffer | null {
  if (!setup || !['no_manager', 'manager_off', 'not_linked'].includes(charger.blocked ?? '')) return null;
  const unit = setup.units.find((u) => u.role === 'car_charger' && u.device === charger.device);
  if (!unit) return null;
  return { kind: unit.steers === 'rehearsal' ? 'advice' : 'set_up', unit: unit.id };
}
