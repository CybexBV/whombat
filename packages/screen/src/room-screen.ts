/**
 * Plain TypeScript data model, live-frame reducer, widget view-model helpers, and fixture data
 * for Whombat House room screens.
 *
 * Mirrors `@whombat/core/domain` member-for-member without importing `zod` or `@whombat/core` at
 * runtime so every screen renderer and client stays dependency-free.
 */

/* Domain types (mirrored from `@whombat/core/domain` `house.ts`) ----------------------------------------------- */

export type HouseTempUnit = 'C' | 'F';
export type HouseEngineKind = 'homeassistant' | 'victron' | 'protect' | 'device' | 'native';
export type HouseDevicePlacement = 'room' | 'technical' | 'unplaced';
export type HouseDeviceClass = 'everyday' | 'door' | 'owner';
export type HousePhase = 'L1' | 'L2' | 'L3';
export type HouseCapabilityKind =
  | 'light'
  | 'switch'
  | 'fan'
  | 'cover'
  | 'climate'
  | 'lock'
  | 'alarm'
  | 'valve'
  | 'sensor'
  | 'binary'
  | 'camera'
  | 'media'
  | 'energy'
  | 'button'
  | 'scene';
export type HouseDoorKind = 'lock' | 'cover' | 'pulse' | 'alarm';
export type HouseDoorActionKind =
  | 'lock'
  | 'unlock'
  | 'open'
  | 'close'
  | 'stop'
  | 'arm_home'
  | 'arm_away'
  | 'arm_night'
  | 'disarm';
export type HouseCoverState = 'open' | 'opening' | 'closed' | 'closing' | 'stopped' | 'unknown';
export type HouseLockState = 'locked' | 'unlocked' | 'locking' | 'unlocking' | 'jammed' | 'unknown';
export type HouseEnergyDirection = 'import' | 'export' | 'idle';
export type HouseRgb = [number, number, number];
export type HouseActionOutcome = 'done' | 'failed' | 'not_confirmed';
export type HouseActionErrorCode =
  | 'not_reached'
  | 'not_answering'
  | 'refused'
  | 'out_of_range'
  | 'not_allowed'
  | 'unsupported'
  | 'needs_code'
  | 'unavailable'
  | 'unknown_state'
  | 'no_entity'
  | 'source_changed'
  | 'target_changed'
  | 'not_confirmed'
  | 'restarted'
  | 'no_engine'
  | 'read_only'
  | 'busy'
  | 'failed';

