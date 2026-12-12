/**
 * `@whombat/core/devices/victron` — pure, dependency-free Victron Energy Modbus TCP device
 * knowledge shared between Whombat and Whombat Home (docs/platform/plan.md, docs/decisions/victron.md).
 *
 * This file intentionally has zero imports and uses no Node-only APIs so Home can consume it
 * directly or byte-for-byte. It carries only read-only hardware facts: common register definitions,
 * canonical units, pure wire decoding, mode/state/EVCS status tables, product/firmware decoding,
 * safety fault classifications, and hardware bounds. Polling, user choices, product wording,
 * auditing, and write guards stay in each product.
 */

/* Protocol, unit and framing constants ----------------------------------------------------------- */

export const VICTRON_MODBUS_PORT = 502;
/** Default GX Modbus TCP unit id (unit 0 aliases 100; many clients cannot address unit 0). */
export const VICTRON_GX_SYSTEM_UNIT = 100;
/** Default VE.Bus inverter/charger unit id on a GX device. */
export const VICTRON_DEFAULT_VEBUS_UNIT = 227;
/** Standalone Victron EV Charging Station Modbus TCP unit id. */
export const VICTRON_EVCS_UNIT = 1;
/** Safe per-request register cap (GX firmware caps single reads at 125). */
export const VICTRON_MAX_REGISTERS_PER_READ = 120;

/** Modbus exception 2 (Illegal Data Address): register absent on this firmware or write refused. */
export const VICTRON_MODBUS_EXCEPTION_NO_ADDRESS = 2;
/** Modbus exception 10 (Gateway Path Unavailable): no device of that kind at the unit id. */
export const VICTRON_MODBUS_EXCEPTION_NOT_THERE = 10;

/** A GX device serial (VRM portal id): twelve hex digits. */
export const VICTRON_GX_SERIAL_PATTERN = /^[0-9a-f]{12}$/i;

/**
 * Standalone EVCS primary holding-register block (5000..5049).
 * Firmware earlier than 1.21~1 answers at most 50 registers per request.
 */
export const VICTRON_EVCS_BLOCK_START = 5000;
export const VICTRON_EVCS_BLOCK_LENGTH = 50;

/* Hardware limits and version thresholds --------------------------------------------------------- */

/** Lowest charging current allowed by IEC 61851 (default floor when firmware lacks register 5062). */
export const VICTRON_EVCS_MIN_CURRENT_A = 6;
/** Hardware maximum charging current of a Victron 32 A EV Charging Station. */
export const VICTRON_EVCS_MAX_CURRENT_A = 32;
/** Minimum packed EVCS firmware version that exposes register 5050 (display active): 1.21~1. */
export const VICTRON_EVCS_FIRMWARE_DISPLAY_MIN = 0x12101;
/** Minimum packed EVCS firmware version that exposes register 5062 (min current): 1.22~2. */
export const VICTRON_EVCS_FIRMWARE_MIN_CURRENT_MIN = 0x12202;

/** Physical battery state-of-charge percentage bounds. */
export const VICTRON_MIN_SOC_MIN_PCT = 0;
export const VICTRON_MIN_SOC_MAX_PCT = 100;

/**
 * Largest grid setpoint representable reliably on exact int16 register 2700 before newer GX
 * firmware clips at the ends or older firmware wraps around.
 */
export const VICTRON_GRID_SETPOINT_EXACT_MAX_W = 32_765;
/** Step size in watts of coarse grid setpoint register 2703 (`scale: 0.01`). */
export const VICTRON_GRID_SETPOINT_COARSE_STEP_W = 100;
/** Step size in watts of coarse max discharge power register 2704 (`scale: 0.1`). */
export const VICTRON_MAX_DISCHARGE_COARSE_STEP_W = 10;
/** Step size in watts of coarse max feed-in power register 2706 (`scale: 0.01`). */
export const VICTRON_MAX_FEED_IN_COARSE_STEP_W = 100;
/** Signed raw sentinel meaning "no limit" on ESS power and DVCC charge-current limit registers. */
export const VICTRON_NO_LIMIT_RAW = -1;

/** Victron VE.Direct Phoenix inverter product id range (`0xA200..0xA2FF`). */
export const VICTRON_PHOENIX_PRODUCT_ID_MIN = 0xa200;
export const VICTRON_PHOENIX_PRODUCT_ID_MAX = 0xa2ff;

/* Register types and compact shared register facts ----------------------------------------------- */

export type VictronRegisterType = 'int16' | 'uint16' | 'int32' | 'uint32' | 'uint64' | 'string' | 'reserved';
export type VictronRawValue = number | string;

export interface VictronChoice {
  readonly value: number;
  readonly label: string;
}

export interface VictronRegisterShape {
  readonly type: VictronRegisterType;
  /** Number of 16-bit Modbus registers occupied by this value. */
  readonly size: number;
  /**
   * Victron `attributes.csv` scale factor: physical value = `raw / scale`
   * (for example `10` for 0.1 steps, `0.1` for ×10 steps, `-10` for negative 0.1 steps).
   */
  readonly scale: number;
}

export interface VictronGxRegisterSpec extends VictronRegisterShape {
  readonly service: 'system' | 'settings' | 'vebus';
  readonly path: string;
  readonly address: number;
  readonly unit: string | null;
}

/**
 * Common GX holding registers shared by Whombat and Whombat Home, cross-checked against
 * Victron's pinned `dbus_modbustcp` `attributes.csv` register table.
 */
