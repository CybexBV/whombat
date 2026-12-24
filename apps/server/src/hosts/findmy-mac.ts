/**
 * Find My on the Mac, step by step (docs/archive/implementation/macos/findmy.md §4, docs/decisions/findmy-follow.md):
 * Whombat opens the app, shows its People, chooses a person and reads or pictures what Find My says, through Whombat
 * Helper and Screen Sharing, as a person would. Find My has no API and gives no coordinates.
 *
 * Someone using the Mac is left alone. A locked Mac is unlocked for the job and locked again after it, which is checked
 * and not taken for granted; Find My is quit again when it wasn't open, whatever happened in between. Choosing a person
 * makes Find My ask for where they are, and the answer comes a few seconds later: a read waits for it.
 */
import {
  findMyAge,
  findMyIsNewer,
  HOST_SCREEN_LIMITS,
  type HostFindMyCode,
  type HostFindMyPerson,
  type HostFindMyPicture,
  type HostFindMyProblem,
  type HostScreenBody,
  type HostScreenCode,
  type HostScreenOp,
  type HostScreenResult,
  type HostUiElement,
} from '@whombat/core';
import { type HostsActor, HostsError, HostsUnavailable } from './client';
import { hostsErrorText } from './errors';
import {
  buttonsOf,
  type FindMyRow,
  findMyRows,
  geocodeQuery,
  hasLocation,
  isUnnamed,
  type ListedRow,
  parseFindMyRow,
  rowId,
  rowParts,
} from './findmy-rows';
import { screenStep } from './screen';
import { HOSTS_TEXT, type HostsService } from './service';

export type Hosts = Pick<HostsService, 'call'>;

/** Find My's bundle id: its name is the Mac's language's, the id is the same everywhere. */
export const FIND_MY_APP = 'com.apple.findmy';

/** Someone touched the Mac's keyboard or mouse this recently (seconds): they are using it, so Whombat waits. */
export const FIND_MY_IN_USE_S = 60;

/** What locks a Mac's screen. */
const LOCK_KEYS = 'ctrl+cmd+q';

/** Steps of Whombat's that may count as input on the Mac: keys do, and a press the app doesn't take becomes a click. */
const OWN_INPUT: ReadonlySet<HostScreenOp> = new Set(['unlock', 'keys', 'ui.press', 'ui.open', 'ui.focus']);

/** The first Whombat Helper that reads Find My (an element's own actions, quit, the Mac's maps). */
const HELPER_MIN = [1, 1, 0] as const;

/** The steps Whombat Helper 1.1.0 brought: an older helper or agent answers them `unsupported`. */
const NEW_OPS: ReadonlySet<HostScreenOp> = new Set(['ui.action', 'ui.quit', 'map.geocode', 'map.snapshot']);

/** How long things are waited for (ms); tests shorten nothing, they inject the clock and the waits. */
export const FIND_MY_MAC_TIMING = {
  /** Find My gets this many tries, `pollMs` apart, to show its tabs (8 s). */
  openTries: 16,
  pollMs: 500,
  /** The sidebar follows a pressed tab or row a moment later. */
  settleMs: 700,
  /** Tries for the sidebar to follow. */
  settleTries: 3,
  /** Find My's map moves to the person and draws its tiles. */
  mapSettleMs: 1500,
  /** Tries, `lateMs` apart, for a location Find My asked for when a person was chosen to come in … */
  lateTries: 10,
  lateMs: 1000,
  /** … and how long at most: a busy Mac may take seconds to answer each. */
  lateForMs: 10_000,
  /** Tries to lock a Mac again, each looked at a few times, `pollMs` apart. */
  lockTries: 3,
} as const;
export type FindMyMacTiming = { -readonly [K in keyof typeof FIND_MY_MAC_TIMING]: number };

/**
 * Whether a background read waits for someone whose location didn't get newer in the last `misses` reads: three times,
 * and then every fourth read. A phone that never answers mustn't keep the Mac's screen for ten seconds each time.
 */
export const findMyPatience = (misses: number): boolean => misses < 3 || misses % 4 === 0;

