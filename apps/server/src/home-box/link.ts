/**
 * Persistent encrypted link from Whombat to its paired Home box on the local network
 * (docs/decisions/home.md).
 *
 * Uses `@whombat/secure-channel`'s Noise XX initiator with prologue `whombat-home-link/1` and
 * pins the Home box's Ed25519 PeerId (`expectedAppliancePeerId`) inside the handshake so a box
 * with any other key is rejected before a single frame is sent or read.
 */
import { randomBytes } from 'node:crypto';
import {
  type Asker,
  type BoxAskName,
  HOME_API,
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
  readonly onBoxAsk?: (
    ask: BoxAskName,
    input: unknown,
  ) => Promise<Extract<LinkFrame, { t: 'box_answer' }>['result']>;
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
      case 'box_ask': {
        const result = await this.answerBoxAsk(frame.ask, frame.input);
        await this.sendFrame(channel, { t: 'box_answer', id: frame.id, result });
        return;
      }
      case 'chunk':
        // Ignored until backup/update streaming asks are enabled in a later step.
        return;
      default:
        throw new Error(`Unexpected frame type ${frame.t} on open link`);
    }
  }

  private async answerBoxAsk(
    ask: BoxAskName,
    input: unknown,
  ): Promise<Extract<LinkFrame, { t: 'box_answer' }>['result']> {
    if (this.onBoxAsk) return this.onBoxAsk(ask, input);
    if (ask === 'time') {
      return { ok: true, output: { now: this.clock().toISOString() } };
    }
    if (ask.startsWith('backup.')) {
      return { ok: false, error: { code: 'no_backup_place' } };
    }
    return { ok: false, error: { code: 'offline' } };
  }
}
