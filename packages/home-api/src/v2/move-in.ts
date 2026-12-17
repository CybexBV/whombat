/**
 * Home API 2.22: a familiar move-in from Home Assistant. People keep what they know while Home takes over, and see
 * exactly what still needs Home Assistant.
 *
 * - The start screen each person knows: `ha.dashboards` says which Home Assistant dashboard opens first for the asker,
 *   for everyone, and for anyone of the household (`HaDashboardsRecommended`), and `dashboards.bringIn` can make the copy
 *   the start of whoever opened it first (`startFor`). The household's starts are paths only: no answer says who opens
 *   which.
 * - One Bring in from both sources: `import.preview` from the zip of Home Assistant's folder may read the Home box's own
 *   connection too (`combineLive`), so the live registries and states and the folder's YAML entities and start
 *   preferences make one preview. The folder stays optional: without the person's SSH server Bring in reads the
 *   connection alone, as before. The preview says what it read (`ImportPreview.sources`).
 * - Where each thing of the house stands (`migration.status`, owners and admins, a page at a time): `native` (Home
 *   reaches it itself), `connected` (through Home Assistant's API), `read_only` (Home shows it through Home Assistant but
 *   can't control it) or `attention`, each with plain reason codes, its live reading, what may be controlled and how,
 *   how Home verified it, and whether it keeps working without Home Assistant. The totals add the routines, what is
 *   left to review and what still stands between the home and switching Home Assistant off (`readiness`). The rows are
 *   the evidence an assistant in the person's app explains and resolves gaps with; no AI talks to the Home box for it.
 * - Compatibility (`migration.compatibility`, the owner's): while the home moves, Home may switch lights it can't reach
 *   itself through Home Assistant's API, on or off and their brightness, with the Home box's own Home Assistant
 *   connection. Off until the owner switches it on. `migration.control` (the owner's) does one such switch by a row's
 *   key: never a Home Assistant entity id or service the asker names, never a safety device. An owner's dashboard tap
 *   on a value Home can't control itself finds its row by `values` and goes this way.
 * - Replacing Home Assistant bit by bit: a row's key stays the same when Home starts reaching the thing itself, and so
 *   do the Home values that stand for it, so dashboards and routines keep working as each dependency goes.
 *
 * An asker below 2.22 hears none of it: the calls are unknown to it, `readCall` refuses `combineLive` and `startFor`,
 * and `answerForMinor` leaves out `recommended`, `sources` and Bring in's `start`. Changes reach owners and admins as
 * `changed` with `migration` (2.4's).
 */
import { z } from 'zod';
import {
  CompareState,
  Count,
  DeviceId,
  DeviceKind,
  Name,
  Reading,
  RoomId,
  Timestamp,
  ValueId,
} from '../common.js';
import { RequestId } from '../control.js';
import { DiscoveryId } from './discovery.js';

/** The minor of major 2 that brings the familiar move-in. */
export const HOME_MOVE_IN_MINOR = 22;

/* The rows ------------------------------------------------------------------------------------------------------- */

/**
 * The Home box's own key for one thing of the house Home Assistant knew, made once and kept: through Bring in again
 * and when Home starts reaching it itself. It names nothing of Home Assistant's; only the Home box knows what it stands
 * for.
 */
export const MoveInKey = z.string().regex(/^mk_[a-z2-7]{16}$/);
export type MoveInKey = z.infer<typeof MoveInKey>;

/** A reference that can only be used to ask migration.status for the current route. */
export const MoveDashboardValue = z.string().regex(/^move-[a-f0-9]{24}\.(?:on|level)$/);
export function isMoveDashboardValue(value: string): boolean {
  return MoveDashboardValue.safeParse(value).success;
}

/**
 * Where a thing stands: Home reaches it itself (`native`); through Home Assistant's API, with what may be controlled
 * that way (`connected`); Home shows it through Home Assistant and can't control it from here (`read_only`); or Home
 * can't use it yet (`attention`).
 */
export const MOVE_IN_STATES = ['native', 'connected', 'read_only', 'attention'] as const;
export const MoveInState = z.enum(MOVE_IN_STATES);
export type MoveInState = z.infer<typeof MoveInState>;

