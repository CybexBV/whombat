// HomeWizard Energy local API v1 and v2 wire schemas and normalization helpers, following HomeWizard's official
// documentation (https://api-documentation.homewizard.com/).
import { z } from 'zod';

const finiteNumber = z.number().finite();
const optionalNumber = finiteNumber.nullable().optional();
const optionalString = z.string().nullable().optional();
const optionalBoolean = z.boolean().nullable().optional();

/** Basic device info returned by `GET /api` on both v1 and v2. */
export const HomeWizardDeviceInfoSchema = z.object({
  product_type: z.string().min(1),
  product_name: z.string().min(1),
  serial: z.string().min(1),
  firmware_version: z.string().min(1),
  api_version: z.string().min(1),
});
export type HomeWizardDeviceInfo = z.infer<typeof HomeWizardDeviceInfoSchema>;

/** External utility meter attached to a smart meter (gas, water, heat) on v1 or v2. */
export const HomeWizardExternalDeviceSchema = z.object({
  unique_id: z.string().min(1),
  type: z.string().min(1),
  timestamp: z.union([z.number(), z.string()]).nullable().optional(),
  value: optionalNumber,
  unit: optionalString,
});
export type HomeWizardExternalDevice = z.infer<typeof HomeWizardExternalDeviceSchema>;

/** Measurement payload from v1 `GET /api/v1/data` across P1, kWh (1/3-phase), Energy Socket, and Watermeter. */
export const HomeWizardV1DataSchema = z.object({
  unique_id: optionalString,
  smr_version: optionalNumber,
  meter_model: optionalString,
  wifi_ssid: optionalString,
  wifi_strength: optionalNumber,
  active_tariff: optionalNumber,
  total_power_import_kwh: optionalNumber,
  total_power_import_t1_kwh: optionalNumber,
  total_power_import_t2_kwh: optionalNumber,
  total_power_import_t3_kwh: optionalNumber,
  total_power_import_t4_kwh: optionalNumber,
  total_power_export_kwh: optionalNumber,
  total_power_export_t1_kwh: optionalNumber,
  total_power_export_t2_kwh: optionalNumber,
  total_power_export_t3_kwh: optionalNumber,
  total_power_export_t4_kwh: optionalNumber,
  active_power_w: optionalNumber,
  active_power_l1_w: optionalNumber,
  active_power_l2_w: optionalNumber,
  active_power_l3_w: optionalNumber,
  active_voltage_v: optionalNumber,
  active_voltage_l1_v: optionalNumber,
  active_voltage_l2_v: optionalNumber,
  active_voltage_l3_v: optionalNumber,
  active_current_a: optionalNumber,
  active_current_l1_a: optionalNumber,
  active_current_l2_a: optionalNumber,
  active_current_l3_a: optionalNumber,
  active_frequency_hz: optionalNumber,
  active_apparent_power_va: optionalNumber,
  active_reactive_power_var: optionalNumber,
  active_power_factor: optionalNumber,
  active_power_factor_l1: optionalNumber,
  active_power_factor_l2: optionalNumber,
  active_power_factor_l3: optionalNumber,
  active_power_average_w: optionalNumber,
  // HomeWizard's v1 firmware spells "monthly" without the "h".
  montly_power_peak_w: optionalNumber,
  monthly_power_peak_w: optionalNumber,
  total_gas_m3: optionalNumber,
  gas_timestamp: optionalNumber,
  gas_unique_id: optionalString,
  unique_gas_id: z.union([z.string(), z.number()]).nullable().optional(),
  total_liter_m3: optionalNumber,
  active_liter_lpm: optionalNumber,
  external: z.array(HomeWizardExternalDeviceSchema).nullable().optional(),
});
export type HomeWizardV1Data = z.infer<typeof HomeWizardV1DataSchema>;

/** Energy Socket control state from v1 `GET`/`PUT /api/v1/state`. */
export const HomeWizardV1StateSchema = z.object({
  power_on: optionalBoolean,
  switch_lock: optionalBoolean,
  brightness: optionalNumber,
});
export type HomeWizardV1State = z.infer<typeof HomeWizardV1StateSchema>;

/** Error body returned by v1 endpoints. */
export const HomeWizardV1ErrorSchema = z.object({
  error: z.object({
    id: z.number().int(),
    description: z.string(),
  }),
});

