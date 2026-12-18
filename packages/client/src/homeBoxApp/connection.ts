/**
 * The app's connection to one Home box (docs/decisions/home.md): the person's own sealed session, opened over the first
 * way that works (`HomeBoxEntry.reach`), opened again when it drops, and closed when the Home box turns the person
 * away. The screens read its state and its live messages; a new session after the first tells them to read again.
 */
import type {
  AppHelloStart,
  AppRefused,
  AppWelcomeStart,
  HomeApiVersion,
  HomeRoute,
  Lang,
  PeerIdString,
} from '@whombat/home-api/v2';
import type { Identity, InitiatorOptions } from '@whombat/secure-channel';
import { type HomePasskeyMaker, openHomeAppSession } from '../homeBox/v2/app-session';
import type { HomeBoxReach } from '../homeBox/v2/boxes';
import type { HomeAppSession, HomeLiveEvent, HomeRouteOpener, HomeSessionState } from '../homeBox/v2/session';
import type { OpenRelayMemory } from '../session/open';
import { HOME_ROUTE_STAGGER_MS, orderHomeBoxReach, preferredHomeRouteKey, rememberHomeRoute } from './routes';

export type HomeConnectionState =
  | { phase: 'connecting' }
  | {
      phase: 'open';
      you: Extract<HomeSessionState, { state: 'open' }>['you'];
      route: HomeRoute;
      /** The Home API the Home box speaks: Automations and scenes only from 2.1. */
      api: HomeApiVersion;
      /** The way that opened: through which Whombat, or the home network. */
      reach: HomeBoxReach | null;
      /** Initial start-screen reads delivered with `app_welcome` (Home API 2.18+). */
      start?: AppWelcomeStart;
    }
  /** The Home box said no; nothing is tried again until the person does (`retry`). */
  | { phase: 'refused'; refusal: AppRefused }
  /**
   * Not open: no way reached it (`unreachable`, also with no way to try), or the session ended. `removed` is final;
   * otherwise the next try is at `retryAt`, or null when there is nothing to try.
   */
  | {
      phase: 'closed';
      why: Extract<HomeSessionState, { state: 'closed' }>['why'];
      since: string;
      retryAt: string | null;
    };

export interface HomeConnection {
  readonly box: string;
  state(): HomeConnectionState;
  subscribe(listener: () => void): () => void;
  /** The open session, or null. */
  session(): HomeAppSession | null;
  onLive(listener: (event: HomeLiveEvent) => void): () => void;
  /** Try now (after a refusal, or without waiting for the next try). */
  retry(): void;
  /**
   * Checks whether an open session is still alive over the current network path (e.g. after returning from background
   * or switching networks). If dead, drops the socket and reconnects immediately.
   */
  probe?(timeoutMs?: number): Promise<boolean>;
  /**
   * Notifies the connection that the device switched networks (e.g. Wi-Fi ↔ cellular): probes an open session and
   * immediately retries a closed/backing-off session with the new network's route order.
   */
  onNetworkChange?(): void;
  /** Epoch milliseconds of the last frame received on the active session, or null when not open. */
  lastActivityAt?(): number | null;
  /**
   * Try now with a passkey in the hello, once (“Sign in with your passkey” on a Home box that doesn't know this device
   * yet): `open` when it let this device in, else the Home box's reason (`unknown_key` when no passkey came) or
   * `unreachable`. Rejects with what `make` threw (a dismissed prompt, say); the connection carries on without it.
   */
  signInWithPasskey(make: HomePasskeyMaker): Promise<'open' | AppRefused['reason'] | 'unreachable'>;
  close(): void;
}

