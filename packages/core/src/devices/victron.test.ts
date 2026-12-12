import { describe, expect, it } from 'vitest';
import { describeVictronEvcsModel, describeVictronGxModel, validateDeviceModelDescriptor } from './index.js';
import {
  decodeVictronBatteryLifeMode,
  decodeVictronBatteryState,
  decodeVictronDeviceEssMode,
  decodeVictronEvcsBlock,
  decodeVictronEvcsFirmware,
  decodeVictronEvcsMode,
  decodeVictronEvcsPosition,
  decodeVictronEvcsProbe,
  decodeVictronEvcsStatus,
  decodeVictronGxBatteryBlock,
  decodeVictronGxEssModeBlock,
  decodeVictronGxEssPowerBlock,
  decodeVictronGxPowerBlock,
  decodeVictronHub4Mode,
  decodeVictronInt16,
  decodeVictronInt32,
  decodeVictronInverterMode,
  decodeVictronMaxDischargeW,
  decodeVictronMaxFeedInW,
  decodeVictronRaw,
  decodeVictronRegister,
  decodeVictronStringBe,
  decodeVictronStringLe,
  decodeVictronUint16,
  decodeVictronUint32,
  decodeVictronVebusState,
  describeVictronEvcsCapabilities,
  isVictronEvcsFault,
  isVictronEvcsProduct,
  isVictronEvcsUnsafe,
  isVictronPhoenixInverter,
  normalizeVictronUnit,
  parseVictronChoices,
  reconcileVictronGridSetpoint,
  scaleVictronValue,
  summarizeVictronGxFlow,
  VICTRON_BATTERY_STATE_BY_CODE,
  VICTRON_BATTERYLIFE_WRITE_CODES,
  VICTRON_DEVICE_ESS_MODE_CODES,
  VICTRON_EVCS_BLOCK_LENGTH,
  VICTRON_EVCS_BLOCK_START,
  VICTRON_EVCS_EARTH_FAULT_CODES,
  VICTRON_EVCS_FAULT_CODES,
  VICTRON_EVCS_FIRMWARE_DISPLAY_MIN,
  VICTRON_EVCS_FIRMWARE_MIN_CURRENT_MIN,
  VICTRON_EVCS_MAX_CURRENT_A,
  VICTRON_EVCS_MIN_CURRENT_A,
  VICTRON_EVCS_MODELS,
  VICTRON_EVCS_MODES,
  VICTRON_EVCS_REGISTERS,
  VICTRON_EVCS_STATUS_BY_CODE,
  VICTRON_EVCS_WELDED_CONTACTS_CODE,
  VICTRON_GRID_SETPOINT_EXACT_MAX_W,
  VICTRON_GX_REGISTERS,
  VICTRON_GX_SERIAL_PATTERN,
  VICTRON_HUB4_MODE_BY_CODE,
  VICTRON_HUB4_MODE_CODES,
  VICTRON_HUB4_MODES,
  VICTRON_INVERTER_MODE_BY_CODE,
  VICTRON_INVERTER_MODE_CODES,
  VICTRON_INVERTER_MODES,
  VICTRON_SERVICE_MODES,
  VICTRON_VEBUS_STATE_BY_CODE,
  validateVictronEvcsCurrentA,
  validateVictronGxSerial,
  victronEvcsFirmwareAtLeast,
} from './victron.js';

/** Packs ASCII/UTF-8 bytes into little-endian 16-bit Modbus words (EVCS string convention). */
function encodeLeWords(bytes: readonly number[], wordCount: number): number[] {
  const out = new Array<number>(wordCount).fill(0);
  for (let i = 0; i < wordCount; i++) {
    const lo = bytes[i * 2] ?? 0;
    const hi = bytes[i * 2 + 1] ?? 0;
    out[i] = (hi << 8) | lo;
  }
  return out;
}

