/**
 * Home API 2.57 (climate) and 2.58 (water): checks on the real equipment (`workflows.checks`), walked through step by
 * step and recorded by the Home box, per valve, pump, source, sensor and interlock, on the exact setup.
 *
 * - **Home sends nothing.** A person moves the equipment at the equipment: its lever, its button, its own panel. The box
 *   only watches the values the setup names and times them by its own clock. There is no step, button or field here that
 *   makes Home open, close or start anything, so a check never carries a blocked effect.
 * - **A pass is measured.** `finish` takes `passed` only when every step was made and every fact the box works out holds
 *   (`not_seen` otherwise). What only a person can see is their own answer and is recorded as that.
 * - **Bound to the hardware.** A record names the setup's digest and the binding of its item: the physical channel, the
 *   device's identity and firmware, and the item's settings. A change of any makes it `changed`: it no longer counts.
 * - **Bench checks.** What needs Home to send a start (a lost start, a power cut halfway) is only listed on a home's box
 *   (`where: 'bench'`): it is made on instrumented equipment outside a household, on a box that says `bench: true`.
 * - **Evidence.** Records are kept in order, each with the hash of the one before, and can be read whole for a reviewer.
 *   Nothing here says a review or a release happened.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Count, Name, Reading, Timestamp, ValueId } from '../common.js';
import { RequestId } from '../control.js';
import { type HomeRole, PersonId } from './people.js';
import { fitsHomePage } from './targets.js';
import {
  unique,
  WorkflowDigest,
  type WorkflowItemKind,
  WorkflowItemRef,
  WorkflowRevision,
} from './workflows.js';
import { WorkflowReadyKind } from './workflows-live.js';

/* The catalogue --------------------------------------------------------------------------------------------------- */

/**
 * A step: something to do that the box can't see (`do`), a change the box waits to see (`watch`), a question only a
 * person can answer (`answer`: yes passes), or a figure read from their own instrument (`measure`).
 */
export type WorkflowCheckStepKind = 'do' | 'watch' | 'answer' | 'measure';
export interface WorkflowCheckDef {
  readonly where: 'home' | 'bench';
  readonly on: readonly WorkflowItemKind[];
  readonly steps: readonly (readonly [step: string, kind: WorkflowCheckStepKind])[];
}

const BENCH = [
  ['ready', 'do'],
  ['fault', 'do'],
  ['held', 'watch'],
  ['one_start', 'watch'],
  ['stop_measured', 'watch'],
  ['own_protection', 'answer'],
  ['restored', 'do'],
] as const;
const bench = (...on: WorkflowItemKind[]) => ({ where: 'bench', on, steps: BENCH }) as const;

