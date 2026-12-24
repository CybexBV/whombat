/** Following someone in words: what the view says of its picture, that it is old, and why it ended, in both languages. */
import {
  FIND_MY_FOLLOW_ENDS,
  FIND_MY_FOLLOW_STALE_MS,
  type FindMyFollowEnd,
  findMySeen,
  type HostFindMyFollow,
} from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { type FindMyFollowInput, findMyFollowView } from './findmy-follow';

const NOW = Date.parse('2026-12-24T14:02:40Z');
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const following = (more: Partial<HostFindMyFollow> = {}): HostFindMyFollow => ({
  server: 'studio',
  asOf: at(0),
  state: 'following',
  person: { id: 'db6613615969', name: 'Noor Visser' },
  startedAt: at(30_000),
  until: at(-270_000),
  more: true,
  row: {
    place: 'Wilgendam',
    address: 'Kerkpad 8, Wilgendam',
    when: 'Now',
    seen: findMySeen('Now', NOW - 5000),
    at: at(5000),
  },
  map: { n: 3, at: at(5000) },
  news: { count: 2, at: at(12_000), everyS: 15 },
  end: null,
  ...more,
});

const ended = (
  code: FindMyFollowEnd,
  more: Partial<HostFindMyFollow> = {},
  end: Partial<NonNullable<HostFindMyFollow['end']>> = {},
): HostFindMyFollow =>
  following({
    state: 'ended',
    row: null,
    map: null,
    more: false,
    end: { code, at: at(0), problem: null, again: null, ...end },
    ...more,
  });

const view = (state: HostFindMyFollow | undefined, more: Partial<FindMyFollowInput> = {}) =>
  findMyFollowView({
    name: 'Noor Visser',
    server: 'studio',
    state,
    last: null,
    answeredAt: NOW,
    now: NOW,
    lost: false,
    mode: 'locked',
    timeZone: 'Europe/Amsterdam',
    ...more,
  });

describe('following someone, in words', () => {
  it('says it opens Find My until there is a picture', () => {
    expect(view(undefined)).toMatchObject({ kind: 'opening', where: null, old: false });
    expect(view(undefined).map).toContain('studio');
    expect(view(following({ state: 'opening', row: null, map: null })).kind).toBe('opening');
  });

  it('says where, how long ago Find My saw them, and when its map was looked at; never that it is live', () => {
    const v = view(following());
    expect(v).toMatchObject({
      kind: 'following',
      title: 'Following Noor Visser',
      where: 'Kerkpad 8, Wilgendam · seen just now',
      old: false,
      more: [],
      canGoOn: false,
    });
    expect(v.map).toContain('15:02:35');
    expect(v.map).toContain('15:07');
    for (const locale of ['en', 'nl'])
      expect(JSON.stringify(view(following(), { locale }))).not.toMatch(/\blive\b/i);
  });

  it('says that Find My had nothing newer for a minute, however new the picture is', () => {
    const still = following({ news: { count: 1, at: at(95_000), everyS: null } });
    expect(view(still).more).toEqual(['Nothing newer in Find My since 15:01:05.']);
    // Nothing at all since it began.
    const never = following({ startedAt: at(120_000), news: { count: 0, at: null, everyS: null } });
    expect(view(never).more[0]).toContain('15:00:40');
  });

  it('turns the picture down once it is old, by the box’s clock and not the phone’s', () => {
    // The phone's clock is an hour ahead: that makes nothing old.
    const ahead = NOW + 3_600_000;
    expect(view(following(), { answeredAt: ahead, now: ahead }).old).toBe(false);
    const later = view(following(), { answeredAt: ahead, now: ahead + FIND_MY_FOLLOW_STALE_MS });
    expect(later.old).toBe(true);
    expect(later.map).toContain('15:02:35');
    expect(later.map).not.toContain('Stops at');
    // The box doesn't answer: said at once.
    expect(view(following(), { lost: true })).toMatchObject({ old: true });
    expect(view(following(), { lost: true }).map).toContain('doesn’t answer');
  });

  it('offers to go on in the last minute, unless there is no more time to give', () => {
    const until = at(-45_000);
    expect(view(following({ until })).canGoOn).toBe(true);
    expect(view(following({ until, more: false })).canGoOn).toBe(false);
    expect(view(following()).canGoOn).toBe(false);
  });

  it('keeps what it showed last once it ended, says why and what Find My had', () => {
    const last = following();
    const v = view(ended('time', { news: { count: 14, at: at(9000), everyS: 21.4 } }), { last });
    expect(v).toMatchObject({ kind: 'ended', title: 'Stopped following Noor Visser', old: true });
    expect(v.where).toContain('Kerkpad 8');
    expect(v.map).toContain('15:02:35');
    expect(v.more[1]).toMatch(/14 times.*21 seconds/);
    expect(view(ended('time', { news: { count: 0, at: null, everyS: null } }), { last }).more[1]).toContain(
      'nothing newer',
    );
    // It never got to look: nothing to count.
    expect(view(ended('in_use'), { last: null }).more).toHaveLength(1);
  });

  it('has a sentence of its own for every way it ends, in both languages', () => {
    for (const locale of ['en', 'nl']) {
      const said = FIND_MY_FOLLOW_ENDS.map((code) => {
        const [why] = view(
          ended(
            code,
            { person: { id: 'ec426f0b76f2', name: 'Ruben Visser' } },
            { again: at(-120_000), problem: code === 'failed' ? { code: 'timeout' } : null },
          ),
          { locale },
        ).more;
        expect(why, `${locale} ${code}`).toBeTruthy();
        expect(why, `${locale} ${code}`).not.toMatch(/[{}]/);
        return why;
      });
      expect(new Set(said).size).toBe(FIND_MY_FOLLOW_ENDS.length);
    }
    expect(
      view(ended('switched', { person: { id: 'ec426f0b76f2', name: 'Ruben Visser' } })).more[0],
    ).toContain('Ruben Visser');
    expect(view(ended('resting', {}, { again: at(-120_000) })).more[0]).toContain('15:04');
    // The box restarted, or the view was away too long to be told why.
    expect(view(following({ state: 'none', person: null, row: null, map: null })).more[0]).toContain(
      'isn’t following',
    );
  });

  it('offers Show exactly where only a locked Mac is in the way', () => {
    const locked = view(ended('locked'), { mode: 'unlocked' });
    expect(locked.offerExact).toBe(true);
    expect(locked.more[0]).toContain('settings');
    // The Mac locked while it was followed.
    expect(view(ended('locked'), { last: following() }).offerExact).toBe(false);
    expect(view(ended('in_use')).offerExact).toBe(false);
  });
});
