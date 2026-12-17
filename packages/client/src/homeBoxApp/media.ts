/**
 * Local media players and displays in the apps (Home API 2.35, `docs/contracts/home-media.md`): who sees what on which
 * route, each player's row with its state as Home last heard it, the controls a person may use now, what came of one
 * action, an automation's player and screen steps as the Home box reviews them, and the grant an owner or admin gives
 * them. Pure and shared by the web and the phone; `mediaReact.ts` reads and asks.
 *
 * A state that isn't fresh is said as it was, with when Home heard it, never as now. Every action is one press with a
 * request id of its own: nothing is queued, retried or sent again by itself, and an answer that never came is said as
 * unknown, never as done. A grant names the review the person read; a review that changed since is read again, never
 * granted in its place.
 */
import { formatLocaleList, formatLocaleOf } from '@whombat/core/i18n';
import {
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  MEDIA_FAN_OUT_MAX,
  type MEDIA_GRANT_REFUSALS,
  type MediaAct,
  type MediaActOutput,
  type MediaGrantView,
  type MediaGroupRow,
  type MediaPlayerRow,
  type MediaRemoteKey,
  type MediaReviewOutput,
  type MediaReviewStep,
  type MediaRevokeOutput,
  type MediaSubject,
  mediaView,
  type RuleBody,
} from '@whombat/home-api/v2';
import { formatHomeStateWord } from '../homeBox/format';
import { homeMediaSceneWords } from '../homeBox/mediaScene';
import { type HomeMediaNames, homeMediaActText, homeMediaWords, NO_MEDIA_NAMES } from '../homeBox/mediaSteps';
import { type HomeViewOptions, homeClock, homeDayKey } from '../homeBox/when';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  MediaAct,
  MediaActKind,
  MediaActOutput,
  MediaGrantView,
  MediaGroupRow,
  MediaKind,
  MediaPlayerRow,
  MediaRefusal,
  MediaRemoteKey,
  MediaReviewOutput,
  MediaReviewStep,
  MediaSubject,
} from '@whombat/home-api/v2';
export {
  MEDIA_FAN_OUT_MAX,
  MEDIA_GRANT_MAX_DAYS,
  MEDIA_PLAYERS_MAX,
  MEDIA_REMOTE_KEYS,
  MEDIA_VOLUME_STEP_MAX,
} from '@whombat/home-api/v2';

type Review = Extract<MediaReviewOutput, { status: 'review' }>;
export type HomeMediaGrantRefusal = (typeof MEDIA_GRANT_REFUSALS)[number];
export type HomeMediaRevokeRefusal = Extract<MediaRevokeOutput, { status: 'refused' }>['why'];

const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));

/* Who sees what ------------------------------------------------------------------------------------------------- */

/** Who asks, and how: their role, the route of their session, and whether it is open now. */
export interface HomeMediaAsker {
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
}

export type HomeMediaAccess =
  /** Below 2.35: no players or screens anywhere, and no media steps offered. */
  | { view: 'older' }
  | {
      view: 'shown';
      /** An action may be sent now: a session is open (any route). */
      act: boolean;
      /** The person is an owner or admin: they read an automation's media review. */
      review: boolean;
      /** They may grant now: an owner or admin, connected on the home network or the box's own Link. */
      grant: boolean;
      connected: boolean;
      /** Owners and admins join players of other rooms, only ever as an explicit choice. */
      crossRoom: boolean;
    };

/**
 * What a page offers about media now, as the contract's `mediaView` decides: a role the app doesn't know yet counts as
 * a member, and a session that isn't open as a Whombat's route, so nothing is offered that Home would refuse.
 */
export function homeMediaAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  asker: HomeMediaAsker,
): HomeMediaAccess {
  const minor = api && api.major === 2 ? api.minor : -1;
  const role: HomeRole = asker.role ?? 'member';
  const route: HomeRoute = asker.connected && asker.route ? asker.route : 'whombat';
  const seen = mediaView(minor, { role, route });
  if (seen.view === 'older') return { view: 'older' };
  return {
    view: 'shown',
    act: asker.connected,
    review: seen.review,
    grant: seen.grant && asker.connected,
    connected: asker.connected,
    crossRoom: role === 'owner' || role === 'admin',
  };
}

