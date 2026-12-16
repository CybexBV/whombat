/**
 * Examples of Home API 2.21's routine workshop (`rules.workshop`), one for every action, in the design's made-up home:
 * Mara (the owner) makes the landing's light follow movement from the box's own template, keeps a hall timer, a school
 * run schedule, a note for the house and the downstairs temperature, and lets the doorbell's webhook start one rule.
 * `examples.ts` puts the first with the rest; the tests read every one.
 */
import { DISCOVERED_2_9 } from './connectors-examples.js';
import { RULE_IDS } from './rules-examples.js';

const AT = '2026-12-16T14:32:00+01:00';
const UNDO_UNTIL = '2026-12-16T15:02:00+01:00';
const MARA = { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor' } as const;
const TEO = { person: 'hp_teolindqvistaaaa', name: 'Teo Lindqvist' } as const;
const INES = { person: 'hp_inesrahmanaaaaaa', name: 'Ines Rahman' } as const;

export const WORKSHOP_IDS = {
  motionLight: 'hk_motionlightaaaaa',
  landingRule: 'hr_landinglightaaaa',
  doorbellRule: 'hr_doorbelllightaaa',
  doorbell: 'he_doorbellaaaaaaaa',
  washer: 'he_washeraaaaaaaaaa',
  calendar: 'he_familycalendaraa',
  review: 'rv_landing_light_01',
  undo: 'un_landing_light_01',
  leftRun: 'hn_everyoneleavesru',
} as const;

const motionBody = {
  kind: 'steps',
  when: [{ on: 'value', value: 'hall-motion.present', test: { is: 'present', present: true } }],
  onlyIf: [{ if: 'sun', is: 'down' }],
  do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: true }],
  until: {
    when: { on: 'value', value: 'hall-motion.present', test: { is: 'present', present: false }, for: 300 },
    do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: false }],
  },
} as const;

const motionParams = [
  {
    kind: 'source',
    param: 'movement',
    name: 'Movement sensor',
    required: true,
    reads: ['presence'],
    at: [
      { part: 'when', index: 0, field: 'source' },
      { part: 'until_when', index: 0, field: 'source' },
    ],
  },
  {
    kind: 'target',
    param: 'light',
    name: 'Light',
    required: true,
    ranges: ['on'],
    at: [
      { part: 'do', index: 0, field: 'target' },
      { part: 'until_do', index: 0, field: 'target' },
    ],
  },
  {
    kind: 'duration',
    param: 'quiet',
    name: 'Off after quiet for',
    required: false,
    min: 60,
    max: 3600,
    at: [{ part: 'until_when', index: 0, field: 'for' }],
  },
] as const;

export const MOTION_TEMPLATE = {
  template: WORKSHOP_IDS.motionLight,
  name: 'Light on movement',
  about: 'A light goes on when someone moves after sunset, and off again after a quiet while.',
  origin: 'built_in',
  body: motionBody,
  params: motionParams,
  revision: 1,
  changed: null,
} as const;

const landingArgs = [
  { param: 'movement', value: { kind: 'source', value: 'landing-motion.present' } },
  { param: 'light', value: { kind: 'target', device: 'landing-light', control: 'on' } },
  { param: 'quiet', value: { kind: 'duration', seconds: 120 } },
] as const;

export const LANDING_BODY = {
  kind: 'steps',
  when: [{ on: 'value', value: 'landing-motion.present', test: { is: 'present', present: true } }],
  onlyIf: [{ if: 'sun', is: 'down' }],
  do: [{ do: 'set', device: 'landing-light', control: 'on', value: true }],
  until: {
    when: { on: 'value', value: 'landing-motion.present', test: { is: 'present', present: false }, for: 120 },
    do: [{ do: 'set', device: 'landing-light', control: 'on', value: false }],
  },
} as const;

