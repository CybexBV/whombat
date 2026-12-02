/**
 * The Victron connections' changes in plain words (docs/decisions/victron.md): what an approval asks (“turn the
 * inverter/charger off”), what Done recently says it did (“Turned the inverter/charger off”), and the call that puts it
 * back, made from the value read just before the change.
 */
import type { CallWords } from '../connections/adapters/index';
import type { PreparedChange, ReadTool } from '../connections/changes';

type Args = Readonly<Record<string, unknown>>;

const MODE_WORDS: Readonly<Record<string, string>> = {
  on: 'on',
  off: 'off',
  charger_only: 'to charger only',
  inverter_only: 'to inverter only',
  eco: 'to eco',
  standby: 'to standby',
};

const ESS_WORDS: Readonly<Record<string, string>> = {
  optimized_batterylife: 'Optimized with BatteryLife',
  optimized: 'Optimized',
  keep_charged: 'Keep batteries charged',
};

/** What a mode control switches, by the device's kind. */
const DEVICE_NOUN: Readonly<Record<string, string>> = {
  vebus: 'the inverter/charger',
  multi: 'the inverter/charger',
  acsystem: 'the inverter/charger',
  inverter: 'the inverter',
  charger: 'the charger',
  solarcharger: 'the solar charger',
  alternator: 'the alternator charger',
  dcdc: 'the DC-DC charger',
  battery: 'the battery',
};

/** Kinds whose Off cuts the AC power what they feed. */
const FEEDS_AC = new Set(['vebus', 'multi', 'acsystem', 'inverter']);

const yes = (v: unknown) => v === true || v === 'true' || v === 'on' || v === 'start' || v === 1;
const none = (v: unknown) => v === 'none' || v === -1 || v === null;
const amount = (v: unknown, unit: string) => `${String(v).slice(0, 12)} ${unit}`;

/**
 * A phrase for a control's change, present tense: “turn the inverter/charger off”. `service` names the device a mode
 * switches; without it, “the device”.
 */
export function controlPhrase(
  control: string,
  value: unknown,
  which?: unknown,
  service?: unknown,
): string | null {
  const relay = typeof which === 'number' ? which : 1;
  switch (control) {
    case 'mode': {
      const noun = (typeof service === 'string' && DEVICE_NOUN[service]) || 'the device';
      const words = typeof value === 'string' ? MODE_WORDS[value] : undefined;
      if (!words) return null;
      return words.startsWith('to ') ? `switch ${noun} ${words}` : `turn ${noun} ${words}`;
    }
    case 'input_limit':
      return `set the AC input limit${typeof which === 'number' ? ` of input ${which}` : ''} to ${amount(value, 'A')}`;
    case 'ess_mode':
      return typeof value === 'string' && ESS_WORDS[value] ? `set ESS to ${ESS_WORDS[value]}` : null;
    case 'minimum_soc':
      return `set the battery’s minimum charge to ${String(value).slice(0, 6)}%`;
    case 'grid_setpoint':
      return `set the grid setpoint to ${amount(value, 'W')}`;
    case 'max_charge_current':
      return none(value)
        ? 'remove the battery charge current limit'
        : `limit battery charging to ${amount(value, 'A')}`;
    case 'max_discharge_power':
      return none(value)
        ? 'remove the inverter’s power limit'
        : `limit the inverter’s power to ${amount(value, 'W')}`;
    case 'max_feed_in':
      return none(value)
        ? 'remove the grid feed-in limit'
        : `limit feeding into the grid to ${amount(value, 'W')}`;
    case 'feed_in_dc':
      return yes(value) ? 'feed excess DC solar into the grid' : 'stop feeding excess DC solar into the grid';
    case 'feed_in_ac':
      return yes(value) ? 'feed excess AC solar into the grid' : 'stop feeding excess AC solar into the grid';
    case 'dynamic_ess':
      return value === 'auto' ? 'turn Dynamic ESS on' : 'turn Dynamic ESS off';
    case 'relay':
      return `switch relay ${relay} ${yes(value) ? 'on' : 'off'}`;
    case 'generator':
      return yes(value) ? 'start the generator' : 'stop the generator';
    case 'generator_autostart':
      return `turn the generator’s autostart ${yes(value) ? 'on' : 'off'}`;
    case 'ev_charging':
      return yes(value) ? 'start charging the car' : 'stop charging the car';
    case 'ev_mode':
      return typeof value === 'string' ? `set the EV charger to ${value}` : null;
    case 'ev_current':
      return `set the car’s charging current to ${amount(value, 'A')}`;
    default:
      return null;
  }
}

/** A charging station setting's change: “start charging the car”. */
export function evcsPhrase(setting: string, value: unknown): string | null {
  switch (setting) {
    case 'charging':
      return yes(value) ? 'start charging the car' : 'stop charging the car';
    case 'mode':
      return typeof value === 'string' ? `set the charging station to ${value}` : null;
    case 'current':
      return `set the car’s charging current to ${amount(value, 'A')}`;
    case 'autostart':
      return `turn the charging station’s autostart ${yes(value) ? 'on' : 'off'}`;
    default:
      return null;
  }
}

