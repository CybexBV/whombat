// ESPHome native API message IDs, enums, TypeScript shapes, and Protobuf encoders/decoders
// matching `esphome/components/api/api.proto`.
import { ProtoReader, ProtoWriter } from './protobuf.js';

export const MSG = {
  HelloRequest: 1,
  HelloResponse: 2,
  AuthenticationRequest: 3,
  AuthenticationResponse: 4,
  DisconnectRequest: 5,
  DisconnectResponse: 6,
  PingRequest: 7,
  PingResponse: 8,
  DeviceInfoRequest: 9,
  DeviceInfoResponse: 10,
  ListEntitiesRequest: 11,
  ListEntitiesBinarySensorResponse: 12,
  ListEntitiesCoverResponse: 13,
  ListEntitiesFanResponse: 14,
  ListEntitiesLightResponse: 15,
  ListEntitiesSensorResponse: 16,
  ListEntitiesSwitchResponse: 17,
  ListEntitiesTextSensorResponse: 18,
  ListEntitiesDoneResponse: 19,
  SubscribeStatesRequest: 20,
  BinarySensorStateResponse: 21,
  CoverStateResponse: 22,
  FanStateResponse: 23,
  LightStateResponse: 24,
  SensorStateResponse: 25,
  SwitchStateResponse: 26,
  TextSensorStateResponse: 27,
  CoverCommandRequest: 30,
  FanCommandRequest: 31,
  LightCommandRequest: 32,
  SwitchCommandRequest: 33,
  GetTimeRequest: 36,
  GetTimeResponse: 37,
  ListEntitiesCameraResponse: 43,
  CameraImageResponse: 44,
  CameraImageRequest: 45,
  ListEntitiesClimateResponse: 46,
  ClimateStateResponse: 47,
  ClimateCommandRequest: 48,
  ListEntitiesNumberResponse: 49,
  NumberStateResponse: 50,
  NumberCommandRequest: 51,
  ListEntitiesSelectResponse: 52,
  SelectStateResponse: 53,
  SelectCommandRequest: 54,
  ListEntitiesSirenResponse: 55,
  SirenStateResponse: 56,
  SirenCommandRequest: 57,
  ListEntitiesLockResponse: 58,
  LockStateResponse: 59,
  LockCommandRequest: 60,
  ListEntitiesButtonResponse: 61,
  ButtonCommandRequest: 62,
  ListEntitiesMediaPlayerResponse: 63,
  MediaPlayerStateResponse: 64,
  MediaPlayerCommandRequest: 65,
  ListEntitiesAlarmControlPanelResponse: 94,
  AlarmControlPanelStateResponse: 95,
  AlarmControlPanelCommandRequest: 96,
  ListEntitiesTextResponse: 97,
  TextStateResponse: 98,
  TextCommandRequest: 99,
  ListEntitiesEventResponse: 107,
  EventResponse: 108,
  ListEntitiesValveResponse: 109,
  ValveStateResponse: 110,
  ValveCommandRequest: 111,
} as const;

export const EntityCategory = {
  None: 0,
  Config: 1,
  Diagnostic: 2,
} as const;
export type EntityCategoryValue = (typeof EntityCategory)[keyof typeof EntityCategory];

export const ColorMode = {
  Unknown: 0,
  OnOff: 1,
  LegacyBrightness: 2,
  Brightness: 3,
  White: 7,
  ColorTemperature: 11,
  ColdWarmWhite: 19,
  Rgb: 35,
  RgbWhite: 39,
  RgbColorTemperature: 47,
  RgbColdWarmWhite: 51,
} as const;

export const CoverOperation = {
  Idle: 0,
  IsOpening: 1,
  IsClosing: 2,
} as const;

export const ValveOperation = {
  Idle: 0,
  IsOpening: 1,
  IsClosing: 2,
} as const;

export const ClimateMode = {
  Off: 0,
  HeatCool: 1,
  Cool: 2,
  Heat: 3,
  FanOnly: 4,
  Dry: 5,
  Auto: 6,
} as const;

export const ClimateAction = {
  Off: 0,
  Cooling: 2,
  Heating: 3,
  Idle: 4,
  Drying: 5,
  Fan: 6,
  Defrosting: 7,
} as const;

