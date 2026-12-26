// @vitest-environment node
// The two ends of the real handshake need the same typed-array realm.
import type { HomeSealedPipe } from '@whombat/client/home-box/v2';
import {
  createHomeConnection,
  homeConnectionApi,
  homeConnectionOpening,
  localSpeechAllowed,
  memoryOwnHomeBoxStore,
  type OwnHomeBox,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import { FAKE_WORLD_HOME_ADDRESS, fakeWorldHomeScenario } from '@whombat/client/home-box-app/fake-world';
import { createFakeWorldHomeBox, fakeWorldStreamPipe } from '@whombat/client/home-box-app/fake-world-box';
import { deriveSeedKeypair } from '@whombat/core/audit';
import {
  fingerprint,
  generateIdentity,
  generateWebCryptoIdentity,
  memoryByteStreamPair,
  peerIdFromEd25519PublicKey,
} from '@whombat/secure-channel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { privateHomeAddress } from './homeLanAddress';
import { openWebHomeLan, prepareHomeLan } from './homeLanSocket';
import { createHomeBoxHub, type HomeBoxHub } from './hub';
import { wipeAllWebHomeStartSnapshots } from './startCacheWipe';
import { holdWarmWebHomeConnection } from './warmPool';

const ip = FAKE_WORLD_HOME_ADDRESS;
const pair = deriveSeedKeypair('linden-lane', 'home-web-test');
const box = peerIdFromEd25519PublicKey(
  Uint8Array.from(pair.publicKey.match(/../g) ?? [], (h) => Number.parseInt(h, 16)),
);

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Make the normal route an option and count any attempts, without opening a network socket. */
function offerLink(hub: HomeBoxHub) {
  const attempts: string[] = [];
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor(url: string) {
        attempts.push(url);
        throw new Error('Offline');
      }
    },
  );
  hub.heardOwnLink(box, { on: true, host: FAKE_HOME_OWN_HOST });
  return attempts;
}

/** Real Home handshake in both directions. The normal session may already be open from Manage. */
async function setup(options: { remote?: boolean; otherBox?: boolean; unknownBrowser?: boolean } = {}) {
  const { identity } = await generateWebCryptoIdentity();
  const home = fakeWorldHomeScenario('shared', {
    now: new Date(),
    key: { key: box, fingerprint: fingerprint(box), seed: pair.secretKey },
    networks: [],
  });
  const way = home?.people.flatMap((p) => p.ways).find((w) => w.kind === 'browser');
  if (!home || way?.kind !== 'browser') throw new Error('Missing fixture browser');
  if (!options.unknownBrowser) way.key = identity.peerId;
  const server = createFakeWorldHomeBox({ home, publicKey: pair.publicKey, save() {} });
  const paired: OwnHomeBox = {
    box: options.otherBox ? (await generateIdentity()).peerId : box,
    name: home.name,
    fingerprint: home.fingerprint,
    handle: home.handle,
    ownLink: false,
    address: null,
    joined: home.since,
  };
  const own = memoryOwnHomeBoxStore([paired]);
  function pipe(route: 'home_network' | 'own_link'): HomeSealedPipe {
    const [mine, theirs] = memoryByteStreamPair();
    server.accept('app', theirs, 'app', route);
    return { ...fakeWorldStreamPipe(mine), route };
  }
  const openLan = vi.fn(async (_address: string, _signal: AbortSignal) => pipe('home_network'));
  const hub = createHomeBoxHub({
    own,
    identity: { get: async () => identity },
    open: vi.fn(),
    openWhombat: vi.fn(),
    appVersion: '1.0.0',
    deviceName: () => 'Browser',
    openLan,
  });
  const held = options.remote
    ? holdWarmWebHomeConnection(box, () =>
        createHomeConnection({
          box,
          reach: () => [{ route: 'own_link' }],
          openRoute: async () => pipe('own_link'),
          identity: async () => identity,
          appKind: 'browser',
          appVersion: '1.0.0',
        }),
      )
    : null;
  const source = hub.connection(paired.box);
  if (!source || !hub.connectLocal) throw new Error('Missing connection');
  held?.release();
  await homeConnectionOpening(source)();
  const connect = (use: 'speech' | 'home', address = ip, signal = new AbortController().signal) =>
    hub.connectLocal?.(paired.box, address, use, signal);
  const close = () => {
    hub.forget(paired.box);
    server.stop();
  };
  return { hub, source, own, paired, connect, openLan, close, pipe, server };
}

