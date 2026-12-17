/**
 * The Media player and Doorbell and camera widgets of a Home dashboard, shared by the web and the phone: which player or
 * camera a card shows, what it says about it, and which of the controls Home offers this person it draws.
 *
 * A player's controls are only those of its `may` (`media.ts`): play, pause, next and previous are its remote keys,
 * volume never goes past its ceiling, and nothing shows as playing that Home didn't hear as playing. A camera's picture
 * is never fetched by itself: the card offers a snapshot only where the person's own grant opens one now, and says why
 * when it doesn't. Live view is offered only as `cameras.ts` decides (`HomeCameraStreamOffer`).
 */
import { formatLocaleList, formatLocaleOf } from '@whombat/core/i18n';
import type { CameraRow, CameraSnapshotQuality, MediaAct, MediaPlayerRow } from '@whombat/home-api/v2';
import { homeMediaWords } from '../homeBox/mediaSteps';
import { type HomeViewOptions, homeClock, homeDayKey } from '../homeBox/when';
import { type DashMediaWords, dashMediaWords } from '../i18n/messages/dashMedia';
import {
  type HomeCameraStreamOffer,
  type HomeCamerasAccess,
  homeCameraKey,
  homeCameraRowView,
  homeCamerasWords,
} from './cameras';
import type { HomeMediaPlayerView } from './media';
import { fillWords } from './words';

/* Which one a card shows ---------------------------------------------------------------------------------------- */

/**
 * The player a card shows: the one the person chose while it is still listed, else the first of the page's room that
 * isn't a projection screen, else the first player of the home. Null when Home lists none.
 */
export function dashMediaPick(
  rows: readonly Pick<MediaPlayerRow, 'player' | 'room' | 'kind'>[],
  room: string | null,
  chosen: string | null,
): string | null {
  if (chosen && rows.some((r) => r.player === chosen)) return chosen;
  const players = rows.filter((r) => r.kind !== 'projection_screen');
  return (
    (room ? players.find((r) => r.room === room)?.player : undefined) ??
    players[0]?.player ??
    rows[0]?.player ??
    null
  );
}

/**
 * The camera a card shows: the one the person chose while it is still listed, else a doorbell (one ringing now or whose
 * last event was a ring), else the camera with the latest event, else the first. Null when Home lists none.
 */
export function dashCameraPick(
  rows: readonly Pick<CameraRow, 'source' | 'camera' | 'active' | 'last'>[],
  chosen: string | null,
): string | null {
  if (chosen && rows.some((r) => homeCameraKey(r) === chosen)) return chosen;
  const bell = rows.find((r) => r.active.includes('doorbell') || r.last?.kind === 'doorbell');
  if (bell) return homeCameraKey(bell);
  let latest: (typeof rows)[number] | null = null;
  for (const r of rows)
    if (r.last && (!latest?.last || Date.parse(r.last.at) > Date.parse(latest.last.at))) latest = r;
  const first = latest ?? rows[0];
  return first ? homeCameraKey(first) : null;
}

/* A player's card ----------------------------------------------------------------------------------------------- */

/** The middle button: what pressing it asks, from the player's keys and what Home heard it doing. */
export type DashMediaToggle = 'play' | 'pause' | 'stop' | null;

export interface DashMediaCardView {
  key: string;
  /** The player's own name: the card's big line. */
  name: string;
  /** Its room, for the card's head. */
  roomName: string;
  /** Playing, paused, loading, or its power as Home heard it. */
  status: string;
  /** Its input or station, else its kind. */
  sub: string;
  /** Home heard it playing (or loading): the middle button pauses. */
  playing: boolean;
  previous: boolean;
  toggle: DashMediaToggle;
  next: boolean;
  /** A volume it may set (a slider up to `max`) or step (Softer, Louder); null when neither. */
  volume: { now: number | null; max: number; set: boolean; step: boolean } | null;
  mute: { muted: boolean | null } | null;
  /** The player asks before each action. */
  ask: boolean;
  /** As Home last heard it, when that isn't now. */
  stale: string | null;
  /** Why nothing can be sent now (`media.ts`), or null. */
  blocked: HomeMediaPlayerView['blocked'];
  /** Why nothing can be sent now, or that Home hasn't heard from it lately, in words; null when neither. */
  note: string | null;
}

function toggleOf(keys: readonly string[], playing: boolean): DashMediaToggle {
  if (playing) return keys.includes('pause') ? 'pause' : keys.includes('stop') ? 'stop' : null;
  return keys.includes('play') ? 'play' : null;
}

