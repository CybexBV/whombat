/**
 * What can be changed on a Victron system through its GX (docs/decisions/victron.md): typed controls with their own
 * words and limits, and any other register the GX lets Modbus write, minus the ones Whombat never writes. Every write is
 * read back; a value that hasn't shown yet is said as such, never as done.
 *
 * Whombat never takes the system over: the setpoints and switches that Victron's “external control” (ESS mode 3) uses
 * stay untouched, a system under external control keeps its ESS settings, and nothing writes the GX's resets,
 * restores or schedules.
 */
import { ConnectionArgumentError } from '../connections/request';
import { GX_UNIT, victronKind } from './devices';
import { rawOf, registersFor, type VictronRegister, VictronValueError, wordsFor } from './map';
import { readRegisters, readValues, type VictronValue } from './read';
import type { GxDevices } from './scan';
import { type ModbusLink, VictronError, writeAndCheck } from './session';

export const CONTROL_IDS = [
  'mode',
  'input_limit',
  'ess_mode',
  'minimum_soc',
  'grid_setpoint',
  'max_charge_current',
  'max_discharge_power',
  'max_feed_in',
  'feed_in_dc',
  'feed_in_ac',
  'dynamic_ess',
  'relay',
  'generator',
  'generator_autostart',
  'ev_charging',
  'ev_mode',
  'ev_current',
] as const;

export type ControlId = (typeof CONTROL_IDS)[number];
export type ControlValue = string | number | boolean;

/** A control as it is now on this system. */
export interface Control {
  control: ControlId;
  unit: number;
  service: string;
  /** The device's name, or the GX's part (“ESS”, “Relay 1”). */
  device: string;
  /** The AC input or relay (1, 2) where a device has more. */
  which?: number;
  path: string;
  /** Now, in the control's words (`off`, 16 for amps, true); null when the GX didn't say. */
  value: ControlValue | null;
  /** A coded control's values. */
  values?: string[];
  min?: number;
  max?: number;
  step?: number;
  unit_label?: string;
  /** A limit that takes `none` for no limit. */
  none?: boolean;
  /** Why it can't be changed now (external control), or absent. */
  locked?: string;
}

/** Inverter and charger modes by service: the words Whombat uses and the GX's numbers. */
export const MODES: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  vebus: { on: 3, off: 4, charger_only: 1, inverter_only: 2 },
  multi: { on: 3, off: 4, charger_only: 1, inverter_only: 2 },
  inverter: { on: 2, off: 4, eco: 5 },
  charger: { on: 1, off: 0 },
  solarcharger: { on: 1, off: 4 },
  alternator: { on: 1, off: 4 },
  dcdc: { on: 1, off: 4 },
  battery: { on: 3, standby: 252 },
};

/** The words of a mode number (an inverter that says 3 is on too). */
function modeWord(service: string, raw: number): string | null {
  const table = MODES[service] ?? {};
  const hit = Object.entries(table).find(([, n]) => n === raw)?.[0];
  if (hit) return hit;
  return service === 'inverter' && raw === 3 ? 'on' : null;
}

/** ESS on the GX: the BatteryLife state's numbers as Victron's own screens write and read them. */
const ESS_WRITE = { optimized_batterylife: 1, optimized: 10, keep_charged: 9 } as const;
function essWord(raw: number): string {
  if (raw >= 1 && raw <= 8) return 'optimized_batterylife';
  if (raw === 9) return 'keep_charged';
  return 'optimized';
}
/** ESS on a Multi RS or an inverter/charger system: its own setting. */
const DEVICE_ESS: Readonly<Record<string, number>> = {
  optimized_batterylife: 0,
  optimized: 1,
  keep_charged: 2,
};
const EXTERNAL = 'external_control';
const lowerFirst = (s: string) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

export const RELAY_GENERATOR_TEXT =
  'Relay 1 starts the generator on this system: use the generator control instead.';

export const MODE_WORDS: Readonly<Record<string, string>> = {
  on: 'On',
  off: 'Off',
  charger_only: 'Charger only',
  inverter_only: 'Inverter only',
  eco: 'Eco',
  standby: 'Standby',
};

