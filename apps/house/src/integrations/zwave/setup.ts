// Discovery and step-by-step setup for Z-Wave sticks (USB via serialBridge, or network via host:port),
// supporting both migrating an existing Home Assistant / Z-Wave JS network (with its 6 hex keys) and
// starting a fresh network with randomly generated S0/S2/Long Range keys.
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupField, HouseSetupStep } from '@whombat/core';
import type { IntegrationContext, SetupResult } from '../integration.js';
import {
  discoverZwaveSticks,
  generateSecurityKeys,
  isDeclaredBridgePort,
  parseMigrationKeys,
  parseTypedTarget,
  REQUIRED_MIGRATION_KEYS,
  withGeneratedLongRangeKeys,
  ZWAVE_DEFAULT_TCP_PORTS,
  ZWAVE_KEY_FIELD_NAMES,
  type ZwaveConfig,
  type ZwaveSecurityKeys,
  type ZwaveTransport,
} from './config.js';
import { probeZwaveController, type ZwaveProbeFn } from './driver.js';

export const ZWAVE_TEXT_KEYS = [
  'zwave.step.connect',
  'zwave.step.mode',
  'zwave.step.keys',
  'zwave.field.target',
  'zwave.field.target_hint',
  'zwave.field.mode',
  'zwave.field.mode.migrate_ha',
  'zwave.field.mode.new_network',
  'zwave.field.s0_legacy_key',
  'zwave.field.s2_unauthenticated_key',
  'zwave.field.s2_authenticated_key',
  'zwave.field.s2_access_control_key',
  'zwave.field.lr_s2_authenticated_key',
  'zwave.field.lr_s2_access_control_key',
  'zwave.field.key_hint',
  'zwave.step.device_action',
  'zwave.field.device_action',
  'zwave.field.device_action.include',
  'zwave.field.device_action.exclude',
  'zwave.step.include_window',
  'zwave.step.exclude_window',
  'zwave.step.s2_classes',
  'zwave.step.s2_pin',
  'zwave.step.joined_without_security',
  'zwave.step.device_reset',
  'zwave.step.confirm_new_network',
  'zwave.field.confirm_new_network',
  'zwave.field.confirm_new_network.move',
  'zwave.field.confirm_new_network.new_network',
] as const;

interface SetupState {
  /** `confirm_new`: a new network was asked for on a stick that already holds devices. */
  stage: 'mode' | 'keys' | 'confirm_new';
  transport: ZwaveTransport | null;
  stickName: string | null;
}

function undeclaredPortError(
  step: HouseSetupStep | null,
  state: SetupState | null,
): SetupResult<ZwaveConfig> {
  return {
    kind: 'error',
    errorCode: 'refused',
    detail: `Whombat can reach a Z-Wave network bridge only on port ${ZWAVE_DEFAULT_TCP_PORTS.join(', ')}; set the bridge to one of these`,
    step,
    state,
  };
}

function buildConfirmNewNetworkStep(): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'zwave.step.confirm_new_network',
    fields: [
      {
        key: 'choice',
        kind: 'select',
        labelKey: 'zwave.field.confirm_new_network',
        optional: false,
        options: ['move', 'new_network'],
        value: 'move',
      },
    ],
  };
}

function buildModeStep(needsTarget: boolean, prefillTarget?: string): HouseSetupStep {
  const fields: HouseSetupField[] = [];
  if (needsTarget) {
    fields.push({
      key: 'target',
      kind: 'host',
      labelKey: 'zwave.field.target',
      hintKey: 'zwave.field.target_hint',
      optional: false,
      ...(prefillTarget ? { value: prefillTarget } : {}),
    });
  }
  fields.push({
    key: 'mode',
    kind: 'select',
    labelKey: 'zwave.field.mode',
    optional: false,
    options: ['migrate_ha', 'new_network'],
    value: 'migrate_ha',
  });
  return {
    kind: 'form',
    stepKey: needsTarget ? 'zwave.step.connect' : 'zwave.step.mode',
    fields,
  };
}

function buildKeysStep(): HouseSetupStep {
  // Secret fields never carry a prefilled `value`.
  const fields: HouseSetupField[] = ZWAVE_KEY_FIELD_NAMES.map((name) => ({
    key: name,
    kind: 'secret',
    labelKey: `zwave.field.${name}`,
    hintKey: 'zwave.field.key_hint',
    optional: !REQUIRED_MIGRATION_KEYS.has(name),
  }));
  return {
    kind: 'form',
    stepKey: 'zwave.step.keys',
    fields,
  };
}

