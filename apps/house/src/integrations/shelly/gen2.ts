// Shelly Gen2 / Gen3 / Gen4 HTTP Digest RPC client (serialized per device), WebSocket `/rpc` push client
// (`NotifyStatus`, `NotifyEvent`, keepalive timeout, reconnect backoff, mDNS MAC rediscovery), and
// outbound WebSocket listener support for sleeping battery devices.
import { randomBytes } from 'node:crypto';
import { type HouseActionErrorCode, type HouseCapabilityState, mixRgbWhite } from '@whombat/core';
import { type ActionDeadline, notSent, tooLate } from '../deadline.js';
import type {
  InstanceEvents,
  InstanceHealthReason,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeCapability,
  NativeDevice,
} from '../integration.js';
import {
  buildHttpDigestHeader,
  buildRpcAuthObject,
  type HttpDigestChallenge,
  parseRpcAuthChallenge,
  parseWwwAuthenticate,
  type RpcAuthChallenge,
} from './auth.js';
import { rediscoverHostByMac } from './discovery.js';
import { formatHostUrl } from './gen1.js';
import {
  type Gen2ChannelSpec,
  type Gen2DynamicComponent,
  type Gen2Mapped,
  mapGen2Devices,
  mergeGen2Status,
} from './gen2-map.js';
import {
  DEFAULT_BLU_WAKE_INTERVAL_SEC,
  defaultWakeIntervalSec,
  friendlyModelName,
  normalizeMac,
  SLEEP_EXPIRY_MARGIN,
} from './models.js';
import { formatOutboundWsUrl, getSharedOutboundWsHub, maskOutboundWsUrl } from './outbound-ws.js';
import { type ShellyConfig, type ShellyTransports, type ShellyWebSocket, WS_OPEN } from './types.js';

const HTTP_TIMEOUT_MS = 5_000;
const DEFAULT_RECONNECT_BASE_MS = 2_000;
const DEFAULT_RECONNECT_MAX_MS = 60_000;
const DEFAULT_FALLBACK_POLL_MS = 30_000;
const DEFAULT_SLEEP_CHECK_MS = 30_000;
const DEFAULT_WS_KEEPALIVE_MS = 60_000;
const DEFAULT_WS_KEEPALIVE_TIMEOUT_MS = 10_000;
const DEFAULT_REDISCOVER_THROTTLE_MS = 60_000;
const DEFAULT_AUTH_RETRY_MS = 5 * 60_000;
const DEFAULT_LISTEN_RETRY_BASE_MS = 5_000;
const DEFAULT_LISTEN_RETRY_MAX_MS = 5 * 60_000;
const GEN2_USERNAME = 'admin';

export interface Gen2RpcResult {
  ok: true;
  data: unknown;
}

export interface Gen2RpcFailure {
  ok: false;
  /** HTTP status code, or 0 for network/timeout error. */
  status: number;
  rpcCode: number | null;
  detail: string | null;
  networkError: boolean;
  /** True when it was never sent (or never sent again) because its action's deadline passed first. */
  late?: true;
}

export interface Gen2CallOptions {
  httpMethod?: 'GET' | 'POST';
  timeoutMs?: number;
  isCommand?: boolean;
  /** The action a command belongs to: sent (and retried) only before its deadline, ended by its signal. */
  deadline?: ActionDeadline;
}

export interface Gen2HttpClient {
  setEndpoint(host: string, port: number): void;
  call(
    method: string,
    params?: Record<string, unknown>,
    opts?: Gen2CallOptions,
  ): Promise<Gen2RpcResult | Gen2RpcFailure>;
}

const LATE: Gen2RpcFailure = {
  ok: false,
  status: 0,
  rpcCode: null,
  detail: null,
  networkError: false,
  late: true,
};

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function formatWsUrl(host: string, port: number): string {
  const bare = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return port === 80 ? `ws://${bare}/rpc` : `ws://${bare}:${port}/rpc`;
}

/** Wraps Node 24's built-in global `WebSocket` into the `ShellyWebSocket` interface. */
export function createNodeWebSocket(url: string): ShellyWebSocket {
  const ws = new WebSocket(url);
  return {
    get readyState() {
      return ws.readyState;
    },
    send(data: string) {
      ws.send(data);
    },
    close(code?: number, reason?: string) {
      ws.close(code, reason);
    },
    onOpen(fn) {
      ws.addEventListener('open', () => fn());
    },
    onMessage(fn) {
      ws.addEventListener('message', (ev) => {
        if (typeof ev.data === 'string') fn(ev.data);
      });
    },
    onClose(fn) {
      ws.addEventListener('close', (ev) => fn(ev.code, ev.reason));
    },
    onError(fn) {
      ws.addEventListener('error', () => fn(new Error('WebSocket error')));
    },
  };
}

/**
 * Creates a Shelly Gen2/3/4 HTTP RPC client using `/rpc/<Method>` with RFC 7616 SHA-256 Digest auth.
 * Calls are serialized one at a time per device so `nc` rises strictly without nonce races.
 * Retries once on explicit HTTP 401 Digest challenges, and on HTTP 429 for reads only (never commands).
 */
