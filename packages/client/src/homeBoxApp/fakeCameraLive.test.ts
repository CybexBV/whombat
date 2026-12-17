/**
 * The made-up Home box's live view (Home API 2.41) keeps to the contract, driven by the apps' own state machine: whole,
 * different JPEG frames in 32 KiB pages within each quality's size, each matching its SHA-256; a view only for its own
 * session, on the home network, with the person's own stream grant; its time, its idle end, a frame's hold, one read at
 * a time, the budget and four views a session. Each fault ends as the apps must take it. Every picture is invented.
 */
import {
  CAMERA_LIVE_FRAME_MAX_BYTES,
  CAMERA_LIVE_SKIPS_MAX,
  type CameraLiveFrame,
  type CameraLiveInput,
  CameraLiveOutput,
  type CameraLiveQuality,
  type CameraLiveStep,
  cameraLiveAnswer,
  cameraLiveBegin,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { cameraLiveFrameCheck } from './cameraLive';
import { FAKE_CAMERA_FRAME_COUNT, fakeCameraFrame } from './fakeCameraFrames';
import { createDemoCameraLive, type DemoCameraLiveFault, type DemoCameraLiveGrant } from './fakeCameraLive';

const DOOR = { source: 'porch', camera: 'front-door' } as const;
const PERSON = 'hp_saarwillowlaneaa';

/** A made-up Home box whose clock moves on only when it waits, so a test never sleeps. */
function rig() {
  let t = Date.UTC(2032, 3, 7, 18, 0, 0);
  let grant: DemoCameraLiveGrant = { opens: true, until: t + 86_400_000 };
  const camera = { live: true, connected: true, liveView: ['low', 'medium'] as CameraLiveQuality[] };
  const live = createDemoCameraLive({
    now: () => t,
    wait: async (ms) => {
      t += ms;
    },
    source: {
      grant: (person) => (person === PERSON ? grant : { opens: false, why: 'no_grant' }),
      camera: (c) => (c.source === 'porch' ? camera : undefined),
    },
  });
  const session = {};
  const ask = (input: CameraLiveInput, on: object = session, route: HomeRoute = 'home_network') =>
    live.answer(input, on, PERSON, route).then((out) => CameraLiveOutput.parse(out));
  return {
    live,
    session,
    ask,
    camera,
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
    setGrant: (next: DemoCameraLiveGrant) => {
      grant = next;
    },
  };
}
type Rig = ReturnType<typeof rig>;

/** Watches with the apps' state machine until `frames` came whole or it stopped; every frame and the last step. */
async function watch(r: Rig, quality: CameraLiveQuality, frames: number, steps = 200) {
  let step: CameraLiveStep = cameraLiveBegin({ action: 'open', ...DOOR, quality, seconds: 600 });
  const got: CameraLiveFrame[] = [];
  for (let i = 0; i < steps && step.ask && got.length < frames; i++) {
    if (step.state.phase === 'ended') break;
    const out = await r.ask(step.ask);
    step = cameraLiveAnswer(step.state, out, r.now());
    if (step.frame) got.push(step.frame);
  }
  return { frames: got, step };
}

/** A JPEG's markers walked from start to end: its frame's size, and every segment whole up to the end marker. */
function jpegShape(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  if (bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
  let at = 2;
  let size: { width: number; height: number } | null = null;
  const seen = new Set<number>();
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] as number;
    const length = ((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    seen.add(marker);
    if (marker === 0xc0)
      size = {
        height: ((bytes[at + 5] as number) << 8) | (bytes[at + 6] as number),
        width: ((bytes[at + 7] as number) << 8) | (bytes[at + 8] as number),
      };
    // After the start of scan comes the picture itself, up to the end marker.
    if (marker === 0xda) return seen.has(0xdb) && seen.has(0xc4) ? size : null;
    at += 2 + length;
  }
  return null;
}

describe('the made-up camera’s pictures', () => {
  it('are whole, different JPEGs of the drawn size at each quality, padded into pages within its limit', () => {
    for (const quality of ['low', 'medium'] as const) {
      const digests = new Set<string>();
      for (let i = 0; i < FAKE_CAMERA_FRAME_COUNT; i++) {
        const f = fakeCameraFrame(i, quality);
        expect(jpegShape(f.bytes), `${quality} ${i}`).toEqual({ width: 192, height: 144 });
        expect(f.bytes.length).toBeLessThanOrEqual(CAMERA_LIVE_FRAME_MAX_BYTES[quality]);
        digests.add(f.sha256);
      }
      expect(digests.size).toBe(FAKE_CAMERA_FRAME_COUNT);
    }
    // Medium is never smaller than low, and both come round again.
    expect(fakeCameraFrame(1, 'medium').bytes.length).toBeGreaterThan(fakeCameraFrame(1, 'low').bytes.length);
    expect(fakeCameraFrame(FAKE_CAMERA_FRAME_COUNT + 2, 'low')).toBe(fakeCameraFrame(2, 'low'));
  });
});

describe('live view of the made-up Home box', () => {
  it('sends newer and newer whole frames in pages, each matching its SHA-256, in one page or several', async () => {
    for (const quality of ['low', 'medium'] as const) {
      const r = rig();
      const { frames, step } = await watch(r, quality, 15);
      expect(step.state.phase).toBe('open');
      expect(frames).toHaveLength(15);
      const pages = new Set(frames.map((f) => f.data.length));
      const digests = new Set(frames.map((f) => f.sha256));
      expect(digests.size).toBe(FAKE_CAMERA_FRAME_COUNT);
      if (quality === 'low') expect([...pages].sort()).toEqual([1, 2]);
      else expect(Math.min(...pages)).toBeGreaterThanOrEqual(3);
      const taken = frames.map((f) => Date.parse(f.taken));
      expect(taken.every((at, i) => i === 0 || at > (taken[i - 1] as number))).toBe(true);
      for (const f of frames) expect('bytes' in (await cameraLiveFrameCheck(f))).toBe(true);
    }
  });

  it('answers only its own session, only on the home network, and says nothing of a view to another', async () => {
    const r = rig();
    const opened = await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 });
    if (opened.status !== 'open') throw new Error(opened.status);
    expect(opened).not.toHaveProperty('url');
    const read = { action: 'read', view: opened.view, frame: 1, page: 0 } as const;
    expect(await r.ask(read, {})).toEqual({ status: 'ended', why: 'unknown_view' });
    expect(await r.ask(read, r.session, 'whombat')).toEqual({ status: 'ended', why: 'route' });
    expect(await r.ask(read, r.session, 'own_link')).toEqual({ status: 'ended', why: 'route' });
    for (const route of ['whombat', 'own_link'] as const)
      expect(await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 }, r.session, route)).toEqual(
        {
          status: 'refused',
          why: 'route',
        },
      );
    // Another session's close leaves the view alone; its own ends it.
    expect(await r.ask({ action: 'close', view: opened.view }, {})).toEqual({ status: 'closed' });
    expect((await r.ask(read)).status).toBe('page');
    expect(await r.ask({ action: 'close', view: opened.view })).toEqual({ status: 'closed' });
    expect(await r.ask({ ...read, frame: 2 })).toEqual({ status: 'ended', why: 'unknown_view' });
    r.live.end(r.session);
    expect(r.live.open(r.session)).toBe(0);
  });

  it('opens only with the person’s own stream grant, and ends the view when it is revoked, ends or the role changes', async () => {
    const r = rig();
    const open = { action: 'open', ...DOOR, quality: 'low', seconds: 60 } as const;
    for (const why of ['no_grant', 'expired', 'role_changed'] as const) {
      r.setGrant({ opens: false, why });
      expect(await r.ask(open)).toEqual({ status: 'refused', why });
    }
    for (const why of ['no_grant', 'expired', 'role_changed'] as const) {
      r.setGrant({ opens: true, until: r.now() + 30_000 });
      const opened = await r.ask(open);
      if (opened.status !== 'open') throw new Error(opened.status);
      // A view never outlasts its grant.
      expect(Date.parse(opened.until)).toBe(r.now() + 30_000);
      expect((await r.ask({ action: 'read', view: opened.view, frame: 1, page: 0 })).status).toBe('page');
      r.setGrant({ opens: false, why });
      expect(await r.ask({ action: 'read', view: opened.view, frame: 2, page: 0 })).toEqual({
        status: 'ended',
        why,
      });
    }
    expect(await r.ask({ ...open, quality: 'medium', camera: 'gate' })).toMatchObject({ status: 'refused' });
    r.setGrant({ opens: true, until: r.now() + 30_000 });
    expect(await r.ask({ ...open, source: 'garden' })).toEqual({ status: 'refused', why: 'unknown_camera' });
    r.camera.liveView = ['low'];
    expect(await r.ask({ ...open, quality: 'medium' })).toEqual({ status: 'refused', why: 'not_supported' });
  });

  it('ends at its time and after ten seconds unread, holds a frame five seconds and reads one at a time', async () => {
    const r = rig();
    const opened = await r.ask({ action: 'open', ...DOOR, quality: 'medium', seconds: 10 });
    if (opened.status !== 'open') throw new Error(opened.status);
    const view = opened.view;
    const first = await r.ask({ action: 'read', view, frame: 1, page: 0 });
    expect(first).toMatchObject({ status: 'page', frame: 1, page: 0 });
    if (first.status !== 'page') throw new Error(first.status);
    expect(first.pages).toBeGreaterThan(2);
    // A page lost on the way may be asked again while the frame is held, and not after.
    expect(await r.ask({ action: 'read', view, frame: 1, page: 1 })).toMatchObject({
      status: 'page',
      page: 1,
    });
    expect(await r.ask({ action: 'read', view, frame: 1, page: 1 })).toMatchObject({
      status: 'page',
      page: 1,
    });
    expect(await r.ask({ action: 'read', view, frame: 3, page: 0 })).toEqual({
      status: 'skipped',
      why: 'stale',
    });
    r.advance(5_001);
    expect(await r.ask({ action: 'read', view, frame: 1, page: 2 })).toEqual({
      status: 'skipped',
      why: 'stale',
    });
    r.advance(5_000);
    expect(await r.ask({ action: 'read', view, frame: 2, page: 0 })).toEqual({
      status: 'ended',
      why: 'time',
    });

    const again = await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 });
    if (again.status !== 'open') throw new Error(again.status);
    r.advance(10_001);
    expect(r.live.open(r.session)).toBe(0);
    expect(await r.ask({ action: 'read', view: again.view, frame: 1, page: 0 })).toEqual({
      status: 'ended',
      why: 'unknown_view',
    });
  });

  it('answers a second read of a view busy while the first still waits for a picture', async () => {
    let release: () => void = () => undefined;
    let t = Date.UTC(2032, 3, 7);
    const live = createDemoCameraLive({
      now: () => t,
      wait: (ms) =>
        new Promise<void>((done) => {
          release = () => {
            t += ms;
            done();
          };
        }),
      source: {
        grant: () => ({ opens: true, until: t + 86_400_000 }),
        camera: () => ({ live: true, connected: true, liveView: ['low'] }),
      },
    });
    const session = {};
    const opened = await live.answer(
      { action: 'open', ...DOOR, quality: 'low', seconds: 60 },
      session,
      PERSON,
      'home_network',
    );
    if (opened.status !== 'open') throw new Error(opened.status);
    const read = (frame: number) =>
      live.answer({ action: 'read', view: opened.view, frame, page: 0 }, session, PERSON, 'home_network');
    expect((await read(1)).status).toBe('page');
    const waiting = read(2);
    expect(await read(2)).toEqual({ status: 'skipped', why: 'busy' });
    release();
    expect((await waiting).status).toBe('page');
  });

  it('keeps to six opens a minute and four views a session, one per camera', async () => {
    const r = rig();
    const views: string[] = [];
    for (const camera of ['front-door', 'side', 'back', 'drive']) {
      const opened = await r.ask({ action: 'open', source: 'porch', camera, quality: 'low', seconds: 60 });
      if (opened.status !== 'open') throw new Error(opened.status);
      views.push(opened.view);
    }
    expect(
      await r.ask({ action: 'open', source: 'porch', camera: 'shed', quality: 'low', seconds: 60 }),
    ).toEqual({
      status: 'refused',
      why: 'busy',
    });
    // Only an accepted replacement ends the earlier view.
    const again = await r.ask({ action: 'open', ...DOOR, quality: 'medium', seconds: 60 });
    expect(again.status).toBe('open');
    expect(await r.ask({ action: 'read', view: views[0] as string, frame: 1, page: 0 })).toEqual({
      status: 'ended',
      why: 'unknown_view',
    });
    const active = await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 });
    if (active.status !== 'open') throw new Error(active.status);
    expect(await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 })).toEqual({
      status: 'refused',
      why: 'budget',
    });
    expect(await r.ask({ action: 'read', view: active.view, frame: 1, page: 0 })).toMatchObject({
      status: 'page',
    });
    r.advance(60_001);
    expect(await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 })).toMatchObject({
      status: 'open',
    });
  });
});

