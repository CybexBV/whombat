/**
 * Home API 2.35: local media and displays (`media`, `media.act`) and the media grants of rules and scenes
 * (`media.review`, `media.grant`, `media.revoke`).
 *
 * The operator approves each player the Home box may reach (an audio player, a TV, a projector, a projection screen, an
 * AV receiver, a radio tuner or a media appliance) and gives it a key, a name, a room and what it offers: its input
 * sources, radio presets and remote keys, its volume ceiling, whether it joins player groups, and whether it is
 * private. The API carries only those keys, names and fixed words: never an address, a port, a credential, a hardware
 * identity or a protocol's own code.
 *
 * - **What is playing.** Everyone lists the players and player groups with their state now: power, playback, volume,
 *   mute, source, radio preset, a screen's position, the appliance's own status and faults, and whether that state is
 *   fresh. A state that isn't fresh is shown as it was with `fresh: false`, never as now. A person's row adds what they
 *   may ask of it now (`may`). A linked Whombat's screen gets the rows of players that aren't private, copied field by
 *   field without `may`, and never a group with a private member (`mediaAnswerFor`). An assistant never asks.
 * - **One action, once.** A person acts on one player with a request id (`media.act`). The Home box checks it as it
 *   checks a rule's step: the person's role now, the room, the player's operator approval and permission (Off, Ask me,
 *   Allowed: Ask me needs the person's `confirmed`), its limits, the sources and keys it lists, and at most
 *   `MEDIA_FAN_OUT_MAX` players reached. Joining players of other rooms is an owner's or admin's, and only with
 *   `crossRoom`. A refused action sent nothing (`refused`). An action that was sent says whether the player confirmed
 *   it by reading back (`confirmed`), only took it (`sent`), or failed, and then whether it may have acted
 *   (`uncertain`). The same request id answers the first answer again (`again`), never a second send. Nothing waits to
 *   be sent later: a player that is offline refuses now.
 * - **Grants for routines.** A rule's media steps act only with a grant an owner or admin gave after reading its review
 *   (`media.review`): every media step in order with its player, room, action, the players it reaches and its problem.
 *   The review's `review` digest changes with the steps, the players' rooms, identities and ceilings and the operation
 *   catalogue. Granting names the digest seen (`media.grant`); a review that changed since is refused (`stale`) and
 *   nothing is stored. A grant holds the operations and players reviewed, each pinned to its room, identity and volume
 *   ceiling, for 1 to 365 days or until revoked. A step outside it, or a player that moved or was replaced, refuses at
 *   its run (`no_grant`, `room_changed`, `identity_changed`) and the rule's other steps run as usual. Revoking takes
 *   effect at once, by any route of the person (`media.revoke`).
 *
 * Granting is on the home network or the box's own Link; every other media call by any route of the person. Refusals
 * are answers of the calls, so 2.35 adds no error code. Below 2.35 the calls are unknown, and a rule's media steps are
 * left out of what an older app reads (`media-for-minor.ts`).
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { DeviceId, Label, Name, RoomId, RuleId, SceneId, StateWord, Timestamp } from '../common.js';
import { RequestId } from '../control.js';
import type { HomeCallSpec } from './calls.js';
import type { HomeAsker } from './envelope.js';
import {
  HOME_MEDIA_MINOR,
  MEDIA_ACT_KINDS,
  MEDIA_FAN_OUT_MAX,
  MEDIA_REMOTE_KEYS,
  MediaAct,
  MediaActKind,
  MediaKey,
  MediaRemoteKey,
} from './media-steps.js';
import { OperationDigest, OperationPath } from './operation-reviews.js';
import type { HomeRole } from './people.js';
import { RULE_STEPS_MAX } from './rules.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/* Limits ---------------------------------------------------------------------------------------------------------- */