describe('an explicit browser connection to an already paired home', () => {
  it('prepares without dialing and carries only the chosen frame through the worker to the fixed app port', async () => {
    // Keep real MessagePorts and the worker's message handler, faking only the two browser endpoints.
    const worker = { onmessage: vi.fn() };
    const urls: string[] = [];
    const closed = vi.fn();
    vi.stubGlobal('self', worker);
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal(
      'Worker',
      class extends EventTarget {
        postMessage(data: unknown, ports: MessagePort[]) {
          worker.onmessage({ data, ports });
        }
      },
    );
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = 1;
        readyState = 1;
        onopen?: () => void;
        onmessage?: (event: { data: ArrayBuffer }) => void;
        constructor(url: string) {
          urls.push(url);
          queueMicrotask(() => this.onopen?.());
        }
        send(data: ArrayBuffer) {
          this.onmessage?.({ data });
        }
        close = closed;
      },
    );
    await import('./homeLanWorker');
    const abort = new AbortController();
    expect(prepareHomeLan()).toBeTruthy();
    await expect(openWebHomeLan('example.com', abort.signal)).rejects.toThrow();
    const invalid = new MessageChannel();
    worker.onmessage({ data: 'example.com', ports: [invalid.port2] });
    invalid.port1.close();
    expect(urls).toEqual([]);
    const pipe = await openWebHomeLan(ip, abort.signal);
    expect(pipe.route).toBe('home_network');
    expect(urls).toEqual([`ws://${ip}:4792/app`]);
    const answer = new Promise<Uint8Array>((resolve) => pipe.onData(resolve));
    const bytes = new Uint8Array([5, 4, 3, 2, 1]);
    await pipe.send(bytes.subarray(1, 4));
    expect(await answer).toEqual(new Uint8Array([4, 3, 2]));
    abort.abort();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    await expect(pipe.send(bytes)).rejects.toThrow();
  });

  it('accepts only canonical private IPv4 literals, without URLs, ports or link-local targets', () => {
    for (const address of [ip, '172.16.0.4', '172.31.255.8', '192.168.9.9']) {
      expect(privateHomeAddress(` ${address} `)).toBe(address);
    }
    for (const invalid of [
      null,
      1,
      '',
      'home.local',
      'ws://10.100.0.3:4792/app',
      '10.100.0.1/letters',
      '10.100.0.1:8080',
      '10.100.0.1@example.com',
      '10.100.0.1#x',
      '127.0.0.1',
      '203.0.113.1',
      '169.254.169.254',
      '172.15.0.1',
      '172.32.0.1',
      '192.169.0.1',
      '10.0.0.256',
      '10.0.0.01',
      '10.0.0.1e0',
      '10.0.0.-1',
      '10..0.1',
      '10.0.2',
      '0x0a.100.0.1',
      '::1',
      '10.100.0.1\n.example.com',
    ]) {
      expect(privateHomeAddress(invalid)).toBeNull();
    }
  });

  it('opens while Link is off and replaces the hub session only after authentication, without saving an address', async ({
    onTestFinished,
  }) => {
    const { hub, source, openLan, own, connect, close } = await setup();
    onTestFinished(close);
    expect(source.state().phase).toBe('closed');
    await expect(connect('speech')).resolves.toBeNull();
    await expect(connect('home', 'example.com')).resolves.toBeNull();
    await expect(hub.connectLocal?.('unknown', ip, 'home', new AbortController().signal)).resolves.toBeNull();
    expect(openLan).not.toHaveBeenCalled();
    const before = hub.entries();
    const opening = connect('home');
    expect(hub.connection(box)).toBe(source);
    const local = await opening;
    expect(local?.state()).toMatchObject({
      phase: 'open',
      route: 'home_network',
      reach: { route: 'home_network', address: ip },
    });
    expect(hub.entries()).not.toBe(before);
    expect(hub.connection(box)).toBe(local);
    expect(hub.seen?.(box)?.route).toBe('home_network');
    expect(own.list()[0]?.address).toBeNull();
    expect(hub.entries()[0]?.reach).toEqual([]);
    expect(await local?.probe?.()).toBe(true);
    local?.retry();
    expect(local?.state().phase).toBe('closed');
    expect(openLan).toHaveBeenCalledOnce();
  });

  it.each([{ otherBox: true }, { unknownBrowser: true }])(
    'rejects a different peer or an unpaired browser key (%j)',
    async (options) => {
      const { hub, source, paired, connect, close } = await setup(options);
      try {
        await expect(connect('home')).resolves.toBeNull();
        expect(hub.connection(paired.box)).toBe(source);
      } finally {
        close();
      }
    },
  );

  it('ends an active local session on sign-out, including its recording guard', async ({
    onTestFinished,
  }) => {
    const { connect, close } = await setup();
    onTestFinished(close);
    const local = await connect('home');
    if (!local) throw new Error('No local session');
    const current = homeConnectionApi(local).reviewSession?.();
    expect(current?.()).toBe(true);
    await wipeAllWebHomeStartSnapshots();
    expect(current?.()).toBe(false);
    expect(local.state().phase).toBe('closed');
  });

  it('resumes automatic routes on a main session retry with the recording guard invalidated', async ({
    onTestFinished,
  }) => {
    const { connect, close, hub, openLan } = await setup();
    onTestFinished(close);
    const local = await connect('home');
    if (!local) throw new Error('No local session');
    const current = homeConnectionApi(local).reviewSession?.();
    expect(current?.()).toBe(true);
    const links = offerLink(hub);
    local.retry();
    expect(current?.()).toBe(false);
    await homeConnectionOpening(local)();
    expect(openLan).toHaveBeenCalledOnce();
    expect(links).toContain(`wss://${FAKE_HOME_OWN_HOST}/app`);
  });

  it('rejects a relay welcome and a changed resident role without dropping the remote session', async ({
    onTestFinished,
  }) => {
    const { hub, source, openLan, pipe, server, connect, close } = await setup({ remote: true });
    onTestFinished(close);
    openLan.mockImplementationOnce(async () => pipe('own_link'));
    await expect(connect('speech')).resolves.toBeNull();
    const person = server.home().people.find((p) => p.role === 'member');
    if (!person) throw new Error('Missing resident');
    person.role = 'admin';
    await expect(connect('speech')).resolves.toBeNull();
    expect(source.state()).toMatchObject({ phase: 'open', route: 'own_link' });
    expect(hub.connection(box)).toBe(source);
  });

  it('cancels the socket if the browser forgets this home while opening', async () => {
    const { hub, openLan, connect, close } = await setup();
    let started!: (signal: AbortSignal) => void;
    const dialing = new Promise<AbortSignal>((resolve) => {
      started = resolve;
    });
    openLan.mockImplementationOnce(
      (_address, signal) =>
        new Promise((_resolve, reject) => {
          started(signal);
          signal.addEventListener('abort', () => reject(new Error('cancelled')));
        }),
    );
    const opening = connect('home');
    const signal = await dialing;
    close();
    expect(signal.aborted).toBe(true);
    await expect(opening).resolves.toBeNull();
    expect(hub.connection(box)).toBeNull();
  });

  it('keeps speech on a separate local session and never redials it', async ({ onTestFinished }) => {
    const { hub, source, connect, openLan, close } = await setup({ remote: true });
    onTestFinished(close);
    const links = offerLink(hub);
    const local = await connect('speech');
    if (!local) throw new Error('No speech session');
    onTestFinished(() => local.close());
    expect(localSpeechAllowed(local.state())).toBe(true);
    expect(hub.connection(box)).toBe(source);
    expect(source.state()).toMatchObject({ phase: 'open', route: 'own_link' });
    const still = homeConnectionApi(local).reviewSession?.();
    expect(still?.()).toBe(true);
    expect(await local.probe?.()).toBe(true);
    local.retry();
    expect(still?.()).toBe(false);
    await homeConnectionOpening(local)();
    expect(links).toEqual([]);
    expect(local.state().phase).toBe('closed');
    expect(openLan).toHaveBeenCalledOnce();
  });
});
