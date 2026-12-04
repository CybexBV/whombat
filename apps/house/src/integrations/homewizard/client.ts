// Typed HomeWizard local API v1 (HTTP via `ctx.fetch`) and v2 (verified HTTPS via `HomeWizardTransport`) client.
import type { z } from 'zod';
import type { IntegrationContext } from '../integration.js';
import {
  type HomeWizardDeviceInfo,
  HomeWizardDeviceInfoSchema,
  type HomeWizardV1Data,
  HomeWizardV1DataSchema,
  HomeWizardV1ErrorSchema,
  type HomeWizardV1State,
  HomeWizardV1StateSchema,
  type HomeWizardV2Batteries,
  HomeWizardV2BatteriesSchema,
  HomeWizardV2ErrorSchema,
  type HomeWizardV2Measurement,
  HomeWizardV2MeasurementSchema,
  type HomeWizardV2System,
  HomeWizardV2SystemSchema,
  type HomeWizardV2UserEntry,
  HomeWizardV2UserListSchema,
  type HomeWizardV2UserResponse,
  HomeWizardV2UserResponseSchema,
} from './protocol.js';
import {
  formatHostForUrl,
  HomeWizardNetworkError,
  HomeWizardTimeoutError,
  type HomeWizardTransport,
} from './transport.js';

export const DEFAULT_V1_PORT = 80;
export const DEFAULT_V2_PORT = 443;
export const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;

export interface ParsedHostInput {
  host: string;
  port: number | null;
  scheme: 'http' | 'https' | null;
}

function hasWhitespaceOrControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Parses a host or URL typed by a person: accepts IPv4, IPv6 (`2001:db8::1` or `[2001:db8::1]`), hostnames,
 * optional `http://` or `https://`, and optional `:port`. Rejects paths, credentials, whitespace, and control chars.
 */
export function parseHostInput(raw: string): ParsedHostInput | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 255) return null;
  if (hasWhitespaceOrControl(trimmed)) return null;

  let scheme: 'http' | 'https' | null = null;
  let rest = trimmed;
  if (/^https:\/\//i.test(rest)) {
    scheme = 'https';
    rest = rest.slice(8);
  } else if (/^http:\/\//i.test(rest)) {
    scheme = 'http';
    rest = rest.slice(7);
  } else if (rest.includes('://')) {
    return null;
  }

  // Strip a single trailing slash (e.g. `http://192.0.2.10/`) but reject paths, queries, or userinfo.
  if (rest.endsWith('/')) rest = rest.slice(0, -1);
  if (!rest || /[/?#@]/.test(rest)) return null;

  let host = rest;
  let port: number | null = null;

  if (rest.startsWith('[')) {
    const end = rest.indexOf(']');
    if (end < 2) return null;
    host = rest.slice(1, end);
    const tail = rest.slice(end + 1);
    if (tail) {
      if (!tail.startsWith(':')) return null;
      const p = parsePort(tail.slice(1));
      if (p === null) return null;
      port = p;
    }
  } else {
    const colonCount = (rest.match(/:/g) ?? []).length;
    if (colonCount === 1) {
      const idx = rest.indexOf(':');
      host = rest.slice(0, idx);
      const p = parsePort(rest.slice(idx + 1));
      if (p === null) return null;
      port = p;
    }
    // Multiple colons without brackets => bare IPv6 address.
  }

  if (!host || !/^[a-zA-Z0-9._:-]+$/.test(host)) return null;
  return { host, port, scheme };
}

function parsePort(raw: string): number | null {
  if (!/^\d{1,5}$/.test(raw)) return null;
  const n = Number.parseInt(raw, 10);
  return n >= 1 && n <= 65535 ? n : null;
}

function clipDetail(text: string | null): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  return trimmed ? trimmed.slice(0, 300) : null;
}