export const ESS_WORDS: Readonly<Record<string, string>> = {
  optimized_batterylife: 'Optimized with BatteryLife',
  optimized: 'Optimized',
  keep_charged: 'Keep batteries charged',
  external_control: 'External control',
};

export const EV_MODE_WORDS: Readonly<Record<string, string>> = {
  manual: 'Manual',
  auto: 'Auto',
  scheduled: 'Scheduled',
};

/** “2.5 kW”, “850 W”, “16 A”. */
export function amountWords(n: number, unit: string): string {
  if (unit === 'W' && Math.abs(n) >= 1000) return `${(Math.round(n / 100) / 10).toString()} kW`;
  const rounded = Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10;
  return `${rounded} ${unit}`;
}

/** A control's value in the page's words: “Charger only”, “16 A”, “No limit”, “On”. */
export function controlValueWords(
  c: Pick<Control, 'control' | 'unit_label'>,
  v: ControlValue | null,
): string {
  if (v === null) return 'Not known';
  switch (c.control) {
    case 'mode':
      return MODE_WORDS[String(v)] ?? String(v);
    case 'ess_mode':
      return ESS_WORDS[String(v)] ?? String(v);
    case 'ev_mode':
      return EV_MODE_WORDS[String(v)] ?? String(v);
    case 'dynamic_ess':
      return v === 'auto' ? 'On' : v === 'node_red' ? 'Run by Node-RED' : 'Off';
    case 'generator':
      return v ? 'Started by hand' : 'Off';
    case 'ev_charging':
      return v ? 'On' : 'Stopped';
    default:
      if (v === 'none') return 'No limit';
      if (typeof v === 'number') return amountWords(v, c.unit_label ?? '');
      if (typeof v === 'boolean') return v ? 'On' : 'Off';
      return String(v);
  }
}

export const EXTERNAL_TEXT =
  'This system is under external control (ESS mode 3): something else sets its ESS, so Whombat leaves it alone.';

const SETTINGS = 'settings';
const P = {
  hub4Mode: '/Settings/CGwacs/Hub4Mode',
  essState: '/Settings/CGwacs/BatteryLife/State',
  minSoc: '/Settings/CGwacs/BatteryLife/MinimumSocLimit',
  setpoint: '/Settings/CGwacs/AcPowerSetPoint',
  maxCharge: '/Settings/SystemSetup/MaxChargeCurrent',
  maxDischarge: '/Settings/CGwacs/MaxDischargePower',
  maxFeedIn: '/Settings/CGwacs/MaxFeedInPower',
  feedDc: '/Settings/CGwacs/OvervoltageFeedIn',
  preventAc: '/Settings/CGwacs/PreventFeedback',
  dess: '/Settings/DynamicEss/Mode',
} as const;

const GX_SETTINGS_PATHS = Object.values(P);

/** A place a control lives, with the register it is read and written at. */
interface Place {
  control: ControlId;
  unit: number;
  service: string;
  device: string;
  which?: number;
  path: string;
  reg: VictronRegister;
}

/* Reading every control -------------------------------------------------------------------------- */

const bool = (raw: number) => raw === 1;
const amps = (v: number) => Math.round(v * 10) / 10;

function regOf(
  service: string,
  path: string,
  words: ReadonlyMap<VictronRegister, number[]>,
): VictronRegister | null {
  return registersFor(service, path).find((r) => words.has(r)) ?? null;
}

function rawIn(reg: VictronRegister, words: ReadonlyMap<VictronRegister, number[]>): number | null {
  const w = words.get(reg);
  const raw = w ? rawOf(reg, w) : null;
  return typeof raw === 'number' ? raw : null;
}

