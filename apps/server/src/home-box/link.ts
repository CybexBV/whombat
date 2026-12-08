/**
 * Persistent encrypted Home API 2 link from Whombat to one linked Home box (docs/decisions/home.md).
 *
 * Uses `@whombat/secure-channel`'s Noise XX initiator with Whombat's own content key (`whombatIdentity`), prologue
 * `whombat-home-link/1`, and pins the Home box's Ed25519 PeerId (`expectedAppliancePeerId`) inside the handshake so
 * a box with any other key is rejected before a single frame is sent or read.
 *
 * Carries:
 * - Sealed app sessions (`sealed_open`, `sealed`, `sealed_close`) unread between the opening app session and Home box.
 * - `ask` / `answer` only for Whombat's own screens (`screens` job) and assistant (`agents` job).
 * - `box_ask` / `box_answer` (`time`, `notify`, `backup.*` with `backups` job, `update.*` with `updates` job).
 * - `jobs` (job updates from the owner) and `unlinked` (removal from either side).
 * - `live` frames only for internal screen/agent invalidation (never published to any realtime topic).
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  BOX_ASKS,
  type BoxAskName,
  boxAskAllowed,
  HOME_API,
  HOME_LINK_CHUNK_BYTES,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_LINK_PROLOGUE,
  HOME_MESSAGE_MAX_BYTES,
  type HomeApiVersion,
  type HomeError,
  type HomeLinkReach,
  type HomeLiveCarried,
  type HomeRole,
  homeApiAgreement,
  homeJsonBytes,
  homeRelayPreface,
  type Lang,
  type LinkAsker,
  LinkFrame,
  type LinkJob,
  type LinkRefused,
  type PeerIdString,
  type PersonId,
  type TunnelClosedWhy,
  type TunnelId,
  type Version,
  type WayInId,
  type WhoMustUpdate,
} from '@whombat/home-api/v2';
import {
  type ByteStream,
  type Identity,
  openInitiator,
  PeerMismatchError,
  type SecureConnection,
} from '@whombat/secure-channel';
import { nodeNoiseCrypto } from '@whombat/secure-channel/node';
import type { z } from 'zod';
import { connectTcpSocket, socketByteStream } from './socket-stream';

export type HomeLivePayload = z.infer<typeof HomeLiveCarried>;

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

class IncomingChunks implements AsyncIterable<Uint8Array> {
  private readonly queue: Uint8Array[] = [];
  private nextSeq = 0;
  private ended = false;
  private failure: Error | null = null;
  private dropped = false;
  private wakeReader: (() => void) | null = null;
  private wakeWriter: (() => void) | null = null;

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

export interface LinkWelcomeInfo {
  readonly version: Version;
  readonly api: HomeApiVersion;
  readonly name: string;
  readonly you: { readonly person: PersonId; readonly name: string; readonly role: HomeRole };
  readonly way: WayInId;
  readonly jobs: readonly LinkJob[];
  readonly since: string;
}

export type InitialLinkOutcome =
  | { readonly kind: 'welcome'; readonly info: LinkWelcomeInfo }
  | { readonly kind: 'refused'; readonly refused: LinkRefused }
  | { readonly kind: 'unreachable'; readonly since: string };

export interface HomeBoxLinkState {
  readonly state: 'connected' | 'unreachable';
  readonly since: string;
  readonly version: Version | null;
  readonly api: HomeApiVersion | null;
  readonly jobs: readonly LinkJob[];
  readonly versionRefusal: {
    readonly homeBox: HomeApiVersion;
    readonly whoMustUpdate: WhoMustUpdate;
  } | null;
}

export interface HomeBoxLinkOptions {
  readonly box: PeerIdString;
  readonly reach: HomeLinkReach;
  readonly whombatIdentity: Identity;
  readonly whombatVersion: string;
  readonly ownApi?: HomeApiVersion;
  readonly initialVersion?: Version | null;
  readonly initialApi?: HomeApiVersion | null;
  readonly initialJobs?: readonly LinkJob[];
  readonly initialSeen?: string | null;
  /** Non-null while this link is waiting for the Home box owner's approval; stops retrying once passed. */
  readonly waitingUntil?: string | null;
  readonly clock?: () => Date;
  readonly connectTimeoutMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly pingIntervalMs?: number;
  readonly pongTimeoutMs?: number;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  /** Optional hook to open a byte stream to a Home box via its own Link (own-address door or relay). */
  readonly connectOwnLink?: (
    box: PeerIdString,
    reach: Extract<HomeLinkReach, { route: 'own_link' }>,
  ) => Promise<ByteStream>;
  /** Optional hook to look up an updated LAN address when reconnects keep failing (key pin still rules). */
  readonly resolveAddress?: () => Promise<{ address: string; port: number } | null>;
  readonly onAddressConfirmed?: (address: string, port: number) => void;
  readonly onWelcome?: (info: LinkWelcomeInfo) => void;
  readonly onRefused?: (refused: LinkRefused) => void;
  readonly onWaitingExpired?: () => void;
  readonly onJobsChange?: (jobs: readonly LinkJob[]) => void;
  readonly onUnlinked?: (why: 'removed' | 'left') => void;
  readonly onStateChange?: (state: HomeBoxLinkState) => void;
  readonly onDisconnect?: () => void;
  readonly onLive?: (api: HomeApiVersion, message: HomeLivePayload) => void;
  readonly onPeerMismatch?: (err: PeerMismatchError) => void;
  readonly onBoxAsk?: (ask: BoxAskName, input: unknown, bytes: BoxAskBytes) => Promise<BoxAnswerResult>;
  readonly onSealedData?: (tunnel: TunnelId, seq: number, data: string) => void;
  readonly onSealedClose?: (tunnel: TunnelId, why: TunnelClosedWhy) => void;
}

