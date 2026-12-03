// Multi-step Zigbee coordinator setup: discovered USB stick, discovered mDNS network coordinator, or typed
// host:port (restricted to the declared home ports 6638, 20108, 8888), adapter choice as a catalog-keyed form
// select when ambiguous, move-existing vs new-network mode, erase confirmation when a stick holds a network,
// and coordinator backup JSON (Open Coordinator Backup v1 or ZHA zigpy) + optional Zigbee2MQTT `database.db`.
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import type { IntegrationContext, SetupResult } from '../integration.js';
import {
  generateNewNetworkConfig,
  parseCoordinatorBackup,
  parseZigbee2MqttDatabase,
  prepareBackupForAdapter,
} from './backup.js';
import {
  adapterHintFromModel,
  classifySerialDevice,
  defaultSerialOptionsFor,
  usbFoundKey,
  ZIGBEE_DEFAULT_TCP_PORT,
  ZIGBEE_HOME_PORTS,
} from './hardware.js';
import { probeZigbeeTcp, ZigbeeProbeError } from './probe.js';
import { isZigbeeInstanceActive } from './runtime-lock.js';
import {
  type OpenCoordinatorBackup,
  ZIGBEE_ADAPTERS,
  ZIGBEE_DATABASE_MAX_BYTES,
  type ZigbeeAdapterKind,
  type ZigbeeConfig,
  type ZigbeeExistingNetworkStatus,
  type ZigbeeNetworkConfig,
  type ZigbeeRuntimeDeps,
  type ZigbeeTransportConfig,
} from './types.js';

export const ZIGBEE_BACKUP_MAX_BYTES = 2 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 5000;
const ALLOWED_TCP_PORTS = new Set<number>(ZIGBEE_HOME_PORTS);
const ALLOWED_PORTS_DETAIL = `Only coordinator ports ${ZIGBEE_HOME_PORTS.join(', ')} are supported.`;

export const ZIGBEE_TEXT_KEYS = [
  'zigbee.coordinator_address',
  'zigbee.coordinator_address.host',
  'zigbee.coordinator_address.host_hint',
  'zigbee.coordinator_address.port',
  'zigbee.coordinator_address.port_hint',
  'zigbee.choose_adapter',
  'zigbee.choose_adapter.adapter',
  'zigbee.choose_adapter.adapter.ember',
  'zigbee.choose_adapter.adapter.zstack',
  'zigbee.choose_adapter.adapter.deconz',
  'zigbee.choose_setup_mode',
  'zigbee.choose_setup_mode.mode',
  'zigbee.choose_setup_mode.mode.backup',
  'zigbee.choose_setup_mode.mode.new',
  'zigbee.choose_setup_mode.include_database',
  'zigbee.choose_setup_mode.include_database_hint',
  'zigbee.confirm_erase_network',
  'zigbee.confirm_erase_network.action',
  'zigbee.confirm_erase_network.action_hint',
  'zigbee.confirm_erase_network.action.move_existing',
  'zigbee.confirm_erase_network.action.erase_and_start_new',
  'zigbee.backup_file',
  'zigbee.database_file',
  'zigbee.pairing_window',
] as const;

type SetupStage = 'address' | 'adapter' | 'mode' | 'confirm_erase' | 'backup_file' | 'database_file';

interface SetupState {
  stage: SetupStage;
  transport: ZigbeeTransportConfig | null;
  adapter: ZigbeeAdapterKind | null;
  titleHint: string;
  uniqueKey: string | null;
  /** True when serial baud/flowControl came from an exact USB hardware fingerprint rather than a generic fallback. */
  hasSerialProfile: boolean;
  /** True when the person opted to also upload a Zigbee2MQTT `database.db` file during a move. */
  wantDatabaseFile: boolean;
  /** Parsed backup carried from `backup_file` into `database_file` when moving from Zigbee2MQTT. */
  pendingBackup?: {
    backup: OpenCoordinatorBackup;
    network: ZigbeeNetworkConfig;
    coordinatorIeee: string;
  };
}

function alreadySetUpError(): SetupResult<ZigbeeConfig> {
  return {
    kind: 'error',
    errorCode: 'already_set_up',
    detail:
      'A Zigbee coordinator is already set up on this Whombat. Add new devices from your Zigbee controller.',
    step: null,
    state: null,
  };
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
    kind: 'form',
    stepKey: 'zigbee.choose_adapter',
    fields: [
      {
        key: 'adapter',
        kind: 'select',
        labelKey: 'zigbee.choose_adapter.adapter',
        optional: false,
        options: [...ZIGBEE_ADAPTERS],
      },
    ],
  };
}

function chooseSetupModeStep(): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'zigbee.choose_setup_mode',
    fields: [
      {
        key: 'mode',
        kind: 'select',
        labelKey: 'zigbee.choose_setup_mode.mode',
        optional: false,
        options: ['backup', 'new'],
        value: 'backup',
      },
      {
        key: 'include_database',
        kind: 'toggle',
        labelKey: 'zigbee.choose_setup_mode.include_database',
        hintKey: 'zigbee.choose_setup_mode.include_database_hint',
        optional: true,
        value: false,
      },
    ],
  };
}

