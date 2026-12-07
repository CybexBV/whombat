/**
 * Whombat's outbound-safe wrapper around `picnic-api` (docs/decisions/picnic.md): every authenticated request goes
 * through Whombat's `sendAuthenticated` (`signedConnectionFetch` / `AdapterContext.send`, which adds the sealed
 * `x-picnic-auth` header, enforces destination policy, DNS pinning, `callTarget` binding and secret echo scrubbing),
 * and every unauthenticated public asset request (RSC client chunks from Picnic's CDN) goes through `fetchUnsigned`
 * (`connectionFetch`, public https only, no redirects, never carrying `x-picnic-auth`).
 *
 * Immutable hashed RSC script chunks and the bootstrap CDN URL are cached briefly in memory so repeated product
 * searches don't re-download client bundles on every call.
 */
import { PICNIC_AGENT, PICNIC_USER_AGENT } from '@whombat/core';
import PicnicClient from 'picnic-api';
import type { AdapterContext } from '../connections/adapters/types';
import { type ConnectionRequest, connectionFetch, signedConnectionFetch } from '../connections/http';
import { picnicAcceptLanguage, picnicDeviceId } from '../connections/provision/picnic';
import { provisionClientId } from '../connections/provision/run';
import type { CatalogConnectionRow } from '../connections/types';
import { OutboundError, type OutboundResponse } from '../lib/outbound';
import type { Services } from '../services';

/** Maximum bytes for a Picnic storefront response (RSC pages can exceed 512 KiB). */
const STOREFRONT_MAX_BYTES = 2 * 1024 * 1024;
/** Maximum bytes for a public Picnic RSC script chunk bundle. */
const CHUNK_MAX_BYTES = 4 * 1024 * 1024;
/** How long a cached `/bootstrap` response stays warm per storefront base URL. */
const BOOTSTRAP_TTL_MS = 60 * 60_000;
/** Most immutable `.script.bundle` chunks kept in memory across searches. */
const CHUNK_CACHE_MAX = 48;

export interface PicnicTransport {
  sendAuthenticated(req: ConnectionRequest, options?: { maxBytes?: number }): Promise<OutboundResponse>;
  fetchUnsigned(req: ConnectionRequest, options?: { maxBytes?: number }): Promise<OutboundResponse>;
}

const chunkCache = new Map<string, ArrayBuffer>();
const bootstrapCache = new Map<string, { expiresAt: number; data: unknown }>();
const generations = new Map<string, number>();

/** Monotonic counter per Picnic connection, bumped by cart/slot writes so the page cache reads fresh state. */
export function picnicGeneration(connectionId: string): number {
  return generations.get(connectionId) ?? 0;
}

export function bumpPicnicGeneration(connectionId: string): void {
  generations.set(connectionId, (generations.get(connectionId) ?? 0) + 1);
}

/** Clears the in-memory chunk and bootstrap caches (tests). */
export function clearPicnicAssetCaches(): void {
  chunkCache.clear();
  bootstrapCache.clear();
}

function toWebHeaders(raw: Readonly<Record<string, string | string[] | undefined>>): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

function countryCodeOf(country: string | undefined): 'NL' | 'DE' | 'FR' {
  const upper = (country ?? 'nl').toUpperCase();
  if (upper === 'DE') return 'DE';
  if (upper === 'FR') return 'FR';
  return 'NL';
}

export class WhombatPicnicClient extends PicnicClient {
  private readonly transport: PicnicTransport;
  private readonly acceptLanguage: string;

  constructor(options: {
    baseUrl: string;
    country: string | undefined;
    deviceId: string;
    transport: PicnicTransport;
  }) {
    super({
      countryCode: countryCodeOf(options.country),
      url: options.baseUrl.replace(/\/+$/, ''),
      deviceId: options.deviceId,
      agent: PICNIC_AGENT,
      // Auth is always injected per-request by Whombat's signedConnectionFetch, never held on the client.
      authKey: undefined,
    });
    this.transport = options.transport;
    this.acceptLanguage = picnicAcceptLanguage(options.country);
  }

