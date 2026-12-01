/**
 * Byte-bounded Server-Sent Events (SSE) stream parser for `fetch` responses.
 *
 * Adapted from `@openclaw/ai` (`packages/ai/src/providers/openai-chatgpt-responses-protocol.ts`,
 * <https://github.com/openclaw/openclaw>, MIT License, Copyright (c) 2026 OpenClaw Foundation).
 */

const MAX_SSE_FRAME_BYTES = 16 * 1024 * 1024;

export interface SseFrame {
  event?: string;
  data: string;
}

export class SseProtocolError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SseProtocolError';
  }
}

export interface SseReadOptions {
  /**
   * Called whenever bytes arrive, before they make a whole frame: a keep-alive comment line (`: ping`) the parser
   * skips still shows the provider is there, so a wait for silence can start over on it.
   */
  readonly onBytes?: () => void;
}

/**
 * Parses a `fetch` SSE response body into individual frames (`event` + `data`).
 * Handles LF, CRLF, and bare CR delimiters, flushes a final frame at EOF without trailing newline,
 * skips keep-alive comments and `[DONE]` sentinels, and cancels the reader cleanly on abort.
 */
export async function* parseSseFrames(
  response: Response,
  signal?: AbortSignal,
  options: SseReadOptions = {},
): AsyncGenerator<SseFrame> {
  if (!response.body) return;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = new Uint8Array(1024);
  let size = 0;
  let lineEmpty = true;
  let skipLf = false;
  let cancelReason: unknown;

  const onAbort = () => {
    void reader.cancel(signal?.reason ?? new Error('aborted')).catch(() => undefined);
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    while (true) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (value?.length) options.onBytes?.();
      const count = (value?.length ?? 0) + (done ? 1 : 0);

      for (let i = 0; i < count; i++) {
        const byte = value?.[i];
        if (byte !== undefined) {
          const isCrLf = skipLf && byte === 10;
          skipLf = byte === 13;
          const isLineEnding = byte === 10 || byte === 13;
          const isBoundary = !isCrLf && isLineEnding && lineEmpty;
          lineEmpty = isLineEnding;
          if (isCrLf && size === 0) continue;

          if (size >= MAX_SSE_FRAME_BYTES) {
            throw new SseProtocolError(`SSE frame exceeded ${MAX_SSE_FRAME_BYTES} bytes`);
          }
          if (size === buffer.length) {
            const grown = new Uint8Array(Math.min(buffer.length * 2, MAX_SSE_FRAME_BYTES));
            grown.set(buffer);
            buffer = grown;
          }
          buffer[size++] = byte;
          if (!isBoundary) continue;
        }

        if (size === 0) continue;
        const chunk = decoder.decode(buffer.subarray(0, size), { stream: !done });
        size = 0;

        let eventName: string | undefined;
        const dataLines: string[] = [];
        for (const rawLine of chunk.split(/\r\n|\r|\n/)) {
          if (!rawLine || rawLine.startsWith(':')) continue;
          if (rawLine.startsWith('event:')) {
            eventName = rawLine.slice(6).trim();
          } else if (rawLine.startsWith('data:')) {
            const payload = rawLine.slice(5);
            dataLines.push(payload.startsWith(' ') ? payload.slice(1) : payload);
          }
        }

        const data = dataLines.join('\n').trim();
        if (!data || data === '[DONE]') continue;
        yield eventName ? { event: eventName, data } : { data };
      }

      if (done) break;
    }
  } catch (err) {
    cancelReason = err;
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    void reader.cancel(cancelReason).catch(() => undefined);
    try {
      reader.releaseLock();
    } catch {
      // Lock may already be released.
    }
  }
}

/** Parses JSON payloads from an SSE response stream, throwing `SseProtocolError` on invalid JSON. */
export async function* parseSseJsonEvents(
  response: Response,
  signal?: AbortSignal,
  options: SseReadOptions = {},
): AsyncGenerator<Record<string, unknown>> {
  for await (const frame of parseSseFrames(response, signal, options)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(frame.data);
    } catch (cause) {
      throw new SseProtocolError('Invalid JSON payload in SSE event stream', { cause });
    }
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (frame.event && typeof record.type !== 'string') {
        yield { ...record, type: frame.event };
      } else {
        yield record;
      }
    }
  }
}
