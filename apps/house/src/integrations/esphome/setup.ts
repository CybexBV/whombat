// ESPHome mDNS discovery (`_esphomelib._tcp`) and stepped setup (Noise encryption key,
// legacy API password fallback, or open unencrypted node).
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import { z } from 'zod';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { EsphomeSession } from './client.js';
import { normalizeMac } from './mapping.js';
import { isValidNoisePsk } from './noise.js';
import { type EsphomeDialer, EsphomeError, nodeNetDialer, probeNoiseServerHello } from './transport.js';

export const ESPHOME_DEFAULT_PORT = 6053;
export const ESPHOME_MDNS_SERVICE = '_esphomelib._tcp';
const MDNS_WAIT_MS = 2_500;
const SETUP_CONNECT_TIMEOUT_MS = 8_000;
const SETUP_REQUEST_TIMEOUT_MS = 6_000;

export const EsphomeConfig = z.object({
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(ESPHOME_DEFAULT_PORT),
  encryptionKey: z.string().min(1).max(128).nullable().default(null),
  password: z.string().max(255).nullable().default(null),
  mac: z.string().min(1).max(64),
  nodeName: z.string().min(1).max(120),
  friendlyName: z.string().max(120).nullable().default(null),
  /** Optional deep-sleep interval override in seconds; learned automatically when omitted. */
  deepSleepIntervalSec: z.number().int().min(5).max(86400).nullable().optional(),
});
export type EsphomeConfig = z.infer<typeof EsphomeConfig>;

export const ESPHOME_TEXT_KEYS = [
  'esphome.connect',
  'esphome.connect.host',
  'esphome.connect.host_hint',
  'esphome.connect.port',
  'esphome.connect.encryption_key',
  'esphome.connect.encryption_key_hint',
  'esphome.encryption_key',
  'esphome.encryption_key.key',
  'esphome.encryption_key.key_hint',
  'esphome.password',
  'esphome.password.password',
  'esphome.password.password_hint',
] as const;

interface SetupState {
  phase: 'connect' | 'encryption_key' | 'password';
  host: string | null;
  port: number;
  foundKey: string | null;
  foundName: string | null;
  encryptionKey: string | null;
}

const mDnsEncryptedHints = new Map<string, boolean>();
const MAX_HINTS = 256;

function rememberEncryptedHint(key: string, encrypted: boolean): void {
  if (mDnsEncryptedHints.size >= MAX_HINTS && !mDnsEncryptedHints.has(key)) {
    const first = mDnsEncryptedHints.keys().next().value;
    if (first !== undefined) mDnsEncryptedHints.delete(first);
  }
  mDnsEncryptedHints.set(key, encrypted);
}

function readTxt(txt: Record<string, string>, wanted: string): string {
  const lower = wanted.toLowerCase();
  for (const [k, v] of Object.entries(txt)) {
    if (k.toLowerCase() === lower) return v.trim();
  }
  return '';
}

function cleanInstanceName(raw: string): string {
  return raw
    .replace(/\._esphomelib\._tcp(?:\.local)?\.?$/i, '')
    .replace(/\.local\.?$/i, '')
    .trim();
}

function pickPreferredAddress(addresses: readonly string[], host: string): string | null {
  const cleaned = addresses.map((a) => a.trim()).filter(Boolean);
  const ipv4 = cleaned.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
  if (ipv4) return ipv4;
  const nonLinkLocal = cleaned.find((a) => !/^fe80:/i.test(a));
  if (nonLinkLocal) return nonLinkLocal;
  if (cleaned[0]) return cleaned[0];
  const h = host.replace(/\.$/, '').trim();
  return h || null;
}