/**
 * Why a thing stands where it does, for the apps' plain words and the assistant's explanation:
 *
 * - `native_driver`: Home reaches it with its own driver or a connector.
 * - `through_home_assistant`: only Home Assistant reaches it; `cloud`: through a cloud service; `yaml_only`: set up in
 *   Home Assistant's YAML, known from its folder.
 * - `control_supported`: its power or brightness go through Home Assistant with compatibility; `control_unsupported`:
 *   a control compatibility doesn't do; `safety`: a gate, door, lock, alarm or anything that opens or secures the
 *   home, never controlled through compatibility; `sensor_only`: nothing to control; `compatibility_off`: the owner
 *   hasn't switched compatibility on.
 * - `unavailable`: Home Assistant says it is unavailable; `ha_unreachable`: Home Assistant doesn't answer now;
 *   `no_match`: Home has nothing that stands for it; `differs`: Home's reading and Home Assistant's differ;
 *   `review_open`: a guess Bring in made about it waits to be checked (`import.review`).
 * - `native_possible`: Home found it on the network and could reach it itself (`replace`); `connector_possible`: a
 *   connector could reach it.
 */
export const MOVE_IN_REASONS = [
  'native_driver',
  'through_home_assistant',
  'cloud',
  'yaml_only',
  'control_supported',
  'control_unsupported',
  'safety',
  'sensor_only',
  'compatibility_off',
  'unavailable',
  'ha_unreachable',
  'no_match',
  'differs',
  'review_open',
  'native_possible',
  'connector_possible',
] as const;
export const MoveInReason = z.enum(MOVE_IN_REASONS);
export type MoveInReason = z.infer<typeof MoveInReason>;

/** The most reasons one row gives. */
export const MOVE_IN_REASONS_MAX = 8;

/** What may be controlled during the move: a light's power (on or off) and its brightness (0 to 100 %). */
export const MOVE_IN_CAPABILITIES = ['power', 'brightness'] as const;
export const MoveInCapability = z.enum(MOVE_IN_CAPABILITIES);
export type MoveInCapability = z.infer<typeof MoveInCapability>;

/**
 * One thing a row may be controlled with, and how: by Home itself (`control` on `value`, one of the row's native
 * values) or by Home Assistant on Home's behalf (`migration.control` with the row's key; `value` null). `now` says
 * whether a tap works now: through Home Assistant only while compatibility is on and available.
 */
export const MoveInControl = z.object({
  control: MoveInCapability,
  via: z.enum(['home', 'home_assistant']),
  value: ValueId.nullable(),
  now: z.boolean(),
});
export type MoveInControl = z.infer<typeof MoveInControl>;

/**
 * How Home checked a thing: its reading against Home Assistant's (as Compare says; `not_compared` without both) and
 * the last control sent to it (confirmed by what it reports, not confirmed in time, or none yet), as of `at`.
 */
export const MoveInVerification = z.object({
  reading: CompareState,
  control: z.enum(['confirmed', 'unconfirmed', 'not_tried']),
  at: Timestamp.nullable(),
});
export type MoveInVerification = z.infer<typeof MoveInVerification>;

/** Whether a thing keeps working once Home Assistant is off: all of it, its reading but not its control, or nothing. */
export const MOVE_IN_WITHOUT_HA = ['keeps_working', 'partly', 'stops'] as const;
export const MoveInWithoutHa = z.enum(MOVE_IN_WITHOUT_HA);
export type MoveInWithoutHa = z.infer<typeof MoveInWithoutHa>;

/** The most native values one row names. */
export const MOVE_IN_ROW_VALUES_MAX = 4;

/**
 * One thing of the house as Home Assistant knew it, where it stands now. Its name is Home's for it when Home has one,
 * else Home Assistant's: text to show, never an instruction.
 */
export const MoveInRow = z.object({
  key: MoveInKey,
  name: Name,
  /** Home's room it is in; null for one in no room Home has. */
  room: z.object({ room: RoomId, name: Name }).nullable(),
  /** What Home takes it for; null when Home has no kind for it. */
  kind: DeviceKind.nullable(),
  state: MoveInState,
  reasons: z.array(MoveInReason).min(1).max(MOVE_IN_REASONS_MAX),
  /** The Home device and values that stand for it, the same ids dashboards and routines name; null when none does. */
  native: z
    .object({ device: DeviceId, values: z.array(ValueId).min(1).max(MOVE_IN_ROW_VALUES_MAX) })
    .nullable(),
  /** Dashboard-only references to an imported light. Never send these directly to control. */
  dashboardValues: z.array(MoveDashboardValue).min(1).max(2).optional(),
  /** What it reads now, read by Home itself or through Home Assistant, and when; null while nothing is known. */
  reading: z.object({ reading: Reading, from: z.enum(['home', 'home_assistant']), at: Timestamp }).nullable(),
  /** What it may be controlled with; empty for a sensor, a safety device or a control compatibility doesn't do. */
  controls: z.array(MoveInControl).max(MOVE_IN_CAPABILITIES.length),
  verification: MoveInVerification,
  withoutHomeAssistant: MoveInWithoutHa,
  /** Home's own routines that use it, and the dashboards the asker may see that show it. */
  usedBy: z.object({ routines: Count, dashboards: Count }),
  /** Bring in's guesses about it nobody checked yet (`import.review`). */
  review: Count,
  /** A device Home found on the network that would let Home reach it itself (`discovery.add`); null otherwise. */
  replace: z.object({ discovered: DiscoveryId }).nullable(),
});
export type MoveInRow = z.infer<typeof MoveInRow>;