export const ClimateFeature = {
  SupportsCurrentTemperature: 1 << 0,
  SupportsTwoPointTargetTemperature: 1 << 1,
  RequiresTwoPointTargetTemperature: 1 << 2,
  SupportsCurrentHumidity: 1 << 3,
  SupportsTargetHumidity: 1 << 4,
  SupportsAction: 1 << 5,
} as const;

export const TemperatureUnit = {
  Celsius: 0,
  Fahrenheit: 1,
  Kelvin: 2,
} as const;

export const LockState = {
  None: 0,
  Locked: 1,
  Unlocked: 2,
  Jammed: 3,
  Locking: 4,
  Unlocking: 5,
  Opening: 6,
  Open: 7,
} as const;

export const LockCommand = {
  Unlock: 0,
  Lock: 1,
  Open: 2,
} as const;

export const AlarmControlPanelState = {
  Disarmed: 0,
  ArmedHome: 1,
  ArmedAway: 2,
  ArmedNight: 3,
  ArmedVacation: 4,
  ArmedCustomBypass: 5,
  Pending: 6,
  Arming: 7,
  Disarming: 8,
  Triggered: 9,
} as const;

export const AlarmControlPanelCommand = {
  Disarm: 0,
  ArmAway: 1,
  ArmHome: 2,
  ArmNight: 3,
  ArmVacation: 4,
  ArmCustomBypass: 5,
  Trigger: 6,
} as const;

export const AlarmControlPanelFeature = {
  ArmHome: 1 << 0,
  ArmAway: 1 << 1,
  ArmNight: 1 << 2,
  Trigger: 1 << 3,
  ArmCustomBypass: 1 << 4,
  ArmVacation: 1 << 5,
} as const;

export const MediaPlayerState = {
  None: 0,
  Idle: 1,
  Playing: 2,
  Paused: 3,
  Announcing: 4,
  Off: 5,
  On: 6,
} as const;

export const MediaPlayerCommand = {
  Play: 0,
  Pause: 1,
  Stop: 2,
  Mute: 3,
  Unmute: 4,
  Toggle: 5,
  VolumeUp: 6,
  VolumeDown: 7,
  Enqueue: 8,
  RepeatOne: 9,
  RepeatOff: 10,
  ClearPlaylist: 11,
  TurnOn: 12,
  TurnOff: 13,
} as const;

export const MediaPlayerFeature = {
  Pause: 1 << 0,
  VolumeSet: 1 << 2,
  VolumeMute: 1 << 3,
  TurnOn: 1 << 7,
  TurnOff: 1 << 8,
  PlayMedia: 1 << 9,
  VolumeStep: 1 << 10,
  Stop: 1 << 12,
  Play: 1 << 14,
} as const;

export const TextMode = {
  Text: 0,
  Password: 1,
} as const;

export const DisconnectReason = {
  Unspecified: 0,
  ProvisioningClosed: 1,
} as const;
export type DisconnectReasonValue = (typeof DisconnectReason)[keyof typeof DisconnectReason];

// ---------------------------------------------------------------------------------------------------------------
// Base message types
// ---------------------------------------------------------------------------------------------------------------

export interface HelloResponseMsg {
  apiVersionMajor: number;
  apiVersionMinor: number;
  serverInfo: string;
  name: string;
  keepaliveInterval: number;
}

export interface AuthenticationResponseMsg {
  invalidPassword: boolean;
}

export interface DisconnectRequestMsg {
  reason: number;
}

export interface AreaInfoMsg {
  areaId: number;
  name: string;
}

export interface SubDeviceInfoMsg {
  deviceId: number;
  name: string;
  areaId: number;
  relation: number;
}

export interface DeviceInfoResponseMsg {
  usesPassword: boolean;
  name: string;
  macAddress: string;
  esphomeVersion: string;
  compilationTime: string;
  model: string;
  hasDeepSleep: boolean;
  projectName: string;
  projectVersion: string;
  manufacturer: string;
  friendlyName: string;
  suggestedArea: string;
  devices: SubDeviceInfoMsg[];
  areas: AreaInfoMsg[];
  area: AreaInfoMsg | null;
  apiEncryptionProvisionable: boolean;
}

// ---------------------------------------------------------------------------------------------------------------
// Entity descriptors (ListEntities*Response)
// ---------------------------------------------------------------------------------------------------------------

export interface BaseEntityInfo {
  objectId: string;
  key: number;
  name: string;
  disabledByDefault: boolean;
  entityCategory: number;
  deviceId: number;
}

