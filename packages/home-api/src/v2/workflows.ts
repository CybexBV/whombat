/**
 * Home API 2.33: Home workflows. Climate (multi-zone heating and cooling, frost and dew point protection, staged
 * ventilation, valve exercise), water (irrigation queues, pump timeouts, water safety) and charging (a car charger
 * within the limits an owner set, with payment requests kept apart), set up, rehearsed, reviewed, repaired and
 * controlled on the Home box itself, without Home Assistant, an assistant or the internet. This file holds the words the
 * calls share; each family's own items are in `workflows-climate.ts`, `workflows-water.ts` and
 * `workflows-charging.ts`, and the calls in `workflows-setup.ts`, `workflows-status.ts`, `workflows-controls.ts` and
 * `workflows-payments.ts`, gathered in `workflows-calls.ts`.
 *
 * - **Nothing live.** Every workflow acts on simulated equipment only: a commissioned workflow decides, keeps its state
 *   and records what it would have sent. No field, setting or call releases live effects: the contract has no word for
 *   it (`WorkflowLive` always lists what is outstanding). Releasing them is a reviewed change of the Home box's code
 *   after an independent safety review and physical validation, never an answer of this API.
 * - **No money moves.** A charging session's payment request is a record for the owner to settle outside Home or
 *   cancel (`workflows.payments`). No control reads it, no payment request sends a command, and no call pays.
 * - **The owner sets up.** Setup is the owner's alone, on the home network or the box's own Link, one typed item at a
 *   time into a draft the Home box holds, then a dry run (`preview`), a save that is always switched off with an undo,
 *   and switching on by the digest the owner reviewed. Nothing takes free JSON, an expression, a register, an address,
 *   a secret or a payload: each field is typed and bounded as the Home box's own setup is.
 * - **Narrow controls.** Admins hold, override, queue and clear by role, as the Home box's workflows allow them; a member
 *   only stops watering, and otherwise only what the owner granted them by name, for one item, for a while
 *   (`workflows.grants`). Every change names the revision it saw; the Home box takes the asker from the session,
 *   never from the input, and refuses linked Whombat screens and assistants.
 */
import { z } from 'zod';
import { Count, Timestamp } from '../common.js';
import type { HomeRole } from './people.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings Home workflows. */
export const HOME_WORKFLOWS_MINOR = 33;

export const WORKFLOW_KINDS = ['climate', 'water', 'charging'] as const;
export const WorkflowKind = z.enum(WORKFLOW_KINDS);
export type WorkflowKind = z.infer<typeof WorkflowKind>;

export const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

/* Ids ------------------------------------------------------------------------------------------------------------ */

/**
 * The owner's own ids for a workflow's items: short, lower case, unambiguous, as the Home box keeps them in incident
 * keys. Climate allows an underscore; water and charging don't.
 */
export const ClimateItemId = z.string().regex(/^[a-z][a-z0-9_-]{0,23}$/);
export type ClimateItemId = z.infer<typeof ClimateItemId>;
export const WaterItemId = z.string().regex(/^[a-z][a-z0-9-]{0,23}$/);
export type WaterItemId = z.infer<typeof WaterItemId>;
export const ChargingItemId = WaterItemId;
export type ChargingItemId = z.infer<typeof ChargingItemId>;
/** Any of them, as an answer names it. */
export const WorkflowItemId = ClimateItemId;
export type WorkflowItemId = z.infer<typeof WorkflowItemId>;

/** A family's setup, controls and grants as they stand; every change makes a new one. */
export const WorkflowRevision = z.int().min(1).max(1_000_000_000);
export type WorkflowRevision = z.infer<typeof WorkflowRevision>;
/** The Home box's digest of a whole setup, the one the owner reviews and switches on. */
export const WorkflowDigest = z.string().regex(/^[a-f0-9]{32}(?:[a-f0-9]{32})?$/);
export type WorkflowDigest = z.infer<typeof WorkflowDigest>;

/** A temperature an owner sets, in °C, and seconds of something, within a day. */
export const Celsius = z.number().min(-50).max(100);
export const Seconds0 = z.int().min(0).max(86_400);

/* What an answer points at --------------------------------------------------------------------------------------- */

/** The kinds of item a workflow has: climate's, water's and charging's, and the whole system. */
export const WORKFLOW_ITEM_KINDS = [
  'equipment',
  'circuit',
  'zone',
  'ventilation',
  'exercise',
  'supply',
  'pump',
  'program',
  'charger',
  'interlock',
  'system',
] as const;
export const WorkflowItemKind = z.enum(WORKFLOW_ITEM_KINDS);
export type WorkflowItemKind = z.infer<typeof WorkflowItemKind>;

