import { describe, expect, it } from 'vitest';
import { decodeCsvBytes, parseInfoOptions, parseNibeCsv } from './csv.js';
import { isPreselectedRegister, isWritableOwnerSetting } from './mapping.js';
import {
  decodeModbusWords,
  decodeRawUnsigned32,
  encodeModbusWords,
  encodeRawToUnsigned32,
  fitsSize,
  isDisconnectedSentinel,
  scaleValue,
  unscaleValue,
} from './value.js';

const F_SERIES_CSV = [
  'NIBE ModbusManager',
  'Model: F1155-12',
  'Date: 2026-01-15',
  '',
  'Title;Info;ID;Unit;Size;Factor;Min;Max;Default;Mode',
  '"BT1 Outdoor temperature";"Outdoor temp sensor";40004;°C;s16;10;0;0;0;R',
  '"BT2 Supply temp S1";"Supply line temperature";40008;°C;s16;10;0;0;0;R',
  '"BT3 Return temp";"Return line temperature";40012;°C;s16;10;0;0;0;R',
  '"BT7 Hot water top";"Hot water top temperature";40013;°C;s16;10;0;0;0;R',
  '"BT50 Room temp S1";"Room temperature sensor";40033;°C;s16;10;0;0;0;R',
  '"Current compressor frequency";"Compressor frequency";43136;Hz;u16;1;0;0;0;R',
  '"Degree minutes";"Calculated degree minutes";43005;DM;s16;10;-30000;3000;0;R/W',
  '"BF1 Heat medium flow";"Flow sensor";40072;l/m;u16;10;0;0;0;R',
  '"Int. el.add. power";"Electrical addition power";43084;kW;s16;100;0;0;0;R',
  '"Current power";"Total power consumption";41778;W;u32;1;0;0;0;R',
  '"Heat Offset S1";"Offset of the heat curve";47011;;s8;1;-10;10;0;R/W',
  '"Temporary Lux";"Temporary luxury hot water (0=Off, 1=3 hours, 2=6 hours, 3=12 hours, 4=One time increase)";48132;;u8;1;0;4;0;R/W',
  '"Hot water comfort mode";"Menu 2.2 (0=Economy, 1=Normal, 2=Luxury)";47041;;u8;1;0;2;1;R/W',
  '"Installer note register";"Writable without bounds";49001;;u16;1;0;0;0;R/W',
  '"Aux status counter";"Diagnostic counter";49999;;u16;1;0;0;0;R',
].join('\r\n');

const S_SERIES_CSV = [
  'NIBE S1155 Modbus register export',
  'Title;Register type;Register;Division factor;Unit;Size of variable;Min value;Max value;Default value;Info',
  'Outdoor temperature (BT1);MODBUS_INPUT_REGISTER;1;10;°C;s16;0;0;0;Outdoor sensor',
  'Supply line (BT2);MODBUS_INPUT_REGISTER;5;10;°C;s16;0;0;0;Supply temperature',
  'Return line (BT3);MODBUS_INPUT_REGISTER;7;10;°C;s16;0;0;0;Return temperature',
  'Hot water top (BT7);MODBUS_INPUT_REGISTER;8;10;°C;s16;0;0;0;Hot water temperature',
  'Room temperature (BT50);MODBUS_INPUT_REGISTER;26;10;°C;s16;0;0;0;Room sensor',
  'Current compressor frequency;MODBUS_INPUT_REGISTER;1046;10;Hz;u16;0;0;0;Compressor speed',
  'Degree minutes;MODBUS_HOLDING_REGISTER;11;10;DM;s16;-30000;3000;0;Degree minutes',
  'Heat medium flow (BF1);MODBUS_INPUT_REGISTER;40;10;l/m;u16;0;0;0;Flow sensor',
  'Electrical addition power;MODBUS_INPUT_REGISTER;1027;100;kW;s16;0;0;0;Addition',
  'Current power;MODBUS_INPUT_REGISTER;2166;1;W;u32;0;0;0;Instantaneous power',
  'Heating offset climate system 1;MODBUS_HOLDING_REGISTER;30;1;;s8;-10;10;0;Curve offset',
  'More hot water;MODBUS_HOLDING_REGISTER;225;1;;u8;0;4;0;0=Off, 1=3h, 2=6h, 3=12h, 4=One time increase',
  // Same numeric address (1) in holding table vs input table: must stay distinct on Modbus TCP.
  'Start temp heating;MODBUS_HOLDING_REGISTER;1;10;°C;s16;150;550;350;Target start temp',
].join('\n');