/* Times --------------------------------------------------------------------------------------------------------- */

function dayText(iso: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(iso));
}

/** `today` with the time, else `other` with the date: “at 20:14”, “on 3 December”. */
function whenText(
  iso: string,
  now: number,
  today: string,
  other: string,
  o: HomeViewOptions,
  vars = {},
): string {
  const at = new Date(iso);
  return homeDayKey(at, o) === homeDayKey(new Date(now), o)
    ? fill(today, { ...vars, time: homeClock(at, o) })
    : fill(other, { ...vars, date: dayText(iso, o) });
}

/* A player's row ------------------------------------------------------------------------------------------------ */

/** What a person may ask of a player now, from its `may`; null when nothing (Off, approval ended, a screen's view). */
export interface HomeMediaControls {
  /** It asks before each action: the person says yes first (`confirmed`). */
  ask: boolean;
  volume: { now: number | null; max: number; set: boolean; step: boolean } | null;
  mute: { muted: boolean | null } | null;
  sources: readonly { source: string; name: string; on: boolean }[] | null;
  presets: readonly { preset: string; name: string; on: boolean }[] | null;
  /** On, off, or unknown (null) as Home last heard it. */
  power: { on: boolean | null } | null;
  screen: { state: string; position: number | null } | null;
  keys: readonly MediaRemoteKey[] | null;
  /** It may lead others to play together with it. */
  join: boolean;
  /** It is in a group and may leave it. */
  leave: boolean;
  /** Its group's volume, when it may set it. */
  groupVolume: { group: string; name: string; now: number | null } | null;
}

export interface HomeMediaPlayerView {
  key: string;
  name: string;
  kind: MediaPlayerRow['kind'];
  kindText: string;
  room: string;
  roomName: string;
  availability: MediaPlayerRow['availability'];
  fresh: boolean;
  /** Its state in a few words: power, playback, input or station, volume and anything it reports. */
  line: string;
  /** When Home last heard it, when that doesn't stand for now; null while it is fresh. */
  stale: string | null;
  notes: string[];
  last: string | null;
  private: boolean;
  controls: HomeMediaControls | null;
  /** Why its controls can't send now: offline (the app), not connected (the player), or nothing offered. */
  blocked: 'away' | 'offline' | 'look' | null;
  row: MediaPlayerRow;
}

function powerOn(power: MediaPlayerRow['power']): boolean | null {
  if (power === 'on' || power === 'warming_up') return true;
  if (power === 'off' || power === 'standby' || power === 'cooling') return false;
  return null;
}

/** What a player may be asked now, from its `may` and its state. */
export function homeMediaControls(
  row: MediaPlayerRow,
  groups: readonly MediaGroupRow[] | null,
): HomeMediaControls | null {
  const may = row.may;
  if (!may) return null;
  const has = (kind: MediaAct['kind']) => may.acts.includes(kind);
  const group = row.group ? (groups?.find((g) => g.group === row.group) ?? null) : null;
  return {
    ask: may.permission === 'ask',
    volume:
      has('set_volume') || has('step_volume')
        ? { now: row.volume, max: may.maxVolume, set: has('set_volume'), step: has('step_volume') }
        : null,
    mute: has('set_mute') ? { muted: row.muted } : null,
    sources: has('select_source')
      ? may.sources.map((s) => ({ source: s.source, name: s.name, on: s.source === row.source }))
      : null,
    presets: has('tune_radio')
      ? may.presets.map((p) => ({ preset: p.preset, name: p.name, on: p.preset === row.radio }))
      : null,
    power: has('display_power') ? { on: powerOn(row.power) } : null,
    screen:
      has('screen_power') && row.screen ? { state: row.screen.state, position: row.screen.position } : null,
    keys: has('remote_action') ? [...may.keys] : null,
    join: has('group_join'),
    leave: has('group_leave') && row.group !== null,
    groupVolume:
      has('group_volume') && row.group
        ? { group: row.group, name: group?.name ?? row.group, now: group?.volume ?? null }
        : null,
  };
}

