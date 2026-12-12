/**
 * `@whombat/core/devices/homewizard` — pure, dependency-free HomeWizard Energy Local API v1
 * hardware definitions shared between Whombat and Whombat Home
 * (docs/platform/plan.md, docs/decisions/shared-platform.md).
 *
 * Uses zero external imports and no Node-only APIs (`http`, `Buffer`). Carries only read-only
 * endpoint allowlists, product classification, model validation, `/api` + `/api/v1/data` +
 * `/api/v1/state` payload parsing, DST-aware gas timestamp parsing, and pure observation decoding.
 * HTTP transports, polling cadences, device IDs, and switch write guards stay in each product.
 */
import {
  asFiniteNumber,
  asNonEmptyString,
  asRecord,
  type DeviceCapabilityDescriptor,
  type DeviceModelDescriptor,
  type DeviceObservation,
  roundTo,
} from './framework.js';

/* Protocol constants and read-only path allowlist ------------------------------------------------ */

export const HOMEWIZARD_DEFAULT_HTTP_PORT = 80;
export const HOMEWIZARD_DEFAULT_TIMEOUT_MS = 3_000;
export const HOMEWIZARD_MAX_RESPONSE_BYTES = 64 * 1024;

/** Strict allowlist of read-only HomeWizard Local API v1 GET paths. */
export const HOMEWIZARD_READ_ONLY_PATHS = ['/api', '/api/v1/data', '/api/v1/state'] as const;
export type HomeWizardReadOnlyPath = (typeof HOMEWIZARD_READ_ONLY_PATHS)[number];

const READ_ONLY_PATH_SET: ReadonlySet<string> = new Set(HOMEWIZARD_READ_ONLY_PATHS);

export function isHomeWizardReadOnlyPath(path: string): path is HomeWizardReadOnlyPath {
  return READ_ONLY_PATH_SET.has(path);
}

/** Known HomeWizard Energy `product_type` identifiers returned by `GET /api` and mDNS TXT. */
export const HOMEWIZARD_KNOWN_PRODUCT_TYPES = [
  'HWE-P1',
  'HWE-SKT',
  'HWE-KWH1',
  'HWE-KWH3',
  'SDM230-wifi',
  'SDM630-wifi',
  'HWE-WTR',
] as const;

export type HomeWizardKnownProductType = (typeof HOMEWIZARD_KNOWN_PRODUCT_TYPES)[number];
export type HomeWizardProductType = HomeWizardKnownProductType | (string & {});

export type HomeWizardProductRole = 'p1_meter' | 'energy_socket' | 'kwh_meter' | 'water_meter' | 'unknown';

export interface HomeWizardProductProfile {
  readonly role: HomeWizardProductRole;
  readonly phases: 1 | 3 | null;
  readonly deviceKind: 'power' | 'energy';
  /** Hardware fact only ("Energy Socket has a relay"); never authorizes a write. */
  readonly hasSwitchHardware: boolean;
  readonly supportsGas: boolean;
}

export function isHomeWizardP1Product(productType: string | undefined | null): boolean {
  return (productType ?? '').toUpperCase() === 'HWE-P1';
}

export function isHomeWizardSocketProduct(productType: string | undefined | null): boolean {
  return (productType ?? '').toUpperCase() === 'HWE-SKT';
}

export function isHomeWizardKwhMeterProduct(productType: string | undefined | null): boolean {
  const upper = (productType ?? '').toUpperCase();
  return upper === 'HWE-KWH1' || upper === 'HWE-KWH3' || upper === 'SDM230-WIFI' || upper === 'SDM630-WIFI';
}

export function isHomeWizardWaterMeterProduct(productType: string | undefined | null): boolean {
  return (productType ?? '').toUpperCase() === 'HWE-WTR';
}

