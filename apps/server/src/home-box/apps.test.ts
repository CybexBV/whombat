/**
 * The apps' own Home box code against the fake Home box, through a real Whombat (docs/decisions/home.md): joining by
 * the letters or an invite (`@whombat/client` `homeBoxApp/join.ts`), the person's connection with its tries again,
 * refusals and new sessions (`connection.ts`), and the ways it opens (`routes.ts`: a Whombat's tunnel, a WebSocket on
 * the home network). The app's calls go to this Whombat's `HomeBoxService` as its session would carry them; the Home
 * box is `startFakeHomeBoxV2`, which speaks the real sealed channels. The apps' code is imported from its package's
 * source, since the fake Home box is the server's.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_API, HOME_BOX_PORTS, type LinkedBox, type PeerIdString } from '@whombat/home-api/v2';
import { RELAY_SUBPROTOCOL } from '@whombat/protocol/relay';
import { HOME_V2_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { generateIdentity, type Identity } from '@whombat/secure-channel';
import { nodeWebSocketByteStream } from '@whombat/secure-channel/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { type HomeBoxReach, homeBoxEntries } from '../../../../packages/client/src/homeBox/v2/boxes';
import type { HomeSealedPipe } from '../../../../packages/client/src/homeBox/v2/session';
import { openWhombatTunnelPipe } from '../../../../packages/client/src/homeBox/v2/tunnel-pipe';
import {
  createHomeConnection,
  type HomeConnection,
  type HomeConnectionState,
} from '../../../../packages/client/src/homeBoxApp/connection';
import {
  findHomeBoxes,
  inviteDirectly,
  inviteThroughWhombat,
  joinCodeOf,
  joinDirectly,
  joinThroughWhombat,
} from '../../../../packages/client/src/homeBoxApp/join';
import {
  type HomeOwnLinkOptions,
  homeNetworkAppUrl,
  homeNetworkLettersUrl,
  homeRouteOpener,
} from '../../../../packages/client/src/homeBoxApp/routes';
import type {
  ApplianceSession,
  ConnectionState,
  SessionEvent,
  SubscriptionHandlers,
} from '../../../../packages/client/src/session/types';
import type { SessionPrincipal } from '../managed/trust';
import { RealtimeBus } from '../realtime/bus';
import type { Services } from '../services';
import { createOwnAddressLinkConnector, type OwnLinkConnector } from './own-link';
import { HomeBoxService } from './service';
import { type FakeHomeBoxV2Handle, startFakeHomeBoxV2 } from './testing';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const SOON = { timeout: 5_000, interval: 20 };
const PHONE = { kind: 'phone', device: 'Pixel 9' } as const;
const BROWSER = { kind: 'browser', device: 'Firefox on a Mac' } as const;

/** One Whombat with its owner's session to it, as the app holds it. */
interface TestWhombat {
  identity: Identity;
  svc: HomeBoxService;
  session: ApplianceSession;
  /** The owner's session to it drops: what is under way fails, as a lost connection does. */
  drop(): void;
  /** Called on each `tunnel.send` the app makes through it. */
  onTunnelSend: (() => void) | null;
  boxes(): Promise<readonly LinkedBox[]>;
}

