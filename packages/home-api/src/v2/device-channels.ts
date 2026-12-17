/**
 * Home API 2.25: what stands behind each value Home may write (`devices.channels`), and setting up local push devices
 * (`push.setup`, `push-setup.ts`). Each is one call with an `action` in and a `status` out, for the owner alone.
 *
 * - **One value, one physical channel.** For every value Home may write the owner reads the hardware and gang behind
 *   it, as the Home box's own references (`pr_…` for a radio, `po_…` for an output), never an address, a MAC, a node
 *   number, a topic or a bridge's resource id; how sure the match is (an explicit physical identity, or only a guess,
 *   which never allows a write); its direction, unit, value type, step, range and states; how Home learns its state; how
 *   fresh its reading is; and who writes it.
 * - **One writer per output.** A bridge's copy of a radio Home reaches natively stays read-only: the more native route
 *   writes, and nobody chooses that. When one radio is found through two routes of equal rank, or two device records
 *   claim one gang, nobody writes it until the owner chooses (`tie`). The owner confirms one writer or revokes the one
 *   they chose, and only for such a tie. Both go in two steps: a preview (`writer.preview`) lists every value and gang
 *   the choice touches and every rule that writes them, with a token that holds for `SETUP_CONFIRM_SECONDS`; the
 *   confirmation (`writer.confirm`) names that token and a request id. A choice lapses when any claimant changes.
 * - **Approvals to revisit.** A rule pins the channels it writes when it is switched on. The owner reads every enabled
 *   rule whose pin no longer holds (a device removed or replaced, a channel changed, its writer changed or still
 *   unconfirmed), with the steps that are safe to take next. Nothing here switches a rule on, raises a grant or
 *   re-approves anything: a rule the owner's choice lets write again stays held until a person checks it and switches
 *   it off and on (`rules.switch`).
 *
 * Everything is answered from the Home box's own store, only to the owner in their own session on the home network or
 * the box's own Link (`channelSetupRouteAllowed`), never through a Whombat's relay, and never to a linked Whombat's
 * screen or assistant. Refusals are answers of the call (`refused`), so no new error reaches an older app, and the call
 * is unknown below 2.25. Changes reach the owner as `changed` with `devices` and `rules` (2.0's and 2.1's).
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
  StateWord,
  Timestamp,
  Unit,
  ValueId,
} from '../common.js';
import { RequestId } from '../control.js';
import { MoveInCursor } from './move-in.js';
import type { HomeRole } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings channel review and local push setup (`devices.channels`, `push.setup`). */
export const HOME_CHANNEL_SETUP_MINOR = 25;

/**
 * The routes both calls may come by, reads included: the home network and the box's own Link. What stands behind a
 * value and how the home's devices connect stay the household's own, so nothing of it goes through a Whombat's relay.
 */
export const CHANNEL_SETUP_ROUTES = ['home_network', 'own_link'] as const satisfies readonly HomeRoute[];
export function channelSetupRouteAllowed(route: HomeRoute): boolean {
  return (CHANNEL_SETUP_ROUTES as readonly HomeRoute[]).includes(route);
}

/* References ----------------------------------------------------------------------------------------------------- */

/**
 * The Home box's own references, random, made once and kept: a physical radio, a physical output (a gang of a
 * device), and a tie between routes or records of equal rank. They name no hardware, and another Home box knows none.
 */
export const PhysicalRadioRef = z.string().regex(/^pr_[a-z2-7]{16}$/);
export type PhysicalRadioRef = z.infer<typeof PhysicalRadioRef>;
export const PhysicalOutputRef = z.string().regex(/^po_[a-z2-7]{16}$/);
export type PhysicalOutputRef = z.infer<typeof PhysicalOutputRef>;
export const WriterTieRef = z.string().regex(/^pt_[a-z2-7]{16}$/);
export type WriterTieRef = z.infer<typeof WriterTieRef>;

/** The revision of what a call shows: it goes up with any change to the equipment, a writer choice or an approval. */
export const SetupRevision = z.int().min(1).max(1_000_000_000);
export type SetupRevision = z.infer<typeof SetupRevision>;

/**
 * A preview's token: random, single-use, for the owner who asked, the change previewed and the revision it was made at.
 * Another preview of the same call replaces it.
 */
export const SetupConfirm = z.string().regex(/^[a-f0-9]{64}$/);
export type SetupConfirm = z.infer<typeof SetupConfirm>;
/** How long a preview's token holds. */
export const SETUP_CONFIRM_SECONDS = 300;

