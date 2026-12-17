/**
 * Home API 2.31: cameras and doorbells. What each camera is doing (`cameras`), a person's own snapshot and stream
 * (`cameras.snapshot`, `cameras.stream.open`, `cameras.stream.close`), the owner's grants of them (`cameras.access`,
 * `cameras.access.set`, `cameras.access.revoke`), and camera rows among the routine workshop's event sources
 * (`EventSourceRow` `kind: 'camera'`, `rules-workshop.ts`).
 *
 * The Home box hears what its operator's camera sources report (motion, a person, a vehicle, an animal, a package, a
 * doorbell ring) and lets routines react through the workshop's event sources. Pictures are another matter:
 *
 * - **Event state for people and screens.** `cameras` lists each camera by the operator's keys (`porch`,
 *   `front-door`, never a vendor's id) and name: whether its source is live, whether it is connected, what is going on
 *   now and the last event. A person also sees which media their own grants open now, and the qualities to ask for. A
 *   linked Whombat's screen gets the same rows without media or qualities (`camerasAnswerFor`), so nothing on a shared
 *   screen can fetch a picture. An assistant never asks.
 * - **Media only with the owner's grant.** Nobody sees a snapshot or a stream until the owner grants it: per person,
 *   per camera, `snapshot` and/or `stream`, for 1 to 90 days (`cameras.access.set`). The owner names the person; the
 *   Home box records that person's role as it is then, from its own people list, never from the input. Any later role
 *   change voids the grant until the owner grants again, and a person who leaves loses every grant at once. A ring, a
 *   routine or an event never creates or extends a grant: a visitor rings without gaining access.
 * - **Routes.** Media never goes through a Whombat (a shared device). A snapshot comes on the home network or the box's
 *   own Link; a stream only on the home network, where the console's stream address works. Managing grants is the
 *   owner's, on the home network or the box's own Link. Closing a stream works by any route: it only takes access away
 *   (`CAMERA_CALL_ROUTES`). A call by another route is refused (`route`) and nothing is fetched.
 * - **Snapshots in pieces.** A JPEG of at most `CAMERA_SNAPSHOT_MAX_BYTES` (2 MiB) comes as pieces of
 *   `CAMERA_SNAPSHOT_PIECE_BYTES` (the link's 32 KiB chunk), one answer each. Every answer stays within
 *   `HOME_MESSAGE_MAX_BYTES`, so inside one app frame and far inside the app socket's 256 KiB message. The first answer
 *   names the snapshot, its size, SHA-256 and piece count; the app asks the rest by index and checks the whole against
 *   the digest. The Home box holds one snapshot per session, in memory only, for at most `CAMERA_SNAPSHOT_HOLD_SECONDS`;
 *   it never writes, logs or keeps it for anyone else, and checks the route, role and grant again for every piece.
 * - **Stream sessions.** A session lasts `CAMERA_STREAM_MIN_SECONDS` to `CAMERA_STREAM_MAX_SECONDS` and never beyond
 *   its grant. It ends at its time, when its grant ends or is revoked, when the person's role changes or they leave, or
 *   when they close it; the Home box then deletes the stream at the console. The stream's address is a bearer secret
 *   for the asker alone: never logged, stored, put in history or shown on a screen.
 * - **Nothing replays.** Media is never retried by the Home box: asking again is a new ask within the person's budget.
 *
 * Refusals are answers of the calls, so 2.31 adds no error code. Below 2.31 the calls are `unknown_call`, an app reads
 * the workshop's sources without camera rows (`withoutCameraSources`), and the Home box answers such an app's change to
 * a camera row `not_found`, as for a source it never listed (`eventSourceShownAt`).
 *
 * From 2.40 a person's row may also list the live-view qualities their stream grant opens now (`liveView`), and the
 * Home box sends live view itself as JPEG frames in its answers (`camera-live.ts`).
 */