/** The value of a control from its register's raw number. */
function valueFrom(
  place: Place,
  raw: number | null,
  extra: { setpointHigh?: number | null } = {},
): ControlValue | null {
  if (raw === null) return null;
  const { reg } = place;
  const scaled = raw / reg.scale;
  switch (place.control) {
    case 'mode':
      return modeWord(place.service, raw);
    case 'input_limit':
      return amps(scaled);
    case 'ess_mode':
      return place.service === SETTINGS
        ? essWord(raw)
        : (Object.entries(DEVICE_ESS).find(([, n]) => n === raw)?.[0] ?? (raw === 3 ? EXTERNAL : null));
    case 'minimum_soc':
      return Math.round(scaled);
    case 'grid_setpoint':
      // The 16-bit register is exact up to ±32 kW; past that its wider twin says it, in steps of 100 W.
      if ((raw >= 32767 || raw <= -32768) && extra.setpointHigh != null) return extra.setpointHigh;
      return scaled;
    case 'max_charge_current':
    case 'max_discharge_power':
    case 'max_feed_in':
      return raw < 0 ? 'none' : Math.round(scaled);
    case 'feed_in_ac':
      return raw === 0;
    case 'dynamic_ess':
      return raw === 0 ? 'off' : raw === 1 ? 'auto' : raw === 4 ? 'node_red' : null;
    case 'ev_mode':
      return raw === 0 ? 'manual' : raw === 1 ? 'auto' : raw === 2 ? 'scheduled' : null;
    case 'ev_current':
      return Math.round(scaled);
    default:
      return bool(raw);
  }
}

/**
 * Every control this system has now, with its value. Reads the GX's ESS settings at unit 100 when ESS runs, and each
 * device's own controls; a device that doesn't answer is left out.
 */