/** Packs Latin-1 string bytes into big-endian 16-bit Modbus words (GX string convention). */
function encodeBeWords(text: string, wordCount: number): number[] {
  const out = new Array<number>(wordCount).fill(0);
  for (let i = 0; i < wordCount; i++) {
    const hi = i * 2 < text.length ? text.charCodeAt(i * 2) & 0xff : 0;
    const lo = i * 2 + 1 < text.length ? text.charCodeAt(i * 2 + 1) & 0xff : 0;
    out[i] = (hi << 8) | lo;
  }
  return out;
}

describe('units and choices', () => {
  it('normalizes Victron CSV units and parses coded choices', () => {
    expect(normalizeVictronUnit('V DC')).toBe('V');
    expect(normalizeVictronUnit('A AC')).toBe('A');
    expect(normalizeVictronUnit('Degrees celsius')).toBe('°C');
    expect(normalizeVictronUnit('W/m2')).toBe('W/m²');
    expect(normalizeVictronUnit('m3/h')).toBe('m³/h');
    expect(normalizeVictronUnit('count')).toBeNull();
    expect(normalizeVictronUnit('0=Off;1=On')).toBeNull();
    expect(normalizeVictronUnit('')).toBeNull();
    expect(normalizeVictronUnit('  kPa  ')).toBe('kPa');
    expect(normalizeVictronUnit('very long description')).toBeNull();

    expect(parseVictronChoices('0=Off;1=On')).toEqual([
      { value: 0, label: 'Off' },
      { value: 1, label: 'On' },
    ]);
    expect(parseVictronChoices('-1=Unlimited;0=Zero')).toEqual([
      { value: -1, label: 'Unlimited' },
      { value: 0, label: 'Zero' },
    ]);
    expect(parseVictronChoices('W')).toBeNull();
  });
});