export function createGen2HttpClient(
  ctx: IntegrationContext,
  opts: { host: string; port: number; password: string | null },
): Gen2HttpClient {
  let baseUrl = formatHostUrl(opts.host, opts.port);
  let cachedChallenge: HttpDigestChallenge | null = null;
  let nc = 0;
  let serialQueue: Promise<void> = Promise.resolve();

  async function doFetch(
    httpMethod: 'GET' | 'POST',
    uri: string,
    bodyStr: string | undefined,
    challenge: HttpDigestChallenge | null,
    timeoutMs: number,
    actionSignal: AbortSignal | null,
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (bodyStr !== undefined) headers['Content-Type'] = 'application/json';
    if (challenge && opts.password !== null) {
      nc += 1;
      headers.Authorization = buildHttpDigestHeader(challenge, {
        username: GEN2_USERNAME,
        password: opts.password,
        method: httpMethod,
        uri,
        nc,
      });
    }
    return ctx.fetch(`${baseUrl}${uri}`, {
      method: httpMethod,
      headers,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
      signal: actionSignal ? AbortSignal.any([ctx.signal, actionSignal]) : ctx.signal,
      timeoutMs,
    });
  }

  async function executeCall(
    method: string,
    params?: Record<string, unknown>,
    callOpts?: Gen2CallOptions,
  ): Promise<Gen2RpcResult | Gen2RpcFailure> {
    const httpMethod = callOpts?.httpMethod ?? (params && Object.keys(params).length > 0 ? 'POST' : 'GET');
    const timeoutMs = callOpts?.timeoutMs ?? HTTP_TIMEOUT_MS;
    const isCommand = Boolean(callOpts?.isCommand);
    const deadline = callOpts?.deadline ?? null;
    // A command waits its turn behind other calls: once its action's deadline passed, it isn't sent.
    if (deadline && tooLate(deadline, ctx.now())) return LATE;
    let uri = `/rpc/${method}`;
    let bodyStr: string | undefined;

    if (httpMethod === 'GET' && params && Object.keys(params).length > 0) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined) qs.set(k, String(v));
      }
      uri = `${uri}?${qs.toString()}`;
    } else if (httpMethod === 'POST') {
      bodyStr = JSON.stringify(params ?? {});
    }

    const sendOnce = async (
      challenge: HttpDigestChallenge | null,
    ): Promise<{ ok: true; res: Response } | { ok: false; failure: Gen2RpcFailure }> => {
      try {
        const res = await doFetch(httpMethod, uri, bodyStr, challenge, timeoutMs, deadline?.signal ?? null);
        return { ok: true, res };
      } catch (err) {
        return {
          ok: false,
          failure: {
            ok: false,
            status: 0,
            rpcCode: null,
            detail: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
            networkError: true,
          },
        };
      }
    };

    let attempt = await sendOnce(cachedChallenge);
    if (!attempt.ok) return attempt.failure;
    let res = attempt.res;

    // On HTTP 429 during a read, treat it like a stale nonce and retry once (never retry commands after 429).
    if (res.status === 429 && !isCommand) {
      cachedChallenge = null;
      nc = 0;
      const freshFrom429 = parseWwwAuthenticate(res.headers.get('www-authenticate'));
      if (freshFrom429) cachedChallenge = freshFrom429;
      attempt = await sendOnce(cachedChallenge);
      if (!attempt.ok) return attempt.failure;
      res = attempt.res;
    }

    // Retry once on an explicit HTTP 401 Digest challenge (device rejected auth before executing the method), but
    // never after the action's deadline.
    if (res.status === 401 && opts.password !== null) {
      const fresh = parseWwwAuthenticate(res.headers.get('www-authenticate'));
      if (fresh) {
        cachedChallenge = fresh;
        nc = 0;
        if (deadline && tooLate(deadline, ctx.now())) return LATE;
        attempt = await sendOnce(cachedChallenge);
        if (!attempt.ok) return attempt.failure;
        res = attempt.res;
        if (res.status === 401) {
          // Clear rejected challenge so the next backoff probe fetches a fresh nonce.
          cachedChallenge = null;
          nc = 0;
        }
      }
    }

    const rawText = await res.text().catch(() => '');
    let parsed: unknown = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }
    const parsedObj = asObj(parsed);

    if (!res.ok) {
      const rpcCode = typeof parsedObj?.code === 'number' ? parsedObj.code : null;
      const msg =
        typeof parsedObj?.message === 'string' && parsedObj.message.trim()
          ? parsedObj.message.trim()
          : rawText.trim() || res.statusText || null;
      return {
        ok: false,
        status: res.status,
        rpcCode,
        detail: msg ? msg.slice(0, 300) : null,
        networkError: false,
      };
    }

    const rpcErr = asObj(parsedObj?.error);
    if (rpcErr) {
      const rpcCode = typeof rpcErr.code === 'number' ? rpcErr.code : null;
      const msg = typeof rpcErr.message === 'string' ? rpcErr.message.trim().slice(0, 300) : null;
      return { ok: false, status: rpcCode === 401 ? 401 : 400, rpcCode, detail: msg, networkError: false };
    }

    return { ok: true, data: parsed };
  }

  return {
    setEndpoint(host, port) {
      baseUrl = formatHostUrl(host, port);
      cachedChallenge = null;
      nc = 0;
    },
    call(method, params, callOpts) {
      const run = serialQueue.then(() => executeCall(method, params, callOpts));
      serialQueue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

/** Fetches all paginated dynamic components (e.g. `bthomedevice`, `bthomesensor`) if supported. */
async function fetchDynamicComponents(http: Gen2HttpClient): Promise<Gen2DynamicComponent[]> {
  const out: Gen2DynamicComponent[] = [];
  let offset = 0;
  for (let page = 0; page < 20; page++) {
    const res = await http.call(
      'Shelly.GetComponents',
      { dynamic_only: true, offset },
      { httpMethod: 'GET' },
    );
    if (!res.ok) break;
    const obj = asObj(res.data);
    const comps = Array.isArray(obj?.components) ? obj.components : null;
    if (!comps) break;
    for (const item of comps) {
      const rec = asObj(item);
      if (!rec || typeof rec.key !== 'string') continue;
      out.push({
        key: rec.key,
        config: asObj(rec.config) ?? {},
        status: asObj(rec.status) ?? {},
      });
    }
    const total = typeof obj?.total === 'number' ? obj.total : out.length;
    offset += comps.length;
    if (comps.length === 0 || offset >= total) break;
  }
  return out;
}

export function buildGen2ActionRpc(
  spec: Gen2ChannelSpec,
  req: NativeActionRequest,
):
  | { ok: true; method: string; params: Record<string, unknown> }
  | { ok: false; errorCode: HouseActionErrorCode } {
  const { action } = req;

  if (spec.component === 'Switch') {
    if (action.kind === 'turn_on')
      return { ok: true, method: 'Switch.Set', params: { id: spec.id, on: true } };
    if (action.kind === 'turn_off') {
      return { ok: true, method: 'Switch.Set', params: { id: spec.id, on: false } };
    }
    if (action.kind === 'toggle') return { ok: true, method: 'Switch.Toggle', params: { id: spec.id } };
    if (action.kind === 'door' && action.command === 'open') {
      return { ok: true, method: 'Switch.Set', params: { id: spec.id, on: true } };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (spec.component === 'Cover') {
    if (action.kind === 'door') {
      if (action.command === 'open') return { ok: true, method: 'Cover.Open', params: { id: spec.id } };
      if (action.command === 'close') return { ok: true, method: 'Cover.Close', params: { id: spec.id } };
      if (action.command === 'stop') return { ok: true, method: 'Cover.Stop', params: { id: spec.id } };
      return { ok: false, errorCode: 'unsupported' };
    }
    if (action.kind === 'set_cover') {
      if (action.command === 'open') return { ok: true, method: 'Cover.Open', params: { id: spec.id } };
      if (action.command === 'close') return { ok: true, method: 'Cover.Close', params: { id: spec.id } };
      if (action.command === 'stop') return { ok: true, method: 'Cover.Stop', params: { id: spec.id } };
      if (action.position !== undefined || action.tilt !== undefined) {
        const params: Record<string, unknown> = { id: spec.id };
        if (action.position !== undefined) {
          if (!spec.supportsPosition) return { ok: false, errorCode: 'unsupported' };
          if (action.position < 0 || action.position > 100) return { ok: false, errorCode: 'out_of_range' };
          params.pos = Math.round(action.position);
        }
        if (action.tilt !== undefined) {
          if (!spec.supportsTilt) return { ok: false, errorCode: 'unsupported' };
          if (action.tilt < 0 || action.tilt > 100) return { ok: false, errorCode: 'out_of_range' };
          params.slat_pos = Math.round(action.tilt);
        }
        return { ok: true, method: 'Cover.GoToPosition', params };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  // Light / CCT / RGB / RGBW / RGBCCT.
  const pfx = spec.component;
  if (action.kind === 'turn_off') {
    return { ok: true, method: `${pfx}.Set`, params: { id: spec.id, on: false } };
  }
  if (action.kind === 'toggle') {
    return { ok: true, method: `${pfx}.Toggle`, params: { id: spec.id } };
  }
  if (action.kind === 'turn_on') {
    const params: Record<string, unknown> = { id: spec.id, on: true };
    if (action.brightness !== undefined) {
      if (action.brightness < 0 || action.brightness > 100) return { ok: false, errorCode: 'out_of_range' };
      params.brightness = Math.round(action.brightness);
    }
    if (action.rgb !== undefined) {
      if (!spec.supportsColor) return { ok: false, errorCode: 'unsupported' };
      const rgb =
        action.white !== undefined && !spec.supportsWhite
          ? mixRgbWhite(action.rgb, action.white)
          : action.rgb;
      params.rgb = [
        Math.round(clamp(rgb[0], 0, 255)),
        Math.round(clamp(rgb[1], 0, 255)),
        Math.round(clamp(rgb[2], 0, 255)),
      ];
      if (action.white !== undefined && spec.supportsWhite) {
        params.white = Math.round(clamp(action.white, 0, 255));
      }
    }
    if (action.colorTempK !== undefined) {
      if (!spec.supportsColorTemp) return { ok: false, errorCode: 'unsupported' };
      if (
        (spec.minColorTempK && action.colorTempK < spec.minColorTempK) ||
        (spec.maxColorTempK && action.colorTempK > spec.maxColorTempK)
      ) {
        return { ok: false, errorCode: 'out_of_range' };
      }
      params.ct = Math.round(action.colorTempK);
    }
    return { ok: true, method: `${pfx}.Set`, params };
  }
  if (action.kind === 'set_brightness') {
    if (action.brightness < 0 || action.brightness > 100) return { ok: false, errorCode: 'out_of_range' };
    const br = Math.round(action.brightness);
    if (br === 0) return { ok: true, method: `${pfx}.Set`, params: { id: spec.id, on: false } };
    return { ok: true, method: `${pfx}.Set`, params: { id: spec.id, on: true, brightness: br } };
  }
  if (action.kind === 'set_color') {
    if (!spec.supportsColor) return { ok: false, errorCode: 'unsupported' };
    const rgb =
      action.white !== undefined && !spec.supportsWhite ? mixRgbWhite(action.rgb, action.white) : action.rgb;
    const params: Record<string, unknown> = {
      id: spec.id,
      on: true,
      rgb: [
        Math.round(clamp(rgb[0], 0, 255)),
        Math.round(clamp(rgb[1], 0, 255)),
        Math.round(clamp(rgb[2], 0, 255)),
      ],
    };
    if (action.white !== undefined && spec.supportsWhite) {
      params.white = Math.round(clamp(action.white, 0, 255));
    }
    return {
      ok: true,
      method: `${pfx}.Set`,
      params,
    };
  }
  if (action.kind === 'set_color_temp') {
    if (!spec.supportsColorTemp) return { ok: false, errorCode: 'unsupported' };
    if (
      (spec.minColorTempK && action.colorTempK < spec.minColorTempK) ||
      (spec.maxColorTempK && action.colorTempK > spec.maxColorTempK)
    ) {
      return { ok: false, errorCode: 'out_of_range' };
    }
    return {
      ok: true,
      method: `${pfx}.Set`,
      params: { id: spec.id, on: true, ct: Math.round(action.colorTempK) },
    };
  }

  return { ok: false, errorCode: 'unsupported' };
}

function mapRpcErrorCode(failure: Gen2RpcFailure): HouseActionErrorCode {
  if (failure.status === 401 || failure.status === 403 || failure.rpcCode === 401) return 'not_allowed';
  if (failure.rpcCode === -103) return 'out_of_range';
  if (failure.rpcCode === -105 || failure.rpcCode === 404) return 'no_entity';
  if (
    failure.rpcCode === -114 ||
    failure.status === 400 ||
    failure.status === 409 ||
    failure.status === 429
  ) {
    return 'refused';
  }
  return 'failed';
}

function sleepyGen2Skeleton(config: ShellyConfig): NativeDevice {
  const m = config.model.toUpperCase();
  const a = (config.app ?? '').toLowerCase();
  const haMac = normalizeMac(config.mac)?.toUpperCase() ?? null;
  const caps: NativeCapability[] = [];
  if (a.includes('ht') || m === 'SNSN-0013A' || m === 'S3SN-0U12A') {
    caps.push(
      {
        key: 'temperature:0',
        kind: 'sensor',
        name: 'Temperature',
        readOnly: true,
        meta: { deviceClass: 'temperature', unit: '°C', matter: true, nameKey: 'temperature' },
        ...(haMac
          ? { haUniqueIds: [`${haMac}-temperature:0-temperature_tc`, `${haMac}-temperature:0-temperature_0`] }
          : {}),
      },
      {
        key: 'humidity:0',
        kind: 'sensor',
        name: 'Humidity',
        readOnly: true,
        meta: { deviceClass: 'humidity', unit: '%', matter: true, nameKey: 'humidity' },
        ...(haMac
          ? { haUniqueIds: [`${haMac}-humidity:0-humidity_rh`, `${haMac}-humidity:0-humidity_0`] }
          : {}),
      },
    );
  } else if (a.includes('smoke') || m === 'SNSN-0031Z') {
    caps.push({
      key: 'smoke:0',
      kind: 'binary',
      name: 'Smoke',
      readOnly: true,
      meta: { deviceClass: 'smoke', matter: true, nameKey: 'smoke' },
      ...(haMac ? { haUniqueIds: [`${haMac}-smoke:0-smoke`] } : {}),
    });
  } else if (a.includes('flood') || m === 'S4SN-0071A') {
    caps.push({
      key: 'flood:0',
      kind: 'binary',
      name: 'Water leak',
      readOnly: true,
      meta: { deviceClass: 'moisture', matter: true, nameKey: 'water_leak' },
      ...(haMac ? { haUniqueIds: [`${haMac}-flood:0-flood`] } : {}),
    });
  }
  caps.push({
    key: 'devicepower:0:battery',
    kind: 'sensor',
    name: 'Battery',
    readOnly: true,
    meta: { deviceClass: 'battery', unit: '%', matter: true, nameKey: 'battery' },
    ...(haMac ? { haUniqueIds: [`${haMac}-devicepower:0-battery`] } : {}),
  });
  return {
    key: config.mac,
    name: config.name,
    manufacturer: 'Shelly',
    model: friendlyModelName(config.model, config.app),
    suggestedRoom: null,
    capabilities: caps,
  };
}

/** Starts a live Shelly Gen2/Gen3/Gen4 instance (HTTP Digest RPC + WebSocket `/rpc` or outbound WS push). */
export async function startGen2Instance(
  ctx: IntegrationContext,
  config: ShellyConfig,
  events: InstanceEvents,
  transports?: ShellyTransports,
): Promise<IntegrationInstance> {
  let activeHost = config.host;
  let activePort = config.port;
  let wsUrl = formatWsUrl(activeHost, activePort);
  const http = createGen2HttpClient(ctx, {
    host: activeHost,
    port: activePort,
    password: config.authEnabled ? config.password : null,
  });
  const wsFactory = transports?.createWebSocket ?? createNodeWebSocket;
  const wsSrc = `whombat-house-${config.mac.slice(-6).toLowerCase()}-${randomBytes(4).toString('hex')}`;
  const reconnectBaseMs = transports?.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = transports?.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  const fallbackPollMs = transports?.gen2FallbackPollMs ?? DEFAULT_FALLBACK_POLL_MS;
  const wsKeepaliveMs = transports?.wsKeepaliveMs ?? DEFAULT_WS_KEEPALIVE_MS;
  const wsKeepaliveTimeoutMs = transports?.wsKeepaliveTimeoutMs ?? DEFAULT_WS_KEEPALIVE_TIMEOUT_MS;
  const rediscoverThrottleMs = transports?.rediscoverThrottleMs ?? DEFAULT_REDISCOVER_THROTTLE_MS;
  const authRetryMs = transports?.authRetryMs ?? DEFAULT_AUTH_RETRY_MS;
  const listenRetryBaseMs = transports?.listenRetryBaseMs ?? DEFAULT_LISTEN_RETRY_BASE_MS;
  const listenRetryMaxMs = transports?.listenRetryMaxMs ?? DEFAULT_LISTEN_RETRY_MAX_MS;
  const sleepCheckMs = transports?.sleepCheckIntervalMs ?? DEFAULT_SLEEP_CHECK_MS;

  let stopped = false;
  let devices: NativeDevice[] = [];
  const states = new Map<string, Map<string, HouseCapabilityState>>();
  let channels = new Map<string, Gen2ChannelSpec>();
  let bluEventTargets = new Map<string, { deviceKey: string; capabilityKey: string }>();
  const bluLastSeenMs = new Map<string, number>();

  let configMap: Record<string, unknown> = {};
  let statusMap: Record<string, unknown> = {};
  let dynamicComponents: Gen2DynamicComponent[] = [];

  let answering = true;
  let healthReason: InstanceHealthReason | undefined;
  let authRevoked = false;
  let lastAuthAttemptAt = Number.NEGATIVE_INFINITY;
  let sleepy = config.sleepy;
  let wakeIntervalMs = (config.wakeIntervalSec ?? defaultWakeIntervalSec(config.model, config.app)) * 1000;
  let lastReportAt = ctx.now();

  let socket: ShellyWebSocket | null = null;
  let wsConnected = false;
  let wsReqId = 0;
  let wsChallenge: RpcAuthChallenge | null = null;
  let wsAuthNc = 0;
  let wsAuthTried = false;
  let reconnectDelayMs = reconnectBaseMs;
  let reconnectTimer: { cancel(): void } | null = null;
  let listenRetryDelayMs = listenRetryBaseMs;
  let listenRetryTimer: { cancel(): void } | null = null;
  let keepaliveTimer: { cancel(): void } | null = null;
  let keepaliveDeadlineTimer: { cancel(): void } | null = null;
  let lastWsFrameAt = ctx.now();
  let lastPendingWsMethod: { id: number; method: string; params?: Record<string, unknown> } | null = null;
  let consecutiveFailures = 0;
  let lastRediscoverAt = Number.NEGATIVE_INFINITY;
  let unsubOutboundWs: () => void = () => {};

  function cancelKeepaliveDeadline(): void {
    keepaliveDeadlineTimer?.cancel();
    keepaliveDeadlineTimer = null;
  }

  function deviceSignature(list: readonly NativeDevice[]): string {
    return list
      .map(
        (d) =>
          `${d.key}|${d.name}|${d.capabilities.map((c) => `${c.key}:${c.kind}:${c.name}:${c.meta.nameKey ?? ''}:${Boolean(c.meta.supportsPosition)}:${Boolean(c.meta.supportsTilt)}`).join(',')}`,
      )
      .join(';');
  }

  function isButtonCapability(deviceKey: string, capabilityKey: string): boolean {
    const dev = devices.find((d) => d.key === deviceKey);
    const cap = dev?.capabilities.find((c) => c.key === capabilityKey);
    return cap?.kind === 'button';
  }

  function isButtonOnlyBluDevice(devKey: string): boolean {
    const dev = devices.find((d) => d.key === devKey);
    if (!dev || dev.capabilities.length === 0) return false;
    const hasButton = dev.capabilities.some((c) => c.kind === 'button');
    if (!hasButton) return false;
    // BLU buttons (Button1, RC Button 4, Wall Switch 4) only transmit when pressed; battery is reported alongside presses.
    return dev.capabilities.every((c) => c.kind === 'button' || c.meta.deviceClass === 'battery');
  }

  function applyMapped(mapped: Gen2Mapped, forceEmitDevices: boolean): void {
    const changedDevs = forceEmitDevices || deviceSignature(devices) !== deviceSignature(mapped.devices);
    devices = mapped.devices;
    channels = mapped.channels;
    bluEventTargets = mapped.bluEventTargets;

    if (mapped.wakeIntervalSec !== null) {
      sleepy = true;
      wakeIntervalMs = mapped.wakeIntervalSec * 1000;
    }

    for (const [bluKey, tsMs] of mapped.bluLastSeenMs) {
      const prevTs = bluLastSeenMs.get(bluKey) ?? 0;
      if (tsMs > prevTs) bluLastSeenMs.set(bluKey, tsMs);
    }

    if (changedDevs) {
      events.devices(devices);
    }

    const now = ctx.now();
    const bluExpiryMs = DEFAULT_BLU_WAKE_INTERVAL_SEC * 1000 * SLEEP_EXPIRY_MARGIN;
    for (const [devKey, capMap] of mapped.states) {
      let prevDevMap = states.get(devKey);
      if (!prevDevMap) {
        prevDevMap = new Map();
        states.set(devKey, prevDevMap);
      }
      const bluLast =
        devKey.startsWith('blu:') && !isButtonOnlyBluDevice(devKey) ? bluLastSeenMs.get(devKey) : undefined;
      const bluExpired = bluLast !== undefined && now - bluLast > bluExpiryMs;
      for (const [capKey, rawNext] of capMap) {
        const nextState: HouseCapabilityState = bluExpired
          ? { ...rawNext, available: false, stale: true }
          : rawNext;
        const prev = prevDevMap.get(capKey);
        prevDevMap.set(capKey, nextState);
        if (!prev || JSON.stringify(prev) !== JSON.stringify(nextState)) {
          events.state(devKey, capKey, nextState);
        }
      }
    }
  }

  function setHealth(next: boolean, reason?: InstanceHealthReason): void {
    const nextReason = next ? undefined : reason;
    if (answering === next && healthReason === nextReason) return;
    answering = next;
    healthReason = nextReason;
    events.health(next, nextReason);
    if (!next) {
      const primaryStates = states.get(config.mac);
      if (primaryStates) {
        for (const [capKey, st] of primaryStates) {
          const updated: HouseCapabilityState = sleepy
            ? { ...st, available: false, stale: true }
            : { ...st, stale: true };
          primaryStates.set(capKey, updated);
          events.state(config.mac, capKey, updated);
        }
      }
    }
  }

  function isAuthFailure(failure: Gen2RpcFailure): boolean {
    return failure.status === 401 || failure.status === 403 || failure.rpcCode === 401;
  }

  function enterAuthRevoked(): void {
    authRevoked = true;
    lastAuthAttemptAt = ctx.now();
    consecutiveFailures = 0;
    reconnectTimer?.cancel();
    reconnectTimer = null;
    cancelKeepaliveDeadline();
    wsChallenge = null;
    wsAuthNc = 0;
    if (socket) {
      const dead = socket;
      socket = null;
      wsConnected = false;
      try {
        dead.close(1008, 'auth revoked');
      } catch {
        // Ignore close errors.
      }
    }
    setHealth(false, 'auth_revoked');
  }

  function checkSleepAndBluExpiry(): void {
    if (stopped) return;
    const now = ctx.now();
    if (sleepy && now - lastReportAt > wakeIntervalMs * SLEEP_EXPIRY_MARGIN) {
      setHealth(false);
    }
    const bluExpiryMs = DEFAULT_BLU_WAKE_INTERVAL_SEC * 1000 * SLEEP_EXPIRY_MARGIN;
    for (const [bluKey, lastSeen] of bluLastSeenMs) {
      if (isButtonOnlyBluDevice(bluKey)) continue;
      if (now - lastSeen <= bluExpiryMs) continue;
      const capMap = states.get(bluKey);
      if (!capMap) continue;
      for (const [capKey, st] of capMap) {
        if (!st.available && st.stale) continue;
        const updated: HouseCapabilityState = { ...st, available: false, stale: true };
        capMap.set(capKey, updated);
        events.state(bluKey, capKey, updated);
      }
    }
  }

  async function maybeRediscoverByMac(): Promise<boolean> {
    if (stopped || ctx.signal.aborted || sleepy || authRevoked) return false;
    if (ctx.now() - lastRediscoverAt < rediscoverThrottleMs) return false;
    lastRediscoverAt = ctx.now();
    const relocated = await rediscoverHostByMac(ctx, config.mac, config.generation);
    if (stopped || ctx.signal.aborted || !relocated) return false;
    if (relocated.host === activeHost && relocated.port === activePort) return false;
    activeHost = relocated.host;
    activePort = relocated.port;
    wsUrl = formatWsUrl(activeHost, activePort);
    http.setEndpoint(activeHost, activePort);
    wsChallenge = null;
    wsAuthNc = 0;
    reconnectDelayMs = reconnectBaseMs;
    ctx.log.info('Shelly Gen2+ device relocated via mDNS', {
      mac: config.mac,
      host: activeHost,
      port: activePort,
    });
    return true;
  }

  async function refreshViaHttp(initial: boolean): Promise<boolean> {
    if (stopped || ctx.signal.aborted) return false;
    try {
      // Run serialized through `http.call` so Digest `nc` strictly increases without racing.
      // Stop immediately on HTTP 401/403 so a wrong password never sends a second failing RPC or triggers mDNS.
      const cfgRes = await http.call('Shelly.GetConfig', undefined, { httpMethod: 'GET' });
      if (stopped || ctx.signal.aborted) return false;
      if (!cfgRes.ok && isAuthFailure(cfgRes)) {
        enterAuthRevoked();
        return false;
      }

      const stRes = await http.call('Shelly.GetStatus', undefined, { httpMethod: 'GET' });
      if (stopped || ctx.signal.aborted) return false;

      if (!stRes.ok) {
        if (isAuthFailure(stRes)) {
          enterAuthRevoked();
          return false;
        }
        if (sleepy) {
          if (initial && devices.length === 0) {
            const skel = sleepyGen2Skeleton(config);
            devices = [skel];
            const initMap = new Map<string, HouseCapabilityState>();
            for (const cap of skel.capabilities) {
              initMap.set(cap.key, { available: true, stale: false, lastChanged: null });
            }
            states.set(config.mac, initMap);
            events.devices(devices);
          }
          checkSleepAndBluExpiry();
          return false;
        }
        consecutiveFailures += 1;
        setHealth(false);
        if (consecutiveFailures >= 2) {
          const moved = await maybeRediscoverByMac();
          if (moved) {
            if (!wsConnected && !authRevoked) connectWs();
            return refreshViaHttp(false);
          }
        }
        return false;
      }

      const wasAuthRevoked = authRevoked;
      authRevoked = false;
      consecutiveFailures = 0;
      if (cfgRes.ok) {
        const c = asObj(cfgRes.data);
        if (c) configMap = c;
      }
      const s = asObj(stRes.data);
      if (s) statusMap = s;

      if (initial || 'bthome' in configMap || 'bthome' in statusMap) {
        const dyn = await fetchDynamicComponents(http);
        if (stopped || ctx.signal.aborted) return false;
        if (dyn.length > 0) dynamicComponents = dyn;
      }

      lastReportAt = ctx.now();
      setHealth(true);
      const mapped = mapGen2Devices(config, configMap, statusMap, dynamicComponents, ctx.now(), states);
      applyMapped(mapped, initial);
      if (wasAuthRevoked && !sleepy && !wsConnected) {
        connectWs();
      }
      return true;
    } catch (err) {
      ctx.log.warn('Shelly Gen2+ HTTP refresh failed', {
        mac: config.mac,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  function sendWsRequest(method: string, params?: Record<string, unknown>): void {
    if (!socket || socket.readyState !== WS_OPEN) return;
    wsReqId += 1;
    const frame: Record<string, unknown> = {
      id: wsReqId,
      src: wsSrc,
      method,
      ...(params ? { params } : {}),
    };
    if (wsChallenge && config.authEnabled && config.password !== null) {
      wsAuthNc += 1;
      frame.auth = buildRpcAuthObject(wsChallenge, {
        username: GEN2_USERNAME,
        password: config.password,
        nc: wsAuthNc,
      });
    }
    lastPendingWsMethod = { id: wsReqId, method, params };
    try {
      socket.send(JSON.stringify(frame));
    } catch (err) {
      ctx.log.warn('Shelly Gen2+ WebSocket send failed', {
        mac: config.mac,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function handleRpcNotification(frame: Record<string, unknown>): void {
    const method = typeof frame.method === 'string' ? frame.method : null;
    const params = asObj(frame.params);
    if (!method || !params) return;

    if (method === 'NotifyStatus' || method === 'NotifyFullStatus') {
      wsAuthTried = false;
      reconnectDelayMs = reconnectBaseMs;
      consecutiveFailures = 0;
      lastReportAt = ctx.now();
      setHealth(true);

      for (const [compKey, compVal] of Object.entries(params)) {
        if (compKey.startsWith('bthomedevice:') || compKey.startsWith('bthomesensor:')) {
          const patch = asObj(compVal);
          const dyn = dynamicComponents.find((d) => d.key === compKey);
          if (dyn && patch) {
            dyn.status = { ...dyn.status, ...patch };
            const addr = normalizeMac(dyn.config.addr);
            if (addr) bluLastSeenMs.set(`blu:${addr}`, ctx.now());
          }
        }
      }

      if (mergeGen2Status(statusMap, params)) {
        const mapped = mapGen2Devices(config, configMap, statusMap, dynamicComponents, ctx.now(), states);
        applyMapped(mapped, devices.length === 0);
      }
      return;
    }

    if (method === 'NotifyEvent') {
      lastReportAt = ctx.now();
      const evList = Array.isArray(params.events) ? params.events : [];
      let shouldRefreshConfig = false;
      for (const item of evList) {
        const ev = asObj(item);
        if (!ev) continue;
        const comp = typeof ev.component === 'string' ? ev.component : null;
        const evKind = typeof ev.event === 'string' ? ev.event : null;
        if (!comp || !evKind) continue;

        if (evKind === 'config_changed') {
          shouldRefreshConfig = true;
          continue;
        }

        const bluTarget = bluEventTargets.get(comp);
        const deviceKey = bluTarget ? bluTarget.deviceKey : config.mac;
        const capKey = bluTarget ? bluTarget.capabilityKey : comp;

        // Emit press events and `lastPressedAt` only for button capabilities and BLU button targets.
        if (!isButtonCapability(deviceKey, capKey)) continue;

        const evTsSec = typeof ev.ts === 'number' && Number.isFinite(ev.ts) ? ev.ts : null;
        const atMs = evTsSec !== null && evTsSec > 1_000_000_000 ? Math.round(evTsSec * 1000) : ctx.now();
        const atIso = new Date(atMs).toISOString();

        if (bluTarget) bluLastSeenMs.set(deviceKey, ctx.now());

        const devMap = states.get(deviceKey);
        const prev = devMap?.get(capKey);
        if (devMap && prev) {
          const next: HouseCapabilityState = {
            ...prev,
            available: true,
            stale: false,
            lastChanged: atIso,
            lastPressedAt: atIso,
          };
          devMap.set(capKey, next);
          events.state(deviceKey, capKey, next);
        }
        events.event?.(deviceKey, capKey, { kind: evKind, at: atMs });
      }
      if (shouldRefreshConfig && !sleepy) {
        void refreshViaHttp(false);
      }
    }
  }

  function closeAuthFailedWsAndFallback(): void {
    const dead = socket;
    socket = null;
    wsConnected = false;
    wsChallenge = null;
    wsAuthNc = 0;
    cancelKeepaliveDeadline();
    if (dead) {
      try {
        dead.close(1008, 'auth failed');
      } catch {
        // Ignore close errors.
      }
    }
    if (stopped || ctx.signal.aborted) return;
    ctx.log.warn('Shelly Gen2+ WebSocket authentication failed; falling back to HTTP polling', {
      mac: config.mac,
    });
    // Check HTTP before scheduling any WebSocket reconnect: if HTTP also says 401, enter auth_revoked
    // and stay off WebSocket until the slow 5-minute auth probe succeeds again.
    void refreshViaHttp(false)
      .then(() => {
        if (!authRevoked && !stopped && !ctx.signal.aborted && !wsConnected) {
          scheduleReconnect();
        }
      })
      .catch(() => {});
  }

  function handleWsMessage(raw: string): void {
    try {
      if (stopped || ctx.signal.aborted) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
      const frame = asObj(parsed);
      if (!frame) return;

      const errObj = asObj(frame.error);
      if (errObj && errObj.code === 401) {
        // A 401 must never count as alive or cancel keepalive tracking.
        if (config.authEnabled && config.password !== null && !wsAuthTried) {
          const challenge = parseRpcAuthChallenge(errObj.message);
          if (challenge) {
            wsChallenge = challenge;
            wsAuthNc = 0;
            wsAuthTried = true;
            const retryMethod = lastPendingWsMethod?.method ?? 'Shelly.GetStatus';
            const retryParams = lastPendingWsMethod?.params;
            sendWsRequest(retryMethod, retryParams);
            return;
          }
        }
        closeAuthFailedWsAndFallback();
        return;
      }

      lastWsFrameAt = ctx.now();
      cancelKeepaliveDeadline();

      if (frame.result !== undefined && typeof frame.id === 'number') {
        wsAuthTried = false;
        reconnectDelayMs = reconnectBaseMs;
        consecutiveFailures = 0;
        const resultObj = asObj(frame.result);
        if (
          resultObj &&
          lastPendingWsMethod?.id === frame.id &&
          lastPendingWsMethod.method === 'Shelly.GetStatus'
        ) {
          lastReportAt = ctx.now();
          mergeGen2Status(statusMap, resultObj);
          setHealth(true);
          const mapped = mapGen2Devices(config, configMap, statusMap, dynamicComponents, ctx.now(), states);
          applyMapped(mapped, devices.length === 0);
        }
        return;
      }

      handleRpcNotification(frame);
    } catch (err) {
      ctx.log.warn('Shelly Gen2+ WebSocket message handler failed', {
        mac: config.mac,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function scheduleReconnect(): void {
    if (stopped || ctx.signal.aborted || sleepy || authRevoked || reconnectTimer) return;
    const delay = reconnectDelayMs;
    reconnectDelayMs = Math.min(reconnectMaxMs, reconnectDelayMs * 2);
    reconnectTimer = ctx.setTimeout(() => {
      reconnectTimer = null;
      try {
        connectWs();
      } catch (err) {
        ctx.log.warn('Shelly Gen2+ reconnect failed', {
          mac: config.mac,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, delay);
  }

  function closeStaleWsAndReconnect(): void {
    const dead = socket;
    socket = null;
    wsConnected = false;
    cancelKeepaliveDeadline();
    if (dead) {
      try {
        dead.close(1001, 'keepalive timeout');
      } catch {
        // Ignore close errors.
      }
    }
    if (stopped || ctx.signal.aborted) return;
    ctx.log.warn('Shelly Gen2+ WebSocket keepalive timed out; reconnecting', { mac: config.mac });
    consecutiveFailures += 1;
    setHealth(false);
    scheduleReconnect();
    void refreshViaHttp(false);
  }

  function connectWs(): void {
    if (stopped || ctx.signal.aborted || sleepy || authRevoked) return;
    cancelKeepaliveDeadline();
    if (socket) {
      const prev = socket;
      socket = null;
      try {
        prev.close();
      } catch {
        // Ignore.
      }
    }
    let ws: ShellyWebSocket;
    try {
      ws = wsFactory(wsUrl);
    } catch (err) {
      ctx.log.warn('Shelly Gen2+ WebSocket open failed', {
        mac: config.mac,
        error: err instanceof Error ? err.message : String(err),
      });
      setHealth(false);
      scheduleReconnect();
      return;
    }
    socket = ws;
    wsAuthTried = false;

    ws.onOpen(() => {
      try {
        if (stopped || socket !== ws) return;
        wsConnected = true;
        lastWsFrameAt = ctx.now();
        sendWsRequest('Shelly.GetStatus');
      } catch (err) {
        ctx.log.warn('Shelly Gen2+ WebSocket onOpen failed', {
          mac: config.mac,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
    ws.onMessage((data) => {
      if (stopped || socket !== ws) return;
      handleWsMessage(data);
    });
    ws.onError((err) => {
      ctx.log.warn('Shelly Gen2+ WebSocket error', { mac: config.mac, error: err.message });
    });
    ws.onClose(() => {
      try {
        if (socket !== ws) return;
        socket = null;
        const wasConnected = wsConnected;
        wsConnected = false;
        cancelKeepaliveDeadline();
        if (stopped || ctx.signal.aborted) return;
        if (!sleepy) {
          consecutiveFailures += 1;
          if (wasConnected || answering) setHealth(false);
          scheduleReconnect();
          if (consecutiveFailures >= 2) {
            void maybeRediscoverByMac()
              .then((moved) => {
                if (moved && !stopped && !ctx.signal.aborted && !wsConnected) {
                  reconnectTimer?.cancel();
                  reconnectTimer = null;
                  connectWs();
                }
              })
              .catch(() => {});
          }
        }
      } catch (err) {
        ctx.log.warn('Shelly Gen2+ WebSocket onClose failed', {
          mac: config.mac,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  // Initial HTTP fetch (for mains devices, and for sleeping devices if still awake right after setup).
  await refreshViaHttp(true);

  if (!sleepy) {
    if (!authRevoked) connectWs();
    const tickMs = Math.min(fallbackPollMs, wsKeepaliveMs);
    keepaliveTimer = ctx.setInterval(() => {
      try {
        if (stopped || ctx.signal.aborted) return;
        checkSleepAndBluExpiry();
        if (authRevoked) {
          if (ctx.now() - lastAuthAttemptAt >= authRetryMs) {
            lastAuthAttemptAt = ctx.now();
            void refreshViaHttp(false);
          }
        } else if (wsConnected && socket && socket.readyState === WS_OPEN) {
          if (!keepaliveDeadlineTimer && ctx.now() - lastWsFrameAt >= wsKeepaliveMs) {
            sendWsRequest('Shelly.GetStatus');
            keepaliveDeadlineTimer = ctx.setTimeout(() => {
              keepaliveDeadlineTimer = null;
              closeStaleWsAndReconnect();
            }, wsKeepaliveTimeoutMs);
          }
        } else {
          void refreshViaHttp(false);
        }
      } catch (err) {
        ctx.log.warn('Shelly Gen2+ keepalive tick failed', {
          mac: config.mac,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, tickMs);
  } else {
    // Sleeping Gen2+ devices push to our shared outbound WebSocket listener on `ctx.listenerPorts[0]`.
    const listenerPort = ctx.listenerPorts?.[0];
    const validPort = Boolean(listenerPort && listenerPort >= 1 && listenerPort <= 65535);
    const localAddress = ctx.localAddress?.trim() || null;
    let urlMismatched = false;

    if (config.outboundWsUrl) {
      if (!validPort || !localAddress || !config.outboundWsToken) {
        urlMismatched = true;
        ctx.log.warn(
          'Shelly sleeping device has a stored outbound WebSocket URL, but no listener port or local address is available now',
          {
            mac: config.mac,
            configured: maskOutboundWsUrl(config.outboundWsUrl),
            listenerPort: listenerPort ?? null,
            localAddress,
          },
        );
        setHealth(false);
      } else {
        const currentUrl = formatOutboundWsUrl(localAddress, listenerPort as number, config.outboundWsToken);
        if (config.outboundWsUrl !== currentUrl) {
          urlMismatched = true;
          ctx.log.warn(
            'Shelly sleeping device outbound WebSocket URL does not match current box address or listener port',
            {
              mac: config.mac,
              configured: maskOutboundWsUrl(config.outboundWsUrl),
              current: maskOutboundWsUrl(currentUrl),
            },
          );
          setHealth(false);
        }
      }
    }

    if (config.outboundWsToken && validPort) {
      const outboundHub =
        transports?.outboundWsHub === undefined ? getSharedOutboundWsHub(ctx.log) : transports.outboundWsHub;
      let listenFailed = false;
      const registerOutboundWs = (): void => {
        if (stopped || ctx.signal.aborted || !outboundHub || !config.outboundWsToken) return;
        unsubOutboundWs();
        unsubOutboundWs = () => {};
        unsubOutboundWs = outboundHub.register(listenerPort as number, {
          token: config.outboundWsToken,
          deviceId: config.deviceId,
          mac: config.mac,
          onFrame(frame) {
            try {
              if (stopped || ctx.signal.aborted) return;
              listenRetryDelayMs = listenRetryBaseMs;
              listenFailed = false;
              handleRpcNotification(frame);
            } catch (err) {
              ctx.log.warn('Shelly Gen2+ outbound WebSocket update failed', {
                mac: config.mac,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          },
          onListening() {
            listenRetryDelayMs = listenRetryBaseMs;
            if (listenFailed) {
              listenFailed = false;
              if (!urlMismatched && ctx.now() - lastReportAt <= wakeIntervalMs * SLEEP_EXPIRY_MARGIN) {
                setHealth(true);
              }
            }
          },
          onListenError(err) {
            if (stopped || ctx.signal.aborted) return;
            listenFailed = true;
            const delay = listenRetryDelayMs;
            ctx.log.warn('Shelly Gen2+ outbound WebSocket listener failed to bind; will retry', {
              mac: config.mac,
              port: listenerPort,
              retryInMs: delay,
              error: err.message,
            });
            setHealth(false);
            if (listenRetryTimer) return;
            listenRetryDelayMs = Math.min(listenRetryMaxMs, listenRetryDelayMs * 2);
            listenRetryTimer = ctx.setTimeout(() => {
              listenRetryTimer = null;
              try {
                registerOutboundWs();
              } catch (retryErr) {
                ctx.log.warn('Shelly Gen2+ outbound WebSocket re-register failed', {
                  mac: config.mac,
                  error: retryErr instanceof Error ? retryErr.message : String(retryErr),
                });
              }
            }, delay);
          },
        });
      };
      registerOutboundWs();
    }

    keepaliveTimer = ctx.setInterval(() => {
      try {
        if (stopped || ctx.signal.aborted) return;
        checkSleepAndBluExpiry();
      } catch (err) {
        ctx.log.warn('Shelly Gen2+ sleep check failed', {
          mac: config.mac,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, sleepCheckMs);
  }

  const cleanup = () => {
    stopped = true;
    reconnectTimer?.cancel();
    reconnectTimer = null;
    listenRetryTimer?.cancel();
    listenRetryTimer = null;
    keepaliveTimer?.cancel();
    keepaliveTimer = null;
    cancelKeepaliveDeadline();
    unsubOutboundWs();
    unsubOutboundWs = () => {};
    if (socket) {
      const s = socket;
      socket = null;
      try {
        s.close();
      } catch {
        // Ignore close errors.
      }
    }
  };
  ctx.signal.addEventListener('abort', cleanup, { once: true });

  return {
    devices() {
      return devices;
    },
    stateOf(deviceKey, capabilityKey) {
      return states.get(deviceKey)?.get(capabilityKey) ?? null;
    },
    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      const dev = devices.find((d) => d.key === req.deviceKey);
      if (!dev) return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      const cap = dev.capabilities.find((c) => c.key === req.capabilityKey);
      if (!cap) return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      if (cap.readOnly) return { outcome: 'failed', errorCode: 'read_only', detail: null };
      if (req.deviceKey !== config.mac) {
        return { outcome: 'failed', errorCode: 'read_only', detail: null };
      }

      const spec = channels.get(req.capabilityKey);
      if (!spec) return { outcome: 'failed', errorCode: 'unsupported', detail: null };
      const rpc = buildGen2ActionRpc(spec, req);
      if (!rpc.ok) return { outcome: 'failed', errorCode: rpc.errorCode, detail: null };

      const res = await http.call(rpc.method, rpc.params, {
        httpMethod: 'POST',
        isCommand: true,
        deadline: req,
      });
      if (!res.ok) {
        if (res.late) return notSent();
        if (res.networkError) {
          return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: res.detail };
        }
        return { outcome: 'failed', errorCode: mapRpcErrorCode(res), detail: res.detail };
      }

      const devMap = states.get(config.mac);
      const prev = devMap?.get(req.capabilityKey);
      if (devMap && prev) {
        const nowIso = new Date(ctx.now()).toISOString();
        let next: HouseCapabilityState | null = null;
        if (spec.component === 'Switch') {
          if (rpc.method === 'Switch.Set' && typeof rpc.params.on === 'boolean') {
            next = { ...prev, available: true, stale: false, lastChanged: nowIso, on: rpc.params.on };
          } else if (rpc.method === 'Switch.Toggle') {
            const wasOn = asObj(res.data)?.was_on;
            if (typeof wasOn === 'boolean') {
              next = { ...prev, available: true, stale: false, lastChanged: nowIso, on: !wasOn };
            }
          }
        } else if (spec.component !== 'Cover' && rpc.method.endsWith('.Set')) {
          next = {
            ...prev,
            available: true,
            stale: false,
            lastChanged: nowIso,
            ...(typeof rpc.params.on === 'boolean' ? { on: rpc.params.on } : {}),
            ...(typeof rpc.params.brightness === 'number' ? { brightness: rpc.params.brightness } : {}),
            ...(Array.isArray(rpc.params.rgb) ? { rgb: rpc.params.rgb as [number, number, number] } : {}),
            ...(typeof rpc.params.ct === 'number' ? { colorTempK: rpc.params.ct } : {}),
          };
        }
        if (next) {
          devMap.set(req.capabilityKey, next);
          events.state(config.mac, req.capabilityKey, next);
        }
      }

      return { outcome: 'done', errorCode: null, detail: null };
    },
    async stop() {
      if (stopped) return;
      cleanup();
      ctx.signal.removeEventListener('abort', cleanup);
    },
  };
}
