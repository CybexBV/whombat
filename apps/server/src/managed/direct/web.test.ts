/**
 * The direct listener's page files: a download the browser abandons closes its file at once, as a finished one does.
 */

import { once } from 'node:events';
import type * as fs from 'node:fs';
import {
  mkdirSync,
  mkdtempSync,
  type ReadStream,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { directWeb } from './web';

/** Every file stream the page opens, to see it closed. */
const opened = vi.hoisted(() => [] as ReadStream[]);
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  return {
    ...real,
    createReadStream: (...args: Parameters<typeof real.createReadStream>) => {
      const stream = real.createReadStream(...args);
      opened.push(stream);
      return stream;
    },
  };
});

const root = mkdtempSync(join(tmpdir(), 'wb-direct-files-'));
mkdirSync(join(root, 'assets'));
writeFileSync(join(root, 'index.html'), '<!doctype html><title>Whombat</title>');
// Larger than what the socket and the stream buffer, so the download is still going when the browser leaves.
writeFileSync(join(root, 'assets', 'big-1a2b.js'), Buffer.alloc(8 * 1024 * 1024, 97));
const web = directWeb(root);

/** Resolves when the stream closed, however it ended (an abandoned one ends with an error first). */
const closed = (stream: ReadStream) =>
  stream.closed ? Promise.resolve() : new Promise<void>((resolve) => stream.once('close', () => resolve()));
let server: Server;
let port = 0;

beforeAll(async () => {
  if (!web) throw new Error('no web build');
  server = createServer((req, res) => web.serve(req, res, new URL(req.url ?? '/', 'http://box').pathname));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
});