function defaultTitle(transport: ZwaveTransport, stickName: string | null): string {
  if (stickName?.trim()) return stickName.trim().slice(0, 120);
  if (transport.kind === 'usb') return (transport.model?.trim() || 'Z-Wave USB Controller').slice(0, 120);
  return `Z-Wave (${transport.host}:${transport.port})`.slice(0, 120);
}

/** Finds Z-Wave USB controllers plugged into the box via `ctx.serialDevices()`. */
export async function discoverZwave(ctx: IntegrationContext): Promise<HouseNativeFound[]> {
  if (!ctx.serialDevices) return [];
  const devices = await ctx.serialDevices();
  return discoverZwaveSticks(devices);
}

function checkHostCapabilities(
  ctx: IntegrationContext,
  transport: ZwaveTransport | null,
): SetupResult<ZwaveConfig> | null {
  if (!ctx.dataDir) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'dataDir is not available on this host',
      step: null,
      state: null,
    };
  }
  if (transport?.kind === 'usb' && !ctx.serialBridge) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'serialBridge is not available on this host',
      step: null,
      state: null,
    };
  }
  return null;
}

export async function beginZwaveSetup(
  ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
): Promise<SetupResult<ZwaveConfig>> {
  let transport: ZwaveTransport | null = null;
  let stickName: string | null = null;

  if (from.found) {
    stickName = from.found.name;
    if (from.found.host && from.found.port !== null) {
      if (!isDeclaredBridgePort(from.found.port)) return undeclaredPortError(null, null);
      transport = { kind: 'tcp', host: from.found.host, port: from.found.port };
    } else if (from.found.host) {
      const parsed = parseTypedTarget(from.found.host);
      if (!parsed) {
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: 'Discovered Z-Wave stick has an invalid device path',
          step: null,
          state: null,
        };
      }
      transport = parsed.kind === 'usb' ? { ...parsed, model: from.found.model } : parsed;
    }
  } else if (from.host !== null && from.host.trim() !== '') {
    const parsed = parseTypedTarget(from.host);
    if (!parsed) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: 'Enter a Z-Wave network bridge as host:port (for example 192.0.2.50:3333)',
        step: buildModeStep(true, from.host.trim().slice(0, 255)),
        state: { stage: 'mode', transport: null, stickName: null } satisfies SetupState,
      };
    }
    if (parsed.kind === 'tcp' && !isDeclaredBridgePort(parsed.port)) {
      return undeclaredPortError(buildModeStep(true, from.host.trim().slice(0, 255)), {
        stage: 'mode',
        transport: null,
        stickName: null,
      });
    }
    transport = parsed;
  }

  const hostErr = checkHostCapabilities(ctx, transport);
  if (hostErr) return hostErr;

  const state: SetupState = {
    stage: 'mode',
    transport,
    stickName,
  };
  return {
    kind: 'step',
    step: buildModeStep(transport === null),
    state,
  };
}

async function finishSetupWithProbe(
  ctx: IntegrationContext,
  transport: ZwaveTransport,
  stickName: string | null,
  securityKeys: ZwaveSecurityKeys,
  retryStep: HouseSetupStep,
  retryState: SetupState,
  probe: ZwaveProbeFn,
  askIfStickHasDevices = false,
): Promise<SetupResult<ZwaveConfig>> {
  const hostErr = checkHostCapabilities(ctx, transport);
  if (hostErr) return hostErr;

  const probed = await probe(ctx, { transport, securityKeys });
  if (!probed.ok) {
    return {
      kind: 'error',
      errorCode: probed.reason,
      detail: probed.detail,
      step: retryStep,
      state: retryState,
    };
  }

  // New keys on a stick that already holds devices leave every secure device unable to answer: ask first,
  // and offer moving the network instead.
  if (askIfStickHasDevices && probed.nodeCount > 0) {
    return {
      kind: 'step',
      step: buildConfirmNewNetworkStep(),
      state: { stage: 'confirm_new', transport, stickName } satisfies SetupState,
    };
  }

  const config: ZwaveConfig = {
    transport,
    securityKeys,
    homeId: probed.homeId,
  };

  return {
    kind: 'done',
    config,
    title: defaultTitle(transport, stickName),
    uniqueKey: `zwave:home:${probed.homeId}`,
  };
}

