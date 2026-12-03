/**
 * A Victron system at a glance (docs/decisions/victron.md): where the power goes (grid, home, solar, battery, generator),
 * each device's key values and its alarms. One read of the GX's own system values, then a few per device.
 */
import { GX_UNIT, victronKind } from './devices';
import { EVCS_FAULTS, EVCS_STATUS } from './evcs';
import { serviceRegisters } from './map';
import { num, readValues, type VictronValue } from './read';
import { deviceKey, type GxDevices, ownName, type VictronDevice } from './scan';
import { type ModbusLink, VictronError } from './session';

const PHASES = ['L1', 'L2', 'L3'] as const;
const each = (pattern: string) => PHASES.map((l) => pattern.replace('{L}', l));

/** The GX's own values the overview reads. */
export const SYSTEM_PATHS: readonly string[] = [
  '/Serial',
  '/Ac/ActiveIn/Source',
  ...each('/Ac/Grid/{L}/Power'),
  ...each('/Ac/Consumption/{L}/Power'),
  ...each('/Ac/PvOnGrid/{L}/Power'),
  ...each('/Ac/PvOnOutput/{L}/Power'),
  ...each('/Ac/PvOnGenset/{L}/Power'),
  ...each('/Ac/Genset/{L}/Power'),
  '/Dc/Battery/Voltage',
  '/Dc/Battery/Current',
  '/Dc/Battery/Power',
  '/Dc/Battery/Soc',
  '/Dc/Battery/State',
  '/Dc/Battery/TimeToGo',
  '/Dc/Pv/Power',
  '/Dc/System/Power',
  '/SystemState/State',
  '/DynamicEss/Active',
  '/DynamicEss/TargetSoc',
  '/Relay/0/State',
  '/Relay/1/State',
];

export interface DeviceReading extends VictronDevice {
  /** The kind's name (“Battery”). */
  kind: string;
  values: Record<string, VictronValue>;
  /** It didn't answer this time (gone from the GX). */
  missing?: boolean;
}

export interface VictronAlarm {
  unit: number;
  service: string;
  device: string;
  path: string;
  /** “Low voltage”. */
  name: string;
  level: 'warning' | 'alarm';
}

/** Power in watts, where it flows: positive grid is drawn from the grid, positive battery is charging. */
export interface PowerFlow {
  grid: number | null;
  home: number | null;
  solar: number | null;
  battery: number | null;
  generator: number | null;
  soc: number | null;
  /** “Grid”, “Generator”, “Shore power”, “Not connected”. */
  source: string | null;
  /** “Float charging”, “Inverting”, “External control”. */
  state: string | null;
}

export interface GxOverview {
  serial: string | null;
  system: Record<string, VictronValue>;
  flow: PowerFlow;
  devices: DeviceReading[];
  alarms: VictronAlarm[];
}

/** An EV charger's own settings and state, which an energy meter in that role doesn't have. */
const EV_SETTINGS = ['/Status', '/Mode', '/StartStop', '/SetCurrent', '/MaxCurrent'] as const;

const sum = (values: Readonly<Record<string, VictronValue>>, paths: readonly string[]): number | null => {
  const nums = paths.map((p) => num(values, p)).filter((n): n is number => n !== null);
  return nums.length ? nums.reduce((a, b) => a + b, 0) : null;
};

export function flowOf(system: Readonly<Record<string, VictronValue>>): PowerFlow {
  const acSolar = sum(system, [
    ...each('/Ac/PvOnGrid/{L}/Power'),
    ...each('/Ac/PvOnOutput/{L}/Power'),
    ...each('/Ac/PvOnGenset/{L}/Power'),
  ]);
  const dcSolar = num(system, '/Dc/Pv/Power');
  return {
    grid: sum(system, each('/Ac/Grid/{L}/Power')),
    home: sum(system, each('/Ac/Consumption/{L}/Power')),
    solar: acSolar === null && dcSolar === null ? null : (acSolar ?? 0) + (dcSolar ?? 0),
    battery: num(system, '/Dc/Battery/Power'),
    generator: sum(system, each('/Ac/Genset/{L}/Power')),
    soc: num(system, '/Dc/Battery/Soc'),
    source: system['/Ac/ActiveIn/Source']?.label ?? null,
    state: system['/SystemState/State']?.label ?? null,
  };
}

/** “/Alarms/LowVoltage” → “Low voltage”; “/Alarms/HighTemperature” → “High temperature”. */
export function alarmName(path: string): string {
  const last = path.split('/').filter(Boolean).slice(1).join(' ');
  const words = last
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\bL(\d)\b/g, 'L$1')
    .trim();
  const lower = words
    .split(' ')
    .map((w, i) => (i > 0 && /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w))
    .join(' ');
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * The alarms a device's values raise (1 a warning or pre-alarm, 2 an alarm). An EV charger has no alarm registers: a
 * fault status (a ground fault, welded contacts, too hot) is its alarm. A VE.Bus error or a device in its Fault or Error
 * state is broken now too, also when its alarm registers are clear.
 */
