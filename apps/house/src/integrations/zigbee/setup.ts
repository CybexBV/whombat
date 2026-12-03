// Multi-step Zigbee coordinator setup: discovered USB stick, discovered mDNS network coordinator, or typed
// host:port, followed by adapter choice when ambiguous, and either a fresh random network or importing an Open
// Coordinator Backup (ZHA / Zigbee2MQTT) without re-pairing devices.
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { generateNewNetworkConfig, parseOpenCoordinatorBackup, prepareBackupForAdapter } from './backup.js';
import {
  adapterHintFromModel,
  classifySerialDevice,
  defaultSerialOptionsFor,
  usbFoundKey,
  ZIGBEE_DEFAULT_TCP_PORT,
} from './hardware.js';
import { probeZigbeeTcp, ZigbeeProbeError } from './probe.js';
import {
  ZIGBEE_ADAPTERS,
  type ZigbeeAdapterKind,
  type ZigbeeConfig,
  type ZigbeeRuntimeDeps,
  type ZigbeeTransportConfig,
} from './types.js';

export const ZIGBEE_BACKUP_MAX_BYTES = 2 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 5000;

export const ZIGBEE_TEXT_KEYS = [
  'zigbee.coordinator_address',
  'zigbee.coordinator_address.host',
  'zigbee.coordinator_address.host_hint',
  'zigbee.coordinator_address.port',
  'zigbee.coordinator_address.port_hint',
  'zigbee.choose_adapter',
  'zigbee.choose_setup_mode',
  'zigbee.backup_file',
] as const;

type SetupStage = 'address' | 'adapter' | 'mode' | 'backup_file';

interface SetupState {
  stage: SetupStage;
  transport: ZigbeeTransportConfig | null;
  adapter: ZigbeeAdapterKind | null;
  titleHint: string;
  uniqueKey: string | null;
  /** True when serial baud/flowControl came from an exact USB hardware fingerprint rather than a generic fallback. */
  hasSerialProfile: boolean;
}

function addressFormStep(prefillHost?: string, prefillPort?: number): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'zigbee.coordinator_address',
    fields: [
      {
        key: 'host',
        kind: 'host',
        labelKey: 'zigbee.coordinator_address.host',
        hintKey: 'zigbee.coordinator_address.host_hint',
        optional: false,
        ...(prefillHost ? { value: prefillHost } : {}),
      },
      {
        key: 'port',
        kind: 'number',
        labelKey: 'zigbee.coordinator_address.port',
        hintKey: 'zigbee.coordinator_address.port_hint',
        optional: false,
        value: prefillPort ?? ZIGBEE_DEFAULT_TCP_PORT,
      },
    ],
  };
}

function chooseAdapterStep(): HouseSetupStep {
  return {
    kind: 'choose',
    stepKey: 'zigbee.choose_adapter',
    choices: [
      {
        key: 'ember',
        name: 'Silicon Labs EmberZNet (ZBDongle-E, SkyConnect, Connect ZBT-1/ZBT-2, SLZB-06M)',
        chosen: false,
      },
      {
        key: 'zstack',
        name: 'Texas Instruments Z-Stack (ZBDongle-P, SLZB-06/P7/P10, TubesZB, ZigStar)',
        chosen: false,
      },
      { key: 'deconz', name: 'dresden elektronik deCONZ (ConBee II / III)', chosen: false },
    ],
  };
}

function chooseSetupModeStep(): HouseSetupStep {
  return {
    kind: 'choose',
    stepKey: 'zigbee.choose_setup_mode',
    choices: [
      { key: 'backup', name: 'Move an existing network (import coordinator backup JSON)', chosen: false },
      { key: 'new', name: 'Start a new Zigbee network', chosen: false },
    ],
  };
}

function backupFileStep(): HouseSetupStep {
  return {
    kind: 'file',
    stepKey: 'zigbee.backup_file',
    accept: ['.json', 'application/json'],
    maxBytes: ZIGBEE_BACKUP_MAX_BYTES,
  };
}

/** Parses a typed coordinator address such as `192.0.2.40:6638`, `tcp://192.0.2.40:6638`, or `192.0.2.40`. */
export function parseCoordinatorAddress(raw: string): { host: string; port: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/^(tcp|socket):\/\//i, '');
  if (!cleaned || /\s/.test(cleaned) || cleaned.includes('/')) return null;

  // Bracketed IPv6 literal with optional port: `[2001:db8::1]:6638`
  if (cleaned.startsWith('[')) {
    const close = cleaned.indexOf(']');
    if (close < 2) return null;
    const host = cleaned.slice(1, close);
    const rest = cleaned.slice(close + 1);
    if (!rest) return { host, port: ZIGBEE_DEFAULT_TCP_PORT };
    if (!rest.startsWith(':')) return null;
    const port = Number(rest.slice(1));
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }

  const lastColon = cleaned.lastIndexOf(':');
  const firstColon = cleaned.indexOf(':');
  if (lastColon > 0 && lastColon === firstColon) {
    const host = cleaned.slice(0, lastColon).trim();
    const port = Number(cleaned.slice(lastColon + 1).trim());
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }

  return { host: cleaned, port: ZIGBEE_DEFAULT_TCP_PORT };
}

