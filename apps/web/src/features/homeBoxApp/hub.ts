/**
 * The person's Home boxes in the web app (docs/decisions/home.md): the Home boxes this browser joined itself, each
 * reached through its own Link or, on request, directly on the home network. One object per
 * app, so the name's menu, the Home box's pages and invites read the same list. The move from Home Assistant also asks
 * the person's own Whombats, over the app's own sessions with them, which Home Assistants they reach (`haWhombats`).
 */

import {
  answersHaHandOver,
  assistantDiscoverable,
  type HaWhombatSource,
  type HomeBoxEntry,
  type HomeBoxReach,
  type HomeSealedPipe,
  haHandOverWhombats,
  homeBoxEntries,
  homeV2Lang,
} from '@whombat/client/home-box/v2';
import {
  type BringPasskeys,
  createHomeConnection,
  type HomeAssistanceSource,
  type HomeConnection,
  type HomeHandoverRehearsal,
  type HomeIdentityStore,
  type HomeInvite,
  type HomeSeen,
  homeAppApi,
  homeConnectionOpening,
  homeRouteOpener,
  type InviteThroughOutcome,
  inviteDirectly,
  joinCodeOf,
  localDialogueAllowed,
  localSpeechAllowed,
  memoryOwnHomeBoxStore,
  type OwnHomeBox,
  type OwnHomeBoxStore,
  type OwnLinkRead,
  ownHomeBoxWithLink,
  ownLinkHostOf,
  type PeerIdString,
} from '@whombat/client/home-box-app';
import type { HomeMigrateWhombat } from '@whombat/client/home-box-app/react';
import type { ApplianceSession, OpenRelayMemory, RelaySocketFactory } from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import type { WebSocketLike } from '@whombat/secure-channel';
import { forgetHomeKept } from './homeKept';
import { privateHomeAddress } from './homeLanAddress';
import { disableHomeWebPush } from './homeNotify';
import { onWebHomeCacheWipe } from './startCacheWipe';
import { claimWarmWebHomeConnection, dropWarmWebHome } from './warmPool';

/** An invite used straight at the Home box's own address (`invite.host`), from anywhere. */
export interface HomeInviteDirectInput {
  invite: HomeInvite;
}

export interface HomeBringSide {
  endpoint: string | null;
  passkeys?: BringPasskeys;
}

export interface HomeBoxHub {
  subscribe(listener: () => void): () => void;
  /** The person's Home boxes, each once (stable between changes). */
  entries(): readonly HomeBoxEntry[];
  /** The browser's own session with a Home box, made the first time it is asked for. */
  connection(box: string): HomeConnection | null;
  /** Try just the address entered by the resident. A speech session stays separate and never retries over Link. */
  connectLocal?(
    box: string,
    address: string,
    purpose: 'home' | 'speech',
    signal: AbortSignal,
  ): Promise<HomeConnection | null>;
  /**
   * What the browser just saw of a home, from the session it already holds (none is opened for this), and when it last
   * had one open; null when it holds none and never saw it. Stable between changes; `subscribeSeen` tells when. A hub
   * without it (a made-up one) is read through `connection`.
   */
  seen?(box: string): HomeSeen | null;
  subscribeSeen?(listener: () => void): () => void;
  /** Opens the browser's session with each home a way may reach, so the name menu can say how each one is. */
  look?(): void;
  /** Use an owner's invite straight at the Home box's own address. */
  inviteDirect(input: HomeInviteDirectInput): Promise<InviteThroughOutcome>;
  /** The owner read or switched the Home box's own Link: this browser keeps whether it's on and its address. */
  heardOwnLink(box: string, link: Pick<OwnLinkRead, 'on' | 'host'>): void;
  /** What the person reads out to the owner while their join waits. */
  joinCode(): Promise<string>;
  /** This browser joined a Home box (or stops listing it). */
  remember(box: OwnHomeBox): void;
  /** The name a home has now, kept in this browser's list where the home stands. */
  rename(box: string, name: string): void;
  forget(box: string): void;
  /** Ask subscribers to re-read the list. */
  refresh(): void;
  /** Open a Home box's pages, or a Whombat (a page in it). */
  open(box: string, path?: string): void;
  openWhombat(device: string, path?: string): void;
  /**
   * The person's own Whombats the move from Home Assistant asks now: those the app holds an open session with that
   * answer it (stable between changes; `subscribe` tells when it changes).
   */
  haWhombats(): readonly HomeMigrateWhombat[];
  /**
   * The person's Whombats for their assistant's discovery (`assistantDiscoverable`): those a question may go to
   * (`mayAskWhombat`), and those this app is let in at that are away or a member's, each with its PeerId, so discovery
   * shows them as they are instead of offering to connect them again. Only `mayAskWhombat` ones are ever asked.
   */
  assistantSources?(): readonly HaWhombatSource[];
  /**
   * For what comes along from the person's own Whombat to a home: this app's key in its sessions with their Whombats, which
   * the passkey's challenge names, and the passkeys to use (the browser's own when left out). None where the app holds no
   * session with a Whombat.
   */
  readonly bring?: HomeBringSide | null;
  /**
   * Whether `haWhombats` may still grow: the app doesn't know the person's Whombats yet, or is still opening its
   * session with one they may own (`haWhombatConnecting`).
   */
  haLooking(): boolean;
  /** Opens the app's sessions with the person's own Whombats for a while, so the move can ask them. */
  holdWhombats(): void;
  /**
   * A handover rehearsal for a Home box, where the app was handed one. Only fixture mode has one: Home API 2.13 has no
   * call for it, so the browser's own hub never offers it and a live Home box never shows the owner's handover page.
   */
  handover?(box: string): HomeHandoverRehearsal | null;
  /**
   * Optional help for a Home box, where the app was handed it. Only fixture mode has it: Home API 2.13 offers neither
   * the local help nor its manual editor, so the browser's own hub never has it and a live Home box shows no entry.
   */
  assistance?(box: string): HomeAssistanceSource | null;
}