export interface BinarySensorEntity extends BaseEntityInfo {
  type: 'binary_sensor';
  deviceClass: string;
  isStatusBinarySensor: boolean;
}

export interface CoverEntity extends BaseEntityInfo {
  type: 'cover';
  assumedState: boolean;
  supportsPosition: boolean;
  supportsTilt: boolean;
  supportsStop: boolean;
  deviceClass: string;
}

export interface FanEntity extends BaseEntityInfo {
  type: 'fan';
  supportsOscillation: boolean;
  supportsSpeed: boolean;
  supportsDirection: boolean;
  supportedSpeedCount: number;
  supportedPresetModes: string[];
}

export interface LightEntity extends BaseEntityInfo {
  type: 'light';
  supportedColorModes: number[];
  legacySupportsBrightness: boolean;
  legacySupportsRgb: boolean;
  legacySupportsWhiteValue: boolean;
  legacySupportsColorTemperature: boolean;
  minMireds: number;
  maxMireds: number;
  effects: string[];
}

export interface SensorEntity extends BaseEntityInfo {
  type: 'sensor';
  unitOfMeasurement: string;
  accuracyDecimals: number;
  deviceClass: string;
  stateClass: number;
}

export interface SwitchEntity extends BaseEntityInfo {
  type: 'switch';
  assumedState: boolean;
  deviceClass: string;
}

export interface TextSensorEntity extends BaseEntityInfo {
  type: 'text_sensor';
  deviceClass: string;
}

export interface CameraEntity extends BaseEntityInfo {
  type: 'camera';
}

export interface ClimateEntity extends BaseEntityInfo {
  type: 'climate';
  supportsCurrentTemperature: boolean;
  supportsTwoPointTargetTemperature: boolean;
  supportsAction: boolean;
  supportedModes: number[];
  visualMinTemperature: number;
  visualMaxTemperature: number;
  visualTargetTemperatureStep: number;
  featureFlags: number;
  temperatureUnit: number;
}

export interface NumberEntity extends BaseEntityInfo {
  type: 'number';
  minValue: number;
  maxValue: number;
  step: number;
  unitOfMeasurement: string;
  deviceClass: string;
}

export interface SelectEntity extends BaseEntityInfo {
  type: 'select';
  options: string[];
}

export interface SirenEntity extends BaseEntityInfo {
  type: 'siren';
  tones: string[];
  supportsDuration: boolean;
  supportsVolume: boolean;
}

export interface TextEntity extends BaseEntityInfo {
  type: 'text';
  minLength: number;
  maxLength: number;
  pattern: string;
  mode: number;
}

export interface LockEntity extends BaseEntityInfo {
  type: 'lock';
  assumedState: boolean;
  supportsOpen: boolean;
  requiresCode: boolean;
  codeFormat: string;
}

export interface ButtonEntity extends BaseEntityInfo {
  type: 'button';
  deviceClass: string;
}

export interface MediaPlayerEntity extends BaseEntityInfo {
  type: 'media_player';
  supportsPause: boolean;
  featureFlags: number;
}

export interface AlarmControlPanelEntity extends BaseEntityInfo {
  type: 'alarm_control_panel';
  supportedFeatures: number;
  requiresCode: boolean;
  requiresCodeToArm: boolean;
}

export interface EventEntity extends BaseEntityInfo {
  type: 'event';
  deviceClass: string;
  eventTypes: string[];
}

export interface ValveEntity extends BaseEntityInfo {
  type: 'valve';
  deviceClass: string;
  assumedState: boolean;
  supportsPosition: boolean;
  supportsStop: boolean;
}

export type EsphomeEntity =
  | BinarySensorEntity
  | CoverEntity
  | FanEntity
  | LightEntity
  | SensorEntity
  | SwitchEntity
  | TextSensorEntity
  | CameraEntity
  | ClimateEntity
  | NumberEntity
  | SelectEntity
  | SirenEntity
  | TextEntity
  | LockEntity
  | ButtonEntity
  | MediaPlayerEntity
  | AlarmControlPanelEntity
  | EventEntity
  | ValveEntity;

// ---------------------------------------------------------------------------------------------------------------
// State & event responses
// ---------------------------------------------------------------------------------------------------------------

