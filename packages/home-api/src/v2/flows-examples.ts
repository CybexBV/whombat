/**
 * Examples of Home API 2.36 in a made-up home (Hazel Row, invented): two reusable scripts, an extractor fan that runs
 * some minutes (`restart`: a new call starts its minutes again) and a garden bed's watering (`queued`, four at most:
 * one valve at a time), each used by two unrelated flows. The bathroom flow runs the fan after a shower, shorter at
 * night, and keeps it on for ten more minutes when the air hasn't dried in half an hour; the evening flow waters two
 * beds at once (the second waits its turn) and the pots up to three times until the soil is moist. `examples.ts` puts
 * these with the rest.
 */
import type { HomeCallName } from './calls.js';

const AT = '2026-12-17T18:05:00+01:00';
const UNDO_UNTIL = '2026-12-17T18:35:00+01:00';
const EXPIRES = '2026-12-24T18:05:00+01:00';

export const FLOW_REFS = {
  fan: 'hp_extractorfanaaaa',
  water: 'hp_gardenbedwateraa',
  bath: 'hr_bathhumidityaaaa',
  evening: 'hr_eveningwateraaaa',
  draft: 'hd_bathflowdraftaaa',
  undo: 'fu_Bath0flow0undo0ticketx',
  reviewed: '7d3e1a90c4b25f68e0a1d9c7b3f24e56',
  now: 'a0c94e7b1d3f2865e4b0c7a19d2f3e81',
} as const;

/** Runs a fan some minutes: switched on, a delay worked out from the minutes, switched off. */
export const FAN_SCRIPT = {
  script: FLOW_REFS.fan,
  name: 'Run a fan',
  about: 'Switches a fan on for some minutes, then off again.',
  runs: { mode: 'restart', max: 1 },
  params: [
    { kind: 'target', param: 'fan', name: 'Fan', required: true, ranges: ['on'], at: ['do.0', 'do.2'] },
    { kind: 'number', param: 'minutes', name: 'Minutes', min: 1, max: 60, whole: true },
  ],
  vars: [
    {
      var: 'seconds',
      name: 'Seconds',
      min: 60,
      max: 3600,
      whole: true,
      start: { op: 'multiply', of: [{ var: 'minutes' }, 60] },
    },
  ],
  do: [
    { do: 'set', device: 'bath-fan', control: 'on', value: true },
    { do: 'delay', seconds: { var: 'seconds' } },
    { do: 'set', device: 'bath-fan', control: 'on', value: false },
  ],
  revision: 3,
  changed: { by: 'Sam', at: '2026-12-10T09:12:00+01:00' },
} as const;

/** Waters one bed: its valve opened for some minutes, then closed. Queued, so two beds never water at once. */
export const WATER_SCRIPT = {
  script: FLOW_REFS.water,
  name: 'Water a bed',
  about: 'Opens one garden valve for some minutes. Beds take turns.',
  runs: { mode: 'queued', max: 4 },
  params: [
    { kind: 'target', param: 'valve', name: 'Valve', required: true, ranges: ['open'], at: ['do.0', 'do.2'] },
    { kind: 'number', param: 'minutes', name: 'Minutes', min: 1, max: 30, whole: true },
  ],
  vars: [
    {
      var: 'seconds',
      name: 'Seconds',
      min: 60,
      max: 1800,
      whole: true,
      start: { op: 'multiply', of: [{ var: 'minutes' }, 60] },
    },
  ],
  do: [
    { do: 'set', device: 'garden-valve-front', control: 'open', value: true },
    { do: 'delay', seconds: { var: 'seconds' } },
    { do: 'set', device: 'garden-valve-front', control: 'open', value: false },
  ],
  revision: 2,
  changed: { by: 'Sam', at: '2026-12-11T17:40:00+01:00' },
} as const;

const fanCall = (minutes: unknown) => ({
  do: 'call',
  script: FLOW_REFS.fan,
  revision: 3,
  wait: false,
  args: [
    { kind: 'target', param: 'fan', device: 'bath-fan', control: 'on' },
    { kind: 'number', param: 'minutes', value: minutes },
  ],
});

const waterCall = (valve: string, minutes: number) => ({
  do: 'call',
  script: FLOW_REFS.water,
  revision: 2,
  wait: true,
  args: [
    { kind: 'target', param: 'valve', device: valve, control: 'open' },
    { kind: 'number', param: 'minutes', value: minutes },
  ],
});

