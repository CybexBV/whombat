/**
 * Answers as an asker at an older minor may hear them. The Home box (and Whombat, for what it answers itself) makes
 * each answer at its own minor and passes it through `answerForMinor` with the asker's: a field or a word a newer minor
 * added never reaches an asker below it (`version.ts`). From 1.2 that means an asker at 1.1 still hears `watching`,
 * every source `sends: 'nothing'`, a valve as `climate`, and nothing of control.
 */

import type { HomeCallName, HomeCallOutput } from './calls.js';
import { type DeviceKind, deviceKindFor } from './common.js';
import { HOME_CONTROL_MINOR, homeModeFor } from './control.js';
import type { HomeError } from './errors.js';
import type { DeviceRow, Source, Value } from './model.js';
import type { HomeWidgetView } from './widgets.js';

/** The minor that brought Home Assistant's `not_admin` and `no_knx` problems. */
const HOME_KNX_PROBLEMS_MINOR = 1;

/** A value without what 1.2 added. */
function value11(v: Value): Value {
  const { writable: _w, range: _r, lastSet: _l, ...rest } = v;
  return rest;
}

function row11(row: DeviceRow, minor: number): DeviceRow {
  return {
    ...row,
    kind: deviceKindFor(minor, row.kind),
    main: row.main && value11(row.main),
    more: row.more.map(value11),
  };
}

function source11(source: Source): Source {
  return { ...source, sends: 'nothing' } as Source;
}

/** Kinds counted by kind, with valves counted in with climate. */
function kinds11<K extends { kind: DeviceKind; count: number }>(kinds: readonly K[], minor: number): K[] {
  const out: K[] = [];
  for (const k of kinds) {
    const kind = deviceKindFor(minor, k.kind);
    const same = out.find(
      (o) => o.kind === kind && (o as { maker?: unknown }).maker === (k as { maker?: unknown }).maker,
    );
    if (same) same.count += k.count;
    else out.push({ ...k, kind });
  }
  return out;
}

function widget11(view: HomeWidgetView): HomeWidgetView {
  const { paused: _p, ...rest } = view;
  switch (rest.view) {
    case 'room': {
      const { setpoint: _s, ...room } = rest;
      return {
        ...room,
        lights: { ...room.lights, rows: room.lights.rows.map(({ controls: _c, ...r }) => r) },
      };
    }
    case 'climate': {
      const { setpoint: _s, ...climate } = rest;
      return climate;
    }
    case 'lights':
      return {
        ...rest,
        rows: rest.rows.map((r) => {
          if (r.row !== 'light') return r;
          const { controls: _c, ...light } = r;
          return light;
        }),
      };
    case 'blinds':
      return {
        ...rest,
        rows: rest.rows.map((r) => {
          if (r.row !== 'blind') return r;
          const { controls: _c, ...blind } = r;
          return blind;
        }),
      };
    case 'door': {
      const { controls: _c, ...door } = rest;
      return door;
    }
    case 'ventilation':
      return { ...rest, attention: rest.attention.map(value11) };
    default:
      return rest;
  }
}

type Downgrade = { [N in HomeCallName]?: (output: HomeCallOutput<N>, minor: number) => HomeCallOutput<N> };

const DOWNGRADE: Downgrade = {
  'box.status': (o, minor) => (o.paired ? { ...o, mode: homeModeFor(minor, o.mode) } : o),
  'pair.prove': (o, minor) => ({ ...o, mode: homeModeFor(minor, o.mode) }),
  overview: (o, minor) => {
    const { pause: _p, ...rest } = o;
    return {
      ...rest,
      mode: homeModeFor(minor, o.mode),
      noRoom: { ...o.noRoom, kinds: kinds11(o.noRoom.kinds, minor) },
    };
  },
  room: (o, minor) => ({
    ...o,
    groups: o.groups.map((g) => ({ ...g, devices: g.devices.map((d) => row11(d, minor)) })),
  }),
  devices: (o, minor) => ({ ...o, rows: o.rows.map((d) => row11(d, minor)) }),
  device: (o, minor) => ({
    ...o,
    device: row11(o.device, minor),
    values: o.values.map(value11),
    source: source11(o.source),
  }),
  energy: (o) => ({ ...o, victron: o.victron && { ...o.victron, values: o.victron.values.map(value11) } }),
  widget: (o) => widget11(o),
  'shadow.week': (o) => (o.verdict === 'superseded' ? { ...o, verdict: 'not_started' } : o),
  'import.preview': (o, minor) => ({
    ...o,
    makers: o.makers.map((m) => ({ ...m, kinds: kinds11(m.kinds, minor) })),
  }),
};

/** An answer's output as an asker at `minor` may hear it. Unchanged for an asker at 1.2 or later. */
export function answerForMinor<N extends HomeCallName>(
  call: N,
  output: HomeCallOutput<N>,
  minor: number,
): HomeCallOutput<N> {
  if (minor >= HOME_CONTROL_MINOR) return output;
  const down = DOWNGRADE[call] as ((o: HomeCallOutput<N>, minor: number) => HomeCallOutput<N>) | undefined;
  return down ? down(output, minor) : output;
}

/**
 * An error as an asker at `minor` may hear it: below 1.2, an `unreachable` names no device; below 1.1, Home
 * Assistant's `not_admin` and `no_knx` are `refused`, the problems such an asker knows.
 */
export function errorForMinor(error: HomeError, minor: number): HomeError {
  if (minor >= HOME_CONTROL_MINOR) return error;
  if (error.code === 'unreachable') return { code: 'unreachable', since: error.since };
  if (
    minor < HOME_KNX_PROBLEMS_MINOR &&
    error.code === 'home_assistant' &&
    (error.problem === 'not_admin' || error.problem === 'no_knx')
  ) {
    return { code: 'home_assistant', problem: 'refused' };
  }
  return error;
}
