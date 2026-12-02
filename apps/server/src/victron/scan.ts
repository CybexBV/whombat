/**
 * Which devices a Victron GX has (docs/decisions/victron.md). The GX has no list of them over Modbus: each device answers
 * at its own unit id for its own kind, and the GX says “nothing there” (exception 10) for any other pair. So Whombat asks
 * every unit id once for every kind — about 7 000 small reads, some 8 seconds on a Cerbo GX, over one connection — and
 * keeps the list in memory for the connection. It asks again once a day, when someone asks, and when a device it knew
 * isn't there any more (at most every 30 minutes).
 */
import type { Services } from '../services';
import { GX_UNIT, kindRank, VICTRON_KINDS, victronKind } from './devices';
import { serviceRegisters, VICTRON_SERVICES } from './map';
import { isException, readValues, text } from './read';
import { type ModbusLink, NO_ADDRESS, NOT_THERE } from './session';

export interface VictronDevice {
  unit: number;
  service: string;
  /** Its own name on the GX, else its kind's with a number when there are more (“Battery 2”). */
  name: string;
}

export interface GxDevices {
  /** Devices in the order a page lists them (kind, then unit). */
  devices: VictronDevice[];
  /** The GX's own services found at unit 100 (`system`, `settings`, `hub4` …). */
  gx: string[];
  /** The GX's serial (its VRM portal id), when it says. */
  serial: string | null;
  scannedAt: number;
}

/** Every kind the register list has, the known ones first. */
const SERVICES: readonly string[] = [
  ...VICTRON_KINDS.map((k) => k.service).filter((s) => VICTRON_SERVICES.includes(s)),
  ...VICTRON_SERVICES.filter((s) => !VICTRON_KINDS.some((k) => k.service === s)),
];

/** Unit 100 first (the GX itself and instance 0), then 1–247; unit 0 is the same as 100. */
export const SCAN_UNITS: readonly number[] = [
  GX_UNIT,
  ...Array.from({ length: 247 }, (_, i) => i + 1),
].filter((u, i) => u !== GX_UNIT || i === 0);

/** Whether `unit` has a device of `service`: the first registers that this GX's firmware knows decide. */
async function has(link: ModbusLink, unit: number, service: string): Promise<boolean> {
  const regs = serviceRegisters(service)
    .filter((r) => r.type !== 'reserved')
    .slice(0, 3);
  for (const r of regs) {
    try {
      await link.read(unit, r.address, r.size);
      return true;
    } catch (err) {
      if (isException(err, NOT_THERE)) return false;
      // This GX doesn't know that register (older firmware): try the next.
      if (isException(err, NO_ADDRESS)) continue;
      throw err;
    }
  }
  return false;
}