/** Every check, per family. The apps' words are `checks.<check>` in their catalogs, a step's `checks.<check>.<step>`. */
export const WORKFLOW_CHECKS = {
  climate: {
    /** Opens and closes, reports both, and it is the right room's. */
    valve_moves: {
      where: 'home',
      on: ['equipment'],
      steps: [
        ['closed_first', 'watch'],
        ['opened', 'watch'],
        ['right_room', 'answer'],
        ['closed', 'watch'],
      ],
    },
    /** A source or circulator switched at its own panel shows in the value Home reads. */
    switch_follows: {
      where: 'home',
      on: ['equipment'],
      steps: [
        ['off_first', 'watch'],
        ['switched_on', 'watch'],
        ['switched_off', 'watch'],
      ],
    },
    /** Heating and cooling chosen at the source's own panel shows in the reading Home goes by. */
    mode_follows: {
      where: 'home',
      on: ['circuit'],
      steps: [
        ['mode_now', 'watch'],
        ['mode_changed', 'watch'],
        ['water_temperature', 'measure'],
        ['mode_back', 'watch'],
      ],
    },
    /** What protects the source with Home off, as the installer finds it set. */
    own_protection: {
      where: 'home',
      on: ['equipment'],
      steps: [
        ['high_limit', 'answer'],
        ['high_limit_set', 'measure'],
        ['no_flow', 'answer'],
        ['condensation', 'answer'],
        ['frost', 'answer'],
      ],
    },
    /** A sensor against the person's own instrument beside it. */
    sensor_compares: { where: 'home', on: ['zone', 'circuit', 'system'], steps: [['beside', 'measure']] },
    interlock_trips: {
      where: 'home',
      on: ['interlock'],
      steps: [
        ['tripped', 'watch'],
        ['cleared', 'watch'],
      ],
    },
    // Runbook section 6, on instrumented equipment outside a household.
    valve_status_lost: bench('equipment'),
    relay_feedback_stops: bench('equipment'),
    power_loss_mid_start: bench('circuit'),
    clock_step_back: bench('circuit'),
    frost_without_sensors: bench('zone'),
    source_stuck_on_with_room: bench('circuit'),
    source_stuck_on_alone: bench('circuit'),
    dew_point_approach: bench('zone'),
    valve_closed_by_hand: bench('equipment'),
    interlock_pulled: bench('interlock'),
    changeover_order: bench('circuit'),
    changeover_restart: bench('circuit'),
    changeover_mode_lost: bench('circuit'),
    stop_while_held: bench('equipment'),
  },
  // A supply is its main valve, but for `stays_shut`, which is the whole supply.
  water: {
    valve_moves: {
      where: 'home',
      on: ['zone', 'supply'],
      steps: [
        ['closed_first', 'watch'],
        ['opened', 'watch'],
        ['right_place', 'answer'],
        ['closed', 'watch'],
        ['dry', 'answer'],
      ],
    },
    pump_switches: {
      where: 'home',
      on: ['pump'],
      steps: [
        ['off_first', 'watch'],
        ['switched_on', 'watch'],
        ['switched_off', 'watch'],
      ],
    },
    /** With every valve closed the meter stands still. */
    stays_shut: { where: 'home', on: ['supply'], steps: [['still', 'watch']] },
    /** Cut off from Home, the device closes by itself within its limit. */
    device_limit: {
      where: 'home',
      on: ['zone', 'pump', 'supply'],
      steps: [
        ['opened', 'watch'],
        ['cut_off', 'do'],
        ['closed_itself', 'answer'],
        ['back', 'watch'],
      ],
    },
    /** After its own power returns the valve or pump is closed. */
    power_returns: {
      where: 'home',
      on: ['zone', 'pump', 'supply'],
      steps: [
        ['opened', 'watch'],
        ['power_cut', 'do'],
        ['closed_after', 'watch'],
      ],
    },
    /** A controller's own programs are off: it would water beside Home. */
    no_own_programs: { where: 'home', on: ['system'], steps: [['programs_off', 'answer']] },
    sensor_compares: { where: 'home', on: ['system'], steps: [['beside', 'measure']] },
    rain_sensor: {
      where: 'home',
      on: ['system'],
      steps: [
        ['wet', 'watch'],
        ['dry_again', 'watch'],
      ],
    },
    interlock_trips: {
      where: 'home',
      on: ['interlock'],
      steps: [
        ['tripped', 'watch'],
        ['cleared', 'watch'],
      ],
    },
    start_not_confirmed: bench('zone'),
    stop_not_confirmed: bench('zone'),
    box_off_mid_run: bench('zone'),
    network_lost_mid_run: bench('zone'),
    power_loss_mid_run: bench('zone'),
    clock_step_back: bench('zone'),
    pump_timeout: bench('pump'),
    dry_pump: bench('pump'),
    stop_while_held: bench('zone'),
  },
} as const satisfies Record<WorkflowReadyKind, Record<string, WorkflowCheckDef>>;

export type WorkflowCheckName = {
  [K in WorkflowReadyKind]: keyof (typeof WORKFLOW_CHECKS)[K];
}[WorkflowReadyKind];
export const WorkflowCheckName = z.enum([
  ...new Set([...Object.keys(WORKFLOW_CHECKS.climate), ...Object.keys(WORKFLOW_CHECKS.water)]),
] as [WorkflowCheckName, ...WorkflowCheckName[]]);

