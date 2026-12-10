/**
 * Control, from Home API 1.2: people on the Whombat and its screens switch lights, move blinds and valves, and set
 * heating, the charger, the Victron and the ventilation by hand.
 *
 * A control names a device, one of its values by its own word (`on`, `brightness`, `set-to`), the value wanted and a
 * request id the asking app makes once per tap. The Home box sends it straight to the device (KNX, Modbus TCP, a
 * Shelly's local RPC; never through Home Assistant), only to a target it knows and only within the value's range, and
 * nothing at all while an owner has paused control. It then waits a moment for the device to report back.
 *
 * Home Assistant and its automations keep running beside Home: the last writer wins. When something else changes a
 * value Whombat set, the live message says so (`overridden`), and the value's page shows it.
 */
import { z } from 'zod';
import {
  ColourValue,
  DeviceId,
  Name,
  Reading,
  RuleId,
  StateWord,
  Timestamp,
  Unit,
  ValueId,
} from './common.js';

/** The minor that brought control. An asker below it never sees a word of it. */
export const HOME_CONTROL_MINOR = 2;

/**
 * What Home does: it only watches (1.0, 1.1), or it switches too (from 1.2, always on, unless an owner paused it). An
 * asker below 1.2 is told `watching` whatever Home does.
 */
export const HOME_MODES = ['watching', 'switching'] as const;
export const HomeMode = z.enum(HOME_MODES);
export type HomeMode = z.infer<typeof HomeMode>;

/** The mode as an asker at `minor` may hear it. */
export function homeModeFor(minor: number, mode: HomeMode): HomeMode {
  return minor < HOME_CONTROL_MINOR ? 'watching' : mode;
}

/** A value's own word: its id after the device and the dot (`set-to` in `kitchen-thermostat.set-to`). */
export const ValueWord = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
export type ValueWord = z.infer<typeof ValueWord>;

/** The value a control names. */
export function controlValueId(device: DeviceId, control: ValueWord): ValueId {
  return `${device}.${control}`;
}

/**
 * The asking app makes one per tap, slide or press and sends it again with the same control after a lost answer. The
 * Home box remembers each asker's for `CONTROL_REQUEST_KEPT_SECONDS`: the same id again is answered as the first time
 * (`again: true`) and sends nothing.
 */
export const RequestId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
export type RequestId = z.infer<typeof RequestId>;
export const CONTROL_REQUEST_KEPT_SECONDS = 600;

/**
 * How long the Home box waits for a device to report back before it answers. A device that hasn't by then is
 * `not_confirmed`; one that moves (a blind, a valve) and has started is `on_its_way`.
 */
export const CONTROL_CONFIRM_WAIT_MS = 1500;

/**
 * What a value can hold and, when it is writable, what may be set: on or off, open or closed, a number from `min` to
 * `max` in steps of `step`, or one of a few states. Blinds are `closed` from 0 (open) to 100 (closed); valves `position`
 * from 0 (shut) to 100 (fully open). A slider snaps to the step, plus and minus move by one.
 */
export const NumberRange = z
  .object({
    kind: z.literal('number'),
    min: z.number(),
    max: z.number(),
    step: z.number().positive(),
    unit: Unit,
  })
  .refine((r) => r.min < r.max, 'min below max')
  .refine((r) => r.step <= r.max - r.min, 'a step fits the range');
export type NumberRange = z.infer<typeof NumberRange>;

export const ValueRange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('on') }),
  z.object({ kind: z.literal('open') }),
  NumberRange,
  z.object({ kind: z.literal('state'), states: z.array(StateWord).min(2).max(16) }),
  /** From Home API 2.8: hue (0–360) and saturation (0–100); drivers convert from xy or RGB. */
  z.object({ kind: z.literal('colour') }),
]);
export type ValueRange = z.infer<typeof ValueRange>;

/** A value to set: on or off and open or closed as true or false, a number, a state's word, or (from 2.8) a colour. */
export const ControlValue = z.union([z.boolean(), z.number(), StateWord, ColourValue]);
export type ControlValue = z.infer<typeof ControlValue>;

/** How far off a number may be from a step and still be on it, for numbers written in decimals. */
const STEP_SLACK = 1e-9;
/**
 * The most that slack may grow to on a range of very many steps. It stays well below half a step, or a value halfway
 * between two steps would count as on one.
 */
const STEP_SLACK_MAX = 0.25;

/** Whether a value fits a range: of its kind, and a number between min and max on a step. */
export function controlValueFits(range: ValueRange, value: ControlValue): boolean {
  switch (range.kind) {
    case 'on':
    case 'open':
      return typeof value === 'boolean';
    case 'state':
      return typeof value === 'string' && range.states.includes(value);
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      if (value < range.min || value > range.max) return false;
      const steps = (value - range.min) / range.step;
      const slack = Math.min(STEP_SLACK_MAX, STEP_SLACK * Math.max(1, Math.abs(steps)));
      return Math.abs(steps - Math.round(steps)) <= slack;
    }
    case 'colour':
      return (
        typeof value === 'object' &&
        value !== null &&
        typeof value.hue === 'number' &&
        Number.isFinite(value.hue) &&
        value.hue >= 0 &&
        value.hue <= 360 &&
        typeof value.saturation === 'number' &&
        Number.isFinite(value.saturation) &&
        value.saturation >= 0 &&
        value.saturation <= 100
      );
  }
}

/** How many decimals a number is written with, also when JavaScript writes it in exponent form (`1e-7`, `2.5e-8`). */
function decimalsOf(n: number): number {
  const [digits = '', exponent = '0'] = String(n).toLowerCase().split('e');
  const fraction = (digits.split('.')[1] ?? '').length;
  return Math.max(0, fraction - Number(exponent));
}

