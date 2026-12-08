/** A secure session's collaboration channels and consoles (`createSecureSession` in `secure.ts` is their core). */

import { CONSOLE_MAX_MESSAGE_BYTES } from '@whombat/protocol';
import { CollabMessageDecoder, collabDataPayloads, encodeCollabMessages } from '@whombat/protocol/collab';
import { ConsoleMessageDecoder, consoleDataPayloads, encodeConsoleMessages } from '@whombat/protocol/console';
import { type Frame, STREAM_RESET } from '@whombat/protocol/frame';
import type { ClientMessage } from '@whombat/protocol/session';
import {
  CONSOLE_CLOSE,
  ConsoleSocket,
  type ConsoleTarget,
  consoleCloseCodeOf,
  consoleRefusalCodeOf,
} from './console';
import type { guardListeners } from './listeners';
import { type Conn, refused, resetName } from './secure-conn';
import { CAPABILITIES, type CollabChannel, SessionClosedError } from './types';

/** How far the appliance may run ahead on a console stream (a VNC screen update, ≤ 1 MiB, in one go). */
export const CONSOLE_WINDOW = 1024 * 1024;

/** Largest collaboration message (`@whombat/protocol/collab`: 16 MiB). */
export const COLLAB_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

/** A canvas's collaboration as the core sees it: attached to each new connection, told when one is lost. */
export interface CollabHandle {
  attach(c: Conn): void;
  lost(): void;
  terminate(denied: boolean): void;
}

/** What collaboration and consoles use of the session's core (`createSecureSession`). */
export interface ChannelsCore {
  tell: ReturnType<typeof guardListeners>;
  send: (c: Conn, message: ClientMessage) => boolean;
  sendFrame: (c: Conn, frame: Frame) => boolean;
  capabilities: () => ReadonlySet<string>;
  connectNow: () => void;
  waitOpen: (signal?: AbortSignal) => Promise<void>;
  collabs: Set<CollabHandle>;
  conn: () => Conn | null;
  wanted: () => boolean;
}

