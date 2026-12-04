/**
 * The newest thing that happened on the Software page, for its line at the top. Each read is compared with the page's
 * read before: a thread started, finished or waits for the person; the council sat, started a round or ended; a branch
 * passed or failed its tests, landed; a release reached Beta; a phone app went out. Those are stamped with the read's
 * time. The build feed's own last finished step counts too, at its own time, so the line has something from the first
 * read on. The line keeps the newest for an hour at most.
 *
 * Nothing is compared on a page's first read (after a restart every thread would look new), nor for a source that
 * didn't answer this read or the one before.
 */
import { type DeskFlowJob, type DeskFlowNews, type DeskFlowShip, deskText } from '@whombat/core';

/** The newest news shows this long at most. */
export const NEWS_KEEP_MS = 60 * 60_000;
/** A thread that left the list without saying how waits this long for T3 Code's count of finished threads to go up. */
export const LEFT_KEEP_MS = 3 * 60_000;
/** The pages whose last read is remembered; past it the oldest is forgotten. */
const PAGES_MAX = 100;

/** A top-level thread at work: its title and whether it waits for the person. */
export interface NewsThread {
  title: string;
  waiting: boolean;
}

/** The council sitting: its topic and round. */
export interface NewsCouncil {
  topic: string;
  round?: number | undefined;
  rounds?: number | undefined;
}

/** What one read found that news is made of. */
export interface NewsFacts {
  /** The top-level threads at work by their id; null when T3 Code wasn't read. */
  threads: ReadonlyMap<string, NewsThread> | null;
  /** Every top-level thread T3 Code listed, at work or not, and those of them that completed. */
  listed: ReadonlySet<string>;
  completed: ReadonlySet<string>;
  /** How many threads finished today, as T3 Code's page says it (about a minute behind); null when unknown. */
  done: number | null;
  /** The council sitting now; null when none; undefined when unknown (T3 Code didn't answer). */
  council: NewsCouncil | null | undefined;
  ship: DeskFlowShip | null;
}

/** A thread that left the threads at work without its list saying it completed, and when. */
interface Left {
  id: string;
  title: string;
  at: number;
}

/** A page's last read: what it found, the threads that left lately, and its news. */
export interface NewsState {
  facts: NewsFacts;
  left: Left[];
  news: DeskFlowNews | null;
}

/** What wins when two pieces of news have the same time: what the person may want to act on first. */
const RANK: Readonly<Record<DeskFlowNews['kind'], number>> = {
  waits: 10,
  failed: 9,
  landed: 8,
  beta: 7,
  app: 6,
  passed: 5,
  done: 4,
  councilDone: 3,
  round: 2,
  council: 1,
  started: 0,
};

const text = (s: string | undefined, max: number) => (s ? deskText(s, max) : '');
const what = (s: string | undefined) => {
  const said = text(s, 120);
  return said ? { what: said } : {};
};
const where = (s: string | undefined) => {
  const said = text(s, 60);
  return said ? { where: said } : {};
};
const finished = (state: DeskFlowJob['state']) => state === 'passed' || state === 'failed';
const atWork = (state: DeskFlowJob['state']) =>
  state === 'running' || state === 'waiting' || state === 'queued';

