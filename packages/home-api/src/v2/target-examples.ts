/** Shared fixtures for the box and every companion. Times and identifiers are invented. */
import { ENERGY_TARIFF_EXAMPLE } from './energy-examples.js';
import { RULE_IDS } from './rules-examples.js';

const at = '2026-12-12T14:32:00+01:00';
const expires = '2026-12-12T14:42:00+01:00';
const end = { kind: 'timer', at: '2026-12-12T15:32:00+01:00' };
const target = 'ht_readinglampaaaaa';
const second = 'ht_secondlampaaaaaa';
const device = 'living-bridge';
const value = 'living-bridge.left-on';
const request = 'press-lamp-123';
const intent = { action: 'power', value: false };
const review = 'review-123';
const choice = { request, target, revision: 6, choice: { kind: 'set', intent, seconds: 3600 } };
const decision = {
  request,
  at,
  requested: intent,
  reason: 'manual',
  result: { kind: 'chosen', chosen: intent, channel: value, feedback: { status: 'pending' } },
};
const freshness = { state: 'fresh', at, validUntil: expires };
const hold = { origin: 'yours', scope: 'target', end, resume: true, extend: true };
const lamp = {
  target,
  revision: 7,
  room: 'living-room',
  name: 'Reading lamp',
  kind: 'light',
  device,
  channels: { power: value },
  state: { basis: 'measured', reading: { kind: 'on', on: true }, source: value, freshness },
  capabilities: [{ action: 'power', value, range: { kind: 'on' }, permission: 'allowed' }],
  handover: { state: 'active', writer: 'home' },
  unavailable: null,
  hold,
  decision,
  dependencies: [{ source: value, freshness, required: true }],
};
const report = { batch: 'batch-off-321', request: 'press-off-321', expires };
const legacy = { where: { room: 'living-room' }, switched: 1, alreadyOff: 0, failed: [], at };
const pending = {
  target: second,
  device,
  value: 'living-bridge.right-on',
  command: 'command-right',
  status: 'pending',
};
const results = {
  ...report,
  at,
  results: [{ target, device, value, command: 'command-left', status: 'confirmed' }, pending],
  next: null,
};
const shared = {
  privacy: 'shared',
  expires,
  targets: [
    {
      target,
      revision: 7,
      kind: 'light',
      power: 'unknown',
      percent: null,
      basis: 'unknown',
      result: 'pending',
      end,
      controls: [],
    },
  ],
  next: null,
};
const run = { rule: 'hr_livingclimateaaa', run: 'hn_livingclimateaaa', at };
const temperature = 'living-climate.temperature';
const setpoint = 'living-climate.setpoint';
const evidence = {
  version: '0123456789abcdef0123456789abcdef',
  part: 'do',
  trigger: 'device_change',
  triggerValue: temperature,
  when: null,
  readings: [
    { value: temperature, reading: { kind: 'number', value: 21.1, unit: '°C' } },
    { value: setpoint, reading: { kind: 'number', value: 21, unit: '°C' } },
  ],
  failed: [
    {
      kind: 'any',
      value: null,
      condition: null,
      alternatives: [
        {
          kind: 'value_compare',
          value: temperature,
          operator: 'gte',
          otherValue: setpoint,
          offset: 0.2,
          threshold: 21.2,
        },
        { kind: 'value', value: temperature, operator: 'lt', threshold: 18 },
      ],
    },
  ],
  intended: [
    {
      device: 'living-valve',
      value: 'living-valve.position',
      wanted: { kind: 'number', value: 0, unit: '%' },
    },
  ],
  steps: ['command'],
  hold: 'condition_false',
  truncated: false,
};
const goal = 'comfort-01';
const grid = 'smart-meter.power';
export const TARGET_CALL_EXAMPLES = {
  targets: {
    input: { room: 'living-room' },
    output: {
      privacy: 'personal',
      at,
      expires,
      permissions: {
        configure: false,
        diagnose: false,
        manageAccess: false,
        pauseHome: false,
        shareSelf: true,
      },
      clock: 'trusted',
      targets: [lamp],
      next: null,
    },
  },
  'targets.shared': { input: { ref: 'homebox:room:living-room' }, output: shared },
  'targets.review': {
    input: choice,
    output: {
      status: 'review',
      review,
      request: choice,
      expires,
      current: null,
      proposed: end,
      confirm: true,
    },
  },
  'targets.choose': {
    input: { request, review, confirmed: true },
    output: { status: 'accepted', request, target, revision: 7, decision, hold },
  },
  'lights.results': { input: { batch: report.batch }, output: results },
  'rules.decisions': {
    input: {},
    output: { decisions: [{ ...run, evidence, replies: [], repliesTruncated: false }], next: null },
  },
  'devices.impact': {
    input: { device },
    output: {
      device,
      channels: [value, pending.value],
      sharedWith: ['living-plug'],
      scenes: [],
      rules: [RULE_IDS.hallMotion],
      favourites: [{ kind: 'value', value }],
      history: [value],
    },
  },
  'energy.diagnostics': {
    input: {},
    output: {
      meters: [
        {
          role: 'grid',
          origin: 'manual',
          selected: { value: grid, returnValue: null, state: 'available' },
          billing: { value: grid, returnValue: null, mode: 'power' },
          live: { values: [grid], state: 'available', watts: 1350 },
        },
      ],
      billingTariff: ENERGY_TARIFF_EXAMPLE,
      homeAssistant: 'disconnected',
      homeLoad: { source: 'calculated', values: [grid], state: 'available' },
      controller: {
        mode: 'schaduw',
        grid: {
          source: 'victron',
          values: ['victron-gx.grid-l1'],
          watts: 3300,
          state: 'stale',
          fallback: false,
        },
        phases: {
          source: 'external',
          values: [],
          amps: [6, null, null],
          phaseStates: ['available', 'missing', 'stale'],
          singlePhase: false,
          state: 'stale',
          fallback: false,
        },
        tariff: { source: 'slot', fallback: true, perKwh: 0.23, externalState: 'stale', state: 'available' },
      },
    },
  },
  plans: {
    input: {},
    output: {
      goals: [{ goal, room: 'living-room', priority: 1, wanted: { kind: 'comfort', minC: 20, maxC: 22 } }],
      plans: [
        {
          plan: 'climate-01',
          goals: [goal],
          specialist: 'climate',
          at,
          expires,
          inputs: [{ source: temperature, freshness }],
          steps: [
            {
              target: 'ht_livingclimateaaa',
              at,
              reason: 'goal',
              intent: { action: 'setpoint', value: 21 },
              blocked: null,
            },
          ],
        },
      ],
      proposals: [
        {
          proposal: 'proposal-01',
          source: 'home',
          target,
          revision: 7,
          choice: choice.choice,
          expires,
          needsReview: true,
        },
      ],
      next: null,
    },
  },
} as const;