import { z } from 'zod';
import { base64Bytes, base64Data } from '../base64.js';
import { Cursor } from '../calls.js';
import { Name, Timestamp } from '../common.js';
import { HOME_LINK_CHUNK_BYTES } from '../link.js';
import { HomeNetworkAddress } from '../setup.js';
import type { HomeCallSpec } from './calls.js';
import type { HomeAsker } from './envelope.js';
import { HomeRole, PersonId } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings cameras. */
export const HOME_CAMERAS_MINOR = 31;

/* Cameras, as the operator named them ---------------------------------------------------------------------------- */

const KEY = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/** The operator's key for one camera source (one console or NVR). */
export const CameraSourceKey = z.string().regex(KEY);
export type CameraSourceKey = z.infer<typeof CameraSourceKey>;
/** The operator's key for one camera of a source. */
export const CameraKey = z.string().regex(KEY);
export type CameraKey = z.infer<typeof CameraKey>;

/** What a camera event says happened. A face or a licence plate never is one: Home doesn't identify people. */
export const CAMERA_EVENT_KINDS = ['motion', 'person', 'vehicle', 'animal', 'package', 'doorbell'] as const;
export const CameraEventKind = z.enum(CAMERA_EVENT_KINDS);
export type CameraEventKind = z.infer<typeof CameraEventKind>;
/** Where in the picture it happened: anywhere, in a zone, across a line, or lingering. */
export const CAMERA_AREAS = ['view', 'zone', 'line', 'loiter'] as const;
export const CAMERA_MEDIA_OPS = ['snapshot', 'stream'] as const;
export const CameraMediaOp = z.enum(CAMERA_MEDIA_OPS);
export type CameraMediaOp = z.infer<typeof CameraMediaOp>;
export const CAMERA_SNAPSHOT_QUALITIES = ['standard', 'high'] as const;
export const CameraSnapshotQuality = z.enum(CAMERA_SNAPSHOT_QUALITIES);
export type CameraSnapshotQuality = z.infer<typeof CameraSnapshotQuality>;
export const CAMERA_STREAM_QUALITIES = ['low', 'medium', 'high'] as const;
export const CameraStreamQuality = z.enum(CAMERA_STREAM_QUALITIES);
export type CameraStreamQuality = z.infer<typeof CameraStreamQuality>;
/**
 * From 2.40, the qualities of live view: JPEG frames the Home box itself sends in its answers (`camera-live.ts`), each
 * with a size limit of its own (`CAMERA_LIVE_FRAME_MAX_BYTES`). A quality of its own, never a stream's or a snapshot's:
 * a camera may give an RTSPS stream or a snapshot and no live frames.
 */
export const CAMERA_LIVE_QUALITIES = ['low', 'medium'] as const;
export const CameraLiveQuality = z.enum(CAMERA_LIVE_QUALITIES);
export type CameraLiveQuality = z.infer<typeof CameraLiveQuality>;

/** The most cameras a Home box lists (8 sources of 32), and the most one page of `cameras` holds. */
export const CAMERAS_MAX = 256;
export const CAMERAS_PAGE_MAX = 64;
/** The largest snapshot, and the piece it comes in: the link's chunk, so a piece's answer fits one message. */
export const CAMERA_SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;
export const CAMERA_SNAPSHOT_PIECE_BYTES = HOME_LINK_CHUNK_BYTES;
export const CAMERA_SNAPSHOT_PIECES_MAX = Math.ceil(CAMERA_SNAPSHOT_MAX_BYTES / CAMERA_SNAPSHOT_PIECE_BYTES);
/** How long the Home box holds a snapshot's pieces for the session that took it. */
export const CAMERA_SNAPSHOT_HOLD_SECONDS = 30;
/** How short and how long a stream session may be, in seconds; never longer than its grant. */
export const CAMERA_STREAM_MIN_SECONDS = 10;
export const CAMERA_STREAM_MAX_SECONDS = 1800;
/** What one person may ask a minute: snapshots taken (not pieces) and streams opened. */
export const CAMERA_SNAPSHOTS_PER_MINUTE = 10;
export const CAMERA_STREAMS_PER_MINUTE = 3;
/** The longest grant, the most grants a Home box keeps, and the most one page of `cameras.access` holds. */
export const CAMERA_GRANT_MAX_DAYS = 90;
export const CAMERA_GRANTS_MAX = 256;
export const CAMERA_GRANTS_PAGE_MAX = 64;
const DAY_MS = 86_400_000;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const time = (at: string) => Date.parse(at);