export type EsphomeStateMessage =
  | { type: 'binary_sensor'; key: number; deviceId: number; state: boolean; missingState: boolean }
  | {
      type: 'cover';
      key: number;
      deviceId: number;
      legacyState: number;
      position: number;
      tilt: number;
      currentOperation: number;
    }
  | {
      type: 'fan';
      key: number;
      deviceId: number;
      state: boolean;
      oscillating: boolean;
      direction: number;
      speedLevel: number;
      presetMode: string;
    }
  | {
      type: 'light';
      key: number;
      deviceId: number;
      state: boolean;
      brightness: number;
      colorMode: number;
      colorBrightness: number;
      red: number;
      green: number;
      blue: number;
      white: number;
      colorTemperature: number;
      coldWhite: number;
      warmWhite: number;
      effect: string;
    }
  | { type: 'sensor'; key: number; deviceId: number; state: number; missingState: boolean }
  | { type: 'switch'; key: number; deviceId: number; state: boolean; missingState: boolean }
  | { type: 'text_sensor'; key: number; deviceId: number; state: string; missingState: boolean }
  | {
      type: 'climate';
      key: number;
      deviceId: number;
      mode: number;
      currentTemperature: number;
      targetTemperature: number;
      action: number;
      missingState: boolean;
    }
  | { type: 'number'; key: number; deviceId: number; state: number; missingState: boolean }
  | { type: 'select'; key: number; deviceId: number; state: string; missingState: boolean }
  | { type: 'siren'; key: number; deviceId: number; state: boolean }
  | { type: 'text'; key: number; deviceId: number; state: string; missingState: boolean }
  | { type: 'lock'; key: number; deviceId: number; state: number }
  | {
      type: 'media_player';
      key: number;
      deviceId: number;
      state: number;
      volume: number;
      muted: boolean;
    }
  | { type: 'alarm_control_panel'; key: number; deviceId: number; state: number }
  | { type: 'event'; key: number; deviceId: number; eventType: string }
  | { type: 'valve'; key: number; deviceId: number; position: number; currentOperation: number };

export interface CameraImageResponseMsg {
  key: number;
  deviceId: number;
  data: Uint8Array;
  done: boolean;
}

// ---------------------------------------------------------------------------------------------------------------
// Base encoders & decoders
// ---------------------------------------------------------------------------------------------------------------

export function encodeHelloRequest(clientInfo: string, major = 1, minor = 14): Uint8Array {
  return new ProtoWriter().string(1, clientInfo).uint32(2, major).uint32(3, minor).finish();
}

export function decodeHelloResponse(buf: Uint8Array): HelloResponseMsg {
  const r = new ProtoReader(buf);
  const out: HelloResponseMsg = {
    apiVersionMajor: 0,
    apiVersionMinor: 0,
    serverInfo: '',
    name: '',
    keepaliveInterval: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.apiVersionMajor = r.readUint32();
        break;
      case 2:
        out.apiVersionMinor = r.readUint32();
        break;
      case 3:
        out.serverInfo = r.readString();
        break;
      case 4:
        out.name = r.readString();
        break;
      case 5:
        out.keepaliveInterval = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

export function encodeAuthenticationRequest(password: string): Uint8Array {
  return new ProtoWriter().string(1, password).finish();
}

export function decodeAuthenticationResponse(buf: Uint8Array): AuthenticationResponseMsg {
  const r = new ProtoReader(buf);
  let invalidPassword = false;
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    if (tag.field === 1) invalidPassword = r.readBool();
    else r.skip(tag.wireType);
  }
  return { invalidPassword };
}

export function decodeDisconnectRequest(buf: Uint8Array): DisconnectRequestMsg {
  const r = new ProtoReader(buf);
  let reason = 0;
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    if (tag.field === 1) reason = r.readUint32();
    else r.skip(tag.wireType);
  }
  return { reason };
}

export function encodeGetTimeResponse(epochSeconds: number): Uint8Array {
  return new ProtoWriter().fixed32(1, epochSeconds >>> 0, true).finish();
}

function decodeAreaInfo(buf: Uint8Array): AreaInfoMsg {
  const r = new ProtoReader(buf);
  let areaId = 0;
  let name = '';
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    if (tag.field === 1) areaId = r.readUint32();
    else if (tag.field === 2) name = r.readString();
    else r.skip(tag.wireType);
  }
  return { areaId, name };
}

