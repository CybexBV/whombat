// UDP client and multicast discovery/listener for Coulisse Motion Blinds gateways.
// Serializes unicast requests per gateway so the bridge's small UDP/RF buffer is never overwhelmed, uses strictly
// increasing msgIDs, retries only read-only commands on UDP timeout, and never resends control commands by itself.
import type { IntegrationContext } from '../integration.js';
import {
  formatMsgId,
  type GetDeviceListAck,
  gatewayDisplayName,
  gatewayModelName,
  MOTIONBLINDS_COMMAND_PORT,
  MOTIONBLINDS_MULTICAST_GROUP,
  type MotionIncomingMessage,
  normalizeMac,
  parseMotionMessage,
  type ReadDeviceAck,
  type WriteDeviceAck,
  type WriteDeviceData,
} from './protocol.js';
import type { UdpPacket, UdpSocketHandle, UdpTransport } from './transport.js';

export const DEFAULT_REQUEST_TIMEOUT_MS = 2500;
export const DEFAULT_READ_RETRY_DELAY_MS = 250;
export const DEFAULT_DISCOVERY_WAIT_MS = 2000;
export const DEFAULT_DISCOVERY_REPEAT_MS = 600;

export class MotionTimeoutError extends Error {
  constructor(msgType: string) {
    super(`Motion Blinds gateway did not answer ${msgType}`);
    this.name = 'MotionTimeoutError';
  }
}

export class MotionSendError extends Error {
  override readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'MotionSendError';
    this.cause = cause;
  }
}

export class MotionAbortError extends Error {
  constructor() {
    super('Motion Blinds request aborted');
    this.name = 'MotionAbortError';
  }
}

/** Monotonic 17-digit UTC timestamp msgID generator so rapid back-to-back packets never reuse an id. */
export class MsgIdClock {
  private last = 0n;

  next(nowMs: number): string {
    const candidate = BigInt(formatMsgId(nowMs));
    this.last = candidate > this.last ? candidate : this.last + 1n;
    return this.last.toString();
  }
}

export interface DiscoveredGateway {
  mac: string;
  deviceType: string;
  host: string;
  port: number;
  name: string;
  model: string;
  token: string;
}

/**
 * Discovers Motion Blinds gateways on the home network by sending multicast `GetDeviceList` to 238.0.0.18:32100.
 * Deduplicates answers by normalized gateway MAC and always closes its socket on completion or `ctx.signal` abort.
 */
export async function discoverMotionGateways(
  ctx: IntegrationContext,
  transport: UdpTransport,
  opts: { waitMs?: number; repeatMs?: number } = {},
): Promise<DiscoveredGateway[]> {
  if (ctx.signal.aborted) return [];
  const waitMs = opts.waitMs ?? DEFAULT_DISCOVERY_WAIT_MS;
  const repeatMs = opts.repeatMs ?? DEFAULT_DISCOVERY_REPEAT_MS;
  const clock = new MsgIdClock();
  const socket = await transport.openClient();
  const found = new Map<string, DiscoveredGateway>();

  socket.onError((err) => {
    ctx.log.warn('motionblinds discovery socket error', { error: err.message });
  });

  socket.onMessage((packet) => {
    const msg = parseMotionMessage(packet.payload);
    if (msg?.msgType !== 'GetDeviceListAck') return;
    const mac = normalizeMac(msg.mac);
    if (!mac || found.has(mac)) return;
    found.set(mac, {
      mac,
      deviceType: msg.deviceType,
      host: packet.address,
      port: MOTIONBLINDS_COMMAND_PORT,
      name: gatewayDisplayName(msg.deviceType, mac),
      model: gatewayModelName(msg.deviceType),
      token: msg.token,
    });
  });

  const sendProbe = () => {
    const payload = JSON.stringify({
      msgType: 'GetDeviceList',
      msgID: clock.next(ctx.now()),
    });
    void socket.send(payload, MOTIONBLINDS_MULTICAST_GROUP, MOTIONBLINDS_COMMAND_PORT).catch((err) => {
      ctx.log.warn('motionblinds discovery send failed', { error: String(err) });
    });
  };

  try {
    sendProbe();
    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        waitTimer.cancel();
        repeatTimer?.cancel();
        ctx.signal.removeEventListener('abort', done);
        resolve();
      };
      const waitTimer = ctx.setTimeout(done, waitMs);
      const repeatTimer =
        repeatMs > 0 && repeatMs < waitMs
          ? ctx.setTimeout(() => {
              if (!finished && !ctx.signal.aborted) sendProbe();
            }, repeatMs)
          : null;
      ctx.signal.addEventListener('abort', done, { once: true });
    });
  } finally {
    await socket.close();
  }

  return [...found.values()].sort((a, b) => a.mac.localeCompare(b.mac));
}

