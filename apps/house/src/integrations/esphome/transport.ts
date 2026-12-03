// TCP transport abstraction and wire framers (Plaintext and Noise_NNpsk0) for ESPHome's native API.
// Decouples socket I/O from protocol logic so tests replay wire frames without real network sockets.
import { Socket } from 'node:net';
import {
  decodeNoisePsk,
  ESPHOME_NOISE_PROLOGUE,
  NoiseError,
  NoiseInitiator,
  type NoiseSessionCiphers,
} from './noise.js';
import { decodeVaruint, encodeVaruint, ProtobufError } from './protobuf.js';

export type EsphomeErrorCode =
  | 'encryption_required'
  | 'wrong_key'
  | 'wrong_password'
  | 'refused'
  | 'not_reached'
  | 'timeout'
  | 'protocol_error'
  | 'closed'
  | 'server_mismatch';

export class EsphomeError extends Error {
  readonly code: EsphomeErrorCode;
  readonly detail: string | null;

  constructor(code: EsphomeErrorCode, message: string, detail: string | null = null) {
    super(message);
    this.code = code;
    this.detail = detail;
    this.name = 'EsphomeError';
  }
}

export interface EsphomeWireMessage {
  id: number;
  payload: Uint8Array;
}

export interface EsphomeSocket {
  write(data: Uint8Array): Promise<void>;
  end(): void;
  destroy(): void;
  onData(handler: (chunk: Uint8Array) => void): void;
  onClose(handler: () => void): void;
  onError(handler: (err: Error) => void): void;
}

export type EsphomeDialer = (
  host: string,
  port: number,
  timeoutMs: number,
  signal: AbortSignal,
) => Promise<EsphomeSocket>;

const MAX_PLAINTEXT_PAYLOAD = 1024 * 1024;
const MAX_NOISE_PAYLOAD = 0xffff - 4 - 16;
const EMPTY_AD = new Uint8Array(0);
const textDecoder = new TextDecoder('utf-8', { fatal: false });

/** Default Node.js TCP dialer backed by `node:net`. */
export const nodeNetDialer: EsphomeDialer = (host, port, timeoutMs, signal) =>
  new Promise<EsphomeSocket>((resolve, reject) => {
    if (signal.aborted) {
      reject(new EsphomeError('closed', 'Aborted before connecting'));
      return;
    }

    const raw = new Socket();
    raw.setNoDelay(true);
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupInit();
      raw.destroy();
      reject(new EsphomeError('timeout', `Timed out connecting to ${host}:${port}`));
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanupInit();
      raw.destroy();
      reject(new EsphomeError('closed', 'Connection aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    const onConnect = () => {
      if (settled) return;
      settled = true;
      cleanupInit();
      resolve(wrapNodeSocket(raw));
    };

    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanupInit();
      raw.destroy();
      const code = (err as NodeJS.ErrnoException).code;
      const errCode: EsphomeErrorCode = code === 'ETIMEDOUT' ? 'timeout' : 'not_reached';
      reject(new EsphomeError(errCode, err.message, err.message.slice(0, 300)));
    };

    const cleanupInit = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      raw.off('connect', onConnect);
      raw.off('error', onError);
    };

    raw.once('connect', onConnect);
    raw.once('error', onError);
    raw.connect(port, host);
  });

