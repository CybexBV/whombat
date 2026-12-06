/**
 * Adapts a Node TCP `Socket` to `@whombat/secure-channel`'s `ByteStream`, with backpressure (`pause`/`resume`)
 * and bounded receive buffering.
 */
import { createConnection, type Socket } from 'node:net';
import { type ByteStream, ClosedError, InboundQueue, TransportError } from '@whombat/secure-channel';

export interface SocketByteStreamOptions {
  receiveHighWaterBytes?: number;
  maxBufferedBytes?: number;
  sendHighWaterBytes?: number;
}

/** Connects a TCP socket to `host:port` with a connect timeout and `TCP_NODELAY`. */
export function connectTcpSocket(host: string, port: number, timeoutMs = 5_000): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    socket.setNoDelay(true);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new TransportError(`TCP connect to ${host}:${port} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    const onConnect = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('error', onError);
      resolve(socket);
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.destroy();
      reject(new TransportError(err.message, { cause: err }));
    };
    socket.once('connect', onConnect);
    socket.once('error', onError);
  });
}

/** Wraps an already-connected `net.Socket` as a `ByteStream` for `@whombat/secure-channel`. */
export function socketByteStream(socket: Socket, options: SocketByteStreamOptions = {}): ByteStream {
  const sendHigh = options.sendHighWaterBytes ?? 1024 * 1024;
  const inbound = new InboundQueue(
    {
      highWaterBytes: options.receiveHighWaterBytes ?? 1024 * 1024,
      maxBufferedBytes: options.maxBufferedBytes ?? 8 * 1024 * 1024,
    },
    { onHigh: () => socket.pause(), onLow: () => socket.resume() },
  );

  let failure: Error | undefined;
  let closed = false;
  const drainWaiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

  const rejectDrains = (err: Error) => {
    for (const w of drainWaiters.splice(0)) w.reject(err);
  };
  const resolveDrains = () => {
    for (const w of drainWaiters.splice(0)) w.resolve();
  };

  const fail = (err: Error) => {
    if (failure) return;
    failure = err;
    closed = true;
    inbound.fail(err);
    rejectDrains(err);
    detach();
    if (!socket.destroyed) socket.destroy();
  };

  const onData = (chunk: Buffer) => {
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    if (!inbound.push(copy)) {
      fail(new TransportError('inbound buffer overflow'));
    }
  };
  const onEnd = () => {
    inbound.end();
  };
  const onError = (err: Error) => {
    fail(new TransportError(err.message, { cause: err }));
  };
  const onClose = (hadError: boolean) => {
    detach();
    if (hadError && !failure) {
      fail(new TransportError('TCP socket closed with error'));
    } else {
      closed = true;
      inbound.end();
      rejectDrains(new ClosedError('TCP socket closed'));
    }
  };
  const onDrain = () => {
    resolveDrains();
  };

  const detach = () => {
    socket.off('data', onData);
    socket.off('end', onEnd);
    socket.off('error', onError);
    socket.off('close', onClose);
    socket.off('drain', onDrain);
  };

  socket.on('data', onData);
  socket.on('end', onEnd);
  socket.on('error', onError);
  socket.on('close', onClose);
  socket.on('drain', onDrain);

  return {
    read: () => inbound.read(),
    write(chunk: Uint8Array): boolean {
      if (failure) throw failure;
      if (closed || socket.destroyed || !socket.writable) throw new ClosedError('write after close');
      const ok = socket.write(chunk);
      return ok && socket.writableLength < sendHigh;
    },
    drained(): Promise<void> {
      if (failure) return Promise.reject(failure);
      if (closed || socket.destroyed) return Promise.reject(new ClosedError('socket closed'));
      if (!socket.writableNeedDrain && socket.writableLength <= sendHigh / 2) return Promise.resolve();
      return new Promise((resolve, reject) => {
        drainWaiters.push({ resolve, reject });
      });
    },
    async close(): Promise<void> {
      if (failure) return;
      if (closed || socket.destroyed) return;
      closed = true;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          if (!socket.destroyed) socket.destroy();
          resolve();
        }, 2_000);
        timer.unref?.();
        socket.once('close', done);
        socket.end();
      });
      inbound.end();
    },
    abort(reason: Error): void {
      fail(reason);
    },
  };
}
