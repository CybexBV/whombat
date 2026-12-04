import { DeskFlowNews, type DeskFlowShip } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  feedNews,
  LEFT_KEEP_MS,
  NEWS_KEEP_MS,
  type NewsFacts,
  type NewsState,
  newestNews,
  noteNews,
} from './software-news';

const NOW = new Date('2026-12-04T14:32:30Z');
const T = NOW.getTime();
const at = (ms: number) => new Date(T + ms);
const iso = (ms: number) => at(ms).toISOString();

type Job = DeskFlowShip['tests'][number];
const job = (label: string, state: Job['state'], what?: string, when?: number): Job => ({
  label,
  state,
  ...(what ? { what } : {}),
  ...(when !== undefined ? { at: iso(when) } : {}),
});
const ship = (over: Partial<DeskFlowShip> = {}): DeskFlowShip => ({
  tests: [],
  land: { queue: [] },
  ci: [],
  release: {},
  apps: [],
  ...over,
});

/** One read's facts: the threads at work (`title`, or `[title, waiting]`), and the rest as given. */
function facts(
  threads: Record<string, string | [string, boolean]> | null,
  over: Partial<NewsFacts> = {},
): NewsFacts {
  const map = threads
    ? new Map(
        Object.entries(threads).map(([id, t]) => [
          id,
          typeof t === 'string' ? { title: t, waiting: false } : { title: t[0], waiting: t[1] },
        ]),
      )
    : null;
  return {
    threads: map,
    listed: new Set(map?.keys() ?? []),
    completed: new Set(),
    done: null,
    council: null,
    ship: null,
    ...over,
  };
}

/** A page that reads `steps` one after another, ten seconds apart; the news after each. */
function reads(...steps: NewsFacts[]): (DeskFlowNews | null)[] {
  const pages = new Map<string, NewsState>();
  return steps.map((f, i) => noteNews('page', f, at(i * 10_000), pages));
}