/** Classifies a HomeWizard `product_type` into its hardware role, phase count, and capabilities. */
export function classifyHomeWizardProduct(productType: string | undefined | null): HomeWizardProductProfile {
  const upper = (productType ?? '').toUpperCase();
  if (upper === 'HWE-P1') {
    return {
      role: 'p1_meter',
      phases: 3,
      deviceKind: 'energy',
      hasSwitchHardware: false,
      supportsGas: true,
    };
  }
  if (upper === 'HWE-SKT') {
    return {
      role: 'energy_socket',
      phases: 1,
      deviceKind: 'power',
      hasSwitchHardware: true,
      supportsGas: false,
    };
  }
  if (upper === 'HWE-KWH1' || upper === 'SDM230-WIFI') {
    return {
      role: 'kwh_meter',
      phases: 1,
      deviceKind: 'energy',
      hasSwitchHardware: false,
      supportsGas: false,
    };
  }
  if (upper === 'HWE-KWH3' || upper === 'SDM630-WIFI') {
    return {
      role: 'kwh_meter',
      phases: 3,
      deviceKind: 'energy',
      hasSwitchHardware: false,
      supportsGas: false,
    };
  }
  if (upper === 'HWE-WTR') {
    return {
      role: 'water_meter',
      phases: null,
      deviceKind: 'energy',
      hasSwitchHardware: false,
      supportsGas: false,
    };
  }
  return {
    role: 'unknown',
    phases: null,
    deviceKind: 'energy',
    hasSwitchHardware: false,
    supportsGas: false,
  };
}

/* Wire payload shapes and pure parsers ----------------------------------------------------------- */

export interface HomeWizardApiInfo {
  readonly productType: HomeWizardProductType;
  readonly productName: string;
  readonly serial: string | null;
  readonly firmwareVersion: string | null;
  readonly apiVersion: string | null;
}

export interface HomeWizardExternalDevice {
  readonly uniqueId: string | null;
  readonly type: string;
  readonly timestamp: number | null;
  readonly value: number;
  readonly unit: string;
}

export interface HomeWizardData {
  readonly smrVersion: number | null;
  readonly meterModel: string | null;
  readonly uniqueId: string | null;
  readonly activeTariff: number | null;
  readonly totalPowerImportKwh: number | null;
  readonly totalPowerImportT1Kwh: number | null;
  readonly totalPowerImportT2Kwh: number | null;
  readonly totalPowerExportKwh: number | null;
  readonly totalPowerExportT1Kwh: number | null;
  readonly totalPowerExportT2Kwh: number | null;
  readonly activePowerW: number | null;
  readonly activePowerL1W: number | null;
  readonly activePowerL2W: number | null;
  readonly activePowerL3W: number | null;
  readonly activeVoltageV: number | null;
  readonly activeVoltageL1V: number | null;
  readonly activeVoltageL2V: number | null;
  readonly activeVoltageL3V: number | null;
  readonly activeCurrentA: number | null;
  readonly activeCurrentL1A: number | null;
  readonly activeCurrentL2A: number | null;
  readonly activeCurrentL3A: number | null;
  readonly totalGasM3: number | null;
  readonly gasTimestamp: number | null;
  readonly activePowerAverageW: number | null;
  readonly monthlyPowerPeakW: number | null;
  readonly external: readonly HomeWizardExternalDevice[];
}

export interface HomeWizardSocketState {
  readonly powerOn: boolean;
  readonly switchLock: boolean;
  readonly brightness: number | null;
}

/** Parses and validates the JSON response from `GET /api`. */
export function parseHomeWizardApiInfo(raw: unknown): HomeWizardApiInfo | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const productType = asNonEmptyString(obj.product_type);
  if (!productType) return null;
  const productName = asNonEmptyString(obj.product_name) ?? productType;
  const serial = asNonEmptyString(obj.serial)?.toLowerCase() ?? null;
  const firmwareVersion = asNonEmptyString(obj.firmware_version);
  const apiVersion = asNonEmptyString(obj.api_version);
  return {
    productType,
    productName,
    serial,
    firmwareVersion,
    apiVersion,
  };
}

/** Builds a typed `DeviceModelDescriptor` from validated HomeWizard `/api` metadata. */
export function describeHomeWizardModel(info: HomeWizardApiInfo): DeviceModelDescriptor {
  const profile = classifyHomeWizardProduct(info.productType);
  const capabilities: DeviceCapabilityDescriptor[] = [];
  if (profile.hasSwitchHardware) {
    capabilities.push({ kind: 'switch', channel: 0, controllableHardware: true });
  }
  if (profile.role === 'water_meter') {
    capabilities.push({ kind: 'water_meter', controllableHardware: false });
  } else if (profile.role === 'energy_socket') {
    capabilities.push({ kind: 'power_meter', phases: 1, controllableHardware: false });
    capabilities.push({ kind: 'energy_meter', phases: 1, controllableHardware: false });
  } else if (profile.role === 'p1_meter' || profile.role === 'kwh_meter') {
    capabilities.push({
      kind: 'energy_meter',
      ...(profile.phases ? { phases: profile.phases } : {}),
      controllableHardware: false,
    });
    if (profile.supportsGas) {
      capabilities.push({ kind: 'gas_meter', controllableHardware: false });
    }
  }
  return {
    family: 'homewizard',
    model: info.productName,
    modelId: info.productType,
    firmware: info.firmwareVersion,
    serial: info.serial,
    capabilities,
  };
}

