/**
 * Examples of Home API 2.32 in a made-up home (Birch Court, invented): a landing light that goes on with movement in
 * low light from October to February, fades up to 60 % with a floor of 10 % and fades out after four quiet minutes,
 * made in the workshop with a ten-minute manual override; the same routine as Bring in made it from Home Assistant,
 * without the fades or the override; and an attic button that applies a scene. The landing's first motion sensor went
 * quiet for days and a new one hangs beside it, so the routine is repaired to read the new one. `examples.ts` puts these
 * with the rest.
 */
import type { HomeCallName } from './calls.js';

const AT = '2026-12-17T18:05:00+01:00';
const UNTIL = '2026-12-18T18:05:00+01:00';

export const LIGHTING_REFS = {
  landing: 'hr_landingnightaaaa',
  landingImported: 'hr_landingimportaaa',
  attic: 'hr_atticbuttonaaaaa',
  draft: 'hd_landingrepairaaa',
  original: 'lo_landingmotionaaa',
  originalRouted: 'lo_stairsmotionaaaa',
  originalShared: 'lo_cellarmotionaaaa',
  seen: '4c1f0a9e2b7d3c58a6e1f20b9d7c4e31',
  repaired: '9b2e7d41c0a53f86e2d1b7a4c9f0e358',
} as const;

/** Winter, as one season: January, February and October to December. */
export const NIGHT_LANDING_SEASON = [1, 2, 10, 11, 12] as const;

/** The landing routine's rule as a person drafts it, with its season, fades and floor. */
export const NIGHT_LANDING_BODY = {
  kind: 'steps',
  when: [{ on: 'value', value: 'landing-motion.presence', test: { is: 'present', present: true } }],
  onlyIf: [
    { if: 'value', value: 'landing-lux.illuminance', test: { is: 'below', than: 30 } },
    { if: 'time', from: '00:00', to: '24:00', months: NIGHT_LANDING_SEASON },
  ],
  do: [
    { do: 'set', device: 'landing-lamp', control: 'brightness', value: 60, transitionMs: 1500, minLevel: 10 },
  ],
  until: {
    when: {
      on: 'value',
      value: 'landing-motion.presence',
      test: { is: 'present', present: false },
      for: 240,
    },
    do: [{ do: 'set', device: 'landing-lamp', control: 'brightness', value: 0, transitionMs: 4000 }],
  },
} as const;

/** The same body after the repair: the new sensor in both places, nothing else changed. */
export const NIGHT_LANDING_REPAIRED_BODY = {
  ...NIGHT_LANDING_BODY,
  when: [{ on: 'value', value: 'landing-motion-2.presence', test: { is: 'present', present: true } }],
  until: {
    ...NIGHT_LANDING_BODY.until,
    when: { ...NIGHT_LANDING_BODY.until.when, value: 'landing-motion-2.presence' },
  },
} as const;

/** The same body as an app below 2.32 reads it: no months, a whole day to 23:59, no fades or floor. */
export const NIGHT_LANDING_BODY_BEFORE_2_32 = {
  ...NIGHT_LANDING_BODY,
  onlyIf: [NIGHT_LANDING_BODY.onlyIf[0], { if: 'time', from: '00:00', to: '23:59' }],
  do: [{ do: 'set', device: 'landing-lamp', control: 'brightness', value: 60 }],
  until: {
    ...NIGHT_LANDING_BODY.until,
    do: [{ do: 'set', device: 'landing-lamp', control: 'brightness', value: 0 }],
  },
} as const;

const landingRoutine = (motion: string, digest: string, stale: boolean) =>
  ({
    kind: 'occupancy',
    rule: LIGHTING_REFS.landing,
    name: 'Landing at night',
    on: true,
    room: 'landing',
    guards: [
      { kind: 'level', value: 'landing-lux.illuminance', test: 'below', than: 30 },
      { kind: 'season', months: NIGHT_LANDING_SEASON },
    ],
    hold: { seconds: 600, scope: 'device' },
    problems: stale
      ? [
          {
            slot: 'occupancy',
            value: motion,
            scene: null,
            why: 'stale',
            route: null,
            option: null,
            candidates: [{ value: 'landing-motion-2.presence', name: 'Landing motion by the window' }],
            candidatesMore: 0,
          },
        ]
      : [],
    problemsMore: 0,
    digest,
    occupancy: [motion],
    quietOn: [motion],
    quietSeconds: 240,
    onSteps: [{ kind: 'set', value: 'landing-lamp.brightness', transitionMs: 1500, minLevel: 10 }],
    offSteps: [{ kind: 'set', value: 'landing-lamp.brightness', transitionMs: 4000, minLevel: null }],
  }) as const;

