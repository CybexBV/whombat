/**
 * Home API 2.4: moving a home from Home Assistant to the Home box in one guided flow (Whombat home.md HOM-122…).
 *
 * The flow ties together what Home already has: Bring in (`import.preview`, `import.commit`), the matching values for
 * Compare, the shadow week, control's pause and the switch-over one rule at a time (`rules.switch` with `takesOver`).
 * What 2.4 adds is only what the flow needs on top:
 *
 * - On a Whombat, for its owner: the Home Assistants its connections reach, each tested live (`ha.candidates`), and a
 *   new long-lived token minted in one of them for the Home box (`ha.handOver`). The person's app asks each Whombat it
 *   holds a session with for its owner; the Whombat and the Home box never talk to each other. The token goes once to
 *   the person's app, which gives it to the Home box with `homeAssistant.set` in its own sealed session. It is the Home
 *   box's key: the Whombat keeps nothing of it, and its own connection's token is never copied.
 * - On the Home box, for owners and admins: where the move stands (`migration`) and each step of it (`migration.set`),
 *   the guesses Bring in made to check (`import.review`, `import.review.check`) and putting a device in a room
 *   (`devices.place`).
 * - The daily match score: a shadow day's `matched` and `readings` (`ShadowDay`), and why control is paused
 *   (`PauseState.reason`: Shadow is control paused with the reason `shadow`).
 *
 * Shadow is listen-only: control is paused with the reason Shadow, so the Home box sends nothing to any device and its
 * own rules stay off, while Home Assistant keeps running the house. Take over never happens by itself: it goes control,
 * then automations and scenes room by room, then the energy manager, each step only after the one before and each with
 * Hand back. Taking control over needs the owner; admins do everything else, Shadow and Hand back included. The Home
 * box only switches off the Home Assistant automations it took over and switches them on again on Hand back; it never
 * deletes anything there. An asker below 2.4 hears none of this (`for-minor.ts`).
 */
import { z } from 'zod';
import { Count, DeviceId, FloorId, Name, Percent, RoomId, RuleId, Timestamp } from '../common.js';
import { SetBy } from '../control.js';
import { HomeAssistantAccess } from '../link.js';
import { PeerIdString } from '../pairing.js';
import { HaFiles } from './ha-files.js';
import { HaCounterpartId } from './rules.js';

/** The minor of major 2 that brought the move from Home Assistant. */
export const HOME_MIGRATION_MINOR = 4;

/** Good days in a row before the flow offers Take over: the shadow week (`SHADOW_WEEK.days`). */
export const MIGRATION_GOOD_DAYS = 7;

/* A Whombat's own: the Home Assistants it reaches ---------------------------------------------------------------- */

/** One of the asking Whombat's connections, by the Whombat's own id for it. */
export const WhombatConnectionId = z.string().regex(/^con_[A-Za-z0-9_-]{1,64}$/);
export type WhombatConnectionId = z.infer<typeof WhombatConnectionId>;

/**
 * Home Assistant's own id for itself (its instance id, 32 hex digits), so the apps show a Home Assistant that two of
 * the person's Whombats reach once. Null when Home Assistant doesn't say it; the apps then go by its address.
 */
export const HaInstanceId = z.string().regex(/^[0-9a-f]{32}$/);
export type HaInstanceId = z.infer<typeof HaInstanceId>;

/** Home Assistant's release as it names it (`2026.12.1`, `2026.12.0b3`). */
export const HaVersion = z.string().regex(/^\d{4}\.\d{1,2}\.[0-9a-z]{1,12}$/);

/** The most Home Assistant connections one Whombat lists. */
export const HA_CANDIDATES_MAX = 8;

/**
 * How a Home Assistant did when the Whombat tried it just now through its connection. It `works` when it answers and
 * the connection is a Home Assistant administrator's (Bring in reads the setup, which only administrators see); `found`
 * is what Bring in would see, and `knx` whether its KNX integration is set up (Bring in takes a home without one too).
 * Otherwise it is `cant_use`, with the first thing that failed: it doesn't answer, it turned the token away or the
 * token isn't an administrator's. `no_knx` is an older Whombat's, which offered only homes with KNX.
 */
export const HaTest = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('works'),
    checked: Timestamp,
    found: z.object({
      devices: Count,
      rooms: Count,
      automations: Count,
      scenes: Count,
      /** Whether its KNX integration is set up; an older Whombat, which offered only homes with KNX, leaves it out. */
      knx: z.boolean().optional(),
    }),
  }),
  z.object({
    state: z.literal('cant_use'),
    checked: Timestamp,
    problem: z.enum(['unreachable', 'refused', 'not_admin', 'no_knx']),
  }),
]);
export type HaTest = z.infer<typeof HaTest>;