describe('faults the apps must survive', () => {
  async function withFault(fault: DemoCameraLiveFault, quality: CameraLiveQuality = 'medium') {
    const r = rig();
    r.live.fault(fault);
    return { r, ...(await watch(r, quality, 3)) };
  }

  it('a camera that stops taking pictures stops the view after a few answers without one', async () => {
    const { step, frames } = await withFault('stall');
    expect(frames).toEqual([]);
    expect(step.state).toEqual({ phase: 'ended', why: 'timeout' });
    expect(step.ask).toMatchObject({ action: 'close' });
  });

  it('a frame whose SHA-256 is another’s never passes the check', async () => {
    const { frames } = await withFault('spoil');
    expect(frames.length).toBeGreaterThan(0);
    for (const f of frames) expect(await cameraLiveFrameCheck(f)).toEqual({ spoiled: 'digest' });
  });

  it('a page that contradicts its first stops the view as invalid', async () => {
    const { step, frames } = await withFault('mismatch');
    expect(frames).toEqual([]);
    expect(step.state).toEqual({ phase: 'ended', why: 'invalid' });
  });

  it('an older picture is never shown: it is dropped and the next one asked', async () => {
    const r = rig();
    const first = await watch(r, 'low', 1);
    expect(first.frames).toHaveLength(1);
    r.live.fault('older');
    let step = first.step;
    const after: CameraLiveFrame[] = [];
    for (let i = 0; i < 20 && step.ask && step.state.phase === 'open'; i++) {
      step = cameraLiveAnswer(step.state, await r.ask(step.ask), r.now());
      if (step.frame) after.push(step.frame);
    }
    expect(after).toEqual([]);
    expect(step.state).toEqual({ phase: 'ended', why: 'timeout' });
  });

  it('pages that come after their hold are dropped, never drawn', async () => {
    const { frames, step } = await withFault('slow');
    expect(frames).toEqual([]);
    expect(step.state).toEqual({ phase: 'ended', why: 'timeout' });
    expect(CAMERA_LIVE_SKIPS_MAX).toBe(5);
  });

  it('a camera that drops ends the view, a busy source refuses it, and a lost answer fails the call once', async () => {
    const r = rig();
    const opened = await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 });
    if (opened.status !== 'open') throw new Error(opened.status);
    r.live.fault('disconnect');
    expect(await r.ask({ action: 'read', view: opened.view, frame: 1, page: 0 })).toEqual({
      status: 'ended',
      why: 'not_live',
    });
    expect(await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 })).toEqual({
      status: 'refused',
      why: 'not_live',
    });
    r.live.fault('disconnect', false);
    r.live.fault('busy');
    expect(await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 })).toEqual({
      status: 'refused',
      why: 'busy',
    });
    r.live.fault('busy', false);
    r.live.fault('lose');
    await expect(r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 })).rejects.toThrow(/lost/);
    expect((await r.ask({ action: 'open', ...DOOR, quality: 'low', seconds: 60 })).status).toBe('open');
  });
});