/* `cameras` ------------------------------------------------------------------------------------------------------- */

/**
 * One camera: names and event state, and for a person the media their own grants open now (`media`) with the
 * qualities to ask for. A quality is listed only for media the asker may have, so a row without media holds nothing
 * to fetch a picture with. From 2.40 a person's row may add live view's qualities (`liveView`), with a stream grant.
 */
export const CameraRow = z
  .strictObject({
    source: CameraSourceKey,
    camera: CameraKey,
    /** The operator's name for it: text to show, never an instruction. */
    name: Name,
    /** Whether its source is connected and confirmed now; only then do its events reach routines. */
    live: z.boolean(),
    /** Whether the source says the camera itself is connected. */
    connected: z.boolean(),
    /** What is going on now. */
    active: z.array(CameraEventKind).max(CAMERA_EVENT_KINDS.length).refine(unique, 'each kind once'),
    last: z.strictObject({ kind: CameraEventKind, at: Timestamp }).nullable(),
    media: z.array(CameraMediaOp).max(CAMERA_MEDIA_OPS.length).refine(unique, 'each once'),
    snapshot: z
      .array(CameraSnapshotQuality)
      .max(CAMERA_SNAPSHOT_QUALITIES.length)
      .refine(unique, 'each once'),
    stream: z.array(CameraStreamQuality).max(CAMERA_STREAM_QUALITIES.length).refine(unique, 'each once'),
    /**
     * From 2.40: the live-view qualities the person's stream grant opens now, on the home network, as the camera's
     * source says it gives live frames (`cameras.live`); absent when there are none. Never read from `stream` or
     * `snapshot`: an app offers live view only by this list. An asker below 2.40 never hears it (`withoutCameraLive`).
     */
    liveView: z
      .array(CameraLiveQuality)
      .min(1)
      .max(CAMERA_LIVE_QUALITIES.length)
      .refine(unique, 'each once')
      .optional(),
  })
  .refine(
    (c) => c.media.includes('snapshot') === c.snapshot.length > 0,
    'snapshot qualities only with a grant',
  )
  .refine((c) => c.media.includes('stream') === c.stream.length > 0, 'stream qualities only with a grant')
  .refine(
    (c) => c.liveView === undefined || c.media.includes('stream'),
    'live view only with a stream grant',
  );
export type CameraRow = z.infer<typeof CameraRow>;

export const CamerasInput = z.strictObject({ after: Cursor.optional() });
export type CamerasInput = z.infer<typeof CamerasInput>;

export const CamerasOutput = z
  .strictObject({
    cameras: z.array(CameraRow).max(CAMERAS_PAGE_MAX),
    next: Cursor.nullable(),
  })
  .refine((o) => unique(o.cameras.map((c) => `${c.source}/${c.camera}`)), 'each camera once')
  .refine(fitsHomePage);
export type CamerasOutput = z.infer<typeof CamerasOutput>;

/**
 * `cameras` as `asker` may hear it. A person hears the Home box's answer for them. A linked Whombat's screen hears each
 * row copied field by field without media, qualities or live view, so nothing a later minor adds to a row reaches a
 * shared screen, and an assistant hears nothing.
 */
export function camerasAnswerFor(asker: HomeAsker, output: CamerasOutput): CamerasOutput {
  if (asker.who === 'person') return output;
  if (asker.who === 'agent') return { cameras: [], next: null };
  return {
    cameras: output.cameras.map((c) => ({
      source: c.source,
      camera: c.camera,
      name: c.name,
      live: c.live,
      connected: c.connected,
      active: [...c.active],
      last: c.last ? { kind: c.last.kind, at: c.last.at } : null,
      media: [],
      snapshot: [],
      stream: [],
    })),
    next: output.next,
  };
}

/* Routes ---------------------------------------------------------------------------------------------------------- */

