/**
 * Find My on a Mac's page (docs/archive/implementation/macos/findmy.md §4): what Whombat read of it and when the next read
 * runs. How a read goes about the app is `findmy-mac.ts`.
 *
 * What was read lives in this process's memory only and goes an hour after the last look, or once a Find My connection
 * stops reading it in the background: Whombat keeps no history of where anyone was, never logs a place and signs none
 * of these steps (the hosts service audits them, without people or places). After every read the Find My connections on
 * that Mac compare each person's place (`findmy-places.ts`).
 */
import { randomBytes } from 'node:crypto';
import {
  findMyAge,
  findMyProblemText,
  findMySeen,
  HOST_FIND_MY_FRESH_MS,
  HOST_SCREEN_LIMITS,
  type HostFindMy,
  type HostFindMyMap,
  type HostFindMyMapQuery,
  type HostFindMyPerson,
  type HostFindMyProblem,
} from '@whombat/core';
import { ApiError } from '../lib/errors';
import type { Housekeeping } from '../lib/housekeeping';
import type { HostsActor } from './client';
import {
  FIND_MY_MAC_TIMING,
  type FindMyMacTiming,
  findMyPatience,
  type Hosts,
  type LockOutcome,
  locate,
  lockAgain,
  type MacClock,
  problemOf,
  type ReadPerson,
  readPeople,
  type Sleep,
  Steps,
  stepProblem,
  usedSince,
  withFindMy,
} from './findmy-mac';
import { geocodeQuery, hasLocation, isUnnamed } from './findmy-rows';
import { screenStep } from './screen';

/** How long things are kept and waited for (ms); tests shorten nothing, they inject the clock and the waits. */
export const FIND_MY_TIMING = {
  ...FIND_MY_MAC_TIMING,
  /** What was read goes this long after the last look. */
  keepMs: 60 * 60_000,
  /** The same map picture answers again for this long. */
  mapMs: 60_000,
  /** How often the store forgets what is past its time even when nobody asks. */
  sweepMs: 5 * 60_000,
} as const;
export type FindMyTiming = FindMyMacTiming & {
  keepMs: number;
  mapMs: number;
  sweepMs: number;
};

/** How often Whombat tries again to lock a Mac it couldn't lock, a minute apart. */
export const FIND_MY_LOCK_AGAIN_TRIES = 15;

/** What a stopping Whombat gives a read to put the Mac back (ms). */
const CLOSE_MS = 20_000;

/* What Whombat keeps in memory --------------------------------------------------------------------------------------- */

interface Entry {
  serverId: string;
  lookedAt: number;
  readAt: number | null;
  problem: HostFindMyProblem | null;
  people: HostFindMyPerson[];
  map: { key: string; at: number; value: HostFindMyMap } | null;
  /** The Mac's work while there is any: a read, or locking it again. */
  busy: Promise<void> | null;
  /** A read is under way, or waits for the Mac. */
  reading: boolean;
  /** Reads in a row in which someone's old location didn't get newer. */
  misses: Map<string, number>;
  /** Whombat unlocked this Mac and couldn't lock it again. */
  left: { since: number; handsOffAt: number; tries: number; steps: Steps } | null;
  lastRead: FindMyReadFacts | null;
}

/** What a test on a real Mac may know of a read: counts and times, never who or where. */
export interface FindMyReadFacts {
  at: string;
  tookMs: number;
  steps: number;
  people: number;
  /** Who could be chosen in Find My, and whose words said how old their location is. */
  chosen: number;
  aged: number;
  streets: number;
  spots: number;
  /** Whose old location the read waited for, and whose got newer. */
  waited: number;
  late: number;
  problem: string | null;
}

export interface FindMyDeps {
  now: () => number;
  sleep?: Sleep;
  timing?: Partial<FindMyTiming>;
  /** Told only a server and a code, never a place. */
  warn?: (facts: { server: string; code: string }, msg: string) => void;
}

/** Told of every read that worked: the Mac, the people as read, and when. */
export type FindMyReadListener = (serverId: string, people: readonly HostFindMyPerson[], at: Date) => void;

const iso = (ms: number) => new Date(ms).toISOString();

/** A person as the apps read them, with the geocoder's spot. */
function personShown(
  { rowAt, ...p }: ReadPerson,
  found: ReadonlyMap<string, HostFindMyPerson['location']>,
): HostFindMyPerson {
  const q = p.ambiguous ? null : geocodeQuery(p);
  const location = (q && found.get(q)) || null;
  return {
    ...p,
    location,
    rowAt: iso(rowAt),
    seen: findMySeen(p.when, rowAt),
    spot: location ? (p.address ? 'street' : 'place') : null,
  };
}

