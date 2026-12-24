/**
 * Following one person in Find My (docs/decisions/findmy-follow.md): Find My stays open on the Mac with them chosen,
 * and Whombat looks at it every few seconds: its words for them, and its map. One Mac follows one person at a time, for
 * as many views as watch: a view that asks for someone else moves it there, and tells the others.
 *
 * It ends by itself: when its time is up, half a minute after the last view stopped asking, the moment someone uses the
 * Mac, when the Mac locks or another app covers Find My, when Find My has no location for them any more, when Follow is
 * switched off, and after three looks in a row that didn't work. However it ends, `withFindMy` puts the Mac back.
 *
 * What it sees lives here and nowhere else: never in the last read, a timeline, a watch, an automation, a log or an
 * answer of the assistant, and it is gone when following ends. Seeing the same again is not news, however new the look.
 */
import {
  FIND_MY_FOLLOW_LEASE_MS,
  FIND_MY_FOLLOW_MAX_MS,
  FIND_MY_FOLLOW_MS,
  type FindMyFollowEnd,
  type FindMyFollowMode,
  findMyAge,
  findMyIsNewer,
  findMySeen,
  type HostFindMyFollow,
  type HostFindMyFollowMap,
  type HostFindMyProblem,
  type HostScreenOp,
  type HostUiElement,
} from '@whombat/core';
import {
  bringForward,
  choosePerson,
  FindMyFailed,
  isCovered,
  type LockOutcome,
  type MacClock,
  type MapPicture,
  type OpenFindMy,
  readChosen,
  type Steps,
  showPeople,
  takeMap,
  usedSince,
} from './findmy-mac';
import { type FindMyRow, findMyRows, hasLocation, isUnnamed, rowId } from './findmy-rows';

/** How long following waits (ms); tests inject the clock and the waits. */
export const FIND_MY_FOLLOW_TIMING = {
  /** Between two looks. */
  beatMs: 3000,
  /** Choosing them again keeps them in the middle of Find My's map: this often while their location is new … */
  centreMs: 30_000,
  /** … and sooner once Find My had something newer. */
  centreSoonMs: 10_000,
  /** Looks in a row that may fail, or not find them, before it ends. */
  tries: 3,
  /** How long a view can still read why it ended. */
  endedMs: 2 * 60_000,
} as const;
export type FindMyFollowTiming = { -readonly [K in keyof typeof FIND_MY_FOLLOW_TIMING]: number };

/** Who is followed. */
export interface Followed {
  id: string;
  name: string;
}

interface Ended {
  code: FindMyFollowEnd;
  at: number;
  problem: HostFindMyProblem | null;
  /** When it may start again, when that isn't at once. */
  again: number | null;
}

/** Thrown before a locked Mac is unlocked, when following may not unlock it. */
export class FollowEnds extends Error {
  constructor(
    readonly code: FindMyFollowEnd,
    readonly again: number | null = null,
  ) {
    super(code);
    this.name = 'FollowEnds';
  }
}

export interface FindMyFollowDeps extends MacClock {
  follow: FindMyFollowTiming;
  serverId: string;
  steps: Steps;
  /** What Follow is set to now: read before every look, so switching it off ends it. */
  allowed: () => Promise<FindMyFollowMode>;
  /** Why the Mac's steps stopped, in the person's words. */
  problem: (err: unknown) => HostFindMyProblem;
}

/** What a test on a real Mac may know of it: counts and seconds, never who or where. */
export interface FindMyFollowFacts {
  state: HostFindMyFollow['state'];
  ended: FindMyFollowEnd | null;
  problem: string | null;
  seconds: number;
  unlocked: boolean;
  lockedAgain: LockOutcome | null;
  looks: number;
  pictures: number;
  news: { count: number; medianGapS: number | null; longestGapS: number | null };
  lookEveryS: number | null;
  stepMs: Partial<Record<HostScreenOp, { median: number; longest: number; count: number }>>;
}

const iso = (ms: number) => new Date(ms).toISOString();
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));

export function median(of: readonly number[]): number | null {
  if (!of.length) return null;
  const sorted = [...of].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}
const seconds = (ms: number | null) => (ms === null ? null : Math.round(ms / 100) / 10);
const gapsOf = (at: readonly number[]) => at.slice(1).map((t, i) => t - (at[i] as number));