/** One player as a card draws it, for an asker with `access`, at `now`. */
export function homeMediaPlayerView(
  row: MediaPlayerRow,
  ctx: {
    access: HomeMediaAccess;
    groups: readonly MediaGroupRow[] | null;
    names: HomeMediaNames;
    now: number;
  },
  o: HomeViewOptions,
): HomeMediaPlayerView {
  const w = homeMediaWords(o.locale);
  const parts: string[] = [];
  if (row.availability !== 'online') parts.push(w.availability[row.availability]);
  if (row.kind === 'projection_screen' && row.screen) {
    const state = w.screen[row.screen.state];
    parts.push(
      row.screen.position === null ? state : fill(w.screen.at, { state, position: row.screen.position }),
    );
  } else if (row.power !== 'unknown') parts.push(w.power[row.power]);
  if (row.playback === 'playing' || row.playback === 'paused' || row.playback === 'buffering')
    parts.push(w.playback[row.playback]);
  if (row.source) parts.push(row.may?.sources.find((s) => s.source === row.source)?.name ?? row.source);
  if (row.radio) parts.push(row.may?.presets.find((p) => p.preset === row.radio)?.name ?? row.radio);
  if (row.muted) parts.push(w.row.muted);
  else if (row.volume !== null) parts.push(fill(w.row.volume, { percent: row.volume }));
  if (row.appliance !== 'ready' && row.appliance !== 'unknown') parts.push(w.appliance[row.appliance]);
  const notes: string[] = [];
  const group = row.group ? (ctx.groups?.find((g) => g.group === row.group) ?? null) : null;
  if (group) {
    const others = group.members.filter((m) => m !== row.player);
    if (others.length)
      notes.push(
        fill(w.row.group, {
          names: formatLocaleList(
            others.map((m) => ctx.names.player(m) ?? m),
            o.locale,
          ),
        }),
      );
  }
  if (row.faults.length)
    notes.push(
      fill(w.row.faults, {
        faults: formatLocaleList(
          row.faults.map((f) => formatHomeStateWord(f, o.locale)),
          o.locale,
        ),
      }),
    );
  if (row.lampHours !== null) notes.push(fill(w.row.lamp, { hours: row.lampHours }));
  if (row.manual) notes.push(whenText(row.manual, ctx.now, w.row.manual, w.row.manualDay, o));
  const stale = row.fresh
    ? null
    : row.observed
      ? whenText(row.observed, ctx.now, w.row.stale, w.row.staleDay, o)
      : w.row.never;
  const last = row.last
    ? whenText(row.last.at, ctx.now, w.last.line, w.last.lineDay, o, {
        act: w.acts[row.last.act],
        outcome: row.last.uncertain ? w.last.outcome.uncertain : w.last.outcome[row.last.outcome],
        by: w.last.by[row.last.by],
      })
    : null;
  const controls = ctx.access.view === 'shown' ? homeMediaControls(row, ctx.groups) : null;
  const blocked =
    ctx.access.view !== 'shown' || !ctx.access.act
      ? 'away'
      : !controls
        ? 'look'
        : row.availability === 'offline'
          ? 'offline'
          : null;
  return {
    key: row.player,
    name: row.name,
    kind: row.kind,
    kindText: w.kinds[row.kind],
    room: row.room,
    roomName: ctx.names.room(row.room) ?? row.room,
    availability: row.availability,
    fresh: row.fresh,
    line: parts.join(' · ') || w.power.unknown,
    stale,
    notes,
    last,
    private: row.private,
    controls,
    blocked,
    row,
  };
}

