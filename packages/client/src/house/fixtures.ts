/**
 * Shared Whombat House fixture world matching `docs/design-handoff/house/house.html`: Sam's made-up
 * household (18 rooms in 4 groups, lights with causes, blinds, climates, 4 doors, Technical with HA
 * heat pump + Victron solar & battery, Home Assistant / Victron / Protect sources). Served over the
 * real `api.house.*` REST contract so web fixture mode, Playwright visual checks, and the mobile demo
 * all run interactively against one world without a real Home Assistant.
 */
import type {
  AutomationHouseState,
  HouseCause,
  HouseClimateLimits,
  HouseDeviceClass,
  HouseDeviceDetail,
  HouseDevicePlacement,
  HouseDoorAction,
  HouseDoorKind,
  HouseDoorSummary,
  HouseEngineKind,
  HouseGroup,
  HouseOverview,
  HousePersonMapping,
  HousePreviewResponse,
  HouseRoom,
  HouseRoomDetail,
  HouseRoomSummary,
  HouseSettingsDeviceItem,
  HouseSettingsResponse,
  HouseSourceNotAnswering,
  HouseSourceSummary,
  HouseStatus,
  HouseStatusResponse,
  HouseTempUnit,
  HouseTile,
  HouseTileRef,
  ProjectedHouseCapability,
  ProjectedHouseDevice,
} from '@whombat/core';
import { houseTechnicalGroupName } from '@whombat/core';
import { api, matchPath } from '@whombat/core/contracts';
import { createHouseHistoryFake, type HistoryFakeReading } from '../house-history/fake';
import { createHouseRoomScreensFake } from '../house-room-screens/fake';
import { type HouseFixtureBase, withHouseLaterFixtures } from './fixtures-later';

/** `later`: the seeded house with scenes, People, alerts, a camera still and the alarm (`fixtures-later.ts`). */
export type HouseFixtureKind = 'off' | 'seeded' | 'down' | 'setup' | 'later';

export const HOUSE_FIXTURE_KEY = 'whombat:fixture-house';

export interface HouseFixtureOptions {
  kind?: HouseFixtureKind | undefined;
  /**
   * Made-up history and energy (`house.history`, `house.energy` and the Home Assistant import): off unless asked for,
   * so the reference comparisons keep a box that has recorded nothing yet.
   */
  history?: boolean | undefined;
}

/** Builds an ISO string that formats to `hh:mm` in the current local time zone. */
function localIso(year: number, monthIndex: number, day: number, hour: number, minute: number): string {
  return new Date(year, monthIndex, day, hour, minute, 0, 0).toISOString();
}

const HOUSE_ID = 'hse_fixture_thuis';
const SERVER_START_ID = 'srv_fixture_house';
const HA_CONN_ID = 'con_ha_thuis';
const VICTRON_CONN_ID = 'con_victron_gx';
const PROTECT_CONN_ID = 'con_protect';
const HA_SOURCE_ID = 'hsr_ha_thuis';
const VICTRON_SOURCE_ID = 'hsr_victron_gx';
const LAST_HEARD_ISO = localIso(2026, 11, 3, 18, 31);

interface FixtureLight {
  capId: string;
  deviceId: string;
  name: string;
  on: boolean;
  cause: HouseCause | null;
}

interface FixtureCover {
  capId: string;
  deviceId: string;
  name: string;
  state: 'open' | 'closed' | 'stopped';
}

interface FixtureClimate {
  capId: string;
  deviceId: string;
  target: number;
  mode: string;
  action: string;
}

interface FixtureRoomState {
  id: string;
  groupId: string;
  name: string;
  icon: string;
  position: number;
  temperature: number | null;
  lights: FixtureLight[];
  covers: FixtureCover[];
  climate: FixtureClimate | null;
  extraStatus?: HouseStatus | null;
  extraReadings?: ProjectedHouseCapability[];
}

interface FixtureDoorState {
  deviceId: string;
  capId: string;
  name: string;
  doorKind: HouseDoorKind;
  open: boolean | null;
  locked: boolean | null;
  needsCode: boolean;
  roomId: string | null;
  roomName: string | null;
}

interface FixtureTechDeviceState {
  deviceId: string;
  name: string;
  engine: HouseEngineKind;
  sourceId: string;
  status: HouseStatus;
  readings: {
    capId: string;
    name: string;
    value: number | string;
    unit: string | null;
    deviceClass: string | null;
  }[];
  extraReadings: {
    capId: string;
    name: string;
    value: number | string;
    unit: string | null;
    deviceClass: string | null;
  }[];
  /** The owner's settings under More detail: a choice or a number (`set_value`). */
  settings?: FixtureSetting[];
}

type FixtureSetting =
  | { capId: string; name: string; kind: 'select'; options: string[]; value: string }
  | {
      capId: string;
      name: string;
      kind: 'number';
      value: number;
      min: number;
      max: number;
      step: number;
      unit: string | null;
    };

interface FixtureExtraDevice {
  id: string;
  name: string;
  placement: HouseDevicePlacement;
  roomId: string | null;
  deviceClass: HouseDeviceClass;
  ownerSetClass: boolean;
  needsClass: boolean;
  hidden: boolean;
  gone: boolean;
  missingSince: string | null;
  primaryKinds: ('switch' | 'button' | 'cover' | 'light' | 'sensor')[];
  pairedContactId: string | null;
}

function makeCause(
  kind: HouseCause['kind'],
  hour: number,
  minute: number,
  opts?: { olderThanDay?: boolean; byName?: string; automationName?: string },
): HouseCause {
  // 2026-12-01 is Tuesday (matching "On since Tuesday 17:48").
  const day = opts?.olderThanDay ? 1 : 3;
  return {
    kind,
    since: localIso(2026, 11, day, hour, minute),
    olderThanDay: Boolean(opts?.olderThanDay),
    byName: opts?.byName ?? null,
    automationName: opts?.automationName ?? null,
    actionId: null,
  };
}

interface SeedRoomDef {
  slug: string;
  name: string;
  group: 'ruimtes' | 'kids' | 'kantoren' | 'buiten';
  icon: string;
  temp: number | null;
  lights: [string, boolean, HouseCause | null][];
  covers?: string[];
  climate?: number;
  extraStatus?: HouseStatus;
  extraReadings?: ProjectedHouseCapability[];
}

