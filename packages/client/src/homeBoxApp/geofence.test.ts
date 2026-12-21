import { PresenceReportInput } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  createGeofenceEngine,
  GEOFENCE_HOMES_MAX,
  GEOFENCE_RENEW_AFTER_MS,
  type GeofenceRegion,
  type GeofenceTarget,
  geofenceCrossing,
  geofenceDue,
  geofenceFromFix,
  geofenceOuterRadiusM,
  geofenceRadius,
  geofenceRegionId,
  geofenceRegions,
  geofenceSee,
  parseGeofenceRegionId,
  readGeofenceTargets,
  writeGeofenceTargets,
} from './geofence';

const CENTRE = { latitude: 52.37, longitude: 4.9 };
const BOX = 'hb_lindenlane';
const target = (over: Partial<GeofenceTarget> = {}): GeofenceTarget => ({
  box: BOX,
  centre: CENTRE,
  radiusM: 150,
  seen: null,
  sent: null,
  ...over,
});
/** About `m` metres north of the centre. */
const north = (m: number) => ({ latitude: CENTRE.latitude + m / 111_195, longitude: CENTRE.longitude });

describe('the circles', () => {
  it('keeps the radius within 100 m and 1 km, about 150 m by default', () => {
    expect(geofenceRadius(undefined)).toBe(150);
    expect(geofenceRadius(Number.NaN)).toBe(150);
    expect(geofenceRadius(20)).toBe(100);
    expect(geofenceRadius(5_000)).toBe(1_000);
    expect(geofenceRadius(249.6)).toBe(250);
  });

  it('watches an inner circle for arrivals and a wider outer one for departures', () => {
    const [inner, outer] = geofenceRegions([target()]) as [GeofenceRegion, GeofenceRegion];
    expect(inner).toMatchObject({ radius: 150, notifyOnEnter: true, notifyOnExit: false });
    expect(outer).toMatchObject({
      radius: geofenceOuterRadiusM(150),
      notifyOnEnter: false,
      notifyOnExit: true,
    });
    expect(outer.radius).toBeGreaterThan(inner.radius);
    expect(parseGeofenceRegionId(inner.identifier)).toEqual({ ring: 'inner', box: BOX });
    expect(parseGeofenceRegionId('someone.else')).toBeNull();
  });

  it('watches at most eight homes', () => {
    const many = Array.from({ length: 12 }, (_, i) => target({ box: `hb_${i}` }));
    expect(geofenceRegions(many)).toHaveLength(GEOFENCE_HOMES_MAX * 2);
  });
});

describe('what a crossing or a fix means', () => {
  it('is home on entering the inner circle and away on leaving the outer one; the margin decides nothing', () => {
    expect(geofenceCrossing('inner', 'enter')).toBe('home');
    expect(geofenceCrossing('outer', 'exit')).toBe('away');
    expect(geofenceCrossing('inner', 'exit')).toBeNull();
    expect(geofenceCrossing('outer', 'enter')).toBeNull();
  });

  it('reads a fix only when it clearly falls inside or outside, accuracy and all', () => {
    expect(geofenceFromFix(target(), { ...north(50), accuracyM: 30 })).toBe('home');
    expect(geofenceFromFix(target(), { ...north(600), accuracyM: 50 })).toBe('away');
    // In the margin, or too rough to tell.
    expect(geofenceFromFix(target(), { ...north(180), accuracyM: 10 })).toBeNull();
    expect(geofenceFromFix(target(), { ...north(50), accuracyM: 500 })).toBeNull();
  });
});

describe('when a report goes out', () => {
  it('sends only home or away, by geofence, and nothing else', () => {
    const due = geofenceDue(target({ seen: { state: 'away', at: 1 } }), 2);
    expect(due).toEqual({ at: 'away', via: 'geofence' });
    // The Home box's own strict schema takes it as it is.
    expect(PresenceReportInput.parse(due)).toEqual(due);
  });

  it('sends each change once, and again only when the Home box’s report gets old', () => {
    const sent = target({ seen: { state: 'home', at: 1_000 }, sent: { state: 'home', at: 1_000 } });
    expect(geofenceDue(sent, 2_000)).toBeNull();
    expect(geofenceDue(sent, 1_000 + GEOFENCE_RENEW_AFTER_MS)).toEqual({ at: 'home', via: 'geofence' });
  });

  it('sends nothing for a crossing undone before it went out', () => {
    let t = target({ seen: { state: 'home', at: 1 }, sent: { state: 'home', at: 1 } });
    t = geofenceSee(t, 'away', 10);
    t = geofenceSee(t, 'home', 20);
    expect(geofenceDue(t, 30)).toBeNull();
  });

  it('keeps when a state was first seen, and ignores an older sighting that arrives late', () => {
    const t = geofenceSee(target(), 'home', 100);
    expect(geofenceSee(t, 'home', 200).seen).toEqual({ state: 'home', at: 100 });
    expect(geofenceSee(t, 'away', 50)).toBe(t);
  });
});

