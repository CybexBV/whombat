/**
 * Reading a Victron device's registers (docs/decisions/victron.md): one request per run of consecutive registers, as
 * long as the GX takes. An older GX lacks the newest registers and refuses a request that touches one (exception 2): such
 * a run is split until every register it has is read, and the ones it lacks are left out.
 */
import { ModbusError } from '../devices/modbus';
import {
  knownChoice,
  rawOf,
  registersFor,
  scaledValue,
  serviceRegisters,
  spansOf,
  type VictronRaw,
  type VictronRegister,
} from './map';
import { type ModbusLink, NO_ADDRESS, NOT_THERE, VictronError } from './session';

export function isException(err: unknown, code: number): boolean {
  return err instanceof ModbusError && err.reason === 'exception' && err.code === code;
}

/** A value as Whombat shows it. */
export interface VictronValue {
  value: VictronRaw | null;
  unit: string | null;
  /** A coded value's words (“Inverting”), or null. */
  label: string | null;
  writable: boolean;
}

function trim(span: readonly VictronRegister[]): VictronRegister[] {
  let a = 0;
  let b = span.length;
  while (a < b && span[a]?.type === 'reserved') a++;
  while (b > a && span[b - 1]?.type === 'reserved') b--;
  return span.slice(a, b);
}

async function readSpan(
  link: ModbusLink,
  unit: number,
  span: readonly VictronRegister[],
  out: Map<VictronRegister, number[]>,
): Promise<void> {
  const run = trim(span);
  const first = run[0];
  const last = run[run.length - 1];
  if (!first || !last) return;
  const start = first.address;
  try {
    const words = await link.read(unit, start, last.address + last.size - start);
    for (const r of run)
      if (r.type !== 'reserved') out.set(r, words.slice(r.address - start, r.address - start + r.size));
  } catch (err) {
    if (!isException(err, NO_ADDRESS)) throw err;
    if (run.length === 1) return;
    const half = Math.ceil(run.length / 2);
    await readSpan(link, unit, run.slice(0, half), out);
    await readSpan(link, unit, run.slice(half), out);
  }
}

/**
 * The words of `wanted` (every register of the service when null) at `unit`. Throws `VictronError('missing')` when the
 * GX says nothing of that kind is there.
 */
export async function readRegisters(
  link: ModbusLink,
  unit: number,
  service: string,
  wanted: ReadonlySet<VictronRegister> | null,
): Promise<Map<VictronRegister, number[]>> {
  const out = new Map<VictronRegister, number[]>();
  try {
    for (const span of spansOf(service, wanted)) await readSpan(link, unit, span, out);
  } catch (err) {
    if (isException(err, NOT_THERE))
      throw new VictronError('missing', 'That device isn’t on the GX any more.');
    throw err;
  }
  return out;
}

/** Alarms are 0 (none), 1 (a warning) or 2 (an alarm), whatever words the list gives them. */
const ALARM_WORDS: Readonly<Record<number, string>> = { 0: 'No alarm', 1: 'Warning', 2: 'Alarm' };

export function valueOfWords(reg: VictronRegister, words: readonly number[]): VictronValue {
  const value = scaledValue(reg, rawOf(reg, words));
  if (reg.path.startsWith('/Alarms/') && typeof value === 'number' && ALARM_WORDS[value]) {
    const label = reg.choices?.find((c) => c.value === value)?.label ?? ALARM_WORDS[value] ?? null;
    return { value, unit: null, label, writable: reg.writable };
  }
  const known = knownChoice(reg, value);
  // An error code Victron's list doesn't name yet (VE.Bus error 11) is still an error: its number is kept.
  const code = /\/(VebusError|ErrorCode)$/.test(reg.path);
  return {
    value: reg.choices && !known && !code ? null : value,
    unit: reg.unit,
    label: reg.choices && known ? (reg.choices.find((c) => c.value === value)?.label ?? null) : null,
    writable: reg.writable,
  };
}

/**
 * Values by path at `unit`: the paths asked for (every path of the service when null). Where a value has a 16-bit and a
 * 32-bit register, the widest the GX has wins. Paths the GX doesn't have are left out.
 */
export async function readValues(
  link: ModbusLink,
  unit: number,
  service: string,
  paths: readonly string[] | null,
): Promise<Record<string, VictronValue>> {
  const wanted = paths ? new Set(paths.flatMap((p) => registersFor(service, p))) : null;
  if (wanted && wanted.size === 0) return {};
  const words = await readRegisters(link, unit, service, wanted);
  const out: Record<string, VictronValue> = {};
  const order = paths ?? [...new Set(serviceRegisters(service).map((r) => r.path))].filter(Boolean);
  for (const path of order) {
    const reg = registersFor(service, path).find((r) => words.has(r));
    if (reg) out[path] = valueOfWords(reg, words.get(reg) as number[]);
  }
  return out;
}

/** A number from read values, or null. */
export function num(values: Readonly<Record<string, VictronValue>>, path: string): number | null {
  const v = values[path]?.value;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** A string from read values (trimmed), or null when empty. */
export function text(values: Readonly<Record<string, VictronValue>>, path: string): string | null {
  const v = values[path]?.value;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}
