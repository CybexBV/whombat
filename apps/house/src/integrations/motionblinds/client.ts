// UDP client and multicast discovery for Coulisse Motion Blinds gateways.
// Serializes unicast requests per gateway with a priority queue so Stop and control commands jump ahead of queued
// status reads, collects multi-packet GetDeviceList replies split near 1 KB, suppresses stale id-less replies after a
// timeout, and sends multicast discovery from declared port 32101 while also discovering gateways from Heartbeats.
import type { IntegrationContext } from '../integration.js';
import {
  type DeviceListEntry,
  formatMsgId,
  type GetDeviceListAck,
  gatewayDisplayName,
  gatewayModelName,
  MOTIONBLINDS_COMMAND_PORT,
  MOTIONBLINDS_MULTICAST_GROUP,
  MOTIONBLINDS_MULTICAST_PORT,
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
/** Gateways split GetDeviceListAck across several UDP datagrams near 1 KB (~17+ blinds). */
export const DEFAULT_DEVICE_LIST_SPLIT_BYTES = 900;
/** Short quiet gap after a near-1 KB GetDeviceListAck to collect continuation packets. */
export const DEFAULT_DEVICE_LIST_SPLIT_GAP_MS = 200;
/** After a command times out, ignore id-less replies for that blind for this window to avoid stale confirmation. */
export const DEFAULT_IDLESS_IGNORE_WINDOW_MS = 5000;

export type RequestPriority = 'urgent' | 'high' | 'normal';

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
 * Discovers Motion Blinds gateways on the home network using a socket bound to the declared multicast port (`32101`).
 * Sending multicast `GetDeviceList` from port `32101` ensures unicast replies land on an open firewall port, and
 * joining `238.0.0.18:32101` also discovers gateways from their periodic multicast `Heartbeat` broadcasts.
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
  const socket = await transport.openMulticast(MOTIONBLINDS_MULTICAST_GROUP, MOTIONBLINDS_MULTICAST_PORT);
  if (ctx.signal.aborted) {
    await socket.close();
    return [];
  }
  const found = new Map<string, DiscoveredGateway>();

  socket.onError((err) => {
    ctx.log.warn('motionblinds discovery socket error', { error: err.message });
  });

  socket.onMessage((packet) => {
    const msg = parseMotionMessage(packet.payload);
    if (!msg) return;
    if (msg.msgType !== 'GetDeviceListAck' && msg.msgType !== 'Heartbeat') return;
    const mac = normalizeMac(msg.mac);
    if (!mac || found.has(mac)) return;
    found.set(mac, {
      mac,
      deviceType: msg.deviceType,
      host: packet.address,
      port: MOTIONBLINDS_COMMAND_PORT,
      name: gatewayDisplayName(msg.deviceType, mac),
      model: gatewayModelName(msg.deviceType),
      token: msg.token ?? '',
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

interface ActiveExchange {
  onMessage(msg: MotionIncomingMessage, packet: UdpPacket): void;
  abort(): void;
}

interface QueuedTask {
  run: () => Promise<void>;
  reject: (err: Error) => void;
}

export interface MotionClientOptions {
  host: string;
  port?: number;
  requestTimeoutMs?: number;
  readRetryDelayMs?: number;
  splitThresholdBytes?: number;
  splitGapMs?: number;
  idlessIgnoreWindowMs?: number;
}

/**
 * Serialized unicast UDP client for one Motion Blinds gateway with priority queueing (`urgent` Stop -> `high`
 * commands -> `normal` reads), multi-packet `GetDeviceList` reassembly, and stale id-less reply suppression.
 */
export class MotionBlindsClient {
  private readonly ctx: IntegrationContext;
  private readonly transport: UdpTransport;
  private host: string;
  private readonly port: number;
  private readonly requestTimeoutMs: number;
  private readonly readRetryDelayMs: number;
  private readonly splitThresholdBytes: number;
  private readonly splitGapMs: number;
  private readonly idlessIgnoreWindowMs: number;
  private readonly clock = new MsgIdClock();

  private socket: UdpSocketHandle | null = null;
  private closed = false;
  private active: ActiveExchange | null = null;
  private busy = false;
  private readonly urgentQueue: QueuedTask[] = [];
  private readonly highQueue: QueuedTask[] = [];
  private readonly normalQueue: QueuedTask[] = [];
  private readonly ignoreIdlessUntil = new Map<string, number>();
  private readonly onAbort: () => void;

  constructor(ctx: IntegrationContext, transport: UdpTransport, opts: MotionClientOptions) {
    this.ctx = ctx;
    this.transport = transport;
    this.host = opts.host;
    this.port = opts.port ?? MOTIONBLINDS_COMMAND_PORT;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.readRetryDelayMs = opts.readRetryDelayMs ?? DEFAULT_READ_RETRY_DELAY_MS;
    this.splitThresholdBytes = opts.splitThresholdBytes ?? DEFAULT_DEVICE_LIST_SPLIT_BYTES;
    this.splitGapMs = opts.splitGapMs ?? DEFAULT_DEVICE_LIST_SPLIT_GAP_MS;
    this.idlessIgnoreWindowMs = opts.idlessIgnoreWindowMs ?? DEFAULT_IDLESS_IGNORE_WINDOW_MS;
    this.onAbort = () => {
      void this.close();
    };
    this.ctx.signal.addEventListener('abort', this.onAbort, { once: true });
  }

  /** Returns the current gateway IP/hostname used for unicast requests. */
  getHost(): string {
    return this.host;
  }

  /** Updates the gateway IP/hostname (e.g. when a matching Heartbeat arrives from a new DHCP address). */
  setHost(host: string): void {
    this.host = host;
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
      this.active?.onMessage(msg, packet);
    });
    sock.onError((err) => {
      this.ctx.log.warn('motionblinds udp client error', { host: this.host, error: err.message });
    });
    this.socket = sock;
    return sock;
  }

  private enqueue<T>(priority: RequestPriority, fn: () => Promise<T>): Promise<T> {
    if (this.closed || this.ctx.signal.aborted) {
      return Promise.reject(new MotionAbortError());
    }
    return new Promise<T>((resolve, reject) => {
      const task: QueuedTask = {
        run: async () => {
          try {
            resolve(await fn());
          } catch (err) {
            reject(err);
          }
        },
        reject,
      };
      if (priority === 'urgent') this.urgentQueue.push(task);
      else if (priority === 'high') this.highQueue.push(task);
      else this.normalQueue.push(task);
      this.pump();
    });
  }

  private nextQueued(): QueuedTask | undefined {
    return this.urgentQueue.shift() ?? this.highQueue.shift() ?? this.normalQueue.shift();
  }

  private pump(): void {
    if (this.busy || this.closed) return;
    const next = this.nextQueued();
    if (!next) return;
    this.busy = true;
    void next.run().finally(() => {
      this.busy = false;
      this.pump();
    });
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

  private idlessKey(ackType: 'ReadDeviceAck' | 'WriteDeviceAck', mac: string): string {
    return `${ackType}:${normalizeMac(mac)}`;
  }

  private mayAcceptIdless(ackType: 'ReadDeviceAck' | 'WriteDeviceAck', mac: string): boolean {
    const until = this.ignoreIdlessUntil.get(this.idlessKey(ackType, mac));
    return until === undefined || this.ctx.now() >= until;
  }

  private markTimeoutForIdless(ackType: 'ReadDeviceAck' | 'WriteDeviceAck', mac: string): void {
    this.ignoreIdlessUntil.set(this.idlessKey(ackType, mac), this.ctx.now() + this.idlessIgnoreWindowMs);
  }

  private async exchangeSingle<T extends ReadDeviceAck | WriteDeviceAck>(
    msgType: 'ReadDevice' | 'WriteDevice',
    ackType: 'ReadDeviceAck' | 'WriteDeviceAck',
    mac: string,
    buildPayload: (msgId: string) => Record<string, unknown>,
    timeoutMs: number,
  ): Promise<T> {
    const sock = await this.ensureSocket();
    const msgId = this.clock.next(this.ctx.now());
    const wantMac = normalizeMac(mac);
    const payload = JSON.stringify(buildPayload(msgId));

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        timer.cancel();
        this.ctx.signal.removeEventListener('abort', onAbort);
        if (this.active === exchange) this.active = null;
      };
      const finishResolve = (msg: T) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(msg);
      };
      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onAbort = () => finishReject(new MotionAbortError());

      const exchange: ActiveExchange = {
        onMessage: (msg) => {
          if (msg.msgType !== ackType) return;
          if (normalizeMac(msg.mac) !== wantMac) return;
          if (msg.msgID) {
            if (msg.msgID !== msgId) return;
          } else if (!this.mayAcceptIdless(ackType, wantMac)) {
            // Suppress id-less replies briefly after an earlier timeout on this blind so a late packet
            // from the previous command cannot falsely confirm the current one.
            return;
          }
          finishResolve(msg as T);
        },
        abort: onAbort,
      };
      this.active = exchange;

      const timer = this.ctx.setTimeout(() => {
        this.markTimeoutForIdless(ackType, wantMac);
        finishReject(new MotionTimeoutError(msgType));
      }, timeoutMs);
      this.ctx.signal.addEventListener('abort', onAbort, { once: true });

      void sock.send(payload, this.host, this.port).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        finishReject(new MotionSendError(message, err));
      });
    });
  }

  private async exchangeDeviceListOnce(timeoutMs: number): Promise<GetDeviceListAck> {
    const sock = await this.ensureSocket();
    const msgId = this.clock.next(this.ctx.now());
    const payload = JSON.stringify({ msgType: 'GetDeviceList', msgID: msgId });

    return new Promise<GetDeviceListAck>((resolve, reject) => {
      let settled = false;
      let merged: GetDeviceListAck | null = null;
      let mergedMac = '';
      const mergedEntries = new Map<string, DeviceListEntry>();
      let gapTimer: { cancel(): void } | null = null;

      const cleanup = () => {
        timeoutTimer.cancel();
        gapTimer?.cancel();
        gapTimer = null;
        this.ctx.signal.removeEventListener('abort', onAbort);
        if (this.active === exchange) this.active = null;
      };
      const finishResolve = (ack: GetDeviceListAck) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ...ack, data: [...mergedEntries.values()] });
      };
      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onAbort = () => finishReject(new MotionAbortError());

      const exchange: ActiveExchange = {
        onMessage: (msg, packet) => {
          if (msg.msgType !== 'GetDeviceListAck') return;
          const ackMac = normalizeMac(msg.mac);
          if (merged && mergedMac && ackMac !== mergedMac) return;

          if (!merged) {
            timeoutTimer.cancel();
            merged = msg;
            mergedMac = ackMac;
          } else if (msg.token) {
            merged = { ...merged, token: msg.token };
          }

          for (const entry of msg.data) {
            const entryKey = normalizeMac(entry.mac);
            if (!entryKey || mergedEntries.has(entryKey)) continue;
            mergedEntries.set(entryKey, entry);
          }

          // Gateways split large device lists (~17+ blinds) near 1 KB across multiple UDP datagrams.
          // Keep collecting for a short gap while replies are near the size limit; finish immediately on a short packet.
          const bytes = Buffer.byteLength(packet.payload, 'utf8');
          if (bytes >= this.splitThresholdBytes) {
            gapTimer?.cancel();
            gapTimer = this.ctx.setTimeout(() => {
              if (merged) finishResolve(merged);
            }, this.splitGapMs);
          } else {
            finishResolve(merged);
          }
        },
        abort: onAbort,
      };
      this.active = exchange;

      const timeoutTimer = this.ctx.setTimeout(() => {
        if (merged) finishResolve(merged);
        else finishReject(new MotionTimeoutError('GetDeviceList'));
      }, timeoutMs);
      this.ctx.signal.addEventListener('abort', onAbort, { once: true });

      void sock.send(payload, this.host, this.port).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        finishReject(new MotionSendError(message, err));
      });
    });
  }

  /**
   * Queries the gateway's paired devices and current session token, merging multi-packet replies when the gateway
   * splits a large device list near 1 KB.
   */
  getDeviceList(
    opts: { attempts?: number; timeoutMs?: number; priority?: RequestPriority } = {},
  ): Promise<GetDeviceListAck> {
    const attempts = Math.max(1, opts.attempts ?? 2);
    const timeoutMs = opts.timeoutMs ?? this.requestTimeoutMs;
    const priority = opts.priority ?? 'normal';
    return this.enqueue(priority, async () => {
      let lastErr: Error | null = null;
      for (let i = 0; i < attempts; i++) {
        if (i > 0) await this.wait(this.readRetryDelayMs);
        try {
          return await this.exchangeDeviceListOnce(timeoutMs);
        } catch (err) {
          if (err instanceof MotionTimeoutError && i + 1 < attempts) {
            lastErr = err;
            continue;
          }
          throw err;
        }
      }
      throw lastErr ?? new MotionTimeoutError('GetDeviceList');
    });
  }

  /** Reads the gateway's current status for one blind motor. */
  readDevice(
    mac: string,
    deviceType: string,
    opts: { attempts?: number; timeoutMs?: number; priority?: RequestPriority } = {},
  ): Promise<ReadDeviceAck> {
    const attempts = Math.max(1, opts.attempts ?? 2);
    const timeoutMs = opts.timeoutMs ?? this.requestTimeoutMs;
    const priority = opts.priority ?? 'normal';
    return this.enqueue(priority, async () => {
      let lastErr: Error | null = null;
      for (let i = 0; i < attempts; i++) {
        if (i > 0) await this.wait(this.readRetryDelayMs);
        try {
          return await this.exchangeSingle<ReadDeviceAck>(
            'ReadDevice',
            'ReadDeviceAck',
            mac,
            (msgId) => ({ msgType: 'ReadDevice', mac, deviceType, msgID: msgId }),
            timeoutMs,
          );
        } catch (err) {
          if (err instanceof MotionTimeoutError && i + 1 < attempts) {
            lastErr = err;
            continue;
          }
          throw err;
        }
      }
      throw lastErr ?? new MotionTimeoutError('ReadDevice');
    });
  }

  /**
   * Sends a `WriteDevice` command carrying the AES-128-ECB `AccessToken`.
   * Defaults to `attempts: 1` and `priority: 'high'` so movement commands jump ahead of queued reads and are never
   * resent automatically on timeout.
   */
  writeDevice(
    mac: string,
    deviceType: string,
    accessToken: string,
    data: WriteDeviceData,
    opts: { attempts?: number; timeoutMs?: number; priority?: RequestPriority } = {},
  ): Promise<WriteDeviceAck> {
    const attempts = Math.max(1, opts.attempts ?? 1);
    const timeoutMs = opts.timeoutMs ?? this.requestTimeoutMs;
    const priority = opts.priority ?? 'high';
    return this.enqueue(priority, async () => {
      let lastErr: Error | null = null;
      for (let i = 0; i < attempts; i++) {
        if (i > 0) await this.wait(this.readRetryDelayMs);
        try {
          return await this.exchangeSingle<WriteDeviceAck>(
            'WriteDevice',
            'WriteDeviceAck',
            mac,
            (msgId) => ({
              msgType: 'WriteDevice',
              mac,
              deviceType,
              AccessToken: accessToken,
              msgID: msgId,
              data,
            }),
            timeoutMs,
          );
        } catch (err) {
          if (err instanceof MotionTimeoutError && i + 1 < attempts) {
            lastErr = err;
            continue;
          }
          throw err;
        }
      }
      throw lastErr ?? new MotionTimeoutError('WriteDevice');
    });
  }

  /** Closes the client socket and aborts any in-flight or queued exchanges (idempotent). */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.ctx.signal.removeEventListener('abort', this.onAbort);
    const active = this.active;
    this.active = null;
    active?.abort();

    for (const q of [this.urgentQueue, this.highQueue, this.normalQueue]) {
      while (q.length > 0) {
        q.shift()?.reject(new MotionAbortError());
      }
    }

    const sock = this.socket;
    this.socket = null;
    if (sock) await sock.close();
  }
}
