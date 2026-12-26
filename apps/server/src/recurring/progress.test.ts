import { describe, expect, it } from 'vitest';
import type { Observation } from './detection';
import { type FollowUp, followProgress, WEEK_MS } from './progress';

const start = Date.parse('2026-09-10T10:00:00Z');
const at = (ms: number) => new Date(start + ms);
const interval = 5 * 60_000;
const times = [-1, -2, -3].map((n) => at(n * 24 * 60 * 60_000).toISOString());
const watch: FollowUp = {
  problem: {
    thingId: 'server:loft',
    name: 'Loft',
    check: 'host.disk',
    subject: 'archive',
    nature: 'problem',
    words: 'Disk full',
    count: 3,
    firstAt: times[2] ?? '',
    lastAt: times[0] ?? '',
    active: false,
    occurrences: times,
    changes: [],
    fixes: [],
  },
  progress: { state: 'watching', startedAt: at(0).toISOString(), until: at(WEEK_MS).toISOString() },
};

const incident: Observation = {
  id: 'inc_4',
  burrowId: 'b_1',
  thingId: watch.problem.thingId,
  checkId: watch.problem.check,
  name: 'Loft',
  subject: 'archive',
  nature: 'problem',
  words: 'Disk full',
  causeThing: null,
  startedAt: at(interval),
  downSince: null,
  downStretches: [],
  endedAt: at(2 * interval),
};

const good = { readAt: at(WEEK_MS), held: false, interrupted: false, incidents: [] };

describe('a week of actual checks', () => {
  it('only reports a quiet week with fresh readings throughout, not a repeatedly read cache or one final check', () => {
    let monitored = watch;
    let stale = watch;
    let restarted = watch;
    for (let ms = interval; ms <= WEEK_MS; ms += interval) {
      const reading = { ...good, readAt: at(ms) };
      monitored = followProgress(monitored, at(ms), reading);
      stale = followProgress(stale, at(ms), { ...good, readAt: at(interval) });
      if (ms < WEEK_MS / 2 || ms > WEEK_MS / 2 + 4 * interval)
        restarted = followProgress(restarted, at(ms), reading);
      if (ms < WEEK_MS) expect(monitored.progress.state).toBe('watching');
    }
    expect(monitored.progress).toMatchObject({ state: 'quiet', checkedAt: at(WEEK_MS).toISOString() });
    expect(stale.progress).toMatchObject({ state: 'unknown', checkedAt: at(interval).toISOString() });
    expect(restarted.progress.state).toBe('unknown');
    expect(followProgress(watch, at(WEEK_MS), good).progress.state).toBe('unknown');
  });

  it('matches only a new incident of this item, check and kind, even when it ended during a gap', () => {
    const unrelated = [
      { ...incident, startedAt: at(-interval), endedAt: null },
      { ...incident, checkId: 'host.memory' },
      { ...incident, subject: 'media' },
      { ...incident, causeThing: 'server:power' },
      { ...incident, nature: 'down' as const },
      { ...incident, thingId: 'server:other' },
      { ...incident, startedAt: at(WEEK_MS + 1) },
    ];
    expect(
      followProgress(watch, at(WEEK_MS + interval), { ...good, incidents: unrelated }).progress.state,
    ).toBe('unknown');
    const due = { ...good, incidents: [incident] };
    const muted = followProgress(watch, at(WEEK_MS), { ...due, held: true });
    expect(muted.progress.state).toBe('watching');
    const result = followProgress(muted, at(WEEK_MS + interval), due);
    expect(result.progress).toMatchObject({ state: 'returned', checkedAt: incident.startedAt.toISOString() });
    expect(followProgress(result, at(WEEK_MS + 2 * interval), due)).toBe(result);
  });

  it('waits for the last reading and cannot turn an unread check into a clean week', () => {
    const previous = at(WEEK_MS - interval);
    const nearEnd = {
      ...watch,
      progress: { ...watch.progress, checkedAt: previous.toISOString() },
      lastPassAt: previous.toISOString(),
    };
    const due = followProgress(nearEnd, at(WEEK_MS), { ...good, readAt: previous });
    expect(due.progress.state).toBe('watching');
    const next = at(WEEK_MS + interval);
    expect(followProgress(due, next, { ...good, readAt: next }).progress.state).toBe('quiet');
    expect(followProgress(due, next, { ...good, readAt: next, interrupted: true }).progress.state).toBe(
      'unknown',
    );
    expect(followProgress(due, at(WEEK_MS + 3 * interval), { ...good, readAt: null }).progress.state).toBe(
      'unknown',
    );
  });
});
