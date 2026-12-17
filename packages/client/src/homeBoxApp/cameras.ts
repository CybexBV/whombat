/**
 * Cameras and doorbells in the apps (Home API 2.31, `docs/contracts/home-cameras.md`): who sees what on which route,
 * each camera's row as Home and its cards draw it, a person's own snapshot joined from its pieces and checked before it
 * shows, where live view opens and why it doesn't, and the owner's grants by person with the choice of a new one. Pure
 * and shared by the web and the phone; `camerasReact.ts` reads and asks, `cameraLive.ts` watches live.
 *
 * Nothing here keeps a picture: a snapshot's bytes live only in the page's memory (`camerasReact.ts`), never in the
 * query cache, storage, a log or history. A picture is shown only when every piece came in order, its size is the one
 * Home named and its SHA-256 matches; anything else spoils it whole. A stream's RTSPS address is never opened: it works
 * only in a player, and handing it to another app would give a bearer secret away. From 2.40 live view is the Home
 * box's own JPEG frames inside the app (`cameraLive.ts`), offered only where a row lists it (`CameraRow.liveView`).
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  CAMERA_GRANT_MAX_DAYS,
  CAMERA_SNAPSHOT_MAX_BYTES,
  type CameraAccessRefusal,
  type CameraAccessSetInput,
  type CameraEventKind,
  type CameraGrantRow,
  type CameraLiveQuality,
  type CameraMediaOp,
  type CameraRow,
  type CameraSnapshotPiece,
  type CameraSnapshotQuality,
  type CameraSnapshotRefusal,
  cameraGrantOpens,
  cameraLiveQualities,
  cameraSnapshotNext,
  cameraSnapshotPieceBytes,
  cameraSnapshotPieceCount,
  camerasView,
  HOME_CAMERA_LIVE_MINOR,
  HOME_CAMERAS_MINOR,
  type HomeApiVersion,
  type HomeCallOutput,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { type HomeViewOptions, homeClock, homeDayKey } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_CAMERAS_WORDS } from '../i18n/messages/homeCameras';
import { fromBase64 } from '../svg';
import { homeRoleView } from './people';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  CameraAccessRefusal,
  CameraEventKind,
  CameraGrantRow,
  CameraMediaOp,
  CameraRow,
  CameraSnapshotQuality,
  CameraSnapshotRefusal,
  HomeRoute,
} from '@whombat/home-api/v2';
export { CAMERA_MEDIA_OPS, CAMERA_SNAPSHOT_QUALITIES, HOME_CAMERAS_MINOR } from '@whombat/home-api/v2';

export function homeCamerasWords(locale?: string | null) {
  return clientTree(locale, HOME_CAMERAS_WORDS);
}
export type HomeCamerasWords = ReturnType<typeof homeCamerasWords>;

/* Who sees what ------------------------------------------------------------------------------------------------- */

/** Whether the Home box speaks cameras: Home API 2.31 or later. */
export function homeCamerasSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_CAMERAS_MINOR;
}

/** Who asks, and how: their role, the route of their session, and whether it is open now. */
export interface HomeCamerasAsker {
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
}

export type HomeCamerasAccess =
  /** Below 2.31: no cameras anywhere. */
  | { view: 'older' }
  | {
      view: 'shown';
      /** A snapshot may be asked now: connected on the home network or the box's own Link. */
      snapshot: boolean;
      /** A stream could be opened at all now: connected on the home network. */
      stream: boolean;
      /** The owner may read and change grants now: connected on the home network or the box's own Link. */
      grants: boolean;
      /** The person is the owner, so Settings shows camera access (read-only while it can't be changed). */
      owner: boolean;
      connected: boolean;
      /** The Home box speaks live view (2.40). */
      liveSpoken: boolean;
      /** Live view may open now: the Home box speaks it and the session is open on the home network. */
      live: boolean;
      /** The minor agreed, and the route as Home sees it (a Whombat's while the session isn't open). */
      minor: number;
      route: HomeRoute;
    };

/**
 * What a page offers about cameras now, as the contract's `camerasView` decides: a role the app doesn't know yet counts
 * as a member, and a session that isn't open as a Whombat's route, so nothing is asked that Home would refuse.
 */