function buildInitialRooms(): FixtureRoomState[] {
  const sunset = makeCause('automation', 17, 48, { automationName: 'Lights on at sunset' });
  const anna = makeCause('ha_user', 18, 20, { byName: 'Anna' });
  const maraCause = makeCause('ha_user', 16, 5, { byName: 'Mara' });
  const samCause = makeCause('ha_user', 8, 12, { byName: 'Sam' });
  const tue = makeCause('unknown', 17, 48, { olderThanDay: true });

  const defs: SeedRoomDef[] = [
    {
      slug: 'keuken',
      name: 'Keuken',
      group: 'ruimtes',
      icon: 'chef',
      temp: 21.4,
      lights: [
        ['Spots', true, sunset],
        ['Kookeiland', true, sunset],
        ['Plint', false, null],
      ],
    },
    {
      slug: 'woonkamer',
      name: 'Woonkamer',
      group: 'ruimtes',
      icon: 'sofa',
      temp: 21.9,
      lights: [
        ['Hanglamp', true, sunset],
        ['Leeslamp', false, null],
        ['Wandlampen', true, anna],
      ],
      covers: ['Gordijnen'],
    },
    {
      slug: 'entree',
      name: 'Entree / Hal',
      group: 'ruimtes',
      icon: 'door',
      temp: 19.8,
      lights: [
        ['Plafond', false, null],
        ['Trap', true, sunset],
      ],
    },
    {
      slug: 'bijkeuken',
      name: 'Bijkeuken',
      group: 'ruimtes',
      icon: 'drop',
      temp: 18.9,
      lights: [['Plafond', false, null]],
      extraReadings: [
        {
          id: 'hcp_bijkeuken_freezer',
          kind: 'sensor',
          name: 'Freezer',
          available: true,
          readOnly: true,
          canAct: false,
          meta: { deviceClass: 'temperature', unit: '°C', min: null, max: null, step: null, matter: true },
          state: { available: true, stale: false, lastChanged: null, temperature: -8, value: -8, unit: '°C' },
        },
      ],
    },
    {
      slug: 'tvkamer',
      name: 'Tv-kamer',
      group: 'ruimtes',
      icon: 'film',
      temp: 20.2,
      lights: [
        ['Spots', false, null],
        ['Leeslamp', false, null],
      ],
    },
    {
      slug: 'zolder',
      name: 'Zolder',
      group: 'ruimtes',
      icon: 'desk',
      temp: 18.4,
      lights: [['Plafond', false, null]],
    },
    {
      slug: 'slaapkamer',
      name: 'Slaapkamer',
      group: 'ruimtes',
      icon: 'bed',
      temp: 19.6,
      lights: [
        ['Leeslampen', false, null],
        ['Plafond', false, null],
      ],
      covers: ['Rolluik'],
    },
    {
      slug: 'mara',
      name: 'Mara',
      group: 'kids',
      icon: 'bed',
      temp: 20.6,
      lights: [
        ['Hanglamp', false, null],
        ['Plafondspots', false, null],
        ['Ledstrip', true, maraCause],
        ['Bureau', true, maraCause],
        ['Zolder', false, null],
      ],
      covers: ['Raam', 'Dakraam'],
      climate: 20.5,
    },
    {
      slug: 'tijn',
      name: 'Tijn',
      group: 'kids',
      icon: 'bed',
      temp: 20.3,
      lights: [
        ['Hanglamp', false, null],
        ['Ledstrip', false, null],
        ['Bureau', false, null],
      ],
      covers: ['Raam'],
      climate: 20.0,
    },
    {
      slug: 'kidsbad',
      name: 'Kids badkamer',
      group: 'kids',
      icon: 'bath',
      temp: 22.0,
      lights: [
        ['Spiegel', false, null],
        ['Plafond', false, null],
      ],
    },
    {
      slug: 'chill',
      name: 'Chillruimte',
      group: 'kids',
      icon: 'game',
      temp: 19.9,
      lights: [
        ['Spots', false, null],
        ['Ledstrip', false, null],
      ],
    },
    {
      slug: 'kanna',
      name: 'Kantoor Anna',
      group: 'kantoren',
      icon: 'desk',
      temp: 20.8,
      lights: [
        ['Plafondspots', false, null],
        ['Hanglamp', false, null],
      ],
      covers: ['Dakraam Oost', 'Dakraam West', 'Zonwering terras'],
      climate: 20.5,
    },
    {
      slug: 'ksam',
      name: 'Kantoor Sam',
      group: 'kantoren',
      icon: 'desk',
      temp: 21.2,
      lights: [
        ['Plafondspots', true, samCause],
        ['Bureau', true, samCause],
        ['Wallwashers', false, null],
      ],
      covers: ['Dakraam'],
      climate: 21.0,
    },
    {
      slug: 'tuinhuis',
      name: 'Tuinhuis',
      group: 'buiten',
      icon: 'tree',
      temp: 9.4,
      lights: [['Plafond', false, null]],
    },
    {
      slug: 'buiten',
      name: 'Buiten',
      group: 'buiten',
      icon: 'tree',
      temp: 4.1,
      lights: [
        ['Gevel', true, tue],
        ['Tuinpad', true, sunset],
        ['Oprit', false, null],
      ],
    },
    {
      slug: 'garage',
      name: 'Garage',
      group: 'buiten',
      icon: 'car',
      temp: 8.1,
      lights: [['Plafond', false, null]],
    },
    {
      slug: 'laadpaal',
      name: 'Laadpaal',
      group: 'buiten',
      icon: 'car',
      temp: null,
      lights: [],
      extraStatus: { kind: 'text', text: 'Charging', powerW: 7400 },
      extraReadings: [
        {
          id: 'hcp_laadpaal_power',
          kind: 'energy',
          name: 'Charging',
          available: true,
          readOnly: true,
          canAct: false,
          meta: { deviceClass: 'power', unit: 'kW', min: null, max: null, step: null, matter: true },
          state: {
            available: true,
            stale: false,
            lastChanged: localIso(2026, 11, 3, 17, 30),
            powerW: 7400,
            energyKwh: 9.6,
            value: '7.4 kW',
            unit: 'kW',
          },
        },
      ],
    },
    {
      slug: 'irrigatie',
      name: 'Irrigatie',
      group: 'buiten',
      icon: 'drop',
      temp: null,
      lights: [],
      extraStatus: { kind: 'off', since: localIso(2026, 11, 3, 6, 35) },
      extraReadings: [
        {
          id: 'hcp_irrigatie_valve',
          kind: 'valve',
          name: 'Watering',
          available: true,
          readOnly: true,
          canAct: false,
          meta: { deviceClass: 'water', unit: null, min: null, max: null, step: null, matter: true },
          state: {
            available: true,
            stale: false,
            lastChanged: localIso(2026, 11, 3, 6, 35),
            on: false,
            value: '4 zones',
          },
        },
      ],
    },
  ];

  const groupIdOf = {
    ruimtes: 'hgp_ruimtes',
    kids: 'hgp_kids',
    kantoren: 'hgp_kantoren',
    buiten: 'hgp_buiten',
  } as const;

  return defs.map((def, position) => ({
    id: `hrm_${def.slug}`,
    groupId: groupIdOf[def.group],
    name: def.name,
    icon: def.icon,
    position,
    temperature: def.temp,
    lights: def.lights.map(([name, on, cause], i) => ({
      capId: `hcp_${def.slug}_l${i}`,
      deviceId: `hdv_${def.slug}_l${i}`,
      name,
      on,
      cause,
    })),
    covers: (def.covers ?? []).map((name, i) => ({
      capId: `hcp_${def.slug}_c${i}`,
      deviceId: `hdv_${def.slug}_c${i}`,
      name,
      state: 'open' as const,
    })),
    climate:
      def.climate !== undefined
        ? {
            capId: `hcp_${def.slug}_clim`,
            deviceId: `hdv_${def.slug}_clim`,
            target: def.climate,
            mode: 'heat',
            action: 'heating',
          }
        : null,
    extraStatus: def.extraStatus ?? null,
    extraReadings: def.extraReadings ?? [],
  }));
}

function buildInitialGroups(): HouseGroup[] {
  return [
    { id: 'hgp_ruimtes', name: 'Ruimtes', kind: 'rooms', position: 0, externalFloorId: 'fl_ruimtes' },
    { id: 'hgp_kids', name: 'Kids', kind: 'rooms', position: 1, externalFloorId: 'fl_kids' },
    { id: 'hgp_kantoren', name: 'Kantoren', kind: 'rooms', position: 2, externalFloorId: 'fl_kantoren' },
    { id: 'hgp_buiten', name: 'Buiten & overig', kind: 'rooms', position: 3, externalFloorId: 'fl_buiten' },
    // The house's own name for its Technical group, which the Technical tile carries, as the reference's does.
    { id: 'hgp_technical', name: 'Verwarming', kind: 'technical', position: 4, externalFloorId: null },
    { id: 'hgp_unplaced', name: 'Unplaced', kind: 'unplaced', position: 5, externalFloorId: null },
  ];
}

function buildInitialDoors(): FixtureDoorState[] {
  return [
    {
      deviceId: 'hdv_door_poort',
      capId: 'hcp_door_poort',
      name: 'Poort',
      doorKind: 'pulse',
      open: false,
      locked: null,
      needsCode: false,
      roomId: 'hrm_buiten',
      roomName: 'Buiten',
    },
    {
      deviceId: 'hdv_door_garagedeur',
      capId: 'hcp_door_garagedeur',
      name: 'Garagedeur',
      doorKind: 'cover',
      open: false,
      locked: null,
      needsCode: false,
      roomId: 'hrm_garage',
      roomName: 'Garage',
    },
    {
      deviceId: 'hdv_door_achterdeur',
      capId: 'hcp_door_achterdeur',
      name: 'Achterdeur',
      doorKind: 'lock',
      open: null,
      locked: true,
      needsCode: false,
      roomId: 'hrm_bijkeuken',
      roomName: 'Bijkeuken',
    },
    {
      deviceId: 'hdv_door_voordeur',
      capId: 'hcp_door_voordeur',
      name: 'Voordeur',
      doorKind: 'lock',
      open: null,
      locked: true,
      needsCode: true,
      roomId: 'hrm_entree',
      roomName: 'Entree / Hal',
    },
  ];
}

/** A setting as the box projects it for the owner: a capability carrying its domain, options or range. */
function settingCapOf(setting: FixtureSetting, stale: boolean): ProjectedHouseCapability {
  const base = {
    id: setting.capId,
    kind: 'button' as const,
    name: setting.name,
    available: !stale,
    readOnly: false,
    canAct: !stale,
  };
  if (setting.kind === 'select') {
    return {
      ...base,
      meta: {
        deviceClass: null,
        unit: null,
        min: null,
        max: null,
        step: null,
        haDomain: 'select',
        options: setting.options,
        matter: false,
      },
      state: { available: !stale, stale, lastChanged: null, value: setting.value },
    };
  }
  return {
    ...base,
    meta: {
      deviceClass: null,
      unit: setting.unit,
      min: setting.min,
      max: setting.max,
      step: setting.step,
      haDomain: 'number',
      matter: false,
    },
    state: { available: !stale, stale, lastChanged: null, value: setting.value, unit: setting.unit },
  };
}