/** The players a player may lead to play together: the same room, and for owners and admins only, other rooms. */
export function homeMediaJoinChoices(
  leader: MediaPlayerRow,
  rows: readonly MediaPlayerRow[],
  access: HomeMediaAccess,
  names: HomeMediaNames = NO_MEDIA_NAMES,
): { player: string; name: string; room: string; roomName: string; otherRoom: boolean }[] {
  const crossRoom = access.view === 'shown' && access.crossRoom;
  return rows
    .filter((r) => r.player !== leader.player && r.kind !== 'projection_screen')
    .filter((r) => crossRoom || r.room === leader.room)
    .map((r) => ({
      player: r.player,
      name: r.name,
      room: r.room,
      roomName: names.room(r.room) ?? r.room,
      otherRoom: r.room !== leader.room,
    }));
}

/**
 * The act of playing together, as the person chose it: `leader` leads, `members` join, across rooms only when they
 * said so and may; null when it can't be asked (nobody chosen, too many, another room without the choice).
 */
export function homeMediaJoinAct(
  leader: Pick<MediaPlayerRow, 'player' | 'room'>,
  members: readonly { player: string; room: string }[],
  crossRoom: boolean,
  access: HomeMediaAccess,
): Extract<MediaAct, { kind: 'group_join' }> | null {
  if (!members.length || members.length > MEDIA_FAN_OUT_MAX - 1) return null;
  const others = members.some((m) => m.room !== leader.room);
  if (others && (!crossRoom || access.view !== 'shown' || !access.crossRoom)) return null;
  return {
    kind: 'group_join',
    leader: leader.player,
    members: members.map((m) => m.player),
    crossRoom: crossRoom && access.view === 'shown' && access.crossRoom,
  };
}

/** How far Louder and Softer turn a player in one press. */
export const HOME_MEDIA_LOUDER_STEP = 5;

/**
 * A whole percentage a person typed, from 0 to `max`; null for anything else (empty, a fraction, above the ceiling),
 * so a control sends only what was typed and never a value rounded or clamped in its place.
 */
export function homeMediaPercentOf(text: string, max = 100): number | null {
  const t = text.trim();
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n <= max && n <= 100 ? n : null;
}

/* A player group ------------------------------------------------------------------------------------------------ */

export interface HomeMediaGroupView {
  key: string;
  name: string;
  line: string;
  /** Members that aren't connected, by name; the group is never shown as whole then. */
  missing: string | null;
  availability: MediaGroupRow['availability'];
  private: boolean;
}

export function homeMediaGroupView(
  group: MediaGroupRow,
  names: HomeMediaNames,
  o: HomeViewOptions,
): HomeMediaGroupView {
  const w = homeMediaWords(o.locale);
  const parts = [
    fill(w.group.line, {
      count: group.members.length,
      rooms: formatLocaleList(
        group.rooms.map((r) => names.room(r) ?? r),
        o.locale,
      ),
    }),
  ];
  if (group.availability !== 'online') parts.push(w.availability[group.availability]);
  if (group.playback === 'playing' || group.playback === 'paused' || group.playback === 'buffering')
    parts.push(w.playback[group.playback]);
  if (group.muted) parts.push(w.row.muted);
  else if (group.volume !== null) parts.push(fill(w.group.volume, { percent: group.volume }));
  return {
    key: group.group,
    name: group.name,
    line: parts.join(' · '),
    missing: group.disconnected.length
      ? fill(w.group.missing, {
          names: formatLocaleList(
            group.disconnected.map((m) => names.player(m) ?? m),
            o.locale,
          ),
        })
      : null,
    availability: group.availability,
    private: group.private,
  };
}

/* One action, once ---------------------------------------------------------------------------------------------- */

export type HomeMediaActState =
  | { status: 'idle' }
  | { status: 'sending'; player: string; act: MediaAct; request: string }
  /** Home answered: sent and confirmed, sent only, refused (nothing sent), or failed (maybe `uncertain`). */
  | { status: 'answered'; player: string; act: MediaAct; out: MediaActOutput }
  /** No answer came: unknown whether it acted. Never sent again by itself. */
  | { status: 'lost'; player: string; act: MediaAct; request: string }
  /** Home answered with an error: nothing was sent. */
  | { status: 'failed'; player: string; act: MediaAct; error: unknown };