export interface HomeBoxHubOptions {
  identity: HomeIdentityStore;
  own?: OwnHomeBoxStore;
  open: (box: string, path?: string) => void;
  openWhombat: (device: string, path?: string) => void;
  refresh?: () => void;
  lang?: () => string | null | undefined;
  appVersion: string;
  /** What the browser calls itself to the others (“Firefox on a Mac”). */
  deviceName: () => string;
  /** The person's Whombats with the app's session to each (null while it holds none); none on a page without them. */
  whombats?: () => readonly HaWhombatSource[];
  /** Told when `whombats()` changes (a session opened or closed). */
  subscribeWhombats?: (listener: () => void) => () => void;
  /** Whether the app knows the person's Whombats yet (false while it is still starting its sessions with them). */
  whombatsKnown?: () => boolean;
  /** Opens the app's sessions with the person's own Whombats for a while. */
  holdWhombats?: () => void;
  /** This browser's key in its sessions with the person's Whombats. */
  bring?: HomeBringSide;
  /** Opens a WebSocket to a Home box's own address (`wss://<host>/<channel>`); the browser's own unless a test's. */
  ownAddressSocket?: (url: string) => WebSocketLike;
  /** The hosted page's dedicated socket, for an explicit connection to an already paired home only. */
  openLan?: (address: string, signal: AbortSignal) => Promise<HomeSealedPipe>;
  /** Opens a WebSocket to Whombat's relay (the open route by the Home box's PeerId); the browser's own unless a test's. */
  relaySocket?: RelaySocketFactory;
  /** Per-box open-route relay URLs remembered from authenticated `app_welcome` frames. */
  openRelays?: OpenRelayMemory;
  now?: () => Date;
}

/**
 * Whether the move may ask a Whombat in a moment, so it waits for it (`HaWhombatSource.connecting`): nobody said it is
 * someone else's, and this tab is still opening its session with it, hasn't one open while the summary (maybe another
 * tab's) says it is open, or doesn't know yet whose it is. `session` is this tab's own session with it, if any.
 */
export function haWhombatConnecting(
  summary: Pick<WhombatPoolSnapshot, 'status' | 'viewerRole'>,
  session: Pick<ApplianceSession, 'state'> | null,
): boolean {
  if (summary.viewerRole === 'member') return false;
  const here = session?.state().status ?? null;
  if (here === 'idle' || here === 'connecting' || summary.status === 'connecting') return true;
  return summary.status === 'open' && (here !== 'open' || summary.viewerRole === null);
}

/** Interval between keepalive pings on idle browser Home sessions (stays well below relay idle timeouts). */
const WEB_HOME_KEEPALIVE_MS = 45_000;