const landingDryRun = {
  of: { of: 'review', review: WORKSHOP_IDS.review },
  part: 'do',
  at: AT,
  sent: 0,
  would: 'not_met',
  triggers: [{ when: LANDING_BODY.when[0], next: null, permitted: true }],
  conditions: [{ holds: false, reading: { kind: 'sun', degrees: 12.3 } }],
  changes: [
    {
      step: 0,
      via: 'set',
      device: 'landing-light',
      value: 'landing-light.on',
      name: 'Landing light',
      now: { kind: 'on', on: false },
      wanted: { kind: 'on', on: true },
      expect: 'change',
      refused: null,
    },
  ],
  changesMore: 0,
  mode: null,
  messages: [],
  messagesMore: 0,
  waits: 0,
} as const;

export const HALL_TIMER = {
  helper: 'hall-timer',
  value: 'helper.hall-timer',
  name: 'Hall timer',
  spec: { kind: 'timer', seconds: 300, keepsAcrossRestart: true },
  reading: { kind: 'state', state: 'active' },
  text: null,
  endsAt: '2026-12-16T14:36:10+01:00',
  usedBy: [RULE_IDS.hallMotion],
  usedByMore: 0,
  problem: null,
  revision: 2,
} as const;

const helpers = [
  HALL_TIMER,
  {
    helper: 'school-run',
    value: 'helper.school-run',
    name: 'School run',
    spec: {
      kind: 'schedule',
      blocks: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '07:00', to: '08:30' }],
    },
    reading: { kind: 'on', on: false },
    text: null,
    endsAt: null,
    usedBy: [],
    usedByMore: 0,
    problem: null,
    revision: 1,
  },
  {
    helper: 'house-note',
    value: 'helper.house-note',
    name: 'Note for the house',
    spec: { kind: 'text', presets: [{ word: 'cleaner_today', text: 'The cleaner comes today' }] },
    reading: { kind: 'state', state: 'cleaner_today' },
    text: 'The cleaner comes today',
    endsAt: null,
    usedBy: [],
    usedByMore: 0,
    problem: null,
    revision: 3,
  },
  {
    helper: 'downstairs-temperature',
    value: 'helper.downstairs-temperature',
    name: 'Downstairs temperature',
    spec: {
      kind: 'derived',
      of: {
        op: 'mean',
        inputs: ['living-room.temperature', 'kitchen.temperature'],
        unit: '°C',
        atLeast: 1,
        staleAfter: 900,
      },
    },
    reading: { kind: 'number', value: 21.4, unit: '°C' },
    text: null,
    endsAt: null,
    usedBy: [],
    usedByMore: 0,
    problem: null,
    revision: 1,
  },
] as const;

export const DOORBELL_SOURCE = {
  source: WORKSHOP_IDS.doorbell,
  kind: 'webhook',
  name: 'Doorbell',
  value: 'event.doorbell',
  state: 'ready',
  methods: ['POST'],
  fields: [
    {
      field: { type: 'choice', field: 'button', name: 'Button', options: ['front', 'back'] },
      value: 'event.doorbell-button',
      exposed: true,
    },
  ],
  rules: [{ rule: WORKSHOP_IDS.doorbellRule, name: 'Porch light when the doorbell rings' }],
  last: '2026-12-16T11:02:00+01:00',
  revision: 4,
} as const;

const sources = [
  DOORBELL_SOURCE,
  {
    source: WORKSHOP_IDS.washer,
    kind: 'mqtt',
    name: 'Washing machine',
    value: 'event.washer',
    state: 'not_ready',
    methods: [],
    fields: [
      {
        field: { type: 'number', field: 'power', name: 'Power', min: 0, max: 4000, unit: 'W' },
        value: 'event.washer-power',
        exposed: false,
      },
    ],
    rules: [],
    last: null,
    revision: 1,
  },
  {
    source: WORKSHOP_IDS.calendar,
    kind: 'calendar',
    name: 'Family calendar',
    value: 'event.family-calendar',
    state: 'off',
    methods: [],
    fields: [],
    rules: [],
    last: null,
    revision: 1,
  },
] as const;

