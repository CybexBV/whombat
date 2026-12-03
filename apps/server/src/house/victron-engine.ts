/**
 * Read-only Victron engine for Whombat House: wraps the existing Victron Modbus reader (`loadVictron`)
 * to feed Technical devices (solar, battery, inverter/GX) and the grid power figure on the status line.
 *
 * Victron controls stay read-only through House in milestones 1–3; when the GX does not answer, House
 * keeps the last read marked stale and reports the outage with `downSince`.
 */
import type { HouseCapabilityMeta, HouseNameKey, HouseSummaryLine } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import { loadVictron, type VictronRead } from '../things/kinds/home/victron';
import { victronKind } from '../victron/devices';
import type {
  DiscoveredCapability,
  DiscoveredDevice,
  EngineActionRequest,
  EngineActionResult,
  EngineDiscovery,
  EngineHealth,
  HouseEngine,
  LiveCapabilityReading,
} from './engine';

const POLL_TTL_MS = 15_000;

export type VictronReader = (
  services: Services,
  row: CatalogConnectionRow,
  now: Date,
) => Promise<VictronRead>;

interface VictronSourceState {
  sourceId: string;
  connectionId: string;
  name: string;
  lastRead: VictronRead | null;
  lastTriedAt: number;
  answering: boolean;
  downSince: Date | null;
}

const VICTRON_SERVICE_NAME_KEYS: Readonly<Record<string, HouseNameKey>> = {
  vebus: 'inverter_charger',
  multi: 'inverter_charger',
  acsystem: 'inverter_charger_system',
  inverter: 'inverter',
  charger: 'charger',
  battery: 'battery',
  solarcharger: 'solar_charger',
  pvinverter: 'pv_inverter',
  grid: 'grid_meter',
  acload: 'energy_meter',
  evcharger: 'ev_charger',
  genset: 'generator',
  dcgenset: 'dc_generator',
  generator: 'generator_control',
  tank: 'tank',
  temperature: 'sensor',
  alternator: 'alternator',
  dcdc: 'dc_dc_converter',
  dcsource: 'dc_source',
  dcload: 'dc_load',
  dcsystem: 'dc_system',
  fuelcell: 'fuel_cell',
  heatpump: 'heat_pump',
  motordrive: 'motor_drive',
  meteo: 'weather_sensor',
  digitalinput: 'digital_input',
  pulsemeter: 'pulse_meter',
  gps: 'gps',
  pump: 'pump',
  hub4: 'ess',
  platform: 'gx_device',
};

const VICTRON_PATH_NAME_KEYS: Readonly<Record<string, HouseNameKey>> = {
  '/Soc': 'state_of_charge',
  '/Dc/0/Voltage': 'voltage',
  '/Ac/Out/L1/V': 'voltage',
  '/StarterVoltage': 'voltage',
  '/Pv/V': 'pv_voltage',
  '/Dc/0/Current': 'current',
  '/Current': 'current',
  '/SetCurrent': 'set_current',
  '/MaxCurrent': 'current_limit',
  '/Ac/ActiveIn/CurrentLimit': 'current_limit',
  '/Ac/In/CurrentLimit': 'current_limit',
  '/Ac/In/1/CurrentLimit': 'current_limit',
  '/Ac/In/2/CurrentLimit': 'current_limit',
  '/Dc/0/Power': 'power',
  '/Ac/Power': 'power',
  '/Ac/L1/Power': 'power',
  '/Ac/L2/Power': 'power',
  '/Ac/L3/Power': 'power',
  '/Ac/Out/L1/P': 'power',
  '/Ac/Out/L2/P': 'power',
  '/Ac/Out/L3/P': 'power',
  '/Ac/ActiveIn/L1/P': 'power',
  '/Ac/ActiveIn/L2/P': 'power',
  '/Ac/ActiveIn/L3/P': 'power',
  '/Ac/In/1/L1/P': 'power',
  '/Ac/In/L1/P': 'power',
  '/Yield/Power': 'solar_power',
  '/History/Daily/0/Yield': 'daily_yield',
  '/History/Daily/0/MaxPower': 'daily_max_power',
  '/Dc/0/Temperature': 'temperature',
  '/Temperature': 'temperature',
  '/Motor/Temperature': 'temperature',
  '/Engine/CoolantTemperature': 'temperature',
  '/CellTemperature': 'temperature',
  '/ExternalTemperature': 'temperature',
  '/TargetTemperature': 'target_temperature',
  '/Humidity': 'humidity',
  '/TimeToGo': 'time_to_go',
  '/State': 'state',
  '/Status': 'status',
  '/StatusCode': 'status',
  '/Mode': 'mode',
  '/Settings/Ess/Mode': 'mode',
  '/Capacity': 'capacity',
  '/Level': 'level',
  '/Remaining': 'remaining',
  '/Ac/Frequency': 'frequency',
  '/Ac/Energy/Forward': 'energy_in',
  '/Ac/L1/Energy/Forward': 'energy_in',
  '/Ac/L2/Energy/Forward': 'energy_in',
  '/Ac/L3/Energy/Forward': 'energy_in',
  '/Ac/Energy/Reverse': 'energy_out',
  '/Session/Energy': 'session_energy',
  '/Session/Time': 'session_time',
  '/Runtime': 'runtime',
  '/Engine/OperatingHours': 'runtime',
  '/Irradiance': 'irradiance',
  '/WindSpeed': 'wind_speed',
  '/Count': 'count',
  '/Aggregate': 'total',
};

