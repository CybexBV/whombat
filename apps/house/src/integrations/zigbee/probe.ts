// TCP coordinator reachability probe and TI Z-Stack ZNP UNPI frame helpers.
// Used during setup to confirm a network coordinator or serial-bridged USB stick answers before saving config.
import { Socket } from 'node:net';
import type { ZigbeeAdapterKind, ZigbeeProbeResult } from './types.js';

const UNPI_SOF = 0xfe;
const ZNP_TYPE_SREQ = 0x01;
const ZNP_TYPE_SRSP = 0x03;
const ZNP_SUBSYS_SYS = 0x01;
const ZNP_CMD_SYS_PING = 0x01;

/** Computes the XOR frame check sequence over length, cmd0, cmd1 and data bytes (TI ZNP UNPI spec). */
export function znpChecksum(bytes: Uint8Array): number {
  let fcs = 0;
  for (const b of bytes) fcs ^= b;
  return fcs;
}

/** Builds a TI Z-Stack ZNP UNPI frame (`FE len cmd0 cmd1 ...data fcs`). */
export function encodeZnpFrame(
  type: number,
  subsystem: number,
  commandId: number,
  data: Uint8Array = new Uint8Array(),
): Buffer {
  const cmd0 = ((type << 5) & 0xe0) | (subsystem & 0x1f);
  const body = Buffer.alloc(3 + data.length);
  body[0] = data.length;
  body[1] = cmd0;
  body[2] = commandId;
  if (data.length > 0) body.set(data, 3);
  const fcs = znpChecksum(body);
  return Buffer.concat([Buffer.from([UNPI_SOF]), body, Buffer.from([fcs])]);
}

/** Pre-encoded ZNP `SYS:ping` SREQ frame (`FE 00 21 01 20`). */
export const ZNP_SYS_PING_FRAME = encodeZnpFrame(ZNP_TYPE_SREQ, ZNP_SUBSYS_SYS, ZNP_CMD_SYS_PING);

/** Parses a complete TI Z-Stack ZNP UNPI frame from a buffer, returning null if incomplete or invalid. */
export function decodeZnpFrame(buf: Uint8Array): {
  type: number;
  subsystem: number;
  commandId: number;
  data: Buffer;
} | null {
  const sofIdx = buf.indexOf(UNPI_SOF);
  if (sofIdx < 0 || buf.length - sofIdx < 5) return null;
  const len = buf[sofIdx + 1] ?? 0;
  const frameLen = 4 + len + 1;
  if (buf.length - sofIdx < frameLen) return null;
  const body = buf.subarray(sofIdx + 1, sofIdx + 4 + len);
  const expectedFcs = znpChecksum(body);
  if (buf[sofIdx + 4 + len] !== expectedFcs) return null;
  const cmd0 = buf[sofIdx + 2] ?? 0;
  return {
    type: (cmd0 & 0xe0) >> 5,
    subsystem: cmd0 & 0x1f,
    commandId: buf[sofIdx + 3] ?? 0,
    data: Buffer.from(buf.subarray(sofIdx + 4, sofIdx + 4 + len)),
  };
}

/** Returns true when `buf` contains a valid ZNP `SYS:ping` SRSP (`FE 02 61 01 <capLo> <capHi> <fcs>`). */
export function isZnpPingResponse(buf: Uint8Array): boolean {
  const frame = decodeZnpFrame(buf);
  return (
    frame !== null &&
    frame.type === ZNP_TYPE_SRSP &&
    frame.subsystem === ZNP_SUBSYS_SYS &&
    frame.commandId === ZNP_CMD_SYS_PING &&
    frame.data.length >= 2
  );
}

export class ZigbeeProbeError extends Error {
  readonly code: 'not_reached' | 'timed_out';
  constructor(code: 'not_reached' | 'timed_out', message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Verifies TCP reachability of a network coordinator or serial-bridged USB stick.
 * For Z-Stack coordinators, sends a non-destructive `SYS:ping` frame after connect and recognises its SRSP
 * within a brief window without resetting or disturbing an active network.
 */
export async function probeZigbeeTcp(
  host: string,
  port: number,
  options: { adapter: ZigbeeAdapterKind; timeoutMs: number; signal?: AbortSignal },
): Promise<ZigbeeProbeResult> {
  const { adapter, timeoutMs, signal } = options;
  if (signal?.aborted) {
    throw new ZigbeeProbeError('timed_out', 'Setup aborted.');
  }

  return await new Promise<ZigbeeProbeResult>((resolve, reject) => {
    const socket = new Socket();
    let settled = false;
    let connected = false;
    let rx = Buffer.alloc(0);

    const cleanup = () => {
      clearTimeout(connectTimer);
      clearTimeout(pingTimer);
      signal?.removeEventListener('abort', onAbort);
      socket.removeAllListeners();
      socket.destroy();
    };

    const fail = (code: 'not_reached' | 'timed_out', message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ZigbeeProbeError(code, message));
    };

    const succeed = (result: ZigbeeProbeResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => fail('timed_out', 'Setup aborted.');
    signal?.addEventListener('abort', onAbort, { once: true });

    let pingTimer: ReturnType<typeof setTimeout> | undefined;
    const connectTimer = setTimeout(() => {
      if (!connected) {
        fail('timed_out', `Timed out connecting to ${host}:${port}.`);
      }
    }, timeoutMs);

    socket.once('error', (err) => {
      if (!connected) {
        fail('not_reached', err.message || `Could not reach ${host}:${port}.`);
      } else {
        succeed({ reachable: true });
      }
    });

    socket.on('data', (chunk) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      rx = Buffer.concat([rx, buf]);
      if (isZnpPingResponse(rx)) {
        succeed({ reachable: true, detectedAdapter: 'zstack' });
      }
    });

    socket.once('connect', () => {
      connected = true;
      clearTimeout(connectTimer);
      if (adapter === 'zstack') {
        socket.write(ZNP_SYS_PING_FRAME);
        // If a real Z-Stack coordinator answers SYS:ping we confirm immediately; otherwise TCP reachability succeeds.
        pingTimer = setTimeout(() => succeed({ reachable: true }), Math.min(400, timeoutMs));
      } else {
        succeed({ reachable: true });
      }
    });

    socket.connect(port, host);
  });
}
