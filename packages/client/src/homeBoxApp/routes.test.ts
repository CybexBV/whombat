import { homeRelayPreface } from '@whombat/home-api/v2';
import { DEFAULT_OPEN_RELAY_URL, RELAY_CLOSE, RELAY_SUBPROTOCOL } from '@whombat/protocol/relay';
import type { WebSocketLike } from '@whombat/secure-channel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeSealedPipe } from '../homeBox/v2/session';
import type { RelaySocket } from '../session/connector';
import { openRelayMemory } from '../session/open';
import {
  clearRememberedHomeRoutes,
  HOME_ROUTE_ANSWER_MS,
  HOME_ROUTE_STAGGER_MS,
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
  /** Never opens (a dial that doesn't get through). */
  silent?: boolean;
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
    if (options.silent) return;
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

  it('parses valid Home box claimUrl strings (with optional #p= PeerId) and rejects invalid ones', () => {
    expect(parseHomeClaimUrl('https://linden.whombat.app/c/kxqmtr')).toEqual({
      host: 'linden.whombat.app',
      claim: 'kxqmtr',
    });
    const peer = '12D3KooWRjN2r7j6e6iP2iH1d4e6f7g8h9j1k2m3n4p5q6r7s8t9';
    expect(parseHomeClaimUrl(`https://linden.whombat.app/c/kxqmtr#p=${peer}`)).toEqual({
      host: 'linden.whombat.app',
      claim: 'kxqmtr',
      peerId: peer,
    });
    expect(parseHomeClaimUrl('https://linden.whombat.app/c/kxqmtr#p=not-a-peer')).toEqual({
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

  it('uses remembered openRelay from openRelays memory and falls back to default when absent', async () => {
    const memory = openRelayMemory();
    memory.set('12D3KooWBox', 'wss://w1.relay.whombat.com/v1/connect');

    const attempted: string[] = [];
    const opener = homeRouteOpener({
      ownLink: {
        openRelays: memory,
        ownAddressSocket: (url) => {
          attempted.push(`own:${url}`);
          return makeFakeSocket({ failOnOpen: true }) as unknown as WebSocketLike;
        },
        relaySocket: relayAt(attempted, 'ready'),
      },
    });
    const pipe = await opener('12D3KooWBox', { route: 'own_link', host: 'linden.whombat.app' });
    expect(attempted).toEqual(['relay:wss://w1.relay.whombat.com/v1/connect', 'hello:to=12D3KooWBox']);
    await pipe.close();

    // Clearing the remembered relay returns to DEFAULT_OPEN_RELAY_URL.
    memory.set('12D3KooWBox', null);
    const afterClear: string[] = [];
    const pipe2 = await openHomeOwnLinkPipe(
      { peerId: '12D3KooWBox', host: 'linden.whombat.app' },
      {
        channel: 'app',
        openRelays: memory,
        relaySocket: relayAt(afterClear, 'ready'),
      },
    );
    expect(afterClear).toEqual([`relay:${DEFAULT_OPEN_RELAY_URL}`, 'hello:to=12D3KooWBox']);
    await pipe2.close();
  });

  it('claims over the open route when peerId is known without sending the claim secret in relay plaintext, and uses door without peerId', async () => {
    const withPeer: string[] = [];
    const relaySockets: ReturnType<typeof makeFakeSocket>[] = [];
    const relay = relayAt(withPeer, 'ready');
    const pipe = await openHomeOwnLinkPipe(
      { peerId: '12D3KooWClaimBox', host: 'linden.whombat.app', claim: 'kmpqrv' },
      {
        channel: 'letters',
        ownAddressSocket: (url) => {
          withPeer.push(`own:${url}`);
          return makeFakeSocket({}) as unknown as WebSocketLike;
        },
        relaySocket: (url, protocol) => {
          const s = relay(url, protocol);
          relaySockets.push(s);
          return s;
        },
      },
    );
    expect(withPeer).toEqual([`relay:${DEFAULT_OPEN_RELAY_URL}`, 'hello:to=12D3KooWClaimBox']);
    // Relay frames and channel preface never contain the claim secret.
    for (const frame of relaySockets[0]?.sent ?? []) {
      const text = typeof frame === 'string' ? frame : decoder.decode(frame);
      expect(text).not.toContain('kmpqrv');
    }
    const binary = relaySockets[0]?.sent.filter((x): x is Uint8Array => x instanceof Uint8Array) ?? [];
    expect(decoder.decode(binary[0])).toBe(homeRelayPreface('letters'));
    await pipe.close();

    // Without a PeerId (older control / link), claiming goes straight to the door with ?claim=.
    const withoutPeer: string[] = [];
    const doorPipe = await openHomeOwnLinkPipe(
      { host: 'linden.whombat.app', claim: 'kmpqrv' },
      {
        channel: 'letters',
        ownAddressSocket: (url) => {
          withoutPeer.push(`own:${url}`);
          return makeFakeSocket({}) as unknown as WebSocketLike;
        },
        relaySocket: relayAt(withoutPeer, 'ready'),
      },
    );
    expect(withoutPeer).toEqual(['own:wss://linden.whombat.app/letters?claim=kmpqrv']);
    await doorPipe.close();
  });
});

describe('the own-Link way the Home box answers on (open-route.md ORT-28)', () => {
  const PEER = '12D3KooWHomeBox';
  const DOOR = 'wss://linden.whombat.app/app';
  const target = { peerId: PEER, host: 'linden.whombat.app' };
  const FIRST = new Uint8Array([1]);
  const ANSWER = new Uint8Array([2]);
  const LAST = new Uint8Array([3]);
  const binary = (sent: Array<string | Uint8Array>) =>
    sent.filter((x): x is Uint8Array => x instanceof Uint8Array);

  afterEach(() => {
    clearRememberedHomeRoutes();
    vi.useRealTimers();
  });

  /**
   * Whombat's relay with the Home box behind it: `ready` for every hello, then, after the channel preface, a Home box
   * that closes an open stream with `refuse`, or answers the app's first message (at once, or on `answer()` with
   * `hold`).
   */
  const relayWith = (log: string[], how: { refuse?: number; hold?: boolean } = {}) => {
    const sockets: ReturnType<typeof makeFakeSocket>[] = [];
    let answer = () => {};
    const socket = (url: string, protocol: string) => {
      log.push(`relay:${url}`);
      let open = false;
      const s = makeFakeSocket({
        protocol,
        onSend: (data) => {
          if (typeof data === 'string') {
            open = Boolean((JSON.parse(data) as { to?: string }).to);
            queueMicrotask(() => {
              s.emitMessage(
                JSON.stringify({
                  t: 'welcome',
                  v: 1,
                  conn: 'conn_0003',
                  maxMessage: 65_536,
                  heartbeatMs: 15_000,
                }),
              );
              s.emitMessage(JSON.stringify({ t: 'ready' }));
            });
            return;
          }
          const refuse = open ? how.refuse : undefined;
          if (decoder.decode(data) === homeRelayPreface('app')) {
            // The Home box looks at the stream only after the relay's `ready`.
            if (refuse) queueMicrotask(() => s.emitClose(refuse));
            return;
          }
          if (refuse || binary(s.sent).length !== 2) return;
          answer = () => s.emitMessage(ANSWER.slice().buffer);
          if (!how.hold) queueMicrotask(answer);
        },
      });
      sockets.push(s);
      return s;
    };
    return { socket, sockets, answer: () => answer() };
  };

  /** The Home box at its own address: it answers the app's first message, or the dial never gets through. */
  const doorWith = (log: string[], how: { silent?: boolean } = {}) => {
    const sockets: ReturnType<typeof makeFakeSocket>[] = [];
    const socket = (url: string) => {
      log.push(`own:${url}`);
      const s = makeFakeSocket({
        ...(how.silent ? { silent: true } : {}),
        onSend: () => {
          if (binary(s.sent).length === 1) queueMicrotask(() => s.emitMessage(ANSWER.slice().buffer));
        },
      });
      sockets.push(s);
      return s as unknown as WebSocketLike;
    };
    return { socket, sockets };
  };

  /** The app's handshake on the pipe: its first message, the Home box's answer, its last message. */
  const handshake = async (pipe: HomeSealedPipe) => {
    let heard: (bytes: Uint8Array) => void = () => {};
    const answer = new Promise<Uint8Array>((resolve) => {
      heard = resolve;
    });
    pipe.onData((bytes) => heard(bytes));
    await pipe.send(FIRST);
    const got = await answer;
    await pipe.send(LAST);
    return got;
  };

  it('goes on to the door when the Home box closes the open stream after `ready`, and starts there next time', async () => {
    for (const refuse of [RELAY_CLOSE.rateLimited, RELAY_CLOSE.forbidden]) {
      clearRememberedHomeRoutes(PEER);
      const log: string[] = [];
      const relay = relayWith(log, { refuse });
      const door = doorWith(log);
      const pipe = await openHomeOwnLinkPipe(target, {
        relaySocket: relay.socket,
        ownAddressSocket: door.socket,
      });
      expect(await handshake(pipe)).toEqual(ANSWER);
      expect(log).toEqual([`relay:${DEFAULT_OPEN_RELAY_URL}`, `own:${DOOR}`]);
      // The app's first message went again at the door.
      expect(binary(door.sockets[0]?.sent ?? [])).toEqual([FIRST, LAST]);
      await pipe.close();

      const again: string[] = [];
      const next = await openHomeOwnLinkPipe(target, {
        relaySocket: relayWith(again, { refuse }).socket,
        ownAddressSocket: doorWith(again).socket,
      });
      expect(await handshake(next)).toEqual(ANSWER);
      expect(again[0]).toBe(`own:${DOOR}`);
      await next.close();
    }
  });

  it('takes the ticketed relay when the open stream is refused and the door doesn’t answer', async () => {
    const log: string[] = [];
    const relay = relayWith(log, { refuse: RELAY_CLOSE.applianceOffline });
    const pipe = await openHomeOwnLinkPipe(
      {
        ...target,
        ticket: async () => ({ ticket: 'tkt_home', relayUrl: 'wss://relay.example.com/v1/connect' }),
      },
      {
        relaySocket: relay.socket,
        ownAddressSocket: (url) => {
          log.push(`own:${url}`);
          return makeFakeSocket({ failOnOpen: true }) as unknown as WebSocketLike;
        },
      },
    );
    expect(await handshake(pipe)).toEqual(ANSWER);
    expect(log).toEqual([
      `relay:${DEFAULT_OPEN_RELAY_URL}`,
      `own:${DOOR}`,
      'relay:wss://relay.example.com/v1/connect',
    ]);
    await pipe.close();
  });

  it('moves to the door when the Home box keeps quiet on the open stream after `ready`', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const log: string[] = [];
    const relay = relayWith(log, { hold: true });
    const door = doorWith(log);
    const pipe = await openHomeOwnLinkPipe(target, {
      relaySocket: relay.socket,
      ownAddressSocket: door.socket,
    });
    const answered = handshake(pipe);
    await vi.advanceTimersByTimeAsync(HOME_ROUTE_STAGGER_MS);
    // The door opened meanwhile and waits as a spare; nothing went there yet.
    expect(binary(door.sockets[0]?.sent ?? [])).toEqual([]);
    await vi.advanceTimersByTimeAsync(HOME_ROUTE_ANSWER_MS);
    await expect(answered).resolves.toEqual(ANSWER);
    expect(binary(door.sockets[0]?.sent ?? [])).toEqual([FIRST, LAST]);
    expect(relay.sockets[0]?.readyState).toBe(3);
    await pipe.close();
  });

  it('dials the ticketed relay at once when the Home box keeps quiet and the door doesn’t open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const log: string[] = [];
    let tickets = 0;
    const relay = relayWith(log, { hold: true });
    const pipe = await openHomeOwnLinkPipe(
      {
        ...target,
        ticket: async () => {
          tickets += 1;
          return { ticket: 'tkt_home', relayUrl: 'wss://relay.example.com/v1/connect' };
        },
      },
      {
        relaySocket: relay.socket,
        ownAddressSocket: doorWith(log, { silent: true }).socket,
      },
    );
    const answered = handshake(pipe);
    await vi.advanceTimersByTimeAsync(HOME_ROUTE_STAGGER_MS);
    expect(tickets).toBe(0);
    await vi.advanceTimersByTimeAsync(HOME_ROUTE_ANSWER_MS);
    expect(tickets).toBe(1);
    expect(log).toEqual([
      `relay:${DEFAULT_OPEN_RELAY_URL}`,
      `own:${DOOR}`,
      'relay:wss://relay.example.com/v1/connect',
    ]);
    // The app's first message went again on the ticketed relay, whose Home box answers.
    await vi.waitFor(() => expect(binary(relay.sockets[1]?.sent ?? [])).toHaveLength(2));
    relay.answer();
    await expect(answered).resolves.toEqual(ANSWER);
    expect(relay.sockets[0]?.readyState).toBe(3);
    await pipe.close();
  });

  it('falls back to the door with ?claim= when an older unclaimed Home box closes open-route letters before answering', async () => {
    const log: string[] = [];
    const claimPeer = '12D3KooWOldClaimBox';
    const claimDoor = 'wss://linden.whombat.app/letters?claim=kmpqrv';
    const relaySockets: ReturnType<typeof makeFakeSocket>[] = [];
    const door = doorWith(log);
    const pipe = await openHomeOwnLinkPipe(
      { peerId: claimPeer, host: 'linden.whombat.app', claim: 'kmpqrv' },
      {
        channel: 'letters',
        ownAddressSocket: door.socket,
        relaySocket: (url, protocol) => {
          log.push(`relay:${url}`);
          const s = makeFakeSocket({
            protocol,
            onSend: (data) => {
              if (typeof data === 'string') {
                queueMicrotask(() => {
                  s.emitMessage(
                    JSON.stringify({
                      t: 'welcome',
                      v: 1,
                      conn: 'conn_claim_old',
                      maxMessage: 65_536,
                      heartbeatMs: 15_000,
                    }),
                  );
                  s.emitMessage(JSON.stringify({ t: 'ready' }));
                });
                return;
              }
              if (decoder.decode(data) === homeRelayPreface('letters')) {
                // Old unclaimed box (< 2.45) closes the open stream without answering.
                queueMicrotask(() => s.emitClose(1006));
              }
            },
          });
          relaySockets.push(s);
          return s;
        },
      },
    );
    expect(await handshake(pipe)).toEqual(ANSWER);
    expect(log).toEqual([`relay:${DEFAULT_OPEN_RELAY_URL}`, `own:${claimDoor}`]);
    expect(binary(door.sockets[0]?.sent ?? [])).toEqual([FIRST, LAST]);
    await pipe.close();
  });

  it('gives up the door it is still dialing once the Home box answered on the open route', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const log: string[] = [];
    const relay = relayWith(log, { hold: true });
    const door = doorWith(log, { silent: true });
    const pipe = await openHomeOwnLinkPipe(target, {
      relaySocket: relay.socket,
      ownAddressSocket: door.socket,
    });
    const answered = handshake(pipe);
    await vi.advanceTimersByTimeAsync(HOME_ROUTE_STAGGER_MS);
    expect(log).toEqual([`relay:${DEFAULT_OPEN_RELAY_URL}`, `own:${DOOR}`]);
    relay.answer();
    await expect(answered).resolves.toEqual(ANSWER);
    expect(door.sockets[0]?.readyState).toBe(3);
    expect(relay.sockets[0]?.readyState).toBe(1);
    await pipe.close();
  });
});