/* A channel ------------------------------------------------------------------------------------------------------ */

/**
 * The protocol a device record reaches its hardware by. `mqtt` and `esphome` are local push devices (`push.setup`);
 * `connector` a ready-made or learned connector; `other` a route that names no hardware (a meter's serial port).
 */
export const CHANNEL_PROTOCOLS = [
  'zigbee',
  'hue',
  'matter',
  'connector',
  'mqtt',
  'esphome',
  'shelly',
  'homewizard',
  'knx',
  'modbus',
  'other',
] as const;
export const ChannelProtocol = z.enum(CHANNEL_PROTOCOLS);
export type ChannelProtocol = z.infer<typeof ChannelProtocol>;

/**
 * The rank of a route to a radio, the more native first: Zigbee, then Hue, then Matter, then a connector or a local
 * push device. A lower rank writes and the others are read-only; only routes of equal rank tie. Null for a protocol
 * that names no radio. KNX group addresses and Modbus registers are shared on purpose and never tie.
 */
export function channelRouteRank(protocol: ChannelProtocol): number | null {
  switch (protocol) {
    case 'zigbee':
      return 1;
    case 'hue':
      return 2;
    case 'matter':
      return 3;
    case 'connector':
    case 'mqtt':
    case 'esphome':
      return 4;
    default:
      return null;
  }
}

/** The protocols whose gangs two device records can both claim: each names its hardware's output itself. */
export const OUTPUT_PROTOCOLS = [
  'zigbee',
  'hue',
  'matter',
  'connector',
  'mqtt',
  'esphome',
  'shelly',
  'homewizard',
] as const satisfies readonly ChannelProtocol[];

/** One gang of a multi-gang device, numbered from 1 by the Home box (never the device's own channel or endpoint). */
export const ChannelGang = z
  .strictObject({ number: z.int().min(1).max(64), of: z.int().min(2).max(64) })
  .refine((g) => g.number <= g.of, 'a gang of the device');
export type ChannelGang = z.infer<typeof ChannelGang>;

/**
 * How Home knows the hardware. `match`: `exact` when an explicit physical identity matched (a radio, a MAC, a node, a
 * connector's key), `inferred` when only something weaker did (a name, an imported entity), `none` when nothing
 * physical is known; only `exact` ever allows a write. `hardware`: whether the driver reported the hardware's identity
 * (never the identity itself). `interview`: whether the endpoint and property are pinned by an interview (Zigbee,
 * Matter). `swaps`: reviewed equipment swaps since the first hardware.
 */
export const ChannelIdentity = z.strictObject({
  match: z.enum(['exact', 'inferred', 'none']),
  hardware: z.enum(['reported', 'pending', 'none']),
  interview: z.enum(['done', 'pending', 'not_needed']),
  radio: PhysicalRadioRef.nullable(),
  output: PhysicalOutputRef.nullable(),
  gang: ChannelGang.nullable(),
  swaps: Count,
});
export type ChannelIdentity = z.infer<typeof ChannelIdentity>;

/** The most state words one channel lists. */
export const CHANNEL_STATES_MAX = 16;

/** The terms a rule's approval pins: any change to them stops that rule's writes until someone approves it again. */
export const ChannelTerms = z
  .strictObject({
    direction: z.enum(['read', 'write', 'read_write']),
    valueType: z.enum(['boolean', 'number', 'state', 'colour', 'unknown']),
    unit: Unit.nullable(),
    step: z.number().positive().max(1_000_000).nullable(),
    range: z.strictObject({ min: z.number(), max: z.number() }).nullable(),
    states: z.array(StateWord).max(CHANNEL_STATES_MAX).nullable(),
    /** How Home learns the state: the device reports it, Home polls it, never, or not known yet. */
    feedback: z.enum(['reported', 'polled', 'none', 'unknown']),
  })
  .refine((t) => t.range === null || t.range.min < t.range.max, 'min below max')
  .refine((t) => (t.valueType === 'state') === (t.states !== null), 'states are a state value’s')
  .refine((t) => t.states === null || new Set(t.states).size === t.states.length, 'each state once');
export type ChannelTerms = z.infer<typeof ChannelTerms>;