export function homeCamerasAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  asker: HomeCamerasAsker,
): HomeCamerasAccess {
  const minor = api && api.major === 2 ? api.minor : -1;
  const role: HomeRole = asker.role ?? 'member';
  const route: HomeRoute = asker.connected && asker.route ? asker.route : 'whombat';
  const seen = camerasView(minor, { role, route });
  if (seen.view === 'older') return { view: 'older' };
  const liveSpoken = minor >= HOME_CAMERA_LIVE_MINOR;
  return {
    ...seen,
    owner: role === 'owner',
    connected: asker.connected,
    liveSpoken,
    live: liveSpoken && asker.connected && seen.stream,
    minor,
    route,
  };
}

/* A camera's row ------------------------------------------------------------------------------------------------ */

/** The key of one camera: its source's and its own, as the operator named them. */
export function homeCameraKey(c: { readonly source: string; readonly camera: string }): string {
  return `${c.source}/${c.camera}`;
}

/**
 * Live view in the app: `null` when the person's grants don't open it; `live` when it opens here now, in the row's
 * `live` qualities; `away` off the home network (or offline), where it never opens; `unavailable` on the home network
 * of a Home box below 2.40, which sends no frames yet; `no_frames` from 2.40 for a camera whose source sends none. The
 * app never opens an RTSPS stream it can't show.
 */
export type HomeCameraStreamOffer = 'live' | 'away' | 'unavailable' | 'no_frames' | null;

export interface HomeCameraRowView {
  key: string;
  source: string;
  camera: string;
  name: string;
  /** A ring going on now draws the doorbell; any other camera the camera. */
  glyph: 'doorbell' | 'camera';
  /** Something goes on now. */
  busy: boolean;
  status: 'live' | 'not_live' | 'disconnected';
  /** What goes on now, or that it's quiet, and the last event; or why Home doesn't hear it now. */
  detail: string;
  /** The qualities the person may ask a snapshot in now; empty when they can't. */
  snapshot: readonly CameraSnapshotQuality[];
  /** Why the person's grant can't open a snapshot here: through a Whombat or offline. */
  snapshotAway: boolean;
  stream: HomeCameraStreamOffer;
  /** The live-view qualities the person may watch it in now, as Home listed them; empty when they can't. */
  live: readonly CameraLiveQuality[];
}

function eventWhen(at: string, now: number, w: HomeCamerasWords, kind: string, o: HomeViewOptions): string {
  const when = new Date(at);
  if (homeDayKey(when, o) === homeDayKey(new Date(now), o))
    return fillWords(w.row.last, { kind, time: homeClock(when, o) });
  return fillWords(w.row.lastDay, {
    kind,
    date: new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
      day: 'numeric',
      month: 'long',
      ...(o.timeZone ? { timeZone: o.timeZone } : {}),
    }).format(when),
  });
}

/** The words of event kinds, in the contract's order. */
export function homeCameraKindsText(kinds: readonly CameraEventKind[], w: HomeCamerasWords): string {
  return kinds.map((k) => w.kinds[k]).join(', ');
}

/** One camera as a card draws it, for an asker with `access`, at `now`. */
export function homeCameraRowView(
  row: CameraRow,
  access: HomeCamerasAccess,
  now: number,
  o: HomeViewOptions,
): HomeCameraRowView {
  const w = homeCamerasWords(o.locale);
  const status = !row.live ? 'not_live' : !row.connected ? 'disconnected' : 'live';
  const lead =
    status === 'not_live'
      ? w.row.notLive
      : status === 'disconnected'
        ? w.row.disconnected
        : row.active.length
          ? fillWords(w.row.now, { kinds: homeCameraKindsText(row.active, w) })
          : w.row.quiet;
  const last = row.last ? eventWhen(row.last.at, now, w, w.kinds[row.last.kind], o) : w.row.never;
  const shown = access.view === 'shown';
  const granted = row.media.includes('snapshot');
  const live = shown && access.live ? cameraLiveQualities(access.minor, access.route, row) : [];
  const streamed = row.media.includes('stream');
  const stream: HomeCameraStreamOffer = !streamed
    ? null
    : live.length
      ? 'live'
      : !shown || !access.stream || !access.connected
        ? 'away'
        : access.liveSpoken
          ? 'no_frames'
          : 'unavailable';
  return {
    key: homeCameraKey(row),
    source: row.source,
    camera: row.camera,
    name: row.name,
    glyph: row.active.includes('doorbell') ? 'doorbell' : 'camera',
    busy: row.active.length > 0,
    status,
    detail: `${lead} · ${last}`,
    snapshot: shown && access.snapshot && granted ? row.snapshot : [],
    snapshotAway: granted && !(shown && access.snapshot),
    stream,
    live,
  };
}