/** The hub over this browser's own list of Home boxes. */
export function createHomeBoxHub(options: HomeBoxHubOptions): HomeBoxHub {
  const own = options.own ?? memoryOwnHomeBoxStore();
  const listeners = new Set<() => void>();
  const connections = new Map<string, HomeConnection>();
  let detachWakeListeners: (() => void) | null = null;
  const checkWakeConnections = () => {
    for (const conn of connections.values()) conn.onNetworkChange?.();
  };
  const ensureWakeListeners = () => {
    if (detachWakeListeners || typeof window === 'undefined' || typeof document === 'undefined') return;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkWakeConnections();
    };
    const onOnline = () => {
      checkWakeConnections();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    detachWakeListeners = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      detachWakeListeners = null;
    };
  };
  const seenListeners = new Set<() => void>();
  // When each home's session was last open, and the rows' view of it, made again only when its session changes.
  const lastOpen = new Map<string, string>();
  const seenCache = new Map<string, HomeSeen>();
  const nowIso = () => (options.now?.() ?? new Date()).toISOString();
  const watch = (box: string, connection: HomeConnection) => {
    connection.subscribe(() => {
      if (connection.state().phase === 'open') lastOpen.set(box, nowIso());
      seenCache.delete(box);
      for (const l of [...seenListeners]) l();
    });
  };
  let cache: readonly HomeBoxEntry[] | null = null;
  let haCache: {
    sources: readonly HaWhombatSource[];
    minors: readonly (number | null)[];
    list: readonly HomeMigrateWhombat[];
  } = { sources: [], minors: [], list: [] };

  const changed = () => {
    cache = null;
    for (const l of [...listeners]) l();
  };
  const lang = () => homeV2Lang(options.lang?.() ?? null);

  const read = () => {
    if (cache) return cache;
    cache = homeBoxEntries({ own: own.list(), app: 'web' });
    return cache;
  };

  own.subscribe(changed);
  options.subscribeWhombats?.(changed);

  const haWhombats = () => {
    const usable = (options.whombats?.() ?? []).filter(answersHaHandOver);
    // A session that opens again on an updated Whombat speaks a newer minor (Home Assistant's folder from 138).
    const minors = usable.map((w) => {
      const state = w.session.state();
      return state.status === 'open' ? state.info.protocol.minor : null;
    });
    const same =
      usable.length === haCache.sources.length &&
      usable.every((w, i) => {
        const had = haCache.sources[i];
        return (
          had?.device === w.device &&
          had.name === w.name &&
          had.session === w.session &&
          haCache.minors[i] === minors[i]
        );
      });
    if (!same) haCache = { sources: usable, minors, list: haHandOverWhombats(usable, options.lang) };
    return haCache.list;
  };

  const openLink = homeRouteOpener({
    ownLink: {
      ...(options.ownAddressSocket && { ownAddressSocket: options.ownAddressSocket }),
      ...(options.relaySocket && { relaySocket: options.relaySocket }),
      ...(options.openRelays && { openRelays: options.openRelays }),
    },
  });
  const makeConnection = (
    box: string,
    local?: {
      reach: Extract<HomeBoxReach, { route: 'home_network' }>;
      signal: AbortSignal;
      speech: boolean;
    },
  ) => {
    // The address is good for one attempt. On a later network change a personal page resumes its usual
    // routes. A speech-only connection has no second route, even if a caller retries it.
    let first = local?.reach;
    return createHomeConnection({
      box: box as PeerIdString,
      reach: () => {
        if (first) {
          const way = first;
          first = undefined;
          return [way];
        }
        return local?.speech ? [] : (read().find((e) => e.box === box)?.reach ?? []);
      },
      openRoute: async (target, way) => {
        if (way.route === 'own_link') return openLink(target, way);
        if (!local || !options.openLan || local.signal.aborted || target !== box || way !== local.reach)
          throw new Error('Local connection cancelled');
        return options.openLan(way.address, local.signal);
      },
      identity: () => options.identity.get(),
      appKind: 'browser',
      appVersion: options.appVersion,
      lang,
      keepaliveMs: WEB_HOME_KEEPALIVE_MS,
      ...(local?.speech && { start: false }),
      ...(options.openRelays && !local?.speech && { openRelays: options.openRelays }),
      ...(options.now && { now: options.now }),
    });
  };

  const connectLocal: NonNullable<HomeBoxHub['connectLocal']> = async (box, typed, purpose, signal) => {
    const address = privateHomeAddress(typed);
    const paired = own.list().find((b) => b.box === box);
    const source = connections.get(box);
    if (!address || !paired || !source || signal.aborted) return null;
    const before = source.state();
    const speech = purpose === 'speech';
    if (speech && (!localDialogueAllowed(before) || before.route !== 'own_link')) return null;
    const current = before.phase === 'open' ? homeAppApi(() => source.session()).reviewSession?.() : null;
    const valid = () => {
      const now = source.state();
      return (
        connections.get(box) === source &&
        own.list().some((b) => b.box === box) &&
        (before.phase === 'open'
          ? current?.()
          : now.phase === 'connecting' || (now.phase === 'closed' && now.why !== 'removed'))
      );
    };
    if (!valid()) return null;

    // Keep an existing session usable until the pinned handshake has actually succeeded. A cancelled
    // attempt, removal, sign-out or a different session opening meanwhile can never replace it.
    const request = new AbortController();
    const cancel = () => request.abort();
    const recheck = () => {
      if (!valid()) cancel();
    };
    signal.addEventListener('abort', cancel);
    const off = [source.subscribe(recheck), own.subscribe(recheck), onWebHomeCacheWipe(cancel)];
    const local = makeConnection(box, {
      reach: { route: 'home_network', address, handle: paired.handle },
      signal: request.signal,
      speech,
    });
    try {
      await homeConnectionOpening(local)();
      const state = local.state();
      if (
        request.signal.aborted ||
        !valid() ||
        state.phase !== 'open' ||
        state.route !== 'home_network' ||
        state.reach?.route !== 'home_network' ||
        (before.phase === 'open' &&
          (state.you.person !== before.you.person || state.you.role !== before.you.role)) ||
        (speech && !localSpeechAllowed(state))
      ) {
        local.close();
        return null;
      }
    } finally {
      signal.removeEventListener('abort', cancel);
      for (const unsubscribe of off) unsubscribe();
    }
    if (!speech) {
      // Stop any local recording on sign-out, including when another tab signs out. Once this session
      // ends, the connection only has the usual automatic routes.
      const session = local.session();
      if (session) {
        const stop = onWebHomeCacheWipe(() => void session.close());
        session.onState(stop);
      }
      connections.set(box, local);
      source.close();
      watch(box, local);
      seenCache.delete(box);
      changed();
      for (const listener of [...seenListeners]) listener();
    }
    return local;
  };

  const hub: HomeBoxHub = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    entries: () => read(),
    ...(options.openLan && { connectLocal }),
    connection(box) {
      const found = connections.get(box);
      if (found) return found;
      if (!read().some((e) => e.box === box)) return null;
      const made =
        (!options.ownAddressSocket && !options.relaySocket ? claimWarmWebHomeConnection(box) : null) ??
        makeConnection(box);
      connections.set(box, made);
      ensureWakeListeners();
      watch(box, made);
      return made;
    },
    seen(box) {
      const cached = seenCache.get(box);
      if (cached) return cached;
      const held = connections.get(box);
      const lastSeen = lastOpen.get(box) ?? null;
      if (!held && !lastSeen) return null;
      const st = held?.state() ?? null;
      if (st?.phase === 'open') lastOpen.set(box, nowIso());
      const view: HomeSeen = {
        phase: st?.phase ?? null,
        route: st?.phase === 'open' ? (st.reach?.route ?? null) : null,
        lastSeen: lastOpen.get(box) ?? null,
      };
      seenCache.set(box, view);
      return view;
    },
    subscribeSeen(listener) {
      seenListeners.add(listener);
      return () => {
        seenListeners.delete(listener);
      };
    },
    look() {
      for (const entry of read()) {
        if (entry.state === 'ready' && entry.reach.length > 0) hub.connection(entry.box);
      }
    },
    async inviteDirect(input) {
      const host = ownLinkHostOf(input.invite.host);
      if (!host) return { ok: false, error: { code: 'unreachable', since: new Date().toISOString() } };
      return inviteDirectly({
        transport: {
          ownLink: { peerId: input.invite.box, host },
          ...(options.ownAddressSocket && { ownAddressSocket: options.ownAddressSocket }),
          ...(options.relaySocket && { relaySocket: options.relaySocket }),
          ...(options.openRelays && { openRelays: options.openRelays }),
        },
        invite: input.invite,
        identity: await options.identity.get(),
        joiner: { kind: 'browser', device: options.deviceName() },
        ...(options.lang && { lang: options.lang }),
      });
    },
    heardOwnLink(box, link) {
      const entry = read().find((e) => e.box === box);
      if (!entry) return;
      const next = ownHomeBoxWithLink(
        own.list().find((b) => b.box === box),
        entry,
        link,
        options.now?.() ?? new Date(),
      );
      if (next) own.put(next);
    },
    async joinCode() {
      return joinCodeOf(await options.identity.get());
    },
    remember: (box) => own.put(box),
    rename: (box, name) => own.rename(box, name),
    forget(box) {
      own.remove(box);
      // Nobody's assistant choice, folds or hidden lines for a home this browser no longer keeps stay behind.
      forgetHomeKept(box);
      const connection = connections.get(box);
      connections.delete(box);
      if (connections.size === 0) detachWakeListeners?.();
      lastOpen.delete(box);
      seenCache.delete(box);
      dropWarmWebHome(box, hub);
      changed();
      // This browser's messages from it stop first, while the session is still up.
      const session = connection?.session() ?? null;
      void disableHomeWebPush(session && homeAppApi(() => session), box).finally(() => connection?.close());
    },
    refresh() {
      changed();
      options.refresh?.();
    },
    open: (box, path) => options.open(box, path),
    openWhombat: (device, path) => options.openWhombat(device, path),
    haWhombats,
    assistantSources: () => (options.whombats?.() ?? []).filter(assistantDiscoverable),
    ...(options.bring && { bring: options.bring }),
    haLooking: () =>
      options.whombatsKnown?.() === false || (options.whombats?.() ?? []).some((w) => w.connecting === true),
    holdWhombats: () => options.holdWhombats?.(),
  };
  return hub;
}
