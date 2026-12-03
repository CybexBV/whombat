// Discovery and multi-step setup flow (connection form -> CSV export upload -> register selection) for Nibe heat pumps.
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupErrorCode, HouseSetupStep } from '@whombat/core';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { parseNibeCsv } from './csv.js';
import { isPreselectedRegister, isWritableOwnerSetting } from './mapping.js';
import { ModbusError, ModbusTcpClient, type TcpConnector } from './modbus.js';
import { NibeGwClient, type UdpSocketFactory } from './nibegw.js';
import {
  MODBUS_DEFAULT_POLL_INTERVAL_MS,
  MODBUS_DEFAULT_PORT,
  MODBUS_DEFAULT_REGISTER_DELAY_MS,
  MODBUS_DEFAULT_TIMEOUT_MS,
  MODBUS_DEFAULT_UNIT_ID,
  NIBE_CSV_MAX_BYTES,
  NIBE_MAX_SETUP_CHOICES,
  NIBEGW_DEFAULT_LISTEN_PORT,
  NIBEGW_DEFAULT_POLL_INTERVAL_MS,
  NIBEGW_DEFAULT_READ_PORT,
  NIBEGW_DEFAULT_STALE_AFTER_MS,
  NIBEGW_DEFAULT_WRITE_PORT,
  NibeConfig,
  type NibeRegister,
  type NibeTransportKind,
  registerKey,
} from './schema.js';

export const NIBE_TEXT_KEYS = [
  'nibe.connection',
  'nibe.connection.transport',
  'nibe.connection.transport_hint',
  'nibe.connection.transport.nibegw',
  'nibe.connection.transport.modbus_tcp',
  'nibe.connection.host',
  'nibe.connection.host_hint',
  'nibe.connection.name',
  'nibe.connection.port',
  'nibe.connection.port_hint',
  'nibe.connection.read_port',
  'nibe.connection.read_port_hint',
  'nibe.connection.write_port',
  'nibe.connection.write_port_hint',
  'nibe.connection.unit_id',
  'nibe.connection.unit_id_hint',
  'nibe.register_export',
  'nibe.choose_registers',
] as const;

export interface NibeSetupDeps {
  udpSocketFactory?: UdpSocketFactory;
  tcpConnector?: TcpConnector;
  probeTimeoutMs?: number;
  mdnsWaitMs?: number;
}

const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_MDNS_WAIT_MS = 2_000;
const VALID_HOST_RE = /^[a-zA-Z0-9._:-]+$/;
const NIBE_NAME_RE = /nibe/i;

function firstIpv4(addresses: readonly string[], fallback: string): string {
  const v4 = addresses.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
  return v4 ?? addresses[0] ?? fallback;
}

/** Discovers ESPHome NibeGW gateways and Modbus-advertised Nibe pumps via mDNS when available. */
export async function discoverNibe(
  ctx: IntegrationContext,
  deps: Pick<NibeSetupDeps, 'mdnsWaitMs'> = {},
): Promise<HouseNativeFound[]> {
  const waitMs = deps.mdnsWaitMs ?? DEFAULT_MDNS_WAIT_MS;
  const [esphomeList, modbusList] = await Promise.all([
    ctx.mdns('_esphomelib._tcp', waitMs).catch(() => []),
    ctx.mdns('_modbus._tcp', waitMs).catch(() => []),
  ]);

  const found = new Map<string, HouseNativeFound>();

  for (const svc of esphomeList) {
    const haystack = [svc.name, svc.host, svc.txt.project_name, svc.txt.friendly_name, svc.txt.board]
      .filter(Boolean)
      .join(' ');
    if (!NIBE_NAME_RE.test(haystack)) continue;
    const mac = svc.txt.mac?.trim().toLowerCase();
    const host = firstIpv4(svc.addresses, svc.host);
    const key = `nibegw:${mac || svc.host.toLowerCase() || svc.name.toLowerCase()}`;
    if (found.has(key)) continue;
    found.set(key, {
      integration: 'nibe',
      key,
      name: (svc.txt.friendly_name || svc.name || 'NibeGW').slice(0, 120),
      model: (svc.txt.project_name || 'NibeGW').slice(0, 120),
      host: host.slice(0, 255),
      port: NIBEGW_DEFAULT_LISTEN_PORT,
      alreadySetUp: false,
    });
  }

  for (const svc of modbusList) {
    const haystack = [svc.name, svc.host, svc.txt.vendor, svc.txt.model, svc.txt.product]
      .filter(Boolean)
      .join(' ');
    if (!NIBE_NAME_RE.test(haystack)) continue;
    const id = (svc.txt.serial || svc.txt.mac || svc.host || svc.name).trim().toLowerCase();
    const host = firstIpv4(svc.addresses, svc.host);
    const key = `modbus:${id}`;
    if (found.has(key)) continue;
    found.set(key, {
      integration: 'nibe',
      key,
      name: (svc.name || 'Nibe heat pump').slice(0, 120),
      model: (svc.txt.model || svc.txt.product || 'Nibe S-series').slice(0, 120),
      host: host.slice(0, 255),
      port: svc.port > 0 && svc.port <= 65535 ? svc.port : MODBUS_DEFAULT_PORT,
      alreadySetUp: false,
    });
  }

  return [...found.values()];
}

