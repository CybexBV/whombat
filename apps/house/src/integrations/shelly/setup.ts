// Shelly setup flow: from an mDNS-discovered device or a typed address, with password prompt when protected
// and outbound WebSocket configuration (with takeover confirmation) for sleeping Gen2+ devices.
import { randomBytes } from 'node:crypto';
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { basicAuthHeader } from './auth.js';
import { probeShelly } from './discovery.js';
import { formatHostUrl } from './gen1.js';
import { createGen2HttpClient } from './gen2.js';
import { defaultDeviceName, defaultWakeIntervalSec, parseGen1SleepPeriodSec } from './models.js';
import { formatOutboundWsUrl, isOwnOutboundWsServer, maskOutboundWsUrl } from './outbound-ws.js';
import type { ShellyConfig, ShellyDeviceInfo, ShellyGeneration } from './types.js';

export const SHELLY_TEXT_KEYS = [
  'shelly.connect',
  'shelly.host',
  'shelly.host_hint',
  'shelly.auth',
  'shelly.username',
  'shelly.password',
  'shelly.password_hint',
  'shelly.outbound_ws_takeover',
  'shelly.outbound_ws_wake',
] as const;

const OUTBOUND_MOVE_CHOICE_KEY = 'move_outbound_ws';
const VERIFY_TIMEOUT_MS = 4_000;

interface VerifiedMeta {
  name: string;
  sleepy: boolean;
  wakeIntervalSec: number | null;
}

type SetupState =
  | { stage: 'connect' }
  | { stage: 'auth'; host: string; port: number; info: ShellyDeviceInfo }
  | {
      stage: 'outbound_ws_confirm';
      host: string;
      port: number;
      info: ShellyDeviceInfo;
      meta: VerifiedMeta;
      password: string | null;
      currentServer: string;
      targetUrl: string;
      token: string;
    };

function connectStep(prefillHost?: string): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'shelly.connect',
    fields: [
      {
        key: 'host',
        kind: 'host',
        labelKey: 'shelly.host',
        hintKey: 'shelly.host_hint',
        optional: false,
        ...(prefillHost ? { value: prefillHost } : {}),
      },
    ],
  };
}

function authStep(generation: ShellyGeneration): HouseSetupStep {
  if (generation === 1) {
    return {
      kind: 'form',
      stepKey: 'shelly.auth',
      fields: [
        {
          key: 'username',
          kind: 'text',
          labelKey: 'shelly.username',
          optional: false,
          value: 'admin',
        },
        {
          key: 'password',
          kind: 'secret',
          labelKey: 'shelly.password',
          optional: false,
        },
      ],
    };
  }
  return {
    kind: 'form',
    stepKey: 'shelly.auth',
    fields: [
      {
        key: 'password',
        kind: 'secret',
        labelKey: 'shelly.password',
        hintKey: 'shelly.password_hint',
        optional: false,
      },
    ],
  };
}

function outboundTakeoverStep(
  deviceName: string,
  currentServer: string,
  stepKey: 'shelly.outbound_ws_takeover' | 'shelly.outbound_ws_wake' = 'shelly.outbound_ws_takeover',
): HouseSetupStep {
  const displayServer = maskOutboundWsUrl(currentServer);
  return {
    kind: 'choose',
    stepKey,
    choices: [
      {
        key: OUTBOUND_MOVE_CHOICE_KEY,
        name: `${deviceName} (${displayServer})`.slice(0, 160),
        chosen: false,
      },
    ],
  };
}

