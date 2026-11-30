/**
 * Strict, byte-bounded JSON-lines framing over a Node Duplex/Socket stream.
 * Buffers incomplete chunks and rejects any line exceeding `maxBytes` before parsing.
 */
import type { Readable, Writable } from 'node:stream';
import {
  DIGGER_LINE_MAX,
  type DiggerClientMessage,
  type DiggerServerMessage,
  encodeDiggerLine,
} from '@whombat/core';

export interface LineReaderHandlers {
  onLine(line: string): void;
  onOversized(limitBytes: number): void;
  onClose(): void;
  maxBytes?: number;
}

/** Attaches a byte-bounded newline framer to `stream`; returns a detach function. */
export function attachLineReader(stream: Readable, handlers: LineReaderHandlers): () => void {
  const maxBytes = handlers.maxBytes ?? DIGGER_LINE_MAX;
  let chunks: Buffer[] = [];
  let totalBytes = 0;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    chunks = [];
    totalBytes = 0;
    stream.off('data', onData);
    stream.off('close', onClose);
    stream.off('end', onClose);
    stream.off('error', onError);
  };

  const onData = (raw: Buffer | string) => {
    if (stopped) return;
    const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
    let start = 0;
    for (;;) {
      const nl = buf.indexOf(0x0a, start);
      if (nl < 0) {
        const tail = start === 0 ? buf : buf.subarray(start);
        if (tail.length > 0) {
          totalBytes += tail.length;
          if (totalBytes > maxBytes) {
            stop();
            handlers.onOversized(maxBytes);
            return;
          }
          chunks.push(tail);
        }
        return;
      }
      const part = buf.subarray(start, nl);
      const lineBytes = totalBytes + part.length;
      if (lineBytes > maxBytes) {
        stop();
        handlers.onOversized(maxBytes);
        return;
      }
      const combined = chunks.length === 0 ? part : Buffer.concat([...chunks, part], lineBytes);
      chunks = [];
      totalBytes = 0;
      start = nl + 1;
      const trimmed =
        combined.length > 0 && combined[combined.length - 1] === 0x0d
          ? combined.subarray(0, combined.length - 1)
          : combined;
      handlers.onLine(trimmed.toString('utf8'));
      if (stopped) return;
      if (start >= buf.length) return;
    }
  };

  const onClose = () => {
    if (stopped) return;
    stop();
    handlers.onClose();
  };

  const onError = () => {
    if (stopped) return;
    stop();
    handlers.onClose();
  };

  stream.on('data', onData);
  stream.once('close', onClose);
  stream.once('end', onClose);
  stream.once('error', onError);
  stream.resume();
  return stop;
}

/** Encodes and writes one wire message as a JSON line if `stream` is still writable. */
export function writeDiggerMessage(
  stream: Writable,
  message: DiggerClientMessage | DiggerServerMessage,
): boolean {
  if (stream.destroyed || !stream.writable || stream.writableEnded) return false;
  const line = encodeDiggerLine(message);
  stream.write(line);
  return true;
}
