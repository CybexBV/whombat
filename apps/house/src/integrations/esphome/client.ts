// Stateful ESPHome native API session over a framed TCP socket (Noise or Plaintext).
// Handles Hello, legacy password auth, DeviceInfo, ListEntities, SubscribeStates, ordered
// command confirmation via Ping, GetTime replies, CameraImage still capture, and clean close.
import type { IntegrationContext } from '../integration.js';
import {
  type DeviceInfoResponseMsg,
  DisconnectReason,
  decodeAuthenticationResponse,
  decodeCameraImageResponse,
  decodeDeviceInfoResponse,
  decodeDisconnectRequest,
  decodeHelloResponse,
  decodeListEntityMessage,
  decodeStateMessage,
  type EsphomeEntity,
  type EsphomeStateMessage,
  encodeAuthenticationRequest,
  encodeCameraImageRequest,
  encodeGetTimeResponse,
  encodeHelloRequest,
  type HelloResponseMsg,
  MSG,
} from './messages.js';
import {
  type EsphomeDialer,
  EsphomeError,
  type EsphomeFramer,
  type EsphomeSocket,
  type EsphomeWireMessage,
  NoiseFramer,
  nodeNetDialer,
  PlaintextFramer,
} from './transport.js';

export interface EsphomeSessionOptions {
  host: string;
  port: number;
  encryptionKey: string | null;
  password: string | null;
  expectedServerName?: string | null;
  expectedMac?: string | null;
  clientInfo?: string;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  enableKeepalive?: boolean;
  ctx: IntegrationContext;
  dialer?: EsphomeDialer;
}

export interface EsphomeSessionCallbacks {
  onState?: (state: EsphomeStateMessage) => void;
  onClose?: (info: { expected: boolean; error: EsphomeError | null }) => void;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 20_000;
const DEFAULT_KEEPALIVE_TIMEOUT_MS = 90_000;
const SERVER_KEEPALIVE_TIMEOUT_RATIO = 1.5;
const SERVER_KEEPALIVE_TIMEOUT_MAX_MS = 300_000;
const MAX_CAMERA_IMAGE_BYTES = 4 * 1024 * 1024;
const EMPTY_PAYLOAD = new Uint8Array(0);

interface PendingWaiter<T> {
  resolve: (value: T) => void;
  reject: (err: EsphomeError) => void;
  timer: { cancel(): void };
}

interface PendingCameraCapture {
  key: number;
  deviceId: number;
  chunks: Uint8Array[];
  totalBytes: number;
  waiters: PendingWaiter<Uint8Array | null>[];
}

export class EsphomeSession {
  private readonly socket: EsphomeSocket;
  private readonly framer: EsphomeFramer;
  private readonly ctx: IntegrationContext;
  private readonly callbacks: EsphomeSessionCallbacks;
  private readonly requestTimeoutMs: number;
  private closed = false;
  private disconnecting = false;
  private expectedDisconnect = false;
  private closeError: EsphomeError | null = null;
  private handshakeReadyWaiter: PendingWaiter<void> | null = null;
  private helloWaiter: PendingWaiter<HelloResponseMsg> | null = null;
  private deviceInfoWaiter: PendingWaiter<DeviceInfoResponseMsg> | null = null;
  private listEntitiesWaiter: {
    entities: EsphomeEntity[];
    waiter: PendingWaiter<EsphomeEntity[]>;
  } | null = null;
  private readonly pingWaiters: PendingWaiter<void>[] = [];
  private readonly cameraCaptures = new Map<string, PendingCameraCapture>();
  private keepaliveTimer: { cancel(): void } | null = null;
  private keepaliveInFlight = false;
  private readonly onAbort: () => void;

  apiVersionMajor = 1;
  apiVersionMinor = 0;
  keepaliveIntervalSec = 0;
  serverInfo = '';
  serverName = '';

