/**
 * Find My on a Mac's page (docs/archive/implementation/macos/findmy.md §4): what Whombat read of it, the jobs in line on
 * each Mac and the pictures. How a job reads the app is `findmy-mac.ts`; following one person is `findmy-follow.ts`.
 *
 * One Mac does one thing at a time. Jobs that wait while Find My is open for another are done with it open, so a locked
 * Mac isn't unlocked once for each; following lets them in between two looks.
 *
 * What was read lives in this process's memory only and goes an hour after the last look, or once a Find My connection
 * stops reading it in the background: Whombat keeps no history of where anyone was, never logs a place and signs none
 * of these steps (the hosts service audits them, without people or places). After every read the Find My connections on
 * that Mac compare each person's place (`findmy-places.ts`); following is no read, and nothing compares what it sees.
 */
import { randomBytes } from 'node:crypto';
import {
  type FindMyFollowMode,
  findMyAge,
  findMyProblemText,
  findMySeen,
  HOST_FIND_MY_FRESH_MS,
  HOST_SCREEN_LIMITS,
  type HostFindMy,
  type HostFindMyExact,
  type HostFindMyFollow,
  type HostFindMyFollowMap,
  type HostFindMyMap,
  type HostFindMyMapQuery,
  type HostFindMyPerson,
  type HostFindMyPicture,
  type HostFindMyProblem,
} from '@whombat/core';
import { ApiError } from '../lib/errors';
import type { Housekeeping } from '../lib/housekeeping';
import type { HostsActor } from './client';
import {
  FIND_MY_FOLLOW_TIMING,
  FindMyFollow,
  type FindMyFollowFacts,
  type FindMyFollowTiming,
  FollowEnds,
  noFollow,
} from './findmy-follow';
import {
  exactPicture,
  FIND_MY_MAC_TIMING,
  type FindMyMacTiming,
  findMyPatience,
  type Hosts,
  type LockOutcome,
  locate,
  lockAgain,
  type MacClock,
  type MapPicture,
  type OpenFindMy,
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
  /** An exact picture is kept this long. */
  pictureMs: 10 * 60_000,
  /** The same map picture answers again for this long. */
  mapMs: 60_000,
  /** How often the store forgets what is past its time even when nobody asks. */
  sweepMs: 5 * 60_000,
} as const;
export type FindMyTiming = FindMyMacTiming & {
  keepMs: number;
  pictureMs: number;
  mapMs: number;
  sweepMs: number;
};

/** Following unlocks a Mac at most this many times in this long (ms): opening and closing it isn't free for the Mac. */
export const FIND_MY_FOLLOW_UNLOCKS = { times: 4, withinMs: 10 * 60_000 } as const;

/** How often Whombat tries again to lock a Mac it couldn't lock, a minute apart. */
export const FIND_MY_LOCK_AGAIN_TRIES = 15;

/** What a stopping Whombat gives a job to put the Mac back (ms). */
const CLOSE_MS = 20_000;

/* What Whombat keeps in memory --------------------------------------------------------------------------------------- */

interface Picture extends MapPicture {
  at: number;
}

/** Something to do on the Mac. */
interface Job {
  steps: Steps;
  /** Its work with Find My open, and what it does once the Mac is put back, when there is more. */
  work: (open: OpenFindMy) => Promise<(() => Promise<void>) | undefined>;
  /** It didn't work. */
  failed: (err: unknown) => void;
  /** Tells whoever waits for it that it is over. */
  finish: () => void;
}

