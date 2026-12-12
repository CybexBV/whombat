/**
 * Register values as numbers and back (docs/decisions/one-whombat-devices.md): the types a device profile names
 * (`u16`, `s16`, `u32`, `s32`, `f32`, `bool`), the word order of the 32-bit ones (`big`: the high word first, the
 * Modbus habit; `little`: the low word first) and a scale (the raw value times the scale is the reading: 215 × 0.1 =
 * 21.5 °C). Pure; delegates wire conversion and JSON pointer traversal to `@whombat/core/devices`.
 */
import { atJsonPointer, setJsonPointer, tidyNumber } from '@whombat/core/devices/framework';
import {
  decodeModbusWords,
  encodeModbusWords,
  type ModbusValueType,
  type ModbusWordOrder,
  modbusWordCount,
} from '@whombat/core/devices/modbus';

export type RegisterType = ModbusValueType;
export type WordOrder = ModbusWordOrder;

export class ValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

/** How many 16-bit registers a value of the type takes. */
export function registersFor(type: RegisterType): 1 | 2 {
  return modbusWordCount(type);
}

/** Rounds away the float noise of a scale (21.500000000000004 → 21.5). */
export function tidy(n: number): number {
  return tidyNumber(n);
}

/** The value of `words` (or one bit) as the profile describes it, scaled. */
export function decodeRegisters(
  words: readonly number[],
  type: RegisterType,
  options: { wordOrder?: WordOrder; scale?: number } = {},
): number | boolean {
  const res = decodeModbusWords(words, type, {
    ...(options.wordOrder !== undefined ? { wordOrder: options.wordOrder } : {}),
    ...(options.scale !== undefined ? { scale: options.scale } : {}),
    floatCleanup: 'tidy',
  });
  if (!res.ok) throw new ValueError(res.message);
  return res.value;
}

/** The registers that hold `value` (unscaled first: 21.5 with scale 0.1 is 215). Throws `ValueError`. */
export function encodeRegisters(
  value: number | boolean,
  type: RegisterType,
  options: { wordOrder?: WordOrder; scale?: number } = {},
): number[] {
  const res = encodeModbusWords(value, type, {
    ...(options.wordOrder !== undefined ? { wordOrder: options.wordOrder } : {}),
    ...(options.scale !== undefined ? { scale: options.scale } : {}),
    exactStep: true,
  });
  if (!res.ok) throw new ValueError(res.message);
  return res.words;
}

/**
 * The value at a JSON pointer (RFC 6901: `/a/0/b`, `~1` is `/`, `~0` is `~`; `''` is the whole document), or
 * undefined when it isn't there.
 */
export function atPointer(doc: unknown, pointer: string): unknown {
  return atJsonPointer(doc, pointer);
}

/** A copy of `doc` with `value` at `pointer` (objects made on the way; arrays only by index). */
export function withPointer(doc: unknown, pointer: string, value: unknown): unknown {
  const res = setJsonPointer(doc, pointer, value);
  if (!res.ok) throw new ValueError(`${pointer} isn’t a usable place.`);
  return res.value;
}