interface ConnectionDefaults {
  transport: NibeTransportKind;
  host?: string;
  name?: string;
  port?: number;
  readPort?: number;
  writePort?: number;
  unitId?: number;
}

type SetupState =
  | {
      phase: 'connection';
      foundKey: string | null;
      foundModel: string | null;
      defaults: ConnectionDefaults;
    }
  | {
      phase: 'register_export';
      foundKey: string | null;
      transport: NibeTransportKind;
      host: string;
      name: string | null;
      model: string | null;
      listenPort: number;
      readPort: number;
      writePort: number;
      modbusPort: number;
      unitId: number;
    }
  | {
      phase: 'choose_registers';
      foundKey: string | null;
      transport: NibeTransportKind;
      host: string;
      name: string | null;
      model: string | null;
      listenPort: number;
      readPort: number;
      writePort: number;
      modbusPort: number;
      unitId: number;
      registers: NibeRegister[];
    };

function connectionStep(defaults: ConnectionDefaults): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'nibe.connection',
    fields: [
      {
        key: 'transport',
        kind: 'select',
        labelKey: 'nibe.connection.transport',
        hintKey: 'nibe.connection.transport_hint',
        optional: false,
        options: ['nibegw', 'modbus_tcp'],
        value: defaults.transport,
      },
      {
        key: 'host',
        kind: 'host',
        labelKey: 'nibe.connection.host',
        hintKey: 'nibe.connection.host_hint',
        optional: false,
        ...(defaults.host ? { value: defaults.host } : {}),
      },
      {
        key: 'name',
        kind: 'text',
        labelKey: 'nibe.connection.name',
        optional: true,
        ...(defaults.name ? { value: defaults.name } : {}),
      },
      {
        key: 'port',
        kind: 'number',
        labelKey: 'nibe.connection.port',
        hintKey: 'nibe.connection.port_hint',
        optional: true,
        ...(defaults.port !== undefined ? { value: defaults.port } : {}),
      },
      {
        key: 'readPort',
        kind: 'number',
        labelKey: 'nibe.connection.read_port',
        hintKey: 'nibe.connection.read_port_hint',
        optional: true,
        ...(defaults.readPort !== undefined ? { value: defaults.readPort } : {}),
      },
      {
        key: 'writePort',
        kind: 'number',
        labelKey: 'nibe.connection.write_port',
        hintKey: 'nibe.connection.write_port_hint',
        optional: true,
        ...(defaults.writePort !== undefined ? { value: defaults.writePort } : {}),
      },
      {
        key: 'unitId',
        kind: 'number',
        labelKey: 'nibe.connection.unit_id',
        hintKey: 'nibe.connection.unit_id_hint',
        optional: true,
        ...(defaults.unitId !== undefined ? { value: defaults.unitId } : {}),
      },
    ],
  };
}

function registerExportStep(): HouseSetupStep {
  return {
    kind: 'file',
    stepKey: 'nibe.register_export',
    accept: ['.csv', 'text/csv'],
    maxBytes: NIBE_CSV_MAX_BYTES,
  };
}

function choiceLabel(reg: NibeRegister): string {
  const suffixParts: string[] = [];
  if (reg.unit) suffixParts.push(reg.unit);
  if (isWritableOwnerSetting(reg)) suffixParts.push('R/W');
  const suffix = suffixParts.length > 0 ? ` (${suffixParts.join(', ')})` : '';
  const maxTitle = Math.max(1, 160 - suffix.length);
  return `${reg.title.slice(0, maxTitle)}${suffix}`;
}

