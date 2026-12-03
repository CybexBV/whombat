// Setup flow and sealed configuration schema for HomeWizard Energy (API v2 preferred, v1 fallback).
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import { z } from 'zod';
import type { IntegrationContext, SetupResult } from '../integration.js';
import {
  DEFAULT_V1_PORT,
  DEFAULT_V2_PORT,
  HomeWizardApiError,
  HomeWizardBadResponseError,
  parseHostInput,
  v1GetData,
  v1GetInfo,
  v2CreateUser,
  v2DeleteUser,
  v2GetInfo,
  v2ListUsers,
} from './client.js';
import {
  defaultProductName,
  isKwhMeterProduct,
  isPlugInBatteryProduct,
  isUnsupportedProduct,
  parseV2ApiSemver,
} from './protocol.js';
import { certIdMatchesDevice, expectedDeviceCertId, isTlsVerificationError, normalizeSerial } from './tls.js';
import { HomeWizardNetworkError, HomeWizardTimeoutError, type HomeWizardTransport } from './transport.js';

export const V2_PAIR_WINDOW_SECONDS = 30;
export const V2_PAIR_POLL_INTERVAL_MS = 1_500;

export const HOMEWIZARD_TEXT_KEYS = [
  'homewizard.enter_host',
  'homewizard.enable_local_api',
  'homewizard.host_label',
  'homewizard.host_hint',
  'homewizard.press_button',
  'homewizard.press_button_kwh',
] as const;

export const HomeWizardV1ConfigSchema = z.object({
  apiVersion: z.literal('v1'),
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(DEFAULT_V1_PORT),
  serial: z.string().regex(/^[0-9a-f]{12}$/),
  productType: z.string().min(1).max(64),
  productName: z.string().min(1).max(120),
  firmwareVersion: z.string().min(1).max(64),
});
export type HomeWizardV1Config = z.infer<typeof HomeWizardV1ConfigSchema>;

export const HomeWizardV2ConfigSchema = z.object({
  apiVersion: z.literal('v2'),
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(DEFAULT_V2_PORT),
  serial: z.string().regex(/^[0-9a-f]{12}$/),
  productType: z.string().min(1).max(64),
  productName: z.string().min(1).max(120),
  firmwareVersion: z.string().min(1).max(64),
  apiSemver: z.string().min(1).max(32),
  certId: z.string().min(1).max(120),
  userName: z.string().min(1).max(64),
  token: z.string().min(1).max(128),
  setupId: z.string().min(1).max(64).optional(),
});
export type HomeWizardV2Config = z.infer<typeof HomeWizardV2ConfigSchema>;

export const HomeWizardConfigSchema = z.discriminatedUnion('apiVersion', [
  HomeWizardV1ConfigSchema,
  HomeWizardV2ConfigSchema,
]);
export type HomeWizardConfig = z.infer<typeof HomeWizardConfigSchema>;

export interface PreviousV2User {
  userName: string;
  token: string;
  certId?: string | null;
}

export type PreviousUserLookup = (target: { host: string; serial: string | null }) => PreviousV2User | null;

export interface HomeWizardSetupDeps {
  transport: HomeWizardTransport;
  /** Stable identifier for this Whombat box (when supplied by the host), used to form one user name per box. */
  boxId?: string | null;
  /** Optional fallback setup id stored in config when the host supplies no boxId. */
  setupId?: string | null;
  /** Looks up an earlier v2 pairing for the same device so re-pairing deletes the old user slot first. */
  previousUser?: PreviousUserLookup;
}

const SetupStateSchema = z.discriminatedUnion('stage', [
  z.object({ stage: z.literal('host') }),
  z.object({
    stage: z.literal('v1_retry'),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535),
  }),
  z.object({
    stage: z.literal('v2_pair'),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535),
    expectedCertId: z.string().nullable(),
    userName: z.string().min(1),
    setupId: z.string().nullable(),
    modelHint: z.string().nullable(),
    previousUserName: z.string().nullable(),
  }),
]);
type SetupState = z.infer<typeof SetupStateSchema>;