/** Parses the JSON response from `GET /api/v1/data`. */
export function parseHomeWizardData(raw: unknown): HomeWizardData | null {
  const obj = asRecord(raw);
  if (!obj) return null;

  const external: HomeWizardExternalDevice[] = [];
  if (Array.isArray(obj.external)) {
    for (const entry of obj.external) {
      const rec = asRecord(entry);
      if (!rec) continue;
      const type = asNonEmptyString(rec.type);
      const value = asFiniteNumber(rec.value);
      const unit = asNonEmptyString(rec.unit);
      if (!type || value === null || !unit) continue;
      external.push({
        uniqueId: asNonEmptyString(rec.unique_id),
        type,
        timestamp: asFiniteNumber(rec.timestamp),
        value,
        unit,
      });
    }
  }

  let totalGasM3 = asFiniteNumber(obj.total_gas_m3);
  let gasTimestamp = asFiniteNumber(obj.gas_timestamp);
  if (totalGasM3 === null) {
    const extGas = external.find((e) => e.type === 'gas_meter' && e.unit.toLowerCase() === 'm3');
    if (extGas) {
      totalGasM3 = extGas.value;
      gasTimestamp = extGas.timestamp;
    }
  }

  return {
    smrVersion: asFiniteNumber(obj.smr_version),
    meterModel: asNonEmptyString(obj.meter_model),
    uniqueId: asNonEmptyString(obj.unique_id),
    activeTariff: asFiniteNumber(obj.active_tariff),
    totalPowerImportKwh: asFiniteNumber(obj.total_power_import_kwh),
    totalPowerImportT1Kwh: asFiniteNumber(obj.total_power_import_t1_kwh),
    totalPowerImportT2Kwh: asFiniteNumber(obj.total_power_import_t2_kwh),
    totalPowerExportKwh: asFiniteNumber(obj.total_power_export_kwh),
    totalPowerExportT1Kwh: asFiniteNumber(obj.total_power_export_t1_kwh),
    totalPowerExportT2Kwh: asFiniteNumber(obj.total_power_export_t2_kwh),
    activePowerW: asFiniteNumber(obj.active_power_w),
    activePowerL1W: asFiniteNumber(obj.active_power_l1_w),
    activePowerL2W: asFiniteNumber(obj.active_power_l2_w),
    activePowerL3W: asFiniteNumber(obj.active_power_l3_w),
    activeVoltageV: asFiniteNumber(obj.active_voltage_v),
    activeVoltageL1V: asFiniteNumber(obj.active_voltage_l1_v),
    activeVoltageL2V: asFiniteNumber(obj.active_voltage_l2_v),
    activeVoltageL3V: asFiniteNumber(obj.active_voltage_l3_v),
    activeCurrentA: asFiniteNumber(obj.active_current_a),
    activeCurrentL1A: asFiniteNumber(obj.active_current_l1_a),
    activeCurrentL2A: asFiniteNumber(obj.active_current_l2_a),
    activeCurrentL3A: asFiniteNumber(obj.active_current_l3_a),
    totalGasM3,
    gasTimestamp,
    activePowerAverageW: asFiniteNumber(obj.active_power_average_w),
    monthlyPowerPeakW: asFiniteNumber(obj.montly_power_peak_w) ?? asFiniteNumber(obj.monthly_power_peak_w),
    external,
  };
}

/** Parses the JSON response from `GET /api/v1/state` (Energy Socket). */
export function parseHomeWizardSocketState(raw: unknown): HomeWizardSocketState | null {
  const obj = asRecord(raw);
  if (!obj || typeof obj.power_on !== 'boolean') return null;
  return {
    powerOn: obj.power_on,
    switchLock: obj.switch_lock === true,
    brightness: asFiniteNumber(obj.brightness),
  };
}

/* Pure gas timestamp parsing (YYMMDDhhmmss, DST-aware) ------------------------------------------- */