/** Parses a typed host, `host:port`, `[ipv6]:port`, or `http://host[:port]` into `{ host, port }`. */
export function parseHostInput(
  raw: string,
  fallbackPort?: number | null,
): { host: string; port: number } | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\s\r\n]/.test(trimmed)) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) && !/^http:\/\//i.test(trimmed)) {
    return null;
  }
  const withScheme = /^http:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').trim();
  if (!hostname || hostname.length > 255) return null;
  const parsedPort = url.port
    ? Number.parseInt(url.port, 10)
    : fallbackPort && fallbackPort >= 1 && fallbackPort <= 65535
      ? fallbackPort
      : 80;
  if (!Number.isSafeInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return null;
  return { host: hostname, port: parsedPort };
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function asNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

type VerifyOutcome =
  | { kind: 'ok'; meta: VerifiedMeta }
  | { kind: 'auth_required'; detail: string | null }
  | { kind: 'not_reached'; detail: string | null }
  | { kind: 'timed_out'; detail: string | null }
  | { kind: 'refused'; detail: string | null };

async function verifyGen1(
  ctx: IntegrationContext,
  host: string,
  port: number,
  info: ShellyDeviceInfo,
  creds: { username: string; password: string } | null,
): Promise<VerifyOutcome> {
  const headers: Record<string, string> = creds
    ? { Authorization: basicAuthHeader(creds.username, creds.password) }
    : {};
  let res: Response;
  try {
    res = await ctx.fetch(`${formatHostUrl(host, port)}/settings`, {
      method: 'GET',
      headers,
      signal: ctx.signal,
      timeoutMs: VERIFY_TIMEOUT_MS,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 300) : null;
    if (
      !ctx.signal.aborted &&
      err instanceof Error &&
      (err.name === 'TimeoutError' || err.name === 'AbortError')
    ) {
      return { kind: 'timed_out', detail };
    }
    return { kind: 'not_reached', detail };
  }

  const rawText = await res.text().catch(() => '');
  if (res.status === 401 || res.status === 403) {
    return { kind: 'auth_required', detail: rawText.trim().slice(0, 300) || null };
  }
  if (!res.ok) {
    return { kind: 'refused', detail: rawText.trim().slice(0, 300) || null };
  }

  let settings: Record<string, unknown> | null = null;
  try {
    settings = asObj(JSON.parse(rawText));
  } catch {
    settings = null;
  }

  const sleepPeriod = parseGen1SleepPeriodSec(settings?.sleep_mode);
  const sleepy = info.sleepMode || sleepPeriod !== null;
  const wakeIntervalSec = sleepy ? (sleepPeriod ?? defaultWakeIntervalSec(info.model, info.app)) : null;
  const name = (
    asStr(settings?.name) ??
    info.name ??
    defaultDeviceName(info.model, info.mac, info.app)
  ).slice(0, 120);

  return { kind: 'ok', meta: { name, sleepy, wakeIntervalSec } };
}

async function verifyGen2(
  ctx: IntegrationContext,
  host: string,
  port: number,
  info: ShellyDeviceInfo,
  password: string | null,
): Promise<VerifyOutcome> {
  const http = createGen2HttpClient(ctx, { host, port, password });
  const cfgRes = await http.call('Shelly.GetConfig', undefined, {
    httpMethod: 'GET',
    timeoutMs: VERIFY_TIMEOUT_MS,
  });
  if (!cfgRes.ok) {
    if (cfgRes.status === 401 || cfgRes.status === 403 || cfgRes.rpcCode === 401) {
      return { kind: 'auth_required', detail: cfgRes.detail };
    }
    if (cfgRes.networkError) {
      const timedOut = Boolean(cfgRes.detail && /timeout|timed out|abort/i.test(cfgRes.detail));
      return { kind: timedOut ? 'timed_out' : 'not_reached', detail: cfgRes.detail };
    }
    return { kind: 'refused', detail: cfgRes.detail };
  }

  const cfgObj = asObj(cfgRes.data);
  const sysCfg = asObj(cfgObj?.sys);
  const sysDev = asObj(sysCfg?.device);
  let wakeupSec = asNum(asObj(sysCfg?.sleep)?.wakeup_period);

  if (info.sleepMode && (wakeupSec === null || wakeupSec <= 0)) {
    const stRes = await http.call('Shelly.GetStatus', undefined, {
      httpMethod: 'GET',
      timeoutMs: VERIFY_TIMEOUT_MS,
    });
    if (stRes.ok) {
      const stObj = asObj(stRes.data);
      const fromStatus = asNum(asObj(stObj?.sys)?.wakeup_period);
      if (fromStatus !== null && fromStatus > 0) wakeupSec = fromStatus;
    }
  }

  const sleepy = info.sleepMode || (wakeupSec !== null && wakeupSec > 0);
  const wakeIntervalSec = sleepy
    ? Math.round(wakeupSec && wakeupSec > 0 ? wakeupSec : defaultWakeIntervalSec(info.model, info.app))
    : null;
  const name = (asStr(sysDev?.name) ?? info.name ?? defaultDeviceName(info.model, info.mac, info.app)).slice(
    0,
    120,
  );

  return { kind: 'ok', meta: { name, sleepy, wakeIntervalSec } };
}

function buildConfig(
  host: string,
  port: number,
  info: ShellyDeviceInfo,
  meta: VerifiedMeta,
  creds: { username: string; password: string } | null,
  outboundWsToken: string | null = null,
  outboundWsUrl: string | null = null,
): ShellyConfig {
  return {
    host,
    port,
    mac: info.mac,
    deviceId: info.deviceId,
    generation: info.generation,
    model: info.model,
    app: info.app,
    name: meta.name,
    authEnabled: creds !== null,
    username: creds ? creds.username : null,
    password: creds ? creds.password : null,
    sleepy: meta.sleepy,
    wakeIntervalSec: meta.wakeIntervalSec,
    outboundWsToken,
    outboundWsUrl,
  };
}

/** Applies `Ws.SetConfig` and triggers `Shelly.Reboot` only when the device reports `restart_required: true`. */
async function applyOutboundWsConfig(
  ctx: IntegrationContext,
  host: string,
  port: number,
  password: string | null,
  targetUrl: string,
): Promise<
  { ok: true } | { ok: false; errorCode: 'not_reached' | 'timed_out' | 'refused'; detail: string | null }
> {
  const http = createGen2HttpClient(ctx, { host, port, password });
  const setRes = await http.call(
    'Ws.SetConfig',
    { config: { enable: true, server: targetUrl } },
    { httpMethod: 'POST', timeoutMs: VERIFY_TIMEOUT_MS, isCommand: true },
  );
  if (!setRes.ok) {
    if (setRes.networkError) {
      const timedOut = Boolean(setRes.detail && /timeout|timed out|abort/i.test(setRes.detail));
      return { ok: false, errorCode: timedOut ? 'timed_out' : 'not_reached', detail: setRes.detail };
    }
    return { ok: false, errorCode: 'refused', detail: setRes.detail };
  }
  const setObj = asObj(setRes.data);
  if (setObj?.restart_required === true) {
    // Reboot only when the device explicitly requests it; ignore socket close as the device restarts.
    await http
      .call('Shelly.Reboot', undefined, { httpMethod: 'POST', timeoutMs: VERIFY_TIMEOUT_MS, isCommand: true })
      .catch(() => {});
  }
  return { ok: true };
}

/**
 * Finishes Gen2+ setup, configuring Shelly's outbound WebSocket for sleeping battery sensors.
 * Refuses sleeping Gen2+ models with `unsupported_model` when no listener port or local address is available,
 * and asks for confirmation before replacing an existing outbound WebSocket server (e.g. Home Assistant).
 */
async function finishGen2Setup(
  ctx: IntegrationContext,
  host: string,
  port: number,
  info: ShellyDeviceInfo,
  meta: VerifiedMeta,
  password: string | null,
  retryStep: HouseSetupStep,
  retryState: SetupState,
): Promise<SetupResult<ShellyConfig>> {
  const creds = password !== null ? { username: 'admin', password } : null;
  if (!meta.sleepy) {
    const config = buildConfig(host, port, info, meta, creds, null);
    return { kind: 'done', config, title: config.name, uniqueKey: config.mac };
  }

  const listenerPort = ctx.listenerPorts?.[0];
  const localAddress = ctx.localAddress?.trim() || null;
  if (!listenerPort || listenerPort < 1 || listenerPort > 65535 || !localAddress) {
    return {
      kind: 'error',
      errorCode: 'unsupported_model',
      detail: null,
      step: null,
      state: { stage: 'connect' } satisfies SetupState,
    };
  }

  const http = createGen2HttpClient(ctx, { host, port, password });
  const wsCfgRes = await http.call('Ws.GetConfig', undefined, {
    httpMethod: 'GET',
    timeoutMs: VERIFY_TIMEOUT_MS,
  });
  if (!wsCfgRes.ok) {
    if (wsCfgRes.networkError) {
      const timedOut = Boolean(wsCfgRes.detail && /timeout|timed out|abort/i.test(wsCfgRes.detail));
      return {
        kind: 'error',
        errorCode: timedOut ? 'timed_out' : 'not_reached',
        detail: wsCfgRes.detail,
        step: retryStep,
        state: retryState,
      };
    }
    return {
      kind: 'error',
      errorCode: 'refused',
      detail: wsCfgRes.detail,
      step: retryStep,
      state: retryState,
    };
  }

  const wsCfg = asObj(wsCfgRes.data);
  const currentServer = asStr(wsCfg?.server) ?? '';
  const token = randomBytes(16).toString('hex');
  const targetUrl = formatOutboundWsUrl(localAddress, listenerPort, token);

  // If another system currently receives this sensor's outbound WS reports, ask before replacing it.
  // Any `/shelly/` URL matching this box's address OR listener port is this box's own: re-point silently.
  if (currentServer && !isOwnOutboundWsServer(currentServer, localAddress, listenerPort)) {
    const maskedServer = maskOutboundWsUrl(currentServer);
    return {
      kind: 'step',
      step: outboundTakeoverStep(meta.name, maskedServer),
      state: {
        stage: 'outbound_ws_confirm',
        host,
        port,
        info,
        meta,
        password,
        currentServer: maskedServer,
        targetUrl,
        token,
      } satisfies SetupState,
    };
  }

  const applied = await applyOutboundWsConfig(ctx, host, port, password, targetUrl);
  if (!applied.ok) {
    return {
      kind: 'error',
      errorCode: applied.errorCode,
      detail: applied.detail ? applied.detail.slice(0, 300) : null,
      step: retryStep,
      state: retryState,
    };
  }

  const config = buildConfig(host, port, info, meta, creds, token, targetUrl);
  return { kind: 'done', config, title: config.name, uniqueKey: config.mac };
}

async function probeAndProceed(
  ctx: IntegrationContext,
  host: string,
  port: number,
  displayInput: string,
): Promise<SetupResult<ShellyConfig>> {
  const probe = await probeShelly(ctx, host, port);
  if (probe.kind === 'timed_out') {
    return {
      kind: 'error',
      errorCode: 'timed_out',
      detail: probe.detail,
      step: connectStep(displayInput),
      state: { stage: 'connect' } satisfies SetupState,
    };
  }
  if (probe.kind === 'not_reached') {
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: probe.detail,
      step: connectStep(displayInput),
      state: { stage: 'connect' } satisfies SetupState,
    };
  }
  if (probe.kind === 'not_found') {
    return {
      kind: 'error',
      errorCode: 'not_found',
      detail: probe.detail,
      step: connectStep(displayInput),
      state: { stage: 'connect' } satisfies SetupState,
    };
  }
  if (probe.kind === 'unsupported_model') {
    return {
      kind: 'error',
      errorCode: 'unsupported_model',
      detail: probe.detail,
      step: null,
      state: { stage: 'connect' } satisfies SetupState,
    };
  }

  const { info } = probe;

  // Refuse sleeping Gen2+ models upfront if the host provided no outbound WebSocket listener port or local address.
  if (info.generation >= 2 && info.sleepMode) {
    const listenerPort = ctx.listenerPorts?.[0];
    const localAddress = ctx.localAddress?.trim() || null;
    if (!listenerPort || listenerPort < 1 || listenerPort > 65535 || !localAddress) {
      return {
        kind: 'error',
        errorCode: 'unsupported_model',
        detail: null,
        step: null,
        state: { stage: 'connect' } satisfies SetupState,
      };
    }
  }

  if (info.authEnabled) {
    return {
      kind: 'step',
      step: authStep(info.generation),
      state: { stage: 'auth', host, port, info } satisfies SetupState,
    };
  }

  const verified =
    info.generation === 1
      ? await verifyGen1(ctx, host, port, info, null)
      : await verifyGen2(ctx, host, port, info, null);

  if (verified.kind === 'auth_required') {
    const authInfo: ShellyDeviceInfo = { ...info, authEnabled: true };
    return {
      kind: 'step',
      step: authStep(info.generation),
      state: { stage: 'auth', host, port, info: authInfo } satisfies SetupState,
    };
  }

  if (verified.kind === 'ok') {
    if (info.generation === 1) {
      const config = buildConfig(host, port, info, verified.meta, null, null);
      return { kind: 'done', config, title: config.name, uniqueKey: config.mac };
    }
    return finishGen2Setup(ctx, host, port, info, verified.meta, null, connectStep(displayInput), {
      stage: 'connect',
    });
  }

  // A sleeping Gen1 device (CoIoT multicast) can still finish setup from `/shelly` if it went back to sleep.
  if (
    info.generation === 1 &&
    info.sleepMode &&
    (verified.kind === 'not_reached' || verified.kind === 'timed_out')
  ) {
    const fallbackMeta: VerifiedMeta = {
      name: (info.name ?? defaultDeviceName(info.model, info.mac, info.app)).slice(0, 120),
      sleepy: true,
      wakeIntervalSec: defaultWakeIntervalSec(info.model, info.app),
    };
    const config = buildConfig(host, port, info, fallbackMeta, null, null);
    return { kind: 'done', config, title: config.name, uniqueKey: config.mac };
  }

  return {
    kind: 'error',
    errorCode:
      verified.kind === 'timed_out' ? 'timed_out' : verified.kind === 'refused' ? 'refused' : 'not_reached',
    detail: verified.detail,
    step: connectStep(displayInput),
    state: { stage: 'connect' } satisfies SetupState,
  };
}

/** Begins setting up one Shelly device from mDNS discovery or a typed address. */
export async function beginSetup(
  ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
): Promise<SetupResult<ShellyConfig>> {
  const rawHost = from.found?.host ?? from.host ?? null;
  if (!rawHost?.trim()) {
    return {
      kind: 'step',
      step: connectStep(),
      state: { stage: 'connect' } satisfies SetupState,
    };
  }
  const parsed = parseHostInput(rawHost, from.found?.port);
  if (!parsed) {
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: null,
      step: connectStep(rawHost.trim()),
      state: { stage: 'connect' } satisfies SetupState,
    };
  }
  return probeAndProceed(ctx, parsed.host, parsed.port, rawHost.trim());
}

