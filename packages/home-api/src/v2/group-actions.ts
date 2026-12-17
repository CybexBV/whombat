/**
 * Home API 2.29: group actions (`groups.actions`), one call with an `action` in and a `status` out, for the owner alone,
 * on the home network or the box's own Link, as `groups` (2.26).
 *
 * - **Control a reviewed group.** The owner picks one of a group's actions and its exact value (`GroupActionSet`). The
 *   preview (`preview`) lists every member it writes, the value it writes there and what that value reads now, and
 *   every member it leaves out with why; nothing is guessed. Only members an owner reviewed for the group (`allowed`)
 *   are written, each through its own 2.13 target's value for that action, within that value's own range. A member
 *   reached through an inverting alias gets the opposite on or off, and no other action. Two members that reach one
 *   value write it once, and not at all when they disagree.
 * - **Run it once.** The preview's token holds for `GROUP_ACTION_CONFIRM_SECONDS`, once, for that owner, the group's
 *   version, the action and value, and the exact writes listed. `run` names the token and a request id; the Home box
 *   works the writes out again and sends nothing when anything differs (`stale`). Each write then goes as the app's own
 *   `control` with its own request id (`groupActionMemberRequest`), through the same checks as a tap, and the answer
 *   says for each member how it went. The same request again is answered as the first time and sends nothing.
 * - **Recheck.** `result` reads a run of the last `GROUP_ACTION_RESULTS_KEPT_SECONDS` again, with each member's state
 *   now: confirmed, still on its way, never confirmed, or changed since by something else.
 * - **A group as a reusable action.** `expand` turns the group's action into ordinary `set` steps, one per member it
 *   writes now, for the owner to put in a rule or a workshop template they save (switched off, as ever). The steps name
 *   each member, so a member that joins the group later is never written by them, and a group that writes more than
 *   the rule has room for is refused, never cut. `drift` compares such steps with the group now; it changes nothing.
 *
 * Everything is answered from the Home box's own store, only to the owner in their own session on the home network or
 * the box's own Link (`groupActionsRouteAllowed`), never through a Whombat's relay, and never to a linked Whombat's
 * screen or assistant. Refusals are answers of the call (`refused`), so no new error reaches an older app, and the call
 * is unknown below 2.29. Results reach the owner as `changed` with `devices`, and the members' own live messages.
 */
import { z } from 'zod';
import { Count, DeviceId, Name, Reading, RoomId, Timestamp, ValueId } from '../common.js';
import {
  CONTROL_REQUEST_KEPT_SECONDS,
  ControlValue,
  controlValueFits,
  controlValueId,
  type ValueRange,
  ValueWord,
} from '../control.js';
import { type ChannelSetupAsker, SetupConfirm, SetupRevision } from './device-channels.js';
import type { HomeError } from './errors.js';
import {
  GROUPS_ROUTES,
  type GroupMemberChangeKind,
  GroupMemberKind,
  type GroupMemberProblem,
  type GroupMemberWrite,
  GroupRef,
  type GroupRow,
  GroupVersion,
  groupConfirmCheck,
  groupsRouteAllowed,
} from './groups.js';
import { RULE_STEPS_MAX } from './rules.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings group actions (`groups.actions`). */
export const HOME_GROUP_ACTIONS_MINOR = 29;

/** The routes the call may come by, reads included: those of `groups`. */
export const GROUP_ACTIONS_ROUTES = GROUPS_ROUTES;
export function groupActionsRouteAllowed(route: HomeRoute): boolean {
  return groupsRouteAllowed(route);
}

/** How long a preview's token holds: a command is meant now, so less than a change's five minutes. */
export const GROUP_ACTION_CONFIRM_SECONDS = 120;
/** How long the Home box keeps a run's answer for `run` again and `result`: as long as control keeps a request. */
export const GROUP_ACTION_RESULTS_KEPT_SECONDS = CONTROL_REQUEST_KEPT_SECONDS;
/** The most members one command writes: as many as a local group holds. More is refused (`too_many`), never cut. */
export const GROUP_ACTION_WRITES_MAX = 32;
/** The most members left out a preview lists; the rest are counted. */
export const GROUP_ACTION_SKIPS_MAX = 48;
/** The setpoint and current a command may name at all; each member's own range narrows it. */
export const GROUP_ACTION_SETPOINT = { min: -30, max: 60 } as const;
export const GROUP_ACTION_CURRENT_MAX = 100;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