/**
 * After a shower: the fan for ten minutes (five at night), then wait up to half an hour for the air to dry; when it
 * hasn't, the fan runs ten minutes more. A new shower starts it again.
 */
export const BATH_FLOW = {
  when: [{ on: 'value', value: 'bath-humidity.humidity', test: { is: 'above', than: 70 } }],
  onlyIf: [],
  runs: { mode: 'restart', max: 1 },
  vars: [{ var: 'minutes', name: 'Fan minutes', min: 5, max: 30, whole: true, start: 10 }],
  do: [
    {
      do: 'choose',
      branches: [
        { if: [{ if: 'time', from: '22:00', to: '07:00' }], steps: [{ do: 'let', var: 'minutes', to: 5 }] },
      ],
      otherwise: [],
    },
    fanCall({ var: 'minutes' }),
    {
      do: 'wait_until',
      value: 'bath-humidity.humidity',
      test: { is: 'below', than: 60 },
      timeout: 1800,
      already: true,
      onTimeout: 'go_on',
      as: 'dried',
    },
    {
      do: 'choose',
      branches: [{ if: [{ if: 'waited', wait: 'dried', came: false }], steps: [fanCall(10)] }],
      otherwise: [],
    },
  ],
} as const;

/** At eight in the evening, unless it rained: both beds (in turn), then the pots until the soil is moist. */
export const EVENING_FLOW = {
  when: [{ on: 'time', at: '20:00' }],
  onlyIf: [{ if: 'value', value: 'garden-rain.today', test: { is: 'below', than: 2 } }],
  runs: { mode: 'single', max: 1 },
  vars: [],
  do: [
    {
      do: 'parallel',
      branches: [
        { steps: [waterCall('garden-valve-front', 10)] },
        { steps: [waterCall('garden-valve-back', 15)] },
      ],
    },
    {
      do: 'repeat',
      times: 3,
      until: [{ if: 'value', value: 'garden-soil.moisture', test: { is: 'above', than: 40 } }],
      steps: [waterCall('garden-valve-pots', 2), { do: 'wait', seconds: 300 }],
    },
  ],
} as const;

const fanUse = { script: FLOW_REFS.fan, name: 'Run a fan', revision: 3, current: 3 } as const;
const waterUse = { script: FLOW_REFS.water, name: 'Water a bed', revision: 2, current: 2 } as const;
const target = (device: string, control: string) => ({ device, control });
const noStep = {
  branch: null,
  turns: null,
  seconds: null,
  change: null,
  scene: null,
  admission: null,
} as const;

/** What the bathroom flow would do if it started now, at five past six: the day branch, the fan, the wait. */
export const BATH_DRY_RUN = {
  of: { of: 'rule', rule: FLOW_REFS.bath },
  at: AT,
  sent: 0,
  would: 'act',
  conditions: [],
  steps: [
    { ...noStep, at: 'do.0', do: 'choose', would: 'run', branch: 'otherwise' },
    { ...noStep, at: 'do.1', do: 'call', would: 'run', admission: 'start' },
    {
      ...noStep,
      at: 'do.1.script.0',
      do: 'set',
      would: 'run',
      change: { target: target('bath-fan', 'on'), to: true, now: false, refused: null },
    },
    { ...noStep, at: 'do.1.script.1', do: 'delay', would: 'run', seconds: 600 },
    {
      ...noStep,
      at: 'do.1.script.2',
      do: 'set',
      would: 'later',
      change: { target: target('bath-fan', 'on'), to: false, now: false, refused: null },
    },
    { ...noStep, at: 'do.2', do: 'wait_until', would: 'run', seconds: 1800 },
    { ...noStep, at: 'do.3', do: 'choose', would: 'later' },
    { ...noStep, at: 'do.3.branches.0.steps.0', do: 'call', would: 'later' },
  ],
  stepsMore: 3,
} as const;

/** The one call's example for the round trip: the bathroom flow in full. */
export const FLOW_CALL_EXAMPLES = {
  'rules.flows': {
    input: { action: 'flow', rule: FLOW_REFS.bath },
    output: {
      status: 'flow',
      flow: {
        rule: FLOW_REFS.bath,
        name: 'Bathroom fan after a shower',
        on: true,
        revision: 4,
        body: BATH_FLOW,
        scripts: [fanUse],
        size: { steps: 15, depth: 2, calls: 2, scriptDepth: 1 },
        changed: { by: 'Sam', at: '2026-12-12T08:30:00+01:00' },
      },
    },
  },
} as const satisfies Partial<Record<HomeCallName, { input: unknown; output: unknown }>>;