/** The most players and player groups a Home box keeps, and the most players on one page of `media`. */
export const MEDIA_PLAYERS_MAX = 32;
export const MEDIA_GROUPS_MAX = 16;
export const MEDIA_PLAYERS_PAGE_MAX = 16;
/** The most sources, radio presets and faults one player lists. */
export const MEDIA_SOURCES_MAX = 32;
export const MEDIA_PRESETS_MAX = 32;
export const MEDIA_FAULTS_MAX = 16;
/** The most media steps one review lists: a rule's steps and its until's. */
export const MEDIA_REVIEW_STEPS_MAX = RULE_STEPS_MAX * 2;
/** The longest media grant, in days. */
export const MEDIA_GRANT_MAX_DAYS = 365;

/* Words ----------------------------------------------------------------------------------------------------------- */

export const MEDIA_KINDS = [
  'media_player',
  'tv',
  'projector',
  'projection_screen',
  'av_receiver',
  'radio_tuner',
  'media_appliance',
] as const;
export const MediaKind = z.enum(MEDIA_KINDS);
export type MediaKind = z.infer<typeof MediaKind>;
/** How the Home box reaches a player: a documented local protocol, or one of its own devices (a screen's motor). */
export const MEDIA_VIA = ['heos', 'pjlink', 'avr_ip', 'home_device'] as const;
export const MEDIA_AVAILABILITY = ['online', 'degraded', 'offline', 'unknown'] as const;
export const MEDIA_POWER = ['off', 'standby', 'warming_up', 'on', 'cooling', 'fault', 'unknown'] as const;
export const MEDIA_PLAYBACK = ['idle', 'playing', 'paused', 'stopped', 'buffering', 'unknown'] as const;
export const MEDIA_APPLIANCE = [
  'ready',
  'busy',
  'warming_up',
  'cooling',
  'lamp_warning',
  'overtemp',
  'fan_fault',
  'cover_open',
  'filter_warning',
  'standby_network_off',
  'fault',
  'unknown',
] as const;
export const MEDIA_SCREEN_STATES = ['up', 'moving_up', 'down', 'moving_down', 'stopped', 'unknown'] as const;
export const MEDIA_SOURCE_KINDS = [
  'hdmi',
  'optical',
  'coax',
  'arc',
  'earc',
  'aux',
  'tuner',
  'radio',
  'cast',
  'network',
  'app',
  'internal',
  'other',
] as const;
/** A radio preset's band. A local stream is a preset the player keeps; no stream address ever crosses. */
export const MEDIA_RADIO_BANDS = ['fm', 'dab', 'preset', 'local_stream'] as const;
/** Who acted last on a player through the Home box: a person, a routine, a scene, a screen, a room's voice or a guest. */
export const MEDIA_ACTORS = ['person', 'rule', 'scene', 'screen', 'voice', 'guest'] as const;

/**
 * Why an action wasn't sent, or what went wrong after it was. Before sending: control is paused (`paused`) or a backup
 * is being restored (`restoring`); no such player (`unknown_player`); the operator's approval of it ended or was
 * withdrawn (`not_approved`); it is in another room than the one named (`wrong_room`) or moved since it was set up or
 * granted (`room_changed`); the asker may not (`not_allowed`: a member joining rooms, a private player for a screen);
 * its permission is Off (`permission_off`) or Ask me without the person's yes (`needs_confirm`); a routine's step has
 * no grant that covers it now (`no_grant`) or its grant ended (`grant_expired`) or was revoked (`grant_revoked`); the
 * player is offline (`offline`), busy (`busy`) or a lamp still cooling (`cooling`); it doesn't offer the action, the
 * source or the preset (`not_supported`, `unknown_source`, `unknown_preset`); a value outside its range or above its
 * ceiling (`out_of_range`) or options that don't fit (`invalid`); too many players reached or asks this minute
 * (`limit`); it isn't the device it was when granted (`identity_changed`); it was cancelled before sending
 * (`cancelled`). After sending: no answer in time (`timeout`); a person changed it by hand meanwhile
 * (`manual_override`); its state couldn't be confirmed (`unconfirmed`); or anything else (`failed`), which never says
 * more.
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

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const Percent = z.int().min(0).max(100);

/* `media` -------------------------------------------------------------------------------------------------------- */