export const CAMERA_CALL_NAMES = [
  'cameras',
  'cameras.snapshot',
  'cameras.stream.open',
  'cameras.stream.close',
  'cameras.access',
  'cameras.access.set',
  'cameras.access.revoke',
] as const;
export type CameraCallName = (typeof CAMERA_CALL_NAMES)[number];

const ANY: readonly HomeRoute[] = ['home_network', 'own_link', 'whombat'];
const LOCAL: readonly HomeRoute[] = ['home_network', 'own_link'];

/** The routes a person's camera call may come by. A screen asks `cameras` only, over its link. */
export const CAMERA_CALL_ROUTES = {
  cameras: ANY,
  'cameras.snapshot': LOCAL,
  'cameras.stream.open': ['home_network'],
  'cameras.stream.close': ANY,
  'cameras.access': LOCAL,
  'cameras.access.set': LOCAL,
  'cameras.access.revoke': LOCAL,
} as const satisfies Record<CameraCallName, readonly HomeRoute[]>;

export function cameraRouteAllowed(call: CameraCallName, route: HomeRoute): boolean {
  return (CAMERA_CALL_ROUTES[call] as readonly HomeRoute[]).includes(route);
}

/** Whether `op` of a grant can open at all by `route`: a snapshot never through a Whombat, a stream only at home. */
export function cameraMediaRouteAllowed(op: CameraMediaOp, route: HomeRoute): boolean {
  return cameraRouteAllowed(op === 'snapshot' ? 'cameras.snapshot' : 'cameras.stream.open', route);
}

/* `cameras.snapshot` ---------------------------------------------------------------------------------------------- */

/** One snapshot the Home box holds for the session that took it: random, never reused. */
export const CameraSnapshotRef = z.string().regex(/^sn_[A-Za-z0-9_-]{22}$/);
export type CameraSnapshotRef = z.infer<typeof CameraSnapshotRef>;
const Sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);

/** How many pieces a snapshot of `bytes` comes in. */
export function cameraSnapshotPieceCount(bytes: number): number {
  return Math.ceil(bytes / CAMERA_SNAPSHOT_PIECE_BYTES);
}

/** How many bytes the piece at `index` of a snapshot of `bytes` holds: whole pieces, the last the rest; 0 past it. */
export function cameraSnapshotPieceBytes(bytes: number, index: number): number {
  const count = cameraSnapshotPieceCount(bytes);
  if (!Number.isSafeInteger(index) || index < 0 || index >= count) return 0;
  return index < count - 1 ? CAMERA_SNAPSHOT_PIECE_BYTES : bytes - CAMERA_SNAPSHOT_PIECE_BYTES * (count - 1);
}

export const CameraSnapshotInput = z.discriminatedUnion('action', [
  /** Take one picture now: the answer is its first piece. */
  z.strictObject({
    action: z.literal('take'),
    source: CameraSourceKey,
    camera: CameraKey,
    quality: CameraSnapshotQuality,
  }),
  /** One of the rest of a snapshot this session took, while the Home box holds it. */
  z.strictObject({
    action: z.literal('piece'),
    snapshot: CameraSnapshotRef,
    index: z
      .int()
      .min(1)
      .max(CAMERA_SNAPSHOT_PIECES_MAX - 1),
  }),
]);
export type CameraSnapshotInput = z.infer<typeof CameraSnapshotInput>;

/**
 * Why there is no picture. By route: through a Whombat (`route`). By grant: no grant of theirs opens a snapshot of this
 * camera (`no_grant`), it ended, also while the pieces were on their way (`expired`), or their role changed since it
 * was given (`role_changed`). By camera: its source no longer lists it (`unknown_camera`), it gives no such quality
 * (`not_supported`), its source or the drivers aren't connected (`not_live`), the source is busy (`busy`), no picture
 * came in time (`timeout`), or what came was not a whole JPEG within the size (`failed`). By budget: more than
 * `CAMERA_SNAPSHOTS_PER_MINUTE` taken this minute (`budget`). For a piece: no snapshot of this session has that ref now
 * (`unknown_snapshot`), whether it never did, is another session's, or its hold ended.
 */