/** One item of a workflow: its kind and the owner's id; the whole system, ventilation and the exercise have none. */
export const WorkflowItemRef = z
  .strictObject({ item: WorkflowItemKind, id: WorkflowItemId.nullable() })
  .refine(
    (r) => (r.id === null) === (r.item === 'system' || r.item === 'ventilation' || r.item === 'exercise'),
    'an id for each item that has one',
  );
export type WorkflowItemRef = z.infer<typeof WorkflowItemRef>;

/**
 * Where in a setup something is: the Home box's own path of the field (`zones[1].heating.frostC`). It names fields and
 * ids, never a value.
 */
export const WorkflowPath = z.string().regex(/^[A-Za-z$][A-Za-z0-9_.$[\]-]{0,159}$/);
export type WorkflowPath = z.infer<typeof WorkflowPath>;

/* Live effects ---------------------------------------------------------------------------------------------------- */

/**
 * Why live effects aren't released: the Home box's code lists both until an independent safety review and physical
 * validation are recorded in a reviewed change. While it lists either, `effects` is `simulated`. From 2.57 the words can
 * also say that nothing is outstanding and, on such a box whose owner went live (`workflows.live`), that the equipment is
 * `real`. An asker below 2.57 (climate) or 2.58 (water) can't read that and hears `unsupported_version` instead
 * (`workflowsReleasedRefusal`), never a wrong `simulated`.
 */
export const WORKFLOW_LIVE_OUTSTANDING = ['independent_safety_review', 'physical_validation'] as const;
export const WorkflowLive = z
  .strictObject({
    effects: z.enum(['simulated', 'real']),
    outstanding: z
      .array(z.enum(WORKFLOW_LIVE_OUTSTANDING))
      .max(WORKFLOW_LIVE_OUTSTANDING.length)
      .refine(unique, 'each once'),
  })
  .refine((l) => l.effects === 'simulated' || l.outstanding.length === 0, 'real only when released');
export type WorkflowLive = z.infer<typeof WorkflowLive>;

/* How a setup stands ---------------------------------------------------------------------------------------------- */

/**
 * A family's setup on the Home box: never set up (`none`); saved, switched off (`off`); switched on and rehearsing on
 * simulated equipment (`on`); switched on but the box's own checks found an issue, so it sends nothing at all
 * (`invalid`); a saved record the box can't read, so nothing runs (`unreadable`).
 */
export const WORKFLOW_SETUP_STATES = ['none', 'off', 'on', 'invalid', 'unreadable'] as const;
export const WorkflowSetupState = z.enum(WORKFLOW_SETUP_STATES);
export type WorkflowSetupState = z.infer<typeof WorkflowSetupState>;

/**
 * What the Home box found wrong with a setup, by fixed codes for the apps to say in their own words. The box's own
 * texts never come: a field out of its bounds or a broken cross-check (`invalid`); an id twice (`duplicate`); an item
 * that names one the setup doesn't have (`unknown_ref`); a device or value not on the box (`device_missing`,
 * `value_missing`); a value Home may not write, or writes otherwise (`not_writable`); a reading of the wrong kind or
 * unit (`wrong_reading`); no equipment profile, or one that doesn't declare the word or write (`no_profile`); a profile
 * that refuses it for good (`profile_refused`) or for now, until a reading or firmware is seen (`not_ready`); another
 * writer of the same output, a rule, the Energy Manager or another item (`other_writer`); feedback that is only the
 * command's echo (`feedback_not_independent`); a water zone nothing measures (`no_measured_feedback`); past a hard limit
 * or another item's limit (`over_limit`); a time zone the box doesn't know (`bad_time_zone`); an interlock that names
 * nothing (`empty_scope`).
 */
export const WORKFLOW_ISSUE_CODES = [
  'invalid',
  'duplicate',
  'unknown_ref',
  'device_missing',
  'value_missing',
  'not_writable',
  'wrong_reading',
  'no_profile',
  'profile_refused',
  'not_ready',
  'other_writer',
  'feedback_not_independent',
  'no_measured_feedback',
  'over_limit',
  'bad_time_zone',
  'empty_scope',
  // From 2.57: a circuit that changes over without a reading that proves it, and a source without its own protection.
  'mode_unproven',
  'no_own_protection',
] as const;
export const WorkflowIssueCode = z.enum(WORKFLOW_ISSUE_CODES);
export type WorkflowIssueCode = z.infer<typeof WorkflowIssueCode>;

/** One issue: where, what, and whether it stops a save (a warning that may clear by itself doesn't). */
export const WorkflowIssue = z.strictObject({
  path: WorkflowPath,
  code: WorkflowIssueCode,
  blocking: z.boolean(),
});
export type WorkflowIssue = z.infer<typeof WorkflowIssue>;
/** The most issues one answer lists, as the Home box's checks stop at; the rest are counted. */
export const WORKFLOW_ISSUES_MAX = 64;