async function startWhombat(
  boxes: FakeHomeBoxV2Handle[],
  options: { connectOwnLink?: OwnLinkConnector } = {},
): Promise<TestWhombat> {
  const home = mkdtempSync(join(tmpdir(), 'wb-home-apps-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const bus = new RealtimeBus();
  const services = {
    config: { WHOMBAT_HOME: home },
    // The Whombat's owner, as its people table would answer.
    db: {
      select: () => ({
        from: () => ({
          where: () =>
            Promise.resolve([{ id: 'prn_owner', burrowId: 'bur_home', kind: 'person', memberAccess: null }]),
        }),
      }),
    },
    bus,
    clock: () => new Date(),
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  } as unknown as Services;
  const identity = await generateIdentity();
  const svc = new HomeBoxService(services, {
    whombatIdentity: identity,
    discover: async () => boxes.map((b) => b.discovered()),
    ...(options.connectOwnLink ? { connectOwnLink: options.connectOwnLink } : {}),
    link: { reconnectBaseMs: 40, reconnectMaxMs: 80, addWaitMs: 300 },
  });
  svc.start();
  cleanups.push(() => svc.close());
  const owner = {
    peerId: '12D3KooWOwnerPeer00000000000000000000000000000000000',
    publicKey: new Uint8Array(32),
    endpoint: { id: 'end_owner', accountId: 'acc_owner', revokedAt: null },
    account: { id: 'acc_owner', name: 'Owner' },
    protocolMinor: HOME_V2_MINOR,
  } as unknown as SessionPrincipal;
  const sessionId = `ses_${identity.peerId.slice(-8)}`;

  let state: ConnectionState = {
    status: 'open',
    info: {
      protocol: { major: SESSION_PROTOCOL.major, minor: HOME_V2_MINOR },
      capabilities: [],
      appliance: { id: identity.peerId, name: null },
    },
  } as unknown as ConnectionState;
  const stateListeners = new Set<(s: ConnectionState) => void>();
  const whombat: TestWhombat = {
    identity,
    svc,
    onTunnelSend: null,
    session: {
      state: () => state,
      onState(listener: (s: ConnectionState) => void) {
        stateListeners.add(listener);
        return () => stateListeners.delete(listener);
      },
      async invoke(op: string, input: unknown) {
        if (state.status !== 'open') throw new Error('Whombat session closed');
        if (op !== 'homeBox.call') throw new Error(`not a Home call: ${op}`);
        if ((input as { call: string }).call === 'tunnel.send') whombat.onTunnelSend?.();
        if (state.status !== 'open') throw new Error('Whombat session closed');
        const body = await svc.handleCall(owner, input as never, { sessionId });
        return { status: 200, body, headers: {} };
      },
      subscribe(topics: readonly string[], handlers: SubscriptionHandlers) {
        let wanted = new Set(topics);
        const off = bus.onFrame((frame) => {
          if (wanted.has(frame.topic))
            handlers.onEvent({ topic: frame.topic, event: frame.event } as unknown as SessionEvent);
        });
        queueMicrotask(() => handlers.onReady?.({ resumed: false, topics: [...wanted], denied: [] }));
        return {
          setTopics: (next: readonly string[]) => {
            wanted = new Set(next);
          },
          close: off,
        };
      },
    } as unknown as ApplianceSession,
    drop() {
      state = { status: 'closed', reason: 'network' } as unknown as ConnectionState;
      for (const listener of [...stateListeners]) listener(state);
    },
    async boxes() {
      const answer = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'boxes', input: {} });
      if (!answer.ok) throw new Error(`boxes refused: ${answer.error.code}`);
      return (answer.output as { boxes: LinkedBox[] }).boxes;
    },
  };
  return whombat;
}

async function startBox(options: Parameters<typeof startFakeHomeBoxV2>[0] = {}) {
  const box = await startFakeHomeBoxV2(options);
  cleanups.push(() => box.close());
  return box;
}

/** The owner claims the Home box through their Whombat, which links it. */
async function claim(box: FakeHomeBoxV2Handle, whombat: TestWhombat, owner: Identity) {
  const [found] = await findHomeBoxes(whombat.session);
  if (!found) throw new Error('the Whombat sees no Home box');
  const claimed = await joinThroughWhombat({
    whombat: {
      session: whombat.session,
      link: { key: whombat.identity.peerId as PeerIdString, name: 'Home' },
    },
    handle: found.box,
    letters: box.letters() as never,
    name: 'Mara Okafor',
    identity: owner,
    joiner: BROWSER,
  });
  if (claimed.ok !== true) throw new Error(`claim failed: ${JSON.stringify(claimed)}`);
  return { claimed, handle: found.box };
}

function connect(input: {
  box: FakeHomeBoxV2Handle;
  identity: Identity;
  reach: () => readonly HomeBoxReach[];
  whombat?: (device: string) => ApplianceSession | null;
  webSocket?: (url: string) => WebSocket;
  ownLink?: HomeOwnLinkOptions;
  appKind?: 'phone' | 'browser';
  retryDelaysMs?: readonly number[];
}): HomeConnection {
  const connection = createHomeConnection({
    box: input.box.peerId,
    reach: input.reach,
    openRoute: homeRouteOpener({
      whombat: input.whombat ?? (() => null),
      ...(input.webSocket && { webSocket: input.webSocket as never }),
      ...(input.ownLink && { ownLink: input.ownLink }),
    }),
    identity: async () => input.identity,
    appKind: input.appKind ?? 'browser',
    appVersion: '3.300.0',
    retryDelaysMs: input.retryDelaysMs ?? [30],
  });
  cleanups.push(() => connection.close());
  return connection;
}

const phase = (connection: HomeConnection) => connection.state().phase;
const opened = (connection: HomeConnection) =>
  connection.state() as Extract<HomeConnectionState, { phase: 'open' }>;

/** The Home box's address on the phone's home network, as its screen shows it. */
const HOME_ADDRESS = '192.168.1.40';

