/**
 * Home API 2.40: live view of a camera, sent by the Home box itself as JPEG frames in its answers (`cameras.live`).
 *
 * Neither app can play a console's RTSPS stream inside the app, and handing its address to another app would give a
 * bearer secret away. From 2.40 the Home box reads the camera and answers the person's app with real JPEG frames in
 * pages: never an address, a URL or anything else to fetch a picture with.
 *
 * - **Who and where.** A person, for themselves, with their own stream grant of that camera, only on the home network,
 *   where a stream may open (`cameraLiveRouteAllowed`). Never a linked Whombat's screen or assistant, never through a
 *   Whombat or the box's own Link. A person's camera row lists the qualities they may ask (`CameraRow.liveView`); an
 *   app offers live view only by that list (`cameraLiveQualities`), never because a row lists a stream or a snapshot.
 * - **Bound to the app session.** A view (`lv_…`) belongs to the app session that opened it: only that session reads
 *   it, and to any other it is `unknown_view`. It ends when that session ends, at `until` (the seconds asked, or the
 *   grant's end if sooner), after `CAMERA_LIVE_IDLE_SECONDS` without a read, when the grant ends or is revoked,
 *   when the person's role changes or they leave, when the camera stops being live, or when the app closes it. The
 *   route, the role and the grant are checked again at every read. A session has at most
 *   `CAMERA_LIVE_VIEWS_PER_SESSION` views, one per camera: opening a camera it views already ends that view first.
 * - **Frames in pages.** A frame is one JPEG of at most its quality's `CAMERA_LIVE_FRAME_MAX_BYTES`, in pages of
 *   `CAMERA_LIVE_PAGE_BYTES` (the link's 32 KiB chunk), one answer each, so every answer stays within
 *   `HOME_MESSAGE_MAX_BYTES` and one app frame. Each page names its view, the frame's number and its own index, and
 *   repeats the frame's quality, size, page count, SHA-256 and times; its size is exact. The app joins the pages in
 *   order and checks the digest before it draws anything.
 * - **One frame at a time.** The app has one read in flight per view. `{frame: n + 1, page: 0}` asks the next frame
 *   after frame `n`: the newest picture taken after frame `n`'s, waiting at most `CAMERA_LIVE_WAIT_MS` for one. Then
 *   `{frame: n + 1, page: 1}` and on. The Home box holds one frame per view: asking the next drops the one held, and a
 *   frame is held at most `CAMERA_LIVE_HOLD_SECONDS` from when it was taken. A page of the frame held may be asked
 *   again, so an answer lost on the way can be asked once more; any other frame is `stale` (`cameraLiveReadIs`).
 * - **Nothing kept.** Frames live in memory only, for the view that asked. The Home box never writes, logs or records
 *   a frame, keeps it for anyone else or retries anything; the app keeps a frame only while it shows it.
 *
 * Refusals and ends are answers of the call, so 2.40 adds no error code and no live message. Below 2.40 `cameras.live`
 * is `unknown_call` and a camera row has no `liveView` (`withoutCameraLive`).
 */
import { z } from 'zod';
import { base64Bytes, base64Data } from '../base64.js';
import { Timestamp } from '../common.js';
import type { HomeCallName, HomeCallOutput, HomeCallSpec } from './calls.js';
import {
  CAMERA_SNAPSHOT_PIECE_BYTES,
  CameraKey,
  CameraLiveQuality,
  type CameraRow,
  CameraSourceKey,
  CameraStreamRefusal,
  cameraMediaRefusal,
  cameraRouteAllowed,
  cameraSnapshotPieceBytes,
  cameraSnapshotPieceCount,
} from './cameras.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings live view. */
export const HOME_CAMERA_LIVE_MINOR = 40;

/* Limits ---------------------------------------------------------------------------------------------------------- */