interface WallClockParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const tzFormatters = new Map<string, Intl.DateTimeFormat>();

function getTzFormatter(timeZone: string): Intl.DateTimeFormat | null {
  let fmt = tzFormatters.get(timeZone);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      return null;
    }
    tzFormatters.set(timeZone, fmt);
  }
  return fmt;
}

function localPartsAt(utcMs: number, fmt: Intl.DateTimeFormat): WallClockParts {
  const parts = fmt.formatToParts(new Date(utcMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'second') second = Number(p.value);
  }
  return { year, month, day, hour, minute, second };
}

function tzOffsetMsAt(utcMs: number, fmt: Intl.DateTimeFormat): number {
  const p = localPartsAt(utcMs, fmt);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - utcMs;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatOffsetIso(offsetMs: number): string {
  const offsetMin = Math.round(offsetMs / 60_000);
  if (offsetMin === 0) return 'Z';
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

function parseGasWallClock(raw: number | null | undefined): WallClockParts | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 10_01_01_00_00_00) return null;
  const digits = String(raw).padStart(12, '0');
  if (digits.length !== 12) return null;
  const yy = Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const day = Number(digits.slice(4, 6));
  const hour = Number(digits.slice(6, 8));
  const minute = Number(digits.slice(8, 10));
  const second = Number(digits.slice(10, 12));
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const year = 2000 + yy;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, hour, minute, second };
}

/**
 * Converts HomeWizard's `gas_timestamp` integer (`YYMMDDhhmmss`, e.g. `261210190000`) to an ISO-8601
 * timestamp using an explicit ISO offset (e.g. `'+01:00'` or `'Z'`).
 */
export function parseHomeWizardGasTimestamp(raw: number | null | undefined, offset = 'Z'): string | null {
  const parts = parseGasWallClock(raw);
  if (!parts) return null;
  const iso = `${String(parts.year).padStart(4, '0')}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}${offset}`;
  return Number.isFinite(Date.parse(iso)) ? iso : null;
}

/**
 * Converts HomeWizard's local wall-clock `gas_timestamp` (`YYMMDDhhmmss`) to an ISO-8601 timestamp
 * with offset in the given IANA time zone (DST-aware; uses `notAfterMs` to disambiguate fall-back).
 */
export function parseHomeWizardGasTimestampInTimeZone(
  raw: number | null | undefined,
  timeZone: string,
  notAfterMs?: number,
): string | null {
  const parts = parseGasWallClock(raw);
  if (!parts) return null;
  const tz = timeZone.trim();
  if (!tz) return null;
  const fmt = getTzFormatter(tz);
  if (!fmt) return null;

  const targetUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const approxUtc = targetUtc - tzOffsetMsAt(targetUtc, fmt);
  const candidateMap = new Map<number, number>();
  for (const probeDelta of [-7_200_000, -3_600_000, 0, 3_600_000, 7_200_000]) {
    const off = tzOffsetMsAt(approxUtc + probeDelta, fmt);
    const cand = targetUtc - off;
    if (candidateMap.has(cand)) continue;
    const check = localPartsAt(cand, fmt);
    if (
      check.year === parts.year &&
      check.month === parts.month &&
      check.day === parts.day &&
      check.hour === parts.hour &&
      check.minute === parts.minute &&
      check.second === parts.second
    ) {
      candidateMap.set(cand, off);
    }
  }
  const candidates = [...candidateMap.keys()].sort((a, b) => a - b);
  if (candidates.length === 0) return null;

  let chosen = candidates[0] as number;
  if (candidates.length > 1 && notAfterMs !== undefined && Number.isFinite(notAfterMs)) {
    const valid = candidates.filter((c) => c <= notAfterMs);
    if (valid.length > 0) {
      chosen = valid[valid.length - 1] as number;
    }
  }
  const offset = formatOffsetIso(candidateMap.get(chosen) ?? 0);
  const iso = `${String(parts.year).padStart(4, '0')}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}${offset}`;
  return Number.isFinite(Date.parse(iso)) ? iso : null;
}

/* Pure observation decoding ---------------------------------------------------------------------- */

export interface HomeWizardGasReading {
  readonly value: number;
  readonly unit: 'm³';
  readonly observedAt: string | null;
}