describe('the engine', () => {
  const world = (send: (report: PresenceReportInput) => 'sent' | 'not_sharing' | 'failed') => {
    let file: string | null = null;
    let watched: GeofenceRegion[] = [];
    const sent: PresenceReportInput[] = [];
    let now = 1_000;
    let fix = { ...north(40), accuracyM: 20 };
    const engine = createGeofenceEngine({
      store: {
        read: async () => readGeofenceTargets(file),
        write: async (targets) => {
          file = writeGeofenceTargets(targets);
        },
      },
      os: {
        watch: async (regions) => {
          watched = regions;
        },
        fix: async () => fix,
      },
      send: async (_box, report) => {
        const r = send(report);
        if (r === 'sent') sent.push(report);
        return r;
      },
      now: () => now,
    });
    return {
      engine,
      sent,
      watched: () => watched,
      tick: (ms: number) => {
        now += ms;
      },
      setFix: (f: typeof fix) => {
        fix = f;
      },
    };
  };

  it('looks once on turning on, then reports each real crossing', async () => {
    const w = world(() => 'sent');
    await w.engine.start(BOX, CENTRE);
    expect(w.sent).toEqual([{ at: 'home', via: 'geofence' }]);
    expect(w.watched()).toHaveLength(2);
    // Leaving the inner circle only (the margin): nothing.
    await w.engine.crossing(geofenceRegionId('inner', BOX), 'exit');
    expect(w.sent).toHaveLength(1);
    w.tick(60_000);
    await w.engine.crossing(geofenceRegionId('outer', BOX), 'exit');
    expect(w.sent.at(-1)).toEqual({ at: 'away', via: 'geofence' });
    // The same departure reported twice sends once.
    await w.engine.crossing(geofenceRegionId('outer', BOX), 'exit');
    expect(w.sent).toHaveLength(2);
  });

  it('keeps a report it couldn’t send and sends it at the next chance', async () => {
    let up = false;
    const w = world(() => (up ? 'sent' : 'failed'));
    w.setFix({ ...north(180), accuracyM: 10 });
    await w.engine.start(BOX, CENTRE);
    await w.engine.crossing(geofenceRegionId('inner', BOX), 'enter');
    expect(w.sent).toEqual([]);
    up = true;
    await w.engine.flush();
    expect(w.sent).toEqual([{ at: 'home', via: 'geofence' }]);
  });

  it('stops watching a home where the person doesn’t share any more', async () => {
    const w = world(() => 'not_sharing');
    await w.engine.start(BOX, CENTRE);
    expect(await w.engine.targets()).toEqual([]);
    expect(w.watched()).toEqual([]);
  });

  it('forgets a home when turned off, and ignores a crossing for one it doesn’t watch', async () => {
    const w = world(() => 'sent');
    await w.engine.start(BOX, CENTRE, 250);
    expect((await w.engine.targets())[0]?.radiusM).toBe(250);
    await w.engine.stop(BOX);
    expect(w.watched()).toEqual([]);
    await w.engine.crossing(geofenceRegionId('outer', BOX), 'exit');
    expect(w.sent).toHaveLength(1);
  });
});

describe('the saved list', () => {
  it('reads back what it wrote and nothing it can’t trust', () => {
    const t = target({ seen: { state: 'home', at: 5 } });
    expect(readGeofenceTargets(writeGeofenceTargets([t]))).toEqual([t]);
    expect(readGeofenceTargets('not json')).toEqual([]);
    expect(readGeofenceTargets(JSON.stringify({ v: 1, targets: [{ box: 'x' }] }))).toEqual([]);
  });
});

