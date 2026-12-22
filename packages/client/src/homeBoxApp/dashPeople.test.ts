import {
  APP_SENSOR_FRESH_SECONDS,
  type AppSensorShared,
  type PresenceOutput,
  type PresencePlacesOutput,
} from '@whombat/home-api/v2';
import { PEOPLE } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { dashPeopleExpiry, dashPeopleNow, dashPeopleRows } from './dashPeople';
import { peopleCard, peopleCardName, peopleStatus, peopleTripProgress } from './dashPeopleCard';

const { mara, teo, ines } = PEOPLE;
const at = '2026-12-21T11:30:00.000Z';
const ms = Date.parse(at);
const iso = (delta: number) => new Date(ms + delta).toISOString();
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
const rows = (phones: AppSensorShared[] = [], places: PresencePlacesOutput | null = null, now = ms) =>
  dashPeopleRows(presence, mara.person, phones, places, now, o);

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

  it('counts on from the Home box’s clock, whatever this device thinks', () => {
    expect(dashPeopleNow({ boxMs: ms, startedAt: 200 }, 60_200, 0)).toBe(ms + 60_000);
    expect(dashPeopleNow({ boxMs: ms, startedAt: 200 }, 100, 0)).toBe(ms);
    expect(dashPeopleNow(null, 60_200, 5)).toBe(5);
  });
});

const place = (id: string, name: string, icon: 'school' | 'gym' | 'home') => ({
  id,
  name,
  icon,
  latitude: 52,
  longitude: 5,
  radiusM: 150,
});
const HOME = place('home', 'Home', 'home');
const SCHOOL = place('pl_0123456789abcdef', 'School', 'school');
const at2 = (minutes: number) => iso(minutes * 60_000);
const placed = (...people: PresencePlacesOutput['people']): PresencePlacesOutput => ({
  now: at,
  revision: 1,
  canEdit: false,
  places: [HOME, SCHOOL],
  settings: { sharing: true, history: false, device: false, arrival: true },
  source: 'none',
  people,
  visits: [],
});
const teoAt = (over: Partial<PresencePlacesOutput['people'][number]>, now = ms) =>
  rows([], placed({ person: teo.person, place: 'away', since: at, ...over }), now).find(
    (r) => r.person === teo.person,
  );

describe('where people are', () => {
  it('shows a saved place, where someone just left, and from halfway about when they’ll be home', () => {
    expect(teoAt({ place: SCHOOL.id })).toMatchObject({ place: SCHOOL, placeSince: at });
    const left = teoAt({ left: SCHOOL.id });
    expect(left).toMatchObject({ left: SCHOOL, leftAt: at });
    expect(left?.place).toBeUndefined();
    const near = teoAt({ left: SCHOOL.id, expected: at2(9) });
    expect(near?.expected).toBe(at2(9));
  });

  it('keeps the time ten minutes past, then says only that they’re away', () => {
    const trip = { left: SCHOOL.id, expected: at2(9) };
    expect(teoAt(trip, ms + 18 * 60_000)?.expected).toBe(at2(9));
    const lapsed = teoAt(trip, ms + 19 * 60_000);
    expect(lapsed?.expected).toBeUndefined();
    expect(lapsed?.left).toBeUndefined();
    const places = placed({ person: teo.person, place: 'away', since: at, ...trip });
    expect(dashPeopleExpiry(places, [], ms)).toBe(ms + 19 * 60_000);
    expect(dashPeopleExpiry(places, [], ms + 19 * 60_000)).toBeNull();
  });

  it('ends the trip once they’re home or somewhere else, and never guesses for an unknown', () => {
    const trip = { left: SCHOOL.id, expected: at2(9) };
    expect(teoAt({ ...trip, place: SCHOOL.id })?.expected).toBeUndefined();
    const all = rows(
      [],
      placed(
        { person: mara.person, place: 'away', since: at, ...trip },
        { person: ines.person, place: 'away', since: at, ...trip },
      ),
    );
    expect(all.every((r) => !r.expected && !r.left)).toBe(true);
  });
});

