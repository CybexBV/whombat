/**
 * The Victron connections' changes in plain words (docs/decisions/victron.md): what an approval asks (“turn the
 * inverter/charger off”) and what Done recently says it did (“Turned the inverter/charger off”). The Undo comes from the
 * write's own answer (`adapter.ts`), made from what the GX showed before and after it.
 */
import { VICTRON_EVCS_MODES } from '@whombat/core/devices/victron';
import type { CallWords } from '../connections/adapters/index';
import type { PreparedChange } from '../connections/changes';
import {
  AUTOSTART_NOTE,
  AUTOSTART_OFF_NOTE,
  BOTH_INPUTS_NOTE,
  boolValue,
  CHARGER_ONLY_NOTE,
  controlWord,
  DCDC_OFF_NOTE,
  DVCC_NOTE,
  deviceUnnamed,
  ECO_NOTE,
  FEED_IN_DC_NOTE,
  FEED_IN_NOTE,
  GENERATOR_RUN_NOTE,
  INVERTER_LIMIT_NOTE,
  INVERTER_ONLY_NOTE,
  PASSTHROUGH_NOTE,
  STANDBY_NOTE,
} from './controls';
import { victronKind } from './devices';

type Args = Readonly<Record<string, unknown>>;

const MODE_WORDS: Readonly<Record<string, string>> = {
  on: 'on',
  off: 'off',
  charger_only: 'to charger only',
  inverter_only: 'to inverter only',
  eco: 'to eco',
  standby: 'to standby',
};

const EV_MODES: ReadonlySet<string> = new Set(VICTRON_EVCS_MODES);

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
  dcdc: 'the DC-DC converter',
  battery: 'the battery',
};

/** Kinds whose Off cuts the AC power what they feed. */
const FEEDS_AC = new Set(['vebus', 'multi', 'acsystem', 'inverter']);

/** A table's own entry for a key, never one from the object's prototype (“constructor”). */
const own = (table: Readonly<Record<string, string>>, key: unknown): string | undefined =>
  typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
