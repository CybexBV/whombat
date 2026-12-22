/**
 * Home API 2.33: setting a Home workflow up (`workflows.setup`), the owner's alone, on the home network or the box's
 * own Link. One call with a `kind` and an `action` in and a `status` out.
 *
 * - **A draft, one item at a time.** The Home box holds one draft per family for the owner (`open`, from the saved
 *   setup or empty). Each `put` replaces or adds one typed item, each `remove` takes one out, each naming the draft's
 *   version it saw; `read` pages through a section. So every request and answer stays far inside the Home answer limit,
 *   however large the house, and nothing carries free JSON or a whole document.
 * - **A dry run before anything is saved.** `preview` checks the whole draft as the Home box would save it, against this
 *   box (devices, write targets, equipment profiles, other writers, independent feedback, input grants), and says what
 *   it would write, what a step would decide now on simulated equipment and every issue by path and code. Nothing
 *   changes and nothing is sent. Without blocking issues it gives a token for that draft version and digest, for that
 *   owner, for `WORKFLOW_SAVE_CONFIRM_SECONDS`.
 * - **Saved switched off, with an undo.** `save` names the token and a request id; the Home box checks the draft again
 *   and saves it switched off, whatever was on before, answering an undo for `WORKFLOW_UNDO_MINUTES`. The same request
 *   again is answered as the first time and saves nothing. `undo` puts back what was saved before (or nothing, for a
 *   first setup), switched off, only for the owner who saved, only while nothing changed since and while it is still
 *   off. Undo changes setup only: it never sends a command or replays one.
 * - **Switched on by the digest reviewed.** `enable` names the saved setup's digest and the revision seen; a changed
 *   setup (`review_changed`) or a box whose checks now fail (`invalid`) is refused. Switched on, a workflow rehearses on
 *   simulated equipment: there is no action, field or word for live effects.
 *
 * Refusals are answers of the call, with the revision now, so 2.33 adds no error code; the call is unknown below 2.33.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Count, Timestamp, ValueId } from '../common.js';
import { RequestId } from '../control.js';
import { SetupConfirm, setupConfirmCheck } from './device-channels.js';
import { fitsHomePage } from './targets.js';
import {
  unique,
  WORKFLOW_ISSUES_MAX,
  WorkflowDigest,
  WorkflowIssue,
  WorkflowItemRef,
  type WorkflowKind,
  WorkflowLive,
  WorkflowRevision,
} from './workflows.js';
import { CHARGING_LIST_SECTIONS, ChargingSetupItem, ChargingSetupRemove } from './workflows-charging.js';
import {
  CLIMATE_LIST_SECTIONS,
  CLIMATE_SINGLE_SECTIONS,
  ClimateSetupItem,
  ClimateSetupRemove,
} from './workflows-climate.js';
import {
  WATER_LIST_SECTIONS,
  WATER_SINGLE_SECTIONS,
  WaterSetupItem,
  WaterSetupRemove,
} from './workflows-water.js';

/** How long a preview's token holds: as a channel change's. */
export const WORKFLOW_SAVE_CONFIRM_SECONDS = 300;
/** How long a save can be undone, by the owner who made it. */
export const WORKFLOW_UNDO_MINUTES = 30;
/** How long the Home box keeps a draft after its last change. */
export const WORKFLOW_DRAFT_DAYS = 7;
/** The most items one page of a section holds, and the most writes and dry-run commands a preview lists. */
export const WORKFLOW_ITEMS_PAGE_MAX = 32;
export const WORKFLOW_PREVIEW_WRITES_MAX = 64;
export const WORKFLOW_DRY_RUN_MAX = 48;

/** A draft's version: every put and remove makes a new one. */
export const WorkflowDraftVersion = z.int().min(1).max(1_000_000_000);
export type WorkflowDraftVersion = z.infer<typeof WorkflowDraftVersion>;
/** A save's undo ticket: random, for the owner who saved, once. */
export const WorkflowUndo = z.string().regex(/^wu_[A-Za-z0-9_-]{22}$/);
export type WorkflowUndo = z.infer<typeof WorkflowUndo>;

/** The sections of each family's setup. */
export const WORKFLOW_SECTIONS = {
  climate: [...CLIMATE_LIST_SECTIONS, ...CLIMATE_SINGLE_SECTIONS],
  water: [...WATER_LIST_SECTIONS, ...WATER_SINGLE_SECTIONS],
  charging: [...CHARGING_LIST_SECTIONS],
} as const;

