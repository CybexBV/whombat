// Maps HomeWizard Energy devices (P1 Meter, 1/3-phase kWh meters, Energy Socket, Watermeter, Plug-In Battery)
// into Whombat's house model with today's totals, per-phase/tariff readings, outlet switch, and battery mode.
import type { HouseCapabilityState, HouseEnergyDirection, HousePhase } from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import {
  type ApiSemver,
  defaultProductName,
  isSocketProduct,
  isThreePhaseMeterProduct,
  type NormalizedBatteries,
  type NormalizedControlState,
  type NormalizedMeasurement,
  semverAtLeast,
} from './protocol.js';

export type DayCounterKey = 'energy_import' | 'energy_export' | 'gas' | 'water';

interface DayCounterEntry {
  dayIndex: number;
  baseline: number;
  lastValue: number;
}

function localDayIndex(nowMs: number): number {
  const d = new Date(nowMs);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Computes today's cumulative deltas from HomeWizard's lifetime meter counters.
 * Resets at local midnight (carrying the previous reading as baseline across a single midnight rollover so usage
 * right at midnight is preserved) and clamps downward counter resets to zero.
 */
export class DayTotalsTracker {
  readonly #entries = new Map<DayCounterKey, DayCounterEntry>();

  record(key: DayCounterKey, total: number, nowMs: number): number {
    const dayIndex = localDayIndex(nowMs);
    const prev = this.#entries.get(key);
    if (!prev) {
      this.#entries.set(key, { dayIndex, baseline: total, lastValue: total });
      return 0;
    }

    if (dayIndex > prev.dayIndex) {
      // Across one midnight boundary use the last reading from yesterday as today's baseline;
      // after a multi-day gap start fresh from the current reading so old consumption does not inflate today.
      const nextBaseline = dayIndex === prev.dayIndex + 1 && total >= prev.lastValue ? prev.lastValue : total;
      this.#entries.set(key, { dayIndex, baseline: nextBaseline, lastValue: total });
      return round3(Math.max(0, total - nextBaseline));
    }

    if (total < prev.baseline) {
      prev.baseline = total;
    }
    prev.lastValue = total;
    return round3(Math.max(0, total - prev.baseline));
  }

  get(key: DayCounterKey): number | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    return round3(Math.max(0, entry.lastValue - entry.baseline));
  }
}

export function energyDirection(powerW: number): HouseEnergyDirection {
  if (powerW > 0) return 'import';
  if (powerW < 0) return 'export';
  return 'idle';
}

export function batteryModeOptions(apiSemver: ApiSemver | null): string[] {
  if (semverAtLeast(apiSemver, 2, 3, 0)) {
    return ['zero', 'predictive', 'to_full', 'standby'];
  }
  return ['zero', 'to_full', 'standby'];
}

export interface SnapshotBuildInput {
  serial: string;
  productType: string;
  productName: string;
  apiSemver: ApiSemver | null;
  measurement: NormalizedMeasurement | null;
  control: NormalizedControlState | null;
  batteries: NormalizedBatteries | null;
  dayTotals: DayTotalsTracker;
  nowMs: number;
  stale: boolean;
  previousStates: ReadonlyMap<string, HouseCapabilityState>;
  lastIdentifyAt: string | null;
}

