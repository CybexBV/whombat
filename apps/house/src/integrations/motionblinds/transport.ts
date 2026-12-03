// UDP4 socket transport for Motion Blinds: real Node `dgram` sockets for the house service, replaceable by an
// in-memory fake transport in recorded-reply tests so tests never touch the network. Joins multicast groups on
// home-network IPv4 interfaces (or the gateway's subnet) and sets the outgoing multicast interface for discovery.
import { createSocket, type Socket } from 'node:dgram';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';

export interface UdpPacket {
  payload: string;
  address: string;
  port: number;
}

export interface UdpSocketHandle {
  send(payload: string, address: string, port: number): Promise<void>;
  onMessage(handler: (packet: UdpPacket) => void): void;
  onError(handler: (err: Error) => void): void;
  close(): Promise<void>;
}

export interface MulticastOptions {
  /** Optional gateway IPv4 address used to prefer the matching home-network interface. */
  gatewayHost?: string;
}

export interface UdpTransport {
  /** Opens a UDP4 socket on an ephemeral port for sending unicast commands (replies match the outgoing flow). */
  openClient(): Promise<UdpSocketHandle>;
  /**
   * Opens a UDP4 socket bound to `port` (with reuseAddr) joined to multicast `group` on home-network IPv4 interfaces.
   * Also used for multicast discovery sends so unicast gateway answers land on the declared port (`32101`).
   */
  openMulticast(group: string, port: number, opts?: MulticastOptions): Promise<UdpSocketHandle>;
}

const VIRTUAL_IFACE_RE = /^(lo|docker|br-|veth|podman|cni|flannel|tailscale|wg|tun|tap|virbr|incus)/i;

/** Parses an IPv4 dotted-quad string into an unsigned 32-bit integer, or null if not IPv4. */
export function parseIpv4(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value * 256 + n) >>> 0;
  }
  return value;
}

/** True when `address` falls in the IPv4 multicast range `224.0.0.0/4`. */
export function isMulticastIpv4(address: string): boolean {
  const n = parseIpv4(address);
  return n !== null && n >>> 28 === 0xe;
}

/** True when `host` is a strict canonical unicast IPv4 address (no whitespace, leading zeros, multicast, or broadcast). */
export function isValidGatewayIpv4(host: string): boolean {
  if (host !== host.trim()) return false;
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return false;
    if (Number(part) > 255) return false;
  }
  return !isMulticastIpv4(host) && host !== '0.0.0.0' && host !== '255.255.255.255';
}

/** True when `ip` is in link-local `169.254.0.0/16` or CGNAT/Tailscale `100.64.0.0/10`. */
function isExcludedHomeIpv4(ip: string): boolean {
  const n = parseIpv4(ip);
  if (n === null) return true;
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** True when `targetIp` belongs to the subnet defined by `ifaceIp` and `netmask`. */
export function ipv4InSubnet(targetIp: string, ifaceIp: string, netmask: string): boolean {
  const t = parseIpv4(targetIp);
  const i = parseIpv4(ifaceIp);
  const m = parseIpv4(netmask);
  if (t === null || i === null || m === null) return false;
  return (t & m) >>> 0 === (i & m) >>> 0;
}

export interface HomeIpv4Interface {
  name: string;
  address: string;
  netmask: string;
}

/**
 * Lists non-internal IPv4 interfaces on the home network, excluding loopback, link-local, Tailscale/CGNAT,
 * and container/tunnel virtual interfaces.
 */
export function homeIpv4Interfaces(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): HomeIpv4Interface[] {
  const result: HomeIpv4Interface[] = [];
  const seen = new Set<string>();
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list || VIRTUAL_IFACE_RE.test(name)) continue;
    for (const info of list) {
      if (info.internal) continue;
      if (info.family !== 'IPv4') continue;
      if (isExcludedHomeIpv4(info.address)) continue;
      if (seen.has(info.address)) continue;
      seen.add(info.address);
      result.push({ name, address: info.address, netmask: info.netmask });
    }
  }
  return result;
}

/**
 * Selects IPv4 interface addresses for joining a multicast group or sending multicast discovery.
 * When `gatewayHost` matches a home interface's subnet, returns only those matching interface(s) so multicast
 * joins stay on the gateway's LAN; otherwise returns all home-network IPv4 interfaces.
 */
