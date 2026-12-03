// Socket abstraction for KNXnet/IP UDP and TCP transports, plus the default Node implementation.
// Tests inject a fake KnxTransportFactory so every wire frame, timer, and failure mode runs in memory.
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';

export interface KnxUdpSocket {
  localAddress(): { host: string; port: number };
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

/** Picks a non-loopback IPv4 interface address for HPAI announcements, falling back to 0.0.0.0. */
function detectLocalIpv4(): string {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        return entry.address;
      }
    }
  }
  return '0.0.0.0';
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
        try {
          if (opts.broadcast) socket.setBroadcast(true);
          if (opts.multicastGroup) {
            socket.addMembership(opts.multicastGroup);
            socket.setMulticastTTL(16);
            socket.setMulticastLoopback(false);
          }
        } catch (err) {
          close();
          reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }

        const addr = socket.address();
        const host = addr.address === '0.0.0.0' || addr.address === '::' ? detectLocalIpv4() : addr.address;
        const port = addr.port;

        resolve({
          localAddress: () => ({ host, port }),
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