/* The input ----------------------------------------------------------------------------------------------------- */

const common = <K extends WorkflowKind>(kind: K) => {
  const k = { kind: z.literal(kind) };
  return [
    /** Start a draft from the saved setup or from nothing, replacing this family's draft if one is open. */
    /**
     * From 2.57 (climate) and 2.58 (water) also from what the box found: a draft of the rooms, valves and sensors it
     * knows, for the owner to check. It fills in no limit it can't read and decides nothing.
     */
    z.strictObject({ ...k, action: z.literal('open'), from: z.enum(['saved', 'empty', 'found']) }),
    /** Check the draft as it would be saved: changes nothing, sends nothing. */
    z.strictObject({ ...k, action: z.literal('preview'), draft: WorkflowDraftVersion }),
    /** Save what the preview checked, switched off, once. */
    z.strictObject({ ...k, action: z.literal('save'), confirm: SetupConfirm, request: RequestId }),
    /** Switch the saved setup on, by the digest the owner reviewed: it rehearses on simulated equipment. */
    z.strictObject({
      ...k,
      action: z.literal('enable'),
      revision: WorkflowRevision,
      digest: WorkflowDigest,
      request: RequestId,
    }),
    /** Put back what this owner's save replaced, switched off. */
    z.strictObject({ ...k, action: z.literal('undo'), revision: WorkflowRevision, undo: WorkflowUndo }),
    /** Throw the draft away; the saved setup stays as it is. */
    z.strictObject({ ...k, action: z.literal('discard'), draft: WorkflowDraftVersion }),
  ] as const;
};

export const ClimateSetupInput = z.discriminatedUnion('action', [
  ...common('climate'),
  z.strictObject({
    kind: z.literal('climate'),
    action: z.literal('read'),
    section: z.enum(WORKFLOW_SECTIONS.climate),
    after: Cursor.optional(),
  }),
  z.strictObject({
    kind: z.literal('climate'),
    action: z.literal('put'),
    draft: WorkflowDraftVersion,
    put: ClimateSetupItem,
  }),
  z.strictObject({
    kind: z.literal('climate'),
    action: z.literal('remove'),
    draft: WorkflowDraftVersion,
    remove: ClimateSetupRemove,
  }),
]);
export const WaterSetupInput = z.discriminatedUnion('action', [
  ...common('water'),
  z.strictObject({
    kind: z.literal('water'),
    action: z.literal('read'),
    section: z.enum(WORKFLOW_SECTIONS.water),
    after: Cursor.optional(),
  }),
  z.strictObject({
    kind: z.literal('water'),
    action: z.literal('put'),
    draft: WorkflowDraftVersion,
    put: WaterSetupItem,
  }),
  z.strictObject({
    kind: z.literal('water'),
    action: z.literal('remove'),
    draft: WorkflowDraftVersion,
    remove: WaterSetupRemove,
  }),
]);
export const ChargingSetupInput = z.discriminatedUnion('action', [
  ...common('charging'),
  z.strictObject({
    kind: z.literal('charging'),
    action: z.literal('read'),
    section: z.enum(WORKFLOW_SECTIONS.charging),
    after: Cursor.optional(),
  }),
  z.strictObject({
    kind: z.literal('charging'),
    action: z.literal('put'),
    draft: WorkflowDraftVersion,
    put: ChargingSetupItem,
  }),
  z.strictObject({
    kind: z.literal('charging'),
    action: z.literal('remove'),
    draft: WorkflowDraftVersion,
    remove: ChargingSetupRemove,
  }),
]);

export const WorkflowsSetupInput = z.discriminatedUnion('kind', [
  ClimateSetupInput,
  WaterSetupInput,
  ChargingSetupInput,
]);
export type WorkflowsSetupInput = z.infer<typeof WorkflowsSetupInput>;

/* The answers ----------------------------------------------------------------------------------------------------- */

/** Where a draft started: the saved setup at its revision and digest, or nothing. */
const DraftBase = z.strictObject({ revision: WorkflowRevision, digest: WorkflowDigest.nullable() });

