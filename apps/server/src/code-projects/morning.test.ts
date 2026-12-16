import { dayOf, parseMessage, plainMessageText } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_MORNING,
  evaluateMorningSchedule,
  formatMorningBriefing,
  MORNING_DAY_MS,
  MORNING_GRACE_MS,
  MORNING_MESSAGE_PROJECTS_MAX,
  mergeMorningItems,
  morningLookbackSince,
  nextMorningAt,
  scheduledInstantForDay,
} from './morning-schedule';

const AMS = 'Europe/Amsterdam';

describe('morning briefing schedule', () => {
  it('defaults to disabled at 08:00 revision 0', () => {
    expect(DEFAULT_PROJECT_MORNING).toEqual({ enabled: false, hour: 8, revision: 0 });
  });

  it('schedules next local whole hour strictly in the future and never twice on the same local day', () => {
    // 2026-12-16 07:30 CET = 06:30Z -> today 08:00 CET = 07:00Z
    expect(nextMorningAt(new Date('2026-12-16T06:30:00Z'), 8, AMS, null).toISOString()).toBe(
      '2026-12-16T07:00:00.000Z',
    );
    // Exactly at 08:00 CET -> tomorrow 08:00 CET
    expect(nextMorningAt(new Date('2026-12-16T07:00:00Z'), 8, AMS, null).toISOString()).toBe(
      '2026-12-17T07:00:00.000Z',
    );
    // Already past 08:00 CET -> tomorrow 08:00 CET
    expect(nextMorningAt(new Date('2026-12-16T09:15:00Z'), 8, AMS, null).toISOString()).toBe(
      '2026-12-17T07:00:00.000Z',
    );
    // Already delivered today, even when changing to a later hour today -> tomorrow
    expect(nextMorningAt(new Date('2026-12-16T08:05:00Z'), 10, AMS, '2026-12-16').toISOString()).toBe(
      '2026-12-17T09:00:00.000Z',
    );
    // Invalid time zone falls back to UTC
    expect(nextMorningAt(new Date('2026-12-16T07:30:00Z'), 8, 'Not/A_Zone', null).toISOString()).toBe(
      '2026-12-16T08:00:00.000Z',
    );
  });

  it('handles DST spring-forward skipped hour and fall-back repeated hour once per local day', () => {
    // Europe/Amsterdam springs forward 2026-03-29 02:00 CET -> 03:00 CEST (01:00Z)
    const spring = scheduledInstantForDay('2026-03-29', 2, AMS);
    expect(spring.toISOString()).toBe('2026-03-29T01:00:00.000Z');
    expect(dayOf(spring, AMS)).toBe('2026-03-29');

    // Before the jump (01:59 CET = 00:59Z): waits
    expect(
      evaluateMorningSchedule(
        {
          enabled: true,
          hour: 2,
          timeZone: AMS,
          nextAt: spring,
          lastDay: '2026-03-28',
          lastCheckedAt: new Date('2026-03-28T01:00:00Z'),
        },
        new Date('2026-03-29T00:59:00Z'),
        AMS,
      ),
    ).toEqual({ action: 'wait' });

    // Right after the jump (03:00 CEST = 01:00Z): runs once and schedules Monday 02:00 CEST (00:00Z)
    const springRun = evaluateMorningSchedule(
      {
        enabled: true,
        hour: 2,
        timeZone: AMS,
        nextAt: spring,
        lastDay: '2026-03-28',
        lastCheckedAt: new Date('2026-03-28T01:00:00Z'),
      },
      new Date('2026-03-29T01:00:00Z'),
      AMS,
    );
    expect(springRun).toEqual({
      action: 'run',
      day: '2026-03-29',
      since: new Date('2026-03-28T01:00:00Z'),
      nextAt: new Date('2026-03-30T00:00:00Z'),
      rawTimeZone: AMS,
    });

    // Europe/Amsterdam falls back 2026-10-25: 02:00 occurs at 00:00Z (CEST) and 01:00Z (CET)
    const fall = scheduledInstantForDay('2026-10-25', 2, AMS);
    expect(fall.toISOString()).toBe('2026-10-25T00:00:00.000Z');

    const firstFall = evaluateMorningSchedule(
      {
        enabled: true,
        hour: 2,
        timeZone: AMS,
        nextAt: fall,
        lastDay: '2026-10-24',
        lastCheckedAt: new Date('2026-10-24T00:00:00Z'),
      },
      new Date('2026-10-25T00:00:30Z'),
      AMS,
    );
    expect(firstFall).toEqual({
      action: 'run',
      day: '2026-10-25',
      since: new Date('2026-10-24T00:00:00Z'),
      nextAt: new Date('2026-10-26T01:00:00Z'),
      rawTimeZone: AMS,
    });

    // At the second 02:00 (01:00Z CET) after already running: never runs twice
    expect(
      evaluateMorningSchedule(
        {
          enabled: true,
          hour: 2,
          timeZone: AMS,
          nextAt: new Date('2026-10-26T01:00:00Z'),
          lastDay: '2026-10-25',
          lastCheckedAt: new Date('2026-10-25T00:00:30Z'),
        },
        new Date('2026-10-25T01:00:30Z'),
        AMS,
      ),
    ).toEqual({ action: 'wait' });
  });

  it('handles restarts within grace and prevents missed-day or late-day spam after outages', () => {
    const due = new Date('2026-12-16T07:00:00Z'); // 08:00 CET
    const prevCheck = new Date('2026-12-15T07:00:00Z');

    // Restart returns 45m after 08:00 -> still runs today once
    expect(
      evaluateMorningSchedule(
        {
          enabled: true,
          hour: 8,
          timeZone: AMS,
          nextAt: due,
          lastDay: '2026-12-15',
          lastCheckedAt: prevCheck,
        },
        new Date(due.getTime() + 45 * 60_000),
        AMS,
      ),
    ).toMatchObject({ action: 'run', day: '2026-12-16', since: prevCheck });

    // Restart past grace window -> skips today without late spam, schedules tomorrow
    expect(
      evaluateMorningSchedule(
        {
          enabled: true,
          hour: 8,
          timeZone: AMS,
          nextAt: due,
          lastDay: '2026-12-15',
          lastCheckedAt: prevCheck,
        },
        new Date(due.getTime() + MORNING_GRACE_MS),
        AMS,
      ),
    ).toEqual({
      action: 'reschedule',
      nextAt: new Date('2026-12-17T07:00:00Z'),
      rawTimeZone: AMS,
      lastDay: '2026-12-15',
    });

    // Multi-day outage (nextAt was 5 days ago), boots before today's 08:00 -> reschedules to today 08:00
    expect(
      evaluateMorningSchedule(
        {
          enabled: true,
          hour: 8,
          timeZone: AMS,
          nextAt: new Date('2026-12-11T07:00:00Z'),
          lastDay: '2026-12-10',
          lastCheckedAt: new Date('2026-12-10T07:00:00Z'),
        },
        new Date('2026-12-16T06:00:00Z'), // 07:00 CET
        AMS,
      ),
    ).toEqual({
      action: 'reschedule',
      nextAt: new Date('2026-12-16T07:00:00Z'),
      rawTimeZone: AMS,
      lastDay: '2026-12-10',
    });

    // Multi-day outage, boots in today's window -> runs once with a 24h lookback (not 6 days)
    const bootedInWindow = new Date('2026-12-16T07:10:00Z');
    expect(
      evaluateMorningSchedule(
        {
          enabled: true,
          hour: 8,
          timeZone: AMS,
          nextAt: new Date('2026-12-11T07:00:00Z'),
          lastDay: '2026-12-10',
          lastCheckedAt: new Date('2026-12-10T07:00:00Z'),
        },
        bootedInWindow,
        AMS,
      ),
    ).toEqual({
      action: 'run',
      day: '2026-12-16',
      since: new Date(bootedInWindow.getTime() - MORNING_DAY_MS),
      nextAt: new Date('2026-12-17T07:00:00Z'),
      rawTimeZone: AMS,
    });

    // Enabled at 08:30 (nextAt already tomorrow): a timezone change 5 minutes later must not fire today
    expect(
      evaluateMorningSchedule(
        {
          enabled: true,
          hour: 8,
          timeZone: AMS,
          nextAt: new Date('2026-12-17T07:00:00Z'),
          lastDay: null,
          lastCheckedAt: null,
        },
        new Date('2026-12-16T07:35:00Z'),
        'Europe/Berlin',
      ),
    ).toEqual({
      action: 'reschedule',
      nextAt: new Date('2026-12-17T07:00:00Z'),
      rawTimeZone: 'Europe/Berlin',
      lastDay: null,
    });
  });

  it('keeps continuous lookback across 25h DST fall-back days and resets on long gaps', () => {
    const now = new Date('2026-10-25T07:30:00Z'); // 08:30 CET
    const prevDst = new Date('2026-10-24T06:00:00Z'); // 08:00 CEST (25.5h earlier)
    expect(morningLookbackSince(now, prevDst)).toEqual(prevDst);
    expect(morningLookbackSince(now, null)).toEqual(new Date(now.getTime() - MORNING_DAY_MS));
    expect(morningLookbackSince(now, new Date(now.getTime() - 40 * 3_600_000))).toEqual(
      new Date(now.getTime() - MORNING_DAY_MS),
    );
    expect(morningLookbackSince(now, new Date(now.getTime() + 1000))).toEqual(
      new Date(now.getTime() - MORNING_DAY_MS),
    );
  });
});