export interface BuiltDeviceSnapshot {
  device: NativeDevice;
  states: Map<string, HouseCapabilityState>;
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

function externalMeterLabel(type: string): string {
  switch (type) {
    case 'gas_meter':
      return 'Gas meter';
    case 'water_meter':
      return 'Water meter';
    case 'heat_meter':
      return 'Heat meter';
    case 'warm_water_meter':
      return 'Warm water meter';
    case 'inlet_heat_meter':
      return 'Inlet heat meter';
    default:
      return type
        .replace(/_/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase())
        .slice(0, 80);
  }
}

export function buildHomeWizardSnapshot(input: SnapshotBuildInput): BuiltDeviceSnapshot {
  const nowIso = new Date(input.nowMs).toISOString();
  const capabilities: NativeCapability[] = [];
  const states = new Map<string, HouseCapabilityState>();
  const m = input.measurement;
  const c = input.control;
  const b = input.batteries;
  const isP1 = input.productType === 'HWE-P1';
  const isSocket = isSocketProduct(input.productType);
  const isWatermeter = input.productType === 'HWE-WTR';
  const isThreePhase =
    isThreePhaseMeterProduct(input.productType) ||
    m?.powerL2W !== undefined ||
    m?.powerL3W !== undefined ||
    m?.voltageL2V !== undefined ||
    m?.voltageL3V !== undefined ||
    m?.currentL2A !== undefined ||
    m?.currentL3A !== undefined;

  const push = (cap: NativeCapability, stateBody: Omit<HouseCapabilityState, 'lastChanged'>) => {
    capabilities.push(cap);
    const prev = input.previousStates.get(cap.key);
    const candidate: HouseCapabilityState = { ...stateBody, lastChanged: prev?.lastChanged ?? nowIso };
    if (prev && sameMeaningfulState(prev, candidate)) {
      states.set(cap.key, prev);
    } else if (prev && sameValueFields(prev, candidate)) {
      // Only staleness changed (device went offline or came back with the same value): preserve lastChanged.
      states.set(cap.key, candidate);
    } else {
      states.set(cap.key, { ...stateBody, lastChanged: nowIso });
    }
  };

  // 1. Energy Socket outlet switch (everyday control, primary).
  if (isSocket) {
    push(
      {
        key: 'switch',
        kind: 'switch',
        name: 'Socket',
        readOnly: false,
        meta: { deviceClass: 'outlet', matter: true },
      },
      {
        available: c?.powerOn !== undefined,
        stale: input.stale,
        on: c?.powerOn ?? null,
      },
    );
  }

  // 2. Active power (W, with import/export/idle direction) — primary.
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

  // 4. Watermeter active flow rate (l/min) — primary.
  if (m?.waterFlowLpm !== undefined) {
    push(
      {
        key: 'water_flow',
        kind: 'sensor',
        name: 'Water flow',
        readOnly: true,
        meta: { deviceClass: 'water', unit: 'l/min', matter: true },
      },
      {
        available: true,
        stale: input.stale,
        value: m.waterFlowLpm,
        unit: 'l/min',
      },
    );
  }

  const readDayTotal = (key: DayCounterKey, total: number): number =>
    input.stale ? (input.dayTotals.get(key) ?? 0) : input.dayTotals.record(key, total, input.nowMs);

  // 5. Today's totals (`matter: true`) and lifetime cumulative totals (`matter: false`).
  if (m?.energyImportKwh !== undefined) {
    const todayImport = readDayTotal('energy_import', m.energyImportKwh);
    push(
      {
        key: 'energy_import_today',
        kind: 'energy',
        name: 'Energy import today',
        readOnly: true,
        meta: { deviceClass: 'energy', unit: 'kWh', matter: true, nameKey: 'energy_in' },
      },
      {
        available: true,
        stale: input.stale,
        value: todayImport,
        unit: 'kWh',
        energyKwh: todayImport,
        direction: 'import',
      },
    );
  }

  if (m?.energyExportKwh !== undefined) {
    const todayExport = readDayTotal('energy_export', m.energyExportKwh);
    push(
      {
        key: 'energy_export_today',
        kind: 'energy',
        name: 'Energy export today',
        readOnly: true,
        meta: { deviceClass: 'energy', unit: 'kWh', matter: true, nameKey: 'energy_out' },
      },
      {
        available: true,
        stale: input.stale,
        value: todayExport,
        unit: 'kWh',
        energyKwh: todayExport,
        direction: 'export',
      },
    );
  }

  if (m?.gasTotalM3 !== undefined) {
    const todayGas = readDayTotal('gas', m.gasTotalM3);
    push(
      {
        key: 'gas_today',
        kind: 'sensor',
        name: 'Gas today',
        readOnly: true,
        meta: { deviceClass: 'gas', unit: 'm³', matter: true },
      },
      {
        available: true,
        stale: input.stale,
        value: todayGas,
        unit: 'm³',
      },
    );
  }

  if (m?.waterTotalM3 !== undefined) {
    const todayWater = readDayTotal('water', m.waterTotalM3);
    // Keep at most 4 primary readings on a P1 meter that already has power + import + export + gas.
    const waterTodayMatters = isWatermeter || m.gasTotalM3 === undefined;
    push(
      {
        key: 'water_today',
        kind: 'sensor',
        name: 'Water today',
        readOnly: true,
        meta: { deviceClass: 'water', unit: 'm³', matter: waterTodayMatters },
      },
      {
        available: true,
        stale: input.stale,
        value: todayWater,
        unit: 'm³',
      },
    );
  }

  // Lifetime totals (More detail).
  if (m?.energyImportKwh !== undefined) {
    push(
      {
        key: 'energy_import',
        kind: 'energy',
        name: 'Energy import total',
        readOnly: true,
        meta: { deviceClass: 'energy', unit: 'kWh', matter: false, nameKey: 'energy_in' },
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

  if (m?.energyExportKwh !== undefined) {
    push(
      {
        key: 'energy_export',
        kind: 'energy',
        name: 'Energy export total',
        readOnly: true,
        meta: { deviceClass: 'energy', unit: 'kWh', matter: false, nameKey: 'energy_out' },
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

  // Per-tariff totals (on P1 meters, or whenever a meter reports more than tariff 1).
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
          name: `Energy import tariff ${tariff}`,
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
          name: `Energy export tariff ${tariff}`,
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

  // Per-phase power, voltage, and current (More detail).
  if (m) {
    const includePhasePower = isThreePhase || isP1;
    const phasePowers: [HousePhase, number | undefined][] = [
      ['L1', m.powerL1W],
      ['L2', m.powerL2W],
      ['L3', m.powerL3W],
    ];
    if (includePhasePower) {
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
          meta: { deviceClass: 'power_factor', unit: null, matter: false },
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
          meta: { deviceClass: 'power_factor', unit: null, matter: false, phase },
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
          meta: { deviceClass: 'apparent_power', unit: 'VA', matter: false },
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
          meta: { deviceClass: 'reactive_power', unit: 'var', matter: false },
        },
        { available: true, stale: input.stale, value: m.reactivePowerVar, unit: 'var' },
      );
    }
    if (m.activeTariff !== undefined) {
      push(
        {
          key: 'active_tariff',
          kind: 'sensor',
          name: 'Active tariff',
          readOnly: true,
          meta: { deviceClass: null, unit: null, matter: false },
        },
        { available: true, stale: input.stale, value: m.activeTariff, unit: null },
      );
    }
    if (m.averagePower15mW !== undefined) {
      push(
        {
          key: 'average_power_15m',
          kind: 'energy',
          name: '15-minute average power',
          readOnly: true,
          meta: { deviceClass: 'power', unit: 'W', matter: false },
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
          name: 'Monthly power peak',
          readOnly: true,
          meta: { deviceClass: 'power', unit: 'W', matter: false },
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

    if (m.gasTotalM3 !== undefined) {
      push(
        {
          key: 'gas_total',
          kind: 'sensor',
          name: 'Gas total',
          readOnly: true,
          meta: { deviceClass: 'gas', unit: 'm³', matter: false },
        },
        { available: true, stale: input.stale, value: m.gasTotalM3, unit: 'm³' },
      );
    }
    if (m.waterTotalM3 !== undefined) {
      push(
        {
          key: 'water_total',
          kind: 'sensor',
          name: 'Water total',
          readOnly: true,
          meta: { deviceClass: 'water', unit: 'm³', matter: false },
        },
        { available: true, stale: input.stale, value: m.waterTotalM3, unit: 'm³' },
      );
    }

    for (const ext of m.otherExternal) {
      push(
        {
          key: `external_${sanitizeKeyPart(ext.uniqueId)}`,
          kind: 'sensor',
          name: externalMeterLabel(ext.type),
          readOnly: true,
          meta: { deviceClass: null, unit: ext.unit || null, matter: false },
        },
        { available: true, stale: input.stale, value: ext.value, unit: ext.unit || null },
      );
    }

    if (m.cycles !== undefined) {
      push(
        {
          key: 'cycles',
          kind: 'sensor',
          name: 'Battery cycles',
          readOnly: true,
          meta: { deviceClass: null, unit: null, matter: false, nameKey: 'count' },
        },
        { available: true, stale: input.stale, value: m.cycles, unit: null },
      );
    }
  }

  // 6. Battery group controller on P1 / kWh meters (`/api/batteries`, owner setting + telemetry).
  if (b) {
    push(
      {
        key: 'battery_mode',
        kind: 'button',
        name: 'Battery mode',
        readOnly: false,
        meta: {
          options: batteryModeOptions(input.apiSemver),
          matter: false,
          nameKey: 'mode',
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
          name: 'Battery target power',
          readOnly: true,
          meta: { deviceClass: 'power', unit: 'W', matter: false },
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
          name: 'Connected batteries',
          readOnly: true,
          meta: { deviceClass: null, unit: null, matter: false, nameKey: 'count' },
        },
        { available: true, stale: input.stale, value: b.batteryCount, unit: null },
      );
    }
  }

  // 7. Socket owner controls: keep-on guard (maps `switch_lock`, avoiding the door word "lock") and LED brightness.
  if (isSocket && c?.switchLock !== undefined) {
    push(
      {
        key: 'keep_on',
        kind: 'switch',
        name: 'Keep socket on',
        readOnly: false,
        meta: { deviceClass: null, matter: false },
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
        name: 'Status LED brightness',
        readOnly: false,
        meta: { min: 0, max: 100, step: 1, unit: '%', matter: false },
      },
      {
        available: true,
        stale: input.stale,
        value: c.ledBrightnessPct,
        unit: '%',
      },
    );
  }

  // 8. Identify button (blinks the device LED for a few seconds).
  push(
    {
      key: 'identify',
      kind: 'button',
      name: 'Identify',
      readOnly: false,
      meta: { matter: false },
    },
    {
      available: !input.stale,
      stale: input.stale,
      lastPressedAt: input.lastIdentifyAt,
    },
  );

  const device: NativeDevice = {
    key: input.serial.toLowerCase(),
    name: defaultProductName(input.productType, input.productName),
    manufacturer: 'HomeWizard',
    model: input.productType,
    suggestedRoom: null,
    capabilities,
  };

  const signature = capabilities
    .map((cap) => `${cap.key}:${cap.kind}:${cap.meta.options?.join(',') ?? ''}`)
    .join('|');

  return { device, states, signature };
}
