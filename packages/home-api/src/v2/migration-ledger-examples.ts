/**
 * Examples of Home API 2.24's migration ledger (`migration-ledger.ts`), in the design's made-up home: Linden Lane,
 * owned by Mara Okafor. Ines Rahman, an admin, brought the home in on Tuesday 15 December 2026, and Mara froze the
 * first inventory that evening. On Wednesday she chose one more essential task, which froze a second baseline and kept
 * the first one's score. On Thursday 17 December the hall lights run on Home alone, the porch light waits for its last
 * trial, the bedroom wake-up still goes through Home Assistant, the bathroom fan's script changed, the summer garden
 * watering has no definition any more, and the door alert can't reach one of its recipients. Mara then adds the
 * landing's wall switch, which Bring in couldn't find, as an essential task of her own. `examples.ts` puts the summary
 * with the rest; the tests read each.
 */
import type { LedgerOriginal, LedgerTask } from './migration-ledger.js';

const MARA = 'Mara Okafor';
const BROUGHT_IN = '2026-12-15T10:20:00+01:00';
const FIRST_FROZEN = '2026-12-15T21:00:00+01:00';
const SECOND_FROZEN = '2026-12-16T18:00:00+01:00';
const NOW = '2026-12-17T09:30:00+01:00';
const ADDED = '2026-12-17T09:33:00+01:00';
const REVISION = 7;

export const LEDGER_REFS = {
  hallLights: 'lo_halllightsunseta',
  porchLight: 'lo_porchlightarriva',
  wakeUp: 'lo_bedroomwakeupaaa',
  bathroomFan: 'lo_bathroomfanaaaaa',
  gardenWatering: 'lo_gardenwateringaa',
  doorAlert: 'lo_dooropenalertaaa',
  hallGroup: 'lg_halllightingaaaa',
  frontGroup: 'lg_frontdooraaaaaaa',
  showerScript: 'lp_showerrunonaaaaa',
  humidityRise: 'lp_humidityriseaaaa',
  hallSwitches: 'lt_hallswitchesaaaa',
  doorAlertTask: 'lt_dooralertaaaaaaa',
  kitchenDashboard: 'lt_kitchendashboard',
  frostProtection: 'lt_frostprotectaaaa',
  landingSwitch: 'lt_landingswitchaaa',
} as const;

const fresh = { configured: null, registryDisabled: false, live: 'on', frozen: true } as const;
const noTrials = { pinned: 0, matched: 0, differed: 0, unobserved: 0 } as const;