function numbered(found: { unit: number; service: string; own: string | null }[]): VictronDevice[] {
  const sorted = [...found].sort((a, b) => kindRank(a.service) - kindRank(b.service) || a.unit - b.unit);
  const count = new Map<string, number>();
  for (const f of sorted)
    count.set(victronKind(f.service).name, (count.get(victronKind(f.service).name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return sorted.map((f) => {
    const kind = victronKind(f.service).name;
    const n = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, n);
    return {
      unit: f.unit,
      service: f.service,
      name: f.own ?? ((count.get(kind) ?? 0) > 1 ? `${kind} ${n}` : kind),
    };
  });
}

/** A name the scan gave (“Battery”, “Battery 2”), not one set on the GX. */
const givenName = (d: VictronDevice) => {
  const kind = victronKind(d.service).name;
  return d.name === kind || (d.name.startsWith(`${kind} `) && /^\d+$/.test(d.name.slice(kind.length + 1)));
};

/**
 * Asks the GX for every device it has; `units` narrows it (tests). Devices in `keep` (the last list) that don't answer
 * stay in the list, so a page goes on saying they're missing instead of forgetting them; only a scan without `keep`
 * (the person asking to look again) drops them.
 */
export async function scanGx(
  link: ModbusLink,
  {
    units = SCAN_UNITS,
    now = Date.now(),
    keep = [],
  }: { units?: readonly number[]; now?: number; keep?: readonly VictronDevice[] } = {},
): Promise<GxDevices> {
  const found: { unit: number; service: string; own: string | null }[] = [];
  const gx: string[] = [];
  for (const unit of units)
    for (const service of SERVICES) {
      const kind = victronKind(service);
      if (kind.gxOnly && unit !== GX_UNIT) continue;
      if (!(await has(link, unit, service))) continue;
      if (kind.gxOnly) {
        gx.push(service);
        continue;
      }
      const values = serviceRegisters(service).some((r) => r.path === '/CustomName')
        ? await readValues(link, unit, service, ['/CustomName']).catch(() => ({}))
        : {};
      found.push({ unit, service, own: text(values, '/CustomName') });
    }
  for (const d of keep)
    if (!found.some((f) => f.unit === d.unit && f.service === d.service))
      found.push({ unit: d.unit, service: d.service, own: givenName(d) ? null : d.name });
  const serial = gx.includes('system')
    ? text(await readValues(link, GX_UNIT, 'system', ['/Serial']).catch(() => ({})), '/Serial')
    : null;
  return { devices: numbered(found), gx, serial, scannedAt: now };
}

/* The list kept per connection ------------------------------------------------------------------ */

/** A list this old is made again. */
export const SCAN_MAX_AGE_MS = 24 * 3_600_000;
/** A device gone missing makes the list again at most this often. */
export const SCAN_AFTER_MISSING_MS = 30 * 60_000;

interface Kept {
  /** The address it was made at: another address is another GX. */
  baseUrl: string;
  list: GxDevices;
}

const kept = new WeakMap<Services, Map<string, Kept>>();

function keptOf(services: Services): Map<string, Kept> {
  let m = kept.get(services);
  if (!m) {
    m = new Map();
    kept.set(services, m);
  }
  return m;
}

/** The kept list of a connection at its address, or null. */
export function keptDevices(services: Services, row: { id: string; baseUrl: string }): GxDevices | null {
  const k = keptOf(services).get(row.id);
  return k && k.baseUrl === row.baseUrl ? k.list : null;
}

export function keepDevices(services: Services, row: { id: string; baseUrl: string }, list: GxDevices): void {
  keptOf(services).set(row.id, { baseUrl: row.baseUrl, list });
}

/** Tests and a removed connection: forget it. */
export function forgetDevices(services: Services, connectionId?: string): void {
  if (connectionId === undefined) kept.delete(services);
  else keptOf(services).delete(connectionId);
}

/**
 * The connection's devices, scanning on `link` when there is no list yet, it is a day old, `fresh` asks, or (`missing`)
 * a device it knew wasn't there and the last scan is over 30 minutes old. Only `fresh` forgets devices that are gone.
 */
export async function devicesOn(
  services: Services,
  row: { id: string; baseUrl: string },
  link: ModbusLink,
  {
    fresh = false,
    missing = false,
    now = Date.now(),
  }: { fresh?: boolean; missing?: boolean; now?: number } = {},
): Promise<GxDevices> {
  const list = keptDevices(services, row);
  const stale =
    !list ||
    fresh ||
    now - list.scannedAt > SCAN_MAX_AGE_MS ||
    (missing && now - list.scannedAt > SCAN_AFTER_MISSING_MS);
  if (!stale) return list;
  const scanned = await scanGx(link, { now, keep: fresh ? [] : (list?.devices ?? []) });
  keepDevices(services, row, scanned);
  return scanned;
}

/** The device at `unit` of `service` in a list, or null. */
export function deviceAt(list: GxDevices, unit: number, service?: string): VictronDevice | null {
  return list.devices.find((d) => d.unit === unit && (!service || d.service === service)) ?? null;
}
