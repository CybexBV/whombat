/**
 * Home API 2.35: a local media or display action, as a person sends it (`media.act`) and as a rule's step holds it
 * (`RuleDo` `media`). The players, groups, sources and presets are the operator's: each is named by the operator's key
 * (`living-tv`, `hdmi-1`), never by an address, a vendor's id or a protocol's own code. An action names only what the
 * player offers (`media`'s `may`); the Home box checks it again, with the person's role, the room, the player's
 * permission and its limits, before anything is sent, and never sends it twice.
 *
 * A rule's media step reads as `{ do: 'media', player, act, room? }`. `room` pins the room the step expects the player
 * to be in: when the player has moved since, the step refuses (`wrong_room`, `room_changed`) instead of acting
 * elsewhere. A step acts only with an owner's or admin's grant for that rule (`media.review`, `media.grant`); without
 * one, or with one that no longer covers it, the step refuses (`no_grant`) and the rule's other steps run as usual.
 * Below 2.35 a rule's media steps are left out and the rule can't be saved over (`media-for-minor.ts`). From 2.39 a
 * scene holds media steps of the same parts, each pinning its room (`media-scene.ts`).
 */
import { z } from 'zod';
import { RoomId } from '../common.js';

/** The minor of major 2 that brings media and displays, online accounts and the maintenance review. */
export const HOME_MEDIA_MINOR = 35;

const KEY = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;
/** The operator's key for a player, a player group, an input source or a radio preset. */
export const MediaKey = z.string().regex(KEY);
export type MediaKey = z.infer<typeof MediaKey>;

/** The most players one action may reach, members of a group included. */
export const MEDIA_FAN_OUT_MAX = 16;
/** The largest volume step one action takes, in percent. */
export const MEDIA_VOLUME_STEP_MAX = 10;

/** The remote keys Home sends: no free text, no other codes. */
export const MEDIA_REMOTE_KEYS = [
  'play',
  'pause',
  'stop',
  'next',
  'previous',
  'home',
  'menu',
  'back',
  'up',
  'down',
  'left',
  'right',
  'select',
  'av_mute_on',
  'av_mute_off',
  'input_cycle',
] as const;
export const MediaRemoteKey = z.enum(MEDIA_REMOTE_KEYS);
export type MediaRemoteKey = z.infer<typeof MediaRemoteKey>;

/** How a motorized projection screen moves. */
export const MEDIA_SCREEN_MOVES = ['deploy', 'retract', 'stop'] as const;
export const MediaScreenMove = z.enum(MEDIA_SCREEN_MOVES);

/** Every kind of media action; each is an operation of the Home box's catalogue under the same name. */
export const MEDIA_ACT_KINDS = [
  'set_volume',
  'step_volume',
  'set_mute',
  'select_source',
  'tune_radio',
  'group_join',
  'group_leave',
  'group_volume',
  'display_power',
  'screen_power',
  'remote_action',
] as const;
export const MediaActKind = z.enum(MEDIA_ACT_KINDS);
export type MediaActKind = z.infer<typeof MediaActKind>;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const Percent = z.int().min(0).max(100);
const Members = z
  .array(MediaKey)
  .min(1)
  .max(MEDIA_FAN_OUT_MAX - 1)
  .refine(unique, 'each player once');

/**
 * One action on one player. A volume is whole percent and never above the player's own ceiling; a step is 1 to 10
 * percent; a source and a preset are ones the player lists; joining players into a group names its leader and the
 * members that join it, and whether they may be in other rooms (`crossRoom`, an owner's or admin's choice only); a
 * group's volume names the group; a screen's position goes only with a move.
 */
