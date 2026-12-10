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
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_LINK_CHUNK_BYTES,
  HOME_LINK_FRAME_MAX_BYTES,
  type HomeApiVersion,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  type Lang,
  type PasskeyAssertion,
  type PasskeyEndpoint,
  type PeerIdString,
  readAppReady,
  readHomeLive,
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
  /** Limits for single calls, over `HOME_CALL_TIMEOUT_MS` (a test makes them short). */
  readonly callTimeoutsMs?: Partial<Record<HomeCallName, number>>;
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
}

/**
 * Calls the Home box may take longer than most to answer: adding a Matter device takes up to about 90 s there, and
 * switching the lights off walks each light, some of them slow. Every other call gets `callTimeoutMs`.
 */
export const HOME_CALL_TIMEOUT_MS: Partial<Record<HomeCallName, number>> = {
  'matter.commission': 100_000,
  'lights.off': 60_000,
};

function randomCallId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return encodeBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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
  const callTimeouts = { ...HOME_CALL_TIMEOUT_MS, ...options.callTimeoutsMs };

  let currentState: HomeSessionState = { state: 'connecting' };
  const stateListeners = new Set<(state: HomeSessionState) => void>();
  const liveListeners = new Set<(live: HomeLiveEvent) => void>();
  const pendingCalls = new Map<
    string,
    {
      readonly resolve: (res: Extract<AppFrame, { t: 'result' }>['result']) => void;
      readonly reject: (err: Error) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();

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

  const receiveFrame = async (ch: SecureConnection, timeoutMs?: number): Promise<AppFrame | null> => {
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
      return AppFrame.parse(JSON.parse(decoder.decode(raw)));
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const closeAll = async (why: Extract<HomeSessionState, { state: 'closed' }>['why'] = 'closed') => {
    if (closed) return;
    closed = true;
    failPending(new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' }));
    const ch = channel;
    channel = null;
    if (currentState.state !== 'refused' && currentState.state !== 'closed') {
      setState({ state: 'closed', why });
    }
    if (ch) await ch.close().catch(() => ch.abort(new Error('Home app session closed')));
    await options.pipe.close().catch(() => {});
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
        await sendFrame({
          t: 'app_hello',
          api: ownApi,
          lang: options.lang ?? 'en',
          app: { kind: options.appKind, version: options.appVersion },
          ...(hello ? { passkey: hello.passkey } : {}),
          ...(hello?.passkeyNonce ? { passkeyNonce: hello.passkeyNonce } : {}),
          ...(hello?.passkeyEndpoint ? { passkeyEndpoint: hello.passkeyEndpoint } : {}),
          ...(options.device ? { device: options.device } : {}),
        });

        const reply = await receiveFrame(channel, handshakeTimeoutMs);
        if (!reply) {
          await closeAll('unreachable');
        } else if (reply.t === 'app_refused') {
          setState({ state: 'refused', refusal: reply });
          await closeAll('closed');
        } else if (reply.t === 'app_welcome') {
          setState({
            state: 'open',
            you: reply.you,
            way: reply.way,
            route: reply.route,
            // readAppReady passed, so this is the Home box's `app_ready`.
            api: ready.t === 'app_ready' ? ready.api : ownApi,
            ...(ready.t === 'app_ready' && { home: { name: ready.homeBox.name } }),
          });

          const activeChannel = channel;
          void (async () => {
            try {
              while (!closed) {
                const frame = await receiveFrame(activeChannel);
                if (frame === null) break;
                switch (frame.t) {
                  case 'ping':
                    void sendFrame({ t: 'pong', n: frame.n }).catch(() => {});
                    break;
                  case 'pong':
                    break;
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

  return {
    box: options.box,
    state: () => currentState,
    onState(listener) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    async call<N extends HomeCallName>(call: N, input: HomeCallInput<N>): Promise<HomeCallOutput<N>> {
      if (closed || currentState.state !== 'open' || !channel) {
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      }
      const id = randomCallId();
      const resultPromise = new Promise<Extract<AppFrame, { t: 'result' }>['result']>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingCalls.delete(id);
          reject(new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() }));
        }, callTimeouts[call] ?? callTimeoutMs);
        pendingCalls.set(id, { resolve, reject, timer });
      });
      // Prevent unhandled rejection if closeAll rejects resultPromise while sendFrame is awaiting and throws.
      resultPromise.catch(() => {});

      try {
        await sendFrame({ t: 'call', id, call, input: input ?? {} });
      } catch (err) {
        const p = pendingCalls.get(id);
        if (p) {
          clearTimeout(p.timer);
          pendingCalls.delete(id);
        }
        throw err;
      }

      const result = await resultPromise;
      return parseHomeV2Output(call, result);
    },
    onLive(listener) {
      liveListeners.add(listener);
      return () => {
        liveListeners.delete(listener);
      };
    },
    passkeyContext: () => (currentState.state === 'open' ? passkeyContext : null),
    close: () => closeAll('closed'),
  };
}

/**
 * Tries each route in `reach` in order (`home_network`, then connected `whombat`s, then `own_link`) and returns the
 * first sealed `HomeAppSession` that opens (or returns a refusal from the Home box itself).
 */
export async function openHomeAppSession(options: OpenHomeAppSessionOptions): Promise<HomeAppSession> {
  const { reach, openRoute, ...rest } = options;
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
      return session;
    }
    await session.close().catch(() => {});
  }

  // No route opened: return a closed session handle with `unreachable`.
  const closedState: HomeSessionState = { state: 'closed', why: 'unreachable' };
  return {
    box: options.box,
    state: () => closedState,
    onState: () => () => {},
    call: async () => {
      throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() } as HomeError);
    },
    onLive: () => () => {},
    close: async () => {},
  };
}

/** Helper to stream zip bytes as `chunk` frames for `import.preview` over an open channel (used by zip import). */
export async function sendAppChunks(
  sendFrame: (frame: AppFrame) => Promise<void>,
  callId: string,
  bytes: Uint8Array,
): Promise<void> {
  let seq = 0;
  if (bytes.byteLength === 0) {
    await sendFrame({ t: 'chunk', id: callId, seq: 0, last: true, data: '' });
    return;
  }
  for (let off = 0; off < bytes.byteLength; off += HOME_LINK_CHUNK_BYTES) {
    const end = Math.min(bytes.byteLength, off + HOME_LINK_CHUNK_BYTES);
    const piece = bytes.subarray(off, end);
    await sendFrame({
      t: 'chunk',
      id: callId,
      seq: seq++,
      last: end >= bytes.byteLength,
      data: encodeBase64(piece),
    });
  }
}
