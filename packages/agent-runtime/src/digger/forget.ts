/**
 * Runner-side client helper to ask a warm Digger engine to drop one session's in-memory copy (`session.forget`).
 */
import type { Duplex } from 'node:stream';
import { DIGGER_PROTOCOL_VERSION, formatDiggerSessionId, parseDiggerServerLine } from '@whombat/core';
import { PodDiggerNotRunningError, podDiggerConnect } from '../access/managed/pod';
import { attachDiggerLineReader, sendDiggerClientMessage } from './framing';

export interface ForgetDiggerOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Performs the `hello`/`ready` handshake and sends `session.forget` over an already-connected Digger stream.
 * Returns whether Digger dropped a warm copy of `sessionId`.
 */
export function forgetDiggerSessionOverSocket(
  socket: Duplex,
  sessionId: string,
  options: ForgetDiggerOptions = {},
): Promise<boolean> {
  const normalized = formatDiggerSessionId(sessionId);
  const timeoutMs = options.timeoutMs ?? 10_000;
  return new Promise<boolean>((resolve, reject) => {
    if (options.signal?.aborted) return reject(options.signal.reason ?? new Error('aborted'));
    let settled = false;
    let handshaken = false;
    let detach: (() => void) | null = null;
    const finish = (err: Error | null, dropped = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      detach?.();
      if (err) reject(err);
      else resolve(dropped);
    };
    const onAbort = () => finish(new Error('aborted'));
    const timer = setTimeout(
      () => finish(new Error('Whombat Engine didn’t answer session.forget in time')),
      timeoutMs,
    );
    timer.unref?.();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    detach = attachDiggerLineReader(socket, {
      onLine: (line) => {
        const parsed = parseDiggerServerLine(line);
        if (!parsed.ok) return finish(new Error(parsed.error));
        const msg = parsed.message;
        if (!handshaken) {
          if (msg.type !== 'ready')
            return finish(new Error(`Unexpected Whombat Engine handshake reply: ${msg.type}`));
          handshaken = true;
          sendDiggerClientMessage(socket, { type: 'session.forget', sessionId: normalized });
          return;
        }
        if (msg.type === 'session.forgotten') return finish(null, msg.dropped);
        if (msg.type === 'protocol.error') return finish(new Error(msg.message));
      },
      onOversized: (limit) => finish(new Error(`Whombat Engine line exceeded ${limit} bytes`)),
      onClose: () =>
        finish(new Error('Whombat Engine closed the connection before answering session.forget')),
    });
    sendDiggerClientMessage(socket, { type: 'hello', v: DIGGER_PROTOCOL_VERSION });
  });
}

/**
 * Connects to the pod's Digger engine only if it is already running (`ifRunning: true`) and evicts `sessionId`.
 * Never boots a cold Digger just to forget a session that cannot be warm.
 */
export async function forgetDiggerSessionOnPod(
  podSocketPath: string,
  sessionId: string,
  options: ForgetDiggerOptions = {},
): Promise<boolean> {
  let socket: Duplex | null = null;
  try {
    const conn = await podDiggerConnect(podSocketPath, {
      ifRunning: true,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    socket = conn.socket;
    return await forgetDiggerSessionOverSocket(socket, sessionId, options);
  } catch (err) {
    if (err instanceof PodDiggerNotRunningError) return false;
    throw err;
  } finally {
    socket?.destroy();
  }
}
