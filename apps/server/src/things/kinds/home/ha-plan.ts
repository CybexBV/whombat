/**
 * Shared typed Home Assistant service planner used by both the Home Assistant connection page's Controls
 * buttons and Whombat House's Home Assistant bridge.
 *
 * Every planned call enforces the connection's own limits: Look-only connections refuse controls, every
 * call is bound to the connection's target fingerprint when checked, and every service must match the
 * entity's domain and supported features.
 */
import {
  DOOR_COVER_CLASSES,
  HOUSE_ACTION_ERROR_CODES,
  type HouseActionCommand,
  type HouseActionErrorCode,
  type HouseCapabilityKind,
  type HouseClimateLimits,
  type HouseDoorKind,
  type HouseRgb,
  type HouseTempUnit,
  isHaBridgeMediaAppId,
  mixRgbWhite,
  namesADoor,
  resolveClimateTarget,
} from '@whombat/core';
import { ConnectionChangedError, keepTarget } from '../../../connections/call-target';
import type { CatalogConnectionRow } from '../../../connections/types';
import { ApiError, badRequest, conflict } from '../../../lib/errors';
import { num, str } from '../../words';
import { buttonRefusal } from '../buttons';

const HOUSE_ERROR_CODE_SET: ReadonlySet<string> = new Set(HOUSE_ACTION_ERROR_CODES);

function houseBadRequest(
  code: HouseActionErrorCode,
  message: string,
  extra?: Record<string, unknown>,
): ApiError {
  return new ApiError('bad_request', message, { details: { code, ...extra } });
}

function houseConflict(
  code: HouseActionErrorCode,
  message: string,
  extra?: Record<string, unknown>,
): ApiError {
  return new ApiError('conflict', message, { details: { code, ...extra } });
}

function houseForbidden(
  code: HouseActionErrorCode,
  message: string,
  extra?: Record<string, unknown>,
): ApiError {
  return new ApiError('forbidden', message, { details: { code, ...extra } });
}

/** Maps any error thrown during House action validation or planning to a structured `HouseActionErrorCode`. */
export function houseActionErrorCodeOf(err: unknown): HouseActionErrorCode {
  if (err instanceof ConnectionChangedError) return 'target_changed';
  if (err instanceof ApiError) {
    const tagged = (err.extra.details as { code?: unknown } | undefined)?.code;
    if (typeof tagged === 'string' && HOUSE_ERROR_CODE_SET.has(tagged)) {
      return tagged as HouseActionErrorCode;
    }
    if (err.code === 'forbidden' || err.code === 'not_allowed') return 'not_allowed';
    if (err.code === 'bad_request') return 'unsupported';
    if (err.code === 'not_found') return 'no_entity';
    if (err.code === 'conflict') return 'unavailable';
  }
  return 'failed';
}

/** A planned Home Assistant service call and its human-readable words. */
export interface HaServiceCall {
  domain: string;
  service: string;
  data: Record<string, unknown>;
  message: string;
  title: string;
  everyday: boolean;
}

export interface HaEntityStateSnapshot {
  s: string;
  a: Record<string, unknown>;
}

const SWITCH_DOMAINS = new Set(['light', 'switch', 'fan', 'input_boolean']);

/** Domains whose entities matching door/lock/gate words cannot be acted on via `house.act`. */
const DOOR_WORD_GUARD_DOMAINS = new Set([
  'switch',
  'input_boolean',
  'button',
  'input_button',
  'cover',
  'script',
  'scene',
]);

const PRESS_DOMAINS: Record<string, { service: string; label: string; done: string }> = {
  scene: { service: 'turn_on', label: 'Activate', done: 'Activated' },
  script: { service: 'turn_on', label: 'Run', done: 'Started' },
  button: { service: 'press', label: 'Press', done: 'Pressed' },
  input_button: { service: 'press', label: 'Press', done: 'Pressed' },
};

export function entityDomain(entityId: string): string {
  const dot = entityId.indexOf('.');
  return dot > 0 ? entityId.slice(0, dot) : '';
}