/** How many items each section of a draft holds. */
const SectionCounts = z
  .array(z.strictObject({ section: z.string().regex(/^[a-z]{1,16}$/), items: Count }))
  .max(12)
  .refine((all) => unique(all.map((s) => s.section)), 'each section once');

const Draft = z.strictObject({
  status: z.literal('draft'),
  kind: z.enum(['climate', 'water', 'charging']),
  draft: WorkflowDraftVersion,
  base: DraftBase,
  changed: Timestamp,
  counts: SectionCounts,
  /** True when `open` threw away a draft that was open. */
  replaced: z.boolean(),
});

const itemsPage = <S extends z.ZodType>(kind: WorkflowKind, item: S) =>
  z
    .strictObject({
      status: z.literal('items'),
      kind: z.literal(kind),
      draft: WorkflowDraftVersion,
      items: z.array(item).max(WORKFLOW_ITEMS_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine(
      (p) =>
        unique(
          (p.items as readonly { section: string; item: { id?: string } }[]).map(
            (i) => `${i.section}:${i.item.id ?? ''}`,
          ),
        ),
      'each item once',
    )
    .refine(
      (p) => new Set((p.items as readonly { section: string }[]).map((i) => i.section)).size <= 1,
      'one section a page',
    )
    .refine(fitsHomePage);

/** What a command would set: on or off, a percentage, or a charging current. */
export const WorkflowCommand = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('switch'), on: z.boolean() }),
  z.strictObject({ op: z.literal('level'), percent: z.number().min(0).max(100) }),
  z.strictObject({ op: z.literal('current'), amps: z.number().min(0).max(80) }),
  /** From 2.57: a climate selector told to heat or to cool. */
  z.strictObject({ op: z.literal('mode'), mode: z.enum(['heating', 'cooling']) }),
]);
export type WorkflowCommand = z.infer<typeof WorkflowCommand>;

/**
 * An output the setup would write, the operation it writes with, and what measures it (never the same value alone). Two
 * items writing one output are both listed, each with an `other_writer` issue that blocks the save.
 */
export const WorkflowWrite = z.strictObject({
  item: WorkflowItemRef,
  valueId: ValueId,
  op: z.enum(['switch', 'level', 'current', 'mode']),
  measuredBy: z.array(ValueId).min(1).max(4).refine(unique, 'each once'),
});
export type WorkflowWrite = z.infer<typeof WorkflowWrite>;

/**
 * What one step would do now, on simulated equipment: the item, the command, why (a word the apps' catalogs say), and
 * whether it is protective (frost, condensation, a hard limit, an interlock stop, a safety stop).
 */
export const WorkflowDryRunCommand = z.strictObject({
  item: WorkflowItemRef,
  valueId: ValueId,
  command: WorkflowCommand,
  reason: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  protective: z.boolean(),
});
export type WorkflowDryRunCommand = z.infer<typeof WorkflowDryRunCommand>;

/** How a section of the draft differs from the saved setup. */
const SectionChange = z.strictObject({
  section: z.string().regex(/^[a-z]{1,16}$/),
  added: Count,
  changed: Count,
  removed: Count,
});

/**
 * Why setup didn't do it; `revision` is the one now. Another route than the home network or the box's own Link
 * (`route`); the revision or the draft's version changed since (`stale`); no draft open, or it was thrown away
 * (`no_draft`); a section already full (`full`); an item the draft hasn't (`unknown_item`); a saved setup the box can't
 * read to start from (`unreadable`); a preview with blocking issues (`blocking`); a token past its time (`expired`), never
 * given to this owner or used (`unknown_confirm`), or a request id that saved another (`request_reused`); nothing saved
 * to switch on (`not_saved`); a saved setup whose digest isn't the one reviewed (`review_changed`); the box's checks fail
 * now (`invalid`); an undo not this owner's, past its time or used (`unknown_undo`); a setup switched on since the save
 * (`switched_on`); something saved since (`changed_since`).
 */
export const WORKFLOW_SETUP_REFUSALS = [
  'route',
  'stale',
  'no_draft',
  'full',
  'unknown_item',
  'unreadable',
  'blocking',
  'expired',
  'unknown_confirm',
  'request_reused',
  'not_saved',
  'review_changed',
  'invalid',
  'unknown_undo',
  'switched_on',
  'changed_since',
] as const;
export const WorkflowSetupRefusal = z.enum(WORKFLOW_SETUP_REFUSALS);
export type WorkflowSetupRefusal = z.infer<typeof WorkflowSetupRefusal>;

