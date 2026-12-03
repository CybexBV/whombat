// Setup flow for DoorBird: single-step local HTTP credential form verified against `/bha-api/info.cgi`.
// HTTPS is not offered because DoorBird stations use self-signed certificates; `https://` inputs are
// refused explicitly rather than failing silently as unreachable.
import { randomBytes } from 'node:crypto';
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupErrorCode, HouseSetupStep } from '@whombat/core';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { type DoorBirdErrorKind, extractDoorbellParams, fetchInfo, fetchSchedules } from './client.js';
import { DOORBIRD_CAP_NAME_KEYS, deviceKeyFor } from './model.js';
import { type DoorBirdConfig, DoorBirdConfigSchema } from './types.js';

export const DOORBIRD_TEXT_KEYS = [
  'doorbird.credentials',
  'doorbird.host',
  'doorbird.host_hint',
  'doorbird.username',
  'doorbird.username_hint',
  'doorbird.password',
  'doorbird.password_hint',
  'doorbird.port',
  'doorbird.port_hint',
  DOORBIRD_CAP_NAME_KEYS.doorbell,
  DOORBIRD_CAP_NAME_KEYS.motion,
  DOORBIRD_CAP_NAME_KEYS.camera,
  DOORBIRD_CAP_NAME_KEYS.doorRelay,
  DOORBIRD_CAP_NAME_KEYS.irLight,
] as const;

interface DoorBirdSetupState {
  foundKey: string | null;
  foundName: string | null;
}

export interface SetupOptions {
  generateToken?: () => string;
}

export type ParsedAddressResult =
  | { ok: true; host: string; port: number }
  | { ok: false; reason: 'https_unsupported' | 'invalid' };

/**
 * Parses a typed host, host:port, or http:// URL into normalized components.
 * Explicitly rejects `https://` so self-signed TLS never degrades into a silent `not_reached` error.
 */