/** Measurement payload from v2 `GET /api/measurement` (and WS `measurement` frame). */
export const HomeWizardV2MeasurementSchema = z.object({
  unique_id: optionalString,
  protocol_version: optionalNumber,
  meter_model: optionalString,
  timestamp: optionalString,
  tariff: optionalNumber,
  energy_import_kwh: optionalNumber,
  energy_import_t1_kwh: optionalNumber,
  energy_import_t2_kwh: optionalNumber,
  energy_import_t3_kwh: optionalNumber,
  energy_import_t4_kwh: optionalNumber,
  energy_export_kwh: optionalNumber,
  energy_export_t1_kwh: optionalNumber,
  energy_export_t2_kwh: optionalNumber,
  energy_export_t3_kwh: optionalNumber,
  energy_export_t4_kwh: optionalNumber,
  power_w: optionalNumber,
  power_l1_w: optionalNumber,
  power_l2_w: optionalNumber,
  power_l3_w: optionalNumber,
  voltage_v: optionalNumber,
  voltage_l1_v: optionalNumber,
  voltage_l2_v: optionalNumber,
  voltage_l3_v: optionalNumber,
  current_a: optionalNumber,
  current_l1_a: optionalNumber,
  current_l2_a: optionalNumber,
  current_l3_a: optionalNumber,
  frequency_hz: optionalNumber,
  apparent_power_va: optionalNumber,
  reactive_power_var: optionalNumber,
  power_factor: optionalNumber,
  power_factor_l1: optionalNumber,
  power_factor_l2: optionalNumber,
  power_factor_l3: optionalNumber,
  average_power_15m_w: optionalNumber,
  monthly_power_peak_w: optionalNumber,
  state_of_charge_pct: optionalNumber,
  cycles: optionalNumber,
  // Future v2 Watermeter fields, accepted defensively.
  water_m3: optionalNumber,
  water_lpm: optionalNumber,
  total_liter_m3: optionalNumber,
  active_liter_lpm: optionalNumber,
  external: z.array(HomeWizardExternalDeviceSchema).nullable().optional(),
});
export type HomeWizardV2Measurement = z.infer<typeof HomeWizardV2MeasurementSchema>;

const v2PowerOnSchema = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((v) => (typeof v === 'boolean' ? v : v === 'true'));

/** System state from v2 `GET`/`PUT /api/system` (and WS `system` frame). */
export const HomeWizardV2SystemSchema = z.object({
  wifi_ssid: optionalString,
  wifi_rssi_db: optionalNumber,
  uptime_s: optionalNumber,
  cloud_enabled: optionalBoolean,
  status_led_brightness_pct: optionalNumber,
  api_v1_enabled: optionalBoolean,
  switch_lock: optionalBoolean,
  power_on: v2PowerOnSchema.nullable().optional(),
});
export type HomeWizardV2System = z.infer<typeof HomeWizardV2SystemSchema>;

export const HOMEWIZARD_BATTERY_MODES = [
  'zero',
  'zero_charge_only',
  'zero_discharge_only',
  'standby',
  'to_full',
  'predictive',
] as const;
export const HomeWizardBatteryModeSchema = z.enum(HOMEWIZARD_BATTERY_MODES);
export type HomeWizardBatteryMode = z.infer<typeof HomeWizardBatteryModeSchema>;

export const HOMEWIZARD_BATTERY_PERMISSIONS = ['charge_allowed', 'discharge_allowed'] as const;
export const HomeWizardBatteryPermissionSchema = z.enum(HOMEWIZARD_BATTERY_PERMISSIONS);
export type HomeWizardBatteryPermission = z.infer<typeof HomeWizardBatteryPermissionSchema>;

/** Battery group status/control from v2 `GET`/`PUT /api/batteries` (hosted on P1 and kWh meters). */
export const HomeWizardV2BatteriesSchema = z.object({
  mode: z.string().min(1).nullable().optional(),
  permissions: z.array(z.string()).nullable().optional(),
  charge_to_full: optionalBoolean,
  battery_count: optionalNumber,
  power_w: optionalNumber,
  target_power_w: optionalNumber,
  max_consumption_w: optionalNumber,
  max_production_w: optionalNumber,
});
export type HomeWizardV2Batteries = z.infer<typeof HomeWizardV2BatteriesSchema>;

/** Response from v2 `POST /api/user` once the device button has been pressed. */
export const HomeWizardV2UserResponseSchema = z.object({
  name: z.string().min(1),
  token: z.string().min(1),
});
export type HomeWizardV2UserResponse = z.infer<typeof HomeWizardV2UserResponseSchema>;