export type Sleep = (ms: number) => Promise<void>;

/** The clock and the waits of a job. */
export interface MacClock {
  now: () => number;
  sleep: Sleep;
  timing: FindMyMacTiming;
}

/* Steps -------------------------------------------------------------------------------------------------------------- */

/** A job ended for a reason the person reads (`findMyProblemText`). */
export class FindMyFailed extends Error {
  constructor(readonly problem: HostFindMyProblem) {
    super(problem.code);
    this.name = 'FindMyFailed';
  }
}

/** Whether a helper's version is older than the first that reads Find My; an unreadable one isn't judged here. */
export function helperTooOld(version: string | null | undefined): boolean {
  const m = version?.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  for (let i = 0; i < 3; i++) {
    const have = v[i] ?? 0;
    const need = HELPER_MIN[i] ?? 0;
    if (have !== need) return have < need;
  }
  return false;
}

/** A refused step as a problem: a step the helper doesn't know means it (or its agent) is older than Find My. */
export function stepProblem(
  op: HostScreenOp,
  r: Pick<HostScreenResult, 'code' | 'message'>,
  instead: Partial<Record<HostScreenCode, HostFindMyCode>> = {},
): HostFindMyProblem {
  const code: HostScreenCode = r.code ?? 'failed';
  const mapped: HostFindMyCode =
    instead[code] ?? (code === 'unsupported' && NEW_OPS.has(op) ? 'helper_old' : code);
  return r.message ? { code: mapped, message: r.message } : { code: mapped };
}

/** Why a job stopped, as the person reads it; the hosts service's own refusals in Whombat's words. */
export function problemOf(err: unknown, label: string): HostFindMyProblem {
  if (err instanceof FindMyFailed) return err.problem;
  if (err instanceof HostsUnavailable)
    return err.reason === 'timeout' ? { code: 'timeout' } : { code: 'failed', message: HOSTS_TEXT.down };
  if (err instanceof HostsError)
    return {
      code: err.status === 501 ? 'unsupported' : 'failed',
      message: hostsErrorText(err, { server: label, op: 'screen' }),
    };
  return { code: 'failed' };
}

/** Whose steps they are, what stops them and by which clock they are timed. */
export interface StepsOptions {
  /** The view the looks belong to: the hosts service then writes them down as one (`X-Whombat-View`). */
  view?: string;
  /** Whombat is stopping: no new step, except those that put the Mac back. */
  closing?: () => boolean;
  now?: () => number;
}

/** The screen steps of one job, as the person who asked for it. */
export class Steps {
  /** How long each step took (ms), by op: what a test on a real Mac reads. */
  readonly took = new Map<HostScreenOp, number[]>();
  /** The opening of Find My it works in, which knows since when input is a person's. */
  open: OpenFindMy | null = null;

  constructor(
    private readonly hosts: Hosts,
    readonly serverId: string,
    private readonly actor: HostsActor,
    private readonly options: StepsOptions = {},
  ) {}

  async #send(body: HostScreenBody): Promise<HostScreenResult> {
    const now = this.options.now ?? Date.now;
    const at = now();
    try {
      return await screenStep(this.hosts, this.serverId, body, this.actor, this.options.view);
    } finally {
      const took = this.took.get(body.op);
      if (took) took.push(now() - at);
      else this.took.set(body.op, [now() - at]);
      if (this.open && OWN_INPUT.has(body.op)) this.open.handsOffAt = now();
    }
  }

  /** How many steps it sent. */
  get count(): number {
    let n = 0;
    for (const took of this.took.values()) n += took.length;
    return n;
  }

  /** A step, refused or not. */
  async try(body: HostScreenBody): Promise<HostScreenResult> {
    if (this.options.closing?.()) throw new FindMyFailed({ code: 'failed', message: HOSTS_TEXT.down });
    return this.#send(body);
  }

  /** A step that must work: its refusal ends the job with the Mac's reason. */
  async must(
    body: HostScreenBody,
    instead?: Partial<Record<HostScreenCode, HostFindMyCode>>,
  ): Promise<HostScreenResult> {
    const r = await this.try(body);
    if (!r.ok) throw new FindMyFailed(stepProblem(body.op, r, instead));
    return r;
  }

  /** A step to put things back, also while Whombat stops: tried once, null when it didn't work. */
  async quietly(body: HostScreenBody): Promise<HostScreenResult | null> {
    try {
      const r = await this.#send(body);
      return r.ok ? r : null;
    } catch {
      return null;
    }
  }

  /** Find My's elements. */
  async list(): Promise<HostUiElement[]> {
    return (
      (await this.must({ op: 'ui.list', app: FIND_MY_APP, limit: HOST_SCREEN_LIMITS.list })).elements ?? []
    );
  }
}

