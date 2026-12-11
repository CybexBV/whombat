/**
 * Which devices a Victron GX has (docs/decisions/victron.md). The GX has no list of them over Modbus: each device answers
 * at its own unit id for its own kind, and the GX says “nothing there” (exception 10) for any other pair. So Whombat asks
 * every unit id once for every kind — about 7 000 small reads, some 8 seconds on a Cerbo GX, over one connection — and
 * keeps the list in memory for the connection. It asks again once a day, when someone asks, when another GX answers at
 * the address, and half an hour after a device it knew stopped answering.
 */
import { createHash } from 'node:crypto';
import { VICTRON_GX_SERIAL_PATTERN } from '@whombat/core/devices/victron';
import { ConnectionArgumentError, ConnectionOutcomeUnknownError } from '../connections/request';
import type { Services } from '../services';
import { GX_UNIT, kindRank, VICTRON_KINDS, victronKind } from './devices';
import { serviceRegisters, VICTRON_SERVICES } from './map';
import { isException, readValues, text } from './read';
import { type ModbusLink, NO_ADDRESS, NOT_THERE, VictronError } from './session';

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
  /** Devices kept from an earlier scan that didn't answer the last one (`service:unit`). */
  lost?: string[];
  /** When a device that answered before stopped answering since the last scan: the list is made again soon. */
  missingAt?: number;
  /**
   * What each device found said it was at the scan (`service:unit`): its serial or product, and the name set on it. A
   * device that says otherwise later isn't the one listed there (`sameAsListed`).
   */
  seen?: Record<string, ListedAs>;
  /** A device said it isn't the one listed at its unit: the list is made again at the next look. */
  moved?: true;
}

/** What a device said it was when the list was made. */
export interface ListedAs {
  id: string | null;
  own: string | null;
  /** It can say which one it is (`DeviceIdentity.required`): without an `id` then, it didn't just then. */
  required?: boolean;
}

/** A device's key in `lost`. */
export const deviceKey = (d: { unit: number; service: string }) => `${d.service}:${d.unit}`;

/** A GX serial (its VRM portal id): twelve hex digits. */
export const GX_SERIAL = VICTRON_GX_SERIAL_PATTERN;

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

/**
 * Whether `unit` has a device of `service`: the first registers that this GX's firmware knows decide. Null when this
 * firmware knows none of them, so it can't say.
 */
export async function answersAs(link: ModbusLink, unit: number, service: string): Promise<boolean | null> {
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
  return null;
}

const has = async (link: ModbusLink, unit: number, service: string) =>
  (await answersAs(link, unit, service)) === true;

/** The serial of the GX answering on `link` now, or null when it doesn't say one. */
export async function gxSerial(link: ModbusLink): Promise<string | null> {
  const values = await readValues(link, GX_UNIT, 'system', ['/Serial']).catch(() => ({}));
  const serial = text(values, '/Serial');
  return serial && GX_SERIAL.test(serial) ? serial.toLowerCase() : null;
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
 * (the person asking to look again) drops them. A kept one keeps what it said it was (`kept`), so one that comes back
 * at its unit is checked against it.
 */
export async function scanGx(
  link: ModbusLink,
  {
    units = SCAN_UNITS,
    now = Date.now(),
    keep = [],
    kept,
  }: {
    units?: readonly number[];
    now?: number;
    keep?: readonly VictronDevice[];
    kept?: Readonly<Record<string, ListedAs>> | undefined;
  } = {},
): Promise<GxDevices> {
  const found: { unit: number; service: string; own: string | null }[] = [];
  const seen: Record<string, ListedAs> = {};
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
      const own = (await ownName(link, unit, service)) ?? null;
      found.push({ unit, service, own });
      const { id, required } = await deviceIdentity(link, unit, service);
      seen[deviceKey({ unit, service })] = { id, own, required };
    }
  const lost: string[] = [];
  for (const d of keep)
    if (!found.some((f) => f.unit === d.unit && f.service === d.service)) {
      found.push({ unit: d.unit, service: d.service, own: givenName(d) ? null : d.name });
      lost.push(deviceKey(d));
      const was = kept?.[deviceKey(d)];
      if (was) seen[deviceKey(d)] = was;
    }
  const serial = gx.includes('system') ? await gxSerial(link) : null;
  // A device that didn't say who it is (or a GX without its serial) has its controls locked: looked at again soon.
  const untold =
    (gx.includes('system') && !serial) ||
    Object.entries(seen).some(([key, s]) => !lost.includes(key) && s.required && !s.id);
  return {
    devices: numbered(found),
    gx,
    serial,
    scannedAt: now,
    ...(lost.length ? { lost } : {}),
    seen,
    ...(untold ? { missingAt: now } : {}),
  };
}