export async function listControls(link: ModbusLink, list: GxDevices): Promise<Control[]> {
  const out: Control[] = [];
  const add = (place: Place, raw: number | null, more: Partial<Control> = {}, extra = {}) => {
    out.push({
      control: place.control,
      unit: place.unit,
      service: place.service,
      device: place.device,
      ...(place.which ? { which: place.which } : {}),
      path: place.path,
      value: valueFrom(place, raw, extra),
      ...more,
    });
  };

  for (const d of list.devices) {
    const wanted = devicePaths(d.service);
    if (wanted.length === 0) continue;
    let words: Map<VictronRegister, number[]>;
    try {
      words = await readRegisters(
        link,
        d.unit,
        d.service,
        new Set(wanted.flatMap((p) => registersFor(d.service, p))),
      );
    } catch (err) {
      if (err instanceof VictronError && err.reason === 'missing') continue;
      throw err;
    }
    const at = (control: ControlId, path: string, which?: number): Place | null => {
      const reg = regOf(d.service, path, words);
      return reg?.writable
        ? {
            control,
            unit: d.unit,
            service: d.service,
            device: d.name,
            path,
            reg,
            ...(which ? { which } : {}),
          }
        : null;
    };
    const modes = MODES[d.service];
    const mode = modes ? at('mode', '/Mode') : null;
    // A device without modes reads 0 there (most batteries): only a mode it knows makes it a control.
    const modeRaw = mode ? rawIn(mode.reg, words) : null;
    if (mode && modeRaw !== null && modeWord(d.service, modeRaw) !== null)
      add(mode, modeRaw, { values: Object.keys(modes ?? {}) });
    for (const [path, which] of inputPaths(d.service)) {
      // A Multi RS input that isn't used has no limit to set.
      if (which && d.service !== 'acsystem') {
        const type = regOf(d.service, `/Ac/In/${which}/Type`, words);
        if (type && rawIn(type, words) === 0) continue;
      }
      const limit = at('input_limit', path, which);
      if (limit) add(limit, rawIn(limit.reg, words), { min: 0, max: 1000, step: 0.1, unit_label: 'A' });
    }
    if (d.service === 'multi' || d.service === 'acsystem') {
      const ess = at('ess_mode', '/Settings/Ess/Mode');
      if (ess) {
        const raw = rawIn(ess.reg, words);
        add(ess, raw, {
          values: Object.keys(DEVICE_ESS),
          ...(raw === 3 ? { locked: EXTERNAL_TEXT } : {}),
        });
        const soc = at('minimum_soc', '/Settings/Ess/MinimumSocLimit');
        if (soc)
          add(soc, rawIn(soc.reg, words), {
            min: 0,
            max: 100,
            step: 1,
            unit_label: '%',
            ...(raw === 3 ? { locked: EXTERNAL_TEXT } : {}),
          });
      }
    }
    if (d.service === 'generator') {
      const start = at('generator', '/ManualStart');
      if (start) add(start, rawIn(start.reg, words));
      const auto = at('generator_autostart', '/AutoStartEnabled');
      if (auto) add(auto, rawIn(auto.reg, words));
    }
    if (d.service === 'evcharger') {
      const max = regOf(d.service, '/MaxCurrent', words);
      const maxA = max ? rawIn(max, words) : null;
      const go = at('ev_charging', '/StartStop');
      if (go) add(go, rawIn(go.reg, words));
      const evMode = at('ev_mode', '/Mode');
      if (evMode) add(evMode, rawIn(evMode.reg, words), { values: ['manual', 'auto'] });
      const current = at('ev_current', '/SetCurrent');
      if (current)
        add(current, rawIn(current.reg, words), {
          min: 0,
          max: maxA && maxA > 0 ? maxA : 32,
          step: 1,
          unit_label: 'A',
        });
    }
  }

  if (list.gx.includes('system')) {
    const words = await readRegisters(
      link,
      GX_UNIT,
      'system',
      new Set([...registersFor('system', '/Relay/0/State'), ...registersFor('system', '/Relay/1/State')]),
    ).catch(() => new Map<VictronRegister, number[]>());
    // The GX's own generator start/stop (unit 100) exists only while relay 1 is set to start the generator: switching
    // that relay by hand would start or stop it, so it goes through the generator control instead.
    const relayStartsGenerator = list.devices.some((d) => d.service === 'generator' && d.unit === GX_UNIT);
    for (const which of [1, 2]) {
      const path = `/Relay/${which - 1}/State`;
      const reg = regOf('system', path, words);
      if (reg)
        add(
          { control: 'relay', unit: GX_UNIT, service: 'system', device: `Relay ${which}`, which, path, reg },
          rawIn(reg, words),
          which === 1 && relayStartsGenerator ? { locked: RELAY_GENERATOR_TEXT } : {},
        );
    }
  }

  // ESS's own settings live on the GX while ESS runs there.
  if (list.gx.includes('hub4') && list.gx.includes(SETTINGS)) {
    const words = await readRegisters(
      link,
      GX_UNIT,
      SETTINGS,
      new Set(GX_SETTINGS_PATHS.flatMap((p) => registersFor(SETTINGS, p))),
    );
    const mode = regOf(SETTINGS, P.hub4Mode, words);
    const external = mode ? rawIn(mode, words) === 3 : false;
    const locked = external ? { locked: EXTERNAL_TEXT } : {};
    const at = (control: ControlId, path: string, prefer?: VictronRegister['type']): Place | null => {
      const regs = registersFor(SETTINGS, path).filter((r) => words.has(r));
      const reg = (prefer ? regs.find((r) => r.type === prefer) : null) ?? regs[0];
      return reg ? { control, unit: GX_UNIT, service: SETTINGS, device: 'ESS', path, reg } : null;
    };
    const state = at('ess_mode', P.essState);
    if (state)
      add(state, rawIn(state.reg, words), {
        values: Object.keys(ESS_WRITE),
        ...(external ? { value: EXTERNAL, ...locked } : {}),
      });
    const soc = at('minimum_soc', P.minSoc);
    if (soc) add(soc, rawIn(soc.reg, words), { min: 0, max: 100, step: 1, unit_label: '%', ...locked });
    // The exact 16-bit register is read and written up to ±32 kW.
    const setpoint = at('grid_setpoint', P.setpoint, 'int16');
    const low = setpoint
      ? registersFor(SETTINGS, P.setpoint).find((r) => r.scale === 1 && words.has(r))
      : null;
    const high = registersFor(SETTINGS, P.setpoint).find((r) => r.scale !== 1 && words.has(r));
    if (setpoint && low) {
      const highRaw = high ? rawIn(high, words) : null;
      add(
        { ...setpoint, reg: low },
        rawIn(low, words),
        { min: -1_000_000, max: 1_000_000, step: 1, unit_label: 'W', ...locked },
        { setpointHigh: highRaw === null || !high ? null : highRaw / high.scale },
      );
    }
    const charge = at('max_charge_current', P.maxCharge);
    if (charge)
      add(charge, rawIn(charge.reg, words), { min: 0, max: 10_000, step: 1, unit_label: 'A', none: true });
    const discharge = at('max_discharge_power', P.maxDischarge, 'int32');
    if (discharge)
      add(discharge, rawIn(discharge.reg, words), {
        min: 0,
        max: 1_000_000,
        step: discharge.reg.type === 'int32' ? 1 : 10,
        unit_label: 'W',
        none: true,
        ...locked,
      });
    const feedIn = at('max_feed_in', P.maxFeedIn, 'int32');
    if (feedIn)
      add(feedIn, rawIn(feedIn.reg, words), {
        min: 0,
        max: 1_000_000,
        step: feedIn.reg.type === 'int32' ? 1 : 100,
        unit_label: 'W',
        none: true,
        ...locked,
      });
    const dc = at('feed_in_dc', P.feedDc);
    if (dc) add(dc, rawIn(dc.reg, words), locked);
    const ac = at('feed_in_ac', P.preventAc);
    if (ac) add(ac, rawIn(ac.reg, words), locked);
    const dess = at('dynamic_ess', P.dess);
    if (dess) {
      const raw = rawIn(dess.reg, words);
      add(dess, raw, {
        values: ['off', 'auto'],
        ...(raw === 4 ? { locked: 'Node-RED runs Dynamic ESS here.' } : locked),
      });
    }
  }
  return out;
}

