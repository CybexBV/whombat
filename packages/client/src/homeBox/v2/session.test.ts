/**
 * Client-side Home API 2 tests (`@whombat/client/home-box/v2`):
 * - `openWhombatTunnelPipe` over an `ApplianceSession` (tunnel open, topic subscription, pipelined 32 KiB chunks,
 *   in-order sealed delivery, session disconnect teardown, topic denial).
 * - `openHomeAppSession` & `openHomeAppSessionOverPipe`: route failover (`home_network` -> `own_link`),
 *   sealed call/result, `live` delivery + `read_again` (`gap`), unknown live kind skipped, `bye` close, `app_refused`.
 * - `joinHomeBoxOverPipe` & `joinHomeBoxByInviteOverPipe`: pure-JS CPace against a real Noise XX responder.
 * - `whombatSpeaksHomeV2` and the link file's examples.
 */
import {
  AppFrame,
  Build,
  type BuilderStatus,
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_LETTERS_PROLOGUE,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_SEALED_PIECE_BYTES,
  homeJoinCpaceInputs,
  homePasskeyEndpointMessage,
  homeTunnelTopic,
  JoinFrame,
  type PeerIdString,
  type TunnelClosedWhy,
  type TunnelId,
} from '@whombat/home-api/v2';
import {
  BUILD_READY,
  BUILDER_STATUS,
  CALL_EXAMPLES,
  CONNECTOR_CALL_EXAMPLES,
  DISCOVERED_2_9,
  HOME_BOX,
  KEYS,
  LINK_FILE_EXAMPLES,
} from '@whombat/home-api/v2/examples';
import { base64urlDecode } from '@whombat/protocol';
import { cpaceResponderRespond } from '@whombat/protocol/claim';
import { HOME_V2_MINOR } from '@whombat/protocol/session';
import { acceptResponder, generateIdentity, type Identity } from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import { homeAppApi } from '../../homeBoxApp/api';
import { prepareHomeKit, readHomeKit, reviewHomeRestore } from '../../homeBoxApp/backupKit';
import { createHomeConnection } from '../../homeBoxApp/connection';
import { TeachingFlow } from '../../homeBoxApp/teachingFlow';
import type {
  ApplianceSession,
  ConnectionState,
  SessionEvent,
  SubscriptionHandlers,
} from '../../session/types';
import {
  decodeBase64,
  deriveHomeJoinConfirmTags,
  encodeBase64,
  HOME_CALL_TIMEOUT_MS,
  type HomeSealedPipe,
  homePasskeyEndpointOf,
  joinHomeBoxByInviteOverPipe,
  joinHomeBoxOverPipe,
  openHomeAppSession,
  openHomeAppSessionOverPipe,
  openWhombatTunnelPipe,
  pipeByteStream,
  whombatSpeaksHomeV2,
} from './index';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Creates a connected pair of in-memory `HomeSealedPipe`s for pure client-side Noise XX tests. */
function memoryPipePair(): [HomeSealedPipe, HomeSealedPipe] {
  let closed = false;
  const listenersA = new Set<(b: Uint8Array) => void>();
  const listenersB = new Set<(b: Uint8Array) => void>();
  const closeA = new Set<(w: TunnelClosedWhy) => void>();
  const closeB = new Set<(w: TunnelClosedWhy) => void>();
  const earlyA: Uint8Array[] = [];
  const earlyB: Uint8Array[] = [];

  const endBoth = (why: TunnelClosedWhy) => {
    if (closed) return;
    closed = true;
    for (const l of [...closeA]) l(why);
    for (const l of [...closeB]) l(why);
    closeA.clear();
    closeB.clear();
  };

  const make = (
    myData: Set<(b: Uint8Array) => void>,
    myEarly: Uint8Array[],
    myClose: Set<(w: TunnelClosedWhy) => void>,
    peerData: Set<(b: Uint8Array) => void>,
    peerEarly: Uint8Array[],
  ): HomeSealedPipe => ({
    route: 'whombat',
    async send(bytes) {
      if (closed) throw new Error('Pipe closed');
      const copy = new Uint8Array(bytes);
      queueMicrotask(() => {
        if (closed) return;
        if (peerData.size === 0) peerEarly.push(copy);
        else for (const l of [...peerData]) l(copy);
      });
    },
    onData(listener) {
      myData.add(listener);
      for (const b of myEarly.splice(0)) listener(b);
      return () => myData.delete(listener);
    },
    onClose(listener) {
      if (closed) {
        listener('closed');
        return () => {};
      }
      myClose.add(listener);
      return () => myClose.delete(listener);
    },
    async close() {
      endBoth('closed');
    },
  });

  return [
    make(listenersA, earlyA, closeA, listenersB, earlyB),
    make(listenersB, earlyB, closeB, listenersA, earlyA),
  ];
}

type CallAnswer = { ok: true; output: unknown } | { ok: false; error: unknown };

