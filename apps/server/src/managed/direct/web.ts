/**
 * The page the box serves to browsers on its direct ways (hermes-engine.md HE-50; direct-connection.md DC-08): the
 * hosted web build (the app's session build, the release's `web/`, `webDistDir`), only over HTTPS (`listener.ts`: a
 * plain-HTTP request for a page gets a sentence naming the HTTPS addresses). The page connects to its own origin's
 * `DIRECT_PATH`.
 *
 * - The files as they are; content-hashed `/assets/*` cached for a year, `index.html` and other root files revalidated
 *   (`no-cache`) with content-hash ETags so updates reach every browser on its next load even when Nix normalizes
 *   timestamps; a precompressed sibling (`.br`, `.gz`) when the request accepts it.
 * - Any other GET for a page gets `index.html` (the app's routes); a missing file with an extension is a 404.
 * - Never framed, no referrer, no sniffing; HSTS never (the Tailscale name may lose its certificate, DC-09). The one
 *   exception is the HTML preview frame (`/sandbox/*`, `SANDBOX_HEADERS`): the app frames it on its own pages, and the
 *   page in it, an opaque origin, loads the frame's script and the Mermaid runtime.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, type Stats, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { createBrotliDecompress } from 'node:zlib';
import { PAGE_POLICY } from '@whombat/core';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable';
const CACHE_REVALIDATE = 'no-cache';
export const CACHE_NONE = 'no-store, max-age=0';

/** On every answer of the direct listener. */
export const DIRECT_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

/**
 * The HTML preview frame's policy, as the hosted build's `_headers` give it (apps/web `sandboxContentSecurityPolicy`,
 * the frame page's own meta plus `frame-ancestors`): inline scripts and styles with embedded assets; no remote
 * resource loads (docs/decisions/visual-replies.md).
 */
export const SANDBOX_POLICY = `${PAGE_POLICY}; frame-ancestors 'self'`;

/**
 * The preview frame's answers: framed by the app's own pages only, under the frame's policy, and loadable by the
 * opaque-origin page inside it (which the same-origin resource policy would refuse).
 */
export const SANDBOX_HEADERS: Readonly<Record<string, string>> = {
  ...DIRECT_HEADERS,
  'x-frame-options': 'SAMEORIGIN',
  'content-security-policy': SANDBOX_POLICY,
  'cross-origin-resource-policy': 'cross-origin',
};

/**
 * The scripts the preview frame loads from the build: the Mermaid runtime (`mermaid.min.js?url`:
 * `/assets/mermaid.min-<hash>.js`) and the page set viewer's (`pages-runtime.js?url`: `/assets/pages-runtime-<hash>.js`).
 */
const FRAME_ASSETS = [/^\/assets\/mermaid\.min-[\w-]+\.js$/, /^\/assets\/pages-runtime-[\w-]+\.js$/];

/** The headers for a file of the build: the frame's own for the preview frame and what it loads, else the page's. */
export function headersFor(path: string): Readonly<Record<string, string>> {
  if (path.startsWith('/sandbox/')) return SANDBOX_HEADERS;
  if (FRAME_ASSETS.some((asset) => asset.test(path)))
    return { ...DIRECT_HEADERS, 'cross-origin-resource-policy': 'cross-origin' };
  return DIRECT_HEADERS;
}

const ENCODINGS = [
  { name: 'br', ext: '.br' },
  { name: 'gzip', ext: '.gz' },
] as const;

function accepted(header: string | string[] | undefined): Set<string> {
  const out = new Set<string>();
  const excluded = new Set<string>();
  let wildcard = false;
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  for (const part of value.split(',')) {
    const [rawName = '', ...params] = part.trim().split(';');
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    const q = params.map((p) => /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p)?.[1]).find((v) => v !== undefined);
    if (q !== undefined && Number(q) <= 0) {
      excluded.add(name);
      out.delete(name);
      continue;
    }
    if (name === '*') wildcard = true;
    else if (!excluded.has(name)) out.add(name);
  }
  if (wildcard && !excluded.has('*')) {
    for (const e of ENCODINGS) {
      if (!excluded.has(e.name)) out.add(e.name);
    }
  }
  return out;
}

