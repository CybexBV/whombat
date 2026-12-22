/**
 * Home API 2.57 (climate) and 2.58 (water): what stands between a rehearsal and real equipment, and the switch between
 * the two (`workflows.live`); and what a value on the box could be in a setup (`workflows.candidates`), so nobody types
 * an id. The checks on the real equipment are in `workflows-checks.ts`.
 *
 * - **The release is code.** `release.outstanding` lists what the Home box's own constants still ask
 *   (`CLIMATE_LIVE_RELEASE`, `WATER_LIVE_RELEASE`). While it lists anything, `go_live` is refused `live_blocked`,
 *   whoever asks and whatever else is in order. No field, setting or answer of this contract changes it.
 * - **The release alone switches nothing on.** A released box keeps rehearsing until its owner goes live here, for the
 *   setup digest they reviewed. A new setup, a restore or a new owner puts it back in rehearsal.
 * - **Back is always open.** `rehearse` stops what runs, measured, and needs an admin, never a blocker cleared.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Count, DeviceId, Name, Reading, Timestamp, ValueId } from '../common.js';
import { RequestId } from '../control.js';
import type { HomeRole } from './people.js';
import { fitsHomePage } from './targets.js';
import {
  unique,
  WORKFLOW_LIVE_OUTSTANDING,
  WorkflowDigest,
  WorkflowIssueCode,
  WorkflowItemRef,
  type WorkflowKind,
  WorkflowRevision,
} from './workflows.js';

/** The minor of major 2 that brings these calls for climate, with everything climate gained. */
export const HOME_CLIMATE_READY_MINOR = 57;
/** The minor of major 2 that brings them for water. */
export const HOME_WATER_READY_MINOR = 58;

/** The families these calls are about. Charging keeps its own terms. */
export const WORKFLOW_READY_KINDS = ['climate', 'water'] as const;
export const WorkflowReadyKind = z.enum(WORKFLOW_READY_KINDS);
export type WorkflowReadyKind = z.infer<typeof WorkflowReadyKind>;

/** Whether both sides speak these calls for a family at the minor agreed between them. */
export function workflowReadySpoken(kind: WorkflowKind, minor: number): boolean {
  if (!Number.isSafeInteger(minor) || kind === 'charging') return false;
  return minor >= (kind === 'climate' ? HOME_CLIMATE_READY_MINOR : HOME_WATER_READY_MINOR);
}

/* What stands in the way ------------------------------------------------------------------------------------------ */

/**
 * What keeps a family in rehearsal. The release's own two (`independent_safety_review`, `physical_validation`); nothing
 * saved or switched on (`not_set_up`, `switched_off`); the box's checks fail (`box_check`); something else still writes
 * an output (`other_writer`); a check on the real equipment never made, failed, or made on equipment or a setup that
 * changed since (`check_missing`, `check_failed`, `check_changed`); a source whose own protection nobody declared
 * (`no_own_protection`); a valve or pump that doesn't close by itself when Home is gone (`no_device_limit`), which the
 * owner may accept by name.
 */
export const WORKFLOW_LIVE_BLOCKERS = [
  ...WORKFLOW_LIVE_OUTSTANDING,
  'not_set_up',
  'switched_off',
  'box_check',
  'other_writer',
  'check_missing',
  'check_failed',
  'check_changed',
  'no_own_protection',
  'no_device_limit',
] as const;
export const WorkflowLiveBlockerCode = z.enum(WORKFLOW_LIVE_BLOCKERS);
export type WorkflowLiveBlockerCode = z.infer<typeof WorkflowLiveBlockerCode>;

/** Who clears a blocker: nobody in an app, the owner, or whoever stands at the equipment. */
export const WORKFLOW_LIVE_BLOCKER_BY = {
  independent_safety_review: 'nobody',
  physical_validation: 'nobody',
  not_set_up: 'owner',
  switched_off: 'owner',
  box_check: 'owner',
  other_writer: 'owner',
  check_missing: 'at_equipment',
  check_failed: 'at_equipment',
  check_changed: 'at_equipment',
  no_own_protection: 'owner',
  no_device_limit: 'owner',
} as const satisfies Record<WorkflowLiveBlockerCode, 'nobody' | 'owner' | 'at_equipment'>;

