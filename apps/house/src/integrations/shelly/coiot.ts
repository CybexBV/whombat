// Shelly Gen1 CoIoT v2 multicast parser and shared, ref-counted UDP socket hub (224.0.1.187:5683).
// Multicast bind or membership errors degrade cleanly to HTTP polling without affecting any instance.
import dgram from 'node:dgram';
import type { IntegrationContext } from '../integration.js';
import { normalizeMac } from './models.js';
import type { CoIotPacket, ShellyCoIotHub } from './types.js';

export const COIOT_MULTICAST_ADDR = '224.0.1.187';
export const COIOT_PORT = 5683;

const COAP_CODE_STATUS = 0x1e; // CoIoT status broadcast (0.30)
const COAP_CODE_CONTENT = 0x45; // CoAP Content response (2.05)
const COIOT_OPT_GLOBAL_DEVID = 3332;
const COIOT_OPT_STATUS_VALIDITY = 3412;
const COIOT_OPT_STATUS_SERIAL = 3420;

function readUintBE(buf: Uint8Array, offset: number, length: number): number | null {
  if (length <= 0 || length > 4 || offset + length > buf.length) return null;
  let value = 0;
  for (let i = 0; i < length; i++) {
    value = value * 256 + (buf[offset + i] ?? 0);
  }
  return value;
}

/**
 * Parses a raw CoAP/CoIoT UDP datagram from a Shelly Gen1 device.
 * Returns null for non-CoIoT, truncated, or malformed packets without throwing.
 */
export function parseCoIotPacket(buf: Uint8Array): CoIotPacket | null {
  if (buf.length < 4) return null;
  const first = buf[0] ?? 0;
  const version = (first >> 6) & 0x03;
  const tkl = first & 0x0f;
  const code = buf[1] ?? 0;
  if (version !== 1 || tkl > 8) return null;
  if (code !== COAP_CODE_STATUS && code !== COAP_CODE_CONTENT) return null;

  let pos = 4 + tkl;
  if (pos > buf.length) return null;

  let optNumber = 0;
  let devIdRaw: string | null = null;
  let validity: number | null = null;
  let serial: number | null = null;

  while (pos < buf.length) {
    const marker = buf[pos] ?? 0;
    if (marker === 0xff) {
      pos += 1;
      break;
    }
    pos += 1;

    let delta = (marker >> 4) & 0x0f;
    let length = marker & 0x0f;

    if (delta === 13) {
      if (pos >= buf.length) return null;
      delta = 13 + (buf[pos] ?? 0);
      pos += 1;
    } else if (delta === 14) {
      if (pos + 1 >= buf.length) return null;
      delta = 269 + (((buf[pos] ?? 0) << 8) | (buf[pos + 1] ?? 0));
      pos += 2;
    } else if (delta === 15) {
      return null;
    }

    if (length === 13) {
      if (pos >= buf.length) return null;
      length = 13 + (buf[pos] ?? 0);
      pos += 1;
    } else if (length === 14) {
      if (pos + 1 >= buf.length) return null;
      length = 269 + (((buf[pos] ?? 0) << 8) | (buf[pos + 1] ?? 0));
      pos += 2;
    } else if (length === 15) {
      return null;
    }

    if (pos + length > buf.length) return null;
    optNumber += delta;

    if (optNumber === COIOT_OPT_GLOBAL_DEVID) {
      devIdRaw = Buffer.from(buf.subarray(pos, pos + length)).toString('utf8');
    } else if (optNumber === COIOT_OPT_STATUS_VALIDITY) {
      validity = readUintBE(buf, pos, length);
    } else if (optNumber === COIOT_OPT_STATUS_SERIAL) {
      serial = readUintBE(buf, pos, length);
    }
    pos += length;
  }

  if (!devIdRaw || pos >= buf.length) return null;
  const parts = devIdRaw.split('#');
  if (parts.length < 3) return null;
  const deviceType = parts[0]?.trim() ?? '';
  const mac = normalizeMac(parts[1] ?? '');
  const protocolVersion = Number.parseInt(parts[2] ?? '', 10);
  if (!deviceType || !mac || !Number.isFinite(protocolVersion)) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(buf.subarray(pos)).toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const gRaw = (payload as Record<string, unknown>).G;
  if (!Array.isArray(gRaw)) return null;

  const values: [number, number, number | string][] = [];
  for (const item of gRaw) {
    if (!Array.isArray(item) || item.length < 3) continue;
    const ch = item[0];
    const id = item[1];
    const val = item[2];
    if (
      typeof ch === 'number' &&
      Number.isFinite(ch) &&
      typeof id === 'number' &&
      Number.isFinite(id) &&
      (typeof val === 'number' || typeof val === 'string')
    ) {
      values.push([ch, id, val]);
    }
  }

  return { deviceType, mac, protocolVersion, validity, serial, values };
}