/* A snapshot from its pieces ------------------------------------------------------------------------------------ */

/** How long the app shows a picture before it drops it; the person takes another to see the camera again. */
export const HOME_CAMERA_PICTURE_SHOW_MS = 2 * 60_000;

/**
 * Why a picture was spoiled and not shown: a piece out of order, a size that isn't the one Home named, a SHA-256 that
 * doesn't match, a piece of another picture, a hold that ended before every piece came, or no JPEG at the start.
 */
export type CameraSnapshotSpoiled = 'order' | 'size' | 'digest' | 'mismatch' | 'held' | 'not_jpeg';

/** A snapshot being joined: its first piece, and the bytes of every piece so far, in order. */
export interface CameraSnapshotJoin {
  readonly first: CameraSnapshotPiece;
  readonly parts: readonly Uint8Array[];
}

type Joined = CameraSnapshotJoin | { readonly spoiled: CameraSnapshotSpoiled };

function pieceBytes(piece: CameraSnapshotPiece): Uint8Array | null {
  const bytes = fromBase64(piece.data);
  return bytes && bytes.length === cameraSnapshotPieceBytes(piece.bytes, piece.index) ? bytes : null;
}

/** The first piece of the snapshot asked of `asked`, checked: index 0, that camera and quality, a JPEG's start. */
export function cameraSnapshotStart(
  first: CameraSnapshotPiece,
  asked: { readonly source: string; readonly camera: string; readonly quality: CameraSnapshotQuality },
): Joined {
  if (first.index !== 0) return { spoiled: 'order' };
  if (first.source !== asked.source || first.camera !== asked.camera || first.quality !== asked.quality)
    return { spoiled: 'mismatch' };
  if (first.bytes > CAMERA_SNAPSHOT_MAX_BYTES || first.count !== cameraSnapshotPieceCount(first.bytes))
    return { spoiled: 'size' };
  const bytes = pieceBytes(first);
  if (!bytes) return { spoiled: 'size' };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return { spoiled: 'not_jpeg' };
  return { first, parts: [bytes] };
}

/** The next piece added, when it is the one asked and repeats what the first said; anything else spoils it. */
export function cameraSnapshotAdd(join: CameraSnapshotJoin, piece: CameraSnapshotPiece): Joined {
  const f = join.first;
  if (piece.snapshot !== f.snapshot || piece.source !== f.source || piece.camera !== f.camera)
    return { spoiled: 'mismatch' };
  if (piece.index !== join.parts.length) return { spoiled: 'order' };
  if (
    piece.quality !== f.quality ||
    piece.taken !== f.taken ||
    piece.holds !== f.holds ||
    piece.sha256 !== f.sha256
  )
    return { spoiled: 'mismatch' };
  if (piece.bytes !== f.bytes || piece.count !== f.count) return { spoiled: 'size' };
  const bytes = pieceBytes(piece);
  if (!bytes) return { spoiled: 'size' };
  return { first: f, parts: [...join.parts, bytes] };
}

/** What to ask next: the next piece while Home holds it; null when every piece is in or the hold ended. */
export function cameraSnapshotAsk(join: CameraSnapshotJoin, now: number) {
  return cameraSnapshotNext(join.first, join.parts.length, now);
}

/** Whether every piece is in. */
export function cameraSnapshotWhole(join: CameraSnapshotJoin): boolean {
  return join.parts.length === join.first.count;
}

/** A SHA-256 in lowercase hex: the platform's own where it has one, else a portable one (a phone's engine). */
export async function cameraSnapshotDigest(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (subtle?.digest) {
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    return bytesToHex(new Uint8Array(await subtle.digest('SHA-256', copy)));
  }
  return bytesToHex(sha256(bytes));
}

/** The whole picture, once every piece is in, its size is Home's and its SHA-256 matches; else why it's spoiled. */
export async function cameraSnapshotFinish(
  join: CameraSnapshotJoin,
  digest: (bytes: Uint8Array) => Promise<string> = cameraSnapshotDigest,
): Promise<{ readonly bytes: Uint8Array } | { readonly spoiled: CameraSnapshotSpoiled }> {
  if (!cameraSnapshotWhole(join)) return { spoiled: 'held' };
  const total = join.parts.reduce((n, p) => n + p.length, 0);
  if (total !== join.first.bytes) return { spoiled: 'size' };
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const p of join.parts) {
    bytes.set(p, at);
    at += p.length;
  }
  if ((await digest(bytes)) !== join.first.sha256) return { spoiled: 'digest' };
  return { bytes };
}

