/**
 * Victron's register list as Whombat reads it (docs/decisions/victron.md): the GX's own `attributes.csv`, generated into
 * `registers.gen.ts`. A register belongs to a service (`vebus`, `battery`, `system` …); the GX answers for every device
 * of that service at the device's unit id. A value is its raw number divided by the register's scale; a string is two
 * characters a register, the first in the high byte. The GX answers 0 for a value it doesn't have, so 0 alone never
 * proves anything: a reading is only used when its device was found.
 */
import { VICTRON_REGISTER_ROWS, type VictronRegisterRow } from './registers.gen';

export type VictronType = VictronRegisterRow[3];

export interface VictronChoice {
  value: number;
  label: string;
}

export interface VictronRegister {
  service: string;
  /** The D-Bus path (`/Ac/ActiveIn/CurrentLimit`); '' for a reserved block. */
  path: string;
  address: number;
  type: VictronType;
  /** In registers. */
  size: number;
  /** The raw value is the value times this (`10` for 0.1 V steps, `-10` for consumed amp hours). */
  scale: number;
  writable: boolean;
  /** Its unit in Whombat's words (`V`, `A`, `°C`), or null. */
  unit: string | null;
  /** Coded values and their words (`0=Off;1=On`), or null. */
  choices: readonly VictronChoice[] | null;
}

const UNITS: Readonly<Record<string, string | null>> = {
  'V AC': 'V',
  'V DC': 'V',
  V: 'V',
  'A AC': 'A',
  'A DC': 'A',
  A: 'A',
  W: 'W',
  VA: 'VA',
  kWh: 'kWh',
  Wh: 'Wh',
  Ah: 'Ah',
  '%': '%',
  Hz: 'Hz',
  'Degrees celsius': '°C',
  Degrees: '°',
  'Decimal degrees': '°',
  s: 's',
  seconds: 's',
  Seconds: 's',
  hour: 'h',
  day: 'days',
  'm/s': 'm/s',
  'W/m2': 'W/m²',
  'm3/h': 'm³/h',
  m3: 'm³',
  count: null,
  timestamp: null,
  config_idx: null,
};

function parseChoices(words: string): VictronChoice[] | null {
  if (!/^\s*-?\d+\s*=/.test(words)) return null;
  const out: VictronChoice[] = [];
  for (const part of words.split(';')) {
    const m = /^\s*(-?\d+)\s*=\s*(.+?)\s*$/.exec(part);
    if (m) out.push({ value: Number(m[1]), label: m[2] as string });
  }
  return out.length ? out : null;
}

function unitOf(words: string): string | null {
  const w = words.trim();
  if (!w || parseChoices(w)) return null;
  return Object.hasOwn(UNITS, w) ? (UNITS[w] ?? null) : w.length <= 8 ? w : null;
}

/** Every register block, by service, in address order. */
const BY_SERVICE = new Map<string, VictronRegister[]>();
for (const [service, path, address, type, size, scale, writable, words] of VICTRON_REGISTER_ROWS) {
  const list = BY_SERVICE.get(service) ?? [];
  list.push({
    service,
    path,
    address,
    type,
    size,
    scale,
    writable: writable === 1,
    unit: unitOf(words),
    // A relay's state is on or off: its contacts are open or closed by how it is set (normally open or closed).
    choices: /^\/Relay\/\d+\/State$/.test(path) ? parseChoices('0=Off;1=On') : parseChoices(words),
  });
  BY_SERVICE.set(service, list);
}
for (const list of BY_SERVICE.values()) {
  list.sort((a, b) => a.address - b.address);
  // A path listed twice keeps its first register's unit: Victron's list gives the EV charger's second session energy
  // register watts where the first, the same value, says kWh.
  const first = new Map<string, string | null>();
  for (const r of list) {
    if (!r.path || r.choices) continue;
    if (first.has(r.path)) r.unit = first.get(r.path) ?? r.unit;
    else first.set(r.path, r.unit);
  }
}

/** The services the register list knows (`vebus`, `battery` …). */
export const VICTRON_SERVICES: readonly string[] = [...BY_SERVICE.keys()].sort();

/** A service's registers in address order, reserved blocks included. */
export function serviceRegisters(service: string): readonly VictronRegister[] {
  return BY_SERVICE.get(service) ?? [];
}

const WIDTH: Readonly<Record<VictronType, number>> = {
  uint64: 4,
  int32: 3,
  uint32: 3,
  int16: 1,
  uint16: 1,
  string: 0,
  reserved: 0,
};

/**
 * The registers that hold `path` of `service`, the widest first, then the finest: a few values have a 16-bit register
 * and a later 32-bit one (an energy counter that would roll over at 655 kWh), or a second 16-bit one in coarser steps
 * (the grid setpoint in hundreds of watts past 32 kW). Empty when the list doesn't have it.
 */
export function registersFor(service: string, path: string): VictronRegister[] {
  return serviceRegisters(service)
    .filter((r) => r.path === path)
    .sort(
      (a, b) =>
        WIDTH[b.type] - WIDTH[a.type] || Math.abs(b.scale) - Math.abs(a.scale) || b.address - a.address,
    );
}

/** The first register of a service that isn't reserved: what a scan reads to see whether a unit has one. */
export function probeRegister(service: string): VictronRegister | null {
  return serviceRegisters(service).find((r) => r.type !== 'reserved') ?? null;
}

