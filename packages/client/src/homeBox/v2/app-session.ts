/**
 * Person's own end-to-end sealed app session with a Home box (`HomeAppSession`, docs/decisions/home.md).
 *
 * Runs `@whombat/secure-channel` Noise XX (`HOME_APP_PROLOGUE`) pinned to the Home box's Ed25519 PeerId over any
 * `HomeSealedPipe` (home network WebSocket, Whombat sealed tunnel, or the Home box's own Link). Uses the app's own
 * Home identity — kept apart from any Whombat device key.
 *
 * Pure: zero Node-only imports; runs identically in web browsers, React Native, and Node.
 */
import {
  AppFrame,
  type AppHelloStart,
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_LINK_CHUNK_BYTES,
  HOME_LINK_FRAME_MAX_BYTES,
  type HomeApiVersion,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  homeFastStartSpoken,
  INSIGHTS_CALL_SPECS,
  type Lang,
  type PasskeyAssertion,
  type PasskeyEndpoint,
  type PeerIdString,
  readAppReady,
  readCall,
  readHomeLive,
  voiceListenRouteAllowed,
} from '@whombat/home-api/v2';
import {
  type Identity,
  type InitiatorOptions,
  openInitiator,
  type SecureConnection,
} from '@whombat/secure-channel';
import type { HomeBoxReach } from './boxes';
import type {
  HomeAppSession,
  HomeLiveEvent,
  HomeRouteOpener,
  HomeSealedPipe,
  HomeSessionState,
} from './session';
import { encodeBase64, pipeByteStream } from './tunnel-pipe';
import { HomeBoxV2Error, parseHomeV2Output } from './whombat';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface OpenHomeAppSessionOverPipeOptions {
  readonly box: PeerIdString;
  readonly pipe: HomeSealedPipe;
  /** The app's own Home identity (kept apart from its Whombat keys). */
  readonly identity: Identity;
  readonly appKind: 'phone' | 'browser';
  readonly appVersion: string;
  readonly lang?: Lang;
  readonly api?: HomeApiVersion;
  readonly device?: string;
  /**
   * Optional callback to produce a passkey touch for a new device: an assertion over `homePasskeyChallenge` (with this
   * session's nonce, the Home box's key and the app's), or a touch made elsewhere (`HomePasskeyHello`: Whombat's sign-in
   * challenge with its nonce and the proof of the key it names).
   */
  readonly makePasskey?: HomePasskeyMaker;
  readonly handshakeTimeoutMs?: number;
  readonly callTimeoutMs?: number;
  /** Periodic keepalive ping interval (ms) when idle; 0 or omitted disables background pings. */
  readonly keepaliveMs?: number;
  /** Limits for single calls, over `HOME_CALL_TIMEOUT_MS` (a test makes them short). */
  readonly callTimeoutsMs?: Partial<Record<HomeCallName, number>>;
  /** Fast-start request for `app_hello.start` on Home API 2.18+ (`false` disables; default `{}`). */
  readonly start?: AppHelloStart | false;
  /** Called once after an authenticated `app_welcome`, carrying the open-route relay named by the Home box (or null). */
  readonly onWelcome?: (welcome: { readonly openRelay: string | null }) => void;
  readonly crypto?: InitiatorOptions['crypto'];
}

/** What a session's hello carries for a passkey: the touch, and with a touch made at the account its nonce and key. */
export interface HomePasskeyHello {
  readonly passkey: PasskeyAssertion;
  readonly passkeyNonce?: string;
  readonly passkeyEndpoint?: PasskeyEndpoint;
}

/** What a passkey sign-in in the hello is made from: this session's Home box, the app's Home key and the nonce. */
export interface HomePasskeyContext {
  readonly homeBoxPeerId: PeerIdString;
  readonly appPeerId: string;
  readonly nonce: string;
}

export type HomePasskeyMaker = (
  ctx: HomePasskeyContext,
) =>
  | Promise<PasskeyAssertion | HomePasskeyHello | undefined>
  | PasskeyAssertion
  | HomePasskeyHello
  | undefined;