/** What a person may ask of a player now: the actions, sources, presets and keys it offers, and its ceiling. */
export const MediaMay = z
  .strictObject({
    /** `ask`: the person says yes before each action (`media.act`'s `confirmed`). Off offers nothing (`may: null`). */
    permission: z.enum(['allowed', 'ask']),
    acts: z.array(MediaActKind).min(1).max(MEDIA_ACT_KINDS.length).refine(unique, 'each once'),
    sources: z
      .array(z.strictObject({ source: MediaKey, name: Label, kind: z.enum(MEDIA_SOURCE_KINDS) }))
      .max(MEDIA_SOURCES_MAX)
      .refine((all) => unique(all.map((s) => s.source)), 'each source once'),
    presets: z
      .array(z.strictObject({ preset: MediaKey, name: Label, band: z.enum(MEDIA_RADIO_BANDS) }))
      .max(MEDIA_PRESETS_MAX)
      .refine((all) => unique(all.map((p) => p.preset)), 'each preset once'),
    keys: z.array(MediaRemoteKey).max(MEDIA_REMOTE_KEYS.length).refine(unique, 'each key once'),
    /** The player's volume ceiling: no action sets more. */
    maxVolume: Percent,
  })
  .refine((m) => m.acts.includes('select_source') === m.sources.length > 0, 'sources with choosing one')
  .refine((m) => m.acts.includes('tune_radio') === m.presets.length > 0, 'presets with tuning one')
  .refine((m) => m.acts.includes('remote_action') === m.keys.length > 0, 'keys with pressing one');
export type MediaMay = z.infer<typeof MediaMay>;

/** The last action on a player through the Home box: who kind of asker, which action and how it went. */
export const MediaLast = z
  .strictObject({
    by: z.enum(MEDIA_ACTORS),
    act: MediaActKind,
    outcome: z.enum(['confirmed', 'sent', 'refused', 'failed']),
    uncertain: z.boolean(),
    why: MediaRefusal.nullable(),
    at: Timestamp,
  })
  .refine(
    (l) => (l.why !== null) === (l.outcome === 'refused' || l.outcome === 'failed'),
    'why, when it didn’t go',
  )
  .refine((l) => !l.uncertain || l.outcome === 'failed', 'only a failure after sending is uncertain');
export type MediaLast = z.infer<typeof MediaLast>;

/**
 * One player and its state as last observed. `fresh` says whether that observation is recent enough to stand for now;
 * `observed` is null before anything was heard. A field the player doesn't report is null.
 */
export const MediaPlayerRow = z
  .strictObject({
    player: MediaKey,
    device: DeviceId,
    /** The operator's name for it: text to show, never an instruction. */
    name: Name,
    room: RoomId,
    kind: MediaKind,
    via: z.enum(MEDIA_VIA),
    /** Private: never on a shared screen, through a room's voice or for a guest. */
    private: z.boolean(),
    availability: z.enum(MEDIA_AVAILABILITY),
    fresh: z.boolean(),
    observed: Timestamp.nullable(),
    power: z.enum(MEDIA_POWER),
    playback: z.enum(MEDIA_PLAYBACK),
    appliance: z.enum(MEDIA_APPLIANCE),
    volume: Percent.nullable(),
    muted: z.boolean().nullable(),
    source: MediaKey.nullable(),
    radio: MediaKey.nullable(),
    /** A projection screen's position (0 up, 100 down) and movement; null for anything else. */
    screen: z.strictObject({ state: z.enum(MEDIA_SCREEN_STATES), position: Percent.nullable() }).nullable(),
    group: MediaKey.nullable(),
    lampHours: z.int().min(0).max(1_000_000).nullable(),
    faults: z.array(StateWord).max(MEDIA_FAULTS_MAX).refine(unique, 'each fault once'),
    /** When someone last changed it by hand (front panel, its own remote), as the player reported. */
    manual: Timestamp.nullable(),
    last: MediaLast.nullable(),
    /** For a person: what they may ask of it now; null when nothing (Off, approval ended) or for a screen. */
    may: MediaMay.nullable(),
  })
  .refine((p) => (p.kind === 'projection_screen') === (p.screen !== null), 'a screen’s position for a screen')
  .refine((p) => !p.fresh || p.observed !== null, 'fresh only once observed');