/* Values ------------------------------------------------------------------------------------------- */

export type VictronRaw = number | string;

/** The raw value of a register from its words (high word first). */
export function rawOf(reg: VictronRegister, words: readonly number[]): VictronRaw | null {
  if (words.length < reg.size) return null;
  switch (reg.type) {
    case 'uint16':
      return words[0] as number;
    case 'int16': {
      const w = words[0] as number;
      return w >= 0x8000 ? w - 0x10000 : w;
    }
    case 'uint32':
      return (words[0] as number) * 0x10000 + (words[1] as number);
    case 'int32': {
      const v = (words[0] as number) * 0x10000 + (words[1] as number);
      return v >= 0x80000000 ? v - 0x100000000 : v;
    }
    case 'uint64': {
      let v = 0n;
      for (let i = 0; i < 4; i++) v = (v << 16n) | BigInt(words[i] as number);
      return Number(v);
    }
    case 'string': {
      const bytes: number[] = [];
      for (const w of words.slice(0, reg.size)) bytes.push(w >> 8, w & 0xff);
      const end = bytes.indexOf(0);
      return Buffer.from(end >= 0 ? bytes.slice(0, end) : bytes)
        .toString('latin1')
        .replace(/[^\x20-\x7e -ÿ]/g, '')
        .trim();
    }
    default:
      return null;
  }
}

/** A raw value as the value it stands for (divided by the scale, rounded to what the scale can say). */
export function scaledValue(reg: VictronRegister, raw: VictronRaw | null): VictronRaw | null {
  if (raw === null || typeof raw === 'string') return raw;
  if (reg.scale === 1) return raw;
  const value = raw / reg.scale;
  const places = Math.max(0, Math.ceil(Math.log10(Math.abs(reg.scale))));
  return Number(value.toFixed(Math.min(places, 6)));
}

/** A coded value the register says nothing about (the GX's 0xFFFF filler where a device lacks it): unknown. */
export function knownChoice(reg: VictronRegister, value: VictronRaw | null): boolean {
  if (!reg.choices || value === null) return value !== null;
  return reg.choices.some((c) => c.value === value);
}

export class VictronValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VictronValueError';
  }
}

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  uint16: [0, 0xffff],
  int16: [-0x8000, 0x7fff],
  uint32: [0, 0xffffffff],
  int32: [-0x80000000, 0x7fffffff],
};

/**
 * The words to write `value` to a register. A value the scale can't say exactly (21.25 where the register holds tenths)
 * is refused, never rounded; so is one outside what the register can hold.
 */
export function wordsFor(reg: VictronRegister, value: number): number[] {
  if (!Number.isFinite(value)) throw new VictronValueError('That isn’t a number.');
  const exact = value * reg.scale;
  const raw = Math.round(exact);
  // Only floating-point noise is forgiven: a value that rounds onto another (a tiny limit onto 0, which a VE.Bus
  // inverter/charger takes as passthrough) is refused.
  if (Math.abs(exact - raw) > 1e-9 || (raw === 0 && value !== 0))
    throw new VictronValueError(`The GX takes this in steps of ${formatStep(1 / Math.abs(reg.scale))}.`);
  const range = RANGES[reg.type];
  if (!range) throw new VictronValueError('Whombat doesn’t write this kind of value.');
  if (raw < range[0] || raw > range[1]) throw new VictronValueError('That value is too large for the GX.');
  const unsigned = raw < 0 ? raw + (reg.size === 2 ? 0x100000000 : 0x10000) : raw;
  return reg.size === 2 ? [Math.floor(unsigned / 0x10000), unsigned % 0x10000] : [unsigned];
}

function formatStep(step: number): string {
  return Number(step.toPrecision(6)).toString();
}

/* Reading in spans --------------------------------------------------------------------------------- */

/** At most this many registers in one request (the GX's own limit is 125). */
export const SPAN_MAX = 120;

/**
 * Consecutive blocks of one service that can be read in one request: the GX refuses a request that touches an address
 * it doesn't map, so a span never crosses a gap. `wanted` keeps the blocks to read (reserved fillers inside a span are
 * read along and dropped); a span holds at most `SPAN_MAX` registers.
 */
export function spansOf(service: string, wanted: ReadonlySet<VictronRegister> | null): VictronRegister[][] {
  const regs = serviceRegisters(service);
  const spans: VictronRegister[][] = [];
  let run: VictronRegister[] = [];
  let runEnd = -1;
  let runWords = 0;
  const close = () => {
    // Fillers at either end are not worth reading.
    while (run.length && run[run.length - 1]?.type === 'reserved') run.pop();
    while (run.length && run[0]?.type === 'reserved') run.shift();
    if (run.some((r) => r.type !== 'reserved')) spans.push(run);
    run = [];
    runWords = 0;
  };
  for (const r of regs) {
    const want = r.type === 'reserved' || wanted === null || wanted.has(r);
    if (!want) {
      close();
      runEnd = -1;
      continue;
    }
    if (r.address !== runEnd || runWords + r.size > SPAN_MAX) close();
    run.push(r);
    runWords += r.size;
    runEnd = r.address + r.size;
  }
  close();
  return spans;
}