/* Opening Find My and putting the Mac back --------------------------------------------------------------------------- */

/** The screen's size the Mac reported, to keep a crop inside it. */
export interface ScreenSize {
  w: number | null;
  h: number | null;
}

/** Find My open on the Mac, for a job. */
export interface OpenFindMy {
  screen: ScreenSize;
  /** Nobody touched the Mac at this time and Whombat typed nothing after it: later input is a person's. */
  handsOffAt: number;
  /** Find My was in front before it was opened: on a Mac nobody used since, the last opening brought it there. */
  wasInFront: boolean;
}

/**
 * How a Mac that Whombat unlocked ended up: locked again, still open, nothing that told, or used by someone meanwhile,
 * who has it then.
 */
export type LockOutcome = 'locked' | 'open' | 'unknown' | 'used';

/**
 * Whether someone used the Mac's keyboard or mouse after `handsOffAt`. `status` was asked at `askedAt`; the time since
 * the last input is in whole seconds and counts what Whombat typed too, so only input that is surely later says so.
 */
export function usedSince(
  status: Pick<HostScreenResult, 'helper'>,
  askedAt: number,
  handsOffAt: number,
): boolean {
  const idle = status.helper?.idleS;
  return typeof idle === 'number' && askedAt - (idle + 1) * 1000 > handsOffAt;
}

export interface OpenOptions {
  /** Told before a locked Mac is unlocked; it throws to leave it locked. */
  beforeUnlock?: () => void;
  /** Whombat unlocked this Mac earlier and couldn't lock it again; it had its hands off since then. */
  leftOpenAt?: number | null;
  /** Told how locking went, when there was something to lock (now or left from before). */
  onLock?: (outcome: LockOutcome) => void;
}

/** The Mac as a job finds it, or why the job can't have it: no helper, an old one, someone using the Mac. */
async function readyMac(s: Steps, c: MacClock): Promise<{ status: HostScreenResult; askedAt: number }> {
  const ask = async () => ({ askedAt: c.now(), status: await s.must({ op: 'status' }) });
  let found = await ask();
  const helper = found.status.helper;
  if (!helper?.installed || !helper.running) throw new FindMyFailed({ code: 'no_helper' });
  if (helper.ax === false) throw new FindMyFailed({ code: 'no_access' });
  // A status without the idle time comes from an agent or helper older than Find My: such an agent would also send
  // the whole screen for the cropped picture.
  if (helperTooOld(helper.version) || helper.idleS === undefined)
    throw new FindMyFailed({ code: 'helper_old' });
  const locked = () => found.status.status?.locked === true;
  if (!locked() && helper.idleS === null) {
    // macOS doesn't always say how long the Mac was left. Without knowing, someone may be at it.
    await c.sleep(c.timing.pollMs);
    found = await ask();
    if (!locked() && typeof found.status.helper?.idleS !== 'number')
      throw new FindMyFailed({
        code: 'busy',
        message: 'macOS doesn’t say whether someone is using the Mac, so Whombat left it alone.',
      });
  }
  const idle = found.status.helper?.idleS;
  if (!locked() && typeof idle === 'number' && idle < FIND_MY_IN_USE_S)
    throw new FindMyFailed({ code: 'in_use' });
  return found;
}

