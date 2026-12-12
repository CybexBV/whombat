import { describe, expect, it } from 'vitest';
import {
  decodeModbusWords,
  encodeModbusWords,
  isReadOnlyModbusFc,
  MODBUS_FC,
  MODBUS_LIMITS,
  modbusReadFunctionCode,
  modbusWordCount,
  normalizeModbusValueType,
  packModbusBits,
  planModbusReadSpans,
  unpackModbusBits,
  validateModbusAddress,
  validateModbusRange,
} from './modbus.js';

describe('Modbus pure codec, bit packing, span planning, and validation', () => {
  it('normalizes short and long register types and word counts', () => {
    expect(normalizeModbusValueType('uint16')).toBe('u16');
    expect(normalizeModbusValueType('int32')).toBe('s32');
    expect(normalizeModbusValueType('float32')).toBe('f32');
    expect(modbusWordCount('u16')).toBe(1);
    expect(modbusWordCount('int16')).toBe(1);
    expect(modbusWordCount('u32')).toBe(2);
    expect(modbusWordCount('int32')).toBe(2);
    expect(modbusWordCount('f32')).toBe(2);
    expect(modbusWordCount('bool')).toBe(1);
    expect(isReadOnlyModbusFc(MODBUS_FC.readHolding)).toBe(true);
    for (const fc of [0x05, 0x06, 0x0f, 0x10, 0x16, 0x17]) expect(isReadOnlyModbusFc(fc)).toBe(false);
    expect(encodeModbusWords(Number.MAX_VALUE, 'float32')).toMatchObject({
      ok: false,
      reason: 'out_of_range',
    });
    expect(modbusReadFunctionCode('coil')).toBe(1);
    expect(modbusReadFunctionCode('discrete')).toBe(2);
    expect(modbusReadFunctionCode('holding')).toBe(3);
    expect(modbusReadFunctionCode('input')).toBe(4);
  });

  it('decodes all register types with scale, offset, word order, precision, and invalid-data guards', () => {
    expect(decodeModbusWords([215], 'u16', { scale: 0.1 })).toEqual({ ok: true, value: 21.5 });
    expect(decodeModbusWords([0xffec], 's16', { scale: 0.1 })).toEqual({ ok: true, value: -2 });
    expect(decodeModbusWords([0x0001, 0x0002], 'u32')).toEqual({ ok: true, value: 65538 });
    expect(decodeModbusWords([0x0002, 0x0001], 'uint32', { wordOrder: 'little' })).toEqual({
      ok: true,
      value: 65538,
    });
    expect(decodeModbusWords([0xffff, 0xfffe], 'int32')).toEqual({ ok: true, value: -2 });
    expect(decodeModbusWords([0x3f99, 0x999a], 'f32')).toEqual({ ok: true, value: 1.2 });
    expect(decodeModbusWords([0x999a, 0x3f99], 'f32', { wordOrder: 'little' })).toEqual({
      ok: true,
      value: 1.2,
    });
    expect(decodeModbusWords([100], 's16', { scale: 0.1, offset: -5, precision: 1 })).toEqual({
      ok: true,
      value: 5,
    });
    expect(
      decodeModbusWords([10, 212], 'int16', { wordOffset: 1, scale: 0.1, floatCleanup: 'fixed6' }),
    ).toEqual({
      ok: true,
      value: 21.2,
    });
    expect(decodeModbusWords([1], 'bool')).toEqual({ ok: true, value: true });
    expect(decodeModbusWords([0], 'bool')).toEqual({ ok: true, value: false });

    // Invalid data
    expect(decodeModbusWords([], 'u16')).toMatchObject({ ok: false, reason: 'missing_words' });
    expect(decodeModbusWords([0x0001], 'u32')).toMatchObject({ ok: false, reason: 'missing_words' });
    expect(decodeModbusWords([0x7fc0, 0x0000], 'f32')).toMatchObject({ ok: false, reason: 'non_finite' });
    expect(decodeModbusWords([0x7f80, 0x0000], 'f32')).toMatchObject({ ok: false, reason: 'non_finite' });
    expect(decodeModbusWords([70_000], 'u16', { strictWords: true })).toMatchObject({
      ok: false,
      reason: 'invalid_word',
    });
    expect(decodeModbusWords([10], 'u16', { scale: 0 })).toMatchObject({
      ok: false,
      reason: 'invalid_scale',
    });
  });

  it('encodes back with strict step checking or profile rounding and bounds checks', () => {
    expect(encodeModbusWords(21.5, 's16', { scale: 0.1 })).toEqual({ ok: true, words: [215] });
    expect(encodeModbusWords(-2, 's16', { scale: 0.1 })).toEqual({ ok: true, words: [0xffec] });
    expect(encodeModbusWords(65538, 'u32')).toEqual({ ok: true, words: [1, 2] });
    expect(encodeModbusWords(65538, 'u32', { wordOrder: 'little' })).toEqual({ ok: true, words: [2, 1] });
    expect(encodeModbusWords(true, 'bool')).toEqual({ ok: true, words: [1] });
    const f = encodeModbusWords(1.2, 'f32');
    expect(f.ok).toBe(true);
    if (f.ok) expect(decodeModbusWords(f.words, 'f32')).toEqual({ ok: true, value: 1.2 });

    expect(encodeModbusWords(21.25, 's16', { scale: 0.1, exactStep: true })).toMatchObject({
      ok: false,
      reason: 'off_step',
    });
    expect(encodeModbusWords(21.25, 's16', { scale: 0.1, exactStep: false })).toEqual({
      ok: true,
      words: [213],
    });
    expect(encodeModbusWords(-1, 'u16')).toMatchObject({ ok: false, reason: 'out_of_range' });
    expect(encodeModbusWords(1 as unknown as boolean, 'bool')).toMatchObject({
      ok: false,
      reason: 'wrong_type',
    });
  });

  it('packs and unpacks Modbus coils LSB-first without Buffer', () => {
    const bits = [true, false, true, true, false, false, false, false, true, true];
    const packed = packModbusBits(bits);
    expect(Array.from(packed)).toEqual([0b00001101, 0b00000011]);
    expect(unpackModbusBits(packed, bits.length)).toEqual(bits);
  });

  it('plans read spans both strictly contiguous (Home) and gap-bridged (Whombat)', () => {
    const items = [
      { unitId: 1, table: 'input' as const, address: 0, type: 's16' as const },
      { unitId: 1, table: 'input' as const, address: 1, type: 's16' as const },
      { unitId: 1, table: 'input' as const, address: 4, type: 'f32' as const },
      { unitId: 1, table: 'input' as const, address: 40, type: 's16' as const },
      { unitId: 2, table: 'input' as const, address: 0, type: 'u16' as const },
    ];

    // Home strict contiguous mode (maxGap: 0, grouped by unitId)
    const strict = planModbusReadSpans(items, { maxGap: 0, groupByUnit: true });
    expect(strict.map((s) => [s.unitId, s.table, s.start, s.count, s.items.length])).toEqual([
      [1, 'input', 0, 2, 2],
      [1, 'input', 4, 2, 1],
      [1, 'input', 40, 1, 1],
      [2, 'input', 0, 1, 1],
    ]);

    // Whombat gap-bridged mode (maxGap: 8, maxRegisters: 64, single unit)
    const bridged = planModbusReadSpans(items.slice(0, 4), {
      maxGap: 8,
      maxRegisters: 64,
      groupByUnit: false,
    });
    expect(bridged.map((s) => [s.table, s.start, s.count, s.items.length])).toEqual([
      ['input', 0, 6, 3],
      ['input', 40, 1, 1],
    ]);
  });

  it('validates ranges and declarative addresses', () => {
    expect(validateModbusRange(0, 125, MODBUS_LIMITS.readRegisters)).toEqual({ ok: true });
    expect(validateModbusRange(65535, 2, MODBUS_LIMITS.readRegisters)).toMatchObject({
      ok: false,
      reason: 'address_overflow',
    });
    expect(validateModbusRange(0, 126, MODBUS_LIMITS.readRegisters)).toMatchObject({
      ok: false,
      reason: 'invalid_quantity',
    });

    expect(
      validateModbusAddress({ table: 'holding', address: 100, type: 's16', scale: 0.1 }, { writable: true }),
    ).toEqual([]);
    expect(
      validateModbusAddress(
        { table: 'input', address: 65535, type: 'u32', scale: 0 },
        { writable: true },
      ).map((i) => i.code),
    ).toEqual(['read_only_table', 'address_out_of_bounds', 'invalid_scale']);
    expect(validateModbusAddress({ table: 'coil', address: 1, type: 'u16' }).map((i) => i.code)).toEqual([
      'bit_table_type',
    ]);
  });
});
