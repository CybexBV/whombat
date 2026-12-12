/**
 * `@whombat/core/devices/modbus` — pure, dependency-free Modbus TCP register/bit codec, read-span
 * planner, protocol limits, exception tables, and address validation shared between Whombat and
 * Whombat Home (docs/platform/plan.md, docs/decisions/shared-platform.md).
 *
 * Uses only standard ES2023 `DataView` / `Uint8Array` (no `Buffer`, no `node:*`). Carries only
 * pure wire encoding/decoding and hardware validation: TCP sockets, polling loops, destination
 * rules, approvals, and write guards stay in each product.
 */
import { type DeviceValidationIssue, isUint16Word, roundTo, tidyNumber } from './framework.js';

/* Protocol constants and limits ------------------------------------------------------------------ */

export const MODBUS_DEFAULT_PORT = 502;
export const MODBUS_DEFAULT_UNIT_ID = 1;
/** Conservative per-request register cap (protocol max is 125; many gateways cap at 120). */
export const MODBUS_MAX_REGISTERS_PER_READ = 120;

export const MODBUS_FC = {
  readCoils: 0x01,
  readDiscrete: 0x02,
  readHolding: 0x03,
  readInput: 0x04,
} as const;

export const MODBUS_READ_ONLY_FCS: ReadonlySet<number> = new Set([
  MODBUS_FC.readCoils,
  MODBUS_FC.readDiscrete,
  MODBUS_FC.readHolding,
  MODBUS_FC.readInput,
]);

/** Modbus protocol bounds per single PDU request. */
export const MODBUS_LIMITS = {
  readBits: 2000,
  readRegisters: 125,
  writeBits: 1968,
  writeRegisters: 123,
  address: 0xffff,
  maxUnitId: 255,
} as const;

/** Machine-readable Modbus exception names by exception code. */
export const MODBUS_EXCEPTION_NAMES: Readonly<Record<number, string>> = {
  1: 'illegal_function',
  2: 'illegal_data_address',
  3: 'illegal_data_value',
  4: 'slave_device_failure',
  5: 'acknowledge',
  6: 'slave_device_busy',
  8: 'memory_parity_error',
  10: 'gateway_path_unavailable',
  11: 'gateway_target_failed',
};

/** Plain-English Modbus exception descriptions (lower-case fragments for error sentences). */
export const MODBUS_EXCEPTION_DESCRIPTIONS: Readonly<Record<number, string>> = {
  1: 'it doesn’t support that kind of request',
  2: 'that address doesn’t exist on it',
  3: 'it refused that value',
  4: 'the device reported a failure',
  5: 'it is still working on it',
  6: 'it is busy',
  8: 'its memory failed a parity check',
  10: 'the gateway has no path to the device',
  11: 'the device behind the gateway didn’t answer',
};

/* Tables, value types, and word counts ----------------------------------------------------------- */

export type ModbusTable = 'holding' | 'input' | 'coil' | 'discrete';
export type ModbusWriteTable = 'holding' | 'coil';
export type ModbusValueType = 'u16' | 's16' | 'u32' | 's32' | 'f32' | 'bool';
export type ModbusLongValueType = 'uint16' | 'int16' | 'uint32' | 'int32' | 'float32' | 'bool';
export type ModbusAnyValueType = ModbusValueType | ModbusLongValueType;
export type ModbusWordOrder = 'big' | 'little';

const LONG_TO_SHORT: Readonly<Record<ModbusAnyValueType, ModbusValueType>> = {
  u16: 'u16',
  uint16: 'u16',
  s16: 's16',
  int16: 's16',
  u32: 'u32',
  uint32: 'u32',
  s32: 's32',
  int32: 's32',
  f32: 'f32',
  float32: 'f32',
  bool: 'bool',
};

export function normalizeModbusValueType(type: ModbusAnyValueType): ModbusValueType {
  return LONG_TO_SHORT[type];
}

export function isBitModbusTable(table: ModbusTable): boolean {
  return table === 'coil' || table === 'discrete';
}

export function isReadOnlyModbusFc(fc: number): boolean {
  return MODBUS_READ_ONLY_FCS.has(fc);
}

export function modbusReadFunctionCode(table: ModbusTable): number {
  switch (table) {
    case 'coil':
      return MODBUS_FC.readCoils;
    case 'discrete':
      return MODBUS_FC.readDiscrete;
    case 'holding':
      return MODBUS_FC.readHolding;
    case 'input':
      return MODBUS_FC.readInput;
  }
}