function chooseRegistersStep(
  transport: NibeTransportKind,
  registers: readonly NibeRegister[],
): HouseSetupStep {
  return {
    kind: 'choose',
    stepKey: 'nibe.choose_registers',
    choices: registers.slice(0, NIBE_MAX_SETUP_CHOICES).map((reg) => ({
      key: registerKey(transport, reg),
      name: choiceLabel(reg),
      chosen: isPreselectedRegister(reg),
    })),
  };
}

function errorResult(
  errorCode: HouseSetupErrorCode,
  detail: string | null,
  step: HouseSetupStep | null,
  state: SetupState,
): SetupResult<NibeConfig> {
  return {
    kind: 'error',
    errorCode,
    detail: detail ? detail.slice(0, 300) : null,
    step,
    state,
  };
}

function parseOptionalInt(
  raw: string | number | boolean | undefined,
  min: number,
  max: number,
  fallback: number,
): number | null {
  if (raw === undefined || raw === '' || raw === false) return fallback;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function decodeBase64Strict(input: string): Uint8Array | null {
  const cleaned = input.replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    return null;
  }
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.byteLength === 0 || buf.byteLength > NIBE_CSV_MAX_BYTES) return null;
  return buf;
}

async function probeModbusTcp(
  ctx: IntegrationContext,
  opts: { host: string; port: number; unitId: number },
  deps: NibeSetupDeps,
): Promise<
  { ok: true; model: string | null } | { ok: false; errorCode: HouseSetupErrorCode; detail: string }
> {
  const timeoutMs = deps.probeTimeoutMs ?? MODBUS_DEFAULT_TIMEOUT_MS;
  let client: ModbusTcpClient | null = null;
  try {
    client = await ModbusTcpClient.connect({
      host: opts.host,
      port: opts.port,
      unitId: opts.unitId,
      timeoutMs,
      connectTimeoutMs: timeoutMs,
      ctx,
      connector: deps.tcpConnector,
    });
    const ident = await client.readDeviceIdentification().catch(() => null);
    const model = ident?.product || ident?.vendor || null;
    return { ok: true, model };
  } catch (err) {
    if (err instanceof ModbusError) {
      if (err.reason === 'timeout') {
        return { ok: false, errorCode: 'timed_out', detail: err.message };
      }
      if (err.reason === 'unreachable' || err.reason === 'closed') {
        return { ok: false, errorCode: 'not_reached', detail: err.message };
      }
      return { ok: false, errorCode: 'refused', detail: err.message };
    }
    return {
      ok: false,
      errorCode: 'not_reached',
      detail: err instanceof Error ? err.message : 'Could not reach heat pump over Modbus TCP.',
    };
  } finally {
    client?.close();
  }
}

async function probeNibeGw(
  ctx: IntegrationContext,
  opts: { host: string; listenPort: number; readPort: number; writePort: number },
  deps: NibeSetupDeps,
): Promise<
  { ok: true; model: string | null } | { ok: false; errorCode: HouseSetupErrorCode; detail: string }
> {
  const timeoutMs = deps.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const holder: { client: NibeGwClient | null } = { client: null };
  try {
    return await new Promise((resolve) => {
      let settled = false;
      let timer: { cancel(): void } | null = null;
      const finish = (
        result:
          | { ok: true; model: string | null }
          | { ok: false; errorCode: HouseSetupErrorCode; detail: string },
      ) => {
        if (settled) return;
        settled = true;
        timer?.cancel();
        ctx.signal.removeEventListener('abort', onAbort);
        resolve(result);
      };

      const onAbort = () => finish({ ok: false, errorCode: 'timed_out', detail: 'Setup cancelled.' });
      ctx.signal.addEventListener('abort', onAbort, { once: true });

      NibeGwClient.open({
        host: opts.host,
        listenPort: opts.listenPort,
        readPort: opts.readPort,
        writePort: opts.writePort,
        ctx,
        socketFactory: deps.udpSocketFactory,
        onValidFrame: (frame) => {
          if (frame.kind === 'product_info') {
            finish({ ok: true, model: frame.model });
          } else if (
            frame.kind === 'data' ||
            frame.kind === 'read_response' ||
            frame.kind === 'write_response'
          ) {
            finish({ ok: true, model: null });
          }
        },
      })
        .then((opened) => {
          holder.client = opened;
          if (settled) return;
          timer = ctx.setTimeout(() => {
            finish({
              ok: false,
              errorCode: 'timed_out',
              detail: `No NibeGW frames received on UDP port ${opts.listenPort}.`,
            });
          }, timeoutMs);
        })
        .catch((err: unknown) => {
          finish({
            ok: false,
            errorCode: 'refused',
            detail: err instanceof Error ? err.message : `Could not bind UDP port ${opts.listenPort}.`,
          });
        });
    });
  } finally {
    await holder.client?.close().catch(() => undefined);
  }
}