/** Structured error raised when a HomeWizard device answers with an error HTTP status or invalid payload. */
export class HomeWizardApiError extends Error {
  readonly status: number;
  readonly apiCode: string | null;
  readonly detail: string | null;
  readonly apiVersion: 'v1' | 'v2';

  constructor(opts: {
    apiVersion: 'v1' | 'v2';
    status: number;
    apiCode: string | null;
    detail: string | null;
    message?: string;
  }) {
    super(opts.message ?? opts.detail ?? `HomeWizard ${opts.apiVersion} HTTP ${opts.status}`);
    this.name = 'HomeWizardApiError';
    this.apiVersion = opts.apiVersion;
    this.status = opts.status;
    this.apiCode = opts.apiCode;
    this.detail = clipDetail(opts.detail);
  }

  get isApiDisabled(): boolean {
    return this.apiVersion === 'v1' && (this.apiCode === '202' || this.status === 403);
  }

  get isSwitchLock(): boolean {
    return (
      (this.apiVersion === 'v1' && this.apiCode === '8') ||
      (this.apiVersion === 'v2' && this.apiCode === 'request:switch-lock-enabled')
    );
  }

  get isUnauthorized(): boolean {
    return this.status === 401 || (this.apiVersion === 'v2' && this.apiCode === 'user:unauthorized');
  }

  get isButtonNotPressed(): boolean {
    return this.apiVersion === 'v2' && this.apiCode === 'user:creation-not-enabled';
  }

  get isNoStorage(): boolean {
    return this.apiVersion === 'v2' && this.apiCode === 'user:no-storage';
  }

  get isNotSupported(): boolean {
    return (
      this.status === 404 ||
      this.status === 405 ||
      (this.apiVersion === 'v2' && this.apiCode === 'request:api-version-not-supported')
    );
  }

  get isInvalidParam(): boolean {
    return (
      (this.apiVersion === 'v1' && this.apiCode === '7') ||
      (this.apiVersion === 'v2' && Boolean(this.apiCode?.startsWith('json:parameter-')))
    );
  }
}

/** Raised when a device answered HTTP 200 with a body that does not match HomeWizard's JSON schema. */
export class HomeWizardBadResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HomeWizardBadResponseError';
  }
}

function parseJsonSafe(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function parseWithSchema<T>(schema: z.ZodType<T>, body: string, label: string): T {
  const parsed = parseJsonSafe(body);
  if (parsed === undefined) throw new HomeWizardBadResponseError(`${label}: invalid JSON`);
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new HomeWizardBadResponseError(`${label}: unexpected payload`);
  }
  return result.data;
}

function v1Url(host: string, port: number, path: string): string {
  const authority = port === DEFAULT_V1_PORT ? formatHostForUrl(host) : `${formatHostForUrl(host)}:${port}`;
  return `http://${authority}${path}`;
}

function classifyFetchError(err: unknown): Error {
  if (err instanceof HomeWizardApiError || err instanceof HomeWizardBadResponseError) return err;
  if (err instanceof HomeWizardTimeoutError || err instanceof HomeWizardNetworkError) return err;
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return new HomeWizardTimeoutError(err.message);
  }
  const msg = err instanceof Error ? err.message : 'Fetch failed';
  return new HomeWizardNetworkError(msg, true);
}

async function v1Request(
  ctx: IntegrationContext,
  host: string,
  port: number,
  method: 'GET' | 'PUT',
  path: string,
  body?: Record<string, unknown>,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<string> {
  const url = v1Url(host, port, path);
  let res: Response;
  try {
    res = await ctx.fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([ctx.signal, signal]) : ctx.signal,
      timeoutMs,
    });
  } catch (err) {
    throw classifyFetchError(err);
  }

  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    throw new HomeWizardNetworkError(err instanceof Error ? err.message : 'Failed reading reply', false);
  }

  if (res.status < 200 || res.status >= 300) {
    const raw = parseJsonSafe(text);
    const parsed = HomeWizardV1ErrorSchema.safeParse(raw);
    if (parsed.success) {
      throw new HomeWizardApiError({
        apiVersion: 'v1',
        status: res.status,
        apiCode: String(parsed.data.error.id),
        detail: parsed.data.error.description,
      });
    }
    throw new HomeWizardApiError({
      apiVersion: 'v1',
      status: res.status,
      apiCode: null,
      detail: clipDetail(text) ?? `HTTP ${res.status}`,
    });
  }
  return text;
}