/** Number of 16-bit Modbus registers occupied by a value of `type`. */
export function modbusWordCount(type: ModbusAnyValueType): 1 | 2 {
  const short = normalizeModbusValueType(type);
  return short === 'u32' || short === 's32' || short === 'f32' ? 2 : 1;
}

/* Pure bit packing / unpacking ------------------------------------------------------------------- */

/** Unpacks Modbus coil/discrete bit bytes (LSB first per byte) into `count` booleans. */
export function unpackModbusBits(bytes: ArrayLike<number>, count: number): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < count; i += 1) {
    const byte = (bytes[i >> 3] ?? 0) & 0xff;
    out.push(((byte >> (i & 7)) & 1) === 1);
  }
  return out;
}

/** Packs booleans into Modbus LSB-first coil bytes. */
export function packModbusBits(values: readonly boolean[]): Uint8Array {
  const out = new Uint8Array(Math.ceil(values.length / 8));
  for (let i = 0; i < values.length; i += 1) {
    if (values[i]) {
      out[i >> 3] = (out[i >> 3] ?? 0) | (1 << (i & 7));
    }
  }
  return out;
}

/* Pure register decoding and encoding (zero Buffer dependency) ----------------------------------- */

export interface ModbusDecodeOptions {
  /** Word order for 32-bit types (`big` = high word first, default). */
  readonly wordOrder?: ModbusWordOrder;
  /** Multiplicative scale factor (`value = raw * scale + offset`, default `1`). */
  readonly scale?: number;
  /** Additive offset applied after `scale` (default `0`). */
  readonly offset?: number;
  /** Optional fixed decimal rounding; when omitted, applies float-noise cleanup. */
  readonly precision?: number;
  /**
   * Float-noise cleanup mode when `precision` is omitted:
   * - `'tidy'` (default): `toPrecision(12)` + 7-significant-digit `f32` normalization.
   * - `'fixed6'`: 6-decimal rounding (`Math.round(v * 1e6) / 1e6`).
   */
  readonly floatCleanup?: 'tidy' | 'fixed6';
  /** Starting word index inside `words` (default `0`). */
  readonly wordOffset?: number;
  /** When `true`, rejects words outside `0..65535` instead of masking `& 0xffff`. */
  readonly strictWords?: boolean;
}

export type ModbusDecodeResult =
  | { readonly ok: true; readonly value: number | boolean }
  | {
      readonly ok: false;
      readonly reason: 'missing_words' | 'invalid_word' | 'non_finite' | 'invalid_scale';
      readonly message: string;
    };

function readFloat32Be(hi: number, lo: number): number {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setUint16(0, hi & 0xffff, false);
  view.setUint16(2, lo & 0xffff, false);
  return view.getFloat32(0, false);
}

function writeFloat32Be(value: number): [number, number] {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setFloat32(0, value, false);
  return [view.getUint16(0, false), view.getUint16(2, false)];
}

/**
 * Decodes a typed Modbus value (`u16`, `s16`, `u32`, `s32`, `f32`, `bool`, or long aliases)
 * from raw 16-bit register words using pure `DataView` arithmetic.
 */