/** The page a frame comes in: the link's chunk, as a snapshot's piece, so a page's answer fits one message. */
export const CAMERA_LIVE_PAGE_BYTES = CAMERA_SNAPSHOT_PIECE_BYTES;
/** The largest frame of each quality: a few pages each, so a frame comes whole while it is new. */
export const CAMERA_LIVE_FRAME_MAX_BYTES = {
  low: 64 * 1024,
  medium: 256 * 1024,
} as const satisfies Record<CameraLiveQuality, number>;
const FRAME_MAX_BYTES = Math.max(...Object.values(CAMERA_LIVE_FRAME_MAX_BYTES));
/** The most pages a frame comes in (8). */
export const CAMERA_LIVE_PAGES_MAX = Math.ceil(FRAME_MAX_BYTES / CAMERA_LIVE_PAGE_BYTES);
/** How short and how long a view may be, in seconds; never longer than its grant. */
export const CAMERA_LIVE_MIN_SECONDS = 10;
export const CAMERA_LIVE_MAX_SECONDS = 600;
/** A view nobody reads for this long ends: the app went away. */
export const CAMERA_LIVE_IDLE_SECONDS = 10;
/** How long the Home box holds a frame's pages after it was taken; a frame not read whole by then is stale. */
export const CAMERA_LIVE_HOLD_SECONDS = 5;
/** How long a read of the next frame waits for a picture newer than the last before it answers `timeout`. */
export const CAMERA_LIVE_WAIT_MS = 2_000;
/** The most views one app session has open, one per camera. */
export const CAMERA_LIVE_VIEWS_PER_SESSION = 4;
/** What one person may open a minute. */
export const CAMERA_LIVE_OPENS_PER_MINUTE = 6;
/** The highest frame number: more than the longest view takes at 60 frames a second. */
export const CAMERA_LIVE_FRAMES_MAX = 65_535;
/** How many answers in a row without a whole frame (skipped reads, dropped frames) before the app stops (`timeout`). */
export const CAMERA_LIVE_SKIPS_MAX = 5;

const time = (at: string) => Date.parse(at);
const Sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);
/** A JPEG starts with FF D8, which in base64 is `/9` and one of `g` to `j`. */
const JPEG_START = /^\/9[g-j]/;

/** How many pages a frame of `bytes` comes in. */
export function cameraLivePageCount(bytes: number): number {
  return cameraSnapshotPieceCount(bytes);
}

/** How many bytes the page at `page` of a frame of `bytes` holds: whole pages, the last the rest; 0 past it. */
export function cameraLivePageBytes(bytes: number, page: number): number {
  return cameraSnapshotPieceBytes(bytes, page);
}

/** Whether a frame of `bytes` may come at `quality`: at least a JPEG's markers, at most the quality's limit. */
export function cameraLiveFrameFits(quality: CameraLiveQuality, bytes: number): boolean {
  return Number.isSafeInteger(bytes) && bytes >= 4 && bytes <= CAMERA_LIVE_FRAME_MAX_BYTES[quality];
}

/* `cameras.live` -------------------------------------------------------------------------------------------------- */

/** One live view the Home box opened for one app session: random, never reused. */
export const CameraLiveView = z.string().regex(/^lv_[A-Za-z0-9_-]{22}$/);
export type CameraLiveView = z.infer<typeof CameraLiveView>;

const FrameNumber = z.int().min(1).max(CAMERA_LIVE_FRAMES_MAX);
const PageIndex = z
  .int()
  .min(0)
  .max(CAMERA_LIVE_PAGES_MAX - 1);

/** Open a view of one camera at one quality for `seconds`. */
export const CameraLiveOpenInput = z.strictObject({
  action: z.literal('open'),
  source: CameraSourceKey,
  camera: CameraKey,
  quality: CameraLiveQuality,
  seconds: z.int().min(CAMERA_LIVE_MIN_SECONDS).max(CAMERA_LIVE_MAX_SECONDS),
});
export type CameraLiveOpenInput = z.infer<typeof CameraLiveOpenInput>;

/** One page of a frame: page 0 of the frame after the last one asks the next; a later page, the frame held. */
export const CameraLiveReadInput = z.strictObject({
  action: z.literal('read'),
  view: CameraLiveView,
  frame: FrameNumber,
  page: PageIndex,
});
export type CameraLiveReadInput = z.infer<typeof CameraLiveReadInput>;

