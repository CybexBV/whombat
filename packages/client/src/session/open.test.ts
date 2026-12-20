import { DIRECT_SUBPROTOCOL_V2_INTERACTIVE } from '@whombat/protocol/direct';
import { DEFAULT_OPEN_RELAY_URL, RELAY_CLOSE, RELAY_SUBPROTOCOL } from '@whombat/protocol/relay';
import type { DirectAddresses } from '@whombat/protocol/session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boxRoutes, rememberedBoxRelay } from '../managed/box-routes';
import type { ByteStreamLike, RelaySocket, SecureChannelPort, SecureConnectionLike } from './connector';
import { dialRelay } from './connector';
import { createDirectConnector, createRoutedConnector } from './direct';
import { createFakeAppliance } from './fake';
import {
  type ConnectRoute,
  type OpenRelayStorage,
  openRelayMemory,
  openRelayRoute,
  openRelayUrlOf,
  rememberingOpenRelay,
} from './open';
import { createSecureSession } from './secure';
import { ConnectError, type SessionConnector, type WireConnection } from './wire';

const BOX = '12D3KooWBoxAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const WORKER = 'wss://w1.relay.whombat.com/v1/connect';
const DOOR = 'wss://home.whombat.app/v1/direct';
const TAILNET = 'wss://home.tail1234.ts.net:4480/v1/direct';
const LAN = 'ws://192.168.1.20:4480/v1/direct';

const DIRECT: DirectAddresses = {
  port: 4480,
  lan: ['192.168.1.20'],
  tailscale: 'home.tail1234.ts.net',
  routes: [
    { way: 'lan', socket: LAN, web: 'http://192.168.1.20:4480/' },
    { way: 'tailscale', socket: TAILNET, web: 'https://home.tail1234.ts.net:4480/' },
  ],
};

/**
 * What answers at a socket URL, after `afterMs` when given. A relay (`whombat-relay.v1`): `ready` and then the box with
 * that PeerId, `ready` and then a box that closes the stream with `refuse` before its handshake (it admits a stream only
 * after the relay's `ready`), a close code after the hello, or nothing. A direct listener: the box (fast-open v2), a
 * close code, or nothing.
 */
type Answer =
  | { peer: string; afterMs?: number }
  | { refuse: number; afterMs?: number }
  | { close: number; reason?: string }
  | 'silent';

