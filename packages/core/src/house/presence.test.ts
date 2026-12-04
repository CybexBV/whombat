import { describe, expect, it } from 'vitest';
import { HousePresenceSetBody } from '../contracts/house.js';
import type { HousePresenceSnapshotEntry, HouseViewer } from '../domain/house.js';
import {
  decidePresenceFromFix,
  defaultPresenceHysteresisM,
  effectivePresenceStatus,
  formatPresenceStatus,
  HOUSE_PRESENCE_STALE_MS,
  haversineDistanceMeters,
  projectMyPresence,
  projectPeoplePresence,
} from './presence.js';

// Example coordinates (Amsterdam area, synthetic spot for unit tests).
const SPOT = { lat: 52.3676, lon: 4.9041, radiusM: 150 };
/** Moves `northM` metres north from `SPOT.lat` (1° latitude ≈ 111,195 m). */
function offsetNorth(northM: number) {
  return { lat: SPOT.lat + northM / 111_195, lon: SPOT.lon };
}

describe('House presence geofence decision', () => {
  it('computes Haversine distance and default hysteresis band', () => {
    expect(haversineDistanceMeters(SPOT, SPOT)).toBe(0);
    const d100 = haversineDistanceMeters(SPOT, offsetNorth(100));
    expect(d100).toBeGreaterThan(99);
    expect(d100).toBeLessThan(101);

    expect(defaultPresenceHysteresisM(50)).toBe(20);
    expect(defaultPresenceHysteresisM(150)).toBe(30);
    expect(defaultPresenceHysteresisM(1000)).toBe(100);
  });

  it('uses outward hysteresis so edge jitter does not flip Home and Away', () => {
    // 1. First fix well inside -> Home.
    const first = decidePresenceFromFix({
      spot: SPOT,
      fix: { ...offsetNorth(40), accuracyM: 15 },
      current: null,
    });
    expect(first.state).toBe('home');
    expect(first.changed).toBe(true);
    expect(first.enterRadiusM).toBe(150);
    expect(first.exitRadiusM).toBe(180);

    // 2. Drift into the hysteresis band (165 m, between 150 and 180) -> stays Home.
    const jitterOut = decidePresenceFromFix({
      spot: SPOT,
      fix: { ...offsetNorth(165), accuracyM: 10 },
      current: 'home',
    });
    expect(jitterOut.state).toBe('home');
    expect(jitterOut.changed).toBe(false);
    expect(jitterOut.ignoredReason).toBe('in_band');

    // 3. Move cleanly past exit radius (200 m with 15 m accuracy -> 200 - 15 = 185 >= 150) -> Away.
    const left = decidePresenceFromFix({
      spot: SPOT,
      fix: { ...offsetNorth(200), accuracyM: 15 },
      current: 'home',
    });
    expect(left.state).toBe('away');
    expect(left.changed).toBe(true);

    // 4. Drift back into the band (165 m) while Away -> stays Away.
    const jitterIn = decidePresenceFromFix({
      spot: SPOT,
      fix: { ...offsetNorth(165), accuracyM: 10 },
      current: 'away',
    });
    expect(jitterIn.state).toBe('away');
    expect(jitterIn.changed).toBe(false);
    expect(jitterIn.ignoredReason).toBe('in_band');

    // 5. Return clearly inside enter radius (120 m with 20 m accuracy -> 140 <= 180) -> Home.
    const returned = decidePresenceFromFix({
      spot: SPOT,
      fix: { ...offsetNorth(120), accuracyM: 20 },
      current: 'away',
    });
    expect(returned.state).toBe('home');
    expect(returned.changed).toBe(true);
  });

  it('ignores coarse fixes near the edge but accepts far-away cell fixes', () => {
    const coarseNearExit = decidePresenceFromFix({
      spot: SPOT,
      fix: { ...offsetNorth(190), accuracyM: 80 },
      current: 'home',
    });
    expect(coarseNearExit.state).toBe('home');
    expect(coarseNearExit.changed).toBe(false);
    expect(coarseNearExit.ignoredReason).toBe('low_accuracy');

    const coarseNearEnter = decidePresenceFromFix({
      spot: SPOT,
      fix: { ...offsetNorth(130), accuracyM: 90 },
      current: 'away',
    });
    expect(coarseNearEnter.state).toBe('away');
    expect(coarseNearEnter.changed).toBe(false);
    expect(coarseNearEnter.ignoredReason).toBe('low_accuracy');

    const farAwayCell = decidePresenceFromFix({
      spot: SPOT,
      fix: { ...offsetNorth(1200), accuracyM: 400 },
      current: 'home',
    });
    expect(farAwayCell.state).toBe('away');
    expect(farAwayCell.changed).toBe(true);

    const invalid = decidePresenceFromFix({
      spot: SPOT,
      fix: { lat: 95, lon: 4.9 },
      current: 'home',
    });
    expect(invalid.state).toBe('home');
    expect(invalid.changed).toBe(false);
    expect(invalid.ignoredReason).toBe('invalid_fix');
  });
});