/** A check of a family, or null. */
export function workflowCheckDef(kind: WorkflowReadyKind, check: string): WorkflowCheckDef | null {
  const all: Readonly<Record<string, WorkflowCheckDef>> = WORKFLOW_CHECKS[kind];
  return Object.hasOwn(all, check) ? (all[check] ?? null) : null;
}

/* Facts ----------------------------------------------------------------------------------------------------------- */

/** What the box works out from what it saw. `ok: null` is only told, and never stops a pass. */
export const WORKFLOW_CHECK_FACTS = [
  'opened_in',
  'closed_in',
  'report_delay',
  'highest',
  'lowest',
  'litres',
  'idle_litres',
  'watts_on',
  'watts_off',
  'difference',
  'starts_sent',
  'stops_sent',
  'unmeasured_stops',
  'still_for',
] as const;
export const WorkflowCheckFact = z.strictObject({
  fact: z.enum(WORKFLOW_CHECK_FACTS),
  value: z.number().nullable(),
  unit: z.enum(['s', '%', '°C', 'L', 'W']).nullable(),
  ok: z.boolean().nullable(),
});
export type WorkflowCheckFact = z.infer<typeof WorkflowCheckFact>;

/* Rows ------------------------------------------------------------------------------------------------------------ */

const Step = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
export const WorkflowCheckSessionId = z.string().regex(/^ws_[a-z2-7]{16}$/);
export type WorkflowCheckSessionId = z.infer<typeof WorkflowCheckSessionId>;
export const WorkflowCheckRecordId = z.string().regex(/^wr_[a-z2-7]{16}$/);
export type WorkflowCheckRecordId = z.infer<typeof WorkflowCheckRecordId>;
const Hash = z.string().regex(/^[a-f0-9]{64}$/);

/** How long a walkthrough stays open, and what one may keep. */
export const WORKFLOW_CHECK_SESSION_MINUTES = 60;
export const WORKFLOW_CHECK_SAMPLES_MAX = 240;
export const WORKFLOW_CHECKS_PAGE_MAX = 64;
export const WORKFLOW_CHECK_EVIDENCE_PAGE_MAX = 16;
export const WORKFLOW_CHECK_NOTE_MAX = 200;

/**
 * One check one item needs: never made (`missing`), being walked through (`open`), made and holding (`passed`), made and
 * not (`failed`), or made on a setup, device or firmware that changed since (`changed`). `valueId` names the sensor for
 * a check of one of several.
 */
export const WorkflowCheckRow = z
  .strictObject({
    check: WorkflowCheckName,
    item: WorkflowItemRef,
    valueId: ValueId.nullable(),
    where: z.enum(['home', 'bench']),
    state: z.enum(['missing', 'open', 'passed', 'failed', 'changed']),
    record: WorkflowCheckRecordId.nullable(),
    at: Timestamp.nullable(),
  })
  .refine((r) => (r.record !== null) === (r.at !== null), 'a record has a time')
  .refine((r) => r.record !== null || r.state === 'missing' || r.state === 'open', 'a result has its record');
export type WorkflowCheckRow = z.infer<typeof WorkflowCheckRow>;

const Measured = z.strictObject({
  value: z.number().min(-100).max(100_000),
  unit: z.enum(['°C', '%', 'L', 'W', 's']),
});

export const WorkflowCheckStep = z.strictObject({
  step: Step,
  kind: z.enum(['do', 'watch', 'answer', 'measure']),
  state: z.enum(['ahead', 'now', 'made', 'missed']),
  at: Timestamp.nullable(),
  /** The person's own answer or figure; null for what the box saw. */
  yes: z.boolean().nullable(),
  measured: Measured.nullable(),
});
export type WorkflowCheckStep = z.infer<typeof WorkflowCheckStep>;

/**
 * Who moved the equipment while the box watched, from Home's own audit: nobody through Home, so by hand (`by_hand`); a
 * person with an ordinary control (`person_in_home`); a rule or another workflow (`home_itself`), which spoils the
 * check. Unknown origins count as by hand.
 */