function isSetupState(value: unknown): value is SetupState {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return (
    (s.stage === 'address' || s.stage === 'adapter' || s.stage === 'mode' || s.stage === 'backup_file') &&
    typeof s.titleHint === 'string' &&
    typeof s.hasSerialProfile === 'boolean'
  );
}

/** Opens the transport briefly (via `ctx.serialBridge` for USB sticks) and confirms the coordinator answers over TCP. */
async function verifyCoordinatorReachable(
  ctx: IntegrationContext,
  transport: ZigbeeTransportConfig,
  adapter: ZigbeeAdapterKind,
  deps: ZigbeeRuntimeDeps,
): Promise<{ ok: true } | { ok: false; errorCode: 'not_reached' | 'timed_out' | 'failed'; detail: string }> {
  const probe = deps.probeTcp ?? probeZigbeeTcp;

  if (transport.kind === 'serial') {
    if (!ctx.serialBridge) {
      return {
        ok: false,
        errorCode: 'failed',
        detail: 'Serial stick bridge is not available in this house service host yet.',
      };
    }
    let bridge: { port: number; close(): Promise<void> } | null = null;
    try {
      bridge = await ctx.serialBridge(transport.path, {
        baudRate: transport.baudRate,
        flowControl: transport.flowControl,
      });
    } catch (err) {
      return {
        ok: false,
        errorCode: 'not_reached',
        detail: err instanceof Error ? err.message.slice(0, 300) : 'Could not open serial device.',
      };
    }
    try {
      await probe('127.0.0.1', bridge.port, { adapter, timeoutMs: PROBE_TIMEOUT_MS, signal: ctx.signal });
      return { ok: true };
    } catch (err) {
      if (err instanceof ZigbeeProbeError) {
        return { ok: false, errorCode: err.code, detail: err.message.slice(0, 300) };
      }
      return {
        ok: false,
        errorCode: 'not_reached',
        detail: err instanceof Error ? err.message.slice(0, 300) : 'Coordinator did not answer.',
      };
    } finally {
      await bridge.close().catch(() => {});
    }
  }

  try {
    await probe(transport.host, transport.port, { adapter, timeoutMs: PROBE_TIMEOUT_MS, signal: ctx.signal });
    return { ok: true };
  } catch (err) {
    if (err instanceof ZigbeeProbeError) {
      return { ok: false, errorCode: err.code, detail: err.message.slice(0, 300) };
    }
    return {
      ok: false,
      errorCode: 'not_reached',
      detail: err instanceof Error ? err.message.slice(0, 300) : 'Coordinator did not answer.',
    };
  }
}

function defaultTitle(transport: ZigbeeTransportConfig, titleHint: string): string {
  const base = titleHint.trim();
  if (base) return base.slice(0, 120);
  if (transport.kind === 'tcp') return `Zigbee (${transport.host})`.slice(0, 120);
  return 'Zigbee coordinator';
}

function stableUniqueKey(transport: ZigbeeTransportConfig, existingKey: string | null): string {
  if (existingKey) return existingKey;
  if (transport.kind === 'serial') return transport.usbKey ?? `usb:${transport.path}`;
  return transport.mdnsKey ?? `net:${transport.host.toLowerCase()}:${transport.port}`;
}

