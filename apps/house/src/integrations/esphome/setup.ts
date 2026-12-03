// ESPHome mDNS discovery (`_esphomelib._tcp`) and stepped setup (Noise encryption key,
// legacy API password fallback, or open unencrypted node).
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import { z } from 'zod';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { EsphomeSession } from './client.js';
import { normalizeMac } from './mapping.js';
import { isValidNoisePsk, isZeroNoisePsk, ZERO_NOISE_PSK } from './noise.js';
import { type EsphomeDialer, EsphomeError, nodeNetDialer } from './transport.js';

export const ESPHOME_DEFAULT_PORT = 6053;
export const ESPHOME_MDNS_SERVICE = '_esphomelib._tcp';
const MDNS_WAIT_MS = 2_500;
const SETUP_CONNECT_TIMEOUT_MS = 8_000;
const SETUP_REQUEST_TIMEOUT_MS = 6_000;

export const EsphomeConfig = z.object({
  host: z.string().min(1).max(255),
  port: z.literal(ESPHOME_DEFAULT_PORT).default(ESPHOME_DEFAULT_PORT),
  encryptionKey: z
    .string()
    .min(1)
    .max(128)
    .refine((k) => !isZeroNoisePsk(k), 'Encryption key must not be the all-zeros provisioning key')
    .nullable()
    .default(null),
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
  'esphome.connect.encryption_key',
  'esphome.connect.encryption_key_hint',
  'esphome.encryption_key',
  'esphome.encryption_key.key',
  'esphome.encryption_key.key_hint',
  'esphome.needs_own_key',
  'esphome.password',
  'esphome.password.password',
  'esphome.password.password_hint',
] as const;

interface SetupState {
  phase: 'connect' | 'encryption_key' | 'password';
  host: string | null;
  port: typeof ESPHOME_DEFAULT_PORT;
  foundKey: string | null;
  foundName: string | null;
  encryptionKey: string | null;
}

type MdnsNoiseHint = 'encrypted' | 'zero_psk';

const mDnsNoiseHints = new Map<string, MdnsNoiseHint>();
const MAX_HINTS = 256;

function rememberNoiseHint(key: string, hint: MdnsNoiseHint | null): void {
  if (hint === null) {
    mDnsNoiseHints.delete(key);
    return;
  }
  if (mDnsNoiseHints.size >= MAX_HINTS && !mDnsNoiseHints.has(key)) {
    const first = mDnsNoiseHints.keys().next().value;
    if (first !== undefined) mDnsNoiseHints.delete(first);
  }
  mDnsNoiseHints.set(key, hint);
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
    if (svc.port > 0 && svc.port !== ESPHOME_DEFAULT_PORT) continue;
    const rawMac = readTxt(svc.txt, 'mac');
    const normMac = normalizeMac(rawMac);
    const instanceName = cleanInstanceName(svc.name);
    const host = pickPreferredAddress(svc.addresses, svc.host);
    const port = ESPHOME_DEFAULT_PORT;
    const key = normMac || instanceName.toLowerCase() || (host ? host.toLowerCase() : '');
    if (!key) continue;

    const friendly = readTxt(svc.txt, 'friendly_name');
    const board = readTxt(svc.txt, 'board');
    const project = readTxt(svc.txt, 'project_name');
    const platform = readTxt(svc.txt, 'platform');
    const provisioning = readTxt(svc.txt, 'api_provisioning').toLowerCase();
    const encrypted = readTxt(svc.txt, 'api_encryption').length > 0;
    const noiseHint: MdnsNoiseHint | null =
      provisioning === 'zero-psk' ? 'zero_psk' : encrypted ? 'encrypted' : null;

    rememberNoiseHint(key, noiseHint);
    if (host) rememberNoiseHint(`${host}:${port}`, noiseHint);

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
  defaultPort: number = ESPHOME_DEFAULT_PORT,
): { host: string; port: typeof ESPHOME_DEFAULT_PORT } | null {
  if (defaultPort !== ESPHOME_DEFAULT_PORT) return null;
  const trimmed = rawHost.trim();
  if (!trimmed) return null;
  // Bracketed IPv6 with optional `:6053`: `[2001:db8::1]:6053`
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(trimmed);
  if (bracketed) {
    const h = bracketed[1]?.trim() ?? '';
    const p = bracketed[2] ? Number(bracketed[2]) : ESPHOME_DEFAULT_PORT;
    if (!h || p !== ESPHOME_DEFAULT_PORT) return null;
    return { host: h, port: ESPHOME_DEFAULT_PORT };
  }
  // Hostname or IPv4 with optional `:6053` (ignore bare IPv6 with multiple colons).
  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    const h = trimmed.slice(0, firstColon).trim();
    const p = Number(trimmed.slice(firstColon + 1));
    if (!h || p !== ESPHOME_DEFAULT_PORT) return null;
    return { host: h, port: ESPHOME_DEFAULT_PORT };
  }
  return { host: trimmed, port: ESPHOME_DEFAULT_PORT };
}