export const CAMERA_SNAPSHOT_REFUSALS = [
  'route',
  'no_grant',
  'expired',
  'role_changed',
  'unknown_camera',
  'not_supported',
  'not_live',
  'busy',
  'timeout',
  'failed',
  'budget',
  'unknown_snapshot',
] as const;
export const CameraSnapshotRefusal = z.enum(CAMERA_SNAPSHOT_REFUSALS);
export type CameraSnapshotRefusal = z.infer<typeof CameraSnapshotRefusal>;

/** A JPEG starts with FF D8, which in base64 is `/9` and one of `g` to `j`. */
const JPEG_START = /^\/9[g-j]/;

export const CameraSnapshotPiece = z
  .strictObject({
    status: z.literal('piece'),
    snapshot: CameraSnapshotRef,
    source: CameraSourceKey,
    camera: CameraKey,
    quality: CameraSnapshotQuality,
    contentType: z.literal('image/jpeg'),
    /** When the picture was taken, and until when the rest may be asked. */
    taken: Timestamp,
    holds: Timestamp,
    bytes: z.int().min(4).max(CAMERA_SNAPSHOT_MAX_BYTES),
    /** Of the whole picture, for the app to check once every piece is in. */
    sha256: Sha256Hex,
    count: z.int().min(1).max(CAMERA_SNAPSHOT_PIECES_MAX),
    index: z
      .int()
      .min(0)
      .max(CAMERA_SNAPSHOT_PIECES_MAX - 1),
    data: base64Data(CAMERA_SNAPSHOT_PIECE_BYTES, 1),
  })
  .refine((p) => p.count === cameraSnapshotPieceCount(p.bytes), 'pieces fit the bytes')
  .refine(
    (p) => base64Bytes(p.data) === cameraSnapshotPieceBytes(p.bytes, p.index),
    'each piece whole, in place',
  )
  .refine((p) => p.index !== 0 || JPEG_START.test(p.data), 'a JPEG')
  .refine(
    (p) =>
      time(p.taken) <= time(p.holds) && time(p.holds) - time(p.taken) <= CAMERA_SNAPSHOT_HOLD_SECONDS * 1000,
    'held briefly',
  )
  .refine(fitsHomePage);
export type CameraSnapshotPiece = z.infer<typeof CameraSnapshotPiece>;

export const CameraSnapshotOutput = z.discriminatedUnion('status', [
  CameraSnapshotPiece,
  z.strictObject({ status: z.literal('refused'), why: CameraSnapshotRefusal }),
]);
export type CameraSnapshotOutput = z.infer<typeof CameraSnapshotOutput>;

/**
 * What the app asks next for a snapshot whose first piece is `first`, having `have` pieces in order: the next piece
 * while the hold lasts, or null when it has them all or the hold ended (then it takes a new one, a new ask).
 */
export function cameraSnapshotNext(
  first: CameraSnapshotPiece,
  have: number,
  now: number,
): { readonly action: 'piece'; readonly snapshot: CameraSnapshotRef; readonly index: number } | null {
  if (!Number.isSafeInteger(have) || have < 1 || have >= first.count) return null;
  if (!(now < time(first.holds))) return null;
  return { action: 'piece', snapshot: first.snapshot, index: have };
}

/** Whether `piece` is the next of the snapshot `first` began, as it described it; anything else spoils the picture. */
export function cameraSnapshotPieceFollows(
  first: CameraSnapshotPiece,
  piece: CameraSnapshotPiece,
  index: number,
): boolean {
  return (
    piece.index === index &&
    piece.snapshot === first.snapshot &&
    piece.source === first.source &&
    piece.camera === first.camera &&
    piece.quality === first.quality &&
    piece.taken === first.taken &&
    piece.holds === first.holds &&
    piece.bytes === first.bytes &&
    piece.sha256 === first.sha256 &&
    piece.count === first.count
  );
}

/* `cameras.stream.open`, `cameras.stream.close` ------------------------------------------------------------------- */