export async function beginNibeSetup(
  _ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
): Promise<SetupResult<NibeConfig>> {
  const isFoundModbus = Boolean(from.found?.key.startsWith('modbus:'));
  const isFoundGw = Boolean(from.found?.key.startsWith('nibegw:'));
  const transport: NibeTransportKind = isFoundModbus ? 'modbus_tcp' : 'nibegw';
  const host = from.found?.host ?? from.host ?? undefined;

  const defaults: ConnectionDefaults = {
    transport,
    ...(host ? { host } : {}),
    ...(from.found?.name ? { name: from.found.name } : {}),
    ...(isFoundModbus && from.found?.port ? { port: from.found.port } : {}),
    ...(isFoundGw && from.found?.port ? { port: from.found.port } : {}),
  };

  const state: SetupState = {
    phase: 'connection',
    foundKey: from.found?.key ?? null,
    foundModel: from.found?.model ?? null,
    defaults,
  };
  return { kind: 'step', step: connectionStep(defaults), state };
}

export async function continueNibeSetup(
  ctx: IntegrationContext,
  rawState: unknown,
  answer: HouseSetupAnswer,
  deps: NibeSetupDeps = {},
): Promise<SetupResult<NibeConfig>> {
  const state = rawState as SetupState | null;
  if (!state || typeof state !== 'object' || !('phase' in state)) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: 'Setup state is missing.',
      step: null,
      state: null,
    };
  }

  if (state.phase === 'connection') {
    if (answer.kind !== 'form') {
      return errorResult('refused', 'Expected connection details.', connectionStep(state.defaults), state);
    }

    const transportRaw = answer.values.transport;
    const transport: NibeTransportKind | null =
      transportRaw === 'nibegw' || transportRaw === 'modbus_tcp' ? transportRaw : null;
    if (!transport) {
      return errorResult('refused', 'Choose NibeGW or Modbus TCP.', connectionStep(state.defaults), state);
    }

    const hostRaw = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    if (!hostRaw || hostRaw.length > 255 || !VALID_HOST_RE.test(hostRaw)) {
      return errorResult(
        'refused',
        'Enter a valid IP address or hostname.',
        connectionStep({ ...state.defaults, transport, host: hostRaw || undefined }),
        state,
      );
    }

    const nameRaw = typeof answer.values.name === 'string' ? answer.values.name.trim().slice(0, 120) : '';
    const defaultPort = transport === 'modbus_tcp' ? MODBUS_DEFAULT_PORT : NIBEGW_DEFAULT_LISTEN_PORT;
    const port = parseOptionalInt(answer.values.port, 1, 65535, defaultPort);
    const readPort = parseOptionalInt(answer.values.readPort, 1, 65535, NIBEGW_DEFAULT_READ_PORT);
    const writePort = parseOptionalInt(answer.values.writePort, 1, 65535, NIBEGW_DEFAULT_WRITE_PORT);
    const unitId = parseOptionalInt(answer.values.unitId, 0, 255, MODBUS_DEFAULT_UNIT_ID);

    const retryDefaults: ConnectionDefaults = {
      transport,
      host: hostRaw,
      ...(nameRaw ? { name: nameRaw } : {}),
      ...(port !== null ? { port } : {}),
      ...(readPort !== null ? { readPort } : {}),
      ...(writePort !== null ? { writePort } : {}),
      ...(unitId !== null ? { unitId } : {}),
    };

    if (port === null || readPort === null || writePort === null || unitId === null) {
      return errorResult(
        'refused',
        'Port numbers must be 1–65535 and Modbus unit id 0–255.',
        connectionStep(retryDefaults),
        { ...state, defaults: retryDefaults },
      );
    }

    const probe =
      transport === 'modbus_tcp'
        ? await probeModbusTcp(ctx, { host: hostRaw, port, unitId }, deps)
        : await probeNibeGw(ctx, { host: hostRaw, listenPort: port, readPort, writePort }, deps);

    if (!probe.ok) {
      return errorResult(probe.errorCode, probe.detail, connectionStep(retryDefaults), {
        ...state,
        defaults: retryDefaults,
      });
    }

    const nextState: SetupState = {
      phase: 'register_export',
      foundKey: state.foundKey,
      transport,
      host: hostRaw,
      name: nameRaw || null,
      model: probe.model ?? state.foundModel,
      listenPort: transport === 'nibegw' ? port : NIBEGW_DEFAULT_LISTEN_PORT,
      readPort,
      writePort,
      modbusPort: transport === 'modbus_tcp' ? port : MODBUS_DEFAULT_PORT,
      unitId,
    };
    return { kind: 'step', step: registerExportStep(), state: nextState };
  }

  if (state.phase === 'register_export') {
    if (answer.kind !== 'file') {
      return errorResult('bad_file', 'Upload a Nibe CSV register export.', registerExportStep(), state);
    }
    const bytes = decodeBase64Strict(answer.contentBase64);
    if (!bytes) {
      return errorResult(
        'bad_file',
        'The uploaded CSV file is empty or unreadable.',
        registerExportStep(),
        state,
      );
    }
    const parsed = parseNibeCsv(bytes, { transport: state.transport });
    if (!parsed.ok) {
      return errorResult('bad_file', parsed.reason, registerExportStep(), state);
    }

    // Put preselected registers first so the 2,000-choice setup cap always preserves them.
    const ordered = [
      ...parsed.registers.filter((r) => isPreselectedRegister(r)),
      ...parsed.registers.filter((r) => !isPreselectedRegister(r)),
    ].slice(0, NIBE_MAX_SETUP_CHOICES);

    const nextState: SetupState = {
      phase: 'choose_registers',
      foundKey: state.foundKey,
      transport: state.transport,
      host: state.host,
      name: state.name,
      model: state.model ?? parsed.model,
      listenPort: state.listenPort,
      readPort: state.readPort,
      writePort: state.writePort,
      modbusPort: state.modbusPort,
      unitId: state.unitId,
      registers: ordered,
    };
    return { kind: 'step', step: chooseRegistersStep(state.transport, ordered), state: nextState };
  }

  if (state.phase === 'choose_registers') {
    if (answer.kind !== 'choose') {
      return errorResult(
        'refused',
        'Choose at least one register to bring in.',
        chooseRegistersStep(state.transport, state.registers),
        state,
      );
    }

    const wanted = new Set(answer.keys);
    const chosen = state.registers.filter((r) => wanted.has(registerKey(state.transport, r)));
    if (chosen.length === 0) {
      return errorResult(
        'refused',
        'Choose at least one register to bring in.',
        chooseRegistersStep(state.transport, state.registers),
        state,
      );
    }

    const expectedPrefix = state.transport === 'nibegw' ? 'nibegw:' : 'modbus:';
    const uniqueKey = state.foundKey?.startsWith(expectedPrefix)
      ? state.foundKey
      : state.transport === 'nibegw'
        ? `nibegw:${state.host.toLowerCase()}:${state.listenPort}`
        : `modbus:${state.host.toLowerCase()}:${state.modbusPort}:${state.unitId}`;

    const modelLabel = state.model ? state.model.replace(/^nibe\s+/i, '').trim() : null;
    const title = (state.name || (modelLabel ? `Nibe ${modelLabel}` : 'Nibe heat pump')).slice(0, 120);
    const deviceKey = `nibe:${uniqueKey}`;

    const config: NibeConfig =
      state.transport === 'nibegw'
        ? NibeConfig.parse({
            transport: 'nibegw',
            deviceKey,
            name: title,
            model: state.model,
            host: state.host,
            listenPort: state.listenPort,
            readPort: state.readPort,
            writePort: state.writePort,
            pollIntervalMs: NIBEGW_DEFAULT_POLL_INTERVAL_MS,
            staleAfterMs: NIBEGW_DEFAULT_STALE_AFTER_MS,
            registers: chosen,
          })
        : NibeConfig.parse({
            transport: 'modbus_tcp',
            deviceKey,
            name: title,
            model: state.model,
            host: state.host,
            port: state.modbusPort,
            unitId: state.unitId,
            wordOrder: 'high_first',
            pollIntervalMs: MODBUS_DEFAULT_POLL_INTERVAL_MS,
            registerDelayMs: MODBUS_DEFAULT_REGISTER_DELAY_MS,
            registers: chosen,
          });

    return { kind: 'done', config, title, uniqueKey };
  }

  return {
    kind: 'error',
    errorCode: 'failed',
    detail: 'Unknown setup phase.',
    step: null,
    state: null,
  };
}