function wrapNodeSocket(raw: Socket): EsphomeSocket {
  return {
    write(data) {
      return new Promise<void>((resolve, reject) => {
        if (raw.destroyed || !raw.writable) {
          reject(new EsphomeError('closed', 'Socket is closed'));
          return;
        }
        raw.write(data, (err) => {
          if (err) {
            reject(new EsphomeError('not_reached', err.message, err.message.slice(0, 300)));
          } else {
            resolve();
          }
        });
      });
    },
    end() {
      if (!raw.destroyed) raw.end();
    },
    destroy() {
      if (!raw.destroyed) raw.destroy();
    },
    onData(handler) {
      raw.on('data', (chunk: Buffer) => handler(new Uint8Array(chunk)));
    },
    onClose(handler) {
      raw.on('close', handler);
    },
    onError(handler) {
      raw.on('error', handler);
    },
  };
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Encodes a single ESPHome plaintext frame (`0x00` + varuint length + varuint id + payload). */
export function encodePlaintextFrame(id: number, payload: Uint8Array): Uint8Array {
  const lenBytes = encodeVaruint(payload.length);
  const idBytes = encodeVaruint(id);
  const out = new Uint8Array(1 + lenBytes.length + idBytes.length + payload.length);
  out[0] = 0x00;
  out.set(lenBytes, 1);
  out.set(idBytes, 1 + lenBytes.length);
  out.set(payload, 1 + lenBytes.length + idBytes.length);
  return out;
}

/** Encodes a raw Noise wire frame (`0x01` + uint16be length + body). */
export function encodeNoiseWireFrame(body: Uint8Array): Uint8Array {
  if (body.length > 0xffff) {
    throw new EsphomeError('protocol_error', 'Noise frame exceeds 65535 bytes');
  }
  const out = new Uint8Array(3 + body.length);
  out[0] = 0x01;
  out[1] = (body.length >> 8) & 0xff;
  out[2] = body.length & 0xff;
  out.set(body, 3);
  return out;
}

export interface EsphomeFramer {
  readonly ready: boolean;
  readonly serverName: string | null;
  readonly serverMac: string | null;
  start(): Uint8Array | null;
  feed(chunk: Uint8Array): { outgoing: Uint8Array[]; messages: EsphomeWireMessage[]; becameReady: boolean };
  encodeMessage(id: number, payload: Uint8Array): Uint8Array;
}

/** Plaintext ESPHome native API framer. Detects Noise `0x01` replies and surfaces `encryption_required`. */
export class PlaintextFramer implements EsphomeFramer {
  private buffer: Uint8Array = new Uint8Array(0);
  readonly ready = true;
  readonly serverName = null;
  readonly serverMac = null;

  start(): Uint8Array | null {
    return null;
  }

  feed(chunk: Uint8Array): { outgoing: Uint8Array[]; messages: EsphomeWireMessage[]; becameReady: boolean } {
    this.buffer = concatBytes(this.buffer, chunk);
    const messages: EsphomeWireMessage[] = [];

    while (this.buffer.length > 0) {
      const indicator = this.buffer[0] as number;
      if (indicator === 0x01) {
        // An encrypted ESPHome node responds with a Noise frame (often an explicit reject reason).
        let detail: string | null = null;
        if (this.buffer.length >= 3) {
          const frameLen = ((this.buffer[1] as number) << 8) | (this.buffer[2] as number);
          if (frameLen > 1 && this.buffer.length >= 3 + frameLen && this.buffer[3] === 0x01) {
            detail = textDecoder.decode(this.buffer.subarray(4, 3 + frameLen)).trim() || null;
          }
        }
        throw new EsphomeError('encryption_required', 'Device requires Noise API encryption', detail);
      }
      if (indicator !== 0x00) {
        throw new EsphomeError(
          'protocol_error',
          `Unexpected plaintext frame indicator byte 0x${indicator.toString(16)}`,
        );
      }

      let offset = 1;
      let lenDecoded: { value: number; bytesRead: number } | null;
      let idDecoded: { value: number; bytesRead: number } | null;
      try {
        lenDecoded = decodeVaruint(this.buffer, offset);
        if (!lenDecoded) break;
        offset += lenDecoded.bytesRead;
        idDecoded = decodeVaruint(this.buffer, offset);
        if (!idDecoded) break;
        offset += idDecoded.bytesRead;
      } catch (err) {
        const msg = err instanceof ProtobufError ? err.message : 'Malformed plaintext frame header';
        throw new EsphomeError('protocol_error', msg);
      }

      if (lenDecoded.value > MAX_PLAINTEXT_PAYLOAD) {
        throw new EsphomeError('protocol_error', `Plaintext payload too large (${lenDecoded.value} bytes)`);
      }

      const frameEnd = offset + lenDecoded.value;
      if (this.buffer.length < frameEnd) break;

      const payload = new Uint8Array(this.buffer.subarray(offset, frameEnd));
      this.buffer = this.buffer.subarray(frameEnd);
      messages.push({ id: idDecoded.value, payload });
    }

    return { outgoing: [], messages, becameReady: false };
  }

  encodeMessage(id: number, payload: Uint8Array): Uint8Array {
    return encodePlaintextFrame(id, payload);
  }
}

export interface NoiseServerHello {
  protocol: number;
  serverName: string | null;
  serverMac: string | null;
}

/** Parses an ESPHome Noise ServerHello body (`[0x01, name\0, mac\0]`). */
export function parseNoiseServerHello(body: Uint8Array): NoiseServerHello {
  if (body.length < 1) {
    throw new EsphomeError('protocol_error', 'Empty Noise server hello');
  }
  const protocol = body[0] as number;
  if (protocol !== 0x01) {
    // Some servers send 0x01 + ASCII reason if rejecting immediately, wait: protocol 0x01 is Noise_NNpsk0.
    throw new EsphomeError('protocol_error', `Unsupported Noise protocol version ${protocol}`);
  }
  let serverName: string | null = null;
  let serverMac: string | null = null;
  if (body.length > 1) {
    const firstNull = body.indexOf(0, 1);
    if (firstNull > 1) {
      serverName = textDecoder.decode(body.subarray(1, firstNull)) || null;
      const macStart = firstNull + 1;
      if (macStart < body.length) {
        const secondNull = body.indexOf(0, macStart);
        const macEnd = secondNull >= 0 ? secondNull : body.length;
        if (macEnd > macStart) {
          serverMac = textDecoder.decode(body.subarray(macStart, macEnd)) || null;
        }
      }
    }
  }
  return { protocol, serverName, serverMac };
}

function normalizeMacHex(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '');
}