function decodeSubDeviceInfo(buf: Uint8Array): SubDeviceInfoMsg {
  const r = new ProtoReader(buf);
  let deviceId = 0;
  let name = '';
  let areaId = 0;
  let relation = 0;
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    if (tag.field === 1) deviceId = r.readUint32();
    else if (tag.field === 2) name = r.readString();
    else if (tag.field === 3) areaId = r.readUint32();
    else if (tag.field === 4) relation = r.readUint32();
    else r.skip(tag.wireType);
  }
  return { deviceId, name, areaId, relation };
}

export function decodeDeviceInfoResponse(buf: Uint8Array): DeviceInfoResponseMsg {
  const r = new ProtoReader(buf);
  const out: DeviceInfoResponseMsg = {
    usesPassword: false,
    name: '',
    macAddress: '',
    esphomeVersion: '',
    compilationTime: '',
    model: '',
    hasDeepSleep: false,
    projectName: '',
    projectVersion: '',
    manufacturer: '',
    friendlyName: '',
    suggestedArea: '',
    devices: [],
    areas: [],
    area: null,
    apiEncryptionProvisionable: false,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.usesPassword = r.readBool();
        break;
      case 2:
        out.name = r.readString();
        break;
      case 3:
        out.macAddress = r.readString();
        break;
      case 4:
        out.esphomeVersion = r.readString();
        break;
      case 5:
        out.compilationTime = r.readString();
        break;
      case 6:
        out.model = r.readString();
        break;
      case 7:
        out.hasDeepSleep = r.readBool();
        break;
      case 8:
        out.projectName = r.readString();
        break;
      case 9:
        out.projectVersion = r.readString();
        break;
      case 12:
        out.manufacturer = r.readString();
        break;
      case 13:
        out.friendlyName = r.readString();
        break;
      case 16:
        out.suggestedArea = r.readString();
        break;
      case 20:
        out.devices.push(decodeSubDeviceInfo(r.readBytes()));
        break;
      case 21:
        out.areas.push(decodeAreaInfo(r.readBytes()));
        break;
      case 22:
        out.area = decodeAreaInfo(r.readBytes());
        break;
      case 26:
        out.apiEncryptionProvisionable = r.readBool();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

export { decodeListEntityMessage } from './messages-entities.js';

// ---------------------------------------------------------------------------------------------------------------
// State & camera decoders
// ---------------------------------------------------------------------------------------------------------------

export function decodeStateMessage(messageId: number, buf: Uint8Array): EsphomeStateMessage | null {
  switch (messageId) {
    case MSG.BinarySensorStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = false;
      let missingState = false;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readBool();
        else if (tag.field === 3) missingState = r.readBool();
        else if (tag.field === 4) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'binary_sensor', key, deviceId, state, missingState };
    }
    case MSG.CoverStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let legacyState = 0;
      let position = 0;
      let tilt = 0;
      let currentOperation = 0;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) legacyState = r.readUint32();
        else if (tag.field === 3) position = r.readFloat();
        else if (tag.field === 4) tilt = r.readFloat();
        else if (tag.field === 5) currentOperation = r.readUint32();
        else if (tag.field === 6) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return {
        type: 'cover',
        key,
        deviceId,
        legacyState,
        position,
        tilt,
        currentOperation,
      };
    }
    case MSG.FanStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = false;
      let oscillating = false;
      let direction = 0;
      let speedLevel = 0;
      let presetMode = '';
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readBool();
        else if (tag.field === 3) oscillating = r.readBool();
        else if (tag.field === 5) direction = r.readUint32();
        else if (tag.field === 6) speedLevel = r.readInt32();
        else if (tag.field === 7) presetMode = r.readString();
        else if (tag.field === 8) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'fan', key, deviceId, state, oscillating, direction, speedLevel, presetMode };
    }
    case MSG.LightStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = false;
      let brightness = 0;
      let colorMode = 0;
      let colorBrightness = 0;
      let red = 0;
      let green = 0;
      let blue = 0;
      let white = 0;
      let colorTemperature = 0;
      let coldWhite = 0;
      let warmWhite = 0;
      let effect = '';
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        switch (tag.field) {
          case 1:
            key = r.readFixed32();
            break;
          case 2:
            state = r.readBool();
            break;
          case 3:
            brightness = r.readFloat();
            break;
          case 4:
            red = r.readFloat();
            break;
          case 5:
            green = r.readFloat();
            break;
          case 6:
            blue = r.readFloat();
            break;
          case 7:
            white = r.readFloat();
            break;
          case 8:
            colorTemperature = r.readFloat();
            break;
          case 9:
            effect = r.readString();
            break;
          case 10:
            colorBrightness = r.readFloat();
            break;
          case 11:
            colorMode = r.readUint32();
            break;
          case 12:
            coldWhite = r.readFloat();
            break;
          case 13:
            warmWhite = r.readFloat();
            break;
          case 14:
            deviceId = r.readUint32();
            break;
          default:
            r.skip(tag.wireType);
        }
      }
      return {
        type: 'light',
        key,
        deviceId,
        state,
        brightness,
        colorMode,
        colorBrightness,
        red,
        green,
        blue,
        white,
        colorTemperature,
        coldWhite,
        warmWhite,
        effect,
      };
    }
    case MSG.SensorStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = 0;
      let missingState = false;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readFloat();
        else if (tag.field === 3) missingState = r.readBool();
        else if (tag.field === 4) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'sensor', key, deviceId, state, missingState };
    }
    case MSG.SwitchStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = false;
      let deviceId = 0;
      let missingState = false;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readBool();
        else if (tag.field === 3) deviceId = r.readUint32();
        else if (tag.field === 4) missingState = r.readBool();
        else r.skip(tag.wireType);
      }
      return { type: 'switch', key, deviceId, state, missingState };
    }
    case MSG.TextSensorStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = '';
      let missingState = false;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readString();
        else if (tag.field === 3) missingState = r.readBool();
        else if (tag.field === 4) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'text_sensor', key, deviceId, state, missingState };
    }
    case MSG.ClimateStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let mode = 0;
      // Proto3 omits 0.0f on the wire; ESPHome writes NaN explicitly when a temperature is unknown.
      let currentTemperature = 0;
      let targetTemperature = 0;
      let action = 0;
      let deviceId = 0;
      let missingState = false;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) mode = r.readUint32();
        else if (tag.field === 3) currentTemperature = r.readFloat();
        else if (tag.field === 4) targetTemperature = r.readFloat();
        else if (tag.field === 8) action = r.readUint32();
        else if (tag.field === 16) deviceId = r.readUint32();
        else if (tag.field === 17) missingState = r.readBool();
        else r.skip(tag.wireType);
      }
      return {
        type: 'climate',
        key,
        deviceId,
        mode,
        currentTemperature,
        targetTemperature,
        action,
        missingState,
      };
    }
    case MSG.NumberStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = 0;
      let missingState = false;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readFloat();
        else if (tag.field === 3) missingState = r.readBool();
        else if (tag.field === 4) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'number', key, deviceId, state, missingState };
    }
    case MSG.SelectStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = '';
      let missingState = false;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readString();
        else if (tag.field === 3) missingState = r.readBool();
        else if (tag.field === 4) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'select', key, deviceId, state, missingState };
    }
    case MSG.SirenStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = false;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readBool();
        else if (tag.field === 3) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'siren', key, deviceId, state };
    }
    case MSG.TextStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = '';
      let missingState = false;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readString();
        else if (tag.field === 3) missingState = r.readBool();
        else if (tag.field === 4) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'text', key, deviceId, state, missingState };
    }
    case MSG.LockStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = 0;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readUint32();
        else if (tag.field === 3) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'lock', key, deviceId, state };
    }
    case MSG.MediaPlayerStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = 0;
      let volume = 0;
      let muted = false;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readUint32();
        else if (tag.field === 3) volume = r.readFloat();
        else if (tag.field === 4) muted = r.readBool();
        else if (tag.field === 5) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'media_player', key, deviceId, state, volume, muted };
    }
    case MSG.AlarmControlPanelStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let state = 0;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) state = r.readUint32();
        else if (tag.field === 3) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'alarm_control_panel', key, deviceId, state };
    }
    case MSG.EventResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let eventType = '';
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) eventType = r.readString();
        else if (tag.field === 3) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'event', key, deviceId, eventType };
    }
    case MSG.ValveStateResponse: {
      const r = new ProtoReader(buf);
      let key = 0;
      let position = 0;
      let currentOperation = 0;
      let deviceId = 0;
      for (let tag = r.readTag(); tag; tag = r.readTag()) {
        if (tag.field === 1) key = r.readFixed32();
        else if (tag.field === 2) position = r.readFloat();
        else if (tag.field === 3) currentOperation = r.readUint32();
        else if (tag.field === 4) deviceId = r.readUint32();
        else r.skip(tag.wireType);
      }
      return { type: 'valve', key, deviceId, position, currentOperation };
    }
    default:
      return null;
  }
}