export const WORKFLOW_CHECK_MOVED = ['by_hand', 'person_in_home', 'home_itself'] as const;

export const WorkflowCheckSession = z.strictObject({
  session: WorkflowCheckSessionId,
  kind: WorkflowReadyKind,
  check: WorkflowCheckName,
  item: WorkflowItemRef,
  valueId: ValueId.nullable(),
  steps: z.array(WorkflowCheckStep).min(1).max(8),
  facts: z.array(WorkflowCheckFact).max(8),
  /** What the box reads now for this item. */
  readings: z
    .array(z.strictObject({ valueId: ValueId, reading: Reading.nullable(), at: Timestamp.nullable() }))
    .max(6),
  moved: z.enum(WORKFLOW_CHECK_MOVED),
  started: Timestamp,
  expires: Timestamp,
  /** Whether `finish` would take `passed` now. */
  mayPass: z.boolean(),
});
export type WorkflowCheckSession = z.infer<typeof WorkflowCheckSession>;

/** One check as recorded: never changed afterwards. */
export const WorkflowCheckRecord = z
  .strictObject({
    record: WorkflowCheckRecordId,
    kind: WorkflowReadyKind,
    check: WorkflowCheckName,
    item: WorkflowItemRef,
    valueId: ValueId.nullable(),
    where: z.enum(['home', 'bench']),
    verdict: z.enum(['passed', 'failed']),
    by: PersonId,
    /** Whoever stood at the equipment, when that was somebody else. */
    witness: Name.max(60).nullable(),
    note: z.string().trim().min(1).max(WORKFLOW_CHECK_NOTE_MAX).nullable(),
    started: Timestamp,
    ended: Timestamp,
    moved: z.enum(WORKFLOW_CHECK_MOVED),
    steps: z.array(WorkflowCheckStep).min(1).max(8),
    facts: z.array(WorkflowCheckFact).max(8),
    samples: Count,
    setup: WorkflowDigest,
    binding: Hash,
    /** The Home box's software version. */
    build: z.string().min(1).max(80),
    before: Hash.nullable(),
    hash: Hash,
    /** Whether it still counts: the same setup part, device and firmware. */
    current: z.boolean(),
  })
  .refine((r) => r.verdict !== 'passed' || r.facts.every((f) => f.ok !== false), 'a pass is measured')
  .refine((r) => r.verdict !== 'passed' || r.moved !== 'home_itself', 'not moved by Home itself')
  .refine((r) => Date.parse(r.started) <= Date.parse(r.ended), 'it ends after it starts');
export type WorkflowCheckRecord = z.infer<typeof WorkflowCheckRecord>;

/* workflows.checks ------------------------------------------------------------------------------------------------ */

const K = { kind: WorkflowReadyKind };
export const WorkflowsChecksInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), ...K, after: Cursor.optional() }),
  z.strictObject({
    action: z.literal('begin'),
    ...K,
    revision: WorkflowRevision,
    check: WorkflowCheckName,
    item: WorkflowItemRef,
    valueId: ValueId.nullable(),
    request: RequestId,
  }),
  /** How the open walkthrough stands: asked every 2 seconds while the sheet is open. */
  z.strictObject({ action: z.literal('watch'), ...K, session: WorkflowCheckSessionId }),
  /** The person made a `do` step, answered, or read their instrument. A `watch` step is only the box's to make. */
  z.strictObject({
    action: z.literal('step'),
    ...K,
    session: WorkflowCheckSessionId,
    step: Step,
    made: z.discriminatedUnion('as', [
      z.strictObject({ as: z.literal('done') }),
      z.strictObject({ as: z.literal('answer'), yes: z.boolean() }),
      z.strictObject({ as: z.literal('measured'), measured: Measured }),
    ]),
    request: RequestId,
  }),
  z.strictObject({
    action: z.literal('finish'),
    ...K,
    session: WorkflowCheckSessionId,
    verdict: z.enum(['passed', 'failed']),
    witness: Name.max(60).nullable(),
    note: z.string().trim().min(1).max(WORKFLOW_CHECK_NOTE_MAX).nullable(),
    request: RequestId,
  }),
  /** Leave the walkthrough; nothing is recorded. */
  z.strictObject({ action: z.literal('leave'), ...K, session: WorkflowCheckSessionId }),
  /** Every record in order, for a reviewer to keep. */
  z.strictObject({ action: z.literal('evidence'), ...K, after: Cursor.optional() }),
  z.strictObject({
    action: z.literal('samples'),
    ...K,
    record: WorkflowCheckRecordId,
    after: Cursor.optional(),
  }),
]);
export type WorkflowsChecksInput = z.infer<typeof WorkflowsChecksInput>;

