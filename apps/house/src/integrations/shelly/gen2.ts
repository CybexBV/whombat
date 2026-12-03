// Shelly Gen2 / Gen3 / Gen4 HTTP Digest RPC client, WebSocket `/rpc` push client (`NotifyStatus`,
// `NotifyEvent`), reconnect backoff, sleepy battery device handling, and action execution.
import type { HouseActionErrorCode, HouseCapabilityState } from '@whombat/core';
import type {
  InstanceEvents,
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
} from './models.js';
import { type ShellyConfig, type ShellyTransports, type ShellyWebSocket, WS_OPEN } from './types.js';

const HTTP_TIMEOUT_MS = 5_000;
const DEFAULT_RECONNECT_BASE_MS = 2_000;
const DEFAULT_RECONNECT_MAX_MS = 60_000;
const DEFAULT_FALLBACK_POLL_MS = 30_000;
const DEFAULT_SLEEP_CHECK_MS = 30_000;
const WS_KEEPALIVE_MS = 60_000;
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
}

export interface Gen2HttpClient {
  call(
    method: string,
    params?: Record<string, unknown>,
    opts?: { httpMethod?: 'GET' | 'POST'; timeoutMs?: number },
  ): Promise<Gen2RpcResult | Gen2RpcFailure>;
}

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
 * Reuses the server's nonce across calls and retries once only on an explicit HTTP 401 challenge.
 */
