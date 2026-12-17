/**
 * Live view in React (Home API 2.40, `docs/contracts/home-cameras.md`): one camera at a time, read with the contract's
 * state machine (`cameraLiveBegin`, `cameraLiveAnswer`, `cameraLiveStop`), so there is never more than one read in
 * flight and every answer that doesn't fit stops the view. Works in React DOM and React Native; `cameraLive.ts` checks
 * frames and words what happened.
 *
 * A frame shows only once its pages are whole and its size, start and SHA-256 are checked, and only in this hook's
 * memory: never in the query cache, storage, a log or history, and never the view's ref. A frame with no newer one after
 * `HOME_CAMERA_LIVE_STALE_MS` goes, so an old picture never passes for live. The view stops, its frame goes and Home is
 * told to close it when the person stops it or closes the sheet, the page or the app goes out of sight, the camera's row
 * no longer lists live view for them, its time is up, or the page goes. When the session changes or drops, another
 * Home box opens or Home ends the view itself, it stops without a word to Home: the view was that session's. Nothing is
 * opened again by itself: Watch again is the person's own new ask, within their budget.
 */
import { useQueryClient } from '@tanstack/react-query';
import {
  type CameraLiveInput,
  type CameraLiveOutput,
  type CameraLiveQuality,
  type CameraLiveState,
  type CameraRow,
  cameraLiveAnswer,
  cameraLiveBegin,
  cameraLiveStop,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { HomeAppApi } from './api';
import {
  cameraLiveFrameCheck,
  HOME_CAMERA_LIVE_GRANT_GONE,
  HOME_CAMERA_LIVE_SECONDS,
  HOME_CAMERA_LIVE_STALE_MS,
  type HomeCameraLiveStopWhy,
} from './cameraLive';
import { homeCameraKey } from './cameras';
import { HOME_CAMERAS_KEY } from './camerasReact';

/** A frame the person may look at now, joined and checked; only ever in memory. */
export interface HomeCameraLiveFrame {
  /** Home's number for it in this view. */
  readonly number: number;
  /** When the camera took it, as Home said. */
  readonly taken: string;
  /** The whole JPEG. */
  readonly bytes: Uint8Array;
}

export type HomeCameraLiveState =
  | { status: 'idle' }
  /** `open` is on its way. */
  | { status: 'opening'; key: string; quality: CameraLiveQuality }
  /** Open until `until` (ms, Home's clock); `frame` is the newest checked frame, or null before the first and after one went old. */
  | {
      status: 'live';
      key: string;
      quality: CameraLiveQuality;
      until: number;
      frame: HomeCameraLiveFrame | null;
    }
  /** Stopped; nothing of it shows. `error` is the failure when the call got no answer (`lost`). */
  | {
      status: 'stopped';
      key: string;
      quality: CameraLiveQuality;
      why: HomeCameraLiveStopWhy;
      error?: unknown;
    };

export interface HomeCameraLiveOptions {
  /** The open Home box: another one stops the view and forgets it. */
  box: string;
  /** Who is in which session now (person, role and route of the open session); null while none is open. */
  session: string | null;
  /** Live view may open now (`HomeCamerasAccess.live`): 2.40 or later, connected on the home network. */
  allowed: boolean;
  /** The page shows and the app is in front; false stops the view at once. */
  shown: boolean;
  /** The camera rows as last read; a view whose camera no longer lists its quality for the person stops. */
  rows: readonly CameraRow[] | null;
  /** How long a view asks for (`HOME_CAMERA_LIVE_SECONDS` unless a test says otherwise). */
  seconds?: number;
  /** How long a frame shows with no newer one. */
  staleMs?: number;
  /** The SHA-256 a frame is checked with (a test may give its own). */
  digest?: (bytes: Uint8Array) => Promise<string>;
  /** A steady clock in ms for the state machine (a test may give its own). */
  clock?: () => number;
}

/** One view from its open to its stop. */
interface Run {
  readonly api: HomeAppApi;
  readonly key: string;
  readonly quality: CameraLiveQuality;
  machine: CameraLiveState;
  /** Stopped: its answers change nothing any more. */
  over: boolean;
  /** Home may still be told to close it: false once the session it belonged to went. */
  mayClose: boolean;
  /** `open` was answered. */
  opened: boolean;
  /** Stops it at the seconds asked, should Home not end it by then (by this device's own clock). */
  timer: ReturnType<typeof setTimeout> | null;
}

/** How long after the seconds asked the app stops a view Home hasn't ended: Home's clock may run a little behind. */
const TIME_GRACE_MS = 2_000;

/** A close is told once and never waited for: it always answers `closed`, and a lost one ends by itself at Home. */
function sendClose(api: HomeAppApi, ask: CameraLiveInput) {
  void api.call('cameras.live', ask).catch(() => undefined);
}

/**
 * The person's own live view of one camera at a time: `watch` opens it, frames show as they come whole and checked,
 * `stop` ends it with the last frame gone, `clear` forgets it (the sheet closed).
 */
export function useHomeCameraLive(api: HomeAppApi | null, o: HomeCameraLiveOptions) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeCameraLiveState>({ status: 'idle' });
  const run = useRef<Run | null>(null);
  /** The newest run started: an older run's answers never change what shows. */
  const latest = useRef<Run | null>(null);
  const mounted = useRef(true);
  const opts = useRef(o);
  opts.current = o;

  const say = useCallback((r: Run, next: HomeCameraLiveState) => {
    if (mounted.current && latest.current === r) setState(next);
  }, []);

  /** Stops the running view: Home is told to close it when it may still be open there and `mayClose`. */
  const halt = useCallback(
    (why: HomeCameraLiveStopWhy | null, mayClose: boolean) => {
      const r = run.current;
      if (!r) return;
      run.current = null;
      r.over = true;
      r.mayClose = mayClose;
      if (r.timer) clearTimeout(r.timer);
      const step = cameraLiveStop(r.machine, 'closed');
      r.machine = step.state;
      if (step.ask && mayClose) sendClose(r.api, step.ask);
      if (why) say(r, { status: 'stopped', key: r.key, quality: r.quality, why });
    },
    [say],
  );

  /** The run itself stopped: Home's answer, a spoiled frame or a lost call. */
  const ended = useCallback(
    (r: Run, why: HomeCameraLiveStopWhy, ask: CameraLiveInput | null, error?: unknown) => {
      if (run.current === r) run.current = null;
      r.over = true;
      if (r.timer) clearTimeout(r.timer);
      if (ask) sendClose(r.api, ask);
      if (HOME_CAMERA_LIVE_GRANT_GONE.has(why)) void qc.invalidateQueries({ queryKey: HOME_CAMERAS_KEY });
      say(r, {
        status: 'stopped',
        key: r.key,
        quality: r.quality,
        why,
        ...(error !== undefined ? { error } : {}),
      });
    },
    [qc, say],
  );

  const loop = useCallback(
    async (r: Run, first: CameraLiveInput) => {
      const now = () => (opts.current.clock ?? Date.now)();
      let ask: CameraLiveInput | null = first;
      while (ask) {
        let answer: CameraLiveOutput;
        try {
          answer = await r.api.call('cameras.live', ask);
        } catch (error) {
          if (r.over) return;
          const step = cameraLiveStop(r.machine, 'failed');
          r.machine = step.state;
          ended(r, 'lost', step.ask, error);
          return;
        }
        if (r.over) {
          // Stopped while it was on its way: a view that opened only now is closed at once.
          const late = cameraLiveAnswer(r.machine, answer, now());
          if (late.ask && r.mayClose) sendClose(r.api, late.ask);
          return;
        }
        const step = cameraLiveAnswer(r.machine, answer, now());
        r.machine = step.state;
        if (step.state.phase === 'ended') {
          ended(r, step.state.why, step.ask);
          return;
        }
        if (step.state.phase === 'open' && !r.opened) {
          r.opened = true;
          const seconds = opts.current.seconds ?? HOME_CAMERA_LIVE_SECONDS;
          r.timer = setTimeout(
            () => {
              if (run.current === r) halt('time', true);
            },
            seconds * 1000 + TIME_GRACE_MS,
          );
          say(r, {
            status: 'live',
            key: r.key,
            quality: r.quality,
            until: Date.parse(step.state.until),
            frame: null,
          });
        }
        if (step.frame) {
          const frame = step.frame;
          const checked = await cameraLiveFrameCheck(frame, opts.current.digest);
          // Stopped while it was checked: the next read is never sent, and the frame never shows.
          if (r.over) return;
          if ('spoiled' in checked) {
            const stop = cameraLiveStop(r.machine, 'spoiled');
            r.machine = stop.state;
            ended(r, 'spoiled', stop.ask);
            return;
          }
          const shown: HomeCameraLiveFrame = {
            number: frame.frame,
            taken: frame.taken,
            bytes: checked.bytes,
          };
          if (mounted.current && latest.current === r)
            setState((s) =>
              s.status === 'live' && s.key === r.key && s.quality === r.quality ? { ...s, frame: shown } : s,
            );
        }
        ask = step.ask;
      }
    },
    [ended, halt, say],
  );

  const watch = useCallback(
    (camera: { readonly source: string; readonly camera: string }, quality: CameraLiveQuality) => {
      const now = opts.current;
      if (!api || !now.allowed || !now.shown || now.session === null) return;
      // One view at a time: an earlier one closes first.
      halt(null, true);
      const begin = cameraLiveBegin({
        action: 'open',
        source: camera.source,
        camera: camera.camera,
        quality,
        seconds: now.seconds ?? HOME_CAMERA_LIVE_SECONDS,
      });
      const r: Run = {
        api,
        key: homeCameraKey(camera),
        quality,
        machine: begin.state,
        over: false,
        mayClose: true,
        opened: false,
        timer: null,
      };
      run.current = r;
      latest.current = r;
      setState({ status: 'opening', key: r.key, quality });
      if (begin.ask) void loop(r, begin.ask);
    },
    [api, halt, loop],
  );

  // Another Home box: nothing of this one's goes with it, and nothing is said to it.
  const boxRef = useRef(o.box);
  useEffect(() => {
    if (boxRef.current === o.box) return;
    boxRef.current = o.box;
    halt(null, false);
    latest.current = null;
    setState({ status: 'idle' });
  }, [o.box, halt]);

  // The session changed, dropped or left the home network: the view was that session's.
  const sessionRef = useRef(o.session);
  useEffect(() => {
    const changed = sessionRef.current !== o.session;
    sessionRef.current = o.session;
    if (changed || !o.allowed) halt('session', false);
  }, [o.session, o.allowed, halt]);

  // Out of sight: the app went to the background, the page was hidden or left.
  useEffect(() => {
    if (!o.shown) halt('hidden', true);
  }, [o.shown, halt]);

  // The camera's row as Home lists it now no longer gives live view in this quality: the grant ended or changed.
  useEffect(() => {
    const r = run.current;
    if (!r || !o.rows) return;
    const row = o.rows.find((c) => homeCameraKey(c) === r.key);
    if (!row?.media.includes('stream') || !row.liveView?.includes(r.quality)) halt('revoked', true);
  }, [o.rows, halt]);

  // A frame with no newer one goes: an old picture never passes for live.
  const frame = state.status === 'live' ? state.frame : null;
  const staleMs = o.staleMs ?? HOME_CAMERA_LIVE_STALE_MS;
  useEffect(() => {
    if (!frame) return;
    const id = setTimeout(
      () => setState((s) => (s.status === 'live' && s.frame === frame ? { ...s, frame: null } : s)),
      staleMs,
    );
    return () => clearTimeout(id);
  }, [frame, staleMs]);

  // Leaving the page stops the view with it.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      halt(null, true);
    };
  }, [halt]);

  return {
    state,
    watch,
    /** Stops the view; it says so, and the frame goes. */
    stop: useCallback(() => halt('closed', true), [halt]),
    /** Stops the view and forgets it: the sheet closed. */
    clear: useCallback(() => {
      halt(null, true);
      latest.current = null;
      setState({ status: 'idle' });
    }, [halt]),
    /** A view is opening or open. */
    watching: state.status === 'opening' || state.status === 'live',
  };
}