/* Compatibility -------------------------------------------------------------------------------------------------- */

/**
 * Why compatibility can't switch anything now: Bring in hasn't brought the home in, the Home box has no Home Assistant
 * connection, Home Assistant doesn't answer or refused the token, control is paused, or the move has ended.
 */
export const MOVE_IN_UNAVAILABLE = [
  'not_brought_in',
  'not_connected',
  'unreachable',
  'refused',
  'paused',
  'ended',
] as const;
export const MoveInUnavailable = z.enum(MOVE_IN_UNAVAILABLE);
export type MoveInUnavailable = z.infer<typeof MoveInUnavailable>;

/**
 * Whether Home switches lights it can't reach itself through Home Assistant: the owner's choice (`enabled`, off until
 * they switch it on), and whether it can now (`available`, with `why` not while it can't). Shadow and every other pause
 * stop compatibility commands. An unavailable route never falls back to another writer.
 */
export const MoveInCompatibility = z.object({
  enabled: z.boolean(),
  available: z.boolean(),
  why: MoveInUnavailable.nullable(),
  /** When the owner last switched it, and who; null if nobody ever did. */
  since: Timestamp.nullable(),
  by: Name.nullable(),
});
export type MoveInCompatibility = z.infer<typeof MoveInCompatibility>;

export const MigrationCompatibilitySetInput = z.strictObject({ enabled: z.boolean() });
export type MigrationCompatibilitySetInput = z.infer<typeof MigrationCompatibilitySetInput>;

/* migration.status ----------------------------------------------------------------------------------------------- */

/** The most rows one page holds; fewer when more wouldn't fit one message (`HOME_MESSAGE_MAX_BYTES`). */
export const MIGRATION_STATUS_PAGE_MAX = 50;
/** The fewest rows a page holds while more are left, whatever their names and ids. */
export const MIGRATION_STATUS_PAGE_MIN = 20;
/** The most native values one `migration.status` names. */
export const MIGRATION_STATUS_VALUES_MAX = 50;

export const MoveInCursor = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export type MoveInCursor = z.infer<typeof MoveInCursor>;

/**
 * A page of the rows: all of them, or those in one state or one room, or (the owner's) those the native or dashboard `values` named
 * stand for, so the app knows how a dashboard's tap on each goes. A value no row names is Home's own: `control`.
 */
export const MigrationStatusInput = z.strictObject({
  /** Refresh one selected thing before sharing its evidence, even outside the first page. */
  key: MoveInKey.optional(),
  state: MoveInState.optional(),
  room: RoomId.optional(),
  values: z.array(ValueId).min(1).max(MIGRATION_STATUS_VALUES_MAX).optional(),
  limit: z.number().int().min(1).max(MIGRATION_STATUS_PAGE_MAX).default(MIGRATION_STATUS_PAGE_MAX),
  after: MoveInCursor.optional(),
});
export type MigrationStatusInput = z.infer<typeof MigrationStatusInput>;

/**
 * The least role `migration.status` needs for this input: naming native values is the owner's, as the control it leads
 * to is. An input that doesn't read needs the owner, so a check without it fails safe.
 */
export function migrationStatusNeed(input: unknown): 'owner' | 'admin' {
  const read = MigrationStatusInput.safeParse(input ?? {});
  return !read.success || read.data.values !== undefined ? 'owner' : 'admin';
}

/**
 * What still stands between the home and Home Assistant switched off: it isn't brought in, things that stop without
 * it, things that need a look, Bring in's guesses to check, routines Home Assistant still runs, Home's own routines
 * whose check isn't matched, control that isn't Home's yet.
 */
export const MOVE_IN_BLOCKERS = [
  'not_brought_in',
  'home_assistant_needed',
  'attention',
  'review_open',
  'routines_in_home_assistant',
  'routines_to_check',
  'control_not_taken',
] as const;
export const MoveInBlocker = z.enum(MOVE_IN_BLOCKERS);
export type MoveInBlocker = z.infer<typeof MoveInBlocker>;