/** The landing routine now: its first sensor hasn't reported for days, and the new one would pass. */
export const NIGHT_LANDING_ROUTINE = landingRoutine('landing-motion.presence', LIGHTING_REFS.seen, true);
/** The landing routine as the repair's draft makes it. */
export const NIGHT_LANDING_REPAIRED = landingRoutine(
  'landing-motion-2.presence',
  LIGHTING_REFS.repaired,
  false,
);

/** What the landing's and the attic's lights take now. */
export const LIGHT_OPTIONS = [
  {
    value: 'landing-lamp.brightness',
    device: 'landing-lamp',
    name: 'Landing lamp',
    room: 'landing',
    sets: 'level',
    transition: 'yes',
    stepMs: 100,
    maxTransitionMs: null,
    minLevel: 1,
    maxLevel: 100,
    floor: true,
  },
  {
    value: 'landing-lamp.on',
    device: 'landing-lamp',
    name: 'Landing lamp',
    room: 'landing',
    sets: 'switch',
    transition: 'yes',
    stepMs: 100,
    maxTransitionMs: null,
    minLevel: null,
    maxLevel: null,
    floor: false,
  },
  {
    value: 'attic-spots.brightness',
    device: 'attic-spots',
    name: 'Attic spots',
    room: 'attic',
    sets: 'level',
    transition: 'no',
    stepMs: null,
    maxTransitionMs: null,
    minLevel: null,
    maxLevel: null,
    floor: false,
  },
  {
    value: 'attic-strip.colour',
    device: 'attic-strip',
    name: 'Attic strip',
    room: 'attic',
    sets: 'colour',
    transition: 'unknown',
    stepMs: null,
    maxTransitionMs: null,
    minLevel: null,
    maxLevel: null,
    floor: false,
  },
] as const;

/** The repair's draft: a change to the landing routine, which keeps its switch on once saved with its review. */
export const NIGHT_LANDING_DRAFT = {
  draft: LIGHTING_REFS.draft,
  rule: LIGHTING_REFS.landing,
  name: 'Landing at night',
  says: 'When the landing motion by the window sees someone while the landing is darker than 30 lx, from October to February, fade the landing lamp up to 60 % in 1.5 s, never below 10 %, and fade it out in 4 s after 4 quiet minutes.',
  body: NIGHT_LANDING_REPAIRED_BODY,
  rooms: ['landing'],
  sets: ['landing-lamp.brightness'],
  takesOver: [],
  willBe: 'on',
  by: { who: 'person', name: 'Ines Rahman' },
  until: UNTIL,
} as const;

/** The workshop's occupancy template with its manual override, as 2.32 lists it. */
export const OCCUPANCY_TEMPLATE_HOLD = {
  name: 'Leave a light switched by hand for',
  seconds: 900,
  min: 0,
  max: 7200,
  scope: 'device',
} as const;

export const LIGHTING_CALL_EXAMPLES = {
  'rules.lighting': {
    input: { action: 'routine', rule: LIGHTING_REFS.landing },
    output: { status: 'routine', routine: NIGHT_LANDING_ROUTINE },
  },
} as const satisfies Partial<Record<HomeCallName, { input: unknown; output: unknown }>>;

/** Every other answer of `rules.lighting`, with the input that asks it. */
export const LIGHTING_EXAMPLES = {
  options: {
    input: { action: 'options', limit: 4 },
    output: { status: 'options', lights: LIGHT_OPTIONS, next: 'p2' },
  },
  notLighting: {
    input: { action: 'routine', rule: LIGHTING_REFS.attic },
    output: {
      status: 'not_lighting',
      rule: LIGHTING_REFS.attic,
      gaps: [{ code: 'flow_step', route: 'R4', part: 'do', index: 1 }],
      gapsMore: 0,
    },
  },
  compare: {
    input: { action: 'compare', a: LIGHTING_REFS.landingImported, b: LIGHTING_REFS.landing },
    output: {
      status: 'compare',
      a: LIGHTING_REFS.landingImported,
      b: LIGHTING_REFS.landing,
      same: false,
      differences: ['onSteps', 'offSteps', 'hold'],
    },
  },
  repair: {
    input: {
      action: 'repair',
      rule: LIGHTING_REFS.landing,
      seen: LIGHTING_REFS.seen,
      replace: [{ from: 'landing-motion.presence', to: 'landing-motion-2.presence' }],
    },
    output: {
      status: 'repair',
      rule: LIGHTING_REFS.landing,
      draft: NIGHT_LANDING_DRAFT,
      replaced: [{ from: 'landing-motion.presence', to: 'landing-motion-2.presence' }],
      routine: NIGHT_LANDING_REPAIRED,
      differences: [],
    },
  },
  imports: {
    input: { action: 'imports' },
    output: {
      status: 'imports',
      imports: {
        at: AT,
        total: 3,
        joined: 1,
        routed: 1,
        stays: 1,
        items: [
          {
            original: LIGHTING_REFS.original,
            outcome: 'joined',
            rule: LIGHTING_REFS.landingImported,
            route: null,
            code: null,
          },
          {
            original: LIGHTING_REFS.originalRouted,
            outcome: 'routed',
            rule: null,
            route: 'R3',
            code: 'run_mode',
          },
          {
            original: LIGHTING_REFS.originalShared,
            outcome: 'stays',
            rule: null,
            route: null,
            code: 'shared_id',
          },
        ],
        next: null,
      },
    },
  },
  changed: {
    input: {
      action: 'repair',
      rule: LIGHTING_REFS.landing,
      seen: LIGHTING_REFS.repaired,
      replace: [{ from: 'landing-motion.presence', to: 'landing-motion-2.presence' }],
    },
    output: {
      status: 'refused',
      why: 'changed',
      rule: LIGHTING_REFS.landing,
      value: null,
      digest: LIGHTING_REFS.seen,
    },
  },
  notCandidate: {
    input: {
      action: 'repair',
      rule: LIGHTING_REFS.landing,
      seen: LIGHTING_REFS.seen,
      replace: [{ from: 'landing-lamp.brightness', to: 'attic-spots.brightness' }],
    },
    output: {
      status: 'refused',
      why: 'not_candidate',
      rule: LIGHTING_REFS.landing,
      value: 'attic-spots.brightness',
      digest: null,
    },
  },
} as const;