/** One row of each kind the apps explain. */
export const LEDGER_ROWS = {
  independent: {
    ref: LEDGER_REFS.hallLights,
    name: 'Hall lights at sunset',
    group: LEDGER_REFS.hallGroup,
    source: { completeness: 'complete', origin: 'ui', version: 3, baseline: 3, read: NOW },
    enabled: { configured: null, registryDisabled: false, live: 'off', frozen: true },
    stage: 'independent',
    controller: 'home',
    essential: true,
    tasks: 1,
    reasons: [],
    reasonsMore: 0,
    effects: [
      {
        effect: 'power',
        via: 'home',
        writers: 'alone',
        targets: { exact: 3, inferred: 0, unresolved: 0 },
        recipients: null,
      },
      {
        effect: 'level',
        via: 'home',
        writers: 'group',
        targets: { exact: 2, inferred: 0, unresolved: 0 },
        recipients: null,
      },
    ],
    next: [],
    trials: { pinned: 3, matched: 3, differed: 0, unobserved: 0 },
    rules: 1,
  },
  waitingForTrial: {
    ref: LEDGER_REFS.porchLight,
    name: 'Porch light on arrival',
    group: LEDGER_REFS.frontGroup,
    source: { completeness: 'complete', origin: 'yaml', version: 2, baseline: 2, read: NOW },
    enabled: fresh,
    stage: 'accepted',
    controller: 'home_assistant',
    essential: false,
    tasks: 0,
    reasons: [
      { reason: 'not_verified', at: null, count: 1 },
      { reason: 'home_assistant_runs', at: null, count: 1 },
    ],
    reasonsMore: 0,
    effects: [
      {
        effect: 'power',
        via: 'home',
        writers: 'alone',
        targets: { exact: 1, inferred: 0, unresolved: 0 },
        recipients: null,
      },
    ],
    next: ['record_trial', 'check_rule'],
    trials: { pinned: 2, matched: 1, differed: 0, unobserved: 1 },
    rules: 1,
  },
  compatibility: {
    ref: LEDGER_REFS.wakeUp,
    name: 'Bedroom wake-up light',
    group: null,
    source: { completeness: 'complete', origin: 'ui', version: 1, baseline: 1, read: NOW },
    enabled: fresh,
    stage: 'drafted',
    controller: 'home_assistant',
    essential: false,
    tasks: 0,
    reasons: [
      { reason: 'compatibility', at: null, count: 2 },
      { reason: 'inferred_binding', at: null, count: 1 },
    ],
    reasonsMore: 0,
    effects: [
      {
        effect: 'level',
        via: 'compatibility',
        writers: 'alone',
        targets: { exact: 1, inferred: 1, unresolved: 0 },
        recipients: null,
      },
    ],
    next: ['add_device', 'bind_channel'],
    trials: noTrials,
    rules: 1,
  },
  changedSource: {
    ref: LEDGER_REFS.bathroomFan,
    name: 'Bathroom fan after a shower',
    group: null,
    source: { completeness: 'complete', origin: 'package', version: 5, baseline: 4, read: NOW },
    enabled: fresh,
    stage: 'accepted',
    controller: 'home_assistant',
    essential: false,
    tasks: 0,
    reasons: [
      { reason: 'source_changed', at: LEDGER_REFS.showerScript, count: 1 },
      { reason: 'flow', at: LEDGER_REFS.showerScript, count: 2 },
    ],
    reasonsMore: 0,
    effects: [
      {
        effect: 'power',
        via: 'home_assistant',
        writers: 'alone',
        targets: { exact: 1, inferred: 0, unresolved: 0 },
        recipients: null,
      },
    ],
    next: ['review_change', 'build_routine'],
    trials: { pinned: 2, matched: 0, differed: 0, unobserved: 2 },
    rules: 1,
  },
  missingDefinition: {
    ref: LEDGER_REFS.gardenWatering,
    name: 'Garden watering (summer)',
    group: null,
    source: { completeness: 'missing_definition', origin: 'unknown', version: 1, baseline: 1, read: NOW },
    enabled: { configured: null, registryDisabled: true, live: null, frozen: false },
    stage: 'identified',
    controller: 'neither',
    essential: false,
    tasks: 0,
    reasons: [{ reason: 'missing_definition', at: null, count: 1 }],
    reasonsMore: 0,
    effects: [
      {
        effect: 'unknown',
        via: 'none',
        writers: 'alone',
        targets: { exact: 0, inferred: 0, unresolved: 1 },
        recipients: null,
      },
    ],
    next: ['bring_in_again', 'keep_in_home_assistant'],
    trials: noTrials,
    rules: 0,
  },
  messages: {
    ref: LEDGER_REFS.doorAlert,
    name: 'Front door left open',
    group: LEDGER_REFS.frontGroup,
    source: { completeness: 'complete', origin: 'ui', version: 1, baseline: 1, read: NOW },
    enabled: fresh,
    stage: 'identified',
    controller: 'home_assistant',
    essential: true,
    tasks: 1,
    reasons: [
      { reason: 'messages', at: null, count: 1 },
      { reason: 'home_assistant_runs', at: null, count: 1 },
    ],
    reasonsMore: 0,
    effects: [
      {
        effect: 'message',
        via: 'home_assistant',
        writers: 'alone',
        targets: { exact: 0, inferred: 0, unresolved: 0 },
        recipients: { people: 2, others: 1 },
      },
    ],
    next: ['build_routine', 'choose_essential'],
    trials: noTrials,
    rules: 0,
  },
} as const satisfies Record<string, LedgerOriginal>;

const originals = {
  total: 42,
  stages: { identified: 20, drafted: 9, accepted: 6, verified: 3, independent: 4 },
  disabled: 5,
  changed: 1,
  incomplete: 2,
  compatibility: 3,
  essential: 6,
} as const;
const essentials = { total: 5, passed: 2, failed: 0, untested: 2, stale: 1 } as const;

export const LEDGER_SUMMARY = {
  revision: REVISION,
  checked: NOW,
  homeAssistant: { release: '2026.12.1', read: BROUGHT_IN },
  score: {
    baseline: { version: 2, frozen: SECOND_FROZEN },
    originals,
    essentials,
    needed: 40,
    met: false,
  },
  earlier: {
    baseline: { version: 1, frozen: FIRST_FROZEN },
    originals: {
      total: 41,
      stages: { identified: 22, drafted: 9, accepted: 6, verified: 2, independent: 2 },
      disabled: 5,
      changed: 0,
      incomplete: 2,
      compatibility: 3,
      essential: 5,
    },
    essentials: { total: 4, passed: 1, failed: 1, untested: 2, stale: 0 },
    needed: 39,
    met: false,
  },
  originals,
  essentials,
  groups: 7,
  changes: 1,
} as const;