/** Locks the Mac and looks whether it did: a key press that was sent isn't a screen that locked. */
export async function lockAgain(s: Steps, c: MacClock): Promise<LockOutcome> {
  let seen: boolean | null | undefined;
  for (let i = 0; i < c.timing.lockTries; i++) {
    await s.quietly({ op: 'keys', keys: LOCK_KEYS });
    for (let j = 0; j < 3; j++) {
      await c.sleep(c.timing.pollMs);
      seen = (await s.quietly({ op: 'status' }))?.status?.locked;
      if (seen === true) return 'locked';
    }
  }
  return seen === false ? 'open' : 'unknown';
}

/**
 * Opens Find My on the Mac for `work` and puts the Mac back after it: Find My quit again when it wasn't open, the
 * screen locked again when it was locked (or when Whombat left it open before and nobody used it since). Someone using
 * the Mac, a helper without Accessibility or older than Find My ends it before anything moves on the screen.
 */
export async function withFindMy<T>(
  s: Steps,
  c: MacClock,
  work: (open: OpenFindMy) => Promise<T>,
  o: OpenOptions = {},
): Promise<T> {
  const { status, askedAt } = await readyMac(s, c);
  const locked = status.status?.locked === true;
  const leftOpenAt = locked ? null : (o.leftOpenAt ?? null);
  const mustLock = locked || (leftOpenAt !== null && !usedSince(status, askedAt, leftOpenAt));
  if (locked) o.beforeUnlock?.();
  const open: OpenFindMy = {
    screen: { w: status.status?.w ?? null, h: status.status?.h ?? null },
    handsOffAt: askedAt,
    wasInFront: false,
  };
  s.open = open;
  try {
    // Inside the try: an unlock that timed out may still have unlocked the Mac, so it is locked again either way.
    if (locked) await s.must({ op: 'unlock' });
    const apps = (await s.must({ op: 'ui.apps' })).apps ?? [];
    const was = apps.find((a) => a.bundleId?.toLowerCase() === FIND_MY_APP);
    open.wasInFront = was?.active === true;
    try {
      await s.must({ op: 'ui.open', target: FIND_MY_APP }, { not_found: 'no_find_my' });
      return await work(open);
    } finally {
      if (!was) await s.quietly({ op: 'ui.quit', app: FIND_MY_APP });
    }
  } finally {
    if (mustLock) o.onLock?.(await lockAgain(s, c));
    else if (leftOpenAt !== null) o.onLock?.('used');
  }
}

/** Whether whoever has the Mac took it back since Find My was opened: they used it, or locked it. */
async function takenBack(s: Steps, c: MacClock, open: OpenFindMy): Promise<boolean> {
  const askedAt = c.now();
  const status = await s.must({ op: 'status' });
  return status.status?.locked === true || usedSince(status, askedAt, open.handsOffAt);
}

/** Whether another app is in front of Find My: its window could be in the picture. */
export async function isCovered(s: Steps): Promise<boolean> {
  const active = ((await s.must({ op: 'ui.apps' })).apps ?? []).filter((a) => a.active);
  return active.length > 0 && !active.some((a) => a.bundleId?.toLowerCase() === FIND_MY_APP);
}

/** Asks Find My to come in front of the other apps, once, where macOS left it behind them. */
export async function bringForward(s: Steps, c: MacClock): Promise<void> {
  await s.try({ op: 'ui.focus', app: FIND_MY_APP });
  await c.sleep(c.timing.settleMs);
}

/* Reading people ----------------------------------------------------------------------------------------------------- */

/** Find My's tabs (People, Devices, Items, Me), People first in any language. */
const tabsOf = (elements: readonly HostUiElement[]) => elements.filter((e) => e.role === 'AXRadioButton');

/** Waits until Find My's window shows its tabs (up to 8 s): a Mac without Find My, or signed out, never does. */
async function findMyTabs(s: Steps, c: MacClock): Promise<HostUiElement[]> {
  for (let i = 0; i < c.timing.openTries; i++) {
    const r = await s.try({ op: 'ui.list', app: FIND_MY_APP, limit: HOST_SCREEN_LIMITS.list });
    if (r.ok) {
      const tabs = tabsOf(r.elements ?? []);
      if (tabs.length) return tabs;
    } else if (r.code !== 'not_found' && r.code !== 'busy' && r.code !== 'timeout' && r.code !== 'failed')
      throw new FindMyFailed(stepProblem('ui.list', r));
    await c.sleep(c.timing.pollMs);
  }
  throw new FindMyFailed({ code: 'no_find_my' });
}

