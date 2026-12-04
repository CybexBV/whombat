// Maps HomeWizard Energy devices (P1 Meter, 1/3-phase kWh meters, Energy Socket, Watermeter, Plug-In Battery,
// plus external gas/water/heat meters attached to a P1 smart meter) into Whombat's house model.
import type { HouseCapabilityState, HouseEnergyDirection, HouseNameKey, HousePhase } from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import {
  type ApiSemver,
  defaultProductName,
  isSocketProduct,
  isThreePhaseMeterProduct,
  type NormalizedBatteries,
  type NormalizedControlState,
  type NormalizedExternalMeter,
  type NormalizedMeasurement,
  semverAtLeast,
} from './protocol.js';

/** Power within ±15 W counts as idle, matching Whombat's Victron and bridge energy flow rules. */
export const ENERGY_IDLE_THRESHOLD_W = 15;

export function energyDirection(powerW: number): HouseEnergyDirection {
  if (powerW > ENERGY_IDLE_THRESHOLD_W) return 'import';
  if (powerW < -ENERGY_IDLE_THRESHOLD_W) return 'export';
  return 'idle';
}

export function batteryModeOptions(apiSemver: ApiSemver | null): string[] {
  if (semverAtLeast(apiSemver, 2, 3, 0)) {
    return ['zero', 'zero_charge_only', 'zero_discharge_only', 'standby', 'to_full', 'predictive'];
  }
  if (semverAtLeast(apiSemver, 2, 2, 0)) {
    return ['zero', 'zero_charge_only', 'zero_discharge_only', 'standby', 'to_full'];
  }
  return ['zero', 'standby', 'to_full'];
}

export interface BatteryModePatch {
  mode?: string;
  permissions?: string[];
  charge_to_full?: boolean;
}

/**
 * Builds the `PUT /api/batteries` payload for the selected battery mode.
 * Uses `permissions` on API 2.2+ (`[]` instead of legacy `standby`) and `charge_to_full` when supported (API 2.3+
 * or when the device already exposes `charge_to_full`); falls back to legacy `{ mode }` below API 2.2.
 */
export function buildBatteryModePatch(
  mode: string,
  apiSemver: ApiSemver | null,
  batteries: NormalizedBatteries,
): BatteryModePatch {
  const supportsPermissions = semverAtLeast(apiSemver, 2, 2, 0) || batteries.permissions !== undefined;
  const supportsChargeToFull = semverAtLeast(apiSemver, 2, 3, 0) || batteries.chargeToFull !== undefined;

  if (!supportsPermissions) {
    return { mode };
  }

  if (mode === 'to_full') {
    return supportsChargeToFull ? { charge_to_full: true } : { mode: 'to_full' };
  }

  const clearChargeToFull = supportsChargeToFull ? { charge_to_full: false } : {};

  if (mode === 'predictive') {
    return { mode: 'predictive', ...clearChargeToFull };
  }
  if (mode === 'zero_charge_only') {
    return { mode: 'zero', permissions: ['charge_allowed'], ...clearChargeToFull };
  }
  if (mode === 'zero_discharge_only') {
    return { mode: 'zero', permissions: ['discharge_allowed'], ...clearChargeToFull };
  }
  if (mode === 'standby') {
    return { mode: 'zero', permissions: [], ...clearChargeToFull };
  }
  return {
    mode: 'zero',
    permissions: ['charge_allowed', 'discharge_allowed'],
    ...clearChargeToFull,
  };
}

export interface SnapshotBuildInput {
  serial: string;
  productType: string;
  productName: string;
  apiSemver: ApiSemver | null;
  measurement: NormalizedMeasurement | null;
  control: NormalizedControlState | null;
  batteries: NormalizedBatteries | null;
  /** True once a socket has reported non-zero export energy (hides permanently zero export on plain outlets). */
  hasSocketExport: boolean;
  /** Suggested room for the primary device, also inherited by external P1 utility meters. */
  suggestedRoom?: string | null;
  nowMs: number;
  stale: boolean;
  /** Previously emitted devices so seen capabilities and external meters stay listed (marked unavailable) if briefly absent. */
  previousDevices?: readonly NativeDevice[];
  previousStates: ReadonlyMap<string, ReadonlyMap<string, HouseCapabilityState>>;
  lastIdentifyAt: string | null;
}

