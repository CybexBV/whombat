import { describe, expect, it } from 'vitest';
import { decodeCsvBytes, parseInfoOptions, parseNibeCsv } from './csv.js';
import {
  isPreselectedRegister,
  isWritableOwnerSetting,
  rawToCapabilityState,
  registerToCapability,
  selectMatterRegisterKeys,
} from './mapping.js';
import type { NibeRegister } from './schema.js';
import {
  decodeModbusWords,
  decodeNibeGwRaw32,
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
  '"Degree minutes";"Current degree minutes";40940;DM;s16;10;0;0;0;R',
  '"Degree minutes setpoint";"Writable DM";43005;DM;s16;10;-30000;3000;0;R/W',
  '"Start compressor";"Installer threshold";49300;DM;s16;10;-1000;-30;-60;R/W',
  '"BF1 Heat medium flow";"Flow sensor";40072;l/m;u16;10;0;0;0;R',
  '"Int. el.add. power";"Electrical addition power";43084;kW;s16;100;0;0;0;R',
  '"Current power";"Total power consumption";41778;W;u32;1;0;0;0;R',
  '"Heat Offset S1";"Offset of the heat curve";47011;;s8;1;-10;10;0;R/W',
  '"Temporary Lux";"Temporary luxury hot water (0=Off, 1=3 hours, 2=6 hours, 3=12 hours, 4=One time increase)";48132;;u8;1;0;4;0;R/W',
  '"Operating mode";"Menu 4: 0=Auto, 1=Manual, 2=Add. heat only";47370;;u8;1;0;2;0;R/W',
  '"Broken mode";"0=Auto, 1=Manual, 9=Invalid";47371;;u8;1;0;2;0;R/W',
  '"Unbounded with choices";"0=Off, 1=On";49001;;u8;1;0;0;0;R/W',
  '"Aux status counter";"Diagnostic counter";49999;;u16;1;0;0;0;R',
].join('\r\n');

// Made-up S-series USB export matching the real pump format: TAB-separated, numeric "Size of variable" (1..6),
// and untitled `id:NNNN` placeholders that must be dropped.
const S_SERIES_TSV = [
  'NIBE S1155 Modbus register export',
  'Title\tInfo\tID\tUnit\tSize of variable\tDivision factor\tMin value\tMax value\tDefault value\tMode\tRegister type',
  'Outdoor temperature (BT1)\tOutdoor sensor\t1\t°C\t2\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Supply line (BT2)\tSupply temp; climate 1\t5\t°C\t2\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Return line (BT3)\tReturn temp, climate 1\t7\t°C\t2\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Hot water top (BT7)\tHot water temp\t8\t°C\t2\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Room temperature (BT50)\tRoom sensor\t26\t°C\t2\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Current compressor frequency\tCompressor speed\t1046\tHz\t5\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Degree minutes\tSigned 32-bit degree minutes\t11\tDM\t3\t10\t-30000\t3000\t0\tR/W\tMODBUS_HOLDING_REGISTER',
  'Heat medium flow (BF1)\tFlow sensor\t40\tl/m\t5\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Electrical addition power\tAddition\t1027\tkW\t2\t100\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Current power\tInstantaneous power\t2166\tW\t6\t1\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Heating offset climate system 1\tCurve offset\t30\t\t1\t1\t-10\t10\t0\tR/W\tMODBUS_HOLDING_REGISTER',
  'More hot water\tMenu 2.1: 0=Off, 1=3h, 2=6h, 3=12h, 4=One time increase\t225\t\t4\t1\t0\t4\t0\tR/W\tMODBUS_HOLDING_REGISTER',
  // Same numeric address (1) in holding table vs input table: must stay distinct on Modbus TCP.
  'Start temp heating\tTarget start temp\t1\t°C\t2\t10\t150\t550\t350\tR/W\tMODBUS_HOLDING_REGISTER',
  // Untitled internal registers must be dropped.
  'id:40099\tInternal\t40099\t\t2\t1\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'id:9876\tInternal\t9876\t\t5\t1\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
].join('\n');

