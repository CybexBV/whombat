/**
 * Persistent encrypted link from Whombat to its paired Home box on the local network
 * (docs/decisions/home.md).
 *
 * Uses `@whombat/secure-channel`'s Noise XX initiator with prologue `whombat-home-link/1` and
 * pins the Home box's Ed25519 PeerId (`expectedAppliancePeerId`) inside the handshake so a box
 * with any other key is rejected before a single frame is sent or read.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  type Asker,
  type BoxAskName,
  HOME_API,
  HOME_LINK_CHUNK_BYTES,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_LINK_PROLOGUE,
  HOME_MESSAGE_MAX_BYTES,
  type HomeApiVersion,
  type HomeError,
  type HomeLiveCarried as HomeLiveCarriedSchema,
  homeApiAgreement,
  homeJsonBytes,
  type Lang,
  LinkFrame,
  type Version,
  type WhoMustUpdate,
} from '@whombat/home-api';
import type { z } from 'zod';

export type HomeLivePayload = z.infer<typeof HomeLiveCarriedSchema>;

import {
  type Identity,
  openInitiator,
  PeerMismatchError,
  type SecureConnection,
} from '@whombat/secure-channel';
import { nodeNoiseCrypto } from '@whombat/secure-channel/node';
import { connectTcpSocket, socketByteStream } from './socket-stream';
import type { LoadedHomeBoxPairing } from './store';

/** What a box ask is answered with. */
export type BoxAnswerResult = Extract<LinkFrame, { t: 'box_answer' }>['result'];

/**
 * The bytes that travel with one box ask. `incoming` is what the Home box sends after an ask that carries bytes
 * (`backup.put`), raw, in order, ending after its last chunk; null for any other ask. `send` sends bytes as the ask's
 * chunks before its answer (`backup.get`, `update.get`), cut to `HOME_LINK_CHUNK_BYTES`; it says how many went and
 * their sha256.
 */
export interface BoxAskBytes {
  readonly incoming: AsyncIterable<Uint8Array> | null;
  send(bytes: AsyncIterable<Uint8Array>): Promise<{ bytes: number; sha256: string }>;
}

/** Box asks whose bytes follow them as chunks from the Home box. */
const ASKS_WITH_BYTES: ReadonlySet<BoxAskName> = new Set(['backup.put']);
/** Box asks answered at once; one more is answered `busy`. */
const BOX_ASKS_AT_ONCE = 8;
/** Chunks waiting for their ask's handler before the link reads on (the Home box then waits for credit). */
const INCOMING_CHUNKS_QUEUED = 8;

/**
 * One box ask's incoming chunks: checked as they come (in order, each at most a chunk, nothing after the last) and
 * handed to the ask's handler in order. Reading the link waits while the handler is behind, so a backup is never held
 * in memory whole; once the handler is done (or gave up), what still comes is dropped.
 */
class IncomingChunks implements AsyncIterable<Uint8Array> {
  private readonly queue: Uint8Array[] = [];
  private nextSeq = 0;
  private ended = false;
  private failure: Error | null = null;
  private dropped = false;
  private wakeReader: (() => void) | null = null;
  private wakeWriter: (() => void) | null = null;

