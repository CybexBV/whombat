/**
 * The listening side of `startFakeHomeBoxV2`: its TCP letters and link ports, its home-network app port and its
 * own-address door, each handing what arrives to the fake Home box's channels.
 */
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { HOME_LINK_FRAME_MAX_BYTES, type HomeRoute } from '@whombat/home-api/v2';
import type { ByteStream } from '@whombat/secure-channel';
import { nodeWebSocketByteStream } from '@whombat/secure-channel/node';
import { WebSocketServer } from 'ws';

export interface FakeHomeBoxDoorHandlers {
  lettersSocket(socket: Socket): Promise<void>;
  linkSocket(socket: Socket): Promise<void>;
  app(stream: ByteStream, route: HomeRoute): Promise<void>;
  letters(stream: ByteStream): Promise<void>;
  link(stream: ByteStream): Promise<void>;
  /** A spliced stream starting with the `whombat-home/2 <channel>\n` preface. */
  channel(stream: ByteStream): Promise<void>;
  /** Whether the own Link is on now: its own-address door exists only then. */
  ownLinkOn(): boolean;
}

export interface FakeHomeBoxDoors {
  readonly lettersPort: number;
  readonly linkPort: number;
  readonly appPort: number;
  readonly ownAddressPort: number;
  close(): Promise<void>;
}

/** Starts the fake Home box's four listeners on `127.0.0.1`, each on an ephemeral port. */
export async function startFakeHomeBoxDoors(handlers: FakeHomeBoxDoorHandlers): Promise<FakeHomeBoxDoors> {
  // The home network's app port (`/app`, `/letters`), always open.
  const appServer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  appServer.on('connection', (ws, req) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const wsStream = nodeWebSocketByteStream(ws as never, { maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES });
    if (pathname === '/app') {
      void handlers.app(wsStream, 'home_network').finally(() => ws.close());
    } else if (pathname === '/letters') {
      void handlers.letters(wsStream).finally(() => ws.close());
    } else {
      ws.close(1008, 'Unknown channel');
    }
  });

  // The own-address door (`/app`, `/letters`, `/link`, `/channel`), only while the own Link is on.
  const ownAddressServer = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    verifyClient: (_info, done) => {
      if (handlers.ownLinkOn()) done(true);
      else done(false, 503, 'Own Link is off');
    },
  });
  ownAddressServer.on('connection', (ws, req) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const wsStream = nodeWebSocketByteStream(ws as never, { maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES });
    if (pathname === '/app') {
      void handlers.app(wsStream, 'own_link').finally(() => ws.close());
    } else if (pathname === '/letters') {
      void handlers.letters(wsStream).finally(() => ws.close());
    } else if (pathname === '/link') {
      void handlers.link(wsStream).finally(() => ws.close());
    } else if (pathname === '/channel') {
      void handlers.channel(wsStream).finally(() => ws.close());
    } else {
      ws.close(1008, 'Unknown channel');
    }
  });

  const lettersServer: Server = createServer((s) => void handlers.lettersSocket(s));
  const linkServer: Server = createServer((s) => void handlers.linkSocket(s));

  await Promise.all([
    ...[lettersServer, linkServer].map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
          });
        }),
    ),
    ...[appServer, ownAddressServer].map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.once('listening', () => {
            server.off('error', reject);
            resolve();
          });
        }),
    ),
  ]);

  return {
    lettersPort: (lettersServer.address() as AddressInfo).port,
    linkPort: (linkServer.address() as AddressInfo).port,
    appPort: (appServer.address() as AddressInfo).port,
    ownAddressPort: (ownAddressServer.address() as AddressInfo).port,
    async close() {
      await Promise.all([
        new Promise<void>((r) => lettersServer.close(() => r())),
        new Promise<void>((r) => linkServer.close(() => r())),
        new Promise<void>((r) => appServer.close(() => r())),
        new Promise<void>((r) => ownAddressServer.close(() => r())),
      ]);
    },
  };
}
