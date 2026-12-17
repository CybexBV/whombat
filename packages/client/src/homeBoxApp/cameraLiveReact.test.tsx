// @vitest-environment jsdom
/**
 * Live view in React (Home API 2.41), over the made-up Home box's live view: one read in flight, frames shown only once
 * checked and only in memory, the view ref never in what the screens get; Stop, the page out of sight, the row losing
 * live view and the page going each close the view at Home, while a changed session or another Home box drop it
 * without a word; a spoiled frame never shows, a lost answer stops it and nothing opens again by itself; an old frame
 * goes; a view that opens after Stop is closed at once. Hearth Court and its pictures are invented.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { CameraLiveInput, CameraLiveOutput, CameraRow } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeAppApi } from './api';
import { type HomeCameraLiveOptions, type HomeCameraLiveState, useHomeCameraLive } from './cameraLiveReact';
import { HOME_CAMERAS_KEY } from './camerasReact';
import { FAKE_CAMERA_FRAME_COUNT, fakeCameraFrame } from './fakeCameraFrames';
import { createDemoCameraLive, type DemoCameraLiveGrant } from './fakeCameraLive';
import { makeHomeBoxQueryClient } from './react';

afterEach(() => cleanup());

const PERSON = 'hp_ilsehearthcourt';
const GATE = { source: 'yard', camera: 'gate-bell' } as const;
const ROW: CameraRow = {
  ...GATE,
  name: 'Gate bell',
  live: true,
  connected: true,
  active: [],
  last: null,
  media: ['stream'],
  snapshot: [],
  stream: ['medium'],
  liveView: ['low', 'medium'],
};
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const DIGESTS = new Set(
  (['low', 'medium'] as const).flatMap((q) =>
    Array.from({ length: FAKE_CAMERA_FRAME_COUNT }, (_, i) => fakeCameraFrame(i, q).sha256),
  ),
);

/** The made-up Home box: its clock moves on when it waits for a picture, `pauseMs` real milliseconds at a time. */
function homeBox(pauseMs = 4) {
  let t = Date.UTC(2032, 3, 7, 18);
  let grant: DemoCameraLiveGrant = { opens: true, until: t + 86_400_000 };
  const live = createDemoCameraLive({
    now: () => t,
    wait: async (ms) => {
      t += ms;
      await pause(pauseMs);
    },
    source: {
      grant: () => grant,
      camera: () => ({ live: true, connected: true, liveView: ['low', 'medium'] }),
    },
  });
  const session = {};
  const sent: CameraLiveInput[] = [];
  let reading = 0;
  let most = 0;
  let hold: Promise<void> | null = null;
  const api: HomeAppApi = {
    call: (async (call: string, input: CameraLiveInput): Promise<CameraLiveOutput> => {
      if (call !== 'cameras.live') throw new Error(`unexpected ${call}`);
      sent.push(input);
      if (input.action === 'open' && hold) await hold;
      const read = input.action === 'read';
      if (read) most = Math.max(most, ++reading);
      try {
        return await live.answer(input, session, PERSON, 'home_network');
      } finally {
        if (read) reading -= 1;
      }
    }) as HomeAppApi['call'],
  };
  return {
    api,
    live,
    sent,
    clock: () => t,
    most: () => most,
    reads: () => sent.filter((s) => s.action === 'read').length,
    closes: () => sent.filter((s) => s.action === 'close'),
    setGrant: (next: DemoCameraLiveGrant) => {
      grant = next;
    },
    /** Holds `open` until the returned function is called. */
    holdOpen: () => {
      let release: () => void = () => undefined;
      hold = new Promise<void>((done) => {
        release = done;
      });
      return () => {
        hold = null;
        release();
      };
    },
  };
}
type Home = ReturnType<typeof homeBox>;

function draw(home: Home, over: Partial<HomeCameraLiveOptions> = {}) {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const seen: HomeCameraLiveState[] = [];
  const base: HomeCameraLiveOptions = {
    box: 'hb_hearth',
    session: `${PERSON}|member|home_network`,
    allowed: true,
    shown: true,
    rows: [ROW],
    clock: home.clock,
    ...over,
  };
  const hook = renderHook(
    (o: HomeCameraLiveOptions) => {
      const live = useHomeCameraLive(home.api, o);
      seen.push(live.state);
      return live;
    },
    { initialProps: base, wrapper },
  );
  return { ...hook, qc, seen, base };
}

const liveWith = (h: ReturnType<typeof draw>, frames: number) =>
  waitFor(() => {
    const s = h.result.current.state;
    expect(s.status === 'live' && s.frame !== null && s.frame.number >= frames).toBe(true);
  });