/** Continues setup after the user submits the host form, password form, or outbound WS confirmation. */
export async function continueSetup(
  ctx: IntegrationContext,
  rawState: unknown,
  answer: HouseSetupAnswer,
): Promise<SetupResult<ShellyConfig>> {
  const state = asObj(rawState) as SetupState | null;
  if (!state) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: connectStep(),
      state: { stage: 'connect' } satisfies SetupState,
    };
  }

  if (state.stage === 'outbound_ws_confirm') {
    if (answer.kind !== 'choose') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: null,
        step: outboundTakeoverStep(state.meta.name, state.currentServer),
        state,
      };
    }
    if (!answer.keys.includes(OUTBOUND_MOVE_CHOICE_KEY)) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: state.currentServer.slice(0, 300),
        step: null,
        state: { stage: 'connect' } satisfies SetupState,
      };
    }
    const applied = await applyOutboundWsConfig(ctx, state.host, state.port, state.password, state.targetUrl);
    if (!applied.ok) {
      const fellAsleep = applied.errorCode === 'not_reached' || applied.errorCode === 'timed_out';
      return {
        kind: 'error',
        errorCode: applied.errorCode,
        detail: applied.detail ? applied.detail.slice(0, 300) : null,
        step: outboundTakeoverStep(
          state.meta.name,
          state.currentServer,
          fellAsleep ? 'shelly.outbound_ws_wake' : 'shelly.outbound_ws_takeover',
        ),
        state,
      };
    }
    const creds = state.password !== null ? { username: 'admin', password: state.password } : null;
    const config = buildConfig(
      state.host,
      state.port,
      state.info,
      state.meta,
      creds,
      state.token,
      state.targetUrl,
    );
    return { kind: 'done', config, title: config.name, uniqueKey: config.mac };
  }

  if (answer.kind !== 'form') {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: connectStep(),
      state: { stage: 'connect' } satisfies SetupState,
    };
  }

  if (state.stage === 'connect') {
    const rawHost = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    const parsed = parseHostInput(rawHost);
    if (!parsed) {
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: null,
        step: connectStep(rawHost || undefined),
        state: { stage: 'connect' } satisfies SetupState,
      };
    }
    return probeAndProceed(ctx, parsed.host, parsed.port, rawHost);
  }

  if (state.stage === 'auth' && state.host && state.info) {
    const password = typeof answer.values.password === 'string' ? answer.values.password : '';
    const username =
      state.info.generation === 1
        ? typeof answer.values.username === 'string' && answer.values.username.trim()
          ? answer.values.username.trim()
          : 'admin'
        : 'admin';

    if (!password) {
      return {
        kind: 'error',
        errorCode: 'wrong_code',
        detail: null,
        step: authStep(state.info.generation),
        state,
      };
    }

    const verified =
      state.info.generation === 1
        ? await verifyGen1(ctx, state.host, state.port, state.info, { username, password })
        : await verifyGen2(ctx, state.host, state.port, state.info, password);

    if (verified.kind === 'ok') {
      if (state.info.generation === 1) {
        const config = buildConfig(
          state.host,
          state.port,
          state.info,
          verified.meta,
          { username, password },
          null,
        );
        return { kind: 'done', config, title: config.name, uniqueKey: config.mac };
      }
      return finishGen2Setup(
        ctx,
        state.host,
        state.port,
        state.info,
        verified.meta,
        password,
        authStep(state.info.generation),
        state,
      );
    }
    if (verified.kind === 'auth_required') {
      return {
        kind: 'error',
        errorCode: 'wrong_code',
        detail: verified.detail,
        step: authStep(state.info.generation),
        state,
      };
    }
    return {
      kind: 'error',
      errorCode:
        verified.kind === 'timed_out' ? 'timed_out' : verified.kind === 'refused' ? 'refused' : 'not_reached',
      detail: verified.detail,
      step: authStep(state.info.generation),
      state,
    };
  }

  return {
    kind: 'error',
    errorCode: 'failed',
    detail: null,
    step: connectStep(),
    state: { stage: 'connect' } satisfies SetupState,
  };
}