  private constructor(
    socket: EsphomeSocket,
    framer: EsphomeFramer,
    ctx: IntegrationContext,
    requestTimeoutMs: number,
    callbacks: EsphomeSessionCallbacks,
  ) {
    this.socket = socket;
    this.framer = framer;
    this.ctx = ctx;
    this.requestTimeoutMs = requestTimeoutMs;
    this.callbacks = callbacks;
    this.onAbort = () => {
      void this.disconnect();
    };
    this.ctx.signal.addEventListener('abort', this.onAbort, { once: true });

    this.socket.onData((chunk) => this.handleData(chunk));
    this.socket.onClose(() => this.handleClose());
    this.socket.onError((err) => {
      const esphomeErr =
        err instanceof EsphomeError
          ? err
          : new EsphomeError('not_reached', err.message, err.message.slice(0, 300));
      this.failAndClose(esphomeErr);
    });
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  /** Connects, performs Noise/Plaintext + Hello + optional legacy Auth handshake, and returns a live session. */
  static async connect(
    opts: EsphomeSessionOptions,
    callbacks: EsphomeSessionCallbacks = {},
  ): Promise<EsphomeSession> {
    const connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const dialer = opts.dialer ?? nodeNetDialer;

    // Validate key format before opening a TCP socket.
    const framer: EsphomeFramer = opts.encryptionKey
      ? new NoiseFramer(opts.encryptionKey, opts.expectedServerName ?? null, opts.expectedMac ?? null)
      : new PlaintextFramer();

    const socket = await dialer(opts.host, opts.port, connectTimeoutMs, opts.ctx.signal);
    const session = new EsphomeSession(socket, framer, opts.ctx, requestTimeoutMs, callbacks);

    try {
      if (!framer.ready) {
        await session.runTransportHandshake(connectTimeoutMs);
      }

      const hello = await session.sendHello(opts.clientInfo ?? 'Whombat', requestTimeoutMs);
      session.apiVersionMajor = hello.apiVersionMajor;
      session.apiVersionMinor = hello.apiVersionMinor;
      session.serverInfo = hello.serverInfo;
      session.serverName = hello.name;
      session.keepaliveIntervalSec = hello.keepaliveInterval;

      // Passwords were removed in ESPHome 2026.1 (API 1.14), which ignores AuthenticationRequest.
      // Below API 1.14, send AuthenticationRequest without blocking; an invalid password triggers an
      // unsolicited AuthenticationResponse with `invalid_password: true`.
      const supportsLegacyAuth =
        hello.apiVersionMajor < 1 || (hello.apiVersionMajor === 1 && hello.apiVersionMinor < 14);
      if (supportsLegacyAuth) {
        await session.writeMessage(
          MSG.AuthenticationRequest,
          encodeAuthenticationRequest(opts.password ?? ''),
        );
      }
      if (session.closeError || session.closed) {
        throw session.closeError ?? new EsphomeError('closed', 'ESPHome connection closed');
      }

      if (opts.enableKeepalive !== false) {
        session.startKeepalive();
      }
      return session;
    } catch (err) {
      const mapped =
        err instanceof EsphomeError
          ? err
          : new EsphomeError('protocol_error', err instanceof Error ? err.message : String(err));
      session.failAndClose(mapped);
      throw mapped;
    }
  }

  private runTransportHandshake(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = this.ctx.setTimeout(() => {
        this.handshakeReadyWaiter = null;
        reject(new EsphomeError('timeout', 'Noise handshake timed out'));
      }, timeoutMs);
      this.handshakeReadyWaiter = { resolve, reject, timer };
      const initial = this.framer.start();
      if (initial) {
        this.socket.write(initial).catch((err) => {
          const mapped = err instanceof EsphomeError ? err : new EsphomeError('not_reached', String(err));
          this.failAndClose(mapped);
        });
      }
    });
  }

  private sendHello(clientInfo: string, timeoutMs: number): Promise<HelloResponseMsg> {
    return new Promise<HelloResponseMsg>((resolve, reject) => {
      const timer = this.ctx.setTimeout(() => {
        this.helloWaiter = null;
        reject(new EsphomeError('timeout', 'Timed out waiting for HelloResponse'));
      }, timeoutMs);
      this.helloWaiter = { resolve, reject, timer };
      this.writeMessage(MSG.HelloRequest, encodeHelloRequest(clientInfo, 1, 14)).catch((err) => {
        if (this.helloWaiter) {
          this.helloWaiter.timer.cancel();
          this.helloWaiter = null;
        }
        reject(err instanceof EsphomeError ? err : new EsphomeError('not_reached', String(err)));
      });
    });
  }