export type MediaPlayerRow = z.infer<typeof MediaPlayerRow>;

/** A group of players playing together, as its leader reports it. */
export const MediaGroupRow = z
  .strictObject({
    group: MediaKey,
    name: Name,
    leader: MediaKey,
    members: z.array(MediaKey).min(1).max(MEDIA_FAN_OUT_MAX).refine(unique, 'each member once'),
    rooms: z.array(RoomId).min(1).max(MEDIA_FAN_OUT_MAX).refine(unique, 'each room once'),
    volume: Percent.nullable(),
    muted: z.boolean().nullable(),
    playback: z.enum(MEDIA_PLAYBACK),
    availability: z.enum(MEDIA_AVAILABILITY),
    /** Members that aren't connected now: the group is `degraded`, never shown as whole. */
    disconnected: z.array(MediaKey).max(MEDIA_FAN_OUT_MAX).refine(unique, 'each member once'),
    /** Whether any member is private. */
    private: z.boolean(),
  })
  .refine((g) => g.members.includes(g.leader), 'the leader is a member')
  .refine((g) => g.disconnected.every((m) => g.members.includes(m)), 'only members disconnect')
  .refine(
    (g) => g.disconnected.length === 0 || g.availability !== 'online',
    'a group missing a member isn’t whole',
  );
export type MediaGroupRow = z.infer<typeof MediaGroupRow>;

export const MediaInput = z.strictObject({ after: Cursor.optional() });
export type MediaInput = z.infer<typeof MediaInput>;

/** A page of players; the groups come whole with the first page and are null on the pages after it. */
export const MediaOutput = z
  .strictObject({
    players: z.array(MediaPlayerRow).max(MEDIA_PLAYERS_PAGE_MAX),
    groups: z.array(MediaGroupRow).max(MEDIA_GROUPS_MAX).nullable(),
    next: Cursor.nullable(),
  })
  .refine((o) => unique(o.players.map((p) => p.player)), 'each player once')
  .refine((o) => o.groups === null || unique(o.groups.map((g) => g.group)), 'each group once')
  .refine(fitsHomePage);
export type MediaOutput = z.infer<typeof MediaOutput>;

/**
 * `media` as `asker` may hear it. A person hears the Home box's answer for them. A linked Whombat's screen hears each
 * player that isn't private copied field by field without `may`, and each group without a private member, so nothing a
 * later minor adds to a row reaches a shared screen; an assistant hears nothing.
 */
export function mediaAnswerFor(asker: HomeAsker, output: MediaOutput): MediaOutput {
  if (asker.who === 'person') return output;
  if (asker.who === 'agent') return { players: [], groups: output.groups === null ? null : [], next: null };
  return {
    players: output.players
      .filter((p) => !p.private)
      .map((p) => ({
        player: p.player,
        device: p.device,
        name: p.name,
        room: p.room,
        kind: p.kind,
        via: p.via,
        private: false,
        availability: p.availability,
        fresh: p.fresh,
        observed: p.observed,
        power: p.power,
        playback: p.playback,
        appliance: p.appliance,
        volume: p.volume,
        muted: p.muted,
        source: p.source,
        radio: p.radio,
        screen: p.screen ? { state: p.screen.state, position: p.screen.position } : null,
        group: p.group,
        lampHours: p.lampHours,
        faults: [...p.faults],
        manual: p.manual,
        last: p.last ? { ...p.last } : null,
        may: null,
      })),
    groups:
      output.groups === null
        ? null
        : output.groups
            .filter((g) => !g.private)
            .map((g) => ({
              group: g.group,
              name: g.name,
              leader: g.leader,
              members: [...g.members],
              rooms: [...g.rooms],
              volume: g.volume,
              muted: g.muted,
              playback: g.playback,
              availability: g.availability,
              disconnected: [...g.disconnected],
              private: false,
            })),
    next: output.next,
  };
}

/* `media.act` ---------------------------------------------------------------------------------------------------- */