export interface HomeMediaOutcome {
  text: string;
  /** `ok` it went, `warn` it may have acted or nothing is known, `bad` nothing was done. */
  tone: 'ok' | 'warn' | 'bad';
  /** Say it at once (a failure or an unknown), or when the reader is free. */
  urgent: boolean;
}

/** What came of an action, in words; null while nothing was asked or it is on its way. */
export function homeMediaOutcome(
  state: HomeMediaActState,
  names: HomeMediaNames,
  o: HomeViewOptions,
): HomeMediaOutcome | null {
  const w = homeMediaWords(o.locale);
  if (state.status === 'idle' || state.status === 'sending') return null;
  const name = names.player(state.player) ?? state.player;
  if (state.status === 'lost') return { text: fill(w.outcome.lost, { name }), tone: 'warn', urgent: true };
  if (state.status === 'failed') return { text: w.outcome.error, tone: 'bad', urgent: true };
  const out = state.out;
  switch (out.status) {
    case 'confirmed':
      return { text: fill(w.outcome.confirmed, { name }), tone: 'ok', urgent: false };
    case 'sent':
      return { text: fill(w.outcome.sent, { name }), tone: 'ok', urgent: false };
    case 'refused':
      return { text: fill(w.outcome.refused, { why: w.refused[out.why] }), tone: 'bad', urgent: true };
    case 'failed':
      return out.uncertain
        ? { text: fill(w.outcome.uncertain, { name, why: w.refused[out.why] }), tone: 'warn', urgent: true }
        : { text: fill(w.outcome.failed, { why: w.refused[out.why] }), tone: 'bad', urgent: true };
  }
}

/** The question a player set to “Ask me” asks before an action goes. */
export function homeMediaAskText(
  player: string,
  act: MediaAct,
  names: HomeMediaNames,
  o: HomeViewOptions,
): string {
  const w = homeMediaWords(o.locale);
  return fill(w.control.ask, {
    act: homeMediaActText(player, act, names, o),
    name: names.player(player) ?? player,
  });
}

/* An automation's review and grant ------------------------------------------------------------------------------ */

export interface HomeMediaReviewStepView {
  key: string;
  /** Where it is among the rule's steps: “Step 2”, “Undo step 1”. */
  place: string;
  text: string;
  roomName: string | null;
  crossRoom: boolean;
  reaches: string;
  problem: string | null;
  step: MediaReviewStep;
}

export type HomeMediaGrantState = 'none' | 'active' | 'stale' | 'expired' | 'revoked' | 'unreadable';

export interface HomeMediaGrantLine {
  state: HomeMediaGrantState;
  /** Whether it holds every step as it is now. */
  covers: boolean;
  text: string;
  tone: 'ok' | 'warn' | 'bad';
  /** What it holds: each player in its room with its ceiling. */
  pinned: string[];
  /** It may be revoked (it is still in force or stale). */
  revocable: boolean;
}

export interface HomeMediaReviewView {
  review: string;
  steps: HomeMediaReviewStepView[];
  fanOut: string | null;
  blocks: boolean;
  grant: HomeMediaGrantLine;
  /** The grant button works now: there are steps, nothing blocks and the route allows it. */
  canGrant: boolean;
  /** Owners and admins on another route: granting waits for the home network or the box's own Link. */
  routeNote: boolean;
}

/**
 * Where each reviewed step is among the rule's steps: the review lists them in order, so its i-th step is the rule's
 * i-th media step, first among its steps, then its until's. When the rule's steps don't say the same (it changed since
 * it was read), each says only its order among the media steps.
 */