function capMeta(
  deviceClass: string | null,
  unit: string | null,
  matter = true,
  nameKey?: HouseNameKey | null,
): HouseCapabilityMeta {
  return {
    deviceClass,
    unit,
    min: null,
    max: null,
    step: null,
    matter,
    ...(nameKey ? { nameKey } : {}),
  };
}

/** True when Whombat gave this GX device its default kind name (not a custom name configured on the GX). */
function victronDeviceNameKey(dev: { service: string; name: string; kind: string }): HouseNameKey | null {
  const shortService = dev.service.replace(/^com\.victronenergy\./, '');
  const key = VICTRON_SERVICE_NAME_KEYS[shortService] ?? null;
  if (!key) return null;
  const kindLabel = dev.kind || victronKind(shortService).name;
  const isDefaultName =
    !dev.name ||
    dev.name === kindLabel ||
    dev.name === dev.service ||
    (dev.name.startsWith(`${kindLabel} `) && /^\d+$/.test(dev.name.slice(kindLabel.length + 1)));
  return isDefaultName ? key : null;
}

/** Converts a `VictronRead` into Technical devices and read-only capabilities. Pure. */
export function mapVictronOverview(read: VictronRead): DiscoveredDevice[] {
  const { flow, devices: gxDevices } = read.overview;
  const out: DiscoveredDevice[] = [];

  // Summary energy flow device (Solar, Battery, Grid, Home).
  const flowCaps: DiscoveredCapability[] = [];
  if (flow.grid !== null) {
    flowCaps.push({
      externalId: 'victron:flow:grid',
      deviceExternalId: 'victron:system',
      entityId: null,
      unregistered: false,
      ambiguous: false,
      kind: 'energy',
      name: 'Grid',
      readOnly: true,
      meta: capMeta('power', 'W', true, 'grid'),
      position: flowCaps.length,
    });
  }
  if (flow.solar !== null) {
    flowCaps.push({
      externalId: 'victron:flow:solar',
      deviceExternalId: 'victron:system',
      entityId: null,
      unregistered: false,
      ambiguous: false,
      kind: 'energy',
      name: 'Solar',
      readOnly: true,
      meta: capMeta('power', 'W', true, 'solar'),
      position: flowCaps.length,
    });
  }
  if (flow.battery !== null) {
    flowCaps.push({
      externalId: 'victron:flow:battery',
      deviceExternalId: 'victron:system',
      entityId: null,
      unregistered: false,
      ambiguous: false,
      kind: 'energy',
      name: 'Battery power',
      readOnly: true,
      meta: capMeta('power', 'W', true, 'battery_power'),
      position: flowCaps.length,
    });
  }
  if (flow.soc !== null) {
    flowCaps.push({
      externalId: 'victron:flow:soc',
      deviceExternalId: 'victron:system',
      entityId: null,
      unregistered: false,
      ambiguous: false,
      kind: 'sensor',
      name: 'Battery',
      readOnly: true,
      meta: capMeta('battery', '%', true, 'battery'),
      position: flowCaps.length,
    });
  }
  if (flow.home !== null) {
    flowCaps.push({
      externalId: 'victron:flow:home',
      deviceExternalId: 'victron:system',
      entityId: null,
      unregistered: false,
      ambiguous: false,
      kind: 'energy',
      name: 'Home load',
      readOnly: true,
      meta: capMeta('power', 'W', false, 'home_load'),
      position: flowCaps.length,
    });
  }

  if (flowCaps.length > 0) {
    out.push({
      externalId: 'victron:system',
      deviceExternalId: 'victron:system',
      entityId: null,
      unregistered: false,
      ambiguous: false,
      name: 'Victron energy',
      nameKey: 'victron_energy',
      externalAreaId: null,
      defaultPlacement: 'technical',
      capabilities: flowCaps,
    });
  }

  // Individual GX devices.
  for (const dev of gxDevices) {
    if (dev.missing) continue;
    const devExt = `victron:dev:${dev.service}:${dev.unit}`;
    const caps: DiscoveredCapability[] = [];
    let pos = 0;
    for (const [path, val] of Object.entries(dev.values)) {
      if (val.value === null || val.value === '') continue;
      const isPower = val.unit === 'W' || val.unit === 'kW';
      const label = path.split('/').filter(Boolean).slice(-1)[0] ?? path;
      const pathNameKey = VICTRON_PATH_NAME_KEYS[path] ?? null;
      caps.push({
        externalId: `${devExt}:${path}`,
        deviceExternalId: devExt,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: isPower ? 'energy' : 'sensor',
        name: label.slice(0, 120),
        readOnly: true,
        meta: capMeta(isPower ? 'power' : null, val.unit ?? null, pos < 4, pathNameKey),
        position: pos++,
      });
    }
    if (caps.length === 0) continue;
    const devNameKey = victronDeviceNameKey(dev);
    out.push({
      externalId: devExt,
      deviceExternalId: devExt,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      name: (dev.name || dev.kind || dev.service).slice(0, 120),
      ...(devNameKey ? { nameKey: devNameKey } : {}),
      externalAreaId: null,
      defaultPlacement: 'technical',
      capabilities: caps,
    });
  }

  return out;
}

