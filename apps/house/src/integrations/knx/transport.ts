// Socket abstraction for KNXnet/IP UDP and TCP transports, plus the default Node implementation.
// Tests inject a fake KnxTransportFactory so every wire frame, timer, and failure mode runs in memory.
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';

export interface KnxUdpSocket {
  localAddress(): { host: string; port: number };
  /** Local IPv4+port on the same subnet as `peerHost`, or `{ host: '0.0.0.0', port: 0 }` (KNX route-back) when off-subnet. */
  localAddressForPeer?(peerHost: string): { host: string; port: number };
  /** All home-network IPv4 addresses bound to this socket's port (for multi-homed discovery announcements). */
  localAddresses?(): { host: string; port: number }[];
  /** Selects the outgoing interface for multicast datagrams on multi-homed hosts. */
  setMulticastInterface?(ifaceAddress: string): void;
  send(data: Uint8Array, port: number, host: string): Promise<void>;
  onMessage(handler: (data: Uint8Array, rinfo: { address: string; port: number }) => void): void;
  onError(handler: (err: Error) => void): void;
  close(): void;
}

export interface KnxTcpSocket {
  write(data: Uint8Array): Promise<void>;
  onData(handler: (chunk: Uint8Array) => void): void;
  onClose(handler: (hadError: boolean) => void): void;
  onError(handler: (err: Error) => void): void;
  close(): void;
}

export interface KnxUdpOpenOptions {
  port?: number;
  multicastGroup?: string;
  broadcast?: boolean;
  signal?: AbortSignal;
}

export interface KnxTcpOpenOptions {
  host: string;
  port: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface KnxTransportFactory {
  openUdp(opts: KnxUdpOpenOptions): Promise<KnxUdpSocket>;
  openTcp(opts: KnxTcpOpenOptions): Promise<KnxTcpSocket>;
}

const VIRTUAL_IFACE_RE =
  /^(?:lo\d*|tailscale\d*|wg\d*|tun\d*|tap\d*|docker\d*|br-|podman\d*|cni\d*|veth|virbr\d*|incusbr\d*|lxdbr\d*|flannel|weave|kube)/i;

function ipv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0] as number, nums[1] as number, nums[2] as number, nums[3] as number];
}

function isPrivateRfc1918(ip: string): boolean {
  const o = ipv4Octets(ip);
  if (!o) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

function isCgnat(ip: string): boolean {
  const o = ipv4Octets(ip);
  return o !== null && o[0] === 100 && o[1] >= 64 && o[1] <= 127;
}

function isLinkLocal(ip: string): boolean {
  const o = ipv4Octets(ip);
  return o !== null && o[0] === 169 && o[1] === 254;
}

export interface NetworkInterfaceEntryLike {
  family: string | number;
  internal: boolean;
  address: string;
  netmask?: string;
}

function ipv4ToUint32(ip: string): number | null {
  const o = ipv4Octets(ip);
  if (!o) return null;
  return ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0;
}

function maskPrefixBits(mask: number): number {
  let m = mask >>> 0;
  let bits = 0;
  while (m !== 0) {
    bits += m & 1;
    m >>>= 1;
  }
  return bits;
}

/**
 * Picks the local IPv4 address sharing a subnet with `peerHost` (longest-prefix match),
 * or returns `'0.0.0.0'` (for KNXnet/IP route-back HPAI `0.0.0.0:0`) when `peerHost` is off-subnet.
 */
export function selectLocalIpv4ForPeer(
  peerHost: string,
  ifaces: Readonly<Record<string, readonly NetworkInterfaceEntryLike[] | undefined>>,
): string {
  const peer = ipv4ToUint32(peerHost);
  if (peer === null) return '0.0.0.0';

  let bestIp: string | null = null;
  let bestBits = -1;

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries || VIRTUAL_IFACE_RE.test(name)) continue;
    for (const entry of entries) {
      if ((entry.family !== 'IPv4' && entry.family !== 4) || entry.internal || !entry.address) continue;
      if (isCgnat(entry.address)) continue;
      const ip = ipv4ToUint32(entry.address);
      const mask = entry.netmask ? ipv4ToUint32(entry.netmask) : null;
      if (ip === null || mask === null || mask === 0) continue;
      if ((ip & mask) >>> 0 === (peer & mask) >>> 0) {
        const bits = maskPrefixBits(mask);
        if (bits > bestBits) {
          bestBits = bits;
          bestIp = entry.address;
        }
      }
    }
  }

  return bestIp ?? '0.0.0.0';
}

/**
 * Selects home-network IPv4 addresses from `os.networkInterfaces()` for multicast membership and
 * HPAI announcements: prefers RFC 1918 addresses on non-virtual interfaces and excludes loopback,
 * VPN/Tailscale (CGNAT 100.64.0.0/10), and container bridges.
 */
export function selectHomeNetworkIpv4(
  ifaces: Readonly<Record<string, readonly NetworkInterfaceEntryLike[] | undefined>>,
): string[] {
  const preferred: string[] = [];
  const fallback: string[] = [];
  const seen = new Set<string>();

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries || VIRTUAL_IFACE_RE.test(name)) continue;
    for (const entry of entries) {
      if ((entry.family !== 'IPv4' && entry.family !== 4) || entry.internal || !entry.address) continue;
      if (isCgnat(entry.address) || seen.has(entry.address)) continue;
      seen.add(entry.address);
      if (isPrivateRfc1918(entry.address)) preferred.push(entry.address);
      else if (!isLinkLocal(entry.address)) fallback.push(entry.address);
    }
  }

  return preferred.length > 0 ? preferred : fallback;
}

