/**
 * Home API 2.26: groups (`groups`), one call with an `action` in and a `status` out, for the owner alone.
 *
 * - **Every group Home reads or writes through.** Home Assistant's on/off and open/closed groups, its sensor groups
 *   and `min_max` aggregates, the area selections Bring in used, and the owner's own local groups of lights, switches
 *   and other outputs. Each is known by the Home box's own reference (`hg_…`), never Home Assistant's entity, area or
 *   configuration id. A row says where the group comes from, how it works out its state, the helper rules read it
 *   through (`helper.<word>`, the workshop's own derived helper, so an imported group and one made here read alike),
 *   its members by Home value, target and room, and what changed since an owner last reviewed it: members added,
 *   removed and moved to another room, and the writes no owner reviewed yet (`pending`). A member Home has no value for
 *   stays listed with why; it is never dropped.
 * - **Nothing broadens by itself.** A member Home could write that no owner reviewed for this group is never written
 *   through it, by a rule, a scene or a control. Approving a change (`approve`) records the group's members and writes
 *   exactly as the owner saw them, at its version. A member that leaves narrows the writes at once. An enabled rule that
 *   would reach a new member through the group stays held until a person checks it and switches it off and on
 *   (`rules.switch`): nothing here switches a rule on or re-approves one.
 * - **Local groups.** The owner makes a named group of outputs from scratch, without Home Assistant (`create`), and
 *   changes its name, room, members and reading (`edit`) or removes it (`remove`). A member is a value Home may write
 *   now: an exact match with one writer (`devices.channels`). Its target (2.13's) says which of the group's actions
 *   reach it. An any or all reading is the workshop's derived helper.
 * - **Preview, then confirm.** Every change is previewed (`preview`): each member before and after, the writes gained
 *   and lost, the helper, and every rule the change touches, with a single-use token for `SETUP_CONFIRM_SECONDS`
 *   bound to the owner, the change, the revision and the group's exact version and membership. The confirmation
 *   (`confirm`) names the token and a request id, and the Home box checks it as `groupConfirmCheck` says. The same
 *   request again is answered as the first time; nothing is retried by itself.
 *
 * Everything is answered from the Home box's own store, only to the owner in their own session on the home network or
 * the box's own Link (`groupsRouteAllowed`), never through a Whombat's relay, and never to a linked Whombat's screen or
 * assistant. Rows carry names to show, Home's own ids and fixed codes, never Home Assistant's ids, YAML, templates,
 * services, addresses or credentials. Refusals are answers of the call (`refused`), so no new error reaches an older
 * app, and the call is unknown below 2.26. Changes reach the owner as `changed` with `rules` and `devices`.
 */
import { z } from 'zod';
import {
  Count,
  DeviceId,
  deviceOfValue,
  Name,
  RoomId,
  RuleId,
  SceneId,
  Timestamp,
  ValueId,
} from '../common.js';
import { RequestId, ValueWord } from '../control.js';
import {
  CHANNEL_SETUP_ROUTES,
  type ChannelSetupAsker,
  channelSetupRouteAllowed,
  SETUP_CONFIRM_SECONDS,
  SetupConfirm,
  SetupRevision,
  setupConfirmCheck,
  setupView,
} from './device-channels.js';
import { MoveInCursor } from './move-in.js';
import type { HomeRole } from './people.js';
import { DERIVED_INPUTS_MAX, HelperValueId } from './rules-workshop.js';
import { fitsHomePage, LogicalTarget, TargetCapability, TargetId } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings groups (`groups`). */
export const HOME_GROUPS_MINOR = 26;

/**
 * The routes the call may come by, reads included: the home network and the box's own Link, as channel review. What a
 * group lets Home write is the household's own, so nothing of it goes through a Whombat's relay.
 */
export const GROUPS_ROUTES = CHANNEL_SETUP_ROUTES;
export function groupsRouteAllowed(route: HomeRoute): boolean {
  return channelSetupRouteAllowed(route);
}

/** How long a preview's token holds: as long as channel review's. */
export const GROUP_CONFIRM_SECONDS = SETUP_CONFIRM_SECONDS;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

/* References ----------------------------------------------------------------------------------------------------- */

/** The Home box's own reference for a group: random, made once and kept. It names nothing of Home Assistant's. */
export const GroupRef = z.string().regex(/^hg_[a-z2-7]{16}$/);
export type GroupRef = z.infer<typeof GroupRef>;

/** A group's version: it goes up whenever its members, their rooms, what Home may write through it or its helper change. */
export const GroupVersion = z.int().min(1).max(1_000_000_000);
export type GroupVersion = z.infer<typeof GroupVersion>;

/* A group ------------------------------------------------------------------------------------------------------- */

/**
 * Where a group comes from: a Home Assistant on/off or open/closed group (`group`), a sensor group or `min_max`
 * aggregate (`aggregate`), an area selection a Bring in step used (`area`), or the owner's own (`local`).
 */
export const GROUP_SOURCES = ['group', 'aggregate', 'area', 'local'] as const;
export const GroupSource = z.enum(GROUP_SOURCES);
export type GroupSource = z.infer<typeof GroupSource>;

/**
 * How a group works out its state: on or open while any or all members are (`any`, `all`), Home Assistant's aggregate
 * types (only `min`, `max`, `mean` and `sum` have a helper), `unknown` for a sensor group whose type the read didn't
 * carry, and `members` for an area or a local group, which is what a step writes, each member in turn.
 */