/** End the view now. */
export const CameraLiveCloseInput = z.strictObject({ action: z.literal('close'), view: CameraLiveView });
export type CameraLiveCloseInput = z.infer<typeof CameraLiveCloseInput>;

export const CameraLiveInput = z.discriminatedUnion('action', [
  CameraLiveOpenInput,
  CameraLiveReadInput,
  CameraLiveCloseInput,
]);
export type CameraLiveInput = z.infer<typeof CameraLiveInput>;
export type CameraLiveAction = CameraLiveInput['action'];

/** The view opened: no address, only the view's ref, what it shows and when it ends. */
export const CameraLiveOpened = z.strictObject({
  status: z.literal('open'),
  view: CameraLiveView,
  source: CameraSourceKey,
  camera: CameraKey,
  quality: CameraLiveQuality,
  /** When it ends: the seconds asked, or its grant's end if sooner. */
  until: Timestamp,
});
export type CameraLiveOpened = z.infer<typeof CameraLiveOpened>;

/**
 * Why no view opened, as a stream's refusals: by route (`route`), by grant (`no_grant`, `expired`, `role_changed`), by
 * camera (`unknown_camera`, `not_supported` for a quality the camera gives no live frames in, `not_live`, `busy` also
 * when the session has `CAMERA_LIVE_VIEWS_PER_SESSION` views of other cameras, `timeout`, `failed`) or by budget
 * (`budget`, more than `CAMERA_LIVE_OPENS_PER_MINUTE` this minute).
 */
export const CameraLiveRefused = z.strictObject({ status: z.literal('refused'), why: CameraStreamRefusal });
export type CameraLiveRefused = z.infer<typeof CameraLiveRefused>;

/** One page of one frame. The first page starts as a JPEG does; the whole frame matches `sha256`. */
export const CameraLivePage = z
  .strictObject({
    status: z.literal('page'),
    view: CameraLiveView,
    frame: FrameNumber,
    quality: CameraLiveQuality,
    contentType: z.literal('image/jpeg'),
    /** When the camera took the picture, and until when its pages may be asked. */
    taken: Timestamp,
    holds: Timestamp,
    bytes: z.int().min(4).max(FRAME_MAX_BYTES),
    /** Of the whole frame, for the app to check once every page is in. */
    sha256: Sha256Hex,
    pages: z.int().min(1).max(CAMERA_LIVE_PAGES_MAX),
    page: PageIndex,
    data: base64Data(CAMERA_LIVE_PAGE_BYTES, 1),
  })
  .refine((p) => cameraLiveFrameFits(p.quality, p.bytes), 'within its quality’s size')
  .refine((p) => p.pages === cameraLivePageCount(p.bytes), 'pages fit the bytes')
  .refine((p) => base64Bytes(p.data) === cameraLivePageBytes(p.bytes, p.page), 'each page whole, in place')
  .refine((p) => p.page !== 0 || JPEG_START.test(p.data), 'a JPEG')
  .refine(
    (p) => time(p.taken) <= time(p.holds) && time(p.holds) - time(p.taken) <= CAMERA_LIVE_HOLD_SECONDS * 1000,
    'held briefly',
  )
  .refine(fitsHomePage);
export type CameraLivePage = z.infer<typeof CameraLivePage>;

/**
 * Why this read has no page; the view stays open. `stale`: the frame asked isn't the one held (a newer one was asked,
 * its hold ended, or it never was this view's). `timeout`: no picture newer than the last came within
 * `CAMERA_LIVE_WAIT_MS`; ask again. `busy`: another read of this view is still unanswered.
 */
export const CAMERA_LIVE_SKIPS = ['stale', 'timeout', 'busy'] as const;
export const CameraLiveSkip = z.enum(CAMERA_LIVE_SKIPS);
export type CameraLiveSkip = z.infer<typeof CameraLiveSkip>;
export const CameraLiveSkipped = z.strictObject({ status: z.literal('skipped'), why: CameraLiveSkip });
export type CameraLiveSkipped = z.infer<typeof CameraLiveSkipped>;