export function selectMulticastInterfaces(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
  gatewayHost?: string,
): string[] {
  const home = homeIpv4Interfaces(ifaces);
  if (gatewayHost && parseIpv4(gatewayHost) !== null) {
    const matching = home.filter((iface) => ipv4InSubnet(gatewayHost, iface.address, iface.netmask));
    if (matching.length > 0) return matching.map((m) => m.address);
  }
  return home.map((h) => h.address);
}

function sendSingle(socket: Socket, buf: Buffer, address: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.send(buf, port, address, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function wrapDgramSocket(socket: Socket, multicastSendIfaces?: () => string[]): UdpSocketHandle {
  let closed = false;
  const messageHandlers = new Set<(packet: UdpPacket) => void>();
  const errorHandlers = new Set<(err: Error) => void>();

  socket.on('message', (buf, rinfo) => {
    const packet: UdpPacket = {
      payload: buf.toString('utf8'),
      address: rinfo.address,
      port: rinfo.port,
    };
    for (const h of messageHandlers) h(packet);
  });

  socket.on('error', (err) => {
    for (const h of errorHandlers) h(err);
  });

  return {
    async send(payload, address, port) {
      if (closed) throw new Error('UDP socket is closed');
      const buf = Buffer.from(payload, 'utf8');
      if (multicastSendIfaces && isMulticastIpv4(address)) {
        const addrs = multicastSendIfaces();
        if (addrs.length > 0) {
          let sentAny = false;
          let lastErr: unknown = null;
          for (const ifaceAddr of addrs) {
            if (closed) throw new Error('UDP socket is closed');
            try {
              socket.setMulticastInterface(ifaceAddr);
              await sendSingle(socket, buf, address, port);
              sentAny = true;
            } catch (err) {
              lastErr = err;
            }
          }
          if (sentAny) return;
          if (lastErr) throw lastErr;
        }
      }
      await sendSingle(socket, buf, address, port);
    },
    onMessage(handler) {
      messageHandlers.add(handler);
    },
    onError(handler) {
      errorHandlers.add(handler);
    },
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      messageHandlers.clear();
      errorHandlers.clear();
      return new Promise((resolve) => {
        try {
          socket.close(() => resolve());
        } catch {
          resolve();
        }
      });
    },
  };
}

function bindSocket(socket: Socket, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onErr = (err: Error) => {
      socket.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      socket.off('error', onErr);
      resolve();
    };
    socket.once('error', onErr);
    socket.once('listening', onListening);
    socket.bind(port);
  });
}

export const nodeUdpTransport: UdpTransport = {
  async openClient() {
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    try {
      await bindSocket(socket, 0);
      return wrapDgramSocket(socket);
    } catch (err) {
      try {
        socket.close();
      } catch {
        // Ignore close errors after failed bind.
      }
      throw err;
    }
  },

  async openMulticast(group, port, opts) {
    // reuseAddr lets several gateway instances (and Home Assistant alongside Whombat) listen on port 32101 together.
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    try {
      await bindSocket(socket, port);
      try {
        socket.setMulticastTTL(2);
      } catch {
        // Not fatal on loopback-only hosts.
      }

      const ifaceAddrs = selectMulticastInterfaces(networkInterfaces(), opts?.gatewayHost);
      if (ifaceAddrs.length > 0) {
        let joinedAny = false;
        let lastErr: unknown = null;
        for (const addr of ifaceAddrs) {
          try {
            socket.addMembership(group, addr);
            joinedAny = true;
          } catch (err) {
            lastErr = err;
          }
        }
        if (!joinedAny) {
          // Fall back to default OS multicast interface if every per-interface join failed.
          try {
            socket.addMembership(group);
          } catch {
            throw lastErr;
          }
        }
      } else {
        socket.addMembership(group);
      }

      return wrapDgramSocket(socket, () => selectMulticastInterfaces(networkInterfaces(), opts?.gatewayHost));
    } catch (err) {
      try {
        socket.close();
      } catch {
        // Ignore close errors after failed bind or multicast join.
      }
      throw err;
    }
  },
};
