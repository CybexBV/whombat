// Protobuf decoders for ESPHome ListEntities*Response messages (`api.proto`).
import {
  type AlarmControlPanelEntity,
  type BinarySensorEntity,
  type ButtonEntity,
  type CameraEntity,
  type ClimateEntity,
  type CoverEntity,
  type EsphomeEntity,
  type EventEntity,
  type FanEntity,
  type LightEntity,
  type LockEntity,
  type MediaPlayerEntity,
  MSG,
  type NumberEntity,
  type SelectEntity,
  type SensorEntity,
  type SirenEntity,
  type SwitchEntity,
  type TextEntity,
  type TextSensorEntity,
  type ValveEntity,
} from './messages.js';
import { ProtoReader } from './protobuf.js';

// ---------------------------------------------------------------------------------------------------------------
// Entity list decoders
// ---------------------------------------------------------------------------------------------------------------

export function decodeListEntityMessage(messageId: number, buf: Uint8Array): EsphomeEntity | null {
  switch (messageId) {
    case MSG.ListEntitiesBinarySensorResponse:
      return decodeListBinarySensor(buf);
    case MSG.ListEntitiesCoverResponse:
      return decodeListCover(buf);
    case MSG.ListEntitiesFanResponse:
      return decodeListFan(buf);
    case MSG.ListEntitiesLightResponse:
      return decodeListLight(buf);
    case MSG.ListEntitiesSensorResponse:
      return decodeListSensor(buf);
    case MSG.ListEntitiesSwitchResponse:
      return decodeListSwitch(buf);
    case MSG.ListEntitiesTextSensorResponse:
      return decodeListTextSensor(buf);
    case MSG.ListEntitiesCameraResponse:
      return decodeListCamera(buf);
    case MSG.ListEntitiesClimateResponse:
      return decodeListClimate(buf);
    case MSG.ListEntitiesNumberResponse:
      return decodeListNumber(buf);
    case MSG.ListEntitiesSelectResponse:
      return decodeListSelect(buf);
    case MSG.ListEntitiesSirenResponse:
      return decodeListSiren(buf);
    case MSG.ListEntitiesLockResponse:
      return decodeListLock(buf);
    case MSG.ListEntitiesButtonResponse:
      return decodeListButton(buf);
    case MSG.ListEntitiesMediaPlayerResponse:
      return decodeListMediaPlayer(buf);
    case MSG.ListEntitiesAlarmControlPanelResponse:
      return decodeListAlarmControlPanel(buf);
    case MSG.ListEntitiesTextResponse:
      return decodeListText(buf);
    case MSG.ListEntitiesEventResponse:
      return decodeListEvent(buf);
    case MSG.ListEntitiesValveResponse:
      return decodeListValve(buf);
    default:
      return null;
  }
}