/** Entry in `GET /api/user` listing local and cloud users registered on a v2 device. */
export const HomeWizardV2UserEntrySchema = z.object({
  name: z.string().min(1),
  current: z.boolean().optional(),
});
export type HomeWizardV2UserEntry = z.infer<typeof HomeWizardV2UserEntrySchema>;
export const HomeWizardV2UserListSchema = z.array(HomeWizardV2UserEntrySchema);

/** Error body returned by v2 HTTPS endpoints. */
export const HomeWizardV2ErrorSchema = z.object({
  error: z.string().min(1),
});

/** Incoming frame on v2 WebSocket `wss://<host>/api/ws`. */
export const HomeWizardWsFrameSchema = z.object({
  type: z.string().min(1),
  data: z.unknown().optional(),
});
export type HomeWizardWsFrame = z.infer<typeof HomeWizardWsFrameSchema>;

/** Unified measurement snapshot normalized from either v1 or v2. */
export interface NormalizedExternalMeter {
  uniqueId: string;
  type: string;
  value: number;
  unit: string;
}

export interface NormalizedMeasurement {
  powerW?: number;
  powerL1W?: number;
  powerL2W?: number;
  powerL3W?: number;
  energyImportKwh?: number;
  energyImportT1Kwh?: number;
  energyImportT2Kwh?: number;
  energyImportT3Kwh?: number;
  energyImportT4Kwh?: number;
  energyExportKwh?: number;
  energyExportT1Kwh?: number;
  energyExportT2Kwh?: number;
  energyExportT3Kwh?: number;
  energyExportT4Kwh?: number;
  voltageV?: number;
  voltageL1V?: number;
  voltageL2V?: number;
  voltageL3V?: number;
  currentA?: number;
  currentL1A?: number;
  currentL2A?: number;
  currentL3A?: number;
  frequencyHz?: number;
  apparentPowerVa?: number;
  reactivePowerVar?: number;
  powerFactor?: number;
  powerFactorL1?: number;
  powerFactorL2?: number;
  powerFactorL3?: number;
  activeTariff?: number;
  averagePower15mW?: number;
  monthlyPowerPeakW?: number;
  /** Standalone Watermeter (`HWE-WTR`) lifetime total and live flow rate. */
  waterTotalM3?: number;
  waterFlowLpm?: number;
  stateOfChargePct?: number;
  cycles?: number;
  /** Utility meters attached to a P1 smart meter (gas, water, warm water, heat), keyed by `unique_id`. */
  externalMeters: NormalizedExternalMeter[];
}

/** Unified control/system state normalized from v1 `/api/v1/state` or v2 `/api/system`. */
export interface NormalizedControlState {
  powerOn?: boolean;
  switchLock?: boolean;
  ledBrightnessPct?: number;
}

/** Unified battery group state normalized from v2 `/api/batteries`. */
export interface NormalizedBatteries {
  mode: string;
  permissions?: string[];
  chargeToFull?: boolean;
  batteryCount?: number;
  powerW?: number;
  targetPowerW?: number;
  maxConsumptionW?: number;
  maxProductionW?: number;
}

const UNSUPPORTED_PRODUCTS = new Set(['HWE-DSP', 'HWE-TMP']);
const KWH_PRODUCTS = new Set(['HWE-KWH1', 'HWE-KWH3', 'SDM230-wifi', 'SDM630-wifi']);
const THREE_PHASE_PRODUCTS = new Set(['HWE-KWH3', 'SDM630-wifi']);
const BATTERY_CONTROLLER_PRODUCTS = new Set(['HWE-P1', 'HWE-KWH1', 'HWE-KWH3', 'SDM230-wifi', 'SDM630-wifi']);

const PRODUCT_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  'HWE-P1': 'HomeWizard P1 Meter',
  'HWE-SKT': 'HomeWizard Energy Socket',
  'HWE-KWH1': 'HomeWizard kWh Meter 1-Phase',
  'HWE-KWH3': 'HomeWizard kWh Meter 3-Phase',
  'SDM230-wifi': 'HomeWizard kWh Meter 1-Phase',
  'SDM630-wifi': 'HomeWizard kWh Meter 3-Phase',
  'HWE-WTR': 'HomeWizard Watermeter',
  'HWE-BAT': 'HomeWizard Plug-In Battery',
};

export function isUnsupportedProduct(productType: string): boolean {
  return UNSUPPORTED_PRODUCTS.has(productType);
}