function confirmEraseNetworkStep(): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'zigbee.confirm_erase_network',
    fields: [
      {
        key: 'action',
        kind: 'select',
        labelKey: 'zigbee.confirm_erase_network.action',
        hintKey: 'zigbee.confirm_erase_network.action_hint',
        optional: false,
        options: ['move_existing', 'erase_and_start_new'],
        value: 'move_existing',
      },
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

function databaseFileStep(): HouseSetupStep {
  return {
    kind: 'file',
    stepKey: 'zigbee.database_file',
    accept: ['.db', 'text/plain', 'application/octet-stream'],
    maxBytes: ZIGBEE_DATABASE_MAX_BYTES,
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
    (s.stage === 'address' ||
      s.stage === 'adapter' ||
      s.stage === 'mode' ||
      s.stage === 'confirm_erase' ||
      s.stage === 'backup_file' ||
      s.stage === 'database_file') &&
    typeof s.titleHint === 'string' &&
    typeof s.hasSerialProfile === 'boolean' &&
    typeof s.wantDatabaseFile === 'boolean'
  );
}

/** Opens the transport briefly (via `ctx.serialBridge` for USB sticks) and confirms the coordinator answers over TCP. */
async function verifyCoordinatorReachable(
  ctx: IntegrationContext,
  transport: ZigbeeTransportConfig,
  adapter: ZigbeeAdapterKind,
  deps: ZigbeeRuntimeDeps,
): Promise<
  | { ok: true; existingNetwork: ZigbeeExistingNetworkStatus }
  | { ok: false; errorCode: 'not_reached' | 'timed_out' | 'failed'; detail: string }
> {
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
      const result = await probe('127.0.0.1', bridge.port, {
        adapter,
        timeoutMs: PROBE_TIMEOUT_MS,
        signal: ctx.signal,
      });
      return { ok: true, existingNetwork: result.existingNetwork };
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
    const result = await probe(transport.host, transport.port, {
      adapter,
      timeoutMs: PROBE_TIMEOUT_MS,
      signal: ctx.signal,
    });
    return { ok: true, existingNetwork: result.existingNetwork };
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
  if (isZigbeeInstanceActive()) {
    return alreadySetUpError();
  }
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
      wantDatabaseFile: false,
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
    if (!ALLOWED_TCP_PORTS.has(port)) {
      const state: SetupState = {
        stage: 'address',
        transport: null,
        adapter: null,
        titleHint: from.found.name || '',
        uniqueKey: from.found.key,
        hasSerialProfile: false,
        wantDatabaseFile: false,
      };
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: ALLOWED_PORTS_DETAIL,
        step: addressFormStep(from.found.host, ZIGBEE_DEFAULT_TCP_PORT),
        state,
      };
    }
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
      wantDatabaseFile: false,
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
        wantDatabaseFile: false,
      };
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Enter a valid host or host:port address (for example 192.0.2.40:6638).',
        step: addressFormStep(from.host.trim()),
        state,
      };
    }
    if (!ALLOWED_TCP_PORTS.has(parsed.port)) {
      const state: SetupState = {
        stage: 'address',
        transport: null,
        adapter: null,
        titleHint: '',
        uniqueKey: null,
        hasSerialProfile: false,
        wantDatabaseFile: false,
      };
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: ALLOWED_PORTS_DETAIL,
        step: addressFormStep(parsed.host, ZIGBEE_DEFAULT_TCP_PORT),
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
      wantDatabaseFile: false,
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
    wantDatabaseFile: false,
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
  if (isZigbeeInstanceActive()) {
    return alreadySetUpError();
  }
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
    if (!ALLOWED_TCP_PORTS.has(port)) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: ALLOWED_PORTS_DETAIL,
        step: addressFormStep(parsedHost.host, ZIGBEE_DEFAULT_TCP_PORT),
        state,
      };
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
    if (answer.kind !== 'form' || typeof answer.values.adapter !== 'string') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Choose one coordinator adapter type.',
        step: chooseAdapterStep(),
        state,
      };
    }
    const picked = answer.values.adapter;
    if (!(ZIGBEE_ADAPTERS as readonly string[]).includes(picked)) {
      return {
        kind: 'error',
        errorCode: 'unsupported_model',
        detail: `Unsupported Zigbee adapter: ${picked}.`,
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
    if (answer.kind !== 'form' || typeof answer.values.mode !== 'string') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Choose whether to move an existing network or start a new one.',
        step: chooseSetupModeStep(),
        state,
      };
    }
    const mode = answer.values.mode;
    const wantDatabaseFile = answer.values.include_database === true;
    if (mode === 'backup') {
      const nextState: SetupState = { ...state, stage: 'backup_file', wantDatabaseFile };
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
      if (check.existingNetwork === 'present') {
        const nextState: SetupState = { ...state, stage: 'confirm_erase', wantDatabaseFile: false };
        return { kind: 'step', step: confirmEraseNetworkStep(), state: nextState };
      }
      return finishNewNetwork(state.transport, state.adapter, state.titleHint, state.uniqueKey);
    }
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Choose either moving an existing network or starting a new one.',
      step: chooseSetupModeStep(),
      state,
    };
  }

  if (state.stage === 'confirm_erase') {
    if (!state.transport || !state.adapter) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Incomplete Zigbee setup state; start setup again.',
        step: null,
        state: null,
      };
    }
    if (answer.kind !== 'form' || typeof answer.values.action !== 'string') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Confirm whether to move the existing network or erase the stick and start a new one.',
        step: confirmEraseNetworkStep(),
        state,
      };
    }
    if (answer.values.action === 'move_existing') {
      const nextState: SetupState = { ...state, stage: 'backup_file', wantDatabaseFile: false };
      return { kind: 'step', step: backupFileStep(), state: nextState };
    }
    if (answer.values.action === 'erase_and_start_new') {
      return finishNewNetwork(state.transport, state.adapter, state.titleHint, state.uniqueKey);
    }
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Choose either moving the existing network or erasing the stick.',
      step: confirmEraseNetworkStep(),
      state,
    };
  }

  if (state.stage === 'backup_file') {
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

    const parsed = parseCoordinatorBackup(decoded.toString('utf8'), new Date(ctx.now()).toISOString());
    if (!parsed.ok) {
      return {
        kind: 'error',
        errorCode: 'bad_file',
        detail: parsed.detail,
        step: backupFileStep(),
        state,
      };
    }

    if (state.wantDatabaseFile) {
      const nextState: SetupState = {
        ...state,
        stage: 'database_file',
        pendingBackup: {
          backup: parsed.backup,
          network: parsed.network,
          coordinatorIeee: parsed.coordinatorIeee,
        },
      };
      return { kind: 'step', step: databaseFileStep(), state: nextState };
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

    const preparedBackup = prepareBackupForAdapter(parsed.backup, state.adapter);
    const config: ZigbeeConfig = {
      adapter: state.adapter,
      transport: state.transport,
      network: parsed.network,
      coordinatorBackup: preparedBackup,
      coordinatorIeee: parsed.coordinatorIeee,
    };
    return {
      kind: 'done',
      config,
      title: defaultTitle(state.transport, state.titleHint),
      uniqueKey: stableUniqueKey(state.transport, state.uniqueKey),
    };
  }

  // stage === 'database_file'
  if (!state.transport || !state.adapter || !state.pendingBackup) {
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
      detail: 'Upload your Zigbee2MQTT database.db file.',
      step: databaseFileStep(),
      state,
    };
  }

  const decoded = Buffer.from(answer.contentBase64, 'base64');
  if (decoded.byteLength === 0 || decoded.byteLength > ZIGBEE_DATABASE_MAX_BYTES) {
    return {
      kind: 'error',
      errorCode: 'bad_file',
      detail: 'database.db is empty or exceeds the 8 MB size limit.',
      step: databaseFileStep(),
      state,
    };
  }

  const parsedDb = parseZigbee2MqttDatabase(decoded.toString('utf8'));
  if (!parsedDb.ok) {
    return {
      kind: 'error',
      errorCode: 'bad_file',
      detail: parsedDb.detail,
      step: databaseFileStep(),
      state,
    };
  }

  const check = await verifyCoordinatorReachable(ctx, state.transport, state.adapter, deps);
  if (!check.ok) {
    return {
      kind: 'error',
      errorCode: check.errorCode,
      detail: check.detail,
      step: databaseFileStep(),
      state,
    };
  }

  const preparedBackup = prepareBackupForAdapter(state.pendingBackup.backup, state.adapter);
  const config: ZigbeeConfig = {
    adapter: state.adapter,
    transport: state.transport,
    network: state.pendingBackup.network,
    coordinatorBackup: preparedBackup,
    importedDatabase: parsedDb.normalizedJsonl,
    coordinatorIeee: state.pendingBackup.coordinatorIeee,
  };
  return {
    kind: 'done',
    config,
    title: defaultTitle(state.transport, state.titleHint),
    uniqueKey: stableUniqueKey(state.transport, state.uniqueKey),
  };
}

function finishNewNetwork(
  transport: ZigbeeTransportConfig,
  adapter: ZigbeeAdapterKind,
  titleHint: string,
  uniqueKey: string | null,
): SetupResult<ZigbeeConfig> {
  const network = generateNewNetworkConfig();
  const config: ZigbeeConfig = {
    adapter,
    transport,
    network,
  };
  return {
    kind: 'done',
    config,
    title: defaultTitle(transport, titleHint),
    uniqueKey: stableUniqueKey(transport, uniqueKey),
  };
}