const none = (v: unknown) => v === 'none' || v === -1 || v === null;
/** A number from a call's value (16, "16"), or null. */
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const amount = (n: number, unit: string) => `${String(n).slice(0, 12)} ${unit}`;
/** A limit's phrase: removed (none), else limited to an amount; null for a value that is neither. */
const limit = (v: unknown, unit: string, removed: string, to: string) => {
  if (none(controlWord(v))) return removed;
  const n = num(v);
  return n === null ? null : `${to} ${amount(n, unit)}`;
};
/** A switch's phrase from its value, null when the value isn't a switch's. */
const onOff = (v: unknown, on: string, off: string) => {
  const b = boolValue(v);
  return b === null ? null : b ? on : off;
};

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
  const word = controlWord(value);
  const n = num(value);
  switch (control) {
    case 'mode': {
      const noun = own(DEVICE_NOUN, service) ?? 'the device';
      const words = own(MODE_WORDS, word);
      if (!words) return null;
      return words.startsWith('to ') ? `switch ${noun} ${words}` : `turn ${noun} ${words}`;
    }
    case 'input_limit':
      return n === null
        ? null
        : `set the AC input limit${typeof which === 'number' ? ` of input ${which}` : ''} to ${amount(n, 'A')}${
            n === 0 && service === 'vebus' ? ' (passthrough)' : ''
          }`;
    case 'ess_mode':
      return own(ESS_WORDS, word) ? `set ESS to ${own(ESS_WORDS, word)}` : null;
    case 'minimum_soc':
      return n === null ? null : `set the battery’s minimum charge to ${String(n).slice(0, 6)}%`;
    case 'grid_setpoint':
      return n === null ? null : `set the grid setpoint to ${amount(n, 'W')}`;
    case 'max_charge_current':
      // DVCC's own limit: it holds only the chargers DVCC controls, and only while DVCC is on, which Modbus can't say.
      return limit(value, 'A', 'remove DVCC’s charge current limit', 'set DVCC’s charge current limit to');
    case 'max_discharge_power':
      // ESS's own setting: the inverter ignores it in a power cut, so it is named, not said as limiting the inverter.
      return limit(value, 'W', 'remove ESS’s inverter power limit', 'set ESS’s inverter power limit to');
    case 'max_feed_in':
      return limit(value, 'W', 'remove ESS’s grid feed-in limit', 'set ESS’s grid feed-in limit to');
    // Each names the ESS setting changed: whether the solar inverters follow it is the GX's to do.
    case 'feed_in_dc':
      return onOff(value, 'turn ESS’s DC solar feed-in on', 'turn ESS’s DC solar feed-in off');
    case 'feed_in_ac':
      return onOff(value, 'turn ESS’s AC solar feed-in on', 'turn ESS’s AC solar feed-in off');
    case 'dynamic_ess':
      return word === 'auto' ? 'turn Dynamic ESS on' : word === 'off' ? 'turn Dynamic ESS off' : null;
    case 'relay': {
      const relay = typeof which === 'number' ? which : 1;
      return onOff(value, `switch relay ${relay} on`, `switch relay ${relay} off`);
    }
    // The GX shows its manual run on or off; its own conditions may still run the generator after a manual run ends.
    case 'generator':
      // The GX holds a start until the generator takes it (it warms up first): asked for, not started yet.
      return onOff(value, 'ask the generator for a manual run', 'end the manual generator run');
    case 'generator_autostart':
      return onOff(value, 'turn the generator’s autostart on', 'turn the generator’s autostart off');
    // The GX shows the setting it took, not that the car draws power: the mode, the sun or the car may hold it back.
    case 'ev_charging':
      return onOff(value, 'turn car charging on', 'turn car charging off');
    case 'ev_mode':
      return typeof word === 'string' && EV_MODES.has(word) ? `set the EV charger to ${word}` : null;
    case 'ev_current':
      return n === null ? null : `set the manual charging current to ${amount(n, 'A')}`;
    default:
      return null;
  }
}

/** Controls of one device where a system can have several (a mode, an input limit, an EV charger's settings). */
const DEVICE_CONTROLS: ReadonlySet<string> = new Set([
  'mode',
  'generator',
  'generator_autostart',
  'input_limit',
  'ev_charging',
  'ev_mode',
  'ev_current',
]);

/**
 * A device control's phrase with the device it is on, so two inverters' changes never read the same: “turn the
 * inverter off (Cabin)”. `where` is the device's name, or its unit when only that is known.
 */
export function phraseOn(phrase: string, control: string, where: string | null | undefined): string {
  return where && DEVICE_CONTROLS.has(control) ? `${phrase} (${where.slice(0, 40)})` : phrase;
}

/** A device's name for a change's words; none for the only one of its kind without a name of its own (“Inverter”). */
export function deviceWords(d: { device: string; service: string }): string | null {
  const name = d.device.trim();
  return !name || name.toLowerCase() === victronKind(d.service).name.toLowerCase() ? null : name;
}

/** A call's device by its unit, for an approval made before anything is read. */
const unitWords = (args: Args) => (typeof args.unit === 'number' ? `unit ${args.unit}` : null);

/** A typed control's change as a call asks it, with the unit it names. */
const setPhrase = (args: Args) => {
  const phrase = controlPhrase(text(args.control), args.value, args.which, args.service);
  return phrase ? phraseOn(phrase, text(args.control), unitWords(args)) : null;
};

/** A charging station setting's change: “turn car charging on”. */
export function evcsPhrase(setting: string, value: unknown): string | null {
  const word = controlWord(value);
  switch (setting) {
    case 'charging':
      return onOff(value, 'turn car charging on', 'turn car charging off');
    case 'mode':
      return typeof word === 'string' && EV_MODES.has(word) ? `set the charging station to ${word}` : null;
    case 'current': {
      const n = num(value);
      return n === null ? null : `set the manual charging current to ${amount(n, 'A')}`;
    }
    case 'autostart':
      return onOff(
        value,
        'turn the charging station’s autostart on',
        'turn the charging station’s autostart off',
      );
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
    ask: 'Asked',
    end: 'Ended',
    change: 'Changed',
  };
  return [past[verb] ?? `${verb.charAt(0).toUpperCase()}${verb.slice(1)}`, ...rest].join(' ');
}