function sanitizeUserSuffix(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

/**
 * Derives one stable HomeWizard v2 local user name (`local/...`, max 40 chars after `local/`) for this box:
 * uses the host's `boxId` if present, otherwise an instance `setupId`, otherwise `local/whombat`.
 * Re-pairing with the same name reuses the device's existing slot instead of leaking user slots.
 */
export function resolveLocalUserName(
  ctx: IntegrationContext,
  opts: { boxId?: string | null; setupId?: string | null },
): { userName: string; setupId: string | null } {
  const ctxBoxId = (ctx as { boxId?: unknown }).boxId;
  const rawBoxId = opts.boxId ?? (typeof ctxBoxId === 'string' ? ctxBoxId : null);
  if (rawBoxId) {
    const suffix = sanitizeUserSuffix(rawBoxId);
    if (suffix) return { userName: `local/whombat-${suffix}`, setupId: opts.setupId ?? null };
  }
  if (opts.setupId) {
    const suffix = sanitizeUserSuffix(opts.setupId);
    if (suffix) return { userName: `local/whombat-${suffix}`, setupId: opts.setupId };
  }
  return { userName: 'local/whombat', setupId: null };
}

function hostFormStep(prefill?: string): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'homewizard.enter_host',
    fields: [
      {
        key: 'host',
        kind: 'host',
        labelKey: 'homewizard.host_label',
        hintKey: 'homewizard.host_hint',
        optional: false,
        ...(prefill ? { value: prefill } : {}),
      },
    ],
  };
}

function enableLocalApiStep(host: string): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'homewizard.enable_local_api',
    fields: [
      {
        key: 'host',
        kind: 'host',
        labelKey: 'homewizard.host_label',
        optional: false,
        value: host,
      },
    ],
  };
}

function pressButtonStep(modelHint: string | null): HouseSetupStep {
  return {
    kind: 'press_button',
    stepKey:
      modelHint && isKwhMeterProduct(modelHint) ? 'homewizard.press_button_kwh' : 'homewizard.press_button',
    seconds: V2_PAIR_WINDOW_SECONDS,
  };
}

type ProbeMode = 'v2_only' | 'v1_only' | 'prefer_v2';

function errorDetail(err: unknown): string | null {
  if (err instanceof HomeWizardApiError) return err.detail;
  if (err instanceof Error && err.message.trim()) return err.message.trim().slice(0, 300);
  return null;
}

function waitInterval(ctx: IntegrationContext, ms: number): Promise<boolean> {
  if (ctx.signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      ctx.signal.removeEventListener('abort', onAbort);
      timer.cancel();
      resolve(ok);
    };
    const onAbort = () => finish(false);
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    const timer = ctx.setTimeout(() => finish(true), ms);
  });
}

/** Best-effort deletion of a previous local user before creating a replacement token on re-pairing. */
async function tryDeletePreviousUserBeforePair(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  opts: { host: string; port: number; expectedCertId: string | null; prev: PreviousV2User },
): Promise<void> {
  try {
    await v2DeleteUser(
      ctx,
      transport,
      {
        host: opts.host,
        port: opts.port,
        certId: opts.prev.certId ?? opts.expectedCertId,
        token: opts.prev.token,
      },
      opts.prev.userName,
    );
  } catch (err) {
    // Old token may already be revoked or unreachable on v1; ignore so pairing continues cleanly.
    if (isTlsVerificationError(err)) throw err;
  }
}

/** If re-pairing replaced an older distinct user name whose old token was dead, clean it up with the new token. */
async function tryCleanStalePreviousUser(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  opts: {
    host: string;
    port: number;
    certId: string;
    token: string;
    currentUserName: string;
    previousUserName: string | null;
  },
): Promise<void> {
  if (!opts.previousUserName || opts.previousUserName === opts.currentUserName) return;
  const target = { host: opts.host, port: opts.port, certId: opts.certId, token: opts.token };
  try {
    const users = await v2ListUsers(ctx, transport, target);
    const stale = users.find((u) => u.name === opts.previousUserName && u.current !== true);
    if (stale) {
      await v2DeleteUser(ctx, transport, target, stale.name);
    }
  } catch {
    // Best-effort cleanup: never fail pairing if user listing or deletion is unsupported.
  }
}

