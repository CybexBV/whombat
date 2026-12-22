/**
 * Home API 2.33: controlling Home workflows (`workflows.control`) and the owner's narrow grants of controls to members
 * (`workflows.grants`).
 *
 * - **Controls as the workflows allow them.** Climate: an override of one piece of equipment for up to a day, and
 *   switching climate off. Water: a run of one zone within its limits, a hold of a zone, a supply or the system for up
 *   to a week and its release, stopping everything, clearing a fault after looking at the equipment, and switching
 *   water off. Charging: a pause or `charge_now` of one charger for up to a day (no override lifts a hard limit, an
 *   interlock or a supply limit), handing a charger back after a person took it over, and switching charging off. No
 *   control lifts an interlock, a hard limit or the live block, names a command, or touches a payment request.
 * - **Who.** The least role is the workflows' own: admins hold, override, queue and clear; switching water or charging
 *   off is the owner's, climate's an admin's; anyone may stop all watering, by any route of their own session, since
 *   stopping is the safe way. A member may override, run, hold or pause only the one item an owner granted them, for
 *   those operations, while the grant lasts and their role is the one it was given for. Every other control comes on the
 *   home network or the box's own Link.
 * - **Exactly once.** Each control names a request id and, except stopping, the revision it saw; the Home box takes the
 *   asker from the session. The same request from the same person again is answered as the first time and does
 *   nothing; another control with that id is `request_reused`. Nothing is retried by itself.
 * - **Grants.** The owner gives one member one item's operations for 1 to 90 days, at the revision seen. The box
 *   records the member's role from its own people list, never the input; a role change voids it, and leaving removes it.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Name, Timestamp } from '../common.js';
import { RequestId } from '../control.js';
import { HomeRole, PersonId } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';
import {
  ChargingItemId,
  ClimateItemId,
  unique,
  WaterItemId,
  WorkflowItemId,
  WorkflowKind,
  WorkflowRevision,
  workflowLocalRoute,
} from './workflows.js';
import { CHARGING_SETUP_LIMITS } from './workflows-charging.js';
import { CLIMATE_SETUP_LIMITS } from './workflows-climate.js';
import { WATER_SETUP_LIMITS, WaterFaultId, WaterRunId, WaterScope } from './workflows-water.js';

/* The controls ---------------------------------------------------------------------------------------------------- */

const changed = { revision: WorkflowRevision, request: RequestId };
const Minutes = (max: number) => z.int().min(1).max(max);