interface Entry {
  serverId: string;
  lookedAt: number;
  readAt: number | null;
  problem: HostFindMyProblem | null;
  people: HostFindMyPerson[];
  /** The exact pictures people asked for, the last one last. */
  exacts: Map<string, HostFindMyExact>;
  pictures: Map<string, Picture>;
  map: { key: string; at: number; value: HostFindMyMap } | null;
  jobs: Job[];
  /** The jobs in line or running, each until it is over. */
  unfinished: Set<Promise<void>>;
  /** The Mac's work, while there is any. */
  busy: Promise<void> | null;
  /** A read is in line or running. */
  reading: boolean;
  /** Reads in a row in which someone's old location didn't get newer. */
  misses: Map<string, number>;
  /** Following now, or how the last time ended; `starts`: it hasn't begun yet. */
  follow: { session: FindMyFollow; starts: boolean } | null;
  /** When following unlocked this Mac. */
  unlocks: number[];
  /** Whombat unlocked this Mac and couldn't lock it again. */
  left: { since: number; handsOffAt: number; tries: number; steps: () => Steps } | null;
  lastRead: FindMyReadFacts | null;
}

/** What a test on a real Mac may know of a read: counts and times, never who or where. */
export interface FindMyReadFacts {
  at: string;
  tookMs: number;
  steps: number;
  /** Find My was in front before the read, as the last one left it. */
  wasInFront: boolean;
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
  followTiming?: Partial<FindMyFollowTiming>;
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

/** Find My on the Macs of this Whombat: what was read, the jobs in line and the pictures, per Mac. */
export class FindMyStore {
  /** By lower case id: a Mac's id reads the same whatever case a caller wrote it in. */
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;
  readonly #sleep: Sleep;
  readonly #warn: NonNullable<FindMyDeps['warn']>;
  readonly #clock: MacClock;
  readonly timing: FindMyTiming;
  readonly #followTiming: FindMyFollowTiming;
  readonly #listeners = new Set<FindMyReadListener>();
  /** Macs a Find My connection reads in the background: what was read there stays while it does. */
  #held: ReadonlySet<string> = new Set();
  #closing = false;

  constructor(deps: FindMyDeps) {
    this.#now = deps.now;
    this.#sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#warn = deps.warn ?? (() => {});
    this.timing = { ...FIND_MY_TIMING, ...deps.timing };
    this.#followTiming = { ...FIND_MY_FOLLOW_TIMING, ...deps.followTiming };
    this.#clock = { now: this.#now, sleep: this.#sleep, timing: this.timing };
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

  /** Forgets what is past its time: a Mac nobody looked at for an hour, old pictures and maps, why following ended. */
  sweep(): void {
    const now = this.#now();
    for (const [id, e] of this.#entries) {
      if (e.follow?.session.forgotten) e.follow = null;
      const idle = !e.busy && !e.left && !e.follow;
      if (idle && now - e.lookedAt > this.timing.keepMs && !this.#held.has(id)) {
        this.#entries.delete(id);
        continue;
      }
      for (const [person, pic] of e.pictures)
        if (now - pic.at > this.timing.pictureMs) e.pictures.delete(person);
      for (const [person, exact] of e.exacts)
        if (exact.state === 'ready' && !e.pictures.has(person)) e.exacts.delete(person);
      if (e.map && now - e.map.at > this.timing.mapMs) e.map = null;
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
    const exacts = [...e.exacts.values()].map((x) => ({
      ...x,
      problem: x.problem ? { ...x.problem } : null,
    }));
    return {
      server: e.serverId,
      reading: e.reading,
      readAt: e.readAt === null ? null : iso(e.readAt),
      problem: e.problem ? { ...e.problem } : null,
      people: e.people.map((p) => ({ ...p, location: p.location ? { ...p.location } : null })),
      exact: exacts.at(-1) ?? null,
      ...(exacts.length ? { exacts } : {}),
      ...(e.left ? { leftUnlocked: iso(e.left.since) } : {}),
    };
  }

  #entry(serverId: string, look = true): Entry {
    let e = this.#entries.get(serverId.toLowerCase());
    if (!e) {
      e = {
        serverId,
        lookedAt: this.#now(),
        readAt: null,
        problem: null,
        people: [],
        exacts: new Map(),
        pictures: new Map(),
        map: null,
        jobs: [],
        unfinished: new Set(),
        busy: null,
        reading: false,
        misses: new Map(),
        follow: null,
        unlocks: [],
        left: null,
        lastRead: null,
      };
      this.#entries.set(serverId.toLowerCase(), e);
    } else if (look) e.lookedAt = this.#now();
    return e;
  }

  /** The steps of a job, whose looks the hosts service writes down as one (`what`: a read, a picture, a follow). */
  #steps(hosts: Hosts, serverId: string, actor: HostsActor, what: string): Steps {
    return new Steps(hosts, serverId, actor, {
      view: `${what}_${randomBytes(9).toString('base64url')}`,
      closing: () => this.#closing,
      now: this.#now,
    });
  }

