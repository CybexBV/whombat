import { RecurringProblem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { ProblemReport } from '../looks/recurring-history';
import { detectPatterns, MONTH_MS, type Observation, patternGroups } from './detection';
import { backupIntervals, LEAD_MS, withEvidence } from './evidence';
import { serverWatched } from './servers';

const now = new Date('2026-03-31T12:00:00Z');
const zone = 'Europe/Amsterdam';
const minute = 60_000;
// At 03:10 local time on either side of the change to summer time.
const nights = ['2026-03-28T02:10Z', '2026-03-29T01:10Z', '2026-03-30T01:10Z'].map(Date.parse);
const target = 'connection:studio';
const server = 'server:loft';
const start = Date.parse('2026-03-30T01:10Z');
const at = (offset: number) => new Date(start + offset * minute);

function incident(ms: number, patch: Partial<Observation> = {}): Observation {
  return {
    id: `inc_${ms}`,
    burrowId: 'b_1',
    thingId: target,
    name: 'Studio',
    checkId: 'conn.answers',
    subject: '',
    nature: 'down',
    words: 'Not answering',
    startedAt: new Date(ms),
    downSince: null,
    endedAt: new Date(ms + 5 * minute),
    downStretches: [],
    causeThing: null,
    ...patch,
  };
}
const repeats = nights.map((ms) => incident(ms));

describe('independent incidents', () => {
  it('respects host watch switches, per-item exceptions and muted alerts on the affected server', () => {
    const rule = 'disk.space_high';
    const p = { thingId: server, check: 'host.disk.space_high', subject: 'archive' };
    expect(serverWatched(p, undefined, [])).toBe(false);
    expect(serverWatched(p, [{ rule }], [])).toBe(false);
    expect(serverWatched(p, [{ rule, entity: 'archive' }], [])).toBe(false);
    expect(
      serverWatched(p, [{ rule, entity: 'other' }], [{ serverId: 'other', rule, entity: 'archive' }]),
    ).toBe(true);
    expect(serverWatched(p, [], [{ serverId: 'loft', rule, entity: 'archive' }])).toBe(false);
    expect(serverWatched({ ...p, subject: '', check: null }, [{ rule: 'agent.heartbeat_missing' }], [])).toBe(
      false,
    );
  });

  it('uses the check and item across languages, and the box clock across the daylight saving change', () => {
    const [pattern] = detectPatterns(
      [
        incident(start, { words: 'Geeft geen antwoord', name: 'Grafana', endedAt: null }),
        ...repeats.slice(0, 2),
      ],
      now,
      zone,
    );
    expect(RecurringProblem.parse(pattern)).toMatchObject({
      count: 3,
      name: 'Grafana',
      words: 'Geeft geen antwoord',
      active: true,
      hour: 3,
      firstAt: repeats[0]?.startedAt.toISOString(),
      lastAt: at(0).toISOString(),
      occurrences: [...repeats].reverse().map((r) => r.startedAt.toISOString()),
    });
  });

  it('keeps checks, items, severity, things and burrows apart and drops downstream and out-of-period rows', () => {
    const unrelated: Partial<Observation>[] = [
      { burrowId: 'other' },
      { thingId: 'connection:other' },
      { checkId: 'conn.signin' },
      { subject: 'archive' },
      { nature: 'problem' },
      { causeThing: server },
    ];
    expect(
      detectPatterns(
        [
          ...repeats.slice(0, 2),
          ...unrelated.map((patch, i) => incident(start + i * minute, patch)),
          incident(now.getTime() - MONTH_MS - 1),
          incident(now.getTime() + 1),
        ],
        now,
        zone,
      ),
    ).toEqual([]);
    expect(
      detectPatterns(
        nights.map((ms) => incident(ms, { nature: 'problem', checkId: null })),
        now,
        zone,
      ),
    ).toEqual([]);
    expect(
      detectPatterns(
        nights.map((ms) => incident(ms, { checkId: null })),
        now,
        zone,
      )[0]?.count,
    ).toBe(3);
  });

  it('counts one outage once even with duplicate rows, stretches, backdating and an earlier problem', () => {
    const [p] = detectPatterns(
      [
        ...repeats.slice(0, 2),
        incident(start, {
          startedAt: at(-15),
          downSince: at(0),
          endedAt: null,
          downStretches: [
            { from: at(0).toISOString(), to: at(1).toISOString() },
            { from: at(3).toISOString(), to: at(7).toISOString() },
          ],
        }),
        incident(at(2).getTime()),
        incident(at(3).getTime(), { id: `inc_${start}` }),
      ],
      now,
      zone,
    );
    expect(p).toMatchObject({ count: 3, lastAt: at(0).toISOString(), active: false });
  });

  it('does not infer a usual hour from one flurry or a minority of nights, and keeps only recent examples', () => {
    const [flurry] = detectPatterns(
      [0, 10, 20].map((n) => incident(at(n).getTime())),
      now,
      zone,
    );
    expect(flurry?.hour).toBeUndefined();
    const [p] = detectPatterns(
      Array.from({ length: 20 }, (_, i) => incident(at(-i * 60).getTime())),
      now,
      zone,
    );
    expect(p?.hour).toBeUndefined();
    expect(p?.count).toBe(20);
    expect(p?.occurrences).toHaveLength(12);
    expect(p?.firstAt).toBe(at(-19 * 60).toISOString());
  });
});

describe('observations around each occurrence', () => {
  const [pattern] = patternGroups(repeats, now, zone);
  if (!pattern) throw new Error('Expected three outages');
  const common = { now, locale: 'en', server, changes: [], backups: [], reports: [] };
  it('distinguishes known settings sections without including raw settings or names', () => {
    const changes = nights.map((ms, index) => ({
      thingId: target,
      kind: 'settings' as const,
      seenAt: new Date(ms - minute),
      fact: {
        k: 'settings' as const,
        service: 'private',
        parts: [{ part: index ? 'filter' : 'private', changed: 1, added: 0, removed: 0 }],
      },
    }));
    const p = withEvidence(pattern, { ...common, changes });
    expect(p.changes).toMatchObject([
      { words: expect.stringContaining('firewall'), count: 2 },
      { words: expect.stringContaining('other'), count: 1 },
    ]);
    expect(JSON.stringify(p)).not.toContain('private');
  });

  it('counts each episode once and leaves out later changes, unrelated hosts, and stale evidence', () => {
    const changes = nights.flatMap((ms) => [
      { thingId: target, kind: 'settings' as const, seenAt: new Date(ms - minute) },
      { thingId: target, kind: 'settings' as const, seenAt: new Date(ms - 2 * minute) },
      { thingId: server, kind: 'image' as const, seenAt: new Date(ms + minute) },
      { thingId: server, kind: 'system' as const, seenAt: new Date(ms - LEAD_MS - 1) },
      { thingId: 'server:other', kind: 'restart' as const, seenAt: new Date(ms - minute) },
    ]);
    const p = withEvidence(pattern, {
      ...common,
      locale: 'nl',
      changes: [...changes, { thingId: server, kind: 'restart', seenAt: at(-10) }],
    });
    expect(p.changes).toMatchObject([
      { count: 3, words: expect.stringContaining('instellingen'), lastAt: at(-1).toISOString() },
      { count: 1, lastAt: at(-10).toISOString() },
    ]);
  });

  it('does not count a single change repeatedly during a flurry or a repair during the previous outage', () => {
    const [flurry] = patternGroups(
      [0, 10, 20].map((n) => incident(at(n).getTime())),
      now,
      zone,
    );
    if (!flurry) throw new Error('Expected three outages');
    const p = withEvidence(flurry, {
      ...common,
      changes: [
        { thingId: target, kind: 'version', seenAt: at(-10) },
        { thingId: target, kind: 'route', seenAt: at(1) },
      ],
    });
    expect(p.changes).toMatchObject([{ count: 1, lastAt: at(-10).toISOString() }]);
  });

  it('uses a recorded backup interval only when it overlapped an occurrence, without task details', () => {
    const task = {
      id: 'task_1',
      type: 'vzdump',
      status: 'ok',
      started: at(-8).toISOString(),
      ended: at(2).toISOString(),
      user: 'someone',
      log: ['private'],
    };
    const backups = backupIntervals(
      server,
      {
        items: [
          task,
          { ...task, id: 'task_2', ended: at(-2).toISOString() },
          { ...task, type: 'restore' },
          { ...task, started: '2026-03-30' },
          { ...task, status: 'running', ended: null },
          { ...task, ended: at(-10).toISOString() },
        ],
      },
      now,
    );
    expect(backups).toHaveLength(2);
    const p = withEvidence(pattern, { ...common, backups });
    expect(p.changes).toMatchObject([
      { words: expect.stringContaining('backup'), count: 1, lastAt: at(-8).toISOString() },
    ]);
    expect(JSON.stringify(p)).not.toMatch(/task_1|private|someone/);
  });

  it('shows only reported fixes for this exact problem and keeps the latest matching thread', () => {
    const report: ProblemReport = {
      lookKey: target,
      checkId: 'conn.answers',
      subject: '',
      rank: 0,
      state: 'fixed',
      threadRootId: 'thread_1',
      title: 'Updated',
      summary: 'Updated 203.0.113.1 token=private',
      startedAt: at(0),
      reportedAt: at(1),
    };
    const p = withEvidence(pattern, {
      ...common,
      reports: [
        { ...report, subject: 'another', threadRootId: 'other' },
        { ...report, state: 'found', threadRootId: 'thread_2', startedAt: at(2), reportedAt: at(4) },
        { ...report, rank: 1 },
        { ...report, lookKey: 'connection:other' },
        { ...report, checkId: 'conn.signin' },
        { ...report, reportedAt: null },
        { ...report, reportedAt: new Date(now.getTime() - MONTH_MS) },
        { ...report, reportedAt: new Date(now.getTime() + 1) },
        report,
      ],
    });
    expect(p.threadRootId).toBe('thread_2');
    expect(p.fixes).toMatchObject([{ words: expect.stringContaining('Updated'), at: at(1).toISOString() }]);
    expect(JSON.stringify(p)).not.toMatch(/203\.0|private/);
  });
});