export const WorkflowsControlInput = z.discriminatedUnion('action', [
  /** Hold one piece of equipment as a person set it, for `minutes`; null hands it back. Protections still act. */
  z.strictObject({
    action: z.literal('climate.override'),
    ...changed,
    equipment: ClimateItemId,
    minutes: Minutes(CLIMATE_SETUP_LIMITS.overrideMaxS / 60).nullable(),
  }),
  /**
   * From 2.57. Choose what a circuit that changes over does, for `hours` or until somebody changes it (null); `want`
   * null hands it back. The changeover's own order, waits and protections stay.
   */
  z.strictObject({
    action: z.literal('climate.changeover'),
    ...changed,
    circuit: ClimateItemId,
    want: z.enum(['heating', 'cooling']).nullable(),
    hours: z.int().min(1).max(4_320).nullable(),
  }),
  /**
   * From 2.57. Set a zone warmer or cooler for a while; both null ends it. No revision: as on a thermostat, the last
   * person wins. A zone whose thermostat sets it is set there (`set_elsewhere`).
   */
  z
    .strictObject({
      action: z.literal('climate.target'),
      request: RequestId,
      zone: ClimateItemId,
      heatC: z
        .number()
        .min(CLIMATE_SETUP_LIMITS.comfortC.min)
        .max(CLIMATE_SETUP_LIMITS.comfortC.max)
        .nullable(),
      coolC: z
        .number()
        .min(CLIMATE_SETUP_LIMITS.comfortC.min)
        .max(CLIMATE_SETUP_LIMITS.comfortC.max)
        .nullable(),
      minutes: z.int().min(15).max(1_440).nullable(),
    })
    .refine((t) => (t.heatC === null && t.coolC === null) === (t.minutes === null), 'a time for a setting'),
  /** Switch climate off: nothing more is sent, and equipment stays where it is, under its own protection. */
  z.strictObject({ action: z.literal('climate.switch_off'), ...changed }),
  /** Queue one run of a zone, within its run and daily limits. Rain doesn't stop it; frost, interlocks and limits do. */
  z.strictObject({
    action: z.literal('water.run'),
    ...changed,
    zone: WaterItemId,
    seconds: z.int().min(WATER_SETUP_LIMITS.zoneRunS.min).max(WATER_SETUP_LIMITS.zoneRunS.max),
  }),
  /** Hold watering off in a zone, a supply or the whole system: what runs there stops, measured. */
  z.strictObject({
    action: z.literal('water.hold'),
    ...changed,
    scope: WaterScope,
    minutes: Minutes(WATER_SETUP_LIMITS.holdMaxS / 60),
  }),
  z.strictObject({ action: z.literal('water.release'), ...changed, scope: WaterScope }),
  /** Stop every run, measured, and drop the queue. No revision: stopping is never stale. */
  z.strictObject({ action: z.literal('water.stop_all'), request: RequestId }),
  /** Clear a fault after looking at the equipment. */
  z.strictObject({ action: z.literal('water.clear_fault'), ...changed, fault: WaterFaultId }),
  /** Switch water off: what runs stops, measured, and the queue is dropped. */
  z.strictObject({ action: z.literal('water.switch_off'), ...changed }),
  /** Pause one charger, or let it charge whatever the tariff, for `minutes`; null ends it. */
  z.strictObject({
    action: z.literal('charging.override'),
    ...changed,
    charger: ChargingItemId,
    override: z
      .strictObject({
        kind: z.enum(['pause', 'charge_now']),
        minutes: Minutes(CHARGING_SETUP_LIMITS.overrideMinutes.max),
      })
      .nullable(),
  }),
  /** Hand a charger a person took over back to its workflow, which then adopts or settles its session. */
  z.strictObject({ action: z.literal('charging.resume'), ...changed, charger: ChargingItemId }),
  z.strictObject({ action: z.literal('charging.switch_off'), ...changed }),
]);
export type WorkflowsControlInput = z.infer<typeof WorkflowsControlInput>;
export type WorkflowControlAction = WorkflowsControlInput['action'];

export const WORKFLOW_CONTROL_ACTIONS = [
  'climate.override',
  'climate.switch_off',
  'climate.changeover',
  'climate.target',
  'water.run',
  'water.hold',
  'water.release',
  'water.stop_all',
  'water.clear_fault',
  'water.switch_off',
  'charging.override',
  'charging.resume',
  'charging.switch_off',
] as const satisfies readonly WorkflowControlAction[];

/** The minor that brought a control, for those younger than the calls: an app offers a box nothing it doesn't know. */
export const WORKFLOW_CONTROL_SINCE: Readonly<Partial<Record<WorkflowControlAction, number>>> = {
  'climate.changeover': 57,
  'climate.target': 57,
};

/** The operations an owner may grant a member, per family: each for one item. */
export const WORKFLOW_GRANT_OPS = {
  climate: ['override'],
  water: ['run', 'hold'],
  charging: ['pause', 'charge_now'],
} as const satisfies Record<WorkflowKind, readonly string[]>;
export const WorkflowGrantOp = z.enum(['override', 'run', 'hold', 'pause', 'charge_now']);
export type WorkflowGrantOp = z.infer<typeof WorkflowGrantOp>;

/** The family of a control. */
export function workflowControlKind(action: WorkflowControlAction): WorkflowKind {
  return action.slice(0, action.indexOf('.')) as WorkflowKind;
}

/** What a member's grant must open for a control: one item, and any of these operations. */
export interface WorkflowGrantWant {
  readonly kind: WorkflowKind;
  readonly item: string;
  readonly ops: readonly WorkflowGrantOp[];
}

/**
 * What a member's grant must open for this control, or null when no grant opens it (the control needs its role). A
 * hold of a supply or the whole system is never a member's; ending a charger's pause or `charge_now` takes either.
 */