function reading(v: number): string {
  return Number.isInteger(v) ? String(v) : (Math.round(v * 10) / 10).toString();
}

function planHaLightColor(
  attrs: Readonly<Record<string, unknown>>,
  rgb: HouseRgb,
  white: number | undefined,
): Record<string, unknown> {
  if (white === undefined) return { rgb_color: rgb };
  const modes = Array.isArray(attrs.supported_color_modes)
    ? attrs.supported_color_modes.filter((m): m is string => typeof m === 'string')
    : [];
  if (modes.includes('rgbw')) return { rgbw_color: [rgb[0], rgb[1], rgb[2], white] };
  if (modes.includes('rgbww')) return { rgbww_color: [rgb[0], rgb[1], rgb[2], white, white] };
  return { rgb_color: mixRgbWhite(rgb, white) };
}

/**
 * Checks that `row` is an active Home Assistant connection that allows changes (not Look only) and still
 * matches `expectedTarget` when bound to a target fingerprint.
 */
export function assertHaWritable(
  row: CatalogConnectionRow | null | undefined,
  expectedTarget?: string,
): CatalogConnectionRow {
  if (row?.catalogId !== 'homeassistant') {
    throw houseConflict('source_changed', 'Home Assistant connection is no longer available.');
  }
  if (row.status !== 'active') {
    throw houseConflict('source_changed', 'Home Assistant connection is not active.');
  }
  if (expectedTarget !== undefined) {
    keepTarget(row, expectedTarget, row.id);
  }
  const refusal = buttonRefusal({ row });
  if (refusal) throw houseForbidden('read_only', refusal);
  return row;
}

/**
 * Plans a service call for one of the Home Assistant connection page's Controls buttons.
 */
export function planControlButtonCall(
  entityId: string,
  state: HaEntityStateSnapshot,
  action: string,
  value?: unknown,
): HaServiceCall {
  const domain = entityDomain(entityId);
  const name = str(state.a.friendly_name) ?? entityId;
  const data: Record<string, unknown> = { entity_id: entityId };
  if (state.s === 'unavailable') throw conflict(`${name} isn’t answering Home Assistant just now.`);

  switch (action) {
    case 'ha-switch': {
      if (!SWITCH_DOMAINS.has(domain)) break;
      const on = typeof value === 'boolean' ? value : state.s !== 'on';
      return {
        domain,
        service: on ? 'turn_on' : 'turn_off',
        data,
        message: `Turned ${on ? 'on' : 'off'} ${name}.`,
        title: `Turned ${on ? 'on' : 'off'} ${name}`,
        everyday: true,
      };
    }
    case 'ha-press': {
      const press = PRESS_DOMAINS[domain];
      if (!press) break;
      return {
        domain,
        service: press.service,
        data,
        message: `${press.done} ${name}.`,
        title: `${press.done} ${name}`,
        everyday: true,
      };
    }
    case 'ha-temp': {
      if (domain !== 'climate') break;
      const t = typeof value === 'number' ? value : Number(value);
      const min = num(state.a.min_temp) ?? 7;
      const max = num(state.a.max_temp) ?? 35;
      if (!Number.isFinite(t) || t < min || t > max)
        throw badRequest(`Choose a temperature from ${reading(min)} to ${reading(max)}.`);
      if (num(state.a.temperature) === null) throw conflict(`${name} keeps a range, not one temperature.`);
      const rounded = Math.round(t * 2) / 2;
      return {
        domain,
        service: 'set_temperature',
        data: { ...data, temperature: rounded },
        message: `Set ${name} to ${reading(rounded)}°.`,
        title: `Set ${name} to ${reading(rounded)}°`,
        everyday: true,
      };
    }
    case 'ha-cover': {
      if (domain !== 'cover') break;
      const verb = {
        open: ['open_cover', 'Opening', 'Opened'],
        close: ['close_cover', 'Closing', 'Closed'],
        stop: ['stop_cover', 'Stopped', 'Stopped'],
      }[String(value)];
      const bit = { open: 1, close: 2, stop: 8 }[String(value)];
      if (!verb || !bit || !((num(state.a.supported_features) ?? 0) & bit))
        throw badRequest(`${name} can’t do that.`);
      return {
        domain,
        service: verb[0] as string,
        data,
        message: `${verb[1]} ${name}.`,
        title: `${verb[2]} ${name}`,
        everyday: false,
      };
    }
    case 'ha-lock': {
      if (domain !== 'lock' || (value !== 'lock' && value !== 'unlock')) break;
      return {
        domain,
        service: value,
        data,
        message: `${value === 'lock' ? 'Locking' : 'Unlocking'} ${name}.`,
        title: `${value === 'lock' ? 'Locked' : 'Unlocked'} ${name}`,
        everyday: false,
      };
    }
    case 'ha-alarm': {
      if (domain !== 'alarm_control_panel') break;
      if (str(state.a.code_format))
        throw conflict(`${name} needs its code: arm or disarm it in Home Assistant.`);
      const plan = {
        arm_home: ['alarm_arm_home', 'Arming', 'Armed', 1, ' at home'],
        arm_away: ['alarm_arm_away', 'Arming', 'Armed', 2, ' (away)'],
        disarm: ['alarm_disarm', 'Disarming', 'Disarmed', 0, ''],
      }[String(value)] as [string, string, string, number, string] | undefined;
      if (!plan || (plan[3] && !((num(state.a.supported_features) ?? 0) & plan[3])))
        throw badRequest(`${name} can’t do that.`);
      return {
        domain,
        service: plan[0],
        data,
        message: `${plan[1]} ${name}${plan[4]}.`,
        title: `${plan[2]} ${name}${plan[4]}`,
        everyday: false,
      };
    }
  }
  throw badRequest(`${name} has no such control.`);
}