export const GROUP_MODES = [
  'any',
  'all',
  'members',
  'min',
  'max',
  'mean',
  'sum',
  'median',
  'last',
  'range',
  'product',
  'stdev',
  'unknown',
] as const;
export const GroupMode = z.enum(GROUP_MODES);
export type GroupMode = z.infer<typeof GroupMode>;

/** Whether a mode is one its source has. */
export function groupModeFits(source: GroupSource, mode: GroupMode): boolean {
  switch (source) {
    case 'group':
      return mode === 'any' || mode === 'all';
    case 'area':
    case 'local':
      return mode === 'members';
    case 'aggregate':
      return mode !== 'any' && mode !== 'all' && mode !== 'members';
  }
}

/**
 * Where a group stands against what an owner reviewed: as reviewed (`reviewed`), never reviewed (`new`), different
 * since (`changed`), reviewed but no longer in the source (`gone`: nothing writes through it), or under a review record
 * the Home box can't read (`unreadable`: every write through it waits).
 */
export const GROUP_REVIEWS = ['reviewed', 'new', 'changed', 'gone', 'unreadable'] as const;
export const GroupReview = z.enum(GROUP_REVIEWS);
export type GroupReview = z.infer<typeof GroupReview>;

/**
 * The helper rules read the group through: Bring in's (`installed`), an owner's later edit of it, kept
 * (`kept_owner_edit`), or Bring in's kept as it was because a switched-on rule reads it (`kept_live`: approving the
 * change redefines it). Or none: a helper of the home's own has the word (`word_taken`), the members give no reading
 * (`refused`, with why in `blocked`), or the group has no reading (`none`: an area, a local group without one).
 */
export const GROUP_HELPER_STATES = [
  'installed',
  'kept_owner_edit',
  'kept_live',
  'word_taken',
  'refused',
  'none',
] as const;
export const GroupHelperState = z.enum(GROUP_HELPER_STATES);
export type GroupHelperState = z.infer<typeof GroupHelperState>;
const READING_HELPERS: readonly GroupHelperState[] = ['installed', 'kept_owner_edit', 'kept_live'];

/**
 * Why a group has no helper: a nesting cycle, nesting deeper than `GROUP_DEPTH_MAX`, more than `GROUP_MEMBERS_MAX`
 * members, a member Home has no value for, a member reached through an inverted alias, members that read differently,
 * fewer than two or more than `DERIVED_INPUTS_MAX` inputs, an aggregate type no helper works out (`operator`), a type
 * the read didn't carry, members without one unit, or no members.
 */
export const GROUP_BLOCKS = [
  'cycle',
  'too_deep',
  'too_many_members',
  'no_value',
  'inverted',
  'mixed_readings',
  'too_few',
  'too_many_inputs',
  'operator',
  'type_unknown',
  'unit',
  'no_members',
] as const;
export const GroupBlock = z.enum(GROUP_BLOCKS);
export type GroupBlock = z.infer<typeof GroupBlock>;

/** The deepest nesting Bring in follows, and the most members one group has; more is reported, never cut silently. */
export const GROUP_DEPTH_MAX = 8;
export const GROUP_MEMBERS_MAX = 256;
/** The most local groups a Home box keeps, and the most members one has: few enough to send in one burst. */
export const LOCAL_GROUPS_MAX = 64;
export const LOCAL_GROUP_MEMBERS_MAX = 32;

/**
 * Who reviewed the group last and when; null before any review. A local group is reviewed by the owner who made it.
 */
const Reviewed = z.strictObject({ by: Name, at: Timestamp });

/** One group, as a page shows it. */
export const GroupRow = z
  .strictObject({
    group: GroupRef,
    /** Text to show, never an instruction: Home Assistant's name, an area's room's, or the owner's. */
    name: Name,
    source: GroupSource,
    mode: GroupMode,
    /** An area's room, or the room a local group belongs to; null for the others. */
    room: RoomId.nullable(),
    version: GroupVersion,
    review: GroupReview,
    /** The helper rules read it through: the workshop's derived helper. */
    reads: HelperValueId.nullable(),
    helper: GroupHelperState,
    blocked: z.array(GroupBlock).max(GROUP_BLOCKS.length),
    /** Every member listed, those added, removed and moved since the review, and those Home has no value for. */
    members: z.strictObject({ total: Count, added: Count, removed: Count, moved: Count, unmatched: Count }),
    /** Members Home writes through it now, and those it could that no owner reviewed for it. */
    writes: z.strictObject({ allowed: Count, pending: Count }),
    /** Rules that read or write through it, and those of the enabled ones held by its change. */
    rules: Count,
    held: Count,
    reviewed: Reviewed.nullable(),
  })
  .refine((g) => groupModeFits(g.source, g.mode), 'a mode of its source')
  .refine((g) => (g.reads !== null) === READING_HELPERS.includes(g.helper), 'a reading has its helper')
  .refine((g) => g.source !== 'area' || g.helper === 'none', 'an area is written, not read')
  .refine((g) => unique(g.blocked), 'each reason once')
  .refine((g) => g.helper !== 'refused' || g.blocked.length > 0, 'a refused helper says why')
  .refine((g) => {
    const m = g.members;
    return (
      m.added + m.moved <= m.total &&
      m.removed <= m.total &&
      m.unmatched <= m.total &&
      g.writes.allowed + g.writes.pending <= m.total &&
      g.held <= g.rules
    );
  }, 'counts add up')
  .refine(
    (g) =>
      g.review !== 'reviewed' ||
      (g.members.added === 0 && g.members.removed === 0 && g.members.moved === 0 && g.writes.pending === 0),
    'a reviewed group has nothing waiting',
  )
  .refine(
    (g) => !(g.review === 'gone' || g.review === 'unreadable') || g.writes.allowed === 0,
    'nothing writes through a group that is gone or unreadable',
  )
  .refine((g) => g.review !== 'gone' || g.writes.pending === 0, 'a group that is gone waits for nothing')
  .refine(
    (g) =>
      g.source !== 'local' || ((g.review === 'reviewed' || g.review === 'changed') && g.reviewed !== null),
    'the owner made a local group',
  )
  .refine((g) => g.review !== 'new' || g.reviewed === null, 'a new group was never reviewed');