export async function v1GetInfo(
  ctx: IntegrationContext,
  host: string,
  port = DEFAULT_V1_PORT,
): Promise<HomeWizardDeviceInfo> {
  const body = await v1Request(ctx, host, port, 'GET', '/api');
  return parseWithSchema(HomeWizardDeviceInfoSchema, body, 'v1 /api');
}

export async function v1GetData(
  ctx: IntegrationContext,
  host: string,
  port = DEFAULT_V1_PORT,
): Promise<HomeWizardV1Data> {
  const body = await v1Request(ctx, host, port, 'GET', '/api/v1/data');
  return parseWithSchema(HomeWizardV1DataSchema, body, 'v1 /api/v1/data');
}

export async function v1GetState(
  ctx: IntegrationContext,
  host: string,
  port = DEFAULT_V1_PORT,
): Promise<HomeWizardV1State> {
  const body = await v1Request(ctx, host, port, 'GET', '/api/v1/state');
  return parseWithSchema(HomeWizardV1StateSchema, body, 'v1 /api/v1/state');
}

export async function v1SetState(
  ctx: IntegrationContext,
  host: string,
  port: number,
  patch: { power_on?: boolean; switch_lock?: boolean; brightness?: number },
  signal?: AbortSignal,
): Promise<HomeWizardV1State> {
  const body = await v1Request(ctx, host, port, 'PUT', '/api/v1/state', patch, undefined, signal);
  return parseWithSchema(HomeWizardV1StateSchema, body, 'v1 PUT /api/v1/state');
}

export async function v1Identify(
  ctx: IntegrationContext,
  host: string,
  port = DEFAULT_V1_PORT,
  signal?: AbortSignal,
): Promise<void> {
  await v1Request(ctx, host, port, 'PUT', '/api/v1/identify', undefined, undefined, signal);
}

export interface V2ClientTarget {
  host: string;
  port: number;
  certId: string | null;
  token: string;
  caCertPem?: string;
}

async function v2Request(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  opts: {
    host: string;
    port: number;
    certId: string | null;
    token?: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    path: string;
    body?: Record<string, unknown>;
    timeoutMs?: number;
    caCertPem?: string;
    signal?: AbortSignal;
  },
): Promise<{ status: number; body: string; peerCertId: string | null }> {
  const headers: Record<string, string> = {
    'X-Api-Version': '2',
  };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await transport.httpsRequest(ctx, {
    host: opts.host,
    port: opts.port,
    path: opts.path,
    method: opts.method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    expectedCertId: opts.certId,
    timeoutMs: opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    caCertPem: opts.caCertPem,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });

  if (res.status < 200 || res.status >= 300) {
    const raw = parseJsonSafe(res.body);
    const parsed = HomeWizardV2ErrorSchema.safeParse(raw);
    if (parsed.success) {
      throw new HomeWizardApiError({
        apiVersion: 'v2',
        status: res.status,
        apiCode: parsed.data.error,
        detail: parsed.data.error,
      });
    }
    throw new HomeWizardApiError({
      apiVersion: 'v2',
      status: res.status,
      apiCode: null,
      detail: clipDetail(res.body) ?? `HTTP ${res.status}`,
    });
  }

  return { status: res.status, body: res.body, peerCertId: res.peerCertId };
}