/**
 * Why the view is over; the Home box forgot it. By route: not on the home network (`route`). By view: no view of this
 * session has that ref (`unknown_view`: never was, another session's, closed, idle or ended earlier), or its time is up
 * (`time`). By grant: none opens the stream now (`no_grant`, also when revoked or the person left), it ended
 * (`expired`), or the person's role changed (`role_changed`). By camera: its source, the camera or the drivers aren't
 * connected or it is no longer listed (`not_live`), or what came was no whole JPEG within the size (`failed`).
 */
export const CAMERA_LIVE_ENDS = [
  'route',
  'unknown_view',
  'time',
  'no_grant',
  'expired',
  'role_changed',
  'not_live',
  'failed',
] as const;
export const CameraLiveEnd = z.enum(CAMERA_LIVE_ENDS);
export type CameraLiveEnd = z.infer<typeof CameraLiveEnd>;
export const CameraLiveEnded = z.strictObject({ status: z.literal('ended'), why: CameraLiveEnd });
export type CameraLiveEnded = z.infer<typeof CameraLiveEnded>;

/** Always the answer to `close`: the session's own view ends now; another's, an ended one or none is left alone. */
export const CameraLiveClosed = z.strictObject({ status: z.literal('closed') });
export type CameraLiveClosed = z.infer<typeof CameraLiveClosed>;

/** `open` answers `open` or `refused`; `read` answers `page`, `skipped` or `ended`; `close` answers `closed`. */
export const CameraLiveOutput = z.discriminatedUnion('status', [
  CameraLiveOpened,
  CameraLiveRefused,
  CameraLivePage,
  CameraLiveSkipped,
  CameraLiveEnded,
  CameraLiveClosed,
]);
export type CameraLiveOutput = z.infer<typeof CameraLiveOutput>;

const ANSWERS: Readonly<Record<CameraLiveAction, readonly CameraLiveOutput['status'][]>> = {
  open: ['open', 'refused'],
  read: ['page', 'skipped', 'ended'],
  close: ['closed'],
};

/** Whether `output` is an answer `action` may have; any other is the Home box's fault and is never used. */
export function cameraLiveAnswerFits(action: CameraLiveAction, output: CameraLiveOutput): boolean {
  return ANSWERS[action].includes(output.status);
}

/* Routes ---------------------------------------------------------------------------------------------------------- */

/** Live view opens and reads where a stream opens: on the home network only. */
export function cameraLiveRouteAllowed(route: HomeRoute): boolean {
  return cameraRouteAllowed('cameras.stream.open', route);
}

/**
 * The answer to `action` by a route live view can't take, or null on the home network. `open` is refused (`route`);
 * `read` ends (`route`); `close` is `closed`, since a session by another route has no view to end.
 */
export function cameraLiveRouteAnswer(action: CameraLiveAction, route: HomeRoute): CameraLiveOutput | null {
  if (cameraLiveRouteAllowed(route)) return null;
  if (action === 'open') return { status: 'refused', why: 'route' };
  if (action === 'read') return { status: 'ended', why: 'route' };
  return { status: 'closed' };
}

/* For the Home box ------------------------------------------------------------------------------------------------ */

/**
 * What a read is to a view whose newest frame is `delivered` (0 before any): `next` asks the next frame (page 0 of
 * `delivered + 1`), `held` a page of the frame held (the Home box answers it while held and the page is one of its
 * pages, else `stale`), and anything else is `stale`. The number only goes up when a frame's first page is answered.
 */
export function cameraLiveReadIs(
  delivered: number,
  read: { readonly frame: number; readonly page: number },
): 'next' | 'held' | 'stale' {
  if (!Number.isSafeInteger(delivered) || delivered < 0) return 'stale';
  if (read.page === 0 && read.frame === delivered + 1) return 'next';
  if (delivered >= 1 && read.frame === delivered) return 'held';
  return 'stale';
}