/* What the owner asks ------------------------------------------------------------------------------------------- */

const Percent = z.number().min(0).max(100);

/**
 * One of a group's actions with its exact value, as 2.13's targets take it: on or off, a percentage, stop, a setpoint in
 * °C, or a charging current in A. Nothing else, so a command can't carry a value for another kind of action.
 */
export const GroupActionSet = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('power'), value: z.boolean() }),
  z.strictObject({ action: z.enum(['brightness', 'position', 'speed']), value: Percent }),
  z.strictObject({ action: z.literal('stop'), value: z.literal('stop') }),
  z.strictObject({
    action: z.literal('setpoint'),
    value: z.number().min(GROUP_ACTION_SETPOINT.min).max(GROUP_ACTION_SETPOINT.max),
  }),
  z.strictObject({ action: z.literal('current'), value: z.number().min(0).max(GROUP_ACTION_CURRENT_MAX) }),
]);
export type GroupActionSet = z.infer<typeof GroupActionSet>;

/**
 * A run's request id: the app makes one per command. Shorter than control's, so each member's own request id
 * (`groupActionMemberRequest`) is the whole of it and its place, and two runs never share one.
 */
export const GroupActionRequest = z.string().regex(/^[A-Za-z0-9_-]{8,56}$/);
export type GroupActionRequest = z.infer<typeof GroupActionRequest>;

/** The request id of the `control` a run sends to its member at `index` (from 0). */
export function groupActionMemberRequest(request: GroupActionRequest, index: number): string {
  if (!Number.isSafeInteger(index) || index < 0 || index >= GROUP_ACTION_WRITES_MAX)
    throw new RangeError('a member’s place in the run');
  return `${request}-m${index}`;
}

/* What it does, member by member -------------------------------------------------------------------------------- */

/**
 * A member the command writes: the group's member (`member`, as `groups` lists it), the value written for the action
 * (`value`: the member's target's own value for it, of `device` and `control`), exactly what is sent (`to`), whether an
 * alias inverts it, and what that value reads now (never whether someone is present).
 */
export const GroupActionWrite = z
  .strictObject({
    member: ValueId,
    value: ValueId,
    device: DeviceId,
    control: ValueWord,
    /** Text to show, never an instruction. */
    name: Name,
    room: RoomId.nullable(),
    kind: GroupMemberKind,
    to: ControlValue,
    inverted: z.boolean(),
    now: Reading.nullable(),
  })
  .refine((w) => controlValueId(w.device, w.control) === w.value, 'the value of its device')
  .refine((w) => !w.inverted || typeof w.to === 'boolean', 'only on or off is inverted')
  .refine((w) => w.now?.kind !== 'presence', 'presence stays private');
export type GroupActionWrite = z.infer<typeof GroupActionWrite>;

/**
 * Why a member is left out: it left the group since the review (`left`); Home has no value for it (`no_value`); no
 * owner reviewed it for this group (`pending`); it is only read here, a sensor or a guess (`reads`); equal routes claim
 * it and the owner hasn't chosen (`tie`); it has no such action (`no_action`); its device was swapped and waits for a
 * review (`target_changed`); Home may not write that value now (`not_writable`); an alias inverts it and the action isn't
 * on or off (`inverted`); the value doesn't fit its own range (`out_of_range`); another member writes the same value
 * already (`twice`); or members reach one value with opposite values, so neither writes it (`contradicts`).
 */
export const GROUP_ACTION_SKIPS = [
  'left',
  'no_value',
  'pending',
  'reads',
  'tie',
  'no_action',
  'target_changed',
  'not_writable',
  'inverted',
  'out_of_range',
  'twice',
  'contradicts',
] as const;
export const GroupActionSkipWhy = z.enum(GROUP_ACTION_SKIPS);
export type GroupActionSkipWhy = z.infer<typeof GroupActionSkipWhy>;

export const GroupActionSkip = z
  .strictObject({ member: ValueId.nullable(), name: Name, why: GroupActionSkipWhy })
  .refine((s) => (s.member === null) === (s.why === 'no_value'), 'only a member without a value has none');
export type GroupActionSkip = z.infer<typeof GroupActionSkip>;