/** Noise_NNpsk0_25519_ChaChaPoly_SHA256 ESPHome framer with streaming handshake & transport decryption. */
export class NoiseFramer implements EsphomeFramer {
  private buffer: Uint8Array = new Uint8Array(0);
  private state: 'init' | 'hello' | 'handshake' | 'ready' = 'init';
  private readonly initiator: NoiseInitiator;
  private readonly expectedServerName: string | null;
  private readonly expectedMac: string | null;
  private ciphers: NoiseSessionCiphers | null = null;
  serverName: string | null = null;
  serverMac: string | null = null;

  constructor(
    encryptionKeyBase64: string,
    expectedServerName: string | null = null,
    expectedMac: string | null = null,
  ) {
    const psk = decodeNoisePsk(encryptionKeyBase64);
    if (!psk) {
      throw new EsphomeError('wrong_key', 'Encryption key must be a 32-byte base64 string');
    }
    this.initiator = new NoiseInitiator(psk, ESPHOME_NOISE_PROLOGUE);
    this.expectedServerName = expectedServerName;
    const normMac = expectedMac ? normalizeMacHex(expectedMac) : '';
    this.expectedMac = normMac.length === 12 ? normMac : null;
  }

  get ready(): boolean {
    return this.state === 'ready';
  }

  start(): Uint8Array {
    if (this.state !== 'init') {
      throw new EsphomeError('protocol_error', 'Noise handshake already started');
    }
    this.state = 'hello';
    // Empty ClientHello frame; its 2-byte length (0x0000) is part of ESPHOME_NOISE_PROLOGUE.
    return encodeNoiseWireFrame(new Uint8Array(0));
  }

  feed(chunk: Uint8Array): { outgoing: Uint8Array[]; messages: EsphomeWireMessage[]; becameReady: boolean } {
    this.buffer = concatBytes(this.buffer, chunk);
    const outgoing: Uint8Array[] = [];
    const messages: EsphomeWireMessage[] = [];
    let becameReady = false;

    while (this.buffer.length >= 3) {
      const indicator = this.buffer[0] as number;
      if (indicator !== 0x01) {
        throw new EsphomeError(
          'protocol_error',
          indicator === 0x00
            ? 'Device answered in plaintext instead of Noise encryption'
            : `Unexpected Noise frame indicator byte 0x${indicator.toString(16)}`,
        );
      }

      const frameLen = ((this.buffer[1] as number) << 8) | (this.buffer[2] as number);
      if (this.buffer.length < 3 + frameLen) break;

      const body = new Uint8Array(this.buffer.subarray(3, 3 + frameLen));
      this.buffer = this.buffer.subarray(3 + frameLen);

      if (this.state === 'hello') {
        const hello = parseNoiseServerHello(body);
        this.serverName = hello.serverName;
        this.serverMac = hello.serverMac;
        if (this.expectedMac && hello.serverMac) {
          const actualMac = normalizeMacHex(hello.serverMac);
          if (actualMac && actualMac !== this.expectedMac) {
            throw new EsphomeError(
              'server_mismatch',
              `Expected node MAC ${this.expectedMac} but reached ${actualMac}`,
            );
          }
        }
        if (this.expectedServerName && hello.serverName && hello.serverName !== this.expectedServerName) {
          throw new EsphomeError(
            'server_mismatch',
            `Expected node ${this.expectedServerName} but reached ${hello.serverName}`,
          );
        }
        const m1 = this.initiator.writeMessage1();
        const hsPayload = new Uint8Array(1 + m1.length);
        hsPayload[0] = 0x00;
        hsPayload.set(m1, 1);
        outgoing.push(encodeNoiseWireFrame(hsPayload));
        this.state = 'handshake';
      } else if (this.state === 'handshake') {
        if (body.length < 1) {
          throw new EsphomeError('refused', 'Empty Noise handshake reply', null);
        }
        const status = body[0] as number;
        const rest = body.subarray(1);
        if (status !== 0x00) {
          const reason = textDecoder.decode(rest).trim() || null;
          if (reason?.toLowerCase() === 'handshake mac failure') {
            throw new EsphomeError('wrong_key', reason, reason);
          }
          throw new EsphomeError('refused', reason ?? 'Noise handshake refused by device', reason);
        }
        try {
          this.initiator.readMessage2(rest);
          this.ciphers = this.initiator.split();
        } catch (err) {
          const detail = err instanceof NoiseError ? err.message : null;
          const code =
            err instanceof NoiseError && err.reason === 'mac_failure' ? 'wrong_key' : 'protocol_error';
          throw new EsphomeError(code, 'Noise handshake verification failed', detail);
        }
        this.state = 'ready';
        becameReady = true;
      } else if (this.state === 'ready' && this.ciphers) {
        let plain: Uint8Array;
        try {
          plain = this.ciphers.decryptor.decryptWithAd(EMPTY_AD, body);
        } catch (err) {
          const detail = err instanceof NoiseError ? err.message : null;
          throw new EsphomeError('protocol_error', 'Failed to decrypt Noise frame', detail);
        }
        if (plain.length < 4) {
          throw new EsphomeError('protocol_error', 'Decrypted Noise message shorter than 4 bytes');
        }
        const id = ((plain[0] as number) << 8) | (plain[1] as number);
        const payloadLen = ((plain[2] as number) << 8) | (plain[3] as number);
        if (4 + payloadLen > plain.length) {
          throw new EsphomeError('protocol_error', 'Decrypted Noise message length exceeds frame');
        }
        messages.push({ id, payload: plain.subarray(4, 4 + payloadLen) });
      }
    }

    return { outgoing, messages, becameReady };
  }