export type GroupRow = z.infer<typeof GroupRow>;

/** Whether an owner's review waits on the group: a change, a new group, or an unreadable record. */
export function groupNeedsReview(row: Pick<GroupRow, 'review'>): boolean {
  return row.review === 'new' || row.review === 'changed' || row.review === 'unreadable';
}

/* Members ------------------------------------------------------------------------------------------------------- */

/**
 * What Home does with a member through the group: writes it (`allowed`, reviewed), could write it but no owner
 * reviewed it for this group (`pending`: nothing writes it through the group until one does), only reads it here
 * (`reads`: a sensor, or an output whose match is a guess or whose writer waits), or neither (`none`: it left, or Home
 * has no value for it).
 */
export const GROUP_MEMBER_WRITES = ['allowed', 'pending', 'reads', 'none'] as const;
export const GroupMemberWrite = z.enum(GROUP_MEMBER_WRITES);
export type GroupMemberWrite = z.infer<typeof GroupMemberWrite>;

/**
 * What stops a member: Home has no value for it (`no_value`), its match is only a guess, which never writes
 * (`inferred`), equal routes or records claim it and the owner hasn't chosen (`tie`), or its device reports nothing
 * now (`unavailable`, which never changes what was reviewed).
 */
export const GROUP_MEMBER_PROBLEMS = ['no_value', 'inferred', 'tie', 'unavailable'] as const;
export const GroupMemberProblem = z.enum(GROUP_MEMBER_PROBLEMS);
export type GroupMemberProblem = z.infer<typeof GroupMemberProblem>;

/** What happened to a member since the review: nothing, joined, left, or moved from the room it was in then. */
export const GroupMemberChange = z.discriminatedUnion('change', [
  z.strictObject({ change: z.enum(['kept', 'added', 'removed']) }),
  z.strictObject({ change: z.literal('moved'), from: RoomId.nullable() }),
]);
export type GroupMemberChange = z.infer<typeof GroupMemberChange>;
export type GroupMemberChangeKind = GroupMemberChange['change'];

/** The kind of thing a member is, as 2.13's targets say it: a light, a blind, a plug, a sensor… */
export const GroupMemberKind = LogicalTarget.shape.kind;
export type GroupMemberKind = z.infer<typeof GroupMemberKind>;

export const GroupMember = z
  .strictObject({
    /** The Home value; null for a member Home has no value for, which stays listed. */
    value: ValueId.nullable(),
    device: DeviceId.nullable(),
    /** The 2.13 target it belongs to, which says which of the group's actions reach it. */
    target: TargetId.nullable(),
    /** Text to show, never an instruction. */
    name: Name,
    room: RoomId.nullable(),
    kind: GroupMemberKind,
    write: GroupMemberWrite,
    change: GroupMemberChange,
    problem: GroupMemberProblem.nullable(),
    /** Reached through an alias that inverts it: every state test and command flips. */
    inverted: z.boolean(),
    /** How many groups and aliases it was reached through (0: a direct member). */
    depth: z.int().min(0).max(GROUP_DEPTH_MAX),
  })
  .refine((m) => (m.value === null) === (m.device === null), 'a value has its device')
  .refine((m) => m.value === null || deviceOfValue(m.value) === m.device, 'a value of its device')
  .refine(
    (m) => m.value !== null || (m.write === 'none' && m.problem === 'no_value' && m.target === null),
    'a member without a Home value only stays listed',
  )
  .refine((m) => m.value === null || m.problem !== 'no_value', 'a member with a value has one')
  .refine(
    (m) => m.change.change !== 'removed' || m.write === 'none',
    'a member that left is neither written nor read through the group',
  )
  .refine(
    (m) =>
      !(m.write === 'allowed' || m.write === 'pending') || m.problem === null || m.problem === 'unavailable',
    'only an exact match with one writer is written',
  )
  .refine((m) => m.change.change !== 'moved' || m.change.from !== m.room, 'a move changes the room');
export type GroupMember = z.infer<typeof GroupMember>;

/* What the group does, and who relies on it --------------------------------------------------------------------- */

/** An action of 2.13's targets: power, brightness, position, stop, setpoint, current, speed. */
export const GroupAction = TargetCapability.shape.action;
export type GroupAction = z.infer<typeof GroupAction>;

/**
 * One kind of command Home sends through the group: how many members it reaches now, how many more it would reach once
 * the owner approves them, and how many rules and scenes send it.
 */