/** What the Home box knows of one member when it works a command out, in the group's own order. */
export interface GroupActionMemberFacts {
  /** The member's value; null when Home has none. */
  readonly member: string | null;
  readonly name: string;
  readonly room: string | null;
  readonly kind: GroupMemberKind;
  readonly change: GroupMemberChangeKind;
  readonly write: GroupMemberWrite;
  readonly problem: GroupMemberProblem | null;
  readonly inverted: boolean;
  /**
   * The value the member's target writes for this action, with its range, whether Home may write it now (an exact match
   * with one writer, as `devices.channels` says) and whether the target was swapped since it was bound; null when the
   * member has no such action.
   */
  readonly channel: {
    readonly value: string;
    readonly range: ValueRange;
    readonly may: 'writes' | 'reads' | 'unknown';
    readonly changed: boolean;
  } | null;
  /** What that value reads now; null when unknown. */
  readonly now: Reading | null;
}

export interface GroupActionPlan {
  readonly writes: readonly GroupActionWrite[];
  readonly skipped: readonly GroupActionSkip[];
}

/**
 * The writes a command makes now, member by member, and what it leaves out and why: the same on the Home box and in the
 * apps, so a preview's list is exactly what a run sends. Members are taken as they are now, so a member that left is
 * never written, and one that joined only once an owner approved it.
 */
export function planGroupAction(
  set: GroupActionSet,
  members: readonly GroupActionMemberFacts[],
): GroupActionPlan {
  const writes: GroupActionWrite[] = [];
  const skipped: GroupActionSkip[] = [];
  const skip = (m: GroupActionMemberFacts, why: GroupActionSkipWhy) =>
    skipped.push({ member: why === 'no_value' ? null : m.member, name: m.name, why });
  for (const m of members) {
    if (m.member === null) {
      skip(m, 'no_value');
      continue;
    }
    if (m.change === 'removed') {
      skip(m, 'left');
      continue;
    }
    if (m.write !== 'allowed') {
      skip(m, m.problem === 'tie' ? 'tie' : m.write === 'pending' ? 'pending' : 'reads');
      continue;
    }
    const c = m.channel;
    if (c === null) {
      skip(m, 'no_action');
      continue;
    }
    if (c.changed) {
      skip(m, 'target_changed');
      continue;
    }
    if (c.may !== 'writes') {
      skip(m, 'not_writable');
      continue;
    }
    let to: ControlValue = set.value;
    if (m.inverted) {
      if (set.action !== 'power') {
        skip(m, 'inverted');
        continue;
      }
      to = !set.value;
    }
    if (!controlValueFits(c.range, to)) {
      skip(m, 'out_of_range');
      continue;
    }
    const dot = c.value.indexOf('.');
    writes.push({
      member: m.member,
      value: c.value,
      device: c.value.slice(0, dot),
      control: c.value.slice(dot + 1),
      name: m.name,
      room: m.room,
      kind: m.kind,
      to,
      inverted: m.inverted,
      now: m.now?.kind === 'presence' ? null : m.now,
    });
  }
  // One write per value: the first of members that agree, none of members that don't.
  const kept: GroupActionWrite[] = [];
  for (const w of writes) {
    const same = writes.filter((o) => o.value === w.value);
    if (same.some((o) => JSON.stringify(o.to) !== JSON.stringify(w.to)))
      skipped.push({ member: w.member, name: w.name, why: 'contradicts' });
    else if (same[0] !== w) skipped.push({ member: w.member, name: w.name, why: 'twice' });
    else kept.push(w);
  }
  return { writes: kept, skipped };
}

/**
 * Whether a list of writes is one a command with `set` makes: each member and value once, and each sends the value
 * asked, or its opposite through an inverting alias of on or off.
 */
export function groupActionWritesHold(set: GroupActionSet, writes: readonly GroupActionWrite[]): boolean {
  if (!unique(writes.map((w) => w.member)) || !unique(writes.map((w) => w.value))) return false;
  return writes.every((w) =>
    w.inverted
      ? set.action === 'power' && w.to === !set.value
      : JSON.stringify(w.to) === JSON.stringify(set.value),
  );
}

/**
 * What a preview's token is bound to besides its owner and revision: the group, its version, the action and value, and
 * the exact writes in order. The Home box works it out at the preview and again at the run; any difference is `stale`.
 */
