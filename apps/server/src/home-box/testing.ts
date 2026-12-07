/**
 * In-process TCP Home box test server speaking the real `@whombat/secure-channel` Noise XX
 * (`whombat-home-pair/1` and `whombat-home-link/1`) and `CPACE-RISTR255-SHA512` protocol.
 * Used by unit and integration tests only.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import {
  type BoxHandle,
  HOME_API,
  HOME_LINK_CHUNK_BYTES,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_LINK_PROLOGUE,
  HOME_PAIR_PROLOGUE,
  type HomeApiVersion,
  homeApiAgreement,
  homePairCpaceInputs,
  LinkFrame,
  PAIR_LETTERS_ALPHABET,
  PAIR_LETTERS_LENGTH,
  PAIR_TRIES_BEFORE_WAIT,
  PairFrame,
  type PairLetters,
  PeerIdString,
  pairWaitSeconds,
  type Version,
} from '@whombat/home-api';
import { cpaceResponderRespond } from '@whombat/protocol/claim';
import {
  acceptResponder,
  fingerprint,
  generateIdentity,
  type Identity,
  type SecureConnection,
} from '@whombat/secure-channel';
import { nodeNoiseCrypto } from '@whombat/secure-channel/node';
import { deriveHomePairConfirmTags, homePairConfirmEqual } from './cpace';
import type { DiscoveredHomeBox } from './mdns';
import { socketByteStream } from './socket-stream';
import { boxHandleFromFingerprint } from './store';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function randomLetters(): PairLetters {
  let out = '';
  for (let i = 0; i < PAIR_LETTERS_LENGTH; i++) {
    out += PAIR_LETTERS_ALPHABET[randomInt(0, PAIR_LETTERS_ALPHABET.length)] ?? 'A';
  }
  return out;
}

export interface FakeHomeBoxOptions {
  readonly identity?: Identity;
  readonly port?: number;
  readonly version?: Version;
  readonly api?: HomeApiVersion;
  readonly initialLetters?: PairLetters;
  /** Corrupts the Home box's `pair_done` confirmation tag to test initiator rejection. */
  readonly corruptDoneConfirm?: boolean;
  /** `false`: an older Home box that doesn't hear Whombat unpair (answers `unknown_call` and stays paired). */
  readonly forgetsOnUnpair?: boolean;
  /** Answers an ask; `attached` holds the bytes that came as its chunks (checked against its size and sha256). */
  readonly onAsk?: (
    frame: Extract<LinkFrame, { t: 'ask' }>,
    attached?: Uint8Array,
  ) => Promise<Extract<LinkFrame, { t: 'answer' }>['result']> | Extract<LinkFrame, { t: 'answer' }>['result'];
}

type BoxAnswer = Extract<LinkFrame, { t: 'box_answer' }>['result'];

export interface FakeHomeBoxHandle {
  readonly identity: Identity;
  readonly peerId: PeerIdString;
  readonly fingerprint: string;
  readonly boxHandle: BoxHandle;
  readonly host: string;
  readonly port: number;
  letters(): PairLetters | null;
  pinnedWhombatPeerId(): string | null;
  isLinkConnected(): boolean;
  stats(): {
    readonly helloCount: number;
    readonly rejectedLinkPeers: number;
    readonly failedPairAttempts: number;
    /** Times Whombat's unpairing reached it over the link. */
    readonly unpairedByWhombat: number;
  };
  discovered(since?: string): DiscoveredHomeBox;
  sendLive(message: Record<string, unknown>): Promise<void>;
  sendBoxAsk(ask: Extract<LinkFrame, { t: 'box_ask' }>['ask'], input?: unknown): Promise<BoxAnswer>;
  /**
   * A box ask with bytes both ways: `bytes` go after it as its chunks (`backup.put`); what Whombat sends as chunks
   * before its answer (`backup.get`, `update.get`) comes back as `received`, with how many chunks carried it.
   */
  sendBoxAskWithBytes(
    ask: Extract<LinkFrame, { t: 'box_ask' }>['ask'],
    input: unknown,
    bytes?: Uint8Array,
    options?: { chunkBytes?: number; corruptSeq?: boolean },
  ): Promise<{ result: BoxAnswer; received: Uint8Array; chunks: number }>;
  unpairLocally(nextLetters?: PairLetters): void;
  close(): Promise<void>;
}

