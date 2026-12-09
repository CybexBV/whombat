/**
 * In-process Home API 2 fake Home box test server (docs/decisions/home.md).
 *
 * Speaks the real `@whombat/secure-channel` Noise XX protocol across all three Home API 2 channels:
 * - Letters channel (`lettersPort`, prologue `HOME_LETTERS_PROLOGUE`): claim, waiting join, owner recovery, invites,
 *   and 1.x `pair_start` rejection (`unsupported_version`).
 * - Multi-Whombat link channel (`linkPort`, prologue `HOME_LINK_PROLOGUE`): `hello` -> `welcome` / `refused`
 *   (`not_linked`, `waiting_approval`, `removed`, `unsupported_version`), `ask` (`screens` / `agents`), `box_ask` +
 *   `chunk`s, `jobs`, `unlinked`, and sealed tunnels (`sealed_open` / `sealed` / `sealed_close`).
 * - Sealed app session (`HOME_APP_PROLOGUE`) running inside each tunnel over the link: `app_ready` (`kind: 'homebox'`),
 *   `app_hello` -> `app_welcome` / `app_refused`, `call` -> `result` (with per-person role checks), `live`, `bye`.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import {
  AppFrame,
  answerHello,
  askerRefusal,
  type BoxHandle,
  CLAIM_JOBS,
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_LETTERS_PROLOGUE,
  HOME_LINK_CHUNK_BYTES,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_LINK_PROLOGUE,
  HOME_SEALED_PIECE_BYTES,
  HOME_TUNNELS_PER_LINK_MAX,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  homeApiAgreement,
  JOIN_START,
  JoinFrame,
  type JoinId,
  type JoinState,
  joinStep,
  LinkFrame,
  type LinkJob,
  PAIR_LETTERS_ALPHABET,
  PAIR_LETTERS_LENGTH,
  PAIR_TRIES_BEFORE_WAIT,
  type PairLetters,
  PeerIdString,
  type PersonId,
  pairWaitSeconds,
  readCall,
  type TunnelId,
  type Version,
  type WayInId,
} from '@whombat/home-api/v2';
import {
  acceptResponder,
  type ByteStream,
  fingerprint,
  generateIdentity,
  type Identity,
  type SecureConnection,
} from '@whombat/secure-channel';
import { nodeNoiseCrypto, nodeWebSocketByteStream } from '@whombat/secure-channel/node';
import { WebSocketServer } from 'ws';
import { homePairConfirmEqual, respondHomeJoinCpace } from './cpace';
import type { DiscoveredHomeBox } from './mdns';
import { socketByteStream } from './socket-stream';
import { boxHandleFromFingerprint } from './store';
import { answerFakeHomeBoxCall, routeOwnLinkStream } from './testing-handlers';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

function randomLetters(): PairLetters {
  let out = '';
  for (let i = 0; i < PAIR_LETTERS_LENGTH; i++) {
    out += PAIR_LETTERS_ALPHABET[randomInt(0, PAIR_LETTERS_ALPHABET.length)] ?? 'A';
  }
  return out;
}

function randomBoxId(prefix: 'hp' | 'hw' | 'hi' | 'hj'): string {
  let out = `${prefix}_`;
  for (let i = 0; i < 16; i++) {
    out += BASE32[randomInt(0, BASE32.length)] ?? 'a';
  }
  return out;
}

interface FakeWay {
  readonly way: WayInId;
  readonly kind: 'whombat' | 'phone' | 'browser';
  readonly name: string;
  readonly key: PeerIdString;
  jobs: LinkJob[];
  readonly since: string;
}

interface FakePerson {
  readonly person: PersonId;
  name: string;
  role: HomeRole;
  readonly since: string;
  readonly ways: FakeWay[];
}

interface FakeWaitingJoin {
  readonly join: JoinId;
  readonly name: string;
  readonly joiner: {
    readonly kind: 'phone' | 'browser';
    readonly device: string;
    readonly key: PeerIdString;
  };
  readonly link: { readonly key: PeerIdString; readonly device: string } | null;
  readonly until: string;
  readonly notify?: (
    outcome: { approved: true; done: Extract<JoinFrame, { t: 'join_done' }> } | { approved: false },
  ) => void;
}

interface FakeInvite {
  readonly invite: string;
  readonly person: PersonId;
  readonly kind: 'whombat' | 'app';
  readonly code: string;
  readonly made: string;
  readonly until: string;
  used: boolean;
}

interface ActiveLinkConn {
  readonly whombatKey: PeerIdString;
  readonly way: WayInId;
  readonly person: PersonId;
  role: HomeRole;
  jobs: LinkJob[];
  readonly channel: SecureConnection;
  sendChain: Promise<void>;
  liveSeq: number;
  readonly tunnels: Map<TunnelId, TunnelBridge>;
  readonly pendingBoxAsks: Map<string, (result: BoxAnswer) => void>;
  readonly boxAskChunks: Map<string, Buffer[]>;
}

interface ActiveAppConn {
  readonly appKey: PeerIdString;
  readonly person: PersonId;
  readonly way: WayInId;
  readonly channel: SecureConnection;
  sendChain: Promise<void>;
  liveSeq: number;
}

interface TunnelBridge {
  readonly id: TunnelId;
  nextInSeq: number;
  nextOutSeq: number;
  closed: boolean;
  readonly inbound: Uint8Array[];
  pendingRead: { resolve: (v: Uint8Array | null) => void; reject: (e: unknown) => void } | null;
  error: Error | null;
}

type BoxAnswer = Extract<LinkFrame, { t: 'box_answer' }>['result'];
type LinkAskResult = Extract<LinkFrame, { t: 'answer' }>['result'];
type AppCallResult = Extract<AppFrame, { t: 'result' }>['result'];

export interface FakeHomeBoxV2Options {
  readonly identity?: Identity;
  readonly name?: string;
  readonly version?: Version;
  readonly api?: HomeApiVersion;
  readonly initialLetters?: PairLetters;
  readonly recoveryCode?: string;
  /** Pre-seed an owner + optional Whombat link + optional app key without running letters first. */
  readonly seedOwner?: {
    readonly name: string;
    readonly appKey?: PeerIdString;
    readonly whombatKey?: PeerIdString;
    readonly jobs?: readonly LinkJob[];
  };
  /** Answers link `ask` calls (`screens` / `agents`). */
  readonly onLinkAsk?: (
    frame: Extract<LinkFrame, { t: 'ask' }>,
    link: {
      readonly whombatKey: PeerIdString;
      readonly person: PersonId;
      readonly role: HomeRole;
      readonly jobs: readonly LinkJob[];
    },
  ) => Promise<LinkAskResult> | LinkAskResult;
  /** Answers sealed app session `call`s (after role check). */
  readonly onAppCall?: (
    frame: Extract<AppFrame, { t: 'call' }>,
    session: {
      readonly person: PersonId;
      readonly name: string;
      readonly role: HomeRole;
      readonly way: WayInId;
      readonly appKey: PeerIdString;
    },
  ) => Promise<AppCallResult> | AppCallResult;
  /** Called when the owner switches the Home box's own Link on or off (`ownLink.set`). */
  readonly onOwnLinkChange?: (on: boolean) => Promise<void> | void;
  /**
   * Starts with the own Link already switched on, so its own-address door and relay path answer from the start (for
   * tests about something else). Default off, as a new Home box: then only the home network reaches it directly.
   */
  readonly ownLink?: boolean;
}