export const nodeKnxTransport: KnxTransportFactory = {
  openUdp(opts) {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new Error('aborted'));
        return;
      }
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      let closed = false;
      let bound = false;

      const close = () => {
        if (closed) return;
        closed = true;
        opts.signal?.removeEventListener('abort', onAbort);
        try {
          socket.close();
        } catch {
          // Socket already closed.
        }
      };

      const onAbort = () => {
        close();
        if (!bound) reject(new Error('aborted'));
      };
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      const onStartupError = (err: Error) => {
        close();
        reject(err);
      };
      socket.once('error', onStartupError);

      socket.bind(opts.port ?? 0, () => {
        if (closed) return;
        bound = true;
        socket.off('error', onStartupError);
        const ifaces = os.networkInterfaces();
        const homeIps = selectHomeNetworkIpv4(ifaces);
        try {
          if (opts.broadcast) socket.setBroadcast(true);
          if (opts.multicastGroup) {
            let joined = 0;
            for (const ip of homeIps) {
              try {
                socket.addMembership(opts.multicastGroup, ip);
                joined++;
              } catch {
                // Skip interfaces that do not support multicast membership.
              }
            }
            if (joined === 0) {
              socket.addMembership(opts.multicastGroup);
            }
            if (homeIps[0]) {
              try {
                socket.setMulticastInterface(homeIps[0]);
              } catch {
                // Keep OS default multicast route if setting interface fails.
              }
            }
            socket.setMulticastTTL(16);
            socket.setMulticastLoopback(false);
          } else if (homeIps[0]) {
            try {
              socket.setMulticastInterface(homeIps[0]);
            } catch {
              // Ignore when interface cannot be pinned for multicast sends.
            }
          }
        } catch (err) {
          close();
          reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }

        const addr = socket.address();
        const port = addr.port;
        const primaryHost =
          addr.address === '0.0.0.0' || addr.address === '::' ? (homeIps[0] ?? '0.0.0.0') : addr.address;
        const allHosts =
          addr.address === '0.0.0.0' || addr.address === '::'
            ? homeIps.length > 0
              ? homeIps
              : ['0.0.0.0']
            : [addr.address];

        resolve({
          localAddress: () => ({ host: primaryHost, port }),
          localAddressForPeer(peerHost) {
            const matched = selectLocalIpv4ForPeer(peerHost, os.networkInterfaces());
            return matched !== '0.0.0.0' ? { host: matched, port } : { host: '0.0.0.0', port: 0 };
          },
          localAddresses: () => allHosts.map((host) => ({ host, port })),
          setMulticastInterface(ifaceAddress) {
            if (closed) return;
            try {
              socket.setMulticastInterface(ifaceAddress);
            } catch {
              // Ignore interface pinning failures on hosts with unusual routing tables.
            }
          },
          send(data, targetPort, targetHost) {
            return new Promise((res, rej) => {
              if (closed) {
                rej(new Error('UDP socket closed'));
                return;
              }
              socket.send(data, targetPort, targetHost, (err) => {
                if (err) rej(err);
                else res();
              });
            });
          },
          onMessage(handler) {
            socket.on('message', (msg, rinfo) => {
              handler(new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength), {
                address: rinfo.address,
                port: rinfo.port,
              });
            });
          },
          onError(handler) {
            socket.on('error', handler);
          },
          close,
        });
      });
    });
  },

  openTcp(opts) {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new Error('aborted'));
        return;
      }
      const socket = net.createConnection({ host: opts.host, port: opts.port });
      let connected = false;
      let closed = false;

      const close = () => {
        if (closed) return;
        closed = true;
        clearTimeout(connectTimer);
        opts.signal?.removeEventListener('abort', onAbort);
        socket.destroy();
      };

      const onAbort = () => {
        close();
        if (!connected) reject(new Error('aborted'));
      };
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      const connectTimer = setTimeout(() => {
        close();
        if (!connected) reject(new Error('TCP connection timed out'));
      }, opts.timeoutMs);

      const onStartupError = (err: Error) => {
        close();
        reject(err);
      };
      socket.once('error', onStartupError);

      socket.once('connect', () => {
        if (closed) return;
        connected = true;
        clearTimeout(connectTimer);
        socket.off('error', onStartupError);
        socket.setNoDelay(true);

        resolve({
          write(data) {
            return new Promise((res, rej) => {
              if (closed) {
                rej(new Error('TCP socket closed'));
                return;
              }
              socket.write(data, (err) => {
                if (err) rej(err);
                else res();
              });
            });
          },
          onData(handler) {
            socket.on('data', (chunk) => {
              const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
              handler(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
            });
          },
          onClose(handler) {
            socket.on('close', (hadError) => {
              closed = true;
              opts.signal?.removeEventListener('abort', onAbort);
              handler(hadError);
            });
          },
          onError(handler) {
            socket.on('error', handler);
          },
          close,
        });
      });
    });
  },
};
