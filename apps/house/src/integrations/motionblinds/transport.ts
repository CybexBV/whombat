// UDP4 socket transport for Motion Blinds: real Node `dgram` sockets for the house service, replaceable by an
// in-memory fake transport in recorded-reply tests so tests never touch the network.
import { createSocket, type Socket } from 'node:dgram';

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

export interface UdpTransport {
  /** Opens a UDP4 socket on an ephemeral port for sending unicast commands and multicast GetDeviceList discovery. */
  openClient(): Promise<UdpSocketHandle>;
  /** Opens a UDP4 socket bound to `port` (with reuseAddr) joined to multicast `group` for Report & Heartbeat push. */
  openMulticast(group: string, port: number): Promise<UdpSocketHandle>;
}

function wrapDgramSocket(socket: Socket): UdpSocketHandle {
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
    send(payload, address, port) {
      return new Promise((resolve, reject) => {
        if (closed) {
          reject(new Error('UDP socket is closed'));
          return;
        }
        const buf = Buffer.from(payload, 'utf8');
        socket.send(buf, port, address, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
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
      // Allow multicast discovery datagrams to reach the home LAN.
      try {
        socket.setMulticastTTL(2);
      } catch {
        // Not fatal on loopback-only hosts.
      }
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

  async openMulticast(group, port) {
    // reuseAddr lets several gateway instances (and Home Assistant alongside Whombat) listen on port 32101 together.
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    try {
      await bindSocket(socket, port);
      socket.addMembership(group);
      return wrapDgramSocket(socket);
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
