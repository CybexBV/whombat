/**
 * The open route (Whombat docs/decisions/open-route.md): the apps reach a box through the relay by its PeerId, without a
 * ticket from control. The relay WebSocket (`whombat-relay.v1`) opens with `{t: 'hello', v: 1, to: <PeerId>, class}`,
 * the relay answers `welcome` and `ready` once the box took the stream, and from then on the same Noise XX handshake,
 * pinned to that PeerId, runs as on every other way in (`dialRelay`, `createDirectConnector`).
 *
 * It is one of the box's ways in, tried in its place in the order (`boxRoutes`): after the local network and Tailscale,
 * before the box's own address. Where to open it: the relay the box named in its last welcome (`Welcome.openRelay`,
 * kept per box by `openRelayMemory`), else `DEFAULT_OPEN_RELAY_URL`. A box that isn't there by that PeerId is a 4404,
 * which only means “try the next way in”.
 */
import { DEFAULT_OPEN_RELAY_URL, OpenRelayUrl } from '@whombat/protocol/relay';
import type { DirectRoute } from '@whombat/protocol/session';
import type { ConnectorWelcome, SessionConnector } from './wire';

/** The open route as one of the box's ways in: `socket` is the relay's `wss://…/v1/connect`. */
export interface OpenRelayRoute {
  way: 'open';
  socket: string;
}

/** A way an app tries to reach a box: an address of the box itself (`DirectRoute`), or the open route. */
export type ConnectRoute = DirectRoute | OpenRelayRoute;

/** A relay address the open route may use: a `wss://…/v1/connect` the contract allows, or null. */
export function openRelayUrlOf(url: string | null | undefined): string | null {
  return url && OpenRelayUrl.safeParse(url).success ? url : null;
}

/** The open route to try: the relay the box named last, else the default one. */
export function openRelayRoute(url?: string | null): OpenRelayRoute {
  return { way: 'open', socket: openRelayUrlOf(url) ?? DEFAULT_OPEN_RELAY_URL };
}

/** Where a device keeps each box's open relay (the browser's local storage, the phone's file). */
export type OpenRelayStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/**
 * Each box's open relay, by its PeerId, as its last welcome said: its relay, null when it named none (the default relay
 * then), or false for a community box, which has no relay: the open route isn't tried for it, so its PeerId never goes
 * to Whombat's relay once the app knows what it is.
 */
export interface OpenRelayMemory {
  get(peerId: string): string | false | null;
  set(peerId: string, url: string | false | null): void;
}

const OPEN_RELAY_KEY = 'whombat:open-relay';
/** Enough for every box a device reaches; the oldest go first. */
const OPEN_RELAY_MAX = 32;

/**
 * A memory of each box's open relay, kept in `storage` when there is one (read when used; storage that throws, is
 * turned off or full only costs the memory on the next start) and in this page's memory always.
 */
export function openRelayMemory(storage?: () => OpenRelayStorage | null | undefined): OpenRelayMemory {
  let held: Record<string, string | false> | null = null;
  const load = (): Record<string, string | false> => {
    if (held) return held;
    held = {};
    try {
      const raw = storage?.()?.getItem(OPEN_RELAY_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [peer, url] of Object.entries(parsed as Record<string, unknown>)) {
          const ok = url === false ? false : typeof url === 'string' ? openRelayUrlOf(url) : null;
          if (ok !== null) held[peer] = ok;
        }
      }
    } catch {
      // Nothing kept, or nothing readable: the default relay until a welcome names one.
    }
    return held;
  };
  return {
    get: (peerId) => load()[peerId] ?? null,
    set(peerId, url) {
      const now = load();
      const next = url === false ? false : openRelayUrlOf(url);
      if ((now[peerId] ?? null) === next) return;
      delete now[peerId];
      if (next !== null) now[peerId] = next;
      const peers = Object.keys(now);
      for (const old of peers.slice(0, Math.max(0, peers.length - OPEN_RELAY_MAX))) delete now[old];
      try {
        storage?.()?.setItem(OPEN_RELAY_KEY, JSON.stringify(now));
      } catch {
        // Kept for this page only.
      }
    },
  };
}

/** `connector`, keeping the open relay each welcome names for the box with `peerId` in `memory`. */
export function rememberingOpenRelay(
  connector: SessionConnector,
  memory: OpenRelayMemory,
  peerId: string,
): SessionConnector {
  return {
    connect: (request) => connector.connect(request),
    welcomed(welcome: ConnectorWelcome) {
      memory.set(peerId, welcome.edition === 'community' ? false : welcome.openRelay);
      connector.welcomed?.(welcome);
    },
  };
}