export interface OpenHomeAppSessionOptions extends Omit<OpenHomeAppSessionOverPipeOptions, 'pipe'> {
  readonly reach: readonly HomeBoxReach[];
  readonly openRoute: HomeRouteOpener;
  /**
   * Head start (ms) before dialing the next candidate route in parallel when multiple routes are available.
   * Defaults to 150 ms; pass `0` to try strictly one route at a time.
   */
  readonly staggerMs?: number;
  /** Called once with the winning candidate route when a session opens or is explicitly refused by the Home box. */
  readonly onWinningReach?: (reach: HomeBoxReach) => void;
}

/**
 * Calls the Home box may take longer than most to answer: adding a Matter device takes up to about 90 s there, and
 * switching the lights off walks each light, some of them slow. Every other call gets `callTimeoutMs`.
 */
export const HOME_CALL_TIMEOUT_MS: Partial<Record<HomeCallName, number>> = {
  'matter.commission': 100_000,
  // Home allows two minutes to download and check Claude before the first sign-in.
  'builder.signin.start': 125_000,
  // Home may fetch the connector first, then tries the family's ports and unit ids at the one address.
  'connectors.address': 90_000,
  'lights.off': 60_000,
  // A scene can spend up to a minute waiting for its players.
  'scenes.apply': 75_000,
  // Home gives an archive transfer up to half an hour before it opens and applies the backup.
  'backup.restore': 31 * 60_000,
  // Bring in from a zip of Home Assistant's folder: the Home box opens up to 64 MiB of it after the last chunk.
  'import.preview': 90_000,
};

/** How long a call's bytes (Bring in's zip) may take to send: the Home box keeps an upload open for two minutes. */
export const HOME_CALL_BYTES_SEND_MS = 120_000;

function randomCallId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return encodeBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Lightweight structural decoder for steady-state post-handshake frames (`result`, `live`, `ping`, `pong`, `bye`).
 * Avoids running a full outer discriminated-union Zod walk on every large payload on Hermes: inner payloads are still
 * validated strictly by `parseHomeV2Output` (for `result`) and `readHomeLive` (for `live`).
 */
function parseSteadyAppFrame(raw: unknown): AppFrame {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    switch (rec.t) {
      case 'result': {
        const res = rec.result;
        if (
          typeof rec.id === 'string' &&
          res !== null &&
          typeof res === 'object' &&
          !Array.isArray(res) &&
          (res as Record<string, unknown>).ok === true
        ) {
          return raw as AppFrame;
        }
        break;
      }
      case 'live':
        if (
          typeof rec.seq === 'number' &&
          Number.isInteger(rec.seq) &&
          rec.seq >= 0 &&
          rec.message !== null &&
          typeof rec.message === 'object'
        ) {
          return raw as AppFrame;
        }
        break;
      case 'ping':
      case 'pong':
        if (typeof rec.n === 'number' && Number.isInteger(rec.n) && rec.n >= 0) {
          return raw as AppFrame;
        }
        break;
      case 'bye':
        if (rec.reason === 'removed' || rec.reason === 'role_changed' || rec.reason === 'restarting') {
          return raw as AppFrame;
        }
        break;
      default:
        break;
    }
  }
  return AppFrame.parse(raw);
}

/**
 * Opens a sealed Home API 2 app session over an already-opened `HomeSealedPipe`.
 * Resolves with a `HomeAppSession` whose initial `state()` is `open`, `refused`, or `closed`.
 */
