// Pure action validation and ESPHome command encoding for Whombat House actions.
import {
  type HouseActionCommand,
  type HouseActionErrorCode,
  type HouseCapabilityState,
  type HouseRgb,
  mixRgbWhite,
} from '@whombat/core';
import {
  CLIMATE_NAME_TO_MODE,
  clamp01,
  type EsphomeApiVersion,
  effectiveMediaPlayerFeatures,
  lightCapabilities,
} from './mapping.js';
import {
  AlarmControlPanelCommand,
  type AlarmControlPanelEntity,
  AlarmControlPanelFeature,
  type ClimateEntity,
  ClimateFeature,
  ClimateMode,
  ColorMode,
  type CoverEntity,
  type EsphomeEntity,
  encodeAlarmControlPanelCommand,
  encodeButtonCommand,
  encodeClimateCommand,
  encodeCoverCommand,
  encodeFanCommand,
  encodeLightCommand,
  encodeLockCommand,
  encodeMediaPlayerCommand,
  encodeNumberCommand,
  encodeSelectCommand,
  encodeSirenCommand,
  encodeSwitchCommand,
  encodeTextCommand,
  encodeValveCommand,
  type LightEntity,
  LockCommand,
  MediaPlayerCommand,
  type MediaPlayerEntity,
  MediaPlayerFeature,
  MSG,
} from './messages.js';

export type PlannedCommand =
  | { ok: true; messageId: number; payload: Uint8Array; recordPress?: boolean }
  | { ok: false; errorCode: HouseActionErrorCode; detail: string | null };

function fail(errorCode: HouseActionErrorCode, detail: string | null = null): PlannedCommand {
  return { ok: false, errorCode, detail };
}

