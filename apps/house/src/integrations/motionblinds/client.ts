// UDP client and multicast discovery for Coulisse Motion Blinds gateways.
// Serializes unicast requests per gateway with a priority queue where Stop cancels unsent moves for the same motor or
// rail and preempts in-flight reads immediately, queues each read attempt separately, merges multi-packet
// GetDeviceList replies split near 1 KB, suppresses stale id-less replies after a timeout, accepts acks forwarded from
// port 32101, and sends multicast discovery from declared port 32101 while also discovering from Heartbeats.
import type { IntegrationContext } from '../integration.js';
import {
  type DeviceListEntry,
  formatMsgId,
  type GetDeviceListAck,
  gatewayDisplayName,
  gatewayModelName,
  MOTION_OPERATION,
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
/** Maximum time a door/gate move may wait unsent in the queue before being dropped instead of firing late. */
export const DEFAULT_DOOR_QUEUE_DEADLINE_MS = 5000;

export type RequestPriority = 'urgent' | 'high' | 'normal';
type TaskKind = 'read' | 'move' | 'stop' | 'other';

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

/** Rejected on an unsent move command dropped because a Stop was queued for the same motor or rail. */
export class MotionCancelledError extends Error {
  constructor() {
    super('Motion Blinds move cancelled by Stop');
    this.name = 'MotionCancelledError';
  }
}

/** Rejected on a queued door/gate move dropped unsent because its queue deadline expired before it started. */
export class MotionQueueExpiredError extends Error {
  constructor() {
    super('Motion Blinds command expired in queue before sending');
    this.name = 'MotionQueueExpiredError';
  }
}

/** Internal signal used when an urgent Stop preempts an in-flight read so the read re-queues cleanly behind Stop. */
class MotionPreemptedError extends Error {
  constructor() {
    super('Motion Blinds read preempted by Stop');
    this.name = 'MotionPreemptedError';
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
  const found = new Map<string, { gateway: DiscoveredGateway; source: 'list' | 'heartbeat' }>();
  const conflictingMacs = new Set<string>();

  socket.onError((err) => {
    ctx.log.warn('motionblinds discovery socket error', { error: err.message });
  });

  socket.onMessage((packet) => {
    const msg = parseMotionMessage(packet.payload);
    if (!msg) return;
    if (msg.msgType !== 'GetDeviceListAck' && msg.msgType !== 'Heartbeat') return;
    const mac = normalizeMac(msg.mac);
    if (!mac || !packet.address || conflictingMacs.has(mac)) return;

    const source: 'list' | 'heartbeat' = msg.msgType === 'GetDeviceListAck' ? 'list' : 'heartbeat';
    const existing = found.get(mac);
    if (existing) {
      if (existing.gateway.host !== packet.address) {
        // Two different addresses claim the same MAC: omit this entry so setup cannot bind to a spoofed host.
        conflictingMacs.add(mac);
        found.delete(mac);
        ctx.log.warn('motionblinds discovery MAC conflict; omitting gateway', {
          mac,
          addresses: [existing.gateway.host, packet.address],
        });
        return;
      }
      // Same address: prefer GetDeviceListAck over Heartbeat when upgrading an earlier Heartbeat entry.
      if (source === 'heartbeat' || existing.source === 'list') return;
    }

    found.set(mac, {
      source,
      gateway: {
        mac,
        deviceType: msg.deviceType,
        host: packet.address,
        port: MOTIONBLINDS_COMMAND_PORT,
        name: gatewayDisplayName(msg.deviceType, mac),
        model: gatewayModelName(msg.deviceType),
        token: msg.token ?? '',
      },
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

  return [...found.values()].map((entry) => entry.gateway).sort((a, b) => a.mac.localeCompare(b.mac));
}

function writeTargetKey(mac: string, data: WriteDeviceData): string {
  const norm = normalizeMac(mac);
  if (data.operation_T !== undefined || data.targetPosition_T !== undefined) return `${norm}:top`;
  if (data.operation_B !== undefined || data.targetPosition_B !== undefined) return `${norm}:bottom`;
  return `${norm}:single`;
}

function classifyWriteTask(data: WriteDeviceData): TaskKind {
  if (
    data.operation === MOTION_OPERATION.Stop ||
    data.operation_T === MOTION_OPERATION.Stop ||
    data.operation_B === MOTION_OPERATION.Stop
  ) {
    return 'stop';
  }
  if (
    data.operation === MOTION_OPERATION.StatusQuery ||
    data.operation_T === MOTION_OPERATION.StatusQuery ||
    data.operation_B === MOTION_OPERATION.StatusQuery
  ) {
    return 'other';
  }
  return 'move';
}

interface ActiveExchange {
  kind: TaskKind;
  onMessage(msg: MotionIncomingMessage, packet: UdpPacket): void;
  preempt(): void;
  abort(): void;
}

interface QueuedTask {
  kind: TaskKind;
  targetKey?: string;
  deadlineAt?: number;
  deadlineTimer?: { cancel(): void };
  /** Takes the task's listener off its action's signal once it leaves the queue. */
  release?: () => void;
  run: () => Promise<void>;
  reject: (err: Error) => void;
}

export interface MotionClientOptions {
  /** Fixed IPv4 address of the gateway; replies from any other source IP are ignored. */
  host: string;
  port?: number;
  /** When set, `GetDeviceListAck` packets whose `mac` does not match this normalized MAC are ignored. */
  expectedGatewayMac?: string;
  requestTimeoutMs?: number;
  readRetryDelayMs?: number;
  splitThresholdBytes?: number;
  splitGapMs?: number;
  idlessIgnoreWindowMs?: number;
}

/**
 * Serialized unicast UDP client for one Motion Blinds gateway with priority queueing (`Stop` cancels unsent moves for
 * the same motor/rail and preempts in-flight reads immediately), queue deadlines for door/gate moves, separate
 * per-attempt read queueing, multi-packet `GetDeviceList` reassembly, and stale id-less reply suppression.
 */
export class MotionBlindsClient {
  private readonly ctx: IntegrationContext;
  private readonly transport: UdpTransport;
  private readonly host: string;
  private readonly port: number;
  private readonly expectedGatewayMac: string | null;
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
    this.expectedGatewayMac = opts.expectedGatewayMac ? normalizeMac(opts.expectedGatewayMac) : null;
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

  /** Returns the configured gateway IPv4 address used for unicast requests. */
  getHost(): string {
    return this.host;
  }

  /**
   * Feeds a UDP datagram into the active exchange (used both by the client's own socket and by the instance's
   * port-32101 listener for gateways that send acks to port 32101). Strictly requires `packet.address === this.host`.
   */
  handleIncomingPacket(packet: UdpPacket): void {
    if (this.closed || !this.active) return;
    if (packet.address !== this.host) return;
    const msg = parseMotionMessage(packet.payload);
    if (!msg) return;
    if (
      msg.msgType !== 'GetDeviceListAck' &&
      msg.msgType !== 'ReadDeviceAck' &&
      msg.msgType !== 'WriteDeviceAck'
    ) {
      return;
    }
    this.active.onMessage(msg, packet);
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
      this.handleIncomingPacket(packet);
    });
    sock.onError((err) => {
      this.ctx.log.warn('motionblinds udp client error', { host: this.host, error: err.message });
    });
    this.socket = sock;
    return sock;
  }

  private cancelQueuedMovesFor(targetKey: string): void {
    for (const q of [this.highQueue, this.urgentQueue]) {
      for (let i = q.length - 1; i >= 0; i--) {
        const item = q[i];
        if (item && item.kind === 'move' && item.targetKey === targetKey) {
          q.splice(i, 1);
          item.deadlineTimer?.cancel();
          item.release?.();
          item.reject(new MotionCancelledError());
        }
      }
    }
  }

  private enqueue<T>(
    priority: RequestPriority,
    meta: { kind: TaskKind; targetKey?: string; queueDeadlineMs?: number; signal?: AbortSignal },
    fn: () => Promise<T>,
  ): Promise<T> {
    if (this.closed || this.ctx.signal.aborted) {
      return Promise.reject(new MotionAbortError());
    }
    if (meta.signal?.aborted) {
      return Promise.reject(new MotionQueueExpiredError());
    }

    // Stop safety: drop any unsent move queued for the same motor/rail so Stop can never be overtaken.
    if (meta.kind === 'stop' && meta.targetKey) {
      this.cancelQueuedMovesFor(meta.targetKey);
    }

    if (meta.queueDeadlineMs !== undefined && meta.queueDeadlineMs <= 0 && this.busy) {
      return Promise.reject(new MotionQueueExpiredError());
    }

    return new Promise<T>((resolve, reject) => {
      const queue =
        priority === 'urgent' ? this.urgentQueue : priority === 'high' ? this.highQueue : this.normalQueue;
      const deadlineAt =
        meta.queueDeadlineMs !== undefined ? this.ctx.now() + meta.queueDeadlineMs : undefined;
      const task: QueuedTask = {
        kind: meta.kind,
        targetKey: meta.targetKey,
        deadlineAt,
        run: async () => {
          try {
            resolve(await fn());
          } catch (err) {
            reject(err);
          }
        },
        reject,
      };
      const expire = () => {
        const idx = queue.indexOf(task);
        if (idx !== -1) {
          queue.splice(idx, 1);
          task.deadlineTimer?.cancel();
          task.release?.();
          task.reject(new MotionQueueExpiredError());
        }
      };
      if (meta.queueDeadlineMs !== undefined) {
        task.deadlineTimer = this.ctx.setTimeout(expire, meta.queueDeadlineMs);
      }
      // Its action given up while it waits: it leaves the queue at once, unsent.
      const signal = meta.signal;
      if (signal) {
        signal.addEventListener('abort', expire, { once: true });
        task.release = () => signal.removeEventListener('abort', expire);
      }
      queue.push(task);
      // Preempt any in-flight read immediately after queueing Stop so Stop runs next without waiting ~5 s.
      if (meta.kind === 'stop' && this.active?.kind === 'read') {
        this.active.preempt();
      }
      this.pump();
    });
  }

  private nextQueued(): QueuedTask | undefined {
    return this.urgentQueue.shift() ?? this.highQueue.shift() ?? this.normalQueue.shift();
  }

  private pump(): void {
    if (this.busy || this.closed) return;
    while (!this.closed) {
      const next = this.nextQueued();
      if (!next) return;
      next.deadlineTimer?.cancel();
      next.deadlineTimer = undefined;
      next.release?.();
      if (next.deadlineAt !== undefined && this.ctx.now() >= next.deadlineAt) {
        next.reject(new MotionQueueExpiredError());
        continue;
      }
      this.busy = true;
      void next.run().finally(() => {
        this.busy = false;
        this.pump();
      });
      return;
    }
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
    kind: TaskKind,
    mac: string,
    buildPayload: (msgId: string) => Record<string, unknown>,
    timeoutMs: number,
  ): Promise<T> {
    const sock = await this.ensureSocket();
    // If an urgent Stop arrived while ensureSocket() was resolving, yield immediately before even sending the read.
    if (kind === 'read' && this.urgentQueue.length > 0) {
      throw new MotionPreemptedError();
    }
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
        kind,
        onMessage: (msg) => {
          if (msg.msgType !== ackType) return;
          if (normalizeMac(msg.mac) !== wantMac) return;
          if (msg.msgID) {
            if (msg.msgID !== msgId) return;
          } else if (!this.mayAcceptIdless(ackType, wantMac)) {
            // Suppress id-less replies briefly after an earlier timeout or preempted read on this blind
            // so a late packet from the previous exchange cannot falsely confirm the current one.
            return;
          }
          finishResolve(msg as T);
        },
        preempt: () => {
          this.markTimeoutForIdless(ackType, wantMac);
          finishReject(new MotionPreemptedError());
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
    if (this.urgentQueue.length > 0) {
      throw new MotionPreemptedError();
    }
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
        kind: 'read',
        onMessage: (msg, packet) => {
          if (msg.msgType !== 'GetDeviceListAck') return;
          const ackMac = normalizeMac(msg.mac);
          if (this.expectedGatewayMac && ackMac !== this.expectedGatewayMac) return;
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
        preempt: () => finishReject(new MotionPreemptedError()),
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
   * splits a large device list near 1 KB. Each attempt queues separately so Stop never waits behind retries.
   */
  async getDeviceList(
    opts: { attempts?: number; timeoutMs?: number; priority?: RequestPriority } = {},
  ): Promise<GetDeviceListAck> {
    const attempts = Math.max(1, opts.attempts ?? 2);
    const timeoutMs = opts.timeoutMs ?? this.requestTimeoutMs;
    const priority = opts.priority ?? 'normal';
    let lastErr: Error | null = null;
    let preemptions = 0;

    for (let i = 0; i < attempts; ) {
      if (i > 0) await this.wait(this.readRetryDelayMs);
      try {
        return await this.enqueue(priority, { kind: 'read' }, () => this.exchangeDeviceListOnce(timeoutMs));
      } catch (err) {
        if (err instanceof MotionPreemptedError && preemptions < 4) {
          preemptions++;
          continue; // Yielded to an urgent Stop; re-queue cleanly behind it without burning a retry.
        }
        if (err instanceof MotionTimeoutError && i + 1 < attempts) {
          lastErr = err;
          i++;
          continue;
        }
        throw err;
      }
    }
    throw lastErr ?? new MotionTimeoutError('GetDeviceList');
  }

  /** Reads the gateway's current status for one blind motor. Each attempt queues separately and yields to Stop. */
  async readDevice(
    mac: string,
    deviceType: string,
    opts: { attempts?: number; timeoutMs?: number; priority?: RequestPriority } = {},
  ): Promise<ReadDeviceAck> {
    const attempts = Math.max(1, opts.attempts ?? 2);
    const timeoutMs = opts.timeoutMs ?? this.requestTimeoutMs;
    const priority = opts.priority ?? 'normal';
    let lastErr: Error | null = null;
    let preemptions = 0;

    for (let i = 0; i < attempts; ) {
      if (i > 0) await this.wait(this.readRetryDelayMs);
      try {
        return await this.enqueue(priority, { kind: 'read' }, () =>
          this.exchangeSingle<ReadDeviceAck>(
            'ReadDevice',
            'ReadDeviceAck',
            'read',
            mac,
            (msgId) => ({ msgType: 'ReadDevice', mac, deviceType, msgID: msgId }),
            timeoutMs,
          ),
        );
      } catch (err) {
        if (err instanceof MotionPreemptedError && preemptions < 4) {
          preemptions++;
          continue; // Yielded to an urgent Stop; re-queue cleanly behind it.
        }
        if (err instanceof MotionTimeoutError && i + 1 < attempts) {
          lastErr = err;
          i++;
          continue;
        }
        throw err;
      }
    }
    throw lastErr ?? new MotionTimeoutError('ReadDevice');
  }

  /**
   * Sends a `WriteDevice` command carrying the AES-128-ECB `AccessToken`.
   * Stop commands automatically run at `urgent` priority, cancel any unsent moves for the same motor/rail, and
   * preempt in-flight reads immediately. Control commands default to `attempts: 1` (never resent on timeout).
   */
  async writeDevice(
    mac: string,
    deviceType: string,
    accessToken: string,
    data: WriteDeviceData,
    opts: {
      attempts?: number;
      timeoutMs?: number;
      priority?: RequestPriority;
      queueDeadlineMs?: number;
      /** The action's signal: the command leaves the queue unsent when it fires first. */
      signal?: AbortSignal;
    } = {},
  ): Promise<WriteDeviceAck> {
    const attempts = Math.max(1, opts.attempts ?? 1);
    const timeoutMs = opts.timeoutMs ?? this.requestTimeoutMs;
    const taskKind = classifyWriteTask(data);
    const priority: RequestPriority =
      opts.priority ?? (taskKind === 'stop' ? 'urgent' : taskKind === 'other' ? 'normal' : 'high');
    const targetKey = writeTargetKey(mac, data);
    let lastErr: Error | null = null;

    for (let i = 0; i < attempts; i++) {
      if (i > 0) await this.wait(this.readRetryDelayMs);
      try {
        return await this.enqueue(
          priority,
          { kind: taskKind, targetKey, queueDeadlineMs: opts.queueDeadlineMs, signal: opts.signal },
          () =>
            this.exchangeSingle<WriteDeviceAck>(
              'WriteDevice',
              'WriteDeviceAck',
              taskKind,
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
            ),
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
        const item = q.shift();
        item?.deadlineTimer?.cancel();
        item?.release?.();
        item?.reject(new MotionAbortError());
      }
    }

    const sock = this.socket;
    this.socket = null;
    if (sock) await sock.close();
  }
}
