/**
 * Examples of Home API 2.29's group actions (`group-actions.ts`), in the made-up home of the groups examples: Linden
 * Lane, owned by Mara Okafor, on Thursday 17 December 2026. Mara switches the living room's lights on and dims them,
 * which the floor lamp can't; switches the study's power group off, where nobody reviewed the lock yet; puts the garden's
 * lights in a rule of her own as two ordinary steps; and checks an older rule's steps against the living room's group.
 * All names, references, tokens and request ids are invented. `examples.ts` puts one of each call with the rest; the
 * tests read each.
 */
import { GROUP_REFS } from './groups-examples.js';

const EXPIRES = '2026-12-17T19:32:00+01:00';
const RAN = '2026-12-17T19:30:20+01:00';
const LATER = '2026-12-17T19:31:05+01:00';
const REVISION = 52;

/** Tokens a preview gives, and the request ids Mara's app made: random, invented. */
export const GROUP_ACTION_TOKENS = {
  livingOn: 'a1b2'.repeat(16),
  livingDim: 'c3d4'.repeat(16),
  studyOff: 'e5f6'.repeat(16),
} as const;
export const GROUP_ACTION_REQUESTS = {
  livingOn: 'rq_living_on_0001',
  livingDim: 'rq_living_dim_0002',
} as const;

const light = { kind: 'light', inverted: false } as const;
const off = { kind: 'on', on: false } as const;

const livingOn = [
  {
    ...light,
    member: 'living-ceiling.on',
    value: 'living-ceiling.on',
    device: 'living-ceiling',
    control: 'on',
    name: 'Living ceiling',
    room: 'living-room',
    to: true,
    now: off,
  },
  {
    ...light,
    member: 'living-floor-lamp.on',
    value: 'living-floor-lamp.on',
    device: 'living-floor-lamp',
    control: 'on',
    name: 'Floor lamp',
    room: 'living-room',
    to: true,
    now: off,
  },
  {
    ...light,
    member: 'living-reading-lamp.on',
    value: 'living-reading-lamp.on',
    device: 'living-reading-lamp',
    control: 'on',
    name: 'Reading lamp',
    room: 'living-room',
    to: true,
    now: null,
  },
] as const;

/** Dimming reaches each light's own brightness value; the floor lamp has none. */
const livingDim = [
  {
    ...light,
    member: 'living-ceiling.on',
    value: 'living-ceiling.brightness',
    device: 'living-ceiling',
    control: 'brightness',
    name: 'Living ceiling',
    room: 'living-room',
    to: 40,
    now: { kind: 'number', value: 100, unit: '%' },
  },
  {
    ...light,
    member: 'living-reading-lamp.on',
    value: 'living-reading-lamp.brightness',
    device: 'living-reading-lamp',
    control: 'brightness',
    name: 'Reading lamp',
    room: 'living-room',
    to: 40,
    now: { kind: 'number', value: 80, unit: '%' },
  },
] as const;

const ranOn = (i: number) => `${GROUP_ACTION_REQUESTS.livingOn}-m${i}`;