/** Every other answer of `rules.flows`, with the input that asks it. */
export const FLOW_EXAMPLES = {
  flows: {
    input: { action: 'flows' },
    output: {
      status: 'flows',
      flows: [
        {
          rule: FLOW_REFS.bath,
          name: 'Bathroom fan after a shower',
          on: true,
          revision: 4,
          runs: BATH_FLOW.runs,
          calls: [FLOW_REFS.fan],
          behind: false,
        },
        {
          rule: FLOW_REFS.evening,
          name: 'Evening watering',
          on: false,
          revision: 1,
          runs: EVENING_FLOW.runs,
          calls: [FLOW_REFS.water],
          behind: false,
        },
      ],
      next: null,
    },
  },
  draft: {
    input: { action: 'draft', name: 'Evening watering', body: EVENING_FLOW },
    output: {
      status: 'draft',
      draft: FLOW_REFS.draft,
      expires: EXPIRES,
      problems: [],
      size: { steps: 18, depth: 2, calls: 3, scriptDepth: 1 },
      writes: [
        target('garden-valve-front', 'open'),
        target('garden-valve-back', 'open'),
        target('garden-valve-pots', 'open'),
      ],
      scenes: [],
      scripts: [waterUse],
    },
  },
  draftProblems: {
    input: {
      action: 'draft',
      rule: FLOW_REFS.bath,
      revision: 4,
      name: 'Bathroom fan after a shower',
      body: { ...BATH_FLOW, do: [{ ...fanCall(90), revision: 2 }] },
    },
    output: {
      status: 'draft',
      draft: null,
      expires: null,
      problems: [
        { at: 'do.0', why: 'script_changed', script: FLOW_REFS.fan, param: null },
        { at: 'do.0', why: 'param_range', script: FLOW_REFS.fan, param: 'minutes' },
      ],
      size: { steps: 6, depth: 1, calls: 1, scriptDepth: 1 },
      writes: [target('bath-fan', 'on')],
      scenes: [],
      scripts: [{ ...fanUse, revision: 2 }],
    },
  },
  dryRun: {
    input: { action: 'dry_run', of: { of: 'rule', rule: FLOW_REFS.bath } },
    output: { status: 'dry_run', dryRun: BATH_DRY_RUN },
  },
  save: {
    input: {
      action: 'save',
      draft: FLOW_REFS.draft,
      reviewed: FLOW_REFS.reviewed,
      request: 'evening-water-1',
    },
    output: {
      status: 'saved',
      saved: { kind: 'flow', rule: FLOW_REFS.evening, revision: 1, on: false },
      again: false,
      undo: FLOW_REFS.undo,
      undoUntil: UNDO_UNTIL,
    },
  },
  undo: {
    input: { action: 'undo', undo: FLOW_REFS.undo, revision: 1 },
    output: { status: 'undone', undone: { kind: 'flow', rule: FLOW_REFS.evening, revision: null } },
  },
  scripts: {
    input: { action: 'scripts' },
    output: {
      status: 'scripts',
      scripts: [
        {
          script: FLOW_REFS.fan,
          name: 'Run a fan',
          revision: 3,
          runs: FAN_SCRIPT.runs,
          params: 2,
          usedBy: 1,
        },
        {
          script: FLOW_REFS.water,
          name: 'Water a bed',
          revision: 2,
          runs: WATER_SCRIPT.runs,
          params: 2,
          usedBy: 1,
        },
      ],
      next: null,
    },
  },
  script: {
    input: { action: 'script', script: FLOW_REFS.fan },
    output: {
      status: 'script',
      script: FAN_SCRIPT,
      usedBy: [{ rule: FLOW_REFS.bath, name: 'Bathroom fan after a shower', on: true, behind: false }],
      usedByMore: 0,
    },
  },
  scriptSave: {
    input: {
      action: 'script.save',
      script: FLOW_REFS.water,
      revision: 2,
      name: WATER_SCRIPT.name,
      about: WATER_SCRIPT.about,
      runs: WATER_SCRIPT.runs,
      params: WATER_SCRIPT.params,
      vars: WATER_SCRIPT.vars,
      do: WATER_SCRIPT.do,
      request: 'water-script-3',
    },
    output: {
      status: 'saved',
      saved: { kind: 'script', script: FLOW_REFS.water, revision: 3 },
      again: false,
      undo: 'fu_Water0script0undo0abcd',
      undoUntil: UNDO_UNTIL,
    },
  },
  scriptInUse: {
    input: { action: 'script.remove', script: FLOW_REFS.fan, revision: 3, request: 'fan-remove-1' },
    output: {
      status: 'refused',
      why: 'in_use',
      revision: 3,
      problems: [],
      usedBy: [FLOW_REFS.bath],
      operation: null,
    },
  },
  reviewChanged: {
    input: {
      action: 'save',
      draft: FLOW_REFS.draft,
      reviewed: FLOW_REFS.reviewed,
      request: 'evening-water-2',
    },
    output: {
      status: 'refused',
      why: 'review_changed',
      revision: null,
      problems: [],
      usedBy: [],
      operation: {
        problem: 'review_changed',
        at: null,
        operation: null,
        option: null,
        range: null,
        scene: null,
        review: FLOW_REFS.now,
      },
    },
  },
} as const;