async function finishV2Setup(
  ctx: IntegrationContext,
  deps: HomeWizardSetupDeps,
  opts: {
    host: string;
    port: number;
    expectedCertId: string | null;
    peerCertId: string | null;
    userName: string;
    setupId: string | null;
    previousUserName: string | null;
    token: string;
  },
): Promise<SetupResult<HomeWizardConfig>> {
  const pinCertId = opts.expectedCertId ?? opts.peerCertId;
  let infoResult: Awaited<ReturnType<typeof v2GetInfo>>;
  try {
    infoResult = await v2GetInfo(ctx, deps.transport, {
      host: opts.host,
      port: opts.port,
      certId: pinCertId,
      token: opts.token,
    });
  } catch (err) {
    if (isTlsVerificationError(err)) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: errorDetail(err),
        step: hostFormStep(opts.host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }
    if (err instanceof HomeWizardTimeoutError) {
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: null,
        step: hostFormStep(opts.host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }
    if (err instanceof HomeWizardApiError) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: err.detail,
        step: hostFormStep(opts.host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }
    if (err instanceof HomeWizardBadResponseError) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: errorDetail(err),
        step: hostFormStep(opts.host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: null,
      step: hostFormStep(opts.host),
      state: { stage: 'host' } satisfies SetupState,
    };
  }

  const { info } = infoResult;
  if (isUnsupportedProduct(info.product_type)) {
    return {
      kind: 'error',
      errorCode: 'unsupported_model',
      detail: info.product_type,
      step: null,
      state: null,
    };
  }

  const serial = normalizeSerial(info.serial);
  const semver = parseV2ApiSemver(info.api_version);
  if (!serial || !semver || semver.major < 2) {
    return {
      kind: 'error',
      errorCode: 'not_found',
      detail: `Unsupported API version: ${info.api_version}`,
      step: hostFormStep(opts.host),
      state: { stage: 'host' } satisfies SetupState,
    };
  }

  const verifiedCertId =
    pinCertId ?? infoResult.peerCertId ?? expectedDeviceCertId(info.product_type, serial);
  if (!verifiedCertId || !certIdMatchesDevice(verifiedCertId, info.product_type, serial)) {
    return {
      kind: 'error',
      errorCode: 'refused',
      detail: 'Certificate identity does not match device',
      step: hostFormStep(opts.host),
      state: { stage: 'host' } satisfies SetupState,
    };
  }

  const normCertId = verifiedCertId.toLowerCase();
  const prevUserName =
    opts.previousUserName ?? deps.previousUser?.({ host: opts.host, serial })?.userName ?? null;
  await tryCleanStalePreviousUser(ctx, deps.transport, {
    host: opts.host,
    port: opts.port,
    certId: normCertId,
    token: opts.token,
    currentUserName: opts.userName,
    previousUserName: prevUserName,
  });

  const config: HomeWizardV2Config = {
    apiVersion: 'v2',
    host: opts.host,
    port: opts.port,
    serial,
    productType: info.product_type,
    productName: info.product_name,
    firmwareVersion: info.firmware_version,
    apiSemver: info.api_version,
    certId: normCertId,
    userName: opts.userName,
    token: opts.token,
    ...(opts.setupId ? { setupId: opts.setupId } : {}),
  };

  return {
    kind: 'done',
    config,
    title: defaultProductName(info.product_type, info.product_name),
    uniqueKey: serial,
  };
}

async function probeV1(
  ctx: IntegrationContext,
  host: string,
  port: number,
): Promise<SetupResult<HomeWizardConfig>> {
  let info: Awaited<ReturnType<typeof v1GetInfo>>;
  try {
    info = await v1GetInfo(ctx, host, port);
  } catch (err) {
    if (err instanceof HomeWizardTimeoutError) {
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: null,
        step: hostFormStep(host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }
    if (err instanceof HomeWizardApiError && err.isApiDisabled) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: err.detail,
        step: enableLocalApiStep(host),
        state: { stage: 'v1_retry', host, port } satisfies SetupState,
      };
    }
    if (err instanceof HomeWizardBadResponseError || err instanceof HomeWizardApiError) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: errorDetail(err),
        step: hostFormStep(host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: null,
      step: hostFormStep(host),
      state: { stage: 'host' } satisfies SetupState,
    };
  }

  if (isUnsupportedProduct(info.product_type)) {
    return {
      kind: 'error',
      errorCode: 'unsupported_model',
      detail: info.product_type,
      step: null,
      state: null,
    };
  }

  const serial = normalizeSerial(info.serial);
  if (!serial) {
    return {
      kind: 'error',
      errorCode: 'not_found',
      detail: 'Invalid device serial',
      step: hostFormStep(host),
      state: { stage: 'host' } satisfies SetupState,
    };
  }

  // Verify that the Local API switch is actually turned on in the HomeWizard app.
  try {
    await v1GetData(ctx, host, port);
  } catch (err) {
    if (err instanceof HomeWizardApiError && err.isApiDisabled) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: err.detail,
        step: enableLocalApiStep(host),
        state: { stage: 'v1_retry', host, port } satisfies SetupState,
      };
    }
    if (err instanceof HomeWizardTimeoutError) {
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: null,
        step: hostFormStep(host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }
    if (err instanceof HomeWizardBadResponseError) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: errorDetail(err),
        step: hostFormStep(host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }
    if (err instanceof HomeWizardApiError) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: err.detail,
        step: hostFormStep(host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: null,
      step: hostFormStep(host),
      state: { stage: 'host' } satisfies SetupState,
    };
  }

  const config: HomeWizardV1Config = {
    apiVersion: 'v1',
    host,
    port,
    serial,
    productType: info.product_type,
    productName: info.product_name,
    firmwareVersion: info.firmware_version,
  };

  return {
    kind: 'done',
    config,
    title: defaultProductName(info.product_type, info.product_name),
    uniqueKey: serial,
  };
}