export interface PlanHouseCallInput {
  entityId: string;
  capabilityKind: HouseCapabilityKind;
  doorKind: HouseDoorKind | null;
  name: string;
  state: HaEntityStateSnapshot | null;
  action: HouseActionCommand;
  /** Device-level member climate limits (in their own stored unit). */
  deviceClimateLimits?: HouseClimateLimits | null;
  /** House-level member climate limits (in their own stored unit). */
  houseClimateLimits?: HouseClimateLimits | null;
  /** True when acting as the box owner (member limits do not apply; device bounds still hold). */
  isOwner?: boolean;
  /** Unit of `action.temperature` when different from `temperatureUnit` (defaults to `temperatureUnit`). */
  targetTemperatureUnit?: HouseTempUnit;
  /** Home Assistant's entity category: a setting (`config`, `diagnostic`) is never a door control. */
  entityCategory?: string | null;
  /** Home Assistant's registry platform (integration domain, e.g. `androidtv` or `motion_blinds`), when known. */
  haPlatform?: string | null;
  /** Stored media source list fallback when the live state currently omits `source_list` (e.g. standby). */
  mediaSources?: readonly string[] | null;
  /** Source temperature unit (`C` or `F`) used by the entity and for thermostat defaults when HA omits them. */
  temperatureUnit?: HouseTempUnit;
}

/** A brightness as Home Assistant's whole percent; anything above zero stays at least 1 %, because 0 is off. */
function wholePercent(brightness: number): number {
  const clamped = Math.min(100, Math.max(0, brightness));
  return clamped > 0 ? Math.max(1, Math.round(clamped)) : 0;
}

/**
 * Plans a typed Home Assistant `call_service` call for a Whombat House action, checking domain fit,
 * availability, door-word safety, supported features, climate range/limits, and code-protected locks/alarms.
 * Every thrown error carries a structured `details.code` so callers phrase from codes, never prose.
 */
