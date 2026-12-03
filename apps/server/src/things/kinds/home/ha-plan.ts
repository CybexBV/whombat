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
  type EffectiveClimateLimits,
  type HouseActionCommand,
  type HouseCapabilityKind,
  type HouseDoorKind,
  type HouseTempUnit,
  matchesDoorWords,
  withinClimateLimits,
} from '@whombat/core';
import { keepTarget } from '../../../connections/call-target';
import type { CatalogConnectionRow } from '../../../connections/types';
import { badRequest, conflict, forbidden } from '../../../lib/errors';
import { num, str } from '../../words';
import { buttonRefusal } from '../buttons';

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

/**
 * Checks that `row` is an active Home Assistant connection that allows changes (not Look only) and still
 * matches `expectedTarget` when bound to a target fingerprint.
 */
export function assertHaWritable(
  row: CatalogConnectionRow | null | undefined,
  expectedTarget?: string,
): CatalogConnectionRow {
  if (row?.catalogId !== 'homeassistant') {
    throw conflict('Home Assistant connection is no longer available.');
  }
  if (row.status !== 'active') {
    throw conflict('Home Assistant connection is not active.');
  }
  if (expectedTarget !== undefined) {
    keepTarget(row, expectedTarget, row.id);
  }
  const refusal = buttonRefusal({ row });
  if (refusal) throw forbidden(refusal);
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
  /** Effective climate target temperature limits for this viewer (in the entity's temperature unit). */
  climateLimits?: EffectiveClimateLimits;
  /** Source temperature unit (`C` or `F`) used for thermostat default min/max/step when HA omits them. */
  temperatureUnit?: HouseTempUnit;
}

/**
 * Plans a typed Home Assistant `call_service` call for a Whombat House action, checking domain fit,
 * availability, door-word safety, supported features, climate range/limits, and code-protected locks/alarms.
 */
