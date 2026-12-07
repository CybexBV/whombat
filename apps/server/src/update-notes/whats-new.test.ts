import { WHATS_NEW_POINT_MAX, WHATS_NEW_POINTS_MAX } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { ChangelogDay } from './changelog';
import { dateIn, pointMatches, queryWords, whatsNewFrom } from './whats-new';

const day = (date: string, points: string[]): ChangelogDay => ({
  day: `day ${date}`,
  date,
  points,
});

const LIST: ChangelogDay[] = [
  day('20261207', ['Pushes now wait while you read the chat.', 'Finance reads bank statements.']),
  day('20261201', ['Channels get their own bell.']),
  day('20261020', ['Café menu shows prices.']),
];

describe('whombat_whats_new', () => {
  it('keeps the days within the window, newest first', () => {
    const out = whatsNewFrom([...LIST].reverse(), { days: 7 }, '20261207');
    expect(out.days.map((d) => d.day)).toEqual(['day 20261207', 'day 20261201']);
    expect(out.cut).toBeUndefined();
    expect(whatsNewFrom(LIST, { days: 1 }, '20261207').days.map((d) => d.day)).toEqual(['day 20261207']);
  });

  it('searches the whole list for every word, case and accents aside', () => {
    expect(queryWords('CAFE menu')).toEqual(['cafe', 'menu']);
    expect(pointMatches('Café menu shows prices.', queryWords('cafe MENU'))).toBe(true);
    const out = whatsNewFrom(LIST, { query: 'cafe menu', days: 1 }, '20261207');
    expect(out.days).toEqual([{ day: 'day 20261020', points: ['Café menu shows prices.'] }]);
    expect(whatsNewFrom(LIST, { query: 'pushes bank' }, '20261207').days).toEqual([]);
  });

  it('says so when nothing matches or nothing is recent', () => {
    expect(whatsNewFrom(LIST, { query: 'dragons' }, '20261207').note).toContain('dragons');
    const quiet = whatsNewFrom(LIST, { days: 3 }, '20261230');
    expect(quiet.days).toEqual([]);
    expect(quiet.note).toContain('day 20261207');
    expect(whatsNewFrom([], {}, '20261207').note).toBeTruthy();
  });

  it('caps the points and their length, and marks the cut', () => {
    const long = 'x'.repeat(WHATS_NEW_POINT_MAX + 50);
    const many = Array.from({ length: WHATS_NEW_POINTS_MAX + 5 }, (_, i) => `point ${i} ${long}`);
    const out = whatsNewFrom([day('20261207', many), day('20261206', ['older'])], {}, '20261207');
    const points = out.days.flatMap((d) => d.points);
    expect(points).toHaveLength(WHATS_NEW_POINTS_MAX);
    expect(points.every((p) => p.length <= WHATS_NEW_POINT_MAX)).toBe(true);
    expect(points[0]?.endsWith('…')).toBe(true);
    expect(out.cut).toBe(true);
    expect(out.days.map((d) => d.day)).toEqual(['day 20261207']);
  });

  it('dates today in the Whombat’s zone', () => {
    const now = new Date('2026-12-07T23:30:00Z');
    expect(dateIn(now, 'UTC')).toBe('20261207');
    expect(dateIn(now, 'Europe/Amsterdam')).toBe('20261208');
    expect(dateIn(now, 'Not/AZone')).toBe('20261207');
  });
});