export async function beginZigbeeSetup(
  ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
): Promise<SetupResult<ZigbeeConfig>> {
  if (!ctx.dataDir) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Instance data folder is not available in this house service host yet.',
      step: null,
      state: null,
    };
  }

  // Case 1: Discovered USB stick
  if (from.found?.key.startsWith('usb:')) {
    if (!ctx.serialDevices || !ctx.serialBridge) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'USB serial stick support is not available in this house service host yet.',
        step: null,
        state: null,
      };
    }
    let devices: Awaited<ReturnType<NonNullable<IntegrationContext['serialDevices']>>>;
    try {
      devices = await ctx.serialDevices();
    } catch (err) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: err instanceof Error ? err.message.slice(0, 300) : 'Could not list serial devices.',
        step: null,
        state: null,
      };
    }
    const foundKey = from.found.key;
    const serialDev = devices.find((d) => usbFoundKey(d) === foundKey || `usb:${d.path}` === foundKey);
    if (!serialDev) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: 'USB Zigbee stick is no longer connected.',
        step: null,
        state: null,
      };
    }
    const match = classifySerialDevice(serialDev);
    const detectedAdapter = match?.adapter ?? adapterHintFromModel(from.found.model);
    const transport: ZigbeeTransportConfig = {
      kind: 'serial',
      path: serialDev.path,
      baudRate: match?.baudRate ?? 115200,
      flowControl: match?.flowControl ?? false,
      usbKey: foundKey,
    };
    const nextState: SetupState = {
      stage: detectedAdapter ? 'mode' : 'adapter',
      transport,
      adapter: detectedAdapter,
      titleHint: from.found.name || match?.label || 'Zigbee USB stick',
      uniqueKey: foundKey,
      hasSerialProfile: match !== null && match.adapter !== null,
    };
    return {
      kind: 'step',
      step: detectedAdapter ? chooseSetupModeStep() : chooseAdapterStep(),
      state: nextState,
    };
  }

  // Case 2: Discovered mDNS network coordinator
  if (from.found?.host) {
    const port = from.found.port ?? ZIGBEE_DEFAULT_TCP_PORT;
    const detectedAdapter = adapterHintFromModel(from.found.model);
    const transport: ZigbeeTransportConfig = {
      kind: 'tcp',
      host: from.found.host,
      port,
      mdnsKey: from.found.key,
    };
    const nextState: SetupState = {
      stage: detectedAdapter ? 'mode' : 'adapter',
      transport,
      adapter: detectedAdapter,
      titleHint: from.found.name || `Zigbee (${from.found.host})`,
      uniqueKey: from.found.key,
      hasSerialProfile: false,
    };
    return {
      kind: 'step',
      step: detectedAdapter ? chooseSetupModeStep() : chooseAdapterStep(),
      state: nextState,
    };
  }

  // Case 3: Typed host or host:port
  if (from.host !== null && from.host.trim() !== '') {
    const parsed = parseCoordinatorAddress(from.host);
    if (!parsed) {
      const state: SetupState = {
        stage: 'address',
        transport: null,
        adapter: null,
        titleHint: '',
        uniqueKey: null,
        hasSerialProfile: false,
      };
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Enter a valid host or host:port address (for example 192.0.2.40:6638).',
        step: addressFormStep(from.host.trim()),
        state,
      };
    }
    const transport: ZigbeeTransportConfig = { kind: 'tcp', host: parsed.host, port: parsed.port };
    const nextState: SetupState = {
      stage: 'adapter',
      transport,
      adapter: null,
      titleHint: `Zigbee (${parsed.host})`,
      uniqueKey: `net:${parsed.host.toLowerCase()}:${parsed.port}`,
      hasSerialProfile: false,
    };
    return {
      kind: 'step',
      step: chooseAdapterStep(),
      state: nextState,
    };
  }

  // Case 4: Manual setup without a found device or host
  const state: SetupState = {
    stage: 'address',
    transport: null,
    adapter: null,
    titleHint: '',
    uniqueKey: null,
    hasSerialProfile: false,
  };
  return {
    kind: 'step',
    step: addressFormStep(),
    state,
  };
}