/**
 * The end a read hears for the reason the camera runtime gave, in the words of a stream's refusals: a grant's own end
 * as it is, a camera that is gone or not live as `not_live`, a view's `time` or `unknown_view` as they are, and
 * anything else (a frame too large or not a JPEG, a console's refusal, a failure) `failed`, never more.
 */
export function cameraLiveEnd(why: string): CameraLiveEnd {
  if (why === 'time' || why === 'unknown_view') return why;
  const refusal = cameraMediaRefusal(why);
  switch (refusal) {
    case 'route':
    case 'no_grant':
    case 'expired':
    case 'role_changed':
    case 'not_live':
      return refusal;
    case 'unknown_camera':
      return 'not_live';
    default:
      return 'failed';
  }
}

/* For the apps: what to offer ------------------------------------------------------------------------------------- */

/**
 * The live-view qualities an app may offer for `row` at the minor agreed and by the route of its session: the row's own
 * `liveView` on the home network from 2.40, and nothing else. A row's stream or snapshot qualities never count.
 */
export function cameraLiveQualities(
  minor: number,
  route: HomeRoute,
  row: Pick<CameraRow, 'media' | 'liveView'>,
): readonly CameraLiveQuality[] {
  if (!Number.isSafeInteger(minor) || minor < HOME_CAMERA_LIVE_MINOR || !cameraLiveRouteAllowed(route))
    return [];
  if (!row.media.includes('stream')) return [];
  return row.liveView ?? [];
}

/* Older askers ---------------------------------------------------------------------------------------------------- */

/** A camera row without what 2.40 added (`liveView`): the same object when it has none. */
export function cameraRowWithoutLive(row: CameraRow): CameraRow {
  if (!Object.hasOwn(row, 'liveView')) return row;
  const { liveView: _liveView, ...rest } = row;
  // A live-only camera gives the older app no stream it can open. Keep any snapshot grant.
  if (!rest.stream.length) return { ...rest, media: rest.media.filter((op) => op !== 'stream') };
  return rest;
}

/**
 * An answer as an asker below 2.40 hears it: `cameras`' rows without `liveView`, the same object when none has one; any
 * other answer as it is. `cameras.live` itself is `unknown_call` to such an asker (`readCall`).
 */
export function withoutCameraLive<N extends HomeCallName>(
  call: N,
  given: HomeCallOutput<N>,
): HomeCallOutput<N> {
  if (call !== 'cameras') return given;
  const list = given as HomeCallOutput<'cameras'>;
  const cameras = list.cameras.map(cameraRowWithoutLive);
  return (cameras.some((c, i) => c !== list.cameras[i]) ? { ...list, cameras } : given) as HomeCallOutput<N>;
}

/* For the apps: one view, one read at a time ---------------------------------------------------------------------- */

/**
 * Why an app's view stopped: Home's refusal to open it, Home's end of it, the person closing it (`closed`), an answer
 * that isn't the one asked for or doesn't hold together (`invalid`), a frame whose bytes don't match its SHA-256
 * (`spoiled`, the app's own finding), `CAMERA_LIVE_SKIPS_MAX` answers in a row without a frame (`timeout`), or the call
 * itself failing (`failed`).
 */
export type CameraLiveStop = CameraStreamRefusal | CameraLiveEnd | 'closed' | 'invalid' | 'spoiled';

/** A frame being joined: its first page, every page's data so far in order, and the app's clock when it began. */
export interface CameraLiveJoin {
  readonly first: CameraLivePage;
  readonly data: readonly string[];
  readonly since: number;
}

export type CameraLiveState =
  /** `open` is on its way. */
  | { readonly phase: 'opening'; readonly asked: CameraLiveOpenInput }
  | {
      readonly phase: 'open';
      readonly view: CameraLiveView;
      readonly source: CameraSourceKey;
      readonly camera: CameraKey;
      readonly quality: CameraLiveQuality;
      readonly until: string;
      /** The newest frame whose first page came; 0 before any. */
      readonly frame: number;
      /** When that frame was taken: the next must be newer. */
      readonly latest: number | null;
      readonly join: CameraLiveJoin | null;
      /** The one read in flight; send it again after a lost answer. */
      readonly asked: CameraLiveReadInput;
      /** Answers in a row without a whole frame. */
      readonly skips: number;
    }
  | { readonly phase: 'ended'; readonly why: CameraLiveStop };