function buildInitialTechnical(): FixtureTechDeviceState[] {
  return [
    {
      deviceId: 'hdv_tech_heatpump',
      name: 'Warmtepomp',
      engine: 'homeassistant',
      sourceId: HA_SOURCE_ID,
      status: { kind: 'text', text: 'Heating', powerW: 3100 },
      readings: [
        { capId: 'hcp_hp_mode', name: 'Mode', value: 'Heating', unit: null, deviceClass: null },
        { capId: 'hcp_hp_power', name: 'Power', value: 3.1, unit: 'kW', deviceClass: 'power' },
      ],
      extraReadings: [
        {
          capId: 'hcp_hp_supply',
          name: 'Supply temperature',
          value: 34.2,
          unit: '°C',
          deviceClass: 'temperature',
        },
        {
          capId: 'hcp_hp_return',
          name: 'Return temperature',
          value: 29.8,
          unit: '°C',
          deviceClass: 'temperature',
        },
        { capId: 'hcp_hp_brine_in', name: 'Brine in', value: 6.4, unit: '°C', deviceClass: 'temperature' },
        { capId: 'hcp_hp_brine_out', name: 'Brine out', value: 3.1, unit: '°C', deviceClass: 'temperature' },
        { capId: 'hcp_hp_cop', name: 'COP today', value: 4.3, unit: null, deviceClass: null },
      ],
      settings: [
        {
          capId: 'hcp_hp_hotwater',
          name: 'Hot water target',
          kind: 'number',
          value: 50,
          min: 40,
          max: 60,
          step: 1,
          unit: '°C',
        },
      ],
    },
    {
      deviceId: 'hdv_tech_floor',
      name: 'Vloerverwarming',
      engine: 'homeassistant',
      sourceId: HA_SOURCE_ID,
      status: { kind: 'text', text: '34° supply · 8 zones open' },
      readings: [
        { capId: 'hcp_fl_supply', name: 'Supply', value: 34, unit: '°C', deviceClass: 'temperature' },
        { capId: 'hcp_fl_zones', name: 'Zones open', value: 8, unit: null, deviceClass: null },
      ],
      extraReadings: [
        { capId: 'hcp_fl_pump', name: 'Circulation pump', value: 'Running', unit: null, deviceClass: null },
      ],
    },
    {
      deviceId: 'hdv_tech_vent',
      name: 'Ventilatie',
      engine: 'homeassistant',
      sourceId: HA_SOURCE_ID,
      status: { kind: 'text', text: 'Normal · 180 m³/h' },
      readings: [{ capId: 'hcp_vent_flow', name: 'Airflow', value: 180, unit: 'm³/h', deviceClass: null }],
      extraReadings: [
        { capId: 'hcp_vent_filter', name: 'Filter remaining', value: 78, unit: '%', deviceClass: null },
      ],
      settings: [
        {
          capId: 'hcp_vent_level',
          name: 'Ventilation level',
          kind: 'select',
          options: ['Away', 'Low', 'Normal', 'Boost'],
          value: 'Normal',
        },
      ],
    },
    {
      deviceId: 'hdv_tech_solar',
      name: 'Zonnepanelen',
      engine: 'victron',
      sourceId: VICTRON_SOURCE_ID,
      status: { kind: 'text', text: '0.2 kW now · 9.4 kWh today' },
      readings: [
        { capId: 'hcp_sol_now', name: 'Solar power', value: 0.4, unit: 'kW', deviceClass: 'power' },
        { capId: 'hcp_sol_day', name: 'Today’s yield', value: 9.4, unit: 'kWh', deviceClass: 'energy' },
      ],
      extraReadings: [
        { capId: 'hcp_sol_v', name: 'Solar voltage', value: 342, unit: 'V', deviceClass: 'voltage' },
      ],
    },
    {
      deviceId: 'hdv_tech_battery',
      name: 'Thuisbatterij',
      engine: 'victron',
      sourceId: VICTRON_SOURCE_ID,
      status: { kind: 'text', text: '64% · charging' },
      readings: [
        { capId: 'hcp_bat_soc', name: 'Battery level', value: 78, unit: '%', deviceClass: 'battery' },
        { capId: 'hcp_bat_state', name: 'State', value: 'Charging', unit: null, deviceClass: null },
      ],
      extraReadings: [
        { capId: 'hcp_bat_v', name: 'DC voltage', value: 53.2, unit: 'V', deviceClass: 'voltage' },
      ],
    },
  ];
}

function buildInitialExtraDevices(): FixtureExtraDevice[] {
  return [
    {
      id: 'hdv_unplaced_1',
      name: 'Shelly Plug Werkbank',
      placement: 'unplaced',
      roomId: null,
      deviceClass: 'everyday',
      ownerSetClass: false,
      needsClass: false,
      hidden: false,
      gone: false,
      missingSince: null,
      primaryKinds: ['switch'],
      pairedContactId: null,
    },
    {
      id: 'hdv_unplaced_2',
      name: 'Temp Sensor Kruipruimte',
      placement: 'unplaced',
      roomId: null,
      deviceClass: 'everyday',
      ownerSetClass: false,
      needsClass: false,
      hidden: false,
      gone: false,
      missingSince: null,
      primaryKinds: ['sensor'],
      pairedContactId: null,
    },
    {
      id: 'hdv_unplaced_3',
      name: 'Hue Dimmer Reserve',
      placement: 'unplaced',
      roomId: null,
      deviceClass: 'everyday',
      ownerSetClass: false,
      needsClass: false,
      hidden: false,
      gone: false,
      missingSince: null,
      primaryKinds: ['button'],
      pairedContactId: null,
    },
    {
      id: 'hdv_mark_1',
      name: 'Pomp vijver',
      placement: 'room',
      roomId: 'hrm_tuinhuis',
      deviceClass: 'owner',
      ownerSetClass: false,
      needsClass: true,
      hidden: false,
      gone: false,
      missingSince: null,
      primaryKinds: ['switch'],
      pairedContactId: null,
    },
    {
      id: 'hdv_mark_2',
      name: 'Kerstverlichting',
      placement: 'room',
      roomId: 'hrm_buiten',
      deviceClass: 'owner',
      ownerSetClass: false,
      needsClass: true,
      hidden: false,
      gone: false,
      missingSince: null,
      primaryKinds: ['switch'],
      pairedContactId: null,
    },
    {
      id: 'hdv_gone_1',
      name: 'Oude stekker schuur',
      placement: 'room',
      roomId: 'hrm_tuinhuis',
      deviceClass: 'everyday',
      ownerSetClass: true,
      needsClass: false,
      hidden: false,
      gone: true,
      missingSince: localIso(2026, 10, 24, 9, 0),
      primaryKinds: ['switch'],
      pairedContactId: null,
    },
  ];
}

function buildInitialPeople(): HousePersonMapping[] {
  return [
    {
      id: 'hpm_sam',
      sourceId: HA_SOURCE_ID,
      haUserId: 'ha_usr_sam',
      haPersonEntityId: 'person.sam',
      haName: 'Sam',
      principalId: 'prn_sam',
      confirmed: true,
    },
    {
      id: 'hpm_anna',
      sourceId: HA_SOURCE_ID,
      haUserId: 'ha_usr_anna',
      haPersonEntityId: 'person.anna',
      haName: 'Anna',
      principalId: 'prn_anna',
      confirmed: true,
    },
    {
      id: 'hpm_mara',
      sourceId: HA_SOURCE_ID,
      haUserId: 'ha_usr_mara',
      haPersonEntityId: 'person.mara',
      haName: 'Mara',
      principalId: 'prn_mara',
      confirmed: true,
    },
    {
      id: 'hpm_tijn',
      sourceId: HA_SOURCE_ID,
      haUserId: 'ha_usr_tijn',
      haPersonEntityId: 'person.tijn',
      haName: 'Tijn',
      principalId: 'prn_tijn',
      confirmed: true,
    },
  ];
}

function doorActionsFor(door: FixtureDoorState, stale: boolean): HouseDoorAction[] {
  if (stale || door.needsCode) return [];
  if (door.doorKind === 'pulse') return [{ kind: 'open', asksFirst: true }];
  if (door.doorKind === 'cover') {
    return door.open ? [{ kind: 'close', asksFirst: false }] : [{ kind: 'open', asksFirst: true }];
  }
  if (door.doorKind === 'lock') {
    return door.locked ? [{ kind: 'unlock', asksFirst: true }] : [{ kind: 'lock', asksFirst: false }];
  }
  return [];
}