export const WorkflowLiveBlocker = z
  .strictObject({
    blocker: WorkflowLiveBlockerCode,
    item: WorkflowItemRef.nullable(),
    /** The check it is about (`workflows-checks.ts`), for the three `check_` blockers. */
    check: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/)
      .nullable(),
    by: z.enum(['nobody', 'owner', 'at_equipment']),
  })
  .refine((b) => WORKFLOW_LIVE_BLOCKER_BY[b.blocker] === b.by, 'the blocker’s own')
  .refine((b) => (b.check !== null) === b.blocker.startsWith('check_'), 'a check names itself');
export type WorkflowLiveBlocker = z.infer<typeof WorkflowLiveBlocker>;
export const WORKFLOW_LIVE_BLOCKERS_PAGE_MAX = 48;

/* workflows.live -------------------------------------------------------------------------------------------------- */

export const WorkflowsLiveInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read'), kind: WorkflowReadyKind, after: Cursor.optional() }),
  /** Use real equipment, for the setup reviewed. `accept` names every valve and pump without a limit of its own. */
  z.strictObject({
    action: z.literal('go_live'),
    kind: WorkflowReadyKind,
    revision: WorkflowRevision,
    digest: WorkflowDigest,
    accept: z.array(WorkflowItemRef).max(32),
    request: RequestId,
  }),
  /** Back to simulated equipment: what runs stops first, measured. */
  z.strictObject({
    action: z.literal('rehearse'),
    kind: WorkflowReadyKind,
    revision: WorkflowRevision,
    request: RequestId,
  }),
]);
export type WorkflowsLiveInput = z.infer<typeof WorkflowsLiveInput>;

/** Going back to rehearsal is an admin's, reading everyone's, going live the owner's. */
export function workflowsLiveNeed(input: unknown): HomeRole {
  const read = WorkflowsLiveInput.safeParse(input);
  if (!read.success) return 'owner';
  return read.data.action === 'read' ? 'member' : read.data.action === 'rehearse' ? 'admin' : 'owner';
}

/**
 * Why the switch did nothing. Another route than the home network or the box's own Link (`route`); a box that doesn't
 * offer this family yet (`not_here`); a change since the revision named (`stale`); another digest saved than the one
 * reviewed (`review_changed`); a request id used for something else (`request_reused`); anything in the way
 * (`live_blocked`, with the blockers).
 */
export const WORKFLOW_LIVE_REFUSALS = [
  'route',
  'not_here',
  'stale',
  'review_changed',
  'request_reused',
  'live_blocked',
] as const;
export const WorkflowLiveRefusal = z.enum(WORKFLOW_LIVE_REFUSALS);
export type WorkflowLiveRefusal = z.infer<typeof WorkflowLiveRefusal>;

export const WorkflowsLiveOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('live_state'),
      kind: WorkflowReadyKind,
      revision: WorkflowRevision,
      digest: WorkflowDigest.nullable(),
      now: z.enum(['off', 'rehearsal', 'live']),
      /** What the box's own code still asks. Empty only on a box whose code was released for this family. */
      release: z.strictObject({
        outstanding: z
          .array(z.enum(WORKFLOW_LIVE_OUTSTANDING))
          .max(WORKFLOW_LIVE_OUTSTANDING.length)
          .refine(unique, 'each once'),
      }),
      blockers: z.array(WorkflowLiveBlocker).max(WORKFLOW_LIVE_BLOCKERS_PAGE_MAX),
      total: Count,
      next: Cursor.nullable(),
      /** Only the owner, on a local route, with nothing in the way but limits they may accept. */
      canGoLive: z.boolean(),
      /** Who went live, and when; null in rehearsal. */
      since: Timestamp.nullable(),
    })
    .refine((s) => !s.canGoLive || s.release.outstanding.length === 0, 'never past the release')
    .refine((s) => s.now !== 'live' || s.release.outstanding.length === 0, 'live only on a released box')
    .refine((s) => (s.now === 'live') === (s.since !== null), 'live since')
    .refine(fitsHomePage),
  z.strictObject({
    status: z.literal('switched'),
    kind: WorkflowReadyKind,
    revision: WorkflowRevision,
    now: z.enum(['rehearsal', 'live']),
    again: z.boolean(),
    at: Timestamp,
  }),
  z
    .strictObject({
      status: z.literal('refused'),
      why: WorkflowLiveRefusal,
      revision: WorkflowRevision,
      blockers: z.array(WorkflowLiveBlocker).max(8),
    })
    .refine((r) => (r.why === 'live_blocked') === r.blockers.length > 0, 'blocked by something named'),
]);
export type WorkflowsLiveOutput = z.infer<typeof WorkflowsLiveOutput>;