export function groupActionBound(
  group: string,
  version: number,
  set: GroupActionSet,
  writes: readonly Pick<GroupActionWrite, 'member' | 'value' | 'to'>[],
): string {
  return JSON.stringify([
    group,
    version,
    set.action,
    set.value,
    writes.map((w) => [w.member, w.value, w.to]),
  ]);
}

/* How it went --------------------------------------------------------------------------------------------------- */

/**
 * Why a member's write didn't go, from the error its `control` answered: control is paused, the value doesn't fit,
 * Home may not write it, the device can't be reached or is busy, the device is gone, the asker may not, or anything
 * else (`other`). A write sent that the device never reported back is no failure: its result is `not_confirmed`.
 */
export const GROUP_ACTION_FAILURES = [
  'paused',
  'out_of_range',
  'not_controllable',
  'unreachable',
  'busy',
  'not_found',
  'not_allowed',
  'other',
] as const;
export const GroupActionFailure = z.enum(GROUP_ACTION_FAILURES);
export type GroupActionFailure = z.infer<typeof GroupActionFailure>;

/**
 * How one member's write went: the device reports the value (`confirmed`), it moves there (`on_its_way`), it was sent
 * and never reported back (`not_confirmed`), something else changed it since (`overridden`, read again by `result`), or
 * it didn't go (`failed`, with why). `reading` is what the value reads now; never whether someone is present.
 */
export const GroupActionOutcome = z
  .strictObject({
    member: ValueId,
    value: ValueId,
    request: z.string().regex(/^[A-Za-z0-9_-]{8,56}-m[0-9]{1,2}$/),
    result: z.enum(['confirmed', 'on_its_way', 'not_confirmed', 'overridden', 'failed']),
    failure: GroupActionFailure.nullable(),
    reading: Reading.nullable(),
  })
  .refine((o) => (o.failure !== null) === (o.result === 'failed'), 'a failure only when it failed')
  .refine((o) => o.reading?.kind !== 'presence', 'presence stays private');
export type GroupActionOutcome = z.infer<typeof GroupActionOutcome>;

/** A member's outcome from the error its `control` answered. */
export function groupActionOutcomeOf(error: HomeError): Pick<GroupActionOutcome, 'result' | 'failure'> {
  switch (error.code) {
    case 'not_confirmed':
      return { result: 'not_confirmed', failure: null };
    case 'paused':
    case 'out_of_range':
    case 'not_controllable':
    case 'unreachable':
    case 'busy':
    case 'not_found':
    case 'not_allowed':
      return { result: 'failed', failure: error.code };
    default:
      return { result: 'failed', failure: 'other' };
  }
}

/* Groups in rules ----------------------------------------------------------------------------------------------- */

/** A rule's `set` step, as `RuleDo` has it: what an expansion makes, one per member. */
export const GroupSetStep = z.strictObject({
  do: z.literal('set'),
  device: DeviceId,
  control: ValueWord,
  value: ControlValue,
});
export type GroupSetStep = z.infer<typeof GroupSetStep>;

/** The steps an expansion's writes make, in the same order. */
export function groupExpansionSteps(writes: readonly GroupActionWrite[]): GroupSetStep[] {
  return writes.map((w) => ({ do: 'set', device: w.device, control: w.control, value: w.to }));
}

const Steps = z.array(GroupSetStep).min(1).max(RULE_STEPS_MAX);

/**
 * Where a step that writes a value stands against the group now: a member the group writes (`member`), one that left
 * it (`left`), one still in it that it no longer writes (`not_allowed`: pending, a tie, swapped), or a value the group
 * never wrote (`not_member`).
 */
export const GROUP_STEP_STATES = ['member', 'left', 'not_allowed', 'not_member'] as const;
export const GroupStepState = z.enum(GROUP_STEP_STATES);
export type GroupStepState = z.infer<typeof GroupStepState>;

/** What `drift` needs of a member: its value, what Home does with it now, and the values its target writes. */
export interface GroupDriftMember {
  readonly member: string | null;
  readonly change: GroupMemberChangeKind;
  readonly write: GroupMemberWrite;
  /** Every value the member's target writes, for any action. */
  readonly values: readonly string[];
}

/**
 * How steps made from a group stand against it now, step by step, and how many members it writes now that the steps
 * don't reach (`uncovered`). The steps keep doing what they did; nothing here changes a rule.
 */
