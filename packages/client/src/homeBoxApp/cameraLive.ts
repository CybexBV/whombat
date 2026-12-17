/**
 * Live view of a camera in the apps (Home API 2.40, `docs/contracts/home-cameras.md`): where it opens, what a frame must
 * be before it is drawn, and what the app says about it. Pure and shared by the web and the phone;
 * `cameraLiveReact.ts` watches, one read at a time, with the contract's state machine.
 *
 * Live view is the Home box's own JPEG frames, in pages, in the person's app session: never an address, a URL or a
 * stream to hand to another app. A frame is drawn only once every page came, its size is within its quality's limit
 * and the one Home named, it starts as a JPEG does and its SHA-256 matches; anything else stops the view. A frame lives
 * only in memory while it shows: never in the query cache, storage, a log or history.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  CAMERA_LIVE_HOLD_SECONDS,
  CAMERA_LIVE_OPENS_PER_MINUTE,
  type CameraLiveFrame,
  type CameraLiveStop,
  cameraLiveFrameFits,
  cameraLivePageBytes,
  cameraLivePageCount,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { fromBase64 } from '../svg';
import {
  cameraSnapshotDigest,
  type HomeCameraRowView,
  type HomeCamerasAccess,
  homeCamerasWords,
} from './cameras';
import { fillWords } from './words';

export type { CameraLiveQuality, CameraLiveStop } from '@whombat/home-api/v2';
export { CAMERA_LIVE_QUALITIES, HOME_CAMERA_LIVE_MINOR } from '@whombat/home-api/v2';

/** How long a view the app opens lasts: five minutes, then the person watches again if they want to. */
export const HOME_CAMERA_LIVE_SECONDS = 300;
/** How long a frame stays on screen with no newer one: as long as Home holds a frame. After that it is old news. */
export const HOME_CAMERA_LIVE_STALE_MS = CAMERA_LIVE_HOLD_SECONDS * 1000;

/* What a frame must be ---------------------------------------------------------------------------------------- */

/** Why a whole frame was never drawn: its size isn't its own, it isn't a JPEG, or its SHA-256 doesn't match. */
export type HomeCameraLiveSpoiled = 'size' | 'not_jpeg' | 'digest';

/**
 * The frame's bytes, once every page decodes to exactly its share of the size Home named, that size is within the
 * quality's limit, the bytes start as a JPEG does and their SHA-256 matches; else why it is spoiled.
 */
export async function cameraLiveFrameCheck(
  frame: CameraLiveFrame,
  digest: (bytes: Uint8Array) => Promise<string> = cameraSnapshotDigest,
): Promise<{ readonly bytes: Uint8Array } | { readonly spoiled: HomeCameraLiveSpoiled }> {
  // Within the quality's own limit (64 KiB low, 256 KiB medium), whatever the pages say.
  if (!cameraLiveFrameFits(frame.quality, frame.bytes)) return { spoiled: 'size' };
  if (frame.data.length !== cameraLivePageCount(frame.bytes)) return { spoiled: 'size' };
  const bytes = new Uint8Array(frame.bytes);
  let at = 0;
  for (const [index, data] of frame.data.entries()) {
    const page = fromBase64(data);
    if (!page || page.length !== cameraLivePageBytes(frame.bytes, index) || at + page.length > frame.bytes)
      return { spoiled: 'size' };
    bytes.set(page, at);
    at += page.length;
  }
  if (at !== frame.bytes) return { spoiled: 'size' };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return { spoiled: 'not_jpeg' };
  if ((await digest(bytes)) !== frame.sha256) return { spoiled: 'digest' };
  return { bytes };
}

/* Why it stopped ---------------------------------------------------------------------------------------------- */

/**
 * Why a view stopped, as the app tells it: the contract's own reasons (Home's refusal or end, the person's Stop, an
 * answer that didn't fit, a spoiled frame, too many answers without a frame), or the app's: the call got no answer
 * (`lost`), the page or the app went out of sight (`hidden`), the session changed or dropped (`session`), or the
 * camera's row no longer lists live view for the person (`revoked`).
 */
export type HomeCameraLiveStopWhy = CameraLiveStop | 'lost' | 'hidden' | 'session' | 'revoked';

/** Stops after which the person's grant may have changed: the camera list is read again at once. */
export const HOME_CAMERA_LIVE_GRANT_GONE: ReadonlySet<HomeCameraLiveStopWhy> = new Set([
  'no_grant',
  'expired',
  'role_changed',
  'unknown_camera',
  'not_supported',
  'revoked',
]);

/** What a stopped view says. */
export function homeCameraLiveStopText(why: HomeCameraLiveStopWhy, o: HomeViewOptions): string {
  const w = homeCamerasWords(o.locale).live.stopped;
  return why === 'budget' ? fillWords(w.budget, { count: String(CAMERA_LIVE_OPENS_PER_MINUTE) }) : w[why];
}

/* Words ------------------------------------------------------------------------------------------------------- */

/** A picture's time in the home's clock with its seconds: frames come several a second. */
export function homeCameraLiveTime(iso: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(iso));
}

/** When a view ends, in the home's clock. */
export function homeCameraLiveUntil(until: number, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(until));
}

/**
 * The one line a camera card says about live view where it doesn't open, or null: the first row whose stream grant
 * doesn't open it here says why (off the home network, a Home box below 2.40, or a camera that sends no frames).
 */
export function homeCameraStreamNotice(
  rows: readonly Pick<HomeCameraRowView, 'stream'>[],
  access: HomeCamerasAccess,
  o: HomeViewOptions,
): { readonly why: Exclude<HomeCameraRowView['stream'], 'live' | null>; readonly text: string } | null {
  const w = homeCamerasWords(o.locale).stream;
  const row = rows.find((r) => r.stream !== null && r.stream !== 'live');
  if (!row || row.stream === null || row.stream === 'live') return null;
  const spoken = access.view === 'shown' && access.liveSpoken;
  const text =
    row.stream === 'unavailable'
      ? w.unavailable
      : row.stream === 'no_frames'
        ? w.noFrames
        : spoken
          ? w.away
          : w.older;
  return { why: row.stream, text };
}

/** What a grant of live view gives, beside its choice in the owner's form: in the app from 2.40, else after an update. */
export function homeCameraGrantStreamText(access: HomeCamerasAccess, o: HomeViewOptions): string {
  const w = homeCamerasWords(o.locale).access.streamLine;
  return access.view === 'shown' && access.liveSpoken ? w.live : w.older;
}
