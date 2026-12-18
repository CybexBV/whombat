import { homeRelayPreface } from '@whombat/home-api/v2';
import { RELAY_SUBPROTOCOL } from '@whombat/protocol/relay';
import type { WebSocketLike } from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import type { RelaySocket } from '../session/connector';
import {
  homeNetworkAddressOf,
  homeNetworkLettersUrl,
  homeRouteOpener,
  openHomeNetworkLettersPipe,
  openHomeOwnLinkPipe,
  openOwnAddressHomePipe,
  openRelayHomePipe,
  ownAddressHomeUrl,
  parseHomeClaimUrl,
} from './routes';

const decoder = new TextDecoder();

/** Minimal in-memory WebSocket double for testing own-address and relay pipes without real sockets. */
function makeFakeSocket(options: {
  protocol?: string;
  failOnOpen?: boolean;
  onSend?: (data: string | Uint8Array) => void;
}) {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  let readyState = 0;
  const sent: Array<string | Uint8Array> = [];
  const emit = (type: string, event: unknown) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
  };
  const socket: RelaySocket & {
    sent: Array<string | Uint8Array>;
    emitMessage(data: unknown): void;
    emitClose(code?: number, reason?: string): void;
  } = {
    get readyState() {
      return readyState;
    },
    protocol: options.protocol,
    binaryType: 'arraybuffer',
    sent,
    send(data) {
      sent.push(data);
      options.onSend?.(data);
    },
    close(code = 1000, reason = '') {
      if (readyState === 3) return;
      readyState = 3;
      emit('close', { code, reason });
    },
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn as (event: unknown) => void);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn as (event: unknown) => void);
    },
    emitMessage(data) {
      emit('message', { data });
    },
    emitClose(code = 1000, reason = '') {
      readyState = 3;
      emit('close', { code, reason });
    },
  };

  queueMicrotask(() => {
    if (options.failOnOpen) {
      readyState = 3;
      emit('error', {});
      emit('close', { code: 1006, reason: 'refused' });
    } else {
      readyState = 1;
      emit('open', {});
    }
  });

  return socket;
}

describe('ownAddressHomeUrl', () => {
  it('builds channel WebSocket URLs from bare hostnames and explicit origins', () => {
    expect(ownAddressHomeUrl('linden.whombat.app')).toBe('wss://linden.whombat.app/app');
    expect(ownAddressHomeUrl('linden.whombat.app', 'letters')).toBe('wss://linden.whombat.app/letters');
    expect(ownAddressHomeUrl('https://linden.whombat.app/', 'link')).toBe('wss://linden.whombat.app/link');
    expect(ownAddressHomeUrl('http://127.0.0.1:4799', 'app')).toBe('ws://127.0.0.1:4799/app');
    expect(ownAddressHomeUrl('ws://127.0.0.1:4799/ignored', 'letters')).toBe('ws://127.0.0.1:4799/letters');
    expect(ownAddressHomeUrl('linden.whombat.app', 'letters', 'kxqmtr')).toBe(
      'wss://linden.whombat.app/letters?claim=kxqmtr',
    );
  });

  it('parses valid Home box claimUrl strings and rejects invalid ones', () => {
    expect(parseHomeClaimUrl('https://linden.whombat.app/c/kxqmtr')).toEqual({
      host: 'linden.whombat.app',
      claim: 'kxqmtr',
    });
    expect(parseHomeClaimUrl('https://linden.whombat.app/')).toBeNull();
    expect(parseHomeClaimUrl('https://linden.whombat.app/c/short')).toBeNull();
    expect(parseHomeClaimUrl('https://linden.whombat.app/c/000000')).toBeNull();
    expect(parseHomeClaimUrl('not-a-url')).toBeNull();
    expect(parseHomeClaimUrl(null)).toBeNull();
  });
});