export function decodeCameraImageResponse(buf: Uint8Array): CameraImageResponseMsg {
  const r = new ProtoReader(buf);
  let key = 0;
  let data: Uint8Array = new Uint8Array(0);
  let done = false;
  let deviceId = 0;
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    if (tag.field === 1) key = r.readFixed32();
    else if (tag.field === 2) data = new Uint8Array(r.readBytes());
    else if (tag.field === 3) done = r.readBool();
    else if (tag.field === 4) deviceId = r.readUint32();
    else r.skip(tag.wireType);
  }
  return { key, deviceId, data, done };
}

// ---------------------------------------------------------------------------------------------------------------
// Command encoders
// ---------------------------------------------------------------------------------------------------------------

export function encodeCameraImageRequest(single: boolean, stream = false): Uint8Array {
  return new ProtoWriter().bool(1, single).bool(2, stream).finish();
}

export function encodeLightCommand(cmd: {
  key: number;
  deviceId?: number;
  state?: boolean;
  brightness?: number;
  colorMode?: number;
  colorBrightness?: number;
  rgb?: [number, number, number];
  white?: number;
  colorTemperature?: number;
  coldWhite?: number;
  warmWhite?: number;
}): Uint8Array {
  const w = new ProtoWriter().fixed32(1, cmd.key, true);
  if (cmd.state !== undefined) {
    w.bool(2, true).bool(3, cmd.state, true);
  }
  if (cmd.brightness !== undefined) {
    w.bool(4, true).float(5, cmd.brightness, true);
  }
  if (cmd.rgb !== undefined) {
    w.bool(6, true).float(7, cmd.rgb[0], true).float(8, cmd.rgb[1], true).float(9, cmd.rgb[2], true);
  }
  if (cmd.white !== undefined) {
    w.bool(10, true).float(11, cmd.white, true);
  }
  if (cmd.colorTemperature !== undefined) {
    w.bool(12, true).float(13, cmd.colorTemperature, true);
  }
  if (cmd.colorBrightness !== undefined) {
    w.bool(20, true).float(21, cmd.colorBrightness, true);
  }
  if (cmd.colorMode !== undefined) {
    w.bool(22, true).uint32(23, cmd.colorMode, true);
  }
  if (cmd.coldWhite !== undefined) {
    w.bool(24, true).float(25, cmd.coldWhite, true);
  }
  if (cmd.warmWhite !== undefined) {
    w.bool(26, true).float(27, cmd.warmWhite, true);
  }
  if (cmd.deviceId) {
    w.uint32(28, cmd.deviceId);
  }
  return w.finish();
}