export function workflowGrantNeeded(input: WorkflowsControlInput): WorkflowGrantWant | null {
  switch (input.action) {
    case 'climate.override':
      return { kind: 'climate', item: input.equipment, ops: ['override'] };
    case 'water.run':
      return { kind: 'water', item: input.zone, ops: ['run'] };
    case 'water.hold':
      return input.scope.kind === 'zone' ? { kind: 'water', item: input.scope.id, ops: ['hold'] } : null;
    case 'charging.override':
      return {
        kind: 'charging',
        item: input.charger,
        ops: input.override === null ? ['pause', 'charge_now'] : [input.override.kind],
      };
    default:
      return null;
  }
}

/**
 * The least role for each control without a grant, as the workflows themselves check it: stopping all watering is
 * anyone's, switching water or charging off the owner's, the rest an admin's.
 */
export const WORKFLOW_CONTROL_NEED: Readonly<Record<WorkflowControlAction, HomeRole>> = {
  'climate.override': 'admin',
  'climate.switch_off': 'admin',
  'climate.changeover': 'admin',
  'climate.target': 'member',
  'water.run': 'admin',
  'water.hold': 'admin',
  'water.release': 'admin',
  'water.stop_all': 'member',
  'water.clear_fault': 'admin',
  'water.switch_off': 'owner',
  'charging.override': 'admin',
  'charging.resume': 'admin',
  'charging.switch_off': 'owner',
};

/**
 * The least role `askerRefusal` checks: a member for what a grant may open (the Home box then checks the grant), else
 * the control's own. An input that isn't a control needs the owner.
 */
export function workflowsControlNeed(input: unknown): HomeRole {
  const read = WorkflowsControlInput.safeParse(input);
  if (!read.success) return 'owner';
  return workflowGrantNeeded(read.data) !== null ? 'member' : WORKFLOW_CONTROL_NEED[read.data.action];
}

/** Whether a control may come by `route`: stopping all watering by any route of the person's session, the rest local. */
export function workflowControlRouteAllowed(action: WorkflowControlAction, route: HomeRoute): boolean {
  return action === 'water.stop_all' || action === 'climate.target' || workflowLocalRoute(route);
}

/**
 * Why a control did nothing; `revision` is the one now. By the asker: a route it may not come by (`route`); a member
 * without a grant that opens this item and operation now (`no_grant`). By the setup: nothing set up (`not_set_up`); it
 * is off, so nothing queues (`off`); an item it hasn't (`unknown_item`). By the request: a revision changed since
 * (`stale`); a request id used for another control (`request_reused`); a time out of bounds or already past
 * (`invalid_time`). By the workflow: more than the zone's run or day allows (`over_limit`); that zone queued already
 * (`already_queued`); the queue full (`queue_full`); the zone latched by a fault (`fault`); a charger nobody took over
 * (`not_yielded`).
 */
export const WORKFLOW_CONTROL_REFUSALS = [
  'route',
  'no_grant',
  'not_set_up',
  'off',
  'unknown_item',
  'stale',
  'request_reused',
  'invalid_time',
  'over_limit',
  'already_queued',
  'queue_full',
  'fault',
  'not_yielded',
  // From 2.57: the source or a wall switch decides this circuit's mode; the room's own thermostat sets this zone.
  'decided_elsewhere',
  'set_elsewhere',
] as const;
export const WorkflowControlRefusal = z.enum(WORKFLOW_CONTROL_REFUSALS);
export type WorkflowControlRefusal = z.infer<typeof WorkflowControlRefusal>;

export const WorkflowsControlOutput = z.discriminatedUnion('status', [
  /**
   * Done (`again`: this request did it before and nothing was done now). `entry` is a queued run's; `until` when the
   * override, hold or pause ends. What it does to equipment is simulated, as every workflow's.
   */
  z.strictObject({
    status: z.literal('done'),
    action: z.enum(WORKFLOW_CONTROL_ACTIONS),
    request: RequestId,
    again: z.boolean(),
    revision: WorkflowRevision,
    at: Timestamp,
    entry: WaterRunId.nullable(),
    until: Timestamp.nullable(),
  }),
  z.strictObject({ status: z.literal('refused'), why: WorkflowControlRefusal, revision: WorkflowRevision }),
]);
export type WorkflowsControlOutput = z.infer<typeof WorkflowsControlOutput>;