/** The name set on a device on the GX: null when none (or its kind has none), undefined when it didn't say just now. */
export async function ownName(
  link: ModbusLink,
  unit: number,
  service: string,
): Promise<string | null | undefined> {
  if (!serviceRegisters(service).some((r) => r.path === '/CustomName')) return null;
  const values = await readValues(link, unit, service, ['/CustomName']).catch(() => undefined);
  return values ? text(values, '/CustomName') : undefined;
}

const MOVED =
  'The devices behind the GX changed since Whombat last looked, so it left this one alone. Look at the page again in a moment and try once more.';

/**
 * Refuses a write when the device at a unit isn't the one the list was made with (two plugged into each other's ports,
 * one renamed on the GX): its serial or product, or the name set on it, says otherwise now. The list is made again at
 * the next look, so the page and the assistant see the devices where they are.
 */
export async function sameAsListed(
  link: ModbusLink,
  list: GxDevices,
  unit: number,
  service: string,
): Promise<void> {
  if (victronKind(service).gxOnly) return;
  const seen = list.seen?.[deviceKey({ unit, service })];
  // A device the list doesn't know what it said it was can't be told from another at its unit.
  if (!seen) {
    list.moved = true;
    throw new VictronError('refused', MOVED);
  }
  const id = (await deviceIdentity(link, unit, service)).id;
  const own = await ownName(link, unit, service);
  if ((seen.id !== null && id !== seen.id) || own !== seen.own) {
    list.moved = true;
    throw new VictronError('refused', MOVED);
  }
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
 * Whether the list is due to be made again: none yet, a device not the one listed at its unit, a day old, or half an
 * hour after a device stopped answering (a short blip comes back by itself; one that moved to another unit id is found
 * then).
 */
export function scanDue(list: GxDevices | null, now = Date.now()): boolean {
  return (
    !list ||
    list.moved === true ||
    now - list.scannedAt > SCAN_MAX_AGE_MS ||
    (list.missingAt !== undefined && now - list.missingAt > SCAN_AFTER_MISSING_MS)
  );
}

/** Whether a session on this connection may scan: it gets a scan's longer deadline. */
export function mayScan(services: Services, row: { id: string; baseUrl: string }, now = Date.now()): boolean {
  return scanDue(keptDevices(services, row), now);
}

/**
 * Notes devices that didn't answer a read (none named: one did, Whombat doesn't know which). One that answered before
 * makes the list again soon, to find it at another unit id; one already kept as lost doesn't, so a device that stays
 * gone doesn't make every half hour a scan.
 */
export function noteMissing(
  services: Services,
  row: { id: string; baseUrl: string },
  devices: readonly { unit: number; service: string }[],
  now = Date.now(),
): void {
  const list = keptDevices(services, row);
  if (!list || list.missingAt !== undefined) return;
  const lost = new Set(list.lost ?? []);
  if (devices.length === 0 || devices.some((d) => !lost.has(deviceKey(d)))) list.missingAt = now;
}

/** A scan is due, but this session doesn't have a scan's time: the caller opens one that has (`withScanTime`). */
export class ScanNeededError extends Error {
  constructor() {
    super('The GX’s devices need looking up first.');
    this.name = 'ScanNeededError';
  }
}

/**
 * The connection's devices, scanning on `link` when the list is due (`scanDue`) or `fresh` asks; a session without a
 * scan's time (`scan: false`) throws `ScanNeededError` instead. A GX that answers with another serial than the kept
 * list's is another system at the same address (a replacement): its list is made anew. Only `fresh` and a new GX forget
 * devices that are gone.
 */
export async function devicesOn(
  services: Services,
  row: { id: string; baseUrl: string },
  link: ModbusLink,
  {
    fresh = false,
    now = Date.now(),
    scan = true,
    writes = false,
  }: { fresh?: boolean; now?: number; scan?: boolean; writes?: boolean } = {},
): Promise<GxDevices> {
  let list = keptDevices(services, row);
  // A write needs a list made of a GX that said its serial: one made without it is made again first.
  if (list && writes && !list.serial) list = null;
  if (list && !fresh && list.serial) {
    const serial = await gxSerial(link);
    if (serial && serial !== list.serial) {
      // Another GX: none of the old list is kept, even if the scan doesn't finish.
      forgetDevices(services, row.id);
      list = null;
    }
  }
  if (list && !fresh && !scanDue(list, now)) return list;
  if (!scan) throw new ScanNeededError();
  const scanned = await scanGx(link, fresh || !list ? { now } : { now, keep: list.devices, kept: list.seen });
  keepDevices(services, row, scanned);
  return scanned;
}

/**
 * Runs one session on the GX with a scan's longer time when the list is due (`mayScan`), and once more with it when the
 * session found it needs one after all (another GX answers: `ScanNeededError`, thrown before anything is written).
 */
export async function withScanTime<T>(
  services: Services,
  row: { id: string; baseUrl: string },
  run: (scan: boolean) => Promise<T>,
  fresh = false,
): Promise<T> {
  const scan = fresh || mayScan(services, row);
  try {
    return await run(scan);
  } catch (err) {
    if (!scan && err instanceof ScanNeededError) return run(true);
    throw err;
  }
}

/** What tells one device from another of its kind at the same unit id, as an Undo carries it. */
export interface DeviceIdentity {
  /** Its serial, else its product and name (`product-41504-n1a2b3c4d`, `n1a2b3c4d`); null when the GX doesn't say it now. */
  id: string | null;
  /** The device has a serial, product or name: without it read now, the device can't be told apart. */
  required: boolean;
}

/** Characters an identity may have, so it fits in a page's target. */
const IDENTITY = /^[A-Za-z0-9-]{1,40}$/;

/**
 * A device's identity, read now: its serial where Victron's list has one and the device says it (an EV charger, a
 * meter). Otherwise two of a kind are told apart by the name set on each (“Cabin”, “Freezer”), as the person tells them
 * apart: its product id where it says one, with a short fingerprint of that name, or `unnamed`. The GX's own services
 * are known by the GX's serial, and a kind with neither a serial, a product nor a name by the GX, the unit id and the
 * kind: Modbus gives nothing more. A read that fails makes it unknown (`id` null while `required`).
 */
export async function deviceIdentity(
  link: ModbusLink,
  unit: number,
  service: string,
): Promise<DeviceIdentity> {
  if (victronKind(service).gxOnly) return { id: null, required: false };
  const has = (path: string) => serviceRegisters(service).some((r) => r.path === path);
  /** A register's value, null when the device doesn't have or say it, undefined when the read failed. */
  const said = async (path: string): Promise<unknown> => {
    try {
      return (await readValues(link, unit, service, [path]))[path]?.value ?? null;
    } catch {
      return undefined;
    }
  };
  if (has('/Serial')) {
    const v = await said('/Serial');
    if (v === undefined) return { id: null, required: true };
    const serial = typeof v === 'string' ? v.trim() : '';
    if (IDENTITY.test(serial)) return { id: serial, required: true };
  }
  let product = '';
  if (has('/ProductId')) {
    const v = await said('/ProductId');
    if (v === undefined) return { id: null, required: true };
    if (typeof v === 'number' && v > 0) product = `product-${v}`;
  }
  if (!has('/CustomName')) return product ? { id: product, required: true } : { id: null, required: false };
  const own = await ownName(link, unit, service);
  if (own === undefined) return { id: null, required: true };
  // No name is a fact too: a device named since (or a named one put in its place) isn't this one.
  const name = own ? `n${createHash('sha256').update(own).digest('hex').slice(0, 8)}` : 'unnamed';
  return { id: [product, name].filter(Boolean).join('-'), required: true };
}

const OTHER_GX =
  'That was meant for another GX than the one at this address now, so Whombat left this one alone.';
const OTHER_GX_NOW =
  'Another GX answers at this address just now, so Whombat left it alone. Look again in a moment.';
const NO_SERIAL = 'This GX didn’t say which one it is just now, so Whombat left it alone.';

/** The GX answering now and the device at a unit behind it, as each says it now. */
export interface Hardware {
  gx: string | null;
  device: DeviceIdentity;
}

/** Reads which GX answers now and which device is at `unit`. */
export async function hardwareNow(link: ModbusLink, unit: number, service: string): Promise<Hardware> {
  return { gx: await gxSerial(link), device: await deviceIdentity(link, unit, service) };
}

/**
 * Refuses a change asked for one GX and device (an Undo) when another answers in `now`, or when it can't be told: the
 * GX by its serial, the device behind it by its own (`deviceIdentity`).
 */
export function matchHardware(
  asked: { gx?: string | undefined; device?: string | undefined },
  now: Hardware,
): void {
  if (asked.gx !== undefined && now.gx !== asked.gx.toLowerCase())
    throw new VictronError('refused', now.gx ? OTHER_GX : NO_SERIAL);
  if (asked.device !== undefined && now.device.id !== asked.device)
    throw new VictronError(
      'refused',
      now.device.id
        ? 'That was meant for another device than the one there now, so Whombat left this one alone.'
        : 'That device didn’t say which one it is just now, so Whombat left it alone.',
    );
}

/** `matchHardware` against what the GX says now, before anything else of the change is read. */
export async function sameHardware(
  link: ModbusLink,
  a: {
    gx?: string | undefined;
    device?: string | undefined;
    unit?: number | undefined;
    service?: string | undefined;
  },
): Promise<void> {
  if (a.gx === undefined && a.device === undefined) return;
  if (a.device !== undefined && (a.unit === undefined || a.service === undefined))
    throw new ConnectionArgumentError('device: pass unit and service with it.');
  const gx = a.gx !== undefined ? await gxSerial(link) : null;
  const device =
    a.device !== undefined && a.unit !== undefined && a.service !== undefined
      ? await deviceIdentity(link, a.unit, a.service)
      : { id: null, required: false };
  matchHardware(a, { gx, device });
}

/**
 * Where an Undo may run: the GX and device read just before the write, when both could be told then and still say the
 * same after the read-back. Null otherwise: an Undo bound to hardware Whombat didn't see is never offered.
 */
export function undoPlace(before: Hardware | null, after: Hardware): Record<string, string> | null {
  if (!before?.gx || before.gx !== after.gx) return null;
  if (before.device.required && !before.device.id) return null;
  if (before.device.id !== after.device.id) return null;
  return { gx: before.gx, ...(before.device.id ? { device: before.device.id } : {}) };
}

/**
 * The hardware around one write: read just before it is sent and checked (the GX must say which one it is, the one the
 * device list is of, and the GX and device an Undo names), then again after the read-back, so an Undo is offered only
 * for the GX and device that took the change.
 */
export function seeHardware(
  link: ModbusLink,
  asked: { gx?: string | undefined; device?: string | undefined },
  listed: string | null,
) {
  let before: Hardware | null = null;
  return {
    before: async (where: { unit: number; service: string }): Promise<void> => {
      const now = await hardwareNow(link, where.unit, where.service);
      // Only a GX that says its serial is written to: another Modbus device at the address never is.
      if (!now.gx || !listed) throw new VictronError('refused', NO_SERIAL);
      if (now.gx !== listed) throw new VictronError('refused', OTHER_GX_NOW);
      matchHardware(asked, now);
      before = now;
    },
    place: async (where: { unit: number; service: string }): Promise<Record<string, string> | null> => {
      if (!before) return null;
      const after = await hardwareNow(link, where.unit, where.service);
      // Another GX or device answered the read-back: the change may have gone to either.
      if (
        (after.gx && after.gx !== before.gx) ||
        (after.device.id && before.device.id && after.device.id !== before.device.id)
      )
        throw new ConnectionOutcomeUnknownError(
          'Another GX or device answered while Whombat made the change, so it can’t say where the change went. Check it before trying again.',
        );
      return undoPlace(before, after);
    },
  };
}

/** The device at `unit` of `service` in a list, or null. */
export function deviceAt(list: GxDevices, unit: number, service?: string): VictronDevice | null {
  return list.devices.find((d) => d.unit === unit && (!service || d.service === service)) ?? null;
}