describe('what the card says', () => {
  const say = (row: Parameters<typeof peopleStatus>[0] | undefined, locale = 'en') =>
    row && peopleStatus(row, { ...o, locale });
  it('puts each state in a few words, with the time apart', () => {
    expect(say(teoAt({ place: SCHOOL.id }))).toMatchObject({
      kind: 'place',
      icon: 'school',
      text: 'School',
      when: { before: 'since', time: '11:30' },
      line: 'School since 11:30',
    });
    expect(say(teoAt({ left: SCHOOL.id }))).toMatchObject({
      kind: 'left',
      text: 'Left School',
      line: 'Left School at 11:30',
    });
    const near = teoAt({ left: SCHOOL.id, expected: at2(9) });
    expect(say(near)).toMatchObject({
      kind: 'arriving',
      when: { before: 'about', time: '11:39' },
      line: 'Almost home, about 11:39',
    });
    expect(say(near, 'nl')?.line).toBe('Bijna thuis, rond 11:39');
    expect(say(teoAt({}))).toMatchObject({ kind: 'away', line: 'Away since 11:30' });
    const [home, , unknown] = rows();
    expect(say(home)?.line).toBe('Home since 11:30');
    expect(say(unknown)).toMatchObject({ kind: 'unknown', when: null, line: 'No recent update' });
  });

  it('moves from halfway towards home and never says they arrived', () => {
    const near = teoAt({ left: SCHOOL.id, expected: at2(20) });
    if (!near) throw new Error('Missing');
    expect(peopleTripProgress(near, ms + 2 * 60_000)).toBe(0.5);
    expect(peopleTripProgress(near, ms + 15 * 60_000)).toBe(0.75);
    expect(peopleTripProgress(near, ms + 25 * 60_000)).toBe(0.95);
    expect(peopleTripProgress({ ...near, expected: undefined }, ms)).toBeNull();
  });

  const row = (name: string, state: 'home' | 'away' | 'unknown', over = {}) => ({
    ...(rows()[0] as ReturnType<typeof rows>[number]),
    person: name,
    name,
    you: false,
    state,
    ...over,
  });
  it('answers who’s home first, then who is on the way', () => {
    const you = row('Sam Vale', 'away', { you: true });
    const card = (list: ReturnType<typeof row>[], locale = 'en') => peopleCard(list, { ...o, locale });
    const near = row('Elise', 'away', { expected: at2(9) });
    expect(
      card([you, row('Marit', 'unknown'), row('Teo', 'away'), near, row('Carla', 'home')]),
    ).toMatchObject({
      title: 'Carla is home',
      sub: 'Elise is almost home',
      home: [{ name: 'Carla' }],
      out: [{ name: 'Elise' }, { name: 'Teo' }, { name: 'Marit' }, { you: true }],
    });
    expect(card([row('Carla', 'home'), you])).toMatchObject({ title: 'Carla is home', sub: '1 out' });
    const home = { ...you, state: 'home' as const };
    expect(card([home])?.title).toBe('You’re home');
    expect(card([row('Carla', 'home'), home])).toMatchObject({ title: 'You and Carla are home', sub: null });
    expect(card([home, row('A', 'home'), row('B', 'home'), row('C', 'home')])?.title).toBe(
      'You, A and 2 others are home',
    );
    expect(card([row('Carla', 'home'), home], 'nl')?.title).toBe('Jij en Carla zijn thuis');
  });

  it('keeps a title of the person’s own, and drops one that only says what the card is', () => {
    expect(peopleCardName('The Okafors')).toBe('The Okafors');
    for (const said of ['Who’s home', "who's home?", 'Wie is er thuis', 'People & locations', ' ', null])
      expect(peopleCardName(said)).toBeNull();
  });

  it('names who is out rather than saying the house is empty: some people may not share', () => {
    const card = peopleCard([row('Carla', 'away'), row('Elise', 'away')], o);
    expect(card).toMatchObject({ title: 'Carla and Elise are out', sub: null });
    expect(peopleCard([row('Carla', 'unknown')], o)?.title).toBe('No recent update');
    expect(peopleCard([], o)).toBeNull();
  });
});
