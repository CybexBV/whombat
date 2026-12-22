/** Linden Lane's buttons: a KNX keypad, a Hue remote and an address Home doesn't know yet. */
const keypadScenes = {
  button: { value: 'knx-keypad.key-3' },
  name: 'Keypad by the door · Scenes',
  device: 'knx-keypad',
  room: 'hall',
  maker: 'knx',
  presses: [],
  scenes: [
    { number: 1, name: 'Dinner' },
    { number: 2, name: 'Film' },
  ],
  others: [],
  switches: [],
  rules: ['hr_bbbbbbbbbbbbbbbb'],
  last: { at: '2026-12-22T16:00:31Z', press: { is: 'scene', number: 2 } },
} as const;
const remote = {
  button: { value: 'study-remote.button-1' },
  name: 'Study remote · Button 1',
  device: 'study-remote',
  room: 'study',
  maker: 'hue',
  presses: ['short', 'long', 'press'],
  scenes: null,
  others: [],
  switches: [],
  rules: [],
  last: null,
} as const;
const find = 'bf_cccccccccccccccc';
const heard = { what: 'button', at: '2026-12-22T16:10:04Z', button: remote, press: { is: 'short' } } as const;
const lamp = {
  device: 'study-lamp',
  name: 'Desk lamp',
  room: 'study',
  kind: 'light',
  goes: true,
  choice: null,
  stays: null,
} as const;
const plug = { ...lamp, device: 'study-screens', name: 'Screens', kind: 'device', goes: false } as const;

export const BUTTONS_EXAMPLES = {
  buttons: { input: {}, output: { buttons: [keypadScenes, remote], total: 2, next: null } },
  'buttons.find': {
    input: { action: 'start' },
    output: { find, until: '2026-12-22T16:11:00Z', heard: [] },
  },
  'buttons.name': {
    input: { button: remote.button, name: 'By the sofa' },
    output: { button: { ...remote, name: 'Study remote · By the sofa' } },
  },
  'rooms.off': {
    input: { action: 'read', room: 'study' },
    output: {
      room: 'study',
      rows: [lamp, plug, { ...plug, device: 'study-router', name: 'Router', stays: 'essential' }],
      more: 0,
    },
  },
} as const;

/** What the study's button does: the whole room off with one long press. */
export const BUTTON_RULE_BODY_EXAMPLE = {
  kind: 'steps',
  when: [{ on: 'button', button: remote.button, press: { is: 'long' } }],
  onlyIf: [],
  do: [{ do: 'room_off', room: 'study', what: 'lights_and_devices' }],
  until: null,
} as const;

export const BUTTON_LIVE_EXAMPLES = { button_heard: { kind: 'button_heard', find, heard } } as const;
export const BUTTON_FIND_READ_EXAMPLE = {
  find,
  until: '2026-12-22T16:11:00Z',
  heard: [heard, { what: 'unknown_knx', at: '2026-12-22T16:10:01Z', address: '6/1/9', scene: 4 }],
} as const;

export const BUTTONS_REFUSED = [
  { call: 'buttons.find', input: { action: 'read' }, why: 'reading names the find' },
  {
    call: 'rooms.off',
    input: { action: 'set', device: 'study-router', choice: 'goes', essential: false },
    why: 'essential is set with the device',
  },
] as const;
