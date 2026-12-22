/**
 * The safety sensors of the made-up Home box (Home API 2.59): a smoke detector that is fine, a carbon monoxide detector
 * with an empty battery that went quiet, a leak sensor, and a wired input Home doesn't recognise. Nothing goes off by
 * itself; `goOff` sets one off, and a test goes off a moment after it starts, as when someone presses the button.
 */
import {
  HOME_CALLS,
  type HomeCallInput,
  type HomeCallName,
  type HomeRole,
  SAFETY_CALL_SPECS,
  SAFETY_TEST_MINUTES,
  type SafetyAlarmRow,
  type SafetyCallName,
  type SafetyOutput,
  type SafetySensorRow,
  type SafetySensorState,
  type SafetySetupOutput,
} from '@whombat/home-api/v2';
import { SAFETY_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { randomBase32 } from './fakeBoxIds';

export function isSafetyCall(call: HomeCallName): call is SafetyCallName {
  return Object.hasOwn(SAFETY_CALL_SPECS, call);
}

const TEST_PRESSED_MS = 2_000;
const TEST_RINGS_MS = 14_000;
const iso = (ms: number) => new Date(ms).toISOString();
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Everything a sensor row has besides what its setup says. */
type Live = Omit<SafetySensorRow, 'id' | 'name' | 'kind' | 'device'>;

export function createDemoSafety(options: {
  now: () => number;
  people: () => readonly { person: string; role?: HomeRole }[];
  changed?: () => void;
  /** A new home: no detector was added, and none was found. */
  empty?: boolean;
  /** Nobody saved the page yet: Home watches what it recognises itself, and never heard from the leak sensor. */
  fresh?: boolean;
  /** Also an automation that already warns for a leak; only for a page alone, as the made-up homes have no such one. */
  routines?: boolean;
}) {
  const { now } = options;
  const seed = HOME_CALLS['safety.setup'].output.parse(SAFETY_CALL_EXAMPLES['safety.setup'].output);
  const rows = HOME_CALLS.safety.output.parse(SAFETY_CALL_EXAMPLES.safety.output).sensors;
  const start = now();
  const hours = (h: number) => iso(start - h * 3_600_000);
  let setup: SafetySetupOutput = options.empty
    ? { ...seed, revision: 0, sensors: [], found: [], routines: [], to: { admins: true } }
    : {
        ...copy(seed),
        routines: options.routines ? copy(seed.routines) : [],
        ...(options.fresh && { revision: 0, to: { admins: true } }),
      };
  let alarms: SafetyAlarmRow[] = [];
  const live = new Map<string, Live>(
    rows.map((r) => {
      const unheard = options.fresh === true && r.kind === 'water';
      const lost = r.state === 'lost' || unheard;
      return [
        r.id,
        {
          roomName: r.roomName,
          state: lost ? 'lost' : 'ok',
          since: hours(lost ? 6 : 24 * 20),
          heard: unheard ? null : hours(lost ? 31 : 0.2),
          battery: r.battery,
          testedAt: r.testedAt && !options.fresh ? hours(24 * 16) : null,
          testingUntil: null,
          canBeImitated: r.canBeImitated,
        },
      ];
    }),
  );
  /** Tests that run: when the button is “pressed”, and whether it rang. */
  const tests = new Map<string, { at: number; until: number; rang: boolean }>();
  const newLive = (roomName: string | null, canBeImitated: boolean): Live => ({
    roomName,
    canBeImitated,
    state: 'ok',
    since: iso(now()),
    heard: iso(now()),
    battery: 'unknown',
    testedAt: null,
    testingUntil: null,
  });
  const told = () => {
    if ('people' in setup.to) return setup.to.people.length;
    const all = options.people();
    return 'admins' in setup.to ? all.filter((p) => p.role !== 'member').length : all.length;
  };

  function raise(id: string, test: boolean, at = now()) {
    const sensor = setup.sensors.find((s) => s.id === id);
    const l = live.get(id);
    if (!sensor || !l) return;
    live.set(id, { ...l, state: 'active', since: iso(at), heard: iso(at) });
    if (alarms.some((a) => a.sensor === id && a.endedAt === null)) return;
    alarms = [
      {
        id: `sw_${randomBase32()}`,
        sensor: id,
        name: sensor.name,
        kind: sensor.kind,
        roomName: l.roomName,
        startedAt: iso(at),
        endedAt: null,
        answered: null,
        told: test ? 1 : told(),
        test,
      },
      ...alarms,
    ];
  }
  function clear(id: string, state: SafetySensorState = 'ok', at = now()) {
    const l = live.get(id);
    if (l) live.set(id, { ...l, state, since: iso(at), ...(state === 'ok' && { heard: iso(at) }) });
    // A detector that is lost never ends its own warning.
    if (state === 'ok')
      alarms = alarms.map((a) => (a.sensor === id && a.endedAt === null ? { ...a, endedAt: iso(at) } : a));
  }
  function refresh() {
    const at = now();
    for (const [id, t] of tests) {
      if (!t.rang && at >= t.at + TEST_PRESSED_MS) {
        t.rang = true;
        raise(id, true, t.at + TEST_PRESSED_MS);
        const l = live.get(id);
        if (l) live.set(id, { ...l, testedAt: iso(t.at + TEST_PRESSED_MS) });
      }
      if (t.rang && at >= t.at + TEST_RINGS_MS && live.get(id)?.state === 'active')
        clear(id, 'ok', t.at + TEST_RINGS_MS);
      if (at >= t.until) {
        tests.delete(id);
        const l = live.get(id);
        if (l) live.set(id, { ...l, testingUntil: null });
      }
    }
  }

  const status = (role: HomeRole): SafetyOutput => {
    refresh();
    const going = alarms.filter((a) => a.endedAt === null);
    return {
      revision: setup.revision,
      checked: iso(now()),
      sensors: setup.sensors.flatMap((s) => {
        const l = s.id ? live.get(s.id) : undefined;
        return s.id && l ? [{ id: s.id, name: s.name, kind: s.kind, device: s.deviceId, ...l }] : [];
      }),
      alarms: [...going, ...alarms.filter((a) => a.endedAt !== null)].slice(0, 64),
      found: role === 'member' ? 0 : setup.found.length,
      reach: { link: true, people: told(), of: told() },
    };
  };

  function save(input: HomeCallInput<'safety.save'>) {
    const refuse = (why: string, paths: string[] = []) => ({
      status: 'refused',
      why,
      paths,
      revision: setup.revision,
    });
    if (input.revision !== setup.revision) return refuse('stale');
    const going = setup.sensors.filter((s) => s.id && live.get(s.id)?.state === 'active');
    const moved = going.find(
      (s) => JSON.stringify(input.sensors.find((x) => x.id === s.id)) !== JSON.stringify(s),
    );
    if (moved) {
      const at = input.sensors.findIndex((x) => x.id === moved.id);
      return refuse('going_off', at < 0 ? [] : [`sensors.${at}`]);
    }
    if ('people' in input.to) {
      const here = new Set(options.people().map((p) => p.person));
      if (input.to.people.some((p) => !here.has(p))) return refuse('not_on_box', ['to']);
    }
    const unknown = input.sensors.findIndex((s) => s.id && !setup.sensors.some((x) => x.id === s.id));
    if (unknown >= 0) return refuse('unknown_sensor', [`sensors.${unknown}`]);
    const found = [...setup.found];
    const sensors = input.sensors.map((s) => {
      if (s.id) return s;
      const at = found.findIndex((f) => f.valueId === s.valueId);
      const [was] = at < 0 ? [] : found.splice(at, 1);
      const id = `ss_${randomBase32()}`;
      live.set(id, newLive(was?.roomName ?? null, was?.canBeImitated ?? false));
      return { ...s, id };
    });
    // A detector someone removed is one Home still recognises.
    for (const s of setup.sensors)
      if (!sensors.some((x) => x.valueId === s.valueId)) {
        const { deviceId, valueId, name, kind, active, silentAfterS } = s;
        const was = s.id ? live.get(s.id) : undefined;
        found.push({
          ...{ deviceId, valueId, name, kind, active, silentAfterS },
          roomName: was?.roomName ?? null,
          canBeImitated: was?.canBeImitated ?? false,
        });
        if (s.id) live.delete(s.id);
      }
    setup = { ...setup, revision: setup.revision + 1, sensors, found, to: input.to, addNew: input.addNew };
    options.changed?.();
    return { status: 'saved', revision: setup.revision };
  }

  /** The answer of one call; `person` is who asks. */
  function answer(call: SafetyCallName, input: unknown, who: { person: string; role: HomeRole }): unknown {
    refresh();
    switch (call) {
      case 'safety':
        return status(who.role);
      case 'safety.setup':
        return copy(setup);
      case 'safety.save':
        return save(input as HomeCallInput<'safety.save'>);
      case 'safety.answer': {
        const { alarm } = input as HomeCallInput<'safety.answer'>;
        const row = alarms.find((a) => a.id === alarm && a.endedAt === null);
        if (!row) return { status: 'refused', why: 'gone' };
        if (row.answered) return { status: 'refused', why: 'already' };
        const answered = { at: iso(now()), person: who.person };
        alarms = alarms.map((a) => (a.id === alarm ? { ...a, answered } : a));
        options.changed?.();
        return { status: 'done' };
      }
      case 'safety.test': {
        const { sensor, on } = input as HomeCallInput<'safety.test'>;
        const l = live.get(sensor);
        if (!l || !setup.sensors.some((s) => s.id === sensor))
          return { status: 'refused', why: 'unknown_sensor' };
        if (!on) {
          tests.delete(sensor);
          if (l.state === 'active' && alarms.some((a) => a.sensor === sensor && a.test && !a.endedAt))
            clear(sensor);
          live.set(sensor, { ...(live.get(sensor) ?? l), testingUntil: null });
          return { status: 'set', until: null };
        }
        if (l.state === 'active') return { status: 'refused', why: 'going_off' };
        // One that never spoke is there to be tested: that is how Home hears from it.
        if (l.state === 'lost' && l.heard) return { status: 'refused', why: 'lost' };
        const until = now() + SAFETY_TEST_MINUTES * 60_000;
        tests.set(sensor, { at: now(), until, rang: false });
        live.set(sensor, { ...l, testingUntil: iso(until) });
        return { status: 'set', until: iso(until) };
      }
    }
  }

  const idOf = (kind: SafetySensorRow['kind']) => setup.sensors.find((s) => s.kind === kind)?.id ?? null;
  return {
    answer,
    /** A detector of this kind goes off for real. */
    goOff(kind: SafetySensorRow['kind']) {
      const id = idOf(kind);
      if (id) raise(id, false);
      options.changed?.();
    },
    /** It is quiet again, or Home loses it (`lost`), which ends no warning. */
    settle(kind: SafetySensorRow['kind'], state: 'ok' | 'lost' = 'ok') {
      const id = idOf(kind);
      if (id) clear(id, state);
      options.changed?.();
    },
  };
}