const CONTROL_WHY: Readonly<Record<string, WorkflowControlRefusal>> = {
  owners_or_admins_only: 'no_grant',
  not_allowed: 'no_grant',
  no_system: 'not_set_up',
  not_commissioned: 'not_set_up',
  off: 'off',
  unknown_zone: 'unknown_item',
  unknown_supply: 'unknown_item',
  unknown_fault: 'unknown_item',
  unknown_equipment: 'unknown_item',
  unknown_charger: 'unknown_item',
  over_limit: 'over_limit',
  already_queued: 'already_queued',
  queue_full: 'queue_full',
  fault: 'fault',
  invalid_time: 'invalid_time',
  invalid: 'invalid_time',
  not_yielded: 'not_yielded',
  decided_elsewhere: 'decided_elsewhere',
  set_elsewhere: 'set_elsewhere',
  unknown_circuit: 'unknown_item',
};

/**
 * The refusal an app hears for what the Home box's climate, water or charging runtime answered a control. A role
 * refusal there means the asker's grant didn't hold (the role is checked before), and anything it doesn't name is
 * `stale`: nothing was done, and the person reads again.
 */
export function workflowControlRefusal(code: string): WorkflowControlRefusal {
  return Object.hasOwn(CONTROL_WHY, code) ? (CONTROL_WHY[code] as WorkflowControlRefusal) : 'stale';
}

/**
 * What the Home box does with a control's request id before anything else: the same control from the same person
 * again is answered as the first time (`again`); anything else with that id is `request_reused`; a new id goes on.
 */
export function workflowRequestCheck(
  input: { readonly request: string; readonly bound: string },
  box: {
    readonly person: string;
    readonly earlier: { readonly person: string; readonly bound: string } | null;
  },
):
  | { readonly do: 'go' }
  | { readonly do: 'again' }
  | { readonly do: 'refuse'; readonly why: 'request_reused' } {
  if (box.earlier === null) return { do: 'go' };
  return box.earlier.person === box.person && box.earlier.bound === input.bound
    ? { do: 'again' }
    : { do: 'refuse', why: 'request_reused' };
}

/** JSON with every object's keys in order, so the same control binds the same way however it was written. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

/** What a control's request id is bound to: the control itself, without its request id. */
export function workflowControlBound(input: WorkflowsControlInput): string {
  const { request: _request, ...rest } = input;
  return canonical(rest);
}

/* Grants ---------------------------------------------------------------------------------------------------------- */

export const WorkflowGrantId = z.string().regex(/^wg_[a-z2-7]{16}$/);
export type WorkflowGrantId = z.infer<typeof WorkflowGrantId>;
/** The longest grant, the most grants a Home box keeps, and the most one page lists. */
export const WORKFLOW_GRANT_MAX_DAYS = 90;
export const WORKFLOW_GRANTS_MAX = 128;
export const WORKFLOW_GRANTS_PAGE_MAX = 64;
const DAY_MS = 86_400_000;

const opsOf = (kind: WorkflowKind, ops: readonly string[]) =>
  ops.every((o) => (WORKFLOW_GRANT_OPS[kind] as readonly string[]).includes(o));
const Ops = z.array(WorkflowGrantOp).min(1).max(2).refine(unique, 'each once');
const itemOf = (kind: WorkflowKind, item: string) =>
  (kind === 'climate' ? ClimateItemId : WaterItemId).safeParse(item).success;

/**
 * One grant: which member (their id and name now), the role they had when it was given and have now, which family and
 * item, which operations, from when until when. It opens a control only while both roles are `member` and it hasn't
 * ended (`workflowGrantOpens`). Who gave it is never shown.
 */