/**
 * How current the value's reading is: `available` (a fresh reading), `stale` (a polled device missed its polls),
 * `unknown` (no reading yet) or `unavailable` (the device is gone or offline). `at`: when the last reading arrived.
 * Freshness never pins an approval: a light left alone reports nothing for hours.
 */
export const ChannelFreshness = z
  .strictObject({
    availability: z.enum(['available', 'stale', 'unknown', 'unavailable']),
    at: Timestamp.nullable(),
  })
  .refine(
    (f) => (f.availability === 'available' || f.availability === 'stale') === (f.at !== null),
    'a reading has a time',
  );
export type ChannelFreshness = z.infer<typeof ChannelFreshness>;

/**
 * Who writes the value, as one writer per physical output:
 *
 * - `writes`: this device record writes it, alone.
 * - `read_only`: it doesn't: the channel only reads (`reads_only`), the match is only a guess (`inferred`), or the
 *   device sends nothing (`sends_nothing`).
 * - `secondary`: a more native route to the same radio writes it (`writer`); nobody chooses that.
 * - `tie`: equal routes or records claim it and the owner hasn't chosen: nobody writes it.
 * - `chosen`: the owner chose this record in its tie. `not_chosen`: the owner chose another (`writer`).
 */
export const ChannelWriter = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('writes') }),
  z.strictObject({ state: z.literal('read_only'), why: z.enum(['reads_only', 'inferred', 'sends_nothing']) }),
  z.strictObject({ state: z.literal('secondary'), writer: DeviceId }),
  z.strictObject({ state: z.literal('tie'), tie: WriterTieRef }),
  z.strictObject({ state: z.literal('chosen'), tie: WriterTieRef }),
  z.strictObject({ state: z.literal('not_chosen'), tie: WriterTieRef, writer: DeviceId }),
]);
export type ChannelWriter = z.infer<typeof ChannelWriter>;
export type ChannelWriterState = ChannelWriter['state'];
export const CHANNEL_WRITER_STATES = [
  'writes',
  'read_only',
  'secondary',
  'tie',
  'chosen',
  'not_chosen',
] as const satisfies readonly ChannelWriterState[];

/** Whether Home may write the value now through this record. */
export function channelWrites(writer: ChannelWriter): boolean {
  return writer.state === 'writes' || writer.state === 'chosen';
}

/** One value, as a page shows it. */
export const ChannelRow = z
  .strictObject({
    value: ValueId,
    device: DeviceId,
    /** The device's name: text to show, never an instruction. */
    name: Name,
    room: RoomId.nullable(),
    protocol: ChannelProtocol,
    identity: ChannelIdentity,
    terms: ChannelTerms,
    fresh: ChannelFreshness,
    writer: ChannelWriter,
    /** Enabled rules that write it, and those of them whose approval of it no longer holds. */
    rules: Count,
    held: Count,
  })
  .refine((c) => deviceOfValue(c.value) === c.device, 'a value of its device')
  .refine((c) => c.held <= c.rules, 'counts add up')
  .refine(
    (c) => !channelWrites(c.writer) || (c.identity.match === 'exact' && c.terms.direction !== 'read'),
    'only an exact match of a writable channel writes',
  )
  .refine(
    (c) =>
      !(c.writer.state === 'secondary' || c.writer.state === 'not_chosen') || c.writer.writer !== c.device,
    'another record writes it',
  )
  .refine(
    (c) =>
      !(c.writer.state === 'tie' || c.writer.state === 'chosen' || c.writer.state === 'not_chosen') ||
      c.identity.radio !== null ||
      c.identity.output !== null,
    'a tie is over a radio or an output',
  );
export type ChannelRow = z.infer<typeof ChannelRow>;

/* Ties ----------------------------------------------------------------------------------------------------------- */

/** The most records one tie lists. */
export const TIE_CLAIMANTS_MAX = 8;

/** A device record that claims the radio or the output, and how many of its values the tie covers. */
export const TieClaimant = z.strictObject({
  device: DeviceId,
  name: Name,
  room: RoomId.nullable(),
  protocol: ChannelProtocol,
  values: z.int().min(1).max(64),
  availability: ChannelFreshness.shape.availability,
});
export type TieClaimant = z.infer<typeof TieClaimant>;