export interface HomeConnectionOptions {
  box: PeerIdString;
  /** The ways to try now, in order; read at each try. */
  reach: () => readonly HomeBoxReach[];
  openRoute: HomeRouteOpener;
  /** The app's own key for Home (never a Whombat key). */
  identity: () => Promise<Identity>;
  appKind: 'phone' | 'browser';
  appVersion: string;
  lang?: () => Lang;
  device?: string;
  makePasskey?: HomePasskeyMaker;
  /** How long to wait before each try again; the last one repeats. */
  retryDelaysMs?: readonly number[];
  now?: () => Date;
  handshakeTimeoutMs?: number;
  callTimeoutMs?: number;
  /** Periodic keepalive ping interval (ms) when idle; 0 or omitted disables background pings. */
  keepaliveMs?: number;
  /** Head start (ms) before racing secondary routes in parallel (default `HOME_ROUTE_STAGGER_MS` = 150 ms). */
  staggerMs?: number;
  /** Current device network hint used to skip private LAN routes on cellular and remember last working route per network. */
  network?: () => { readonly cellular: boolean; readonly key: string | null } | null;
  /** Fast-start request sent in `app_hello.start` on Home API 2.18+ (`false` disables; default `{}`). */
  start?: AppHelloStart | false;
  /** Per-box open-route relay URLs updated only after an authenticated `app_welcome`. */
  openRelays?: OpenRelayMemory;
  crypto?: InitiatorOptions['crypto'];
}

const DEFAULT_RETRY_MS = [2_000, 5_000, 15_000, 30_000, 60_000] as const;

