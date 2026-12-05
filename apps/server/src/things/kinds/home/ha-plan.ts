/**
 * Plans the service call of one of the Home Assistant connection page's Controls buttons: every service must match the
 * entity's domain and supported features.
 */
import { badRequest, conflict } from '../../../lib/errors';
import { num, str } from '../../words';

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

const PRESS_DOMAINS: Record<string, { service: string; label: string; done: string }> = {
  scene: { service: 'turn_on', label: 'Activate', done: 'Activated' },
  script: { service: 'turn_on', label: 'Run', done: 'Started' },
  button: { service: 'press', label: 'Press', done: 'Pressed' },
  input_button: { service: 'press', label: 'Press', done: 'Pressed' },
};

function entityDomain(entityId: string): string {
  const dot = entityId.indexOf('.');
  return dot > 0 ? entityId.slice(0, dot) : '';
}

function reading(v: number): string {
  return Number.isInteger(v) ? String(v) : (Math.round(v * 10) / 10).toString();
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