describe('Nibe value encoding and scaling', () => {
  it('decodes and encodes signed and unsigned 8/16/32-bit integers', () => {
    expect(decodeRawUnsigned32(0xf6, 's8')).toBe(-10);
    expect(decodeRawUnsigned32(0xf6, 'u8')).toBe(246);
    expect(decodeRawUnsigned32(0xffcc, 's16')).toBe(-52);
    expect(decodeRawUnsigned32(0xffcc, 'u16')).toBe(65_484);
    expect(decodeRawUnsigned32(0xffff_fc18, 's32')).toBe(-1000);
    expect(decodeRawUnsigned32(0x0001_86a0, 'u32')).toBe(100_000);

    expect(encodeRawToUnsigned32(-10, 's8')).toBe(0xffff_fff6);
    expect(encodeRawToUnsigned32(-52, 's16')).toBe(0xffff_ffcc);
    expect(fitsSize(-128, 's8')).toBe(true);
    expect(fitsSize(128, 's8')).toBe(false);
    expect(fitsSize(0, 'u16')).toBe(true);
    expect(fitsSize(-1, 'u16')).toBe(false);
  });

  it('packs and unpacks 32-bit Modbus words in both high_first and low_first order', () => {
    expect(encodeModbusWords(0x0001_0002, 'u32', 'high_first')).toEqual([0x0001, 0x0002]);
    expect(encodeModbusWords(0x0001_0002, 'u32', 'low_first')).toEqual([0x0002, 0x0001]);
    expect(decodeModbusWords([0x0001, 0x0002], 'u32', 'high_first')).toBe(0x0001_0002);
    expect(decodeModbusWords([0x0002, 0x0001], 'u32', 'low_first')).toBe(0x0001_0002);
    expect(decodeModbusWords([0xffff, 0xfc18], 's32', 'high_first')).toBe(-1000);
    expect(decodeModbusWords([0xfc18, 0xffff], 's32', 'low_first')).toBe(-1000);
  });

  it('applies division factor cleanly without floating-point noise and flags -32768 temp sentinels', () => {
    expect(scaleValue(215, 10)).toBe(21.5);
    expect(scaleValue(-52, 10)).toBe(-5.2);
    expect(scaleValue(3, 10)).toBe(0.3);
    expect(scaleValue(1234, 100)).toBe(12.34);
    expect(scaleValue(1, 4)).toBe(0.25);
    expect(unscaleValue(21.5, 10)).toBe(215);
    expect(unscaleValue(-5.2, 10)).toBe(-52);

    expect(isDisconnectedSentinel(-32_768, 's16', true)).toBe(true);
    expect(isDisconnectedSentinel(-32_768, 's16', false)).toBe(false);
    expect(isDisconnectedSentinel(-52, 's16', true)).toBe(false);
  });
});