/** A new home, or a move whose inventory isn't frozen yet: no score. */
export const LEDGER_SUMMARY_UNFROZEN = {
  revision: 1,
  checked: '2026-12-15T10:25:00+01:00',
  homeAssistant: { release: '2026.12.1', read: BROUGHT_IN },
  score: null,
  earlier: null,
  originals: {
    total: 41,
    stages: { identified: 41, drafted: 0, accepted: 0, verified: 0, independent: 0 },
    disabled: 5,
    changed: 0,
    incomplete: 2,
    compatibility: 0,
    essential: 0,
  },
  essentials: { total: 0, passed: 0, failed: 0, untested: 0, stale: 0 },
  groups: 7,
  changes: 0,
} as const;

const tasks = [
  {
    ref: LEDGER_REFS.hallSwitches,
    name: 'Hall switches work',
    kind: 'switch',
    from: 'import',
    essential: true,
    originals: [LEDGER_REFS.hallLights],
    originalsMore: 0,
    result: 'passed',
    at: '2026-12-16T21:40:00+01:00',
    chosen: { by: MARA, at: FIRST_FROZEN },
  },
  {
    ref: LEDGER_REFS.doorAlertTask,
    name: 'We hear when the front door stays open',
    kind: 'alert',
    from: 'import',
    essential: true,
    originals: [LEDGER_REFS.doorAlert],
    originalsMore: 0,
    result: 'untested',
    at: null,
    chosen: { by: MARA, at: SECOND_FROZEN },
  },
  {
    ref: LEDGER_REFS.frostProtection,
    name: 'Frost protection in the garage',
    kind: 'protection',
    from: 'import',
    essential: true,
    originals: [],
    originalsMore: 0,
    result: 'stale',
    at: '2026-12-15T23:10:00+01:00',
    chosen: { by: MARA, at: FIRST_FROZEN },
  },
  {
    ref: LEDGER_REFS.kitchenDashboard,
    name: 'Kitchen dashboard',
    kind: 'dashboard',
    from: 'import',
    essential: false,
    originals: [],
    originalsMore: 0,
    result: 'untested',
    at: null,
    chosen: null,
  },
] as const;

const request = 'rq_ledger_essential_1';

/** The landing's wall switch, as Mara adds it: hers, essential and untested, with the original it works with. */
const taskAdd = {
  action: 'task.add',
  revision: REVISION,
  request: 'rq_ledger_task_1',
  name: 'Landing wall switch turns on the hall lights',
  kind: 'switch',
  originals: [LEDGER_REFS.hallLights],
} as const;
const landingSwitch = {
  ref: LEDGER_REFS.landingSwitch,
  name: taskAdd.name,
  kind: 'switch',
  from: 'owner',
  essential: true,
  originals: [LEDGER_REFS.hallLights],
  originalsMore: 0,
  result: 'untested',
  at: null,
  chosen: { by: MARA, at: ADDED },
} as const satisfies LedgerTask;
const withLandingSwitch = { total: 6, passed: 2, failed: 0, untested: 3, stale: 1 } as const;
const taskAdded = {
  status: 'saved',
  request: taskAdd.request,
  again: false,
  task: landingSwitch,
  summary: {
    ...LEDGER_SUMMARY,
    revision: REVISION + 1,
    checked: ADDED,
    score: {
      baseline: { version: 3, frozen: ADDED },
      originals,
      essentials: withLandingSwitch,
      needed: 40,
      met: false,
    },
    earlier: LEDGER_SUMMARY.score,
    essentials: withLandingSwitch,
  },
} as const;