function fileStat(path: string): Stats | null {
  try {
    const stat = statSync(path);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

function etagOf(stat: Stats, encoding: string | null): string {
  return `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}${encoding ? `-${encoding}` : ''}"`;
}

/** Content-derived ETag for revalidated files: safe when Nix normalizes every store file's mtime to epoch 1. */
function contentEtag(body: Buffer, encoding: string | null): string {
  const digest = createHash('sha256').update(body).digest('base64url').slice(0, 22);
  return `W/"${digest}${encoding ? `-${encoding}` : ''}"`;
}

function statKey(stat: Stats | null): string {
  return stat ? `${stat.dev}:${stat.ino}:${stat.size}:${Math.floor(stat.mtimeMs)}` : '-';
}

export function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    ...DIRECT_HEADERS,
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': CACHE_NONE,
    'content-length': String(Buffer.byteLength(text)),
  });
  res.end(text);
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...DIRECT_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': CACHE_NONE,
    'content-length': String(Buffer.byteLength(text)),
  });
  res.end(text);
}

/** The web build on the direct listener; `null` from `directWeb` when the build isn't there. */
export interface DirectWeb {
  readonly root: string;
  /** Answers a GET or HEAD for the page or one of its files. */
  serve(req: IncomingMessage, res: ServerResponse, path: string): void;
}

