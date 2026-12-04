// Multi-step setup flow for Motion Blinds gateways: from a multicast discovery hit, a typed address, or a blank
// manual form. Validates the 16-character Motion app key (including dashes) against the gateway using a non-moving
// WriteDevice StatusQuery (`operation: 5`) so wrong keys fail with `wrong_code` without moving any blind.
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import { z } from 'zod';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { MotionBlindsClient, MotionSendError, MotionTimeoutError } from './client.js';
import {
  computeAccessToken,
  gatewayDisplayName,
  isAccessTokenError,
  isActionRefusal,
  isBridgeDeviceType,
  isDualMotorDeviceType,
  MOTION_OPERATION,
  MOTIONBLINDS_COMMAND_PORT,
  normalizeMac,
} from './protocol.js';
import { isValidGatewayIpv4, type UdpTransport } from './transport.js';

export const MOTIONBLINDS_TEXT_KEYS = [
  'motionblinds.enter_key',
  'motionblinds.connect',
  'motionblinds.field.host',
  'motionblinds.field.host_hint',
  'motionblinds.field.key',
  'motionblinds.field.key_hint',
  'motionblinds.field.key_hint_discovered',
] as const;

export const MotionBlindsConfigSchema = z.object({
  host: z
    .string()
    .min(1)
    .max(255)
    .refine((h) => isValidGatewayIpv4(h), {
      message: 'Bridge address must be a valid IPv4 address.',
    }),
  port: z.number().int().min(1).max(65535).default(MOTIONBLINDS_COMMAND_PORT),
  mac: z.string().min(1).max(64),
  deviceType: z.string().min(1).max(32),
  key: z.string().refine((k) => Buffer.byteLength(k, 'utf8') === 16, {
    message: 'API key must be exactly 16 characters.',
  }),
  name: z.string().min(1).max(120).optional(),
});
export type MotionBlindsConfig = z.infer<typeof MotionBlindsConfigSchema>;

interface MotionSetupState {
  mode: 'key_only' | 'connect';
  host: string | null;
  port: number;
  foundName: string | null;
}

const MotionSetupStateSchema = z.object({
  mode: z.enum(['key_only', 'connect']),
  host: z.string().min(1).max(255).nullable(),
  port: z.number().int().min(1).max(65535),
  foundName: z.string().min(1).max(120).nullable(),
});

function trimDetail(text: string | null | undefined): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  return trimmed ? trimmed.slice(0, 300) : null;
}

function keyOnlyStep(): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'motionblinds.enter_key',
    fields: [
      {
        key: 'key',
        kind: 'secret',
        labelKey: 'motionblinds.field.key',
        hintKey: 'motionblinds.field.key_hint_discovered',
        optional: false,
      },
    ],
  };
}

function connectStep(prefilledHost: string | null): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'motionblinds.connect',
    fields: [
      {
        key: 'host',
        kind: 'host',
        labelKey: 'motionblinds.field.host',
        hintKey: 'motionblinds.field.host_hint',
        optional: false,
        ...(prefilledHost ? { value: prefilledHost } : {}),
      },
      {
        key: 'key',
        kind: 'secret',
        labelKey: 'motionblinds.field.key',
        hintKey: 'motionblinds.field.key_hint',
        optional: false,
      },
    ],
  };
}

function parseHostInput(
  raw: string | null | undefined,
  fallbackPort: number,
): { host: string; port: number } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  // Support optional `ipv4:port`; reject hostnames, IPv6, multicast, and broadcast addresses.
  const firstColon = trimmed.indexOf(':');
  if (firstColon !== -1) {
    if (trimmed.indexOf(':', firstColon + 1) !== -1) return null;
    const hostPart = trimmed.slice(0, firstColon).trim();
    const portPart = trimmed.slice(firstColon + 1).trim();
    if (!isValidGatewayIpv4(hostPart) || !/^\d+$/.test(portPart)) return null;
    const port = Number(portPart);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host: hostPart, port };
  }

  if (!isValidGatewayIpv4(trimmed)) return null;
  return { host: trimmed, port: fallbackPort };
}

export interface SetupTimingOptions {
  requestTimeoutMs?: number;
  readRetryDelayMs?: number;
}

export async function beginMotionBlindsSetup(
  ctx: IntegrationContext,
  transport: UdpTransport,
  from: { found: HouseNativeFound | null; host: string | null },
  timing: SetupTimingOptions = {},
): Promise<SetupResult<MotionBlindsConfig>> {
  const foundName = from.found?.name ?? null;
  const fallbackPort = from.found?.port ?? MOTIONBLINDS_COMMAND_PORT;
  const rawInput = from.found?.host ?? from.host;
  const parsed = parseHostInput(rawInput, fallbackPort);

  if (!parsed) {
    const state: MotionSetupState = {
      mode: 'connect',
      host: null,
      port: fallbackPort,
      foundName,
    };
    if (rawInput && rawInput.trim().length > 0) {
      return { kind: 'error', errorCode: 'not_found', detail: null, step: connectStep(null), state };
    }
    return { kind: 'step', step: connectStep(null), state };
  }

  // Probe the gateway right away so an unreachable address fails immediately instead of after typing the key.
  const client = new MotionBlindsClient(ctx, transport, {
    host: parsed.host,
    port: parsed.port,
    ...timing,
  });
  try {
    const ack = await client.getDeviceList({ attempts: 2 });
    const state: MotionSetupState = {
      mode: 'key_only',
      host: parsed.host,
      port: parsed.port,
      foundName: foundName ?? gatewayDisplayName(ack.deviceType, ack.mac),
    };
    return { kind: 'step', step: keyOnlyStep(), state };
  } catch (err) {
    const state: MotionSetupState = {
      mode: 'connect',
      host: parsed.host,
      port: parsed.port,
      foundName,
    };
    if (err instanceof MotionSendError) {
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: trimDetail(err.message),
        step: connectStep(parsed.host),
        state,
      };
    }
    if (err instanceof MotionTimeoutError) {
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: null,
        step: connectStep(parsed.host),
        state,
      };
    }
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: trimDetail(err instanceof Error ? err.message : String(err)),
      step: connectStep(parsed.host),
      state,
    };
  } finally {
    await client.close();
  }
}