/** A phone's WebSocket to the Home box's app port at `HOME_ADDRESS`, carried to the fake Home box's app port. */
function homeNetworkSocket(box: FakeHomeBoxV2Handle, dialed: string[] = []) {
  return (url: string) => {
    dialed.push(url);
    return new WebSocket(url.replace(`${HOME_ADDRESS}:${HOME_BOX_PORTS.app}`, `127.0.0.1:${box.appPort}`));
  };
}

describe('joining a Home box from the app, through a Whombat', () => {
  it('claims it by the letters and links it; a second person waits for the owner while their Whombat waits too', async () => {
    const box = await startBox({ initialLetters: 'KXQMTR' });
    const home = await startWhombat([box]);
    const mara = await generateIdentity();
    const { claimed } = await claim(box, home, mara);
    expect(claimed).toMatchObject({ box: box.peerId, role: 'owner', you: 'Mara Okafor' });
    expect(claimed.linked).toMatchObject({ state: 'linked', box: box.peerId, you: { role: 'owner' } });

    // Teo joins from his phone through his own Whombat, which he names as his link.
    const office = await startWhombat([box]);
    const teo = await generateIdentity();
    const [seen] = await findHomeBoxes(office.session);
    const waits: { code: string; home: string }[] = [];
    const joining = joinThroughWhombat({
      whombat: {
        session: office.session,
        link: { key: office.identity.peerId as PeerIdString, name: 'Office' },
      },
      handle: seen?.box as never,
      letters: box.letters() as never,
      name: 'Teo',
      identity: teo,
      joiner: PHONE,
      onWaiting: (w) => waits.push(w),
    });

    // The owner sees the join with Teo's Whombat in it; the app shows the code to read out.
    await vi.waitFor(() => expect(box.waitingJoins()).toHaveLength(1), SOON);
    const [waiting] = box.waitingJoins();
    expect(waiting).toMatchObject({ name: 'Teo', appKey: teo.peerId, linkKey: office.identity.peerId });
    await vi.waitFor(() => expect(waits).toHaveLength(1), SOON);
    expect(waits[0]).toMatchObject({ code: joinCodeOf(teo), home: 'Linden Lane' });
    // While it waits, Teo's Whombat has asked for its link and waits for the same yes.
    await vi.waitFor(async () => {
      expect(await office.boxes()).toMatchObject([{ state: 'waiting_approval', box: box.peerId }]);
    }, SOON);

    box.approveJoin(waiting?.join as never, 'member');
    expect(await joining).toMatchObject({ ok: true, box: box.peerId, role: 'member', you: 'Teo' });
    await vi.waitFor(async () => {
      expect(await office.boxes()).toMatchObject([{ state: 'linked', you: { name: 'Teo', role: 'member' } }]);
    }, SOON);
    // Mara's Whombat still links it as hers.
    expect(await home.boxes()).toMatchObject([{ state: 'linked', you: { role: 'owner' } }]);
  });

  it('says so when the letters are wrong, and names no link through a Whombat the person doesn’t own', async () => {
    const box = await startBox({ initialLetters: 'KXQMTR' });
    const home = await startWhombat([box]);
    const [found] = await findHomeBoxes(home.session);
    const wrong = await joinThroughWhombat({
      whombat: { session: home.session, link: null },
      handle: found?.box as never,
      letters: 'TRKXQM',
      name: 'Mara Okafor',
      identity: await generateIdentity(),
      joiner: BROWSER,
    });
    expect(wrong).toEqual({ ok: false, error: { code: 'wrong_letters' } });

    const joined = await joinThroughWhombat({
      whombat: { session: home.session, link: null },
      handle: found?.box as never,
      letters: box.letters() as never,
      name: 'Mara Okafor',
      identity: await generateIdentity(),
      joiner: BROWSER,
    });
    expect(joined).toMatchObject({ ok: true, role: 'owner', linked: null });
    expect(await home.boxes()).toEqual([]);
  });

  it('uses an invite; another Home box is named so, and a connection that drops is out of reach', async () => {
    const box = await startBox();
    const home = await startWhombat([box]);
    const [found] = await findHomeBoxes(home.session);
    const ines = box.addPerson({ name: 'Ines Rahman', role: 'admin' });
    const through = { session: home.session, link: null };
    const use = async (invite: { box: string; code: string }, identity?: Identity) =>
      inviteThroughWhombat({
        whombat: through,
        handle: found?.box as never,
        invite: invite as never,
        identity: identity ?? (await generateIdentity()),
        joiner: PHONE,
      });

    const code = box.createInvite(ines.person, 'app');
    expect(await use({ box: box.peerId, code })).toMatchObject({
      ok: true,
      box: box.peerId,
      you: 'Ines Rahman',
      role: 'admin',
      linked: null,
    });
    expect(await use({ box: box.peerId, code })).toEqual({
      ok: false,
      error: { code: 'invite', problem: 'used' },
    });

    // An invite whose key isn't this Home box's: the code is never sent.
    const elsewhere = (await generateIdentity()).peerId;
    expect(await use({ box: elsewhere, code: box.createInvite(ines.person, 'app') })).toEqual({
      ok: false,
      error: { code: 'invite', problem: 'other_box' },
    });

    // The person's connection to the Whombat drops as the sealed channel starts.
    home.onTunnelSend = () => home.drop();
    const dropped = await use({ box: box.peerId, code: box.createInvite(ines.person, 'app') });
    expect(dropped).toMatchObject({ ok: false, error: { code: 'unreachable' } });
  });
});