export type HouseNameKey =
  | 'victron_energy'
  | 'grid'
  | 'solar'
  | 'battery'
  | 'battery_power'
  | 'home_load'
  | 'inverter_charger'
  | 'inverter_charger_system'
  | 'inverter'
  | 'charger'
  | 'solar_charger'
  | 'pv_inverter'
  | 'grid_meter'
  | 'energy_meter'
  | 'ev_charger'
  | 'generator'
  | 'dc_generator'
  | 'generator_control'
  | 'tank'
  | 'sensor'
  | 'alternator'
  | 'dc_dc_converter'
  | 'dc_source'
  | 'dc_load'
  | 'dc_system'
  | 'fuel_cell'
  | 'heat_pump'
  | 'motor_drive'
  | 'weather_sensor'
  | 'digital_input'
  | 'pulse_meter'
  | 'gps'
  | 'pump'
  | 'ess'
  | 'gx_device'
  | 'state_of_charge'
  | 'voltage'
  | 'dc_voltage'
  | 'ac_out_voltage'
  | 'starter_voltage'
  | 'pv_voltage'
  | 'min_cell_voltage'
  | 'max_cell_voltage'
  | 'current'
  | 'dc_current'
  | 'set_current'
  | 'max_current'
  | 'current_limit'
  | 'input_current_limit'
  | 'output_current_limit'
  | 'power'
  | 'dc_power'
  | 'ac_power'
  | 'ac_in_power'
  | 'ac_out_power'
  | 'nominal_inverter_power'
  | 'solar_power'
  | 'daily_yield'
  | 'daily_max_power'
  | 'temperature'
  | 'cell_temperature'
  | 'external_temperature'
  | 'coolant_temperature'
  | 'motor_temperature'
  | 'target_temperature'
  | 'humidity'
  | 'time_to_go'
  | 'state'
  | 'status'
  | 'mode'
  | 'ess_mode'
  | 'capacity'
  | 'level'
  | 'remaining'
  | 'frequency'
  | 'energy_in'
  | 'energy_out'
  | 'session_energy'
  | 'session_time'
  | 'runtime'
  | 'operating_hours'
  | 'engine_speed'
  | 'motor_rpm'
  | 'speed'
  | 'irradiance'
  | 'wind_speed'
  | 'count'
  | 'total'
  | 'motion'
  | 'illuminance'
  | 'button'
  | 'relay'
  | 'light'
  | 'cover'
  | 'smoke'
  | 'water_leak'
  | 'contact'
  | 'tilt'
  | 'device_temperature'
  | 'external_power'
  | 'energy'
  | 'outlet'
  | 'gas'
  | 'water'
  | 'flow'
  | 'power_factor'
  | 'apparent_power'
  | 'reactive_power'
  | 'tariff'
  | 'average_power'
  | 'peak_power'
  | 'cycles'
  | 'target_power'
  | 'keep_on'
  | 'led_brightness'
  | 'identify'
  | 'battery_mode'
  | 'co2'
  | 'pressure'
  | 'occupancy'
  | 'blind'
  | 'shade'
  | 'curtain'
  | 'shutter'
  | 'awning'
  | 'gate'
  | 'garage_door'
  | 'top'
  | 'bottom'
  | 'top_battery'
  | 'bottom_battery'
  | 'signal_strength'
  | 'doorbell'
  | 'camera'
  | 'ir_light'
  | 'switch'
  | 'thermostat'
  | 'lock'
  | 'door'
  | 'fan'
  | 'rain'
  | 'freeze'
  | 'co'
  | 'battery_alert'
  | 'hardware_fault'
  | 'valve'
  | 'water_valve'
  | 'air_quality'
  | 'pm25'
  | 'pm10'
  | 'pm1'
  | 'tvoc'
  | 'no2'
  | 'ozone'
  | 'formaldehyde'
  | 'radon'
  | 'heat'
  | 'cold'
  | 'tamper'
  | 'vibration'
  | 'safety'
  | 'problem'
  | 'low_battery'
  | 'siren'
  | 'presence'
  | 'voc'
  | 'noise'
  | 'soil_moisture'
  | 'battery_low'
  | 'window_open'
  | 'link_quality'
  | 'pairing_open'
  | 'smart_detection';

export interface HouseClimateLimits {
  minTemp: number | null;
  maxTemp: number | null;
  unit: HouseTempUnit;
}

export interface HouseDoorAction {
  kind: HouseDoorActionKind;
  asksFirst: boolean;
}

export interface HouseCause {
  kind: 'whombat' | 'ha_user' | 'automation' | 'unknown';
  since: string;
  olderThanDay: boolean;
  byName: string | null;
  automationName: string | null;
  actionId: string | null;
}

export interface HouseCapabilityMeta {
  deviceClass: string | null;
  unit: string | null;
  min: number | null;
  max: number | null;
  step: number | null;
  supportsBrightness?: boolean | undefined;
  supportsColorTemp?: boolean | undefined;
  supportsColor?: boolean | undefined;
  minColorTempK?: number | null | undefined;
  maxColorTempK?: number | null | undefined;
  supportsPosition?: boolean | undefined;
  supportsTilt?: boolean | undefined;
  supportsStop?: boolean | undefined;
  hvacModes?: string[] | undefined;
  needsCode?: boolean | undefined;
  supportsArmNight?: boolean | undefined;
  isWhombatAlarm?: boolean | undefined;
  doorKind?: HouseDoorKind | null | undefined;
  pairedContactId?: string | null | undefined;
  haDomain?: string | null | undefined;
  matter?: boolean | undefined;
  isContact?: boolean | undefined;
  needsClass?: boolean | undefined;
  options?: string[] | undefined;
  nameKey?: HouseNameKey | null | undefined;
  nameNumber?: number | null | undefined;
  phase?: HousePhase | null | undefined;
}