const DRAFT = { name: 'Landing at night', body: NIGHT_LANDING_BODY, takesOver: [] } as const;
const withIf = (cond: unknown) => ({ ...DRAFT, body: { ...NIGHT_LANDING_BODY, onlyIf: [cond] } });
const withDo = (step: unknown) => ({ ...DRAFT, body: { ...NIGHT_LANDING_BODY, do: [step] } });
const SET = { do: 'set', device: 'landing-lamp', control: 'brightness', value: 60 } as const;

export const LIGHTING_REFUSED = [
  {
    call: 'rules.draft',
    input: withIf({ if: 'time', from: '07:00', to: '24:00', months: [12] }),
    why: 'a whole day starts at midnight',
  },
  {
    call: 'rules.draft',
    input: withIf({ if: 'time', from: '00:00', to: '24:00' }),
    why: 'a whole day names days or months',
  },
  {
    call: 'rules.draft',
    input: withIf({ if: 'time', from: '00:00', to: '24:00', months: [12, 1] }),
    why: 'months each once, in order',
  },
  {
    call: 'rules.draft',
    input: withIf({ if: 'time', from: '17:00', to: '23:00', months: [13] }),
    why: 'a month',
  },
  {
    call: 'rules.draft',
    input: withDo({ ...SET, value: true, minLevel: 10 }),
    why: 'a floor goes with a level',
  },
  {
    call: 'rules.draft',
    input: withDo({ ...SET, value: 5, minLevel: 10 }),
    why: 'a level is 0 or at its floor',
  },
  {
    call: 'rules.draft',
    input: withDo({ ...SET, transitionMs: 3_600_001 }),
    why: 'a fade of at most an hour',
  },
  { call: 'rules.draft', input: withDo({ ...SET, transitionMs: 2.5 }), why: 'a fade in whole milliseconds' },
  {
    call: 'rules.draft',
    input: withDo({ ...SET, control: 'mode', value: 'reading', transitionMs: 500 }),
    why: 'a fade goes with a light’s value',
  },
  {
    call: 'rules.workshop',
    input: {
      action: 'instantiate',
      template: 'hk_occupancylowlite',
      revision: 1,
      name: 'Landing',
      args: [],
      hold: -1,
    },
    why: 'a hold is never negative',
  },
  {
    call: 'rules.lighting',
    input: { action: 'repair', rule: LIGHTING_REFS.landing, seen: LIGHTING_REFS.seen, replace: [] },
    why: 'a repair replaces something',
  },
  {
    call: 'rules.lighting',
    input: {
      action: 'repair',
      rule: LIGHTING_REFS.landing,
      seen: LIGHTING_REFS.seen,
      replace: [
        { from: 'landing-motion.presence', to: 'landing-motion-2.presence' },
        { from: 'landing-motion-2.presence', to: 'landing-motion-3.presence' },
      ],
    },
    why: 'one for one, no chains',
  },
  {
    call: 'rules.lighting',
    input: { action: 'compare', a: LIGHTING_REFS.landing, b: LIGHTING_REFS.landing },
    why: 'two rules',
  },
  { call: 'rules.lighting', input: { action: 'options', limit: 65 }, why: 'a page of at most 64' },
  {
    call: 'rules.lighting',
    input: { action: 'routine', rule: LIGHTING_REFS.landing, room: 'landing' },
    why: 'nothing rides along',
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