export function isSocketProduct(productType: string): boolean {
  return productType === 'HWE-SKT';
}

export function isKwhMeterProduct(productType: string): boolean {
  return KWH_PRODUCTS.has(productType);
}

export function isThreePhaseMeterProduct(productType: string): boolean {
  return THREE_PHASE_PRODUCTS.has(productType);
}

export function isBatteryControllerProduct(productType: string): boolean {
  return BATTERY_CONTROLLER_PRODUCTS.has(productType);
}

export function isPlugInBatteryProduct(productType: string): boolean {
  return productType === 'HWE-BAT';
}

export function defaultProductName(productType: string, productName?: string | null): string {
  const known = PRODUCT_DISPLAY_NAMES[productType];
  if (known) return known;
  if (productName?.trim()) return `HomeWizard ${productName.trim()}`.slice(0, 120);
  return `HomeWizard ${productType}`.slice(0, 120);
}

export interface ApiSemver {
  major: number;
  minor: number;
  patch: number;
}

export function parseV2ApiSemver(apiVersion: string): ApiSemver | null {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(apiVersion.trim());
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = m[3] !== undefined ? Number(m[3]) : 0;
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return { major, minor, patch };
}

export function semverAtLeast(ver: ApiSemver | null, major: number, minor: number, patch = 0): boolean {
  if (!ver) return false;
  if (ver.major !== major) return ver.major > major;
  if (ver.minor !== minor) return ver.minor > minor;
  return ver.patch >= patch;
}

function numOrUndef(v: number | null | undefined): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function sumPresent(values: readonly (number | undefined)[]): number | undefined {
  let found = false;
  let total = 0;
  for (const v of values) {
    if (v !== undefined) {
      found = true;
      total += v;
    }
  }
  return found ? round3(total) : undefined;
}

export function normalizeUnit(unit: string | null | undefined): string {
  if (!unit) return '';
  const trimmed = unit.trim();
  if (trimmed === 'm3') return 'm³';
  return trimmed;
}

function extractExternalMeters(
  external: readonly HomeWizardExternalDevice[] | null | undefined,
  fallbackGas?: { value?: number; uniqueId?: string | null },
): NormalizedExternalMeter[] {
  const out: NormalizedExternalMeter[] = [];
  const seenIds = new Set<string>();
  let hasGasMeter = false;

  if (external) {
    for (const item of external) {
      const value = numOrUndef(item.value);
      if (value === undefined) continue;
      const uniqueId = item.unique_id.trim();
      const normId = uniqueId.toLowerCase();
      if (!uniqueId || seenIds.has(normId)) continue;
      seenIds.add(normId);
      if (item.type === 'gas_meter') hasGasMeter = true;
      const unit = normalizeUnit(item.unit);
      out.push({
        uniqueId,
        type: item.type,
        value,
        unit: unit || (item.type.includes('heat') ? 'GJ' : 'm³'),
      });
    }
  }

  if (!hasGasMeter && fallbackGas?.value !== undefined) {
    const fallbackId = fallbackGas.uniqueId?.trim() || 'gas_meter';
    if (!seenIds.has(fallbackId.toLowerCase())) {
      out.push({
        uniqueId: fallbackId,
        type: 'gas_meter',
        value: fallbackGas.value,
        unit: 'm³',
      });
    }
  }

  return out;
}