/** One input and output for every action of `rules.workshop`. */
export const WORKSHOP_EXAMPLES = {
  templates: {
    input: { action: 'templates' },
    output: {
      status: 'templates',
      templates: [
        {
          template: WORKSHOP_IDS.motionLight,
          name: MOTION_TEMPLATE.name,
          about: MOTION_TEMPLATE.about,
          origin: 'built_in',
          params: motionParams.map(({ param, name, kind, required }) => ({ param, name, kind, required })),
          revision: 1,
        },
      ],
      next: null,
    },
  },
  template: {
    input: { action: 'template', template: WORKSHOP_IDS.motionLight },
    output: { status: 'template', template: MOTION_TEMPLATE },
  },
  'template.save': {
    input: {
      action: 'template.save',
      name: 'Landing light on movement',
      about: 'The landing light follows movement after sunset.',
      body: LANDING_BODY,
      params: [motionParams[2]],
    },
    output: {
      status: 'saved',
      saved: { what: 'template', template: 'hk_landingtemplatea' },
      undo: 'un_template_02',
      undoUntil: UNDO_UNTIL,
    },
  },
  'template.remove': {
    input: { action: 'template.remove', template: 'hk_landingtemplatea', revision: 1 },
    output: {
      status: 'saved',
      saved: { what: 'template_removed', template: 'hk_landingtemplatea' },
      undo: 'un_template_03',
      undoUntil: UNDO_UNTIL,
    },
  },
  instantiate: {
    input: {
      action: 'instantiate',
      template: WORKSHOP_IDS.motionLight,
      revision: 1,
      name: 'Landing light on movement',
      args: landingArgs,
    },
    output: {
      status: 'instance',
      template: WORKSHOP_IDS.motionLight,
      name: 'Landing light on movement',
      body: LANDING_BODY,
      says: 'When someone moves on the landing after sunset, the landing light goes on, and off again after two minutes without movement.',
      rooms: ['landing'],
      problems: [],
      review: WORKSHOP_IDS.review,
      expires: '2026-12-16T14:42:00+01:00',
      dryRun: landingDryRun,
    },
  },
  'instance.save': {
    input: { action: 'instance.save', review: WORKSHOP_IDS.review },
    output: {
      status: 'saved',
      saved: { what: 'rule', rule: WORKSHOP_IDS.landingRule, on: false },
      undo: WORKSHOP_IDS.undo,
      undoUntil: UNDO_UNTIL,
    },
  },
  cancel: { input: { action: 'cancel', review: WORKSHOP_IDS.review }, output: { status: 'cancelled' } },
  helpers: { input: { action: 'helpers' }, output: { status: 'helpers', helpers, next: null } },
  'helper.save': {
    input: {
      action: 'helper.save',
      helper: 'hall-timer',
      revision: 1,
      name: 'Hall timer',
      spec: { kind: 'timer', seconds: 300, keepsAcrossRestart: true },
    },
    output: {
      status: 'saved',
      saved: { what: 'helper', helper: 'hall-timer' },
      undo: 'un_helper_0001',
      undoUntil: UNDO_UNTIL,
    },
  },
  'helper.remove': {
    input: { action: 'helper.remove', helper: 'hall-timer', revision: 2 },
    output: {
      status: 'refused',
      why: 'in_use',
      usedBy: [{ rule: RULE_IDS.hallMotion, name: 'Hall light on movement' }],
    },
  },
  'helper.set': {
    input: {
      action: 'helper.set',
      helper: 'hall-timer',
      request: 'rq_hall_timer_1',
      to: { kind: 'timer', do: 'start' },
    },
    output: { status: 'helper', helper: HALL_TIMER, request: 'rq_hall_timer_1', again: false },
  },
  sources: { input: { action: 'sources' }, output: { status: 'sources', sources, next: null } },
  'source.permissions.set': {
    input: {
      action: 'source.permissions.set',
      source: WORKSHOP_IDS.doorbell,
      revision: 3,
      rules: [WORKSHOP_IDS.doorbellRule],
      fields: ['button'],
    },
    output: {
      status: 'saved',
      saved: { what: 'permissions', source: WORKSHOP_IDS.doorbell },
      undo: 'un_doorbell_0004',
      undoUntil: UNDO_UNTIL,
    },
  },
  dry_run: {
    input: { action: 'dry_run', of: { of: 'review', review: WORKSHOP_IDS.review }, part: 'do' },
    output: { status: 'dry_run', dryRun: landingDryRun },
  },
  deliveries: {
    input: { action: 'deliveries', rule: RULE_IDS.everyoneLeaves, run: WORKSHOP_IDS.leftRun },
    output: {
      status: 'deliveries',
      rule: RULE_IDS.everyoneLeaves,
      run: WORKSHOP_IDS.leftRun,
      at: '2026-12-16T08:41:00+01:00',
      messages: [
        {
          part: 'do',
          step: 1,
          to: { everyone: true },
          title: 'Everyone left',
          urgent: false,
          recipients: [
            { ...MARA, status: 'sent', devices: 2, at: '2026-12-16T08:41:01+01:00' },
            { ...TEO, status: 'muted', devices: 0, at: null },
            { ...INES, status: 'no_devices', devices: 0, at: null },
          ],
        },
      ],
    },
  },
  skipped: {
    input: { action: 'skipped', rule: WORKSHOP_IDS.doorbellRule },
    output: {
      status: 'skipped',
      rule: WORKSHOP_IDS.doorbellRule,
      skips: [
        {
          at: '2026-12-16T11:02:00+01:00',
          part: 'do',
          because: { on: 'value', value: 'event.doorbell', test: { is: 'state', states: ['received'] } },
          skip: { why: 'not_met', index: 0, reading: { kind: 'sun', degrees: 9.8 } },
        },
        {
          at: '2026-12-15T03:10:00+01:00',
          part: 'do',
          because: null,
          skip: { why: 'missed', down: '2026-12-15T03:05:00+01:00' },
        },
      ],
      next: null,
    },
  },
  undo: {
    input: { action: 'undo', undo: WORKSHOP_IDS.undo },
    output: { status: 'undone', saved: { what: 'rule', rule: WORKSHOP_IDS.landingRule, on: false } },
  },
} as const;

