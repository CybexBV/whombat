/**
 * Live view as a made-up Home box answers it (Home API 2.40, `cameras.live`), for the demo Home box, tests and the
 * visual harness: a camera that takes a new picture every `everyMs`, cycling through the invented drawings of
 * `fakeCameraFrames.ts`, sent as the contract says. A view belongs to the session that opened it; it ends at its time,
 * after 10 seconds without a read, when the person's stream grant no longer opens it, or when the camera drops. A read
 * of the next frame answers the newest picture taken since the last one, waiting at most 2 seconds; its pages follow
 * while the frame is held. Nothing is written or kept beyond the one frame a view holds.
 *
 * Faults (`fault`) make the camera or the link misbehave the ways the apps must survive: a camera that stops taking
 * pictures, a frame whose digest doesn't match, a page that contradicts its first, an older picture, pages that arrive
 * after their hold, a camera that drops, a busy source and a lost answer. They hold until turned off.
 */
import {
  CAMERA_LIVE_HOLD_SECONDS,
  CAMERA_LIVE_IDLE_SECONDS,
  CAMERA_LIVE_OPENS_PER_MINUTE,
  CAMERA_LIVE_PAGE_BYTES,
  CAMERA_LIVE_VIEWS_PER_SESSION,
  CAMERA_LIVE_WAIT_MS,
  type CameraLiveInput,
  type CameraLiveOutput,
  type CameraLivePage,
  type CameraLiveQuality,
  cameraLivePageCount,
  cameraLiveReadIs,
  cameraLiveRouteAnswer,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { base64 } from '../svg';
import { fakeCameraFrame } from './fakeCameraFrames';

type Camera = { readonly source: string; readonly camera: string };

/** What the person's own stream grant of a camera says now. */
export type DemoCameraLiveGrant =
  | { readonly opens: true; readonly until: number }
  | { readonly opens: false; readonly why: 'no_grant' | 'expired' | 'role_changed' };

/** What the made-up Home box knows of grants and cameras, asked again at every call. */
export interface DemoCameraLiveSource {
  grant(person: string, camera: Camera, at: number): DemoCameraLiveGrant;
  /** The camera as its source lists it now; undefined when it no longer does. */
  camera(
    camera: Camera,
  ):
    | { readonly live: boolean; readonly connected: boolean; readonly liveView: readonly CameraLiveQuality[] }
    | undefined;
}

export const DEMO_CAMERA_LIVE_FAULTS = [
  /** The camera takes no new picture: every read of the next frame waits 2 seconds and answers `timeout`. */
  'stall',
  /** Each frame's SHA-256 is another frame's. */
  'spoil',
  /** A frame's second page names another time than its first. */
  'mismatch',
  /** The next frame is a picture taken before the last one sent. */
  'older',
  /** A frame's later pages arrive after the frame's hold ended. */
  'slow',
  /** The camera drops: a read ends `not_live`, an open is refused `not_live`. */
  'disconnect',
  /** The source is busy: an open is refused `busy`. */
  'busy',
  /** The answer to the next call is lost on the way (the call fails), once. */
  'lose',
] as const;
export type DemoCameraLiveFault = (typeof DEMO_CAMERA_LIVE_FAULTS)[number];

export interface DemoCameraLiveOptions {
  now: () => number;
  source: DemoCameraLiveSource;
  /** Waits `ms` of the box's clock; a test's clock may move on at once. */
  wait?: (ms: number) => Promise<void>;
  /** How often the camera takes a picture. */
  everyMs?: number;
  /** A new view's ref (`lv_` and 22 characters). */
  ref?: () => string;
}

/** The answer was lost on the way: the app never heard it. */
export class DemoCameraLiveLost extends Error {
  constructor() {
    super('The answer to cameras.live was lost on the way');
    this.name = 'DemoCameraLiveLost';
  }
}

interface Held {
  readonly number: number;
  readonly picture: number;
  readonly quality: CameraLiveQuality;
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly taken: number;
  readonly holds: number;
}

interface View {
  readonly ref: string;
  readonly person: string;
  readonly camera: Camera;
  readonly quality: CameraLiveQuality;
  readonly until: number;
  /** When the camera took picture 0 for this view. */
  readonly start: number;
  /** The newest frame whose first page went out; 0 before any. */
  delivered: number;
  /** The picture that frame showed, so the next is newer. */
  picture: number;
  held: Held | null;
  lastRead: number;
  reading: boolean;
}

const REF_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function randomRef(): string {
  const bytes = new Uint8Array(22);
  globalThis.crypto.getRandomValues(bytes);
  return `lv_${[...bytes].map((b) => REF_CHARS[b & 63]).join('')}`;
}

const iso = (ms: number) => new Date(ms).toISOString();
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const same = (a: Camera, b: Camera) => a.source === b.source && a.camera === b.camera;

/** Live view of the made-up Home box's cameras: `answer` is `cameras.live` for one app session. */
export function createDemoCameraLive(o: DemoCameraLiveOptions) {
  const wait = o.wait ?? sleep;
  const everyMs = o.everyMs ?? 400;
  const ref = o.ref ?? randomRef;
  const sessions = new WeakMap<object, Map<string, View>>();
  const opens = new Map<string, number[]>();
  const faults = new Set<DemoCameraLiveFault>();

  const viewsOf = (session: object) => {
    let views = sessions.get(session);
    if (!views) {
      views = new Map();
      sessions.set(session, views);
    }
    return views;
  };

  /** Views that ended by themselves are forgotten: past their time or unread for too long. */
  function prune(views: Map<string, View>, at: number) {
    for (const v of views.values())
      if (at - v.lastRead > CAMERA_LIVE_IDLE_SECONDS * 1000) views.delete(v.ref);
  }

  /** Why the view can't go on now, as a read's end; null while it may. */
  function endOf(v: View, at: number): CameraLiveOutput | null {
    if (at >= v.until) return { status: 'ended', why: 'time' };
    const grant = o.source.grant(v.person, v.camera, at);
    if (!grant.opens) return { status: 'ended', why: grant.why };
    const camera = o.source.camera(v.camera);
    if (!camera?.live || !camera.connected || faults.has('disconnect'))
      return { status: 'ended', why: 'not_live' };
    return null;
  }

  function page(v: View, h: Held, index: number): CameraLivePage {
    const takenAt = iso(h.taken);
    return {
      status: 'page',
      view: v.ref,
      frame: h.number,
      quality: h.quality,
      contentType: 'image/jpeg',
      taken: index > 0 && faults.has('mismatch') ? iso(h.taken + 1) : takenAt,
      holds: iso(h.holds),
      bytes: h.bytes.length,
      sha256: h.sha256,
      pages: cameraLivePageCount(h.bytes.length),
      page: index,
      data: base64(h.bytes.subarray(index * CAMERA_LIVE_PAGE_BYTES, (index + 1) * CAMERA_LIVE_PAGE_BYTES)),
    };
  }

  /** The newest picture after the view's last one, waiting at most `CAMERA_LIVE_WAIT_MS` for it; null if none came. */
  async function nextPicture(v: View): Promise<number | null> {
    const newest = () => Math.floor((o.now() - v.start) / everyMs);
    if (faults.has('stall')) {
      await wait(CAMERA_LIVE_WAIT_MS);
      return null;
    }
    if (newest() <= v.picture) {
      const due = v.start + (v.picture + 1) * everyMs - o.now();
      if (due > CAMERA_LIVE_WAIT_MS) {
        await wait(CAMERA_LIVE_WAIT_MS);
        return null;
      }
      await wait(Math.max(0, due));
    }
    return Math.max(newest(), v.picture + 1);
  }

  function open(input: Extract<CameraLiveInput, { action: 'open' }>, session: object, person: string) {
    const at = o.now();
    const grant = o.source.grant(person, input, at);
    if (!grant.opens) return { status: 'refused', why: grant.why } as const;
    const camera = o.source.camera(input);
    if (!camera) return { status: 'refused', why: 'unknown_camera' } as const;
    if (!camera.liveView.includes(input.quality)) return { status: 'refused', why: 'not_supported' } as const;
    if (!camera.live || !camera.connected || faults.has('disconnect'))
      return { status: 'refused', why: 'not_live' } as const;
    if (faults.has('busy')) return { status: 'refused', why: 'busy' } as const;
    const views = viewsOf(session);
    prune(views, at);
    // Opening a camera the session views already ends that view first.
    for (const v of views.values()) if (same(v.camera, input)) views.delete(v.ref);
    if (views.size >= CAMERA_LIVE_VIEWS_PER_SESSION) return { status: 'refused', why: 'busy' } as const;
    const recent = (opens.get(person) ?? []).filter((t) => t > at - 60_000);
    if (recent.length >= CAMERA_LIVE_OPENS_PER_MINUTE) return { status: 'refused', why: 'budget' } as const;
    opens.set(person, [...recent, at]);
    const view: View = {
      ref: ref(),
      person,
      camera: { source: input.source, camera: input.camera },
      quality: input.quality,
      until: Math.min(at + input.seconds * 1000, grant.until),
      start: at,
      delivered: 0,
      picture: -1,
      held: null,
      lastRead: at,
      reading: false,
    };
    views.set(view.ref, view);
    return {
      status: 'open',
      view: view.ref,
      source: input.source,
      camera: input.camera,
      quality: input.quality,
      until: iso(view.until),
    } as const;
  }

  async function read(
    input: Extract<CameraLiveInput, { action: 'read' }>,
    session: object,
  ): Promise<CameraLiveOutput> {
    const views = viewsOf(session);
    prune(views, o.now());
    const v = views.get(input.view);
    if (!v) return { status: 'ended', why: 'unknown_view' };
    if (v.reading) return { status: 'skipped', why: 'busy' };
    v.lastRead = o.now();
    const ended = endOf(v, o.now());
    if (ended) {
      views.delete(v.ref);
      return ended;
    }
    const is = cameraLiveReadIs(v.delivered, input);
    if (is === 'held') {
      const h = v.held;
      if (!h || h.number !== input.frame || input.page >= cameraLivePageCount(h.bytes.length)) {
        return { status: 'skipped', why: 'stale' };
      }
      if (faults.has('slow') && input.page > 0) {
        v.reading = true;
        await wait(CAMERA_LIVE_HOLD_SECONDS * 1000 + 250);
        v.reading = false;
        return page(v, h, input.page);
      }
      if (o.now() > h.holds) {
        v.held = null;
        return { status: 'skipped', why: 'stale' };
      }
      return page(v, h, input.page);
    }
    if (is === 'stale') return { status: 'skipped', why: 'stale' };
    // The next frame: whatever was held goes.
    v.held = null;
    v.reading = true;
    let picture: number | null;
    try {
      picture = await nextPicture(v);
    } finally {
      v.reading = false;
    }
    // The view may have ended or been closed while the camera was waited for.
    if (views.get(v.ref) !== v) return { status: 'ended', why: 'unknown_view' };
    const after = endOf(v, o.now());
    if (after) {
      views.delete(v.ref);
      return after;
    }
    v.lastRead = o.now();
    if (picture === null) return { status: 'skipped', why: 'timeout' };
    const older = faults.has('older') && v.picture >= 0;
    const shown = older ? v.picture : picture;
    const taken = older ? v.start + Math.max(0, v.picture - 1) * everyMs : v.start + picture * everyMs;
    const frame = fakeCameraFrame(Math.floor(shown / 3), v.quality);
    const sha256 = faults.has('spoil')
      ? fakeCameraFrame(Math.floor(shown / 3) + 1, v.quality).sha256
      : frame.sha256;
    const held: Held = {
      number: input.frame,
      picture: shown,
      quality: v.quality,
      bytes: frame.bytes,
      sha256,
      taken,
      holds: taken + CAMERA_LIVE_HOLD_SECONDS * 1000,
    };
    v.delivered = input.frame;
    if (!older) v.picture = picture;
    v.held = held;
    return page(v, held, 0);
  }

  return {
    /** `cameras.live` in one app session, by the person and the route of that session. */
    async answer(
      input: CameraLiveInput,
      session: object,
      person: string,
      route: HomeRoute,
    ): Promise<CameraLiveOutput> {
      if (faults.delete('lose')) throw new DemoCameraLiveLost();
      const byRoute = cameraLiveRouteAnswer(input.action, route);
      if (byRoute) return byRoute;
      if (input.action === 'open') return open(input, session, person);
      if (input.action === 'close') {
        viewsOf(session).delete(input.view);
        return { status: 'closed' };
      }
      return read(input, session);
    },
    /** Turns a fault on or off. */
    fault(kind: DemoCameraLiveFault, on = true) {
      if (on) faults.add(kind);
      else faults.delete(kind);
    },
    /** Every view of the session ends: it closed. */
    end(session: object) {
      sessions.delete(session);
    },
    /** How many views the session has open now (for tests). */
    open(session: object): number {
      const views = sessions.get(session);
      if (!views) return 0;
      prune(views, o.now());
      return views.size;
    },
  };
}
export type DemoCameraLive = ReturnType<typeof createDemoCameraLive>;