function planLightAction(
  entity: LightEntity,
  currentState: HouseCapabilityState | null,
  action: HouseActionCommand,
): PlannedCommand {
  const lc = lightCapabilities(entity);
  const pickCtMode = (): number | undefined => {
    const modes = entity.supportedColorModes;
    if (modes.includes(ColorMode.ColorTemperature)) return ColorMode.ColorTemperature;
    if (modes.includes(ColorMode.ColdWarmWhite)) return ColorMode.ColdWarmWhite;
    if (modes.includes(ColorMode.RgbColorTemperature)) return ColorMode.RgbColorTemperature;
    if (modes.includes(ColorMode.RgbColdWarmWhite)) return ColorMode.RgbColdWarmWhite;
    return undefined;
  };
  const pickRgbMode = (): number | undefined => {
    const modes = entity.supportedColorModes;
    if (modes.includes(ColorMode.Rgb)) return ColorMode.Rgb;
    if (modes.includes(ColorMode.RgbWhite)) return ColorMode.RgbWhite;
    if (modes.includes(ColorMode.RgbColorTemperature)) return ColorMode.RgbColorTemperature;
    if (modes.includes(ColorMode.RgbColdWarmWhite)) return ColorMode.RgbColdWarmWhite;
    return undefined;
  };
  const pickRgbwMode = (): number | undefined => {
    const modes = entity.supportedColorModes;
    if (modes.includes(ColorMode.RgbWhite)) return ColorMode.RgbWhite;
    if (modes.includes(ColorMode.RgbColdWarmWhite)) return ColorMode.RgbColdWarmWhite;
    return undefined;
  };
  const applyRgbFields = (
    cmd: Parameters<typeof encodeLightCommand>[0],
    rgb: HouseRgb,
    white: number | undefined,
  ) => {
    if (white !== undefined) {
      const rgbwMode = pickRgbwMode();
      if (rgbwMode === ColorMode.RgbWhite || (rgbwMode === undefined && entity.legacySupportsWhiteValue)) {
        const maxRgb = Math.max(rgb[0], rgb[1], rgb[2]);
        if (maxRgb > 0) {
          cmd.rgb = [rgb[0] / maxRgb, rgb[1] / maxRgb, rgb[2] / maxRgb];
          cmd.colorBrightness = clamp01(maxRgb / 255);
        } else {
          cmd.rgb = [0, 0, 0];
          cmd.colorBrightness = 0;
        }
        cmd.white = clamp01(white / 255);
        if (rgbwMode !== undefined) cmd.colorMode = rgbwMode;
        return;
      }
      if (rgbwMode === ColorMode.RgbColdWarmWhite) {
        const maxRgb = Math.max(rgb[0], rgb[1], rgb[2]);
        if (maxRgb > 0) {
          cmd.rgb = [rgb[0] / maxRgb, rgb[1] / maxRgb, rgb[2] / maxRgb];
          cmd.colorBrightness = clamp01(maxRgb / 255);
        } else {
          cmd.rgb = [0, 0, 0];
          cmd.colorBrightness = 0;
        }
        const w = clamp01(white / 255);
        cmd.coldWhite = w;
        cmd.warmWhite = w;
        cmd.colorMode = rgbwMode;
        return;
      }
      const mixed = mixRgbWhite(rgb, white);
      cmd.rgb = [mixed[0] / 255, mixed[1] / 255, mixed[2] / 255];
      cmd.colorBrightness = 1;
      const rgbMode = pickRgbMode();
      if (rgbMode !== undefined) cmd.colorMode = rgbMode;
      return;
    }
    cmd.rgb = [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
    cmd.colorBrightness = 1;
    const rgbMode = pickRgbMode();
    if (rgbMode !== undefined) cmd.colorMode = rgbMode;
  };
  const buildColorTempFields = (colorTempK: number) => {
    let mireds = 1_000_000 / colorTempK;
    if (entity.minMireds > 0 && mireds < entity.minMireds) mireds = entity.minMireds;
    if (entity.maxMireds > 0 && mireds > entity.maxMireds) mireds = entity.maxMireds;
    const mode = pickCtMode();
    const extra: { colorMode?: number; colorTemperature: number; coldWhite?: number; warmWhite?: number } = {
      colorTemperature: mireds,
    };
    if (mode !== undefined) extra.colorMode = mode;
    if (
      (mode === ColorMode.ColdWarmWhite || mode === ColorMode.RgbColdWarmWhite) &&
      entity.minMireds > 0 &&
      entity.maxMireds > entity.minMireds
    ) {
      const warm = clamp01((mireds - entity.minMireds) / (entity.maxMireds - entity.minMireds));
      extra.warmWhite = warm;
      extra.coldWhite = 1 - warm;
    }
    return extra;
  };

  switch (action.kind) {
    case 'turn_on': {
      const cmd: Parameters<typeof encodeLightCommand>[0] = {
        key: entity.key,
        deviceId: entity.deviceId,
        state: true,
      };
      if (action.brightness !== undefined) {
        if (!lc.supportsBrightness) return fail('unsupported');
        cmd.brightness = clamp01(action.brightness / 100);
      }
      if (action.colorTempK !== undefined) {
        if (!lc.supportsColorTemp) return fail('unsupported');
        Object.assign(cmd, buildColorTempFields(action.colorTempK));
      }
      if (action.rgb !== undefined) {
        if (!lc.supportsColor) return fail('unsupported');
        applyRgbFields(cmd, action.rgb, action.white);
      }
      return { ok: true, messageId: MSG.LightCommandRequest, payload: encodeLightCommand(cmd) };
    }
    case 'turn_off':
      return {
        ok: true,
        messageId: MSG.LightCommandRequest,
        payload: encodeLightCommand({ key: entity.key, deviceId: entity.deviceId, state: false }),
      };
    case 'toggle': {
      if (currentState?.on === null || currentState?.on === undefined) return fail('unknown_state');
      return {
        ok: true,
        messageId: MSG.LightCommandRequest,
        payload: encodeLightCommand({ key: entity.key, deviceId: entity.deviceId, state: !currentState.on }),
      };
    }
    case 'set_brightness': {
      if (!lc.supportsBrightness) return fail('unsupported');
      const pct = Math.min(100, Math.max(0, action.brightness));
      return {
        ok: true,
        messageId: MSG.LightCommandRequest,
        payload:
          pct === 0
            ? encodeLightCommand({ key: entity.key, deviceId: entity.deviceId, state: false })
            : encodeLightCommand({
                key: entity.key,
                deviceId: entity.deviceId,
                state: true,
                brightness: pct / 100,
              }),
      };
    }
    case 'set_color_temp': {
      if (!lc.supportsColorTemp) return fail('unsupported');
      return {
        ok: true,
        messageId: MSG.LightCommandRequest,
        payload: encodeLightCommand({
          key: entity.key,
          deviceId: entity.deviceId,
          state: true,
          ...buildColorTempFields(action.colorTempK),
        }),
      };
    }
    case 'set_color': {
      if (!lc.supportsColor) return fail('unsupported');
      const cmd: Parameters<typeof encodeLightCommand>[0] = {
        key: entity.key,
        deviceId: entity.deviceId,
        state: true,
      };
      applyRgbFields(cmd, action.rgb, action.white);
      return {
        ok: true,
        messageId: MSG.LightCommandRequest,
        payload: encodeLightCommand(cmd),
      };
    }
    default:
      return fail('unsupported');
  }
}

function planCoverAction(
  entity: CoverEntity,
  action: HouseActionCommand,
  apiVersion: EsphomeApiVersion,
): PlannedCommand {
  const isLegacyCover = apiVersion.major === 1 && apiVersion.minor < 1;
  const supportsStop = entity.supportsStop || (apiVersion.major === 1 && apiVersion.minor < 9);
  const openCmd = (): PlannedCommand => ({
    ok: true,
    messageId: MSG.CoverCommandRequest,
    payload: encodeCoverCommand({
      key: entity.key,
      deviceId: entity.deviceId,
      position: 1,
      ...(isLegacyCover ? { legacyCommand: 0 } : {}),
    }),
  });
  const closeCmd = (): PlannedCommand => ({
    ok: true,
    messageId: MSG.CoverCommandRequest,
    payload: encodeCoverCommand({
      key: entity.key,
      deviceId: entity.deviceId,
      position: 0,
      ...(isLegacyCover ? { legacyCommand: 1 } : {}),
    }),
  });
  const stopCmd = (): PlannedCommand => {
    if (!supportsStop) return fail('unsupported');
    return {
      ok: true,
      messageId: MSG.CoverCommandRequest,
      payload: encodeCoverCommand({
        key: entity.key,
        deviceId: entity.deviceId,
        stop: true,
        ...(isLegacyCover ? { legacyCommand: 2 } : {}),
      }),
    };
  };

  if (action.kind === 'door') {
    if (action.command === 'open') return openCmd();
    if (action.command === 'close') return closeCmd();
    if (action.command === 'stop') return stopCmd();
    return fail('unsupported');
  }

  if (action.kind !== 'set_cover') return fail('unsupported');

  if (action.position !== undefined || action.tilt !== undefined) {
    if (action.position !== undefined && !entity.supportsPosition) return fail('unsupported');
    if (action.tilt !== undefined && !entity.supportsTilt) return fail('unsupported');
    return {
      ok: true,
      messageId: MSG.CoverCommandRequest,
      payload: encodeCoverCommand({
        key: entity.key,
        deviceId: entity.deviceId,
        ...(action.position !== undefined ? { position: clamp01(action.position / 100) } : {}),
        ...(action.tilt !== undefined ? { tilt: clamp01(action.tilt / 100) } : {}),
      }),
    };
  }

  if (action.command === 'open') return openCmd();
  if (action.command === 'close') return closeCmd();
  if (action.command === 'stop') return stopCmd();
  return fail('unsupported');
}

function planClimateAction(entity: ClimateEntity, action: HouseActionCommand): PlannedCommand {
  switch (action.kind) {
    case 'set_temperature': {
      if ((entity.featureFlags & ClimateFeature.RequiresTwoPointTargetTemperature) !== 0) {
        return fail('unsupported');
      }
      if (!Number.isFinite(action.temperature)) return fail('out_of_range');
      const hasRange = entity.visualMinTemperature !== 0 || entity.visualMaxTemperature !== 0;
      if (
        hasRange &&
        Number.isFinite(entity.visualMinTemperature) &&
        action.temperature < entity.visualMinTemperature - 1e-6
      ) {
        return fail('out_of_range');
      }
      if (
        hasRange &&
        Number.isFinite(entity.visualMaxTemperature) &&
        action.temperature > entity.visualMaxTemperature + 1e-6
      ) {
        return fail('out_of_range');
      }
      return {
        ok: true,
        messageId: MSG.ClimateCommandRequest,
        payload: encodeClimateCommand({
          key: entity.key,
          deviceId: entity.deviceId,
          targetTemperature: action.temperature,
        }),
      };
    }
    case 'set_climate_mode': {
      const mode = CLIMATE_NAME_TO_MODE[action.mode];
      if (mode === undefined) return fail('unsupported');
      if (entity.supportedModes.length > 0 && !entity.supportedModes.includes(mode)) {
        return fail('unsupported');
      }
      return {
        ok: true,
        messageId: MSG.ClimateCommandRequest,
        payload: encodeClimateCommand({ key: entity.key, deviceId: entity.deviceId, mode }),
      };
    }
    case 'turn_off':
      return {
        ok: true,
        messageId: MSG.ClimateCommandRequest,
        payload: encodeClimateCommand({ key: entity.key, deviceId: entity.deviceId, mode: ClimateMode.Off }),
      };
    case 'turn_on': {
      const preferred = [ClimateMode.Heat, ClimateMode.HeatCool, ClimateMode.Auto, ClimateMode.Cool];
      const chosen =
        preferred.find((m) => entity.supportedModes.includes(m)) ??
        entity.supportedModes.find((m) => m !== ClimateMode.Off);
      if (chosen === undefined) return fail('unsupported');
      return {
        ok: true,
        messageId: MSG.ClimateCommandRequest,
        payload: encodeClimateCommand({ key: entity.key, deviceId: entity.deviceId, mode: chosen }),
      };
    }
    default:
      return fail('unsupported');
  }
}

function planAlarmAction(entity: AlarmControlPanelEntity, action: HouseActionCommand): PlannedCommand {
  if (action.kind !== 'door') return fail('not_allowed');
  if (entity.requiresCode) return fail('needs_code');

  switch (action.command) {
    case 'arm_home':
      if (entity.requiresCodeToArm) return fail('needs_code');
      if ((entity.supportedFeatures & AlarmControlPanelFeature.ArmHome) === 0) return fail('unsupported');
      return {
        ok: true,
        messageId: MSG.AlarmControlPanelCommandRequest,
        payload: encodeAlarmControlPanelCommand(
          entity.key,
          AlarmControlPanelCommand.ArmHome,
          entity.deviceId,
        ),
      };
    case 'arm_away':
      if (entity.requiresCodeToArm) return fail('needs_code');
      if ((entity.supportedFeatures & AlarmControlPanelFeature.ArmAway) === 0) return fail('unsupported');
      return {
        ok: true,
        messageId: MSG.AlarmControlPanelCommandRequest,
        payload: encodeAlarmControlPanelCommand(
          entity.key,
          AlarmControlPanelCommand.ArmAway,
          entity.deviceId,
        ),
      };
    case 'disarm':
      return {
        ok: true,
        messageId: MSG.AlarmControlPanelCommandRequest,
        payload: encodeAlarmControlPanelCommand(entity.key, AlarmControlPanelCommand.Disarm, entity.deviceId),
      };
    default:
      return fail('unsupported');
  }
}

function planMediaPlayerAction(
  entity: MediaPlayerEntity,
  currentState: HouseCapabilityState | null,
  action: HouseActionCommand,
): PlannedCommand {
  const features = effectiveMediaPlayerFeatures(entity);
  const supportsPause = (features & MediaPlayerFeature.Pause) !== 0;
  const supportsVolumeSet = (features & MediaPlayerFeature.VolumeSet) !== 0;
  const supportsMute = (features & MediaPlayerFeature.VolumeMute) !== 0;
  const supportsTurnOn = (features & MediaPlayerFeature.TurnOn) !== 0;
  const supportsTurnOff = (features & MediaPlayerFeature.TurnOff) !== 0;

  switch (action.kind) {
    case 'turn_on': {
      const command =
        currentState?.mediaState === 'off' && supportsTurnOn
          ? MediaPlayerCommand.TurnOn
          : MediaPlayerCommand.Play;
      return {
        ok: true,
        messageId: MSG.MediaPlayerCommandRequest,
        payload: encodeMediaPlayerCommand({ key: entity.key, deviceId: entity.deviceId, command }),
      };
    }
    case 'turn_off': {
      const command = supportsTurnOff
        ? MediaPlayerCommand.TurnOff
        : supportsPause
          ? MediaPlayerCommand.Pause
          : MediaPlayerCommand.Stop;
      return {
        ok: true,
        messageId: MSG.MediaPlayerCommandRequest,
        payload: encodeMediaPlayerCommand({ key: entity.key, deviceId: entity.deviceId, command }),
      };
    }
    case 'toggle': {
      const isPlaying = currentState?.mediaState === 'playing';
      const command = isPlaying
        ? supportsPause
          ? MediaPlayerCommand.Pause
          : MediaPlayerCommand.Stop
        : MediaPlayerCommand.Play;
      return {
        ok: true,
        messageId: MSG.MediaPlayerCommandRequest,
        payload: encodeMediaPlayerCommand({ key: entity.key, deviceId: entity.deviceId, command }),
      };
    }
    case 'set_value': {
      if (typeof action.value === 'number') {
        if (!supportsVolumeSet) return fail('unsupported');
        if (!Number.isFinite(action.value) || action.value < 0 || action.value > 100) {
          return fail('out_of_range');
        }
        return {
          ok: true,
          messageId: MSG.MediaPlayerCommandRequest,
          payload: encodeMediaPlayerCommand({
            key: entity.key,
            deviceId: entity.deviceId,
            volume: action.value / 100,
          }),
        };
      }
      switch (action.value) {
        case 'play':
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.Play,
            }),
          };
        case 'pause':
          if (!supportsPause) return fail('unsupported');
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.Pause,
            }),
          };
        case 'stop':
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.Stop,
            }),
          };
        case 'mute':
          if (!supportsMute) return fail('unsupported');
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.Mute,
            }),
          };
        case 'unmute':
          if (!supportsMute) return fail('unsupported');
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.Unmute,
            }),
          };
        case 'toggle':
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.Toggle,
            }),
          };
        case 'volume_up':
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.VolumeUp,
            }),
          };
        case 'volume_down':
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.VolumeDown,
            }),
          };
        case 'turn_on':
          if (!supportsTurnOn) return fail('unsupported');
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.TurnOn,
            }),
          };
        case 'turn_off':
          if (!supportsTurnOff) return fail('unsupported');
          return {
            ok: true,
            messageId: MSG.MediaPlayerCommandRequest,
            payload: encodeMediaPlayerCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              command: MediaPlayerCommand.TurnOff,
            }),
          };
        default:
          return fail('unsupported');
      }
    }
    default:
      return fail('unsupported');
  }
}