export function alarmsOf(d: DeviceReading): VictronAlarm[] {
  const out: VictronAlarm[] = [];
  const at = (path: string, name: string): VictronAlarm => ({
    unit: d.unit,
    service: d.service,
    device: d.name,
    path,
    name,
    level: 'alarm',
  });
  const error = d.service === 'vebus' ? d.values['/VebusError'] : undefined;
  if (typeof error?.value === 'number' && error.value !== 0)
    out.push(at('/VebusError', error.label ?? `VE.Bus error ${error.value}`));
  // A device's own Fault or Error state (an inverter, a charger, a generator that failed to start, a heat pump).
  for (const path of ['/State', '/StatusCode']) {
    const label = d.values[path]?.label;
    if (label === 'Fault' || label === 'Error') out.push(at(path, label));
  }
  const status = d.service === 'evcharger' ? d.values['/Status']?.value : undefined;
  if (typeof status === 'number' && EVCS_FAULTS.has(status))
    out.push({
      unit: d.unit,
      service: d.service,
      device: d.name,
      path: '/Status',
      name: EVCS_STATUS[status] ?? `Status ${status}`,
      level: 'alarm',
    });
  // A GX digital input says its alarm on /Alarm (2), named by what it is wired to (/Type: smoke, fire, CO2, bilge).
  if (d.service === 'digitalinput' && d.values['/Alarm']?.value === 2)
    out.push({
      unit: d.unit,
      service: d.service,
      device: d.name,
      path: '/Alarm',
      name: d.values['/Type']?.label || 'Alarm',
      level: 'alarm',
    });
  for (const [path, v] of Object.entries(d.values)) {
    if (!path.startsWith('/Alarms/') || (v.value !== 1 && v.value !== 2)) continue;
    out.push({
      unit: d.unit,
      service: d.service,
      device: d.name,
      path,
      name: alarmName(path),
      level: v.value === 2 ? 'alarm' : 'warning',
    });
  }
  return out;
}

/** The paths a device's summary reads: its kind's key values and every alarm. */
export function summaryPaths(service: string): string[] {
  const alarms = serviceRegisters(service)
    .filter((r) => r.path.startsWith('/Alarms/'))
    .map((r) => r.path);
  return [...new Set([...victronKind(service).keys, ...alarms])];
}

const INVERTERS = new Set(['vebus', 'multi', 'acsystem', 'inverter']);

/** Reads the whole overview. A device that doesn't answer is kept, marked missing. */
export async function readOverview(link: ModbusLink, list: GxDevices): Promise<GxOverview> {
  const system = list.gx.includes('system') ? await readValues(link, GX_UNIT, 'system', SYSTEM_PATHS) : {};
  const devices: DeviceReading[] = [];
  for (const d of list.devices) {
    const kind = victronKind(d.service).name;
    try {
      const values = await readValues(link, d.unit, d.service, summaryPaths(d.service));
      // An energy meter in the EV charger role has no charger settings, which the GX reads as 0: only its power is said.
      if (d.service === 'evcharger' && values['/MaxCurrent']?.value === 0)
        for (const path of EV_SETTINGS) delete values[path];
      // A name set on the device that isn't the one listed there: another device is at that unit now (plugged into
      // another port) or it was renamed. Its own name is shown, and the list is made again at the next look.
      const seen = list.seen?.[deviceKey(d)];
      const own = seen ? await ownName(link, d.unit, d.service) : undefined;
      const moved = seen !== undefined && own !== undefined && own !== seen.own;
      if (moved) list.moved = true;
      devices.push({ ...d, ...(moved ? { name: own ?? kind } : {}), kind, values });
    } catch (err) {
      if (!(err instanceof VictronError) || err.reason !== 'missing') throw err;
      devices.push({ ...d, kind, values: {}, missing: true });
    }
  }
  const flow = flowOf(system);
  // An older GX has no system state: the first inverter/charger's own state (“Bulk”, “Inverting”) says the same.
  if (flow.state === null)
    flow.state =
      devices.find((d) => INVERTERS.has(d.service) && !d.missing && d.values['/State']?.label)?.values[
        '/State'
      ]?.label ?? null;
  return {
    serial: (system['/Serial']?.value as string | undefined) || list.serial,
    system,
    flow,
    devices,
    alarms: devices.flatMap(alarmsOf),
  };
}

/** A value in a few words for an agent: “52.4 V”, “Float”, “87 %”. */
export function said(v: VictronValue | undefined): string | number | null {
  if (!v || v.value === null) return null;
  if (v.label) return v.label;
  if (typeof v.value === 'string') return v.value;
  return v.unit ? `${v.value} ${v.unit}` : v.value;
}

/** The overview as the agent reads it: compact, values in words. */
export function overviewForAgent(o: GxOverview): Record<string, unknown> {
  const compact = (values: Readonly<Record<string, VictronValue>>) =>
    Object.fromEntries(
      Object.entries(values)
        .filter(
          ([p, v]) => v.value !== null && v.value !== '' && !(p.startsWith('/Alarms/') && v.value === 0),
        )
        .map(([p, v]) => [p, said(v)]),
    );
  return {
    gx: { serial: o.serial, ...o.flow },
    devices: o.devices.map((d) => ({
      unit: d.unit,
      service: d.service,
      kind: d.kind,
      name: d.name,
      ...(d.missing ? { missing: true } : { values: compact(d.values) }),
    })),
    alarms: o.alarms.map((a) => ({ device: a.device, unit: a.unit, alarm: a.name, level: a.level })),
  };
}
