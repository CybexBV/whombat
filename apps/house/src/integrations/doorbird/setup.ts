// Setup flow for DoorBird: single-step local HTTP (port 80) credential form verified against
// `/bha-api/info.cgi`. HTTPS is not offered because DoorBird stations use self-signed certificates;
// `https://` inputs are refused explicitly rather than failing silently as unreachable.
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
] as const;

interface DoorBirdSetupState {
  foundKey: string | null;
  foundName: string | null;
}

export interface SetupOptions {
  generateToken?: () => string;
}

export type ParsedAddressResult =
  | { ok: true; host: string }
  | { ok: false; reason: 'https_unsupported' | 'invalid' };

/**
 * Parses a typed local host or `http://` URL (port 80 only).
 * Explicitly rejects `https://` so self-signed TLS never degrades into a silent `not_reached` error.
 */
export function parseAddressInput(raw: string): ParsedAddressResult {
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
  // DoorBird's local HTTP LAN API is always on port 80; reject non-80 ports.
  if (parsed.port && parsed.port !== '80') return { ok: false, reason: 'invalid' };

  const host =
    parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;
  if (!host || host.length > 255) return { ok: false, reason: 'invalid' };

  return { ok: true, host };
}

function buildCredentialsStep(prefill: { host?: string; username?: string }): HouseSetupStep {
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
    case 'unconfirmed':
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

  if (from.found?.host) {
    const parsed = parseAddressInput(from.found.host);
    host = parsed.ok ? parsed.host : from.found.host;
  } else if (from.host) {
    const parsed = parseAddressInput(from.host);
    host = parsed.ok ? parsed.host : from.host.trim() || undefined;
  }

  const nextState: DoorBirdSetupState = {
    foundKey: from.found?.key ?? null,
    foundName: from.found?.name ?? null,
  };

  return {
    kind: 'step',
    step: buildCredentialsStep({ host }),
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

  const address = parseAddressInput(rawHost);
  if (!address.ok || !username || !password) {
    const errorCode: HouseSetupErrorCode =
      !address.ok && address.reason === 'https_unsupported' ? 'refused' : 'failed';
    return {
      kind: 'error',
      errorCode,
      detail: null,
      step: buildCredentialsStep({
        host: address.ok ? address.host : rawHost || undefined,
        username: username || undefined,
      }),
      state: prev,
    };
  }

  const target = {
    host: address.host,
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