export interface DecodedHomeWizardPayload {
  /** Live power & switch observations suited for fast polling cadences. */
  readonly fast: DeviceObservation[];
  /** Cumulative counters, voltages, currents, tariff, capacity peaks, and optional gas reading. */
  readonly slow: DeviceObservation[];
  /** Parsed gas reading in m³ with its own resolved timestamp (when present and non-negative). */
  readonly gas: HomeWizardGasReading | null;
}

/**
 * Decodes validated HomeWizard `/api/v1/data` (and optional `/api/v1/state` for Energy Socket)
 * into product-neutral fast and slow `DeviceObservation` batches.
 */
export function decodeHomeWizardPayload(
  productType: HomeWizardProductType,
  data: HomeWizardData,
  options: {
    readonly socketState?: HomeWizardSocketState | null;
    readonly observedAt?: string;
    readonly gasTimestampOffset?: string;
    readonly timeZone?: string | null;
    readonly includeGasObservation?: boolean;
  } = {},
): DecodedHomeWizardPayload {
  const fast: DeviceObservation[] = [];
  const slow: DeviceObservation[] = [];
  const isP1 = isHomeWizardP1Product(productType);
  const isSocket = isHomeWizardSocketProduct(productType);

  const powerWord = isP1 ? 'grid' : 'power';
  const phasePrefix = isP1 ? 'grid' : 'power';
  const importWord = isP1 ? 'grid-import' : 'energy-import';
  const exportWord = isP1 ? 'grid-export' : 'energy-export';

  if (isSocket && options.socketState) {
    fast.push({ key: 'on', reading: { kind: 'on', on: options.socketState.powerOn } });
  }

  if (data.activePowerW !== null) {
    fast.push({
      key: powerWord,
      reading: { kind: 'number', value: roundTo(data.activePowerW, 1), unit: 'W' },
    });
  }
  if (!isSocket) {
    if (data.activePowerL1W !== null) {
      fast.push({
        key: `${phasePrefix}-l1`,
        reading: { kind: 'number', value: roundTo(data.activePowerL1W, 1), unit: 'W' },
      });
    }
    if (data.activePowerL2W !== null) {
      fast.push({
        key: `${phasePrefix}-l2`,
        reading: { kind: 'number', value: roundTo(data.activePowerL2W, 1), unit: 'W' },
      });
    }
    if (data.activePowerL3W !== null) {
      fast.push({
        key: `${phasePrefix}-l3`,
        reading: { kind: 'number', value: roundTo(data.activePowerL3W, 1), unit: 'W' },
      });
    }
  }

  const importTotal =
    data.totalPowerImportKwh ??
    (data.totalPowerImportT1Kwh !== null && data.totalPowerImportT2Kwh !== null
      ? data.totalPowerImportT1Kwh + data.totalPowerImportT2Kwh
      : data.totalPowerImportT1Kwh);
  if (importTotal !== null && importTotal >= 0) {
    slow.push({
      key: importWord,
      reading: { kind: 'number', value: roundTo(importTotal, 3), unit: 'kWh' },
    });
  }
  if (isP1) {
    if (data.totalPowerImportT1Kwh !== null && data.totalPowerImportT1Kwh >= 0) {
      slow.push({
        key: 'grid-import-t1',
        reading: { kind: 'number', value: roundTo(data.totalPowerImportT1Kwh, 3), unit: 'kWh' },
      });
    }
    if (data.totalPowerImportT2Kwh !== null && data.totalPowerImportT2Kwh >= 0) {
      slow.push({
        key: 'grid-import-t2',
        reading: { kind: 'number', value: roundTo(data.totalPowerImportT2Kwh, 3), unit: 'kWh' },
      });
    }
  }

  const exportTotal =
    data.totalPowerExportKwh ??
    (data.totalPowerExportT1Kwh !== null && data.totalPowerExportT2Kwh !== null
      ? data.totalPowerExportT1Kwh + data.totalPowerExportT2Kwh
      : data.totalPowerExportT1Kwh);
  if (exportTotal !== null && exportTotal >= 0) {
    slow.push({
      key: exportWord,
      reading: { kind: 'number', value: roundTo(exportTotal, 3), unit: 'kWh' },
    });
  }
  if (isP1) {
    if (data.totalPowerExportT1Kwh !== null && data.totalPowerExportT1Kwh >= 0) {
      slow.push({
        key: 'grid-export-t1',
        reading: { kind: 'number', value: roundTo(data.totalPowerExportT1Kwh, 3), unit: 'kWh' },
      });
    }
    if (data.totalPowerExportT2Kwh !== null && data.totalPowerExportT2Kwh >= 0) {
      slow.push({
        key: 'grid-export-t2',
        reading: { kind: 'number', value: roundTo(data.totalPowerExportT2Kwh, 3), unit: 'kWh' },
      });
    }
  }

  if (isSocket) {
    const v = data.activeVoltageV ?? data.activeVoltageL1V;
    if (v !== null) {
      slow.push({ key: 'voltage', reading: { kind: 'number', value: roundTo(v, 1), unit: 'V' } });
    }
  } else {
    if (data.activeVoltageL1V !== null) {
      slow.push({
        key: 'voltage-l1',
        reading: { kind: 'number', value: roundTo(data.activeVoltageL1V, 1), unit: 'V' },
      });
    }
    if (data.activeVoltageL2V !== null) {
      slow.push({
        key: 'voltage-l2',
        reading: { kind: 'number', value: roundTo(data.activeVoltageL2V, 1), unit: 'V' },
      });
    }
    if (data.activeVoltageL3V !== null) {
      slow.push({
        key: 'voltage-l3',
        reading: { kind: 'number', value: roundTo(data.activeVoltageL3V, 1), unit: 'V' },
      });
    }
  }

  if (isSocket) {
    const a = data.activeCurrentA ?? data.activeCurrentL1A;
    if (a !== null) {
      slow.push({ key: 'current', reading: { kind: 'number', value: roundTo(a, 2), unit: 'A' } });
    }
  } else {
    if (data.activeCurrentL1A !== null) {
      slow.push({
        key: 'current-l1',
        reading: { kind: 'number', value: roundTo(data.activeCurrentL1A, 2), unit: 'A' },
      });
    }
    if (data.activeCurrentL2A !== null) {
      slow.push({
        key: 'current-l2',
        reading: { kind: 'number', value: roundTo(data.activeCurrentL2A, 2), unit: 'A' },
      });
    }
    if (data.activeCurrentL3A !== null) {
      slow.push({
        key: 'current-l3',
        reading: { kind: 'number', value: roundTo(data.activeCurrentL3A, 2), unit: 'A' },
      });
    }
  }

  if (isP1 && (data.activeTariff === 1 || data.activeTariff === 2)) {
    slow.push({ key: 'tariff', reading: { kind: 'state', state: `t${data.activeTariff}` } });
  }

  if (isP1 && data.activePowerAverageW !== null) {
    slow.push({
      key: 'power-average',
      reading: { kind: 'number', value: roundTo(data.activePowerAverageW, 1), unit: 'W' },
    });
  }
  if (isP1 && data.monthlyPowerPeakW !== null) {
    slow.push({
      key: 'power-peak',
      reading: { kind: 'number', value: roundTo(data.monthlyPowerPeakW, 1), unit: 'W' },
    });
  }

  let gas: HomeWizardGasReading | null = null;
  if (data.totalGasM3 !== null && data.totalGasM3 >= 0) {
    const pollMs = options.observedAt ? Date.parse(options.observedAt) : Number.NaN;
    let parsedGasIso: string | null = null;
    if (options.timeZone) {
      parsedGasIso = parseHomeWizardGasTimestampInTimeZone(
        data.gasTimestamp,
        options.timeZone,
        Number.isFinite(pollMs) ? pollMs : undefined,
      );
    } else if (options.gasTimestampOffset) {
      parsedGasIso = parseHomeWizardGasTimestamp(data.gasTimestamp, options.gasTimestampOffset);
    }
    const parsedGasMs = parsedGasIso !== null ? Date.parse(parsedGasIso) : Number.NaN;
    const gasObservedAt =
      parsedGasIso !== null &&
      Number.isFinite(parsedGasMs) &&
      (!Number.isFinite(pollMs) || parsedGasMs <= pollMs)
        ? parsedGasIso
        : (options.observedAt ?? null);
    gas = {
      value: roundTo(data.totalGasM3, 3),
      unit: 'm³',
      observedAt: gasObservedAt,
    };
    if (options.includeGasObservation !== false) {
      slow.push({
        key: 'gas',
        reading: { kind: 'number', value: gas.value, unit: 'm³' },
        ...(gas.observedAt ? { observedAt: gas.observedAt } : {}),
      });
    }
  }

  return { fast, slow, gas };
}