export const GroupEffect = z
  .strictObject({
    action: GroupAction,
    reaches: Count,
    pending: Count,
    rules: Count,
    scenes: Count,
  })
  .refine((e) => e.reaches + e.pending > 0, 'it reaches a member');
export type GroupEffect = z.infer<typeof GroupEffect>;

/**
 * A rule that reads the group's helper or writes through it (or through a scene, `scene`, that does). `covered`: its
 * approval covers what it writes through the group now; `held`: a change of the group waits for a person to check it
 * and switch it off and on, and until then it writes no new member; `off`: it is switched off. Only a rule that writes
 * is ever held: one that reads keeps the helper's reviewed definition.
 */
export const GroupRule = z
  .strictObject({
    rule: RuleId,
    name: Name,
    uses: z.enum(['reads', 'writes', 'both']),
    scene: SceneId.nullable(),
    state: z.enum(['covered', 'held', 'off']),
  })
  .refine((r) => r.state !== 'held' || r.uses !== 'reads', 'only a rule that writes is held')
  .refine((r) => r.scene === null || r.uses !== 'reads', 'a scene writes');
export type GroupRule = z.infer<typeof GroupRule>;

/**
 * Steps that are safe to take next. Each opens a call that already exists with its own checks; none switches a rule
 * on, raises a grant or approves a change by itself.
 *
 * - `approve`: review the change (`groups`, the owner's). `choose_writer`: choose the writer of a member's tie
 *   (`devices.channels`, the owner's).
 * - `check_rule`: compare what a held rule would do now (`rules.check`). `reapprove`: after checking, a person switches
 *   it off and on (`rules.switch`).
 * - `bring_in_again`: read the source again (`import.preview`). `add_device`: add a member Home has no value for
 *   (`discovery`).
 */
export const GROUP_NEXT = {
  approve: { call: 'groups', need: 'owner' },
  choose_writer: { call: 'devices.channels', need: 'owner' },
  check_rule: { call: 'rules.check', need: 'admin' },
  reapprove: { call: 'rules.switch', need: 'admin' },
  bring_in_again: { call: 'import.preview', need: 'admin' },
  add_device: { call: 'discovery', need: 'admin' },
} as const satisfies Record<string, { call: string; need: Exclude<HomeRole, 'member'> }>;
export const GROUP_NEXT_ACTIONS = Object.keys(GROUP_NEXT) as (keyof typeof GROUP_NEXT)[];
export const GroupNextAction = z.enum(
  GROUP_NEXT_ACTIONS as [keyof typeof GROUP_NEXT, ...(keyof typeof GROUP_NEXT)[]],
);
export type GroupNextAction = z.infer<typeof GroupNextAction>;
export const GROUP_NEXT_MAX = 3;

/* The summary ----------------------------------------------------------------------------------------------------- */

export const GroupsSummary = z
  .strictObject({
    revision: SetupRevision,
    /** When the Home box worked this out. */
    checked: Timestamp,
    /** Whether the Home box can read what owners reviewed; while it can't, every write through a group waits. */
    record: z.enum(['ok', 'unreadable']),
    groups: z.strictObject({ group: Count, aggregate: Count, area: Count, local: Count }),
    /** Groups waiting for a review, and those reviewed that left the source. */
    review: z.strictObject({ new: Count, changed: Count, gone: Count }),
    /** Writes no owner reviewed, members Home has no value for, and enabled rules held by a group's change. */
    pending: Count,
    unmatched: Count,
    held: Count,
  })
  .refine((s) => s.groups.local <= LOCAL_GROUPS_MAX, 'at most the local groups a box keeps')
  .refine(
    (s) =>
      s.review.new + s.review.changed + s.review.gone <=
      s.groups.group + s.groups.aggregate + s.groups.area + s.groups.local,
    'counts add up',
  );
export type GroupsSummary = z.infer<typeof GroupsSummary>;

/* Changes --------------------------------------------------------------------------------------------------------- */

/** A local group's any or all reading: the workshop's derived helper under the owner's word (`helper.<word>`). */
export const GroupReading = z.strictObject({ op: z.enum(['any_on', 'all_on']), helper: ValueWord });
export type GroupReading = z.infer<typeof GroupReading>;

const LocalMembers = z.array(ValueId).max(LOCAL_GROUP_MEMBERS_MAX).refine(unique, 'each once');

/**
 * What the owner changes, always at the version they saw: approve an imported or local group's change as shown
 * (`approve`); make a local group (`create`); change a local group's name, room, members or reading (`edit`: `reads`
 * null removes the reading, absent keeps it); remove a local group (`remove`).
 */
export const GroupChange = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('approve'), group: GroupRef, version: GroupVersion }),
  z
    .strictObject({
      kind: z.literal('create'),
      name: Name,
      room: RoomId.nullable(),
      members: LocalMembers.min(1),
      reads: GroupReading.nullable(),
    })
    .refine(
      (c) => c.reads === null || (c.members.length >= 2 && c.members.length <= DERIVED_INPUTS_MAX),
      'a reading has two to sixteen inputs',
    ),
  z
    .strictObject({
      kind: z.literal('edit'),
      group: GroupRef,
      version: GroupVersion,
      name: Name.optional(),
      room: RoomId.nullable().optional(),
      add: LocalMembers.default([]),
      remove: LocalMembers.default([]),
      reads: GroupReading.nullable().optional(),
    })
    .refine((c) => unique([...c.add, ...c.remove]), 'a member is added or removed, not both')
    .refine(
      (c) =>
        c.name !== undefined ||
        c.room !== undefined ||
        c.reads !== undefined ||
        c.add.length > 0 ||
        c.remove.length > 0,
      'an edit changes something',
    ),
  z.strictObject({ kind: z.literal('remove'), group: GroupRef, version: GroupVersion }),
]);
export type GroupChange = z.infer<typeof GroupChange>;
export type GroupChangeKind = GroupChange['kind'];

