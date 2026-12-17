import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HOME_LINK_FRAME_MAX_BYTES, HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../src/sizes.js';
import {
  CAMERA_CALL_EXAMPLES,
  CAMERA_LIVE_CALL_EXAMPLES,
  CAMERA_LIVE_REFS,
  CAMERA_LIVE_REFUSED,
  CAMERA_STREAM_URL,
  FRONT_DOOR_LIVE_FRAMES,
  FRONT_DOOR_LIVE_PAGES,
  FRONT_DOOR_LIVE_RUN,
  SAAR_CAMERAS,
  SAAR_LIVE_CAMERAS,
} from '../src/v2/examples.js';
import {
  AppFrame,
  answerForMinor,
  askerRefusal,
  CAMERA_LIVE_ENDS,
  CAMERA_LIVE_FRAME_MAX_BYTES,
  CAMERA_LIVE_HOLD_SECONDS,
  CAMERA_LIVE_PAGE_BYTES,
  CAMERA_LIVE_PAGES_MAX,
  CAMERA_LIVE_SKIPS_MAX,
  CAMERA_STREAM_REFUSALS,
  CameraAccessOutput,
  CameraLiveInput,
  CameraLiveOutput,
  CameraLivePage,
  type CameraLiveState,
  type CameraLiveStep,
  CameraRow,
  CamerasOutput,
  cameraLiveAnswer,
  cameraLiveAnswerFits,
  cameraLiveBegin,
  cameraLiveEnd,
  cameraLiveFrameFits,
  cameraLivePageBytes,
  cameraLivePageCount,
  cameraLiveQualities,
  cameraLiveReadIs,
  cameraLiveRouteAllowed,
  cameraLiveRouteAnswer,
  cameraLiveStop,
  cameraRowWithoutLive,
  camerasAnswerFor,
  HOME_API,
  HOME_CALLS,
  HOME_CAMERA_LIVE_MINOR,
  HOME_CAMERAS_MINOR,
  type HomeAsker,
  readCall,
  withoutCameraLive,
} from '../src/v2/index.js';

const person = (role: 'owner' | 'admin' | 'member'): HomeAsker => ({ who: 'person', role });
const screen: HomeAsker = { who: 'screen', jobs: ['screens'] };
const agent: HomeAsker = { who: 'agent', role: 'owner', jobs: ['agents', 'screens'] };
const ROUTES = ['home_network', 'own_link', 'whombat'] as const;
const VIEW = CAMERA_LIVE_REFS.view;
const [OPEN, , , , , CLOSE] = FRONT_DOOR_LIVE_RUN;
const [P1A, P1B, P2] = FRONT_DOOR_LIVE_PAGES;
const T0 = 1_000_000;

/** A frame of `bytes` invented bytes with a JPEG's markers, in its pages as the Home box sends them. */
function framePages(bytes: number, frame: number, over: Partial<CameraLivePage> = {}): CameraLivePage[] {
  const image = Buffer.alloc(bytes, 7);
  image[0] = 0xff;
  image[1] = 0xd8;
  image[bytes - 2] = 0xff;
  image[bytes - 1] = 0xd9;
  const sha256 = createHash('sha256').update(image).digest('hex');
  const pages = cameraLivePageCount(bytes);
  return Array.from({ length: pages }, (_, page) =>
    CameraLivePage.parse({
      ...P1A,
      frame,
      bytes,
      sha256,
      pages,
      page,
      data: image
        .subarray(page * CAMERA_LIVE_PAGE_BYTES, (page + 1) * CAMERA_LIVE_PAGE_BYTES)
        .toString('base64'),
      ...over,
    }),
  );
}

/** The bytes of a whole frame, as the app joins them, and whether they match its SHA-256. */
function checked(frame: {
  readonly data: readonly string[];
  readonly bytes: number;
  readonly sha256: string;
}) {
  const image = Buffer.concat(frame.data.map((d) => Buffer.from(d, 'base64')));
  return image.length === frame.bytes && createHash('sha256').update(image).digest('hex') === frame.sha256;
}

/** The machine fed `answers` in turn, each at its own clock; the steps it took. */
function run(answers: readonly { output: unknown; at?: number }[], from = cameraLiveBegin(OPEN.input)) {
  const steps: CameraLiveStep[] = [from];
  let state: CameraLiveState = from.state;
  for (const { output, at } of answers) {
    const step = cameraLiveAnswer(state, output, at ?? T0);
    steps.push(step);
    state = step.state;
  }
  return steps;
}