interface PendingExchange {
  matches: (msg: MotionIncomingMessage, packet: UdpPacket) => boolean;
  resolve: (msg: MotionIncomingMessage) => void;
  reject: (err: Error) => void;
}

export interface MotionClientOptions {
  host: string;
  port?: number;
  requestTimeoutMs?: number;
  readRetryDelayMs?: number;
}

/**
 * Serialized unicast UDP client for one Motion Blinds gateway.
 * Call `close()` when finished; also aborts pending exchanges automatically when `ctx.signal` aborts.
 */
export class MotionBlindsClient {
  private readonly ctx: IntegrationContext;
  private readonly transport: UdpTransport;
  private readonly host: string;
  private readonly port: number;
  private readonly requestTimeoutMs: number;
  private readonly readRetryDelayMs: number;
  private readonly clock = new MsgIdClock();

  private socket: UdpSocketHandle | null = null;
  private closed = false;
  private pending: PendingExchange | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly onAbort: () => void;

  constructor(ctx: IntegrationContext, transport: UdpTransport, opts: MotionClientOptions) {
    this.ctx = ctx;
    this.transport = transport;
    this.host = opts.host;
    this.port = opts.port ?? MOTIONBLINDS_COMMAND_PORT;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.readRetryDelayMs = opts.readRetryDelayMs ?? DEFAULT_READ_RETRY_DELAY_MS;
    this.onAbort = () => {
      void this.close();
    };
    this.ctx.signal.addEventListener('abort', this.onAbort, { once: true });
  }

