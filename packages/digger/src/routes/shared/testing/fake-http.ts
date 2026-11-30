/**
 * Loopback HTTP fake server for route transport tests (127.0.0.1 ephemeral port, no real network).
 */
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedHttpRequest {
  method: string;
  url: string;
  path: string;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  rawBody: string;
  body: unknown;
}

export type FakeHttpHandler = (
  req: RecordedHttpRequest,
  res: ServerResponse,
  rawReq: IncomingMessage,
) => void | Promise<void>;

export interface FakeHttpServer {
  readonly baseUrl: string;
  readonly port: number;
  readonly requests: RecordedHttpRequest[];
  close(): Promise<void>;
}

/** Starts a local HTTP fake on `127.0.0.1:0` that records every request and runs `handler`. */
export async function startFakeHttpServer(handler: FakeHttpHandler): Promise<FakeHttpServer> {
  const requests: RecordedHttpRequest[] = [];
  const sockets = new Set<import('node:net').Socket>();

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body: unknown = null;
      if (rawBody.trim()) {
        try {
          body = JSON.parse(rawBody);
        } catch {
          body = rawBody;
        }
      }
      const url = req.url ?? '/';
      const path = url.split('?')[0] ?? '/';
      const recorded: RecordedHttpRequest = {
        method: req.method ?? 'GET',
        url,
        path,
        headers: { ...req.headers },
        rawBody,
        body,
      };
      requests.push(recorded);
      void Promise.resolve(handler(recorded, res, req)).catch((err: unknown) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
        }
        res.end(JSON.stringify({ error: { message: String(err) } }));
      });
    });
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    requests,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Writes an SSE response with `events` (each either a `{ event?, data }` object or raw JSON payload). */
export function writeSseResponse(
  res: ServerResponse,
  events: readonly (Record<string, unknown> | { event?: string; data: unknown } | '[DONE]')[],
  headers: Record<string, string> = {},
): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    ...headers,
  });
  for (const item of events) {
    if (item === '[DONE]') {
      res.write('data: [DONE]\n\n');
      continue;
    }
    if ('data' in item && Object.keys(item).every((k) => k === 'event' || k === 'data')) {
      if (typeof item.event === 'string') {
        res.write(`event: ${item.event}\n`);
      }
      const payload = typeof item.data === 'string' ? item.data : JSON.stringify(item.data);
      res.write(`data: ${payload}\n\n`);
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.type === 'string') {
      res.write(`event: ${record.type}\n`);
    }
    res.write(`data: ${JSON.stringify(record)}\n\n`);
  }
  res.end();
}

/** Writes a JSON HTTP response. */
export function writeJsonResponse(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...headers,
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
