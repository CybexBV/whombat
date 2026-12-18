/**
 * The ways an app opens its sealed session's pipe to a Home box (docs/decisions/home.md):
 * - On the phone, a WebSocket straight to the Home box's app port on the home network (`ws://<ip>:4792/app`);
 * - Through one of the person's Whombats (`tunnel.open`, `tunnel.send`, `homebox:<tunnel>`);
 * - Directly through the Home box's own Link: Whombat's relay by the Home box's PeerId without a ticket (the open route,
 *   Whombat open-route.md), its own-address TLS door (`wss://<host>/<channel>`) a moment later, or Whombat's relay with
 *   a ticket; both relay ways write the `whombat-home/2 <channel>\n` channel preface after `ready`.
 */
import {
  HOME_BOX_PORTS,
  type HomeChannel,
  type HomeRoute,
  homeRelayPreface,
  type TunnelClosedWhy,
} from '@whombat/home-api/v2';
import type { WebSocketLike } from '@whombat/secure-channel';
import type { HomeBoxReach } from '../homeBox/v2/boxes';
import type { HomeRouteOpener, HomeSealedPipe } from '../homeBox/v2/session';
import { dialRelay, type RelaySocket, type RelaySocketFactory, type Ticket } from '../session/connector';
import { openRelayRoute } from '../session/open';

const encoder = new TextEncoder();
const OPEN = 1;

/** The Home box's app session on the home network: a WebSocket at `/app` on its app port. */
export function homeNetworkAppUrl(address: string): string {
  return `ws://${address}:${HOME_BOX_PORTS.app}/app`;
}

/**
 * The Home box's letters on the home network: a WebSocket at `/letters` on its app port, the same sealed letters as its
 * own address's door, so a phone with no Whombat claims or joins it straight (Home API 2.3).
 */