export class FindMyFollow {
  #person: Followed;
  #startedAt: number;
  #until: number;
  /** The views that look, with when each asked last. */
  readonly #viewers = new Map<string, number>();
  /** Views that followed someone else before another view moved it on. */
  readonly #movedOn = new Map<string, number>();
  #row: { row: FindMyRow; at: number } | null = null;
  /**
   * What Find My said last with the place and street it named last: what news is compared with. `awaits`: that was news
   * without an address, so the address that follows isn't news again.
   */
  #told: { row: FindMyRow; at: number; awaits: boolean } | null = null;
  #map: (MapPicture & { n: number; at: number }) | null = null;
  #pictures = 0;
  /** When each look had something newer than the one before. */
  #news: number[] = [];
  #looks: number[] = [];
  #ended: Ended | null = null;
  #asked: Ended | null = null;
  #wake: (() => void) | null = null;
  /** Choosing them again moves the map to them (and doesn't let go of them). */
  #centres = true;
  /** Whombat unlocked the Mac for it, and how locking it again went. */
  unlocked = false;
  lockedAgain: LockOutcome | null = null;

  constructor(
    private readonly deps: FindMyFollowDeps,
    person: Followed,
    viewer: string,
  ) {
    this.#person = person;
    this.#startedAt = deps.now();
    this.#until = this.#startedAt + FIND_MY_FOLLOW_MS;
    this.#viewers.set(viewer, this.#startedAt);
  }

  /** It ended, or is about to: a view that asks for someone starts a new one. */
  get over(): boolean {
    return this.#ended !== null || this.#asked !== null;
  }

  /** Why it ended is old news. */
  get forgotten(): boolean {
    return this.#ended !== null && this.deps.now() - this.#ended.at > this.deps.follow.endedMs;
  }

  /** The steps it takes on the Mac, and what Follow is set to now. */
  get steps(): Steps {
    return this.deps.steps;
  }
  allowed(): Promise<FindMyFollowMode> {
    return this.deps.allowed();
  }