  deviceInfo(timeoutMs = this.requestTimeoutMs): Promise<DeviceInfoResponseMsg> {
    if (this.closed) {
      return Promise.reject(this.closeError ?? new EsphomeError('closed', 'Session is closed'));
    }
    return new Promise<DeviceInfoResponseMsg>((resolve, reject) => {
      const timer = this.ctx.setTimeout(() => {
        this.deviceInfoWaiter = null;
        reject(new EsphomeError('timeout', 'Timed out waiting for DeviceInfoResponse'));
      }, timeoutMs);
      this.deviceInfoWaiter = { resolve, reject, timer };
      this.writeMessage(MSG.DeviceInfoRequest, EMPTY_PAYLOAD).catch((err) => {
        if (this.deviceInfoWaiter) {
          this.deviceInfoWaiter.timer.cancel();
          this.deviceInfoWaiter = null;
        }
        reject(err instanceof EsphomeError ? err : new EsphomeError('not_reached', String(err)));
      });
    });
  }

  listEntities(timeoutMs = this.requestTimeoutMs): Promise<EsphomeEntity[]> {
    if (this.closed) {
      return Promise.reject(this.closeError ?? new EsphomeError('closed', 'Session is closed'));
    }
    return new Promise<EsphomeEntity[]>((resolve, reject) => {
      const timer = this.ctx.setTimeout(() => {
        this.listEntitiesWaiter = null;
        reject(new EsphomeError('timeout', 'Timed out waiting for ListEntitiesDoneResponse'));
      }, timeoutMs);
      this.listEntitiesWaiter = {
        entities: [],
        waiter: { resolve, reject, timer },
      };
      this.writeMessage(MSG.ListEntitiesRequest, EMPTY_PAYLOAD).catch((err) => {
        if (this.listEntitiesWaiter) {
          this.listEntitiesWaiter.waiter.timer.cancel();
          this.listEntitiesWaiter = null;
        }
        reject(err instanceof EsphomeError ? err : new EsphomeError('not_reached', String(err)));
      });
    });
  }

  subscribeStates(): Promise<void> {
    return this.writeMessage(MSG.SubscribeStatesRequest, EMPTY_PAYLOAD);
  }

