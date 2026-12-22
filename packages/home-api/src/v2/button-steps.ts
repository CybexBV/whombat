/**
 * What Home API 2.54 adds to a rule (HOM-325): a start on any button Home knows (`when` `{on: 'button'}`), and a step
 * that switches a room off (`do` `{do: 'room_off'}`). The calls that list, find and name buttons are in `buttons.ts`.
 */
import { z } from 'zod';
import { RoomId, StateWord, ValueId } from '../common.js';
import { KnxGroupAddress } from '../model.js';

export const HOME_BUTTONS_MINOR = 54;

/**
 * One button: the value it reports on. `address` only for a KNX value that listens to several addresses (a listener
 * brought in from Home Assistant): which one.
 */
export const ButtonRef = z.strictObject({ value: ValueId, address: KnxGroupAddress.optional() });
export type ButtonRef = z.infer<typeof ButtonRef>;

/**
 * The ways a person can use a button, the same words for every make. Each is one event of the device, so a start never
 * fires twice for one push:
 * - `press`: pushed down, at once. `release`: let go (KNX). `short`: a short push, once let go.
 * - `long`: held. A Hue or Shelly button says so while it is held, a KNX key once it is let go.
 * - `double`, `triple`: pushed that often.
 * - `on`, `off`: a key that switches. `brighter`, `darker`, `up`, `down`, `stop`: a key that dims or moves a blind.
 * - `turn_right`, `turn_left`: a dial starts to turn.
 */
export const BUTTON_PRESSES = [
  'press',
  'release',
  'short',
  'long',
  'double',
  'triple',
  'on',
  'off',
  'brighter',
  'darker',
  'up',
  'down',
  'stop',
  'turn_right',
  'turn_left',
] as const;
export const ButtonPressWord = z.enum(BUTTON_PRESSES);
export type ButtonPressWord = z.infer<typeof ButtonPressWord>;

export const SceneNumber = z.int().min(1).max(64);

export const ButtonPress = z.discriminatedUnion('is', [
  z.strictObject({ is: ButtonPressWord }),
  /** A KNX scene number, as ETS shows it. */
  z.strictObject({ is: z.literal('scene'), number: SceneNumber }),
  /** A word of the device's own that none of the above says (a Zigbee remote's `shake`). */
  z.strictObject({ is: z.literal('other'), word: StateWord }),
]);
export type ButtonPress = z.infer<typeof ButtonPress>;

export const RuleButtonWhen = z.strictObject({
  on: z.literal('button'),
  button: ButtonRef,
  press: ButtonPress,
  /** Also when a KNX device answers a read. Only kept on a rule brought in that had it; never set by an app. */
  replies: z.literal(true).optional(),
});
export type RuleButtonWhen = z.infer<typeof RuleButtonWhen>;

/**
 * Switch a room off. `lights`: every light in the room as it is then, but not one a person left out. `lights_and_devices`:
 * also the switched devices a person let go off with the room (`rooms.off`). Never anything else, whatever it is named.
 */
export const ROOM_OFF_WHAT = ['lights', 'lights_and_devices'] as const;
export const RULE_ROOM_OFF_STEP = {
  do: z.literal('room_off'),
  room: RoomId,
  what: z.enum(ROOM_OFF_WHAT),
} as const;
export const RuleRoomOffDo = z.strictObject(RULE_ROOM_OFF_STEP);
export type RuleRoomOffDo = z.infer<typeof RuleRoomOffDo>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const ruleWhenUses254 = (when: unknown): boolean => isObject(when) && when.on === 'button';
export const ruleDoUses254 = (step: unknown): boolean => isObject(step) && step.do === 'room_off';

/** The same press said once: for “each start once” and to find the rules a button starts. */
export function buttonPressKey(when: Pick<RuleButtonWhen, 'button' | 'press'>): string {
  const { button, press } = when;
  const how =
    press.is === 'scene' ? `scene:${press.number}` : press.is === 'other' ? `other:${press.word}` : press.is;
  return `${button.value}|${button.address ?? ''}|${how}`;
}