/**
 * A number put on the range's nearest step, between min and max: what a slider or a plus sends. It never leaves the
 * steps, even where max isn't on one (0 to 11 in threes tops out at 9), so `controlValueFits` always takes it.
 */
export function snapToRange(range: NumberRange, value: number): number {
  const clamped = Math.min(range.max, Math.max(range.min, value));
  const lastStep = Math.floor((range.max - range.min) / range.step + STEP_SLACK);
  const steps = Math.min(lastStep, Math.round((clamped - range.min) / range.step));
  const snapped = Math.min(range.max, Math.max(range.min, range.min + steps * range.step));
  // Round off what decimal steps leave behind (0.1 + 0.2), to the decimals of the step and of min. `toFixed` takes at
  // most 100; should rounding ever leave the steps, the unrounded value is on one.
  const decimals = Math.min(100, Math.max(decimalsOf(range.step), decimalsOf(range.min)));
  const rounded = Number(snapped.toFixed(decimals));
  return controlValueFits(range, rounded) ? rounded : snapped;
}

/** The reading a control asks for, as the value will read once the device has it. */
export function wantedReading(range: ValueRange, value: ControlValue): Reading | null {
  if (!controlValueFits(range, value)) return null;
  switch (range.kind) {
    case 'on':
      return { kind: 'on', on: value as boolean };
    case 'open':
      return { kind: 'open', open: value as boolean };
    case 'number':
      return { kind: 'number', value: value as number, unit: range.unit };
    case 'state':
      return { kind: 'state', state: value as string };
    case 'colour': {
      const c = value as ColourValue;
      return { kind: 'colour', hue: c.hue, saturation: c.saturation };
    }
  }
}

/* The calls ------------------------------------------------------------------------------------------------------ */

/** Strict: a field it doesn't name is refused, so nothing can ride along to a device. */
export const ControlInput = z.strictObject({
  device: DeviceId,
  /** The value's own word on that device. */
  control: ValueWord,
  value: ControlValue,
  request: RequestId,
});
export type ControlInput = z.infer<typeof ControlInput>;

/**
 * The device took it. `confirmed`: it reports the value wanted. `on_its_way`: it started and moves there (a blind, a
 * valve); a live message with this request and `confirmed: true` follows when it is there. `again`: this request was
 * answered before, and nothing was sent this time.
 */
export const ControlOutput = z.object({
  request: RequestId,
  value: ValueId,
  outcome: z.enum(['confirmed', 'on_its_way']),
  /** What the device reports now. */
  reading: Reading.nullable(),
  at: Timestamp,
  again: z.boolean(),
});
export type ControlOutput = z.infer<typeof ControlOutput>;

/**
 * Why control is paused, from Home API 2.4: the owner paused it (`owner`), or Home listens beside Home Assistant while
 * the home moves over (`shadow`, the move's Shadow; Whombat home.md HOM-122).
 */
export const PauseReason = z.enum(['owner', 'shadow']);
export type PauseReason = z.infer<typeof PauseReason>;

/** Whether control is paused, since when and by whom (the person who last paused or went on). */
export const PauseState = z.object({
  paused: z.boolean(),
  /** When it was last paused or went on; null if nobody ever paused it. */
  since: Timestamp.nullable(),
  by: Name.nullable(),
  /** From 2.4, while paused: why. Absent while control is on, and for an asker below 2.4. */
  reason: PauseReason.optional(),
});
export type PauseState = z.infer<typeof PauseState>;

export const PauseSetInput = z.strictObject({ paused: z.boolean() });

/* Who set a value, and how it went ------------------------------------------------------------------------------- */

/**
 * Who set a value from Whombat: a person by their name on the Whombat, a screen by its name, or, from Home API 2.1, the
 * Home box itself (`system`): one of its rules by its id and name, or with no rule (`rule: null`) the Home box's own
 * doing, such as a rule's program letting a device go. The Home box writes every command and pause down with one of
 * these doers (`DOERS`), so a room's history can say a rule did it. An asker at 2.0 never hears `system`
 * (`answerForMinor` in `v2/for-minor.ts`).
 */
export const SetBy = z.discriminatedUnion('who', [
  z.object({ who: z.literal('person'), name: Name }),
  z.object({ who: z.literal('screen'), name: Name.nullable() }),
  z.object({ who: z.literal('system'), rule: RuleId.nullable(), name: Name }),
]);
export type SetBy = z.infer<typeof SetBy>;

/** Every doer a command or a pause is written down with on the Home box. */
export const DOERS = ['person', 'screen', 'system'] as const satisfies readonly SetBy['who'][];
export type Doer = (typeof DOERS)[number];

/**
 * The last time Whombat set a value, and how it went: still `waiting` for the device, `on_its_way`, `confirmed`,
 * `not_confirmed` (sent, and the device never reported it), or `overridden` (something else, such as Home Assistant or
 * a wall switch, changed it since).
 */
export const LastSet = z.object({
  request: RequestId,
  by: SetBy,
  at: Timestamp,
  wanted: Reading,
  state: z.enum(['waiting', 'on_its_way', 'confirmed', 'not_confirmed', 'overridden']),
});
export type LastSet = z.infer<typeof LastSet>;

/** A live value's word that something other than Whombat changed a value Whombat set: what was set, by whom, when. */
export const Overridden = z.object({ request: RequestId, by: SetBy, at: Timestamp, wanted: Reading });
export type Overridden = z.infer<typeof Overridden>;