/** Find My on the Macs of this Whombat: what was read, and one read at a time per Mac. */
export class FindMyStore {
  /** By lower case id: a Mac's id reads the same whatever case a caller wrote it in. */
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;
  readonly #warn: NonNullable<FindMyDeps['warn']>;
  readonly #clock: MacClock;
  readonly timing: FindMyTiming;
  readonly #listeners = new Set<FindMyReadListener>();
  /** Macs a Find My connection reads in the background: what was read there stays while it does. */
  #held: ReadonlySet<string> = new Set();
  #closing = false;

  constructor(deps: FindMyDeps) {
    this.#now = deps.now;
    this.#warn = deps.warn ?? (() => {});
    this.timing = { ...FIND_MY_TIMING, ...deps.timing };
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.#clock = { now: this.#now, sleep, timing: this.timing };
  }

  /** Tells `listener` of every read that worked from now on; returns its removal. */
  onRead(listener: FindMyReadListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The Macs read in the background now (lower case ids): kept while they are, the hour after the last look after. */
  hold(serverIds: Iterable<string>): void {
    this.#held = new Set([...serverIds].map((id) => id.toLowerCase()));
  }

  /** Forgets what is past its time: a Mac nobody looked at for an hour, and old maps. */
  sweep(): void {
    const now = this.#now();
    for (const [id, e] of this.#entries) {
      if (!e.busy && !e.left && now - e.lookedAt > this.timing.keepMs && !this.#held.has(id))
        this.#entries.delete(id);
      else if (e.map && now - e.map.at > this.timing.mapMs) e.map = null;
    }
  }

  /** `hosts.findMy`: what was read last; a look keeps it another hour. */
  view(serverId: string): HostFindMy {
    this.sweep();
    const e = this.#entries.get(serverId.toLowerCase());
    if (!e) return { server: serverId, reading: false, readAt: null, problem: null, people: [], exact: null };
    e.lookedAt = this.#now();
    return this.#shown(e);
  }

  /** What was read last without counting as a look (the background, the assistant's answer); null: nothing kept. */
  peek(serverId: string): HostFindMy | null {
    this.sweep();
    const e = this.#entries.get(serverId.toLowerCase());
    return e ? this.#shown(e) : null;
  }

  #shown(e: Entry): HostFindMy {
    return {
      server: e.serverId,
      reading: e.reading,
      readAt: e.readAt === null ? null : iso(e.readAt),
      problem: e.problem ? { ...e.problem } : null,
      people: e.people.map((p) => ({ ...p, location: p.location ? { ...p.location } : null })),
      exact: null,
      ...(e.left ? { leftUnlocked: iso(e.left.since) } : {}),
    };
  }

  #entry(serverId: string, look: boolean): Entry {
    let e = this.#entries.get(serverId.toLowerCase());
    if (!e) {
      e = {
        serverId,
        lookedAt: this.#now(),
        readAt: null,
        problem: null,
        people: [],
        map: null,
        busy: null,
        reading: false,
        misses: new Map(),
        left: null,
        lastRead: null,
      };
      this.#entries.set(serverId.toLowerCase(), e);
    } else if (look) e.lookedAt = this.#now();
    return e;
  }

  /* The Mac's work ------------------------------------------------------------------------------------------------ */