export function normalizeV1Measurement(data: HomeWizardV1Data, deviceSerial?: string): NormalizedMeasurement {
  const importT1 = numOrUndef(data.total_power_import_t1_kwh);
  const importT2 = numOrUndef(data.total_power_import_t2_kwh);
  const importT3 = numOrUndef(data.total_power_import_t3_kwh);
  const importT4 = numOrUndef(data.total_power_import_t4_kwh);
  const exportT1 = numOrUndef(data.total_power_export_t1_kwh);
  const exportT2 = numOrUndef(data.total_power_export_t2_kwh);
  const exportT3 = numOrUndef(data.total_power_export_t3_kwh);
  const exportT4 = numOrUndef(data.total_power_export_t4_kwh);

  const rawGasId =
    data.gas_unique_id?.trim() ||
    (data.unique_gas_id !== null && data.unique_gas_id !== undefined
      ? String(data.unique_gas_id).trim()
      : '') ||
    (deviceSerial ? `${deviceSerial.toLowerCase()}_gas` : null);

  const externalMeters = extractExternalMeters(data.external, {
    value: numOrUndef(data.total_gas_m3),
    uniqueId: rawGasId,
  });

  return {
    powerW: numOrUndef(data.active_power_w),
    powerL1W: numOrUndef(data.active_power_l1_w),
    powerL2W: numOrUndef(data.active_power_l2_w),
    powerL3W: numOrUndef(data.active_power_l3_w),
    energyImportKwh:
      numOrUndef(data.total_power_import_kwh) ?? sumPresent([importT1, importT2, importT3, importT4]),
    energyImportT1Kwh: importT1,
    energyImportT2Kwh: importT2,
    energyImportT3Kwh: importT3,
    energyImportT4Kwh: importT4,
    energyExportKwh:
      numOrUndef(data.total_power_export_kwh) ?? sumPresent([exportT1, exportT2, exportT3, exportT4]),
    energyExportT1Kwh: exportT1,
    energyExportT2Kwh: exportT2,
    energyExportT3Kwh: exportT3,
    energyExportT4Kwh: exportT4,
    voltageV: numOrUndef(data.active_voltage_v),
    voltageL1V: numOrUndef(data.active_voltage_l1_v),
    voltageL2V: numOrUndef(data.active_voltage_l2_v),
    voltageL3V: numOrUndef(data.active_voltage_l3_v),
    currentA: numOrUndef(data.active_current_a),
    currentL1A: numOrUndef(data.active_current_l1_a),
    currentL2A: numOrUndef(data.active_current_l2_a),
    currentL3A: numOrUndef(data.active_current_l3_a),
    frequencyHz: numOrUndef(data.active_frequency_hz),
    apparentPowerVa: numOrUndef(data.active_apparent_power_va),
    reactivePowerVar: numOrUndef(data.active_reactive_power_var),
    powerFactor: numOrUndef(data.active_power_factor),
    powerFactorL1: numOrUndef(data.active_power_factor_l1),
    powerFactorL2: numOrUndef(data.active_power_factor_l2),
    powerFactorL3: numOrUndef(data.active_power_factor_l3),
    activeTariff: numOrUndef(data.active_tariff),
    averagePower15mW: numOrUndef(data.active_power_average_w),
    monthlyPowerPeakW: numOrUndef(data.monthly_power_peak_w) ?? numOrUndef(data.montly_power_peak_w),
    waterTotalM3: numOrUndef(data.total_liter_m3),
    waterFlowLpm: numOrUndef(data.active_liter_lpm),
    externalMeters,
  };
}

export function normalizeV2Measurement(data: HomeWizardV2Measurement): NormalizedMeasurement {
  const importT1 = numOrUndef(data.energy_import_t1_kwh);
  const importT2 = numOrUndef(data.energy_import_t2_kwh);
  const importT3 = numOrUndef(data.energy_import_t3_kwh);
  const importT4 = numOrUndef(data.energy_import_t4_kwh);
  const exportT1 = numOrUndef(data.energy_export_t1_kwh);
  const exportT2 = numOrUndef(data.energy_export_t2_kwh);
  const exportT3 = numOrUndef(data.energy_export_t3_kwh);
  const exportT4 = numOrUndef(data.energy_export_t4_kwh);

  const externalMeters = extractExternalMeters(data.external);

  return {
    powerW: numOrUndef(data.power_w),
    powerL1W: numOrUndef(data.power_l1_w),
    powerL2W: numOrUndef(data.power_l2_w),
    powerL3W: numOrUndef(data.power_l3_w),
    energyImportKwh:
      numOrUndef(data.energy_import_kwh) ?? sumPresent([importT1, importT2, importT3, importT4]),
    energyImportT1Kwh: importT1,
    energyImportT2Kwh: importT2,
    energyImportT3Kwh: importT3,
    energyImportT4Kwh: importT4,
    energyExportKwh:
      numOrUndef(data.energy_export_kwh) ?? sumPresent([exportT1, exportT2, exportT3, exportT4]),
    energyExportT1Kwh: exportT1,
    energyExportT2Kwh: exportT2,
    energyExportT3Kwh: exportT3,
    energyExportT4Kwh: exportT4,
    voltageV: numOrUndef(data.voltage_v),
    voltageL1V: numOrUndef(data.voltage_l1_v),
    voltageL2V: numOrUndef(data.voltage_l2_v),
    voltageL3V: numOrUndef(data.voltage_l3_v),
    currentA: numOrUndef(data.current_a),
    currentL1A: numOrUndef(data.current_l1_a),
    currentL2A: numOrUndef(data.current_l2_a),
    currentL3A: numOrUndef(data.current_l3_a),
    frequencyHz: numOrUndef(data.frequency_hz),
    apparentPowerVa: numOrUndef(data.apparent_power_va),
    reactivePowerVar: numOrUndef(data.reactive_power_var),
    powerFactor: numOrUndef(data.power_factor),
    powerFactorL1: numOrUndef(data.power_factor_l1),
    powerFactorL2: numOrUndef(data.power_factor_l2),
    powerFactorL3: numOrUndef(data.power_factor_l3),
    activeTariff: numOrUndef(data.tariff),
    averagePower15mW: numOrUndef(data.average_power_15m_w),
    monthlyPowerPeakW: numOrUndef(data.monthly_power_peak_w),
    waterTotalM3: numOrUndef(data.water_m3) ?? numOrUndef(data.total_liter_m3),
    waterFlowLpm: numOrUndef(data.water_lpm) ?? numOrUndef(data.active_liter_lpm),
    stateOfChargePct: numOrUndef(data.state_of_charge_pct),
    cycles: numOrUndef(data.cycles),
    externalMeters,
  };
}