const ISSUE_OF: Readonly<Record<string, WorkflowIssueCode>> = {
  invalid: 'invalid',
  unknown_key: 'invalid',
  duplicate: 'duplicate',
  duplicate_id: 'duplicate',
  unknown_supply: 'unknown_ref',
  unknown_zone: 'unknown_ref',
  unknown_charger: 'unknown_ref',
  unknown_device: 'device_missing',
  device_missing: 'device_missing',
  unknown_value: 'value_missing',
  value_missing: 'value_missing',
  feedback_missing: 'value_missing',
  not_writable: 'not_writable',
  read_only_output: 'not_writable',
  wrong_target_kind: 'not_writable',
  wrong_target: 'not_writable',
  wrong_reading: 'wrong_reading',
  no_equipment_profile: 'no_profile',
  undeclared_word: 'no_profile',
  undeclared_write: 'no_profile',
  unregistered_write_target: 'no_profile',
  equipment_refused: 'profile_refused',
  catalogue_refused: 'profile_refused',
  out_of_profile_bounds: 'profile_refused',
  out_of_hardware_bounds: 'profile_refused',
  arbitrary_register_write: 'profile_refused',
  writes_disabled_by_default: 'profile_refused',
  equipment_not_ready: 'not_ready',
  other_writer: 'other_writer',
  conflicting_writer: 'other_writer',
  shared_output: 'other_writer',
  writer_unconfirmed: 'other_writer',
  feedback_not_independent: 'feedback_not_independent',
  no_measured_feedback: 'no_measured_feedback',
  over_hard_limit: 'over_limit',
  over_zone_limit: 'over_limit',
  over_daily_limit: 'over_limit',
  over_pump_limit: 'over_limit',
  bad_time_zone: 'bad_time_zone',
  empty_scope: 'empty_scope',
  mode_unproven: 'mode_unproven',
  no_own_protection: 'no_own_protection',
};

/**
 * The code an app hears for a code the Home box's climate, water or charging checks gave. Anything else is `invalid`
 * and never says more: a box's own text, a value or a refusal of the live path never reaches an app.
 */
export function workflowIssueCode(code: string): WorkflowIssueCode {
  return Object.hasOwn(ISSUE_OF, code) ? (ISSUE_OF[code] as WorkflowIssueCode) : 'invalid';
}

/* Gaps and repairs ------------------------------------------------------------------------------------------------ */

/**
 * What stands between a family and doing its work now, each with the smallest repair and who can make it. Nothing set
 * up (`not_set_up`); saved, still off (`switched_off`); the box's checks stopped it (`box_check`, with the path); the
 * equipment's profile or operation changed since it was approved (`terms_changed`); an input feed it reads isn't granted
 * to it (`input_not_granted`) or isn't fresh (`input_stale`); a fault latched until a person looks (`fault_latched`); an
 * output whose feedback was lost (`feedback_lost`); a person took a charger over (`yielded`); live effects
 * (`live_blocked`), always there.
 */
export const WORKFLOW_GAPS = [
  'not_set_up',
  'switched_off',
  'box_check',
  'terms_changed',
  'input_not_granted',
  'input_stale',
  'fault_latched',
  'feedback_lost',
  'yielded',
  'live_blocked',
] as const;
export const WorkflowGapCode = z.enum(WORKFLOW_GAPS);
export type WorkflowGapCode = z.infer<typeof WorkflowGapCode>;

/**
 * The smallest repair: set up, switch on, edit the setup at the path, commission again, grant the input feed to this
 * family at the box's console (`grant_input`), check the sensor or its feed (`check_input`), look at the equipment and
 * clear the fault (`clear_fault`), hand the charger back (`resume`), or a reviewed code change nobody makes in an app
 * (`code_release`).
 */
export const WORKFLOW_REPAIRS = [
  'set_up',
  'switch_on',
  'edit_setup',
  'commission_again',
  'grant_input',
  'check_input',
  'clear_fault',
  'resume',
  'code_release',
] as const;
export const WorkflowRepair = z.enum(WORKFLOW_REPAIRS);
export type WorkflowRepair = z.infer<typeof WorkflowRepair>;

/** Who makes a repair: the owner, an admin (or the owner), the box's operator at its console, or nobody here. */
export const WorkflowRepairBy = z.enum(['owner', 'admin', 'operator', 'nobody']);
export type WorkflowRepairBy = z.infer<typeof WorkflowRepairBy>;