  /** Works on the Mac once it is done with what it does now. `work` words its own failures. */
  #then(e: Entry, work: () => Promise<void>): void {
    const turn = (e.busy ?? Promise.resolve()).then(work).finally(() => {
      if (e.busy === turn) e.busy = null;
    });
    e.busy = turn;
  }

  /** How locking the Mac again went. */
  #locked(e: Entry, outcome: LockOutcome, steps: Steps): void {
    if (outcome === 'locked' || outcome === 'used') {
      e.left = null;
      return;
    }
    const now = this.#now();
    e.left = { since: e.left?.since ?? now, handsOffAt: now, tries: e.left?.tries ?? 0, steps };
    this.#warn({ server: e.serverId, code: outcome }, 'Find My: the Mac wasn’t seen to lock again');
  }

  /** Tries again to lock the Macs Whombat couldn't lock, until each is locked or someone uses it (every minute). */
  lockLeft(): void {
    for (const e of this.#entries.values()) {
      const { left } = e;
      if (left && !e.busy) this.#then(e, () => this.#lockLeft(e, left));
    }
  }

  async #lockLeft(e: Entry, left: NonNullable<Entry['left']>): Promise<void> {
    const askedAt = this.#now();
    const status = await left.steps.quietly({ op: 'status' });
    // A Mac that doesn't answer is asked again the next time.
    if (!status) return;
    if (status.status?.locked === true || usedSince(status, askedAt, left.handsOffAt)) e.left = null;
    else if (left.tries < FIND_MY_LOCK_AGAIN_TRIES) {
      left.tries++;
      this.#locked(e, await lockAgain(left.steps, this.#clock), left.steps);
    }
  }

  /** Waits until nothing runs on the Mac any more. */
  async idle(serverId: string): Promise<void> {
    const key = serverId.toLowerCase();
    for (let e = this.#entries.get(key); e?.busy; e = this.#entries.get(key)) await e.busy;
  }

  /**
   * Whombat stops: a read takes no new step, and gets a moment to put its Mac back, so an update never leaves a Mac
   * unlocked with Find My open.
   */
  async close(): Promise<void> {
    this.#closing = true;
    const busy = [...this.#entries.values()].flatMap((e) => (e.busy ? [this.idle(e.serverId)] : []));
    if (!busy.length) return;
    let timer: NodeJS.Timeout | undefined;
    const enough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_MS);
    });
    await Promise.race([Promise.all(busy), enough]);
    clearTimeout(timer);
  }

  /* Reading ------------------------------------------------------------------------------------------------------- */

  /**
   * `hosts.findMyRefresh`: a read starts unless one runs or the last worked under `freshMs` ago (two minutes).
   * `look: false` (the background) doesn't count as someone looking.
   */
  refresh(
    hosts: Hosts,
    serverId: string,
    actor: HostsActor,
    label: string,
    options: { look?: boolean; freshMs?: number } = {},
  ): HostFindMy {
    this.sweep();
    const look = options.look !== false;
    const e = this.#entry(serverId, look);
    const freshMs = options.freshMs ?? HOST_FIND_MY_FRESH_MS;
    const fresh = e.readAt !== null && !e.problem && this.#now() - e.readAt < freshMs;
    if (!e.reading && !fresh) {
      e.reading = true;
      const steps = new Steps(hosts, serverId, actor, {
        view: `read_${randomBytes(9).toString('base64url')}`,
        closing: () => this.#closing,
        now: this.#now,
      });
      this.#then(e, () => this.#read(e, steps, label, look));
    }
    return this.#shown(e);
  }

  async #read(e: Entry, s: Steps, label: string, look: boolean): Promise<void> {
    const startedAt = this.#now();
    const counts = { chosen: 0, waited: 0, late: 0 };
    let worked = false;
    let problem: HostFindMyProblem | null;
    try {
      const { people, chosen, waited, late } = await withFindMy(
        s,
        this.#clock,
        (open) =>
          readPeople(s, this.#clock, open, {
            // Whoever looks gets the wait; the background doesn't keep the screen for a phone that never answers.
            worthWaiting: (id) => look || findMyPatience(e.misses.get(id) ?? 0),
            ...(look ? { early: async (soFar) => void (await this.#keep(e, soFar, s, label)) } : {}),
          }),
        { leftOpenAt: e.left?.handsOffAt ?? null, onLock: (outcome) => this.#locked(e, outcome, s) },
      );
      Object.assign(counts, { chosen: chosen.size, waited: waited.size, late: late.size });
      this.#noteMisses(e, people, late);
      // The geocoder works while the Mac is locked again: the screen is left as soon as Find My is read.
      problem = await this.#keep(e, people, s, label);
      worked = true;
    } catch (err) {
      problem = problemOf(err, label);
      this.#warn({ server: e.serverId, code: problem.code }, 'Find My: a read didn’t work');
    }
    e.problem = problem;
    e.reading = false;
    e.lastRead = {
      at: iso(startedAt),
      tookMs: this.#now() - startedAt,
      steps: s.count,
      people: e.people.length,
      aged: e.people.filter((p) => p.seen).length,
      streets: e.people.filter((p) => p.address).length,
      spots: e.people.filter((p) => p.location).length,
      ...counts,
      problem: problem?.code ?? null,
    };
    if (worked) this.#tell(e);
  }

  /** Keeps what was read, with each person's spot; answers why the geocoder found none, when it couldn't. */
  async #keep(
    e: Entry,
    people: readonly ReadPerson[],
    s: Steps,
    label: string,
  ): Promise<HostFindMyProblem | null> {
    const { found, problem } = await locate(
      s,
      people.filter((p) => !p.ambiguous),
      label,
    );
    e.people = people.map((p) => personShown(p, found));
    e.readAt = this.#now();
    e.map = null;
    return problem;
  }

  /** Counts the reads in a row in which someone's old location didn't get newer. */
  #noteMisses(e: Entry, people: readonly ReadPerson[], late: ReadonlySet<string>): void {
    const misses = new Map<string, number>();
    for (const p of people)
      if (hasLocation(p) && !late.has(p.id) && findMyAge(p.when)?.minS !== 0)
        misses.set(p.id, (e.misses.get(p.id) ?? 0) + 1);
    e.misses = misses;
  }

  #tell(e: Entry): void {
    // Two people of one name can't be told apart, so what is said by name never hears of them; and a location without an
    // address is no place to compare.
    const people = e.people
      .filter((p) => !p.ambiguous)
      .map((p) => (isUnnamed(p) ? { ...p, place: null, location: null } : p));
    const at = new Date(e.readAt ?? this.#now());
    for (const listener of this.#listeners) {
      try {
        listener(e.serverId, people, at);
      } catch {
        // A listener says its own failures; the read stands.
      }
    }
  }

  /** What a test on a real Mac may know, per Mac: counts and times of the last read. */
  facts(): { server: string; read: FindMyReadFacts | null; leftUnlocked: string | null }[] {
    this.sweep();
    return [...this.#entries.values()].map((e) => ({
      server: e.serverId,
      read: e.lastRead,
      leftUnlocked: e.left ? iso(e.left.since) : null,
    }));
  }

  /* The map ------------------------------------------------------------------------------------------------------- */

  /**
   * `hosts.findMyMap`: the Mac draws a map with everyone who has a place (at most its 20 pins), in the page's theme;
   * the same picture answers again for a minute.
   */
  async map(
    hosts: Hosts,
    serverId: string,
    q: HostFindMyMapQuery,
    actor: HostsActor,
    label: string,
  ): Promise<HostFindMyMap> {
    this.sweep();
    const e = this.#entries.get(serverId.toLowerCase());
    const located = (e?.people ?? []).filter((p) => p.location).slice(0, HOST_SCREEN_LIMITS.pins);
    const centred = q.lat !== undefined && q.lon !== undefined && q.spanM !== undefined;
    if (!located.length && !centred)
      throw new ApiError('conflict', `Whombat hasn’t found a place for anyone on ${label} yet.`, {
        details: { code: 'find_my_no_places' },
      });
    const dark = q.dark ?? false;
    const region = centred ? { lat: q.lat, lon: q.lon, spanM: q.spanM } : {};
    const key = JSON.stringify([q.w, q.h, dark, region, e?.readAt ?? null]);
    if (e?.map?.key === key) return e.map.value;
    const r = await screenStep(
      hosts,
      serverId,
      {
        op: 'map.snapshot',
        w: q.w,
        h: q.h,
        scale: 2,
        dark,
        format: 'jpeg',
        pins: located.map((p) => ({ lat: p.location?.lat ?? 0, lon: p.location?.lon ?? 0 })),
        ...region,
      },
      actor,
    );
    if (!r.ok || !r.imageB64) {
      const p = r.ok ? { code: 'failed' as const } : stepProblem('map.snapshot', r);
      throw new ApiError('conflict', findMyProblemText(p.code, label, p.message), {
        details: { code: p.code },
      });
    }
    const points = located.flatMap((p, i) => {
      const at = r.points?.[i];
      return at ? [{ person: p.id, x: at.x, y: at.y }] : [];
    });
    const value: HostFindMyMap = {
      server: serverId,
      imageB64: r.imageB64,
      format: r.format ?? 'jpeg',
      w: r.w ?? 0,
      h: r.h ?? 0,
      points,
      lat: r.lat ?? q.lat ?? 0,
      lon: r.lon ?? q.lon ?? 0,
      spanM: r.spanM ?? q.spanM ?? 0,
    };
    if (e) e.map = { key, at: this.#now(), value };
    return value;
  }
}

const instances = new WeakMap<object, FindMyStore>();

/** The process's Find My store (one per `Services`), which forgets on time even when nobody asks. */
export function findMyFor(services: {
  clock: () => Date;
  log: { warn: (facts: object, msg: string) => void };
  housekeeping: Pick<Housekeeping, 'add'>;
}): FindMyStore {
  let store = instances.get(services);
  if (!store) {
    const made = new FindMyStore({
      now: () => services.clock().getTime(),
      warn: (facts, msg) => services.log.warn(facts, msg),
    });
    // With the server's other periodic jobs, so it stops when the server closes rather than holding a timer of its own.
    services.housekeeping.add('find my forget', made.timing.sweepMs, async () => made.sweep());
    instances.set(services, made);
    store = made;
  }
  return store;
}

/** The server stops: a read under way puts its Mac back first. */
export async function closeFindMy(services: object): Promise<void> {
  await instances.get(services)?.close();
}