export const WorkflowGrantRow = z
  .strictObject({
    grant: WorkflowGrantId,
    person: PersonId,
    name: Name,
    role: HomeRole,
    roleNow: HomeRole,
    kind: WorkflowKind,
    item: WorkflowItemId,
    ops: Ops,
    from: Timestamp,
    until: Timestamp,
  })
  .refine((g) => g.role === 'member', 'given to a member')
  .refine((g) => opsOf(g.kind, g.ops), 'operations of its family')
  .refine((g) => itemOf(g.kind, g.item), 'an item of its family')
  .refine((g) => Date.parse(g.from) < Date.parse(g.until), 'it ends after it starts')
  .refine(
    (g) => Date.parse(g.until) - Date.parse(g.from) <= WORKFLOW_GRANT_MAX_DAYS * DAY_MS,
    'at most 90 days',
  );
export type WorkflowGrantRow = z.infer<typeof WorkflowGrantRow>;

/** Whether `grant` opens what a control wants now: still a member, as when given, and not ended. */
export function workflowGrantOpens(grant: WorkflowGrantRow, want: WorkflowGrantWant, now: number): boolean {
  return (
    grant.role === 'member' &&
    grant.roleNow === 'member' &&
    grant.kind === want.kind &&
    grant.item === want.item &&
    want.ops.some((op) => (grant.ops as readonly string[]).includes(op)) &&
    Number.isFinite(now) &&
    Date.parse(grant.from) <= now &&
    now < Date.parse(grant.until)
  );
}

export const WorkflowsGrantsInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), after: Cursor.optional() }),
  /**
   * Give a member one item's operations for `days` from now, replacing their grant for that item. No role in it: the
   * Home box records the member's role from its people list.
   */
  z
    .strictObject({
      action: z.literal('set'),
      revision: WorkflowRevision,
      person: PersonId,
      kind: WorkflowKind,
      item: WorkflowItemId,
      ops: Ops,
      days: z.int().min(1).max(WORKFLOW_GRANT_MAX_DAYS),
    })
    .refine((g) => opsOf(g.kind, g.ops), 'operations of its family')
    .refine((g) => itemOf(g.kind, g.item), 'an item of its family'),
  /** End a grant now. */
  z.strictObject({ action: z.literal('revoke'), revision: WorkflowRevision, grant: WorkflowGrantId }),
]);
export type WorkflowsGrantsInput = z.infer<typeof WorkflowsGrantsInput>;

/**
 * Why the owner's change didn't happen; `revision` is the one now: another route than the home network or the box's own
 * Link (`route`); a change since the revision named (`stale`); nobody with that id (`unknown_person`); somebody who
 * isn't a member, since owners and admins have these controls by role (`not_member`); an item the saved setup hasn't
 * (`unknown_item`); already `WORKFLOW_GRANTS_MAX` grants (`too_many`); a grant that ended, was revoked or never was
 * (`unknown_grant`).
 */
export const WORKFLOW_GRANT_REFUSALS = [
  'route',
  'stale',
  'unknown_person',
  'not_member',
  'unknown_item',
  'too_many',
  'unknown_grant',
] as const;
export const WorkflowGrantRefusal = z.enum(WORKFLOW_GRANT_REFUSALS);

export const WorkflowsGrantsOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('grants'),
      revision: WorkflowRevision,
      grants: z.array(WorkflowGrantRow).max(WORKFLOW_GRANTS_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine((o) => unique(o.grants.map((g) => g.grant)), 'each grant once')
    .refine(
      (o) => unique(o.grants.map((g) => `${g.person}/${g.kind}/${g.item}`)),
      'one grant per member and item',
    )
    .refine(fitsHomePage),
  z
    .strictObject({ status: z.literal('granted'), revision: WorkflowRevision, grant: WorkflowGrantRow })
    .refine((g) => g.grant.roleNow === 'member', 'given for the role they have'),
  z.strictObject({ status: z.literal('revoked'), revision: WorkflowRevision }),
  z.strictObject({ status: z.literal('refused'), why: WorkflowGrantRefusal, revision: WorkflowRevision }),
]);
export type WorkflowsGrantsOutput = z.infer<typeof WorkflowsGrantsOutput>;
