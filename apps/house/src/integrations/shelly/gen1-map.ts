// Pure Shelly Gen1 device/capability mapper and CoIoT v2 status overlay.
import type {
  HouseCapabilityKind,
  HouseCapabilityState,
  HouseCoverState,
  HouseNameKey,
  HousePhase,
  HouseRgb,
} from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import {
  defaultDeviceName,
  friendlyModelName,
  isGen1AmbientTempModel,
  isPlugModel,
  normalizeMac,
  parseGen1SleepPeriodSec,
} from './models.js';
import type { CoIotPacket, ShellyConfig } from './types.js';

export type Gen1LightEndpoint = 'light' | 'color' | 'white';

export interface Gen1ChannelInfo {
  endpoint: 'relay' | 'roller' | Gen1LightEndpoint;
  index: number;
  supportsPosition?: boolean;
  supportsColor?: boolean;
  supportsWhite?: boolean;
  supportsColorTemp?: boolean;
  minColorTempK?: number;
  maxColorTempK?: number;
  /** Active mode on Gen1 color/white bulbs (`'color'` or `'white'`), determines `gain` vs `brightness`. */
  currentMode?: 'color' | 'white';
}

export interface Gen1InputEventSnapshot {
  count: number;
  event: string;
}

export interface Gen1Mapped {
  device: NativeDevice;
  states: Map<string, HouseCapabilityState>;
  channels: Map<string, Gen1ChannelInfo>;
  wakeIntervalSec: number | null;
  inputEvents: Map<number, Gen1InputEventSnapshot>;
}

export const GEN1_EVENT_NAMES: Readonly<Record<string, string>> = {
  S: 'single_push',
  SS: 'double_push',
  SSS: 'triple_push',
  L: 'long_push',
  SL: 'short_long_push',
  LS: 'long_short_push',
};

const PHASE_LABELS: readonly HousePhase[] = ['L1', 'L2', 'L3'];

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function powerDirection(watts: number): 'import' | 'export' | 'idle' {
  if (watts > 15) return 'import';
  if (watts < -15) return 'export';
  return 'idle';
}

function readingMeta(opts: {
  deviceClass: string | null;
  unit: string | null;
  matter: boolean;
  nameKey?: HouseNameKey | null;
  nameNumber?: number;
  phase?: HousePhase;
  isContact?: boolean;
}): NativeCapability['meta'] {
  return {
    deviceClass: opts.deviceClass,
    unit: opts.unit,
    matter: opts.matter,
    ...(opts.nameKey ? { nameKey: opts.nameKey } : {}),
    ...(opts.nameNumber !== undefined ? { nameNumber: opts.nameNumber } : {}),
    ...(opts.phase ? { phase: opts.phase } : {}),
    ...(opts.isContact ? { isContact: true } : {}),
  };
}

export function mapGen1RollerState(roller: Record<string, unknown>): {
  coverState: HouseCoverState;
  position: number | null;
  supportsPosition: boolean;
} {
  const positioning = Boolean(roller.positioning);
  const rawPos = asNum(roller.current_pos);
  const validPos = positioning && rawPos !== null && rawPos >= 0 && rawPos <= 100;
  const position = validPos ? Math.round(rawPos) : null;

  const rawState = asStr(roller.state)?.toLowerCase() ?? 'stop';
  let coverState: HouseCoverState;
  if (rawState === 'open') {
    coverState = 'opening';
  } else if (rawState === 'close') {
    coverState = 'closing';
  } else if (rawState === 'stop') {
    if (position === 0) coverState = 'closed';
    else if (position === 100) coverState = 'open';
    else if (position !== null) coverState = 'stopped';
    else {
      const lastDir = asStr(roller.last_direction)?.toLowerCase();
      coverState = lastDir === 'close' ? 'closed' : lastDir === 'open' ? 'open' : 'stopped';
    }
  } else {
    coverState = 'unknown';
  }

  return { coverState, position, supportsPosition: positioning };
}

export interface Gen1LightSpec {
  endpoint: Gen1LightEndpoint;
  supportsColor: boolean;
  supportsWhite: boolean;
  supportsColorTemp: boolean;
  minColorTempK?: number;
  maxColorTempK?: number;
  currentMode?: 'color' | 'white';
}

function gen1LightSpec(
  model: string,
  settings: Record<string, unknown> | null,
  light: Record<string, unknown>,
): Gen1LightSpec {
  const m = model.toUpperCase();
  const rawMode = (asStr(light.mode) ?? asStr(settings?.mode))?.toLowerCase();
  const currentMode: 'color' | 'white' | undefined =
    rawMode === 'white' ? 'white' : rawMode === 'color' ? 'color' : undefined;

  if (m === 'SHBLB-1' || m === 'SHCB-1') {
    return {
      endpoint: 'color',
      supportsColor: true,
      // SHCB-1 exposes RGB + colour temperature only (no separate white channel alongside RGB).
      supportsWhite: m === 'SHBLB-1',
      supportsColorTemp: true,
      minColorTempK: 3000,
      maxColorTempK: 6500,
      currentMode: currentMode ?? 'color',
    };
  }
  if (m === 'SHRGBW2') {
    if (currentMode === 'white') {
      return {
        endpoint: 'white',
        supportsColor: false,
        supportsWhite: false,
        supportsColorTemp: false,
        currentMode: 'white',
      };
    }
    return {
      endpoint: 'color',
      supportsColor: true,
      supportsWhite: true,
      supportsColorTemp: false,
      currentMode: 'color',
    };
  }
  if (m === 'SHBDUO-1' || asNum(light.temp) !== null) {
    return {
      endpoint: 'light',
      supportsColor: false,
      supportsWhite: false,
      supportsColorTemp: true,
      minColorTempK: 2700,
      maxColorTempK: 6500,
    };
  }
  return { endpoint: 'light', supportsColor: false, supportsWhite: false, supportsColorTemp: false };
}