/** A stream session the Home box opened for one person. */
export const CameraStreamSession = z.string().regex(/^cs_[A-Za-z0-9_-]{16}$/);
export type CameraStreamSession = z.infer<typeof CameraStreamSession>;

const STREAM_URL = /^rtsps:\/\/([0-9.]{7,15}):7441\/[A-Za-z0-9]{8,64}(?:\?enableSrtp)?$/;

/**
 * A console's RTSPS stream on the home network: `rtsps://<home network IPv4>:7441/<alias>`, optionally `?enableSrtp`.
 * The alias is a bearer secret, valid until the session ends.
 */
export function isCameraStreamUrl(url: string): boolean {
  const host = STREAM_URL.exec(url)?.[1];
  return host !== undefined && HomeNetworkAddress.safeParse(host).success;
}
export const CameraStreamUrl = z.string().max(160).refine(isCameraStreamUrl, 'a console’s stream at home');

export const CameraStreamOpenInput = z.strictObject({
  source: CameraSourceKey,
  camera: CameraKey,
  quality: CameraStreamQuality,
  seconds: z.int().min(CAMERA_STREAM_MIN_SECONDS).max(CAMERA_STREAM_MAX_SECONDS),
});
export type CameraStreamOpenInput = z.infer<typeof CameraStreamOpenInput>;

/**
 * Why no session opened: as a snapshot's (`route` here is anything but the home network), and `busy` also when a
 * session of this camera and quality is open already. More than `CAMERA_STREAMS_PER_MINUTE` opened this minute is
 * `budget`. An open that came back too late is closed at the console, never used (`timeout`).
 */
export const CAMERA_STREAM_REFUSALS = [
  'route',
  'no_grant',
  'expired',
  'role_changed',
  'unknown_camera',
  'not_supported',
  'not_live',
  'busy',
  'timeout',
  'failed',
  'budget',
] as const;
export const CameraStreamRefusal = z.enum(CAMERA_STREAM_REFUSALS);
export type CameraStreamRefusal = z.infer<typeof CameraStreamRefusal>;

export const CameraStreamOpenOutput = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('open'),
    session: CameraStreamSession,
    source: CameraSourceKey,
    camera: CameraKey,
    quality: CameraStreamQuality,
    /** For the asker's player alone: never logged, stored, put in history or shown on a screen. */
    url: CameraStreamUrl,
    /** When it ends: the seconds asked, or its grant's end if sooner. */
    until: Timestamp,
  }),
  z.strictObject({ status: z.literal('refused'), why: CameraStreamRefusal }),
]);
export type CameraStreamOpenOutput = z.infer<typeof CameraStreamOpenOutput>;

export const CameraStreamCloseInput = z.strictObject({ session: CameraStreamSession });
export type CameraStreamCloseInput = z.infer<typeof CameraStreamCloseInput>;

/**
 * Always `closed`: the person's own session ends now and the stream is deleted at the console. A session that already
 * ended, never was, or is someone else's answers the same and is left alone.
 */
export const CameraStreamCloseOutput = z.strictObject({ status: z.literal('closed') });
export type CameraStreamCloseOutput = z.infer<typeof CameraStreamCloseOutput>;

/* `cameras.access`, `.set`, `.revoke` ----------------------------------------------------------------------------- */

export const CameraGrantId = z.string().regex(/^cg_[a-z2-7]{16}$/);
export type CameraGrantId = z.infer<typeof CameraGrantId>;
/** The grants as they stand; every change makes a new one. */
export const CameraAccessRevision = z.int().min(1).max(1_000_000_000);

const Ops = z.array(CameraMediaOp).min(1).max(CAMERA_MEDIA_OPS.length).refine(unique, 'each once');

/**
 * One grant: who (by id and their name now), the role they had when it was given (`role`) and have now (`roleNow`),
 * which camera, which media, and from when until when. It opens media only while both roles are the same and it hasn't
 * ended (`cameraGrantOpens`). Who gave it is never shown.
 */
