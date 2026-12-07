/**
 * Why a call got no answer. Whombat answers the first three itself (there is no Home box, or it can't be reached, or
 * this Whombat speaks another major), and `home_assistant` when it has no Home Assistant connection to hand over; the
 * rest come from whoever answers the call. The apps say each in plain words from their catalogs.
 */
import { z } from 'zod';
import { DeviceId, Name, Timestamp, ValueId } from './common.js';
import { RequestId, ValueRange } from './control.js';
import { HomeApiVersion, WhoMustUpdate } from './version.js';

export const HOME_ERROR_CODES = [
  'not_paired',
  'unreachable',
  'unsupported_version',
  'unknown_call',
  'owners_only',
  'not_found',
  'invalid_input',
  'no_box_waiting',
  'wrong_letters',
  'too_many_tries',
  'already_paired',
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
] as const;

export const HomeError = z.discriminatedUnion('code', [
  /** No Home box is paired with this Whombat. */
  z.object({ code: z.literal('not_paired') }),
  /**
   * The Home box doesn't answer; `since` is when it last did. The apps keep showing what they had, as of then. From 1.2,
   * with `device`: the Home box answers, but that device doesn't (a control was not sent, or got no answer at all).
   */
  z.object({ code: z.literal('unreachable'), since: Timestamp, device: DeviceId.optional() }),
  z.object({ code: z.literal('unsupported_version'), homeBox: HomeApiVersion, whoMustUpdate: WhoMustUpdate }),
  /** The answering side doesn't have this call (it speaks an older minor). */
  z.object({ code: z.literal('unknown_call'), call: z.string().max(64) }),
  /** Only an owner may do this. */
  z.object({ code: z.literal('owners_only') }),
  z.object({
    code: z.literal('not_found'),
    what: z.enum(['room', 'device', 'value', 'difference', 'preview', 'backup']),
  }),
  /** The input doesn't fit the call; the paths of what doesn't fit, for logs. */
  z.object({ code: z.literal('invalid_input'), paths: z.array(z.string().max(120)).max(8) }),
  /** Pairing: no Home box waits on the network, or not the one asked for. */
  z.object({ code: z.literal('no_box_waiting') }),
  /** Pairing: the letters were wrong; the Home box shows new ones now. */
  z.object({ code: z.literal('wrong_letters') }),
  /** Pairing: too many wrong tries; the Home box shows letters again at `until`. */
  z.object({ code: z.literal('too_many_tries'), until: Timestamp }),
  /** Pairing: this Whombat or that Home box is paired already. */
  z.object({ code: z.literal('already_paired') }),
  /** A Bring in preview that is too old or was used; read Home Assistant again. */
  z.object({ code: z.literal('expired') }),
  /** The Home box is doing this already (bringing in); try again at `until`. */
  z.object({ code: z.literal('busy'), until: Timestamp }),
  /**
   * Bring in: Home Assistant couldn't be read. `not_connected` when this Whombat has no Home Assistant connection,
   * `unreachable` when it doesn't answer, `refused` when it turns the token away, `not_admin` when the connection's
   * user may not read the KNX setup (Home Assistant shows it to administrators only), `no_knx` when Home Assistant
   * runs no KNX integration. An asker below 1.1 gets the last two as `refused`.
   */
  z.object({
    code: z.literal('home_assistant'),
    problem: z.enum(['not_connected', 'unreachable', 'refused', 'not_admin', 'no_knx']),
  }),
  /** The answer would be bigger than `HOME_MESSAGE_MAX_BYTES` even cut short; the Home box logs it as its own fault. */
  z.object({ code: z.literal('too_big') }),
  /**
   * Bring in from a GitHub repository or an upload: it couldn't be read (`unreadable`), it isn't there or this
   * Whombat's GitHub can't see it (`not_found`), it is too big (`too_big`), or it holds no Home Assistant configuration
   * (`no_config`).
   */
  z.object({
    code: z.literal('import_source'),
    source: z.enum(['github', 'upload']),
    problem: z.enum(['unreadable', 'not_found', 'too_big', 'no_config']),
  }),
  /** Restoring a backup: the recovery code doesn't open it (or the backup is damaged); nothing was changed. */
  z.object({ code: z.literal('wrong_recovery_code') }),
  /* From 1.2: control. */
  /** An owner paused control: nothing was sent. `since` and `by` say when and who. */
  z.object({ code: z.literal('paused'), since: Timestamp, by: Name.nullable() }),
  /** The value doesn't fit what may be set (outside min and max, off a step, not one of the states); nothing was sent. */
  z.object({ code: z.literal('out_of_range'), value: ValueId, range: ValueRange }),
  /**
   * Nothing was sent: the value is only read (`read_only`), this screen shows no widget for it (`not_on_this_screen`),
   * or it is a door or gate and the screen is locked (`unlock_first`).
   */
  z.object({
    code: z.literal('not_controllable'),
    value: ValueId,
    why: z.enum(['read_only', 'not_on_this_screen', 'unlock_first']),
  }),
  /**
   * It was sent at `sentAt` and the device didn't report it back in time. It may still: a live message with this
   * request and `confirmed: true` says so. The apps show the value as the device reports it, never as wanted.
   */
  z.object({ code: z.literal('not_confirmed'), request: RequestId, value: ValueId, sentAt: Timestamp }),
]);
export type HomeError = z.infer<typeof HomeError>;
export type HomeErrorCode = HomeError['code'];