/** A member a preview lists: what happens to it, and what Home does with it through the group before and after. */
export const GroupPreviewMember = z.strictObject({
  value: ValueId,
  name: Name,
  room: RoomId.nullable(),
  change: z.enum(['kept', 'added', 'removed', 'moved']),
  before: GroupMemberWrite,
  after: GroupMemberWrite,
});
export type GroupPreviewMember = z.infer<typeof GroupPreviewMember>;

/**
 * A rule the change touches, and how many of the group's members that concerns. `held`: it writes through the group
 * and would reach a member it didn't; it stays held, writing nothing new, until a person checks it and switches it off
 * and on. `narrowed`: it stops writing members that leave. `reads_changed`: it reads the group's helper, which takes the
 * new members. Never `runs`: no change here lets a rule write more by itself.
 */
export const GroupPreviewRule = z.strictObject({
  rule: RuleId,
  name: Name,
  effect: z.enum(['held', 'narrowed', 'reads_changed']),
  members: z.int().min(1).max(1_000_000),
});
export type GroupPreviewRule = z.infer<typeof GroupPreviewRule>;

/** What happens to the group's helper: nothing, made, redefined with the new members, or removed. */
export const GroupPreviewReads = z.strictObject({
  before: HelperValueId.nullable(),
  after: HelperValueId.nullable(),
  helper: z.enum(['unchanged', 'installed', 'updated', 'removed']),
});
export type GroupPreviewReads = z.infer<typeof GroupPreviewReads>;

interface PreviewShape {
  readonly change: GroupChange;
  readonly group: GroupRef | null;
  readonly version: number | null;
  readonly members: readonly GroupPreviewMember[];
  readonly membersMore: number;
  readonly writes: { readonly gained: number; readonly lost: number };
  readonly reads: GroupPreviewReads;
  readonly rules: readonly GroupPreviewRule[];
  readonly rulesMore: number;
}

const gains = (m: GroupPreviewMember) => m.after === 'allowed' && m.before !== 'allowed';
const loses = (m: GroupPreviewMember) => m.before === 'allowed' && m.after !== 'allowed';

/**
 * Whether a preview says what its change does, member by member: a member is only written after it was before when the
 * owner approves its pending write (`approve`) or adds it (`create`, `edit`); nothing becomes pending; a member that
 * leaves is not written; the counts of writes gained and lost cover the members listed (equal them when all are); a
 * rule is held only when writes are gained, narrowed only when they are lost, and reads anew only when the helper is
 * redefined; a new group touches no rule and a removed one keeps none.
 */
export function groupPreviewHolds(p: PreviewShape): boolean {
  const { change } = p;
  const kind = change.kind;
  if (kind === 'create') {
    if (p.group !== null || p.version !== null || p.rules.length > 0 || p.rulesMore > 0) return false;
    if (p.reads.before !== null) return false;
    if (!p.members.every((m) => m.change === 'added' && m.before === 'none' && m.after === 'allowed'))
      return false;
    if (p.members.length + p.membersMore !== change.members.length) return false;
  } else if (p.group !== change.group || p.version !== change.version) return false;
  if (p.members.length === 0) return false;
  for (const m of p.members) {
    if (gains(m)) {
      const approved = kind === 'approve' && m.before === 'pending';
      const added = (kind === 'create' || kind === 'edit') && m.change === 'added';
      if (!approved && !added) return false;
    }
    if (m.after === 'pending' && !(kind === 'edit' && m.before === 'pending')) return false;
    if (m.change === 'removed' && m.after !== 'none') return false;
    if (kind === 'approve' && m.before === 'pending' && m.after !== 'allowed') return false;
    if (kind === 'remove' && m.after !== 'none') return false;
    if (kind === 'edit' && m.change === 'added' && !change.add.includes(m.value)) return false;
    if (kind === 'edit' && m.change === 'removed' && !change.remove.includes(m.value)) return false;
  }
  const gained = p.members.filter(gains).length;
  const lost = p.members.filter(loses).length;
  const listed = p.membersMore === 0;
  if (listed && (p.writes.gained !== gained || p.writes.lost !== lost)) return false;
  if (p.writes.gained < gained || p.writes.lost < lost) return false;
  if (kind === 'remove' && (p.reads.after !== null || p.rules.length > 0 || p.rulesMore > 0)) return false;
  const { before, after, helper } = p.reads;
  if (helper === 'unchanged' && before !== after) return false;
  if (helper === 'installed' && !(before === null && after !== null)) return false;
  if (helper === 'updated' && (before === null || after === null)) return false;
  if (helper === 'removed' && !(before !== null && after === null)) return false;
  for (const r of p.rules) {
    if (r.effect === 'held' && p.writes.gained === 0) return false;
    if (r.effect === 'narrowed' && p.writes.lost === 0) return false;
    if (r.effect === 'reads_changed' && p.reads.helper !== 'updated') return false;
  }
  return true;
}

/* The call ------------------------------------------------------------------------------------------------------- */