export const CameraGrantRow = z
  .strictObject({
    grant: CameraGrantId,
    person: PersonId,
    name: Name,
    role: HomeRole,
    roleNow: HomeRole,
    source: CameraSourceKey,
    camera: CameraKey,
    ops: Ops,
    from: Timestamp,
    until: Timestamp,
  })
  .refine((g) => time(g.from) < time(g.until), 'it ends after it starts')
  .refine((g) => time(g.until) - time(g.from) <= CAMERA_GRANT_MAX_DAYS * DAY_MS, 'at most 90 days');
export type CameraGrantRow = z.infer<typeof CameraGrantRow>;

/** Whether `grant` opens media now: the person's role is the one it was given for, and it hasn't ended. */
export function cameraGrantOpens(grant: CameraGrantRow, now: number): boolean {
  return grant.role === grant.roleNow && now < time(grant.until);
}

export const CameraAccessInput = z.strictObject({ after: Cursor.optional() });
export type CameraAccessInput = z.infer<typeof CameraAccessInput>;

/**
 * Why the owner's change didn't happen (`revision` is the one now): another route than the home network or the box's
 * own Link (`route`); a change since the revision named (`stale`); nobody on the Home box with that id (`unknown_person`);
 * already `CAMERA_GRANTS_MAX` grants (`too_many`); a grant that ended, was revoked or never was (`unknown_grant`).
 */
export const CAMERA_ACCESS_REFUSALS = [
  'route',
  'stale',
  'unknown_person',
  'too_many',
  'unknown_grant',
] as const;
export const CameraAccessRefusal = z.enum(CAMERA_ACCESS_REFUSALS);
export type CameraAccessRefusal = z.infer<typeof CameraAccessRefusal>;

const Refused = <W extends z.ZodType>(why: W) =>
  z.strictObject({ status: z.literal('refused'), why, revision: CameraAccessRevision });

export const CameraAccessOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('grants'),
      revision: CameraAccessRevision,
      grants: z.array(CameraGrantRow).max(CAMERA_GRANTS_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine((o) => unique(o.grants.map((g) => g.grant)), 'each grant once')
    .refine(
      (o) => unique(o.grants.map((g) => `${g.person}/${g.source}/${g.camera}`)),
      'one grant per person and camera',
    )
    .refine(fitsHomePage),
  Refused(z.literal('route')),
]);
export type CameraAccessOutput = z.infer<typeof CameraAccessOutput>;

/**
 * Give `person` media of one camera for `days` from now, at the revision seen. It replaces that person's grant for that
 * camera, if any. There is no role in it: the Home box records the person's role as its people list says now.
 */
export const CameraAccessSetInput = z.strictObject({
  revision: CameraAccessRevision,
  person: PersonId,
  source: CameraSourceKey,
  camera: CameraKey,
  ops: Ops,
  days: z.int().min(1).max(CAMERA_GRANT_MAX_DAYS),
});
export type CameraAccessSetInput = z.infer<typeof CameraAccessSetInput>;

export const CameraAccessSetOutput = z.discriminatedUnion('status', [
  z
    .strictObject({ status: z.literal('granted'), revision: CameraAccessRevision, grant: CameraGrantRow })
    .refine((g) => g.grant.role === g.grant.roleNow, 'given for the role they have'),
  Refused(z.enum(['route', 'stale', 'unknown_person', 'too_many'])),
]);
export type CameraAccessSetOutput = z.infer<typeof CameraAccessSetOutput>;

/** End a grant now; any stream it opened ends with it. */
export const CameraAccessRevokeInput = z.strictObject({
  revision: CameraAccessRevision,
  grant: CameraGrantId,
});
export type CameraAccessRevokeInput = z.infer<typeof CameraAccessRevokeInput>;

export const CameraAccessRevokeOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('revoked'), revision: CameraAccessRevision }),
  Refused(z.enum(['route', 'stale', 'unknown_grant'])),
]);
export type CameraAccessRevokeOutput = z.infer<typeof CameraAccessRevokeOutput>;

/* What the Home box's camera runtime says, as the contract says it ------------------------------------------------ */

