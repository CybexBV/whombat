// Shelly Gen1 CoIoT v2 multicast parser and shared, ref-counted UDP socket hub (224.0.1.187:5683).
// Multicast is joined on every home-network IPv4 interface; bind or membership errors degrade cleanly
// to HTTP polling without affecting any instance.
import dgram from 'node:dgram';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';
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

/** Converts a CoIoT status validity option value into seconds (LSB 0: value / 10 s; LSB 1: value * 4 s). */
export function parseCoIotValiditySec(validity: number | null): number | null {
  if (validity === null || validity <= 0) return null;
  return (validity & 1) === 1 ? validity * 4 : Math.max(1, Math.round(validity / 10));
}

/** True when `address` is a local home-network IPv4 address (RFC 1918 private or non-metadata link-local). */
export function isHomeNetworkIpv4(address: string): boolean {
  const parts = address.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number.parseInt(p, 10) : -1));
  const [a = -1, b = -1, c = -1, d = -1] = nums;
  if (nums.some((n) => n < 0 || n > 255)) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  // Link-local excluding cloud metadata (169.254.169.254).
  if (a === 169 && b === 254 && !(c === 169 && d === 254)) return true;
  return false;
}

/** Lists all non-internal home-network IPv4 interface addresses for joining CoIoT multicast. */
export function homeNetworkIpv4Addresses(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  const seen = new Set<string>();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal) continue;
      if (entry.family !== 'IPv4' && (entry.family as unknown) !== 4) continue;
      if (isHomeNetworkIpv4(entry.address)) seen.add(entry.address);
    }
  }
  return [...seen];
}

interface SharedHubState {
  socket: dgram.Socket | null;
  subscribers: Map<string, Set<(packet: CoIotPacket) => void>>;
  /** Interface IPv4 addresses joined to `COIOT_MULTICAST_ADDR` (`''` denotes OS default interface). */
  joinedInterfaces: string[];
  failed: boolean;
}

const sharedState: SharedHubState = {
  socket: null,
  subscribers: new Map(),
  joinedInterfaces: [],
  failed: false,
};

function closeSharedSocket(): void {
  const sock = sharedState.socket;
  const joined = sharedState.joinedInterfaces;
  sharedState.socket = null;
  sharedState.joinedInterfaces = [];
  if (!sock) return;
  for (const addr of joined) {
    try {
      if (addr) sock.dropMembership(COIOT_MULTICAST_ADDR, addr);
      else sock.dropMembership(COIOT_MULTICAST_ADDR);
    } catch {
      // Ignore membership drop errors when socket was never bound or already closed.
    }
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
      try {
        const packet = parseCoIotPacket(msg);
        if (!packet) return;
        const listeners = sharedState.subscribers.get(packet.mac);
        if (!listeners) return;
        for (const fn of listeners) {
          try {
            fn(packet);
          } catch (err) {
            log.warn('Shelly CoIoT subscriber failed', {
              mac: packet.mac,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      } catch (err) {
        log.warn('Shelly CoIoT datagram handler failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
    // Bind explicitly to declared UDP port 5683 and join multicast on every home-network IPv4 interface.
    sock.bind(COIOT_PORT, () => {
      const addrs = homeNetworkIpv4Addresses();
      let lastErr: unknown = null;
      for (const addr of addrs) {
        try {
          sock.addMembership(COIOT_MULTICAST_ADDR, addr);
          sharedState.joinedInterfaces.push(addr);
        } catch (err) {
          lastErr = err;
        }
      }
      if (sharedState.joinedInterfaces.length === 0) {
        try {
          sock.addMembership(COIOT_MULTICAST_ADDR);
          sharedState.joinedInterfaces.push('');
        } catch (err) {
          lastErr = err;
          log.warn('Shelly CoIoT multicast join failed; falling back to HTTP polling', {
            error: lastErr instanceof Error ? lastErr.message : String(lastErr),
          });
          sharedState.failed = true;
          closeSharedSocket();
        }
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