  override async sendRequestWithHeaders<TRequestData, TResponseData>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    data: TRequestData | null = null,
    options: {
      includePicnicHeaders?: boolean;
      headers?: Record<string, string>;
      authenticated?: boolean;
      binary?: boolean;
      contentType?: string;
    } = {},
  ): Promise<{ data: TResponseData; headers: Headers }> {
    const requestUrl = /^https?:\/\//.test(path) ? path : `${this.url}${path}`;
    const sameOrigin = new URL(requestUrl).origin === new URL(this.url).origin;
    const sendAuthKey = options.authenticated ?? sameOrigin;
    if (sendAuthKey && !sameOrigin) {
      throw new OutboundError('destination', 'Picnic credentials stay on Picnic’s storefront.');
    }

    // Serve immutable hashed RSC chunks and recent `/bootstrap` responses from memory when possible.
    if (method === 'GET' && !sendAuthKey && options.binary && requestUrl.endsWith('.script.bundle')) {
      const cached = chunkCache.get(requestUrl);
      if (cached) return { data: cached as TResponseData, headers: new Headers() };
    }
    if (method === 'GET' && sendAuthKey && path === '/bootstrap') {
      const cached = bootstrapCache.get(this.url);
      if (cached && cached.expiresAt > Date.now()) {
        return { data: cached.data as TResponseData, headers: new Headers() };
      }
    }

    const isRawBody = data instanceof Blob || data instanceof ArrayBuffer || ArrayBuffer.isView(data);
    const headers: Record<string, string> = {
      'User-Agent': PICNIC_USER_AGENT,
      'Accept-Language': this.acceptLanguage,
      ...(isRawBody
        ? { 'Content-Type': options.contentType ?? 'application/octet-stream' }
        : { 'Content-Type': 'application/json; charset=UTF-8' }),
      ...(sendAuthKey && options.includePicnicHeaders
        ? { 'x-picnic-agent': this.agent, 'x-picnic-did': this.deviceId }
        : {}),
      ...(options.headers ?? {}),
    };

    let body: string | Buffer | undefined;
    if (data !== null && data !== undefined) {
      if (data instanceof Blob) body = Buffer.from(await data.arrayBuffer());
      else if (data instanceof ArrayBuffer) body = Buffer.from(data);
      else if (ArrayBuffer.isView(data)) body = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      else body = JSON.stringify(data);
    }

    const req: ConnectionRequest = {
      method,
      url: requestUrl,
      headers,
      ...(body !== undefined ? { body } : {}),
    };
    const res = sendAuthKey
      ? await this.transport.sendAuthenticated(req, { maxBytes: STOREFRONT_MAX_BYTES })
      : await this.transport.fetchUnsigned(req, { maxBytes: CHUNK_MAX_BYTES });

    const webHeaders = toWebHeaders(res.headers);
    if (res.status < 200 || res.status >= 300) {
      const text = res.body.toString('utf8');
      throw new PicnicClient.PicnicApiError(res.status, '', text);
    }

    if (options.binary) {
      const copy = new Uint8Array(res.body.byteLength);
      copy.set(res.body);
      const buf = copy.buffer;
      if (method === 'GET' && !sendAuthKey && requestUrl.endsWith('.script.bundle')) {
        if (chunkCache.size >= CHUNK_CACHE_MAX) {
          const oldest = chunkCache.keys().next().value;
          if (oldest) chunkCache.delete(oldest);
        }
        chunkCache.set(requestUrl, buf);
      }
      return { data: buf as TResponseData, headers: webHeaders };
    }

    const text = res.body.toString('utf8');
    if (!text) return { data: undefined as TResponseData, headers: webHeaders };
    const contentType = webHeaders.get('content-type') ?? '';
    const parsed = contentType.includes('text/x-component') ? text : JSON.parse(text);
    if (method === 'GET' && sendAuthKey && path === '/bootstrap') {
      bootstrapCache.set(this.url, { expiresAt: Date.now() + BOOTSTRAP_TTL_MS, data: parsed });
    }
    return { data: parsed as TResponseData, headers: webHeaders };
  }
}

/** Builds a Picnic client for an adapter tool call, bound to `ctx.send` (its `callTarget`) and `ctx.fetchUnsigned`. */
export function picnicClientForAdapter(ctx: AdapterContext): WhombatPicnicClient {
  const call = ctx.call;
  const clientId = call ? provisionClientId(call.services, call.burrowId) : 'test';
  const fetchUnsigned =
    ctx.fetchUnsigned ??
    (call
      ? (req: ConnectionRequest, options?: { maxBytes?: number }) =>
          connectionFetch(
            call.services,
            req.url,
            {
              method: req.method,
              ...(req.headers ? { headers: req.headers } : {}),
              ...(req.body !== undefined ? { body: req.body } : {}),
            },
            {
              effect: 'connections.public_asset',
              idempotent: true,
              ...(options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
            },
          )
      : (req: ConnectionRequest, options?: { maxBytes?: number }) => ctx.send(req, options));
  return new WhombatPicnicClient({
    baseUrl: ctx.baseUrl,
    country: ctx.fields.country,
    deviceId: picnicDeviceId(clientId),
    transport: {
      sendAuthenticated: (req, options) => ctx.send(req, options),
      fetchUnsigned,
    },
  });
}

/** Builds a Picnic client for dashboard reads (`things/kinds/home/picnic.ts`). */
export function picnicClientForRow(services: Services, row: CatalogConnectionRow): WhombatPicnicClient {
  return new WhombatPicnicClient({
    baseUrl: row.baseUrl,
    country: row.fields.country,
    deviceId: picnicDeviceId(provisionClientId(services, row.burrowId)),
    transport: {
      sendAuthenticated: (req, options) => signedConnectionFetch(services, row, req, options),
      fetchUnsigned: (req, options) =>
        connectionFetch(
          services,
          req.url,
          {
            method: req.method,
            ...(req.headers ? { headers: req.headers } : {}),
            ...(req.body !== undefined ? { body: req.body } : {}),
          },
          { effect: 'connections.public_asset', idempotent: true, ...options },
        ),
    },
  });
}