interface PendingAsk {
  readonly resolve: (result: Extract<LinkFrame, { t: 'answer' }>['result']) => void;
  readonly timer: NodeJS.Timeout;
}

export class HomeBoxLink {
  readonly box: PeerIdString;
  private readonly whombatIdentity: Identity;
  private readonly whombatVersion: string;
  private readonly ownApi: HomeApiVersion;
  private readonly clock: () => Date;
  private readonly connectTimeoutMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly connectOwnLink?: (
    box: PeerIdString,
    reach: Extract<HomeLinkReach, { route: 'own_link' }>,
  ) => Promise<ByteStream>;
  private readonly resolveAddress?: () => Promise<{ address: string; port: number } | null>;
  private readonly onAddressConfirmed?: (address: string, port: number) => void;
  private readonly onWelcome?: (info: LinkWelcomeInfo) => void;
  private readonly onRefused?: (refused: LinkRefused) => void;
  private readonly onWaitingExpired?: () => void;
  private readonly onJobsChange?: (jobs: readonly LinkJob[]) => void;
  private readonly onUnlinked?: (why: 'removed' | 'left') => void;
  private readonly onStateChange?: (state: HomeBoxLinkState) => void;
  private readonly onDisconnect?: () => void;
  private readonly onLive?: (api: HomeApiVersion, message: HomeLivePayload) => void;
  private readonly onPeerMismatch?: (err: PeerMismatchError) => void;
  private readonly onBoxAsk?: HomeBoxLinkOptions['onBoxAsk'];
  private readonly onSealedData?: HomeBoxLinkOptions['onSealedData'];
  private readonly onSealedClose?: HomeBoxLinkOptions['onSealedClose'];

  private reach: HomeLinkReach;
  private waitingUntilMs: number | null;
  private stopped = false;
  private activeChannel: SecureConnection | null = null;
  private sendChain: Promise<void> = Promise.resolve();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private pongTimer: NodeJS.Timeout | null = null;
  private pingSeq = 0;
  private pendingPing: number | null = null;
  private consecutiveFailures = 0;
  private expectedLiveSeq = 0;
  private readonly pendingAsks = new Map<string, PendingAsk>();
  private boxAsksNow = 0;
  private readonly incoming = new Map<string, IncomingChunks>();
  private firstOutcome: InitialLinkOutcome | null = null;
  private firstWaiters: Array<(outcome: InitialLinkOutcome) => void> = [];
  private connectWaiters: Array<() => void> = [];
  private currentJobs: readonly LinkJob[];
  private linkState: HomeBoxLinkState;