describe('primitive wire decoding and scaling', () => {
  it('decodes valid uint16, int16, uint32, int32, uint64 and scaled values', () => {
    expect(decodeVictronUint16(0)).toBe(0);
    expect(decodeVictronUint16(0xffff)).toBe(65535);
    expect(decodeVictronInt16(0)).toBe(0);
    expect(decodeVictronInt16(0x7fff)).toBe(32767);
    expect(decodeVictronInt16(0x8000)).toBe(-32768);
    expect(decodeVictronInt16(0xffff)).toBe(-1);

    expect(decodeVictronUint32(0x0001, 0x0000)).toBe(65536);
    expect(decodeVictronUint32(0xffff, 0xffff)).toBe(4294967295);
    expect(decodeVictronInt32(0xffff, 0xfc18)).toBe(-1000);
    expect(decodeVictronInt32(0x0001, 0x1170)).toBe(70000);

    expect(decodeVictronRaw('uint64', [0, 0, 0x0001, 0x0002])).toBe(65538);
    expect(decodeVictronRaw('uint16', new Uint16Array([42, 99]), 1)).toBe(99);
    expect(decodeVictronRaw('int16', new Uint16Array([0xfff6]), 0)).toBe(-10);

    expect(scaleVictronValue(-10, 10)).toBe(-1);
    expect(scaleVictronValue(524, 10)).toBe(52.4);
    expect(scaleVictronValue(125, -10)).toBe(-12.5);
    expect(scaleVictronValue(0, -10)).toBe(0);
    expect(Object.is(scaleVictronValue(0, -10), -0)).toBe(false);
    expect(scaleVictronValue(250, 0.1)).toBe(2500);
    expect(scaleVictronValue(50, 0.01)).toBe(5000);
    expect(scaleVictronValue('c0619ab1d2e3', 1)).toBe('c0619ab1d2e3');
    expect(scaleVictronValue(null, 10)).toBeNull();

    expect(decodeVictronRegister(VICTRON_GX_REGISTERS.batteryVoltage, [524])).toBe(52.4);
    expect(decodeVictronRegister(VICTRON_GX_REGISTERS.batteryCurrent, [0xffce])).toBe(-5);
  });

  it('rejects invalid words, truncated arrays, reserved types, and invalid scales', () => {
    for (const bad of [-1, 65536, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(decodeVictronUint16(bad)).toBeNull();
      expect(decodeVictronInt16(bad)).toBeNull();
      expect(decodeVictronUint32(bad, 0)).toBeNull();
      expect(decodeVictronUint32(0, bad)).toBeNull();
      expect(decodeVictronInt32(bad, 0)).toBeNull();
      expect(decodeVictronRaw('uint16', [bad])).toBeNull();
      expect(decodeVictronMaxDischargeW(bad)).toBeNull();
      expect(decodeVictronMaxFeedInW(bad)).toBeNull();
    }

    expect(decodeVictronRaw('uint16', [])).toBeNull();
    expect(decodeVictronRaw('uint32', [1])).toBeNull();
    expect(decodeVictronRaw('int32', [1])).toBeNull();
    expect(decodeVictronRaw('uint64', [0, 0, 1])).toBeNull();
    expect(decodeVictronRaw('uint16', [1], -1)).toBeNull();
    expect(decodeVictronRaw('uint16', [1], 1)).toBeNull();
    expect(decodeVictronRaw('reserved', [0])).toBeNull();
    expect(decodeVictronRaw('string', [0x4142], 0, 2)).toBeNull();
    expect(decodeVictronRaw('string', [0x10000], 0, 1)).toBeNull();

    expect(scaleVictronValue(10, 0)).toBeNull();
    expect(scaleVictronValue(10, Number.NaN)).toBeNull();
    expect(scaleVictronValue(Number.NaN, 10)).toBeNull();
  });

  it('decodes GX big-endian and EVCS little-endian strings including UTF-8 and malformed bytes', () => {
    const gxSerial = [0x6330, 0x3631, 0x3961, 0x6231, 0x6432, 0x6533];
    expect(decodeVictronStringBe(gxSerial)).toBe('c0619ab1d2e3');
    expect(VICTRON_GX_SERIAL_PATTERN.test(decodeVictronStringBe(gxSerial))).toBe(true);
    expect(decodeVictronRaw('string', gxSerial, 0, 6)).toBe('c0619ab1d2e3');
    expect(decodeVictronStringBe([0x6162, 0x0078, 0x797a])).toBe('ab');
    expect(decodeVictronStringBe([0x0741, 0x420a])).toBe('AB');
    expect(decodeVictronStringBe(encodeBeWords('Café', 4))).toBe('Café');
    expect(decodeVictronStringBe(gxSerial, -1, 6)).toBe('');
    expect(decodeVictronStringBe(gxSerial, 0, 0)).toBe('');

    const evcsSerial = encodeLeWords(
      [...'HQ2345ABCDE1'].map((c) => c.charCodeAt(0)),
      6,
    );
    expect(decodeVictronStringLe(evcsSerial, 0, 6, 'latin1')).toBe('HQ2345ABCDE1');

    // UTF-8 multi-byte name ("Garage Café ⚡") followed by NUL padding.
    const utf8Bytes = [
      0x47, 0x61, 0x72, 0x61, 0x67, 0x65, 0x20, 0x43, 0x61, 0x66, 0xc3, 0xa9, 0x20, 0xe2, 0x9a, 0xa1, 0x00,
      0x41,
    ];
    expect(decodeVictronStringLe(encodeLeWords(utf8Bytes, 12), 0, 12, 'utf8')).toBe('Garage Café ⚡');

    // UTF-8 4-byte emoji (🔋 = F0 9F 94 8B) and invalid continuation byte -> U+FFFD.
    const emojiAndBad = [0xf0, 0x9f, 0x94, 0x8b, 0xff, 0x41];
    expect(decodeVictronStringLe(encodeLeWords(emojiAndBad, 4), 0, 4, 'utf8')).toBe('🔋\ufffdA');
  });
});

describe('GX wire fixtures and ESS reconciliation', () => {
  it('decodes GX power, battery, ESS power, and ESS mode blocks from Uint16Array wire fixtures', () => {
    // 808..822: PV output [1200, 0, 0], PV grid [800, 700, 0], PV genset [0, 0, 0],
    // consumption [900, 400, 300], grid [-500, 100, -50]
    const powerWords = new Uint16Array([
      1200, 0, 0, 800, 700, 0, 0, 0, 0, 900, 400, 300, 0xfe0c, 100, 0xffce,
    ]);
    expect(decodeVictronGxPowerBlock(powerWords)).toEqual({
      pvOnOutputW: [1200, 0, 0],
      pvOnGridW: [800, 700, 0],
      pvOnGensetW: [0, 0, 0],
      pvTotalW: 2700,
      consumptionW: [900, 400, 300],
      consumptionTotalW: 1600,
      gridW: [-500, 100, -50],
      gridTotalW: -450,
    });

    // 840..844: 52.4 V, -18.5 A (0xff47 = -185), -970 W (0xfc36), 82 %, state 2 (discharging)
    const batteryWords = new Uint16Array([524, 0xff47, 0xfc36, 82, 2]);
    expect(decodeVictronGxBatteryBlock(batteryWords)).toEqual({
      voltageV: 52.4,
      currentA: -18.5,
      powerW: -970,
      socPct: 82,
      stateCode: 2,
      state: 'discharging',
    });

    // 2700..2706: setpoint -150 W (0xff6a), max discharge 2500 W (raw 250), max charge 40 A, max feed-in unlimited (-1)
    const essPowerWords = new Uint16Array([0xff6a, 100, 100, 0xfffe, 250, 40, 0xffff]);
    expect(decodeVictronGxEssPowerBlock(essPowerWords)).toEqual({
      gridSetpointW: -150,
      maxDischargeCoarseW: 2500,
      maxChargeCurrentA: 40,
      maxFeedInCoarseW: -1,
    });

    // 2901..2902: min SOC 20.0 % (raw 200), Hub4Mode 1 (phase_compensation)
    const essModeWords = new Uint16Array([200, 1]);
    expect(decodeVictronGxEssModeBlock(essModeWords)).toEqual({
      minSocPct: 20,
      hub4ModeCode: 1,
      hub4Mode: 'phase_compensation',
    });
  });

  it('decodes coarse ESS limits with -1 unlimited sentinel and rejects truncated blocks', () => {
    expect(decodeVictronMaxDischargeW(0)).toBe(0);
    expect(decodeVictronMaxDischargeW(500)).toBe(5000);
    expect(decodeVictronMaxDischargeW(0xffff)).toBe(-1);

    expect(decodeVictronMaxFeedInW(0)).toBe(0);
    expect(decodeVictronMaxFeedInW(75)).toBe(7500);
    expect(decodeVictronMaxFeedInW(0xffff)).toBe(-1);

    expect(decodeVictronGxPowerBlock(new Uint16Array(14))).toBeNull();
    expect(decodeVictronGxBatteryBlock(new Uint16Array(4))).toBeNull();
    expect(decodeVictronGxEssPowerBlock(new Uint16Array(6))).toBeNull();
    expect(decodeVictronGxEssModeBlock(new Uint16Array(1))).toBeNull();
    expect(decodeVictronGxBatteryBlock([524, 0, 0, 80, 99])?.state).toBeNull();
    expect(decodeVictronGxEssModeBlock([200, 0xffff])?.hub4Mode).toBeNull();
  });

  it('reconciles exact and coarse grid setpoint registers', () => {
    expect(reconcileVictronGridSetpoint(500, 500)).toEqual({ value: 500, rounded: false });
    expect(reconcileVictronGridSetpoint(540, 500)).toEqual({ value: 540, rounded: false });
    expect(reconcileVictronGridSetpoint(VICTRON_GRID_SETPOINT_EXACT_MAX_W, 32800)).toEqual({
      value: VICTRON_GRID_SETPOINT_EXACT_MAX_W,
      rounded: false,
    });
    // Clipped exact register on newer GX.
    expect(reconcileVictronGridSetpoint(32766, 40000)).toEqual({ value: 40000, rounded: true });
    // Wrapped exact register on older GX (+40000 wraps to -25536).
    expect(reconcileVictronGridSetpoint(-25536, 40000)).toEqual({ value: 40000, rounded: true });
    // Exact past bound without coarse twin.
    expect(reconcileVictronGridSetpoint(-32768, null)).toEqual({ value: -32768, rounded: true });
  });
});

describe('modes, states, and model rules', () => {
  it('maps inverter modes, Hub4 modes, BatteryLife, Multi RS ESS, battery state, and VE.Bus state', () => {
    for (const mode of VICTRON_INVERTER_MODES) {
      const code = VICTRON_INVERTER_MODE_CODES[mode];
      expect(VICTRON_INVERTER_MODE_BY_CODE[code]).toBe(mode);
      expect(decodeVictronInverterMode(code)).toBe(mode);
    }
    expect(decodeVictronInverterMode(0)).toBeNull();
    expect(decodeVictronInverterMode(5)).toBeNull();
    expect(decodeVictronInverterMode(0xffff)).toBeNull();

    expect(Object.keys(VICTRON_SERVICE_MODES.vebus ?? {})).toEqual([
      'on',
      'off',
      'charger_only',
      'inverter_only',
    ]);
    expect(isVictronPhoenixInverter(0xa200)).toBe(true);
    expect(isVictronPhoenixInverter(0xa231)).toBe(true);
    expect(isVictronPhoenixInverter(0xa2ff)).toBe(true);
    expect(isVictronPhoenixInverter(0xa1ff)).toBe(false);
    expect(isVictronPhoenixInverter(0xa300)).toBe(false);
    expect(isVictronPhoenixInverter(null)).toBe(false);

    for (const mode of VICTRON_HUB4_MODES) {
      const code = VICTRON_HUB4_MODE_CODES[mode];
      expect(VICTRON_HUB4_MODE_BY_CODE[code]).toBe(mode);
      expect(decodeVictronHub4Mode(code)).toBe(mode);
    }
    expect(decodeVictronHub4Mode(0)).toBeNull();
    expect(decodeVictronHub4Mode(4)).toBeNull();

    expect(decodeVictronBatteryLifeMode(0)).toBeNull();
    for (let c = 1; c <= 8; c++) expect(decodeVictronBatteryLifeMode(c)).toBe('optimized_batterylife');
    expect(decodeVictronBatteryLifeMode(9)).toBe('keep_charged');
    for (let c = 10; c <= 12; c++) expect(decodeVictronBatteryLifeMode(c)).toBe('optimized');
    expect(decodeVictronBatteryLifeMode(13)).toBeNull();
    expect(VICTRON_BATTERYLIFE_WRITE_CODES).toEqual({
      optimized_batterylife: 1,
      optimized: 10,
      keep_charged: 9,
    });

    expect(VICTRON_DEVICE_ESS_MODE_CODES).toEqual({
      optimized_batterylife: 0,
      optimized: 1,
      keep_charged: 2,
    });
    expect(decodeVictronDeviceEssMode(0)).toBe('optimized_batterylife');
    expect(decodeVictronDeviceEssMode(1)).toBe('optimized');
    expect(decodeVictronDeviceEssMode(2)).toBe('keep_charged');
    expect(decodeVictronDeviceEssMode(3)).toBe('external_control');
    expect(decodeVictronDeviceEssMode(4)).toBeNull();

    expect(VICTRON_BATTERY_STATE_BY_CODE[0]).toBe('idle');
    expect(decodeVictronBatteryState(1)).toBe('charging');
    expect(decodeVictronBatteryState(2)).toBe('discharging');
    expect(decodeVictronBatteryState(3)).toBeNull();

    expect(VICTRON_VEBUS_STATE_BY_CODE[8]).toBe('passthru');
    expect(decodeVictronVebusState(9)).toBe('inverting');
    expect(decodeVictronVebusState(244)).toBe('sustain');
    expect(decodeVictronVebusState(252)).toBe('external_control');
    expect(decodeVictronVebusState(99)).toBeNull();
    expect(decodeVictronVebusState(0xffff)).toBeNull();
  });
});

describe('EVCS hardware definitions and block fixture', () => {
  it('decodes EVCS models, firmware pairs, modes, positions, statuses, and fault classes', () => {
    expect(VICTRON_EVCS_MIN_CURRENT_A).toBe(6);
    expect(VICTRON_EVCS_MAX_CURRENT_A).toBe(32);

    for (const id of [49187, 49188, 49189, 49190, 49191]) {
      expect(isVictronEvcsProduct(id)).toBe(true);
      expect(VICTRON_EVCS_MODELS[id]?.model).toBeTruthy();
    }
    expect(isVictronEvcsProduct(0)).toBe(false);
    expect(isVictronEvcsProduct(49186)).toBe(false);
    expect(isVictronEvcsProduct(49192)).toBe(false);
    expect(isVictronEvcsProduct(Number.NaN)).toBe(false);

    expect(decodeVictronEvcsFirmware(0x0001, 0x2102)).toBe('1.21~2');
    expect(decodeVictronEvcsFirmware(0x0002, 0x05ff)).toBe('2.05');
    expect(decodeVictronEvcsFirmware(0x0001, 0x2200)).toBe('1.22');
    expect(decodeVictronEvcsFirmware(-1, 0)).toBeNull();
    expect(decodeVictronEvcsFirmware(0, 0x10000)).toBeNull();

    expect(victronEvcsFirmwareAtLeast(0x0001, 0x2101, VICTRON_EVCS_FIRMWARE_DISPLAY_MIN)).toBe(true);
    expect(victronEvcsFirmwareAtLeast(0x0001, 0x2100, VICTRON_EVCS_FIRMWARE_DISPLAY_MIN)).toBe(false);
    expect(victronEvcsFirmwareAtLeast(0x0001, 0x2202, VICTRON_EVCS_FIRMWARE_MIN_CURRENT_MIN)).toBe(true);
    expect(victronEvcsFirmwareAtLeast(0x0001, 0x2201, VICTRON_EVCS_FIRMWARE_MIN_CURRENT_MIN)).toBe(false);
    expect(victronEvcsFirmwareAtLeast(-1, 0, VICTRON_EVCS_FIRMWARE_DISPLAY_MIN)).toBe(false);

    expect(VICTRON_EVCS_MODES).toEqual(['manual', 'auto', 'scheduled']);
    expect(decodeVictronEvcsMode(0)).toBe('manual');
    expect(decodeVictronEvcsMode(1)).toBe('auto');
    expect(decodeVictronEvcsMode(2)).toBe('scheduled');
    expect(decodeVictronEvcsMode(3)).toBeNull();
    expect(decodeVictronEvcsMode(-1)).toBeNull();

    expect(decodeVictronEvcsPosition(0)).toBe('output');
    expect(decodeVictronEvcsPosition(1)).toBe('input');
    expect(decodeVictronEvcsPosition(2)).toBeNull();

    expect(VICTRON_EVCS_STATUS_BY_CODE[2]).toBe('charging');
    expect(decodeVictronEvcsStatus(20)).toBe('charging_limit');
    expect(decodeVictronEvcsStatus(24)).toBe('stopping_charge');
    // Reserved codes 15..19 and unknown codes decode to null.
    for (const reserved of [15, 16, 17, 18, 19, 25, 0xffff, -1]) {
      expect(decodeVictronEvcsStatus(reserved)).toBeNull();
      expect(isVictronEvcsFault(reserved)).toBe(false);
      expect(isVictronEvcsUnsafe(reserved)).toBe(false);
    }

    for (const code of [8, 9, 10, 11, 12, 13, 14]) {
      expect(VICTRON_EVCS_FAULT_CODES.has(code)).toBe(true);
      expect(isVictronEvcsFault(code)).toBe(true);
    }
    expect(isVictronEvcsFault(2)).toBe(false);
    expect(VICTRON_EVCS_WELDED_CONTACTS_CODE).toBe(9);
    expect([...VICTRON_EVCS_EARTH_FAULT_CODES]).toEqual([8, 11]);
    expect(isVictronEvcsUnsafe(8)).toBe(true);
    expect(isVictronEvcsUnsafe(9)).toBe(true);
    expect(isVictronEvcsUnsafe(11)).toBe(true);
    expect(isVictronEvcsUnsafe(10)).toBe(false);
    expect(isVictronEvcsUnsafe(14)).toBe(false);
  });

  it('decodes a representative 50-word standalone EVCS block fixture and rejects malformed blocks', () => {
    const words = new Uint16Array(VICTRON_EVCS_BLOCK_LENGTH);
    const put = (address: number, value: number) => {
      words[address - VICTRON_EVCS_BLOCK_START] = value;
    };
    put(VICTRON_EVCS_REGISTERS.productId.address, 49187); // EVCS 32A V2 (has display)
    const serial = encodeLeWords(
      [...'HQ2345EVCS01'].map((c) => c.charCodeAt(0)),
      6,
    );
    for (const [i, w] of serial.entries()) put(VICTRON_EVCS_REGISTERS.serial.address + i, w);
    put(VICTRON_EVCS_REGISTERS.firmwareHigh.address, 0x0002);
    put(VICTRON_EVCS_REGISTERS.firmwareLow.address, 0x05ff); // 2.05
    put(VICTRON_EVCS_REGISTERS.mode.address, 1); // auto
    put(VICTRON_EVCS_REGISTERS.charging.address, 1);
    put(VICTRON_EVCS_REGISTERS.powerL1.address, 3680);
    put(VICTRON_EVCS_REGISTERS.powerL2.address, 3680);
    put(VICTRON_EVCS_REGISTERS.powerL3.address, 3680);
    put(VICTRON_EVCS_REGISTERS.power.address, 11040);
    put(VICTRON_EVCS_REGISTERS.status.address, 2); // charging
    put(VICTRON_EVCS_REGISTERS.setCurrent.address, 16);
    put(VICTRON_EVCS_REGISTERS.maxCurrent.address, 32);
    put(VICTRON_EVCS_REGISTERS.actualCurrent.address, 159); // 15.9 A
    put(VICTRON_EVCS_REGISTERS.sessionTime.address, 0x0001);
    put(VICTRON_EVCS_REGISTERS.sessionTime.address + 1, 0x0010); // 65552 s
    put(VICTRON_EVCS_REGISTERS.sessionEnergy.address, 1425); // 14.25 kWh
    put(VICTRON_EVCS_REGISTERS.sessionCost.address, 385); // 3.85
    put(VICTRON_EVCS_REGISTERS.totalEnergy.address, 0x0002);
    put(VICTRON_EVCS_REGISTERS.totalEnergy.address + 1, 0x56ce); // 153294 -> 1532.94 kWh
    put(VICTRON_EVCS_REGISTERS.position.address, 1); // input
    const name = encodeLeWords(
      [...'Driveway'].map((c) => c.charCodeAt(0)),
      22,
    );
    for (const [i, w] of name.entries()) put(VICTRON_EVCS_REGISTERS.name.address + i, w);
    put(VICTRON_EVCS_REGISTERS.autostart.address, 1);

    expect(decodeVictronEvcsBlock(words)).toEqual({
      productId: 49187,
      modelInfo: { model: 'EVCS 32A V2', display: true },
      serial: 'HQ2345EVCS01',
      firmwareHigh: 0x0002,
      firmwareLow: 0x05ff,
      firmware: '2.05',
      name: 'Driveway',
      modeCode: 1,
      mode: 'auto',
      charging: true,
      statusCode: 2,
      status: 'charging',
      powerW: 11040,
      phasesW: [3680, 3680, 3680],
      setCurrentA: 16,
      maxCurrentA: 32,
      currentA: 15.9,
      sessionTimeS: 65552,
      sessionEnergyKwh: 14.25,
      sessionCost: 3.85,
      totalEnergyKwh: 1532.94,
      position: 'input',
      autostart: true,
      hasDisplayRegister: true,
      hasMinCurrentRegister: true,
    });

    // No-display model (AC22NS) and older firmware (1.20) report register availability accurately.
    put(VICTRON_EVCS_REGISTERS.productId.address, 49190);
    put(VICTRON_EVCS_REGISTERS.firmwareHigh.address, 0x0001);
    put(VICTRON_EVCS_REGISTERS.firmwareLow.address, 0x20ff);
    put(VICTRON_EVCS_REGISTERS.mode.address, 99);
    put(VICTRON_EVCS_REGISTERS.status.address, 17);
    put(VICTRON_EVCS_REGISTERS.position.address, 7);
    const older = decodeVictronEvcsBlock(words);
    expect(older?.modelInfo).toEqual({ model: 'AC22NS', display: false });
    expect(older?.firmware).toBe('1.20');
    expect(older?.mode).toBeNull();
    expect(older?.status).toBeNull();
    expect(older?.position).toBeNull();
    expect(older?.hasDisplayRegister).toBe(false);
    expect(older?.hasMinCurrentRegister).toBe(false);

    // Truncated or out-of-range block returns null.
    expect(decodeVictronEvcsBlock(new Uint16Array(VICTRON_EVCS_BLOCK_LENGTH - 1))).toBeNull();
    const bad = Array.from(words);
    bad[0] = 0x10000;
    expect(decodeVictronEvcsBlock(bad)).toBeNull();
  });

  it('validates GX serials, decodes EVCS identification probes, and describes capabilities/flow', () => {
    expect(validateVictronGxSerial('C0619AB12345')).toBe('c0619ab12345');
    expect(validateVictronGxSerial('not-hex')).toBeNull();
    expect(validateVictronGxSerial(12345)).toBeNull();

    const probeWords = [
      49187,
      ...encodeLeWords(
        Array.from('HQ2345EVCS01', (ch) => ch.charCodeAt(0)),
        6,
      ),
      0x0002,
      0x05ff,
    ];
    const probe = decodeVictronEvcsProbe(probeWords);
    expect(probe).toEqual({
      productId: 49187,
      modelInfo: { model: 'EVCS 32A V2', display: true },
      model: 'EVCS 32A V2',
      serial: 'HQ2345EVCS01',
      firmwareHigh: 0x0002,
      firmwareLow: 0x05ff,
      firmware: '2.05',
      hasDisplayRegister: true,
      hasMinCurrentRegister: true,
    });
    expect(decodeVictronEvcsProbe([0x9999, 0, 0, 0, 0, 0, 0, 0x0002, 0x05ff])).toBeNull();
    expect(decodeVictronEvcsProbe([49187])).toBeNull();

    if (!probe) throw new Error('expected EVCS probe');
    const evcsModel = describeVictronEvcsModel(probe);
    expect(validateDeviceModelDescriptor(evcsModel)).toEqual([]);
    expect(evcsModel.modelId).toBe('0xC023');
    expect(validateDeviceModelDescriptor(describeVictronGxModel('c0619ab12345'))).toEqual([]);

    const power = decodeVictronGxPowerBlock([1000, 0, 0, 500, 0, 0, 0, 0, 0, 800, 200, 0, 0xfe0c, 0, 0]);
    const battery = decodeVictronGxBatteryBlock([530, 0x0064, 530, 82, 1]);
    if (!power || !battery) throw new Error('expected decoded GX blocks');
    expect(summarizeVictronGxFlow(power, battery)).toEqual({
      solarW: 1500,
      consumptionW: 1000,
      gridW: -500,
      batteryW: 530,
      batterySocPct: 82,
    });

    const words = new Uint16Array(VICTRON_EVCS_BLOCK_LENGTH);
    words[0] = 49187;
    words[7] = 0x0002;
    words[8] = 0x05ff;
    words[15] = 9; // welded contacts
    words[17] = 32;
    const block = decodeVictronEvcsBlock(words);
    if (!block) throw new Error('expected decoded EVCS block');
    expect(describeVictronEvcsCapabilities(block)).toMatchObject({
      model: 'EVCS 32A V2',
      hasDisplay: true,
      hasMinCurrentRegister: true,
      maxCurrentA: 32,
      faultActive: true,
      unsafeToModify: true,
    });

    expect(validateVictronEvcsCurrentA(16, { minA: 6, maxA: 32 })).toEqual({ ok: true, amps: 16 });
    expect(validateVictronEvcsCurrentA(5, { minA: 6, maxA: 32 })).toEqual({
      ok: false,
      reason: 'out_of_range',
      minA: 6,
      maxA: 32,
    });
    expect(validateVictronEvcsCurrentA(10.5, { minA: 6, maxA: 32 })).toEqual({
      ok: false,
      reason: 'not_integer',
      minA: 6,
      maxA: 32,
    });
  });
});