/** The whole house's counts, the same on every page and whatever the filter. */
export const MoveInTotals = z.object({
  /** Every row. */
  things: Count,
  byState: z.object({ native: Count, connected: Count, read_only: Count, attention: Count }),
  withoutHomeAssistant: z.object({ keepsWorking: Count, partly: Count, stops: Count }),
  /**
   * Routines: Home Assistant's automations and Home's own rules; those Home runs, those Home Assistant still runs and
   * Home will take over, those that stay in Home Assistant, and Home's own saved off waiting for their check.
   */
  routines: z.object({ total: Count, home: Count, homeAssistant: Count, stay: Count, toCheck: Count }),
  /** Left to review: Bring in's guesses nobody checked, and the AI move's suggestions nobody decided. */
  review: z.object({ guesses: Count, suggestions: Count }),
});
export type MoveInTotals = z.infer<typeof MoveInTotals>;

export const MoveInReadiness = z.object({
  /** Whether the home keeps working with Home Assistant switched off: no blocker. */
  ready: z.boolean(),
  blockers: z.array(z.object({ blocker: MoveInBlocker, count: Count })).max(MOVE_IN_BLOCKERS.length),
});
export type MoveInReadiness = z.infer<typeof MoveInReadiness>;

export const MigrationStatus = z.object({
  /** When the Home box worked this out. */
  checked: Timestamp,
  /** The last Bring in that was committed, and what it read; null before one. */
  broughtIn: z.object({ at: Timestamp, live: z.boolean(), files: z.boolean() }).nullable(),
  compatibility: MoveInCompatibility,
  totals: MoveInTotals,
  readiness: MoveInReadiness,
  /** Those that need a look first, then by room and name. */
  rows: z.array(MoveInRow).max(MIGRATION_STATUS_PAGE_MAX),
  next: MoveInCursor.nullable(),
});
export type MigrationStatus = z.infer<typeof MigrationStatus>;

/* migration.control ---------------------------------------------------------------------------------------------- */

/**
 * Switch one thing through Home Assistant by its row's key: on or off, or a brightness from 0 to 100 %. Strict: no
 * entity, service or other field rides along. `request` works as `control`'s: the same one again within
 * `CONTROL_REQUEST_KEPT_SECONDS` is answered as the first time (`again`) and sends nothing.
 */
export const MigrationControlInput = z.strictObject({
  key: MoveInKey,
  set: z.discriminatedUnion('control', [
    z.strictObject({ control: z.literal('power'), on: z.boolean() }),
    z.strictObject({ control: z.literal('brightness'), percent: z.number().int().min(0).max(100) }),
  ]),
  request: RequestId,
});
export type MigrationControlInput = z.infer<typeof MigrationControlInput>;

/**
 * Why nothing was sent: compatibility is off or not available now, the row has no such control through Home Assistant,
 * Home controls it itself (`native`: `control` on its value), it is a safety device, no row has that key, the owner
 * paused control, or Home Assistant turned the call away.
 */
export const MIGRATION_CONTROL_REFUSALS = [
  'compatibility_off',
  'unavailable',
  'not_supported',
  'native',
  'safety',
  'unknown_key',
  'paused',
  'home_assistant',
] as const;
export const MigrationControlRefusal = z.enum(MIGRATION_CONTROL_REFUSALS);
export type MigrationControlRefusal = z.infer<typeof MigrationControlRefusal>;

/**
 * How it went: Home Assistant reports the state asked for (`confirmed`, with what it reads now), it sent it and nothing
 * reported back in time (`unconfirmed`; a later reading may still show it), or nothing was sent (`refused`).
 */
export const MigrationControlOutput = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('confirmed'),
    request: RequestId,
    key: MoveInKey,
    reading: Reading.nullable(),
    at: Timestamp,
    again: z.boolean(),
  }),
  z.object({
    outcome: z.literal('unconfirmed'),
    request: RequestId,
    key: MoveInKey,
    sentAt: Timestamp,
    again: z.boolean(),
  }),
  z.object({
    outcome: z.literal('refused'),
    request: RequestId,
    key: MoveInKey,
    why: MigrationControlRefusal,
  }),
]);
export type MigrationControlOutput = z.infer<typeof MigrationControlOutput>;

/* For the apps --------------------------------------------------------------------------------------------------- */

/**
 * How a tap for `control` on this row goes now: Home's own `control` on a native value, `migration.control` with the
 * row's key (the owner's), or nowhere (null: the app shows it read only and says why from the row's reasons).
 */
export function moveInTapRoute(
  row: { readonly key: MoveInKey; readonly controls: readonly MoveInControl[] },
  control: MoveInCapability,
  role: 'owner' | 'admin' | 'member',
): { call: 'control'; value: ValueId } | { call: 'migration.control'; key: MoveInKey } | null {
  const way = row.controls.find((c) => c.control === control && c.now);
  if (!way) return null;
  if (way.via === 'home') return way.value === null ? null : { call: 'control', value: way.value };
  return role === 'owner' ? { call: 'migration.control', key: row.key } : null;
}