const draftWith = (step: unknown) => ({
  action: 'draft',
  name: 'Bad flow',
  body: { ...BATH_FLOW, do: [step] },
});
const deep = (inner: unknown) => ({ do: 'repeat', times: 2, steps: [inner] });

/** Inputs every Home box refuses with `invalid_input` before reading anything. */
export const FLOWS_REFUSED = [
  {
    call: 'rules.flows',
    input: draftWith(deep(deep(deep({ do: 'repeat', times: 2, steps: [{ do: 'wait', seconds: 1 }] })))),
    why: 'four levels',
  },
  {
    call: 'rules.flows',
    input: draftWith({ do: 'repeat', times: 17, steps: [{ do: 'wait', seconds: 1 }] }),
    why: 'more than 16 turns',
  },
  {
    call: 'rules.flows',
    input: draftWith({ do: 'notify', to: { everyone: true }, title: 'Hi', says: 'Hi', urgent: false }),
    why: 'a message in a flow',
  },
  {
    call: 'rules.flows',
    input: draftWith({ do: 'set', device: 'helper', control: 'x', value: 1 }),
    why: 'a helper',
  },
  { call: 'rules.flows', input: draftWith({ do: 'delay', seconds: 30 }), why: 'a fixed delay' },
  { call: 'rules.flows', input: draftWith({ do: 'let', var: 'nothing', to: 1 }), why: 'an unknown name' },
  {
    call: 'rules.flows',
    input: draftWith({
      do: 'parallel',
      branches: [{ steps: [{ do: 'let', var: 'minutes', to: 6 }] }, { steps: [{ do: 'wait', seconds: 1 }] }],
    }),
    why: 'a variable set in a parallel branch',
  },
  {
    call: 'rules.flows',
    input: draftWith({ do: 'delay', seconds: { op: 'divide', of: [1, 2] } }),
    why: 'an operator that isn’t one',
  },
  {
    call: 'rules.flows',
    input: draftWith({ do: 'delay', seconds: '{{ states.sensor.x }}' }),
    why: 'a template',
  },
  {
    call: 'rules.flows',
    input: { action: 'draft', rule: FLOW_REFS.bath, name: 'No revision', body: BATH_FLOW },
    why: 'an edit without its revision',
  },
  {
    call: 'rules.flows',
    input: { action: 'save', draft: FLOW_REFS.draft, request: 'no-review-1' },
    why: 'a save without the review',
  },
  {
    call: 'rules.flows',
    input: { action: 'dry_run', of: { of: 'scene', scene: 'hs_aaaaaaaaaaaaaaaa' } },
    why: 'a dry run of a scene',
  },
  {
    call: 'rules.flows',
    input: { ...FLOW_EXAMPLES.scriptSave.input, runs: { mode: 'restart', max: 2 } },
    why: 'two runs that restart',
  },
  {
    call: 'rules.flows',
    input: {
      ...FLOW_EXAMPLES.scriptSave.input,
      params: [{ ...WATER_SCRIPT.params[0], at: ['do.1'] }, WATER_SCRIPT.params[1]],
    },
    why: 'a target filling a delay',
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