export function encodeSwitchCommand(key: number, state: boolean, deviceId = 0): Uint8Array {
  const w = new ProtoWriter().fixed32(1, key, true).bool(2, state, true);
  if (deviceId) w.uint32(3, deviceId);
  return w.finish();
}

export function encodeFanCommand(cmd: {
  key: number;
  deviceId?: number;
  state?: boolean;
  speedLevel?: number;
  presetMode?: string;
}): Uint8Array {
  const w = new ProtoWriter().fixed32(1, cmd.key, true);
  if (cmd.state !== undefined) {
    w.bool(2, true).bool(3, cmd.state, true);
  }
  if (cmd.speedLevel !== undefined) {
    w.bool(10, true).int32(11, cmd.speedLevel, true);
  }
  if (cmd.presetMode !== undefined) {
    w.bool(12, true).string(13, cmd.presetMode, true);
  }
  if (cmd.deviceId) w.uint32(14, cmd.deviceId);
  return w.finish();
}

export function encodeCoverCommand(cmd: {
  key: number;
  deviceId?: number;
  position?: number;
  tilt?: number;
  stop?: boolean;
  legacyCommand?: number;
}): Uint8Array {
  const w = new ProtoWriter().fixed32(1, cmd.key, true);
  if (cmd.legacyCommand !== undefined) {
    w.bool(2, true).uint32(3, cmd.legacyCommand, true);
  }
  if (cmd.position !== undefined) {
    w.bool(4, true).float(5, cmd.position, true);
  }
  if (cmd.tilt !== undefined) {
    w.bool(6, true).float(7, cmd.tilt, true);
  }
  if (cmd.stop) {
    w.bool(8, true);
  }
  if (cmd.deviceId) w.uint32(9, cmd.deviceId);
  return w.finish();
}