/** The paths a device's controls read. */
function devicePaths(service: string): string[] {
  const paths: string[] = [];
  if (MODES[service]) paths.push('/Mode');
  for (const [path, which] of inputPaths(service)) {
    paths.push(path);
    if (which) paths.push(`/Ac/In/${which}/Type`);
  }
  if (service === 'multi' || service === 'acsystem')
    paths.push('/Settings/Ess/Mode', '/Settings/Ess/MinimumSocLimit');
  if (service === 'generator') paths.push('/ManualStart', '/AutoStartEnabled');
  if (service === 'evcharger') paths.push('/StartStop', '/Mode', '/SetCurrent', '/MaxCurrent');
  return paths.filter((p) => registersFor(service, p).length > 0);
}

function inputPaths(service: string): [string, number | undefined][] {
  switch (service) {
    case 'vebus':
      return [['/Ac/ActiveIn/CurrentLimit', undefined]];
    case 'multi':
    case 'acsystem':
      return [
        ['/Ac/In/1/CurrentLimit', 1],
        ['/Ac/In/2/CurrentLimit', 2],
      ];
    case 'charger':
      return [['/Ac/In/CurrentLimit', undefined]];
    default:
      return [];
  }
}

/* Changing one ----------------------------------------------------------------------------------- */

export interface ControlTarget {
  control: ControlId;
  /** The device's unit id; absent: the only one with this control. */
  unit?: number;
  service?: string;
  /** The AC input or relay (1, 2). */
  which?: number;
}

/** The one control a call means, or why not in words the agent can act on. */
export function findControl(controls: readonly Control[], target: ControlTarget): Control {
  const named = controls.filter((c) => c.control === target.control);
  if (named.length === 0)
    throw new ConnectionArgumentError(`This system has no ${target.control.replace(/_/g, ' ')} to change.`);
  const hits = named.filter(
    (c) =>
      (target.unit === undefined || c.unit === target.unit) &&
      (target.service === undefined || c.service === target.service) &&
      (target.which === undefined || c.which === target.which),
  );
  if (hits.length === 1) return hits[0] as Control;
  if (hits.length === 0)
    throw new ConnectionArgumentError(
      `No ${target.control.replace(/_/g, ' ')} there. It is on: ${named.map(where).join('; ')}.`,
    );
  throw new ConnectionArgumentError(
    `Say which: ${hits.map(where).join('; ')} (pass unit${hits.some((h) => h.which) ? ' and which' : ''}).`,
  );
}

function where(c: Control): string {
  return `${c.device} (unit ${c.unit}, ${c.service}${c.which ? `, ${c.service === 'system' ? 'relay' : 'input'} ${c.which}` : ''})`;
}

function asBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'on' || value === 'true' || value === 1 || value === 'start' || value === 'closed')
    return true;
  if (value === 'off' || value === 'false' || value === 0 || value === 'stop' || value === 'open')
    return false;
  throw new ConnectionArgumentError('value: true or false.');
}