/** How long the demo world's house takes to answer for a house automation switched on or off. */
export const FIXTURE_HOUSE_ANSWERS_AFTER_MS = 5_000;

/**
 * A house automation switched on or off, as the server records it (`automations-state.ts`): one the house runs shows
 * “Turning off…” until the house stopped it, and a switched-on one waits for the house to take its new revision.
 */
export function fixtureHouseAutomationSwitched(
  house: AutomationHouseState,
  on: boolean,
  now: Date,
): AutomationHouseState {
  const revision = house.revision + 1;
  if (!on)
    return house.owner === 'house'
      ? { ...house, state: 'turning_off', revision, pendingSince: now.toISOString() }
      : { ...house, owner: null, state: 'off', revision, pendingSince: null };
  const target = house.targetRunner;
  return {
    ...house,
    owner: target,
    state: target === 'house' ? 'running_in_house' : 'running_in_server',
    revision,
    pendingSince: null,
  };
}

/** What the demo world's house answered by `now` for an automation changed at `changedAt`: it took the change. */
export function fixtureHouseAutomationSettled(
  house: AutomationHouseState,
  changedAt: number,
  now: number,
): AutomationHouseState {
  if (now - changedAt < FIXTURE_HOUSE_ANSWERS_AFTER_MS) return house;
  if (house.state === 'turning_off')
    return { ...house, owner: null, state: 'off', houseAckRevision: house.revision, pendingSince: null };
  if (house.state === 'running_in_house' && (house.houseAckRevision ?? 0) < house.revision)
    return { ...house, houseAckRevision: house.revision };
  return house;
}