/** Discovers ESPHome nodes advertised over mDNS `_esphomelib._tcp`. */
export async function discoverEsphome(ctx: IntegrationContext): Promise<HouseNativeFound[]> {
  const services = await ctx.mdns(ESPHOME_MDNS_SERVICE, MDNS_WAIT_MS);
  const byKey = new Map<string, HouseNativeFound>();

  for (const svc of services) {
    const rawMac = readTxt(svc.txt, 'mac');
    const normMac = normalizeMac(rawMac);
    const instanceName = cleanInstanceName(svc.name);
    const host = pickPreferredAddress(svc.addresses, svc.host);
    const port = svc.port > 0 && svc.port <= 65535 ? svc.port : ESPHOME_DEFAULT_PORT;
    const key = normMac || instanceName.toLowerCase() || (host ? host.toLowerCase() : '');
    if (!key) continue;

    const friendly = readTxt(svc.txt, 'friendly_name');
    const board = readTxt(svc.txt, 'board');
    const project = readTxt(svc.txt, 'project_name');
    const platform = readTxt(svc.txt, 'platform');
    const encrypted = readTxt(svc.txt, 'api_encryption').length > 0;

    rememberEncryptedHint(key, encrypted);
    if (host) rememberEncryptedHint(`${host}:${port}`, encrypted);

    if (byKey.has(key)) continue;
    byKey.set(key, {
      integration: 'esphome',
      key: key.slice(0, 200),
      name: (friendly || instanceName || host || key).slice(0, 120),
      model: (board || project || platform).slice(0, 120) || null,
      host: host ? host.slice(0, 255) : null,
      port,
      alreadySetUp: false,
    });
  }

  return [...byKey.values()];
}

export function parseHostPort(
  rawHost: string,
  defaultPort = ESPHOME_DEFAULT_PORT,
): { host: string; port: number } | null {
  const trimmed = rawHost.trim();
  if (!trimmed) return null;
  // Bracketed IPv6 with optional port: `[2001:db8::1]:6053`
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(trimmed);
  if (bracketed) {
    const h = bracketed[1]?.trim() ?? '';
    const p = bracketed[2] ? Number(bracketed[2]) : defaultPort;
    if (!h || !Number.isInteger(p) || p < 1 || p > 65535) return null;
    return { host: h, port: p };
  }
  // Hostname or IPv4 with optional `:port` (ignore bare IPv6 with multiple colons).
  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    const h = trimmed.slice(0, firstColon).trim();
    const p = Number(trimmed.slice(firstColon + 1));
    if (!h || !Number.isInteger(p) || p < 1 || p > 65535) return null;
    return { host: h, port: p };
  }
  return { host: trimmed, port: defaultPort };
}

function connectStep(host?: string | null, port = ESPHOME_DEFAULT_PORT): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'esphome.connect',
    fields: [
      {
        key: 'host',
        kind: 'host',
        labelKey: 'esphome.connect.host',
        hintKey: 'esphome.connect.host_hint',
        optional: false,
        ...(host ? { value: host } : {}),
      },
      {
        key: 'port',
        kind: 'number',
        labelKey: 'esphome.connect.port',
        optional: true,
        value: port,
      },
      {
        key: 'encryptionKey',
        kind: 'secret',
        labelKey: 'esphome.connect.encryption_key',
        hintKey: 'esphome.connect.encryption_key_hint',
        optional: true,
      },
    ],
  };
}

function encryptionKeyStep(): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'esphome.encryption_key',
    fields: [
      {
        key: 'encryptionKey',
        kind: 'secret',
        labelKey: 'esphome.encryption_key.key',
        hintKey: 'esphome.encryption_key.key_hint',
        optional: false,
      },
    ],
  };
}

function passwordStep(): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'esphome.password',
    fields: [
      {
        key: 'password',
        kind: 'secret',
        labelKey: 'esphome.password.password',
        hintKey: 'esphome.password.password_hint',
        optional: false,
      },
    ],
  };
}