describe('the Home box on the home network', () => {
  it('takes only a private or link-local IPv4 address a person typed', () => {
    for (const ok of ['192.168.1.40', ' 10.0.0.7 ', '172.16.0.1', '172.31.255.254', '169.254.10.2'])
      expect(homeNetworkAddressOf(ok)).toBe(ok.trim());
    for (const no of [
      '',
      '8.8.8.8',
      '172.32.0.1',
      '203.0.113.9',
      '127.0.0.1',
      '192.168.1',
      '192.168.1.256',
      '192.168.01.4x',
      'linden.local',
      'http://192.168.1.4',
      '192.168.1.4:4792',
      'fe80::1',
    ])
      expect(homeNetworkAddressOf(no)).toBeNull();
  });

  it('opens its letters at /letters on the app port, and never a URL from anything but an address', async () => {
    expect(homeNetworkLettersUrl('192.168.1.40')).toBe('ws://192.168.1.40:4792/letters');
    const dialed: string[] = [];
    const pipe = await openHomeNetworkLettersPipe({
      address: '192.168.1.40',
      webSocket: (url) => {
        dialed.push(url);
        return makeFakeSocket({}) as unknown as WebSocketLike;
      },
    });
    expect(dialed).toEqual(['ws://192.168.1.40:4792/letters']);
    expect(pipe.route).toBe('home_network');
    await pipe.close();
    await expect(
      openHomeNetworkLettersPipe({
        address: 'evil.example.com/x?',
        webSocket: () => makeFakeSocket({}) as never,
      }),
    ).rejects.toThrow();
  });
});