export function groupStepsDrift(
  steps: readonly GroupSetStep[],
  members: readonly GroupDriftMember[],
): { readonly steps: readonly { value: string; state: GroupStepState }[]; readonly uncovered: number } {
  const written = new Set(steps.map((s) => controlValueId(s.device, s.control)));
  const states = steps.map((s) => {
    const value = controlValueId(s.device, s.control);
    const of = members.filter((m) => m.member !== null && m.values.includes(value));
    const state: GroupStepState = of.some((m) => m.change !== 'removed' && m.write === 'allowed')
      ? 'member'
      : of.some((m) => m.change !== 'removed')
        ? 'not_allowed'
        : of.length > 0
          ? 'left'
          : 'not_member';
    return { value, state };
  });
  const uncovered = members.filter(
    (m) =>
      m.member !== null &&
      m.change !== 'removed' &&
      m.write === 'allowed' &&
      !m.values.some((v) => written.has(v)),
  ).length;
  return { steps: states, uncovered };
}

/* The call ------------------------------------------------------------------------------------------------------- */

export const GroupActionsInput = z.discriminatedUnion('action', [
  /** What the command would write now, and its token. Changes nothing, sends nothing. */
  z.strictObject({
    action: z.literal('preview'),
    revision: SetupRevision,
    group: GroupRef,
    version: GroupVersion,
    set: GroupActionSet,
  }),
  /** Send what the preview listed, once, while its token holds and nothing changed since. */
  z.strictObject({ action: z.literal('run'), confirm: SetupConfirm, request: GroupActionRequest }),
  /** How a run of this owner went, read again now. */
  z.strictObject({ action: z.literal('result'), request: GroupActionRequest }),
  /** The group's action as ordinary steps, for a rule with `slots` steps free. Changes nothing. */
  z.strictObject({
    action: z.literal('expand'),
    revision: SetupRevision,
    group: GroupRef,
    version: GroupVersion,
    set: GroupActionSet,
    slots: z.int().min(1).max(RULE_STEPS_MAX),
  }),
  /** How steps made from the group stand against it now. Changes nothing. */
  z.strictObject({ action: z.literal('drift'), group: GroupRef, steps: Steps }),
]);
export type GroupActionsInput = z.infer<typeof GroupActionsInput>;
export type GroupActionPreviewInput = Extract<GroupActionsInput, { action: 'preview' }>;
export type GroupActionExpandInput = Extract<GroupActionsInput, { action: 'expand' }>;

/**
 * Why the call didn't answer or send. As `groups`: something changed since the revision or the group's version named,
 * or since the preview (`stale`); a token that holds no more (`expired`), that this box never gave this owner for this
 * call or that was used (`unknown_confirm`); a request id that already ran another preview (`request_reused`); a route
 * it may not come by (`route`); a group this Home box doesn't know (`unknown_ref`). And its own: a group that is gone
 * from its source or whose review record can't be read writes nothing (`not_written`); control is paused (`paused`);
 * no member would be written (`nothing`); more members than one command writes (`too_many`) or than the rule has room
 * for (`no_room`); a run this owner made that the box no longer keeps (`unknown_request`). Nothing was sent; `revision`
 * is the one now.
 */
export const GROUP_ACTIONS_REFUSALS = [
  'stale',
  'expired',
  'unknown_confirm',
  'request_reused',
  'route',
  'unknown_ref',
  'not_written',
  'paused',
  'nothing',
  'too_many',
  'no_room',
  'unknown_request',
] as const;
export const GroupActionsRefusal = z.enum(GROUP_ACTIONS_REFUSALS);
export type GroupActionsRefusal = z.infer<typeof GroupActionsRefusal>;

const Writes = z.array(GroupActionWrite).min(1).max(GROUP_ACTION_WRITES_MAX);
const Skips = z.array(GroupActionSkip).max(GROUP_ACTION_SKIPS_MAX);

interface PlanShape {
  readonly set: GroupActionSet;
  readonly writes: readonly GroupActionWrite[];
  readonly skipped: readonly GroupActionSkip[];
}
const planHolds = (p: PlanShape) =>
  groupActionWritesHold(p.set, p.writes) &&
  unique([...p.writes.map((w) => w.member), ...p.skipped.flatMap((s) => (s.member ? [s.member] : []))]);