/** Converts a CoIoT status validity option value into seconds (CoIoT v2 encoding). */
export function parseCoIotValiditySec(validity: number | null): number | null {
  if (validity === null || validity <= 0) return null;
  // Bit 0 clear: tenths of a second; bit 0 set: 4-second units.
  const units = validity >> 1;
  if (units <= 0) return null;
  return (validity & 1) === 1 ? units * 4 : Math.max(1, Math.round(units / 10));
}

interface SharedHubState {
  socket: dgram.Socket | null;
  subscribers: Map<string, Set<(packet: CoIotPacket) => void>>;
  failed: boolean;
}

const sharedState: SharedHubState = {
  socket: null,
  subscribers: new Map(),
  failed: false,
};

function closeSharedSocket(): void {
  const sock = sharedState.socket;
  sharedState.socket = null;
  if (!sock) return;
  try {
    sock.dropMembership(COIOT_MULTICAST_ADDR);
  } catch {
    // Ignore membership drop errors when socket was never bound or already closed.
  }
  try {
    sock.close();
  } catch {
    // Ignore double-close.
  }
}

function ensureSharedSocket(log: IntegrationContext['log']): void {
  if (sharedState.socket || sharedState.failed) return;
  try {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sharedState.socket = sock;
    sock.on('error', (err) => {
      log.warn('Shelly CoIoT listener unavailable; falling back to HTTP polling', {
        error: err.message,
      });
      sharedState.failed = true;
      closeSharedSocket();
    });
    sock.on('message', (msg) => {
      const packet = parseCoIotPacket(msg);
      if (!packet) return;
      const listeners = sharedState.subscribers.get(packet.mac);
      if (!listeners) return;
      for (const fn of listeners) {
        try {
          fn(packet);
        } catch {
          // Never let one subscriber error disrupt another Gen1 device.
        }
      }
    });
    sock.bind(COIOT_PORT, () => {
      try {
        sock.addMembership(COIOT_MULTICAST_ADDR);
      } catch (err) {
        log.warn('Shelly CoIoT multicast join failed; falling back to HTTP polling', {
          error: err instanceof Error ? err.message : String(err),
        });
        sharedState.failed = true;
        closeSharedSocket();
      }
    });
  } catch (err) {
    log.warn('Shelly CoIoT socket open failed; falling back to HTTP polling', {
      error: err instanceof Error ? err.message : String(err),
    });
    sharedState.failed = true;
    closeSharedSocket();
  }
}

/** Returns the process-wide ref-counted Gen1 CoIoT multicast hub. */
export function getSharedCoIotHub(log: IntegrationContext['log']): ShellyCoIotHub {
  return {
    subscribe(mac, onPacket) {
      const key = normalizeMac(mac) ?? mac.toUpperCase();
      let set = sharedState.subscribers.get(key);
      if (!set) {
        set = new Set();
        sharedState.subscribers.set(key, set);
      }
      set.add(onPacket);
      ensureSharedSocket(log);
      return () => {
        const current = sharedState.subscribers.get(key);
        if (current) {
          current.delete(onPacket);
          if (current.size === 0) sharedState.subscribers.delete(key);
        }
        if (sharedState.subscribers.size === 0) {
          closeSharedSocket();
          sharedState.failed = false;
        }
      };
    },
  };
}