export async function continueMotionBlindsSetup(
  ctx: IntegrationContext,
  transport: UdpTransport,
  rawState: unknown,
  answer: HouseSetupAnswer,
  timing: SetupTimingOptions = {},
): Promise<SetupResult<MotionBlindsConfig>> {
  const parsedState = MotionSetupStateSchema.safeParse(rawState);
  const state: MotionSetupState = parsedState.success
    ? parsedState.data
    : { mode: 'connect', host: null, port: MOTIONBLINDS_COMMAND_PORT, foundName: null };

  if (answer.kind !== 'form') {
    const retryStep = state.mode === 'key_only' ? keyOnlyStep() : connectStep(state.host);
    return { kind: 'error', errorCode: 'failed', detail: null, step: retryStep, state };
  }

  const rawHost = typeof answer.values.host === 'string' ? answer.values.host : state.host;
  const hostInfo = parseHostInput(rawHost, state.port);
  if (!hostInfo) {
    const nextState: MotionSetupState = { ...state, mode: 'connect', host: null };
    return { kind: 'error', errorCode: 'not_found', detail: null, step: connectStep(null), state: nextState };
  }

  // Keep dashes intact: Motion Blinds' 16-character key (e.g. `12ab345c-d67e-8f`) includes them as AES key bytes.
  const key = typeof answer.values.key === 'string' ? answer.values.key.trim() : '';
  const retryStep = state.mode === 'key_only' ? keyOnlyStep() : connectStep(hostInfo.host);
  const nextState: MotionSetupState = {
    mode: state.mode,
    host: hostInfo.host,
    port: hostInfo.port,
    foundName: state.foundName,
  };

  if (Buffer.byteLength(key, 'utf8') !== 16) {
    return { kind: 'error', errorCode: 'wrong_code', detail: null, step: retryStep, state: nextState };
  }

  const client = new MotionBlindsClient(ctx, transport, {
    host: hostInfo.host,
    port: hostInfo.port,
    ...timing,
  });

  try {
    const listAck = await client.getDeviceList({ attempts: 2 });
    if (Buffer.byteLength(listAck.token, 'utf8') !== 16) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Gateway returned an unexpected token length',
        step: connectStep(hostInfo.host),
        state: { ...nextState, mode: 'connect' },
      };
    }

    const accessToken = computeAccessToken(listAck.token, key);
    const firstBlind =
      listAck.data.find((entry) => !isBridgeDeviceType(entry.deviceType)) ??
      (!isBridgeDeviceType(listAck.deviceType)
        ? { mac: listAck.mac, deviceType: listAck.deviceType }
        : undefined);

    if (firstBlind) {
      const queryData = isDualMotorDeviceType(firstBlind.deviceType)
        ? { operation_T: MOTION_OPERATION.StatusQuery }
        : { operation: MOTION_OPERATION.StatusQuery };
      const writeAck = await client.writeDevice(
        firstBlind.mac,
        firstBlind.deviceType,
        accessToken,
        queryData,
        {
          attempts: 2,
          priority: 'normal',
        },
      );
      if (isAccessTokenError(writeAck.actionResult)) {
        return {
          kind: 'error',
          errorCode: 'wrong_code',
          detail: trimDetail(writeAck.actionResult),
          step: retryStep,
          state: nextState,
        };
      }
      if (isActionRefusal(writeAck.actionResult)) {
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: trimDetail(writeAck.actionResult),
          step: retryStep,
          state: nextState,
        };
      }
    } else {
      // Empty bridge (no motors paired yet): probe auth once against the gateway MAC without failing if it ignores writes.
      try {
        const probeAck = await client.writeDevice(
          listAck.mac,
          listAck.deviceType,
          accessToken,
          { operation: MOTION_OPERATION.StatusQuery },
          { attempts: 1, priority: 'normal' },
        );
        if (isAccessTokenError(probeAck.actionResult)) {
          return {
            kind: 'error',
            errorCode: 'wrong_code',
            detail: trimDetail(probeAck.actionResult),
            step: retryStep,
            state: nextState,
          };
        }
      } catch (probeErr) {
        if (probeErr instanceof MotionSendError) throw probeErr;
        // Timeout on a bridge with zero child motors is normal: bridge answered GetDeviceListAck above.
      }
    }

    const normalizedMac = normalizeMac(listAck.mac);
    const title = state.foundName ?? gatewayDisplayName(listAck.deviceType, normalizedMac);
    const config: MotionBlindsConfig = {
      host: hostInfo.host,
      port: hostInfo.port,
      mac: normalizedMac,
      deviceType: listAck.deviceType,
      key,
      name: title,
    };
    return { kind: 'done', config, title, uniqueKey: normalizedMac };
  } catch (err) {
    const connectState: MotionSetupState = { ...nextState, mode: 'connect' };
    if (err instanceof MotionSendError) {
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: trimDetail(err.message),
        step: connectStep(hostInfo.host),
        state: connectState,
      };
    }
    if (err instanceof MotionTimeoutError) {
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: null,
        step: retryStep,
        state: nextState,
      };
    }
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: trimDetail(err instanceof Error ? err.message : String(err)),
      step: retryStep,
      state: nextState,
    };
  } finally {
    await client.close();
  }
}