export const GroupActionsOutput = z.discriminatedUnion('status', [
  /** Every member the command writes, the members it leaves out (past 48, counted), and the token to send it. */
  z
    .strictObject({
      status: z.literal('preview'),
      revision: SetupRevision,
      group: GroupRef,
      version: GroupVersion,
      set: GroupActionSet,
      writes: Writes,
      skipped: Skips,
      skippedMore: Count,
      confirm: SetupConfirm,
      expires: Timestamp,
    })
    .refine(planHolds, 'each member once, each sent the value asked')
    .refine(fitsHomePage),
  /**
   * How a run went, member by member in the preview's order (`again`: this request ran before and nothing was sent now;
   * `result` always answers `again`), read at `checked`.
   */
  z
    .strictObject({
      status: z.literal('ran'),
      request: GroupActionRequest,
      again: z.boolean(),
      group: GroupRef,
      version: GroupVersion,
      set: GroupActionSet,
      at: Timestamp,
      checked: Timestamp,
      outcomes: z.array(GroupActionOutcome).min(1).max(GROUP_ACTION_WRITES_MAX),
      skipped: Count,
    })
    .refine((r) => unique(r.outcomes.map((o) => o.member)), 'each member once')
    .refine((r) => unique(r.outcomes.map((o) => o.value)), 'each value once')
    .refine(
      (r) => r.outcomes.every((o, i) => o.request === groupActionMemberRequest(r.request, i)),
      'each member’s own request',
    )
    .refine((r) => Date.parse(r.at) <= Date.parse(r.checked), 'read after it ran')
    .refine(
      (r) => r.again || r.outcomes.every((o) => o.result !== 'overridden'),
      'a first answer is the run’s own',
    )
    .refine(fitsHomePage),
  /** The steps, one per member written, in the group's order; those left out listed, the rest counted. */
  z
    .strictObject({
      status: z.literal('expansion'),
      revision: SetupRevision,
      group: GroupRef,
      version: GroupVersion,
      set: GroupActionSet,
      writes: z.array(GroupActionWrite).min(1).max(RULE_STEPS_MAX),
      steps: Steps,
      skipped: Skips,
      skippedMore: Count,
    })
    .refine(planHolds, 'each member once, each sent the value asked')
    .refine(
      (e) => JSON.stringify(e.steps) === JSON.stringify(groupExpansionSteps(e.writes)),
      'one step per write, as listed',
    )
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('drift'),
      revision: SetupRevision,
      group: GroupRef,
      version: GroupVersion,
      steps: z
        .array(z.strictObject({ value: ValueId, state: GroupStepState }))
        .min(1)
        .max(RULE_STEPS_MAX),
      uncovered: Count,
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('refused'), why: GroupActionsRefusal, revision: SetupRevision }),
]);
export type GroupActionsOutput = z.infer<typeof GroupActionsOutput>;
export type GroupActionPreview = Extract<GroupActionsOutput, { status: 'preview' }>;
export type GroupActionRan = Extract<GroupActionsOutput, { status: 'ran' }>;
export type GroupExpansion = Extract<GroupActionsOutput, { status: 'expansion' }>;

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

/** The Home box's own state a preview or an expansion is checked against. */
export interface GroupActionBox {
  readonly revision: number;
  readonly paused: boolean;
  /** The group named, as the Home box holds it now; null for one it doesn't know. */
  readonly group: Pick<GroupRow, 'group' | 'version' | 'review'> | null;
  /** Its members now, in its own order. */
  readonly members: readonly GroupActionMemberFacts[];
}

/**
 * What the Home box does with a preview or an expansion, checked in this order. Neither changes anything.
 *
 * 1. A revision changed since: `stale`. A group it doesn't know: `unknown_ref`; another version: `stale`.
 * 2. A group gone from its source, or under a review record that can't be read: `not_written`.
 * 3. A preview while control is paused: `paused`. (An expansion sends nothing; its rule is checked when it runs.)
 * 4. The plan (`planGroupAction`): no write `nothing`; for a preview more than `GROUP_ACTION_WRITES_MAX` `too_many`, for
 *    an expansion more than its `slots` `no_room`.
 */