/** The web build at `root`, or null (logged by the caller) when it has no `index.html`. */
export function directWeb(root: string): DirectWeb | null {
  const base = resolve(root);
  const indexFile = join(base, 'index.html');
  if (!existsSync(indexFile)) return null;

  interface CachedIndex {
    key: string;
    raw: { body: Buffer; stat: Stats; etag: string };
    variants: { name: 'br' | 'gzip'; body: Buffer; stat: Stats; etag: string }[];
  }
  let cachedIndex: CachedIndex | null = null;
  const rootEtags = new Map<string, { key: string; etag: string }>();

  const loadIndex = (): CachedIndex | null => {
    const stat = fileStat(indexFile);
    if (!stat) {
      cachedIndex = null;
      return null;
    }
    const variantStats = ENCODINGS.map((e) => ({ ...e, stat: fileStat(indexFile + e.ext) }));
    const key = [statKey(stat), ...variantStats.map((v) => statKey(v.stat))].join('|');
    if (cachedIndex && cachedIndex.key === key) return cachedIndex;
    let body: Buffer;
    try {
      body = readFileSync(indexFile);
    } catch {
      cachedIndex = null;
      return null;
    }
    const variants: CachedIndex['variants'] = [];
    for (const v of variantStats) {
      if (!v.stat) continue;
      try {
        const variantBody = readFileSync(indexFile + v.ext);
        variants.push({
          name: v.name,
          body: variantBody,
          stat: v.stat,
          etag: contentEtag(variantBody, v.name),
        });
      } catch {
        // Sibling disappeared mid-update: serve the uncompressed index instead.
      }
    }
    cachedIndex = {
      key,
      raw: { body, stat, etag: contentEtag(body, null) },
      variants,
    };
    return cachedIndex;
  };

  const revalidatedEtag = (filePath: string, stat: Stats, encoding: string | null): string => {
    if (stat.size > 512 * 1024) return etagOf(stat, encoding);
    const key = statKey(stat);
    const hit = rootEtags.get(filePath);
    if (hit && hit.key === key) return hit.etag;
    try {
      const etag = contentEtag(readFileSync(filePath), encoding);
      if (rootEtags.size >= 64) rootEtags.clear();
      rootEtags.set(filePath, { key, etag });
      return etag;
    } catch {
      return etagOf(stat, encoding);
    }
  };

  const sendIndex = (req: IncomingMessage, res: ServerResponse) => {
    // Re-checked by stat per request so an update replacing the build under a running server takes effect immediately,
    // while unchanged loads stay in memory and answer 304 on matching ETag.
    const index = loadIndex();
    if (!index) {
      sendText(res, 503, 'The web app is being updated. Try again in a moment.');
      return;
    }
    const ok = index.variants.length ? accepted(req.headers['accept-encoding']) : null;
    const chosen = index.variants.find((v) => ok?.has(v.name)) ?? null;
    const sent = chosen ?? index.raw;
    const headers: Record<string, string> = {
      ...DIRECT_HEADERS,
      'content-type': TYPES['.html'] as string,
      'cache-control': CACHE_REVALIDATE,
      'last-modified': sent.stat.mtime.toUTCString(),
      etag: sent.etag,
      ...(index.variants.length ? { vary: 'Accept-Encoding' } : {}),
      ...(chosen ? { 'content-encoding': chosen.name } : {}),
    };
    if (req.headers['if-none-match'] === sent.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    headers['content-length'] = String(sent.body.length);
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : sent.body);
  };

  return {
    root: base,
    serve(req, res, path) {
      if (path.includes('\0')) return sendText(res, 400, 'Bad path.');
      const file = normalize(join(base, path));
      if (file !== base && !file.startsWith(base + sep)) return sendText(res, 404, 'Not found.');
      if (file === indexFile || path === '/') return sendIndex(req, res);
      const immutable = path.startsWith('/assets/');
      const stat = fileStat(file);
      if (!stat) {
        const brFile = `${file}.br`;
        const brStat = immutable ? fileStat(brFile) : null;
        if (!brStat) {
          if (extname(path)) return sendText(res, 404, 'Not found.');
          return sendIndex(req, res);
        }
        const ok = accepted(req.headers['accept-encoding']);
        const sendBr = ok.has('br');
        const etag = etagOf(brStat, sendBr ? 'br' : null);
        const headers: Record<string, string> = {
          ...headersFor(path),
          'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
          'cache-control': CACHE_IMMUTABLE,
          'last-modified': brStat.mtime.toUTCString(),
          etag,
          vary: 'Accept-Encoding',
          ...(sendBr ? { 'content-encoding': 'br' } : {}),
        };
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, headers);
          res.end();
          return;
        }
        if (sendBr) headers['content-length'] = String(brStat.size);
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        if (sendBr) {
          pipeline(createReadStream(brFile), res, () => {});
        } else {
          // Decompress on the fly when the client does not accept Brotli, omitting content-length for chunked streaming.
          pipeline(createReadStream(brFile), createBrotliDecompress(), res, () => {});
        }
        return;
      }
      const variants = ENCODINGS.flatMap((e) => {
        const variant = fileStat(file + e.ext);
        return variant ? [{ ...e, stat: variant }] : [];
      });
      const ok = variants.length ? accepted(req.headers['accept-encoding']) : null;
      const chosen = variants.find((v) => ok?.has(v.name)) ?? null;
      const sent = chosen?.stat ?? stat;
      const sentFile = chosen ? file + chosen.ext : file;
      const etag = immutable
        ? etagOf(sent, chosen?.name ?? null)
        : revalidatedEtag(sentFile, sent, chosen?.name ?? null);
      const headers: Record<string, string> = {
        ...headersFor(path),
        'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': immutable ? CACHE_IMMUTABLE : CACHE_REVALIDATE,
        'last-modified': sent.mtime.toUTCString(),
        etag,
        ...(variants.length ? { vary: 'Accept-Encoding' } : {}),
        ...(chosen ? { 'content-encoding': chosen.name } : {}),
      };
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      headers['content-length'] = String(sent.size);
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      // A browser that goes away mid-download closes the file too, and a file that can't be read ends the answer.
      pipeline(createReadStream(chosen ? file + chosen.ext : file), res, () => {});
    },
  };
}