export function createGen2HttpClient(
  ctx: IntegrationContext,
  opts: { host: string; port: number; password: string | null },
): Gen2HttpClient {
  const baseUrl = formatHostUrl(opts.host, opts.port);
  let cachedChallenge: HttpDigestChallenge | null = null;
  let nc = 0;

  async function doFetch(
    httpMethod: 'GET' | 'POST',
    uri: string,
    bodyStr: string | undefined,
    challenge: HttpDigestChallenge | null,
    timeoutMs: number,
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
      signal: ctx.signal,
      timeoutMs,
    });
  }

  return {
    async call(method, params, callOpts) {
      const httpMethod = callOpts?.httpMethod ?? (params && Object.keys(params).length > 0 ? 'POST' : 'GET');
      const timeoutMs = callOpts?.timeoutMs ?? HTTP_TIMEOUT_MS;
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

      let res: Response;
      try {
        res = await doFetch(httpMethod, uri, bodyStr, cachedChallenge, timeoutMs);
      } catch (err) {
        return {
          ok: false,
          status: 0,
          rpcCode: null,
          detail: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
          networkError: true,
        };
      }

      // Only retry on an explicit HTTP 401 challenge (device rejected before executing the method).
      if (res.status === 401 && opts.password !== null) {
        const fresh = parseWwwAuthenticate(res.headers.get('www-authenticate'));
        if (fresh) {
          cachedChallenge = fresh;
          nc = 0;
          try {
            res = await doFetch(httpMethod, uri, bodyStr, cachedChallenge, timeoutMs);
          } catch (err) {
            return {
              ok: false,
              status: 0,
              rpcCode: null,
              detail: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
              networkError: true,
            };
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

      // JSON-RPC error envelope occasionally returned with HTTP 200.
      const rpcErr = asObj(parsedObj?.error);
      if (rpcErr) {
        const rpcCode = typeof rpcErr.code === 'number' ? rpcErr.code : null;
        const msg = typeof rpcErr.message === 'string' ? rpcErr.message.trim().slice(0, 300) : null;
        return { ok: false, status: rpcCode === 401 ? 401 : 400, rpcCode, detail: msg, networkError: false };
      }

      return { ok: true, data: parsed };
    },
  };
}

/** Fetches all paginated dynamic components (e.g. `bthomedevice`, `bthomesensor`) if the firmware supports them. */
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

function buildGen2ActionRpc(
  spec: Gen2ChannelSpec,
  req: NativeActionRequest,
):
  | { ok: true; method: string; params: Record<string, unknown> }
  | { ok: false; errorCode: HouseActionErrorCode } {
  const { action } = req;

  if (spec.component === 'Switch') {
    if (action.kind === 'turn_on')
      return { ok: true, method: 'Switch.Set', params: { id: spec.id, on: true } };
    if (action.kind === 'turn_off')
      return { ok: true, method: 'Switch.Set', params: { id: spec.id, on: false } };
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
      params.rgb = [
        Math.round(clamp(action.rgb[0], 0, 255)),
        Math.round(clamp(action.rgb[1], 0, 255)),
        Math.round(clamp(action.rgb[2], 0, 255)),
      ];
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
    return {
      ok: true,
      method: `${pfx}.Set`,
      params: {
        id: spec.id,
        on: true,
        rgb: [
          Math.round(clamp(action.rgb[0], 0, 255)),
          Math.round(clamp(action.rgb[1], 0, 255)),
          Math.round(clamp(action.rgb[2], 0, 255)),
        ],
      },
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
  if (failure.rpcCode === -114 || failure.status === 400 || failure.status === 409) return 'refused';
  return 'failed';
}

function sleepyGen2Skeleton(config: ShellyConfig): NativeDevice {
  const m = config.model.toUpperCase();
  const a = (config.app ?? '').toLowerCase();
  const caps: NativeCapability[] = [];
  if (a.includes('ht') || m === 'SNSN-0013A' || m === 'S3SN-0U12A') {
    caps.push(
      {
        key: 'temperature:0',
        kind: 'sensor',
        name: 'Temperature',
        readOnly: true,
        meta: { deviceClass: 'temperature', unit: '°C', matter: true },
      },
      {
        key: 'humidity:0',
        kind: 'sensor',
        name: 'Humidity',
        readOnly: true,
        meta: { deviceClass: 'humidity', unit: '%', matter: true },
      },
    );
  } else if (a.includes('smoke') || m === 'SNSN-0031Z') {
    caps.push({
      key: 'smoke:0',
      kind: 'binary',
      name: 'Smoke',
      readOnly: true,
      meta: { deviceClass: 'smoke', matter: true },
    });
  } else if (a.includes('flood') || m === 'S4SN-0071A') {
    caps.push({
      key: 'flood:0',
      kind: 'binary',
      name: 'Flood',
      readOnly: true,
      meta: { deviceClass: 'moisture', matter: true },
    });
  }
  caps.push({
    key: 'devicepower:0:battery',
    kind: 'sensor',
    name: 'Battery',
    readOnly: true,
    meta: { deviceClass: 'battery', unit: '%', matter: true },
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

/** Starts a live Shelly Gen2/Gen3/Gen4 instance (HTTP Digest RPC + WebSocket `/rpc` push). */
export async function startGen2Instance(
  ctx: IntegrationContext,
  config: ShellyConfig,
  events: InstanceEvents,
  transports?: ShellyTransports,
): Promise<IntegrationInstance> {
  const http = createGen2HttpClient(ctx, {
    host: config.host,
    port: config.port,
    password: config.authEnabled ? config.password : null,
  });
  const wsFactory = transports?.createWebSocket ?? createNodeWebSocket;
  const wsUrl = formatWsUrl(config.host, config.port);
  const reconnectBaseMs = transports?.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = transports?.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  const fallbackPollMs = transports?.gen2FallbackPollMs ?? DEFAULT_FALLBACK_POLL_MS;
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
  let keepaliveTimer: { cancel(): void } | null = null;
  let lastWsFrameAt = ctx.now();
  let lastPendingWsMethod: { id: number; method: string; params?: Record<string, unknown> } | null = null;

  function deviceSignature(list: readonly NativeDevice[]): string {
    return list
      .map(
        (d) =>
          `${d.key}|${d.name}|${d.capabilities.map((c) => `${c.key}:${c.kind}:${Boolean(c.meta.supportsPosition)}:${Boolean(c.meta.supportsTilt)}`).join(',')}`,
      )
      .join(';');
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
    const bluWakeMs = DEFAULT_BLU_WAKE_INTERVAL_SEC * 1000;
    for (const [devKey, capMap] of mapped.states) {
      let prevDevMap = states.get(devKey);
      if (!prevDevMap) {
        prevDevMap = new Map();
        states.set(devKey, prevDevMap);
      }
      const bluLast = devKey.startsWith('blu:') ? bluLastSeenMs.get(devKey) : undefined;
      const bluExpired = bluLast !== undefined && now - bluLast > bluWakeMs;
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

  function setHealth(next: boolean): void {
    if (answering === next) return;
    answering = next;
    events.health(next);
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

  function checkSleepAndBluExpiry(): void {
    if (stopped) return;
    const now = ctx.now();
    if (sleepy && now - lastReportAt > wakeIntervalMs) {
      setHealth(false);
    }
    const bluWakeMs = DEFAULT_BLU_WAKE_INTERVAL_SEC * 1000;
    for (const [bluKey, lastSeen] of bluLastSeenMs) {
      if (now - lastSeen <= bluWakeMs) continue;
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

  async function refreshViaHttp(initial: boolean): Promise<boolean> {
    if (stopped || ctx.signal.aborted) return false;
    const [cfgRes, stRes] = await Promise.all([
      http.call('Shelly.GetConfig', undefined, { httpMethod: 'GET' }),
      http.call('Shelly.GetStatus', undefined, { httpMethod: 'GET' }),
    ]);
    if (stopped || ctx.signal.aborted) return false;

    if (!stRes.ok) {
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
      setHealth(false);
      return false;
    }

    if (cfgRes.ok) {
      const c = asObj(cfgRes.data);
      if (c) configMap = c;
    }
    const s = asObj(stRes.data);
    if (s) statusMap = s;

    // Fetch dynamic BTHome/BLU components on initial load (and when bthome exists in status/config).
    if (initial || 'bthome' in configMap || 'bthome' in statusMap) {
      const dyn = await fetchDynamicComponents(http);
      if (stopped || ctx.signal.aborted) return false;
      if (dyn.length > 0) dynamicComponents = dyn;
    }

    lastReportAt = ctx.now();
    if (!answering) {
      answering = true;
      events.health(true);
    }
    const mapped = mapGen2Devices(config, configMap, statusMap, dynamicComponents, ctx.now(), states);
    applyMapped(mapped, initial);
    return true;
  }

  function sendWsRequest(method: string, params?: Record<string, unknown>): void {
    if (!socket || socket.readyState !== WS_OPEN) return;
    wsReqId += 1;
    const frame: Record<string, unknown> = {
      id: wsReqId,
      src: 'whombat-house',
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
    } catch {
      // Close handler will trigger reconnect.
    }
  }

  function handleWsMessage(raw: string): void {
    if (stopped || ctx.signal.aborted) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return; // Ignore malformed frame safely.
    }
    const frame = asObj(parsed);
    if (!frame) return;
    lastWsFrameAt = ctx.now();

    // Handle 401 auth challenge on WS RPC response.
    const errObj = asObj(frame.error);
    if (errObj && errObj.code === 401 && config.authEnabled && config.password !== null && !wsAuthTried) {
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

    // Response to our initial/keepalive Shelly.GetStatus request.
    if (frame.result !== undefined && typeof frame.id === 'number') {
      wsAuthTried = false;
      reconnectDelayMs = reconnectBaseMs;
      const resultObj = asObj(frame.result);
      if (
        resultObj &&
        lastPendingWsMethod?.id === frame.id &&
        lastPendingWsMethod.method === 'Shelly.GetStatus'
      ) {
        lastReportAt = ctx.now();
        mergeGen2Status(statusMap, resultObj);
        if (!answering) {
          answering = true;
          events.health(true);
        }
        const mapped = mapGen2Devices(config, configMap, statusMap, dynamicComponents, ctx.now(), states);
        applyMapped(mapped, devices.length === 0);
      }
      return;
    }

    const method = typeof frame.method === 'string' ? frame.method : null;
    const params = asObj(frame.params);
    if (!method || !params) return;

    if (method === 'NotifyStatus' || method === 'NotifyFullStatus') {
      wsAuthTried = false;
      reconnectDelayMs = reconnectBaseMs;
      lastReportAt = ctx.now();
      if (!answering) {
        answering = true;
        events.health(true);
      }

      // If a NotifyStatus updates a BLU sensor or device, refresh that BLU device's last-seen timestamp too.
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
        applyMapped(mapped, false);
      }
      return;
    }

    if (method === 'NotifyEvent') {
      lastReportAt = ctx.now();
      const evList = Array.isArray(params.events) ? params.events : [];
      for (const item of evList) {
        const ev = asObj(item);
        if (!ev) continue;
        const comp = typeof ev.component === 'string' ? ev.component : null;
        const evKind = typeof ev.event === 'string' ? ev.event : null;
        if (!comp || !evKind) continue;
        const evTsSec = typeof ev.ts === 'number' && Number.isFinite(ev.ts) ? ev.ts : null;
        const atMs = evTsSec !== null && evTsSec > 1_000_000_000 ? Math.round(evTsSec * 1000) : ctx.now();
        const atIso = new Date(atMs).toISOString();

        const bluTarget = bluEventTargets.get(comp);
        const deviceKey = bluTarget ? bluTarget.deviceKey : config.mac;
        const capKey = bluTarget ? bluTarget.capabilityKey : comp;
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
    }
  }

  function scheduleReconnect(): void {
    if (stopped || ctx.signal.aborted || sleepy || reconnectTimer) return;
    const delay = reconnectDelayMs;
    reconnectDelayMs = Math.min(reconnectMaxMs, reconnectDelayMs * 2);
    reconnectTimer = ctx.setTimeout(() => {
      reconnectTimer = null;
      connectWs();
    }, delay);
  }

  function connectWs(): void {
    if (stopped || ctx.signal.aborted || sleepy) return;
    if (socket) {
      try {
        socket.close();
      } catch {
        // Ignore.
      }
      socket = null;
    }
    let ws: ShellyWebSocket;
    try {
      ws = wsFactory(wsUrl);
    } catch {
      setHealth(false);
      scheduleReconnect();
      return;
    }
    socket = ws;
    wsAuthTried = false;

    ws.onOpen(() => {
      if (stopped || socket !== ws) return;
      wsConnected = true;
      lastWsFrameAt = ctx.now();
      sendWsRequest('Shelly.GetStatus');
    });
    ws.onMessage((data) => {
      if (stopped || socket !== ws) return;
      handleWsMessage(data);
    });
    ws.onError(() => {
      // Wait for onClose to handle health/backoff once.
    });
    ws.onClose(() => {
      if (socket !== ws) return;
      socket = null;
      const wasConnected = wsConnected;
      wsConnected = false;
      if (stopped || ctx.signal.aborted) return;
      if (!sleepy) {
        if (wasConnected || answering) setHealth(false);
        scheduleReconnect();
      }
    });
  }

  // Initial HTTP fetch (for both mains and sleepy devices).
  await refreshViaHttp(true);

  if (!sleepy) {
    connectWs();
    keepaliveTimer = ctx.setInterval(
      () => {
        if (stopped || ctx.signal.aborted) return;
        checkSleepAndBluExpiry();
        if (wsConnected && socket && socket.readyState === WS_OPEN) {
          if (ctx.now() - lastWsFrameAt >= WS_KEEPALIVE_MS) {
            sendWsRequest('Shelly.GetStatus');
          }
        } else {
          void refreshViaHttp(false);
        }
      },
      Math.min(fallbackPollMs, WS_KEEPALIVE_MS),
    );
  } else {
    keepaliveTimer = ctx.setInterval(() => {
      if (stopped || ctx.signal.aborted) return;
      checkSleepAndBluExpiry();
      void refreshViaHttp(false);
    }, sleepCheckMs);
  }

  const cleanup = () => {
    stopped = true;
    reconnectTimer?.cancel();
    reconnectTimer = null;
    keepaliveTimer?.cancel();
    keepaliveTimer = null;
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

      const res = await http.call(rpc.method, rpc.params, { httpMethod: 'POST' });
      if (!res.ok) {
        if (res.networkError) {
          // Command was sent (or attempted) with no answer — never resend automatically.
          return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: res.detail };
        }
        return { outcome: 'failed', errorCode: mapRpcErrorCode(res), detail: res.detail };
      }

      // Optimistically reflect confirmed switch/light state until NotifyStatus arrives.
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
