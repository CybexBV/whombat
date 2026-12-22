/**
 * Home API 2.54: every button Home knows (HOM-325), for the owner and admins, who make the automations. `buttons` lists
 * them with a name, a room and the presses each can send. `buttons.find` listens while a person pushes one. `buttons.name`
 * names a button or a scene number. `rooms.off` says what goes off with a room.
 *
 * Finding changes nothing: a push does what it always does, automations included, and the app says so.
 */
import { z } from 'zod';
import { Count, DeviceId, Maker, Name, RoomId, RuleId, StateWord, Timestamp, ValueId } from '../common.js';
import { KnxGroupAddress } from '../model.js';
import { ButtonPress, ButtonPressWord, ButtonRef, HOME_BUTTONS_MINOR, SceneNumber } from './button-steps.js';
import { type HomeCallSpec, read } from './call-spec.js';

export const BUTTONS_PAGE = 50;
export const BUTTON_FIND_SECONDS = 60;
export const BUTTON_HEARD_MAX = 16;

export const ButtonRow = z.strictObject({
  button: ButtonRef,
  /** As the apps show it: the device's name when it has one button, else the device's and the button's (`Hall keypad · Top left`). */
  name: Name,
  device: DeviceId,
  room: RoomId.nullable(),
  maker: Maker,
  /** The presses it can send, in the order to offer them. Empty for a key that sends only scene numbers. */
  presses: z.array(ButtonPressWord).max(15),
  /** For a key that sends scene numbers: those named or used here. Any number from 1 to 64 may be chosen. */
  scenes: z
    .array(z.strictObject({ number: SceneNumber, name: Name.nullable() }))
    .max(64)
    .nullable(),
  /** A Zigbee remote's own words that no press above says. */
  others: z.array(StateWord).max(32),
  /** What this button switches by itself, without an automation: lights and blinds on the same KNX address. */
  switches: z.array(ValueId).max(8),
  /** The automations it starts. */
  rules: z.array(RuleId).max(32),
  last: z.strictObject({ at: Timestamp, press: ButtonPress }).nullable(),
});
export type ButtonRow = z.infer<typeof ButtonRow>;

export const ButtonsCursor = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const ButtonsInput = z.strictObject({
  room: RoomId.optional(),
  after: ButtonsCursor.optional(),
});
/** By room as Rooms has them, then name; those without a room last. */
export const ButtonsOutput = z.strictObject({
  buttons: z.array(ButtonRow).max(BUTTONS_PAGE),
  total: Count,
  next: ButtonsCursor.nullable(),
});

export const ButtonFindId = z.string().regex(/^bf_[a-z2-7]{16}$/);
export const ButtonHeard = z.discriminatedUnion('what', [
  z.strictObject({ what: z.literal('button'), at: Timestamp, button: ButtonRow, press: ButtonPress }),
  /** A KNX address Home has no device for. The app offers to add it (`knx.devices`). */
  z.strictObject({
    what: z.literal('unknown_knx'),
    at: Timestamp,
    address: KnxGroupAddress,
    scene: SceneNumber.nullable(),
  }),
]);
export type ButtonHeard = z.infer<typeof ButtonHeard>;

export const ButtonsFindInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('start') }),
  /** What was heard so far, for an app that lost its connection meanwhile. */
  z.strictObject({ action: z.literal('read'), find: ButtonFindId }),
  z.strictObject({ action: z.literal('stop'), find: ButtonFindId }),
]);
export const ButtonsFindOutput = z.strictObject({
  find: ButtonFindId,
  /** Null once it ended. */
  until: Timestamp.nullable(),
  /** Newest first. */
  heard: z.array(ButtonHeard).max(BUTTON_HEARD_MAX),
});

/** Live, only to the session that started this find. */
export const ButtonHeardLive = z.object({
  kind: z.literal('button_heard'),
  find: ButtonFindId,
  heard: ButtonHeard,
});
export type ButtonHeardLive = z.infer<typeof ButtonHeardLive>;

/** Name a button, or one scene number of a key; null goes back to the device's own name. */
export const ButtonsNameInput = z.strictObject({
  button: ButtonRef,
  scene: SceneNumber.optional(),
  name: Name.nullable(),
});
export const ButtonsNameOutput = z.strictObject({ button: ButtonRow });

/**
 * A light or switched device and whether it goes off with its room.
 * - `goes`: what happens now. A light goes unless someone left it out; a device stays on unless someone let it go.
 * - `choice`: what a person chose; null for Home's own rule.
 * - `stays`: why it can never go, whatever is chosen: it is marked essential, something else in Home runs it (energy,
 *   heating, water, the alarm, a door or gate), or Home can't switch it. `changed`: the device was replaced since someone
 *   let it go, so they choose again.
 */
export const RoomOffRow = z.strictObject({
  device: DeviceId,
  name: Name,
  room: RoomId,
  kind: z.enum(['light', 'device']),
  goes: z.boolean(),
  choice: z.enum(['goes', 'stays']).nullable(),
  stays: z.enum(['essential', 'managed', 'read_only', 'changed']).nullable(),
});
export type RoomOffRow = z.infer<typeof RoomOffRow>;

export const RoomsOffInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read'), room: RoomId }),
  z.strictObject({
    action: z.literal('set'),
    device: DeviceId,
    choice: z.enum(['goes', 'stays']).nullable(),
  }),
]);
export const RoomsOffOutput = z.strictObject({
  room: RoomId,
  /** Lights first, then devices, by name. A room with more says how many it left out; those follow Home's own rule. */
  rows: z.array(RoomOffRow).max(100),
  more: Count,
});

export const BUTTON_CALL_SPECS = {
  buttons: { ...read(ButtonsInput, ButtonsOutput), need: 'admin', since: HOME_BUTTONS_MINOR },
  'buttons.find': { ...read(ButtonsFindInput, ButtonsFindOutput), need: 'admin', since: HOME_BUTTONS_MINOR },
  'buttons.name': {
    ...read(ButtonsNameInput, ButtonsNameOutput),
    need: 'admin',
    changes: 'home_records',
    since: HOME_BUTTONS_MINOR,
  },
  'rooms.off': {
    ...read(RoomsOffInput, RoomsOffOutput),
    need: 'admin',
    changes: 'home_records',
    since: HOME_BUTTONS_MINOR,
  },
} as const satisfies Record<'buttons' | 'buttons.find' | 'buttons.name' | 'rooms.off', HomeCallSpec>;