function world(answers: Record<string, Answer>) {
  const opened: { url: string; protocol: string | string[]; sent: unknown[]; closed: () => boolean }[] = [];
  class Socket implements RelaySocket {
    readyState = 0;
    binaryType = 'blob';
    protocol = '';
    listeners = new Map<string, Set<(e: unknown) => void>>();
    sent: unknown[] = [];
    constructor(
      readonly url: string,
      offered: string | string[],
    ) {
      opened.push({ url, protocol: offered, sent: this.sent, closed: () => this.readyState === 3 });
      const relay = offered === RELAY_SUBPROTOCOL;
      const answer = answers[url] ?? 'silent';
      this.protocol = relay
        ? RELAY_SUBPROTOCOL
        : 'peer' in Object(answer)
          ? DIRECT_SUBPROTOCOL_V2_INTERACTIVE
          : '';
      if (answer === 'silent') return;
      const open = () => {
        // A direct listener refuses at once; a relay refuses after the hello.
        if (!relay && 'close' in answer) return this.emit('close', { code: answer.close });
        if (this.readyState === 3) return;
        this.readyState = 1;
        this.emit('open', {});
      };
      if (!relay && 'afterMs' in answer && answer.afterMs) setTimeout(open, answer.afterMs);
      else queueMicrotask(open);
    }
    /** Settles when the stream closes, from either end. */
    ended = new Promise<void>((resolve) => this.addEventListener('close', () => resolve()));
    send(data: string | Uint8Array) {
      if (typeof data !== 'string') return;
      const hello = JSON.parse(data) as { t: string };
      this.sent.push(hello);
      const answer = answers[this.url] ?? 'silent';
      if (hello.t !== 'hello' || answer === 'silent') return;
      const reply = () => {
        if (this.readyState === 3) return;
        if ('close' in answer) {
          this.readyState = 3;
          return this.emit('close', { code: answer.close, reason: answer.reason ?? '' });
        }
        this.emit('message', {
          data: JSON.stringify({
            t: 'welcome',
            v: 1,
            conn: 'conn_000001',
            heartbeatMs: 20_000,
            maxMessage: 262_144,
          }),
        });
        this.emit('message', { data: JSON.stringify({ t: 'ready' }) });
        // The box looks at the stream only now, and closes it.
        if ('refuse' in answer)
          queueMicrotask(() => {
            this.readyState = 3;
            this.emit('close', { code: answer.refuse, reason: '' });
          });
      };
      if ('afterMs' in answer && answer.afterMs) setTimeout(reply, answer.afterMs);
      else queueMicrotask(reply);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      // As a browser's: the close event comes after the call.
      queueMicrotask(() => this.emit('close', { code: 1000 }));
    }
    addEventListener(type: string, l: (e: unknown) => void) {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(l);
    }
    removeEventListener(type: string, l: (e: unknown) => void) {
      this.listeners.get(type)?.delete(l);
    }
    emit(type: string, event: unknown) {
      for (const l of [...(this.listeners.get(type) ?? [])]) l(event);
    }
  }
  const plain: ByteStreamLike = {
    read: () => new Promise(() => {}),
    write: () => true,
    drained: async () => {},
    close: async () => {},
    abort: () => {},
  };
  // The "secure channel" checks the pin against whoever answered behind the socket it runs on.
  const streams = new Map<ByteStreamLike, Socket>();
  const secure: SecureChannelPort<string> = {
    byteStream: (socket) => {
      const stream = { ...plain };
      streams.set(stream, socket as unknown as Socket);
      return stream;
    },
    async openInitiator(o) {
      const socket = streams.get(o.stream);
      const answer = answers[socket?.url ?? ''];
      // A stream the box closed before it answered: the handshake's read ends.
      if (answer && answer !== 'silent' && 'refuse' in answer) {
        await socket?.ended;
        throw new Error('the stream ended');
      }
      if (
        !answer ||
        answer === 'silent' ||
        !('peer' in answer) ||
        answer.peer !== o.expectedAppliancePeerId
      ) {
        const e = new Error('mismatch') as Error & { code: string };
        e.code = 'PEER_MISMATCH';
        throw e;
      }
      const conn: SecureConnectionLike = {
        remotePeerId: answer.peer,
        rekeyRequired: false,
        close: async () => {},
        abort: () => {},
      };
      return conn;
    },
    secureByteStream: () => plain,
  };
  const socket = (url: string, protocol: string | string[]) => new Socket(url, protocol);
  const connector = (
    routes: () => readonly ConnectRoute[],
    extra: { staggerMs?: number; onRoute?: (route: ConnectRoute) => void } = {},
  ) =>
    createDirectConnector({
      routes,
      secure,
      identity: async () => 'me',
      appliance: { peerId: BOX },
      socket,
      dialTimeoutMs: 60_000,
      openDialTimeoutMs: 60_000,
      ...extra,
    });
  return { opened, socket, connector };
}

const request = () => ({ class: 'interactive' as const, signal: new AbortController().signal });

describe('the open hello (open-route.md ORT-01, ORT-03)', () => {
  const dial = (answer: Answer) => {
    const w = world({ [WORKER]: answer });
    const done = dialRelay(
      w.socket,
      { url: WORKER, to: BOX, class: 'bulk', timeoutMs: 60_000, signal: new AbortController().signal },
      () => 'ready',
    );
    return { w, done };
  };

  it('asks for the box by its PeerId, with no ticket, on the relay’s subprotocol', async () => {
    const { w, done } = dial({ peer: BOX });
    await expect(done).resolves.toBe('ready');
    expect(w.opened[0]).toMatchObject({ url: WORKER, protocol: RELAY_SUBPROTOCOL });
    expect(w.opened[0]?.sent).toEqual([{ t: 'hello', v: 1, to: BOX, class: 'bulk' }]);
  });

  it('reads 4404 and an older relay’s 4400 as “try the next way in”, and the relay’s limits as busy', async () => {
    for (const close of [RELAY_CLOSE.applianceOffline, RELAY_CLOSE.badHello, RELAY_CLOSE.forbidden]) {
      await expect(dial({ close }).done).rejects.toMatchObject({ reason: 'offline' });
    }
    await expect(
      dial({ close: RELAY_CLOSE.rateLimited, reason: JSON.stringify({ retryAfterMs: 2000 }) }).done,
    ).rejects.toMatchObject({ reason: 'busy', retryAfterMs: 2000 });
  });
});