async function tryVerifyConnection(
  ctx: IntegrationContext,
  state: SetupState,
  host: string,
  port: number,
  encryptionKey: string | null,
  password: string | null,
  dialer: EsphomeDialer,
): Promise<SetupResult<EsphomeConfig>> {
  if (encryptionKey !== null && !isValidNoisePsk(encryptionKey)) {
    const nextState: SetupState = { ...state, phase: 'encryption_key', host, port, encryptionKey: null };
    return {
      kind: 'error',
      errorCode: 'wrong_code',
      detail: null,
      step: encryptionKeyStep(),
      state: nextState,
    };
  }

  let session: EsphomeSession | null = null;
  try {
    session = await EsphomeSession.connect({
      host,
      port,
      encryptionKey,
      password,
      connectTimeoutMs: SETUP_CONNECT_TIMEOUT_MS,
      requestTimeoutMs: SETUP_REQUEST_TIMEOUT_MS,
      enableKeepalive: false,
      ctx,
      dialer,
    });
    const info = await session.deviceInfo(SETUP_REQUEST_TIMEOUT_MS);
    await session.disconnect();
    session = null;

    // Older firmware can return DeviceInfo before auth with `uses_password = true`.
    if (info.usesPassword && password === null && encryptionKey === null) {
      const nextState: SetupState = { ...state, phase: 'password', host, port, encryptionKey: null };
      return { kind: 'step', step: passwordStep(), state: nextState };
    }

    const mac = normalizeMac(info.macAddress) || state.foundKey || `${host}:${port}`;
    const nodeName = (info.name.trim() || state.foundName || host).slice(0, 120);
    const friendlyName = info.friendlyName.trim().slice(0, 120) || null;
    const title = (friendlyName || nodeName).slice(0, 120);
    const config: EsphomeConfig = {
      host,
      port,
      encryptionKey,
      password,
      mac,
      nodeName,
      friendlyName,
    };
    return { kind: 'done', config, title, uniqueKey: mac };
  } catch (err) {
    if (session) {
      await session.disconnect().catch(() => {});
    }
    const esphomeErr =
      err instanceof EsphomeError
        ? err
        : new EsphomeError('not_reached', err instanceof Error ? err.message : String(err));

    if (esphomeErr.code === 'encryption_required') {
      const nextState: SetupState = { ...state, phase: 'encryption_key', host, port, encryptionKey: null };
      return { kind: 'step', step: encryptionKeyStep(), state: nextState };
    }

    if (esphomeErr.code === 'wrong_key') {
      const nextState: SetupState = { ...state, phase: 'encryption_key', host, port, encryptionKey: null };
      return {
        kind: 'error',
        errorCode: 'wrong_code',
        detail: esphomeErr.detail,
        step: encryptionKeyStep(),
        state: nextState,
      };
    }

    if (esphomeErr.code === 'wrong_password') {
      const nextState: SetupState = { ...state, phase: 'password', host, port, encryptionKey };
      if (password === null) {
        return { kind: 'step', step: passwordStep(), state: nextState };
      }
      return {
        kind: 'error',
        errorCode: 'wrong_code',
        detail: esphomeErr.detail,
        step: passwordStep(),
        state: nextState,
      };
    }

    // Some older encrypted-only ESPHome builds close plaintext probes immediately without a reject frame.
    if (encryptionKey === null && password === null && esphomeErr.code === 'closed') {
      const hello = await probeNoiseServerHello(
        host,
        port,
        SETUP_CONNECT_TIMEOUT_MS,
        ctx.signal,
        dialer,
        (fn, ms) => ctx.setTimeout(fn, ms),
      ).catch(() => null);
      if (hello) {
        const nextState: SetupState = {
          ...state,
          phase: 'encryption_key',
          host,
          port,
          foundName: state.foundName ?? hello.serverName,
          foundKey: state.foundKey ?? (hello.serverMac ? normalizeMac(hello.serverMac) : null),
          encryptionKey: null,
        };
        return { kind: 'step', step: encryptionKeyStep(), state: nextState };
      }
    }

    if (esphomeErr.code === 'timeout') {
      const retryStep =
        state.phase === 'encryption_key'
          ? encryptionKeyStep()
          : state.phase === 'password'
            ? passwordStep()
            : connectStep(host, port);
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: esphomeErr.detail,
        step: retryStep,
        state: { ...state, host, port },
      };
    }

    if (esphomeErr.code === 'protocol_error' || esphomeErr.code === 'server_mismatch') {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: esphomeErr.detail ?? esphomeErr.message.slice(0, 300),
        step: connectStep(host, port),
        state: { ...state, phase: 'connect', host, port, encryptionKey: null },
      };
    }

    const retryStep =
      state.phase === 'encryption_key'
        ? encryptionKeyStep()
        : state.phase === 'password'
          ? passwordStep()
          : connectStep(host, port);
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: esphomeErr.detail,
      step: retryStep,
      state: { ...state, host, port },
    };
  }
}