/** Presses People (the first tab, by its own name) and answers Find My's elements once the sidebar shows it. */
export async function showPeople(s: Steps, c: MacClock): Promise<HostUiElement[]> {
  const people = (await findMyTabs(s, c))[0];
  const name = people?.description || people?.title;
  if (!name) throw new FindMyFailed({ code: 'no_find_my' });
  await s.must({ op: 'ui.press', app: FIND_MY_APP, name, role: 'radio' }, { not_found: 'no_find_my' });
  let elements: HostUiElement[] = [];
  for (let i = 0; i < c.timing.settleTries; i++) {
    await c.sleep(c.timing.settleMs);
    elements = await s.list();
    // A chosen tab says 1; one that doesn't say is taken as chosen.
    const tab = tabsOf(elements)[0];
    if (!tab?.value || tab.value === '1') break;
  }
  return elements;
}

/** Rows of others that hold a person's name, tried before Whombat says it can't choose them. */
const PRESS_TRIES = 4;

/**
 * Chooses a person: presses their row, and answers whether it was theirs. A row is found by a part of its words, so by
 * the name and the middle dot after it: that part stays when “Now” becomes “1 minute ago”, and “Sam ·” isn't “Sam
 * Visser ·”. Never by everything a row says: Find My puts no-break spaces around its dots, which don't come through as
 * they are, and a Mac finds nothing by words that differ. It can still be someone else's row (“Big Sam ·”): what was
 * pressed has to be this person, else the next one that matches is tried.
 */
export async function choosePerson(s: Steps, name: string): Promise<boolean> {
  /** Presses the row found by `words`: whether it was theirs, null when there is none. */
  const press = async (words: string, index: number): Promise<boolean | null> => {
    const r = await s.try({
      op: 'ui.press',
      app: FIND_MY_APP,
      name: words.slice(0, HOST_SCREEN_LIMITS.name),
      role: 'button',
      ...(index ? { index } : {}),
    });
    if (!r.ok) {
      if (r.code === 'not_found') return null;
      throw new FindMyFailed(stepProblem('ui.press', r));
    }
    const pressed = r.element?.description ?? r.element?.title;
    return !pressed || rowParts(pressed)[0]?.slice(0, 200) === name;
  };
  // The name alone where the dot isn't found after it.
  for (const words of [`${name} ·`, name])
    for (let i = 0; i < PRESS_TRIES; i++) {
      const theirs = await press(words, i);
      if (theirs) return true;
      if (theirs === null) break;
    }
  return false;
}

/**
 * A person's row in a list, read as chosen (`listed`: as it was before); of several buttons with their name, the one that
 * has the street. They may have moved since they were listed, so a place the row itself doesn't say, and its street
 * doesn't name, is left out rather than kept from before.
 */
export function readChosen(elements: readonly HostUiElement[], listed: FindMyRow): FindMyRow | null {
  const rows = buttonsOf(elements, listed.name).flatMap((e) => {
    const row = parseFindMyRow(e.description ?? '', listed);
    if (!row) return [];
    const kept = row.address !== null && row.place !== null && row.place === listed.place;
    const said =
      rowParts(e.description ?? '').includes(row.place ?? '') ||
      row.address?.toLowerCase().includes(row.place?.toLowerCase() ?? '');
    return [kept && !said ? { ...row, place: null } : row];
  });
  return rows.find((r) => r.address) ?? rows[0] ?? null;
}

/** A person as read, before the geocoder. */
export type ReadPerson = Omit<HostFindMyPerson, 'location' | 'spot' | 'rowAt' | 'seen'> & { rowAt: number };