export function normalizeV1State(state: HomeWizardV1State): NormalizedControlState {
  const out: NormalizedControlState = {};
  if (typeof state.power_on === 'boolean') out.powerOn = state.power_on;
  if (typeof state.switch_lock === 'boolean') out.switchLock = state.switch_lock;
  if (typeof state.brightness === 'number' && Number.isFinite(state.brightness)) {
    out.ledBrightnessPct = Math.max(0, Math.min(100, Math.round((state.brightness / 255) * 100)));
  }
  return out;
}

export function normalizeV2System(system: HomeWizardV2System): NormalizedControlState {
  const out: NormalizedControlState = {};
  if (typeof system.power_on === 'boolean') out.powerOn = system.power_on;
  if (typeof system.switch_lock === 'boolean') out.switchLock = system.switch_lock;
  if (
    typeof system.status_led_brightness_pct === 'number' &&
    Number.isFinite(system.status_led_brightness_pct)
  ) {
    out.ledBrightnessPct = Math.max(0, Math.min(100, Math.round(system.status_led_brightness_pct)));
  }
  return out;
}

/** Resolves the effective six-option battery group mode from API 2.1–2.3 fields (`mode`, `permissions`, `charge_to_full`). */
export function resolveBatteryMode(data: HomeWizardV2Batteries): string | null {
  if (data.charge_to_full === true) return 'to_full';
  const rawMode = typeof data.mode === 'string' ? data.mode.trim() : '';
  if (!rawMode) return null;
  if (rawMode === 'to_full' || rawMode === 'predictive' || rawMode === 'standby') return rawMode;
  if (rawMode === 'zero' && Array.isArray(data.permissions)) {
    const canCharge = data.permissions.includes('charge_allowed');
    const canDischarge = data.permissions.includes('discharge_allowed');
    if (canCharge && canDischarge) return 'zero';
    if (canCharge && !canDischarge) return 'zero_charge_only';
    if (!canCharge && canDischarge) return 'zero_discharge_only';
    return 'standby';
  }
  return rawMode;
}

/**
 * Normalizes a `/api/batteries` reply when batteries are actually connected to this meter.
 * Returns null when the device reports zero connected batteries (no Plug-In Batteries paired).
 */
export function normalizeV2Batteries(data: HomeWizardV2Batteries): NormalizedBatteries | null {
  const count = numOrUndef(data.battery_count);
  if (count !== undefined && count <= 0) return null;
  const maxConsume = numOrUndef(data.max_consumption_w);
  const maxProduce = numOrUndef(data.max_production_w);
  if (count === undefined && (maxConsume ?? 0) <= 0 && (maxProduce ?? 0) <= 0) return null;
  const mode = resolveBatteryMode(data);
  if (!mode) return null;
  return {
    mode,
    permissions: Array.isArray(data.permissions) ? [...data.permissions] : undefined,
    chargeToFull: typeof data.charge_to_full === 'boolean' ? data.charge_to_full : undefined,
    batteryCount: count,
    powerW: numOrUndef(data.power_w),
    targetPowerW: numOrUndef(data.target_power_w),
    maxConsumptionW: maxConsume,
    maxProductionW: maxProduce,
  };
}