/** Whether the claimants may tie at all: equal rank over a radio, or the same protocol over an output. */
export function claimantsTie(scope: 'radio' | 'output', claimants: readonly { protocol: ChannelProtocol }[]) {
  const first = claimants[0];
  if (!first || claimants.length < 2) return false;
  if (scope === 'radio') {
    const rank = channelRouteRank(first.protocol);
    return rank !== null && claimants.every((c) => channelRouteRank(c.protocol) === rank);
  }
  return (
    (OUTPUT_PROTOCOLS as readonly ChannelProtocol[]).includes(first.protocol) &&
    claimants.every((c) => c.protocol === first.protocol)
  );
}

/**
 * One radio found through equal routes (`radio`), or one gang claimed by two device records (`output`). `waiting`:
 * nobody writes it; `lapsed` when the owner had chosen and a claimant changed since. `chosen`: the record the owner
 * chose writes it and the others read. `values`: every value and gang the tie covers, `rules` the enabled rules that
 * write any of them.
 */
export const WriterTie = z
  .strictObject({
    tie: WriterTieRef,
    scope: z.enum(['radio', 'output']),
    state: z.enum(['waiting', 'chosen']),
    lapsed: z.boolean(),
    claimants: z.array(TieClaimant).min(2).max(TIE_CLAIMANTS_MAX),
    values: Count,
    rules: Count,
    chosen: z.strictObject({ device: DeviceId, by: Name, at: Timestamp }).nullable(),
  })
  .refine((t) => new Set(t.claimants.map((c) => c.device)).size === t.claimants.length, 'each record once')
  .refine((t) => claimantsTie(t.scope, t.claimants), 'only equal routes tie')
  .refine((t) => (t.state === 'chosen') === (t.chosen !== null), 'a chosen tie names its writer')
  .refine((t) => t.state === 'waiting' || !t.lapsed, 'only a waiting tie lapsed')
  .refine(
    (t) => t.chosen === null || t.claimants.some((c) => c.device === t.chosen?.device),
    'one of its claimants',
  )
  .refine((t) => t.values >= t.claimants.reduce((n, c) => n + c.values, 0), 'counts add up');
export type WriterTie = z.infer<typeof WriterTie>;

/* Approvals to revisit ------------------------------------------------------------------------------------------- */

/**
 * Why a rule's approval of a value no longer holds: the device was removed or replaced, the channel's terms changed, the
 * owner's writer choice changed since, another route or record writes the output, or its tie waits for the owner.
 */
export const APPROVAL_REASONS = [
  'device_removed',
  'device_replaced',
  'channel_changed',
  'writer_changed',
  'another_writer',
  'writer_unconfirmed',
] as const;
export const ApprovalReason = z.enum(APPROVAL_REASONS);
export type ApprovalReason = z.infer<typeof ApprovalReason>;

/**
 * Steps that are safe to take next. Each opens a call that already exists with its own checks; none switches a rule
 * on, raises a grant or re-approves by itself.
 *
 * - `choose_writer`: choose the writer of a tie (`devices.channels`, the owner's).
 * - `check_rule`: compare what the rule would do now (`rules.check`). `edit_rule`: point it at the right value
 *   (`rules.workshop`).
 * - `reapprove`: after checking, a person switches the rule off and on (`rules.switch`), which pins its channels anew.
 * - `add_device`: add the replacement Home found (`discovery`).
 */
export const CHANNEL_NEXT = {
  choose_writer: { call: 'devices.channels', need: 'owner' },
  check_rule: { call: 'rules.check', need: 'admin' },
  edit_rule: { call: 'rules.workshop', need: 'admin' },
  reapprove: { call: 'rules.switch', need: 'admin' },
  add_device: { call: 'discovery', need: 'admin' },
} as const satisfies Record<string, { call: string; need: Exclude<HomeRole, 'member'> }>;
export const CHANNEL_NEXT_ACTIONS = Object.keys(CHANNEL_NEXT) as (keyof typeof CHANNEL_NEXT)[];
export const ChannelNextAction = z.enum(
  CHANNEL_NEXT_ACTIONS as [keyof typeof CHANNEL_NEXT, ...(keyof typeof CHANNEL_NEXT)[]],
);
export type ChannelNextAction = z.infer<typeof ChannelNextAction>;

/** The most values one approval row names; the rest are counted. */
export const APPROVAL_VALUES_MAX = 16;

/** A value of the rule whose approval no longer holds; `scene` when the rule reaches it through a scene's member. */
export const ApprovalValue = z.strictObject({
  value: ValueId,
  scene: SceneId.nullable(),
  why: ApprovalReason,
});
export type ApprovalValue = z.infer<typeof ApprovalValue>;