export async function beginEsphomeSetup(
  ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
  dialer: EsphomeDialer = nodeNetDialer,
): Promise<SetupResult<EsphomeConfig>> {
  const rawHost = from.found?.host ?? from.host;
  const defaultPort = from.found?.port ?? ESPHOME_DEFAULT_PORT;

  if (!rawHost) {
    const state: SetupState = {
      phase: 'connect',
      host: null,
      port: defaultPort,
      foundKey: from.found?.key ?? null,
      foundName: from.found?.name ?? null,
      encryptionKey: null,
    };
    return { kind: 'step', step: connectStep(null, defaultPort), state };
  }

  const parsed = parseHostPort(rawHost, defaultPort);
  if (!parsed) {
    const state: SetupState = {
      phase: 'connect',
      host: null,
      port: defaultPort,
      foundKey: from.found?.key ?? null,
      foundName: from.found?.name ?? null,
      encryptionKey: null,
    };
    return {
      kind: 'error',
      errorCode: 'not_found',
      detail: null,
      step: connectStep(rawHost, defaultPort),
      state,
    };
  }

  const state: SetupState = {
    phase: 'connect',
    host: parsed.host,
    port: parsed.port,
    foundKey: from.found?.key ?? null,
    foundName: from.found?.name ?? null,
    encryptionKey: null,
  };

  // When mDNS already told us the device uses Noise encryption, confirm it answers Noise directly.
  const hintedEncrypted =
    (from.found?.key ? mDnsEncryptedHints.get(from.found.key) : undefined) ??
    mDnsEncryptedHints.get(`${parsed.host}:${parsed.port}`);
  if (hintedEncrypted) {
    try {
      const hello = await probeNoiseServerHello(
        parsed.host,
        parsed.port,
        SETUP_CONNECT_TIMEOUT_MS,
        ctx.signal,
        dialer,
        (fn, ms) => ctx.setTimeout(fn, ms),
      );
      if (hello) {
        return {
          kind: 'step',
          step: encryptionKeyStep(),
          state: { ...state, phase: 'encryption_key' },
        };
      }
    } catch (err) {
      const esphomeErr =
        err instanceof EsphomeError
          ? err
          : new EsphomeError('not_reached', err instanceof Error ? err.message : String(err));
      return {
        kind: 'error',
        errorCode: esphomeErr.code === 'timeout' ? 'timed_out' : 'not_reached',
        detail: esphomeErr.detail,
        step: connectStep(parsed.host, parsed.port),
        state,
      };
    }
  }

  return tryVerifyConnection(ctx, state, parsed.host, parsed.port, null, null, dialer);
}

export async function continueEsphomeSetup(
  ctx: IntegrationContext,
  rawState: unknown,
  answer: HouseSetupAnswer,
  dialer: EsphomeDialer = nodeNetDialer,
): Promise<SetupResult<EsphomeConfig>> {
  const state = rawState as SetupState | null;
  if (!state || typeof state !== 'object' || answer.kind !== 'form') {
    const fresh: SetupState = {
      phase: 'connect',
      host: null,
      port: ESPHOME_DEFAULT_PORT,
      foundKey: null,
      foundName: null,
      encryptionKey: null,
    };
    return { kind: 'error', errorCode: 'failed', detail: null, step: connectStep(), state: fresh };
  }

  if (state.phase === 'connect') {
    const rawHost = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    const portInput =
      typeof answer.values.port === 'number' && Number.isInteger(answer.values.port)
        ? answer.values.port
        : state.port || ESPHOME_DEFAULT_PORT;
    const parsed = parseHostPort(rawHost, portInput);
    if (!parsed) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: null,
        step: connectStep(rawHost, portInput),
        state,
      };
    }
    const rawKey = typeof answer.values.encryptionKey === 'string' ? answer.values.encryptionKey.trim() : '';
    const key = rawKey.length > 0 ? rawKey : null;
    const nextState: SetupState = { ...state, host: parsed.host, port: parsed.port };
    return tryVerifyConnection(ctx, nextState, parsed.host, parsed.port, key, null, dialer);
  }

  if (state.phase === 'encryption_key') {
    if (!state.host) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: null,
        step: connectStep(),
        state: { ...state, phase: 'connect' },
      };
    }
    const key = typeof answer.values.encryptionKey === 'string' ? answer.values.encryptionKey.trim() : '';
    if (!key) {
      return {
        kind: 'error',
        errorCode: 'wrong_code',
        detail: null,
        step: encryptionKeyStep(),
        state,
      };
    }
    return tryVerifyConnection(ctx, state, state.host, state.port, key, null, dialer);
  }

  // Legacy API password phase.
  if (!state.host) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: connectStep(),
      state: { ...state, phase: 'connect' },
    };
  }
  const password = typeof answer.values.password === 'string' ? answer.values.password : '';
  return tryVerifyConnection(ctx, state, state.host, state.port, state.encryptionKey, password, dialer);
}
