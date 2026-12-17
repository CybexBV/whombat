/**
 * Examples of Home API 2.28's operation reviews (`operation-reviews.ts`), with invented equipment: an evening rule
 * whose choice runs a scene and leaves its otherwise quiet, waits, runs a script it waits for, sends a message and
 * starts a parallel pair of which one does nothing; a scene's own review; a draft that runs a scene Bring in made only
 * in part; and Bring in's gaps. No value an operation would set, no message and no Home Assistant id appears.
 */
export const OPERATION_REFS = {
  rule: 'hr_eveninghallaaaaa',
  scene: 'hs_eveningaaaaaaaaa',
  partScene: 'hs_bringinpartaaaaa',
  draft: 'hd_eveningdraftaaaa',
  original: 'lo_hallmotionaaaaaa',
  otherOriginal: 'lo_gardenlightsaaaa',
  part: 'lp_coffeescriptaaaa',
} as const;

/** Each catalogue entry's digest, invented. */
const ENTRY = {
  brightness: '0b1a2c3d4e5f60718293a4b5c6d7e8f9',
  color_temperature: '1c2b3a4d5e6f708192a3b4c5d6e7f809',
  move: '2d3c4b5a6f7e8091a2b3c4d5e6f70819',
  position: '3e4d5c6b7a8f90a1b2c3d4e5f6071829',
  switch: '4f5e6d7c8b9a0a1b2c3d4e5f60718293',
} as const;

const REVIEW_DIGEST = '9f8e7d6c5b4a39281706f5e4d3c2b1a0';
const SCENE_DIGEST = '8e7d6c5b4a3928170605f4e3d2c1b0a9';
const DRAFT_DIGEST = '7d6c5b4a392817060504e3d2c1b0a998';
const AT = '2026-12-17T10:30:00+01:00';

const everyday = (unit: string | null, retry: 'same_value' | 'never' = 'same_value') =>
  ({
    privilege: 'everyday',
    retry,
    feedback: retry === 'never' ? 'movement' : 'reading',
    unit,
  }) as const;

/** The grant switching the evening rule on stores: each operation it sends, on the catalogue's terms now. */
export const OPERATION_GRANT = {
  catalogue: 2,
  digest: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  operations: [
    { operation: 'brightness', digest: ENTRY.brightness },
    { operation: 'color_temperature', digest: ENTRY.color_temperature },
    { operation: 'move', digest: ENTRY.move },
    { operation: 'position', digest: ENTRY.position },
    { operation: 'switch', digest: ENTRY.switch },
  ],
} as const;

const branch0 = [{ at: 'actions[1]', guard: 'branch', index: 0 }] as const;
const sceneAt = 'actions[1].branches[0].actions[0]';