/** A Home Assistant one of the Whombat's connections reaches, tested as it was asked. */
export const HaCandidate = z.object({
  connection: WhombatConnectionId,
  /** The connection's name on the Whombat. */
  name: Name,
  url: z.url({ protocol: /^https?$/ }),
  ha: HaInstanceId.nullable(),
  version: HaVersion.nullable(),
  test: HaTest,
  /**
   * From 2.19 (`ha-files.ts`): whether the Whombat also reads this Home Assistant's folder over SSH, for Bring in; null
   * when its Vault has no SSH server at this Home Assistant's address. Absent from an older Whombat.
   */
  files: HaFiles.nullable().optional(),
});
export type HaCandidate = z.infer<typeof HaCandidate>;

/** Every Home Assistant connection on the Whombat, each tested live; an empty list when it has none. */
export const HaCandidates = z.object({ candidates: z.array(HaCandidate).max(HA_CANDIDATES_MAX) });
export type HaCandidates = z.infer<typeof HaCandidates>;

/**
 * Mint a token for the Home box `box` in that Home Assistant. The token is named after the home (`HA_TOKEN_NAME_PREFIX`
 * and `home`, the Home box's name as the person's app shows it) so the person finds it in Home Assistant. Only the
 * Whombat's owner asks; the app asks only for a Home box where that person is an owner or admin, and the Whombat
 * doesn't reach the Home box to check (it needs no link to it). An older app, which leaves `home` out, gets the
 * Whombat's own fallback name.
 */
export const HaHandOverInput = z.strictObject({
  connection: WhombatConnectionId,
  box: PeerIdString,
  home: Name.optional(),
});
export type HaHandOverInput = z.infer<typeof HaHandOverInput>;

/** What a token the Whombat mints for a Home box is named in Home Assistant, before the home's name. */
export const HA_TOKEN_NAME_PREFIX = 'Whombat Home · ';

/**
 * The new token, once, for the person's app to give to the Home box as it is (`homeAssistant.set`'s `connection`). The
 * Whombat writes it nowhere: not to a file, a log, a backup or a message.
 */
export const HaHandOver = z.object({
  connection: HomeAssistantAccess,
  tokenName: z.string().trim().min(1).max(100),
  ha: HaInstanceId.nullable(),
});
export type HaHandOver = z.infer<typeof HaHandOver>;

/* The Home box: the guesses to check, and placing devices -------------------------------------------------------- */

/**
 * A thing Bring in decided that a person may want to check, by the Home box's id for it: `guess:…` (a device's room, a
 * room's floor, a sensor's kind), `merge:…` (two Home Assistant rooms or KNX entries made one) or `note:…`.
 */
export const ReviewItemId = z.string().regex(/^(?:guess|merge|note):[A-Za-z0-9_.:/>-]{1,200}$/);
export type ReviewItemId = z.infer<typeof ReviewItemId>;

export const REVIEW_KINDS = ['guess', 'merge', 'note'] as const;
export const ReviewKind = z.enum(REVIEW_KINDS);
export type ReviewKind = z.infer<typeof ReviewKind>;

/**
 * Why Bring in decided so: a room number or a name in the device's, a sensor's kind (its KNX datapoint type), a room's
 * floor, two Home Assistant rooms made one, two KNX entries on the same address, or something else (`other`).
 */
export const ReviewWhy = z.enum([
  'room_number',
  'room_name',
  'sensor_kind',
  'floor',
  'rooms_made_one',
  'same_address',
  'other',
]);
export type ReviewWhy = z.infer<typeof ReviewWhy>;

const RoomRef = z.object({ room: RoomId, name: Name });
const FloorRef = z.object({ floor: FloorId, name: Name });

/** What the item is about, as it is now. */
export const ReviewTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('device'), device: DeviceId, name: Name, room: RoomRef.nullable() }),
  z.object({ kind: z.literal('room'), room: RoomId, name: Name, floor: FloorRef.nullable() }),
  z.object({ kind: z.literal('floor'), floor: FloorId, name: Name }),
  z.object({ kind: z.literal('other'), name: Name }),
]);
export type ReviewTarget = z.infer<typeof ReviewTarget>;

/**
 * A person's answer: Bring in was `right` (for two rooms made one: keep them as one), the person `changed` it (a
 * device's room with `devices.place`), or two rooms made one are kept apart again (`keep_apart`, only for a `merge` of
 * `rooms_made_one`; the Home box answers `invalid_input` on `answer` for any other).
 */