  /** A view asks to follow someone: the same person gets more time, someone else takes over. */
  join(viewer: string, person: Followed): void {
    const now = this.deps.now();
    if (person.id !== this.#person.id) {
      for (const other of this.#viewers.keys()) if (other !== viewer) this.#movedOn.set(other, now);
      this.#viewers.clear();
      this.#person = person;
      this.#forget();
      this.#news = [];
    }
    this.#movedOn.delete(viewer);
    this.#viewers.set(viewer, now);
    this.#until = Math.min(now + FIND_MY_FOLLOW_MS, this.#startedAt + FIND_MY_FOLLOW_MAX_MS);
    this.#wake?.();
  }

  /** A view still looks. */
  keep(viewer: string): void {
    if (this.#viewers.has(viewer) && !this.over) this.#viewers.set(viewer, this.deps.now());
  }

  /** A view stops looking; with nobody left it ends at once. */
  leave(viewer: string): void {
    if (this.over || !this.#viewers.has(viewer)) return;
    if (this.#viewers.size > 1) this.#viewers.delete(viewer);
    else this.stop('stopped');
  }

  /** Ends it before its next step. */
  stop(code: FindMyFollowEnd): void {
    if (this.over) return;
    this.#asked = this.#end(code);
    this.#wake?.();
  }

  #end(code: FindMyFollowEnd, more: Partial<Ended> = {}): Ended {
    return { code, at: this.deps.now(), problem: null, again: null, ...more };
  }

  #forget(): void {
    this.#row = null;
    this.#told = null;
    this.#map = null;
  }

  /** Following as `viewer` sees it. */
  view(viewer: string): HostFindMyFollow {
    const now = this.deps.now();
    const ended: Ended | null = this.#movedOn.has(viewer)
      ? { code: 'switched', at: this.#movedOn.get(viewer) as number, problem: null, again: null }
      : (this.#ended ?? this.#asked);
    if (!this.#movedOn.has(viewer) && !this.#viewers.has(viewer)) return noFollow(this.deps.serverId, now);
    const gaps = gapsOf(this.#news);
    const every = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null;
    const row = ended ? null : this.#row;
    const map = ended ? null : this.#map;
    return {
      server: this.deps.serverId,
      asOf: iso(now),
      state: ended ? 'ended' : map ? 'following' : 'opening',
      person: { ...this.#person },
      startedAt: iso(this.#startedAt),
      until: iso(this.#until),
      more: !ended && this.#until < this.#startedAt + FIND_MY_FOLLOW_MAX_MS,
      row: row
        ? {
            place: row.row.place,
            address: row.row.address,
            when: row.row.when,
            seen: findMySeen(row.row.when, row.at),
            at: iso(row.at),
          }
        : null,
      map: map ? { n: map.n, at: iso(map.at) } : null,
      news: {
        count: this.#news.length,
        at: isoOrNull(this.#news.at(-1) ?? null),
        everyS: every === null ? null : Math.round(every / 1000),
      },
      end: ended
        ? { code: ended.code, at: iso(ended.at), problem: ended.problem, again: isoOrNull(ended.again) }
        : null,
    };
  }

  /** Find My's map for a view that looks; null once it ended, before the first look or for any other view. */
  map(viewer: string): HostFindMyFollowMap | null {
    const m = this.#map;
    if (!m || this.over || !this.#viewers.has(viewer)) return null;
    return {
      server: this.deps.serverId,
      person: this.#person.id,
      n: m.n,
      imageB64: m.imageB64,
      format: m.format,
      w: m.w,
      h: m.h,
      at: iso(m.at),
    };
  }

  /**
   * Follows until it ends: `within` opens Find My on the Mac and puts the Mac back, `between` runs another job of the
   * Mac's with Find My open and says whether there was one.
   */
  async run(
    within: (work: (open: OpenFindMy) => Promise<void>) => Promise<void>,
    between: (open: OpenFindMy) => Promise<boolean>,
  ): Promise<void> {
    // The time counts from here: a job that ran before it took none of it.
    const now = this.deps.now();
    this.#until = Math.max(this.#until, now + FIND_MY_FOLLOW_MS);
    this.#startedAt = now;
    try {
      const over = await this.#over();
      if (over) this.#finish(over);
      else
        await within(async (open) => {
          this.#finish(await this.#follow(open, between));
        });
    } catch (err) {
      if (err instanceof FollowEnds) this.#finish(this.#end(err.code, { again: err.again }));
      else {
        const problem = this.deps.problem(err);
        this.#finish(
          this.#asked ?? (problem.code === 'in_use' ? this.#end('in_use') : this.#end('failed', { problem })),
        );
      }
    }
  }

  /** It is over for the views at once; the Mac is put back after it. */
  #finish(end: Ended): void {
    this.#ended ??= end;
    this.#forget();
  }

  /** Why it shouldn't go on, or null. */
  async #over(): Promise<Ended | null> {
    if (this.#asked) return this.#asked;
    const now = this.deps.now();
    if (now >= this.#until) return this.#end('time');
    if ([...this.#viewers.values()].every((at) => now - at > FIND_MY_FOLLOW_LEASE_MS))
      return this.#end('left');
    const mode = await this.deps.allowed();
    if (mode === 'off' || (mode === 'unlocked' && this.unlocked)) return this.#end('off');
    return this.#asked;
  }

  async #follow(open: OpenFindMy, between: (open: OpenFindMy) => Promise<boolean>): Promise<Ended> {
    const { steps: s, follow: t } = this.deps;
    let chosen: Chosen | null = null;
    let failed = 0;
    let lost = 0;
    let covered = 0;
    for (;;) {
      const over = await this.#over();
      if (over) return over;
      try {
        // A read or a picture someone needs meanwhile: with Find My open already it takes a few seconds.
        while (await between(open)) {
          chosen = null;
          if (this.#asked) return this.#asked;
        }
        const askedAt = this.deps.now();
        const status = await s.must({ op: 'status' });
        if (status.status?.locked === true) return this.#end('locked');
        if (usedSince(status, askedAt, open.handsOffAt)) return this.#end('in_use');
        const who = this.#person;
        if (chosen?.id !== who.id) chosen = await this.#choose(who);
        else if (this.#offCentre(chosen)) await this.#centre(chosen);
        const at = this.deps.now();
        const elements: readonly HostUiElement[] = chosen ? await s.list() : [];
        const row = chosen ? readChosen(elements, chosen.listed) : null;
        const undone =
          chosen?.again === true &&
          !row?.address &&
          !(row && isUnnamed(row)) &&
          Boolean(this.#told?.row.address);
        if (chosen) chosen.again = false;
        if (undone) {
          // Pressing them again let go of them instead: choose them once more and leave it at that.
          this.#centres = false;
          chosen = null;
        } else if (!row || !hasLocation(row)) {
          chosen = null;
          if (++lost >= t.tries) return this.#end('gone');
        } else {
          lost = 0;
          const mapAt = this.deps.now();
          const picture = await takeMap(s, open.screen, elements);
          // Looked at after the picture: what came in front before it was taken could be on it.
          if (await isCovered(s)) {
            if (++covered >= 2) return this.#end('covered');
            // Only before the first picture: what comes in front later, someone put there.
            if (!this.#map) await bringForward(s, this.deps);
          } else {
            covered = 0;
            if (who === this.#person) this.#show(row, at, picture, mapAt);
          }
        }
        failed = 0;
      } catch (err) {
        if (this.#asked) return this.#asked;
        if (++failed >= t.tries) throw err;
        chosen = null;
      }
      await this.#pause(t.beatMs);
    }
  }

  /** Chooses the person in Find My, which moves its map to them; null when Find My has no location for them. */
  async #choose(who: Followed): Promise<Chosen | null> {
    const s = this.deps.steps;
    const listed = findMyRows(await showPeople(s, this.deps)).find((r) => rowId(r) === who.id);
    if (!listed || listed.twin || !hasLocation(listed)) return null;
    if (!(await choosePerson(s, listed.name))) return null;
    await this.deps.sleep(this.deps.timing.mapSettleMs);
    return { id: who.id, listed, centredAt: this.deps.now(), again: false };
  }

  /** Whether they may have moved off the middle of the map since they were chosen. */
  #offCentre(chosen: Chosen): boolean {
    if (!this.#centres) return false;
    const since = this.deps.now() - chosen.centredAt;
    if ((this.#news.at(-1) ?? 0) > chosen.centredAt) return since >= this.deps.follow.centreSoonMs;
    // An old location stays where it is.
    return since >= this.deps.follow.centreMs && (findMyAge(this.#row?.row.when)?.minS ?? 0) === 0;
  }

  async #centre(chosen: Chosen): Promise<void> {
    if (!(await choosePerson(this.deps.steps, chosen.listed.name)))
      throw new FindMyFailed({ code: 'not_found' });
    await this.deps.sleep(this.deps.timing.settleMs);
    chosen.centredAt = this.deps.now();
    chosen.again = true;
  }

  #show(row: FindMyRow, at: number, picture: MapPicture, mapAt: number): void {
    this.#looks.push(at);
    const last = this.#told;
    const unnamed = isUnnamed(row);
    const wordsOf = ({ place, address }: FindMyRow) => ({ place, address });
    // Without an address only the age says whether a location is newer.
    const told = last && unnamed ? { ...row, ...wordsOf(last.row) } : row;
    const before = last?.awaits && !unnamed ? { ...last.row, ...wordsOf(row) } : last?.row;
    const news = !!last && !!before && findMyIsNewer(before, told, at - last.at);
    if (news) this.#news.push(at);
    this.#told = { row: told, at, awaits: unnamed && (news || last?.awaits === true) };
    this.#row = { row, at };
    if (this.#map?.imageB64 === picture.imageB64) this.#map.at = mapAt;
    else this.#map = { ...picture, n: ++this.#pictures, at: mapAt };
  }

  /** Waits for the next look, or until something changed for it. */
  async #pause(ms: number): Promise<void> {
    if (this.#asked) return;
    const woken = new Promise<void>((resolve) => {
      this.#wake = resolve;
    });
    await Promise.race([this.deps.sleep(ms), woken]);
    this.#wake = null;
  }

  facts(): FindMyFollowFacts {
    const end = this.#ended ?? this.#asked;
    const gaps = gapsOf(this.#news);
    const stepMs: FindMyFollowFacts['stepMs'] = {};
    for (const [op, took] of this.deps.steps.took)
      stepMs[op] = { median: median(took) ?? 0, longest: Math.max(...took), count: took.length };
    return {
      state: end ? 'ended' : this.#map ? 'following' : 'opening',
      ended: end?.code ?? null,
      problem: end?.problem?.code ?? null,
      seconds: Math.round(((end?.at ?? this.deps.now()) - this.#startedAt) / 1000),
      unlocked: this.unlocked,
      lockedAgain: this.lockedAgain,
      looks: this.#looks.length,
      pictures: this.#pictures,
      news: {
        count: this.#news.length,
        medianGapS: seconds(median(gaps)),
        longestGapS: gaps.length ? seconds(Math.max(...gaps)) : null,
      },
      lookEveryS: seconds(median(gapsOf(this.#looks))),
      stepMs,
    };
  }
}

/** The person as Find My has them chosen. */
interface Chosen {
  id: string;
  /** Their row in the list, before they were chosen. */
  listed: FindMyRow;
  /** When Find My's map last moved to them. */
  centredAt: number;
  /** They were pressed again just now. */
  again: boolean;
}

/** What a view that follows nobody reads. */
export function noFollow(serverId: string, now: number): HostFindMyFollow {
  return {
    server: serverId,
    asOf: iso(now),
    state: 'none',
    person: null,
    startedAt: null,
    until: null,
    more: false,
    row: null,
    map: null,
    news: { count: 0, at: null, everyS: null },
    end: null,
  };
}
