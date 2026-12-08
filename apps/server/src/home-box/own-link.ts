/**
 * Outbound connectors for a Whombat reaching a linked Home box through the Home box's own Link
 * (`docs/decisions/home.md`): either directly at the Home box's own-address TLS door (`wss://<host>/channel`)
 * or through Whombat's relay (`whombat-relay.v1`). Both return a raw `ByteStream` on which `HomeBoxLink`
 * writes the channel preface (`whombat-home/2 link\n`) and runs the Noise XX handshake pinned to the Home box's key.
 */
import {
  HOME_LINK_FRAME_MAX_BYTES,
  type HomeLinkReach,
  OwnLinkHost,
  type PeerIdString,
} from '@whombat/home-api/v2';
import { parseRelayDownstream, RELAY_SUBPROTOCOL } from '@whombat/protocol/relay';
import { type ByteStream, TransportError } from '@whombat/secure-channel';
import { nodeWebSocketByteStream } from '@whombat/secure-channel/node';
import WebSocket, { type ClientOptions } from 'ws';

export type OwnLinkReach = Extract<HomeLinkReach, { route: 'own_link' }>;

/** Opens a byte stream to a Home box via its own Link (own-address door or relay). */
export type OwnLinkConnector = (box: PeerIdString, reach: OwnLinkReach) => Promise<ByteStream>;

export interface OwnAddressLinkConnectorOptions {
  /** Connect timeout in milliseconds (default 10 s). */
  readonly connectTimeoutMs?: number;
  /** Optional URL resolver override (for tests and local harness doors). */
  readonly urlFor?: (box: PeerIdString, reach: OwnLinkReach) => string | null | undefined;
  /** Optional `ws` client options (e.g. custom CA in tests). */
  readonly wsOptions?: ClientOptions;
}

/**
 * Connects a Whombat link to a Home box's own-address TLS door (`wss://<host>/channel`).
 * Only dials validated DNS hostnames (`OwnLinkHost`) over `wss:` unless `urlFor` is explicitly provided.
 */
export function createOwnAddressLinkConnector(
  options: OwnAddressLinkConnectorOptions = {},
): OwnLinkConnector {
  const timeoutMs = options.connectTimeoutMs ?? 10_000;
  return async (box, reach) => {
    let url: string;
    if (options.urlFor) {
      const resolved = options.urlFor(box, reach);
      if (!resolved) {
        throw new TransportError('Home box own-address URL is not configured');
      }
      url = resolved;
    } else {
      const host = reach.host ? OwnLinkHost.safeParse(reach.host) : null;
      if (!host?.success) {
        throw new TransportError('Home box own Link has no own-address host');
      }
      url = `wss://${host.data}/channel`;
    }

    return await openWsByteStream(url, undefined, {
      ...options.wsOptions,
      handshakeTimeout: timeoutMs,
      maxPayload: HOME_LINK_FRAME_MAX_BYTES + 4096,
    });
  };
}

export interface RelayLinkTicket {
  readonly ticket: string;
  readonly relayUrl: string;
}

export interface RelayLinkConnectorOptions {
  /** Returns a fresh relay admission ticket for the Home box. */
  readonly ticket: (box: PeerIdString, reach: OwnLinkReach) => Promise<RelayLinkTicket>;
  readonly class?: 'interactive' | 'bulk';
  readonly connectTimeoutMs?: number;
  readonly wsOptions?: ClientOptions;
}

/**
 * Connects a Whombat link to a Home box through Whombat's relay (`whombat-relay.v1`), returning the spliced
 * binary `ByteStream` synchronously on `ready`.
 */
export function createRelayLinkConnector(options: RelayLinkConnectorOptions): OwnLinkConnector {
  const timeoutMs = options.connectTimeoutMs ?? 10_000;
  const cls = options.class ?? 'interactive';
  return async (box, reach) => {
    const issued = await options.ticket(box, reach);
    return await new Promise<ByteStream>((resolve, reject) => {
      const ws = new WebSocket(issued.relayUrl, RELAY_SUBPROTOCOL, {
        ...options.wsOptions,
        handshakeTimeout: timeoutMs,
        maxPayload: 262_144,
      });
      let welcome: { maxMessage: number } | null = null;
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        ws.off('open', onOpen);
        ws.off('message', onMessage);
        ws.off('close', onClose);
        ws.off('error', onError);
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        ws.terminate();
        reject(err);
      };

      const timer = setTimeout(() => {
        fail(new TransportError(`Relay link dial to ${box} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      const onOpen = () => {
        ws.send(JSON.stringify({ t: 'hello', v: 1, ticket: issued.ticket, class: cls }));
      };
      const onMessage = (data: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary) {
          fail(new TransportError('Unexpected binary frame before relay ready'));
          return;
        }
        const parsed = parseRelayDownstream(data.toString());
        if (!parsed.ok) {
          fail(new TransportError(`Bad relay frame: ${parsed.error}`));
          return;
        }
        if (parsed.value.t === 'welcome') {
          welcome = { maxMessage: parsed.value.maxMessage };
          return;
        }
        if (parsed.value.t === 'ready' && welcome) {
          settled = true;
          cleanup();
          resolve(nodeWebSocketByteStream(ws as never, { maxMessageBytes: welcome.maxMessage }));
          return;
        }
        fail(new TransportError(`Unexpected relay frame ${parsed.value.t}`));
      };
      const onClose = (code: number, reason: Buffer) => {
        fail(new TransportError(`Relay closed before ready (${code} ${reason.toString('utf8')})`));
      };
      const onError = (err: Error) => {
        fail(new TransportError(err.message, { cause: err }));
      };

      ws.on('open', onOpen);
      ws.on('message', onMessage);
      ws.on('close', onClose);
      ws.on('error', onError);
    });
  };
}

function openWsByteStream(
  url: string,
  protocols: string | string[] | undefined,
  wsOptions: ClientOptions,
): Promise<ByteStream> {
  return new Promise<ByteStream>((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols, wsOptions) : new WebSocket(url, wsOptions);
    let settled = false;
    const timeoutMs = wsOptions.handshakeTimeout ?? 10_000;
    const cleanup = () => {
      clearTimeout(timer);
      ws.off('open', onOpen);
      ws.off('error', onError);
      ws.off('close', onClose);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      ws.terminate();
      reject(err);
    };
    const timer = setTimeout(() => {
      fail(new TransportError(`WebSocket connect to ${url} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    const onOpen = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(nodeWebSocketByteStream(ws as never, { maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES }));
    };
    const onError = (err: Error) => fail(new TransportError(err.message, { cause: err }));
    const onClose = (code: number) => fail(new TransportError(`WebSocket closed before open (${code})`));

    ws.on('open', onOpen);
    ws.on('error', onError);
    ws.on('close', onClose);
  });
}