/** The most rows one page of groups holds; fewer when more wouldn't fit one message. */
export const GROUPS_PAGE_MAX = 40;
/** The fewest rows a page holds while more are left, whatever their names. */
export const GROUPS_PAGE_MIN = 32;
/** The most members one page holds, and the fewest while more are left. */
export const GROUP_MEMBERS_PAGE_MAX = 64;
export const GROUP_MEMBERS_PAGE_MIN = 48;
/** The most members and rules a group's detail lists; the rest are counted (and paged with `members`). */
export const GROUP_DETAIL_MEMBERS_MAX = 32;
export const GROUP_DETAIL_RULES_MAX = 16;
/** The most members and rules a preview lists, those the change touches first; the rest are counted. */
export const GROUP_PREVIEW_MEMBERS_MAX = 48;
export const GROUP_PREVIEW_RULES_MAX = 16;

const Limit = z.int().min(1).max(GROUPS_PAGE_MAX).default(GROUPS_PAGE_MAX);
const MembersLimit = z.int().min(1).max(GROUP_MEMBERS_PAGE_MAX).default(GROUP_MEMBERS_PAGE_MAX);

export const GroupsInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('summary') }),
  /** Groups waiting for a review first, then by source and name. Filters narrow it, never widen it. */
  z.strictObject({
    action: z.literal('groups'),
    source: GroupSource.optional(),
    room: RoomId.optional(),
    attention: z.literal(true).optional(),
    limit: Limit,
    after: MoveInCursor.optional(),
  }),
  z.strictObject({ action: z.literal('group'), group: GroupRef }),
  /** One group's members: changes first (added, removed, moved), then pending writes, then by name. */
  z.strictObject({
    action: z.literal('members'),
    group: GroupRef,
    change: z.enum(['added', 'removed', 'moved']).optional(),
    limit: MembersLimit,
    after: MoveInCursor.optional(),
  }),
  /** The owner's: what the change does, and its token. Changes nothing. */
  z.strictObject({ action: z.literal('preview'), revision: SetupRevision, change: GroupChange }),
  /** The owner's: make the change a preview showed, once, while its token holds and nothing changed since. */
  z.strictObject({ action: z.literal('confirm'), confirm: SetupConfirm, request: RequestId }),
]);
export type GroupsInput = z.infer<typeof GroupsInput>;
export type GroupPreviewInput = Extract<GroupsInput, { action: 'preview' }>;

/**
 * Why the call didn't answer or change. As channel review's: something changed since the revision or the group's
 * version named (`stale`); a token that holds no more (`expired`), that this box never gave this owner for this call
 * or that was used (`unknown_confirm`); a request id that already made a different change (`request_reused`); a route
 * it may not come by (`route`); a group or value this Home box doesn't know (`unknown_ref`). And its own: an imported
 * group changes only with its source (`not_local`); nothing waits for a review (`nothing_to_review`); the review record
 * can't be read, so nothing is approved until Bring in writes it again (`unreadable`); a member Home may not write now
 * (`not_writable`: a guess, a tie, a sensor, a helper); a value already in the group or not in it
 * (`already_member`, `not_member`); a group left without members (`empty`); a reading without two to sixteen inputs
 * (`no_reading`); a name another local group has (`name_taken`); a helper word the home uses (`word_taken`); a group or
 * reading that enabled rules or scenes still use (`in_use`); as many local groups or members as a box keeps (`full`).
 * Nothing was changed; `revision` is the one now.
 */
export const GROUPS_REFUSALS = [
  'stale',
  'expired',
  'unknown_confirm',
  'request_reused',
  'route',
  'unknown_ref',
  'not_local',
  'nothing_to_review',
  'unreadable',
  'not_writable',
  'already_member',
  'not_member',
  'empty',
  'no_reading',
  'name_taken',
  'word_taken',
  'in_use',
  'full',
] as const;
export const GroupsRefusal = z.enum(GROUPS_REFUSALS);
export type GroupsRefusal = z.infer<typeof GroupsRefusal>;