export interface HouseCapabilityState {
  available: boolean;
  stale: boolean;
  lastChanged: string | null;
  on?: boolean | null | undefined;
  brightness?: number | null | undefined;
  colorTempK?: number | null | undefined;
  rgb?: HouseRgb | null | undefined;
  position?: number | null | undefined;
  tilt?: number | null | undefined;
  coverState?: HouseCoverState | null | undefined;
  temperature?: number | null | undefined;
  targetTemp?: number | null | undefined;
  hvacMode?: string | null | undefined;
  hvacAction?: string | null | undefined;
  lockState?: HouseLockState | null | undefined;
  alarmState?: string | null | undefined;
  contactOpen?: boolean | null | undefined;
  value?: number | string | boolean | null | undefined;
  unit?: string | null | undefined;
  powerW?: number | null | undefined;
  energyKwh?: number | null | undefined;
  direction?: HouseEnergyDirection | null | undefined;
  mediaTitle?: string | null | undefined;
  mediaState?: string | null | undefined;
  lastPressedAt?: string | null | undefined;
  cause?: HouseCause | null | undefined;
}

export interface ProjectedHouseCapability {
  id: string;
  kind: HouseCapabilityKind;
  name: string;
  nameKey?: HouseNameKey | undefined;
  nameNumber?: number | undefined;
  phase?: HousePhase | undefined;
  available: boolean;
  readOnly: boolean;
  canAct: boolean;
  canActMode?: boolean | undefined;
  climateLimits?: HouseClimateLimits | null | undefined;
  doorActions?: HouseDoorAction[] | undefined;
  meta: HouseCapabilityMeta;
  state: HouseCapabilityState;
}

export interface ProjectedHouseDevice {
  id: string;
  placement: HouseDevicePlacement;
  roomId: string | null;
  name: string;
  nameKey?: HouseNameKey | undefined;
  nameNumber?: number | undefined;
  deviceClass?: HouseDeviceClass | undefined;
  available: boolean;
  stale: boolean;
  capabilities: ProjectedHouseCapability[];
  extraReadingCount: number;
}

export type HouseStatus =
  | { kind: 'on'; powerW?: number | undefined; since?: string | undefined }
  | { kind: 'off'; since?: string | undefined }
  | { kind: 'power'; powerW: number; since?: string | undefined }
  | { kind: 'energy'; energyKwh: number }
  | {
      kind: 'climate';
      action?: string | undefined;
      targetTemp?: number | undefined;
      temperature?: number | undefined;
      unit?: HouseTempUnit | undefined;
      since?: string | undefined;
    }
  | {
      kind: 'cover';
      state: HouseCoverState;
      position?: number | undefined;
      since?: string | undefined;
    }
  | { kind: 'media'; state: string; title?: string | undefined; since?: string | undefined }
  | { kind: 'lock'; state: HouseLockState }
  | { kind: 'contact'; open: boolean }
  | { kind: 'alarm'; state: string }
  | { kind: 'alert'; active: boolean }
  | { kind: 'temperature'; value: number; unit: HouseTempUnit }
  | { kind: 'reading'; value: number; unit?: string | undefined }
  | { kind: 'pressed'; at: string }
  | { kind: 'text'; text: string; powerW?: number | undefined; since?: string | undefined }
  | { kind: 'unavailable' };

export interface HouseOutsideWeather {
  temp: number;
  unit: HouseTempUnit;
  condition: string;
  source: 'whombat' | 'homeassistant';
}

export interface HouseSourceNotAnswering {
  sourceId: string;
  engine: HouseEngineKind;
  connectionId: string | null;
  name: string;
  since: string;
}