const Issues = z.array(WorkflowIssue).max(WORKFLOW_ISSUES_MAX);

export const WorkflowsSetupOutput = z.discriminatedUnion('status', [
  Draft,
  z.discriminatedUnion('kind', [
    itemsPage('climate', ClimateSetupItem),
    itemsPage('water', WaterSetupItem),
    itemsPage('charging', ChargingSetupItem),
  ]),
  /** The dry run. A token only without blocking issues; everything simulated. */
  z
    .strictObject({
      status: z.literal('preview'),
      kind: z.enum(['climate', 'water', 'charging']),
      revision: WorkflowRevision,
      draft: WorkflowDraftVersion,
      digest: WorkflowDigest,
      issues: Issues,
      issuesMore: Count,
      changes: z.array(SectionChange).max(12),
      writes: z.array(WorkflowWrite).max(WORKFLOW_PREVIEW_WRITES_MAX),
      writesMore: Count,
      dryRun: z.array(WorkflowDryRunCommand).max(WORKFLOW_DRY_RUN_MAX),
      dryRunMore: Count,
      live: WorkflowLive,
      confirm: SetupConfirm.nullable(),
      expires: Timestamp.nullable(),
    })
    .refine(
      (p) => (p.confirm === null) === (p.issues.some((i) => i.blocking) || p.issuesMore > 0),
      'a token exactly when nothing blocks',
    )
    .refine((p) => (p.confirm === null) === (p.expires === null), 'a token has a time')
    .refine(fitsHomePage),
  /** Saved, always switched off. `again`: this request saved before and nothing was saved now. */
  z.strictObject({
    status: z.literal('saved'),
    kind: z.enum(['climate', 'water', 'charging']),
    revision: WorkflowRevision,
    digest: WorkflowDigest,
    enabled: z.literal(false),
    again: z.boolean(),
    undo: WorkflowUndo,
    undoUntil: Timestamp,
  }),
  /** Switched on, rehearsing. `again`: it already was, at this digest. */
  z.strictObject({
    status: z.literal('enabled'),
    kind: z.enum(['climate', 'water', 'charging']),
    revision: WorkflowRevision,
    digest: WorkflowDigest,
    enabled: z.literal(true),
    again: z.boolean(),
    live: WorkflowLive,
  }),
  /** Put back: the setup before the save (`previous`), or none at all for a first setup. Switched off either way. */
  z.strictObject({
    status: z.literal('undone'),
    kind: z.enum(['climate', 'water', 'charging']),
    revision: WorkflowRevision,
    restored: z.enum(['previous', 'none']),
    enabled: z.literal(false),
  }),
  z.strictObject({ status: z.literal('discarded'), kind: z.enum(['climate', 'water', 'charging']) }),
  z.strictObject({
    status: z.literal('refused'),
    why: WorkflowSetupRefusal,
    revision: WorkflowRevision,
    /** For `invalid` and `blocking`: the first issues, by path and code. */
    issues: Issues,
  }),
]);
export type WorkflowsSetupOutput = z.infer<typeof WorkflowsSetupOutput>;
export type WorkflowPreview = Extract<WorkflowsSetupOutput, { status: 'preview' }>;

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

/** What a preview's token is bound to besides its owner and revision: the family, the draft's version and digest. */
export function workflowSaveBound(kind: WorkflowKind, draft: number, digest: string): string {
  return JSON.stringify([kind, draft, digest]);
}

/**
 * What the Home box does with a `save`, in this order, so a lost answer is safe to ask again and a token works once:
 * as `setupConfirmCheck` (the same request again `again`; another token with that request id `request_reused`; a
 * foreign, used or unknown token `unknown_confirm`; a late one `expired`; a changed revision `stale`), then a draft
 * changed since the preview, or whose digest is no longer the one previewed (`stale`). Only `save` saves anything,
 * switched off.
 */
