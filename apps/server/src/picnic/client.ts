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
import { onConnectionLifecycle } from '../connections/lifecycle';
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
/** Total byte ceiling for cached `.script.bundle` chunks. */
const CHUNK_CACHE_MAX_BYTES = 24 * 1024 * 1024;

export interface PicnicTransport {
  sendAuthenticated(req: ConnectionRequest, options?: { maxBytes?: number }): Promise<OutboundResponse>;
  fetchUnsigned(req: ConnectionRequest, options?: { maxBytes?: number }): Promise<OutboundResponse>;
}

interface PicnicServiceState {
  bootstrap: Map<string, { expiresAt: number; data: unknown }>;
  generations: Map<string, number>;
}

const chunkCache = new Map<string, ArrayBuffer>();
let chunkCacheBytes = 0;
const defaultBootstrapCache = new Map<string, { expiresAt: number; data: unknown }>();
const defaultGenerations = new Map<string, number>();
const serviceStates = new WeakMap<Services, PicnicServiceState>();

function stateOf(services?: Services): PicnicServiceState {
  if (!services) return { bootstrap: defaultBootstrapCache, generations: defaultGenerations };
  let state = serviceStates.get(services);
  if (!state) {
    const created: PicnicServiceState = { bootstrap: new Map(), generations: new Map() };
    serviceStates.set(services, created);
    onConnectionLifecycle(services, (event) => {
      if (event.type === 'removed' || event.type === 'credential') {
        const prefix = `${event.connectionId}:`;
        for (const key of [...created.bootstrap.keys()]) {
          if (key.startsWith(prefix)) created.bootstrap.delete(key);
        }
        if (event.type === 'removed') created.generations.delete(event.connectionId);
      }
    });
    state = created;
  }
  return state;
}

function putChunk(url: string, buf: ArrayBuffer): void {
  if (buf.byteLength > CHUNK_CACHE_MAX_BYTES) return;
  const existing = chunkCache.get(url);
  if (existing) {
    chunkCacheBytes -= existing.byteLength;
    chunkCache.delete(url);
  }
  chunkCache.set(url, buf);
  chunkCacheBytes += buf.byteLength;
  while (chunkCache.size > CHUNK_CACHE_MAX || chunkCacheBytes > CHUNK_CACHE_MAX_BYTES) {
    const oldest = chunkCache.keys().next().value;
    if (oldest === undefined || oldest === url) break;
    const removed = chunkCache.get(oldest);
    chunkCache.delete(oldest);
    if (removed) chunkCacheBytes -= removed.byteLength;
  }
}

/** Monotonic counter per Picnic connection, bumped by cart/slot writes so the page cache reads fresh state. */
export function picnicGeneration(connectionId: string, services?: Services): number {
  return stateOf(services).generations.get(connectionId) ?? 0;
}

export function bumpPicnicGeneration(connectionId: string, services?: Services): void {
  const gens = stateOf(services).generations;
  gens.set(connectionId, (gens.get(connectionId) ?? 0) + 1);
}

/** Clears the in-memory chunk and bootstrap caches (tests). */
export function clearPicnicAssetCaches(services?: Services): void {
  chunkCache.clear();
  chunkCacheBytes = 0;
  defaultBootstrapCache.clear();
  defaultGenerations.clear();
  if (services) {
    const state = serviceStates.get(services);
    state?.bootstrap.clear();
    state?.generations.clear();
  }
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
  private readonly services: Services | undefined;
  private readonly connectionId: string | undefined;

  constructor(options: {
    baseUrl: string;
    country: string | undefined;
    deviceId: string;
    transport: PicnicTransport;
    services?: Services;
    connectionId?: string;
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
    this.services = options.services;
    this.connectionId = options.connectionId;
  }

  private nowMs(): number {
    return this.services?.clock().getTime() ?? Date.now();
  }

  private bootstrapKey(): string {
    return this.connectionId ? `${this.connectionId}:${this.url}` : this.url;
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
      const cached = stateOf(this.services).bootstrap.get(this.bootstrapKey());
      if (cached && cached.expiresAt > this.nowMs()) {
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
        putChunk(requestUrl, buf);
      }
      return { data: buf as TResponseData, headers: webHeaders };
    }

    const text = res.body.toString('utf8');
    if (!text) return { data: undefined as TResponseData, headers: webHeaders };
    const contentType = webHeaders.get('content-type') ?? '';
    const parsed = contentType.includes('text/x-component') ? text : JSON.parse(text);
    if (method === 'GET' && sendAuthKey && path === '/bootstrap') {
      stateOf(this.services).bootstrap.set(this.bootstrapKey(), {
        expiresAt: this.nowMs() + BOOTSTRAP_TTL_MS,
        data: parsed,
      });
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
    ...(call ? { services: call.services, connectionId: call.connectionId } : {}),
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
    services,
    connectionId: row.id,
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