describe('Nibe value encoding, sentinels and scaling', () => {
  it('decodes and encodes signed and unsigned 8/16/32-bit integers and NibeGW word swap', () => {
    expect(decodeRawUnsigned32(0xf6, 's8')).toBe(-10);
    expect(decodeRawUnsigned32(0xf6, 'u8')).toBe(246);
    expect(decodeRawUnsigned32(0xffcc, 's16')).toBe(-52);
    expect(decodeRawUnsigned32(0xffcc, 'u16')).toBe(65_484);
    expect(decodeRawUnsigned32(0xffff_fc18, 's32')).toBe(-1000);
    expect(decodeRawUnsigned32(0x0001_86a0, 'u32')).toBe(100_000);

    // F-series 0x6A 32-bit reply polarity (register 48852):
    // 48852 = 1 (factory default) or unreadable -> low_first (no swap); 48852 = 0 -> high_first (words swapped).
    expect(decodeNibeGwRaw32(0x0001_86a0, 'u32', 'low_first')).toBe(100_000);
    expect(decodeNibeGwRaw32(0x86a0_0001, 'u32', 'high_first')).toBe(100_000);
    // Negative s32 (-125 = 0xFFFF_FF83): low_first arrives as 0xFFFF_FF83; high_first arrives as 0xFF83_FFFF.
    expect(decodeNibeGwRaw32(0xffff_ff83, 's32', 'low_first')).toBe(-125);
    expect(decodeNibeGwRaw32(0xff83_ffff, 's32', 'high_first')).toBe(-125);

    expect(encodeRawToUnsigned32(-10, 's8')).toBe(0xffff_fff6);
    expect(encodeRawToUnsigned32(-52, 's16')).toBe(0xffff_ffcc);
    expect(fitsSize(-128, 's8')).toBe(true);
    expect(fitsSize(128, 's8')).toBe(false);
    expect(fitsSize(0, 'u16')).toBe(true);
    expect(fitsSize(-1, 'u16')).toBe(false);
  });

  it('packs and unpacks 32-bit Modbus words with low_first default for reads and high_first for writes', () => {
    // Negative s32 (-125 = 0xFFFF_FF83): S-series returns low word first [0xFF83, 0xFFFF]
    expect(decodeModbusWords([0xff83, 0xffff], 's32')).toBe(-125);
    expect(decodeModbusWords([0xffff, 0xff83], 's32', 'high_first')).toBe(-125);
    // S-series expects high word first [0xFFFF, 0xFF83] on write
    expect(encodeModbusWords(-125, 's32')).toEqual([0xffff, 0xff83]);
    expect(encodeModbusWords(0x0001_0002, 'u32', 'high_first')).toEqual([0x0001, 0x0002]);
    expect(encodeModbusWords(0x0001_0002, 'u32', 'low_first')).toEqual([0x0002, 0x0001]);
  });

  it('recognizes documented disconnected sentinels for all six integer sizes including u8 255', () => {
    expect(isDisconnectedSentinel(-128, 's8')).toBe(true);
    expect(isDisconnectedSentinel(-127, 's8')).toBe(false);
    expect(isDisconnectedSentinel(255, 'u8')).toBe(true);
    expect(isDisconnectedSentinel(254, 'u8')).toBe(false);
    expect(isDisconnectedSentinel(-32_768, 's16')).toBe(true);
    expect(isDisconnectedSentinel(-2_147_483_648, 's32')).toBe(true);
    expect(isDisconnectedSentinel(0xffff, 'u16')).toBe(true);
    expect(isDisconnectedSentinel(0xffff_ffff, 'u32')).toBe(true);

    const makeSensor = (size: NibeRegister['size'], unit: string | null): NibeRegister => ({
      id: 100,
      title: 'Test sensor',
      info: '',
      unit,
      size,
      factor: 10,
      rawMin: null,
      rawMax: null,
      rawDefault: null,
      writable: false,
      registerType: 'input',
    });

    const now = Date.UTC(2026, 0, 15, 12, 0, 0);
    expect(rawToCapabilityState(makeSensor('s8', null), -128, now).available).toBe(false);
    expect(rawToCapabilityState(makeSensor('u8', '%'), 255, now).available).toBe(false);
    expect(rawToCapabilityState(makeSensor('s16', 'DM'), -32_768, now).available).toBe(false);
    expect(rawToCapabilityState(makeSensor('s32', 'DM'), -2_147_483_648, now).available).toBe(false);
    expect(rawToCapabilityState(makeSensor('u16', 'l/m'), 0xffff, now).available).toBe(false);
    expect(rawToCapabilityState(makeSensor('u32', 'W'), 0xffff_ffff, now).available).toBe(false);
    expect(rawToCapabilityState(makeSensor('u16', 'l/m'), 145, now)).toMatchObject({
      available: true,
      value: 14.5,
    });

    // A writable u8 setting that explicitly permits 0..255 keeps 255 valid.
    const boundedU8: NibeRegister = {
      ...makeSensor('u8', '%'),
      factor: 1,
      rawMin: 0,
      rawMax: 255,
      writable: true,
      registerType: 'holding',
    };
    expect(rawToCapabilityState(boundedU8, 255, now)).toMatchObject({ available: true, value: 255 });
  });

  it('applies division factor cleanly without floating-point noise', () => {
    expect(scaleValue(215, 10)).toBe(21.5);
    expect(scaleValue(-52, 10)).toBe(-5.2);
    expect(scaleValue(3, 10)).toBe(0.3);
    expect(scaleValue(1234, 100)).toBe(12.34);
    expect(scaleValue(1, 4)).toBe(0.25);
    expect(unscaleValue(21.5, 10)).toBe(215);
    expect(unscaleValue(-5.2, 10)).toBe(-52);
  });
});