/** An enabled rule whose approval no longer covers every value it writes; its writes to those values are refused. */
export const ChannelApproval = z
  .strictObject({
    rule: RuleId,
    name: Name,
    values: z.array(ApprovalValue).min(1).max(APPROVAL_VALUES_MAX),
    valuesMore: Count,
    next: z.array(ChannelNextAction).min(1).max(3),
  })
  .refine((a) => new Set(a.next).size === a.next.length, 'each step once')
  .refine(
    (a) => !a.values.some((v) => v.why === 'writer_unconfirmed') || a.next.includes('choose_writer'),
    'a waiting tie is chosen first',
  )
  .refine(
    (a) => new Set(a.values.map((v) => `${v.value}|${v.scene ?? ''}`)).size === a.values.length,
    'each value once',
  );
export type ChannelApproval = z.infer<typeof ChannelApproval>;

/* The summary ---------------------------------------------------------------------------------------------------- */

export const ChannelSummary = z
  .strictObject({
    revision: SetupRevision,
    /** When the Home box worked this out. */
    checked: Timestamp,
    /** Every value with a channel, those Home may write now, those read-only, guessed and written by another route. */
    values: Count,
    writes: Count,
    readOnly: Count,
    inferred: Count,
    secondary: Count,
    unavailable: Count,
    stale: Count,
    ties: z.strictObject({ waiting: Count, lapsed: Count, chosen: Count }),
    /** Enabled rules whose approval no longer holds. */
    held: Count,
  })
  .refine(
    (s) =>
      s.ties.lapsed <= s.ties.waiting &&
      s.writes + s.readOnly <= s.values &&
      s.inferred <= s.readOnly &&
      [s.secondary, s.unavailable, s.stale].every((n) => n <= s.values),
    'counts add up',
  );
export type ChannelSummary = z.infer<typeof ChannelSummary>;

/* The call ------------------------------------------------------------------------------------------------------- */

/** The most rows one page holds; fewer when more wouldn't fit one message. */
export const CHANNELS_PAGE_MAX = 50;
/** The fewest rows a page holds while more are left, whatever their names. */
export const CHANNELS_PAGE_MIN = 20;
/** Ties list up to eight records each, so a page of ties holds fewer. */
export const TIES_PAGE_MAX = 20;
export const TIES_PAGE_MIN = 12;
/** Each approval names up to sixteen values, so a page of approvals holds fewer too. */
export const APPROVALS_PAGE_MAX = 32;
export const APPROVALS_PAGE_MIN = 16;
/** The most values, rules and scenes a preview or a channel's detail lists; the rest are counted. */
export const WRITER_PREVIEW_VALUES_MAX = 64;
export const WRITER_PREVIEW_RULES_MAX = 32;

const Limit = z.int().min(1).max(CHANNELS_PAGE_MAX).default(CHANNELS_PAGE_MAX);
const TiesLimit = z.int().min(1).max(TIES_PAGE_MAX).default(TIES_PAGE_MAX);
const ApprovalsLimit = z.int().min(1).max(APPROVALS_PAGE_MAX).default(APPROVALS_PAGE_MAX);

/** What the owner chooses for a tie: this record writes it, or nobody does until they choose again. */
export const WriterChoice = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('confirm'), device: DeviceId }),
  z.strictObject({ kind: z.literal('revoke') }),
]);
export type WriterChoice = z.infer<typeof WriterChoice>;

export const DeviceChannelsInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('summary') }),
  /** Values needing a look first (ties, guesses, held rules, unavailable), then by device and value. */
  z.strictObject({
    action: z.literal('channels'),
    writer: z.enum(CHANNEL_WRITER_STATES).optional(),
    device: DeviceId.optional(),
    attention: z.literal(true).optional(),
    limit: Limit,
    after: MoveInCursor.optional(),
  }),
  z.strictObject({ action: z.literal('channel'), value: ValueId }),
  /** Waiting ties first, lapsed ones before the rest. */
  z.strictObject({ action: z.literal('ties'), limit: TiesLimit, after: MoveInCursor.optional() }),
  z.strictObject({ action: z.literal('approvals'), limit: ApprovalsLimit, after: MoveInCursor.optional() }),
  /** The owner's: what choosing (or revoking) the writer of this tie touches, and its token. Changes nothing. */
  z.strictObject({
    action: z.literal('writer.preview'),
    tie: WriterTieRef,
    revision: SetupRevision,
    choose: WriterChoice,
  }),
  /** The owner's: make the change a preview showed, once, while its token holds and nothing changed since. */
  z.strictObject({ action: z.literal('writer.confirm'), confirm: SetupConfirm, request: RequestId }),
]);
export type DeviceChannelsInput = z.infer<typeof DeviceChannelsInput>;
export type WriterPreviewInput = Extract<DeviceChannelsInput, { action: 'writer.preview' }>;