  constructor(options: HomeBoxLinkOptions) {
    this.box = options.box;
    this.reach = options.reach;
    this.whombatIdentity = options.whombatIdentity;
    this.whombatVersion = options.whombatVersion;
    this.ownApi = options.ownApi ?? HOME_API;
    this.clock = options.clock ?? (() => new Date());
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5_000;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
    this.pingIntervalMs = options.pingIntervalMs ?? 20_000;
    this.pongTimeoutMs = options.pongTimeoutMs ?? 10_000;
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1_000;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 30_000;
    this.connectOwnLink = options.connectOwnLink;
    this.resolveAddress = options.resolveAddress;
    this.onAddressConfirmed = options.onAddressConfirmed;
    this.onWelcome = options.onWelcome;
    this.onRefused = options.onRefused;
    this.onWaitingExpired = options.onWaitingExpired;
    this.onJobsChange = options.onJobsChange;
    this.onUnlinked = options.onUnlinked;
    this.onStateChange = options.onStateChange;
    this.onDisconnect = options.onDisconnect;
    this.onLive = options.onLive;
    this.onPeerMismatch = options.onPeerMismatch;
    this.onBoxAsk = options.onBoxAsk;
    this.onSealedData = options.onSealedData;
    this.onSealedClose = options.onSealedClose;
    this.waitingUntilMs = options.waitingUntil ? Date.parse(options.waitingUntil) : null;
    this.currentJobs = [...(options.initialJobs ?? [])];

    this.linkState = {
      state: 'unreachable',
      since: options.initialSeen ?? this.clock().toISOString(),
      version: options.initialVersion ?? null,
      api: options.initialApi ?? null,
      jobs: this.currentJobs,
      versionRefusal: null,
    };
  }

  status(): HomeBoxLinkState {
    return this.linkState;
  }

  jobs(): readonly LinkJob[] {
    return this.currentJobs;
  }

  isConnected(): boolean {
    return this.activeChannel !== null && this.linkState.state === 'connected';
  }

  /** Starts connecting to the pinned Home box and maintaining the link until `stop()` is called. */
  start(): void {
    if (this.stopped) return;
    void this.connectLoop();
  }