describe('Nibe CSV/TSV export parser', () => {
  it('parses ModbusManager F-series CSV, rejects unparseable mode rows to read-only, and skips DM settings on preselection', () => {
    const parsed = parseNibeCsv(F_SERIES_CSV, { transport: 'nibegw' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.model).toBe('F1155-12');
    expect(parsed.registers).toHaveLength(18);

    const opMode = parsed.registers.find((r) => r.id === 47370);
    // "Menu 4: 0=Auto, 1=Manual, 2=Add. heat only" must NOT invent raw 4 = "0=Auto".
    expect(opMode?.options).toEqual([
      { raw: 0, label: 'Auto' },
      { raw: 1, label: 'Manual' },
      { raw: 2, label: 'Add. heat only' },
    ]);

    // Mode setting with explicit Min/Max (0..2) whose Info has `\d+=` rejected by strict parsing MUST stay read-only.
    const brokenMode = parsed.registers.find((r) => r.id === 47371);
    expect(brokenMode?.options).toBeUndefined();
    expect(brokenMode && isWritableOwnerSetting(brokenMode)).toBe(false);
    expect(brokenMode && registerToCapability('nibegw', brokenMode, false).readOnly).toBe(true);

    const lux = parsed.registers.find((r) => r.id === 48132);
    expect(lux?.options).toEqual([
      { raw: 0, label: 'Off' },
      { raw: 1, label: '3 hours' },
      { raw: 2, label: '6 hours' },
      { raw: 3, label: '12 hours' },
      { raw: 4, label: 'One time increase' },
    ]);

    // Unbounded R/W row (Min=0, Max=0) MUST NOT gain options or become writable through Info alone.
    const unbounded = parsed.registers.find((r) => r.id === 49001);
    expect(unbounded?.options).toBeUndefined();
    expect(unbounded && isWritableOwnerSetting(unbounded)).toBe(false);

    // Preselection includes read-only Degree minutes (40940), NOT writable DM setting (43005) or installer threshold (49300).
    const preselectedIds = parsed.registers.filter((r) => isPreselectedRegister(r)).map((r) => r.id);
    expect(preselectedIds).toEqual([
      40004, 40008, 40012, 40013, 40033, 43136, 40940, 40072, 43084, 41778, 47011, 48132,
    ]);
    expect(preselectedIds).not.toContain(43005);
    expect(preselectedIds).not.toContain(49300);
    expect(preselectedIds).not.toContain(49999);
    expect(preselectedIds).not.toContain(47370);
  });

  it('prefers plain/system-1 sensors over EP21-EP23/EP44-EP47 and keeps secondary offsets and DM step params out of preselection', () => {
    const csv = [
      'Title;Info;ID;Unit;Size;Factor;Min;Max;Default;Mode',
      '"BT1 Average outdoor temp";"24h average";40067;°C;s16;10;0;0;0;R',
      '"Supply line (BT2) climate system 4";"Supply temp climate system 4";40060;°C;s16;10;0;0;0;R',
      '"Supply line (EP23-BT2)";"Climate system 4 supply sensor";40061;°C;s16;10;0;0;0;R',
      '"Supply line (EP47-BT2)";"Climate system 8 supply sensor";40062;°C;s16;10;0;0;0;R',
      '"BT6 Hot water charging";"Hot water charging";40014;°C;s16;10;0;0;0;R',
      '"Requested compressor frequency";"Target speed";40782;Hz;u16;1;0;0;0;R',
      '"DM between add. steps";"Degree minutes between addition steps";49301;DM;s16;1;0;0;0;R',
      '"Heating offset climate system 2";"Curve offset S2";47012;;s8;1;-10;10;0;R/W',
      '"Heat Offset EP21";"Curve offset EP21";47013;;s8;1;-10;10;0;R/W',
      '"Heat Offset S1";"Heating curve offset";47011;;s8;1;-10;10;0;R/W',
      '"BT1 Outdoor temperature";"Outdoor sensor";40004;°C;s16;10;0;0;0;R',
      '"Supply line (BT2)";"Primary supply line";40008;°C;s16;10;0;0;0;R',
      '"BT7 Hot water top";"Hot water top";40013;°C;s16;10;0;0;0;R',
      '"Current compressor frequency";"Actual compressor speed";43136;Hz;u16;1;0;0;0;R',
    ].join('\n');

    const parsed = parseNibeCsv(csv, { transport: 'nibegw' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const matter = selectMatterRegisterKeys('nibegw', parsed.registers);
    expect([...matter]).toEqual(['reg:40004', 'reg:40008', 'reg:40013', 'reg:43136']);

    const preselected = parsed.registers.filter((r) => isPreselectedRegister(r)).map((r) => r.id);
    expect(preselected).not.toContain(40067);
    expect(preselected).not.toContain(40060);
    expect(preselected).not.toContain(40061);
    expect(preselected).not.toContain(40062);
    expect(preselected).not.toContain(40782);
    expect(preselected).not.toContain(49301);
    expect(preselected).not.toContain(47012);
    expect(preselected).not.toContain(47013);
    expect(preselected).toEqual(expect.arrayContaining([40004, 40008, 40013, 43136, 47011]));
  });

  it('parses TAB-separated S-series pump exports with numeric sizes 1..6 and drops untitled id:NNNN rows', () => {
    const parsed = parseNibeCsv(S_SERIES_TSV, { transport: 'modbus_tcp' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.model).toBe('S1155');
    // 13 titled registers imported; 2 untitled `id:NNNN` rows dropped.
    expect(parsed.registers).toHaveLength(13);
    expect(parsed.skippedRows).toBe(2);
    expect(parsed.registers.some((r) => r.id === 40099 || r.id === 9876)).toBe(false);

    // Verify all six numeric Size of variable codes: 1=s8, 2=s16, 3=s32, 4=u8, 5=u16, 6=u32.
    expect(parsed.registers.find((r) => r.id === 30)?.size).toBe('s8');
    expect(parsed.registers.find((r) => r.id === 1 && r.registerType === 'input')?.size).toBe('s16');
    expect(parsed.registers.find((r) => r.id === 11)?.size).toBe('s32');
    expect(parsed.registers.find((r) => r.id === 225)?.size).toBe('u8');
    expect(parsed.registers.find((r) => r.id === 1046)?.size).toBe('u16');
    expect(parsed.registers.find((r) => r.id === 2166)?.size).toBe('u32');

    // Verify Info containing semicolons/commas did not break tab parsing.
    expect(parsed.registers.find((r) => r.id === 5)?.info).toBe('Supply temp; climate 1');
    expect(parsed.registers.find((r) => r.id === 7)?.info).toBe('Return temp, climate 1');

    // Input 1 and Holding 1 stay distinct.
    const input1 = parsed.registers.find((r) => r.id === 1 && r.registerType === 'input');
    const holding1 = parsed.registers.find((r) => r.id === 1 && r.registerType === 'holding');
    expect(input1?.writable).toBe(false);
    expect(holding1?.writable).toBe(true);
    expect(holding1?.rawMin).toBe(150);
    expect(holding1?.rawMax).toBe(550);

    // Menu 2.1 prefix stripped properly on More hot water.
    const lux = parsed.registers.find((r) => r.id === 225);
    expect(lux?.options).toEqual([
      { raw: 0, label: 'Off' },
      { raw: 1, label: '3h' },
      { raw: 2, label: '6h' },
      { raw: 3, label: '12h' },
      { raw: 4, label: 'One time increase' },
    ]);
  });

  it('decodes Windows-1252 degree signs and UTF-8 BOM cleanly', () => {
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
        'Title\tRegister type\tRegister\tDivision factor\tUnit\tSize of variable\tMin value\tMax value\tDefault value\nBT1\tMODBUS_INPUT_REGISTER\t1\t10\t°C\t2\t0\t0\t0\n',
        'utf8',
      ),
    ]);
    expect(decodeCsvBytes(withBom).startsWith('Title\t')).toBe(true);
    const parsedBom = parseNibeCsv(withBom, { transport: 'modbus_tcp' });
    expect(parsedBom.ok).toBe(true);
  });

  it('rejects empty, headerless, or invalid export files', () => {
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

  it('requires explicit Min/Max for Info options and never invents option codes from prose', () => {
    expect(parseInfoOptions('0=Off, 1=On', 'u8', 1, null, null)).toBeUndefined();
    expect(parseInfoOptions('0=Off, 1=On', 'u8', 1, 0, 0)).toBeUndefined();
    expect(parseInfoOptions('Menu 4: set to 0 or 1', 'u8', 1, 0, 1)).toBeUndefined();
    expect(parseInfoOptions('0=Off, 1=On, 9=OutOfBounds', 'u8', 1, 0, 2)).toBeUndefined();
    expect(parseInfoOptions('Menu 4: 0=Auto, 1=Manual', 'u8', 1, 0, 1)).toEqual([
      { raw: 0, label: 'Auto' },
      { raw: 1, label: 'Manual' },
    ]);
    expect(parseInfoOptions('0: Off; 1: On', 'u8', 1, 0, 1)).toEqual([
      { raw: 0, label: 'Off' },
      { raw: 1, label: 'On' },
    ]);
  });
});
