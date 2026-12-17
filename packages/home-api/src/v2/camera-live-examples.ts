/**
 * Examples of Home API 2.40 in the made-up home of `cameras-examples.ts` (Willow Lane, invented): Saar, on the home
 * network, watches the front door live in low quality for five minutes. Her row lists live view's own qualities, which
 * are not her stream's. The frames are invented bytes with a JPEG's first and last markers, not pictures: the first
 * 40,000 bytes in two pages, the second 1,200 bytes in one. `examples.ts` puts these with the rest.
 */
import { SAAR_CAMERAS } from './cameras-examples.js';

const UNTIL = '2026-12-17T21:46:00+01:00';

export const CAMERA_LIVE_REFS = {
  view: 'lv_ZnJvbnQtZG9vci1saXZlMQ',
  /** A view of another app session, which Saar's session never reads. */
  otherSession: 'lv_YW5vdGhlci1zZXNzaW9uMg',
} as const;

/** What Saar sees from 2.40: the front door with live view in low and medium (her stream: low only), the gate none. */
export const SAAR_LIVE_CAMERAS = [
  { ...SAAR_CAMERAS[0], liveView: ['low', 'medium'] },
  SAAR_CAMERAS[1],
] as const;

/**
 * The invented frames: FF D8 FF, zeros, then FF D9. The first is 40,000 bytes in two pages (32,768 and 7,232), the
 * second 1,200 bytes in one.
 */
export const FRONT_DOOR_LIVE_FRAMES = [
  {
    frame: 1,
    taken: '2026-12-17T21:41:00.250+01:00',
    holds: '2026-12-17T21:41:05.250+01:00',
    bytes: 40_000,
    sha256: 'f1e280461b4283a69c5948ec824fcd17a9a2b3fd8fa08bc0af9e8ada6577ec67',
    data: [`/9j/${'AAAA'.repeat(10_921)}AAA=`, `${'AAAA'.repeat(2_410)}/9k=`],
  },
  {
    frame: 2,
    taken: '2026-12-17T21:41:00.500+01:00',
    holds: '2026-12-17T21:41:05.500+01:00',
    bytes: 1_200,
    sha256: '218e577c045e48f5dd84b4f74045279a8b4b6b2ff85f4c5225414018d3ceccdb',
    data: [`/9j/${'AAAA'.repeat(398)}AP/Z`],
  },
] as const;

const page = (frame: 0 | 1, index: number) => {
  const f = FRONT_DOOR_LIVE_FRAMES[frame];
  return {
    status: 'page',
    view: CAMERA_LIVE_REFS.view,
    frame: f.frame,
    quality: 'low',
    contentType: 'image/jpeg',
    taken: f.taken,
    holds: f.holds,
    bytes: f.bytes,
    sha256: f.sha256,
    pages: f.data.length,
    page: index,
    data: f.data[index] as string,
  } as const;
};
/** Every page of the two frames, in the order the app asks them. */
export const FRONT_DOOR_LIVE_PAGES = [page(0, 0), page(0, 1), page(1, 0)] as const;

const read = (frame: number, pageIndex: number) =>
  ({ action: 'read', view: CAMERA_LIVE_REFS.view, frame, page: pageIndex }) as const;

/**
 * Saar's view from open to close, one read at a time: the first frame in two pages, the second in one, a wait in which
 * no newer picture came, and her close.
 */
export const FRONT_DOOR_LIVE_RUN = [
  {
    input: { action: 'open', source: 'porch', camera: 'front-door', quality: 'low', seconds: 300 },
    output: {
      status: 'open',
      view: CAMERA_LIVE_REFS.view,
      source: 'porch',
      camera: 'front-door',
      quality: 'low',
      until: UNTIL,
    },
  },
  { input: read(1, 0), output: FRONT_DOOR_LIVE_PAGES[0] },
  { input: read(1, 1), output: FRONT_DOOR_LIVE_PAGES[1] },
  { input: read(2, 0), output: FRONT_DOOR_LIVE_PAGES[2] },
  { input: read(3, 0), output: { status: 'skipped', why: 'timeout' } },
  { input: { action: 'close', view: CAMERA_LIVE_REFS.view }, output: { status: 'closed' } },
] as const;

export const CAMERA_LIVE_CALL_EXAMPLES = {
  'cameras.live': FRONT_DOOR_LIVE_RUN[0],
} as const satisfies Record<'cameras.live', { input: unknown; output: unknown }>;

/** Inputs the Home box refuses before anything else (`invalid_input`). */
export const CAMERA_LIVE_REFUSED = [
  {
    call: 'cameras.live',
    input: { action: 'open', source: 'porch', camera: 'front-door', quality: 'high', seconds: 300 },
    why: 'a stream’s quality, not live view’s',
  },
  {
    call: 'cameras.live',
    input: { action: 'open', source: 'porch', camera: 'front-door', quality: 'standard', seconds: 300 },
    why: 'a snapshot’s quality, not live view’s',
  },
  {
    call: 'cameras.live',
    input: { action: 'open', source: 'porch', camera: 'front-door', quality: 'low', seconds: 9 },
    why: 'at least 10 seconds',
  },
  {
    call: 'cameras.live',
    input: { action: 'open', source: 'porch', camera: 'front-door', quality: 'low', seconds: 601 },
    why: 'at most 10 minutes',
  },
  {
    call: 'cameras.live',
    input: {
      action: 'open',
      source: 'porch',
      camera: 'front-door',
      quality: 'low',
      seconds: 300,
      url: 'rtsps://10.100.0.20:7441/Hm4qWz8RtYp2LsXc',
    },
    why: 'never an address',
  },
  {
    call: 'cameras.live',
    input: { action: 'read', view: CAMERA_LIVE_REFS.view, frame: 0, page: 0 },
    why: 'frames count from 1',
  },
  {
    call: 'cameras.live',
    input: { action: 'read', view: CAMERA_LIVE_REFS.view, frame: 1, page: 8 },
    why: 'no more pages than 256 KiB',
  },
  {
    call: 'cameras.live',
    input: { action: 'read', view: 'cs_ZnJvbnQtZG9vci1s', frame: 1, page: 0 },
    why: 'a view, not a stream session',
  },
  {
    call: 'cameras.live',
    input: { action: 'read', view: CAMERA_LIVE_REFS.view, frame: 1 },
    why: 'names the page',
  },
  { call: 'cameras.live', input: { action: 'close' }, why: 'names the view' },
  {
    call: 'cameras.live',
    input: { action: 'watch', view: CAMERA_LIVE_REFS.view },
    why: 'open, read or close only',
  },
] as const satisfies readonly { call: 'cameras.live'; input: unknown; why: string }[];