/**
 * One action on one player, once. `confirmed`: the person said yes to a player set to Ask me. `room`: the room the
 * person acts from; a player elsewhere refuses (`wrong_room`).
 */
export const MediaActInput = z.strictObject({
  player: MediaKey,
  act: MediaAct,
  request: RequestId,
  confirmed: z.boolean(),
  room: RoomId.optional(),
});
export type MediaActInput = z.infer<typeof MediaActInput>;

const actBase = {
  request: RequestId,
  player: MediaKey,
  /** The same request id came before: this is the first answer again, and nothing was sent twice. */
  again: z.boolean(),
};

export const MediaActOutput = z.discriminatedUnion('status', [
  /** Sent, and the player read back what was asked (`confirmed`) or only took it (`sent`). */
  z.strictObject({ ...actBase, status: z.literal('confirmed') }),
  z.strictObject({ ...actBase, status: z.literal('sent') }),
  /** Nothing was sent. */
  z
    .strictObject({ ...actBase, status: z.literal('refused'), why: MediaRefusal })
    .refine(
      (o) => o.why !== 'timeout' && o.why !== 'manual_override' && o.why !== 'unconfirmed',
      'a refusal sent nothing',
    ),
  /** Something went wrong; `uncertain`: it was sent and may have acted. */
  z.strictObject({ ...actBase, status: z.literal('failed'), why: MediaRefusal, uncertain: z.boolean() }),
]);
export type MediaActOutput = z.infer<typeof MediaActOutput>;

/* `media.review`, `media.grant`, `media.revoke` ----------------------------------------------------------------- */

/** The rule or scene a media grant is for. */
export const MediaSubject = z.union([z.strictObject({ rule: RuleId }), z.strictObject({ scene: SceneId })]);
export type MediaSubject = z.infer<typeof MediaSubject>;

/** One media step as the review checks it now, at its place among the saved steps. */
export const MediaReviewStep = z
  .strictObject({
    index: z
      .int()
      .min(0)
      .max(MEDIA_REVIEW_STEPS_MAX - 1),
    path: OperationPath,
    player: MediaKey,
    /** The player's room now; null when there is no such player. */
    room: RoomId.nullable(),
    act: MediaAct,
    crossRoom: z.boolean(),
    /** Every player the step reaches, itself and a group's members; empty when it can't run. */
    reaches: z.array(MediaKey).max(MEDIA_FAN_OUT_MAX).refine(unique, 'each player once'),
    problem: MediaRefusal.nullable(),
  })
  .refine((s) => s.problem !== null || s.reaches.includes(s.player), 'a step that runs reaches its player');
export type MediaReviewStep = z.infer<typeof MediaReviewStep>;

/** One player a grant holds, pinned as it was granted. */
export const MediaGrantPlayer = z.strictObject({
  player: MediaKey,
  room: RoomId,
  maxVolume: Percent,
  crossRoom: z.boolean(),
});

/**
 * The grant a rule or scene has. `active` acts while it covers each step (`covers`); `stale` was given for an operation
 * catalogue that changed since; `expired` and `revoked` act no more; `unreadable` can't be read and acts no more. Who
 * granted is said by role only.
 */
export const MediaGrantView = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('unreadable') }),
  z
    .strictObject({
      state: z.enum(['active', 'stale', 'expired', 'revoked']),
      by: z.enum(['owner', 'admin']),
      from: Timestamp,
      until: Timestamp.nullable(),
      operations: z.array(MediaActKind).min(1).max(MEDIA_ACT_KINDS.length).refine(unique, 'each once'),
      players: z
        .array(MediaGrantPlayer)
        .min(1)
        .max(MEDIA_PLAYERS_MAX)
        .refine((all) => unique(all.map((p) => p.player)), 'each player once'),
      /** Whether it holds every step of the review now: each operation and player, in its room. */
      covers: z.boolean(),
    })
    .refine((g) => g.until === null || Date.parse(g.from) < Date.parse(g.until), 'it ends after it starts')
    .refine((g) => g.state === 'active' || !g.covers, 'only an active grant covers'),
]);
export type MediaGrantView = z.infer<typeof MediaGrantView>;