/** Each gap's repair and who makes it: fixed, so every app shows the same repair to the same people. */
export const WORKFLOW_GAP_REPAIR = {
  not_set_up: { repair: 'set_up', by: 'owner' },
  switched_off: { repair: 'switch_on', by: 'owner' },
  box_check: { repair: 'edit_setup', by: 'owner' },
  terms_changed: { repair: 'commission_again', by: 'owner' },
  input_not_granted: { repair: 'grant_input', by: 'operator' },
  input_stale: { repair: 'check_input', by: 'admin' },
  fault_latched: { repair: 'clear_fault', by: 'admin' },
  feedback_lost: { repair: 'clear_fault', by: 'admin' },
  yielded: { repair: 'resume', by: 'admin' },
  live_blocked: { repair: 'code_release', by: 'nobody' },
} as const satisfies Record<WorkflowGapCode, { repair: WorkflowRepair; by: WorkflowRepairBy }>;

export const WorkflowGap = z
  .strictObject({
    gap: WorkflowGapCode,
    item: WorkflowItemRef.nullable(),
    path: WorkflowPath.nullable(),
    repair: WorkflowRepair,
    by: WorkflowRepairBy,
  })
  .refine(
    (g) => WORKFLOW_GAP_REPAIR[g.gap].repair === g.repair && WORKFLOW_GAP_REPAIR[g.gap].by === g.by,
    'the gap’s own repair',
  )
  .refine((g) => g.gap !== 'box_check' || g.path !== null, 'a box check names its path');
export type WorkflowGap = z.infer<typeof WorkflowGap>;

/** A gap with its fixed repair. */
export function workflowGap(
  gap: WorkflowGapCode,
  item: WorkflowItemRef | null = null,
  path: string | null = null,
): WorkflowGap {
  return { gap, item, path, ...WORKFLOW_GAP_REPAIR[gap] };
}

/** Whether `role` makes a repair a gap names: the operator's and nobody's are made by no one in an app. */
export function workflowRepairMine(gap: WorkflowGap, role: HomeRole): boolean {
  if (gap.by === 'owner') return role === 'owner';
  if (gap.by === 'admin') return role === 'owner' || role === 'admin';
  return false;
}

/* Inputs: freshness and the feeds granted ------------------------------------------------------------------------- */

/**
 * How an input a workflow reads stands now: usable (`fresh`), too old (`stale`), never seen or gone (`missing`),
 * stamped ahead of the box's clock (`future`), of another kind or unit (`wrong_kind`), disagreeing with another input
 * of the same thing (`contradictory`), or a feed not granted to this family (`not_granted`). Anything but `fresh` blocks
 * starts that depend on it, and an interlock's input that isn't fresh counts as active.
 */
export const WORKFLOW_FRESHNESS = [
  'fresh',
  'stale',
  'missing',
  'future',
  'wrong_kind',
  'contradictory',
  'not_granted',
] as const;
export const WorkflowFreshness = z.enum(WORKFLOW_FRESHNESS);
export type WorkflowFreshness = z.infer<typeof WorkflowFreshness>;

/**
 * A feed an operator provisioned at the box's console (weather for climate and water, a tariff for charging) and
 * whether it is granted to this family: a weather grant to climate gives water nothing, and the other way round.
 * `needed` says whether the saved setup reads it; `sources` how many granted sources there are.
 */
export const WorkflowFeedGrant = z
  .strictObject({
    feed: z.enum(['weather', 'tariff']),
    needed: z.boolean(),
    granted: z.boolean(),
    sources: Count,
    freshness: WorkflowFreshness,
    at: Timestamp.nullable(),
  })
  .refine((g) => g.granted === g.sources > 0, 'granted by a source')
  .refine((g) => g.granted || g.freshness === 'not_granted', 'an ungranted feed is never read');
export type WorkflowFeedGrant = z.infer<typeof WorkflowFeedGrant>;

/** The feeds each family may read. */
export const WORKFLOW_FEEDS = {
  climate: ['weather'],
  water: ['weather'],
  charging: ['tariff'],
} as const satisfies Record<WorkflowKind, readonly ('weather' | 'tariff')[]>;

/* Routes and askers ----------------------------------------------------------------------------------------------- */

/** The routes of a family's local work: the home network and the box's own Link, never through a Whombat's relay. */
export const WORKFLOW_LOCAL_ROUTES = ['home_network', 'own_link'] as const satisfies readonly HomeRoute[];
export function workflowLocalRoute(route: HomeRoute): boolean {
  return (WORKFLOW_LOCAL_ROUTES as readonly HomeRoute[]).includes(route);
}

/** Who asks, as an app knows it: their role on the Home box, the route of the session and whether it is connected. */
export interface WorkflowAsker {
  readonly role: HomeRole;
  readonly route: HomeRoute;
  readonly connected: boolean;
}