export function planHouseHaCall(input: PlanHouseCallInput): HaServiceCall {
  const { entityId, capabilityKind, doorKind, name, state, action } = input;
  const domain = entityDomain(entityId);
  if (!domain) throw houseBadRequest('no_entity', `${name} has no valid Home Assistant entity.`);
  if (state?.s === 'unavailable') {
    throw houseConflict('unavailable', `${name} isn’t answering Home Assistant just now.`);
  }
  const attrs = state?.a ?? {};
  const baseData: Record<string, unknown> = { entity_id: entityId };

  // Door commands (via `house.door`).
  if (action.kind === 'door') {
    if (!doorKind) throw houseBadRequest('not_allowed', `${name} is not a door control.`);
    if (!state || state.s === 'unknown') {
      throw houseConflict(
        'unknown_state',
        `${name}’s state is unknown just now; try again once Home Assistant reports it.`,
      );
    }
    if (doorKind === 'lock') {
      if (domain !== 'lock') throw houseBadRequest('unsupported', `${name} cannot run lock commands.`);
      if (str(attrs.code_format)) {
        throw houseConflict('needs_code', `${name} needs its code in Home Assistant.`);
      }
      if (action.command !== 'lock' && action.command !== 'unlock') {
        throw houseBadRequest('unsupported', `${name} only supports Lock and Unlock.`);
      }
      return {
        domain: 'lock',
        service: action.command,
        data: baseData,
        message: `${action.command === 'lock' ? 'Locking' : 'Unlocking'} ${name}.`,
        title: `${action.command === 'lock' ? 'Locked' : 'Unlocked'} ${name}`,
        everyday: false,
      };
    }
    if (doorKind === 'cover') {
      if (domain !== 'cover') throw houseBadRequest('unsupported', `${name} cannot run cover commands.`);
      const mapping: Record<string, { service: string; bit: number; doing: string; done: string }> = {
        open: { service: 'open_cover', bit: 1, doing: 'Opening', done: 'Opened' },
        close: { service: 'close_cover', bit: 2, doing: 'Closing', done: 'Closed' },
        stop: { service: 'stop_cover', bit: 8, doing: 'Stopping', done: 'Stopped' },
      };
      const spec = mapping[action.command];
      const features = num(attrs.supported_features) ?? 0;
      if (!spec || !(features & spec.bit)) throw houseBadRequest('unsupported', `${name} can’t do that.`);
      return {
        domain: 'cover',
        service: spec.service,
        data: baseData,
        message: `${spec.doing} ${name}.`,
        title: `${spec.done} ${name}`,
        everyday: false,
      };
    }
    if (doorKind === 'pulse') {
      if (action.command !== 'open') throw houseBadRequest('unsupported', `${name} only supports Open.`);
      if (domain === 'button' || domain === 'input_button') {
        return {
          domain,
          service: 'press',
          data: baseData,
          message: `Opening ${name}.`,
          title: `Opened ${name}`,
          everyday: false,
        };
      }
      if (domain === 'switch' || domain === 'input_boolean') {
        return {
          domain,
          service: 'turn_on',
          data: baseData,
          message: `Opening ${name}.`,
          title: `Opened ${name}`,
          everyday: false,
        };
      }
      throw houseBadRequest('unsupported', `${name} cannot be pulsed.`);
    }
    if (doorKind === 'alarm') {
      if (domain !== 'alarm_control_panel') {
        throw houseBadRequest('unsupported', `${name} cannot run alarm commands.`);
      }
      if (str(attrs.code_format)) {
        throw houseConflict('needs_code', `${name} needs its code in Home Assistant.`);
      }
      const alarmMap: Record<string, { service: string; bit: number; doing: string; done: string }> = {
        arm_home: { service: 'alarm_arm_home', bit: 1, doing: 'Arming', done: 'Armed home' },
        arm_away: { service: 'alarm_arm_away', bit: 2, doing: 'Arming', done: 'Armed away' },
        arm_night: { service: 'alarm_arm_night', bit: 4, doing: 'Arming', done: 'Armed night' },
        disarm: { service: 'alarm_disarm', bit: 0, doing: 'Disarming', done: 'Disarmed' },
      };
      const spec = alarmMap[action.command];
      const features = num(attrs.supported_features);
      if (!spec || features === null || (spec.bit && !(features & spec.bit))) {
        throw houseBadRequest('unsupported', `${name} can’t do that.`);
      }
      return {
        domain: 'alarm_control_panel',
        service: spec.service,
        data: baseData,
        message: `${spec.doing} ${name}.`,
        title: `${spec.done} ${name}`,
        everyday: false,
      };
    }
    throw houseBadRequest('unsupported', `${name} is not a supported door control.`);
  }

  // Everyday and owner actions (via `house.act`): never allow door entities or door-word matches here.
  const entityDeviceClass = str(attrs.device_class)?.toLowerCase() ?? '';
  if (
    doorKind !== null ||
    domain === 'lock' ||
    domain === 'alarm_control_panel' ||
    (domain === 'cover' && DOOR_COVER_CLASSES.has(entityDeviceClass)) ||
    (DOOR_WORD_GUARD_DOMAINS.has(domain) &&
      namesADoor({ entityCategory: input.entityCategory, names: [entityId, name, str(attrs.friendly_name)] }))
  ) {
    throw houseBadRequest('not_allowed', 'Door, lock and gate controls must use house.door.');
  }
  if (state?.s === 'unknown' && !PRESS_DOMAINS[domain]) {
    throw houseConflict('unknown_state', `${name} isn’t answering Home Assistant just now.`);
  }

  switch (action.kind) {
    case 'toggle': {
      if (domain === 'media_player') {
        if (!state) throw houseConflict('unknown_state', `${name} isn’t answering Home Assistant just now.`);
        const features = num(attrs.supported_features) ?? 0;
        if (state.s === 'playing') {
          if (!(features & 1)) throw houseBadRequest('unsupported', `${name} can’t be paused.`);
          return {
            domain: 'media_player',
            service: 'media_pause',
            data: baseData,
            message: `Paused ${name}.`,
            title: `Paused ${name}`,
            everyday: true,
          };
        }
        if (!(features & 16384)) throw houseBadRequest('unsupported', `${name} can’t be played.`);
        return {
          domain: 'media_player',
          service: 'media_play',
          data: baseData,
          message: `Playing ${name}.`,
          title: `Played ${name}`,
          everyday: true,
        };
      }
      if (!SWITCH_DOMAINS.has(domain)) throw houseBadRequest('unsupported', `${name} can’t be toggled.`);
      if (!state) throw houseConflict('unknown_state', `${name} isn’t answering Home Assistant just now.`);
      const on = state.s !== 'on';
      return {
        domain,
        service: on ? 'turn_on' : 'turn_off',
        data: baseData,
        message: `Turned ${on ? 'on' : 'off'} ${name}.`,
        title: `Turned ${on ? 'on' : 'off'} ${name}`,
        everyday: true,
      };
    }
    case 'turn_on': {
      if (
        !SWITCH_DOMAINS.has(domain) &&
        domain !== 'media_player' &&
        domain !== 'valve' &&
        domain !== 'siren'
      ) {
        throw houseBadRequest('unsupported', `${name} can’t be turned on.`);
      }
      const extra: Record<string, unknown> = {};
      if (domain === 'light') {
        if (action.brightness !== undefined) extra.brightness_pct = wholePercent(action.brightness);
        if (action.colorTempK !== undefined) extra.color_temp_kelvin = Math.round(action.colorTempK);
        if (action.rgb !== undefined) Object.assign(extra, planHaLightColor(attrs, action.rgb, action.white));
      }
      return {
        domain,
        service: domain === 'valve' ? 'open_valve' : 'turn_on',
        data: { ...baseData, ...extra },
        message: `Turned on ${name}.`,
        title: `Turned on ${name}`,
        everyday: domain !== 'valve' && domain !== 'siren',
      };
    }
    case 'turn_off': {
      if (
        !SWITCH_DOMAINS.has(domain) &&
        domain !== 'media_player' &&
        domain !== 'valve' &&
        domain !== 'siren'
      ) {
        throw houseBadRequest('unsupported', `${name} can’t be turned off.`);
      }
      return {
        domain,
        service: domain === 'valve' ? 'close_valve' : 'turn_off',
        data: baseData,
        message: `Turned off ${name}.`,
        title: `Turned off ${name}`,
        everyday: domain !== 'valve' && domain !== 'siren',
      };
    }
    case 'set_brightness': {
      if (domain !== 'light') throw houseBadRequest('unsupported', `${name} has no brightness control.`);
      const pct = wholePercent(action.brightness);
      return {
        domain: 'light',
        service: pct === 0 ? 'turn_off' : 'turn_on',
        data: pct === 0 ? baseData : { ...baseData, brightness_pct: pct },
        message: pct === 0 ? `Turned off ${name}.` : `Set ${name} to ${pct}%.`,
        title: pct === 0 ? `Turned off ${name}` : `Set ${name} to ${pct}%`,
        everyday: true,
      };
    }
    case 'set_color_temp': {
      if (domain !== 'light') {
        throw houseBadRequest('unsupported', `${name} has no colour temperature control.`);
      }
      return {
        domain: 'light',
        service: 'turn_on',
        data: { ...baseData, color_temp_kelvin: Math.round(action.colorTempK) },
        message: `Updated ${name}.`,
        title: `Updated ${name}`,
        everyday: true,
      };
    }
    case 'set_color': {
      if (domain !== 'light') throw houseBadRequest('unsupported', `${name} has no colour control.`);
      return {
        domain: 'light',
        service: 'turn_on',
        data: { ...baseData, ...planHaLightColor(attrs, action.rgb, action.white) },
        message: `Updated ${name}.`,
        title: `Updated ${name}`,
        everyday: true,
      };
    }
    case 'set_cover': {
      if (domain !== 'cover') throw houseBadRequest('unsupported', `${name} is not a cover.`);
      const features = num(attrs.supported_features) ?? 0;
      if (
        action.position !== undefined &&
        action.tilt !== undefined &&
        input.haPlatform?.trim().toLowerCase() === 'motion_blinds'
      ) {
        if (!(features & 4)) throw houseBadRequest('unsupported', `${name} can’t set a position.`);
        if (!(features & 128)) throw houseBadRequest('unsupported', `${name} can’t set a tilt.`);
        const pos = Math.round(Math.min(100, Math.max(0, action.position)));
        const tilt = Math.round(Math.min(100, Math.max(0, action.tilt)));
        return {
          domain: 'motion_blinds',
          service: 'set_absolute_position',
          data: { ...baseData, absolute_position: pos, tilt_position: tilt },
          message: `Set ${name} to ${pos}% (tilt ${tilt}%).`,
          title: `Set ${name} to ${pos}%`,
          everyday: true,
        };
      }
      if (action.position !== undefined) {
        if (!(features & 4)) throw houseBadRequest('unsupported', `${name} can’t set a position.`);
        const pos = Math.round(Math.min(100, Math.max(0, action.position)));
        return {
          domain: 'cover',
          service: 'set_cover_position',
          data: { ...baseData, position: pos },
          message: `Set ${name} to ${pos}%.`,
          title: `Set ${name} to ${pos}%`,
          everyday: true,
        };
      }
      if (action.tilt !== undefined) {
        if (!(features & 128)) throw houseBadRequest('unsupported', `${name} can’t set a tilt.`);
        const tilt = Math.round(Math.min(100, Math.max(0, action.tilt)));
        return {
          domain: 'cover',
          service: 'set_cover_tilt_position',
          data: { ...baseData, tilt_position: tilt },
          message: `Set ${name} tilt to ${tilt}%.`,
          title: `Set ${name} tilt to ${tilt}%`,
          everyday: true,
        };
      }
      const cmd = action.command;
      if (!cmd) throw houseBadRequest('unsupported', 'Say how to move this cover.');
      const bit = { open: 1, close: 2, stop: 8 }[cmd];
      if (!bit || !(features & bit)) throw houseBadRequest('unsupported', `${name} can’t do that.`);
      const service = cmd === 'open' ? 'open_cover' : cmd === 'close' ? 'close_cover' : 'stop_cover';
      return {
        domain: 'cover',
        service,
        data: baseData,
        message: `${cmd === 'open' ? 'Opening' : cmd === 'close' ? 'Closing' : 'Stopping'} ${name}.`,
        title: `${cmd === 'open' ? 'Opened' : cmd === 'close' ? 'Closed' : 'Stopped'} ${name}`,
        everyday: true,
      };
    }
    case 'set_temperature': {
      if (domain !== 'climate') throw houseBadRequest('unsupported', `${name} is not a thermostat.`);
      if (!state) throw houseConflict('unavailable', `${name} isn’t answering Home Assistant just now.`);
      if (num(attrs.temperature) === null) {
        throw houseConflict('unsupported', `${name} keeps a range, not one temperature.`);
      }
      const sourceUnit = input.temperatureUnit ?? 'C';
      const targetUnit = action.unit ?? input.targetTemperatureUnit ?? sourceUnit;
      const isF = sourceUnit === 'F';
      const min = num(attrs.min_temp) ?? (isF ? 45 : 7);
      const max = num(attrs.max_temp) ?? (isF ? 95 : 35);
      const step = num(attrs.target_temp_step) ?? (isF ? 1 : 0.5);
      const resolved = resolveClimateTarget({
        target: action.temperature,
        targetUnit,
        sourceUnit,
        deviceMin: min,
        deviceMax: max,
        step,
        deviceLimits: input.deviceClimateLimits ?? null,
        houseLimits: input.houseClimateLimits ?? null,
        isOwner: input.isOwner ?? false,
      });
      if (!resolved.ok) {
        if (resolved.reason === 'member_limits') {
          throw houseForbidden('out_of_range', 'That temperature is outside the limits set for this house.', {
            reason: 'member_limits',
          });
        }
        throw houseBadRequest(
          'out_of_range',
          `Choose a temperature from ${reading(min)} to ${reading(max)}.`,
          { reason: 'device_range' },
        );
      }
      return {
        domain: 'climate',
        service: 'set_temperature',
        data: { ...baseData, temperature: resolved.temperature },
        message: `Set ${name} to ${reading(resolved.temperature)}°.`,
        title: `Set ${name} to ${reading(resolved.temperature)}°`,
        everyday: true,
      };
    }
    case 'set_climate_mode': {
      if (domain !== 'climate') throw houseBadRequest('unsupported', `${name} is not a thermostat.`);
      const modes = Array.isArray(attrs.hvac_modes)
        ? attrs.hvac_modes.filter((m): m is string => typeof m === 'string')
        : null;
      if (modes && modes.length > 0 && !modes.includes(action.mode)) {
        throw houseBadRequest('unsupported', `${name} does not support mode “${action.mode}”.`);
      }
      return {
        domain: 'climate',
        service: 'set_hvac_mode',
        data: { ...baseData, hvac_mode: action.mode },
        message: `Set ${name} mode to ${action.mode}.`,
        title: `Set ${name} mode to ${action.mode}`,
        everyday: false,
      };
    }
    case 'press': {
      const press = PRESS_DOMAINS[domain];
      if (!press || (capabilityKind !== 'button' && capabilityKind !== 'scene')) {
        throw houseBadRequest('unsupported', `${name} can’t be pressed.`);
      }
      return {
        domain,
        service: press.service,
        data: baseData,
        message: `${press.done} ${name}.`,
        title: `${press.done} ${name}`,
        everyday: true,
      };
    }
    case 'activate_scene': {
      if (domain !== 'scene' && domain !== 'script') {
        throw houseBadRequest('unsupported', `${name} is not a scene or script.`);
      }
      return {
        domain,
        service: 'turn_on',
        data: baseData,
        message: `Started ${name}.`,
        title: `Started ${name}`,
        everyday: true,
      };
    }
    case 'set_value': {
      if (domain === 'number' || domain === 'input_number') {
        if (typeof action.value !== 'number' || !Number.isFinite(action.value)) {
          throw houseBadRequest('unsupported', 'Provide a number.');
        }
        return {
          domain,
          service: 'set_value',
          data: { ...baseData, value: action.value },
          message: `Set ${name} to ${action.value}.`,
          title: `Set ${name} to ${action.value}`,
          everyday: false,
        };
      }
      if (domain === 'select' || domain === 'input_select') {
        if (typeof action.value !== 'string') throw houseBadRequest('unsupported', 'Choose an option.');
        return {
          domain,
          service: 'select_option',
          data: { ...baseData, option: action.value },
          message: `Set ${name} to ${action.value}.`,
          title: `Set ${name} to ${action.value}`,
          everyday: false,
        };
      }
      if (domain === 'text' || domain === 'input_text') {
        if (typeof action.value !== 'string') throw houseBadRequest('unsupported', 'Provide text.');
        return {
          domain,
          service: 'set_value',
          data: { ...baseData, value: action.value },
          message: `Updated ${name}.`,
          title: `Updated ${name}`,
          everyday: false,
        };
      }
      throw houseBadRequest('unsupported', `${name} does not accept that value.`);
    }
    case 'set_media': {
      if (domain !== 'media_player') {
        throw houseBadRequest('unsupported', `${name} is not a media player.`);
      }
      if (
        Number(action.volume !== undefined) +
          Number(action.command !== undefined) +
          Number(action.source !== undefined) !==
        1
      ) {
        throw houseBadRequest('unsupported', `Say one thing to do with ${name}.`);
      }
      const features = num(attrs.supported_features) ?? 0;
      if (action.source !== undefined) {
        if (!(features & 2048)) throw houseBadRequest('unsupported', `${name} can’t switch input.`);
        const sourceList = Array.isArray(attrs.source_list)
          ? attrs.source_list.filter((s): s is string => typeof s === 'string')
          : (input.mediaSources ?? null);
        const listed = sourceList !== null && sourceList.includes(action.source);
        if (!listed && !isHaBridgeMediaAppId(input.haPlatform, action.source)) {
          throw houseBadRequest('unsupported', `${name} doesn’t have source “${action.source}”.`);
        }
        return {
          domain: 'media_player',
          service: 'select_source',
          data: { ...baseData, source: action.source },
          message: `Switched ${name} to ${action.source}.`,
          title: `Switched ${name} to ${action.source}`,
          everyday: true,
        };
      }
      if (action.volume !== undefined) {
        if (!(features & 4)) throw houseBadRequest('unsupported', `${name} can’t set volume.`);
        if (!Number.isFinite(action.volume) || action.volume < 0 || action.volume > 100) {
          throw houseBadRequest('out_of_range', 'Choose a volume from 0 to 100.');
        }
        const pct = Math.round(action.volume);
        return {
          domain: 'media_player',
          service: 'volume_set',
          data: { ...baseData, volume_level: pct / 100 },
          message: `Set ${name} volume to ${pct}%.`,
          title: `Set ${name} volume to ${pct}%`,
          everyday: true,
        };
      }
      if (action.command === 'mute' || action.command === 'unmute') {
        if (!(features & 8)) throw houseBadRequest('unsupported', `${name} can’t be muted.`);
        const isMuted = action.command === 'mute';
        return {
          domain: 'media_player',
          service: 'volume_mute',
          data: { ...baseData, is_volume_muted: isMuted },
          message: `${isMuted ? 'Muted' : 'Unmuted'} ${name}.`,
          title: `${isMuted ? 'Muted' : 'Unmuted'} ${name}`,
          everyday: true,
        };
      }
      const cmdMap = {
        play: { service: 'media_play', bit: 16384, doing: 'Playing', done: 'Played' },
        pause: { service: 'media_pause', bit: 1, doing: 'Paused', done: 'Paused' },
        next: {
          service: 'media_next_track',
          bit: 32,
          doing: 'Skipped to next track on',
          done: 'Next track on',
        },
        previous: {
          service: 'media_previous_track',
          bit: 16,
          doing: 'Went to previous track on',
          done: 'Previous track on',
        },
      } as const;
      const spec = action.command ? cmdMap[action.command] : undefined;
      if (!spec || !(features & spec.bit)) {
        throw houseBadRequest('unsupported', `${name} can’t do that.`);
      }
      return {
        domain: 'media_player',
        service: spec.service,
        data: baseData,
        message: `${spec.doing} ${name}.`,
        title: `${spec.done} ${name}`,
        everyday: true,
      };
    }
  }
}