describe('own_link pipes (own address & relay)', () => {
  it('opens an own-address WebSocket pipe with route own_link and passes binary bytes both ways', async () => {
    const dialed: string[] = [];
    const sockRef: { current: ReturnType<typeof makeFakeSocket> | null } = { current: null };
    const pipe = await openOwnAddressHomePipe({
      host: 'linden.whombat.app',
      channel: 'app',
      webSocket: (url) => {
        dialed.push(url);
        sockRef.current = makeFakeSocket({});
        return sockRef.current as unknown as WebSocketLike;
      },
    });
    expect(dialed).toEqual(['wss://linden.whombat.app/app']);
    expect(pipe.route).toBe('own_link');
    const received: Uint8Array[] = [];
    pipe.onData((bytes) => received.push(bytes));
    await pipe.send(new Uint8Array([1, 2, 3]));
    sockRef.current?.emitMessage(new Uint8Array([4, 5]).buffer);
    expect(received).toEqual([new Uint8Array([4, 5])]);
    expect(sockRef.current?.sent).toEqual([new Uint8Array([1, 2, 3])]);
    await pipe.close();
  });

  it('opens a relay pipe over whombat-relay.v1 and writes the channel preface before app bytes', async () => {
    const dialed: Array<{ url: string; protocol: string }> = [];
    const sockRef: { current: ReturnType<typeof makeFakeSocket> | null } = { current: null };
    const pipe = await openRelayHomePipe({
      ticket: async () => ({ ticket: 'tkt_home', relayUrl: 'wss://relay.example.com/v1/connect' }),
      channel: 'letters',
      socket: (url, protocol) => {
        dialed.push({ url, protocol });
        const created = makeFakeSocket({
          protocol,
          onSend: (data) => {
            if (typeof data === 'string') {
              const hello = JSON.parse(data) as { t: string; ticket: string };
              expect(hello).toMatchObject({ t: 'hello', ticket: 'tkt_home', class: 'interactive' });
              queueMicrotask(() => {
                created.emitMessage(
                  JSON.stringify({
                    t: 'welcome',
                    v: 1,
                    conn: 'conn_0001',
                    maxMessage: 65_536,
                    heartbeatMs: 15_000,
                  }),
                );
                created.emitMessage(JSON.stringify({ t: 'ready' }));
              });
            }
          },
        });
        sockRef.current = created;
        return created;
      },
    });

    expect(dialed).toEqual([{ url: 'wss://relay.example.com/v1/connect', protocol: RELAY_SUBPROTOCOL }]);
    expect(pipe.route).toBe('own_link');
    const binarySent = sockRef.current?.sent.filter((x): x is Uint8Array => x instanceof Uint8Array) ?? [];
    expect(binarySent).toHaveLength(1);
    expect(decoder.decode(binarySent[0])).toBe(homeRelayPreface('letters'));
    await pipe.close();
  });

  /** A relay that takes a ticketed hello (`ready`) and knows nobody by PeerId (4404) unless `open` says it does. */
  const relayAt = (attempted: string[], open: 'ready' | 4404) => (url: string, protocol: string) => {
    attempted.push(`relay:${url}`);
    const s = makeFakeSocket({
      protocol,
      onSend: (data) => {
        if (typeof data !== 'string') return;
        const hello = JSON.parse(data) as { to?: string };
        attempted.push(hello.to ? `hello:to=${hello.to}` : 'hello:ticket');
        queueMicrotask(() => {
          if (hello.to && open === 4404) return s.emitClose(4404, '');
          s.emitMessage(
            JSON.stringify({
              t: 'welcome',
              v: 1,
              conn: 'conn_0002',
              maxMessage: 65_536,
              heartbeatMs: 15_000,
            }),
          );
          s.emitMessage(JSON.stringify({ t: 'ready' }));
        });
      },
    });
    return s;
  };

  it('tries the open route by the Home box’s PeerId, then its own address, then the ticketed relay', async () => {
    const attempted: string[] = [];
    const opener = homeRouteOpener({
      ownLink: {
        resolve: () => ({
          host: 'linden.whombat.app',
          ticket: async () => ({ ticket: 'tkt_fallback', relayUrl: 'wss://relay.example.com/v1/connect' }),
        }),
        ownAddressSocket: (url) => {
          attempted.push(`own:${url}`);
          return makeFakeSocket({ failOnOpen: true }) as unknown as WebSocketLike;
        },
        relaySocket: relayAt(attempted, 4404),
      },
    });

    const pipe = await opener('12D3KooWBox', { route: 'own_link', host: 'linden.whombat.app' });
    expect(pipe.route).toBe('own_link');
    expect(attempted).toEqual([
      'relay:wss://relay.whombat.com/v1/connect',
      'hello:to=12D3KooWBox',
      'own:wss://linden.whombat.app/app',
      'relay:wss://relay.example.com/v1/connect',
      'hello:ticket',
    ]);
    await pipe.close();

    await expect(openHomeOwnLinkPipe({})).rejects.toThrow(/No own address or relay ticket/);
  });

  it('uses the open route when the relay knows the Home box, with the channel preface after ready and no door', async () => {
    const attempted: string[] = [];
    const relaySockets: ReturnType<typeof makeFakeSocket>[] = [];
    const relay = relayAt(attempted, 'ready');
    const pipe = await openHomeOwnLinkPipe(
      { peerId: '12D3KooWBox', host: 'linden.whombat.app' },
      {
        channel: 'app',
        ownAddressSocket: (url) => {
          attempted.push(`own:${url}`);
          return makeFakeSocket({}) as unknown as WebSocketLike;
        },
        relaySocket: (url, protocol) => {
          const s = relay(url, protocol);
          relaySockets.push(s);
          return s;
        },
      },
    );
    expect(attempted).toEqual(['relay:wss://relay.whombat.com/v1/connect', 'hello:to=12D3KooWBox']);
    const binary = relaySockets[0]?.sent.filter((x): x is Uint8Array => x instanceof Uint8Array) ?? [];
    expect(decoder.decode(binary[0])).toBe(homeRelayPreface('app'));
    await pipe.close();
  });

  it('claims at the own address only: the claim secret never goes the open route', async () => {
    const attempted: string[] = [];
    const pipe = await openHomeOwnLinkPipe(
      { peerId: '12D3KooWBox', host: 'linden.whombat.app', claim: 'abcdef' },
      {
        channel: 'letters',
        ownAddressSocket: (url) => {
          attempted.push(`own:${url}`);
          return makeFakeSocket({}) as unknown as WebSocketLike;
        },
        relaySocket: relayAt(attempted, 'ready'),
      },
    );
    expect(attempted).toEqual(['own:wss://linden.whombat.app/letters?claim=abcdef']);
    await pipe.close();
  });
});