/**
 * Why the call didn't answer or change: something changed since the revision named (`stale`); a token that holds no
 * more (`expired`) or that this box never gave this owner for this call, or that was used (`unknown_confirm`); a
 * request id that already made a different change (`request_reused`); a route it may not come by (`route`); a value or
 * tie this Home box doesn't know (`unknown_ref`); routes that aren't of equal rank, where the more native one writes
 * (`not_a_tie`); a record that doesn't claim the tie (`not_claimant`); the record already chosen (`same_writer`);
 * revoking where nobody was chosen (`nothing_to_revoke`). Nothing was changed; `revision` is the one now.
 */
export const CHANNEL_REFUSALS = [
  'stale',
  'expired',
  'unknown_confirm',
  'request_reused',
  'route',
  'unknown_ref',
  'not_a_tie',
  'not_claimant',
  'same_writer',
  'nothing_to_revoke',
] as const;
export const ChannelRefusal = z.enum(CHANNEL_REFUSALS);
export type ChannelRefusal = z.infer<typeof ChannelRefusal>;

/** A value the owner's choice touches: which gang, and its writer state before and after the change. */
export const WriterPreviewValue = z.strictObject({
  value: ValueId,
  device: DeviceId,
  gang: ChannelGang.nullable(),
  before: z.enum(['tie', 'chosen', 'not_chosen']),
  after: z.enum(['tie', 'chosen', 'not_chosen']),
});
export type WriterPreviewValue = z.infer<typeof WriterPreviewValue>;

/**
 * An enabled rule the change touches, and how many of the tie's values it writes. `held`: it writes through the record
 * that will write, and stays held until a person checks it and switches it off and on. `refused`: it writes through a
 * record that won't, and its writes there are refused until it is pointed at the writer. Never `runs`: no choice here
 * lets a rule write by itself.
 */
export const WriterPreviewRule = z.strictObject({
  rule: RuleId,
  name: Name,
  effect: z.enum(['held', 'refused']),
  values: z.int().min(1).max(1_000_000),
});
export type WriterPreviewRule = z.infer<typeof WriterPreviewRule>;

/** Whether a preview's values say what its choice does, value by value. */
export function writerPreviewHolds(p: {
  readonly choose: WriterChoice;
  readonly values: readonly WriterPreviewValue[];
  readonly rules: readonly WriterPreviewRule[];
}): boolean {
  const { choose } = p;
  if (choose.kind === 'revoke')
    return (
      p.values.every((v) => v.after === 'tie' && v.before !== 'tie') &&
      p.rules.every((r) => r.effect === 'refused')
    );
  return (
    p.values.some((v) => v.device === choose.device) &&
    p.values.every((v) => v.after === (v.device === choose.device ? 'chosen' : 'not_chosen'))
  );
}