  encodeMessage(id: number, payload: Uint8Array): Uint8Array {
    if (this.state !== 'ready' || !this.ciphers) {
      throw new EsphomeError('closed', 'Noise session is not ready');
    }
    if (payload.length > MAX_NOISE_PAYLOAD) {
      throw new EsphomeError('protocol_error', `Noise payload too large (${payload.length} bytes)`);
    }
    const plain = new Uint8Array(4 + payload.length);
    plain[0] = (id >> 8) & 0xff;
    plain[1] = id & 0xff;
    plain[2] = (payload.length >> 8) & 0xff;
    plain[3] = payload.length & 0xff;
    plain.set(payload, 4);
    const encrypted = this.ciphers.encryptor.encryptWithAd(EMPTY_AD, plain);
    return encodeNoiseWireFrame(encrypted);
  }
}

/**
 * Sends a single Noise ClientHello (`0x01 0x00 0x00`) to check whether a node speaks Noise encryption
 * and read its advertised name and MAC from ServerHello without needing the encryption key yet.
 */
export async function probeNoiseServerHello(
  host: string,
  port: number,
  timeoutMs: number,
  signal: AbortSignal,
  dialer: EsphomeDialer = nodeNetDialer,
  scheduleTimeout: (fn: () => void, ms: number) => { cancel(): void } = (fn, ms) => {
    const id = setTimeout(fn, ms);
    return { cancel: () => clearTimeout(id) };
  },
): Promise<NoiseServerHello | null> {
  const socket = await dialer(host, port, timeoutMs, signal);
  return new Promise<NoiseServerHello | null>((resolve, reject) => {
    let buffer: Uint8Array = new Uint8Array(0);
    let done = false;
    const timer = scheduleTimeout(() => {
      finish(() =>
        reject(new EsphomeError('timeout', `Timed out waiting for Noise hello from ${host}:${port}`)),
      );
    }, timeoutMs);
    const onAbort = () => finish(() => reject(new EsphomeError('closed', 'Aborted')));
    signal.addEventListener('abort', onAbort, { once: true });

    const finish = (cb: () => void) => {
      if (done) return;
      done = true;
      timer.cancel();
      signal.removeEventListener('abort', onAbort);
      socket.destroy();
      cb();
    };

    socket.onData((chunk) => {
      if (done) return;
      buffer = concatBytes(buffer, chunk);
      if (buffer.length < 3) return;
      if (buffer[0] !== 0x01) {
        finish(() => resolve(null));
        return;
      }
      const len = ((buffer[1] as number) << 8) | (buffer[2] as number);
      if (buffer.length < 3 + len) return;
      const body = buffer.subarray(3, 3 + len);
      try {
        const hello = parseNoiseServerHello(body);
        finish(() => resolve(hello));
      } catch {
        finish(() => resolve(null));
      }
    });
    socket.onClose(() => finish(() => resolve(null)));
    socket.onError(() => finish(() => resolve(null)));

    socket.write(encodeNoiseWireFrame(new Uint8Array(0))).catch(() => finish(() => resolve(null)));
  });
}