export interface BuiltDeviceSnapshot {
  devices: NativeDevice[];
  states: Map<string, Map<string, HouseCapabilityState>>;
  signature: string;
}

function sameValueFields(a: HouseCapabilityState, b: HouseCapabilityState): boolean {
  return (
    a.available === b.available &&
    a.on === b.on &&
    a.value === b.value &&
    a.unit === b.unit &&
    a.powerW === b.powerW &&
    a.energyKwh === b.energyKwh &&
    a.direction === b.direction &&
    a.lastPressedAt === b.lastPressedAt
  );
}

function sameMeaningfulState(a: HouseCapabilityState | undefined, b: HouseCapabilityState): boolean {
  if (!a) return false;
  return a.stale === b.stale && sameValueFields(a, b);
}

function sanitizeKeyPart(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'meter').slice(0, 64);
}

// Home Assistant 2026.12.0 (`homeassistant/components/homewizard/{config_flow,sensor,switch,select,number,button}.py`):
// primary entities set `_attr_unique_id = f"{config_entry.unique_id}_{key}"` where `config_entry.unique_id` is
// `f"{product_type}_{serial}"`. (`battery_count` has no Home Assistant entity.)
const HOMEWIZARD_HA_ENTITY_KEYS: Readonly<Record<string, string>> = {
  switch: 'power_on',
  power: 'active_power_w',
  state_of_charge: 'state_of_charge_pct',
  water_flow: 'active_liter_lpm',
  water_total: 'total_liter_m3',
  energy_import: 'total_power_import_kwh',
  energy_export: 'total_power_export_kwh',
  energy_import_t1: 'total_power_import_t1_kwh',
  energy_import_t2: 'total_power_import_t2_kwh',
  energy_import_t3: 'total_power_import_t3_kwh',
  energy_import_t4: 'total_power_import_t4_kwh',
  energy_export_t1: 'total_power_export_t1_kwh',
  energy_export_t2: 'total_power_export_t2_kwh',
  energy_export_t3: 'total_power_export_t3_kwh',
  energy_export_t4: 'total_power_export_t4_kwh',
  power_l1: 'active_power_l1_w',
  power_l2: 'active_power_l2_w',
  power_l3: 'active_power_l3_w',
  voltage: 'active_voltage_v',
  voltage_l1: 'active_voltage_l1_v',
  voltage_l2: 'active_voltage_l2_v',
  voltage_l3: 'active_voltage_l3_v',
  current: 'active_current_a',
  current_l1: 'active_current_l1_a',
  current_l2: 'active_current_l2_a',
  current_l3: 'active_current_l3_a',
  frequency: 'active_frequency_hz',
  power_factor: 'active_power_factor',
  power_factor_l1: 'active_power_factor_l1',
  power_factor_l2: 'active_power_factor_l2',
  power_factor_l3: 'active_power_factor_l3',
  apparent_power: 'active_apparent_power_va',
  reactive_power: 'active_reactive_power_var',
  active_tariff: 'active_tariff',
  average_power_15m: 'active_power_average_w',
  monthly_power_peak: 'monthly_power_peak_w',
  cycles: 'cycles',
  battery_mode: 'battery_group_mode',
  battery_power: 'battery_group_power_w',
  battery_target_power: 'battery_group_target_power_w',
  keep_on: 'switch_lock',
  led_brightness: 'status_light_brightness',
  identify: 'identify',
};

const EXTERNAL_HA_METER_TYPES = new Set([
  'gas_meter',
  'water_meter',
  'warm_water_meter',
  'heat_meter',
  'inlet_heat_meter',
]);

/** Decodes hex-encoded DSMR external meter ids the same way `python-homewizard-energy` does. */
function decodeExternalUniqueId(raw: string): string {
  if (raw.length === 0 || raw.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(raw)) {
    return raw;
  }
  const bytes = new Uint8Array(raw.length / 2);
  for (let i = 0; i < raw.length; i += 2) {
    bytes[i / 2] = Number.parseInt(raw.slice(i, i + 2), 16);
  }
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return /^[\x20-\x7e]+$/.test(decoded) ? decoded : raw;
  } catch {
    return raw;
  }
}