/** `examples.ts`'s one example of `rules.workshop`. */
export const WORKSHOP_CALL_EXAMPLES = { 'rules.workshop': WORKSHOP_EXAMPLES.instantiate } as const;

/** Inputs the call's reader refuses, and why. */
export const WORKSHOP_REFUSED = [
  {
    call: 'rules.workshop',
    input: {
      ...WORKSHOP_EXAMPLES['template.save'].input,
      params: [{ ...motionParams[1], at: [{ part: 'do', index: 3, field: 'target' }] }],
    },
    why: 'a parameter fills a step the body has',
  },
  {
    call: 'rules.workshop',
    input: {
      ...WORKSHOP_EXAMPLES['template.save'].input,
      params: [{ ...motionParams[2], at: [{ part: 'do', index: 0, field: 'for' }] }],
    },
    why: 'a parameter fills a field of its own kind',
  },
  {
    call: 'rules.workshop',
    input: {
      action: 'helper.save',
      helper: 'quiet',
      revision: null,
      name: 'Quiet',
      spec: { kind: 'derived', of: { op: 'expression', text: 'a + b' } },
    },
    why: 'a derived value takes a fixed operator, never an expression',
  },
  {
    call: 'rules.workshop',
    input: { ...WORKSHOP_EXAMPLES['source.permissions.set'].input, token: 'x'.repeat(32) },
    why: 'nobody hands a source’s secret through the workshop',
  },
  {
    call: 'connectors.build.start',
    input: {
      discovery: DISCOVERED_2_9.airGradient.id,
      understood: true,
      reference: 'https://github.com/home-assistant/core',
    },
    why: 'a reference is a component’s name, never a URL',
  },
] as const;