export const MediaReviewInput = z.strictObject({ subject: MediaSubject });
export type MediaReviewInput = z.infer<typeof MediaReviewInput>;

/**
 * The review of a rule's or scene's media steps now. `blocks`: a grant is refused, for a step's problem or because
 * the steps together reach more than `MEDIA_FAN_OUT_MAX` players (`fanOut`). A subject without media steps has an
 * empty review, which grants nothing.
 */
export const MediaReviewOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('review'),
      subject: MediaSubject,
      review: OperationDigest,
      /** The media operations' version in the catalogue; a grant for another is `stale`. */
      family: z.int().min(1).max(1_000_000),
      fanOut: z.int().min(0).max(MEDIA_PLAYERS_MAX),
      steps: z.array(MediaReviewStep).max(MEDIA_REVIEW_STEPS_MAX),
      blocks: z.boolean(),
      grant: MediaGrantView.nullable(),
    })
    .refine((r) => unique(r.steps.map((s) => s.index)), 'each step once')
    .refine(
      (r) => r.blocks === (r.steps.some((s) => s.problem !== null) || r.fanOut > MEDIA_FAN_OUT_MAX),
      'blocks for a problem or too many players',
    )
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('refused'), why: z.literal('unknown_subject') }),
]);
export type MediaReviewOutput = z.infer<typeof MediaReviewOutput>;

/** Grant the media steps of a review seen, for `days` or (null) until revoked. It replaces any grant there was. */
export const MediaGrantInput = z.strictObject({
  subject: MediaSubject,
  reviewed: OperationDigest,
  days: z.int().min(1).max(MEDIA_GRANT_MAX_DAYS).nullable(),
});
export type MediaGrantInput = z.infer<typeof MediaGrantInput>;

/**
 * Why nothing was granted: another route than the home network or the box's own Link (`route`); no such rule or scene
 * (`unknown_subject`); its review changed since the one named (`stale`); the review blocks (`blocked`); it has no media
 * steps (`no_media`).
 */
export const MEDIA_GRANT_REFUSALS = ['route', 'unknown_subject', 'stale', 'blocked', 'no_media'] as const;

export const MediaGrantOutput = z.discriminatedUnion('status', [
  z
    .strictObject({ status: z.literal('granted'), review: OperationDigest, grant: MediaGrantView })
    .refine((o) => o.grant.state === 'active' && o.grant.covers, 'a grant given covers what was reviewed'),
  z.strictObject({ status: z.literal('refused'), why: z.enum(MEDIA_GRANT_REFUSALS) }),
]);
export type MediaGrantOutput = z.infer<typeof MediaGrantOutput>;

export const MediaRevokeInput = z.strictObject({ subject: MediaSubject });
export type MediaRevokeInput = z.infer<typeof MediaRevokeInput>;

/** Revoked now; a step of it that runs after refuses (`grant_revoked`). */
export const MediaRevokeOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('revoked') }),
  z.strictObject({ status: z.literal('refused'), why: z.enum(['unknown_subject', 'no_grant']) }),
]);
export type MediaRevokeOutput = z.infer<typeof MediaRevokeOutput>;

/* What the Home box's media runtime says, as the contract says it ------------------------------------------------ */

const RUNTIME_WHY: Readonly<Record<string, MediaRefusal>> = {
  paused: 'paused',
  restore_locked: 'restoring',
  unconfigured_target: 'unknown_player',
  endpoint_expired: 'not_approved',
  endpoint_revoked: 'not_approved',
  wrong_room: 'wrong_room',
  room_changed: 'room_changed',
  privilege_denied: 'not_allowed',
  permission_off: 'permission_off',
  permission_ask_required: 'needs_confirm',
  stale_grant: 'no_grant',
  grant_expired: 'grant_expired',
  grant_revoked: 'grant_revoked',
  device_offline: 'offline',
  device_busy: 'busy',
  cooling_lockout: 'cooling',
  unsupported_action: 'not_supported',
  unsupported_source: 'unknown_source',
  unsupported_preset: 'unknown_preset',
  out_of_range: 'out_of_range',
  invalid_arguments: 'invalid',
  rate_limited: 'limit',
  identity_mismatch: 'identity_changed',
  cancelled: 'cancelled',
  timeout: 'timeout',
  manual_override: 'manual_override',
  unconfirmed_state: 'unconfirmed',
};