/** What changed between two reads, stamped `at`; and the threads that left without saying how, kept a while. */
export function diffNews(
  before: NewsState | undefined,
  after: NewsFacts,
  now: Date,
): { events: DeskFlowNews[]; left: Left[] } {
  const at = now.toISOString();
  const t = now.getTime();
  const events: DeskFlowNews[] = [];
  const left = (before?.left ?? []).filter((l) => t - l.at <= LEFT_KEEP_MS);
  const was = before?.facts;
  if (!was) return { events, left };

  // The threads: new ones started, one that left finished, one waits for the person now.
  if (was.threads && after.threads) {
    for (const [id, thread] of after.threads) {
      const then = was.threads.get(id);
      if (!then && !was.listed.has(id)) events.push({ kind: 'started', at, ...what(thread.title) });
      else if (then && !then.waiting && thread.waiting)
        events.push({ kind: 'waits', at, ...what(thread.title) });
    }
    for (const [id, thread] of was.threads) {
      if (after.threads.has(id)) continue;
      if (after.completed.has(id)) events.push({ kind: 'done', at, ...what(thread.title) });
      // Not listed any more: T3 Code's count of finished threads says whether it finished.
      else if (!after.listed.has(id)) left.push({ id, title: thread.title, at: t });
    }
  }
  if (was.done !== null && after.done !== null && after.done > was.done && left.length) {
    const last = left.pop();
    if (last) events.push({ kind: 'done', at, ...what(last.title) });
  }

  // The council: it sat, started a round, ended.
  if (was.council !== undefined && after.council !== undefined) {
    const then = was.council;
    const sits = after.council;
    if (sits && (!then || then.topic !== sits.topic))
      events.push({ kind: 'council', at, ...what(sits.topic) });
    else if (sits && then && (sits.round ?? 0) > (then.round ?? 0))
      events.push({
        kind: 'round',
        at,
        ...what(sits.topic),
        ...(sits.round ? { i: Math.min(99, sits.round) } : {}),
        ...(sits.rounds ? { n: Math.min(99, sits.rounds) } : {}),
      });
    else if (!sits && then) events.push({ kind: 'councilDone', at, ...what(then.topic) });
  }

  // The builds: tests that ended, a land, a release in Beta, an app out.
  const from = was.ship;
  const to = after.ship;
  if (from && to) {
    for (const job of to.tests) {
      if (!finished(job.state)) continue;
      const then = from.tests.find((j) => j.label === job.label && j.what === job.what);
      if (then && atWork(then.state))
        events.push({
          kind: job.state === 'passed' ? 'passed' : 'failed',
          at,
          ...what(job.what),
          ...where(job.label),
        });
    }
    const land = to.land.now;
    const landed = from.land.now;
    if (land?.state === 'passed' && (landed?.state !== 'passed' || landed.what !== land.what))
      events.push({ kind: 'landed', at, ...what(land.what) });
    const beta = to.release.beta?.version;
    if (beta && beta !== from.release.beta?.version) events.push({ kind: 'beta', at, ...what(beta) });
    for (const app of to.apps) {
      if (app.job.state !== 'passed') continue;
      const then = from.apps.find((a) => a.platform === app.platform);
      if (then?.job.state !== 'passed' || then.version !== app.version)
        events.push({
          kind: 'app',
          at,
          ...what(app.version ?? app.job.what),
          ...where(app.to),
          platform: app.platform,
        });
    }
  }
  return { events, left };
}

/**
 * The build feed's own news: each step that ended and says when (tests, the land and CI that passed or failed, the
 * release in Beta, an app out), at its own time, never later than now.
 */
export function feedNews(ship: DeskFlowShip | null, now: Date): DeskFlowNews[] {
  if (!ship) return [];
  const out: DeskFlowNews[] = [];
  const when = (at: string | undefined) => {
    const ms = Date.parse(at ?? '');
    if (!Number.isFinite(ms)) return null;
    return ms > now.getTime() ? now.toISOString() : (at ?? null);
  };
  const ended = (job: DeskFlowJob, landing = false) => {
    const at = when(job.at);
    if (!at || !finished(job.state)) return;
    if (landing && job.state === 'passed') out.push({ kind: 'landed', at, ...what(job.what) });
    else
      out.push({
        kind: job.state === 'passed' ? 'passed' : 'failed',
        at,
        ...what(job.what),
        ...where(job.label),
      });
  };
  for (const job of ship.tests) ended(job);
  if (ship.land.now) ended(ship.land.now, true);
  for (const job of ship.ci) ended(job);
  const beta = ship.release.beta;
  const betaAt = when(beta?.at);
  if (beta && betaAt) out.push({ kind: 'beta', at: betaAt, ...what(beta.version) });
  for (const app of ship.apps) {
    const at = when(app.job.at);
    if (at && app.job.state === 'passed')
      out.push({
        kind: 'app',
        at,
        ...what(app.version ?? app.job.what),
        ...where(app.to),
        platform: app.platform,
      });
  }
  return out;
}

/** The newest of `news` within the hour; at the same time, what the person may want to act on first. */
export function newestNews(
  news: readonly (DeskFlowNews | null | undefined)[],
  now: Date,
): DeskFlowNews | null {
  let best: DeskFlowNews | null = null;
  let bestAt = Number.NEGATIVE_INFINITY;
  for (const n of news) {
    if (!n) continue;
    const at = Date.parse(n.at);
    if (!Number.isFinite(at) || now.getTime() - at > NEWS_KEEP_MS) continue;
    if (at > bestAt || (at === bestAt && best && RANK[n.kind] > RANK[best.kind])) {
      best = n;
      bestAt = at;
    }
  }
  return best;
}

/** Each page's last read, kept while the runtime runs. */
const PAGES = new Map<string, NewsState>();

/**
 * The page's news after this read (`key` the page's own: its viewer and build feed): the newest of what it had, what
 * changed since its last read, and the feed's own; remembered for the next read.
 */
export function noteNews(
  key: string,
  facts: NewsFacts,
  now: Date,
  pages: Map<string, NewsState> = PAGES,
): DeskFlowNews | null {
  const before = pages.get(key);
  const { events, left } = diffNews(before, facts, now);
  const news = newestNews([before?.news, ...events, ...feedNews(facts.ship, now)], now);
  pages.delete(key);
  pages.set(key, { facts, left, news });
  while (pages.size > PAGES_MAX) {
    const oldest = pages.keys().next().value;
    if (oldest === undefined) break;
    pages.delete(oldest);
  }
  return news;
}