export async function continueZwaveSetup(
  ctx: IntegrationContext,
  rawState: unknown,
  answer: HouseSetupAnswer,
  probe: ZwaveProbeFn = probeZwaveController,
): Promise<SetupResult<ZwaveConfig>> {
  const state = rawState as SetupState | null;
  if (
    !state ||
    typeof state !== 'object' ||
    (state.stage !== 'mode' && state.stage !== 'keys' && state.stage !== 'confirm_new')
  ) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Invalid Z-Wave setup state',
      step: null,
      state: null,
    };
  }

  if (answer.kind !== 'form') {
    return {
      kind: 'error',
      errorCode: 'refused',
      detail: 'Expected form answers',
      step:
        state.stage === 'keys'
          ? buildKeysStep()
          : state.stage === 'confirm_new'
            ? buildConfirmNewNetworkStep()
            : buildModeStep(state.transport === null),
      state,
    };
  }

  if (state.stage === 'confirm_new') {
    if (!state.transport) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Missing Z-Wave controller address',
        step: null,
        state: null,
      };
    }
    const choice = answer.values.choice;
    if (choice === 'move') {
      return {
        kind: 'step',
        step: buildKeysStep(),
        state: { stage: 'keys', transport: state.transport, stickName: state.stickName } satisfies SetupState,
      };
    }
    if (choice === 'new_network') {
      return finishSetupWithProbe(
        ctx,
        state.transport,
        state.stickName,
        generateSecurityKeys(),
        buildConfirmNewNetworkStep(),
        state,
        probe,
      );
    }
    return {
      kind: 'error',
      errorCode: 'refused',
      detail: 'Choose moving the network or starting a new one',
      step: buildConfirmNewNetworkStep(),
      state,
    };
  }

  if (state.stage === 'mode') {
    let transport = state.transport;
    if (!transport) {
      const rawTarget = typeof answer.values.target === 'string' ? answer.values.target : '';
      const parsed = parseTypedTarget(rawTarget);
      if (!parsed) {
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: 'Enter a Z-Wave network bridge as host:port (for example 192.0.2.50:3333)',
          step: buildModeStep(true, rawTarget.trim().slice(0, 255)),
          state,
        };
      }
      if (parsed.kind === 'tcp' && !isDeclaredBridgePort(parsed.port)) {
        return undeclaredPortError(buildModeStep(true, rawTarget.trim().slice(0, 255)), state);
      }
      transport = parsed;
    }

    const hostErr = checkHostCapabilities(ctx, transport);
    if (hostErr) return hostErr;

    const mode = typeof answer.values.mode === 'string' ? answer.values.mode : 'migrate_ha';
    if (mode === 'migrate_ha') {
      const nextState: SetupState = {
        stage: 'keys',
        transport,
        stickName: state.stickName,
      };
      return {
        kind: 'step',
        step: buildKeysStep(),
        state: nextState,
      };
    }

    if (mode === 'new_network') {
      const keys = generateSecurityKeys();
      const nextState: SetupState = {
        stage: 'mode',
        transport,
        stickName: state.stickName,
      };
      return finishSetupWithProbe(
        ctx,
        transport,
        state.stickName,
        keys,
        buildModeStep(state.transport === null),
        nextState,
        probe,
        true,
      );
    }

    return {
      kind: 'error',
      errorCode: 'refused',
      detail: 'Choose either moving from Home Assistant or starting a new network',
      step: buildModeStep(state.transport === null),
      state,
    };
  }

  // Stage === 'keys': validate the keys from Home Assistant / Z-Wave JS UI without ever logging or echoing them.
  if (!state.transport) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Missing Z-Wave controller address',
      step: null,
      state: null,
    };
  }

  const parsedKeys = parseMigrationKeys(answer.values);
  if (!parsedKeys.ok) {
    return {
      kind: 'error',
      errorCode: 'wrong_code',
      detail: parsedKeys.reason,
      step: buildKeysStep(),
      state,
    };
  }

  return finishSetupWithProbe(
    ctx,
    state.transport,
    state.stickName,
    withGeneratedLongRangeKeys(parsedKeys.keys),
    buildKeysStep(),
    state,
    probe,
  );
}