export function workflowSaveCheck(
  input: { readonly confirm: SetupConfirm; readonly request: RequestId },
  box: Parameters<typeof setupConfirmCheck>[1] & {
    readonly pending:
      | (NonNullable<Parameters<typeof setupConfirmCheck>[1]['pending']> & { readonly bound: string })
      | null;
    /** The draft as the box holds it now, bound the same way; null when none is open. */
    readonly bound: string | null;
  },
):
  | { readonly do: 'save' }
  | { readonly do: 'again' }
  | { readonly do: 'refuse'; readonly why: 'request_reused' | 'unknown_confirm' | 'expired' | 'stale' } {
  const first = setupConfirmCheck(input, box);
  if (first.do !== 'apply') return first;
  return box.bound !== null && box.pending?.bound === box.bound
    ? { do: 'save' }
    : { do: 'refuse', why: 'stale' };
}

/**
 * What the Home box does with an `enable`, in this order: a revision changed since (`stale`); nothing saved
 * (`not_saved`); another digest saved than the one named (`review_changed`); already on at that digest (`again`,
 * nothing changes); the box's checks fail now (`invalid`); else it switches on, to rehearse.
 */
export function workflowEnableCheck(
  input: { readonly revision: number; readonly digest: string },
  box: {
    readonly revision: number;
    readonly saved: { readonly digest: string; readonly enabled: boolean } | null;
    readonly blockingIssues: number;
  },
):
  | { readonly do: 'enable' }
  | { readonly do: 'again' }
  | { readonly do: 'refuse'; readonly why: 'stale' | 'not_saved' | 'review_changed' | 'invalid' } {
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  if (box.saved === null) return { do: 'refuse', why: 'not_saved' };
  if (box.saved.digest !== input.digest) return { do: 'refuse', why: 'review_changed' };
  if (box.saved.enabled) return { do: 'again' };
  if (box.blockingIssues > 0) return { do: 'refuse', why: 'invalid' };
  return { do: 'enable' };
}

/**
 * What the Home box does with an `undo`: a ticket it doesn't hold, another person's, used or past its time
 * (`unknown_undo`); a revision changed since the save (`changed_since`) or since what the owner saw (`stale`); a setup
 * switched on since (`switched_on`); else it puts back what the save replaced, switched off, and sends nothing.
 */
export function workflowUndoCheck(
  input: { readonly revision: number; readonly undo: string },
  box: {
    readonly now: number;
    readonly revision: number;
    readonly person: string;
    readonly ticket: {
      readonly undo: string;
      readonly person: string;
      /** The revision the save made. */
      readonly revision: number;
      readonly until: number;
    } | null;
    readonly enabled: boolean;
  },
):
  | { readonly do: 'undo' }
  | { readonly do: 'refuse'; readonly why: 'unknown_undo' | 'changed_since' | 'stale' | 'switched_on' } {
  const t = box.ticket;
  if (t === null || t.undo !== input.undo || t.person !== box.person)
    return { do: 'refuse', why: 'unknown_undo' };
  if (!Number.isFinite(box.now) || box.now >= t.until) return { do: 'refuse', why: 'unknown_undo' };
  if (box.revision !== t.revision) return { do: 'refuse', why: 'changed_since' };
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  if (box.enabled) return { do: 'refuse', why: 'switched_on' };
  return { do: 'undo' };
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/** A preview an app keeps for one family on one Home box until the owner saves it. */
export interface HeldWorkflowPreview {
  readonly box: string;
  readonly kind: WorkflowKind;
  readonly draft: number;
  readonly digest: string;
  readonly confirm: string | null;
  readonly expires: string | null;
}

/**
 * The save to send for a held preview: only to the box that gave it, for the draft version and digest the owner sees,
 * while it holds; null otherwise (blocking issues, a later put, another box, past its time). After `stale`, `expired` or
 * `unknown_confirm` the owner previews again; nothing is sent again by itself.
 */
export function workflowSaveInput(
  held: HeldWorkflowPreview | null,
  to: { readonly box: string; readonly kind: WorkflowKind; readonly draft: number; readonly digest: string },
  now: number,
  request: string,
): {
  readonly kind: WorkflowKind;
  readonly action: 'save';
  readonly confirm: string;
  readonly request: string;
} | null {
  if (held === null || held.confirm === null || held.expires === null) return null;
  if (held.box !== to.box || held.kind !== to.kind || held.draft !== to.draft || held.digest !== to.digest)
    return null;
  if (!SetupConfirm.safeParse(held.confirm).success || !RequestId.safeParse(request).success) return null;
  if (!Number.isFinite(now) || !(now < Date.parse(held.expires))) return null;
  return { kind: to.kind, action: 'save', confirm: held.confirm, request };
}
