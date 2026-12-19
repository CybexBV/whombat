/**
 * What a box's own address answers besides the page itself:
 *
 * - `/.well-known/assetlinks.json`: the contracts' statements for both apps (`BOX_ASSET_LINKS`), cached a day, before
 *   any claim check and never a redirect, so Android's verifier can read them from the box's own host.
 * - `/.well-known/apple-app-site-association`: 404. Neither iPhone app (Whombat, Whombat Home) names a box's host.
 * - `/robots.txt`: nothing but the well-known files.
 * - Every answer carries the page's Content-Security-Policy as a header (`contentSecurityPolicy({box: true})`): the page
 *   talks only to its own origin. No HSTS header: `.app` is preloaded.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SecureContext } from 'node:tls';
import { contentSecurityPolicy } from '@whombat/core/text';
import { DIRECT_PATH } from '@whombat/protocol/direct';
import { BOX_ASSET_LINKS, BOX_ASSET_LINKS_MAX_AGE_S } from '@whombat/protocol/own-address';
import type { DirectDoor } from './tls';

export const DOOR_CACHE_NONE = 'no-store, max-age=0';
/** Where a closed own address redirects browsers. */
export const CLOSED_DOOR_REDIRECT_URL = 'https://app.whombat.com/';
/** Paths preserved across a closed own-address redirect so older invite and add-device links keep working. */
export const CLOSED_DOOR_KEPT_PATHS: ReadonlySet<string> = new Set(['/join', '/add-device']);

/**
 * Computes the `Location` target for a closed own-address redirect. Keeps `/join` and `/add-device` so older invite
 * and add-device links (whose secret sits in the URL fragment, carried by the browser across the 302) still land on
 * the hosted app's matching flow; every other path goes to the bare hosted-app origin.
 */
export function closedDoorRedirectUrl(path: string, redirectTo = CLOSED_DOOR_REDIRECT_URL): string {
  const base = redirectTo.replace(/\/+$/, '');
  const pathname = (path.split('?')[0] ?? '/').replace(/\/+$/, '') || '/';
  if (CLOSED_DOOR_KEPT_PATHS.has(pathname)) return `${base}${pathname}`;
  return `${base}/`;
}

/** Security headers applied to every own-address door answer. */
export const DOOR_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

/** The page's policy on the own address: the box build talks only to its own origin's socket. */
export const OWN_ADDRESS_POLICY = contentSecurityPolicy(
  { controlUrl: 'https://control.invalid', relayOrigins: [], box: true },
  true,
);

export const ROBOTS_TXT = 'User-agent: *\nAllow: /.well-known/\nDisallow: /\n';

const ASSET_LINKS_BODY = JSON.stringify(BOX_ASSET_LINKS);

function send(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  type: string,
  body: string,
  cache: string,
): void {
  res.writeHead(status, {
    ...DOOR_SECURITY_HEADERS,
    'content-security-policy': OWN_ADDRESS_POLICY,
    'content-type': type,
    'cache-control': cache,
    'content-length': String(Buffer.byteLength(body)),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

export function sendDoorText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    ...DOOR_SECURITY_HEADERS,
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': DOOR_CACHE_NONE,
    'content-length': String(Buffer.byteLength(text)),
  });
  res.end(text);
}

/**
 * Checks whether an incoming HTTP/2 `:authority` or HTTP/1.1 `Host` header matches the exact own-address host the
 * TLS connection arrived at (with optional `:443`).
 */
export function doorHostAllowed(req: Pick<IncomingMessage, 'headers'>, host: string): boolean {
  const raw = req.headers[':authority'] ?? req.headers.host;
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : null;
  return Boolean(value && (value === host || value === `${host}:443`));
}

/** The own address's own answers; false for everything the listener answers as on the local network. */
export function ownAddressRoutes(req: IncomingMessage, res: ServerResponse, path: string): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (path === '/.well-known/assetlinks.json') {
    send(req, res, 200, 'application/json', ASSET_LINKS_BODY, `public, max-age=${BOX_ASSET_LINKS_MAX_AGE_S}`);
    return true;
  }
  if (path === '/.well-known/apple-app-site-association') {
    sendDoorText(res, 404, 'Not found.');
    return true;
  }
  if (path === '/robots.txt') {
    send(req, res, 200, 'text/plain; charset=utf-8', ROBOTS_TXT, DOOR_CACHE_NONE);
    return true;
  }
  return false;
}

/**
 * Answers an HTTP request on a closed own-address door:
 *
 * - `DIRECT_PATH` (`/v1/direct`), any method: 403 without CORS or identity JSON, so no app starts a session there.
 * - GET or HEAD: 302 temporary redirect (`no-store`) to `redirectTo` (`https://app.whombat.com/`), preserving `/join`
 *   and `/add-device` (the browser keeps the `#…` fragment) and dropping all other paths, so browsers are not
 *   permanently cached if the owner opens the address again.
 * - Any other method: 405 Method Not Allowed.
 */
export function sendClosedDoorResponse(
  req: Pick<IncomingMessage, 'method'>,
  res: ServerResponse,
  path: string,
  options: { directPath?: string; redirectTo?: string } = {},
): void {
  const directPath = options.directPath ?? DIRECT_PATH;
  if (path === directPath) {
    const text = 'This address is closed.';
    res.writeHead(403, {
      ...DOOR_SECURITY_HEADERS,
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': DOOR_CACHE_NONE,
      'content-length': String(Buffer.byteLength(text)),
    });
    res.end(req.method === 'HEAD' ? undefined : text);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const text = 'Only GET here.';
    res.writeHead(405, {
      ...DOOR_SECURITY_HEADERS,
      allow: 'GET, HEAD',
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': DOOR_CACHE_NONE,
      'content-length': String(Buffer.byteLength(text)),
    });
    res.end(text);
    return;
  }
  const location = closedDoorRedirectUrl(path, options.redirectTo);
  res.writeHead(302, {
    ...DOOR_SECURITY_HEADERS,
    location,
    'cache-control': DOOR_CACHE_NONE,
    'content-length': '0',
  });
  res.end();
}

/**
 * The own address's side of the listener: its hosts and their certificates as the own-address state has them now (the
 * current host, and the one it is leaving while that still works).
 */
export function ownAddressDoor(state: {
  webHosts(): readonly string[];
  contextFor(host: string): SecureContext | null;
  closed?(): boolean;
  redirectTo?: string;
}): DirectDoor {
  const closed = state.closed;
  return {
    hosts: () => state.webHosts(),
    context: (host) => state.contextFor(host),
    routes: ownAddressRoutes,
    policy: OWN_ADDRESS_POLICY,
    ...(closed ? { closed: () => closed.call(state) } : {}),
    ...(state.redirectTo ? { redirectTo: state.redirectTo } : {}),
  };
}
