import { describe, expect, it } from 'vitest';
import {
  createGeofenceEngine,
  type GeofenceRegion,
  parseGeofenceRegionId,
  readGeofenceTargets,
  writeGeofenceTargets,
} from './geofence';
import { type GeofenceTrip, tripAfter, tripAwayM, tripDue, tripHalfwayM } from './geofenceTrip';

const MIN = 60_000;
const BOX = 'hb_lindenlane';
const HOME = { id: 'home', latitude: 52.37, longitude: 4.9, radiusM: 150 };
const SCHOOL = 'pl_1234567890abcdef';
const GYM = 'pl_fedcba0987654321';
const north = (m: number) => ({ latitude: HOME.latitude + m / 111_195, longitude: HOME.longitude });
const T0 = Date.parse('2026-12-21T15:32:00+01:00');

/** A phone that goes places: the circles fire as the phone's own geofencing would, also for ones it was just given. */
function phone({ schoolM = 6_000, arrival = true }: { schoolM?: number; arrival?: boolean } = {}) {
  let file: string | null = null;
  let watched: GeofenceRegion[] = [];
  let at = 0;
  let accuracyM: number | null = 20;
  let clock = T0 - 6 * 60 * MIN;
  let fixes = 0;
  let online = true;
  let shows = arrival;
  let arrivalOutcome: 'sent' | 'off' | 'failed' = 'sent';
  const reports: string[] = [];
  const arrivals: (number | null)[] = [];
  const inside = new Map<string, boolean>();
  const fresh: { id: string; crossing: 'enter' | 'exit' }[] = [];
  const plan = {
    revision: 1,
    person: 'elise',
    joined: '2026-01-10',
    circles: [
      HOME,
      { id: SCHOOL, ...north(schoolM), radiusM: 150 },
      { id: GYM, ...north(-3_000), radiusM: 100 },
    ],
    arrival,
  };
  const start = () =>
    createGeofenceEngine({
      now: () => clock,
      store: {
        read: async () => readGeofenceTargets(file),
        write: async (next) => {
          file = writeGeofenceTargets(next);
        },
      },
      os: {
        watch: async (regions) => {
          watched = regions;
          inside.clear();
          // Both phones report where they stand for every circle they are given.
          for (const r of regions) {
            const here = Math.abs(at - metres(r)) <= r.radius;
            inside.set(r.identifier, here);
            fresh.push({ id: r.identifier, crossing: here ? 'enter' : 'exit' });
          }
        },
        fix: async () => {
          fixes++;
          return { ...north(at), accuracyM };
        },
      },
      send: async () => 'sent',
      sendPlace: async (_box, _places, match) => {
        if (!online) return 'failed';
        reports.push(match.place);
        return { arrival: shows };
      },
      sendArrival: async (_box, _places, minutes) => {
        if (!online) return 'failed';
        if (arrivalOutcome === 'sent') arrivals.push(minutes);
        return arrivalOutcome;
      },
    });
  let engine = start();
  const metres = (r: GeofenceRegion) => Math.round((r.latitude - HOME.latitude) * 111_195);
  const settle = async () => {
    for (let i = 0; fresh.length > 0; i++) {
      if (i > 60) throw new Error('The phone keeps registering its circles');
      const event = fresh.shift();
      if (event) await engine.crossing(event.id, event.crossing);
    }
  };
  return {
    reports,
    arrivals,
    fixes: () => fixes,
    file: () => file ?? '',
    places: async () => (await engine.targets())[0]?.places,
    rings: () => watched.filter((r) => parseGeofenceRegionId(r.identifier)?.box.startsWith('trip:')),
    async on() {
      at = schoolM;
      await engine.startPlaces(BOX, plan);
      await settle();
      clock = T0;
    },
    renew: async (over: Partial<typeof plan> = {}) => {
      await engine.startPlaces(BOX, { ...plan, ...over });
      await settle();
    },
    /** Travels there in so many minutes, a few metres at a time. */
    async go(to: number, minutes: number) {
      const steps = Math.max(1, Math.round(Math.abs(to - at) / 25));
      const [from, began] = [at, clock];
      for (let i = 1; i <= steps; i++) {
        at = from + ((to - from) * i) / steps;
        clock = Math.round(began + (minutes * MIN * i) / steps);
        for (const r of [...watched]) {
          // A phone waits until it is clearly over the edge.
          const was = inside.get(r.identifier) === true;
          const here = Math.abs(at - metres(r)) <= r.radius + (was ? 40 : -40);
          if (was === here) continue;
          inside.set(r.identifier, here);
          await engine.crossing(r.identifier, here ? 'enter' : 'exit');
          await settle();
        }
      }
    },
    wait: (minutes: number) => {
      clock += minutes * MIN;
    },
    open: async () => {
      await engine.flush();
      await settle();
    },
    /** The phone ended the app and starts it again for the next crossing. */
    async restart() {
      engine = start();
      await engine.rearm();
      await settle();
    },
    accuracy: (m: number | null) => {
      accuracyM = m;
    },
    online: (v: boolean) => {
      online = v;
    },
    shows: (v: boolean) => {
      shows = v;
    },
    answerArrival: (v: typeof arrivalOutcome) => {
      arrivalOutcome = v;
    },
  };
}