/** Validates and encodes a `HouseActionCommand` for an ESPHome entity. Pure. */
export function planEsphomeAction(
  entity: EsphomeEntity,
  currentState: HouseCapabilityState | null,
  action: HouseActionCommand,
  apiVersion: EsphomeApiVersion = { major: 1, minor: 14 },
): PlannedCommand {
  switch (entity.type) {
    case 'sensor':
    case 'binary_sensor':
    case 'text_sensor':
    case 'camera':
    case 'event':
      return fail('read_only');

    case 'light':
      return planLightAction(entity, currentState, action);

    case 'switch': {
      if (action.kind === 'turn_on') {
        return {
          ok: true,
          messageId: MSG.SwitchCommandRequest,
          payload: encodeSwitchCommand(entity.key, true, entity.deviceId),
        };
      }
      if (action.kind === 'turn_off') {
        return {
          ok: true,
          messageId: MSG.SwitchCommandRequest,
          payload: encodeSwitchCommand(entity.key, false, entity.deviceId),
        };
      }
      if (action.kind === 'toggle') {
        if (currentState?.on === null || currentState?.on === undefined) return fail('unknown_state');
        return {
          ok: true,
          messageId: MSG.SwitchCommandRequest,
          payload: encodeSwitchCommand(entity.key, !currentState.on, entity.deviceId),
        };
      }
      if (action.kind === 'door' && action.command === 'open') {
        return {
          ok: true,
          messageId: MSG.SwitchCommandRequest,
          payload: encodeSwitchCommand(entity.key, true, entity.deviceId),
        };
      }
      return fail('unsupported');
    }

    case 'fan': {
      if (action.kind === 'turn_on') {
        return {
          ok: true,
          messageId: MSG.FanCommandRequest,
          payload: encodeFanCommand({ key: entity.key, deviceId: entity.deviceId, state: true }),
        };
      }
      if (action.kind === 'turn_off') {
        return {
          ok: true,
          messageId: MSG.FanCommandRequest,
          payload: encodeFanCommand({ key: entity.key, deviceId: entity.deviceId, state: false }),
        };
      }
      if (action.kind === 'toggle') {
        if (currentState?.on === null || currentState?.on === undefined) return fail('unknown_state');
        return {
          ok: true,
          messageId: MSG.FanCommandRequest,
          payload: encodeFanCommand({ key: entity.key, deviceId: entity.deviceId, state: !currentState.on }),
        };
      }
      if (action.kind === 'set_value') {
        if (typeof action.value === 'number') {
          if (!entity.supportsSpeed || entity.supportedSpeedCount <= 0) return fail('unsupported');
          if (!Number.isFinite(action.value) || action.value < 0 || action.value > 100) {
            return fail('out_of_range');
          }
          if (action.value === 0) {
            return {
              ok: true,
              messageId: MSG.FanCommandRequest,
              payload: encodeFanCommand({ key: entity.key, deviceId: entity.deviceId, state: false }),
            };
          }
          const level = Math.max(
            1,
            Math.min(
              entity.supportedSpeedCount,
              Math.round((action.value / 100) * entity.supportedSpeedCount),
            ),
          );
          return {
            ok: true,
            messageId: MSG.FanCommandRequest,
            payload: encodeFanCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              state: true,
              speedLevel: level,
            }),
          };
        }
        if (!entity.supportedPresetModes.includes(action.value)) return fail('unsupported');
        return {
          ok: true,
          messageId: MSG.FanCommandRequest,
          payload: encodeFanCommand({
            key: entity.key,
            deviceId: entity.deviceId,
            state: true,
            presetMode: action.value,
          }),
        };
      }
      return fail('unsupported');
    }

    case 'cover':
      return planCoverAction(entity, action, apiVersion);

    case 'climate':
      return planClimateAction(entity, action);

    case 'lock': {
      if (action.kind !== 'door') return fail('not_allowed');
      if (entity.requiresCode || entity.codeFormat.trim().length > 0) return fail('needs_code');
      if (action.command === 'lock') {
        return {
          ok: true,
          messageId: MSG.LockCommandRequest,
          payload: encodeLockCommand(entity.key, LockCommand.Lock, entity.deviceId),
        };
      }
      if (action.command === 'unlock') {
        return {
          ok: true,
          messageId: MSG.LockCommandRequest,
          payload: encodeLockCommand(entity.key, LockCommand.Unlock, entity.deviceId),
        };
      }
      if (action.command === 'open') {
        if (!entity.supportsOpen) return fail('unsupported');
        return {
          ok: true,
          messageId: MSG.LockCommandRequest,
          payload: encodeLockCommand(entity.key, LockCommand.Open, entity.deviceId),
        };
      }
      return fail('unsupported');
    }

    case 'valve': {
      if (action.kind === 'turn_on') {
        return {
          ok: true,
          messageId: MSG.ValveCommandRequest,
          payload: encodeValveCommand({ key: entity.key, deviceId: entity.deviceId, position: 1 }),
        };
      }
      if (action.kind === 'turn_off') {
        return {
          ok: true,
          messageId: MSG.ValveCommandRequest,
          payload: encodeValveCommand({ key: entity.key, deviceId: entity.deviceId, position: 0 }),
        };
      }
      if (action.kind === 'toggle') {
        if (currentState?.on === null || currentState?.on === undefined) return fail('unknown_state');
        return {
          ok: true,
          messageId: MSG.ValveCommandRequest,
          payload: encodeValveCommand({
            key: entity.key,
            deviceId: entity.deviceId,
            position: currentState.on ? 0 : 1,
          }),
        };
      }
      if (action.kind === 'set_cover') {
        if (action.position !== undefined) {
          if (!entity.supportsPosition) return fail('unsupported');
          return {
            ok: true,
            messageId: MSG.ValveCommandRequest,
            payload: encodeValveCommand({
              key: entity.key,
              deviceId: entity.deviceId,
              position: clamp01(action.position / 100),
            }),
          };
        }
        if (action.command === 'open') {
          return {
            ok: true,
            messageId: MSG.ValveCommandRequest,
            payload: encodeValveCommand({ key: entity.key, deviceId: entity.deviceId, position: 1 }),
          };
        }
        if (action.command === 'close') {
          return {
            ok: true,
            messageId: MSG.ValveCommandRequest,
            payload: encodeValveCommand({ key: entity.key, deviceId: entity.deviceId, position: 0 }),
          };
        }
        if (action.command === 'stop') {
          if (!entity.supportsStop) return fail('unsupported');
          return {
            ok: true,
            messageId: MSG.ValveCommandRequest,
            payload: encodeValveCommand({ key: entity.key, deviceId: entity.deviceId, stop: true }),
          };
        }
        return fail('unsupported');
      }
      if (action.kind === 'set_value' && typeof action.value === 'number') {
        if (!entity.supportsPosition) return fail('unsupported');
        if (!Number.isFinite(action.value) || action.value < 0 || action.value > 100) {
          return fail('out_of_range');
        }
        return {
          ok: true,
          messageId: MSG.ValveCommandRequest,
          payload: encodeValveCommand({
            key: entity.key,
            deviceId: entity.deviceId,
            position: action.value / 100,
          }),
        };
      }
      return fail('unsupported');
    }

    case 'button': {
      if (action.kind === 'press' || (action.kind === 'door' && action.command === 'open')) {
        return {
          ok: true,
          messageId: MSG.ButtonCommandRequest,
          payload: encodeButtonCommand(entity.key, entity.deviceId),
          recordPress: true,
        };
      }
      return fail('unsupported');
    }

    case 'number': {
      if (action.kind !== 'set_value' || typeof action.value !== 'number') return fail('unsupported');
      if (!Number.isFinite(action.value)) return fail('out_of_range');
      const hasRange = entity.minValue !== 0 || entity.maxValue !== 0;
      if (hasRange && Number.isFinite(entity.minValue) && action.value < entity.minValue - 1e-6) {
        return fail('out_of_range');
      }
      if (hasRange && Number.isFinite(entity.maxValue) && action.value > entity.maxValue + 1e-6) {
        return fail('out_of_range');
      }
      return {
        ok: true,
        messageId: MSG.NumberCommandRequest,
        payload: encodeNumberCommand(entity.key, action.value, entity.deviceId),
      };
    }

    case 'select': {
      if (action.kind !== 'set_value' || typeof action.value !== 'string') return fail('unsupported');
      if (entity.options.length > 0 && !entity.options.includes(action.value)) return fail('unsupported');
      return {
        ok: true,
        messageId: MSG.SelectCommandRequest,
        payload: encodeSelectCommand(entity.key, action.value, entity.deviceId),
      };
    }

    case 'siren': {
      if (action.kind === 'turn_on') {
        return {
          ok: true,
          messageId: MSG.SirenCommandRequest,
          payload: encodeSirenCommand({ key: entity.key, deviceId: entity.deviceId, state: true }),
        };
      }
      if (action.kind === 'turn_off') {
        return {
          ok: true,
          messageId: MSG.SirenCommandRequest,
          payload: encodeSirenCommand({ key: entity.key, deviceId: entity.deviceId, state: false }),
        };
      }
      if (action.kind === 'toggle') {
        if (currentState?.on === null || currentState?.on === undefined) return fail('unknown_state');
        return {
          ok: true,
          messageId: MSG.SirenCommandRequest,
          payload: encodeSirenCommand({
            key: entity.key,
            deviceId: entity.deviceId,
            state: !currentState.on,
          }),
        };
      }
      if (action.kind === 'set_value' && typeof action.value === 'string') {
        if (entity.tones.length > 0 && !entity.tones.includes(action.value)) return fail('unsupported');
        return {
          ok: true,
          messageId: MSG.SirenCommandRequest,
          payload: encodeSirenCommand({
            key: entity.key,
            deviceId: entity.deviceId,
            state: true,
            tone: action.value,
          }),
        };
      }
      return fail('unsupported');
    }

    case 'text': {
      if (action.kind !== 'set_value' || typeof action.value !== 'string') return fail('unsupported');
      if (entity.minLength > 0 && action.value.length < entity.minLength) return fail('out_of_range');
      if (entity.maxLength > 0 && action.value.length > entity.maxLength) return fail('out_of_range');
      return {
        ok: true,
        messageId: MSG.TextCommandRequest,
        payload: encodeTextCommand(entity.key, action.value, entity.deviceId),
      };
    }

    case 'alarm_control_panel':
      return planAlarmAction(entity, action);

    case 'media_player':
      return planMediaPlayerAction(entity, currentState, action);
  }
}