describe('a page file on the direct listener', () => {
  it('closes the file when the browser leaves halfway, and after a whole download', async () => {
    const leave = request({ host: '127.0.0.1', port, path: '/assets/big-1a2b.js', agent: false });
    leave.on('error', () => {});
    leave.end();
    const [res] = await once(leave, 'response');
    await once(res, 'data');
    const stream = opened.at(-1);
    if (!stream) throw new Error('no file opened');
    expect(stream.destroyed).toBe(false);
    leave.destroy();
    await closed(stream);
    expect(stream.destroyed).toBe(true);

    const whole = request({ host: '127.0.0.1', port, path: '/assets/big-1a2b.js', agent: false });
    whole.end();
    const [full] = await once(whole, 'response');
    let bytes = 0;
    full.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
    });
    await once(full, 'end');
    expect(bytes).toBe(8 * 1024 * 1024);
    const second = opened.at(-1);
    if (!second || second === stream) throw new Error('no second file opened');
    await closed(second);
    expect(second.closed).toBe(true);
  });

  it('serves precompressed index.html with content-hash ETags safe across Nix mtime=1 updates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-direct-index-'));
    const nixEpoch = new Date(1000);
    // Identical byte lengths and identical mtime (1 s, as NixOS normalizes store paths).
    const html1 = '<!doctype html><script src="/assets/app-1111aaaa.js"></script>';
    const html2 = '<!doctype html><script src="/assets/app-2222bbbb.js"></script>';
    expect(html1.length).toBe(html2.length);
    const sw1 = 'self.__v = "1111";';
    const sw2 = 'self.__v = "2222";';
    expect(sw1.length).toBe(sw2.length);
    const writeFixed = (name: string, content: string | Buffer) => {
      const tmp = join(dir, `.${name}.tmp`);
      writeFileSync(tmp, content);
      utimesSync(tmp, nixEpoch, nixEpoch);
      renameSync(tmp, join(dir, name));
    };
    writeFixed('index.html', html1);
    writeFixed('index.html.br', brotliCompressSync(html1));
    writeFixed('index.html.gz', gzipSync(html1));
    writeFixed('sw.js', sw1);
    const idxWeb = directWeb(dir);
    if (!idxWeb) throw new Error('no web build');
    const srv = createServer((req, res) =>
      idxWeb.serve(req, res, new URL(req.url ?? '/', 'http://box').pathname),
    );
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    const idxPort = (srv.address() as AddressInfo).port;
    const get = (path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: idxPort, path, headers, agent: false }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
          );
        });
        req.on('error', reject);
        req.end();
      });
    try {
      const raw1 = await get('/');
      expect(raw1.status).toBe(200);
      expect(raw1.body.toString()).toBe(html1);
      const br1 = await get('/', { 'accept-encoding': 'gzip, br' });
      expect(br1.status).toBe(200);
      expect(br1.headers['content-encoding']).toBe('br');
      expect(br1.headers['cache-control']).toBe('no-cache');
      expect(br1.headers.vary).toBe('Accept-Encoding');
      expect(brotliDecompressSync(br1.body).toString()).toBe(html1);
      expect(br1.headers.etag).not.toBe(raw1.headers.etag);

      const cached = await get('/', {
        'accept-encoding': 'gzip, br',
        'if-none-match': String(br1.headers.etag),
      });
      expect(cached.status).toBe(304);
      expect(cached.body.length).toBe(0);

      const swFirst = await get('/sw.js');
      expect(swFirst.status).toBe(200);

      // Atomic replace with identical size and identical Nix epoch (mtime = 1 s): ETag must change and return 200.
      writeFixed('index.html', html2);
      writeFixed('index.html.br', brotliCompressSync(html2));
      writeFixed('sw.js', sw2);

      const raw2 = await get('/', { 'if-none-match': String(raw1.headers.etag) });
      expect(raw2.status).toBe(200);
      expect(raw2.headers.etag).not.toBe(raw1.headers.etag);
      expect(raw2.body.toString()).toBe(html2);

      const br2 = await get('/', { 'accept-encoding': 'br', 'if-none-match': String(br1.headers.etag) });
      expect(br2.status).toBe(200);
      expect(br2.headers.etag).not.toBe(br1.headers.etag);
      expect(brotliDecompressSync(br2.body).toString()).toBe(html2);

      const swSecond = await get('/sw.js', { 'if-none-match': String(swFirst.headers.etag) });
      expect(swSecond.status).toBe(200);
      expect(swSecond.headers.etag).not.toBe(swFirst.headers.etag);
      expect(swSecond.body.toString()).toBe(sw2);

      // Updating only the .br sibling still invalidates the cached index representation.
      const html3 = '<!doctype html><script src="/assets/app-3333cccc.js"></script>';
      writeFixed('index.html.br', brotliCompressSync(html3));
      const br3 = await get('/', { 'accept-encoding': 'br', 'if-none-match': String(br2.headers.etag) });
      expect(br3.status).toBe(200);
      expect(brotliDecompressSync(br3.body).toString()).toBe(html3);

      // An explicitly excluded encoding (q=0) is never re-enabled by a wildcard (*;q=1).
      const noBr = await get('/', { 'accept-encoding': 'br;q=0, *;q=1' });
      expect(noBr.status).toBe(200);
      expect(noBr.headers['content-encoding']).toBe('gzip');
    } finally {
      srv.closeAllConnections();
      srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves .br-only /assets/* directly when br is accepted and streams decompressed otherwise', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-direct-br-only-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Whombat</title>');
    const source = 'export const app = "whombat-br-only";\n'.repeat(400);
    const compressed = brotliCompressSync(Buffer.from(source));
    writeFileSync(join(dir, 'assets', 'chunk-abcd1234.js.br'), compressed);
    const brWeb = directWeb(dir);
    if (!brWeb) throw new Error('no web build');
    const srv = createServer((req, res) =>
      brWeb.serve(req, res, new URL(req.url ?? '/', 'http://box').pathname),
    );
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    const brPort = (srv.address() as AddressInfo).port;
    const send = (method: 'GET' | 'HEAD', path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
        const req = request(
          { host: '127.0.0.1', port: brPort, method, path, headers, agent: false },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });
    try {
      // Accepts br: serves .br directly with content-encoding, content-length, vary, and -br ETag.
      const withBr = await send('GET', '/assets/chunk-abcd1234.js', { 'accept-encoding': 'gzip, br' });
      expect(withBr.status).toBe(200);
      expect(withBr.headers['content-type']).toBe('text/javascript; charset=utf-8');
      expect(withBr.headers['content-encoding']).toBe('br');
      expect(withBr.headers['content-length']).toBe(String(compressed.byteLength));
      expect(withBr.headers.vary).toBe('Accept-Encoding');
      expect(withBr.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(brotliDecompressSync(withBr.body).toString()).toBe(source);

      // 304 Not Modified on matching br ETag.
      const br304 = await send('GET', '/assets/chunk-abcd1234.js', {
        'accept-encoding': 'br',
        'if-none-match': String(withBr.headers.etag),
      });
      expect(br304.status).toBe(304);
      expect(br304.body.length).toBe(0);

      // Without br: streams decompressed response, omits content-length, uses distinct uncompressed ETag and vary.
      const plainGet = await send('GET', '/assets/chunk-abcd1234.js', { 'accept-encoding': 'gzip' });
      expect(plainGet.status).toBe(200);
      expect(plainGet.headers['content-type']).toBe('text/javascript; charset=utf-8');
      expect(plainGet.headers['content-encoding']).toBeUndefined();
      expect(plainGet.headers['content-length']).toBeUndefined();
      expect(plainGet.headers.vary).toBe('Accept-Encoding');
      expect(plainGet.headers.etag).not.toBe(withBr.headers.etag);
      expect(plainGet.body.toString()).toBe(source);

      // HEAD without br: omits content-length and sends matching uncompressed ETag.
      const plainHead = await send('HEAD', '/assets/chunk-abcd1234.js');
      expect(plainHead.status).toBe(200);
      expect(plainHead.headers['content-encoding']).toBeUndefined();
      expect(plainHead.headers['content-length']).toBeUndefined();
      expect(plainHead.headers.vary).toBe('Accept-Encoding');
      expect(plainHead.headers.etag).toBe(plainGet.headers.etag);
      expect(plainHead.body.length).toBe(0);

      // 304 Not Modified on matching uncompressed ETag, and 200 when given the br ETag without br.
      const plain304 = await send('GET', '/assets/chunk-abcd1234.js', {
        'if-none-match': String(plainGet.headers.etag),
      });
      expect(plain304.status).toBe(304);
      expect(plain304.body.length).toBe(0);

      const mismatch = await send('GET', '/assets/chunk-abcd1234.js', {
        'if-none-match': String(withBr.headers.etag),
      });
      expect(mismatch.status).toBe(200);
      expect(mismatch.body.toString()).toBe(source);

      // Missing asset still returns 404.
      const missing = await send('GET', '/assets/missing-0000.js', { 'accept-encoding': 'br' });
      expect(missing.status).toBe(404);
    } finally {
      srv.closeAllConnections();
      srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
