/**
 * The ways an app opens its sealed session's pipe to a Home box (docs/decisions/home.md): a tunnel through one of the
 * person's Whombats, or, on the phone, a WebSocket straight to the Home box's app port on the home network. The Home
 * box's own Link is a later step's; until then that way is refused here and the next one is tried.
 */
import { HOME_BOX_PORTS, type TunnelClosedWhy } from '@whombat/home-api/v2';
import type { WebSocketLike } from '@whombat/secure-channel';
import type { HomeBoxReach } from '../homeBox/v2/boxes';
import type { HomeRouteOpener, HomeSealedPipe } from '../homeBox/v2/session';
import { openWhombatTunnelPipe } from '../homeBox/v2/tunnel-pipe';
import type { ApplianceSession } from '../session/types';

/** The Home box's app session on the home network: a WebSocket at `/app` on its app port. */
export function homeNetworkAppUrl(address: string): string {
  return `ws://${address}:${HOME_BOX_PORTS.app}/app`;
}

const OPEN = 1;

/**
 * A pipe over an open WebSocket that carries only binary messages: each send is one message, each message the Home
 * box's next bytes. Closing either side ends it.
 */
export function webSocketHomePipe(socket: WebSocketLike): HomeSealedPipe {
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
    route: 'home_network',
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
      reject(new Error('Home box did not answer on the home network'));
    }, timeoutMs);
    const onOpen = () => {
      cleanup();
      resolve(socket);
    };
    const onFail = () => {
      cleanup();
      reject(new Error('Home box did not answer on the home network'));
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

export interface HomeRouteOpenerOptions {
  /** The session to a Whombat of the person's pool, or null when the app holds none to it now. */
  whombat: (device: string) => ApplianceSession | null;
  /** Makes a WebSocket (the phone's home network); absent where the app can't reach the home network (a browser). */
  webSocket?: (url: string) => WebSocketLike;
  lang?: () => string | null | undefined;
  /** Told which way opened, so the app can say “Through Home Whombat”. */
  onOpened?: (reach: HomeBoxReach) => void;
}

/** Opens a pipe over each kind of way the app may try; a way it can't use now is refused, and the next is tried. */
export function homeRouteOpener(options: HomeRouteOpenerOptions): HomeRouteOpener {
  return async (box, reach) => {
    let pipe: HomeSealedPipe;
    if (reach.route === 'whombat') {
      const session = options.whombat(reach.device);
      if (session?.state().status !== 'open') throw new Error('Whombat not connected');
      pipe = await openWhombatTunnelPipe({
        session,
        to: { to: 'home_box', box: box as never },
        ...(options.lang && { lang: options.lang }),
      });
    } else if (reach.route === 'home_network') {
      if (!options.webSocket) throw new Error('The home network is out of reach here');
      const socket = await openWebSocket(options.webSocket, homeNetworkAppUrl(reach.address));
      pipe = webSocketHomePipe(socket);
    } else {
      throw new Error('The Home box’s own Link is not reachable from this app yet');
    }
    options.onOpened?.(reach);
    return pipe;
  };
}