/** Each action's input and answer. */
export const LEDGER_EXAMPLES = {
  summary: { input: { action: 'summary' }, output: { status: 'summary', summary: LEDGER_SUMMARY } },
  unfrozen: { input: { action: 'summary' }, output: { status: 'summary', summary: LEDGER_SUMMARY_UNFROZEN } },
  originals: {
    input: { action: 'originals', limit: 6 },
    output: {
      status: 'originals',
      revision: REVISION,
      rows: [
        LEDGER_ROWS.messages,
        LEDGER_ROWS.independent,
        LEDGER_ROWS.missingDefinition,
        LEDGER_ROWS.compatibility,
        LEDGER_ROWS.waitingForTrial,
        LEDGER_ROWS.changedSource,
      ],
      next: 'p2',
    },
  },
  changedOnly: {
    input: { action: 'originals', changed: true },
    output: { status: 'originals', revision: REVISION, rows: [LEDGER_ROWS.changedSource], next: null },
  },
  original: {
    input: { action: 'original', original: LEDGER_REFS.bathroomFan },
    output: {
      status: 'original',
      revision: REVISION,
      original: LEDGER_ROWS.changedSource,
      parts: [
        { ref: LEDGER_REFS.showerScript, kind: 'script', name: 'Shower fan run-on', changed: 'edited' },
        { ref: LEDGER_REFS.humidityRise, kind: 'template', name: 'Bathroom humidity rising', changed: null },
      ],
      partsMore: 0,
      bindings: [
        { effect: 'power', value: 'bathroom-fan.on', match: 'exact', fresh: true, writable: true },
        { effect: null, value: 'bathroom-climate.humidity', match: 'exact', fresh: true, writable: false },
      ],
      bindingsMore: 0,
      rules: ['hr_bathroomfanaaaaa'],
      tasks: [],
    },
  },
  groups: {
    input: { action: 'groups' },
    output: {
      status: 'groups',
      revision: REVISION,
      groups: [
        {
          ref: LEDGER_REFS.hallGroup,
          name: 'Hall lighting',
          originals: 3,
          stages: { identified: 0, drafted: 1, accepted: 0, verified: 1, independent: 1 },
          essential: 1,
          sharedTargets: 2,
          controller: 'mixed',
        },
        {
          ref: LEDGER_REFS.frontGroup,
          name: 'Front door',
          originals: 2,
          stages: { identified: 1, drafted: 0, accepted: 1, verified: 0, independent: 0 },
          essential: 1,
          sharedTargets: 0,
          controller: 'home_assistant',
        },
      ],
      next: null,
    },
  },
  tasks: {
    input: { action: 'tasks' },
    output: { status: 'tasks', revision: REVISION, tasks, next: null },
  },
  essentialSet: {
    input: {
      action: 'essential.set',
      revision: REVISION,
      request,
      tasks: [{ task: LEDGER_REFS.kitchenDashboard, essential: true }],
    },
    output: {
      status: 'saved',
      request,
      again: false,
      summary: {
        ...LEDGER_SUMMARY,
        revision: REVISION + 1,
        score: {
          baseline: { version: 3, frozen: '2026-12-17T09:31:00+01:00' },
          originals,
          essentials: { total: 6, passed: 2, failed: 0, untested: 3, stale: 1 },
          needed: 40,
          met: false,
        },
        earlier: LEDGER_SUMMARY.score,
        essentials: { total: 6, passed: 2, failed: 0, untested: 3, stale: 1 },
      },
    },
  },
  changesAccept: {
    input: {
      action: 'changes.accept',
      revision: REVISION,
      request: 'rq_ledger_accept_1',
      originals: [{ original: LEDGER_REFS.bathroomFan, version: 5 }],
    },
    output: {
      status: 'saved',
      request: 'rq_ledger_accept_1',
      again: false,
      summary: {
        ...LEDGER_SUMMARY,
        revision: REVISION + 1,
        score: {
          baseline: { version: 3, frozen: '2026-12-17T09:32:00+01:00' },
          originals: { ...originals, changed: 0 },
          essentials,
          needed: 40,
          met: false,
        },
        earlier: LEDGER_SUMMARY.score,
        originals: { ...originals, changed: 0 },
        changes: 0,
      },
    },
  },
  stale: {
    input: {
      action: 'essential.set',
      revision: REVISION - 1,
      request: 'rq_ledger_essential_0',
      tasks: [{ task: LEDGER_REFS.frostProtection, essential: false }],
    },
    output: { status: 'refused', why: 'stale', revision: REVISION },
  },
  otherHome: {
    input: {
      action: 'essential.set',
      revision: REVISION,
      request: 'rq_ledger_essential_2',
      tasks: [{ task: 'lt_anotherhomesaaaa', essential: true }],
    },
    output: { status: 'refused', why: 'unknown_ref', revision: REVISION },
  },
  taskAdd: { input: taskAdd, output: taskAdded },
  /** The same request after a lost answer: answered as the first time, though it named the revision before it. */
  taskAddAgain: { input: taskAdd, output: { ...taskAdded, again: true } },
  /** The same request id for another task: refused, nothing added. */
  taskAddReused: {
    input: { ...taskAdd, name: 'Garage freezer alarm reaches us' },
    output: { status: 'refused', why: 'request_reused', revision: REVISION + 1 },
  },
  taskAddOtherHome: {
    input: {
      action: 'task.add',
      revision: REVISION,
      request: 'rq_ledger_task_2',
      name: 'Garage freezer alarm reaches us',
      kind: 'alert',
      originals: ['lo_anotherhomesaaaa'],
    },
    output: { status: 'refused', why: 'unknown_ref', revision: REVISION },
  },
  /** The owner added as many tasks as a ledger holds: refused, nothing added. */
  taskAddFull: {
    input: {
      action: 'task.add',
      revision: REVISION,
      request: 'rq_ledger_task_3',
      name: 'Garage freezer alarm reaches us',
      kind: 'alert',
    },
    output: { status: 'refused', why: 'full', revision: REVISION },
  },
} as const;