export class VictronHouseEngine implements HouseEngine {
  readonly kind = 'victron' as const;
  readonly readOnly = true;

  readonly #sources = new Map<string, VictronSourceState>();

  constructor(
    private readonly services: Services,
    private readonly reader: VictronReader = loadVictron,
  ) {}

  async #readFresh(
    sourceId: string,
    connectionId: string,
    force = false,
  ): Promise<VictronSourceState | null> {
    const [row] = await this.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, connectionId));
    if (row?.catalogId !== 'victron' || row.status !== 'active') {
      if (this.#sources.has(sourceId)) this.markDisconnected(sourceId);
      return null;
    }

    let st = this.#sources.get(sourceId);
    if (!st) {
      st = {
        sourceId,
        connectionId: row.id,
        name: row.label,
        lastRead: null,
        lastTriedAt: 0,
        answering: true,
        downSince: null,
      };
      this.#sources.set(sourceId, st);
    } else {
      st.connectionId = row.id;
      st.name = row.label;
    }

    const now = this.services.clock();
    if (!force && now.getTime() - st.lastTriedAt < POLL_TTL_MS && st.lastRead) {
      return st;
    }
    st.lastTriedAt = now.getTime();

    try {
      const read = await this.reader(this.services, row, now);
      st.lastRead = read;
      st.answering = true;
      st.downSince = null;
    } catch {
      st.answering = false;
      st.downSince ??= now;
    }
    return st;
  }

  async refresh(sourceId: string, connectionId: string | null): Promise<void> {
    if (!connectionId) {
      if (this.#sources.has(sourceId)) this.markDisconnected(sourceId);
      return;
    }
    await this.#readFresh(sourceId, connectionId, false);
  }

  /** Marks a Victron source not answering (e.g. connection removed or switched off) while keeping last read stale. */
  markDisconnected(sourceId: string, name?: string, connectionId?: string | null): void {
    const st = this.#sources.get(sourceId);
    if (!st) {
      if (!name) return;
      this.#sources.set(sourceId, {
        sourceId,
        connectionId: connectionId ?? '',
        name,
        lastRead: null,
        lastTriedAt: 0,
        answering: false,
        downSince: this.services.clock(),
      });
      return;
    }
    if (name) st.name = name;
    st.answering = false;
    st.downSince ??= this.services.clock();
  }

  /** Returns all tracked Victron source ids associated with a connection id. */
  sourcesByConnectionId(connectionId: string): string[] {
    const out: string[] = [];
    for (const st of this.#sources.values()) {
      if (st.connectionId === connectionId) out.push(st.sourceId);
    }
    return out;
  }

  async discover(sourceId: string, connectionId: string | null): Promise<EngineDiscovery> {
    const empty: EngineDiscovery = {
      complete: false,
      groups: [],
      rooms: [],
      devices: [],
      people: [],
      temperatureUnit: 'C',
    };
    if (!connectionId) return empty;
    // If already attached, refresh in place; otherwise read without leaving a runtime entry behind on refused setup.
    if (this.#sources.has(sourceId)) {
      const st = await this.#readFresh(sourceId, connectionId, true);
      if (!st?.answering || !st.lastRead) return empty;
      return {
        complete: true,
        groups: [],
        rooms: [],
        devices: mapVictronOverview(st.lastRead),
        people: [],
        temperatureUnit: 'C',
      };
    }
    const [row] = await this.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, connectionId));
    if (row?.catalogId !== 'victron' || row.status !== 'active') return empty;
    try {
      const read = await this.reader(this.services, row, this.services.clock());
      return {
        complete: true,
        groups: [],
        rooms: [],
        devices: mapVictronOverview(read),
        people: [],
        temperatureUnit: 'C',
      };
    } catch {
      return empty;
    }
  }

  health(sourceId: string): EngineHealth | null {
    const st = this.#sources.get(sourceId);
    if (!st) return null;
    return {
      sourceId: st.sourceId,
      engine: 'victron',
      connectionId: st.connectionId,
      name: st.name,
      answering: st.answering,
      downSince: st.downSince,
    };
  }

  gridPower(sourceId: string): HouseSummaryLine['gridPower'] {
    const st = this.#sources.get(sourceId);
    if (!st) return null;
    const grid = st.lastRead?.overview.flow.grid;
    if (grid === null || grid === undefined || !Number.isFinite(grid)) return null;
    const watts = Math.round(grid);
    return {
      watts,
      direction: watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle',
      stale: !st.answering,
    };
  }

  stateOf(sourceId: string, lookup: { externalId: string }): LiveCapabilityReading | null {
    const st = this.#sources.get(sourceId);
    if (!st?.lastRead) return null;
    const stale = !st.answering;
    const lastChanged = st.lastRead.readAt.toISOString();
    const { flow, devices } = st.lastRead.overview;

    if (lookup.externalId === 'victron:flow:grid' && flow.grid !== null) {
      const watts = Math.round(flow.grid);
      return {
        state: {
          available: true,
          stale,
          lastChanged,
          value: watts,
          unit: 'W',
          powerW: watts,
          direction: watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle',
        },
        contextId: null,
      };
    }
    if (lookup.externalId === 'victron:flow:solar' && flow.solar !== null) {
      const watts = Math.round(flow.solar);
      return {
        state: { available: true, stale, lastChanged, value: watts, unit: 'W', powerW: watts },
        contextId: null,
      };
    }
    if (lookup.externalId === 'victron:flow:battery' && flow.battery !== null) {
      const watts = Math.round(flow.battery);
      return {
        state: { available: true, stale, lastChanged, value: watts, unit: 'W', powerW: watts },
        contextId: null,
      };
    }
    if (lookup.externalId === 'victron:flow:soc' && flow.soc !== null) {
      return {
        state: { available: true, stale, lastChanged, value: Math.round(flow.soc), unit: '%' },
        contextId: null,
      };
    }
    if (lookup.externalId === 'victron:flow:home' && flow.home !== null) {
      const watts = Math.round(flow.home);
      return {
        state: { available: true, stale, lastChanged, value: watts, unit: 'W', powerW: watts },
        contextId: null,
      };
    }

    for (const dev of devices) {
      const prefix = `victron:dev:${dev.service}:${dev.unit}:`;
      if (!lookup.externalId.startsWith(prefix)) continue;
      const path = lookup.externalId.slice(prefix.length);
      const val = dev.values[path];
      if (!val) return null;
      return {
        state: {
          available: !dev.missing,
          stale,
          lastChanged,
          value: val.label ?? val.value ?? null,
          unit: val.unit ?? null,
          ...(val.unit === 'W' && typeof val.value === 'number' ? { powerW: Math.round(val.value) } : {}),
        },
        contextId: null,
      };
    }
    return null;
  }

  async act(_req: EngineActionRequest): Promise<EngineActionResult> {
    return {
      outcome: 'failed',
      haContextId: null,
      errorCode: 'read_only',
      detail: null,
    };
  }

  detachSource(sourceId: string): void {
    this.#sources.delete(sourceId);
  }

  close(): void {
    this.#sources.clear();
  }
}