/** One example of each action; `examples.ts` uses `preview` as the call's example. */
export const GROUP_ACTION_EXAMPLES = {
  /** Mara switches the living room's lights on: all three are hers, reviewed when she made the group. */
  preview: {
    input: {
      action: 'preview',
      revision: REVISION,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'power', value: true },
    },
    output: {
      status: 'preview',
      revision: REVISION,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'power', value: true },
      writes: livingOn,
      skipped: [],
      skippedMore: 0,
      confirm: GROUP_ACTION_TOKENS.livingOn,
      expires: EXPIRES,
    },
  },
  /** Dimming to 40%: the floor lamp only switches, so it is left out and named. */
  dim: {
    input: {
      action: 'preview',
      revision: REVISION,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'brightness', value: 40 },
    },
    output: {
      status: 'preview',
      revision: REVISION,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'brightness', value: 40 },
      writes: livingDim,
      skipped: [{ member: 'living-floor-lamp.on', name: 'Floor lamp', why: 'no_action' }],
      skippedMore: 0,
      confirm: GROUP_ACTION_TOKENS.livingDim,
      expires: EXPIRES,
    },
  },
  /** The study's power group off: the lock joined it and nobody reviewed it, so it is left as it is. */
  study: {
    input: {
      action: 'preview',
      revision: REVISION,
      group: GROUP_REFS.studyPower,
      version: 3,
      set: { action: 'power', value: false },
    },
    output: {
      status: 'preview',
      revision: REVISION,
      group: GROUP_REFS.studyPower,
      version: 3,
      set: { action: 'power', value: false },
      writes: [
        {
          member: 'study-fan.on',
          value: 'study-fan.on',
          device: 'study-fan',
          control: 'on',
          name: 'Study fan',
          room: 'guest-room',
          kind: 'ventilation',
          to: false,
          inverted: false,
          now: { kind: 'on', on: true },
        },
        {
          member: 'study-desk-lamp.on',
          value: 'study-desk-lamp.on',
          device: 'study-desk-lamp',
          control: 'on',
          name: 'Study desk lamp',
          room: 'study',
          kind: 'plug',
          to: false,
          inverted: false,
          now: { kind: 'on', on: true },
        },
      ],
      skipped: [{ member: 'study-lock.on', name: 'Study lock', why: 'pending' }],
      skippedMore: 0,
      confirm: GROUP_ACTION_TOKENS.studyOff,
      expires: EXPIRES,
    },
  },
  /** The run: two lights report on; the reading lamp was sent the command and hasn't reported back. */
  run: {
    input: { action: 'run', confirm: GROUP_ACTION_TOKENS.livingOn, request: GROUP_ACTION_REQUESTS.livingOn },
    output: {
      status: 'ran',
      request: GROUP_ACTION_REQUESTS.livingOn,
      again: false,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'power', value: true },
      at: RAN,
      checked: RAN,
      outcomes: [
        {
          member: 'living-ceiling.on',
          value: 'living-ceiling.on',
          request: ranOn(0),
          result: 'confirmed',
          failure: null,
          reading: { kind: 'on', on: true },
        },
        {
          member: 'living-floor-lamp.on',
          value: 'living-floor-lamp.on',
          request: ranOn(1),
          result: 'confirmed',
          failure: null,
          reading: { kind: 'on', on: true },
        },
        {
          member: 'living-reading-lamp.on',
          value: 'living-reading-lamp.on',
          request: ranOn(2),
          result: 'not_confirmed',
          failure: null,
          reading: null,
        },
      ],
      skipped: 0,
    },
  },
  /** A minute later: the reading lamp reported on, and someone switched the floor lamp off at the wall. */
  result: {
    input: { action: 'result', request: GROUP_ACTION_REQUESTS.livingOn },
    output: {
      status: 'ran',
      request: GROUP_ACTION_REQUESTS.livingOn,
      again: true,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'power', value: true },
      at: RAN,
      checked: LATER,
      outcomes: [
        {
          member: 'living-ceiling.on',
          value: 'living-ceiling.on',
          request: ranOn(0),
          result: 'confirmed',
          failure: null,
          reading: { kind: 'on', on: true },
        },
        {
          member: 'living-floor-lamp.on',
          value: 'living-floor-lamp.on',
          request: ranOn(1),
          result: 'overridden',
          failure: null,
          reading: { kind: 'on', on: false },
        },
        {
          member: 'living-reading-lamp.on',
          value: 'living-reading-lamp.on',
          request: ranOn(2),
          result: 'confirmed',
          failure: null,
          reading: { kind: 'on', on: true },
        },
      ],
      skipped: 0,
    },
  },
  /** A dimming run while the reading lamp's bridge is away: the ceiling dims, the lamp isn't reached. */
  failed: {
    input: {
      action: 'run',
      confirm: GROUP_ACTION_TOKENS.livingDim,
      request: GROUP_ACTION_REQUESTS.livingDim,
    },
    output: {
      status: 'ran',
      request: GROUP_ACTION_REQUESTS.livingDim,
      again: false,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'brightness', value: 40 },
      at: RAN,
      checked: RAN,
      outcomes: [
        {
          member: 'living-ceiling.on',
          value: 'living-ceiling.brightness',
          request: `${GROUP_ACTION_REQUESTS.livingDim}-m0`,
          result: 'confirmed',
          failure: null,
          reading: { kind: 'number', value: 40, unit: '%' },
        },
        {
          member: 'living-reading-lamp.on',
          value: 'living-reading-lamp.brightness',
          request: `${GROUP_ACTION_REQUESTS.livingDim}-m1`,
          result: 'failed',
          failure: 'unreachable',
          reading: null,
        },
      ],
      skipped: 1,
    },
  },
  /** The garden's lights as two ordinary steps, for a rule that has fifteen steps free. */
  expand: {
    input: {
      action: 'expand',
      revision: REVISION,
      group: GROUP_REFS.gardenLights,
      version: 2,
      set: { action: 'power', value: true },
      slots: 15,
    },
    output: {
      status: 'expansion',
      revision: REVISION,
      group: GROUP_REFS.gardenLights,
      version: 2,
      set: { action: 'power', value: true },
      writes: [
        {
          ...light,
          member: 'garden-path.on',
          value: 'garden-path.on',
          device: 'garden-path',
          control: 'on',
          name: 'Garden path',
          room: 'garden',
          to: true,
          now: off,
        },
        {
          ...light,
          member: 'garden-wall.on',
          value: 'garden-wall.on',
          device: 'garden-wall',
          control: 'on',
          name: 'Garden wall',
          room: 'garden',
          to: true,
          now: off,
        },
      ],
      steps: [
        { do: 'set', device: 'garden-path', control: 'on', value: true },
        { do: 'set', device: 'garden-wall', control: 'on', value: true },
      ],
      skipped: [],
      skippedMore: 0,
    },
  },
  /**
   * An older rule's steps against the living room's group now: the ceiling and the floor lamp are members, the hall
   * lamp never was, and the reading lamp the group writes is one the steps don't reach.
   */
  drift: {
    input: {
      action: 'drift',
      group: GROUP_REFS.livingLights,
      steps: [
        { do: 'set', device: 'living-ceiling', control: 'on', value: true },
        { do: 'set', device: 'living-floor-lamp', control: 'on', value: true },
        { do: 'set', device: 'hall-lamp', control: 'on', value: true },
      ],
    },
    output: {
      status: 'drift',
      revision: REVISION,
      group: GROUP_REFS.livingLights,
      version: 1,
      steps: [
        { value: 'living-ceiling.on', state: 'member' },
        { value: 'living-floor-lamp.on', state: 'member' },
        { value: 'hall-lamp.on', state: 'not_member' },
      ],
      uncovered: 1,
    },
  },
  /** Mara's study preview after Bring in changed the group: the version moved on, so she previews again. */
  stale: {
    input: { action: 'run', confirm: GROUP_ACTION_TOKENS.studyOff, request: 'rq_study_off_0003' },
    output: { status: 'refused', why: 'stale', revision: REVISION + 1 },
  },
} as const;