/** Starts a real TCP Noise XX + CPace Home box responder on `127.0.0.1` (ephemeral or chosen port). */
export async function startFakeHomeBox(options: FakeHomeBoxOptions = {}): Promise<FakeHomeBoxHandle> {
  const identity = options.identity ?? (await generateIdentity());
  const peerId = PeerIdString.parse(identity.peerId);
  const fp = fingerprint(peerId);
  const boxHandle = boxHandleFromFingerprint(fp);
  const version = options.version ?? '0.1.0';
  const api = options.api ?? HOME_API;

  let pinnedWhombat: string | null = null;
  let currentLetters: PairLetters | null = options.initialLetters ?? randomLetters();
  let wrongTries = 0;
  let waitRounds = 0;
  let lockedUntilMs = 0;
  let activeLink: SecureConnection | null = null;
  let liveSeq = 0;
  let helloCount = 0;
  let rejectedLinkPeers = 0;
  let failedPairAttempts = 0;
  let unpairedByWhombat = 0;
  let closing = false;
  const sockets = new Set<Socket>();
  const pendingBoxAsks = new Map<string, (result: BoxAnswer) => void>();
  /** Chunks Whombat sent for a box ask, by its id. */
  const boxAskChunks = new Map<string, Buffer[]>();
  /** Asks whose attached bytes are still coming. */
  const attachedAsks = new Map<string, { frame: Extract<LinkFrame, { t: 'ask' }>; parts: Buffer[] }>();

  /** Unpaired, on either side: Whombat's key forgotten, new letters on the screen, the link closed. */
  const forget = (nextLetters?: PairLetters) => {
    pinnedWhombat = null;
    wrongTries = 0;
    waitRounds = 0;
    lockedUntilMs = 0;
    currentLetters = nextLetters ?? randomLetters();
    const ch = activeLink;
    activeLink = null;
    if (ch) ch.abort(new Error('Home box unpaired'));
  };

  const sendJson = async (ch: SecureConnection, frame: unknown) => {
    await ch.send(encoder.encode(JSON.stringify(frame)));
  };

  const recordFail = (): { reason: 'wrong_letters' | 'too_many_tries'; until?: string } => {
    failedPairAttempts += 1;
    wrongTries += 1;
    if (wrongTries >= PAIR_TRIES_BEFORE_WAIT) {
      waitRounds += 1;
      wrongTries = 0;
      lockedUntilMs = Date.now() + pairWaitSeconds(waitRounds) * 1000;
      currentLetters = null;
      return { reason: 'too_many_tries', until: new Date(lockedUntilMs).toISOString() };
    }
    currentLetters = randomLetters();
    return { reason: 'wrong_letters' };
  };

  const handlePair = async (ch: SecureConnection) => {
    try {
      if (pinnedWhombat) {
        await sendJson(ch, { t: 'pair_refused', reason: 'already_paired' });
        await ch.close().catch(() => {});
        return;
      }
      if (lockedUntilMs > Date.now() || !currentLetters) {
        await sendJson(ch, {
          t: 'pair_refused',
          reason: 'too_many_tries',
          until: new Date(lockedUntilMs || Date.now() + 60_000).toISOString(),
        });
        await ch.close().catch(() => {});
        return;
      }
      const pairId = randomBytes(16).toString('base64url');
      const letters = currentLetters;
      await sendJson(ch, { t: 'pair_ready', api, pairId });

      const startRaw = await ch.receive();
      if (!startRaw) return;
      const start = PairFrame.parse(JSON.parse(decoder.decode(startRaw)));
      if (start.t !== 'pair_start') {
        const fail = recordFail();
        await sendJson(ch, { t: 'pair_refused', ...fail });
        await ch.close().catch(() => {});
        return;
      }
      const agreement = homeApiAgreement(start.api, api);
      if (!agreement.ok) {
        await sendJson(ch, {
          t: 'pair_refused',
          reason: 'unsupported_version',
          api,
          whoMustUpdate: agreement.whoMustUpdate,
        });
        await ch.close().catch(() => {});
        return;
      }

      const inputs = homePairCpaceInputs({
        letters,
        homeBoxPeerId: peerId,
        whombatPeerId: PeerIdString.parse(ch.remotePeerId),
        pairId,
      });
      const resp = cpaceResponderRespond(
        inputs,
        new Uint8Array(Buffer.from(start.share, 'base64url')),
        (n) => new Uint8Array(randomBytes(n)),
      );
      const tags = deriveHomePairConfirmTags(resp.isk, resp.transcript);
      await sendJson(ch, {
        t: 'pair_share',
        share: Buffer.from(resp.share).toString('base64url'),
      });

      const confirmRaw = await ch.receive();
      if (!confirmRaw) {
        recordFail();
        return;
      }
      const confirmFrame = PairFrame.parse(JSON.parse(decoder.decode(confirmRaw)));
      if (confirmFrame.t !== 'pair_confirm' || !homePairConfirmEqual(tags.whombat, confirmFrame.confirm)) {
        const fail = recordFail();
        await sendJson(ch, { t: 'pair_refused', ...fail });
        await ch.close().catch(() => {});
        return;
      }

      if (!options.corruptDoneConfirm) {
        pinnedWhombat = ch.remotePeerId;
        currentLetters = null;
        wrongTries = 0;
        waitRounds = 0;
        lockedUntilMs = 0;
      }
      const doneConfirm = options.corruptDoneConfirm
        ? Buffer.alloc(32, 0xaa).toString('base64url')
        : tags.homeBox;
      await sendJson(ch, {
        t: 'pair_done',
        confirm: doneConfirm,
        homeBox: { version, api },
      });
      await ch.close().catch(() => {});
    } catch {
      ch.abort();
    }
  };

  const answerAsk = async (
    ch: SecureConnection,
    frame: Extract<LinkFrame, { t: 'ask' }>,
    attached?: Uint8Array,
  ) => {
    const result = options.onAsk
      ? await options.onAsk(frame, attached)
      : ({ ok: false, error: { code: 'unknown_call', call: frame.call.slice(0, 64) } } as const);
    await sendJson(ch, { t: 'answer', id: frame.id, result });
  };

  const sendBoxAskWithBytes: FakeHomeBoxHandle['sendBoxAskWithBytes'] = async (
    ask,
    input,
    bytes,
    opts = {},
  ) => {
    const ch = activeLink;
    if (!ch) throw new Error('No active link on fake Home box');
    const id = randomBytes(12).toString('base64url');
    const parts: Buffer[] = [];
    boxAskChunks.set(id, parts);
    const reply = new Promise<BoxAnswer>((resolve) => {
      pendingBoxAsks.set(id, resolve);
    });
    await sendJson(ch, { t: 'box_ask', id, ask, input });
    if (bytes) {
      const size = opts.chunkBytes ?? HOME_LINK_CHUNK_BYTES;
      let seq = 0;
      for (let at = 0; at < bytes.byteLength || seq === 0; at += size) {
        const piece = bytes.subarray(at, Math.min(bytes.byteLength, at + size));
        await sendJson(ch, {
          t: 'chunk',
          id,
          seq: opts.corruptSeq && seq === 1 ? 5 : seq,
          last: at + size >= bytes.byteLength,
          data: Buffer.from(piece).toString('base64'),
        });
        seq += 1;
      }
    }
    const result = await reply;
    boxAskChunks.delete(id);
    return { result, received: new Uint8Array(Buffer.concat(parts)), chunks: parts.length };
  };

  const handleLink = async (ch: SecureConnection) => {
    try {
      if (!pinnedWhombat || ch.remotePeerId !== pinnedWhombat) {
        rejectedLinkPeers += 1;
        ch.abort(new Error('Unpinned Whombat peer'));
        return;
      }
      const helloRaw = await ch.receive();
      if (!helloRaw) return;
      const hello = LinkFrame.parse(JSON.parse(decoder.decode(helloRaw)));
      if (hello.t !== 'hello') {
        ch.abort(new Error('Expected hello'));
        return;
      }
      helloCount += 1;
      const agreement = homeApiAgreement(hello.api, api);
      if (!agreement.ok) {
        await sendJson(ch, {
          t: 'refused',
          reason: 'unsupported_version',
          api,
          whoMustUpdate: agreement.whoMustUpdate,
        });
        await ch.close().catch(() => {});
        return;
      }

      if (activeLink && activeLink !== ch) {
        activeLink.abort(new Error('Replaced by newer link'));
      }
      activeLink = ch;
      liveSeq = 0;
      await sendJson(ch, { t: 'welcome', api, homeBox: { version, mode: 'watching' } });

      while (!closing) {
        const raw = await ch.receive();
        if (!raw) break;
        const frame = LinkFrame.parse(JSON.parse(decoder.decode(raw)));
        if (frame.t === 'ping') {
          await sendJson(ch, { t: 'pong', n: frame.n });
        } else if (frame.t === 'ask' && frame.call === 'unpair' && options.forgetsOnUnpair !== false) {
          // Whombat unpaired: forget its key, show new letters and close the link, as a real Home box does.
          if (frame.asker.who === 'person' && frame.asker.role === 'owner') {
            await sendJson(ch, {
              t: 'answer',
              id: frame.id,
              result: { ok: true, output: { unpaired: true } },
            });
            unpairedByWhombat += 1;
            forget();
          } else {
            await sendJson(ch, {
              t: 'answer',
              id: frame.id,
              result: { ok: false, error: { code: 'owners_only' } },
            });
          }
        } else if (frame.t === 'ask' && frame.attached) {
          attachedAsks.set(frame.id, { frame, parts: [] });
        } else if (frame.t === 'ask') {
          await answerAsk(ch, frame);
        } else if (frame.t === 'chunk' && attachedAsks.has(frame.id)) {
          const pending = attachedAsks.get(frame.id);
          if (!pending) continue;
          pending.parts.push(Buffer.from(frame.data, 'base64'));
          if (!frame.last) continue;
          attachedAsks.delete(frame.id);
          const whole = Buffer.concat(pending.parts);
          const said = pending.frame.attached;
          if (
            !said ||
            whole.byteLength !== said.bytes ||
            createHash('sha256').update(whole).digest('hex') !== said.sha256
          ) {
            await sendJson(ch, {
              t: 'answer',
              id: frame.id,
              result: { ok: false, error: { code: 'invalid_input', paths: ['attached'] } },
            });
            continue;
          }
          await answerAsk(ch, pending.frame, new Uint8Array(whole));
        } else if (frame.t === 'chunk') {
          const parts = boxAskChunks.get(frame.id);
          if (parts) parts.push(Buffer.from(frame.data, 'base64'));
        } else if (frame.t === 'box_answer') {
          const waiter = pendingBoxAsks.get(frame.id);
          if (waiter) {
            pendingBoxAsks.delete(frame.id);
            waiter(frame.result);
          }
        }
      }
    } catch {
      ch.abort();
    } finally {
      if (activeLink === ch) activeLink = null;
    }
  };

  const server: Server = createServer((socket) => {
    if (closing) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.once('close', () => sockets.delete(socket));

    void (async () => {
      const isPaired = pinnedWhombat !== null;
      const prologue = isPaired ? HOME_LINK_PROLOGUE : HOME_PAIR_PROLOGUE;
      let ch: SecureConnection;
      try {
        ch = await acceptResponder({
          stream: socketByteStream(socket),
          identity,
          prologue,
          limits: { maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES, handshakeTimeoutMs: 5_000 },
          crypto: nodeNoiseCrypto,
        });
      } catch {
        socket.destroy();
        return;
      }
      if (isPaired) await handleLink(ch);
      else await handlePair(ch);
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;

  return {
    identity,
    peerId,
    fingerprint: fp,
    boxHandle,
    host: '127.0.0.1',
    port: addr.port,
    letters: () => currentLetters,
    pinnedWhombatPeerId: () => pinnedWhombat,
    isLinkConnected: () => activeLink !== null,
    stats: () => ({ helloCount, rejectedLinkPeers, failedPairAttempts, unpairedByWhombat }),
    discovered: (since = new Date().toISOString()) => ({
      box: boxHandle,
      state: pinnedWhombat ? 'paired' : 'waiting',
      api,
      address: '127.0.0.1',
      port: addr.port,
      since,
    }),
    async sendLive(message) {
      if (!activeLink) throw new Error('No active link on fake Home box');
      await sendJson(activeLink, { t: 'live', seq: liveSeq++, message });
    },
    async sendBoxAsk(ask, input = {}) {
      return (await sendBoxAskWithBytes(ask, input)).result;
    },
    sendBoxAskWithBytes,
    unpairLocally(nextLetters?: PairLetters) {
      forget(nextLetters);
    },
    async close() {
      if (closing) return;
      closing = true;
      if (activeLink) {
        activeLink.abort(new Error('Fake Home box closing'));
        activeLink = null;
      }
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}