/** A whole frame: its pages' data in order, to decode and check against `sha256` before it is drawn. */
export interface CameraLiveFrame {
  readonly view: CameraLiveView;
  readonly frame: number;
  readonly quality: CameraLiveQuality;
  readonly taken: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly data: readonly string[];
}

/**
 * One step: the state now, the one call to send next (never more than one in flight), and the frame that just came
 * whole, if one did. A frame is drawn only after its SHA-256 matches; else `cameraLiveStop(state, 'spoiled')`.
 */
export interface CameraLiveStep {
  readonly state: CameraLiveState;
  readonly ask: CameraLiveInput | null;
  readonly frame: CameraLiveFrame | null;
}

type Open = Extract<CameraLiveState, { phase: 'open' }>;

const readOf = (view: CameraLiveView, frame: number, page: number): CameraLiveReadInput => ({
  action: 'read',
  view,
  frame,
  page,
});

/** The view stopped: closed at the Home box when one is known and may still be open there. */
function stopped(why: CameraLiveStop, view: CameraLiveView | null): CameraLiveStep {
  return { state: { phase: 'ended', why }, ask: view ? { action: 'close', view } : null, frame: null };
}

function asking(state: Open, asked: CameraLiveReadInput): CameraLiveStep {
  return { state: { ...state, asked }, ask: asked, frame: null };
}

/** A frame dropped (stale, late or not newer): one more answer without one, then the next frame. */
function dropped(state: Open): CameraLiveStep {
  const skips = state.skips + 1;
  if (skips >= CAMERA_LIVE_SKIPS_MAX) return stopped('timeout', state.view);
  if (state.frame >= CAMERA_LIVE_FRAMES_MAX) return stopped('time', state.view);
  return asking({ ...state, join: null, skips }, readOf(state.view, state.frame + 1, 0));
}

/** Whether `page` is page `index` of the frame `first` began, as it described it; anything else spoils the frame. */
export function cameraLivePageFollows(first: CameraLivePage, page: CameraLivePage, index: number): boolean {
  return (
    page.page === index &&
    page.view === first.view &&
    page.frame === first.frame &&
    page.quality === first.quality &&
    page.taken === first.taken &&
    page.holds === first.holds &&
    page.bytes === first.bytes &&
    page.sha256 === first.sha256 &&
    page.pages === first.pages
  );
}

function pageCame(state: Open, page: CameraLivePage, now: number): CameraLiveStep {
  const { asked, view } = state;
  if (
    page.view !== view ||
    page.frame !== asked.frame ||
    page.page !== asked.page ||
    page.quality !== state.quality
  )
    return stopped('invalid', view);
  let join: CameraLiveJoin;
  let next: Open;
  if (page.page === 0) {
    next = { ...state, frame: page.frame, latest: time(page.taken), join: null };
    // The newest picture after the last one: an older or the same one again is never shown.
    if (state.latest !== null && time(page.taken) <= state.latest)
      return dropped({ ...next, latest: state.latest });
    join = { first: page, data: [page.data], since: now };
  } else {
    const held = state.join;
    if (!held || !cameraLivePageFollows(held.first, page, held.data.length)) return stopped('invalid', view);
    next = state;
    // A frame whose pages took longer than its hold is stale: dropped, never drawn.
    if (!(now - held.since <= time(held.first.holds) - time(held.first.taken))) return dropped(next);
    join = { ...held, data: [...held.data, page.data] };
  }
  const first = join.first;
  if (join.data.length < first.pages)
    return asking({ ...next, join }, readOf(view, first.frame, join.data.length));
  if (join.data.reduce((n, d) => n + base64Bytes(d), 0) !== first.bytes) return stopped('invalid', view);
  const frame: CameraLiveFrame = {
    view,
    frame: first.frame,
    quality: first.quality,
    taken: first.taken,
    bytes: first.bytes,
    sha256: first.sha256,
    data: join.data,
  };
  if (first.frame >= CAMERA_LIVE_FRAMES_MAX) return { ...stopped('time', view), frame };
  const ask = readOf(view, first.frame + 1, 0);
  return { state: { ...next, join: null, skips: 0, asked: ask }, ask, frame };
}

