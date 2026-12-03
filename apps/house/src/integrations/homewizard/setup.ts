// Setup flow and sealed configuration schema for HomeWizard Energy (API v2 preferred, v1 fallback).
import { randomBytes } from 'node:crypto';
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
  v2GetInfo,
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
});
export type HomeWizardV2Config = z.infer<typeof HomeWizardV2ConfigSchema>;

export const HomeWizardConfigSchema = z.discriminatedUnion('apiVersion', [
  HomeWizardV1ConfigSchema,
  HomeWizardV2ConfigSchema,
]);
export type HomeWizardConfig = z.infer<typeof HomeWizardConfigSchema>;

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
    modelHint: z.string().nullable(),
  }),
]);
type SetupState = z.infer<typeof SetupStateSchema>;

export type UserNameGenerator = () => string;

export function defaultUserNameGenerator(): string {
  return `local/whombat-${randomBytes(4).toString('hex')}`;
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
    seconds: 30,
  };
}

type ProbeMode = 'v2_only' | 'v1_only' | 'prefer_v2';

function errorDetail(err: unknown): string | null {
  if (err instanceof HomeWizardApiError) return err.detail;
  if (err instanceof Error && err.message.trim()) return err.message.trim().slice(0, 300);
  return null;
}

async function finishV2Setup(
  ctx: IntegrationContext,
  transport: HomeWizardTransport,
  opts: {
    host: string;
    port: number;
    expectedCertId: string | null;
    peerCertId: string | null;
    userName: string;
    token: string;
  },
): Promise<SetupResult<HomeWizardConfig>> {
  const pinCertId = opts.expectedCertId ?? opts.peerCertId;
  let infoResult: Awaited<ReturnType<typeof v2GetInfo>>;
  try {
    infoResult = await v2GetInfo(ctx, transport, {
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

  const config: HomeWizardV2Config = {
    apiVersion: 'v2',
    host: opts.host,
    port: opts.port,
    serial,
    productType: info.product_type,
    productName: info.product_name,
    firmwareVersion: info.firmware_version,
    apiSemver: info.api_version,
    certId: verifiedCertId.toLowerCase(),
    userName: opts.userName,
    token: opts.token,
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
  transport: HomeWizardTransport,
  makeUserName: UserNameGenerator,
  opts: {
    host: string;
    v2Port: number;
    v1Port: number;
    mode: ProbeMode;
    expectedCertId: string | null;
    modelHint: string | null;
  },
): Promise<SetupResult<HomeWizardConfig>> {
  if (opts.mode === 'v1_only') {
    return probeV1(ctx, opts.host, opts.v1Port);
  }

  const userName = makeUserName();
  try {
    const created = await v2CreateUser(ctx, transport, {
      host: opts.host,
      port: opts.v2Port,
      certId: opts.expectedCertId,
      userName,
    });
    return finishV2Setup(ctx, transport, {
      host: opts.host,
      port: opts.v2Port,
      expectedCertId: opts.expectedCertId,
      peerCertId: created.peerCertId,
      userName: created.user.name,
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
          modelHint: opts.modelHint,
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
  transport: HomeWizardTransport,
  makeUserName: UserNameGenerator,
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

  const expectedCertId =
    from.found?.model && from.found?.key ? expectedDeviceCertId(from.found.model, from.found.key) : null;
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

  return probeHost(ctx, transport, makeUserName, {
    host: parsed.host,
    v2Port,
    v1Port,
    mode,
    expectedCertId,
    modelHint: from.found?.model ?? null,
  });
}

export async function continueHomeWizardSetup(
  ctx: IntegrationContext,
  rawState: unknown,
  answer: HouseSetupAnswer,
  transport: HomeWizardTransport,
  makeUserName: UserNameGenerator,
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
    return beginHomeWizardSetup(ctx, { found: null, host: rawHost }, transport, makeUserName);
  }

  if (state.stage === 'v1_retry') {
    if (answer.kind !== 'form') {
      return { kind: 'step', step: enableLocalApiStep(state.host), state };
    }
    const typed = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    if (typed && typed !== state.host) {
      return beginHomeWizardSetup(ctx, { found: null, host: typed }, transport, makeUserName);
    }
    return probeV1(ctx, state.host, state.port);
  }

  // Stage: `v2_pair` — person pressed the button on the HomeWizard device.
  if (answer.kind !== 'pressed') {
    return { kind: 'step', step: pressButtonStep(state.modelHint), state };
  }

  try {
    const created = await v2CreateUser(ctx, transport, {
      host: state.host,
      port: state.port,
      certId: state.expectedCertId,
      userName: state.userName,
    });
    return finishV2Setup(ctx, transport, {
      host: state.host,
      port: state.port,
      expectedCertId: state.expectedCertId,
      peerCertId: created.peerCertId,
      userName: created.user.name,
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
        return {
          kind: 'error',
          errorCode: 'button_not_pressed',
          detail: err.detail,
          step: pressButtonStep(state.modelHint),
          state,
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