export function encodeClimateCommand(cmd: {
  key: number;
  deviceId?: number;
  mode?: number;
  targetTemperature?: number;
}): Uint8Array {
  const w = new ProtoWriter().fixed32(1, cmd.key, true);
  if (cmd.mode !== undefined) {
    w.bool(2, true).uint32(3, cmd.mode, true);
  }
  if (cmd.targetTemperature !== undefined) {
    w.bool(4, true).float(5, cmd.targetTemperature, true);
  }
  if (cmd.deviceId) w.uint32(24, cmd.deviceId);
  return w.finish();
}

export function encodeLockCommand(key: number, command: number, deviceId = 0): Uint8Array {
  const w = new ProtoWriter().fixed32(1, key, true).uint32(2, command, true);
  if (deviceId) w.uint32(5, deviceId);
  return w.finish();
}

export function encodeValveCommand(cmd: {
  key: number;
  deviceId?: number;
  position?: number;
  stop?: boolean;
}): Uint8Array {
  const w = new ProtoWriter().fixed32(1, cmd.key, true);
  if (cmd.position !== undefined) {
    w.bool(2, true).float(3, cmd.position, true);
  }
  if (cmd.stop) {
    w.bool(4, true);
  }
  if (cmd.deviceId) w.uint32(5, cmd.deviceId);
  return w.finish();
}

export function encodeButtonCommand(key: number, deviceId = 0): Uint8Array {
  const w = new ProtoWriter().fixed32(1, key, true);
  if (deviceId) w.uint32(2, deviceId);
  return w.finish();
}

export function encodeNumberCommand(key: number, state: number, deviceId = 0): Uint8Array {
  const w = new ProtoWriter().fixed32(1, key, true).float(2, state, true);
  if (deviceId) w.uint32(3, deviceId);
  return w.finish();
}

export function encodeSelectCommand(key: number, state: string, deviceId = 0): Uint8Array {
  const w = new ProtoWriter().fixed32(1, key, true).string(2, state, true);
  if (deviceId) w.uint32(3, deviceId);
  return w.finish();
}

export function encodeSirenCommand(cmd: {
  key: number;
  deviceId?: number;
  state?: boolean;
  tone?: string;
  duration?: number;
  volume?: number;
}): Uint8Array {
  const w = new ProtoWriter().fixed32(1, cmd.key, true);
  if (cmd.state !== undefined) {
    w.bool(2, true).bool(3, cmd.state, true);
  }
  if (cmd.tone !== undefined) {
    w.bool(4, true).string(5, cmd.tone, true);
  }
  if (cmd.duration !== undefined) {
    w.bool(6, true).uint32(7, cmd.duration, true);
  }
  if (cmd.volume !== undefined) {
    w.bool(8, true).float(9, cmd.volume, true);
  }
  if (cmd.deviceId) w.uint32(10, cmd.deviceId);
  return w.finish();
}

export function encodeTextCommand(key: number, state: string, deviceId = 0): Uint8Array {
  const w = new ProtoWriter().fixed32(1, key, true).string(2, state, true);
  if (deviceId) w.uint32(3, deviceId);
  return w.finish();
}

export function encodeAlarmControlPanelCommand(key: number, command: number, deviceId = 0): Uint8Array {
  const w = new ProtoWriter().fixed32(1, key, true).uint32(2, command, true);
  if (deviceId) w.uint32(4, deviceId);
  return w.finish();
}

export function encodeMediaPlayerCommand(cmd: {
  key: number;
  deviceId?: number;
  command?: number;
  volume?: number;
}): Uint8Array {
  const w = new ProtoWriter().fixed32(1, cmd.key, true);
  if (cmd.command !== undefined) {
    w.bool(2, true).uint32(3, cmd.command, true);
  }
  if (cmd.volume !== undefined) {
    w.bool(4, true).float(5, cmd.volume, true);
  }
  if (cmd.deviceId) w.uint32(10, cmd.deviceId);
  return w.finish();
}