export function gen1LightState(
  light: Record<string, unknown>,
  spec: Gen1LightSpec,
  nowIso: string,
): HouseCapabilityState {
  const mode = asStr(light.mode)?.toLowerCase() ?? spec.currentMode;
  const isColorMode =
    spec.supportsColor && (mode === 'color' || (mode !== 'white' && asNum(light.gain) !== null));
  const rawBrightness = isColorMode
    ? (asNum(light.gain) ?? asNum(light.brightness))
    : asNum(light.brightness);
  const state: HouseCapabilityState = {
    available: true,
    stale: false,
    lastChanged: nowIso,
    on: Boolean(light.ison),
  };
  if (rawBrightness !== null) state.brightness = Math.round(clamp(rawBrightness, 0, 100));
  if (spec.supportsColor) {
    const r = asNum(light.red);
    const g = asNum(light.green);
    const b = asNum(light.blue);
    if (r !== null && g !== null && b !== null) {
      state.rgb = [
        Math.round(clamp(r, 0, 255)),
        Math.round(clamp(g, 0, 255)),
        Math.round(clamp(b, 0, 255)),
      ] as HouseRgb;
    }
    if (spec.supportsWhite) {
      const w = asNum(light.white);
      if (w !== null) state.white = Math.round(clamp(w, 0, 255));
    }
  }
  if (spec.supportsColorTemp) {
    const k = asNum(light.temp);
    if (k !== null && k > 0) state.colorTempK = Math.round(k);
  }
  return state;
}