function placesOf(
  body: RuleBody | null | undefined,
  steps: readonly MediaReviewStep[],
  o: HomeViewOptions,
): string[] {
  const w = homeMediaWords(o.locale).review;
  const found: { text: string; player: string }[] = [];
  if (body?.kind === 'steps') {
    body.do.forEach((d, i) => {
      if (d.do === 'media') found.push({ text: fill(w.place, { n: i + 1 }), player: d.player });
    });
    body.until?.do.forEach((d, i) => {
      if (d.do === 'media') found.push({ text: fill(w.placeUntil, { n: i + 1 }), player: d.player });
    });
  }
  const same = found.length === steps.length && found.every((f, i) => f.player === steps[i]?.player);
  return steps.map((s, i) => (same ? (found[i]?.text ?? '') : fill(w.placeOther, { n: s.index + 1 })));
}

/** A grant as it stands at `now`: one whose end has passed is expired here too, before Home is read again. */
export function homeMediaGrantLine(
  grant: MediaGrantView | null,
  names: HomeMediaNames,
  now: number,
  o: HomeViewOptions,
): HomeMediaGrantLine {
  const w = homeMediaWords(o.locale).review;
  if (!grant)
    return { state: 'none', covers: false, text: w.noGrant, tone: 'warn', pinned: [], revocable: false };
  if (grant.state === 'unreadable')
    return {
      state: 'unreadable',
      covers: false,
      text: w.unreadable,
      tone: 'bad',
      pinned: [],
      revocable: false,
    };
  const ended = grant.until !== null && Date.parse(grant.until) <= now;
  const state: HomeMediaGrantState = grant.state === 'active' && ended ? 'expired' : grant.state;
  const pinned = grant.players.map((p) => {
    const name = names.player(p.player) ?? p.player;
    const room = names.room(p.room) ?? p.room;
    return p.maxVolume > 0
      ? fill(w.pinned, { name, room, max: p.maxVolume })
      : fill(w.pinnedNoVolume, { name, room });
  });
  const by = w.by[grant.by];
  const from = dayText(grant.from, o);
  switch (state) {
    case 'active':
      if (!grant.covers)
        return { state, covers: false, text: w.notCovers, tone: 'warn', pinned, revocable: true };
      return {
        state,
        covers: true,
        text: grant.until
          ? fill(w.active, { by, from, until: dayText(grant.until, o) })
          : fill(w.activeForever, { by, from }),
        tone: 'ok',
        pinned,
        revocable: true,
      };
    case 'stale':
      return { state, covers: false, text: w.stale, tone: 'warn', pinned, revocable: true };
    case 'expired':
      return {
        state,
        covers: false,
        text: fill(w.expired, { until: grant.until ? dayText(grant.until, o) : '' }),
        tone: 'bad',
        pinned,
        revocable: false,
      };
    default:
      return { state, covers: false, text: w.revoked, tone: 'bad', pinned, revocable: false };
  }
}

/**
 * An automation's or, from 2.40, a scene's media review as its card draws it, for an asker with `access`, at `now`. A
 * scene's player steps follow its values, so each is said by its order among them (“Player step 2”).
 */
export function homeMediaReviewView(
  review: Review,
  ctx: { access: HomeMediaAccess; names: HomeMediaNames; now: number; body?: RuleBody | null },
  o: HomeViewOptions,
): HomeMediaReviewView {
  const w = homeMediaWords(o.locale);
  const places =
    'scene' in review.subject
      ? review.steps.map((_, i) => fill(w.review.placeOther, { n: i + 1 }))
      : placesOf(ctx.body, review.steps, o);
  const steps = review.steps.map(
    (s, i): HomeMediaReviewStepView => ({
      key: `${s.index}:${s.path}`,
      place: places[i] ?? '',
      text: homeMediaActText(s.player, s.act, ctx.names, o),
      roomName: s.room ? (ctx.names.room(s.room) ?? s.room) : null,
      crossRoom: s.crossRoom,
      reaches: s.reaches.length
        ? fill(w.review.reaches, {
            names: formatLocaleList(
              s.reaches.map((p) => ctx.names.player(p) ?? p),
              o.locale,
            ),
          })
        : '',
      problem: s.problem ? w.refused[s.problem] : null,
      step: s,
    }),
  );
  const over = review.fanOut > MEDIA_FAN_OUT_MAX;
  const grant = homeMediaGrantLine(review.grant, ctx.names, ctx.now, o);
  const manages = ctx.access.view === 'shown' && ctx.access.review;
  const may = ctx.access.view === 'shown' && ctx.access.grant;
  const any = steps.length > 0;
  return {
    review: review.review,
    steps,
    fanOut:
      review.fanOut > 1 || over
        ? fill(over ? w.review.fanOutOver : w.review.fanOut, { count: review.fanOut, max: MEDIA_FAN_OUT_MAX })
        : null,
    blocks: review.blocks,
    grant,
    canGrant: may && any && !review.blocks,
    routeNote: manages && !may && any && !review.blocks,
  };
}

