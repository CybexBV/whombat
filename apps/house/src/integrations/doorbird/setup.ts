// Setup flow for DoorBird: single-step credential form verified against `/bha-api/info.cgi`.
import { randomBytes } from 'node:crypto';
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupErrorCode, HouseSetupStep } from '@whombat/core';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { type DoorBirdErrorKind, extractDoorbellParams, fetchInfo, fetchSchedules } from './client.js';
import { deviceKeyFor } from './model.js';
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
] as const;

interface DoorBirdSetupState {
  scheme: 'http' | 'https';
  foundKey: string | null;
  foundName: string | null;
}

export interface SetupOptions {
  generateToken?: () => string;
}

interface ParsedAddress {
  scheme: 'http' | 'https';
  host: string;
  port: number;
  portExplicit: boolean;
}

/** Parses a typed host, host:port, or http(s):// URL into normalized components, or null if invalid. */
export function parseAddressInput(
  raw: string,
  fallbackScheme: 'http' | 'https' = 'http',
  explicitPort?: number | null,
): ParsedAddress | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  let scheme: 'http' | 'https' = fallbackScheme;
  let candidate = trimmed;
  let hasScheme = false;

  if (/^https?:\/\//i.test(candidate)) {
    hasScheme = true;
    scheme = candidate.toLowerCase().startsWith('https://') ? 'https' : 'http';
  } else if (candidate.includes('://')) {
    return null;
  } else {
    // Wrap bare IPv6 literals (two or more colons without brackets) before URL parsing.
    const colonCount = candidate.split(':').length - 1;
    const wrapped = colonCount >= 2 && !candidate.startsWith('[') ? `[${candidate}]` : candidate;
    candidate = `${scheme}://${wrapped}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password) return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
  if (parsed.search || parsed.hash) return null;
  if (!parsed.hostname) return null;

  const host =
    parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;
  if (!host || host.length > 255) return null;

  const defaultPort = scheme === 'https' ? 443 : 80;
  let port = defaultPort;
  let portExplicit = false;

  if (parsed.port) {
    port = Number(parsed.port);
    portExplicit = true;
  } else if (
    typeof explicitPort === 'number' &&
    Number.isInteger(explicitPort) &&
    explicitPort >= 1 &&
    explicitPort <= 65535
  ) {
    // When the person pasted an https:// address without changing the default port field (80), use 443.
    if (hasScheme && scheme === 'https' && explicitPort === 80) {
      port = 443;
    } else {
      port = explicitPort;
      portExplicit = true;
    }
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  return { scheme, host, port, portExplicit };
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
      scheme: obj.scheme === 'https' ? 'https' : 'http',
      foundKey: typeof obj.foundKey === 'string' ? obj.foundKey : null,
      foundName: typeof obj.foundName === 'string' ? obj.foundName : null,
    };
  }
  return { scheme: 'http', foundKey: null, foundName: null };
}

export async function beginDoorBirdSetup(
  _ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
): Promise<SetupResult<DoorBirdConfig>> {
  let host: string | undefined;
  let port = 80;
  let scheme: 'http' | 'https' = 'http';

  if (from.found) {
    if (from.found.host) {
      const parsed = parseAddressInput(from.found.host, 'http', from.found.port);
      if (parsed) {
        host = parsed.host;
        port = parsed.port;
        scheme = parsed.scheme;
      } else {
        host = from.found.host;
        port = from.found.port ?? 80;
      }
    } else if (from.found.port) {
      port = from.found.port;
    }
  } else if (from.host) {
    const parsed = parseAddressInput(from.host);
    if (parsed) {
      host = parsed.host;
      port = parsed.port;
      scheme = parsed.scheme;
    } else {
      host = from.host.trim() || undefined;
    }
  }

  const nextState: DoorBirdSetupState = {
    scheme,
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
  const address = validPort ? parseAddressInput(rawHost, prev.scheme, parsedPort) : null;

  if (!address || !username || !password) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: buildCredentialsStep({
        host: address?.host ?? (rawHost || undefined),
        username: username || undefined,
        port: address?.port ?? (validPort && parsedPort ? parsedPort : 80),
      }),
      state: prev,
    };
  }

  const target = {
    host: address.host,
    port: address.port,
    scheme: address.scheme,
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
      state: { ...prev, scheme: address.scheme },
    };
  }

  // Best-effort read of schedules to detect multi-button stations; single button stays the default.
  const schedulesRes = await fetchSchedules(ctx, target);
  const doorbellParams = schedulesRes.ok ? extractDoorbellParams(schedulesRes.value) : ['1'];

  const generateToken = options.generateToken ?? (() => randomBytes(16).toString('hex'));
  const config = DoorBirdConfigSchema.parse({
    host: address.host,
    port: address.port,
    scheme: address.scheme,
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