export function decodeModbusWords(
  words: ArrayLike<number>,
  type: ModbusAnyValueType,
  options: ModbusDecodeOptions = {},
): ModbusDecodeResult {
  const short = normalizeModbusValueType(type);
  const start = options.wordOffset ?? 0;
  const first = words[start];
  if (first === undefined) {
    return { ok: false, reason: 'missing_words', message: 'No register to read.' };
  }
  if (options.strictWords && !isUint16Word(first)) {
    return { ok: false, reason: 'invalid_word', message: `Invalid uint16 register word: ${first}` };
  }

  if (short === 'bool') {
    return { ok: true, value: first !== 0 };
  }

  const scale = options.scale ?? 1;
  const offset = options.offset ?? 0;
  if (!Number.isFinite(scale) || scale === 0 || !Number.isFinite(offset)) {
    return { ok: false, reason: 'invalid_scale', message: 'The register scale or offset is not usable.' };
  }

  let raw: number;
  const w0 = first & 0xffff;
  switch (short) {
    case 'u16':
      raw = w0;
      break;
    case 's16':
      raw = w0 >= 0x8000 ? w0 - 0x10000 : w0;
      break;
    case 'u32':
    case 's32':
    case 'f32': {
      const second = words[start + 1];
      if (second === undefined) {
        return { ok: false, reason: 'missing_words', message: 'A 32-bit value needs two registers.' };
      }
      if (options.strictWords && !isUint16Word(second)) {
        return { ok: false, reason: 'invalid_word', message: `Invalid uint16 register word: ${second}` };
      }
      const w1 = second & 0xffff;
      const order = options.wordOrder ?? 'big';
      const hi = order === 'big' ? w0 : w1;
      const lo = order === 'big' ? w1 : w0;
      if (short === 'f32') {
        raw = readFloat32Be(hi, lo);
        if (!Number.isFinite(raw)) {
          return { ok: false, reason: 'non_finite', message: 'The register doesn’t hold a number.' };
        }
        if ((options.floatCleanup ?? 'tidy') === 'tidy') {
          raw = Number.parseFloat(raw.toPrecision(7));
        }
      } else {
        const unsigned = hi * 0x10000 + lo;
        raw = short === 's32' && unsigned >= 0x8000_0000 ? unsigned - 0x1_0000_0000 : unsigned;
      }
      break;
    }
  }

  const scaled = raw * scale + offset;
  if (!Number.isFinite(scaled)) {
    return { ok: false, reason: 'non_finite', message: 'The register doesn’t hold a number.' };
  }
  if (options.precision !== undefined) {
    return { ok: true, value: roundTo(scaled, options.precision) };
  }
  if (options.floatCleanup === 'fixed6') {
    return { ok: true, value: roundTo(scaled, 6) };
  }
  return { ok: true, value: tidyNumber(scaled) };
}

export interface ModbusEncodeOptions {
  readonly wordOrder?: ModbusWordOrder;
  readonly scale?: number;
  readonly offset?: number;
  /**
   * When `true` (default), integer register types refuse values that do not land on an exact
   * step (`|round(unscaled) - unscaled| > 1e-6`). When `false`, rounds to the nearest raw integer.
   */
  readonly exactStep?: boolean;
  /** When `true`, allows booleans to be coerced to `1`/`0` for numeric register types. */
  readonly coerceBooleanToNumber?: boolean;
}

export type ModbusEncodeResult =
  | { readonly ok: true; readonly words: number[] }
  | {
      readonly ok: false;
      readonly reason: 'wrong_type' | 'invalid_scale' | 'off_step' | 'out_of_range' | 'non_finite';
      readonly message: string;
    };

const INT_BOUNDS: Readonly<Record<Exclude<ModbusValueType, 'f32' | 'bool'>, readonly [number, number]>> = {
  u16: [0, 0xffff],
  s16: [-0x8000, 0x7fff],
  u32: [0, 0xffff_ffff],
  s32: [-0x8000_0000, 0x7fff_ffff],
};

/**
 * Encodes a numeric or boolean value into 1 or 2 16-bit Modbus register words (or `[0]`/`[1]` for bool).
 * Pure wire encoder only — callers still own write permissions, limits, and device guards.
 */