/** The evening rule's eleven effects, in order. */
export const OPERATION_EFFECTS = [
  {
    order: 0,
    path: 'actions[0]',
    when: [],
    issue: null,
    kind: 'write',
    operation: 'switch',
    terms: everyday(null),
    device: 'hall-ceiling',
    value: 'hall-ceiling.on',
    inScene: null,
  },
  { order: 1, path: sceneAt, when: branch0, issue: null, kind: 'scene', scene: OPERATION_REFS.scene },
  {
    order: 2,
    path: `${sceneAt}.scene[0]`,
    when: branch0,
    issue: null,
    kind: 'write',
    operation: 'brightness',
    terms: everyday('%'),
    device: 'living-lamp',
    value: 'living-lamp.brightness',
    inScene: { scene: OPERATION_REFS.scene, step: 0 },
  },
  {
    order: 3,
    path: `${sceneAt}.scene[1]`,
    when: branch0,
    issue: null,
    kind: 'write',
    operation: 'color_temperature',
    terms: everyday('K'),
    device: 'living-lamp',
    value: 'living-lamp.colour-temperature',
    inScene: { scene: OPERATION_REFS.scene, step: 1 },
  },
  {
    order: 4,
    path: `${sceneAt}.scene[2]`,
    when: branch0,
    issue: null,
    kind: 'write',
    operation: 'switch',
    terms: everyday(null),
    device: 'reading-lamp',
    value: 'reading-lamp.on',
    inScene: { scene: OPERATION_REFS.scene, step: 2 },
  },
  {
    order: 5,
    path: 'actions[1].otherwise',
    when: [{ at: 'actions[1]', guard: 'otherwise', index: null }],
    issue: null,
    kind: 'quiet',
  },
  { order: 6, path: 'actions[2]', when: [], issue: null, kind: 'wait', for: 'time', seconds: 300 },
  {
    order: 7,
    path: 'actions[3].actions[0]',
    when: [{ at: 'actions[3]', guard: 'waited_script', index: null }],
    issue: null,
    kind: 'write',
    operation: 'position',
    terms: everyday('%'),
    device: 'living-blind',
    value: 'living-blind.position',
    inScene: null,
  },
  { order: 8, path: 'actions[4]', when: [], issue: null, kind: 'other', action: 'notify' },
  {
    order: 9,
    path: 'actions[5].branches[0]',
    when: [{ at: 'actions[5]', guard: 'parallel', index: 0 }],
    issue: null,
    kind: 'quiet',
  },
  {
    order: 10,
    path: 'actions[5].branches[1].actions[0]',
    when: [{ at: 'actions[5]', guard: 'parallel', index: 1 }],
    // The catalogue changed how a move is retried since the rule was approved: its next send waits for approval again.
    issue: { problem: 'stale_grant', option: null, range: null, blocks: false },
    kind: 'write',
    operation: 'move',
    terms: everyday(null, 'never'),
    device: 'study-blind',
    value: 'study-blind.move',
    inScene: null,
  },
] as const;

const ruleReview = {
  of: { of: 'rule', rule: OPERATION_REFS.rule },
  at: AT,
  catalogue: 2,
  digest: REVIEW_DIGEST,
  complete: true,
  accepts: true,
  counts: { effects: 11, writes: 6, scenes: 1, quiet: 2, waits: 1, other: 1, issues: 1, blocking: 0 },
  partialScenes: [],
  partialScenesMore: 0,
  held: {
    state: 'reviewed',
    catalogue: 1,
    digest: 'b2c3d4e5f60718293a4b5c6d7e8f90a1',
    operations: [
      { operation: 'brightness', digest: ENTRY.brightness },
      { operation: 'color_temperature', digest: ENTRY.color_temperature },
      { operation: 'move', digest: 'c3d4e5f60718293a4b5c6d7e8f90a1b2' },
      { operation: 'position', digest: ENTRY.position },
      { operation: 'switch', digest: ENTRY.switch },
    ],
    changed: ['move'],
  },
  grant: OPERATION_GRANT,
} as const;

/** The evening rule's review, a page of six and the rest. */
export const OPERATION_REVIEW_FIRST = {
  ...ruleReview,
  from: 0,
  effects: OPERATION_EFFECTS.slice(0, 6),
  next: { digest: REVIEW_DIGEST, from: 6 },
} as const;
export const OPERATION_REVIEW_REST = {
  ...ruleReview,
  from: 6,
  effects: OPERATION_EFFECTS.slice(6),
  next: null,
} as const;

/** A scene's own review, before it is saved: a pinned grant from before reviews. */
export const OPERATION_SCENE_REVIEW = {
  of: { of: 'scene', scene: OPERATION_REFS.scene },
  at: AT,
  catalogue: 2,
  digest: SCENE_DIGEST,
  complete: true,
  accepts: true,
  counts: { effects: 3, writes: 2, scenes: 1, quiet: 0, waits: 0, other: 0, issues: 0, blocking: 0 },
  partialScenes: [],
  partialScenesMore: 0,
  held: {
    state: 'pinned',
    catalogue: 1,
    digest: 'd4e5f60718293a4b5c6d7e8f90a1b2c3',
    operations: [{ operation: 'brightness', digest: ENTRY.brightness }],
    changed: [],
  },
  grant: {
    catalogue: 2,
    digest: 'e5f60718293a4b5c6d7e8f90a1b2c3d4',
    operations: [
      { operation: 'brightness', digest: ENTRY.brightness },
      { operation: 'switch', digest: ENTRY.switch },
    ],
  },
  from: 0,
  effects: [
    { order: 0, path: 'scene', when: [], issue: null, kind: 'scene', scene: OPERATION_REFS.scene },
    {
      order: 1,
      path: 'scene.scene[0]',
      when: [],
      issue: null,
      kind: 'write',
      operation: 'brightness',
      terms: everyday('%'),
      device: 'living-lamp',
      value: 'living-lamp.brightness',
      inScene: { scene: OPERATION_REFS.scene, step: 0 },
    },
    {
      order: 2,
      path: 'scene.scene[1]',
      when: [],
      issue: null,
      kind: 'write',
      operation: 'switch',
      terms: everyday(null),
      device: 'reading-lamp',
      value: 'reading-lamp.on',
      inScene: { scene: OPERATION_REFS.scene, step: 1 },
    },
  ],
  next: null,
} as const;