async function probeHost(
  ctx: IntegrationContext,
  deps: HomeWizardSetupDeps,
  opts: {
    host: string;
    v2Port: number;
    v1Port: number;
    mode: ProbeMode;
    expectedCertId: string | null;
    serialHint: string | null;
    modelHint: string | null;
  },
): Promise<SetupResult<HomeWizardConfig>> {
  if (opts.mode === 'v1_only') {
    return probeV1(ctx, opts.host, opts.v1Port);
  }

  const { userName, setupId } = resolveLocalUserName(ctx, {
    boxId: deps.boxId,
    setupId: deps.setupId,
  });

  const prev = deps.previousUser?.({ host: opts.host, serial: opts.serialHint }) ?? null;

  try {
    if (prev) {
      await tryDeletePreviousUserBeforePair(ctx, deps.transport, {
        host: opts.host,
        port: opts.v2Port,
        expectedCertId: opts.expectedCertId,
        prev,
      });
    }

    const created = await v2CreateUser(ctx, deps.transport, {
      host: opts.host,
      port: opts.v2Port,
      certId: opts.expectedCertId,
      userName,
    });
    return finishV2Setup(ctx, deps, {
      host: opts.host,
      port: opts.v2Port,
      expectedCertId: opts.expectedCertId,
      peerCertId: created.peerCertId,
      userName: created.user.name,
      setupId,
      previousUserName: prev?.userName ?? null,
      token: created.user.token,
    });
  } catch (err) {
    // Never downgrade an untrusted or mismatched TLS certificate to unencrypted HTTP v1.
    if (isTlsVerificationError(err)) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: errorDetail(err),
        step: hostFormStep(opts.host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }

    if (err instanceof HomeWizardApiError) {
      if (err.isButtonNotPressed) {
        const nextState: SetupState = {
          stage: 'v2_pair',
          host: opts.host,
          port: opts.v2Port,
          expectedCertId: opts.expectedCertId,
          userName,
          setupId,
          modelHint: opts.modelHint,
          previousUserName: prev?.userName ?? null,
        };
        return {
          kind: 'step',
          step: pressButtonStep(opts.modelHint),
          state: nextState,
        };
      }
      if (err.isNoStorage) {
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: err.detail,
          step: null,
          state: null,
        };
      }
      if (err.isNotSupported && opts.mode === 'prefer_v2') {
        return probeV1(ctx, opts.host, opts.v1Port);
      }
      return {
        kind: 'error',
        errorCode: err.isNotSupported ? 'not_found' : 'refused',
        detail: err.detail,
        step: hostFormStep(opts.host),
        state: { stage: 'host' } satisfies SetupState,
      };
    }

    if (
      opts.mode === 'prefer_v2' &&
      (err instanceof HomeWizardNetworkError ||
        err instanceof HomeWizardTimeoutError ||
        err instanceof HomeWizardBadResponseError)
    ) {
      return probeV1(ctx, opts.host, opts.v1Port);
    }

    return {
      kind: 'error',
      errorCode: err instanceof HomeWizardTimeoutError ? 'timed_out' : 'not_reached',
      detail: null,
      step: hostFormStep(opts.host),
      state: { stage: 'host' } satisfies SetupState,
    };
  }
}