/** One player as the widget draws it, from its row as `homeMediaPlayerView` words it. */
export function dashMediaCardView(view: HomeMediaPlayerView, o: HomeViewOptions): DashMediaCardView {
  const w = dashMediaWords(o.locale).media;
  const mw = homeMediaWords(o.locale);
  const row = view.row;
  const playing = row.playback === 'playing' || row.playback === 'buffering';
  const keys = view.controls?.keys ?? [];
  const source = row.source
    ? (row.may?.sources.find((s) => s.source === row.source)?.name ?? null)
    : row.radio
      ? (row.may?.presets.find((p) => p.preset === row.radio)?.name ?? null)
      : null;
  // What it does now in its own word; its power says the rest (Off, Standby, Not connected).
  const status =
    row.playback === 'playing'
      ? w.playing
      : row.playback === 'paused'
        ? w.paused
        : row.playback === 'buffering'
          ? w.buffering
          : row.availability !== 'online'
            ? mw.availability[row.availability]
            : row.power === 'off' || row.power === 'standby'
              ? mw.power[row.power]
              : w.stopped;
  return {
    key: view.key,
    name: view.name,
    roomName: view.roomName,
    status,
    sub: source ?? view.kindText,
    playing,
    previous: keys.includes('previous'),
    toggle: toggleOf(keys, playing),
    next: keys.includes('next'),
    volume: view.controls?.volume ?? null,
    mute: view.controls?.mute ?? null,
    ask: view.controls?.ask ?? false,
    stale: view.stale,
    blocked: view.blocked,
    note:
      view.blocked === 'away'
        ? mw.control.away
        : view.blocked === 'offline'
          ? mw.control.offlineOne
          : view.blocked === 'look'
            ? mw.row.look
            : view.fresh
              ? null
              : mw.control.notFresh,
  };
}

/** The act a transport button sends: always one of the player's own remote keys. */
export function dashMediaKeyAct(key: 'previous' | 'next' | 'play' | 'pause' | 'stop'): MediaAct {
  return { kind: 'remote_action', key };
}

/** A volume to set, whole and within the player's ceiling; null when it isn't one (nothing is sent). */
export function dashMediaVolumeAct(percent: number, max: number): MediaAct | null {
  if (!Number.isFinite(percent)) return null;
  const v = Math.round(percent);
  if (v < 0 || v > max || v > 100) return null;
  return { kind: 'set_volume', percent: v };
}

/** The words of a transport button, for its label. */
export function dashMediaKeyText(
  key: 'previous' | 'next' | 'play' | 'pause' | 'stop',
  w: DashMediaWords,
): string {
  return w.media[key];
}

/* A camera's card ----------------------------------------------------------------------------------------------- */

export interface DashCameraCardView {
  key: string;
  source: string;
  camera: string;
  name: string;
  status: 'live' | 'not_live' | 'disconnected';
  statusText: string;
  /** Its last event and when, with what goes on now; null before anything happened. */
  event: { doorbell: boolean; title: string; sub: string } | null;
  /** The quality a snapshot is asked in, when the person's grant opens one now; else null. */
  snapshot: CameraSnapshotQuality | null;
  /** Why no snapshot is offered: no grant for it, not on a route that opens one, or the app is offline. */
  why: 'grant' | 'route' | 'offline' | null;
  /** Why no snapshot is offered, in words; null when one is. */
  whyText: string | null;
  /** Live view as `cameras.ts` decides it: null when the person's grant doesn't open it. */
  live: HomeCameraStreamOffer;
  /** What live view says when pressed: it never opens a stream the app can't show. */
  liveText: string | null;
}

function eventTime(at: string, now: number, o: HomeViewOptions): string {
  const when = new Date(at);
  if (homeDayKey(when, o) === homeDayKey(new Date(now), o)) return homeClock(when, o);
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'short',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(when);
}

/** One camera as the widget draws it, for an asker with `access`, at `now`. */
export function dashCameraCardView(
  row: CameraRow,
  access: HomeCamerasAccess,
  now: number,
  o: HomeViewOptions,
): DashCameraCardView {
  const w = dashMediaWords(o.locale).camera;
  const cw = homeCamerasWords(o.locale);
  const base = homeCameraRowView(row, access, now, o);
  const shown = access.view === 'shown';
  const event = row.last
    ? (() => {
        const time = eventTime(row.last.at, now, o);
        return {
          doorbell: row.last.kind === 'doorbell',
          title: w.events[row.last.kind],
          sub: row.active.length
            ? fillWords(w.eventNow, {
                time,
                kinds: formatLocaleList(
                  row.active.map((k) => cw.kinds[k]),
                  o.locale,
                ),
              })
            : time,
        };
      })()
    : null;
  const snapshot = base.snapshot.includes('standard') ? 'standard' : (base.snapshot[0] ?? null);
  const why: DashCameraCardView['why'] = snapshot
    ? null
    : !shown || !access.connected
      ? 'offline'
      : base.snapshotAway
        ? 'route'
        : 'grant';
  const whyText =
    why === 'offline'
      ? cw.offline
      : why === 'route'
        ? cw.snapshot.route
        : why === 'grant'
          ? cw.snapshot.noGrant
          : null;
  return {
    key: base.key,
    source: base.source,
    camera: base.camera,
    name: base.name,
    status: base.status,
    statusText:
      base.status === 'live' ? w.online : base.status === 'disconnected' ? w.disconnected : w.notLive,
    event,
    snapshot,
    why,
    whyText,
    live: base.stream,
    liveText:
      base.stream === 'away' ? cw.stream.away : base.stream === 'unavailable' ? cw.stream.unavailable : null,
  };
}