export interface HouseRoomSummary {
  id: string;
  groupId: string;
  name: string;
  icon: string | null;
  position: number;
  lightsOn: number;
  lightsTotal: number;
  temperature: number | null;
  tempUnit: HouseTempUnit | null;
  humidity: number | null;
  status?: HouseStatus | null | undefined;
  deviceCount: number;
  stale: boolean;
}

export type HouseAlarmArmedMode = 'armed_home' | 'armed_away' | 'armed_night';

/** A door, gate, lock or alarm as House's Doors and gates list shows it. */
export interface HouseDoorSummary {
  deviceId: string;
  capabilityId: string;
  roomId: string | null;
  roomName: string | null;
  name: string;
  doorKind: HouseDoorKind;
  open: boolean | null;
  locked: boolean | null;
  alarmState: string | null;
  alarmTargetMode?: HouseAlarmArmedMode | null | undefined;
  alarmDeadlineAt?: string | null | undefined;
  alarmBypassedNames?: string[] | undefined;
  alarmTriggerSensor?: string | null | undefined;
  alarmTriggerRoom?: string | null | undefined;
  isWhombatAlarm?: boolean | undefined;
  needsCode: boolean;
  available: boolean;
  stale: boolean;
  canAct: boolean;
  actions: HouseDoorAction[];
}

/** The commands a room screen may send to a door the owner put on it. */
export type HouseRoomScreenDoorCommand = 'lock' | 'unlock' | 'open' | 'close' | 'stop';

/** The commands a room screen asks about on the screen before it sends them. */
export const HOUSE_ROOM_SCREEN_CONFIRMED_COMMANDS: ReadonlySet<string> = new Set(['unlock', 'open']);

/** One of the owner's calendars, as put on a room screen. */
export interface HouseRoomScreenCalendarPick {
  connectionId: string;
  calendarId: string;
  name: string;
}