export function parseAddressInput(raw: string, explicitPort?: number | null): ParsedAddressResult {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return { ok: false, reason: 'invalid' };

  if (/^https:\/\//i.test(trimmed)) {
    return { ok: false, reason: 'https_unsupported' };
  }

  let candidate = trimmed;
  if (!/^http:\/\//i.test(candidate)) {
    if (candidate.includes('://')) return { ok: false, reason: 'invalid' };
    // Wrap bare IPv6 literals (two or more colons without brackets) before URL parsing.
    const colonCount = candidate.split(':').length - 1;
    const wrapped = colonCount >= 2 && !candidate.startsWith('[') ? `[${candidate}]` : candidate;
    candidate = `http://${wrapped}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: 'invalid' };
  }

  if (parsed.username || parsed.password) return { ok: false, reason: 'invalid' };
  if (parsed.pathname !== '/' && parsed.pathname !== '') return { ok: false, reason: 'invalid' };
  if (parsed.search || parsed.hash) return { ok: false, reason: 'invalid' };
  if (!parsed.hostname) return { ok: false, reason: 'invalid' };

  const host =
    parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;
  if (!host || host.length > 255) return { ok: false, reason: 'invalid' };

  let port = 80;
  if (parsed.port) {
    port = Number(parsed.port);
  } else if (
    typeof explicitPort === 'number' &&
    Number.isInteger(explicitPort) &&
    explicitPort >= 1 &&
    explicitPort <= 65535
  ) {
    port = explicitPort;
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, reason: 'invalid' };
  }

  return { ok: true, host, port };
}

function buildCredentialsStep(prefill: { host?: string; username?: string; port?: number }): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'doorbird.credentials',
    fields: [
      {
        key: 'host',
        kind: 'host',
        labelKey: 'doorbird.host',
        hintKey: 'doorbird.host_hint',
        optional: false,
        ...(prefill.host ? { value: prefill.host } : {}),
      },
      {
        key: 'username',
        kind: 'text',
        labelKey: 'doorbird.username',
        hintKey: 'doorbird.username_hint',
        optional: false,
        ...(prefill.username ? { value: prefill.username } : {}),
      },
      {
        key: 'password',
        kind: 'secret',
        labelKey: 'doorbird.password',
        hintKey: 'doorbird.password_hint',
        optional: false,
      },
      {
        key: 'port',
        kind: 'number',
        labelKey: 'doorbird.port',
        hintKey: 'doorbird.port_hint',
        optional: true,
        value: prefill.port ?? 80,
      },
    ],
  };
}

function mapSetupError(kind: DoorBirdErrorKind): HouseSetupErrorCode {
  switch (kind) {
    case 'unauthorized':
    case 'not_allowed':
    case 'refused':
      return 'refused';
    case 'not_found':
      return 'not_found';
    case 'timed_out':
      return 'timed_out';
    case 'unreachable':
      return 'not_reached';
    case 'busy':
    case 'bad_response':
      return 'failed';
  }
}

function readState(state: unknown): DoorBirdSetupState {
  if (state && typeof state === 'object') {
    const obj = state as Record<string, unknown>;
    return {
      foundKey: typeof obj.foundKey === 'string' ? obj.foundKey : null,
      foundName: typeof obj.foundName === 'string' ? obj.foundName : null,
    };
  }
  return { foundKey: null, foundName: null };
}

export async function beginDoorBirdSetup(
  _ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
): Promise<SetupResult<DoorBirdConfig>> {
  let host: string | undefined;
  let port = 80;

  if (from.found) {
    if (from.found.host) {
      const parsed = parseAddressInput(from.found.host, from.found.port);
      if (parsed.ok) {
        host = parsed.host;
        port = parsed.port;
      } else {
        host = from.found.host;
        port = from.found.port ?? 80;
      }
    } else if (from.found.port) {
      port = from.found.port;
    }
  } else if (from.host) {
    const parsed = parseAddressInput(from.host);
    if (parsed.ok) {
      host = parsed.host;
      port = parsed.port;
    } else {
      host = from.host.trim() || undefined;
    }
  }

  const nextState: DoorBirdSetupState = {
    foundKey: from.found?.key ?? null,
    foundName: from.found?.name ?? null,
  };

  return {
    kind: 'step',
    step: buildCredentialsStep({ host, port }),
    state: nextState,
  };
}

export async function continueDoorBirdSetup(
  ctx: IntegrationContext,
  state: unknown,
  answer: HouseSetupAnswer,
  options: SetupOptions = {},
): Promise<SetupResult<DoorBirdConfig>> {
  const prev = readState(state);

  if (answer.kind !== 'form') {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: buildCredentialsStep({}),
      state: prev,
    };
  }

  const rawHost = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
  const username = typeof answer.values.username === 'string' ? answer.values.username.trim() : '';
  const password = typeof answer.values.password === 'string' ? answer.values.password : '';
  const rawPort = answer.values.port;
  const parsedPort =
    typeof rawPort === 'number'
      ? rawPort
      : typeof rawPort === 'string' && rawPort.trim()
        ? Number(rawPort.trim())
        : null;

  const validPort =
    parsedPort === null || (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535);
  const address = validPort ? parseAddressInput(rawHost, parsedPort) : null;

  if (!address?.ok || !username || !password) {
    const errorCode: HouseSetupErrorCode =
      address && !address.ok && address.reason === 'https_unsupported' ? 'refused' : 'failed';
    return {
      kind: 'error',
      errorCode,
      detail: null,
      step: buildCredentialsStep({
        host: address?.ok ? address.host : rawHost || undefined,
        username: username || undefined,
        port: address?.ok ? address.port : validPort && parsedPort ? parsedPort : 80,
      }),
      state: prev,
    };
  }

  const target = {
    host: address.host,
    port: address.port,
    username,
    password,
  };

  const infoRes = await fetchInfo(ctx, target);
  if (!infoRes.ok) {
    return {
      kind: 'error',
      errorCode: mapSetupError(infoRes.kind),
      detail: infoRes.detail,
      step: buildCredentialsStep({
        host: address.host,
        username,
        port: address.port,
      }),
      state: prev,
    };
  }

  // Best-effort read of schedules to detect multi-button stations (204 means empty -> ['1']).
  const schedulesRes = await fetchSchedules(ctx, target);
  const doorbellParams = schedulesRes.ok ? extractDoorbellParams(schedulesRes.value) : ['1'];

  const generateToken = options.generateToken ?? (() => randomBytes(16).toString('hex'));
  const config = DoorBirdConfigSchema.parse({
    host: address.host,
    port: address.port,
    username,
    password,
    mac: infoRes.value.mac,
    deviceType: infoRes.value.deviceType,
    firmware: infoRes.value.firmware,
    relays: infoRes.value.relays,
    doorbellParams,
    callbackToken: generateToken(),
  });

  const uniqueKey = deviceKeyFor(config);
  const title = (infoRes.value.deviceType ?? prev.foundName ?? `DoorBird (${address.host})`).slice(0, 120);

  return {
    kind: 'done',
    config,
    title,
    uniqueKey,
  };
}