describe('almost home', () => {
  it('gives a time once halfway from a saved place, and nothing before that', async () => {
    const w = phone();
    await w.on();
    expect(w.reports).toEqual([SCHOOL]);
    expect(w.rings()).toEqual([]);

    await w.go(3_500, 9);
    expect(w.reports).toEqual([SCHOOL, 'away']);
    expect(w.arrivals).toEqual([]);
    expect(w.rings()).toMatchObject([{ notifyOnEnter: true, notifyOnExit: false }]);

    await w.go(2_800, 2.5);
    expect(w.arrivals).toHaveLength(1);
    // The first half took about ten minutes, so the rest does too.
    expect(w.arrivals[0]).toBeGreaterThanOrEqual(9);
    expect(w.arrivals[0]).toBeLessThanOrEqual(11);
    expect(w.rings()).toMatchObject([{ notifyOnEnter: false, notifyOnExit: true }]);

    await w.go(0, 9);
    expect(w.reports).toEqual([SCHOOL, 'away', 'home']);
    expect(w.arrivals).toHaveLength(1);
    expect(w.rings()).toEqual([]);
    expect((await w.places())?.trip).toBeUndefined();
    expect((await w.places())?.usual?.[SCHOOL]).toHaveLength(1);
  });

  it('keeps how far the trip began and its times, never a position', async () => {
    const w = phone();
    await w.on();
    await w.go(2_000, 14);
    const saved = JSON.parse(w.file()).targets[0].places;
    expect(Object.keys(saved.trip).sort()).toEqual([
      'distanceM',
      'expected',
      'from',
      'halfAt',
      'leftAt',
      'told',
    ]);
    expect(w.file()).not.toContain(String(north(2_000).latitude));
  });

  it('is home when the phone says they came in, also with a position too rough to tell by itself', async () => {
    const w = phone();
    await w.on();
    await w.go(1_000, 15);
    w.accuracy(90);
    await w.go(100, 3);
    expect(w.reports).toEqual([SCHOOL, 'away', 'home']);

    const lost = phone();
    await lost.on();
    await lost.go(1_000, 15);
    lost.accuracy(600);
    await lost.go(100, 3);
    expect(lost.reports).toEqual([SCHOOL, 'away']);
  });

  it('takes one position per real crossing, not one for each circle the phone repeats', async () => {
    const w = phone();
    await w.on();
    const before = w.fixes();
    await w.go(0, 20);
    // Leaving, halfway and home, and at most one more after each time the ring changed.
    expect(w.fixes() - before).toBeLessThanOrEqual(6);
  });

  it('works when the phone starts the app anew for every crossing', async () => {
    const w = phone();
    await w.on();
    await w.go(5_000, 3);
    await w.restart();
    await w.go(2_000, 9);
    expect(w.arrivals).toHaveLength(1);
    await w.restart();
    await w.go(0, 6);
    expect(w.reports.at(-1)).toBe('home');
    expect(w.arrivals).toHaveLength(1);
  });

  it('learns the way: after three trips it says how long the rest usually takes', async () => {
    const w = phone();
    await w.on();
    for (let i = 0; i < 3; i++) {
      await w.go(2_800, 11);
      await w.go(0, 16);
      await w.go(6_000, 30);
    }
    w.arrivals.length = 0;
    await w.go(2_800, 11);
    // It would have said about ten.
    expect(w.arrivals[0]).toBeGreaterThanOrEqual(15);
    // This time by car: half the usual time or less is another way of travelling.
    await w.go(0, 20);
    await w.go(6_000, 30);
    w.arrivals.length = 0;
    await w.go(2_800, 4);
    expect(w.arrivals[0]).toBeLessThanOrEqual(4);
  });

  it('takes the time back when they turn around', async () => {
    const w = phone();
    await w.on();
    await w.go(2_800, 11);
    await w.go(5_000, 8);
    expect(w.arrivals.at(-1)).toBeNull();
    expect(w.arrivals).toHaveLength(2);
    expect((await w.places())?.trip).toBeUndefined();
    expect(w.rings()).toEqual([]);
  });

  it('says no time after a long stop on the way or on a short walk', async () => {
    const stopped = phone();
    await stopped.on();
    await stopped.go(4_000, 7);
    stopped.wait(70);
    await stopped.go(0, 10);
    expect(stopped.arrivals).toEqual([]);
    expect(stopped.reports).toEqual([SCHOOL, 'away', 'home']);

    const near = phone({ schoolM: 1_200 });
    await near.on();
    await near.go(0, 14);
    expect(near.arrivals).toEqual([]);
  });

  it('goes with another saved place on the way, and starts again from there', async () => {
    const w = phone({ schoolM: -6_000 });
    await w.on();
    await w.go(-3_000, 9);
    expect(w.reports).toEqual([SCHOOL, 'away', GYM]);
    expect((await w.places())?.trip).toBeUndefined();
    await w.go(-2_000, 3);
    expect((await w.places())?.trip?.from).toBe(GYM);
  });

  it('follows no trip while the person doesn’t show it, and stops when they turn it off elsewhere', async () => {
    const off = phone({ arrival: false });
    await off.on();
    await off.go(0, 20);
    expect(off.reports).toEqual([SCHOOL, 'away', 'home']);
    expect(off.arrivals).toEqual([]);
    expect(off.file()).not.toContain('trip');

    const w = phone();
    await w.on();
    w.shows(false);
    await w.go(4_000, 7);
    expect((await w.places())?.arrival).toBeUndefined();
    expect(w.file()).not.toContain('distanceM');
    expect(w.rings()).toEqual([]);

    const refused = phone();
    await refused.on();
    refused.answerArrival('off');
    await refused.go(2_800, 11);
    expect(refused.arrivals).toEqual([]);
    expect((await refused.places())?.trip).toBeUndefined();
  });

  it('starts when turned on elsewhere, from the next report the Home box takes', async () => {
    const w = phone({ arrival: false });
    w.shows(true);
    await w.on();
    await w.go(2_800, 11);
    expect(w.arrivals).toHaveLength(1);
  });

  it('sends the time later when the Home box couldn’t be reached, as long as it is still to come', async () => {
    const w = phone();
    await w.on();
    await w.go(4_000, 7);
    w.online(false);
    await w.go(2_800, 4);
    expect(w.arrivals).toEqual([]);
    w.online(true);
    w.wait(4);
    await w.open();
    expect(w.arrivals).toHaveLength(1);
    expect(w.arrivals[0]).toBeLessThanOrEqual(7);

    const late = phone();
    await late.on();
    await late.go(4_000, 7);
    late.online(false);
    await late.go(2_800, 4);
    late.online(true);
    late.wait(40);
    await late.open();
    expect(late.arrivals).toEqual([]);
  });

  it('keeps the trip through a renewed plan, and drops it when home itself moved', async () => {
    const w = phone();
    await w.on();
    await w.go(2_800, 11);
    await w.renew();
    // A Home box that restarted has forgotten it.
    expect(w.arrivals).toHaveLength(2);
    await w.renew({ revision: 2, circles: [{ ...HOME, radiusM: 500 }] });
    expect((await w.places())?.trip).toBeUndefined();
  });

  it('reads a file from before this, and one that has a trip', () => {
    const places = {
      revision: 1,
      person: 'elise',
      joined: '2026-01-10',
      circles: [HOME],
      seen: { place: 'home', at: 1 },
      sent: null,
    };
    const target = { box: BOX, centre: north(0), radiusM: 150, seen: null, sent: null };
    expect(readGeofenceTargets(writeGeofenceTargets([{ ...target, places }]))[0]?.places).toEqual(places);
    const trip = { from: SCHOOL, leftAt: 1, distanceM: 6_000 };
    expect(
      readGeofenceTargets(
        writeGeofenceTargets([{ ...target, places: { ...places, arrival: true, trip } }]),
      )[0]?.places?.trip,
    ).toEqual(trip);
  });
});

