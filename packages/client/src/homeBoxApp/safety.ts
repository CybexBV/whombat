/**
 * A home's safety sensors in the apps (Home API 2.59): smoke, heat, carbon monoxide, gas and water. What goes off now,
 * where it is and what to do; what a detector needs; and the owner's or admin's choice of detectors, who is warned, and
 * a test of each. Pure and shared by the web and the phone; `safetyReact.ts` reads and asks.
 *
 * Home only sends messages about them and replaces no certified detector, so nothing here says that anyone was reached:
 * it says to how many people a message went, or that none did. A warning stays on the page while the detector is lost
 * or the session is away, and a detector Home doesn't hear from is never counted as one that watches.
 */
import {
  HOME_SAFETY_MINOR,
  type HomeApiVersion,
  type HomeRole,
  SAFETY_KINDS,
  SAFETY_PEOPLE_MAX,
  SAFETY_TEST_MINUTES,
  type SafetyActive,
  type SafetyAlarmRow,
  type SafetyFound,
  type SafetyKind,
  type SafetyOutput,
  SafetySaveInput,
  type SafetySaveOutput,
  type SafetySensorRow,
  type SafetySensorSetup,
  type SafetySensorState,
  type SafetySetupOutput,
  type SafetyTo,
} from '@whombat/home-api/v2';
import { type HomeViewOptions, homeClock, homeDayKey, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_SAFETY_WORDS } from '../i18n/messages/homeSafety';
import { fillWords } from './words';

export type {
  SafetyFound,
  SafetyKind,
  SafetyOutput,
  SafetySetupOutput,
  SafetyTo,
} from '@whombat/home-api/v2';
export { SAFETY_KINDS } from '@whombat/home-api/v2';

export function homeSafetyWords(locale?: string | null) {
  return clientTree(locale, HOME_SAFETY_WORDS);
}
export type HomeSafetyWords = ReturnType<typeof homeSafetyWords>;

/** Whether the Home box tells about safety sensors. Below it nothing of this shows. */
export function homeSafetySpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_SAFETY_MINOR;
}