function asNumber(value: unknown, c: Control): number | 'none' {
  if (c.none && (value === 'none' || value === null || value === -1)) return 'none';
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n))
    throw new ConnectionArgumentError(
      `value: a number${c.unit_label ? ` in ${c.unit_label}` : ''}${c.none ? ', or "none"' : ''}.`,
    );
  if (c.min !== undefined && n < c.min)
    throw new ConnectionArgumentError(`value: at least ${c.min}${c.unit_label ?? ''}.`);
  if (c.max !== undefined && n > c.max)
    throw new ConnectionArgumentError(`value: at most ${c.max}${c.unit_label ?? ''}.`);
  return n;
}

/** The control's value in its own words, checked against what it takes. */
export function normalValue(c: Control, value: unknown): ControlValue {
  if (c.values) {
    const word =
      typeof value === 'string'
        ? value
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, '_')
        : '';
    if (!c.values.includes(word)) throw new ConnectionArgumentError(`value: one of ${c.values.join(', ')}.`);
    return word;
  }
  if (c.min !== undefined || c.none) return asNumber(value, c);
  return asBool(value);
}

/** The register and raw number for a value (already `normalValue`). */
function rawFor(
  c: Control,
  reg: VictronRegister,
  value: ControlValue,
): { reg: VictronRegister; words: number[] } {
  const w = (r: VictronRegister, v: number) => {
    try {
      return { reg: r, words: wordsFor(r, v) };
    } catch (err) {
      if (err instanceof VictronValueError) throw new ConnectionArgumentError(`value: ${err.message}`);
      throw err;
    }
  };
  switch (c.control) {
    case 'mode':
      return w(reg, MODES[c.service]?.[value as string] as number);
    case 'ess_mode':
      return w(
        reg,
        c.service === SETTINGS
          ? ESS_WRITE[value as keyof typeof ESS_WRITE]
          : (DEVICE_ESS[value as string] as number),
      );
    case 'grid_setpoint': {
      const v = value as number;
      if (Math.abs(v) <= 32767) return w(reg, v);
      const high = registersFor(SETTINGS, P.setpoint).find((r) => r.scale !== 1);
      if (!high) throw new ConnectionArgumentError('value: this GX takes at most 32767 W.');
      return w(high, v);
    }
    case 'max_charge_current':
    case 'max_discharge_power':
    case 'max_feed_in':
      // No limit is -1 on the GX, whatever the register's scale.
      return value === 'none' ? { reg, words: wordsFor({ ...reg, scale: 1 }, -1) } : w(reg, value as number);
    case 'feed_in_ac':
      return w(reg, value ? 0 : 1);
    case 'dynamic_ess':
      return w(reg, value === 'auto' ? 1 : 0);
    case 'ev_mode':
      return w(reg, value === 'auto' ? 1 : value === 'scheduled' ? 2 : 0);
    case 'input_limit':
    case 'minimum_soc':
    case 'ev_current':
      return w(reg, value as number);
    default:
      return w(reg, value ? 1 : 0);
  }
}

export interface ControlChange {
  control: Control;
  /** What it was, in the control's words. */
  before: ControlValue | null;
  /** What was asked. */
  value: ControlValue;
  /** What the GX shows now. */
  after: ControlValue | null;
  /** The GX shows the change. */
  taken: boolean;
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-6);
}

/**
 * Sets one control: checks the value, that the control isn't locked, and (`expect`, from Undo and Put it back) that it
 * still has the value it is put back from; then writes and reads it back.
 */