function connectStep(host?: string | null): HouseSetupStep {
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
        key: 'encryptionKey',
        kind: 'secret',
        labelKey: 'esphome.connect.encryption_key',
        hintKey: 'esphome.connect.encryption_key_hint',
        optional: true,
      },
    ],
  };
}

function encryptionKeyStep(
  hintKey: 'esphome.encryption_key.key_hint' | 'esphome.needs_own_key' = 'esphome.encryption_key.key_hint',
): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'esphome.encryption_key',
    fields: [
      {
        key: 'encryptionKey',
        kind: 'secret',
        labelKey: 'esphome.encryption_key.key',
        hintKey,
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
  encryptionKey: string | null,
  password: string | null,
  dialer: EsphomeDialer,
  options: { isZeroPskProbe?: boolean; fallbackToPlaintext?: boolean } = {},
): Promise<SetupResult<EsphomeConfig>> {
  const port = ESPHOME_DEFAULT_PORT;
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

  // Never finish setup on the all-zeros provisioning key if a person enters it directly.
  if (!options.isZeroPskProbe && encryptionKey !== null && isZeroNoisePsk(encryptionKey)) {
    const nextState: SetupState = { ...state, phase: 'encryption_key', host, port, encryptionKey: null };
    return {
      kind: 'error',
      errorCode: 'wrong_code',
      detail: null,
      step: encryptionKeyStep('esphome.needs_own_key'),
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

    // Never save a connection on the all-zeros provisioning key or an unprovisioned device:
    // ask the person to give the device its own key in ESPHome or Home Assistant and enter it here.
    if (options.isZeroPskProbe || info.apiEncryptionProvisionable) {
      const nextState: SetupState = { ...state, phase: 'encryption_key', host, port, encryptionKey: null };
      return {
        kind: 'step',
        step: encryptionKeyStep('esphome.needs_own_key'),
        state: nextState,
      };
    }

    // Older firmware (API < 1.14) can return DeviceInfo before auth with `uses_password = true`.
    if (info.usesPassword && password === null) {
      const nextState: SetupState = { ...state, phase: 'password', host, port, encryptionKey };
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

    // When probing zero-key Noise before asking for a key: a MAC failure means the node expects a real key,
    // while a plaintext reply lets a stale mDNS hint fall back to plaintext.
    if (options.isZeroPskProbe) {
      if (esphomeErr.code === 'wrong_key') {
        const nextState: SetupState = { ...state, phase: 'encryption_key', host, port, encryptionKey: null };
        return { kind: 'step', step: encryptionKeyStep(), state: nextState };
      }
      if (options.fallbackToPlaintext && esphomeErr.code === 'protocol_error') {
        return tryVerifyConnection(ctx, state, host, null, null, dialer);
      }
    }

    // Plaintext probe hit a Noise-only node (explicit `0x01` reply or immediate close):
    // try the well-known all-zeros Noise PSK first before asking the person for an encryption key.
    if (
      encryptionKey === null &&
      password === null &&
      (esphomeErr.code === 'encryption_required' || esphomeErr.code === 'closed')
    ) {
      return tryVerifyConnection(ctx, state, host, ZERO_NOISE_PSK, null, dialer, {
        isZeroPskProbe: true,
      });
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

    if (esphomeErr.code === 'refused') {
      const retryStep =
        state.phase === 'encryption_key'
          ? encryptionKeyStep()
          : state.phase === 'password'
            ? passwordStep()
            : connectStep(host);
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: esphomeErr.detail ?? esphomeErr.message.slice(0, 300),
        step: retryStep,
        state: { ...state, host, port },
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

    if (esphomeErr.code === 'timeout') {
      const retryStep =
        state.phase === 'encryption_key'
          ? encryptionKeyStep()
          : state.phase === 'password'
            ? passwordStep()
            : connectStep(host);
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
        step: connectStep(host),
        state: { ...state, phase: 'connect', host, port, encryptionKey: null },
      };
    }

    const retryStep =
      state.phase === 'encryption_key'
        ? encryptionKeyStep()
        : state.phase === 'password'
          ? passwordStep()
          : connectStep(host);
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
      port: ESPHOME_DEFAULT_PORT,
      foundKey: from.found?.key ?? null,
      foundName: from.found?.name ?? null,
      encryptionKey: null,
    };
    return { kind: 'step', step: connectStep(null), state };
  }

  const parsed = parseHostPort(rawHost, defaultPort);
  if (!parsed) {
    const state: SetupState = {
      phase: 'connect',
      host: null,
      port: ESPHOME_DEFAULT_PORT,
      foundKey: from.found?.key ?? null,
      foundName: from.found?.name ?? null,
      encryptionKey: null,
    };
    return {
      kind: 'error',
      errorCode: 'not_found',
      detail: null,
      step: connectStep(rawHost),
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

  // When mDNS advertised Noise (`api_provisioning=zero-psk` or `api_encryption`), try zero-key Noise first:
  // unprovisioned nodes complete without a prompt, while keyed nodes reject with a MAC failure and prompt for the key.
  const noiseHint =
    (from.found?.key ? mDnsNoiseHints.get(from.found.key) : undefined) ??
    mDnsNoiseHints.get(`${parsed.host}:${parsed.port}`);
  if (noiseHint) {
    return tryVerifyConnection(ctx, state, parsed.host, ZERO_NOISE_PSK, null, dialer, {
      isZeroPskProbe: true,
      fallbackToPlaintext: true,
    });
  }

  return tryVerifyConnection(ctx, state, parsed.host, null, null, dialer);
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
    const parsed = parseHostPort(rawHost, ESPHOME_DEFAULT_PORT);
    if (!parsed) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: null,
        step: connectStep(rawHost),
        state,
      };
    }
    const rawKey = typeof answer.values.encryptionKey === 'string' ? answer.values.encryptionKey.trim() : '';
    const key = rawKey.length > 0 ? rawKey : null;
    const nextState: SetupState = { ...state, host: parsed.host, port: parsed.port };
    if (key === null && mDnsNoiseHints.get(`${parsed.host}:${parsed.port}`)) {
      return tryVerifyConnection(ctx, nextState, parsed.host, ZERO_NOISE_PSK, null, dialer, {
        isZeroPskProbe: true,
        fallbackToPlaintext: true,
      });
    }
    return tryVerifyConnection(ctx, nextState, parsed.host, key, null, dialer);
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
    return tryVerifyConnection(ctx, state, state.host, key, null, dialer);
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
  return tryVerifyConnection(ctx, state, state.host, state.encryptionKey, password, dialer);
}
