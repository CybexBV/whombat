import { describe, expect, it } from 'vitest';
import { PEOPLE } from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  HOME_API,
  HOME_ARRIVAL_MAX_MINUTES,
  HOME_ARRIVAL_MINOR,
  PlacePreferences,
  PresencePlacesInput,
  PresencePlacesOutput,
  readCall,
} from '../src/v2/index.js';

const at = '2026-12-21T15:41:00+01:00';
const school = {
  id: 'pl_0123456789abcdef',
  name: 'School',
  icon: 'school',
  latitude: 52.1,
  longitude: 4.25,
  radiusM: 150,
};
const settings = { sharing: true, history: false, device: false };
const row = { person: PEOPLE.teo.person, place: 'away', since: at, updated: at };
const older = {
  now: at,
  revision: 3,
  canEdit: false,
  places: [school],
  settings,
  source: 'this',
  people: [row],
  visits: [],
};
const output = PresencePlacesOutput.parse({
  ...older,
  settings: { ...settings, arrival: true },
  people: [{ ...row, left: school.id, expected: '2026-12-21T15:50:00+01:00' }],
});
const arrival = { action: 'arrival', at, revision: 3, minutes: 9 };

describe('almost home', () => {
  it('tells an app from 2.51 which place someone left and when they expect to be home', () => {
    expect(HOME_ARRIVAL_MINOR).toBe(51);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_ARRIVAL_MINOR);
    expect(answerForMinor('presence.places', output, HOME_ARRIVAL_MINOR)).toEqual(output);
  });

  it('gives an earlier app exactly what its strict schema reads', () => {
    for (const minor of [49, 50]) expect(answerForMinor('presence.places', output, minor)).toEqual(older);
  });

  it('takes minutes from halfway or null to take them back, and nothing about the route', () => {
    for (const minutes of [1, HOME_ARRIVAL_MAX_MINUTES, null])
      expect(PresencePlacesInput.safeParse({ ...arrival, minutes }).success).toBe(true);
    for (const wrong of [
      { minutes: 0 },
      { minutes: HOME_ARRIVAL_MAX_MINUTES + 1 },
      { minutes: 1.5 },
      { minutes: undefined },
      { left: school.id },
      { point: { latitude: 52, longitude: 4 } },
      { distanceM: 3000 },
    ])
      expect(PresencePlacesInput.safeParse({ ...arrival, ...wrong }).success).toBe(false);
  });

  it('is only for the person themselves, never a linked Whombat, an agent or a screen', () => {
    const minor = HOME_ARRIVAL_MINOR;
    expect(readCall('home_box', 'presence.places', arrival, minor, minor).ok).toBe(true);
    expect(readCall('whombat', 'presence.places', arrival, minor, minor).ok).toBe(false);
    expect(askerRefusal('presence.places', { who: 'person', role: 'member' }, arrival)).toBeNull();
    expect(
      askerRefusal('presence.places', { who: 'agent', role: 'owner', jobs: ['agents'] }, arrival)?.code,
    ).toBe('not_allowed');
    expect(askerRefusal('presence.places', { who: 'screen', jobs: ['screens'] }, arrival)?.code).toBe(
      'not_allowed',
    );
  });

  it('is a choice of its own: an app that doesn’t know it leaves it out', () => {
    expect(PlacePreferences.parse(settings)).toEqual(settings);
    expect(PlacePreferences.parse({ ...settings, arrival: false }).arrival).toBe(false);
  });
});