/** Which of House settings' device lists an item is in, as the server decides it (`settings-lists.ts`). */
function inFixtureList(item: HouseSettingsDeviceItem, filter: string): boolean {
  const shown = !item.gone && !item.hidden;
  switch (filter) {
    case 'to_place':
      return item.placement === 'unplaced';
    case 'to_mark':
      return item.needsClass;
    case 'gone':
      return item.gone;
    case 'doors':
      return shown && item.placement !== 'unplaced' && item.door === true;
    case 'door_choices':
      return shown && item.placement !== 'unplaced' && item.door !== true && item.doorChoice === true;
    case 'technical':
      return shown && item.placement === 'technical';
    case 'technical_choices':
      return shown && item.placement !== 'technical' && item.door !== true;
    default:
      return true;
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function errJson(status: number, code: string, message: string, details?: Record<string, unknown>): Response {
  return json({ error: { code, message, ...(details ? { details } : {}) } }, status);
}

/** Creates an in-memory interactive House world serving all `api.house.*` endpoints. */
export function createHouseFixtureWorld(options: HouseFixtureOptions = {}): HouseFixtureBase {
  if (options.kind === 'later')
    return withHouseLaterFixtures(createHouseFixtureWorld({ ...options, kind: 'seeded' }));
  const kind: HouseFixtureKind = options.kind ?? 'off';
  let exists = kind === 'seeded' || kind === 'down';
  let haAnswering = kind !== 'down';
  let houseName = 'House';
  let revision = 1;
  let liveVersion = 1;
  let temperatureUnit: HouseTempUnit = 'C';
  let climateLimits: HouseClimateLimits | null = { minTemp: 16, maxTemp: 23, unit: 'C' };
  let insideSensorIds = ['hcp_woonkamer_temp', 'hcp_keuken_temp'];
  let groups = buildInitialGroups();
  let rooms = buildInitialRooms();
  const doors = buildInitialDoors();
  const technical = buildInitialTechnical();
  const extraDevices = buildInitialExtraDevices();
  // House settings' Doors and gates and Technical: doors the owner marked everyday, Technical devices taken out.
  const unmarkedDoors = new Set<string>();
  const takenOutOfTechnical = new Set<string>();
  // Technical's order, as the owner sets it: lowest first, as listed at the start.
  const technicalPosition = new Map(technical.map((td, i) => [td.deviceId, i]));
  const technicalInOrder = () =>
    [...technical].sort(
      (a, b) => (technicalPosition.get(a.deviceId) ?? 0) - (technicalPosition.get(b.deviceId) ?? 0),
    );
  const shownDoors = () => doors.filter((d) => !unmarkedDoors.has(d.deviceId));
  const shownTechnical = () => technicalInOrder().filter((td) => !takenOutOfTechnical.has(td.deviceId));
  const peopleMapping = buildInitialPeople();
  // Room screens (session ops): the reference's Keuken screen with the driveway still, following the rooms.
  const roomScreens = createHouseRoomScreensFake({
    seeded: kind === 'seeded' || kind === 'down',
    houseId: HOUSE_ID,
    rooms: () => rooms.map((r) => ({ id: r.id, name: r.name })),
    cameras: [{ deviceId: 'hdv_cam_oprit', name: 'Driveway', roomId: 'hrm_buiten', roomName: 'Buiten' }],
  });
  let forYouRefs: HouseTileRef[] = [
    { kind: 'room', roomId: 'hrm_ksam' },
    { kind: 'technical' },
    { kind: 'room', roomId: 'hrm_laadpaal' },
    { kind: 'room', roomId: 'hrm_bijkeuken' },
    { kind: 'door', deviceId: 'hdv_door_poort', capabilityId: 'hcp_door_poort' },
  ];

  const sourcesNotAnswering = (): HouseSourceNotAnswering[] =>
    haAnswering
      ? []
      : [
          {
            sourceId: HA_SOURCE_ID,
            engine: 'homeassistant',
            connectionId: HA_CONN_ID,
            name: 'Home Assistant',
            since: LAST_HEARD_ISO,
          },
        ];

  const roomSummaryOf = (r: FixtureRoomState): HouseRoomSummary => {
    const lightsOn = r.lights.filter((l) => l.on).length;
    return {
      id: r.id,
      groupId: r.groupId,
      name: r.name,
      icon: r.icon,
      position: r.position,
      lightsOn,
      lightsTotal: r.lights.length,
      temperature: r.temperature,
      tempUnit: r.temperature !== null ? temperatureUnit : null,
      humidity: null,
      status: r.extraStatus ?? null,
      deviceCount: r.lights.length + r.covers.length + (r.climate ? 1 : 0) + (r.extraReadings?.length ?? 0),
      stale: !haAnswering,
    };
  };

  const doorSummaryOf = (d: FixtureDoorState): HouseDoorSummary => {
    const stale = !haAnswering;
    return {
      deviceId: d.deviceId,
      capabilityId: d.capId,
      roomId: d.roomId,
      roomName: d.roomName,
      name: d.name,
      doorKind: d.doorKind,
      open: d.open,
      locked: d.locked,
      alarmState: null,
      needsCode: d.needsCode,
      available: true,
      stale,
      canAct: !stale && !d.needsCode,
      actions: doorActionsFor(d, stale),
    };
  };

  const buildTile = (ref: HouseTileRef): HouseTile | null => {
    if (ref.kind === 'room') {
      const r = rooms.find((x) => x.id === ref.roomId);
      if (!r) return null;
      const s = roomSummaryOf(r);
      return {
        kind: 'room',
        roomId: s.id,
        name: s.name,
        icon: s.icon,
        lightsOn: s.lightsOn,
        lightsTotal: s.lightsTotal,
        temperature: s.temperature,
        tempUnit: s.tempUnit,
        status: s.status ?? null,
        stale: s.stale,
      };
    }
    if (ref.kind === 'technical') {
      return {
        kind: 'technical',
        deviceCount: shownTechnical().length,
        gridPowerW: 1200,
        gridDirection: 'import',
        statuses: [
          {
            deviceId: 'hdv_tech_solar',
            name: 'Solar',
            nameKey: 'solar',
            status: { kind: 'power', powerW: 400 },
          },
          {
            deviceId: 'hdv_tech_battery',
            name: 'Battery',
            nameKey: 'battery',
            status: { kind: 'reading', value: 78, unit: '%' },
          },
        ],
        // As the server does: the heat pump comes from Home Assistant, so the tile dims while it doesn't answer.
        stale: !haAnswering,
      };
    }
    if (ref.kind === 'door') {
      const d = shownDoors().find((x) => x.deviceId === ref.deviceId && x.capId === ref.capabilityId);
      if (!d) return null;
      const ds = doorSummaryOf(d);
      return {
        kind: 'door',
        deviceId: ds.deviceId,
        capabilityId: ds.capabilityId,
        name: ds.name,
        doorKind: ds.doorKind,
        open: ds.open,
        locked: ds.locked,
        available: ds.available,
        stale: ds.stale,
        canAct: ds.canAct,
        actions: ds.actions,
      };
    }
    if (ref.kind === 'device') {
      for (const r of rooms) {
        const l = r.lights.find((x) => x.deviceId === ref.deviceId);
        if (l) {
          return {
            kind: 'device',
            deviceId: l.deviceId,
            roomId: r.id,
            roomName: r.name,
            name: l.name,
            capabilityId: l.capId,
            capabilityKind: 'light',
            on: l.on,
            available: haAnswering,
            stale: !haAnswering,
            canAct: haAnswering,
            status: l.on ? { kind: 'on' } : { kind: 'off' },
          };
        }
      }
    }
    return null;
  };

  const buildOverview = (): HouseOverview => {
    const lightsOn = rooms.reduce((sum, r) => sum + r.lights.filter((l) => l.on).length, 0);
    const lightsTotal = rooms.reduce((sum, r) => sum + r.lights.length, 0);
    const roomGroups = groups
      .filter((g) => g.kind === 'rooms')
      .sort((a, b) => a.position - b.position)
      .map((g) => ({
        id: g.id,
        name: g.name,
        position: g.position,
        rooms: rooms
          .filter((r) => r.groupId === g.id)
          .sort((a, b) => a.position - b.position)
          .map(roomSummaryOf),
      }));

    return {
      houseId: HOUSE_ID,
      name: houseName,
      revision,
      liveVersion,
      serverStartId: SERVER_START_ID,
      temperatureUnit,
      summary: {
        lightsOn,
        lightsTotal,
        insideTemp: { value: 21.4, unit: temperatureUnit, stale: !haAnswering },
        outsideWeather: {
          temp: 4,
          unit: temperatureUnit,
          condition: 'cloudy',
          source: 'whombat',
          windBft: 3,
        },
        gridPower: { watts: 1200, direction: 'import', stale: false },
        needsLookCount: null,
      },
      forYou: forYouRefs.map(buildTile).filter((t): t is HouseTile => t !== null),
      groups: roomGroups,
      doors: shownDoors().map(doorSummaryOf),
      technicalGroupName: houseTechnicalGroupName(groups),
      technical: shownTechnical().map((td) => {
        const stale = td.engine === 'homeassistant' && !haAnswering;
        return {
          deviceId: td.deviceId,
          name: td.name,
          engine: td.engine,
          available: !stale,
          stale,
          status: td.status,
          readings: td.readings.map((r) => ({
            capabilityId: r.capId,
            kind: 'sensor' as const,
            name: r.name,
            deviceClass: r.deviceClass,
            value: r.value,
            unit: r.unit,
            available: !stale,
            stale,
          })),
          extraReadingCount: td.extraReadings.length + (td.settings?.length ?? 0),
        };
      }),
      sourcesNotAnswering: sourcesNotAnswering(),
    };
  };

  const buildRoomDetail = (roomId: string): HouseRoomDetail | null => {
    const r = rooms.find((x) => x.id === roomId);
    if (!r) return null;
    const stale = !haAnswering;
    const devices: ProjectedHouseDevice[] = [];
    for (const l of r.lights) {
      devices.push({
        id: l.deviceId,
        placement: 'room',
        roomId: r.id,
        name: l.name,
        deviceClass: 'everyday',
        available: !stale,
        stale,
        extraReadingCount: 0,
        capabilities: [
          {
            id: l.capId,
            kind: 'light',
            name: l.name,
            available: !stale,
            readOnly: false,
            canAct: !stale,
            meta: {
              deviceClass: null,
              unit: null,
              min: null,
              max: null,
              step: null,
              supportsBrightness: true,
              matter: true,
            },
            state: {
              available: !stale,
              stale,
              lastChanged: l.cause?.since ?? null,
              on: l.on,
              brightness: l.on ? 80 : 0,
              cause: l.on ? l.cause : null,
            },
          },
        ],
      });
    }
    for (const c of r.covers) {
      devices.push({
        id: c.deviceId,
        placement: 'room',
        roomId: r.id,
        name: c.name,
        deviceClass: 'everyday',
        available: !stale,
        stale,
        extraReadingCount: 0,
        capabilities: [
          {
            id: c.capId,
            kind: 'cover',
            name: c.name,
            available: !stale,
            readOnly: false,
            canAct: !stale,
            meta: {
              deviceClass: 'blind',
              unit: null,
              min: null,
              max: null,
              step: null,
              supportsStop: true,
              matter: true,
            },
            state: {
              available: !stale,
              stale,
              lastChanged: null,
              coverState: c.state,
              position: c.state === 'closed' ? 0 : 100,
            },
          },
        ],
      });
    }
    if (r.climate) {
      devices.push({
        id: r.climate.deviceId,
        placement: 'room',
        roomId: r.id,
        name: 'Floor heating',
        deviceClass: 'everyday',
        available: !stale,
        stale,
        extraReadingCount: 0,
        capabilities: [
          {
            id: r.climate.capId,
            kind: 'climate',
            name: 'Floor heating',
            available: !stale,
            readOnly: false,
            canAct: !stale,
            canActMode: !stale,
            climateLimits: { minTemp: 5, maxTemp: 30, unit: temperatureUnit },
            meta: {
              deviceClass: null,
              unit: temperatureUnit === 'F' ? '°F' : '°C',
              min: 5,
              max: 30,
              step: 0.5,
              hvacModes: ['heat', 'auto', 'off'],
              matter: true,
            },
            state: {
              available: !stale,
              stale,
              lastChanged: null,
              temperature: r.temperature,
              targetTemp: r.climate.target,
              hvacMode: r.climate.mode,
              hvacAction: r.climate.action,
            },
          },
        ],
      });
    }
    if (r.extraReadings?.length) {
      for (const cap of r.extraReadings) {
        devices.push({
          id: `hdv_${r.id}_extra_${cap.id}`,
          placement: 'room',
          roomId: r.id,
          name: cap.name,
          deviceClass: 'everyday',
          available: !stale,
          stale,
          extraReadingCount: 0,
          capabilities: [{ ...cap, available: !stale, state: { ...cap.state, available: !stale, stale } }],
        });
      }
    }
    return {
      houseId: HOUSE_ID,
      liveVersion,
      serverStartId: SERVER_START_ID,
      room: roomSummaryOf(r),
      devices,
      totalDevices: devices.length,
      nextCursor: null,
      sourcesNotAnswering: sourcesNotAnswering(),
    };
  };

  const buildDeviceDetail = (deviceId: string): HouseDeviceDetail | null => {
    const td = technical.find((x) => x.deviceId === deviceId);
    if (td) {
      const stale = td.engine === 'homeassistant' && !haAnswering;
      const allReadings: ProjectedHouseCapability[] = [...td.readings, ...td.extraReadings].map((r) => ({
        id: r.capId,
        kind: 'sensor',
        name: r.name,
        available: !stale,
        readOnly: true,
        canAct: false,
        meta: {
          deviceClass: r.deviceClass,
          unit: r.unit,
          min: null,
          max: null,
          step: null,
          matter: true,
          // Bridged from Home Assistant, as the box marks every capability it maps from there.
          ...(td.engine === 'homeassistant' ? { haDomain: 'sensor' } : {}),
        },
        state: { available: !stale, stale, lastChanged: null, value: r.value, unit: r.unit },
      }));
      // The owner's settings come after the readings, as the box puts what isn't on the card under More detail.
      for (const setting of td.settings ?? []) allReadings.push(settingCapOf(setting, stale));
      return {
        houseId: HOUSE_ID,
        liveVersion,
        serverStartId: SERVER_START_ID,
        device: {
          id: td.deviceId,
          placement: 'technical',
          roomId: null,
          name: td.name,
          deviceClass: 'owner',
          available: !stale,
          stale,
          capabilities: allReadings.slice(0, td.readings.length),
          extraReadingCount: td.extraReadings.length + (td.settings?.length ?? 0),
        },
        allReadings,
        totalReadings: allReadings.length,
        nextCursor: null,
        sourcesNotAnswering: stale ? sourcesNotAnswering() : [],
      };
    }
    for (const r of rooms) {
      const rd = buildRoomDetail(r.id);
      const dev = rd?.devices.find((d) => d.id === deviceId);
      if (dev) {
        return {
          houseId: HOUSE_ID,
          liveVersion,
          serverStartId: SERVER_START_ID,
          device: dev,
          allReadings: [
            ...dev.capabilities,
            {
              id: `${dev.id}_diag_rssi`,
              kind: 'sensor',
              name: 'Signal strength',
              available: dev.available,
              readOnly: true,
              canAct: false,
              meta: { deviceClass: 'signal_strength', unit: 'dBm', min: null, max: null, step: null },
              state: {
                available: dev.available,
                stale: dev.stale,
                lastChanged: null,
                value: -58,
                unit: 'dBm',
              },
            },
          ],
          totalReadings: dev.capabilities.length + 1,
          nextCursor: null,
          sourcesNotAnswering: sourcesNotAnswering(),
        };
      }
    }
    return null;
  };

  const buildSettings = (): HouseSettingsResponse => {
    const sources: HouseSourceSummary[] = [
      {
        id: HA_SOURCE_ID,
        engine: 'homeassistant',
        connectionId: HA_CONN_ID,
        name: 'Home Assistant · Thuis',
        readOnly: false,
        answering: haAnswering,
        downSince: haAnswering ? null : LAST_HEARD_ISO,
        deviceCount: 412,
        roomCount: 18,
        temperatureUnit: 'C',
      },
      {
        id: VICTRON_SOURCE_ID,
        engine: 'victron',
        connectionId: VICTRON_CONN_ID,
        name: 'Victron GX',
        readOnly: true,
        answering: true,
        downSince: null,
        deviceCount: 2,
        roomCount: 0,
        temperatureUnit: 'C',
      },
    ];
    const toPlace = extraDevices.filter((d) => !d.gone && d.placement === 'unplaced').length;
    const toMark = extraDevices.filter((d) => !d.gone && d.needsClass).length;
    const gone = extraDevices.filter((d) => d.gone).length;
    const listed = buildSettingsDevices('all', '');
    const doorCount = listed.filter((d) => inFixtureList(d, 'doors')).length;
    const technicalCount = listed.filter((d) => inFixtureList(d, 'technical')).length;
    return {
      houseId: HOUSE_ID,
      name: houseName,
      revision,
      temperatureUnit,
      sources,
      availableSources: [
        { connectionId: PROTECT_CONN_ID, engine: 'protect', name: 'Protect', readOnly: true },
      ],
      groups,
      rooms: rooms.map<HouseRoom>((r) => ({
        id: r.id,
        groupId: r.groupId,
        name: r.name,
        icon: r.icon,
        position: r.position,
        externalAreaId: `area_${r.id}`,
      })),
      newAreas: [],
      excludedEntities: [],
      insideSensorIds,
      insideSensorOptions: [
        {
          capabilityId: 'hcp_woonkamer_temp',
          deviceId: 'hdv_woonkamer_temp',
          roomName: 'Woonkamer',
          name: 'Woonkamer',
          unit: '°C',
        },
        {
          capabilityId: 'hcp_keuken_temp',
          deviceId: 'hdv_keuken_temp',
          roomName: 'Keuken',
          name: 'Keuken',
          unit: '°C',
        },
        {
          capabilityId: 'hcp_entree_temp',
          deviceId: 'hdv_entree_temp',
          roomName: 'Entree / Hal',
          name: 'Entree / Hal',
          unit: '°C',
        },
        {
          capabilityId: 'hcp_ksam_temp',
          deviceId: 'hdv_ksam_temp',
          roomName: 'Kantoor Sam',
          name: 'Kantoor Sam',
          unit: '°C',
        },
      ],
      climateLimits,
      peopleMapping,
      counts: { toPlace, toMark, gone, total: 412, doors: doorCount, technical: technicalCount },
      members: [],
    };
  };

  const buildSettingsDevices = (filter: string, q: string): HouseSettingsDeviceItem[] => {
    const settingsItem = (
      d: Pick<
        HouseSettingsDeviceItem,
        'id' | 'name' | 'placement' | 'roomId' | 'deviceClass' | 'primaryKinds'
      > &
        Partial<HouseSettingsDeviceItem>,
    ): HouseSettingsDeviceItem => ({
      nameKey: null,
      nameNumber: null,
      ownerSetClass: true,
      needsClass: false,
      hidden: false,
      available: haAnswering,
      ambiguous: false,
      unregistered: false,
      gone: false,
      missingSince: null,
      climateLimits: null,
      engine: 'homeassistant',
      sourceId: HA_SOURCE_ID,
      capabilityCount: 1,
      pairedContactId: null,
      door: false,
      doorChoice: false,
      ...d,
    });
    const opens = (kinds: readonly string[]) =>
      kinds.some((k) => k === 'switch' || k === 'button' || k === 'cover');
    const items: HouseSettingsDeviceItem[] = extraDevices.map((d) => ({
      id: d.id,
      name: d.name,
      nameKey: null,
      nameNumber: null,
      placement: d.placement,
      roomId: d.roomId,
      deviceClass: d.deviceClass,
      ownerSetClass: d.ownerSetClass,
      needsClass: d.needsClass,
      hidden: d.hidden,
      available: !d.gone && haAnswering,
      ambiguous: false,
      unregistered: false,
      gone: d.gone,
      missingSince: d.missingSince,
      climateLimits: null,
      engine: 'homeassistant',
      sourceId: HA_SOURCE_ID,
      capabilityCount: 1,
      primaryKinds: d.primaryKinds,
      pairedContactId: d.pairedContactId,
      door: d.ownerSetClass && d.deviceClass === 'door' && opens(d.primaryKinds),
      // As the server: a device kept to the owner, or one still waiting for their word, isn't offered.
      doorChoice: opens(d.primaryKinds) && !d.needsClass && !(d.ownerSetClass && d.deviceClass === 'owner'),
    }));
    for (const d of doors) {
      // Only the relay found by its name may be taken out; the garage cover and the locks are doors by what they are.
      const choice = d.doorKind === 'pulse';
      const unmarked = unmarkedDoors.has(d.deviceId);
      items.push(
        settingsItem({
          id: d.deviceId,
          name: d.name,
          placement: 'room',
          roomId: d.roomId,
          deviceClass: unmarked ? 'everyday' : 'door',
          ownerSetClass: unmarked,
          primaryKinds: [d.doorKind === 'pulse' ? 'switch' : d.doorKind],
          door: !unmarked,
          doorChoice: choice,
        }),
      );
    }
    for (const td of technicalInOrder()) {
      const out = takenOutOfTechnical.has(td.deviceId);
      items.push(
        settingsItem({
          id: td.deviceId,
          name: td.name,
          position: technicalPosition.get(td.deviceId) ?? 0,
          placement: out ? 'unplaced' : 'technical',
          roomId: null,
          deviceClass: 'owner',
          engine: td.engine,
          sourceId: td.sourceId,
          available: td.engine !== 'homeassistant' || haAnswering,
          primaryKinds: ['sensor'],
        }),
      );
    }
    for (const r of rooms) {
      for (const l of r.lights) {
        items.push({
          id: l.deviceId,
          name: l.name,
          nameKey: null,
          nameNumber: null,
          placement: 'room',
          roomId: r.id,
          deviceClass: 'everyday',
          ownerSetClass: true,
          needsClass: false,
          hidden: false,
          available: haAnswering,
          ambiguous: false,
          unregistered: false,
          gone: false,
          missingSince: null,
          climateLimits: null,
          engine: 'homeassistant',
          sourceId: HA_SOURCE_ID,
          capabilityCount: 1,
          primaryKinds: ['light'],
          pairedContactId: null,
        });
      }
    }
    const needle = q.trim().toLowerCase();
    return items.filter((item) => {
      if (!inFixtureList(item, filter)) return false;
      if (needle && !item.name.toLowerCase().includes(needle)) return false;
      return true;
    });
  };

  const buildPreview = (selectedIds?: readonly string[]): HousePreviewResponse => {
    const selected = new Set(selectedIds ?? [HA_CONN_ID, VICTRON_CONN_ID]);
    const haOn = selected.has(HA_CONN_ID);
    const seedGroups = buildInitialGroups().filter((g) => g.kind === 'rooms');
    const seedRooms = buildInitialRooms();
    return {
      sources: [
        {
          connectionId: HA_CONN_ID,
          engine: 'homeassistant',
          name: 'Home Assistant · Thuis',
          readOnly: false,
          selected: haOn,
          answering: true,
          roomCount: 18,
          deviceCount: 412,
        },
        {
          connectionId: VICTRON_CONN_ID,
          engine: 'victron',
          name: 'Victron GX',
          readOnly: true,
          selected: selected.has(VICTRON_CONN_ID),
          answering: true,
          roomCount: 0,
          deviceCount: 2,
        },
        {
          connectionId: PROTECT_CONN_ID,
          engine: 'protect',
          name: 'Protect',
          readOnly: true,
          selected: selected.has(PROTECT_CONN_ID),
          answering: true,
          roomCount: 0,
          deviceCount: 0,
        },
      ],
      groups: haOn
        ? seedGroups.map((g) => ({
            connectionId: HA_CONN_ID,
            externalFloorId: g.externalFloorId,
            name: g.name,
          }))
        : [],
      rooms: haOn
        ? seedRooms.map((r) => ({
            connectionId: HA_CONN_ID,
            externalAreaId: `area_${r.id}`,
            externalFloorId: seedGroups.find((g) => g.id === r.groupId)?.externalFloorId ?? null,
            name: r.name,
          }))
        : [],
      needsWord: haOn
        ? [
            {
              connectionId: HA_CONN_ID,
              externalId: 'ext_relais',
              name: 'Poort relais',
              roomName: 'Buiten',
              what: 'switch',
              suggestedClass: 'door',
            },
            {
              connectionId: HA_CONN_ID,
              externalId: 'ext_knop',
              name: 'Garage knop',
              roomName: 'Garage',
              what: 'button',
              suggestedClass: 'door',
            },
            {
              connectionId: HA_CONN_ID,
              externalId: 'ext_pomp',
              name: 'Pomp vijver',
              roomName: 'Tuinhuis',
              what: 'switch',
              suggestedClass: null,
            },
            {
              connectionId: HA_CONN_ID,
              externalId: 'ext_kerst',
              name: 'Kerstverlichting',
              roomName: 'Buiten',
              what: 'switch',
              suggestedClass: null,
            },
          ]
        : [],
    };
  };

  // History and energy, when asked for: the readings of the house as they are now, drawn back in time.
  const readingOf = (
    deviceId: string,
    cap: ProjectedHouseCapability,
    fromHa: boolean,
  ): HistoryFakeReading => {
    const st = cap.state;
    const value =
      typeof st.value === 'number'
        ? st.value
        : typeof st.temperature === 'number'
          ? st.temperature
          : typeof st.powerW === 'number'
            ? st.powerW / 1000
            : null;
    return {
      deviceId,
      capabilityId: cap.id,
      name: cap.name,
      kind: cap.kind,
      unit:
        typeof st.powerW === 'number' && typeof st.value !== 'number'
          ? 'kW'
          : (cap.meta.unit ?? st.unit ?? null),
      deviceClass: cap.meta.deviceClass ?? null,
      value,
      fromHomeAssistant: fromHa,
    };
  };
  const readingsOfDevice = (deviceId: string): HistoryFakeReading[] => {
    const detail = buildDeviceDetail(deviceId);
    if (!detail) return [];
    const td = technical.find((x) => x.deviceId === deviceId);
    const fromHa = td ? td.engine === 'homeassistant' : true;
    return detail.allReadings.map((cap) => readingOf(deviceId, cap, fromHa));
  };
  const allDeviceIds = () => [
    ...technical.map((td) => td.deviceId),
    ...rooms.flatMap((r) => buildRoomDetail(r.id)?.devices.map((d) => d.id) ?? []),
  ];
  const history = options.history
    ? createHouseHistoryFake({
        houseId: HOUSE_ID,
        sourceId: HA_SOURCE_ID,
        reading: (capabilityId) => {
          for (const deviceId of allDeviceIds()) {
            const found = readingsOfDevice(deviceId).find((r) => r.capabilityId === capabilityId);
            if (found) return found;
          }
          return null;
        },
        readingsOf: readingsOfDevice,
        energyDevices: [
          {
            deviceId: 'hdv_tech_heatpump',
            capabilityId: 'hcp_hp_power',
            name: 'Warmtepomp',
            roomId: null,
            roomName: null,
            kwhPerDay: 6.8,
          },
          {
            deviceId: 'hdv_hrm_laadpaal_extra_hcp_laadpaal_power',
            capabilityId: 'hcp_laadpaal_power',
            name: 'Laadpaal',
            roomId: 'hrm_laadpaal',
            roomName: 'Laadpaal',
            kwhPerDay: 4.1,
          },
          {
            deviceId: 'hdv_tech_vent',
            capabilityId: 'hcp_vent_flow',
            name: 'Ventilatie',
            roomId: null,
            roomName: null,
            kwhPerDay: 0.9,
          },
        ],
      })
    : null;
  history?.seedImport('hdv_tech_heatpump', 6, 2);

  async function handle(req: Request): Promise<Response | null> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = req.method.toUpperCase();

    const readBody = async (): Promise<Record<string, unknown>> => {
      try {
        return (await req.json()) as Record<string, unknown>;
      } catch {
        return {};
      }
    };

    if (history && exists) {
      const answer = await history.handle(method, path, url, readBody);
      if (answer) return answer;
    }

    if (method === 'GET' && matchPath(api.house.status.path, path)) {
      const res: HouseStatusResponse = exists
        ? {
            exists: true,
            houseId: HOUSE_ID,
            name: houseName,
            role: 'owner',
            permissions: { see: true, use: true, doors: true, cameras: true, alerts: true, technical: true },
          }
        : { exists: false };
      return json(res);
    }

    if (method === 'GET' && matchPath(api.house.preview.path, path)) {
      return json(buildPreview());
    }

    if (method === 'POST' && matchPath(api.house.setup.path, path)) {
      if (exists) return errJson(409, 'conflict', 'Already exists', { code: 'already_exists' });
      const body = await readBody();
      houseName = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'House';
      exists = true;
      haAnswering = true;
      revision = 1;
      liveVersion += 1;
      const settings = buildSettings();
      return json(
        {
          houseId: HOUSE_ID,
          name: settings.name,
          revision: settings.revision,
          sources: settings.sources,
          groups: settings.groups,
          rooms: settings.rooms,
          counts: settings.counts,
        },
        201,
      );
    }

    if (method === 'GET' && matchPath(api.house.overview.path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      return json(buildOverview());
    }

    const roomMatch = method === 'GET' ? matchPath(api.house.room.path, path) : null;
    if (roomMatch) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      const detail = buildRoomDetail(roomMatch.roomId ?? '');
      return detail ? json(detail) : errJson(404, 'not_found', 'Room not found');
    }

    const deviceMatch = method === 'GET' ? matchPath(api.house.device.path, path) : null;
    if (deviceMatch) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      const detail = buildDeviceDetail(deviceMatch.deviceId ?? '');
      return detail ? json(detail) : errJson(404, 'not_found', 'Device not found');
    }

    if (method === 'GET' && matchPath(api.house.settings.path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      return json(buildSettings());
    }

    if (method === 'GET' && matchPath(api.house.devices.path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      const filter = url.searchParams.get('filter') ?? 'all';
      const q = url.searchParams.get('q') ?? '';
      const all = buildSettingsDevices(filter, q);
      return json({ devices: all, nextCursor: null, total: all.length });
    }

    if (method === 'POST' && matchPath(api.house.act.path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      if (!haAnswering) {
        return json({ actionId: `hac_${++liveVersion}`, outcome: 'failed', errorCode: 'not_answering' });
      }
      const body = await readBody();
      const capId = String(body.capabilityId ?? '');
      const action = (body.action ?? {}) as Record<string, unknown>;
      for (const r of rooms) {
        const l = r.lights.find((x) => x.capId === capId);
        if (l) {
          l.on = action.kind === 'turn_on' ? true : action.kind === 'turn_off' ? false : !l.on;
          l.cause = l.on ? makeCause('whombat', 18, 42, { byName: 'Sam' }) : null;
          liveVersion += 1;
          return json({ actionId: `hac_${liveVersion}`, outcome: 'done' });
        }
        const c = r.covers.find((x) => x.capId === capId);
        if (c) {
          const cmd = String(action.command ?? '');
          c.state = cmd === 'close' ? 'closed' : cmd === 'stop' ? 'stopped' : 'open';
          liveVersion += 1;
          return json({ actionId: `hac_${liveVersion}`, outcome: 'done' });
        }
        if (r.climate && r.climate.capId === capId) {
          if (action.kind === 'set_temperature' && typeof action.temperature === 'number') {
            r.climate.target = action.temperature;
          } else if (action.kind === 'set_climate_mode' && typeof action.mode === 'string') {
            r.climate.mode = action.mode;
            r.climate.action = action.mode === 'off' ? 'idle' : 'heating';
          }
          liveVersion += 1;
          return json({ actionId: `hac_${liveVersion}`, outcome: 'done' });
        }
      }
      for (const td of technical) {
        const setting = td.settings?.find((x) => x.capId === capId);
        if (!setting) continue;
        if (action.kind !== 'set_value') {
          return json({ actionId: `hac_${++liveVersion}`, outcome: 'failed', errorCode: 'unsupported' });
        }
        if (
          setting.kind === 'select' &&
          typeof action.value === 'string' &&
          setting.options.includes(action.value)
        ) {
          setting.value = action.value;
        } else if (
          setting.kind === 'number' &&
          typeof action.value === 'number' &&
          action.value >= setting.min &&
          action.value <= setting.max
        ) {
          setting.value = action.value;
        } else {
          return json({ actionId: `hac_${++liveVersion}`, outcome: 'failed', errorCode: 'out_of_range' });
        }
        liveVersion += 1;
        return json({ actionId: `hac_${liveVersion}`, outcome: 'done' });
      }
      return json({ actionId: `hac_${++liveVersion}`, outcome: 'done' });
    }

    if (method === 'POST' && matchPath(api.house.door.path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      if (!haAnswering) {
        return json({ actionId: `hac_${++liveVersion}`, outcome: 'failed', errorCode: 'not_answering' });
      }
      const body = await readBody();
      const capId = String(body.capabilityId ?? '');
      const action = (body.action ?? {}) as { command?: string };
      const d = doors.find((x) => x.capId === capId);
      if (d) {
        if (action.command === 'open') d.open = true;
        else if (action.command === 'close') d.open = false;
        else if (action.command === 'unlock') d.locked = false;
        else if (action.command === 'lock') d.locked = true;
      }
      liveVersion += 1;
      return json({ actionId: `hac_${liveVersion}`, outcome: 'done' });
    }

    if (method === 'PUT' && matchPath(api.house['forYou.set'].path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      const body = await readBody();
      forYouRefs = Array.isArray(body.tiles) ? (body.tiles as HouseTileRef[]) : [];
      liveVersion += 1;
      return json({ tiles: forYouRefs.map(buildTile).filter((t): t is HouseTile => t !== null) });
    }

    if (method === 'PUT' && matchPath(api.house['rooms.set'].path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      const body = await readBody();
      if (typeof body.revision === 'number' && body.revision !== revision) {
        return errJson(409, 'conflict', 'Stale revision', { code: 'stale', revision });
      }
      if (typeof body.name === 'string' && body.name.trim()) houseName = body.name.trim();
      if (body.temperatureUnit === 'C' || body.temperatureUnit === 'F')
        temperatureUnit = body.temperatureUnit;
      if (Array.isArray(body.insideSensorIds)) insideSensorIds = body.insideSensorIds as string[];
      if ('climateLimits' in body) climateLimits = (body.climateLimits as HouseClimateLimits | null) ?? null;
      if (Array.isArray(body.groups) && Array.isArray(body.rooms)) {
        const nextGroups = (
          body.groups as { id?: string; name: string; position: number; externalFloorId?: string | null }[]
        ).map(
          (g, i): HouseGroup => ({
            id: g.id ?? `hgp_new_${revision}_${i}`,
            name: g.name,
            kind: 'rooms',
            position: g.position,
            externalFloorId: g.externalFloorId ?? null,
          }),
        );
        groups = [...nextGroups, ...groups.filter((g) => g.kind !== 'rooms')];
        const prevById = new Map(rooms.map((r) => [r.id, r]));
        rooms = (
          body.rooms as {
            id?: string;
            groupId?: string;
            groupIndex?: number;
            name: string;
            icon?: string | null;
            position: number;
          }[]
        ).map((r, i) => {
          const prev = r.id ? prevById.get(r.id) : undefined;
          const groupId =
            r.groupId ??
            (r.groupIndex !== undefined ? nextGroups[r.groupIndex]?.id : undefined) ??
            nextGroups[0]?.id ??
            'hgp_ruimtes';
          return prev
            ? { ...prev, groupId, name: r.name, icon: r.icon ?? prev.icon, position: r.position }
            : {
                id: r.id ?? `hrm_new_${revision}_${i}`,
                groupId,
                name: r.name,
                icon: r.icon ?? 'home',
                position: r.position,
                temperature: null,
                lights: [],
                covers: [],
                climate: null,
              };
        });
      }
      revision += 1;
      liveVersion += 1;
      const settings = buildSettings();
      return json({
        revision: settings.revision,
        name: settings.name,
        temperatureUnit: settings.temperatureUnit,
        groups: settings.groups,
        rooms: settings.rooms,
        insideSensorIds: settings.insideSensorIds,
        climateLimits: settings.climateLimits,
        sources: settings.sources,
      });
    }

    if (method === 'POST' && matchPath(api.house['devices.set'].path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      const body = await readBody();
      const deviceId = String(body.deviceId ?? '');
      const idx = extraDevices.findIndex((d) => d.id === deviceId);
      if (idx >= 0) {
        const cur = extraDevices[idx];
        if (!cur) return errJson(404, 'not_found', 'Device not found');
        if (body.remove === true) {
          extraDevices.splice(idx, 1);
          revision += 1;
          liveVersion += 1;
          return json({
            device: buildSettingsDevices('all', '').find((x) => x.id === deviceId) ?? {
              id: cur.id,
              name: cur.name,
              nameKey: null,
              nameNumber: null,
              placement: cur.placement,
              roomId: cur.roomId,
              deviceClass: cur.deviceClass,
              ownerSetClass: cur.ownerSetClass,
              needsClass: cur.needsClass,
              hidden: cur.hidden,
              available: false,
              ambiguous: false,
              unregistered: false,
              gone: true,
              missingSince: cur.missingSince,
              climateLimits: null,
              engine: 'homeassistant',
              sourceId: HA_SOURCE_ID,
              capabilityCount: 1,
              primaryKinds: cur.primaryKinds,
              pairedContactId: cur.pairedContactId,
            },
            removed: true,
          });
        }
        if (typeof body.name === 'string' && body.name.trim()) cur.name = body.name.trim();
        if (body.placement === 'room' || body.placement === 'technical' || body.placement === 'unplaced') {
          cur.placement = body.placement;
        }
        if ('roomId' in body) cur.roomId = (body.roomId as string | null) ?? null;
        if (body.deviceClass === 'everyday' || body.deviceClass === 'door' || body.deviceClass === 'owner') {
          cur.deviceClass = body.deviceClass;
          cur.ownerSetClass = true;
          cur.needsClass = false;
        }
        if (typeof body.hidden === 'boolean') cur.hidden = body.hidden;
        revision += 1;
        liveVersion += 1;
        const updated = buildSettingsDevices('all', '').find((x) => x.id === deviceId);
        if (!updated) return errJson(404, 'not_found', 'Device not found');
        return json({ device: updated, removed: false });
      }
      const door = doors.find((d) => d.deviceId === deviceId);
      const tech = technical.find((td) => td.deviceId === deviceId);
      if (door || tech) {
        if (door && body.deviceClass === 'door') unmarkedDoors.delete(deviceId);
        else if (door && (body.deviceClass === 'everyday' || body.deviceClass === 'owner')) {
          if (door.doorKind !== 'lock' && door.doorKind !== 'alarm') unmarkedDoors.add(deviceId);
        }
        if (tech && typeof body.position === 'number') technicalPosition.set(deviceId, body.position);
        if (tech && body.placement === 'technical') takenOutOfTechnical.delete(deviceId);
        else if (tech && (body.placement === 'room' || body.placement === 'unplaced'))
          takenOutOfTechnical.add(deviceId);
        revision += 1;
        liveVersion += 1;
        const updated = buildSettingsDevices('all', '').find((x) => x.id === deviceId);
        if (!updated) return errJson(404, 'not_found', 'Device not found');
        return json({ device: updated, removed: false });
      }
      return errJson(404, 'not_found', 'Device not found');
    }

    if (method === 'PUT' && matchPath(api.house['people.set'].path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      const body = await readBody();
      if (Array.isArray(body.mappings)) {
        for (const m of body.mappings as { id: string; principalId: string | null; confirmed: boolean }[]) {
          const row = peopleMapping.find((p) => p.id === m.id);
          if (row) {
            row.principalId = m.principalId;
            row.confirmed = Boolean(m.principalId && m.confirmed);
          }
        }
      }
      revision += 1;
      return json({ mappings: peopleMapping });
    }

    if (method === 'POST' && matchPath(api.house.remove.path, path)) {
      if (!exists) return errJson(404, 'not_found', 'House not found');
      const body = await readBody();
      const typed = typeof body.name === 'string' ? body.name.trim() : '';
      if (typed !== houseName.trim()) {
        return errJson(400, 'bad_request', 'Name mismatch', { code: 'name_mismatch' });
      }
      exists = false;
      revision += 1;
      liveVersion += 1;
      return json({ removed: true });
    }

    return null;
  }

  return {
    handle,
    /** The house's own session ops the REST world doesn't serve (room screens); null for any other op. */
    session(op: string, input: unknown): { status: number; body: unknown } | null {
      if (!exists) return null;
      return roomScreens.call(op, input);
    },
    setHaAnswering(next: boolean) {
      haAnswering = next;
      liveVersion += 1;
    },
    exists: () => exists,
  };
}