function externalHaUniqueIds(ext: NormalizedExternalMeter): string[] | undefined {
  if (!EXTERNAL_HA_METER_TYPES.has(ext.type)) return undefined;
  const raw = ext.uniqueId.trim();
  if (!raw) return undefined;
  const decoded = decodeExternalUniqueId(raw);
  const ids = [`homewizard_${ext.type}_${decoded}`];
  if (decoded !== raw) ids.push(`homewizard_${ext.type}_${raw}`);
  const valid = ids.filter((id) => id.length >= 1 && id.length <= 255);
  return valid.length > 0 ? valid : undefined;
}

function externalMeterSpec(ext: NormalizedExternalMeter): {
  deviceName: string;
  capKey: string;
  capName: string;
  deviceClass: string | null;
  nameKey: HouseNameKey;
  unit: string;
} {
  switch (ext.type) {
    case 'gas_meter':
      return {
        deviceName: 'Gas meter',
        capKey: 'gas',
        capName: 'Gas',
        deviceClass: 'gas',
        nameKey: 'gas',
        unit: ext.unit || 'm³',
      };
    case 'water_meter':
      return {
        deviceName: 'Water meter',
        capKey: 'water',
        capName: 'Water',
        deviceClass: 'water',
        nameKey: 'water',
        unit: ext.unit || 'm³',
      };
    case 'warm_water_meter':
      return {
        deviceName: 'Warm water meter',
        capKey: 'warm_water',
        capName: 'Warm water',
        deviceClass: 'water',
        nameKey: 'water',
        unit: ext.unit || 'm³',
      };
    case 'heat_meter':
      return {
        deviceName: 'Heat meter',
        capKey: 'heat',
        capName: 'Heat',
        deviceClass: 'energy',
        nameKey: 'energy',
        unit: ext.unit || 'GJ',
      };
    case 'inlet_heat_meter':
      return {
        deviceName: 'Inlet heat meter',
        capKey: 'inlet_heat',
        capName: 'Inlet heat',
        deviceClass: 'energy',
        nameKey: 'energy',
        unit: ext.unit || 'GJ',
      };
    default: {
      const label = ext.type
        .replace(/_/g, ' ')
        .replace(/^\w/, (ch) => ch.toUpperCase())
        .slice(0, 80);
      return {
        deviceName: label,
        capKey: sanitizeKeyPart(ext.type),
        capName: label,
        deviceClass: null,
        nameKey: 'total',
        unit: ext.unit || '',
      };
    }
  }
}