describe('one position on a trip', () => {
  const home = { radiusM: 150 };
  const trip: GeofenceTrip = { from: SCHOOL, leftAt: T0, distanceM: 12_150 };
  const see = (over: Partial<Parameters<typeof tripAfter>[1]>) => ({
    before: 'away',
    place: 'away',
    distanceM: 6_000,
    accuracyM: 20,
    home,
    now: T0 + 15 * MIN,
    ...over,
  });
  it('puts halfway between where it began and the edge of home', () => {
    expect(tripHalfwayM(trip, home)).toBe(6_150);
    expect(tripAwayM(trip, home)).toBeGreaterThan(6_150);
  });
  it('needs a position good enough for the ring, not for the circle at home', () => {
    expect(tripAfter({ trip }, see({ accuracyM: 900, place: null })).trip?.halfAt).toBeDefined();
    expect(tripAfter({ trip }, see({ accuracyM: 3_000, place: null })).trip?.halfAt).toBeUndefined();
  });
  it('ends when they go the other way, or after three hours', () => {
    expect(tripAfter({ trip }, see({ distanceM: 25_000 })).trip).toBeUndefined();
    expect(tripAfter({ trip }, see({ distanceM: 9_000 })).trip).toEqual(trip);
    expect(tripAfter({ trip }, see({ now: T0 + 181 * MIN })).trip).toBeUndefined();
  });
  it('never says they’ll be home faster than anyone can travel, or much later than it can know', () => {
    const quick = tripAfter({ trip }, see({ now: T0 + 1_000 })).trip;
    expect((quick?.expected ?? 0) - (T0 + 1_000)).toBeGreaterThan(2.5 * MIN);
    const usual = { [SCHOOL]: [200 * MIN, 200 * MIN, 200 * MIN] };
    expect(tripAfter({ trip, usual }, see({ now: T0 + 170 * MIN })).trip?.expected).toBeUndefined();
  });
  it('rounds the wait up and never says a time that has passed', () => {
    const half = { ...trip, halfAt: T0, expected: T0 + 90_000 };
    expect(tripDue(half, T0)).toEqual({ minutes: 2 });
    expect(tripDue(half, T0 + 90_000)).toBeNull();
    expect(tripDue({ ...half, told: true }, T0)).toBeNull();
    expect(tripDue({ ...half, told: true, off: true }, T0)).toEqual({ minutes: null });
  });
});