  private async ensureSocket(): Promise<UdpSocketHandle> {
    if (this.closed || this.ctx.signal.aborted) throw new MotionAbortError();
    if (this.socket) return this.socket;
    const sock = await this.transport.openClient();
    if (this.closed || this.ctx.signal.aborted) {
      await sock.close();
      throw new MotionAbortError();
    }
    sock.onMessage((packet) => {
      const msg = parseMotionMessage(packet.payload);
      if (!msg) return;
      const active = this.pending;
      if (active?.matches(msg, packet)) {
        this.pending = null;
        active.resolve(msg);
      }
    });
    sock.onError((err) => {
      this.ctx.log.warn('motionblinds udp client error', { host: this.host, error: err.message });
    });
    this.socket = sock;
    return sock;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed || this.ctx.signal.aborted) {
        reject(new MotionAbortError());
        return;
      }
      const onAbort = () => {
        timer.cancel();
        reject(new MotionAbortError());
      };
      const timer = this.ctx.setTimeout(() => {
        this.ctx.signal.removeEventListener('abort', onAbort);
        if (this.closed) reject(new MotionAbortError());
        else resolve();
      }, ms);
      this.ctx.signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async exchangeOnce<T extends MotionIncomingMessage>(
    msgType: string,
    buildPayload: (msgId: string) => Record<string, unknown>,
    matches: (msg: MotionIncomingMessage, msgId: string) => msg is T,
    timeoutMs: number,
  ): Promise<T> {
    const sock = await this.ensureSocket();
    const msgId = this.clock.next(this.ctx.now());
    const payload = JSON.stringify(buildPayload(msgId));

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        timer.cancel();
        this.ctx.signal.removeEventListener('abort', onAbort);
        if (this.pending === exchange) this.pending = null;
      };
      const finishResolve = (msg: MotionIncomingMessage) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(msg as T);
      };
      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onAbort = () => finishReject(new MotionAbortError());

      const exchange: PendingExchange = {
        matches: (msg) => matches(msg, msgId),
        resolve: finishResolve,
        reject: finishReject,
      };
      this.pending = exchange;

      const timer = this.ctx.setTimeout(() => {
        finishReject(new MotionTimeoutError(msgType));
      }, timeoutMs);
      this.ctx.signal.addEventListener('abort', onAbort, { once: true });

      void sock.send(payload, this.host, this.port).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        finishReject(new MotionSendError(message, err));
      });
    });
  }

  private sendWithRetry<T extends MotionIncomingMessage>(
    msgType: string,
    buildPayload: (msgId: string) => Record<string, unknown>,
    matches: (msg: MotionIncomingMessage, msgId: string) => msg is T,
    opts: { attempts: number; timeoutMs?: number },
  ): Promise<T> {
    const attempts = Math.max(1, opts.attempts);
    const timeoutMs = opts.timeoutMs ?? this.requestTimeoutMs;
    return this.enqueue(async () => {
      let lastErr: Error | null = null;
      for (let i = 0; i < attempts; i++) {
        if (i > 0) await this.wait(this.readRetryDelayMs);
        try {
          return await this.exchangeOnce(msgType, buildPayload, matches, timeoutMs);
        } catch (err) {
          if (err instanceof MotionTimeoutError && i + 1 < attempts) {
            lastErr = err;
            continue;
          }
          throw err;
        }
      }
      throw lastErr ?? new MotionTimeoutError(msgType);
    });
  }

  /** Queries the gateway's paired devices and current session token. */
  getDeviceList(opts: { attempts?: number; timeoutMs?: number } = {}): Promise<GetDeviceListAck> {
    return this.sendWithRetry(
      'GetDeviceList',
      (msgId) => ({ msgType: 'GetDeviceList', msgID: msgId }),
      (msg): msg is GetDeviceListAck => msg.msgType === 'GetDeviceListAck',
      { attempts: opts.attempts ?? 2, timeoutMs: opts.timeoutMs },
    );
  }

  /** Reads the gateway's current status for one blind motor. */
  readDevice(
    mac: string,
    deviceType: string,
    opts: { attempts?: number; timeoutMs?: number } = {},
  ): Promise<ReadDeviceAck> {
    const wantMac = normalizeMac(mac);
    return this.sendWithRetry(
      'ReadDevice',
      (msgId) => ({ msgType: 'ReadDevice', mac, deviceType, msgID: msgId }),
      (msg, msgId): msg is ReadDeviceAck =>
        msg.msgType === 'ReadDeviceAck' &&
        normalizeMac(msg.mac) === wantMac &&
        (!msg.msgID || msg.msgID === msgId),
      { attempts: opts.attempts ?? 2, timeoutMs: opts.timeoutMs },
    );
  }

  /**
   * Sends a `WriteDevice` command carrying the AES-128-ECB `AccessToken`.
   * Defaults to `attempts: 1` so movement commands are never resent automatically on timeout.
   */
  writeDevice(
    mac: string,
    deviceType: string,
    accessToken: string,
    data: WriteDeviceData,
    opts: { attempts?: number; timeoutMs?: number } = {},
  ): Promise<WriteDeviceAck> {
    const wantMac = normalizeMac(mac);
    return this.sendWithRetry(
      'WriteDevice',
      (msgId) => ({
        msgType: 'WriteDevice',
        mac,
        deviceType,
        AccessToken: accessToken,
        msgID: msgId,
        data,
      }),
      (msg, msgId): msg is WriteDeviceAck =>
        msg.msgType === 'WriteDeviceAck' &&
        normalizeMac(msg.mac) === wantMac &&
        (!msg.msgID || msg.msgID === msgId),
      { attempts: opts.attempts ?? 1, timeoutMs: opts.timeoutMs },
    );
  }

  /** Closes the client socket and aborts any in-flight exchange (idempotent). */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.ctx.signal.removeEventListener('abort', this.onAbort);
    const active = this.pending;
    this.pending = null;
    if (active) active.reject(new MotionAbortError());
    const sock = this.socket;
    this.socket = null;
    if (sock) await sock.close();
  }
}