export async function setControl(
  link: ModbusLink,
  list: GxDevices,
  target: ControlTarget,
  rawValue: unknown,
  { expect, settleMs }: { expect?: unknown; settleMs?: number } = {},
): Promise<ControlChange> {
  const controls = await listControls(link, list);
  const c = findControl(controls, target);
  if (c.locked) throw new VictronError('refused', c.locked);
  const value = normalValue(c, rawValue);
  if (expect !== undefined && !sameValue(c.value, normalValue(c, expect)))
    throw new VictronError(
      'refused',
      `It was changed since: it is ${lowerFirst(controlValueWords(c, c.value))} now, so Whombat left it.`,
    );
  if (c.control === 'ev_current' && typeof value === 'number' && c.max !== undefined && value > c.max)
    throw new ConnectionArgumentError(`value: this charger takes at most ${c.max} A.`);
  const reg = registersFor(c.service, c.path).find(
    (r) => r.writable && (c.control !== 'grid_setpoint' || r.scale === 1),
  );
  if (!reg) throw new VictronError('refused', 'The GX doesn’t take that change.');
  const write = rawFor(c, reg, value);
  const place: Place = {
    control: c.control,
    unit: c.unit,
    service: c.service,
    device: c.device,
    path: c.path,
    reg: write.reg,
  };
  const read = (words: readonly number[]) => {
    const raw = rawOf(write.reg, words);
    return typeof raw === 'number' ? raw : null;
  };
  const check = await writeAndCheck(link, c.unit, write.reg.address, write.words, {
    taken: (now) => {
      const v =
        c.control === 'grid_setpoint' && write.reg.scale !== 1
          ? (read(now) ?? 0) / write.reg.scale
          : valueFrom(place, read(now));
      return sameValue(v, value);
    },
    ...(settleMs !== undefined ? { settleMs } : {}),
  });
  const after = check.now
    ? c.control === 'grid_setpoint' && write.reg.scale !== 1
      ? (read(check.now) ?? 0) / write.reg.scale
      : valueFrom(place, read(check.now))
    : null;
  return { control: c, before: c.value, value, after, taken: check.taken };
}

/* Any other register ---------------------------------------------------------------------------- */