describe('live view in React', () => {
  it('opens one view, shows only checked frames with one read in flight, and Stop tells Home and clears it', async () => {
    const home = homeBox();
    const h = draw(home);
    act(() => h.result.current.watch(GATE, 'low'));
    expect(h.result.current.state).toEqual({ status: 'opening', key: 'yard/gate-bell', quality: 'low' });
    await liveWith(h, 6);
    expect(home.sent[0]).toEqual({ action: 'open', ...GATE, quality: 'low', seconds: 300 });
    expect(home.most()).toBe(1);
    for (const s of h.seen)
      if (s.status === 'live' && s.frame) expect(DIGESTS.has(bytesToHex(sha256(s.frame.bytes)))).toBe(true);
    // Nothing the screens get names the view: it is the session's alone.
    expect(JSON.stringify(h.seen.map((s) => ({ ...s, frame: null })))).not.toContain('lv_');
    act(() => h.result.current.stop());
    expect(h.result.current.state).toEqual({
      status: 'stopped',
      key: 'yard/gate-bell',
      quality: 'low',
      why: 'closed',
    });
    expect(home.closes()).toHaveLength(1);
    const reads = home.reads();
    await act(() => pause(60));
    expect(home.reads()).toBeLessThanOrEqual(reads + 1);
    expect(h.result.current.watching).toBe(false);
  });

  it('drops the view without a word to Home when the session changes or leaves home, or another Home box opens', async () => {
    const home = homeBox();
    const h = draw(home);
    for (const change of [
      { session: `${PERSON}|admin|home_network` },
      { session: null },
      { allowed: false },
    ] as const) {
      h.rerender(h.base);
      act(() => h.result.current.watch(GATE, 'medium'));
      await liveWith(h, 1);
      h.rerender({ ...h.base, ...change });
      expect(h.result.current.state).toMatchObject({ status: 'stopped', why: 'session' });
    }
    h.rerender(h.base);
    act(() => h.result.current.watch(GATE, 'medium'));
    await liveWith(h, 1);
    h.rerender({ ...h.base, box: 'hb_other' });
    expect(h.result.current.state).toEqual({ status: 'idle' });
    await act(() => pause(30));
    expect(home.closes()).toEqual([]);
  });

  it('closes the view at Home when the page goes out of sight, the row no longer lists live view, or the page goes', async () => {
    const home = homeBox();
    const h = draw(home);
    act(() => h.result.current.watch(GATE, 'low'));
    await liveWith(h, 1);
    h.rerender({ ...h.base, shown: false });
    expect(h.result.current.state).toMatchObject({ status: 'stopped', why: 'hidden' });
    expect(home.closes()).toHaveLength(1);

    h.rerender(h.base);
    act(() => h.result.current.watch(GATE, 'medium'));
    await liveWith(h, 1);
    h.rerender({ ...h.base, rows: [{ ...ROW, liveView: ['low'] }] });
    expect(h.result.current.state).toMatchObject({ status: 'stopped', why: 'revoked' });
    expect(home.closes()).toHaveLength(2);

    h.rerender(h.base);
    act(() => h.result.current.watch(GATE, 'low'));
    await liveWith(h, 1);
    h.unmount();
    expect(home.closes()).toHaveLength(3);
  });

  it('never shows a frame whose digest is another’s, and stops', async () => {
    const home = homeBox();
    home.live.fault('spoil');
    const h = draw(home);
    act(() => h.result.current.watch(GATE, 'low'));
    await waitFor(() => expect(h.result.current.state).toMatchObject({ status: 'stopped', why: 'spoiled' }));
    expect(h.seen.some((s) => s.status === 'live' && s.frame !== null)).toBe(false);
    expect(home.closes()).toHaveLength(1);
  });

  it('stops at a lost answer and opens nothing by itself; Watch again is a new view', async () => {
    const home = homeBox();
    const h = draw(home);
    act(() => h.result.current.watch(GATE, 'low'));
    await liveWith(h, 2);
    home.live.fault('lose');
    await waitFor(() => expect(h.result.current.state).toMatchObject({ status: 'stopped', why: 'lost' }));
    expect(h.result.current.state).toHaveProperty('error');
    const asked = home.sent.length;
    await act(() => pause(60));
    // Only the close of the view that lost its answer went since.
    expect(home.sent.slice(asked).every((s) => s.action === 'close')).toBe(true);
    expect(home.sent.filter((s) => s.action === 'open')).toHaveLength(1);
    act(() => h.result.current.watch(GATE, 'low'));
    await liveWith(h, 1);
    expect(home.sent.filter((s) => s.action === 'open')).toHaveLength(2);
  });

  it('says why Home ended it, and reads the camera list again when the grant changed', async () => {
    const home = homeBox();
    const h = draw(home);
    const invalidate = vi.spyOn(h.qc, 'invalidateQueries');
    act(() => h.result.current.watch(GATE, 'low'));
    await liveWith(h, 1);
    home.setGrant({ opens: false, why: 'role_changed' });
    await waitFor(() =>
      expect(h.result.current.state).toMatchObject({ status: 'stopped', why: 'role_changed' }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: HOME_CAMERAS_KEY });
    // Home forgot the view itself: nothing to close.
    expect(home.closes()).toEqual([]);
  });

  it('lets an old frame go, and stops when no new picture comes', async () => {
    const home = homeBox(30);
    const h = draw(home, { staleMs: 40 });
    act(() => h.result.current.watch(GATE, 'medium'));
    await liveWith(h, 1);
    home.live.fault('stall');
    await waitFor(() => expect(h.result.current.state).toMatchObject({ status: 'live', frame: null }));
    await waitFor(() => expect(h.result.current.state).toMatchObject({ status: 'stopped', why: 'timeout' }));
    expect(home.closes()).toHaveLength(1);
  });

  it('closes a view that opened after the person stopped it, and asks nothing where it may not', async () => {
    const home = homeBox();
    const release = home.holdOpen();
    const h = draw(home);
    act(() => h.result.current.watch(GATE, 'low'));
    act(() => h.result.current.stop());
    expect(home.closes()).toEqual([]);
    release();
    await waitFor(() => expect(home.closes()).toHaveLength(1));
    expect(home.reads()).toBe(0);
    expect(h.result.current.state).toMatchObject({ status: 'stopped', why: 'closed' });

    const quiet = homeBox();
    for (const over of [{ allowed: false }, { shown: false }, { session: null }] as const) {
      const q = draw(quiet, over);
      act(() => q.result.current.watch(GATE, 'low'));
      expect(q.result.current.state).toEqual({ status: 'idle' });
    }
    expect(quiet.sent).toEqual([]);
  });
});