const MEDIA_WHY: Readonly<Record<string, CameraStreamRefusal>> = {
  route: 'route',
  shared_screen: 'no_grant',
  assistant: 'no_grant',
  person_gone: 'no_grant',
  no_grant: 'no_grant',
  expired: 'expired',
  privilege_changed: 'role_changed',
  unknown_camera: 'unknown_camera',
  invalid: 'not_supported',
  not_supported: 'not_supported',
  source_not_live: 'not_live',
  drivers_unavailable: 'not_live',
  busy: 'busy',
  timeout: 'timeout',
  budget: 'budget',
};

/**
 * The refusal an app hears for the reason the camera runtime gave for a snapshot or a stream. Anything it doesn't name
 * (a picture too large or not a JPEG, a console's refusal, a failure) is `failed`, and never says more.
 */
export function cameraMediaRefusal(why: string): CameraStreamRefusal {
  return Object.hasOwn(MEDIA_WHY, why) ? (MEDIA_WHY[why] as CameraStreamRefusal) : 'failed';
}

const GRANT_WHY: Readonly<
  Record<string, 'stale' | 'unknown_person' | 'too_many' | 'unknown_grant' | 'route'>
> = {
  conflict: 'stale',
  person_gone: 'unknown_person',
  too_many: 'too_many',
  not_found: 'unknown_grant',
  not_allowed: 'route',
};

/**
 * The refusal the owner hears for the reason the grants gave a change. `not_allowed` there means a person who isn't the
 * owner or a route through a Whombat; the role is checked before (`not_allowed` error), so only the route is left. Any
 * other reason (none arises from an input the contract took) is `stale`: nothing changed, and the owner reads again.
 */
export function cameraAccessRefusal(why: string): CameraAccessRefusal {
  return Object.hasOwn(GRANT_WHY, why) ? (GRANT_WHY[why] as CameraAccessRefusal) : 'stale';
}

/* For the apps ---------------------------------------------------------------------------------------------------- */

/**
 * What an app offers about cameras on one Home box, at the minor agreed with it and by the route it came: below 2.31
 * nothing (`older`); else the list, snapshots and streams only by routes that can give them, and grants for the owner
 * on the home network or the box's own Link. Whether a person's grant opens a camera's media is in its row.
 */
export function camerasView(
  minor: number,
  asker: { readonly role: HomeRole; readonly route: HomeRoute },
):
  | { readonly view: 'older' }
  | {
      readonly view: 'shown';
      readonly snapshot: boolean;
      readonly stream: boolean;
      readonly grants: boolean;
    } {
  if (!Number.isSafeInteger(minor) || minor < HOME_CAMERAS_MINOR) return { view: 'older' };
  return {
    view: 'shown',
    snapshot: cameraRouteAllowed('cameras.snapshot', asker.route),
    stream: cameraRouteAllowed('cameras.stream.open', asker.route),
    grants: asker.role === 'owner' && cameraRouteAllowed('cameras.access', asker.route),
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
  since: HOME_CAMERAS_MINOR,
});

/**
 * The seven calls, for `HOME_CALLS`. Everyone on the Home box lists cameras, and a linked Whombat's screen may too, with
 * the `screens` job; media is each person's own; grants are the owner's. No assistant asks any of them.
 */
export const CAMERA_CALL_SPECS = {
  cameras: spec(CamerasInput, CamerasOutput, { screens: true }),
  'cameras.snapshot': spec(CameraSnapshotInput, CameraSnapshotOutput),
  'cameras.stream.open': spec(CameraStreamOpenInput, CameraStreamOpenOutput, { changes: 'devices' }),
  'cameras.stream.close': spec(CameraStreamCloseInput, CameraStreamCloseOutput, { changes: 'devices' }),
  'cameras.access': spec(CameraAccessInput, CameraAccessOutput, { need: 'owner' }),
  'cameras.access.set': spec(CameraAccessSetInput, CameraAccessSetOutput, {
    need: 'owner',
    changes: 'people',
  }),
  'cameras.access.revoke': spec(CameraAccessRevokeInput, CameraAccessRevokeOutput, {
    need: 'owner',
    changes: 'people',
  }),
} as const satisfies Record<CameraCallName, HomeCallSpec>;