describe('the open route among the box’s ways', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens through the relay by PeerId when the box is there, and the door is never dialed', async () => {
    const w = world({ [WORKER]: { peer: BOX }, [DOOR]: { peer: BOX } });
    const c = w.connector(() => [
      openRelayRoute(WORKER),
      { way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' },
    ]);
    await expect(c.connect(request())).resolves.toBeDefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.opened.map((o) => o.url)).toEqual([WORKER]);
  });

  it('moves on at once when the relay doesn’t know the box (4404)', async () => {
    const w = world({ [WORKER]: { close: RELAY_CLOSE.applianceOffline }, [DOOR]: { peer: BOX } });
    const c = w.connector(
      () => [openRelayRoute(WORKER), { way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' }],
      {
        staggerMs: 60_000,
      },
    );
    await expect(c.connect(request())).resolves.toBeDefined();
    expect(w.opened.map((o) => o.url)).toEqual([WORKER, DOOR]);
  });

  it('doesn’t wait for the relay’s answer before dialing the door', async () => {
    const w = world({ [WORKER]: 'silent', [DOOR]: { peer: BOX } });
    const c = w.connector(
      () => [openRelayRoute(WORKER), { way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' }],
      {
        staggerMs: 20,
      },
    );
    const opening = c.connect(request());
    await vi.advanceTimersByTimeAsync(20);
    await expect(opening).resolves.toBeDefined();
    expect(w.opened.map((o) => o.url)).toEqual([WORKER, DOOR]);
    expect(w.opened[0]?.closed()).toBe(true);
  });

  it('stops on another identity behind the relay, as on the ticketed relay, but not at an old address', async () => {
    const other = '12D3KooWOtherBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
    const relayed = world({ [WORKER]: { peer: other }, [DOOR]: { peer: BOX } });
    const c = relayed.connector(
      () => [openRelayRoute(WORKER), { way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' }],
      {
        staggerMs: 60_000,
      },
    );
    await expect(c.connect(request())).rejects.toMatchObject({ reason: 'identity_mismatch' });
    const addressed = world({ [TAILNET]: { peer: other }, [WORKER]: { peer: BOX } });
    const d = addressed.connector(() => [DIRECT.routes[1] as ConnectRoute, openRelayRoute(WORKER)], {
      staggerMs: 60_000,
    });
    await expect(d.connect(request())).resolves.toBeDefined();
  });

  it('is offline, never a refusal, when no way answers and the relay said 4404', async () => {
    const w = world({
      [DEFAULT_OPEN_RELAY_URL]: { close: RELAY_CLOSE.applianceOffline },
      [DOOR]: { close: 4403 },
    });
    const c = w.connector(() => [
      openRelayRoute(null),
      { way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' },
    ]);
    const error = await c.connect(request()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectError);
    expect((error as ConnectError).reason).toBe('offline');
  });

  it('counts the open route only once the box let it in: a refusal after `ready` moves on to the door', async () => {
    const door: ConnectRoute = { way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' };
    for (const refuse of [RELAY_CLOSE.rateLimited, RELAY_CLOSE.forbidden]) {
      const w = world({ [WORKER]: { refuse }, [DOOR]: { peer: BOX } });
      const used: ConnectRoute[] = [];
      const direct = w.connector(() => [openRelayRoute(WORKER), door], {
        staggerMs: 60_000,
        onRoute: (r) => used.push(r),
      });
      let relayed = 0;
      const ways: string[] = [];
      const c = createRoutedConnector({
        direct,
        relay: {
          connect: async () => {
            relayed += 1;
            return {} as WireConnection;
          },
        },
        relayAfterMs: 60_000,
        onWay: (way) => ways.push(way),
      });
      await expect(c.connect(request())).resolves.toBeDefined();
      expect(w.opened.map((o) => o.url)).toEqual([WORKER, DOOR]);
      expect(used).toEqual([door]);
      expect({ ways, relayed }).toEqual({ ways: ['direct'], relayed: 0 });
      // The next connection starts at the door that let it in, not at the open route again.
      await expect(c.connect(request())).resolves.toBeDefined();
      expect(w.opened.map((o) => o.url)).toEqual([WORKER, DOOR, DOOR]);
    }
  });

  it('keeps dialing the door it started when the box refuses the open route after `ready`', async () => {
    const w = world({
      [WORKER]: { refuse: RELAY_CLOSE.rateLimited, afterMs: 50 },
      [DOOR]: { peer: BOX, afterMs: 60 },
    });
    const c = w.connector(
      () => [openRelayRoute(WORKER), { way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' }],
      { staggerMs: 20 },
    );
    const opening = c.connect(request());
    await vi.advanceTimersByTimeAsync(80);
    await expect(opening).resolves.toBeDefined();
    expect(w.opened.map((o) => o.url)).toEqual([WORKER, DOOR]);
  });

  it('gives up the door it is still dialing once the open route’s handshake completed', async () => {
    const w = world({ [WORKER]: { peer: BOX, afterMs: 50 }, [DOOR]: 'silent' });
    const c = w.connector(
      () => [openRelayRoute(WORKER), { way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' }],
      { staggerMs: 20 },
    );
    const opening = c.connect(request());
    await vi.advanceTimersByTimeAsync(50);
    await expect(opening).resolves.toBeDefined();
    expect(w.opened.map((o) => o.url)).toEqual([WORKER, DOOR]);
    expect(w.opened[0]?.closed()).toBe(false);
    expect(w.opened[1]?.closed()).toBe(true);
  });

  it('keeps the identity stop behind the relay when the ticketed relay races it', async () => {
    const other = '12D3KooWOtherBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
    const w = world({ [WORKER]: { peer: other }, [DOOR]: { peer: BOX } });
    let relayed = 0;
    const c = createRoutedConnector({
      direct: w.connector(
        () => [openRelayRoute(WORKER), { way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' }],
        { staggerMs: 60_000 },
      ),
      relay: {
        connect: async () => {
          relayed += 1;
          return {} as WireConnection;
        },
      },
      relayAfterMs: 60_000,
    });
    await expect(c.connect(request())).rejects.toMatchObject({ reason: 'identity_mismatch' });
    expect(relayed).toBe(0);
  });

  it('gives an organization’s ticketed relay its turn at once when the open route and the door fail', async () => {
    const w = world({ [WORKER]: { close: RELAY_CLOSE.applianceOffline } });
    const wire = {} as WireConnection;
    let relayed = 0;
    const relay: SessionConnector = {
      connect: async () => {
        relayed += 1;
        return wire;
      },
    };
    const c = createRoutedConnector({
      direct: w.connector(() => [openRelayRoute(WORKER)]),
      relay,
      relayAfterMs: 60_000,
    });
    await expect(c.connect(request())).resolves.toBe(wire);
    expect(relayed).toBe(1);
  });
});

describe('where the open route opens', () => {
  it('uses the relay the box named last, else the default; never one the contract doesn’t allow', () => {
    expect(openRelayRoute(WORKER)).toEqual({ way: 'open', socket: WORKER });
    expect(openRelayRoute(null).socket).toBe(DEFAULT_OPEN_RELAY_URL);
    expect(openRelayRoute('ws://relay.example/v1/connect').socket).toBe(DEFAULT_OPEN_RELAY_URL);
    expect(openRelayRoute('wss://relay.example/elsewhere').socket).toBe(DEFAULT_OPEN_RELAY_URL);
  });

  it('keeps only a relay on Whombat’s own relay hosts and standard port, whatever a box names', () => {
    expect(openRelayUrlOf(DEFAULT_OPEN_RELAY_URL)).toBe(DEFAULT_OPEN_RELAY_URL);
    expect(openRelayUrlOf(WORKER)).toBe(WORKER);
    expect(openRelayUrlOf('wss://w2.eu.relay.whombat.com:443/v1/connect')).not.toBeNull();
    for (const url of [
      'wss://relay.example.com/v1/connect',
      'wss://evilrelay.whombat.com/v1/connect',
      'wss://relay.whombat.com.example.com/v1/connect',
      'wss://whombat.com/v1/connect',
      'wss://w1.relay.whombat.com:8443/v1/connect',
    ])
      expect(openRelayUrlOf(url)).toBeNull();
    // A box that names another server is neither remembered nor dialed: the default relay stays.
    const memory = openRelayMemory();
    memory.set(BOX, 'wss://relay.example.com/v1/connect');
    expect(memory.get(BOX)).toBeNull();
    expect(openRelayRoute('wss://relay.example.com/v1/connect').socket).toBe(DEFAULT_OPEN_RELAY_URL);
  });

  it('hears the relay from each welcome of a session', async () => {
    const appliance = createFakeAppliance({
      account: { id: 'acc_mara', name: 'Mara' },
      openRelay: WORKER,
      handle: async () => ({ status: 200, body: {} }),
    });
    const heard: (string | null)[] = [];
    const session = createSecureSession({
      connector: { connect: (r) => appliance.connector.connect(r), welcomed: (w) => heard.push(w.openRelay) },
    });
    const opened = new Promise<void>((resolve) => {
      const stop = session.onState((state) => {
        if (state.status !== 'open') return;
        stop();
        resolve();
      });
    });
    session.connect();
    await opened;
    session.close();
    expect(heard).toEqual([WORKER]);
  });

  it('recovers a linked box after an old app saved false, then uses its welcome on reconnect and restart', () => {
    let saved = JSON.stringify({ [BOX]: false, local: false });
    const load = () =>
      openRelayMemory(() => ({
        getItem: () => saved,
        setItem: (_, value) => {
          saved = value;
        },
      }));
    const memory = load();
    const own = 'https://home.whombat.app/';
    const routes = (book: typeof memory) =>
      boxRoutes({ own, openRelay: rememberedBoxRelay(book, BOX, own), secureOnly: true }).map(
        (r) => r.socket,
      );
    expect(routes(memory)).toEqual([DEFAULT_OPEN_RELAY_URL, DOOR]);
    const connector = rememberingOpenRelay({ connect: async () => ({}) as WireConnection }, memory, BOX);
    connector.welcomed?.({ edition: 'community', openRelay: WORKER });
    expect(routes(memory)).toEqual([WORKER, DOOR]);
    expect(routes(load())).toEqual([WORKER, DOOR]);
    expect(rememberedBoxRelay(load(), 'local', null)).toBe(false);
    expect(rememberedBoxRelay(load(), 'local', 'https://home.whombat.app.example.com/')).toBe(false);
    connector.welcomed?.({ edition: 'community', openRelay: 'wss://evil.example/v1/connect' });
    expect(memory.get(BOX)).toBe(false);
  });

  it('keeps each box’s relay from its welcomes, forgets it when a welcome names none, and survives a restart', () => {
    const data = new Map<string, string>();
    const storage: OpenRelayStorage = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
    };
    const memory = openRelayMemory(() => storage);
    const base: SessionConnector = { connect: async () => ({}) as WireConnection };
    const c = rememberingOpenRelay(base, memory, BOX);
    const said = (openRelay: string | null, edition: 'commercial' | 'community' = 'commercial') =>
      c.welcomed?.({ openRelay, edition });
    said(WORKER);
    expect(memory.get(BOX)).toBe(WORKER);
    expect(openRelayMemory(() => storage).get(BOX)).toBe(WORKER);
    said('wss://evil.example/elsewhere');
    expect(memory.get(BOX)).toBeNull();
    said(WORKER);
    said(null);
    expect(openRelayMemory(() => storage).get(BOX)).toBeNull();
    // A local box without a relay in its welcome remembers that choice.
    said(null, 'community');
    expect(openRelayMemory(() => storage).get(BOX)).toBe(false);
    expect(
      boxRoutes({ openRelay: memory.get(BOX), own: 'https://home.whombat.app/', secureOnly: true }),
    ).toEqual([{ way: 'tailscale', socket: DOOR, web: 'https://home.whombat.app/' }]);
    // Storage that throws costs only the memory across restarts.
    const broken = openRelayMemory(() => {
      throw new Error('blocked');
    });
    broken.set(BOX, WORKER);
    expect(broken.get(BOX)).toBe(WORKER);
  });
});

describe('the order of a box’s ways (open-route.md: network, Tailscale, open route, door)', () => {
  const sockets = (input: Parameters<typeof boxRoutes>[0]) => boxRoutes(input).map((r) => r.socket);
  const own = 'https://home.whombat.app/';

  it('on the web: Tailscale, the open route, the door (no plain ws:// from an https page)', () => {
    expect(sockets({ direct: DIRECT, own, openRelay: WORKER, secureOnly: true })).toEqual([
      TAILNET,
      WORKER,
      DOOR,
    ]);
    expect(sockets({ own, secureOnly: true })).toEqual([DEFAULT_OPEN_RELAY_URL, DOOR]);
    expect(sockets({ secureOnly: true })).toEqual([DEFAULT_OPEN_RELAY_URL]);
  });

  it('on the phone’s Wi-Fi: the home network first; on cellular the home network last', () => {
    expect(sockets({ direct: DIRECT, own, openRelay: WORKER, secureOnly: false })).toEqual([
      LAN,
      TAILNET,
      WORKER,
      DOOR,
    ]);
    expect(sockets({ direct: DIRECT, own, openRelay: WORKER, secureOnly: false, cellular: true })).toEqual([
      TAILNET,
      WORKER,
      DOOR,
      LAN,
    ]);
  });
});