describe('morning briefing merge and copy', () => {
  const now = new Date('2026-12-16T07:00:00Z');
  const since = new Date('2026-12-15T07:00:00Z');

  it('returns null on quiet days', () => {
    const items = mergeMorningItems([{ id: 'cpr_1', name: 'Demo', favoriteAt: null }], [], [], since, now);
    expect(items).toEqual([]);
    expect(formatMorningBriefing(items, 'en-GB')).toBeNull();
    expect(formatMorningBriefing(items, 'nl-NL')).toBeNull();
  });

  it('deduplicates freshly failed paused cards while keeping older or non-failure decisions', () => {
    const items = mergeMorningItems(
      [
        { id: 'cpr_a', name: 'Billing', favoriteAt: null },
        { id: 'cpr_b', name: 'Demo site', favoriteAt: now },
      ],
      [
        {
          codeProjectId: 'cpr_a',
          landed: 0,
          beta: 0,
          finished: 0,
          failed: 1,
          title: 'Invoice export',
          failedTitle: 'Invoice export',
          failedTitles: ['Invoice export'],
          shippedTitle: null,
        },
        {
          codeProjectId: 'cpr_b',
          landed: 1,
          beta: 0,
          finished: 0,
          failed: 0,
          title: 'The footer lines up.',
          failedTitle: null,
          failedTitles: [],
          shippedTitle: 'The footer lines up.',
        },
      ],
      [
        {
          codeProjectId: 'cpr_a',
          inboxCount: 0,
          inboxTitle: null,
          extra: [
            // Freshly paused failure: already counted in `failed`, should not double-count.
            { title: 'Invoice export', pausedAt: '2026-12-16T04:00:00Z' },
            // Running gate waiting on the owner: should still count.
            { title: 'Approve schema step', pausedAt: null },
          ],
        },
        {
          codeProjectId: 'cpr_b',
          inboxCount: 1,
          inboxTitle: 'Merge PR #42',
          extra: [],
        },
      ],
      since,
      now,
    );

    expect(
      items.map((i) => ({ id: i.codeProjectId, failed: i.failed, landed: i.landed, decisions: i.decisions })),
    ).toEqual([
      { id: 'cpr_a', failed: 1, landed: 0, decisions: 1 },
      { id: 'cpr_b', failed: 0, landed: 1, decisions: 1 },
    ]);

    const en = formatMorningBriefing(items, 'en-GB');
    expect(en).toContain('Billing');
    expect(en).toContain('Invoice export');
    expect(en).toContain('Approve schema step');
    expect(en).toContain('Demo site');
    expect(en).toContain('The footer lines up');
    expect(plainMessageText(en ?? '')).toContain('Merge PR #42');
    const first = items[0];
    if (!first) throw new Error('Expected the failed project');
    const oddName = formatMorningBriefing(
      [
        {
          ...first,
          name: 'Site **test**',
          failedTitle: '[Fix](https://example.com) @Dusty',
        },
      ],
      'en',
    );
    const rendered = parseMessage(oddName ?? '');
    expect(JSON.stringify(rendered)).not.toContain('"type":"link"');
    expect(plainMessageText(oddName ?? '')).toContain('Site **test**');
    // Strips double trailing period on single-item snippets
    expect(en).not.toContain('lines up.”).');

    const nl = formatMorningBriefing(items, 'nl-NL');
    expect(nl).toContain('Dagelijkse projectupdate');
    expect(nl).toContain('mislukt');
    expect(nl).toContain('wijziging geland');
    expect(nl).toContain('beslissing wacht op jou');
  });

  it('caps listed projects and adds a concise overflow line', () => {
    const projects = Array.from({ length: MORNING_MESSAGE_PROJECTS_MAX + 2 }, (_, i) => ({
      id: `cpr_${i}`,
      name: `Project ${i}`,
      favoriteAt: null,
    }));
    const updates = projects.map((p) => ({
      codeProjectId: p.id,
      landed: 2,
      beta: 0,
      finished: 0,
      failed: 0,
      title: 'Change',
      failedTitle: null,
      failedTitles: [],
      shippedTitle: 'Change',
    }));
    const items = mergeMorningItems(projects, updates, [], since, now);
    const en = formatMorningBriefing(items, 'en-GB');
    const nl = formatMorningBriefing(items, 'nl-NL');
    expect(en?.split('\n')).toHaveLength(MORNING_MESSAGE_PROJECTS_MAX + 2);
    expect(en).toContain('2');
    expect(nl).toContain('2');
  });
});