/** Registers Whombat never writes: external control, resets, restores, schedules. */
const NEVER: readonly { service: string; path: RegExp; why: string }[] = [
  { service: 'vebus', path: /^\/Hub4\//, why: 'it belongs to external control (ESS mode 3)' },
  { service: 'vebus', path: /^\/MicroGrid\//, why: 'it belongs to external control' },
  { service: 'vebus', path: /^\/(SystemReset|RedetectSystem)$/, why: 'it resets the inverter/charger' },
  { service: 'vebus', path: /^\/Soc$/, why: 'it overwrites the battery’s state of charge' },
  {
    service: 'vebus',
    path: /^\/Settings\/InverterOutputVoltage$/,
    why: 'it changes the voltage your appliances get',
  },
  {
    service: 'vebus',
    path: /^\/(PvInverter\/Disable|Ac\/Control\/RemoteGeneratorSelected)$/,
    why: 'it belongs to external control',
  },
  {
    service: 'multi',
    path: /^\/Ess\/(AcPowerSetpoint|DisableFeedIn|DisableCharge)$/,
    why: 'it belongs to external control',
  },
  {
    service: 'acsystem',
    path: /^\/Ess\/(AcPowerSetpoint|DisableFeedIn)$/,
    why: 'it belongs to external control',
  },
  {
    service: 'pvinverter',
    path: /^\/Ac\/(Power|MaxPower|PowerLimit)$/,
    why: 'it belongs to external control',
  },
  { service: 'hub4', path: /.*/, why: 'it belongs to external control' },
  {
    service: 'settings',
    path: /^\/Settings\/DynamicEss\/Schedule\//,
    why: 'Dynamic ESS writes its own schedule',
  },
  { service: 'platform', path: /.*/, why: 'it restores the inverter/charger’s settings' },
];

/** Values Whombat never writes to a register it otherwise may. */
const NEVER_VALUE: readonly { service: string; path: string; value: number; why: string }[] = [
  { service: 'settings', path: P.hub4Mode, value: 3, why: 'it hands ESS to external control' },
  { service: 'multi', path: '/Settings/Ess/Mode', value: 3, why: 'it hands ESS to external control' },
  { service: 'acsystem', path: '/Settings/Ess/Mode', value: 3, why: 'it hands ESS to external control' },
  { service: 'settings', path: P.dess, value: 4, why: 'it hands Dynamic ESS to Node-RED' },
];

/** Why Whombat never writes this register (or this value to it), or null. */
export function neverWrites(service: string, path: string, raw?: number): string | null {
  const rule = NEVER.find((r) => r.service === service && r.path.test(path));
  if (rule) return `Whombat doesn’t change ${path}: ${rule.why}.`;
  const value = NEVER_VALUE.find((r) => r.service === service && r.path === path && r.value === raw);
  return value ? `Whombat doesn’t set ${path} to ${raw}: ${value.why}.` : null;
}

export interface RegisterChange {
  unit: number;
  service: string;
  path: string;
  before: VictronValue | null;
  after: VictronValue | null;
  taken: boolean;
}

/** A coded register's number from its words (“Off”) or the number itself. */
function codedNumber(reg: VictronRegister, value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const n = Number(value);
    if (value.trim() !== '' && Number.isFinite(n)) return n;
    const hit = reg.choices?.find((c) => c.label.toLowerCase() === value.trim().toLowerCase());
    if (hit) return hit.value;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  throw new ConnectionArgumentError(
    reg.choices
      ? `value: one of ${reg.choices.map((c) => `${c.value} (${c.label})`).join(', ')}.`
      : 'value: a number.',
  );
}

/**
 * Writes any register the GX lets Modbus write, by device and path, in the register's own unit (`16` for 16 A). Refuses
 * Whombat's never list, strings, a device the GX doesn't have, and (`expect`) a value changed since.
 */
export async function writeRegister(
  link: ModbusLink,
  list: GxDevices,
  args: { unit: number; service: string; path: string; value: unknown; expect?: unknown },
  { settleMs }: { settleMs?: number } = {},
): Promise<RegisterChange> {
  const { unit, service, path } = args;
  const reg = registersFor(service, path).find((r) => r.writable);
  if (!reg) {
    if (registersFor(service, path).length)
      throw new ConnectionArgumentError(`${path} of ${service} can only be read.`);
    throw new ConnectionArgumentError(`${service} has no ${path}. victron_registers lists its paths.`);
  }
  if (reg.type === 'string') throw new ConnectionArgumentError('Whombat doesn’t write names or other text.');
  const isGx = victronKind(service).gxOnly === true;
  if (isGx ? unit !== GX_UNIT : !list.devices.some((d) => d.unit === unit && d.service === service))
    throw new ConnectionArgumentError(
      isGx
        ? `${service} is the GX's own: unit ${GX_UNIT}.`
        : `There is no ${service} at unit ${unit}. victron_overview lists the devices.`,
    );
  const number = reg.choices
    ? codedNumber(reg, args.value)
    : codedNumber({ ...reg, choices: null }, args.value);
  const raw = Math.round(number * reg.scale);
  const never = neverWrites(service, path, raw);
  if (never) throw new VictronError('refused', never);
  if (
    service === 'system' &&
    path === '/Relay/0/State' &&
    list.devices.some((d) => d.service === 'generator' && d.unit === GX_UNIT)
  )
    throw new VictronError('refused', RELAY_GENERATOR_TEXT);
  if (reg.choices && !reg.choices.some((c) => c.value === number))
    throw new ConnectionArgumentError(
      `value: one of ${reg.choices.map((c) => `${c.value} (${c.label})`).join(', ')}.`,
    );
  let words: number[];
  try {
    words = wordsFor(reg, number);
  } catch (err) {
    if (err instanceof VictronValueError) throw new ConnectionArgumentError(`value: ${err.message}`);
    throw err;
  }
  const before = (await readValues(link, unit, service, [path]))[path] ?? null;
  if (args.expect !== undefined) {
    const expected = reg.choices
      ? codedNumber(reg, args.expect)
      : codedNumber({ ...reg, choices: null }, args.expect);
    if (!sameValue(before?.value, expected))
      throw new VictronError(
        'refused',
        `It was changed since: it is ${before?.label ?? `${String(before?.value)}${before?.unit ? ` ${before.unit}` : ''}`} now, so Whombat left it.`,
      );
  }
  const check = await writeAndCheck(
    link,
    unit,
    reg.address,
    words,
    settleMs !== undefined ? { settleMs } : {},
  );
  const after =
    ((await readValues(link, unit, service, [path]).catch(() => ({}))) as Record<string, VictronValue>)[
      path
    ] ?? null;
  return { unit, service, path, before, after, taken: check.taken };
}