export function buildHomeWizardSnapshot(input: SnapshotBuildInput): BuiltDeviceSnapshot {
  const nowIso = new Date(input.nowMs).toISOString();
  const primaryKey = input.serial.toLowerCase();
  const primaryRoom = input.suggestedRoom ?? null;
  const capabilities: NativeCapability[] = [];
  const primaryStates = new Map<string, HouseCapabilityState>();
  const allStates = new Map<string, Map<string, HouseCapabilityState>>();
  allStates.set(primaryKey, primaryStates);

  const m = input.measurement;
  const c = input.control;
  const b = input.batteries;
  const isP1 = input.productType === 'HWE-P1';
  const isSocket = isSocketProduct(input.productType);
  const isThreePhase =
    isThreePhaseMeterProduct(input.productType) ||
    m?.powerL2W !== undefined ||
    m?.powerL3W !== undefined ||
    m?.voltageL2V !== undefined ||
    m?.voltageL3V !== undefined ||
    m?.currentL2A !== undefined ||
    m?.currentL3A !== undefined;

  const prevPrimary = input.previousStates.get(primaryKey);
  const recordState = (
    targetMap: Map<string, HouseCapabilityState>,
    prevMap: ReadonlyMap<string, HouseCapabilityState> | undefined,
    capKey: string,
    stateBody: Omit<HouseCapabilityState, 'lastChanged'>,
  ) => {
    const prev = prevMap?.get(capKey);
    const candidate: HouseCapabilityState = { ...stateBody, lastChanged: prev?.lastChanged ?? nowIso };
    if (prev && sameMeaningfulState(prev, candidate)) {
      targetMap.set(capKey, prev);
    } else if (prev && sameValueFields(prev, candidate)) {
      // Only staleness changed (device went offline or came back with the same value): preserve lastChanged.
      targetMap.set(capKey, candidate);
    } else {
      targetMap.set(capKey, { ...stateBody, lastChanged: nowIso });
    }
  };

  const haEntryPrefix =
    input.productType.trim() && input.serial.trim()
      ? `${input.productType.trim()}_${input.serial.trim()}`
      : null;

  const push = (cap: NativeCapability, stateBody: Omit<HouseCapabilityState, 'lastChanged'>) => {
    const haKey = HOMEWIZARD_HA_ENTITY_KEYS[cap.key];
    const uid = haEntryPrefix && haKey ? `${haEntryPrefix}_${haKey}` : null;
    capabilities.push(
      uid && uid.length <= 255 ? { ...cap, haUniqueIds: [uid] } : cap,
    );
    recordState(primaryStates, prevPrimary, cap.key, stateBody);
  };

  // 1. Energy Socket outlet switch (everyday control, primary, no `haDomain`).
  if (isSocket) {
    push(
      {
        key: 'switch',
        kind: 'switch',
        name: 'Outlet',
        readOnly: false,
        meta: { deviceClass: 'outlet', matter: true, nameKey: 'outlet' },
      },
      {
        available: c?.powerOn !== undefined,
        stale: input.stale,
        on: c?.powerOn ?? null,
      },
    );
  }

  // 2. Active power (W, with ±15 W idle deadband) — primary.
  if (m?.powerW !== undefined) {
    push(
      {
        key: 'power',
        kind: 'energy',
        name: 'Power',
        readOnly: true,
        meta: { deviceClass: 'power', unit: 'W', matter: true, nameKey: 'power' },
      },
      {
        available: true,
        stale: input.stale,
        value: m.powerW,
        unit: 'W',
        powerW: m.powerW,
        direction: energyDirection(m.powerW),
      },
    );
  }

  // 3. Plug-In Battery state of charge — primary.
  if (m?.stateOfChargePct !== undefined) {
    push(
      {
        key: 'state_of_charge',
        kind: 'sensor',
        name: 'Battery',
        readOnly: true,
        meta: { deviceClass: 'battery', unit: '%', matter: true, nameKey: 'state_of_charge' },
      },
      {
        available: true,
        stale: input.stale,
        value: m.stateOfChargePct,
        unit: '%',
      },
    );
  }

  // 4. Watermeter active flow rate (l/min, `volume_flow_rate`) and lifetime volume (m³) — primary.
  if (m?.waterFlowLpm !== undefined) {
    push(
      {
        key: 'water_flow',
        kind: 'sensor',
        name: 'Water flow',
        readOnly: true,
        meta: { deviceClass: 'volume_flow_rate', unit: 'l/min', matter: true, nameKey: 'flow' },
      },
      {
        available: true,
        stale: input.stale,
        value: m.waterFlowLpm,
        unit: 'l/min',
      },
    );
  }

  if (m?.waterTotalM3 !== undefined) {
    push(
      {
        key: 'water_total',
        kind: 'sensor',
        name: 'Water',
        readOnly: true,
        meta: { deviceClass: 'water', unit: 'm³', matter: true, nameKey: 'water' },
      },
      {
        available: true,
        stale: input.stale,
        value: m.waterTotalM3,
        unit: 'm³',
      },
    );
  }

  // 5. Lifetime energy import and export totals (`matter: true`).
  // On an Energy Socket, hide export while it has never been above 0 so plain outlets do not spend a main reading.
  if (m?.energyImportKwh !== undefined) {
    push(
      {
        key: 'energy_import',
        kind: 'energy',
        name: 'Energy import',
        readOnly: true,
        meta: { deviceClass: 'energy', unit: 'kWh', matter: true, nameKey: 'energy_in' },
      },
      {
        available: true,
        stale: input.stale,
        value: m.energyImportKwh,
        unit: 'kWh',
        energyKwh: m.energyImportKwh,
        direction: 'import',
      },
    );
  }

  const showExport =
    m?.energyExportKwh !== undefined && (!isSocket || input.hasSocketExport || m.energyExportKwh > 0);
  if (showExport && m?.energyExportKwh !== undefined) {
    push(
      {
        key: 'energy_export',
        kind: 'energy',
        name: 'Energy export',
        readOnly: true,
        meta: { deviceClass: 'energy', unit: 'kWh', matter: true, nameKey: 'energy_out' },
      },
      {
        available: true,
        stale: input.stale,
        value: m.energyExportKwh,
        unit: 'kWh',
        energyKwh: m.energyExportKwh,
        direction: 'export',
      },
    );
  }

  // 6. Per-tariff lifetime totals (More detail; emitted on P1 or whenever multiple tariffs exist).
  const hasMultiImportTariff =
    isP1 ||
    m?.energyImportT2Kwh !== undefined ||
    m?.energyImportT3Kwh !== undefined ||
    m?.energyImportT4Kwh !== undefined;
  if (hasMultiImportTariff && m) {
    const importTariffs: [number, number | undefined][] = [
      [1, m.energyImportT1Kwh],
      [2, m.energyImportT2Kwh],
      [3, m.energyImportT3Kwh],
      [4, m.energyImportT4Kwh],
    ];
    for (const [tariff, val] of importTariffs) {
      if (val === undefined) continue;
      push(
        {
          key: `energy_import_t${tariff}`,
          kind: 'energy',
          name: `Energy import ${tariff}`,
          readOnly: true,
          meta: {
            deviceClass: 'energy',
            unit: 'kWh',
            matter: false,
            nameKey: 'energy_in',
            nameNumber: tariff,
          },
        },
        {
          available: true,
          stale: input.stale,
          value: val,
          unit: 'kWh',
          energyKwh: val,
          direction: 'import',
        },
      );
    }
  }

  const hasMultiExportTariff =
    isP1 ||
    m?.energyExportT2Kwh !== undefined ||
    m?.energyExportT3Kwh !== undefined ||
    m?.energyExportT4Kwh !== undefined;
  if (hasMultiExportTariff && m) {
    const exportTariffs: [number, number | undefined][] = [
      [1, m.energyExportT1Kwh],
      [2, m.energyExportT2Kwh],
      [3, m.energyExportT3Kwh],
      [4, m.energyExportT4Kwh],
    ];
    for (const [tariff, val] of exportTariffs) {
      if (val === undefined) continue;
      push(
        {
          key: `energy_export_t${tariff}`,
          kind: 'energy',
          name: `Energy export ${tariff}`,
          readOnly: true,
          meta: {
            deviceClass: 'energy',
            unit: 'kWh',
            matter: false,
            nameKey: 'energy_out',
            nameNumber: tariff,
          },
        },
        {
          available: true,
          stale: input.stale,
          value: val,
          unit: 'kWh',
          energyKwh: val,
          direction: 'export',
        },
      );
    }
  }

  // 7. Per-phase and auxiliary electrical readings (More detail).
  if (m) {
    const includePhasePower = isThreePhase || isP1;
    if (includePhasePower) {
      const phasePowers: [HousePhase, number | undefined][] = [
        ['L1', m.powerL1W],
        ['L2', m.powerL2W],
        ['L3', m.powerL3W],
      ];
      for (const [phase, val] of phasePowers) {
        if (val === undefined) continue;
        push(
          {
            key: `power_${phase.toLowerCase()}`,
            kind: 'energy',
            name: `Power ${phase}`,
            readOnly: true,
            meta: { deviceClass: 'power', unit: 'W', matter: false, nameKey: 'power', phase },
          },
          {
            available: true,
            stale: input.stale,
            value: val,
            unit: 'W',
            powerW: val,
            direction: energyDirection(val),
          },
        );
      }
    }

    if (m.voltageV !== undefined) {
      push(
        {
          key: 'voltage',
          kind: 'sensor',
          name: 'Voltage',
          readOnly: true,
          meta: { deviceClass: 'voltage', unit: 'V', matter: false, nameKey: 'voltage' },
        },
        { available: true, stale: input.stale, value: m.voltageV, unit: 'V' },
      );
    }
    const phaseVoltages: [HousePhase, number | undefined][] = [
      ['L1', m.voltageL1V],
      ['L2', m.voltageL2V],
      ['L3', m.voltageL3V],
    ];
    for (const [phase, val] of phaseVoltages) {
      if (val === undefined) continue;
      push(
        {
          key: `voltage_${phase.toLowerCase()}`,
          kind: 'sensor',
          name: `Voltage ${phase}`,
          readOnly: true,
          meta: { deviceClass: 'voltage', unit: 'V', matter: false, nameKey: 'voltage', phase },
        },
        { available: true, stale: input.stale, value: val, unit: 'V' },
      );
    }

    if (m.currentA !== undefined) {
      push(
        {
          key: 'current',
          kind: 'sensor',
          name: 'Current',
          readOnly: true,
          meta: { deviceClass: 'current', unit: 'A', matter: false, nameKey: 'current' },
        },
        { available: true, stale: input.stale, value: m.currentA, unit: 'A' },
      );
    }
    const phaseCurrents: [HousePhase, number | undefined][] = [
      ['L1', m.currentL1A],
      ['L2', m.currentL2A],
      ['L3', m.currentL3A],
    ];
    for (const [phase, val] of phaseCurrents) {
      if (val === undefined) continue;
      push(
        {
          key: `current_${phase.toLowerCase()}`,
          kind: 'sensor',
          name: `Current ${phase}`,
          readOnly: true,
          meta: { deviceClass: 'current', unit: 'A', matter: false, nameKey: 'current', phase },
        },
        { available: true, stale: input.stale, value: val, unit: 'A' },
      );
    }

    if (m.frequencyHz !== undefined) {
      push(
        {
          key: 'frequency',
          kind: 'sensor',
          name: 'Frequency',
          readOnly: true,
          meta: { deviceClass: 'frequency', unit: 'Hz', matter: false, nameKey: 'frequency' },
        },
        { available: true, stale: input.stale, value: m.frequencyHz, unit: 'Hz' },
      );
    }

    if (m.powerFactor !== undefined) {
      push(
        {
          key: 'power_factor',
          kind: 'sensor',
          name: 'Power factor',
          readOnly: true,
          meta: { deviceClass: 'power_factor', unit: null, matter: false, nameKey: 'power_factor' },
        },
        { available: true, stale: input.stale, value: m.powerFactor, unit: null },
      );
    }
    const phaseFactors: [HousePhase, number | undefined][] = [
      ['L1', m.powerFactorL1],
      ['L2', m.powerFactorL2],
      ['L3', m.powerFactorL3],
    ];
    for (const [phase, val] of phaseFactors) {
      if (val === undefined) continue;
      push(
        {
          key: `power_factor_${phase.toLowerCase()}`,
          kind: 'sensor',
          name: `Power factor ${phase}`,
          readOnly: true,
          meta: { deviceClass: 'power_factor', unit: null, matter: false, nameKey: 'power_factor', phase },
        },
        { available: true, stale: input.stale, value: val, unit: null },
      );
    }

    if (m.apparentPowerVa !== undefined) {
      push(
        {
          key: 'apparent_power',
          kind: 'energy',
          name: 'Apparent power',
          readOnly: true,
          meta: { deviceClass: 'apparent_power', unit: 'VA', matter: false, nameKey: 'apparent_power' },
        },
        { available: true, stale: input.stale, value: m.apparentPowerVa, unit: 'VA' },
      );
    }
    if (m.reactivePowerVar !== undefined) {
      push(
        {
          key: 'reactive_power',
          kind: 'energy',
          name: 'Reactive power',
          readOnly: true,
          meta: { deviceClass: 'reactive_power', unit: 'var', matter: false, nameKey: 'reactive_power' },
        },
        { available: true, stale: input.stale, value: m.reactivePowerVar, unit: 'var' },
      );
    }
    if (m.activeTariff !== undefined) {
      push(
        {
          key: 'active_tariff',
          kind: 'sensor',
          name: 'Tariff',
          readOnly: true,
          meta: { deviceClass: null, unit: null, matter: false, nameKey: 'tariff' },
        },
        { available: true, stale: input.stale, value: m.activeTariff, unit: null },
      );
    }
    if (m.averagePower15mW !== undefined) {
      push(
        {
          key: 'average_power_15m',
          kind: 'energy',
          name: 'Average power',
          readOnly: true,
          meta: { deviceClass: 'power', unit: 'W', matter: false, nameKey: 'average_power' },
        },
        {
          available: true,
          stale: input.stale,
          value: m.averagePower15mW,
          unit: 'W',
          powerW: m.averagePower15mW,
        },
      );
    }
    if (m.monthlyPowerPeakW !== undefined) {
      push(
        {
          key: 'monthly_power_peak',
          kind: 'energy',
          name: 'Peak power',
          readOnly: true,
          meta: { deviceClass: 'power', unit: 'W', matter: false, nameKey: 'peak_power' },
        },
        {
          available: true,
          stale: input.stale,
          value: m.monthlyPowerPeakW,
          unit: 'W',
          powerW: m.monthlyPowerPeakW,
        },
      );
    }
    if (m.cycles !== undefined) {
      push(
        {
          key: 'cycles',
          kind: 'sensor',
          name: 'Cycles',
          readOnly: true,
          meta: { deviceClass: null, unit: null, matter: false, nameKey: 'cycles' },
        },
        { available: true, stale: input.stale, value: m.cycles, unit: null },
      );
    }
  }

  // 8. Battery group controller on P1 / kWh meters (`/api/batteries`, owner setting + telemetry).
  if (b) {
    push(
      {
        key: 'battery_mode',
        kind: 'button',
        name: 'Battery mode',
        readOnly: false,
        meta: {
          haDomain: 'select',
          options: batteryModeOptions(input.apiSemver),
          matter: false,
          nameKey: 'battery_mode',
        },
      },
      {
        available: true,
        stale: input.stale,
        value: b.mode,
      },
    );
    if (b.powerW !== undefined) {
      push(
        {
          key: 'battery_power',
          kind: 'energy',
          name: 'Battery power',
          readOnly: true,
          meta: { deviceClass: 'power', unit: 'W', matter: false, nameKey: 'battery_power' },
        },
        {
          available: true,
          stale: input.stale,
          value: b.powerW,
          unit: 'W',
          powerW: b.powerW,
          direction: energyDirection(b.powerW),
        },
      );
    }
    if (b.targetPowerW !== undefined) {
      push(
        {
          key: 'battery_target_power',
          kind: 'energy',
          name: 'Target power',
          readOnly: true,
          meta: { deviceClass: 'power', unit: 'W', matter: false, nameKey: 'target_power' },
        },
        {
          available: true,
          stale: input.stale,
          value: b.targetPowerW,
          unit: 'W',
          powerW: b.targetPowerW,
          direction: energyDirection(b.targetPowerW),
        },
      );
    }
    if (b.batteryCount !== undefined) {
      push(
        {
          key: 'battery_count',
          kind: 'sensor',
          name: 'Count',
          readOnly: true,
          meta: { deviceClass: null, unit: null, matter: false, nameKey: 'count' },
        },
        { available: true, stale: input.stale, value: b.batteryCount, unit: null },
      );
    }
  }

  // 9. Device settings (always owner-only via `haDomain`: 'input_boolean' / 'number').
  if (isSocket && c?.switchLock !== undefined) {
    push(
      {
        key: 'keep_on',
        kind: 'switch',
        name: 'Keep on',
        readOnly: false,
        meta: {
          haDomain: 'input_boolean',
          matter: false,
          nameKey: 'keep_on',
        },
      },
      {
        available: true,
        stale: input.stale,
        on: c.switchLock,
      },
    );
  }

  if (c?.ledBrightnessPct !== undefined) {
    push(
      {
        key: 'led_brightness',
        kind: 'button',
        name: 'Status light brightness',
        readOnly: false,
        meta: {
          haDomain: 'number',
          min: 0,
          max: 100,
          step: 1,
          unit: '%',
          matter: false,
          nameKey: 'led_brightness',
        },
      },
      {
        available: true,
        stale: input.stale,
        value: c.ledBrightnessPct,
        unit: '%',
      },
    );
  }

  // 10. Identify button (owner-only LED blink diagnostic; never emits an automation press event).
  push(
    {
      key: 'identify',
      kind: 'button',
      name: 'Identify',
      readOnly: false,
      meta: { haDomain: 'input_button', matter: false, nameKey: 'identify' },
    },
    {
      available: !input.stale,
      stale: input.stale,
      lastPressedAt: input.lastIdentifyAt,
    },
  );

  // Preserve previously seen capabilities in their original order so a reading that briefly omits a field
  // marks that capability unavailable instead of dropping or reordering it.
  const freshCapByKey = new Map(capabilities.map((cap) => [cap.key, cap]));
  const mergedCapabilities: NativeCapability[] = [];
  const emittedCapKeys = new Set<string>();
  const prevPrimaryDev = input.previousDevices?.find((d) => d.key === primaryKey);
  if (prevPrimaryDev) {
    for (const prevCap of prevPrimaryDev.capabilities) {
      const fresh = freshCapByKey.get(prevCap.key);
      if (fresh) {
        mergedCapabilities.push(fresh);
      } else {
        mergedCapabilities.push(prevCap);
        const prevState = prevPrimary?.get(prevCap.key);
        const { lastChanged: _lc, ...rest } = prevState ?? {
          available: false,
          stale: input.stale,
          lastChanged: null,
        };
        recordState(primaryStates, prevPrimary, prevCap.key, {
          ...rest,
          available: false,
          stale: input.stale,
        });
      }
      emittedCapKeys.add(prevCap.key);
    }
  }
  for (const cap of capabilities) {
    if (!emittedCapKeys.has(cap.key)) {
      mergedCapabilities.push(cap);
      emittedCapKeys.add(cap.key);
    }
  }

  const primaryDevice: NativeDevice = {
    key: primaryKey,
    name: defaultProductName(input.productType, input.productName),
    manufacturer: 'HomeWizard',
    model: input.productType,
    suggestedRoom: primaryRoom,
    capabilities: mergedCapabilities,
  };

  // 11. External utility meters attached to a P1 smart meter: each is its own device keyed by its `unique_id`,
  // inheriting the P1's `suggestedRoom`. Previously seen external meters stay listed (marked unavailable) when
  // briefly absent from a reading.
  const freshExternal = new Map<string, NativeDevice>();
  if (m) {
    for (const ext of m.externalMeters) {
      const extKey = ext.uniqueId.trim().toLowerCase();
      if (!extKey || extKey === primaryKey || allStates.has(extKey)) continue;
      const spec = externalMeterSpec(ext);
      const extStates = new Map<string, HouseCapabilityState>();
      allStates.set(extKey, extStates);
      recordState(extStates, input.previousStates.get(extKey), spec.capKey, {
        available: true,
        stale: input.stale,
        value: ext.value,
        unit: spec.unit || null,
      });
      const extHaUniqueIds = externalHaUniqueIds(ext);
      freshExternal.set(extKey, {
        key: extKey,
        name: spec.deviceName,
        manufacturer: null,
        model: ext.type,
        suggestedRoom: primaryRoom,
        capabilities: [
          {
            key: spec.capKey,
            kind: 'sensor',
            name: spec.capName,
            readOnly: true,
            meta: {
              deviceClass: spec.deviceClass,
              unit: spec.unit || null,
              matter: true,
              nameKey: spec.nameKey,
            },
            ...(extHaUniqueIds ? { haUniqueIds: extHaUniqueIds } : {}),
          },
        ],
      });
    }
  }

  const devices: NativeDevice[] = [primaryDevice];
  const emittedDeviceKeys = new Set<string>([primaryKey]);
  if (input.previousDevices) {
    for (const prevDev of input.previousDevices) {
      if (emittedDeviceKeys.has(prevDev.key)) continue;
      const fresh = freshExternal.get(prevDev.key);
      if (fresh) {
        devices.push(fresh);
      } else {
        devices.push({ ...prevDev, suggestedRoom: primaryRoom });
        const prevDevStates = input.previousStates.get(prevDev.key);
        const keptStates = new Map<string, HouseCapabilityState>();
        allStates.set(prevDev.key, keptStates);
        for (const cap of prevDev.capabilities) {
          const prevState = prevDevStates?.get(cap.key);
          const { lastChanged: _lc, ...rest } = prevState ?? {
            available: false,
            stale: input.stale,
            lastChanged: null,
          };
          recordState(keptStates, prevDevStates, cap.key, {
            ...rest,
            available: false,
            stale: input.stale,
          });
        }
      }
      emittedDeviceKeys.add(prevDev.key);
    }
  }
  for (const [extKey, extDev] of freshExternal) {
    if (!emittedDeviceKeys.has(extKey)) {
      devices.push(extDev);
      emittedDeviceKeys.add(extKey);
    }
  }

  const signature = devices
    .map(
      (dev) =>
        `${dev.key}[${dev.capabilities
          .map(
            (cap) => `${cap.key}:${cap.kind}:${cap.meta.haDomain ?? ''}:${cap.meta.options?.join(',') ?? ''}`,
          )
          .join(',')}]`,
    )
    .join('|');

  return { devices, states: allStates, signature };
}