function skipped(state: Open, why: CameraLiveSkip): CameraLiveStep {
  // Asking the next frame is never stale: a Home box that says so is out of step with the app.
  if (why === 'stale' && state.asked.page === 0) return stopped('invalid', state.view);
  if (why === 'stale') return dropped(state);
  const skips = state.skips + 1;
  if (skips >= CAMERA_LIVE_SKIPS_MAX) return stopped('timeout', state.view);
  return asking({ ...state, skips }, state.asked);
}

/** Start a view: the state while `open` is on its way, and the `open` to send. */
export function cameraLiveBegin(open: CameraLiveOpenInput): CameraLiveStep {
  return { state: { phase: 'opening', asked: open }, ask: open, frame: null };
}

/**
 * The Home box's answer to the last `ask`, read strictly at the app's clock `now` (milliseconds, any steady clock): the
 * next step. An answer that isn't valid, isn't one the action asked may have, names another view, frame, page or
 * camera, or doesn't repeat what its frame's first page said stops the view (`invalid`) and closes it.
 */
export function cameraLiveAnswer(state: CameraLiveState, answer: unknown, now: number): CameraLiveStep {
  const parsed = CameraLiveOutput.safeParse(answer);
  const out = parsed.success ? parsed.data : null;
  if (state.phase === 'ended') {
    // A view that opened after the app stopped is closed at once.
    return { state, ask: out?.status === 'open' ? { action: 'close', view: out.view } : null, frame: null };
  }
  if (state.phase === 'opening') {
    if (!out || !cameraLiveAnswerFits('open', out)) return stopped('invalid', null);
    if (out.status === 'refused') return stopped(out.why, null);
    if (out.status !== 'open') return stopped('invalid', null);
    const { asked } = state;
    if (out.source !== asked.source || out.camera !== asked.camera || out.quality !== asked.quality)
      return stopped('invalid', out.view);
    const first = readOf(out.view, 1, 0);
    return {
      state: {
        phase: 'open',
        view: out.view,
        source: out.source,
        camera: out.camera,
        quality: out.quality,
        until: out.until,
        frame: 0,
        latest: null,
        join: null,
        asked: first,
        skips: 0,
      },
      ask: first,
      frame: null,
    };
  }
  if (!out || !cameraLiveAnswerFits('read', out)) return stopped('invalid', state.view);
  if (out.status === 'page') return pageCame(state, out, now);
  if (out.status === 'skipped') return skipped(state, out.why);
  if (out.status === 'ended') return stopped(out.why, null);
  return stopped('invalid', state.view);
}

/**
 * Stop the view: the person closed it (`closed`), its frame was spoiled (`spoiled`), or the call failed (`failed`).
 * The answer to the `close` it asks, and any other late answer, changes nothing.
 */
export function cameraLiveStop(
  state: CameraLiveState,
  why: 'closed' | 'spoiled' | 'failed' = 'closed',
): CameraLiveStep {
  if (state.phase === 'ended') return { state, ask: null, frame: null };
  return stopped(why, state.phase === 'open' ? state.view : null);
}

/* The call -------------------------------------------------------------------------------------------------------- */

/**
 * The one call, for `HOME_CALLS`: each person's own, with their stream grant, on the home network; never a linked
 * Whombat's screen or assistant. Counted as a change of devices, as opening a stream is.
 */
export const CAMERA_LIVE_CALL_SPECS = {
  'cameras.live': {
    input: CameraLiveInput,
    output: CameraLiveOutput,
    answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
    need: 'member' as HomeCallSpec['need'],
    whombatOwner: false,
    screens: false,
    agents: false,
    changes: 'devices' as HomeCallSpec['changes'],
    since: HOME_CAMERA_LIVE_MINOR,
  },
} as const satisfies Record<'cameras.live', HomeCallSpec>;