export function planHouseHaCall(input: PlanHouseCallInput): HaServiceCall {
  const { entityId, capabilityKind, doorKind, name, state, action } = input;
  const domain = entityDomain(entityId);
  if (!domain) throw badRequest(`${name} has no valid Home Assistant entity.`);
  if (state?.s === 'unavailable') throw conflict(`${name} isn’t answering Home Assistant just now.`);
  const attrs = state?.a ?? {};
  const baseData: Record<string, unknown> = { entity_id: entityId };

  // Door commands (via `house.door`).
  if (action.kind === 'door') {
    if (!doorKind) throw badRequest(`${name} is not a door control.`);
    if (!state || state.s === 'unknown') {
      throw conflict(`${name}’s state is unknown just now; try again once Home Assistant reports it.`);
    }
    if (doorKind === 'lock') {
      if (domain !== 'lock') throw badRequest(`${name} cannot run lock commands.`);
      if (str(attrs.code_format)) throw conflict(`${name} needs its code in Home Assistant.`);
      if (action.command !== 'lock' && action.command !== 'unlock')
        throw badRequest(`${name} only supports Lock and Unlock.`);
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
      if (domain !== 'cover') throw badRequest(`${name} cannot run cover commands.`);
      const mapping: Record<string, { service: string; bit: number; doing: string; done: string }> = {
        open: { service: 'open_cover', bit: 1, doing: 'Opening', done: 'Opened' },
        close: { service: 'close_cover', bit: 2, doing: 'Closing', done: 'Closed' },
        stop: { service: 'stop_cover', bit: 8, doing: 'Stopping', done: 'Stopped' },
      };
      const spec = mapping[action.command];
      const features = num(attrs.supported_features) ?? 0;
      if (!spec || !(features & spec.bit)) throw badRequest(`${name} can’t do that.`);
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
      if (action.command !== 'open') throw badRequest(`${name} only supports Open.`);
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
      throw badRequest(`${name} cannot be pulsed.`);
    }
    if (doorKind === 'alarm') {
      if (domain !== 'alarm_control_panel') throw badRequest(`${name} cannot run alarm commands.`);
      if (str(attrs.code_format)) throw conflict(`${name} needs its code in Home Assistant.`);
      const alarmMap: Record<string, { service: string; bit: number; doing: string; done: string }> = {
        arm_home: { service: 'alarm_arm_home', bit: 1, doing: 'Arming', done: 'Armed home' },
        arm_away: { service: 'alarm_arm_away', bit: 2, doing: 'Arming', done: 'Armed away' },
        disarm: { service: 'alarm_disarm', bit: 0, doing: 'Disarming', done: 'Disarmed' },
      };
      const spec = alarmMap[action.command];
      const features = num(attrs.supported_features);
      if (!spec || features === null || (spec.bit && !(features & spec.bit)))
        throw badRequest(`${name} can’t do that.`);
      return {
        domain: 'alarm_control_panel',
        service: spec.service,
        data: baseData,
        message: `${spec.doing} ${name}.`,
        title: `${spec.done} ${name}`,
        everyday: false,
      };
    }
    throw badRequest(`${name} is not a supported door control.`);
  }

  // Everyday and owner actions (via `house.act`): never allow door entities or door-word matches here.
  const entityDeviceClass = str(attrs.device_class)?.toLowerCase() ?? '';
  if (
    doorKind !== null ||
    domain === 'lock' ||
    domain === 'alarm_control_panel' ||
    (domain === 'cover' && DOOR_COVER_CLASSES.has(entityDeviceClass)) ||
    (DOOR_WORD_GUARD_DOMAINS.has(domain) && matchesDoorWords(entityId, name, str(attrs.friendly_name)))
  ) {
    throw badRequest('Door, lock and gate controls must use house.door.');
  }
  if (state?.s === 'unknown' && !PRESS_DOMAINS[domain]) {
    throw conflict(`${name} isn’t answering Home Assistant just now.`);
  }

  switch (action.kind) {
    case 'toggle': {
      if (!SWITCH_DOMAINS.has(domain)) throw badRequest(`${name} can’t be toggled.`);
      if (!state) throw conflict(`${name} isn’t answering Home Assistant just now.`);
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
      if (!SWITCH_DOMAINS.has(domain) && domain !== 'media_player' && domain !== 'valve')
        throw badRequest(`${name} can’t be turned on.`);
      const extra: Record<string, unknown> = {};
      if (domain === 'light') {
        if (action.brightness !== undefined) extra.brightness_pct = Math.round(action.brightness);
        if (action.colorTempK !== undefined) extra.color_temp_kelvin = Math.round(action.colorTempK);
        if (action.rgb !== undefined) extra.rgb_color = action.rgb;
      }
      return {
        domain,
        service: domain === 'valve' ? 'open_valve' : 'turn_on',
        data: { ...baseData, ...extra },
        message: `Turned on ${name}.`,
        title: `Turned on ${name}`,
        everyday: domain !== 'valve',
      };
    }
    case 'turn_off': {
      if (!SWITCH_DOMAINS.has(domain) && domain !== 'media_player' && domain !== 'valve')
        throw badRequest(`${name} can’t be turned off.`);
      return {
        domain,
        service: domain === 'valve' ? 'close_valve' : 'turn_off',
        data: baseData,
        message: `Turned off ${name}.`,
        title: `Turned off ${name}`,
        everyday: domain !== 'valve',
      };
    }
    case 'set_brightness': {
      if (domain !== 'light') throw badRequest(`${name} has no brightness control.`);
      const pct = Math.round(Math.min(100, Math.max(0, action.brightness)));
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
      if (domain !== 'light') throw badRequest(`${name} has no colour temperature control.`);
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
      if (domain !== 'light') throw badRequest(`${name} has no colour control.`);
      return {
        domain: 'light',
        service: 'turn_on',
        data: { ...baseData, rgb_color: action.rgb },
        message: `Updated ${name}.`,
        title: `Updated ${name}`,
        everyday: true,
      };
    }
    case 'set_cover': {
      if (domain !== 'cover') throw badRequest(`${name} is not a cover.`);
      const features = num(attrs.supported_features) ?? 0;
      if (action.position !== undefined) {
        if (!(features & 4)) throw badRequest(`${name} can’t set a position.`);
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
        if (!(features & 128)) throw badRequest(`${name} can’t set a tilt.`);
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
      if (!cmd) throw badRequest('Say how to move this cover.');
      const bit = { open: 1, close: 2, stop: 8 }[cmd];
      if (!bit || !(features & bit)) throw badRequest(`${name} can’t do that.`);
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
      if (domain !== 'climate') throw badRequest(`${name} is not a thermostat.`);
      if (!state) throw conflict(`${name} isn’t answering Home Assistant just now.`);
      if (num(attrs.temperature) === null) throw conflict(`${name} keeps a range, not one temperature.`);
      const isF = input.temperatureUnit === 'F';
      const min = num(attrs.min_temp) ?? (isF ? 45 : 7);
      const max = num(attrs.max_temp) ?? (isF ? 95 : 35);
      const step = num(attrs.target_temp_step) ?? (isF ? 1 : 0.5);
      if (!Number.isFinite(action.temperature) || action.temperature < min || action.temperature > max) {
        throw badRequest(`Choose a temperature from ${reading(min)} to ${reading(max)}.`);
      }
      if (!withinClimateLimits(action.temperature, input.climateLimits ?? null)) {
        throw forbidden('That temperature is outside the limits set for this house.');
      }
      const rounded = Math.round(action.temperature / step) * step;
      return {
        domain: 'climate',
        service: 'set_temperature',
        data: { ...baseData, temperature: Math.round(rounded * 10) / 10 },
        message: `Set ${name} to ${reading(rounded)}°.`,
        title: `Set ${name} to ${reading(rounded)}°`,
        everyday: true,
      };
    }
    case 'set_climate_mode': {
      if (domain !== 'climate') throw badRequest(`${name} is not a thermostat.`);
      const modes = Array.isArray(attrs.hvac_modes)
        ? attrs.hvac_modes.filter((m): m is string => typeof m === 'string')
        : null;
      if (modes && modes.length > 0 && !modes.includes(action.mode)) {
        throw badRequest(`${name} does not support mode “${action.mode}”.`);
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
        throw badRequest(`${name} can’t be pressed.`);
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
        throw badRequest(`${name} is not a scene or script.`);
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
          throw badRequest('Provide a number.');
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
        if (typeof action.value !== 'string') throw badRequest('Choose an option.');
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
        if (typeof action.value !== 'string') throw badRequest('Provide text.');
        return {
          domain,
          service: 'set_value',
          data: { ...baseData, value: action.value },
          message: `Updated ${name}.`,
          title: `Updated ${name}`,
          everyday: false,
        };
      }
      throw badRequest(`${name} does not accept that value.`);
    }
  }
}