/** The machine after the view opened, with frame 1 asked. */
function opened(): CameraLiveStep {
  return run([{ output: OPEN.output }])[1] as CameraLiveStep;
}

const last = (steps: readonly CameraLiveStep[]) => steps.at(-1) as CameraLiveStep;
const closeAsked = { action: 'close', view: VIEW };

describe('Home API 2.40: live view', () => {
  it('is minor 40, and below it the call is unknown and rows carry no live view', () => {
    expect(HOME_CAMERA_LIVE_MINOR).toBe(40);
    expect(HOME_CAMERA_LIVE_MINOR).toBeGreaterThan(HOME_CAMERAS_MINOR);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_CAMERA_LIVE_MINOR);
    expect(HOME_CALLS['cameras.live'].since).toBe(HOME_CAMERA_LIVE_MINOR);
    const { input } = CAMERA_LIVE_CALL_EXAMPLES['cameras.live'];
    expect(readCall('home_box', 'cameras.live', input, 39, HOME_API.minor)).toEqual({
      ok: false,
      error: { code: 'unknown_call', call: 'cameras.live' },
    });
    expect(readCall('home_box', 'cameras.live', input, HOME_API.minor, 39).ok).toBe(false);
    expect(readCall('home_box', 'cameras.live', input, 40, 40).ok).toBe(true);
    expect(readCall('whombat', 'cameras.live', input, 40, 40).ok).toBe(false);
    for (const { input: step } of FRONT_DOOR_LIVE_RUN)
      expect(readCall('home_box', 'cameras.live', step, 40, 40).ok, step.action).toBe(true);
  });

  it('is each person’s own, never a screen’s or an assistant’s', () => {
    for (const role of ['owner', 'admin', 'member'] as const)
      expect(askerRefusal('cameras.live', person(role)), role).toBeNull();
    expect(askerRefusal('cameras.live', screen)).toEqual({ code: 'not_allowed', need: 'member' });
    expect(askerRefusal('cameras.live', agent)).toEqual({ code: 'not_allowed', need: 'member' });
    const spec = HOME_CALLS['cameras.live'];
    expect([spec.screens, spec.agents, spec.whombatOwner, spec.answeredBy]).toEqual([
      false,
      false,
      false,
      'home_box',
    ]);
  });

  it('opens and reads on the home network only, and closes by any route', () => {
    expect(cameraLiveRouteAllowed('home_network')).toBe(true);
    for (const action of ['open', 'read', 'close'] as const)
      expect(cameraLiveRouteAnswer(action, 'home_network'), action).toBeNull();
    for (const route of ['own_link', 'whombat'] as const) {
      expect(cameraLiveRouteAllowed(route)).toBe(false);
      expect(cameraLiveRouteAnswer('open', route)).toEqual({ status: 'refused', why: 'route' });
      expect(cameraLiveRouteAnswer('read', route)).toEqual({ status: 'ended', why: 'route' });
      expect(cameraLiveRouteAnswer('close', route)).toEqual({ status: 'closed' });
    }
    for (const action of ['open', 'read', 'close'] as const)
      for (const route of ROUTES) {
        const answer = cameraLiveRouteAnswer(action, route);
        if (answer) expect(cameraLiveAnswerFits(action, CameraLiveOutput.parse(answer)), action).toBe(true);
      }
  });

  it('lists live view on a row only with a stream grant, and never infers it from a stream or a snapshot', () => {
    const [front, gate] = SAAR_LIVE_CAMERAS;
    expect(CameraRow.safeParse(front).success).toBe(true);
    expect(CameraRow.safeParse(gate).success).toBe(true);
    expect(CameraRow.safeParse({ ...gate, liveView: ['low'] }).success).toBe(false);
    expect(CameraRow.safeParse({ ...front, media: ['snapshot'], stream: [] }).success).toBe(false);
    for (const liveView of [[], ['low', 'low'], ['high'], ['standard'], 'low'])
      expect(CameraRow.safeParse({ ...front, liveView }).success, JSON.stringify(liveView)).toBe(false);
    expect(CamerasOutput.safeParse({ cameras: SAAR_LIVE_CAMERAS, next: null }).success).toBe(true);
    // What the app offers is the row's own list, on the home network, from 2.40.
    const row = CameraRow.parse(front);
    expect(cameraLiveQualities(40, 'home_network', row)).toEqual(['low', 'medium']);
    expect(cameraLiveQualities(39, 'home_network', row)).toEqual([]);
    expect(cameraLiveQualities(40, 'own_link', row)).toEqual([]);
    expect(cameraLiveQualities(40, 'whombat', row)).toEqual([]);
    // A stream (RTSPS) and snapshots alone open no live view.
    const streamOnly = CameraRow.parse({
      ...SAAR_CAMERAS[0],
      stream: ['low', 'medium', 'high'],
      snapshot: ['standard', 'high'],
    });
    expect(streamOnly.liveView).toBeUndefined();
    expect(cameraLiveQualities(40, 'home_network', streamOnly)).toEqual([]);
    expect(cameraLiveQualities(40, 'home_network', { media: [], liveView: ['low'] })).toEqual([]);
    expect(cameraLiveQualities(Number.NaN, 'home_network', row)).toEqual([]);
  });

  it('offers live pictures without a stream URL, with no dangling grant on older apps', () => {
    const row = CameraRow.parse({
      ...SAAR_LIVE_CAMERAS[0],
      media: ['stream'],
      snapshot: [],
      stream: [],
      liveView: ['low'],
    });
    expect(cameraLiveQualities(HOME_CAMERA_LIVE_MINOR, 'home_network', row)).toEqual(['low']);
    const old = cameraRowWithoutLive(row);
    expect(old).toMatchObject({ media: [], stream: [] });
    expect(old).not.toHaveProperty('liveView');
    expect(CameraRow.safeParse(old).success).toBe(true);
    expect(CameraRow.safeParse({ ...old, media: ['stream'] }).success).toBe(false);
    expect(CameraRow.safeParse({ ...row, media: [] }).success).toBe(false);
    const both = CameraRow.parse({ ...row, media: ['snapshot', 'stream'], snapshot: ['standard'] });
    expect(cameraRowWithoutLive(both)).toMatchObject({ media: ['snapshot'], snapshot: ['standard'] });
  });

  it('keeps live view off a shared screen and away from an assistant', () => {
    const answer = CamerasOutput.parse({ cameras: SAAR_LIVE_CAMERAS, next: null });
    expect(camerasAnswerFor(person('member'), answer)).toBe(answer);
    expect(camerasAnswerFor(agent, answer)).toEqual({ cameras: [], next: null });
    const shown = camerasAnswerFor(screen, answer);
    expect(CamerasOutput.safeParse(shown).success).toBe(true);
    const keys231 = Object.keys(CameraRow.parse(SAAR_CAMERAS[1])).sort();
    for (const row of shown.cameras) {
      expect(Object.hasOwn(row, 'liveView')).toBe(false);
      expect(Object.keys(row).sort()).toEqual(keys231);
      expect([row.media, row.snapshot, row.stream]).toEqual([[], [], []]);
    }
    const text = JSON.stringify(shown);
    for (const secret of ['liveView', 'medium', VIEW, 'rtsps']) expect(text, secret).not.toContain(secret);
  });

  it('tells an asker below 2.40 nothing of live view, and leaves other answers alone', () => {
    const answer = CamerasOutput.parse({ cameras: SAAR_LIVE_CAMERAS, next: 'p2' });
    for (const minor of [HOME_CAMERAS_MINOR, 37, 39]) {
      const older = answerForMinor('cameras', answer, minor);
      expect(
        older.cameras.some((c) => Object.hasOwn(c, 'liveView')),
        String(minor),
      ).toBe(false);
      expect(older.next).toBe('p2');
      expect(older.cameras.map((c) => c.camera)).toEqual(['front-door', 'gate']);
      expect(CamerasOutput.safeParse(older).success).toBe(true);
    }
    expect(answerForMinor('cameras', answer, 40)).toEqual(answer);
    const stripped = withoutCameraLive('cameras', answer);
    expect(stripped.cameras[0]).toEqual(CameraRow.parse(SAAR_CAMERAS[0]));
    expect(stripped.cameras[1]).toBe(answer.cameras[1]);
    const without = CamerasOutput.parse(CAMERA_CALL_EXAMPLES.cameras.output);
    expect(withoutCameraLive('cameras', without)).toBe(without);
    const row = CameraRow.parse(SAAR_CAMERAS[1]);
    expect(cameraRowWithoutLive(row)).toBe(row);
    const access = CameraAccessOutput.parse(CAMERA_CALL_EXAMPLES['cameras.access'].output);
    expect(withoutCameraLive('cameras.access', access)).toBe(access);
  });

  it('opens with no address: a view of the session, what it shows and when it ends', () => {
    const { output } = CAMERA_LIVE_CALL_EXAMPLES['cameras.live'];
    expect(CameraLiveOutput.safeParse(output).success).toBe(true);
    for (const extra of [
      { url: CAMERA_STREAM_URL },
      { path: '/live/front-door.mjpeg' },
      { session: 'cs_ZnJvbnQtZG9vci1s' },
      { grant: 'cg_saarfrontdooraaa' },
    ])
      expect(CameraLiveOutput.safeParse({ ...output, ...extra }).success, Object.keys(extra)[0]).toBe(false);
    expect(CameraLiveOutput.safeParse({ ...output, view: 'lv_short' }).success).toBe(false);
    expect(CameraLiveOutput.safeParse({ ...output, quality: 'high' }).success).toBe(false);
    for (const why of CAMERA_STREAM_REFUSALS)
      expect(CameraLiveOutput.safeParse({ status: 'refused', why }).success, why).toBe(true);
    expect(CameraLiveOutput.safeParse({ status: 'refused', why: 'unknown_snapshot' }).success).toBe(false);
    for (const why of CAMERA_LIVE_ENDS)
      expect(CameraLiveOutput.safeParse({ status: 'ended', why }).success, why).toBe(true);
    expect(CameraLiveOutput.safeParse({ status: 'ended', why: 'budget' }).success).toBe(false);
    expect(CameraLiveOutput.safeParse({ status: 'skipped', why: 'expired' }).success).toBe(false);
    // Closing answers the same whether the view was the session's, another's or long gone.
    expect(CameraLiveOutput.safeParse(CLOSE.output).success).toBe(true);
    expect(CameraLiveOutput.safeParse({ status: 'closed', was: 'open' }).success).toBe(false);
    const json = JSON.stringify([FRONT_DOOR_LIVE_RUN, CAMERA_LIVE_CALL_EXAMPLES]);
    for (const word of ['rtsps', 'http', 'url', 'token', 'secret', '10.100.'])
      expect(json, word).not.toContain(word);
  });

  it('answers each action only with its own answers', () => {
    for (const { input, output } of FRONT_DOOR_LIVE_RUN) {
      const action = CameraLiveInput.parse(input).action;
      const out = CameraLiveOutput.parse(output);
      expect(cameraLiveAnswerFits(action, out), `${action} ${out.status}`).toBe(true);
      for (const other of (['open', 'read', 'close'] as const).filter((a) => a !== action))
        expect(cameraLiveAnswerFits(other, out), `${other} ${out.status}`).toBe(false);
    }
  });

  it('sends a frame in exact pages that join to its bytes and digest', () => {
    for (const [index, f] of FRONT_DOOR_LIVE_FRAMES.entries()) {
      expect(checked(f), String(index)).toBe(true);
      const image = Buffer.concat(f.data.map((d) => Buffer.from(d, 'base64')));
      expect([image[0], image[1], image.at(-2), image.at(-1)]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    }
    for (const p of FRONT_DOOR_LIVE_PAGES) expect(CameraLivePage.safeParse(p).success).toBe(true);
    expect(cameraLivePageCount(40_000)).toBe(2);
    expect([
      cameraLivePageBytes(40_000, 0),
      cameraLivePageBytes(40_000, 1),
      cameraLivePageBytes(40_000, 2),
    ]).toEqual([CAMERA_LIVE_PAGE_BYTES, 40_000 - CAMERA_LIVE_PAGE_BYTES, 0]);
  });

  it('refuses a page that is short, long, not a JPEG, miscounted, too big for its quality or held too long', () => {
    const page = (over: Record<string, unknown>) => CameraLivePage.safeParse({ ...P1A, ...over }).success;
    expect(page({ data: P1A.data.slice(4) })).toBe(false);
    expect(CameraLivePage.safeParse({ ...P1B, data: `AAAA${P1B.data}` }).success).toBe(false);
    expect(page({ data: `iVBO${P1A.data.slice(4)}` })).toBe(false);
    // Strict, padded base64 only: one spelling, one size.
    expect(page({ data: P1A.data.replace(/=+$/, '') })).toBe(false);
    expect(page({ pages: 3 })).toBe(false);
    expect(CameraLivePage.safeParse({ ...P1B, page: 2 }).success).toBe(false);
    expect(page({ page: CAMERA_LIVE_PAGES_MAX })).toBe(false);
    expect(page({ contentType: 'image/png' })).toBe(false);
    expect(page({ sha256: 'A'.repeat(64) })).toBe(false);
    expect(page({ frame: 0 })).toBe(false);
    expect(page({ quality: 'high' })).toBe(false);
    for (const extra of [{ url: CAMERA_STREAM_URL }, { source: 'porch' }, { session: 'cs_ZnJvbnQtZG9vci1s' }])
      expect(page(extra), Object.keys(extra)[0]).toBe(false);
    const late = new Date(Date.parse(P1A.taken) + (CAMERA_LIVE_HOLD_SECONDS + 1) * 1000).toISOString();
    expect(page({ holds: late })).toBe(false);
    expect(page({ holds: '2026-12-17T21:41:00.000+01:00' })).toBe(false);
    // Each quality's own limit, and nothing larger at all.
    const lowMax = CAMERA_LIVE_FRAME_MAX_BYTES.low;
    expect(cameraLiveFrameFits('low', lowMax)).toBe(true);
    expect(cameraLiveFrameFits('low', lowMax + 1)).toBe(false);
    expect(cameraLiveFrameFits('medium', CAMERA_LIVE_FRAME_MAX_BYTES.medium + 1)).toBe(false);
    expect(cameraLiveFrameFits('low', 3)).toBe(false);
    expect(cameraLiveFrameFits('low', 1.5)).toBe(false);
    const [overLow] = framePages(lowMax + 1, 1, { quality: 'medium' });
    expect(CameraLivePage.safeParse({ ...overLow, quality: 'low' }).success).toBe(false);
    expect(CameraLivePage.safeParse(overLow).success).toBe(true);
    expect(
      CameraLivePage.safeParse({
        ...overLow,
        quality: 'medium',
        bytes: CAMERA_LIVE_FRAME_MAX_BYTES.medium + 1,
      }).success,
    ).toBe(false);
  });

  it('carries the largest frame in 8 answers, each inside one message and one app frame', () => {
    expect(CAMERA_LIVE_PAGE_BYTES).toBe(32_768);
    expect(CAMERA_LIVE_PAGES_MAX).toBe(8);
    const all = framePages(CAMERA_LIVE_FRAME_MAX_BYTES.medium, 65_535, { quality: 'medium' });
    expect(all).toHaveLength(CAMERA_LIVE_PAGES_MAX);
    const odd = framePages(CAMERA_LIVE_PAGE_BYTES + 1, 2);
    expect(odd.map((p) => cameraLivePageBytes(p.bytes, p.page))).toEqual([CAMERA_LIVE_PAGE_BYTES, 1]);
    for (const page of [...all, ...odd]) {
      expect(CameraLiveOutput.safeParse(page).success).toBe(true);
      expect(homeJsonBytes({ ok: true, api: HOME_API, output: page })).toBeLessThanOrEqual(
        HOME_MESSAGE_MAX_BYTES,
      );
      const frame = AppFrame.parse({ t: 'result', id: 'call-00000009', result: { ok: true, output: page } });
      expect(homeJsonBytes(frame)).toBeLessThanOrEqual(HOME_LINK_FRAME_MAX_BYTES);
    }
  });

  it('refuses inputs it can’t take before anything else', () => {
    for (const { call, input } of CAMERA_LIVE_REFUSED) {
      const read = readCall('home_box', call, input, HOME_API.minor, HOME_API.minor);
      expect(read.ok, JSON.stringify(input).slice(0, 80)).toBe(false);
      if (!read.ok) expect(read.error.code).toBe('invalid_input');
    }
  });
});