export const ReviewAnswer = z.enum(['right', 'changed', 'keep_apart']);
export type ReviewAnswer = z.infer<typeof ReviewAnswer>;

export const ImportReviewItem = z.object({
  item: ReviewItemId,
  kind: ReviewKind,
  why: ReviewWhy,
  /** Home's reason in one sentence, in the asker's language (the call's `lang`); never parsed. */
  says: z.string().trim().min(1).max(400),
  target: ReviewTarget,
  /** Who checked it, when and how; null while nobody has. Nobody has to: Continue never waits for it. */
  checked: z.object({ by: Name, at: Timestamp, answer: ReviewAnswer }).nullable(),
  /** The last Bring in that found it. */
  seen: Timestamp,
});
export type ImportReviewItem = z.infer<typeof ImportReviewItem>;

export const ReviewCursor = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const ImportReviewInput = z.object({
  kind: ReviewKind.optional(),
  /** Only the items nobody checked yet. */
  open: z.boolean().default(false),
  limit: z.number().int().min(1).max(100).default(50),
  after: ReviewCursor.optional(),
});

/** The most items one page holds. */
export const IMPORT_REVIEW_PAGE_MAX = 100;

/** Bring in's guesses, merges and notes, guesses first; `counts` are the whole list's, not the page's. */
export const ImportReview = z.object({
  items: z.array(ImportReviewItem).max(IMPORT_REVIEW_PAGE_MAX),
  next: ReviewCursor.nullable(),
  counts: z.object({ guesses: Count, merges: Count, notes: Count, open: Count }),
});
export type ImportReview = z.infer<typeof ImportReview>;

export const ImportReviewCheckInput = z.strictObject({ item: ReviewItemId, answer: ReviewAnswer });
export type ImportReviewCheckInput = z.infer<typeof ImportReviewCheckInput>;

/**
 * Put a device in a room, or take it out of every room (`null`). With `item`, the guess it answers is checked as
 * `changed` at the same time. A device keeps its id, its values and their history.
 */
export const DevicePlaceInput = z.strictObject({
  device: DeviceId,
  room: RoomId.nullable(),
  item: ReviewItemId.optional(),
});
export type DevicePlaceInput = z.infer<typeof DevicePlaceInput>;

export const DevicePlaced = z.object({
  device: DeviceId,
  room: RoomId.nullable(),
  /** The guess it answered, now checked; null without `item`. */
  item: ImportReviewItem.nullable(),
});
export type DevicePlaced = z.infer<typeof DevicePlaced>;

/* The Home box: where the move stands ---------------------------------------------------------------------------- */

/** The wizard's four steps before Shadow or Take over. */
export const MIGRATION_STEPS = ['home_assistant', 'bring_in', 'rooms', 'choose'] as const;
export const MigrationStep = z.enum(MIGRATION_STEPS);
export type MigrationStep = z.infer<typeof MigrationStep>;

/**
 * Where the move stands as a whole: not started; in the wizard's steps (`setting_up`, at `step`); Shadow (Home
 * listens); taking over (control is Home's, and not every room or the energy manager yet); `done` (everything is).
 */
export const MIGRATION_STATES = ['not_started', 'setting_up', 'shadow', 'taking_over', 'done'] as const;
export const MigrationState = z.enum(MIGRATION_STATES);
export type MigrationState = z.infer<typeof MigrationState>;

/** A group of rooms Take over moves together, by the Home box's id: one of its rooms', or `whole-home`. */
export const TakeOverGroupId = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
export type TakeOverGroupId = z.infer<typeof TakeOverGroupId>;
export const WHOLE_HOME_GROUP = 'whole-home';

/**
 * Where one part of Take over stands: `waiting` for the step before it, `ready`, `switching` or `handing_back` while it
 * goes, `taken`, or `needs_look` when Home Assistant couldn't confirm it stopped an automation. From 2.45
 * Home leaves that part off and shows the problem. A person can retry or hand back. Only an owner can take
 * over despite uncertain ownership through `rules.switch`. Home never retries that takeover by itself.
 */
export const TAKE_OVER_STATES = [
  'waiting',
  'ready',
  'switching',
  'taken',
  'handing_back',
  'needs_look',
] as const;
export const TakeOverState = z.enum(TAKE_OVER_STATES);
export type TakeOverState = z.infer<typeof TakeOverState>;

/** What kept Home Assistant from switching: which of Home's rules, its counterpart, and why (as a rule's problem). */
export const TakeOverProblem = z.object({
  /** 2.45. This is a paused takeover. It requires a decision, even on a previously completed move. */
  ownerDecides: z.literal(true).optional(),
  rule: RuleId,
  entity: HaCounterpartId,
  why: z.enum(['not_connected', 'unreachable', 'refused', 'not_found']),
});