/** “start the generator” → “Started the generator”. */
export function pastTense(phrase: string): string {
  const [verb = '', ...rest] = phrase.split(' ');
  const past: Readonly<Record<string, string>> = {
    turn: 'Turned',
    switch: 'Switched',
    set: 'Set',
    remove: 'Removed',
    limit: 'Limited',
    feed: 'Fed',
    stop: 'Stopped',
    start: 'Started',
    change: 'Changed',
  };
  return [past[verb] ?? `${verb.charAt(0).toUpperCase()}${verb.slice(1)}`, ...rest].join(' ');
}

const text = (v: unknown) => String(v ?? '').slice(0, 60);

export const VICTRON_CALL_WORDS: CallWords = {
  ask(tool, args) {
    if (tool === 'victron_set')
      return controlPhrase(text(args.control), args.value, args.which, args.service);
    if (tool === 'victron_write')
      return `change ${text(args.path)} on your Victron system to ${text(args.value)}`;
    return null;
  },
  note(tool, args) {
    if (
      tool === 'victron_set' &&
      args.control === 'mode' &&
      (args.value === 'off' || args.value === 'charger_only') &&
      (typeof args.service !== 'string' || FEEDS_AC.has(args.service))
    )
      return 'Whatever it powers loses power until it is switched back on.';
    if (tool === 'victron_set' && args.control === 'relay')
      return 'Whatever is wired to that relay switches with it.';
    if (tool === 'victron_set' && args.control === 'generator' && yes(args.value))
      return 'It runs until it is stopped or its own conditions stop it.';
    if (tool === 'victron_write') return 'This writes straight to the GX. Undo puts the old value back.';
    return null;
  },
};

export const EVCS_CALL_WORDS: CallWords = {
  ask(tool, args) {
    return tool === 'evcs_set' ? evcsPhrase(text(args.setting), args.value) : null;
  },
};

/* Done recently and Undo --------------------------------------------------------------------------- */

const objectOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const same = (a: unknown, b: unknown) =>
  a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-6);

/** A control's value as the tool takes it, from what the person or agent passed (“Off” → off). */
function controlWord(v: unknown): unknown {
  return typeof v === 'string'
    ? v
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_')
    : v;
}

/**
 * A Victron change's title and Undo: the value is read before the change through the connection's own read tool, and
 * Undo sets it back while the change is still there (`expect`). Null when there is nothing to say better than the
 * generic words.
 */
export async function victronChange(
  connectionId: string,
  tool: string,
  args: Args,
  read: ReadTool,
): Promise<PreparedChange | null> {
  if (tool === 'victron_set') {
    if (!controlPhrase(text(args.control), controlWord(args.value), args.which, args.service)) return null;
    const res = await read('victron_controls', {});
    const controls = objectOf(res.structured)?.controls;
    const hits = (Array.isArray(controls) ? controls : [])
      .map(objectOf)
      .filter((c): c is Record<string, unknown> => c !== null)
      .filter(
        (c) =>
          c.control === args.control &&
          (args.unit === undefined || c.unit === args.unit) &&
          (args.service === undefined || c.service === args.service) &&
          (args.which === undefined || c.which === args.which),
      );
    const c = hits.length === 1 ? hits[0] : null;
    const title = pastTense(
      controlPhrase(text(args.control), controlWord(args.value), args.which, c?.service ?? args.service) ??
        '',
    );
    if (!c || c.locked || c.value === null || c.value === undefined || same(c.value, controlWord(args.value)))
      return { title, undo: null };
    return {
      title,
      detail: String(c.value),
      undo: {
        connectionId,
        tool: 'victron_set',
        args: {
          control: c.control,
          unit: c.unit,
          service: c.service,
          ...(typeof c.which === 'number' ? { which: c.which } : {}),
          value: c.value,
          expect: controlWord(args.value),
        },
      },
    };
  }
  if (tool === 'victron_write') {
    const path = text(args.path);
    const title = `Changed ${path} on the Victron system`;
    const res = await read('victron_device', { unit: args.unit, service: args.service, paths: [args.path] });
    const values = objectOf(objectOf(res.structured)?.values);
    const before = objectOf(values?.[path])?.value;
    if (res.isError || before === undefined || before === null || typeof before === 'string')
      return { title, undo: null };
    return {
      title,
      detail: String(before),
      undo: {
        connectionId,
        tool: 'victron_write',
        args: { unit: args.unit, service: args.service, path: args.path, value: before, expect: args.value },
      },
    };
  }
  if (tool === 'evcs_set') {
    const phrase = evcsPhrase(text(args.setting), controlWord(args.value));
    if (!phrase) return null;
    const title = pastTense(phrase);
    const res = await read('evcs_status', {});
    const s = objectOf(res.structured);
    const key = { charging: 'charging', mode: 'mode', current: 'set_current_a', autostart: 'autostart' }[
      text(args.setting)
    ];
    const before = key && s ? s[key] : undefined;
    if (res.isError || before === undefined || before === null || same(before, controlWord(args.value)))
      return { title, undo: null };
    return {
      title,
      detail: String(before),
      undo: {
        connectionId,
        tool: 'evcs_set',
        args: { setting: args.setting, value: before, expect: controlWord(args.value) },
      },
    };
  }
  return null;
}