/** Owners and admins choose and test the detectors. */
export function homeSafetySetUp(role: HomeRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/** `14:21` today, else the day with the time (`Thursday 02:35`): a warning's time is never only a weekday. */
export function homeSafetyWhen(iso: string, o: HomeViewOptions): string {
  const now = o.now ?? new Date();
  const time = homeClock(iso, o);
  return homeDayKey(new Date(iso), o) === homeDayKey(now, o) ? time : `${homeSince(iso, o)} ${time}`;
}

/* What Home says now --------------------------------------------------------------------------------------------- */

export interface HomeSafetyWarning {
  id: string;
  kind: SafetyKind;
  /** The room first, as that is what a person needs in one second: “Smoke: Landing”. */
  title: string;
  /** What to do, as the first thing under it. */
  act: string;
  /** Since when, and to how many people a message went. */
  since: string;
  told: string;
  /** Nobody has been sent a message: this stands out. */
  untold: boolean;
  /** Who said they know, once someone did. */
  known: string | null;
  /** Home lost the detector while it went off. */
  lost: string | null;
  /** A test: only the person who asked hears of it. */
  test: boolean;
}

export interface HomeSafetySensorView {
  id: string;
  kind: SafetyKind;
  name: string;
  state: SafetySensorState;
  stateText: string;
  /** Room, battery, last heard or tested, as they matter. */
  detail: string;
  /** It isn't watching, or soon won't be: this stands out. */
  look: boolean;
  /** `off`: it says nothing Home can go by. `low`: it still works. */
  tone: 'off' | 'low' | null;
  batteryLow: boolean;
  tested: string;
  testDue: boolean;
  /** Others on the network could fake this warning, or keep it from coming. */
  imitable: boolean;
  /** It never said anything about what it detects: what a person does to settle that. */
  unheard: string | null;
  /** A test that runs now. */
  testing: { until: string; line: string; passed: string | null } | null;
}

export interface HomeSafetyView {
  /** Going off now: real ones first, water after what people must get away from, newest first. */
  warnings: readonly HomeSafetyWarning[];
  /** “3 detectors watch your home”: only those Home hears from. */
  quiet: string;
  /** None of the detectors reports. */
  silent: boolean;
  sensors: readonly HomeSafetySensorView[];
  /** The detectors to look at. */
  look: readonly HomeSafetySensorView[];
  /** Over in the last seven days. */
  earlier: readonly { id: string; text: string }[];
  /** Detectors nobody added yet; null for none, or for a member. */
  found: string | null;
  /** Why no message would go out now. */
  reach: string | null;
  /** The way to the settings: they only have to be set up where Home watches no detector at all. */
  openSetup: string;
}

const HALF_YEAR_MS = 183 * 24 * 60 * 60 * 1000;

/** Where it is: its room, with its own name when that says more. */
export function homeSafetyPlace(row: { readonly name: string; readonly roomName: string | null }): string {
  const { name, roomName } = row;
  if (!roomName) return name;
  const own = name.toLocaleLowerCase();
  const room = roomName.toLocaleLowerCase();
  if (own.includes(room)) return name;
  return room.includes(own) ? roomName : `${roomName} · ${name}`;
}

function warningView(
  a: SafetyAlarmRow,
  sensor: SafetySensorRow | undefined,
  person: (id: string) => string | null | undefined,
  o: HomeViewOptions,
): HomeSafetyWarning {
  const w = homeSafetyWords(o.locale);
  const title = fillWords(w.now[a.kind], { name: homeSafetyPlace(a) });
  const name = a.answered ? person(a.answered.person) : null;
  return {
    id: a.id,
    kind: a.kind,
    title: a.test ? fillWords(w.testing, { what: title }) : title,
    act: w.act[a.kind],
    since: fillWords(w.since, { time: homeSafetyWhen(a.startedAt, o) }),
    told: a.told > 0 ? w.told(a.told, { count: String(a.told) }) : w.toldNobody,
    untold: a.told === 0,
    known: a.answered
      ? fillWords(name ? w.known : w.knownSomeone, {
          name: name ?? '',
          time: homeSafetyWhen(a.answered.at, o),
        })
      : null,
    lost: sensor && (sensor.state === 'lost' || sensor.state === 'unknown') ? w.lostActive : null,
    test: a.test,
  };
}

function sensorView(s: SafetySensorRow, alarms: readonly SafetyAlarmRow[], o: HomeViewOptions) {
  const w = homeSafetyWords(o.locale);
  const now = (o.now ?? new Date()).getTime();
  const low = s.battery === 'low';
  // One that never spoke isn't one Home lost: a leak sensor may only speak once something changes.
  const unheard = s.state === 'lost' && s.heard === null;
  const stateText = unheard ? w.unheard : w.states[s.state];
  const off = s.state === 'lost' || s.state === 'fault' || s.state === 'unknown';
  const testDue = s.testedAt !== null && now - Date.parse(s.testedAt) > HALF_YEAR_MS;
  const tested = s.testedAt ? fillWords(w.tested, { date: homeSafetyWhen(s.testedAt, o) }) : w.neverTested;
  const heard = s.heard ? fillWords(w.lastHeard, { time: homeSafetyWhen(s.heard, o) }) : w.neverHeard;
  const until = s.testingUntil && Date.parse(s.testingUntil) > now ? s.testingUntil : null;
  const went = until
    ? alarms.find(
        (a) =>
          a.sensor === s.id &&
          a.test &&
          Date.parse(a.startedAt) >= Date.parse(until) - SAFETY_TEST_MINUTES * 60_000,
      )
    : undefined;
  const view: HomeSafetySensorView = {
    id: s.id,
    kind: s.kind,
    name: homeSafetyPlace(s),
    state: s.state,
    stateText,
    detail: [
      w.kinds[s.kind],
      stateText,
      off && !unheard ? heard : null,
      low ? w.battery : null,
      off ? null : tested,
    ]
      .filter(Boolean)
      .join(' · '),
    look: off || low,
    tone: off ? 'off' : low ? 'low' : null,
    batteryLow: low,
    imitable: s.canBeImitated,
    tested,
    testDue,
    unheard: unheard && !until ? w.unheardLine : null,
    testing: until
      ? {
          until,
          line: fillWords(w.test.running, { time: homeSafetyWhen(until, o) }),
          passed: went ? (went.told > 0 ? w.test.ok : w.test.silent) : null,
        }
      : null,
  };
  return view;
}

/** The home's safety as the pages draw it. `person` names who said they know. */
export function homeSafetyView(
  s: SafetyOutput,
  o: HomeViewOptions,
  person: (id: string) => string | null | undefined = () => null,
): HomeSafetyView {
  const w = homeSafetyWords(o.locale);
  const byId = new Map(s.sensors.map((x) => [x.id, x]));
  const going = s.alarms.filter((a) => a.endedAt === null);
  const warnings = [...going]
    .sort(
      (a, b) =>
        Number(a.test) - Number(b.test) ||
        // Water costs a floor; the others cost lives, so they stand first.
        Number(a.kind === 'water') - Number(b.kind === 'water') ||
        Date.parse(b.startedAt) - Date.parse(a.startedAt),
    )
    .map((a) => warningView(a, byId.get(a.sensor), person, o));
  const sensors = s.sensors.map((x) => sensorView(x, s.alarms, o));
  const working = s.sensors.filter((x) => x.state === 'ok' || x.state === 'active').length;
  return {
    warnings,
    quiet: !sensors.length
      ? w.noneYet
      : working
        ? w.quiet(working, { count: String(working) })
        : w.noneWorking,
    silent: sensors.length > 0 && working === 0,
    sensors,
    look: sensors.filter((x) => x.look),
    earlier: s.alarms
      .filter((a) => a.endedAt !== null && !a.test)
      .map((a) => ({
        id: a.id,
        text: fillWords(w.over, {
          what: fillWords(w.now[a.kind], { name: homeSafetyPlace(a) }),
          from: homeSafetyWhen(a.startedAt, o),
          until: homeClock(a.endedAt as string, o),
        }),
      })),
    found: s.found > 0 ? w.found(s.found, { count: String(s.found) }) : null,
    reach: !sensors.length ? null : !s.reach.link ? w.reach.off : s.reach.people === 0 ? w.reach.none : null,
    openSetup: sensors.length ? w.sensors : w.openSetup,
  };
}

/** Whether something goes off for real now: every page of the Home box shows it. */
export function homeSafetyUrgent(s: SafetyOutput | null | undefined): boolean {
  return !!s?.alarms.some((a) => a.endedAt === null && !a.test);
}

/* The setup ------------------------------------------------------------------------------------------------------ */

/** The setup as a person changes it before Home saves it. */
export interface HomeSafetyDraft {
  sensors: readonly SafetySensorSetup[];
  to: SafetyTo;
  addNew: boolean;
}

export function homeSafetyDraftOf(s: SafetySetupOutput): HomeSafetyDraft {
  return { sensors: s.sensors, to: s.to, addNew: s.addNew };
}

/**
 * Whether the page shows what Home chose by itself: nobody saved it, and it watches detectors already. It can then be
 * kept as it is.
 */
export function homeSafetyDefaults(s: SafetySetupOutput): boolean {
  return s.revision === 0 && s.sensors.length > 0;
}

/**
 * A person's draft with the detectors Home began to watch since `base`, which their draft was made from. Without them,
 * saving would silently stop Home watching one it had only just found.
 */
export function homeSafetyDraftNow(
  d: HomeSafetyDraft,
  base: SafetySetupOutput,
  now: SafetySetupOutput,
): HomeSafetyDraft {
  const known = new Set([...base.sensors, ...d.sensors].map((s) => s.valueId));
  const fresh = now.sensors.filter((s) => !known.has(s.valueId));
  return fresh.length ? { ...d, sensors: [...d.sensors, ...fresh] } : d;
}

export function homeSafetyDraftChanged(s: SafetySetupOutput, d: HomeSafetyDraft): boolean {
  return JSON.stringify(homeSafetyDraftOf(s)) !== JSON.stringify(d);
}

/** What Home found that the draft doesn't have. */
export function homeSafetyFoundLeft(s: SafetySetupOutput, d: HomeSafetyDraft): SafetyFound[] {
  const has = new Set(d.sensors.map((x) => x.valueId));
  return s.found.filter((f) => !has.has(f.valueId));
}

function sensorOf(f: SafetyFound, kind: SafetyKind): SafetySensorSetup {
  const { deviceId, valueId, active, silentAfterS } = f;
  return {
    id: null,
    name: homeSafetyPlace(f).slice(0, 60).trim(),
    kind,
    deviceId,
    valueId,
    active,
    silentAfterS,
  };
}

/** A draft with a detector Home found, as the kind Home reads, or as the person says it is. */
export function homeSafetyAdd(d: HomeSafetyDraft, f: SafetyFound, kind: SafetyKind): HomeSafetyDraft {
  if (d.sensors.some((x) => x.valueId === f.valueId)) return d;
  return { ...d, sensors: [...d.sensors, sensorOf(f, kind)] };
}

/** A draft with every detector whose kind Home reads itself. One it can't tell stays for the person to say. */
export function homeSafetyAddAll(s: SafetySetupOutput, d: HomeSafetyDraft): HomeSafetyDraft {
  return homeSafetyFoundLeft(s, d).reduce((next, f) => (f.kind ? homeSafetyAdd(next, f, f.kind) : next), d);
}

export type HomeSafetySensorChange = Partial<
  Pick<SafetySensorSetup, 'name' | 'kind' | 'active' | 'silentAfterS'>
>;

export function homeSafetyEdit(
  d: HomeSafetyDraft,
  valueId: string,
  change: HomeSafetySensorChange,
): HomeSafetyDraft {
  return { ...d, sensors: d.sensors.map((x) => (x.valueId === valueId ? { ...x, ...change } : x)) };
}

export function homeSafetyRemove(d: HomeSafetyDraft, valueId: string): HomeSafetyDraft {
  return { ...d, sensors: d.sensors.filter((x) => x.valueId !== valueId) };
}

export const HOME_SAFETY_WHO = ['everyone', 'admins', 'some'] as const;
export type HomeSafetyWho = (typeof HOME_SAFETY_WHO)[number];

export function homeSafetyWho(to: SafetyTo): HomeSafetyWho {
  return 'everyone' in to ? 'everyone' : 'admins' in to ? 'admins' : 'some';
}

/** Everyone, the owners and admins, or only some people; who was chosen before stays chosen. */
export function homeSafetyTo(d: HomeSafetyDraft, who: HomeSafetyWho): HomeSafetyDraft {
  if (who === homeSafetyWho(d.to)) return d;
  const to = who === 'everyone' ? { everyone: true as const } : { admins: true as const };
  return { ...d, to: who === 'some' ? { people: [] } : to };
}

export function homeSafetyPerson(d: HomeSafetyDraft, person: string, on: boolean): HomeSafetyDraft {
  const was = 'people' in d.to ? d.to.people : [];
  const rest = was.filter((p) => p !== person);
  return { ...d, to: { people: on && rest.length < SAFETY_PEOPLE_MAX ? [...rest, person] : rest } };
}

/** The other way round: a wired contact may read closed, or off, when its detector goes off. */
export function homeSafetyActiveChoices(
  active: SafetyActive,
  locale?: string | null,
): { key: string; label: string; active: SafetyActive; chosen: boolean }[] {
  const w = homeSafetyWords(locale).readings;
  if (active.is === 'on')
    return [true, false].map((on) => ({
      key: String(on),
      label: on ? w.on : w.off,
      active: { is: 'on', on },
      chosen: active.on === on,
    }));
  if (active.is === 'open')
    return [true, false].map((open) => ({
      key: String(open),
      label: open ? w.open : w.closed,
      active: { is: 'open', open },
      chosen: active.open === open,
    }));
  // Words a detector reports itself: Home knows them, so there is nothing to turn round.
  return [];
}

const HOUR = 3_600;
const SILENCES = [6 * HOUR, 25 * HOUR, 72 * HOUR, 192 * HOUR] as const;

/** How long a detector may be silent, the saved limit among them. */
export function homeSafetySilenceChoices(
  silentAfterS: number | null,
  locale?: string | null,
): { value: number | null; label: string; chosen: boolean }[] {
  const w = homeSafetyWords(locale).silences;
  const all =
    silentAfterS === null || SILENCES.some((s) => s === silentAfterS)
      ? SILENCES
      : [...SILENCES, silentAfterS];
  const label = (s: number) => {
    const hours = Math.round(s / HOUR);
    return hours % 24 === 0
      ? w.days(hours / 24, { count: String(hours / 24) })
      : w.hours(hours, { count: String(hours) });
  };
  return [
    { value: null, label: w.device, chosen: silentAfterS === null },
    ...[...all].sort((a, b) => a - b).map((s) => ({ value: s, label: label(s), chosen: s === silentAfterS })),
  ];
}

export interface HomeSafetyDraftProblem {
  at: string;
  text: string;
}

/** What keeps the draft from being saved, by the detector's value or `to`. */
export function homeSafetyDraftProblems(
  d: HomeSafetyDraft,
  locale?: string | null,
): HomeSafetyDraftProblem[] {
  const w = homeSafetyWords(locale);
  const out: HomeSafetyDraftProblem[] = [];
  for (const s of d.sensors) if (!s.name.trim()) out.push({ at: s.valueId, text: w.pickName });
  if ('people' in d.to && !d.to.people.length) out.push({ at: 'to', text: w.pickSome });
  return out;
}

/** The draft as Home takes it at the revision seen; null when the contract itself refuses it. */
export function homeSafetySaveInput(revision: number, d: HomeSafetyDraft): SafetySaveInput | null {
  const sensors = d.sensors.map((s) => ({ ...s, name: s.name.trim() }));
  const read = SafetySaveInput.safeParse({ revision, sensors, to: d.to, addNew: d.addNew });
  return read.success ? read.data : null;
}

/** Which detectors a refused save is about, by name. */
export function homeSafetySaveRefusal(
  out: Extract<SafetySaveOutput, { status: 'refused' }>,
  d: HomeSafetyDraft,
  locale?: string | null,
): string {
  const text = homeSafetyWords(locale).refused[out.why];
  const names = out.paths.flatMap((p) => {
    const at = /^sensors[.[](\d+)/.exec(p)?.[1];
    return at === undefined ? [] : (d.sensors[Number(at)]?.name ?? []);
  });
  return names.length ? `${text} ${names.join(', ')}.` : text;
}

/** An automation that already sends a message when this detector goes off, so people would hear it twice. */
export interface HomeSafetyRoutine {
  rule: string;
  /** What the page says about it; Home switches nothing off by itself. */
  text: string;
}

export function homeSafetyRoutines(
  setup: Pick<SafetySetupOutput, 'routines'> | null,
  valueId: string,
  locale?: string | null,
): HomeSafetyRoutine[] {
  const w = homeSafetyWords(locale);
  return (setup?.routines ?? [])
    .filter((r) => r.valueId === valueId)
    .map((r) => ({ rule: r.rule, text: fillWords(w.routine, { name: r.name }) }));
}

/** A row of the setup: what it is, whether it can be changed now, and what the page says about it. */
export function homeSafetySetupRows(
  d: HomeSafetyDraft,
  now: HomeSafetyView | null,
  locale?: string | null,
  /** The saved setup: which detectors others could fake, and the automations that already warn for one. */
  setup: Pick<SafetySetupOutput, 'found' | 'routines'> | null = null,
): {
  valueId: string;
  id: string | null;
  name: string;
  kind: SafetyKind;
  detail: string;
  live: HomeSafetySensorView | null;
  goingOff: boolean;
  /** Others on the network could fake or block it. */
  imitable: boolean;
  routines: readonly HomeSafetyRoutine[];
}[] {
  const w = homeSafetyWords(locale);
  return d.sensors.map((s) => {
    const live = s.id ? (now?.sensors.find((x) => x.id === s.id) ?? null) : null;
    return {
      valueId: s.valueId,
      id: s.id,
      name: s.name.trim() || w.kinds[s.kind],
      kind: s.kind,
      detail: live ? live.detail : `${w.kinds[s.kind]} · ${w.unsaved}`,
      live,
      goingOff: live?.state === 'active',
      // One that isn't saved yet still says so from what Home found.
      imitable:
        live?.imitable ?? setup?.found.some((f) => f.valueId === s.valueId && f.canBeImitated) ?? false,
      routines: homeSafetyRoutines(setup, s.valueId, locale),
    };
  });
}

/** The kinds a person chooses from, with their words. */
export function homeSafetyKinds(locale?: string | null): { kind: SafetyKind; label: string }[] {
  const w = homeSafetyWords(locale).kinds;
  return SAFETY_KINDS.map((kind) => ({ kind, label: w[kind] }));
}
