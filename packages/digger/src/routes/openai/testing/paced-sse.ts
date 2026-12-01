/**
 * An SSE reply a test sends one event at a time, so it can move a fake clock between events and see what a route
 * does with a reply that streams for longer than its timeout.
 */

export interface PacedSse {
  readonly fetch: typeof globalThis.fetch;
  /** Settles once the route asked for the reply. */
  readonly requested: Promise<void>;
  /** Sends one event, named by its `type` (the Anthropic SDK reads the name) unless `named` is false. */
  send(event: Record<string, unknown>, named?: boolean): void;
  /** Sends a keep-alive comment line, which carries no event. */
  comment(text?: string): void;
  end(): void;
}

export function pacedSse(): PacedSse {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  let markRequested: () => void = () => undefined;
  const requested = new Promise<void>((resolve) => {
    markRequested = resolve;
  });
  // Once the route gave up on the reply, later events have nowhere to go; the test then reads what the route said.
  const write = (fn: () => void) => {
    try {
      fn();
    } catch {
      // The reply was already cancelled.
    }
  };
  const response = new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
  return {
    fetch: (async (_input: unknown, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => write(() => controller?.error(init.signal?.reason)), {
        once: true,
      });
      markRequested();
      return response;
    }) as typeof globalThis.fetch,
    requested,
    send(event, named = true) {
      const name = named && typeof event.type === 'string' ? `event: ${event.type}\n` : '';
      write(() => controller?.enqueue(encoder.encode(`${name}data: ${JSON.stringify(event)}\n\n`)));
    },
    comment(text = 'keep-alive') {
      write(() => controller?.enqueue(encoder.encode(`: ${text}\n\n`)));
    },
    end() {
      write(() => controller?.close());
    },
  };
}