describe('a Home box without any Whombat, on the phone’s home network', () => {
  it('is claimed over the home network, and its own address opens only once the owner switches its own Link on', async () => {
    const box = await startBox({ initialLetters: 'KXQMTR' });
    const noor = await generateIdentity();
    const dialed: string[] = [];
    const letters = (typed: string) =>
      joinDirectly({
        transport: {
          homeNetwork: { address: HOME_ADDRESS, webSocket: homeNetworkSocket(box, dialed) as never },
        },
        letters: typed as never,
        name: 'Noor',
        identity: noor,
        joiner: PHONE,
      });

    expect(await letters('TRKXQM')).toEqual({ ok: false, error: { code: 'wrong_letters' } });
    expect(box.claimed()).toBe(false);
    // A wrong try shows new letters on its screen.
    expect(await letters(box.letters() as string)).toMatchObject({
      ok: true,
      box: box.peerId,
      role: 'owner',
      you: 'Noor',
      linked: null,
    });
    expect(dialed).toEqual([homeNetworkLettersUrl(HOME_ADDRESS), homeNetworkLettersUrl(HOME_ADDRESS)]);

    // Her phone opens her sealed session on the home network; the own Link is off, with nothing waiting.
    const home = connect({
      box,
      identity: noor,
      reach: () => [{ route: 'home_network', address: HOME_ADDRESS, handle: box.boxHandle }],
      webSocket: homeNetworkSocket(box) as never,
      appKind: 'phone',
    });
    await vi.waitFor(() => expect(phase(home)).toBe('open'), SOON);
    expect(opened(home)).toMatchObject({
      route: 'home_network',
      you: { name: 'Noor', role: 'owner' },
      reach: { route: 'home_network', address: HOME_ADDRESS },
    });
    expect(await home.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });
    const off = await home.session()?.call('ownLink', {});
    expect(off).toMatchObject({ on: false, state: 'off' });
    expect(off?.pending ?? null).toBeNull();

    // Its own address doesn't exist while the own Link is off.
    const refused = await new Promise<string>((resolve) => {
      const socket = new WebSocket(`${box.ownAddressUrl}/app`);
      socket.addEventListener('open', () => {
        socket.close();
        resolve('open');
      });
      socket.addEventListener('error', () => resolve('error'));
    });
    expect(refused).toBe('error');
    const door = connect({
      box,
      identity: noor,
      reach: () => [{ route: 'own_link', host: box.ownAddressUrl }],
    });
    await vi.waitFor(() => expect(door.state()).toMatchObject({ phase: 'closed', why: 'unreachable' }), SOON);

    // Noor switches it on from her phone at home: the door opens her session on its next try.
    expect(await home.session()?.call('ownLink.set', { on: true })).toMatchObject({
      on: true,
      state: 'connected',
    });
    await vi.waitFor(() => expect(phase(door)).toBe('open'), SOON);
    expect(opened(door)).toMatchObject({ route: 'own_link', you: { name: 'Noor', role: 'owner' } });
    expect(await door.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });
  });

  it('shows the code that adds its own Link to the owner’s account while that waits, and not once it is added', async () => {
    const code = {
      code: 'KXQM-TRWY',
      url: 'https://account.example.com/add?code=KXQM-TRWY',
      expiresAt: '2030-01-01T00:00:00.000Z',
    };
    // What the account service answers the Home box's Link: a code once the Link starts, none once it is added.
    let waiting: typeof code | null = null;
    const box = await startBox({
      initialLetters: 'KXQMTR',
      onOwnLinkChange: (on) => {
        if (on) waiting = code;
      },
      ownLinkPending: () => waiting,
    });
    const noor = await generateIdentity();
    await joinDirectly({
      transport: { homeNetwork: { address: HOME_ADDRESS, webSocket: homeNetworkSocket(box) as never } },
      letters: box.letters() as never,
      name: 'Noor',
      identity: noor,
      joiner: PHONE,
    });
    const home = connect({
      box,
      identity: noor,
      reach: () => [{ route: 'home_network', address: HOME_ADDRESS, handle: box.boxHandle }],
      webSocket: homeNetworkSocket(box) as never,
      appKind: 'phone',
    });
    await vi.waitFor(() => expect(phase(home)).toBe('open'), SOON);

    expect(await home.session()?.call('ownLink.set', { on: true })).toMatchObject({
      on: true,
      pending: code,
    });
    expect(await home.session()?.call('ownLink', {})).toMatchObject({ on: true, pending: code });

    // The owner added it to their account: the code goes away while the Link stays on.
    waiting = null;
    const added = await home.session()?.call('ownLink', {});
    expect(added).toMatchObject({ on: true, state: 'connected' });
    expect(added?.pending ?? null).toBeNull();

    // Switched off, it shows no code even when the account service still has one.
    waiting = code;
    const off = await home.session()?.call('ownLink.set', { on: false });
    expect(off).toMatchObject({ on: false, state: 'off' });
    expect(off?.pending ?? null).toBeNull();
  });
});