export const GroupsOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('summary'), summary: GroupsSummary }),
  z
    .strictObject({
      status: z.literal('groups'),
      revision: SetupRevision,
      rows: z.array(GroupRow).max(GROUPS_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => unique(p.rows.map((r) => r.group)), 'each group once')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('group'),
      revision: SetupRevision,
      group: GroupRow,
      members: z.array(GroupMember).max(GROUP_DETAIL_MEMBERS_MAX),
      membersMore: Count,
      effects: z.array(GroupEffect).max(GroupAction.options.length),
      rules: z.array(GroupRule).max(GROUP_DETAIL_RULES_MAX),
      rulesMore: Count,
      next: z.array(GroupNextAction).max(GROUP_NEXT_MAX),
    })
    .refine(
      (d) => d.members.length + d.membersMore === d.group.members.total,
      'every member, listed or counted',
    )
    .refine((d) => unique(d.members.flatMap((m) => (m.value ? [m.value] : []))), 'each value once')
    .refine((d) => unique(d.effects.map((e) => e.action)), 'each action once')
    .refine((d) => d.rules.length + d.rulesMore === d.group.rules, 'every rule, listed or counted')
    .refine((d) => unique(d.rules.map((r) => r.rule)), 'each rule once')
    .refine((d) => d.rules.filter((r) => r.state === 'held').length <= d.group.held, 'counts add up')
    .refine((d) => unique(d.next), 'each step once')
    .refine(
      (d) =>
        !(d.group.writes.pending > 0 && (d.group.review === 'new' || d.group.review === 'changed')) ||
        d.next.includes('approve'),
      'a pending write is approved first',
    )
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('members'),
      revision: SetupRevision,
      group: GroupRef,
      version: GroupVersion,
      members: z.array(GroupMember).max(GROUP_MEMBERS_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => unique(p.members.flatMap((m) => (m.value ? [m.value] : []))), 'each value once')
    .refine(fitsHomePage),
  /** What the change does, the members it touches first (the rest counted), and the token to make it. */
  z
    .strictObject({
      status: z.literal('preview'),
      revision: SetupRevision,
      change: GroupChange,
      /** The group and the version the token is bound to; null for a group not made yet. */
      group: GroupRef.nullable(),
      version: GroupVersion.nullable(),
      confirm: SetupConfirm,
      expires: Timestamp,
      members: z.array(GroupPreviewMember).max(GROUP_PREVIEW_MEMBERS_MAX),
      membersMore: Count,
      writes: z.strictObject({ gained: Count, lost: Count }),
      reads: GroupPreviewReads,
      rules: z.array(GroupPreviewRule).max(GROUP_PREVIEW_RULES_MAX),
      rulesMore: Count,
    })
    .refine((p) => unique(p.members.map((m) => m.value)), 'each value once')
    .refine((p) => unique(p.rules.map((r) => r.rule)), 'each rule once')
    .refine(groupPreviewHolds, 'the preview says what the change does')
    .refine(fitsHomePage),
  /**
   * The owner's change was made (or, `again`, already was by this request), with the group and the summary now: null
   * after `remove`. A first `approve` or `create` leaves nothing waiting.
   */
  z
    .strictObject({
      status: z.literal('saved'),
      request: RequestId,
      again: z.boolean(),
      change: z.enum(['approve', 'create', 'edit', 'remove']),
      group: GroupRow.nullable(),
      summary: GroupsSummary,
    })
    .refine((s) => (s.change === 'remove') === (s.group === null), 'a removed group is gone')
    .refine((s) => s.change !== 'create' || s.group?.source === 'local', 'the owner makes a local group')
    .refine(
      (s) =>
        s.again ||
        !(s.change === 'approve' || s.change === 'create') ||
        (s.group?.review === 'reviewed' && s.group.writes.pending === 0),
      'an approval leaves nothing waiting',
    ),
  z.strictObject({ status: z.literal('refused'), why: GroupsRefusal, revision: SetupRevision }),
]);
export type GroupsOutput = z.infer<typeof GroupsOutput>;
export type GroupPreview = Extract<GroupsOutput, { status: 'preview' }>;

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

/** The Home box's own state a preview is checked against. */
export interface GroupPreviewBox {
  readonly revision: number;
  readonly record: 'ok' | 'unreadable';
  /** The group the change names, as the Home box holds it now: null for one it doesn't know, and for `create`. */
  readonly group: GroupRow | null;
  /** A local group's member values now; empty for the others. */
  readonly members: readonly string[];
  /** Whether Home may write a value now (an exact match with one writer), only reads it, or doesn't know it. */
  readonly value: (value: string) => 'writes' | 'reads' | 'unknown';
  /** Whether another local group than `except` has the name, compared as the Home box shows names. */
  readonly nameTaken: (name: string, except: string | null) => boolean;
  /** Whether a helper other than this group's has the word. */
  readonly wordTaken: (word: string) => boolean;
  /** The local groups the Home box keeps now. */
  readonly local: number;
  /** Whether enabled rules or scenes write through the group, and whether enabled rules read its helper. */
  readonly inUse: { readonly writes: boolean; readonly reads: boolean };
}

/**
 * What the Home box does with a preview, checked in this order. A preview changes nothing either way.
 *
 * 1. A revision changed since: `stale`. An approval while the review record can't be read: `unreadable`.
 * 2. A group it doesn't know: `unknown_ref`; another version than the one named: `stale`.
 * 3. `approve` with nothing new or changed: `nothing_to_review`. `edit` or `remove` of an imported group: `not_local`.
 * 4. `remove` of a group enabled rules or scenes use: `in_use`.
 * 5. `create` and `edit`: a value it doesn't know (`unknown_ref`) or may not write (`not_writable`), one already in
 *    the group (`already_member`) or not in it (`not_member`), a group left without members (`empty`) or with more than
 *    `LOCAL_GROUP_MEMBERS_MAX` (`full`), a reading without two to sixteen inputs (`no_reading`), removing or renaming a
 *    reading enabled rules read (`in_use`), a name another local group has (`name_taken`), a helper word the home uses
 *    (`word_taken`), and for `create` a box that keeps `LOCAL_GROUPS_MAX` already (`full`).
 */