/** Maps Gen1 `/settings` and `/status` JSON into Whombat's `NativeDevice`, states, and channel routes. */
export function mapGen1Device(
  config: ShellyConfig,
  settingsRaw: unknown,
  statusRaw: unknown,
  nowMs: number,
): Gen1Mapped {
  const settings = asObj(settingsRaw);
  const status = asObj(statusRaw) ?? {};
  const nowIso = new Date(nowMs).toISOString();
  const customDeviceName = asStr(settings?.name);
  const deviceName = customDeviceName ?? config.name ?? defaultDeviceName(config.model, config.mac);
  const capabilities: NativeCapability[] = [];
  const states = new Map<string, HouseCapabilityState>();
  const channels = new Map<string, Gen1ChannelInfo>();
  const inputEvents = new Map<number, Gen1InputEventSnapshot>();

  const mode = asStr(settings?.mode)?.toLowerCase();
  const rollers = Array.isArray(status.rollers) ? status.rollers : [];
  const relays = Array.isArray(status.relays) ? status.relays : [];
  const lights = Array.isArray(status.lights) ? status.lights : [];
  const settingsRelays = Array.isArray(settings?.relays) ? settings.relays : [];
  const settingsRollers = Array.isArray(settings?.rollers) ? settings.rollers : [];
  const settingsLights = Array.isArray(settings?.lights) ? settings.lights : [];

  const isRollerMode = mode === 'roller' || rollers.length > 0;
  const isPlug = isPlugModel(config.model, config.app);
  const isAmbientTemp = isGen1AmbientTempModel(config.model);
  // Home Assistant 2026.12.0 (`homeassistant/components/shelly/{entity,switch,cover,light,sensor,binary_sensor,event}.py`):
  // Gen1 block entities use `{MAC_UPPER}-{block.description}` for controls and `{MAC_UPPER}-{block.description}-{attr}`
  // for readings/inputs/events (events end in the 1-based channel number).
  const haMac = normalizeMac(config.mac)?.toUpperCase() ?? null;

  // Covers (roller mode on Shelly 2 / 2.5).
  if (isRollerMode) {
    rollers.forEach((raw, idx) => {
      const roller = asObj(raw);
      if (!roller) return;
      const key = `cover:${idx}`;
      const rSet = asObj(settingsRollers[idx]);
      const customName = asStr(rSet?.name);
      const name = customName ?? (rollers.length === 1 ? deviceName : `Cover ${idx + 1}`);
      const coverNaming = customName
        ? {}
        : rollers.length > 1
          ? { nameKey: 'cover' as const, nameNumber: idx + 1 }
          : customDeviceName
            ? {}
            : { nameKey: 'cover' as const };
      const mapped = mapGen1RollerState(roller);
      capabilities.push({
        key,
        kind: 'cover',
        name,
        readOnly: false,
        meta: {
          deviceClass: null,
          supportsPosition: mapped.supportsPosition,
          supportsTilt: false,
          supportsStop: true,
          matter: true,
          ...coverNaming,
        },
        ...(haMac ? { haUniqueIds: [`${haMac}-roller_${idx}`] } : {}),
        channel: idx,
      });
      states.set(key, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        coverState: mapped.coverState,
        ...(mapped.position !== null ? { position: mapped.position } : {}),
      });
      channels.set(key, { endpoint: 'roller', index: idx, supportsPosition: mapped.supportsPosition });

      const power = asNum(roller.power);
      if (power !== null) {
        const pKey = `cover:${idx}:power`;
        capabilities.push({
          key: pKey,
          kind: 'energy',
          name: rollers.length === 1 ? 'Power' : `Power ${idx + 1}`,
          readOnly: true,
          meta: readingMeta({
            deviceClass: 'power',
            unit: 'W',
            matter: true,
            nameKey: 'power',
            ...(rollers.length > 1 ? { nameNumber: idx + 1 } : {}),
          }),
          ...(haMac ? { haUniqueIds: [`${haMac}-roller_${idx}-rollerPower`] } : {}),
        });
        states.set(pKey, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: power,
          unit: 'W',
          powerW: Math.round(power),
          direction: powerDirection(power),
        });
      }
    });
  } else {
    // Relays / plugs.
    relays.forEach((raw, idx) => {
      const relay = asObj(raw);
      if (!relay) return;
      const key = `switch:${idx}`;
      const rSet = asObj(settingsRelays[idx]);
      const customName = asStr(rSet?.name);
      const name = customName ?? (relays.length === 1 ? deviceName : `Relay ${idx + 1}`);
      const relayNaming = customName
        ? {}
        : relays.length > 1
          ? { nameKey: 'relay' as const, nameNumber: idx + 1 }
          : customDeviceName
            ? {}
            : { nameKey: 'relay' as const };
      capabilities.push({
        key,
        kind: 'switch',
        name,
        readOnly: false,
        meta: {
          deviceClass: isPlug ? 'outlet' : null,
          matter: true,
          ...relayNaming,
        },
        ...(haMac ? { haUniqueIds: [`${haMac}-relay_${idx}`] } : {}),
        channel: idx,
      });
      states.set(key, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        on: Boolean(relay.ison),
      });
      channels.set(key, { endpoint: 'relay', index: idx });
    });
  }

  // Lights (Dimmer, Bulb, Duo, Vintage, RGBW2 color or 4-channel white).
  lights.forEach((raw, idx) => {
    const light = asObj(raw);
    if (!light) return;
    const key = `light:${idx}`;
    const lSet = asObj(settingsLights[idx]);
    const customName = asStr(lSet?.name);
    const name = customName ?? (lights.length === 1 ? deviceName : `Light ${idx + 1}`);
    const lightNaming = customName
      ? {}
      : lights.length > 1
        ? { nameKey: 'light' as const, nameNumber: idx + 1 }
        : customDeviceName
          ? {}
          : { nameKey: 'light' as const };
    const spec = gen1LightSpec(config.model, settings, light);
    capabilities.push({
      key,
      kind: 'light',
      name,
      readOnly: false,
      meta: {
        deviceClass: null,
        supportsBrightness: true,
        supportsColor: spec.supportsColor,
        ...(spec.supportsWhite ? { supportsWhite: true } : {}),
        supportsColorTemp: spec.supportsColorTemp,
        ...(spec.minColorTempK !== undefined ? { minColorTempK: spec.minColorTempK } : {}),
        ...(spec.maxColorTempK !== undefined ? { maxColorTempK: spec.maxColorTempK } : {}),
        matter: true,
        ...lightNaming,
      },
      ...(haMac ? { haUniqueIds: [`${haMac}-light_${idx}`] } : {}),
      channel: idx,
    });
    states.set(key, gen1LightState(light, spec, nowIso));
    channels.set(key, {
      endpoint: spec.endpoint,
      index: idx,
      supportsColor: spec.supportsColor,
      supportsWhite: spec.supportsWhite,
      supportsColorTemp: spec.supportsColorTemp,
      minColorTempK: spec.minColorTempK,
      maxColorTempK: spec.maxColorTempK,
      currentMode: spec.currentMode,
    });
  });

  // Inputs (physical buttons / wall switches).
  const hasPrimaryControl = relays.length > 0 || rollers.length > 0 || lights.length > 0;
  const isButtonModel =
    config.model.toUpperCase().startsWith('SHBTN-') || config.model.toUpperCase().startsWith('SHIX3-');
  const inputs = Array.isArray(status.inputs) ? status.inputs : [];
  inputs.forEach((raw, idx) => {
    const inp = asObj(raw);
    if (!inp) return;
    const key = `input:${idx}`;
    const rSet = asObj(settingsRelays[idx]);
    const btnType = asStr(rSet?.btn_type)?.toLowerCase();
    const isButton = isButtonModel || btnType === 'momentary' || btnType === 'momentary_on_release';
    const evCnt = asNum(inp.event_cnt);
    const evCode = asStr(inp.event) ?? '';
    if (evCnt !== null) inputEvents.set(idx, { count: evCnt, event: evCode });

    if (isButton) {
      const btnUids = haMac
        ? [
            `${haMac}-input_${idx}-${idx + 1}`,
            ...(relays.length > 0 ? [`${haMac}-relay_${idx}-${idx + 1}`] : []),
            ...(lights.length > 0 ? [`${haMac}-light_${idx}-${idx + 1}`] : []),
            ...(idx === 0 ? [`${haMac}-device-1`] : []),
          ]
        : undefined;
      capabilities.push({
        key,
        kind: 'button',
        name: inputs.length === 1 ? 'Button' : `Button ${idx + 1}`,
        readOnly: true,
        meta: {
          matter: !hasPrimaryControl,
          nameKey: 'button',
          ...(inputs.length > 1 ? { nameNumber: idx + 1 } : {}),
        },
        ...(btnUids ? { haUniqueIds: btnUids } : {}),
      });
      states.set(key, { available: true, stale: false, lastChanged: nowIso });
    } else {
      const active = Boolean(inp.input);
      const inpUids = haMac
        ? [
            `${haMac}-input_${idx}-input`,
            ...(relays.length > 0 ? [`${haMac}-relay_${idx}-input`] : []),
            ...(lights.length > 0 ? [`${haMac}-light_${idx}-input`] : []),
            ...(idx === 0 ? [`${haMac}-device-input`] : []),
          ]
        : undefined;
      capabilities.push({
        key,
        kind: 'binary',
        name: inputs.length === 1 ? 'Input' : `Input ${idx + 1}`,
        readOnly: true,
        meta: readingMeta({
          deviceClass: null,
          unit: null,
          matter: !hasPrimaryControl,
          nameKey: 'digital_input',
          ...(inputs.length > 1 ? { nameNumber: idx + 1 } : {}),
        }),
        ...(inpUids ? { haUniqueIds: inpUids } : {}),
      });
      states.set(key, { available: true, stale: false, lastChanged: nowIso, on: active, value: active });
    }
  });

  // Internal meters (`meters` array: power in W, total in Watt-minutes).
  const meters = Array.isArray(status.meters) ? status.meters : [];
  if (!isRollerMode) {
    meters.forEach((raw, idx) => {
      const meter = asObj(raw);
      if (!meter || meter.is_valid === false) return;
      const numOpt = meters.length > 1 ? { nameNumber: idx + 1 } : {};
      const power = asNum(meter.power);
      if (power !== null) {
        const key = `meter:${idx}:power`;
        const meterPowerUids = haMac
          ? [
              ...(relays.length > 0 ? [`${haMac}-relay_${idx}-power`] : []),
              ...(lights.length > 0 ? [`${haMac}-light_${idx}-power`] : []),
              ...(idx === 0 ? [`${haMac}-device-power`] : []),
            ]
          : [];
        capabilities.push({
          key,
          kind: 'energy',
          name: meters.length === 1 ? 'Power' : `Power ${idx + 1}`,
          readOnly: true,
          meta: readingMeta({
            deviceClass: 'power',
            unit: 'W',
            matter: idx < 4,
            nameKey: 'power',
            ...numOpt,
          }),
          ...(meterPowerUids.length > 0 ? { haUniqueIds: meterPowerUids } : {}),
        });
        states.set(key, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: power,
          unit: 'W',
          powerW: Math.round(power),
          direction: powerDirection(power),
        });
      }
      const totalWmin = asNum(meter.total);
      if (totalWmin !== null) {
        const kwh = round3(totalWmin / 60_000);
        const key = `meter:${idx}:energy`;
        const meterEnergyUids = haMac
          ? [
              ...(relays.length > 0 ? [`${haMac}-relay_${idx}-energy`] : []),
              ...(lights.length > 0 ? [`${haMac}-light_${idx}-energy`] : []),
              ...(idx === 0 ? [`${haMac}-device-energy`] : []),
            ]
          : [];
        capabilities.push({
          key,
          kind: 'energy',
          name: meters.length === 1 ? 'Energy' : `Energy ${idx + 1}`,
          readOnly: true,
          meta: readingMeta({
            deviceClass: 'energy',
            unit: 'kWh',
            matter: meters.length === 1,
            nameKey: 'energy',
            ...numOpt,
          }),
          ...(meterEnergyUids.length > 0 ? { haUniqueIds: meterEnergyUids } : {}),
        });
        states.set(key, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: kwh,
          unit: 'kWh',
          energyKwh: kwh,
        });
      }
    });
  }

  // External CT energy meters (`emeters` array on Shelly EM / 3EM: power in W, total in Wh).
  const emeters = Array.isArray(status.emeters) ? status.emeters : [];
  if (emeters.length > 0) {
    const isThreePhase = emeters.length === 3;
    if (isThreePhase) {
      let totalPower = 0;
      let anyValid = false;
      for (const raw of emeters) {
        const em = asObj(raw);
        const p = em && em.is_valid !== false ? asNum(em.power) : null;
        if (p !== null) {
          totalPower += p;
          anyValid = true;
        }
      }
      if (anyValid) {
        const key = 'emeter:total:power';
        capabilities.push({
          key,
          kind: 'energy',
          name: 'Power',
          readOnly: true,
          meta: readingMeta({ deviceClass: 'power', unit: 'W', matter: true, nameKey: 'power' }),
        });
        states.set(key, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: round3(totalPower),
          unit: 'W',
          powerW: Math.round(totalPower),
          direction: powerDirection(totalPower),
        });
      }
    }

    emeters.forEach((raw, idx) => {
      const em = asObj(raw);
      if (!em || em.is_valid === false) return;
      const phase = isThreePhase ? PHASE_LABELS[idx] : undefined;
      const numOpt = !isThreePhase && emeters.length > 1 ? { nameNumber: idx + 1 } : {};
      const phaseOpt = phase ? { phase } : {};
      const label = phase ?? (emeters.length > 1 ? `${idx + 1}` : '');
      const power = asNum(em.power);
      if (power !== null) {
        const key = `emeter:${idx}:power`;
        capabilities.push({
          key,
          kind: 'energy',
          name: label ? `Power ${label}` : 'Power',
          readOnly: true,
          meta: readingMeta({
            deviceClass: 'power',
            unit: 'W',
            matter: true,
            nameKey: 'power',
            ...phaseOpt,
            ...numOpt,
          }),
          ...(haMac ? { haUniqueIds: [`${haMac}-emeter_${idx}-power`] } : {}),
        });
        states.set(key, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: power,
          unit: 'W',
          powerW: Math.round(power),
          direction: powerDirection(power),
        });
      }
      const totalWh = asNum(em.total);
      if (totalWh !== null) {
        const kwh = round3(totalWh / 1000);
        const key = `emeter:${idx}:energy`;
        capabilities.push({
          key,
          kind: 'energy',
          name: label ? `Energy ${label}` : 'Energy',
          readOnly: true,
          meta: readingMeta({
            deviceClass: 'energy',
            unit: 'kWh',
            matter: !isThreePhase && emeters.length <= 2,
            nameKey: 'energy_in',
            ...phaseOpt,
            ...numOpt,
          }),
          ...(haMac ? { haUniqueIds: [`${haMac}-emeter_${idx}-energy`] } : {}),
        });
        states.set(key, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: kwh,
          unit: 'kWh',
          energyKwh: kwh,
        });
      }
      const retWh = asNum(em.total_returned);
      if (retWh !== null) {
        const kwh = round3(retWh / 1000);
        const key = `emeter:${idx}:ret_energy`;
        capabilities.push({
          key,
          kind: 'energy',
          name: label ? `Returned energy ${label}` : 'Returned energy',
          readOnly: true,
          meta: readingMeta({
            deviceClass: 'energy',
            unit: 'kWh',
            matter: false,
            nameKey: 'energy_out',
            ...phaseOpt,
            ...numOpt,
          }),
          ...(haMac ? { haUniqueIds: [`${haMac}-emeter_${idx}-energyReturned`] } : {}),
        });
        states.set(key, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: kwh,
          unit: 'kWh',
          energyKwh: kwh,
        });
      }
      const voltage = asNum(em.voltage);
      if (voltage !== null) {
        const key = `emeter:${idx}:voltage`;
        capabilities.push({
          key,
          kind: 'sensor',
          name: label ? `Voltage ${label}` : 'Voltage',
          readOnly: true,
          meta: readingMeta({
            deviceClass: 'voltage',
            unit: 'V',
            matter: false,
            nameKey: 'voltage',
            ...phaseOpt,
            ...numOpt,
          }),
          ...(haMac ? { haUniqueIds: [`${haMac}-emeter_${idx}-voltage`] } : {}),
        });
        states.set(key, { available: true, stale: false, lastChanged: nowIso, value: voltage, unit: 'V' });
      }
      const current = asNum(em.current);
      if (current !== null) {
        const key = `emeter:${idx}:current`;
        capabilities.push({
          key,
          kind: 'sensor',
          name: label ? `Current ${label}` : 'Current',
          readOnly: true,
          meta: readingMeta({
            deviceClass: 'current',
            unit: 'A',
            matter: false,
            nameKey: 'current',
            ...phaseOpt,
            ...numOpt,
          }),
          ...(haMac ? { haUniqueIds: [`${haMac}-emeter_${idx}-current`] } : {}),
        });
        states.set(key, { available: true, stale: false, lastChanged: nowIso, value: current, unit: 'A' });
      }
    });
  }

  // `/status.tmp` is an ambient room temperature ONLY on H&T, Flood, Smoke, and Door/Window.
  // On mains relays/plugs/dimmers it is internal PCB heat and belongs under More detail (`device:temperature`).
  const tmp = asObj(status.tmp);
  if (tmp && tmp.is_valid !== false) {
    let tC = asNum(tmp.tC);
    if (tC === null) {
      const val = asNum(tmp.value);
      const units = asStr(tmp.units)?.toUpperCase();
      if (val !== null) {
        tC = units === 'F' ? round3(((val - 32) * 5) / 9) : val;
      }
    }
    if (tC !== null) {
      const key = isAmbientTemp ? 'temperature:0' : 'device:temperature';
      capabilities.push({
        key,
        kind: 'sensor',
        name: isAmbientTemp ? 'Temperature' : 'Device temperature',
        readOnly: true,
        meta: readingMeta({
          deviceClass: 'temperature',
          unit: '°C',
          matter: isAmbientTemp,
          nameKey: isAmbientTemp ? 'temperature' : 'device_temperature',
        }),
        ...(haMac
          ? {
              haUniqueIds: isAmbientTemp
                ? [`${haMac}-sensor_0-extTemp`, `${haMac}-sensor_0-temp`]
                : [`${haMac}-device-deviceTemp`],
            }
          : {}),
      });
      states.set(key, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: tC,
        temperature: tC,
        unit: '°C',
      });
    }
  }

  // Fallback scalar internal device temperature (when `tmp` object was absent).
  const devTemp = asNum(status.temperature);
  if (devTemp !== null && !states.has('device:temperature') && !states.has('temperature:0')) {
    capabilities.push({
      key: 'device:temperature',
      kind: 'sensor',
      name: 'Device temperature',
      readOnly: true,
      meta: readingMeta({
        deviceClass: 'temperature',
        unit: '°C',
        matter: false,
        nameKey: 'device_temperature',
      }),
      ...(haMac ? { haUniqueIds: [`${haMac}-device-deviceTemp`] } : {}),
    });
    states.set('device:temperature', {
      available: true,
      stale: false,
      lastChanged: nowIso,
      value: devTemp,
      temperature: devTemp,
      unit: '°C',
    });
  }

  // External add-on temperature probes always use distinct `ext_temperature:<idx>` keys.
  const extTemp = asObj(status.ext_temperature);
  if (extTemp) {
    const entries = Object.entries(extTemp).sort((a, b) => Number(a[0]) - Number(b[0]));
    for (const [idx, raw] of entries) {
      const rec = asObj(raw);
      const tC = asNum(rec?.tC);
      if (tC === null) continue;
      const key = `ext_temperature:${idx}`;
      const num = Number.isFinite(Number(idx)) ? Number(idx) + 1 : undefined;
      capabilities.push({
        key,
        kind: 'sensor',
        name: num !== undefined ? `External temperature ${num}` : 'External temperature',
        readOnly: true,
        meta: readingMeta({
          deviceClass: 'temperature',
          unit: '°C',
          matter: true,
          nameKey: 'external_temperature',
          ...(num !== undefined && num >= 1 ? { nameNumber: num } : {}),
        }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_${idx}-extTemp`] } : {}),
      });
      states.set(key, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: tC,
        temperature: tC,
        unit: '°C',
      });
    }
  }

  const extHum = asObj(status.ext_humidity);
  if (extHum) {
    const entries = Object.entries(extHum).sort((a, b) => Number(a[0]) - Number(b[0]));
    for (const [idx, raw] of entries) {
      const rec = asObj(raw);
      const rh = asNum(rec?.hum);
      if (rh === null) continue;
      const key = `ext_humidity:${idx}`;
      const num = Number.isFinite(Number(idx)) ? Number(idx) + 1 : undefined;
      capabilities.push({
        key,
        kind: 'sensor',
        name: num !== undefined ? `Humidity ${num}` : 'Humidity',
        readOnly: true,
        meta: readingMeta({
          deviceClass: 'humidity',
          unit: '%',
          matter: true,
          nameKey: 'humidity',
          ...(num !== undefined && num >= 1 ? { nameNumber: num } : {}),
        }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_${idx}-humidity`] } : {}),
      });
      states.set(key, { available: true, stale: false, lastChanged: nowIso, value: rh, unit: '%' });
    }
  }

  const hum = asObj(status.hum);
  if (hum && hum.is_valid !== false) {
    const rh = asNum(hum.value);
    if (rh !== null) {
      capabilities.push({
        key: 'humidity:0',
        kind: 'sensor',
        name: 'Humidity',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'humidity', unit: '%', matter: true, nameKey: 'humidity' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-humidity`] } : {}),
      });
      states.set('humidity:0', {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: rh,
        unit: '%',
      });
    }
  }

  if (typeof status.smoke === 'boolean') {
    capabilities.push({
      key: 'smoke:0',
      kind: 'binary',
      name: 'Smoke',
      readOnly: true,
      meta: readingMeta({ deviceClass: 'smoke', unit: null, matter: true, nameKey: 'smoke' }),
      ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-smoke`] } : {}),
    });
    states.set('smoke:0', {
      available: true,
      stale: false,
      lastChanged: nowIso,
      on: status.smoke,
      value: status.smoke,
    });
  }

  if (typeof status.flood === 'boolean') {
    capabilities.push({
      key: 'flood:0',
      kind: 'binary',
      name: 'Water leak',
      readOnly: true,
      meta: readingMeta({ deviceClass: 'moisture', unit: null, matter: true, nameKey: 'water_leak' }),
      ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-flood`] } : {}),
    });
    states.set('flood:0', {
      available: true,
      stale: false,
      lastChanged: nowIso,
      on: status.flood,
      value: status.flood,
    });
  }

  const sensor = asObj(status.sensor);
  if (sensor && sensor.is_valid !== false) {
    const contactState = asStr(sensor.state)?.toLowerCase();
    if (contactState === 'open' || contactState === 'close') {
      const open = contactState === 'open';
      capabilities.push({
        key: 'door:0',
        kind: 'binary',
        name: 'Contact',
        readOnly: true,
        meta: readingMeta({
          deviceClass: 'door',
          unit: null,
          isContact: true,
          matter: true,
          nameKey: 'contact',
        }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-dwIsOpened`] } : {}),
      });
      states.set('door:0', {
        available: true,
        stale: false,
        lastChanged: nowIso,
        on: open,
        value: open,
        contactOpen: open,
      });
    }
    if (typeof sensor.motion === 'boolean') {
      capabilities.push({
        key: 'motion:0',
        kind: 'binary',
        name: 'Motion',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'motion', unit: null, matter: true, nameKey: 'motion' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-motion`] } : {}),
      });
      states.set('motion:0', {
        available: true,
        stale: false,
        lastChanged: nowIso,
        on: sensor.motion,
        value: sensor.motion,
      });
    }
  }

  const lux = asObj(status.lux);
  if (lux && lux.is_valid !== false) {
    const lx = asNum(lux.value);
    if (lx !== null) {
      capabilities.push({
        key: 'illuminance:0',
        kind: 'sensor',
        name: 'Illuminance',
        readOnly: true,
        meta: readingMeta({
          deviceClass: 'illuminance',
          unit: 'lx',
          matter: false,
          nameKey: 'illuminance',
        }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-luminosity`] } : {}),
      });
      states.set('illuminance:0', {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: lx,
        unit: 'lx',
      });
    }
  }

  const bat = asObj(status.bat);
  if (bat) {
    const pct = asNum(bat.value);
    if (pct !== null) {
      capabilities.push({
        key: 'battery:0',
        kind: 'sensor',
        name: 'Battery',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'battery', unit: '%', matter: true, nameKey: 'battery' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-device-battery`] } : {}),
      });
      states.set('battery:0', {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: pct,
        unit: '%',
      });
    }
  }

  const wakeIntervalSec = parseGen1SleepPeriodSec(settings?.sleep_mode);

  return {
    device: {
      key: config.mac,
      name: deviceName,
      manufacturer: 'Shelly',
      model: friendlyModelName(config.model, config.app),
      suggestedRoom: null,
      capabilities,
    },
    states,
    channels,
    wakeIntervalSec,
    inputEvents,
  };
}

/** Builds a minimal skeleton device when a sleepy Gen1 battery sensor is asleep during `start()`. */
export function sleepyGen1Skeleton(config: ShellyConfig): NativeDevice {
  const m = config.model.toUpperCase();
  const haMac = normalizeMac(config.mac)?.toUpperCase() ?? null;
  const caps: NativeCapability[] = [];
  if (m.startsWith('SHHT-')) {
    caps.push(
      {
        key: 'temperature:0',
        kind: 'sensor',
        name: 'Temperature',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'temperature', unit: '°C', matter: true, nameKey: 'temperature' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-extTemp`, `${haMac}-sensor_0-temp`] } : {}),
      },
      {
        key: 'humidity:0',
        kind: 'sensor',
        name: 'Humidity',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'humidity', unit: '%', matter: true, nameKey: 'humidity' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-humidity`] } : {}),
      },
    );
  } else if (m.startsWith('SHWT-')) {
    caps.push(
      {
        key: 'flood:0',
        kind: 'binary',
        name: 'Water leak',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'moisture', unit: null, matter: true, nameKey: 'water_leak' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-flood`] } : {}),
      },
      {
        key: 'temperature:0',
        kind: 'sensor',
        name: 'Temperature',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'temperature', unit: '°C', matter: true, nameKey: 'temperature' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-extTemp`, `${haMac}-sensor_0-temp`] } : {}),
      },
    );
  } else if (m.startsWith('SHSM-')) {
    caps.push({
      key: 'smoke:0',
      kind: 'binary',
      name: 'Smoke',
      readOnly: true,
      meta: readingMeta({ deviceClass: 'smoke', unit: null, matter: true, nameKey: 'smoke' }),
      ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-smoke`] } : {}),
    });
  } else if (m.startsWith('SHDW-')) {
    caps.push({
      key: 'door:0',
      kind: 'binary',
      name: 'Contact',
      readOnly: true,
      meta: readingMeta({
        deviceClass: 'door',
        unit: null,
        isContact: true,
        matter: true,
        nameKey: 'contact',
      }),
      ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-dwIsOpened`] } : {}),
    });
  } else if (m.startsWith('SHBTN-')) {
    caps.push({
      key: 'input:0',
      kind: 'button',
      name: 'Button',
      readOnly: true,
      meta: { matter: true, nameKey: 'button' },
      ...(haMac ? { haUniqueIds: [`${haMac}-device-1`, `${haMac}-input_0-1`] } : {}),
    });
  } else if (m.startsWith('SHMOS-')) {
    caps.push({
      key: 'motion:0',
      kind: 'binary',
      name: 'Motion',
      readOnly: true,
      meta: readingMeta({ deviceClass: 'motion', unit: null, matter: true, nameKey: 'motion' }),
      ...(haMac ? { haUniqueIds: [`${haMac}-sensor_0-motion`] } : {}),
    });
  }
  caps.push({
    key: 'battery:0',
    kind: 'sensor',
    name: 'Battery',
    readOnly: true,
    meta: readingMeta({ deviceClass: 'battery', unit: '%', matter: true, nameKey: 'battery' }),
    ...(haMac ? { haUniqueIds: [`${haMac}-device-battery`] } : {}),
  });
  return {
    key: config.mac,
    name: config.name,
    manufacturer: 'Shelly',
    model: friendlyModelName(config.model, config.app),
    suggestedRoom: null,
    capabilities: caps,
  };
}

/** Applies well-known CoIoT v2 sensor tuples directly onto existing states, returning changed capability keys. */
export function applyCoIotValues(
  packet: CoIotPacket,
  states: Map<string, HouseCapabilityState>,
  inputEventCounts: Map<number, number>,
  nowMs: number,
  onButtonEvent: (capKey: string, kind: string, at: number) => void,
  opts: {
    isAmbientTempModel: boolean;
    capabilities: ReadonlyMap<string, HouseCapabilityKind>;
  },
): { changed: string[]; needsHttpRefresh: boolean; cfgChangedCnt: number | null } {
  const nowIso = new Date(nowMs).toISOString();
  const changed = new Set<string>();
  let needsHttpRefresh = false;
  let cfgChangedCnt: number | null = null;

  const hasCap = (key: string): boolean => opts.capabilities.has(key);

  const pendingEvents = new Map<number, string>();
  for (const [, id, val] of packet.values) {
    if (id === 2102 && typeof val === 'string') pendingEvents.set(0, val);
    else if (id === 2202 && typeof val === 'string') pendingEvents.set(1, val);
    else if (id === 2302 && typeof val === 'string') pendingEvents.set(2, val);
  }

  for (const [, id, val] of packet.values) {
    if (id === 9103 && typeof val === 'number' && Number.isFinite(val)) {
      cfgChangedCnt = val;
      continue;
    }

    if ((id === 1101 || id === 1201 || id === 1301 || id === 1401) && typeof val === 'number') {
      const idx = Math.floor((id - 1101) / 100);
      const swKey = `switch:${idx}`;
      const lightKey = `light:${idx}`;
      const key = hasCap(swKey) ? swKey : hasCap(lightKey) ? lightKey : null;
      if (key) {
        const prev = states.get(key);
        states.set(key, { ...prev, available: true, stale: false, lastChanged: nowIso, on: val !== 0 });
        changed.add(key);
      } else {
        needsHttpRefresh = true;
      }
      continue;
    }

    if (id === 1102 && typeof val === 'string' && hasCap('cover:0')) {
      const prev = states.get('cover:0');
      const v = val.toLowerCase();
      const coverState: HouseCoverState =
        v === 'open'
          ? 'opening'
          : v === 'close'
            ? 'closing'
            : v === 'stop'
              ? prev?.position === 0
                ? 'closed'
                : prev?.position === 100
                  ? 'open'
                  : 'stopped'
              : 'unknown';
      states.set('cover:0', { ...prev, available: true, stale: false, lastChanged: nowIso, coverState });
      changed.add('cover:0');
      continue;
    }
    if (id === 1103 && typeof val === 'number' && val >= 0 && val <= 100 && hasCap('cover:0')) {
      const prev = states.get('cover:0');
      states.set('cover:0', {
        ...prev,
        available: true,
        stale: false,
        lastChanged: nowIso,
        position: Math.round(val),
      });
      changed.add('cover:0');
      continue;
    }

    if ((id === 2103 || id === 2203 || id === 2303) && typeof val === 'number') {
      const idx = Math.floor((id - 2103) / 100);
      const prevCnt = inputEventCounts.get(idx);
      inputEventCounts.set(idx, val);
      if (prevCnt !== undefined && val > prevCnt) {
        const capKey = `input:${idx}`;
        // Emit press events and `lastPressedAt` only for button inputs, never binary switch inputs.
        if (opts.capabilities.get(capKey) !== 'button') continue;
        const rawCode = pendingEvents.get(idx) ?? 'S';
        const kind = GEN1_EVENT_NAMES[rawCode] ?? 'single_push';
        const prev = states.get(capKey);
        states.set(capKey, {
          ...prev,
          available: true,
          stale: false,
          lastChanged: nowIso,
          lastPressedAt: nowIso,
        });
        changed.add(capKey);
        onButtonEvent(capKey, kind, nowMs);
      }
      continue;
    }

    // CoIoT 3101/3201/3301: on ambient models (H&T/Flood/Smoke/Door-Window) 3101 is room `temperature:0`;
    // on mains relays/dimmers 3101/3201/3301 are DS1820/DHT22 add-on probes `ext_temperature:0..2`
    // while 3104 is the board's own `device:temperature`. Only update capabilities that exist on the device.
    if ((id === 3101 || id === 3201 || id === 3301) && typeof val === 'number' && val !== 999) {
      const tempKey =
        opts.isAmbientTempModel && id === 3101
          ? 'temperature:0'
          : !opts.isAmbientTempModel
            ? `ext_temperature:${Math.floor((id - 3101) / 100)}`
            : null;
      if (tempKey && hasCap(tempKey)) {
        states.set(tempKey, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: val,
          temperature: val,
          unit: '°C',
        });
        changed.add(tempKey);
      }
      continue;
    }
    if (id === 3104 && typeof val === 'number' && val !== 999) {
      if (hasCap('device:temperature')) {
        states.set('device:temperature', {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: val,
          temperature: val,
          unit: '°C',
        });
        changed.add('device:temperature');
      }
      continue;
    }
    // CoIoT 3103: `humidity:0` on ambient models; `ext_humidity:0` (DHT22 add-on) on mains relays.
    if (id === 3103 && typeof val === 'number' && val !== 999) {
      const humKey = opts.isAmbientTempModel ? 'humidity:0' : 'ext_humidity:0';
      if (hasCap(humKey)) {
        states.set(humKey, { available: true, stale: false, lastChanged: nowIso, value: val, unit: '%' });
        changed.add(humKey);
      }
      continue;
    }
    if (id === 3108 && typeof val === 'number' && hasCap('door:0')) {
      const open = val !== 0;
      states.set('door:0', {
        available: true,
        stale: false,
        lastChanged: nowIso,
        on: open,
        value: open,
        contactOpen: open,
      });
      changed.add('door:0');
      continue;
    }
    if (id === 3111 && typeof val === 'number' && val >= 0 && val <= 100 && hasCap('battery:0')) {
      states.set('battery:0', { available: true, stale: false, lastChanged: nowIso, value: val, unit: '%' });
      changed.add('battery:0');
      continue;
    }
    if (id === 6105 && typeof val === 'number' && hasCap('smoke:0')) {
      const active = val !== 0;
      states.set('smoke:0', {
        available: true,
        stale: false,
        lastChanged: nowIso,
        on: active,
        value: active,
      });
      changed.add('smoke:0');
      continue;
    }
    if (id === 6106 && typeof val === 'number' && hasCap('flood:0')) {
      const active = val !== 0;
      states.set('flood:0', {
        available: true,
        stale: false,
        lastChanged: nowIso,
        on: active,
        value: active,
      });
      changed.add('flood:0');
      continue;
    }
    if (id === 6107 && typeof val === 'number' && hasCap('motion:0')) {
      const active = val !== 0;
      states.set('motion:0', {
        available: true,
        stale: false,
        lastChanged: nowIso,
        on: active,
        value: active,
      });
      changed.add('motion:0');
      continue;
    }
    if ((id === 4101 || id === 4201) && typeof val === 'number') {
      const idx = Math.floor((id - 4101) / 100);
      const key = `meter:${idx}:power`;
      if (hasCap(key)) {
        states.set(key, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: val,
          unit: 'W',
          powerW: Math.round(val),
          direction: powerDirection(val),
        });
        changed.add(key);
      }
    }
  }

  return { changed: [...changed], needsHttpRefresh, cfgChangedCnt };
}