describe('the person’s connection to a Home box', () => {
  async function linkedHome() {
    const box = await startBox({ initialLetters: 'KXQMTR' });
    const home = await startWhombat([box]);
    const mara = await generateIdentity();
    await claim(box, home, mara);
    return { box, home, mara };
  }

  it('opens through a Whombat once it is up, and opens a new session when the person’s role changes', async () => {
    const { box, home, mara } = await linkedHome();
    let up = false;
    const connection = connect({
      box,
      identity: mara,
      reach: () => [{ route: 'whombat', device: 'dev_home' }],
      whombat: (device) => (up && device === 'dev_home' ? home.session : null),
    });
    await vi.waitFor(
      () => expect(connection.state()).toMatchObject({ phase: 'closed', why: 'unreachable' }),
      SOON,
    );
    expect(connection.state()).toHaveProperty('retryAt', expect.any(String));

    // The Whombat is back: the next try opens by itself.
    up = true;
    await vi.waitFor(() => expect(phase(connection)).toBe('open'), SOON);
    expect(opened(connection)).toMatchObject({
      route: 'whombat',
      you: { name: 'Mara Okafor', role: 'owner' },
      reach: { route: 'whombat', device: 'dev_home' },
    });
    expect(await connection.session()?.call('me', {})).toMatchObject({ name: 'Mara Okafor', role: 'owner' });
    connection.close();

    // A new role is a new session at once, not after the next try's wait (a minute here).
    const patient = connect({
      box,
      identity: mara,
      reach: () => [{ route: 'whombat', device: 'dev_home' }],
      whombat: () => home.session,
      retryDelaysMs: [60_000],
    });
    await vi.waitFor(() => expect(phase(patient)).toBe('open'), SOON);
    const live: string[] = [];
    patient.onLive((event) => live.push(event.type === 'read_again' ? event.why : event.type));
    const first = patient.session();
    await box.sendAppBye(mara.peerId as PeerIdString, 'role_changed');
    await vi.waitFor(() => expect(live).toContain('reopened'), SOON);
    expect(phase(patient)).toBe('open');
    expect(patient.session()).not.toBe(first);
  });

  it('stops when the Home box doesn’t know the person, and ends for good when they are removed', async () => {
    const { box, home } = await linkedHome();
    const reach = () => [{ route: 'whombat', device: 'dev_home' } as const];
    const whombat = () => home.session;

    const stranger = connect({ box, identity: await generateIdentity(), reach, whombat });
    await vi.waitFor(() => expect(phase(stranger)).toBe('refused'), SOON);
    expect(stranger.state()).toMatchObject({ refusal: { reason: 'unknown_key' } });

    const inesKey = await generateIdentity();
    const ines = box.addPerson({
      name: 'Ines Rahman',
      role: 'member',
      appKey: inesKey.peerId as PeerIdString,
    });
    const connection = connect({ box, identity: inesKey, reach, whombat });
    await vi.waitFor(() => expect(phase(connection)).toBe('open'), SOON);
    await box.removePerson(ines.person);
    await vi.waitFor(
      () => expect(connection.state()).toMatchObject({ phase: 'closed', why: 'removed' }),
      SOON,
    );
    expect(connection.state()).toHaveProperty('retryAt', null);
  });

  it('goes straight to the Home box on the phone’s home network, and a browser goes through a Whombat', async () => {
    const { box, home, mara } = await linkedHome();
    // The Home box's app port, as the phone reaches it on the home network: each WebSocket carries the sealed channel
    // to the fake Home box (here over the Whombat's link, which only stands in for the network).
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/app' });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => wss.close(() => resolve())));
    const sockets = new Set<import('ws').WebSocket>();
    wss.on('connection', (socket) => {
      sockets.add(socket);
      const pending: Uint8Array[] = [];
      let pipe: HomeSealedPipe | null = null;
      socket.on('message', (data: Buffer) => {
        const bytes = new Uint8Array(data);
        if (pipe) void pipe.send(bytes).catch(() => socket.terminate());
        else pending.push(bytes);
      });
      void openWhombatTunnelPipe({ session: home.session, to: { to: 'home_box', box: box.peerId } }).then(
        async (opened) => {
          pipe = opened;
          opened.onData((bytes) => socket.send(bytes));
          opened.onClose(() => socket.terminate());
          socket.on('close', () => void opened.close());
          for (const bytes of pending.splice(0)) await opened.send(bytes);
        },
        () => socket.terminate(),
      );
    });
    const port = (wss.address() as { port: number }).port;
    const asked: string[] = [];
    const webSocket = (url: string) => {
      asked.push(url);
      return new WebSocket(url.replace(`:${HOME_BOX_PORTS.app}/`, `:${port}/`));
    };
    const ways = () =>
      [
        { route: 'home_network', address: '127.0.0.1', handle: box.boxHandle },
        { route: 'whombat', device: 'dev_home' },
      ] as const;

    const phone = connect({ box, identity: mara, reach: () => [...ways()], webSocket, appKind: 'phone' });
    await vi.waitFor(() => expect(phase(phone)).toBe('open'), SOON);
    expect(opened(phone).reach).toMatchObject({ route: 'home_network', address: '127.0.0.1' });
    expect(asked).toEqual([homeNetworkAppUrl('127.0.0.1')]);
    expect(await phone.session()?.call('me', {})).toMatchObject({ name: 'Mara Okafor' });

    // The home network goes away: the phone says it can't reach the Home box and tries again later.
    for (const socket of sockets) socket.terminate();
    await vi.waitFor(() => expect(phone.state()).toMatchObject({ phase: 'closed' }), SOON);

    const browser = connect({
      box,
      identity: mara,
      reach: () => [...ways()],
      whombat: () => home.session,
    });
    await vi.waitFor(() => expect(phase(browser)).toBe('open'), SOON);
    expect(opened(browser).reach).toMatchObject({ route: 'whombat', device: 'dev_home' });
  });

  it('reaches a Home box directly via its own address and via a relay, with a Home-only owner, person 1 (1 Whombat) and person 2 (2 Whombats)', async () => {
    const box = await startBox({ initialLetters: 'HMNWKP' });

    // Minimal in-process relay speaking `whombat-relay.v1` that splices client binary streams into `box.acceptOwnLinkStream`.
    const relayServer = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/v1/connect' });
    await new Promise<void>((resolve) => relayServer.once('listening', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => relayServer.close(() => resolve())));
    relayServer.on('connection', (ws) => {
      let spliced = false;
      ws.on('message', (data, isBinary) => {
        if (spliced) return;
        if (isBinary) {
          ws.close(1002);
          return;
        }
        const hello = JSON.parse(data.toString('utf8')) as { t?: string; ticket?: string };
        if (hello.t !== 'hello' || hello.ticket !== 'homebox-relay-ticket') {
          ws.close(4401);
          return;
        }
        ws.send(
          JSON.stringify({
            t: 'welcome',
            v: 1,
            conn: 'conn_relay_1',
            maxMessage: 65_536,
            heartbeatMs: 15_000,
          }),
        );
        ws.send(JSON.stringify({ t: 'ready' }));
        spliced = true;
        const stream = nodeWebSocketByteStream(ws as never, { maxMessageBytes: 65_536 });
        void box.acceptOwnLinkStream(stream).finally(() => ws.close());
      });
    });
    const relayPort = (relayServer.address() as { port: number }).port;
    const relayUrl = `ws://127.0.0.1:${relayPort}/v1/connect`;

    // 1. Home-only person (Noor) claims the Home box from her phone on the home network (no Whombat at all), and
    // switches its own Link on there: only then is it on the relay and at its own address.
    const noor = await generateIdentity();
    const claimed = await joinDirectly({
      transport: { homeNetwork: { address: HOME_ADDRESS, webSocket: homeNetworkSocket(box) as never } },
      letters: box.letters() as never,
      name: 'Noor',
      identity: noor,
      joiner: PHONE,
    });
    expect(claimed).toMatchObject({ ok: true, box: box.peerId, role: 'owner', you: 'Noor', linked: null });
    const noorHome = connect({
      box,
      identity: noor,
      reach: () => [{ route: 'home_network', address: HOME_ADDRESS, handle: box.boxHandle }],
      webSocket: homeNetworkSocket(box) as never,
      appKind: 'phone',
    });
    await vi.waitFor(() => expect(phase(noorHome)).toBe('open'), SOON);
    expect(await noorHome.session()?.call('ownLink.set', { on: true })).toMatchObject({
      on: true,
      state: 'connected',
    });

    // Noor opens a session via the relay (`whombat-relay.v1` + `whombat-home/2 app\n`), which sees her own Link on.
    const noorRelay = connect({
      box,
      identity: noor,
      reach: () => [{ route: 'own_link' }],
      ownLink: {
        resolve: () => ({ ticket: async () => ({ ticket: 'homebox-relay-ticket', relayUrl }) }),
        relaySocket: (url, protocol) => {
          expect(protocol).toBe(RELAY_SUBPROTOCOL);
          return new WebSocket(url, protocol) as never;
        },
      },
      appKind: 'phone',
    });
    await vi.waitFor(() => expect(phase(noorRelay)).toBe('open'), SOON);
    expect(opened(noorRelay)).toMatchObject({ route: 'own_link', reach: { route: 'own_link' } });
    expect(await noorRelay.session()?.call('ownLink', {})).toMatchObject({
      on: true,
      state: 'connected',
    });

    // Noor ALSO opens a session directly via the Home box's own-address door (`ws://.../app`).
    const noorDoor = connect({
      box,
      identity: noor,
      reach: () => [{ route: 'own_link', host: box.ownAddressUrl }],
      appKind: 'browser',
    });
    await vi.waitFor(() => expect(phase(noorDoor)).toBe('open'), SOON);
    expect(opened(noorDoor)).toMatchObject({ route: 'own_link', reach: { route: 'own_link' } });

    // 2. Person 1 (Mara) joins with 1 Whombat on the home network.
    const maraWhombat = await startWhombat([box]);
    const mara = await generateIdentity();
    const [seenByMara] = await findHomeBoxes(maraWhombat.session);
    const maraJoining = joinThroughWhombat({
      whombat: {
        session: maraWhombat.session,
        link: { key: maraWhombat.identity.peerId as PeerIdString, name: 'Mara Whombat' },
      },
      handle: seenByMara?.box as never,
      letters: box.letters() as never,
      name: 'Mara',
      identity: mara,
      joiner: BROWSER,
    });
    await vi.waitFor(async () => {
      const joins = await noorRelay.session()?.call('joins', {});
      expect(joins?.joins).toHaveLength(1);
    }, SOON);
    const maraJoin = (await noorRelay.session()?.call('joins', {}))?.joins[0];
    await noorRelay.session()?.call('joins.approve', { join: maraJoin?.join as never, role: 'admin' });
    const maraJoined = await maraJoining;
    expect(maraJoined).toMatchObject({ ok: true, role: 'admin', you: 'Mara' });
    await vi.waitFor(async () => {
      expect(await maraWhombat.boxes()).toMatchObject([{ state: 'linked', link: { state: 'connected' } }]);
    }, SOON);

    // 3. Person 2 (Teo) joins with Whombat B on LAN, then links remote Whombat C over own_link via owner's invite!
    const teoHomeWhombat = await startWhombat([box]);
    const teoOfficeWhombat = await startWhombat([], {
      connectOwnLink: createOwnAddressLinkConnector({
        urlFor: () => `${box.ownAddressUrl}/channel`,
      }),
    });
    const teo = await generateIdentity();
    const [seenByTeo] = await findHomeBoxes(teoHomeWhombat.session);
    const teoJoining = joinThroughWhombat({
      whombat: {
        session: teoHomeWhombat.session,
        link: { key: teoHomeWhombat.identity.peerId as PeerIdString, name: 'Teo Home' },
      },
      handle: seenByTeo?.box as never,
      letters: box.letters() as never,
      name: 'Teo',
      identity: teo,
      joiner: BROWSER,
    });
    await vi.waitFor(async () => {
      const joins = await noorRelay.session()?.call('joins', {});
      expect(joins?.joins).toHaveLength(1);
    }, SOON);
    const teoJoin = (await noorRelay.session()?.call('joins', {}))?.joins[0];
    const teoApproved = await noorRelay
      .session()
      ?.call('joins.approve', { join: teoJoin?.join as never, role: 'member' });
    expect(await teoJoining).toMatchObject({ ok: true, role: 'member', you: 'Teo' });
    await vi.waitFor(async () => {
      expect(await teoHomeWhombat.boxes()).toMatchObject([{ state: 'linked', link: { state: 'connected' } }]);
    }, SOON);

    // Owner makes an invite for Teo's remote office Whombat; Teo redeems it directly over own_link!
    const madeInvite = await noorRelay.session()?.call('invites.make', {
      person: teoApproved?.person as never,
      kind: 'whombat',
    });
    const invited = await inviteDirectly({
      transport: { ownLink: { host: box.ownAddressUrl } },
      whombat: {
        session: teoOfficeWhombat.session,
        link: { key: teoOfficeWhombat.identity.peerId as PeerIdString, name: 'Teo Office' },
      },
      invite: madeInvite?.link as never,
      identity: teo,
      joiner: BROWSER,
    });
    expect(invited).toMatchObject({ ok: true, box: box.peerId, role: 'member', you: 'Teo' });
    await vi.waitFor(async () => {
      expect(await teoOfficeWhombat.boxes()).toMatchObject([
        { state: 'linked', link: { state: 'connected' } },
      ]);
    }, SOON);

    // Each person's box list shows the Home box once with only their own Whombats.
    const [teoEntry] = homeBoxEntries({
      whombats: [
        { device: 'dev_teo_home', name: 'Teo Home', online: true, boxes: await teoHomeWhombat.boxes() },
        { device: 'dev_teo_office', name: 'Teo Office', online: true, boxes: await teoOfficeWhombat.boxes() },
      ],
      own: [],
      app: 'web',
    });
    expect(teoEntry?.via.map((v) => v.device)).toEqual(['dev_teo_home', 'dev_teo_office']);

    // Open Mara's and Teo's sessions through their Whombats.
    const maraConn = connect({
      box,
      identity: mara,
      reach: () => [{ route: 'whombat', device: 'dev_mara' }],
      whombat: (d) => (d === 'dev_mara' ? maraWhombat.session : null),
    });
    const teoConn = connect({
      box,
      identity: teo,
      reach: () => [
        { route: 'whombat', device: 'dev_teo_home' },
        { route: 'whombat', device: 'dev_teo_office' },
      ],
      whombat: (d) =>
        d === 'dev_teo_home'
          ? teoHomeWhombat.session
          : d === 'dev_teo_office'
            ? teoOfficeWhombat.session
            : null,
    });
    await vi.waitFor(() => expect(phase(maraConn)).toBe('open'), SOON);
    await vi.waitFor(() => expect(phase(teoConn)).toBe('open'), SOON);

    // Privacy: nobody sees another person's Whombat names or keys.
    const noorPeople = await noorRelay.session()?.call('people', {});
    expect(JSON.stringify(noorPeople)).not.toContain('Mara Whombat');
    expect(JSON.stringify(noorPeople)).not.toContain('Teo Home');
    expect(JSON.stringify(noorPeople)).not.toContain('Teo Office');
    expect(JSON.stringify(noorPeople)).not.toContain(maraWhombat.identity.peerId);
    expect(JSON.stringify(noorPeople)).not.toContain(teoHomeWhombat.identity.peerId);
    expect(JSON.stringify(noorPeople)).not.toContain(teoOfficeWhombat.identity.peerId);
    const maraPeople = await maraConn.session()?.call('people', {});
    expect(maraPeople?.people.every((p) => p.ways === null)).toBe(true);
    const teoPeople = await teoConn.session()?.call('people', {});
    expect(teoPeople?.people.every((p) => p.ways === null)).toBe(true);

    // Removing Teo's first Whombat leaves Teo connected via his second (remote own_link) Whombat!
    teoHomeWhombat.drop();
    await vi.waitFor(
      () => expect(opened(teoConn).reach).toEqual({ route: 'whombat', device: 'dev_teo_office' }),
      SOON,
    );
    expect(await teoConn.session()?.call('me', {})).toMatchObject({ name: 'Teo', role: 'member' });

    // Removing Teo does not affect Mara or Home-only Noor.
    await noorRelay.session()?.call('people.remove', { person: teoApproved?.person as never });
    await vi.waitFor(() => expect(teoConn.state()).toMatchObject({ phase: 'closed', why: 'removed' }), SOON);
    await vi.waitFor(async () => expect(await teoOfficeWhombat.boxes()).toEqual([]), SOON);
    expect(await maraConn.session()?.call('me', {})).toMatchObject({ name: 'Mara', role: 'admin' });
    expect(await noorRelay.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });

    // Removing Mara does not affect Home-only Noor (neither her relay session nor her own-address session).
    const maraPersonId = maraJoined.ok === true ? maraJoined.person : '';
    await noorRelay.session()?.call('people.remove', { person: maraPersonId as never });
    await vi.waitFor(() => expect(maraConn.state()).toMatchObject({ phase: 'closed', why: 'removed' }), SOON);
    await vi.waitFor(async () => expect(await maraWhombat.boxes()).toEqual([]), SOON);
    expect(await noorRelay.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });
    expect(await noorDoor.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });
  });
});