function decodeListBinarySensor(buf: Uint8Array): BinarySensorEntity {
  const r = new ProtoReader(buf);
  const out: BinarySensorEntity = {
    type: 'binary_sensor',
    objectId: '',
    key: 0,
    name: '',
    deviceClass: '',
    isStatusBinarySensor: false,
    disabledByDefault: false,
    entityCategory: 0,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 5:
        out.deviceClass = r.readString();
        break;
      case 6:
        out.isStatusBinarySensor = r.readBool();
        break;
      case 7:
        out.disabledByDefault = r.readBool();
        break;
      case 9:
        out.entityCategory = r.readUint32();
        break;
      case 10:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListCover(buf: Uint8Array): CoverEntity {
  const r = new ProtoReader(buf);
  const out: CoverEntity = {
    type: 'cover',
    objectId: '',
    key: 0,
    name: '',
    assumedState: false,
    supportsPosition: false,
    supportsTilt: false,
    supportsStop: false,
    deviceClass: '',
    disabledByDefault: false,
    entityCategory: 0,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 5:
        out.assumedState = r.readBool();
        break;
      case 6:
        out.supportsPosition = r.readBool();
        break;
      case 7:
        out.supportsTilt = r.readBool();
        break;
      case 8:
        out.deviceClass = r.readString();
        break;
      case 9:
        out.disabledByDefault = r.readBool();
        break;
      case 11:
        out.entityCategory = r.readUint32();
        break;
      case 12:
        out.supportsStop = r.readBool();
        break;
      case 13:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListFan(buf: Uint8Array): FanEntity {
  const r = new ProtoReader(buf);
  const out: FanEntity = {
    type: 'fan',
    objectId: '',
    key: 0,
    name: '',
    supportsOscillation: false,
    supportsSpeed: false,
    supportsDirection: false,
    supportedSpeedCount: 0,
    disabledByDefault: false,
    entityCategory: 0,
    supportedPresetModes: [],
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 5:
        out.supportsOscillation = r.readBool();
        break;
      case 6:
        out.supportsSpeed = r.readBool();
        break;
      case 7:
        out.supportsDirection = r.readBool();
        break;
      case 8:
        out.supportedSpeedCount = r.readInt32();
        break;
      case 9:
        out.disabledByDefault = r.readBool();
        break;
      case 11:
        out.entityCategory = r.readUint32();
        break;
      case 12:
        out.supportedPresetModes.push(r.readString());
        break;
      case 13:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListLight(buf: Uint8Array): LightEntity {
  const r = new ProtoReader(buf);
  const out: LightEntity = {
    type: 'light',
    objectId: '',
    key: 0,
    name: '',
    supportedColorModes: [],
    legacySupportsBrightness: false,
    legacySupportsRgb: false,
    legacySupportsWhiteValue: false,
    legacySupportsColorTemperature: false,
    minMireds: 0,
    maxMireds: 0,
    effects: [],
    disabledByDefault: false,
    entityCategory: 0,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 5:
        out.legacySupportsBrightness = r.readBool();
        break;
      case 6:
        out.legacySupportsRgb = r.readBool();
        break;
      case 7:
        out.legacySupportsWhiteValue = r.readBool();
        break;
      case 8:
        out.legacySupportsColorTemperature = r.readBool();
        break;
      case 9:
        out.minMireds = r.readFloat();
        break;
      case 10:
        out.maxMireds = r.readFloat();
        break;
      case 11:
        out.effects.push(r.readString());
        break;
      case 12:
        r.readRepeatedVarint(tag.wireType, out.supportedColorModes);
        break;
      case 13:
        out.disabledByDefault = r.readBool();
        break;
      case 15:
        out.entityCategory = r.readUint32();
        break;
      case 16:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListSensor(buf: Uint8Array): SensorEntity {
  const r = new ProtoReader(buf);
  const out: SensorEntity = {
    type: 'sensor',
    objectId: '',
    key: 0,
    name: '',
    unitOfMeasurement: '',
    accuracyDecimals: 0,
    deviceClass: '',
    stateClass: 0,
    disabledByDefault: false,
    entityCategory: 0,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.unitOfMeasurement = r.readString();
        break;
      case 7:
        out.accuracyDecimals = r.readInt32();
        break;
      case 9:
        out.deviceClass = r.readString();
        break;
      case 10:
        out.stateClass = r.readUint32();
        break;
      case 12:
        out.disabledByDefault = r.readBool();
        break;
      case 13:
        out.entityCategory = r.readUint32();
        break;
      case 14:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListSwitch(buf: Uint8Array): SwitchEntity {
  const r = new ProtoReader(buf);
  const out: SwitchEntity = {
    type: 'switch',
    objectId: '',
    key: 0,
    name: '',
    assumedState: false,
    disabledByDefault: false,
    entityCategory: 0,
    deviceClass: '',
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.assumedState = r.readBool();
        break;
      case 7:
        out.disabledByDefault = r.readBool();
        break;
      case 8:
        out.entityCategory = r.readUint32();
        break;
      case 9:
        out.deviceClass = r.readString();
        break;
      case 10:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListTextSensor(buf: Uint8Array): TextSensorEntity {
  const r = new ProtoReader(buf);
  const out: TextSensorEntity = {
    type: 'text_sensor',
    objectId: '',
    key: 0,
    name: '',
    disabledByDefault: false,
    entityCategory: 0,
    deviceClass: '',
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.entityCategory = r.readUint32();
        break;
      case 8:
        out.deviceClass = r.readString();
        break;
      case 9:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListCamera(buf: Uint8Array): CameraEntity {
  const r = new ProtoReader(buf);
  const out: CameraEntity = {
    type: 'camera',
    objectId: '',
    key: 0,
    name: '',
    disabledByDefault: false,
    entityCategory: 0,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 5:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.entityCategory = r.readUint32();
        break;
      case 8:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListClimate(buf: Uint8Array): ClimateEntity {
  const r = new ProtoReader(buf);
  const out: ClimateEntity = {
    type: 'climate',
    objectId: '',
    key: 0,
    name: '',
    supportsCurrentTemperature: false,
    supportsTwoPointTargetTemperature: false,
    supportsAction: false,
    supportedModes: [],
    visualMinTemperature: 0,
    visualMaxTemperature: 0,
    visualTargetTemperatureStep: 0,
    disabledByDefault: false,
    entityCategory: 0,
    deviceId: 0,
    featureFlags: 0,
    temperatureUnit: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 5:
        out.supportsCurrentTemperature = r.readBool();
        break;
      case 6:
        out.supportsTwoPointTargetTemperature = r.readBool();
        break;
      case 7:
        r.readRepeatedVarint(tag.wireType, out.supportedModes);
        break;
      case 8:
        out.visualMinTemperature = r.readFloat();
        break;
      case 9:
        out.visualMaxTemperature = r.readFloat();
        break;
      case 10:
        out.visualTargetTemperatureStep = r.readFloat();
        break;
      case 12:
        out.supportsAction = r.readBool();
        break;
      case 18:
        out.disabledByDefault = r.readBool();
        break;
      case 20:
        out.entityCategory = r.readUint32();
        break;
      case 26:
        out.deviceId = r.readUint32();
        break;
      case 27:
        out.featureFlags = r.readUint32();
        break;
      case 28:
        out.temperatureUnit = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListNumber(buf: Uint8Array): NumberEntity {
  const r = new ProtoReader(buf);
  const out: NumberEntity = {
    type: 'number',
    objectId: '',
    key: 0,
    name: '',
    minValue: 0,
    maxValue: 0,
    step: 0,
    disabledByDefault: false,
    entityCategory: 0,
    unitOfMeasurement: '',
    deviceClass: '',
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.minValue = r.readFloat();
        break;
      case 7:
        out.maxValue = r.readFloat();
        break;
      case 8:
        out.step = r.readFloat();
        break;
      case 9:
        out.disabledByDefault = r.readBool();
        break;
      case 10:
        out.entityCategory = r.readUint32();
        break;
      case 11:
        out.unitOfMeasurement = r.readString();
        break;
      case 13:
        out.deviceClass = r.readString();
        break;
      case 14:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListSelect(buf: Uint8Array): SelectEntity {
  const r = new ProtoReader(buf);
  const out: SelectEntity = {
    type: 'select',
    objectId: '',
    key: 0,
    name: '',
    options: [],
    disabledByDefault: false,
    entityCategory: 0,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.options.push(r.readString());
        break;
      case 7:
        out.disabledByDefault = r.readBool();
        break;
      case 8:
        out.entityCategory = r.readUint32();
        break;
      case 9:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListSiren(buf: Uint8Array): SirenEntity {
  const r = new ProtoReader(buf);
  const out: SirenEntity = {
    type: 'siren',
    objectId: '',
    key: 0,
    name: '',
    tones: [],
    supportsDuration: false,
    supportsVolume: false,
    disabledByDefault: false,
    entityCategory: 0,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.tones.push(r.readString());
        break;
      case 8:
        out.supportsDuration = r.readBool();
        break;
      case 9:
        out.supportsVolume = r.readBool();
        break;
      case 10:
        out.entityCategory = r.readUint32();
        break;
      case 11:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListText(buf: Uint8Array): TextEntity {
  const r = new ProtoReader(buf);
  const out: TextEntity = {
    type: 'text',
    objectId: '',
    key: 0,
    name: '',
    disabledByDefault: false,
    entityCategory: 0,
    minLength: 0,
    maxLength: 0,
    pattern: '',
    mode: 0,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.entityCategory = r.readUint32();
        break;
      case 8:
        out.minLength = r.readUint32();
        break;
      case 9:
        out.maxLength = r.readUint32();
        break;
      case 10:
        out.pattern = r.readString();
        break;
      case 11:
        out.mode = r.readUint32();
        break;
      case 12:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListLock(buf: Uint8Array): LockEntity {
  const r = new ProtoReader(buf);
  const out: LockEntity = {
    type: 'lock',
    objectId: '',
    key: 0,
    name: '',
    disabledByDefault: false,
    entityCategory: 0,
    assumedState: false,
    supportsOpen: false,
    requiresCode: false,
    codeFormat: '',
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.entityCategory = r.readUint32();
        break;
      case 8:
        out.assumedState = r.readBool();
        break;
      case 9:
        out.supportsOpen = r.readBool();
        break;
      case 10:
        out.requiresCode = r.readBool();
        break;
      case 11:
        out.codeFormat = r.readString();
        break;
      case 12:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListButton(buf: Uint8Array): ButtonEntity {
  const r = new ProtoReader(buf);
  const out: ButtonEntity = {
    type: 'button',
    objectId: '',
    key: 0,
    name: '',
    disabledByDefault: false,
    entityCategory: 0,
    deviceClass: '',
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.entityCategory = r.readUint32();
        break;
      case 8:
        out.deviceClass = r.readString();
        break;
      case 9:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListMediaPlayer(buf: Uint8Array): MediaPlayerEntity {
  const r = new ProtoReader(buf);
  const out: MediaPlayerEntity = {
    type: 'media_player',
    objectId: '',
    key: 0,
    name: '',
    disabledByDefault: false,
    entityCategory: 0,
    supportsPause: false,
    deviceId: 0,
    featureFlags: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.entityCategory = r.readUint32();
        break;
      case 8:
        out.supportsPause = r.readBool();
        break;
      case 10:
        out.deviceId = r.readUint32();
        break;
      case 11:
        out.featureFlags = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListAlarmControlPanel(buf: Uint8Array): AlarmControlPanelEntity {
  const r = new ProtoReader(buf);
  const out: AlarmControlPanelEntity = {
    type: 'alarm_control_panel',
    objectId: '',
    key: 0,
    name: '',
    disabledByDefault: false,
    entityCategory: 0,
    supportedFeatures: 0,
    requiresCode: false,
    requiresCodeToArm: false,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.entityCategory = r.readUint32();
        break;
      case 8:
        out.supportedFeatures = r.readUint32();
        break;
      case 9:
        out.requiresCode = r.readBool();
        break;
      case 10:
        out.requiresCodeToArm = r.readBool();
        break;
      case 11:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListEvent(buf: Uint8Array): EventEntity {
  const r = new ProtoReader(buf);
  const out: EventEntity = {
    type: 'event',
    objectId: '',
    key: 0,
    name: '',
    disabledByDefault: false,
    entityCategory: 0,
    deviceClass: '',
    eventTypes: [],
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.entityCategory = r.readUint32();
        break;
      case 8:
        out.deviceClass = r.readString();
        break;
      case 9:
        out.eventTypes.push(r.readString());
        break;
      case 10:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}

function decodeListValve(buf: Uint8Array): ValveEntity {
  const r = new ProtoReader(buf);
  const out: ValveEntity = {
    type: 'valve',
    objectId: '',
    key: 0,
    name: '',
    disabledByDefault: false,
    entityCategory: 0,
    deviceClass: '',
    assumedState: false,
    supportsPosition: false,
    supportsStop: false,
    deviceId: 0,
  };
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 1:
        out.objectId = r.readString();
        break;
      case 2:
        out.key = r.readFixed32();
        break;
      case 3:
        out.name = r.readString();
        break;
      case 6:
        out.disabledByDefault = r.readBool();
        break;
      case 7:
        out.entityCategory = r.readUint32();
        break;
      case 8:
        out.deviceClass = r.readString();
        break;
      case 9:
        out.assumedState = r.readBool();
        break;
      case 10:
        out.supportsPosition = r.readBool();
        break;
      case 11:
        out.supportsStop = r.readBool();
        break;
      case 12:
        out.deviceId = r.readUint32();
        break;
      default:
        r.skip(tag.wireType);
    }
  }
  return out;
}