export interface FakeHomeBoxV2Handle {
  readonly identity: Identity;
  readonly peerId: PeerIdString;
  readonly fingerprint: string;
  readonly boxHandle: BoxHandle;
  readonly host: string;
  readonly lettersPort: number;
  readonly linkPort: number;
  /**
   * The Home box's app port on the home network (the real box's `HOME_BOX_PORTS.app`), always open: WebSockets `/app`
   * (the person's sealed app session, route `home_network`) and `/letters` (the sealed letters, so a phone with no
   * Whombat claims or joins it straight). Any other path is closed with 1008.
   */
  readonly appPort: number;
  /** Base WebSocket URL for the home-network app port (`ws://127.0.0.1:<appPort>`). */
  readonly appUrl: string;
  /**
   * Local WebSocket own-address door port serving `/app`, `/letters`, `/link`, and `/channel` (with HOM-65 preface).
   * As on the real box, it exists only while the own Link is on: while off, every upgrade is refused with 503.
   */
  readonly ownAddressPort: number;
  /** Base WebSocket URL for the local own-address door (`ws://127.0.0.1:<ownAddressPort>`). */
  readonly ownAddressUrl: string;
  /**
   * Accepts an incoming spliced relay/channel stream starting with the HOM-65 preface (`whombat-home/2 <channel>\n`).
   * The real box dials Whombat's relay only while its own Link is on, so while off the stream is closed unread.
   */
  acceptOwnLinkStream(stream: ByteStream): Promise<void>;
  letters(): PairLetters | null;
  claimed(): boolean;
  discovered(since?: string): DiscoveredHomeBox;
  isLinkConnected(whombatKey: PeerIdString): boolean;
  /** Adds a person + optional app/whombat keys directly (for multi-box setup tests). */
  addPerson(input: {
    readonly name: string;
    readonly role: HomeRole;
    readonly appKey?: PeerIdString;
    readonly whombatKey?: PeerIdString;
    readonly jobs?: readonly LinkJob[];
  }): { readonly person: PersonId; readonly appWay?: WayInId; readonly whombatWay?: WayInId };
  /** Adds a waiting join directly (for testing `waiting_approval` links). */
  addWaitingJoin(input: {
    readonly name: string;
    readonly appKey: PeerIdString;
    readonly whombatKey?: PeerIdString;
    readonly until: string;
  }): JoinId;
  /** The joins waiting for the owner's yes now, as the owner's People shows them (for approving one an app made). */
  waitingJoins(): readonly {
    readonly join: JoinId;
    readonly name: string;
    readonly appKey: PeerIdString;
    readonly linkKey: PeerIdString | null;
  }[];
  approveJoin(joinId: JoinId, role: 'admin' | 'member'): { person: PersonId; way: WayInId } | null;
  refuseJoin(joinId: JoinId): boolean;
  createInvite(personId: PersonId, kind: 'whombat' | 'app'): string;
  setLinkJobs(whombatKey: PeerIdString, jobs: readonly LinkJob[]): Promise<void>;
  unlinkWhombat(whombatKey: PeerIdString): Promise<void>;
  removePerson(personId: PersonId): Promise<void>;
  sendLinkLive(whombatKey: PeerIdString, message: Record<string, unknown>): Promise<void>;
  sendAppLive(appKey: PeerIdString, message: Record<string, unknown>, seqOverride?: number): Promise<void>;
  sendAppBye(appKey: PeerIdString, reason: 'removed' | 'role_changed' | 'restarting'): Promise<void>;
  sendBoxAsk(
    whombatKey: PeerIdString,
    ask: Extract<LinkFrame, { t: 'box_ask' }>['ask'],
    input?: unknown,
  ): Promise<BoxAnswer>;
  sendBoxAskWithBytes(
    whombatKey: PeerIdString,
    ask: Extract<LinkFrame, { t: 'box_ask' }>['ask'],
    input: unknown,
    bytes?: Uint8Array,
    options?: { chunkBytes?: number; corruptSeq?: boolean },
  ): Promise<{ result: BoxAnswer; received: Uint8Array; chunks: number }>;
  stats(): {
    readonly helloCount: number;
    readonly activeLinks: number;
    readonly activeAppSessions: number;
    readonly tunnelsOpened: number;
    readonly unlinkedByWhombat: number;
    readonly linkSealedFrames: Array<{ tunnel: TunnelId; seq: number; data: string }>;
  };
  close(): Promise<void>;
}