describe('House presence status, projection, contract and copy', () => {
  const NOW = Date.parse('2026-12-03T20:00:00.000Z');
  const recent = new Date(NOW - 30 * 60_000).toISOString();
  const stale = new Date(NOW - HOUSE_PRESENCE_STALE_MS - 1_000).toISOString();

  const entries: HousePresenceSnapshotEntry[] = [
    {
      principalId: 'prc_owner',
      name: 'Alex',
      shortName: 'Alex',
      sharing: true,
      reportedState: 'home',
      reportedAt: recent,
      stateChangedAt: recent,
      backgroundAllowed: true,
    },
    {
      principalId: 'prc_stale',
      name: 'Sam',
      shortName: 'Sam',
      sharing: true,
      reportedState: 'away',
      reportedAt: stale,
      stateChangedAt: stale,
      backgroundAllowed: true,
    },
    {
      principalId: 'prc_nobg',
      name: 'Robin',
      shortName: 'Robin',
      sharing: true,
      reportedState: 'home',
      reportedAt: recent,
      stateChangedAt: recent,
      backgroundAllowed: false,
    },
    {
      principalId: 'prc_private',
      name: 'Mina',
      shortName: 'Mina',
      sharing: false,
      reportedState: 'home',
      reportedAt: recent,
      stateChangedAt: recent,
      backgroundAllowed: true,
    },
  ];

  it('derives Home, Away, Unknown (12h stale / background denied / no report) and Not sharing', () => {
    const [alex, sam, noor, kai] = entries;
    if (!alex || !sam || !noor || !kai) throw new Error('Expected 4 presence entries');
    expect(effectivePresenceStatus(alex, NOW)).toEqual({ status: 'home', unknownReason: null });
    expect(effectivePresenceStatus(sam, NOW)).toEqual({ status: 'unknown', unknownReason: 'stale' });
    expect(effectivePresenceStatus(noor, NOW)).toEqual({
      status: 'unknown',
      unknownReason: 'background_denied',
    });
    expect(effectivePresenceStatus(kai, NOW)).toEqual({
      status: 'not_sharing',
      unknownReason: null,
    });
    expect(
      effectivePresenceStatus(
        { sharing: true, reportedState: null, reportedAt: null, backgroundAllowed: true },
        NOW,
      ),
    ).toEqual({ status: 'unknown', unknownReason: 'no_report' });

    expect(projectMyPresence(null, NOW)).toMatchObject({ sharing: false, status: 'not_sharing' });
  });

  it('shows People to viewers with see, hides from viewers without see and always from room screens', () => {
    const owner: HouseViewer = { role: 'owner' };
    const memberSee: HouseViewer = {
      role: 'member',
      permissions: { see: true, use: false, doors: false, cameras: false, alerts: false, technical: false },
    };
    const memberNoSee: HouseViewer = {
      role: 'member',
      permissions: { see: false, use: false, doors: false, cameras: false, alerts: false, technical: false },
    };

    const forOwner = projectPeoplePresence(entries, owner, { now: NOW });
    expect(forOwner?.map((p) => [p.principalId, p.status])).toEqual([
      ['prc_owner', 'home'],
      ['prc_stale', 'unknown'],
      ['prc_nobg', 'unknown'],
      ['prc_private', 'not_sharing'],
    ]);
    // Not sharing never exposes timestamps.
    expect(forOwner?.find((p) => p.principalId === 'prc_private')?.seenAt).toBeNull();
    expect(forOwner?.find((p) => p.principalId === 'prc_private')?.since).toBeNull();

    expect(projectPeoplePresence(entries, memberSee, { now: NOW })?.length).toBe(4);
    expect(projectPeoplePresence(entries, memberNoSee, { now: NOW })).toBeNull();
    expect(projectPeoplePresence(entries, owner, { now: NOW, roomScreen: true })).toBeNull();
    expect(projectPeoplePresence(entries, { role: 'owner', roomScreen: true }, { now: NOW })).toBeNull();
    expect(projectPeoplePresence(entries, { ...memberSee, roomScreen: true }, { now: NOW })).toBeNull();
  });

  it('strictly refuses coordinates in HousePresenceSetBody and renders EN/NL labels', () => {
    expect(HousePresenceSetBody.safeParse({ sharing: true }).success).toBe(true);
    expect(HousePresenceSetBody.safeParse({ state: 'home', seenAt: recent }).success).toBe(true);
    expect(HousePresenceSetBody.safeParse({ state: 'home' }).success).toBe(false);
    expect(HousePresenceSetBody.safeParse({}).success).toBe(false);
    expect(
      HousePresenceSetBody.safeParse({ state: 'home', seenAt: recent, lat: 52.3676, lon: 4.9041 }).success,
    ).toBe(false);
    expect(HousePresenceSetBody.safeParse({ sharing: true, coords: { lat: 1, lon: 2 } }).success).toBe(false);

    expect(formatPresenceStatus('home', 'en')).toBe('Home');
    expect(formatPresenceStatus('home', 'nl')).toBe('Thuis');
    expect(formatPresenceStatus('away', 'nl')).toBe('Weg');
    expect(formatPresenceStatus('unknown', 'nl')).toBe('Onbekend');
    expect(formatPresenceStatus('not_sharing', 'en')).toBe('Not sharing where they are');
    expect(formatPresenceStatus('not_sharing', 'nl')).not.toBe(formatPresenceStatus('not_sharing', 'en'));
  });
});