export async function beginHomeWizardSetup(
  ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
  deps: HomeWizardSetupDeps,
): Promise<SetupResult<HomeWizardConfig>> {
  if (from.found?.model && isUnsupportedProduct(from.found.model)) {
    return {
      kind: 'error',
      errorCode: 'unsupported_model',
      detail: from.found.model,
      step: null,
      state: null,
    };
  }

  const rawHost = from.host?.trim() || from.found?.host?.trim() || '';
  if (!rawHost) {
    return {
      kind: 'step',
      step: hostFormStep(),
      state: { stage: 'host' } satisfies SetupState,
    };
  }

  const parsed = parseHostInput(rawHost);
  if (!parsed) {
    return {
      kind: 'error',
      errorCode: 'not_found',
      detail: null,
      step: hostFormStep(rawHost),
      state: { stage: 'host' } satisfies SetupState,
    };
  }

  const serialHint = from.found?.key ? normalizeSerial(from.found.key) : null;
  const expectedCertId =
    from.found?.model && serialHint ? expectedDeviceCertId(from.found.model, serialHint) : null;
  const foundPort = from.found?.port ?? null;

  let mode: ProbeMode = 'prefer_v2';
  if (parsed.scheme === 'https' || (from.found?.model && isPlugInBatteryProduct(from.found.model))) {
    mode = 'v2_only';
  } else if (parsed.scheme === 'http') {
    mode = 'v1_only';
  } else if (!from.host && foundPort === DEFAULT_V2_PORT) {
    mode = 'v2_only';
  } else if (!from.host && foundPort === DEFAULT_V1_PORT) {
    mode = 'v1_only';
  }

  const v2Port = parsed.port ?? (foundPort && foundPort !== DEFAULT_V1_PORT ? foundPort : DEFAULT_V2_PORT);
  const v1Port = parsed.port ?? (foundPort && foundPort !== DEFAULT_V2_PORT ? foundPort : DEFAULT_V1_PORT);

  return probeHost(ctx, deps, {
    host: parsed.host,
    v2Port,
    v1Port,
    mode,
    expectedCertId,
    serialHint,
    modelHint: from.found?.model ?? null,
  });
}

export async function continueHomeWizardSetup(
  ctx: IntegrationContext,
  rawState: unknown,
  answer: HouseSetupAnswer,
  deps: HomeWizardSetupDeps,
): Promise<SetupResult<HomeWizardConfig>> {
  const stateParsed = SetupStateSchema.safeParse(rawState);
  if (!stateParsed.success) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: hostFormStep(),
      state: { stage: 'host' } satisfies SetupState,
    };
  }
  const state = stateParsed.data;

  if (state.stage === 'host') {
    if (answer.kind !== 'form') {
      return { kind: 'step', step: hostFormStep(), state };
    }
    const rawHost = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    return beginHomeWizardSetup(ctx, { found: null, host: rawHost }, deps);
  }

  if (state.stage === 'v1_retry') {
    if (answer.kind !== 'form') {
      return { kind: 'step', step: enableLocalApiStep(state.host), state };
    }
    const typed = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    if (typed && typed !== state.host) {
      return beginHomeWizardSetup(ctx, { found: null, host: typed }, deps);
    }
    return probeV1(ctx, state.host, state.port);
  }

  // Stage: `v2_pair` — keep retrying `POST /api/user` every 1.5 s until the button is pressed or 30 s pass.
  if (answer.kind !== 'pressed') {
    return { kind: 'step', step: pressButtonStep(state.modelHint), state };
  }

  const deadline = ctx.now() + V2_PAIR_WINDOW_SECONDS * 1_000;
  let lastButtonDetail: string | null = null;

  for (;;) {
    try {
      const created = await v2CreateUser(ctx, deps.transport, {
        host: state.host,
        port: state.port,
        certId: state.expectedCertId,
        userName: state.userName,
      });
      return finishV2Setup(ctx, deps, {
        host: state.host,
        port: state.port,
        expectedCertId: state.expectedCertId,
        peerCertId: created.peerCertId,
        userName: created.user.name,
        setupId: state.setupId,
        previousUserName: state.previousUserName,
        token: created.user.token,
      });
    } catch (err) {
      if (isTlsVerificationError(err)) {
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: errorDetail(err),
          step: hostFormStep(state.host),
          state: { stage: 'host' } satisfies SetupState,
        };
      }
      if (err instanceof HomeWizardApiError) {
        if (err.isButtonNotPressed) {
          lastButtonDetail = err.detail;
          const remaining = deadline - ctx.now();
          if (ctx.signal.aborted || remaining <= 0) {
            return {
              kind: 'error',
              errorCode: 'button_not_pressed',
              detail: lastButtonDetail,
              step: pressButtonStep(state.modelHint),
              state,
            };
          }
          const ok = await waitInterval(ctx, Math.min(V2_PAIR_POLL_INTERVAL_MS, remaining));
          if (!ok) {
            return {
              kind: 'error',
              errorCode: 'timed_out',
              detail: null,
              step: pressButtonStep(state.modelHint),
              state,
            };
          }
          continue;
        }
        if (err.isNoStorage) {
          return {
            kind: 'error',
            errorCode: 'refused',
            detail: err.detail,
            step: null,
            state: null,
          };
        }
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: err.detail,
          step: pressButtonStep(state.modelHint),
          state,
        };
      }
      return {
        kind: 'error',
        errorCode: err instanceof HomeWizardTimeoutError ? 'timed_out' : 'not_reached',
        detail: null,
        step: pressButtonStep(state.modelHint),
        state,
      };
    }
  }
}
