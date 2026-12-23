/**
 * Why a call got no answer, in Home API 2. Whombat answers the ones about its own links and tunnels (`not_linked`,
 * `unreachable`, the joining and invite errors, `tunnel`); the Home box answers the rest inside the sealed session,
 * where Whombat can't read them. The apps say each in plain words from their catalogs.
 *
 * The codes 1.x and 2 share keep 1.x's shape, so a 2.0 answer refusing a 1.x app (`unsupported_version`) reads in
 * 1.x too. The words 2.1 adds come only from 2.1's calls, so an asker at 2.0 never hears them; Whombat's session
 * request carries them for a screen's `scenes.apply`, and its error shape (`@whombat/protocol`) has them too. So it is
 * with 2.4's words, which come only from the move's calls (`migration.ts`), and 2.7's, which come only from remote
 * help's (`remote-help.ts`). 2.14's `rule_not_editable` and `check_needed` answer older calls (`rules.draft`,
 * `rules.switch`), so an asker below 2.14 hears them as `unsupported_version` (`errorForMinor`). 2.28 adds no word: a
 * save or switch an operation refuses answers `invalid_input`, `not_controllable` or `expired` as before, with the
 * problem in `operation`, which an asker below 2.28 doesn't hear. 2.46's `held` and `confirm_control` answer `control`.
 * An asker below 2.46 hears them as `unsupported_version` and its app changes nothing.
 */
import { z } from 'zod';
import { DeviceId, Name, RuleId, Timestamp, ValueId } from '../common.js';
import { RequestId, ValueRange } from '../control.js';
import { HomeApiVersion, WhoMustUpdate } from '../version.js';
import { ConnectorCallProblem } from './connectors.js';
import { MatterCommissionProblem } from './device-setup.js';
import { MigrationProblem } from './migration.js';
import { MoveAiCallProblem } from './move-ai.js';
import { ConfirmControlError, HeldError } from './native-control.js';
import { OperationRefusal } from './operation-reviews.js';
import { HomeRole, LinkJob } from './people.js';
import { RuleCheckState } from './rule-checks.js';

/**
 * Why remote help couldn't be turned on (2.7, `remote-help.ts`), in Whombat's words: the owner has a passkey here and
 * sent no touch (`passkey_required`), the touch didn't check or no begin was live (`passkey_failed`), Forever on a box
 * that doesn't offer it, a box without remote help or whose support service doesn't answer (`remote_help_unavailable`,
 * `remote_help_busy`), or the box's own Link is off, so support couldn't reach it (`link_off`).
 */
export const HOME_REMOTE_HELP_PROBLEMS = [
  'passkey_required',
  'passkey_failed',
  'forever_not_allowed',
  'remote_help_unavailable',
  'remote_help_busy',
  'link_off',
] as const;
export const HomeRemoteHelpProblem = z.enum(HOME_REMOTE_HELP_PROBLEMS);
export type HomeRemoteHelpProblem = z.infer<typeof HomeRemoteHelpProblem>;

/**
 * Why nothing came along from a Whombat (2.62, `bring-along.ts`): the person has no passkey there that works where they are, or
 * sent no touch (`passkey_required`), has only ones the Whombat has known for less than a day (`passkey_new`), the touch didn't
 * check, or the yes ended (`expired`: ask again).
 */
export const BRING_REFUSALS = ['passkey_required', 'passkey_new', 'passkey_failed', 'expired'] as const;
export const BringRefusal = z.enum(BRING_REFUSALS);
export type BringRefusal = z.infer<typeof BringRefusal>;

export const HOME_ERROR_CODES = [
  'not_linked',
  'unreachable',
  'unsupported_version',
  'unknown_call',
  'not_allowed',
  'not_found',
  'invalid_input',
  'job_off',
  'no_box_waiting',
  'wrong_letters',
  'too_many_tries',
  'already_joined',
  'waiting_approval',
  'not_approved',
  'invite',
  'removed',
  'full',
  'only_owner',
  'tunnel',
  'expired',
  'busy',
  'home_assistant',
  'too_big',
  'import_source',
  'wrong_recovery_code',
  'paused',
  'out_of_range',
  'not_controllable',
  'not_confirmed',
  /* From 2.4. */
  'migration',
  /* From 2.7. */
  'remote_help',
  'bring',
  /* From 2.8. */
  'matter',
  /* From 2.9. */
  'connector',
  /* From 2.14. */
  'conflict',
  'rule_not_editable',
  'check_needed',
  'move_ai',
  'held',
  'confirm_control',
] as const;