const text = (v: unknown) => String(v ?? '').slice(0, 60);

export const VICTRON_CALL_WORDS: CallWords = {
  ask(tool, args) {
    if (tool === 'victron_set') return setPhrase(args);
    return null;
  },
  note(tool, args) {
    const word = controlWord(args.value);
    if (
      tool === 'victron_set' &&
      args.control === 'mode' &&
      word === 'off' &&
      (typeof args.service !== 'string' || FEEDS_AC.has(args.service))
    )
      return 'Whatever it powers loses power until it is switched back on.';
    if (tool === 'victron_set' && args.control === 'mode' && word === 'charger_only')
      return CHARGER_ONLY_NOTE;
    if (tool === 'victron_set' && args.control === 'mode' && word === 'off' && args.service === 'dcdc')
      return DCDC_OFF_NOTE;
    if (tool === 'victron_set' && args.control === 'mode' && word === 'standby') return STANDBY_NOTE;
    if (tool === 'victron_set' && args.control === 'mode' && word === 'eco') return ECO_NOTE;
    if (tool === 'victron_set' && args.control === 'mode' && word === 'inverter_only')
      return INVERTER_ONLY_NOTE;
    if (tool === 'victron_set' && args.control === 'max_charge_current' && !none(controlWord(args.value)))
      return DVCC_NOTE;
    if (tool === 'victron_set' && args.control === 'max_discharge_power' && !none(controlWord(args.value)))
      return INVERTER_LIMIT_NOTE;
    if (tool === 'victron_set' && args.control === 'relay')
      return 'Whatever is wired to that relay switches with it.';
    // The VE.Bus system's one limit register: a Quattro can take it on both inputs.
    if (
      tool === 'victron_set' &&
      args.control === 'input_limit' &&
      (typeof args.service !== 'string' || args.service === 'vebus')
    )
      return num(args.value) === 0 ? `${BOTH_INPUTS_NOTE} ${PASSTHROUGH_NOTE}` : BOTH_INPUTS_NOTE;
    if (tool === 'victron_set' && args.control === 'generator' && boolValue(args.value) === true)
      return GENERATOR_RUN_NOTE;
    if (tool === 'victron_set' && args.control === 'max_feed_in' && !none(controlWord(args.value)))
      return FEED_IN_NOTE;
    if (tool === 'victron_set' && args.control === 'feed_in_dc' && boolValue(args.value) === true)
      return FEED_IN_DC_NOTE;
    if (tool === 'victron_set' && args.control === 'generator_autostart')
      return boolValue(args.value) === true ? AUTOSTART_NOTE : AUTOSTART_OFF_NOTE;
    return null;
  },
  refuses(tool, args) {
    return tool === 'victron_set' ? deviceUnnamed(args) : null;
  },
};

export const EVCS_CALL_WORDS: CallWords = {
  ask(tool, args) {
    return tool === 'evcs_set' ? evcsPhrase(text(args.setting), args.value) : null;
  },
};

/* Done recently ------------------------------------------------------------------------------------ */

/**
 * A Victron change's title before the call, from its arguments. The write's own answer replaces it with the device it
 * changed and the Undo (`fromAnswer`), made from what the GX showed before and after: only a change that was taken gets
 * one.
 */
export function victronChange(tool: string, args: Args): PreparedChange | null {
  let phrase: string | null;
  if (tool === 'victron_set') phrase = setPhrase(args);
  else if (tool === 'evcs_set') phrase = evcsPhrase(text(args.setting), args.value);
  else return null;
  return {
    title: pastTense(phrase ?? 'change a setting on the Victron system'),
    undo: null,
    fromAnswer: true,
  };
}