export const MIGRATION_LEDGER_CALL_EXAMPLES = {
  'migration.ledger': LEDGER_EXAMPLES.summary,
} as const;

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const MIGRATION_LEDGER_REFUSED = [
  {
    call: 'migration.ledger',
    input: { action: 'original', original: 'automation.hall_lights_at_sunset' },
    why: 'Home Assistant’s ids never cross, only the Home box’s own references',
  },
  {
    call: 'migration.ledger',
    input: { action: 'originals', limit: 41 },
    why: 'a page holds at most 40 rows',
  },
  {
    call: 'migration.ledger',
    input: {
      action: 'essential.set',
      request,
      tasks: [{ task: LEDGER_REFS.kitchenDashboard, essential: true }],
    },
    why: 'a change names the revision the owner saw',
  },
  {
    call: 'migration.ledger',
    input: {
      action: 'essential.set',
      revision: REVISION,
      request,
      tasks: [
        { task: LEDGER_REFS.kitchenDashboard, essential: true },
        { task: LEDGER_REFS.kitchenDashboard, essential: false },
      ],
    },
    why: 'each task once',
  },
  {
    call: 'migration.ledger',
    input: { action: 'essential.set', revision: REVISION, request, tasks: [] },
    why: 'a change chooses something',
  },
  {
    call: 'migration.ledger',
    input: {
      action: 'changes.accept',
      revision: REVISION,
      request,
      originals: [{ original: LEDGER_REFS.bathroomFan, version: 5 }],
      stage: 'independent',
    },
    why: 'nothing sets a stage',
  },
  {
    call: 'migration.ledger',
    input: { action: 'promote', original: LEDGER_REFS.porchLight },
    why: 'no action raises a stage or hands control over',
  },
  {
    call: 'migration.ledger',
    input: { action: 'task.add', request: taskAdd.request, name: taskAdd.name, kind: 'switch' },
    why: 'adding a task names the revision the owner saw',
  },
  {
    call: 'migration.ledger',
    input: { action: 'task.add', revision: REVISION, name: taskAdd.name, kind: 'switch' },
    why: 'adding a task names a request id',
  },
  {
    call: 'migration.ledger',
    input: { ...taskAdd, essential: false },
    why: 'a task the owner adds is always essential',
  },
  {
    call: 'migration.ledger',
    input: { ...taskAdd, result: 'passed', at: NOW },
    why: 'adding a task never says it passed',
  },
  {
    call: 'migration.ledger',
    input: { ...taskAdd, stage: 'independent' },
    why: 'adding a task sets no stage',
  },
  {
    call: 'migration.ledger',
    input: { ...taskAdd, ref: LEDGER_REFS.landingSwitch },
    why: 'the Home box makes the task’s reference',
  },
  {
    call: 'migration.ledger',
    input: { ...taskAdd, originals: [LEDGER_REFS.hallLights, LEDGER_REFS.hallLights] },
    why: 'each original once',
  },
  {
    call: 'migration.ledger',
    input: { ...taskAdd, originals: ['automation.hall_lights_at_sunset'] },
    why: 'a task names originals by the Home box’s own references',
  },
  {
    call: 'migration.ledger',
    input: { ...taskAdd, name: '   ' },
    why: 'a task has a name',
  },
  {
    call: 'migration.ledger',
    input: { ...taskAdd, kind: 'automation' },
    why: 'a task is one of the known kinds',
  },
] as const;