export async function continueZigbeeSetup(
  ctx: IntegrationContext,
  rawState: unknown,
  answer: HouseSetupAnswer,
  deps: ZigbeeRuntimeDeps = {},
): Promise<SetupResult<ZigbeeConfig>> {
  if (!ctx.dataDir) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Instance data folder is not available in this house service host yet.',
      step: null,
      state: null,
    };
  }

  if (!isSetupState(rawState)) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Setup state expired; start Zigbee setup again.',
      step: null,
      state: null,
    };
  }
  const state = rawState;

  if (state.stage === 'address') {
    if (answer.kind !== 'form') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Enter the coordinator address and port.',
        step: addressFormStep(),
        state,
      };
    }
    const rawHost = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    const rawPort = answer.values.port;
    const parsedHost = parseCoordinatorAddress(rawHost);
    if (!parsedHost) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Enter a valid host name or IP address.',
        step: addressFormStep(rawHost),
        state,
      };
    }
    let port = parsedHost.port;
    if (rawPort !== undefined && rawPort !== '') {
      const numericPort = typeof rawPort === 'number' ? rawPort : Number(rawPort);
      if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
        return {
          kind: 'error',
          errorCode: 'failed',
          detail: 'Port must be a number between 1 and 65535.',
          step: addressFormStep(parsedHost.host),
          state,
        };
      }
      port = numericPort;
    }
    const transport: ZigbeeTransportConfig = { kind: 'tcp', host: parsedHost.host, port };
    const nextState: SetupState = {
      ...state,
      stage: 'adapter',
      transport,
      titleHint: `Zigbee (${parsedHost.host})`,
      uniqueKey: `net:${parsedHost.host.toLowerCase()}:${port}`,
    };
    return { kind: 'step', step: chooseAdapterStep(), state: nextState };
  }

  if (state.stage === 'adapter') {
    if (!state.transport) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Missing coordinator address; start Zigbee setup again.',
        step: null,
        state: null,
      };
    }
    if (answer.kind !== 'choose' || answer.keys.length !== 1) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Choose one coordinator adapter type.',
        step: chooseAdapterStep(),
        state,
      };
    }
    const picked = answer.keys[0];
    if (!picked || !(ZIGBEE_ADAPTERS as readonly string[]).includes(picked)) {
      return {
        kind: 'error',
        errorCode: 'unsupported_model',
        detail: `Unsupported Zigbee adapter: ${String(picked ?? '')}.`,
        step: chooseAdapterStep(),
        state,
      };
    }
    const adapter = picked as ZigbeeAdapterKind;
    let transport = state.transport;
    if (transport.kind === 'serial' && !state.hasSerialProfile) {
      const defaults = defaultSerialOptionsFor(adapter);
      transport = { ...transport, baudRate: defaults.baudRate, flowControl: defaults.flowControl };
    }
    const nextState: SetupState = {
      ...state,
      stage: 'mode',
      transport,
      adapter,
    };
    return { kind: 'step', step: chooseSetupModeStep(), state: nextState };
  }

  if (state.stage === 'mode') {
    if (!state.transport || !state.adapter) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Incomplete Zigbee setup state; start setup again.',
        step: null,
        state: null,
      };
    }
    if (answer.kind !== 'choose' || answer.keys.length !== 1) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Choose whether to import a coordinator backup or start a new network.',
        step: chooseSetupModeStep(),
        state,
      };
    }
    const mode = answer.keys[0];
    if (mode === 'backup') {
      const nextState: SetupState = { ...state, stage: 'backup_file' };
      return { kind: 'step', step: backupFileStep(), state: nextState };
    }
    if (mode === 'new') {
      const check = await verifyCoordinatorReachable(ctx, state.transport, state.adapter, deps);
      if (!check.ok) {
        return {
          kind: 'error',
          errorCode: check.errorCode,
          detail: check.detail,
          step: chooseSetupModeStep(),
          state,
        };
      }
      const network = generateNewNetworkConfig();
      const config: ZigbeeConfig = {
        adapter: state.adapter,
        transport: state.transport,
        network,
      };
      return {
        kind: 'done',
        config,
        title: defaultTitle(state.transport, state.titleHint),
        uniqueKey: stableUniqueKey(state.transport, state.uniqueKey),
      };
    }
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Choose either backup import or a new network.',
      step: chooseSetupModeStep(),
      state,
    };
  }

  // stage === 'backup_file'
  if (!state.transport || !state.adapter) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Incomplete Zigbee setup state; start setup again.',
      step: null,
      state: null,
    };
  }
  if (answer.kind !== 'file') {
    return {
      kind: 'error',
      errorCode: 'bad_file',
      detail: 'Upload a coordinator backup JSON file.',
      step: backupFileStep(),
      state,
    };
  }

  const decoded = Buffer.from(answer.contentBase64, 'base64');
  if (decoded.byteLength === 0 || decoded.byteLength > ZIGBEE_BACKUP_MAX_BYTES) {
    return {
      kind: 'error',
      errorCode: 'bad_file',
      detail: 'Backup file is empty or exceeds the 2 MB size limit.',
      step: backupFileStep(),
      state,
    };
  }

  const parsed = parseOpenCoordinatorBackup(decoded.toString('utf8'), new Date(ctx.now()).toISOString());
  if (!parsed.ok) {
    return {
      kind: 'error',
      errorCode: 'bad_file',
      detail: parsed.detail,
      step: backupFileStep(),
      state,
    };
  }

  const check = await verifyCoordinatorReachable(ctx, state.transport, state.adapter, deps);
  if (!check.ok) {
    return {
      kind: 'error',
      errorCode: check.errorCode,
      detail: check.detail,
      step: backupFileStep(),
      state,
    };
  }

  const normalizedBackup = prepareBackupForAdapter(parsed.backup, state.adapter);
  const config: ZigbeeConfig = {
    adapter: state.adapter,
    transport: state.transport,
    network: parsed.network,
    coordinatorBackup: normalizedBackup,
    coordinatorIeee: parsed.coordinatorIeee,
  };
  return {
    kind: 'done',
    config,
    title: defaultTitle(state.transport, state.titleHint),
    uniqueKey: stableUniqueKey(state.transport, state.uniqueKey),
  };
}