export async function v2CreateUser(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  opts: { host: string; port: number; certId: string | null; userName: string; caCertPem?: string },
): Promise<{ user: HomeWizardV2UserResponse; peerCertId: string | null }> {
  const res = await v2Request(ctx, transport, {
    host: opts.host,
    port: opts.port,
    certId: opts.certId,
    method: 'POST',
    path: '/api/user',
    body: { name: opts.userName },
    caCertPem: opts.caCertPem,
  });
  return {
    user: parseWithSchema(HomeWizardV2UserResponseSchema, res.body, 'v2 POST /api/user'),
    peerCertId: res.peerCertId,
  };
}

export async function v2ListUsers(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  target: V2ClientTarget,
): Promise<HomeWizardV2UserEntry[]> {
  const res = await v2Request(ctx, transport, {
    ...target,
    method: 'GET',
    path: '/api/user',
  });
  return parseWithSchema(HomeWizardV2UserListSchema, res.body, 'v2 GET /api/user');
}

export async function v2DeleteUser(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  target: V2ClientTarget,
  name: string,
): Promise<void> {
  await v2Request(ctx, transport, {
    ...target,
    method: 'DELETE',
    path: '/api/user',
    body: { name },
  });
}

export async function v2GetInfo(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  target: V2ClientTarget,
): Promise<{ info: HomeWizardDeviceInfo; peerCertId: string | null }> {
  const res = await v2Request(ctx, transport, {
    ...target,
    method: 'GET',
    path: '/api',
  });
  return {
    info: parseWithSchema(HomeWizardDeviceInfoSchema, res.body, 'v2 /api'),
    peerCertId: res.peerCertId,
  };
}

export async function v2GetMeasurement(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  target: V2ClientTarget,
): Promise<HomeWizardV2Measurement> {
  const res = await v2Request(ctx, transport, {
    ...target,
    method: 'GET',
    path: '/api/measurement',
  });
  return parseWithSchema(HomeWizardV2MeasurementSchema, res.body, 'v2 /api/measurement');
}

export async function v2GetSystem(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  target: V2ClientTarget,
): Promise<HomeWizardV2System> {
  const res = await v2Request(ctx, transport, {
    ...target,
    method: 'GET',
    path: '/api/system',
  });
  return parseWithSchema(HomeWizardV2SystemSchema, res.body, 'v2 /api/system');
}

export async function v2SetSystem(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  target: V2ClientTarget,
  patch: {
    power_on?: boolean;
    switch_lock?: boolean;
    status_led_brightness_pct?: number;
    cloud_enabled?: boolean;
  },
  signal?: AbortSignal,
): Promise<HomeWizardV2System> {
  const res = await v2Request(ctx, transport, {
    ...target,
    method: 'PUT',
    path: '/api/system',
    body: patch,
    signal,
  });
  return parseWithSchema(HomeWizardV2SystemSchema, res.body, 'v2 PUT /api/system');
}

export async function v2Identify(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  target: V2ClientTarget,
  signal?: AbortSignal,
): Promise<void> {
  await v2Request(ctx, transport, {
    ...target,
    method: 'PUT',
    path: '/api/system/identify',
    signal,
  });
}

export async function v2GetBatteries(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  target: V2ClientTarget,
): Promise<HomeWizardV2Batteries> {
  const res = await v2Request(ctx, transport, {
    ...target,
    method: 'GET',
    path: '/api/batteries',
  });
  return parseWithSchema(HomeWizardV2BatteriesSchema, res.body, 'v2 /api/batteries');
}

export async function v2SetBatteries(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  target: V2ClientTarget,
  patch: { mode?: string; permissions?: string[]; charge_to_full?: boolean },
  signal?: AbortSignal,
): Promise<HomeWizardV2Batteries> {
  const res = await v2Request(ctx, transport, {
    ...target,
    method: 'PUT',
    path: '/api/batteries',
    body: patch,
    signal,
  });
  return parseWithSchema(HomeWizardV2BatteriesSchema, res.body, 'v2 PUT /api/batteries');
}