/** A person while Find My is read: their row as Find My lists it and as chosen, each with when it was read. */
interface Reading {
  listed: { row: ListedRow; at: number };
  chosen: {
    row: FindMyRow;
    at: number;
    /**
     * Their row in the list as it first was after someone else was chosen. A chosen row says things its own way, so what
     * the list says later is compared with what the list said, never with a chosen row.
     */
    left: { row: ListedRow; at: number } | null;
    /** They moved while they were chosen: the list's place is from before that. */
    moved: boolean;
  } | null;
  /** Their location got newer while the read waited for it. */
  late: boolean;
}

/** Whether the list has a newer location for someone than when they were chosen. */
function listIsNewer({ listed, chosen }: Reading): boolean {
  const left = chosen?.left;
  return !!left && findMyIsNewer(left.row, listed.row, listed.at - left.at);
}

/** Counts a wait for late locations: answers whether there is another try in it, and time. */
function lateLooks(c: MacClock): () => boolean {
  const until = c.now() + c.timing.lateForMs;
  let left = c.timing.lateTries;
  return () => left-- > 0 && c.now() < until;
}

/**
 * What a read says about a person: their chosen row, which has the street, unless they moved since. The place is always
 * in the list's words, when it has any: what is kept of a place is compared by them.
 */
function personOf(p: Reading): ReadPerson {
  const { row, at } = p.chosen && !listIsNewer(p) ? p.chosen : p.listed;
  const own = p.chosen?.moved === true || isUnnamed(p.listed.row);
  return {
    id: rowId(p.listed.row),
    name: p.listed.row.name,
    place: own && row === p.chosen?.row ? row.place : p.listed.row.place,
    address: row.address,
    when: row.when,
    nearby: row.nearby || p.listed.row.nearby,
    rowAt: at,
    ...(p.listed.row.twin ? { ambiguous: true } : {}),
  };
}

export interface ReadOptions {
  /** Whether to wait for this person's location to get newer. */
  worthWaiting: (id: string) => boolean;
  /** What is known before the wait, when there is anyone to wait for. */
  early?: (people: ReadPerson[]) => Promise<void>;
}

/** What a read found, whom it could choose, whom it waited for and whose location came in meanwhile. */
export interface PeopleRead {
  people: ReadPerson[];
  chosen: Set<string>;
  waited: Set<string>;
  late: Set<string>;
}

/**
 * Find My's People with the street of each who has a location. Choosing someone makes Find My ask where they are, so
 * once everyone was chosen the read looks on for a few seconds at those whose location is older than a minute, and reads
 * a row that got newer again. With everyone's location new there is nothing to wait for.
 */