export interface HouseRoomScreen {
  id: string;
  houseId: string;
  roomId: string | null;
  roomName: string | null;
  name: string;
  device: string | null;
  cameraDeviceId: string | null;
  cameraName: string | null;
  doorDeviceIds: string[];
  sceneIds: string[];
  calendar: HouseRoomScreenCalendarPick | null;
  size: { width: number; height: number } | null;
  online: boolean;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface HouseRoomScreenCameraOption {
  deviceId: string;
  name: string;
  roomId: string | null;
  roomName: string | null;
}

export interface HouseRoomScreenCamera {
  deviceId: string;
  name: string;
  imageRef: string | null;
  available: boolean;
}

export interface HouseRoomScreenScene {
  id: string;
  name: string;
  roomId: string;
  actionCount: number;
}

/** A whole-house scene the owner put on a room screen. */
export interface HouseRoomScreenPickedScene {
  id: string;
  name: string;
  roomName: string | null;
  actionCount: number;
}

/** One event on a room screen's calendar: its time and title only. */
export interface HouseRoomScreenCalendarEvent {
  start: string;
  end: string;
  allDay: boolean;
  title: string;
}

/** The owner's picked calendar on a room screen: the next events today and tomorrow, or why there are none. */
export interface HouseRoomScreenCalendar {
  name: string;
  events: HouseRoomScreenCalendarEvent[];
  problem: 'unavailable' | null;
}

export type HouseRoomScreenAction =
  | { kind: 'toggle' }
  | {
      kind: 'turn_on';
      brightness?: number | undefined;
      colorTempK?: number | undefined;
      rgb?: HouseRgb | undefined;
      white?: number | undefined;
    }
  | { kind: 'turn_off' }
  | { kind: 'set_brightness'; brightness: number }
  | { kind: 'set_color_temp'; colorTempK: number }
  | { kind: 'set_color'; rgb: HouseRgb; white?: number | undefined }
  | {
      kind: 'set_cover';
      position?: number | undefined;
      tilt?: number | undefined;
      command?: 'open' | 'close' | 'stop' | undefined;
    };

export interface HouseRoomScreenState {
  screen: {
    id: string;
    name: string;
    roomId: string | null;
    roomName: string | null;
  };
  burrowId: string;
  houseId: string;
  houseName: string;
  serverStartId: string;
  revision: number;
  liveVersion: number;
  now: string;
  timeZone: string;
  room: HouseRoomSummary | null;
  devices: ProjectedHouseDevice[];
  scenes: HouseRoomScreenScene[];
  weather: HouseOutsideWeather | null;
  camera: HouseRoomScreenCamera | null;
  sourcesNotAnswering: HouseSourceNotAnswering[];
  doors: HouseDoorSummary[];
  pickedScenes: HouseRoomScreenPickedScene[];
  calendar: HouseRoomScreenCalendar | null;
}

export interface HouseRoomScreenActResult {
  outcome: HouseActionOutcome;
  actionIds: string[];
  errorCode?: HouseActionErrorCode | null | undefined;
  detail?: string | null | undefined;
}

/* Live-frame reducer ------------------------------------------------------------------------------------------- */

/** Minimal shape read from a room-scoped `house.update` realtime event. */
export interface HouseRoomScreenLiveUpdate {
  houseId: string;
  serverStartId: string;
  seq: number;
  revision: number;
  liveVersion: number;
  summary?: { outsideWeather: HouseOutsideWeather | null } | undefined;
  watchedRoom?: {
    room: HouseRoomSummary;
    devices: ProjectedHouseDevice[];
    sourcesNotAnswering?: HouseSourceNotAnswering[] | undefined;
  } | null;
  sourcesNotAnswering?: HouseSourceNotAnswering[] | undefined;
  /** The doors the owner put on the screen, when they changed (null: none on it). */
  doors?: HouseDoorSummary[] | null | undefined;
}

/**
 * Merges a room-scoped `house.update` frame into the room screen's current state.
 * Signals `needsReload: true` when the server restarted, the house revision moved,
 * the assigned room changed or vanished, or an unknown device appeared.
 */
export function applyRoomScreenLiveUpdate(
  state: HouseRoomScreenState,
  frame: HouseRoomScreenLiveUpdate,
): { state: HouseRoomScreenState; needsReload: boolean } {
  if (frame.houseId !== state.houseId) {
    return { state, needsReload: false };
  }
  if (frame.serverStartId !== state.serverStartId || frame.revision !== state.revision) {
    return { state, needsReload: true };
  }
  if (frame.liveVersion <= state.liveVersion) {
    return { state, needsReload: false };
  }
  if (frame.watchedRoom === null) {
    return { state, needsReload: state.room !== null };
  }
  if (frame.watchedRoom !== undefined) {
    if (!state.room || frame.watchedRoom.room.id !== state.room.id) {
      return { state, needsReload: true };
    }
  }

  let needsReload = false;
  let nextDevices = state.devices;
  if (frame.watchedRoom && frame.watchedRoom.devices.length > 0) {
    const byId = new Map<string, ProjectedHouseDevice>();
    for (const dev of frame.watchedRoom.devices) byId.set(dev.id, dev);
    const seen = new Set<string>();
    nextDevices = state.devices.map((existing) => {
      const updated = byId.get(existing.id);
      if (updated) {
        seen.add(existing.id);
        return updated;
      }
      return existing;
    });
    if (seen.size < byId.size) {
      // A new device entered this room; reload so room ordering and safe scenes match.
      needsReload = true;
    }
  }

  const nextRoom = frame.watchedRoom ? frame.watchedRoom.room : state.room;
  const nextWeather = frame.summary !== undefined ? frame.summary.outsideWeather : state.weather;
  const nextOutages =
    frame.watchedRoom?.sourcesNotAnswering ?? frame.sourcesNotAnswering ?? state.sourcesNotAnswering;
  const nextDoors = frame.doors !== undefined ? (frame.doors ?? []) : state.doors;

  return {
    state: {
      ...state,
      liveVersion: frame.liveVersion,
      room: nextRoom,
      devices: nextDevices,
      weather: nextWeather,
      sourcesNotAnswering: nextOutages,
      doors: nextDoors,
    },
    needsReload,
  };
}

/* Widget view-model helpers ------------------------------------------------------------------------------------ */

export interface RoomScreenLightWidget {
  deviceId: string;
  capabilityId: string;
  name: string;
  on: boolean;
  brightness: number | null;
  supportsBrightness: boolean;
  supportsColorTemp: boolean;
  supportsColor: boolean;
  available: boolean;
  stale: boolean;
  canAct: boolean;
  toggleAction: HouseRoomScreenAction;
}

export interface RoomScreenBlindWidget {
  deviceId: string;
  capabilityId: string;
  name: string;
  coverState: HouseCoverState | null;
  position: number | null;
  supportsPosition: boolean;
  supportsStop: boolean;
  available: boolean;
  stale: boolean;
  canAct: boolean;
  primaryAction: HouseRoomScreenAction;
  openAction: HouseRoomScreenAction;
  closeAction: HouseRoomScreenAction;
  stopAction: HouseRoomScreenAction | null;
}

export interface RoomScreenDoorCommandWidget {
  command: HouseRoomScreenDoorCommand;
  /** Asked about on the screen first (open, unlock). */
  confirm: boolean;
}

export interface RoomScreenDoorWidget {
  deviceId: string;
  capabilityId: string;
  name: string;
  roomName: string | null;
  doorKind: HouseDoorKind;
  open: boolean | null;
  locked: boolean | null;
  available: boolean;
  stale: boolean;
  canAct: boolean;
  commands: RoomScreenDoorCommandWidget[];
}

export interface RoomScreenWidgetModel {
  unassigned: boolean;
  roomName: string | null;
  lights: RoomScreenLightWidget[];
  blinds: RoomScreenBlindWidget[];
  scenes: HouseRoomScreenScene[];
  weather: HouseOutsideWeather | null;
  camera: HouseRoomScreenCamera | null;
  outages: HouseSourceNotAnswering[];
  doors: RoomScreenDoorWidget[];
  pickedScenes: HouseRoomScreenPickedScene[];
  calendar: HouseRoomScreenCalendar | null;
}

const ROOM_SCREEN_DOOR_COMMANDS: ReadonlySet<string> = new Set(['lock', 'unlock', 'open', 'close', 'stop']);

/** The doors the owner put on the screen as tiles: their state and the commands the screen may send now. */
export function roomScreenDoorWidgets(doors: readonly HouseDoorSummary[]): RoomScreenDoorWidget[] {
  return doors.map((door) => {
    const commands = door.actions
      .filter((a) => ROOM_SCREEN_DOOR_COMMANDS.has(a.kind))
      .map((a) => ({
        command: a.kind as HouseRoomScreenDoorCommand,
        confirm: HOUSE_ROOM_SCREEN_CONFIRMED_COMMANDS.has(a.kind),
      }));
    return {
      deviceId: door.deviceId,
      capabilityId: door.capabilityId,
      name: door.name,
      roomName: door.roomName,
      doorKind: door.doorKind,
      open: door.open,
      locked: door.locked,
      available: door.available,
      stale: door.stale,
      canAct: door.canAct && door.available && commands.length > 0,
      commands,
    };
  });
}

function widgetLabel(dev: ProjectedHouseDevice, cap: ProjectedHouseCapability, kindCount: number): string {
  if (kindCount <= 1 || cap.name.toLowerCase() === dev.name.toLowerCase()) return dev.name;
  return `${dev.name} · ${cap.name}`;
}

/** Projects `HouseRoomScreenState` into flat light, blind, scene, weather, camera, and outage models for rendering. */
export function roomScreenWidgets(state: HouseRoomScreenState): RoomScreenWidgetModel {
  const lights: RoomScreenLightWidget[] = [];
  const blinds: RoomScreenBlindWidget[] = [];

  for (const dev of state.devices) {
    const lightCaps = dev.capabilities.filter((c) => c.kind === 'light');
    for (const cap of lightCaps) {
      const isOn = cap.state.on === true;
      lights.push({
        deviceId: dev.id,
        capabilityId: cap.id,
        name: widgetLabel(dev, cap, lightCaps.length),
        on: isOn,
        brightness: typeof cap.state.brightness === 'number' ? Math.round(cap.state.brightness) : null,
        supportsBrightness: cap.meta.supportsBrightness === true,
        supportsColorTemp: cap.meta.supportsColorTemp === true,
        supportsColor: cap.meta.supportsColor === true,
        available: dev.available && cap.available,
        stale: dev.stale || cap.state.stale,
        canAct: cap.canAct && !cap.readOnly && dev.available && cap.available,
        toggleAction: { kind: 'toggle' },
      });
    }

    const blindCaps = dev.capabilities.filter((c) => c.kind === 'cover' && !c.meta.doorKind);
    for (const cap of blindCaps) {
      const cs = cap.state.coverState ?? null;
      const isOpen = cs === 'open' || cs === 'opening';
      const openAction: HouseRoomScreenAction = { kind: 'set_cover', command: 'open' };
      const closeAction: HouseRoomScreenAction = { kind: 'set_cover', command: 'close' };
      const stopAction: HouseRoomScreenAction | null = cap.meta.supportsStop
        ? { kind: 'set_cover', command: 'stop' }
        : null;
      blinds.push({
        deviceId: dev.id,
        capabilityId: cap.id,
        name: widgetLabel(dev, cap, blindCaps.length),
        coverState: cs,
        position: typeof cap.state.position === 'number' ? Math.round(cap.state.position) : null,
        supportsPosition: cap.meta.supportsPosition === true,
        supportsStop: cap.meta.supportsStop === true,
        available: dev.available && cap.available,
        stale: dev.stale || cap.state.stale,
        canAct: cap.canAct && !cap.readOnly && dev.available && cap.available,
        primaryAction: isOpen ? closeAction : openAction,
        openAction,
        closeAction,
        stopAction,
      });
    }
  }

  return {
    unassigned: state.room === null,
    roomName: state.room?.name ?? state.screen.roomName,
    lights,
    blinds,
    scenes: state.scenes,
    weather: state.weather,
    camera: state.camera,
    outages: state.sourcesNotAnswering,
    doors: roomScreenDoorWidgets(state.doors ?? []),
    pickedScenes: state.pickedScenes ?? [],
    calendar: state.calendar ?? null,
  };
}

/* Fixture data ------------------------------------------------------------------------------------------------- */

export const FIXTURE_ROOM_SCREEN_STATE: HouseRoomScreenState = {
  screen: {
    id: 'hrs_kitchen01',
    name: 'Kitchen tablet',
    roomId: 'hrm_kitchen01',
    roomName: 'Kitchen',
  },
  burrowId: 'bur_example01',
  houseId: 'hse_example01',
  houseName: 'Maple House',
  serverStartId: 'srv_fixture01',
  revision: 4,
  liveVersion: 18,
  now: '2026-10-21T19:50:00.000Z',
  timeZone: 'Europe/Amsterdam',
  room: {
    id: 'hrm_kitchen01',
    groupId: 'hgp_ground01',
    name: 'Kitchen',
    icon: null,
    position: 0,
    lightsOn: 1,
    lightsTotal: 2,
    temperature: 21.4,
    tempUnit: 'C',
    humidity: 47,
    status: null,
    deviceCount: 3,
    stale: false,
  },
  devices: [
    {
      id: 'hdv_klight01',
      placement: 'room',
      roomId: 'hrm_kitchen01',
      name: 'Ceiling lights',
      available: true,
      stale: false,
      extraReadingCount: 0,
      capabilities: [
        {
          id: 'hcp_klight01',
          kind: 'light',
          name: 'Ceiling lights',
          available: true,
          readOnly: false,
          canAct: true,
          meta: {
            deviceClass: null,
            unit: null,
            min: null,
            max: null,
            step: null,
            supportsBrightness: true,
            supportsColorTemp: true,
            minColorTempK: 2200,
            maxColorTempK: 6500,
          },
          state: {
            available: true,
            stale: false,
            lastChanged: '2026-10-21T19:12:00.000Z',
            on: true,
            brightness: 75,
            colorTempK: 3000,
          },
        },
      ],
    },
    {
      id: 'hdv_klight02',
      placement: 'room',
      roomId: 'hrm_kitchen01',
      name: 'Counter strip',
      available: true,
      stale: false,
      extraReadingCount: 0,
      capabilities: [
        {
          id: 'hcp_klight02',
          kind: 'light',
          name: 'Counter strip',
          available: true,
          readOnly: false,
          canAct: true,
          meta: {
            deviceClass: null,
            unit: null,
            min: null,
            max: null,
            step: null,
            supportsBrightness: true,
          },
          state: {
            available: true,
            stale: false,
            lastChanged: '2026-10-21T18:00:00.000Z',
            on: false,
          },
        },
      ],
    },
    {
      id: 'hdv_kblind01',
      placement: 'room',
      roomId: 'hrm_kitchen01',
      name: 'Garden blind',
      available: true,
      stale: false,
      extraReadingCount: 0,
      capabilities: [
        {
          id: 'hcp_kblind01',
          kind: 'cover',
          name: 'Garden blind',
          available: true,
          readOnly: false,
          canAct: true,
          meta: {
            deviceClass: 'blind',
            unit: null,
            min: null,
            max: null,
            step: null,
            supportsPosition: true,
            supportsStop: true,
          },
          state: {
            available: true,
            stale: false,
            lastChanged: '2026-10-21T17:30:00.000Z',
            coverState: 'open',
            position: 60,
          },
        },
      ],
    },
  ],
  scenes: [
    {
      id: 'hsc_cooking01',
      name: 'Cooking',
      roomId: 'hrm_kitchen01',
      actionCount: 2,
    },
  ],
  weather: {
    temp: 14,
    unit: 'C',
    condition: 'partlycloudy',
    source: 'homeassistant',
  },
  camera: {
    deviceId: 'hdv_frontcam01',
    name: 'Front door camera',
    imageRef: 'aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbb',
    available: true,
  },
  sourcesNotAnswering: [],
  doors: [
    {
      deviceId: 'hdv_gate01',
      capabilityId: 'hcp_gate01',
      roomId: null,
      roomName: 'Garden',
      name: 'Gate',
      doorKind: 'cover',
      open: false,
      locked: null,
      alarmState: null,
      needsCode: false,
      available: true,
      stale: false,
      canAct: true,
      actions: [
        { kind: 'open', asksFirst: true },
        { kind: 'close', asksFirst: false },
      ],
    },
    {
      deviceId: 'hdv_frontlock01',
      capabilityId: 'hcp_frontlock01',
      roomId: null,
      roomName: 'Hall',
      name: 'Front door',
      doorKind: 'lock',
      open: null,
      locked: true,
      alarmState: null,
      needsCode: false,
      available: true,
      stale: false,
      canAct: true,
      actions: [{ kind: 'unlock', asksFirst: true }],
    },
  ],
  pickedScenes: [
    { id: 'hsc_morning01', name: 'Good morning', roomName: null, actionCount: 6 },
    { id: 'hsc_evening01', name: 'Good evening', roomName: null, actionCount: 9 },
  ],
  calendar: {
    name: 'Family',
    events: [
      {
        start: '2026-10-21T20:30:00.000Z',
        end: '2026-10-21T21:00:00.000Z',
        allDay: false,
        title: 'Put the bins out',
      },
      { start: '2026-10-22', end: '2026-10-23', allDay: true, title: 'Mara’s birthday' },
      {
        start: '2026-10-22T06:15:00.000Z',
        end: '2026-10-22T07:00:00.000Z',
        allDay: false,
        title: 'Tijn’s swimming lesson',
      },
      {
        start: '2026-10-22T16:30:00.000Z',
        end: '2026-10-22T18:00:00.000Z',
        allDay: false,
        title: 'Dinner at Anna’s',
      },
    ],
    problem: null,
  },
};
