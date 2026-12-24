/** Find My's words for a location's age as a time that stays true, and what counts as a newer location. */
import { describe, expect, it } from 'vitest';
import { findMyAge, findMyIsNewer, findMySeen } from './findmy-seen.js';

const MIN = 60;
const HOUR = 3600;

describe('Find My’s words for how old a location is', () => {
  it('are read in the languages Find My is likely to speak', () => {
    for (const [words, minS, withinS] of [
      ['Now', 0, MIN],
      ['Live', 0, MIN],
      ['Nu', 0, MIN],
      ['Jetzt', 0, MIN],
      ['À l’instant', 0, MIN],
      ['5 minutes ago', 5 * MIN, MIN],
      ['5\u00a0min ago', 5 * MIN, MIN],
      ['5 min. ago', 5 * MIN, MIN],
      ['1 minute ago', MIN, MIN],
      ['an hour ago', HOUR, HOUR],
      ['2 hr. ago', 2 * HOUR, HOUR],
      ['12 minuten geleden', 12 * MIN, MIN],
      ['3 uur geleden', 3 * HOUR, HOUR],
      ['vor 5 Minuten', 5 * MIN, MIN],
      ['vor 2 Std.', 2 * HOUR, HOUR],
      ['vor einer Stunde', HOUR, HOUR],
      ['il y a 5 minutes', 5 * MIN, MIN],
      ['il y a une heure', HOUR, HOUR],
      ['hace 5 minutos', 5 * MIN, MIN],
      ['5 minuti fa', 5 * MIN, MIN],
      ['2 days ago', 48 * HOUR, 24 * HOUR],
    ] as const)
      expect(findMyAge(words), words).toEqual({ minS, withinS });
  });

  it('say nothing about an age they don’t name', () => {
    for (const words of ['Yesterday', 'Paused', 'No location found', 'Home', '5,5 km', '', null, undefined])
      expect(findMyAge(words), String(words)).toBeNull();
  });

  it('become a time that no longer moves', () => {
    const at = Date.parse('2026-12-24T14:10:00Z');
    expect(findMySeen('5 minutes ago', at)).toEqual({ at: '2026-12-24T14:05:00.000Z', withinS: MIN });
    expect(findMySeen('Now', at)?.at).toBe('2026-12-24T14:10:00.000Z');
    expect(findMySeen('Paused', at)).toBeNull();
  });
});

describe('a newer location', () => {
  const row = (place: string | null, when: string, address: string | null = null) => ({
    place,
    address,
    when,
  });

  it('is somewhere else, or younger than the one before could be by now', () => {
    expect(findMyIsNewer(row('Home', 'Now'), row('Rietveen', 'Now'), 5000)).toBe(true);
    expect(
      findMyIsNewer(row('Rietveen', 'Now', 'Kerkpad 4'), row('Rietveen', 'Now', 'Havenkade 1'), 5000),
    ).toBe(true);
    expect(findMyIsNewer(row('Home', '5 minutes ago'), row('Home', 'Now'), 5000)).toBe(true);
    expect(findMyIsNewer(row('Home', '1 hour ago'), row('Home', '3 minutes ago'), 5000)).toBe(true);
    expect(findMyIsNewer(row('Home', 'Yesterday'), row('Home', 'Now'), 5000)).toBe(true);
    expect(findMyIsNewer(row('Home', '1 minute ago'), row('Home', 'Now'), 4000)).toBe(true);
  });

  it('is never the same one read again, however often', () => {
    for (const [was, is, after] of [
      ['Now', 'Now', 4000],
      ['Now', 'Now', 600_000],
      ['Now', '1 minute ago', 60_000],
      ['5 minutes ago', '5 minutes ago', 10_000],
      ['5 minutes ago', '5 minutes ago', 600_000],
      ['5 minutes ago', '6 minutes ago', 40_000],
      ['59 minutes ago', '1 hour ago', 60_000],
      ['Now', 'Paused', 4000],
      ['Paused', '5 minutes ago', 4000],
    ] as const)
      expect(findMyIsNewer(row('Home', was), row('Home', is), after), `${was} → ${is}`).toBe(false);
    // A house number Find My adds or leaves out says more or less of the same street; another number is another house.
    const street = (is: string, was = 'Kerkpad, Wilgendam') =>
      findMyIsNewer(row(null, 'Now', was), row(null, 'Now', is), 4000);
    for (const same of ['Kerkpad 4, Wilgendam', 'Kerkpad 12a, Wilgendam', 'Kerkpad 12-14, Wilgendam'])
      expect(street(same), same).toBe(false);
    expect(street('Kerkpad, Wilgendam', 'Kerkpad 4, Wilgendam')).toBe(false);
    expect(street('123 Main St, San Jose, CA', 'Main St, San Jose, CA')).toBe(false);
    // A number that is part of the street's name isn't the house's.
    expect(street('1e Kerkstraat 4, Wilgendam', '1e Kerkstraat, Wilgendam')).toBe(false);
    expect(street('1e Kerkstraat 4, Wilgendam', '2e Kerkstraat 4, Wilgendam')).toBe(true);
    expect(street('Kerkpad 90, Wilgendam', 'Kerkpad 4, Wilgendam')).toBe(true);
    expect(street('Havenkade 4, Wilgendam')).toBe(true);
    expect(street('Kerkpad 4, Rietveen')).toBe(true);
    // A street Find My adds to a row once it is chosen isn't news.
    expect(findMyIsNewer(row('Home', 'Now'), row('Home', 'Now', 'Kerkpad 4, Wilgendam'), 700)).toBe(false);
    // Nor is a location that went.
    expect(findMyIsNewer(row('Home', 'Now'), row(null, 'No location found'), 5000)).toBe(false);
  });
});