export async function readPeople(
  s: Steps,
  c: MacClock,
  open: OpenFindMy,
  o: ReadOptions,
): Promise<PeopleRead> {
  let at = c.now();
  let elements = await showPeople(s, c);
  const people = new Map<string, Reading>();
  const chosen = new Set<string>();
  for (const row of findMyRows(elements))
    people.set(rowId(row), { listed: { row, at }, chosen: null, late: false });

  /** Reads the list again: everyone's row as it is now, except the chosen person's (`but`), which reads differently. */
  const listAgain = async (but: string | null) => {
    at = c.now();
    elements = await s.list();
    for (const row of findMyRows(elements)) {
      const p = people.get(rowId(row));
      // An address Find My is still looking up takes nothing away from what it said before.
      if (!p || row.twin || row.name === but || (isUnnamed(row) && !isUnnamed(p.listed.row))) continue;
      p.listed = { row, at };
      if (p.chosen) p.chosen.left ??= p.listed;
    }
  };
  /** Chooses a person and reads their row once it has the street, or as it is after a few tries. */
  const choose = async (p: Reading) => {
    const { row } = p.listed;
    if (!(await choosePerson(s, row.name))) return;
    chosen.add(rowId(row));
    for (let i = 0; i < c.timing.settleTries; i++) {
      await c.sleep(c.timing.settleMs);
      await listAgain(row.name);
      const now = readChosen(elements, row);
      if (!now || !hasLocation(now) || isUnnamed(now)) continue;
      p.chosen = { row: now, at, left: null, moved: false };
      if (now.address) return;
    }
  };

  const located = [...people.values()].filter((p) => !p.listed.row.twin && hasLocation(p.listed.row));
  for (const p of located) await choose(p);

  const newestOf = (p: Reading) => (p.chosen && !listIsNewer(p) ? p.chosen.row : p.listed.row);
  /** Their location is old, or Find My hasn't said where it is. */
  const lacking = (p: Reading) => isUnnamed(newestOf(p)) || (findMyAge(newestOf(p).when)?.minS ?? 1) > 0;
  const waiting = located.filter((p) => lacking(p) && o.worthWaiting(rowId(p.listed.row)));
  const waited = new Set(waiting.map((p) => rowId(p.listed.row)));
  if (waiting.length) {
    await o.early?.([...people.values()].map(personOf));
    let last = located.at(-1)?.listed.row.name ?? null;
    /** One more look at the list; false once there is no use, or no right, to go on. */
    const lookOn = async (): Promise<boolean> => {
      await c.sleep(c.timing.lateMs);
      // Someone who comes back to their Mac gets it back at once.
      if (await takenBack(s, c, open)) return false;
      await listAgain(last);
      for (const p of waiting) {
        const { name } = p.listed.row;
        if (name === last) {
          // Still chosen: its row has the street, so a newer one is read as it stands.
          const now = readChosen(elements, p.listed.row);
          if (!now || !hasLocation(now) || isUnnamed(now)) continue;
          if (!p.chosen || findMyIsNewer(p.chosen.row, now, at - p.chosen.at)) {
            p.chosen = { row: now, at, left: null, moved: p.chosen !== null };
            p.late = true;
          }
        } else if (listIsNewer(p)) {
          p.late = true;
          await choose(p);
          last = name;
        }
      }
      return waiting.some(lacking);
    };
    // Everyone was read by now: a step that fails here ends the wait, not the read.
    const more = lateLooks(c);
    while (more()) if (!(await lookOn().catch(() => false))) break;
  }
  return {
    people: [...people.values()].map(personOf),
    chosen,
    waited,
    late: new Set([...people].flatMap(([id, p]) => (p.late ? [id] : []))),
  };
}

/** Each person's place from the Mac's geocoder; a failure leaves them without one and says why. */
export async function locate(
  s: Steps,
  people: readonly ReadPerson[],
  label: string,
): Promise<{ found: Map<string, HostFindMyPerson['location']>; problem: HostFindMyProblem | null }> {
  const queries = [...new Set(people.map(geocodeQuery).filter((q): q is string => q !== null))];
  const found = new Map<string, HostFindMyPerson['location']>();
  let problem: HostFindMyProblem | null = null;
  for (let i = 0; i < queries.length && !problem; i += HOST_SCREEN_LIMITS.queries) {
    const batch = queries.slice(i, i + HOST_SCREEN_LIMITS.queries);
    const r = await s.try({ op: 'map.geocode', queries: batch }).catch((err: unknown) => {
      problem = problemOf(err, label);
      return null;
    });
    if (!r) break;
    if (!r.ok) {
      problem = stepProblem('map.geocode', r);
      break;
    }
    batch.forEach((q, j) => {
      const p = r.places?.[j];
      if (p) found.set(q, { lat: p.lat, lon: p.lon, accuracyM: p.accuracyM });
    });
  }
  return { found, problem };
}

/* Find My's own map ------------------------------------------------------------------------------------------------- */

/** The window's largest picture: Find My's map. */
export function largestImage(elements: readonly HostUiElement[]): HostUiElement | null {
  let best: HostUiElement | null = null;
  for (const e of elements)
    if (e.role === 'AXImage' && e.w > 0 && e.h > 0 && (!best || e.w * e.h > best.w * best.h)) best = e;
  return best;
}

/** A crop of the map inside the screen, in its pixels. */
export function cropOf(e: Pick<HostUiElement, 'x' | 'y' | 'w' | 'h'>, screen: ScreenSize) {
  const max = HOST_SCREEN_LIMITS.position;
  const x = Math.min(Math.max(0, e.x), max);
  const y = Math.min(Math.max(0, e.y), max);
  let w = Math.max(1, Math.min(e.w - (x - e.x), max));
  let h = Math.max(1, Math.min(e.h - (y - e.y), max));
  if (screen.w) w = Math.max(1, Math.min(w, screen.w - x));
  if (screen.h) h = Math.max(1, Math.min(h, screen.h - y));
  return { x, y, w, h };
}