/**
 * The word an app hears for the code the Home box's media runtime gave. Anything it doesn't name (a protocol error, a
 * restore that wasn't appropriate) is `failed`, and never says more.
 */
export function mediaRefusal(code: string): MediaRefusal {
  return Object.hasOwn(RUNTIME_WHY, code) ? (RUNTIME_WHY[code] as MediaRefusal) : 'failed';
}

/* Routes ---------------------------------------------------------------------------------------------------------- */

export const MEDIA_CALL_NAMES = [
  'media',
  'media.act',
  'media.review',
  'media.grant',
  'media.revoke',
] as const;
export type MediaCallName = (typeof MEDIA_CALL_NAMES)[number];

const ANY: readonly HomeRoute[] = ['home_network', 'own_link', 'whombat'];
const LOCAL: readonly HomeRoute[] = ['home_network', 'own_link'];

/** The routes a person's media call may come by. Granting is local; revoking only takes away, so it goes by any. */
export const MEDIA_CALL_ROUTES = {
  media: ANY,
  'media.act': ANY,
  'media.review': ANY,
  'media.grant': LOCAL,
  'media.revoke': ANY,
} as const satisfies Record<MediaCallName, readonly HomeRoute[]>;

export function mediaRouteAllowed(call: MediaCallName, route: HomeRoute): boolean {
  return (MEDIA_CALL_ROUTES[call] as readonly HomeRoute[]).includes(route);
}

/* For the apps ---------------------------------------------------------------------------------------------------- */

/**
 * What an app offers about media on one Home box, at the minor agreed with it and by the route it came: below 2.35
 * nothing (`older`); else players for everyone, acting by `may` in each row, and reviews and grants for owners and
 * admins, granting only on the home network or the box's own Link.
 */
export function mediaView(
  minor: number,
  asker: { readonly role: HomeRole; readonly route: HomeRoute },
):
  | { readonly view: 'older' }
  | { readonly view: 'shown'; readonly review: boolean; readonly grant: boolean } {
  if (!Number.isSafeInteger(minor) || minor < HOME_MEDIA_MINOR) return { view: 'older' };
  const manages = asker.role === 'owner' || asker.role === 'admin';
  return {
    view: 'shown',
    review: manages,
    grant: manages && mediaRouteAllowed('media.grant', asker.route),
  };
}

/* The calls ------------------------------------------------------------------------------------------------------- */

const spec = <I extends z.ZodType, O extends z.ZodType>(
  input: I,
  output: O,
  over: {
    readonly need?: HomeRole;
    readonly screens?: boolean;
    readonly changes?: HomeCallSpec['changes'];
  } = {},
) => ({
  input,
  output,
  answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
  need: (over.need ?? 'member') as HomeCallSpec['need'],
  whombatOwner: false,
  screens: over.screens ?? false,
  agents: false,
  changes: (over.changes ?? 'nothing') as HomeCallSpec['changes'],
  since: HOME_MEDIA_MINOR,
});

/**
 * The five calls, for `HOME_CALLS`. Everyone lists and acts, and a linked Whombat's screen may list with the `screens`
 * job; reviews and grants are for owners and admins. No assistant asks any of them.
 */
export const MEDIA_CALL_SPECS = {
  media: spec(MediaInput, MediaOutput, { screens: true }),
  'media.act': spec(MediaActInput, MediaActOutput, { changes: 'devices' }),
  'media.review': spec(MediaReviewInput, MediaReviewOutput, { need: 'admin' }),
  'media.grant': spec(MediaGrantInput, MediaGrantOutput, { need: 'admin', changes: 'rules' }),
  'media.revoke': spec(MediaRevokeInput, MediaRevokeOutput, { need: 'admin', changes: 'rules' }),
} as const satisfies Record<MediaCallName, HomeCallSpec>;