export function createHomeConnection(options: HomeConnectionOptions): HomeConnection {
  const now = options.now ?? (() => new Date());
  const delays = options.retryDelaysMs?.length ? options.retryDelaysMs : DEFAULT_RETRY_MS;
  const listeners = new Set<() => void>();
  const liveListeners = new Set<(event: HomeLiveEvent) => void>();
  let state: HomeConnectionState = { phase: 'connecting' };
  let current: HomeAppSession | null = null;
  let offSession: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let opened = 0;
  let closed = false;
  let generation = 0;
  /** A passkey for the next try only. */
  let once: HomePasskeyMaker | null = null;

  const set = (next: HomeConnectionState) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const emit = (event: HomeLiveEvent) => {
    for (const listener of [...liveListeners]) listener(event);
  };
  const dropSession = () => {
    for (const off of offSession) off();
    offSession = [];
    const old = current;
    current = null;
    if (old) void old.close().catch(() => {});
  };
  const schedule = (why: Extract<HomeConnectionState, { phase: 'closed' }>['why']) => {
    if (closed) return;
    if (why === 'removed') {
      set({ phase: 'closed', why, since: now().toISOString(), retryAt: null });
      return;
    }
    const wait = delays[Math.min(attempt, delays.length - 1)] ?? 60_000;
    attempt += 1;
    set({
      phase: 'closed',
      why,
      since: now().toISOString(),
      retryAt: new Date(now().getTime() + wait).toISOString(),
    });
    timer = setTimeout(() => {
      timer = null;
      void open();
    }, wait);
  };

  const open = async () => {
    if (closed) return;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const mine = ++generation;
    dropSession();
    if (state.phase !== 'connecting') set({ phase: 'connecting' });
    const rawReach = [...options.reach()];
    if (rawReach.length === 0) {
      schedule('unreachable');
      return;
    }
    const net = options.network?.() ?? null;
    const reach = orderHomeBoxReach(rawReach, {
      cellular: net?.cellular === true,
      preferredKey: preferredHomeRouteKey(options.box, net?.key ?? null),
    });
    let identity: Identity;
    try {
      identity = await options.identity();
    } catch {
      if (mine === generation) schedule('unreachable');
      return;
    }
    let winningReach: HomeBoxReach | null = null;
    const makePasskey = once ?? options.makePasskey;
    once = null;
    const session = await openHomeAppSession({
      box: options.box,
      reach,
      openRoute: options.openRoute,
      staggerMs: options.staggerMs ?? HOME_ROUTE_STAGGER_MS,
      onWinningReach: (way) => {
        winningReach = way;
      },
      identity,
      appKind: options.appKind,
      appVersion: options.appVersion,
      ...(options.lang && { lang: options.lang() }),
      ...(options.device && { device: options.device }),
      ...(makePasskey && { makePasskey }),
      ...(options.handshakeTimeoutMs !== undefined && { handshakeTimeoutMs: options.handshakeTimeoutMs }),
      ...(options.callTimeoutMs !== undefined && { callTimeoutMs: options.callTimeoutMs }),
      ...(options.keepaliveMs !== undefined && { keepaliveMs: options.keepaliveMs }),
      ...(options.start !== undefined && { start: options.start }),
      ...(options.openRelays && {
        onWelcome: ({ openRelay }) => options.openRelays?.set(options.box, openRelay),
      }),
      ...(options.crypto && { crypto: options.crypto }),
    }).catch(() => null);
    if (closed || mine !== generation) {
      void session?.close().catch(() => {});
      return;
    }
    if (!session) {
      schedule('unreachable');
      return;
    }
    const st = session.state();
    if (st.state === 'refused') {
      void session.close().catch(() => {});
      set({ phase: 'refused', refusal: st.refusal });
      return;
    }
    if (st.state !== 'open') {
      void session.close().catch(() => {});
      schedule(st.state === 'closed' ? st.why : 'unreachable');
      return;
    }
    if (winningReach) {
      rememberHomeRoute(options.box, net?.key ?? null, winningReach);
    }
    current = session;
    attempt = 0;
    opened += 1;
    offSession = [
      session.onLive((event) => emit(event)),
      session.onState((next) => {
        if (current !== session) return;
        if (next.state === 'closed') {
          dropSession();
          // A new role is a new session at once; anything else waits its turn.
          if (next.why === 'role_changed') {
            void open();
            return;
          }
          schedule(next.why);
        } else if (next.state === 'refused') {
          dropSession();
          set({ phase: 'refused', refusal: next.refusal });
        }
      }),
    ];
    set({
      phase: 'open',
      you: st.you,
      route: st.route,
      api: st.api,
      reach: winningReach,
      ...(st.start ? { start: st.start } : {}),
    });
    // The screens read again after any session but the first: what changed while it was down never came.
    if (opened > 1) emit({ type: 'read_again', why: 'reopened' });
  };

  void open();

  return {
    box: options.box,
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    session: () => current,
    onLive(listener) {
      liveListeners.add(listener);
      return () => {
        liveListeners.delete(listener);
      };
    },
    retry() {
      if (closed) return;
      attempt = 0;
      void open();
    },
    async probe(timeoutMs = 2_500) {
      if (closed || !current) return false;
      const target = current;
      const alive = (await target.probe?.(timeoutMs)) ?? true;
      if (!alive && !closed && current === target) {
        dropSession();
        attempt = 0;
        void open();
      }
      return alive;
    },
    onNetworkChange() {
      if (closed) return;
      if (state.phase === 'open' && current) {
        void (async () => {
          const target = current;
          const alive = (await target?.probe?.(2_000)) ?? true;
          if (!alive && !closed && current === target) {
            dropSession();
            attempt = 0;
            void open();
          }
        })();
        return;
      }
      if (state.phase === 'closed' && state.why !== 'removed') {
        attempt = 0;
        void open();
      }
    },
    lastActivityAt: () => current?.lastActivityAt?.() ?? null,
    async signInWithPasskey(make) {
      if (closed) return 'unreachable';
      attempt = 0;
      let thrown: { error: unknown } | null = null;
      once = async (ctx) => {
        try {
          return await make(ctx);
        } catch (error) {
          thrown = { error };
          return undefined;
        }
      };
      await open();
      once = null;
      if (thrown) throw (thrown as { error: unknown }).error;
      const now = state as HomeConnectionState;
      return now.phase === 'open' ? 'open' : now.phase === 'refused' ? now.refusal.reason : 'unreachable';
    },
    close() {
      if (closed) return;
      closed = true;
      generation += 1;
      if (timer) clearTimeout(timer);
      timer = null;
      dropSession();
      listeners.clear();
      liveListeners.clear();
    },
  };
}