/**
 * A draft that runs a scene Bring in made only in part and sets a level past its range: two problems a save refuses,
 * so it has no grant. The option is named with its range; the level it asked for is not.
 */
export const OPERATION_DRAFT_REVIEW = {
  of: { of: 'draft', draft: OPERATION_REFS.draft },
  at: AT,
  catalogue: 2,
  digest: DRAFT_DIGEST,
  complete: true,
  accepts: false,
  counts: { effects: 3, writes: 2, scenes: 1, quiet: 0, waits: 0, other: 0, issues: 2, blocking: 2 },
  partialScenes: [{ scene: OPERATION_REFS.partScene, why: 'bring_in', steps: 1, leftOut: 1 }],
  partialScenesMore: 0,
  held: null,
  grant: null,
  from: 0,
  effects: [
    {
      order: 0,
      path: 'actions[0]',
      when: [],
      issue: { problem: 'partial_scene', option: null, range: null, blocks: true },
      kind: 'scene',
      scene: OPERATION_REFS.partScene,
    },
    {
      order: 1,
      path: 'actions[0].scene[0]',
      when: [],
      issue: null,
      kind: 'write',
      operation: 'switch',
      terms: everyday(null),
      device: 'porch-light',
      value: 'porch-light.on',
      inScene: { scene: OPERATION_REFS.partScene, step: 0 },
    },
    {
      order: 2,
      path: 'actions[1]',
      when: [],
      issue: {
        problem: 'out_of_range',
        option: 'percent',
        range: { kind: 'number', min: 0, max: 100, unit: '%' },
        blocks: true,
      },
      kind: 'write',
      operation: 'brightness',
      terms: everyday('%'),
      device: 'hall-ceiling',
      value: 'hall-ceiling.brightness',
      inScene: null,
    },
  ],
  next: null,
} as const;

/** The gaps the last Bring in kept: three calls Home has no exact operation for. */
export const OPERATION_GAPS = {
  catalogue: 1,
  at: '2026-12-17T08:00:00+01:00',
  total: 3,
  skipped: 0,
  codes: [
    { code: 'not_exact_option', count: 1 },
    { code: 'templated_service', count: 1 },
    { code: 'unknown_service', count: 1 },
  ],
  families: [
    { family: 'device', count: 2 },
    { family: 'other', count: 1 },
  ],
  from: 0,
  gaps: [
    {
      source: 'automation',
      original: OPERATION_REFS.original,
      part: null,
      at: 'actions[0]',
      family: 'device',
      domain: 'light',
      service: 'turn_on',
      code: 'not_exact_option',
      option: 'transition',
    },
    {
      source: 'automation',
      original: OPERATION_REFS.otherOriginal,
      part: null,
      at: 'actions[1].choose[0].sequence[1]',
      family: 'device',
      domain: null,
      service: null,
      code: 'templated_service',
      option: null,
    },
    {
      // A shell command's service is named after the household's own definition: only its domain crosses.
      source: 'script',
      original: null,
      part: OPERATION_REFS.part,
      at: 'sequence[2].then[0]',
      family: 'other',
      domain: 'shell_command',
      service: null,
      code: 'unknown_service',
      option: null,
    },
  ],
  next: null,
} as const;

/** What switching the evening rule on, after its review, answers beside the rule. */
export const OPERATION_ACCEPTED = {
  review: REVIEW_DIGEST,
  named: true,
  grant: OPERATION_GRANT,
} as const;