  ping(timeoutMs = DEFAULT_KEEPALIVE_TIMEOUT_MS): Promise<void> {
    if (this.closed) {
      return Promise.reject(this.closeError ?? new EsphomeError('closed', 'Session is closed'));
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: PendingWaiter<void> = {
        resolve,
        reject,
        timer: this.ctx.setTimeout(() => {
          const idx = this.pingWaiters.indexOf(waiter);
          if (idx >= 0) this.pingWaiters.splice(idx, 1);
          reject(new EsphomeError('timeout', 'Ping timed out'));
        }, timeoutMs),
      };
      this.pingWaiters.push(waiter);
      this.writeMessage(MSG.PingRequest, EMPTY_PAYLOAD).catch((err) => {
        const idx = this.pingWaiters.indexOf(waiter);
        if (idx >= 0) this.pingWaiters.splice(idx, 1);
        waiter.timer.cancel();
        reject(err instanceof EsphomeError ? err : new EsphomeError('not_reached', String(err)));
      });
    });
  }

  /**
   * Sends a command message and confirms receipt with an ordered `PingRequest`/`PingResponse`.
   * Returns `'confirmed'` when the device answered the following ping, `'not_confirmed'` when
   * the command was written to the socket but confirmation did not arrive, and `'write_failed'`
   * when the command could not be written at all.
   */
  async sendCommand(
    messageId: number,
    payload: Uint8Array,
    confirmTimeoutMs = 5_000,
  ): Promise<{ status: 'confirmed' | 'not_confirmed' | 'write_failed'; detail: string | null }> {
    if (this.closed) {
      return { status: 'write_failed', detail: null };
    }
    try {
      await this.writeMessage(messageId, payload);
    } catch (err) {
      const detail = err instanceof EsphomeError ? err.detail : null;
      return { status: 'write_failed', detail };
    }
    // ESPHome processes frames sequentially on its main loop, so a PingResponse proves receipt.
    try {
      await this.ping(confirmTimeoutMs);
      return { status: 'confirmed', detail: null };
    } catch (err) {
      const mapped =
        err instanceof EsphomeError
          ? err
          : new EsphomeError('timeout', err instanceof Error ? err.message : String(err));
      // Close the session on any command-ping timeout or error so a late PingResponse
      // cannot shift the FIFO ping queue and falsely confirm a later command.
      this.failAndClose(mapped);
      return { status: 'not_confirmed', detail: mapped.detail };
    }
  }

  /** Requests a single camera frame and reassembles chunks until `done === true`. */
  requestCameraStill(key: number, deviceId = 0, timeoutMs = 10_000): Promise<Uint8Array | null> {
    if (this.closed) return Promise.resolve(null);
    const captureId = `${deviceId}:${key}`;
    return new Promise<Uint8Array | null>((resolve) => {
      const waiter: PendingWaiter<Uint8Array | null> = {
        resolve,
        reject: () => resolve(null),
        timer: this.ctx.setTimeout(() => {
          const entry = this.cameraCaptures.get(captureId);
          if (!entry) return;
          const idx = entry.waiters.indexOf(waiter);
          if (idx >= 0) entry.waiters.splice(idx, 1);
          if (entry.waiters.length === 0) this.cameraCaptures.delete(captureId);
          resolve(null);
        }, timeoutMs),
      };

      const existing = this.cameraCaptures.get(captureId);
      if (existing) {
        existing.waiters.push(waiter);
        return;
      }

      this.cameraCaptures.set(captureId, {
        key,
        deviceId,
        chunks: [],
        totalBytes: 0,
        waiters: [waiter],
      });

      this.writeMessage(MSG.CameraImageRequest, encodeCameraImageRequest(true, false)).catch(() => {
        const entry = this.cameraCaptures.get(captureId);
        if (!entry) return;
        this.cameraCaptures.delete(captureId);
        for (const w of entry.waiters) {
          w.timer.cancel();
          w.resolve(null);
        }
      });
    });
  }

  /** Cleanly disconnects by sending DisconnectRequest (best-effort) and closing the socket. */
  async disconnect(): Promise<void> {
    if (this.closed || this.disconnecting) return;
    this.disconnecting = true;
    this.expectedDisconnect = true;
    try {
      if (this.framer.ready) {
        await this.writeMessage(MSG.DisconnectRequest, EMPTY_PAYLOAD);
      }
    } catch {
      // Best-effort disconnect frame.
    }
    this.close(true, null);
  }

  private writeMessage(id: number, payload: Uint8Array): Promise<void> {
    if (this.closed) {
      return Promise.reject(this.closeError ?? new EsphomeError('closed', 'Session is closed'));
    }
    let frame: Uint8Array;
    try {
      frame = this.framer.encodeMessage(id, payload);
    } catch (err) {
      return Promise.reject(
        err instanceof EsphomeError ? err : new EsphomeError('protocol_error', String(err)),
      );
    }
    return this.socket.write(frame);
  }

  private startKeepalive(): void {
    let intervalMs = DEFAULT_KEEPALIVE_INTERVAL_MS;
    let timeoutMs = DEFAULT_KEEPALIVE_TIMEOUT_MS;
    if (this.keepaliveIntervalSec > 20) {
      intervalMs = this.keepaliveIntervalSec * 1_000;
      timeoutMs = Math.max(
        DEFAULT_KEEPALIVE_TIMEOUT_MS,
        Math.min(Math.round(intervalMs * SERVER_KEEPALIVE_TIMEOUT_RATIO), SERVER_KEEPALIVE_TIMEOUT_MAX_MS),
      );
    }
    this.keepaliveTimer = this.ctx.setInterval(() => {
      if (this.closed || this.keepaliveInFlight) return;
      this.keepaliveInFlight = true;
      this.ping(timeoutMs)
        .catch((err) => {
          if (this.closed) return;
          const mapped = err instanceof EsphomeError ? err : new EsphomeError('timeout', 'Keepalive failed');
          this.failAndClose(mapped);
        })
        .finally(() => {
          this.keepaliveInFlight = false;
        });
    }, intervalMs);
  }

  private handleData(chunk: Uint8Array): void {
    if (this.closed) return;
    let result: { outgoing: Uint8Array[]; messages: EsphomeWireMessage[]; becameReady: boolean };
    try {
      result = this.framer.feed(chunk);
    } catch (err) {
      const mapped =
        err instanceof EsphomeError
          ? err
          : new EsphomeError('protocol_error', err instanceof Error ? err.message : String(err));
      this.failAndClose(mapped);
      return;
    }

    for (const out of result.outgoing) {
      this.socket.write(out).catch((err) => {
        const mapped = err instanceof EsphomeError ? err : new EsphomeError('not_reached', String(err));
        this.failAndClose(mapped);
      });
    }

    if (result.becameReady && this.handshakeReadyWaiter) {
      const w = this.handshakeReadyWaiter;
      this.handshakeReadyWaiter = null;
      w.timer.cancel();
      w.resolve();
    }

    for (const msg of result.messages) {
      if (this.closed) break;
      this.dispatchMessage(msg);
    }
  }

  private dispatchMessage(msg: EsphomeWireMessage): void {
    try {
      switch (msg.id) {
        case MSG.HelloResponse: {
          const decoded = decodeHelloResponse(msg.payload);
          if (this.helloWaiter) {
            const w = this.helloWaiter;
            this.helloWaiter = null;
            w.timer.cancel();
            w.resolve(decoded);
          }
          return;
        }
        case MSG.AuthenticationResponse: {
          const decoded = decodeAuthenticationResponse(msg.payload);
          if (decoded.invalidPassword) {
            this.failAndClose(new EsphomeError('wrong_password', 'ESPHome node rejected API password'));
          }
          return;
        }
        case MSG.DeviceInfoResponse: {
          const decoded = decodeDeviceInfoResponse(msg.payload);
          if (this.deviceInfoWaiter) {
            const w = this.deviceInfoWaiter;
            this.deviceInfoWaiter = null;
            w.timer.cancel();
            w.resolve(decoded);
          }
          return;
        }
        case MSG.ListEntitiesDoneResponse: {
          if (this.listEntitiesWaiter) {
            const entry = this.listEntitiesWaiter;
            this.listEntitiesWaiter = null;
            entry.waiter.timer.cancel();
            entry.waiter.resolve(entry.entities);
          }
          return;
        }
        case MSG.PingRequest: {
          this.writeMessage(MSG.PingResponse, EMPTY_PAYLOAD).catch(() => {});
          return;
        }
        case MSG.PingResponse: {
          const w = this.pingWaiters.shift();
          if (w) {
            w.timer.cancel();
            w.resolve();
          }
          return;
        }
        case MSG.GetTimeRequest: {
          const epochSeconds = Math.floor(this.ctx.now() / 1000);
          this.writeMessage(MSG.GetTimeResponse, encodeGetTimeResponse(epochSeconds)).catch(() => {});
          return;
        }
        case MSG.DisconnectRequest: {
          const decoded = decodeDisconnectRequest(msg.payload);
          if (decoded.reason === DisconnectReason.ProvisioningClosed) {
            const err = new EsphomeError(
              'refused',
              'ESPHome provisioning window closed; power-cycle the device and set an encryption key',
              'Provisioning window closed (power-cycle the device to set a key)',
            );
            if (!this.closeError) this.closeError = err;
            this.writeMessage(MSG.DisconnectResponse, EMPTY_PAYLOAD)
              .catch(() => {})
              .finally(() => this.failAndClose(err));
            return;
          }
          // Deep-sleep nodes and restarting nodes send DisconnectRequest before closing.
          this.expectedDisconnect = true;
          this.writeMessage(MSG.DisconnectResponse, EMPTY_PAYLOAD)
            .catch(() => {})
            .finally(() => this.close(true, null));
          return;
        }
        case MSG.DisconnectResponse: {
          this.expectedDisconnect = true;
          this.close(true, null);
          return;
        }
        case MSG.CameraImageResponse: {
          this.handleCameraChunk(msg.payload);
          return;
        }
        default: {
          if (this.listEntitiesWaiter) {
            const entity = decodeListEntityMessage(msg.id, msg.payload);
            if (entity) {
              this.listEntitiesWaiter.entities.push(entity);
              return;
            }
          }
          const state = decodeStateMessage(msg.id, msg.payload);
          if (state) {
            this.callbacks.onState?.(state);
          }
          // Unknown message IDs (bluetooth proxy, voice assistant, future components) are safely ignored.
        }
      }
    } catch (err) {
      // Never let a single malformed message crash or tear down a live session.
      this.ctx.log.warn('esphome: ignoring malformed message', {
        messageId: msg.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private handleCameraChunk(payload: Uint8Array): void {
    const chunk = decodeCameraImageResponse(payload);
    const captureId = `${chunk.deviceId}:${chunk.key}`;
    const entry = this.cameraCaptures.get(captureId);
    if (!entry) return;

    if (chunk.data.length > 0) {
      entry.totalBytes += chunk.data.length;
      if (entry.totalBytes > MAX_CAMERA_IMAGE_BYTES) {
        this.cameraCaptures.delete(captureId);
        for (const w of entry.waiters) {
          w.timer.cancel();
          w.resolve(null);
        }
        return;
      }
      entry.chunks.push(chunk.data);
    }

    if (chunk.done) {
      this.cameraCaptures.delete(captureId);
      const image = new Uint8Array(entry.totalBytes);
      let offset = 0;
      for (const c of entry.chunks) {
        image.set(c, offset);
        offset += c.length;
      }
      for (const w of entry.waiters) {
        w.timer.cancel();
        w.resolve(image.length > 0 ? image : null);
      }
    }
  }

  private failAndClose(err: EsphomeError): void {
    if (!this.closeError) this.closeError = err;
    this.close(false, err);
  }

  private handleClose(): void {
    // Closing mid-Noise-handshake without an explicit MAC-failure reject frame is a connection drop, not a bad key.
    const err =
      this.closeError ??
      (this.handshakeReadyWaiter
        ? new EsphomeError('not_reached', 'Device closed connection during Noise handshake')
        : new EsphomeError('closed', 'ESPHome connection closed'));
    this.close(this.expectedDisconnect, this.expectedDisconnect ? null : err);
  }

  private close(expected: boolean, err: EsphomeError | null): void {
    if (this.closed) return;
    this.closed = true;
    this.ctx.signal.removeEventListener('abort', this.onAbort);
    this.keepaliveTimer?.cancel();
    this.keepaliveTimer = null;

    const rejectErr = err ?? new EsphomeError('closed', 'ESPHome connection closed');

    if (this.handshakeReadyWaiter) {
      const w = this.handshakeReadyWaiter;
      this.handshakeReadyWaiter = null;
      w.timer.cancel();
      w.reject(rejectErr);
    }
    if (this.helloWaiter) {
      const w = this.helloWaiter;
      this.helloWaiter = null;
      w.timer.cancel();
      w.reject(rejectErr);
    }
    if (this.deviceInfoWaiter) {
      const w = this.deviceInfoWaiter;
      this.deviceInfoWaiter = null;
      w.timer.cancel();
      w.reject(rejectErr);
    }
    if (this.listEntitiesWaiter) {
      const entry = this.listEntitiesWaiter;
      this.listEntitiesWaiter = null;
      entry.waiter.timer.cancel();
      entry.waiter.reject(rejectErr);
    }
    while (this.pingWaiters.length > 0) {
      const w = this.pingWaiters.shift() as PendingWaiter<void>;
      w.timer.cancel();
      w.reject(rejectErr);
    }
    for (const entry of this.cameraCaptures.values()) {
      for (const w of entry.waiters) {
        w.timer.cancel();
        w.resolve(null);
      }
    }
    this.cameraCaptures.clear();

    this.socket.destroy();
    this.callbacks.onClose?.({ expected, error: expected ? null : rejectErr });
  }
}
