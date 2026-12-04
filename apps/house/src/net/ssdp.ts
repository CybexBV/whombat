// Shared SSDP M-SEARCH discovery helper built on `node:dgram` (no native modules).
//
// Binds the FIRST port of the fixed listener block (`21000` of `21000-21049` on the appliance), never port 0,
// so unicast replies to multicast `M-SEARCH` probes pass the house service's default-drop inbound firewall.
// Joins `239.255.255.250` and transmits `M-SEARCH` on every home-network IPv4 interface.
import { createSocket, type Socket } from 'node:dgram';
import type { SsdpReply } from '../integrations/integration.js';
import { listHomeIpv4Addresses } from './interfaces.js';

export const SSDP_ADDR = '239.255.255.250';
export const SSDP_PORT = 1900;

/**
 * Default fixed UDP port for SSDP M-SEARCH unicast replies: the first port of the appliance's `21000–21049`
 * listener block (integration instances receive `21001–21049`).
 */
export const HOUSE_SSDP_LOCAL_PORT = 21000;

/** Builds an SSDP M-SEARCH datagram for `searchTarget`. */
export function buildSsdpSearch(searchTarget: string, mxSeconds: number): Buffer {
  const mx = Math.max(1, Math.min(5, Math.floor(mxSeconds)));
  const payload = [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
    'MAN: "ssdp:discover"',
    `MX: ${mx}`,
    `ST: ${searchTarget}`,
    '',
    '',
  ].join('\r\n');
  return Buffer.from(payload, 'utf8');
}

/** Parses one HTTP-style SSDP UDP reply into `SsdpReply`, or null if incomplete/non-200. */
export function parseSsdpReply(raw: string, remoteAddress: string): SsdpReply | null {
  const lines = raw.split(/\r?\n/);
  const statusLine = lines[0]?.trim() ?? '';
  if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) return null;

  const headers: Record<string, string> = {};
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key) headers[key] = val;
  }

  const location = headers.location;
  const usn = headers.usn;
  const st = headers.st;
  if (!location || !usn || !st) return null;

  return {
    location,
    usn,
    st,
    server: headers.server ?? null,
    address: remoteAddress,
  };
}

/**
 * Shared SSDP M-SEARCH client bound to a fixed declared port (the first port of `WHOMBAT_HOUSE_LISTEN_PORTS`,
 * default `21000`; never port 0), joining `239.255.255.250` and sending queries across every home-network IPv4
 * interface.
 */
export class SsdpSearcher {
  readonly localPort: number;
  readonly #listInterfaces: () => string[];
  readonly #listeners = new Set<(reply: SsdpReply) => void>();
  #socket: Socket | null = null;
  #opening: Promise<Socket | null> | null = null;
  #joinedInterfaces = new Set<string>();
  #closed = false;

  constructor(options: { localPort?: number; listInterfaces?: () => string[] } = {}) {
    const port = options.localPort ?? HOUSE_SSDP_LOCAL_PORT;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error(
        `SsdpSearcher requires a fixed non-ephemeral local port in 1024-65535 (got ${String(port)}).`,
      );
    }
    this.localPort = port;
    this.#listInterfaces = options.listInterfaces ?? listHomeIpv4Addresses;
  }

  refreshInterfaces(): void {
    if (!this.#socket || this.#closed) return;
    this.#joinMulticastInterfaces(this.#socket);
  }

  #joinMulticastInterfaces(socket: Socket): string[] {
    const ifaces = this.#listInterfaces();
    if (ifaces.length === 0) {
      if (!this.#joinedInterfaces.has('default')) {
        try {
          socket.addMembership(SSDP_ADDR);
          this.#joinedInterfaces.add('default');
        } catch {
          // Sandbox or host without multicast route.
        }
      }
      return [];
    }
    for (const addr of ifaces) {
      if (this.#joinedInterfaces.has(addr)) continue;
      try {
        socket.addMembership(SSDP_ADDR, addr);
        this.#joinedInterfaces.add(addr);
      } catch {
        // Continue joining remaining interfaces.
      }
    }
    return ifaces;
  }

  async #ensureSocket(): Promise<Socket | null> {
    if (this.#closed) return null;
    if (this.#socket) {
      this.#joinMulticastInterfaces(this.#socket);
      return this.#socket;
    }
    if (this.#opening) return this.#opening;

    this.#opening = new Promise<Socket | null>((resolve) => {
      const socket = createSocket({ type: 'udp4', reuseAddr: true });
      let settled = false;
      const done = (result: Socket | null) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      socket.on('error', () => {
        if (this.#socket === socket) {
          this.#socket = null;
          this.#joinedInterfaces.clear();
        }
        try {
          socket.close();
        } catch {
          // Already closed.
        }
        done(null);
      });

      socket.on('message', (msg, rinfo) => {
        const parsed = parseSsdpReply(msg.toString('utf8'), rinfo.address);
        if (!parsed) return;
        for (const fn of this.#listeners) fn(parsed);
      });

      socket.bind(this.localPort, () => {
        if (this.#closed) {
          try {
            socket.close();
          } catch {
            // Already closed.
          }
          done(null);
          return;
        }
        try {
          socket.setMulticastTTL(2);
        } catch {
          // Optional flag may fail in restricted sandboxes.
        }
        this.#socket = socket;
        this.#joinMulticastInterfaces(socket);
        socket.unref?.();
        done(socket);
      });
    }).finally(() => {
      this.#opening = null;
    });

    return this.#opening;
  }

  /** Sends an SSDP M-SEARCH for `searchTarget` on every home-network IPv4 interface and collects replies. */
  async search(searchTarget: string, waitMs: number, signal: AbortSignal): Promise<SsdpReply[]> {
    if (signal.aborted || this.#closed) return [];
    const trimmed = searchTarget.trim();
    if (!trimmed) return [];

    const socket = await this.#ensureSocket();
    if (!socket || signal.aborted || this.#closed) return [];

    const replies = new Map<string, SsdpReply>();
    const onReply = (parsed: SsdpReply) => {
      const key = `${parsed.usn}|${parsed.location}`;
      if (!replies.has(key)) replies.set(key, parsed);
    };
    this.#listeners.add(onReply);

    const mx = Math.max(1, Math.min(5, Math.ceil(waitMs / 1000)));
    const packet = buildSsdpSearch(trimmed, mx);
    const ifaces = this.#joinMulticastInterfaces(socket);
    if (ifaces.length > 0) {
      for (const addr of ifaces) {
        try {
          socket.setMulticastInterface(addr);
          socket.send(packet, SSDP_PORT, SSDP_ADDR);
        } catch {
          // Continue sending on remaining interfaces.
        }
      }
    } else {
      try {
        socket.send(packet, SSDP_PORT, SSDP_ADDR);
      } catch {
        // Ignore send failure on hosts without multicast.
      }
    }

    return new Promise<SsdpReply[]>((resolve) => {
      let done = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        this.#listeners.delete(onReply);
        resolve([...replies.values()]);
      };
      signal.addEventListener('abort', finish, { once: true });
      timer = setTimeout(finish, Math.max(50, waitMs));
      timer.unref?.();
    });
  }

  close(): void {
    this.#closed = true;
    this.#listeners.clear();
    this.#joinedInterfaces.clear();
    const socket = this.#socket;
    this.#socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
  }
}