/** Minimal in-process Noise XX Home box responder for pure client tests (no sockets). */
function startInMemoryHomeBox(params: {
  boxIdentity: Identity;
  pipe: HomeSealedPipe;
  allowAppPeerId: PeerIdString;
  api?: { major: number; minor: number };
  welcomeStart?: Record<string, unknown>;
  welcomeOpenRelay?: string;
  answerPing?: boolean;
  onCall?: (call: string, input: unknown) => CallAnswer | Promise<CallAnswer>;
  /** Sees each hello; true lets an unknown key in (a passkey's sign-in). */
  onHello?: (hello: Extract<AppFrame, { t: 'app_hello' }>) => boolean;
}): {
  sendLive: (seq: number, message: Record<string, unknown>) => Promise<void>;
  sendBye: (reason: 'removed' | 'role_changed' | 'restarting') => Promise<void>;
} {
  let activeCh: Awaited<ReturnType<typeof acceptResponder>> | null = null;
  let readyResolve!: () => void;
  const ready = new Promise<void>((r) => {
    readyResolve = r;
  });

  void (async () => {
    const ch = await acceptResponder({
      stream: pipeByteStream(params.pipe),
      identity: params.boxIdentity,
      prologue: HOME_APP_PROLOGUE,
      limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
    });
    activeCh = ch;
    const boxApi = params.api ?? HOME_API;
    await ch.send(
      encoder.encode(
        JSON.stringify({
          t: 'app_ready',
          api: boxApi,
          nonce: 'EBESExQVFhcYGRobHB0eHw',
          homeBox: { kind: 'homebox', name: 'Linden Lane', version: '0.2.0' },
        }),
      ),
    );
    const helloRaw = await ch.receive();
    if (!helloRaw) return;
    const hello = AppFrame.parse(JSON.parse(decoder.decode(helloRaw)));
    if (hello.t !== 'app_hello') return;
    const admitted = params.onHello?.(hello) ?? false;
    if (ch.remotePeerId !== params.allowAppPeerId && !admitted) {
      await ch.send(encoder.encode(JSON.stringify({ t: 'app_refused', reason: 'unknown_key' })));
      await ch.close().catch(() => {});
      return;
    }
    await ch.send(
      encoder.encode(
        JSON.stringify({
          t: 'app_welcome',
          api: boxApi,
          you: { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor', role: 'owner' },
          way: 'hw_marabrowseraaaaa',
          route: 'whombat',
          ...(hello.start && params.welcomeStart ? { start: params.welcomeStart } : {}),
          ...(params.welcomeOpenRelay ? { openRelay: params.welcomeOpenRelay } : {}),
        }),
      ),
    );
    readyResolve();
    for (;;) {
      const raw = await ch.receive();
      if (raw === null) break;
      const frame = AppFrame.parse(JSON.parse(decoder.decode(raw)));
      if (frame.t === 'ping' && params.answerPing !== false) {
        await ch.send(encoder.encode(JSON.stringify({ t: 'pong', n: frame.n })));
      } else if (frame.t === 'call') {
        // Each call answers in its own time, as the Home box's do.
        void (async () => {
          const result = params.onCall
            ? await params.onCall(frame.call, frame.input)
            : { ok: false as const, error: { code: 'unknown_call', call: frame.call } };
          await ch.send(encoder.encode(JSON.stringify({ t: 'result', id: frame.id, result })));
        })().catch(() => {});
      }
    }
  })().catch(() => {});

  return {
    async sendLive(seq, message) {
      await ready;
      await activeCh?.send(encoder.encode(JSON.stringify({ t: 'live', seq, message })));
    },
    async sendBye(reason) {
      await ready;
      await activeCh?.send(encoder.encode(JSON.stringify({ t: 'bye', reason })));
      await activeCh?.close().catch(() => {});
    },
  };
}

describe('Home API 2 client (sealed pipe, app session, failover, pool mapping)', () => {
  it('encodes and decodes base64 cleanly across edge sizes', () => {
    for (const len of [0, 1, 2, 3, 4, 17, 1024]) {
      const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37) & 0xff);
      const b64 = encodeBase64(bytes);
      if (len === 0) {
        expect(b64).toBe('');
      } else {
        expect(decodeBase64(b64)).toEqual(bytes);
      }
    }
  });

  it('opens a Whombat tunnel pipe, pipelines 32 KiB pieces, delivers sealed data, and closes on session drop', async () => {
    const tunnelId = 'tn_AAECAwQFBgcICQoLDA0ODw' as TunnelId;
    const sentSeqs: Array<{ seq: number; bytes: number }> = [];
    const closedTunnels: string[] = [];
    const stateListeners = new Set<(s: ConnectionState) => void>();
    let currentState: ConnectionState = {
      status: 'open',
      info: {
        protocol: { major: 5, minor: HOME_V2_MINOR },
        capabilities: [],
        appliance: { id: KEYS.maraWhombat, name: 'Home Whombat' },
        account: { id: 'acc_1', name: 'Mara', principals: [] },
        endpointId: 'end_1',
        authzGeneration: 1,
        clearCache: false,
        channel: 'app',
        direct: null,
        edition: 'commercial',
      },
    };
    const subRef: { handlers: SubscriptionHandlers | null } = { handlers: null };

    const fakeSession = {
      state: () => currentState,
      onState(l: (s: ConnectionState) => void) {
        stateListeners.add(l);
        return () => stateListeners.delete(l);
      },
      async invoke(_op: string, input: { call: string; input: Record<string, unknown> }) {
        if (input.call === 'tunnel.open') {
          return {
            status: 200,
            body: { ok: true, api: HOME_API, output: { tunnel: tunnelId, route: 'whombat' } },
          };
        }
        if (input.call === 'tunnel.send') {
          const seq = input.input.seq as number;
          const data = input.input.data as string;
          sentSeqs.push({ seq, bytes: decodeBase64(data).byteLength });
          return {
            status: 200,
            body: { ok: true, api: HOME_API, output: { sent: true } },
          };
        }
        if (input.call === 'tunnel.close') {
          closedTunnels.push(input.input.tunnel as string);
          return {
            status: 200,
            body: { ok: true, api: HOME_API, output: { closed: true } },
          };
        }
        throw new Error(`unexpected call ${input.call}`);
      },
      subscribe(topics: readonly string[], handlers: SubscriptionHandlers) {
        expect(topics).toEqual([homeTunnelTopic(tunnelId)]);
        subRef.handlers = handlers;
        queueMicrotask(() => handlers.onReady?.({ resumed: false, topics, denied: [] }));
        return {
          setTopics: () => {},
          close: () => {
            subRef.handlers = null;
          },
        };
      },
    } as unknown as ApplianceSession;

    const pipe = await openWhombatTunnelPipe({
      session: fakeSession,
      to: { to: 'home_box', box: HOME_BOX.key },
    });

    // Sending > 2 * 32 KiB splits into 3 ordered pieces.
    const big = new Uint8Array(HOME_SEALED_PIECE_BYTES * 2 + 100);
    big.fill(0x5a);
    await pipe.send(big);
    expect(sentSeqs).toEqual([
      { seq: 0, bytes: HOME_SEALED_PIECE_BYTES },
      { seq: 1, bytes: HOME_SEALED_PIECE_BYTES },
      { seq: 2, bytes: 100 },
    ]);

    // Receiving sealed event delivers raw bytes.
    const received: Uint8Array[] = [];
    pipe.onData((b) => received.push(b));
    const ev: SessionEvent = {
      topic: homeTunnelTopic(tunnelId),
      at: '2026-12-12T10:00:00.000Z',
      cursor: null,
      event: {
        type: 'homeBox.message',
        api: HOME_API,
        message: {
          kind: 'sealed',
          tunnel: tunnelId,
          seq: 0,
          data: encodeBase64(Uint8Array.from([1, 2, 3, 4])),
        },
      },
    };
    subRef.handlers?.onEvent(ev);
    expect(received).toEqual([Uint8Array.from([1, 2, 3, 4])]);

    // Dropping the Whombat session closes the pipe with `unreachable`.
    const closes: TunnelClosedWhy[] = [];
    pipe.onClose((w) => closes.push(w));
    currentState = { status: 'reconnecting', attempt: 1, reason: 'lost', retryAt: Date.now() + 1000 };
    for (const l of stateListeners) l(currentState);
    expect(closes).toEqual(['unreachable']);
  });

  it('opens a sealed HomeAppSession with route failover, handles live seq gaps with read_again, skips unknown kinds, and handles bye', async () => {
    const boxId = await generateIdentity();
    const appId = await generateIdentity();
    const [clientPipe, boxPipe] = memoryPipePair();

    const responder = startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: boxPipe,
      allowAppPeerId: appId.peerId as PeerIdString,
      onCall: (call) => {
        if (call === 'overview') return { ok: true, output: CALL_EXAMPLES.overview.output };
        return { ok: false, error: { code: 'unknown_call', call } };
      },
    });

    const tried: string[] = [];
    const session = await openHomeAppSession({
      box: boxId.peerId as PeerIdString,
      identity: appId,
      appKind: 'phone',
      appVersion: '3.270.0',
      reach: [
        { route: 'home_network', address: '10.100.20.40', handle: HOME_BOX.handle },
        { route: 'own_link', host: 'linden.example.com' },
      ],
      openRoute: async (_box, reach) => {
        tried.push(reach.route);
        if (reach.route === 'home_network') throw new Error('away from home');
        return clientPipe;
      },
    });

    expect(tried).toEqual(['home_network', 'own_link']);
    expect(session.state()).toMatchObject({
      state: 'open',
      route: 'whombat',
      you: { name: 'Mara Okafor', role: 'owner' },
    });

    expect(await session.call('overview', {})).toEqual(CALL_EXAMPLES.overview.output);

    const liveEvents: unknown[] = [];
    session.onLive((e) => liveEvents.push(e));
    await responder.sendLive(0, { kind: 'changed', what: ['rooms'] });
    // Unknown future kind at seq 1 is counted and skipped without emitting.
    await responder.sendLive(1, { kind: 'future_widget_thing', extra: true });
    // Gap (seq 3 after seq 1) emits `read_again { why: 'gap' }` before delivering seq 3.
    await responder.sendLive(3, { kind: 'changed', what: ['devices'] });

    await new Promise((r) => setTimeout(r, 30));
    expect(liveEvents).toEqual([
      { type: 'message', seq: 0, message: { kind: 'changed', what: ['rooms'] } },
      { type: 'read_again', why: 'gap' },
      { type: 'message', seq: 3, message: { kind: 'changed', what: ['devices'] } },
    ]);

    await responder.sendBye('role_changed');
    await new Promise((r) => setTimeout(r, 30));
    expect(session.state()).toEqual({ state: 'closed', why: 'role_changed' });
  });

  it('checks, lists and restores backups over the owner’s sealed session without sending any kit or passkey bytes', async () => {
    const box = await generateIdentity();
    const identity = await generateIdentity();
    const [pipe, other] = memoryPipePair();
    const calls: unknown[] = [];
    const example = CALL_EXAMPLES;
    const rpId = 'app.whombat.com';
    const credentialId = 'AQID';
    startInMemoryHomeBox({
      boxIdentity: box,
      pipe: other,
      allowAppPeerId: identity.peerId,
      onCall(call, input) {
        calls.push([call, input]);
        if (call === 'personalPasskey.begin')
          return {
            ok: true,
            output: {
              ...example[call].output,
              appliance: box.peerId,
              rpId,
              excludeCredentialIds: [credentialId],
            },
          };
        if (call === 'backup.recovery.check' || call === 'backup.list' || call === 'backup.restore')
          return { ok: true, output: example[call].output };
        return { ok: false, error: { code: 'unknown_call', call } };
      },
    });
    const session = await openHomeAppSessionOverPipe({
      box: box.peerId,
      identity,
      pipe,
      appKind: 'browser',
      appVersion: '3.270.0',
    });
    try {
      const app = homeAppApi(() => session);
      const home = { box: box.peerId, name: 'Linden Lane' };
      const { recoveryCode } = example['backup.recovery.check'].input;
      const platform = { prf: async () => ({ credentialId, output: new Uint8Array(32).fill(7) }) };
      const prepared = await prepareHomeKit(app, home, recoveryCode, rpId);
      const kit = readHomeKit(await prepared.lock(platform));
      const [backup] = (await app.call('backup.list', {})).backups;
      if (!backup) throw new Error('missing backup');
      const review = await reviewHomeRestore(app, home, backup, { kit, platform });
      await review.confirm();
      expect(calls).toEqual([
        ['personalPasskey.begin', { rpId }],
        ['backup.recovery.check', { recoveryCode }],
        ['backup.list', {}],
        ['backup.restore', { name: backup.name, recoveryCode }],
      ]);
    } finally {
      await session.close();
    }
  });

  it('teaches through the real encrypted app session and waits for consent and Start reading separately', async () => {
    const boxId = await generateIdentity();
    const appId = await generateIdentity();
    const [clientPipe, boxPipe] = memoryPipePair();
    const samples = CONNECTOR_CALL_EXAMPLES;
    const calls: [string, unknown][] = [];
    let status: BuilderStatus = samples['builder.learning.set'].output;
    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: boxPipe,
      allowAppPeerId: appId.peerId as PeerIdString,
      onCall: (call, input) => {
        if (call === 'builder.status') return { ok: true, output: status };
        calls.push([call, input]);
        switch (call) {
          case 'builder.learning.set':
            status = { ...status, learning: true, cannot: 'signed_out' };
            return { ok: true, output: status };
          case 'builder.signin.status':
            status = { ...BUILDER_STATUS, build: null, cannot: null };
            break;
          case 'connectors.build.start':
            status = { ...BUILDER_STATUS, canCancel: true };
            break;
        }
        const sample = samples[call as keyof typeof samples];
        return sample
          ? { ok: true, output: sample.output }
          : { ok: false, error: { code: 'unknown_call', call } };
      },
    });
    const session = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: clientPipe,
      identity: appId,
      appKind: 'phone',
      appVersion: '3.270.0',
    });
    const api = homeAppApi(() => session);
    let read = await api.call('builder.status', {});
    const flow = new TeachingFlow(
      api,
      'owner',
      'en',
      () => {},
      async (call) => {
        if (call === 'builder.status') read = await api.call('builder.status', {});
      },
    );
    const detach = flow.attach();
    const view = () => flow.view(read);
    const panel = () => view().panel;
    try {
      view().ask(DISCOVERED_2_9.airGradient);
      expect(panel()?.primary?.disabled).toBe(true);
      await panel()?.settings?.toggle?.();
      panel()?.settings?.action?.run();
      await panel()?.primary?.run({});
      expect(panel()?.link?.url).toMatch(/^https:\/\/claude\.ai\//);
      const { code, signin } = samples['builder.signin.submit'].input;
      await panel()?.primary?.run({ credential: code });
      expect(flow.checking).toBe(signin);
      await flow.checkSignin(signin);
      expect(panel()?.kind).toBe('ask');
      expect(panel()?.notice).toContain('Claude');
      expect(panel()?.primary?.disabled).toBe(false);
      expect(calls.map(([name]) => name)).toEqual([
        'builder.learning.set',
        'builder.signin.start',
        'builder.signin.submit',
        'builder.signin.status',
      ]);
      await panel()?.primary?.run({});
      expect(calls.at(-1)).toEqual(['connectors.build.start', samples['connectors.build.start'].input]);
      expect(panel()?.steps?.current).toBe(1);
      expect(panel()?.secondary).toHaveLength(1);
      status = {
        ...status,
        build: Build.parse(BUILD_READY),
        canCancel: false,
        cannot: null,
      };
      read = await api.call('builder.status', {});
      expect(panel()?.kind).toBe('ready');
      expect(panel()?.groups?.[0]?.rows[0]?.value).toContain('21.4');
      expect(calls).toHaveLength(5);
      await panel()?.primary?.run({ name: 'Air quality', room: 'living-room' });
      expect(calls.at(-1)).toEqual(['connectors.enable', samples['connectors.enable'].input]);
      expect(panel()?.kind).toBe('done');
    } finally {
      detach();
      await session.close();
    }
  });

  it('gives a restore, adding a Matter device and lights off longer than other calls', async () => {
    expect(HOME_CALL_TIMEOUT_MS['matter.commission']).toBeGreaterThanOrEqual(95_000);
    expect(HOME_CALL_TIMEOUT_MS['builder.signin.start']).toBeGreaterThan(120_000);
    expect(HOME_CALL_TIMEOUT_MS['lights.off']).toBeGreaterThanOrEqual(60_000);
    expect(HOME_CALL_TIMEOUT_MS['scenes.apply']).toBeGreaterThan(60_000);
    expect(HOME_CALL_TIMEOUT_MS['backup.restore']).toBeGreaterThan(30 * 60_000);
    const boxId = await generateIdentity();
    const appId = await generateIdentity();
    const [clientPipe, boxPipe] = memoryPipePair();
    const slowly = (output: unknown) =>
      new Promise<CallAnswer>((r) => setTimeout(() => r({ ok: true, output }), 150));
    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: boxPipe,
      allowAppPeerId: appId.peerId as PeerIdString,
      onCall: (call) => {
        if (call === 'overview') return slowly(CALL_EXAMPLES.overview.output);
        if (call === 'matter.commission') return slowly(CALL_EXAMPLES['matter.commission'].output);
        return { ok: false, error: { code: 'unknown_call', call } };
      },
    });
    const session = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: clientPipe,
      identity: appId,
      appKind: 'phone',
      appVersion: '3.270.0',
      callTimeoutMs: 30,
      callTimeoutsMs: { 'matter.commission': 5_000 },
    });
    const overview = session.call('overview', {});
    const matter = session.call('matter.commission', CALL_EXAMPLES['matter.commission'].input);
    await expect(overview).rejects.toMatchObject({ error: { code: 'unreachable' } });
    expect(await matter).toEqual(CALL_EXAMPLES['matter.commission'].output);
    await session.close();
  });

  it('reports refused state when Home box refuses an unknown app key', async () => {
    const boxId = await generateIdentity();
    const allowedApp = await generateIdentity();
    const unknownApp = await generateIdentity();
    const [clientPipe, boxPipe] = memoryPipePair();

    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: boxPipe,
      allowAppPeerId: allowedApp.peerId as PeerIdString,
    });

    const session = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: clientPipe,
      identity: unknownApp,
      appKind: 'browser',
      appVersion: '3.270.0',
    });
    expect(session.state()).toEqual({
      state: 'refused',
      refusal: { t: 'app_refused', reason: 'unknown_key' },
    });
  });

  it('checks HOME_V2_MINOR', () => {
    expect(whombatSpeaksHomeV2({ major: 5, minor: HOME_V2_MINOR })).toBe(true);
    expect(whombatSpeaksHomeV2({ major: 5, minor: HOME_V2_MINOR - 1 })).toBe(false);
    expect(whombatSpeaksHomeV2(null)).toBe(false);

    expect(LINK_FILE_EXAMPLES.teoHome.v).toBe(1);
    expect(HOME_LETTERS_PROLOGUE).toBe('whombat-home-pair/1');
  });

  it('joins a Home box by six letters (pure-JS CPace via openPairingInitiator) and by owner invite', async () => {
    const boxId = await generateIdentity();
    const appId = await generateIdentity();
    const [clientPipe, boxPipe] = memoryPipePair();

    // Letters join responder (pure in-memory Noise XX + CPace responder).
    void (async () => {
      const ch = await acceptResponder({
        stream: pipeByteStream(boxPipe),
        identity: boxId,
        prologue: HOME_LETTERS_PROLOGUE,
        limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
      });
      await ch.send(
        encoder.encode(
          JSON.stringify({
            t: 'pair_ready',
            api: HOME_API,
            pairId: 'AAECAwQFBgcICQoLDA0ODw',
            claimed: false,
            nonce: 'EBESExQVFhcYGRobHB0eHw',
          }),
        ),
      );
      const startRaw = await ch.receive();
      if (!startRaw) return;
      const start = JoinFrame.parse(JSON.parse(decoder.decode(startRaw)));
      if (start.t !== 'join_start') return;
      const inputs = homeJoinCpaceInputs({
        letters: 'KXQMTR',
        homeBoxPeerId: boxId.peerId as PeerIdString,
        joinerPeerId: ch.remotePeerId as PeerIdString,
        pairId: 'AAECAwQFBgcICQoLDA0ODw',
      });
      const padded =
        start.share.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (start.share.length % 4)) % 4);
      const resp = cpaceResponderRespond(inputs, decodeBase64(padded), (n) => {
        const b = new Uint8Array(n);
        crypto.getRandomValues(b);
        return b;
      });
      const b64u = encodeBase64(resp.share).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      await ch.send(encoder.encode(JSON.stringify({ t: 'join_share', share: b64u })));
      const confirmRaw = await ch.receive();
      if (!confirmRaw) return;
      const confirm = JoinFrame.parse(JSON.parse(decoder.decode(confirmRaw)));
      if (confirm.t !== 'join_confirm') return;
      const tags = deriveHomeJoinConfirmTags(resp.isk, resp.transcript);
      expect(confirm.confirm).toBe(tags.joiner);
      await ch.send(
        encoder.encode(
          JSON.stringify({
            t: 'join_proved',
            confirm: tags.homeBox,
            homeBox: { api: HOME_API, version: '0.2.0', name: 'Linden Lane' },
          }),
        ),
      );
      await ch.send(
        encoder.encode(
          JSON.stringify({
            t: 'join_done',
            person: 'hp_maraokaforaaaaaa',
            name: 'Mara Okafor',
            role: 'owner',
            way: 'hw_marabrowseraaaaa',
            recoveryCode: 'K7R4-N2XP-M9TW-H5QF',
            link: null,
          }),
        ),
      );
      await ch.close().catch(() => {});
    })();

    const lettersOutcome = await joinHomeBoxOverPipe({
      pipe: clientPipe,
      appIdentity: appId,
      letters: 'KXQMTR',
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Mara browser' },
    });
    expect(lettersOutcome).toMatchObject({
      ok: true,
      homeBoxPeerId: boxId.peerId,
      homeBoxName: 'Linden Lane',
      done: { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor', role: 'owner' },
    });

    // Invite join responder (pinned Home box PeerId).
    const [invClientPipe, invBoxPipe] = memoryPipePair();
    void (async () => {
      const ch = await acceptResponder({
        stream: pipeByteStream(invBoxPipe),
        identity: boxId,
        prologue: HOME_LETTERS_PROLOGUE,
        limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
      });
      await ch.send(
        encoder.encode(
          JSON.stringify({
            t: 'pair_ready',
            api: HOME_API,
            pairId: 'BBECAwQFBgcICQoLDA0ODw',
            claimed: true,
            nonce: 'EBESExQVFhcYGRobHB0eHw',
          }),
        ),
      );
      const raw = await ch.receive();
      if (!raw) return;
      const inv = JoinFrame.parse(JSON.parse(decoder.decode(raw)));
      if (inv.t !== 'join_invite') return;
      expect(inv.code).toBe('CCECAwQFBgcICQoLDA0ODw');
      await ch.send(
        encoder.encode(
          JSON.stringify({
            t: 'join_done',
            person: 'hp_maraokaforaaaaaa',
            name: 'Mara Okafor',
            role: 'owner',
            way: 'hw_maraofficeaaaaaa',
            link: { way: 'hw_maraofficewhomba', key: KEYS.maraWhombat, jobs: [] },
          }),
        ),
      );
      await ch.close().catch(() => {});
    })();

    const invOutcome = await joinHomeBoxByInviteOverPipe({
      pipe: invClientPipe,
      appIdentity: appId,
      expectedHomeBoxPeerId: boxId.peerId as PeerIdString,
      code: 'CCECAwQFBgcICQoLDA0ODw',
      joiner: { kind: 'phone', device: 'Mara iPhone' },
      link: { key: KEYS.maraWhombat, device: 'Office Whombat' },
    });
    expect(invOutcome).toMatchObject({
      ok: true,
      done: { link: { way: 'hw_maraofficewhomba', key: KEYS.maraWhombat, jobs: [] } },
    });
  });

  it('rejects openWhombatTunnelPipe immediately when the tunnel closes before becoming ready', async () => {
    const tunnelId = 'tun_early_close';
    const subRef: { handlers: SubscriptionHandlers | null } = { handlers: null };
    const fakeSession = {
      state: (): ConnectionState => ({ status: 'open', info: {} as never }),
      onState: () => () => {},
      async invoke(op: string, rawInput: unknown) {
        expect(op).toBe('homeBox.call');
        const input = rawInput as { call: string };
        if (input.call === 'tunnel.open') {
          return {
            status: 200,
            body: { ok: true, api: HOME_API, output: { tunnel: tunnelId, ttlSeconds: 300 } },
          };
        }
        if (input.call === 'tunnel.close') {
          return {
            status: 200,
            body: { ok: true, api: HOME_API, output: { closed: true } },
          };
        }
        throw new Error(`unexpected call ${input.call}`);
      },
      subscribe(_topics: readonly string[], handlers: SubscriptionHandlers) {
        subRef.handlers = handlers;
        queueMicrotask(() =>
          handlers.onSnapshotRequired?.({ topics: [homeTunnelTopic(tunnelId)], reason: 'overflow' }),
        );
        return { setTopics: () => {}, close: () => {} };
      },
    } as unknown as ApplianceSession;

    const result = await Promise.race([
      openWhombatTunnelPipe({
        session: fakeSession,
        to: { to: 'home_box', box: HOME_BOX.key },
        timeoutMs: 30_000,
      }).then(
        () => 'opened' as const,
        (err: unknown) => err,
      ),
      new Promise<'timed_out'>((r) => setTimeout(() => r('timed_out'), 500)),
    ]);

    expect(result).not.toBe('timed_out');
    expect(result).toBeInstanceOf(Error);
  });

  it('does not let a superseded open attempt overwrite the winning attempt reach in createHomeConnection', async () => {
    const boxId = await generateIdentity();
    const appId = await generateIdentity();
    const reachA = { route: 'own_link' as const, host: 'old.example.com' };
    const reachB = { route: 'own_link' as const, host: 'new.example.com' };

    let resolveOldRoute!: (pipe: HomeSealedPipe) => void;
    let attemptNum = 0;

    const conn = createHomeConnection({
      box: boxId.peerId as PeerIdString,
      identity: async () => appId,
      appKind: 'browser',
      appVersion: '3.270.0',
      reach: () => (attemptNum === 0 ? [reachA] : [reachB]),
      openRoute: async (_box, way) => {
        if (way === reachA) {
          return new Promise<HomeSealedPipe>((resolve) => {
            resolveOldRoute = resolve;
          });
        }
        const [clientPipe, boxPipe] = memoryPipePair();
        startInMemoryHomeBox({
          boxIdentity: boxId,
          pipe: boxPipe,
          allowAppPeerId: appId.peerId as PeerIdString,
        });
        // While attempt #2 is running, let superseded attempt #1's openRoute resolve with reachA.
        const [staleClient, staleBox] = memoryPipePair();
        startInMemoryHomeBox({
          boxIdentity: boxId,
          pipe: staleBox,
          allowAppPeerId: appId.peerId as PeerIdString,
        });
        resolveOldRoute(staleClient);
        return clientPipe;
      },
    });

    try {
      // Wait for attempt #1 to enter openRoute(reachA).
      await new Promise<void>((resolve) => {
        const tick = () => (typeof resolveOldRoute === 'function' ? resolve() : setTimeout(tick, 2));
        tick();
      });

      // Trigger attempt #2 using reachB.
      attemptNum = 1;
      conn.retry();

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          if (conn.state().phase === 'open') return resolve();
          if (Date.now() > deadline) return reject(new Error('timed out waiting for open'));
          setTimeout(tick, 5);
        };
        tick();
      });

      expect(conn.state()).toMatchObject({ phase: 'open', reach: reachB });
    } finally {
      conn.close();
    }
  });

  it('signs a new app in with a touch made at the account: nonce, the Whombat key’s proof over this session', async () => {
    const boxId = await generateIdentity();
    const appId = await generateIdentity();
    const whombatKey = await generateIdentity();
    const [clientPipe, boxPipe] = memoryPipePair();
    let seen: Extract<AppFrame, { t: 'app_hello' }> | null = null;
    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: boxPipe,
      allowAppPeerId: KEYS.maraBrowser as PeerIdString,
      onHello: (hello) => {
        seen = hello;
        return Boolean(hello.passkey);
      },
    });
    const response = CALL_EXAMPLES['personalPasskey.record'].input.response;
    const session = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: clientPipe,
      identity: appId,
      appKind: 'phone',
      appVersion: '3.300.0',
      makePasskey: async (ctx) => ({
        passkey: response as never,
        passkeyNonce: 'ab'.repeat(32),
        passkeyEndpoint: await homePasskeyEndpointOf(ctx, whombatKey),
      }),
    });
    expect(session.state()).toMatchObject({ state: 'open', home: { name: 'Linden Lane' } });
    const hello = seen as unknown as Extract<AppFrame, { t: 'app_hello' }>;
    expect(hello.passkeyNonce).toBe('ab'.repeat(32));
    expect(hello.passkeyEndpoint?.peerId).toBe(whombatKey.peerId);
    // The proof is the Whombat key's signature over this Home box, the app's Home key and this session's nonce.
    const ctx = session.passkeyContext?.();
    expect(ctx).toEqual({
      homeBoxPeerId: boxId.peerId,
      appPeerId: appId.peerId,
      nonce: 'EBESExQVFhcYGRobHB0eHw',
    });
    const message = homePasskeyEndpointMessage({
      ...(ctx as NonNullable<typeof ctx>),
      endpoint: whombatKey.peerId,
    });
    const proof = base64urlDecode(hello.passkeyEndpoint?.proof ?? '');
    expect(await whombatKey.privateKey.publicKey.verify(message, proof)).toBe(true);
    await session.close();
  });

  it('signs in with a passkey once on request, and carries on without one after', async () => {
    const boxId = await generateIdentity();
    const appId = await generateIdentity();
    const hellos: boolean[] = [];
    const conn = createHomeConnection({
      box: boxId.peerId as PeerIdString,
      identity: async () => appId,
      appKind: 'phone',
      appVersion: '3.300.0',
      reach: () => [{ route: 'home_network', address: '10.100.20.40', handle: 'abcdefgh' }],
      retryDelaysMs: [60_000],
      openRoute: async () => {
        const [clientPipe, boxPipe] = memoryPipePair();
        startInMemoryHomeBox({
          boxIdentity: boxId,
          pipe: boxPipe,
          allowAppPeerId: KEYS.maraBrowser as PeerIdString,
          onHello: (hello) => {
            hellos.push(Boolean(hello.passkey));
            return Boolean(hello.passkey);
          },
        });
        return clientPipe;
      },
    });
    try {
      const waitFor = async (phase: string) => {
        const deadline = Date.now() + 3000;
        while (conn.state().phase !== phase) {
          if (Date.now() > deadline) throw new Error(`timed out waiting for ${phase}`);
          await new Promise((r) => setTimeout(r, 5));
        }
      };
      await waitFor('refused');
      await expect(conn.signInWithPasskey(() => Promise.reject(new Error('dismissed')))).rejects.toThrow(
        'dismissed',
      );
      expect(conn.state().phase).toBe('refused');
      const touch = CALL_EXAMPLES['personalPasskey.record'].input.response;
      await expect(conn.signInWithPasskey(() => touch as never)).resolves.toBe('open');
      expect(hellos).toEqual([false, false, true]);
    } finally {
      conn.close();
    }
  });

  it('races a stalled primary route against secondary routes after staggerMs and closes the loser', async () => {
    const boxId = await generateIdentity();
    const appId = await generateIdentity();
    const [fastClient, fastBox] = memoryPipePair();
    const [stalledClient] = memoryPipePair();
    let stalledClosed = false;
    const origClose = stalledClient.close.bind(stalledClient);
    stalledClient.close = async () => {
      stalledClosed = true;
      await origClose();
    };

    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: fastBox,
      allowAppPeerId: appId.peerId as PeerIdString,
    });

    const winners: string[] = [];
    const started = Date.now();
    const session = await openHomeAppSession({
      box: boxId.peerId as PeerIdString,
      identity: appId,
      appKind: 'phone',
      appVersion: '4.26.0',
      staggerMs: 40,
      handshakeTimeoutMs: 5_000,
      reach: [
        { route: 'home_network', address: '10.100.20.40', handle: HOME_BOX.handle },
        { route: 'own_link', host: 'linden.example.com' },
      ],
      openRoute: async (_box, reach) => {
        if (reach.route === 'home_network') {
          // Simulates an unreachable LAN IP that stalls for seconds.
          await new Promise((r) => setTimeout(r, 400));
          return stalledClient;
        }
        return fastClient;
      },
      onWinningReach: (r) => winners.push(r.route),
    });

    expect(Date.now() - started).toBeLessThan(350);
    expect(session.state().state).toBe('open');
    expect(winners).toEqual(['own_link']);
    // Late loser pipe closes cleanly once it eventually resolves.
    await new Promise((r) => setTimeout(r, 420));
    expect(stalledClosed).toBe(true);
    await session.close();
  });

  it('requests fast-start on Home API 2.18+, omits it on 2.17, and probes liveness via ping/pong', async () => {
    const boxId = await generateIdentity();
    const appId = await generateIdentity();

    // 2.18 box receives app_hello.start and returns app_welcome.start.
    const [c218, b218] = memoryPipePair();
    let seen218: Extract<AppFrame, { t: 'app_hello' }> | null = null;
    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: b218,
      allowAppPeerId: appId.peerId as PeerIdString,
      api: { major: 2, minor: 18 },
      welcomeStart: {
        dashboards: { dashboards: [], start: null },
        pause: { paused: false, since: null, by: null },
      },
      onHello: (h) => {
        seen218 = h;
        return true;
      },
    });
    const s218 = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: c218,
      identity: appId,
      appKind: 'phone',
      appVersion: '4.26.0',
    });
    expect((seen218 as unknown as Extract<AppFrame, { t: 'app_hello' }>)?.start).toEqual({});
    expect(s218.state()).toMatchObject({
      state: 'open',
      start: {
        dashboards: { dashboards: [], start: null },
        pause: { paused: false, since: null, by: null },
      },
    });
    // Live probe succeeds when box answers pong.
    expect(await s218.probe?.(500)).toBe(true);
    await s218.close();

    // 2.17 box does not receive app_hello.start, and a silent peer fails probe() and closes the session.
    const [c217, b217] = memoryPipePair();
    let seen217: Extract<AppFrame, { t: 'app_hello' }> | null = null;
    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: b217,
      allowAppPeerId: appId.peerId as PeerIdString,
      api: { major: 2, minor: 17 },
      answerPing: false,
      onHello: (h) => {
        seen217 = h;
        return true;
      },
    });
    const s217 = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: c217,
      identity: appId,
      appKind: 'phone',
      appVersion: '4.26.0',
    });
    expect((seen217 as unknown as Extract<AppFrame, { t: 'app_hello' }>)?.start).toBeUndefined();
    expect(await s217.probe?.(50)).toBe(false);
    expect(s217.state()).toEqual({ state: 'closed', why: 'unreachable' });
  });

  it('probes and closes a silently dead socket after a call timeout', async () => {
    const boxId = await generateIdentity();
    const appId = await generateIdentity();
    const [clientPipe, boxPipe] = memoryPipePair();

    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: boxPipe,
      allowAppPeerId: appId.peerId as PeerIdString,
      answerPing: false,
      onCall: () => new Promise(() => {}),
    });

    const session = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: clientPipe,
      identity: appId,
      appKind: 'browser',
      appVersion: '4.27.0',
      callTimeoutMs: 30,
    });
    expect(session.lastActivityAt?.()).toBeGreaterThan(0);
    await expect(session.call('overview', {})).rejects.toMatchObject({ error: { code: 'unreachable' } });
    // After the call times out on a silent peer, the follow-up liveness probe closes the dead session.
    await new Promise<void>((resolve, reject) => {
      if (session.state().state === 'closed') {
        resolve();
        return;
      }
      const timer = setTimeout(() => reject(new Error('expected dead session to close after probe')), 3_000);
      const off = session.onState((st) => {
        if (st.state === 'closed') {
          clearTimeout(timer);
          off();
          resolve();
        }
      });
    });
    expect(session.state()).toEqual({ state: 'closed', why: 'unreachable' });
  });

  it('surfaces app_welcome.openRelay only after an authenticated welcome (not on refusal or wrong peer)', async () => {
    const boxId = await generateIdentity();
    const wrongBoxId = await generateIdentity();
    const appId = await generateIdentity();
    const otherAppId = await generateIdentity();

    const [c1, b1] = memoryPipePair();
    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: b1,
      allowAppPeerId: appId.peerId as PeerIdString,
      welcomeOpenRelay: 'wss://w1.relay.whombat.com/v1/connect',
    });
    const welcomed: Array<{ openRelay: string | null }> = [];
    const s1 = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: c1,
      identity: appId,
      appKind: 'browser',
      appVersion: '4.30.0',
      onWelcome: (w) => welcomed.push(w),
    });
    expect(s1.state()).toMatchObject({
      state: 'open',
      openRelay: 'wss://w1.relay.whombat.com/v1/connect',
    });
    expect(welcomed).toEqual([{ openRelay: 'wss://w1.relay.whombat.com/v1/connect' }]);
    await s1.close();

    // Refused session never calls onWelcome.
    const [c2, b2] = memoryPipePair();
    startInMemoryHomeBox({
      boxIdentity: boxId,
      pipe: b2,
      allowAppPeerId: appId.peerId as PeerIdString,
      welcomeOpenRelay: 'wss://w1.relay.whombat.com/v1/connect',
    });
    const refusedWelcomes: Array<{ openRelay: string | null }> = [];
    const s2 = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: c2,
      identity: otherAppId,
      appKind: 'browser',
      appVersion: '4.30.0',
      onWelcome: (w) => refusedWelcomes.push(w),
    });
    expect(s2.state()).toMatchObject({ state: 'refused' });
    expect(refusedWelcomes).toEqual([]);

    // PeerId mismatch closes before welcome and never calls onWelcome.
    const [c3, b3] = memoryPipePair();
    startInMemoryHomeBox({
      boxIdentity: wrongBoxId,
      pipe: b3,
      allowAppPeerId: appId.peerId as PeerIdString,
      welcomeOpenRelay: 'wss://evil.example.com/v1/connect',
    });
    const mismatchWelcomes: Array<{ openRelay: string | null }> = [];
    const s3 = await openHomeAppSessionOverPipe({
      box: boxId.peerId as PeerIdString,
      pipe: c3,
      identity: appId,
      appKind: 'browser',
      appVersion: '4.30.0',
      onWelcome: (w) => mismatchWelcomes.push(w),
    });
    expect(s3.state()).toEqual({ state: 'closed', why: 'unreachable' });
    expect(mismatchWelcomes).toEqual([]);
  });

  it('carries claim secret inside encrypted join_start on Home API 2.45+, omits it on 2.44, and stops on peer mismatch', async () => {
    const boxId = await generateIdentity();
    const wrongBoxId = await generateIdentity();
    const appId = await generateIdentity();

    const runResponder = (
      pipe: HomeSealedPipe,
      responderId: Identity,
      boxApi: { major: number; minor: number },
    ) => {
      let seenStart: Extract<JoinFrame, { t: 'join_start' }> | null = null;
      const done = (async () => {
        const ch = await acceptResponder({
          stream: pipeByteStream(pipe),
          identity: responderId,
          prologue: HOME_LETTERS_PROLOGUE,
          limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
        });
        await ch.send(
          encoder.encode(
            JSON.stringify({
              t: 'pair_ready',
              api: boxApi,
              pairId: 'AAECAwQFBgcICQoLDA0ODw',
              claimed: false,
            }),
          ),
        );
        const raw = await ch.receive();
        if (!raw) return;
        const start = JoinFrame.parse(JSON.parse(decoder.decode(raw)));
        if (start.t !== 'join_start') return;
        seenStart = start;
        await ch.send(encoder.encode(JSON.stringify({ t: 'join_refused', reason: 'wrong_letters' })));
        await ch.close().catch(() => {});
      })().catch(() => {});
      return {
        getSeen: async () => {
          await done;
          return seenStart;
        },
      };
    };

    // 2.45+ unclaimed box receives `claim` inside encrypted join_start while pinning expectedHomeBoxPeerId.
    const [c45, b45] = memoryPipePair();
    const r45 = runResponder(b45, boxId, { major: 2, minor: 45 });
    const out45 = await joinHomeBoxOverPipe({
      pipe: c45,
      appIdentity: appId,
      letters: 'KXQMTR',
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Mara browser' },
      claim: 'kmpqrv',
      expectedHomeBoxPeerId: boxId.peerId as PeerIdString,
    });
    expect(out45).toMatchObject({ ok: false, refused: { reason: 'wrong_letters' } });
    expect((await r45.getSeen())?.claim).toBe('kmpqrv');

    // Older 2.44 box never receives the 2.45 `claim` field.
    const [c44, b44] = memoryPipePair();
    const r44 = runResponder(b44, boxId, { major: 2, minor: 44 });
    const out44 = await joinHomeBoxOverPipe({
      pipe: c44,
      appIdentity: appId,
      letters: 'KXQMTR',
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Mara browser' },
      claim: 'kmpqrv',
    });
    expect(out44).toMatchObject({ ok: false, refused: { reason: 'wrong_letters' } });
    expect((await r44.getSeen())?.claim).toBeUndefined();

    // Pinned PeerId mismatch stops in Noise XX before sending join_start / claim secret.
    const [cWrong, bWrong] = memoryPipePair();
    const rWrong = runResponder(bWrong, wrongBoxId, { major: 2, minor: 45 });
    await expect(
      joinHomeBoxOverPipe({
        pipe: cWrong,
        appIdentity: appId,
        letters: 'KXQMTR',
        name: 'Mara Okafor',
        joiner: { kind: 'browser', device: 'Mara browser' },
        claim: 'kmpqrv',
        expectedHomeBoxPeerId: boxId.peerId as PeerIdString,
      }),
    ).rejects.toMatchObject({ code: 'PEER_MISMATCH' });
    expect(await rWrong.getSeen()).toBeNull();
  });
});
