import { describe, expect, it } from 'vitest';
import {
  type DashNoticeInput,
  dashNoticeHiddenText,
  dashNoticeHide,
  dashNoticeKept,
  dashNoticeRows,
  readDashNoticeHidden,
} from './dashNotice';

const now = new Date('2026-12-22T14:40:00Z');
const o = { locale: 'en', timeZone: 'UTC', now };
const calm: DashNoticeInput = {
  pause: { paused: false, since: null, by: null },
  me: 'Mara',
  mayResume: true,
  joins: 0,
  health: { notResponding: 0, batteryLow: 0 },
  hidden: {},
};
const paused = { paused: true, since: '2026-12-22T14:10:00Z', by: 'Mara' };
const rows = (input: Partial<DashNoticeInput>, locale = 'en') =>
  dashNoticeRows({ ...calm, ...input }, { ...o, locale });
const ids = (input: Partial<DashNoticeInput>) => rows(input).map((r) => r.id);

describe('what a dashboard says needs someone', () => {
  it('says nothing while all is well, or while the Home box doesn’t tell', () => {
    expect(rows({})).toEqual([]);
    expect(rows({ pause: undefined, health: undefined })).toEqual([]);
  });

  it('says control is paused, by whom and since when, with Settings only for who may end it', () => {
    const [mine] = rows({ pause: paused });
    expect(mine).toMatchObject({ id: 'paused', to: 'control', hide: null });
    expect(mine?.line).toMatch(/^You .*14:10/);
    const [theirs] = rows({ pause: paused, me: 'Teo', mayResume: false });
    expect(theirs?.to).toBeNull();
    expect(theirs?.line).toContain('Mara');
    // A home that only reads during a move is paused too, in the same words.
    const [reads] = rows({ pause: { ...paused, by: null, reason: 'shadow' } });
    expect(reads?.title).toBe(mine?.title);
    expect(reads?.line).not.toContain('{');
  });

  it('counts who waits to join, and what is broken, in both languages', () => {
    expect(rows({ joins: 1 })[0]).toMatchObject({ id: 'joins', to: 'people', hide: null });
    expect(rows({ joins: 2 })[0]?.title).toContain('2');
    const health = { notResponding: 5, batteryLow: 1 };
    const broken = rows({ health });
    expect(broken.map((r) => [r.id, r.to])).toEqual([
      ['devices', 'rooms'],
      ['batteries', 'rooms'],
    ]);
    expect(broken[0]?.title).toBe('5 devices don’t respond');
    expect(broken[0]?.hide).toContain('5 devices don’t respond');
    expect(rows({ health }, 'nl')[0]?.title).toBe('5 apparaten reageren niet');
  });

  it('keeps to three rows, the most pressing first', () => {
    const health = { notResponding: 5, batteryLow: 2 };
    expect(ids({ pause: paused, joins: 1, health })).toEqual(['paused', 'joins', 'devices']);
    expect(ids({ joins: 1, health })).toEqual(['joins', 'devices', 'batteries']);
    const stale = { why: 'Can’t reach Linden Lane now.', at: null, retry: true };
    expect(ids({ stale, pause: paused, joins: 1, health })).toEqual(['stale', 'paused', 'joins']);
  });

  it('says from when an old page is, and that it is older when that isn’t known', () => {
    const stale = { why: 'Can’t reach Linden Lane now.', at: '2026-12-22T14:20:00Z', retry: true };
    expect(rows({ stale })[0]).toMatchObject({
      title: stale.why,
      line: 'As of 14:20',
      to: 'retry',
      hide: null,
    });
    expect(rows({ stale })[0]?.spoken).toMatch(/14:20.*Try again/);
    expect(rows({ stale: { ...stale, at: null, retry: false } })[0]).toMatchObject({ to: null });
    expect(rows({ stale: { ...stale, at: null } })[0]?.line).not.toContain('As of');
  });
});

describe('hiding what stays broken', () => {
  const health = { notResponding: 5, batteryLow: 2 };

  it('hides one row until its number goes up', () => {
    const hidden = dashNoticeHide({}, 'devices', health);
    expect(ids({ health, hidden })).toEqual(['batteries']);
    expect(ids({ health: { ...health, notResponding: 6 }, hidden })).toEqual(['devices', 'batteries']);
  });

  it('comes down with the number, so the next broken device shows', () => {
    const hidden = { devices: 5, batteries: 2 };
    expect(dashNoticeKept(hidden, health)).toBe(hidden);
    const fewer = dashNoticeKept(hidden, { notResponding: 1, batteryLow: 0 });
    expect(fewer).toEqual({ devices: 1 });
    expect(ids({ health: { notResponding: 2, batteryLow: 1 }, hidden: fewer })).toEqual([
      'devices',
      'batteries',
    ]);
  });

  it('shows no broken row before it knows what is hidden, and always the others', () => {
    expect(ids({ health, hidden: null, pause: paused, joins: 1 })).toEqual(['paused', 'joins']);
  });

  it('keeps only the numbers, and reads anything else as nothing hidden', () => {
    expect(readDashNoticeHidden(dashNoticeHiddenText({ devices: 5 }))).toEqual({ devices: 5 });
    for (const text of [null, '', '{', 'null', '7', '{"devices":"5"}', '{"devices":-1,"x":3}'])
      expect(readDashNoticeHidden(text)).toEqual({});
  });
});
