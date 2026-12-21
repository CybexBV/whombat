import { APP_SENSOR_FRESH_SECONDS, type AppSensorShared, type PresenceOutput } from '@whombat/home-api/v2';
import { PEOPLE } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type DashPeopleDraft,
  type DashPeopleRead,
  dashPeopleCanShare,
  dashPeopleExpiry,
  dashPeopleNow,
  dashPeopleRead,
  dashPeopleRows,
  dashPeopleSetInput,
} from './dashPeople';

const { mara, teo, ines } = PEOPLE;
const at = '2026-12-21T11:30:00.000Z';
const ms = Date.parse(at);
const iso = (delta: number) => new Date(ms + delta).toISOString();
const expiresAt = iso(15 * 60_000);
const o = { now: new Date(ms), timeZone: 'UTC', locale: 'en' };
const presence: PresenceOutput = {
  sharing: true,
  people: [
    { ...teo, state: 'away', since: at },
    { ...ines, state: 'unknown', since: null },
    { ...mara, state: 'home', since: at },
  ],
};
const level = (percent: number, when = at) => ({
  sensor: 'battery_level' as const,
  percent,
  at: when,
  fresh: true,
});
const charge = (charging: boolean) => ({ sensor: 'battery_charging' as const, charging, at, fresh: true });
const phone = (person: string, ...readings: AppSensorShared['readings']): AppSensorShared => ({
  person,
  name: 'Same name',
  device: 'Phone',
  readings,
});
const rows = (phones: AppSensorShared[] = [], read: DashPeopleRead | null = null, now = ms) =>
  dashPeopleRows(presence, mara.person, phones, read, now, o);