export function groupActionCheck(
  input: GroupActionPreviewInput | GroupActionExpandInput,
  box: GroupActionBox,
):
  | { readonly do: 'answer'; readonly plan: GroupActionPlan }
  | { readonly do: 'refuse'; readonly why: GroupActionsRefusal } {
  const refuse = (why: GroupActionsRefusal) => ({ do: 'refuse', why }) as const;
  if (input.revision !== box.revision) return refuse('stale');
  if (box.group === null || box.group.group !== input.group) return refuse('unknown_ref');
  if (box.group.version !== input.version) return refuse('stale');
  if (box.group.review === 'gone' || box.group.review === 'unreadable') return refuse('not_written');
  if (input.action === 'preview' && box.paused) return refuse('paused');
  const plan = planGroupAction(input.set, box.members);
  if (plan.writes.length === 0) return refuse('nothing');
  if (input.action === 'preview' && plan.writes.length > GROUP_ACTION_WRITES_MAX) return refuse('too_many');
  if (input.action === 'expand' && plan.writes.length > input.slots) return refuse('no_room');
  return { do: 'answer', plan };
}

/**
 * What the Home box does with a run, checked in this order, so a lost answer is safe to ask again and a token works
 * once: as `groupConfirmCheck` (the same request again is `again`; another token with that request id
 * `request_reused`; a used, foreign or unknown token `unknown_confirm`; a late one `expired`; a changed revision, or
 * writes worked out now that differ from those the token is bound to (`groupActionBound`), `stale`); then control
 * paused since the preview: `paused`. Only `send` sends anything.
 */
export function groupActionRunCheck(
  input: { readonly confirm: SetupConfirm; readonly request: GroupActionRequest },
  box: Parameters<typeof groupConfirmCheck>[1] & { readonly paused: boolean },
):
  | { readonly do: 'send' }
  | { readonly do: 'again' }
  | {
      readonly do: 'refuse';
      readonly why: 'request_reused' | 'unknown_confirm' | 'expired' | 'stale' | 'paused';
    } {
  const first = groupConfirmCheck(input, box);
  if (first.do === 'again' || first.do === 'refuse') return first;
  return box.paused ? { do: 'refuse', why: 'paused' } : { do: 'send' };
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/**
 * Whether an app offers a group's actions on one Home box, at the minor agreed with it: below 2.29 not at all
 * (`older`: the groups page stays as 2.26 shows it); for anyone but the owner, or on a route the call may not come by,
 * nothing (`unavailable`); else shown, and run only while connected.
 */
export function groupActionsView(
  minor: number,
  asker: ChannelSetupAsker,
):
  | { readonly view: 'older' }
  | { readonly view: 'unavailable' }
  | { readonly view: 'shown'; readonly run: boolean } {
  if (!Number.isSafeInteger(minor) || minor < HOME_GROUP_ACTIONS_MINOR) return { view: 'older' };
  if (asker.role !== 'owner' || !groupActionsRouteAllowed(asker.route)) return { view: 'unavailable' };
  return { view: 'shown', run: asker.connected };
}

/** A preview an app keeps for one group on one Home box until the owner runs it. */
export interface HeldGroupActionPreview {
  readonly box: string;
  readonly group: GroupRef;
  readonly set: GroupActionSet;
  readonly confirm: SetupConfirm;
  readonly expires: string;
}

/**
 * The run to send for a held preview: only to the box that gave it, for the group and the exact action and value the
 * owner sees, at most once, while it holds; null otherwise. After `stale`, `expired`, `paused` or `unknown_confirm`
 * the owner previews again; nothing is sent again by itself.
 */
export function groupActionRunInput(
  held: HeldGroupActionPreview | null,
  to: { readonly box: string; readonly group: string; readonly set: GroupActionSet },
  now: number,
  request: GroupActionRequest,
): { readonly action: 'run'; readonly confirm: SetupConfirm; readonly request: GroupActionRequest } | null {
  if (held === null || held.box !== to.box || held.group !== to.group) return null;
  if (held.set.action !== to.set.action || JSON.stringify(held.set.value) !== JSON.stringify(to.set.value))
    return null;
  if (!SetupConfirm.safeParse(held.confirm).success || !GroupActionRequest.safeParse(request).success)
    return null;
  const expires = Date.parse(held.expires);
  if (!Number.isFinite(now) || !(now < expires)) return null;
  return { action: 'run', confirm: held.confirm, request };
}