  /* The Mac's work ------------------------------------------------------------------------------------------------ */

  /** Puts a job in line behind the Mac's others. */
  #queue(e: Entry, job: Omit<Job, 'finish'>): void {
    let resolve = () => {};
    const over = new Promise<void>((r) => {
      resolve = r;
    });
    e.unfinished.add(over);
    e.jobs.push({
      ...job,
      finish: () => {
        e.unfinished.delete(over);
        resolve();
      },
    });
    this.#start(e);
  }

  /** Does what is in line until nothing is; following first, which lets the jobs in between its looks. */
  #start(e: Entry): void {
    if (e.busy) return;
    const work = async () => {
      await null;
      for (;;) {
        const job = e.follow?.starts ? null : e.jobs.shift();
        if (e.follow?.starts) await this.#runFollow(e, e.follow);
        else if (job) await this.#runJobs(e, job);
        else {
          // Nothing awaits between here and the last look at the line, so nothing can slip in unseen.
          e.busy = null;
          return;
        }
      }
    };
    e.busy = work();
  }

  /** One job's work; it words its own failure, and the line never breaks for the jobs behind it. */
  async #work(job: Job, open: OpenFindMy): Promise<(() => Promise<void>) | undefined> {
    job.steps.open = open;
    try {
      return await job.work(open);
    } catch (err) {
      job.failed(err);
      return undefined;
    }
  }

  /** Opens Find My for a job and does the others in line with it open; what needs no screen is done after it. */
  async #runJobs(e: Entry, first: Job): Promise<void> {
    const begun: Job[] = [];
    const after: (() => Promise<void>)[] = [];
    try {
      await withFindMy(
        first.steps,
        this.#clock,
        async (open) => {
          for (let job: Job | undefined = first; job; job = e.jobs.shift()) {
            // Someone may have come back to the Mac meanwhile: then the next job finds that out by itself.
            if (job !== first && !(await this.#stillFree(job.steps, open))) {
              e.jobs.unshift(job);
              return;
            }
            begun.push(job);
            const more = await this.#work(job, open);
            if (more) after.push(more);
          }
        },
        this.#putBack(e, first.steps),
      );
    } catch (err) {
      if (!begun.length) {
        begun.push(first);
        first.failed(err);
      }
    }
    for (const more of after) await more();
    for (const job of begun) job.finish();
  }

  async #stillFree(s: Steps, open: OpenFindMy): Promise<boolean> {
    const askedAt = this.#now();
    const status = await s.quietly({ op: 'status' });
    return status !== null && status.status?.locked !== true && !usedSince(status, askedAt, open.handsOffAt);
  }

  /** What `withFindMy` needs to know, and tells, about locking this Mac again. */
  #putBack(e: Entry, s: Steps) {
    return {
      leftOpenAt: e.left?.handsOffAt ?? null,
      onLock: (outcome: LockOutcome) => this.#locked(e, outcome, s),
    };
  }

  #locked(e: Entry, outcome: LockOutcome, s: Steps): void {
    if (outcome === 'locked' || outcome === 'used') {
      e.left = null;
      return;
    }
    const now = this.#now();
    e.left = {
      since: e.left?.since ?? now,
      handsOffAt: now,
      tries: e.left?.tries ?? 0,
      steps: () => s,
    };
    this.#warn({ server: e.serverId, code: outcome }, 'Find My: the Mac wasn’t seen to lock again');
  }

  /** Tries again to lock the Macs Whombat couldn't lock, until each is locked or someone uses it (every minute). */
  lockLeft(): void {
    for (const e of this.#entries.values()) if (e.left && !e.busy) e.busy = this.#lockLeft(e, e.left);
  }

  async #lockLeft(e: Entry, left: NonNullable<Entry['left']>): Promise<void> {
    try {
      const s = left.steps();
      const askedAt = this.#now();
      const status = await s.quietly({ op: 'status' });
      // A Mac that doesn't answer is asked again the next time.
      if (!status) return;
      if (status.status?.locked === true || usedSince(status, askedAt, left.handsOffAt)) e.left = null;
      else if (left.tries < FIND_MY_LOCK_AGAIN_TRIES) {
        left.tries++;
        this.#locked(e, await lockAgain(s, this.#clock), s);
      }
    } finally {
      e.busy = null;
      if (e.jobs.length || e.follow?.starts) this.#start(e);
    }
  }

  /** Waits until the Mac's reads and pictures in line are done; following is no part of it. */
  async idle(serverId: string): Promise<void> {
    const key = serverId.toLowerCase();
    for (let e = this.#entries.get(key); e?.unfinished.size; e = this.#entries.get(key))
      await Promise.all(e.unfinished);
  }

  /** Waits until nothing runs on the Mac any more, following included (tests and shutdown). */
  async settled(serverId: string): Promise<void> {
    const key = serverId.toLowerCase();
    for (let e = this.#entries.get(key); e?.busy; e = this.#entries.get(key)) await e.busy;
  }

  /**
   * Whombat stops: following ends, jobs take no new step, and what runs gets a moment to put its Mac back, so an update
   * never leaves a Mac unlocked with Find My open.
   */
  async close(): Promise<void> {
    this.#closing = true;
    for (const e of this.#entries.values()) e.follow?.session.stop('closing');
    const busy = [...this.#entries.values()].flatMap((e) => (e.busy ? [this.settled(e.serverId)] : []));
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
   * `hosts.findMyRefresh`: a read starts unless one is in line or the last worked under `freshMs` ago (two minutes).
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
      this.#queue(e, this.#readJob(e, this.#steps(hosts, serverId, actor, 'read'), label, look));
    }
    return this.#shown(e);
  }

  #readJob(e: Entry, s: Steps, label: string, look: boolean): Omit<Job, 'finish'> {
    let startedAt = this.#now();
    const counts = { wasInFront: false, chosen: 0, waited: 0, late: 0 };
    const over = (problem: HostFindMyProblem | null) => {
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
    };
    const failed = (err: unknown) => {
      const problem = problemOf(err, label);
      over(problem);
      this.#warn({ server: e.serverId, code: problem.code }, 'Find My: a read didn’t work');
    };
    return {
      steps: s,
      failed,
      work: async (open) => {
        startedAt = this.#now();
        counts.wasInFront = open.wasInFront;
        const { people, chosen, waited, late } = await readPeople(s, this.#clock, open, {
          // Whoever looks gets the wait; the background doesn't keep the screen for a phone that never answers.
          worthWaiting: (id) => look || findMyPatience(e.misses.get(id) ?? 0),
          ...(look ? { early: async (soFar) => void (await this.#keep(e, soFar, s, label)) } : {}),
        });
        counts.chosen = chosen.size;
        counts.waited = waited.size;
        counts.late = late.size;
        this.#noteMisses(e, people, late);
        // The geocoder works while the Mac is locked again: the screen is left as soon as Find My is read.
        return async () => {
          try {
            const problem = await this.#keep(e, people, s, label);
            over(problem);
            this.#tell(e);
          } catch (err) {
            failed(err);
          }
        };
      },
    };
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
    // A picture of where someone was isn't kept once Find My has no location for them, or no longer has them.
    const located = new Set(e.people.filter((p) => hasLocation(p) && !p.ambiguous).map((p) => p.id));
    for (const person of [...e.pictures.keys()]) if (!located.has(person)) e.pictures.delete(person);
    for (const [person, exact] of e.exacts)
      if (exact.state === 'ready' && !located.has(person))
        e.exacts.set(person, { person, state: 'failed', takenAt: null, problem: { code: 'not_found' } });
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

  /* The exact picture --------------------------------------------------------------------------------------------- */

  /** The person as read last, or a refusal: nobody is pictured or followed whom Whombat didn't read. */
  #person(serverId: string, person: string, label: string): { e: Entry; p: HostFindMyPerson } {
    this.sweep();
    const e = this.#entries.get(serverId.toLowerCase());
    const p = e?.people.find((x) => x.id === person);
    if (!e || !p)
      throw new ApiError(
        'not_found',
        `Whombat didn’t read that person from Find My on ${label}. Read it again and try once more.`,
        { details: { code: 'find_my_person' } },
      );
    if (p.ambiguous)
      throw new ApiError(
        'conflict',
        `Find My on ${label} has more than one ${p.name}, so Whombat can’t tell which one you mean.`,
        { details: { code: 'find_my_same_name' } },
      );
    e.lookedAt = this.#now();
    return { e, p };
  }

  /** `hosts.findMyExact`: Find My's own map of one person is taken, after the Mac's other job if one runs. */
  exact(hosts: Hosts, serverId: string, person: string, actor: HostsActor, label: string): HostFindMy {
    const { e } = this.#person(serverId, person, label);
    if (e.exacts.get(person)?.state === 'taking') return this.#shown(e);
    e.exacts.delete(person);
    e.exacts.set(person, { person, state: 'taking', takenAt: null, problem: null });
    this.#queue(e, this.#exactJob(e, person, this.#steps(hosts, serverId, actor, 'picture'), label));
    return this.#shown(e);
  }

  #exactJob(e: Entry, person: string, s: Steps, label: string): Omit<Job, 'finish'> {
    const failed = (err: unknown) => {
      const problem = problemOf(err, label);
      this.#warn({ server: e.serverId, code: problem.code }, 'Find My: an exact picture didn’t work');
      e.pictures.delete(person);
      e.exacts.set(person, { person, state: 'failed', takenAt: null, problem });
    };
    return {
      steps: s,
      failed,
      work: async (open) => {
        // A read in between may no longer have the person: then there is nobody to take.
        const p = e.people.find((x) => x.id === person);
        if (!p || p.ambiguous) {
          e.exacts.set(person, { person, state: 'failed', takenAt: null, problem: { code: 'not_found' } });
          return undefined;
        }
        const { picture, row, rowAt } = await exactPicture(s, this.#clock, open, p.name);
        const at = this.#now();
        e.pictures.set(person, { ...picture, at });
        e.exacts.set(person, {
          person,
          state: 'ready',
          takenAt: iso(at),
          problem: null,
          when: row.when,
          seen: findMySeen(row.when, rowAt),
        });
        return undefined;
      },
    };
  }

  /** `hosts.findMyPicture`: the exact picture of a person, while it is kept. */
  picture(serverId: string, person: string, label: string): HostFindMyPicture {
    this.sweep();
    const pic = this.#entries.get(serverId.toLowerCase())?.pictures.get(person);
    if (!pic)
      throw new ApiError('not_found', `That picture from ${label} is gone. Show it exactly again.`, {
        details: { code: 'find_my_picture' },
      });
    const { at, ...rest } = pic;
    return { server: serverId, person, ...rest, takenAt: iso(at) };
  }

  /* Following ----------------------------------------------------------------------------------------------------- */

  /**
   * `hosts.findMyFollow`: a view asks to follow someone. Following that runs is joined: the same person gets more time,
   * someone else takes over the Mac without closing it.
   */
  follow(
    hosts: Hosts,
    serverId: string,
    ask: { person: string; viewer: string },
    actor: HostsActor,
    label: string,
    allowed: () => Promise<FindMyFollowMode>,
  ): HostFindMyFollow {
    const { e, p } = this.#person(serverId, ask.person, label);
    const who = { id: p.id, name: p.name };
    const running = e.follow?.session;
    if (running && !running.over) {
      running.join(ask.viewer, who);
      return running.view(ask.viewer);
    }
    const session = new FindMyFollow(
      {
        ...this.#clock,
        follow: this.#followTiming,
        serverId: e.serverId,
        steps: this.#steps(hosts, serverId, actor, 'follow'),
        allowed,
        problem: (err) => problemOf(err, label),
      },
      who,
      ask.viewer,
    );
    e.follow = { session, starts: true };
    this.#start(e);
    return session.view(ask.viewer);
  }

  async #runFollow(e: Entry, follow: NonNullable<Entry['follow']>): Promise<void> {
    follow.starts = false;
    const { session } = follow;
    await session.run(
      async (work) => {
        const mode = await session.allowed();
        const putBack = this.#putBack(e, session.steps);
        await withFindMy(session.steps, this.#clock, work, {
          ...putBack,
          beforeUnlock: () => {
            if (mode !== 'locked') throw new FollowEnds('locked');
            const now = this.#now();
            const { times, withinMs } = FIND_MY_FOLLOW_UNLOCKS;
            e.unlocks = e.unlocks.filter((at) => now - at < withinMs);
            const oldest = e.unlocks[0];
            if (oldest !== undefined && e.unlocks.length >= times)
              throw new FollowEnds('resting', oldest + withinMs);
            e.unlocks.push(now);
            session.unlocked = true;
          },
          onLock: (outcome) => {
            session.lockedAgain = outcome;
            putBack.onLock(outcome);
          },
        });
      },
      async (open) => {
        const job = e.jobs.shift();
        if (!job) return false;
        await (await this.#work(job, open))?.();
        job.finish();
        return true;
      },
    );
  }

  /** `hosts.findMyFollowing`: what following shows a view, which still looks by asking. */
  following(serverId: string, viewer: string): HostFindMyFollow {
    this.sweep();
    const e = this.#entries.get(serverId.toLowerCase());
    const session = e?.follow?.session;
    if (!e || !session) return noFollow(serverId, this.#now());
    e.lookedAt = this.#now();
    session.keep(viewer);
    return session.view(viewer);
  }

  /** `hosts.findMyUnfollow`: a view stops looking. */
  unfollow(serverId: string, viewer: string): HostFindMyFollow {
    this.#entries.get(serverId.toLowerCase())?.follow?.session.leave(viewer);
    return this.following(serverId, viewer);
  }

  /** `hosts.findMyFollowMap`: Find My's map of the person followed, for a view that looks. */
  followMap(serverId: string, viewer: string, label: string): HostFindMyFollowMap {
    const map = this.#entries.get(serverId.toLowerCase())?.follow?.session.map(viewer);
    if (!map)
      throw new ApiError('not_found', `Whombat isn’t following anyone in Find My on ${label} now.`, {
        details: { code: 'find_my_follow' },
      });
    return map;
  }

  /** Ends following on a Mac (its connection went or changed). */
  endFollow(serverId: string): void {
    this.#entries.get(serverId.toLowerCase())?.follow?.session.stop('off');
  }

  /** What a test on a real Mac may know, per Mac: counts and times of the last read and the last following. */
  facts(): {
    server: string;
    read: FindMyReadFacts | null;
    follow: FindMyFollowFacts | null;
    leftUnlocked: string | null;
  }[] {
    this.sweep();
    return [...this.#entries.values()].map((e) => ({
      server: e.serverId,
      read: e.lastRead,
      follow: e.follow?.session.facts() ?? null,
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

/** The server stops: whatever Find My is doing puts its Mac back first. */
export async function closeFindMy(services: object): Promise<void> {
  await instances.get(services)?.close();
}