export const GROUP_ACTION_CALL_EXAMPLES = {
  'groups.actions': GROUP_ACTION_EXAMPLES.preview,
} as const;

/** Inputs the call refuses before the Home box looks at them. */
export const GROUP_ACTIONS_REFUSED = [
  {
    call: 'groups.actions',
    input: {
      action: 'preview',
      revision: REVISION,
      group: 'group.living_room',
      version: 1,
      set: { action: 'power', value: true },
    },
    why: 'a group is the Home box’s own reference, never Home Assistant’s entity',
  },
  {
    call: 'groups.actions',
    input: {
      action: 'preview',
      revision: REVISION,
      group: GROUP_REFS.livingLights,
      set: { action: 'power', value: true },
    },
    why: 'a command names the group’s version the owner saw',
  },
  {
    call: 'groups.actions',
    input: {
      action: 'preview',
      revision: REVISION,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'brightness', value: 140 },
    },
    why: 'a brightness is a percentage',
  },
  {
    call: 'groups.actions',
    input: {
      action: 'preview',
      revision: REVISION,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'power', value: 'on' },
    },
    why: 'on or off is true or false, never a word',
  },
  {
    call: 'groups.actions',
    input: {
      action: 'preview',
      revision: REVISION,
      group: GROUP_REFS.livingLights,
      version: 1,
      set: { action: 'power', value: true, service: 'light.turn_on' },
    },
    why: 'nothing rides along with a command',
  },
  {
    call: 'groups.actions',
    input: { action: 'run', confirm: GROUP_ACTION_TOKENS.livingOn, request: 'r'.repeat(57) },
    why: 'a run’s request id leaves room for each member’s',
  },
  {
    call: 'groups.actions',
    input: { action: 'run', request: GROUP_ACTION_REQUESTS.livingOn },
    why: 'a run names the preview’s token',
  },
  {
    call: 'groups.actions',
    input: {
      action: 'expand',
      revision: REVISION,
      group: GROUP_REFS.gardenLights,
      version: 2,
      set: { action: 'power', value: true },
      slots: 17,
    },
    why: 'a rule has at most sixteen steps',
  },
  {
    call: 'groups.actions',
    input: { action: 'drift', group: GROUP_REFS.livingLights, steps: [] },
    why: 'drift compares at least one step',
  },
  {
    call: 'groups.actions',
    input: {
      action: 'drift',
      group: GROUP_REFS.livingLights,
      steps: [{ do: 'scene', scene: 'hs_kitchendinneraaa' }],
    },
    why: 'only set steps are a group’s',
  },
] as const;