const TakeOverStage = z.object({
  state: TakeOverState,
  /** When it was last taken over or handed back, and by whom; null until either happened. */
  since: Timestamp.nullable(),
  by: Name.nullable(),
});

/**
 * Rooms Take over moves together: the whole home first (rules that act everywhere), then each room with rules of
 * Home's own that take over Home Assistant automations, rooms sharing a row when one automation runs them all.
 */
export const TakeOverGroup = TakeOverStage.extend({
  group: TakeOverGroupId,
  /** Empty for the whole home. */
  rooms: z.array(RoomRef).max(16),
  /** Home's rules it switches on, each switching its Home Assistant counterparts off (`rules`, by room, has them). */
  rules: z.array(RuleId).max(64),
  automations: Count,
  scenes: Count,
  problem: TakeOverProblem.nullable(),
});
export type TakeOverGroup = z.infer<typeof TakeOverGroup>;

/** An automation or scene that stays in Home Assistant because Home doesn't do what it does. */
export const StaysInHa = z.object({
  entity: z.string().regex(/^(?:automation|scene)\.[a-z0-9_]{1,120}$/),
  name: Name,
});

/** The most room groups, quiet rooms and Home Assistant automations that stay, Take over lists. */
export const TAKE_OVER_LIST_MAX = 64;

/** Take over's three steps, strictly in order: control, then automations and scenes room by room, then energy. */
export const TakeOver = z.object({
  control: TakeOverStage,
  rooms: z.object({
    /** `waiting` until control is Home's, `taken` once every group is. */
    state: z.enum(['waiting', 'ready', 'taken']),
    groups: z.array(TakeOverGroup).max(TAKE_OVER_LIST_MAX),
    /** Rooms where Home Assistant runs nothing: nothing to take over. */
    quiet: z.array(RoomRef).max(TAKE_OVER_LIST_MAX),
    stay: z.array(StaysInHa).max(TAKE_OVER_LIST_MAX),
  }),
  /** The energy manager: Home Assistant's switches off and Home's program on; `waiting` until every room is taken. */
  energy: TakeOverStage.extend({ rule: RuleId.nullable(), problem: TakeOverProblem.nullable() }),
});
export type TakeOver = z.infer<typeof TakeOver>;

/** Shadow as it goes: the score today, the good days in a row, and proof that Home sent nothing. */
export const ShadowProgress = z.object({
  since: Timestamp,
  by: Name,
  /** Today's score so far (`ShadowDay.matched`) and its differences still to explain; null before a reading today. */
  today: z.object({ matched: Percent, toExplain: Count }).nullable(),
  goodDays: Count,
  needs: Count,
  /**
   * When the last of `needs` good days in a row ended: from then the flow offers Take over, and only offers it.
   * `keepListening` is when someone answered Keep listening after that, which hides the offer; Shadow carries on.
   */
  ready: Timestamp.nullable(),
  keepListening: Timestamp.nullable(),
  /** Commands the Home box sent to devices since Shadow began, from its own record: always 0 while it listens. */
  sent: Count,
  /** The tries the pause refused since Shadow began, with the latest few and who made them. */
  refused: z.object({
    count: Count,
    latest: z.array(z.object({ at: Timestamp, by: SetBy, device: DeviceId })).max(10),
  }),
  /** Home Assistant's automations and how many are on there, untouched; null while it can't be read. */
  homeAssistant: z.object({ automations: Count, on: Count }).nullable(),
});
export type ShadowProgress = z.infer<typeof ShadowProgress>;

/**
 * Where the move from Home Assistant stands, the same for every owner and admin, so anyone can leave the flow and
 * anyone pick it up where it was.
 */
export const Migration = z.object({
  state: MigrationState,
  /** The wizard's step it was left at; null before it starts and once Shadow or Take over began. */
  step: MigrationStep.nullable(),
  started: z.object({ by: Name, at: Timestamp }).nullable(),
  /**
   * The Home Assistant this Home box moves from: the address of its own connection (`homeAssistant`), Home Assistant's
   * id, and the Whombat the person picked it through, as the app named it. One per Home box.
   */
  homeAssistant: z
    .object({
      url: z.url({ protocol: /^https?$/ }),
      ha: HaInstanceId.nullable(),
      through: Name.nullable(),
      since: Timestamp,
    })
    .nullable(),
  /** While Shadow runs; null otherwise. */
  shadow: ShadowProgress.nullable(),
  /** Take over's steps once Bring in brought the home in; null before. */
  takeOver: TakeOver.nullable(),
  /** When everything was taken over; null while anything isn't. */
  done: Timestamp.nullable(),
});
export type Migration = z.infer<typeof Migration>;