export const DeviceChannelsOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('summary'), summary: ChannelSummary }),
  z
    .strictObject({
      status: z.literal('channels'),
      revision: SetupRevision,
      rows: z.array(ChannelRow).max(CHANNELS_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => new Set(p.rows.map((r) => r.value)).size === p.rows.length, 'each value once')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('channel'),
      revision: SetupRevision,
      channel: ChannelRow,
      /** Its tie, when it has one. */
      tie: WriterTie.nullable(),
      /** The enabled rules that write it, `held` when their approval of it no longer holds. */
      rules: z
        .array(z.strictObject({ rule: RuleId, name: Name, scene: SceneId.nullable(), held: z.boolean() }))
        .max(WRITER_PREVIEW_RULES_MAX),
      rulesMore: Count,
    })
    .refine(
      (d) =>
        'tie' in d.channel.writer ? d.tie !== null && d.tie.tie === d.channel.writer.tie : d.tie === null,
      'its own tie',
    )
    .refine((d) => d.rules.length + d.rulesMore === d.channel.rules, 'every rule that writes it')
    .refine((d) => d.rules.filter((r) => r.held).length <= d.channel.held, 'counts add up')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('ties'),
      revision: SetupRevision,
      ties: z.array(WriterTie).max(TIES_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => new Set(p.ties.map((t) => t.tie)).size === p.ties.length, 'each tie once')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('approvals'),
      revision: SetupRevision,
      approvals: z.array(ChannelApproval).max(APPROVALS_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => new Set(p.approvals.map((a) => a.rule)).size === p.approvals.length, 'each rule once')
    .refine(fitsHomePage),
  /** What the owner's choice touches, every value and gang (the rest counted), and the token to make it. */
  z
    .strictObject({
      status: z.literal('preview'),
      tie: WriterTieRef,
      revision: SetupRevision,
      choose: WriterChoice,
      confirm: SetupConfirm,
      expires: Timestamp,
      values: z.array(WriterPreviewValue).min(1).max(WRITER_PREVIEW_VALUES_MAX),
      valuesMore: Count,
      rules: z.array(WriterPreviewRule).max(WRITER_PREVIEW_RULES_MAX),
      rulesMore: Count,
    })
    .refine((p) => new Set(p.values.map((v) => v.value)).size === p.values.length, 'each value once')
    .refine((p) => new Set(p.rules.map((r) => r.rule)).size === p.rules.length, 'each rule once')
    .refine(writerPreviewHolds, 'the preview says what the choice does')
    .refine(fitsHomePage),
  /** The owner's change was made (or, `again`, already was by this request), with the tie and the summary now. */
  z.strictObject({
    status: z.literal('saved'),
    request: RequestId,
    again: z.boolean(),
    tie: WriterTie,
    summary: ChannelSummary,
  }),
  z.strictObject({ status: z.literal('refused'), why: ChannelRefusal, revision: SetupRevision }),
]);
export type DeviceChannelsOutput = z.infer<typeof DeviceChannelsOutput>;
export type WriterPreview = Extract<DeviceChannelsOutput, { status: 'preview' }>;

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

/**
 * What the Home box does with a preview of the owner's writer choice, checked in this order: a revision changed since
 * (`stale`); a tie it doesn't know (`unknown_ref`); routes that no longer tie (`not_a_tie`); a record that doesn't claim
 * it (`not_claimant`); the record already chosen (`same_writer`); revoking a tie nobody chose (`nothing_to_revoke`).
 * A preview changes nothing either way.
 */
export function writerPreviewCheck(
  input: WriterPreviewInput,
  box: {
    readonly revision: number;
    /** The tie as the Home box holds it now: null for one it doesn't know. */
    readonly tie: WriterTie | null;
  },
): { readonly do: 'preview' } | { readonly do: 'refuse'; readonly why: ChannelRefusal } {
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  const { tie } = box;
  if (tie === null || tie.tie !== input.tie) return { do: 'refuse', why: 'unknown_ref' };
  if (!claimantsTie(tie.scope, tie.claimants)) return { do: 'refuse', why: 'not_a_tie' };
  if (input.choose.kind === 'revoke')
    return tie.state === 'chosen' ? { do: 'preview' } : { do: 'refuse', why: 'nothing_to_revoke' };
  const device = input.choose.device;
  if (!tie.claimants.some((c) => c.device === device)) return { do: 'refuse', why: 'not_claimant' };
  if (tie.chosen?.device === device) return { do: 'refuse', why: 'same_writer' };
  return { do: 'preview' };
}

/**
 * What the Home box does with an owner's confirmation (both calls), checked in this order, so a lost answer is safe to
 * ask again and a token works once:
 *
 * 1. A request id that already confirmed: the same token is answered as the first time (`again`), though that change
 *    moved the revision on; any other token is `request_reused`.
 * 2. A token the box has no open preview for, made for someone else, or already used: `unknown_confirm`.
 * 3. A token past its expiry: `expired`.
 * 4. A revision changed since the preview: `stale`.
 *
 * Only `apply` changes anything; it uses the token up. A refusal records nothing, so its request id stays free.
 */