export async function openHomeAppSessionOverPipe(
  options: OpenHomeAppSessionOverPipeOptions,
): Promise<HomeAppSession> {
  const ownApi = options.api ?? HOME_API;
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
  const callTimeoutMs = options.callTimeoutMs ?? 30_000;
  const keepaliveMs = options.keepaliveMs ?? 0;
  const callTimeouts = { ...HOME_CALL_TIMEOUT_MS, ...options.callTimeoutsMs };

  let currentState: HomeSessionState = { state: 'connecting' };
  let agreedMinor = 0;
  const stateListeners = new Set<(state: HomeSessionState) => void>();
  const liveListeners = new Set<(live: HomeLiveEvent) => void>();
  const pendingCalls = new Map<
    string,
    {
      readonly resolve: (res: Extract<AppFrame, { t: 'result' }>['result']) => void;
      readonly reject: (err: Error) => void;
      /** Unset while a call's bytes are still being sent: its wait for the answer starts after the last chunk. */
      timer: ReturnType<typeof setTimeout> | undefined;
    }
  >();
  const pendingPings = new Map<number, () => void>();
  let nextPingSeq = 1;
  let lastActivityMs = Date.now();
  let keepaliveTimer: ReturnType<typeof setTimeout> | null = null;
  let activeProbe: Promise<boolean> | null = null;

  let channel: SecureConnection | null = null;
  let sendChain: Promise<void> = Promise.resolve();
  let expectedLiveSeq = 0;
  let closed = false;
  let passkeyContext: HomePasskeyContext | null = null;

  const setState = (next: HomeSessionState) => {
    currentState = next;
    for (const listener of [...stateListeners]) {
      try {
        listener(next);
      } catch {
        // ignore listener errors
      }
    }
  };

  const emitLive = (event: HomeLiveEvent) => {
    for (const listener of [...liveListeners]) {
      try {
        listener(event);
      } catch {
        // ignore listener errors
      }
    }
  };

  const failPending = (err: Error) => {
    for (const [id, p] of pendingCalls) {
      clearTimeout(p.timer);
      pendingCalls.delete(id);
      p.reject(err);
    }
  };

  const sendFrame = (frame: AppFrame): Promise<void> => {
    const ch = channel;
    if (!ch || closed) return Promise.reject(new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' }));
    const bytes = encoder.encode(JSON.stringify(frame));
    if (bytes.byteLength > HOME_LINK_FRAME_MAX_BYTES) {
      return Promise.reject(new HomeBoxV2Error({ code: 'too_big' }));
    }
    const next = sendChain.then(() => ch.send(bytes));
    sendChain = next.catch(() => {});
    return next;
  };

  const receiveFrame = async (
    ch: SecureConnection,
    timeoutMs?: number,
    fast = false,
  ): Promise<AppFrame | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw =
        timeoutMs !== undefined
          ? await Promise.race([
              ch.receive(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Home app session frame timed out')), timeoutMs);
              }),
            ])
          : await ch.receive();
      if (raw === null) return null;
      lastActivityMs = Date.now();
      const parsed: unknown = JSON.parse(decoder.decode(raw));
      return fast ? parseSteadyAppFrame(parsed) : AppFrame.parse(parsed);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const clearKeepalive = () => {
    if (keepaliveTimer !== null) {
      clearTimeout(keepaliveTimer);
      keepaliveTimer = null;
    }
  };

  const closeAll = async (why: Extract<HomeSessionState, { state: 'closed' }>['why'] = 'closed') => {
    if (closed) return;
    closed = true;
    clearKeepalive();
    failPending(new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' }));
    pendingPings.clear();
    const ch = channel;
    channel = null;
    if (currentState.state !== 'refused' && currentState.state !== 'closed') {
      setState({ state: 'closed', why });
    }
    if (ch) await ch.close().catch(() => ch.abort(new Error('Home app session closed')));
    await options.pipe.close().catch(() => {});
  };

  const probeSession = async (timeoutMs = 2_500): Promise<boolean> => {
    if (closed || currentState.state !== 'open' || !channel) return false;
    if (activeProbe) return activeProbe;
    const run = (async () => {
      const n = nextPingSeq;
      nextPingSeq = (nextPingSeq + 1) & 0x7fff_ffff || 1;
      const alive = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          pendingPings.delete(n);
          resolve(false);
        }, timeoutMs);
        pendingPings.set(n, () => {
          clearTimeout(timer);
          resolve(true);
        });
        void sendFrame({ t: 'ping', n }).catch(() => {
          clearTimeout(timer);
          pendingPings.delete(n);
          resolve(false);
        });
      });
      if (!alive && !closed) {
        await closeAll('unreachable');
      }
      return alive;
    })();
    activeProbe = run;
    try {
      return await run;
    } finally {
      if (activeProbe === run) activeProbe = null;
    }
  };

  const scheduleKeepalive = () => {
    if (closed || keepaliveMs <= 0) return;
    clearKeepalive();
    const idle = Date.now() - lastActivityMs;
    const wait = Math.max(1_000, keepaliveMs - idle);
    keepaliveTimer = setTimeout(() => {
      keepaliveTimer = null;
      if (closed || currentState.state !== 'open') return;
      if (Date.now() - lastActivityMs >= keepaliveMs) {
        void probeSession(4_000).then((alive) => {
          if (alive && !closed) scheduleKeepalive();
        });
      } else {
        scheduleKeepalive();
      }
    }, wait);
    (keepaliveTimer as { unref?: () => void }).unref?.();
  };

  const stream = pipeByteStream(options.pipe);
  try {
    channel = await openInitiator({
      stream,
      identity: options.identity,
      expectedAppliancePeerId: options.box,
      prologue: HOME_APP_PROLOGUE,
      limits: {
        handshakeTimeoutMs,
        maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES,
      },
      ...(options.crypto ? { crypto: options.crypto } : {}),
    });

    const ready = await receiveFrame(channel, handshakeTimeoutMs);
    if (!ready) {
      await closeAll('unreachable');
    } else {
      const check = readAppReady(ready, ownApi);
      if (!check.ok) {
        const homeBoxApi =
          ready.t === 'app_ready' ? ready.api : ({ major: 1, minor: 0 } satisfies HomeApiVersion);
        setState({
          state: 'refused',
          refusal: {
            t: 'app_refused',
            reason: 'unsupported_version',
            api: homeBoxApi,
            whoMustUpdate: check.whoMustUpdate,
          },
        });
        await closeAll('closed');
      } else {
        passkeyContext = {
          homeBoxPeerId: options.box,
          appPeerId: options.identity.peerId,
          nonce: check.nonce,
        };
        const made = await options.makePasskey?.(passkeyContext);
        const hello: HomePasskeyHello | undefined =
          made && 'passkey' in made ? made : made ? { passkey: made } : undefined;
        const wantStart =
          options.start !== false && ready.t === 'app_ready' && homeFastStartSpoken(ready.api)
            ? (options.start ?? {})
            : undefined;
        await sendFrame({
          t: 'app_hello',
          api: ownApi,
          lang: options.lang ?? 'en',
          app: { kind: options.appKind, version: options.appVersion },
          ...(hello ? { passkey: hello.passkey } : {}),
          ...(hello?.passkeyNonce ? { passkeyNonce: hello.passkeyNonce } : {}),
          ...(hello?.passkeyEndpoint ? { passkeyEndpoint: hello.passkeyEndpoint } : {}),
          ...(options.device ? { device: options.device } : {}),
          ...(wantStart ? { start: wantStart } : {}),
        });

        const reply = await receiveFrame(channel, handshakeTimeoutMs);
        if (!reply) {
          await closeAll('unreachable');
        } else if (reply.t === 'app_refused') {
          setState({ state: 'refused', refusal: reply });
          await closeAll('closed');
        } else if (reply.t === 'app_welcome') {
          const openRelay = reply.openRelay;
          agreedMinor = Math.min(
            ownApi.minor,
            reply.api.minor,
            ready.t === 'app_ready' ? ready.api.minor : 0,
          );
          setState({
            state: 'open',
            you: reply.you,
            way: reply.way,
            route: reply.route,
            // readAppReady passed, so this is the Home box's `app_ready`.
            api: ready.t === 'app_ready' ? ready.api : ownApi,
            ...(ready.t === 'app_ready' && { home: { name: ready.homeBox.name } }),
            ...(reply.start ? { start: reply.start } : {}),
            ...(openRelay ? { openRelay } : {}),
          });
          try {
            options.onWelcome?.({ openRelay: openRelay ?? null });
          } catch {
            // ignore callback errors
          }
          scheduleKeepalive();

          const activeChannel = channel;
          void (async () => {
            try {
              while (!closed) {
                const frame = await receiveFrame(activeChannel, undefined, true);
                if (frame === null) break;
                switch (frame.t) {
                  case 'ping':
                    void sendFrame({ t: 'pong', n: frame.n }).catch(() => {});
                    break;
                  case 'pong': {
                    const hit = pendingPings.get(frame.n);
                    if (hit) {
                      pendingPings.delete(frame.n);
                      hit();
                    }
                    break;
                  }
                  case 'result': {
                    const p = pendingCalls.get(frame.id);
                    if (p) {
                      clearTimeout(p.timer);
                      pendingCalls.delete(frame.id);
                      p.resolve(frame.result);
                    }
                    break;
                  }
                  case 'live': {
                    if (frame.seq > expectedLiveSeq) {
                      emitLive({ type: 'read_again', why: 'gap' });
                    }
                    expectedLiveSeq = Math.max(expectedLiveSeq, frame.seq + 1);
                    const message = readHomeLive(frame.message);
                    if (message) {
                      emitLive({ type: 'message', seq: frame.seq, message });
                    }
                    break;
                  }
                  case 'bye':
                    await closeAll(frame.reason);
                    return;
                  default:
                    break;
                }
              }
            } catch {
              // Pipe or channel failed.
            } finally {
              await closeAll('unreachable');
            }
          })();
        } else {
          await closeAll('closed');
        }
      }
    }
  } catch {
    await closeAll('unreachable');
  }

  /**
   * One call; with `attached`, its bytes follow it as `chunk`s with its id (Bring in's zip), and the wait for its answer
   * starts once the last one is sent. An answer that comes before then (a refusal) stops the sending; so do `signal`
   * and `HOME_CALL_BYTES_SEND_MS` passing with bytes still to send (the call is then `unreachable`).
   */
  async function callWith<N extends HomeCallName>(
    call: N,
    input: HomeCallInput<N>,
    attached: {
      bytes: Uint8Array;
      onSent?: ((sent: number, total: number) => void) | undefined;
      signal?: AbortSignal | undefined;
    } | null,
  ): Promise<HomeCallOutput<N>> {
    if (closed || currentState.state !== 'open' || !channel || attached?.signal?.aborted) {
      throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
    }
    let body: unknown = input ?? {};
    if (Object.hasOwn(INSIGHTS_CALL_SPECS, call)) {
      // Keep microphone data off older boxes and remote paths even if a caller bypasses the app's checks.
      const checked = readCall('home_box', call, body, agreedMinor, HOME_API.minor);
      if (!checked.ok) throw new HomeBoxV2Error(checked.error);
      if (attached) throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['bytes'] });
      if (
        call === 'voice.listen' &&
        (!voiceListenRouteAllowed(options.pipe.route) || !voiceListenRouteAllowed(currentState.route))
      )
        return parseHomeV2Output(call, { ok: true, output: { state: 'unavailable' } });
      body = checked.input;
    }
    const id = randomCallId();
    const startTimer = () =>
      setTimeout(() => {
        pendingCalls.delete(id);
        rejectResult(new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() }));
        // Verify whether the underlying socket died silently so subsequent calls reconnect instead of hanging again.
        if (!closed && currentState.state === 'open') {
          void probeSession(2_000);
        }
      }, callTimeouts[call] ?? callTimeoutMs);
    let rejectResult: (err: Error) => void = () => {};
    const resultPromise = new Promise<Extract<AppFrame, { t: 'result' }>['result']>((resolve, reject) => {
      rejectResult = reject;
      pendingCalls.set(id, { resolve, reject, timer: attached ? undefined : startTimer() });
    });
    // Prevent unhandled rejection if closeAll rejects resultPromise while sendFrame is awaiting and throws.
    resultPromise.catch(() => {});

    const forget = () => {
      const p = pendingCalls.get(id);
      if (p) {
        clearTimeout(p.timer);
        pendingCalls.delete(id);
      }
    };
    /** Stops a call whose bytes didn't all go: it is answered `unreachable`, the rest isn't sent. */
    const giveUp = () => {
      if (!pendingCalls.has(id)) return;
      forget();
      rejectResult(new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() }));
    };
    try {
      await sendFrame({ t: 'call', id, call, input: body });
    } catch (err) {
      forget();
      throw err;
    }
    if (attached) {
      const { bytes, onSent, signal } = attached;
      const sendTimer = setTimeout(giveUp, HOME_CALL_BYTES_SEND_MS);
      // Stopping counts until the answer, the wait for it after the last chunk too.
      signal?.addEventListener('abort', giveUp, { once: true });
      void resultPromise.finally(() => signal?.removeEventListener('abort', giveUp)).catch(() => {});
      // The bytes go on their own: a pipe that stalls then fails the call by its timer, not by never answering.
      void (async () => {
        try {
          for (let seq = 0, at = 0; ; seq++) {
            // Stopped, answered already (refused before the bytes were all there) or given up: the rest isn't wanted.
            // An empty last chunk ends the upload, so the box lets go of it now rather than at its own timer.
            if (signal?.aborted) giveUp();
            if (!pendingCalls.has(id)) {
              await sendFrame({ t: 'chunk', id, seq, last: true, data: '' });
              return;
            }
            const end = Math.min(bytes.byteLength, at + HOME_LINK_CHUNK_BYTES);
            const last = end >= bytes.byteLength;
            await sendFrame({ t: 'chunk', id, seq, last, data: encodeBase64(bytes.subarray(at, end)) });
            // A chunk taken is the session alive: a slow upload isn't a silent session for the keepalive.
            lastActivityMs = Date.now();
            at = end;
            onSent?.(at, bytes.byteLength);
            if (last) break;
          }
          const p = pendingCalls.get(id);
          if (p) p.timer = startTimer();
        } catch {
          giveUp();
        } finally {
          clearTimeout(sendTimer);
        }
      })();
    }

    const result = await resultPromise;
    return parseHomeV2Output(call, result);
  }

  return {
    box: options.box,
    state: () => currentState,
    onState(listener) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    call: (call, input) => callWith(call, input, null),
    callWithBytes: (call, input, bytes, onSent, signal) => callWith(call, input, { bytes, onSent, signal }),
    onLive(listener) {
      liveListeners.add(listener);
      return () => {
        liveListeners.delete(listener);
      };
    },
    passkeyContext: () => (currentState.state === 'open' ? passkeyContext : null),
    probe: probeSession,
    lastActivityAt: () => lastActivityMs,
    close: () => closeAll('closed'),
  };
}