  /** Resolves once the first handshake attempt yields `welcome`, `refused`, or `unreachable`. */
  async waitForFirstOutcome(timeoutMs: number): Promise<InitialLinkOutcome> {
    if (this.firstOutcome) return this.firstOutcome;
    if (this.stopped) return { kind: 'unreachable', since: this.linkState.since };
    return new Promise((resolve) => {
      let done = false;
      const finish = (outcome: InitialLinkOutcome) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.firstWaiters = this.firstWaiters.filter((w) => w !== onOutcome);
        resolve(outcome);
      };
      const onOutcome = (o: InitialLinkOutcome) => finish(o);
      const timer = setTimeout(
        () => finish(this.firstOutcome ?? { kind: 'unreachable', since: this.clock().toISOString() }),
        timeoutMs,
      );
      timer.unref?.();
      this.firstWaiters.push(onOutcome);
    });
  }

  /** Waits up to `timeoutMs` for the link to reach `connected`. */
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

  /** Sends `{ t: 'unlinked', why: 'left' }` on an open link (best-effort) and then stops the link. */
  async sendUnlinkedAndStop(timeoutMs = 2_000): Promise<void> {
    const channel = this.activeChannel;
    if (channel && this.linkState.state === 'connected') {
      await Promise.race([
        this.sendFrame(channel, { t: 'unlinked', why: 'left' }).catch(() => {}),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, timeoutMs);
          t.unref?.();
        }),
      ]);
    }
    await this.stop();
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
    this.resolveFirst({ kind: 'unreachable', since: this.linkState.since });
    for (const w of this.connectWaiters.splice(0)) w();
    const channel = this.activeChannel;
    this.activeChannel = null;
    if (channel) {
      channel.abort(new Error('Home box link stopped'));
    }
  }

  /** Sends `{ t: 'sealed_open', tunnel }` over the open link. */
  async openSealedTunnel(tunnel: TunnelId): Promise<void> {
    const channel = this.activeChannel;
    if (!channel || this.linkState.state !== 'connected') {
      throw new Error('Home box link is not connected');
    }
    await this.sendFrame(channel, { t: 'sealed_open', tunnel });
  }

  /** Sends one sealed piece (`sealed`) over the open link, unread. */
  async sendSealedData(tunnel: TunnelId, seq: number, data: string): Promise<void> {
    const channel = this.activeChannel;
    if (!channel || this.linkState.state !== 'connected') {
      throw new Error('Home box link is not connected');
    }
    await this.sendFrame(channel, { t: 'sealed', tunnel, seq, data });
  }

  /** Sends `{ t: 'sealed_close', tunnel, why }` over the open link (best-effort). */
  closeSealedTunnel(tunnel: TunnelId, why: TunnelClosedWhy): void {
    const channel = this.activeChannel;
    if (!channel || this.linkState.state !== 'connected') return;
    void this.sendFrame(channel, { t: 'sealed_close', tunnel, why }).catch(() => {});
  }

  /** Forwards one `ask` frame (only for `screen` or `agent` jobs) to the connected Home box and awaits its `answer`. */
  async ask(params: {
    readonly asker: LinkAsker;
    readonly minor: number;
    readonly lang: Lang;
    readonly call: string;
    readonly input: unknown;
    readonly deadlineMs?: number;
  }): Promise<
    { ok: true; api: HomeApiVersion; output: unknown } | { ok: false; api: HomeApiVersion; error: HomeError }
  > {
    const requiredJob: LinkJob = params.asker.who === 'screen' ? 'screens' : 'agents';
    if (!this.currentJobs.includes(requiredJob)) {
      return { ok: false, api: this.ownApi, error: { code: 'job_off', job: requiredJob } };
    }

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
      await this.sendRaw(channel, encoded);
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

  private resolveFirst(outcome: InitialLinkOutcome): void {
    if (this.firstOutcome) return;
    this.firstOutcome = outcome;
    for (const w of this.firstWaiters.splice(0)) w(outcome);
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
    if (this.waitingUntilMs !== null && this.clock().getTime() >= this.waitingUntilMs) {
      this.stopped = true;
      this.onWaitingExpired?.();
      return;
    }
    const exp = Math.min(this.consecutiveFailures, 6);
    let delay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** Math.max(0, exp - 1));
    if (this.waitingUntilMs !== null) {
      const remaining = Math.max(10, this.waitingUntilMs - this.clock().getTime());
      delay = Math.min(delay, remaining);
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectLoop();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private sendRaw(channel: SecureConnection, bytes: Uint8Array): Promise<void> {
    if (bytes.byteLength > HOME_LINK_FRAME_MAX_BYTES) {
      return Promise.reject(new Error(`Link frame exceeds ${HOME_LINK_FRAME_MAX_BYTES} bytes`));
    }
    const next = this.sendChain.then(async () => {
      if (this.activeChannel !== channel) throw new Error('Home box link closed');
      await channel.send(bytes);
    });
    this.sendChain = next.catch(() => {});
    return next;
  }

  private sendFrame(channel: SecureConnection, frame: LinkFrame): Promise<void> {
    return this.sendRaw(channel, encoder.encode(JSON.stringify(frame)));
  }

  private async openStream(): Promise<{ stream: ByteStream; address?: string; port?: number }> {
    if (this.reach.route === 'own_link') {
      if (!this.connectOwnLink) {
        throw new Error('Own Link connector is not configured');
      }
      const stream = await this.connectOwnLink(this.box, this.reach);
      await stream.write(encoder.encode(homeRelayPreface('link')));
      return { stream };
    }
    let tryAddress = this.reach.address;
    let tryPort = this.reach.port;
    if (this.consecutiveFailures >= 2 && this.resolveAddress) {
      try {
        const refreshed = await this.resolveAddress();
        if (refreshed) {
          tryAddress = refreshed.address;
          tryPort = refreshed.port;
        }
      } catch {
        // Keep trying the last known address.
      }
    }
    const socket = await connectTcpSocket(tryAddress, tryPort, this.connectTimeoutMs);
    return { stream: socketByteStream(socket), address: tryAddress, port: tryPort };
  }

  private async connectLoop(): Promise<void> {
    if (this.stopped || this.activeChannel) return;
    if (this.waitingUntilMs !== null && this.clock().getTime() >= this.waitingUntilMs) {
      this.stopped = true;
      this.onWaitingExpired?.();
      return;
    }

    let channel: SecureConnection;
    let triedAddress: string | undefined;
    let triedPort: number | undefined;
    try {
      const opened = await this.openStream();
      triedAddress = opened.address;
      triedPort = opened.port;
      channel = await openInitiator({
        stream: opened.stream,
        identity: this.whombatIdentity,
        expectedAppliancePeerId: this.box,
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
      this.resolveFirst({ kind: 'unreachable', since: this.clock().toISOString() });
      this.consecutiveFailures += 1;
      this.scheduleReconnect();
      return;
    }

    if (this.stopped) {
      channel.abort(new Error('Home box link stopped'));
      return;
    }

    if (channel.remotePeerId !== this.box) {
      channel.abort(new PeerMismatchError('Home box peer id does not match pinned key'));
      this.resolveFirst({ kind: 'unreachable', since: this.clock().toISOString() });
      this.consecutiveFailures += 1;
      this.scheduleReconnect();
      return;
    }

    this.activeChannel = channel;
    this.sendChain = Promise.resolve();
    let terminalUnlink = false;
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
        this.resolveFirst({ kind: 'refused', refused: first });
        await channel.close().catch(() => {});
        if (first.reason === 'unsupported_version') {
          this.setState({
            state: 'unreachable',
            since: this.clock().toISOString(),
            version: this.linkState.version,
            api: first.api,
            jobs: this.currentJobs,
            versionRefusal: { homeBox: first.api, whoMustUpdate: first.whoMustUpdate },
          });
          this.onRefused?.(first);
          this.consecutiveFailures += 1;
          this.scheduleReconnect();
          return;
        }
        if (first.reason === 'waiting_approval') {
          this.waitingUntilMs = Date.parse(first.until);
          this.onRefused?.(first);
          this.consecutiveFailures += 1;
          this.scheduleReconnect();
          return;
        }
        // `not_linked` or `removed`: permanent removal; stop reconnecting and let the service delete the link file.
        terminalUnlink = true;
        this.stopped = true;
        this.onRefused?.(first);
        return;
      }
      if (first.t !== 'welcome') {
        throw new Error(`Expected welcome frame, got ${first.t}`);
      }

      const agreement = homeApiAgreement(this.ownApi, first.api);
      if (!agreement.ok) {
        const versionRefused: LinkRefused = {
          t: 'refused',
          reason: 'unsupported_version',
          api: first.api,
          whoMustUpdate: agreement.whoMustUpdate,
        };
        this.resolveFirst({ kind: 'refused', refused: versionRefused });
        this.setState({
          state: 'unreachable',
          since: this.clock().toISOString(),
          version: first.homeBox.version,
          api: first.api,
          jobs: this.currentJobs,
          versionRefusal: { homeBox: first.api, whoMustUpdate: agreement.whoMustUpdate },
        });
        await channel.close().catch(() => {});
        this.onRefused?.(versionRefused);
        this.consecutiveFailures += 1;
        this.scheduleReconnect();
        return;
      }

      if (
        this.reach.route === 'home_network' &&
        triedAddress !== undefined &&
        triedPort !== undefined &&
        (triedAddress !== this.reach.address || triedPort !== this.reach.port)
      ) {
        this.reach = { ...this.reach, address: triedAddress, port: triedPort };
        this.onAddressConfirmed?.(triedAddress, triedPort);
      }

      this.waitingUntilMs = null;
      this.consecutiveFailures = 0;
      this.expectedLiveSeq = 0;
      this.currentJobs = [...first.link.jobs];
      const since = this.clock().toISOString();
      const welcomeInfo: LinkWelcomeInfo = {
        version: first.homeBox.version,
        api: first.api,
        name: first.homeBox.name,
        you: { person: first.link.person, name: first.link.name, role: first.link.role },
        way: first.link.way,
        jobs: this.currentJobs,
        since,
      };
      this.setState({
        state: 'connected',
        since,
        version: first.homeBox.version,
        api: first.api,
        jobs: this.currentJobs,
        versionRefusal: null,
      });
      this.onWelcome?.(welcomeInfo);
      this.resolveFirst({ kind: 'welcome', info: welcomeInfo });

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
        const keepOpen = await this.handleFrame(channel, parsed.data);
        if (!keepOpen) {
          terminalUnlink = true;
          break;
        }
      }
    } catch {
      this.resolveFirst({ kind: 'unreachable', since: this.clock().toISOString() });
      channel.abort(new Error('Home box link interrupted'));
    } finally {
      this.clearKeepalive();
      if (this.activeChannel === channel) {
        this.activeChannel = null;
      }
      if (!terminalUnlink && !this.stopped) {
        const since = this.clock().toISOString();
        this.rejectAllAsks({ code: 'unreachable', since });
        if (this.linkState.state === 'connected') {
          this.onDisconnect?.();
          this.setState({
            state: 'unreachable',
            since,
            version: this.linkState.version,
            api: this.linkState.api,
            jobs: this.currentJobs,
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

  /** Returns `false` when the link received `unlinked` and should stop permanently. */
  private async handleFrame(channel: SecureConnection, frame: LinkFrame): Promise<boolean> {
    switch (frame.t) {
      case 'ping':
        await this.sendFrame(channel, { t: 'pong', n: frame.n });
        return true;
      case 'pong':
        if (this.pendingPing === frame.n) {
          this.pendingPing = null;
          if (this.pongTimer) {
            clearTimeout(this.pongTimer);
            this.pongTimer = null;
          }
        }
        return true;
      case 'answer': {
        const pending = this.pendingAsks.get(frame.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingAsks.delete(frame.id);
          pending.resolve(frame.result);
        }
        return true;
      }
      case 'live': {
        const api = this.linkState.api ?? this.ownApi;
        if (frame.seq > this.expectedLiveSeq) {
          this.onLive?.(api, { kind: 'changed', what: ['rooms', 'devices', 'settings'] });
        }
        this.expectedLiveSeq = Math.max(this.expectedLiveSeq, frame.seq + 1);
        this.onLive?.(api, frame.message);
        return true;
      }
      case 'box_ask':
        this.startBoxAsk(channel, frame);
        return true;
      case 'chunk':
        await this.incoming.get(frame.id)?.push(frame);
        return true;
      case 'jobs':
        this.currentJobs = [...frame.jobs];
        this.linkState = { ...this.linkState, jobs: this.currentJobs };
        this.onJobsChange?.(this.currentJobs);
        return true;
      case 'unlinked':
        this.stopped = true;
        this.rejectAllAsks({ code: 'not_linked' });
        await channel.close().catch(() => {});
        this.onUnlinked?.(frame.why);
        return false;
      case 'sealed':
        this.onSealedData?.(frame.tunnel, frame.seq, frame.data);
        return true;
      case 'sealed_close':
        this.onSealedClose?.(frame.tunnel, frame.why);
        return true;
      default:
        throw new Error(`Unexpected frame type ${frame.t} on open link`);
    }
  }

  private startBoxAsk(channel: SecureConnection, frame: Extract<LinkFrame, { t: 'box_ask' }>): void {
    const answer = (result: BoxAnswerResult) =>
      this.activeChannel === channel
        ? this.sendFrame(channel, { t: 'box_answer', id: frame.id, result }).catch(() => {})
        : Promise.resolve();

    // Enforce the owner's allowed jobs before running any ask.
    if (!boxAskAllowed(frame.ask, this.currentJobs)) {
      void answer({ ok: false, error: { code: 'job_off' } });
      return;
    }

    // Validate the Home box's input against the contract before accepting chunks or running the ask.
    const parsedInput = BOX_ASKS[frame.ask].input.safeParse(frame.input ?? {});
    if (!parsedInput.success) {
      void answer({ ok: false, error: { code: 'invalid_input' } });
      return;
    }

    const carries = ASKS_WITH_BYTES.has(frame.ask);
    if (this.boxAsksNow >= BOX_ASKS_AT_ONCE || this.incoming.has(frame.id)) {
      void answer({ ok: false, error: { code: 'busy' } });
      return;
    }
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
        result = await this.answerBoxAsk(frame.ask, parsedInput.data, bytes);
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
    if (ask === 'notify') {
      return { ok: true, output: { told: false } };
    }
    if (ask.startsWith('backup.')) {
      return { ok: false, error: { code: 'no_backup_place' } };
    }
    return { ok: false, error: { code: 'offline' } };
  }
}