export function setupConfirmCheck(
  input: { readonly confirm: SetupConfirm; readonly request: RequestId },
  box: {
    readonly now: number;
    readonly revision: number;
    /** Who asks. */
    readonly person: string;
    /** The open preview this call's token names, for whom, at which revision and until when; null when none is open. */
    readonly pending: {
      readonly confirm: string;
      readonly person: string;
      readonly revision: number;
      readonly expires: number;
    } | null;
    /** The token this request id confirmed before; null when it confirmed none. */
    readonly earlier: string | null;
  },
):
  | { readonly do: 'apply' }
  | { readonly do: 'again' }
  | { readonly do: 'refuse'; readonly why: 'request_reused' | 'unknown_confirm' | 'expired' | 'stale' } {
  if (box.earlier !== null)
    return box.earlier === input.confirm ? { do: 'again' } : { do: 'refuse', why: 'request_reused' };
  const { pending } = box;
  if (pending === null || pending.confirm !== input.confirm || pending.person !== box.person)
    return { do: 'refuse', why: 'unknown_confirm' };
  if (!Number.isFinite(box.now) || box.now >= pending.expires) return { do: 'refuse', why: 'expired' };
  if (pending.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  return { do: 'apply' };
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/** How long a summary counts as current for offering the owner's choices. */
export const CHANNEL_SETUP_FRESH_SECONDS = 120;

/** Who looks, on this Home box: their role there, the route their session takes, and whether it is connected now. */
export interface ChannelSetupAsker {
  readonly role: HomeRole;
  readonly route: HomeRoute;
  readonly connected: boolean;
}

/**
 * What an app shows from a summary it holds for one Home box, at the minor agreed with that box: below 2.25 nothing new
 * (`older`); for anyone but the owner, on a route these calls may not come by, or from an answer that doesn't read or
 * comes from the future, nothing (`unavailable`); else the summary, read only while offline or older than
 * `CHANNEL_SETUP_FRESH_SECONDS`, with the owner's choices only while connected and current.
 */
export function setupView<S extends { readonly checked: string }>(
  minor: number,
  summary: S | null,
  now: number,
  asker: ChannelSetupAsker,
):
  | { readonly view: 'older' }
  | { readonly view: 'unavailable' }
  | { readonly view: 'shown'; readonly summary: S; readonly current: boolean; readonly choose: boolean } {
  if (!Number.isSafeInteger(minor) || minor < HOME_CHANNEL_SETUP_MINOR) return { view: 'older' };
  if (
    summary === null ||
    !Number.isFinite(now) ||
    asker.role !== 'owner' ||
    !channelSetupRouteAllowed(asker.route)
  )
    return { view: 'unavailable' };
  const checked = Date.parse(summary.checked);
  if (!(checked <= now)) return { view: 'unavailable' };
  const current = asker.connected && now - checked <= CHANNEL_SETUP_FRESH_SECONDS * 1000;
  return { view: 'shown', summary, current, choose: current };
}

/** `setupView` for an answer of `devices.channels`: its summary, or the summary after a change. */
export function deviceChannelsView(minor: number, data: unknown, now: number, asker: ChannelSetupAsker) {
  const read = DeviceChannelsOutput.safeParse(data);
  const summary =
    read.success && (read.data.status === 'summary' || read.data.status === 'saved')
      ? read.data.summary
      : null;
  return setupView(minor, summary, now, asker);
}

/**
 * A preview an app keeps for one Home box until the owner confirms it. The token only ever goes back to the box and the
 * call that made it, at most once, while it holds: `setupConfirmInput` gives the input to send, or null. After
 * `stale`, `expired` or `unknown_confirm` the app reads again and the owner previews again; nothing is sent again by
 * itself.
 */
export interface HeldSetupPreview {
  readonly box: string;
  readonly call: 'devices.channels' | 'push.setup';
  readonly confirm: SetupConfirm;
  readonly expires: string;
}

export function setupConfirmInput(
  held: HeldSetupPreview | null,
  to: { readonly box: string; readonly call: HeldSetupPreview['call'] },
  now: number,
  request: RequestId,
):
  | { readonly action: 'writer.confirm'; readonly confirm: SetupConfirm; readonly request: RequestId }
  | { readonly action: 'confirm'; readonly confirm: SetupConfirm; readonly request: RequestId }
  | null {
  if (held === null || held.box !== to.box || held.call !== to.call) return null;
  if (!SetupConfirm.safeParse(held.confirm).success || !RequestId.safeParse(request).success) return null;
  const expires = Date.parse(held.expires);
  if (!Number.isFinite(now) || !(now < expires)) return null;
  return held.call === 'devices.channels'
    ? { action: 'writer.confirm', confirm: held.confirm, request }
    : { action: 'confirm', confirm: held.confirm, request };
}