export const MediaAct = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('set_volume'), percent: Percent }),
  z.strictObject({
    kind: z.literal('step_volume'),
    direction: z.enum(['up', 'down']),
    stepPct: z.int().min(1).max(MEDIA_VOLUME_STEP_MAX),
  }),
  z.strictObject({ kind: z.literal('set_mute'), muted: z.boolean() }),
  z.strictObject({ kind: z.literal('select_source'), source: MediaKey }),
  z.strictObject({ kind: z.literal('tune_radio'), preset: MediaKey }),
  z
    .strictObject({
      kind: z.literal('group_join'),
      leader: MediaKey,
      members: Members,
      crossRoom: z.boolean(),
    })
    .refine((a) => !a.members.includes(a.leader), 'the leader leads, it doesn’t join'),
  z.strictObject({ kind: z.literal('group_leave'), members: Members }),
  z.strictObject({ kind: z.literal('group_volume'), group: MediaKey, percent: Percent }),
  z.strictObject({ kind: z.literal('display_power'), on: z.boolean() }),
  z
    .strictObject({
      kind: z.literal('screen_power'),
      move: MediaScreenMove,
      positionPct: Percent.optional(),
    })
    .refine((a) => a.move !== 'stop' || a.positionPct === undefined, 'a position goes with a move'),
  z.strictObject({ kind: z.literal('remote_action'), key: MediaRemoteKey }),
]);
export type MediaAct = z.infer<typeof MediaAct>;

/**
 * Why an action wasn't sent (`media.act`, a routine's step, from 2.39 a scene's step), or what went wrong after it was.
 * Before sending: control is paused (`paused`) or a backup is being restored (`restoring`); no such player
 * (`unknown_player`); the operator's approval of it ended or was withdrawn (`not_approved`); it is in another room than
 * the one named (`wrong_room`) or moved since it was set up or granted (`room_changed`); the asker may not
 * (`not_allowed`: a member joining rooms, a private player for a screen); its permission is Off (`permission_off`) or
 * Ask me without the person's yes (`needs_confirm`); a routine's or scene's step has no grant that covers it now
 * (`no_grant`) or its grant ended (`grant_expired`) or was revoked (`grant_revoked`); the player is offline
 * (`offline`), busy (`busy`) or a lamp still cooling (`cooling`); it doesn't offer the action, the source or the preset
 * (`not_supported`, `unknown_source`, `unknown_preset`); a value outside its range or above its ceiling
 * (`out_of_range`) or options that don't fit (`invalid`); too many players reached or asks this minute (`limit`); it
 * isn't the device it was when granted (`identity_changed`); it was cancelled before sending (`cancelled`). After
 * sending: no answer in time (`timeout`); a person changed it by hand meanwhile (`manual_override`); its state couldn't
 * be confirmed (`unconfirmed`); or anything else (`failed`), which never says more.
 */
export const MEDIA_REFUSALS = [
  'paused',
  'restoring',
  'unknown_player',
  'not_approved',
  'wrong_room',
  'room_changed',
  'not_allowed',
  'permission_off',
  'needs_confirm',
  'no_grant',
  'grant_expired',
  'grant_revoked',
  'offline',
  'busy',
  'cooling',
  'not_supported',
  'unknown_source',
  'unknown_preset',
  'out_of_range',
  'invalid',
  'limit',
  'identity_changed',
  'cancelled',
  'timeout',
  'manual_override',
  'unconfirmed',
  'failed',
] as const;
export const MediaRefusal = z.enum(MEDIA_REFUSALS);
export type MediaRefusal = z.infer<typeof MediaRefusal>;
/** The words only an action that was sent can end with: a refusal sent nothing, so it never says one of them. */
export const MEDIA_AFTER_SENDING: readonly MediaRefusal[] = ['timeout', 'manual_override', 'unconfirmed'];

/** The fields of a rule's media step, for `RuleDo` (`rules.ts`). */
export const RULE_MEDIA_STEP = {
  do: z.literal('media'),
  player: MediaKey,
  act: MediaAct,
  /** The room the step expects the player in; it refuses rather than act in another. */
  room: RoomId.optional(),
} as const;

/** Whether a rule's step, as sent or stored, is a 2.35 media step. */
export function ruleDoUses235(step: unknown): boolean {
  return typeof step === 'object' && step !== null && (step as { do?: unknown }).do === 'media';
}