export const HomeError = z.discriminatedUnion('code', [
  /** This Whombat has no link to that Home box (or to any). */
  z.object({ code: z.literal('not_linked') }),
  /**
   * The Home box doesn't answer; `since` is when it last did. The apps keep showing what they had, as of then. With
   * `device`: the Home box answers, but that device doesn't (1.2's).
   */
  z.object({ code: z.literal('unreachable'), since: Timestamp, device: DeviceId.optional() }),
  /** The other side speaks another major: the Home box's version, and who must update. */
  z.object({ code: z.literal('unsupported_version'), homeBox: HomeApiVersion, whoMustUpdate: WhoMustUpdate }),
  /** The answering side doesn't have this call (it speaks an older minor). */
  z.object({ code: z.literal('unknown_call'), call: z.string().max(64) }),
  /** The asker's role is less than the call needs; `need` is the least role that may. */
  z.object({ code: z.literal('not_allowed'), need: HomeRole }),
  z.object({
    code: z.literal('not_found'),
    what: z.enum([
      'room',
      'device',
      'value',
      'difference',
      'preview',
      'backup',
      'person',
      'way',
      'invite',
      'join',
      'box',
      'tunnel',
      /* From 2.1. */
      'rule',
      'scene',
      'draft',
      /* From 2.4: a guess to check, a group of rooms to take over. */
      'review_item',
      'room_group',
      /* From 2.5: floors and discovered network candidates. */
      'floor',
      'discovered',
      /* From 2.7: a remote help visit without a command line. */
      'visit',
      /* From 2.9: a connector, a build, a connector's setup, a sign-in of the builder. */
      'connector',
      'build',
      'setup',
      'signin',
      /* From 2.14: a dashboard, a suggestion of the AI move. */
      'dashboard',
      'proposal',
      /* From 2.39: an event, a list item or a timer on a dashboard's household board. */
      'event',
      'item',
      'timer',
    ]),
  }),
  /**
   * The input doesn't fit the call; the paths of what doesn't fit, for logs. From 2.28 a save or switch whose effects
   * can't run as written says why with `operation` (`operation-reviews.ts`), the place again in `paths`.
   */
  z.object({
    code: z.literal('invalid_input'),
    paths: z.array(z.string().max(120)).max(8),
    operation: OperationRefusal.optional(),
  }),
  /** The owner hasn't allowed this Whombat that job. */
  z.object({ code: z.literal('job_off'), job: LinkJob }),
  /** Joining: no Home box shows letters on the network, or not the one asked for. */
  z.object({ code: z.literal('no_box_waiting') }),
  /** Joining: the letters were wrong; the Home box shows new ones now. */
  z.object({ code: z.literal('wrong_letters') }),
  /** Joining: too many wrong tries; the Home box shows letters again at `until`. */
  z.object({ code: z.literal('too_many_tries'), until: Timestamp }),
  /** Joining: this way in is on the Home box already. */
  z.object({ code: z.literal('already_joined') }),
  /** Joining: the letters were right and the owner hasn't said yes yet; the join lapses at `until`. */
  z.object({ code: z.literal('waiting_approval'), until: Timestamp }),
  /** Joining: the owner said no, or didn't answer in time. */
  z.object({ code: z.literal('not_approved') }),
  /** An invite that isn't known, ran out, was used, or is for another Home box. */
  z.object({
    code: z.literal('invite'),
    problem: z.enum(['unknown', 'expired', 'used', 'other_box']),
  }),
  /** The owner removed this person or this way in. */
  z.object({ code: z.literal('removed') }),
  /**
   * The Home box has as many people, ways in, invites or waiting joins as it keeps; or (`boxes`, Whombat's answer to
   * `boxes.add`) this Whombat links as many Home boxes as it may.
   */
  z.object({
    code: z.literal('full'),
    what: z.enum([
      'people',
      'ways',
      'invites',
      'joins',
      'boxes',
      /* From 2.1. */ 'rules',
      'scenes',
      /* From 2.14. */ 'dashboards',
      /* From 2.39: a household board's events, a list's items or its timers (`dashboard-planner.ts`). */
      'planner',
    ]),
  }),
  /** The owner can't leave, be removed or lose their role: there is always one owner. */
  z.object({ code: z.literal('only_owner') }),
  /** A sealed tunnel closed, or this Whombat carries as many as it may. */
  z.object({ code: z.literal('tunnel'), problem: z.enum(['closed', 'too_many']) }),
  /**
   * A Bring in preview that is too old or was used; read Home Assistant again. From 2.28 also a save or switch whose
   * review changed since the one named, or whose approval is out of date, with `operation`: review it again.
   */
  z.object({ code: z.literal('expired'), operation: OperationRefusal.optional() }),
  /** The Home box is doing this already (bringing in); try again at `until`. */
  z.object({ code: z.literal('busy'), until: Timestamp }),
  /**
   * Bring in or Compare: Home Assistant couldn't be read (1.1's problems). From 2.1 also switching a rule on: a
   * counterpart couldn't be switched off there (`not_found`: Home Assistant has no such entity), so the rule stays off.
   */
  z.object({
    code: z.literal('home_assistant'),
    problem: z.enum([
      'not_connected',
      'unreachable',
      'refused',
      'not_admin',
      'no_knx',
      /* From 2.1. */ 'not_found',
    ]),
  }),
  /** The answer would be bigger than `HOME_MESSAGE_MAX_BYTES` even cut short; the Home box logs it as its own fault. */
  z.object({ code: z.literal('too_big') }),
  z.object({
    code: z.literal('import_source'),
    /** 2 reads only a zip the admin's app sends; 1.x's GitHub and Whombat uploads are gone. */
    source: z.enum(['zip']),
    problem: z.enum(['unreadable', 'not_found', 'too_big', 'no_config']),
  }),
  /** Restoring a backup or getting the Home box back: the recovery code doesn't open it; nothing was changed. */
  z.object({ code: z.literal('wrong_recovery_code') }),
  /* Control, as 1.2. */
  /** The owner paused control: nothing was sent. */
  z.object({ code: z.literal('paused'), since: Timestamp, by: Name.nullable() }),
  /** The value doesn't fit what may be set; nothing was sent. */
  z.object({ code: z.literal('out_of_range'), value: ValueId, range: ValueRange }),
  /**
   * Nothing was sent: the value is only read, this screen doesn't show it, or a door wants the screen unlocked. From
   * 2.28 a save or switch with a step whose destination another route writes, with `operation`.
   */
  z.object({
    code: z.literal('not_controllable'),
    value: ValueId,
    // From Home API 2.46 a setting that cannot displace an existing choice has no review.
    why: z.enum(['read_only', 'not_on_this_screen', 'unlock_first', 'held']),
    operation: OperationRefusal.optional(),
  }),
  /** It was sent at `sentAt` and the device didn't report it back in time; a live message may still confirm it. */
  z.object({ code: z.literal('not_confirmed'), request: RequestId, value: ValueId, sentAt: Timestamp }),
  /**
   * From 2.4, a step of the move from Home Assistant out of its order; nothing changed. Shadow or Take over before
   * Bring in brought the home in (`not_brought_in`), a room before control is Home's (`control_first`), the energy
   * manager before every room is (`rooms_first`), Shadow while anything is taken over (`hand_back_first`), or Keep
   * listening outside Shadow (`not_in_shadow`).
   */
  z.object({ code: z.literal('migration'), problem: MigrationProblem }),
  /** From 2.7, remote help couldn't be turned on (`HOME_REMOTE_HELP_PROBLEMS`); nothing changed. */
  z.object({ code: z.literal('remote_help'), problem: HomeRemoteHelpProblem }),
  z.object({ code: z.literal('bring'), problem: BringRefusal }),
  /** From 2.8, Matter commissioning failed (`MATTER_COMMISSION_PROBLEMS`). */
  z.object({ code: z.literal('matter'), problem: MatterCommissionProblem }),
  /** From 2.9, a connectors or builder call changed nothing (`CONNECTOR_CALL_PROBLEMS`). */
  z.object({ code: z.literal('connector'), problem: ConnectorCallProblem }),
  /**
   * From 2.14, someone saved it first: the dashboard is at `revision` now, not at the one the save named; nothing
   * changed. Read it again.
   */
  z.object({ code: z.literal('conflict'), what: z.enum(['dashboard']), revision: z.number().int().min(1) }),
  /** From 2.14, `rules.draft` for a rule the API can't say in full (`editable: false`); nothing changed. */
  z.object({ code: z.literal('rule_not_editable'), rule: RuleId }),
  /**
   * From 2.14, switching on a rule (or its group) whose check isn't `matched`: `rule` is the first whose check isn't,
   * and how it stands. It stays off; the owner may take it over `anyway`.
   */
  z.object({
    code: z.literal('check_needed'),
    rule: RuleId,
    state: RuleCheckState.exclude(['matched']),
  }),
  /** From 2.14, a call of the AI move changed nothing (`MOVE_AI_CALL_PROBLEMS`). */
  z.object({ code: z.literal('move_ai'), problem: MoveAiCallProblem }),
  /**
   * From 2.46, a `control` on a target's value sent nothing: Home would ask the person to confirm replacing a choice
   * (`confirmation_required`), or can't take it now (`native-control.ts`).
   */
  HeldError,
  ConfirmControlError,
]);
export type HomeError = z.infer<typeof HomeError>;
export type HomeErrorCode = HomeError['code'];