export function encodeModbusWords(
  value: number | boolean,
  type: ModbusAnyValueType,
  options: ModbusEncodeOptions = {},
): ModbusEncodeResult {
  const short = normalizeModbusValueType(type);
  if (short === 'bool') {
    if (typeof value !== 'boolean') {
      return { ok: false, reason: 'wrong_type', message: 'This setting is on or off.' };
    }
    return { ok: true, words: [value ? 1 : 0] };
  }

  const numeric = typeof value === 'boolean' && options.coerceBooleanToNumber ? (value ? 1 : 0) : value;
  if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
    return { ok: false, reason: 'wrong_type', message: 'This setting is a number.' };
  }

  const scale = options.scale ?? 1;
  const offset = options.offset ?? 0;
  if (scale === 0 || !Number.isFinite(scale) || !Number.isFinite(offset)) {
    return { ok: false, reason: 'invalid_scale', message: 'The profile’s scale is not usable.' };
  }

  const unscaled = (numeric - offset) / scale;
  if (!Number.isFinite(unscaled)) {
    return { ok: false, reason: 'non_finite', message: 'This setting is a number.' };
  }

  const order = options.wordOrder ?? 'big';
  if (short === 'f32') {
    if (!Number.isFinite(Math.fround(unscaled))) {
      return {
        ok: false,
        reason: 'out_of_range',
        message: `${numeric} is outside what the device can hold.`,
      };
    }
    const [hi, lo] = writeFloat32Be(unscaled);
    return { ok: true, words: order === 'big' ? [hi, lo] : [lo, hi] };
  }

  const raw = Math.round(unscaled);
  if ((options.exactStep ?? true) && Math.abs(raw - unscaled) > 1e-6) {
    return {
      ok: false,
      reason: 'off_step',
      message: `${numeric} can’t be set exactly; it goes in steps of ${tidyNumber(scale)}.`,
    };
  }

  const [loBound, hiBound] = INT_BOUNDS[short];
  if (raw < loBound || raw > hiBound) {
    return { ok: false, reason: 'out_of_range', message: `${numeric} is outside what the device can hold.` };
  }

  if (short === 'u16') return { ok: true, words: [raw] };
  if (short === 's16') return { ok: true, words: [raw < 0 ? raw + 0x10000 : raw] };

  const unsigned = raw < 0 ? raw + 0x1_0000_0000 : raw;
  const hi = Math.floor(unsigned / 0x10000) & 0xffff;
  const lo = unsigned & 0xffff;
  return { ok: true, words: order === 'big' ? [hi, lo] : [lo, hi] };
}

/* Pure read-span coalescing ---------------------------------------------------------------------- */

export interface ModbusSpanItem {
  readonly unitId?: number;
  readonly table: ModbusTable;
  readonly address: number;
  readonly type: ModbusAnyValueType;
}

export interface ModbusReadSpan<T extends ModbusSpanItem> {
  readonly unitId: number;
  readonly table: ModbusTable;
  readonly start: number;
  readonly count: number;
  readonly items: T[];
}

export interface ModbusSpanOptions {
  /** Maximum unrequested register/bit gap bridged inside one span (`0` = strictly contiguous, default `0`). */
  readonly maxGap?: number;
  /** Maximum 16-bit registers per span (default `MODBUS_MAX_REGISTERS_PER_READ` = 120). */
  readonly maxRegisters?: number;
  /** Maximum coil/discrete bits per span (default `MODBUS_LIMITS.readBits` = 2000). */
  readonly maxBits?: number;
  /** Whether to partition spans by `unitId` as well as `table` (default `true`). */
  readonly groupByUnit?: boolean;
}

/**
 * Coalesces Modbus read descriptors into ordered read spans.
 * - Use `maxGap: 0` when unrequested addresses must never be touched (strictly contiguous).
 * - Use a small `maxGap` (e.g. `8`) for profiles where bridging small gaps cuts round-trips.
 */
export function planModbusReadSpans<T extends ModbusSpanItem>(
  items: readonly T[],
  options: ModbusSpanOptions = {},
): ModbusReadSpan<T>[] {
  if (items.length === 0) return [];
  const maxGap = Math.max(0, Math.trunc(options.maxGap ?? 0));
  const maxRegisters = Math.max(
    1,
    Math.min(MODBUS_LIMITS.readRegisters, options.maxRegisters ?? MODBUS_MAX_REGISTERS_PER_READ),
  );
  const maxBits = Math.max(1, Math.min(MODBUS_LIMITS.readBits, options.maxBits ?? MODBUS_LIMITS.readBits));
  const groupByUnit = options.groupByUnit ?? true;

  const sorted = [...items].sort((a, b) => {
    if (groupByUnit) {
      const ua = a.unitId ?? MODBUS_DEFAULT_UNIT_ID;
      const ub = b.unitId ?? MODBUS_DEFAULT_UNIT_ID;
      if (ua !== ub) return ua - ub;
    }
    const cmp = a.table.localeCompare(b.table);
    if (cmp !== 0) return cmp;
    return a.address - b.address;
  });

  const spans: ModbusReadSpan<T>[] = [];
  for (const item of sorted) {
    const unitId = groupByUnit ? (item.unitId ?? MODBUS_DEFAULT_UNIT_ID) : MODBUS_DEFAULT_UNIT_ID;
    const bits = isBitModbusTable(item.table);
    const size = bits ? 1 : modbusWordCount(item.type);
    const end = item.address + size;
    const cap = bits ? maxBits : maxRegisters;
    const prev = spans[spans.length - 1];

    if (
      prev &&
      (!groupByUnit || prev.unitId === unitId) &&
      prev.table === item.table &&
      item.address <= prev.start + prev.count + maxGap &&
      Math.max(prev.start + prev.count, end) - prev.start <= cap
    ) {
      const nextEnd = Math.max(prev.start + prev.count, end);
      spans[spans.length - 1] = {
        ...prev,
        count: nextEnd - prev.start,
        items: [...prev.items, item],
      };
    } else {
      spans.push({
        unitId,
        table: item.table,
        start: item.address,
        count: size,
        items: [item],
      });
    }
  }
  return spans;
}