describe('dashboard people', () => {
  it('joins by person, keeping unknown separate from away, zero and not charging', () => {
    const list = rows([
      phone(mara.person, level(0), charge(false)),
      phone(teo.person, { ...level(75), fresh: false }, charge(true)),
      phone(ines.person, level(60, iso(-1_801_000)), { ...charge(false), at: iso(61_000) }),
      phone('somebody else', level(50)),
    ]);
    expect(list.map(({ state, battery, charging }) => [state, battery, charging])).toEqual([
      ['home', 0, false],
      ['away', null, true],
      ['unknown', null, null],
    ]);
    expect(list[0]).toMatchObject({ you: true, name: mara.name, since: at });
    expect(list[1]?.line).toContain('11:30');
    expect(list[2]?.since).toBeNull();
  });

  it('uses the phone with the newest level and never borrows a different charging state', () => {
    const newest = phone(mara.person, level(16, iso(-10_000)));
    const older = phone(mara.person, level(62, iso(-20_000)), charge(true));
    for (const phones of [
      [older, newest],
      [newest, older],
    ]) {
      expect(rows([...phones, phone(mara.person, charge(false))])[0]).toMatchObject({
        battery: 16,
        charging: null,
      });
    }
  });

  it('stops showing a measurement just after its final fresh millisecond', () => {
    const phones = [phone(mara.person, level(62))];
    const end = ms + APP_SENSOR_FRESH_SECONDS * 1000;
    expect(dashPeopleExpiry(null, phones, ms)).toBe(end + 1);
    expect(rows(phones, null, end)[0]?.battery).toBe(62);
    expect(rows(phones, null, end + 1)[0]?.battery).toBeNull();
    expect(dashPeopleExpiry(null, phones, end + 1)).toBeNull();
  });

  it('uses the box clock for expiry and ETA without using either to guess presence', () => {
    const read: DashPeopleRead = {
      startedAt: 200,
      boxMs: ms + 30_000,
      locations: [
        { person: ines.person, at, expiresAt, place: 'Station', etaMinutes: 2 },
        { person: mara.person, at, expiresAt, place: 'Shop', recipients: [teo.person] },
      ],
    };
    const now = dashPeopleNow(read, 60_200, ms + 86_400_000);
    expect(dashPeopleExpiry(read, [], now)).toBe(Date.parse(expiresAt));
    expect(rows([], read, now)[0]?.location?.recipients).toEqual([teo.person]);
    expect(rows([], read, now)[2]).toMatchObject({
      state: 'unknown',
      location: { remainingMinutes: 14, etaRemainingMinutes: 1 },
    });
    expect(rows([], read, now + 30_000)[2]?.location?.etaRemainingMinutes).toBe(0);
    expect(rows([], read, Date.parse(expiresAt)).every((r) => !r.location)).toBe(true);
    expect(
      dashPeopleRows({ ...presence, sharing: false }, mara.person, [], read, now, o).every(
        (r) => !r.location,
      ),
    ).toBe(true);
  });

  it('follows a corrected box clock for new check-ins without extending an existing one', () => {
    const earlier = { now: at, locations: [{ person: teo.person, at, expiresAt, place: 'Office' }] };
    const empty = dashPeopleRead({ now: iso(1_200_000), locations: [] }, 0);
    const fresh = dashPeopleRead(earlier, 1000, empty);
    expect(fresh.boxMs).toBe(ms);
    expect(rows([], fresh, fresh.boxMs)[1]?.location?.remainingMinutes).toBe(15);
    const repeated = dashPeopleRead(earlier, 61_000, fresh);
    expect(repeated.boxMs).toBe(ms + 60_000);
    expect(rows([], repeated, repeated.boxMs)[1]?.location?.remainingMinutes).toBe(14);
  });

  it('keeps the check-in but hides the arrival estimate once presence says home', () => {
    const read = {
      startedAt: 0,
      boxMs: ms,
      locations: [
        { person: mara.person, at, expiresAt, place: 'Office', etaMinutes: 10, recipients: [teo.person] },
        { person: teo.person, at, expiresAt, place: 'Train', etaMinutes: 10 },
      ],
    };
    const [home, away] = rows([], read);
    expect(home?.location).toMatchObject({ place: 'Office', etaRemainingMinutes: null });
    expect(away?.location).toMatchObject({ place: 'Train', etaRemainingMinutes: 10 });
  });

  it('does not disclose an audience on another person’s row or keep a removed recipient', () => {
    const read: DashPeopleRead = {
      startedAt: 0,
      boxMs: ms,
      locations: [{ person: teo.person, at, expiresAt, place: 'Shop', recipients: [ines.person] }],
    };
    expect(rows([], read)[1]?.location).toBeNull();
    expect(
      dashPeopleRows({ sharing: true, people: presence.people.slice(0, 1) }, teo.person, [], read, ms, o)[0]
        ?.location,
    ).toBeNull();
  });
});

describe('checking in', () => {
  const draft: DashPeopleDraft = { recipients: [teo.person], durationMinutes: 15, place: '  Station  ' };
  const point = { latitude: 52.3, longitude: 4.9, accuracyM: 0 };

  it('checks the exact trimmed place or point and rejects invalid input', () => {
    expect(dashPeopleSetInput(draft)).toEqual({ ...draft, action: 'set', place: 'Station' });
    expect(dashPeopleCanShare({ ...draft, place: undefined, point, etaMinutes: 1440 }, rows())).toBe(true);
    for (const invalid of [
      { place: '  ' },
      { place: 'a'.repeat(81) },
      { place: 'two\nlines' },
      { point: { ...point, accuracyM: 100_001 } },
      { etaMinutes: 0 },
      { etaMinutes: 1.5 },
      { recipients: [] },
      { recipients: [teo.person, teo.person] },
    ])
      expect(dashPeopleCanShare({ ...draft, ...invalid }, rows())).toBe(false);
  });

  it('requires the sender and each other recipient on the sharing list', () => {
    expect(dashPeopleCanShare(draft, rows())).toBe(true);
    expect(
      dashPeopleCanShare(
        draft,
        rows().filter((r) => !r.you),
      ),
    ).toBe(false);
    expect(
      dashPeopleCanShare(
        draft,
        rows().filter((r) => r.person !== teo.person),
      ),
    ).toBe(false);
    expect(dashPeopleCanShare({ ...draft, recipients: [mara.person] }, rows())).toBe(false);
  });
});