/**
 * Whether a picture is the crop that was asked for: its shape is the crop's. An agent that doesn't cut would answer
 * the whole screen, which must never pass for Find My's map.
 */
export function isCropOf(look: Pick<HostScreenResult, 'w' | 'h'>, crop: { w: number; h: number }): boolean {
  if (!look.w || !look.h) return false;
  const expected = (crop.h * look.w) / crop.w;
  return look.w <= crop.w + 1 && Math.abs(look.h - expected) <= Math.max(2, expected * 0.02);
}

/** A picture of Find My's map. */
export type MapPicture = Pick<HostFindMyPicture, 'imageB64' | 'format' | 'w' | 'h'>;

/** Find My's map as the screen shows it now, cut out by where Find My says it is. */
export async function takeMap(
  s: Steps,
  screen: ScreenSize,
  elements: readonly HostUiElement[],
): Promise<MapPicture> {
  const map = largestImage(elements);
  if (!map) throw new FindMyFailed({ code: 'failed', message: 'Find My’s map wasn’t on the screen.' });
  const crop = cropOf(map, screen);
  const look = await s.must({ op: 'look', crop, format: 'jpeg', maxW: 1280 });
  if (!look.imageB64 || !isCropOf(look, crop)) throw new FindMyFailed({ code: 'helper_old' });
  return { imageB64: look.imageB64, format: look.format ?? 'jpeg', w: look.w ?? 0, h: look.h ?? 0 };
}

/** The person's row when the picture was taken: how old the location on it is. */
export interface TakenPicture {
  picture: MapPicture;
  row: FindMyRow;
  rowAt: number;
}

/**
 * Find My's own map of one person, from the Mac's screen. When their location is older than a minute it waits a few
 * seconds for the newer one Find My asked for, unless someone comes back to the Mac.
 */
export async function exactPicture(
  s: Steps,
  c: MacClock,
  open: OpenFindMy,
  name: string,
): Promise<TakenPicture> {
  const [listed] = findMyRows(await showPeople(s, c)).filter((r) => r.name === name);
  if (!listed || listed.twin || !(await choosePerson(s, name))) throw new FindMyFailed({ code: 'not_found' });
  // Closer than Find My's own start, when the buttons are there (their names are English only).
  for (let i = 0; i < 2; i++)
    if (!(await s.try({ op: 'ui.press', app: FIND_MY_APP, name: 'Zoom in', role: 'button' })).ok) break;
  const read = async () => {
    const at = c.now();
    const elements = await s.list();
    const row = readChosen(elements, listed);
    if (!row || !hasLocation(row)) throw new FindMyFailed({ code: 'not_found' });
    return { elements, row, at };
  };
  await c.sleep(c.timing.mapSettleMs);
  let now = await read();
  const first = now;
  const more = lateLooks(c);
  while ((findMyAge(now.row.when)?.minS ?? 1) > 0 && more()) {
    await c.sleep(c.timing.lateMs);
    if (await takenBack(s, c, open)) break;
    now = await read();
    if (findMyIsNewer(first.row, now.row, now.at - first.at)) {
      // The map moves to where they are now.
      await c.sleep(c.timing.mapSettleMs);
      now = await read();
      break;
    }
  }
  let picture = await takeMap(s, open.screen, now.elements);
  if (await isCovered(s)) {
    // Someone who is back at their Mac put that app there: it stays where it is.
    if (await takenBack(s, c, open)) throw new FindMyFailed({ code: 'in_use' });
    // Asked to come in front once; an app that stays there keeps its window out of the picture.
    await bringForward(s, c);
    now = await read();
    picture = await takeMap(s, open.screen, now.elements);
    if (await isCovered(s))
      throw new FindMyFailed({ code: 'failed', message: 'Another app is in front of Find My.' });
  }
  return { picture, row: now.row, rowAt: now.at };
}