/** The grant lengths a person chooses from, in days; null lasts until it's revoked. Nothing is chosen for them. */
export const HOME_MEDIA_GRANT_DAYS = [1, 7, 30, 90, 365, null] as const;
export type HomeMediaGrantDays = (typeof HOME_MEDIA_GRANT_DAYS)[number];

export function homeMediaDaysText(days: HomeMediaGrantDays, o: HomeViewOptions): string {
  const w = homeMediaWords(o.locale).review;
  switch (days) {
    case 1:
      return w.d1;
    case 7:
      return w.d7;
    case 30:
      return w.d30;
    case 90:
      return w.d90;
    case 365:
      return w.d365;
    default:
      return w.forever;
  }
}

export type HomeMediaGrantChange =
  | { status: 'idle' }
  | { status: 'sending'; kind: 'grant' | 'revoke' }
  | { status: 'granted' }
  | { status: 'revoked' }
  /** Nothing changed; the review is read again. */
  | { status: 'refused'; kind: 'grant'; why: HomeMediaGrantRefusal }
  | { status: 'refused'; kind: 'revoke'; why: HomeMediaRevokeRefusal }
  /** No answer came: unknown whether it changed. The review is read again; nothing is sent again by itself. */
  | { status: 'lost'; kind: 'grant' | 'revoke' }
  /** Home answered with an error: nothing changed. */
  | { status: 'failed'; kind: 'grant' | 'revoke'; error: unknown };

/**
 * The review card's words that name what it reviews: an automation's, or from 2.40 a scene's (`{ scene }`), whose
 * player steps follow its values.
 */
export function homeMediaReviewSubjectWords(
  subject: MediaSubject | null | undefined,
  o: HomeViewOptions,
): { sub: string; none: string; gone: string } {
  if (subject && 'scene' in subject) return homeMediaSceneWords(o.locale).review;
  const w = homeMediaWords(o.locale).review;
  return { sub: w.sub, none: w.none, gone: w.gone };
}

/**
 * What came of a grant or a revoke, in words; null while nothing was asked or it is on its way. `subject` names a
 * scene's (2.40) where a refusal says what it is about.
 */
export function homeMediaGrantChangeText(
  state: HomeMediaGrantChange,
  o: HomeViewOptions,
  subject?: MediaSubject | null,
): { text: string; tone: 'ok' | 'warn' | 'bad' } | null {
  const w = homeMediaWords(o.locale);
  const scene = subject && 'scene' in subject ? homeMediaSceneWords(o.locale).review : null;
  switch (state.status) {
    case 'granted':
      return { text: w.review.granted, tone: 'ok' };
    case 'revoked':
      return { text: w.review.revokedNow, tone: 'ok' };
    case 'refused':
      if (scene && state.why === 'unknown_subject') return { text: scene.gone, tone: 'bad' };
      if (scene && state.why === 'no_media') return { text: scene.none, tone: 'bad' };
      return state.kind === 'grant'
        ? { text: w.review.grantRefused[state.why], tone: 'bad' }
        : { text: w.review.revokeRefused[state.why], tone: 'bad' };
    case 'lost':
      return { text: w.review.lost, tone: 'warn' };
    case 'failed':
      return { text: w.outcome.error, tone: 'bad' };
    default:
      return null;
  }
}