export function homeNetworkLettersUrl(address: string): string {
  return `ws://${address}:${HOME_BOX_PORTS.app}/letters`;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/**
 * An address a person typed for a Home box on their home network (the one its screen shows), or null: only an IPv4
 * address in a private or link-local range, so a typed address can't send the letters anywhere outside the home.
 */
export function homeNetworkAddressOf(typed: string | null | undefined): string | null {
  const text = (typed ?? '').trim();
  if (!IPV4.test(text)) return null;
  const [a, b] = text.split('.').map(Number) as [number, number];
  const home =
    a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  return home ? text : null;
}

export interface OpenHomeNetworkLettersOptions {
  /** The Home box's IPv4 address on the home network. */
  address: string;
  webSocket?: (url: string) => WebSocketLike;
  timeoutMs?: number;
}

/** Opens the Home box's letters straight on the home network (`ws://<address>:4792/letters`). */
export async function openHomeNetworkLettersPipe(
  options: OpenHomeNetworkLettersOptions,
): Promise<HomeSealedPipe> {
  // Only ever an address: anything else would make another URL.
  if (!IPV4.test(options.address)) throw new Error('Not an address on the home network');
  const make = options.webSocket ?? defaultWebSocket;
  const socket = await openWebSocket(
    make,
    homeNetworkLettersUrl(options.address),
    options.timeoutMs ?? 6_000,
  );
  return webSocketHomePipe(socket, 'home_network');
}

/**
 * The Home box's own-address WebSocket URL for one channel (`/app`, `/letters`, `/link`).
 * Accepts either a bare hostname (`linden.whombat.app`) or an explicit origin/URL (for tests).
 * When `claim` is given on `/letters`, appends `?claim=<secret>` for claiming an unclaimed Home box.
 */
export function ownAddressHomeUrl(
  hostOrUrl: string,
  channel: HomeChannel = 'app',
  claim?: string | null,
): string {
  const trimmed = hostOrUrl.trim().replace(/\/+$/, '');
  const suffix = channel === 'letters' && claim ? `?claim=${encodeURIComponent(claim)}` : '';
  if (/^wss?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    return `${parsed.origin}/${channel}${suffix}`;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${parsed.origin}/${channel}${suffix}`;
  }
  return `wss://${trimmed}/${channel}${suffix}`;
}

const CLAIM_SECRET = /^[abcdefghjkmnpqrtvwxy]{6}$/;

/**
 * Extracts `{ host, claim }` from a Home box's own-address claim URL (`https://<host>/c/<6-letter-secret>`), or null
 * when the URL isn't a valid claim link.
 */
export function parseHomeClaimUrl(
  claimUrl: string | null | undefined,
): { host: string; claim: string } | null {
  if (!claimUrl) return null;
  try {
    const parsed = new URL(claimUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const match = /^\/c\/([^/]+)$/.exec(parsed.pathname);
    const claim = match?.[1]?.trim().toLowerCase() ?? '';
    if (!CLAIM_SECRET.test(claim) || !parsed.hostname) return null;
    return { host: parsed.host.toLowerCase(), claim };
  } catch {
    return null;
  }
}

function defaultWebSocket(url: string): WebSocketLike {
  const Ctor = (globalThis as { WebSocket?: new (u: string) => WebSocketLike }).WebSocket;
  if (!Ctor) throw new Error('No WebSocket implementation');
  return new Ctor(url);
}

function defaultRelaySocket(url: string, protocol: string): RelaySocket {
  const Ctor = (globalThis as { WebSocket?: new (u: string, p: string) => RelaySocket }).WebSocket;
  if (!Ctor) throw new Error('No WebSocket implementation');
  return new Ctor(url, protocol);
}

/**
 * A pipe over an open WebSocket that carries only binary messages: each send is one message, each message the Home
 * box's next bytes. Closing either side ends it.
 */
export function webSocketHomePipe(socket: WebSocketLike, route: HomeRoute = 'home_network'): HomeSealedPipe {
  if (socket.readyState !== OPEN) throw new Error('WebSocket is not open');
  socket.binaryType = 'arraybuffer';
  const dataListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<(why: TunnelClosedWhy) => void>();
  const early: Uint8Array[] = [];
  let closed = false;
  const finish = (why: TunnelClosedWhy) => {
    if (closed) return;
    closed = true;
    socket.removeEventListener('message', onMessage);
    socket.removeEventListener('close', onClose);
    socket.removeEventListener('error', onError);
    for (const listener of [...closeListeners]) listener(why);
    closeListeners.clear();
    dataListeners.clear();
  };
  const onMessage = (event: { data: unknown }) => {
    const data = event.data;
    const bytes =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : null;
    if (!bytes) {
      // A text message is not the Home box's: the channel is broken.
      finish('closed');
      socket.close(1003);
      return;
    }
    if (dataListeners.size === 0) early.push(bytes);
    else for (const listener of [...dataListeners]) listener(bytes);
  };
  const onClose = (event: { code?: number }) => finish(event.code === 1000 ? 'closed' : 'unreachable');
  const onError = () => finish('unreachable');
  socket.addEventListener('message', onMessage);
  socket.addEventListener('close', onClose);
  socket.addEventListener('error', onError);
  return {
    route,
    async send(bytes) {
      if (closed) throw new Error('Home box closed the connection');
      socket.send(new Uint8Array(bytes) as Uint8Array<ArrayBuffer>);
    },
    onData(listener) {
      dataListeners.add(listener);
      while (early.length > 0) {
        const next = early.shift();
        if (next) listener(next);
      }
      return () => {
        dataListeners.delete(listener);
      };
    },
    onClose(listener) {
      if (closed) {
        listener('closed');
        return () => {};
      }
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    async close() {
      if (closed) return;
      finish('closed');
      socket.close(1000);
    },
  };
}

/** Opens a WebSocket and waits until it is open, or rejects when it can't within `timeoutMs`. */
export function openWebSocket(
  make: (url: string) => WebSocketLike,
  url: string,
  timeoutMs = 4_000,
): Promise<WebSocketLike> {
  return new Promise((resolve, reject) => {
    let socket: WebSocketLike;
    try {
      socket = make(url);
    } catch (error) {
      reject(error);
      return;
    }
    socket.binaryType = 'arraybuffer';
    const timer = setTimeout(() => {
      cleanup();
      try {
        socket.close();
      } catch {
        // already gone
      }
      reject(new Error('Home box did not answer'));
    }, timeoutMs);
    const onOpen = () => {
      cleanup();
      resolve(socket);
    };
    const onFail = () => {
      cleanup();
      reject(new Error('Home box did not answer'));
    };
    const target = socket as unknown as {
      addEventListener(type: string, listener: () => void): void;
      removeEventListener(type: string, listener: () => void): void;
    };
    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener('open', onOpen);
      target.removeEventListener('error', onFail);
      target.removeEventListener('close', onFail);
    };
    target.addEventListener('open', onOpen);
    target.addEventListener('error', onFail);
    target.addEventListener('close', onFail);
  });
}

export interface OpenOwnAddressHomePipeOptions {
  /** Own address hostname (`linden.whombat.app`) or WebSocket/HTTP origin URL. */
  host: string;
  channel?: HomeChannel;
  /** Unclaimed box claim secret (`?claim=<secret>` on `/letters`). */
  claim?: string | null;
  webSocket?: (url: string) => WebSocketLike;
  timeoutMs?: number;
}

/** Opens a sealed pipe directly to the Home box's own-address TLS door (`wss://<host>/<channel>`). */
export async function openOwnAddressHomePipe(
  options: OpenOwnAddressHomePipeOptions,
): Promise<HomeSealedPipe> {
  const make = options.webSocket ?? defaultWebSocket;
  const url = ownAddressHomeUrl(options.host, options.channel ?? 'app', options.claim);
  const socket = await openWebSocket(make, url, options.timeoutMs ?? 10_000);
  return webSocketHomePipe(socket, 'own_link');
}

export interface OpenRelayHomePipeOptions {
  /** Control admission ticket source for this Home box. */
  ticket: () => Promise<Ticket>;
  channel?: HomeChannel;
  socket?: RelaySocketFactory;
  class?: 'interactive' | 'bulk';
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Opens a sealed pipe to a Home box through Whombat's relay (`whombat-relay.v1`), then writes the channel preface
 * (`whombat-home/2 <channel>\n`) before the caller's Noise handshake starts.
 */
export async function openRelayHomePipe(options: OpenRelayHomePipeOptions): Promise<HomeSealedPipe> {
  const issued = await options.ticket();
  const signal = options.signal ?? new AbortController().signal;
  const pipe = await dialRelay(
    options.socket ?? defaultRelaySocket,
    {
      url: issued.relayUrl,
      ticket: issued.ticket,
      class: options.class ?? 'interactive',
      timeoutMs: options.timeoutMs ?? 10_000,
      signal,
    },
    (socket) => webSocketHomePipe(socket as unknown as WebSocketLike, 'own_link'),
  );
  try {
    await pipe.send(encoder.encode(homeRelayPreface(options.channel ?? 'app')));
    return pipe;
  } catch (error) {
    await pipe.close().catch(() => {});
    throw error;
  }
}

export interface OpenOpenRelayHomePipeOptions {
  /** The Home box's PeerId: the relay hands the stream to the box that carries it. */
  peerId: string;
  /** The relay to open it at; the default relay without one. */
  url?: string | null;
  channel?: HomeChannel;
  socket?: RelaySocketFactory;
  class?: 'interactive' | 'bulk';
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Opens a sealed pipe to a Home box through Whombat's relay by its PeerId, without a ticket (the open route, Whombat
 * open-route.md), then writes the channel preface (`whombat-home/2 <channel>\n`) as on the ticketed relay. A relay that
 * doesn't know the Home box by that PeerId (4404) fails it, and the next way is tried.
 */
export async function openOpenRelayHomePipe(options: OpenOpenRelayHomePipeOptions): Promise<HomeSealedPipe> {
  const pipe = await dialRelay(
    options.socket ?? defaultRelaySocket,
    {
      url: openRelayRoute(options.url).socket,
      to: options.peerId,
      class: options.class ?? 'interactive',
      timeoutMs: options.timeoutMs ?? 10_000,
      signal: options.signal ?? new AbortController().signal,
    },
    (socket) => webSocketHomePipe(socket as unknown as WebSocketLike, 'own_link'),
  );
  try {
    await pipe.send(encoder.encode(homeRelayPreface(options.channel ?? 'app')));
    return pipe;
  } catch (error) {
    await pipe.close().catch(() => {});
    throw error;
  }
}

/** How to reach a Home box directly via its own Link: the open route, its own address, a relay ticket. */
export interface HomeOwnLinkTarget {
  /** Own address hostname (`linden.whombat.app`) or origin URL (`wss://…`, `https://…`). */
  host?: string | null;
  /** Unclaimed box claim secret (`?claim=<secret>` on `/letters`). */
  claim?: string | null;
  /** Relay admission ticket source (when the Home box is in the person's Whombat Link account). */
  ticket?: () => Promise<Ticket>;
  /**
   * The Home box's PeerId: the open route through Whombat's relay is tried first (not with `claim`, which only its own
   * address carries).
   */
  peerId?: string | null;
  /** The relay for the open route; the default relay without one. */
  openRelay?: string | null;
}

/**
 * Starts each attempt `staggerMs` after the one before, or at once when that one failed; the first pipe to open is
 * used and the others are given up (one that opens later is closed). Rejects with the last failure when all failed.
 */
function firstPipe(
  attempts: readonly ((signal: AbortSignal) => Promise<HomeSealedPipe>)[],
  staggerMs: number,
): Promise<HomeSealedPipe> {
  return new Promise((resolve, reject) => {
    const tries: AbortController[] = [];
    let next = 0;
    let failed = 0;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(timer);
      const attempt = attempts[next];
      if (settled || !attempt) return;
      next += 1;
      const controller = new AbortController();
      tries.push(controller);
      attempt(controller.signal).then(
        (pipe) => {
          if (settled) {
            void pipe.close().catch(() => {});
            return;
          }
          settled = true;
          clearTimeout(timer);
          for (const t of tries) if (t !== controller) t.abort();
          resolve(pipe);
        },
        (error: unknown) => {
          if (settled) return;
          failed += 1;
          if (failed === attempts.length) {
            settled = true;
            clearTimeout(timer);
            reject(error);
          } else start();
        },
      );
      if (next < attempts.length) timer = setTimeout(start, staggerMs);
    };
    start();
  });
}

export interface HomeOwnLinkOptions {
  /** Resolves how to reach `box` via its own Link (own address and/or relay ticket). */
  resolve?: (
    box: string,
    reach: Extract<HomeBoxReach, { route: 'own_link' }>,
  ) => Promise<HomeOwnLinkTarget | null> | HomeOwnLinkTarget | null;
  /** WebSocket factory for own-address connections (`wss://<host>/<channel>`). Defaults to `globalThis.WebSocket`. */
  ownAddressSocket?: (url: string) => WebSocketLike;
  /** WebSocket factory for relay connections (`whombat-relay.v1`). Defaults to `globalThis.WebSocket`. */
  relaySocket?: RelaySocketFactory;
  timeoutMs?: number;
}

/**
 * Opens a Home box channel over its own Link: the open route by its PeerId first and its own address a moment later
 * (`HOME_ROUTE_STAGGER_MS`, not after the relay said no), the first to open used; the ticketed relay when both failed.
 */
export async function openHomeOwnLinkPipe(
  target: HomeOwnLinkTarget,
  options: {
    channel?: HomeChannel;
    ownAddressSocket?: (url: string) => WebSocketLike;
    relaySocket?: RelaySocketFactory;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<HomeSealedPipe> {
  const channel = options.channel ?? 'app';
  const timeoutMs = options.timeoutMs ?? 10_000;
  let lastError: unknown = null;

  const attempts: ((signal: AbortSignal) => Promise<HomeSealedPipe>)[] = [];
  const peerId = target.peerId;
  if (peerId && !target.claim) {
    attempts.push((signal) =>
      openOpenRelayHomePipe({
        peerId,
        ...(target.openRelay ? { url: target.openRelay } : {}),
        channel,
        ...(options.relaySocket ? { socket: options.relaySocket } : {}),
        timeoutMs,
        signal,
      }),
    );
  }
  const host = target.host;
  if (host) {
    attempts.push(() =>
      openOwnAddressHomePipe({
        host,
        channel,
        ...(target.claim ? { claim: target.claim } : {}),
        ...(options.ownAddressSocket ? { webSocket: options.ownAddressSocket } : {}),
        timeoutMs,
      }),
    );
  }
  if (attempts.length > 0) {
    try {
      return await firstPipe(attempts, HOME_ROUTE_STAGGER_MS);
    } catch (error) {
      lastError = error;
    }
  }

  if (target.ticket) {
    return await openRelayHomePipe({
      ticket: target.ticket,
      channel,
      ...(options.relaySocket ? { socket: options.relaySocket } : {}),
      timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('No own address or relay ticket available for the Home box’s own Link');
}

export interface HomeRouteOpenerOptions {
  /** Makes a WebSocket (the phone's home network); absent where the app can't reach the home network (a browser). */
  webSocket?: (url: string) => WebSocketLike;
  /** Reaching a Home box directly through its own Link (own address and/or Whombat's relay). */
  ownLink?: HomeOwnLinkOptions;
  lang?: () => string | null | undefined;
  /** Told which way opened, so the app can say “On your home network” or “Through its own Link”. */
  onOpened?: (reach: HomeBoxReach) => void;
}

/** Head start (ms) for the preferred/local Home route before dialing fallback routes in parallel. */
export const HOME_ROUTE_STAGGER_MS = 150;

/** Timeout (ms) for opening a Home box WebSocket on the local network. */
export const HOME_NETWORK_DIAL_TIMEOUT_MS = 2_500;

/** Stable identifier for one route candidate so the last working route per network can be tried first. */
export function homeReachKey(reach: HomeBoxReach): string {
  return reach.route === 'home_network' ? `home_network:${reach.address}` : `own_link:${reach.host ?? ''}`;
}

const rememberedHomeRoutes = new Map<string, string>();
const REMEMBERED_ROUTES_MAX = 64;

/** Remembers which route succeeded for `box` on `networkKey` (e.g. `wifi|192.168.1.5` or `cellular|`). */
export function rememberHomeRoute(
  box: string,
  networkKey: string | null | undefined,
  reach: HomeBoxReach,
): void {
  const k = `${box}|${networkKey ?? ''}`;
  rememberedHomeRoutes.delete(k);
  rememberedHomeRoutes.set(k, homeReachKey(reach));
  if (rememberedHomeRoutes.size > REMEMBERED_ROUTES_MAX) {
    const oldest = rememberedHomeRoutes.keys().next().value;
    if (oldest !== undefined) rememberedHomeRoutes.delete(oldest);
  }
}

/** Returns the last working route key for `box` on `networkKey`, or null. */
export function preferredHomeRouteKey(box: string, networkKey: string | null | undefined): string | null {
  return rememberedHomeRoutes.get(`${box}|${networkKey ?? ''}`) ?? null;
}

/** Clears remembered routes (all boxes, or one box on forget/removal). */
export function clearRememberedHomeRoutes(box?: string): void {
  if (!box) {
    rememberedHomeRoutes.clear();
    return;
  }
  const prefix = `${box}|`;
  for (const k of rememberedHomeRoutes.keys()) {
    if (k.startsWith(prefix)) rememberedHomeRoutes.delete(k);
  }
}

/**
 * Orders Home box routes for the current network:
 * - On cellular, `home_network` moves to the end behind `own_link` so mobile dials skip unreachable private LAN IPs
 *   while keeping them as a last fallback for VPNs over cellular.
 * - If a route already succeeded on this network (`preferredKey`), it moves to the front for 0 ms dial start.
 */
export function orderHomeBoxReach(
  reach: readonly HomeBoxReach[],
  options: { cellular?: boolean; preferredKey?: string | null } = {},
): HomeBoxReach[] {
  if (reach.length <= 1) return [...reach];
  const ordered = options.cellular
    ? [...reach.filter((r) => r.route !== 'home_network'), ...reach.filter((r) => r.route === 'home_network')]
    : [...reach];
  if (options.preferredKey) {
    const idx = ordered.findIndex((r) => homeReachKey(r) === options.preferredKey);
    if (idx > 0) {
      const [hit] = ordered.splice(idx, 1);
      if (hit) ordered.unshift(hit);
    }
  }
  return ordered;
}

/** Opens a pipe over each direct way the app may try (home network or own Link); a way it can't use is refused. */
export function homeRouteOpener(options: HomeRouteOpenerOptions): HomeRouteOpener {
  return async (box, reach) => {
    let pipe: HomeSealedPipe;
    if (reach.route === 'home_network') {
      if (!options.webSocket) throw new Error('The home network is out of reach here');
      const socket = await openWebSocket(
        options.webSocket,
        homeNetworkAppUrl(reach.address),
        HOME_NETWORK_DIAL_TIMEOUT_MS,
      );
      pipe = webSocketHomePipe(socket, 'home_network');
    } else {
      const resolved = (await options.ownLink?.resolve?.(box, reach)) ?? null;
      const host = resolved?.host ?? reach.host ?? null;
      const target: HomeOwnLinkTarget = {
        // The Home box's key is its PeerId: the open route is tried first.
        peerId: resolved?.peerId ?? box,
        ...(resolved?.openRelay ? { openRelay: resolved.openRelay } : {}),
        ...(host ? { host } : {}),
        ...(resolved?.ticket ? { ticket: resolved.ticket } : {}),
      };
      pipe = await openHomeOwnLinkPipe(target, {
        channel: 'app',
        ownAddressSocket: options.ownLink?.ownAddressSocket ?? options.webSocket,
        relaySocket: options.ownLink?.relaySocket,
        timeoutMs: options.ownLink?.timeoutMs,
      });
    }
    options.onOpened?.(reach);
    return pipe;
  };
}