describe('Home API 2.40: the Home box’s side of a view', () => {
  it('reads the next frame, a page of the frame held, or nothing', () => {
    expect(cameraLiveReadIs(0, { frame: 1, page: 0 })).toBe('next');
    expect(cameraLiveReadIs(0, { frame: 1, page: 1 })).toBe('stale');
    expect(cameraLiveReadIs(0, { frame: 0, page: 0 })).toBe('stale');
    expect(cameraLiveReadIs(4, { frame: 5, page: 0 })).toBe('next');
    // A page of the frame held, again too: an answer lost on the way is asked once more.
    expect(cameraLiveReadIs(4, { frame: 4, page: 0 })).toBe('held');
    expect(cameraLiveReadIs(4, { frame: 4, page: 3 })).toBe('held');
    expect(cameraLiveReadIs(4, { frame: 5, page: 1 })).toBe('stale');
    expect(cameraLiveReadIs(4, { frame: 3, page: 1 })).toBe('stale');
    expect(cameraLiveReadIs(4, { frame: 6, page: 0 })).toBe('stale');
    expect(cameraLiveReadIs(-1, { frame: 0, page: 0 })).toBe('stale');
    expect(cameraLiveReadIs(Number.NaN, { frame: 1, page: 0 })).toBe('stale');
  });

  it('says the camera runtime’s reasons for an end in the contract’s words, and never more', () => {
    expect(cameraLiveEnd('privilege_changed')).toBe('role_changed');
    expect(cameraLiveEnd('expired')).toBe('expired');
    expect(cameraLiveEnd('person_gone')).toBe('no_grant');
    expect(cameraLiveEnd('shared_screen')).toBe('no_grant');
    expect(cameraLiveEnd('drivers_unavailable')).toBe('not_live');
    expect(cameraLiveEnd('unknown_camera')).toBe('not_live');
    expect(cameraLiveEnd('route')).toBe('route');
    expect(cameraLiveEnd('time')).toBe('time');
    expect(cameraLiveEnd('unknown_view')).toBe('unknown_view');
    for (const why of ['too_large', 'not_an_image', 'budget', 'busy', 'toString', '__proto__', 'ECONNRESET'])
      expect(cameraLiveEnd(why), why).toBe('failed');
  });
});