describe('Nibe CSV export parser', () => {
  it('parses ModbusManager F-series CSV exports with metadata, options and preselection', () => {
    const parsed = parseNibeCsv(F_SERIES_CSV, { transport: 'nibegw' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.model).toBe('F1155-12');
    expect(parsed.registers).toHaveLength(15);

    const outdoor = parsed.registers.find((r) => r.id === 40004);
    expect(outdoor).toMatchObject({
      title: 'BT1 Outdoor temperature',
      unit: '°C',
      size: 's16',
      factor: 10,
      rawMin: null,
      rawMax: null,
      writable: false,
    });

    const offset = parsed.registers.find((r) => r.id === 47011);
    expect(offset).toMatchObject({
      size: 's8',
      factor: 1,
      rawMin: -10,
      rawMax: 10,
      writable: true,
    });

    const lux = parsed.registers.find((r) => r.id === 48132);
    expect(lux?.options).toEqual([
      { raw: 0, label: 'Off' },
      { raw: 1, label: '3 hours' },
      { raw: 2, label: '6 hours' },
      { raw: 3, label: '12 hours' },
      { raw: 4, label: 'One time increase' },
    ]);

    // Unbounded R/W row is kept as non-writable owner setting (downgraded to read-only).
    const unbounded = parsed.registers.find((r) => r.id === 49001);
    expect(unbounded?.writable).toBe(true);
    expect(unbounded && isWritableOwnerSetting(unbounded)).toBe(false);

    const preselectedIds = parsed.registers.filter((r) => isPreselectedRegister(r)).map((r) => r.id);
    expect(preselectedIds).toEqual([
      40004, 40008, 40012, 40013, 40033, 43136, 43005, 40072, 43084, 41778, 47011, 48132,
    ]);
    expect(preselectedIds).not.toContain(49999);
    expect(preselectedIds).not.toContain(47041);
  });

  it('parses S-series pump USB Modbus CSV exports and distinguishes input vs holding tables', () => {
    const parsed = parseNibeCsv(S_SERIES_CSV, { transport: 'modbus_tcp' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.model).toBe('S1155');
    expect(parsed.registers).toHaveLength(13);

    const input1 = parsed.registers.find((r) => r.id === 1 && r.registerType === 'input');
    const holding1 = parsed.registers.find((r) => r.id === 1 && r.registerType === 'holding');
    expect(input1?.writable).toBe(false);
    expect(holding1?.writable).toBe(true);
    expect(holding1?.rawMin).toBe(150);
    expect(holding1?.rawMax).toBe(550);

    const lux = parsed.registers.find((r) => r.id === 225);
    expect(lux?.options).toHaveLength(5);
    expect(lux && isPreselectedRegister(lux)).toBe(true);
  });

  it('decodes Windows-1252 degree signs and UTF-8 BOM cleanly', () => {
    // Windows-1252 byte 0xB0 is '°'
    const latin1 = Uint8Array.from([
      ...Buffer.from(
        'Title;Info;ID;Unit;Size;Factor;Min;Max;Default;Mode\nBT1 Outdoor;Outdoor;40004;',
        'ascii',
      ),
      0xb0,
      ...Buffer.from('C;s16;10;0;0;0;R\n', 'ascii'),
    ]);
    const parsed = parseNibeCsv(latin1, { transport: 'nibegw' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.registers[0]?.unit).toBe('°C');

    const withBom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(
        'Title,Register type,Register,Division factor,Unit,Size of variable,Min value,Max value,Default value\nBT1,MODBUS_INPUT_REGISTER,1,10,°C,s16,0,0,0\n',
        'utf8',
      ),
    ]);
    expect(decodeCsvBytes(withBom).startsWith('Title,')).toBe(true);
    const parsedBom = parseNibeCsv(withBom, { transport: 'modbus_tcp' });
    expect(parsedBom.ok).toBe(true);
  });

  it('rejects empty, headerless, or invalid CSV files', () => {
    expect(parseNibeCsv('', { transport: 'nibegw' }).ok).toBe(false);
    expect(parseNibeCsv('Name;Value\nFoo;123\n', { transport: 'nibegw' }).ok).toBe(false);
    expect(
      parseNibeCsv(
        'Title;Info;ID;Unit;Size;Factor;Min;Max;Default;Mode\nBad;;notanumber;°C;s16;10;0;0;0;R\n',
        {
          transport: 'nibegw',
        },
      ).ok,
    ).toBe(false);
  });

  it('ignores non-option prose in Info and enforces bounds on parsed options', () => {
    expect(parseInfoOptions('Menu 2.2: set value', 'u8', 1, 0, 10)).toBeUndefined();
    expect(parseInfoOptions('0=Off, 1=On, 9=InvalidAboveMax', 'u8', 1, 0, 2)).toBeUndefined();
    expect(parseInfoOptions('0: Off; 1: On', 'u8', 1, 0, 1)).toEqual([
      { raw: 0, label: 'Off' },
      { raw: 1, label: 'On' },
    ]);
  });
});