function closedUnreachableSession(box: string): HomeAppSession {
  const closedState: HomeSessionState = { state: 'closed', why: 'unreachable' };
  return {
    box,
    state: () => closedState,
    onState: () => () => {},
    call: async () => {
      throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() } as HomeError);
    },
    onLive: () => () => {},
    close: async () => {},
  };
}

/**
 * Tries routes in `reach` with staggered parallel racing (`staggerMs`, default 150 ms): route 0 gets a head start, and
 * if it hasn't settled in `staggerMs` (or fails immediately), the next route dials in parallel. The first route that
 * completes the sealed session open (or gets an explicit refusal from the Home box) wins; losing routes close cleanly.
 */
export async function openHomeAppSession(options: OpenHomeAppSessionOptions): Promise<HomeAppSession> {
  const { reach, openRoute, staggerMs = 150, onWinningReach, ...rest } = options;
  if (reach.length === 0) return closedUnreachableSession(options.box);

  // Strictly sequential fallback when only one route or racing disabled.
  if (reach.length === 1 || staggerMs <= 0) {
    for (const candidate of reach) {
      let pipe: HomeSealedPipe;
      try {
        pipe = await openRoute(options.box, candidate);
      } catch {
        continue;
      }
      const session = await openHomeAppSessionOverPipe({ ...rest, pipe });
      const st = session.state();
      if (st.state === 'open' || st.state === 'refused') {
        onWinningReach?.(candidate);
        return session;
      }
      await session.close().catch(() => {});
    }
    return closedUnreachableSession(options.box);
  }

  return new Promise<HomeAppSession>((resolve) => {
    let settled = false;
    let nextIndex = 0;
    let remaining = reach.length;
    let staggerTimer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (staggerTimer !== null) {
        clearTimeout(staggerTimer);
        staggerTimer = null;
      }
    };

    const finish = (session: HomeAppSession, winner?: HomeBoxReach) => {
      if (settled) {
        void session.close().catch(() => {});
        return;
      }
      settled = true;
      clearTimer();
      if (winner) onWinningReach?.(winner);
      resolve(session);
    };

    const startNext = () => {
      if (settled || nextIndex >= reach.length) return;
      const candidate = reach[nextIndex++];
      if (!candidate) return;
      if (nextIndex < reach.length) {
        clearTimer();
        staggerTimer = setTimeout(() => {
          staggerTimer = null;
          startNext();
        }, staggerMs);
      }
      void (async () => {
        let pipe: HomeSealedPipe | null = null;
        try {
          pipe = await openRoute(options.box, candidate);
          if (settled) {
            await pipe.close().catch(() => {});
            return;
          }
          const session = await openHomeAppSessionOverPipe({ ...rest, pipe });
          const st = session.state();
          if (st.state === 'open' || st.state === 'refused') {
            finish(session, candidate);
            return;
          }
          await session.close().catch(() => {});
        } catch {
          await pipe?.close().catch(() => {});
        }
        remaining -= 1;
        if (settled) return;
        if (remaining === 0) {
          finish(closedUnreachableSession(options.box));
        } else if (nextIndex < reach.length) {
          // This candidate failed fast: start the next candidate immediately without waiting for the stagger timer.
          clearTimer();
          startNext();
        }
      })();
    };

    startNext();
  });
}