/** When a picture was taken, in the home's clock (24 hours, in its time zone when it is known). */
export function homeCameraTime(iso: string, o: HomeViewOptions): string {
  return homeClock(iso, o);
}

/** What a refusal of a snapshot says. */
export function homeCameraSnapshotRefusalText(why: CameraSnapshotRefusal, o: HomeViewOptions): string {
  return homeCamerasWords(o.locale).snapshot.refused[why];
}

/** What a spoiled picture says. */
export function homeCameraSpoiledText(why: CameraSnapshotSpoiled, o: HomeViewOptions): string {
  return homeCamerasWords(o.locale).snapshot.spoiled[why];
}

/** What a cleared picture says. */
export function homeCameraClearedText(why: 'expired' | 'revoked' | 'session', o: HomeViewOptions): string {
  const w = homeCamerasWords(o.locale).snapshot.cleared;
  return why === 'expired'
    ? fillWords(w.expired, { minutes: String(Math.round(HOME_CAMERA_PICTURE_SHOW_MS / 60_000)) })
    : w[why];
}

/* The owner's grants -------------------------------------------------------------------------------------------- */

/** The grant lengths the owner chooses from, in days. */
export const HOME_CAMERA_GRANT_DAYS = [1, 7, 30, CAMERA_GRANT_MAX_DAYS] as const;
export type HomeCameraGrantDays = (typeof HOME_CAMERA_GRANT_DAYS)[number];

export function homeCameraDaysText(days: HomeCameraGrantDays, o: HomeViewOptions): string {
  const f = homeCamerasWords(o.locale).access.form;
  return days === 1 ? f.d1 : days === 7 ? f.d7 : days === 30 ? f.d30 : f.d90;
}

/** What a grant opens, in words. */
export function homeCameraOpsText(ops: readonly CameraMediaOp[], o: HomeViewOptions): string {
  const w = homeCamerasWords(o.locale).access.what;
  const snap = ops.includes('snapshot');
  const stream = ops.includes('stream');
  return snap && stream ? w.both : snap ? w.snapshot : w.stream;
}

function dayText(iso: string, now: number, o: HomeViewOptions): string {
  const at = new Date(iso);
  const tz = o.timeZone ? { timeZone: o.timeZone } : {};
  const year = (d: Date) => new Intl.DateTimeFormat('en-CA', { year: 'numeric', ...tz }).format(d);
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    ...(year(at) !== year(new Date(now)) ? { year: 'numeric' } : {}),
    ...tz,
  }).format(at);
}

export interface HomeCameraGrantView {
  grant: string;
  person: string;
  name: string;
  /** The camera's name, or that Home no longer lists it. */
  camera: string;
  key: string;
  ops: readonly CameraMediaOp[];
  /** Opens media now; paused since the person's role changed; or ended (until the next read drops it). */
  state: 'open' | 'role_changed' | 'ended';
  detail: string;
  /** What a screen reader hears on Revoke. */
  revokeLabel: string;
  row: CameraGrantRow;
}

export interface HomeCameraPersonGrants {
  person: string;
  name: string;
  /** Their role now, and how many cameras they have access to. */
  detail: string;
  grants: readonly HomeCameraGrantView[];
}

/** One grant as a row says it: what it opens until when, or why it doesn't open anything now. */
export function homeCameraGrantView(
  grant: CameraGrantRow,
  names: ReadonlyMap<string, string>,
  now: number,
  o: HomeViewOptions,
): HomeCameraGrantView {
  const w = homeCamerasWords(o.locale).access;
  const key = homeCameraKey(grant);
  const camera = names.get(key) ?? w.gone;
  const state = cameraGrantOpens(grant, now)
    ? 'open'
    : grant.role !== grant.roleNow && now < Date.parse(grant.until)
      ? 'role_changed'
      : 'ended';
  const what = homeCameraOpsText(grant.ops, o);
  const detail =
    state === 'open'
      ? `${what} · ${fillWords(w.until, { date: dayText(grant.until, now, o) })}`
      : state === 'role_changed'
        ? `${what} · ${w.roleChanged}`
        : `${what} · ${w.ended}`;
  return {
    grant: grant.grant,
    person: grant.person,
    name: grant.name,
    camera,
    key,
    ops: grant.ops,
    state,
    detail,
    revokeLabel: fillWords(w.revokeOf, { camera, name: grant.name }),
    row: grant,
  };
}