  /** Takes one chunk frame; resolves once there is room for the next. */
  async push(frame: Extract<LinkFrame, { t: 'chunk' }>): Promise<void> {
    if (this.dropped || this.ended || this.failure) return;
    if (frame.seq !== this.nextSeq) return this.fail(new Error('Chunks came out of order.'));
    const bytes = Buffer.from(frame.data, 'base64');
    if (bytes.byteLength > HOME_LINK_CHUNK_BYTES) return this.fail(new Error('A chunk was too big.'));
    this.nextSeq += 1;
    this.queue.push(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    if (frame.last) this.ended = true;
    this.wake();
    while (this.queue.length >= INCOMING_CHUNKS_QUEUED && !this.dropped && !this.failure) {
      await new Promise<void>((resolve) => {
        this.wakeWriter = resolve;
      });
    }
  }

  fail(err: Error): void {
    if (this.ended && this.queue.length === 0) return;
    this.failure ??= err;
    this.wake();
  }

  /** The handler is done with them: nothing more is kept. */
  drop(): void {
    this.dropped = true;
    this.queue.length = 0;
    this.wake();
  }

  private wake(): void {
    const reader = this.wakeReader;
    this.wakeReader = null;
    reader?.();
    const writer = this.wakeWriter;
    this.wakeWriter = null;
    writer?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    for (;;) {
      const next = this.queue.shift();
      if (next) {
        const writer = this.wakeWriter;
        this.wakeWriter = null;
        writer?.();
        yield next;
        continue;
      }
      if (this.failure) throw this.failure;
      if (this.ended || this.dropped) return;
      await new Promise<void>((resolve) => {
        this.wakeReader = resolve;
      });
    }
  }
}

/** Bytes from any source cut into pieces of at most `size`, the last one marked. */
async function* pieces(
  source: AsyncIterable<Uint8Array>,
  size: number,
): AsyncGenerator<{ bytes: Uint8Array; last: boolean }> {
  let held: Uint8Array | null = null;
  let buffer = new Uint8Array(0);
  for await (const part of source) {
    if (part.byteLength === 0) continue;
    const joined = new Uint8Array(buffer.byteLength + part.byteLength);
    joined.set(buffer, 0);
    joined.set(part, buffer.byteLength);
    buffer = joined;
    while (buffer.byteLength >= size) {
      if (held) yield { bytes: held, last: false };
      held = buffer.slice(0, size);
      buffer = buffer.slice(size);
    }
  }
  if (buffer.byteLength > 0) {
    if (held) yield { bytes: held, last: false };
    held = buffer;
  }
  yield { bytes: held ?? new Uint8Array(0), last: true };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface HomeBoxLinkState {
  readonly state: 'connected' | 'unreachable';
  readonly since: string;
  readonly version: Version | null;
  readonly api: HomeApiVersion | null;
  readonly versionRefusal: {
    readonly homeBox: HomeApiVersion;
    readonly whoMustUpdate: WhoMustUpdate;
  } | null;
}

export interface HomeBoxLinkOptions {
  readonly pairing: LoadedHomeBoxPairing;
  readonly whombatVersion: string;
  readonly ownApi?: HomeApiVersion;
  readonly clock?: () => Date;
  readonly connectTimeoutMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly pingIntervalMs?: number;
  readonly pongTimeoutMs?: number;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  /** Optional hook to look up an updated LAN address when reconnects keep failing (key pin still rules). */
  readonly resolveAddress?: () => Promise<{ address: string; port: number } | null>;
  readonly onAddressConfirmed?: (address: string, port: number) => void;
  readonly onStateChange?: (state: HomeBoxLinkState) => void;
  readonly onLive?: (api: HomeApiVersion, message: HomeLivePayload) => void;
  readonly onPeerMismatch?: (err: PeerMismatchError) => void;
  /** Answers what the Home box asks Whombat; its bytes come and go through `bytes`. */
  readonly onBoxAsk?: (ask: BoxAskName, input: unknown, bytes: BoxAskBytes) => Promise<BoxAnswerResult>;
}

interface PendingAsk {
  readonly resolve: (result: Extract<LinkFrame, { t: 'answer' }>['result']) => void;
  readonly timer: NodeJS.Timeout;
}

export class HomeBoxLink {
  private readonly whombatIdentity: Identity;
  private readonly homeBoxKey: string;
  private readonly whombatVersion: string;
  private readonly ownApi: HomeApiVersion;
  private readonly clock: () => Date;
  private readonly connectTimeoutMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly resolveAddress?: () => Promise<{ address: string; port: number } | null>;
  private readonly onAddressConfirmed?: (address: string, port: number) => void;
  private readonly onStateChange?: (state: HomeBoxLinkState) => void;
  private readonly onLive?: (api: HomeApiVersion, message: HomeLivePayload) => void;
  private readonly onPeerMismatch?: (err: PeerMismatchError) => void;
  private readonly onBoxAsk?: HomeBoxLinkOptions['onBoxAsk'];

  private address: string;
  private port: number;
  private stopped = false;
  private activeChannel: SecureConnection | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private pongTimer: NodeJS.Timeout | null = null;
  private pingSeq = 0;
  private pendingPing: number | null = null;
  private consecutiveFailures = 0;
  private expectedLiveSeq = 0;
  private readonly pendingAsks = new Map<string, PendingAsk>();
  /** Box asks being answered now, and the incoming chunks of those that carry bytes. */
  private boxAsksNow = 0;
  private readonly incoming = new Map<string, IncomingChunks>();
  private connectWaiters: Array<() => void> = [];

  private linkState: HomeBoxLinkState;

  constructor(options: HomeBoxLinkOptions) {
    this.whombatIdentity = options.pairing.whombatIdentity;
    this.homeBoxKey = options.pairing.record.homeBoxKey;
    this.address = options.pairing.record.address;
    this.port = options.pairing.record.port;
    this.whombatVersion = options.whombatVersion;
    this.ownApi = options.ownApi ?? HOME_API;
    this.clock = options.clock ?? (() => new Date());
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5_000;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
    this.pingIntervalMs = options.pingIntervalMs ?? 20_000;
    this.pongTimeoutMs = options.pongTimeoutMs ?? 10_000;
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1_000;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 30_000;
    this.resolveAddress = options.resolveAddress;
    this.onAddressConfirmed = options.onAddressConfirmed;
    this.onStateChange = options.onStateChange;
    this.onLive = options.onLive;
    this.onPeerMismatch = options.onPeerMismatch;
    this.onBoxAsk = options.onBoxAsk;

    this.linkState = {
      state: 'unreachable',
      since: this.clock().toISOString(),
      version: options.pairing.record.homeBoxVersion,
      api: options.pairing.record.homeBoxApi,
      versionRefusal: null,
    };
  }

  status(): HomeBoxLinkState {
    return this.linkState;
  }

  /** Starts connecting to the pinned Home box and maintaining the link until `stop()` is called. */
  start(): void {
    if (this.stopped) return;
    void this.connectLoop();
  }

  /** Waits up to `timeoutMs` for the link to reach `connected` (used right after pairing). */
  async waitUntilConnected(timeoutMs: number): Promise<boolean> {
    if (this.linkState.state === 'connected') return true;
    if (this.stopped) return false;
    return new Promise((resolve) => {
      let done = false;
      const finish = (connected: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.connectWaiters = this.connectWaiters.filter((w) => w !== onConnected);
        resolve(connected);
      };
      const onConnected = () => finish(true);
      const timer = setTimeout(() => finish(this.linkState.state === 'connected'), timeoutMs);
      timer.unref?.();
      this.connectWaiters.push(onConnected);
    });
  }

  /** Stops reconnecting, rejects in-flight asks, and closes any open link immediately. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearKeepalive();
    this.rejectAllAsks({ code: 'unreachable', since: this.linkState.since });
    for (const w of this.connectWaiters.splice(0)) w();
    const channel = this.activeChannel;
    this.activeChannel = null;
    if (channel) {
      channel.abort(new Error('Home box link stopped'));
    }
  }

  /** Forwards one `ask` frame to the connected Home box and awaits its `answer`. */
  async ask(params: {
    readonly asker: Asker;
    readonly minor: number;
    readonly lang: Lang;
    readonly call: string;
    readonly input: unknown;
    readonly deadlineMs?: number;
    /** Bytes sent with the ask as its chunks (the Home Assistant summary Bring in reads). */
    readonly attached?: { readonly kind: 'home_assistant_summary'; readonly bytes: Uint8Array };
  }): Promise<
    { ok: true; api: HomeApiVersion; output: unknown } | { ok: false; api: HomeApiVersion; error: HomeError }
  > {
    const channel = this.activeChannel;
    const state = this.linkState;
    if (!channel || state.state !== 'connected') {
      if (state.versionRefusal) {
        return {
          ok: false,
          api: this.ownApi,
          error: {
            code: 'unsupported_version',
            homeBox: state.versionRefusal.homeBox,
            whoMustUpdate: state.versionRefusal.whoMustUpdate,
          },
        };
      }
      return {
        ok: false,
        api: this.ownApi,
        error: { code: 'unreachable', since: state.since },
      };
    }

    const id = randomBytes(12).toString('base64url');
    const deadlineMs = Math.min(120_000, Math.max(100, params.deadlineMs ?? 15_000));
    const frame = LinkFrame.parse({
      t: 'ask',
      id,
      asker: params.asker,
      minor: params.minor,
      lang: params.lang,
      call: params.call,
      input: params.input,
      ...(params.attached
        ? {
            attached: {
              kind: params.attached.kind,
              bytes: params.attached.bytes.byteLength,
              sha256: createHash('sha256').update(params.attached.bytes).digest('hex'),
            },
          }
        : {}),
      deadlineMs,
    });
    const encoded = encoder.encode(JSON.stringify(frame));
    if (encoded.byteLength > HOME_LINK_FRAME_MAX_BYTES) {
      return { ok: false, api: this.ownApi, error: { code: 'too_big' } };
    }

    const resultPromise = new Promise<Extract<LinkFrame, { t: 'answer' }>['result']>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingAsks.delete(id);
        resolve({ ok: false, error: { code: 'unreachable', since: this.linkState.since } });
      }, deadlineMs);
      timer.unref?.();
      this.pendingAsks.set(id, { resolve, timer });
    });

    try {
      await channel.send(encoded);
      // The ask's bytes follow it; its answer comes after the last of them.
      if (params.attached) await this.sendChunks(channel, id, oneOf(params.attached.bytes));
    } catch {
      const pending = this.pendingAsks.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingAsks.delete(id);
      }
      return { ok: false, api: this.ownApi, error: { code: 'unreachable', since: this.linkState.since } };
    }

    const result = await resultPromise;
    const answerApi = this.linkState.api ?? this.ownApi;
    if (!result.ok) {
      return { ok: false, api: answerApi, error: result.error };
    }
    const candidate = { ok: true as const, api: answerApi, output: result.output };
    if (homeJsonBytes(candidate) > HOME_MESSAGE_MAX_BYTES) {
      return { ok: false, api: answerApi, error: { code: 'too_big' } };
    }
    return candidate;
  }

  private setState(next: HomeBoxLinkState): void {
    const changed =
      this.linkState.state !== next.state ||
      this.linkState.version !== next.version ||
      this.linkState.api?.major !== next.api?.major ||
      this.linkState.api?.minor !== next.api?.minor;
    this.linkState = next;
    if (next.state === 'connected') {
      for (const w of this.connectWaiters.splice(0)) w();
    }
    if (changed) this.onStateChange?.(next);
  }

  private rejectAllAsks(error: HomeError): void {
    for (const [id, pending] of this.pendingAsks) {
      clearTimeout(pending.timer);
      this.pendingAsks.delete(id);
      pending.resolve({ ok: false, error });
    }
    for (const chunks of this.incoming.values()) chunks.fail(new Error('The link to the Home box closed.'));
    this.incoming.clear();
  }

  /**
   * Sends bytes as chunks of the ask or box ask `id`, in order, each waiting for the channel (its flow control holds a
   * big file back rather than queueing it). Throws when the link closed meanwhile.
   */
  private async sendChunks(
    channel: SecureConnection,
    id: string,
    source: AsyncIterable<Uint8Array>,
  ): Promise<{ bytes: number; sha256: string }> {
    const hash = createHash('sha256');
    let bytes = 0;
    let seq = 0;
    for await (const piece of pieces(source, HOME_LINK_CHUNK_BYTES)) {
      if (this.activeChannel !== channel) throw new Error('The link to the Home box closed.');
      hash.update(piece.bytes);
      bytes += piece.bytes.byteLength;
      await this.sendFrame(channel, {
        t: 'chunk',
        id,
        seq: seq++,
        last: piece.last,
        data: Buffer.from(piece.bytes).toString('base64'),
      });
    }
    return { bytes, sha256: hash.digest('hex') };
  }

  private clearKeepalive(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
    this.pendingPing = null;
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const exp = Math.min(this.consecutiveFailures, 6);
    const delay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** Math.max(0, exp - 1));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectLoop();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async sendFrame(channel: SecureConnection, frame: LinkFrame): Promise<void> {
    const bytes = encoder.encode(JSON.stringify(frame));
    if (bytes.byteLength > HOME_LINK_FRAME_MAX_BYTES) {
      throw new Error(`Link frame exceeds ${HOME_LINK_FRAME_MAX_BYTES} bytes`);
    }
    await channel.send(bytes);
  }

  private async connectLoop(): Promise<void> {
    if (this.stopped || this.activeChannel) return;

    let tryAddress = this.address;
    let tryPort = this.port;
    if (this.consecutiveFailures >= 2 && this.resolveAddress) {
      try {
        const refreshed = await this.resolveAddress();
        if (refreshed) {
          tryAddress = refreshed.address;
          tryPort = refreshed.port;
        }
      } catch {
        // ignore address lookup failures and keep trying stored address
      }
    }
    if (this.stopped) return;

    let channel: SecureConnection;
    try {
      const socket = await connectTcpSocket(tryAddress, tryPort, this.connectTimeoutMs);
      channel = await openInitiator({
        stream: socketByteStream(socket),
        identity: this.whombatIdentity,
        expectedAppliancePeerId: this.homeBoxKey,
        prologue: HOME_LINK_PROLOGUE,
        limits: {
          handshakeTimeoutMs: this.handshakeTimeoutMs,
          maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES,
        },
        crypto: nodeNoiseCrypto,
      });
    } catch (err) {
      if (err instanceof PeerMismatchError) {
        this.onPeerMismatch?.(err);
      }
      this.consecutiveFailures += 1;
      this.scheduleReconnect();
      return;
    }

    if (this.stopped) {
      channel.abort(new Error('Home box link stopped'));
      return;
    }

    // Defense in depth: verify the authenticated peer id matches our pinned Home box key.
    if (channel.remotePeerId !== this.homeBoxKey) {
      channel.abort(new PeerMismatchError('Home box peer id does not match pinned key'));
      this.consecutiveFailures += 1;
      this.scheduleReconnect();
      return;
    }

    this.activeChannel = channel;
    try {
      await this.sendFrame(
        channel,
        LinkFrame.parse({
          t: 'hello',
          api: this.ownApi,
          whombat: { version: this.whombatVersion },
        }),
      );

      let timer: NodeJS.Timeout | undefined;
      const firstRaw = await Promise.race([
        channel.receive(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Link welcome timed out')), this.handshakeTimeoutMs);
          timer.unref?.();
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      if (firstRaw === null) throw new Error('Link closed before welcome');
      const first = LinkFrame.parse(JSON.parse(decoder.decode(firstRaw)));
      if (first.t === 'refused') {
        this.setState({
          state: 'unreachable',
          since: this.clock().toISOString(),
          version: this.linkState.version,
          api: first.api,
          versionRefusal: { homeBox: first.api, whoMustUpdate: first.whoMustUpdate },
        });
        await channel.close().catch(() => {});
        this.consecutiveFailures += 1;
        this.scheduleReconnect();
        return;
      }
      if (first.t !== 'welcome') {
        throw new Error(`Expected welcome frame, got ${first.t}`);
      }

      const agreement = homeApiAgreement(this.ownApi, first.api);
      if (!agreement.ok) {
        this.setState({
          state: 'unreachable',
          since: this.clock().toISOString(),
          version: first.homeBox.version,
          api: first.api,
          versionRefusal: { homeBox: first.api, whoMustUpdate: agreement.whoMustUpdate },
        });
        await channel.close().catch(() => {});
        this.consecutiveFailures += 1;
        this.scheduleReconnect();
        return;
      }

      if (tryAddress !== this.address || tryPort !== this.port) {
        this.address = tryAddress;
        this.port = tryPort;
        this.onAddressConfirmed?.(tryAddress, tryPort);
      }

      this.consecutiveFailures = 0;
      this.expectedLiveSeq = 0;
      this.setState({
        state: 'connected',
        since: this.clock().toISOString(),
        version: first.homeBox.version,
        api: first.api,
        versionRefusal: null,
      });

      this.startKeepalive(channel);

      while (!this.stopped) {
        const raw = await channel.receive();
        if (raw === null) break;
        if (raw.byteLength > HOME_LINK_FRAME_MAX_BYTES) {
          throw new Error('Incoming link frame too large');
        }
        const parsed = LinkFrame.safeParse(JSON.parse(decoder.decode(raw)));
        if (!parsed.success) {
          throw new Error('Invalid link frame');
        }
        await this.handleFrame(channel, parsed.data);
      }
    } catch {
      channel.abort(new Error('Home box link interrupted'));
    } finally {
      this.clearKeepalive();
      if (this.activeChannel === channel) {
        this.activeChannel = null;
      }
      if (!this.stopped) {
        const since = this.clock().toISOString();
        this.rejectAllAsks({ code: 'unreachable', since });
        if (this.linkState.state === 'connected') {
          this.setState({
            state: 'unreachable',
            since,
            version: this.linkState.version,
            api: this.linkState.api,
            versionRefusal: this.linkState.versionRefusal,
          });
        }
        this.consecutiveFailures += 1;
        this.scheduleReconnect();
      }
    }
  }

  private startKeepalive(channel: SecureConnection): void {
    this.clearKeepalive();
    if (this.pingIntervalMs <= 0) return;
    this.pingTimer = setInterval(() => {
      if (this.stopped || this.activeChannel !== channel) return;
      if (this.pendingPing !== null) return;
      this.pingSeq = (this.pingSeq + 1) & 0xffff_ffff;
      const n = this.pingSeq;
      this.pendingPing = n;
      this.pongTimer = setTimeout(() => {
        if (this.pendingPing === n && this.activeChannel === channel) {
          channel.abort(new Error('Home box link ping timed out'));
        }
      }, this.pongTimeoutMs);
      this.pongTimer.unref?.();
      void this.sendFrame(channel, { t: 'ping', n }).catch(() => {
        channel.abort(new Error('Failed to send ping'));
      });
    }, this.pingIntervalMs);
    this.pingTimer.unref?.();
  }

  private async handleFrame(channel: SecureConnection, frame: LinkFrame): Promise<void> {
    switch (frame.t) {
      case 'ping':
        await this.sendFrame(channel, { t: 'pong', n: frame.n });
        return;
      case 'pong':
        if (this.pendingPing === frame.n) {
          this.pendingPing = null;
          if (this.pongTimer) {
            clearTimeout(this.pongTimer);
            this.pongTimer = null;
          }
        }
        return;
      case 'answer': {
        const pending = this.pendingAsks.get(frame.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingAsks.delete(frame.id);
          pending.resolve(frame.result);
        }
        return;
      }
      case 'live': {
        const api = this.linkState.api ?? this.ownApi;
        if (frame.seq > this.expectedLiveSeq) {
          // Dropped sequence numbers: ask apps to refetch rooms, devices and settings.
          this.onLive?.(api, { kind: 'changed', what: ['rooms', 'devices', 'settings'] });
        }
        this.expectedLiveSeq = Math.max(this.expectedLiveSeq, frame.seq + 1);
        const eventCandidate = { type: 'homeBox.message', api, message: frame.message };
        if (homeJsonBytes(eventCandidate) <= HOME_MESSAGE_MAX_BYTES) {
          this.onLive?.(api, frame.message);
        }
        return;
      }
      case 'box_ask':
        // Answered beside the link's reading: a backup's chunks come after its ask and are read meanwhile.
        this.startBoxAsk(channel, frame);
        return;
      case 'chunk':
        // Chunks of an ask Whombat isn't reading (done, refused or unknown) are let go.
        await this.incoming.get(frame.id)?.push(frame);
        return;
      default:
        throw new Error(`Unexpected frame type ${frame.t} on open link`);
    }
  }

  private startBoxAsk(channel: SecureConnection, frame: Extract<LinkFrame, { t: 'box_ask' }>): void {
    const carries = ASKS_WITH_BYTES.has(frame.ask);
    const answer = (result: BoxAnswerResult) =>
      this.activeChannel === channel
        ? this.sendFrame(channel, { t: 'box_answer', id: frame.id, result }).catch(() => {})
        : Promise.resolve();
    if (this.boxAsksNow >= BOX_ASKS_AT_ONCE || this.incoming.has(frame.id)) {
      void answer({ ok: false, error: { code: 'busy' } });
      return;
    }
    // Made before the next frame is read, so the ask's first chunk finds it.
    const chunks = carries ? new IncomingChunks() : null;
    if (chunks) this.incoming.set(frame.id, chunks);
    this.boxAsksNow += 1;
    const bytes: BoxAskBytes = {
      incoming: chunks,
      send: (source) => this.sendChunks(channel, frame.id, source),
    };
    void (async () => {
      let result: BoxAnswerResult;
      try {
        result = await this.answerBoxAsk(frame.ask, frame.input, bytes);
      } catch {
        result = { ok: false, error: { code: 'offline' } };
      } finally {
        this.boxAsksNow -= 1;
        if (chunks) {
          chunks.drop();
          if (this.incoming.get(frame.id) === chunks) this.incoming.delete(frame.id);
        }
      }
      await answer(result);
    })();
  }

  private async answerBoxAsk(ask: BoxAskName, input: unknown, bytes: BoxAskBytes): Promise<BoxAnswerResult> {
    if (this.onBoxAsk) return this.onBoxAsk(ask, input, bytes);
    if (ask === 'time') {
      return { ok: true, output: { now: this.clock().toISOString() } };
    }
    if (ask.startsWith('backup.')) {
      return { ok: false, error: { code: 'no_backup_place' } };
    }
    return { ok: false, error: { code: 'offline' } };
  }
}

async function* oneOf(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}