/**
 * The move as the card on Home shows it, in the overview everyone reads (from 2.4), members included: Shadow with its
 * good days, ready to take over, or taking over with how many rooms Home runs so far. `step` and `guessesOpen` (where
 * the wizard was left, and the guesses nobody checked) only an owner or admin hears; a member hears them as null, and
 * the apps show a member no card before Shadow.
 */
export const MigrationCard = z.object({
  state: MigrationState,
  step: MigrationStep.nullable(),
  guessesOpen: Count.nullable(),
  /** While Shadow runs: good days in a row of `needs`, and whether they were reached (the offer to take over). */
  shadow: z.object({ goodDays: Count, needs: Count, ready: z.boolean() }).nullable(),
  /**
   * Once control is Home's: the rooms whose automations Home runs, of those it has something to take over in, and
   * whether the energy manager is Home's. Null before.
   */
  takeOver: z.object({ rooms: z.object({ taken: Count, of: Count }), energy: z.boolean() }).nullable(),
});
export type MigrationCard = z.infer<typeof MigrationCard>;

/** What Take over may move: control, one group of rooms, or the energy manager. */
export const TakeOverWhat = z.discriminatedUnion('stage', [
  z.strictObject({ stage: z.literal('control') }),
  z.strictObject({ stage: z.literal('room'), group: TakeOverGroupId }),
  z.strictObject({ stage: z.literal('energy') }),
]);

/**
 * What Hand back may give back: one group of rooms, the energy manager, or everything (the rooms, then the energy
 * manager, then control, which pauses it with the reason Shadow so Home listens again and the shadow week starts
 * over). Control alone is never handed back: a room can't stay taken over while Home sends nothing.
 */
export const HandBackWhat = z.discriminatedUnion('stage', [
  z.strictObject({ stage: z.literal('room'), group: TakeOverGroupId }),
  z.strictObject({ stage: z.literal('energy') }),
  z.strictObject({ stage: z.literal('everything') }),
]);

/**
 * One step of the move. Each is idempotent: asking for what already is answers the state as it is.
 *
 * - `step`: the wizard is at that step now (Continue, Back), so a person who leaves finds it there again.
 * - `home_assistant`: the Home box's connection (just set with `homeAssistant.set`) is the one to move from, picked
 *   through that Whombat; `home_assistant` `not_connected` when it has none that works.
 * - `shadow`: start Shadow: pause control with the reason Shadow (`migration` `not_brought_in` before Bring in,
 *   `hand_back_first` while anything is taken over).
 * - `keep_listening`: hide the offer to take over; Shadow carries on (`not_in_shadow` outside it).
 * - `take_over`: control (the owner's alone: it ends the pause, and Shadow), a group of rooms (its rules switch on and
 *   their Home Assistant automations off, at once, as `rules.switch`; `control_first` before control is Home's), or the
 *   energy manager (`rooms_first` before every group is taken).
 * - `hand_back`: a group of rooms or the energy manager, at any time (its rules off and their Home Assistant
 *   automations on again, as they were), or everything.
 */
export const MigrationSetInput = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('step'), step: MigrationStep }),
  z.strictObject({ do: z.literal('home_assistant'), through: Name, ha: HaInstanceId.nullable() }),
  z.strictObject({ do: z.literal('shadow') }),
  z.strictObject({ do: z.literal('keep_listening') }),
  z.strictObject({ do: z.literal('take_over'), what: TakeOverWhat }),
  z.strictObject({ do: z.literal('hand_back'), what: HandBackWhat }),
]);
export type MigrationSetInput = z.infer<typeof MigrationSetInput>;

/**
 * The least role `migration.set` needs for this input: taking control over is the owner's, as the Control switch is;
 * every other step is an admin's. An input that doesn't read needs the owner, so a check without it fails safe.
 */
export function migrationSetNeed(input: unknown): 'owner' | 'admin' {
  const read = MigrationSetInput.safeParse(input);
  if (!read.success) return 'owner';
  return read.data.do === 'take_over' && read.data.what.stage === 'control' ? 'owner' : 'admin';
}

/** Why the Home box didn't take a step of the move; nothing changed. */
export const MIGRATION_PROBLEMS = [
  'not_brought_in',
  'control_first',
  'rooms_first',
  'hand_back_first',
  'not_in_shadow',
] as const;
export const MigrationProblem = z.enum(MIGRATION_PROBLEMS);