/** The grants by person (by name), each person's by camera name; the cameras' names come from `cameras`. */
export function homeCameraGrantsByPerson(
  grants: readonly CameraGrantRow[],
  cameras: readonly Pick<CameraRow, 'source' | 'camera' | 'name'>[],
  now: number,
  o: HomeViewOptions,
): HomeCameraPersonGrants[] {
  const w = homeCamerasWords(o.locale).access;
  const names = new Map(cameras.map((c) => [homeCameraKey(c), c.name] as const));
  const collator = new Intl.Collator(formatLocaleOf(o.locale));
  const byPerson = new Map<string, { name: string; role: HomeRole; grants: HomeCameraGrantView[] }>();
  for (const g of grants) {
    const view = homeCameraGrantView(g, names, now, o);
    const held = byPerson.get(g.person) ?? { name: g.name, role: g.roleNow, grants: [] };
    held.grants.push(view);
    byPerson.set(g.person, held);
  }
  return [...byPerson.entries()]
    .map(([person, p]) => ({
      person,
      name: p.name,
      detail: `${homeRoleView(p.role, o.locale).label} · ${w.grants(p.grants.length, { count: String(p.grants.length) })}`,
      grants: p.grants.sort((a, b) => collator.compare(a.camera, b.camera)),
    }))
    .sort((a, b) => collator.compare(a.name, b.name));
}

/** What the owner has chosen so far for a new grant; nothing is chosen for them. */
export interface HomeCameraGrantDraft {
  person: string | null;
  /** The camera's key (`homeCameraKey`). */
  camera: string | null;
  ops: readonly CameraMediaOp[];
  days: HomeCameraGrantDays | null;
}

export const HOME_CAMERA_GRANT_EMPTY: HomeCameraGrantDraft = {
  person: null,
  camera: null,
  ops: [],
  days: null,
};

export type HomeCameraGrantMissing = 'person' | 'camera' | 'media' | 'days';

/**
 * The grant to ask for (without the revision, which is the list's when it is sent), or what is still missing. A camera
 * must be one Home lists now; a person one the people list has.
 */
export function homeCameraGrantChoice(
  draft: HomeCameraGrantDraft,
  cameras: readonly Pick<CameraRow, 'source' | 'camera'>[],
  people: readonly { readonly person: string }[],
):
  | { ok: true; input: Omit<CameraAccessSetInput, 'revision'> }
  | { ok: false; missing: readonly HomeCameraGrantMissing[] } {
  const camera = cameras.find((c) => homeCameraKey(c) === draft.camera) ?? null;
  const person = people.some((p) => p.person === draft.person) ? draft.person : null;
  const missing: HomeCameraGrantMissing[] = [];
  if (!person) missing.push('person');
  if (!camera) missing.push('camera');
  if (!draft.ops.length) missing.push('media');
  if (!draft.days) missing.push('days');
  if (!person || !camera || !draft.days || missing.length) return { ok: false, missing };
  const ops = (['snapshot', 'stream'] as const).filter((op) => draft.ops.includes(op));
  return {
    ok: true,
    input: { person, source: camera.source, camera: camera.camera, ops, days: draft.days },
  };
}

/** The people the owner may give access to, by name, the owner marked as themselves; with each role's words. */
export function homeCameraGrantPeople(
  people: HomeCallOutput<'people'> | null | undefined,
  o: HomeViewOptions,
): { person: string; label: string; role: HomeRole; roleLine: string }[] {
  if (!people) return [];
  const w = homeCamerasWords(o.locale).access.form;
  const collator = new Intl.Collator(formatLocaleOf(o.locale));
  return [...people.people]
    .sort((a, b) => collator.compare(a.name, b.name))
    .map((p) => ({
      person: p.person,
      label: p.person === people.you ? fillWords(w.you, { name: p.name }) : p.name,
      role: p.role,
      roleLine: fillWords(w.roleLine, { role: homeRoleView(p.role, o.locale).label }),
    }));
}

/** What a refusal of the owner's change says. */
export function homeCameraAccessRefusalText(why: CameraAccessRefusal, o: HomeViewOptions): string {
  return homeCamerasWords(o.locale).access.refused[why];
}

/** What a missing choice says. */
export function homeCameraGrantMissingText(missing: HomeCameraGrantMissing, o: HomeViewOptions): string {
  const f = homeCamerasWords(o.locale).access.form;
  return missing === 'person'
    ? f.choosePerson
    : missing === 'camera'
      ? f.chooseCamera
      : missing === 'media'
        ? f.chooseMedia
        : f.chooseDays;
}