export function groupPreviewCheck(
  input: GroupPreviewInput,
  box: GroupPreviewBox,
): { readonly do: 'preview' } | { readonly do: 'refuse'; readonly why: GroupsRefusal } {
  const refuse = (why: GroupsRefusal) => ({ do: 'refuse', why }) as const;
  const { change } = input;
  if (input.revision !== box.revision) return refuse('stale');
  if (change.kind === 'approve' && box.record === 'unreadable') return refuse('unreadable');
  const group = change.kind === 'create' ? null : box.group;
  if (change.kind !== 'create') {
    if (group === null || group.group !== change.group) return refuse('unknown_ref');
    if (group.version !== change.version) return refuse('stale');
  }
  if (change.kind === 'approve')
    return group?.review === 'new' || group?.review === 'changed'
      ? { do: 'preview' }
      : refuse('nothing_to_review');
  if (group !== null && group.source !== 'local') return refuse('not_local');
  if (change.kind === 'remove')
    return box.inUse.writes || box.inUse.reads ? refuse('in_use') : { do: 'preview' };

  const adding = change.kind === 'create' ? change.members : change.add;
  for (const value of adding) {
    const may = box.value(value);
    if (may === 'unknown') return refuse('unknown_ref');
    if (may !== 'writes') return refuse('not_writable');
  }
  const now = new Set(change.kind === 'create' ? [] : box.members);
  if (adding.some((v) => now.has(v))) return refuse('already_member');
  const removing = change.kind === 'edit' ? change.remove : [];
  if (removing.some((v) => !now.has(v))) return refuse('not_member');
  const count = now.size + adding.length - removing.length;
  if (count === 0) return refuse('empty');
  if (count > LOCAL_GROUP_MEMBERS_MAX) return refuse('full');
  const reading =
    change.kind === 'create'
      ? change.reads
      : change.reads === undefined
        ? group?.reads
          ? 'kept'
          : null
        : change.reads;
  if (reading !== null && (count < 2 || count > DERIVED_INPUTS_MAX)) return refuse('no_reading');
  if (change.kind === 'edit' && change.reads !== undefined && group?.reads && box.inUse.reads) {
    const same = change.reads !== null && `helper.${change.reads.helper}` === group.reads;
    if (!same) return refuse('in_use');
  }
  if (change.name !== undefined && box.nameTaken(change.name, group?.group ?? null))
    return refuse('name_taken');
  const word = reading !== null && reading !== 'kept' ? reading.helper : null;
  if (word !== null && `helper.${word}` !== group?.reads && box.wordTaken(word)) return refuse('word_taken');
  if (change.kind === 'create' && box.local >= LOCAL_GROUPS_MAX) return refuse('full');
  return { do: 'preview' };
}

/**
 * What the Home box does with a confirmation, checked in this order, so a lost answer is safe to ask again and a token
 * works once: first as channel review's confirmation (`setupConfirmCheck`: the same request again is `again`, another
 * token with that request id `request_reused`, a used, foreign or unknown token `unknown_confirm`, a late one
 * `expired`, a changed revision `stale`); then the binding of the preview, `bound`, which the Home box makes from the
 * group's version and its exact members, their rooms and what Home may write through it (for `create`, the chosen
 * values and their writers). Any difference is `stale`: the owner previews again. Only `apply` changes anything.
 */
export function groupConfirmCheck(
  input: { readonly confirm: SetupConfirm; readonly request: RequestId },
  box: {
    readonly now: number;
    readonly revision: number;
    readonly person: string;
    readonly pending: {
      readonly confirm: string;
      readonly person: string;
      readonly revision: number;
      readonly expires: number;
      readonly bound: string;
    } | null;
    readonly earlier: string | null;
    /** The binding of the same group or values as the Home box holds them now. */
    readonly bound: string;
  },
):
  | { readonly do: 'apply' }
  | { readonly do: 'again' }
  | { readonly do: 'refuse'; readonly why: 'request_reused' | 'unknown_confirm' | 'expired' | 'stale' } {
  const first = setupConfirmCheck(input, box);
  if (first.do !== 'apply') return first;
  return box.pending?.bound === box.bound ? first : { do: 'refuse', why: 'stale' };
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/**
 * What an app shows from an answer it holds for one Home box, at the minor agreed with that box: below 2.26 nothing new
 * (`older`); otherwise as channel review (`setupView`): nothing for anyone but the owner, on a route the call may not
 * come by, or from an answer that doesn't read or comes from the future; else the summary, with the owner's choices
 * only while connected and current.
 */
export function groupsView(minor: number, data: unknown, now: number, asker: ChannelSetupAsker) {
  if (!Number.isSafeInteger(minor) || minor < HOME_GROUPS_MINOR) return { view: 'older' } as const;
  const read = GroupsOutput.safeParse(data);
  const summary =
    read.success && (read.data.status === 'summary' || read.data.status === 'saved')
      ? read.data.summary
      : null;
  return setupView(minor, summary, now, asker);
}

/** A preview an app keeps for one Home box until the owner confirms it. */
export interface HeldGroupPreview {
  readonly box: string;
  readonly confirm: SetupConfirm;
  readonly expires: string;
}

/**
 * The confirmation to send for a held preview: only to the box that gave it, at most once, while it holds; null
 * otherwise. After `stale`, `expired` or `unknown_confirm` the app reads again and the owner previews again.
 */
export function groupsConfirmInput(
  held: HeldGroupPreview | null,
  to: { readonly box: string },
  now: number,
  request: RequestId,
): { readonly action: 'confirm'; readonly confirm: SetupConfirm; readonly request: RequestId } | null {
  if (held === null || held.box !== to.box) return null;
  if (!SetupConfirm.safeParse(held.confirm).success || !RequestId.safeParse(request).success) return null;
  const expires = Date.parse(held.expires);
  if (!Number.isFinite(now) || !(now < expires)) return null;
  return { action: 'confirm', confirm: held.confirm, request };
}