/**
 * What the Home box does with `go_live`, in this order. The release comes before anything the owner could put right, so
 * no combination of checks, setup and acceptances gets past it. `accepted` counts the owner's named limits.
 */
export function workflowGoLiveCheck(
  input: { readonly revision: number; readonly digest: string },
  box: {
    readonly revision: number;
    readonly digest: string | null;
    readonly now: 'off' | 'rehearsal' | 'live';
    readonly outstanding: readonly string[];
    /** Every blocker but the release's own and the limits the owner accepted by name. */
    readonly blockers: number;
  },
):
  | { readonly do: 'go' }
  | { readonly do: 'again' }
  | { readonly do: 'refuse'; readonly why: 'live_blocked' | 'stale' | 'review_changed' } {
  if (box.outstanding.length > 0) return { do: 'refuse', why: 'live_blocked' };
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  if (box.digest === null || input.digest !== box.digest) return { do: 'refuse', why: 'review_changed' };
  if (box.blockers > 0 || box.now === 'off') return { do: 'refuse', why: 'live_blocked' };
  return box.now === 'live' ? { do: 'again' } : { do: 'go' };
}

/* workflows.candidates -------------------------------------------------------------------------------------------- */

/** What a value can be in a setup, per family. */
export const WORKFLOW_CANDIDATE_FOR = {
  climate: [
    'valve',
    'source',
    'circulator',
    'fan',
    'selector',
    'temperature',
    'humidity',
    'surface',
    'supply_temperature',
    'setpoint',
    'mode',
    'outdoor',
    'interlock',
  ],
  water: ['valve', 'pump', 'position', 'flow', 'meter', 'pump_power', 'outdoor', 'rain', 'interlock'],
} as const;
export const WorkflowCandidateUse = z.enum([
  ...new Set([...WORKFLOW_CANDIDATE_FOR.climate, ...WORKFLOW_CANDIDATE_FOR.water]),
] as [string, ...string[]]);

export const WorkflowsCandidatesInput = z
  .strictObject({
    kind: WorkflowReadyKind,
    for: WorkflowCandidateUse,
    /** Rank values of this device's room first: the valve's room for a temperature. */
    near: DeviceId.optional(),
    after: Cursor.optional(),
  })
  .refine(
    (i) => (WORKFLOW_CANDIDATE_FOR[i.kind] as readonly string[]).includes(i.for),
    'a use of its family',
  );
export type WorkflowsCandidatesInput = z.infer<typeof WorkflowsCandidatesInput>;

/** Who writes a value besides a person: one of the box's workflows, its rules, or the older floor heating rule. */
export const WORKFLOW_WRITERS = ['climate', 'water', 'charging', 'energy', 'rules', 'floor_rule'] as const;
export const WorkflowWriter = z.enum(WORKFLOW_WRITERS);
export type WorkflowWriter = z.infer<typeof WorkflowWriter>;

/** One value that could be used so, as the home names it. */
export const WorkflowCandidate = z.strictObject({
  valueId: ValueId,
  deviceId: DeviceId,
  device: Name,
  room: Name.nullable(),
  reading: Reading.nullable(),
  at: Timestamp.nullable(),
  /** For an output: how Home writes it. Null for something Home only reads. */
  op: z.enum(['switch', 'level', 'mode']).nullable(),
  /** For an output: a value that measures it independently of the command, when the box knows one. */
  measuredBy: ValueId.nullable(),
  /** What writes it now. */
  writers: z.array(WorkflowWriter).max(WORKFLOW_WRITERS.length).refine(unique, 'each once'),
  /** For a valve or pump: how the device can close by itself (`workflows-water-ready.ts`). */
  ownLimit: z.enum(['with_open', 'setting', 'none']).nullable(),
  /** What would stop it, by the codes of a setup's issues; empty when it fits as it is. */
  issues: z.array(WorkflowIssueCode).max(4).refine(unique, 'each once'),
});
export type WorkflowCandidate = z.infer<typeof WorkflowCandidate>;
export const WORKFLOW_CANDIDATES_PAGE_MAX = 40;

export const WorkflowsCandidatesOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('candidates'),
      kind: WorkflowReadyKind,
      for: WorkflowCandidateUse,
      candidates: z.array(WorkflowCandidate).max(WORKFLOW_CANDIDATES_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine((p) => unique(p.candidates.map((c) => c.valueId)), 'each value once')
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('refused'), why: z.enum(['route', 'not_here']) }),
]);
export type WorkflowsCandidatesOutput = z.infer<typeof WorkflowsCandidatesOutput>;