describe('the newest thing that happened', () => {
  it('says nothing new on the first read, however many threads are at work', () => {
    expect(reads(facts({ a: 'House wave 6', b: 'Finance rescan', c: 'Watch-only accounts' }))).toEqual([
      null,
    ]);
  });

  it('says a thread started, with its title, at the read’s time', () => {
    const [, news] = reads(facts({ a: 'House wave 6' }), facts({ a: 'House wave 6', b: 'Finance rescan' }));
    expect(news).toEqual({ kind: 'started', at: iso(10_000), what: 'Finance rescan' });
    expect(DeskFlowNews.safeParse(news).success).toBe(true);
  });

  it('doesn’t say a thread started when it was listed before and only went back to work', () => {
    const before = facts({ a: 'House wave 6' }, { listed: new Set(['a', 'b']) });
    expect(reads(before, facts({ a: 'House wave 6', b: 'Finance rescan' }))[1]).toBeNull();
  });

  it('says a thread waits for the person', () => {
    const news = reads(facts({ a: 'House wave 6' }), facts({ a: ['House wave 6', true] }))[1];
    expect(news).toMatchObject({ kind: 'waits', what: 'House wave 6' });
  });

  it('says a thread is done when its list says it completed, with the title it had', () => {
    const after = facts({}, { listed: new Set(['a']), completed: new Set(['a']) });
    expect(reads(facts({ a: 'House wave 6' }), after)[1]).toMatchObject({
      kind: 'done',
      what: 'House wave 6',
    });
    // Stopped or failed: not done.
    const stopped = facts({}, { listed: new Set(['a']) });
    expect(reads(facts({ a: 'House wave 6' }), stopped)[1]).toBeNull();
  });

  it('says a thread that left is done once T3 Code counts one more finished, a minute later', () => {
    const news = reads(
      facts({ a: 'House wave 6', b: 'Finance rescan' }, { done: 3 }),
      facts({ b: 'Finance rescan' }, { done: 3 }),
      facts({ b: 'Finance rescan' }, { done: 3 }),
      facts({ b: 'Finance rescan' }, { done: 4 }),
    );
    expect(news.slice(1, 3)).toEqual([null, null]);
    expect(news[3]).toEqual({ kind: 'done', at: iso(30_000), what: 'House wave 6' });
    // Waited for too long: it isn't said any more.
    const pages = new Map<string, NewsState>();
    noteNews('page', facts({ a: 'House wave 6' }, { done: 3 }), at(0), pages);
    noteNews('page', facts({}, { done: 3 }), at(10_000), pages);
    noteNews('page', facts({}, { done: 3 }), at(10_000 + LEFT_KEEP_MS + 1), pages);
    expect(noteNews('page', facts({}, { done: 4 }), at(20_000 + LEFT_KEEP_MS), pages)).toBeNull();
  });

  it('follows the council: it sits, starts a round, ends', () => {
    const council = (round?: number) => ({
      topic: 'Make the backups faster',
      ...(round ? { round, rounds: 4 } : {}),
    });
    const news = reads(
      facts(null, { council: null }),
      facts(null, { council: council(1) }),
      facts(null, { council: council(2) }),
      facts(null, { council: null }),
    );
    expect(news.map((n) => n?.kind)).toEqual([undefined, 'council', 'round', 'councilDone']);
    expect(news[2]).toMatchObject({ i: 2, n: 4, what: 'Make the backups faster' });
    expect(news[3]).toMatchObject({ what: 'Make the backups faster' });
    // Not knowing whether it still sits (T3 Code didn't answer) isn't its end.
    expect(reads(facts(null, { council: council(1) }), facts(null, { council: undefined }))[1]).toBeNull();
  });

  it('says tests passed or failed on a machine, a branch landed, a release in Beta, an app out', () => {
    const before = ship({
      tests: [job('The Dragon', 'running', 't3/house'), job('The Beast', 'running', 't3/finance')],
      land: { now: job('Land', 'running', 't3/fusebox'), queue: [] },
      release: { beta: { version: '0.366.0' } },
      apps: [{ platform: 'android', version: '3.241.0', to: 'Downloads', job: job('The Beast', 'running') }],
    });
    const step = (over: Partial<DeskFlowShip>) => [
      facts(null, { ship: before }),
      facts(null, { ship: { ...before, ...over } }),
    ];
    expect(
      reads(
        ...step({
          tests: [job('The Dragon', 'passed', 't3/house'), job('The Beast', 'running', 't3/finance')],
        }),
      )[1],
    ).toEqual({ kind: 'passed', at: iso(10_000), what: 't3/house', where: 'The Dragon' });
    expect(
      reads(
        ...step({
          tests: [job('The Dragon', 'running', 't3/house'), job('The Beast', 'failed', 't3/finance')],
        }),
      )[1],
    ).toMatchObject({ kind: 'failed', what: 't3/finance', where: 'The Beast' });
    expect(
      reads(...step({ land: { now: job('Land', 'passed', 't3/fusebox'), queue: [] } }))[1],
    ).toMatchObject({
      kind: 'landed',
      what: 't3/fusebox',
    });
    expect(reads(...step({ release: { beta: { version: '0.367.0' } } }))[1]).toMatchObject({
      kind: 'beta',
      what: '0.367.0',
    });
    const out = reads(
      ...step({
        apps: [{ platform: 'android', version: '3.241.0', to: 'Downloads', job: job('The Beast', 'passed') }],
      }),
    )[1];
    expect(out).toMatchObject({ kind: 'app', what: '3.241.0', where: 'Downloads', platform: 'android' });
    expect(DeskFlowNews.safeParse(out).success).toBe(true);
  });

  it('has the build feed’s last finished step from the first read on, at its own time', () => {
    const feed = ship({
      tests: [
        job('The Dragon', 'passed', 't3/house', -5 * 60_000),
        job('The Beast', 'running', 't3/finance'),
      ],
      ci: [job('Buildbot', 'failed', 'main', -2 * 60_000)],
      release: { beta: { version: '0.366.0', at: iso(-30 * 60_000) } },
    });
    expect(reads(facts(null, { ship: feed }))[0]).toEqual({
      kind: 'failed',
      at: iso(-2 * 60_000),
      what: 'main',
      where: 'Buildbot',
    });
    expect(feedNews(feed, NOW).map((n) => n.kind)).toEqual(['passed', 'failed', 'beta']);
    // A step the feed says ended later than now ended now.
    expect(feedNews(ship({ tests: [job('The Dragon', 'passed', 'x', 60_000)] }), NOW)[0]?.at).toBe(
      NOW.toISOString(),
    );
  });

  it('keeps the newest, the one to act on first at the same time, for an hour', () => {
    const news = reads(
      facts({ a: 'House wave 6' }),
      facts({ a: ['House wave 6', true], b: 'Finance rescan' }),
      facts({ a: ['House wave 6', true], b: 'Finance rescan' }),
    );
    // Both at the same read: that one waits for the person says more than that one started.
    expect(news[1]).toMatchObject({ kind: 'waits', what: 'House wave 6' });
    expect(news[2]).toEqual(news[1]);
    const old = { kind: 'beta' as const, at: iso(-NEWS_KEEP_MS - 1), what: '0.366.0' };
    expect(newestNews([old], NOW)).toBeNull();
    const pages = new Map<string, NewsState>();
    noteNews('page', facts({ a: 'House wave 6' }), at(0), pages);
    expect(noteNews('page', facts({ a: 'House wave 6', b: 'Finance' }), at(10_000), pages)?.kind).toBe(
      'started',
    );
    expect(
      noteNews('page', facts({ a: 'House wave 6', b: 'Finance' }), at(10_000 + NEWS_KEEP_MS), pages)?.kind,
    ).toBe('started');
    expect(
      noteNews('page', facts({ a: 'House wave 6', b: 'Finance' }), at(10_001 + NEWS_KEEP_MS), pages),
    ).toBeNull();
    // Each page has its own.
    expect(noteNews('other', facts({ a: 'House wave 6', c: 'New' }), at(0), pages)).toBeNull();
  });

  it('compares nothing for a source that didn’t answer this read or the one before', () => {
    expect(reads(facts({ a: 'House wave 6' }), facts(null), facts({ a: 'House wave 6', b: 'New' }))).toEqual([
      null,
      null,
      null,
    ]);
  });
});