/** Starts a real Home API 2 TCP fake Home box on `127.0.0.1` with ephemeral letters and link ports. */
export async function startFakeHomeBoxV2(options: FakeHomeBoxV2Options = {}): Promise<FakeHomeBoxV2Handle> {
  const identity = options.identity ?? (await generateIdentity());
  const peerId = PeerIdString.parse(identity.peerId);
  const fp = fingerprint(peerId);
  const boxHandle = boxHandleFromFingerprint(fp);
  const boxName = options.name ?? 'Linden Lane';
  const version = options.version ?? '0.2.0';
  const api = options.api ?? HOME_API;
  const recoveryCode = options.recoveryCode ?? 'ABCD-EFGH-JKLM-NPQR-TVWX-2345-6789';

  let currentLetters: PairLetters | null = options.initialLetters ?? randomLetters();
  let wrongTries = 0;
  let waitRounds = 0;
  let lockedUntilMs = 0;
  let helloCount = 0;
  let tunnelsOpened = 0;
  let unlinkedByWhombat = 0;
  let closing = false;
  let ownLinkState: { on: boolean; state: 'off' | 'connected'; since: string | null } = options.ownLink
    ? { on: true, state: 'connected', since: new Date().toISOString() }
    : { on: false, state: 'off', since: null };

  const people = new Map<PersonId, FakePerson>();
  const removedKeys = new Set<PeerIdString>();
  const waitingJoins = new Map<JoinId, FakeWaitingJoin>();
  const invites = new Map<string, FakeInvite>();
  const activeLinks = new Map<PeerIdString, ActiveLinkConn>();
  const activeApps = new Set<ActiveAppConn>();
  const sockets = new Set<Socket>();
  const linkSealedFrames: Array<{ tunnel: TunnelId; seq: number; data: string }> = [];

  const findWayByKey = (key: PeerIdString): { person: FakePerson; way: FakeWay } | null => {
    for (const p of people.values()) {
      const w = p.ways.find((way) => way.key === key);
      if (w) return { person: p, way: w };
    }
    return null;
  };

  const findWaitingByLinkKey = (key: PeerIdString): FakeWaitingJoin | null => {
    for (const j of waitingJoins.values()) {
      if (j.link?.key === key && Date.parse(j.until) > Date.now()) return j;
    }
    return null;
  };

  const findWaitingByAppKey = (key: PeerIdString): FakeWaitingJoin | null => {
    for (const j of waitingJoins.values()) {
      if (j.joiner.key === key && Date.parse(j.until) > Date.now()) return j;
    }
    return null;
  };

  const addPersonInternal = (input: {
    readonly name: string;
    readonly role: HomeRole;
    readonly appKey?: PeerIdString;
    readonly whombatKey?: PeerIdString;
    readonly jobs?: readonly LinkJob[];
  }) => {
    const nowIso = new Date().toISOString();
    const personId = randomBoxId('hp') as PersonId;
    const ways: FakeWay[] = [];
    let appWay: WayInId | undefined;
    let whombatWay: WayInId | undefined;
    if (input.appKey) {
      appWay = randomBoxId('hw') as WayInId;
      removedKeys.delete(input.appKey);
      ways.push({
        way: appWay,
        kind: 'browser',
        name: `${input.name}'s browser`,
        key: input.appKey,
        jobs: [],
        since: nowIso,
      });
    }
    if (input.whombatKey) {
      whombatWay = randomBoxId('hw') as WayInId;
      removedKeys.delete(input.whombatKey);
      ways.push({
        way: whombatWay,
        kind: 'whombat',
        name: `${input.name}'s Whombat`,
        key: input.whombatKey,
        jobs: [...(input.jobs ?? [])],
        since: nowIso,
      });
    }
    people.set(personId, { person: personId, name: input.name, role: input.role, since: nowIso, ways });
    return { person: personId, appWay, whombatWay };
  };

  if (options.seedOwner) {
    addPersonInternal({
      name: options.seedOwner.name,
      role: 'owner',
      appKey: options.seedOwner.appKey,
      whombatKey: options.seedOwner.whombatKey,
      jobs: options.seedOwner.jobs ?? CLAIM_JOBS,
    });
  }

  const sendOnLink = (conn: ActiveLinkConn, frame: LinkFrame): Promise<void> => {
    const next = conn.sendChain.then(() => conn.channel.send(encoder.encode(JSON.stringify(frame))));
    conn.sendChain = next.catch(() => {});
    return next;
  };

  const sendOnApp = (conn: ActiveAppConn, frame: AppFrame): Promise<void> => {
    const next = conn.sendChain.then(() => conn.channel.send(encoder.encode(JSON.stringify(frame))));
    conn.sendChain = next.catch(() => {});
    return next;
  };

  const approveJoinInternal = (joinId: JoinId, role: 'admin' | 'member') => {
    const j = waitingJoins.get(joinId);
    if (!j) return null;
    waitingJoins.delete(joinId);
    const nowIso = new Date().toISOString();
    const personId = randomBoxId('hp') as PersonId;
    const appWay = randomBoxId('hw') as WayInId;
    const ways: FakeWay[] = [
      { way: appWay, kind: j.joiner.kind, name: j.joiner.device, key: j.joiner.key, jobs: [], since: nowIso },
    ];
    let joinedLink: { way: WayInId; key: PeerIdString; jobs: LinkJob[] } | null = null;
    if (j.link) {
      const linkWay = randomBoxId('hw') as WayInId;
      ways.push({
        way: linkWay,
        kind: 'whombat',
        name: j.link.device,
        key: j.link.key,
        jobs: [],
        since: nowIso,
      });
      joinedLink = { way: linkWay, key: j.link.key, jobs: [] };
    }
    people.set(personId, { person: personId, name: j.name, role, since: nowIso, ways });
    j.notify?.({
      approved: true,
      done: { t: 'join_done', person: personId, name: j.name, role, way: appWay, link: joinedLink },
    });
    return { person: personId, way: appWay };
  };

  const removeWayInternal = async (personId: PersonId, wayId: WayInId): Promise<boolean> => {
    const person = people.get(personId);
    if (!person) return false;
    const idx = person.ways.findIndex((w) => w.way === wayId);
    if (idx < 0) return false;
    const [removed] = person.ways.splice(idx, 1);
    if (!removed) return false;
    removedKeys.add(removed.key);
    if (removed.kind === 'whombat') {
      const conn = activeLinks.get(removed.key);
      if (conn) {
        activeLinks.delete(removed.key);
        await sendOnLink(conn, { t: 'unlinked', why: 'removed' }).catch(() => {});
        await conn.channel.close().catch(() => conn.channel.abort(new Error('Removed')));
      }
    } else {
      for (const app of [...activeApps]) {
        if (app.way === wayId) {
          await sendOnApp(app, { t: 'bye', reason: 'removed' }).catch(() => {});
          await app.channel.close().catch(() => app.channel.abort(new Error('Removed')));
        }
      }
    }
    return true;
  };

  const removePersonInternal = async (personId: PersonId): Promise<boolean> => {
    const person = people.get(personId);
    if (!person) return false;
    people.delete(personId);
    for (const w of person.ways) {
      removedKeys.add(w.key);
    }
    // Tell active app sessions `bye: removed` before closing the Whombat links that may be tunnelling them.
    for (const app of [...activeApps]) {
      if (app.person === personId) {
        await sendOnApp(app, { t: 'bye', reason: 'removed' }).catch(() => {});
        await app.channel.close().catch(() => app.channel.abort(new Error('Removed')));
      }
    }
    for (const w of person.ways) {
      if (w.kind === 'whombat') {
        const conn = activeLinks.get(w.key);
        if (conn) {
          activeLinks.delete(w.key);
          await sendOnLink(conn, { t: 'unlinked', why: 'removed' }).catch(() => {});
          await conn.channel.close().catch(() => conn.channel.abort(new Error('Removed')));
        }
      }
    }
    return true;
  };

  const personRowOf = (p: FakePerson, includeWays: boolean) => ({
    person: p.person,
    name: p.name,
    role: p.role,
    since: p.since,
    ways: includeWays
      ? p.ways.map((w) => ({
          way: w.way,
          kind: w.kind,
          since: w.since,
          lastSeen: null,
          jobs: [...w.jobs],
        }))
      : null,
  });

  const meOutputOf = (person: FakePerson, currentWay: WayInId) => ({
    person: person.person,
    name: person.name,
    role: person.role,
    since: person.since,
    ways: person.ways.map((w) => ({
      way: w.way,
      kind: w.kind,
      name: w.name,
      key: w.key,
      since: w.since,
      lastSeen: null,
      jobs: [...w.jobs],
      thisOne: w.way === currentWay,
    })),
  });

  /* Sealed App Session over any ByteStream (tunnel, own-address door, or relay) ------------------------------- */

  const runAppSessionOverStream = async (
    stream: ByteStream,
    route: HomeRoute,
    isStreamClosed: () => boolean = () => false,
  ) => {
    let ch: SecureConnection | null = null;
    let appConn: ActiveAppConn | null = null;
    try {
      ch = await acceptResponder({
        stream,
        identity,
        prologue: HOME_APP_PROLOGUE,
        limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
        crypto: nodeNoiseCrypto,
      });

      const appKey = PeerIdString.parse(ch.remotePeerId);
      const nonce = randomBytes(16).toString('base64url');
      await ch.send(
        encoder.encode(
          JSON.stringify(
            AppFrame.parse({
              t: 'app_ready',
              api,
              nonce,
              homeBox: { kind: 'homebox', name: boxName, version },
            }),
          ),
        ),
      );

      const helloRaw = await ch.receive();
      if (!helloRaw) return;
      const hello = AppFrame.parse(JSON.parse(decoder.decode(helloRaw)));
      if (hello.t !== 'app_hello') return;

      const agreement = homeApiAgreement(hello.api, api);
      if (!agreement.ok) {
        await ch.send(
          encoder.encode(
            JSON.stringify({
              t: 'app_refused',
              reason: 'unsupported_version',
              api,
              whoMustUpdate: agreement.whoMustUpdate,
            }),
          ),
        );
        await ch.close().catch(() => {});
        return;
      }

      const found = findWayByKey(appKey);
      if (!found || found.way.kind === 'whombat') {
        const waiting = findWaitingByAppKey(appKey);
        const refused = waiting
          ? { t: 'app_refused', reason: 'waiting_approval', until: waiting.until }
          : removedKeys.has(appKey)
            ? { t: 'app_refused', reason: 'removed' }
            : { t: 'app_refused', reason: 'unknown_key' };
        await ch.send(encoder.encode(JSON.stringify(refused)));
        await ch.close().catch(() => {});
        return;
      }

      appConn = {
        appKey,
        person: found.person.person,
        way: found.way.way,
        channel: ch,
        sendChain: Promise.resolve(),
        liveSeq: 0,
      };
      activeApps.add(appConn);

      await sendOnApp(appConn, {
        t: 'app_welcome',
        api: { major: api.major, minor: agreement.minor },
        you: { person: found.person.person, name: found.person.name, role: found.person.role },
        way: found.way.way,
        route,
      });

      while (!closing && !isStreamClosed()) {
        const raw = await ch.receive();
        if (raw === null) break;
        const frame = AppFrame.parse(JSON.parse(decoder.decode(raw)));
        if (frame.t === 'ping') {
          await sendOnApp(appConn, { t: 'pong', n: frame.n });
        } else if (frame.t === 'call') {
          const live = findWayByKey(appKey);
          if (!live) {
            await sendOnApp(appConn, { t: 'bye', reason: 'removed' });
            break;
          }
          const parsed = readCall('home_box', frame.call, frame.input, agreement.minor, api.minor);
          let result: AppCallResult;
          if (!parsed.ok) {
            result = { ok: false, error: parsed.error };
          } else {
            const refused = askerRefusal(parsed.call, { who: 'person', role: live.person.role });
            if (refused) {
              result = { ok: false, error: refused };
            } else if (options.onAppCall) {
              result = await options.onAppCall(frame, {
                person: live.person.person,
                name: live.person.name,
                role: live.person.role,
                way: live.way.way,
                appKey,
              });
            } else {
              result = await answerFakeHomeBoxCall(
                {
                  peerId,
                  people,
                  waitingJoins,
                  invites,
                  getOwnLink: () => ownLinkState,
                  setOwnLink: async (next) => {
                    ownLinkState = next;
                    await options.onOwnLinkChange?.(next.on);
                  },
                  randomId: randomBoxId,
                  meOutputOf,
                  personRowOf,
                  approveJoin: approveJoinInternal,
                  removePerson: removePersonInternal,
                  removeWay: removeWayInternal,
                  updateLinkJobs: async (whombatKey, jobs) => {
                    const conn = activeLinks.get(whombatKey);
                    if (conn) {
                      conn.jobs = [...jobs];
                      await sendOnLink(conn, { t: 'jobs', jobs: [...jobs] });
                    }
                  },
                },
                live,
                parsed.call,
                parsed.input,
              );
            }
          }
          await sendOnApp(appConn, { t: 'result', id: frame.id, result });
        }
      }
    } catch {
      ch?.abort(new Error('App session ended'));
    } finally {
      if (appConn) activeApps.delete(appConn);
    }
  };

  /* Sealed App Session over a tunnel ByteStream --------------------------------------------------------------- */

  const runAppSessionOverBridge = async (linkConn: ActiveLinkConn, bridge: TunnelBridge) => {
    const stream: ByteStream = {
      read() {
        const next = bridge.inbound.shift();
        if (next !== undefined) return Promise.resolve(next);
        if (bridge.error) return Promise.reject(bridge.error);
        if (bridge.closed) return Promise.resolve(null);
        return new Promise((resolve, reject) => {
          bridge.pendingRead = { resolve, reject };
        });
      },
      write(chunk: Uint8Array) {
        if (bridge.closed) throw new Error('Tunnel closed');
        const buf = Buffer.from(chunk);
        for (let off = 0; off < buf.length; off += HOME_SEALED_PIECE_BYTES) {
          const piece = buf.subarray(off, Math.min(buf.length, off + HOME_SEALED_PIECE_BYTES));
          const seq = bridge.nextOutSeq++;
          const data = piece.toString('base64');
          linkSealedFrames.push({ tunnel: bridge.id, seq, data });
          void sendOnLink(linkConn, { t: 'sealed', tunnel: bridge.id, seq, data }).catch(() => {});
        }
        return true;
      },
      drained: () => linkConn.sendChain,
      async close() {
        if (!bridge.closed) {
          bridge.closed = true;
          linkConn.tunnels.delete(bridge.id);
          void sendOnLink(linkConn, { t: 'sealed_close', tunnel: bridge.id, why: 'closed' }).catch(() => {});
        }
      },
      abort(err: Error) {
        bridge.error = err;
        if (!bridge.closed) {
          bridge.closed = true;
          linkConn.tunnels.delete(bridge.id);
          void sendOnLink(linkConn, { t: 'sealed_close', tunnel: bridge.id, why: 'closed' }).catch(() => {});
        }
        bridge.pendingRead?.reject(err);
        bridge.pendingRead = null;
      },
    };
    try {
      await runAppSessionOverStream(stream, 'whombat', () => bridge.closed);
    } finally {
      if (!bridge.closed) {
        bridge.closed = true;
        linkConn.tunnels.delete(bridge.id);
        void sendOnLink(linkConn, { t: 'sealed_close', tunnel: bridge.id, why: 'closed' }).catch(() => {});
      }
    }
  };

  /* Letters Channel (TCP port 4790, own-address /letters, or relay preface) ----------------------------------- */

  const handleLettersStream = async (stream: ByteStream) => {
    let ch: SecureConnection | null = null;
    try {
      ch = await acceptResponder({
        stream,
        identity,
        prologue: HOME_LETTERS_PROLOGUE,
        limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
        crypto: nodeNoiseCrypto,
      });

      const sendChecked = async (st: JoinState, frame: JoinFrame): Promise<JoinState> => {
        const parsed = JoinFrame.parse(frame);
        const next = joinStep(st, 'home_box', parsed);
        if (!next) throw new Error(`Invalid outgoing join frame ${parsed.t}`);
        await ch?.send(encoder.encode(JSON.stringify(parsed)));
        return next;
      };

      let state: JoinState = JOIN_START;
      const isClaimed = people.size > 0;
      const pairId = randomBytes(16).toString('base64url');
      state = await sendChecked(state, { t: 'pair_ready', api, pairId, claimed: isClaimed });

      const firstRaw = await ch.receive();
      if (!firstRaw) return;
      const firstObj = JSON.parse(decoder.decode(firstRaw)) as { t?: unknown };
      if (firstObj.t === 'pair_start') {
        await sendChecked(state, {
          t: 'pair_refused',
          reason: 'unsupported_version',
          api,
          whoMustUpdate: 'whombat',
        });
        await ch.close().catch(() => {});
        return;
      }

      const first = JoinFrame.parse(firstObj);
      const afterFirst = joinStep(state, 'joiner', first);
      if (!afterFirst) {
        ch.abort(new Error('Unexpected join frame'));
        return;
      }
      state = afterFirst;

      const appKey = PeerIdString.parse(ch.remotePeerId);

      if (first.t === 'join_invite') {
        const inv = invites.get(first.code);
        if (!inv) {
          await sendChecked(state, { t: 'join_refused', reason: 'invite', problem: 'unknown' });
          await ch.close().catch(() => {});
          return;
        }
        if (inv.used) {
          await sendChecked(state, { t: 'join_refused', reason: 'invite', problem: 'used' });
          await ch.close().catch(() => {});
          return;
        }
        const person = people.get(inv.person);
        if (!person) {
          await sendChecked(state, { t: 'join_refused', reason: 'invite', problem: 'unknown' });
          await ch.close().catch(() => {});
          return;
        }
        inv.used = true;
        const nowIso = new Date().toISOString();
        let appWay = person.ways.find((w) => w.key === appKey)?.way;
        if (!appWay) {
          appWay = randomBoxId('hw') as WayInId;
          person.ways.push({
            way: appWay,
            kind: first.joiner.kind,
            name: first.joiner.device,
            key: appKey,
            jobs: [],
            since: nowIso,
          });
        }
        let joinedLink: { way: WayInId; key: PeerIdString; jobs: LinkJob[] } | null = null;
        if (first.link) {
          const linkWay = randomBoxId('hw') as WayInId;
          person.ways.push({
            way: linkWay,
            kind: 'whombat',
            name: first.link.device,
            key: first.link.key,
            jobs: [],
            since: nowIso,
          });
          joinedLink = { way: linkWay, key: first.link.key, jobs: [] };
        }
        await sendChecked(state, {
          t: 'join_done',
          person: person.person,
          name: person.name,
          role: person.role,
          way: appWay,
          link: joinedLink,
        });
        await ch.close().catch(() => {});
        return;
      }

      if (first.t !== 'join_start') return;

      if (lockedUntilMs > Date.now() || !currentLetters) {
        await sendChecked(state, {
          t: 'join_refused',
          reason: 'too_many_tries',
          until: new Date(lockedUntilMs || Date.now() + 60_000).toISOString(),
        });
        await ch.close().catch(() => {});
        return;
      }

      const resp = respondHomeJoinCpace({
        letters: currentLetters,
        homeBoxPeerId: peerId,
        joinerPeerId: appKey,
        pairId,
        joinerShare: first.share,
      });
      state = await sendChecked(state, { t: 'join_share', share: resp.share });

      const confirmRaw = await ch.receive();
      if (!confirmRaw) return;
      const confirmFrame = JoinFrame.parse(JSON.parse(decoder.decode(confirmRaw)));
      const afterConfirm = joinStep(state, 'joiner', confirmFrame);
      if (
        !afterConfirm ||
        confirmFrame.t !== 'join_confirm' ||
        !homePairConfirmEqual(resp.tags.joiner, confirmFrame.confirm)
      ) {
        wrongTries += 1;
        if (wrongTries >= PAIR_TRIES_BEFORE_WAIT) {
          waitRounds += 1;
          wrongTries = 0;
          lockedUntilMs = Date.now() + pairWaitSeconds(waitRounds) * 1000;
          currentLetters = null;
          await sendChecked(state, {
            t: 'join_refused',
            reason: 'too_many_tries',
            until: new Date(lockedUntilMs).toISOString(),
          });
        } else {
          currentLetters = randomLetters();
          await sendChecked(state, { t: 'join_refused', reason: 'wrong_letters' });
        }
        await ch.close().catch(() => {});
        return;
      }
      state = afterConfirm;
      currentLetters = randomLetters();
      wrongTries = 0;

      state = await sendChecked(state, {
        t: 'join_proved',
        confirm: resp.tags.homeBox,
        homeBox: { version, api, name: boxName },
      });

      if (first.as === 'recover') {
        const recRaw = await ch.receive();
        if (!recRaw) return;
        const recFrame = JoinFrame.parse(JSON.parse(decoder.decode(recRaw)));
        const afterRec = joinStep(state, 'joiner', recFrame);
        if (!afterRec || recFrame.t !== 'join_recover') return;
        state = afterRec;
        if (recFrame.recoveryCode !== recoveryCode) {
          await sendChecked(state, { t: 'join_refused', reason: 'wrong_recovery_code' });
          await ch.close().catch(() => {});
          return;
        }
        const owner = [...people.values()].find((p) => p.role === 'owner');
        if (!owner) return;
        const nowIso = new Date().toISOString();
        const appWay = randomBoxId('hw') as WayInId;
        owner.ways.push({
          way: appWay,
          kind: first.joiner.kind,
          name: first.joiner.device,
          key: appKey,
          jobs: [],
          since: nowIso,
        });
        let joinedLink: { way: WayInId; key: PeerIdString; jobs: LinkJob[] } | null = null;
        if (first.link) {
          const linkWay = randomBoxId('hw') as WayInId;
          owner.ways.push({
            way: linkWay,
            kind: 'whombat',
            name: first.link.device,
            key: first.link.key,
            jobs: [],
            since: nowIso,
          });
          joinedLink = { way: linkWay, key: first.link.key, jobs: [] };
        }
        await sendChecked(state, {
          t: 'join_done',
          person: owner.person,
          name: owner.name,
          role: 'owner',
          way: appWay,
          link: joinedLink,
        });
        await ch.close().catch(() => {});
        return;
      }

      if (!isClaimed) {
        const nowIso = new Date().toISOString();
        const personId = randomBoxId('hp') as PersonId;
        const appWay = randomBoxId('hw') as WayInId;
        const ways: FakeWay[] = [
          {
            way: appWay,
            kind: first.joiner.kind,
            name: first.joiner.device,
            key: appKey,
            jobs: [],
            since: nowIso,
          },
        ];
        let joinedLink: { way: WayInId; key: PeerIdString; jobs: LinkJob[] } | null = null;
        if (first.link) {
          const linkWay = randomBoxId('hw') as WayInId;
          ways.push({
            way: linkWay,
            kind: 'whombat',
            name: first.link.device,
            key: first.link.key,
            jobs: [...CLAIM_JOBS],
            since: nowIso,
          });
          joinedLink = { way: linkWay, key: first.link.key, jobs: [...CLAIM_JOBS] };
        }
        people.set(personId, { person: personId, name: first.name, role: 'owner', since: nowIso, ways });
        await sendChecked(state, {
          t: 'join_done',
          person: personId,
          name: first.name,
          role: 'owner',
          way: appWay,
          link: joinedLink,
        });
        await ch.close().catch(() => {});
        return;
      }

      // Already claimed: add waiting join and keep channel open until approved or refused.
      const joinId = randomBoxId('hj') as JoinId;
      const until = new Date(Date.now() + 600_000).toISOString();
      const decisionPromise = new Promise<
        { approved: true; done: Extract<JoinFrame, { t: 'join_done' }> } | { approved: false }
      >((resolve) => {
        waitingJoins.set(joinId, {
          join: joinId,
          name: first.name,
          joiner: { kind: first.joiner.kind, device: first.joiner.device, key: appKey },
          link: first.link,
          until,
          notify: resolve,
        });
      });

      state = await sendChecked(state, { t: 'join_waiting', join: joinId, until });

      const decision = await Promise.race([decisionPromise, ch.receive().then(() => null)]);
      if (decision === null) {
        await ch.close().catch(() => {});
        return;
      }
      if (!decision.approved) {
        await sendChecked(state, { t: 'join_refused', reason: 'not_approved' });
        await ch.close().catch(() => {});
        return;
      }
      await sendChecked(state, decision.done);
      await ch.close().catch(() => {});
    } catch {
      ch?.abort(new Error('Letters session ended'));
    }
  };

  const handleLettersSocket = async (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    try {
      await handleLettersStream(socketByteStream(socket));
    } finally {
      if (!socket.destroyed) socket.destroy();
    }
  };

  /* Link Channel (TCP port 4791, own-address /link, or relay preface) ----------------------------------------- */

  const handleLinkStream = async (stream: ByteStream) => {
    let ch: SecureConnection | null = null;
    let conn: ActiveLinkConn | null = null;
    try {
      ch = await acceptResponder({
        stream,
        identity,
        prologue: HOME_LINK_PROLOGUE,
        limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
        crypto: nodeNoiseCrypto,
      });

      const helloRaw = await ch.receive();
      if (!helloRaw) return;
      helloCount += 1;
      const helloObj = JSON.parse(decoder.decode(helloRaw));
      const decision = answerHello(helloObj, api);
      if (!decision.ok) {
        await ch.send(encoder.encode(JSON.stringify(decision.refused)));
        await ch.close().catch(() => {});
        return;
      }

      const whombatKey = PeerIdString.parse(ch.remotePeerId);
      const found = findWayByKey(whombatKey);
      if (found?.way.kind !== 'whombat') {
        const waiting = findWaitingByLinkKey(whombatKey);
        const refused = waiting
          ? { t: 'refused', reason: 'waiting_approval', until: waiting.until }
          : removedKeys.has(whombatKey)
            ? { t: 'refused', reason: 'removed' }
            : { t: 'refused', reason: 'not_linked' };
        await ch.send(encoder.encode(JSON.stringify(refused)));
        await ch.close().catch(() => {});
        return;
      }

      const prev = activeLinks.get(whombatKey);
      if (prev) {
        activeLinks.delete(whombatKey);
        prev.channel.abort(new Error('Replaced by newer link'));
      }

      conn = {
        whombatKey,
        way: found.way.way,
        person: found.person.person,
        role: found.person.role,
        jobs: [...found.way.jobs],
        channel: ch,
        sendChain: Promise.resolve(),
        liveSeq: 0,
        tunnels: new Map(),
        pendingBoxAsks: new Map(),
        boxAskChunks: new Map(),
      };
      activeLinks.set(whombatKey, conn);

      await sendOnLink(conn, {
        t: 'welcome',
        api: { major: api.major, minor: decision.minor },
        homeBox: { version, mode: 'switching', name: boxName },
        link: {
          person: found.person.person,
          name: found.person.name,
          role: found.person.role,
          way: found.way.way,
          jobs: [...found.way.jobs],
        },
      });

      while (!closing) {
        const raw = await ch.receive();
        if (raw === null) break;
        const frame = LinkFrame.parse(JSON.parse(decoder.decode(raw)));
        if (frame.t === 'ping') {
          await sendOnLink(conn, { t: 'pong', n: frame.n });
        } else if (frame.t === 'box_answer') {
          const resolve = conn.pendingBoxAsks.get(frame.id);
          if (resolve) {
            conn.pendingBoxAsks.delete(frame.id);
            resolve(frame.result);
          }
        } else if (frame.t === 'chunk') {
          const list = conn.boxAskChunks.get(frame.id) ?? [];
          list.push(Buffer.from(frame.data, 'base64'));
          conn.boxAskChunks.set(frame.id, list);
        } else if (frame.t === 'unlinked') {
          unlinkedByWhombat += 1;
          const idx = found.person.ways.findIndex((w) => w.way === found.way.way);
          if (idx >= 0) found.person.ways.splice(idx, 1);
          removedKeys.add(whombatKey);
          await ch.close().catch(() => {});
          break;
        } else if (frame.t === 'sealed_open') {
          if (conn.tunnels.has(frame.tunnel) || conn.tunnels.size >= HOME_TUNNELS_PER_LINK_MAX) {
            await sendOnLink(conn, { t: 'sealed_close', tunnel: frame.tunnel, why: 'too_many' });
          } else {
            tunnelsOpened += 1;
            const bridge: TunnelBridge = {
              id: frame.tunnel,
              nextInSeq: 0,
              nextOutSeq: 0,
              closed: false,
              inbound: [],
              pendingRead: null,
              error: null,
            };
            conn.tunnels.set(frame.tunnel, bridge);
            void runAppSessionOverBridge(conn, bridge);
          }
        } else if (frame.t === 'sealed') {
          linkSealedFrames.push({ tunnel: frame.tunnel, seq: frame.seq, data: frame.data });
          const bridge = conn.tunnels.get(frame.tunnel);
          if (bridge && !bridge.closed) {
            if (frame.seq !== bridge.nextInSeq) {
              bridge.closed = true;
              conn.tunnels.delete(frame.tunnel);
              bridge.pendingRead?.reject(new Error('Tunnel seq mismatch'));
              bridge.pendingRead = null;
              await sendOnLink(conn, { t: 'sealed_close', tunnel: frame.tunnel, why: 'closed' });
            } else {
              bridge.nextInSeq += 1;
              const bytes = new Uint8Array(Buffer.from(frame.data, 'base64'));
              if (bridge.pendingRead) {
                const r = bridge.pendingRead;
                bridge.pendingRead = null;
                r.resolve(bytes);
              } else {
                bridge.inbound.push(bytes);
              }
            }
          }
        } else if (frame.t === 'sealed_close') {
          const bridge = conn.tunnels.get(frame.tunnel);
          if (bridge) {
            bridge.closed = true;
            conn.tunnels.delete(frame.tunnel);
            bridge.pendingRead?.resolve(null);
            bridge.pendingRead = null;
          }
        } else if (frame.t === 'ask') {
          const parsed = readCall('home_box', frame.call, frame.input, frame.minor, api.minor);
          let result: LinkAskResult;
          if (!parsed.ok) {
            result = { ok: false, error: parsed.error };
          } else {
            const asker =
              frame.asker.who === 'screen'
                ? { who: 'screen' as const, jobs: conn.jobs }
                : { who: 'agent' as const, role: conn.role, jobs: conn.jobs };
            const refused = askerRefusal(parsed.call, asker);
            if (refused) {
              result = { ok: false, error: refused };
            } else if (options.onLinkAsk) {
              result = await options.onLinkAsk(frame, {
                whombatKey,
                person: conn.person,
                role: conn.role,
                jobs: conn.jobs,
              });
            } else {
              result = { ok: false, error: { code: 'unknown_call', call: frame.call } };
            }
          }
          await sendOnLink(conn, { t: 'answer', id: frame.id, result });
        }
      }
    } catch {
      ch?.abort(new Error('Link ended'));
    } finally {
      if (conn && activeLinks.get(conn.whombatKey) === conn) {
        activeLinks.delete(conn.whombatKey);
      }
      if (conn) {
        for (const bridge of conn.tunnels.values()) {
          bridge.closed = true;
          bridge.pendingRead?.resolve(null);
          bridge.pendingRead = null;
        }
        conn.tunnels.clear();
      }
    }
  };

  const handleLinkSocket = async (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    try {
      await handleLinkStream(socketByteStream(socket));
    } finally {
      if (!socket.destroyed) socket.destroy();
    }
  };

  /* Own Link relay/channel preface routing (`whombat-home/2 <channel>\n`, max 32 bytes) ----------------------- */

  const acceptOwnLinkStream = async (stream: ByteStream): Promise<void> => {
    // With its own Link off the real box isn't on the relay at all: nothing it would answer.
    if (!ownLinkState.on) {
      await stream.close().catch(() => {});
      return;
    }
    await routeOwnLinkStream(stream, () => closing, {
      letters: handleLettersStream,
      link: handleLinkStream,
      app: (s) => runAppSessionOverStream(s, 'own_link'),
    });
  };

  /* Home-network app port (`/app`, `/letters`), always open ---------------------------------------------------- */

  const appServer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  appServer.on('connection', (ws, req) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const wsStream = nodeWebSocketByteStream(ws as never, { maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES });
    if (pathname === '/app') {
      void runAppSessionOverStream(wsStream, 'home_network').finally(() => ws.close());
    } else if (pathname === '/letters') {
      void handleLettersStream(wsStream).finally(() => ws.close());
    } else {
      ws.close(1008, 'Unknown channel');
    }
  });

  /* Own-address WebSocket door (`/app`, `/letters`, `/link`, `/channel`), only while the own Link is on --------- */

  const ownAddressServer = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    verifyClient: (_info, done) => {
      if (ownLinkState.on) done(true);
      else done(false, 503, 'Own Link is off');
    },
  });
  ownAddressServer.on('connection', (ws, req) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const wsStream = nodeWebSocketByteStream(ws as never, { maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES });
    if (pathname === '/app') {
      void runAppSessionOverStream(wsStream, 'own_link').finally(() => ws.close());
    } else if (pathname === '/letters') {
      void handleLettersStream(wsStream).finally(() => ws.close());
    } else if (pathname === '/link') {
      void handleLinkStream(wsStream).finally(() => ws.close());
    } else if (pathname === '/channel') {
      void acceptOwnLinkStream(wsStream).finally(() => ws.close());
    } else {
      ws.close(1008, 'Unknown channel');
    }
  });

  const lettersServer: Server = createServer((s) => void handleLettersSocket(s));
  const linkServer: Server = createServer((s) => void handleLinkSocket(s));

  await Promise.all([
    new Promise<void>((resolve, reject) => {
      lettersServer.once('error', reject);
      lettersServer.listen(0, '127.0.0.1', () => {
        lettersServer.off('error', reject);
        resolve();
      });
    }),
    new Promise<void>((resolve, reject) => {
      linkServer.once('error', reject);
      linkServer.listen(0, '127.0.0.1', () => {
        linkServer.off('error', reject);
        resolve();
      });
    }),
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

  const lettersPort = (lettersServer.address() as AddressInfo).port;
  const linkPort = (linkServer.address() as AddressInfo).port;
  const appPort = (appServer.address() as AddressInfo).port;
  const appUrl = `ws://127.0.0.1:${appPort}`;
  const ownAddressPort = (ownAddressServer.address() as AddressInfo).port;
  const ownAddressUrl = `ws://127.0.0.1:${ownAddressPort}`;

  return {
    identity,
    peerId,
    fingerprint: fp,
    boxHandle,
    host: '127.0.0.1',
    lettersPort,
    linkPort,
    appPort,
    appUrl,
    ownAddressPort,
    ownAddressUrl,
    acceptOwnLinkStream,
    letters: () => currentLetters,
    claimed: () => people.size > 0,
    discovered: (since = new Date().toISOString()): DiscoveredHomeBox => ({
      box: boxHandle,
      state: 'waiting',
      claimed: people.size > 0,
      api,
      address: '127.0.0.1',
      port: lettersPort,
      linkPort,
      since,
    }),
    isLinkConnected: (whombatKey) => activeLinks.has(whombatKey),
    addPerson: addPersonInternal,
    addWaitingJoin: (input) => {
      const joinId = randomBoxId('hj') as JoinId;
      waitingJoins.set(joinId, {
        join: joinId,
        name: input.name,
        joiner: { kind: 'browser', device: `${input.name}'s browser`, key: input.appKey },
        link: input.whombatKey ? { key: input.whombatKey, device: `${input.name}'s Whombat` } : null,
        until: input.until,
      });
      return joinId;
    },
    waitingJoins: () =>
      [...waitingJoins.values()].map((j) => ({
        join: j.join,
        name: j.name,
        appKey: j.joiner.key,
        linkKey: j.link?.key ?? null,
      })),
    approveJoin: approveJoinInternal,
    refuseJoin: (joinId) => {
      const j = waitingJoins.get(joinId);
      if (!j) return false;
      waitingJoins.delete(joinId);
      j.notify?.({ approved: false });
      return true;
    },
    createInvite: (personId, kind) => {
      const code = randomBytes(16).toString('base64url');
      const nowMs = Date.now();
      invites.set(code, {
        invite: randomBoxId('hi'),
        person: personId,
        kind,
        code,
        made: new Date(nowMs).toISOString(),
        until: new Date(nowMs + 7 * 86_400_000).toISOString(),
        used: false,
      });
      return code;
    },
    async setLinkJobs(whombatKey, jobs) {
      const found = findWayByKey(whombatKey);
      if (found) found.way.jobs = [...jobs];
      const conn = activeLinks.get(whombatKey);
      if (conn) {
        conn.jobs = [...jobs];
        await sendOnLink(conn, { t: 'jobs', jobs: [...jobs] });
      }
    },
    async unlinkWhombat(whombatKey) {
      const found = findWayByKey(whombatKey);
      if (found) {
        const idx = found.person.ways.findIndex((w) => w.way === found.way.way);
        if (idx >= 0) found.person.ways.splice(idx, 1);
      }
      removedKeys.add(whombatKey);
      const conn = activeLinks.get(whombatKey);
      if (conn) {
        activeLinks.delete(whombatKey);
        await sendOnLink(conn, { t: 'unlinked', why: 'removed' }).catch(() => {});
        await conn.channel.close().catch(() => conn.channel.abort(new Error('Unlinked')));
      }
    },
    async removePerson(personId) {
      await removePersonInternal(personId);
    },
    async sendLinkLive(whombatKey, message) {
      const conn = activeLinks.get(whombatKey);
      if (!conn) throw new Error('No active link for that Whombat');
      const seq = conn.liveSeq++;
      await sendOnLink(conn, {
        t: 'live',
        seq,
        message: message as Extract<LinkFrame, { t: 'live' }>['message'],
      });
    },
    async sendAppLive(appKey, message, seqOverride) {
      const app = [...activeApps].find((a) => a.appKey === appKey);
      if (!app) throw new Error('No active app session for that key');
      const seq = seqOverride ?? app.liveSeq++;
      if (seqOverride !== undefined) app.liveSeq = Math.max(app.liveSeq, seqOverride + 1);
      await sendOnApp(app, {
        t: 'live',
        seq,
        message: message as Extract<AppFrame, { t: 'live' }>['message'],
      });
    },
    async sendAppBye(appKey, reason) {
      const app = [...activeApps].find((a) => a.appKey === appKey);
      if (!app) throw new Error('No active app session for that key');
      await sendOnApp(app, { t: 'bye', reason });
      await app.channel.close().catch(() => {});
    },
    async sendBoxAsk(whombatKey, ask, input = {}) {
      const conn = activeLinks.get(whombatKey);
      if (!conn) throw new Error('No active link for that Whombat');
      const id = randomBytes(10).toString('base64url');
      const p = new Promise<BoxAnswer>((resolve) => conn.pendingBoxAsks.set(id, resolve));
      await sendOnLink(conn, { t: 'box_ask', id, ask, input });
      return p;
    },
    async sendBoxAskWithBytes(whombatKey, ask, input, bytes, sendOptions = {}) {
      const conn = activeLinks.get(whombatKey);
      if (!conn) throw new Error('No active link for that Whombat');
      const id = randomBytes(10).toString('base64url');
      conn.boxAskChunks.set(id, []);
      const p = new Promise<BoxAnswer>((resolve) => conn.pendingBoxAsks.set(id, resolve));
      await sendOnLink(conn, { t: 'box_ask', id, ask, input });
      if (bytes !== undefined) {
        const size = sendOptions.chunkBytes ?? HOME_LINK_CHUNK_BYTES;
        let seq = 0;
        for (let off = 0; off < bytes.byteLength || (bytes.byteLength === 0 && seq === 0); off += size) {
          const end = Math.min(bytes.byteLength, off + size);
          const piece = bytes.subarray(off, end);
          const last = end >= bytes.byteLength;
          await sendOnLink(conn, {
            t: 'chunk',
            id,
            seq: sendOptions.corruptSeq && seq === 1 ? 5 : seq,
            last,
            data: Buffer.from(piece).toString('base64'),
          });
          seq += 1;
          if (last) break;
        }
      }
      const result = await p;
      const parts = conn.boxAskChunks.get(id) ?? [];
      conn.boxAskChunks.delete(id);
      return { result, received: new Uint8Array(Buffer.concat(parts)), chunks: parts.length };
    },
    stats: () => ({
      helloCount,
      activeLinks: activeLinks.size,
      activeAppSessions: activeApps.size,
      tunnelsOpened,
      unlinkedByWhombat,
      linkSealedFrames: [...linkSealedFrames],
    }),
    async close() {
      closing = true;
      for (const conn of activeLinks.values()) conn.channel.abort(new Error('Fake Home box closed'));
      activeLinks.clear();
      for (const app of activeApps) app.channel.abort(new Error('Fake Home box closed'));
      activeApps.clear();
      for (const s of sockets) s.destroy();
      sockets.clear();
      await Promise.all([
        new Promise<void>((r) => lettersServer.close(() => r())),
        new Promise<void>((r) => linkServer.close(() => r())),
        new Promise<void>((r) => appServer.close(() => r())),
        new Promise<void>((r) => ownAddressServer.close(() => r())),
      ]);
    },
  };
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export {
  joinTestHomeBoxByInviteOverPipe,
  joinTestHomeBoxOverPipe,
  openTestAppSessionOverPipe,
  type TestAppSession,
  type TestSealedPipe,
} from './testing-client';