export const TARGET_FIXTURES = {
  legacy,
  lightsOff: { ...legacy, report },
  shared,
  results,
  late: {
    ...results,
    at: '2026-12-12T14:32:25+01:00',
    results: [results.results[0], { ...pending, status: 'confirmed' }],
  },
  unknown: {
    ...lamp,
    kind: 'unknown',
    channels: {},
    capabilities: [],
    state: { basis: 'unknown', why: 'unsupported' },
    decision: null,
    hold: null,
    unavailable: 'unsupported',
  },
  privateDecision: { ...run, evidence: { trigger: 'private' }, replies: null, repliesTruncated: false },
  unsuccessful: {
    ...results,
    results: [
      { ...results.results[0], status: 'refused' },
      { ...pending, status: 'not_confirmed' },
    ],
  },
  missing: { ...run, evidence: null, replies: null, repliesTruncated: false },
  interrupted: {
    ...lamp,
    handover: { state: 'interrupted', writer: null },
    unavailable: 'other_writer',
    capabilities: [],
    hold: { ...hold, resume: false, extend: false },
  },
  inferred: { ...lamp, state: { ...lamp.state, basis: 'inferred' } },
  refused: { status: 'refused', problem: 'changed' },
  /** 2.45: a blind another resident moved, which a `control` can't replace without the person's confirmation. */
  blind: {
    ...lamp,
    target: 'ht_livingblindaaaaa',
    name: 'Garden blind',
    kind: 'blind',
    device: 'living-blind',
    channels: { position: 'living-blind.position', stop: 'living-blind.move' },
    state: {
      basis: 'measured',
      reading: { kind: 'number', value: 40, unit: '%' },
      source: 'living-blind.position',
      freshness,
    },
    capabilities: [
      {
        action: 'position',
        value: 'living-blind.position',
        range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
        permission: 'allowed',
      },
      {
        action: 'stop',
        value: 'living-blind.move',
        range: { kind: 'state', states: ['stop'] },
        permission: 'allowed',
      },
    ],
    hold: { origin: 'another', scope: 'target', end, resume: true, extend: true },
    decision: null,
    dependencies: [],
  },
  held: {
    code: 'held',
    value: 'living-blind.position',
    request: 'tap-blind-123',
    target: 'ht_livingblindaaaaa',
    revision: 7,
    name: 'Garden blind',
    intent: { action: 'position', value: 80 },
    at,
    clock: 'trusted',
    problem: 'confirmation_required',
  },
  noFeedback: {
    ...decision,
    result: { ...decision.result, feedback: { status: 'no_feedback' } },
  },
  live: { kind: 'changed', what: ['targets', 'plans', 'light_results', 'decisions', 'diagnostics'] },
} as const;