describe('Home API 2.40: an app’s view, one read at a time', () => {
  it('opens, joins each frame from its pages in order and asks the next', () => {
    const begin = cameraLiveBegin(OPEN.input);
    expect(begin.ask).toEqual(OPEN.input);
    expect(begin.state.phase).toBe('opening');
    const steps = run(FRONT_DOOR_LIVE_RUN.slice(0, 5).map(({ output }, i) => ({ output, at: T0 + i * 50 })));
    // Every step asks exactly the next input of the recorded run: one read in flight, in order.
    for (const [i, step] of steps.slice(0, 5).entries())
      expect(step.ask, String(i)).toEqual(FRONT_DOOR_LIVE_RUN[i]?.input);
    const frames = steps.flatMap((s) => (s.frame ? [s.frame] : []));
    expect(frames.map((f) => [f.frame, f.bytes, f.data.length])).toEqual([
      [1, 40_000, 2],
      [2, 1_200, 1],
    ]);
    for (const f of frames) {
      expect(f.view).toBe(VIEW);
      expect(f.quality).toBe('low');
      expect(checked(f)).toBe(true);
    }
    // A wait in which nothing newer came asks the same again.
    const waiting = last(steps);
    expect(waiting.state.phase).toBe('open');
    expect(waiting.ask).toEqual(FRONT_DOOR_LIVE_RUN[4].input);
    expect(waiting.state.phase === 'open' && waiting.state.skips).toBe(1);
    // The person closes it: closed at the Home box, and the answer to that changes nothing.
    const stop = cameraLiveStop(waiting.state);
    expect(stop.ask).toEqual(CLOSE.input);
    expect(stop.state).toEqual({ phase: 'ended', why: 'closed' });
    expect(cameraLiveAnswer(stop.state, CLOSE.output, T0)).toEqual({
      state: stop.state,
      ask: null,
      frame: null,
    });
    expect(cameraLiveStop(stop.state)).toEqual({ state: stop.state, ask: null, frame: null });
  });

  it('stops at Home’s refusal or end without asking more', () => {
    const refused = last(run([{ output: { status: 'refused', why: 'no_grant' } }]));
    expect(refused).toEqual({ state: { phase: 'ended', why: 'no_grant' }, ask: null, frame: null });
    for (const why of CAMERA_LIVE_ENDS) {
      const ended = cameraLiveAnswer(opened().state, { status: 'ended', why }, T0);
      expect(ended, why).toEqual({ state: { phase: 'ended', why }, ask: null, frame: null });
    }
    // A view the app stopped before it opened is closed as soon as it opens.
    const early = cameraLiveStop(cameraLiveBegin(OPEN.input).state);
    expect(early.ask).toBeNull();
    expect(cameraLiveAnswer(early.state, OPEN.output, T0).ask).toEqual(closeAsked);
    // The app's own reasons: a spoiled frame and a failed call close the view too.
    expect(cameraLiveStop(opened().state, 'spoiled')).toEqual({
      state: { phase: 'ended', why: 'spoiled' },
      ask: closeAsked,
      frame: null,
    });
    expect(cameraLiveStop(opened().state, 'failed').ask).toEqual(closeAsked);
  });

  it('stops at an open answer that isn’t the view asked for', () => {
    const invalid = { phase: 'ended', why: 'invalid' };
    for (const output of [
      null,
      'open',
      { ...OPEN.output, url: CAMERA_STREAM_URL },
      { ...OPEN.output, view: 'lv_short' },
      P1A,
      CLOSE.output,
      { status: 'ended', why: 'time' },
    ]) {
      const step = last(run([{ output }]));
      expect(step.state, JSON.stringify(output)?.slice(0, 60)).toEqual(invalid);
      expect(step.ask).toBeNull();
    }
    // A view of another camera or quality is closed at once, never read.
    for (const over of [{ camera: 'gate' }, { source: 'garden' }, { quality: 'medium' }]) {
      const step = last(run([{ output: { ...OPEN.output, ...over } }]));
      expect(step.state).toEqual(invalid);
      expect(step.ask).toEqual(closeAsked);
    }
  });

  it('stops at a page of another view, frame or place, or one that doesn’t repeat its frame', () => {
    const start = opened();
    const firstIn = cameraLiveAnswer(start.state, P1A, T0);
    expect(firstIn.ask).toEqual(FRONT_DOOR_LIVE_RUN[2].input);
    const bad = [
      // On the first page.
      [start, { ...P1A, view: CAMERA_LIVE_REFS.otherSession }],
      [start, { ...P1A, frame: 2 }],
      [start, P1B],
      [start, { ...P1A, quality: 'medium' }],
      [start, { status: 'closed' }],
      [start, OPEN.output],
      [start, { status: 'refused', why: 'busy' }],
      [start, { ...P1A, data: `${P1A.data}AAAA` }],
      [start, { ...P1A, extra: true }],
      // On a later page: each fact of its frame repeated exactly.
      [firstIn, P1A],
      [firstIn, { ...P1B, view: CAMERA_LIVE_REFS.otherSession }],
      [firstIn, { ...P1B, frame: 2 }],
      [firstIn, P2],
      ...(['taken', 'holds'] as const).map(
        (k) => [firstIn, { ...P1B, [k]: '2026-12-17T21:41:00.300+01:00' }] as const,
      ),
      [firstIn, { ...P1B, sha256: 'b'.repeat(64) }],
      [firstIn, { ...framePages(65_000, 1)[1], sha256: P1A.sha256 }],
    ] as const;
    for (const [i, [from, output]] of bad.entries()) {
      const step = cameraLiveAnswer(from.state, output, T0 + 10);
      expect(step.state, String(i)).toEqual({ phase: 'ended', why: 'invalid' });
      expect(step.ask, String(i)).toEqual(closeAsked);
      expect(step.frame, String(i)).toBeNull();
    }
  });

  it('never shows a frame that isn’t newer than the last, or whose pages came after its hold', () => {
    const one = last(run(FRONT_DOOR_LIVE_RUN.slice(0, 3).map(({ output }) => ({ output }))));
    expect(one.frame?.frame).toBe(1);
    // Frame 2 is the same picture again: dropped, and frame 3 asked.
    const again = cameraLiveAnswer(one.state, { ...P2, taken: P1A.taken, holds: P1A.holds }, T0);
    expect(again.frame).toBeNull();
    expect(again.ask).toEqual({ action: 'read', view: VIEW, frame: 3, page: 0 });
    // An older one is dropped too.
    const older = cameraLiveAnswer(
      one.state,
      { ...P2, taken: '2026-12-17T21:40:59.000+01:00', holds: '2026-12-17T21:41:04.000+01:00' },
      T0,
    );
    expect(older.frame).toBeNull();
    expect(older.ask).toEqual({ action: 'read', view: VIEW, frame: 3, page: 0 });
    // A newer one after that shows.
    const newer = cameraLiveAnswer(again.state, { ...P2, frame: 3 }, T0);
    expect(newer.frame?.frame).toBe(3);
    // A frame whose second page comes after its hold is stale: dropped, the next asked.
    const start = opened();
    const first = cameraLiveAnswer(start.state, P1A, T0);
    const holdMs = CAMERA_LIVE_HOLD_SECONDS * 1000;
    const late = cameraLiveAnswer(first.state, P1B, T0 + holdMs + 1);
    expect(late.frame).toBeNull();
    expect(late.ask).toEqual({ action: 'read', view: VIEW, frame: 2, page: 0 });
    expect(cameraLiveAnswer(first.state, P1B, T0 + holdMs).frame?.frame).toBe(1);
    expect(cameraLiveAnswer(first.state, P1B, Number.NaN).frame).toBeNull();
  });

  it('drops an incomplete frame Home calls stale, and asks the same read again after a wait or a busy view', () => {
    const start = opened();
    const first = cameraLiveAnswer(start.state, P1A, T0);
    const stale = cameraLiveAnswer(first.state, { status: 'skipped', why: 'stale' }, T0);
    expect(stale.frame).toBeNull();
    expect(stale.ask).toEqual({ action: 'read', view: VIEW, frame: 2, page: 0 });
    expect(stale.state.phase === 'open' && stale.state.join).toBeNull();
    // Asking the next frame is never stale: such a Home box is out of step.
    const outOfStep = cameraLiveAnswer(start.state, { status: 'skipped', why: 'stale' }, T0);
    expect(outOfStep).toEqual({ state: { phase: 'ended', why: 'invalid' }, ask: closeAsked, frame: null });
    for (const why of ['timeout', 'busy'] as const) {
      const step = cameraLiveAnswer(first.state, { status: 'skipped', why }, T0);
      expect(step.ask, why).toEqual(FRONT_DOOR_LIVE_RUN[2].input);
      // The frame being joined stays: its next page comes as asked.
      expect(cameraLiveAnswer(step.state, P1B, T0).frame?.frame, why).toBe(1);
    }
  });

  it('stops after too many answers in a row without a frame', () => {
    let step = opened();
    for (let i = 1; i < CAMERA_LIVE_SKIPS_MAX; i++) {
      step = cameraLiveAnswer(step.state, { status: 'skipped', why: i % 2 ? 'timeout' : 'busy' }, T0);
      expect(step.state.phase).toBe('open');
    }
    const stopped = cameraLiveAnswer(step.state, { status: 'skipped', why: 'timeout' }, T0);
    expect(stopped).toEqual({ state: { phase: 'ended', why: 'timeout' }, ask: closeAsked, frame: null });
    // A whole frame starts the count again.
    let again = opened();
    for (let i = 1; i < CAMERA_LIVE_SKIPS_MAX; i++)
      again = cameraLiveAnswer(again.state, { status: 'skipped', why: 'timeout' }, T0);
    again = cameraLiveAnswer(again.state, P1A, T0);
    again = cameraLiveAnswer(again.state, P1B, T0);
    expect(again.frame?.frame).toBe(1);
    expect(again.state.phase === 'open' && again.state.skips).toBe(0);
    // Dropped frames count as well.
    let drops = last(run(FRONT_DOOR_LIVE_RUN.slice(0, 3).map(({ output }) => ({ output }))));
    for (let frame = 2; frame < 2 + CAMERA_LIVE_SKIPS_MAX; frame++)
      drops = cameraLiveAnswer(drops.state, { ...P2, frame, taken: P1A.taken, holds: P1A.holds }, T0);
    expect(drops.state).toEqual({ phase: 'ended', why: 'timeout' });
    expect(drops.ask).toEqual(closeAsked);
  });

  it('joins the largest frame of 8 pages and refuses one larger than its quality', () => {
    const big = framePages(CAMERA_LIVE_FRAME_MAX_BYTES.medium, 1, { quality: 'medium' });
    const begin = cameraLiveBegin({ ...OPEN.input, quality: 'medium' });
    let step = cameraLiveAnswer(begin.state, { ...OPEN.output, quality: 'medium' }, T0);
    for (const [i, page] of big.entries()) {
      expect(step.ask).toEqual({ action: 'read', view: VIEW, frame: 1, page: i });
      step = cameraLiveAnswer(step.state, page, T0 + i);
    }
    expect(step.frame?.data).toHaveLength(CAMERA_LIVE_PAGES_MAX);
    expect(step.frame && checked(step.frame)).toBe(true);
    // A low view never takes a frame past low's limit, however it is labelled.
    const [overLow] = framePages(CAMERA_LIVE_FRAME_MAX_BYTES.low + 1, 1, { quality: 'medium' });
    for (const output of [overLow, { ...overLow, quality: 'low' }])
      expect(cameraLiveAnswer(opened().state, output, T0).state).toEqual({ phase: 'ended', why: 'invalid' });
  });
});