/* Pure protocol and address validation ----------------------------------------------------------- */

export interface ModbusAddressSpec {
  readonly table: ModbusTable;
  readonly address: number;
  readonly type: ModbusAnyValueType;
  readonly unitId?: number;
  readonly scale?: number;
  readonly offset?: number;
  readonly wordOrder?: ModbusWordOrder;
}

export function validateModbusUnitId(unitId: number, maxUnitId: number = MODBUS_LIMITS.maxUnitId): boolean {
  return Number.isInteger(unitId) && unitId >= 0 && unitId <= maxUnitId;
}

export function validateModbusWord(word: number): boolean {
  return isUint16Word(word);
}

export type ModbusRangeValidation =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: 'invalid_address' | 'invalid_quantity' | 'address_overflow';
      readonly message: string;
    };

export function validateModbusRange(
  address: number,
  quantity: number,
  maxQuantity: number,
): ModbusRangeValidation {
  if (!Number.isInteger(address) || address < 0 || address > MODBUS_LIMITS.address) {
    return {
      ok: false,
      reason: 'invalid_address',
      message: `Address ${address} isn’t a Modbus address (0–65535).`,
    };
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity) {
    return {
      ok: false,
      reason: 'invalid_quantity',
      message: `A request reads or writes 1–${maxQuantity} values at once.`,
    };
  }
  if (address + quantity - 1 > MODBUS_LIMITS.address) {
    return {
      ok: false,
      reason: 'address_overflow',
      message: 'The values run past the last Modbus address.',
    };
  }
  return { ok: true };
}

/** Validates a declarative Modbus register/coil specification (table, address overflow, type compatibility, scale). */
export function validateModbusAddress(
  spec: ModbusAddressSpec,
  options: { readonly writable?: boolean; readonly maxUnitId?: number; readonly basePath?: string } = {},
): DeviceValidationIssue[] {
  const issues: DeviceValidationIssue[] = [];
  const base = options.basePath ?? 'modbus';
  const short = normalizeModbusValueType(spec.type);
  const bits = isBitModbusTable(spec.table);

  if (options.writable && spec.table !== 'holding' && spec.table !== 'coil') {
    issues.push({
      code: 'read_only_table',
      path: `${base}.table`,
      message: `${spec.table} registers can only be read; use a holding register or a coil.`,
    });
  }
  if (bits && short !== 'bool') {
    issues.push({
      code: 'bit_table_type',
      path: `${base}.type`,
      message: `A ${spec.table} address must use type bool.`,
    });
  }
  const width = bits ? 1 : modbusWordCount(short);
  if (
    !Number.isInteger(spec.address) ||
    spec.address < 0 ||
    spec.address + width - 1 > MODBUS_LIMITS.address
  ) {
    issues.push({
      code: 'address_out_of_bounds',
      path: `${base}.address`,
      message: 'The address is past the last Modbus register.',
    });
  }
  if (spec.unitId !== undefined && !validateModbusUnitId(spec.unitId, options.maxUnitId)) {
    issues.push({
      code: 'invalid_unit_id',
      path: `${base}.unitId`,
      message: `Unit id ${spec.unitId} is outside 0–${options.maxUnitId ?? MODBUS_LIMITS.maxUnitId}.`,
    });
  }
  if (spec.scale !== undefined && (!Number.isFinite(spec.scale) || spec.scale === 0)) {
    issues.push({
      code: 'invalid_scale',
      path: `${base}.scale`,
      message: 'The scale must be a finite number other than 0.',
    });
  }
  if (spec.offset !== undefined && !Number.isFinite(spec.offset)) {
    issues.push({
      code: 'invalid_offset',
      path: `${base}.offset`,
      message: 'The offset must be a finite number.',
    });
  }
  return issues;
}