/** Refusals of a save or switch, as `operation` beside the error older apps know. */
export const OPERATION_REFUSALS = {
  outOfRange: {
    problem: 'out_of_range',
    at: 'actions[1]',
    operation: 'brightness',
    option: 'percent',
    range: { kind: 'number', min: 0, max: 100, unit: '%' },
    scene: null,
    review: DRAFT_DIGEST,
  },
  partialScene: {
    problem: 'partial_scene',
    at: 'actions[0]',
    operation: null,
    option: null,
    range: null,
    scene: OPERATION_REFS.partScene,
    review: DRAFT_DIGEST,
  },
  otherWriter: {
    problem: 'unapproved_destination',
    at: `${sceneAt}.scene[2]`,
    operation: 'switch',
    option: null,
    range: null,
    scene: OPERATION_REFS.scene,
    review: REVIEW_DIGEST,
  },
  reviewChanged: {
    problem: 'review_changed',
    at: null,
    operation: null,
    option: null,
    range: null,
    scene: null,
    review: REVIEW_DIGEST,
  },
  incomplete: {
    problem: 'incomplete',
    at: null,
    operation: null,
    option: null,
    range: null,
    scene: null,
    review: REVIEW_DIGEST,
  },
} as const;

export const OPERATION_REVIEW_EXAMPLES = {
  first: {
    input: { view: 'review', of: { of: 'rule', rule: OPERATION_REFS.rule }, limit: 6 },
    output: { status: 'review', review: OPERATION_REVIEW_FIRST },
  },
  rest: {
    input: {
      view: 'review',
      of: { of: 'rule', rule: OPERATION_REFS.rule },
      page: { digest: REVIEW_DIGEST, from: 6 },
      limit: 6,
    },
    output: { status: 'review', review: OPERATION_REVIEW_REST },
  },
  scene: {
    input: { view: 'review', of: { of: 'scene', scene: OPERATION_REFS.scene } },
    output: { status: 'review', review: OPERATION_SCENE_REVIEW },
  },
  draft: {
    input: { view: 'review', of: { of: 'draft', draft: OPERATION_REFS.draft } },
    output: { status: 'review', review: OPERATION_DRAFT_REVIEW },
  },
  gaps: { input: { view: 'gaps' }, output: { status: 'gaps', gaps: OPERATION_GAPS } },
  noGaps: { input: { view: 'gaps' }, output: { status: 'gaps', gaps: null } },
  changed: {
    input: {
      view: 'review',
      of: { of: 'rule', rule: OPERATION_REFS.rule },
      page: { digest: SCENE_DIGEST, from: 6 },
    },
    output: { status: 'refused', why: 'changed', digest: REVIEW_DIGEST },
  },
  gone: {
    input: { view: 'review', of: { of: 'draft', draft: OPERATION_REFS.draft } },
    output: { status: 'refused', why: 'not_found', digest: null },
  },
} as const;

export const OPERATION_CALL_EXAMPLES = {
  'rules.operations': OPERATION_REVIEW_EXAMPLES.first,
} as const;

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const OPERATION_REFUSED = [
  {
    call: 'rules.operations',
    input: { view: 'review', of: { of: 'rule', rule: 'automation.evening_hall' } },
    why: 'Home Assistant’s ids never cross, only the Home box’s own',
  },
  {
    call: 'rules.operations',
    input: { view: 'review', of: { of: 'rule', rule: OPERATION_REFS.rule }, limit: 65 },
    why: 'a page holds at most 64 effects',
  },
  {
    call: 'rules.operations',
    input: { view: 'review', of: { of: 'rule', rule: OPERATION_REFS.rule }, stage: 'execution' },
    why: 'nothing rides along',
  },
  {
    call: 'rules.operations',
    input: { view: 'gaps', page: { at: '2026-12-17T08:00:00+01:00', from: 0 } },
    why: 'a next page starts after the first',
  },
  {
    call: 'rules.switch',
    input: { rule: OPERATION_REFS.rule, on: true, reviewed: 'evening' },
    why: 'a review is named by its digest',
  },
] as const;