/** Collaboration channels and consoles: streams on the interactive connection that stay open while they are used. */
export function createChannels(core: ChannelsCore) {
  const { tell, send, sendFrame, capabilities, connectNow, waitOpen, collabs, conn, wanted } = core;

  function openCollab(document: { burrow: string; canvasId: string }): CollabChannel | null {
    const messageListeners = new Set<(m: Uint8Array) => void>();
    const statusListeners = new Set<(s: 'open' | 'closed' | 'denied') => void>();
    let current: {
      c: Conn;
      stream: number;
      credit: number;
      outbox: Uint8Array[];
      decoder: CollabMessageDecoder;
    } | null = null;
    let closed = false;
    let readOnly = false;
    const emitStatus = (s: 'open' | 'closed' | 'denied') => {
      for (const l of [...statusListeners]) tell('collab', l, s);
    };
    const flush = () => {
      const t = current;
      if (!t) return;
      while (t.outbox.length && (t.outbox[0]?.byteLength ?? 0) <= t.credit) {
        const m = t.outbox.shift() as Uint8Array;
        if (!sendFrame(t.c, { type: 'data', streamId: t.stream, payload: m })) return;
        t.credit -= m.byteLength;
      }
    };
    const handle: CollabHandle = {
      attach(c) {
        if (closed) return;
        const stream = c.nextStream;
        c.nextStream += 2;
        const target = {
          c,
          stream,
          credit: c.initialCredit,
          outbox: [] as Uint8Array[],
          decoder: new CollabMessageDecoder(),
        };
        current = target;
        c.streams.set(stream, {
          collab: true,
          onControl(m) {
            if (m.t === 'opened' && m.meta.kind === 'collab') {
              readOnly = m.meta.readOnly;
              emitStatus('open');
              return;
            }
            if (refused(m)) {
              c.streams.delete(stream);
              current = null;
              handle.terminate(true);
            }
          },
          onFrame(frame) {
            if (frame.type === 'data') {
              sendFrame(c, { type: 'credit', streamId: stream, credit: frame.payload.byteLength });
              let messages: Uint8Array[];
              try {
                messages = target.decoder.push(frame.payload);
              } catch {
                // A message above the bound: the stream is unusable.
                sendFrame(c, { type: 'reset', streamId: stream, code: STREAM_RESET.tooLarge });
                c.streams.delete(stream);
                current = null;
                emitStatus('closed');
                return;
              }
              for (const m of messages) for (const l of [...messageListeners]) tell('collab', l, m);
            } else if (frame.type === 'credit') {
              target.credit += frame.credit;
              flush();
            } else if (frame.type === 'reset') {
              c.streams.delete(stream);
              current = null;
              const name = resetName(frame.code);
              if (name === 'forbidden' || name === 'notFound') handle.terminate(true);
              else emitStatus('closed');
            }
          },
          onLost() {
            handle.lost();
          },
        });
        try {
          send(c, {
            t: 'open',
            stream,
            spec: { kind: 'collab', burrow: document.burrow, canvasId: document.canvasId },
          });
        } catch {
          c.streams.delete(stream);
          current = null;
          handle.terminate(true);
        }
      },
      lost() {
        if (closed || !current) return;
        current = null;
        emitStatus('closed');
      },
      terminate(denied) {
        if (closed) return;
        closed = true;
        current = null;
        collabs.delete(handle);
        emitStatus(denied ? 'denied' : 'closed');
      },
    };
    collabs.add(handle);
    const live = conn();
    if (live) handle.attach(live);
    else if (!wanted()) connectNow();
    return {
      send(message) {
        const t = current;
        if (!t || t.c.closed) return true;
        if (message.byteLength > COLLAB_MAX_MESSAGE_BYTES) return false;
        // `[u32 len][bytes]`, split into DATA payloads within credit (`@whombat/protocol/collab`).
        for (const part of collabDataPayloads(encodeCollabMessages([message]), t.c.maxDataBytes))
          t.outbox.push(part);
        flush();
        return true;
      },
      readOnly: () => readOnly,
      onMessage(listener) {
        messageListeners.add(listener);
        return () => messageListeners.delete(listener);
      },
      onStatus(listener) {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
      close() {
        if (closed) return;
        const t = current;
        closed = true;
        current = null;
        collabs.delete(handle);
        if (t && !t.c.closed) {
          t.c.streams.delete(t.stream);
          sendFrame(t.c, { type: 'reset', streamId: t.stream, code: STREAM_RESET.cancelled });
        }
      },
    };
  }

  /**
   * A console stream on the interactive connection, WebSocket-shaped (`ConsoleSocket`). The token works once, so a
   * console never re-attaches after a drop: it closes (1006) and the person opens it again. Credit is the back-pressure
   * both ways: messages wait in the outbox for the appliance's credit (`bufferedAmount`), and the appliance's DATA is
   * credited back as it reaches the console, with a window of `CONSOLE_WINDOW` so a screen update comes in one go.
   */
  function openConsole(target: ConsoleTarget): ConsoleSocket | null {
    if (!capabilities().has(CAPABILITIES.console)) return null;
    const socket = new ConsoleSocket(`session:console/${target.sessionId}`);
    let current: { c: Conn; stream: number; credit: number; outbox: Uint8Array[]; queued: number } | null =
      null;
    let left = false;
    const flush = () => {
      const t = current;
      if (!t) return;
      while (t.outbox.length && (t.outbox[0]?.byteLength ?? 0) <= t.credit) {
        const part = t.outbox.shift() as Uint8Array;
        if (!sendFrame(t.c, { type: 'data', streamId: t.stream, payload: part })) return;
        t.credit -= part.byteLength;
        t.queued -= part.byteLength;
      }
    };
    socket._bind({
      send(message) {
        const t = current;
        if (!t || t.c.closed || message.byteLength === 0 || message.byteLength > CONSOLE_MAX_MESSAGE_BYTES)
          return false;
        for (const part of consoleDataPayloads(encodeConsoleMessages([message]), t.c.maxDataBytes)) {
          t.outbox.push(part);
          t.queued += part.byteLength;
        }
        flush();
        return true;
      },
      buffered: () => current?.queued ?? 0,
      close() {
        left = true;
        const t = current;
        current = null;
        if (t && !t.c.closed && t.c.streams.has(t.stream)) {
          t.c.streams.delete(t.stream);
          sendFrame(t.c, { type: 'reset', streamId: t.stream, code: STREAM_RESET.cancelled });
        }
      },
    });
    const lost = (detail: string) =>
      socket._fail(CONSOLE_CLOSE.lost, 'lost', {
        code: 'lost',
        message: `The connection dropped (${detail}).`,
      });
    const attach = (c: Conn) => {
      if (left) return;
      const stream = c.nextStream;
      c.nextStream += 2;
      const t = { c, stream, credit: c.initialCredit, outbox: [] as Uint8Array[], queued: 0 };
      current = t;
      const decoder = new ConsoleMessageDecoder();
      const ended = () => {
        c.streams.delete(stream);
        if (current === t) current = null;
      };
      c.streams.set(stream, {
        quiet: true,
        onControl(m) {
          if (m.t === 'opened' && m.meta.kind === 'console') {
            if (CONSOLE_WINDOW > c.initialCredit)
              sendFrame(c, { type: 'credit', streamId: stream, credit: CONSOLE_WINDOW - c.initialCredit });
            socket._open(m.meta.protocol);
            return;
          }
          if (m.t === 'error') {
            // Refused (the token was used or is old, not an owner, the service is down): the reason in its words.
            ended();
            const details = (m.details ?? {}) as { code?: unknown };
            const code = typeof details.code === 'string' ? details.code : m.code;
            socket._fail(consoleRefusalCodeOf(code), m.message, { code, message: m.message });
          }
        },
        onFrame(frame) {
          if (frame.type === 'data') {
            let messages: Uint8Array[];
            try {
              messages = decoder.push(frame.payload);
            } catch {
              sendFrame(c, { type: 'reset', streamId: stream, code: STREAM_RESET.tooLarge });
              ended();
              socket._fail(CONSOLE_CLOSE.tooBig, 'message too large');
              return;
            }
            sendFrame(c, { type: 'credit', streamId: stream, credit: frame.payload.byteLength });
            for (const m of messages) socket._message(m);
          } else if (frame.type === 'credit') {
            t.credit += frame.credit;
            flush();
          } else if (frame.type === 'end') {
            // The service ended the console (its reason came first in a `closed` control): our half ends too.
            sendFrame(c, { type: 'end', streamId: stream });
            ended();
            socket._end();
          } else if (frame.type === 'reset') {
            ended();
            const name = resetName(frame.code);
            socket._fail(consoleCloseCodeOf(name), name, {
              code: name,
              message: `The console stopped (${name}).`,
            });
          }
        },
        onLost(reason) {
          ended();
          lost(reason);
        },
      });
      if (!send(c, { t: 'open', stream, spec: { kind: 'console', ...target } })) {
        ended();
        lost('closed');
      }
    };
    const live = conn();
    if (live && !live.draining) attach(live);
    else
      waitOpen().then(
        () => {
          const opened = conn();
          return opened && !opened.draining ? attach(opened) : lost('closed');
        },
        (err: unknown) => lost(err instanceof SessionClosedError ? err.reason : 'closed'),
      );
    return socket;
  }

  return { openCollab, openConsole };
}