/** Everyone sees what was checked; making a check and reading the records whole takes an admin. */
export function workflowsChecksNeed(input: unknown): HomeRole {
  const read = WorkflowsChecksInput.safeParse(input);
  return read.success && read.data.action === 'list' ? 'member' : 'admin';
}

/**
 * Why nothing happened. By where: another route (`route`), a box that doesn't offer this family yet (`not_here`), a
 * check that takes a test bench (`bench_only`), real equipment in use (`live_now`: rehearse first). By the setup:
 * nothing saved (`not_set_up`), no such item or not one this check is for (`unknown_item`), a change since (`stale`). By
 * the walkthrough: another one open (`already_open`), none with that id or past its hour (`no_session`), a step that
 * isn't the one now or not of that kind (`wrong_step`), a pass the box did not see (`not_seen`). And `request_reused`,
 * `unknown_record`, `full` (the box keeps 2,000 records).
 */
export const WORKFLOW_CHECKS_REFUSALS = [
  'route',
  'not_here',
  'bench_only',
  'live_now',
  'not_set_up',
  'unknown_item',
  'stale',
  'already_open',
  'no_session',
  'wrong_step',
  'not_seen',
  'request_reused',
  'unknown_record',
  'full',
] as const;
export const WorkflowChecksRefusal = z.enum(WORKFLOW_CHECKS_REFUSALS);
export type WorkflowChecksRefusal = z.infer<typeof WorkflowChecksRefusal>;

export const WorkflowsChecksOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('checks'),
      kind: WorkflowReadyKind,
      revision: WorkflowRevision,
      /** Whether this box is a test bench that records the bench checks. A home's box never is. */
      bench: z.boolean(),
      checks: z.array(WorkflowCheckRow).max(WORKFLOW_CHECKS_PAGE_MAX),
      counts: z.strictObject({ home: Count, homePassed: Count, bench: Count }),
      open: WorkflowCheckSessionId.nullable(),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('session'), session: WorkflowCheckSession }),
  z.strictObject({ status: z.literal('left') }),
  z.strictObject({ status: z.literal('recorded'), again: z.boolean(), record: WorkflowCheckRecord }),
  z
    .strictObject({
      status: z.literal('evidence'),
      kind: WorkflowReadyKind,
      records: z.array(WorkflowCheckRecord).max(WORKFLOW_CHECK_EVIDENCE_PAGE_MAX),
      /** Whether the box still finds the whole chain unbroken. */
      whole: z.boolean(),
      next: Cursor.nullable(),
    })
    .refine((p) => unique(p.records.map((r) => r.record)), 'each record once')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('samples'),
      record: WorkflowCheckRecordId,
      samples: z
        .array(z.strictObject({ at: Timestamp, valueId: ValueId, reading: Reading.nullable() }))
        .max(WORKFLOW_CHECK_SAMPLES_MAX),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('refused'), why: WorkflowChecksRefusal, revision: WorkflowRevision }),
]);
export type WorkflowsChecksOutput = z.infer<typeof WorkflowsChecksOutput>;

/** Whether a walkthrough may be recorded as passed: every step made, no answer of no, every fact holding. */
export function workflowCheckMayPass(s: Pick<WorkflowCheckSession, 'steps' | 'facts' | 'moved'>): boolean {
  return (
    s.moved !== 'home_itself' &&
    s.steps.every((x) => x.state === 'made' && x.yes !== false) &&
    s.facts.every((f) => f.ok !== false)
  );
}