describe('matching saved places on a phone', () => {
  const HOME = { id: 'home', ...CENTRE, radiusM: 150 };
  const OFFICE = {
    id: 'pl_1234567890abcdef',
    ...north(1500),
    radiusM: 100,
    name: 'Private name',
    icon: 'office',
  };
  const plan = { revision: 1, person: 'resident', joined: '2026-01-10', circles: [OFFICE, HOME] };
  function phone() {
    let file: string | null = null;
    let watched: GeofenceRegion[] = [];
    const reports: string[] = [];
    let fix: { latitude: number; longitude: number; accuracyM: number | null } | null = {
      ...north(5),
      accuracyM: 5,
    };
    let now = 1000;
    let outcome: 'sent' | 'not_sharing' | 'failed' = 'sent';
    const engine = createGeofenceEngine({
      now: () => now,
      store: {
        read: async () => readGeofenceTargets(file),
        write: async (next) => {
          file = writeGeofenceTargets(next);
        },
      },
      os: {
        watch: async (r) => {
          watched = r;
        },
        fix: async () => fix,
      },
      send: async () => {
        reports.push('legacy');
        return 'sent';
      },
      sendPlace: async (_box, _plan, match) => {
        reports.push(match.place);
        return outcome;
      },
    });
    return {
      engine,
      reports,
      file: () => file,
      watched: () => watched,
      fix: (metres: number, accuracyM: number | null = 10) => {
        fix = { ...north(metres), accuracyM };
      },
      disconnect: () => {
        outcome = 'failed';
      },
      revoke: () => {
        outcome = 'not_sharing';
      },
      stale: () => {
        now += GEOFENCE_RENEW_AFTER_MS;
        fix = null;
      },
    };
  }
  it('uses the true fix for crossings and suppresses duplicate, marginal and inaccurate matches', async () => {
    const w = phone();
    await w.engine.startPlaces(BOX, plan);
    expect(w.reports).toEqual(['home']);
    expect(w.watched()).toHaveLength(4);
    expect(w.file()).not.toContain('Private name');
    expect(w.file()).not.toContain(String(north(5).latitude));
    const office = w.watched()[2]?.identifier ?? '';
    for (const [m, a] of [
      [180, 5],
      [1500, null],
      [1500, 300],
      [1410, 15],
    ] as const) {
      w.fix(m, a);
      await w.engine.crossing(office, 'enter');
    }
    expect(w.reports).toEqual(['home']);
    w.fix(1510);
    await w.engine.crossing(office, 'enter');
    await w.engine.crossing(office, 'enter');
    w.fix(1630);
    await w.engine.flush();
    expect(w.reports).toEqual(['home', OFFICE.id]);
    w.fix(1750);
    await w.engine.flush();
    expect(w.reports.at(-1)).toBe('away');
    w.stale();
    await w.engine.flush();
    expect(w.reports).toHaveLength(3);
  });
  it('never retries stale observations or sends after the phone loses its role', async () => {
    const w = phone();
    w.disconnect();
    await w.engine.startPlaces(BOX, plan);
    w.stale();
    await w.engine.flush();
    expect(w.reports).toHaveLength(1);
    w.fix(1500);
    w.revoke();
    await w.engine.flush();
    expect(w.watched()).toEqual([]);
    expect(await w.engine.targets()).toEqual([]);
  });
  it('reserves regions per home, checks overflow on a fix, and ignores events after pause', async () => {
    const w = phone();
    const others = Array.from({ length: 10 }, (_, i) => ({
      ...HOME,
      id: `pl_${String(i).padStart(16, '0')}`,
    }));
    await w.engine.startPlaces(BOX, { ...plan, circles: [HOME, ...others, OFFICE] });
    await w.engine.start('second', CENTRE);
    expect(w.watched()).toHaveLength(20);
    expect(w.watched()[2]?.identifier).toBe(geofenceRegionId('inner', 'second'));
    expect(await w.engine.overflow(BOX)).toBe(3);
    w.fix(1500);
    await w.engine.flush(BOX);
    expect(w.reports.at(-1)).toBe(OFFICE.id);
    const old = w.watched()[0]?.identifier ?? '';
    await w.engine.stop(BOX);
    w.fix(5);
    await w.engine.crossing(old, 'enter');
    expect(w.reports.at(-1)).toBe(OFFICE.id);
  });
});