export const VICTRON_GX_REGISTERS = {
  serial: { service: 'system', path: '/Serial', address: 800, type: 'string', size: 6, scale: 1, unit: null },
  pvOnOutputL1: {
    service: 'system',
    path: '/Ac/PvOnOutput/L1/Power',
    address: 808,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  pvOnOutputL2: {
    service: 'system',
    path: '/Ac/PvOnOutput/L2/Power',
    address: 809,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  pvOnOutputL3: {
    service: 'system',
    path: '/Ac/PvOnOutput/L3/Power',
    address: 810,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  pvOnGridL1: {
    service: 'system',
    path: '/Ac/PvOnGrid/L1/Power',
    address: 811,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  pvOnGridL2: {
    service: 'system',
    path: '/Ac/PvOnGrid/L2/Power',
    address: 812,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  pvOnGridL3: {
    service: 'system',
    path: '/Ac/PvOnGrid/L3/Power',
    address: 813,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  pvOnGensetL1: {
    service: 'system',
    path: '/Ac/PvOnGenset/L1/Power',
    address: 814,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  pvOnGensetL2: {
    service: 'system',
    path: '/Ac/PvOnGenset/L2/Power',
    address: 815,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  pvOnGensetL3: {
    service: 'system',
    path: '/Ac/PvOnGenset/L3/Power',
    address: 816,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  consumptionL1: {
    service: 'system',
    path: '/Ac/Consumption/L1/Power',
    address: 817,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  consumptionL2: {
    service: 'system',
    path: '/Ac/Consumption/L2/Power',
    address: 818,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  consumptionL3: {
    service: 'system',
    path: '/Ac/Consumption/L3/Power',
    address: 819,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  gridL1: {
    service: 'system',
    path: '/Ac/Grid/L1/Power',
    address: 820,
    type: 'int16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  gridL2: {
    service: 'system',
    path: '/Ac/Grid/L2/Power',
    address: 821,
    type: 'int16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  gridL3: {
    service: 'system',
    path: '/Ac/Grid/L3/Power',
    address: 822,
    type: 'int16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  batteryVoltage: {
    service: 'system',
    path: '/Dc/Battery/Voltage',
    address: 840,
    type: 'uint16',
    size: 1,
    scale: 10,
    unit: 'V',
  },
  batteryCurrent: {
    service: 'system',
    path: '/Dc/Battery/Current',
    address: 841,
    type: 'int16',
    size: 1,
    scale: 10,
    unit: 'A',
  },
  batteryPower: {
    service: 'system',
    path: '/Dc/Battery/Power',
    address: 842,
    type: 'int16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  batterySoc: {
    service: 'system',
    path: '/Dc/Battery/Soc',
    address: 843,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: '%',
  },
  batteryState: {
    service: 'system',
    path: '/Dc/Battery/State',
    address: 844,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: null,
  },
  dcPvPower: {
    service: 'system',
    path: '/Dc/Pv/Power',
    address: 850,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  gridSetpoint: {
    service: 'settings',
    path: '/Settings/CGwacs/AcPowerSetPoint',
    address: 2700,
    type: 'int16',
    size: 1,
    scale: 1,
    unit: 'W',
  },
  gridSetpointCoarse: {
    service: 'settings',
    path: '/Settings/CGwacs/AcPowerSetPoint',
    address: 2703,
    type: 'int16',
    size: 1,
    scale: 0.01,
    unit: 'W',
  },
  maxDischargePowerCoarse: {
    service: 'settings',
    path: '/Settings/CGwacs/MaxDischargePower',
    address: 2704,
    type: 'int16',
    size: 1,
    scale: 0.1,
    unit: 'W',
  },
  maxChargeCurrent: {
    service: 'settings',
    path: '/Settings/SystemSetup/MaxChargeCurrent',
    address: 2705,
    type: 'int16',
    size: 1,
    scale: 1,
    unit: 'A',
  },
  maxFeedInPowerCoarse: {
    service: 'settings',
    path: '/Settings/CGwacs/MaxFeedInPower',
    address: 2706,
    type: 'int16',
    size: 1,
    scale: 0.01,
    unit: 'W',
  },
  maxDischargePower: {
    service: 'settings',
    path: '/Settings/CGwacs/MaxDischargePower',
    address: 2720,
    type: 'int32',
    size: 2,
    scale: 1,
    unit: 'W',
  },
  maxFeedInPower: {
    service: 'settings',
    path: '/Settings/CGwacs/MaxFeedInPower',
    address: 2722,
    type: 'int32',
    size: 2,
    scale: 1,
    unit: 'W',
  },
  batteryLifeState: {
    service: 'settings',
    path: '/Settings/CGwacs/BatteryLife/State',
    address: 2900,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: null,
  },
  minSoc: {
    service: 'settings',
    path: '/Settings/CGwacs/BatteryLife/MinimumSocLimit',
    address: 2901,
    type: 'uint16',
    size: 1,
    scale: 10,
    unit: '%',
  },
  hub4Mode: {
    service: 'settings',
    path: '/Settings/CGwacs/Hub4Mode',
    address: 2902,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: null,
  },
  vebusState: {
    service: 'vebus',
    path: '/State',
    address: 31,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: null,
  },
  vebusMode: {
    service: 'vebus',
    path: '/Mode',
    address: 33,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: null,
  },
} as const satisfies Record<string, VictronGxRegisterSpec>;

export type VictronGxRegisterKey = keyof typeof VICTRON_GX_REGISTERS;

export interface VictronEvcsRegisterSpec extends VictronRegisterShape {
  readonly address: number;
  readonly type: Exclude<VictronRegisterType, 'reserved'>;
  readonly unit: string | null;
  /** Minimum packed firmware version required for this register (`(hi & 0xff) * 0x10000 + lo`). */
  readonly minFirmware?: number;
}

/**
 * Standalone Victron EV Charging Station holding registers (unit 1, 5000..5062),
 * matching Victron `dbus-modbus-client` (`ev_charger.py`).
 */
export const VICTRON_EVCS_REGISTERS = {
  productId: { address: 5000, type: 'uint16', size: 1, scale: 1, unit: null },
  serial: { address: 5001, type: 'string', size: 6, scale: 1, unit: null },
  firmwareHigh: { address: 5007, type: 'uint16', size: 1, scale: 1, unit: null },
  firmwareLow: { address: 5008, type: 'uint16', size: 1, scale: 1, unit: null },
  mode: { address: 5009, type: 'uint16', size: 1, scale: 1, unit: null },
  charging: { address: 5010, type: 'uint16', size: 1, scale: 1, unit: null },
  powerL1: { address: 5011, type: 'uint16', size: 1, scale: 1, unit: 'W' },
  powerL2: { address: 5012, type: 'uint16', size: 1, scale: 1, unit: 'W' },
  powerL3: { address: 5013, type: 'uint16', size: 1, scale: 1, unit: 'W' },
  power: { address: 5014, type: 'uint16', size: 1, scale: 1, unit: 'W' },
  status: { address: 5015, type: 'uint16', size: 1, scale: 1, unit: null },
  setCurrent: { address: 5016, type: 'uint16', size: 1, scale: 1, unit: 'A' },
  maxCurrent: { address: 5017, type: 'uint16', size: 1, scale: 1, unit: 'A' },
  actualCurrent: { address: 5018, type: 'uint16', size: 1, scale: 10, unit: 'A' },
  sessionTime: { address: 5019, type: 'uint32', size: 2, scale: 1, unit: 's' },
  sessionEnergy: { address: 5021, type: 'uint16', size: 1, scale: 100, unit: 'kWh' },
  sessionCost: { address: 5022, type: 'uint16', size: 1, scale: 100, unit: null },
  totalEnergy: { address: 5023, type: 'uint32', size: 2, scale: 100, unit: 'kWh' },
  position: { address: 5026, type: 'uint16', size: 1, scale: 1, unit: null },
  name: { address: 5027, type: 'string', size: 22, scale: 1, unit: null },
  autostart: { address: 5049, type: 'uint16', size: 1, scale: 1, unit: null },
  display: {
    address: 5050,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: null,
    minFirmware: VICTRON_EVCS_FIRMWARE_DISPLAY_MIN,
  },
  minCurrent: {
    address: 5062,
    type: 'uint16',
    size: 1,
    scale: 1,
    unit: 'A',
    minFirmware: VICTRON_EVCS_FIRMWARE_MIN_CURRENT_MIN,
  },
} as const satisfies Record<string, VictronEvcsRegisterSpec>;

export type VictronEvcsRegisterKey = keyof typeof VICTRON_EVCS_REGISTERS;

/* Units and choice parsing ----------------------------------------------------------------------- */

/** Canonical physical units for Victron's `attributes.csv` unit strings. */
export const VICTRON_UNIT_MAP: Readonly<Record<string, string | null>> = {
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

/** Parses semicolon-separated coded value tables (`0=Off;1=On`), or null when not one. */
export function parseVictronChoices(words: string): VictronChoice[] | null {
  if (!/^\s*-?\d+\s*=/.test(words)) return null;
  const out: VictronChoice[] = [];
  for (const part of words.split(';')) {
    const m = /^\s*(-?\d+)\s*=\s*(.+?)\s*$/.exec(part);
    if (m) out.push({ value: Number(m[1]), label: m[2] as string });
  }
  return out.length ? out : null;
}

/** Normalizes a Victron `attributes.csv` unit field to a canonical unit symbol, or null. */
export function normalizeVictronUnit(raw: string): string | null {
  const w = raw.trim();
  if (!w || parseVictronChoices(w)) return null;
  return Object.hasOwn(VICTRON_UNIT_MAP, w) ? (VICTRON_UNIT_MAP[w] ?? null) : w.length <= 8 ? w : null;
}

/* Modes, states, models and fault classification ------------------------------------------------- */

/** VE.Bus `/Mode` (register 33) canonical modes in wire-code order (1..4). */
export const VICTRON_INVERTER_MODES = ['charger_only', 'inverter_only', 'on', 'off'] as const;
export type VictronInverterMode = (typeof VICTRON_INVERTER_MODES)[number];

export const VICTRON_INVERTER_MODE_BY_CODE: Readonly<Record<number, VictronInverterMode>> = {
  1: 'charger_only',
  2: 'inverter_only',
  3: 'on',
  4: 'off',
};

export const VICTRON_INVERTER_MODE_CODES: Readonly<Record<VictronInverterMode, number>> = {
  charger_only: 1,
  inverter_only: 2,
  on: 3,
  off: 4,
};

export function decodeVictronInverterMode(code: number): VictronInverterMode | null {
  return Number.isInteger(code) && Object.hasOwn(VICTRON_INVERTER_MODE_BY_CODE, code)
    ? (VICTRON_INVERTER_MODE_BY_CODE[code] ?? null)
    : null;
}

export type VictronModeTable = Readonly<Record<string, number>>;

const INVERTER_CHARGER_MODES: VictronModeTable = {
  on: VICTRON_INVERTER_MODE_CODES.on,
  off: VICTRON_INVERTER_MODE_CODES.off,
  charger_only: VICTRON_INVERTER_MODE_CODES.charger_only,
  inverter_only: VICTRON_INVERTER_MODE_CODES.inverter_only,
};

/**
 * Device `/Mode` tables by GX service. The `inverter` table applies only to VE.Direct Phoenix
 * inverters (`isVictronPhoenixInverter`), because an Inverter RS shares the service with different codes.
 */
export const VICTRON_SERVICE_MODES: Readonly<Record<string, VictronModeTable>> = {
  vebus: INVERTER_CHARGER_MODES,
  multi: INVERTER_CHARGER_MODES,
  inverter: { on: 2, off: 4, eco: 5 },
  charger: { on: 1, off: 0 },
  solarcharger: { on: 1, off: 4 },
  alternator: { on: 1, off: 4 },
  dcdc: { on: 1, off: 4 },
  battery: { on: 3, standby: 252 },
};

/** Whether a `/ProductId` identifies a VE.Direct Phoenix inverter (`0xA200..0xA2FF`). */
export function isVictronPhoenixInverter(productId: number | null): boolean {
  return (
    typeof productId === 'number' &&
    Number.isInteger(productId) &&
    productId >= VICTRON_PHOENIX_PRODUCT_ID_MIN &&
    productId <= VICTRON_PHOENIX_PRODUCT_ID_MAX
  );
}

/** GX ESS `/Settings/CGwacs/Hub4Mode` (register 2902) canonical modes (1..3). */
export const VICTRON_HUB4_MODES = [
  'phase_compensation',
  'no_phase_compensation',
  'external_control',
] as const;
export type VictronHub4Mode = (typeof VICTRON_HUB4_MODES)[number];

export const VICTRON_HUB4_MODE_BY_CODE: Readonly<Record<number, VictronHub4Mode>> = {
  1: 'phase_compensation',
  2: 'no_phase_compensation',
  3: 'external_control',
};

export const VICTRON_HUB4_MODE_CODES: Readonly<Record<VictronHub4Mode, number>> = {
  phase_compensation: 1,
  no_phase_compensation: 2,
  external_control: 3,
};

export function decodeVictronHub4Mode(code: number): VictronHub4Mode | null {
  return Number.isInteger(code) && Object.hasOwn(VICTRON_HUB4_MODE_BY_CODE, code)
    ? (VICTRON_HUB4_MODE_BY_CODE[code] ?? null)
    : null;
}

/** GX BatteryLife and Multi RS ESS operating modes (excluding external control). */
export const VICTRON_ESS_OPERATING_MODES = ['optimized_batterylife', 'optimized', 'keep_charged'] as const;
export type VictronEssOperatingMode = (typeof VICTRON_ESS_OPERATING_MODES)[number];
export type VictronDeviceEssMode = VictronEssOperatingMode | 'external_control';

/** GX `/Settings/CGwacs/BatteryLife/State` (register 2900) codes written for each operating mode. */
export const VICTRON_BATTERYLIFE_WRITE_CODES: Readonly<Record<VictronEssOperatingMode, number>> = {
  optimized_batterylife: 1,
  optimized: 10,
  keep_charged: 9,
};

/** Decodes GX `/Settings/CGwacs/BatteryLife/State` (1..8 BatteryLife, 9 Keep charged, 10..12 Optimized). */
export function decodeVictronBatteryLifeMode(code: number): VictronEssOperatingMode | null {
  if (!Number.isInteger(code)) return null;
  if (code >= 1 && code <= 8) return 'optimized_batterylife';
  if (code === 9) return 'keep_charged';
  if (code >= 10 && code <= 12) return 'optimized';
  return null;
}

/** Multi RS and ACSystem `/Settings/Ess/Mode` codes for non-external operating modes (0..2). */
export const VICTRON_DEVICE_ESS_MODE_CODES: Readonly<Record<VictronEssOperatingMode, number>> = {
  optimized_batterylife: 0,
  optimized: 1,
  keep_charged: 2,
};

/** Decodes Multi RS and ACSystem `/Settings/Ess/Mode` (0..2 operating modes, 3 external control). */
export function decodeVictronDeviceEssMode(code: number): VictronDeviceEssMode | null {
  if (!Number.isInteger(code)) return null;
  if (code === 0) return 'optimized_batterylife';
  if (code === 1) return 'optimized';
  if (code === 2) return 'keep_charged';
  if (code === 3) return 'external_control';
  return null;
}

/** GX `/Dc/Battery/State` (register 844) canonical states (0..2). */
export const VICTRON_BATTERY_STATES = ['idle', 'charging', 'discharging'] as const;
export type VictronBatteryState = (typeof VICTRON_BATTERY_STATES)[number];

export const VICTRON_BATTERY_STATE_BY_CODE: Readonly<Record<number, VictronBatteryState>> = {
  0: 'idle',
  1: 'charging',
  2: 'discharging',
};

export function decodeVictronBatteryState(code: number): VictronBatteryState | null {
  return Number.isInteger(code) && Object.hasOwn(VICTRON_BATTERY_STATE_BY_CODE, code)
    ? (VICTRON_BATTERY_STATE_BY_CODE[code] ?? null)
    : null;
}

/**
 * VE.Bus `/State` (register 31) canonical hardware states.
 * Note: code 8 is Victron's `Passthru` (Home maps this to `on_grid` to preserve recorded state history),
 * and code 244 is Venus OS's runtime `Sustain` state.
 */
export const VICTRON_VEBUS_STATE_BY_CODE = {
  0: 'off',
  1: 'low_power',
  2: 'fault',
  3: 'bulk',
  4: 'absorption',
  5: 'float',
  6: 'storage',
  7: 'equalize',
  8: 'passthru',
  9: 'inverting',
  10: 'power_assist',
  11: 'power_supply',
  244: 'sustain',
  252: 'external_control',
} as const;

export type VictronVebusState =
  (typeof VICTRON_VEBUS_STATE_BY_CODE)[keyof typeof VICTRON_VEBUS_STATE_BY_CODE];

export function decodeVictronVebusState(code: number): VictronVebusState | null {
  return Number.isInteger(code) && Object.hasOwn(VICTRON_VEBUS_STATE_BY_CODE, code)
    ? ((VICTRON_VEBUS_STATE_BY_CODE as Readonly<Record<number, VictronVebusState>>)[code] ?? null)
    : null;
}

/* EV Charging Station hardware knowledge --------------------------------------------------------- */

export interface VictronEvcsModelInfo {
  readonly model: string;
  readonly display: boolean;
}

/** Victron EV Charging Station product ids (register 5000) and model hardware capabilities. */
export const VICTRON_EVCS_MODELS: Readonly<Record<number, VictronEvcsModelInfo>> = {
  49187: { model: 'EVCS 32A V2', display: true },
  49188: { model: 'AC22', display: false },
  49189: { model: 'AC22E', display: true },
  49190: { model: 'AC22NS', display: false },
  49191: { model: 'EVCS 32A NS V2', display: false },
};

/** Whether a register 5000 product id identifies a known Victron EV Charging Station. */
export function isVictronEvcsProduct(productId: number): boolean {
  return Number.isInteger(productId) && Object.hasOwn(VICTRON_EVCS_MODELS, productId);
}

/** EVCS operating modes (register 5009 / GX `evcharger` `/Mode`): 0 manual, 1 auto, 2 scheduled. */
export const VICTRON_EVCS_MODES = ['manual', 'auto', 'scheduled'] as const;
export type VictronEvcsMode = (typeof VICTRON_EVCS_MODES)[number];

export function decodeVictronEvcsMode(code: number): VictronEvcsMode | null {
  return Number.isInteger(code) && code >= 0 && code < VICTRON_EVCS_MODES.length
    ? (VICTRON_EVCS_MODES[code] ?? null)
    : null;
}

export type VictronEvcsPosition = 'output' | 'input';

export function decodeVictronEvcsPosition(code: number): VictronEvcsPosition | null {
  if (code === 0) return 'output';
  if (code === 1) return 'input';
  return null;
}

/** EVCS status code indicating no vehicle is connected. */
export const VICTRON_EVCS_DISCONNECTED_CODE = 0;
/** EVCS status code indicating welded contactor contacts (unsafe to operate). */
export const VICTRON_EVCS_WELDED_CONTACTS_CODE = 9;
/** EVCS status codes indicating a ground fault (8) or residual current / earth leakage (11). */
export const VICTRON_EVCS_EARTH_FAULT_CODES: ReadonlySet<number> = new Set([8, 11]);
/** EVCS status codes representing hardware faults at the charging station (8..14). */
export const VICTRON_EVCS_FAULT_CODES: ReadonlySet<number> = new Set([8, 9, 10, 11, 12, 13, 14]);

/**
 * EVCS status enum decoded from holding register 5015 (and GX `evcharger` `/Status` register 3824).
 * Codes 15..19 are reserved by Victron and intentionally decode to null.
 */
export const VICTRON_EVCS_STATUS_BY_CODE = {
  0: 'disconnected',
  1: 'connected',
  2: 'charging',
  3: 'charged',
  4: 'waiting_for_sun',
  5: 'waiting_for_rfid',
  6: 'waiting_for_start',
  7: 'low_soc',
  8: 'ground_test_error',
  9: 'welded_contacts_test_error',
  10: 'cp_input_test_error',
  11: 'residual_current_detected',
  12: 'undervoltage_detected',
  13: 'overvoltage_detected',
  14: 'overheating_detected',
  20: 'charging_limit',
  21: 'starting_charge',
  22: 'switching_to_3_phase',
  23: 'switching_to_1_phase',
  24: 'stopping_charge',
} as const;

export type VictronEvcsStatus =
  (typeof VICTRON_EVCS_STATUS_BY_CODE)[keyof typeof VICTRON_EVCS_STATUS_BY_CODE];

export function decodeVictronEvcsStatus(code: number): VictronEvcsStatus | null {
  return Number.isInteger(code) && Object.hasOwn(VICTRON_EVCS_STATUS_BY_CODE, code)
    ? ((VICTRON_EVCS_STATUS_BY_CODE as Readonly<Record<number, VictronEvcsStatus>>)[code] ?? null)
    : null;
}

export function isVictronEvcsFault(statusCode: number): boolean {
  return Number.isInteger(statusCode) && VICTRON_EVCS_FAULT_CODES.has(statusCode);
}

/** Whether an EVCS status indicates welded contacts or an earth fault (unsafe to change). */
export function isVictronEvcsUnsafe(statusCode: number): boolean {
  return (
    statusCode === VICTRON_EVCS_WELDED_CONTACTS_CODE ||
    (Number.isInteger(statusCode) && VICTRON_EVCS_EARTH_FAULT_CODES.has(statusCode))
  );
}

/* Pure wire decoding ----------------------------------------------------------------------------- */

function isUint16(word: unknown): word is number {
  return typeof word === 'number' && Number.isInteger(word) && word >= 0 && word <= 0xffff;
}

function validSlice(words: ArrayLike<number>, offset: number, count: number): boolean {
  if (!Number.isInteger(offset) || !Number.isInteger(count) || offset < 0 || count < 0) return false;
  if (offset + count > words.length) return false;
  for (let i = 0; i < count; i++) {
    if (!isUint16(words[offset + i])) return false;
  }
  return true;
}

export function decodeVictronUint16(word: number): number | null {
  return isUint16(word) ? word : null;
}

export function decodeVictronInt16(word: number): number | null {
  if (!isUint16(word)) return null;
  return word >= 0x8000 ? word - 0x10000 : word;
}

export function decodeVictronUint32(highWord: number, lowWord: number): number | null {
  if (!isUint16(highWord) || !isUint16(lowWord)) return null;
  return highWord * 0x10000 + lowWord;
}

export function decodeVictronInt32(highWord: number, lowWord: number): number | null {
  const unsigned = decodeVictronUint32(highWord, lowWord);
  if (unsigned === null) return null;
  return unsigned >= 0x80000000 ? unsigned - 0x100000000 : unsigned;
}

/** Lossy UTF-8 decoder (replaces malformed bytes with U+FFFD), without `Buffer` or `TextDecoder`. */
function decodeUtf8Bytes(bytes: readonly number[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] as number;
    if (b0 < 0x80) {
      out.push(String.fromCharCode(b0));
      i += 1;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      const b1 = bytes[i + 1];
      if (b1 !== undefined && (b1 & 0xc0) === 0x80) {
        out.push(String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f)));
        i += 2;
        continue;
      }
      out.push('\ufffd');
      i += 1;
      continue;
    }
    if (b0 >= 0xe0 && b0 <= 0xef) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b1Min = b0 === 0xe0 ? 0xa0 : 0x80;
      const b1Max = b0 === 0xed ? 0x9f : 0xbf;
      if (b1 !== undefined && b1 >= b1Min && b1 <= b1Max) {
        if (b2 !== undefined && (b2 & 0xc0) === 0x80) {
          out.push(String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)));
          i += 3;
        } else {
          out.push('\ufffd');
          i += 2;
        }
        continue;
      }
      out.push('\ufffd');
      i += 1;
      continue;
    }
    if (b0 >= 0xf0 && b0 <= 0xf4) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      const b1Min = b0 === 0xf0 ? 0x90 : 0x80;
      const b1Max = b0 === 0xf4 ? 0x8f : 0xbf;
      if (b1 !== undefined && b1 >= b1Min && b1 <= b1Max) {
        if (b2 !== undefined && (b2 & 0xc0) === 0x80) {
          if (b3 !== undefined && (b3 & 0xc0) === 0x80) {
            const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
            out.push(String.fromCodePoint(cp));
            i += 4;
          } else {
            out.push('\ufffd');
            i += 3;
          }
        } else {
          out.push('\ufffd');
          i += 2;
        }
        continue;
      }
      out.push('\ufffd');
      i += 1;
      continue;
    }
    out.push('\ufffd');
    i += 1;
  }
  return out.join('');
}

/**
 * Decodes a GX string register (high byte first per 16-bit word, NUL-terminated, Latin-1),
 * stripping control characters and trimming whitespace.
 */
export function decodeVictronStringBe(
  words: ArrayLike<number>,
  offset = 0,
  count = words.length - offset,
): string {
  if (!Number.isInteger(offset) || !Number.isInteger(count) || offset < 0 || count <= 0) return '';
  const limit = Math.min(words.length, offset + count);
  let text = '';
  for (let i = offset; i < limit; i++) {
    const w = words[i];
    if (w === undefined) break;
    const hi = (w >> 8) & 0xff;
    if (hi === 0) break;
    text += String.fromCharCode(hi);
    const lo = w & 0xff;
    if (lo === 0) break;
    text += String.fromCharCode(lo);
  }
  return text.replace(/[^\x20-\x7e\xa0-\xff]/g, '').trim();
}

/**
 * Decodes a standalone EVCS string register (low byte first per 16-bit word, NUL-terminated),
 * stripping Unicode control characters and trimming whitespace.
 */
export function decodeVictronStringLe(
  words: ArrayLike<number>,
  offset = 0,
  count = words.length - offset,
  encoding: 'latin1' | 'utf8' = 'latin1',
): string {
  if (!Number.isInteger(offset) || !Number.isInteger(count) || offset < 0 || count <= 0) return '';
  const limit = Math.min(words.length, offset + count);
  const bytes: number[] = [];
  for (let i = offset; i < limit; i++) {
    const w = words[i];
    if (w === undefined) break;
    const lo = w & 0xff;
    if (lo === 0) break;
    bytes.push(lo);
    const hi = (w >> 8) & 0xff;
    if (hi === 0) break;
    bytes.push(hi);
  }
  const raw = encoding === 'utf8' ? decodeUtf8Bytes(bytes) : String.fromCharCode(...bytes);
  return raw.replace(/\p{C}/gu, '').trim();
}

/**
 * Decodes a raw value from Modbus register words (high word first for multi-word integers,
 * big-endian Latin-1 for GX strings). Returns null on reserved types, truncated buffers,
 * or invalid non-uint16 register words.
 */
export function decodeVictronRaw(
  type: VictronRegisterType,
  words: ArrayLike<number>,
  offset = 0,
  size?: number,
): VictronRawValue | null {
  switch (type) {
    case 'uint16': {
      const needed = size ?? 1;
      if (needed !== 1 || !validSlice(words, offset, 1)) return null;
      return decodeVictronUint16(words[offset] as number);
    }
    case 'int16': {
      const needed = size ?? 1;
      if (needed !== 1 || !validSlice(words, offset, 1)) return null;
      return decodeVictronInt16(words[offset] as number);
    }
    case 'uint32': {
      const needed = size ?? 2;
      if (needed !== 2 || !validSlice(words, offset, 2)) return null;
      return decodeVictronUint32(words[offset] as number, words[offset + 1] as number);
    }
    case 'int32': {
      const needed = size ?? 2;
      if (needed !== 2 || !validSlice(words, offset, 2)) return null;
      return decodeVictronInt32(words[offset] as number, words[offset + 1] as number);
    }
    case 'uint64': {
      const needed = size ?? 4;
      if (needed !== 4 || !validSlice(words, offset, 4)) return null;
      let v = 0n;
      for (let i = 0; i < 4; i++) v = (v << 16n) | BigInt(words[offset + i] as number);
      return Number(v);
    }
    case 'string': {
      const needed = size ?? words.length - offset;
      if (!validSlice(words, offset, needed)) return null;
      return decodeVictronStringBe(words, offset, needed);
    }
    default:
      return null;
  }
}

/** Scales a raw register value using Victron's `attributes.csv` divisor (`value = raw / scale`). */
export function scaleVictronValue(raw: VictronRawValue | null, scale: number): VictronRawValue | null {
  if (raw === null || typeof raw === 'string') return raw;
  if (!Number.isFinite(raw) || !Number.isFinite(scale) || scale === 0) return null;
  if (scale === 1) return Object.is(raw, -0) ? 0 : raw;
  const value = raw / scale;
  const places = Math.max(0, Math.ceil(Math.log10(Math.abs(scale))));
  const rounded = Number(value.toFixed(Math.min(places, 6)));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Decodes and scales a single register according to its shape (`type`, `size`, `scale`). */
export function decodeVictronRegister(
  spec: VictronRegisterShape,
  words: ArrayLike<number>,
  offset = 0,
): VictronRawValue | null {
  return scaleVictronValue(decodeVictronRaw(spec.type, words, offset, spec.size), spec.scale);
}

/**
 * Decodes GX register 2704 (`MaxDischargePower`, `int16`, 10 W units).
 * Negative signed values (such as `-1` = `0xffff`) stay unscaled because `-1` means unlimited.
 */
export function decodeVictronMaxDischargeW(rawUint16: number): number | null {
  const signed = decodeVictronInt16(rawUint16);
  if (signed === null) return null;
  return signed < 0 ? signed : signed * VICTRON_MAX_DISCHARGE_COARSE_STEP_W;
}

/**
 * Decodes GX register 2706 (`MaxFeedInPower`, `int16`, 100 W units).
 * Negative signed values (such as `-1` = `0xffff`) stay unscaled because `-1` means unlimited.
 */
export function decodeVictronMaxFeedInW(rawUint16: number): number | null {
  const signed = decodeVictronInt16(rawUint16);
  if (signed === null) return null;
  return signed < 0 ? signed : signed * VICTRON_MAX_FEED_IN_COARSE_STEP_W;
}

/**
 * Reconciles the exact grid setpoint register (2700) with its coarse 100 W twin (2703).
 * Beyond ±32,765 W newer GX firmware clips 2700 and older firmware wraps it around; when the
 * two registers disagree by at least 100 W or the exact register is past its reliable bound,
 * the coarse register wins and `rounded` is true.
 */
export function reconcileVictronGridSetpoint(
  exactW: number,
  coarseW: number | null,
): { readonly value: number; readonly rounded: boolean } {
  const apart = coarseW !== null && Math.abs(exactW - coarseW) >= VICTRON_GRID_SETPOINT_COARSE_STEP_W;
  if (apart || Math.abs(exactW) > VICTRON_GRID_SETPOINT_EXACT_MAX_W) {
    return { value: coarseW ?? exactW, rounded: true };
  }
  return { value: exactW, rounded: false };
}

/**
 * Decodes an EVCS firmware register pair (5007/5008).
 * Example: `0x0001, 0x2102` → `1.21~2`; `0x0002, 0x05ff` → `2.05` (`0xff` or `0` is a release).
 */
export function decodeVictronEvcsFirmware(hi: number, lo: number): string | null {
  if (!isUint16(hi) || !isUint16(lo)) return null;
  const major = hi & 0xff;
  const minor = lo >> 8;
  const beta = lo & 0xff;
  const build = beta && beta !== 0xff ? `~${beta}` : '';
  return `${major.toString(16)}.${minor.toString(16).padStart(2, '0')}${build}`;
}

/** Whether an EVCS firmware register pair (5007/5008) is at least `minVersion` (`(hi & 0xff) * 0x10000 + lo`). */
export function victronEvcsFirmwareAtLeast(hi: number, lo: number, minVersion: number): boolean {
  if (!isUint16(hi) || !isUint16(lo) || !Number.isInteger(minVersion)) return false;
  return (hi & 0xff) * 0x10000 + lo >= minVersion;
}

/* Pure block decoders for GX and standalone EVCS reads ------------------------------------------- */

export interface VictronGxPowerReading {
  readonly pvOnOutputW: readonly [number, number, number];
  readonly pvOnGridW: readonly [number, number, number];
  readonly pvOnGensetW: readonly [number, number, number];
  readonly pvTotalW: number;
  readonly consumptionW: readonly [number, number, number];
  readonly consumptionTotalW: number;
  readonly gridW: readonly [number, number, number];
  readonly gridTotalW: number;
}

/** Decodes GX unit 100 holding registers 808..822 (15 contiguous words). */
export function decodeVictronGxPowerBlock(words: ArrayLike<number>): VictronGxPowerReading | null {
  if (!validSlice(words, 0, 15)) return null;
  const pvOnOutputW: readonly [number, number, number] = [
    words[0] as number,
    words[1] as number,
    words[2] as number,
  ];
  const pvOnGridW: readonly [number, number, number] = [
    words[3] as number,
    words[4] as number,
    words[5] as number,
  ];
  const pvOnGensetW: readonly [number, number, number] = [
    words[6] as number,
    words[7] as number,
    words[8] as number,
  ];
  const consumptionW: readonly [number, number, number] = [
    words[9] as number,
    words[10] as number,
    words[11] as number,
  ];
  const gridL1 = decodeVictronInt16(words[12] as number) as number;
  const gridL2 = decodeVictronInt16(words[13] as number) as number;
  const gridL3 = decodeVictronInt16(words[14] as number) as number;
  const gridW: readonly [number, number, number] = [gridL1, gridL2, gridL3];
  return {
    pvOnOutputW,
    pvOnGridW,
    pvOnGensetW,
    pvTotalW:
      pvOnOutputW[0] +
      pvOnOutputW[1] +
      pvOnOutputW[2] +
      pvOnGridW[0] +
      pvOnGridW[1] +
      pvOnGridW[2] +
      pvOnGensetW[0] +
      pvOnGensetW[1] +
      pvOnGensetW[2],
    consumptionW,
    consumptionTotalW: consumptionW[0] + consumptionW[1] + consumptionW[2],
    gridW,
    gridTotalW: gridL1 + gridL2 + gridL3,
  };
}

export interface VictronGxBatteryReading {
  readonly voltageV: number;
  readonly currentA: number;
  readonly powerW: number;
  readonly socPct: number;
  readonly stateCode: number;
  readonly state: VictronBatteryState | null;
}

/** Decodes GX unit 100 holding registers 840..844 (5 contiguous words). */
export function decodeVictronGxBatteryBlock(words: ArrayLike<number>): VictronGxBatteryReading | null {
  if (!validSlice(words, 0, 5)) return null;
  const voltageV = scaleVictronValue(words[0] as number, VICTRON_GX_REGISTERS.batteryVoltage.scale) as number;
  const currentA = scaleVictronValue(
    decodeVictronInt16(words[1] as number),
    VICTRON_GX_REGISTERS.batteryCurrent.scale,
  ) as number;
  const powerW = decodeVictronInt16(words[2] as number) as number;
  const socPct = words[3] as number;
  const stateCode = words[4] as number;
  return {
    voltageV,
    currentA,
    powerW,
    socPct,
    stateCode,
    state: decodeVictronBatteryState(stateCode),
  };
}

export interface VictronGxEssPowerReading {
  readonly gridSetpointW: number;
  readonly maxDischargeCoarseW: number;
  readonly maxChargeCurrentA: number;
  readonly maxFeedInCoarseW: number;
}

/** Decodes GX unit 100 holding registers 2700..2706 (7 contiguous words). */
export function decodeVictronGxEssPowerBlock(words: ArrayLike<number>): VictronGxEssPowerReading | null {
  if (!validSlice(words, 0, 7)) return null;
  return {
    gridSetpointW: decodeVictronInt16(words[0] as number) as number,
    maxDischargeCoarseW: decodeVictronMaxDischargeW(words[4] as number) as number,
    maxChargeCurrentA: decodeVictronInt16(words[5] as number) as number,
    maxFeedInCoarseW: decodeVictronMaxFeedInW(words[6] as number) as number,
  };
}

export interface VictronGxEssModeReading {
  readonly minSocPct: number;
  readonly hub4ModeCode: number;
  readonly hub4Mode: VictronHub4Mode | null;
}

/** Decodes GX unit 100 holding registers 2901..2902 (2 contiguous words). */
export function decodeVictronGxEssModeBlock(words: ArrayLike<number>): VictronGxEssModeReading | null {
  if (!validSlice(words, 0, 2)) return null;
  const minSocPct = scaleVictronValue(words[0] as number, VICTRON_GX_REGISTERS.minSoc.scale) as number;
  const hub4ModeCode = words[1] as number;
  return {
    minSocPct,
    hub4ModeCode,
    hub4Mode: decodeVictronHub4Mode(hub4ModeCode),
  };
}

export interface VictronEvcsBlockReading {
  readonly productId: number;
  readonly modelInfo: VictronEvcsModelInfo | null;
  readonly serial: string;
  readonly firmwareHigh: number;
  readonly firmwareLow: number;
  readonly firmware: string;
  readonly name: string;
  readonly modeCode: number;
  readonly mode: VictronEvcsMode | null;
  readonly charging: boolean;
  readonly statusCode: number;
  readonly status: VictronEvcsStatus | null;
  readonly powerW: number;
  readonly phasesW: readonly [number, number, number];
  readonly setCurrentA: number;
  readonly maxCurrentA: number;
  readonly currentA: number;
  readonly sessionTimeS: number;
  readonly sessionEnergyKwh: number;
  readonly sessionCost: number;
  readonly totalEnergyKwh: number;
  readonly position: VictronEvcsPosition | null;
  readonly autostart: boolean;
  readonly hasDisplayRegister: boolean;
  readonly hasMinCurrentRegister: boolean;
}

/** Decodes standalone EVCS unit 1 holding registers 5000..5049 (50 contiguous words). */
export function decodeVictronEvcsBlock(words: ArrayLike<number>): VictronEvcsBlockReading | null {
  if (!validSlice(words, 0, VICTRON_EVCS_BLOCK_LENGTH)) return null;
  const at = (address: number): number => words[address - VICTRON_EVCS_BLOCK_START] as number;
  const productId = at(VICTRON_EVCS_REGISTERS.productId.address);
  const modelInfo = isVictronEvcsProduct(productId) ? (VICTRON_EVCS_MODELS[productId] ?? null) : null;
  const firmwareHigh = at(VICTRON_EVCS_REGISTERS.firmwareHigh.address);
  const firmwareLow = at(VICTRON_EVCS_REGISTERS.firmwareLow.address);
  const modeCode = at(VICTRON_EVCS_REGISTERS.mode.address);
  const statusCode = at(VICTRON_EVCS_REGISTERS.status.address);
  const sessionTimeS = decodeVictronUint32(
    at(VICTRON_EVCS_REGISTERS.sessionTime.address),
    at(VICTRON_EVCS_REGISTERS.sessionTime.address + 1),
  ) as number;
  const totalEnergyRaw = decodeVictronUint32(
    at(VICTRON_EVCS_REGISTERS.totalEnergy.address),
    at(VICTRON_EVCS_REGISTERS.totalEnergy.address + 1),
  ) as number;
  return {
    productId,
    modelInfo,
    serial: decodeVictronStringLe(
      words,
      VICTRON_EVCS_REGISTERS.serial.address - VICTRON_EVCS_BLOCK_START,
      VICTRON_EVCS_REGISTERS.serial.size,
      'latin1',
    ),
    firmwareHigh,
    firmwareLow,
    firmware: decodeVictronEvcsFirmware(firmwareHigh, firmwareLow) as string,
    name: decodeVictronStringLe(
      words,
      VICTRON_EVCS_REGISTERS.name.address - VICTRON_EVCS_BLOCK_START,
      VICTRON_EVCS_REGISTERS.name.size,
      'utf8',
    ),
    modeCode,
    mode: decodeVictronEvcsMode(modeCode),
    charging: at(VICTRON_EVCS_REGISTERS.charging.address) === 1,
    statusCode,
    status: decodeVictronEvcsStatus(statusCode),
    powerW: at(VICTRON_EVCS_REGISTERS.power.address),
    phasesW: [
      at(VICTRON_EVCS_REGISTERS.powerL1.address),
      at(VICTRON_EVCS_REGISTERS.powerL2.address),
      at(VICTRON_EVCS_REGISTERS.powerL3.address),
    ],
    setCurrentA: at(VICTRON_EVCS_REGISTERS.setCurrent.address),
    maxCurrentA: at(VICTRON_EVCS_REGISTERS.maxCurrent.address),
    currentA: scaleVictronValue(
      at(VICTRON_EVCS_REGISTERS.actualCurrent.address),
      VICTRON_EVCS_REGISTERS.actualCurrent.scale,
    ) as number,
    sessionTimeS,
    sessionEnergyKwh: scaleVictronValue(
      at(VICTRON_EVCS_REGISTERS.sessionEnergy.address),
      VICTRON_EVCS_REGISTERS.sessionEnergy.scale,
    ) as number,
    sessionCost: scaleVictronValue(
      at(VICTRON_EVCS_REGISTERS.sessionCost.address),
      VICTRON_EVCS_REGISTERS.sessionCost.scale,
    ) as number,
    totalEnergyKwh: scaleVictronValue(totalEnergyRaw, VICTRON_EVCS_REGISTERS.totalEnergy.scale) as number,
    position: decodeVictronEvcsPosition(at(VICTRON_EVCS_REGISTERS.position.address)),
    autostart: at(VICTRON_EVCS_REGISTERS.autostart.address) === 1,
    hasDisplayRegister:
      Boolean(modelInfo?.display) &&
      victronEvcsFirmwareAtLeast(firmwareHigh, firmwareLow, VICTRON_EVCS_FIRMWARE_DISPLAY_MIN),
    hasMinCurrentRegister: victronEvcsFirmwareAtLeast(
      firmwareHigh,
      firmwareLow,
      VICTRON_EVCS_FIRMWARE_MIN_CURRENT_MIN,
    ),
  };
}

/* Model validation, probe decoding, and typed capability summaries ------------------------------- */

/**
 * Validates a Victron GX VRM portal serial (12 hex digits) and normalizes it to lower-case.
 * Returns `null` when missing or not matching `VICTRON_GX_SERIAL_PATTERN`.
 */
export function validateVictronGxSerial(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return VICTRON_GX_SERIAL_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
}

export interface VictronEvcsProbeResult {
  readonly productId: number;
  readonly modelInfo: VictronEvcsModelInfo;
  readonly model: string;
  readonly serial: string;
  readonly firmwareHigh: number;
  readonly firmwareLow: number;
  readonly firmware: string;
  readonly hasDisplayRegister: boolean;
  readonly hasMinCurrentRegister: boolean;
}

/**
 * Decodes the 9-word standalone EVCS identification probe (unit 1 holding registers 5000..5008).
 * Returns `null` if the words are invalid or the product id is not a known Victron EVCS model.
 */
export function decodeVictronEvcsProbe(words: ArrayLike<number>): VictronEvcsProbeResult | null {
  if (!validSlice(words, 0, 9)) return null;
  const productId = words[0] as number;
  if (!isVictronEvcsProduct(productId)) return null;
  const modelInfo = VICTRON_EVCS_MODELS[productId];
  if (!modelInfo) return null;
  const firmwareHigh = words[7] as number;
  const firmwareLow = words[8] as number;
  const firmware = decodeVictronEvcsFirmware(firmwareHigh, firmwareLow);
  if (firmware === null) return null;
  const serial = decodeVictronStringLe(
    words,
    VICTRON_EVCS_REGISTERS.serial.address - VICTRON_EVCS_BLOCK_START,
    VICTRON_EVCS_REGISTERS.serial.size,
    'latin1',
  );
  return {
    productId,
    modelInfo,
    model: modelInfo.model,
    serial,
    firmwareHigh,
    firmwareLow,
    firmware,
    hasDisplayRegister:
      modelInfo.display &&
      victronEvcsFirmwareAtLeast(firmwareHigh, firmwareLow, VICTRON_EVCS_FIRMWARE_DISPLAY_MIN),
    hasMinCurrentRegister: victronEvcsFirmwareAtLeast(
      firmwareHigh,
      firmwareLow,
      VICTRON_EVCS_FIRMWARE_MIN_CURRENT_MIN,
    ),
  };
}

export interface VictronEvcsCapabilities {
  readonly productId: number;
  readonly model: string | null;
  readonly firmware: string;
  readonly serial: string;
  readonly hasDisplay: boolean;
  readonly hasMinCurrentRegister: boolean;
  readonly minCurrentFloorA: number;
  readonly maxCurrentA: number;
  readonly faultActive: boolean;
  readonly unsafeToModify: boolean;
}

/** Extracts pure read-only hardware capability metadata from a decoded standalone EVCS block. */
export function describeVictronEvcsCapabilities(block: VictronEvcsBlockReading): VictronEvcsCapabilities {
  return {
    productId: block.productId,
    model: block.modelInfo?.model ?? null,
    firmware: block.firmware,
    serial: block.serial,
    hasDisplay: block.hasDisplayRegister,
    hasMinCurrentRegister: block.hasMinCurrentRegister,
    minCurrentFloorA: VICTRON_EVCS_MIN_CURRENT_A,
    maxCurrentA: block.maxCurrentA,
    faultActive: isVictronEvcsFault(block.statusCode),
    unsafeToModify: isVictronEvcsUnsafe(block.statusCode),
  };
}

export interface VictronGxFlowSummary {
  readonly solarW: number;
  readonly consumptionW: number;
  readonly gridW: number;
  readonly batteryW: number | null;
  readonly batterySocPct: number | null;
}

/** Pure derived energy-flow summary from decoded GX power and optional battery blocks. */
export function summarizeVictronGxFlow(
  power: VictronGxPowerReading,
  battery?: VictronGxBatteryReading | null,
): VictronGxFlowSummary {
  return {
    solarW: power.pvTotalW,
    consumptionW: power.consumptionTotalW,
    gridW: power.gridTotalW,
    batteryW: battery ? battery.powerW : null,
    batterySocPct: battery ? battery.socPct : null,
  };
}

export type VictronEvcsCurrentValidation =
  | { readonly ok: true; readonly amps: number }
  | {
      readonly ok: false;
      readonly reason: 'not_integer' | 'out_of_range';
      readonly minA: number;
      readonly maxA: number;
    };

/** Validates an EVCS charging current against hardware bounds (whole amps within `[minA, maxA]`). */
export function validateVictronEvcsCurrentA(
  value: unknown,
  bounds: { readonly minA?: number; readonly maxA: number },
): VictronEvcsCurrentValidation {
  const minA = bounds.minA ?? VICTRON_EVCS_MIN_CURRENT_A;
  const maxA = bounds.maxA;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return { ok: false, reason: 'not_integer', minA, maxA };
  }
  if (value < minA || value > maxA) {
    return { ok: false, reason: 'out_of_range', minA, maxA };
  }
  return { ok: true, amps: value };
}
